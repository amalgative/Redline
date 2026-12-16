import { PDFDocument, StandardFonts, rgb, type PDFPage } from "pdf-lib";
import { orientedSize, PAGE_TEMPLATES } from "./newPdf";
import { winAnsiSafe } from "./winAnsi";

export interface SequenceTask {
  id: string;
  name: string;
  indent: number;
  startMs?: number;
  finishMs?: number;
  durationText?: string;
  percentComplete?: number;
  isMilestone?: boolean;
  isSummary?: boolean;
  critical?: boolean;
}

export interface SequenceScheduleModel {
  title: string;
  sourceFormat: "AMSQ" | "XER" | "XML" | "ICS";
  tasks: SequenceTask[];
}

export interface SequencePdfOptions {
  pageSize?: string;
  orientation?: "portrait" | "landscape" | "auto";
  marginPt?: number;
}

function parseDateMs(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (!s) return undefined;
  // Handle basic iCalendar YYYYMMDD or YYYYMMDDTHHMMSSZ
  const ics = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2}))?/.exec(s);
  if (ics) {
    const dt = Date.UTC(
      Number(ics[1]),
      Number(ics[2]) - 1,
      Number(ics[3]),
      Number(ics[4] ?? 0),
      Number(ics[5] ?? 0),
      Number(ics[6] ?? 0),
    );
    return Number.isFinite(dt) ? dt : undefined;
  }
  const ms = Date.parse(s.includes(" ") && !s.includes("T") ? s.replace(" ", "T") : s);
  return Number.isFinite(ms) ? ms : undefined;
}

function formatShortDate(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseIsoDurationText(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?)?/.exec(raw.trim());
  if (!m) return raw;
  const days = Number(m[1] ?? 0);
  const hours = Number(m[2] ?? 0);
  const totalDays = days + hours / 8;
  return totalDays === 0 ? "0d" : `${Number.isInteger(totalDays) ? totalDays : totalDays.toFixed(1)}d`;
}

