import test from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, rgb } from "pdf-lib";
import { pdfText } from "../pdfText.ts";
import { preflight } from "./rules.ts";
import { applyPreflightFixup, fixupForRule, inspectPageBoxes, setPageBoxes } from "./fixups.ts";

function toBuf(u8: Uint8Array): ArrayBuffer {
  const c = new Uint8Array(u8.byteLength);
  c.set(u8);
  return c.buffer;
}

test("applyPreflightFixup embeds sRGB output intent and clears transparency flags", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawRectangle({ x: 20, y: 20, width: 100, height: 100, color: rgb(0.8, 0.2, 0.1), opacity: 0.5 });
  const grp = doc.context.obj({ S: "Transparency", CS: "DeviceRGB" });
  page.node.set(PDFName.of("Group"), grp);
  page.node.set(PDFName.of("TrimBox"), PDFArray.withContext(doc.context));
  const trim = doc.context.lookup(page.node.get(PDFName.of("TrimBox"))) as PDFArray;
  trim.push(PDFNumber.of(9));
  trim.push(PDFNumber.of(9));
  trim.push(PDFNumber.of(603));
  trim.push(PDFNumber.of(783));

  const raw = toBuf(await doc.save());
  const before = await preflight(raw, "pdfx1a");
  assert.ok(before.findings.some((f) => f.rule === "output.intent"));
  assert.ok(before.findings.some((f) => f.rule === "page.transparency"));

  const fixed = await applyPreflightFixup(raw, "fix-all-safe", { standard: "pdfx1a" });
  assert.equal(fixed.changed, true);

  const after = await preflight(toBuf(fixed.bytes), "pdfx1a");
  assert.equal(after.findings.some((f) => f.rule === "output.intent"), false);
  assert.equal(after.findings.some((f) => f.rule === "page.transparency"), false);
  assert.equal(after.conformant, false, "honest-reporting invariant preserved");

  const boxes = await inspectPageBoxes(toBuf(fixed.bytes), 0);
  assert.equal(boxes.hasOutputIntent, true);
  assert.deepEqual(boxes.trimBox, [9, 9, 603, 783]);
  assert.ok(boxes.colorSpaces.includes("DeviceRGB"));
});

test("applyPreflightFixup strips catalog JavaScript cleanly", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const jsDict = PDFDict.withContext(doc.context);
  jsDict.set(PDFName.of("Names"), PDFArray.withContext(doc.context));
  const namesArr = jsDict.get(PDFName.of("Names")) as PDFArray;
  namesArr.push(pdfText("init"));
  const act = PDFDict.withContext(doc.context);
  act.set(PDFName.of("S"), PDFName.of("JavaScript"));
  act.set(PDFName.of("JS"), pdfText("app.alert('hi');"));
  namesArr.push(act);
  const namesDict = PDFDict.withContext(doc.context);
  namesDict.set(PDFName.of("JavaScript"), jsDict);
  doc.catalog.set(PDFName.of("Names"), namesDict);

  const raw = toBuf(await doc.save());
  const before = await preflight(raw, "pdfa1b");
  assert.ok(before.findings.some((f) => f.rule === "doc.javascript"));

  const fixed = await applyPreflightFixup(raw, "strip-javascript");
  assert.equal(fixed.changed, true);
  const after = await preflight(toBuf(fixed.bytes), "pdfa1b");
  assert.equal(after.findings.some((f) => f.rule === "doc.javascript"), false);
});

test("applyPreflightFixup writes PDF/UA metadata defaults without setting false pdfuaid", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const raw = toBuf(await doc.save());

  const fixed = await applyPreflightFixup(raw, "fix-all-safe", {
    standard: "pdfua1",
    title: "Site Plan A1",
    lang: "en-US",
  });
  assert.equal(fixed.changed, true);

  const after = await preflight(toBuf(fixed.bytes), "pdfua1");
  assert.equal(after.findings.some((f) => f.rule === "ua.lang"), false);
  assert.equal(after.findings.some((f) => f.rule === "ua.docTitle"), false);
  assert.equal(after.findings.some((f) => f.rule === "ua.displayDocTitle"), false);
  // xmpUaid must NOT be falsely stamped unless document is truly tagged
  assert.ok(after.findings.some((f) => f.rule === "ua.xmpUaid"));
  assert.equal(after.conformant, false);
});

test("fixupForRule maps font rules to Save as PDF/A dialog handoff", () => {
  const fontFix = fixupForRule("fonts.standard14");
  assert.equal(fontFix?.kind, "open-pdfa");
  const widgetFix = fixupForRule("ua.widgetTU");
  assert.equal(widgetFix?.kind, "open-a11y");
  assert.equal(fixupForRule("doc.encryption"), null);
});

test("setPageBoxes and inspectPageBoxes round-trip TrimBox, BleedBox, and ArtBox", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const raw = toBuf(await doc.save());

  const updated = await setPageBoxes(raw, 0, {
    bleedBox: [9, 9, 603, 783],
    trimBox: [18, 18, 594, 774],
    artBox: [36, 36, 576, 756],
  });
  const report = await inspectPageBoxes(toBuf(updated), 0);
  assert.deepEqual(report.bleedBox, [9, 9, 603, 783]);
  assert.deepEqual(report.trimBox, [18, 18, 594, 774]);
  assert.deepEqual(report.artBox, [36, 36, 576, 756]);
});
