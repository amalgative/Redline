import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { stripComments } from "../engine/testing/stripComments.ts";

/**
 * ## ⚠⚠⚠ A BROWSER MUST NEVER REACH A TAURI CALL UNCHECKED
 *
 * In a plain browser `@tauri-apps/api` dereferences `window.__TAURI_INTERNALS__`
 * without checking it exists, so an unguarded `invoke` does not fail with a
 * message — it throws *"Cannot read properties of undefined (reading 'invoke')"*.
 * An inventory for the web preview (2026-09-14) found four such paths a user or
 * the AI could reach: `readFileBytes` (Combine), the file chooser's four writes,
 * and printing's `tempDir()`, which ran BEFORE `spool`'s friendly check.
 *
 * ▶ The rule: in every non-test file that imports from `@tauri-apps/*`, each call
 * to an identifier imported from there must have `hasTauri()` / `isTauri()` in an
 * enclosing block before it — or in the condition heading that block — or be
 * listed below with the reason it is safe.
 *
 * ⚠ A STATIC heuristic, and honest about it: a check in an enclosing block counts
 * whether or not it actually returns. It catches the shape that shipped (a
 * wrapper with no check at all); it cannot prove a check is correct.
 * ⚠ Comments are stripped first, so a sentence mentioning `hasTauri()` cannot
 * satisfy it — the prose-defeats-guard trap (CLAUDE.md).
 */

const ROOT = join(import.meta.dirname, "..");
const CHECK = /\b(hasTauri|isTauri)\(\)/;

/** Call sites that are safe for a reason the heuristic cannot see. Keyed `file:identifier`. */
const SAFE: Record<string, string> = {
  "engine/version/amedStore.ts:invoke":
    "AmedVersionStore's methods — the class is only constructed under `hasTauri()` (`openVersionStore`); the browser gets MemoryVersionStore.",
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx)$/.test(e) && !/\.test\.tsx?$/.test(e)) out.push(p);
  }
  return out;
}

/** Identifiers a file imports from `@tauri-apps/*`, as used in its body. */
export function tauriImports(src: string): string[] {
  const names: string[] = [];
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']@tauri-apps\/[^"']+["']/g)) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (!t || t.startsWith("type ")) continue;
      names.push((t.split(/\s+as\s+/)[1] ?? t).trim());
    }
  }
  return names;
}

/**
 * Unchecked call sites of `names` in `code` (comments already stripped).
 * For each call, walk the enclosing blocks outward; the call is checked if the
 * text from the block's heading (after the previous `;`, `{` or `}`) up to the
 * call contains a check.
 */
export function uncheckedCalls(code: string, names: string[]): { name: string; snippet: string }[] {
  const out: { name: string; snippet: string }[] = [];
  const importEnd = code.search(/\n(?!import\b)[^\n]*\S/); // calls inside import lines are not calls
  for (const name of names) {
    const re = new RegExp(`(?<![\\w.])${name}\\s*(<[^>()]*>)?\\(`, "g");
    for (const m of code.matchAll(re)) {
      const at = m.index!;
      if (at < importEnd && /^import\b/m.test(code.slice(0, at).split("\n").pop() ?? "")) continue;
      let depth = 0;
      let checked = false;
      for (let i = at - 1; i >= 0; i--) {
        const c = code[i];
        if (c === "}") depth++;
        else if (c === "{") {
          if (depth === 0) {
            /* ⚠ The block's HEADING only — back to the previous `;`, `{` or `}`. A
               fixed look-back (160 chars) reached the SIBLING method's check and
               let chooserFs.rename pass with no check of its own. */
            const head = Math.max(code.lastIndexOf(";", i - 1), code.lastIndexOf("{", i - 1), code.lastIndexOf("}", i - 1)) + 1;
            /* ⚠⚠ And the body with every CLOSED nested block cut out: the object
               literal enclosing `rename` contains its sibling methods, whose checks
               are not rename's. Measured — a mutation removing rename's check was
               otherwise still reported checked. */
            if (CHECK.test(code.slice(head, i + 1) + withoutClosedBlocks(code.slice(i + 1, at)))) {
              checked = true;
              break;
            }
          } else depth--;
        }
      }
      if (!checked) out.push({ name, snippet: code.slice(Math.max(0, at - 60), at + 40).replace(/\s+/g, " ").trim() });
    }
  }
  return out;
}

/** `text` with every balanced `{…}` group removed — only this block's own level remains. */
function withoutClosedBlocks(text: string): string {
  let out = "";
  let depth = 0;
  for (const c of text) {
    if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += c;
  }
  return out;
}

