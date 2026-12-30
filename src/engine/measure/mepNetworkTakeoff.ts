import { newId, type CountMarkup, type Markup, type Point, type PolylengthMarkup } from "../scene/markup";
import type { DocCalibration } from "./calibration";
import { setRiseDrop } from "./riseDrop";

export type MepFittingKind = "elbow-90" | "elbow-45" | "tee" | "cross" | "riser";

export interface MepFittingHit {
  kind: MepFittingKind;
  point: Point;
  page: number;
  runIds: string[];
  riserHeight?: number;
  label: string;
}

export interface MepRunRiseUpdate {
  before: PolylengthMarkup;
  after: PolylengthMarkup;
  addedRise: number;
  riserCount: number;
}

export interface MepNetworkAnalysisResult {
  analyzedRuns: number;
  fittings: MepFittingHit[];
  countsByKind: Record<MepFittingKind, number>;
  fittingMarkups: CountMarkup[];
  runUpdates: MepRunRiseUpdate[];
  totalVerticalRise: number;
}

export interface MepTextRun {
  str: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

const FITTING_STYLE: Record<
  MepFittingKind,
  { subject: string; color: string; symbol: "circle" | "square" | "triangle" | "diamond" | "check" }
> = {
  "elbow-90": { subject: "MEP 90° Elbow", color: "#2563eb", symbol: "circle" },
  "elbow-45": { subject: "MEP 45° Bend", color: "#0ea5e9", symbol: "diamond" },
  tee: { subject: "MEP Tee", color: "#d97706", symbol: "triangle" },
  cross: { subject: "MEP Cross", color: "#dc2626", symbol: "square" },
  riser: { subject: "MEP Vertical Riser", color: "#7c3aed", symbol: "check" },
};

const RISER_RX = /\b(?:UP|DN|DOWN|DROP|RISE|RISER)\b(?:\s*(\d+(?:\.\d+)?)\s*(?:'|ft|m)?)?/i;

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function pointToSegmentDist(p: Point, a: Point, b: Point): { dist: number; t: number; proj: Point } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return { dist: dist(p, a), t: 0, proj: a };
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return { dist: dist(p, proj), t, proj };
}

function segmentIntersection(a1: Point, a2: Point, b1: Point, b2: Point): Point | null {
  const rX = a2.x - a1.x;
  const rY = a2.y - a1.y;
  const sX = b2.x - b1.x;
  const sY = b2.y - b1.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-6) return null;
  const qpX = b1.x - a1.x;
  const qpY = b1.y - a1.y;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  // Interior crossing only (exclude endpoints handled as tees)
  if (t > 0.08 && t < 0.92 && u > 0.08 && u < 0.92) {
    return { x: a1.x + t * rX, y: a1.y + t * rY };
  }
  return null;
}

function inferCsiDivision(runs: readonly PolylengthMarkup[]): string {
  for (const r of runs) {
    const customCsi = typeof r.custom?.csiDivision === "string" ? r.custom.csiDivision.trim() : "";
    if (customCsi) return customCsi;
    const subj = (r.subject ?? "").toLowerCase();
    if (/pipe|plumb|water|sanit|storm|copper|pvc/.test(subj)) return "22";
    if (/conduit|emt|elec|wire|feeder|cable/.test(subj)) return "26";
    if (/sprinkler|fire/.test(subj)) return "21";
    if (/duct|hvac|supply|return|exhaust/.test(subj)) return "23";
  }
  return "23";
}

/**
 * Analyze linear MEP `PolylengthMarkup` runs on a sheet to detect:
 * - Interior 90° elbows (`70°–110°`) and 45° bends (`30°–60°`),
 * - Tee junctions (endpoint of one run meeting the interior of another),
 * - Cross intersections (two runs crossing in plan),
 * - Vertical riser/drop callouts (`UP`, `DN`, `DROP`, `RISER`) near endpoints,
 *
 * emitting grouped `CountMarkup`s for each fitting category and `setRiseDrop`
 * patches for riser-linked runs (respecting `riseDrop` vs `depth` exclusion).
 */
export function analyzeMepLinearNetwork(opts: {
  markups: readonly Markup[];
  page?: number;
  selectedIds?: readonly string[];
  textRuns?: readonly MepTextRun[];
  calibration: DocCalibration | null;
  defaultRiserHeight?: number;
  author: string;
  layerId?: string | null;
}): MepNetworkAnalysisResult {
  const defaultRise =
    typeof opts.defaultRiserHeight === "number" && opts.defaultRiserHeight > 0
      ? opts.defaultRiserHeight
      : 10;

  const selSet = opts.selectedIds && opts.selectedIds.length > 0 ? new Set(opts.selectedIds) : null;
  const allPolys = opts.markups.filter(
    (m): m is PolylengthMarkup =>
      m.type === "polylength" &&
      m.points.length >= 2 &&
      (opts.page === undefined || m.page === opts.page),
  );
  const runs = selSet ? allPolys.filter((m) => selSet.has(m.id)) : allPolys;
  const activeRuns = runs.length > 0 ? runs : allPolys;

  const fittings: MepFittingHit[] = [];
  const seenBucket = new Set<string>();
  const addHit = (hit: MepFittingHit) => {
    const bx = Math.round(hit.point.x / 8);
    const by = Math.round(hit.point.y / 8);
    const key = `${hit.kind}:${hit.page}:${bx}:${by}`;
    if (seenBucket.has(key)) return;
    seenBucket.add(key);
    fittings.push(hit);
  };

  // 1. Interior vertex bends (90° elbows & 45° bends)
  for (const run of activeRuns) {
    const pts = run.points;
    for (let i = 1; i + 1 < pts.length; i++) {
      const prev = pts[i - 1]!;
      const cur = pts[i]!;
      const next = pts[i + 1]!;
      const v1x = cur.x - prev.x;
      const v1y = cur.y - prev.y;
      const v2x = next.x - cur.x;
      const v2y = next.y - cur.y;
      const l1 = Math.hypot(v1x, v1y);
      const l2 = Math.hypot(v2x, v2y);
      if (l1 < 4 || l2 < 4) continue;
      const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
      const turnDeg = (Math.acos(cos) * 180) / Math.PI;
      if (turnDeg >= 70 && turnDeg <= 110) {
        addHit({
          kind: "elbow-90",
          point: { x: cur.x, y: cur.y },
          page: run.page,
          runIds: [run.id],
          label: `90° Elbow (${Math.round(turnDeg)}°)`,
        });
      } else if (turnDeg >= 30 && turnDeg <= 60) {
        addHit({
          kind: "elbow-45",
          point: { x: cur.x, y: cur.y },
          page: run.page,
          runIds: [run.id],
          label: `45° Bend (${Math.round(turnDeg)}°)`,
        });
      }
    }
  }

  // 2. Cross-run Tee junctions and Cross intersections
  for (let i = 0; i < activeRuns.length; i++) {
    const a = activeRuns[i]!;
    for (let j = i + 1; j < activeRuns.length; j++) {
      const b = activeRuns[j]!;
      if (a.page !== b.page) continue;

      // Check endpoints of `a` against interior segments of `b`, and vice versa -> Tee
      const checkEndpointsAgainst = (src: PolylengthMarkup, dst: PolylengthMarkup) => {
        const ends = [src.points[0]!, src.points[src.points.length - 1]!];
        for (const ep of ends) {
          for (let s = 0; s + 1 < dst.points.length; s++) {
            const res = pointToSegmentDist(ep, dst.points[s]!, dst.points[s + 1]!);
            if (res.dist <= 8 && res.t > 0.05 && res.t < 0.95) {
              addHit({
                kind: "tee",
                point: res.proj,
                page: src.page,
                runIds: [src.id, dst.id],
                label: "Tee Junction",
              });
            }
          }
        }
      };
      checkEndpointsAgainst(a, b);
      checkEndpointsAgainst(b, a);

      // Check interior segment crossings -> Cross
      for (let sa = 0; sa + 1 < a.points.length; sa++) {
        for (let sb = 0; sb + 1 < b.points.length; sb++) {
          const hit = segmentIntersection(
            a.points[sa]!,
            a.points[sa + 1]!,
            b.points[sb]!,
            b.points[sb + 1]!,
          );
          if (hit) {
            addHit({
              kind: "cross",
              point: hit,
              page: a.page,
              runIds: [a.id, b.id],
              label: "Cross Intersection",
            });
          }
        }
      }
    }
  }

  // 3. Vertical riser callouts near run endpoints
  const riseByRunId = new Map<string, { totalRise: number; count: number }>();
  const textRuns = opts.textRuns ?? [];
  if (textRuns.length > 0) {
    const riserTexts: { pt: Point; height: number; raw: string }[] = [];
    for (const tr of textRuns) {
      const m = RISER_RX.exec(tr.str);
      if (!m) continue;
      const parsed = m[1] ? Number(m[1]) : NaN;
      const height = Number.isFinite(parsed) && parsed > 0 ? parsed : defaultRise;
      riserTexts.push({
        pt: { x: tr.x + (tr.width ?? 0) / 2, y: tr.y + (tr.height ?? 0) / 2 },
        height,
        raw: tr.str.trim(),
      });
    }

    for (const rt of riserTexts) {
      let bestRun: PolylengthMarkup | null = null;
      let bestPt: Point | null = null;
      let bestDist = 36;
      for (const run of activeRuns) {
        const ends = [run.points[0]!, run.points[run.points.length - 1]!];
        for (const ep of ends) {
          const d = dist(rt.pt, ep);
          if (d <= bestDist) {
            bestDist = d;
            bestRun = run;
            bestPt = ep;
          }
        }
      }
      if (bestRun && bestPt) {
        addHit({
          kind: "riser",
          point: bestPt,
          page: bestRun.page,
          runIds: [bestRun.id],
          riserHeight: rt.height,
          label: `Riser (${rt.raw}, +${rt.height})`,
        });
        const prev = riseByRunId.get(bestRun.id) ?? { totalRise: 0, count: 0 };
        prev.totalRise += rt.height;
        prev.count += 1;
        riseByRunId.set(bestRun.id, prev);
      }
    }
  }

  // 4. Build grouped CountMarkups per fitting kind & riseDrop patches for riser runs
  const countsByKind: Record<MepFittingKind, number> = {
    "elbow-90": 0,
    "elbow-45": 0,
    tee: 0,
    cross: 0,
    riser: 0,
  };
  const byKindPage = new Map<string, { kind: MepFittingKind; page: number; points: Point[] }>();
  for (const hit of fittings) {
    countsByKind[hit.kind]++;
    const key = `${hit.kind}:${hit.page}`;
    const entry = byKindPage.get(key) ?? { kind: hit.kind, page: hit.page, points: [] };
    entry.points.push(hit.point);
    byKindPage.set(key, entry);
  }

  const csiDivision = inferCsiDivision(activeRuns);
  const now = Date.now();
  const fittingMarkups: CountMarkup[] = [];
  for (const group of byKindPage.values()) {
    const style = FITTING_STYLE[group.kind];
    for (const pt of group.points) {
      fittingMarkups.push({
        id: newId(),
        type: "count",
        page: group.page,
        layerId: opts.layerId ?? null,
        author: opts.author,
        createdAt: now,
        strokeColor: style.color,
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillColor: style.color,
        fillOpacity: 0.85,
        lineStyle: "solid",
        subject: style.subject,
        comments: `Auto-detected ${style.subject} fitting`,
        x: pt.x,
        y: pt.y,
        custom: {
          source: "mep-network-takeoff",
          mepFittingKind: group.kind,
          csiDivision,
        },
      });
    }
  }

  const runUpdates: MepRunRiseUpdate[] = [];
  let totalVerticalRise = 0;
  for (const run of activeRuns) {
    const riseInfo = riseByRunId.get(run.id);
    if (!riseInfo || riseInfo.totalRise <= 0) continue;
    const patch = setRiseDrop(riseInfo.totalRise);
    const after: PolylengthMarkup = {
      ...run,
      ...patch,
      custom: {
        ...(run.custom ?? {}),
        csiDivision: typeof run.custom?.csiDivision === "string" ? run.custom.csiDivision : csiDivision,
        mepRiserCount: String(riseInfo.count),
      },
    };
    runUpdates.push({
      before: run,
      after,
      addedRise: riseInfo.totalRise,
      riserCount: riseInfo.count,
    });
    totalVerticalRise += riseInfo.totalRise;
  }

  return {
    analyzedRuns: activeRuns.length,
    fittings,
    countsByKind,
    fittingMarkups,
    runUpdates,
    totalVerticalRise,
  };
}

/** Format an MEP network fitting & riser analysis into compact Markdown for the AI panel. */
export function formatMepNetworkMarkdown(res: MepNetworkAnalysisResult): string {
  const lines = [
    `**MEP Network Takeoff** (${res.analyzedRuns} linear run${res.analyzedRuns === 1 ? "" : "s"})`,
    "",
    "| Fitting / Feature | Count |",
    "|---|---:|",
    `| 90° Elbows | ${res.countsByKind["elbow-90"]} |`,
    `| 45° Bends | ${res.countsByKind["elbow-45"]} |`,
    `| Tees | ${res.countsByKind.tee} |`,
    `| Crosses | ${res.countsByKind.cross} |`,
    `| Vertical Risers | ${res.countsByKind.riser} (+${res.totalVerticalRise.toFixed(1)} rise) |`,
  ];
  return lines.join("\n");
}
