import type { FlagAction } from "../flags/flags";
import type { Hyperlink } from "./links";
import { mapRect, userToCanonical, type PdfBox, type Quarter } from "../export/pageTransform";
import type { SheetResolution } from "./sheetLinks";

/**
 * Reading the `/Link` annotations a PDF already has (`Feature_list.md` §1730).
 *
 * ⚠⚠ **Measured 2026-07-28: `FHES_Bid_Set_Drawings.pdf` carries 515 `/Link`
 * annotations — 463 follow to a page — and the app imported NONE of them.**
 * They are the keynote and detail cross-references a bid set exists to carry:
 * small rects clustered on the legend sheets (p27:60, p39:50, p40:98), each
 * pointing at another page. Opening the real set gave an empty Links panel and
 * 515 dead references. We could WRITE hyperlinks and could not READ a
 * customer's.
 *
 * ⚠ It went unnoticed because the only fixture the Links tests used was
 * `BB_test.pdf`, which has **zero** `/Link` annotations — every test passed
 * against a file with nothing to find. The tests here run against FHES.
 *
 * This module is the read direction. `export/pdfAnnots.ts` is the write
 * direction and already models the same two action kinds, so the round trip is
 * `jumpPage` ↔ `/GoTo` and `hyperlink` ↔ `/URI`.
 */

/** One `/Link` annotation, as pdf.js reports it. */
export interface RawLinkAnnot {
  subtype?: string;
  /** PDF user space, `[x0, y0, x1, y1]`. */
  rect?: number[];
  /** Set for a `/URI` action pdf.js considers SAFE to expose (http/https/…). */
  url?: string;
  /**
   * ⚠ Set for a `/URI` action whose scheme pdf.js will NOT hand over as `url` —
   * anything outside its allow-list. Measured on `FHES_Bid_Set_Drawings.pdf`:
   * **all 23** of its `/URI` links are `MULTICORELINK:…` sheet
   * cross-references written by the authoring tool, and every one arrives here
   * with `url` undefined and `unsafeUrl` set.
   *
   * Read ONLY to describe the link accurately when it is skipped. It is
   * deliberately not turned into an action: this build cannot follow a
   * `MULTICORELINK:` target, and a panel row that does nothing when clicked is
   * worse than an honest count.
   */
  unsafeUrl?: string;
  /** A named destination (string) or an explicit destination array. */
  dest?: string | unknown[] | null;
  /** Non-navigation actions pdf.js surfaces by name (e.g. `"JavaScript"`). */
  action?: string | null;
  id?: string;
}

export interface LinkPageInput {
  /** 0-based LOGICAL page index the links will sit on. */
  page: number;
  annotations: RawLinkAnnot[];
  /** The page's box + rotation — needed for the canonical transform. */
  geometry: { box: PdfBox; rotate: Quarter };
  /**
   * Resolve an explicit destination array to a 0-based page index, or `null`.
   * Supplied by the caller because it needs the pdf.js document
   * (`getPageIndex`), which this module deliberately does not import.
   */
  resolveDest: (dest: string | unknown[]) => Promise<number | null>;
  /**
   * Follow a vendor sheet reference (`MULTICORELINK:`) to a page.
   *
   * ⚠ Optional, and supplied by the DOCUMENT-level caller because resolving one
   * needs two things a single page does not have: every sheet's label, and every
   * other target in the file (see `sheetLinks.targetContext`). Absent, these
   * links are skipped exactly as before.
   */
  followSheetLink?: (url: string) => SheetResolution | null;
}

/** A link we could not turn into an action, and why. */
export interface SkippedLink {
  page: number;
  reason: string;
}

export interface ImportedLinks {
  hyperlinks: Hyperlink[];
  /**
   * ⚠ **Counted, never silently dropped.** 52 of FHES's 515 links do not
   * follow: 29 whose destination does not resolve to a page (broken in the
   * source file) and 23 carrying no target at all. A silent skip would make
   * "we imported 463" indistinguishable from "the file had 463". This codebase
   * has already paid for that once — `regionsToClouds` dropped 56 of 73
   * regions without a word.
   */
  skipped: SkippedLink[];
}

/**
 * Turn a page's `/Link` annotations into {@link Hyperlink}s.
 *
 * ⚠⚠ **The rect goes through `userToCanonical`, not straight across.** A
 * `/Link`'s rect is in PDF user space, which is offset by the page's
 * `/CropBox` origin and turned by its `/Rotate`. Copying the numbers verbatim
 * puts every link in the wrong place on exactly the sheets that have a crop or
 * a rotation — and correct on the simple pages you would test with. That
 * offset has bitten this codebase twice already (HANDOFF: exported markups,
 * then snap-to-content).
 *
 * ⚠ And all FOUR corners through the matrix, via `mapRect`: a quarter turn
 * swaps the axes, so mapping only two corners yields `minX > maxX` — an
 * inverted rect that hit-tests as nothing anywhere, reading as "the link does
 * not work" rather than as a bug.
 */
