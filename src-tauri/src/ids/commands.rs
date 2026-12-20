//! The IPC seam for digital IDs — §0.2's boundary, made concrete.
//!
//! ## ⚠⚠ WHAT CROSSES, AND WHAT NEVER DOES
//!
//! Out of here: `IdInfo` — subject, issuer, fingerprint, self-signed. All
//! public, all printable, none of it secret.
//!
//! In: a path, an id, a PEM, and — for exactly two verbs — a passphrase the user
//! just typed. That last one is irreducible (`commands/mod.rs` says so for API
//! keys and the reasoning is identical: something has to accept the keystrokes)
//! and it is used once and dropped. **Nothing here returns a passphrase, stores
//! one, or hands back a private key.**
//!
//! ⚠ Non-generic signatures on purpose: `invokeArgs.test.ts` parses
//! `#[tauri::command]` with a regex expecting `fn name(`, and a generic
//! parameter makes the command invisible to it — an unparsed command is one
//! nothing is checked against.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use super::{store, IdInfo};

/// `<app config>/digital-ids` — §H6.3's local directory, not the OS keychain.
fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("digital-ids"))
}

/// Every digital ID this user has. ⚠ Needs no passphrase — see the store's note
/// on why `cert.pem` lives beside `key.p12` rather than inside it.
#[tauri::command]
pub fn id_list(app: AppHandle) -> Result<Vec<IdInfo>, String> {
    store::list(&root(&app)?).map_err(|e| e.to_string())
}

/// Certificates this user has chosen to trust.
///
/// ⚠ A SEPARATE list from `id_list`, and the UI must keep them apart: these are
/// identities you can VERIFY against, never ones you can sign with.
#[tauri::command]
pub fn id_list_trusted(app: AppHandle) -> Result<Vec<IdInfo>, String> {
    store::list_trusted(&root(&app)?).map_err(|e| e.to_string())
}

/// Import a PKCS#12 from disk.
///
/// ⚠⚠ `passphrase` is used to decrypt and then dropped. It is not written to the
/// store, not echoed in the result, and not logged. The container is kept
/// exactly as it arrived — still protected by the user's own passphrase.
#[tauri::command]
pub fn id_import(app: AppHandle, path: String, passphrase: String) -> Result<IdInfo, String> {
    store::import(&root(&app)?, std::path::Path::new(&path), &passphrase).map_err(|e| e.to_string())
}

/// Generate a self-signed ID — what §H6.5's gate signs with.
#[tauri::command]
pub fn id_generate(
    app: AppHandle,
    common_name: String,
    passphrase: String,
    email: Option<String>,
    organization: Option<String>,
    organizational_unit: Option<String>,
    country: Option<String>,
) -> Result<IdInfo, String> {
    let details = store::GenerateDetails {
        email: email.as_deref(),
        organization: organization.as_deref(),
        organizational_unit: organizational_unit.as_deref(),
        country: country.as_deref(),
    };
    store::generate_with_details(&root(&app)?, &common_name, &passphrase, &details)
        .map_err(|e| e.to_string())
}

/// The PUBLIC certificate as PEM — what you send a counterparty.
#[tauri::command]
pub fn id_export(app: AppHandle, id: String) -> Result<String, String> {
    store::export_cert(&root(&app)?, &id).map_err(|e| e.to_string())
}

