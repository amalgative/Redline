//! Digital IDs — `spec_hard.md` §H6.3 Phase 2, scoped in `docs/DIGITAL_IDS.md`.
//!
//! ## ⚠⚠⚠ THIS MANAGES IDENTITIES. IT DOES NOT SIGN ANYTHING.
//!
//! §H6.3 splits the work deliberately, and the split is easy to lose: Phase 2 is
//! *"import a PKCS#12, generate a self-signed ID, list/export certificates"*.
//! **Signing is Phase 3** and needs `pdf/sign.rs` on top of the incremental
//! writer. A panel that manages credentials the app cannot yet use is the
//! expected intermediate state, and `docs/DIGITAL_IDS.md` §1 says to choose it
//! knowingly rather than discover it.
//!
//! ## ⚠⚠ §0.2 — PRIVATE MATERIAL NEVER CROSSES THE IPC BRIDGE
//!
//! The passphrase, the PKCS#12 bytes and the private key are **Rust-side only**.
//! This follows the seam `commands/mod.rs` already established for API keys, and
//! the note there states the honest limit:
//!
//! > The value still passes through the webview once, in the `<input>` the user
//! > types into. That is irreducible: something has to accept the keystrokes.
//! > What changes is that it is never stored, never re-read, and never survives
//! > the save.
//!
//! So a passphrase reaches `import` once, decrypts, and is dropped. **Nothing
//! here ever returns it, stores it, or hands back a private key.** What crosses
//! back is public: subject, issuer, validity, fingerprint.
//!
//! ⚠ And therefore `id.import` as a CONDUCTOR ACTION takes a PATH and never a
//! passphrase — an action's params land in `manifest()`, in the MCP bridge's
//! traffic, and in an Action Wizard macro on disk.
//!
//! ## The store — §H6.3: a local directory, NOT the OS keychain
//!
//! `<app config>/digital-ids/<id>/`:
//!   - `cert.pem`  the leaf certificate. **Public, stored in the clear.**
//!   - `key.p12`   the PKCS#12 exactly as imported, still passphrase-protected.
//!   - `meta.json` a CACHE of what the certificate says.
//!
//! ⚠⚠ **`cert.pem` is separate ON PURPOSE, and it is what makes listing
//! possible.** A PKCS#12 encrypts its certificates too, so deriving a list from
//! `key.p12` would demand the passphrase every time the panel painted. The
//! certificate is public by definition, so it is kept in the clear beside the
//! key and the list needs no secret at all.
//!
//! ⚠ `meta.json` is a CACHE, never the truth — the same discipline `formWrite.ts`
//! states for form fields. Listing re-derives from `cert.pem`, so an id whose
//! certificate someone replaced by hand reports what is actually there.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

pub mod aia;
pub mod anchors;
pub mod commands;
pub mod ltv;
pub mod crl;
pub mod ocsp;
pub mod pkcs11;
pub mod revocation;
pub mod signer;
pub mod store;
pub mod timestamp;

/// What can go wrong. ⚠ One variant per CAUSE — §H6.3's rule that the states
/// must stay distinct, applied below the level of signature status.
#[derive(Debug)]
pub enum IdError {
    /// ⚠⚠ THE ONE THE GATE NAMES. `docs/DIGITAL_IDS.md` §4: *"A wrong passphrase
    /// reports 'wrong passphrase' and not 'invalid file' — a user who is told
    /// their key is corrupt when they mistyped will go looking for a backup they
    /// do not need."* PKCS#12 carries a MAC over the whole file keyed by the
    /// password, so a bad password fails THAT and is distinguishable.
    WrongPassphrase,
    /// Parsed as PKCS#12 but there is no private key + certificate in it.
    NoKeyChain,
    /// Not a PKCS#12 at all, or one this build cannot read. Carries the reason.
    Unreadable(String),
    /// The store could not be read or written.
    Io(String),
    /// No id with that name.
    NotFound(String),
}

impl std::fmt::Display for IdError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            IdError::WrongPassphrase => write!(f, "wrong passphrase"),
            IdError::NoKeyChain => {
                write!(f, "the file has no private key with a certificate in it")
            }
            IdError::Unreadable(why) => write!(f, "the file could not be read: {why}"),
            IdError::Io(why) => write!(f, "the digital-ID store could not be used: {why}"),
            IdError::NotFound(id) => write!(f, "no digital ID called {id:?}"),
        }
    }
}

pub type Result<T> = std::result::Result<T, IdError>;

