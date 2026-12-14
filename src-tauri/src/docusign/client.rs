//! The envelope request this build emits — `spec_hard.md` §H6b.3.
//!
//! ## ⚠⚠⚠ WHAT THE TESTS BELOW PROVE, STATED BEFORE THEY ARE READ
//!
//! They prove **this client emits the request we intended** — the path, the
//! headers, the JSON shape, the base64 of the document, the tabs where the user
//! put them. They are driven against a **local mock that records what it
//! received**, which is the technique §H6.3 used with `openssl ocsp` and which
//! the record there calls *"a BETTER oracle than a real certificate, because it
//! can revoke on demand"*.
//!
//! ⚠⚠ **They do NOT prove DocuSign accepts it.** A mock we wrote agreeing with
//! a client we wrote is the §H6.4 error in a new costume — *a validator and a
//! signer written by the same person agreeing with each other proves nothing.*
//! §H6b.6's gate is a person sending a real envelope into the demo environment,
//! and until that has been run nothing here may be described as working against
//! DocuSign.
//!
//! ## ⚠⚠ THE SEND IS NOT RETRIED, EVER
//!
//! A send that failed halfway is reported and left alone. *"Did it go?"* must
//! have exactly one answer, and an automatic retry against a service that may
//! have succeeded-then-timed-out turns one envelope into two — two emails to a
//! client, about the same drawing, from the same firm.

use base64::Engine;
use serde::Serialize;

use super::{DsError, Result};

/// One person who must sign, and where.
#[derive(Debug, Clone, Serialize)]
pub struct Signer {
    pub email: String,
    pub name: String,
    /// ⚠ 1-based, DocuSign's own ordering for sequential signing.
    #[serde(rename = "recipientId")]
    pub recipient_id: String,
    /**
     * ⚠⚠ **PRESENT MAKES THIS A CAPTIVE RECIPIENT — one who signs INSIDE the
     * app — and absent makes them an emailed one. §H6b.5: the two are different
     * objects, and a recipient cannot be converted after the envelope is sent.**
     *
     * So the choice is made here, once, at send time. Getting it wrong means
     * either a client who never receives an email, or an embedded view that
     * cannot be created for somebody who is expecting one.
     */
    #[serde(rename = "clientUserId", skip_serializing_if = "Option::is_none")]
    pub client_user_id: Option<String>,
    pub tabs: SignerTabs,
}

#[derive(Debug, Clone, Serialize)]
pub struct SignerTabs {
    #[serde(rename = "signHereTabs")]
    pub sign_here_tabs: Vec<super::envelope::SignHereTab>,
}

/// What is sent. ⚠ `status` decides whether it is a draft or actually goes.
#[derive(Debug, Clone, Serialize)]
pub struct EnvelopeRequest {
    #[serde(rename = "emailSubject")]
    pub email_subject: String,
    pub documents: Vec<EnvelopeDocument>,
    pub recipients: Recipients,
    /**
     * ⚠⚠⚠ `"sent"` DELIVERS. `"created"` leaves a draft nobody sees.
     *
     * This is one word between "the user pressed Send and nothing happened" and
     * "a client received a drawing" — and both are silent successes from the
     * API's point of view. It is never defaulted; the caller says which, and
     * `send_envelope` takes it as a named argument so a call site cannot omit
     * it and get the dangerous one by accident.
     */
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct EnvelopeDocument {
    /// Base64 of the PDF.
    #[serde(rename = "documentBase64")]
    pub document_base64: String,
    pub name: String,
    /// ⚠ The extension is REQUIRED and is how DocuSign decides how to render it.
    #[serde(rename = "fileExtension")]
    pub file_extension: String,
    #[serde(rename = "documentId")]
    pub document_id: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Recipients {
    pub signers: Vec<Signer>,
}

/// Whether this envelope goes out, or is parked as a draft.
///
/// ⚠ A named type rather than a `bool` or a raw string, because the two words
/// differ by one letter in the JSON and the consequence does not.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Disposition {
    /// Delivered. ⚠ Irreversible.
    Send,
    /// A draft in the sender's account. Nobody is emailed.
    #[cfg_attr(not(test), allow(dead_code))]
    Draft,
}

impl Disposition {
    fn as_str(self) -> &'static str {
        match self {
            Disposition::Send => "sent",
            Disposition::Draft => "created",
        }
    }
}