/// The PEM of a certificate the user has chosen to TRUST.
///
/// ⚠⚠ **A DIFFERENT LIST FROM `id_export`, and that is the whole reason this
/// exists as its own command.** `id_export` returns one of the user's OWN
/// identities; this returns one they merely believe. Serving both from one
/// command keyed on an id would mean a caller that passed the wrong id got a
/// certificate from the wrong list — silently, because both are PEM and both
/// look right.
///
/// ▶ `Feature_list.md:625` asks for *"importing, **exporting**, and managing
/// identity certificates"*. Import and manage shipped; export did not, and
/// `store::export_trusted` has existed unused behind it — reachable from three
/// call sites INSIDE this file and from nothing a user can press.
///
/// ⚠ Public material only, exactly like `id_export`. There is no private key in
/// a trusted certificate to leak — the user never had one.
#[tauri::command]
pub fn id_export_trusted(app: AppHandle, id: String) -> Result<String, String> {
    store::export_trusted(&root(&app)?, &id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn id_delete(app: AppHandle, id: String) -> Result<(), String> {
    store::delete(&root(&app)?, &id).map_err(|e| e.to_string())
}

/// Add someone else's certificate to the local trust store.
#[tauri::command]
pub fn id_trust(app: AppHandle, pem: String) -> Result<IdInfo, String> {
    store::trust(&root(&app)?, &pem).map_err(|e| e.to_string())
}

/// Stop trusting a certificate.
///
/// ⚠⚠ **The counterpart `id_trust` shipped without**, which made the trust
/// store one-way: a certificate accepted by mistake could only be removed by
/// deleting a folder by hand. A security decision you cannot reverse is worse
/// than one you cannot make.
///
/// ⚠ It removes the certificate from the TRUST list only. It does not touch
/// any digital ID of the user's own, which live in a different directory for
/// exactly this reason.
#[tauri::command]
pub fn id_untrust(app: AppHandle, id: String) -> Result<(), String> {
    store::untrust(&root(&app)?, &id).map_err(|e| e.to_string())
}

/// Sign a document with one of this user's digital IDs — §H6.3 Phase 3.
///
/// ## ⚠⚠⚠ IT WRITES A FILE AND RETURNS NOTHING, AND THAT IS THE DESIGN
///
/// The signature covers the bytes of the file it is embedded in. **Anything
/// that re-serialises those bytes destroys it** — and this app's save and
/// export paths go through pdf-lib, which rewrites the whole file. So the signed
/// document is written straight to disk and never enters the document model:
/// there is no code path from here back to a buffer someone could later "save".
///
/// ⚠ Same shape as `security.set`'s COPY-NOW rule, for the same reason and with
/// the same consequence — the OPEN document is untouched, and the protected copy
/// is a separate file.
///
/// ⚠⚠ `passphrase` crosses the bridge once, exactly as `id_import`'s does, and
/// for the same irreducible reason: something has to accept the keystrokes. It
/// is used and dropped. **And like `id_import`, this must never become a
/// conductor action** — an action's params reach the manifest, the MCP bridge
/// and a macro on disk.
/// ⚠⚠ `async`, and that is forced by the timestamp: RFC 3161 puts a NETWORK
/// ROUND TRIP in the middle of what looks like one operation. A blocking fetch
/// on a synchronous command would freeze the window while a TSA thinks.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignAppearanceInput {
    pub page: usize,
    pub rect: [f32; 4],
    pub show_name: bool,
    pub show_dn: bool,
    pub show_date: bool,
    pub show_reason: bool,
    pub show_location: bool,
    pub show_labels: bool,
    pub show_border: bool,
    pub graphic_layout: String,
    pub graphic_width: Option<u32>,
    pub graphic_height: Option<u32>,
    pub graphic_rgb_base64: Option<String>,
    pub graphic_alpha_base64: Option<String>,
}

#[tauri::command]
pub async fn pdf_sign(
    app: AppHandle,
    pdf_base64: String,
    output_path: String,
    id: String,
    passphrase: String,
    name: String,
    reason: String,
    location: String,
    timestamp_url: String,
    // `""` to sign, or one of `no-changes` / `form-fill` / `form-fill-and-annotate`
    // to CERTIFY at that level. ⚠ A string rather than a bool: certifying is not
    // "signing, but more" — it says what may still be changed afterwards, and
    // the three answers are different promises about the document's future.
    certify: String,
    target_field: Option<String>,
    appearance: Option<SignAppearanceInput>,
) -> Result<(), String> {
    use base64::Engine;
    use crate::pdf::sign::{embed, prepare, AppearanceGraphic, SignAppearance, SignOptions};

    let base = base64::engine::general_purpose::STANDARD
        .decode(pdf_base64.as_bytes())
        .map_err(|e| format!("the document could not be read: {e}"))?;

    let dir = super::store::id_dir(&root(&app)?, &id).map_err(|e| e.to_string())?;
    let p12 = std::fs::read(dir.join("key.p12"))
        .map_err(|e| format!("that digital ID has no key on this machine: {e}"))?;
    let signer = super::signer::load(&p12, &passphrase).map_err(|e| e.to_string())?;
    let (dn, email) = super::read_cert(&dir)
        .ok()
        .map(|der| {
            let (_, dn, email) = super::cert_dn_parts(&der);
            (dn, email)
        })
        .unwrap_or_default();

    let parsed_appearance = if let Some(a) = appearance {
        let graphic = if let (Some(w), Some(h), Some(rgb_b64)) =
            (a.graphic_width, a.graphic_height, a.graphic_rgb_base64)
        {
            let rgb = base64::engine::general_purpose::STANDARD
                .decode(rgb_b64.as_bytes())
                .map_err(|e| format!("signature graphic RGB could not be decoded: {e}"))?;
            let alpha = match a.graphic_alpha_base64 {
                Some(alpha_b64) if !alpha_b64.is_empty() => Some(
                    base64::engine::general_purpose::STANDARD
                        .decode(alpha_b64.as_bytes())
                        .map_err(|e| format!("signature graphic alpha could not be decoded: {e}"))?,
                ),
                _ => None,
            };
            Some(AppearanceGraphic { width: w, height: h, rgb, alpha })
        } else {
            None
        };
        Some(SignAppearance {
            page: a.page,
            rect: a.rect,
            show_name: a.show_name,
            show_dn: a.show_dn,
            show_date: a.show_date,
            show_reason: a.show_reason,
            show_location: a.show_location,
            show_labels: a.show_labels,
            show_border: a.show_border,
            graphic,
            graphic_layout: a.graphic_layout,
        })
    } else {
        None
    };

    let opts = SignOptions {
        name,
        distinguished_name: dn,
        reason,
        location,
        contact_info: email.unwrap_or_default(),
        signed_at: pdf_date_now(),
        kind: crate::pdf::sign::SigKind::Signature,
        // ⚠ An unrecognised level is an ERROR, not "sign instead". Silently
        // producing an ordinary signature for somebody who asked to certify
        // gives them a document that promises nothing they were told it did.
        certify: match certify.as_str() {
            "" => None,
            "no-changes" => Some(crate::pdf::sign::DocMdp::NoChanges),
            "form-fill" => Some(crate::pdf::sign::DocMdp::FormFill),
            "form-fill-and-annotate" => Some(crate::pdf::sign::DocMdp::FormFillAndAnnotate),
            other => return Err(format!("{other:?} is not a certification level")),
        },
        target_field: target_field.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()),
        appearance: parsed_appearance,
    };

    /*
     * ⚠ `prepare` / `assemble` / `embed` rather than `pdf::sign::sign`, whose
     * closure is synchronous. The timestamp has to be fetched BETWEEN signing
     * and assembly — it is taken over the signature value and rides in
     * `unsignedAttrs` — so the three steps are spelled out here.
     */
    let prepared = prepare(&base, &opts).map_err(|e| e.to_string())?;
    let sig = super::signer::sign_attributes(&signer, &prepared.digest(), cms_time_now())
        .map_err(|e| e.to_string())?;

    /*
     * ⚠⚠⚠ **A CONFIGURED TSA THAT FAILS FAILS THE SIGNING.** Falling back to an
     * untimestamped signature would hand the user a different artefact from the
     * one they asked for — one that reads *"Signing time is from the clock on
     * the signer's computer"* to every recipient, for years, with nothing on
     * screen to say so. `?` here, deliberately, not `.unwrap_or(None)`.
     */
    let token = if timestamp_url.trim().is_empty() {
        None
    } else {
        Some(
            super::timestamp::fetch(timestamp_url.trim(), sig.value())
                .await
                .map_err(|e| e.to_string())?,
        )
    };
    let cms = super::signer::assemble(&signer, &sig, token.as_deref()).map_err(|e| e.to_string())?;
    let signed = embed(&prepared, &cms).map_err(|e| e.to_string())?;

    std::fs::write(&output_path, signed)
        .map_err(|e| format!("the signed document could not be written: {e}"))
}

