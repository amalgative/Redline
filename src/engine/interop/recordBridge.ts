import { markupBounds, type Markup } from "../scene/markup";

export const RECORD_PROMOTION_SCHEMA = "amalgative.record.promotion.v1";
export const RECORD_BLOBREF_SCHEMA = "amalgative.record.blobref.v1";

export type RecordIssueType =
  | "punch"
  | "rfi"
  | "safety_observation"
  | "site_instruction"
  | "risk";

/** Matches Amalgative Record's `record.created` event payload (`records.ts`). */
export interface RecordCreatedPayload {
  readonly record: string;
  readonly type: RecordIssueType;
  readonly job: string;
  readonly raisedBy?: string;
  readonly values: Record<string, unknown>;
}

/** Matches Amalgative Record's `anchor.placed` event payload (`anchors.ts`). */
export interface AnchorPlacedPayload {
  readonly anchor: string;
  readonly sheet: string;
  readonly revision: string;
  readonly x: number;
  readonly y: number;
  readonly region: readonly [number, number, number, number] | null;
  readonly subjectType: RecordIssueType;
  readonly subjectId: string;
}

/** Content-addressed reference to a PDF held on a shared Amalgative Server v0.2.19 instance. */
export interface PlanroomRecordBlobRef {
  readonly schema: typeof RECORD_BLOBREF_SCHEMA;
  readonly server: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly fileName: string;
  readonly planroom: {
    readonly planroomId: string;
    readonly code?: string;
    readonly fileId: string;
    readonly version: number;
  };
  readonly recordWorkspace?: string;
  readonly recordBlobUrl?: string;
  readonly presignCapable: true;
}

export interface RecordPromotionItem {
  readonly source: "markup" | "diff-region";
  readonly markupId?: string;
  readonly page: number;
  readonly recordCreated: RecordCreatedPayload;
  readonly anchorPlaced: AnchorPlacedPayload;
}

export interface RecordPromotionPackage {
  readonly schema: typeof RECORD_PROMOTION_SCHEMA;
  readonly command: "record.create+anchor.place";
  readonly exportedAt: string;
  readonly document: string;
  readonly job: string;
  readonly blobRef?: PlanroomRecordBlobRef;
  readonly count: number;
  readonly items: readonly RecordPromotionItem[];
}

export interface DiffRegionInput {
  readonly page: number;
  readonly sheetLabel?: string;
  readonly kind: "added" | "removed" | "changed";
  readonly rect: readonly [number, number, number, number];
  readonly pixelCount?: number;
}

const normalizeBase = (url: string): string => url.trim().replace(/\/+$/, "");

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function sheetIdForPage(page: number, pageLabels?: readonly (string | null | undefined)[]): string {
  const lbl = pageLabels?.[page]?.trim();
  return lbl || `p-${page + 1}`;
}

function extractMarkupText(m: Markup): string {
  if ("text" in m && typeof m.text === "string" && m.text.trim()) return m.text.trim();
  if ("content" in m && typeof m.content === "string" && m.content.trim()) return m.content.trim();
  if ("contents" in m && typeof m.contents === "string" && m.contents.trim()) return m.contents.trim();
  if (typeof m.comments === "string" && m.comments.trim()) return m.comments.trim();
  if ("label" in m && typeof m.label === "string" && m.label.trim()) return m.label.trim();
  if (m.subject?.trim()) return m.subject.trim();
  return `Redline ${m.type} markup`;
}

/**
 * Build deep-link URLs to open a Record job (`kind=record_job`) matching
 * Server `v0.2.19` `/open/resource` and Record's `buildOpenResourceUrl`.
 */
export function buildRecordJobDeepLink(
  jobId: string,
  opts: { server?: string; workspace?: string; label?: string } = {},
): { appUrl: string; universalUrl: string; webOpenUrl: string } {
  const cleanId = jobId.trim();
  const base = opts.server ? normalizeBase(opts.server) : "";

  const appQs = new URLSearchParams({ kind: "record_job", id: cleanId });
  if (base) appQs.set("server", base);
  if (opts.workspace?.trim()) appQs.set("workspace", opts.workspace.trim());
  if (opts.label?.trim()) appQs.set("label", opts.label.trim());

  const uniQs = new URLSearchParams({ kind: "record_job", id: cleanId });
  if (base) uniQs.set("server", base);
  if (opts.workspace?.trim()) uniQs.set("workspace", opts.workspace.trim());

  const webQs = new URLSearchParams({ kind: "record_job", id: cleanId });
  if (opts.label?.trim()) webQs.set("label", opts.label.trim());

  return {
    appUrl: `amalgative-record://open?${appQs.toString()}`,
    universalUrl: `amalgative://open?${uniQs.toString()}`,
    webOpenUrl: base ? `${base}/open/resource?${webQs.toString()}` : "",
  };
}