/// The PUBLIC half of a digital ID — everything TypeScript is ever told.
///
/// ⚠ There is deliberately no field for the key, the passphrase or the PKCS#12
/// bytes. §0.2 is enforced by this type's shape, not by remembering.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IdInfo {
    /// Folder name in the store — the handle TypeScript passes back.
    pub id: String,
    pub subject: String,
    pub common_name: String,
    pub dn: String,
    pub issuer: String,
    /// ⚠ Lowercase hex SHA-256 of the DER, which is what every other tool shows.
    pub fingerprint: String,
    /// True when subject == issuer. ⚠ Shown, not hidden: a self-signed ID is
    /// perfectly usable and will read as "untrusted issuer" to a counterparty,
    /// and saying so here is cheaper than surprising them later.
    pub self_signed: bool,
}

/// SHA-256 of DER, lowercase hex.
pub fn fingerprint(der: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(der);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// DER → PEM, the form every other tool imports.
pub fn der_to_pem(der: &[u8]) -> String {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(der);
    let mut out = String::from("-----BEGIN CERTIFICATE-----\n");
    for chunk in b64.as_bytes().chunks(64) {
        out.push_str(std::str::from_utf8(chunk).unwrap_or_default());
        out.push('\n');
    }
    out.push_str("-----END CERTIFICATE-----\n");
    out
}

/// Read a PKCS#12 and return its leaf certificate DER.
///
/// ⚠⚠ **The passphrase is borrowed and dropped here.** It is not stored, not
/// echoed, and not part of anything this function returns — see §0.2 above.
pub fn leaf_cert_from_p12(bytes: &[u8], passphrase: &str) -> Result<Vec<u8>> {
    use p12_keystore::{KeyStore, Pkcs12ImportPolicy};
    let ks = KeyStore::from_pkcs12(bytes, passphrase, Pkcs12ImportPolicy::Relaxed).map_err(|e| {
        // ⚠ The MAC is keyed by the password, so a MAC failure IS a wrong
        // passphrase. Collapsing it into "unreadable" is the exact mistake the
        // gate calls out.
        if matches!(e, p12_keystore::error::Error::MacError(_)) {
            IdError::WrongPassphrase
        } else {
            IdError::Unreadable(e.to_string())
        }
    })?;
    let (_, chain) = ks.private_key_chain().ok_or(IdError::NoKeyChain)?;
    // ⚠ The LEAF is first by this crate's contract ("the leaf (entity)
    // certificate must be the first in the list"). Taking the last would hand
    // back the ROOT — a certificate that identifies the CA, not the user.
    let leaf = chain.certs().first().ok_or(IdError::NoKeyChain)?;
    Ok(leaf.as_der().to_vec())
}

/// Subject and issuer as text, from DER.
pub fn subject_issuer(der: &[u8]) -> Result<(String, String)> {
    let c = p12_keystore::Certificate::from_der(der)
        .map_err(|e| IdError::Unreadable(format!("certificate: {e}")))?;
    Ok((c.subject().to_string(), c.issuer().to_string()))
}

fn decode_atv_string(atv: &x509_cert::attr::AttributeTypeAndValue) -> String {
    use der::asn1::{Ia5StringRef, PrintableStringRef, TeletexStringRef, Utf8StringRef};
    use der::Tagged;
    let val = &atv.value;
    if let Ok(s) = Utf8StringRef::try_from(val) {
        return s.as_str().trim().to_string();
    }
    if let Ok(s) = PrintableStringRef::try_from(val) {
        return s.as_str().trim().to_string();
    }
    if let Ok(s) = Ia5StringRef::try_from(val) {
        return s.as_str().trim().to_string();
    }
    if let Ok(s) = TeletexStringRef::try_from(val) {
        return s.as_str().trim().to_string();
    }
    if val.tag() == der::Tag::BmpString {
        let bytes = val.value();
        let u16s: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&u16s).trim().to_string();
    }
    String::from_utf8_lossy(val.value()).trim().to_string()
}

/// Extract `(common_name_or_org, "C=..., E=..., O=..., OU=..., CN=...", email)` from X.509 DER.
pub fn cert_dn_parts(der: &[u8]) -> (String, String, Option<String>) {
    use der::Decode;
    let Ok(cert) = x509_cert::Certificate::from_der(der) else {
        return (String::new(), String::new(), None);
    };
    let mut parts = Vec::new();
    let mut cn = String::new();
    let mut org = String::new();
    let mut first = String::new();
    let mut email: Option<String> = None;

    for atv in cert.tbs_certificate().subject().iter() {
        let oid = atv.oid.to_string();
        let val = decode_atv_string(atv);
        if val.is_empty() {
            continue;
        }
        if first.is_empty() {
            first = val.clone();
        }
        let label = match oid.as_str() {
            "2.5.4.6" => Some("C"),
            "2.5.4.8" => Some("ST"),
            "2.5.4.7" => Some("L"),
            "1.2.840.113549.1.9.1" => {
                if email.is_none() {
                    email = Some(val.clone());
                }
                Some("E")
            }
            "2.5.4.10" => {
                if org.is_empty() {
                    org = val.clone();
                }
                Some("O")
            }
            "2.5.4.11" => Some("OU"),
            "2.5.4.3" => {
                if cn.is_empty() {
                    cn = val.clone();
                }
                Some("CN")
            }
            _ => None,
        };
        if let Some(k) = label {
            parts.push(format!("{k}={val}"));
        }
    }

    let display = if !cn.is_empty() {
        cn
    } else if !org.is_empty() {
        org
    } else {
        first
    };
    (display, parts.join(", "), email)
}

