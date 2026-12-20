import { FLAG_HEIGHT, FLAG_WIDTH, newId, type FlagMarkup } from "../scene/markup";
import { FLAG_DEFAULT_COLOR } from "../flags/flags";
import type { PunchItem } from "../flags/punchList";
import type { RfiLogEntry } from "../flags/rfiLog";
import type { Model3DPin } from "./section";

/** Convert 3D BIM / BCF issue pins into Redline Punch List flag markups on `page`. */
export function bcfPinsToPunchMarkups(
  pins: readonly Model3DPin[],
  opts: {
    page: number;
    pageWidth: number;
    pageHeight: number;
    layerId: string | null;
    author?: string;
    startIndex?: number;
  },
): FlagMarkup[] {
  const baseIdx = opts.startIndex ?? 1;
  return pins.map((pin, i) => {
    const num = `BCF-${String(baseIdx + i).padStart(2, "0")}`;
    // Spread imported pins cleanly across the upper-center sheet area.
    const col = i % 5;
    const row = Math.floor(i / 5);
    const x = Math.min(Math.max(40, opts.pageWidth * 0.2 + col * 52), Math.max(40, opts.pageWidth - 60));
    const y = Math.min(Math.max(40, opts.pageHeight * 0.72 - row * 40), Math.max(40, opts.pageHeight - 60));
    return {
      id: newId(),
      type: "flag",
      page: opts.page,
      layerId: opts.layerId,
      author: opts.author ?? pin.author ?? "BCF",
      createdAt: pin.createdAt || Date.now(),
      subject: "Punch Item",
      strokeColor: FLAG_DEFAULT_COLOR,
      fillColor: FLAG_DEFAULT_COLOR,
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 1,
      lineStyle: "solid",
      x,
      y,
      width: FLAG_WIDTH,
      height: FLAG_HEIGHT,
      label: `${num} ${pin.title}`.slice(0, 80),
      comments: [pin.notes, pin.elementName ? `Element: ${pin.elementName}` : ""].filter(Boolean).join("\n"),
      bimPinId: pin.id,
      ...(pin.elementId ? { bimElementId: pin.elementId } : {}),
      punch: {
        number: num,
        trade: "BIM Coordination",
        priority: "medium",
        punchStatus: pin.status === "resolved" ? "closed" : "open",
      },
    };
  });
}

/** Merge open Punch List items and RFI entries into BCF-exportable 3D Issue Pins (preserving existing pins). */
export function punchAndRfiToBcfPins(
  punchItems: readonly PunchItem[],
  rfiEntries: readonly RfiLogEntry[],
  existingPins: readonly Model3DPin[],
  fallbackPos: [number, number, number] = [0, 1.5, 0],
): Model3DPin[] {
  const byTitle = new Set(existingPins.map((p) => p.title.trim().toLowerCase()));
  const out: Model3DPin[] = [...existingPins];
  for (const p of punchItems) {
    const title = `${p.number} · ${p.title}`;
    if (byTitle.has(title.toLowerCase())) continue;
    byTitle.add(title.toLowerCase());
    out.push({
      id: `punch-${p.id}`,
      title,
      notes: `${p.trade}${p.assignee ? ` · ${p.assignee}` : ""}`,
      pos: [...fallbackPos],
      status: p.punchStatus === "closed" || p.punchStatus === "verified" ? "resolved" : "open",
      author: p.assignee || "Redline",
      createdAt: p.createdAt || Date.now(),
    });
  }
  for (const r of rfiEntries) {
    const title = `${r.rfiNumber} · ${r.title}`;
    if (byTitle.has(title.toLowerCase())) continue;
    byTitle.add(title.toLowerCase());
    out.push({
      id: `rfi-${r.id}`,
      title,
      notes: r.responseNotes || r.trade,
      pos: [...fallbackPos],
      status: r.status === "closed" ? "resolved" : "open",
      author: r.assignee || "Redline",
      createdAt: r.createdAt || Date.now(),
    });
  }
  return out;
}