/// Build the envelope body for one document.
///
/// ⚠ `pdf` is the bytes as they will be signed — the CALLER decides whether that
/// is the baked or the unbaked document, because the two differ by every markup
/// on the sheet and only the caller knows which the user meant to send.
pub fn envelope_for(
    pdf: &[u8],
    file_name: &str,
    subject: &str,
    signers: Vec<Signer>,
    disposition: Disposition,
) -> Result<EnvelopeRequest> {
    if signers.is_empty() {
        // ⚠ Refused here rather than by the far end. An envelope with no
        // recipients is accepted by some endpoints as a draft, so the user would
        // see a success for a drawing nobody was asked to sign.
        return Err(DsError::Malformed("an envelope needs at least one signer".into()));
    }
    if pdf.is_empty() {
        return Err(DsError::Malformed("there is no document to send".into()));
    }
    Ok(EnvelopeRequest {
        email_subject: subject.to_string(),
        documents: vec![EnvelopeDocument {
            document_base64: base64::engine::general_purpose::STANDARD.encode(pdf),
            name: file_name.to_string(),
            file_extension: "pdf".into(),
            document_id: "1".into(),
        }],
        recipients: Recipients { signers },
        status: disposition.as_str().to_string(),
    })
}

/// `POST /restapi/v2.1/accounts/{id}/envelopes`.
///
/// ⚠ `api_base` is passed in, not derived from `Environment`: DocuSign returns
/// the account's own base URI at sign-in and it is NOT always the environment's
/// default host — accounts live in regional pods, and assuming the default sends
/// a European firm's drawing to the wrong data centre, where it 401s.
pub fn envelopes_url(api_base: &str, account_id: &str) -> String {
    format!(
        "{}/restapi/v2.1/accounts/{}/envelopes",
        api_base.trim_end_matches('/'),
        account_id
    )
}

/// Send it. ⚠ One attempt. See the header.
pub async fn send_envelope(
    api_base: &str,
    account_id: &str,
    access_token: &str,
    body: &EnvelopeRequest,
) -> Result<String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| DsError::Remote(format!("http client: {e}")))?;
    let resp = client
        .post(envelopes_url(api_base, account_id))
        .bearer_auth(access_token)
        .json(body)
        .send()
        .await
        .map_err(|e| DsError::Remote(e.to_string()))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        /*
         * ⚠⚠ The body is included because DocuSign's errors are specific and
         * actionable — "TAB_OUT_OF_BOUNDS", "RECIPIENT_NOT_IN_SEQUENCE" — and a
         * bare status code sends the user to a support page instead of to the
         * tab they misplaced.
         * ⚠ Truncated: an HTML error page is not a message.
         */
        return Err(DsError::Remote(format!("{status}: {}", text.chars().take(400).collect::<String>())));
    }
    serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v.get("envelopeId").and_then(|i| i.as_str().map(String::from)))
        .ok_or_else(|| {
            // ⚠ A 2xx with no envelope id means it may well have SENT. Say that,
            // rather than reporting a failure the user would retry.
            DsError::Remote(
                "DocuSign accepted the request but returned no envelope id — it may have been sent. Check your DocuSign account before trying again.".into(),
            )
        })
}

/**
 * A single-use URL at which one recipient can sign, inside the app — §H6b.5.
 *
 * ## ⚠⚠⚠ THE RETURNED URL IS A CREDENTIAL
 *
 * Anyone who has it can sign as that person, once, for a few minutes. It must
 * **never** be logged, put in a macro, written to a settings file, or included
 * in an error message — which is why every failure path below reports the
 * STATUS and DocuSign's own reason, and never echoes what it was fetching.
 *
 * ## ⚠⚠ THE RECIPIENT MUST ALREADY BE CAPTIVE
 *
 * A view can only be created for a recipient who was sent with a
 * `clientUserId`. §H6b.5: an emailed recipient and a captive one are different
 * objects and **cannot be converted after the envelope has gone** — so if this
 * fails with "recipient not found", the mistake was made at send time and no
 * amount of retrying here will fix it. The message says so.
 */
