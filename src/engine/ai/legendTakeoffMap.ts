export type LegendMeasureType = "count" | "length" | "area" | "volume";

export interface LegendToolProposal {
  symbolName: string;
  code: string;
  description: string;
  discipline: string;
  measureType: LegendMeasureType;
  unit: string;
  assemblyHint?: string;
  confidence: number;
}

const VALID_TYPES = new Set<LegendMeasureType>(["count", "length", "area", "volume"]);

const DEFAULT_UNIT_FOR: Record<LegendMeasureType, string> = {
  count: "ea",
  length: "LF",
  area: "SF",
  volume: "CF",
};

/**
 * Build a prompt asking the assistant (with optional legend image snapshot)
 * to extract symbol rows into structured takeoff tool proposals.
 */
export function buildLegendToolPrompt(legendText?: string): string {
  const parts = [
    "Extract every symbol or line-type row from the provided drawing legend.",
    "Return ONLY a JSON array of objects with fields:",
    '{ "symbolName": string, "code": string, "description": string, "discipline": string, "measureType": "count"|"length"|"area"|"volume", "unit": string, "assemblyHint"?: string, "confidence": number (0..1) }.',
    "Do not invent symbols that are not shown in the legend.",
  ];
  if (legendText && legendText.trim()) {
    parts.push("", "Legend text:", legendText.trim().slice(0, 8000));
  }
  return parts.join("\n");
}

/** Tolerantly parse and strictly validate JSON legend → takeoff tool proposals. */
export function parseLegendToolProposals(rawText: string): LegendToolProposal[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1];
  const candidate = fenced ?? trimmed;
  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start < 0 || end <= start) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: LegendToolProposal[] = [];
  for (const item of parsed.slice(0, 60)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    const symbolName = typeof o.symbolName === "string" ? o.symbolName.trim() : "";
    if (!symbolName) continue;
    const rawType = typeof o.measureType === "string" ? o.measureType.toLowerCase() : "count";
    const measureType: LegendMeasureType = VALID_TYPES.has(rawType as LegendMeasureType)
      ? (rawType as LegendMeasureType)
      : "count";
    const unit =
      typeof o.unit === "string" && o.unit.trim()
        ? o.unit.trim().slice(0, 12)
        : DEFAULT_UNIT_FOR[measureType];
    const code = typeof o.code === "string" ? o.code.trim().slice(0, 16) : "";
    const description = typeof o.description === "string" ? o.description.trim().slice(0, 200) : "";
    const discipline = typeof o.discipline === "string" && o.discipline.trim() ? o.discipline.trim().slice(0, 40) : "General";
    const assemblyHint = typeof o.assemblyHint === "string" && o.assemblyHint.trim() ? o.assemblyHint.trim().slice(0, 80) : undefined;
    const rawConf = typeof o.confidence === "number" && Number.isFinite(o.confidence) ? o.confidence : 0.7;
    const confidence = Math.max(0, Math.min(1, rawConf));

    out.push({
      symbolName,
      code,
      description,
      discipline,
      measureType,
      unit,
      ...(assemblyHint ? { assemblyHint } : {}),
      confidence,
    });
  }
  return out;
}

/** Convert a legend proposal into a plain preset payload compatible with CustomTakeoffToolDialog. */
export function legendProposalToToolPreset(p: LegendToolProposal): {
  name: string;
  tag: string;
  kind: LegendMeasureType;
  subject: string;
  label: string;
} {
  return {
    name: p.symbolName,
    tag: p.code || p.symbolName.slice(0, 6).toUpperCase(),
    kind: p.measureType,
    subject: p.symbolName,
    label: p.description || p.discipline,
  };
}
