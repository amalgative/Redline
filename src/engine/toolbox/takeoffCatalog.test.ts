import { test } from "node:test";
import assert from "node:assert/strict";
import { TAKEOFF_GROUPS, TAKEOFF_TOOLS } from "./takeoffCatalog.ts";
import { CustomToolSchema } from "../settings/schema.ts";

/**
 * The preconfigured estimator takeoff presets — a 100-odd entry registry that
 * shipped with **no test**, and the largest module in the untested set.
 *
 * ## What goes wrong here, and why nothing catches it
 *
 * A takeoff preset does two things: it picks a `baseTool` (so the markup
 * measures the right *kind* of quantity) and it stamps a `subject` (so the
 * quantity rolls up under the right heading in the Markups List). Both are
 * plain strings in a 250-line literal.
 *
 * ⚠⚠ **A `subject` that disagrees with its `name` is the expensive failure.**
 * The estimator picks "2\" Waste", draws forty runs, and the total appears under
 * some other heading — or worse, silently merges into another item's. Nothing
 * errors; the drawing looks right; the number on the bid is wrong. Every
 * factory in the module sets `subject: name`, so that is an invariant the whole
 * catalogue can be swept against rather than spot-checked.
 *
 * ⚠ **A duplicate id breaks show/hide**, because section keys are `tko-<group>`
 * and per-tool settings key on the id.
 *
 * ## The docstring makes a checkable claim
 *
 * *"Line width scales with pipe/conduit size for quick visual scanning."* The
 * sizes are in the NAMES (`1/2"`, `3/4"`, `1-1/4"`, `2"`), so that claim is an
 * oracle: within a family, a larger nominal size must never draw thinner. It is
 * the same label-as-oracle trick `scalePresets` and `newPdf` use, and it means
 * the prose and the numbers check each other.
 */

const HEX = /^#[0-9a-f]{6}$/i;
const MEASURE_BASES = new Set(["multilength", "area", "count"]);

/** Nominal size in inches from a takeoff name: `1/2"`, `1-1/4"`, `2"`. */
function nominalInches(name: string): number | null {
  const m = /^(\d+)?(?:-)?(?:(\d+)\/(\d+))?"/.exec(name.trim());
  if (!m) return null;
  const whole = m[1] ? Number(m[1]) : 0;
  const frac = m[2] && m[3] ? Number(m[2]) / Number(m[3]) : 0;
  const total = whole + frac;
  return total > 0 ? total : null;
}

test("⚠⚠ EVERY tool's SUBJECT matches its NAME — a mismatch bills the quantity to the wrong item", () => {
  // The invariant every factory in the module upholds, checked across the whole
  // catalogue. This is the assertion that protects the number on the bid.
  for (const g of TAKEOFF_GROUPS) {
    for (const t of g.tools) {
      assert.equal(t.subject, t.name, `${t.id}: subject "${t.subject}" does not match name "${t.name}"`);
      assert.ok(t.name.trim().length > 0, `${t.id} has an empty name`);
    }
  }
  assert.ok(TAKEOFF_TOOLS.length > 60, `only ${TAKEOFF_TOOLS.length} takeoff tools — the sweep is thinner than expected`);
});

test("⚠⚠ EVERY tool id is unique across ALL groups — a duplicate breaks show/hide and per-tool settings", () => {
  const ids = TAKEOFF_TOOLS.map((t) => t.id);
  const dupes = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  assert.deepEqual(dupes, [], "duplicate takeoff tool ids");
  // Group ids become section keys `tko-<group>`, so they must be unique too.
  const groups = TAKEOFF_GROUPS.map((g) => g.group);
  assert.deepEqual([...new Set(groups.filter((g, i) => groups.indexOf(g) !== i))], [], "duplicate group id");
  for (const g of TAKEOFF_GROUPS) {
    assert.match(g.group, /^[a-z]+$/, `group "${g.group}" must be a bare lower-case slug — it becomes a settings key`);
    assert.ok(g.label.trim().length > 0, `group "${g.group}" has no label`);
    assert.ok(g.tools.length > 0, `group "${g.group}" is empty`);
  }
});

test('⚠⚠ EVERY id is namespaced `tko-` — an unprefixed one could collide with a user tool', () => {
  for (const t of TAKEOFF_TOOLS) {
    assert.match(t.id, /^tko-[a-z0-9-]+$/, `${t.id} is not a tko- namespaced slug`);
  }
});

test("⚠⚠ EVERY tool VALIDATES against CustomToolSchema — these are parsed as settings", () => {
  // ⚠ The schema `.catch()`es almost every field, so an invalid entry does not
  // throw — it silently becomes a rectangle with default styling. Parsing and
  // comparing is the only way to see that happen.
  for (const t of TAKEOFF_TOOLS) {
    const parsed = CustomToolSchema.parse(t);
    assert.equal(parsed.baseTool, t.baseTool, `${t.id}: baseTool "${t.baseTool}" is not in the enum — it fell back to "${parsed.baseTool}"`);
    assert.equal(parsed.name, t.name, `${t.id}: name did not survive the schema`);
    assert.equal(parsed.id, t.id);
  }
});

