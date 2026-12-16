import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PDFDocument, PDFName, PDFDict, PDFNumber, PDFArray, PDFRef } from "pdf-lib";
import { readFileSync } from "node:fs";
import { SAMPLE } from "../testing/fixtures.ts";
import { addFormField } from "../forms/formWrite.ts";
import { readSignatures } from "./signatures.ts";
import { signPdfWeb } from "./webPdfSign.ts";
import {
  webIdDelete,
  webIdExport,
  webIdExportTrusted,
  webIdGenerate,
  webIdImportBytes,
  webIdList,
  webIdListTrusted,
  webIdTrust,
  webIdUnlock,
  webIdUntrust,
} from "./webIdStore.ts";
import { asArrayBuffer, derBitString, derInt, derNull, derOctetString, derOid, derSeq, pemEncode } from "./webAsn1.ts";

const createdIds: string[] = [];
const createdTrusts: string[] = [];

afterEach(async () => {
  for (const id of createdIds.splice(0)) await webIdDelete(id);
  for (const id of createdTrusts.splice(0)) await webIdUntrust(id);
});

async function makeBlankPdf(useObjectStreams: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return await doc.save({ useObjectStreams });
}

test("webIdStore generates RSA ID, unlocks with passphrase, refuses wrong passphrase, exports and deletes", async () => {
  const id = await webIdGenerate("Alex Morgan, PE", "secret-pass");
  createdIds.push(id.id);
  assert.equal(id.subject, "Alex Morgan, PE");
  assert.equal(id.selfSigned, true);
  assert.ok(id.fingerprint.length === 64);

  const list = await webIdList();
  assert.ok(list.some((x) => x.id === id.id));

  await assert.rejects(() => webIdUnlock(id.id, "wrong-pass"), /Wrong passphrase/);
  const unlocked = await webIdUnlock(id.id, "secret-pass");
  assert.equal(unlocked.subject, "Alex Morgan, PE");

  const pem = await webIdExport(id.id);
  assert.match(pem, /BEGIN CERTIFICATE/);

  const t = await webIdTrust(pem);
  createdTrusts.push(t.id);
  assert.ok((await webIdListTrusted()).some((x) => x.id === t.id));
  assert.equal((await webIdExportTrusted(t.id)).trim(), pem.trim());

  await webIdUntrust(t.id);
  assert.ok(!(await webIdListTrusted()).some((x) => x.id === t.id));
  await webIdDelete(id.id);
  assert.ok(!(await webIdList()).some((x) => x.id === id.id));
});

