import { create } from "zustand";
import type { Markup } from "../scene/markup";
import { newId } from "../scene/markup";
import type { ScaleCalibration } from "../measure/calibration";
import type { PageOrigin } from "../measure/pageOrigin";
import { SELF_SOURCE, type PageEntry } from "../../state/pageModelStore";

/**
 * The page clipboard — Cut / Copy / Paste Pages (Feature_list.md §1875-1881).
 *
 * ⚠⚠ **`copyPages` in `engine/export/pageOps.ts` is NOT this.** That is pdf-lib's
 * export primitive, used in six places to build a NEW document out of pages; it
 * has no clipboard, no selection and no undo. `docs/TODO.md` F12 named the
 * absence of an editing clipboard for three sessions with that function sitting
 * one grep away, which is why this file says so at the top.
 *
 * ## What a clipped page IS
 *
 * A logical page is a {@link PageEntry} — a reference to `sourceIndex` of a
 * source, plus the rotation, crop and label the user gave that slot. So copying
 * a page copies a REFERENCE, not pixels: paste mints a fresh entry pointing at
 * the same source page. That is what makes Copy/Paste cheap on a 200 MB drawing
 * set, and it is also why {@link rehomeClip} exists — a reference is only
 * meaningful against the document that can resolve it.
 *
 * ⚠ The markups and the per-page calibration ride along, because a sheet without
 * its review is not the sheet the user copied. `ReplacePagesCommand` makes the
 * opposite trade for the opposite reason (slip-sheeting keeps the markups and
 * swaps the content); these two are the two halves of the same model.
 */

/** One page on the clipboard: the slot, its ink, and its scale. */
export interface ClippedPage {
  /** The page entry WITHOUT its identity — a paste always mints a fresh id, so
   *  a pasted sheet is a new sheet rather than a second reference to one. */
  entry: Omit<PageEntry, "id">;
  /** The markups drawn on that page. `page` is rewritten on paste. */
  markups: Markup[];
  /** That page's calibration override, if it had one. Absent ⇒ the destination
   *  document's default applies, which is the right answer for a paste into a
   *  document that measures differently. */
  calibration: ScaleCalibration | null;
  /**
   * §43.1 — that page's origin, if it had one. ⚠ Travels WITH the calibration: an
   * origin is a point measured at that page's scale, so a pasted sheet that kept
   * its scale and lost its origin would type coordinates from nowhere.
   */
  origin: PageOrigin | null;
}

export interface PageClip {
  /** The document the pages came from. ⚠ Load-bearing: a `self` reference means
   *  a DIFFERENT file once the clip is pasted anywhere else. */
  docId: string;
  pages: ClippedPage[];
  /** Only affects the wording a surface shows; a cut's pages are deleted by the
   *  cut itself, not by the paste. ⚠ Deliberately NOT "paste consumes the clip":
   *  Revu's Paste Pages can be repeated, and a cut that vanished after one paste
   *  would lose the pages if the user pasted into the wrong place. */
  op: "cut" | "copy";
}

interface PageClipboardState {
  clip: PageClip | null;
  set: (clip: PageClip | null) => void;
}

/**
 * Session-only, like Recent Tools — a page reference is meaningless once the
 * document it names is closed, so persisting it would restore a clipboard whose
 * pages cannot be resolved.
 */
export const usePageClipboardStore = create<PageClipboardState>((set) => ({
  clip: null,
  set: (clip) => set({ clip }),
}));

/** Build a clip from a document's page model, markups and calibration. Pure in
 *  its inputs so it can be tested without stores. */