/** Parse SQLite-extracted or JSON `.amsq` documents into a Gantt-ready schedule model. */
export function parseAmsqDto(jsonText: string, fallbackName: string): SequenceScheduleModel {
  const parsed = JSON.parse(jsonText) as Record<string, unknown>;
  const meta = (parsed.meta as Record<string, unknown> | undefined) ?? parsed;
  const title =
    (typeof meta.name === "string" && meta.name) ||
    (typeof parsed.name === "string" && parsed.name) ||
    fallbackName.replace(/\.[^.]+$/, "");

  const colsRaw = Array.isArray(parsed.columns) ? parsed.columns : [];
  const rowsRaw = Array.isArray(parsed.rows) ? parsed.rows : [];
  const cols = colsRaw.filter((c): c is Record<string, unknown> => Boolean(c && typeof c === "object"));
  const rows = rowsRaw.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"));

  const colIdFor = (systems: string[], namePatterns: RegExp[]): string | undefined => {
    for (const c of cols) {
      if (typeof c.system === "string" && systems.includes(c.system)) return String(c.id);
    }
    for (const c of cols) {
      const n = typeof c.name === "string" ? c.name : "";
      if (namePatterns.some((re) => re.test(n))) return String(c.id);
    }
    return undefined;
  };

  const nameCol = colIdFor(["taskName", "name", "primary"], [/task/i, /name/i, /title/i]) ?? (cols[0]?.id ? String(cols[0].id) : undefined);
  const startCol = colIdFor(["start", "actualStart"], [/^start$/i]);
  const finishCol = colIdFor(["finish", "actualFinish"], [/^finish$/i, /^end$/i]);
  const durCol = colIdFor(["duration"], [/duration/i, /^dur$/i]);
  const pctCol = colIdFor(["percentCompleteDuration", "percentCompletePhysical", "percentCompleteUnits"], [/%/i, /percent/i]);
  const critCol = colIdFor(["critical"], [/critical/i]);

  const parentSet = new Set(rows.map((r) => r.parentId).filter((id): id is string => typeof id === "string"));
  const parentMap = new Map(rows.map((r) => [String(r.id), typeof r.parentId === "string" ? r.parentId : null]));
  const depthOf = (id: string): number => {
    let d = 0;
    let cur = parentMap.get(id) ?? null;
    while (cur && d < 8) {
      d++;
      cur = parentMap.get(cur) ?? null;
    }
    return d;
  };

  const tasks: SequenceTask[] = rows.map((r, idx) => {
    const id = String(r.id ?? `r-${idx}`);
    const cells = (r.cells as Record<string, unknown> | undefined) ?? {};
    const rawName = (nameCol ? cells[nameCol] : undefined) ?? Object.values(cells).find((v) => typeof v === "string");
    const durVal = durCol ? cells[durCol] : undefined;
    const pctVal = pctCol ? Number(cells[pctCol]) : undefined;
    const startMs = parseDateMs(startCol ? cells[startCol] : undefined);
    const finishMs = parseDateMs(finishCol ? cells[finishCol] : undefined);
    const durNum = typeof durVal === "number" ? durVal : typeof durVal === "string" ? parseFloat(durVal) : NaN;
    return {
      id,
      name: typeof rawName === "string" && rawName ? rawName : `Task ${idx + 1}`,
      indent: depthOf(id),
      startMs,
      finishMs,
      durationText: typeof durVal === "string" ? durVal : typeof durVal === "number" ? `${durVal}d` : undefined,
      percentComplete: Number.isFinite(pctVal) ? pctVal : undefined,
      isSummary: parentSet.has(id),
      isMilestone: !parentSet.has(id) && (durNum === 0 || (startMs !== undefined && finishMs === startMs)),
      critical: critCol ? Boolean(cells[critCol]) : false,
    };
  });

  return { title, sourceFormat: "AMSQ", tasks };
}

/** Parse XER schedule tables (`%T TASK`, `%F` headers, `%R` rows) cleanly without third-party dependencies. */
export function parseXerSchedule(text: string, fallbackName: string): SequenceScheduleModel {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let title = fallbackName.replace(/\.[^.]+$/, "");
  let curTable = "";
  let fields: string[] = [];
  const tasks: SequenceTask[] = [];

  for (const raw of lines) {
    if (!raw) continue;
    const parts = raw.split("\t");
    const rec = parts[0];
    if (rec === "%T") {
      curTable = (parts[1] ?? "").trim();
      fields = [];
    } else if (rec === "%F") {
      fields = parts.slice(1).map((f) => f.trim());
    } else if (rec === "%R") {
      const vals = parts.slice(1);
      const get = (k: string) => {
        const idx = fields.indexOf(k);
        return idx >= 0 ? vals[idx] ?? "" : "";
      };
      if (curTable === "PROJECT" && get("proj_short_name")) {
        title = get("proj_short_name");
      } else if (curTable === "TASK") {
        const startMs = parseDateMs(get("target_start_date") || get("act_start_date") || get("early_start_date"));
        const finishMs = parseDateMs(get("target_end_date") || get("act_end_date") || get("early_end_date"));
        const hrs = Number(get("target_drtn_hr_cnt"));
        const pct = Number(get("phys_complete_pct"));
        const ttype = get("task_type");
        tasks.push({
          id: get("task_code") || get("task_id") || `t-${tasks.length + 1}`,
          name: get("task_name") || get("task_code") || `Activity ${tasks.length + 1}`,
          indent: 0,
          startMs,
          finishMs,
          durationText: Number.isFinite(hrs) ? `${Math.round((hrs / 8) * 10) / 10}d` : undefined,
          percentComplete: Number.isFinite(pct) ? pct : undefined,
          isMilestone: ttype === "TT_Mile" || ttype === "TT_FinMile" || hrs === 0,
          critical: Number(get("total_float_hr_cnt")) <= 0 && get("total_float_hr_cnt") !== "",
        });
      }
    }
  }
  return { title, sourceFormat: "XER", tasks };
}

