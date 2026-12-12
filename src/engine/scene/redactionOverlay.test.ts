import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";

/**
 * `RedactionMarkup.overlayText` — the caption drawn on a redaction box.
 *
 * ⚠⚠ **It was fully implemented on every side except the one that sets it.** The
 * canvas draws it (`MarkupRenderer`), the export bakes it (`drawMarkup`), and the
 * Redaction panel uses it as a row's primary label — while no UI control wrote
 * it and it was absent from `markupPatch`, the zod WHITELIST that strips unknown
 * keys in silence. So `markup.modify` accepted `{overlayText: "CONFIDENTIAL"}`,
 * reported success, ran an undoable command, and changed nothing.
 *
 * This is the `slope` / `cutouts` family the schema's own comment warns about,
 * with one difference worth naming: those were fields that STOPPED working when
 * the model grew. This one never started — there was no moment at which it
 * regressed, so no amount of "it used to work" would have found it.
 *
 * ⚠ The guard reads the MANIFEST's JSON Schema, not the source. `markupPatch` is
 * zod, the manifest is generated from it, and a comment cannot appear in
 * generated output — whereas a `src.includes("overlayText:")` guard would pass on
 * the doc comment that explains the field. The row-menu guard was decoration
 * twice for exactly that reason (HANDOFF 2026-07-29).
 */

let registered = false;
function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

/** The `patch` sub-schema of `markup.modify`, as the MCP client sees it. */
function patchSchema(): { properties: Record<string, unknown> } {
  ensure();
  const tool = conductor.manifest().find((t) => t.name === "markup.modify");
  assert.ok(tool, "markup.modify is not registered");
  const input = tool!.inputSchema as { properties?: Record<string, unknown> };
  const patch = input.properties?.patch as { properties?: Record<string, unknown> } | undefined;
  assert.ok(patch?.properties, "markup.modify has no `patch` object in its schema");
  return patch as { properties: Record<string, unknown> };
}

test("⚠⚠ markup.modify can set a redaction's overlayText", () => {
  assert.ok(
    "overlayText" in patchSchema().properties,
    "`overlayText` is drawn and exported but nothing could set it — add it to markupPatch",
  );
});

test("⚠ coveredText is deliberately NOT patchable — it is the audit trail", () => {
  // It records what a mark covered when it was made, which is what the panel
  // shows a reviewer. A patch key would let the record be rewritten to disagree
  // with the sheet. What it needs is a WRITER (§350 Mark Text for Redaction),
  // not a way to edit the claim after the fact.
  assert.ok(
    !("coveredText" in patchSchema().properties),
    "`coveredText` must stay out of the patch whitelist — see the comment in actions.ts",
  );
});

test("⚠ the guard is not vacuous — the schema really carries the other text fields", () => {
  // If `patchSchema()` silently returned an empty object, both tests above would
  // be meaningless in opposite directions.
  const props = patchSchema().properties;
  for (const known of ["subject", "manualText", "labelComment", "slope"]) {
    assert.ok(known in props, `${known} should already be in the whitelist`);
  }
  assert.ok(Object.keys(props).length > 15, `only ${Object.keys(props).length} patch keys — schema looks empty`);
});

test("⚠ every field the redaction DRAW path reads is either settable or explained", () => {
  // The rule the bug broke, generalised to the type: if the renderer or the
  // exporter reads a field off a redaction, something must be able to write it.
  const patchProps = patchSchema().properties;
  const model = readFileSync(fileURLToPath(new URL("./markup.ts", import.meta.url)), "utf8");
  const iface = model.slice(
    model.indexOf("export interface RedactionMarkup"),
    model.indexOf("}", model.indexOf("export interface RedactionMarkup")),
  );
  const own = [...iface.matchAll(/^\s{2}(\w+)\?*:/gm)].map((m) => m[1]).filter((f) => f !== "type");
  assert.ok(own.length >= 6, `expected the redaction fields, found ${own.join(",")}`);

  // Geometry is set by drawing and by `shiftMarkup`/`reflectMarkup`, not by a
  // patch — that is `markup.modify`'s documented boundary ("without redrawing
  // it"), and listing it here would recreate the ~291-false-positive sweep the
  // HANDOFF warns against.
  const GEOMETRY = new Set(["x", "y", "width", "height"]);
  // Stated exception, with its reason, rather than a narrowed sweep.
  const DELIBERATE = new Map([["coveredText", "audit trail — needs a writer (§350), not a patch key"]]);

  const orphans = own.filter(
    (f) => !GEOMETRY.has(f) && !DELIBERATE.has(f) && !(f in patchProps),
  );
  assert.deepEqual(
    orphans,
    [],
    `redaction fields that nothing can set: ${orphans.join(", ")} — ` +
      "add them to markupPatch or record why not",
  );
});
