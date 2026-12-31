import { newId, type CountMarkup } from "../scene/markup";
import { bindBuiltinAssemblies } from "./autoAssemblyBinder";

export interface EquipmentTextRun {
  str: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
}

export type ScheduleTagDiscipline = "door" | "plumbing" | "mechanical";

export interface ScheduledTagItem {
  tag: string;
  discipline: ScheduleTagDiscipline;
  csiDivision: string;
  description: string;
  sourcePage: number;
}

export interface AutoCountTagRow {
  tag: string;
  discipline: ScheduleTagDiscipline;
  csiDivision: string;
  description: string;
  planCount: number;
  markupIds: string[];
}

export interface ScheduleAutoCountResult {
  scheduleItems: ScheduledTagItem[];
  rows: AutoCountTagRow[];
  markups: CountMarkup[];
  totalPlaced: number;
  summaryMd: string;
}

const PLUMBING_TAG_RX = /^(WC|L|LAV|S|SK|FD|FCO|CO|UR|DF|EWC|WH|TP|HB|MH|SH|BT|MS|EWH|P|GP)-\d+[A-Z]?$/i;
const MECH_TAG_RX =
  /^(EF|SF|RF|CD|CRG|CEG|EG|SD|RG|SG|VAV|AHU|RTU|CU|UH|EUH|FCU|ERU|ERV|HRV|MAU|DOAS|AC|HP|FTR|B|CH|PUMP|VFD)-\d+[A-Z]?$/i;
const DOOR_TYPE_TAG_RX = /^(?:S-F|S-NG|D-FG|D-NG|D-F|DR-\d+[A-Z]?|D-\d+[A-Z]?|\d{3}[A-Z])$/i;

const DISCIPLINE_STYLE: Record<ScheduleTagDiscipline, { color: string; csi: string }> = {
  door: { color: "#d97706", csi: "08" },
  plumbing: { color: "#0d9488", csi: "22" },
  mechanical: { color: "#2563eb", csi: "23" },
};

function clusterRows(runs: readonly EquipmentTextRun[], yTol = 6): { y: number; items: EquipmentTextRun[] }[] {
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; items: EquipmentTextRun[] }[] = [];
  for (const r of sorted) {
    if (!r.str.trim()) continue;
    const hit = rows.find((row) => Math.abs(row.y - r.y) <= yTol);
    if (hit) hit.items.push(r);
    else rows.push({ y: r.y, items: [r] });
  }
  for (const row of rows) row.items.sort((a, b) => a.x - b.x);
  return rows;
}

/**
 * Parse Door, Plumbing Fixture (`WC-1`, `L-1`, `S-1`, `FD-1`), and Mechanical
 * Equipment / Air Terminal (`EF-12`, `CD-1`, `CRG-1`, `VAV-1`) schedule items
 * across one or more schedule sheets.
 */
export function parseEquipmentAndFixtureSchedules(
  schedulePages: readonly { page: number; textRuns: readonly EquipmentTextRun[] }[],
): ScheduledTagItem[] {
  const byTag = new Map<string, ScheduledTagItem>();

  for (const sp of schedulePages) {
    const joined = sp.textRuns.map((r) => r.str).join(" ");
    const hasPlumbing = /\bPLUMBING\s+FIXTURE\s+SCHEDULE\b/i.test(joined);
    const hasMech = /\b(?:FAN|EQUIPMENT|AIR\s+TERMINAL|DIFFUSER|GRILLE|MECHANICAL|HEATER|VAV)\s+SCHEDULE\b/i.test(joined);
    const hasDoor = /\bDOOR\s+SCHEDULE\b/i.test(joined);
    if (!hasPlumbing && !hasMech && !hasDoor) continue;

    const rows = clusterRows(sp.textRuns);
    for (const row of rows) {
      const texts = row.items.map((i) => i.str.trim()).filter(Boolean);
      for (let i = 0; i < texts.length; i++) {
        const tok = texts[i]!;
        let discipline: ScheduleTagDiscipline | null = null;
        if (hasPlumbing && PLUMBING_TAG_RX.test(tok)) discipline = "plumbing";
        else if (hasMech && MECH_TAG_RX.test(tok)) discipline = "mechanical";
        else if (hasDoor && DOOR_TYPE_TAG_RX.test(tok)) discipline = "door";
        if (!discipline) continue;

        const key = tok.toUpperCase();
        if (byTag.has(key)) continue;
        const descParts = texts
          .slice(i + 1, i + 4)
          .filter((t) => t.length > 1 && !/^[-—]+$/.test(t) && !PLUMBING_TAG_RX.test(t) && !MECH_TAG_RX.test(t));
        byTag.set(key, {
          tag: key,
          discipline,
          csiDivision: DISCIPLINE_STYLE[discipline].csi,
          description: descParts.join(" ").slice(0, 64) || `${discipline} ${key}`,
          sourcePage: sp.page,
        });
      }
    }
  }

  return [...byTag.values()];
}

