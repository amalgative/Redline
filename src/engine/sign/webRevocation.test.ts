import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { readDocumentSecurityStore } from "./signatures.ts";
import {
  asArrayBuffer,
  derBitString,
  derExplicit,
  derInt,
  derNull,
  derOctetString,
  derOid,
  derSeq,
  derSet,
  derTag,
  derUnsignedInt,
  derUtf8,
  derX509Time,
  parseDerNode,
  parseX509Cert,
  pemEncode,
  type ParsedX509,
} from "./webAsn1.ts";
import { addWebLtv } from "./webDss.ts";
import { webIdDelete, webIdImportBytes, webIdTrustBundle, webIdUntrust } from "./webIdStore.ts";
import { signPdfWeb, verifyPdfSignaturesWeb } from "./webPdfSign.ts";
import { buildPkcs12 } from "./webPkcs12.ts";
import { pkiRelayEndpoint, validatePkiTargetUrl } from "./webPkiRelay.ts";
import { buildOcspRequest, checkWebRevocation, parseAndVerifyCrl, parseAndVerifyOcspResponse } from "./webRevocation.ts";

const createdIds: string[] = [];
const trustedIds: string[] = [];

afterEach(async () => {
  for (const id of createdIds.splice(0)) await webIdDelete(id);
  for (const id of trustedIds.splice(0)) await webIdUntrust(id);
});

const OID_RSA_SHA256 = "1.2.840.113549.1.1.11";
const OID_CN = "2.5.4.3";

function dnSeq(cn: string): Uint8Array {
  return derSeq(derSet(derSeq(derOid(OID_CN), derUtf8(cn))));
}

async function generateRsaPair() {
  const pair = await globalThis.crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const spkiDer = new Uint8Array(await globalThis.crypto.subtle.exportKey("spki", pair.publicKey));
  const pkcs8Der = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return { pair, spkiDer, pkcs8Der };
}

async function signX509Cert(opts: {
  serial: Uint8Array;
  subjectCn: string;
  issuerCn: string;
  spkiDer: Uint8Array;
  issuerKey: CryptoKey;
  isCa?: boolean;
  ocspUrls?: string[];
  caIssuerUrls?: string[];
  crlUrls?: string[];
  ekuOids?: string[];
}): Promise<Uint8Array> {
  const sigAlg = derSeq(derOid(OID_RSA_SHA256), derNull());
  const now = Date.now();
  const validity = derSeq(derX509Time(new Date(now - 60_000)), derX509Time(new Date(now + 365 * 86400_000)));
  const exts: Uint8Array[] = [];
  const boolTrue = derTag(0x01, Uint8Array.of(0xff));

  if (opts.isCa) {
    exts.push(derSeq(derOid("2.5.29.19"), boolTrue, derOctetString(derSeq(boolTrue))));
  }

  const aiaEntries: Uint8Array[] = [];
  for (const u of opts.ocspUrls ?? []) {
    aiaEntries.push(derSeq(derOid("1.3.6.1.5.5.7.48.1"), derTag(0x86, new TextEncoder().encode(u))));
  }
  for (const u of opts.caIssuerUrls ?? []) {
    aiaEntries.push(derSeq(derOid("1.3.6.1.5.5.7.48.2"), derTag(0x86, new TextEncoder().encode(u))));
  }
  if (aiaEntries.length > 0) {
    exts.push(derSeq(derOid("1.3.6.1.5.5.7.1.1"), derOctetString(derSeq(...aiaEntries))));
  }

  if ((opts.crlUrls ?? []).length > 0) {
    const gns = (opts.crlUrls ?? []).map((u) => derTag(0x86, new TextEncoder().encode(u)));
    const dpProper = derSeq(derTag(0xa0, derTag(0xa0, gns.reduce((a, b) => new Uint8Array([...a, ...b]), new Uint8Array()))));
    exts.push(derSeq(derOid("2.5.29.31"), derOctetString(derSeq(dpProper))));
  }

  if ((opts.ekuOids ?? []).length > 0) {
    exts.push(derSeq(derOid("2.5.29.37"), derOctetString(derSeq(...(opts.ekuOids ?? []).map((o) => derOid(o))))));
  }

  const tbs = derSeq(
    derExplicit(0, derInt(2)),
    derUnsignedInt(opts.serial),
    sigAlg,
    dnSeq(opts.issuerCn),
    validity,
    dnSeq(opts.subjectCn),
    opts.spkiDer,
    derExplicit(3, derSeq(...exts)),
  );
  const sig = new Uint8Array(await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.issuerKey, asArrayBuffer(tbs)));
  return derSeq(tbs, sigAlg, derBitString(sig, 0));
}