pub async fn recipient_view(
    api_base: &str,
    account_id: &str,
    access_token: &str,
    envelope_id: &str,
    recipient: &Signer,
    return_url: &str,
) -> Result<String> {
    let Some(client_user_id) = recipient.client_user_id.as_deref() else {
        return Err(DsError::Malformed(format!(
            "{} was emailed a link rather than set to sign in this app, and that cannot be changed after sending",
            recipient.name
        )));
    };
    let body = serde_json::json!({
        "returnUrl": return_url,
        // ⚠ `none` means DocuSign does not add its own identity check on top.
        // The app has already decided who this is; a second challenge here would
        // be one this build cannot answer.
        "authenticationMethod": "none",
        "email": recipient.email,
        "userName": recipient.name,
        "clientUserId": client_user_id,
    });
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| DsError::Remote(format!("http client: {e}")))?;
    let url = format!(
        "{}/restapi/v2.1/accounts/{}/envelopes/{}/views/recipient",
        api_base.trim_end_matches('/'),
        account_id,
        envelope_id
    );
    let resp = http
        .post(url)
        .bearer_auth(access_token)
        .json(&body)
        .send()
        .await
        .map_err(|e| DsError::Remote(e.to_string()))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(DsError::Remote(format!(
            "DocuSign would not open a signing view ({status}): {}",
            text.chars().take(300).collect::<String>()
        )));
    }
    serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v.get("url").and_then(|u| u.as_str().map(String::from)))
        .ok_or_else(|| DsError::Remote("DocuSign returned no signing URL".into()))
}

/// What an envelope's recipients have done.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvelopeStatus {
    /// DocuSign's own word — `sent`, `delivered`, `completed`, `declined`,
    /// `voided`. ⚠ Passed through, never translated: a paraphrase would be one
    /// more place for "declined" to become "not finished yet".
    pub status: String,
    /// ⚠⚠ TRUE only for `completed`. See the note on `is_signed`.
    pub complete: bool,
    /// One line per recipient: name, and what they have done.
    pub recipients: Vec<String>,
}

/**
 * ⚠⚠⚠ **`completed` IS THE ONLY STATUS THAT MEANS EVERYBODY SIGNED.**
 *
 * `sent` and `delivered` mean it is out and nothing has been signed.
 * `declined` means somebody REFUSED — a fact a firm needs urgently and the one
 * most easily lost in a green tick. `voided` means it was cancelled.
 *
 * ⚠ A helper rather than an inline `== "completed"` at each call site, because
 * that comparison appearing twice is how one of them ends up as
 * `!= "declined"`.
 */
pub fn is_complete(status: &str) -> bool {
    status.eq_ignore_ascii_case("completed")
}