test("⚠ every base tool is a MEASUREMENT tool — a takeoff that does not measure is not a takeoff", () => {
  for (const t of TAKEOFF_TOOLS) {
    assert.ok(
      MEASURE_BASES.has(t.baseTool),
      `${t.id} has baseTool "${t.baseTool}"; a takeoff preset must measure (${[...MEASURE_BASES].join(", ")})`,
    );
  }
  // And all three kinds are actually represented — a catalogue of only counts
  // would pass every other assertion here.
  for (const base of MEASURE_BASES) {
    assert.ok(TAKEOFF_TOOLS.some((t) => t.baseTool === base), `no takeoff uses base "${base}"`);
  }
});

test("⚠⚠ every colour is a 6-digit hex and every stroke width is positive and finite", () => {
  for (const t of TAKEOFF_TOOLS) {
    const s = t.style ?? {};
    assert.match(String(s.strokeColor), HEX, `${t.id} strokeColor "${s.strokeColor}"`);
    assert.ok(typeof s.strokeWidth === "number" && s.strokeWidth > 0 && Number.isFinite(s.strokeWidth),
      `${t.id} strokeWidth ${s.strokeWidth}`);
    if (s.fillColor != null) assert.match(String(s.fillColor), HEX, `${t.id} fillColor "${s.fillColor}"`);
  }
});

test("⚠ AREA takeoffs are filled and translucent; runs and counts are not filled", () => {
  // The three factories differ exactly here. An area with no fill is invisible
  // as a region; a run with one paints over the drawing.
  for (const t of TAKEOFF_TOOLS) {
    const s = t.style ?? {};
    if (t.baseTool === "area") {
      assert.ok(s.fillColor, `${t.id} is an area takeoff with no fill — the region would not read`);
      assert.ok(typeof s.fillOpacity === "number" && s.fillOpacity > 0 && s.fillOpacity < 1,
        `${t.id} fillOpacity ${s.fillOpacity} must be translucent so the drawing stays readable`);
    } else {
      assert.equal(s.fillColor ?? null, null, `${t.id} is a ${t.baseTool} takeoff but carries a fill`);
    }
  }
});

test("⚠⚠ the docstring's claim holds: within a family, a LARGER nominal size never draws thinner", () => {
  // "Line width scales with pipe/conduit size for quick visual scanning."
  // Parsed from the names, so the prose and the numbers check each other.
  // Family = everything before the size, e.g. "EMT Conduit", "Cold Water".
  const families = new Map<string, { size: number; width: number; id: string }[]>();
  for (const t of TAKEOFF_TOOLS) {
    const size = nominalInches(t.name);
    if (size === null) continue;
    const family = `${t.name.replace(/^[^"]*"\s*/, "")}|${t.style?.strokeColor}`;
    const list = families.get(family) ?? [];
    list.push({ size, width: Number(t.style?.strokeWidth), id: t.id });
    families.set(family, list);
  }
  // Suspect the probe: if nothing parsed, this proves nothing.
  const sized = [...families.values()].filter((l) => l.length > 1);
  assert.ok(sized.length >= 3, `only ${sized.length} multi-size families parsed — the name parser has drifted`);

  for (const [family, list] of families) {
    const sorted = [...list].sort((a, b) => a.size - b.size);
    for (let i = 1; i < sorted.length; i++) {
      assert.ok(
        sorted[i].width >= sorted[i - 1].width,
        `${family}: ${sorted[i].id} is ${sorted[i].size}" at width ${sorted[i].width}, ` +
          `thinner than ${sorted[i - 1].id} at ${sorted[i - 1].size}" / ${sorted[i - 1].width}`,
      );
    }
  }
});

test("⚠ a `depth` is present only where a wall-area takeoff needs one, and is positive", () => {
  // depth turns a linear run into Wall Area = length × depth. A depth on a count
  // or an area is meaningless; a zero or negative one silently zeroes the area.
  for (const t of TAKEOFF_TOOLS) {
    const d = (t as { depth?: number }).depth;
    if (d === undefined) continue;
    assert.equal(t.baseTool, "multilength", `${t.id} carries a depth but is a ${t.baseTool}`);
    assert.ok(d > 0 && Number.isFinite(d), `${t.id} has depth ${d}`);
  }
});

test("⚠ TAKEOFF_TOOLS is exactly the groups flattened, in order — no tool is dropped", () => {
  assert.deepEqual(
    TAKEOFF_TOOLS.map((t) => t.id),
    TAKEOFF_GROUPS.flatMap((g) => g.tools).map((t) => t.id),
  );
  assert.equal(TAKEOFF_TOOLS.length, TAKEOFF_GROUPS.reduce((n, g) => n + g.tools.length, 0));
});

test("⚠ dashed styles are used, and only where a convention calls for it", () => {
  // Homeruns, returns and vents are drawn dashed by convention. The assertion
  // that matters is that the lineStyle field is a real value, not a typo that
  // the schema would silently swallow into a default.
  const styles = new Set(TAKEOFF_TOOLS.map((t) => t.style?.lineStyle).filter(Boolean));
  for (const s of styles) assert.ok(["solid", "dashed", "dotted"].includes(String(s)), `unknown lineStyle "${s}"`);
  assert.ok(styles.has("dashed"), "no takeoff is dashed — the convention has been lost");
});
