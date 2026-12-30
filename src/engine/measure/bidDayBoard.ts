import type { Markup } from "../scene/markup";
import { markupBounds } from "../scene/markup";
import { rollupAssemblies, type TakeoffAssembly } from "./assemblies";
import type { DocCalibration } from "./calibration";
import { summarizeFieldProgress } from "./fieldProgress";

export interface BidDayDivisionOption {
  csiDivision: string;
  csiLabel: string;
}

export const STANDARD_BID_DIVISIONS: readonly BidDayDivisionOption[] = [
  { csiDivision: "03", csiLabel: "03 — Concrete" },
  { csiDivision: "05", csiLabel: "05 — Metals & Steel" },
  { csiDivision: "07", csiLabel: "07 — Thermal & Roofing" },
  { csiDivision: "08", csiLabel: "08 — Openings" },
  { csiDivision: "09", csiLabel: "09 — Finishes" },
  { csiDivision: "22", csiLabel: "22 — Plumbing" },
  { csiDivision: "23", csiLabel: "23 — HVAC" },
  { csiDivision: "26", csiLabel: "26 — Electrical" },
  { csiDivision: "31", csiLabel: "31 — Earthwork & Site" },
];

export interface BidDayDivisionClaim {
  csiDivision: string;
  csiLabel: string;
  ownerName: string;
  status: "claimed" | "in-progress" | "ready";
  updatedAt: number;
}

export interface BidDayCollision {
  page: number;
  csiDivision: string;
  subject: string;
  authors: string[];
  markupIds: string[];
  reason: string;
}

export interface BidDayDivisionRow {
  csiDivision: string;
  csiLabel: string;
  ownerName: string | null;
  status: "unclaimed" | "claimed" | "in-progress" | "ready";
  authorsActive: string[];
  markupCount: number;
  directCost: number;
  percentComplete: number;
}

export interface BidDayBoardSummary {
  divisions: BidDayDivisionRow[];
  collisions: BidDayCollision[];
  totalDirectCost: number;
  totalMarkups: number;
}

const TAKEOFF_TYPES = new Set(["area", "polylength", "length", "count"]);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function labelForDiv(div: string): string {
  return (
    STANDARD_BID_DIVISIONS.find((d) => d.csiDivision === div)?.csiLabel ??
    `${div} — Division ${div}`
  );
}

function csiOfMarkup(m: Markup): string {
  const custom = typeof m.custom?.csiDivision === "string" ? m.custom.csiDivision.trim() : "";
  const hit = /(\d{2})/.exec(custom || m.costCode || m.subject || "");
  return hit?.[1] ?? "09";
}

function boxesOverlap(
  a: { minX: number; minY: number; maxX: number; maxY: number },
  b: { minX: number; minY: number; maxX: number; maxY: number },
  pad = 10,
): boolean {
  return (
    a.maxX >= b.minX - pad &&
    a.minX <= b.maxX + pad &&
    a.maxY >= b.minY - pad &&
    a.minY <= b.maxY + pad
  );
}

/**
 * Aggregate multi-estimator CSI division ownership, progress, and direct-cost
 * subtotals on Bid Day, and detect cross-author double-count collisions on the
 * same sheet & CSI division.
 */
