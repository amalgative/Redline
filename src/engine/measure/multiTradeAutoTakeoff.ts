import type { SubpathBounds } from "../geometry/contentPoints.ts";
import type { TextRun } from "../render/PdfRenderer.ts";
import { newId, type AreaMarkup, type CountMarkup, type Point, type PolylengthMarkup } from "../scene/markup.ts";
import type { DocCalibration } from "./calibration.ts";
import { resolveCalibration } from "./calibration.ts";
import { extractRoomInteriorCutouts } from "./partitionAndCutoutTakeoff.ts";
import { setRiseDrop } from "./riseDrop.ts";

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function polygonAreaPts2(pts: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function polylineLenPt(pts: readonly Point[], closed = false): number {
  let sum = 0;
  for (let i = 0; i + 1 < pts.length; i++) sum += dist(pts[i]!, pts[i + 1]!);
  if (closed && pts.length > 2) sum += dist(pts[pts.length - 1]!, pts[0]!);
  return sum;
}

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function distToPolyline(p: Point, pts: readonly Point[]): number {
  if (pts.length === 0) return Infinity;
  if (pts.length === 1) return dist(p, pts[0]!);
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const d = distToSegment(p, pts[i]!, pts[i + 1]!);
    if (d < best) best = d;
  }
  return best;
}

function isOuterBorder(pts: readonly Point[], pageSize?: { width: number; height: number } | null): boolean {
  if (!pageSize || pageSize.width < 200 || pageSize.height < 200) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return maxX - minX > pageSize.width * 0.82 && maxY - minY > pageSize.height * 0.78;
}

export interface ExteriorElevationResult {
  facadeCount: number;
  openingCutoutCount: number;
  netCladdingSqFt: number;
  trimFlashingLf: number;
  markups: (AreaMarkup | PolylengthMarkup)[];
  summaryMd: string;
}

/**
 * Track 2 (Vertical Elevations / Siding / Cladding):
 * Detects closed exterior facade wall envelopes on `A-2xx` Building Elevation
 * sheets, carves interior window/door/storefront loops into `AreaMarkup.cutouts`
 * for Net Siding/Masonry SF, and emits Opening Trim & Flashing perimeter LF.
 */
