import { HATCH_IDS, HATCH_LABEL, type HatchId } from "../engine/scene/hatch";
import { customHatchOf, type CustomHatchPattern, type HatchPatternSet } from "../engine/palettes/hatchSets";

/**
 * The Hatch dropdown's entries — §"Hatch / fill patterns" and §796's *"it will appear in the
 * Hatch lists in the hatch dropdowns"*. Pure, so the list a user sees is unit-tested.
 *
 * ⚠⚠ Each entry carries the PATCH it applies: a built-in sets `hatch` and CLEARS
 * `customHatch`, a custom one sets the SNAPSHOT and clears `hatch`, Solid clears both —
 * so no choice can leave a stale field that keeps winning.
 * ⚠ A markup whose custom pattern is not in the palette — edited there since, deleted, or
 * drawn by a colleague — gets an entry of its own, "… (kept in this markup)". Showing it as
 * Solid, or as the palette's newer version of the same name, would misstate what it draws.
 */
export interface HatchChoice {
  value: string;
  label: string;
  hatch: HatchId | undefined;
  customHatch: CustomHatchPattern | undefined;
}

const same = (a: CustomHatchPattern, b: CustomHatchPattern): boolean => JSON.stringify(a) === JSON.stringify(b);

export function hatchChoices(
  shape: { hatch?: HatchId; customHatch?: unknown; fillColor?: string | null },
  sets: readonly HatchPatternSet[],
): HatchChoice[] {
  const out: HatchChoice[] = [{ value: "none", label: "Solid", hatch: undefined, customHatch: undefined }];
  for (const id of HATCH_IDS) out.push({ value: id, label: HATCH_LABEL[id], hatch: id, customHatch: undefined });
  for (const set of sets) {
    for (const p of set.patterns) {
      out.push({ value: `custom:${set.id}/${p.id}`, label: `${p.name} — ${set.name}`, hatch: undefined, customHatch: p });
    }
  }
  const mine = customHatchOf({ customHatch: shape.customHatch, fillColor: shape.fillColor ?? "#000" });
  if (mine && !out.some((c) => c.customHatch && same(c.customHatch, mine))) {
    out.push({ value: "custom:kept", label: `${mine.name} (kept in this markup)`, hatch: undefined, customHatch: mine });
  }
  return out;
}

/** Which entry the dropdown shows for `shape`. */
export function hatchChoiceValue(
  shape: { hatch?: HatchId; customHatch?: unknown; fillColor?: string | null },
  sets: readonly HatchPatternSet[],
): string {
  const mine = customHatchOf({ customHatch: shape.customHatch, fillColor: shape.fillColor ?? "#000" });
  if (mine) {
    const hit = hatchChoices(shape, sets).find((c) => c.customHatch && same(c.customHatch, mine));
    return hit?.value ?? "custom:kept";
  }
  return shape.hatch ?? "none";
}
