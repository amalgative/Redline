import type { Markup } from "../scene/markup";
import type { DocFlags, FlagAction, FlagRecord } from "../flags/flags";
import { flagKey } from "../flags/flags";
import type { DocLinks, Hyperlink, Place } from "../links/links";
import type { DocSpaces, Space } from "../spaces/spaces";
import type { DocStitch, StitchRegion } from "./stitchDoc";
import type { Matchline, StitchPair } from "./stitch";

/**
 * Carry a document's page-indexed data onto a SUBSET of its pages — Extract
 * Pages and Split Document (defect 31).
 *
 * ## Why this exists
 *
 * ⚠⚠ **Both operations produced a page subset and silently took nothing with
 * it.** The exporter was called with no flags, links, spaces or stitching, and
 * `extractPages` then built a fresh `PDFDocument` and copied only pages — which
 * does not carry document-level structures — so even the parts that had been
 * passed would not have survived. The output was ink and paper: correct-looking,
 * and missing every Flag, Place, hyperlink, Space and stitching region the sheet
 * had. Nothing said so.
 *
 * ⚠ It was never obviously a bug, which is why it lasted: the output IS a subset,
 * so a Space on page 5 or a matchline pairing pages 2 and 3 genuinely cannot come
 * along unchanged. **RULED (the owner, 2026-08-13): remap to the surviving pages, drop
 * what dangles, and REPORT the count** — the §1634 shape, where deleting a Space
 * converts the actions that jumped to it and says how many.
 *
 * ## The two rules that are not symmetric, and why
 *
 * A thing whose OWN page is gone is dropped: it has nowhere to be. A thing that
 * survives but whose TARGET is gone is handled per object, and the difference is
 * deliberate:
 *
 * - A **flag** is a panel row with a title, a colour and an order. It is worth
 *   keeping without its jump, so a dangling action degrades to `location` — the
 *   flag's own place on the sheet — and is counted as RETARGETED, exactly as
 *   §1634 converts a jump-to-Space into a Snapshot View rather than deleting the
 *   flag.
 * - A **hyperlink** is a clickable rectangle and nothing else. Degrading it
 *   leaves a rectangle that swallows clicks and does nothing, which is worse than
 *   no rectangle, so it is DROPPED and counted.
 *
 * ⚠⚠ **The case to get right first is a stitch PAIR whose other end did not
 * survive.** A matchline pairs with exactly one matchline on a different page; if
 * one end goes and the pair stays, `solveStitch` answers `unknown-matchline` and
 * the composed view silently loses a sheet rather than showing an obviously
 * missing thing. `pageSubset.test.ts` opens with that case.
 */

/** How many of each thing did not come along, and how many were degraded. */
export interface PageSubsetReport {
  markups: number;
  flags: number;
  places: number;
  hyperlinks: number;
  spaces: number;
  regions: number;
  matchlines: number;
  /** Pairings dropped because the matchline at the other end did not survive. */
  pairs: number;
  /** Flag actions whose target page (or Place, or Space) is gone; now `location`. */
  retargeted: number;
}

export const EMPTY_SUBSET_REPORT: PageSubsetReport = Object.freeze({
  markups: 0, flags: 0, places: 0, hyperlinks: 0, spaces: 0,
  regions: 0, matchlines: 0, pairs: 0, retargeted: 0,
}) as PageSubsetReport;

/** Everything page-indexed that a subset export can carry. All optional: a
 *  caller that has no Spaces passes none, and gets none back. */
export interface PageSubsetData {
  markups?: readonly Markup[];
  flags?: DocFlags;
  links?: DocLinks;
  spaces?: DocSpaces;
  stitch?: DocStitch;
  pageLabels?: readonly (string | null)[];
}

/**
 * Source page index → index in the output, for pages copied in `indices` order.
 *
 * ⚠ First occurrence wins. `extractPages` accepts a repeated index and copies the
 * page twice; there is no sane way to duplicate a Space, so the data follows the
 * FIRST copy. Stated because a silent second answer would be worse.
 */
export function pageIndexMap(indices: readonly number[]): Map<number, number> {
  const map = new Map<number, number>();
  indices.forEach((src, out) => {
    if (src >= 0 && !map.has(src)) map.set(src, out);
  });
  return map;
}

