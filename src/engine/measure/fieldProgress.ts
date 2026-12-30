import { newId, type CalloutMarkup, type Markup } from "../scene/markup";
import type { ProgressOverride } from "./bidWorkbook5d";

export interface FieldProgressSummary {
  progressByKey: Record<string, ProgressOverride>;
  taggedCount: number;
  avgPercentComplete: number;
  totalStoredMaterials: number;
  photoPinCount: number;
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function extractCsiKey(m: Markup): string {
  const customDiv = typeof m.custom?.csiDivision === "string" ? m.custom.csiDivision.trim() : "";
  const divMatch = /(\d{2})/.exec(customDiv || m.costCode || m.subject || "");
  return divMatch?.[1] ? `csi:${divMatch[1]}` : "all";
}

function parseCustomNum(raw: string | undefined): number | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * Aggregate field progress (`custom.percentComplete`, `custom.storedMaterials`,
 * and photo-pin counts) across scene markups into a `progressByKey` map ready
 * for `buildAiaG703Schedule` and `buildAiaG702G703Xlsx`.
 */
export function summarizeFieldProgress(markups: readonly Markup[]): FieldProgressSummary {
  const buckets = new Map<string, { pctSum: number; count: number; stored: number; prev: number }>();
  let taggedCount = 0;
  let pctTotal = 0;
  let totalStoredMaterials = 0;
  let photoPinCount = 0;

  for (const m of markups) {
    const rawPct = parseCustomNum(m.custom?.percentComplete);
    const rawStored = parseCustomNum(m.custom?.storedMaterials);
    const rawPrev = parseCustomNum(m.custom?.previousCompleted);
    const isFieldPin = m.custom?.fieldProgressWalk === "true";
    const hasProgress = rawPct !== null || rawStored !== null || isFieldPin;

    if (isFieldPin || (m.photos && m.photos.length > 0)) {
      photoPinCount++;
    }
    if (!hasProgress) continue;

    const pct = rawPct !== null ? clampPct(rawPct) : 0;
    const stored = rawStored !== null ? Math.max(0, rawStored) : 0;
    const prev = rawPrev !== null ? Math.max(0, rawPrev) : 0;

    taggedCount++;
    pctTotal += pct;
    totalStoredMaterials += stored;

    const key = extractCsiKey(m);
    const cur = buckets.get(key) ?? { pctSum: 0, count: 0, stored: 0, prev: 0 };
    cur.pctSum += pct;
    cur.count++;
    cur.stored += stored;
    cur.prev += prev;
    buckets.set(key, cur);
  }

  const progressByKey: Record<string, ProgressOverride> = {};
  for (const [key, b] of buckets.entries()) {
    progressByKey[key] = {
      percentComplete: clampPct(b.pctSum / Math.max(1, b.count)),
      storedMaterials: Math.round(b.stored * 100) / 100,
      ...(b.prev > 0 ? { previousCompleted: Math.round(b.prev * 100) / 100 } : {}),
    };
  }

  return {
    progressByKey,
    taggedCount,
    avgPercentComplete: taggedCount > 0 ? clampPct(pctTotal / taggedCount) : 0,
    totalStoredMaterials: Math.round(totalStoredMaterials * 100) / 100,
    photoPinCount,
  };
}

/**
 * Create a directional Field Progress Photo Pin callout markup tagged with
 * `% Complete`, `Stored Materials`, CSI division, and compass heading so pay-app
 * billing rolls up directly from field walk observations.
 */
export function buildFieldProgressPhotoPin(opts: {
  page: number;
  x: number;
  y: number;
  author: string;
  layerId?: string | null;
  percentComplete: number;
  storedMaterials?: number;
  csiDivision?: string;
  spaceName?: string;
  headingDeg?: number;
  note?: string;
}): CalloutMarkup {
  const now = Date.now();
  const pct = clampPct(opts.percentComplete);
  const stored = Math.max(0, Math.round((opts.storedMaterials ?? 0) * 100) / 100);
  const csi = (opts.csiDivision ?? "").trim() || "09";
  const heading = typeof opts.headingDeg === "number" && Number.isFinite(opts.headingDeg)
    ? ((Math.round(opts.headingDeg) % 360) + 360) % 360
    : 0;
  const scopeLabel = opts.spaceName?.trim() || `CSI ${csi}`;
  const headline = `Progress ${pct}% — ${scopeLabel}`;
  const details = [
    stored > 0 ? `Stored: $${stored.toFixed(2)}` : null,
    `Heading: ${heading}°`,
    opts.note?.trim() || null,
  ]
    .filter(Boolean)
    .join(" · ");

  return {
    id: newId(),
    type: "callout",
    page: opts.page,
    layerId: opts.layerId ?? null,
    author: opts.author,
    createdAt: now,
    strokeColor: pct >= 100 ? "#16a34a" : "#0284c7",
    strokeWidth: 1.5,
    strokeOpacity: 1,
    fillColor: pct >= 100 ? "#f0fdf4" : "#f0f9ff",
    fillOpacity: 0.92,
    lineStyle: "solid",
    subject: `Field Progress (CSI ${csi})`,
    comments: details,
    status: pct >= 100 ? "Completed" : "In Progress",
    costCode: `${csi} 00 00`,
    x: opts.x + 36,
    y: opts.y + 20,
    width: 176,
    height: 52,
    content: details ? `${headline}\n${details}` : headline,
    fontFamily: "Helvetica",
    fontSize: 10,
    textColor: "#0f172a",
    bold: false,
    italic: false,
    underline: false,
    align: "left",
    lineHeight: 1.25,
    leaders: [[{ x: opts.x + 20, y: opts.y + 38 }, { x: opts.x, y: opts.y }]],
    custom: {
      fieldProgressWalk: "true",
      percentComplete: String(pct),
      storedMaterials: String(stored),
      csiDivision: csi,
      headingDeg: String(heading),
      ...(opts.spaceName?.trim() ? { spaceName: opts.spaceName.trim() } : {}),
    },
  };
}