function xmlTagValue(block: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i").exec(block);
  return m?.[1]?.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
}

/** Parse standard Schedule XML (`<Project><Tasks><Task>`) documents. */
export function parseScheduleXml(text: string, fallbackName: string): SequenceScheduleModel {
  const title = xmlTagValue(text, "Title") || xmlTagValue(text, "Name") || fallbackName.replace(/\.[^.]+$/, "");
  const tasks: SequenceTask[] = [];
  for (const m of text.matchAll(/<Task\b[^>]*>([\s\S]*?)<\/Task>/gi)) {
    const body = m[1]!;
    const name = xmlTagValue(body, "Name");
    if (!name) continue;
    const outlineLevel = Math.max(0, Number(xmlTagValue(body, "OutlineLevel") ?? "1") - 1);
    const pct = Number(xmlTagValue(body, "PercentComplete"));
    const isMilestone = xmlTagValue(body, "Milestone") === "1" || xmlTagValue(body, "Milestone") === "true";
    const isSummary = xmlTagValue(body, "Summary") === "1" || xmlTagValue(body, "Summary") === "true";
    const critical = xmlTagValue(body, "Critical") === "1" || xmlTagValue(body, "Critical") === "true";
    tasks.push({
      id: xmlTagValue(body, "UID") ?? `x-${tasks.length + 1}`,
      name,
      indent: outlineLevel,
      startMs: parseDateMs(xmlTagValue(body, "Start")),
      finishMs: parseDateMs(xmlTagValue(body, "Finish")),
      durationText: parseIsoDurationText(xmlTagValue(body, "Duration")),
      percentComplete: Number.isFinite(pct) ? pct : undefined,
      isMilestone,
      isSummary,
      critical,
    });
  }
  return { title, sourceFormat: "XML", tasks };
}

/** Parse RFC 5545 `.ics` iCalendar VEVENT/VTODO items into a schedule timeline. */
export function parseIcsSchedule(text: string, fallbackName: string): SequenceScheduleModel {
  const unfolded = text.replace(/\r?\n[ \t]/g, "");
  const lines = unfolded.split(/\r?\n/);
  const calName = lines.find((l) => l.startsWith("X-WR-CALNAME:"))?.slice(13).trim();
  const tasks: SequenceTask[] = [];
  let inItem = false;
  let props: Record<string, string> = {};

  for (const line of lines) {
    if (line === "BEGIN:VEVENT" || line === "BEGIN:VTODO") {
      inItem = true;
      props = {};
    } else if (line === "END:VEVENT" || line === "END:VTODO") {
      if (inItem && props.SUMMARY) {
        const startMs = parseDateMs(props.DTSTART);
        const finishMs = parseDateMs(props.DTEND ?? props.DUE) ?? startMs;
        const pct = Number(props["PERCENT-COMPLETE"]);
        tasks.push({
          id: props.UID ?? `ics-${tasks.length + 1}`,
          name: props.SUMMARY,
          indent: 0,
          startMs,
          finishMs,
          durationText:
            startMs !== undefined && finishMs !== undefined
              ? `${Math.max(1, Math.round((finishMs - startMs) / 86_400_000))}d`
              : undefined,
          percentComplete: Number.isFinite(pct) ? pct : props.STATUS === "COMPLETED" ? 100 : undefined,
          isMilestone: startMs !== undefined && finishMs === startMs,
        });
      }
      inItem = false;
    } else if (inItem) {
      const idx = line.indexOf(":");
      if (idx > 0) {
        const key = line.slice(0, idx).split(";")[0]!.trim().toUpperCase();
        props[key] = line.slice(idx + 1).trim();
      }
    }
  }
  return { title: calName || fallbackName.replace(/\.[^.]+$/, ""), sourceFormat: "ICS", tasks };
}

