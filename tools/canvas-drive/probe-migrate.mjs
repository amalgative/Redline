/**
 * PROBE — §607 Migrate Typewritten Text.
 *
 * ⚠⚠ **Two typewriter markups are drawn, and only one is ON a field.** The one
 * placed on empty paper is the CONTROL: §607's whole risk is claiming text that
 * is merely near a box, and a probe with a single well-placed markup passes
 * just as well on a version that migrates everything it can find.
 *
 * ⚠ Both the field and the markups are placed in CANONICAL coordinates, so
 * "overlapping" is a fact about the document rather than about where the canvas
 * happened to be scrolled.
 *
 *   node tools/canvas-drive/probe-migrate.mjs   (see README.md)
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open, PAGE } from "./drive.mjs";

const d = await open();
const page = d.page;

/** Canonical rect of the form field, and the text drawn on top of it. */
const FIELD = [150, 300, 380, 340];
const ON_FIELD = ["A-101 REV B", 165, 310, 360, 332];
/**
 * ⚠⚠ The control's markup, and a SECOND field that merely GRAZES it.
 *
 * ⚠ The grazing field is not decoration — without it this control was VACUOUS.
 * With one field only, a mutant that dropped the overlap requirement entirely
 * still refused the control markup, because the *other* rule caught it: the
 * first markup had already claimed the only field. The probe passed on a build
 * that would migrate anything anywhere.
 *
 * ⚠ With a second field overlapping ~17% of the markup — under the 50% bar —
 * the two rules come apart: correct code refuses on OVERLAP, and a build
 * without that rule migrates "loose note" into a field it barely touches.
 * Mutation-measured: the mutant now fails.
 */
const OFF_FIELD = ["loose note", 120, 600, 300, 625];
const GRAZING_FIELD = [270, 600, 400, 625];

async function installSink() {
  await page.evaluate(() => {
    window.__files = [];
    const realCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (b) => { window.__pending = b; return realCreate(b); };
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && window.__pending) {
        const blob = window.__pending;
        window.__pending = null;
        const rec = { name: this.download, text: null };
        window.__files.push(rec);
        blob.text().then((t) => { rec.text = t.slice(0, 8000); });
        return;
      }
      return realClick.apply(this, arguments);
    };
  });
}

const files = () => page.evaluate(() => window.__files.map((f) => ({ ...f })));
const note = () =>
  page.evaluate(() => document.querySelector(".pnl-note, .pnl-msg")?.textContent?.trim() ?? "");

const menuRows = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"] [role="menuitem"], .context-menu button')].map((el) => ({
      label: (el.textContent || "").trim(),
      off: el.disabled || el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

/**
 * Right-click the FORMS panel's body.
 *
 * ⚠⚠ **By its title, not `querySelector(".pnl-wrap")`.** That takes the FIRST
 * panel in the DOM, and once the Tool Chest and the Markups List are up, Forms
 * is not first — the right-click landed on another panel, its menu had no
 * "Migrate" row, and seven checks failed in a row looking like a missing
 * feature. ⚠ The same class of mistake as rule 24: address the thing you mean.
 */
async function openPanelMenu() {
  const at = await page.evaluate(() => {
    const p = [...document.querySelectorAll(".pnl-wrap")].find((w) =>
      /Forms/.test(w.querySelector(".pnl-title")?.textContent ?? ""),
    );
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: Math.min(r.bottom - 14, r.top + r.height - 14) };
  });
  if (!at) return false;
  await page.mouse.click(at.x, at.y, { button: "right" });
  await page.waitForTimeout(600);
  return (await menuRows()).length > 0;
}

async function chooseRow(match) {
  const at = await page.evaluate((want) => {
    const el = [...document.querySelectorAll('[role="menu"] [role="menuitem"], .context-menu button')]
      .find((x) => new RegExp(want).test((x.textContent || "").trim()) && !x.disabled);
    if (!el) return null;
    el.scrollIntoView({ block: "nearest" });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return { x: cx, y: cy, on: !!hit && (el === hit || el.contains(hit)) };
  }, match);
  if (!at || !at.on) return false;
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(900);
  return true;
}

/** Draw a Typewriter markup at a canonical rect and type into it. */
async function typewrite(text, x1, y1, x2, y2) {
  if (!(await d.arm("Text", { group: "Annotate" }))) return false;
  await d.dragCanonical(x1, y1, x2, y2, { size: PAGE });
  await page.waitForTimeout(700);
  const ta = page.locator("textarea");
  if (!(await ta.count())) return false;
  await ta.first().click();
  await page.keyboard.type(text);
  await page.waitForTimeout(300);
  // ⚠ Blur by clicking empty paper — Escape would CANCEL the box.
  await d.clickCanonical(560, 120, { size: PAGE });
  await page.waitForTimeout(900);
  return true;
}

