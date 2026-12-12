import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * An inline `style` must not silently defeat a property its own class declares.
 *
 * ⚠⚠ **THIS CLASS OF DEFECT HAS NOW BEEN FOUND TWICE BY HAND IN ONE DAY**, and
 * both times the element named the class it was ignoring:
 *
 * 1. `ContextMenu.tsx` carried `className="uisel-popup context-menu"` — 10000 —
 *    and an inline `zIndex: 321`. Three orders of magnitude, and the stylesheet
 *    guard could not see it because an inline style is not in a stylesheet.
 * 2. `MenuBar.tsx` overrode `.menubar-error`'s colour inline, justified by a
 *    claim that `tokens.css` was byte-identical with Draft's for its first
 *    ~2 378 lines. **They differ at line 1**, and Draft's own file opens by
 *    warning against exactly that claim.
 *
 * **The defect is the DEAD DECLARATION, not the value.** An element declaring a
 * class and silently overriding part of it gives every future editor a false
 * reading of what governs that element — and a guard that reads only stylesheets
 * agrees with them.
 *
 * ## ⚠⚠ Why this is a REGISTER and not a ban
 *
 * Measured before it was written: **24 elements carry both a `className` and a
 * `style`, and 6 of those overlap.** Most are legitimate — a thumbnail's pixel
 * size is computed at runtime and cannot live in CSS — and three are in PORTABLE
 * files this repo must not edit. **A guard that is red on correct code gets
 * deleted, and takes the real check with it.** So every current instance is
 * listed with what it actually does, and anything NEW fails until somebody
 * decides which it is.
 *
 * ⚠ The register is not an amnesty. Two entries below are recorded as **the
 * class being partly dead**, with the differing values named, so they read as
 * open questions rather than as approved.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SRC = join(HERE, "..");
const TOKENS = join(SRC, "theme", "tokens.css");

/**
 * ⚠⚠ **Comments are blanked, NOT deleted, so line numbers survive.**
 * The first version of this scan deleted them and reported every hit at the
 * wrong line — it pointed at an `<svg>` for a match that was 86 lines further
 * down, and the classification that followed would have been of the wrong code.
 * A scanner whose locations are wrong is worse than one that finds nothing.
 */
const blank = (m: string) => m.replace(/[^\n]/g, " ");
const stripCss = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, blank);
const stripTsx = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\{\/\*[\s\S]*?\*\/\}/g, blank);

const kebab = (s: string) => s.replace(/([A-Z])/g, (m) => "-" + m.toLowerCase());

/** class name → the properties `tokens.css` declares for it. */
/**
 * ⚠⚠ **ONE SELECTOR DOES NOT OWN ONE CLASS, AND THIS FUNCTION ASSUMES IT DOES.**
 * The loop below adds every property to EVERY class the selector names, so
 * `.menubar-error.menubar-notice { color }` credits `color` to BOTH. Measured
 * 2026-08-29, running this function's own logic over `tokens.css`:
 *
 *     menubar-notice declares: color
 *       …and `.menubar-notice` ALONE has no rule of its own
 *
 *     after deleting ONLY the base `.menubar-error` rule:
 *       menubar-error STILL declares: text-decoration, color
 *
 * **Two failure modes, and they point opposite ways.**
 *
 * 1. ⚠ **A false NEGATIVE about this guard.** Anyone mutation-testing it by
 *    deleting one rule for a class gets a green and concludes the guard is
 *    blind — `color` survives via the compound rule and `text-decoration` via
 *    `:hover`. **Mutating a class here means deleting EVERY rule whose selector
 *    names it.** Found by Redline 63 checking their own mutants after I made
 *    the mirror-image error in `classNames.test.ts` — mine claimed a hole that
 *    was not there, this one would deny one that is.
 * 2. ⚠ **A false POSITIVE in the guard itself.** `menubar-notice` is credited
 *    with a property it owns no rule for, so an element carrying ONLY that
 *    class plus an inline colour would be reported as overriding a class that
 *    declares nothing for it. ⛔ **Latent, not live** — measured: every present
 *    use of that class also carries `menubar-error`.
 *
 * ⚠⚠ **NOT "FIXED", DELIBERATELY.** Attributing to both classes is correct for
 * an element that carries both, which is every current use. Re-engineering it
 * for a latent case is the blanket change this repo already has a scar from —
 * the className+style ban that would have been red on a runtime-computed
 * thumbnail size. A documented property with two stated failure modes beats a
 * rewrite whose need nobody measured.
 */
