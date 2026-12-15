import type { Markup } from "../scene/markup";
import type { SetEntry } from "./sets";
import type { RevisionInfo } from "./revisions";

/**
 * Carrying markups forward across revisions (Feature_list.md §1249-1255).
 *
 * §1249: "copies the unflattened markups from current revisions over to their
 * new revisions." That is the reviewer's whole workflow — a sheet comes back
 * marked up, a new revision lands, and the comments have to survive the jump or
 * they get re-typed by hand.
 *
 * This module PLANS the copy and nothing else. Inserting into a scene, and the
 * flatten/unflatten either side of it, are the caller's business — which keeps
 * the interesting part (what moves where, and what must NOT move twice) pure and
 * testable.
 */

export interface RevisionCopyOptions {
  /** §1249 — the feature itself. */
  copyMarkups: boolean;
  /** §1251 — unflatten previous revisions with session recovery data before copying. */
  unflattenBefore: boolean;
  /** §1253 — flatten the copied markups onto the current revision afterwards. */
  flattenAfter: boolean;
  /** §1255 — mark the superseded sheet so a reader outside the Set can tell. */
  stampSuperseded: boolean;
}

export const DEFAULT_REVISION_COPY: RevisionCopyOptions = {
  copyMarkups: false,
  unflattenBefore: false,
  flattenAfter: false,
  stampSuperseded: false,
};

/** One sheet's worth of copying. */
export interface CopyStep {
  /** The revision the markups come from — the one that WAS current. */
  from: SetEntry;
  /** The revision they go to — the newest. */
  to: SetEntry;
  /** The markups to insert, already re-pointed at the target page. */
  markups: Markup[];
}

export interface CopyPlan {
  steps: CopyStep[];
  /** Previous-revision sheets eligible to unflatten before copying (§1251). */
  unflattenSources: SetEntry[];
  /** Current-revision sheets to flatten after copying (§1253). */
  flattenTargets: SetEntry[];
  /** Sheets that would be stamped "Superseded" (§1255). */
  supersede: SetEntry[];
  /**
   * Sheets skipped, with why — a plan that silently does less than asked is
   * indistinguishable from one that worked.
   *
   * ⚠ Named per SHEET, not per base. Once a multi-page revision became several
   * sheets rather than one group, "2 skipped" against a repeated base said
   * nothing about which sheets were left behind.
   */
  skipped: { sheet: string; reason: string }[];
}

/**
 * Marks a markup as carried forward, so a second run doesn't copy it again.
 *
 * ⚠ Idempotence is the whole reason this exists. A Set re-reads its revisions
 * whenever files are added, and without a marker every pass would stack another
 * copy of every comment on the newest sheet — growing silently, and looking like
 * the feature worked each time.
 */
export const COPIED_FROM = "copiedFrom";

const copiedFrom = (m: Markup): string | undefined =>
  (m as Markup & { copiedFrom?: string }).copiedFrom;

/**
 * Which sheets carry markups forward, and which get stamped.
 *
 * `markupsOf` is injected rather than read from a store so the planner is pure —
 * the same reason the headers engine takes its context.
 *
 * ⚠ The source is the revision immediately BEFORE the newest, not every previous
 * one. §1249 says "from current revisions over to their new revisions" — the
 * comments live on the sheet that was current until now; sweeping up every
 * historical revision would resurrect comments that were already answered.
 */
