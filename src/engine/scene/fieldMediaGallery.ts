import type { Markup } from "./markup";
import type { FlagRecord } from "../flags/flags";

export type FieldMediaKind = "photo" | "audio" | "video";

export interface FieldMediaItem {
  id: string;
  kind: FieldMediaKind;
  ownerType: "markup" | "flag";
  ownerId: string;
  /** 0-based page index where the owning markup/flag lives. */
  page: number;
  ownerTitle: string;
  label: string;
  timestamp: number;
  src: string;
  mimeType?: string;
  durationSec?: number;
  posterSrc?: string;
  width?: number;
  height?: number;
  approxBytes: number;
}

/** Estimate decoded binary byte size of a `data:...;base64,...` URI (or UTF-8 length fallback). */
export function estimateDataUrlBytes(src: string): number {
  const comma = src.indexOf(",");
  if (comma < 0) return src.length;
  const header = src.slice(0, comma);
  const payload = src.slice(comma + 1);
  if (header.includes(";base64")) {
    const pad = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((payload.length * 3) / 4) - pad);
  }
  return payload.length;
}

function ownerTitleOfMarkup(m: Markup): string {
  const subject = m.subject?.trim();
  const label = "label" in m && typeof m.label === "string" ? m.label.trim() : "";
  if (label && subject) return `${subject} (${label})`;
  return label || subject || m.type;
}

/** Collect every photo, audio note, and video clip across markups and unlinked flags, newest first. */
export function collectFieldMedia(markups: readonly Markup[], flags: readonly FlagRecord[]): FieldMediaItem[] {
  const out: FieldMediaItem[] = [];

  for (const m of markups) {
    const ownerTitle = ownerTitleOfMarkup(m);
    for (const p of m.photos ?? []) {
      out.push({
        id: p.id,
        kind: "photo",
        ownerType: "markup",
        ownerId: m.id,
        page: m.page,
        ownerTitle,
        label: p.caption?.trim() || "Site photo",
        timestamp: p.takenAt,
        src: p.src,
        width: p.width,
        height: p.height,
        approxBytes: estimateDataUrlBytes(p.src),
      });
    }
    for (const a of m.audioNotes ?? []) {
      out.push({
        id: a.id,
        kind: "audio",
        ownerType: "markup",
        ownerId: m.id,
        page: m.page,
        ownerTitle,
        label: a.label?.trim() || "Voice note",
        timestamp: a.recordedAt,
        src: a.src,
        mimeType: a.mimeType,
        durationSec: a.durationSec,
        approxBytes: estimateDataUrlBytes(a.src),
      });
    }
    for (const v of m.videos ?? []) {
      out.push({
        id: v.id,
        kind: "video",
        ownerType: "markup",
        ownerId: m.id,
        page: m.page,
        ownerTitle,
        label: v.label?.trim() || "Video clip",
        timestamp: v.recordedAt,
        src: v.src,
        mimeType: v.mimeType,
        durationSec: v.durationSec,
        posterSrc: v.posterSrc,
        width: v.width,
        height: v.height,
        approxBytes: estimateDataUrlBytes(v.src),
      });
    }
  }

  for (const f of flags) {
    const ownerTitle = f.title.trim() || "Flag";
    for (const p of f.photos ?? []) {
      out.push({
        id: p.id,
        kind: "photo",
        ownerType: "flag",
        ownerId: f.id,
        page: f.page,
        ownerTitle,
        label: p.caption?.trim() || "Site photo",
        timestamp: p.takenAt,
        src: p.src,
        width: p.width,
        height: p.height,
        approxBytes: estimateDataUrlBytes(p.src),
      });
    }
    for (const a of f.audioNotes ?? []) {
      out.push({
        id: a.id,
        kind: "audio",
        ownerType: "flag",
        ownerId: f.id,
        page: f.page,
        ownerTitle,
        label: a.label?.trim() || "Voice note",
        timestamp: a.recordedAt,
        src: a.src,
        mimeType: a.mimeType,
        durationSec: a.durationSec,
        approxBytes: estimateDataUrlBytes(a.src),
      });
    }
    for (const v of f.videos ?? []) {
      out.push({
        id: v.id,
        kind: "video",
        ownerType: "flag",
        ownerId: f.id,
        page: f.page,
        ownerTitle,
        label: v.label?.trim() || "Video clip",
        timestamp: v.recordedAt,
        src: v.src,
        mimeType: v.mimeType,
        durationSec: v.durationSec,
        posterSrc: v.posterSrc,
        width: v.width,
        height: v.height,
        approxBytes: estimateDataUrlBytes(v.src),
      });
    }
  }

  out.sort((a, b) => b.timestamp - a.timestamp);
  return out;
}

/** Filter collected field media items by kind, page, and text query. */
export function filterFieldMedia(
  items: readonly FieldMediaItem[],
  opts: { kind?: "all" | FieldMediaKind; page?: number | "all"; query?: string } = {},
): FieldMediaItem[] {
  const kind = opts.kind ?? "all";
  const page = opts.page ?? "all";
  const q = opts.query?.trim().toLowerCase() ?? "";
  return items.filter((item) => {
    if (kind !== "all" && item.kind !== kind) return false;
    if (page !== "all" && item.page !== page) return false;
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.ownerTitle.toLowerCase().includes(q) ||
      `p.${item.page + 1}`.includes(q)
    );
  });
}
