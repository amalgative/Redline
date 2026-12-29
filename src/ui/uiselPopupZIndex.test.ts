import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * ⚠⚠ **A DROPDOWN OPENED ON PURPOSE MUST NOT PAINT UNDER ANYTHING.**
 *
 * `Select` portals its list to `document.body`, so it competes in the ROOT
 * stacking context with whatever opened it. `.uisel-popup` was **300**, and this
 * app's `.tooltip` is **9000** — so a list the user opened deliberately rendered
 * beneath a hover hint. `4a4396d` raised the popup to 10000 and nothing here
 * guarded the new number.
 *
 * ## ⚠⚠ THE REASON WRITTEN HERE IS THIS REPO'S, NOT DRAFT'S
 *
 * Ported from `amalgative_draft`'s `uiselPopupOutstacksTheGate.test.ts` after
 * Draft 49 flagged that `4a4396d`'s commit message — *"its gate has a language
 * chooser for the same reason Draft's does"* — **is not true of Redline**.
 * Verified 2026-08-29: `main.tsx` renders `<LicenseGate host={redlineHost}>`
 * with **no `languageChooser` prop**, the prop is optional and rendered only
 * `{languageChooser && …}`, and the vendored `LicenseGate.tsx` says it outright:
 * *"Redline and Sequence pass nothing and render nothing."* Only Draft passes
 * one.
 *
 * So the two halves have **different status in this repo**, and the tests below
 * say which is which rather than inheriting a sibling's framing:
 *
 * - **`.tooltip` — LIVE.** This is the defect `4a4396d` actually fixed here.
 * - **`.lic-overlay` — LATENT.** Real the day Redline gains a gate chooser,
 *   which is roughly the day it gains an i18n layer. Guarded anyway, because a
 *   latent defect that nothing pins becomes a live one silently.
 *
 * ## ⚠ Why a test that reads CSS
 *
 * There is no DOM environment in `npm test`, so nothing can render and measure.
 * What CAN be checked is the root cause: **two stylesheets choosing z-indexes
 * with no shared scale.** One is ours (`theme/tokens.css`); the other is
 * **VENDORED** (`licensing/ui/licensing.css`) and moves without us — every
 * banner in it forbids editing it here. Reading both and comparing is the only
 * check that fails when either side moves.
 *
 * ⚠ A shared token would make this unnecessary and is the better fix. It was not
 * taken because the gate's value lives in the vendored module, so the token has
 * to be readable from there — a change to the shared licence hub, not to this
 * repo. Recorded so the reason is not re-derived.
 */

/**
 * ⚠⚠ **COMMENTS STRIPPED FIRST — and this repo has paid for that twice.**
 *
 * The `.uisel-popup` rule carries a comment that QUOTES the gate's `9999` while
 * explaining why the number moved, so a scanner reading raw text reports the
 * popup as 9999 and fails a correct fix. Draft's first draft did exactly that.
 * ⚠ Two guards written here on 2026-08-28 hit the same trap — one matched the
 * prose quoting `() => {}`, the other the prose quoting Tauri's `destroy()`.
 * **A guard against a defect sits next to a comment naming that defect, so the
 * better the documentation the more likely this fires.** The fixture below
 * proves the stripper works; without it this file could pass by measuring prose.
 */
const stripComments = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, "");

function zIndexOf(rawCss: string, selector: string): number {
  const css = stripComments(rawCss);
  const at = css.indexOf(`${selector} {`);
  assert.notEqual(at, -1, `${selector} is gone — this guard is aimed at nothing`);
  const block = css.slice(at, css.indexOf("}", at));
  const m = /z-index:\s*(-?\d+)/.exec(block);
  assert.notEqual(m, null, `${selector} no longer declares a z-index`);
  return Number(m![1]);
}

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const TOKENS = read("../theme/tokens.css");
const GATE_CSS = read("../licensing/ui/licensing.css");

