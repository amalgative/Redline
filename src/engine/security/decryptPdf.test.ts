import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { encryptPdfBytes } from "./encryptPdf.ts";
import {
  decryptPdfBytes,
  md5,
  OwnerPasswordRequiredError,
  rc4,
  UnsupportedEncryptionError,
  WrongPasswordError,
} from "./decryptPdf.ts";
import { ALL_ALLOWED } from "./permissions.ts";

const asBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

test("RFC 1321 MD5 & RC4 known-answer test vectors match standard outputs", () => {
  const te = new TextEncoder();
  assert.equal(hex(md5(te.encode(""))), "d41d8cd98f00b204e9800998ecf8427e");
  assert.equal(hex(md5(te.encode("abc"))), "900150983cd24fb0d6963f7d28e17f72");
  assert.equal(hex(md5(te.encode("message digest"))), "f96b697d7cb7938d525a2f31aaf161d0");

  // RFC 6229 / standard RC4 vector: key = "Key", plaintext = "Plaintext" -> BBF316E8D940AF0AD3
  const ct = rc4(te.encode("Key"), te.encode("Plaintext"));
  assert.equal(hex(ct), "bbf316e8d940af0ad3");
  assert.equal(new TextDecoder().decode(rc4(te.encode("Key"), ct)), "Plaintext");
});

async function richSamplePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.drawText("HELLO-DECRYPT-TEXT", { x: 30, y: 200, size: 14 });
  doc.setTitle("Drawing A-101");
  page.node.set(
    PDFName.of("NestedMeta"),
    doc.context.obj({
      Sub: { Label: PDFString.of("Nested-Value") },
      Arr: [PDFString.of("Array-Item")],
    }),
  );
  return doc.save({ useObjectStreams: false });
}

test("decryptPdfBytes round-trips V5/R6 encrypted PDFs cleanly with owner or user password", async () => {
  const src = await richSamplePdf();
  const restricted = { ...ALL_ALLOWED, print: false, modify: false, printHighRes: false };
  const encrypted = await encryptPdfBytes(asBuffer(src), {
    ownerPassword: "owner-pw",
    userPassword: "user-pw",
    permissions: restricted,
  });

  // 1. Plain pdf-lib MUST reject encrypted bytes without ignoreEncryption
  await assert.rejects(() => PDFDocument.load(encrypted));

  // 2. Wrong password throws WrongPasswordError
  await assert.rejects(() => decryptPdfBytes(encrypted, "wrong"), (e) => e instanceof WrongPasswordError);

  // 3. User password succeeds with role="user", rejected when requireOwner=true
  const userDec = await decryptPdfBytes(encrypted, "user-pw");
  assert.equal(userDec.wasEncrypted, true);
  assert.equal(userDec.role, "user");
  assert.equal(userDec.revision, 6);
  assert.equal(userDec.permissions.print, false);
  await assert.rejects(
    () => decryptPdfBytes(encrypted, "user-pw", { requireOwner: true }),
    (e) => e instanceof OwnerPasswordRequiredError,
  );

  // 4. Owner password succeeds with requireOwner=true and yields clean unencrypted PDF
  const ownerDec = await decryptPdfBytes(encrypted, "owner-pw", { requireOwner: true });
  assert.equal(ownerDec.role, "owner");

  // Reload WITHOUT ignoreEncryption in pdf-lib — proves /Encrypt and every string/stream is unlocked!
  const reloaded = await PDFDocument.load(ownerDec.bytes);
  assert.equal(reloaded.isEncrypted, false);
  assert.equal(reloaded.getTitle(), "Drawing A-101");
  const nested = reloaded.getPages()[0].node.lookup(PDFName.of("NestedMeta"), PDFDict);
  const sub = nested.lookup(PDFName.of("Sub"), PDFDict);
  assert.equal(sub.get(PDFName.of("Label"))?.toString() !== undefined, true);

  // Reload in pdf.js with no password prompt and read page text
  const pdoc = await pdfjsLib.getDocument({ data: ownerDec.bytes.slice(), verbosity: 0 }).promise;
  const tc = await (await pdoc.getPage(1)).getTextContent();
  await pdoc.loadingTask.destroy();
  const joined = tc.items.map((it) => ("str" in it ? it.str : "")).join(" ");
  assert.ok(joined.includes("HELLO-DECRYPT-TEXT"), `expected decrypted page text, saw: ${joined}`);
});

test("decryptPdfBytes handles permissions-only PDF (empty user password) & unencrypted passthrough", async () => {
  const src = await richSamplePdf();
  const plainRes = await decryptPdfBytes(src, "");
  assert.equal(plainRes.wasEncrypted, false);

  const encPermOnly = await encryptPdfBytes(asBuffer(src), {
    ownerPassword: "secret",
    userPassword: "",
    permissions: { ...ALL_ALLOWED, copy: false },
  });
  // Empty password opens with user role and is refused by requireOwner
  const userRes = await decryptPdfBytes(encPermOnly, "");
  assert.equal(userRes.role, "user");
  await assert.rejects(() => decryptPdfBytes(encPermOnly, "", { requireOwner: true }), OwnerPasswordRequiredError);

  // Owner password strips permissions cleanly
  const unlocked = await decryptPdfBytes(encPermOnly, "secret", { requireOwner: true });
  const reloaded = await PDFDocument.load(unlocked.bytes);
  assert.equal(reloaded.isEncrypted, false);
});

test("decryptPdfBytes rejects unsupported non-Standard filter", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: "Adobe.PubSec", V: 5, R: 6 }));
  const bytes = await doc.save({ useObjectStreams: false });
  await assert.rejects(() => decryptPdfBytes(bytes, "pw"), UnsupportedEncryptionError);
});
