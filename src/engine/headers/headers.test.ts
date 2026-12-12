import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_HEADER_FOOTER, appliesToPage, isEmptyHeaderFooter, resolveSlot,
  slotPosition, slotsForPage, type HeaderCtx, type HeaderFooterConfig,
} from "./headers.ts";

/**
 * Headers & Footers (§267-271, §736-740).
 *
 * ⚠ The spec is thin — Add and Edit, and a batch that can remove. The six slots,
 * the token set and the page range are judgement calls, recorded as such in the
 * module. What IS pinned here is the behaviour that would be quietly wrong:
 * token ordering, the CropBox-relative placement, and the empty-slot rule.
 */

const ctx = (over: Partial<HeaderCtx> = {}): HeaderCtx => ({
  page: 0, pageCount: 10, sheet: "A-101", file: "Bid Set.pdf",
  date: "2026-07-26", time: "14:05", user: "Lee Ross", title: "Architect",
  ...over,
});

const cfg = (over: Partial<HeaderFooterConfig> = {}): HeaderFooterConfig => ({
  ...DEFAULT_HEADER_FOOTER, ...over,
});

test("the page token is 1-based, because that is what a reader sees", () => {
  assert.equal(resolveSlot("Page {page} of {pages}", ctx()), "Page 1 of 10");
  assert.equal(resolveSlot("Page {page} of {pages}", ctx({ page: 4 })), "Page 5 of 10");
});

test("⚠ {datetime} resolves before {date}, or it comes out mangled", () => {
  // Replacing {date} first leaves a stray "time" behind — the shorter token
  // matches inside the longer one.
  assert.equal(resolveSlot("{datetime}", ctx()), "2026-07-26 14:05");
  assert.equal(resolveSlot("{date} / {time}", ctx()), "2026-07-26 / 14:05");
});

test("⚠ {filestem} resolves before {file}, for the same reason", () => {
  assert.equal(resolveSlot("{filestem}", ctx()), "Bid Set");
  assert.equal(resolveSlot("{file}", ctx()), "Bid Set.pdf");
  assert.equal(resolveSlot("{filestem} — {file}", ctx()), "Bid Set — Bid Set.pdf");
});

test("the sheet, user, title and initials tokens resolve", () => {
  assert.equal(resolveSlot("{sheet}", ctx()), "A-101");
  assert.equal(resolveSlot("{user} ({initials}), {title}", ctx()), "Lee Ross (LR), Architect");
});

test("an unknown token is left alone rather than blanked", () => {
  // Blanking it would silently swallow a typo; leaving it visible is how the
  // user finds out they wrote {sheetno} instead of {sheet}.
  assert.equal(resolveSlot("{sheetno}", ctx()), "{sheetno}");
});

test("slotsForPage returns only the slots that resolve to something", () => {
  const c = cfg({
    header: { left: "{file}", center: "", right: "{date}" },
    footer: { left: "", center: "Page {page} of {pages}", right: "   " },
  });
  assert.deepEqual(slotsForPage(c, ctx()).map((s) => `${s.band}.${s.slot}=${s.text}`), [
    "header.left=Bid Set.pdf",
    "header.right=2026-07-26",
    "footer.center=Page 1 of 10",
  ]);
});

test("a slot whose tokens resolve to nothing leaves the page clean", () => {
  // `{sheet}` on a document with no labels must not draw an empty box's worth
  // of nothing.
  const c = cfg({ header: { left: "{sheet}", center: "", right: "" } });
  assert.deepEqual(slotsForPage(c, ctx({ sheet: "" })), []);
});

test("a page range limits which pages get one; undefined means all", () => {
  const c = cfg({ header: { left: "x", center: "", right: "" }, pages: [0, 2] });
  assert.equal(appliesToPage(c, 0), true);
  assert.equal(appliesToPage(c, 1), false);
  assert.equal(appliesToPage(c, 2), true);
  assert.deepEqual(slotsForPage(c, ctx({ page: 1 })), []);
  assert.equal(appliesToPage(cfg(), 7), true, "no range = every page");
});

