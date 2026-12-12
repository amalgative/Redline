import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/**
 * `src/ui/common/` is PORTABLE — it may import nothing outside itself.
 *
 * ⚠⚠ **THREE FILES IN THIS FOLDER CLAIMED THIS WAS ENFORCED HERE, AND IT WAS
 * NOT.** `plotCamera.ts` says `portable.test.ts` *"will not let it reach into
 * `engine/export/`"*; `PlotScaleControls.tsx` says it *"keeps that true"*;
 * `plotDialogModel.ts` cites it as the authority for the word PORTABLE. All
 * three are copied VERBATIM from Draft, where that gate has always existed.
 * Read here they named a test that did not. Added 2026-08-28 so the sentences
 * are true rather than merely honest — the same move that closed `plotDrift`.
 *
 * ⚠⚠ **AND THE RULE WAS ALREADY BROKEN WHEN THIS LANDED.**
 * `ConfirmDialog.tsx` sat in this folder importing `../../state/confirmStore`,
 * which is host state. It is REDLINE-ONLY, so Draft's `portable.test.ts` —
 * which globs its own folder — could never see it, and this repo had no sweep
 * at all: **the rule was unenforced in precisely the repo that violated it.**
 * It was moved to `src/ui/`, where the host's own dialogs live, in the same
 * commit. That is the erosion Draft's copy was written to stop: *"a single
 * convenient import tomorrow quietly un-does that, the build stays green, and
 * nobody finds out until another app tries to copy the folder."*
 *
 * ⚠ **The rule here is STRICTER than Draft's, deliberately.** Draft lists the
 * host folders it knows about — `../ipc/`, `../state/`, `../commands/`,
 * `../engine/`. A denylist cannot see a folder invented tomorrow, and the
 * actual contract is not "avoid these four" but "do not leave this directory".
 * Measured before choosing it: this folder's only non-test import specifiers
 * are siblings and bare packages, so the strict form costs nothing today and a
 * genuine future need fails LOUDLY instead of slipping through a gap in a list.
 *
 * ⚠ This file is free to differ from Draft's: `plotDrift` derives its list from
 * `plot*` names and `sync.mjs` excludes `.test.ts`, so nothing pins it.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));

const isTest = (name: string) => /\.test\.tsx?$/.test(name);

/** This folder's own sources, tests excluded — they may reach for `node:` and for fixtures. */
function sources(): string[] {
  return readdirSync(HERE)
    .filter((f) => /\.tsx?$/.test(f) && !isTest(f))
    .sort();
}

/**
 * Import specifiers only.
 *
 * ⚠ Prose may mention anything — this folder's comments discuss
 * `engine/export/plotCanvas.ts` and Draft's layout at length, and a sweep that
 * read comments would fire on every one of them. Matching `from "…"` on an
 * import or export statement is what separates a dependency from a sentence.
 */
function importsOf(text: string): string[] {
  return [...text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]);
}

/** A specifier that climbs out of this directory. */
const escapes = (spec: string) => spec.startsWith("../");

test("⚠ the portable sweep is actually reading this folder", () => {
  // ⚠⚠ The vacuity guard every sweep here needs: a filter that matched nothing
  // would make the rule below pass by scanning no files at all, and a regex
  // that had stopped matching would make it pass by finding no imports.
  const files = sources();
  assert.ok(files.length > 3, `only ${files.length} sources scanned — has this folder moved?`);
  assert.ok(
    files.includes("FileChooser.tsx"),
    "the chooser is the reason this rule exists and it is not in the scan",
  );
  const total = files.reduce((n, f) => n + importsOf(readFileSync(join(HERE, f), "utf8")).length, 0);
  assert.ok(total > 20, `only ${total} import specifiers found across the folder — the matcher has stopped matching`);
});

test("⚠ the matcher reads IMPORTS and not prose", () => {
  // ⚠⚠ A matcher that also caught comments would fire on this folder's own
  // notes about Draft's layout, and the usual repair is to weaken the rule
  // until it goes quiet. Checked in both directions on a fixture instead.
  const fixture = [
    `// see ../../engine/export/plotCanvas.ts for the other copy`,
    `/* import { thing } from "../../state/store"; */`,
    `import { real } from "../../state/confirmStore";`,
    `import { sibling } from "./plotHost";`,
  ].join("\n");
  const found = importsOf(fixture);
  assert.deepEqual(
    found,
    ["../../state/confirmStore", "./plotHost"],
    "the matcher does not separate a real import from a mention in prose",
  );
  assert.equal(escapes("../../state/confirmStore"), true, "an escaping specifier is not recognised");
  assert.equal(escapes("./plotHost"), false, "a sibling import is being called an escape");
});

test("⚠⚠ NOTHING in ui/common imports outside ui/common — it is PORTABLE", () => {
  const offenders: string[] = [];
  for (const f of sources()) {
    for (const spec of importsOf(readFileSync(join(HERE, f), "utf8"))) {
      if (escapes(spec)) offenders.push(`${f} imports ${spec}`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "a portable component reached outside this folder:\n  " +
      offenders.join("\n  ") +
      "\n⚠ This folder is copied wholesale into other applications, so an import that leaves it " +
      "drags this one along. Take what you need as a PROP from the host, or move the component " +
      "out of ui/common the way ConfirmDialog.tsx was.",
  );
});
