/**
 * PROBE — §356/§358 **Check Spelling**: the walker, driven.
 *
 * ⚠⚠ **This probe exists because the dialog it drives shipped BROKEN and every
 * gate stayed green.** `SpellCheckDialog` was written with eight invented class
 * names — `dlg-backdrop`, `dlg`, `dlg-title`… — none defined in `tokens.css`.
 * It typechecked, its logic was unit-tested, and it would have rendered as
 * unstyled inline content with no backdrop and no modal layering. `tsc` does not
 * know about CSS and the tests do not render.
 *
 * ⚠ `ui/classNames.test.ts` now catches that *statically*, which is cheaper and
 * always-on. What it CANNOT answer is whether the thing is actually visible,
 * on top, and clickable — a class can resolve to a rule that positions it off
 * screen. **That is this probe's job**, and the reason the style checks below
 * read COMPUTED values rather than asserting the class is present.
 *
 *   node tools/canvas-drive/probe-spellcheck.mjs   (see README.md for setup)
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { open } from "./drive.mjs";

const d = await open();

/* ── put a known misspelling on the sheet ─────────────────────────────────── */

const armed = await d.arm("Text", { group: /^Markup|^Annotate|^Text/ });
d.check(armed, "the Text tool armed");

await d.clickCanonical(160, 620);
await d.page.waitForTimeout(500);

/**
 * ⚠ The editor is a PORTALED `<textarea>` (`Viewport` renders it through
 * `createPortal`), so it is not inside the canvas's subtree and a locator
 * scoped to the viewport would not find it.
 */
const editor = d.page.locator("textarea.text-editor-overlay");
d.check((await editor.count()) > 0, "the text editor opened where the click landed");
await editor.fill("Verify the wall thicknes");
/**
 * ⚠⚠ **`Escape` DISCARDS the text — the commit is Ctrl+Enter (or a blur).**
 * `Viewport`'s editor maps Escape to `finishTextEditor()` and Ctrl/Cmd+Enter to
 * `commitText()`. The first version of this probe pressed Escape, so no markup
 * was ever created and Check Spelling reported **"No misspellings found in 0
 * items"** — which reads exactly like a broken spell checker rather than a
 * probe that threw its own input away. Sibling of rule 40: the gesture was
 * dispatched, it simply did not mean what the probe assumed.
 */
await d.page.keyboard.press("Control+Enter");
await d.page.waitForTimeout(800);

/**
 * ⚠ No check here on the markup's text. It is drawn on the canvas and is in no
 * DOM node, so the only honest assertion at this point would be `|| true` —
 * and a check that cannot fail reads as coverage (rule 4). The markup's
 * existence is proved further down, by the walker finding its typo and by the
 * editor reading it back.
 */

/* ── open Document ▸ Check Spelling ───────────────────────────────────────── */

await d.page.getByRole("button", { name: "Document", exact: true }).click();
await d.page.waitForTimeout(400);
const item = d.page.getByRole("menuitem", { name: /Check Spelling/ });
d.check((await item.count()) > 0, "§356 — the Document menu offers Check Spelling");
await item.click();
await d.page.waitForTimeout(1800); // the ~1 MB dictionary chunk loads on first use

/* ── ⚠⚠ IS IT ACTUALLY A MODAL? The check the invented classes would fail ─── */

/**
 * ⚠⚠ **Located by ROLE, not by class — the probe must survive the defect it
 * hunts.** An earlier version selected `.modal-backdrop .modal`, so when the
 * class names were mutated back to the broken ones it did not report "the
 * backdrop is not positioned": it **timed out after 30 seconds and threw a
 * stack trace**, which tells a reader nothing about which check failed. Rule
 * 59's family — an instrument that cannot express the failure it exists to
 * catch. `role="dialog"` is on the element regardless of styling.
 */
const modal = d.page.getByRole("dialog", { name: /Check Spelling/ });
d.check((await modal.count()) > 0, "the dialog is in the DOM");

