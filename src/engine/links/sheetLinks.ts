/**
 * Following a `MULTICORELINK:` cross-sheet reference (ROADMAP "LINK IMPORT").
 *
 * ## What the scheme is
 *
 * An authoring tool writes sheet-index hyperlinks as
 * `MULTICORELINK:<project>-<sheet number>-<code>-<tail>`, e.g.
 * `MULTICORELINK:703400-C-310-FIRE-EXISTING CONDITIONS PLAN`. pdf.js refuses to
 * surface it as `url` because the scheme is outside its allow-list, so it
 * arrives as `unsafeUrl` and the importer previously skipped it — correctly, but
 * with a reason that blamed the file. This module is what makes it followable.
 *
 * ## What it names, measured rather than assumed
 *
 * ⚠⚠ **The leading sheet number is the TARGET, not the sheet the link is on.**
 * That was worth checking before anything was built: on
 * `FHES_Bid_Set_Drawings.pdf`, 22 of the 23 links sit on ONE page — p10,
 * `C-010 GENERAL NOTES`, the civil sheet index — and each row points at the
 * sheet it lists. Had the leading fields named the source, resolving on them
 * would have navigated to the page you are already standing on: plausible,
 * silent, and useless.
 *
 * ## Why number first, then title
 *
 * Measured on the same file's 86 page labels:
 *   - **sheet numbers are UNIQUE** (86/86 parsed, 0 duplicates), so a number hit
 *     is unambiguous;
 *   - **titles are NOT** — 8 titles are shared by two or three sheets
 *     ("STANDARD DETAILS" is p16 and p17, "METAL STUD FRAMING DETAILS" is three
 *     sheets). A title-first policy would silently pick one of three.
 *
 * ⚠ **But the authoring number goes STALE.** `C-110-DEMO-DEMOLITION PLAN` names
 * a sheet that does not exist — the set published it as `C-100 DEMOLITION PLAN`.
 * So a number miss is normal and must fall through to the title rather than fail.
 *
 * ⚠⚠ **And the tail is sometimes a sheet number that DISAGREES with the leading
 * one.** `703400-L-100-PLANT-L-110` carries number `L-100` (p19) and tail
 * `L-110` (p20) — two different real sheets. Both readings are defensible from
 * the string alone, so this resolves to neither: it is reported as a conflict.
 * **Navigating to a confidently wrong sheet on a bid set is the failure this
 * whole module exists to avoid**, and it is the case a "number wins" rule would
 * get wrong without ever saying so.
 */

/** A sheet in the document: its 0-based page, its number, and its title. */
export interface SheetRef {
  /** 0-based page index, matching every other `page` in this codebase. */
  page: number;
  /** e.g. "C-100", "P-121A". Empty when the label carries no number. */
  number: string;
  /** e.g. "DEMOLITION PLAN". */
  title: string;
}

/**
 * Split a page label into its sheet number and title.
 *
 * ⚠ **The separator is not consistent, even within one set.** This document
 * mixes `"G-001 - COVER SHEET"` with `"C-100 DEMOLITION PLAN"`. A matcher that
 * split on `" - "` alone reported a confident and WRONG 0/11 in an earlier
 * session, which is why both forms are handled and why the parser is checked
 * against all 86 labels in the tests rather than against a sample.
 */
const SHEET_NUMBER = /^([A-Z]{1,3}-?\d{1,4}(?:\.\d{1,3})?[A-Z]?)\s*(?:-\s*)?(.*)$/i;

/**
 * Canonical comparison key for matching sheet numbers across callout styles
 * (e.g. `"A-401"`, `"a 401"`, and `"A401"` all normalize to `"A401"`, while
 * dotted sub-sheets like `"A-4.01"` and `"A4.01"` normalize to `"A4.01"`).
 */
export function normalizeSheetKey(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, "");
}

export function parseSheetLabel(label: string): { number: string; title: string } {
  const m = SHEET_NUMBER.exec(label.trim());
  if (!m) return { number: "", title: label.trim() };
  return { number: m[1].toUpperCase(), title: m[2].trim() };
}

/** Build the lookup table from the document's page labels (index = page). */
export function sheetIndex(labels: readonly (string | null | undefined)[]): SheetRef[] {
  return labels.map((l, page) => ({ page, ...parseSheetLabel(l ?? "") }));
}

/** A parsed `MULTICORELINK:` target. */
export interface MulticoreTarget {
  raw: string;
  /** Project code, e.g. "703400". Present in every sample seen; not required. */
  project?: string;
  /** The authoring sheet number, e.g. "C-310". May be STALE — see the header. */
  number: string;
  /** The discipline code, e.g. "FIRE". Carried but not matched on. */
  code?: string;
  /** Whatever follows: usually a title, sometimes another sheet number. */
  tail: string;
}

const MULTICORE = /^MULTICORELINK:(.*)$/i;
/** `<project>-<number>-<code>-<tail>`; the number itself may contain a dash or dot. */
const TARGET = /^(\d+)-([A-Za-z]{1,3}-?\d{1,4}(?:\.\d{1,3})?[A-Za-z]?)-([A-Za-z]+)-(.*)$/;