/// `D:YYYYMMDDHHmmSS+00'00'` — the PDF date the reader displays.
///
/// ⚠ UTC, and it SAYS so. A local time written without its offset is read as
/// UTC by every parser, which silently shifts a signature's stated time by
/// however far the signer is from Greenwich.
pub(super) fn pdf_date_now() -> String {
    let now = time::OffsetDateTime::now_utc();
    format!(
        "D:{:04}{:02}{:02}{:02}{:02}{:02}+00'00'",
        now.year(),
        now.month() as u8,
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    )
}

/// The same instant, as the CMS `signingTime` attribute.
///
/// ⚠⚠ Both times are the SIGNER'S OWN CLAIM and prove nothing — a trustworthy
/// one needs an RFC 3161 timestamp authority, which is §H6.3 Phase 4 and is not
/// built. They are here because a reader shows them, not because they attest.
fn cms_time_now() -> x509_cert::time::Time {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    x509_cert::time::Time::UtcTime(
        der::asn1::UtcTime::from_unix_duration(std::time::Duration::from_secs(secs))
            .expect("the current time is within UTCTime's range until 2049"),
    )
}

/// Check every signature in a document — `spec_hard.md` §H6.4.
///
/// ## ⚠⚠ IT RETURNS FINDINGS, NEVER A VERDICT
///
/// Five independent questions come back separately — coverage, digest,
/// signature, identity, validity dates — because collapsing them loses the only
/// thing that makes a signature UI usable. §H6.4: *"Claiming a good signature is
/// bad is the worst error this subsystem can make."*
///
/// ⚠ The trust store is the LOCAL one the user filled. No AATL, no EUTL, no
/// system roots — an unknown issuer is the ordinary state of a self-signed
/// identity and must never render as a bad signature.
///
/// ⚠ No passphrase and no key: verifying is entirely public. It is safe as a
/// conductor action in a way `pdf_sign` is not.

