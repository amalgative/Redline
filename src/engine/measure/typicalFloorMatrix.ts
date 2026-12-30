import type { Markup } from "../scene/markup";
import { spaceForMarkup, type Space } from "../spaces/spaces";

export interface TypicalMultiplierEntry {
  id: string;
  scope: "sheet" | "space";
  page: number;
  spaceId?: string;
  label: string;
  detectedFrom: string;
  multiplier: number;
}

const TAKEOFF_TYPES = new Set(["count", "length", "polylength", "area"]);

const FLOOR_RANGE_RX =
  /\b(?:LEVELS?|FLOORS?|STOREYS?|TIERS?)\s*(\d{1,3})\s*(?:[-–—]|THRU|THROUGH|TO)\s*(\d{1,3})\b/i;
const TYPICAL_COUNT_RX =
  /\bTYP(?:ICAL)?\s*(?:FLOOR|LEVEL|PLAN)?\s*(?:\(|\[)?(\d{1,3})\s*(?:FLOORS?|LEVELS?|STOREYS?|X|×)\b/i;
const SPACE_MULT_RX =
  /\b(?:UNIT|TYPE|APT|ROOM|POD)\s+[A-Z0-9-]+\s*(?:\(|\[|—|-)?\s*(?:X|×|\*)\s*(\d{1,3})\b|\((\d{1,3})\s*UNITS?\)/i;

/**
 * Parse the effective Typical-Floor / Repeating-Unit multiplier stored on a
 * takeoff markup (`custom.takeoffMultiplier`), defaulting to `1`.
 */
export function effectiveMarkupMultiplier(m: Markup): number {
  const raw = m.custom?.takeoffMultiplier;
  if (typeof raw !== "string" || !raw.trim()) return 1;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/**
 * Auto-detect multi-storey Typical Floor sheets (`LEVELS 4-18 TYPICAL`) and
 * repeating Unit-Type `Spaces` (`UNIT B1 × 24`) across a document so takeoff
 * quantities scale without duplicating markups on the canvas.
 */
export function detectTypicalMultipliers(opts: {
  pages: readonly { page: number; sheetLabel: string; textRuns: readonly { str: string }[] }[];
  spaces: readonly Space[];
}): TypicalMultiplierEntry[] {
  const out: TypicalMultiplierEntry[] = [];

  for (const pg of opts.pages) {
    const joined = `${pg.sheetLabel} ${pg.textRuns.map((t) => t.str).join(" ")}`;
    const rangeM = FLOOR_RANGE_RX.exec(joined);
    if (rangeM) {
      const start = Number(rangeM[1]);
      const end = Number(rangeM[2]);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        const count = Math.max(2, Math.min(120, end - start + 1));
        out.push({
          id: `sheet:${pg.page}`,
          scope: "sheet",
          page: pg.page,
          label: `${pg.sheetLabel || `Sheet ${pg.page + 1}`} (Levels ${start}–${end})`,
          detectedFrom: rangeM[0],
          multiplier: count,
        });
        continue;
      }
    }
    const typM = TYPICAL_COUNT_RX.exec(joined);
    if (typM) {
      const count = Number(typM[1]);
      if (Number.isFinite(count) && count >= 2 && count <= 120) {
        out.push({
          id: `sheet:${pg.page}`,
          scope: "sheet",
          page: pg.page,
          label: `${pg.sheetLabel || `Sheet ${pg.page + 1}`} (Typical)`,
          detectedFrom: typM[0],
          multiplier: count,
        });
      }
    }
  }

  for (const sp of opts.spaces) {
    const sm = SPACE_MULT_RX.exec(sp.name);
    if (!sm) continue;
    const count = Number(sm[1] ?? sm[2]);
    if (!Number.isFinite(count) || count < 2 || count > 500) continue;
    out.push({
      id: `space:${sp.id}`,
      scope: "space",
      page: sp.page,
      spaceId: sp.id,
      label: sp.name,
      detectedFrom: sm[0],
      multiplier: count,
    });
  }

  return out;
}

/**
 * Compute undoable `custom.takeoffMultiplier` patches for takeoff markups based
 * on the active Typical-Floor & Repeating-Unit multiplier matrix.
 */
export function applyTypicalMultipliersToMarkups(
  markups: readonly Markup[],
  spaces: readonly Space[],
  entries: readonly TypicalMultiplierEntry[],
): { before: Markup[]; after: Markup[]; touchedCount: number } {
  const sheetMult = new Map<number, number>();
  const spaceMult = new Map<string, number>();
  for (const e of entries) {
    const mult = Number.isFinite(e.multiplier) && e.multiplier > 0 ? Math.round(e.multiplier * 100) / 100 : 1;
    if (e.scope === "sheet") sheetMult.set(e.page, mult);
    else if (e.scope === "space" && e.spaceId) spaceMult.set(e.spaceId, mult);
  }

  const before: Markup[] = [];
  const after: Markup[] = [];

  for (const m of markups) {
    if (!TAKEOFF_TYPES.has(m.type)) continue;
    const sm = sheetMult.get(m.page) ?? 1;
    const sp = spaceForMarkup(spaces, m);
    const spm = sp ? (spaceMult.get(sp.id) ?? 1) : 1;
    const eff = Math.round(sm * spm * 100) / 100;
    const prev = effectiveMarkupMultiplier(m);
    if (Math.abs(eff - prev) < 1e-6) continue;

    const nextCustom: Record<string, string> = { ...(m.custom ?? {}) };
    if (eff === 1) delete nextCustom.takeoffMultiplier;
    else nextCustom.takeoffMultiplier = String(eff);

    before.push(m);
    after.push({ ...m, custom: nextCustom });
  }

  return { before, after, touchedCount: after.length };
}