/**
 * Scan a floor plan's text runs for tags defined in Door, Plumbing Fixture, or
 * Mechanical Equipment schedules, place grouped `CountMarkup`s at each plan
 * occurrence, and summarize counts for schedule-vs-plan reconciliation.
 */
export function autoCountScheduledTagsOnPlan(opts: {
  scheduleItems: readonly ScheduledTagItem[];
  planTextRuns: readonly EquipmentTextRun[];
  page: number;
  author: string;
  layerId?: string | null;
  disciplineFilter?: ScheduleTagDiscipline | "all";
}): ScheduleAutoCountResult {
  const filter = opts.disciplineFilter ?? "all";
  const activeItems = opts.scheduleItems.filter((it) => filter === "all" || it.discipline === filter);
  const byTag = new Map(activeItems.map((it) => [it.tag.toUpperCase(), it]));

  const hitsByTag = new Map<string, { x: number; y: number }[]>();
  const seenPos = new Set<string>();

  for (const tr of opts.planTextRuns) {
    const raw = tr.str.trim().toUpperCase();
    if (!raw) continue;
    // Match exact tag token or whitespace-delimited tag inside a short callout
    const tokens = raw.length <= 24 ? raw.split(/[\s,/()]+/).filter(Boolean) : [];
    for (const tok of tokens) {
      const item = byTag.get(tok);
      if (!item) continue;
      // Avoid double-counting identical coordinates within 12pt
      const cx = tr.x + (tr.width ?? 0) / 2;
      const cy = tr.y + (tr.height ?? 0) / 2;
      const posKey = `${tok}:${Math.round(cx / 12)}:${Math.round(cy / 12)}`;
      if (seenPos.has(posKey)) continue;
      seenPos.add(posKey);
      const list = hitsByTag.get(tok) ?? [];
      list.push({ x: cx, y: cy });
      hitsByTag.set(tok, list);
    }
  }

  const now = Date.now();
  const markups: CountMarkup[] = [];
  const rows: AutoCountTagRow[] = [];

  for (const item of activeItems) {
    const hits = hitsByTag.get(item.tag.toUpperCase()) ?? [];
    if (hits.length === 0) continue;
    const style = DISCIPLINE_STYLE[item.discipline];
    const ids: string[] = [];
    for (const pt of hits) {
      const mk: CountMarkup = {
        id: newId(),
        type: "count",
        page: opts.page,
        layerId: opts.layerId ?? null,
        author: opts.author,
        createdAt: now,
        strokeColor: style.color,
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillColor: style.color,
        fillOpacity: 0.85,
        lineStyle: "solid",
        subject: `${item.tag} — ${item.description}`,
        comments: `Auto-counted from schedule (sheet p.${item.sourcePage + 1})`,
        x: pt.x,
        y: pt.y,
        custom: {
          source: "schedule-equipment-autocount",
          scheduleTag: item.tag,
          csiDivision: item.csiDivision,
        },
      };
      markups.push(mk);
      ids.push(mk.id);
    }
    rows.push({
      tag: item.tag,
      discipline: item.discipline,
      csiDivision: item.csiDivision,
      description: item.description,
      planCount: hits.length,
      markupIds: ids,
    });
  }

  rows.sort((a, b) => b.planCount - a.planCount || a.tag.localeCompare(b.tag));
  const summaryMd = formatScheduleAutoCountMarkdown(rows, activeItems.length);
  return {
    scheduleItems: activeItems,
    rows,
    markups: bindBuiltinAssemblies(markups),
    totalPlaced: markups.length,
    summaryMd,
  };
}

function formatScheduleAutoCountMarkdown(rows: readonly AutoCountTagRow[], scheduledTotal: number): string {
  if (rows.length === 0) {
    return `Scanned ${scheduledTotal} scheduled Door/Plumbing/Mechanical tag${scheduledTotal === 1 ? "" : "s"}, but no matching tags were found on this sheet.`;
  }
  const totalCount = rows.reduce((s, r) => s + r.planCount, 0);
  const lines = [
    `**Schedule Tag Auto-Count** (${rows.length} tag types, ${totalCount} placed from ${scheduledTotal} scheduled)`,
    "",
    "| Tag | CSI | Description | Plan Qty |",
    "|---|---|---|---:|",
  ];
  for (const r of rows.slice(0, 14)) {
    lines.push(`| ${r.tag} | Div ${r.csiDivision} | ${r.description.slice(0, 28)} | ${r.planCount} |`);
  }
  return lines.join("\n");
}
