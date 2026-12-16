import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PDFDocument, PDFName } from "pdf-lib";
import { readDocumentSecurityStore, readSignatures } from "./signatures.ts";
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
  parseDerNode,
} from "./webAsn1.ts";
import { webIdDelete, webIdGenerate, webIdUnlock } from "./webIdStore.ts";
import { signPdfWeb, timestampPdfWeb } from "./webPdfSign.ts";
import { buildTimeStampReq, fetchWebTimestamp, parseTimeStampResp, parseTstInfoImprint } from "./webTimestamp.ts";

const createdIds: string[] = [];

afterEach(async () => {
  for (const id of createdIds.splice(0)) await webIdDelete(id);
});

async function makeBlankPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return await doc.save();
}

async function buildSignedTsaToken(messageImprintDer: Uint8Array): Promise<Uint8Array> {
  const tsa = await webIdGenerate("Mock TSA Authority", "tsa-pass");
  createdIds.push(tsa.id);
  const { certDer, privateKey } = await webIdUnlock(tsa.id, "tsa-pass");

  const genTime = new TextEncoder().encode("20261215120000Z");
  const tstInfo = derSeq(
    derInt(1),
    derOid("1.2.3.4"),
    messageImprintDer,
    derInt(42),
    derTag(0x18, genTime),
  );
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", asArrayBuffer(tstInfo)));

  const oidSignedData = "1.2.840.113549.1.7.2";
  const oidTstInfo = "1.2.840.113549.1.9.16.1.4";
  const oidSha256 = "2.16.840.1.101.3.4.2.1";
  const oidRsa = "1.2.840.113549.1.1.1";
  const oidContentType = "1.2.840.113549.1.9.3";
  const oidMessageDigest = "1.2.840.113549.1.9.4";

  const sha256Alg = derSeq(derOid(oidSha256), derNull());
  const signedAttrsSet = derSet(
    derSeq(derOid(oidContentType), derSet(derOid(oidTstInfo))),
    derSeq(derOid(oidMessageDigest), derSet(derOctetString(digest))),
  );
  const sig = new Uint8Array(
    await globalThis.crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, asArrayBuffer(signedAttrsSet)),
  );
  const certNode = parseDerNode(certDer, 0);
  const tbs = certNode.children[0];
  const serialRaw = tbs.children[1].raw;
  const issuerRaw = tbs.children[3].raw;
  const signerInfo = derSeq(
    derInt(1),
    derSeq(issuerRaw, serialRaw),
    sha256Alg,
    derTag(0xa0, parseDerNode(signedAttrsSet).content),
    derSeq(derOid(oidRsa), derNull()),
    derOctetString(sig),
  );
  const signedData = derSeq(
    derInt(3),
    derSet(sha256Alg),
    derSeq(derOid(oidTstInfo), derTag(0xa0, derOctetString(tstInfo))),
    derTag(0xa0, certDer),
    derSet(signerInfo),
  );
  return derSeq(derOid(oidSignedData), derTag(0xa0, signedData));
}

function makeMockTsaFetch(): typeof fetch {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = new Uint8Array(init?.body as ArrayBuffer);
    const req = parseDerNode(body, 0);
    const messageImprint = req.children[1];
    const token = await buildSignedTsaToken(messageImprint.raw);
    const resp = derSeq(derSeq(derInt(0)), token);
    return new Response(asArrayBuffer(resp), {
      status: 200,
      headers: { "Content-Type": "application/timestamp-reply" },
    });
  }) as typeof fetch;
}