export async function importPageLinks(input: LinkPageInput, newId: () => string): Promise<ImportedLinks> {
  const hyperlinks: Hyperlink[] = [];
  const skipped: SkippedLink[] = [];
  const m = userToCanonical(input.geometry.box, input.geometry.rotate);

  for (const a of input.annotations) {
    if (a.subtype !== "Link") continue;

    const r = a.rect;
    if (!r || r.length < 4) {
      skipped.push({ page: input.page, reason: "the link has no rectangle" });
      continue;
    }

    const action = await linkAction(a, input.resolveDest, a.unsafeUrl && input.followSheetLink
      ? input.followSheetLink(a.unsafeUrl)
      : null);
    if (!action) {
      // ⚠ Three DIFFERENT failures, reported as three, because two of them are
      // defects in the source file and one is a limitation of ours. Measured on
      // FHES: 29 links whose destination does not resolve to a page (broken
      // cross-references in the bid set itself) and 23 carrying no target at
      // all. Collapsing them into "could not follow 52" would hide the fact
      // that the customer's drawings have 29 dead keynotes.
      const hadDest = a.dest !== undefined && a.dest !== null;
      // ⚠⚠ A link with an UNFOLLOWABLE URL is not a link with NO target, and
      // saying so blames the customer's file for our gap. Measured on FHES:
      // 515 links, 0 of them genuinely bare, and 23 carrying
      // `MULTICORELINK:<sheet>` — so the old "carries no destination and no
      // URL" was wrong in 100% of the cases where it fired. Report the scheme,
      // because that names what would have to be built to follow it.
      const scheme = a.unsafeUrl ? /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(a.unsafeUrl)?.[1] : undefined;
      // ⚠⚠ A sheet reference we DID parse but could not land is a different
      // failure from a scheme we cannot read at all, and the distinction is the
      // whole point: the first names a disagreement inside the customer's own
      // file, the second names a gap in this build. One reason for both would
      // send someone looking in the wrong place — which is exactly what the
      // old "carries no destination and no URL" did to these 23 links.
      const sheet = a.unsafeUrl && input.followSheetLink ? input.followSheetLink(a.unsafeUrl) : null;
      skipped.push({
        page: input.page,
        reason: a.action
          ? `the link runs a ${a.action} action, which has no equivalent here`
          : sheet?.kind === "ambiguous"
            ? sheet.why === "conflict"
              ? `its sheet reference names two different sheets (pages ${sheet.pages.map((p) => p + 1).join(" and ")}) — following it would be a guess`
              : `its sheet title matches ${sheet.pages.length} sheets (pages ${sheet.pages.map((p) => p + 1).join(", ")}) — following it would be a guess`
            : sheet?.kind === "unresolved"
              ? "its sheet reference names no sheet in this document"
              : scheme
            ? `its target uses the "${scheme}" scheme, which this build cannot follow`
            : a.unsafeUrl
              ? "its target is a URL this build cannot follow"
              : hadDest
                ? "its destination does not point at a page in this document — the link is broken in the source PDF"
                : "the link carries no destination and no URL",
      });
      continue;
    }

    const box = mapRect(m, {
      minX: Math.min(r[0], r[2]),
      minY: Math.min(r[1], r[3]),
      maxX: Math.max(r[0], r[2]),
      maxY: Math.max(r[1], r[3]),
    });
    const width = box.maxX - box.minX;
    const height = box.maxY - box.minY;
    // ⚠ A zero-area link is unclickable and would sit in the panel as a row
    // that does nothing. Reported rather than listed.
    if (!(width > 0 && height > 0)) {
      skipped.push({ page: input.page, reason: "the link's rectangle has no area" });
      continue;
    }

    hyperlinks.push({
      id: newId(),
      page: input.page,
      x: box.minX,
      y: box.minY,
      width,
      height,
      action,
      title: titleFor(action),
    });
  }

  return { hyperlinks, skipped };
}

/**
 * Parse a pdf.js `/GoToR` remote goto target exposed on `a.unsafeUrl`.
 *
 * pdf.js encodes `/GoToR` annotations into `unsafeUrl` as `<path>` or
 * `<path>#[<pageIndex>,...]`. Non-file URI schemes (`https:`, `mailto:`,
 * `MULTICORELINK:`, `javascript:`) return `null`.
 */