/**
 * Everything this build will end a chain at — §H6.6's two sources.
 *
 * ⚠⚠ `trust_system_roots` is a SETTING the user controls, passed in from the
 * webview rather than read here, because it is a policy decision a firm makes
 * and not a fact about the machine. ⚠ The system store is a **TLS** root
 * program; `ids/anchors.rs` says why that matters and why the verdict names
 * which source vouched.
 *
 * ⚠ A failure to read the explicit store is an empty list, not an error: one
 * unreadable file in the trust store must not stop a document being checked.
 */
fn anchors_for(app: &AppHandle, trust_system_roots: bool) -> Vec<super::anchors::Anchor> {
    let Ok(dir) = root(app) else {
        return super::anchors::all(Vec::new(), trust_system_roots);
    };
    let explicit: Vec<Vec<u8>> = super::store::list_trusted(&dir)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|i| super::store::export_trusted(&dir, &i.id).ok())
        .filter_map(|pem| super::pem_to_der(&pem).ok())
        .collect();
    super::anchors::all(explicit, trust_system_roots)
}

#[tauri::command]
pub fn pdf_verify(
    app: AppHandle,
    pdf_base64: String,
    trust_system_roots: bool,
) -> Result<Vec<crate::pdf::verify::Verdict>, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(pdf_base64.as_bytes())
        .map_err(|e| format!("the document could not be read: {e}"))?;
    /*
     * ⚠ Best-effort: a trust store that cannot be read means NOTHING is
     * trusted, which is fail-closed. It must not stop a document being checked.
     * ⚠⚠ The CERTIFICATES, not their fingerprints — a chain can only be climbed
     * to an anchor the verifier actually holds, and a `.p12` stops at the
     * intermediate. One unreadable entry is skipped, not fatal.
     */
    let trusted = anchors_for(&app, trust_system_roots);
    crate::pdf::verify::verify(&bytes, &trusted).map_err(|e| e.to_string())
}

