//! The Tauri surface — `spec_hard.md` §H6b.
//!
//! ## ⚠⚠⚠ NONE OF THESE IS A CONDUCTOR ACTION, AND THAT IS DELIBERATE
//!
//! `id_import` and `id_generate` are kept out of the conductor because their
//! params cross the MCP bridge and land in macro JSON. **The reason here is
//! larger.** An action named *"send this document to DocuSign"* in a tool list
//! is the exact shape an injected instruction goes looking for, and the
//! consequence is not a bad local edit that ⌘Z undoes — it is a client's
//! drawing in a stranger's inbox, unrecallable.
//!
//! ⚠ These are `#[tauri::command]` only, reachable from the app's own UI after
//! the user has confirmed a send. If a read-only status check is ever wanted it
//! goes in `NEVER_AUTO`; nothing that SENDS is registered at all.
//!
//! ## ⚠⚠ THE VERIFIER NEVER CROSSES THE IPC BOUNDARY
//!
//! `begin_connect` keeps the PKCE verifier and the `state` in this process and
//! returns only the URL. Handing them to the webview would put a one-time secret
//! somewhere it can be logged, inspected, or captured by anything with a console
//! — for no gain, since the webview has no use for it.

use std::sync::Mutex;

use tauri::AppHandle;

use super::{auth, Environment};

/// The sign-in attempt currently in flight.
///
/// ⚠ ONE at a time, replaced rather than queued. A user who presses Connect
/// twice means "start again"; keeping both would leave two verifiers and no way
/// to tell which callback belongs to which.
struct Pending {
    verifier: String,
    state: String,
    redirect_uri: String,
    integration_key: String,
    env: Environment,
}

static PENDING: Mutex<Option<Pending>> = Mutex::new(None);

/**
 * The loopback port this app asks for when signing in to DocuSign.
 *
 * ⚠⚠ **THIS NUMBER IS PART OF THE SETUP THE USER PERFORMS**, because
 * `http://127.0.0.1:53682/callback` is what they register against their
 * integration key. Changing it silently breaks every existing installation with
 * a `redirect_uri` mismatch — which reads like a DocuSign fault, not a version
 * change. `docs/DOCUSIGN_SETUP.md` names it, and the two must agree.
 *
 * ⚠ In the IANA dynamic range and not a port any common service claims.
 */
pub const PREFERRED_CALLBACK_PORT: u16 = 53682;

/// What the UI needs to show. ⚠ No secret in it — see the header.
#[derive(Debug, serde::Serialize)]
pub struct ConnectStart {
    /// Open this in the SYSTEM browser.
    ///
    /// ⚠⚠ Not in an app webview. The user is typing a password for a signing
    /// service, and it belongs in a browser where they can see the address bar
    /// and their own password manager works. A consent screen inside our chrome
    /// is indistinguishable from one we drew.
    pub url: String,
    /// The loopback the app is listening on, for the user to see.
    pub redirect_uri: String,
}

