import test from "node:test";
import { stripComments } from "../engine/testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * ⚠ PORTED from `amalgative_manage/src/ipc/ipcSeam.test.ts` on 2026-08-18.
 *
 * The history recounted below is MANAGE's — the twelve dead wrappers were its
 * Editor fork residue, and the scanner fix was prompted by the licence commands
 * landing in a second Rust module. It is kept verbatim rather than trimmed
 * because the reasoning is what makes the guard maintainable, and because a
 * reader here is entitled to know the failures it was shaped by.
 *
 * ⚠ Neither this repo nor Manage's copy is the source of truth for the other.
 * If the scanner needs fixing, fix it in both.
 */
/**
 * Every `invoke("name")` must name a command the Rust side actually registers.
 *
 * ⚠⚠ **Neither compiler can see this seam.** The command name is a STRING in
 * TypeScript and an identifier in `lib.rs`'s `generate_handler!`, so `tsc` is
 * happy, `cargo` is happy, `vite build` is happy, and the call throws "command
 * not found" the first time a user reaches it. Nothing else in either gate looks
 * at both sides at once.
 *
 * ⚠ Found by hand on 2026-08-13 and turned into this test on the same day,
 * because a sweep you have to remember to run is a sweep that gets run once:
 * **twelve** wrappers invoked commands that had never existed — `amed_open`,
 * `amed_save`, `amed_save_doc`, `amed_load_doc`, `amed_load_pdf`,
 * `amed_embed_pdf`, `read_pdf_bytes` (twice), `list_directory`,
 * `parent_directory`, `session_load`, `session_save`. All Editor fork residue,
 * all with zero callers, all deleted.
 *
 * ⚠⚠ **The hand-run sweep MISSED one, and the reason is worth keeping.** It
 * matched `invoke<T>("name")` with the string immediately after the generic, so
 * `listDirectory`, which wraps its argument onto the next line, scored clean and
 * was reported as registered. The regex below spans newlines and this file
 * checks every `.ts`/`.tsx` under `src/`, not just `ipc/commands.ts` — the same
 * sweep, run properly, found eleven where the eye found ten, and then a twelfth
 * (`readFileBytes`) by reading rather than grepping.
 *
 * ## ⚠ Why the REVERSE direction is not asserted here
 *
 * A registered command with no caller is not broken — it is unused, which is a
 * judgement rather than a defect, and this repo has been burnt by that
 * distinction before: `ammg_read` and `ammg_write` look unused from
 * `ipc/commands.ts` and are invoked from `platform/file.ts`. ✅ Checked by hand
 * on 2026-08-13: all 24 registered commands had a caller somewhere in `src/`.
 * A test asserting it would fail the first time somebody lands a Rust command
 * and its caller in two commits, which is a legitimate way to work.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
/**
 * ⚠ `fileURLToPath`, never `new URL(…).pathname` — `.pathname` percent-encodes
 * and every repo under `~/Dev` has a deliberate SPACE in its directory name.
 */
const LIB_RS = join(SRC, "..", "src-tauri", "src", "lib.rs");

/** `invoke("x")` and `invoke<T>("x")`, with the argument on any line. */
const INVOKE = /invoke\s*(?:<[\s\S]*?>)?\s*\(\s*["']([a-z_0-9]+)["']/g;

/**
 * ⚠⚠ **Tests are EXCLUDED, and this file is why.** Written without the
 * exclusion, the first run failed on lines 8 and 25 of this very file —
 * matching the words `invoke("name")` in the header above and the fixture in the
 * last test. A sweep that reads its own prose is the repo's oldest recorded
 * mistake ("a basename grep matches prose") arriving somewhere new. ⚠ A test
 * naming a command in a fixture is not a call that can throw at runtime, which
 * is the only thing this guard is about.
 */
function sources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sources(path));
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(path);
  }
  return out;
}

/**
 * Every command name inside `generate_handler![…]`, whatever module it comes from.
 *
 * ⚠⚠ **This used to match `commands::(\w+)` and it was WRONG the day a second
 * command module appeared.** On 2026-08-18 the licence gate landed six commands
 * under `licensing::`, and the guard reported all six as unregistered — a false
 * alarm that looked exactly like the real defect it exists to catch. The module
 * name was never the rule; being inside `generate_handler!` is.
 *
 * ⚠ Reading INSIDE the brackets is what keeps `tauri::generate_handler` itself,
 * and any `tauri_plugin_*::init()` on the builder chain, out of the set — they
 * sit before the `[`, so a path-shaped regex over the whole file would count
 * them as commands.
 */
