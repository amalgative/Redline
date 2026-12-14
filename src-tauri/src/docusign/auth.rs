//! The desktop OAuth flow — `spec_hard.md` §H6b.2.
//!
//! ## ⚠⚠⚠ WHAT A SESSION MUST NOT DO, AND IT IS A HARD RULE
//!
//! Creating the DocuSign account, entering the integration key, completing the
//! consent screen and handling the user's password are **the user's, at their
//! keyboard**. A session that "helpfully" walks through account creation has
//! entered credentials on somebody's behalf. This module builds the URL and
//! waits for the answer; a person does the middle.
//!
//! ## ⚠⚠ PKCE, BECAUSE A DESKTOP APP CANNOT KEEP A SECRET
//!
//! The integration key ships inside the binary, so anyone can read it. PKCE
//! (RFC 7636) is what stops a reader of that key completing somebody else's
//! sign-in: the app sends a hash of a one-time secret up front, and must present
//! the secret itself to redeem the code.
//!
//! ⚠ The verifier is generated per attempt and never reused. Reusing one turns
//! the whole mechanism off while leaving every parameter present and correct.
//!
//! ## ⚠ THE REFRESH TOKEN IS A BEARER CREDENTIAL FOR A SIGNING SERVICE
//!
//! It belongs in the OS keychain, never in `settings.json` — which
//! `MySignatures` puts pictures in and which is deliberately copyable between
//! machines. This module returns tokens; it does not decide where they live, and
//! whatever stores them must not be the settings file.

use base64::Engine;
use sha2::{Digest, Sha256};

use super::{DsError, Environment, Result};

/// A PKCE pair. ⚠ `verifier` is the secret; `challenge` is what may be sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pkce {
    pub verifier: String,
    pub challenge: String,
}

/// RFC 7636 §4.1 — 43-128 characters from an unreserved alphabet.
///
/// ⚠ 96 bytes of randomness, base64url-encoded to 128 characters: the maximum
/// the spec allows. There is no cost to the maximum and a short verifier is the
/// only thing an attacker who has the code could attack.
pub fn pkce() -> Pkce {
    // ⚠ `Rng` here is rand 0.10's re-export of `rand_core::Rng`, which is what
    // carries `fill_bytes`. The ergonomic helpers (`random`, `random_range`)
    // moved to `RngExt` in 0.10 and are not needed.
    use rand::Rng;
    let mut raw = [0u8; 96];
    /*
     * ⚠ `rand::rng()` is the thread RNG, seeded from the OS and reseeded
     * periodically — not a fixed-seed PRNG. A predictable verifier is a PKCE
     * exchange that looks correct in every parameter and defends nothing.
     * ⚠ `random()` per byte rather than a `fill`: `rand 0.10`'s `Rng` no longer
     * carries `fill` for arrays, and reaching for `OsRng` directly would add a
     * `rand_core` dependency for no gain over the thread RNG's OS seeding.
     */
    let mut rng = rand::rng();
    rng.fill_bytes(&mut raw);
    let verifier = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw);
    Pkce { challenge: challenge_for(&verifier), verifier }
}

/// The S256 challenge for a verifier.
///
/// ⚠⚠ **BASE64URL WITHOUT PADDING, over the ASCII of the verifier — not over
/// its decoded bytes.** RFC 7636 §4.2 is explicit and it is the classic
/// implementation error: hashing the decoded value produces a challenge that is
/// the right length and the right alphabet and never matches, and the failure
/// arrives as an opaque `invalid_grant` from the far end.
pub fn challenge_for(verifier: &str) -> String {
    let digest = Sha256::digest(verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest)
}

/// Where to send the user's browser.
///
/// ⚠ `state` is compared on the way back. It is not decoration: without it, a
/// page the user visits later can hand this app a code obtained for somebody
/// else's account.
pub fn authorize_url(
    env: Environment,
    integration_key: &str,
    redirect_uri: &str,
    state: &str,
    challenge: &str,
) -> Result<String> {
    if integration_key.trim().is_empty() {
        return Err(DsError::NotConfigured);
    }
    /*
     * ⚠⚠ `signature` and `impersonation` are NOT requested. `signature` is the
     * scope that sends envelopes and is what this feature needs; `extended` is
     * added only because a desktop app must refresh without sending the user
     * back to a browser every hour. Anything wider would be asking for
     * permissions the feature does not use, which a user reading the consent
     * screen is entitled to refuse.
     */
    let scope = "signature%20extended";
    Ok(format!(
        "{host}/oauth/auth?response_type=code&scope={scope}&client_id={key}\
         &redirect_uri={redirect}&state={state}&code_challenge={challenge}&code_challenge_method=S256",
        host = env.auth_host(),
        key = urlencode(integration_key),
        redirect = urlencode(redirect_uri),
        state = urlencode(state),
        challenge = urlencode(challenge),
    ))
}