/// Build the public record for a certificate.
pub fn info_from_cert(id: &str, der: &[u8]) -> Result<IdInfo> {
    let (subject, issuer) = subject_issuer(der)?;
    let (cn, dn, _email) = cert_dn_parts(der);
    Ok(IdInfo {
        id: id.to_string(),
        self_signed: subject == issuer,
        common_name: if cn.is_empty() { subject.clone() } else { cn },
        dn: if dn.is_empty() { subject.clone() } else { dn },
        subject,
        issuer,
        fingerprint: fingerprint(der),
    })
}

/// A filesystem-safe folder name for `subject`.
///
/// ⚠ Not the raw subject: an X.500 name contains `/`, `=` and `,`, and one of
/// those is a path separator on every platform this ships to.
pub fn slug(subject: &str, fingerprint: &str) -> String {
    let base: String = subject
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_lowercase();
    let short: String = fingerprint.chars().take(8).collect();
    let base = if base.is_empty() { "id".to_string() } else { base };
    // ⚠ The fingerprint suffix makes it UNIQUE: two certificates can share a
    // subject (a renewal), and the second must not overwrite the first.
    format!("{}-{}", base.chars().take(48).collect::<String>(), short)
}

/// Read the leaf certificate of a stored id.
pub fn read_cert(dir: &Path) -> Result<Vec<u8>> {
    let pem = fs::read_to_string(dir.join("cert.pem")).map_err(|e| IdError::Io(e.to_string()))?;
    pem_to_der(&pem)
}

/// PEM → DER.
///
/// ## ⚠⚠ IT FINDS THE MARKERS BY NAME, NOT BY COUNTING DASHES
///
/// The obvious version filters out lines that `starts_with("-----")` and decodes
/// the rest. **Measured 2026-09-08 in the real app and it fails**: macOS text
/// substitution rewrites a typed `-----` as `——`, the BEGIN line therefore does
/// not start with five hyphens, it survives the filter, and the decoder reports
/// *"not base64: Invalid symbol 226, offset 0"* — 226 being `0xE2`, the first
/// byte of a UTF-8 em dash. A correct certificate, refused, with an error message
/// that names an encoding rather than the cause.
///
/// ▶ So the markers are located by the words `BEGIN`/`END CERTIFICATE`, and only
/// the base64 alphabet is kept from between them. That also absorbs the two
/// things a certificate really does arrive with: CRLF, and the surrounding prose
/// of `openssl x509 -text` or an email client's quoting.
///
/// ⚠ **The stripping is confined to BETWEEN the markers, and that is the whole
/// design.** Stripping non-base64 characters from the entire input would turn
/// `BEGIN CERTIFICATE` itself into the perfectly valid base64 `BEGINCERTIFICATE`
/// and silently prepend six bytes of garbage to the DER.
///
/// ⚠ With no BEGIN marker at all the whole input is taken, so a bare base64 blob
/// still works — the UI only enables the button when `BEGIN CERTIFICATE` is
/// present, but this function is not the place to re-decide that.
pub fn pem_to_der(pem: &str) -> Result<Vec<u8>> {
    use base64::Engine;
    // The body starts after the line carrying BEGIN, and ends at the line
    // carrying END.
    let after_begin = match pem.find("BEGIN CERTIFICATE") {
        Some(at) => pem[at..].find('\n').map(|nl| at + nl + 1).unwrap_or(pem.len()),
        None => 0,
    };
    let rest = &pem[after_begin..];
    let body = match rest.find("END CERTIFICATE") {
        // ⚠ Back up to the start of the END line, or its own leading delimiter
        // characters would be inside the body.
        Some(at) => &rest[..rest[..at].rfind('\n').map(|nl| nl + 1).unwrap_or(at)],
        None => rest,
    };
    let cleaned: String = body
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '+' || *c == '/' || *c == '=')
        .collect();
    /*
     * ⚠⚠ FOUND BY THE TEST BELOW, AND IT IS THE COST OF THE TOLERANCE ABOVE.
     * Stripping everything outside the base64 alphabet turns `!!!!!` into the
     * empty string, and base64 decodes the empty string to zero bytes and
     * reports success. So the forgiving reader would hand back an EMPTY
     * certificate as a valid one, and the failure would surface further away as
     * a confusing parse error — the exact "invalid file" confusion §H6.3's rule
     * about distinct states is written against.
     */
    if cleaned.is_empty() {
        return Err(IdError::Unreadable(
            "there is no certificate in that text".into(),
        ));
    }
    base64::engine::general_purpose::STANDARD
        .decode(cleaned)
        .map_err(|e| IdError::Unreadable(format!("not base64: {e}")))
}

