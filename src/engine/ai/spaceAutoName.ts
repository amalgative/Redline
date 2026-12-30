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
const ROOM_CODE_RX = /^(?:RM\.?\s*)?([A-Z]{0,2}\d{2,4}(?:\.\d+)?[A-Z]?)$/i;
const ROOM_MODIFIER_RX =
  /^(PRE-K|BOYS|GIRLS|MEN|WOMEN|STAFF|MAIN|NORTH|SOUTH|EAST|WEST|UPPER|LOWER|OPEN|SHARED|WORK|BREAK|COPY|CONF|EXISTING|\(E\)|NEW|FLEX|ADA|UNISEX|PRIVATE|PUBLIC|ADMIN|TEACHER|STUDENT|KINDERGARTEN|MUSIC|ART|SCIENCE|MEDIA|MULTI-PURPOSE|GYM|CAFE)$/i;
const ROOM_KEYWORDS_RX =
  /\b(office|conf(?:erence)?|lobby|corridor|hall(?:way)?|restroom|toilet|bath|mech(?:anical)?|elec(?:trical)?|janitor|storage|stor|kitchen|break|entry|vest(?:ibule)?|stair|elevator|lab|class(?:room)?|flex|bed(?:room)?|living|dining|garage|closet|utility|data|server|it|idf|mdf|reception|waiting|open|workroom|copy|mail)\b/i;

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
  const scored: { text: string; score: number; cx: number; cy: number; height: number }[] = [];

  for (const r of inside) {
    if (DIM_RX.test(r.str)) continue;
    if (/^[^A-Za-z0-9]+$/.test(r.str)) continue;

    const codeMatch = ROOM_CODE_RX.exec(r.str);
    if (codeMatch) {
      if (!code) code = codeMatch[1]!.toUpperCase();
      scored.push({ text: codeMatch[1]!.toUpperCase(), score: 15 + r.height, cx: r.cx, cy: r.cy, height: r.height });
      continue;
    }

    let score = r.height;
    if (ROOM_KEYWORDS_RX.test(r.str)) score += 40;
    if (/^[A-Z][A-Z\s/&-]{2,28}$/.test(r.str)) score += 20;
    else if (/[A-Za-z]{3,}/.test(r.str)) score += 8;
    if (r.str.length > 36) score -= 12;

    scored.push({ text: r.str, score, cx: r.cx, cy: r.cy, height: r.height });
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);

  const uniqueCandidates: string[] = [];
  for (const s of scored) {
    if (!uniqueCandidates.includes(s.text)) uniqueCandidates.push(s.text);
    if (uniqueCandidates.length >= 5) break;
  }

  const best = scored[0]!;
  // Merge a stacked multi-line modifier directly above the winning room keyword
  // (e.g. "PRE-K" above "CLASSROOM" or "TOILET" -> "PRE-K CLASSROOM").
  let labelText = best.text;
  if (ROOM_KEYWORDS_RX.test(best.text)) {
    const lineSpan = Math.max(24, (best.height || 10) * 3.2);
    const mod = inside.find(
      (r) =>
        r.str !== best.text &&
        ROOM_MODIFIER_RX.test(r.str) &&
        r.cy > best.cy &&
        r.cy - best.cy <= lineSpan &&
        Math.abs(r.cx - best.cx) <= 120,
    );
    if (mod && !labelText.toUpperCase().startsWith(mod.str.toUpperCase())) {
      labelText = `${mod.str} ${labelText}`;
    }
  }
  // Combine top room label + detected room number when distinct.
  const name =
    code && !labelText.toUpperCase().includes(code) && labelText !== code
      ? `${code} ${labelText}`
      : labelText;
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