function declaredProps(): Map<string, Set<string>> {
  const css = stripCss(readFileSync(TOKENS, "utf8"));
  const out = new Map<string, Set<string>>();
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1]!.trim().split("\n").pop()!.trim();
    const props = [...m[2]!.matchAll(/([a-z-]+)\s*:/g)].map((p) => p[1]!);
    for (const c of [...sel.matchAll(/\.([A-Za-z0-9_-]+)/g)].map((x) => x[1]!)) {
      const set = out.get(c) ?? new Set<string>();
      props.forEach((p) => set.add(p));
      out.set(c, set);
    }
  }
  return out;
}

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...tsxFiles(p));
    else if (e.name.endsWith(".tsx") && !e.name.includes(".test.")) out.push(p);
  }
  return out;
}

interface Clash {
  where: string;
  cls: string;
  props: string[];
}

/**
 * ⚠ `className="…"` followed by `style={{…}}` with no `<` between them, which is
 * what keeps the pair on ONE element. Verified on a real match rather than
 * assumed: the gap for `page-thumb` is `"\n      "` and nothing else.
 * ⚠ It reads static `className="…"` only. A computed `className={…}` is invisible
 * here and is a stated limit, not a covered case.
 */
function clashes(): Clash[] {
  const decl = declaredProps();
  const out: Clash[] = [];
  for (const file of tsxFiles(SRC)) {
    const t = stripTsx(readFileSync(file, "utf8"));
    for (const m of t.matchAll(/className="([^"]+)"([\s\S]{0,400}?)style=\{\{([^}]*)\}\}/g)) {
      if (m[2]!.includes("<")) continue;
      const inline = new Set([...m[3]!.matchAll(/([A-Za-z]+)\s*:/g)].map((p) => kebab(p[1]!)));
      for (const cls of m[1]!.split(/\s+/).filter(Boolean)) {
        const hit = [...(decl.get(cls) ?? [])].filter((p) => inline.has(p)).sort();
        if (hit.length) {
          out.push({ where: `${relative(SRC, file)}:${t.slice(0, m.index).split("\n").length}`, cls, props: hit });
        }
      }
    }
  }
  return out;
}

/**
 * Every inline override present on 2026-08-29, with what it ACTUALLY does.
 * Keyed `file:class` — deliberately not by line, which moves.
 */
const REGISTER: Record<string, string> = {
  "common/Fieldset.tsx:menu-chord":
    "⛔ PORTABLE — pinned byte-identical to Draft's by `ui/common/plotDrift.test.ts`. Do NOT edit " +
    "our copy to satisfy this test; that is the standing rule for every byte-identity gate here. " +
    "If it is wrong it is wrong in Draft, and the fix is a commit there.",
  "common/PlotSetupControls.tsx:hint":
    "⛔ PORTABLE (plotDrift). `.hint` declares a colour and the element overrides it with an error " +
    "colour — the same shape as `.menubar-notice`, and the same right answer would be a class. " +
    "Not ours to change.",
  "common/PlotSheetsControl.tsx:hint": "⛔ PORTABLE (plotDrift). Identical to the entry above.",
  "panels/PagesPanel.tsx:page-thumb":
    "✅ LEGITIMATE. `width` and `height` are computed at runtime from the thumbnail scale, so they " +
    "cannot live in a stylesheet. The class supplies everything else. This is the case that makes " +
    "this file a register rather than a ban.",
};

const key = (c: Clash) => `${c.where.replace(/^ui\//, "").replace(/:\d+$/, "")}:${c.cls}`;

