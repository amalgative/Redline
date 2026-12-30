import type { TakeoffAssembly } from "./assemblies";

export interface UnitRateEntry {
  assemblyId: string;
  componentId: string;
  unitCost: number;
  label?: string;
  /** Optional 5D cost-component breakdown (Labor / Material / Equipment / Subcontractor). */
  laborCost?: number;
  materialCost?: number;
  equipmentCost?: number;
  subCost?: number;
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

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQ = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQ = true;
    } else if (ch === ",") {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

/**
 * Export a `UnitRatePack` as an estimator-friendly CSV rate book with explicit
 * Labor, Material, Equipment, Subcontractor, and Total Unit Cost columns.
 */
export function exportUnitRatesCsv(pack: UnitRatePack): string {
  const lines = [
    ["assemblyId", "componentId", "label", "laborCost", "materialCost", "equipmentCost", "subCost", "unitCost"]
      .map(csvCell)
      .join(","),
  ];
  for (const r of pack.rates) {
    lines.push(
      [
        r.assemblyId,
        r.componentId,
        r.label ?? "",
        r.laborCost !== undefined ? r.laborCost.toFixed(4) : "",
        r.materialCost !== undefined ? r.materialCost.toFixed(4) : "",
        r.equipmentCost !== undefined ? r.equipmentCost.toFixed(4) : "",
        r.subCost !== undefined ? r.subCost.toFixed(4) : "",
        r.unitCost.toFixed(4),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n");
}

/**
 * Parse an imported RSMeans-style CSV rate book (`assemblyId,componentId,label,laborCost,materialCost,equipmentCost,subCost,unitCost`).
 * When `unitCost` is omitted/0 and component costs are provided, `unitCost` is computed as their sum.
 */
export function parseUnitRatesCsv(raw: string, packName = "Imported CSV Rate Book"): UnitRatePack | null {
  const rows = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (rows.length < 2) return null;
  const header = parseCsvLine(rows[0]!).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const col = (names: readonly string[]) => header.findIndex((h) => names.includes(h));
  const iAsm = col(["assemblyid", "assembly"]);
  const iComp = col(["componentid", "component"]);
  if (iAsm < 0 || iComp < 0) return null;
  const iLbl = col(["label", "name", "description"]);
  const iLab = col(["laborcost", "labor"]);
  const iMat = col(["materialcost", "material"]);
  const iEq = col(["equipmentcost", "equipment"]);
  const iSub = col(["subcost", "subcontractor", "sub"]);
  const iUnit = col(["unitcost", "totalcost", "rate", "cost"]);

  const numAt = (cells: string[], idx: number): number | undefined => {
    if (idx < 0 || idx >= cells.length) return undefined;
    const cleaned = cells[idx]!.replace(/[$,\s]/g, "");
    if (!cleaned) return undefined;
    const n = Number(cleaned);
    return Number.isFinite(n) && n >= 0 ? Number(n.toFixed(4)) : undefined;
  };

  const rates: UnitRateEntry[] = [];
  for (let i = 1; i < rows.length; i++) {
    const cells = parseCsvLine(rows[i]!);
    const assemblyId = cells[iAsm]?.trim() ?? "";
    const componentId = cells[iComp]?.trim() ?? "";
    if (!assemblyId || !componentId) continue;
    const laborCost = numAt(cells, iLab);
    const materialCost = numAt(cells, iMat);
    const equipmentCost = numAt(cells, iEq);
    const subCost = numAt(cells, iSub);
    const splitSum =
      (laborCost ?? 0) + (materialCost ?? 0) + (equipmentCost ?? 0) + (subCost ?? 0);
    const explicitUnit = numAt(cells, iUnit);
    const unitCost =
      explicitUnit !== undefined && explicitUnit > 0
        ? explicitUnit
        : splitSum > 0
          ? Number(splitSum.toFixed(4))
          : explicitUnit ?? 0;
    const label = iLbl >= 0 ? cells[iLbl]?.trim() : undefined;
    rates.push({
      assemblyId,
      componentId,
      unitCost,
      ...(label ? { label } : {}),
      ...(laborCost !== undefined ? { laborCost } : {}),
      ...(materialCost !== undefined ? { materialCost } : {}),
      ...(equipmentCost !== undefined ? { equipmentCost } : {}),
      ...(subCost !== undefined ? { subCost } : {}),
    });
  }
  if (rates.length === 0) return null;
  return {
    format: "amalgative-unit-rates",
    version: 1,
    name: packName,
    currency: "USD",
    updatedAt: Date.now(),
    rates,
  };
}
