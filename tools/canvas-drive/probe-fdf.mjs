/**
 * PROBE — §601 Import Data / §603 FDF output, round-tripped through the app.
 *
 * ⚠⚠ **The shape is export → EDIT → import → export AGAIN.** Asserting on the
 * panel's "Imported 1 value(s)" note would pass on an importer that parsed the
 * file and wrote nothing; only a second export, carrying a value that was not
 * in the document before, proves the data reached the PDF.
 *
 * ⚠ The FDF fed in is EDITED between the two steps, so the value cannot have
 * come from the first export — it is a string this probe invented.
 *
 * ⚠⚠ Interop with Acrobat or Revu is still **unverified**: this proves our
 * reader agrees with our writer. `fixtures/` has no FDF from either tool, and
 * `docs/TODO.md` F8 says so rather than implying otherwise.
 *
 *   node tools/canvas-drive/probe-fdf.mjs   (see README.md)
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open } from "./drive.mjs";

const d = await open();

async function installSink() {
  await d.page.evaluate(() => {
    window.__files = [];
    const realCreate = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => { window.__pending = blob; return realCreate(blob); };
    const realClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && window.__pending) {
        const blob = window.__pending;
        window.__pending = null;
        const rec = { name: this.download, type: blob.type, text: null };
        window.__files.push(rec);
        blob.text().then((t) => { rec.text = t.slice(0, 8000); });
        return;
      }
      return realClick.apply(this, arguments);
    };
  });
}

const files = () => d.page.evaluate(() => window.__files.map((f) => ({ ...f })));
const note = () =>
  d.page.evaluate(() => document.querySelector(".pnl-note, .pnl-msg")?.textContent?.trim() ?? "");

const menuRows = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"] [role="menuitem"], .context-menu button')].map((el) => ({
      label: (el.textContent || "").trim(),
      off: el.disabled || el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

async function openPanelMenu() {
  const at = await d.page.evaluate(() => {
    const p = document.querySelector(".pnl-wrap");
    if (!p) return null;
    const r = p.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: Math.min(r.bottom - 14, r.top + r.height - 14) };
  });
  if (!at) return false;
  await d.page.mouse.click(at.x, at.y, { button: "right" });
  await d.page.waitForTimeout(600);
  return (await menuRows()).length > 0;
}

async function chooseRow(match) {
  const at = await d.page.evaluate((want) => {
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
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(900);
  return true;
}

await installSink();
d.check(await d.openPanel("Forms"), "the Forms panel opened");

/* ── a field to carry the data ───────────────────────────────────────────── */

d.check(await openPanelMenu(), "the Forms panel menu opened");
/** ⚠ Export is dead before there is a field — the control, checked first. */
const rows0 = await menuRows();
d.check(
  rows0.find((r) => /Export Data \(FDF\)/.test(r.label))?.off === true,
  "Export Data (FDF) is DISABLED with no fields on shown pages (THE CONTROL)",
);
d.check(await chooseRow("Place a new"), "Place a new field was chosen");

