import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * **No two glyphs may be the same picture.**
 *
 * ## ⚠⚠⚠ THE DEFECT THIS EXISTS FOR, AND IT SHIPPED
 *
 * `dimension` (Draw ▸ Dimension) and `lengthdim` (Measure ▸ Length Dimension)
 * carried **byte-identical path data** — the same `d` string, character for
 * character. Two tools, one picture, in the toolbar, for as long as both have
 * existed. Reported by the owner on 2026-09-10 after looking at a contact sheet of
 * all 73 glyphs; **no gate had ever looked.**
 *
 * ⚠⚠ **AND `toolList.test.ts` PASSED OVER IT, WHILE ITS TITLE CLAIMED
 * OTHERWISE.** That test is called *"every ENABLED tool has its own icon"* and
 * asserts only that the tool's id is a KEY in `PATHS`. Both keys existed, so
 * both passed. **The title promised distinctness; the assertion checked
 * presence.** That is the same family as this repo's substring-matcher and
 * skip-condition findings: a guard that answers a narrower question than the one
 * its name implies, and reads green either way.
 *
 * ⚠ It is not merely a tidiness rule. A toolbar is scanned, not read: two tools
 * wearing one glyph means the wrong one gets clicked, and the user's only
 * recourse is to hover every button in turn.
 *
 * ## What it compares, and why NORMALISED rather than raw
 *
 * Comments, whitespace and the `{...STROKE}` spread are stripped, so two glyphs
 * that differ only in how they are written still count as different pictures —
 * and two that differ only in a comment count as the SAME one, which is the
 * point. It compares GEOMETRY.
 *
 * ⚠⚠ **What it cannot see, said plainly: two glyphs that look alike without
 * being identical.** `polygon` and `perimeter` were both bare pentagons at
 * different sizes — indistinguishable on screen, and no exact-match test would
 * ever have said so. That is what the second test below is for, and it is a
 * heuristic rather than a proof: same element types, same vertex count, same
 * path commands. It caught three real pairs. **A pair that slips past both is
 * still possible; a human looking at a contact sheet remains the instrument of
 * record for "looks alike".**
 */

const SRC = readFileSync(fileURLToPath(new URL("./icons.tsx", import.meta.url)), "utf8");

/** The three glyph tables, by the name of the `const` that holds them. */
const TABLES = ["const PATHS", "const PANEL_PATHS", "const VIEW_PATHS"] as const;

/**
 * Every glyph in one table, keyed by icon id.
 *
 * ⚠⚠ **QUOTED KEYS TOO — `"stamp-collection"`, not just `toolbox`.** The first
 * scan of this file used `/^ {2}([a-zA-Z0-9_]+):/` and silently skipped all five
 * hyphenated panel ids, reporting 68 glyphs where there are 73. Nothing said so;
 * the count simply came out lower, which is exactly how a scan reports a clean
 * result over a set it never looked at. ⚠ The count is asserted below for that
 * reason.
 */
function parseTable(constName: string): Map<string, string> {
  const at = SRC.indexOf(constName);
  assert.notEqual(at, -1, `${constName} not found in icons.tsx — this test is measuring nothing`);
  const body = SRC.slice(at, SRC.indexOf("\n};", at));
  const out = new Map<string, string>();
  let key: string | null = null;
  let buf: string[] = [];
  for (const line of body.split("\n").slice(1)) {
    const m = /^ {2}(?:"([^"]+)"|([A-Za-z0-9_]+)): (.*)$/.exec(line);
    if (m) {
      if (key) out.set(key, buf.join("\n"));
      key = m[1] ?? m[2]!;
      buf = [m[3]!];
    } else if (key) {
      buf.push(line);
    }
  }
  if (key) out.set(key, buf.join("\n"));
  return out;
}

/** Geometry only: comments, whitespace and the STROKE spread removed. */
function geometry(jsx: string): string {
  return jsx
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\.\.\.STROKE\}/g, "")
    .split(/\s+/)
    .join(" ")
    .replace(/,\s*$/, "")
    .trim();
}