/**
 * Expose a Plan Room PDF's SHA-256 and content-addressed Record BlobStore URL
 * so Record can deduplicate uploads when sharing an Amalgative Server v0.2.19 instance.
 */
export function buildPlanroomRecordBlobRef(opts: {
  server: string;
  planroomId: string;
  planroomCode?: string;
  fileId: string;
  version: number;
  fileName: string;
  pdfSha256: string;
  bytes: number;
  recordWorkspace?: string;
}): PlanroomRecordBlobRef {
  const server = normalizeBase(opts.server);
  const sha256 = opts.pdfSha256.trim().toLowerCase();
  const ws = opts.recordWorkspace?.trim();
  const recordBlobUrl =
    server && ws && sha256
      ? `${server}/record/workspaces/${encodeURIComponent(ws)}/blobs/${encodeURIComponent(sha256)}`
      : undefined;
  return {
    schema: RECORD_BLOBREF_SCHEMA,
    server,
    sha256,
    bytes: opts.bytes,
    fileName: opts.fileName,
    planroom: {
      planroomId: opts.planroomId,
      ...(opts.planroomCode?.trim() ? { code: opts.planroomCode.trim() } : {}),
      fileId: opts.fileId,
      version: opts.version,
    },
    ...(ws ? { recordWorkspace: ws } : {}),
    ...(recordBlobUrl ? { recordBlobUrl } : {}),
    presignCapable: true,
  };
}

/**
 * Promote Redline markups into a Record `record.created` + `anchor.placed` payload
 * bundle while keeping markup authorship inside Redline (`spec.md` §11.2).
 */
export function promoteMarkupsToRecordBundle(
  markups: readonly Markup[],
  ctx: {
    documentName: string;
    jobId?: string;
    issueType?: RecordIssueType;
    revision?: string;
    pageLabels?: readonly (string | null | undefined)[];
    blobRef?: PlanroomRecordBlobRef;
    exportedAt?: string;
  },
): RecordPromotionPackage {
  const issueType: RecordIssueType = ctx.issueType ?? "punch";
  const job = ctx.jobId?.trim() || "default";
  const revision = ctx.revision?.trim() || (ctx.blobRef ? `v${ctx.blobRef.planroom.version}` : "current");
  const exportedAt = ctx.exportedAt ?? new Date().toISOString();

  const items: RecordPromotionItem[] = markups.map((m) => {
    const b = markupBounds(m);
    const region: [number, number, number, number] | null = b
      ? [round2(b.minX), round2(b.minY), round2(b.maxX), round2(b.maxY)]
      : null;
    const x = b ? round2((b.minX + b.maxX) / 2) : 0;
    const y = b ? round2((b.minY + b.maxY) / 2) : 0;
    const text = extractMarkupText(m);
    const recordId = `rec-rl-${m.id}`;
    const anchorId = `anc-rl-${m.id}`;
    const values: Record<string, unknown> = {
      ...(issueType === "rfi" ? { question: text } : { description: text }),
      redlineMarkupId: m.id,
      redlineMarkupType: m.type,
      redlineDocument: ctx.documentName,
      redlinePage: m.page + 1,
      ...(m.subject?.trim() ? { trade: m.subject.trim() } : {}),
      ...(m.author?.trim() ? { raisedByName: m.author.trim() } : {}),
      ...(ctx.blobRef?.planroom.code ? { redlinePlanroomCode: ctx.blobRef.planroom.code } : {}),
      ...(ctx.blobRef?.planroom.fileId ? { redlineFileId: ctx.blobRef.planroom.fileId } : {}),
      ...(ctx.blobRef?.sha256 ? { redlinePdfSha256: ctx.blobRef.sha256 } : {}),
    };
    return {
      source: "markup",
      markupId: m.id,
      page: m.page,
      recordCreated: {
        record: recordId,
        type: issueType,
        job,
        ...(m.author?.trim() ? { raisedBy: m.author.trim() } : {}),
        values,
      },
      anchorPlaced: {
        anchor: anchorId,
        sheet: sheetIdForPage(m.page, ctx.pageLabels),
        revision,
        x,
        y,
        region,
        subjectType: issueType,
        subjectId: recordId,
      },
    };
  });

  return {
    schema: RECORD_PROMOTION_SCHEMA,
    command: "record.create+anchor.place",
    exportedAt,
    document: ctx.documentName,
    job,
    ...(ctx.blobRef ? { blobRef: ctx.blobRef } : {}),
    count: items.length,
    items,
  };
}

