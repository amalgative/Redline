/**
 * PROBE — F13's Export as Image / Text, driven from the Menu Bar.
 *
 * ⚠⚠ **The oracle is the BYTES, not the dialog closing.** An export that
 * dispatched nothing closes the dialog exactly the same way — the trap
 * `probe-pagesetup.mjs` caught for Page Setup. This intercepts the browser's
 * download and measures what was actually produced: the PNG signature, the JPEG
 * signature, the file COUNT (one per sheet), the names (by sheet label), and for
 * text, that the extracted content is really the sheet's.
 *
 * ⚠ In a browser build `writeFileBytes`/`writeTextFile` create an object URL and
 * click an `<a download>`. ⚠⚠ `writeTextFile` used to `return` silently there —
 * a text export produced NO file and NO error, indistinguishable from success —
 * which is why this probe checks the text path at all.
 *
 * ⚠ Driven on `multipage.pdf`: 16 sheets, each with a distinct hue and a
 * `SHEET n` legend in its TEXT, so the text export has something to be right
 * about and the image export has something to be distinguishable about.
 *
 *   node tools/canvas-drive/probe-export.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "multipage.pdf" });

/**
 * Intercept downloads and the folder picker.
 *
 * ⚠ `pickSaveDirectory` returns "" in a browser build (there is no folder), so
 * the image path proceeds to download each file — which is exactly what is
 * captured here. No stub of the app's own logic: only the browser's sink.
 */
async function installSink() {
  await d.page.evaluate(() => {
    // Force pickBrowserSaveDirectory down the <a download> fallback instead of opening native showDirectoryPicker in headless Chromium.
    try { delete window.showDirectoryPicker; } catch { /* ignore */ }
    window.showDirectoryPicker = undefined;
    window.__files = [];
    const realCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      window.__pending = blob;
      return realCreate(blob);
    };
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && window.__pending) {
        const blob = window.__pending;
        window.__pending = null;
        const rec = { name: this.download, type: blob.type, size: blob.size, head: null, text: null, inkedPct: null };
        window.__files.push(rec);
        // Read the first bytes so a signature check is possible.
        blob.slice(0, 8).arrayBuffer().then((b) => {
          rec.head = [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
        });
        /**
         * ⚠⚠⚠ **DECODE THE IMAGE AND COUNT WHAT IS NOT PAPER.** Measured
         * 2026-09-03: with every exported raster wiped to blank white — same
         * count, same sizes, valid PNG signatures — **this probe passed 38/38.**
         * The strongest image check it had was `size > 3000` under a label that
         * said *"holds real ink"*, and a blank PNG at this resolution clears
         * that. **A byte size is not a content measure**, which
         * `probe-pageclipboard` already records in its own words: the size check
         * *"let the blank case into a pass"*. Same technique as that file's, and
         * it should have been here from the start.
         */
        if (/^image\//.test(blob.type)) {
          createImageBitmap(blob).then((bmp) => {
            const c = document.createElement("canvas");
            c.width = bmp.width; c.height = bmp.height;
            const g = c.getContext("2d", { willReadFrequently: true });
            // ⚠ Paint paper FIRST: a transparent PNG over a transparent canvas
            // reads as 0 inked either way, which turns the blank case into a pass.
            g.fillStyle = "#fff";
            g.fillRect(0, 0, c.width, c.height);
            g.drawImage(bmp, 0, 0);
            const px = g.getImageData(0, 0, c.width, c.height).data;
            let inked = 0;
            for (let i = 0; i < px.length; i += 4) {
              if (px[i] < 243 || px[i + 1] < 243 || px[i + 2] < 243) inked++;
            }
            rec.inkedPct = Math.round((inked / (c.width * c.height)) * 1000) / 10;
          }).catch(() => { rec.inkedPct = -1; });
        }
        if (/text|html/.test(blob.type)) blob.text().then((t) => { rec.text = t.slice(0, 4000); });
        return; // do not actually navigate
      }
      return realClick.apply(this, arguments);
    };
  });
}

const files = () => d.page.evaluate(() => window.__files.map((f) => ({ ...f })));

