import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  describeImport,
  importPageLinks,
  mergeImported,
  type LinkPageInput,
  type RawLinkAnnot,
} from "./importLinks.ts";
import type { PdfBox, Quarter } from "../export/pageTransform.ts";
import { fixtureAbsent, BB_TEST, FHES, wrongFixture } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);
const NO_FHES = fixtureAbsent(FHES);

/**
 * Importing a PDF's existing `/Link` annotations.
 *
 * ⚠⚠ **The real-file half runs against `FHES_Bid_Set_Drawings.pdf`, and that is
 * the point.** This whole feature was missing because every Links test used
 * `BB_test.pdf`, which has ZERO `/Link` annotations — so every one of them
 * passed against a file with nothing to find. FHES has 515.
 */

const BB = BB_TEST;

const A4: PdfBox = { x0: 0, y0: 0, x1: 612, y1: 792 };
const geom = (box: PdfBox = A4, rotate: Quarter = 0) => ({ box, rotate });
let n = 0;
const ids = () => `L${n++}`;
const noDest = async () => null;

const page = (annotations: RawLinkAnnot[], over: Partial<LinkPageInput> = {}): LinkPageInput => ({
  page: 0,
  annotations,
  geometry: geom(),
  resolveDest: noDest,
  ...over,
});

// ── The shapes a real file actually contains ─────────────────────────────

test("a GoTo link becomes a jumpPage action on the resolved page", async () => {
  n = 0;
  const r = await importPageLinks(
    page([{ subtype: "Link", rect: [100, 200, 160, 220], dest: [{}, "XYZ"] }], {
      resolveDest: async () => 6,
    }),
    ids,
  );
  assert.equal(r.hyperlinks.length, 1);
  assert.deepEqual(r.hyperlinks[0].action, { kind: "jumpPage", page: 6 });
  assert.equal(r.hyperlinks[0].title, "Go to page 7", "the title is 1-based for display");
  assert.deepEqual(r.skipped, []);
});

test("⚠ a destination resolving to page 0 is kept — 0 is a page, not a falsy miss", async () => {
  n = 0;
  const r = await importPageLinks(
    page([{ subtype: "Link", rect: [0, 0, 10, 10], dest: ["ref"] }], { resolveDest: async () => 0 }),
    ids,
  );
  assert.equal(r.hyperlinks.length, 1, "page 0 must not be treated as 'unresolvable'");
  assert.deepEqual(r.hyperlinks[0].action, { kind: "jumpPage", page: 0 });
});

test("a URI link becomes a hyperlink action", async () => {
  n = 0;
  const r = await importPageLinks(
    page([{ subtype: "Link", rect: [10, 10, 90, 30], url: "https://example.com/a" }]),
    ids,
  );
  assert.deepEqual(r.hyperlinks[0].action, { kind: "hyperlink", url: "https://example.com/a" });
});

test("⚠ a link carrying BOTH a url and a dest follows the URL, as a viewer does", async () => {
  n = 0;
  const r = await importPageLinks(
    page([{ subtype: "Link", rect: [10, 10, 90, 30], url: "https://x.test", dest: ["r"] }], {
      resolveDest: async () => 3,
    }),
    ids,
  );
  assert.equal(r.hyperlinks[0].action.kind, "hyperlink");
});

test("non-Link annotations are ignored entirely, not skipped", async () => {
  n = 0;
  const r = await importPageLinks(page([{ subtype: "Square", rect: [0, 0, 10, 10] }]), ids);
  assert.deepEqual(r.hyperlinks, []);
  assert.deepEqual(r.skipped, [], "a Square is not a link that failed — it is not a link");
});

// ── The CropBox / rotation trap ──────────────────────────────────────────

test("⚠⚠ the rect goes through userToCanonical — a CROPPED page must not offset every link", async () => {
  // A page whose CropBox starts at (72, 36): user-space (172, 236) is
  // canonical (100, 200). Copying the numbers straight puts every link 72pt
  // right and 36pt up — correct on an origin page, wrong on a real one.
  n = 0;
  const cropped: PdfBox = { x0: 72, y0: 36, x1: 684, y1: 828 };
  const r = await importPageLinks(
    page([{ subtype: "Link", rect: [172, 236, 232, 256], dest: ["d"] }], {
      geometry: geom(cropped),
      resolveDest: async () => 1,
    }),
    ids,
  );
  const h = r.hyperlinks[0];
  assert.equal(h.x, 100, "x must be relative to the CropBox origin");
  assert.equal(h.y, 200, "y must be relative to the CropBox origin");
  assert.equal(h.width, 60);
  assert.equal(h.height, 20);
});

