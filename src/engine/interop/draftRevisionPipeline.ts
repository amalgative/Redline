/**
 * Automated Draft Revision Round-Trip pipeline (`Track F2`).
 *
 * Detects incoming Draft-plotted PDF revisions, migrates existing markups to
 * match page geometry changes, carries forward open pickups for Back-Check
 * (idempotently deduplicated), and flags markups overlapping diff regions as
 * `[Slip-sheet conflict]` items for reviewer resolution.
 */

import type { CompareSummary } from "../compare/compareRun";
import type { Markup } from "../scene/markup";
import { transformMarkupsForPageResize, type SlipPageResize } from "../batch/batchSlipSheet";

export interface PageSizePt {
  width: number;
  height: number;
}
import { SLIP_CONFLICT_TAG, isSlipConflictMarkup } from "../batch/slipConflictQueue";
import {
  carryOpenPickupsToRevision,
  dedupeCarriedPickups,
  isOpenPickupMarkup,
} from "./draftPickups";
import { analyzeCheckinImpact } from "../planroom/checkinCompare";

export interface DraftRevisionFileSignature {
  path: string;
  size: number;
  mtimeMs?: number;
  sha256?: string;
}

export interface DraftRevisionWatchEntry {
  docId: string;
  path: string;
  lastSignature: DraftRevisionFileSignature;
}

export function detectIncomingDraftRevision(
  prev: DraftRevisionFileSignature,
  next: DraftRevisionFileSignature,
): boolean {
  if (prev.path !== next.path) return true;
  if (prev.sha256 && next.sha256) return prev.sha256 !== next.sha256;
  if (prev.mtimeMs !== undefined && next.mtimeMs !== undefined && prev.mtimeMs !== next.mtimeMs) {
    return true;
  }
  return prev.size !== next.size;
}

export interface DraftRevisionPlanInput {
  oldMarkups: readonly Markup[];
  oldPageSize: PageSizePt;
  newPageSize: PageSizePt;
  revisionLabel: string;
  diffResult?: CompareSummary | null;
  existingBackChecks?: readonly Markup[];
  author?: string;
  migrateMarkups?: boolean;
  queueBackChecks?: boolean;
  flagConflicts?: boolean;
  now?: number;
}

export interface DraftRevisionPlan {
  migratedMarkups: Markup[];
  backCheckQueue: Markup[];
  conflictIds: string[];
  summary: {
    migratedCount: number;
    openPickupCount: number;
    backCheckAddedCount: number;
    conflictCount: number;
    resized: boolean;
  };
}

export function planDraftRevisionRoundTrip(input: DraftRevisionPlanInput): DraftRevisionPlan {
  const migrate = input.migrateMarkups ?? true;
  const queueBackChecks = input.queueBackChecks ?? true;
  const flagConflicts = input.flagConflicts ?? true;
  const resized =
    Math.abs(input.oldPageSize.width - input.newPageSize.width) > 0.5 ||
    Math.abs(input.oldPageSize.height - input.newPageSize.height) > 0.5;

  const resizes = new Map<number, SlipPageResize>();
  if (migrate && resized) {
    const pages = new Set(input.oldMarkups.map((m) => m.page));
    for (const p of pages) {
      resizes.set(p, {
        oldWidth: input.oldPageSize.width,
        oldHeight: input.oldPageSize.height,
        newWidth: input.newPageSize.width,
        newHeight: input.newPageSize.height,
      });
    }
  }
  const baseMarkups = migrate && resized
    ? transformMarkupsForPageResize(input.oldMarkups, resizes)
    : input.oldMarkups.map((m) => ({ ...m }));

  const conflictIds: string[] = [];
  let migratedMarkups: Markup[] = baseMarkups;

  if (flagConflicts && input.diffResult) {
    const impact = analyzeCheckinImpact(input.diffResult, baseMarkups);
    const hitSet = new Set(impact.affected.map((a) => a.id));
    migratedMarkups = baseMarkups.map((m) => {
      if (!hitSet.has(m.id)) return m;
      conflictIds.push(m.id);
      if (isSlipConflictMarkup(m)) return m;
      const existingNote = (m.comments ?? "").trim();
      const nextComments = existingNote ? `${existingNote}\n${SLIP_CONFLICT_TAG}` : SLIP_CONFLICT_TAG;
      return {
        ...m,
        status: m.status || "Review",
        comments: nextComments,
      };
    });
  }

  const openPickups = input.oldMarkups.filter(isOpenPickupMarkup);
  let backCheckQueue: Markup[] = [];
  if (queueBackChecks && openPickups.length > 0) {
    const carried = carryOpenPickupsToRevision(openPickups, input.revisionLabel);
    backCheckQueue = dedupeCarriedPickups(carried, input.existingBackChecks ?? []);
  }

  return {
    migratedMarkups,
    backCheckQueue,
    conflictIds,
    summary: {
      migratedCount: migrate ? migratedMarkups.length : 0,
      openPickupCount: openPickups.length,
      backCheckAddedCount: backCheckQueue.length,
      conflictCount: conflictIds.length,
      resized,
    },
  };
}