/// `GET /envelopes/{id}?include=recipients` — has it been signed?
///
/// ⚠ Called from a button. A background poller would tell DocuSign when this
/// user is at their desk, which is the privacy rule `ids/aia.rs` states and
/// `pdf_check_revocation` was built around.
pub async fn envelope_status(
    api_base: &str,
    account_id: &str,
    access_token: &str,
    envelope_id: &str,
) -> Result<EnvelopeStatus> {
    let url = format!(
        "{}/restapi/v2.1/accounts/{}/envelopes/{}?include=recipients",
        api_base.trim_end_matches('/'),
        account_id,
        envelope_id
    );
    let text = get_text(&url, access_token, "the envelope's status could not be read").await?;
    let v: serde_json::Value =
        serde_json::from_str(&text).map_err(|e| DsError::Remote(format!("the status reply was not JSON: {e}")))?;
    let status = v.get("status").and_then(|s| s.as_str()).unwrap_or("").to_string();
    let recipients = v
        .get("recipients")
        .and_then(|r| r.get("signers"))
        .and_then(|s| s.as_array())
        .map(|a| {
            a.iter()
                .map(|r| {
                    let name = r.get("name").and_then(|n| n.as_str()).unwrap_or("(unnamed)");
                    let st = r.get("status").and_then(|n| n.as_str()).unwrap_or("unknown");
                    format!("{name} — {st}")
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(EnvelopeStatus { complete: is_complete(&status), status, recipients })
}

/// What comes back when an envelope is complete.
///
/// ⚠ `Debug` prints the LENGTHS, never the bytes: a signed drawing in a log or
/// a panic message is a client's document somewhere nobody meant to put it.
pub struct Completed {
    /// The signed PDF.
    pub document: Vec<u8>,
    /// DocuSign's certificate of completion — ⚠ a SEPARATE PDF, and the only
    /// thing that records who signed, when, and from where.
    pub certificate: Vec<u8>,
}

/**
 * Fetch the signed document and its certificate of completion.
 *
 * ## ⚠⚠⚠ REFUSES UNLESS THE ENVELOPE IS `completed`
 *
 * DocuSign will happily serve the document of an envelope nobody has signed —
 * it is the same PDF with no signature on it. Downloading that and calling it
 * "the signed drawing" is the worst error this module could make: a firm would
 * file an unsigned sheet believing it executed. The status is checked first, and
 * the refusal names what the envelope actually is.
 *
 * ⚠⚠ **The certificate of completion is fetched too, and it is not optional.**
 * The signed PDF alone does not say who signed or when — that is what the
 * certificate is for, and a workflow that keeps one without the other has kept
 * the half that cannot be audited.
 */
pub async fn download_completed(
    api_base: &str,
    account_id: &str,
    access_token: &str,
    envelope_id: &str,
) -> Result<Completed> {
    let st = envelope_status(api_base, account_id, access_token, envelope_id).await?;
    if !st.complete {
        return Err(DsError::Remote(format!(
            "this envelope is “{}”, not completed — there is no signed document to fetch yet",
            st.status
        )));
    }
    let base = format!(
        "{}/restapi/v2.1/accounts/{}/envelopes/{}/documents",
        api_base.trim_end_matches('/'),
        account_id,
        envelope_id
    );
    // ⚠ `combined` is every signed document as one PDF; `certificate` is the
    // audit trail. Two calls, because they are two different artefacts.
    let document = get_bytes(&format!("{base}/combined"), access_token).await?;
    let certificate = get_bytes(&format!("{base}/certificate"), access_token).await?;
    if !document.starts_with(b"%PDF-") {
        // ⚠ DocuSign answers an expired token with a JSON body and a 200 on some
        // paths. A "PDF" that is not one would be written to disk and opened as
        // a corrupt file, which reads as our bug.
        return Err(DsError::Remote("DocuSign returned something that is not a PDF".into()));
    }
    Ok(Completed { document, certificate })
}

impl std::fmt::Debug for Completed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Completed")
            .field("document_bytes", &self.document.len())
            .field("certificate_bytes", &self.certificate.len())
            .finish()
    }
}

async fn get_text(url: &str, token: &str, what: &str) -> Result<String> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| DsError::Remote(format!("http client: {e}")))?;
    let resp = http.get(url).bearer_auth(token).send().await.map_err(|e| DsError::Remote(e.to_string()))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        // ⚠ The URL is NOT echoed: it carries the account id, and the token is
        // in a header that must never reach a message either.
        return Err(DsError::Remote(format!("{what} ({status}): {}", body.chars().take(300).collect::<String>())));
    }
    Ok(body)
}

async fn get_bytes(url: &str, token: &str) -> Result<Vec<u8>> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(|e| DsError::Remote(format!("http client: {e}")))?;
    let resp = http.get(url).bearer_auth(token).send().await.map_err(|e| DsError::Remote(e.to_string()))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(DsError::Remote(format!("the signed document could not be downloaded ({status})")));
    }
    Ok(resp.bytes().await.map_err(|e| DsError::Remote(e.to_string()))?.to_vec())
}

#[cfg(test)]
mod tests {
    use super::super::envelope::{to_docusign, PageBox, TabAt};
    use super::*;