/** Whether an action points at a page/Place/Space that is no longer there. */
function actionDangles(
  a: FlagAction | undefined,
  map: Map<number, number>,
  places: ReadonlySet<string>,
  spaces: ReadonlySet<string>,
): boolean {
  if (!a) return false;
  switch (a.kind) {
    case "jumpPage":
    case "snapshot":
      return a.page == null ? false : !map.has(a.page);
    case "jumpPlace":
      return a.place != null && !places.has(a.place);
    case "jumpSpace":
      return a.space != null && !spaces.has(a.space);
    // `location`, `hyperlink` (a URL) and `openFile` (a path) name no page.
    default:
      return false;
  }
}

/** Rewrite an action's page onto the subset. Callers check `actionDangles` first. */
function remapAction(a: FlagAction, map: Map<number, number>): FlagAction {
  if ((a.kind === "jumpPage" || a.kind === "snapshot") && a.page != null) {
    return { ...a, page: map.get(a.page)! };
  }
  return a;
}

/**
 * Remap `data` onto the pages in `indices` (0-based source indices, in output
 * order). Returns only what survives, plus the count of what did not.
 *
 * ⚠ Pure: no stores, no PDF, no clock. The caller decides what to do with the
 * report — and it must do something, because "silently" is the half of defect 31
 * that was certainly wrong.
 */
export function remapToPageSubset(
  data: PageSubsetData,
  indices: readonly number[],
): { data: PageSubsetData; report: PageSubsetReport } {
  const map = pageIndexMap(indices);
  const on = (page: number) => map.has(page);
  const to = (page: number) => map.get(page)!;
  const report: PageSubsetReport = { ...EMPTY_SUBSET_REPORT };
  const out: PageSubsetData = {};

  if (data.markups) {
    const kept = data.markups.filter((m) => on(m.page));
    report.markups = data.markups.length - kept.length;
    out.markups = kept.map((m) => ({ ...m, page: to(m.page) }));
  }

  if (data.spaces) {
    const kept = data.spaces.spaces.filter((s) => on(s.page));
    report.spaces = data.spaces.spaces.length - kept.length;
    out.spaces = { ...data.spaces, spaces: kept.map((s): Space => ({ ...s, page: to(s.page) })) };
  }

  // Names of surviving Places / Spaces — what a jumpPlace / jumpSpace action
  // joins on (§1725: Places join by NAME, not id).
  const placeNames = new Set<string>(
    (data.links?.places ?? []).filter((p) => on(p.page)).map((p) => p.name),
  );
  const spaceNames = new Set<string>((out.spaces?.spaces ?? []).map((s) => s.name));

  if (data.links) {
    const keptPlaces = data.links.places.filter((p) => on(p.page));
    report.places = data.links.places.length - keptPlaces.length;

    // A hyperlink goes if its own page goes OR its action's target does: a
    // rectangle that swallows a click and does nothing is worse than none.
    const keptLinks = data.links.hyperlinks.filter(
      (h) => on(h.page) && !actionDangles(h.action, map, placeNames, spaceNames),
    );
    report.hyperlinks = data.links.hyperlinks.length - keptLinks.length;

    out.links = {
      ...data.links,
      places: keptPlaces.map((p): Place => ({ ...p, page: to(p.page) })),
      hyperlinks: keptLinks.map((h): Hyperlink => ({ ...h, page: to(h.page), action: remapAction(h.action, map) })),
    };
  }

  if (data.flags) {
    const keptFlags: FlagRecord[] = [];
    for (const f of data.flags.unlinked) {
      if (!on(f.page)) {
        report.flags++;
        continue;
      }
      if (actionDangles(f.action, map, placeNames, spaceNames)) {
        // §1634's answer: keep the row, lose the jump, and say so.
        report.retargeted++;
        keptFlags.push({ ...f, page: to(f.page), action: { kind: "location" } });
      } else {
        keptFlags.push({ ...f, page: to(f.page), action: remapAction(f.action, map) });
      }
    }
    // Style and order are keyed by flag; a LINKED flag's key is its markup id, so
    // it survives exactly as far as the markup did.
    const liveMarkups = new Set((out.markups ?? data.markups ?? []).map((m) => m.id));
    const linkedStyle = Object.fromEntries(
      Object.entries(data.flags.linkedStyle).filter(([id]) => (data.markups ? liveMarkups.has(id) : true)),
    );
    const live = new Set<string>([
      ...keptFlags.map((f) => flagKey(false, f.id)),
      ...Object.keys(linkedStyle).map((id) => flagKey(true, id)),
    ]);
    out.flags = {
      ...data.flags,
      unlinked: keptFlags,
      linkedStyle,
      // Unknown keys are ignored by the panel, but a saved order full of dead
      // keys is a file nobody can read; drop them rather than count them.
      order: data.flags.order.filter((k) => live.has(k)),
    };
  }

  if (data.stitch) {
    const keptRegions = data.stitch.regions.filter((r) => on(r.page));
    report.regions = data.stitch.regions.length - keptRegions.length;
    const keptLines = data.stitch.matchlines.filter((m) => on(m.page));
    report.matchlines = data.stitch.matchlines.length - keptLines.length;

    // ⚠⚠ THE CASE THIS MODULE EXISTS FOR. A pair whose other end did not survive
    // must go: `solveStitch` answers `unknown-matchline` for a pairing that names
    // a matchline it cannot find, and the composed view then drops a sheet
    // silently rather than showing something obviously missing.
    const liveLines = new Set(keptLines.map((m) => m.id));
    const keptPairs = data.stitch.pairs.filter((p) => liveLines.has(p.fromId) && liveLines.has(p.toId));
    report.pairs = data.stitch.pairs.length - keptPairs.length;

    out.stitch = {
      ...data.stitch,
      regions: keptRegions.map((r): StitchRegion => ({ ...r, page: to(r.page) })),
      matchlines: keptLines.map((m): Matchline => ({ ...m, page: to(m.page) })),
      pairs: keptPairs.map((p): StitchPair => ({ ...p })),
    };
  }

  if (data.pageLabels) {
    // Labels are positional, so they are re-indexed rather than filtered: the
    // output's page 0 wears the label of whichever source page it came from.
    const labels = data.pageLabels;
    out.pageLabels = indices
      .filter((src) => map.get(src) != null)
      .filter((src, i, arr) => arr.indexOf(src) === i)
      .map((src) => labels[src] ?? null);
  }

  return { data: out, report };
}

