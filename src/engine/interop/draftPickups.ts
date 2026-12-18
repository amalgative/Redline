import { markupBounds, newId, type Markup } from "../scene/markup";

export const PICKUP_STATUS_FOR_PICKUP = "For Pickup";
export const PICKUP_STATUS_PICKED_UP = "Picked Up in Draft";
export const PICKUP_STATUS_BACK_CHECKED = "Back-Checked";

const CLOSED_PICKUP_STATUSES = new Set([
  "back-checked",
  "closed",
  "completed",
  "rejected",
  "accepted",
]);

export interface DraftPickupItem {
  readonly id?: string;
  readonly kind: string;
  readonly author?: string;
  readonly subject?: string;
  readonly status?: string;
  readonly text?: string;
  readonly color?: string;
  readonly page: number;
  readonly rect?: readonly [number, number, number, number];
  readonly start?: { readonly x: number; readonly y: number };
  readonly end?: { readonly x: number; readonly y: number };
  readonly vertices?: readonly { readonly x: number; readonly y: number }[];
  readonly strokes?: readonly (readonly { readonly x: number; readonly y: number }[])[];
}

export interface DraftPickupPackage {
  readonly schema: "amalgative.redline.pickups.v1";
  readonly document: string;
  readonly exportedAt: string;
  readonly count: number;
  readonly markups: readonly DraftPickupItem[];
}

/** Whether a markup represents an unresolved / open redline pickup item. */
export function isOpenPickupMarkup(m: Markup): boolean {
  const st = m.status?.trim().toLowerCase();
  if (!st) return true;
  return !CLOSED_PICKUP_STATUSES.has(st);
}

/** Type guard for `{ x, y }` geometry endpoints. */
function isPt(v: unknown): v is { readonly x: number; readonly y: number } {
  return !!v && typeof v === "object" && typeof (v as { x?: unknown }).x === "number" && typeof (v as { y?: unknown }).y === "number";
}

/** Map a Redline markup onto Amalgative Draft's `ImportedMarkupItem` pickup schema. */
export function markupToDraftPickupItem(m: Markup): DraftPickupItem {
  const b = markupBounds(m);
  const textVal =
    ("text" in m && typeof m.text === "string" && m.text) ||
    ("contents" in m && typeof m.contents === "string" && m.contents) ||
    ("comments" in m && typeof m.comments === "string" && m.comments) ||
    ("label" in m && typeof m.label === "string" && m.label) ||
    undefined;
  const strokeColor =
    "style" in m && typeof m.style === "object" && m.style !== null && "strokeColor" in m.style && typeof m.style.strokeColor === "string"
      ? m.style.strokeColor
      : undefined;

  const base: DraftPickupItem = {
    id: m.id,
    kind: m.type,
    ...(m.author ? { author: m.author } : {}),
    ...(m.subject ? { subject: m.subject } : {}),
    status: m.status || PICKUP_STATUS_FOR_PICKUP,
    ...(textVal ? { text: textVal } : {}),
    ...(strokeColor ? { color: strokeColor } : {}),
    page: m.page,
    ...(b ? { rect: [b.minX, b.minY, b.maxX, b.maxY] as const } : {}),
  };

  if ("start" in m && "end" in m && isPt(m.start) && isPt(m.end)) {
    return { ...base, start: m.start, end: m.end };
  }
  if (m.type === "pen" && "strokes" in m && Array.isArray(m.strokes)) {
    return { ...base, strokes: m.strokes };
  }
  if ("points" in m && Array.isArray(m.points)) {
    return { ...base, vertices: m.points };
  }
  return base;
}