test("webTimestamp builds TimeStampReq, parses TimeStampResp/TSTInfo, and surfaces browser CORS guidance", async () => {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode("abc").buffer));
  const reqDer = buildTimeStampReq(digest);
  const reqNode = parseDerNode(reqDer, 0);
  assert.equal(reqNode.tag, 0x30);

  const token = await fetchWebTimestamp("https://tsa.example.org/tsr", digest, makeMockTsaFetch());
  const contentInfo = parseDerNode(token, 0);
  const signedData = contentInfo.children[1].children[0];
  const encapOctet = signedData.children[2].children[1].children[0];
  const imprint = parseTstInfoImprint(encapOctet.content);
  assert.ok(imprint);
  assert.deepEqual(imprint.hashedMessage, digest);

  const refusal = derSeq(derSeq(derInt(2), derSeq(derUtf8("policy denied"))));
  assert.throws(() => parseTimeStampResp(refusal), /policy denied/);

  await assert.rejects(
    () =>
      fetchWebTimestamp("https://tsa.example.org/tsr", digest, async () => {
        throw new TypeError("Failed to fetch");
      }),
    /CORS/,
  );
});

test("signPdfWeb embeds id-aa-timeStampToken when timestampUrl is provided and verifies timestamped: true", async () => {
  const signer = await webIdGenerate("Jane Doe, PE", "sign-pw");
  createdIds.push(signer.id);
  const origFetch = globalThis.fetch;
  globalThis.fetch = makeMockTsaFetch();
  try {
    const signed = await signPdfWeb({
      pdf: await makeBlankPdf(),
      id: signer.id,
      passphrase: "sign-pw",
      name: "Jane Doe, PE",
      reason: "Stamped release",
      location: "Example City",
      timestampUrl: "https://tsa.example.org/tsr",
      certify: "",
    });
    const sigs = await readSignatures(asArrayBuffer(signed));
    assert.equal(sigs.length, 1);
    assert.equal(sigs[0].crypto?.signatureValid, true);
    assert.equal(sigs[0].crypto?.digestMatches, true);
    assert.equal(sigs[0].crypto?.timestamped, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("timestampPdfWeb appends a /DocTimeStamp (/ETSI.RFC3161) revision and readSignatures validates it", async () => {
  const stamped = await timestampPdfWeb({
    pdf: await makeBlankPdf(),
    timestampUrl: "https://tsa.example.org/tsr",
    fetchImpl: makeMockTsaFetch(),
  });
  const sigs = await readSignatures(asArrayBuffer(stamped));
  assert.equal(sigs.length, 1);
  assert.equal(sigs[0].subFilter, "ETSI.RFC3161");
  assert.equal(sigs[0].crypto?.coversWholeDocument, true);
  assert.equal(sigs[0].crypto?.digestMatches, true);
  assert.equal(sigs[0].crypto?.signatureValid, true);
  assert.equal(sigs[0].crypto?.timestamped, true);
});

test("readDocumentSecurityStore inspects offline /DSS Certs, OCSPs, CRLs, and VRI counts", async () => {
  const base = await makeBlankPdf();
  assert.equal(await readDocumentSecurityStore(asArrayBuffer(base)), null);

  const doc = await PDFDocument.load(base);
  const ctx = doc.context;
  const dummyStream = (bytes: Uint8Array) => {
    const stream = ctx.flateStream(bytes);
    return ctx.register(stream);
  };
  const vriDict = ctx.obj({});
  vriDict.set(PDFName.of("AABBCCDD"), ctx.obj({}));
  const dssDict = ctx.obj({
    Certs: ctx.obj([dummyStream(Uint8Array.of(1, 2, 3)), dummyStream(Uint8Array.of(4, 5, 6))]),
    OCSPs: ctx.obj([dummyStream(Uint8Array.of(7, 8))]),
    CRLs: ctx.obj([]),
    VRI: vriDict,
  });
  const dssRef = ctx.register(dssDict);
  doc.catalog.set(PDFName.of("DSS"), dssRef);

  const withDss = await doc.save();
  const summary = await readDocumentSecurityStore(asArrayBuffer(withDss));
  assert.deepEqual(summary, { certs: 2, ocsps: 1, crls: 0, vri: 1 });
});