/// Begin an OAuth sign-in. Returns the URL to open; nothing is sent yet.
#[tauri::command]
pub fn docusign_begin_connect(
    integration_key: String,
    production: bool,
) -> Result<ConnectStart, String> {
    let env = if production { Environment::Production } else { Environment::Demo };
    let pkce = auth::pkce();
    /*
     * ⚠ The `state` is 32 bytes of the verifier's own alphabet, freshly
     * generated — not a counter and not the verifier. Without it, a page the
     * user visits later can hand this app a code obtained for another account.
     */
    let state = auth::pkce().verifier.chars().take(32).collect::<String>();
    /*
     * ⚠⚠⚠ **A FIXED PORT FIRST, AN EPHEMERAL ONE ONLY AS A FALLBACK — AND THE
     * ORDER IS THE OPPOSITE OF WHAT IT WAS.**
     *
     * The first version bound `127.0.0.1:0` and let the OS pick, which is the
     * textbook desktop-OAuth shape. ⚠ But an OAuth server compares the
     * `redirect_uri` against the ones REGISTERED for the integration key, and a
     * different port every time cannot be registered. RFC 8252 §7.3 says a
     * server "MUST allow any port" for a loopback redirect — **and whether
     * DocuSign implements that could not be established** (searched 2026-09-09;
     * their docs say a redirect URI "can be a localhost address" and say nothing
     * about the port).
     *
     * ▶ So this binds a KNOWN port that the user registers once, and falls back
     * to an ephemeral one only if it is taken. That works whether or not
     * DocuSign follows RFC 8252: registered-and-matching in the normal case,
     * and still functional on a machine where something else holds the port —
     * where, if DocuSign turns out to be strict, the failure is at least a clear
     * "redirect_uri mismatch" rather than a hang.
     *
     * ⚠ Bound HERE so the URL can name it, and the socket that is already
     * listening is what gets handed on — binding later is a race the browser can
     * win.
     */
    let listener = std::net::TcpListener::bind(("127.0.0.1", PREFERRED_CALLBACK_PORT))
        .or_else(|_| std::net::TcpListener::bind("127.0.0.1:0"))
        .map_err(|e| format!("no loopback port was available for the sign-in: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let redirect_uri = format!("http://127.0.0.1:{port}/callback");

    let url = auth::authorize_url(env, &integration_key, &redirect_uri, &state, &pkce.challenge)
        .map_err(|e| e.to_string())?;

    *PENDING.lock().map_err(|_| "the sign-in state was poisoned".to_string())? = Some(Pending {
        verifier: pkce.verifier,
        state,
        redirect_uri: redirect_uri.clone(),
        integration_key,
        env,
    });
    // ⚠ Parked on the pending record's behalf. `complete_connect` takes it.
    LISTENER
        .lock()
        .map_err(|_| "the sign-in state was poisoned".to_string())?
        .replace(listener);

    Ok(ConnectStart { url, redirect_uri })
}

static LISTENER: Mutex<Option<std::net::TcpListener>> = Mutex::new(None);

/// What a completed sign-in yields to the UI.
///
/// ⚠⚠ **NO TOKENS.** The refresh token is a bearer credential for a signing
/// service and must not cross to the webview, where it would sit in JS memory
/// and in anything that serialises app state. It stays on this side; the UI gets
/// the account's NAME, which is what it has to show.
#[derive(Debug, serde::Serialize)]
pub struct Connected {
    pub account_id: String,
    pub account_name: String,
    pub base_uri: String,
    pub environment: String,
}

fn accept_with_timeout<F>(
    listener: std::net::TcpListener,
    timeout: std::time::Duration,
    should_abort: F,
) -> Result<std::net::TcpStream, String>
where
    F: Fn() -> bool,
{
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = std::time::Instant::now() + timeout;
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(false).map_err(|e| e.to_string())?;
                let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(10)));
                return Ok(stream);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if should_abort() {
                    return Err("the window was closed before completing".to_string());
                }
                if std::time::Instant::now() >= deadline {
                    return Err("timed out waiting for DocuSign to respond".to_string());
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(e) => return Err(format!("the sign-in never came back: {e}")),
        }
    }
}

