//! Fetching a missing intermediate — `spec_hard.md` §H6's chain-building gap.
//!
//! ## THE PROBLEM
//!
//! A signed PDF is supposed to carry the signer's whole chain, and many do not:
//! plenty of signing tools embed the leaf alone. The chain then stops at the
//! first missing link, and the honest report — *"the certificate that issued
//! this one is not in the file"* — is right and useless, because the missing
//! certificate is public and is sitting at a URL the leaf itself names.
//!
//! `AuthorityInfoAccess`'s `id-ad-caIssuers` is that URL. Following it turns a
//! chain that cannot be built into one that can.
//!
//! ## ⚠⚠⚠ COMPLETING A CHAIN IS NOT TRUSTING IT — AND THE DISTINCTION IS THE
//! WHOLE SAFETY ARGUMENT
//!
//! Everything here comes off the network, from an address written inside a
//! certificate that arrived in a document somebody sent. **A fetched
//! certificate is never a trust anchor and never makes anything trusted.** All
//! it can do is supply a link so the path reaches an anchor the USER already
//! chose — and if it does not reach one, the signature is still untrusted.
//!
//! Two consequences, both enforced below:
//!
//!  1. **Every fetched certificate is signature-verified against the child that
//!     named it** before it is used at all. Without that, whoever controls the
//!     URL controls the chain, and a fabricated "issuer" would be accepted into
//!     the pool where a trust decision is later made.
//!  2. **A fetched certificate is added to the POOL, never to the trust store.**
//!     The pool is "certificates that exist"; the trust store is "certificates
//!     I believe". Confusing the two would let a document argue itself into
//!     being trusted.
//!
//! ## ⚠⚠ IT MUST NEVER RUN WHEN A DOCUMENT IS MERELY OPENED
//!
//! Fetching tells the CA that this user opened a document signed by that
//! customer, and roughly when — the same privacy fact that makes revocation
//! checking opt-in (`pdf_check_revocation`'s header). So this is reached only
//! from operations the user has already asked for by pressing something:
//! the revocation check and the LTV gather. **Never from verification, which
//! runs on open.**
//!
//! ## ⚠ WHAT COMES BACK IS NOT ALWAYS ONE CERTIFICATE
//!
//! `caIssuers` may serve a single DER certificate, a PEM one, or a PKCS#7
//! "certs-only" bundle (`.p7c`) holding several. All three are read here,
//! because a CA that publishes a `.p7c` is not doing anything unusual and a
//! reader that only understands bare DER would report the same "not in the
//! file" gap it was written to close.

use x509_cert::certificate::Certificate;
use x509_cert::der::{Decode, Encode};

/// ⚠ Small on purpose. This is an intermediate certificate or a short bundle of
/// them; anything larger is not what was asked for, and the bytes come from an
/// address named by an untrusted document.
const MAX_BYTES: usize = 512 * 1024;

/// ⚠ Bounded. Each link is one network round trip against a host the previous
/// certificate chose, so an unbounded walk is a chain of redirects with our
/// network access on the end of it.
const MAX_LINKS: usize = 4;

/// The `caIssuers` URLs a certificate names, in order.
///
/// ⚠ HTTP(S) only. `ldap://` — which some older CAs publish — is dropped rather
/// than attempted, and the caller reports the gap it would have reported
/// anyway.
pub fn ca_issuers(cert: &Certificate) -> Vec<String> {
    use const_oid::ObjectIdentifier;
    use x509_cert::ext::pkix::{name::GeneralName, AuthorityInfoAccessSyntax};
    const ID_AD_CA_ISSUERS: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.3.6.1.5.5.7.48.2");

    let Ok(Some((_, aia))) = cert.tbs_certificate().get_extension::<AuthorityInfoAccessSyntax>()
    else {
        return Vec::new();
    };
    aia.0
        .iter()
        .filter(|d| d.access_method == ID_AD_CA_ISSUERS)
        .filter_map(|d| match &d.access_location {
            GeneralName::UniformResourceIdentifier(u) => {
                let u = u.as_str();
                (u.starts_with("http://") || u.starts_with("https://")).then(|| u.to_string())
            }
            _ => None,
        })
        .collect()
}

