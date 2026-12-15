import type { TextRun } from "../render/PdfRenderer";
import type { FormField } from "./forms";

export interface DetectedField {
  id: string;
  type: "text" | "checkbox" | "signature";
  name: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  hint: string;
}

export interface SubpathBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  points?: { x: number; y: number }[];
}

const SIG_RE = /\b(sign|signature|signed\s*by|authorized\s*by|approved\s*by)\b/i;
const UNDERSCORE_RE = /^_{4,}$/;
const MAX_CANDIDATES_PER_PAGE = 80;

function rectsOverlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return ox > 1.5 && oy > 1.5;
}

function hasTextInside(
  box: { x: number; y: number; width: number; height: number },
  runs: readonly TextRun[],
): boolean {
  for (const r of runs) {
    if (!r.str.trim() || UNDERSCORE_RE.test(r.str.trim())) continue;
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    if (cx >= box.x + 1 && cx <= box.x + box.width - 1 && cy >= box.y + 1 && cy <= box.y + box.height - 1) {
      return true;
    }
  }
  return false;
}

function cleanLabel(raw: string): string {
  return raw
    .replace(/[:*_]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function findAdjacentLabel(
  box: { x: number; y: number; width: number; height: number },
  runs: readonly TextRun[],
  preferRight: boolean,
): string {
  const cy = box.y + box.height / 2;
  let best = "";
  let bestScore = Infinity;

  for (const r of runs) {
    const s = cleanLabel(r.str);
    if (!s || UNDERSCORE_RE.test(r.str.trim())) continue;
    const rcy = r.y + r.height / 2;
    const dy = Math.abs(rcy - cy);
    const leftGap = box.x - (r.x + r.width);
    const rightGap = r.x - (box.x + box.width);

    if (preferRight) {
      // Checkboxes normally place their label immediately to the right.
      if (dy <= Math.max(box.height, 12) && rightGap >= -2 && rightGap <= 180) {
        const score = rightGap + dy * 2;
        if (score < bestScore) {
          bestScore = score;
          best = s;
        }
        continue;
      }
    }

    // Text / signature fields typically place their label immediately to the left
    // or directly above/below the field rect.
    if (dy <= Math.max(box.height * 0.75, 14) && leftGap >= -2 && leftGap <= 180) {
      const score = leftGap + dy * 2;
      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
      continue;
    }

    const horizOverlap = Math.min(box.x + box.width, r.x + r.width) - Math.max(box.x, r.x);
    if (horizOverlap > 6 || Math.abs(r.x - box.x) < 28) {
      const belowGap = box.y - (r.y + r.height);
      const aboveGap = r.y - (box.y + box.height);
      if (aboveGap >= 0 && aboveGap <= 20) {
        const score = 30 + aboveGap;
        if (score < bestScore) {
          bestScore = score;
          best = s;
        }
      } else if (belowGap >= 0 && belowGap <= 18) {
        const score = 35 + belowGap;
        if (score < bestScore) {
          bestScore = score;
          best = s;
        }
      }
    }
  }
  return best;
}

function makeUniqueName(base: string, used: Set<string>, fallback: string): string {
  const root = base.slice(0, 48).trim() || fallback;
  let candidate = root;
  let n = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${root} ${n++}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

/**
 * Scan a PDF page's vector subpaths and text runs to propose empty checkboxes,
 * framed fill-in boxes, horizontal fill-in lines, and signature lines while
 * skipping anything already covered by existing AcroForm fields or printed text.
 */
export function detectFormFields(args: {
  page: number;
  pageWidth: number;
  pageHeight: number;
  textRuns: readonly TextRun[];
  subpaths: readonly SubpathBox[];
  existingFields: readonly FormField[];
}): DetectedField[] {
  const { page, pageWidth, textRuns, subpaths, existingFields } = args;
  const pageExisting = existingFields.filter((f) => f.page === page);
  const usedNames = new Set(existingFields.map((f) => f.name.trim().toLowerCase()));

  interface RawCandidate {
    type: "text" | "checkbox" | "signature";
    rect: { x: number; y: number; width: number; height: number };
    label: string;
    hint: string;
  }

  const raw: RawCandidate[] = [];

  for (const sp of subpaths) {
    const w = sp.maxX - sp.minX;
    const h = sp.maxY - sp.minY;
    if (w <= 0 || h <= 0) continue;

    // 1. Checkboxes (roughly square 6-22 pt empty boxes)
    if (w >= 6 && w <= 22 && h >= 6 && h <= 22 && w / h >= 0.75 && w / h <= 1.35) {
      const rect = { x: sp.minX, y: sp.minY, width: w, height: h };
      if (!hasTextInside(rect, textRuns)) {
        const label = findAdjacentLabel(rect, textRuns, true);
        raw.push({ type: "checkbox", rect, label, hint: "Checkbox outline" });
      }
      continue;
    }

    // 2. Horizontal fill-in / signature lines
    if (w >= 55 && w <= pageWidth * 0.85 && h <= 3.5) {
      const probe = { x: sp.minX, y: sp.maxY + 1, width: w, height: 18 };
      const label = findAdjacentLabel(probe, textRuns, false);
      const isSig = SIG_RE.test(label);
      const rect = { x: sp.minX, y: sp.maxY + 1, width: w, height: isSig ? 28 : 16 };
      if (!hasTextInside(rect, textRuns)) {
        raw.push({
          type: isSig ? "signature" : "text",
          rect,
          label,
          hint: isSig ? "Signature line" : "Fill-in line",
        });
      }
      continue;
    }

    // 3. Framed empty text / signature boxes
    if (w >= 48 && w <= pageWidth * 0.85 && h >= 12 && h <= 48) {
      const rect = { x: sp.minX, y: sp.minY, width: w, height: h };
      if (!hasTextInside(rect, textRuns)) {
        const label = findAdjacentLabel(rect, textRuns, false);
        const isSig = SIG_RE.test(label) && h >= 20;
        raw.push({
          type: isSig ? "signature" : "text",
          rect,
          label,
          hint: isSig ? "Signature box" : "Form box",
        });
      }
    }
  }

  // 4. Text-based underscore lines ("________")
  for (const r of textRuns) {
    if (!UNDERSCORE_RE.test(r.str.trim()) || r.width < 40) continue;
    const probe = { x: r.x, y: r.y + Math.max(2, r.height * 0.25), width: r.width, height: 18 };
    const label = findAdjacentLabel(probe, textRuns, false);
    const isSig = SIG_RE.test(label);
    const rect = { x: r.x, y: r.y + Math.max(2, r.height * 0.25), width: r.width, height: isSig ? 28 : 16 };
    if (!hasTextInside(rect, textRuns)) {
      raw.push({
        type: isSig ? "signature" : "text",
        rect,
        label,
        hint: isSig ? "Signature underscore line" : "Underscore fill-in line",
      });
    }
  }

  // Sort top-to-bottom (Y-up descending y), then left-to-right.
  raw.sort((a, b) => b.rect.y - a.rect.y || a.rect.x - b.rect.x);

  const accepted: DetectedField[] = [];
  for (let i = 0; i < raw.length && accepted.length < MAX_CANDIDATES_PER_PAGE; i++) {
    const c = raw[i]!;
    if (pageExisting.some((f) => rectsOverlap(f, c.rect))) continue;
    if (accepted.some((f) => rectsOverlap(f, c.rect))) continue;

    const fallback = c.type === "checkbox" ? "Checkbox" : c.type === "signature" ? "Signature" : "Text";
    const name = makeUniqueName(c.label, usedNames, fallback);
    accepted.push({
      id: `det-${page}-${i}`,
      type: c.type,
      name,
      page,
      ...c.rect,
      hint: c.hint,
    });
  }

  return accepted;
}
