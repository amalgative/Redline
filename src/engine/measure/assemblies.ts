import type { DocCalibration } from "./calibration";
import { evaluateFormulaExpression, markupMetricValues, validateFormula } from "../scene/customColumns";
import type { Markup } from "../scene/markup";
import { effectiveMarkupMultiplier } from "./typicalFloorMatrix";

export interface AssemblyComponent {
  id: string;
  name: string;
  unit: string;
  formula: string;
  unitCost?: number;
}

export interface TakeoffAssembly {
  id: string;
  name: string;
  description?: string;
  components: readonly AssemblyComponent[];
}

export interface AssemblyOutputLine {
  assemblyId: string;
  assemblyName: string;
  componentId: string;
  componentName: string;
  unit: string;
  quantity: number;
  unitCost?: number;
  totalCost?: number;
}

export interface AssemblyRollupRow {
  assemblyId: string;
  assemblyName: string;
  componentId: string;
  componentName: string;
  unit: string;
  quantity: number;
  totalCost: number;
  markupIds: string[];
  /** Exact per-markup contribution so space/subject/CSI rollups allocate proportionally. */
  perMarkup?: Record<string, { quantity: number; totalCost: number }>;
}

export const BUILTIN_TAKEOFF_ASSEMBLIES: readonly TakeoffAssembly[] = [
  {
    id: "wall-interior-metal",
    name: "Interior Metal Stud Partition",
    description: "Std 3-5/8\" @ 16\" OC with double-sided GWB & acoustic batt (uses Depth or 9 ft default)",
    components: [
      { id: "studs", name: "Metal Studs 16\" OC", unit: "ea", formula: "CEIL(Length / 1.3333) + 1", unitCost: 9.5 },
      { id: "track", name: "Top & Bottom Track", unit: "LF", formula: "ROUND(Length * 2, 1)", unitCost: 1.45 },
      {
        id: "gwb",
        name: "Gypsum Board 4x8 (2 Sides, 10% waste)",
        unit: "sheets",
        formula: "CEIL(IF(WallArea > 0, WallArea, Length * 9) * 2 / 32 * 1.1)",
        unitCost: 18.0,
      },
      {
        id: "insul",
        name: "Acoustic Batt Insulation",
        unit: "SF",
        formula: "ROUND(IF(WallArea > 0, WallArea, Length * 9), 1)",
        unitCost: 0.95,
      },
    ],
  },
  {
    id: "concrete-slab",
    name: "Concrete Slab-on-Grade",
    description: "Area-based slab assembly with concrete CY (uses Depth or 4\" default), vapor barrier & #4 rebar",
    components: [
      {
        id: "concrete-cy",
        name: "Ready-Mix Concrete (5% waste)",
        unit: "CY",
        formula: "ROUND(IF(Volume > 0, Volume, Area * 0.3333) / 27 * 1.05, 2)",
        unitCost: 165.0,
      },
      { id: "vapor-barrier", name: "Vapor Barrier 15-mil (10% lap)", unit: "SF", formula: "ROUND(Area * 1.1, 1)", unitCost: 0.42 },
      { id: "rebar", name: "#4 Rebar Grid @ 18\" OC", unit: "LF", formula: "ROUND(Area / 1.5 * 2, 1)", unitCost: 1.1 },
    ],
  },
  {
    id: "act-ceiling",
    name: "Acoustical Ceiling Tile (2x4)",
    description: "2x4 suspended acoustical ceiling tiles, runners, cross-tees, and hanger wires",
    components: [
      { id: "tiles", name: "2x4 ACT Tiles (5% waste)", unit: "tiles", formula: "CEIL(Area / 8 * 1.05)", unitCost: 6.2 },
      { id: "main-runners", name: "12' Main Runners", unit: "LF", formula: "ROUND(Area * 0.25, 1)", unitCost: 1.3 },
      { id: "cross-tees", name: "4' Cross Tees", unit: "LF", formula: "ROUND(Area * 0.75, 1)", unitCost: 1.15 },
      { id: "wires", name: "12ga Hanger Wires", unit: "ea", formula: "CEIL(Area / 16)", unitCost: 0.55 },
    ],
  },
  {
    id: "mep-duct-galv",
    name: "HVAC Galvanized Ductwork (CSI 23)",
    description: "Linear ductwork run with hangers, insulation wrap, and sealant allowance",
    components: [
      { id: "duct-lf", name: "Galvanized Sheet Metal Duct", unit: "LF", formula: "ROUND(Length * 1.05, 1)", unitCost: 24.5 },
      { id: "duct-hangers", name: "Trapeze Hangers @ 8' OC", unit: "ea", formula: "CEIL(Length / 8) + 1", unitCost: 14.0 },
      { id: "duct-insul", name: "2\" FSK Duct Wrap Insulation", unit: "LF", formula: "ROUND(Length * 1.08, 1)", unitCost: 5.25 },
    ],
  },
  {
    id: "mep-pipe-copper",
    name: "Plumbing Copper Piping (CSI 22)",
    description: "Type L copper pipe run with clevis hangers and fiberglass pipe insulation",
    components: [
      { id: "pipe-lf", name: "Type L Copper Pipe (5% waste)", unit: "LF", formula: "ROUND(Length * 1.05, 1)", unitCost: 16.8 },
      { id: "pipe-hangers", name: "Clevis Hangers @ 6' OC", unit: "ea", formula: "CEIL(Length / 6) + 1", unitCost: 8.5 },
      { id: "pipe-insul", name: "1\" Fiberglass Pipe Insulation", unit: "LF", formula: "ROUND(Length, 1)", unitCost: 3.4 },
    ],
  },
  {
    id: "mep-conduit-emt",
    name: "Electrical EMT Conduit & Wire (CSI 26)",
    description: "3/4\" EMT conduit run with couplings, straps, and 3x #12 THHN conductors",
    components: [
      { id: "emt-lf", name: "3/4\" EMT Conduit", unit: "LF", formula: "ROUND(Length * 1.05, 1)", unitCost: 3.9 },
      { id: "thhn-lf", name: "#12 THHN Copper Wire (3 conductors)", unit: "LF", formula: "ROUND(Length * 3.15, 1)", unitCost: 0.45 },
      { id: "emt-straps", name: "EMT Straps & Couplings @ 10' OC", unit: "ea", formula: "CEIL(Length / 10) + 1", unitCost: 2.75 },
    ],
  },
  {
    id: "civil-earthwork-grading",
    name: "Sitework Cut/Fill Grading (CSI 31)",
    description: "Grading & excavation area allowance with fine grading & compaction",
    components: [
      { id: "fine-grade", name: "Fine Grading & Compaction", unit: "SF", formula: "ROUND(Area, 1)", unitCost: 0.65 },
      { id: "base-stone", name: "6\" Crushed Aggregate Base", unit: "CY", formula: "ROUND(Area * 0.5 / 27 * 1.08, 2)", unitCost: 48.0 },
    ],
  },
  {
    id: "roofing-pitched-shingle",
    name: "Pitched Asphalt Shingle / Membrane Roof (CSI 07)",
    description: "Pitched roof surface (uses AreaMarkup.slope automatically) with underlayment & ridge cap",
    components: [
      { id: "roof-sq", name: "Roofing Squares (10% pitch/hip waste)", unit: "SQ", formula: "ROUND(Area / 100 * 1.1, 2)", unitCost: 345.0 },
      { id: "underlayment", name: "Synthetic Underlayment", unit: "SF", formula: "ROUND(Area * 1.08, 1)", unitCost: 0.55 },
      { id: "ridge-cap", name: "Ridge & Starter Strip", unit: "LF", formula: "ROUND(IF(Length > 0, Length, Area * 0.12) * 0.35, 1)", unitCost: 4.25 },
    ],
  },
  {
    id: "finish-floor-resilient",
    name: "Resilient / LVT / Carpet Flooring (CSI 09)",
    description: "Commercial resilient flooring with adhesive & 8% cutting waste",
    components: [
      { id: "resilient-sf", name: "Resilient / LVT Flooring (8% waste)", unit: "SF", formula: "ROUND(Area * 1.08, 1)", unitCost: 5.85 },
      { id: "floor-prep", name: "Subfloor Prep & Adhesive", unit: "SF", formula: "ROUND(Area, 1)", unitCost: 0.95 },
    ],
  },
  {
    id: "finish-floor-concrete",
    name: "Sealed / Polished Concrete Floor (CSI 09)",
    description: "Exposed concrete floor densifier & satin sealer",
    components: [
      { id: "sealed-conc-sf", name: "Concrete Densifier & Sealer", unit: "SF", formula: "ROUND(Area, 1)", unitCost: 4.2 },
    ],
  },
  {
    id: "finish-floor-tile",
    name: "Ceramic / Porcelain Floor Tile (CSI 09)",
    description: "Porcelain floor tile with thinset mortar, grout & 10% waste",
    components: [
      { id: "tile-sf", name: "Porcelain Floor Tile (10% waste)", unit: "SF", formula: "ROUND(Area * 1.1, 1)", unitCost: 11.5 },
      { id: "thinset-grout", name: "Thinset Mortar & Epoxy Grout", unit: "SF", formula: "ROUND(Area, 1)", unitCost: 1.85 },
    ],
  },
  {
    id: "finish-wall-paint",
    name: "Interior Wall Paint 2-Coat (CSI 09)",
    description: "Primer + 2 finish coats latex wall paint (uses WallArea or Length × 9 ft)",
    components: [
      { id: "paint-sf", name: "2-Coat Interior Wall Paint", unit: "SF", formula: "ROUND(IF(WallArea > 0, WallArea, Length * 9), 1)", unitCost: 1.65 },
    ],
  },
  {
    id: "finish-wall-base",
    name: "4\" Rubber / Vinyl Cove Base (CSI 09)",
    description: "4-inch resilient wall base with adhesive & 5% waste",
    components: [
      { id: "cove-base-lf", name: "4\" Rubber Cove Base (5% waste)", unit: "LF", formula: "ROUND(Length * 1.05, 1)", unitCost: 3.4 },
    ],
  },
  {
    id: "exterior-siding-cladding",
    name: "Exterior Fiber-Cement / Metal Panel Siding (CSI 07)",
    description: "Net elevation cladding area (after window/door cutouts) with WRB housewrap & fasteners",
    components: [
      { id: "siding-sf", name: "Fiber-Cement / Metal Siding (10% waste)", unit: "SF", formula: "ROUND(Area * 1.1, 1)", unitCost: 14.75 },
      { id: "wrb-sf", name: "Weather-Resistive Barrier & Furring", unit: "SF", formula: "ROUND(Area * 1.08, 1)", unitCost: 1.95 },
    ],
  },
  {
    id: "exterior-masonry-veneer",
    name: "Exterior Brick / CMU Masonry Veneer (CSI 04)",
    description: "Running-bond masonry veneer with ties, mortar & cavity flashing",
    components: [
      { id: "masonry-sf", name: "Brick / Architectural CMU Veneer (6% waste)", unit: "SF", formula: "ROUND(Area * 1.06, 1)", unitCost: 26.5 },
    ],
  },
  {
    id: "exterior-trim-flashing",
    name: "Exterior Window/Corner Trim, Flashing & Sealant (CSI 07)",
    description: "Head/jamb/sill metal flashing, backer rod & elastomeric perimeter sealant",
    components: [
      { id: "flashing-lf", name: "Metal Flashing, Trim & Sealant (5% waste)", unit: "LF", formula: "ROUND(Length * 1.05, 1)", unitCost: 6.8 },
    ],
  },
  {
    id: "plumbing-sanitary-dwv",
    name: "Plumbing Sanitary / Storm / Vent DWV Piping (CSI 22)",
    description: "No-hub cast-iron / Schedule 40 PVC gravity DWV piping with hangers & couplings",
    components: [
      { id: "dwv-lf", name: "Sanitary / Storm DWV Pipe (6% waste)", unit: "LF", formula: "ROUND(Length * 1.06, 1)", unitCost: 22.4 },
      { id: "dwv-hangers", name: "DWV Clevis Hangers @ 5' OC", unit: "ea", formula: "CEIL(Length / 5) + 1", unitCost: 11.0 },
    ],
  },
  {
    id: "plumbing-fixture-commercial",
    name: "Commercial Plumbing Fixture Allowance (CSI 22)",
    description: "Commercial fixture rough-in, carrier, valve & trim allowance",
    components: [
      { id: "fixture-ea", name: "Commercial Plumbing Fixture & Trim", unit: "ea", formula: "IF(Count > 0, Count, 1)", unitCost: 1150.0 },
    ],
  },
  {
    id: "electrical-luminaire-led",
    name: "Commercial LED Luminaire & Whip (CSI 26)",
    description: "LED fixture, seismic support wires & MC fixture whip",
    components: [
      { id: "luminaire-ea", name: "LED Luminaire & Fixture Whip", unit: "ea", formula: "IF(Count > 0, Count, 1)", unitCost: 285.0 },
    ],
  },
  {
    id: "electrical-device-branch",
    name: "Electrical / Fire-Alarm Device & Box (CSI 26/28)",
    description: "Commercial receptacle, switch, or fire-alarm device with 4S box & mud ring",
    components: [
      { id: "device-ea", name: "Branch Device, Backbox & Coverplate", unit: "ea", formula: "IF(Count > 0, Count, 1)", unitCost: 145.0 },
    ],
  },
];

