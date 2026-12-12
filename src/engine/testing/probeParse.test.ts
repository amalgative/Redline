import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

/**
 * **Every probe must at least PARSE, and for a day none of them did.**
 *
 * ## ⚠⚠⚠ MEASURED 2026-09-08
 *
 * `tools/canvas-drive/drive.mjs` carried a doc comment quoting a shell glob for
 * the siblings' `tauri.conf.json` files, and **the star-slash inside that glob
 * ended the block comment.** The rest of the line became code. `node --check`,
 * plain `node` and esbuild all refuse the file, and **every probe in the
 * directory imports it**, so the entire suite failed to load from the moment the
 * dev-server identity guard landed (`731a1a7`, 2026-09-07).
 *
 * ⚠⚠⚠ **AND THE FIRST VERSION OF THIS COMMENT QUOTED THAT GLOB VERBATIM, SO
 * THIS FILE DID NOT PARSE EITHER.** Written to catch the mistake, containing the
 * mistake, and it announced itself the same way — a `TransformError` naming a
 * line that reads as prose. It is left described rather than quoted, which is
 * the only reliable fix: **there is no way to write that sequence inside a block
 * comment, and knowing the rule does not stop you.** That is exactly why the
 * rule needs an instrument and not a note.
 *
 * ▶ Nothing said so. `npm test` does not touch `tools/canvas-drive`,
 * `tsc -p tsconfig.tools.json` does not type-check `.mjs`, and `run-all.mjs`
 * reports a load failure the same way it reports a failing feature. **Rule 81 —
 * "no UI ships without a probe in the same commit" — was unenforceable for a
 * day, and the only reason it surfaced is that a probe was actually run.**
 *
 * ⚠⚠ `HANDOFF.md` records the SAME MISTAKE IN THE SAME FORM from the day
 * before — *"the comment quoted a grep pattern containing a star followed by a
 * slash, which ended the comment. A comment is code enough to break a build."*
 * It was written down, and then made again in another file by the next commit.
 * ▶ **A lesson recorded is not a lesson applied.** This file is the difference.
 *
 * ⚠ Parsing is ALL this claims. A probe that parses can still be vacuous, drive
 * the wrong server, or assert nothing — `drive.mjs`'s own identity guard and the
 * mutation discipline are for that. What this catches is the failure mode where
 * the suite cannot even begin, which reads from the outside like a suite nobody
 * has run.
 */

const DIR = fileURLToPath(new URL("../../../tools/canvas-drive/", import.meta.url));

const FILES = readdirSync(DIR)
  .filter((f) => f.endsWith(".mjs"))
  .sort();

test("the probe directory is where it is expected to be", () => {
  assert.ok(FILES.length > 40, `only ${FILES.length} .mjs files in tools/canvas-drive — wrong path?`);
  assert.ok(FILES.includes("drive.mjs"), "drive.mjs missing — every probe imports it");
  assert.ok(FILES.includes("run-all.mjs"), "run-all.mjs missing");
});

test("⚠⚠⚠ every file in tools/canvas-drive PARSES", () => {
  /**
   * ⚠ esbuild rather than spawning `node --check` sixty times: it is already a
   * dependency, it is in-process, and it agrees with node on this class of error
   * (both were run against the real breakage before this was written).
   */
  const broken: string[] = [];
  for (const f of FILES) {
    try {
      esbuild.transformSync(readFileSync(DIR + f, "utf8"), { loader: "js", format: "esm" });
    } catch (e) {
      broken.push(`${f}: ${String(e).split("\n")[1]?.trim() ?? String(e)}`);
    }
  }
  assert.deepEqual(
    broken,
    [],
    `${broken.join("\n")}\n\nA probe that does not parse cannot run, and run-all.mjs reports that ` +
      `the same way it reports a failing feature. If this file is drive.mjs, EVERY probe is down.`,
  );
});
