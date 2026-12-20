import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { buildPunchListPdf, type PunchItem } from "../flags/punchList";
import { winAnsiSafe } from "../export/winAnsi";
import { newId, type FlagMarkup } from "../scene/markup";
import type { BimClash } from "./clashCheck";
import type { Model3DPin, Point3 } from "./section";

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/**
 * Project detected 3D BIM clashes onto the active 2D floor plan as linked punch pins
 * carrying `bimPinId`, trade, high priority, and overlap volume metadata.
 */
export function projectClashesTo2DPunchMarkups(
  clashes: readonly BimClash[],
  pins: readonly Model3DPin[],
  opts: {
    modelBox: { min: Point3; max: Point3 } | null;
    page: number;
    pageWidth: number;
    pageHeight: number;
    layerId: string;
    author?: string;
    startIndex?: number;
  },
): FlagMarkup[] {
  const now = Date.now();
  const baseIdx = opts.startIndex ?? 1;
  const minX = opts.modelBox?.min[0] ?? 0;
  const maxX = opts.modelBox?.max[0] ?? 1;
  const minZ = opts.modelBox?.min[2] ?? 0;
  const maxZ = opts.modelBox?.max[2] ?? 1;
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;

  return clashes.map((c, idx) => {
    const matchedPin = pins.find(
      (p) =>
        Math.abs(p.pos[0] - c.point[0]) < 0.05 &&
        Math.abs(p.pos[1] - c.point[1]) < 0.05 &&
        Math.abs(p.pos[2] - c.point[2]) < 0.05,
    );
    const nx = spanX > 1e-4 ? clamp01((c.point[0] - minX) / spanX) : (idx % 6) / 6 + 0.08;
    const nz = spanZ > 1e-4 ? clamp01((c.point[2] - minZ) / spanZ) : Math.floor(idx / 6) / 6 + 0.12;
    const x = opts.pageWidth * (0.08 + nx * 0.84);
    const y = opts.pageHeight * (0.08 + (1 - nz) * 0.84);
    const num = `C-${String(baseIdx + idx).padStart(3, "0")}`;
    const trade = `${c.aDiscipline} / ${c.bDiscipline}`;
    const desc = `3D Clash: ${c.aName} (${c.aDiscipline}) × ${c.bName} (${c.bDiscipline}) — overlap ${c.overlapVolume.toFixed(3)} m³ at (${c.point[0].toFixed(2)}, ${c.point[1].toFixed(2)}, ${c.point[2].toFixed(2)})`;
    return {
      id: newId(),
      type: "flag",
      page: opts.page,
      layerId: opts.layerId,
      subject: `Clash: ${c.aName} × ${c.bName}`,
      author: opts.author ?? "BIM Clash Check",
      createdAt: now + idx,
      strokeColor: "#dc2626",
      fillColor: "#fee2e2",
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 1,
      lineStyle: "solid",
      opacity: 1,
      rotation: 0,
      locked: false,
      comments: desc,
      x,
      y,
      width: 24,
      height: 24,
      flagTitle: `${num} · ${c.aName} × ${c.bName}`,
      flagAction: { kind: "none" },
      ...(matchedPin ? { bimPinId: matchedPin.id } : {}),
      punch: {
        number: num,
        trade,
        priority: "high",
        punchStatus: "open",
      },
    };
  });
}

/**
 * Generate a combined PDF report starting with a 3D Clash Summary cover page
 * (discipline pair breakdown + clash table) followed by the linked Punch List report.
 */
export async function buildClashPunchReportPdf(opts: {
  title: string;
  modelName?: string;
  clashes: readonly BimClash[];
  punchItems: readonly PunchItem[];
  sourcePdfBytes?: Uint8Array;
  pageLabel?: (p: number) => string;
}): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const page = doc.addPage([612, 792]);
  let y = 744;
  page.drawText(winAnsiSafe(opts.title || "3D Clash & Punch Report"), {
    x: 42,
    y,
    size: 18,
    font: bold,
    color: rgb(0.08, 0.1, 0.14),
  });
  y -= 20;
  const sub = `${opts.modelName ? `${opts.modelName} · ` : ""}${opts.clashes.length} clash${opts.clashes.length === 1 ? "" : "es"} · ${opts.punchItems.length} punch item${opts.punchItems.length === 1 ? "" : "s"}`;
  page.drawText(winAnsiSafe(sub), { x: 42, y, size: 10, font, color: rgb(0.35, 0.4, 0.48) });
  y -= 24;

  // Discipline pair breakdown
  const pairs = new Map<string, number>();
  for (const c of opts.clashes) {
    const key = [c.aDiscipline, c.bDiscipline].sort().join(" × ");
    pairs.set(key, (pairs.get(key) ?? 0) + 1);
  }
  page.drawText("Discipline Breakdown", { x: 42, y, size: 12, font: bold, color: rgb(0.1, 0.12, 0.18) });
  y -= 16;
  if (pairs.size === 0) {
    page.drawText("No active clashes recorded.", { x: 52, y, size: 10, font, color: rgb(0.35, 0.4, 0.48) });
    y -= 18;
  } else {
    for (const [pair, count] of pairs) {
      page.drawText(winAnsiSafe(`${pair}: ${count}`), { x: 52, y, size: 10, font, color: rgb(0.15, 0.18, 0.24) });
      y -= 14;
    }
    y -= 10;
  }

  page.drawText("Detected Clashes", { x: 42, y, size: 12, font: bold, color: rgb(0.1, 0.12, 0.18) });
  y -= 18;
  for (const [idx, c] of opts.clashes.slice(0, 28).entries()) {
    if (y < 52) break;
    const row = `${idx + 1}. ${c.aName} (${c.aDiscipline}) × ${c.bName} (${c.bDiscipline}) — ${c.overlapVolume.toFixed(3)} m³`;
    page.drawText(winAnsiSafe(row.slice(0, 96)), { x: 42, y, size: 9, font, color: rgb(0.12, 0.14, 0.2) });
    y -= 13;
  }

  if (opts.punchItems.length > 0) {
    const punchPdf = await buildPunchListPdf({
      title: `${opts.title} — Punch Items`,
      projectName: opts.modelName,
      items: opts.punchItems,
      sourcePdfBytes: opts.sourcePdfBytes,
      pageLabel: opts.pageLabel ?? ((p) => String(p + 1)),
    });
    const src = await PDFDocument.load(punchPdf.bytes);
    const copied = await doc.copyPages(src, src.getPageIndices());
    for (const cp of copied) doc.addPage(cp);
  }

  const bytes = await doc.save();
  return { bytes, pageCount: doc.getPageCount() };
}
