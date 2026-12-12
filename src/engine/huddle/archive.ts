/**
 * **A finished Huddle's archive** — `spec.md` §63.7 step 2 and §63.8,
 * `docs/COLLAB_PLAN.md` H1.5 ("archive rendering here").
 *
 * Given each document's source PDF, its display name and the markups and layers the
 * final snapshot holds for it, this produces the files the host's Redline uploads:
 *
 * - per document, the PDF with the markups as **editable annotations** (`annotated`);
 * - optionally per document, the PDF with the markups **flattened into the page**
 *   (`flattened`);
 * - one **markup summary report** across every document, as CSV and PDF (`report`).
 *
 * ⚠⚠ **NO SECOND RENDERER.** Both PDFs come out of `exportAnnotatedPdf` — the
 * annotated one in `"annotations"` mode, exactly as Save writes it; the flattened one in
 * `"content"` mode with display units, exactly as Document ▸ Flatten bakes it (measurement
 * values go into the ink, because a flattened sheet has no live markup left to recompute
 * them from). The report is `summaryReport.ts`'s `buildSummary` + `renderSummaryPdf`,
 * widened across documents, and its CSV cells go through `markupsExport.ts`'s `csvCell`.
 * A private copy of any of those is how the archive would come to disagree with Save.
 *
 * ⚠ **Pure.** No store, no clock, no Tauri, no React: the caller hands in bytes and the
 * snapshot, and stamps `generated` itself. That is what lets `archive.test.ts` run it
 * under `node --test` on real PDF bytes.
 *
 * ⚠⚠ **FAILURE IS PER DOCUMENT, AND SO IS RETRY.** One document failing to render (a
 * damaged source, a markup the writer throws on) must not cost the others — §63.7 says
 * the host can leave it running, and a run that dies on document 7 of 40 is an hour lost.
 * Every render is caught and REPORTED in `failures`, never swallowed; the report is
 * produced regardless, because it needs only the markups, which the snapshot holds
 * whether or not a PDF rendered. `only` re-renders just the documents that failed.
 * ⚠ Names are allocated over the WHOLE document list on every call, never over `only`,
 * so a retried document gets the SAME name the first run gave it — otherwise a retry
 * would upload "A-101 plan (2).pdf" beside a manifest expecting "A-101 plan.pdf".
 */

import { exportAnnotatedPdf, readMarkupsPayload, MARKUPS_ATTACHMENT } from "../export/exportPdf";
import { deleteAttachment } from "../attachments/attachments";
import { buildSummary, renderSummaryPdf, type Summary, type SummaryGroup } from "../export/summaryReport";
import { csvCell, fmtDate, markupRows } from "../export/markupsExport";
import { measureLabelText } from "../measure/labelText";
import type { DocCalibration } from "../measure/calibration";
import type { Markup } from "../scene/markup";
import type { Layer } from "../scene/layer";
import type { Units } from "../settings/schema";
import {
  HuddleArtifactManifestSchema, isHuddleArtifactName,
  type HuddleArtifactKind, type HuddleArtifactManifest,
} from "../../ipc/huddleProtocol";

/* ── inputs ───────────────────────────────────────────────────────────────── */

/** One Huddle document, as the Finish dialog assembles it from the final snapshot. */
export interface ArchiveDocument {
  docId: string;
  /** The display name the Huddle shows — "A-101 plan.pdf". Sanitised for the file name only. */
  name: string;
  /** The source PDF, as the server holds it. Never mutated: every render works on a copy. */
  pdf: Uint8Array | ArrayBuffer;
  /** `snapshotMarkups(snapshot, docId)`. */
  markups: readonly Markup[];
  /** `snapshotLayers(snapshot, docId)`. */
  layers?: readonly Layer[];
  /**
   * The document's scale. ⚠⚠ **The Huddle snapshot does not carry calibration** — it is
   * `markups` and `layers` only (`collabProtocol.ts`'s `RoomSnapshotSchema`). So: the
   * caller's, when it has the document open; else the calibration in the source PDF's
   * own embedded Redline payload, when it was saved by Redline; else none, and every
   * measurement reads in PDF points ("12.0 pt") — which says it is uncalibrated rather
   * than inventing a scale. `DocumentOutcome.calibration` says which one was used.
   */
  calibration?: DocCalibration;
  /** Sheet labels by 0-based page, for the report's Page column. Absent: 1-based numbers. */
  pageLabels?: readonly (string | null)[];
}