test("⚠ a ROTATED page yields a non-inverted rect — all four corners are mapped", async () => {
  n = 0;
  const r = await importPageLinks(
    page([{ subtype: "Link", rect: [100, 200, 160, 220], dest: ["d"] }], {
      geometry: geom(A4, 90),
      resolveDest: async () => 1,
    }),
    ids,
  );
  const h = r.hyperlinks[0];
  // Mapping only two corners gives minX > maxX, which hit-tests as nothing
  // anywhere and reads as "the link does not work" rather than as a bug.
  assert.ok(h.width > 0, `width must be positive, got ${h.width}`);
  assert.ok(h.height > 0, `height must be positive, got ${h.height}`);
});

// ── Refusals are COUNTED ─────────────────────────────────────────────────

test("⚠⚠ a link that points nowhere is COUNTED, never silently dropped", async () => {
  n = 0;
  const r = await importPageLinks(page([{ subtype: "Link", rect: [0, 0, 10, 10] }]), ids);
  assert.deepEqual(r.hyperlinks, []);
  assert.equal(r.skipped.length, 1);
  assert.match(r.skipped[0].reason, /no destination and no URL/);
});

test("a link running a non-navigation action names that action in the reason", async () => {
  n = 0;
  const r = await importPageLinks(
    page([{ subtype: "Link", rect: [0, 0, 10, 10], action: "JavaScript" }]),
    ids,
  );
  assert.match(r.skipped[0].reason, /JavaScript action/);
});

test("a zero-area or rect-less link is reported, not listed as an unclickable row", async () => {
  n = 0;
  const r = await importPageLinks(
    page([
      { subtype: "Link", rect: [50, 50, 50, 80], dest: ["d"] },
      { subtype: "Link", dest: ["d"] },
    ], { resolveDest: async () => 2 }),
    ids,
  );
  assert.deepEqual(r.hyperlinks, []);
  assert.equal(r.skipped.length, 2);
  assert.match(r.skipped.map((s) => s.reason).join("|"), /no area/);
  assert.match(r.skipped.map((s) => s.reason).join("|"), /no rectangle/);
});

test("⚠ describeImport states the TOTAL when anything was skipped", async () => {
  // "Imported 492 links" and "imported 492 of 515" are different statements,
  // and only the second lets a user notice something was left behind.
  assert.equal(describeImport({ hyperlinks: [], skipped: [] }), "This document has no hyperlinks.");
  assert.match(describeImport({ hyperlinks: [{} as never], skipped: [] }), /^Imported 1 hyperlink\.$/);
  const mixed = describeImport({
    hyperlinks: [{} as never, {} as never],
    skipped: [{ page: 0, reason: "the link points nowhere this app can follow" }],
  });
  assert.match(mixed, /Imported 2 of 3 hyperlinks/);
  assert.match(mixed, /1 could not be followed/);
});

test("mergeImported concatenates both halves in page order", () => {
  const merged = mergeImported([
    { hyperlinks: [{ id: "a" } as never], skipped: [{ page: 0, reason: "x" }] },
    { hyperlinks: [{ id: "b" } as never], skipped: [] },
  ]);
  assert.deepEqual(merged.hyperlinks.map((h) => h.id), ["a", "b"]);
  assert.equal(merged.skipped.length, 1);
});

// ── The real file — the whole reason this exists ─────────────────────────

