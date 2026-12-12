import { test } from "node:test";
import { stripComments } from "../engine/testing/stripComments.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

/**
 * ⚠⚠ **A TAURI WINDOW CALL THIS APP IS NOT PERMITTED TO MAKE TYPECHECKS
 * PERFECTLY, IS DENIED AT RUNTIME, AND SWALLOWS ITS OWN REJECTION.**
 *
 * Twice now. `getCurrentWindow().destroy()` was written as the way OUT of the
 * quit question: it compiled, passed every test, and left an **unquittable
 * window** in the running app. It was removed — and then came back through
 * `@tauri-apps/api`'s own fallback, which ends `onCloseRequested` with
 * `if (!evt.isPreventDefault()) await this.destroy();`, so *returning early*
 * from the handler re-entered the denied call. **Measured 2026-08-28: two real
 * `WM_DELETE_WINDOW` messages, window still open, nothing in the log.** Full
 * account in `docs/CLOSE_GUARD_DATA_LOSS.md`.
 *
 * ⚠⚠ **`destroy` was never the only one.** `src-tauri/capabilities/default.json`
 * grants `core:default` + `dialog:default`, and `core:window:default` is 28
 * permissions of which **every single one is a read-only query**. All seven
 * mutating window operations — close, destroy, hide, minimize, maximize,
 * toggle-maximize, unminimize — are absent. The next person to add a custom
 * titlebar button or a minimize-to-tray walks into exactly the same trap.
 *
 * So this test resolves the capability file through Tauri's OWN generated ACL
 * manifest and refuses any window method `src/` calls that is not granted.
 * **Nothing else in the toolchain can see this** — it is a JSON file three
 * directories away deciding whether a typed method call works.
 */

const HERE = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const CAPS = HERE("../../src-tauri/capabilities/default.json");
const ACL = HERE("../../src-tauri/gen/schemas/acl-manifests.json");

/**
 * ⚠⚠ `gen/schemas` is written by a RUST build (tauri-build) and is gitignored, so
 * the gate's TypeScript job — Linux, no cargo — never has it. These tests FAILED
 * there with ENOENT until 2026-09-14. They skip in that job, and the gate's cargo
 * job, which does build, runs this file with `AMED_REQUIRE_TAURI_GEN=1` — where
 * absence is NOT a skip, so the ENOENT fails loudly. A skip that nothing re-runs
 * elsewhere would be a dark gate.
 */
const NO_GEN =
  existsSync(ACL) || process.env.AMED_REQUIRE_TAURI_GEN
    ? undefined
    : "src-tauri/gen/schemas absent — written by a Rust build; the gate's cargo job runs this file with AMED_REQUIRE_TAURI_GEN=1";

interface Manifest {
  default_permission?: { permissions?: string[] };
  permissions?: Record<string, unknown>;
}

/** Every concrete `allow-*` this app has actually granted itself, by plugin. */
function grantedPermissions(): Map<string, Set<string>> {
  const caps = JSON.parse(readFileSync(CAPS, "utf8")) as { permissions: string[] };
  const acl = JSON.parse(readFileSync(ACL, "utf8")) as Record<string, Manifest>;
  const out = new Map<string, Set<string>>();
  const add = (plugin: string, perm: string) => {
    if (!out.has(plugin)) out.set(plugin, new Set());
    out.get(plugin)!.add(perm);
  };
  /**
   * `core:default` expands to the nine `core:<x>:default` sets, then to allow-*.
   *
   * ⚠⚠ **A DIRECTLY-GRANTED permission has to be handled too, and the first
   * version of this walk dropped them.** Caught by its own mutation test:
   * adding `core:window:allow-destroy` to the capability file left this green
   * (so a real widening went unnoticed) AND still reported `.destroy()` calls as
   * denied — **a false positive in the direction that teaches people the guard
   * is wrong.** Granting the permission directly is the obvious way somebody
   * would answer this test, so it is the one case it must get right.
   */
  const expand = (id: string, depth = 0): void => {
    assert.ok(depth < 8, `capability expansion did not terminate at ${id}`);
    const [plugin, ...rest] = id.split(":");
    const last = rest[rest.length - 1] ?? "";
    const key = rest.length > 1 ? `${plugin}:${rest[0]}` : plugin;
    if (last !== "default") {
      // A concrete permission, e.g. `core:window:allow-destroy`.
      add(key, last);
      return;
    }
    const manifest = acl[key] ?? acl[id.replace(/:default$/, "")];
    if (!manifest) return;
    for (const p of manifest.default_permission?.permissions ?? []) {
      if (p.includes(":")) expand(p, depth + 1);
      else add(key, p);
    }
  };
  for (const id of caps.permissions) expand(id);
  return out;
}

