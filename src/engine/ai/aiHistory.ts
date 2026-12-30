export interface ToolCallSummaryInput {
  action: string;
  ok: boolean;
  refused?: boolean;
  ids?: readonly string[];
  summary?: string;
}

const MAX_CALLS = 6;
const MAX_CHARS = 360;

/**
 * Extract up to 6 markup/item IDs from a conductor tool result object (tolerantly).
 */
export function extractResultIds(result: unknown): string[] {
  if (!result || typeof result !== "object") return [];
  const r = result as Record<string, unknown>;
  const ids: string[] = [];
  if (typeof r.id === "string" && r.id) ids.push(r.id);
  if (Array.isArray(r.ids)) {
    for (const v of r.ids) {
      if (typeof v === "string" && v && ids.length < 6) ids.push(v);
    }
  }
  if (Array.isArray(r.created)) {
    for (const v of r.created) {
      if (typeof v === "string" && v && ids.length < 6) ids.push(v);
      else if (v && typeof v === "object" && typeof (v as { id?: unknown }).id === "string" && ids.length < 6) {
        ids.push((v as { id: string }).id);
      }
    }
  }
  return ids.slice(0, 6);
}

/**
 * Produce a compact single-line summary of an assistant turn's tool calls so
 * follow-up turns ("undo those", "assign them to E-Power") can reference IDs
 * without breaking text-only MCP `HistoryTurn` compatibility.
 */
export function summarizeToolCallsForHistory(
  calls: readonly ToolCallSummaryInput[],
): string {
  if (calls.length === 0) return "";
  const parts: string[] = [];
  for (const c of calls.slice(0, MAX_CALLS)) {
    const status = c.refused ? "refused" : c.ok ? "ok" : "err";
    const idNote =
      c.ids && c.ids.length > 0 ? ` (ids: ${c.ids.slice(0, 4).join(", ")}${c.ids.length > 4 ? "…" : ""})` : "";
    const detail = !idNote && c.summary ? ` (${c.summary.slice(0, 40)})` : "";
    parts.push(`${c.action}->${status}${idNote}${detail}`);
  }
  const extra = calls.length > MAX_CALLS ? `; +${calls.length - MAX_CALLS} more` : "";
  const raw = `[tools: ${parts.join("; ")}${extra}]`;
  return raw.length > MAX_CHARS ? `${raw.slice(0, MAX_CHARS - 2)}…]` : raw;
}