export function planRevisionCopy(
  entries: readonly SetEntry[],
  info: ReadonlyMap<SetEntry, RevisionInfo>,
  opts: RevisionCopyOptions,
  markupsOf: (e: SetEntry) => readonly Markup[],
  newId: () => string,
  canUnflatten: (e: SetEntry) => boolean = () => false,
): CopyPlan {
  const plan: CopyPlan = { steps: [], unflattenSources: [], flattenTargets: [], supersede: [], skipped: [] };
  if (!opts.copyMarkups && !opts.stampSuperseded) return plan;
  const unflattenDocs = new Set<string>();
  const flattenDocs = new Set<string>();

  /**
   * Group by `info.sheet`, in the Set's order, so "the one before newest" is
   * well defined.
   *
   * ⚠⚠ **`sheet`, not `base` — the group has to be the one `analyseRevisions`
   * decided.** Grouping by base put every page of a multi-page revision in one
   * group, so `previous.at(-1)` was the newest revision's OWN last page and the
   * markups on the sheet that was actually superseded were never seen: driven,
   * and the panel answered "nothing new to carry forward" over a marked-up Rev
   * A. Two functions splitting one Set into groups by different keys is the
   * same failure as two writers ordering one Set differently.
   */
  const bySheet = new Map<string, SetEntry[]>();
  for (const e of entries) {
    const i = info.get(e);
    if (!i) continue;
    const list = bySheet.get(i.sheet);
    if (list) list.push(e);
    else bySheet.set(i.sheet, [e]);
  }

  for (const [, group] of bySheet) {
    if (group.length < 2) continue; // nothing was superseded
    // The sheet a skip line names: the base plus the sheet number that told the
    // two revisions apart.
    const label = (group[0].pageLabel ?? "").trim();
    const sheetName = `${info.get(group[0])?.base ?? group[0].fileName}${label ? ` · ${label}` : ""}`;
    const current = group.find((e) => info.get(e)?.isCurrent);
    if (!current) {
      plan.skipped.push({ sheet: sheetName, reason: "no current revision could be identified" });
      continue;
    }
    const previous = group.filter((e) => e !== current);
    if (opts.stampSuperseded) plan.supersede.push(...previous);
    if (!opts.copyMarkups) continue;

    // The one that was current until now: the last previous entry in Set order.
    const source = previous[previous.length - 1];
    if (!source.docId) {
      // §1249 needs the source's markups, and a file that was never opened has
      // none loaded. Reported rather than treated as "nothing to copy".
      plan.skipped.push({ sheet: sheetName, reason: `${source.fileName} isn't open, so its markups can't be read` });
      continue;
    }
    if (!current.docId) {
      plan.skipped.push({ sheet: sheetName, reason: `${current.fileName} isn't open, so markups can't be added to it` });
      continue;
    }

    const sourceWillUnflatten = opts.unflattenBefore && canUnflatten(source);
    if (sourceWillUnflatten && !unflattenDocs.has(source.docId)) {
      unflattenDocs.add(source.docId);
      plan.unflattenSources.push(source);
    }

    const already = new Set(
      markupsOf(current).map((m) => copiedFrom(m)).filter((x): x is string => !!x),
    );
    const carried = markupsOf(source)
      .filter((m) => m.page === source.pageIndex)
      // Never copy a markup that is itself a copy sitting on the source, and
      // never copy one this target already has.
      .filter((m) => !already.has(m.id))
      .map((m) => ({
        ...m,
        id: newId(),
        page: current.pageIndex,
        [COPIED_FROM]: m.id,
      })) as Markup[];

    if (!carried.length) {
      if (!sourceWillUnflatten) {
        plan.skipped.push({ sheet: sheetName, reason: "nothing new to carry forward" });
      }
      continue;
    }
    plan.steps.push({ from: source, to: current, markups: carried });
    if (opts.flattenAfter && !flattenDocs.has(current.docId)) {
      flattenDocs.add(current.docId);
      plan.flattenTargets.push(current);
    }
  }
  return plan;
}

/**
 * What the markup copy DID, with no mention of stamping — the after-the-fact
 * half of `describePlan`.
 *
 * ⚠⚠ **Because the two sentences ran together and stuttered.** ✅ Measured on
 * `:97` the first time §1255's writer ran for real: the panel read *"3 sheet(s)
 * stamped Superseded 3 superseded sheets stamped into copies."* `describePlan` is
 * a PLAN — it belongs in the "… Apply?" confirmation, where "3 sheet(s) stamped
 * Superseded" is a promise. Afterwards the stamping reports itself, and repeating
 * the promise beside the outcome invites the reader to wonder whether six sheets
 * were involved.
 */
export function describeCopiedMarkups(plan: CopyPlan): string | null {
  const sheets = plan.steps.length;
  if (!sheets) return null;
  const marks = plan.steps.reduce((n, s) => n + s.markups.length, 0);
  return `${marks} markup${marks === 1 ? "" : "s"} onto ${sheets} sheet${sheets === 1 ? "" : "s"}.`;
}

/** A one-line summary for the confirmation and the report. */
export function describePlan(plan: CopyPlan): string {
  const sheets = plan.steps.length;
  const marks = plan.steps.reduce((n, s) => n + s.markups.length, 0);
  const parts: string[] = [];
  if (plan.unflattenSources.length) {
    const u = plan.unflattenSources.length;
    parts.push(`unflatten ${u} previous document${u === 1 ? "" : "s"}`);
  }
  if (sheets) parts.push(`${marks} markup${marks === 1 ? "" : "s"} onto ${sheets} sheet${sheets === 1 ? "" : "s"}`);
  if (plan.flattenTargets.length) {
    const f = plan.flattenTargets.length;
    parts.push(`flatten ${f} current document${f === 1 ? "" : "s"}`);
  }
  if (plan.supersede.length) parts.push(`${plan.supersede.length} sheet(s) stamped Superseded`);
  if (!parts.length) return "Nothing to carry forward.";
  return parts.join("; ") + (plan.skipped.length ? `; ${plan.skipped.length} skipped` : "");
}

/**
 * §1251 and §1253 runtime prerequisites for `SetsPanel`: unflatten uses session
 * flatten recovery data on open previous documents, and flatten rewrites open
 * current documents after copied markups are inserted.
 */
export const revisionCopyNotes = {
  unflattenBefore:
    "Unflattens open previous revisions that were flattened in this session before copying their markups.",
  flattenAfter:
    "Flattens copied markups onto open current revisions after copying.",
} as const;