test("⚠⚠ FHES: 515 real /Link annotations import, and the keynotes resolve to pages", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  n = 0;
  const bytes = new Uint8Array(readFileSync(FHES));
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const parts = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const pg = await doc.getPage(p);
    const annots = (await pg.getAnnotations({ intent: "display" })) as RawLinkAnnot[];
    if (!annots.some((a) => a.subtype === "Link")) {
      pg.cleanup?.();
      continue;
    }
    const view = pg.view as number[];
    parts.push(
      await importPageLinks(
        {
          page: p - 1,
          annotations: annots,
          geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
          resolveDest: async (dest) => {
            const d = typeof dest === "string" ? await doc.getDestination(dest) : (dest as unknown[]);
            if (!Array.isArray(d) || !d.length) return null;
            return doc.getPageIndex(d[0] as never);
          },
        },
        ids,
      ),
    );
    pg.cleanup?.();
  }
  const r = mergeImported(parts);

  const total = r.hyperlinks.length + r.skipped.length;
  assert.equal(total, 515, `expected the 515 /Link annotations measured on this file, saw ${total}`);
  // ⚠ Measured, and the split matters: 463 follow, 29 have a destination that
  // does NOT resolve to a page — broken cross-references in the bid set itself
  // — and 23 carry a URL this build cannot follow. An earlier probe reported
  // "492 GoTo" by counting `Array.isArray(dest)` without checking the reference
  // resolves; the probe was wrong, not the importer.
  assert.equal(r.hyperlinks.length, 463, `expected 463 followable links, got ${r.hyperlinks.length}`);
  assert.equal(r.skipped.length, 52, "every unfollowable link must be COUNTED, not dropped");
  const broken = r.skipped.filter((s) => /broken in the source PDF/.test(s.reason));
  assert.equal(broken.length, 29, "29 of this set's keynote links are dead IN THE FILE");

  // ⚠⚠ **This assertion previously said those other 23 "carry no target at
  // all", and it was WRONG — it enshrined a misreading of the file.** Measured
  // against the raw annotations: 515 links, 492 with a destination, 23 with a
  // URL, and **ZERO genuinely bare**. All 23 carry `MULTICORELINK:<sheet>`, the
  // authoring tool's own sheet cross-reference, which pdf.js reports as
  // `unsafeUrl` rather than `url` because the scheme is outside its allow-list.
  // The old message blamed the customer's drawings for a scheme we simply do
  // not parse.
  const scheme = r.skipped.filter((s) => /MULTICORELINK/.test(s.reason));
  assert.equal(scheme.length, 23, "the vendor scheme links are no longer identified by name");
  assert.equal(
    r.skipped.filter((s) => /no destination and no URL/.test(s.reason)).length,
    0,
    "this file has no target-less links at all — that message must not fire here",
  );

  // Every imported link is a page jump. ⚠ NOT because the set carries no URIs —
  // it carries 23 — but because this test drives the PAGE-level importer, which
  // has no `followSheetLink`. Twenty of those 23 ARE followable now; resolving
  // one needs the whole document (every sheet label, and every other target),
  // so it belongs to `importDocLinks` and is tested in `sheetLinks.test.ts`.
  assert.ok(r.hyperlinks.every((h) => h.action.kind === "jumpPage"));
  // …and every target is a real page of this document.
  for (const h of r.hyperlinks) {
    const t = h.action.page ?? -1;
    assert.ok(t >= 0 && t < doc.numPages, `link on page ${h.page + 1} targets page ${t + 1}, out of range`);
  }
  // ⚠ Keynote refs point AWAY from their own sheet — if every link resolved to
  // its own page the resolver would be returning the source index.
  const crossSheet = r.hyperlinks.filter((h) => h.action.page !== h.page);
  assert.ok(crossSheet.length > 100, `only ${crossSheet.length} cross-sheet links — the resolver looks wrong`);

  // Every rect has area and sits within its page.
  for (const h of r.hyperlinks) {
    assert.ok(h.width > 0 && h.height > 0, `zero-area link on page ${h.page + 1}`);
  }
  assert.match(describeImport(r), /Imported 463 of 515 hyperlinks/);
  // ⚠ The summary must name the file's own broken links distinctly — that is a
  // fact about the customer's drawings, not about us.
  assert.match(describeImport(r), /broken in the source PDF/);
  await doc.loadingTask.destroy();
});

test("⚠ BB_test.pdf has NO links — the fixture that hid this bug for the whole feature", { skip: NO_BB }, async () => {
  // Pinned so nobody "fixes" the Links tests by pointing them back at it.
  const bytes = new Uint8Array(readFileSync(BB));
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  let links = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    const pg = await doc.getPage(p);
    links += ((await pg.getAnnotations({ intent: "display" })) as RawLinkAnnot[]).filter(
      (a) => a.subtype === "Link",
    ).length;
    pg.cleanup?.();
  }
  assert.equal(links, 0, "BB_test gained links — this test's premise, and the FHES gate, need revisiting");
  await doc.loadingTask.destroy();
});

// ── The merge rule that makes re-import idempotent ───────────────────────

test("⚠⚠ re-importing REPLACES the fromPdf links — a reopen must not stack duplicates", async () => {
  const { mergeDocLinks } = await import("./importDocLinks.ts");
  const authored = { id: "mine", page: 0, x: 0, y: 0, width: 5, height: 5, action: { kind: "jumpPage" as const, page: 1 } };
  const imported1 = [{ ...authored, id: "pdf-1", fromPdf: true }];
  const imported2 = [{ ...authored, id: "pdf-2", fromPdf: true }];

  const first = mergeDocLinks({ places: [], hyperlinks: [authored] }, imported1);
  assert.deepEqual(first.hyperlinks.map((h) => h.id), ["mine", "pdf-1"]);

  // Open the same document again: the imported set is replaced, not appended.
  const second = mergeDocLinks(first, imported2);
  assert.deepEqual(second.hyperlinks.map((h) => h.id), ["mine", "pdf-2"]);
  assert.equal(second.hyperlinks.filter((h) => h.fromPdf).length, 1, "a reopen must not stack duplicates");
});

