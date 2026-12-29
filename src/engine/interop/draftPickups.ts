import { DEFAULT_STYLE, markupBounds, newId, type CalloutMarkup, type Markup, type NoteMarkup, type RectangleMarkup } from "../scene/markup";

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

function resolveSheetPageIndex(
  sheetNumber: string,
  pageLabels?: readonly (string | null | undefined)[],
): number {
  if (!pageLabels?.length) return 0;
  const target = sheetNumber.trim().toUpperCase().replace(/\s+/g, "");
  const targetCompact = target.replace(/-/g, "");
  if (!target) return 0;
  for (let i = 0; i < pageLabels.length; i++) {
    const raw = (pageLabels[i] ?? "").trim();
    if (!raw) continue;
    const normFull = raw.toUpperCase().replace(/\s+/g, "");
    if (normFull === target || normFull.replace(/-/g, "") === targetCompact) return i;
    const lead = raw.split(/\s+|—|–|-\s/)[0]?.trim().toUpperCase() ?? "";
    if (lead && (lead === target || lead.replace(/-/g, "") === targetCompact)) return i;
  }
  return 0;
}

/**
 * Parse a `amalgative.redline.pickups.v1` JSON pickup envelope exported by
 * Redline or updated by Amalgative Draft, or a Draft Wave 7
 * `amalgative-redline-status` v1 Sheet Composer resolution report.
 */
export function parseDraftPickupPackage(
  raw: string,
  opts?: { pageLabels?: readonly (string | null | undefined)[] },
): DraftPickupPackage {
  const parsed = JSON.parse(raw) as Partial<DraftPickupPackage> & {
    format?: unknown;
    version?: unknown;
    sheetNumber?: unknown;
    items?: unknown;
  };
  if (parsed && typeof parsed === "object" && parsed.format === "amalgative-redline-status" && parsed.version === 1 && Array.isArray(parsed.items)) {
    const sheetNumber = typeof parsed.sheetNumber === "string" ? parsed.sheetNumber.trim() : "";
    const page = sheetNumber ? resolveSheetPageIndex(sheetNumber, opts?.pageLabels) : 0;
    const mmToPt = 72 / 25.4;
    const markups: DraftPickupItem[] = parsed.items
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === "object"))
      .map((it) => {
        const entityId = typeof it.entityId === "string" && it.entityId.trim() ? it.entityId.trim() : undefined;
        const kind = typeof it.type === "string" && it.type.trim() ? it.type.trim() : "note";
        const subject = typeof it.label === "string" ? it.label.trim() : "";
        const status = it.resolved === true ? PICKUP_STATUS_BACK_CHECKED : PICKUP_STATUS_FOR_PICKUP;
        const center = isPt(it.center) ? it.center : null;
        return {
          ...(entityId ? { id: entityId } : {}),
          kind,
          subject,
          status,
          page,
          ...(center ? { rect: [center.x * mmToPt, center.y * mmToPt, center.x * mmToPt, center.y * mmToPt] as const } : {}),
        };
      });
    return {
      schema: "amalgative.redline.pickups.v1",
      document: sheetNumber,
      exportedAt: "",
      count: markups.length,
      markups,
    };
  }
  if (!parsed || typeof parsed !== "object" || parsed.schema !== "amalgative.redline.pickups.v1" || !Array.isArray(parsed.markups)) {
    throw new Error("File is not a valid Amalgative Draft pickups bundle (amalgative.redline.pickups.v1 or amalgative-redline-status v1).");
  }
  return {
    schema: "amalgative.redline.pickups.v1",
    document: typeof parsed.document === "string" ? parsed.document : "",
    exportedAt: typeof parsed.exportedAt === "string" ? parsed.exportedAt : "",
    count: parsed.markups.length,
    markups: parsed.markups,
  };
}

function isRecordPickupItem(item: DraftPickupItem): boolean {
  return Boolean(item.id?.startsWith("rec-anchor-") || item.author === "Amalgative Record");
}