/**
 * Promote Compare Documents / slip-sheet visual diff regions into a Record
 * `record.created` + `anchor.placed` payload bundle (`spec.md` §11.2, §3.2).
 */
export function promoteDiffRegionsToRecordBundle(
  regions: readonly DiffRegionInput[],
  ctx: {
    documentName: string;
    jobId?: string;
    issueType?: RecordIssueType;
    revision?: string;
    blobRef?: PlanroomRecordBlobRef;
    exportedAt?: string;
  },
): RecordPromotionPackage {
  const issueType: RecordIssueType = ctx.issueType ?? "punch";
  const job = ctx.jobId?.trim() || "default";
  const revision = ctx.revision?.trim() || (ctx.blobRef ? `v${ctx.blobRef.planroom.version}` : "current");
  const exportedAt = ctx.exportedAt ?? new Date().toISOString();

  const items: RecordPromotionItem[] = regions.map((r, idx) => {
    const minX = round2(Math.min(r.rect[0], r.rect[2]));
    const minY = round2(Math.min(r.rect[1], r.rect[3]));
    const maxX = round2(Math.max(r.rect[0], r.rect[2]));
    const maxY = round2(Math.max(r.rect[1], r.rect[3]));
    const x = round2((minX + maxX) / 2);
    const y = round2((minY + maxY) / 2);
    const recordId = `rec-diff-p${r.page + 1}-${idx + 1}`;
    const anchorId = `anc-diff-p${r.page + 1}-${idx + 1}`;
    const desc = `Revision diff (${r.kind}) on ${r.sheetLabel || `page ${r.page + 1}`}${r.pixelCount ? ` · ${r.pixelCount} px` : ""}`;
    const values: Record<string, unknown> = {
      ...(issueType === "rfi" ? { question: desc } : { description: desc }),
      redlineDiffKind: r.kind,
      redlineDocument: ctx.documentName,
      redlinePage: r.page + 1,
      ...(ctx.blobRef?.planroom.code ? { redlinePlanroomCode: ctx.blobRef.planroom.code } : {}),
      ...(ctx.blobRef?.planroom.fileId ? { redlineFileId: ctx.blobRef.planroom.fileId } : {}),
      ...(ctx.blobRef?.sha256 ? { redlinePdfSha256: ctx.blobRef.sha256 } : {}),
    };
    return {
      source: "diff-region",
      page: r.page,
      recordCreated: {
        record: recordId,
        type: issueType,
        job,
        values,
      },
      anchorPlaced: {
        anchor: anchorId,
        sheet: r.sheetLabel?.trim() || `p-${r.page + 1}`,
        revision,
        x,
        y,
        region: [minX, minY, maxX, maxY],
        subjectType: issueType,
        subjectId: recordId,
      },
    };
  });

  return {
    schema: RECORD_PROMOTION_SCHEMA,
    command: "record.create+anchor.place",
    exportedAt,
    document: ctx.documentName,
    job,
    ...(ctx.blobRef ? { blobRef: ctx.blobRef } : {}),
    count: items.length,
    items,
  };
}

/**
 * Upload (or deduplicate) a Plan Room PDF into a Record workspace's content-addressed
 * BlobStore on Amalgative Server v0.2.19 (`PUT /record/workspaces/:ws/blobs/:sha256`).
 */