test("⚠ the merge NEVER discards a user's own hyperlinks", async () => {
  const { mergeDocLinks } = await import("./importDocLinks.ts");
  const mk = (id: string, fromPdf?: boolean) => ({
    id, page: 0, x: 0, y: 0, width: 5, height: 5,
    action: { kind: "jumpPage" as const, page: 1 }, ...(fromPdf ? { fromPdf: true } : {}),
  });
  const before = { places: [{ id: "p", name: "P", page: 0, x: 0, y: 0 }], hyperlinks: [mk("a"), mk("old", true), mk("b")] };
  const after = mergeDocLinks(before, [mk("new", true)]);
  assert.deepEqual(after.hyperlinks.map((h) => h.id), ["a", "b", "new"], "authored first, imported after");
  assert.deepEqual(after.places, before.places, "places are untouched");
});

test("⚠ importing into a document with NO prior links yields exactly the imported set", async () => {
  const { mergeDocLinks } = await import("./importDocLinks.ts");
  const imported = [{ id: "x", page: 0, x: 0, y: 0, width: 5, height: 5, action: { kind: "jumpPage" as const, page: 2 }, fromPdf: true }];
  const r = mergeDocLinks({ places: [], hyperlinks: [] }, imported);
  assert.deepEqual(r.hyperlinks, imported);
});

test("⚠ parseDocLinks preserves fromPdf — otherwise reload strips it and the NEXT open duplicates", async () => {
  // The `markupPatch` shape of bug, in the links payload: a field the model has
  // and the reader drops is gone with no error, and the damage shows up one
  // open later as a doubled list.
  const { parseDocLinks } = await import("./links.ts");
  const round = parseDocLinks({
    places: [],
    hyperlinks: [{ id: "x", page: 0, x: 0, y: 0, width: 5, height: 5, action: { kind: "jumpPage", page: 1 }, fromPdf: true }],
  });
  assert.equal(round?.hyperlinks[0].fromPdf, true, "fromPdf did not survive the save-payload reader");
});

/**
 * ⚠⚠ **A link we cannot FOLLOW is not a link with NO target.**
 *
 * Measured on `FHES_Bid_Set_Drawings.pdf` (86 sheets): **515 `/Link`
 * annotations — 492 with a destination, 23 with a URL, and ZERO genuinely
 * bare.** The 23 all carry `MULTICORELINK:<sheet-name>`, the authoring tool's
 * own sheet cross-reference, and pdf.js reports those as `unsafeUrl` rather than
 * `url` because the scheme is outside its allow-list.
 *
 * So the skip reason "the link carries no destination and no URL" was applied to
 * 23 links that DO carry one, and to none that don't — wrong in 100% of the
 * cases where it fired, and it reads as "your drawings are broken" when the
 * truth is "we don't parse this vendor scheme".
 *
 * ⚠ Skipped HERE, and no longer skipped everywhere: `engine/links/sheetLinks.ts`
 * follows them, and `importDocLinks` wires it in. It is a document-level job —
 * resolving `MULTICORELINK:703400-C-110-DEMO-DEMOLITION PLAN` needs every sheet
 * label AND every other target in the file — so the page-level importer still
 * reports them by name when no resolver is supplied, which is what these cases
 * check. The reason string mattering is the durable part: it named the scheme,
 * which is exactly what the person implementing it needed to know.
 */

test("⚠⚠ an unfollowable URL scheme is reported BY NAME, not as 'no target'", async () => {
  const out = await importPageLinks(
    page([{ subtype: "Link", rect: [10, 10, 100, 40], unsafeUrl: "MULTICORELINK:703400-C-110-DEMO" }]),
    ids,
  );
  assert.equal(out.hyperlinks.length, 0, "an unfollowable link must not become a row that does nothing");
  assert.equal(out.skipped.length, 1);
  assert.match(out.skipped[0].reason, /MULTICORELINK/, "the reason does not name the scheme");
  assert.doesNotMatch(
    out.skipped[0].reason,
    /carries no destination and no URL/,
    "still blaming the source file for a target it actually has",
  );
});