function normalizePickupRect(item: DraftPickupItem): [number, number, number, number] | null {
  if (!item.rect || item.rect.length !== 4) return null;
  const [a, b, c, d] = item.rect;
  if (![a, b, c, d].every((n) => Number.isFinite(n))) return null;
  // Record emits [x - 12, y - 12, 24, 24] (x, y, width, height) while Redline emits [minX, minY, maxX, maxY].
  if (isRecordPickupItem(item) || (c > 0 && d > 0 && (c <= a || d <= b))) {
    return [a, b, a + c, b + d];
  }
  return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
}

function normalizePickupPage(item: DraftPickupItem, maxPage?: number): number {
  const raw = Number.isFinite(item.page) ? Math.trunc(item.page) : 0;
  // Record's exportAnchorsToPickups emits 1-based sheet page numbers.
  const zeroBased = isRecordPickupItem(item) && raw >= 1 ? raw - 1 : Math.max(0, raw);
  if (maxPage !== undefined && maxPage >= 0) return Math.min(zeroBased, maxPage);
  return zeroBased;
}

function itemCentroid(item: DraftPickupItem): { x: number; y: number } | null {
  const r = normalizePickupRect(item);
  if (r) return { x: (r[0] + r[2]) / 2, y: (r[1] + r[3]) / 2 };
  if (item.start && item.end) {
    return { x: (item.start.x + item.end.x) / 2, y: (item.start.y + item.end.y) / 2 };
  }
  return null;
}

/**
 * Convert an incoming `.pickups.json` item (e.g. from Amalgative Record's
 * `exportAnchorsToPickups`) into a live Redline markup while preserving `item.id`
 * so subsequent imports reconcile in place without duplicating markups.
 */