export function parseMulticoreLink(url: string): MulticoreTarget | null {
  const head = MULTICORE.exec(url.trim());
  if (!head) return null;
  const body = head[1].trim();
  if (!body) return null;
  const m = TARGET.exec(body);
  if (m) {
    return { raw: body, project: m[1], number: m[2].toUpperCase(), code: m[3], tail: m[4].trim() };
  }
  // ⚠ Not every producer has to use the four-field shape. Rather than refuse,
  // treat a leading sheet-number-looking token as the number and the rest as the
  // tail — the same two keys the resolver wants.
  const loose = SHEET_NUMBER.exec(body);
  if (loose) return { raw: body, number: loose[1].toUpperCase(), tail: loose[2].trim() };
  return { raw: body, number: "", tail: body };
}

/** What following a target should do. */
export type SheetResolution =
  /** Exactly one sheet matched. `by` records which key won, for the panel. */
  | { kind: "page"; page: number; by: "number" | "title" }
  /**
   * More than one sheet is defensible. **Reported, never guessed** — see the
   * header on why a confident wrong jump is the worst outcome here.
   */
  | { kind: "ambiguous"; pages: number[]; why: "title" | "conflict" }
  | { kind: "unresolved" };

const norm = (s: string) => s.trim().toUpperCase().replace(/\s+/g, " ");

/**
 * Which tails in this document are worth reading as a target at all.
 *
 * ⚠⚠ **A tail attached to more than one leading sheet number cannot be naming a
 * sheet.** Measured: `C-300` is the tail of `C-200-GRAD-`, `C-300-SITE-` AND
 * `C-400-UTIL-` — three different index rows for three different plans. Reading
 * it as a target would have sent the Grading and Utility rows to the Site plan.
 * Every other tail in the set is used by exactly one leading number.
 *
 * This is the only place the resolver needs to see more than one link, and it is
 * what turns three reported "conflicts" into one. Without it the rule is safe but
 * needlessly pessimistic; with it, the single genuine disagreement
 * (`L-100` carrying both `L-100` and `L-110`) is still the one thing reported.
 */
export interface TargetContext {
  /** Tails that name only one leading number, i.e. could be a real target. */
  discriminating: Set<string>;
}

export function targetContext(targets: readonly MulticoreTarget[]): TargetContext {
  const numbersPerTail = new Map<string, Set<string>>();
  for (const t of targets) {
    if (!t.tail) continue;
    const key = norm(t.tail);
    const set = numbersPerTail.get(key) ?? new Set<string>();
    set.add(norm(t.number));
    numbersPerTail.set(key, set);
  }
  const discriminating = new Set<string>();
  for (const [tail, numbers] of numbersPerTail) if (numbers.size === 1) discriminating.add(tail);
  return { discriminating };
}

/**
 * Resolve a parsed target against the document's sheets.
 *
 * Order: the sheet NUMBER (unique when it hits), then the TITLE (may not be),
 * and a number/tail disagreement is a conflict rather than a winner.
 */
export function resolveSheetTarget(
  t: MulticoreTarget,
  sheets: readonly SheetRef[],
  ctx?: TargetContext,
): SheetResolution {
  const byNumber = t.number ? sheets.filter((s) => s.number && norm(s.number) === norm(t.number)) : [];

  // ⚠ Without a context every tail is taken at face value — safe, and pessimistic
  // by two links on the measured set. Callers importing a whole document should
  // pass `targetContext(...)`.
  const tailCounts = !ctx || ctx.discriminating.has(norm(t.tail));
  const tailAsNumber =
    t.tail && tailCounts ? sheets.filter((s) => s.number && norm(s.number) === norm(t.tail)) : [];

  // Does the tail name a DIFFERENT sheet by number? Then the string disagrees
  // with itself and neither reading may be silently preferred.
  if (byNumber.length === 1 && tailAsNumber.length === 1 && tailAsNumber[0].page !== byNumber[0].page) {
    return { kind: "ambiguous", pages: [byNumber[0].page, tailAsNumber[0].page], why: "conflict" };
  }

  // ⚠ SHIPS WITH ITS ORDER UNTESTED, and that is a fact about the design rather
  // than a gap. Swapping this with the tail-as-number lookup below changes no
  // outcome: the conflict guard above already returns for every case where the
  // two could disagree, so a mutant reordering them survives both suites. What
  // IS load-bearing — and IS tested — is that both come before the TITLE, since
  // numbers are unique in a set and titles are not.
  if (byNumber.length === 1) return { kind: "page", page: byNumber[0].page, by: "number" };
  if (byNumber.length > 1) return { kind: "ambiguous", pages: byNumber.map((s) => s.page), why: "title" };

  // The number is stale or absent — fall through to the title.
  if (t.tail) {
    // A tail that is itself a sheet number, with no leading match, is the target.
    if (tailAsNumber.length === 1) return { kind: "page", page: tailAsNumber[0].page, by: "number" };
    const byTitle = sheets.filter((s) => s.title && norm(s.title) === norm(t.tail));
    if (byTitle.length === 1) return { kind: "page", page: byTitle[0].page, by: "title" };
    if (byTitle.length > 1) return { kind: "ambiguous", pages: byTitle.map((s) => s.page), why: "title" };
  }

  return { kind: "unresolved" };
}

/** Convenience: URL → resolution, for callers holding the raw `unsafeUrl`. */
export function resolveMulticoreLink(
  url: string,
  sheets: readonly SheetRef[],
): SheetResolution | null {
  const t = parseMulticoreLink(url);
  return t ? resolveSheetTarget(t, sheets) : null;
}