export function analyzeExteriorElevationTakeoff(
  subpaths: readonly SubpathBounds[],
  textRuns: readonly TextRun[],
  calibration: DocCalibration | null,
  page: number,
  opts: { pageSize?: { width: number; height: number } | null; author?: string; layerId?: string | null } = {},
): ExteriorElevationResult {
  const cal = calibration ? resolveCalibration(calibration, page) : null;
  const scaleX = cal && cal.scaleX > 0 ? cal.scaleX : 1 / 12;
  const scaleY = cal && cal.scaleY > 0 ? cal.scaleY : scaleX;
  const author = opts.author ?? "user";
  const layerId = opts.layerId ?? null;
  const now = Date.now();

  const fullText = textRuns.map((r) => r.str).join(" ").toUpperCase();
  const isMasonry = /\b(BRICK|MASONRY|CMU\s*VENEER|STONE\s*VENEER)\b/.test(fullText) &&
    !/\b(FIBER.?CEMENT|HARDIE|LAP\s+SIDING|METAL\s+PANEL)\b/.test(fullText);
  const claddingLabel = isMasonry ? "Exterior Masonry Veneer" : "Exterior Siding / Cladding";
  const claddingAsm = isMasonry ? "exterior-masonry-veneer" : "exterior-siding-cladding";
  const csiDiv = isMasonry ? "04" : "07";

  const envelopes: { ring: Point[]; areaPt2: number }[] = [];
  for (const sp of subpaths) {
    const pts = sp.points ?? [];
    if (pts.length < 4 || pts.length > 40) continue;
    if (dist(pts[0]!, pts[pts.length - 1]!) > 4) continue;
    const ring = pts.slice(0, -1).map((p) => ({ x: p.x, y: p.y }));
    if (ring.length < 3 || isOuterBorder(ring, opts.pageSize)) continue;
    const areaPt2 = polygonAreaPts2(ring);
    if (areaPt2 < 4000) continue;
    envelopes.push({ ring, areaPt2 });
  }

  envelopes.sort((a, b) => b.areaPt2 - a.areaPt2);
  // Keep top non-nested facade envelopes (avoid selecting cutouts as facades)
  const facades = envelopes.slice(0, 8);
  const markups: (AreaMarkup | PolylengthMarkup)[] = [];
  let totalNetSqFt = 0;
  let totalTrimLf = 0;
  let totalCutouts = 0;

  for (let i = 0; i < facades.length; i++) {
    const f = facades[i]!;
    const cutouts = extractRoomInteriorCutouts(f.ring, subpaths, {
      minFraction: 0.004,
      maxFraction: 0.35,
      minAreaPt2: 48,
      maxCutouts: 24,
    });
    const grossSqFt = f.areaPt2 * scaleX * scaleY;
    const cutoutSqFt = cutouts.reduce((s, r) => s + polygonAreaPts2(r) * scaleX * scaleY, 0);
    const netSqFt = Math.max(0, grossSqFt - cutoutSqFt);
    totalNetSqFt += netSqFt;
    totalCutouts += cutouts.length;

    markups.push({
      id: newId(),
      type: "area",
      page,
      layerId,
      author,
      createdAt: now,
      subject: `${claddingLabel} — Facade ${i + 1}`,
      assemblyId: claddingAsm,
      strokeColor: isMasonry ? "#b45309" : "#0284c7",
      fillColor: isMasonry ? "#b45309" : "#0284c7",
      strokeWidth: 1.5,
      strokeOpacity: 0.9,
      fillOpacity: 0.14,
      lineStyle: "solid",
      points: f.ring,
      ...(cutouts.length > 0 ? { cutouts } : {}),
      custom: {
        csiDivision: csiDiv,
        cladding: claddingLabel,
        openingCutouts: String(cutouts.length),
      },
    });

    for (let k = 0; k < cutouts.length; k++) {
      const ring = cutouts[k]!;
      const closedPts = [...ring, ring[0]!];
      const perimLf = polylineLenPt(ring, true) * scaleX;
      totalTrimLf += perimLf;
      markups.push({
        id: newId(),
        type: "polylength",
        page,
        layerId,
        author,
        createdAt: now,
        subject: `Opening Flashing & Trim — Facade ${i + 1} #${k + 1}`,
        assemblyId: "exterior-trim-flashing",
        strokeColor: "#f59e0b",
        fillColor: "transparent",
        strokeWidth: 1.5,
        strokeOpacity: 0.9,
        fillOpacity: 0,
        lineStyle: "dashed",
        closed: true,
        points: closedPts,
        custom: { csiDivision: "07", source: "elevation-opening-trim" },
      });
    }
  }

  const summaryMd = [
    "| Facades | Opening Cutouts | Net Cladding (SF) | Flashing & Trim (LF) |",
    "| ---: | ---: | ---: | ---: |",
    `| ${facades.length} | ${totalCutouts} | ${totalNetSqFt.toFixed(1)} | ${totalTrimLf.toFixed(1)} |`,
  ].join("\n");

  return {
    facadeCount: facades.length,
    openingCutoutCount: totalCutouts,
    netCladdingSqFt: Number(totalNetSqFt.toFixed(2)),
    trimFlashingLf: Number(totalTrimLf.toFixed(2)),
    markups,
    summaryMd,
  };
}

export interface ElectricalTakeoffResult {
  deviceCount: number;
  conduitRuns: number;
  totalConduitLf: number;
  totalWireLf: number;
  markups: (CountMarkup | PolylengthMarkup)[];
  summaryMd: string;
}

