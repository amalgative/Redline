import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../engine/testing/stripComments.ts";

/**
 * **The user's folder holds their PDF, and nothing of ours.**
 *
 * ## ⚠⚠⚠ IT HELD TWO FILES
 *
 * Opening `plan.pdf` created `plan.amed` beside it, and every Save As created
 * another. The owner, 2026-09-08: Save As produced two files, a PDF without its markups and a .amed, where it should produce only the PDF with the markups in it.
 * ▶ The first half of that sentence turned out to be false — `probe-saveas.mjs`
 * measured the PDF and it carries the annotations AND the editable payload. The
 * second half was exactly right: **the `.amed` should not be there.**
 *
 * ⚠ New sidecars live under the app data dir (`commands::sidecar_path`). An
 * EXISTING sibling still wins, because anybody already using this build has one
 * holding real work and a missing sidecar is indistinguishable from a document
 * that never had one.
 */

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const FILES = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((f) => (f.endsWith(".ts") || f.endsWith(".tsx")) && !f.includes(".test."))
  .sort();

test("the sweep is looking at the right tree", () => {
  assert.ok(FILES.length > 100, `only ${FILES.length} source files under src/`);
  const seen = FILES.filter((f) => stripComments(readFileSync(ROOT + f, "utf8")).includes("amedPath"));
  assert.ok(seen.length >= 1, "nothing mentions amedPath — the strip ate the tree");
});

test('⚠⚠⚠ nothing builds a sidecar path by swapping ".pdf" for ".amed"', () => {
  /**
   * ⚠ Comments stripped: this file's own explanation and `App.tsx`'s both quote
   * the replacement they removed, and an absence assertion over raw source would
   * fire on the documentation — the mistake this repo made three times in one
   * day on 2026-09-08.
   *
   * ⚠ `ipc/commands.ts` is EXEMPT by name and for a stated reason: its browser
   * fallback has no filesystem and no Rust to ask, so a sibling name is the only
   * thing it can answer. Exempting the file rather than the pattern would let
   * the next sibling-path in unnoticed.
   */
  const offenders: string[] = [];
  for (const rel of FILES) {
    if (rel === "ipc/commands.ts") continue;
    const code = stripComments(readFileSync(ROOT + rel, "utf8"));
    if (/\.replace\(\s*\/\\\.pdf\$\/i\s*,\s*""\s*\)\s*\+\s*"\.amed"/.test(code)) offenders.push(rel);
  }
  assert.deepEqual(
    offenders,
    [],
    `${offenders.join(", ")} builds a sidecar beside the user's PDF. Opening a document should ` +
      `leave one file in their folder, not two — ask \`sidecarPath\`, which also honours an ` +
      `existing sibling so nobody's current work moves.`,
  );
});

test("⚠⚠ both the OPEN path and Save As ask for the sidecar location", () => {
  // ⚠ Two call sites, and a fix that reached only one would leave the other
  // still littering — the open path is the one that fires without any save.
  const app = stripComments(readFileSync(ROOT + "ui/App.tsx", "utf8"));
  const calls = (app.match(/await sidecarPath\(/g) ?? []).length;
  assert.equal(calls, 2, `sidecarPath has ${calls} call site(s); the open path and Save As both need it`);
});

test("⚠ the browser fallback is the ONLY place a sibling name is built", () => {
  const ipc = stripComments(readFileSync(ROOT + "ipc/commands.ts", "utf8"));
  const at = ipc.indexOf("export async function sidecarPath(");
  assert.notEqual(at, -1, "sidecarPath is gone from the IPC surface");
  const body = ipc.slice(at, ipc.indexOf("\n}", at));
  assert.match(body, /hasTauri\(\)/, "the fallback is not gated on the browser build");
  assert.match(body, /invoke<string>\("sidecar_path"/, "the desktop path does not ask Rust");
});