function parseGoToRUrl(unsafeUrl: string | undefined): { path: string; page?: number } | null {
  if (!unsafeUrl) return null;
  const trimmed = unsafeUrl.trim();
  if (!trimmed) return null;
  // Windows drive letters (`C:\...`) are valid paths; other schemes are URIs.
  if (/^[A-Za-z][A-Za-z0-9+.-]{1,}:/.test(trimmed)) return null;

  const hashIdx = trimmed.indexOf("#");
  const pathPart = (hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed).trim();
  if (!pathPart) return null;
  const frag = hashIdx >= 0 ? trimmed.slice(hashIdx + 1).trim() : "";

  let page: number | undefined;
  let hasExplicitDest = false;
  if (frag.startsWith("[")) {
    try {
      const dest = JSON.parse(frag);
      if (Array.isArray(dest) && typeof dest[0] === "number" && Number.isInteger(dest[0]) && dest[0] >= 0) {
        page = dest[0];
        hasExplicitDest = true;
      }
    } catch {
      // Ignore malformed fragment JSON; only treat as file link if extension matches.
    }
  }

  if (!hasExplicitDest && !/\.(pdf|amed)$/i.test(pathPart)) return null;
  return page !== undefined ? { path: pathPart, page } : { path: pathPart };
}

/**
 * The action a `/Link` performs, or `null` when we cannot follow it.
 *
 * ⚠ A URL is checked BEFORE a destination: a link can carry both, and the
 * `/URI` is what a viewer acts on.
 */
async function linkAction(
  a: RawLinkAnnot,
  resolveDest: (dest: string | unknown[]) => Promise<number | null>,
  sheet: SheetResolution | null,
): Promise<FlagAction | null> {
  if (typeof a.url === "string" && a.url.trim()) {
    return { kind: "hyperlink", url: a.url };
  }
  // ⚠ A resolved sheet reference becomes an ordinary page jump, so it behaves
  // like every other imported link from here on. Only an UNAMBIGUOUS one — an
  // ambiguous or unmatched target falls through to be reported, never guessed.
  if (sheet?.kind === "page") return { kind: "jumpPage", page: sheet.page };
  const goToR = parseGoToRUrl(a.unsafeUrl);
  if (goToR) {
    return {
      kind: "openFile",
      path: goToR.path,
      ...(goToR.page !== undefined ? { page: goToR.page } : {}),
    };
  }
  if (a.dest !== undefined && a.dest !== null) {
    const page = await resolveDest(a.dest as string | unknown[]).catch(() => null);
    // ⚠ `page` may legitimately be 0, so this is an explicit null check.
    if (page !== null) return { kind: "jumpPage", page };
  }
  return null;
}

/** A label so the panel lists something other than coordinates. */
function titleFor(action: FlagAction): string {
  if (action.kind === "hyperlink") {
    const url = action.url ?? "";
    return url.length > 48 ? `${url.slice(0, 45)}…` : url;
  }
  if (action.kind === "openFile") {
    const base = (action.path ?? "").split(/[\\/]/).pop() || action.path || "File";
    return action.page !== undefined ? `${base} (p. ${action.page + 1})` : base;
  }
  // ⚠ 1-based for display; `action.page` stays 0-based logical.
  return `Go to page ${(action.page ?? 0) + 1}`;
}

/** Merge per-page results, preserving order and accumulating the skip list. */
export function mergeImported(parts: readonly ImportedLinks[]): ImportedLinks {
  return {
    hyperlinks: parts.flatMap((p) => p.hyperlinks),
    skipped: parts.flatMap((p) => p.skipped),
  };
}

/**
 * A one-line summary for the panel/log.
 *
 * ⚠ Always mentions the skipped count when it is non-zero. "Imported 463
 * links" and "imported 463 of 515 links" are different statements, and only
 * the second one lets a user notice that something was left behind.
 */
export function describeImport(r: ImportedLinks): string {
  const n = r.hyperlinks.length;
  if (!n && !r.skipped.length) return "This document has no hyperlinks.";
  const total = n + r.skipped.length;
  if (!r.skipped.length) return `Imported ${n} hyperlink${n === 1 ? "" : "s"}.`;
  return (
    `Imported ${n} of ${total} hyperlinks. ${r.skipped.length} could not be followed — ` +
    `${summarizeReasons(r.skipped)}.`
  );
}

function summarizeReasons(skipped: readonly SkippedLink[]): string {
  const by = new Map<string, number>();
  for (const s of skipped) by.set(s.reason, (by.get(s.reason) ?? 0) + 1);
  return [...by.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([reason, n]) => `${n} where ${reason}`)
    .join(", ");
}
