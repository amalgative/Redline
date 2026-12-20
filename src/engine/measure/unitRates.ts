import type { TakeoffAssembly } from "./assemblies";

export interface UnitRateEntry {
  assemblyId: string;
  componentId: string;
  unitCost: number;
  label?: string;
}

export interface UnitRatePack {
  format: "amalgative-unit-rates";
  version: 1;
  name: string;
  currency: string;
  region?: string;
  updatedAt: number;
  rates: UnitRateEntry[];
}

export const BUILTIN_UNIT_RATE_PRESETS: readonly UnitRatePack[] = [
  {
    format: "amalgative-unit-rates",
    version: 1,
    name: "Baseline National Commercial",
    currency: "USD",
    region: "National Average",
    updatedAt: 0,
    rates: [
      { assemblyId: "wall-interior-metal", componentId: "studs", unitCost: 9.5, label: "Metal Studs 16\" OC" },
      { assemblyId: "wall-interior-metal", componentId: "track", unitCost: 1.45, label: "Top & Bottom Track" },
      { assemblyId: "wall-interior-metal", componentId: "gwb", unitCost: 18.0, label: "Gypsum Board 4x8" },
      { assemblyId: "concrete-slab", componentId: "concrete-cy", unitCost: 165.0, label: "Ready-Mix Concrete" },
      { assemblyId: "act-ceiling", componentId: "tiles", unitCost: 6.2, label: "2x4 ACT Tiles" },
    ],
  },
  {
    format: "amalgative-unit-rates",
    version: 1,
    name: "High-Cost Urban (+18%)",
    currency: "USD",
    region: "Tier-1 Metro",
    updatedAt: 0,
    rates: [
      { assemblyId: "wall-interior-metal", componentId: "studs", unitCost: 11.21, label: "Metal Studs 16\" OC" },
      { assemblyId: "wall-interior-metal", componentId: "track", unitCost: 1.71, label: "Top & Bottom Track" },
      { assemblyId: "wall-interior-metal", componentId: "gwb", unitCost: 21.24, label: "Gypsum Board 4x8" },
      { assemblyId: "concrete-slab", componentId: "concrete-cy", unitCost: 194.7, label: "Ready-Mix Concrete" },
      { assemblyId: "act-ceiling", componentId: "tiles", unitCost: 7.32, label: "2x4 ACT Tiles" },
    ],
  },
];

/** Export current assembly component unit costs as a shareable `.amrates.json` library. */
export function exportUnitRatesJson(
  assemblies: readonly TakeoffAssembly[],
  meta?: { name?: string; currency?: string; region?: string },
): string {
  const rates: UnitRateEntry[] = [];
  for (const a of assemblies) {
    for (const c of a.components) {
      if (typeof c.unitCost === "number" && Number.isFinite(c.unitCost)) {
        rates.push({
          assemblyId: a.id,
          componentId: c.id,
          unitCost: Number(c.unitCost.toFixed(4)),
          label: c.name,
        });
      }
    }
  }
  const pack: UnitRatePack = {
    format: "amalgative-unit-rates",
    version: 1,
    name: meta?.name?.trim() || "Project Unit Rates",
    currency: meta?.currency?.trim() || "USD",
    ...(meta?.region?.trim() ? { region: meta.region.trim() } : {}),
    updatedAt: Date.now(),
    rates,
  };
  return JSON.stringify(pack, null, 2);
}

/** Parse and validate an `.amrates.json` unit-rate library file. */
export function parseUnitRatesJson(raw: string): UnitRatePack | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Partial<UnitRatePack>;
    if (obj.format !== "amalgative-unit-rates" || !Array.isArray(obj.rates)) return null;
    const rates: UnitRateEntry[] = [];
    for (const r of obj.rates) {
      if (!r || typeof r !== "object") continue;
      const e = r as Partial<UnitRateEntry>;
      if (
        typeof e.assemblyId !== "string" ||
        !e.assemblyId.trim() ||
        typeof e.componentId !== "string" ||
        !e.componentId.trim() ||
        typeof e.unitCost !== "number" ||
        !Number.isFinite(e.unitCost) ||
        e.unitCost < 0
      ) {
        continue;
      }
      rates.push({
        assemblyId: e.assemblyId.trim(),
        componentId: e.componentId.trim(),
        unitCost: Number(e.unitCost.toFixed(4)),
        ...(typeof e.label === "string" && e.label.trim() ? { label: e.label.trim() } : {}),
      });
    }
    return {
      format: "amalgative-unit-rates",
      version: 1,
      name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "Imported Unit Rates",
      currency: typeof obj.currency === "string" && obj.currency.trim() ? obj.currency.trim() : "USD",
      ...(typeof obj.region === "string" && obj.region.trim() ? { region: obj.region.trim() } : {}),
      updatedAt: typeof obj.updatedAt === "number" ? obj.updatedAt : Date.now(),
      rates,
    };
  } catch {
    return null;
  }
}

/** Apply unit-rate overrides from a pack onto assemblies without mutating inputs. */
export function applyUnitRatesToAssemblies(
  assemblies: readonly TakeoffAssembly[],
  pack: UnitRatePack,
): { assemblies: TakeoffAssembly[]; matchedCount: number } {
  const byKey = new Map<string, number>();
  for (const r of pack.rates) {
    byKey.set(`${r.assemblyId}::${r.componentId}`, r.unitCost);
  }
  let matchedCount = 0;
  const next = assemblies.map((a) => ({
    ...a,
    components: a.components.map((c) => {
      const override = byKey.get(`${a.id}::${c.id}`);
      if (override === undefined) return c;
      matchedCount += 1;
      return { ...c, unitCost: override };
    }),
  }));
  return { assemblies: next, matchedCount };
}