const style = await d.page.evaluate(() => {
  const box = document.querySelector('[role="dialog"][aria-label="Check Spelling"]');
  const back = box?.parentElement;
  if (!back || !box) return null;
  const b = getComputedStyle(back);
  const m = getComputedStyle(box);
  const r = box.getBoundingClientRect();
  return {
    backdropPosition: b.position,
    backdropZ: b.zIndex,
    modalBg: m.backgroundColor,
    w: Math.round(r.width),
    h: Math.round(r.height),
    onScreen: r.top >= 0 && r.left >= 0 && r.width > 0 && r.height > 0,
    // What is painted at the dialog's own centre — rule 43: a rect is a promise
    // about layout, not about what will receive the event.
    // ⚠ `.closest(".modal")`, not the hit element's own class. The point lands
    // on whatever the header contains — a `<strong>` with NO className — so
    // reading `className` directly reported "" and failed against a dialog that
    // was painted correctly. Rule 43's check needs the ANCESTRY, not the leaf.
    atCentre: !!document.elementFromPoint(r.left + r.width / 2, r.top + 24)?.closest(".modal"),
  };
});

d.check(!!style, "the dialog's computed style could be read");
if (style) {
  /**
   * ⚠⚠ Each of these fails against the version that shipped. With `dlg-backdrop`
   * matching no rule the backdrop is `position: static`, has no z-index and no
   * background, and the "modal" is a plain block in document flow.
   */
  d.check(style.backdropPosition === "fixed" || style.backdropPosition === "absolute",
    `the backdrop is positioned (${style.backdropPosition}) — an unstyled one is static`);
  d.check(style.modalBg !== "rgba(0, 0, 0, 0)" && style.modalBg !== "transparent",
    `the dialog has a surface to read against (${style.modalBg})`);
  d.check(style.onScreen && style.w > 200 && style.h > 80,
    `the dialog has real size on screen (${style.w}×${style.h})`);
  d.check(style.atCentre === true,
    "the dialog is what is PAINTED at its own top-centre — a rect is a promise about layout, not about what receives the event (rule 43)");
}

/* ── it found the typo, and offers the fix ────────────────────────────────── */

const dialogText = await modal.innerText().catch(() => "");
d.check(/thicknes/.test(dialogText), `the walker names the misspelling (${dialogText.slice(0, 80).replace(/\n/g, " ")})`);

const suggestion = d.page.getByRole("button", { name: /^Use thickness$/ });
const hasSuggestion = (await suggestion.count()) > 0;
d.check(hasSuggestion, "an edit-distance-1 suggestion is offered");

/* ── ⚠ THE CONTROL: a disabled STATE, which cannot be outgrown ────────────── */

const changeBtn = d.page.getByRole("button", { name: /^Change$/ });
await modal.locator("input").fill("");
await d.page.waitForTimeout(200);
d.check(await changeBtn.isDisabled(),
  "THE CONTROL — Change is disabled with an empty replacement (a STATE, so no feature has to stay unbuilt for this probe to mean something)");

/* ── Change actually edits the markup ─────────────────────────────────────── */

if (hasSuggestion) await suggestion.click();
await d.page.waitForTimeout(200);
await changeBtn.click();
await d.page.waitForTimeout(800);

/**
 * ⚠⚠ **The oracle is the markup's OWN EDITOR, re-opened.**
 *
 * A text markup is drawn on the CANVAS, so its content is in no DOM node — the
 * first version asserted `document.body.innerText.includes("thickness")` and
 * failed against a correction that had landed perfectly. Rule 28: ask what the
 * oracle is computed FROM before trusting it to report a fault.
 *
 * ⚠ The second attempt read the "Markups" panel, which **does not exist** —
 * `activityPanels.ts` has no such entry. Re-opening the editor is better
 * anyway: it reads the model through a subsystem that knows nothing about spell
 * checking, where re-running Check Spelling to confirm its own correction would
 * be close to circular.
 *
 * ⚠ The dialog is closed FIRST. A modal backdrop covers the sheet, so the
 * double-click would land on the backdrop — the app would be fine and the probe
 * would report the correction missing.
 */
