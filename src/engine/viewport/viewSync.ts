import { MAX_ZOOM, MIN_ZOOM, type ViewportState } from "./ViewportTransform";

/**
 * §509 Synchronize Document / §511 Synchronize Page — what a FOLLOWER pane
 * should show when the leader moves.
 *
 * ## ⚠⚠ The two modes differ in ONE thing, and the spec says which
 *
 * §509: *"synchronizes the viewing windows … **by page index**, thus viewing
 * page 1 on document A will cause document B to automatically also view page
 * 1."*
 *
 * §511: *"synchronizes the viewing windows … **without regard to page index**,
 * allowing you to synchronize different pages across documents or different
 * pages in the same multi-page document."*
 *
 * So **both** sync the viewing window — the pan and the zoom. Only §509 also
 * drags the page index along. §511 exists precisely so a reader can hold two
 * DIFFERENT sheets side by side and have them move together, which is the
 * overlay-comparison workflow this whole feature is for.
 *
 * ⚠ Getting that backwards — treating §511 as "sync the page but not the view"
 * — would produce two panes that jump to the same sheet and then scroll
 * independently, which is the opposite of what the sentence describes and would
 * still look like *something* working.
 *
 * ## ⚠⚠ "The same place" between sheets of different sizes
 *
 * Panes are not the same size and sheets are not the same size — a 612×792
 * sheet beside a 792×612 one is ordinary in AEC, and this repo's own sample is
 * exactly that. Copying `scale` and `offset` verbatim would put the follower
 * somewhere unrelated the moment either differs.
 *
 * The invariant used instead is **the fraction of the sheet on screen, and the
 * fractional point at the centre.** If the leader is showing the middle of its
 * sheet at 40% of the sheet's width, the follower shows the middle of ITS sheet
 * at 40% of its own width. For identical panes and identical sheets that is the
 * identity, which `viewSync.test.ts` pins first.
 */

/** Off, §509 by page index, or §511 the view only. */
export type ViewSyncMode = "off" | "document" | "page";

/** A pane's size in CSS pixels. */
export interface Surface {
  width: number;
  height: number;
}

/** A sheet's presented size in points. */
export interface Sheet {
  width: number;
  height: number;
}

export interface SyncSource {
  /** 0-based page the leader is showing. */
  page: number;
  viewport: ViewportState;
  sheet: Sheet;
  surface: Surface;
}

export interface SyncTarget {
  pageCount: number;
  sheet: Sheet;
  surface: Surface;
}

/**
 * §509 — the page a follower should turn to, or `null` to leave it alone.
 *
 * ⚠ Clamped to the follower's own length: two documents rarely have the same
 * page count, and asking for page 40 of a 12-page set must show its last sheet
 * rather than nothing at all. ⚠ `page` mode returns null by design — that is
 * §511's *"without regard to page index"* in one line.
 */
export function followerPage(
  mode: ViewSyncMode,
  source: SyncSource,
  target: SyncTarget,
  pageOffset = 0,
): number | null {
  if (mode !== "document") return null;
  if (target.pageCount <= 0) return null;
  const raw = Math.trunc(source.page) + Math.trunc(pageOffset);
  return Math.min(Math.max(raw, 0), target.pageCount - 1);
}

/** Compute relative follower page offset given leader and follower per-doc offsets. */
export function computeRelativePageOffset(leaderOffset: number, followerOffset: number): number {
  return Math.trunc(followerOffset) - Math.trunc(leaderOffset);
}

/**
 * Derive per-document View Sync page offsets directly from the page each open
 * document currently has displayed (anchoring `anchorDocId` at `0`).
 */
export function offsetsFromCurrentPages(
  docs: readonly { id: string; currentPage: number }[],
  anchorDocId: string | null,
): Record<string, number> {
  if (docs.length === 0) return {};
  const anchor = docs.find((d) => d.id === anchorDocId) ?? docs[0]!;
  const anchorPage = Math.trunc(anchor.currentPage);
  const out: Record<string, number> = {};
  for (const d of docs) {
    const diff = Math.trunc(d.currentPage) - anchorPage;
    if (diff !== 0) out[d.id] = diff;
  }
  return out;
}

/** Normalize a sheet number / page label for case- and whitespace-insensitive comparison. */
export function normalizeSheetLabel(label: string): string {
  return label.trim().replace(/\s+/g, " ").toUpperCase();
}

/** Find the first 0-based page index in `targetLabels` matching `sourceLabel` cleanly. */
export function matchPageByLabel(
  sourceLabel: string | null | undefined,
  targetLabels: readonly (string | null | undefined)[] | null | undefined,
): number | null {
  if (!sourceLabel || !targetLabels || targetLabels.length === 0) return null;
  const want = normalizeSheetLabel(sourceLabel);
  if (!want) return null;
  for (let i = 0; i < targetLabels.length; i++) {
    const cand = targetLabels[i];
    if (!cand) continue;
    if (normalizeSheetLabel(cand) === want) return i;
  }
  return null;
}

/**
 * Resolve follower page in View Sync, preferring sheet-label matching when enabled
 * and falling back to clamped numeric offset if no matching label exists.
 */
