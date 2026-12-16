import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { encryptPdfBytes, encryptDocument, type EncryptOptions } from "./encryptPdf.ts";
import { ALL_ALLOWED, permissionsFromP, pFromPermissions, type Permissions } from "./permissions.ts";
import { PdfJsRenderer, PasswordRequiredError } from "../render/PdfJsRenderer.ts";
import * as pdfjsLib from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

const asBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const MARKER = "ENCRYPT-PLAINTEXT-MARKER";
/**
 * ⚠⚠ pdf-lib writes `drawText` as a PDF **hex string** `<454E43...>`, so a
 * search for the ASCII marker misses it even in a completely unencrypted file.
 * Both forms, or the search is blind — see the calibration test.
 */
const MARKER_HEX = [...new TextEncoder().encode(MARKER)]
  .map((x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();

async function plainPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]).drawText(MARKER, { x: 20, y: 100, size: 12 });
  doc.setTitle(MARKER);
  return doc.save({ useObjectStreams: false });
}

/** Every stream body in a saved file, whether or not it inflates. */
function streamBodies(bytes: Uint8Array): Uint8Array[] {
  const raw = new TextDecoder("latin1").decode(bytes);
  const out: Uint8Array[] = [];
  for (let i = raw.indexOf("stream"); i >= 0; i = raw.indexOf("stream", i + 1)) {
    if (raw.slice(i - 3, i) === "end") continue;
    const start = raw[i + 6] === "\r" ? i + 8 : i + 7;
    const end = raw.indexOf("endstream", start);
    if (end > start) out.push(bytes.slice(start, end));
  }
  return out;
}

/**
 * Is the marker visible in this file — through compression, and in either
 * encoding pdf-lib might have used?
 *
 * ⚠⚠ **AN ABSENCE ASSERTION OVER A LOSSY TRANSFORM CANNOT FAIL FOR THE RIGHT
 * REASON.** The first version of this searched the raw bytes and reported
 * "absent, therefore encrypted" — absent because pdf-lib FLATE-COMPRESSES.
 * The second inflated and still missed, because of the hex encoding above.
 * Each version would have passed unchanged over a file with no encryption at
 * all. The calibration test below is what caught both, and it is the reason
 * this helper is used through a calibrated pair rather than alone.
 */
function markerVisible(bytes: Uint8Array): boolean {
  const whole = new TextDecoder("latin1").decode(bytes);
  if (whole.includes(MARKER) || whole.toUpperCase().includes(MARKER_HEX)) return true;
  for (const body of streamBodies(bytes)) {
    let text: string;
    try { text = new TextDecoder("latin1").decode(inflateSync(body)); } catch { continue; }
    if (text.includes(MARKER) || text.toUpperCase().includes(MARKER_HEX)) return true;
  }
  return false;
}

const OPTS = (over: Partial<EncryptOptions> = {}): EncryptOptions => ({
  ownerPassword: "owner-secret",
  ...over,
});

/* ── the calibrated pair. NEITHER HALF MEANS ANYTHING ALONE. ──────────────── */

test("⚠⚠ CALIBRATION — the marker IS visible in the PLAIN save, so the absence test below can fail", async () => {
  assert.equal(
    markerVisible(await plainPdf()), true,
    "the search cannot see the marker even unencrypted — every absence assertion in this file is then vacuous",
  );
});

test("the marker is NOT visible once encrypted", async () => {
  const enc = await encryptPdfBytes(asBuffer(await plainPdf()), OPTS({ userPassword: "open-me" }));
  assert.equal(markerVisible(enc), false, "the content was not actually encrypted");
});

/* ── the /Encrypt dictionary ──────────────────────────────────────────────── */