test("isEmptyHeaderFooter is true for six blank slots and false once one is set", () => {
  assert.equal(isEmptyHeaderFooter(DEFAULT_HEADER_FOOTER), true);
  assert.equal(isEmptyHeaderFooter(null), true);
  assert.equal(isEmptyHeaderFooter(cfg({ footer: { left: "", center: "x", right: "" } })), false);
  assert.equal(isEmptyHeaderFooter(cfg({ header: { left: "   ", center: "", right: "" } })), true);
});

/* ── placement ───────────────────────────────────────────────────────────── */

const BOX = { x: 0, y: 0, width: 612, height: 792 };

test("left, centre and right align against the page box", () => {
  const c = cfg({ margin: 20 });
  const at = (slot: "left" | "center" | "right") =>
    slotPosition(c, { band: "header", slot }, BOX, 100);
  assert.equal(at("left").x, 20);
  assert.equal(at("right").x, 612 - 20 - 100);
  assert.equal(at("center").x, (612 - 100) / 2);
});

test("the header sits below the top edge and the footer above the bottom", () => {
  const c = cfg({ margin: 20, fontSize: 9 });
  assert.equal(slotPosition(c, { band: "footer", slot: "left" }, BOX, 0).y, 20);
  // Less the font size, so the glyphs fall inside the margin rather than
  // straddling it.
  assert.equal(slotPosition(c, { band: "header", slot: "left" }, BOX, 0).y, 792 - 20 - 9);
});

test("⚠ placement is measured from the CROPBOX, not the media edge", () => {
  // A consultant's drawing is routinely cropped; measuring from the media edge
  // puts the header off the visible sheet.
  const cropped = { x: 40, y: 60, width: 500, height: 650 };
  const c = cfg({ margin: 10, fontSize: 9 });
  assert.equal(slotPosition(c, { band: "header", slot: "left" }, cropped, 0).x, 50);
  assert.equal(slotPosition(c, { band: "header", slot: "left" }, cropped, 0).y, 60 + 650 - 10 - 9);
  assert.equal(slotPosition(c, { band: "footer", slot: "right" }, cropped, 80).x, 40 + 500 - 10 - 80);
});

/* ── the export draw ─────────────────────────────────────────────────────── */

test("⚠ a header draws on EVERY page, not only pages carrying markups", async () => {
  // Drawing it inside the markup loop would put a header only where someone
  // happened to annotate — which is most of the way to looking correct on the
  // one page you check.
  const { PDFDocument } = await import("pdf-lib");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { exportAnnotatedPdf } = await import("../export/exportPdf.ts");
  const { EMPTY_DOC_FLAGS } = await import("../flags/flags.ts");

  const src = await PDFDocument.create();
  for (let i = 0; i < 3; i++) src.addPage([612, 792]);
  const saved = await src.save();
  const ab = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;

  const c = cfg({ footer: { left: "", center: "Page {page} of {pages}", right: "" } });
  const out = await exportAnnotatedPdf(
    ab,
    [],
    {
      flags: EMPTY_DOC_FLAGS,
      markupOutput: "annotations",
      headerFooter: c,
      headerCtx: (page) => ctx({ page, pageCount: 3 }),
    },
  );

  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const texts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    texts.push(tc.items.map((it) => ("str" in it ? it.str : "")).join("").trim());
  }
  await doc.loadingTask.destroy();
  assert.deepEqual(texts, ["Page 1 of 3", "Page 2 of 3", "Page 3 of 3"]);
});

test("an empty config draws nothing at all", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { exportAnnotatedPdf } = await import("../export/exportPdf.ts");
  const { EMPTY_DOC_FLAGS } = await import("../flags/flags.ts");
  const src = await PDFDocument.create();
  src.addPage([612, 792]);
  const saved = await src.save();
  const ab = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;
  const out = await exportAnnotatedPdf(
    ab,
    [],
    {
      flags: EMPTY_DOC_FLAGS,
      markupOutput: "annotations",
      headerFooter: DEFAULT_HEADER_FOOTER,
      headerCtx: (page) => ctx({ page }),
    },
  );
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  await doc.loadingTask.destroy();
  assert.equal(tc.items.map((it) => ("str" in it ? it.str : "")).join("").trim(), "");
});
