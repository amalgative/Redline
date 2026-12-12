#!/usr/bin/env node
/**
 * The `.catch(() => <empty>)` inventory, for `docs/CATCH_SITE_AUDIT.md`.
 *
 * ## ⚠⚠ WHY THIS IS A TOOL AND NOT A GREP IN A DOC
 *
 * The audit's own command was
 * `grep -rnE "\.catch\(\(\s*\)\s*=>\s*(\[\]|…)" src/ | grep -v ".test."`, and it
 * counts the DOCUMENTATION as well as the code. Every fix so far has written a
 * comment quoting the pattern it replaced, so the raw number goes UP as sites go
 * away: 45 executable + 1 prose on 2026-09-07, and 33 executable + **12 prose**
 * one day later. A reader taking the raw count would conclude nothing had been
 * fixed.
 *
 * ⚠⚠ **`stripComments` DOES NOT PRESERVE LINE NUMBERS** — measured, `App.tsx`
 * goes 4862 → 3878 lines — so a hit found in stripped source cannot be reported
 * as a source location. Every candidate is found in the RAW file, keeping its
 * real line, and then tested for survival in the stripped text. Reporting the
 * stripped line number would have produced a table of confident, wrong
 * references to a file several sessions cite by line.
 *
 * ⚠ The inventory is a FLOOR. Any site that does a little work before swallowing
 * — `.catch(() => { rt.outline = null; bump(); })` in `BookmarksPanel.tsx` — is
 * invisible to any pattern keyed on the fallback VALUE.
 *
 *     node --import tsx tools/catch-sites.mjs          # the table
 *     node --import tsx tools/catch-sites.mjs --count  # "33 executable, 12 prose"
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../src/engine/testing/stripComments.ts";

const ROOT = fileURLToPath(new URL("../src/", import.meta.url));
const RE = /\.catch\(\(\s*\)\s*=>\s*(\[\]|\{\}|null|undefined|false|0|"")\s*\)/;

const files = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((f) => (f.endsWith(".ts") || f.endsWith(".tsx")) && !f.includes(".test."))
  .sort();

const executable = [];
let prose = 0;
for (const rel of files) {
  const raw = readFileSync(ROOT + rel, "utf8");
  if (!RE.test(raw)) continue;
  const code = stripComments(raw);
  raw.split("\n").forEach((line, i) => {
    if (!RE.test(line)) return;
    // ⚠ Survival in the stripped text, matched on the trimmed line, is what
    // separates a live site from a comment quoting one.
    if (code.includes(line.trim())) executable.push(`src/${rel}:${i + 1}`);
    else prose++;
  });
}

if (process.argv.includes("--count")) {
  console.log(`${executable.length} executable, ${prose} prose`);
} else {
  for (const site of executable) console.log(site);
  console.log(`\n${executable.length} executable sites, ${prose} prose hits, over ${files.length} files.`);
  console.log("⚠ A FLOOR: any site with a BODY rather than an empty fallback is invisible here.");
}