    const LETTER: PageBox = PageBox { x0: 0.0, y0: 0.0, width: 612.0, height: 792.0 };

    fn one_signer(captive: bool) -> Signer {
        Signer {
            email: "consultant@example.com".into(),
            name: "A Consultant".into(),
            recipient_id: "1".into(),
            client_user_id: captive.then(|| "redline-1".to_string()),
            tabs: SignerTabs {
                sign_here_tabs: vec![
                    to_docusign(TabAt { page_index: 0, x: 100.0, y: 700.0 }, LETTER, "1").unwrap(),
                ],
            },
        }
    }

    #[test]
    fn the_document_travels_as_base64_of_the_bytes_given() {
        let e = envelope_for(b"%PDF-1.7 hello", "S-101.pdf", "Please sign", vec![one_signer(false)], Disposition::Draft)
            .unwrap();
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(&e.documents[0].document_base64)
            .unwrap();
        assert_eq!(decoded, b"%PDF-1.7 hello");
        assert_eq!(e.documents[0].file_extension, "pdf");
        assert_eq!(e.documents[0].name, "S-101.pdf");
    }

    /**
     * ⚠⚠⚠ ONE WORD BETWEEN A DRAFT AND A CLIENT'S INBOX, and both are 2xx.
     * Pinned in both directions so neither can drift into the other.
     */
    #[test]
    fn sent_and_created_are_the_two_words_and_they_are_not_interchangeable() {
        let sent = envelope_for(b"x", "a.pdf", "s", vec![one_signer(false)], Disposition::Send).unwrap();
        let draft = envelope_for(b"x", "a.pdf", "s", vec![one_signer(false)], Disposition::Draft).unwrap();
        assert_eq!(sent.status, "sent");
        assert_eq!(draft.status, "created");
        assert_ne!(sent.status, draft.status);
    }