export interface ArchiveOptions {
  /** Produce the flattened copies too (§63.7's dialog asks). */
  flattened: boolean;
  /**
   * Display units for measurement values — in the report, and baked into the flattened
   * ink. ⚠ Required, not defaulted: a sheet reading "40 SF" where the host works in
   * square metres is not recoverable by looking at it (`drawLegendOn`'s rule).
   */
  units: Units;
  /** The report's title — the Huddle's title. */
  title: string;
  /** When the report was produced, as the caller formats it. ⚠ The engine never reads the clock. */
  generated: string;
  /** Per-document progress, for §63.7's "Progress is per document". */
  onProgress?: (e: ArchiveProgress) => void;
  /**
   * Render only these documents (a RETRY). Names are still allocated over all of them.
   * Absent: every document.
   */
  only?: readonly string[];
  /** Produce the report. Default true; a retry of one document passes false. */
  report?: boolean;
  /** Stop between steps — §63.7's "cancel back to Open". Checked, never forced mid-render. */
  signal?: AbortSignal;
}

export type ArchiveStep = "annotated" | "flattened" | "report";

export interface ArchiveProgress {
  /** `null` for the report, which spans every document. */
  docId: string | null;
  /** The document's display name, or the report's file name. */
  name: string;
  /** 0-based position among the documents being rendered; `total` for the report. */
  index: number;
  total: number;
  step: ArchiveStep;
  status: "started" | "done" | "failed";
  error?: string;
}

/* ── outputs ──────────────────────────────────────────────────────────────── */

export interface ArchiveArtifact {
  /** The upload name — satisfies the servers' artifact-name rule, unique in the archive. */
  name: string;
  kind: HuddleArtifactKind;
  bytes: Uint8Array;
  /** The document it came from; `null` for the report. */
  docId: string | null;
}

export interface ArchiveFailure {
  /** `null` when the REPORT failed. */
  docId: string | null;
  /** The display name — what the dialog shows beside Retry. */
  name: string;
  /** The file this would have been. */
  artifactName: string;
  step: ArchiveStep;
  error: string;
}

/** A markup that did not survive a render intact — the same sinks Save and Flatten report through. */
export interface ArchiveDegraded {
  docId: string;
  step: "annotated" | "flattened";
  markupId: string;
  type: string;
  /** `pdfAnnots.ts`'s `AnnotDegrade` on the annotated path; `"undrawable"` on the flattened one. */
  reason: string;
}

export interface DocumentOutcome {
  docId: string;
  names: ArtifactNames;
  /** Where the measurement scale came from — see `ArchiveDocument.calibration`. */
  calibration: "caller" | "source" | "none";
}

export interface HuddleArchive {
  artifacts: ArchiveArtifact[];
  failures: ArchiveFailure[];
  degraded: ArchiveDegraded[];
  documents: DocumentOutcome[];
  /** True when `signal` stopped the run; what finished before it is still here. */
  cancelled: boolean;
}

/* ── names ────────────────────────────────────────────────────────────────── */

export const REPORT_CSV_NAME = "Markup report.csv";
export const REPORT_PDF_NAME = "Markup report.pdf";
const MAX_NAME = 128;
const PDF_SUFFIX = ".pdf";
const FLAT_SUFFIX = " (flattened).pdf";

export interface ArtifactNames {
  annotated: string;
  /** `null` when flattened copies were not asked for. */
  flattened: string | null;
}

/**
 * A display name reduced to what the servers' rule allows, `.pdf` removed.
 *
 * ⚠ Accents are FOLDED ("Élévation" → "Elevation") before anything is replaced, so a
 * French sheet name stays readable instead of becoming a row of dashes. Everything else
 * outside `[A-Za-z0-9 ._()+-]` — a slash, a colon, an em dash, CJK — becomes `-`.
 * ⚠ `..` collapses to `.` and trailing dots go: `plan.` + `.pdf` would be `plan..pdf`,
 * which the server refuses as a path climb.
 */
