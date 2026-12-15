export type PaletteCategory =
  | "File"
  | "Edit"
  | "View"
  | "Document"
  | "Tool"
  | "Panel"
  | "Navigate"
  | "Recent";

export interface PaletteCommand {
  id: string;
  label: string;
  category: PaletteCategory;
  keywords?: readonly string[];
  shortcut?: string;
  disabled?: boolean;
  disabledReason?: string;
  run: () => void;
}

/**
 * Scores how well a command matches a free-text query. Returns `0` when the
 * command does not match all tokens in the query.
 */
export function scoreCommand(cmd: PaletteCommand, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;

  const label = cmd.label.toLowerCase();
  const category = cmd.category.toLowerCase();
  const keywords = (cmd.keywords ?? []).join(" ").toLowerCase();
  const tokens = q.split(/\s+/).filter(Boolean);

  for (const tok of tokens) {
    if (!label.includes(tok) && !category.includes(tok) && !keywords.includes(tok)) {
      return 0;
    }
  }

  let score = 10;
  if (label === q) score += 120;
  else if (label.startsWith(q)) score += 60;
  else if (label.includes(q)) score += 35;

  for (const tok of tokens) {
    const escaped = tok.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[\\s\\-/:▸(])${escaped}`).test(label)) score += 20;
    else if (label.includes(tok)) score += 10;
    else if (category.includes(tok) || keywords.includes(tok)) score += 5;
  }

  if (cmd.disabled) score = Math.max(1, score - 5);
  return score;
}

/**
 * Filters and ranks commands matching `query`. When `query` is blank and
 * `recentIds` is given, matching recently used commands appear first.
 */
export function filterCommands(
  commands: readonly PaletteCommand[],
  query: string,
  limit = 60,
  recentIds: readonly string[] = [],
): PaletteCommand[] {
  if (!query.trim()) {
    if (!recentIds.length) return commands.slice(0, limit);
    const byId = new Map(commands.map((c) => [c.id, c]));
    const pinned: PaletteCommand[] = [];
    const seen = new Set<string>();
    for (const id of recentIds) {
      const hit = byId.get(id);
      if (hit && !seen.has(id)) {
        seen.add(id);
        pinned.push(hit);
      }
    }
    const rest = commands.filter((c) => !seen.has(c.id));
    return [...pinned, ...rest].slice(0, limit);
  }
  const scored: { cmd: PaletteCommand; score: number; index: number }[] = [];
  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i]!;
    const score = scoreCommand(cmd, query);
    if (score > 0) scored.push({ cmd, score, index: i });
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.slice(0, limit).map((x) => x.cmd);
}

/** Wraps arrow-key selection index within `[0, length)`. */
export function nextSelectionIndex(current: number, delta: 1 | -1, length: number): number {
  if (length <= 0) return 0;
  return ((current + delta) % length + length) % length;
}

/**
 * Parses `:12`, `p 12`, `page 12`, or `:label` (sheet label match) into a
 * 0-based page target and human-readable label.
 */
export function parsePageJumpQuery(
  rawQuery: string,
  pageCount: number,
  pageLabels?: readonly string[],
): { page: number; label: string } | null {
  if (pageCount <= 0) return null;
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;

  const numMatch = /^(?::\s*(\d+)|(?:p|page)\s+(\d+))$/i.exec(trimmed);
  if (numMatch) {
    const rawNum = Number(numMatch[1] ?? numMatch[2]);
    if (!Number.isFinite(rawNum)) return null;
    const clamped1 = Math.max(1, Math.min(pageCount, rawNum));
    const idx = clamped1 - 1;
    const sheet = pageLabels?.[idx]?.trim();
    const label = sheet && sheet !== String(clamped1) ? `Page ${clamped1} (${sheet})` : `Page ${clamped1}`;
    return { page: idx, label };
  }

  if (trimmed.startsWith(":") && pageLabels?.length) {
    const want = trimmed.slice(1).trim().toLowerCase();
    if (!want) return null;
    let idx = pageLabels.findIndex((l) => l.trim().toLowerCase() === want);
    if (idx < 0) idx = pageLabels.findIndex((l) => l.trim().toLowerCase().startsWith(want));
    if (idx >= 0) {
      const sheet = pageLabels[idx]?.trim() || String(idx + 1);
      return { page: idx, label: `Page ${idx + 1} (${sheet})` };
    }
  }

  return null;
}

/** Records a recently executed command id (deduplicated, MRU order, capped). */
export function recordRecentCommand(
  history: readonly string[],
  id: string,
  max = 5,
): string[] {
  return [id, ...history.filter((x) => x !== id)].slice(0, max);
}
