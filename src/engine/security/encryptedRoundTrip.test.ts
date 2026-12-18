import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import { workerSrcForTest } from "../render/workerSrcForTest.ts";
import { PdfJsRenderer, PasswordRequiredError } from "../render/PdfJsRenderer.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { encryptPdfBytes } from "./encryptPdf.ts";
import { ALL_ALLOWED } from "./permissions.ts";
import type { RectangleMarkup } from "../scene/markup.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrcForTest();

const asBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

async function blankPdfBytes(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return asBuffer(new Uint8Array(await doc.save()));
}

const sampleRect: RectangleMarkup = {
  id: "enc-rect-1",
  type: "rectangle",
  page: 0,
  layerId: null,
  x: 100,
  y: 200,
  width: 140,
  height: 90,
  strokeColor: "#dc2626",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 0,
  lineStyle: "solid",
  author: "SecurityTest",
  createdAt: 1,
  subject: "Encrypted Markup",
  comments: "Should survive AES-256 round-trip",
};

test("AES-256 encrypted PDF with user+owner password recovers editable markups in memory via PdfJsRenderer", async () => {
  const annotated = await exportAnnotatedPdf(await blankPdfBytes(), [sampleRect]);
  const encrypted = await encryptPdfBytes(annotated, {
    userPassword: "user-open-123",
    ownerPassword: "owner-master-456",
    permissions: { ...ALL_ALLOWED, print: false },
  });

  const denied = new PdfJsRenderer();
  await assert.rejects(
    () => denied.load(asBuffer(encrypted)),
    (e: unknown) => e instanceof PasswordRequiredError,
  );
  denied.destroy();

  const opened = new PdfJsRenderer();
  await opened.load(asBuffer(encrypted), { password: "user-open-123" });
  assert.equal(opened.encrypted, true);
  assert.equal(opened.passwordProtected, true);
  const payload = await opened.getEmbeddedMarkups();
  assert.ok(payload, "embedded markups payload must be decrypted and recovered");
  assert.equal(payload.markups.length, 1);
  assert.equal(payload.markups[0]!.id, "enc-rect-1");
  assert.equal(payload.markups[0]!.comments, "Should survive AES-256 round-trip");

  opened.destroy();
  assert.equal(await opened.getEmbeddedMarkups(), null);
});

test("Permissions-only encrypted PDF (empty user password) recovers embedded markups without prompt", async () => {
  const annotated = await exportAnnotatedPdf(await blankPdfBytes(), [sampleRect]);
  const encrypted = await encryptPdfBytes(annotated, {
    userPassword: "",
    ownerPassword: "owner-only-789",
    permissions: { ...ALL_ALLOWED, modify: false },
  });

  const renderer = new PdfJsRenderer();
  await renderer.load(asBuffer(encrypted));
  assert.equal(renderer.encrypted, true);
  assert.equal(renderer.passwordProtected, false);
  const payload = await renderer.getEmbeddedMarkups();
  assert.ok(payload, "permissions-only encrypted copy must recover embedded markups");
  assert.equal(payload.markups[0]!.id, "enc-rect-1");
  renderer.destroy();
});