test("webPdfSign signs classic xref-table and PDF 1.5 xref-stream PDFs, verifies trust, detects tampering and appending", async () => {
  const id = await webIdGenerate("Signer Alpha", "pw-123");
  createdIds.push(id.id);
  const pem = await webIdExport(id.id);

  for (const useObjectStreams of [false, true]) {
    const base = await makeBlankPdf(useObjectStreams);
    const signed = await signPdfWeb({
      pdf: base,
      id: id.id,
      passphrase: "pw-123",
      name: "Signer Alpha",
      reason: "Issued for Permit",
      location: "Portland, OR",
      certify: "form-fill",
      appearance: {
        page: 0,
        rect: [72, 620, 290, 690],
        showName: true,
        showDn: true,
        showDate: true,
        showReason: true,
        showLocation: true,
        showLabels: true,
        showBorder: true,
        graphicLayout: "left",
      },
    });

    // Acrobat /ByteRange bracket exclusion: a = offset('<'), b = offset('>') + 1
    const sigsUntrusted = await readSignatures(asArrayBuffer(signed));
    assert.equal(sigsUntrusted.length, 1);
    const s0 = sigsUntrusted[0];
    assert.equal(s0.signed, true);
    assert.equal(s0.signer, "Signer Alpha");
    assert.equal(s0.reason, "Issued for Permit");
    assert.equal(s0.location, "Portland, OR");
    assert.equal(s0.certifies, "form-fill");
    assert.ok(s0.byteRange);
    const [, a, b, c] = s0.byteRange!;
    assert.equal(signed[a], 0x3c, "ByteRange a ends right BEFORE '<'");
    assert.equal(signed[b - 1], 0x3e, "ByteRange b starts right AFTER '>'");
    assert.equal(b + c, signed.length, "ByteRange covers through EOF");
    assert.equal(s0.status.state, "untrusted-issuer");
    assert.equal(s0.crypto?.digestMatches, true);
    assert.equal(s0.crypto?.signatureValid, true);

    // Trusting the signer's certificate upgrades the verdict to valid (explicit)
    const trusted = await webIdTrust(pem);
    createdTrusts.push(trusted.id);
    const sigsValid = await readSignatures(asArrayBuffer(signed));
    assert.equal(sigsValid[0].status.state, "valid");
    assert.equal(sigsValid[0].crypto?.trustedVia, "explicit");

    // Mutate 1 byte inside signed range -> invalid-digest
    const tamperedDoc = signed.slice();
    tamperedDoc[10] ^= 0x01;
    const sigsDigest = await readSignatures(asArrayBuffer(tamperedDoc));
    assert.equal(sigsDigest[0].status.state, "invalid-digest");

    // Corrupt a byte inside the hex CMS /Contents -> unsupported/invalid-signature (never valid)
    const tamperedSig = signed.slice();
    tamperedSig[a + 20] = tamperedSig[a + 20] === 0x30 ? 0x31 : 0x30;
    const sigsCorrupt = await readSignatures(asArrayBuffer(tamperedSig));
    assert.notEqual(sigsCorrupt[0].status.state, "valid");

    // Append bytes after %%EOF -> modified-after
    const appended = new Uint8Array(signed.length + 64);
    appended.set(signed);
    appended.set(new TextEncoder().encode("\n% appended comment after signing\n"), signed.length);
    const sigsAppended = await readSignatures(asArrayBuffer(appended));
    assert.equal(sigsAppended[0].status.state, "modified-after");

    await webIdUntrust(trusted.id);
  }
});

test("webPdfSign signs into an existing unsigned field and countersigns preserving both signatures", async () => {
  const id1 = await webIdGenerate("First Signer", "pass-1");
  const id2 = await webIdGenerate("Second Signer", "pass-2");
  createdIds.push(id1.id, id2.id);
  const t1 = await webIdTrust(await webIdExport(id1.id));
  const t2 = await webIdTrust(await webIdExport(id2.id));
  createdTrusts.push(t1.id, t2.id);

  const blank = await makeBlankPdf(false);
  const withField = await addFormField(asArrayBuffer(blank), {
    type: "signature",
    page: 0,
    x: 60,
    y: 660,
    width: 180,
    height: 60,
    name: "EngineerSig",
  });

  const signed1 = await signPdfWeb({
    pdf: withField.bytes,
    id: id1.id,
    passphrase: "pass-1",
    name: "First Signer",
    reason: "Approved",
    location: "",
    certify: "",
    targetField: "EngineerSig",
  });

  const signed2 = await signPdfWeb({
    pdf: signed1,
    id: id2.id,
    passphrase: "pass-2",
    name: "Second Signer",
    reason: "Concurred",
    location: "Seattle, WA",
    certify: "",
    appearance: {
      page: 0,
      rect: [300, 660, 480, 720],
      showName: true,
      showDn: true,
      showDate: true,
      showReason: true,
      showLocation: true,
      showLabels: true,
      showBorder: true,
      graphicLayout: "left",
    },
  });

  const both = await readSignatures(asArrayBuffer(signed2));
  assert.equal(both.length, 2);
  assert.ok(both.every((s) => s.signed && s.status.state === "valid"), "both countersigned signatures verify valid");
});

test("webIdImportBytes imports unencrypted PEM identity and refuses invalid binary PKCS#12 clearly", async () => {
  await assert.rejects(
    () => webIdImportBytes(Uint8Array.of(0x30, 0x82, 0x01, 0x00), "pw"),
    /Truncated ASN\.1|PKCS#12|Malformed/i,
  );

  const gen = await webIdGenerate("PEM Importer", "export-pw");
  const certPem = await webIdExport(gen.id);
  // Build a fresh WebCrypto key + cert matching PEM import format
  const pair = await globalThis.crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await globalThis.crypto.subtle.exportKey("pkcs8", pair.privateKey));
  // Combine cert PEM from gen with a valid PKCS#8 PRIVATE KEY PEM
  const pemBundle = certPem + pemEncode("PRIVATE KEY", pkcs8);
  await webIdDelete(gen.id);

  const imported = await webIdImportBytes(new TextEncoder().encode(pemBundle), "new-pw");
  createdIds.push(imported.id);
  assert.equal(imported.subject, "PEM Importer");

  // Cleanly reject malformed dummy DER ASN.1 sequence
  const bogusKey = derSeq(derInt(0), derSeq(derOid("1.2.840.113549.1.1.1"), derNull()), derOctetString(derBitString(Uint8Array.of(1))));
  await assert.rejects(() => webIdImportBytes(new TextEncoder().encode(certPem + pemEncode("PRIVATE KEY", bogusKey)), "pw"));
});

