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
const waitFrames = (n = 2) =>
  d.page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    n,
  );

/* ── put a known misspelling on the sheet ─────────────────────────────────── */

const armed = await d.arm("Text", { group: /^Markup|^Annotate|^Text/ });
d.check(armed, "the Text tool armed");

await d.clickCanonical(160, 620);
const editor = d.page.locator("textarea.text-editor-overlay");
await editor.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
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
await editor.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

/**
 * ⚠ No check here on the markup's text. It is drawn on the canvas and is in no
 * DOM node, so the only honest assertion at this point would be `|| true` —
 * and a check that cannot fail reads as coverage (rule 4). The markup's
 * existence is proved further down, by the walker finding its typo and by the
 * editor reading it back.
 */

/* ── open Document ▸ Check Spelling ───────────────────────────────────────── */

await d.page.getByRole("button", { name: "Document", exact: true }).click();
const item = d.page.getByRole("menuitem", { name: /Check Spelling/ });
await item.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await item.count()) > 0, "§356 — the Document menu offers Check Spelling");
await item.click();
// the ~1 MB dictionary chunk loads on first use
const modal = d.page.getByRole("dialog", { name: /Check Spelling/ });
await modal.waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
await d.page.waitForFunction(
  () => /thicknes/i.test(document.querySelector('[role="dialog"][aria-label="Check Spelling"]')?.textContent ?? ""),
  null,
  { timeout: 15000 },
).catch(() => {});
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
await waitFrames(2);
d.check(await changeBtn.isDisabled(),
  "THE CONTROL — Change is disabled with an empty replacement (a STATE, so no feature has to stay unbuilt for this probe to mean something)");

/* ── Change actually edits the markup ─────────────────────────────────────── */

if (hasSuggestion) await suggestion.click();
await d.page.waitForFunction(
  () => {
    const b = [...document.querySelectorAll("button")].find((x) => /^Change$/.test(x.textContent?.trim() ?? ""));
    return !!b && !b.disabled;
  },
  null,
  { timeout: 5000 },
).catch(() => {});
await changeBtn.click();
await waitFrames(3);

await d.page.getByRole("button", { name: /^(Close|Cancel)$/ }).last().click();
await d.page.getByRole("dialog", { name: /Check Spelling/ }).waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
d.check((await d.page.getByRole("dialog", { name: /Check Spelling/ }).count()) === 0, "the dialog closed");

await d.doubleClickCanonical(160, 620);
const reopened = d.page.locator("textarea.text-editor-overlay");
await reopened.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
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
  await d.page.locator('[role="menu"] [role="menuitem"], .context-menu button').first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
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
  await waitFrames(4);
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
  await d.page.waitForFunction(
    () => [...document.querySelectorAll(".pnl-wrap")].some((w) => /Forms/.test(w.querySelector(".pnl-title")?.textContent ?? "")),
    null,
    { timeout: 5000 },
  ).catch(() => {});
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
  await d.page.waitForFunction(
    () => {
      const p = [...document.querySelectorAll(".pnl-wrap")].find((w) => /Forms/.test(w.querySelector(".pnl-title")?.textContent ?? ""));
      const cnt = Number.parseInt(p?.querySelector(".pnl-count")?.textContent ?? "0", 10);
      return cnt >= 1;
    },
    null,
    { timeout: 10000 },
  );
}

/* Learn the field's generated name from a §603 export. */
d.check(await openPanelMenu(), "the menu opened with a field present");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen");
await d.page.waitForFunction(
  () => (window.__files ?? []).some((x) => /\.fdf$/.test(x.name) && !!x.text),
  null,
  { timeout: 10000 },
).catch(() => {});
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
  await waitFrames(8);
  await d.page.waitForFunction(
    (ty) => {
      const p = [...document.querySelectorAll(".pnl-wrap")].find((w) => /Forms/.test(w.querySelector(".pnl-title")?.textContent ?? ""));
      if (!p) return false;
      if ((p.textContent ?? "").includes(ty)) return true;
      return [...p.querySelectorAll("input, textarea")].some((el) => (el.value ?? "").includes(ty));
    },
    TYPO,
    { timeout: 10000 },
  ).catch(() => {});
}

/* ── the walker must now offer the FIELD's mistake ────────────────────────── */

await d.page.getByRole("button", { name: "Document", exact: true }).click();
await d.page.getByRole("menuitem", { name: /Check Spelling/ }).waitFor({ state: "visible", timeout: 5000 });
await d.page.getByRole("menuitem", { name: /Check Spelling/ }).click();

const dlg = d.page.getByRole("dialog", { name: /Check Spelling/ });
await dlg.waitFor({ state: "visible", timeout: 15000 });
let seen = "";
let corrected = false;
for (let i = 0; i < 8; i++) {
  const t = await dlg.innerText().catch(() => "");
  seen += t;
  if (/Concrte/.test(t)) {
    await dlg.locator("input").fill("Concrete");
    await d.page.getByRole("button", { name: /^Change$/ }).click();
    corrected = true;
    await d.page.waitForFunction(
      () => /will be written when you close/i.test(document.querySelector('[role="dialog"][aria-label="Check Spelling"]')?.textContent ?? ""),
      null,
      { timeout: 5000 },
    ).catch(() => {});
    break;
  }
  const ignore = d.page.getByRole("button", { name: /^Ignore$/ });
  if (!(await ignore.count())) break;
  await ignore.click();
  await waitFrames(3);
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
await dlg.waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
await d.page.waitForFunction(
  () => {
    const p = [...document.querySelectorAll(".pnl-wrap")].find((w) => /Forms/.test(w.querySelector(".pnl-title")?.textContent ?? ""));
    if (!p) return false;
    if ((p.textContent ?? "").includes("Concrete")) return true;
    return [...p.querySelectorAll("input, textarea")].some((el) => (el.value ?? "").includes("Concrete"));
  },
  null,
  { timeout: 10000 },
).catch(() => {});

/**
 * ⚠ The oracle is a fresh §603 EXPORT — the document's own bytes, read back
 * through a path that knows nothing about spell checking. Re-running Check
 * Spelling would be the checker confirming its own correction.
 */
await d.page.evaluate(() => { window.__files = []; });
await ensureForms("the Forms panel is still on screen for the re-export");
d.check(await openPanelMenu(), "the menu opened for the re-export");
d.check(await chooseRow("Export Data \\(FDF\\)"), "Export Data (FDF) was chosen again");
await d.page.waitForFunction(
  () => (window.__files ?? []).some((x) => /\.fdf$/.test(x.name) && !!x.text),
  null,
  { timeout: 10000 },
).catch(() => {});
const after = (await files()).find((x) => /\.fdf$/.test(x.name))?.text ?? "";
d.check(/Concrete/.test(after), `the batch reached the document's bytes (${after.slice(0, 0) || "FDF re-read"})`);
d.check(!/Concrte(?!e)/.test(after), "…and the misspelling is gone from them");


process.exit(await d.report("§356/§358 Check Spelling — markups and form fields"));