/**
 * How many Typewriter markups the Markups List is showing.
 *
 * ⚠ **No `openPanel` call.** The Markups List is the always-present bottom
 * drawer, not a dockable panel — `d.openPanel("Markups")` returned false and
 * cascaded into eleven failures that all read like the migration being broken.
 *
 * ⚠⚠ **A COUNT, not the text.** The row renders
 * `1 Text Text Box user 2026-08-22 1 — — ▾` — type, subject, author, date,
 * page. **The typed content is not a column**, so filtering rows by it matched
 * nothing and reported zero markups where there were two. Identity comes from
 * the FDF instead: the migrated text is in it and the control's is not.
 */
const typewriterRows = () =>
  page.evaluate(
    () =>
      [...document.querySelectorAll("tr.mk-row")].filter((r) =>
        /\bText\b/.test(r.innerText),
      ).length,
  );

await installSink();

/* ── a field, and two notes ──────────────────────────────────────────────── */

d.check(await d.openPanel("Forms"), "the Forms panel opened");
d.check(await openPanelMenu(), "the Forms panel menu opened");
/** ⚠ Export is dead with no fields — checked before anything exists. */
d.check(
  (await menuRows()).find((r) => /Export Data \(FDF\)/.test(r.label))?.off === true,
  "Export Data (FDF) is DISABLED with no form fields (THE CONTROL)",
);
d.check(await chooseRow("Place a new"), "Place a new field was chosen");
await d.dragCanonical(FIELD[0], FIELD[1], FIELD[2], FIELD[3], { size: PAGE });
await page.waitForTimeout(2500);

/** The second field — the one the control markup only grazes. */
d.check(await openPanelMenu(), "the menu opened for the second field");
d.check(await chooseRow("Place a new"), "…and a second field was armed");
await d.dragCanonical(GRAZING_FIELD[0], GRAZING_FIELD[1], GRAZING_FIELD[2], GRAZING_FIELD[3], { size: PAGE });
await page.waitForTimeout(2500);

const fieldCount = await page.evaluate(() => {
  const t = document.querySelector(".pnl-count")?.textContent ?? "0";
  return Number((t.match(/\d+/) ?? ["0"])[0]);
});
d.check(fieldCount >= 2, `both form fields exist (${fieldCount})`);

d.check(await typewrite(...ON_FIELD), "a Typewriter markup was drawn ON the field");
d.check(await typewrite(...OFF_FIELD), "…and another on empty paper (THE CONTROL)");

const before = await typewriterRows();
d.check(before === 2, `both Typewriter markups exist before migrating (${before})`);

/* ── §607 migrate ────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **No second `openPanel("Forms")` here — it TOGGLES.** The panel is still
 * open from the top of this probe; calling it again CLOSED it, and it returned
 * `true` anyway, so the check passed while every check after it failed on a
 * panel that was no longer on screen. Measured: one `.pnl-wrap` titled "Forms"
 * before the call, zero after.
 */
d.check(
  await page.evaluate(() =>
    [...document.querySelectorAll(".pnl-wrap")].some((w) =>
      /Forms/.test(w.querySelector(".pnl-title")?.textContent ?? ""),
    ),
  ),
  "the Forms panel is still open after drawing",
);
d.check(await openPanelMenu(), "the menu opened for the migration");
d.check(await chooseRow("Migrate Typewritten"), "Migrate Typewritten Text was chosen");

const confirmText = await page.evaluate(() => document.querySelector(".modal")?.textContent ?? "");
/** ⚠ "Converts" means the markups GO — the part a user would be surprised by. */
d.check(/removed/i.test(confirmText), `the confirm says the markups are removed (${confirmText.slice(0, 80)})`);
d.check(
  await (async () => {
    /* ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate` — the raw form clicks
       whatever matched first, sighted or not, and reports success from having
       found *an* element. Sweep of 2026-09-03. */
    const b = page.locator(".modal button", { hasText: /^Migrate$/i }).first();
    if (!(await b.isVisible().catch(() => false))) return false;
    await b.click();
    return true;
  })(),
  "the confirm's Migrate was pressed",
);
await page.waitForTimeout(3500);
d.check(/Migrated\s+1\s+markup/i.test(await note()), `the panel reports ONE migration (${await note()})`);

/* ── ⚠⚠ the value is in the FIELD, and the control is untouched ──────────── */

d.check(await openPanelMenu(), "the menu opened for the export");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen");
const fdf = (await files()).filter((f) => /\.fdf$/.test(f.name)).pop();
d.check(!!fdf, "an FDF was produced");
/**
 * ⚠⚠ THE CHECK §607 EXISTS FOR. The typed text has to be the FIELD's value now,
 * not merely absent from the sheet — a migration that deleted the markup and
 * wrote nothing would pass every count-based check.
 */