test("⚠⚠ the reader is not fooled by a z-index quoted in a COMMENT", () => {
  // The exact shape that broke Draft's first draft: prose naming another
  // layer's number, inside the rule being measured.
  const fixture = `
      .thing {
        /* ⚠ It was z-index: 300, and the gate is z-index: 9999. */
        z-index: 10000;
      }`;
  assert.equal(zIndexOf(fixture, ".thing"), 10000, "the comment stripper is not working");
});

test("⚠ both stylesheets are actually being read", () => {
  assert.ok(TOKENS.length > 1000, "tokens.css read as nothing");
  assert.ok(GATE_CSS.length > 500, "licensing.css read as nothing");
  assert.match(GATE_CSS, /position:\s*fixed/, "the gate is no longer a full-bleed overlay");
});

test("⛔ LIVE: .uisel-popup out-stacks .tooltip — a menu you opened beats a hover hint", () => {
  const popup = zIndexOf(TOKENS, ".uisel-popup");
  const tip = zIndexOf(TOKENS, ".tooltip");
  assert.ok(
    popup > tip,
    `.uisel-popup is ${popup} and .tooltip is ${tip}. A dropdown the user opened DELIBERATELY ` +
      "renders beneath a hover hint. This is the half of 4a4396d that was live in this repo — " +
      "the gate half was not, because Redline's gate has no language chooser.",
  );
});

test("⚠ LATENT: .uisel-popup out-stacks the licence gate overlay", () => {
  const popup = zIndexOf(TOKENS, ".uisel-popup");
  const gate = zIndexOf(GATE_CSS, ".lic-overlay");
  assert.ok(
    popup > gate,
    `.uisel-popup is ${popup} and .lic-overlay is ${gate}. The gate is an OPAQUE full-bleed ` +
      "overlay, so a Select opened on it would paint entirely behind it. ⚠ Latent in THIS repo " +
      "today — `main.tsx` passes no `languageChooser`, so the gate renders no dropdown — and it " +
      "goes live the day Redline gains one, which is roughly when it gains an i18n layer.",
  );
});

/**
 * ⚠ The gate's number is VENDORED and moves without us. If it ever rises above
 * the popup's, this fails here rather than in a screenshot nobody takes — and
 * the fix belongs upstream in the licence hub, not in this repo.
 */
test("⚠ the vendored gate's own value is where we think, so an upstream change is FELT", () => {
  assert.equal(
    zIndexOf(GATE_CSS, ".lic-overlay"),
    9999,
    "the vendored licence gate changed its z-index. Re-check the two tests above and fix it " +
      "UPSTREAM — `src/licensing/` is vendored and every banner in it forbids editing here.",
  );
});

/* -- the inline-style hole, found 2026-08-29 ------------------------------- */

/**
 * ⚠⚠ **THIS FILE WAS GREEN WHILE THE CONTEXT MENU SAT AT 321.**
 *
 * `ContextMenu.tsx` carried `className="uisel-popup context-menu"` — the class
 * whose whole documented purpose is 10000 — **and an inline `zIndex: 321`**.
 * An inline style beats a class, so the element painted at 321 and the class was
 * dead on it. Everything above reads STYLESHEETS, and an inline style is not in
 * one, so the guard stayed green about the very element it most looked like it
 * covered. **A guard blind in the direction it is pointed is worse than none:
 * it answers the question people stop asking.**
 *
 * ⚠ Found by the Draft session, which surveyed all five Amalgative apps and
 * fixed its own. ⚠ **Its severity does not transfer unexamined.** Measured here:
 * the only things above 321 a context menu can meet are `.tooltip` (9000), the
 * gate (9999, modal) and `.uisel-popup` (10000) — and Redline's `Tooltip` hides
 * on `mousedown`, `mouseleave` and `blur`, so the collision needs a
 * focus-shown tooltip plus a right-click that does not blur it. Narrow here,
 * routine in Draft. **What is unambiguous in both is the dead class**, and that
 * is what these tests are about.
 *
 * ⚠ `elementFromPoint` would have said there was no problem — `.tooltip` is
 * `pointer-events: none`, so it answers "what receives the pointer", not "what
 * is painted". Draft nearly filed it absent on that basis. Both elements
 * `createPortal` to `document.body`, so there is no ancestor chain at all and
 * the raw numbers decide.
 */