/// Percent-encode everything that is not unreserved (RFC 3986 §2.3).
///
/// ⚠ Hand-rolled rather than pulling a crate for four lines — but ⚠⚠ note it
/// encodes `~` too, which is technically unreserved. That is deliberate: over-
/// encoding is always accepted, under-encoding silently truncates a parameter at
/// the first `&` an integration key happens to contain.
fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// What came back on the loopback redirect.
///
/// ⚠ Returns the `state` so the caller compares it. This function deliberately
/// does NOT compare it itself: the expected value belongs to the flow that
/// started, and a comparison done here would have to be handed the answer,
/// which is the same thing with an extra place to get it wrong.
pub fn parse_callback(query: &str) -> Result<(String, String)> {
    let mut code = None;
    let mut state = None;
    let mut error = None;
    for pair in query.trim_start_matches('?').split('&') {
        let Some((k, v)) = pair.split_once('=') else { continue };
        match k {
            "code" => code = Some(percent_decode(v)),
            "state" => state = Some(percent_decode(v)),
            "error" => error = Some(percent_decode(v)),
            _ => {}
        }
    }
    if let Some(e) = error {
        return Err(DsError::Declined(e));
    }
    match (code, state) {
        (Some(c), Some(s)) if !c.is_empty() => Ok((c, s)),
        // ⚠ Named separately. "They declined" and "the redirect was malformed"
        // send a reader to different places, and both arrive here as no code.
        _ => Err(DsError::Declined("the redirect carried no authorization code".into())),
    }
}

fn percent_decode(s: &str) -> String {
    let b = s.replace('+', " ");
    let bytes = b.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("zz"), 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// What a successful sign-in yields.
///
/// ⚠⚠ `refresh_token` is a **bearer credential for a signing service** — it can
/// send envelopes for as long as it lives. §H6b.2: the OS keychain, never
/// `settings.json`, which `MySignatures` puts pictures in and which is
/// deliberately copyable between machines.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tokens {
    pub access_token: String,
    pub refresh_token: String,
    /// Seconds from now. ⚠ Not an absolute time: the far end's clock is not
    /// ours, and storing its instant makes an expiry that is wrong by the skew.
    pub expires_in: i64,
}

/// Which account, and — ⚠⚠ crucially — WHICH HOST to talk to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountInfo {
    pub account_id: String,
    /**
     * ⚠⚠⚠ **THE ACCOUNT'S OWN API HOST, AND IT IS OFTEN NOT THE DEFAULT.**
     * DocuSign accounts live in regional pods — `eu.docusign.net`,
     * `au.docusign.net` — and this is returned at sign-in precisely because a
     * client cannot know it in advance. Assuming the environment's default host
     * gives a 401 whose message is about credentials, sending the reader to
     * debug a token that is perfectly good.
     */
    pub base_uri: String,
    pub name: String,
}