/** Build a Draft-importable JSON pickup bundle (`REDLINE-MARKUPS` compatible). */
export function buildDraftPickupPackage(
  markups: readonly Markup[],
  docName: string,
  opts: { onlyOpen?: boolean; page?: number } = {},
): DraftPickupPackage {
  const filtered = markups.filter((m) => {
    if (opts.onlyOpen !== false && !isOpenPickupMarkup(m)) return false;
    if (opts.page !== undefined && m.page !== opts.page) return false;
    return true;
  });
  return {
    schema: "amalgative.redline.pickups.v1",
    document: docName,
    exportedAt: new Date().toISOString(),
    count: filtered.length,
    markups: filtered.map(markupToDraftPickupItem),
  };
}

/** Clone open pickup markups onto a new Draft revision with fresh ids for back-checking. */
export function carryOpenPickupsToRevision(
  prevMarkups: readonly Markup[],
  fromVersionLabel: string,
): Markup[] {
  const suffix = `[Back-Check from ${fromVersionLabel}]`;
  return prevMarkups
    .filter(isOpenPickupMarkup)
    .map((m) => {
      const existingComments = m.comments?.trim() ?? "";
      return {
        ...m,
        id: newId(),
        status: m.status?.trim() ? m.status : PICKUP_STATUS_FOR_PICKUP,
        comments: existingComments ? `${existingComments} (${suffix})` : suffix,
      } as Markup;
    });
}

/**
 * Parse a `amalgative.redline.pickups.v1` JSON pickup envelope exported by
 * Redline or updated by Amalgative Draft.
 */
export function parseDraftPickupPackage(raw: string): DraftPickupPackage {
  const parsed = JSON.parse(raw) as Partial<DraftPickupPackage>;
  if (!parsed || typeof parsed !== "object" || parsed.schema !== "amalgative.redline.pickups.v1" || !Array.isArray(parsed.markups)) {
    throw new Error("File is not a valid Amalgative Draft pickups bundle (amalgative.redline.pickups.v1).");
  }
  return {
    schema: "amalgative.redline.pickups.v1",
    document: typeof parsed.document === "string" ? parsed.document : "",
    exportedAt: typeof parsed.exportedAt === "string" ? parsed.exportedAt : "",
    count: parsed.markups.length,
    markups: parsed.markups,
  };
}

function itemCentroid(item: DraftPickupItem): { x: number; y: number } | null {
  if (item.rect && item.rect.length === 4) {
    return { x: (item.rect[0] + item.rect[2]) / 2, y: (item.rect[1] + item.rect[3]) / 2 };
  }
  if (item.start && item.end) {
    return { x: (item.start.x + item.end.x) / 2, y: (item.start.y + item.end.y) / 2 };
  }
  return null;
}

export interface DraftPickupReconcileResult {
  matched: number;
  unmatchedCount: number;
  patches: { id: string; before: Partial<Markup>; after: Partial<Markup> }[];
}

/**
 * Reconcile status updates from an imported `.pickups.json` file back onto live
 * Redline markups (matching by `id` first, then `(page, normalized subject, centroid <= 24pt)`).
 */
export function reconcileDraftPickups(
  existing: readonly Markup[],
  pkg: DraftPickupPackage,
): DraftPickupReconcileResult {
  const byId = new Map(existing.map((m) => [m.id, m]));
  const patches: { id: string; before: Partial<Markup>; after: Partial<Markup> }[] = [];
  const touched = new Set<string>();
  let matched = 0;
  let unmatchedCount = 0;

  for (const item of pkg.markups) {
    let target = item.id ? byId.get(item.id) : undefined;
    if (!target) {
      const wantSub = (item.subject ?? "").trim().toLowerCase();
      const ic = itemCentroid(item);
      let bestDist = Infinity;
      for (const m of existing) {
        if (m.page !== item.page || touched.has(m.id)) continue;
        const mSub = (m.subject ?? "").trim().toLowerCase();
        if (wantSub && mSub && wantSub !== mSub) continue;
        if (!ic) {
          if (wantSub && wantSub === mSub) {
            target = m;
            break;
          }
          continue;
        }
        const b = markupBounds(m);
        if (!b) continue;
        const mx = (b.minX + b.maxX) / 2;
        const my = (b.minY + b.maxY) / 2;
        const d = Math.hypot(mx - ic.x, my - ic.y);
        if (d <= 24 && d < bestDist) {
          bestDist = d;
          target = m;
        }
      }
    }
    if (!target || touched.has(target.id)) {
      unmatchedCount++;
      continue;
    }
    touched.add(target.id);
    matched++;
    const nextStatus = item.status?.trim();
    if (nextStatus && nextStatus !== (target.status ?? "").trim()) {
      const beforeComments = target.comments ?? "";
      const noteTag = `[Draft sync: ${nextStatus}]`;
      const afterComments = beforeComments.includes(noteTag)
        ? beforeComments
        : beforeComments.trim()
          ? `${beforeComments.trim()} ${noteTag}`
          : noteTag;
      patches.push({
        id: target.id,
        before: { status: target.status, comments: target.comments },
        after: { status: nextStatus, comments: afterComments },
      });
    }
  }

  return { matched, unmatchedCount, patches };
}

