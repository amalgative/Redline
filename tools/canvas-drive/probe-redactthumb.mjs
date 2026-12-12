/**
 * PROBE — §179 **the page thumbnail strip**, driven.
 *
 * ⚠⚠ **RULE 81: no UI ships without a probe in the same commit.** The sentence
 * this drives was added with the strip; `applyRedactions` removes a page's
 * `/Thumb` because a thumbnail is a raster of the WHOLE page and therefore a
 * picture of whatever a mark covered (the owner's ruling, 2026-09-11: strip, and
 * report). The panel line is what makes the report reach a person — their viewer
 * will show that page with no sidebar preview, and nothing else says why.
 *
 * ⚠ `probe-redactapply.mjs` drives Apply itself, on `sample.pdf`, and is not
 * duplicated here: the confirmation step, the queue and the Cancel control are
 * its checks. **This probe exists for the one thing that document cannot show**
 * — `/Thumb` is on 0 of 160 pages in `fixtures/`, so `fixtures/thumb.pdf` was
 * generated for it (`tools/make-thumb-fixture.mjs`).
 *
 * ## ⚠⚠⚠ WHY THERE IS A BYTE ORACLE IN HERE AND NOT JUST A PANEL READ
 *
 * The whole reason this fix nearly shipped on a false measurement: a `/Thumb`'s
 * payload has to be a **searchable byte string** or "gone afterwards" is true
 * before the run as well, and a vacuous pass is indistinguishable from a real
 * one. The fixture's thumbnail samples therefore spell `THUMBRASTER`, and this
 * probe **asserts they are in the document's live bytes BEFORE it redacts
 * anything**. Without that first check, every assertion below measures nothing.
 *
 * ⚠ Two oracles, deliberately: the marker says the thumbnail is gone from the
 * FILE, and pdf.js says the covered words are gone from the PAGE. Either alone
 * could pass over a run that did nothing of the kind — a panel that reports a
 * strip it did not do, or a strip that took the thumbnail and left the text.
 *
 *   node tools/canvas-drive/probe-redactthumb.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { THUMB_MARKER, BODY } from "../make-thumb-fixture.mjs";

/** The bytes the APP is holding for the active document, right now. */
const liveBytes = (page) =>
  page.evaluate(async () => {
    const { docRegistry } = await import("/src/engine/documents/registry.ts");
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const id = useDocumentsStore.getState().getActive()?.id;
    const rt = id ? docRegistry.get(id) : undefined;
    return rt ? Array.from(new Uint8Array(rt.pdfBytes)) : null;
  });