/** Whether anything at all was lost or degraded. */
export function subsetLostAnything(r: PageSubsetReport): boolean {
  return (
    r.markups + r.flags + r.places + r.hyperlinks + r.spaces +
      r.regions + r.matchlines + r.pairs + r.retargeted > 0
  );
}

/**
 * One sentence naming what did not fit, for the notice the ruling requires —
 * `null` when nothing was lost, so the caller says nothing rather than "0 items".
 *
 * ⚠ It names the THINGS, not a total. "4 items were dropped" is the kind of
 * honest report this repo has learned to distrust: a count of what happened is
 * only useful if the reader can tell what happened to what.
 */
export function describeSubsetLosses(r: PageSubsetReport): string | null {
  if (!subsetLostAnything(r)) return null;
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const dropped: string[] = [];
  if (r.markups) dropped.push(plural(r.markups, "markup"));
  if (r.flags) dropped.push(plural(r.flags, "flag"));
  if (r.places) dropped.push(plural(r.places, "place"));
  if (r.hyperlinks) dropped.push(plural(r.hyperlinks, "hyperlink"));
  if (r.spaces) dropped.push(plural(r.spaces, "space"));
  if (r.regions) dropped.push(plural(r.regions, "stitching region"));
  if (r.matchlines) dropped.push(plural(r.matchlines, "matchline"));
  if (r.pairs) dropped.push(plural(r.pairs, "matchline pairing"));
  const parts: string[] = [];
  if (dropped.length) {
    const list =
      dropped.length === 1
        ? dropped[0]
        : `${dropped.slice(0, -1).join(", ")} and ${dropped[dropped.length - 1]}`;
    // "1 flag was dropped" / "1 flag and 2 spaces were dropped".
    const verb = dropped.length === 1 && dropped[0].startsWith("1 ") ? "was" : "were";
    parts.push(`${list} ${verb} dropped — nothing here has a page to sit on`);
  }
  if (r.retargeted) {
    parts.push(
      `${plural(r.retargeted, "flag action")} pointed outside these pages and now ${r.retargeted === 1 ? "shows" : "show"} the flag's own location`,
    );
  }
  return `${parts.join("; ")}.`;
}