test("the /Encrypt dictionary is V5/R6/AESV3 with correctly sized entries", async () => {
  const enc = await encryptPdfBytes(asBuffer(await plainPdf()), OPTS());
  const raw = new TextDecoder("latin1").decode(enc);
  assert.match(raw, /\/Filter\s*\/Standard/, "no standard security handler");
  assert.match(raw, /\/V 5\b/, "not V5");
  assert.match(raw, /\/R 6\b/, "not R6");
  assert.match(raw, /\/CFM\s*\/AESV3/, "not AES-256");
  assert.match(raw, /\/Encrypt \d+ \d+ R/, "the trailer does not reference the dictionary");
  assert.match(raw, /\/ID \[/, "an encrypted file needs an /ID");
  // ⚠ Sizes are the spec's, and a wrong one is the failure a round trip can hide:
  // some readers accept a short /U by ignoring the salts.
  const sized = (key: string, bytes: number) => {
    const m = new RegExp(`/${key} <([0-9A-Fa-f]+)>`).exec(raw);
    assert.ok(m, `/${key} missing`);
    assert.equal(m![1].length / 2, bytes, `/${key} must be ${bytes} bytes`);
  };
  sized("U", 48); sized("O", 48); sized("UE", 32); sized("OE", 32); sized("Perms", 16);
});

/* ── the round trip, through the PRODUCT'S OWN reader ─────────────────────── */

test("a non-empty user password: refused without it, opens with it, text recovered", async () => {
  const enc = await encryptPdfBytes(asBuffer(await plainPdf()), OPTS({ userPassword: "open-me" }));

  await assert.rejects(
    () => new PdfJsRenderer().load(asBuffer(enc)),
    (e: unknown) => e instanceof PasswordRequiredError,
    "an encrypted file must refuse to open with no password",
  );

  const doc = await pdfjsLib.getDocument({ data: enc.slice(), password: "open-me" }).promise;
  const content = await (await doc.getPage(1)).getTextContent();
  const text = content.items.map((i) => ("str" in i ? i.str : "")).join("");
  assert.equal(text, MARKER, "the decrypted content stream did not round-trip");
  await doc.loadingTask.destroy();
});

test("⚠⚠ an EMPTY user password: genuinely encrypted, but opens with NO prompt", async () => {
  // The permissions-only case. Same feature, different argument.
  const enc = await encryptPdfBytes(asBuffer(await plainPdf()), OPTS({ userPassword: "" }));
  assert.equal(markerVisible(enc), false, "it must still be really encrypted");

  const r = new PdfJsRenderer();
  await r.load(asBuffer(enc)); // ⚠ no password, and it must NOT throw
  assert.equal(r.pageCount(), 1);

  /**
   * ⚠⚠ ADDED BECAUSE A MUTATION GOT PAST THIS TEST. Deriving a per-object key
   * under AESV3 — the natural carry-over from an R2 implementation — leaves the
   * file openable and its `/P` readable, and breaks only the CONTENT. Opening
   * the document proved nothing about whether the bytes decrypt; this path is
   * the permissions-only one, and it has to check the same thing the
   * password path does. Caught by one test out of ten before this.
   */
  const doc = await pdfjsLib.getDocument({ data: enc.slice() }).promise;
  const content = await (await doc.getPage(1)).getTextContent();
  assert.equal(
    content.items.map((i) => ("str" in i ? i.str : "")).join(""), MARKER,
    "it opened, but its content did not decrypt",
  );
  await doc.loadingTask.destroy();
});

/* ── /P: written by pFromPermissions, read back by permissionsFromPdfJs ───── */

test("⚠ /P survives the round trip and both sides agree, for every single-capability mask", async () => {
  const DENY_ALL: Permissions = Object.fromEntries(
    Object.keys(ALL_ALLOWED).map((k) => [k, false]),
  ) as unknown as Permissions;

  for (const cap of Object.keys(ALL_ALLOWED) as (keyof Permissions)[]) {
    const permissions = { ...DENY_ALL, [cap]: true };
    const enc = await encryptPdfBytes(asBuffer(await plainPdf()), OPTS({ userPassword: "", permissions }));
    const r = new PdfJsRenderer();
    await r.load(asBuffer(enc));
    const read = await r.getPermissions();
    assert.deepEqual(read, permissionsFromP(pFromPermissions(permissions)), `mask for ${cap}`);
    assert.equal(read[cap], true, `${cap} was written as allowed and read back denied`);
  }
});

test("deny-all is readable as deny-all, not as an unencrypted document", async () => {
  const DENY_ALL: Permissions = Object.fromEntries(
    Object.keys(ALL_ALLOWED).map((k) => [k, false]),
  ) as unknown as Permissions;
  const enc = await encryptPdfBytes(asBuffer(await plainPdf()), OPTS({ userPassword: "", permissions: DENY_ALL }));
  const r = new PdfJsRenderer();
  await r.load(asBuffer(enc));
  // ⚠ `permissionsFromPdfJs(null)` means ALL ALLOWED — so a reader that lost the
  // /P entirely would report the exact opposite of what we asked for.
  assert.deepEqual(await r.getPermissions(), DENY_ALL);
});

/* ── the things a round trip alone would not notice ───────────────────────── */

test("⚠ the default randomness is real — two encryptions of the same input differ", async () => {
  const plain = await plainPdf();
  const a = await encryptPdfBytes(asBuffer(plain), OPTS({ userPassword: "x" }));
  const b = await encryptPdfBytes(asBuffer(plain), OPTS({ userPassword: "x" }));
  assert.notEqual(
    new TextDecoder("latin1").decode(a), new TextDecoder("latin1").decode(b),
    "identical output twice means the salts and IVs are not random",
  );
});

test("an injected randomness source makes the output reproducible", async () => {
  const fixed = (n: number) => new Uint8Array(n).fill(7);
  const plain = await plainPdf();
  const a = await encryptPdfBytes(asBuffer(plain), OPTS({ userPassword: "x", randomBytes: fixed }));
  const b = await encryptPdfBytes(asBuffer(plain), OPTS({ userPassword: "x", randomBytes: fixed }));
  assert.deepEqual(a, b);
});

test("an owner password is required — permissions with nothing protecting them is not a feature", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  await assert.rejects(() => encryptDocument(doc, { ownerPassword: "" }), /owner password is required/);
});

