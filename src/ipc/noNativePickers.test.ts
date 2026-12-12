import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/**
 * No surface opens the PLATFORM's file dialog.
 *
 * ⚠⚠ **Ported from `amalgative_draft`, whose survey missed one.** Four pickers
 * were converted to Draft's own chooser by sweeping `ipc/commands.ts` — and a
 * fifth, `pickImportFile`, lived in `io/convert/host.ts`, so the sweep never saw
 * it. Two commands went on opening a GTK dialog after every other route had
 * stopped, which reads as a bug in whichever one a user meets first rather than
 * as the leftover it is.
 *
 * ⚠ **A sweep is the right shape here** precisely because the failure was "I
 * looked in one place". The import is the thing that cannot hide: a native
 * dialog needs `@tauri-apps/plugin-dialog`, wherever the caller lives.
 *
 * ⚠ Draft's version uses `import.meta.glob`, which is Vite's. These tests run
 * under plain node, so this walks the tree — same guarantee, different runner.
 *
 * ⚠ On this machine the native dialog is not merely off-brand, it produced
 * NOTHING: the desktop build could not open a document by any route. Whether
 * that is the container's missing XDG portal or something else was never
 * settled — and with the chooser in place it stopped mattering, which is worth
 * knowing if anyone is tempted to reintroduce one.
 */

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SRC = join(HERE, "..");

/** Files permitted to reach for the platform dialog. Empty, and meant to stay so. */
const ALLOWED: string[] = [];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const full = join(dir, e);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(e) && !/\.test\.tsx?$/.test(e)) {
      out.push(full);
    }
  }
  return out;
}

test("⚠ the sweep is actually reading something", () => {
  /**
   * The vacuity guard: a walk that matched nothing would pass the test below by
   * finding no files at all, which is how a sweep lies.
   */
  const files = sourceFiles(SRC);
  assert.ok(files.length > 200, `only ${files.length} source files scanned`);
  assert.ok(
    files.some((f) => f.endsWith(join("ipc", "commands.ts"))),
    "the file that held every picker must be in range",
  );
  assert.ok(
    files.some((f) => f.endsWith(join("common", "FileChooser.tsx"))),
    "the chooser itself must be in range — it is the one file allowed to be a dialog",
  );
});

test("⚠⚠ nothing imports the platform's dialog plugin", () => {
  const offenders = sourceFiles(SRC)
    .filter((f) => !ALLOWED.some((a) => f.includes(a)))
    .filter((f) => /from\s+["']@tauri-apps\/plugin-dialog["']/.test(readFileSync(f, "utf8")))
    .map((f) => f.slice(SRC.length + 1));
  assert.deepEqual(offenders, [], "a native file dialog, where the editor has its own");
});