export function resolveAssemblies(custom?: readonly TakeoffAssembly[]): TakeoffAssembly[] {
  const byId = new Map<string, TakeoffAssembly>();
  for (const a of BUILTIN_TAKEOFF_ASSEMBLIES) byId.set(a.id, a);
  for (const c of custom ?? []) byId.set(c.id, c);
  return [...byId.values()];
}

export function evaluateAssemblyForMarkup(
  assembly: TakeoffAssembly,
  markup: Markup,
  cal: DocCalibration | null,
): AssemblyOutputLine[] {
  const vars = markupMetricValues(markup, cal);
  const out: AssemblyOutputLine[] = [];
  for (const comp of assembly.components) {
    const res = evaluateFormulaExpression(comp.formula, vars);
    const qty = res.num !== null && Number.isFinite(res.num) ? Math.max(0, res.num) : 0;
    const totalCost = comp.unitCost !== undefined ? Number((qty * comp.unitCost).toFixed(2)) : undefined;
    out.push({
      assemblyId: assembly.id,
      assemblyName: assembly.name,
      componentId: comp.id,
      componentName: comp.name,
      unit: comp.unit,
      quantity: qty,
      ...(comp.unitCost !== undefined ? { unitCost: comp.unitCost } : {}),
      ...(totalCost !== undefined ? { totalCost } : {}),
    });
  }
  return out;
}