/// Fetch the certificate that issued `child`, if it says where to find it.
///
/// ⚠⚠ Returns only a certificate that BOTH names itself the child's issuer AND
/// verifies the child's signature. A response containing several — a `.p7c`
/// bundle — is searched for one that does; the rest are discarded rather than
/// returned "in case they are useful", because a certificate nothing has
/// checked is exactly what must not enter the pool.
pub async fn fetch_issuer(child: &Certificate) -> Option<Certificate> {
    for url in ca_issuers(child) {
        let Some(bytes) = fetch(&url).await else { continue };
        if let Some(found) = issuer_within(&bytes, child) {
            return Some(found);
        }
    }
    None
}

/// Walk up from `leaf`, fetching what `pool` does not already have.
///
/// Returns the certificates that were fetched, in order, for the caller to add
/// to its pool. ⚠ Stops as soon as a self-issued certificate is reached: a root
/// issues itself, so there is nothing above it to fetch and a CA that names
/// itself in its own AIA would otherwise loop.
pub async fn complete_chain(leaf: &Certificate, pool: &[Certificate]) -> Vec<Certificate> {
    let mut fetched: Vec<Certificate> = Vec::new();
    let mut current = leaf.clone();

    for _ in 0..MAX_LINKS {
        if current.tbs_certificate().subject() == current.tbs_certificate().issuer() {
            break;
        }
        // ⚠ Already present — in the document, in the trust store, or fetched a
        // moment ago. Asking the network for a certificate we hold is a request
        // that tells a CA something and buys nothing.
        let have = pool
            .iter()
            .chain(fetched.iter())
            .find(|c| is_issuer_of(c, &current))
            .cloned();
        let next = match have {
            Some(c) => c,
            None => match fetch_issuer(&current).await {
                Some(c) => {
                    fetched.push(c.clone());
                    c
                }
                None => break,
            },
        };
        current = next;
    }
    fetched
}

/// Whether `candidate` issued `child` — by NAME and by SIGNATURE, both.
///
/// ⚠⚠ The name check alone is worthless: anyone can put any subject in a
/// self-signed certificate. The signature check alone is nearly sufficient but
/// still wants the name, because that is what the path is built along.
fn is_issuer_of(candidate: &Certificate, child: &Certificate) -> bool {
    candidate.tbs_certificate().subject() == child.tbs_certificate().issuer()
        && crate::pdf::verify::signed_by_pub(child, candidate)
}

/// Find the issuer of `child` among whatever the URL returned.
///
/// ⚠ Handles the three shapes a `caIssuers` endpoint really serves: a bare DER
/// certificate, a PEM one, and a PKCS#7 certs-only bundle.
pub fn issuer_within(bytes: &[u8], child: &Certificate) -> Option<Certificate> {
    let mut candidates: Vec<Certificate> = Vec::new();

    if let Ok(c) = Certificate::from_der(bytes) {
        candidates.push(c);
    }
    if candidates.is_empty() {
        if let Ok(text) = std::str::from_utf8(bytes) {
            if let Ok(der) = crate::ids::pem_to_der(text) {
                if let Ok(c) = Certificate::from_der(&der) {
                    candidates.push(c);
                }
            }
        }
    }
    if candidates.is_empty() {
        candidates.extend(certs_in_pkcs7(bytes));
    }

    candidates.into_iter().find(|c| is_issuer_of(c, child))
}

/// The certificates inside a PKCS#7 "certs-only" bundle.
///
/// ⚠ There is no signature to check here and none is expected: a `.p7c` is a
/// container, not an assertion. Whatever comes out is a CANDIDATE, and
/// `is_issuer_of` is what decides whether any of it is believed.
fn certs_in_pkcs7(bytes: &[u8]) -> Vec<Certificate> {
    use cms::content_info::ContentInfo;
    use cms::signed_data::SignedData;

    let Ok(ci) = ContentInfo::from_der(bytes) else {
        return Vec::new();
    };
    let Ok(der) = ci.content.to_der() else {
        return Vec::new();
    };
    let Ok(sd) = SignedData::from_der(&der) else {
        return Vec::new();
    };
    let Some(set) = sd.certificates else {
        return Vec::new();
    };
    set.0
        .iter()
        .filter_map(|c| match c {
            cms::cert::CertificateChoices::Certificate(c) => Some(c.clone()),
            _ => None,
        })
        .collect()
}