/// Add a document timestamp — LTV, `spec_hard.md` §H6.3 Phase 4.
///
/// ## ⚠⚠ IT NEEDS NO IDENTITY, AND THAT IS THE POINT
///
/// A `/DocTimeStamp` says *when*, not *who*. No key, no passphrase, no digital
/// ID — anybody can timestamp a document, including one somebody else signed.
/// It proves the file existed in this exact form at a time a third party
/// vouches for, and it is what keeps an earlier signature checkable after its
/// certificate expires.
///
/// ⚠ Appended as its own incremental revision, so the signature already in the
/// file stays valid over its original range.
///
/// ⚠⚠ Writes a NEW file for the same reason `pdf_sign` does: every save path
/// here rewrites the whole document and would destroy what it is timestamping.
#[tauri::command]
pub async fn pdf_timestamp_document(
    pdf_base64: String,
    output_path: String,
    timestamp_url: String,
) -> Result<(), String> {
    use base64::Engine;
    use crate::pdf::sign::{embed, prepare, SigKind, SignOptions};

    if timestamp_url.trim().is_empty() {
        return Err("a timestamp authority is required — set one in the Digital IDs panel".into());
    }
    let base = base64::engine::general_purpose::STANDARD
        .decode(pdf_base64.as_bytes())
        .map_err(|e| format!("the document could not be read: {e}"))?;

    let opts = SignOptions {
        kind: SigKind::DocumentTimestamp,
        signed_at: pdf_date_now(),
        ..Default::default()
    };
    let prepared = prepare(&base, &opts).map_err(|e| e.to_string())?;
    /*
     * ⚠⚠⚠ THE TSA SIGNS THE DOCUMENT DIGEST, not a signature value. That is the
     * difference from the timestamp inside a signature: this one attests to the
     * FILE, and `/Contents` holds the returned token ITSELF rather than a CMS
     * structure built around it.
     */
    let token = super::timestamp::fetch_over_digest(timestamp_url.trim(), &prepared.digest())
        .await
        .map_err(|e| e.to_string())?;
    let out = embed(&prepared, &token).map_err(|e| e.to_string())?;
    std::fs::write(&output_path, out)
        .map_err(|e| format!("the timestamped document could not be written: {e}"))
}

/// One signature's revocation answer.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RevocationReport {
    pub field: String,
    /// `good` | `revoked` | `unknown`. ⚠ A STRING rather than a bool, because
    /// there are three answers and two of them are not "fine".
    pub status: String,
    /// Why, when the answer is `unknown`. ⚠ Always populated for `unknown`:
    /// "we could not ask" and "the responder does not know this certificate"
    /// are different facts and a panel that conflates them is lying by omission.
    pub detail: String,
    /// Epoch seconds, when the responder gave one.
    pub revoked_at: Option<i64>,
    /// `ocsp` | `crl` | `""` — **which channel actually answered.**
    ///
    /// ⚠ Shown, not merely recorded. An OCSP response was generated for this
    /// question minutes ago; a CRL is a periodic publication that may be a week
    /// old and still perfectly valid. Both are "good", and a panel that renders
    /// them as the same green tick has flattened something a reader checking a
    /// contract would want to know.
    pub source: String,
}

