/**
 * PROBE — §603 Export Data (CSV / XML) from the Forms panel.
 *
 * ⚠⚠ **The oracle is the FILE, and the control is the menu being dead before
 * there is anything to export.** A document with no form fields is the state
 * every sample starts in, so "the menu item exists" and "clicking it threw
 * nothing" are both true of an exporter that writes an empty file — this places
 * a real field first, then reads the bytes that come out and looks for that
 * field's name in them.
 *
 * ⚠ There is no import half to round-trip against, and that is §601, not a
 * gap: Import Data reads *"an existing **FDF** file"*. CSV and XML are reports.
 *
 *   node tools/canvas-drive/probe-formexport.mjs   (see README.md)
 */
import { open } from "./drive.mjs";

const d = await open();

/**
 * Capture downloads without stubbing any of the app's own logic — only the
 * browser's sink. Lifted from `probe-export.mjs`, which records why.
 *
 * ⚠ Its filter was `/text|html/`; `application/xml` matches neither, so the XML
 * body would have arrived as `null` and every content check would have been
 * skipped rather than failed.
 */
async function installSink() {
  await d.page.evaluate(() => {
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
        const rec = { name: this.download, type: blob.type, size: blob.size, text: null };
        window.__files.push(rec);
        blob.text().then((t) => { rec.text = t.slice(0, 8000); });
        return;
      }
      return realClick.apply(this, arguments);
    };
  });
}

const files = () => d.page.evaluate(() => window.__files.map((f) => ({ ...f })));

/** The Forms panel's background menu rows. */
const menuRows = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"] [role="menuitem"], .context-menu button')].map((el) => ({
      label: (el.textContent || "").trim(),
      off: el.disabled || el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

/** Right-click the Forms panel body to open its background menu. */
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
    // ⚠ Rule 24: assert on target before clicking — a row can be in the DOM and
    // outside its menu's clip.
    return { x: cx, y: cy, on: !!hit && (el === hit || el.contains(hit)) };
  }, match);
  if (!at || !at.on) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(900);
  return true;
}

await installSink();
d.check(await d.openPanel("Forms"), "the Forms panel opened");

/* ── ⚠⚠ the control: nothing to export yet ───────────────────────────────── */

d.check(await openPanelMenu(), "the Forms panel background menu opened");
let rows = await menuRows();
const csvRow = rows.find((r) => /Export Data \(CSV\)/.test(r.label));
d.check(!!csvRow, `the menu offers Export Data (CSV) (${rows.map((r) => r.label).join(" · ").slice(0, 90)})`);
/**
 * ⚠⚠ THE CONTROL. With no fields there is nothing to write, and an exporter
 * that ran anyway would produce a header-only file that looks like a successful
 * export of a form with no answers.
 */
d.check(
  csvRow?.off === true,
  "…and it is DISABLED while the document has no form fields (THE CONTROL)",
);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── place a real field ──────────────────────────────────────────────────── */

d.check(await openPanelMenu(), "the menu opened again");
d.check(await chooseRow("Place a new"), "Place a new field was chosen — placement is armed");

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
  // A rectangle well inside the sheet.
  await d.page.mouse.move(surface.x + surface.w * 0.3, surface.y + surface.h * 0.35);
  await d.page.mouse.down();
  await d.page.mouse.move(surface.x + surface.w * 0.6, surface.y + surface.h * 0.45, { steps: 12 });
  await d.page.mouse.up();
  await d.page.waitForTimeout(2500);
}

const count = await d.page.evaluate(() => {
  const t = document.querySelector(".pnl-count")?.textContent ?? "0";
  return Number((t.match(/\d+/) ?? ["0"])[0]);
});
d.check(count >= 1, `the drag created a form field — the panel lists ${count}`);

/* ── §603 export it, and read the bytes ──────────────────────────────────── */

d.check(await openPanelMenu(), "the menu opened with a field present");
rows = await menuRows();
d.check(
  rows.find((r) => /Export Data \(CSV\)/.test(r.label))?.off === false,
  "Export Data (CSV) is now ENABLED — the control was not permanent",
);
d.check(await chooseRow("Export Data \\(CSV\\)"), "Export Data (CSV) was chosen");

let out = await files();
const csv = out.find((f) => /\.csv$/.test(f.name));
d.check(!!csv, `a CSV file was produced (${out.map((f) => f.name).join(", ") || "none"})`);
d.check(
  csv?.type === "text/csv",
  `…served as text/csv, not a PDF or octet-stream (${csv?.type})`,
);
d.check(
  /^Name,Type,Page,Value/.test(csv?.text ?? ""),
  `…with §603's header row (${(csv?.text ?? "").slice(0, 40)})`,
);
/**
 * ⚠⚠ **A DATA row, not just a header.** A header-only file is exactly what a
 * broken exporter writes, and it passes every check above.
 */
const dataRows = (csv?.text ?? "").trim().split(/\r\n/).slice(1).filter(Boolean);
d.check(
  dataRows.length >= 1,
  `…and at least one DATA row, not a header alone (${dataRows.length})`,
);
d.check(
  /,\s*1\s*,|,1,/.test(dataRows[0] ?? ""),
  `…reporting the page 1-BASED (${dataRows[0] ?? "no row"})`,
);

/* ── and XML, the other format §603 names ────────────────────────────────── */

d.check(await openPanelMenu(), "the menu opened for the XML export");
d.check(await chooseRow("Export Data \\(XML\\)"), "Export Data (XML) was chosen");
out = await files();
const xml = out.find((f) => /\.xml$/.test(f.name));
d.check(!!xml, `an XML file was produced (${out.map((f) => f.name).join(", ")})`);
d.check(
  /<\?xml version="1\.0"/.test(xml?.text ?? "") && /<field /.test(xml?.text ?? ""),
  `…with a declaration and a <field> element (${(xml?.text ?? "").slice(0, 60)})`,
);

/** ⚠ The two exports describe the SAME form — a mismatch means one reads a
 *  different field list from the other. */
d.check(
  (xml?.text?.match(/<field /g) ?? []).length === dataRows.length,
  `…and the same number of fields as the CSV (${(xml?.text?.match(/<field /g) ?? []).length} vs ${dataRows.length})`,
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("§603 Export Data — a placed field, out as CSV and XML"));