const files = sourceFiles(ROOT)
  .map((path) => ({ rel: relative(ROOT, path), src: readFileSync(path, "utf8") }))
  .filter((f) => /from\s*["']@tauri-apps\//.test(f.src));

test("⚠⚠ the census can SEE — the files that import Tauri, and their calls", () => {
  /* SIZE FIRST: nine importers and dozens of calls on 2026-09-14. */
  assert.ok(files.length >= 6, `only ${files.length} files import @tauri-apps — the scan is not reading src`);
  const calls = files.reduce((n, f) => n + [...stripComments(f.src).matchAll(/\binvoke\s*(<[^>()]*>)?\(/g)].length, 0);
  assert.ok(calls > 50, `only ${calls} invoke calls found — the scan is not reading them`);
});

test("⚠⚠⚠ no Tauri call is reachable from a browser without a hasTauri() check", () => {
  const offenders: string[] = [];
  for (const f of files) {
    const code = stripComments(f.src);
    for (const u of uncheckedCalls(code, tauriImports(f.src))) {
      if (SAFE[`${f.rel}:${u.name}`]) continue;
      offenders.push(`${f.rel}: ${u.name}(…) — …${u.snippet}…`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "\nThese Tauri calls can run in a browser with no check, where they throw a raw TypeError instead of " +
      "saying anything. Add `if (!hasTauri()) throw desktopOnly(\"…\")` (ipc/commands.ts) before the call — " +
      "or, if it is genuinely unreachable in a browser, add it to SAFE with the reason.\n",
  );
});

test("⚠ every SAFE entry still names a call that exists — a stale exemption is a hole", () => {
  for (const key of Object.keys(SAFE)) {
    const [rel, name] = key.split(":");
    const f = files.find((x) => x.rel === rel);
    assert.ok(f, `SAFE names ${rel}, which no longer imports @tauri-apps`);
    assert.ok(tauriImports(f.src).includes(name), `SAFE names ${name} in ${rel}, which it no longer imports`);
    assert.ok(uncheckedCalls(stripComments(f.src), [name]).length > 0, `SAFE exempts ${key}, but every call is checked now — remove the entry`);
  }
});

test("⚠⚠ the heuristic, on the shapes that matter — a wrapper with no check is caught, a checked one is not", () => {
  const bad = `export async function readFileBytes(p) {\n  return await invoke("read_pdf_bytes", { p });\n}`;
  const early = `export async function a(p) {\n  if (!hasTauri()) throw new Error("x");\n  return await invoke("a");\n}`;
  const wrapped = `function b() {\n  if (hasTauri()) {\n    void getCurrentWindow().close();\n  }\n}`;
  const obj = `export const fs = {\n  async makeDir(p) {\n    await invoke("make_dir", { p });\n  },\n  async listDir(p) {\n    if (!hasTauri()) return [];\n    return await invoke("list_dir", { p });\n  },\n};`;
  assert.equal(uncheckedCalls(bad, ["invoke"]).length, 1, "an unchecked wrapper was not caught");
  assert.equal(uncheckedCalls(early, ["invoke"]).length, 0, "an early-return check was not recognised");
  assert.equal(uncheckedCalls(wrapped, ["getCurrentWindow"]).length, 0, "an `if (hasTauri()) {` block was not recognised");
  /* ⚠ The case that shipped: a SIBLING method's check must not cover this one. */
  assert.equal(uncheckedCalls(obj, ["invoke"]).length, 1, "a sibling method's check leaked into makeDir");
  /* ⚠ Draft's census (2026-09-14) measured a SINGLE-level reading flagging every
     `try`-wrapped call whose guard sits one level up — twelve false positives. This
     one walks outward, so the guard covers the call; and an unguarded `try` is still caught. */
  const tryGuarded = `export async function s(x) {\n  if (!hasTauri()) return { on: false };\n  try {\n    return await invoke("s", { x });\n  } catch (e) {\n    return null;\n  }\n}`;
  const tryBare = `export async function a() {\n  try {\n    return await invoke("a");\n  } catch { return null; }\n}`;
  assert.equal(uncheckedCalls(tryGuarded, ["invoke"]).length, 0, "a try-wrapped call under a function-body guard was reported");
  assert.equal(uncheckedCalls(tryBare, ["invoke"]).length, 1, "an unguarded try-wrapped call was missed");
  assert.deepEqual(tauriImports(`import { invoke } from "@tauri-apps/api/core";\nimport { tempDir as td, type X } from "@tauri-apps/api/path";`), ["invoke", "td"]);
});