export function artifactStem(display: string): string {
  const s = display
    .normalize("NFKD").replace(/\p{M}+/gu, "")
    .replace(/\.pdf$/i, "")
    .replace(/[^A-Za-z0-9 ._()+-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/[ .]+$/, "");
  return s || "Document";
}

/** The stem cut to leave room for `suffix`, and re-trimmed so the cut cannot end on a dot. */
function fitStem(stem: string, suffixLength: number): string {
  const cut = stem.slice(0, MAX_NAME - suffixLength).replace(/[ .]+$/, "");
  return cut || "Document";
}

/**
 * Every document's artifact names, unique across the archive.
 *
 * ⚠⚠ **Unique CASE-INSENSITIVELY**, which is stricter than the server (it compares
 * exactly). "Plan.pdf" and "plan.pdf" are two artifacts to the server and ONE file on
 * macOS and Windows, where the attendee downloads them — the second overwrites the first.
 * ⚠ A document and its flattened copy share one number — "Plan (2).pdf" and
 * "Plan (2) (flattened).pdf" — so the pair still reads as a pair. And both report names
 * are reserved FIRST, so a document someone called "Markup report" cannot take one.
 * ⚠ Deterministic in document order: the same list always yields the same names, which
 * is what makes a per-document retry upload under the name the manifest expects.
 */
export function allocateArtifactNames(
  docs: readonly Pick<ArchiveDocument, "docId" | "name">[],
  flattened: boolean,
): Map<string, ArtifactNames> {
  const taken = new Set([REPORT_CSV_NAME, REPORT_PDF_NAME].map((n) => n.toLowerCase()));
  const out = new Map<string, ArtifactNames>();
  for (const d of docs) {
    if (out.has(d.docId)) throw new Error(`Document ${d.docId} is listed twice — its artifacts would overwrite each other.`);
    const stem = artifactStem(d.name);
    for (let n = 1; ; n++) {
      const tag = n === 1 ? "" : ` (${n})`;
      const base = fitStem(stem, tag.length + (flattened ? FLAT_SUFFIX : PDF_SUFFIX).length);
      const annotated = `${base}${tag}${PDF_SUFFIX}`;
      const flat = flattened ? `${base}${tag}${FLAT_SUFFIX}` : null;
      if (taken.has(annotated.toLowerCase()) || (flat && taken.has(flat.toLowerCase()))) continue;
      for (const name of [annotated, flat]) {
        if (name === null) continue;
        // A name the server would refuse is a defect HERE, never something to upload and see.
        if (!isHuddleArtifactName(name)) throw new Error(`Internal: "${name}" breaks the servers' artifact-name rule.`);
        taken.add(name.toLowerCase());
      }
      out.set(d.docId, { annotated, flattened: flat });
      break;
    }
  }
  return out;
}

/* ── the report ───────────────────────────────────────────────────────────── */

/**
 * One row of the cross-document report. §63.8's columns, and what each is made of:
 *
 * - `document`, `page`, `type`, `subject`, `author`, `created`, `status`, `color`,
 *   `layer`, `comment`, `replies` and `measurement` are REAL — read off the markup, its
 *   layer, or computed by the same code the canvas labels with (`measureLabelText`).
 * - ⚠⚠ **`lastActivity` is NOT "last changed", and is named so it cannot be read as
 *   one.** A markup carries no modification time: `Markup` has `createdAt` only, and the
 *   server's snapshot holds live values stamped with a LAMPORT clock, which orders edits
 *   and says nothing about when they happened. What the data does carry is each reply's
 *   `createdAt` / `modifiedAt`, so this is the latest of the markup's creation and its
 *   replies — a moved or restyled markup with no replies still reads as its creation
 *   date. Calling that "last changed" would be a date that looks measured and is not.
 * - ⚠ `measurement` is in PDF points when no calibration was found (see
 *   `ArchiveDocument.calibration`) — the unit says so on every value.
 */
export interface HuddleReportRow {
  index: number;
  docId: string;
  document: string;
  markupId: string;
  page: string;
  type: string;
  subject: string;
  author: string;
  created: string;
  lastActivity: string;
  status: string;
  color: string;
  layer: string;
  comment: string;
  replies: number;
  measurement: string;
}

export interface HuddleReport {
  rows: HuddleReportRow[];
  /** The same rows as `summaryReport.ts`'s model, grouped by document and page. */
  summary: Summary;
}

type ReportDoc = Pick<ArchiveDocument, "docId" | "name" | "markups" | "layers" | "pageLabels"> & {
  calibration?: DocCalibration;
};

const lastActivityOf = (m: Markup): number =>
  Math.max(m.createdAt || 0, ...(m.replies ?? []).map((r) => Math.max(r.createdAt || 0, r.modifiedAt || 0)));

/**
 * Build the report across documents — `buildSummary` per document, then joined.
 *
 * ⚠ `buildSummary` decides the ORDER within a document (page, then creation) and this
 * keeps it; rows are then numbered across the WHOLE report, for the reason
 * `buildSummary` numbers across groups — "item 14" has to mean one markup in the
 * meeting, not one per document. The CSV and the PDF carry the same numbers.
 * ⚠ Documents appear in the order given, which is the Huddle's own order.
 */
export function buildHuddleReport(docs: readonly ReportDoc[], units: Units): HuddleReport {
  const rows: HuddleReportRow[] = [];
  const groups: SummaryGroup[] = [];
  const subjects = new Map<string, number>();
  let index = 0;
  for (const d of docs) {
    const markups = [...d.markups];
    const pageLabel = (p: number): string => d.pageLabels?.[p] ?? String(p + 1);
    const measurementOf = (m: Markup): string => measureLabelText(m, d.calibration, units)?.value ?? "";
    const summary = buildSummary(markups, { groupBy: "page", onlyWithComments: false, title: "" }, pageLabel, measurementOf);
    const byId = new Map(markups.map((m) => [m.id, m]));
    // `markupRows` is the Markups List's own flattening — its type label and colour.
    const listRows = new Map(markupRows(markups).map((r, i) => [markups[i]!.id, r]));
    const layerName = new Map((d.layers ?? []).map((l) => [l.id, l.name]));
    for (const g of summary.groups) {
      const group: SummaryGroup = { label: `${d.name} — ${g.label}`, rows: [] };
      for (const r of g.rows) {
        const m = byId.get(r.id)!;
        const list = listRows.get(r.id)!;
        index++;
        const last = lastActivityOf(m);
        // ⚠ A layer id the snapshot has no layer for is shown as the id, not as "no layer".
        /* ⚠ Blank, not the raw id, when the snapshot does not name the layer — a document's
           default layer is never sent to the room unless it changes, and a UUID in a
           report a person reads is noise that looks like data. */
        const layer = m.layerId === null ? "" : layerName.get(m.layerId) ?? "";
        const row: HuddleReportRow = {
          index, docId: d.docId, document: d.name, markupId: m.id,
          page: pageLabel(m.page), type: list.type, subject: r.subject, author: r.author,
          created: m.createdAt ? fmtDate(m.createdAt) : "",
          lastActivity: last ? fmtDate(last) : "",
          status: m.status ?? "", color: list.color, layer, comment: r.comment,
          replies: m.replies?.length ?? 0, measurement: r.measurement,
        };
        rows.push(row);
        group.rows.push({
          ...r, index, type: row.type, document: row.document, status: row.status || undefined,
          color: row.color || undefined, layer: row.layer || undefined, replies: row.replies,
          lastActivity: last && last !== (m.createdAt || 0) ? row.lastActivity : undefined,
        });
      }
      groups.push(group);
    }
    for (const s of summary.bySubject) subjects.set(s.subject, (subjects.get(s.subject) ?? 0) + s.count);
  }
  return {
    rows,
    summary: {
      groups,
      total: rows.length,
      bySubject: [...subjects].map(([subject, count]) => ({ subject, count }))
        .sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject)),
    },
  };
}

