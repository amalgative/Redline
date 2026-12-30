import type { TextRun } from "../render/PdfRenderer";
import type { Point } from "../scene/markup";
import { pointInPolygon } from "../spaces/spaces";

export interface SpaceNameSuggestion {
  name: string;
  code?: string;
  confidence: number;
  candidates: string[];
}

const DIM_RX = /^\s*\d+(?:\s*['"′″]|\s*-\s*\d+|\s*\/\s*\d+|\s*(?:mm|cm|m|ft|in|sf|sq\.?\s*ft\.?|lf)\b)/i;
const ROOM_CODE_RX = /^(?:RM\.?\s*)?([A-Z]{0,2}\d{2,4}[A-Z]?)$/i;
const ROOM_KEYWORDS_RX =
  /\b(office|conf(?:erence)?|lobby|corridor|hall(?:way)?|restroom|toilet|bath|mech(?:anical)?|elec(?:trical)?|janitor|storage|stor|kitchen|break|entry|vestibule|stair|elevator|lab|class(?:room)?|bed(?:room)?|living|dining|garage|closet|utility|data|server|it|idf|mdf|reception|waiting|open|workroom|copy|mail)\b/i;

function normalizeSpaces(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Suggest a Space / Room name from PDF text runs located inside a closed
 * polygon (e.g., created by Dynamic Fill). Filters out dimensions and
 * punctuation, preferring prominent room names paired with nearby room numbers.
 */
export function suggestSpaceNameFromTextRuns(
  runs: readonly TextRun[],
  polygon: readonly Point[],
): SpaceNameSuggestion | null {
  if (polygon.length < 3 || runs.length === 0) return null;

  const inside = runs
    .map((r) => ({
      str: normalizeSpaces(r.str),
      cx: r.x + r.width / 2,
      cy: r.y + r.height / 2,
      height: r.height || 0,
    }))
    .filter((r) => r.str.length >= 2 && pointInPolygon({ x: r.cx, y: r.cy }, polygon));

  if (inside.length === 0) return null;

  let code: string | undefined;
  const scored: { text: string; score: number }[] = [];

  for (const r of inside) {
    if (DIM_RX.test(r.str)) continue;
    if (/^[^A-Za-z0-9]+$/.test(r.str)) continue;

    const codeMatch = ROOM_CODE_RX.exec(r.str);
    if (codeMatch) {
      if (!code) code = codeMatch[1]!.toUpperCase();
      scored.push({ text: codeMatch[1]!.toUpperCase(), score: 15 + r.height });
      continue;
    }

    let score = r.height;
    if (ROOM_KEYWORDS_RX.test(r.str)) score += 40;
    if (/^[A-Z][A-Z\s/&-]{2,28}$/.test(r.str)) score += 20;
    else if (/[A-Za-z]{3,}/.test(r.str)) score += 8;
    if (r.str.length > 36) score -= 12;

    scored.push({ text: r.str, score });
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);

  const uniqueCandidates: string[] = [];
  for (const s of scored) {
    if (!uniqueCandidates.includes(s.text)) uniqueCandidates.push(s.text);
    if (uniqueCandidates.length >= 5) break;
  }

  const best = scored[0]!;
  // Combine top room label + detected room number when distinct.
  const name =
    code && !best.text.toUpperCase().includes(code) && best.text !== code
      ? `${code} ${best.text}`
      : best.text;
  const confidence = Math.max(0.25, Math.min(0.95, best.score / 70));

  return {
    name,
    ...(code ? { code } : {}),
    confidence: Number(confidence.toFixed(2)),
    candidates: uniqueCandidates,
  };
}

/**
 * Return `base` unchanged when no existing space shares its name
 * (case-insensitively), otherwise append `(2)`, `(3)`, … until unique.
 */
export function deduplicateSpaceName(
  base: string,
  existing: readonly { name: string }[],
): string {
  const trimmed = base.trim() || "Space";
  const taken = new Set(existing.map((s) => s.name.trim().toLowerCase()));
  if (!taken.has(trimmed.toLowerCase())) return trimmed;
  let n = 2;
  while (taken.has(`${trimmed} (${n})`.toLowerCase())) n++;
  return `${trimmed} (${n})`;
}