/**
 * Filter carried-over open pickups against markups already present in a live
 * Plan Room so running Back-Check Pickups twice never creates duplicates.
 */
export function dedupeCarriedPickups(
  carried: readonly Markup[],
  existing: readonly Markup[],
): Markup[] {
  return carried.filter((c) => {
    const cb = markupBounds(c);
    const cSub = (c.subject ?? "").trim().toLowerCase();
    return !existing.some((e) => {
      if (e.page !== c.page || e.type !== c.type) return false;
      const eSub = (e.subject ?? "").trim().toLowerCase();
      if (cSub !== eSub) return false;
      const eb = markupBounds(e);
      if (!cb || !eb) return cSub.length > 0;
      const cx = (cb.minX + cb.maxX) / 2;
      const cy = (cb.minY + cb.maxY) / 2;
      return Math.hypot((eb.minX + eb.maxX) / 2 - cx, (eb.minY + eb.maxY) / 2 - cy) <= 4;
    });
  });
}

export interface DraftHandoffOptions {
  readonly server?: string;
  readonly code?: string;
  readonly fileId?: string;
  readonly docName?: string;
  /** 0-based page index in Redline (converted to 1-based for Draft sheets). */
  readonly page?: number;
  readonly x?: number;
  readonly y?: number;
  readonly markupCount?: number;
  readonly workspace?: "draft" | "bim";
  readonly elementId?: string;
  readonly pinId?: string;
}

/** Build desktop (`amalgative-draft://`) and web (`https://draft.amalgative.com/`) reverse-handoff URLs. */
export function buildDraftHandoffUrls(opts: DraftHandoffOptions): { desktopUrl: string; webUrl: string } {
  const params = new URLSearchParams();
  if (opts.server?.trim()) params.set("server", opts.server.trim());
  if (opts.code?.trim()) params.set("code", opts.code.trim());
  if (opts.fileId?.trim()) params.set("fileId", opts.fileId.trim());
  if (opts.docName?.trim()) params.set("doc", opts.docName.trim());
  if (opts.page !== undefined && opts.page >= 0) params.set("page", String(opts.page + 1));
  if (opts.x !== undefined && Number.isFinite(opts.x)) params.set("x", String(Math.round(opts.x * 100) / 100));
  if (opts.y !== undefined && Number.isFinite(opts.y)) params.set("y", String(Math.round(opts.y * 100) / 100));
  if (opts.markupCount !== undefined && opts.markupCount >= 0) params.set("pickups", String(opts.markupCount));
  if (opts.workspace) params.set("workspace", opts.workspace);
  if (opts.elementId?.trim()) params.set("elementId", opts.elementId.trim());
  if (opts.pinId?.trim()) params.set("pinId", opts.pinId.trim());
  const qs = params.toString();
  return {
    desktopUrl: `amalgative-draft://redline${qs ? `?${qs}` : ""}`,
    webUrl: `https://draft.amalgative.com/?redline=1${qs ? `&${qs}` : ""}`,
  };
}
