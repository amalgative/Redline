import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/**
 * **Every class name a component renders must resolve to a rule.**
 *
 * ## Why this guard exists
 *
 * `SpellCheckDialog` shipped on 2026-08-26 using eight invented class names —
 * `dlg-backdrop`, `dlg`, `dlg-title`, `dlg-note`, `dlg-field`, `dlg-actions`,
 * `spell-word`, `spell-suggestions` — **not one of which is defined anywhere.**
 * It typechecked. Its logic was unit-tested green. It would have rendered as
 * unstyled inline content with no backdrop and no modal layering.
 *
 * ⚠⚠ **This is the one defect family the repo had NO gate for.** `tsc` does not
 * know about CSS, the tests do not render, and the bundle audit weighs bytes. A
 * component can be completely correct and completely unstyled, and every gate
 * stays green — which is exactly what happened.
 *
 * ## ⚠ Comments are stripped first, and that is not tidiness
 *
 * `ApprovalDialog` and `AiPanel` both contain prose saying *"the obvious
 * `className="pnl-pre"` exists nowhere in tokens.css"* — a correct note about a
 * class deliberately NOT used. A scanner that reads comments counts those as
 * usage and reports three phantom findings, which is how the first run of this
 * sweep produced 23 instead of 20. *A scan for a string is a scan for a
 * spelling*, and a comment is not code.
 *
 * ## What this does NOT check
 *
 * Only literal `className="…"`. A `className={…}` expression — template
 * literals, conditionals, computed names — is invisible here. ⚠ So a green run
 * means "no literal class is undefined", not "every class resolves". The
 * dynamic ones are where `props-toggle${on ? " on" : ""}` lives, and those
 * would need evaluating rather than reading.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CSS = [
  "src/theme/tokens.css",
  "src/licensing/ui/licensing.css",
  // ⚠ Imported by `main.tsx`, so its classes are as real as ours at runtime.
  "node_modules/dockview-react/dist/styles/dockview.css",
];

/**
 * ⚠⚠ **THE DEFINITION SIDE MUST STRIP COMMENTS TOO, AND FOR ONE SESSION IT DID
 * NOT.** This function read the stylesheet RAW while the usage side below was
 * carefully stripped — so a class named `.like-this` anywhere in a CSS COMMENT
 * counted as DEFINED, and the guard went green over markup that renders
 * nothing. The header above argues at length that a comment is not code; half
 * the file did not do it.
 *
 * ⚠ **Proved, not argued** (2026-08-29): delete `.menubar-error`'s entire rule
 * from `tokens.css`, leave the comments that mention it, and the class stays
 * "defined" while `MenuBar.tsx` renders it four times. This test passed. It now
 * fails.
 *
 * ⚠ Found by Amalgative Sequence hitting it first — their guard was green over a
 * DELETED `.btn-primary` for exactly this reason — and relayed by Draft 50. This
 * repo escaped by luck alone: its comments happen to write `` `btn-primary` ``
 * without a leading dot, so the string the scanner wanted was never there.
 * **Luck is not a guard.**
 */
function definedClasses(): Set<string> {
  const out = new Set<string>();
  for (const rel of CSS) {
    const text = stripComments(readFileSync(join(ROOT, rel), "utf8"));
    for (const m of text.matchAll(/\.([a-zA-Z][\w-]*)/g)) out.add(m[1]);
  }
  return out;
}

/** ⚠ See the header: a comment mentioning a class name is not a use of it. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/^\s*\*.*$/gm, "");
}

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...tsxFiles(p));
    else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
}

function usedClasses(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const file of tsxFiles(join(ROOT, "src"))) {
    const src = stripComments(readFileSync(file, "utf8"));
    for (const m of src.matchAll(/className="([^"{}]+)"/g)) {
      for (const tok of m[1].split(/\s+/).filter(Boolean)) {
        const at = out.get(tok) ?? [];
        at.push(file.slice(ROOT.length));
        out.set(tok, at);
      }
    }
  }
  return out;
}

test("⚠⚠ every literal className resolves to a CSS rule", () => {
  const defined = definedClasses();
  const used = usedClasses();

  // Non-vacuous: a walk that found nothing, or a stylesheet parse that found
  // everything, would make the comparison below pass while measuring nothing.
  assert.ok(used.size > 200, `only ${used.size} class tokens found — the walk missed the components`);
  assert.ok(defined.size > 300, `only ${defined.size} classes parsed — the stylesheet parse failed`);
  assert.ok(!defined.has("dlg-backdrop"), "control: an invented class must not appear defined");

  const missing = [...used.entries()]
    .filter(([c]) => !defined.has(c))
    .map(([c, files]) => `${c}  (${[...new Set(files)].join(", ")})`)
    .sort();

  assert.deepEqual(
    missing,
    [],
    "these class names are rendered but styled by nothing — either add the rule or " +
      "remove the class. A className that styles nothing and addresses nothing is dead markup.",
  );
});