export const REPORT_CSV_HEADERS = [
  "#", "Document", "Page", "Type", "Subject", "Author", "Created", "Last activity",
  "Status", "Colour", "Layer", "Comment", "Replies", "Measurement", "Markup id",
] as const;

/**
 * ⚠⚠ **A CELL THAT OPENS WITH `=`, `+`, `-`, `@`, TAB OR CR IS A FORMULA TO EXCEL**, and
 * every text column here is typed by somebody else — in an open Huddle, by ANYONE with the
 * code, under any name (§63.9). `=HYPERLINK(...)` as an author name would run on the host's
 * machine when the report is opened. A leading `'` makes it text (OWASP's CSV-injection
 * advice); numbers are ours and are left alone.
 */
const reportCell = (v: string | number): string =>
  csvCell(typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

/**
 * The report as CSV. ⚠ Opens with a UTF-8 byte-order mark: without one Excel reads the
 * file as the machine's ANSI code page and every accented author name comes out mangled.
 */
const BOM = String.fromCharCode(0xfeff);

export function huddleReportCsv(report: HuddleReport): string {
  const lines = [REPORT_CSV_HEADERS.join(",")];
  for (const r of report.rows) {
    lines.push([
      r.index, r.document, r.page, r.type, r.subject, r.author, r.created, r.lastActivity,
      r.status, r.color, r.layer, r.comment, r.replies, r.measurement, r.markupId,
    ].map(reportCell).join(","));
  }
  return BOM + lines.join("\r\n") + "\r\n";
}

/* ── the manifest ─────────────────────────────────────────────────────────── */

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The manifest that completes a finish, validated against the mirror of the server's
 * schema before it is sent. ⚠ The server checks every `sha256` against the bytes it
 * actually received under that name, so this must be computed from the SAME `bytes`
 * that are uploaded — never re-rendered in between.
 */
export async function artifactManifest(artifacts: readonly ArchiveArtifact[]): Promise<HuddleArtifactManifest> {
  const entries = [];
  for (const a of artifacts) entries.push({ name: a.name, kind: a.kind, sha256: await sha256Hex(a.bytes), bytes: a.bytes.byteLength });
  const lower = entries.map((e) => e.name.toLowerCase());
  if (new Set(lower).size !== lower.length) throw new Error("Two artifacts share a name — the server refuses the manifest.");
  return HuddleArtifactManifestSchema.parse({ artifacts: entries });
}

/* ── the run ──────────────────────────────────────────────────────────────── */

/** A fresh, exactly-sized copy — pdf.js detaches what it is handed, pdf-lib keeps references. */
const copyOf = (b: Uint8Array | ArrayBuffer): ArrayBuffer =>
  (b instanceof Uint8Array ? b : new Uint8Array(b)).slice().buffer as ArrayBuffer;

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The calibration to measure with, and where it came from.
 *
 * ⚠ A source whose payload cannot be READ is not a failure here: the render that follows
 * loads the same bytes and fails in its own right, with its own message, where the dialog
 * will show it. This only decides the scale, and "none" is an honest answer to that.
 */
async function calibrationFor(d: ArchiveDocument): Promise<{ cal?: DocCalibration; from: DocumentOutcome["calibration"] }> {
  if (d.calibration) return { cal: d.calibration, from: "caller" };
  let payload: Awaited<ReturnType<typeof readMarkupsPayload>> = null;
  try {
    payload = await readMarkupsPayload(new Uint8Array(copyOf(d.pdf)));
  } catch {
    payload = null; // reported by the render, not here — see above
  }
  return payload?.calibration ? { cal: payload.calibration, from: "source" } : { from: "none" };
}

/**
 * Produce the archive. See the header for what each output is and why failures are
 * collected rather than thrown.
 *
 * ⚠ Only a defect in the INPUT throws — the same `docId` twice — because no archive
 * built from that list could be right. Everything that can fail per document is caught.
 */
export async function produceHuddleArchive(
  docs: readonly ArchiveDocument[],
  opts: ArchiveOptions,
): Promise<HuddleArchive> {
  const names = allocateArtifactNames(docs, opts.flattened);
  const only = opts.only ? new Set(opts.only) : null;
  const todo = docs.filter((d) => !only || only.has(d.docId));
  const result: HuddleArchive = { artifacts: [], failures: [], degraded: [], documents: [], cancelled: false };
  const progress = (e: ArchiveProgress): void => opts.onProgress?.(e);
  const stopped = (): boolean => (result.cancelled ||= opts.signal?.aborted === true);

  // Calibration for EVERY document, not just `todo`: the report spans all of them.
  const cals = new Map<string, Awaited<ReturnType<typeof calibrationFor>>>();
  for (const d of docs) cals.set(d.docId, await calibrationFor(d));

  for (let i = 0; i < todo.length; i++) {
    const d = todo[i]!;
    const docNames = names.get(d.docId)!;
    const { cal, from } = cals.get(d.docId)!;
    result.documents.push({ docId: d.docId, names: docNames, calibration: from });
    const layers = [...(d.layers ?? [])];

    const steps: { step: "annotated" | "flattened"; name: string; render: () => Promise<Uint8Array> }[] = [
      {
        step: "annotated",
        name: docNames.annotated,
        render: () => exportAnnotatedPdf(copyOf(d.pdf), [...d.markups], {
          layers,
          calibration: cal,
          markupOutput: "annotations",
          onAnnotationDegrade: (m, reason) =>
            result.degraded.push({ docId: d.docId, step: "annotated", markupId: m.id, type: m.type, reason }),
        }),
      },
    ];
    if (docNames.flattened) {
      steps.push({
        step: "flattened",
        name: docNames.flattened,
        render: async () => {
          const baked = await exportAnnotatedPdf(copyOf(d.pdf), [...d.markups], {
            layers,
            calibration: cal,
            markupOutput: "content",
            // ⚠ Flatten's rule, `flattenRun.ts`: a flattened takeoff carries its numbers.
            units: opts.units,
            onUndrawable: (m) =>
              result.degraded.push({ docId: d.docId, step: "flattened", markupId: m.id, type: m.type, reason: "undrawable" }),
          });
          /*
           * ⚠⚠ **AND THE EDITABLE COPY COMES OUT.** `exportAnnotatedPdf` embeds the markup
           * JSON on EVERY path, content included — right for Document ▸ Flatten, which
           * replaces the scene straight after, and wrong for a file handed to attendees:
           * opened in Redline it would re-read that JSON and put every markup back, live,
           * ON TOP of the same markups baked into the page. Drawn twice, and "flattened"
           * would be false. Removed through `attachments.ts`'s own deleteAttachment rather than
           * a second name-tree walk.
           */
          return deleteAttachment(copyOf(baked), MARKUPS_ATTACHMENT);
        },
      });
    }

    for (const s of steps) {
      if (stopped()) return result;
      progress({ docId: d.docId, name: d.name, index: i, total: todo.length, step: s.step, status: "started" });
      try {
        const bytes = await s.render();
        result.artifacts.push({ name: s.name, kind: s.step, bytes, docId: d.docId });
        progress({ docId: d.docId, name: d.name, index: i, total: todo.length, step: s.step, status: "done" });
      } catch (e) {
        const error = messageOf(e);
        result.failures.push({ docId: d.docId, name: d.name, artifactName: s.name, step: s.step, error });
        progress({ docId: d.docId, name: d.name, index: i, total: todo.length, step: s.step, status: "failed", error });
      }
    }
  }

  if (opts.report === false || stopped()) return result;

  const at = { docId: null, name: REPORT_PDF_NAME, index: todo.length, total: todo.length, step: "report" as const };
  progress({ ...at, status: "started" });
  try {
    const report = buildHuddleReport(docs.map((d) => ({ ...d, calibration: cals.get(d.docId)!.cal })), opts.units);
    const csv = new TextEncoder().encode(huddleReportCsv(report));
    const pdf = await renderSummaryPdf(report.summary, {
      documentName: `${docs.length} document${docs.length === 1 ? "" : "s"}`,
      title: opts.title || "Markup report",
      generated: opts.generated,
    });
    result.artifacts.push({ name: REPORT_CSV_NAME, kind: "report", bytes: csv, docId: null });
    result.artifacts.push({ name: REPORT_PDF_NAME, kind: "report", bytes: pdf, docId: null });
    progress({ ...at, status: "done" });
  } catch (e) {
    const error = messageOf(e);
    result.failures.push({ docId: null, name: "Markup report", artifactName: REPORT_PDF_NAME, step: "report", error });
    progress({ ...at, status: "failed", error });
  }
  return result;
}