test("recursively encrypts strings inside nested dicts, arrays, and indirect strings", async () => {
  const { PDFName, PDFString } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 200]);
  page.drawText(MARKER, { x: 20, y: 100, size: 12 });
  const nested = doc.context.obj({
    Inner: { Deep: PDFString.of(MARKER) },
    List: [PDFString.of(MARKER), { Item: PDFString.of(MARKER) }],
  });
  page.node.set(PDFName.of("CustomNested"), nested);
  const indirectStr = doc.context.register(PDFString.of(MARKER));
  page.node.set(PDFName.of("CustomIndirectStr"), indirectStr);

  const plainBytes = await doc.save({ useObjectStreams: false });
  assert.equal(markerVisible(plainBytes), true, "calibration: marker visible before encryption");

  const encBytes = await encryptPdfBytes(asBuffer(plainBytes), OPTS({ userPassword: "pw" }));
  assert.equal(markerVisible(encBytes), false, "nested, array, and indirect strings must all be encrypted");
});

test("encryptMetadata: false keeps /Type /Metadata stream plaintext while encrypting document", async () => {
  const { PDFName } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]).drawText("SECRET-BODY", { x: 20, y: 100, size: 12 });
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/">PUBLIC-XMP-TAG</x:xmpmeta>';
  const metaStream = doc.context.stream(new TextEncoder().encode(xmp), {
    Type: PDFName.of("Metadata"),
    Subtype: PDFName.of("XML"),
  });
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(metaStream));

  const encMetaFalse = await encryptPdfBytes(
    asBuffer(await doc.save({ useObjectStreams: false })),
    OPTS({ userPassword: "pw", encryptMetadata: false }),
  );
  const rawLatin = new TextDecoder("latin1").decode(encMetaFalse);
  assert.ok(rawLatin.includes("PUBLIC-XMP-TAG"), "XMP metadata stream stays unencrypted when encryptMetadata=false");
  assert.equal(rawLatin.includes("SECRET-BODY"), false, "page body stays encrypted");
});
