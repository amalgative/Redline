import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { removeCoveredAnnots, type AnnotDescriptor, type AnnotRemovalResult } from "./removeAnnots.ts";
import { tokenize, operations } from "./contentTokens.ts";
import type { Rect } from "./removeText.ts";
import { fixtureAbsent, fixturePath } from "../testing/fixtures.ts";

/**
 * §179 step 5c against REAL documents.
 *
 * ⚠ `removeAnnots.test.ts` asks whether the decision is right on inputs chosen to
 * separate the rules. **This asks a different question: are real annotated PDFs
 * actually shaped the way that module assumes?** A pure module can be perfectly
 * correct about a structure no producer emits.
 *
 * ⚠⚠ **And it carries the control that makes the reply result mean anything.**
 * "The replies were removed" is satisfied completely by a rule that removes
 * every annotation on the page, so every case below also asserts what must
 * SURVIVE — the same reason `removeText.fixture.test.ts` asserts what must still
 * extract after a redaction.
 */

const FIXTURE = "BB_dashes.pdf";
/* ⚠ Skipped, never failed, when the fixture is absent — CI has none. Before 2026-09-14
   these tests FAILED with ENOENT there, the exact defect `testing/fixtures.ts` exists to prevent. */
const NO_FIX = fixtureAbsent(fixturePath(FIXTURE));

/**
 * Build the descriptors for one page from a real document.
 *
 * ⚠⚠ **This is the bridge §179 step 5b will need, and it lives in the test on
 * purpose** — the same place `removeText`'s and `removePaths`'s pdf-lib work
 * lives. `removeAnnots.ts` stays pure so its decisions can be tested without a
 * document; nothing is wired, so nothing yet needs this in `src/`.
 */