async fn fetch(url: &str) -> Option<Vec<u8>> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .ok()?;
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    if resp.content_length().is_some_and(|n| n > MAX_BYTES as u64) {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    (bytes.len() <= MAX_BYTES).then(|| bytes.to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
    }
    fn cert(name: &str) -> Certificate {
        Certificate::from_der(&crate::ids::pem_to_der(&String::from_utf8(fixture(name)).unwrap()).unwrap())
            .unwrap()
    }

    #[test]
    fn a_der_response_is_accepted_when_it_really_is_the_issuer() {
        let ca = cert("crl-test-ca.pem");
        let leaf = cert("crl-test-leaf.pem");
        let der = ca.to_der().unwrap();
        assert_eq!(issuer_within(&der, &leaf).map(|c| c.to_der().unwrap()), Some(der));
    }

    #[test]
    fn a_pem_response_is_accepted_too() {
        // ⚠ Some CAs serve PEM from a `.crt` URL despite the convention. A
        // reader that only understood DER would report the gap this exists to
        // close.
        let leaf = cert("crl-test-leaf.pem");
        assert!(issuer_within(&fixture("crl-test-ca.pem"), &leaf).is_some());
    }

    /**
     * ⚠⚠⚠ THE ONE THAT MATTERS: A RESPONSE FROM THE URL IS NOT EVIDENCE.
     *
     * `crl-test-ca-alias.pem` names itself `…CA ALIAS` and holds the real CA's
     * key; `chain-test-root.pem` is a stranger. Neither is the leaf's issuer,
     * and a fetcher that returned whatever the server sent would put both into
     * the pool where a trust decision is made later.
     */
    #[test]
    fn a_certificate_that_is_not_the_issuer_is_refused() {
        let leaf = cert("crl-test-leaf.pem");
        for wrong in ["crl-test-ca-alias.pem", "chain-test-root.pem"] {
            assert!(
                issuer_within(&fixture(wrong), &leaf).is_none(),
                "{wrong} was accepted as the leaf's issuer",
            );
        }
    }

    /**
     * ⚠⚠⚠ **THE ATTACK THE SIGNATURE CHECK IS ACTUALLY FOR — and this test
     * exists because a mutation proved that check had none.**
     *
     * Deleting `signed_by_pub` from `is_issuer_of` broke nothing: both wrong
     * candidates above are already refused on their NAME. So the signature half
     * was unguarded while the function looked thoroughly careful.
     *
     * **Anybody can make a self-signed certificate calling itself
     * "Amalgative CRL Test CA".** `crl-test-ca-impostor.pem` is exactly that —
     * the right name, a different key — and a fetcher matching on name alone
     * would take it off a URL written inside a document a stranger sent, and put
     * it in the pool where a trust decision is made afterwards.
     *
     * ⚠ Note the PAIR. `ca-alias` is the right key under the wrong name;
     * `ca-impostor` is the right name under the wrong key. Each defeats exactly
     * one of the two checks, which is why both fixtures exist and why one test
     * could not replace the other.
     */
    #[test]
    fn an_impostor_with_the_right_name_and_the_wrong_key_is_refused() {
        let leaf = cert("crl-test-leaf.pem");
        let impostor = cert("crl-test-ca-impostor.pem");
        // ⚠ The premise, asserted rather than assumed: if the impostor's subject
        // ever stopped matching, this test would pass for the wrong reason and
        // guard nothing — which is the failure it was written to fix.
        assert_eq!(
            impostor.tbs_certificate().subject(),
            leaf.tbs_certificate().issuer(),
            "the impostor must carry the issuer's NAME or this proves nothing",
        );
        assert!(issuer_within(&fixture("crl-test-ca-impostor.pem"), &leaf).is_none());
    }

    #[test]
    fn garbage_yields_nothing_rather_than_a_panic() {
        let leaf = cert("crl-test-leaf.pem");
        for bad in [&b""[..], &b"not a certificate"[..], &[0x30, 0x82, 0xff, 0xff][..]] {
            assert!(issuer_within(bad, &leaf).is_none());
        }
    }

    #[test]
    fn a_certificate_with_no_aia_names_nothing() {
        // ⚠ The IDs this app generates are self-signed and carry no AIA — the
        // same fact `ocsp::responder_url` reports, and it must not read as an
        // error.
        assert!(ca_issuers(&cert("chain-test-root.pem")).is_empty());
    }

    #[tokio::test]
    async fn a_chain_already_complete_fetches_nothing() {
        // ⚠⚠ The control. `complete_chain` must be a no-op when the pool
        // already holds the issuer — otherwise every LTV run would tell a CA
        // which documents this user opens, for no gain at all.
        let leaf = cert("crl-test-leaf.pem");
        let ca = cert("crl-test-ca.pem");
        assert!(complete_chain(&leaf, &[ca]).await.is_empty());
    }
}
