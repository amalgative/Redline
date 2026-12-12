#!/bin/sh
# Regenerate the CA test fixtures — the oracle for `src-tauri/src/ids/crl.rs`
# AND `src-tauri/src/ids/aia.rs`.
#
# ⚠⚠ THE OCSP FIXTURES BESIDE THESE HAVE NO GENERATOR AND WERE MADE BY HAND.
# That is why this exists: a fixture nobody can rebuild is a fixture nobody can
# change, and the first time one needs a different extension it gets replaced by
# whatever the next person can get openssl to emit.
#
# ⚠⚠⚠ A LOCAL CA IS A **BETTER** ORACLE HERE THAN A REAL ONE, and that is not a
# consolation prize. The property under test is "a revoked certificate is
# reported revoked" — and no public CA will revoke a certificate on request.
# This one revokes on demand, so both halves of the answer are exercised against
# the same key and the same list format.
#
#   sh tools/make-ca-fixtures.sh
#
# Writes into fixtures/ :  crl-test-ca.pem  crl-test-leaf.pem
#                          crl-good.der     crl-revoked.der
#
# ⚠ The outputs ARE committed (fixtures/*.pem and *.der are tracked; only
# *.pdf and *.amed are gitignored). Re-running changes every byte — new keys,
# new dates — so re-run only when something must actually change, and expect the
# `WITHIN` constant in `crl.rs`'s tests to need moving with it.
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="$ROOT/fixtures"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

cd "$WORK"
mkdir -p db
: > db/index.txt
echo 01 > db/crlnumber

# ⚠ The CDP URL is unreachable on purpose. Nothing in the unit tests fetches it
# — `parse_and_verify` takes bytes — and a fixture that points at a real address
# would make an offline test quietly depend on the network being up.
cat > ca.cnf <<'EOF'
[ ca ]
default_ca = CA_default

[ CA_default ]
database         = db/index.txt
crlnumber        = db/crlnumber
default_md       = sha256
default_crl_days = 365

[ req ]
distinguished_name = dn
prompt             = no

[ dn ]
CN = Amalgative CRL Test CA

[ leaf_dn ]
CN = Amalgative CRL Test Leaf

[ leaf_ext ]
basicConstraints = CA:FALSE
keyUsage         = digitalSignature
crlDistributionPoints = URI:http://crl.invalid/amalgative-test.crl
EOF

# ── the CA ──────────────────────────────────────────────────────────────────
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 7300 \
  -keyout ca.key -out ca.pem -config ca.cnf >/dev/null 2>&1

# ── the leaf, carrying a CRL distribution point and NO OCSP responder ────────
# ⚠ No AIA on purpose: this is the certificate the fallback exists for, the one
# that can only be asked about through a CRL.
openssl req -newkey rsa:2048 -nodes -sha256 \
  -keyout leaf.key -out leaf.csr -config ca.cnf -reqexts leaf_ext \
  -subj "/CN=Amalgative CRL Test Leaf" >/dev/null 2>&1
openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -set_serial 4660 \
  -days 3650 -sha256 -extfile ca.cnf -extensions leaf_ext \
  -out leaf.pem >/dev/null 2>&1

# ── the CRL with nothing revoked ────────────────────────────────────────────
openssl ca -config ca.cnf -cert ca.pem -keyfile ca.key -gencrl -out good.pem >/dev/null 2>&1
openssl crl -in good.pem -outform DER -out crl-good.der

# ── the same CA's CRL, after revoking the leaf ──────────────────────────────
openssl ca -config ca.cnf -cert ca.pem -keyfile ca.key -revoke leaf.pem >/dev/null 2>&1
openssl ca -config ca.cnf -cert ca.pem -keyfile ca.key -gencrl -out revoked.pem >/dev/null 2>&1
openssl crl -in revoked.pem -outform DER -out crl-revoked.der

# ── the SAME KEY under a DIFFERENT NAME ─────────────────────────────────────
# ⚠⚠⚠ THIS FIXTURE EXISTS BECAUSE A MUTATION PROVED A GUARD VACUOUS.
# `crl.rs` checks that the CRL's `issuer` NAME is the certificate we verified it
# against — and disabling that check broke no test, because every other test is
# caught by the SIGNATURE check first. A signature proves which KEY signed;
# it says nothing about what the signer named itself, and those are different
# facts. This is a self-signed certificate carrying the CA's own public key
# under another subject: the signature over the CRL verifies against it and the
# scope check is the only thing that refuses.
openssl req -new -key ca.key -sha256 -subj "/CN=Amalgative CRL Test CA ALIAS" -out alias.csr >/dev/null 2>&1
openssl x509 -req -in alias.csr -signkey ca.key -days 7300 -sha256 -out ca-alias.pem >/dev/null 2>&1

# ── the SAME NAME under a DIFFERENT KEY ─────────────────────────────────────
# ⚠⚠⚠ AND THIS ONE EXISTS BECAUSE A SECOND MUTATION PROVED A SECOND GUARD
# VACUOUS. `aia.rs::is_issuer_of` checks the issuer NAME *and* the SIGNATURE.
# Removing the signature check broke no test, because both wrong candidates were
# already refused on their name.
#
# This is the attack the signature check is actually for: **anybody can make a
# self-signed certificate calling itself "Amalgative CRL Test CA"**, and a
# fetcher that matched on the name alone would accept it off a URL written
# inside an untrusted document. Same subject, different key.
#
# ⚠ Note the pair. `ca-alias` is the right KEY under the wrong NAME;
# `ca-impostor` is the right NAME under the wrong KEY. Each defeats exactly one
# of the two checks, which is why both fixtures have to exist.
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 7300 \
  -keyout impostor.key -out ca-impostor.pem -config ca.cnf >/dev/null 2>&1

cp ca-impostor.pem "$OUT/crl-test-ca-impostor.pem"
cp ca-alias.pem "$OUT/crl-test-ca-alias.pem"
cp ca.pem "$OUT/crl-test-ca.pem"
cp leaf.pem "$OUT/crl-test-leaf.pem"
cp crl-good.der "$OUT/crl-good.der"
cp crl-revoked.der "$OUT/crl-revoked.der"

# ⚠ Printed, not assumed: `crl.rs`'s `WITHIN` must sit between thisUpdate and
# nextUpdate, and its "expired" test must sit after nextUpdate. A generator that
# did not say so would leave the next person guessing at two constants.
echo "wrote $OUT/{crl-test-ca.pem,crl-test-leaf.pem,crl-good.der,crl-revoked.der}"
openssl crl -in "$OUT/crl-good.der" -inform DER -noout -lastupdate -nextupdate
echo "  thisUpdate epoch: $(openssl crl -in "$OUT/crl-good.der" -inform DER -noout -lastupdate | sed 's/.*=//' | xargs -I{} date -j -f '%b %e %H:%M:%S %Y GMT' '{}' +%s 2>/dev/null || echo '(date -j is macOS; use date -d elsewhere)')"
echo "  the leaf's CDP: $(openssl x509 -in "$OUT/crl-test-leaf.pem" -noout -ext crlDistributionPoints | tr -d '\n')"