async function describePage(path: string, pageIndex: number) {
  const doc = await PDFDocument.load(readFileSync(path), { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const R = (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const an = R(doc.getPage(pageIndex).node.get(PDFName.of("Annots")));
  assert.ok(an instanceof PDFArray, `${path} page ${pageIndex} has no /Annots — the fixture has changed`);
  const arr = (an as PDFArray).asArray();

  /* Identity is the index in /Annots; /IRT and /Popup are refs, so map them back. */
  const indexOf = new Map<string, number>();
  arr.forEach((r, i) => { if (r instanceof PDFRef) indexOf.set(r.toString(), i); });

  const descriptors: AnnotDescriptor[] = [];
  const words = new Map<number, string>();

  arr.forEach((aRef, i) => {
    const a = R(aRef);
    if (!(a instanceof PDFDict)) return;
    const rectA = R(a.get(PDFName.of("Rect")));
    let rect: Rect | null = null;
    if (rectA instanceof PDFArray && rectA.size() === 4) {
      const n = rectA.asArray().map((v) => Number(String(R(v))));
      rect = { x0: Math.min(n[0]!, n[2]!), y0: Math.min(n[1]!, n[3]!), x1: Math.max(n[0]!, n[2]!), y1: Math.max(n[1]!, n[3]!) };
    }

    const c = R(a.get(PDFName.of("Contents")));
    const contents = (c instanceof PDFString || c instanceof PDFHexString) ? c.asString().trim() : "";
    if (contents) words.set(i, contents);
    const hasRC = a.get(PDFName.of("RC")) != null;

    /* Does the appearance stream SHOW text? The third place the words live. */
    let apShowsText = false;
    const ap = R(a.get(PDFName.of("AP")));
    if (ap instanceof PDFDict) {
      const n = R(ap.get(PDFName.of("N")));
      if (n instanceof PDFRawStream) {
        try {
          for (const op of operations(tokenize(decodePDFRawStream(n).decode()))) {
            if (op.op === "Tj" || op.op === "TJ" || op.op === "'" || op.op === '"') { apShowsText = true; break; }
          }
        } catch { /* an unreadable appearance is not what this measures */ }
      }
    }

    const irtRaw = a.get(PDFName.of("IRT"));
    const irt = irtRaw instanceof PDFRef ? indexOf.get(irtRaw.toString()) : undefined;
    const popRaw = a.get(PDFName.of("Popup"));
    const pop = popRaw instanceof PDFRef ? indexOf.get(popRaw.toString()) : undefined;

    descriptors.push({
      id: i,
      subtype: String(R(a.get(PDFName.of("Subtype"))) ?? "?"),
      rect,
      carriesText: contents.length > 0 || hasRC || apShowsText,
      ...(irt !== undefined ? { inReplyTo: irt } : {}),
      ...(irtRaw != null && irt === undefined ? { replyTargetUnresolved: true } : {}),
      ...(pop !== undefined ? { popup: pop } : {}),
    });
  });

  return { descriptors, words };
}

const okOf = (r: AnnotRemovalResult) => {
  assert.equal(r.ok, true, `refused: ${(r as { reason?: string }).reason}`);
  return r as Extract<AnnotRemovalResult, { ok: true }>;
};
const meets = (r: Rect, m: Rect) => !(r.x0 > m.x1 || m.x0 > r.x1 || r.y0 > m.y1 || m.y0 > r.y1);

/* ── the leak this step exists for ───────────────────────────────────────── */

test("⚠⚠ a mark over a real FreeText comment removes it — the leak §179's plan had missed", { skip: NO_FIX }, async () => {
  const { descriptors, words } = await describePage(fixturePath(FIXTURE), 0);

  /* Annotation 25 is a FreeText carrying "A101" at [456,575,509,626]. */
  const target = descriptors.find((d) => d.id === 25);
  assert.ok(target, "the fixture has changed — annotation 25 is gone");
  assert.equal(words.get(25), "A101", "the fixture has changed — annotation 25 no longer carries these words");

  const mark: Rect = { x0: 470, y0: 590, x1: 490, y1: 610 };
  const r = okOf(removeCoveredAnnots(descriptors, [mark]));
  assert.ok(r.removedIds.includes(25), "the marked comment must go");
  assert.ok(r.textRemoved > 0, "and it must be counted as text removed");
});

test("⚠⚠⚠ THE REPLIES GO TOO — and they are DISJOINT from the mark, which is what makes this a result", { skip: NO_FIX }, async () => {
  /*
   * ⚠⚠ **The measurement this whole rule exists for.** Across the 11 annotated
   * fixtures, 120 annotations carry `/IRT`, 39 of those carry their own words,
   * and **24 sit at a `/Rect` disjoint from their parent's — 20 of them carrying
   * words.** So a mark over a comment leaves that conversation's text elsewhere
   * on the page unless the thread is followed, and no intersection test can ever
   * reach it.
   *
   * ⚠ The assertion that each reply does NOT meet the mark is the load-bearing
   * one. Without it, "the replies were removed" is equally well explained by
   * geometry, and the test would pass against a build that follows no chain at
   * all — a control that cannot tell the two apart proves neither.
   */
  const { descriptors, words } = await describePage(fixturePath(FIXTURE), 0);
  const mark: Rect = { x0: 470, y0: 590, x1: 490, y1: 610 };

  /* 23 "4", 26 "1" and 27 "2" all reply to 25 and all sit outside the mark. */
  const chained = [23, 26, 27];
  for (const id of chained) {
    const d = descriptors.find((x) => x.id === id);
    assert.ok(d, `the fixture has changed — annotation ${id} is gone`);
    assert.equal(d.inReplyTo, 25, `annotation ${id} must still reply to 25`);
    assert.ok((words.get(id) ?? "").length > 0, `annotation ${id} must still carry its own words`);
    assert.equal(
      meets(d.rect as Rect, mark),
      false,
      `⚠ annotation ${id} must NOT meet the mark, or this test cannot distinguish chain-following from intersection`,
    );
  }

  const r = okOf(removeCoveredAnnots(descriptors, [mark]));
  for (const id of chained) {
    assert.ok(r.removedIds.includes(id), `reply ${id} ("${words.get(id)}") is disjoint from the mark and must still be removed`);
  }
  assert.ok(r.repliesFollowed >= 3, `expected at least three replies followed, got ${r.repliesFollowed}`);
});

test("⚠⚠ THE CONTROL: annotations elsewhere on the sheet SURVIVE", { skip: NO_FIX }, async () => {
  /*
   * ⚠ "The comment is gone" is satisfied completely by removing every
   * annotation on the page. This is the assertion that separates a redaction
   * from a purge, and it is the same shape as the "what must still extract"
   * half of `removeText.fixture.test.ts`.
   */
  const { descriptors, words } = await describePage(fixturePath(FIXTURE), 0);
  const mark: Rect = { x0: 470, y0: 590, x1: 490, y1: 610 };
  const r = okOf(removeCoveredAnnots(descriptors, [mark]));

  /* 30 is "test revision comment" at [35,582,172,667] — the far side of the sheet. */
  assert.equal(words.get(30), "test revision comment", "the fixture has changed");
  assert.ok(!r.removedIds.includes(30), "an unmarked comment on the other side of the page must survive");

  /* And 2, 3, 9 are unrelated FreeTexts that must also stay. */
  for (const id of [2, 3, 9]) {
    assert.ok(!r.removedIds.includes(id), `annotation ${id} is unmarked and unrelated — it must survive`);
  }
  assert.ok(r.removedIds.length < descriptors.length / 2, `a mark removed ${r.removedIds.length} of ${descriptors.length} annotations — that is a purge, not a redaction`);
});

test("no mark on the page removes nothing at all", { skip: NO_FIX }, async () => {
  const { descriptors } = await describePage(fixturePath(FIXTURE), 0);
  const r = okOf(removeCoveredAnnots(descriptors, [{ x0: -100, y0: -100, x1: -50, y1: -50 }]));
  assert.deepEqual(r.removedIds, []);
  assert.equal(r.repliesFollowed, 0);
});

/* ── the popup link, on the page that has one ────────────────────────────── */

test("⚠ a real /Text note under a mark takes its /Popup with it", { skip: NO_FIX }, async () => {
  /*
   * ⚠ Measured across the fixtures: 8 popups, none carrying `/Contents` of its
   * own, all 8 at a `/Rect` disjoint from their parent's. Page 2's annotation 9
   * is a /Text note reading "note" whose /Popup is annotation 10.
   */
  const { descriptors, words } = await describePage(fixturePath(FIXTURE), 2);
  const note = descriptors.find((d) => d.id === 9);
  assert.ok(note, "the fixture has changed — page 2 annotation 9 is gone");
  assert.equal(words.get(9), "note", "the fixture has changed");
  assert.equal(note.popup, 10, "annotation 9 must still name annotation 10 as its popup");

  const rect = note.rect as Rect;
  const mark: Rect = { x0: rect.x0 + 1, y0: rect.y0 + 1, x1: rect.x1 - 1, y1: rect.y1 - 1 };
  const r = okOf(removeCoveredAnnots(descriptors, [mark]));
  assert.ok(r.removedIds.includes(9), "the marked note must go");
  assert.ok(r.removedIds.includes(10), "and its popup must go with it");
  assert.equal(r.popupsFollowed, 1);
  assert.deepEqual(r.danglingReferences, [], "nothing kept may still name a removed annotation");
});

/* ── what the shape of real documents actually is ────────────────────────── */

test("⚠ every annotation in the fixture has a usable /Rect — the refusal is reachable but unexercised", { skip: NO_FIX }, async () => {
  /*
   * ⚠⚠ Recorded rather than assumed. The missing-/Rect refusal is proved by a
   * constructed input in the unit tests; this says out loud that no real
   * document here can reach it, so a green run is not evidence that path works
   * against anything a producer emits.
   */
  let checked = 0;
  for (const page of [0, 1, 2, 3]) {
    const { descriptors } = await describePage(fixturePath(FIXTURE), page);
    for (const d of descriptors) {
      assert.notEqual(d.rect, null, `page ${page} annotation ${d.id} has no /Rect — the refusal is now exercised, say so in docs/REDACTION_APPLY.md`);
      checked++;
    }
  }
  /* ⚠ A floor, so a fixture that stopped resolving cannot pass this vacuously. */
  assert.ok(checked >= 60, `expected many annotations across four pages, checked ${checked}`);
});

test("⚠⚠ a mark over EVERY annotation on the page still leaves the page's own content alone", { skip: NO_FIX }, async () => {
  /*
   * ⚠ This module decides about `/Annots` and nothing else. A whole-page mark
   * removes every annotation — which is correct — and the point of asserting it
   * is the count: `textRemoved` must equal the number of text-bearing
   * annotations, or the reporting a caller would show the user is wrong.
   */
  const { descriptors } = await describePage(fixturePath(FIXTURE), 0);
  const r = okOf(removeCoveredAnnots(descriptors, [{ x0: 0, y0: 0, x1: 612, y1: 792 }]));
  assert.equal(r.removedIds.length, descriptors.length, "every annotation is under the mark");
  assert.equal(r.repliesFollowed, 0, "they were all covered directly — nothing needed following");
  assert.equal(
    r.textRemoved,
    descriptors.filter((d) => d.carriesText).length,
    "the text count must match the annotations that actually carry words",
  );
});