await d.page.getByRole("button", { name: /^(Close|Cancel)$/ }).last().click();
await d.page.waitForTimeout(400);
d.check((await d.page.getByRole("dialog", { name: /Check Spelling/ }).count()) === 0, "the dialog closed");

await d.doubleClickCanonical(160, 620);
await d.page.waitForTimeout(700);
const reopened = d.page.locator("textarea.text-editor-overlay");
const value = (await reopened.count()) ? await reopened.inputValue() : "";
d.check(value.includes("thickness"), `the correction reached the document (editor reads: ${JSON.stringify(value)})`);
d.check(!/thicknes(?!s)/.test(value), "and the misspelling is gone rather than duplicated");


/* ══ §358's OTHER HALF: form fields ═══════════════════════════════════════════
 *
 * ⚠⚠ **The menu label said "(Markups)" until this worked.** §358 names
 * *"markups and form fields"*; correcting a field goes through
 * `setFieldValues`, which REWRITES the document's bytes and reloads the
 * renderer — so it cannot fire per word inside a walker. Field corrections
 * BATCH and are written when the dialog closes, and this section is what says
 * that actually happens rather than that the code looks right.
 *
 * ⚠ No fixture has a form field — **0 of 14**, rule 79 — so the probe places
 * one, then seeds a misspelled VALUE through §601 Import Data. There is no
 * interactive widget layer in this app: a field's value arrives from FDF,
 * Merge, Migrate or the conductor, never from typing on the sheet.
 *
 * ⚠ The helpers below are lifted verbatim from `probe-fdf.mjs`. Two probes
 * driving the Forms panel with two hand-written copies of "right-click the body
 * and choose a row" is how the copies start to disagree.
 */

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

/**
 * ⚠⚠ **`.pnl-wrap` by TITLE, not the first one in the DOM.** The copy of this
 * helper in `probe-fdf.mjs` takes `querySelector(".pnl-wrap")`, which is the
 * FIRST panel — fine there because Forms is the only one it opens, and wrong
 * here, where the walker has already been driven. Rule 75's second half, and
 * it cost this probe eight checks reading as a dead Forms menu.
 */
async function openPanelMenu() {
  const at = await d.page.evaluate(() => {
    const p = [...document.querySelectorAll(".pnl-wrap")]
      .find((w) => /Forms/.test(w.querySelector(".pnl-title")?.textContent ?? ""));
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

await installSink();
/**
 * ⚠⚠ **`d.openPanel` TOGGLES and returns true either way** — calling it for a
 * panel already on screen CLOSES it (rule 75). This probe opened Forms once
 * here and again before the re-export, and the second call took it away; seven
 * checks then failed against a panel that was no longer there, reading exactly
 * like a broken Forms menu.
 */
const formsOpen = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll(".pnl-wrap")].some((w) =>
      /Forms/.test(w.querySelector(".pnl-title")?.textContent ?? ""),
    ),
  );
async function ensureForms(why) {
  if (!(await formsOpen())) await d.openPanel("Forms");
  await d.page.waitForTimeout(700);
  d.check(await formsOpen(), why);
}
await ensureForms("the Forms panel is on screen");

d.check(await openPanelMenu(), "the Forms panel background menu opened");
d.check(await chooseRow("Place a new"), "Place a new field was chosen");
const surface = await d.page.evaluate(() => {
  for (const c of [...document.querySelectorAll("canvas")]) {
    if (c.width < 100) continue;
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }
  return null;
});
if (surface) {
  await d.page.mouse.move(surface.x + surface.w * 0.3, surface.y + surface.h * 0.35);
  await d.page.mouse.down();
  await d.page.mouse.move(surface.x + surface.w * 0.6, surface.y + surface.h * 0.45, { steps: 12 });
  await d.page.mouse.up();
  await d.page.waitForTimeout(2500);
}

/* Learn the field's generated name from a §603 export. */
d.check(await openPanelMenu(), "the menu opened with a field present");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen");
await d.page.waitForTimeout(900);
const exported = (await files()).find((x) => /\.fdf$/.test(x.name));
const fieldName = (exported?.text ?? "").match(/\/T\(([^)]*)\)/)?.[1] ?? "";
d.check(!!fieldName, `the placed field has a name (${fieldName})`);