/** camelCase → the ACL's kebab permission name: setTitle → allow-set-title. */
const permFor = (method: string) => `allow-${method.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`;

/**
 * Methods that are NOT window commands — they go through `core:event`'s
 * listen/unlisten, or are pure JS on the object. Listed explicitly so a new one
 * has to be thought about rather than silently exempted by a pattern.
 */
const EVENT_METHODS = new Set([
  "listen",
  "once",
  "emit",
  "emitTo",
  "onCloseRequested",
  "onResized",
  "onMoved",
  "onFocusChanged",
  "onScaleChanged",
  "onThemeChanged",
  "onDragDropEvent",
]);

/** Every `.method(` called on a `getCurrentWindow()` result anywhere in src/. */
function windowMethodCalls(): { file: string; method: string }[] {
  const found: { file: string; method: string }[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e) && !/\.test\.tsx?$/.test(e)) {
        const src = readFileSync(p, "utf8");
        // ⚠ Comments stripped first. This repo has twice had a source-text guard
        // fire on the prose describing the very defect it guards against.
        const code = stripComments(src);
        for (const m of code.matchAll(/getCurrentWindow\(\)\s*\.\s*([A-Za-z]+)\s*\(/g)) {
          found.push({ file: p.slice(p.indexOf("/src/") + 1), method: m[1] });
        }
      }
    }
  };
  walk(HERE(".."));
  return found;
}

test("⚠ the capability file resolves to real permissions — otherwise this proves nothing", { skip: NO_GEN }, () => {
  const granted = grantedPermissions();
  const win = granted.get("core:window");
  assert.ok(win && win.size > 10, `core:window resolved to ${win?.size ?? 0} permissions — the ACL walk is broken`);
  assert.ok(win!.has("allow-title"), "the resolved set is missing a permission core:window:default is known to grant");
  assert.ok(granted.get("core:event")?.has("allow-listen"), "core:event:default did not resolve");
  assert.ok(granted.get("dialog")?.has("allow-open"), "dialog:default did not resolve");
});

test("⚠⚠ the granted window set is READ-ONLY — every mutating operation is absent", { skip: NO_GEN }, () => {
  const win = grantedPermissions().get("core:window")!;
  const mutating = ["allow-destroy", "allow-close", "allow-hide", "allow-minimize", "allow-maximize"];
  const wrongly = mutating.filter((p) => win.has(p));
  assert.deepEqual(
    wrongly,
    [],
    `capabilities/default.json now grants ${wrongly.join(", ")}. That may be correct — but the quit ` +
      "guard's way out is `license_quit` precisely because it does NOT need one of these, and " +
      "widening the window surface should be a decision somebody took on purpose.",
  );
});

test("⚠ the scan actually finds the window calls this app makes", () => {
  const calls = windowMethodCalls();
  assert.ok(calls.length >= 1, "no getCurrentWindow() calls found at all — the scan has stopped matching");
  assert.ok(
    calls.some((c) => c.method === "onCloseRequested"),
    `the quit guard's onCloseRequested was not found. Seen: ${JSON.stringify(calls)}`,
  );
});

test("⚠⚠ every window method src/ calls is one this app is PERMITTED to call", { skip: NO_GEN }, () => {
  const win = grantedPermissions().get("core:window")!;
  const denied = windowMethodCalls()
    .filter((c) => !EVENT_METHODS.has(c.method))
    .filter((c) => !win.has(permFor(c.method)))
    .map((c) => `${c.file} calls .${c.method}() → needs ${permFor(c.method)}, which is NOT granted`);
  assert.deepEqual(
    denied,
    [],
    "these calls typecheck and will be DENIED at runtime, with the rejection swallowed inside " +
      "@tauri-apps/api's async listener — exactly how destroy() left an unquittable window:\n  " +
      denied.join("\n  "),
  );
});
