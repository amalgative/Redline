import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { readSignatures } from "./signatures.ts";
import {
  asArrayBuffer,
  derInt,
  derNull,
  derOctetString,
  derOid,
  derSeq,
  derSet,
  derTag,
  derUtf8,
  derUtcTime,
  pemEncode,
} from "./webAsn1.ts";
import { buildCmsSignedData, verifyCmsSignature } from "./webCms.ts";
import { signPdfWeb } from "./webPdfSign.ts";
import { buildPkcs12, parsePkcs12 } from "./webPkcs12.ts";
import {
  webIdDelete,
  webIdExportPkcs12,
  webIdGenerate,
  webIdImportBytes,
  webIdTrustBundle,
  webIdUnlock,
  webIdUntrust,
} from "./webIdStore.ts";

const createdIds: string[] = [];
const createdTrusts: string[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const id of createdIds.splice(0)) await webIdDelete(id);
  for (const id of createdTrusts.splice(0)) await webIdUntrust(id);
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeBlankPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return await doc.save();
}

async function generateRsaPair(): Promise<CryptoKeyPair> {
  return await globalThis.crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
}

async function signX509(opts: {
  subjectCn: string;
  issuerCn: string;
  subjectPubKey: CryptoKey;
  issuerPrivKey: CryptoKey;
  isCa: boolean;
  serial?: number;
}): Promise<Uint8Array> {
  const spki = new Uint8Array(await globalThis.crypto.subtle.exportKey("spki", opts.subjectPubKey));
  const sha256Rsa = derSeq(derOid("1.2.840.113549.1.1.11"), derNull());
  const mkName = (cn: string) => derSeq(derSet(derSeq(derOid("2.5.4.3"), derUtf8(cn))));
  const now = new Date(Date.now() - 60_000);
  const later = new Date(Date.now() + 365 * 86_400_000);
  const bcVal = opts.isCa ? derSeq(derTag(0x01, Uint8Array.of(0xff))) : derSeq();
  const extBc = derSeq(derOid("2.5.29.19"), derTag(0x01, Uint8Array.of(0xff)), derOctetString(bcVal));
  const tbs = derSeq(
    derTag(0xa0, derInt(2)),
    derInt(opts.serial ?? 1),
    sha256Rsa,
    mkName(opts.issuerCn),
    derSeq(derUtcTime(now), derUtcTime(later)),
    mkName(opts.subjectCn),
    spki,
    derTag(0xa3, derSeq(extBc)),
  );
  const sig = new Uint8Array(
    await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.issuerPrivKey, asArrayBuffer(tbs)),
  );
  const padded = new Uint8Array(sig.length + 1);
  padded.set(sig, 1);
  return derSeq(tbs, sha256Rsa, derTag(0x03, padded));
}