/// The store root, created if absent.
pub fn ensure_dir(root: &Path) -> Result<PathBuf> {
    fs::create_dir_all(root).map_err(|e| IdError::Io(e.to_string()))?;
    Ok(root.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Arbitrary bytes that are not valid base64 text themselves, long enough to
    /// wrap across the 64-character lines `der_to_pem` writes.
    fn der() -> Vec<u8> {
        (0u8..=255).chain(0u8..=200).collect()
    }

    #[test]
    fn pem_round_trips() {
        assert_eq!(pem_to_der(&der_to_pem(&der())).unwrap(), der());
    }

    /**
     * ⚠⚠ THE ONE MEASURED IN THE REAL APP (2026-09-08).
     *
     * macOS text substitution rewrote a typed `-----` as `——`, and the previous
     * `starts_with("-----")` filter let the BEGIN line through into the decoder:
     * *"not base64: Invalid symbol 226, offset 0"* — 226 is `0xE2`, the first
     * byte of a UTF-8 em dash. A correct certificate refused, with an error
     * naming an encoding instead of a cause.
     */
    #[test]
    fn a_pem_whose_dashes_were_turned_into_em_dashes_still_decodes() {
        let mangled = der_to_pem(&der()).replace("-----", "\u{2014}\u{2014}");
        assert!(mangled.contains('\u{2014}'), "the fixture must actually be mangled");
        assert_eq!(pem_to_der(&mangled).unwrap(), der());
    }

    /**
     * ⚠⚠ Why the stripping is confined to BETWEEN the markers. `BEGIN
     * CERTIFICATE` with its space removed is `BEGINCERTIFICATE`, which is
     * perfectly valid base64 — so a global strip decodes it and silently
     * prepends twelve bytes of garbage to the DER. This test would pass for a
     * global strip only by accident, so it asserts the exact bytes.
     */
    #[test]
    fn the_marker_words_are_not_absorbed_into_the_body() {
        let out = pem_to_der(&der_to_pem(&der())).unwrap();
        assert_eq!(out, der(), "marker text leaked into the decoded DER");
    }

    /// `openssl x509 -text` prints the whole certificate above the PEM block.
    #[test]
    fn surrounding_prose_is_ignored() {
        let wrapped = format!(
            "Certificate:\n    Data:\n        Version: 3 (0x2)\n{}\nnotAfter=Oct  9 04:14:57 2026 GMT\n",
            der_to_pem(&der())
        );
        assert_eq!(pem_to_der(&wrapped).unwrap(), der());
    }

    /// ⚠ CRLF, because a certificate pasted out of Windows mail has it.
    #[test]
    fn crlf_is_tolerated() {
        let crlf = der_to_pem(&der()).replace('\n', "\r\n");
        assert_eq!(pem_to_der(&crlf).unwrap(), der());
    }

    /// ⚠ A bare blob with no markers at all still decodes — the UI decides
    /// whether it wants to require the header, and this function does not.
    #[test]
    fn a_bare_base64_blob_decodes() {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::STANDARD.encode(der());
        assert_eq!(pem_to_der(&b64).unwrap(), der());
    }

    /**
     * ⚠⚠ It must still FAIL on rubbish, or the tolerance above would mean
     * "accepts anything" — and **this test found exactly that.** Stripping
     * everything outside the base64 alphabet turns `!!!!!` into the empty
     * string, which base64 decodes to zero bytes and calls SUCCESS. The first
     * version of this reader therefore returned an empty certificate as a valid
     * one. Now it says so.
     */
    #[test]
    fn genuine_rubbish_is_still_refused() {
        let err = pem_to_der("-----BEGIN CERTIFICATE-----\n!!!!!\n-----END CERTIFICATE-----").unwrap_err();
        assert!(matches!(err, IdError::Unreadable(_)), "{err:?}");
        assert!(err.to_string().contains("no certificate"), "{err}");
    }

    /// ⚠ And the empty-body case reached directly, since that is the shape the
    /// bug actually had.
    #[test]
    fn an_empty_body_is_refused_rather_than_decoding_to_nothing() {
        assert!(pem_to_der("-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----").is_err());
        assert!(pem_to_der("").is_err());
    }
}