test("⚠ the scan is reading both sides", () => {
  const decl = declaredProps();
  assert.ok(decl.size > 200, `only ${decl.size} classes read from tokens.css — the stylesheet is not being parsed`);
  assert.ok(decl.get("menubar-error")?.has("color"), "a known rule is missing — the CSS reader is broken");
  assert.ok(tsxFiles(SRC).length > 50, "the component sweep is not reading src/");
});

test("⚠⚠ every reported LINE actually contains the class it names", () => {
  /**
   * ⚠⚠ The assertion that makes this file's own warning a deliverable rather
   * than a comment. The first version of this scan deleted comments instead of
   * blanking them, so every location was shifted by the length of the comments
   * above it — it pointed at an `<svg>` for a match 86 lines further down, and
   * the classification that followed would have been of the wrong code.
   *
   * Nothing else here would notice: detection works fine on shifted text. Only
   * the human reading the failure is misled, which is the whole value of it.
   */
  const found = clashes();
  /**
   * ⚠⚠ **THIS FLOOR WAS THE LITERAL `5`, AND IT PUNISHED A FIX.** Two entries
   * were resolved on 2026-08-29 — `.struct-tree` and `.spacer`, exactly the two
   * this file recorded as open questions for the owner — and the count fell to
   * 4, so **doing the thing the register asked for turned this test red.** The
   * same class the `degradeSummary` note warns about: a guard a RIGHT
   * implementation fails.
   *
   * ⚠ The floor was never what proves the scan works — `"the scan is reading
   * both sides"` above does that, on the stylesheet and the file sweep. All this
   * needs is that the loop below is not vacuous, so it is tied to the REGISTER,
   * which the staleness test proves is live in the other direction. Resolve an
   * entry, delete it, and the floor drops with it.
   */
  const registered = Object.keys(REGISTER).length;
  assert.ok(registered > 0, "the register is empty, so this test would pass without checking anything");
  assert.ok(
    found.length >= registered,
    `only ${found.length} clashes found for ${registered} registered — the scan is not reading`,
  );
  for (const c of found) {
    const [rel, lineNo] = c.where.split(":");
    const raw = readFileSync(join(SRC, rel!), "utf8").split("\n");
    const line = raw[Number(lineNo) - 1] ?? "";
    assert.ok(
      line.includes(c.cls),
      `${c.where} is reported for .${c.cls}, but that line reads:\n    ${line.trim()}\n` +
        "The locations are shifted — comments are being deleted rather than blanked.",
    );
  }
});

test("⚠⚠ no NEW inline style silently overrides a property its own class declares", () => {
  const unregistered = clashes()
    .filter((c) => !(key(c) in REGISTER))
    .map((c) => `${c.where} — .${c.cls} declares [${c.props.join(", ")}] and the inline style sets them`);
  assert.deepEqual(
    unregistered,
    [],
    "An inline style BEATS the class, so the element leaves the scale the stylesheet defines and " +
      "every guard that reads stylesheets goes on passing. Put the value in tokens.css, or add an " +
      "entry to REGISTER saying what this one actually does.",
  );
});

test("⚠ every REGISTER entry still describes something real", () => {
  // An entry outlives its code and becomes an amnesty for a defect nobody has.
  const live = new Set(clashes().map(key));
  const stale = Object.keys(REGISTER).filter((k) => !live.has(k));
  assert.deepEqual(stale, [], "these registered overrides are gone — delete the entries rather than leaving cover for a future one");
});