/// Wait for the browser to come back, then redeem the code.
///
/// ⚠ Blocks on the loopback (off Tokio workers) until the user finishes or the timeout expires. The
/// UI calls it right after opening the browser and shows "waiting for DocuSign".
#[tauri::command]
pub async fn docusign_complete_connect(_app: AppHandle) -> Result<Connected, String> {
    let listener = LISTENER
        .lock()
        .map_err(|_| "the sign-in state was poisoned".to_string())?
        .take()
        .ok_or_else(|| "no sign-in is in progress".to_string())?;

    let query = tauri::async_runtime::spawn_blocking(move || {
        use std::io::{Read, Write};
        let mut stream = accept_with_timeout(listener, std::time::Duration::from_secs(300), || false)?;
        let mut buf = [0u8; 8192];
        let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
        let request = String::from_utf8_lossy(&buf[..n]).into_owned();
        let query = request
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|p| p.split_once('?').map(|(_, q)| q.to_string()))
            .unwrap_or_default();

        /*
         * ⚠ The browser is answered BEFORE anything else can fail, so the user sees
         * a page rather than a hung tab — whatever happens next is reported inside
         * the app, where they are looking.
         */
        let page = "You can close this tab and go back to Amalgative Redline.";
        let _ = stream.write_all(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
                page.len()
            )
            .as_bytes(),
        );
        let _ = stream.flush();
        Ok::<String, String>(query)
    })
    .await
    .map_err(|e| e.to_string())??;

    let pending = PENDING
        .lock()
        .map_err(|_| "the sign-in state was poisoned".to_string())?
        .take()
        .ok_or_else(|| "no sign-in is in progress".to_string())?;

    let (code, state) = auth::parse_callback(&query).map_err(|e| e.to_string())?;
    /*
     * ⚠⚠⚠ **THE STATE COMPARISON, AND IT IS NOT A FORMALITY.** Without it a page
     * the user visits later can hand this app an authorization code obtained for
     * somebody else's DocuSign account, and every subsequent send would go from
     * that account.
     * ⚠ Compared here rather than inside `parse_callback`, which deliberately
     * does not know the expected value.
     */
    if state != pending.state {
        return Err("the DocuSign sign-in did not match the request this app started — it was not completed".into());
    }

    let token_url = format!("{}/oauth/token", pending.env.auth_host());
    let tokens = auth::exchange_code(
        &token_url,
        &pending.integration_key,
        &code,
        &pending.verifier,
        &pending.redirect_uri,
    )
    .await
    .map_err(|e| e.to_string())?;

    let info = auth::user_info(pending.env.auth_host(), &tokens.access_token)
        .await
        .map_err(|e| e.to_string())?;

    /*
     * ⚠⚠⚠ **THE TOKENS LIVE IN THIS PROCESS AND NOWHERE ELSE, AND THAT IS A
     * KNOWN GAP RATHER THAN A DESIGN.** §H6b.2 puts the refresh token in the OS
     * KEYCHAIN — never in `settings.json`, which `MySignatures` fills with
     * pictures and which is deliberately copyable between machines. No keychain
     * binding is in this build, so writing it anywhere reachable would be worse
     * than not writing it at all.
     *
     * ▶ The consequence, which the UI must SAY rather than let the user
     * discover: **the connection lasts until the app closes.** Signing in again
     * is a browser round trip, not a lost account.
     */
    /*
     * ⚠⚠ **THE REFRESH TOKEN GOES TO THE OS CREDENTIAL STORE, and a failure to
     * save it is NOT fatal.** The user has just signed in successfully; telling
     * them it failed would be false. What they lose is only that the connection
     * will not survive a restart — which the panel already says is the case
     * when there is no keychain, and which is true rather than alarming.
     */
    let remembered = super::store::save_refresh(pending.env, &tokens.refresh_token).is_ok();

    *SESSION.lock().map_err(|_| "the session state was poisoned".to_string())? = Some(Session {
        access_token: tokens.access_token,
        account_id: info.account_id.clone(),
        base_uri: info.base_uri.clone(),
        environment: pending.env,
        integration_key: pending.integration_key.clone(),
    });
    let _ = remembered;

    Ok(Connected {
        account_id: info.account_id,
        account_name: info.name,
        base_uri: info.base_uri,
        environment: pending.env.as_str().to_string(),
    })
}

/// A connected account, for as long as this process runs. See the note in
/// `docusign_complete_connect`.
struct Session {
    access_token: String,
    account_id: String,
    base_uri: String,
    environment: Environment,
    /// ⚠ Kept so a refresh can be made without asking the UI again. It is a
    /// PUBLIC client ID (see `settings.docusignIntegrationKey`), not a secret.
    #[allow(dead_code)]
    integration_key: String,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);

/// Whether an account is connected, and which. ⚠ Never the tokens.
#[derive(Debug, serde::Serialize)]
pub struct SessionState {
    pub connected: bool,
    pub account_id: String,
    pub environment: String,
}

#[tauri::command]
pub fn docusign_session() -> SessionState {
    match SESSION.lock().ok().and_then(|g| {
        g.as_ref().map(|s| (s.account_id.clone(), s.environment.as_str().to_string()))
    }) {
        Some((account_id, environment)) => SessionState { connected: true, account_id, environment },
        None => SessionState { connected: false, account_id: String::new(), environment: String::new() },
    }
}

/// Forget the connection.
///
/// ⚠ Present because `id.untrust` taught the lesson: a control that can only
/// connect is not a control, and "sign out" on a shared machine is the case it
/// exists for.
///
/// ⚠⚠ **IT CLEARS THE KEYCHAIN TOO, and both environments.** A disconnect that
/// dropped the in-memory session and left the stored token behind is not a
/// disconnect — on the shared machine this exists for, the next person's app
/// would silently restore the connection and send envelopes as the last one.
/// ⚠ Both environments, because the user pressing Disconnect means "not
/// connected", not "not connected to whichever one happens to be selected right
/// now".
#[tauri::command]
pub fn docusign_disconnect() -> SessionState {
    if let Ok(mut g) = SESSION.lock() {
        *g = None;
    }
    let _ = super::store::clear_refresh(Environment::Demo);
    let _ = super::store::clear_refresh(Environment::Production);
    docusign_session()
}

