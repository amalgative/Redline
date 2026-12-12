import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../testing/stripComments.ts";

/**
 * **A `DocRuntime` cache set to `null` must mean "the document has none" — never
 * "the read failed".**
 *
 * ## ⚠⚠⚠ THE DEFECT, AND WHY A SWEEP RATHER THAN A UNIT TEST
 *
 * `rt.outline` is an imperative cache on `docRegistry` with **three writers**,
 * and every one of them used to store `null` when the READ failed. From then on,
 * for the rest of the session, `currentOutline`, `bookmark.list`, the Bookmarks
 * panel and whatever the AI was told next all agreed the document had no
 * bookmarks — and `editOutline` edited from `[]` and a save baked an `/Outlines`
 * holding only the new node. `outlineState.ts` was fixed on 2026-09-07; the
 * other two are fixed alongside this file.
 *
 * ⚠⚠ **`docs/CATCH_SITE_AUDIT.md` names `BookmarksPanel.tsx` as the reason its
 * own inventory is a FLOOR**: that `.catch` has a BODY
 * (`.catch(() => { rt.outline = null; bump(); })`), so no pattern keyed on an
 * empty fallback VALUE can see it. A sweep for the ASSIGNMENT can.
 *
 * ⚠ Comments are stripped. Three of the four files involved now carry a doc
 * comment quoting `rt.outline = null` as the thing they stopped doing, and an
 * absence assertion over raw source would fail on its own explanation — which
 * `actions.test.ts` did, one commit ago, eight lines from a comment saying so.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const FILES = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((f) => (f.endsWith(".ts") || f.endsWith(".tsx")) && !f.includes(".test."))
  .sort();

test("the sweep is looking at the right tree", () => {
  assert.ok(FILES.length > 100, `only ${FILES.length} source files under src/`);
  for (const field of ["outline", "pageLabels"]) {
    const seen = FILES.filter((f) => stripComments(readFileSync(ROOT + f, "utf8")).includes(field));
    assert.ok(seen.length >= 4, `only ${seen.length} files mention \`${field}\` — the strip ate them`);
  }
});

/**
 * ⚠ The pattern is the ASSIGNMENT of a literal null, not a `.catch` shape — that
 * is exactly what the audit's grep could not see, because the writers it missed
 * do work in the catch body instead of returning an empty value. A writer that
 * stores a FETCHED value (`rt.pageLabels = labels ?? null`, a document that
 * really has none) is untouched by this.
 *
 * ⚠⚠ **`pageLabels` is here because the sweep FOUND it, not because it was
 * suspected.** `documents/registry.ts` stopped caching failed label reads on
 * 2026-09-07 — and `PagesPanel` and `MarkupsListPanel` were two more writers of
 * the same cache that nobody had listed, so the defect stayed live through both.
 * A poisoned `rt.pageLabels` is read by `export/exportContext.ts` as "no page
 * labels", mapped to `null` per page, and WRITTEN by `bakePageLabels`: on a
 * drawing set that is the sheet numbers, stripped out of the user's own file.
 */
/** What a cached FAILURE costs, per field. ⚠ Required for every tri-state field. */
const WHY: Record<string, string> = {
  outline:
    "every later reader is then told the document has no bookmarks, and `editOutline` editing " +
    "from [] is how a save bakes an /Outlines holding only what was added afterwards",
  pageLabels:
    '`export/exportContext.ts` reads a cached null as "this document has no page labels" and ' +
    "`bakePageLabels` WRITES that — on a drawing set, the sheet numbers, out of the user's file",
};

test("⚠⚠ the tri-state cache list is DERIVED from DocRuntime, and covers all of it", () => {
  /**
   * ⚠⚠⚠ **THE LIST USED TO BE HARDCODED HERE**, holding the two fields that had
   * already bitten us. Nothing connected it to `DocRuntime`, so a third field
   * with the same shape could be added, cached-on-failure by a panel, and this
   * sweep would report clean — **the silent-whitelist shape, in the file written
   * to catch it.**
   *
   * ⚠ Both directions are checked, and the second is the dangerous one:
   * a field that LOSES its `| null` stops being derived, so its sweep silently
   * disappears rather than failing.
   */
  const fields = triStateFields();
  assert.ok(
    fields.length >= 2,
    `only ${fields.length} tri-state field(s) parsed out of DocRuntime — the parse broke, and ` +
      `every sweep below would pass while measuring nothing`,
  );
  const unexplained = fields.filter((f) => !(f in WHY));
  assert.deepEqual(
    unexplained,
    [],
    `${unexplained.join(", ")} is a tri-state cache on DocRuntime with no entry in WHY. Say what ` +
      `a cached FAILURE would cost before adding it — that sentence was never written for ` +
      `pageLabels, and a save stripped the sheet numbers out of a drawing set.`,
  );
  const orphaned = Object.keys(WHY).filter((f) => !fields.includes(f));
  assert.deepEqual(
    orphaned,
    [],
    `${orphaned.join(", ")} has a WHY entry but is no longer a tri-state field on DocRuntime. ` +
      `Either it was renamed, or it lost its \`?\` or its \`| null\` — in which case its sweep ` +
      `has silently stopped running.`,
  );
});

const CACHES = derivedCaches();