/** Every glyph across all three tables, keyed `table:id`. */
function allGlyphs(): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of TABLES) {
    const label = t.replace("const ", "").replace("_PATHS", "").toLowerCase();
    for (const [k, v] of parseTable(t)) out.set(`${label}:${k}`, geometry(v));
  }
  return out;
}

test("⚠ the parse actually reads icons.tsx — a scan that found nothing would pass every test below", () => {
  const g = allGlyphs();
  assert.ok(g.size >= 70, `only ${g.size} glyphs parsed — the parse broke, not the icons`);
  assert.ok(g.has("paths:select"), "the parse did not find `select`, so it is not reading PATHS");
  assert.ok(g.has("panel:toolbox"), "the parse did not find the Takeoff Hanger's glyph");
  /**
   * ⚠⚠ The quoted-key control, pinned to the exact miss that caused it: the
   * first version of this scan skipped every hyphenated id and reported five
   * fewer glyphs than exist, with no error.
   */
  assert.ok(
    g.has("panel:stamp-collection"),
    "the parse skipped a QUOTED key — it is reading only bare identifiers, and five panel glyphs are invisible to it",
  );
  for (const [k, v] of g) assert.notEqual(v, "", `${k} parsed as empty geometry`);
});

/**
 * ⚠⚠⚠ **THE ASSERTION THIS FILE EXISTS FOR.**
 *
 * Grouped rather than reported one pair at a time, because the defect it caught
 * was systematic: three Draw tools and their Measure twins, each twin drawn as a
 * copy of the shape it measures. A failure that named one pair would have been
 * fixed as one doodle.
 */
test("⚠⚠⚠ no two glyphs are the SAME PICTURE — `dimension` and `lengthdim` were, byte for byte", () => {
  const byGeometry = new Map<string, string[]>();
  for (const [id, geo] of allGlyphs()) {
    const seen = byGeometry.get(geo);
    if (seen) seen.push(id);
    else byGeometry.set(geo, [id]);
  }
  const duplicates = [...byGeometry.values()].filter((ids) => ids.length > 1).map((ids) => ids.join(" == "));
  assert.deepEqual(
    duplicates,
    [],
    "two icons render the identical picture. A toolbar is scanned, not read: the wrong button gets clicked and " +
      "hovering every one is the only recourse. Draw one of them differently — and if they are the same CONCEPT, " +
      "the duplicate id is what should go.",
  );
});

/**
 * ⚠⚠ **A HEURISTIC, AND LABELLED AS ONE.** Identical geometry is provable;
 * "looks alike" is not. This approximates it — same element types, same vertex
 * count, same path commands — which is what made `polygon` and `perimeter` (two
 * bare pentagons at different sizes) a measurable finding rather than an
 * opinion.
 *
 * ⚠ It has FALSE POSITIVES by construction, so it carries an explicit
 * allow-list rather than being weakened. Each entry is a decision somebody made,
 * with the reason attached — the shape this repo uses everywhere else.
 */
const LOOKALIKE_OK: Record<string, string> = {
  // ⚠ Keys are the two ids SORTED — see the pair construction below.
  "paths:text ~ paths:textselect":
    "Both are 9-coordinate paths, and they are DELIBERATELY a pair: Text is a serif `T`, Text Select the `I`-beam " +
    "cursor over it. They sit next to each other, they mean related things, and the crossbar is the difference a " +
    "reader actually uses. Checked on the 2026-09-10 contact sheet at 48px and at 24px.",
  "paths:rectangle ~ view:pageSingle":
    "Both a single `<rect>`, and they are in DIFFERENT TABLES — a draw tool in the toolbar and a page-layout " +
    "control in the view bar. They are never on screen within reach of each other, and a rectangle is the honest " +
    "picture for both. Reviewed 2026-09-10.",
};