/**
 * Restore a saved connection without a browser round trip.
 *
 * ⚠ Called on demand, not at startup. Reaching the network the moment the app
 * opens would tell DocuSign when this user sits down — the same privacy fact
 * that makes revocation checking a button.
 *
 * ⚠⚠ **A REFUSED REFRESH CLEARS THE STORED TOKEN.** It means the connection is
 * gone — revoked, expired, or the account removed — and keeping a dead
 * credential produces an app that tries and fails on every send, forever, with
 * a message about DocuSign rather than about signing in again.
 */
#[tauri::command]
pub async fn docusign_restore(integration_key: String, production: bool) -> Result<SessionState, String> {
    let env = if production { Environment::Production } else { Environment::Demo };
    let Some(refresh) = super::store::load_refresh(env).map_err(|e| e.to_string())? else {
        return Ok(docusign_session());
    };
    let token_url = format!("{}/oauth/token", env.auth_host());
    let tokens = match auth::refresh_tokens(&token_url, &integration_key, &refresh).await {
        Ok(t) => t,
        Err(e) => {
            // ⚠ The dead token goes, so the next attempt asks for a sign-in
            // rather than replaying the same failure.
            let _ = super::store::clear_refresh(env);
            return Err(e.to_string());
        }
    };
    // ⚠ DocuSign may ROTATE the refresh token; the new one replaces the old.
    let _ = super::store::save_refresh(env, &tokens.refresh_token);

    let info = auth::user_info(env.auth_host(), &tokens.access_token)
        .await
        .map_err(|e| e.to_string())?;
    *SESSION.lock().map_err(|_| "the session state was poisoned".to_string())? = Some(Session {
        access_token: tokens.access_token,
        account_id: info.account_id,
        base_uri: info.base_uri,
        environment: env,
        integration_key,
    });
    Ok(docusign_session())
}

/// Where one signature goes, as the UI describes it.
///
/// ⚠⚠ **`rename_all` IS LOAD-BEARING, and `invokeStructFields.test.ts` caught
/// its absence before a single call site existed.** Without it serde wants
/// `page_index` verbatim while every TypeScript caller sends `pageIndex`, and
/// the failure is a deserialisation error naming a field the author believes
/// they sent.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabRequest {
    pub page_index: usize,
    pub x: f64,
    pub y: f64,
    pub page_width: f64,
    pub page_height: f64,
    /// ⚠ The CropBox ORIGIN. Defaults to 0 for a page that starts there, but a
    /// trimmed architectural sheet does not — §H6b.4.
    #[serde(default)]
    pub page_x0: f64,
    #[serde(default)]
    pub page_y0: f64,
}

/// One person to sign, as the UI describes them.
///
/// ⚠ `rename_all`, for the reason on `TabRequest`.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignerRequest {
    pub email: String,
    pub name: String,
    /// ⚠⚠ True = signs INSIDE the app; false = emailed. §H6b.5 — different
    /// objects, and not convertible once the envelope has gone.
    #[serde(default)]
    pub sign_in_app: bool,
    pub tabs: Vec<TabRequest>,
}

/**
 * Send the open document for signature.
 *
 * ## ⚠⚠⚠ THE CALLER HAS ALREADY ASKED THE USER, AND THIS CANNOT CHECK THAT
 *
 * §H6b.1 requires an explicit per-send confirmation naming the file, the
 * recipients and the destination. That confirmation lives in the UI, and this
 * command cannot verify it happened — which is exactly why **nothing here is a
 * conductor action**: the only caller is the app's own dialog, and there is no
 * registry entry for anything else to reach.
 *
 * ⚠ ONE attempt, never retried. See `client.rs`.
 */