export function rollupAssemblies(
  markups: readonly Markup[],
  assemblies: readonly TakeoffAssembly[],
  cal: DocCalibration | null,
): AssemblyRollupRow[] {
  const byId = new Map(assemblies.map((a) => [a.id, a]));
  const rows = new Map<string, AssemblyRollupRow>();

  for (const m of markups) {
    if (!m.assemblyId) continue;
    const asm = byId.get(m.assemblyId);
    if (!asm) continue;
    const mult = effectiveMarkupMultiplier(m);
    const lines = evaluateAssemblyForMarkup(asm, m, cal);
    for (const line of lines) {
      const scaledQty = Number((line.quantity * mult).toFixed(4));
      const scaledCost = Number(((line.totalCost ?? 0) * mult).toFixed(2));
      const k = `${line.assemblyId}::${line.componentId}`;
      const existing = rows.get(k);
      if (!existing) {
        rows.set(k, {
          assemblyId: line.assemblyId,
          assemblyName: line.assemblyName,
          componentId: line.componentId,
          componentName: line.componentName,
          unit: line.unit,
          quantity: scaledQty,
          totalCost: scaledCost,
          markupIds: [m.id],
          perMarkup: { [m.id]: { quantity: scaledQty, totalCost: scaledCost } },
        });
      } else {
        existing.quantity = Number((existing.quantity + scaledQty).toFixed(4));
        existing.totalCost = Number((existing.totalCost + scaledCost).toFixed(2));
        if (!existing.markupIds.includes(m.id)) existing.markupIds.push(m.id);
        const pm = (existing.perMarkup ??= {});
        const prev = pm[m.id];
        pm[m.id] = {
          quantity: Number(((prev?.quantity ?? 0) + scaledQty).toFixed(4)),
          totalCost: Number(((prev?.totalCost ?? 0) + scaledCost).toFixed(2)),
        };
      }
    }
  }
  return [...rows.values()];
}