test("⚠⚠⚠ signed PDFs NEVER collide with /ObjStm or /XRef object numbers and emit valid AcroForm + two-column appearance", async () => {
  const id = await webIdGenerate("Strict Reader Signer", "strict-pw");
  createdIds.push(id.id);
  const t = await webIdTrust(await webIdExport(id.id));
  createdTrusts.push(t.id);

  // Fresh pdf-lib document saved with useObjectStreams: true has largestObjectNumber=4
  // even though /ObjStm is object 5 and /XRef is object 6 (/Size 7).
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const freshCompressed = await doc.save({ useObjectStreams: true });
  const fixtures = [
    freshCompressed,
    new Uint8Array(readFileSync(SAMPLE)),
  ];

  for (const base of fixtures) {
    const baseText = new TextDecoder("latin1").decode(base);
    const maxBaseSize = Math.max(...[...baseText.matchAll(/\/Size\s+(\d+)/g)].map((m) => Number(m[1])));

    const signed = await signPdfWeb({
      pdf: base,
      id: id.id,
      passphrase: "strict-pw",
      name: "Strict Reader Signer",
      reason: "Issued for Construction",
      location: "Portland, OR",
      certify: "form-fill-and-annotate",
      appearance: {
        page: 0,
        rect: [80, 620, 320, 700],
        showName: true,
        showDn: true,
        showDate: true,
        showReason: true,
        showLocation: true,
        showLabels: true,
        showBorder: true,
        graphicLayout: "left",
      },
    });

    // Appended newly-created objects (Sig, AP, Widget, XRef) must never collide with base /ObjStm, /XRef, or < /Size
    const forbiddenStructuralIds = new Set(
      [...baseText.matchAll(/(?:^|[\r\n])(\d+)\s+\d+\s+obj\b(?:(?!endobj)[\s\S])*?\/Type\s*\/(?:ObjStm|XRef)\b/g)].map(
        (m) => Number(m[1]),
      ),
    );
    const appendedText = new TextDecoder("latin1").decode(signed.subarray(base.length));
    const appendedIds = [...appendedText.matchAll(/(?:^|[\r\n])(\d+)\s+\d+\s+obj\b/g)].map((m) => Number(m[1]));
    assert.ok(appendedIds.length >= 4, "expected appended signature/appearance/widget/xref objects");
    for (const objId of appendedIds) {
      assert.ok(
        !forbiddenStructuralIds.has(objId),
        `appended object ${objId} collided with base /ObjStm or /XRef stream object`,
      );
    }
    const xrefObjMatch = /(?:^|[\r\n])(\d+)\s+0\s+obj\b(?:(?!endobj)[\s\S])*?\/Type\s*\/XRef\b/.exec(appendedText);
    if (xrefObjMatch) {
      assert.ok(
        Number(xrefObjMatch[1]) >= maxBaseSize,
        `appended /XRef object ${xrefObjMatch[1]} must be >= base /Size ${maxBaseSize}`,
      );
    }

    // Two-column Digital ID appearance renders signer name + Digitally signed by + Date:
    assert.match(appendedText, /\(Strict\) Tj/);
    assert.match(appendedText, /\(Reader Signer\) Tj/);
    assert.match(appendedText, /\(Digitally signed by Strict Reader Signer\) Tj/);
    assert.match(appendedText, /\(Date: \d{4}\.\d{2}\.\d{2} \d{2}:\d{2}:\d{2}[+-]\d{2}'\d{2}'\) Tj/);

    // Reloading through pdf-lib must see pages, catalog /AcroForm /SigFlags >= 3, /Perms /DocMDP, and /ID
    const reloaded = await PDFDocument.load(signed, { updateMetadata: false });
    assert.ok(reloaded.getPageCount() >= 1);
    const acro = reloaded.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
    assert.ok(acro, "signed catalog must expose /AcroForm");
    const sigFlags = acro.lookupMaybe(PDFName.of("SigFlags"), PDFNumber);
    assert.ok(sigFlags && (sigFlags.asNumber() & 3) === 3, "signed /AcroForm must set /SigFlags 3");
    assert.ok(reloaded.catalog.lookupMaybe(PDFName.of("Perms"), PDFDict), "certified PDF must carry /Perms");
    assert.ok(reloaded.context.trailerInfo.ID instanceof PDFArray, "signed PDF must carry /ID");

    const sigs = await readSignatures(asArrayBuffer(signed));
    assert.equal(sigs.length, 1);
    assert.equal(sigs[0].status.state, "valid");
  }

  // Signing an existing field must also ensure /AcroForm /SigFlags >= 3
  const withField = await addFormField(asArrayBuffer(await makeBlankPdf(true)), {
    type: "signature",
    page: 0,
    x: 60,
    y: 660,
    width: 240,
    height: 70,
    name: "FieldSig1",
  });
  const signedField = await signPdfWeb({
    pdf: withField.bytes,
    id: id.id,
    passphrase: "strict-pw",
    name: "Field Signer",
    reason: "Reviewed",
    location: "",
    certify: "",
    targetField: "FieldSig1",
  });
  const reloadedField = await PDFDocument.load(signedField, { updateMetadata: false });
  const fieldAcro = reloadedField.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  const fieldSigFlags = fieldAcro?.lookupMaybe(PDFName.of("SigFlags"), PDFNumber);
  assert.ok(fieldSigFlags && (fieldSigFlags.asNumber() & 3) === 3);
  assert.ok((await PDFDocument.load(signedField)).context.trailerInfo.Root instanceof PDFRef);
});