/**
 * ⚠⚠ **EVERY component that opts into `.uisel-popup`, not just the one that was
 * wrong.** The first version of this assertion read `ContextMenu.tsx` alone —
 * which is the same defect one step out: a NEW component given the class and an
 * inline `zIndex` would have sailed straight through the guard written to catch
 * exactly that. Generalised on Draft's reasoning after it closed the class in
 * its own tree and said so. **The mutant a file-scoped check cannot kill is a
 * DIFFERENT file carrying the class**, and there is one below.
 *
 * ⚠⚠ **It must match components that APPLY the class, not ones that MENTION it.**
 * The first sweep tested for the bare string and pulled in `FileChooser.tsx`,
 * which only does `document.querySelector(".uisel-popup")` — it sets no such
 * class, so an inline `zIndex` there is perfectly legitimate and would have been
 * refused. **A guard that is red on correct code gets deleted, and takes the
 * real check with it.** Caught by this file's own mutation run.
 *
 * ⚠ Three files apply it today: `ContextMenu`, `Select`, `SizeSelect`.
 * ⚠⚠ `Select.tsx` and `SizeSelect.tsx` are held BYTE-IDENTICAL to Draft's by
 * `ui/common/portableDrift.test.ts`, so if this ever fires on one of them **the
 * fix is in Draft, not here** — do not edit our copy to satisfy this test, which
 * is the standing rule for every byte-identity gate in this repo.
 */

/** `className="… uisel-popup …"` or `className={… "uisel-popup" …}` — APPLIED. */
const APPLIES_POPUP = /className=(?:"[^"]*uisel-popup|\{[^}]*uisel-popup)/;
const SRC_ROOT = fileURLToPath(new URL("..", import.meta.url));

function sourcesUsingPopup(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "generated") walk(p);
      } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
        const raw = readFileSync(p, "utf8");
        if (APPLIES_POPUP.test(raw)) out.push({ path: relative(SRC_ROOT, p), text: raw });
      }
    }
  };
  walk(SRC_ROOT);
  return out;
}

test("⛔ the context menu out-stacks the tooltip, the gate AND the select popup", () => {
  const menu = zIndexOf(TOKENS, ".uisel-popup.context-menu");
  const tip = zIndexOf(TOKENS, ".tooltip");
  const popup = zIndexOf(TOKENS, ".uisel-popup");
  const gate = zIndexOf(GATE_CSS, ".lic-overlay");
  assert.ok(menu > tip, `.context-menu is ${menu}, .tooltip is ${tip}`);
  assert.ok(menu > gate, `.context-menu is ${menu}, .lic-overlay is ${gate}`);
  assert.ok(
    menu > popup,
    `.context-menu is ${menu} and .uisel-popup is ${popup}. ⚠ STRICTLY above, not equal: among ` +
      "equal z-indexes DOM order decides, and nobody decided that. Draft and Sequence picked " +
      "10001/10002 independently.",
  );
});

test("⚠ the menu's backdrop sits under the menu it belongs to", () => {
  const back = zIndexOf(TOKENS, ".context-menu-backdrop");
  const menu = zIndexOf(TOKENS, ".uisel-popup.context-menu");
  assert.ok(back < menu, `backdrop ${back} must be under its menu ${menu}, or it eats every click`);
  assert.ok(
    back > zIndexOf(TOKENS, ".uisel-popup"),
    "the backdrop must also cover a Select popup, or a click-away lands on stale UI",
  );
});