async function pageOneText(bytes) {
  const doc = await pdfjs.getDocument({ data: Uint8Array.from(bytes) }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  const out = tc.items.map((it) => it.str ?? "").join("");
  await doc.loadingTask.destroy();
  return out;
}

const d = await open({ sample: "thumb.pdf" });
const applyBtn = () => d.page.getByRole("button", { name: /^Apply Redactions/ }).first();

d.check(await d.openPanel("Redaction"), "the Redaction panel opened");

/* ── ⚠⚠⚠ THE VACUITY CHECKS, BEFORE ANYTHING IS REDACTED ─────────────────── */

const before = await liveBytes(d.page);
d.check(Array.isArray(before) && before.length > 0, `the app is holding bytes for the fixture (${before?.length ?? 0})`);
const beforeBuf = Buffer.from(before ?? []);
d.check(
  beforeBuf.includes(THUMB_MARKER),
  `⚠⚠⚠ THE ORACLE SEES THE THUMBNAIL FIRST — ${THUMB_MARKER} is in the live bytes`,
);
const textBefore = await pageOneText(before ?? []);
d.check(
  textBefore.includes(BODY.slice(0, 24)),
  `…and pdf.js sees the words that are about to be covered — ${JSON.stringify(textBefore.slice(0, 60))}`,
);

/* ── mark the body line and apply ─────────────────────────────────────────── */

d.check(await d.arm("Rectangle Redact", { group: /^Markup|^Annotate|^Tools/ }), "the redaction tool armed");
/* ⚠ Canonical is Y-UP from the page box, and this fixture has no /Rotate and no
   CropBox offset, so canonical == user space. The body line sits at y 680. */
await d.dragCanonical(46, 670, 430, 698);
await d.page.waitForTimeout(900);

const queued = await d.page.locator("span.pnl-count").first().innerText().catch(() => "");
d.check(queued.trim() === "1", `the panel queued the mark (count = ${queued.trim()})`);
d.check(!(await applyBtn().isDisabled()), "Apply is enabled with something marked");

/* ⚠ Every interaction guarded on presence — a missing control must be REPORTED
   rather than throw and take the whole run's checks down with it (rule 81's own
   recorded lesson, and `probe-redactapply.mjs` paid for it). */
if (!(await applyBtn().isDisabled())) await applyBtn().click();
await d.page.waitForTimeout(400);
const purge = d.page.getByRole("button", { name: /^Purge now$/ }).first();
const hasPurge = (await purge.count()) > 0;
d.check(hasPurge, "the confirmation offers Purge now");
if (hasPurge) await purge.click();
/* ⚠ `replaceDocumentBytes` reloads the renderer off the new bytes; reading too
   early sees the pre-apply state and reports a working feature as broken. */
await d.page.waitForTimeout(6000);

/* ── the report, on screen ────────────────────────────────────────────────── */

/*
 * ⚠⚠ **SCOPED TO THE REPORT PARAGRAPH, NOT `d.text()` — and that is deliberate.**
 * `probeAssertionShape.test.ts` flagged the page-wide form of this check the
 * moment it was written, and its sibling in `probe-redactapply.mjs` sits in the
 * register as *"NOT MUTATION-PROVED"*. A narrower subject is better than an
 * entry: the whole page is full of chrome and the residue of earlier steps, and
 * this paragraph is the only thing that can carry the claim.
 * ⚠ SIZE FIRST, then content — an `innerText().catch(() => "")` over a missing
 * paragraph yields `""`, and a check whose subject can be empty is the vacuity
 * `CLAUDE.md` names.
 */
const reportP = d.page.locator("p.pnl-note").filter({ hasText: /Redacted/i }).first();
const hasReport = (await reportP.count()) > 0;
d.check(hasReport, "the panel has a report paragraph");
const reportText = hasReport ? await reportP.innerText().catch(() => "") : "";
d.check(/Redacted \d+ page/i.test(reportText), `…and it reports what it did — ${JSON.stringify(reportText)}`);

const warn = d.page.locator("p.pnl-note--warn").filter({ hasText: /thumbnail/i }).first();
const hasWarn = (await warn.count()) > 0;
d.check(hasWarn, "⚠⚠ THE SENTENCE THIS PROBE EXISTS FOR — the panel says a thumbnail was removed");

if (hasWarn) {
  const t = await warn.innerText().catch(() => "");
  /* ⚠ The CONSEQUENCE first: a sentence read halfway must still say why the
     preview is gone, not merely that something happened. */
  d.check(/picture of the whole page/i.test(t), `…and says WHY it had to go — ${JSON.stringify(t)}`);
  d.check(/regenerate/i.test(t), "…and that viewers regenerate it, so the loss is not permanent");

  /* ⚠⚠ Visible, sized and coloured — `ui/classNames.test.ts` proves a class
     RESOLVES; only this can say the paragraph is actually on screen. */
  const style = await warn.evaluate((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { display: cs.display, visibility: cs.visibility, color: cs.color, w: r.width, h: r.height };
  });
  d.check(style.display !== "none" && style.visibility !== "hidden", "the sentence is not hidden by CSS");
  d.check(style.w > 40 && style.h > 8, `the sentence has real size (${Math.round(style.w)}×${Math.round(style.h)})`);
  d.check(/rgb/.test(style.color), `the sentence has a resolved colour (${style.color})`);

  /* ⚠⚠⚠ AND IT IS READABLE, NOT JUST PRESENT. `innerText` is blind to
     `text-overflow`, so a paragraph can be in the DOM in full and on screen in
     part — see `drive.mjs`'s banner note. This asks the layout instead. */
  const fits = await warn.evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
  d.check(fits, "…and is not clipped horizontally");
}

/* ── ⚠⚠⚠ THE ORACLES, WHICH ARE WHAT MAKE THE SENTENCE MEAN ANYTHING ─────── */

const after = await liveBytes(d.page);
const afterBuf = Buffer.from(after ?? []);
d.check((after?.length ?? 0) > 0, "the app is holding bytes after the apply");

/* ⚠ The TEXT oracle is the control: it proves this run redacted at all. Without
   it, a thumbnail stripped by a pass that removed nothing else would pass. */
const textAfter = await pageOneText(after ?? []);
d.check(
  !textAfter.includes(BODY.slice(0, 24)),
  `THE CONTROL — the covered words are gone from the page (${JSON.stringify(textAfter.slice(0, 60))})`,
);

/* ⚠⚠ …and a control for the control: "the words are gone" is also true of a
   blank page or a truncated file. The fixture's SECOND line sits at y 656,
   below the mark, and must survive. My first draft asserted a length threshold,
   which is a control that reports a defect on a page legitimately left short. */
d.check(
  textAfter.includes("A second line"),
  `…and the text OUTSIDE the mark survived — not a blank page (${JSON.stringify(textAfter.slice(0, 80))})`,
);

d.check(
  !afterBuf.includes(THUMB_MARKER),
  `⚠⚠⚠ the thumbnail's raster is GONE from the saved bytes (${THUMB_MARKER})`,
);

process.exit(await d.report("§179 the page thumbnail strip — the sentence, the byte oracle and the text control"));
