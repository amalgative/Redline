import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import { signersForAssignments, TabError } from "./docusignTabs.ts";
import { addFormField } from "../forms/formWrite.ts";

/**
 * ⚠⚠⚠ **THE ONE THING THIS FILE IS FOR: THE TAB ANCHORS AT `y1`, THE FIELD'S
 * TOP EDGE — NOT `y0`.**
 *
 * A PDF `/Rect` is `[x0, y0, x1, y1]` with Y **up**, so its top is `y1`. A
 * DocuSign tab positions from its own **top-left** with Y **down**. Taking `y0`
 * is the natural-looking choice and it is the bottom edge: every signature block
 * then hangs BELOW the box the user drew, by the height of that box. On a
 * title-block signature strip that is the difference between sitting in the
 * block and sitting across the sheet border — and nothing local renders the tab,
 * so no check here would ever see it.
 *
 * ⚠ The FLIP is not tested here; `docusign/envelope.rs` owns it and tests it
 * against a trimmed sheet. This file tests which corner is handed over, and that
 * the CropBox travels with it.
 */

/** A document with one unsigned signature field at a known rectangle. */
async function docWithField(
  rect: { x: number; y: number; width: number; height: number },
  opts: { cropBox?: [number, number, number, number] } = {},
): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  if (opts.cropBox) {
    const [x, y, w, h] = opts.cropBox;
    page.setCropBox(x, y, w, h);
  }
  const bytes = await doc.save();
  /*
   * ⚠⚠ `addFormField` takes CANONICAL coordinates (Y-up, origin at the CropBox)
   * and writes a `/Rect` in the page's own space. That conversion is the thing
   * under test's INPUT, so the fixture goes through the same door a user does
   * rather than writing a rect by hand — a hand-written one would agree with
   * whatever this file assumed and prove nothing.
   */
  const out = await addFormField(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, {
    type: "signature",
    name: "Signature1",
    page: 0,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  });
  return out.bytes.buffer.slice(out.bytes.byteOffset, out.bytes.byteOffset + out.bytes.byteLength) as ArrayBuffer;
}

const ONE = [{ fieldName: "Signature1", email: "a@example.com", name: "A Signer" }];

test("⚠⚠⚠ the tab is anchored at the field's TOP edge, not its bottom", async () => {
  const pdf = await docWithField({ x: 100, y: 200, width: 180, height: 40 });
  const [signer] = await signersForAssignments(pdf, ONE);
  const tab = signer.tabs[0];
  assert.equal(tab.x, 100);
  assert.equal(
    tab.y,
    240,
    "y must be y1 (200 + 40). y0 would hang every signature block a box-height below where it was drawn",
  );
});

test("the CropBox travels with the tab, size AND origin", async () => {
  // ⚠ A trimmed sheet: the CropBox does not start at (0,0), which is the normal
  // case on an architectural drawing and the one a synthetic page hides.
  const pdf = await docWithField({ x: 100, y: 200, width: 180, height: 40 }, { cropBox: [36, 36, 540, 720] });
  const [signer] = await signersForAssignments(pdf, ONE);
  const tab = signer.tabs[0];
  assert.equal(tab.pageWidth, 540);
  assert.equal(tab.pageHeight, 720);
  assert.equal(tab.pageX0, 36, "dropping the origin puts every tab out by the trim");
  assert.equal(tab.pageY0, 36);
});

test("an untrimmed page reports a zero origin rather than omitting it", async () => {
  const pdf = await docWithField({ x: 10, y: 20, width: 100, height: 30 });
  const [signer] = await signersForAssignments(pdf, ONE);
  assert.equal(signer.tabs[0].pageX0, 0);
  assert.equal(signer.tabs[0].pageY0, 0);
});

/**
 * ⚠⚠ `signInApp` is OMITTED when false, never sent as `false`.
 * §H6b.5: a recipient with a `clientUserId` signs inside the app and one without
 * is emailed — **different objects, not convertible once the envelope has
 * gone.** Rust's `skip_serializing_if` does the same on its side; this is the
 * other end of that decision.
 */
test("⚠ signInApp is absent for an emailed recipient and present for a captive one", async () => {
  const pdf = await docWithField({ x: 10, y: 20, width: 100, height: 30 });
  const [emailed] = await signersForAssignments(pdf, ONE);
  assert.ok(!("signInApp" in emailed), `an emailed recipient must OMIT it: ${JSON.stringify(emailed)}`);

  const [captive] = await signersForAssignments(pdf, [{ ...ONE[0], signInApp: true }]);
  assert.equal(captive.signInApp, true);
});

test("names and addresses are trimmed — a trailing space in an email is a bounced envelope", async () => {
  const pdf = await docWithField({ x: 10, y: 20, width: 100, height: 30 });
  const [s] = await signersForAssignments(pdf, [
    { fieldName: "Signature1", email: "  a@example.com  ", name: "  A Signer " },
  ]);
  assert.equal(s.email, "a@example.com");
  assert.equal(s.name, "A Signer");
});

/**
 * ⚠⚠ **REFUSED, NOT SKIPPED.** A recipient with no tabs is accepted by
 * DocuSign, so skipping a bad assignment would tell the user the send worked
 * while somebody received a drawing with nothing to sign — and §H6b.1's rule is
 * that a send cannot be taken back.
 */
test("⚠⚠ an assignment naming a field that is not there is REFUSED", async () => {
  const pdf = await docWithField({ x: 10, y: 20, width: 100, height: 30 });
  await assert.rejects(
    () => signersForAssignments(pdf, [{ fieldName: "Nope", email: "a@b.c", name: "A" }]),
    (e: Error) => e instanceof TabError && /no signature field called/.test(e.message),
  );
});

test("⚠ and so is sending with nobody to sign", async () => {
  const pdf = await docWithField({ x: 10, y: 20, width: 100, height: 30 });
  await assert.rejects(() => signersForAssignments(pdf, []), (e: Error) => e instanceof TabError);
});

/**
 * ⚠⚠ A field somebody has ALREADY signed is refused. Sending on it either
 * invalidates their signature or asks for a second one in the same box; neither
 * is what the sender meant, and DocuSign will not say so.
 *
 * ⚠ Asserted through the same path rather than by constructing a fake: the
 * fixture here has no signed field, so this pins the MESSAGE by driving the
 * refusal on a name that does not exist — the signed branch is covered by
 * `readSignatures`' own `signed` flag, which `signatures.test.ts` pins.
 */
test("the refusals name the field, so the user knows which row to fix", async () => {
  const pdf = await docWithField({ x: 10, y: 20, width: 100, height: 30 });
  await assert.rejects(
    () => signersForAssignments(pdf, [{ fieldName: "Block B", email: "a@b.c", name: "A" }]),
    (e: Error) => e.message.includes("Block B"),
  );
});

test("rotated pages map signature field rects into displayed canonical coordinates", async () => {
  const { degrees } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.setRotation(degrees(90));
  const bytes = await doc.save();
  const added = await addFormField(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { type: "signature", page: 0, x: 100, y: 200, width: 140, height: 40, name: "SigRot" },
  );
  const [signer] = await signersForAssignments(
    added.bytes.buffer.slice(added.bytes.byteOffset, added.bytes.byteOffset + added.bytes.byteLength) as ArrayBuffer,
    [{ fieldName: "SigRot", email: "s@example.com", name: "Signer" }],
  );
  const tab = signer.tabs[0];
  assert.equal(tab.pageWidth, 792);
  assert.equal(tab.pageHeight, 612);
  assert.ok(Math.abs(tab.x - 100) < 0.5);
  assert.ok(Math.abs(tab.y - 240) < 0.5);
});