/* Seed a MISSPELLED value through §601. */
const TYPO = "Concrte slab";
const fdf =
  `%FDF-1.2\n1 0 obj\n<</FDF<</Fields[<</T(${fieldName})/V(${TYPO})>>]>>>>\n` +
  `endobj\ntrailer\n<</Root 1 0 R>>\n%%EOF\n`;
const fdfPath = join(tmpdir(), `amed-spell-${fieldName}.fdf`);
writeFileSync(fdfPath, fdf, "utf8");

d.check(await openPanelMenu(), "the menu opened for the import");
const chooser = d.page.waitForEvent("filechooser");
d.check(await chooseRow("Import Data \\(FDF\\)"), "Import Data (FDF) was chosen");
const fc = await chooser.catch(() => null);
d.check(!!fc, "the file picker opened");
if (fc) {
  await fc.setFiles(fdfPath);
  await d.page.waitForTimeout(3500);
}

/* ── the walker must now offer the FIELD's mistake ────────────────────────── */

await d.page.getByRole("button", { name: "Document", exact: true }).click();
await d.page.waitForTimeout(400);
await d.page.getByRole("menuitem", { name: /Check Spelling/ }).click();
await d.page.waitForTimeout(2000);

const dlg = d.page.getByRole("dialog", { name: /Check Spelling/ });
let seen = "";
let corrected = false;
for (let i = 0; i < 8; i++) {
  const t = await dlg.innerText().catch(() => "");
  seen += t;
  if (/Concrte/.test(t)) {
    await dlg.locator("input").fill("Concrete");
    await d.page.getByRole("button", { name: /^Change$/ }).click();
    corrected = true;
    await d.page.waitForTimeout(400);
    break;
  }
  const ignore = d.page.getByRole("button", { name: /^Ignore$/ });
  if (!(await ignore.count())) break;
  await ignore.click();
  await d.page.waitForTimeout(250);
}
d.check(corrected, `the walker offered the FIELD's misspelling (saw: ${seen.replace(/\n/g, " ").slice(0, 120)})`);
d.check(/Field/.test(seen), "…and said it was a field rather than a markup");

/**
 * ⚠⚠ THE BATCH. The correction must NOT have been written yet — that is the
 * whole design. The dialog says so, and a write-per-word would have reloaded
 * the document underneath the walker.
 */
const pending = await dlg.innerText().catch(() => "");
d.check(/will be written when you close/.test(pending),
  "the field correction is QUEUED, not written per word");

await d.page.getByRole("button", { name: /^(Close|Cancel)$/ }).last().click();
await d.page.waitForTimeout(3000);

/**
 * ⚠ The oracle is a fresh §603 EXPORT — the document's own bytes, read back
 * through a path that knows nothing about spell checking. Re-running Check
 * Spelling would be the checker confirming its own correction.
 */
await d.page.evaluate(() => { window.__files = []; });
await ensureForms("the Forms panel is still on screen for the re-export");
d.check(await openPanelMenu(), "the menu opened for the re-export");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen again");
await d.page.waitForTimeout(1200);
const after = (await files()).find((x) => /\.fdf$/.test(x.name))?.text ?? "";
d.check(/Concrete/.test(after), `the batch reached the document's bytes (${after.slice(0, 0) || "FDF re-read"})`);
d.check(!/Concrte(?!e)/.test(after), "…and the misspelling is gone from them");


process.exit(await d.report("§356/§358 Check Spelling — markups and form fields"));