test("⚠⚠ NO inline zIndex on anything carrying .uisel-popup — the hole this file had", () => {
  /**
   * The assertion that would have caught the original. It is deliberately about
   * the MECHANISM (an inline style silently overriding the class) rather than
   * about the number 321, so it still fires if somebody reintroduces the pattern
   * with a different value.
   *
   * ⚠ Comments stripped first — the block above this one quotes `zIndex: 321`
   * while explaining it, which is exactly the trap this repo has hit three times.
   */
  const files = sourcesUsingPopup();
  // A sweep that finds nothing passes for ever. Three apply the class today.
  assert.ok(files.length >= 3, `only ${files.length} files APPLY .uisel-popup — the sweep is not reading src/`);

  const offenders = files
    .map((f) => ({ ...f, src: f.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "") }))
    .filter((f) => /zIndex/.test(f.src))
    .map((f) => f.path);

  assert.deepEqual(
    offenders,
    [],
    "these carry .uisel-popup AND set an inline zIndex. An inline style BEATS the class, so the " +
      "element silently leaves the scale this file guards and every test above goes on passing. " +
      "Put the value in tokens.css where it can be read. ⚠ If the file is Select.tsx or " +
      "SizeSelect.tsx, they are byte-identical to Draft's under portableDrift — fix it THERE.",
  );

  assert.ok(
    files.some((f) => /className="uisel-popup context-menu"/.test(f.text)),
    "the context menu no longer opts into .uisel-popup — if that is deliberate, the tests above " +
      "are aimed at nothing and this file needs rewriting, not deleting",
  );
});

const APPLIES_COLORFIELD_POP = /className=(?:"[^"]*colorfield-pop|\{[^}]*colorfield-pop)/;

function sourcesUsingColorFieldPopup(): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules" && e.name !== "generated") walk(p);
      } else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) {
        const raw = readFileSync(p, "utf8");
        if (APPLIES_COLORFIELD_POP.test(raw)) out.push({ path: relative(SRC_ROOT, p), text: raw });
      }
    }
  };
  walk(SRC_ROOT);
  return out;
}

test("⛔ LIVE: .colorfield-pop out-stacks modals, inline text editor, tooltip, and licence gate", () => {
  const cf = zIndexOf(TOKENS, ".colorfield-pop");
  const modal = zIndexOf(TOKENS, ".modal-backdrop");
  const inlineEditor = zIndexOf(TOKENS, ".text-editor-overlay");
  const tip = zIndexOf(TOKENS, ".tooltip");
  const gate = zIndexOf(GATE_CSS, ".lic-overlay");
  const menuBack = zIndexOf(TOKENS, ".context-menu-backdrop");
  const menu = zIndexOf(TOKENS, ".uisel-popup.context-menu");

  assert.ok(cf > modal, `.colorfield-pop is ${cf}, .modal-backdrop is ${modal}`);
  assert.ok(cf > inlineEditor, `.colorfield-pop is ${cf}, .text-editor-overlay is ${inlineEditor}`);
  assert.ok(cf > tip, `.colorfield-pop is ${cf}, .tooltip is ${tip}`);
  assert.ok(cf > gate, `.colorfield-pop is ${cf}, .lic-overlay is ${gate}`);
  assert.ok(cf < menuBack, `.colorfield-pop is ${cf}, .context-menu-backdrop is ${menuBack}`);
  assert.ok(cf < menu, `.colorfield-pop is ${cf}, .uisel-popup.context-menu is ${menu}`);
});

test("⚠ NO inline zIndex on anything carrying .colorfield-pop", () => {
  const files = sourcesUsingColorFieldPopup();
  assert.ok(files.length >= 1, `only ${files.length} files APPLY .colorfield-pop — the sweep is not reading src/`);

  const offenders = files
    .map((f) => ({ ...f, src: f.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "") }))
    .filter((f) => /zIndex/.test(f.src))
    .map((f) => f.path);

  assert.deepEqual(
    offenders,
    [],
    "these carry .colorfield-pop AND set an inline zIndex. Keep the stacking value in tokens.css.",
  );
});