/** Render a unified Sequence schedule & Gantt timeline chart into multi-page PDF. */
export async function renderSequenceToPdf(
  model: SequenceScheduleModel,
  opts?: SequencePdfOptions,
): Promise<Uint8Array> {
  const tmpl = PAGE_TEMPLATES.find((t) => t.id === opts?.pageSize) ?? PAGE_TEMPLATES[0]!;
  const orient = opts?.orientation && opts.orientation !== "auto" ? opts.orientation : "landscape";
  const { width, height } = orientedSize(tmpl, orient);
  const margin = Math.max(24, opts?.marginPt ?? 32);

  const validStarts = model.tasks.map((t) => t.startMs).filter((n): n is number => n !== undefined);
  const validFinishes = model.tasks.map((t) => t.finishMs ?? t.startMs).filter((n): n is number => n !== undefined);
  const minMs = validStarts.length ? Math.min(...validStarts) : Date.UTC(2026, 0, 1);
  const maxMs = validFinishes.length ? Math.max(...validFinishes, minMs + 86_400_000) : minMs + 30 * 86_400_000;
  const spanMs = Math.max(86_400_000, maxMs - minMs);

  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const contentW = width - margin * 2;
  const idxW = 28;
  const nameW = Math.min(250, Math.round(contentW * 0.34));
  const startW = 64;
  const finishW = 64;
  const durW = 42;
  const pctW = 34;
  const tableW = idxW + nameW + startW + finishW + durW + pctW;
  const ganttX = margin + tableW + 8;
  const ganttW = Math.max(100, contentW - tableW - 8);
  const rowH = 18;

  const drawHeader = (page: PDFPage, pageNum: number) => {
    let y = height - margin;
    page.drawText(winAnsiSafe(`${model.title}  (${model.sourceFormat} Schedule)`), {
      x: margin,
      y: y - 4,
      size: 13.5,
      font: bold,
      color: rgb(0.1, 0.12, 0.16),
    });
    const spanText = `${formatShortDate(minMs)} -> ${formatShortDate(maxMs)}  |  ${model.tasks.length} tasks  |  Page ${pageNum}`;
    page.drawText(winAnsiSafe(spanText), {
      x: margin,
      y: y - 18,
      size: 8.5,
      font,
      color: rgb(0.38, 0.42, 0.48),
    });
    y -= 34;

    page.drawRectangle({ x: margin, y: y - 14, width: contentW, height: 18, color: rgb(0.93, 0.94, 0.96) });
    const cols: Array<[string, number]> = [
      ["#", margin + 4],
      ["Task Name", margin + idxW + 4],
      ["Start", margin + idxW + nameW + 4],
      ["Finish", margin + idxW + nameW + startW + 4],
      ["Dur", margin + idxW + nameW + startW + finishW + 4],
      ["%", margin + idxW + nameW + startW + finishW + durW + 4],
      [`Gantt Timeline (${formatShortDate(minMs)} — ${formatShortDate(maxMs)})`, ganttX + 4],
    ];
    for (const [lbl, x] of cols) {
      page.drawText(winAnsiSafe(lbl), { x, y: y - 9, size: 8, font: bold, color: rgb(0.18, 0.21, 0.26) });
    }
    return y - 20;
  };

  let pageNum = 1;
  let page = pdfDoc.addPage([width, height]);
  let y = drawHeader(page, pageNum);

  if (model.tasks.length === 0) {
    page.drawText("No schedule tasks found in source file.", {
      x: margin + 8,
      y: y - 16,
      size: 10,
      font,
      color: rgb(0.4, 0.44, 0.5),
    });
    return pdfDoc.save();
  }

  for (let i = 0; i < model.tasks.length; i++) {
    if (y - rowH < margin) {
      pageNum++;
      page = pdfDoc.addPage([width, height]);
      y = drawHeader(page, pageNum);
    }
    const t = model.tasks[i]!;
    if (i % 2 === 1) {
      page.drawRectangle({ x: margin, y: y - rowH + 4, width: contentW, height: rowH, color: rgb(0.98, 0.98, 0.99) });
    }
    page.drawLine({
      start: { x: margin, y: y - rowH + 4 },
      end: { x: margin + contentW, y: y - rowH + 4 },
      thickness: 0.35,
      color: rgb(0.88, 0.9, 0.93),
    });

    const rowFont = t.isSummary ? bold : font;
    const textY = y - 10;
    page.drawText(winAnsiSafe(String(i + 1)), { x: margin + 4, y: textY, size: 8, font, color: rgb(0.4, 0.44, 0.5) });
    const indentPx = Math.min(48, t.indent * 10);
    const maxChars = Math.max(12, Math.floor((nameW - indentPx - 6) / 4.6));
    const clippedName = t.name.length > maxChars ? `${t.name.slice(0, maxChars - 1)}…` : t.name;
    page.drawText(winAnsiSafe(clippedName), {
      x: margin + idxW + 4 + indentPx,
      y: textY,
      size: 8.2,
      font: rowFont,
      color: rgb(0.12, 0.14, 0.18),
    });
    page.drawText(winAnsiSafe(formatShortDate(t.startMs)), {
      x: margin + idxW + nameW + 4,
      y: textY,
      size: 7.8,
      font,
      color: rgb(0.28, 0.32, 0.38),
    });
    page.drawText(winAnsiSafe(formatShortDate(t.finishMs ?? t.startMs)), {
      x: margin + idxW + nameW + startW + 4,
      y: textY,
      size: 7.8,
      font,
      color: rgb(0.28, 0.32, 0.38),
    });
    page.drawText(winAnsiSafe(t.durationText ?? ""), {
      x: margin + idxW + nameW + startW + finishW + 4,
      y: textY,
      size: 7.8,
      font,
      color: rgb(0.28, 0.32, 0.38),
    });
    page.drawText(winAnsiSafe(t.percentComplete !== undefined ? `${Math.round(t.percentComplete)}%` : ""), {
      x: margin + idxW + nameW + startW + finishW + durW + 4,
      y: textY,
      size: 7.8,
      font,
      color: rgb(0.28, 0.32, 0.38),
    });

    // Gantt timeline bar or milestone diamond
    if (t.startMs !== undefined) {
      const sFrac = Math.max(0, Math.min(1, (t.startMs - minMs) / spanMs));
      const eMs = t.finishMs ?? t.startMs;
      const eFrac = Math.max(sFrac, Math.min(1, (eMs - minMs) / spanMs));
      const bx = ganttX + sFrac * (ganttW - 8);
      if (t.isMilestone) {
        page.drawRectangle({
          x: bx,
          y: y - 10,
          width: 6,
          height: 6,
          color: t.critical ? rgb(0.78, 0.16, 0.16) : rgb(0.15, 0.39, 0.92),
        });
      } else {
        const bw = Math.max(5, (eFrac - sFrac) * (ganttW - 8));
        const barColor = t.isSummary
          ? rgb(0.22, 0.25, 0.32)
          : t.critical
            ? rgb(0.78, 0.16, 0.16)
            : rgb(0.18, 0.45, 0.85);
        page.drawRectangle({
          x: bx,
          y: y - 11,
          width: bw,
          height: t.isSummary ? 6 : 8,
          color: barColor,
        });
        if (!t.isSummary && t.percentComplete && t.percentComplete > 0) {
          const pw = bw * Math.min(1, t.percentComplete / 100);
          page.drawRectangle({
            x: bx,
            y: y - 11,
            width: pw,
            height: 3,
            color: rgb(0.06, 0.72, 0.5),
          });
        }
      }
    }
    y -= rowH;
  }

  return pdfDoc.save();
}