d.check(
  (fdf?.text ?? "").includes("A-101 REV B"),
  `§607 the typed text is now the field's VALUE (${(fdf?.text ?? "").slice(40, 150)})`,
);
/**
 * ⚠⚠ And the control's text is NOT in the form data.
 *
 * ⚠ The `!!fdf?.text` half is not decoration: written as `!"".includes(...)`
 * this check **passed on a run where no FDF was produced at all**, which is
 * exactly the state a broken earlier step leaves behind. A negative assertion
 * needs its subject to exist.
 */
d.check(
  !!fdf?.text && !fdf.text.includes("loose note"),
  `…and the markup on empty paper was NOT migrated (THE CONTROL)${fdf?.text ? "" : " — NO FDF"}`,
);

const after = await typewriterRows();
/**
 * ⚠⚠ ONE removed, ONE left. Together with the two FDF checks above — the
 * migrated text present, the control's absent — this pins WHICH one went, which
 * the count alone cannot say.
 */
d.check(
  after === before - 1,
  `exactly one markup was removed, and the control REMAINS (${before} → ${after})`,
);

/* ── §605 Merge Data ─────────────────────────────────────────────────────── */

/**
 * ⚠⚠ The source PDF is BUILT HERE, so the merged value cannot have come from
 * anywhere else in the app. It carries the placed field's name with a value
 * this probe invents, plus a field this document does NOT have — the second is
 * the control for "not in this document", which is otherwise never exercised.
 */
const { PDFDocument } = await import("pdf-lib");
const srcDoc = await PDFDocument.create();
srcDoc.addPage([300, 300]);
const srcForm = srcDoc.getForm();
const MERGED = "MERGED-Ø-9";
const t1 = srcForm.createTextField("Text 1");
t1.setText(MERGED);
t1.addToPage(srcDoc.getPage(0), { x: 10, y: 10, width: 100, height: 20 });
const ghost = srcForm.createTextField("NotInThisDocument");
ghost.setText("should not appear");
ghost.addToPage(srcDoc.getPage(0), { x: 10, y: 40, width: 100, height: 20 });
const srcBytes = await srcDoc.save();
const srcPath = join(tmpdir(), `amed-merge-${Date.now()}.pdf`);
writeFileSync(srcPath, srcBytes);

d.check(await openPanelMenu(), "the menu opened for Merge Data");
const mergeChooser = page.waitForEvent("filechooser");
d.check(await chooseRow("Merge Data"), "§605 Merge Data was chosen");
const mfc = await mergeChooser.catch(() => null);
d.check(!!mfc, "the PDF picker opened");
if (mfc) {
  await mfc.setFiles(srcPath);
  await page.waitForTimeout(3000);
}

/** ⚠ It OVERWRITES, so the confirm has to say so — the migrated value is there. */
const mergeConfirm = await page.evaluate(() => document.querySelector(".modal")?.textContent ?? "");
d.check(
  /REPLACED/.test(mergeConfirm),
  `the confirm warns a value will be REPLACED (${mergeConfirm.slice(0, 90)})`,
);
d.check(
  /not in this document/i.test(mergeConfirm),
  "…and that one source field is not in this document (THE CONTROL)",
);
d.check(
  await (async () => {
    /* ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate` — the raw form clicks
       whatever matched first, sighted or not, and reports success from having
       found *an* element. Sweep of 2026-09-03. */
    const b = page.locator(".modal button", { hasText: /^Merge$/i }).first();
    if (!(await b.isVisible().catch(() => false))) return false;
    await b.click();
    return true;
  })(),
  "the confirm's Merge was pressed",
);
await page.waitForTimeout(3500);
d.check(/Merged\s+1\s+value/i.test(await note()), `the panel reports the merge (${await note()})`);

d.check(await openPanelMenu(), "the menu opened for the final export");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen again");
const merged = (await files()).filter((f) => /\.fdf$/.test(f.name)).pop();
/**
 * ⚠⚠ The value from the OTHER PDF is now this document's.
 *
 * ⚠ Checked in BOTH encodings. `MERGED-Ø-9` contains a non-ASCII character, so
 * the FDF writer correctly emits it as a UTF-16BE hex string — a literal
 * `includes("MERGED-Ø-9")` failed while the export was perfectly right. The
 * non-ASCII is deliberate (it is what a naive codec loses), so the check has to
 * speak the format rather than assume the plain form.
 */
const mergedHex = [...MERGED]
  .map((c) => c.codePointAt(0).toString(16).padStart(4, "0").toUpperCase())
  .join("");
d.check(
  !!merged?.text && (merged.text.includes(MERGED) || merged.text.includes(mergedHex)),
  `§605 the other PDF's value is now in this form (${(merged?.text ?? "").slice(40, 140)})`,
);
/** ⚠ And its unmatched field did not sneak in. */
d.check(
  !!merged?.text && !merged.text.includes("should not appear"),
  "…while its unmatched field did NOT (THE CONTROL)",
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("§607 migrate, and §605 merge from another PDF"));
