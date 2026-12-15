import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../engine/testing/stripComments.ts";
import { shouldHandleModalEscape } from "./useModalEscape.ts";

test("shouldHandleModalEscape closes only on unhandled Escape when active and unblocked", () => {
  assert.equal(
    shouldHandleModalEscape({ key: "Escape", defaultPrevented: false }, { active: true, overlayOpen: false }),
    true,
  );
  assert.equal(
    shouldHandleModalEscape({ key: "Enter", defaultPrevented: false }, { active: true, overlayOpen: false }),
    false,
  );
  assert.equal(
    shouldHandleModalEscape({ key: "Escape", defaultPrevented: true }, { active: true, overlayOpen: false }),
    false,
  );
  assert.equal(
    shouldHandleModalEscape({ key: "Escape", defaultPrevented: false }, { active: false, overlayOpen: false }),
    false,
  );
  assert.equal(
    shouldHandleModalEscape({ key: "Escape", defaultPrevented: false }, { active: true, overlayOpen: true }),
    false,
  );
  assert.equal(
    shouldHandleModalEscape(
      { key: "Escape", defaultPrevented: false },
      { active: true, overlayOpen: true, ignoreOverlayCheck: true },
    ),
    true,
  );
});

function walkTsx(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkTsx(full, out);
    else if (name.endsWith(".tsx") && !name.includes(".test.")) out.push(full);
  }
  return out;
}

test("every modal-backdrop component under src/ui handles Escape", () => {
  const uiDir = fileURLToPath(new URL(".", import.meta.url));
  const modals = walkTsx(uiDir).filter((f) =>
    stripComments(readFileSync(f, "utf8")).includes("modal-backdrop"),
  );
  assert.ok(modals.length >= 45, `only ${modals.length} modals found — scan is vacuous`);

  const missing = modals.filter((f) => {
    const code = stripComments(readFileSync(f, "utf8"));
    return !/useModalEscape\s*\(/.test(code) && !/["']Escape["']/.test(code);
  });
  assert.deepEqual(
    missing.map((f) => f.slice(f.indexOf("/src/") + 1)),
    [],
    "Every modal dialog must support closing/cancelling on Escape",
  );
});