test("⚠ a link that really has NOTHING still says so — the old message must survive for its real case", async () => {
  const out = await importPageLinks(
    page([{ subtype: "Link", rect: [10, 10, 100, 40] }]),
    ids,
  );
  assert.equal(out.skipped.length, 1);
  assert.match(out.skipped[0].reason, /carries no destination and no URL/);
});

test("⚠ a BROKEN destination is still distinguished from an unfollowable scheme", async () => {
  // Three different failures, still reported as three — the property the
  // original comment protects. Collapsing them would hide that a real bid set
  // has 29 dead cross-references.
  const out = await importPageLinks(
    page([
      { subtype: "Link", rect: [10, 10, 100, 40], dest: "sheet-that-does-not-exist" },
      { subtype: "Link", rect: [10, 50, 100, 80], unsafeUrl: "MULTICORELINK:X" },
      { subtype: "Link", rect: [10, 90, 100, 120] },
    ]),
    ids,
  );
  const reasons = new Set(out.skipped.map((s) => s.reason));
  assert.equal(reasons.size, 3, `three distinct failures collapsed into ${reasons.size} message(s)`);
});

test("⚠ a SAFE http url still imports as a hyperlink — the fix must not swallow real URLs", async () => {
  const out = await importPageLinks(
    page([{ subtype: "Link", rect: [10, 10, 100, 40], url: "https://example.com/spec.pdf" }]),
    ids,
  );
  assert.equal(out.skipped.length, 0);
  assert.equal(out.hyperlinks.length, 1);
  assert.equal(out.hyperlinks[0].action.kind, "hyperlink");
});

/**
 * ⚠⚠ **What holds on ANY real drawing set**, written when a 32-page excerpt of
 * the bid set arrived and the measured test above correctly skipped. The counts
 * (515 / 463 / 29 / 23) are evidence about one document and cannot be recovered
 * from a general rule. The INVARIANT can: nothing is ever silently dropped, and
 * nothing ever navigates somewhere that does not exist.
 *
 * That invariant is the one with teeth. §"Imported 492 links" and "imported 492
 * of 515" are different statements — a link the importer neither follows nor
 * reports is a keynote that does nothing when clicked and nothing in the UI to
 * say why.
 */
test("⚠⚠ on ANY set: every /Link is imported or REPORTED — none silently dropped", { skip: NO_FHES }, async () => {
  n = 0;
  const bytes = new Uint8Array(readFileSync(FHES));
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const parts = [];
  let rawLinks = 0;
  for (let p = 1; p <= doc.numPages; p++) {
    const pg = await doc.getPage(p);
    const annots = (await pg.getAnnotations({ intent: "display" })) as RawLinkAnnot[];
    rawLinks += annots.filter((a) => a.subtype === "Link").length;
    if (annots.some((a) => a.subtype === "Link")) {
      const view = pg.view as number[];
      parts.push(
        await importPageLinks(
          {
            page: p - 1,
            annotations: annots,
            geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
            resolveDest: async (dest) => {
              const d = typeof dest === "string" ? await doc.getDestination(dest) : (dest as unknown[]);
              if (!Array.isArray(d) || !d.length) return null;
              return doc.getPageIndex(d[0] as never);
            },
          },
          ids,
        ),
      );
    }
    pg.cleanup?.();
  }
  const r = mergeImported(parts);
  assert.ok(rawLinks > 50, `only ${rawLinks} /Link annotations present — this check is nearly vacuous`);
  assert.equal(
    r.hyperlinks.length + r.skipped.length,
    rawLinks,
    `${rawLinks - r.hyperlinks.length - r.skipped.length} links vanished: neither followed nor reported`,
  );
  // Every reported one says WHY, in words, rather than being a bare count.
  for (const s of r.skipped) assert.ok(s.reason && s.reason.length > 10, `a skipped link gave no reason: ${s.reason}`);
  // ⚠ And nothing navigates off the end of the document — the failure worse
  // than a dead link, because it looks like it worked.
  //
  // ⚠⚠ COUNTED, not just looped. The first version of this filtered on
  // `kind !== "goToPage"`, a kind that does not exist — so it skipped every
  // link and passed while checking nothing. The name is `jumpPage`.
  let checked = 0;
  for (const h of r.hyperlinks) {
    if (h.action.kind !== "jumpPage") continue;
    checked++;
    const target = (h.action as { page: number }).page;
    assert.ok(
      Number.isInteger(target) && target >= 0 && target < doc.numPages,
      `a link jumps to page ${target} of a ${doc.numPages}-page document`,
    );
  }
  assert.ok(checked > 0, "no page-jump links were checked at all — this guard is vacuous");
  await doc.loadingTask.destroy();
});
