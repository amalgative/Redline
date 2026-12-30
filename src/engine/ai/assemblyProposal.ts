import {
  validateAssemblyFormula,
  type AssemblyComponent,
  type TakeoffAssembly,
} from "../measure/assemblies";
import type { Markup } from "../scene/markup";

export interface AssemblyProposal {
  id: string;
  name: string;
  description: string;
  discipline: string;
  matchKeywords: string[];
  components: AssemblyComponent[];
  confidence: number;
}

export interface AssemblyMatchProposal {
  markupId: string;
  markupLabel: string;
  page: number;
  assemblyId: string;
  assemblyName: string;
  reason: string;
}

const TAKEOFF_MATCH_TYPES = new Set([
  "length",
  "polylength",
  "perimeter",
  "area",
  "volume",
  "count",
]);

const LINEAR_TYPES = new Set(["length", "polylength", "perimeter"]);
const AREA_TYPES = new Set(["area", "volume"]);

const BUILTIN_TRADE_KEYWORDS: Record<string, { keywords: string[]; allowedTypes: Set<string> }> = {
  "wall-interior-metal": {
    keywords: ["partition", "stud", "gwb", "gypsum", "drywall", "wall", "w1", "w2", "w3", "p1", "p2"],
    allowedTypes: LINEAR_TYPES,
  },
  "concrete-slab": {
    keywords: ["slab", "concrete", "sog", "footing", "conc", "foundation"],
    allowedTypes: AREA_TYPES,
  },
  "act-ceiling": {
    keywords: ["ceiling", "act", "acoustical", "clg", "drop ceiling"],
    allowedTypes: new Set(["area"]),
  },
};

function slugify(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "assembly"
  );
}

/**
 * Prompt instructing an AI model to extract parametric `TakeoffAssembly`
 * definitions from a Wall-Type / Partition Schedule or CSI specification text
 * (or an attached high-DPI region crop).
 */
export function buildAssemblyExtractPrompt(sourceText: string): string {
  const snippet = sourceText.trim().slice(0, 5000);
  return [
    `Extract parametric takeoff assemblies from this partition/wall-type schedule or specification.`,
    `Return ONLY a JSON array inside a \`\`\`json code block. Each item must have:`,
    `- id (short kebab-case slug)`,
    `- name (string, e.g. "Wall Type W1 - 3-5/8\\" Metal Stud Partition")`,
    `- description (string)`,
    `- discipline (string, e.g. "Finishes", "Concrete", "Metals")`,
    `- matchKeywords (array of lowercase strings matching takeoff labels/subjects)`,
    `- confidence (0.0 to 1.0)`,
    `- components (array of { id, name, unit, formula, unitCost? })`,
    `Supported formula variables: Length, Area, Volume, WallArea, Depth, Count, Perimeter.`,
    `Supported functions: CEIL, FLOOR, ROUND, MAX, MIN, IF, ABS.`,
    `Do not invent unknown variables. Example formula: "CEIL(IF(WallArea > 0, WallArea, Length * 9) * 2 / 32 * 1.1)".`,
    snippet ? `\nSource sheet text:\n${snippet}` : `\nUse the attached cropped region image.`,
  ].join("\n");
}

function extractJsonArrayText(raw: string): string | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced?.[1]) {
    const t = fenced[1].trim();
    if (t.startsWith("[")) return t;
  }
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start >= 0 && end > start) return raw.slice(start, end + 1);
  return null;
}

function fallbackFormulaFor(hint: string): string {
  return /length|lf|stud|track|wall|partition|perimeter|base/i.test(hint)
    ? "ROUND(Length, 2)"
    : "ROUND(Area, 2)";
}

/**
 * Tolerantly parse and sanitize AI-proposed parametric takeoff assemblies.
 * Invalid component formulas fall back to safe valid expressions so saved
 * assemblies never break BOM evaluation. Never throws.
 */