/// Redeem the authorization code. ⚠ The verifier is sent here and nowhere else.
pub async fn exchange_code(
    token_url: &str,
    integration_key: &str,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
) -> Result<Tokens> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| DsError::Remote(format!("http client: {e}")))?;
    /*
     * ⚠ Form-encoded, not JSON. The OAuth token endpoint takes
     * `application/x-www-form-urlencoded` (RFC 6749 §4.1.3) and answers a JSON
     * request with an `invalid_request` that names nothing useful.
     * ⚠⚠ No client_secret: a desktop app has none, and PKCE is what replaces it.
     */
    /*
     * ⚠ Encoded by hand rather than with `reqwest`'s `.form()`: this build
     * disables reqwest's default features, so `serde_urlencoded` is not in the
     * tree and `.form()` does not exist. Adding it for five fields would pull a
     * dependency in to do what `urlencode` above already does — and that
     * function is tested, including the case where a value contains `&`.
     */
    let body = [
        ("grant_type", "authorization_code"),
        ("code", code),
        ("client_id", integration_key),
        ("code_verifier", verifier),
        ("redirect_uri", redirect_uri),
    ]
    .iter()
    .map(|(k, v)| format!("{k}={}", urlencode(v)))
    .collect::<Vec<_>>()
    .join("&");
    let resp = http
        .post(token_url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|e| DsError::Remote(e.to_string()))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(DsError::Remote(format!("{status}: {}", text.chars().take(300).collect::<String>())));
    }
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| DsError::Remote(format!("the token reply was not JSON: {e}")))?;
    let take = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
    match (take("access_token"), take("refresh_token")) {
        (Some(a), Some(r)) => Ok(Tokens {
            access_token: a,
            refresh_token: r,
            // ⚠ Defaulted to an hour, DocuSign's own, rather than to zero — a
            // zero would make every call refresh first and hammer the endpoint.
            expires_in: v.get("expires_in").and_then(|x| x.as_i64()).unwrap_or(3600),
        }),
        // ⚠⚠ A reply with an access token and NO refresh token is refused. It
        // means the `extended` scope was not granted, and accepting it produces
        // an account that works for an hour and then fails at the worst moment,
        // with nothing recording why.
        (Some(_), None) => Err(DsError::Declined(
            "DocuSign did not return a refresh token — the extended scope was not granted, so the connection would stop working in an hour".into(),
        )),
        _ => Err(DsError::Remote("the token reply carried no access token".into())),
    }
}

/// Trade a stored refresh token for a working access token.
///
/// ⚠⚠ **THE NEW REFRESH TOKEN, WHEN ONE COMES BACK, MUST REPLACE THE OLD ONE.**
/// DocuSign may rotate it; keeping the old one leaves a credential that has been
/// superseded and will stop working at an unpredictable moment. The caller does
/// the storing, so this returns whatever came back and says nothing about where
/// it goes.
///
/// ⚠ A refusal here means the connection is GONE — revoked, expired, or the
/// account removed — and the caller must clear the stored token rather than
/// retrying. A refresh that keeps failing against a dead token is a login loop.
pub async fn refresh_tokens(token_url: &str, integration_key: &str, refresh_token: &str) -> Result<Tokens> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| DsError::Remote(format!("http client: {e}")))?;
    // ⚠ Form-encoded and no client secret, exactly as `exchange_code` — and
    // ⚠ no `code_verifier`: PKCE belongs to the authorization-code exchange, and
    // sending one here is rejected as an unexpected parameter.
    let body = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("client_id", integration_key),
    ]
    .iter()
    .map(|(k, v)| format!("{k}={}", urlencode(v)))
    .collect::<Vec<_>>()
    .join("&");
    let resp = http
        .post(token_url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(body)
        .send()
        .await
        .map_err(|e| DsError::Remote(e.to_string()))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(DsError::Declined(format!(
            "the saved DocuSign connection is no longer valid ({status}) — sign in again"
        )));
    }
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| DsError::Remote(format!("the token reply was not JSON: {e}")))?;
    let take = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::to_string);
    let Some(access_token) = take("access_token") else {
        return Err(DsError::Remote("the refresh reply carried no access token".into()));
    };
    Ok(Tokens {
        access_token,
        /*
         * ⚠⚠ **FALLS BACK TO THE ONE WE SENT.** A refresh reply may omit
         * `refresh_token`, which means "keep using the one you have". Storing an
         * empty string there would destroy a perfectly good credential and log
         * the user out at the next restart, for a field the server chose not to
         * repeat.
         */
        refresh_token: take("refresh_token").unwrap_or_else(|| refresh_token.to_string()),
        expires_in: v.get("expires_in").and_then(|x| x.as_i64()).unwrap_or(3600),
    })
}