async function buildSignedOcspResponse(opts: {
  leaf: ParsedX509;
  issuer: ParsedX509;
  signerKey: CryptoKey;
  responderCert?: ParsedX509;
  certStatus: "good" | "revoked" | "unknown";
  revokedAtIso?: string;
}): Promise<Uint8Array> {
  const spki = parseDerNode(opts.issuer.spkiRaw, 0);
  const keyBits = spki.children[1].content.subarray(1);
  const nameHash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", asArrayBuffer(opts.issuer.subjectRaw)));
  const keyHash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", asArrayBuffer(keyBits)));

  const certId = derSeq(
    derSeq(derOid("1.3.14.3.2.26"), derNull()),
    derOctetString(nameHash),
    derOctetString(keyHash),
    opts.leaf.serialRaw,
  );

  const statusNode =
    opts.certStatus === "good"
      ? derTag(0x80, new Uint8Array(0))
      : opts.certStatus === "revoked"
        ? derTag(0xa1, derTag(0x18, new TextEncoder().encode(opts.revokedAtIso ?? "20261201120000Z")))
        : derTag(0x82, new Uint8Array(0));

  const genNow = derTag(0x18, new TextEncoder().encode("20261215120000Z"));
  const singleResponse = derSeq(certId, statusNode, genNow);
  const respSigner = opts.responderCert ?? opts.issuer;
  const responderId = derTag(0xa1, respSigner.subjectRaw);
  const tbsResponseData = derSeq(responderId, genNow, derSeq(singleResponse));

  const sig = new Uint8Array(
    await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.signerKey, asArrayBuffer(tbsResponseData)),
  );
  const sigAlg = derSeq(derOid(OID_RSA_SHA256), derNull());
  const basicFields: Uint8Array[] = [tbsResponseData, sigAlg, derBitString(sig, 0)];
  if (opts.responderCert) {
    basicFields.push(derExplicit(0, derSeq(opts.responderCert.der)));
  }
  const basicDer = derSeq(...basicFields);
  const respBytes = derSeq(derOid("1.3.6.1.5.5.7.48.1.1"), derOctetString(basicDer));
  return derSeq(derTag(0x0a, Uint8Array.of(0)), derExplicit(0, respBytes));
}

async function buildSignedCrl(opts: {
  issuerCn: string;
  issuerKey: CryptoKey;
  revokedSerials: Array<{ serialRaw: Uint8Array; timeIso: string }>;
}): Promise<Uint8Array> {
  const sigAlg = derSeq(derOid(OID_RSA_SHA256), derNull());
  const now = new Date();
  const entries = opts.revokedSerials.map((r) => derSeq(r.serialRaw, derTag(0x18, new TextEncoder().encode(r.timeIso))));
  const tbsFields: Uint8Array[] = [
    derInt(1),
    sigAlg,
    dnSeq(opts.issuerCn),
    derX509Time(now),
    derX509Time(new Date(now.getTime() + 86400_000)),
  ];
  if (entries.length > 0) tbsFields.push(derSeq(...entries));
  const tbs = derSeq(...tbsFields);
  const sig = new Uint8Array(await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.issuerKey, asArrayBuffer(tbs)));
  return derSeq(tbs, sigAlg, derBitString(sig, 0));
}