export function parseAssemblyProposals(raw: string): AssemblyProposal[] {
  const jsonText = extractJsonArrayText(raw);
  if (!jsonText) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const out: AssemblyProposal[] = [];

  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name) continue;
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) continue;

    let id = slugify(typeof obj.id === "string" && obj.id.trim() ? obj.id : name);
    if (seenIds.has(id)) {
      let n = 2;
      while (seenIds.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }

    const description = typeof obj.description === "string" ? obj.description.trim() : "";
    const discipline = typeof obj.discipline === "string" && obj.discipline.trim() ? obj.discipline.trim() : "General";
    const rawKeywords = Array.isArray(obj.matchKeywords)
      ? obj.matchKeywords
          .filter((k): k is string => typeof k === "string")
          .map((k) => k.trim().toLowerCase())
          .filter(Boolean)
      : [];
    const matchKeywords = [...new Set(rawKeywords)].slice(0, 12);
    const confNum = typeof obj.confidence === "number" && Number.isFinite(obj.confidence) ? obj.confidence : 0.7;
    const confidence = Math.max(0, Math.min(1, confNum));

    const rawComps = Array.isArray(obj.components) ? obj.components : [];
    const components: AssemblyComponent[] = [];
    const compIds = new Set<string>();
    for (let i = 0; i < rawComps.length; i++) {
      const rc = rawComps[i];
      if (!rc || typeof rc !== "object") continue;
      const c = rc as Record<string, unknown>;
      const cname = typeof c.name === "string" ? c.name.trim() : "";
      if (!cname) continue;
      const unit = typeof c.unit === "string" && c.unit.trim() ? c.unit.trim() : "ea";
      let cid = slugify(typeof c.id === "string" && c.id.trim() ? c.id : cname);
      if (compIds.has(cid)) cid = `${cid}-${i + 1}`;
      compIds.add(cid);

      const rawFormula = typeof c.formula === "string" ? c.formula.trim() : "";
      const formula =
        rawFormula && validateAssemblyFormula(rawFormula).ok
          ? rawFormula
          : fallbackFormulaFor(`${name} ${cname} ${unit}`);
      const unitCost =
        typeof c.unitCost === "number" && Number.isFinite(c.unitCost) && c.unitCost >= 0
          ? Number(c.unitCost.toFixed(4))
          : undefined;

      components.push({
        id: cid,
        name: cname,
        unit,
        formula,
        ...(unitCost !== undefined ? { unitCost } : {}),
      });
    }

    if (components.length === 0) continue;
    seenIds.add(id);
    seenNames.add(nameKey);
    out.push({ id, name, description, discipline, matchKeywords, components, confidence });
  }

  return out;
}

/** Convert an `AssemblyProposal` into a persisted `TakeoffAssembly`. */
export function proposalToTakeoffAssembly(p: AssemblyProposal): TakeoffAssembly {
  return {
    id: p.id,
    name: p.name,
    ...(p.description ? { description: p.description } : {}),
    components: p.components.map((c) => ({ ...c })),
  };
}

function tokenizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Deterministically propose assembly assignments for unassigned takeoff markups
 * by matching subject/label tokens against assembly names, descriptions,
 * optional custom keywords, and built-in AEC trade synonyms.
 */
export function autoMatchAssembliesToMarkups(
  markups: readonly Markup[],
  assemblies: readonly TakeoffAssembly[],
  extraKeywords: Record<string, readonly string[]> = {},
): AssemblyMatchProposal[] {
  if (markups.length === 0 || assemblies.length === 0) return [];
  const proposals: AssemblyMatchProposal[] = [];

  for (const m of markups) {
    if (m.assemblyId) continue;
    if (!TAKEOFF_MATCH_TYPES.has(m.type)) continue;

    const customLbl = typeof m.custom?.label === "string" ? m.custom.label.trim() : "";
    const subject = (m.subject ?? "").trim();
    const label = customLbl || subject || m.type;
    const hay = `${customLbl} ${subject}`.toLowerCase().trim();
    if (!hay) continue;
    const hayTokens = new Set(tokenizeWords(hay));

    let best: { asm: TakeoffAssembly; score: number; reason: string } | null = null;

    for (const asm of assemblies) {
      const builtin = BUILTIN_TRADE_KEYWORDS[asm.id];
      if (builtin && !builtin.allowedTypes.has(m.type)) continue;

      let score = 0;
      let reason = "";

      // Exact/extra keyword match (user-supplied keywords outrank generic built-in synonyms)
      for (const rawKw of extraKeywords[asm.id] ?? []) {
        const kw = rawKw.trim().toLowerCase();
        if (!kw) continue;
        const matched = kw.includes(" ") ? hay.includes(kw) : hayTokens.has(kw);
        if (matched) {
          const pts = kw.length >= 4 ? 5 : 4;
          if (pts > score) {
            score = pts;
            reason = `keyword "${kw}"`;
          }
        }
      }
      for (const rawKw of builtin?.keywords ?? []) {
        const kw = rawKw.trim().toLowerCase();
        if (!kw) continue;
        const matched = kw.includes(" ") ? hay.includes(kw) : hayTokens.has(kw);
        if (matched) {
          const pts = kw.length >= 4 ? 3 : 2;
          if (pts > score) {
            score = pts;
            reason = `keyword "${kw}"`;
          }
        }
      }

      // Direct name token overlap (include 2-char alphanumeric codes like w1/p1/s2)
      const asmTokens = tokenizeWords(asm.name).filter(
        (t) => (t.length >= 3 || /\d/.test(t)) && !["type", "with", "std", "the", "and", "for"].includes(t),
      );
      const overlap = asmTokens.filter((t) => hayTokens.has(t));
      if (overlap.length > 0) {
        const pts = overlap.length * 2 + (overlap.length >= 2 ? 2 : 0) + (builtin ? 0 : 1);
        if (pts > score) {
          score = pts;
          reason = `name match (${overlap.slice(0, 2).join(", ")})`;
        }
      }

      if (score >= 2 && (!best || score > best.score)) {
        best = { asm, score, reason };
      }
    }

    if (best) {
      proposals.push({
        markupId: m.id,
        markupLabel: label,
        page: m.page ?? 0,
        assemblyId: best.asm.id,
        assemblyName: best.asm.name,
        reason: best.reason,
      });
    }
  }

  return proposals;
}