/**
 * The tri-state cache fields, **READ OUT OF `DocRuntime`'S DECLARATION** rather
 * than listed here.
 *
 * ## ⚠⚠⚠ THE LIST USED TO BE HARDCODED, WHICH IS THE DEFECT THIS FILE IS ABOUT
 *
 * It held `outline` and `pageLabels` because those were the two that had bitten
 * us. **Nothing connected that list to `DocRuntime`**, so a third field with the
 * same `undefined = not fetched / null = none` shape would have been added,
 * cached-on-failure by some panel, and this sweep would have reported clean —
 * the same silent-whitelist shape as `autosaveWiring.test.ts`'s store list and
 * `batchScope.test.ts`'s dialog-versus-type list, in the file written to catch
 * exactly that.
 *
 * ▶ The SIGNATURE is what makes a field one of these: optional (`?:`, so
 * `undefined` means not fetched) AND nullable (`| null`, so `null` means the
 * document genuinely has none). A field that is only one of the two cannot carry
 * the confusion.
 *
 * ⚠ `WHY` below must have an entry for every derived field, and the test
 * REFUSES if one is missing. Adding a field to `DocRuntime` therefore forces
 * somebody to write down what a cached lie about it would cost — which is the
 * thing that was never written down for `pageLabels`, and cost sheet numbers.
 */
function triStateFields() {
  const src = stripComments(readFileSync(ROOT + "engine/documents/registry.ts", "utf8"));
  const at = src.indexOf("export interface DocRuntime {");
  if (at === -1) return [];
  const body = src.slice(at, src.indexOf("\n}", at));
  return [...body.matchAll(/^\s*(\w+)\?:\s*([^;]+);/gm)]
    .filter(([, , type]) => /\|\s*null/.test(type!))
    .map(([, name]) => name!);
}

/**
 * ⚠ Deliberately ASSERTION-FREE, because it runs at module scope to generate the
 * parameterised tests below. A `throw` here fails the whole FILE, which names no
 * rule — and "1 fail" that cannot say which rule broke is what
 * `autosaveWiring.test.ts` paid for. Everything that could be wrong about the
 * derivation is asserted in the named test above instead.
 */
function derivedCaches() {
  return triStateFields()
    .filter((field) => field in WHY)
    .map((field) => ({
      field,
      re: new RegExp(`\\.${field}\\s*=\\s*null\\s*[;,)]`),
      why: WHY[field]!,
    }));
}



for (const { field, re, why } of CACHES)
  test(`⚠⚠⚠ nothing caches a FAILED read as \`${field} = null\``, () => {
    const offenders: string[] = [];
    for (const rel of FILES) {
      const code = stripComments(readFileSync(ROOT + rel, "utf8"));
      if (re.test(code)) offenders.push(rel);
    }
    assert.deepEqual(
      offenders,
      [],
      `${offenders.join(", ")} writes \`${field} = null\` as a literal. If that is a failed READ, ` + why,
    );
  });

test("⚠⚠⚠ no cache inside `PdfJsRenderer` is written from a `catch`", () => {
  /**
   * ⚠ The renderer keeps its own lazy caches (`vectorPoints`, …), and they have
   * the same disease as `DocRuntime`'s: `getPageVectorPoints` cached a failed
   * content-stream parse as `{ points: [], truncated: false }`, so **one
   * transient failure meant the page offered no snap points for the rest of the
   * session** and nothing ever retried. Its own comment said *"the page simply
   * offers no content points"* — true as a fallback, false as a cache entry.
   *
   * ▶ Found by `tools/catch-writes.mjs`, which sweeps for a `catch` body that
   * WRITES — the shape `docs/CATCH_SITE_AUDIT.md`'s grep cannot see. That tool
   * is deliberately NOT a gate (most of its 20 hits are the GOOD shape, a
   * failure reported by name into a results array, and an allow-list of twenty
   * legitimate sites is a line-pinned exemption list). **This narrower rule can
   * be a gate, because the right number for it is zero.**
   */
  const src = stripComments(readFileSync(ROOT + "engine/render/PdfJsRenderer.ts", "utf8"));
  assert.ok(src.includes("class PdfJsRenderer"), "the renderer is gone from the stripped source");
  assert.ok(/private \w+ = new Map/.test(src), "no private Map cache found — this rule has nothing to guard");

  const offenders: string[] = [];
  for (const m of src.matchAll(/\bcatch\s*(?:\([^)]*\))?\s*(?=\{)/g)) {
    let i = m.index + m[0].length;
    while (i < src.length && /\s/.test(src[i]!)) i++;
    let depth = 0;
    for (let j = i; j < src.length; j++) {
      if (src[j] === "{") depth++;
      else if (src[j] === "}" && --depth === 0) {
        const body = src.slice(i, j + 1);
        const hit = /this\.(\w+)\.set\(/.exec(body);
        if (hit) offenders.push(hit[1]!);
        break;
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `this.${offenders.join(", this.")} is written from inside a catch. A failed read cached as an ` +
      `empty answer is permanent for the session — nothing retries, and the caller cannot tell it ` +
      `from a page that genuinely has none.`,
  );
});

test("⚠⚠ and the Bookmarks panel does not describe an unread outline as an ABSENT one", () => {
  /**
   * ⚠ The cache fix alone is not enough: the panel renders its own empty state,
   * and *"No bookmarks in this document"* is a confident statement about the
   * user's file. It must be conditional on actually knowing.
   */
  const panel = stripComments(readFileSync(ROOT + "ui/panels/BookmarksPanel.tsx", "utf8"));
  const at = panel.indexOf("No bookmarks in this document");
  assert.notEqual(at, -1, "the empty-state sentence is gone — this test is measuring nothing");
  // The nearest enclosing conditional must be the read-error one.
  const before = panel.slice(Math.max(0, at - 600), at);
  assert.match(
    before,
    /readError\s*\?/,
    "the empty-state sentence is not gated on whether the outline was actually READ",
  );
});