const surface = await d.page.evaluate(() => {
  for (const c of [...document.querySelectorAll("canvas")]) {
    if (c.width < 100) continue;
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  return null;
});
d.check(!!surface, "the sheet canvas was found");
if (surface) {
  await d.page.mouse.move(surface.x + surface.w * 0.3, surface.y + surface.h * 0.35);
  await d.page.mouse.down();
  await d.page.mouse.move(surface.x + surface.w * 0.6, surface.y + surface.h * 0.45, { steps: 12 });
  await d.page.mouse.up();
  await d.page.waitForTimeout(2500);
}

/* ── §603 export the FDF ─────────────────────────────────────────────────── */

d.check(await openPanelMenu(), "the menu opened with a field present");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen");
const first = (await files()).find((x) => /\.fdf$/.test(x.name));
d.check(!!first, `an FDF was produced (${(await files()).map((x) => x.name).join(", ") || "none"})`);
d.check(
  (first?.text ?? "").startsWith("%FDF-1.2"),
  `…with the FDF header (${(first?.text ?? "").slice(0, 20)})`,
);
d.check(/\/Fields\[/.test(first?.text ?? ""), "…and a /Fields array");
/** ⚠ `/F` names the document, so a reader can reunite data with its form. */
d.check(/\/F\(/.test(first?.text ?? ""), "…and /F naming the source document");

const fieldName = (first?.text ?? "").match(/\/T\(([^)]*)\)/)?.[1] ?? "";
d.check(!!fieldName, `the export names the placed field (${fieldName})`);

/* ── EDIT it, so the value cannot have come from the export ──────────────── */

/**
 * ⚠ Deliberately awkward text: a paren, a backslash and a non-ASCII character
 * are exactly what a naive writer or reader loses, and losing them here would
 * still leave "Imported 1 value(s)" on screen.
 */
const VALUE = "Rev (A) \\ Ångström";
const edited =
  `%FDF-1.2\n1 0 obj\n<</FDF<</Fields[<</T(${fieldName})/V` +
  `<FEFF${[...VALUE].map((c) => c.codePointAt(0).toString(16).padStart(4, "0").toUpperCase()).join("")}>>>]>>>>\n` +
  `endobj\ntrailer\n<</Root 1 0 R>>\n%%EOF\n`;
const path = join(tmpdir(), `amed-probe-${Date.now()}.fdf`);
writeFileSync(path, edited, "utf8");

/* ── §601 import it ──────────────────────────────────────────────────────── */

d.check(await openPanelMenu(), "the menu opened for the import");
const chooser = d.page.waitForEvent("filechooser");
d.check(await chooseRow("Import Data \\(FDF\\)"), "Import Data (FDF) was chosen");
const fc = await chooser.catch(() => null);
d.check(!!fc, "the file picker opened");
if (fc) {
  await fc.setFiles(path);
  await d.page.waitForTimeout(3000);
}
d.check(/Imported\s+1\s+value/i.test(await note()), `the panel reports the import (${await note()})`);

/* ── ⚠⚠ export AGAIN — the value must be in the DOCUMENT now ─────────────── */

d.check(await openPanelMenu(), "the menu opened for the second export");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen again");
const all = await files();
const second = all.filter((x) => /\.fdf$/.test(x.name)).pop();
d.check(!!second && second.text !== first?.text, "the second export differs from the first");

/**
 * ⚠⚠ THE CHECK THIS PROBE EXISTS FOR. The value is a string this probe invented
 * and edited into the file; finding it here means it went through the reader,
 * into the PDF's AcroForm, and back out through the writer.
 */
const carried = second?.text ?? "";
const hex = [...VALUE].map((c) => c.codePointAt(0).toString(16).padStart(4, "0").toUpperCase()).join("");
d.check(
  carried.includes(hex) || carried.includes("Rev \\(A\\)"),
  `§601→§603 the imported value survived into the document (${carried.slice(0, 120)})`,
);

/* ── §611 Reset — the value must GO ──────────────────────────────────────── */

/**
 * ⚠⚠ **The export above is the control.** "Cleared 1 field(s)" on screen passes
 * on a Reset that wrote nothing at all; what proves it is the same value being
 * present in one export and absent from the next, with only the Reset in
 * between.
 */
d.check(await openPanelMenu(), "the menu opened for Reset");
d.check(await chooseRow("^Reset$"), "§611 Reset was chosen");

/** ⚠ It is destructive and rewrites the document, so it asks first. */
const confirmText = await d.page.evaluate(
  () => document.querySelector(".modal")?.textContent ?? "",
);
d.check(/cannot be undone/i.test(confirmText), `…and warns it cannot be undone (${confirmText.slice(0, 70)})`);
d.check(
  await (async () => {
    /* ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate` — the raw form clicks
       whatever matched first, sighted or not, and reports success from having
       found *an* element. Sweep of 2026-09-03. */
    const b = d.page.locator(".modal button", { hasText: /^Clear$/i }).first();
    if (!(await b.isVisible().catch(() => false))) return false;
    await b.click();
    return true;
  })(),
  "the confirm's Clear was pressed",
);
await d.page.waitForTimeout(3000);
d.check(/Cleared\s+\d+\s+field/i.test(await note()), `the panel reports the reset (${await note()})`);

d.check(await openPanelMenu(), "the menu opened for the third export");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen a third time");
const third = (await files()).filter((x) => /\.fdf$/.test(x.name)).pop();
d.check(!!third, "a third FDF was produced");

/** ⚠⚠ THE CHECK §611 EXISTS FOR — the value that was there is gone. */
d.check(
  !!third && !third.text.includes(hex) && !third.text.includes("Rev \\(A\\)"),
  `§611 the imported value is GONE after Reset (${(third?.text ?? "").slice(60, 170)})`,
);
/** ⚠ And the FIELD is still there — Reset clears values, it does not delete. */
d.check(
  !!third && third.text.includes(`/T(${fieldName})`),
  `…while the field itself survives (${fieldName})`,
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("§601/§603/§611 FDF out, back in, and cleared again"));