function registered(): Set<string> {
  const src = readFileSync(LIB_RS, "utf8");
  const open = src.indexOf("generate_handler![");
  assert.ok(open >= 0, "no generate_handler! in lib.rs — has the invoke seam moved?");
  const start = open + "generate_handler![".length;
  const end = src.indexOf("]", start);
  assert.ok(end > start, "generate_handler! is not closed — this guard cannot read it");
  /**
   * ⚠⚠ **COMMENTS ARE STRIPPED, AND THE DIRECTION THIS GUARD RUNS MAKES THAT
   * LOAD-BEARING.** The block is read raw otherwise, so a registration that has
   * been COMMENTED OUT still matches the path regex below and the command is
   * reported as registered. This guard asks *"is every invoked command
   * registered?"* — so a false entry here makes a genuine **"command not
   * found"** pass silently, which is the exact failure the file exists to
   * catch. Latent rather than live when this landed: no commented-out `::`
   * path existed in `lib.rs`, so nothing was being mis-reported yet.
   *
   * ⚠⚠⚠ **THE FIRST VERSION OF THIS STRIPPED BY REGEX, AND
   * `stripComments.test.ts` FAILED IT — correctly.** That guard forbids the
   * naive line-comment pattern outright, because it does not know what a string
   * is and goes blind on any line holding a `//` inside one; 22 sites in 14
   * files were swept for it on 2026-09-06. **I reintroduced it the next day,
   * with a comment above it explaining why it was safe** — which is the very
   * shape `stripComments.ts` documents in its own header: *a comment asserting
   * the safety of the code beneath it, on reasoning that misses the live case.*
   *
   * ⚠ Pointing a JS/TS lexer at RUST is the real hazard, and it is avoided by
   * SCOPE rather than by luck: `stripComments` tracks `'` as a string
   * delimiter, so Rust's lifetime syntax (`&'a str`) would open a quote it
   * could never close. Inside `generate_handler![…]` there are no lifetimes —
   * only paths, commas, whitespace and comments, where Rust and TS lex
   * identically. **The assertion below is what keeps that scope claim honest
   * instead of assumed**, and it runs AFTER the strip so an apostrophe in a
   * comment cannot trip it.
   */
  const block = stripComments(src.slice(start, end));
  assert.match(
    block,
    /^[\sA-Za-z0-9_:,]*$/,
    "the generate_handler! block holds something other than paths, commas and comments — the strip " +
      "above is scoped on the assumption that it does not, and that assumption has now changed",
  );
  // ⚠ The LAST segment, however deep the path. `db::version::version_list_commits`
  // is three segments, and a two-segment pattern matches `db::version`, captures
  // `version`, resumes past it, and never sees the command name — reporting seven
  // registered commands as missing. That is the false alarm this file's own
  // header warns about: it looks exactly like the defect it exists to catch.
  return new Set([...block.matchAll(/(?:[a-z_0-9]+\s*::\s*)+([a-z_0-9]+)/g)].map((m) => m[1]!));
}

function invocations(): { command: string; where: string }[] {
  const found: { command: string; where: string }[] = [];
  for (const file of sources(SRC)) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(INVOKE)) {
      const line = text.slice(0, m.index).split("\n").length;
      found.push({ command: m[1], where: `${relative(SRC, file)}:${line}` });
    }
  }
  return found;
}

test("⚠ the sweep is actually reading both sides", () => {
  // A sweep that reads nothing PASSES and reports the seam sound forever.
  const reg = registered();
  const inv = invocations();
  assert.ok(reg.size >= 10, `only ${reg.size} registered commands found — lib.rs is not being read`);
  assert.ok(inv.length >= 10, `only ${inv.length} invocations found — the sources are not being read`);
  assert.ok(
    inv.some((i) => i.where.startsWith("ipc/")),
    "no invocation found under ipc/ — the reader is looking in the wrong place",
  );
});

test("⚠⚠ every invoked command is registered on the Rust side", () => {
  const reg = registered();
  const orphans = invocations().filter((i) => !reg.has(i.command));
  assert.deepEqual(
    orphans.map((o) => `${o.command} (${o.where})`),
    [],
    "these would throw \"command not found\" at runtime — register them in " +
      "src-tauri/src/lib.rs, or delete the wrapper",
  );
});

test("⚠ the matcher sees a command name wrapped onto the next line", () => {
  // The exact shape the hand-run sweep missed. A test that has never gone red
  // proves nothing, so assert the matcher on the case that fooled it.
  const wrapped = `const rows = await invoke<{ name: string }[]>(\n    "list_directory",\n    { path },\n  );`;
  assert.deepEqual([...wrapped.matchAll(INVOKE)].map((m) => m[1]), ["list_directory"]);
  assert.deepEqual([...`invoke("plain")`.matchAll(INVOKE)].map((m) => m[1]), ["plain"]);
  assert.deepEqual([...`invoke<string | null>("generic")`.matchAll(INVOKE)].map((m) => m[1]), [
    "generic",
  ]);
});
