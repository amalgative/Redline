#!/usr/bin/env node
/**
 * Every `catch` body in `src/` that **WRITES**, for triage by a human.
 *
 * ## ⚠⚠⚠ WHY THIS EXISTS BESIDE `catch-sites.mjs`
 *
 * `catch-sites.mjs` finds `.catch(() => <empty>)` — a failure converted to a
 * plausible empty ANSWER. `docs/CATCH_SITE_AUDIT.md` says in its own words that
 * this is a FLOOR, because **any site that does a little work before swallowing
 * is invisible to a pattern keyed on the fallback value.** It names one example
 * and says "assume there are more."
 *
 * ▶ There were. On 2026-09-08 a sweep for the ASSIGNMENT rather than the
 * fallback found `PagesPanel.tsx` and `MarkupsListPanel.tsx` caching a failed
 * `pageLabels()` read as `rt.pageLabels = null` — which `exportContext.ts` reads
 * as "this document has no page labels" and `bakePageLabels` **writes**. On a
 * drawing set that is the sheet numbers, out of a saved file. Neither site was
 * listed anywhere, and the fix that closed the same defect in `registry.ts` the
 * day before could not have reached them.
 *
 * ## ⚠⚠ MOST HITS ARE THE *GOOD* SHAPE, WHICH IS WHY THIS IS NOT A GATE
 *
 * A `catch` that pushes `{ input, error }` into a results array is the OPPOSITE
 * of swallowing — it is how `batch.ts`, `combine.ts` and `printSet.ts` report a
 * per-file failure by name. Of 22 hits on the day this was written, 20 were that
 * shape.
 *
 * ⚠ So this is a TOOL a session runs deliberately, not a test with an
 * allow-list. An allow-list of 20 legitimate sites is a line-pinned exemption
 * list that goes stale on every edit — the mechanism this repo has already been
 * bitten by (`sourceHygiene`'s `NOT_A_CLAIM` pins moved five times in one
 * commit). **The judgement is the point and it does not automate.**
 *
 * The question to ask at each hit, from the audit's own class split:
 *   · does anything READ what this wrote, and then WRITE from it?   → class C
 *   · is the failure reported to somebody?                          → fine
 *   · is it CACHED, so nothing ever retries?                        → at least a bug
 *
 *     node --import tsx tools/catch-writes.mjs
 *     node --import tsx tools/catch-writes.mjs --count
 *
 * ⚠ Line numbers are the RAW file's. `stripComments` does not preserve them
 * (`App.tsx` goes 4862 → 3878 lines), so the offset of every hit is mapped back
 * through a line-count of the stripped prefix — approximate by design, and the
 * snippet is what identifies the site.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../src/engine/testing/stripComments.ts";

const ROOT = fileURLToPath(new URL("../src/", import.meta.url));
const COUNT = process.argv.includes("--count");

/** Balanced `{…}` starting at the first `{` at or after `from`; "" if none. */
function block(src, from) {
  let i = from;
  while (i < src.length && /\s/.test(src[i])) i++;
  if (src[i] !== "{") return "";
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}" && --depth === 0) return src.slice(i, j + 1);
  }
  return "";
}

const files = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((f) => (f.endsWith(".ts") || f.endsWith(".tsx")) && !f.includes(".test."))
  .sort();

const hits = [];
for (const rel of files) {
  const code = stripComments(readFileSync(ROOT + rel, "utf8"));
  // `.catch((e) => {` and bare `catch {` / `catch (e) {`.
  for (const m of code.matchAll(/\.catch\(\s*(?:async\s*)?\([^)]*\)\s*=>|\bcatch\s*(?:\([^)]*\))?\s*(?=\{)/g)) {
    const body = block(code, m.index + m[0].length);
    if (!body) continue;
    // ⚠ A member assignment, a Map/Set write, a store hydrate, or an array push.
    if (!/\w+\.\w+\s*=(?!=)|\.set\(|hydrate\(|\.push\(/.test(body)) continue;
    hits.push({
      rel,
      line: code.slice(0, m.index).split("\n").length,
      snippet: body.replace(/\s+/g, " ").slice(0, 120),
    });
  }
}

if (COUNT) {
  console.log(`${hits.length} catch bodies that write, over ${files.length} files`);
} else {
  for (const h of hits) console.log(`src/${h.rel}  ~${h.line}\n    ${h.snippet}`);
  console.log(`\n${hits.length} catch bodies that WRITE, over ${files.length} files.`);
  console.log("⚠ Most are the GOOD shape — a failure reported by name into a results array.");
  console.log("⚠ Ask of each: does anything READ what this wrote, and then WRITE from it?");
}
