import type { SequenceScheduleModel, SequenceTask } from "../engine/export/sequenceConvert";

export interface SequenceSheetColumn {
  readonly id: string;
  readonly name: string;
  readonly index: number;
  readonly system?: string;
}

export interface SequenceSheetRow {
  readonly id: string;
  readonly index: number;
  readonly parentId?: string | null;
}

export interface SequenceSnapshotCellMeta {
  readonly value: string;
  readonly rawValue?: string | number | boolean | null;
  readonly formula?: string;
}

export interface SequenceSheetSnapshot {
  readonly roomId: string;
  readonly sheetId: string;
  readonly title?: string;
  readonly columns: readonly SequenceSheetColumn[];
  readonly rows: readonly SequenceSheetRow[];
  readonly grid: readonly (readonly string[])[];
  /** Optional typed cell metadata (`rawValue` & `formula`) keyed by `${rowId}::${columnId}`. */
  readonly cellMeta?: Readonly<Record<string, SequenceSnapshotCellMeta>>;
  /** Optional sheet-level named summary variables (e.g. Retainage %, OH&P %). */
  readonly summary?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface SequenceUpsertColumnSpec {
  readonly id?: string;
  readonly name: string;
  readonly type?: "text" | "number" | "currency" | "percent" | "date" | "checkbox" | "url";
  readonly locked?: boolean;
}

export interface SequenceUpsertGridOptions {
  readonly sheetId: string;
  readonly keyColumn: string;
  readonly columns: readonly SequenceUpsertColumnSpec[];
  readonly rows: readonly Record<string, string | number | boolean | null>[];
  readonly summary?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface SequenceUpsertGridResult {
  readonly upserted: number;
  readonly created: number;
  readonly updated: number;
  readonly mode: "upsertGrid" | "fallback";
}

export interface SequenceCellWrite {
  readonly rowId: string;
  readonly columnId: string;
  readonly value: string | number | boolean | null;
}

export type SequenceSpaceStatus = "not-started" | "in-progress" | "delayed" | "complete";

export const SPACE_STATUS_COLORS: Record<SequenceSpaceStatus, string> = {
  "not-started": "#64748b",
  "in-progress": "#2563eb",
  delayed: "#dc2626",
  complete: "#10b981",
};

export interface SequenceSpaceMatch {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly rowId: string;
  readonly taskName: string;
  readonly percentComplete: number;
  readonly status: SequenceSpaceStatus;
}

export class SequenceClientError extends Error {
  readonly status: number;
  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

function normalizeServer(serverUrl: string): string {
  return (serverUrl.trim() || "http://localhost:8080")
    .replace(/^ws:\/\//i, "http://")
    .replace(/^wss:\/\//i, "https://")
    .replace(/\/+$/, "");
}

async function callMcpTool<T>(
  serverUrl: string,
  token: string,
  toolName: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const base = normalizeServer(serverUrl);
  const res = await fetchImpl(`${base}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token.trim() ? { Authorization: `Bearer ${token.trim()}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: `${toolName}-${Date.now()}`,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
  });
  if (!res.ok) {
    let msg = `Sequence MCP failed (${res.status})`;
    try {
      const err = (await res.json()) as { error?: { message?: string } | string };
      if (typeof err.error === "string") msg = err.error;
      else if (err.error?.message) msg = err.error.message;
    } catch {
      /* ignore non-JSON body */
    }
    throw new SequenceClientError(msg, res.status);
  }
  const rpc = (await res.json()) as {
    error?: { code?: number; message?: string };
    result?: {
      structuredContent?: T;
      content?: { type?: string; text?: string }[];
      isError?: boolean;
    };
  };
  if (rpc.error?.message) {
    const isMissingTool = rpc.error.code === -32601 || /unknown tool|method not found|not registered/i.test(rpc.error.message);
    const msg = isMissingTool
      ? `${rpc.error.message} — ${toolName} requires a Sequence desktop MCP session (remote Server /mcp exposes sheet.* tools only).`
      : rpc.error.message;
    throw new SequenceClientError(msg, rpc.error.code ?? 0);
  }
  if (rpc.result?.isError) {
    const firstText = rpc.result.content?.find((c) => typeof c.text === "string")?.text;
    throw new SequenceClientError(firstText || `MCP tool ${toolName} returned an error`);
  }
  if (rpc.result?.structuredContent !== undefined) return rpc.result.structuredContent;
  const textPart = rpc.result?.content?.find((c) => typeof c.text === "string")?.text;
  if (textPart) {
    try {
      return JSON.parse(textPart) as T;
    } catch {
      return { text: textPart } as unknown as T;
    }
  }
  return (rpc.result ?? {}) as unknown as T;
}

interface RawSnapshot {
  readonly roomId?: string;
  readonly sheetId?: string;
  readonly title?: string;
  readonly name?: string;
  readonly columns?: readonly { id?: string; columnId?: string; name?: string; title?: string; system?: string }[];
  readonly rows?: readonly { id?: string; rowId?: string; parentId?: string | null; cells?: Record<string, unknown> }[];
  readonly cells?: readonly {
    rowId?: string;
    columnId?: string;
    value?: unknown;
    rawValue?: unknown;
    display?: unknown;
    formula?: unknown;
  }[];
  readonly summary?: Record<string, unknown>;
}

function toScalar(v: unknown): string | number | boolean | null | undefined {
  if (v === null) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  return undefined;
}

/** Normalize a raw `sheet.readSnapshot` payload into columns, rows, and display grid. */
export function normalizeSequenceSnapshot(
  raw: RawSnapshot,
  roomId: string,
  sheetId: string,
): SequenceSheetSnapshot {
  const colsRaw = Array.isArray(raw.columns) ? raw.columns : [];
  const columns: SequenceSheetColumn[] = colsRaw.map((c, index) => ({
    id: String(c.id ?? c.columnId ?? `col-${index + 1}`),
    name: String(c.name ?? c.title ?? `Col ${index + 1}`),
    index,
    ...(typeof c.system === "string" ? { system: c.system } : {}),
  }));
  const rowsRaw = Array.isArray(raw.rows) ? raw.rows : [];
  const rows: SequenceSheetRow[] = rowsRaw.map((r, index) => ({
    id: String(r.id ?? r.rowId ?? `row-${index + 1}`),
    index,
    ...(r.parentId !== undefined ? { parentId: r.parentId } : {}),
  }));

  const cellMap = new Map<string, string>();
  const cellMeta: Record<string, SequenceSnapshotCellMeta> = {};
  if (Array.isArray(raw.cells)) {
    for (const c of raw.cells) {
      if (!c.rowId || !c.columnId) continue;
      const key = `${c.rowId}::${c.columnId}`;
      const display = String(c.display ?? c.value ?? "");
      cellMap.set(key, display);
      const rawVal = toScalar(c.rawValue !== undefined ? c.rawValue : c.value);
      const formula = typeof c.formula === "string" ? c.formula : undefined;
      if (rawVal !== undefined || formula) {
        cellMeta[key] = {
          value: display,
          ...(rawVal !== undefined ? { rawValue: rawVal } : {}),
          ...(formula ? { formula } : {}),
        };
      }
    }
  }
  rowsRaw.forEach((r, rIdx) => {
    const rId = rows[rIdx]!.id;
    if (r.cells && typeof r.cells === "object") {
      for (const [cId, val] of Object.entries(r.cells)) {
        const key = `${rId}::${cId}`;
        if (val && typeof val === "object" && !Array.isArray(val)) {
          const obj = val as { display?: unknown; value?: unknown; rawValue?: unknown; formula?: unknown };
          const display = String(obj.display ?? obj.value ?? "");
          cellMap.set(key, display);
          const rawVal = toScalar(obj.rawValue !== undefined ? obj.rawValue : obj.value);
          const formula = typeof obj.formula === "string" ? obj.formula : undefined;
          cellMeta[key] = {
            value: display,
            ...(rawVal !== undefined ? { rawValue: rawVal } : {}),
            ...(formula ? { formula } : {}),
          };
        } else {
          const display = val === null || val === undefined ? "" : String(val);
          cellMap.set(key, display);
          const rawVal = toScalar(val);
          if (rawVal !== undefined) {
            cellMeta[key] = { value: display, rawValue: rawVal };
          }
        }
      }
    }
  });

  const summary: Record<string, string | number | boolean | null> = {};
  if (raw.summary && typeof raw.summary === "object") {
    for (const [k, v] of Object.entries(raw.summary)) {
      const scalar = toScalar(v);
      if (scalar !== undefined) summary[k] = scalar;
    }
  }

  const grid: string[][] = [];
  if (columns.length > 0) grid.push(columns.map((c) => c.name));
  for (const r of rows) {
    grid.push(columns.map((c) => cellMap.get(`${r.id}::${c.id}`) ?? ""));
  }
  return {
    roomId: raw.roomId ?? roomId,
    sheetId: raw.sheetId ?? sheetId,
    ...(raw.title || raw.name ? { title: String(raw.title ?? raw.name) } : {}),
    columns,
    rows,
    grid,
    ...(Object.keys(cellMeta).length > 0 ? { cellMeta } : {}),
    ...(Object.keys(summary).length > 0 ? { summary } : {}),
  };
}

/** Read a live Sequence sheet snapshot via `POST /mcp` (`sheet.readSnapshot`). */
export async function readSequenceSheet(
  serverUrl: string,
  token: string,
  params: { roomId: string; sheetId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SequenceSheetSnapshot> {
  const raw = await callMcpTool<RawSnapshot>(
    serverUrl,
    token,
    "sheet.readSnapshot",
    { roomId: params.roomId.trim(), sheetId: params.sheetId.trim() },
    fetchImpl,
  );
  return normalizeSequenceSnapshot(raw, params.roomId.trim(), params.sheetId.trim());
}

/** Write cells into a live Sequence sheet via `sheet.writeCell`. */
export async function writeSequenceCells(
  serverUrl: string,
  token: string,
  params: { roomId: string; sheetId: string; writes: readonly SequenceCellWrite[] },
  fetchImpl: typeof fetch = fetch,
): Promise<{ written: number }> {
  let written = 0;
  for (const w of params.writes) {
    await callMcpTool(
      serverUrl,
      token,
      "sheet.writeCell",
      {
        roomId: params.roomId.trim(),
        sheetId: params.sheetId.trim(),
        rowId: w.rowId,
        columnId: w.columnId,
        value: w.value,
      },
      fetchImpl,
    );
    written++;
  }
  return { written };
}

/** Append a new task/punch row into a live Sequence sheet/board via `sheet.addRow`. */
export async function appendSequenceTaskRow(
  serverUrl: string,
  token: string,
  params: { roomId: string; sheetId: string; cells: Record<string, string | number | boolean | null> },
  fetchImpl: typeof fetch = fetch,
): Promise<{ rowId?: string }> {
  return await callMcpTool<{ rowId?: string }>(
    serverUrl,
    token,
    "sheet.addRow",
    {
      roomId: params.roomId.trim(),
      sheetId: params.sheetId.trim(),
      cells: params.cells,
    },
    fetchImpl,
  );
}

/**
 * Atomically upsert a batch of keyed rows into a live Sequence sheet via
 * `sheet.upsertGrid`. When connected to an older Sequence server that does not
 * expose `sheet.upsertGrid`, automatically falls back to `sheet.readSnapshot` +
 * `sheet.writeCell` / `sheet.addRow` matching by `keyColumn`.
 */
export async function upsertSequenceGrid(
  serverUrl: string,
  token: string,
  roomId: string,
  opts: SequenceUpsertGridOptions,
  fetchImpl: typeof fetch = fetch,
): Promise<SequenceUpsertGridResult> {
  const cleanRoom = roomId.trim();
  const cleanSheet = opts.sheetId.trim();
  try {
    const res = await callMcpTool<{ upserted?: number; created?: number; updated?: number }>(
      serverUrl,
      token,
      "sheet.upsertGrid",
      {
        roomId: cleanRoom,
        sheetId: cleanSheet,
        keyColumn: opts.keyColumn,
        columns: opts.columns,
        rows: opts.rows,
        ...(opts.summary ? { summary: opts.summary } : {}),
      },
      fetchImpl,
    );
    const created = typeof res.created === "number" ? res.created : 0;
    const updated = typeof res.updated === "number" ? res.updated : 0;
    const upserted =
      typeof res.upserted === "number" ? res.upserted : created + updated || opts.rows.length;
    return { upserted, created, updated, mode: "upsertGrid" };
  } catch (err) {
    const isMissingTool =
      err instanceof SequenceClientError &&
      (err.status === -32601 ||
        err.status === 404 ||
        /unknown tool|method not found|not registered|not found|unsupported/i.test(err.message));
    if (!isMissingTool) throw err;

    // Fallback path: read current snapshot, update matched rows by keyColumn, append new rows.
    const snap = await readSequenceSheet(serverUrl, token, { roomId: cleanRoom, sheetId: cleanSheet }, fetchImpl);
    const hasHeader = snap.columns.length > 0 && snap.grid.length > snap.rows.length;
    const dataOffset = hasHeader ? 1 : 0;

    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
    const keyTarget = norm(opts.keyColumn);
    const colByKey = new Map<string, string>();
    for (const c of snap.columns) {
      colByKey.set(norm(c.id), c.id);
      colByKey.set(norm(c.name), c.id);
    }
    const keyColIdx = snap.columns.findIndex(
      (c) => norm(c.id) === keyTarget || norm(c.name) === keyTarget,
    );

    const existingRowByKey = new Map<string, string>();
    if (keyColIdx >= 0) {
      snap.rows.forEach((r, idx) => {
        const val = (snap.grid[dataOffset + idx]?.[keyColIdx] ?? "").trim();
        if (val) existingRowByKey.set(val, r.id);
      });
    }

    const writes: SequenceCellWrite[] = [];
    let created = 0;
    let updated = 0;

    for (const row of opts.rows) {
      const keyVal = row[opts.keyColumn];
      const keyStr = keyVal === null || keyVal === undefined ? "" : String(keyVal).trim();
      const matchedRowId = keyStr ? existingRowByKey.get(keyStr) : undefined;
      if (matchedRowId) {
        for (const [k, v] of Object.entries(row)) {
          const colId = colByKey.get(norm(k));
          if (colId) writes.push({ rowId: matchedRowId, columnId: colId, value: v });
        }
        updated++;
      } else {
        const mappedCells: Record<string, string | number | boolean | null> = {};
        for (const [k, v] of Object.entries(row)) {
          const colId = colByKey.get(norm(k)) ?? k;
          mappedCells[colId] = v;
        }
        await appendSequenceTaskRow(
          serverUrl,
          token,
          { roomId: cleanRoom, sheetId: cleanSheet, cells: mappedCells },
          fetchImpl,
        );
        created++;
      }
    }

    if (writes.length > 0) {
      await writeSequenceCells(
        serverUrl,
        token,
        { roomId: cleanRoom, sheetId: cleanSheet, writes },
        fetchImpl,
      );
    }

    return { upserted: created + updated, created, updated, mode: "fallback" };
  }
}

/** Attach a PNG/snapshot asset to a Sequence sheet row or mood board via `media.attach`. */
export async function attachSequenceMedia(
  serverUrl: string,
  token: string,
  params: { rowId?: string; src: string; page?: number; name?: string; caption?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok?: boolean; id?: string }> {
  return await callMcpTool<{ ok?: boolean; id?: string }>(
    serverUrl,
    token,
    "media.attach",
    {
      ...(params.rowId?.trim() ? { rowId: params.rowId.trim() } : {}),
      src: params.src,
      ...(params.page !== undefined ? { page: params.page } : {}),
      ...(params.name?.trim() ? { name: params.name.trim() } : {}),
      ...(params.caption?.trim() ? { caption: params.caption.trim() } : {}),
    },
    fetchImpl,
  );
}

/** Import serialized Redline pickups JSON into Sequence as a new Kanban sheet or Mood Board (`interop.importRedlineMarkups`). */
export async function importRedlineMarkupsToSequence(
  serverUrl: string,
  token: string,
  params: {
    payload: string;
    sourceDoc?: string;
    target?: "newKanbanSheet" | "active" | "moodboard";
    sheetName?: string;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok?: boolean; imported?: number; sheetId?: string; created?: number }> {
  return await callMcpTool<{ ok?: boolean; imported?: number; sheetId?: string; created?: number }>(
    serverUrl,
    token,
    "interop.importRedlineMarkups",
    {
      payload: params.payload,
      ...(params.sourceDoc?.trim() ? { sourceDoc: params.sourceDoc.trim() } : {}),
      ...(params.target ? { target: params.target } : {}),
      ...(params.sheetName?.trim() ? { sheetName: params.sheetName.trim() } : {}),
    },
    fetchImpl,
  );
}

function findColIndex(cols: readonly SequenceSheetColumn[], systems: string[], patterns: RegExp[]): number {
  const bySys = cols.findIndex((c) => c.system && systems.includes(c.system));
  if (bySys >= 0) return bySys;
  return cols.findIndex((c) => patterns.some((p) => p.test(c.name)));
}

function parsePercent(raw: string): number {
  const cleaned = raw.replace(/%/g, "").trim();
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function parseDateMsSimple(raw: string): number | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const ms = Date.parse(s.includes(" ") && !s.includes("T") ? s.replace(" ", "T") : s);
  return Number.isFinite(ms) ? ms : undefined;
}

/** Convert a live {@link SequenceSheetSnapshot} into a PDF-renderable {@link SequenceScheduleModel}. */
export function sequenceSnapshotToScheduleModel(snapshot: SequenceSheetSnapshot): SequenceScheduleModel {
  const hasHeader = snapshot.columns.length > 0 && snapshot.grid.length > snapshot.rows.length;
  const dataOffset = hasHeader ? 1 : 0;
  const nameIdx = Math.max(0, findColIndex(snapshot.columns, ["taskName", "name", "primary"], [/task/i, /name/i, /title/i]));
  const startIdx = findColIndex(snapshot.columns, ["start", "actualStart"], [/^start$/i]);
  const finishIdx = findColIndex(snapshot.columns, ["finish", "actualFinish"], [/^finish$/i, /^end$/i]);
  const durIdx = findColIndex(snapshot.columns, ["duration"], [/duration/i, /^dur$/i]);
  const pctIdx = findColIndex(snapshot.columns, ["percentCompleteDuration", "percentCompletePhysical"], [/%/i, /percent/i]);
  const critIdx = findColIndex(snapshot.columns, ["critical"], [/critical/i]);

  const parentSet = new Set(snapshot.rows.map((r) => r.parentId).filter((id): id is string => Boolean(id)));
  const parentMap = new Map(snapshot.rows.map((r) => [r.id, r.parentId ?? null]));
  const depthOf = (id: string) => {
    let d = 0;
    let cur = parentMap.get(id) ?? null;
    while (cur && d < 8) {
      d++;
      cur = parentMap.get(cur) ?? null;
    }
    return d;
  };

  const tasks: SequenceTask[] = snapshot.rows.map((row, idx) => {
    const cells = snapshot.grid[dataOffset + idx] ?? [];
    const name = cells[nameIdx]?.trim() || `Row ${idx + 1}`;
    const startMs = startIdx >= 0 ? parseDateMsSimple(cells[startIdx] ?? "") : undefined;
    const finishMs = finishIdx >= 0 ? parseDateMsSimple(cells[finishIdx] ?? "") : undefined;
    const durationText = durIdx >= 0 ? cells[durIdx]?.trim() || undefined : undefined;
    const pct = pctIdx >= 0 && cells[pctIdx]?.trim() ? parsePercent(cells[pctIdx]!) : undefined;
    const critRaw = critIdx >= 0 ? (cells[critIdx] ?? "").trim().toLowerCase() : "";
    return {
      id: row.id,
      name,
      indent: depthOf(row.id),
      startMs,
      finishMs,
      durationText,
      percentComplete: pct,
      isSummary: parentSet.has(row.id),
      isMilestone: !parentSet.has(row.id) && durationText === "0d",
      critical: critRaw === "true" || critRaw === "1" || critRaw === "yes",
    };
  });

  return {
    title: snapshot.title || `Sequence Sheet (${snapshot.sheetId})`,
    sourceFormat: "AMSQ",
    tasks,
  };
}

/**
 * Match Redline Spaces against Sequence rows by name (exact first, then substring)
 * and derive 4D visual overlay status from `% Complete`, status labels, and finish dates.
 */
export function matchSpacesToSequenceSnapshot(
  spaces: readonly { id: string; name: string }[],
  snapshot: SequenceSheetSnapshot,
  nowMs = Date.now(),
): SequenceSpaceMatch[] {
  const hasHeader = snapshot.columns.length > 0 && snapshot.grid.length > snapshot.rows.length;
  const dataOffset = hasHeader ? 1 : 0;
  const nameIdx = Math.max(0, findColIndex(snapshot.columns, ["taskName", "name", "primary"], [/task/i, /name/i, /title/i]));
  const pctIdx = findColIndex(snapshot.columns, ["percentCompleteDuration", "percentCompletePhysical"], [/%/i, /percent/i]);
  const statusIdx = findColIndex(snapshot.columns, ["status"], [/status/i, /state/i]);
  const finishIdx = findColIndex(snapshot.columns, ["finish", "actualFinish"], [/^finish$/i, /^end$/i]);

  const rowsInfo = snapshot.rows.map((row, idx) => {
    const cells = snapshot.grid[dataOffset + idx] ?? [];
    return {
      rowId: row.id,
      taskName: (cells[nameIdx] ?? "").trim(),
      pct: pctIdx >= 0 ? parsePercent(cells[pctIdx] ?? "") : 0,
      statusRaw: statusIdx >= 0 ? (cells[statusIdx] ?? "").trim().toLowerCase() : "",
      finishMs: finishIdx >= 0 ? parseDateMsSimple(cells[finishIdx] ?? "") : undefined,
    };
  });

  const out: SequenceSpaceMatch[] = [];
  for (const sp of spaces) {
    const spLower = sp.name.trim().toLowerCase();
    if (!spLower) continue;
    const hit =
      rowsInfo.find((r) => r.taskName.toLowerCase() === spLower) ??
      rowsInfo.find((r) => r.taskName && (r.taskName.toLowerCase().includes(spLower) || spLower.includes(r.taskName.toLowerCase())));
    if (!hit) continue;

    let status: SequenceSpaceStatus;
    if (hit.pct >= 100 || hit.statusRaw.includes("complete") || hit.statusRaw.includes("done")) {
      status = "complete";
    } else if (
      hit.statusRaw.includes("delay") ||
      hit.statusRaw.includes("late") ||
      (hit.finishMs !== undefined && hit.finishMs < nowMs && hit.pct < 100)
    ) {
      status = "delayed";
    } else if (hit.pct > 0 || hit.statusRaw.includes("progress") || hit.statusRaw.includes("active")) {
      status = "in-progress";
    } else {
      status = "not-started";
    }

    out.push({
      spaceId: sp.id,
      spaceName: sp.name,
      rowId: hit.rowId,
      taskName: hit.taskName,
      percentComplete: hit.pct,
      status,
    });
  }
  return out;
}