/** Validate an assembly component formula expression using custom-column formula rules. */
export function validateAssemblyFormula(formula: string): { ok: boolean; error?: string } {
  if (!formula.trim()) return { ok: false, error: "Formula cannot be empty." };
  const err = validateFormula(formula, [], "__assembly__");
  return err ? { ok: false, error: err } : { ok: true };
}

/** Serialize an assembly library as pretty JSON for backup or team sharing. */
export function serializeAssembliesJson(assemblies: readonly TakeoffAssembly[]): string {
  return JSON.stringify(
    assemblies.map((a) => ({
      id: a.id,
      name: a.name,
      ...(a.description ? { description: a.description } : {}),
      components: a.components.map((c) => ({
        id: c.id,
        name: c.name,
        unit: c.unit,
        formula: c.formula,
        ...(c.unitCost !== undefined && Number.isFinite(c.unitCost) ? { unitCost: c.unitCost } : {}),
      })),
    })),
    null,
    2,
  );
}

/** Parse and validate a JSON assembly library payload. */
export function parseAssembliesJson(raw: string): { assemblies: TakeoffAssembly[]; errors: string[] } {
  const errors: string[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return { assemblies: [], errors: [`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { assemblies?: unknown[] }).assemblies)
      ? (parsed as { assemblies: unknown[] }).assemblies
      : null;
  if (!list) return { assemblies: [], errors: ["Expected a JSON array of takeoff assemblies."] };

  const out: TakeoffAssembly[] = [];
  list.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object") {
      errors.push(`Assembly #${idx + 1} is not an object.`);
      return;
    }
    const obj = entry as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    const description = typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : undefined;
    if (!id || !name) {
      errors.push(`Assembly #${idx + 1} requires non-empty id and name.`);
      return;
    }
    if (!Array.isArray(obj.components) || obj.components.length === 0) {
      errors.push(`Assembly "${name}" must include at least one component.`);
      return;
    }
    const comps: AssemblyComponent[] = [];
    for (let ci = 0; ci < obj.components.length; ci++) {
      const c = obj.components[ci];
      if (!c || typeof c !== "object") {
        errors.push(`Assembly "${name}" component #${ci + 1} is invalid.`);
        continue;
      }
      const co = c as Record<string, unknown>;
      const cid = typeof co.id === "string" ? co.id.trim() : "";
      const cname = typeof co.name === "string" ? co.name.trim() : "";
      const unit = typeof co.unit === "string" ? co.unit.trim() : "";
      const formula = typeof co.formula === "string" ? co.formula.trim() : "";
      const rawCost = co.unitCost;
      const unitCost =
        rawCost === undefined || rawCost === null || rawCost === ""
          ? undefined
          : typeof rawCost === "number" && Number.isFinite(rawCost) && rawCost >= 0
            ? rawCost
            : NaN;
      if (!cid || !cname || !unit) {
        errors.push(`Assembly "${name}" component #${ci + 1} requires id, name, and unit.`);
        continue;
      }
      if (unitCost !== undefined && Number.isNaN(unitCost)) {
        errors.push(`Assembly "${name}" component "${cname}" has an invalid unitCost.`);
        continue;
      }
      const check = validateAssemblyFormula(formula);
      if (!check.ok) {
        errors.push(`Assembly "${name}" component "${cname}": ${check.error}`);
        continue;
      }
      comps.push({
        id: cid,
        name: cname,
        unit,
        formula,
        ...(unitCost !== undefined ? { unitCost } : {}),
      });
    }
    if (comps.length > 0) {
      out.push({ id, name, ...(description ? { description } : {}), components: comps });
    }
  });
  return { assemblies: out, errors };
}