test("⚠⚠ no two glyphs share a SILHOUETTE — the check that caught polygon ~ perimeter", () => {
  const glyphs = [...allGlyphs()];
  const signature = (geo: string) => {
    const els = [...geo.matchAll(/<(\w+)/g)].map((m) => m[1]).join(">");
    const coords = (geo.match(/-?\d+(?:\.\d+)?/g) ?? []).length;
    const cmds = [...new Set(geo.replace(/<\w+|\w+=|"/g, "").match(/[A-Za-z](?=[\s\-0-9])/g) ?? [])].sort().join("");
    return `${els}|${coords}|${cmds}`;
  };
  const hits: string[] = [];
  for (let i = 0; i < glyphs.length; i++) {
    for (let j = i + 1; j < glyphs.length; j++) {
      const [a, ga] = glyphs[i]!;
      const [b, gb] = glyphs[j]!;
      if (ga === gb) continue; // the exact-duplicate test above owns this case
      const sa = signature(ga);
      if (sa !== signature(gb)) continue;
      if (Number(sa.split("|")[1]) < 4) continue; // too few points to mean anything
      /**
       * ⚠ SORTED, so the key does not depend on declaration order in
       * `icons.tsx`. The first version keyed on iteration order and an
       * allow-list entry written the other way round missed silently — the
       * guard then reported an approved pair as a finding, which is the same
       * "reads exactly like a real hit" failure a wrong matcher always has.
       */
      const pair = [a, b].sort().join(" ~ ");
      if (!(pair in LOOKALIKE_OK)) hits.push(pair);
    }
  }
  assert.deepEqual(
    hits,
    [],
    "two icons have the same silhouette — same elements, same vertex count, same commands. Either draw one of " +
      "them differently, or add it to LOOKALIKE_OK with the reason it is fine.",
  );
});

/**
 * ⚠ `LOOKALIKE_OK` is an allow-list, and this repo has been wrong about two of
 * those before (`PagesPanel.tsx` and `sets.ts`, both removed after hiding real
 * claims). An entry that no longer matches anything is a decision about a pair
 * that has since changed, and it must not sit there vouching for nothing.
 */
test("⚠ the lookalike allow-list cannot rot — an entry matching no pair is a stale entry", () => {
  const ids = new Set(allGlyphs().keys());
  const dead = Object.keys(LOOKALIKE_OK).filter((pair) => {
    const [a, b] = pair.split(" ~ ");
    return !ids.has(a!) || !ids.has(b!);
  });
  assert.deepEqual(dead, [], "these allow-list entries name a glyph that no longer exists — delete them");
  for (const [pair, why] of Object.entries(LOOKALIKE_OK)) {
    assert.ok(why.length > 60, `${pair} needs a real reason, not a label`);
  }
});

/**
 * ⚠⚠ **THE THREE THAT WERE FIXED, PINNED BY WHAT MAKES THEM DIFFERENT.**
 *
 * The tests above would go green again if somebody "simplified" a measure glyph
 * back to a copy of its draw twin in a way that changed the vertex count — the
 * silhouette check would stop matching and nothing would complain. These pin the
 * RULE instead: a measure glyph carries filled vertex nodes, a draw glyph does
 * not, and Length Dimension is the diagonal one.
 */
test("⚠⚠ the measure twins keep what distinguishes them from their draw counterparts", () => {
  const g = allGlyphs();
  const nodes = (id: string) => (g.get(id)!.match(/<circle/g) ?? []).length;

  assert.equal(nodes("paths:polygon"), 0, "Polygon is a DRAW tool — it must not gain vertex nodes");
  assert.equal(nodes("paths:perimeter"), 5, "Perimeter measures a boundary: one node per vertex of the pentagon");
  assert.equal(nodes("paths:polyline"), 0, "Polyline is a DRAW tool");
  assert.equal(nodes("paths:multilength"), 4, "Multi-Length measures each segment: one node per vertex");

  /**
   * ⚠ Length Dimension is the DIAGONAL bone, Dimension the horizontal one. Two
   * glyphs differing by 45° are told apart at 24px; two differing in detail are
   * not. Asserted through the geometry rather than by eye: the horizontal one
   * contains an `h16` run, the diagonal one does not.
   */
  assert.match(g.get("paths:dimension")!, /M4 12h16/, "Dimension is the horizontal bone");
  assert.doesNotMatch(g.get("paths:lengthdim")!, /h16/, "Length Dimension must NOT be the horizontal bone again");
  assert.match(g.get("paths:lengthdim")!, /M5 19L19 5/, "Length Dimension is the diagonal bone");
});