/// Ask each signature's issuer whether the certificate has been revoked.
///
/// ## ⚠⚠⚠ OPT-IN, AND THAT IS A PRIVACY DECISION
///
/// This makes a NETWORK REQUEST to the certificate authority. Doing it
/// automatically when a document opens would tell that CA **which documents
/// this user opens and when** — so it is a button, never a side effect of
/// opening a file. Acrobat treats it as a preference for the same reason.
///
/// ⚠⚠ `unknown` is never "fine". A signature whose revocation could not be
/// established is exactly as unproven as one nobody asked about.
#[tauri::command]
pub async fn pdf_check_revocation(
    app: AppHandle,
    pdf_base64: String,
    trust_system_roots: bool,
) -> Result<Vec<RevocationReport>, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(pdf_base64.as_bytes())
        .map_err(|e| format!("the document could not be read: {e}"))?;
    /*
     * ⚠ The anchors' DER, for building a PATH — not for deciding trust. A
     * system root in the pool lets a chain REACH its issuer; whether that
     * issuer is believed is `verify`'s question and it names the source.
     */
    let trusted: Vec<Vec<u8>> =
        anchors_for(&app, trust_system_roots).into_iter().map(|a| a.der).collect();

    let mut out = Vec::new();
    for (field, leaf, issuer) in crate::pdf::verify::signers(&bytes, &trusted).map_err(|e| e.to_string())? {
        /*
         * ⚠⚠ **If the file did not carry the issuer, ASK THE CERTIFICATE WHERE
         * IT IS.** Many signers embed the leaf alone, so "the issuer is not in
         * the file" was the answer for a large share of real documents — a true
         * statement that ends the conversation, when the missing certificate is
         * public and its address is written in the leaf.
         *
         * ⚠⚠⚠ A fetched issuer is used to ASK THE REVOCATION QUESTION, never to
         * decide trust: `aia::fetch_issuer` returns only a certificate that
         * verifies the leaf's own signature, and nothing here adds it to the
         * trust store.
         *
         * ⚠ Only reached inside this command, which the user pressed a button
         * to run. Fetching tells a CA that this user opened a document signed by
         * their customer — the same privacy fact that makes this whole command
         * opt-in.
         */
        let issuer = match issuer {
            Some(i) => Some(i),
            None => super::aia::fetch_issuer(&leaf).await,
        };
        let report = match issuer {
            // ⚠ No issuer means no question can be ASKED. Not an error, and
            // certainly not "good".
            None => RevocationReport {
                field,
                status: "unknown".into(),
                detail: "the certificate that issued this one is not in the file, and it names no address to fetch it from — so there is nobody to ask".into(),
                revoked_at: None,
                source: String::new(),
            },
            // ⚠ `revocation::check`, not `ocsp::check` — OCSP first, then the
            // certificate's CRL. The order and the fallback rule live in that
            // one module so the LTV gather cannot drift away from this.
            Some(issuer) => {
                let answer = super::revocation::check(&leaf, &issuer).await;
                let source = answer.source.as_str().to_string();
                match answer.status {
                    super::ocsp::Status::Good => RevocationReport {
                        field,
                        status: "good".into(),
                        detail: String::new(),
                        revoked_at: None,
                        source,
                    },
                    super::ocsp::Status::Revoked(at) => RevocationReport {
                        field,
                        status: "revoked".into(),
                        detail: "the certificate authority reports this certificate as revoked".into(),
                        revoked_at: at,
                        source,
                    },
                    super::ocsp::Status::Unknown(why) => RevocationReport {
                        field,
                        status: "unknown".into(),
                        detail: why,
                        revoked_at: None,
                        source,
                    },
                }
            }
        };
        out.push(report);
    }
    Ok(out)
}