function csvCell(val: string | number | undefined): string {
  const s = val === undefined ? "" : String(val);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let inQuotes = false;
  const src = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"' && cur.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cur);
      cur = "";
    } else if (ch === "\n") {
      row.push(cur);
      if (row.some((c) => c.trim().length > 0)) rows.push(row);
      row = [];
      cur = "";
    } else {
      cur += ch;
    }
  }
  row.push(cur);
  if (row.some((c) => c.trim().length > 0)) rows.push(row);
  return rows;
}

/** Export assemblies and component unit costs as a standard CSV catalog. */
export function exportCostCatalogCsv(assemblies: readonly TakeoffAssembly[]): string {
  const lines = ["Assembly ID,Assembly Name,Component ID,Component Name,Unit,Formula,Unit Cost"];
  for (const a of assemblies) {
    for (const c of a.components) {
      lines.push(
        [a.id, a.name, c.id, c.name, c.unit, c.formula, c.unitCost ?? ""]
          .map(csvCell)
          .join(","),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Import or update takeoff assemblies & unit costs from a CSV catalog.
 * Matches existing assemblies/components by ID (preserving unaffected items cleanly).
 */
export function importCostCatalogCsv(
  csv: string,
  existing: readonly TakeoffAssembly[],
): { assemblies: TakeoffAssembly[]; updatedCount: number; createdCount: number; errors: string[] } {
  const rows = parseCsvRows(csv);
  if (rows.length === 0) return { assemblies: [...existing], updatedCount: 0, createdCount: 0, errors: ["CSV is empty."] };

  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const colIdx = (aliases: string[], fallback: number): number => {
    const found = header.findIndex((h) => aliases.includes(h));
    return found >= 0 ? found : fallback;
  };
  const iAsmId = colIdx(["assembly id", "assembly_id", "assemblyid"], 0);
  const iAsmName = colIdx(["assembly name", "assembly_name", "assembly"], 1);
  const iCompId = colIdx(["component id", "component_id", "componentid"], 2);
  const iCompName = colIdx(["component name", "component_name", "component"], 3);
  const iUnit = colIdx(["unit"], 4);
  const iFormula = colIdx(["formula"], 5);
  const iCost = colIdx(["unit cost", "unit_cost", "unitcost", "cost"], 6);
  const startRow = header.some((h) => h.includes("assembly") || h.includes("component") || h === "formula") ? 1 : 0;

  const byId = new Map<string, { id: string; name: string; description?: string; components: AssemblyComponent[] }>();
  for (const a of existing) {
    byId.set(a.id, {
      id: a.id,
      name: a.name,
      ...(a.description ? { description: a.description } : {}),
      components: a.components.map((c) => ({ ...c })),
    });
  }

  let updatedCount = 0;
  let createdCount = 0;
  const errors: string[] = [];

  for (let r = startRow; r < rows.length; r++) {
    const cells = rows[r]!;
    const asmId = (cells[iAsmId] ?? "").trim();
    const asmName = (cells[iAsmName] ?? "").trim();
    const compId = (cells[iCompId] ?? "").trim();
    const compName = (cells[iCompName] ?? "").trim();
    const unit = (cells[iUnit] ?? "").trim();
    const formula = (cells[iFormula] ?? "").trim();
    const costRaw = (cells[iCost] ?? "").trim();
    if (!asmId || !compId) {
      errors.push(`Row ${r + 1}: missing Assembly ID or Component ID.`);
      continue;
    }
    let unitCost: number | undefined;
    if (costRaw !== "") {
      const cleaned = costRaw.replace(/[$,]/g, "");
      const parsed = Number(cleaned);
      if (!Number.isFinite(parsed) || parsed < 0) {
        errors.push(`Row ${r + 1}: invalid Unit Cost "${costRaw}".`);
        continue;
      }
      unitCost = parsed;
    }

    let asm = byId.get(asmId);
    if (!asm) {
      const check = validateAssemblyFormula(formula || "1");
      if (!asmName || !compName || !unit || !formula || !check.ok) {
        errors.push(`Row ${r + 1}: new assembly "${asmId}" requires Name, Component Name, Unit, and valid Formula${check.ok ? "" : ` (${check.error})`}.`);
        continue;
      }
      asm = { id: asmId, name: asmName, components: [] };
      byId.set(asmId, asm);
      createdCount += 1;
    } else if (asmName) {
      asm.name = asmName;
    }

    const existingComp = asm.components.find((c) => c.id === compId);
    if (existingComp) {
      if (formula) {
        const check = validateAssemblyFormula(formula);
        if (!check.ok) {
          errors.push(`Row ${r + 1} (${compId}): ${check.error}`);
          continue;
        }
        existingComp.formula = formula;
      }
      if (compName) existingComp.name = compName;
      if (unit) existingComp.unit = unit;
      if (costRaw !== "") existingComp.unitCost = unitCost;
      updatedCount += 1;
    } else {
      const check = validateAssemblyFormula(formula);
      if (!compName || !unit || !formula || !check.ok) {
        errors.push(`Row ${r + 1}: new component "${compId}" requires Component Name, Unit, and valid Formula.`);
        continue;
      }
      asm.components.push({
        id: compId,
        name: compName,
        unit,
        formula,
        ...(unitCost !== undefined ? { unitCost } : {}),
      });
      updatedCount += 1;
    }
  }

  return { assemblies: [...byId.values()], updatedCount, createdCount, errors };
}

export type CsiPackId = "div-03-concrete" | "div-09-finishes" | "div-23-hvac" | "div-26-electrical";

export interface CsiMasterformatPack {
  id: CsiPackId;
  csiDivision: string;
  label: string;
  description: string;
  assemblies: readonly TakeoffAssembly[];
}

export const CSI_MASTERFORMAT_PACKS: readonly CsiMasterformatPack[] = [
  {
    id: "div-03-concrete",
    csiDivision: "03",
    label: "Div 03 — Concrete & Formwork",
    description: "Strip footings, rebar, formwork, and elevated deck slabs.",
    assemblies: [
      {
        id: "csi-03-strip-footing",
        name: "03 30 00 Strip Footing & Rebar",
        description: "Continuous footing concrete (CY), edge forms, and #5 bar.",
        components: [
          { id: "footing-cy", name: "3500 PSI Concrete", unit: "CY", formula: "ROUND((Area * IF(Depth > 0, Depth, 1.5)) / 27 * 1.05, 2)", unitCost: 172 },
          { id: "edge-forms", name: "Edge Formwork", unit: "SF", formula: "ROUND(Length * IF(Depth > 0, Depth, 1.5) * 2, 1)", unitCost: 4.25 },
          { id: "rebar-lf", name: "#5 Continuous Rebar (3x)", unit: "LF", formula: "ROUND(Length * 3 * 1.1, 1)", unitCost: 1.85 },
        ],
      },
      {
        id: "csi-03-elevated-deck",
        name: "03 31 00 Elevated Metal-Deck Slab",
        description: "Lightweight fill concrete, welded wire fabric, and deck shoring.",
        components: [
          { id: "deck-cy", name: "4000 PSI Fill Concrete", unit: "CY", formula: "ROUND((Area * IF(Depth > 0, Depth, 0.5)) / 27 * 1.04, 2)", unitCost: 185 },
          { id: "wwf-sf", name: "6x6 W2.9 WWF Mesh", unit: "SF", formula: "CEIL(Area * 1.15)", unitCost: 0.78 },
          { id: "shoring-sf", name: "Temporary Shoring", unit: "SF", formula: "ROUND(Area, 1)", unitCost: 3.5 },
        ],
      },
    ],
  },
  {
    id: "div-09-finishes",
    csiDivision: "09",
    label: "Div 09 — Finishes & Framing",
    description: "Fire-rated shaft/partition GWB assemblies and resilient flooring.",
    assemblies: [
      {
        id: "csi-09-rated-partition",
        name: "09 29 00 Fire-Rated GWB Partition",
        description: "Double-layer 5/8 Type X gypsum, track, and acoustic sealant.",
        components: [
          { id: "gwb-58", name: "5/8\" Type X GWB (4 Layers)", unit: "sheets", formula: "CEIL((WallArea * 4) / 32 * 1.1)", unitCost: 18.4 },
          { id: "track-lf", name: "3-5/8\" Runner Track", unit: "LF", formula: "ROUND(Length * 2 * 1.05, 1)", unitCost: 2.15 },
          { id: "sealant-tubes", name: "Acoustic / Fire Sealant", unit: "tubes", formula: "CEIL(Length / 25)", unitCost: 6.5 },
        ],
      },
      {
        id: "csi-09-resilient-floor",
        name: "09 65 00 Resilient LVT & Cove Base",
        description: "Luxury vinyl tile with 8% waste, adhesive, and 4\" vinyl base.",
        components: [
          { id: "lvt-sf", name: "20-mil Commercial LVT", unit: "SF", formula: "CEIL(Area * 1.08)", unitCost: 4.6 },
          { id: "cove-base", name: "4\" Rubber Cove Base", unit: "LF", formula: "CEIL(Length * 1.05)", unitCost: 2.1 },
          { id: "adhesive-gal", name: "Pressure-Sensitive Adhesive", unit: "gal", formula: "CEIL(Area / 180)", unitCost: 42 },
        ],
      },
    ],
  },
  {
    id: "div-23-hvac",
    csiDivision: "23",
    label: "Div 23 — HVAC Duct & Piping",
    description: "Galvanized rectangular ductwork, liner, hangers, and chilled water piping.",
    assemblies: [
      {
        id: "csi-23-galv-duct",
        name: "23 31 00 Rectangular Supply Ductwork",
        description: "Galvanized sheet metal by weight, acoustic liner, and trapeze hangers.",
        components: [
          { id: "sheet-lbs", name: "Galvanized Sheet Metal", unit: "lbs", formula: "ROUND(Length * 6.4 * 1.1, 1)", unitCost: 2.85 },
          { id: "liner-sf", name: "1\" Acoustic Duct Liner", unit: "SF", formula: "CEIL(Length * 4 * 1.08)", unitCost: 1.95 },
          { id: "trapeze-ea", name: "Trapeze Hanger Assemblies", unit: "ea", formula: "CEIL(Length / 8) + 1", unitCost: 14.5 },
        ],
      },
      {
        id: "csi-23-hydronic-pipe",
        name: "23 21 00 Insulated CHW / HHW Piping",
        description: "Schedule 40 black steel pipe, fiberglass insulation, and fittings.",
        components: [
          { id: "pipe-lf", name: "2\" Sch 40 Steel Pipe", unit: "LF", formula: "ROUND(Length * 1.05, 1)", unitCost: 28 },
          { id: "insul-lf", name: "1.5\" ASJ Pipe Insulation", unit: "LF", formula: "CEIL(Length * 1.05)", unitCost: 7.25 },
          { id: "fittings-ea", name: "Welded / Grooved Fittings", unit: "ea", formula: "CEIL(Count + Length / 20)", unitCost: 32 },
        ],
      },
    ],
  },
  {
    id: "div-26-electrical",
    csiDivision: "26",
    label: "Div 26 — Electrical Power & Lighting",
    description: "EMT branch conduit, THHN conductor pulls, and LED troffer fixtures.",
    assemblies: [
      {
        id: "csi-26-branch-emt",
        name: "26 05 33 3/4\" EMT Branch Homerun",
        description: "EMT conduit, 3x #12 THHN conductors, and conduit straps.",
        components: [
          { id: "emt-lf", name: "3/4\" EMT Conduit", unit: "LF", formula: "CEIL(Length * 1.08)", unitCost: 3.4 },
          { id: "thhn-lf", name: "#12 THHN Copper Wire (3x)", unit: "LF", formula: "CEIL(Length * 3 * 1.15)", unitCost: 0.62 },
          { id: "straps-ea", name: "Minerallac Straps", unit: "ea", formula: "CEIL(Length / 8) + 1", unitCost: 2.4 },
        ],
      },
      {
        id: "csi-26-led-troffer",
        name: "26 51 00 2x4 LED Troffer Package",
        description: "Fixture count, 6' MC whip, and zoned occupancy sensor allowance.",
        components: [
          { id: "fixture-ea", name: "2x4 LED Troffer", unit: "ea", formula: "CEIL(Count)", unitCost: 165 },
          { id: "whip-ea", name: "6' Modular MC Whip", unit: "ea", formula: "CEIL(Count)", unitCost: 24 },
          { id: "sensor-ea", name: "Occupancy Sensor", unit: "ea", formula: "CEIL(Count * 0.25)", unitCost: 58 },
        ],
      },
    ],
  },
];

/**
 * Merge a CSI MasterFormat assembly pack into the caller's custom assembly
 * list, returning the updated list plus added/updated counts.
 */
export function mergeCsiPackAssemblies(
  existingCustom: readonly TakeoffAssembly[],
  packId: CsiPackId,
): { assemblies: TakeoffAssembly[]; addedCount: number; updatedCount: number; packLabel: string } {
  const pack = CSI_MASTERFORMAT_PACKS.find((p) => p.id === packId) ?? CSI_MASTERFORMAT_PACKS[0]!;
  const out: TakeoffAssembly[] = existingCustom.map((a) => ({
    ...a,
    components: a.components.map((c) => ({ ...c })),
  }));
  const idxById = new Map<string, number>();
  out.forEach((a, idx) => idxById.set(a.id, idx));

  let addedCount = 0;
  let updatedCount = 0;
  for (const src of pack.assemblies) {
    const clone: TakeoffAssembly = {
      id: src.id,
      name: src.name,
      ...(src.description ? { description: src.description } : {}),
      components: src.components.map((c) => ({ ...c })),
    };
    const existingIdx = idxById.get(clone.id);
    if (existingIdx !== undefined) {
      out[existingIdx] = clone;
      updatedCount += 1;
    } else {
      idxById.set(clone.id, out.length);
      out.push(clone);
      addedCount += 1;
    }
  }
  return { assemblies: out, addedCount, updatedCount, packLabel: pack.label };
}