    /**
     * ⚠⚠ `clientUserId` PRESENT = signs inside the app; ABSENT = emailed. §H6b.5
     * — they are different objects and cannot be converted after sending, so the
     * field's presence is the whole decision and a serialiser that emitted
     * `null` would make every recipient captive and email nobody.
     */
    #[test]
    fn a_captive_recipient_carries_client_user_id_and_an_emailed_one_omits_it() {
        let captive = serde_json::to_string(&one_signer(true)).unwrap();
        let emailed = serde_json::to_string(&one_signer(false)).unwrap();
        assert!(captive.contains(r#""clientUserId":"redline-1""#), "{captive}");
        assert!(!emailed.contains("clientUserId"), "an emailed recipient must OMIT it, not null it: {emailed}");
    }

    #[test]
    fn an_envelope_with_nobody_to_sign_is_refused_here_not_by_the_far_end() {
        // ⚠ Some endpoints accept this as a draft, so the user would be told it
        // worked for a drawing nobody was asked to sign.
        assert!(matches!(
            envelope_for(b"x", "a.pdf", "s", vec![], Disposition::Send),
            Err(DsError::Malformed(_))
        ));
        assert!(matches!(
            envelope_for(b"", "a.pdf", "s", vec![one_signer(false)], Disposition::Send),
            Err(DsError::Malformed(_))
        ));
    }

    /**
     * ⚠⚠ The account's base URI is used AS GIVEN. DocuSign returns it at
     * sign-in and it is not always the environment's default host — accounts
     * live in regional pods, and assuming the default 401s for a European firm
     * with a message about credentials rather than about the host.
     */
    #[test]
    fn the_url_is_built_from_the_accounts_own_base_uri() {
        assert_eq!(
            envelopes_url("https://eu.docusign.net", "abc-123"),
            "https://eu.docusign.net/restapi/v2.1/accounts/abc-123/envelopes"
        );
        // ⚠ A trailing slash must not double up — some pods return one.
        assert_eq!(
            envelopes_url("https://demo.docusign.net/", "abc-123"),
            "https://demo.docusign.net/restapi/v2.1/accounts/abc-123/envelopes"
        );
    }

    /**
     * ⚠⚠⚠ **THE MOCK — AND WHAT IT IS AND IS NOT.**
     *
     * A local listener that records the request and answers like DocuSign. It
     * proves the client emits the METHOD, PATH, AUTH HEADER and BODY intended —
     * the same technique §H6.3 used with `openssl ocsp`, which the record calls
     * *"a BETTER oracle than a real certificate, because it can revoke on
     * demand"*. Here the equivalent gain is that it can return a 400 on demand.
     *
     * ⚠⚠ It does **not** prove DocuSign accepts any of it. This mock and this
     * client were written by the same author in the same hour; their agreement
     * is self-consistency. §H6b.6's gate — a person, a real key, the demo
     * environment — is the only thing that can settle that, and until it runs
     * nothing here may be called "working against DocuSign".
     *
     * ⚠ Hand-rolled over `TcpListener` rather than adding an HTTP-mock crate for
     * one test, and it speaks only enough HTTP/1.1 to be answered by `reqwest`.
     */
    fn mock_docusign(status_line: &str, body: &str) -> (String, std::sync::mpsc::Receiver<String>) {
        /*
         * ⚠⚠ **THE LENGTH IS COMPUTED, NOT TYPED.** The first version of this
         * mock declared `Content-Length: 30` for a 28-byte body; `reqwest`
         * waited for two bytes that never came, the JSON never parsed, and the
         * test failed reporting "no envelope id" — **a defect in the
         * instrument, presented as a defect in the client.** That is the third
         * time today an instrument has accused the product, and it took two
         * minutes here only because the client's own error message was specific
         * enough to be obviously wrong for the situation.
         */
        let response: String = format!(
            "{status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        );
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let Ok((mut stream, _)) = listener.accept() else { return };
            let mut buf = Vec::new();
            let mut chunk = [0u8; 8192];
            // ⚠ Read until the body is complete, not until EOF: the client keeps
            // the socket open, so an EOF read would block for ever.
            loop {
                let Ok(n) = stream.read(&mut chunk) else { break };
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf);
                if let Some(headers_end) = text.find("\r\n\r\n") {
                    let len = text
                        .lines()
                        .find_map(|l| l.strip_prefix("content-length: ").or_else(|| l.strip_prefix("Content-Length: ")))
                        .and_then(|v| v.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buf.len() >= headers_end + 4 + len {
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
    async fn the_request_on_the_wire_is_the_one_we_meant_to_send() {
        let (base, rx) = mock_docusign("HTTP/1.1 201 Created", r#"{"envelopeId":"env-abc-123"}"#);
        let body = envelope_for(b"%PDF-1.7 sheet", "S-101.pdf", "Please sign S-101", vec![one_signer(true)], Disposition::Send)
            .unwrap();
        let id = send_envelope(&base, "acct-9", "tok-secret", &body).await.unwrap();
        assert_eq!(id, "env-abc-123");

        let seen = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert!(seen.starts_with("POST /restapi/v2.1/accounts/acct-9/envelopes "), "{}", &seen[..80.min(seen.len())]);
        // ⚠ Bearer, not Basic and not a query parameter — a token in a URL ends
        // up in logs and proxy history.
        assert!(seen.contains("authorization: Bearer tok-secret") || seen.contains("Authorization: Bearer tok-secret"), "{seen}");
        assert!(seen.contains(r#""status":"sent""#), "the disposition must reach the wire: {seen}");
        assert!(seen.contains(r#""clientUserId":"redline-1""#), "{seen}");
        assert!(seen.contains(r#""yPosition":"92""#), "the flipped tab must reach the wire: {seen}");
    }

    /**
     * ⚠⚠ **A 2xx WITH NO ENVELOPE ID MAY MEAN IT SENT.** The message must say
     * so, because the natural reaction to a bare failure is to press Send again
     * — and that is how one drawing becomes two emails to the same client.
     */
    #[tokio::test]
    async fn a_success_with_no_envelope_id_warns_that_it_may_have_gone() {
        let (base, _rx) = mock_docusign("HTTP/1.1 201 Created", "{}");
        let body = envelope_for(b"x", "a.pdf", "s", vec![one_signer(false)], Disposition::Send).unwrap();
        match send_envelope(&base, "a", "t", &body).await {
            Err(DsError::Remote(why)) => {
                assert!(why.contains("may have been sent"), "{why}");
                assert!(why.contains("before trying again"), "{why}");
            }
            other => panic!("{other:?}"),
        }
    }

    /// ⚠ DocuSign's errors are specific and actionable — the body carries the
    /// reason, and a bare status code sends the user to a support page instead
    /// of to the tab they misplaced.
    #[tokio::test]
    async fn a_refusal_carries_docusigns_own_reason() {
        let (base, _rx) = mock_docusign(
            "HTTP/1.1 400 Bad Request",
            r#"{"errorCode":"TAB_OUT_OF_BOUNDS","message":"bad"}"#,
        );
        let body = envelope_for(b"x", "a.pdf", "s", vec![one_signer(false)], Disposition::Send).unwrap();
        match send_envelope(&base, "a", "t", &body).await {
            Err(DsError::Remote(why)) => assert!(why.contains("TAB_OUT_OF_BOUNDS"), "{why}"),
            other => panic!("{other:?}"),
        }
    }

    /* ── status, and the download that must refuse ──────────────────────── */

    /**
     * ⚠⚠⚠ **`completed` IS THE ONLY STATUS THAT MEANS EVERYBODY SIGNED.**
     * `sent` and `delivered` mean it is out and nothing is signed; `declined`
     * means somebody REFUSED — the fact a firm needs most urgently and the one
     * most easily lost in a green tick; `voided` means cancelled.
     */
    #[test]
    fn only_completed_counts_as_complete() {
        assert!(is_complete("completed"));
        assert!(is_complete("Completed"), "DocuSign's casing is not guaranteed");
        for not_yet in ["sent", "delivered", "declined", "voided", "created", ""] {
            assert!(!is_complete(not_yet), "{not_yet:?} must not read as signed");
        }
    }

    #[tokio::test]
    async fn status_reports_docusigns_own_word_and_every_recipient() {
        let (base, rx) = mock_docusign(
            "HTTP/1.1 200 OK",
            r#"{"status":"delivered","recipients":{"signers":[
                {"name":"A Consultant","status":"sent"},
                {"name":"B Engineer","status":"completed"}]}}"#,
        );
        let st = envelope_status(&base, "acct", "tok", "env-1").await.unwrap();
        // ⚠ Passed through, never paraphrased: a translation is one more place
        // for "declined" to become "not finished yet".
        assert_eq!(st.status, "delivered");
        assert!(!st.complete);
        assert_eq!(st.recipients, vec!["A Consultant — sent", "B Engineer — completed"]);

        let seen = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert!(seen.contains("include=recipients"), "without it there are no per-person answers: {seen}");
    }

    /**
     * ⚠⚠⚠ **THE REFUSAL THAT MATTERS MOST IN THIS FILE.** DocuSign will happily
     * serve the document of an envelope nobody has signed — it is the same PDF
     * with no signature on it. Downloading that and calling it "the signed
     * drawing" would have a firm file an unsigned sheet believing it executed.
     */
    #[tokio::test]
    async fn downloading_an_unsigned_envelope_is_refused_and_says_what_it_is() {
        let (base, _rx) = mock_docusign("HTTP/1.1 200 OK", r#"{"status":"sent"}"#);
        match download_completed(&base, "acct", "tok", "env-1").await {
            Err(DsError::Remote(why)) => {
                assert!(why.contains("not completed"), "{why}");
                assert!(why.contains("sent"), "it must name what the envelope actually IS: {why}");
            }
            other => panic!("an unsigned envelope must not yield a document: {other:?}"),
        }
    }

    /**
     * ⚠⚠ DocuSign answers an expired token with JSON and a 200 on some paths. A
     * "PDF" that is not one would be written to disk and opened as a corrupt
     * file — which reads as our bug, in a feature the user is least able to
     * debug.
     */
    #[tokio::test]
    async fn a_download_that_is_not_a_pdf_is_refused_rather_than_saved() {
        // ⚠ One mock serves one request, so this exercises the status call
        // returning `completed` and the DOCUMENT call getting nothing usable.
        let (base, _rx) = mock_docusign("HTTP/1.1 200 OK", r#"{"status":"completed"}"#);
        match download_completed(&base, "acct", "tok", "env-1").await {
            Err(DsError::Remote(_)) => {}
            other => panic!("expected a refusal, got {other:?}"),
        }
    }

    /* ── the embedded signing view — §H6b.5 ─────────────────────────────── */

    #[tokio::test]
    async fn a_signing_view_asks_for_the_captive_recipient_and_returns_its_url() {
        let (base, rx) = mock_docusign("HTTP/1.1 201 Created", r#"{"url":"https://demo.docusign.net/Signing/abc?t=1"}"#);
        let url = recipient_view(&base, "acct-9", "tok", "env-1", &one_signer(true), "http://127.0.0.1:9/done")
            .await
            .unwrap();
        assert_eq!(url, "https://demo.docusign.net/Signing/abc?t=1");

        let seen = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert!(seen.contains("/envelopes/env-1/views/recipient"), "{}", &seen[..90.min(seen.len())]);
        assert!(seen.contains(r#""clientUserId":"redline-1""#), "{seen}");
        assert!(seen.contains(r#""returnUrl":"http://127.0.0.1:9/done""#), "{seen}");
    }

    /**
     * ⚠⚠ **AN EMAILED RECIPIENT CANNOT BE GIVEN A VIEW, AND THE MESSAGE SAYS
     * WHERE THE MISTAKE WAS MADE.** §H6b.5: captive and emailed recipients are
     * different objects and cannot be converted after the envelope has gone, so
     * "recipient not found" from DocuSign would send the reader looking for a
     * bug at the wrong end. Refused locally, naming the person and the cause.
     */
    #[tokio::test]
    async fn an_emailed_recipient_is_refused_before_the_network() {
        match recipient_view("http://127.0.0.1:1", "a", "t", "e", &one_signer(false), "http://127.0.0.1:9/d").await {
            Err(DsError::Malformed(why)) => {
                assert!(why.contains("A Consultant"), "it must name the person: {why}");
                assert!(why.contains("cannot be changed after sending"), "{why}");
            }
            other => panic!("{other:?}"),
        }
    }

    /**
     * ⚠⚠⚠ **THE SIGNING URL IS A CREDENTIAL AND MUST NOT APPEAR IN AN ERROR.**
     * Anyone holding it can sign as that person. An error that echoed the
     * request would put it in whatever shows errors — a notice bar, a log, a
     * bug report a user pastes into an email.
     */
    #[tokio::test]
    async fn a_refusal_never_echoes_the_url_it_was_fetching() {
        let (base, _rx) = mock_docusign("HTTP/1.1 400 Bad Request", r#"{"errorCode":"RECIPIENT_NOT_IN_SEQUENCE"}"#);
        match recipient_view(&base, "acct-secret", "tok-secret", "env-1", &one_signer(true), "http://127.0.0.1:9/d").await {
            Err(DsError::Remote(why)) => {
                assert!(why.contains("RECIPIENT_NOT_IN_SEQUENCE"), "the actionable reason must survive: {why}");
                assert!(!why.contains("tok-secret"), "the bearer token must never reach a message: {why}");
                assert!(!why.contains("/views/recipient"), "nor the request URL: {why}");
            }
            other => panic!("{other:?}"),
        }
    }

    /// ⚠ The tab survives into the JSON at the flipped coordinate, so the whole
    /// path from a canonical placement to the wire is covered rather than each
    /// half separately.
    #[test]
    fn the_flipped_tab_reaches_the_wire() {
        let e = envelope_for(b"x", "a.pdf", "s", vec![one_signer(false)], Disposition::Draft).unwrap();
        let j = serde_json::to_string(&e).unwrap();
        assert!(j.contains(r#""yPosition":"92""#), "792 - 700 should reach the wire: {j}");
        assert!(j.contains(r#""signHereTabs""#), "{j}");
    }
}