export function pickupItemToMarkup(item: DraftPickupItem, opts?: { maxPage?: number }): Markup {
  const id = item.id?.trim() || newId();
  const page = normalizePickupPage(item, opts?.maxPage);
  const r = normalizePickupRect(item) ?? [72, 72, 168, 120];
  const minX = r[0];
  const minY = r[1];
  const maxX = r[2];
  const maxY = r[3];
  const width = Math.max(24, maxX - minX);
  const height = Math.max(24, maxY - minY);
  const strokeColor = item.color?.trim() || "#e11d48";
  const now = Date.now();
  const subject = item.subject?.trim() || (isRecordPickupItem(item) ? "Record Anchor" : "Pickup");
  const status = item.status?.trim() || PICKUP_STATUS_FOR_PICKUP;
  const text = item.text?.trim() || subject;
  const base = {
    ...DEFAULT_STYLE,
    strokeColor,
    id,
    page,
    author: item.author?.trim() || "Amalgative Record",
    subject,
    status,
    ...(text ? { comments: text } : {}),
    createdAt: now,
    modifiedAt: now,
    layerId: null,
  };
  if (item.kind === "note") {
    return { ...base, type: "note", x: minX, y: minY, width, height, content: text, expanded: true } satisfies NoteMarkup;
  }
  if (item.kind === "rectangle" || item.kind === "cloud") {
    return { ...base, type: "rectangle", x: minX, y: minY, width, height } satisfies RectangleMarkup;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const boxX = maxX + 18;
  const boxY = Math.max(0, minY - 12);
  return {
    ...base,
    type: "callout",
    x: boxX,
    y: boxY,
    width: Math.max(120, width),
    height: Math.max(36, height),
    content: text,
    fontFamily: "Helvetica",
    fontSize: 10,
    textColor: strokeColor,
    bold: false,
    italic: false,
    underline: false,
    align: "left",
    lineHeight: 1.25,
    leaders: [[{ x: boxX, y: boxY + 18 }, { x: cx, y: cy }]],
  } satisfies CalloutMarkup;
}

export interface DraftPickupPreviewRow {
  readonly key: string;
  readonly matchBy: "id" | "spatial" | "unmatched";
  readonly markupId: string | null;
  readonly page: number;
  readonly subject: string;
  readonly currentStatus: string;
  readonly incomingStatus: string;
  readonly changed: boolean;
  readonly before: Partial<Markup> | null;
  readonly after: Partial<Markup> | null;
  readonly createMarkup?: Markup | null;
}

export interface DraftPickupPreview {
  readonly document: string;
  readonly exportedAt: string;
  readonly matched: number;
  readonly changedCount: number;
  readonly unchangedCount: number;
  readonly unmatchedCount: number;
  readonly createCount: number;
  readonly rows: readonly DraftPickupPreviewRow[];
  readonly patches: readonly { id: string; before: Partial<Markup>; after: Partial<Markup> }[];
}

/**
 * Preview per-markup status reconciliation from a Draft or Record `.pickups.json`
 * bundle before applying undoable commands onto live Redline markups.
 */
export function previewDraftPickupReconcile(
  existing: readonly Markup[],
  pkg: DraftPickupPackage,
  opts?: { maxPage?: number },
): DraftPickupPreview {
  const byId = new Map(existing.map((m) => [m.id, m]));
  type SpatialEntry = { m: Markup; sub: string; com: string; cx: number | null; cy: number | null };
  let spatialIndex: {
    byPage: Map<number, SpatialEntry[]>;
    byPageSub: Map<number, Map<string, Markup[]>>;
  } | null = null;
  const ensureSpatialIndex = () => {
    if (spatialIndex) return spatialIndex;
    const byPage = new Map<number, SpatialEntry[]>();
    const byPageSub = new Map<number, Map<string, Markup[]>>();
    for (const m of existing) {
      const sub = (m.subject ?? "").trim().toLowerCase();
      const com = (m.comments ?? "").trim().toLowerCase();
      const b = markupBounds(m);
      const cx = b ? (b.minX + b.maxX) / 2 : null;
      const cy = b ? (b.minY + b.maxY) / 2 : null;
      let list = byPage.get(m.page);
      if (!list) {
        list = [];
        byPage.set(m.page, list);
      }
      list.push({ m, sub, com, cx, cy });
      if (sub || com) {
        let subMap = byPageSub.get(m.page);
        if (!subMap) {
          subMap = new Map<string, Markup[]>();
          byPageSub.set(m.page, subMap);
        }
        if (sub) {
          let arr = subMap.get(sub);
          if (!arr) {
            arr = [];
            subMap.set(sub, arr);
          }
          arr.push(m);
        }
        if (com && com !== sub) {
          let arr = subMap.get(com);
          if (!arr) {
            arr = [];
            subMap.set(com, arr);
          }
          arr.push(m);
        }
      }
    }
    spatialIndex = { byPage, byPageSub };
    return spatialIndex;
  };
  const rows: DraftPickupPreviewRow[] = [];
  const touched = new Set<string>();
  let matched = 0;
  let changedCount = 0;
  let unchangedCount = 0;
  let unmatchedCount = 0;
  let createCount = 0;

  pkg.markups.forEach((item, index) => {
    const itemPage = normalizePickupPage(item, opts?.maxPage);
    let matchBy: "id" | "spatial" | "unmatched" = "unmatched";
    let target = item.id ? byId.get(item.id) : undefined;
    if (target) {
      matchBy = "id";
    } else {
      const idx = ensureSpatialIndex();
      const pageEntries = idx.byPage.get(itemPage);
      const wantSub = (item.subject ?? "").trim().toLowerCase();
      const ic = itemCentroid(item);
      let bestDist = Infinity;
      if (pageEntries) {
        for (const e of pageEntries) {
          if (touched.has(e.m.id)) continue;
          if (wantSub && e.sub && wantSub !== e.sub) continue;
          if (!ic) {
            if (wantSub && wantSub === e.sub) {
              target = e.m;
              break;
            }
            continue;
          }
          if (e.cx === null || e.cy === null) continue;
          const d = Math.hypot(e.cx - ic.x, e.cy - ic.y);
          if (d <= 24 && d < bestDist) {
            bestDist = d;
            target = e.m;
          }
        }
      }
      if (target) {
        matchBy = "spatial";
      } else if (wantSub) {
        const candidates = idx.byPageSub.get(itemPage)?.get(wantSub);
        if (candidates) {
          target = candidates.find((m) => !touched.has(m.id));
          if (target) matchBy = "spatial";
        }
      }
    }

    const subj = (item.subject ?? target?.subject ?? "").trim() || item.kind || "Pickup";
    const incomingStatus = (item.status ?? "").trim();

    if (!target || touched.has(target.id)) {
      unmatchedCount++;
      const canCreate = Boolean(item.id?.trim() || item.rect || (item.start && item.end) || item.vertices?.length);
      const createMarkup = canCreate && !touched.has(item.id?.trim() ?? "") && !(item.id && byId.has(item.id))
        ? pickupItemToMarkup(item, opts)
        : null;
      if (createMarkup) createCount++;
      rows.push({
        key: `pickup-${index}-${item.id ?? "u"}`,
        matchBy: "unmatched",
        markupId: null,
        page: itemPage,
        subject: subj,
        currentStatus: "",
        incomingStatus,
        changed: false,
        before: null,
        after: null,
        createMarkup,
      });
      return;
    }

    touched.add(target.id);
    matched++;
    const currentStatus = (target.status ?? "").trim();
    const incomingText = item.text?.trim();
    const recordTextChanged = Boolean(
      isRecordPickupItem(item) &&
      incomingText &&
      ("content" in target ? target.content !== incomingText : (target.comments ?? "") !== incomingText),
    );
    const statusChanged = Boolean(incomingStatus && incomingStatus !== currentStatus);
    const changed = statusChanged || recordTextChanged;
    let before: Partial<Markup> | null = null;
    let after: Partial<Markup> | null = null;

    if (changed) {
      changedCount++;
      const beforeComments = target.comments ?? "";
      let afterComments = beforeComments;
      if (statusChanged) {
        const noteTag = `[${isRecordPickupItem(item) ? "Record" : "Draft"} sync: ${incomingStatus}]`;
        afterComments = beforeComments.includes(noteTag)
          ? beforeComments
          : beforeComments.trim()
            ? `${beforeComments.trim()} ${noteTag}`
            : noteTag;
      }
      if (recordTextChanged && incomingText) {
        if ("content" in target) {
          before = { status: target.status, comments: target.comments, content: target.content } as Partial<Markup>;
          after = {
            status: statusChanged ? incomingStatus : target.status,
            comments: statusChanged ? afterComments : incomingText,
            content: incomingText,
          } as Partial<Markup>;
        } else {
          before = { status: target.status, comments: target.comments };
          after = { status: statusChanged ? incomingStatus : target.status, comments: incomingText };
        }
      } else {
        before = { status: target.status, comments: target.comments };
        after = { status: incomingStatus, comments: afterComments };
      }
    } else {
      unchangedCount++;
    }

    rows.push({
      key: `pickup-${index}-${target.id}`,
      matchBy,
      markupId: target.id,
      page: target.page,
      subject: (target.subject ?? "").trim() || subj,
      currentStatus,
      incomingStatus: incomingStatus || currentStatus,
      changed,
      before,
      after,
      createMarkup: null,
    });
  });

  const patches = rows
    .filter((r): r is DraftPickupPreviewRow & { markupId: string; before: Partial<Markup>; after: Partial<Markup> } =>
      Boolean(r.changed && r.markupId && r.before && r.after),
    )
    .map((r) => ({ id: r.markupId, before: r.before, after: r.after }));

  return {
    document: pkg.document,
    exportedAt: pkg.exportedAt,
    matched,
    changedCount,
    unchangedCount,
    unmatchedCount,
    createCount,
    rows,
    patches,
  };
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

export const DRAFT_PICKUP_CHAT_PREFIX = "[PICKUPS:v1]";

/** Serialize a Draft pickup bundle for structured Plan Room chat exchange (`[PICKUPS:v1] {...}`). */
export function formatDraftPickupsChatRecord(pkg: DraftPickupPackage): string {
  return `${DRAFT_PICKUP_CHAT_PREFIX} ${JSON.stringify(pkg)}`;
}

/** Parse structured Draft pickup packages from Plan Room chat history. */
export function parseDraftPickupsFromChatMessages(
  messages: readonly { body: string }[],
): DraftPickupPackage[] {
  const out: DraftPickupPackage[] = [];
  for (const m of messages) {
    const body = m.body?.trim() ?? "";
    if (!body.startsWith(DRAFT_PICKUP_CHAT_PREFIX)) continue;
    try {
      const parsed = parseDraftPickupPackage(body.slice(DRAFT_PICKUP_CHAT_PREFIX.length).trim());
      if (parsed) out.push(parsed);
    } catch {
      /* ignore malformed pickup chat message */
    }
  }
  return out;
}