/// Add long-term validation material and a document timestamp — §H6.3 Phase 4.
///
/// ## ⚠⚠ WHAT "LONG-TERM" ACTUALLY BUYS
///
/// Checking a signature normally means going and asking: fetching the issuer's
/// certificate, asking a responder whether it was revoked. **In ten years the
/// responder will not answer and the CA may not exist.** This gathers those
/// answers now and writes them into the document, then timestamps the result so
/// a reader can see the material was there before anything expired.
///
/// ⚠⚠ **A partial answer is REPORTED, not hidden.** Every gap — a missing
/// intermediate, an unreachable responder, a revoked certificate — comes back in
/// `gaps`. A `/DSS` written over a partial answer looks exactly like one written
/// over a whole answer, and only that list can tell them apart.
///
/// ⚠ Network: one OCSP request per certificate in each path, plus the timestamp.
#[tauri::command]
pub async fn pdf_add_ltv(
    app: AppHandle,
    pdf_base64: String,
    trust_system_roots: bool,
    output_path: String,
    timestamp_url: String,
) -> Result<Vec<String>, String> {
    use base64::Engine;
    use crate::pdf::sign::{embed, prepare, SigKind, SignOptions};

    if timestamp_url.trim().is_empty() {
        return Err("a timestamp authority is required — set one in the Digital IDs panel".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(pdf_base64.as_bytes())
        .map_err(|e| format!("the document could not be read: {e}"))?;

    /*
     * ⚠ The anchors' DER, for building a PATH — not for deciding trust. A
     * system root in the pool lets a chain REACH its issuer; whether that
     * issuer is believed is `verify`'s question and it names the source.
     */
    let trusted: Vec<Vec<u8>> =
        anchors_for(&app, trust_system_roots).into_iter().map(|a| a.der).collect();

    let signers = crate::pdf::verify::signers(&bytes, &trusted).map_err(|e| e.to_string())?;
    if signers.is_empty() {
        return Err("this document has no signatures to add validation material for".into());
    }

    let mut gaps = Vec::new();
    let mut material = Vec::new();
    for (field, leaf, _issuer) in &signers {
        let pool = crate::pdf::verify::certificate_pool(&bytes, field, &trusted)
            .map_err(|e| e.to_string())?;
        let g = super::ltv::gather(leaf, &pool).await.map_err(|e| e.to_string())?;
        for why in &g.gaps {
            gaps.push(format!("{field}: {why}"));
        }
        let Some(contents) = crate::pdf::verify::signature_contents(&bytes, field).map_err(|e| e.to_string())?
        else {
            gaps.push(format!("{field}: its /Contents could not be read"));
            continue;
        };
        material.push(crate::pdf::dss::Material {
            certs: g.certs,
            ocsps: g.ocsps,
            crls: g.crls,
            signature_contents: contents,
        });
    }

    let with_dss = crate::pdf::dss::add_dss(&bytes, &material).map_err(|e| e.to_string())?;
    /*
     * ⚠⚠ The `/DocTimeStamp` is not optional here. The point of a `/DSS` is that
     * the material was gathered while it was still checkable — and only a
     * timestamp over the revision containing it can show that. Writing the DSS
     * and stopping produces a document that carries evidence with no date on it.
     */
    let opts = SignOptions {
        kind: SigKind::DocumentTimestamp,
        signed_at: pdf_date_now(),
        ..Default::default()
    };
    let prepared = prepare(&with_dss, &opts).map_err(|e| e.to_string())?;
    let token = super::timestamp::fetch_over_digest(timestamp_url.trim(), &prepared.digest())
        .await
        .map_err(|e| e.to_string())?;
    let out = embed(&prepared, &token).map_err(|e| e.to_string())?;
    std::fs::write(&output_path, out)
        .map_err(|e| format!("the document could not be written: {e}"))?;
    Ok(gaps)
}

/// One file's outcome in a batch sign.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchSignResult {
    pub input: String,
    /// Where it was written, when it was.
    pub output: Option<String>,
    /// Why it was not, when it was not. ⚠ Exactly one of these two is set.
    pub error: Option<String>,
}

/// Sign or certify a batch of documents — `spec_hard.md` §H6.3 Phase 5.
///
/// ## ⚠⚠⚠ IT NEVER SKIPS SILENTLY
///
/// §H6.3 Phase 5 makes this the requirement, not a nicety: *"a serial loop that
/// reports per-file success or failure and never skips silently."* **Every input
/// produces a row**, and a row carries either an output path or a reason. A file
/// that vanished from the list would be indistinguishable from one that was
/// never given — and on a drawing set that is a sheet issued unsigned.
///
/// ⚠ Serial, deliberately. Signing is I/O-bound and `spec.md` §33's parallel
/// worker pool is premature; a serial loop also keeps the per-file report in the
/// order the user gave, which is how they will read it.
///
/// ## ⚠⚠ THE KEY IS OPENED ONCE
///
/// Not once per file: eighty sheets would mean eighty PKCS#12 decryptions of the
/// same container. ⚠ And the passphrase crosses the bridge ONCE for the whole
/// run rather than once per document.
///
/// ⚠ A file that is already signed is signed AGAIN, as a second signature — that
/// is what countersigning is, and refusing it would break the ordinary case of a
/// set that an engineer has already signed and a manager now signs too.
#[tauri::command]
pub async fn pdf_batch_sign(
    app: AppHandle,
    paths: Vec<String>,
    output_dir: String,
    id: String,
    passphrase: String,
    name: String,
    reason: String,
    certify: String,
    timestamp_url: String,
) -> Result<Vec<BatchSignResult>, String> {
    use crate::pdf::sign::{DocMdp, SigKind, SignOptions};

    if paths.is_empty() {
        return Err("no files were given".into());
    }
    let certify = match certify.as_str() {
        "" => None,
        "no-changes" => Some(DocMdp::NoChanges),
        "form-fill" => Some(DocMdp::FormFill),
        "form-fill-and-annotate" => Some(DocMdp::FormFillAndAnnotate),
        other => return Err(format!("{other:?} is not a certification level")),
    };
    /*
     * ⚠⚠ **CERTIFYING A BATCH IS REFUSED ON A FILE THAT IS ALREADY CERTIFIED,
     * PER FILE.** `prepare` raises it and the loop records it as that file's
     * error — it must not stop the run, because one already-certified sheet in
     * a set of eighty is a fact about that sheet, not about the job.
     */
    let dir = super::store::id_dir(&root(&app)?, &id).map_err(|e| e.to_string())?;
    let p12 = std::fs::read(dir.join("key.p12"))
        .map_err(|e| format!("that digital ID has no key on this machine: {e}"))?;
    // ⚠ ONCE for the whole run — see above.
    let signer = super::signer::load(&p12, &passphrase).map_err(|e| e.to_string())?;

    let out_dir = std::path::Path::new(&output_dir);
    let mut results = Vec::with_capacity(paths.len());
    for path in &paths {
        let input = std::path::Path::new(path);
        let short = input
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.clone());
        // ⚠ Each step's failure is THIS FILE's error and nothing else's.
        let row = match sign_one(
            input,
            out_dir,
            &short,
            &signer,
            &SignOptions {
                name: name.clone(),
                reason: reason.clone(),
                signed_at: pdf_date_now(),
                certify,
                kind: SigKind::Signature,
                ..Default::default()
            },
            timestamp_url.trim(),
        )
        .await
        {
            Ok(written) => BatchSignResult { input: short, output: Some(written), error: None },
            Err(why) => BatchSignResult { input: short, output: None, error: Some(why) },
        };
        results.push(row);
    }
    Ok(results)
}