async function buildSignedTsaToken(messageImprintDer: Uint8Array, tsaCertDer: Uint8Array, tsaKey: CryptoKey): Promise<Uint8Array> {
  const tstInfo = derSeq(derInt(1), derOid("1.2.3.4"), messageImprintDer, derInt(99), derTag(0x18, new TextEncoder().encode("20261215120000Z")));
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", asArrayBuffer(tstInfo)));
  const sha256Alg = derSeq(derOid("2.16.840.1.101.3.4.2.1"), derNull());
  const signedAttrsSet = derSet(
    derSeq(derOid("1.2.840.113549.1.9.3"), derSet(derOid("1.2.840.113549.1.9.16.1.4"))),
    derSeq(derOid("1.2.840.113549.1.9.4"), derSet(derOctetString(digest))),
  );
  const sig = new Uint8Array(await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", tsaKey, asArrayBuffer(signedAttrsSet)));
  const certNode = parseDerNode(tsaCertDer, 0);
  const tbs = certNode.children[0];
  const signerInfo = derSeq(
    derInt(1),
    derSeq(tbs.children[3].raw, tbs.children[1].raw),
    sha256Alg,
    derTag(0xa0, parseDerNode(signedAttrsSet).content),
    derSeq(derOid("1.2.840.113549.1.1.1"), derNull()),
    derOctetString(sig),
  );
  const signedData = derSeq(
    derInt(3),
    derSet(sha256Alg),
    derSeq(derOid("1.2.840.113549.1.9.16.1.4"), derTag(0xa0, derOctetString(tstInfo))),
    derTag(0xa0, tsaCertDer),
    derSet(signerInfo),
  );
  return derSeq(derOid("1.2.840.113549.1.7.2"), derTag(0xa0, signedData));
}

test("parseX509Cert extracts AIA OCSP/caIssuers, CRLDP, and EKU OIDs", async () => {
  const ca = await generateRsaPair();
  const certDer = await signX509Cert({
    serial: Uint8Array.of(0x11, 0x22),
    subjectCn: "Ext Test Cert",
    issuerCn: "Test CA",
    spkiDer: ca.spkiDer,
    issuerKey: ca.pair.privateKey,
    ocspUrls: ["https://ocsp.example.com/status"],
    caIssuerUrls: ["https://ca.example.com/issuer.cer"],
    crlUrls: ["https://crl.example.com/ca.crl"],
    ekuOids: ["1.3.6.1.5.5.7.3.9"],
  });
  const parsed = parseX509Cert(certDer);
  assert.deepEqual(parsed.ocspUrls, ["https://ocsp.example.com/status"]);
  assert.deepEqual(parsed.caIssuerUrls, ["https://ca.example.com/issuer.cer"]);
  assert.deepEqual(parsed.crlUrls, ["https://crl.example.com/ca.crl"]);
  assert.deepEqual(parsed.ekuOids, ["1.3.6.1.5.5.7.3.9"]);
});

test("pkiRelayEndpoint and validatePkiTargetUrl enforce SSRF host and scheme rules", () => {
  assert.equal(
    validatePkiTargetUrl("https://ocsp.digicert.com/").toString(),
    "https://ocsp.digicert.com/",
  );
  assert.equal(
    pkiRelayEndpoint("https://relay.amalgative.com/", "ocsp", "https://ocsp.digicert.com"),
    "https://relay.amalgative.com/ocsp?target=https%3A%2F%2Focsp.digicert.com%2F",
  );
  for (const bad of [
    "http://localhost/ocsp",
    "http://127.0.0.1:8080/tsa",
    "http://10.1.2.3/crl",
    "http://172.16.0.5/aia",
    "http://192.168.1.10/ocsp",
    "http://169.254.169.254/latest",
    "http://[::1]/ocsp",
    "file:///etc/passwd",
    "https://user:pass@ocsp.example.com",
  ]) {
    assert.throws(() => validatePkiTargetUrl(bad));
  }
});

test("buildOcspRequest and parseAndVerifyOcspResponse handle good, revoked, tampered, and delegated responders", async () => {
  const ca = await generateRsaPair();
  const leafPair = await generateRsaPair();
  const responderPair = await generateRsaPair();

  const caDer = await signX509Cert({
    serial: Uint8Array.of(1),
    subjectCn: "Root Authority",
    issuerCn: "Root Authority",
    spkiDer: ca.spkiDer,
    issuerKey: ca.pair.privateKey,
    isCa: true,
  });
  const leafDer = await signX509Cert({
    serial: Uint8Array.of(0x42, 0x01),
    subjectCn: "Signer User",
    issuerCn: "Root Authority",
    spkiDer: leafPair.spkiDer,
    issuerKey: ca.pair.privateKey,
    ocspUrls: ["https://ocsp.example.org"],
  });
  const responderDer = await signX509Cert({
    serial: Uint8Array.of(0x42, 0x02),
    subjectCn: "Delegated OCSP Responder",
    issuerCn: "Root Authority",
    spkiDer: responderPair.spkiDer,
    issuerKey: ca.pair.privateKey,
    ekuOids: ["1.3.6.1.5.5.7.3.9"],
  });

  const caCert = parseX509Cert(caDer);
  const leafCert = parseX509Cert(leafDer);
  const responderCert = parseX509Cert(responderDer);

  const reqDer = await buildOcspRequest(leafCert, caCert);
  assert.equal(parseDerNode(reqDer).tag, 0x30);

  // Direct CA good
  const goodDer = await buildSignedOcspResponse({
    leaf: leafCert,
    issuer: caCert,
    signerKey: ca.pair.privateKey,
    certStatus: "good",
  });
  assert.equal((await parseAndVerifyOcspResponse(goodDer, leafCert, caCert)).status, "good");

  // Direct CA revoked
  const revDer = await buildSignedOcspResponse({
    leaf: leafCert,
    issuer: caCert,
    signerKey: ca.pair.privateKey,
    certStatus: "revoked",
    revokedAtIso: "20261201120000Z",
  });
  const revRes = await parseAndVerifyOcspResponse(revDer, leafCert, caCert);
  assert.equal(revRes.status, "revoked");
  assert.equal(revRes.revokedAt, Date.UTC(2026, 11, 1, 12, 0, 0));

  // Tampered OCSP signature must be rejected ("unknown")
  const tampered = new Uint8Array(goodDer);
  tampered[tampered.length - 5] ^= 0xff;
  assert.equal((await parseAndVerifyOcspResponse(tampered, leafCert, caCert)).status, "unknown");

  // Delegated responder with id-kp-OCSPSigning signed by CA
  const delGoodDer = await buildSignedOcspResponse({
    leaf: leafCert,
    issuer: caCert,
    signerKey: responderPair.pair.privateKey,
    responderCert,
    certStatus: "good",
  });
  const delRes = await parseAndVerifyOcspResponse(delGoodDer, leafCert, caCert);
  assert.equal(delRes.status, "good");
  assert.equal(delRes.responderCertDers.length, 1);

  // Impostor responder without EKU must be rejected
  const badResponderDer = await signX509Cert({
    serial: Uint8Array.of(0x42, 0x03),
    subjectCn: "Unauthorized Cert",
    issuerCn: "Root Authority",
    spkiDer: responderPair.spkiDer,
    issuerKey: ca.pair.privateKey,
  });
  const badDelDer = await buildSignedOcspResponse({
    leaf: leafCert,
    issuer: caCert,
    signerKey: responderPair.pair.privateKey,
    responderCert: parseX509Cert(badResponderDer),
    certStatus: "good",
  });
  assert.equal((await parseAndVerifyOcspResponse(badDelDer, leafCert, caCert)).status, "unknown");

  // Also test parseAndVerifyCrl directly
  const cleanCrl = await buildSignedCrl({ issuerCn: "Root Authority", issuerKey: ca.pair.privateKey, revokedSerials: [] });
  assert.equal((await parseAndVerifyCrl(cleanCrl, leafCert, caCert)).status, "good");

  const revokedCrl = await buildSignedCrl({
    issuerCn: "Root Authority",
    issuerKey: ca.pair.privateKey,
    revokedSerials: [{ serialRaw: leafCert.serialRaw, timeIso: "20261202083000Z" }],
  });
  const crlRevRes = await parseAndVerifyCrl(revokedCrl, leafCert, caCert);
  assert.equal(crlRevRes.status, "revoked");
  assert.equal(crlRevRes.revokedAt, Date.UTC(2026, 11, 2, 8, 30, 0));
});

test("checkWebRevocation falls back to CRL only on unknown/unreachable and addWebLtv writes valid /DSS + /VRI", async () => {
  const ca = await generateRsaPair();
  const leaf = await generateRsaPair();
  const caDer = await signX509Cert({
    serial: Uint8Array.of(1),
    subjectCn: "Test Enterprise Root",
    issuerCn: "Test Enterprise Root",
    spkiDer: ca.spkiDer,
    issuerKey: ca.pair.privateKey,
    isCa: true,
  });
  const leafDer = await signX509Cert({
    serial: Uint8Array.of(0x55, 0x10),
    subjectCn: "Alice Engineer",
    issuerCn: "Test Enterprise Root",
    spkiDer: leaf.spkiDer,
    issuerKey: ca.pair.privateKey,
    ocspUrls: ["https://ocsp.ca.test/check"],
    caIssuerUrls: ["https://crt.ca.test/root.cer"],
    crlUrls: ["https://crl.ca.test/all.crl"],
  });

  const pfx = await buildPkcs12({ certDer: leafDer, pkcs8Der: leaf.pkcs8Der, passphrase: "pw" });
  const id = await webIdImportBytes(pfx, "pw");
  createdIds.push(id.id);
  const trusted = await webIdTrustBundle(pemEncode("CERTIFICATE", caDer));
  trustedIds.push(...trusted.map((t) => t.id));

  const blankDoc = await PDFDocument.create();
  blankDoc.addPage([612, 792]);
  const signedPdf = await signPdfWeb({
    pdf: await blankDoc.save(),
    id: id.id,
    passphrase: "pw",
    name: "Alice Engineer",
    reason: "Approved",
    location: "PDX",
    certify: "",
  });

  const caCert = parseX509Cert(caDer);
  const leafCert = parseX509Cert(leafDer);
  const goodOcsp = await buildSignedOcspResponse({
    leaf: leafCert,
    issuer: caCert,
    signerKey: ca.pair.privateKey,
    certStatus: "good",
  });
  const unknownOcsp = await buildSignedOcspResponse({
    leaf: leafCert,
    issuer: caCert,
    signerKey: ca.pair.privateKey,
    certStatus: "unknown",
  });
  const crlRevoked = await buildSignedCrl({
    issuerCn: "Test Enterprise Root",
    issuerKey: ca.pair.privateKey,
    revokedSerials: [{ serialRaw: leafCert.serialRaw, timeIso: "20261210100000Z" }],
  });

  // Case 1: OCSP returns Good -> CRL endpoint must NOT be called
  const calls: string[] = [];
  const resGood = await checkWebRevocation(asArrayBuffer(signedPdf), {
    relayUrl: "https://relay.test",
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      calls.push(u);
      if (u.startsWith("https://relay.test/aia")) return new Response(asArrayBuffer(caDer), { status: 200 });
      if (u.startsWith("https://relay.test/ocsp")) return new Response(asArrayBuffer(goodOcsp), { status: 200 });
      throw new Error(`Unexpected CRL fetch when OCSP succeeded: ${u}`);
    }) as typeof fetch,
  });
  assert.equal(resGood.reports.length, 1);
  assert.equal(resGood.reports[0].status, "good");
  assert.equal(resGood.reports[0].source, "ocsp");
  assert.equal(calls.some((u) => u.startsWith("https://relay.test/crl")), false);

  // Case 2: OCSP returns Unknown -> falls back to CRL and reports CRL Revoked
  const callsFallback: string[] = [];
  const resFallback = await checkWebRevocation(asArrayBuffer(signedPdf), {
    fetchImpl: (async (input: RequestInfo | URL) => {
      const u = String(input);
      callsFallback.push(u);
      if (u.includes("ocsp.ca.test")) return new Response(asArrayBuffer(unknownOcsp), { status: 200 });
      if (u.includes("crl.ca.test")) return new Response(asArrayBuffer(crlRevoked), { status: 200 });
      if (u.includes("crt.ca.test")) return new Response(asArrayBuffer(caDer), { status: 200 });
      return new Response(null, { status: 404 });
    }) as typeof fetch,
  });
  assert.equal(resFallback.reports[0].status, "revoked");
  assert.equal(resFallback.reports[0].source, "crl");
  assert.equal(callsFallback.some((u) => u.includes("crl.ca.test")), true);

  // Case 3: addWebLtv writes /DSS + /VRI + /DocTimeStamp without invalidating signature
  const ltv = await addWebLtv({
    pdf: signedPdf,
    timestampUrl: "https://tsa.example.org/tsr",
    fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (u.includes("ocsp.ca.test")) return new Response(asArrayBuffer(goodOcsp), { status: 200 });
      if (u.includes("crt.ca.test")) return new Response(asArrayBuffer(caDer), { status: 200 });
      if (u.includes("tsa.example.org")) {
        const req = parseDerNode(new Uint8Array(init?.body as ArrayBuffer), 0);
        const token = await buildSignedTsaToken(req.children[1].raw, caDer, ca.pair.privateKey);
        return new Response(asArrayBuffer(derSeq(derSeq(derInt(0)), token)), { status: 200 });
      }
      return new Response(null, { status: 404 });
    }) as typeof fetch,
  });
  assert.deepEqual(ltv.gaps, []);

  const dss = await readDocumentSecurityStore(asArrayBuffer(ltv.bytes));
  assert.ok(dss);
  assert.ok(dss.certs >= 2);
  assert.equal(dss.ocsps, 1);
  assert.equal(dss.vri, 1);

  const verified = await verifyPdfSignaturesWeb(asArrayBuffer(ltv.bytes));
  assert.equal(verified.length, 2); // Signature1 + DocTimeStamp1
  assert.equal(verified[0].digestMatches, true);
  assert.equal(verified[0].signatureValid, true);
  assert.equal(verified[1].digestMatches, true);
  assert.equal(verified[1].signatureValid, true);
});