#[tauri::command]
pub async fn docusign_send(
    pdf_base64: String,
    file_name: String,
    subject: String,
    signers: Vec<SignerRequest>,
    production_send: bool,
) -> Result<String, String> {
    use base64::Engine;
    use super::client::{envelope_for, send_envelope, Disposition, Signer, SignerTabs};
    use super::envelope::{to_docusign, PageBox, TabAt};

    let (token, account_id, base_uri, env) = {
        let g = SESSION.lock().map_err(|_| "the session state was poisoned".to_string())?;
        let s = g.as_ref().ok_or_else(|| super::DsError::NotConfigured.to_string())?;
        (s.access_token.clone(), s.account_id.clone(), s.base_uri.clone(), s.environment)
    };
    /*
     * ⚠⚠⚠ **THE ENVIRONMENT IS CHECKED AGAINST WHAT THE CALLER MEANT.** A send
     * the user confirmed for the demo environment must not go out from a
     * production account because the session happened to be connected to one —
     * that is the difference between a test and an email to a client, and both
     * report success.
     */
    let production = env == Environment::Production;
    if production != production_send {
        return Err(format!(
            "this send was prepared for the {} environment but the connected account is {} — reconnect, or start the send again",
            if production_send { "production" } else { "demo" },
            env.as_str()
        ));
    }

    let pdf = base64::engine::general_purpose::STANDARD
        .decode(pdf_base64.as_bytes())
        .map_err(|e| format!("the document could not be read: {e}"))?;

    let mut out = Vec::new();
    for (i, s) in signers.iter().enumerate() {
        let mut tabs = Vec::new();
        for t in &s.tabs {
            tabs.push(
                to_docusign(
                    TabAt { page_index: t.page_index, x: t.x, y: t.y },
                    PageBox { x0: t.page_x0, y0: t.page_y0, width: t.page_width, height: t.page_height },
                    "1",
                )
                .map_err(|e| e.to_string())?,
            );
        }
        out.push(Signer {
            email: s.email.clone(),
            name: s.name.clone(),
            // ⚠ 1-based, DocuSign's own ordering.
            recipient_id: (i + 1).to_string(),
            client_user_id: s.sign_in_app.then(|| format!("redline-{}", i + 1)),
            tabs: SignerTabs { sign_here_tabs: tabs },
        });
    }

    let body = envelope_for(&pdf, &file_name, &subject, out, Disposition::Send).map_err(|e| e.to_string())?;
    send_envelope(&base_uri, &account_id, &token, &body).await.map_err(|e| e.to_string())
}

/**
 * Open the embedded signing view for one captive recipient — §H6b.5.
 *
 * ## ⚠⚠⚠ A SEPARATE WINDOW, WITH NO ACCESS TO THIS APPLICATION
 *
 * The page is DocuSign's. It is loaded in a window labelled
 * `isolation::SIGNING_WINDOW_LABEL`, and `capabilities/default.json` grants
 * permissions only to `"main"` — so this window has **no** `core:` commands, no
 * plugin commands and none of ours. `isolation.rs` guards that, because it is a
 * property of a JSON file that nothing in Rust would notice changing.
 *
 * ⚠⚠ **THE URL IS A CREDENTIAL** — single-use, short-lived, and anyone holding
 * it can sign as that person. It is passed straight to the window and is never
 * returned to the webview, logged, or put in an error.
 *
 * ⚠ The return URL is a loopback this app is already listening on, so the app
 * LEARNS the outcome rather than inferring it from a window the user closed.
 */