async fn sign_one(
    input: &std::path::Path,
    out_dir: &std::path::Path,
    short: &str,
    signer: &super::signer::Signer,
    opts: &crate::pdf::sign::SignOptions,
    timestamp_url: &str,
) -> std::result::Result<String, String> {
    use crate::pdf::sign::{embed, prepare};
    let base = std::fs::read(input).map_err(|e| format!("could not be read: {e}"))?;
    let prepared = prepare(&base, opts).map_err(|e| e.to_string())?;
    let sig = super::signer::sign_attributes(signer, &prepared.digest(), cms_time_now())
        .map_err(|e| e.to_string())?;
    let token = if timestamp_url.is_empty() {
        None
    } else {
        Some(
            super::timestamp::fetch(timestamp_url, sig.value())
                .await
                .map_err(|e| e.to_string())?,
        )
    };
    let cms = super::signer::assemble(signer, &sig, token.as_deref()).map_err(|e| e.to_string())?;
    let signed = embed(&prepared, &cms).map_err(|e| e.to_string())?;
    // ⚠ A NEW file in the output directory, never the input: signing in place
    // would destroy the original the moment anything after this failed.
    let stem = short.strip_suffix(".pdf").unwrap_or(short);
    let out = out_dir.join(format!("{stem}-signed.pdf"));
    std::fs::write(&out, signed).map_err(|e| format!("could not be written: {e}"))?;
    Ok(out.to_string_lossy().into_owned())
}

/// Probe installed PKCS#11 modules and connected smart-card / USB signing tokens.
#[tauri::command]
pub fn pkcs11_probe(module_path: Option<String>) -> super::pkcs11::Pkcs11ProbeResult {
    super::pkcs11::probe_pkcs11(module_path.as_deref())
}
