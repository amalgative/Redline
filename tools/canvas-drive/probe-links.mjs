/**
 * PROBE — how a PDF's own links look and behave.
 *
 * ## ⚠⚠ THE TWO THINGS REPORTED (the owner, macOS, 2026-09-08)
 *
 * 1. **A box around every link.** `drawHyperlinks` outlined every hyperlink on
 *    every visible sheet, always. On a document whose links are ordinary body
 *    text that is a box around every blue phrase — and the file asks for none:
 *    the reported links carry `/Border [0 0 0]`.
 * 2. **"6× Link … can't be selected or edited yet."** The import banner named
 *    `/Link` among the things it could not make editable, while
 *    `importDocumentLinks` had already put all six in the Links panel.
 *
 * ⚠ `fixtures/links.pdf` is GENERATED (`tools/make-links-fixture.mjs`) and
 * carries only those two properties. The report arrived as a personal
 * transcript; a personal document does not belong in a repository.
 *
 * ⚠ The CLICK cannot be driven here. It ends in `redlineHost.openExternal`,
 * which invokes a Tauri command on the desktop — the browser build falls back
 * to `window.open`, so driving it would prove the fallback and not the fix.
 * `runFlagAction.test.ts` pins that the injected opener is used and that
 * `window.open` is not.
 */
import { open, PAGE } from "./drive.mjs";

const d = await open({ sample: "links.pdf" });
const page = d.page;
await page.waitForTimeout(1500);

// ── the links were imported at all ─────────────────────────────────────────
const links = await page.evaluate(async () => {
  const ls = await import("/src/state/linksStore.ts");
  const dm = await import("/src/state/documentsStore.ts");
  const id = dm.useDocumentsStore.getState().activeDocId;
  const doc = ls.useLinksStore.getState().ofDoc(id);
  return (doc?.hyperlinks ?? []).map((h) => ({ id: h.id, kind: h.action?.kind, url: h.action?.url }));
});
d.check(links.length === 2, `the document's own /Link annotations were imported (${links.length})`);
d.check(
  links.every((l) => l.kind === "hyperlink" && /^https:\/\/example\.invalid\//.test(l.url ?? "")),
  `…as hyperlink actions carrying their URLs (${JSON.stringify(links.map((l) => l.url))})`,
);

// ── ⚠⚠ the banner must NOT call them un-editable ───────────────────────────
const banner = await page.evaluate(() => {
  const el = [...document.querySelectorAll("*")].find((e) =>
    /can't be selected or edited yet/.test(e.textContent || ""),
  );
  return el ? el.textContent.trim().slice(0, 160) : null;
});
d.check(
  banner === null,
  `⚠⚠ NO "can't be selected or edited" banner — the links ARE editable, in the Links panel ` +
    `(saw: ${JSON.stringify(banner)})`,
);

// ── ⚠⚠⚠ no outline until the cursor is over a link ─────────────────────────
/**
 * ⚠ The oracle is the CANVAS, not the store: the defect was a drawing, and a
 * store check would pass with the box still painted. Sampled inside a link's
 * rectangle and compared against the same pixels with the pointer parked away
 * from it — the dashed outline and its wash both change those pixels.
 */
const sampleAt = async (cx, cy) => {
  await page.mouse.move(cx, cy);
  await page.waitForTimeout(500);
  return page.evaluate(() => {
    /**
     * ⚠⚠ **THE OVERLAY CANVAS, not the first one on the page.** The sheet raster
     * and the markup/annotation overlay are separate canvases;
     * `document.querySelector("canvas")` returns whichever is first in the DOM,
     * and `drawHyperlinks` paints the overlay. Sampling the raster reports "no
     * change" for a drawing that is plainly there — which is what the first two
     * versions of this check did.
     * ▶ Every canvas is summed, so this cannot depend on their order.
     */
    let n = 0;
    for (const c of document.querySelectorAll("canvas")) {
      const g = c.getContext("2d");
      if (!g || !c.width || !c.height) continue;
      const d = g.getImageData(0, 0, c.width, c.height).data;
    /**
     * ⚠⚠ **THE OUTLINE'S OWN COLOUR, not "blue".** The first version counted
     * strongly-blue pixels and read 1451 both hovered and not — because the
     * fixture draws its LINK TEXT blue, as a real document does, so the text
     * swamped the thin dashed rectangle entirely. A coarse oracle reported "no
     * change" about a change that was there.
     * ▶ `drawHyperlinks` strokes `#00a2ff` = rgb(0,162,255) and washes
     * rgba(0,162,255,·). The text is rgb(13,77,217): same blue, **very
     * different green**. Keying on G separates them.
     */
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 0 && d[i] < 90 && d[i + 1] > 120 && d[i + 2] > 200) n++;
      }
    }
    return n;
  });
};

/** Does the APP think the cursor is over a link? Its own cursor says so. */
const overLink = () =>
  page.evaluate(() => {
    const c = document.querySelector("canvas");
    return c ? getComputedStyle(c).cursor : "(no canvas)";
  });

const box = await page.evaluate(async () => {
  const ls = await import("/src/state/linksStore.ts");
  const dm = await import("/src/state/documentsStore.ts");
  const id = dm.useDocumentsStore.getState().activeDocId;
  const h = ls.useLinksStore.getState().ofDoc(id).hyperlinks[0];
  return h ? { x: h.x, y: h.y, w: h.width, h: h.height } : null;
});
d.check(!!box, "the first link has a rectangle to aim at");

// ⚠ `toClient` is the harness's own canonical→screen mapping — the same one
// `clickCanonical` uses. Reimplementing it here would be a second copy of the
// arithmetic this directory has already been bitten by (the PAGE_2 note).
const centre = await d.toClient(box.x + box.w / 2, box.y + box.h / 2, PAGE);
const away = await sampleAt(60, 60);
const cursorAway = await overLink();
const over = await sampleAt(centre.x, centre.y);
const cursorOver = await overLink();

/**
 * ⚠⚠ The app's OWN opinion first. If the cursor does not become a pointer the
 * hover never registered, and any pixel comparison below is measuring the
 * harness's aim rather than the drawing — a false finding wearing a real one's
 * clothes.
 */
d.check(
  cursorOver === "pointer",
  `the app knows the cursor is over a link (cursor: ${cursorAway} → ${cursorOver})`,
);

d.check(
  over > away,
  `⚠⚠ HOVERING a link outlines it (blue pixels ${away} → ${over}) — the affordance still exists`,
);

/**
 * ⚠⚠ THE CONTROL, and it is the one that makes the check above mean anything:
 * move the pointer away again and the count must come BACK DOWN. Without it,
 * "more blue when hovering" is satisfied by an outline that was always there
 * and merely got brighter — which is what the old code did on hover.
 */
const awayAgain = await sampleAt(60, 60);
d.check(
  awayAgain <= away,
  `…and moving off it REMOVES the outline (${over} → ${awayAgain}, baseline ${away}) — ` +
    `not merely dims it, which is what an always-drawn box would do`,
);

process.exit(await d.report("Links — no box until you hover, and no false 'un-editable' banner"));