test("webPkcs12 builds and parses PKCS#12 archives with chain certs and rejects wrong passphrases", async () => {
  const leafPair = await generateRsaPair();
  const caPair = await generateRsaPair();
  const caCert = await signX509({
    subjectCn: "Acme Test CA",
    issuerCn: "Acme Test CA",
    subjectPubKey: caPair.publicKey,
    issuerPrivKey: caPair.privateKey,
    isCa: true,
    serial: 1,
  });
  const leafCert = await signX509({
    subjectCn: "Jane Doe, PE",
    issuerCn: "Acme Test CA",
    subjectPubKey: leafPair.publicKey,
    issuerPrivKey: caPair.privateKey,
    isCa: false,
    serial: 2,
  });
  const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", leafPair.privateKey));

  const p12 = await buildPkcs12({
    pkcs8Der: pkcs8,
    certDer: leafCert,
    chainCertDers: [caCert],
    passphrase: "export-pass-99",
    friendlyName: "Jane Doe, PE",
  });

  await assert.rejects(() => parsePkcs12(p12, "wrong-pass"), /passphrase|MAC/i);
  await assert.rejects(
    () => buildPkcs12({ pkcs8Der: pkcs8, certDer: leafCert, passphrase: "" }),
    /passphrase/i,
  );
  await assert.rejects(() => parsePkcs12(Uint8Array.of(0x30, 0x03, 0x02, 0x01, 0x00), "x"), /PKCS#12|Malformed/);

  const parsed = await parsePkcs12(p12, "export-pass-99");
  assert.deepEqual(parsed.pkcs8Der, pkcs8);
  assert.deepEqual(parsed.leafCertDer, leafCert);
  assert.equal(parsed.chainCertDers.length, 1);
  assert.deepEqual(parsed.chainCertDers[0], caCert);
});

test("webIdExportPkcs12 exports a portable .p12 backup that re-imports, signs, and verifies", async () => {
  const generated = await webIdGenerate("Jane Doe, PE", "local-pass-1", {
    email: "jane@example.org",
    organization: "Acme Engineering",
    country: "US",
  });
  createdIds.push(generated.id);

  const exported = await webIdExportPkcs12(generated.id, "local-pass-1");
  assert.match(exported.filename, /\.p12$/);
  assert.ok(exported.bytes.length > 200);

  await webIdDelete(generated.id);
  createdIds.length = 0;

  const reimported = await webIdImportBytes(exported.bytes, "local-pass-1");
  createdIds.push(reimported.id);
  assert.equal(reimported.commonName, "Jane Doe, PE");
  assert.equal(reimported.fingerprint, generated.fingerprint);

  const signed = await signPdfWeb({
    pdf: await makeBlankPdf(),
    id: reimported.id,
    passphrase: "local-pass-1",
    name: "Jane Doe, PE",
    reason: "Backup identity check",
    location: "Example City",
    certify: "",
  });
  const sigs = await readSignatures(asArrayBuffer(signed));
  assert.equal(sigs.length, 1);
  assert.equal(sigs[0].crypto?.signatureValid, true);
  assert.equal(sigs[0].crypto?.digestMatches, true);

  // Confirm unlocking preserves access cleanly.
  const unlocked = await webIdUnlock(reimported.id, "local-pass-1");
  assert.equal(unlocked.subject, "Jane Doe, PE");
  assert.ok(unlocked.certDer.length > 100);
});

test("webIdTrustBundle imports multi-cert CA bundles and verifies multi-hop chains via embedded or /DSS certs", async () => {
  const rootPair = await generateRsaPair();
  const intPair = await generateRsaPair();
  const leafPair = await generateRsaPair();

  const rootCert = await signX509({
    subjectCn: "Acme Root CA",
    issuerCn: "Acme Root CA",
    subjectPubKey: rootPair.publicKey,
    issuerPrivKey: rootPair.privateKey,
    isCa: true,
    serial: 10,
  });
  const intCert = await signX509({
    subjectCn: "Acme Issuing CA",
    issuerCn: "Acme Root CA",
    subjectPubKey: intPair.publicKey,
    issuerPrivKey: rootPair.privateKey,
    isCa: true,
    serial: 11,
  });
  const leafCert = await signX509({
    subjectCn: "Alex Rivera, PE",
    issuerCn: "Acme Issuing CA",
    subjectPubKey: leafPair.publicKey,
    issuerPrivKey: intPair.privateKey,
    isCa: false,
    serial: 12,
  });

  const payload = new TextEncoder().encode("chain-signed-payload");
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", asArrayBuffer(payload)));

  // 1) Leaf CMS without intermediate embedded — relies on extraCertDers (e.g. /DSS /Certs) + trusted root.
  const leafOnlyCms = await buildCmsSignedData({
    digestSha256: digest,
    certDer: leafCert,
    privateKey: leafPair.privateKey,
    signingTime: new Date(),
  });

  const bundlePem = [
    pemEncode("CERTIFICATE", rootCert),
    pemEncode("CERTIFICATE", intCert),
  ].join("\n");
  const trusted = await webIdTrustBundle(bundlePem);
  for (const t of trusted) createdTrusts.push(t.id);
  assert.equal(trusted.length, 2);

  // Without extra intermediate cert, if we only trust rootCert, leaf->int cannot resolve unless int is in extraCertDers or trusted.
  const withoutInt = await verifyCmsSignature({
    cmsDer: leafOnlyCms,
    coveredBytes: payload,
    trustedCertDers: [rootCert],
  });
  assert.equal(withoutInt.trusted, false);

  const withExtraDssCert = await verifyCmsSignature({
    cmsDer: leafOnlyCms,
    coveredBytes: payload,
    trustedCertDers: [rootCert],
    extraCertDers: [intCert],
  });
  assert.equal(withExtraDssCert.signatureValid, true);
  assert.equal(withExtraDssCert.trusted, true);
  assert.equal(withExtraDssCert.trustedVia, "explicit");

  // 2) Full chain embedded directly inside CMS SignedData (e.g. from PKCS#12 chain).
  const chainedCms = await buildCmsSignedData({
    digestSha256: digest,
    certDer: leafCert,
    chainDers: [intCert],
    privateKey: leafPair.privateKey,
    signingTime: new Date(),
  });
  const verifiedChain = await verifyCmsSignature({
    cmsDer: chainedCms,
    coveredBytes: payload,
    trustedCertDers: [rootCert],
  });
  assert.equal(verifiedChain.trusted, true);
  assert.equal(verifiedChain.trustedVia, "explicit");
});

test("OpenSSL 3+/4 PKCS#12 interop round-trip when openssl binary is present", async () => {
  const opensslBin = existsSync("/usr/bin/openssl") ? "/usr/bin/openssl" : "openssl";
  let hasOpenSsl = false;
  try {
    execFileSync(opensslBin, ["version"], { stdio: "ignore" });
    hasOpenSsl = true;
  } catch {
    hasOpenSsl = false;
  }
  assert.equal(typeof hasOpenSsl, "boolean");
  if (!hasOpenSsl) return;

  const dir = mkdtempSync(join(tmpdir(), "redline-p12-"));
  tempDirs.push(dir);
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  const inP12Path = join(dir, "openssl-in.p12");
  const outP12Path = join(dir, "redline-out.p12");

  // 1) OpenSSL generates RSA key + self-signed cert + .p12 -> Redline imports and signs a PDF.
  execFileSync(opensslBin, [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    keyPath,
    "-out",
    certPath,
    "-days",
    "30",
    "-subj",
    "/CN=OpenSSL Test Signer/O=Acme Engineering/C=US",
  ]);
  execFileSync(opensslBin, [
    "pkcs12",
    "-export",
    "-in",
    certPath,
    "-inkey",
    keyPath,
    "-out",
    inP12Path,
    "-passout",
    "pass:ossl-pass-1",
  ]);

  const osslBytes = new Uint8Array(readFileSync(inP12Path));
  const imported = await webIdImportBytes(osslBytes, "ossl-pass-1");
  createdIds.push(imported.id);
  assert.equal(imported.commonName, "OpenSSL Test Signer");

  const signed = await signPdfWeb({
    pdf: await makeBlankPdf(),
    id: imported.id,
    passphrase: "ossl-pass-1",
    name: "OpenSSL Test Signer",
    reason: "Interop check",
    location: "",
    certify: "",
  });
  const sigs = await readSignatures(asArrayBuffer(signed));
  assert.equal(sigs[0].crypto?.signatureValid, true);

  // 2) Redline exports .p12 -> OpenSSL parses and inspects it cleanly.
  const exported = await webIdExportPkcs12(imported.id, "ossl-pass-1");
  writeFileSync(outP12Path, exported.bytes);
  const info = execFileSync(
    opensslBin,
    ["pkcs12", "-info", "-in", outP12Path, "-nodes", "-passin", "pass:ossl-pass-1"],
    { encoding: "utf8" },
  );
  assert.match(info, /OpenSSL Test Signer/);
});