test("⚠⚠ a dead-declaration entry stays OPEN until the code changes, not until the wording does", () => {
  /**
   * ⚠ A register entry is not an approval. Resolving one means changing the
   * CODE and deleting the entry — which the staleness test above then requires.
   * What must not happen is the wording quietly softening to "fine" while the
   * class stays dead.
   *
   * ⚠⚠ **This used to name its two instances literally, and BOTH ARE NOW
   * RESOLVED** (2026-08-29): `.struct-tree`'s height became `min(40vh, 24rem)`
   * in `tokens.css` and both inline overrides were deleted. Written literally,
   * this test would now throw on `REGISTER[k]!` being undefined and the obvious
   * repair would be to delete the test — **taking the rule with it**. It is
   * phrased over whatever the register holds instead, so it survives its own
   * instances and is waiting for the next one. Zero matches today is the
   * correct state, not a disabled test — hence the count assertion below.
   */
  const open = Object.entries(REGISTER).filter(([, v]) => /PARTLY DEAD/.test(v));
  for (const [k, v] of open) {
    assert.match(
      v,
      /owner|open question|NOT as approved|not approved/i,
      `${k} says the class is partly dead but reads as settled — an entry that softens its own ` +
        "wording is how a dead declaration becomes permanent",
    );
  }
  assert.equal(
    open.length,
    0,
    `these dead-declaration cases are still open and should be put to the owner: ${open
      .map(([k]) => k)
      .join(", ")}`,
  );
});

test("⚠ the `.spacer` claim the register carried was FALSE, and the measurement is kept", () => {
  /**
   * ⚠⚠ **A REGISTER ENTRY IS A CLAIM AND CAN BE WRONG.** The deleted `spacer`
   * entry stated that inline `flex: 1` (basis `0%`) versus the class's
   * `flex: 1 1 auto` distributed space *"differently. Subtle and real."*
   * **Measured in the running app on 2026-08-29: it did not.** The spacer was
   * 268.9375px and its next sibling's left edge 807.78125px with BOTH — the
   * span is empty, so `basis: auto` resolves to a content size of 0, which is
   * `0%`. The override was a no-op, not a subtle difference.
   *
   * ⚠ Kept as a test rather than a comment because the reasoning is the
   * reusable part: an empty flex spacer cannot tell the two apart, so a future
   * entry making the same claim about one is wrong for the same reason.
   */
  assert.ok(
    !Object.values(REGISTER).some((v) => /`\.spacer`|flex-basis/.test(v)),
    "a `.spacer` flex-basis entry is back — an EMPTY spacer computes identically under `flex: 1` " +
      "and `flex: 1 1 auto`; measure it before recording a difference",
  );
});

test("⚠ the portable files are named as portable, so nobody edits our copy", () => {
  for (const k of Object.keys(REGISTER)) {
    if (!k.startsWith("common/")) continue;
    assert.match(REGISTER[k]!, /PORTABLE/, `${k} is under ui/common and must say so — plotDrift pins it to Draft's copy`);
  }
});

test("⚠⚠ the scan's SCOPE is a decision, not an oversight — no product UI lives outside src/", () => {
  /**
   * ⚠⚠ **Sequence 39 found this class of fault in its own z-index register on
   * 2026-08-29 and told us: the register walked `src/` only, and the repo's
   * ninth forked file sits OUTSIDE it.** Their gap was empty when measured —
   * and, as they put it, **empty and unguarded are different things.** Two
   * guards in two repos with the same scope fault, found within an hour.
   *
   * Measured here the same day: outside `src/` this repo has `index.html`, the
   * `tools/` scripts, `scripts/`, `mcp-server/server.mjs` and the probe suite.
   * `zIndex` and `className` appear ONLY in `tools/canvas-drive/*.mjs`, where
   * they are Playwright SELECTORS reading the running app — scanning those would
   * flag the harness for describing the thing it drives, which is this repo's
   * oldest recorded mistake arriving somewhere new.
   *
   * So the scope is right, and this assertion is what keeps it right: the day a
   * component appears outside `src/`, the guards above stop covering it and
   * nothing else would say so.
   */
  const ROOT = join(SRC, "..");
  const SKIP = new Set(["node_modules", "dist", "target", ".git", "src", "coverage"]);
  const strays: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(tsx|jsx)$/.test(e.name)) strays.push(relative(ROOT, p));
    }
  };
  walk(ROOT);
  assert.deepEqual(
    strays,
    [],
    "a component now lives outside src/, which every guard in this file scans. Widen the sweep, " +
      "or move it back — do not delete this assertion, which is the only thing recording the scope.",
  );
});