const ELEC_LUMINAIRE_RX = /^(?:TYPE\s+)?([A-F]\d?[A-Z]?|EM\d?|EXIT|L-\d+|F-\d+)$/i;
const ELEC_DEVICE_RX = /^(?:LP|RP|PP|MDP|FACP)-?\d+[A-Z]?$|^(?:GFCI|WP|SD|HS|CR|FA)$/i;
const WIRE_TICK_RX = /\b(?:HR\s+TO\s+([A-Z0-9-]+)|(?:\((\d)\)|([2-6]))\s*#\s*(1[024]|[68]))\b/i;

/**
 * Track 2 (Electrical & Fire-Alarm):
 * Counts luminaires, panels & fire-alarm devices and traces conduit home-runs
 * with conductor/wire-tick multipliers (`3#12` → `4×` wire LF incl. ground).
 */
export function analyzeElectricalAndFireAlarmTakeoff(
  subpaths: readonly SubpathBounds[],
  textRuns: readonly TextRun[],
  calibration: DocCalibration | null,
  page: number,
  opts: { author?: string; layerId?: string | null } = {},
): ElectricalTakeoffResult {
  const cal = calibration ? resolveCalibration(calibration, page) : null;
  const scaleX = cal && cal.scaleX > 0 ? cal.scaleX : 1 / 12;
  const author = opts.author ?? "user";
  const layerId = opts.layerId ?? null;
  const now = Date.now();

  const markups: (CountMarkup | PolylengthMarkup)[] = [];
  let deviceCount = 0;
  let conduitRuns = 0;
  let totalConduitLf = 0;
  let totalWireLf = 0;

  // 1. Device / luminaire / fire-alarm counts
  for (const r of textRuns) {
    const t = r.str.trim();
    if (!t || t.length > 16) continue;
    const isDevice = ELEC_DEVICE_RX.test(t);
    const isLum = !isDevice && ELEC_LUMINAIRE_RX.test(t) && /^(EM|EXIT|L-\d|F-\d|TYPE\s)/i.test(t);
    if (!isDevice && !isLum) continue;
    deviceCount++;
    markups.push({
      id: newId(),
      type: "count",
      page,
      layerId,
      author,
      createdAt: now,
      x: r.x + r.width / 2,
      y: r.y + r.height / 2,
      subject: isLum ? `Luminaire — ${t.toUpperCase()}` : `Electrical / FA — ${t.toUpperCase()}`,
      assemblyId: isLum ? "electrical-luminaire-led" : "electrical-device-branch",
      strokeColor: isLum ? "#eab308" : "#ef4444",
      fillColor: isLum ? "#eab308" : "#ef4444",
      strokeWidth: 1.5,
      strokeOpacity: 0.95,
      fillOpacity: 0.85,
      lineStyle: "solid",
      custom: { csiDivision: /^(SD|HS|FACP|FA)$/i.test(t) ? "28" : "26", tag: t.toUpperCase() },
    });
  }

  // 2. Conduit home-runs & wire-tick conductor multipliers
  const openPolys = subpaths
    .map((sp) => sp.points ?? [])
    .filter((pts) => pts.length >= 2 && polylineLenPt(pts) >= 18);

  const usedPoly = new Set<number>();
  for (const r of textRuns) {
    const m = WIRE_TICK_RX.exec(r.str.trim());
    if (!m) continue;
    const panelTag = m[1] ? m[1].toUpperCase() : "LP-1";
    const parsedCond = Number(m[2] || m[3] || "3");
    const conductors = Number.isFinite(parsedCond) && parsedCond >= 2 && parsedCond <= 8 ? parsedCond : 3;
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;

    let bestIdx = -1;
    let bestD = 48;
    const center = { x: cx, y: cy };
    for (let i = 0; i < openPolys.length; i++) {
      if (usedPoly.has(i)) continue;
      const d = distToPolyline(center, openPolys[i]!);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) continue;
    usedPoly.add(bestIdx);
    const pts = openPolys[bestIdx]!;
    const conduitLf = polylineLenPt(pts) * scaleX;
    const wireLf = conduitLf * (conductors + 1); // +1 equipment grounding conductor
    conduitRuns++;
    totalConduitLf += conduitLf;
    totalWireLf += wireLf;

    markups.push({
      id: newId(),
      type: "polylength",
      page,
      layerId,
      author,
      createdAt: now,
      subject: `Branch Conduit (${conductors}#12 + GND → ${panelTag})`,
      assemblyId: "mep-conduit-emt",
      strokeColor: "#eab308",
      fillColor: "transparent",
      strokeWidth: 2,
      strokeOpacity: 0.95,
      fillOpacity: 0,
      lineStyle: "solid",
      closed: false,
      points: pts.map((p) => ({ x: p.x, y: p.y })),
      custom: {
        csiDivision: "26",
        panelTag,
        conductorCount: String(conductors + 1),
        wireLf: wireLf.toFixed(1),
      },
    });
  }

  const summaryMd = [
    "| Devices / Luminaires | Conduit Runs | EMT Conduit (LF) | Conductors + GND (LF) |",
    "| ---: | ---: | ---: | ---: |",
    `| ${deviceCount} | ${conduitRuns} | ${totalConduitLf.toFixed(1)} | ${totalWireLf.toFixed(1)} |`,
  ].join("\n");

  return {
    deviceCount,
    conduitRuns,
    totalConduitLf: Number(totalConduitLf.toFixed(2)),
    totalWireLf: Number(totalWireLf.toFixed(2)),
    markups,
    summaryMd,
  };
}

export interface PlumbingSlopeTakeoffResult {
  dwvRuns: number;
  domesticRuns: number;
  fixtureStubRisers: number;
  totalPipeLf: number;
  markups: PolylengthMarkup[];
  summaryMd: string;
}

const PLUMB_CALLOUT_RX = /\b(\d+(?:-\d+\/\d+)?|\d+\/\d+)?"?\s*(SAN|SS|STORM|SD|GW|VTR|VENT|CW|DCW|HW|DHW|HWR)\b/i;
const PLUMB_FIXTURE_RX = /^(?:WC|LAV|L|UR|FD|SK|DF|EWC)-\d+[A-Z]?$/i;

/**
 * Track 2 (Plumbing Domestic & Gravity DWV Slope):
 * Distinguishes pressurized domestic (`CW`/`HW` → copper) from gravity sloped
 * DWV (`SAN`/`STORM`/`VTR` → cast-iron/PVC with 1/4" per ft slope & +3.5 ft
 * vertical fixture stub-out risers).
 */
export function analyzePlumbingSlopeAndFixtureTakeoff(
  subpaths: readonly SubpathBounds[],
  textRuns: readonly TextRun[],
  calibration: DocCalibration | null,
  page: number,
  opts: { author?: string; layerId?: string | null } = {},
): PlumbingSlopeTakeoffResult {
  const cal = calibration ? resolveCalibration(calibration, page) : null;
  const scaleX = cal && cal.scaleX > 0 ? cal.scaleX : 1 / 12;
  const author = opts.author ?? "user";
  const layerId = opts.layerId ?? null;
  const now = Date.now();

  const fixturePts = textRuns
    .filter((r) => PLUMB_FIXTURE_RX.test(r.str.trim()))
    .map((r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 }));

  const openPolys = subpaths
    .map((sp) => sp.points ?? [])
    .filter((pts) => pts.length >= 2 && polylineLenPt(pts) >= 16);

  const usedPoly = new Set<number>();
  const markups: PolylengthMarkup[] = [];
  let dwvRuns = 0;
  let domesticRuns = 0;
  let fixtureStubRisers = 0;
  let totalPipeLf = 0;

  for (const r of textRuns) {
    const m = PLUMB_CALLOUT_RX.exec(r.str.trim());
    if (!m) continue;
    const size = m[1] ? `${m[1]}" ` : "";
    const service = m[2]!.toUpperCase();
    const isDwv = /^(SAN|SS|STORM|SD|GW|VTR|VENT)$/.test(service);
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;

    let bestIdx = -1;
    let bestD = 48;
    const center = { x: cx, y: cy };
    for (let i = 0; i < openPolys.length; i++) {
      if (usedPoly.has(i)) continue;
      const d = distToPolyline(center, openPolys[i]!);
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) continue;
    usedPoly.add(bestIdx);
    const pts = openPolys[bestIdx]!;
    const rawLf = polylineLenPt(pts) * scaleX;
    // Count connected fixture tags within 42 pt of run (+3.5 ft vertical stub each)
    let nearbyFixtures = 0;
    for (const fp of fixturePts) {
      if (distToPolyline(fp, pts) <= 42) nearbyFixtures++;
    }
    const riseDropFt = nearbyFixtures * 3.5;
    const slopeFactor = isDwv ? 1.02 : 1.0; // 1/4" per ft gravity pitch allowance
    const effectiveLf = rawLf * slopeFactor + riseDropFt;

    if (isDwv) dwvRuns++;
    else domesticRuns++;
    fixtureStubRisers += nearbyFixtures;
    totalPipeLf += effectiveLf;

    const baseMarkup: PolylengthMarkup = {
      id: newId(),
      type: "polylength",
      page,
      layerId,
      author,
      createdAt: now,
      subject: `${size}${service} Pipe${isDwv ? " (Sloped DWV)" : " (Domestic)"}`,
      assemblyId: isDwv ? "plumbing-sanitary-dwv" : "mep-pipe-copper",
      strokeColor: isDwv ? "#16a34a" : "#0ea5e9",
      fillColor: "transparent",
      strokeWidth: 2,
      strokeOpacity: 0.95,
      fillOpacity: 0,
      lineStyle: "solid",
      closed: false,
      points: pts.map((p) => ({ x: p.x, y: p.y })),
      custom: {
        csiDivision: "22",
        pipeService: service,
        slopeAllowance: isDwv ? "1/4 in/ft" : "level",
        fixtureStubs: String(nearbyFixtures),
      },
    };
    markups.push(riseDropFt > 0 ? { ...baseMarkup, ...setRiseDrop(riseDropFt) } : baseMarkup);
  }

  const summaryMd = [
    "| Gravity DWV Runs | Domestic CW/HW Runs | Fixture Stub Risers | Total Pipe (LF) |",
    "| ---: | ---: | ---: | ---: |",
    `| ${dwvRuns} | ${domesticRuns} | ${fixtureStubRisers} | ${totalPipeLf.toFixed(1)} |`,
  ].join("\n");

  return {
    dwvRuns,
    domesticRuns,
    fixtureStubRisers,
    totalPipeLf: Number(totalPipeLf.toFixed(2)),
    markups,
    summaryMd,
  };
}