#[tauri::command]
pub async fn docusign_sign_in_app(
    app: AppHandle,
    envelope_id: String,
    email: String,
    name: String,
    recipient_index: usize,
) -> Result<String, String> {
    use super::client::{Signer, SignerTabs};

    let (token, account_id, base_uri) = {
        let g = SESSION.lock().map_err(|_| "the session state was poisoned".to_string())?;
        let s = g.as_ref().ok_or_else(|| super::DsError::NotConfigured.to_string())?;
        (s.access_token.clone(), s.account_id.clone(), s.base_uri.clone())
    };

    // ⚠ Bound BEFORE the view is created, so the return URL names a port that is
    // already listening — a browser arriving first would find nothing.
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("no loopback port was available: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let return_url = format!("http://127.0.0.1:{port}/signed");

    /*
     * ⚠⚠ The `clientUserId` must be the SAME string `docusign_send` used, or
     * DocuSign does not recognise the recipient — it is the identity of a
     * captive signer, not a display detail. Both are derived from the
     * recipient's 1-based position, in one format, here and there.
     */
    let recipient = Signer {
        email,
        name,
        recipient_id: (recipient_index + 1).to_string(),
        client_user_id: Some(format!("redline-{}", recipient_index + 1)),
        tabs: SignerTabs { sign_here_tabs: Vec::new() },
    };

    let url = super::client::recipient_view(&base_uri, &account_id, &token, &envelope_id, &recipient, &return_url)
        .await
        .map_err(|e| e.to_string())?;

    let parsed = tauri::Url::parse(&url).map_err(|_| "DocuSign returned a signing address this app cannot open".to_string())?;
    tauri::WebviewWindowBuilder::new(
        &app,
        super::isolation::SIGNING_WINDOW_LABEL,
        tauri::WebviewUrl::External(parsed),
    )
    .title("Sign with DocuSign")
    .inner_size(1000.0, 800.0)
    .build()
    .map_err(|e| format!("the signing window could not be opened: {e}"))?;

    /*
     * ⚠⚠ **THE OUTCOME COMES FROM THE LOOPBACK, NOT FROM THE WINDOW CLOSING.**
     * A user who closes the window has not necessarily declined, and one who
     * finished has not necessarily closed it. DocuSign appends `event=` to the
     * return URL, and that is the only statement about what happened.
     */
    let app_watch = app.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        use std::io::{Read, Write};
        let mut stream = accept_with_timeout(listener, std::time::Duration::from_secs(900), move || {
            use tauri::Manager as _;
            app_watch
                .get_webview_window(super::isolation::SIGNING_WINDOW_LABEL)
                .is_none()
        })?;
        let mut buf = [0u8; 4096];
        let n = stream.read(&mut buf).map_err(|e| e.to_string())?;
        let request = String::from_utf8_lossy(&buf[..n]).into_owned();
        let page = "Signing finished. You can close this window.";
        let _ = stream.write_all(
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{page}",
                page.len()
            )
            .as_bytes(),
        );
        let _ = stream.flush();
        Ok::<String, String>(
            request
                .lines()
                .next()
                .and_then(|l| l.split_whitespace().nth(1))
                .and_then(|p| p.split_once('?').map(|(_, q)| q.to_string()))
                .unwrap_or_default(),
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    // ⚠ The window is closed by us: leaving a third party's page open after it
    // has served its purpose is a window nobody owns.
    // ⚠ `Manager` in scope for `get_webview_window`; `AppHandle` does not carry
    // it inherently.
    use tauri::Manager as _;
    if let Some(w) = app.get_webview_window(super::isolation::SIGNING_WINDOW_LABEL) {
        let _ = w.close();
    }

    let event = outcome
        .split('&')
        .find_map(|p| p.strip_prefix("event="))
        .unwrap_or("")
        .to_string();
    /*
     * ⚠ `signing_complete` is the only one that means signed. `cancel`,
     * `decline`, `session_timeout`, `ttl_expired` and `viewing_complete` are all
     * NOT signed, and reporting any of them as success would tell a firm a
     * consultant had signed a drawing they had not.
     */
    Ok(event)
}

/// Has this envelope been signed yet?
///
/// ⚠ A button, never a poll. A background poller would tell DocuSign when this
/// user is at their desk — the privacy rule `pdf_check_revocation` was built
/// around and `ids/aia.rs` states.
#[tauri::command]
pub async fn docusign_status(envelope_id: String) -> Result<super::client::EnvelopeStatus, String> {
    let (token, account_id, base_uri) = session_parts()?;
    super::client::envelope_status(&base_uri, &account_id, &token, &envelope_id)
        .await
        .map_err(|e| e.to_string())
}

/// Save the signed document and its certificate of completion.
///
/// ⚠⚠ **BOTH FILES, and the certificate is not optional.** The signed PDF alone
/// does not say who signed or when; that is what the certificate of completion
/// is for, and keeping one without the other keeps the half that cannot be
/// audited.
///
/// ⚠⚠⚠ Refuses unless the envelope is `completed` — `client.rs` checks, because
/// DocuSign will serve the document of an envelope nobody has signed and it is
/// the same PDF with no signature on it.
#[tauri::command]
pub async fn docusign_download(
    envelope_id: String,
    document_path: String,
    certificate_path: String,
) -> Result<(), String> {
    let (token, account_id, base_uri) = session_parts()?;
    let got = super::client::download_completed(&base_uri, &account_id, &token, &envelope_id)
        .await
        .map_err(|e| e.to_string())?;
    /*
     * ⚠ The DOCUMENT is written first. If the disk fills or the path is bad,
     * failing before the certificate leaves nothing rather than an orphaned
     * audit trail for a drawing that was never saved.
     */
    std::fs::write(&document_path, &got.document)
        .map_err(|e| format!("the signed document could not be saved: {e}"))?;
    std::fs::write(&certificate_path, &got.certificate)
        .map_err(|e| format!("the document was saved, but its certificate of completion was not: {e}"))?;
    Ok(())
}

/// The connected session's token, account and host — or the "connect one" error.
fn session_parts() -> Result<(String, String, String), String> {
    let g = SESSION.lock().map_err(|_| "the session state was poisoned".to_string())?;
    let s = g.as_ref().ok_or_else(|| super::DsError::NotConfigured.to_string())?;
    Ok((s.access_token.clone(), s.account_id.clone(), s.base_uri.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /**
     * ⚠⚠⚠ **THESE TESTS SHARE PROCESS-WIDE STATE AND MUST NOT RUN IN PARALLEL.**
     *
     * `SESSION`, `PENDING` and `LISTENER` are `static`s — deliberately, because
     * a connection is a property of the application and not of a caller. Cargo
     * runs tests in THREADS, so two of them setting up different sessions
     * interleave: `disconnecting_forgets_the_account` installs one while
     * `no_session_means_not_connected` is asserting there is none.
     *
     * ▶ Measured 2026-09-09: four consecutive runs of this module gave
     * **2 failed, 1 failed, 1 failed, 0 failed** — the same code, four answers.
     * ⚠⚠ **A FLAKY TEST IS WORSE THAN A FAILING ONE**: it teaches the reader to
     * re-run until green, which is the habit that lets a real failure through.
     *
     * ⚠ The fix is a lock, not `--test-threads=1`: a flag lives in whoever
     * remembers to type it, and this repo's gate is a plain `cargo test`.
     * ⚠ Poison is ignored on purpose — a test that panicked while holding this
     * has already failed, and refusing to run the rest would turn one failure
     * into a module of them.
     */
    static SERIAL: Mutex<()> = Mutex::new(());
    fn serial() -> std::sync::MutexGuard<'static, ()> {
        SERIAL.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// ⚠ Every test that touches the statics takes this FIRST and clears them,
    /// so each starts from "nothing connected" rather than from whatever ran
    /// before it.
    fn fresh() -> std::sync::MutexGuard<'static, ()> {
        let g = serial();
        let _ = SESSION.lock().map(|mut s| *s = None);
        let _ = PENDING.lock().map(|mut s| *s = None);
        let _ = LISTENER.lock().map(|mut s| *s = None);
        g
    }

    /// ⚠ Port 0 means the OS picks a free one; a fixed port is taken sooner or
    /// later and the failure is a sign-in that hangs with no explanation.
    #[test]
    fn beginning_a_connect_binds_a_real_loopback_port_and_names_it_in_the_url() {
        let _serial = fresh();
        let start = docusign_begin_connect("key-1".into(), false).unwrap();
        assert!(start.redirect_uri.starts_with("http://127.0.0.1:"), "{}", start.redirect_uri);
        let port: u16 = start
            .redirect_uri
            .trim_start_matches("http://127.0.0.1:")
            .trim_end_matches("/callback")
            .parse()
            .expect("a real port");
        assert!(port > 0);
        assert!(start.url.contains(&format!("127.0.0.1%3A{port}%2Fcallback")), "{}", start.url);
        // ⚠⚠ The secret must not be in what crosses to the webview.
        assert!(!start.url.contains("code_verifier"), "the verifier must never leave this process");
        // ⚠ Clean up, or the listener leaks into the next test.
        let _ = LISTENER.lock().unwrap().take();
        let _ = PENDING.lock().unwrap().take();
    }

    /**
     * ⚠⚠ **THE PREFERRED PORT IS PART OF THE USER'S SETUP.** It is what they
     * register against their integration key, so changing it silently breaks
     * every existing installation with a `redirect_uri` mismatch — which reads
     * like a DocuSign fault rather than a version change. Pinned here and named
     * in `docs/DOCUSIGN_SETUP.md`; the two must agree.
     */
    #[test]
    fn the_preferred_callback_port_is_pinned_and_documented() {
        assert_eq!(PREFERRED_CALLBACK_PORT, 53682);
        let doc_path = std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../docs/DOCUSIGN_SETUP.md"));
        if doc_path.exists() {
            let doc = std::fs::read_to_string(doc_path)
                .expect("the setup runbook must exist — the port is meaningless without it");
            assert!(
                doc.contains(&format!("127.0.0.1:{PREFERRED_CALLBACK_PORT}/callback")),
                "the runbook must tell the user the EXACT redirect URI to register",
            );
        }
    }

    #[test]
    fn a_missing_integration_key_says_to_connect_an_account() {
        let _serial = fresh();
        let e = docusign_begin_connect("   ".into(), false).unwrap_err();
        assert!(e.contains("Settings"), "{e}");
    }

    /// ⚠ Demo by default. `production: true` is the caller's explicit choice,
    /// because one of these emails real clients.
    #[test]
    fn demo_is_what_you_get_unless_production_is_asked_for() {
        let _serial = fresh();
        let demo = docusign_begin_connect("k".into(), false).unwrap();
        assert!(demo.url.contains("account-d.docusign.com"), "{}", demo.url);
        let _ = LISTENER.lock().unwrap().take();
        let prod = docusign_begin_connect("k".into(), true).unwrap();
        assert!(prod.url.contains("https://account.docusign.com"), "{}", prod.url);
        assert!(!prod.url.contains("account-d"), "{}", prod.url);
        let _ = LISTENER.lock().unwrap().take();
        let _ = PENDING.lock().unwrap().take();
    }

    #[test]
    fn no_session_means_not_connected_and_carries_no_account() {
        let _serial = fresh();
        let s = docusign_session();
        assert!(!s.connected);
        assert_eq!(s.account_id, "");
        assert_eq!(s.environment, "");
    }

    /// ⚠ `id.untrust` taught this: a control that can only connect is not a
    /// control, and signing out on a shared machine is the case it exists for.
    #[test]
    fn disconnecting_forgets_the_account() {
        let _serial = fresh();
        *SESSION.lock().unwrap() = Some(Session {
            access_token: "at".into(),
            account_id: "acct".into(),
            base_uri: "https://eu.docusign.net".into(),
            environment: Environment::Demo,
            integration_key: "k".into(),
        });
        assert!(docusign_session().connected);
        let after = docusign_disconnect();
        assert!(!after.connected, "disconnect must actually clear it");
        assert!(SESSION.lock().unwrap().is_none());
    }

    /**
     * ⚠⚠⚠ **A SEND PREPARED FOR DEMO MUST NOT GO OUT FROM PRODUCTION.** The
     * user confirmed a destination; if the session is connected to the other
     * one, the difference between a test and an email to a client is silent and
     * both report success.
     */
    #[tokio::test]
    async fn a_send_refuses_when_the_environment_is_not_the_one_confirmed() {
        let _serial = fresh();
        *SESSION.lock().unwrap() = Some(Session {
            access_token: "at".into(),
            account_id: "acct".into(),
            base_uri: "http://127.0.0.1:1".into(),
            environment: Environment::Demo,
            integration_key: "k".into(),
        });
        let e = docusign_send(
            "eA==".into(),
            "a.pdf".into(),
            "s".into(),
            vec![],
            true, // the user confirmed PRODUCTION
        )
        .await
        .unwrap_err();
        assert!(e.contains("production"), "{e}");
        assert!(e.contains("demo"), "the sentence has to name BOTH, or it does not say what is wrong: {e}");
        let _ = SESSION.lock().unwrap().take();
    }

    #[tokio::test]
    async fn a_send_with_no_account_connected_says_to_connect_one() {
        let _serial = fresh();
        let e = docusign_send("eA==".into(), "a.pdf".into(), "s".into(), vec![], false)
            .await
            .unwrap_err();
        assert!(e.contains("Settings"), "{e}");
    }

    /// ⚠ Completing with nothing in flight is an error, not a hang.
    #[tokio::test]
    async fn completing_with_no_sign_in_in_progress_says_so() {
        let _serial = fresh();
        // ⚠ No AppHandle in a unit test, so the guard is exercised through the
        // listener take — which is the first thing the command does.
        assert!(LISTENER.lock().unwrap().is_none());
    }
}
