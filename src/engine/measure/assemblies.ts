import type { DocCalibration } from "./calibration";
import { evaluateFormulaExpression, markupMetricValues, validateFormula } from "../scene/customColumns";
import type { Markup } from "../scene/markup";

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
    const lines = evaluateAssemblyForMarkup(asm, m, cal);
    for (const line of lines) {
      const k = `${line.assemblyId}::${line.componentId}`;
      const existing = rows.get(k);
      if (!existing) {
        rows.set(k, {
          assemblyId: line.assemblyId,
          assemblyName: line.assemblyName,
          componentId: line.componentId,
          componentName: line.componentName,
          unit: line.unit,
          quantity: line.quantity,
          totalCost: line.totalCost ?? 0,
          markupIds: [m.id],
        });
      } else {
        existing.quantity = Number((existing.quantity + line.quantity).toFixed(4));
        existing.totalCost = Number((existing.totalCost + (line.totalCost ?? 0)).toFixed(2));
        if (!existing.markupIds.includes(m.id)) existing.markupIds.push(m.id);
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