export function buildClip(
  docId: string,
  pages: readonly number[],
  model: readonly PageEntry[],
  markups: readonly Markup[],
  pageCalibration: Readonly<Record<number, ScaleCalibration>>,
  op: "cut" | "copy" = "copy",
  pageOrigins: Readonly<Record<number, PageOrigin>> = {},
): PageClip {
  // ⚠ Ascending, and deduplicated. A selection arrives in click order, and
  // pasting 5,3,4 in click order would reorder the sheets relative to how they
  // sit in the document — which is not what "copy these three pages" means.
  const idx = [...new Set(pages)].sort((a, b) => a - b);
  const clipped: ClippedPage[] = [];
  for (const p of idx) {
    const entry = model[p];
    if (!entry) continue;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { id: _drop, ...rest } = entry;
    clipped.push({
      entry: { ...rest },
      markups: markups.filter((m) => m.page === p).map((m) => ({ ...m })),
      calibration: pageCalibration[p] ?? null,
      origin: pageOrigins[p] ?? null,
    });
  }
  return { docId, pages: clipped, op };
}

/**
 * Re-point a clip's `self` references at `sourceId` — used when pasting into a
 * document OTHER than the one the pages came from.
 *
 * ⚠⚠ **Without this a cross-document paste produces pages that render nothing
 * and report no error.** `sourceRendererFor` resolves `SELF_SOURCE` to *the
 * pasting document's* renderer, so page 4 of drawing A pasted into drawing B
 * silently becomes page 4 of B — a duplicate of a sheet already there, wearing
 * the copied sheet's label and markups. It does not throw, it does not draw
 * blank, and it looks like a feature that works (rule 30's shape).
 *
 * ⚠ Aux-source references are re-pointed too, by the same map: a page that
 * itself arrived by Insert Pages carries a source id private to the document it
 * was in, and that id means nothing anywhere else.
 */
export function rehomeClip(clip: PageClip, sourceIdFor: (originSource: string) => string): PageClip {
  return {
    ...clip,
    pages: clip.pages.map((p) =>
      p.entry.blank
        ? p // a blank sheet is synthesized, not referenced — nothing to re-home
        : { ...p, entry: { ...p.entry, source: sourceIdFor(p.entry.source) } },
    ),
  };
}

/** Every distinct source a clip references (blank pages contribute none). */
export function clipSources(clip: PageClip): string[] {
  return [...new Set(clip.pages.filter((p) => !p.entry.blank).map((p) => p.entry.source))];
}

/** True when the clip's pages can be resolved as-is against `docId`. */
export const clipIsLocalTo = (clip: PageClip, docId: string): boolean => clip.docId === docId;

/**
 * The markups for pasted pages: fresh markup ids, fresh GROUP ids, and the
 * destination page index.
 *
 * ⚠⚠ **The group re-map is not tidiness — without it a pasted group joins the
 * ORIGINAL page's group.** `groupSiblingIds` matches on `groupId` alone and
 * never on page, so two sheets carrying the same group id are one group: click
 * the pasted stamp and the selection reaches back onto the sheet it was copied
 * from, and dragging it moves markups on a page that is not on screen.
 *
 * ⚠ One fresh id PER SOURCE GROUP, not one per markup — a group of three that
 * became three groups of one would break just as quietly in the other
 * direction. That is why this takes the whole page's markups at once.
 */
export function pasteMarkups(markups: readonly Markup[], destPage: number): Markup[] {
  const groups = new Map<string, string>();
  return markups.map((m) => {
    const copy = { ...m, id: newId(), page: destPage } as Markup;
    if (m.groupId) {
      let g = groups.get(m.groupId);
      if (!g) {
        g = newId();
        groups.set(m.groupId, g);
      }
      copy.groupId = g;
    }
    return copy;
  });
}

/** A clip's pages as fresh {@link PageEntry}s — the shape a paste inserts. */
export function pasteEntries(clip: PageClip, newPageId: () => string): PageEntry[] {
  return clip.pages.map((p) => ({ ...p.entry, id: newPageId() }) as PageEntry);
}

/** The label a surface shows for the paste, e.g. "Paste 3 pages". */
export const pasteLabel = (clip: PageClip | null): string =>
  !clip || !clip.pages.length
    ? "Paste Pages"
    : clip.pages.length === 1
      ? "Paste Page"
      : `Paste ${clip.pages.length} Pages`;

export { SELF_SOURCE };