export function analyzeBidDayDivisionBoard(opts: {
  markups: readonly Markup[];
  assemblies: readonly TakeoffAssembly[];
  calibration: DocCalibration | null;
  claims: readonly BidDayDivisionClaim[];
}): BidDayBoardSummary {
  const takeoffs = opts.markups.filter((m) => TAKEOFF_TYPES.has(m.type) && !m.hidden);
  const bom = rollupAssemblies(takeoffs, opts.assemblies, opts.calibration);
  const costByMarkupId = new Map<string, number>();
  for (const r of bom) {
    if (!r.perMarkup) continue;
    for (const [mId, c] of Object.entries(r.perMarkup)) {
      costByMarkupId.set(mId, (costByMarkupId.get(mId) ?? 0) + c.totalCost);
    }
  }

  const { progressByKey } = summarizeFieldProgress(takeoffs);
  const claimByDiv = new Map<string, BidDayDivisionClaim>();
  for (const cl of opts.claims) {
    const prev = claimByDiv.get(cl.csiDivision);
    if (!prev || cl.updatedAt >= prev.updatedAt) {
      claimByDiv.set(cl.csiDivision, cl);
    }
  }

  const divBuckets = new Map<string, { markups: Markup[]; authors: Set<string>; cost: number }>();
  for (const cl of claimByDiv.values()) {
    if (!divBuckets.has(cl.csiDivision)) {
      divBuckets.set(cl.csiDivision, { markups: [], authors: new Set(), cost: 0 });
    }
  }

  for (const m of takeoffs) {
    const div = csiOfMarkup(m);
    const bucket = divBuckets.get(div) ?? { markups: [], authors: new Set(), cost: 0 };
    bucket.markups.push(m);
    if (m.author?.trim()) bucket.authors.add(m.author.trim());
    bucket.cost = round2(bucket.cost + (costByMarkupId.get(m.id) ?? 0));
    divBuckets.set(div, bucket);
  }

  const collisions: BidDayCollision[] = [];
  const seenCollision = new Set<string>();

  for (const [div, bucket] of divBuckets.entries()) {
    const claim = claimByDiv.get(div);

    // 1. Check same-page, same-CSI cross-author overlapping or same-subject takeoffs
    const byPage = new Map<number, Markup[]>();
    for (const m of bucket.markups) {
      const arr = byPage.get(m.page) ?? [];
      arr.push(m);
      byPage.set(m.page, arr);
    }

    for (const [page, list] of byPage.entries()) {
      for (let i = 0; i < list.length; i++) {
        const a = list[i]!;
        const authA = (a.author ?? "").trim();
        for (let j = i + 1; j < list.length; j++) {
          const b = list[j]!;
          const authB = (b.author ?? "").trim();
          if (!authA || !authB || authA.toLowerCase() === authB.toLowerCase()) continue;

          const subjA = (a.subject ?? "").trim().toLowerCase();
          const subjB = (b.subject ?? "").trim().toLowerCase();
          const sameSubject = Boolean(subjA && subjA === subjB);
          const ba = markupBounds(a);
          const bb = markupBounds(b);
          const overlap = Boolean(ba && bb && boxesOverlap(ba, bb, 12));

          if (sameSubject || overlap) {
            const key = `${page}:${div}:${[authA, authB].sort().join("|")}:${subjA || a.type}`;
            if (!seenCollision.has(key)) {
              seenCollision.add(key);
              collisions.push({
                page,
                csiDivision: div,
                subject: a.subject || b.subject || `Div ${div} Takeoff`,
                authors: [authA, authB].sort(),
                markupIds: [a.id, b.id],
                reason: overlap
                  ? `Overlapping Div ${div} takeoffs by ${authA} & ${authB} on p.${page + 1}`
                  : `Duplicate "${a.subject}" takeoffs by ${authA} & ${authB} on p.${page + 1}`,
              });
            }
          }
        }
      }

      // 2. Check takeoffs authored by someone other than the claimed division owner
      if (claim) {
        const stray = list.filter(
          (m) => m.author?.trim() && m.author.trim().toLowerCase() !== claim.ownerName.trim().toLowerCase(),
        );
        if (stray.length > 0) {
          const authors = [...new Set(stray.map((m) => m.author.trim()))].sort();
          const key = `claim:${page}:${div}:${authors.join("|")}`;
          if (!seenCollision.has(key)) {
            seenCollision.add(key);
            collisions.push({
              page,
              csiDivision: div,
              subject: `${labelForDiv(div)} (claimed by ${claim.ownerName})`,
              authors: [claim.ownerName, ...authors],
              markupIds: stray.map((m) => m.id),
              reason: `${authors.join(", ")} placed ${stray.length} Div ${div} markup${stray.length === 1 ? "" : "s"} while ${claim.ownerName} holds the claim`,
            });
          }
        }
      }
    }
  }

  const divisions: BidDayDivisionRow[] = [...divBuckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([div, bucket]) => {
      const claim = claimByDiv.get(div);
      const prog = progressByKey[`csi:${div}`];
      return {
        csiDivision: div,
        csiLabel: claim?.csiLabel || labelForDiv(div),
        ownerName: claim?.ownerName ?? null,
        status: claim?.status ?? "unclaimed",
        authorsActive: [...bucket.authors].sort(),
        markupCount: bucket.markups.length,
        directCost: bucket.cost,
        percentComplete: prog?.percentComplete ?? 0,
      };
    });

  return {
    divisions,
    collisions,
    totalDirectCost: round2(divisions.reduce((acc, d) => acc + d.directCost, 0)),
    totalMarkups: takeoffs.length,
  };
}

const CLAIM_TAG_RX = /\[BID-CLAIM\s+CSI=(\d{2})\s+STATUS=(claimed|in-progress|ready)\]/i;

/** Serialize a Bid-Day division claim into a structured Plan Room chat tag. */
export function serializeBidDayClaimChatTag(claim: BidDayDivisionClaim): string {
  return `[BID-CLAIM CSI=${claim.csiDivision} STATUS=${claim.status}] Claimed ${claim.csiLabel} (${claim.ownerName})`;
}

/** Parse live Bid-Day division claims from Plan Room chat messages. */
export function parseBidDayClaimsFromChat(
  messages: readonly { author?: string; user?: string; text?: string; body?: string; ts?: number }[],
): BidDayDivisionClaim[] {
  const byDiv = new Map<string, BidDayDivisionClaim>();
  for (const msg of messages) {
    const raw = msg.text ?? msg.body ?? "";
    const m = CLAIM_TAG_RX.exec(raw);
    if (!m) continue;
    const div = m[1]!;
    const status = m[2]!.toLowerCase() as "claimed" | "in-progress" | "ready";
    const ownerName = (msg.author ?? msg.user ?? "Estimator").trim() || "Estimator";
    const ts = typeof msg.ts === "number" ? msg.ts : Date.now();
    const prev = byDiv.get(div);
    if (!prev || ts >= prev.updatedAt) {
      byDiv.set(div, {
        csiDivision: div,
        csiLabel: labelForDiv(div),
        ownerName,
        status,
        updatedAt: ts,
      });
    }
  }
  return [...byDiv.values()];
}