export function resolveFollowerPage(opts: {
  mode: ViewSyncMode;
  source: SyncSource;
  target: SyncTarget;
  pageOffset?: number;
  alignByLabel?: boolean;
  sourceLabel?: string | null;
  targetLabels?: readonly (string | null | undefined)[] | null;
}): number | null {
  if (opts.mode !== "document" || opts.target.pageCount <= 0) return null;
  if (opts.alignByLabel) {
    const matched = matchPageByLabel(opts.sourceLabel, opts.targetLabels);
    if (matched !== null) {
      return Math.min(Math.max(matched, 0), opts.target.pageCount - 1);
    }
  }
  return followerPage(opts.mode, opts.source, opts.target, opts.pageOffset ?? 0);
}

/** Canonical symmetric key for storing a remembered page offset between two named documents. */
export function pairKeyForDocs(nameA: string, nameB: string): string {
  const a = nameA.trim().toLowerCase();
  const b = nameB.trim().toLowerCase();
  return a <= b ? `${a}\0${b}` : `${b}\0${a}`;
}

/**
 * Compute signed offset from `leaderName` to `followerName` from canonical persisted pairs.
 * A stored positive value for `(A, B)` with `A <= B` means `follower = leader + value` when `A` leads `B`,
 * and `follower = leader - value` when `B` leads `A`.
 */
export function signedPairOffset(
  pairOffsets: Readonly<Record<string, number>>,
  leaderName: string,
  followerName: string,
): number {
  const a = leaderName.trim().toLowerCase();
  const b = followerName.trim().toLowerCase();
  if (!a || !b || a === b) return 0;
  const raw = pairOffsets[pairKeyForDocs(a, b)];
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw === 0) return 0;
  const trunc = Math.trunc(raw);
  return a <= b ? trunc : -trunc;
}

/** The fractional point at the centre of the leader's window, 0..1 per axis. */
function centreFraction(source: SyncSource): { fx: number; fy: number } {
  const { scale, offsetX, offsetY } = source.viewport;
  const cx = (source.surface.width / 2 - offsetX) / scale;
  const cy = (source.surface.height / 2 - offsetY) / scale;
  return {
    fx: source.sheet.width > 0 ? cx / source.sheet.width : 0,
    fy: source.sheet.height > 0 ? cy / source.sheet.height : 0,
  };
}

/**
 * The viewport a follower should adopt, or `null` when sync is off.
 *
 * ⚠⚠ **Both §509 and §511 sync the view.** The mode changes only whether the
 * page comes with it — see {@link followerPage} and this module's header.
 */
export function followerViewport(
  mode: ViewSyncMode,
  source: SyncSource,
  target: SyncTarget,
): ViewportState | null {
  if (mode === "off") return null;
  if (source.viewport.scale <= 0) return null;
  if (!source.sheet.width || !source.sheet.height) return null;
  if (!target.sheet.width || !target.sheet.height) return null;

  /**
   * Keep the same FRACTION of the sheet visible. Leader shows
   * `surface.width / scale` points of a `sheet.width`-point sheet; the follower
   * must show the same share of its own.
   */
  const visibleFraction = source.surface.width / source.viewport.scale / source.sheet.width;
  const rawScale = target.surface.width / (visibleFraction * target.sheet.width);
  // ⚠ Clamped by the same bounds the wheel obeys: a follower outside them would
  // be a zoom the user cannot get back from with the controls they have.
  const scale = Math.min(Math.max(rawScale, MIN_ZOOM), MAX_ZOOM);

  const { fx, fy } = centreFraction(source);
  return {
    scale,
    offsetX: target.surface.width / 2 - fx * target.sheet.width * scale,
    offsetY: target.surface.height / 2 - fy * target.sheet.height * scale,
  };
}

/**
 * Convert a stack-space viewport into page-local coordinates anchored at `box`'s
 * top-left origin so multi-page/spread viewports sync cleanly across panes.
 */
export function toPageLocalViewport(vp: ViewportState, box: { x: number; y: number }): ViewportState {
  return {
    scale: vp.scale,
    offsetX: vp.offsetX + box.x * vp.scale,
    offsetY: vp.offsetY + box.y * vp.scale,
  };
}

/**
 * Re-anchor a page-local viewport computed by `followerViewport` back into the
 * follower's stack at `box`.
 */
export function fromPageLocalViewport(localVp: ViewportState, box: { x: number; y: number }): ViewportState {
  return {
    scale: localVp.scale,
    offsetX: localVp.offsetX - box.x * localVp.scale,
    offsetY: localVp.offsetY - box.y * localVp.scale,
  };
}

/**
 * Whether the two sync modes may be on together.
 *
 * ⚠ They may not: §511 is *"without regard to page index"* and §509 is *"by
 * page index"*, so "both on" has no meaning — the menu offers them as
 * alternatives and this is the rule the menu is built from.
 */
export const SYNC_MODES: readonly { mode: ViewSyncMode; label: string; section: number }[] = [
  { mode: "document", label: "Synchronize Document", section: 509 },
  { mode: "page", label: "Synchronize Page", section: 511 },
];

/** Turning a mode on turns the other off; turning it on twice turns it off. */
export function toggleSyncMode(current: ViewSyncMode, clicked: ViewSyncMode): ViewSyncMode {
  return current === clicked ? "off" : clicked;
}