/** Open File ▸ Export ▸ <item>. */
async function openExport(item) {
  await d.page.getByRole("button", { name: "File", exact: true }).click();
  await d.page.waitForTimeout(400);
  // ⚠ The accessible name is "Export▸" — the submenu chevron is part of the
  // button's own text, so /^Export$/ never matches and the probe times out
  // hovering something that does not exist.
  const parent = d.page.getByRole("menuitem", { name: /^Export\s*▸/ }).first();
  if (!(await parent.count())) return false;
  await parent.hover();
  await d.page.waitForTimeout(400);
  const entry = d.page.getByRole("menuitem", { name: new RegExp(item) }).first();
  if (!(await entry.count())) return false;
  await entry.click();
  await d.page.waitForTimeout(900);
  return true;
}

const dialogOpen = () => d.page.evaluate(() => !!document.querySelector(".modal"));
const bodyText = () => d.page.evaluate(() => document.querySelector(".modal .modal-body")?.innerText ?? "");

async function setRange(text) {
  const box = d.page.locator('.modal input[type="text"]').first();
  await box.fill(text);
  await d.page.waitForTimeout(500);
}

async function clickExport() {
  const at = await d.page.evaluate(() => {
    const m = document.querySelector(".modal");
    if (!m) return null;
    const b = [...m.querySelectorAll("button")].find((x) => /^Export$/i.test(x.textContent.trim()));
    if (!b || b.disabled) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  if (!at) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(4000);
  return true;
}

/* ── the menu no longer promises TIFF ────────────────────────────────────── */

await d.page.getByRole("button", { name: "File", exact: true }).click();
await d.page.waitForTimeout(400);
await d.page.getByRole("menuitem", { name: /^Export\s*▸/ }).first().hover();
await d.page.waitForTimeout(500);
// ⚠ Menu items are plain <button>s here, not [role=menuitem] — the first
// version queried a role this menu does not use and measured an empty list.
const items = await d.page.evaluate(() =>
  [...document.querySelectorAll("button")]
    .map((e) => e.textContent.trim())
    .filter((t) => /PDF\/A|Image|Text|HTML/.test(t)),
);
d.check(items.length > 0, `the Export submenu opened (${items.length} items)`);
/**
 * ⚠⚠ The stub read "Image (PNG / JPEG / TIFF)…" and a browser canvas cannot
 * encode TIFF. Advertising it and writing a PNG is the F11 defect.
 */
d.check(!items.some((i) => /TIFF/i.test(i)), `TIFF is no longer offered (${items.join(" | ")})`);
d.check(items.some((i) => /Image \(PNG \/ JPEG\)/.test(i)), "…and the item names what it CAN write");
/**
 * ⚠ THE CONTROL: PDF/A is a conformance format and this EXPORT entry stays a stub.
 *
 * ⚠⚠ **SCOPED TO THE SUBMENU, AND IT WAS NOT UNTIL 2026-09-17.** This read every
 * `<button>` in the document matching /PDF\/A/ and took `[0]`. §58.1 then added
 * **"Save a Copy as PDF/A…"** to the File menu — the same OPEN menu, earlier in DOM
 * order — so `[0]` became the new, ENABLED item and the control failed on correct
 * code. The Export stub it is about had not changed at all.
 * ⚠ The lesson is the repo's own: a selector that matches by TEXT across the whole
 * page is answered by whatever else acquires that text. Name the object — and here
 * the two PDF/A items are checked SEPARATELY, so neither can stand in for the other.
 */
const inSubmenu = (rx) =>
  d.page.evaluate((src) => {
    const re = new RegExp(src);
    const menu = document.querySelector(".menu-submenu");
    const b = [...(menu?.querySelectorAll("button") ?? [])].find((e) => re.test(e.textContent));
    if (!b) return null;
    return b.disabled || b.getAttribute("aria-disabled") === "true" || b.className.includes("disabled");
  }, rx.source);
d.check((await inSubmenu(/PDF\/A/)) === false, "PDF/A under EXPORT is wired to Save a Copy as PDF/A and enabled with a doc open");
/**
 * …and the other half of the same distinction, positively: §58.1's archival copy IS
 * built and lives on the File menu, NOT in Export. Without this the control above
 * would pass just as well on a build where PDF/A had been deleted outright.
 */
const archival = await d.page.evaluate(() => {
  const b = [...document.querySelectorAll(".menu-dropdown button")].find((e) => /Save a Copy as PDF\/A/.test(e.textContent));
  return b ? !(b.disabled || b.getAttribute("aria-disabled") === "true" || b.className.includes("disabled")) : null;
});
d.check(archival === true, `⚠ §58.1's "Save a Copy as PDF/A…" is on the FILE menu and ENABLED (${archival})`);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(400);

/* ── images: one file per sheet, named by sheet, real PNG bytes ──────────── */

await installSink();
d.check(await openExport("Image \\(PNG / JPEG\\)"), "File ▸ Export ▸ Image opened");
d.check(await dialogOpen(), "…the Export dialog is on screen");

const allNote = await bodyText();
d.check(/16 pages/.test(allNote), `it defaults to ALL pages (“${allNote.match(/\d+ pages[^\n]*/)?.[0] ?? ""}”)`);
/** ⚠ Said BEFORE the picker: a filename chosen for twelve files is a surprise. */
d.check(/separate files/.test(allNote), "…and warns that images write one file per sheet");
d.check(/FOLDER/.test(allNote), "…and that it will ask for a folder");

await setRange("2-4");
const three = await bodyText();
d.check(/3 pages/.test(three), `the range narrows it to 3 (“${three.match(/\d+ pages[^\n]*/)?.[0] ?? ""}”)`);

d.check(await clickExport(), "Export was pressed");
const imgs = await files();
/**
 * ⚠⚠ **THE CHECK THIS PROBE EXISTS FOR.** A command that produced nothing
 * closes the dialog identically. Three sheets asked for, three files written.
 */
d.check(imgs.length === 3, `THREE files were produced, one per sheet (${imgs.length})`);
d.check(
  imgs.every((f) => f.head?.startsWith("89504e47")),
  `…and every one is a real PNG (${imgs.map((f) => f.head?.slice(0, 8)).join(",")})`,
);
d.check(
  imgs.every((f) => f.type === "image/png"),
  `…labelled image/png, not the hardcoded application/pdf it used to be (${[...new Set(imgs.map((f) => f.type))].join(",")})`,
);
/** ⚠ Named by SHEET — the number an estimator files by. */
d.check(
  imgs.every((f) => /-\d+\.png$/.test(f.name)),
  `…and named by sheet (${imgs.map((f) => f.name).join(", ")})`,
);
d.check(
  new Set(imgs.map((f) => f.name)).size === 3,
  "…with three DISTINCT names, so none overwrote another",
);
// A 612×792 sheet at 144 dpi carrying a hue block and a legend is tens of KB;
// an empty one is a fraction of that. ⚠ Not a size floor on its own — see the
// PNG signature and the count above, which is what makes this a corroboration
// rather than the oracle (rule 35).
d.check(imgs.every((f) => f.size > 3000), `…and each is more than a stub (${imgs.map((f) => f.size).join(", ")} bytes)`);
/**
 * ⚠⚠ **THE CONTENT MEASURE, AND IT IS THE ORACLE — the line above is the
 * corroboration.** The fixture paints each sheet a saturated hue behind a dense
 * hatch, so a correctly rendered page is overwhelmingly not-paper; blank paper
 * is 0. Threshold 243 rather than 255 so JPEG ringing and antialiasing on white
 * do not read as ink.
 */
await d.page.waitForTimeout(1200); // the decode is async in the sink
const inked = (await files()).filter((f) => /^image\//.test(f.type)).map((f) => f.inkedPct);
d.check(
  inked.length === 3 && inked.every((p) => p !== null),
  `every exported image was decodable (${inked.join(", ")})`,
);
d.check(
  inked.every((p) => p > 20),
  `⚠⚠ …and each holds the SHEET, not blank paper (${inked.map((p) => `${p}%`).join(", ")} inked)`,
);

/* ── text: one file, and the CONTENT is the sheet's ──────────────────────── */

await d.page.evaluate(() => { window.__files = []; });
d.check(await openExport("Text / HTML"), "File ▸ Export ▸ Text / HTML opened");
await setRange("5");
const one = await bodyText();
d.check(/one TXT file/i.test(one) || /one file/i.test(one), `it says ONE file for text (“${one.match(/1 page[^\n]*/)?.[0] ?? ""}”)`);
/** ⚠ The scanned-set warning: a drawing with no text layer exports nothing. */
d.check(/content layer/.test(one), "…and warns that only content-layer text is exported");

d.check(await clickExport(), "Export was pressed for text");
const txt = await files();
/**
 * ⚠⚠ `writeTextFile` was a SILENT NO-OP in a browser build — no file, no error.
 * This check is the one that would have caught it.
 */
d.check(txt.length === 1, `ONE text file was produced (${txt.length})`);
d.check(txt[0]?.type === "text/plain", `…as text/plain (${txt[0]?.type})`);
d.check(/\.txt$/.test(txt[0]?.name ?? ""), `…named .txt (${txt[0]?.name})`);
/**
 * ⚠⚠ The CONTENT, not merely the file. The fixture prints `SHEET n` on every
 * sheet, so page 5's text export must contain SHEET 5 — and must NOT contain a
 * neighbour's, which is what catches an off-by-one in the logical→source
 * resolution.
 */
d.check(/SHEET 5/.test(txt[0]?.text ?? ""), `…and it holds page 5's own text (“${(txt[0]?.text ?? "").slice(0, 60).replace(/\n/g, " ")}”)`);
d.check(!/SHEET 4|SHEET 6/.test(txt[0]?.text ?? ""), "…and only that sheet's — the range was honoured");

/* ── §1901 Export Pages: the same dialog, scoped by the panel's SELECTION ── */

/**
 * ⚠⚠ **This was `soon()` and genuinely blocked** — "in one of several formats"
 * with no formats. F13's exporters unblocked it. ⚠ It was also
 * `probe-pagesmenu.mjs`'s last disabled row; that probe's control is a disabled
 * STATE now, so nothing depends on a feature staying unbuilt.
 */
await d.page.evaluate(() => { window.__files = []; });
d.check(await d.openPanel("Pages"), "the Pages panel opened");

/** ⚠ Addressed by title and verified on-target — the list is virtualized and a
 *  row can be in the DOM but outside the panel's clip (rules 41, 43). */
async function selectPage(n, mods = []) {
  for (let i = 0; i < 16; i++) {
    const at = await d.page.evaluate((p) => {
      const b = document.querySelector(`[title="Page ${p}"]`);
      if (!b) return null;
      b.scrollIntoView({ block: "nearest" });
      const r = b.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hit = document.elementFromPoint(cx, cy);
      return { x: cx, y: cy, onTarget: !!hit && (b === hit || b.contains(hit)) };
    }, n);
    if (at && at.onTarget) {
      for (const m of mods) await d.page.keyboard.down(m);
      await d.page.mouse.click(at.x, at.y);
      for (const m of mods) await d.page.keyboard.up(m);
      await d.page.waitForTimeout(500);
      return true;
    }
    const more = await d.page.evaluate(() => {
      const sc = document.querySelector(".pages-panel");
      if (!sc) return false;
      const before = sc.scrollTop;
      sc.scrollTop = before + sc.clientHeight * 0.6;
      return sc.scrollTop !== before;
    });
    if (!more) return false;
    await d.page.waitForTimeout(250);
  }
  return false;
}

d.check(await selectPage(7), "selected page 7 in the Pages panel");
d.check(await selectPage(9, ["Shift"]), "…and Shift-clicked page 9");

await d.page.locator('[aria-label="Pages menu"]').first().click();
await d.page.waitForTimeout(600);
const exportAt = await d.page.evaluate(() => {
  const el = [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')]
    .find((b) => b.innerText.trim() === "Export Pages…");
  if (!el) return null;
  el.scrollIntoView({ block: "nearest" });
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, off: el.className.includes("disabled") };
});
d.check(!!exportAt, "the Pages menu offers Export Pages…");
d.check(exportAt && exportAt.off === false, "…and it is ENABLED — it was a soon() stub");
if (exportAt) {
  await d.page.mouse.click(exportAt.x, exportAt.y);
  await d.page.waitForTimeout(1200);
}

const scoped = await bodyText();
/**
 * ⚠⚠ **The check this section exists for.** Opening the document-wide dialog
 * and calling it "Export Pages" would be the F11 defect — the same trap Print
 * Pages fell into on its first run, composing 16 sheets for a 3-sheet selection.
 */
d.check(/3 pages/.test(scoped), `it opened scoped to the SELECTION, not the document (“${scoped.match(/\d+ pages[^\n]*/)?.[0] ?? ""}”)`);

d.check(await clickExport(), "Export was pressed");
const scopedFiles = await files();
d.check(scopedFiles.length === 3, `THREE files, one per selected sheet (${scopedFiles.length})`);
d.check(
  scopedFiles.map((f) => f.name).join(",") === "multipage-7.png,multipage-8.png,multipage-9.png",
  `…and they are sheets 7-9, the ones selected (${scopedFiles.map((f) => f.name).join(", ")})`,
);

/**
 * ⚠⚠ **`d.error()` cannot tell a NOTICE from an ERROR here, and that is by
 * design in the app.** `MenuBar` renders both as `.menubar-error` — the class
 * is kept for the layout it already solves and only the COLOUR distinguishes
 * them. So a successful export ("Exported 3 images…") reads as an error banner
 * to the harness, and the COLOUR is what has to be read.
 *
 * ⚠⚠ **THIS CHECK WAS DEAD FOR THE BEST POSSIBLE REASON, AND SAID NOTHING.**
 * It used to read `getAttribute("style").includes("text-dim")` — the notice
 * colour was an INLINE style then. `b35ec8c` moved it into `tokens.css` as
 * `.menubar-error.menubar-notice`, which is strictly better and is what
 * `inlineOverridesClass` exists to encourage. `MenuBar.tsx` now has **no
 * `style=` attribute at all**, so the detector read `""`, and from 2026-08-29
 * 10:32 every correctly-rendered notice was reported as an ERROR.
 *
 * ⚠ **This is the `degradeSummary` lesson in a second file.** That test pinned a
 * literal inline-style string while claiming to pin a rule, and failed an
 * improvement; it was fixed and this copy was missed. **A guard a RIGHT
 * implementation fails is worse than one a wrong implementation satisfies.**
 *
 * ⚠ So this now reads the COMPUTED colour and compares it against the tokens
 * themselves — implementation-agnostic by construction. Inline, class,
 * stylesheet or anything later: what is asserted is what the user SEES.
 */
const banner = await d.page.evaluate(() => {
  const b = document.querySelector(".menubar-error");
  if (!b) return null;
  /** Resolve a token to the same `rgb(...)` form `getComputedStyle` returns. */
  const token = (name) => {
    const probe = document.createElement("span");
    probe.style.color = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    document.body.appendChild(probe);
    const v = getComputedStyle(probe).color;
    probe.remove();
    return v;
  };
  const colour = getComputedStyle(b).color;
  const danger = token("--danger");
  const dim = token("--text-dim");
  return {
    text: b.innerText,
    colour,
    danger,
    dim,
    // ⚠ Both directions: it must BE the notice colour and must NOT be --danger.
    // Asserting only "not danger" would pass on a token that resolved to
    // nothing, which is exactly how the previous detector died quietly.
    notice: colour === dim && colour !== danger,
  };
});
d.check(
  banner === null || banner.notice === true,
  `the banner is a notice, not an error (${
    banner
      ? `${banner.notice ? "notice" : "ERROR"}: ${banner.text} — colour ${banner.colour}, ` +
        `--text-dim ${banner.dim}, --danger ${banner.danger}`
      : "none"
  })`,
);
d.check(
  banner === null || /Exported|Saved/.test(banner.text),
  `…and it reports the export (${banner?.text ?? "none"})`,
);

process.exit(await d.report("export — image and text, measured on the bytes"));