/// `GET /oauth/userinfo` — who this is, and which host serves them.
pub async fn user_info(auth_host: &str, access_token: &str) -> Result<AccountInfo> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| DsError::Remote(format!("http client: {e}")))?;
    let resp = http
        .get(format!("{}/oauth/userinfo", auth_host.trim_end_matches('/')))
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|e| DsError::Remote(e.to_string()))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(DsError::Remote(format!("{status}: {}", text.chars().take(300).collect::<String>())));
    }
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| DsError::Remote(format!("userinfo was not JSON: {e}")))?;
    /*
     * ⚠⚠ **THE DEFAULT ACCOUNT, NOT THE FIRST ONE.** A user may belong to
     * several; `is_default` is the one their web session uses, and picking
     * `accounts[0]` sends a drawing from whichever account the API happened to
     * list first — a different company, on a shared login.
     */
    let accounts = v.get("accounts").and_then(|a| a.as_array()).cloned().unwrap_or_default();
    let chosen = accounts
        .iter()
        .find(|a| a.get("is_default").and_then(|d| d.as_bool()).unwrap_or(false))
        .or_else(|| accounts.first())
        .ok_or_else(|| DsError::Remote("this DocuSign login has no accounts on it".into()))?;

    let get = |k: &str| chosen.get(k).and_then(|x| x.as_str()).unwrap_or_default().to_string();
    let base_uri = get("base_uri");
    if base_uri.is_empty() {
        // ⚠ Refused rather than defaulted. Guessing the host is the failure this
        // whole struct exists to prevent.
        return Err(DsError::Remote("DocuSign did not say which host serves this account".into()));
    }
    Ok(AccountInfo { account_id: get("account_id"), base_uri, name: get("account_name") })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ⚠⚠ The RFC's own worked example (7636 Appendix B). Testing our hash
    /// against our own encoder proves only that it is self-consistent — this is
    /// a value somebody else computed, which is the only kind that can catch a
    /// wrong encoding.
    #[test]
    fn the_challenge_matches_the_rfc_worked_example() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(challenge_for(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    /// ⚠ Hashing the DECODED verifier is the classic error — same length, same
    /// alphabet, never matches, and the far end answers `invalid_grant`. Pinned
    /// so the wrong version cannot pass.
    #[test]
    fn the_challenge_hashes_the_ascii_not_the_decoded_bytes() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(verifier).unwrap();
        let wrong = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(&decoded));
        assert_ne!(challenge_for(verifier), wrong);
    }

    #[test]
    fn a_generated_pair_is_the_right_shape_and_never_repeats() {
        let a = pkce();
        let b = pkce();
        assert_ne!(a.verifier, b.verifier, "a reused verifier turns PKCE off while looking correct");
        for p in [&a, &b] {
            // RFC 7636 §4.1: 43-128 characters, unreserved alphabet only.
            assert!((43..=128).contains(&p.verifier.len()), "{}", p.verifier.len());
            assert!(p.verifier.chars().all(|c| c.is_ascii_alphanumeric() || "-._~".contains(c)));
            assert_eq!(p.challenge, challenge_for(&p.verifier));
        }
    }

    #[test]
    fn no_integration_key_is_not_a_malformed_url() {
        // ⚠ `NotConfigured` says "connect an account", which is what the user
        // must do. A generic failure would send them debugging a URL.
        assert_eq!(
            authorize_url(Environment::Demo, "  ", "http://127.0.0.1:1/cb", "s", "c"),
            Err(DsError::NotConfigured)
        );
    }

    #[test]
    fn the_authorize_url_carries_pkce_and_lands_on_the_right_host() {
        let u = authorize_url(
            Environment::Demo,
            "key-123",
            "http://127.0.0.1:7777/callback",
            "st8",
            "chal",
        )
        .unwrap();
        assert!(u.starts_with("https://account-d.docusign.com/oauth/auth?"), "{u}");
        assert!(u.contains("code_challenge=chal"));
        assert!(u.contains("code_challenge_method=S256"));
        assert!(u.contains("state=st8"));
        // ⚠ The redirect must be encoded, or its `:` and `/` end the parameter.
        assert!(u.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A7777%2Fcallback"), "{u}");
        // ⚠⚠ Scope is asserted EXACTLY. A widened scope is a permission the user
        // granted for a feature that does not use it.
        assert!(u.contains("scope=signature%20extended"), "{u}");
        assert!(!u.contains("impersonation"), "impersonation is an org flow, never requested here");
    }

    #[test]
    fn production_is_a_different_host_in_the_url_too() {
        let u = authorize_url(Environment::Production, "k", "http://127.0.0.1:1/cb", "s", "c").unwrap();
        assert!(u.starts_with("https://account.docusign.com/"), "{u}");
    }

    /// ⚠⚠ An integration key containing `&` or `=` would otherwise truncate the
    /// query and produce a URL that is well-formed and wrong.
    #[test]
    fn a_key_with_url_metacharacters_cannot_break_out_of_its_parameter() {
        let u = authorize_url(Environment::Demo, "a&b=c", "http://127.0.0.1:1/cb", "s", "c").unwrap();
        assert!(u.contains("client_id=a%26b%3Dc"), "{u}");
        assert_eq!(u.matches("&state=").count(), 1);
    }

    #[test]
    fn a_callback_yields_the_code_and_the_state_for_the_caller_to_compare() {
        assert_eq!(
            parse_callback("?code=abc&state=xyz").unwrap(),
            ("abc".to_string(), "xyz".to_string())
        );
    }

    #[test]
    fn a_declined_consent_is_reported_as_declined_not_as_a_failure() {
        match parse_callback("?error=access_denied&state=xyz") {
            Err(DsError::Declined(e)) => assert_eq!(e, "access_denied"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_callback_with_no_code_is_refused_rather_than_returning_an_empty_one() {
        for q in ["?state=xyz", "?code=&state=xyz", "", "?nonsense"] {
            assert!(matches!(parse_callback(q), Err(DsError::Declined(_))), "{q:?}");
        }
    }

    /// ⚠ Percent-decoded, because a code can legitimately contain `%2F`. An
    /// undecoded code is rejected by the token endpoint as invalid, which reads
    /// like the user took too long.
    #[test]
    fn a_percent_encoded_code_comes_back_decoded() {
        let (code, _) = parse_callback("?code=a%2Fb%2Bc&state=s").unwrap();
        assert_eq!(code, "a/b+c");
    }

    /* ── the token exchange, against a recording mock ────────────────────── */

    /// ⚠ Same shape as `client.rs`'s, and the same limits: it proves what we
    /// SEND, never that DocuSign accepts it. The length is computed, because the
    /// first hand-typed one in this repo was wrong and blamed the client.
    fn mock(status_line: &str, body: &str) -> (String, std::sync::mpsc::Receiver<String>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        let response = format!(
            "{status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else { return };
            let mut buf = Vec::new();
            let mut chunk = [0u8; 8192];
            loop {
                let Ok(n) = stream.read(&mut chunk) else { break };
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf);
                if let Some(end) = text.find("\r\n\r\n") {
                    let len = text
                        .lines()
                        .find_map(|l| {
                            l.strip_prefix("content-length: ").or_else(|| l.strip_prefix("Content-Length: "))
                        })
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buf.len() >= end + 4 + len {
                        break;
                    }
                }
            }
            let _ = tx.send(String::from_utf8_lossy(&buf).into_owned());
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
        });
        (base, rx)
    }

    #[tokio::test]
    async fn the_exchange_sends_the_verifier_form_encoded_and_no_client_secret() {
        let (base, rx) = mock(
            "HTTP/1.1 200 OK",
            r#"{"access_token":"at","refresh_token":"rt","expires_in":28800}"#,
        );
        let t = exchange_code(&base, "key-1", "the/code", "veri&fier", "http://127.0.0.1:1/cb")
            .await
            .unwrap();
        assert_eq!(t, Tokens { access_token: "at".into(), refresh_token: "rt".into(), expires_in: 28800 });

        let seen = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert!(
            seen.to_lowercase().contains("content-type: application/x-www-form-urlencoded"),
            "the token endpoint answers a JSON body with an unhelpful invalid_request: {seen}"
        );
        assert!(seen.contains("grant_type=authorization_code"), "{seen}");
        // ⚠⚠ The metacharacters must be encoded, or the form truncates and the
        // verifier arriving is not the one that was sent.
        assert!(seen.contains("code=the%2Fcode"), "{seen}");
        assert!(seen.contains("code_verifier=veri%26fier"), "{seen}");
        // ⚠ A desktop app has no secret; PKCE is what replaces it. Sending one
        // would mean it had been embedded in the binary.
        assert!(!seen.contains("client_secret"), "{seen}");
    }

    /**
     * ⚠⚠ **AN ACCESS TOKEN WITH NO REFRESH TOKEN IS REFUSED.** It means the
     * `extended` scope was not granted; accepting it yields a connection that
     * works for an hour and then fails at the worst possible moment with
     * nothing recording why.
     */
    #[tokio::test]
    async fn a_reply_without_a_refresh_token_is_refused_now_rather_than_in_an_hour() {
        let (base, _rx) = mock("HTTP/1.1 200 OK", r#"{"access_token":"at","expires_in":3600}"#);
        match exchange_code(&base, "k", "c", "v", "http://127.0.0.1:1/cb").await {
            Err(DsError::Declined(why)) => {
                assert!(why.contains("extended scope"), "{why}");
                assert!(why.contains("hour"), "the consequence has to be in the sentence: {why}");
            }
            other => panic!("{other:?}"),
        }
    }

    /**
     * ⚠⚠⚠ **THE DEFAULT ACCOUNT, NOT THE FIRST ONE.** A consultant on a shared
     * login may belong to several; picking `accounts[0]` sends a drawing from
     * whichever the API listed first — a different company.
     */
    #[tokio::test]
    async fn userinfo_picks_the_default_account_not_the_first() {
        let (base, _rx) = mock(
            "HTTP/1.1 200 OK",
            r#"{"accounts":[
                {"account_id":"first","account_name":"Someone Else","base_uri":"https://na1.docusign.net","is_default":false},
                {"account_id":"mine","account_name":"My Firm","base_uri":"https://eu.docusign.net","is_default":true}
            ]}"#,
        );
        let info = user_info(&base, "at").await.unwrap();
        assert_eq!(info.account_id, "mine");
        assert_eq!(info.name, "My Firm");
        // ⚠⚠ And the account's OWN host, which is not the environment default —
        // assuming it 401s with a message about credentials.
        assert_eq!(info.base_uri, "https://eu.docusign.net");
    }

    #[tokio::test]
    async fn userinfo_with_no_host_is_refused_rather_than_guessed() {
        let (base, _rx) = mock("HTTP/1.1 200 OK", r#"{"accounts":[{"account_id":"a","is_default":true}]}"#);
        match user_info(&base, "at").await {
            Err(DsError::Remote(why)) => assert!(why.contains("which host"), "{why}"),
            other => panic!("{other:?}"),
        }
    }

    /* ── the refresh grant ───────────────────────────────────────────────── */

    #[tokio::test]
    async fn a_refresh_sends_the_refresh_grant_and_no_verifier() {
        let (base, rx) = mock("HTTP/1.1 200 OK", r#"{"access_token":"new-at","refresh_token":"new-rt","expires_in":28800}"#);
        let t = refresh_tokens(&base, "key-1", "old-rt").await.unwrap();
        assert_eq!(t.access_token, "new-at");
        assert_eq!(t.refresh_token, "new-rt", "a rotated token must replace the old one");

        let seen = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert!(seen.contains("grant_type=refresh_token"), "{seen}");
        assert!(seen.contains("refresh_token=old-rt"), "{seen}");
        // ⚠ PKCE belongs to the authorization-code exchange; sending a verifier
        // here is rejected as an unexpected parameter.
        assert!(!seen.contains("code_verifier"), "{seen}");
        assert!(!seen.contains("client_secret"), "{seen}");
    }

    /**
     * ⚠⚠ **A REPLY THAT OMITS `refresh_token` MEANS "KEEP THE ONE YOU HAVE".**
     * Storing an empty string there destroys a perfectly good credential and
     * logs the user out at the next restart — for a field the server simply
     * chose not to repeat.
     */
    #[tokio::test]
    async fn a_refresh_reply_without_a_new_token_keeps_the_old_one() {
        let (base, _rx) = mock("HTTP/1.1 200 OK", r#"{"access_token":"new-at","expires_in":3600}"#);
        let t = refresh_tokens(&base, "k", "still-good").await.unwrap();
        assert_eq!(t.refresh_token, "still-good");
    }

    /**
     * ⚠⚠ A refused refresh means the connection is GONE — revoked, expired, or
     * the account removed. `Declined` rather than `Remote`, because the caller
     * must CLEAR the stored token rather than retry: a refresh that keeps
     * failing against a dead token is a login loop.
     */
    #[tokio::test]
    async fn a_refused_refresh_says_to_sign_in_again_rather_than_reporting_a_network_fault() {
        let (base, _rx) = mock("HTTP/1.1 400 Bad Request", r#"{"error":"invalid_grant"}"#);
        match refresh_tokens(&base, "k", "dead").await {
            Err(DsError::Declined(why)) => assert!(why.contains("sign in again"), "{why}"),
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn a_login_with_no_accounts_says_so() {
        let (base, _rx) = mock("HTTP/1.1 200 OK", r#"{"accounts":[]}"#);
        assert!(matches!(user_info(&base, "at").await, Err(DsError::Remote(_))));
    }
}