export async function syncPlanroomBlobToRecord(
  opts: {
    server: string;
    workspace: string;
    sha256: string;
    bytes: Uint8Array;
    fileName?: string;
    contentType?: string;
    bearerToken?: string;
    hostCode?: string;
  },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<
  | { ok: true; alreadyStored: boolean; blobUrl: string; etag: string }
  | { ok: false; status: number; error: string }
> {
  const base = normalizeBase(opts.server);
  const ws = opts.workspace.trim();
  const sha = opts.sha256.trim().toLowerCase();
  if (!base || !ws || !/^[0-9a-f]{64}$/.test(sha)) {
    return { ok: false, status: 0, error: "Valid server URL, Record workspace, and 64-hex SHA-256 are required." };
  }
  const blobUrl = `${base}/record/workspaces/${encodeURIComponent(ws)}/blobs/${encodeURIComponent(sha)}`;
  const headers: Record<string, string> = {
    "content-type": opts.contentType || "application/pdf",
    accept: "application/json",
  };
  if (opts.fileName?.trim()) {
    // HTTP headers must be ISO-8859-1 / ASCII; percent-encode non-ASCII filenames so fetch() never throws.
    headers["x-record-hint"] = encodeURIComponent(opts.fileName.trim());
  }
  if (opts.bearerToken?.trim()) headers.authorization = `Bearer ${opts.bearerToken.trim()}`;
  if (opts.hostCode?.trim()) headers["x-host-code"] = opts.hostCode.trim();

  try {
    const body = new Uint8Array(opts.bytes.byteLength);
    body.set(opts.bytes);
    const res = await fetchImpl(blobUrl, { method: "PUT", headers, body });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const msg =
        res.status === 503
          ? "Record service is disabled on this server (HTTP 503)."
          : typeof json.error === "string"
            ? json.error
            : `HTTP ${res.status}`;
      return { ok: false, status: res.status, error: msg };
    }
    return {
      ok: true,
      alreadyStored: json.alreadyStored === true,
      blobUrl,
      etag: typeof json.etag === "string" ? json.etag : sha,
    };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : "Network error syncing blob to Record" };
  }
}

/**
 * Push a promoted `RecordPromotionPackage` directly to a shared Amalgative Server
 * `v0.2.19` Record workspace (`POST /record/workspaces/:ws/events/sync`).
 *
 * Emits strictly ordered append-only `Event` envelopes (`record.created` followed
 * by `anchor.placed` with `deps: [recordEventId]`) matching Server's `validateRecordEvent`.
 */
export async function pushRecordPromotionToServer(
  opts: {
    server: string;
    workspace: string;
    pkg: RecordPromotionPackage;
    actor: string;
    deviceId?: string;
    bearerToken?: string;
    hostCode?: string;
  },
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ ok: true; accepted: number; pushedEvents: number } | { ok: false; status: number; error: string }> {
  const base = normalizeBase(opts.server);
  const ws = opts.workspace.trim();
  const actor = opts.actor.trim() || "Redline";
  if (!base || !ws) {
    return { ok: false, status: 0, error: "Valid server URL and Record workspace are required." };
  }
  const randSuffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  const device = opts.deviceId?.trim() || `redline-${ws.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 12) || "client"}-${randSuffix}`;
  const wallClock = new Date().toISOString();
  const subject = `job/${opts.pkg.job}`;
  let clock = Math.max(1, Date.now());
  const events: Array<{
    id: string;
    device: string;
    clock: number;
    wallClock: string;
    deps: string[];
    seenAt: Record<string, number>;
    actor: string;
    subject: string;
    workspace: string;
    type: string;
    payload: Record<string, unknown>;
  }> = [];

  for (const item of opts.pkg.items) {
    const recClock = clock++;
    const recEventId = `${device}:${recClock}`;
    events.push({
      id: recEventId,
      device,
      clock: recClock,
      wallClock,
      deps: [],
      seenAt: {},
      actor,
      subject,
      workspace: ws,
      type: "record.created",
      payload: { ...item.recordCreated },
    });

    const ancClock = clock++;
    events.push({
      id: `${device}:${ancClock}`,
      device,
      clock: ancClock,
      wallClock,
      deps: [recEventId],
      seenAt: {},
      actor,
      subject,
      workspace: ws,
      type: "anchor.placed",
      payload: { ...item.anchorPlaced },
    });
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  if (opts.bearerToken?.trim()) headers.authorization = `Bearer ${opts.bearerToken.trim()}`;
  if (opts.hostCode?.trim()) headers["x-host-code"] = opts.hostCode.trim();

  try {
    const res = await fetchImpl(
      `${base}/record/workspaces/${encodeURIComponent(ws)}/events/sync`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ workspace: ws, sinceCursor: null, events }),
      },
    );
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const msg =
        res.status === 503
          ? "Record service is disabled on this server (HTTP 503)."
          : typeof json.error === "string"
            ? json.error
            : `HTTP ${res.status}`;
      return { ok: false, status: res.status, error: msg };
    }
    return {
      ok: true,
      accepted: typeof json.accepted === "number" ? json.accepted : events.length,
      pushedEvents: events.length,
    };
  } catch (err) {
    return { ok: false, status: 0, error: err instanceof Error ? err.message : "Network error pushing events to Record" };
  }
}