test("webIdGenerate encodes C, E, O, OU, CN into X.509 DN, renders wrapped DN + Bluebeam date, and rejects invalid country", async () => {
  await assert.rejects(
    () => webIdGenerate("Jane Doe, PE", "pw", { country: "USA" }),
    /2-letter ISO code/,
  );

  const id = await webIdGenerate("Jane Doe, PE", "dn-pass", {
    email: "jane@example.org",
    organization: "Acme Engineering",
    organizationalUnit: "Structural",
    country: "us",
  });
  createdIds.push(id.id);
  assert.equal(id.commonName, "Jane Doe, PE");
  assert.equal(
    id.dn,
    "C=US, E=jane@example.org, O=Acme Engineering, OU=Structural, CN=Jane Doe, PE",
  );

  const trusted = await webIdTrust(await webIdExport(id.id));
  createdTrusts.push(trusted.id);
  assert.equal(
    trusted.dn,
    "C=US, E=jane@example.org, O=Acme Engineering, OU=Structural, CN=Jane Doe, PE",
  );

  const base = await makeBlankPdf(true);
  const signed = await signPdfWeb({
    pdf: base,
    id: id.id,
    passphrase: "dn-pass",
    name: id.commonName!,
    reason: "",
    location: "",
    certify: "",
    appearance: {
      page: 0,
      rect: [72, 620, 320, 700],
      showName: true,
      showDn: true,
      showDate: true,
      showReason: true,
      showLocation: true,
      showLabels: true,
      showBorder: true,
      graphicLayout: "left",
    },
  });

  const text = new TextDecoder("latin1").decode(signed);
  assert.match(text, /\/ContactInfo \(jane@example\.org\)/);
  assert.match(text, /\(Digitally signed by Jane Doe, PE\) Tj/);
  assert.ok(text.includes("DN: C=US,"), "appearance stream must include DN:");
  assert.ok(text.includes("Acme Engineering"), "appearance stream must include O=");
  assert.ok(text.includes("Structural"), "appearance stream must include OU=");
  assert.ok(text.includes("Date: "), "appearance stream must include Date:");

  const sigs = await readSignatures(asArrayBuffer(signed));
  assert.equal(sigs.length, 1);
  assert.equal(sigs[0].status.state, "valid");
});
