import { useEffect, useRef, useState } from "react";
import { SlipSheetVisualPreview } from "./SlipSheetVisualPreview";
import { Select } from "./common/Select";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { Toggle } from "./common/Toggle";
import { describeOp, matchSlipSheets, pageScopeProblem, RUN_SUMMARY, scopedPages, type BatchFileResult, type BatchOp, type BatchSecurityOptions, type BatchSlipOptions, type Quarter90 } from "../engine/batch/batch";
import { matchComparePairs } from "../engine/batch/batchCompare";
import type { BatchPreset } from "../engine/settings/schema";
import { ALL_ALLOWED, type Permissions } from "../engine/security/permissions";
import { SECURITY_PERMISSION_ROWS } from "./SecurityDialog";
import { DEFAULT_WATERMARK } from "../engine/watermark/watermark";
import { DEFAULT_HEADER_FOOTER, isEmptyHeaderFooter, type HeaderFooterConfig } from "../engine/headers/headers";
import { SYMBOLS } from "../engine/symbols/symbols";
import type { StampAnchor } from "../engine/batch/batch";
import { LETTER, MEDIA, defaultPrintJob, type MediaSize, type PrintScaling } from "../engine/print/job";
import type { PlotRoutingMode, PlotStampProfile } from "../engine/batch/plotSet";
import { listPrinters, type PrinterInfo } from "../engine/print/spool";
import { PdfJsRenderer } from "../engine/render/PdfJsRenderer";
import { DEFAULT_OPTIMIZE_OPTIONS, type OptimizeOptions } from "../engine/documents/optimize";
import { DEFAULT_SUMMARY_OPTIONS, type SummaryGroupBy } from "../engine/export/summaryReport";
import { hasTauri, idList, ocrEngine, type DigitalId, type OcrEngineReport } from "../ipc/commands";
import { nativeSaveDirectoryAvailable } from "../ipc/browserFiles";
import { useSettingsStore } from "../state/settingsStore";
import type { BatchOcrOptions, BatchSignOptions } from "./shell/useBatchOperations";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";
import type { MessageKey } from "../engine/i18n/runtime";

/**
 * The Automate menu's batch dialog (§364-390) — one dialog for every batch
 * operation, because they differ only in their parameters and share the whole
 * flow: pick files → set options → pick an output folder → run → report.
 *
 * ⚠ **The output folder is not optional.** §368 says Split creates new documents
 * "without altering the original", and that rule is applied to all of them —
 * silently rewriting a folder of drawings is not recoverable. The dialog says so
 * where the user chooses, not only in the docs.
 *
 * ⚠ **The report is the point.** A batch that quietly drops the two encrypted
 * files out of forty looks exactly like a batch that worked, so every input gets
 * a row, and failures are listed with their reason rather than summarised away.
 */

export type BatchKind =
  | "rotate"
  | "crop"
  | "split"
  | "headers"
  | "stamp"
  | "watermark"
  | "slip"
  | "link"
  | "compare"
  | "overlay"
  | "print"
  | "reduce"
  | "repair"
  | "flatten"
  | "summary"
  | "ocr"
  | "sign"
  | "security";

interface Props {
  open: boolean;
  kind: BatchKind;
  /** Desktop-only: the web build has no real paths and nowhere to write. */
  available: boolean;
  /** Number of files the user has picked, and the picker itself. */
  files: string[];
  onPickFiles: () => void;
  /** §390 only — the new revisions to slip in. */
  replacements?: string[];
  onPickReplacements?: () => void;
  onRunSlip?: (opts: BatchSlipOptions) => void;
  onRunLink?: () => void;
  /** §380 only — compare `files` (the originals) against `replacements`. */
  onRunCompare?: (opts?: { sensitivity?: "low" | "normal" | "high"; autoAlign?: boolean; suffix?: string }) => void;
  /** §382 only — overlay every picked file, or the pages of a single one. */
  onRunOverlay?: (opts?: { name?: string }) => void;
  onRunOcr?: (opts: BatchOcrOptions) => void;
  onRunSign?: (opts: BatchSignOptions) => void;
  onRunSecurity?: (opts: BatchSecurityOptions) => void;
  onClose: () => void;
  onRun: (op: BatchOp) => void;
  /**
   * Run `op` over ONE picked file and hand back what went in and what would
   * come out. Absent — the web build — and the preview panel is simply not
   * there.
   *
   * ⚠⚠ **The host runs the REAL operation; this dialog only draws the result.**
   * Same shape as `PrintDialog`'s `compose`, and for the same reason its
   * docstring gives: a preview that drew the settings would be a second
   * implementation of the op, free to disagree with the one that writes files.
   */
  previewOp?: (op: BatchOp, path: string) => Promise<{ before: Uint8Array; after: Uint8Array }>;
  /** Optional local PDF reader for the Slip-Sheet visual diff preview (desktop host). */
  readBytes?: (path: string) => Promise<Uint8Array>;
  /** Set while a run is in flight, cleared when it finishes. */
  running: { index: number; total: number; name: string } | null;
  /** Cancel an in-flight batch run. */
  onCancelRun?: () => void;
  /** The active document's header, if any — the batch's starting point. */
  headerSeed?: HeaderFooterConfig | null;
  results: BatchFileResult[] | null;
  summary: string | null;
  slipQuantityDeltas?: import("../engine/measure/quantityAudit").QuantityDeltaRow[] | null;
}

/**
 * The operations that take a page range.
 *
 * ⚠ **The engine is the authority; this is the dialog's copy of it.** An op is
 * scoped exactly when `BatchOp` gives it a `pages` field — a type, which no
 * runtime check here can read — so `batchScope.test.ts` pins the two together
 * and fails the day one grows a member the other has not.
 *
 * ⚠ Rotate and Stamp were the first two, and the range was written as a pair of
 * `kind === "rotate" || kind === "stamp"` tests in three separate places. Crop
 * and Headers & Footers made that four, and four is where a hand-written list
 * starts getting one call site missed — which in this dialog is how Link,
 * Compare, Overlay and Slip Sheet came to promise a rotation they do not do.
 */
const SCOPED: ReadonlySet<BatchKind> = new Set<BatchKind>(["rotate", "crop", "headers", "stamp", "watermark"]);

const TITLE: Record<BatchKind, string> = {
  rotate: "Batch Rotate Pages",
  crop: "Batch Crop & Page Setup",
  split: "Batch Split Documents",
  headers: "Batch Headers & Footers",
  stamp: "Batch Apply Stamp",
  watermark: "Batch Apply Watermark",
  slip: "Batch Slip Sheet",
  link: "Batch Link",
  compare: "Batch Compare Documents",
  overlay: "Batch Overlay Pages",
  print: "Batch Print",
  reduce: "Batch Reduce File Size",
  repair: "Batch Repair PDFs",
  flatten: "Batch Flatten Markups",
  summary: "Batch Summary Reports",
  ocr: "Batch OCR",
  sign: "Batch Sign & Seal",
  security: "Batch Security",
};

export function BatchDialog({
  open, kind, available, files, onPickFiles, onClose, onRun, running, onCancelRun, results, summary, headerSeed,
  slipQuantityDeltas = null,
  replacements = [], onPickReplacements, onRunSlip, onRunLink, onRunCompare, onRunOverlay, onRunOcr, onRunSign, onRunSecurity, previewOp, readBytes,
}: Props) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const titleText = tr(`batch.${kind}` as MessageKey);
  // The shared Select is string-keyed, so the quarter turn round-trips as text.
  const [by, setBy] = useState<"90" | "180" | "270">("90");
  // Batch watermark (§372 / spec.md:2068). ⚠ Defaults come from
  // `DEFAULT_WATERMARK` so this dialog and Document ▸ Watermark cannot drift.
  const [wmText, setWmText] = useState("DRAFT");
  const [wmSize, setWmSize] = useState(String(DEFAULT_WATERMARK.fontSize));
  const [wmRotation, setWmRotation] = useState(String(DEFAULT_WATERMARK.rotation));
  const [wmColor, setWmColor] = useState(DEFAULT_WATERMARK.color);
  const [wmOpacity, setWmOpacity] = useState(String(DEFAULT_WATERMARK.opacity));
  const [wmBehind, setWmBehind] = useState(false);
  const [inset, setInset] = useState({ left: "18", top: "18", right: "18", bottom: "18" });
  const [mode, setMode] = useState<"count" | "size">("count");
  const [pagesPer, setPagesPer] = useState("1");
  const [maxMb, setMaxMb] = useState("5");
  /**
   * Seeded from the open document's header when there is one, so a batch is
   * usually "apply what I already set up" rather than retyping it.
   *
   * ⚠⚠ **The seed's own page list is DROPPED.** `HeaderFooterConfig.pages` is a
   * second page scope, kept for the in-app feature and settable through
   * `header.apply` — and `slotsForPage` returns nothing for a page it excludes.
   * Carried into a batch it would be an invisible range inside the visible one:
   * the Pages field would say every page, the report would agree, and the sheets
   * a config written for a different document happened to exclude would come out
   * blank. The range a batch runs is the one on screen.
   */
  const [hf, setHf] = useState<HeaderFooterConfig>(() => {
    const { pages: _seedPages, ...seed } = headerSeed ?? DEFAULT_HEADER_FOOTER;
    return seed;
  });
  /**
   * ⚠ `{user}` and `{title}` have nowhere else to come from. A batch runs over
   * files that were never opened, so the exporter's context is empty and both
   * tokens resolve to "" — `batch.headers` says exactly this to a model and
   * requires them to be passed, while this dialog, the other caller, was never
   * asked. A slot of `{user}` therefore drew NOTHING on every page of every
   * file, and only `headerNote` counting ink says so.
   */
  const [hfUser, setHfUser] = useState("");
  const [hfTitle, setHfTitle] = useState("");
  const [stampId, setStampId] = useState("stamp-approved");
  const [anchor, setAnchor] = useState<StampAnchor>("bottomRight");
  const [stampWidth, setStampWidth] = useState("120");
  /**
   * Which pages a {@link SCOPED} operation touches — blank for every page.
   *
   * ⚠ ONE piece of state for all four, because only one of them is on screen at
   * a time and a second copy would be a second thing to reset. ⚠ Kept as the
   * typed TEXT rather than parsed indices: a range means something different in
   * each file of the batch, so there is nothing to resolve until the runner has
   * a document in front of it (`scopedPages`).
   */
  const [pageRange, setPageRange] = useState("");
  // Batch Print (§404). ⚠ Only All / a range: a file that was never opened has
  // no current page and nothing selected, so the other two modes cannot mean
  // anything here.
  const [printScale, setPrintScale] = useState<PrintScaling["mode"]>("actual");
  const [printMedia, setPrintMedia] = useState<MediaSize>(LETTER);
  const [printRanges, setPrintRanges] = useState("");
  const [plotRouting, setPlotRouting] = useState<PlotRoutingMode>("auto-size");
  const [plotStampProfile, setPlotStampProfile] = useState<PlotStampProfile>("none");
  // §404 is "printing of multiple PDFs", so paper is the point — but a folder of
  // print-ready PDFs is the honest degrade and stays available.
  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [printerError, setPrinterError] = useState<string | null>(null);
  const [printer, setPrinter] = useState("");
  const [reduceOpts, setReduceOpts] = useState<OptimizeOptions>(DEFAULT_OPTIMIZE_OPTIONS);
  const [flattenRecovery, setFlattenRecovery] = useState(true);
  const [summaryGroup, setSummaryGroup] = useState<SummaryGroupBy>(DEFAULT_SUMMARY_OPTIONS.groupBy);
  const [summaryOnlyComments, setSummaryOnlyComments] = useState(DEFAULT_SUMMARY_OPTIONS.onlyWithComments);
  const [summaryTitle, setSummaryTitle] = useState("");
  const [ocrCheck, setOcrCheck] = useState<OcrEngineReport | null>(null);
  const [ocrLang, setOcrLang] = useState("eng");
  const [ocrDpi, setOcrDpi] = useState("300");
  const [ocrDeskew, setOcrDeskew] = useState(true);
  const [signIds, setSignIds] = useState<DigitalId[]>([]);
  const [signIdsLoaded, setSignIdsLoaded] = useState(false);
  const [signId, setSignId] = useState("");
  const [signPassphrase, setSignPassphrase] = useState("");
  const [signName, setSignName] = useState("");
  const [signReason, setSignReason] = useState("");
  const [signLocation, setSignLocation] = useState("");
  const [signCertify, setSignCertify] = useState("");
  const [signTimestampUrl, setSignTimestampUrl] = useState(() => useSettingsStore.getState().settings.timestampUrl);
  const [secOwnerPassword, setSecOwnerPassword] = useState("");
  const [secUserPassword, setSecUserPassword] = useState("");
  const [secPerms, setSecPerms] = useState<Permissions>(() => ({ ...ALL_ALLOWED }));
  const [slipMatchBy, setSlipMatchBy] = useState<"filename" | "pageLabel">("filename");
  const [slipKeepSuperseded, setSlipKeepSuperseded] = useState(false);
  const [slipPreserveMarkups, setSlipPreserveMarkups] = useState(true);
  const [slipAutoCloud, setSlipAutoCloud] = useState(false);
  const [slipFlagConflicts, setSlipFlagConflicts] = useState(true);
  const [slipPreviewOpen, setSlipPreviewOpen] = useState(false);
  const [slipPreviewIdx, setSlipPreviewIdx] = useState(0);
  const [slipPreviewBytes, setSlipPreviewBytes] = useState<{ oldBytes: Uint8Array; newBytes: Uint8Array; key: string } | null>(null);
  const [compareSensitivity, setCompareSensitivity] = useState<"low" | "normal" | "high">("normal");
  const [compareAutoAlign, setCompareAutoAlign] = useState(true);
  const [compareSuffix, setCompareSuffix] = useState("_compared");
  const [overlayName, setOverlayName] = useState("");
  const allBatchPresets = useSettingsStore((s) => s.settings.batchPresets);
  const updateSettings = useSettingsStore((s) => s.update);
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const [savingPresetName, setSavingPresetName] = useState<string | null>(null);

  /**
   * ⚠⚠ **The page range does NOT follow you from one operation to the next.**
   * Every other control here belongs to one op — `by` is Rotate's, `width` is
   * Stamp's — so persisting them is invisible. This one field is shared by two
   * ops, and driving it showed what that means: a `3-` typed for Batch Rotate
   * was still there when Apply Stamp opened, reading "Stamp APPROVED on pages
   * 3-" for a range chosen against a different question entirely. Blank is the
   * safe answer (every page), and retyping four characters costs less than
   * stamping the wrong sheets of forty files.
   */
  useEffect(() => {
    setPageRange("");
    setSecOwnerPassword("");
    setSecUserPassword("");
    setSecPerms({ ...ALL_ALLOWED });
    setSelectedPresetId("");
    setSavingPresetName(null);
  }, [kind, open]);

  const supportsPresets = kind === "compare" || kind === "overlay" || kind === "slip";
  const presetsForKind = supportsPresets ? allBatchPresets.filter((p) => p.kind === kind) : [];

  const applyBatchPreset = (id: string) => {
    setSelectedPresetId(id);
    const p = presetsForKind.find((x) => x.id === id);
    if (!p) return;
    if (p.kind === "compare") {
      if (p.sensitivity) setCompareSensitivity(p.sensitivity);
      if (p.autoAlign !== undefined) setCompareAutoAlign(p.autoAlign);
      if (p.suffix !== undefined) setCompareSuffix(p.suffix || "_compared");
    } else if (p.kind === "overlay") {
      setOverlayName(p.overlayName ?? "");
    } else if (p.kind === "slip") {
      if (p.matchBy) setSlipMatchBy(p.matchBy);
      if (p.keepSuperseded !== undefined) setSlipKeepSuperseded(p.keepSuperseded);
      if (p.preserveMarkups !== undefined) setSlipPreserveMarkups(p.preserveMarkups);
      if (p.autoCloudDiffs !== undefined) setSlipAutoCloud(p.autoCloudDiffs);
    }
  };

  const commitSavePreset = () => {
    const trimmed = (savingPresetName ?? "").trim();
    if (!trimmed || !supportsPresets) return;
    const id = `bp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const nextPreset: BatchPreset =
      kind === "compare"
        ? {
            id,
            name: trimmed,
            kind: "compare",
            sensitivity: compareSensitivity,
            autoAlign: compareAutoAlign,
            suffix: compareSuffix.trim() || "_compared",
          }
        : kind === "overlay"
          ? { id, name: trimmed, kind: "overlay", overlayName: overlayName.trim() }
          : {
              id,
              name: trimmed,
              kind: "slip",
              matchBy: slipMatchBy,
              keepSuperseded: slipKeepSuperseded,
              preserveMarkups: slipPreserveMarkups,
              autoCloudDiffs: slipAutoCloud,
            };
    updateSettings((s) => ({ ...s, batchPresets: [...(s.batchPresets ?? []), nextPreset] }));
    setSelectedPresetId(id);
    setSavingPresetName(null);
  };

  const deleteSelectedPreset = () => {
    if (!selectedPresetId) return;
    updateSettings((s) => ({
      ...s,
      batchPresets: (s.batchPresets ?? []).filter((p) => p.id !== selectedPresetId),
    }));
    setSelectedPresetId("");
  };

  const emptyPairBytes = new Uint8Array(0);
  const nameOf = (p: string) => p.split(/[\\/]/).pop() ?? p;
  const comparePairPreview =
    kind === "compare" && files.length > 0 && replacements.length > 0
      ? matchComparePairs(
          files.map((f) => ({ name: nameOf(f), bytes: emptyPairBytes })),
          replacements.map((r) => ({ name: nameOf(r), bytes: emptyPairBytes })),
        )
      : null;
  const slipPairPreview =
    kind === "slip" && slipMatchBy === "filename" && files.length > 0 && replacements.length > 0
      ? matchSlipSheets(
          files.map((f) => ({ name: nameOf(f), bytes: emptyPairBytes })),
          replacements.map((r) => ({ name: nameOf(r), bytes: emptyPairBytes })),
        )
      : null;

  const num = (s: string) => Math.max(0, Number(s) || 0);
  const op: BatchOp =
    kind === "rotate"
      ? { kind: "rotate", by: Number(by) as Quarter90, ...(pageRange.trim() ? { pages: pageRange.trim() } : {}) }
      : kind === "link"
        ? { kind: "rotate", by: 90 } // unused: link runs through onRunLink
      : kind === "slip"
        ? { kind: "rotate", by: 90 } // unused: slip runs through onRunSlip
      : kind === "compare"
        ? { kind: "rotate", by: 90 } // unused: compare runs through onRunCompare
      : kind === "overlay"
        ? { kind: "rotate", by: 90 } // unused: overlay runs through onRunOverlay
      : kind === "ocr"
        ? { kind: "rotate", by: 90 } // unused: ocr runs through onRunOcr
      : kind === "sign"
        ? { kind: "rotate", by: 90 } // unused: sign runs through onRunSign
      : kind === "security"
        ? { kind: "rotate", by: 90 } // unused: security runs through onRunSecurity
      : kind === "reduce"
        ? { kind: "reduce", options: reduceOpts }
      : kind === "repair"
        ? { kind: "repair" }
      : kind === "flatten"
        ? {
            kind: "flatten",
            allowRecovery: flattenRecovery,
            units: useSettingsStore.getState().settings.units,
          }
      : kind === "summary"
        ? {
            kind: "summary",
            options: {
              groupBy: summaryGroup,
              onlyWithComments: summaryOnlyComments,
              title: summaryTitle.trim(),
            },
          }
      : kind === "print"
        ? {
            kind: "print",
            plotRouting,
            plotStampProfile,
            job: {
              ...defaultPrintJob(""),
              ...(printRanges.trim() ? { pages: { ranges: printRanges.trim() } } : {}),
              // ⚠ The TARGET rides on the job rather than on a new callback
              // parameter — `PrintJob.target` already means exactly this, and
              // a second channel for it is a second thing to keep in step.
              target: printer ? { printer } : { savePdf: "" },
              scaling:
                printScale === "fit" ? { mode: "fit", media: printMedia }
                : printScale === "tile" ? { mode: "tile", media: printMedia, overlapPt: 18, marks: true }
                : { mode: "actual" },
            },
          }
      : kind === "stamp"
        ? {
            kind: "stamp",
            symbolId: stampId,
            anchor,
            margin: 24,
            width: Math.max(20, Number(stampWidth) || 120),
            ...(pageRange.trim() ? { pages: pageRange.trim() } : {}),
          }
      : kind === "watermark"
        ? {
            kind: "watermark",
            config: {
              ...DEFAULT_WATERMARK,
              text: wmText,
              fontSize: Math.max(4, Number(wmSize) || DEFAULT_WATERMARK.fontSize),
              rotation: Number(wmRotation) || 0,
              color: wmColor,
              // ⚠ Clamped: 1 obscures the drawing it is stamped on, and a typed
              // 2 would silently become a solid block across a whole set.
              opacity: Math.min(1, Math.max(0, Number(wmOpacity) || 0)),
              behind: wmBehind,
            },
            ...(pageRange.trim() ? { pages: pageRange.trim() } : {}),
          }
      : kind === "headers"
        ? {
            kind: "headers",
            config: hf,
            ...(hfUser.trim() ? { user: hfUser.trim() } : {}),
            ...(hfTitle.trim() ? { title: hfTitle.trim() } : {}),
            ...(pageRange.trim() ? { pages: pageRange.trim() } : {}),
          }
        : kind === "crop"
        ? {
            kind: "crop",
            inset: { left: num(inset.left), top: num(inset.top), right: num(inset.right), bottom: num(inset.bottom) },
            ...(pageRange.trim() ? { pages: pageRange.trim() } : {}),
          }
        : mode === "count"
          ? { kind: "split", mode: "count", pagesPerFile: Math.max(1, Math.floor(num(pagesPer))) }
          : { kind: "split", mode: "size", maxBytes: Math.max(1, num(maxMb)) * 1024 * 1024 };

  /**
   * ⚠ A range that names no page at all (`all`, `1;3`, `page 2`) is refused
   * HERE as well as in the runner. The runner has to refuse it because it is
   * the thing that would otherwise write forty unchanged files; the dialog has
   * to, because being told after the output folder has been chosen is being
   * told too late.
   */
  const rangeProblem = SCOPED.has(kind) ? pageScopeProblem(pageRange) : null;

  /**
   * ⚠⚠ **Six empty slots are refused for the same reason a junk range is, and
   * were not.** Driven: with every slot blank, Run was live — measured
   * `(0,162,255)`, the same fill as a live Run elsewhere — the app asked for an
   * output folder, and only then reported **"0 of 2 files → 0 outputs, 2
   * failed"** for a condition it could answer before the click. The runner knew
   * (`isEmptyHeaderFooter`), the conductor already refuses it up front for a
   * model, and the preview panel was saying "no header or footer to draw"
   * directly above the live button — so the dialog contradicted itself.
   *
   * ⚠ Not an `error` in the report but a REFUSAL before the run: nothing has
   * gone wrong yet, and a folder has not been chosen.
   */
  const configProblem =
    kind === "headers" && isEmptyHeaderFooter(hf)
      ? "Every header and footer slot is empty — nothing would be drawn."
      : kind === "ocr" && !ocrCheck
        ? "Checking OCR engine…"
        : kind === "ocr" && ocrCheck && !ocrCheck.available
          ? ocrCheck.reason || "OCR engine is not available."
          : kind === "sign" && !signIdsLoaded
            ? "Loading Digital IDs…"
            : kind === "sign" && !signId
              ? "No Digital ID selected. Add or generate one in Manage Digital IDs first."
              : kind === "security" && !secOwnerPassword.trim()
                ? "An owner password is required to protect files."
                : null;

  /* ── The preview ───────────────────────────────────────────────────────── */

  /**
   * ⚠ Only the per-page ops — the same four that take a range, which is not a
   * coincidence: "what does this do to ONE page" is a question exactly when the
   * op works a page at a time. Split makes several files, Compare and Slip
   * Sheet are two-group runs, Print has its own preview in its own dialog.
   *
   * ⚠ And only when the settings could produce something. A preview of a batch
   * that has been refused would draw the runner's error a second time, under
   * the message that already says it.
   */
  const canPreview = SCOPED.has(kind) && !!previewOp && !rangeProblem && !configProblem;
  const [previewFile, setPreviewFile] = useState("");
  /** −1 until the file's length is known: it opens on the first page IN RANGE. */
  const [previewPage, setPreviewPage] = useState(-1);
  /**
   * ⚠ The PATH travels with the bytes. Without it a preview that arrives after
   * the user has changed file is indistinguishable from the current one — seen
   * by driving: switching from a 10-page file to a 2-page one seeked the page
   * using the OLD file's length and the pager read "Page 3 / 2".
   */
  const [shot, setShot] = useState<{ before: Uint8Array; after: Uint8Array; path: string } | null>(null);
  const [shotError, setShotError] = useState<string | null>(null);
  const [shotBusy, setShotBusy] = useState(false);
  const [shotPages, setShotPages] = useState(1);
  /**
   * ⚠ The RASTER is work too, and it used to be invisible: `shotBusy` covered
   * only the run, so on the 57 MB fixture the right-hand canvas sat blank and
   * white under a caption that already said "Rotate every page 90°" — a
   * preview claiming the operation produces an empty sheet.
   */
  const [drawing, setDrawing] = useState(false);
  const beforeRef = useRef<HTMLCanvasElement | null>(null);
  const afterRef = useRef<HTMLCanvasElement | null>(null);

  // The first picked file, until the user steps to another. ⚠ Also resets the
  // page, or file 2 opens on a page number chosen for file 1.
  useEffect(() => {
    setPreviewFile(files[0] ?? "");
    setPreviewPage(-1);
  }, [files]);

  /**
   * ⚠⚠ **A new range RE-SEEKS the preview to the first page it names.** Seen by
   * driving: with the preview sitting on page 1, typing `3-` left it on page 1
   * — a page the range deliberately excludes — so both sides were identical and
   * the honest answer read exactly like a setting that had done nothing. −1 is
   * "find the page", resolved once the file's length is known.
   */
  useEffect(() => {
    setPreviewPage(-1);
  }, [pageRange]);

  /**
   * ⚠ `op` is rebuilt every render, so it cannot be a dependency — its VALUE
   * is, serialised. (`PrintDialog` memoises its `job` instead; that is not
   * available here, because `op` has to be computed above the `!open` early
   * return and a `useMemo` cannot straddle it.)
   */
  const opSig = canPreview ? JSON.stringify(op) : "";

  /**
   * ⚠ Debounced: the settings change on every keystroke in the range box, and
   * this reads a whole PDF off disk and runs the real operation on it — the
   * repo's own fixtures include a 57 MB set. ⚠ `live` guards a slow answer
   * overwriting a newer one; the runs are not ordered.
   */
  useEffect(() => {
    if (!open || !canPreview || !previewFile || !previewOp) {
      setShot(null);
      setShotError(null);
      return;
    }
    let live = true;
    setShotBusy(true);
    const t = setTimeout(() => {
      previewOp(JSON.parse(opSig) as BatchOp, previewFile)
        .then((r) => {
          if (!live) return;
          setShot({ ...r, path: previewFile });
          setShotError(null);
        })
        .catch((e: unknown) => {
          if (!live) return;
          setShot(null);
          // ⚠ The message verbatim: "encrypted" is worth reading, and it is
          // better read here than after the output folder has been chosen.
          setShotError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => { if (live) setShotBusy(false); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [open, canPreview, previewFile, previewOp, opSig]);

  /**
   * Raster both sides onto their canvases.
   *
   * ⚠ Two renderers, one document each — sharing one would mean loading the
   * second document over the first between two paints that are meant to be
   * compared.
   *
   * ⚠⚠ **The loaded documents are KEPT for as long as the shot they came
   * from.** Loading is the expensive half — the repo's own fixtures include a
   * 57 MB, 86-page set that takes about eight seconds a side — and the deps
   * below include `previewPage`, so re-loading per effect run meant every press
   * of › paid for two full loads. Held against the shot's identity, stepping a
   * page is a render and nothing else.
   */
  const loadedRef = useRef<{ key: unknown; before: PdfJsRenderer; after: PdfJsRenderer } | null>(null);
  useEffect(
    () => () => {
      loadedRef.current?.before.destroy();
      loadedRef.current?.after.destroy();
      loadedRef.current = null;
    },
    [],
  );
  useEffect(() => {
    // ⚠ A shot for a file nobody is looking at any more is not drawn at all —
    // neither its pixels nor, more importantly, its page COUNT.
    if (!open || !shot || shot.path !== previewFile) return;
    let live = true;
    setDrawing(true);
    void (async () => {
      const asBuf = (b: Uint8Array) =>
        b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
      const paint = async (r: PdfJsRenderer, cv: HTMLCanvasElement | null, page: number) => {
        const shown = await r.renderPage(page, 1, 0, { maxDim: 420 });
        if (!live || !cv) return;
        const ctx = cv.getContext("2d");
        if (!ctx) return;
        // ⚠ `renderScale` is device pixels per point and is ABSENT for 1 — the
        // bitmap is `width × renderScale` px, not `width` px.
        const px = shown.renderScale ?? 1;
        cv.width = shown.width * px;
        cv.height = shown.height * px;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.drawImage(shown.bitmap, 0, 0, cv.width, cv.height);
      };
      try {
        if (loadedRef.current?.key !== shot) {
          loadedRef.current?.before.destroy();
          loadedRef.current?.after.destroy();
          loadedRef.current = null;
          const before = new PdfJsRenderer();
          const after = new PdfJsRenderer();
          // ⚠ Together: they are two halves of one picture, and loading them in
          // series is what left the right-hand sheet blank under a caption
          // already claiming the operation — seen on the 57 MB fixture, for
          // eight seconds.
          await Promise.all([before.load(asBuf(shot.before)), after.load(asBuf(shot.after))]);
          if (!live) {
            before.destroy();
            after.destroy();
            return;
          }
          loadedRef.current = { key: shot, before, after };
        }
        const { before, after } = loadedRef.current;
        const count = before.pageCount();
        setShotPages(count);
        /**
         * ⚠⚠ **It opens on the first page the range NAMES, not on page 1.** A
         * preview of a range starting at page 3 which shows page 1 shows the
         * one page the operation is guaranteed not to touch, and reads as "the
         * setting did nothing".
         *
         * ⚠ Clamped as well as seeded: an op change keeps the page, and the
         * page it keeps may not exist in the file now being looked at.
         */
        const wanted =
          previewPage < 0
            ? (scopedPages(pageRange.trim() || undefined, count)[0] ?? 0)
            : Math.min(previewPage, count - 1);
        if (wanted !== previewPage) setPreviewPage(wanted);
        // ⚠ Painted at `wanted` NOW rather than waiting for that state to come
        // back round: the documents are already loaded, and the re-run this
        // triggers repaints the same page from the same renderers.
        await Promise.all([paint(before, beforeRef.current, wanted), paint(after, afterRef.current, wanted)]);
      } catch {
        // A preview that cannot raster is not a batch that cannot run.
      } finally {
        if (live) setDrawing(false);
      }
    })();
    return () => { live = false; };
    /**
     * ⚠⚠ **`op` MUST NOT be a dependency here.** It is rebuilt on every render,
     * so listing it made this effect re-run after its own `setDrawing` — a loop
     * that re-rendered the canvases forever and left the caption stuck on
     * "Working…". Seen on the 57 MB fixture, where each turn of the loop was
     * also a full reload before the documents were cached. `pageRange` is the
     * only part of the op this effect reads, and it is a string.
     */
  }, [open, shot, previewFile, previewPage, pageRange]);

  useEffect(() => {
    if (!open || kind !== "print") return;
    let live = true;
    void listPrinters().then((r) => {
      if (!live) return;
      setPrinters(r.printers);
      setPrinterError(r.error ?? null);
      setPrinter(r.printers.find((x) => x.isDefault)?.id ?? r.printers[0]?.id ?? "");
    });
    return () => { live = false; };
  }, [open, kind]);

  useEffect(() => {
    if (!open || !available || kind !== "ocr") return;
    let live = true;
    void ocrEngine()
      .then((rep) => {
        if (!live) return;
        setOcrCheck(rep);
        if (rep.languages.length) {
          setOcrLang((prev) => (rep.languages.includes(prev) ? prev : rep.languages[0]));
        }
      })
      .catch((e) => {
        if (!live) return;
        setOcrCheck({
          available: false,
          version: null,
          languages: [],
          reason: e instanceof Error ? e.message : String(e),
        });
      });
    return () => { live = false; };
  }, [open, available, kind]);

  useEffect(() => {
    if (!open || !available || kind !== "sign") return;
    let live = true;
    setSignIdsLoaded(false);
    setSignTimestampUrl(useSettingsStore.getState().settings.timestampUrl);
    void idList()
      .then((list) => {
        if (!live) return;
        setSignIds(list);
        setSignIdsLoaded(true);
        setSignId((prev) => (list.some((x) => x.id === prev) ? prev : list[0]?.id ?? ""));
      })
      .catch(() => {
        if (!live) return;
        setSignIds([]);
        setSignIdsLoaded(true);
      });
    return () => { live = false; };
  }, [open, available, kind]);

  useModalEscape(open, onClose);

  if (!open) return null;

  /**
   * The page selection, shared by Rotate and Stamp.
   *
   * ⚠ **The syntax is the app's own** — the same `1-3,7,12-` that Extract Pages,
   * Split, Replace Pages and Print already take, parsed by the same tested
   * `parsePageRange`. A batch is not the place to invent a second way to name
   * pages.
   *
   * ⚠ **The hint says what happens across a MIXED set, because that is what a
   * batch is.** One range meets a different document each time round the loop,
   * and a file too short for it produces an unchanged copy rather than an error
   * — which is invisible unless it is written down here and reported per file.
   */
  const pagesField = (verb: string, present: string) => (
    <>
      <label className="frow">
        <span>Pages</span>
        <input
          type="text"
          value={pageRange}
          aria-label={tr("batch.pagesAria")}
          /* ⚠ Short enough to SURVIVE the field. "every page — or 1-3,7,12-"
             was clipped to "every page — or 1-3,7" in the built app, which
             reads as a syntax that stops at commas. The example belongs in the
             hint, where there is room for it. */
          placeholder={tr("batch.everyPagePlaceholder")}
          spellCheck={false}
          onChange={(e) => setPageRange(e.target.value)}
        />
      </label>
      {/* ⚠ The present tense is PASSED IN, not derived from `verb`. It was
          `verb === "turned" ? "turns" : "stamps"` for the two ops that had a
          range, so Crop and Headers & Footers would each have silently read
          "Blank stamps every page" — a sentence about a different operation,
          which is the defect four other dialogs shipped. */}
      <p className="hint">
        Blank {present} every page; a range like <code>1-3,7,12-</code>{" "}
        picks. Read against each file on its own: a page past the end of a shorter file is skipped,
        and that file's line says how many were actually {verb}.
      </p>
      {/* ⚠ Said HERE, next to the field, and it also disables Run. A range that
          names nothing would otherwise be discovered after the output folder
          had been chosen — or not at all. */}
      {/* ⚠ `hint warn` is the app's own "this is wrong" line (danger text on
          the hint's own size), not a new class. `.btn-danger` was used twice in
          this repo with no rule at all and rendered as the primary action; a
          class invented at the call site is how that happens. */}
      {rangeProblem && <p className="hint warn">{rangeProblem}</p>}
    </>
  );

  // ⚠ The two-group operations need BOTH groups. Without this, Run is live with
  // one side empty and the batch "succeeds" having compared nothing.
  const canWriteFolder = hasTauri() || nativeSaveDirectoryAvailable();
  const twoGroup = kind === "slip" || kind === "compare";
  const canRun =
    available && files.length > 0 && !running && !rangeProblem && !configProblem &&
    (!twoGroup || replacements.length > 0);

  return (
    <div className="modal-backdrop" onClick={running ? undefined : onClose}>
      <div className="modal modal--batch" role="dialog" aria-modal="true" aria-label={titleText} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{titleText}</strong>
        </header>
        <div className="modal-body">
          {!available ? (
            <p className="hint">
              Batch operations read a group of files and write a group of files, so they need the
              desktop app — the web preview has no filesystem to read from or write to.
            </p>
          ) : (
            <>
              {supportsPresets && (
                <>
                  <div className="frow" data-testid="batch-preset-bar">
                    <span>{tr("batch.preset")}</span>
                    <div className="sum-template-bar">
                      <Select<string>
                        value={selectedPresetId}
                        ariaLabel="Batch preset"
                        onChange={applyBatchPreset}
                        options={[
                          { value: "", label: presetsForKind.length ? "Choose saved preset…" : "No saved presets" },
                          ...presetsForKind.map((p) => ({ value: p.id, label: p.name })),
                        ]}
                      />
                      <button
                        type="button"
                        className="tool"
                        data-testid="batch-preset-save"
                        onClick={() => setSavingPresetName(`${TITLE[kind].replace(/^Batch /, "")} Preset`)}
                      >
                        Save…
                      </button>
                      {selectedPresetId && (
                        <button
                          type="button"
                          className="tool danger"
                          data-testid="batch-preset-delete"
                          onClick={deleteSelectedPreset}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                  {savingPresetName !== null && (
                    <div className="frow">
                      <span>Preset name</span>
                      <div className="sum-template-bar">
                        <input
                          type="text"
                          value={savingPresetName}
                          aria-label={tr("batch.newPresetAria")}
                          onChange={(e) => setSavingPresetName(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Enter") commitSavePreset(); }}
                        />
                        <button type="button" className="btn" onClick={commitSavePreset}>{tr("dlg.save")}</button>
                        <button type="button" className="tool" onClick={() => setSavingPresetName(null)}>{tr("submittal.cancel")}</button>
                      </div>
                    </div>
                  )}
                </>
              )}
              <label className="frow">
                {/* ⚠ Named per operation. On a two-group batch "Files" beside
                    "Revised drawings" gives no clue which side it is, and
                    picking them the wrong way round clouds the SUPERSEDED
                    sheet — a result that looks entirely plausible. */}
                <span>{kind === "compare" ? "Original drawings" : "Files"}</span>
                <button className="tool" onClick={onPickFiles} disabled={!!running}>
                  Choose PDFs…
                </button>
              </label>
              <p className="hint">
                {files.length === 0
                  ? "No files chosen yet."
                  : `${files.length} file${files.length === 1 ? "" : "s"} selected.`}
              </p>

              {kind === "rotate" && (
                <label className="frow">
                  <span>Rotate by</span>
                  <Select<"90" | "180" | "270">
                    value={by}
                    ariaLabel="Rotation"
                    onChange={setBy}
                    options={[
                      { value: "90", label: "90° clockwise" },
                      { value: "180", label: "180°" },
                      { value: "270", label: "90° counter-clockwise" },
                    ]}
                  />
                </label>
              )}
              {kind === "rotate" && pagesField("turned", "turns")}

              {kind === "watermark" && (
                <>
                  <label className="frow">
                    <span>Text</span>
                    <input type="text" value={wmText} onChange={(e) => setWmText(e.target.value)} />
                  </label>
                  <label className="frow">
                    <span>Size (pt)</span>
                    <input type="number" min={4} value={wmSize} onChange={(e) => setWmSize(e.target.value)} />
                  </label>
                  <label className="frow">
                    <span>Rotation (°)</span>
                    <input type="number" value={wmRotation} onChange={(e) => setWmRotation(e.target.value)} />
                  </label>
                  <div className="frow">
                    <span>Color</span>
                    <ColorField text={colorFieldText} allowNone={false} ariaLabel="Watermark color" value={wmColor} onChange={(v) => v && setWmColor(v)} />
                  </div>
                  <label className="frow">
                    <span>Opacity</span>
                    <input
                      type="number" min={0} max={1} step={0.05}
                      value={wmOpacity} onChange={(e) => setWmOpacity(e.target.value)}
                    />
                  </label>
                  {/* ⚠ The half that is NOT symmetric work — see
                      `docs/CONTENTS_PREPEND.md`. Over is four lines; behind is a
                      scratch page, a form embed and a rewritten /Contents. */}
                  <label className="frow">
                    <span>Behind the page</span>
                    <input type="checkbox" checked={wmBehind} onChange={(e) => setWmBehind(e.target.checked)} />
                  </label>
                  {pagesField("watermarked", "watermarks")}
                </>
              )}

              {kind === "crop" && (
                <>
                  {(["left", "top", "right", "bottom"] as const).map((edge) => (
                    <label className="frow" key={edge}>
                      <span>{`Trim ${edge} (pt)`}</span>
                      <input
                        type="number"
                        min={0}
                        step={1}
                        value={inset[edge]}
                        onChange={(e) => setInset({ ...inset, [edge]: e.target.value })}
                      />
                    </label>
                  ))}
                  {pagesField("cropped", "trims")}
                  <p className="hint">
                    A margin, not a rectangle — a batch spans sheets of different sizes, and one
                    absolute rect would crop an ARCH-D sheet and a letter transmittal to different
                    regions. Trimming an already-cropped page trims further. A page too small to
                    trim is left alone and reported.
                  </p>
                </>
              )}

              {kind === "link" && (
                <p className="hint">
                  Every sheet-number reference is turned into a link to the sheet it names —
                  a callout reading <code>A-501</code> reaches sheet A-501, wherever in the group
                  that sheet lives. ⚠ Only numbers the GROUP actually contains are matched, so a
                  drawing full of <code>DETAIL.A</code> and <code>REV.03</code> gains no links to
                  nothing. Existing annotations are kept, and a sheet never links to itself.
                </p>
              )}
              {kind === "slip" && (
                <>
                  <label className="frow">
                    <span>New revisions</span>
                    <button className="tool" onClick={onPickReplacements} disabled={!!running}>
                      Choose PDFs…
                    </button>
                  </label>
                  <p className="hint">
                    {replacements.length === 0
                      ? "No replacement files chosen yet."
                      : `${replacements.length} replacement${replacements.length === 1 ? "" : "s"} selected.`}
                  </p>
                  <label className="frow">
                    <span>Match sheets by</span>
                    <Select<"filename" | "pageLabel">
                      value={slipMatchBy}
                      ariaLabel="Match sheets by"
                      onChange={setSlipMatchBy}
                      options={[
                        { value: "filename", label: "File name" },
                        { value: "pageLabel", label: "Page label / Sheet #" },
                      ]}
                    />
                  </label>
                  <Toggle
                    label="Keep superseded sheets (stamped SUPERSEDED)"
                    checked={slipKeepSuperseded}
                    onChange={setSlipKeepSuperseded}
                  />
                  <Toggle
                    label="Preserve existing markups, links & calibrations"
                    checked={slipPreserveMarkups}
                    onChange={setSlipPreserveMarkups}
                  />
                  <Toggle
                    label="Auto-cloud visual differences on replaced pages"
                    checked={slipAutoCloud}
                    onChange={setSlipAutoCloud}
                  />
                  {slipAutoCloud && (
                    <label className="dlg-check" data-testid="batch-slip-flag-conflicts">
                      <input
                        type="checkbox"
                        checked={slipFlagConflicts}
                        onChange={(e) => setSlipFlagConflicts(e.target.checked)}
                      />
                      Flag carried-forward markups overlapping diff clouds as Review
                    </label>
                  )}
                  {slipPairPreview && (() => {
                    const targetPathByName = new Map(files.map((f) => [nameOf(f), f]));
                    const replPathByName = new Map(replacements.map((r) => [nameOf(r), r]));
                    const loadPair = (idx: number) => {
                      const pair = slipPairPreview.pairs[Math.min(idx, slipPairPreview.pairs.length - 1)];
                      if (!pair || !readBytes) return;
                      const oldP = targetPathByName.get(pair.target.name) ?? pair.target.name;
                      const newP = replPathByName.get(pair.replacement.name) ?? pair.replacement.name;
                      const key = `${oldP}|${newP}`;
                      if (slipPreviewBytes?.key === key) return;
                      void Promise.all([readBytes(oldP), readBytes(newP)])
                        .then(([oldBytes, newBytes]) => setSlipPreviewBytes({ oldBytes, newBytes, key }))
                        .catch(() => setSlipPreviewBytes(null));
                    };
                    return (
                      <div className="slipsheet-preview-box" data-testid="slip-pair-preview">
                        <div className="slipsheet-preview-head">
                          <span className="hint">
                            Preview match: <strong>{slipPairPreview.pairs.length}</strong> paired
                            {slipPairPreview.unmatchedTargets.length
                              ? ` · ${slipPairPreview.unmatchedTargets.length} unmatched`
                              : ""}
                            {slipPairPreview.unusedReplacements.length
                              ? ` · ${slipPairPreview.unusedReplacements.length} unused`
                              : ""}
                          </span>
                          {readBytes && slipPairPreview.pairs.length > 0 && (
                            <button
                              type="button"
                              className="tool"
                              data-testid="batch-slip-preview-toggle"
                              onClick={() => {
                                const next = !slipPreviewOpen;
                                setSlipPreviewOpen(next);
                                if (next) loadPair(slipPreviewIdx);
                              }}
                            >
                              {slipPreviewOpen ? "Hide Visual Diff" : "Visual Diff Preview…"}
                            </button>
                          )}
                        </div>
                        {slipPreviewOpen && slipPairPreview.pairs.length > 0 && (
                          <>
                            {slipPairPreview.pairs.length > 1 && (
                              <Select
                                className="pnl-inp"
                                ariaLabel="Slip-sheet preview pair"
                                value={String(slipPreviewIdx)}
                                onChange={(v) => {
                                  const idx = Number(v) || 0;
                                  setSlipPreviewIdx(idx);
                                  loadPair(idx);
                                }}
                                options={slipPairPreview.pairs.map((p, i) => ({
                                  value: String(i),
                                  label: `${p.target.name} → ${p.replacement.name}`,
                                }))}
                              />
                            )}
                            <SlipSheetVisualPreview
                              oldBytes={slipPreviewBytes?.oldBytes ?? null}
                              newBytes={slipPreviewBytes?.newBytes ?? null}
                              oldLabel={slipPairPreview.pairs[slipPreviewIdx]?.target.name ?? "Current"}
                              newLabel={slipPairPreview.pairs[slipPreviewIdx]?.replacement.name ?? "Revised"}
                              testIdPrefix="batch-slipsheet"
                            />
                          </>
                        )}
                      </div>
                    );
                  })()}
                  <p className="hint">
                    Pairs current sheets with revised PDFs and swaps the sheet content cleanly.
                    Unmatched sheets and unused revisions are reported in the results below.
                  </p>
                </>
              )}
              {kind === "overlay" && (
                <>
                  <label className="frow">
                    <span>Output file name</span>
                    <input
                      type="text"
                      value={overlayName}
                      placeholder={tr("batch.overlayFilePlaceholder")}
                      aria-label={tr("batch.overlayFileAria")}
                      onChange={(e) => setOverlayName(e.target.value)}
                    />
                  </label>
                  <p className="hint">
                    {/* ⚠ §382 is "multiple files OR a multi-page file" — two input
                        shapes, not two phrasings of one. The dialog says both,
                        because the mode follows from what is picked and a user
                        who does not know that cannot reach half the feature. */}
                    Pick <strong>several files</strong> to stack them page by page —
                    each file becomes a named layer, so output page 1 carries page 1
                    of every file. Or pick <strong>one multi-page file</strong> to
                    stack its own pages onto a single sheet, each page its own layer.
                  </p>
                  <p className="hint">
                    The result is one PDF with real layers, switchable in the Layers
                    panel of this app or any other viewer.
                  </p>
                  <p className="hint">
                    ⚠ Sheets are placed at their <strong>natural size</strong> and never
                    scaled onto each other — stretching one plot to fit another would
                    silently rescale the drawing. A file shorter than the others, and any
                    file that cannot be read, are both reported rather than skipped.
                  </p>
                </>
              )}
              {kind === "compare" && (
                <>
                  <label className="frow">
                    <span>Revised drawings</span>
                    <button className="tool" onClick={onPickReplacements} disabled={!!running}>
                      Choose PDFs…
                    </button>
                  </label>
                  <p className="hint">
                    {replacements.length === 0
                      ? "No revised files chosen yet."
                      : `${replacements.length} revision${replacements.length === 1 ? "" : "s"} selected.`}
                  </p>
                  <label className="frow">
                    <span>Sensitivity</span>
                    <Select<"low" | "normal" | "high">
                      value={compareSensitivity}
                      ariaLabel="Compare sensitivity"
                      onChange={setCompareSensitivity}
                      options={[
                        { value: "low", label: "Low (forgiving / scans)" },
                        { value: "normal", label: "Normal (standard plot)" },
                        { value: "high", label: "High (hairline changes)" },
                      ]}
                    />
                  </label>
                  <Toggle
                    label="Auto-align small registration shifts"
                    checked={compareAutoAlign}
                    onChange={setCompareAutoAlign}
                  />
                  <label className="frow">
                    <span>Output suffix</span>
                    <input
                      type="text"
                      value={compareSuffix}
                      placeholder={tr("batch.compareSuffixPlaceholder")}
                      aria-label={tr("batch.compareSuffixAria")}
                      onChange={(e) => setCompareSuffix(e.target.value)}
                    />
                  </label>
                  {comparePairPreview && (
                    <p className="hint" data-testid="compare-pair-preview">
                      Preview pairing: <strong>{comparePairPreview.pairs.length}</strong> pair
                      {comparePairPreview.pairs.length === 1 ? "" : "s"}
                      {comparePairPreview.unmatchedOriginals.length
                        ? ` · ${comparePairPreview.unmatchedOriginals.length} unpaired original(s)`
                        : ""}
                      {comparePairPreview.unusedRevised.length
                        ? ` · ${comparePairPreview.unusedRevised.length} unused revision(s)`
                        : ""}
                    </p>
                  )}
                  <p className="hint">
                    Each original is paired with the revision whose name matches once a
                    revision suffix is stripped, and the differences are clouded onto a
                    copy of the <strong>revised</strong> sheet — that is the one being
                    issued. The clouds are real markups, so they open in the Markups list
                    and can be filtered by Added, Deleted and Modified.
                  </p>
                  <p className="hint">
                    ⚠ A sheet with no counterpart is <strong>reported, never quietly
                    skipped</strong> — &ldquo;no differences&rdquo; and &ldquo;never
                    compared&rdquo; must not look alike. Pairs that turn out identical
                    write no file, so the output folder holds only the sheets that
                    changed. Sheets whose sizes differ are reported rather than rescaled.
                  </p>
                  <p className="hint">
                    ⚠ Every page of every pair is rasterized, so this is much slower than
                    the other batches — minutes for two large issues. It can be cancelled.
                  </p>
                </>
              )}
              {kind === "stamp" && (
                <>
                  <label className="frow">
                    <span>Stamp</span>
                    <Select
                      ariaLabel="Stamp"
                      value={stampId}
                      onChange={(v) => setStampId(v)}
                      options={SYMBOLS.filter((sym) => sym.group === "stamp" || sym.group === "dynamic").map((sym) => ({
                        value: sym.id,
                        label: sym.name,
                      }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Position</span>
                    <Select<StampAnchor>
                      ariaLabel="Position"
                      value={anchor}
                      onChange={(v) => setAnchor(v)}
                      options={([
                        ["topLeft", "Top left"], ["topCenter", "Top center"], ["topRight", "Top right"],
                        ["midLeft", "Middle left"], ["center", "Center"], ["midRight", "Middle right"],
                        ["bottomLeft", "Bottom left"], ["bottomCenter", "Bottom center"], ["bottomRight", "Bottom right"],
                      ] as [StampAnchor, string][]).map(([v, l]) => ({ value: v, label: l }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Width (pt)</span>
                    <input type="number" min={20} value={stampWidth} onChange={(e) => setStampWidth(e.target.value)} />
                  </label>
                  {/* ⚠ §376's "first page of each file only" was a checkbox
                      here and is `1` in this field now — one control for a
                      question that always had more than two answers. */}
                  {pagesField("stamped", "stamps")}
                  <p className="hint">
                    ⚠ Baked into the output, like the batch header — these files leave the app, and a
                    stamp nobody can see is worse than ink.
                  </p>
                </>
              )}
              {kind === "headers" && (
                <>
                  {(["header", "footer"] as const).map((band) => (
                    <div key={band}>
                      <p className="hint"><strong>{band === "header" ? "Header" : "Footer"}</strong></p>
                      {(["left", "center", "right"] as const).map((slot) => (
                        <label className="frow" key={slot}>
                          <span>{slot[0].toUpperCase() + slot.slice(1)}</span>
                          <input
                            type="text"
                            value={hf[band][slot]}
                            onChange={(e) => setHf({ ...hf, [band]: { ...hf[band], [slot]: e.target.value } })}
                          />
                        </label>
                      ))}
                    </div>
                  ))}
                  {/**
                    * ⚠⚠ **Size, margin and colour, because the op ALREADY
                    * carries them and this dialog was the only place that
                    * could not say what they were.** `HeaderFooterConfig` has
                    * had all three since the in-app feature, `batch.headers`
                    * exposes them to a model, and `HeaderFooterDialog` gives a
                    * person all three — so a batch drew whatever `headerSeed`
                    * happened to hold, in ink baked permanently into files
                    * that leave the app, with nothing on screen saying so and
                    * no way to change it. A control that is missing is not
                    * "the default": it is a value chosen elsewhere.
                    *
                    * ⚠ The same three controls, in the same order and with the
                    * same clamps as `HeaderFooterDialog` — the two dialogs
                    * configure ONE type and a person moving between them
                    * should not have to learn it twice.
                    */}
                  <label className="frow">
                    <span>Font size</span>
                    <input type="number" min={4} max={72} value={hf.fontSize}
                      onChange={(e) => setHf({ ...hf, fontSize: Math.max(4, Number(e.target.value) || 9) })} />
                  </label>
                  <label className="frow">
                    <span>Margin (pt)</span>
                    <input type="number" min={0} value={hf.margin}
                      onChange={(e) => setHf({ ...hf, margin: Math.max(0, Number(e.target.value) || 0) })} />
                  </label>
                  <div className="frow">
                    <span>Color</span>
                    <ColorField text={colorFieldText} allowNone={false} ariaLabel="Color" value={hf.color}
                      onChange={(v) => v && setHf({ ...hf, color: v })} />
                  </div>
                  {/* ⚠ Asked for once, here, because there is nowhere else to
                      get them: these files were never opened, so `{user}` and
                      `{title}` resolve to nothing unless they ride on the op. */}
                  <label className="frow">
                    <span>{"{user}"}</span>
                    <input type="text" value={hfUser} placeholder={tr("batch.blankPlaceholder")}
                      onChange={(e) => setHfUser(e.target.value)} />
                  </label>
                  <label className="frow">
                    <span>{"{title}"}</span>
                    <input type="text" value={hfTitle} placeholder={tr("batch.blankPlaceholder")}
                      onChange={(e) => setHfTitle(e.target.value)} />
                  </label>
                  {/* ⚠ Under the slots, where the emptiness is — and it also
                      disables Run. The same `hint warn` the range problem uses;
                      a class invented at a call site is how `.btn-danger` came
                      to render as the primary action. */}
                  {configProblem && <p className="hint warn">{configProblem}</p>}
                  {pagesField("marked", "marks")}
                  <p className="hint">
                    ⚠ Baked into the output files, unlike the in-app header — a batch writes plain
                    PDFs that leave this app, and configuration nobody can read is worse than ink.
                    <code>{"{sheet}"}</code> falls back to the page number, since these files were
                    never opened here.{" "}
                    {/* ⚠ Said where the range is chosen. A run scoped to 5-8 draws
                        "Page 5 of 10", not "Page 1 of 4" — the scope picks which
                        sheets get ink and does not renumber the document, and a
                        page number baked into an issued sheet outlives the run. */}
                    A range picks which pages are marked; <code>{"{page}"}</code> and{" "}
                    <code>{"{pages}"}</code> still count the whole file.
                  </p>
                </>
              )}
              {kind === "split" && (
                <>
                  <label className="frow">
                    <span>Split by</span>
                    <Select<"count" | "size">
                      value={mode}
                      ariaLabel="Split mode"
                      onChange={setMode}
                      options={[
                        { value: "count", label: "Page count" },
                        { value: "size", label: "File size" },
                      ]}
                    />
                  </label>
                  {mode === "count" ? (
                    <label className="frow">
                      <span>Pages per file</span>
                      <input type="number" min={1} step={1} value={pagesPer} onChange={(e) => setPagesPer(e.target.value)} />
                    </label>
                  ) : (
                    <label className="frow">
                      <span>Max size per file (MB)</span>
                      <input type="number" min={0} step="any" value={maxMb} onChange={(e) => setMaxMb(e.target.value)} />
                    </label>
                  )}
                </>
              )}

              {kind === "print" && (
                <>
                  <label className="frow">
                    <span>Send to</span>
                    <Select<string>
                      value={printer}
                      ariaLabel="Printer"
                      onChange={setPrinter}
                      options={[
                        ...printers.map((p) => ({ value: p.id, label: p.isDefault ? `${p.name} (default)` : p.name })),
                        // ⚠ Always offered, even with printers available: a folder
                        // of plot-ready PDFs is a real deliverable, not just what
                        // you settle for when enumeration fails.
                        { value: "", label: "A folder of PDFs…" },
                      ]}
                    />
                  </label>
                  {printerError && (
                    <p className="hint">{printerError} The batch can still write print-ready PDFs.</p>
                  )}
                  <label className="frow">
                    <span>Paper routing</span>
                    <Select<PlotRoutingMode>
                      value={plotRouting}
                      ariaLabel="Paper routing"
                      onChange={setPlotRouting}
                      options={[
                        { value: "auto-size", label: "Auto-detect sheet size" },
                        { value: "half-size", label: "Half-size check set" },
                        { value: "fit-letter", label: "Fit all to Letter" },
                        { value: "actual", label: "Actual size (1:1)" },
                      ]}
                    />
                  </label>
                  <label className="frow">
                    <span>Issue stamp</span>
                    <Select<PlotStampProfile>
                      value={plotStampProfile}
                      ariaLabel="Issue stamp profile"
                      onChange={setPlotStampProfile}
                      options={[
                        { value: "none", label: "None" },
                        { value: "for-construction", label: "FOR CONSTRUCTION" },
                        { value: "bid-set", label: "BID SET" },
                        { value: "preliminary", label: "PRELIMINARY" },
                        { value: "record-set", label: "RECORD SET" },
                      ]}
                    />
                  </label>
                  <label className="frow">
                    <span>Scaling</span>
                    <Select<PrintScaling["mode"]>
                      value={printScale}
                      ariaLabel="Scaling"
                      onChange={setPrintScale}
                      options={[
                        { value: "actual", label: "Actual size (1:1)" },
                        { value: "fit", label: "Fit to sheet" },
                        { value: "tile", label: "Tile large sheet" },
                      ]}
                    />
                  </label>
                  {printScale === "actual" && (
                    <p className="hint">Prints at true scale — a scale bar or dimension measures correctly.</p>
                  )}
                  {printScale !== "actual" && (
                    <label className="frow">
                      <span>Sheet</span>
                      <Select<string>
                        value={printMedia.name}
                        ariaLabel="Sheet size"
                        onChange={(n) => setPrintMedia(MEDIA.find((m) => m.name === n) ?? LETTER)}
                        options={MEDIA.map((m) => ({ value: m.name, label: m.name }))}
                      />
                    </label>
                  )}
                  <label className="frow">
                    <span>Pages</span>
                    <input
                      type="text" value={printRanges} placeholder={tr("batch.pageRangePlaceholder")}
                      aria-label={tr("batch.pageRangeAria")}
                      onChange={(e) => setPrintRanges(e.target.value)}
                    />
                  </label>
                  {/* ⚠⚠ This produces FILES, not paper, and saying so is the
                      point. §H3.1 makes printing an export followed by a spool;
                      batching the export is the half that works over files
                      nobody opened, and it is genuinely useful on its own —
                      a set of plot-ready PDFs to hand to a print shop. */}
                  <p className="hint">
                    {printer
                      ? "Sends one job per file to the printer. ⚠ This spends paper and cannot be undone."
                      : "Writes one print-ready PDF per file into a folder you choose next."}{" "}
                    ⚠ Markups are whatever each file already carries — a batch never opens a
                    document, so there is no scene to bake.
                  </p>
                </>
              )}

              {kind === "reduce" && (
                <>
                  <label className="frow">
                    <span>Object streams</span>
                    <input
                      type="checkbox"
                      checked={reduceOpts.objectStreams}
                      onChange={(e) => setReduceOpts((o) => ({ ...o, objectStreams: e.target.checked }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Remove JavaScript</span>
                    <input
                      type="checkbox"
                      checked={reduceOpts.javascript}
                      onChange={(e) => setReduceOpts((o) => ({ ...o, javascript: e.target.checked }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Remove page thumbnails</span>
                    <input
                      type="checkbox"
                      checked={reduceOpts.thumbnails}
                      onChange={(e) => setReduceOpts((o) => ({ ...o, thumbnails: e.target.checked }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Remove attachments</span>
                    <input
                      type="checkbox"
                      checked={reduceOpts.attachments}
                      onChange={(e) => setReduceOpts((o) => ({ ...o, attachments: e.target.checked }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Remove PieceInfo</span>
                    <input
                      type="checkbox"
                      checked={reduceOpts.pieceInfo}
                      onChange={(e) => setReduceOpts((o) => ({ ...o, pieceInfo: e.target.checked }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Remove XMP metadata</span>
                    <input
                      type="checkbox"
                      checked={reduceOpts.metadata}
                      onChange={(e) => setReduceOpts((o) => ({ ...o, metadata: e.target.checked }))}
                    />
                  </label>
                  <label className="frow">
                    <span>Remove structure tree</span>
                    <input
                      type="checkbox"
                      checked={reduceOpts.structureTree}
                      onChange={(e) => setReduceOpts((o) => ({ ...o, structureTree: e.target.checked }))}
                    />
                  </label>
                  <p className="hint">
                    Drops unreferenced objects and packs object streams. Files that would grow are skipped rather than saved larger.
                  </p>
                </>
              )}

              {kind === "repair" && (
                <p className="hint">
                  Parses and rewrites each PDF cleanly into a single cross-reference revision. Encrypted inputs are reported and skipped.
                </p>
              )}

              {kind === "flatten" && (
                <>
                  <label className="frow">
                    <span>Allow markup recovery</span>
                    <input
                      type="checkbox"
                      checked={flattenRecovery}
                      onChange={(e) => setFlattenRecovery(e.target.checked)}
                    />
                  </label>
                  <p className="hint">
                    Bakes embedded Redline markups directly into each PDF&rsquo;s page content so they cannot be moved or edited afterwards.
                    {flattenRecovery ? " Recovery metadata is saved in each PDF so Unflatten can restore them later." : ""}
                  </p>
                </>
              )}

              {kind === "summary" && (
                <>
                  <label className="frow">
                    <span>Group by</span>
                    <Select<SummaryGroupBy>
                      value={summaryGroup}
                      ariaLabel="Group markups by"
                      onChange={setSummaryGroup}
                      options={[
                        { value: "page", label: "Page" },
                        { value: "subject", label: "Subject" },
                        { value: "author", label: "Author" },
                        { value: "space", label: "Space" },
                        { value: "layer", label: "Layer" },
                        { value: "costCode", label: "Cost Code" },
                        { value: "none", label: "Ungrouped" },
                      ]}
                    />
                  </label>
                  <label className="frow">
                    <span>Report title</span>
                    <input
                      type="text"
                      value={summaryTitle}
                      placeholder={tr("batch.defaultPerFilePlaceholder")}
                      onChange={(e) => setSummaryTitle(e.target.value)}
                    />
                  </label>
                  <label className="frow">
                    <span>Only markups with comments</span>
                    <input
                      type="checkbox"
                      checked={summaryOnlyComments}
                      onChange={(e) => setSummaryOnlyComments(e.target.checked)}
                    />
                  </label>
                  <p className="hint">
                    Generates one <code>-summary.pdf</code> report per file that carries embedded Redline markups.
                  </p>
                </>
              )}

              {kind === "ocr" && (
                <>
                  <label className="frow">
                    <span>Language</span>
                    {ocrCheck?.languages.length ? (
                      <Select<string>
                        value={ocrLang}
                        ariaLabel="OCR language"
                        onChange={setOcrLang}
                        options={ocrCheck.languages.map((l) => ({ value: l, label: l }))}
                      />
                    ) : (
                      <input type="text" value={ocrLang} onChange={(e) => setOcrLang(e.target.value)} />
                    )}
                  </label>
                  <label className="frow">
                    <span>Target DPI</span>
                    <Select<string>
                      value={ocrDpi}
                      ariaLabel="Target DPI"
                      onChange={setOcrDpi}
                      options={[
                        { value: "150", label: "150 DPI" },
                        { value: "200", label: "200 DPI" },
                        { value: "300", label: "300 DPI" },
                        { value: "400", label: "400 DPI" },
                      ]}
                    />
                  </label>
                  <label className="frow">
                    <span>Deskew scan rasters</span>
                    <input
                      type="checkbox"
                      checked={ocrDeskew}
                      onChange={(e) => setOcrDeskew(e.target.checked)}
                    />
                  </label>
                  {configProblem && <p className="hint warn">{configProblem}</p>}
                  <p className="hint">
                    Adds an invisible searchable text layer to scanned pages; pages that already carry extractable text are skipped.
                  </p>
                </>
              )}

              {kind === "sign" && (
                <>
                  <label className="frow">
                    <span>Digital ID</span>
                    <Select<string>
                      value={signId}
                      ariaLabel="Digital ID"
                      onChange={setSignId}
                      options={
                        signIds.length
                          ? signIds.map((d) => ({ value: d.id, label: `${d.subject} (${d.issuer})` }))
                          : [{ value: "", label: signIdsLoaded ? "No Digital IDs found" : "Loading…" }]
                      }
                    />
                  </label>
                  <label className="frow">
                    <span>Passphrase</span>
                    <input
                      type="password"
                      value={signPassphrase}
                      placeholder={tr("batch.passphrasePlaceholder")}
                      onChange={(e) => setSignPassphrase(e.target.value)}
                    />
                  </label>
                  <label className="frow">
                    <span>Signature type</span>
                    <Select<string>
                      value={signCertify}
                      ariaLabel="Signature type"
                      onChange={setSignCertify}
                      options={[
                        { value: "", label: "Approval signature" },
                        { value: "no-changes", label: "Certify — no further changes allowed" },
                        { value: "form-fill", label: "Certify — allow form filling and signatures" },
                        { value: "form-fill-and-annotate", label: "Certify — allow form filling, signatures, and markups" },
                      ]}
                    />
                  </label>
                  <label className="frow">
                    <span>Signer name (optional)</span>
                    <input
                      type="text"
                      value={signName}
                      placeholder={tr("batch.subjectPlaceholder")}
                      onChange={(e) => setSignName(e.target.value)}
                    />
                  </label>
                  <label className="frow">
                    <span>Reason</span>
                    <input
                      type="text"
                      value={signReason}
                      placeholder={tr("batch.reasonPlaceholder")}
                      onChange={(e) => setSignReason(e.target.value)}
                    />
                  </label>
                  <label className="frow">
                    <span>Location</span>
                    <input
                      type="text"
                      value={signLocation}
                      placeholder={tr("batch.optionalPlaceholder")}
                      onChange={(e) => setSignLocation(e.target.value)}
                    />
                  </label>
                  <label className="frow">
                    <span>Timestamp URL</span>
                    <input
                      type="text"
                      value={signTimestampUrl}
                      placeholder={tr("batch.tsaPlaceholder")}
                      onChange={(e) => setSignTimestampUrl(e.target.value)}
                    />
                  </label>
                  {configProblem && <p className="hint warn">{configProblem}</p>}
                  <p className="hint">
                    {canWriteFolder
                      ? "Writes an incrementally signed PDF copy of each chosen file into the output folder you pick next."
                      : "Downloads an incrementally signed PDF copy for each chosen file. Use a Chromium browser to save directly to a folder."}
                  </p>
                </>
              )}

              {kind === "security" && (
                <>
                  <label className="frow">
                    <span>Owner password</span>
                    <input
                      type="password"
                      value={secOwnerPassword}
                      aria-label={tr("batch.ownerPwdAria")}
                      onChange={(e) => setSecOwnerPassword(e.target.value)}
                    />
                  </label>
                  <p className="hint">Required. Grants full rights and enforces the permissions below.</p>
                  <label className="frow">
                    <span>Open password</span>
                    <input
                      type="password"
                      value={secUserPassword}
                      aria-label={tr("batch.openPwdAria")}
                      onChange={(e) => setSecUserPassword(e.target.value)}
                    />
                  </label>
                  <p className="hint">
                    {secUserPassword
                      ? "Anyone opening these files will be asked for this password."
                      : "Leave blank to open without a prompt while still enforcing restrictions."}
                  </p>
                  <p className="hint"><strong>Allowed in protected files</strong></p>
                  {SECURITY_PERMISSION_ROWS.map((r) => (
                    <label className="frow" key={r.cap}>
                      <span>{r.label}{r.note ? <><br /><small>{r.note}</small></> : null}</span>
                      <input
                        type="checkbox"
                        checked={secPerms[r.cap]}
                        aria-label={r.label}
                        onChange={() => setSecPerms((p) => ({ ...p, [r.cap]: !p[r.cap] }))}
                      />
                    </label>
                  ))}
                  {configProblem && <p className="hint warn">{configProblem}</p>}
                  <p className="hint">
                    Writes AES-256 encrypted copies; already-encrypted files are reported and skipped.
                  </p>
                </>
              )}

              {/**
                * ⚠⚠ **What the operation DOES, on one real file, before it runs
                * on forty.** The bytes on the right are the ones that would be
                * written — `previewOp` calls the same runner — so nothing here
                * can claim a turn that will not happen. It matters most for
                * exactly the case a batch is used for: rotation ADDS to each
                * page's existing `/Rotate`, so a mixed set lands at different
                * absolute angles, and only the real thing shows that.
                *
                * ⚠ One file at a time, chosen. Rendering forty is not a
                * preview, it is the batch.
                */}
              {canPreview && files.length > 0 && (
                <div className="batch-preview">
                  <div className="frow">
                    <span>Preview</span>
                    <Select
                      ariaLabel="File to preview"
                      value={previewFile}
                      onChange={(v: string) => { setPreviewFile(v); setPreviewPage(-1); }}
                      options={files.map((f) => ({ value: f, label: f.split(/[\\/]/).pop() ?? f }))}
                    />
                  </div>
                  {shotError ? (
                    <p className="hint warn">{shotError}</p>
                  ) : (
                    <>
                      <div className="batch-shots">
                        <figure>
                          <canvas ref={beforeRef} />
                          <figcaption className="hint">Before</figcaption>
                        </figure>
                        <figure>
                          <canvas ref={afterRef} />
                          {/* ⚠ Named for the OP, not "After": on a page the
                              range leaves alone the two sides are identical,
                              and "After" alone reads as a broken preview. */}
                          <figcaption className="hint">{shotBusy || drawing ? "Working…" : describeOp(op)}</figcaption>
                        </figure>
                      </div>
                      <div className="batch-pager">
                        <button
                          className="tool"
                          disabled={previewPage <= 0}
                          aria-label={tr("sb.prevPageAria")}
                          onClick={() => setPreviewPage((p) => Math.max(0, p - 1))}
                        >
                          ‹
                        </button>
                        <span className="hint">
                          Page {Math.max(0, previewPage) + 1} / {shotPages}
                        </span>
                        <button
                          className="tool"
                          disabled={previewPage >= shotPages - 1}
                          aria-label={tr("sb.nextPageAria")}
                          onClick={() => setPreviewPage((p) => Math.min(shotPages - 1, p + 1))}
                        >
                          ›
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/**
                * ⚠⚠ **NOT `describeOp(op)` for every kind.** Link, Compare,
                * Overlay and Slip Sheet have no `BatchOp` — the one built above
                * is a placeholder marked "unused" — so all four of these
                * dialogs read "Rotate every page 90°." above their Run button,
                * describing an operation none of them performs. Photographed in
                * all four. Their sentence is `RUN_SUMMARY`'s.
                */}
              {/**
                * ⚠⚠ **A refused batch does not get a sentence describing it.**
                * With `all` typed in the range, this line read "Draw the header
                * and footer on pages all." — a confident description of an
                * operation the dialog had already refused (`all` names no
                * page), directly under the red line saying so. Photographed.
                * It has read that way for Rotate and Stamp since they took a
                * range. The problem is stated ONCE, where the setting is; here
                * the line says only that the run is not possible yet.
                */}
              <p className="hint">
                <strong>
                  {rangeProblem || configProblem
                    ? "This batch cannot run as it is set up"
                    : ((RUN_SUMMARY as Record<string, string>)[kind] ?? describeOp(op))}
                  .
                </strong>{" "}
                {rangeProblem || configProblem
                  ? "Correct the setting marked above and Run becomes available."
                  : kind === "print" && printer
                  ? "The originals are never modified."
                  : canWriteFolder
                  ? "Results are written to a folder you choose next — the originals are never modified."
                  : "Results will download as separate PDF files — the originals are never modified. Use a Chromium browser to save directly to a folder."}
              </p>

              {running && (
                <div className="pnl-stack">
                  <p className="hint">
                    Processing {running.index + 1} of {running.total}: {running.name}
                  </p>
                  <div className="pnl-progress">
                    <div
                      className="pnl-progress-bar"
                      style={{
                        width: `${Math.min(100, Math.round(((running.index + 1) / Math.max(1, running.total)) * 100))}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {results && (
                <>
                  <p className="hint"><strong>{summary}</strong></p>
                  <ul className="pnl-list">
                    {results.map((r) => (
                      <li key={r.input}>
                        {/* ⚠ ✕ is for FAILURE only. A file that produced nothing
                            because there was nothing to produce — two identical
                            sheets — is not a failure, and marking it as one
                            teaches the user to distrust a clean run. */}
                        {r.error ? "✕" : r.outputs.length ? "✓" : "–"} {r.input}
                        {r.outputs.length > 1 ? ` → ${r.outputs.length} files` : ""}
                        {/* Never summarised away: a file that failed says why. */}
                        {r.error ? ` — ${r.error}` : r.note ? ` — ${r.note}` : ""}
                      </li>
                    ))}
                  </ul>
                  {kind === "slip" && slipQuantityDeltas && slipQuantityDeltas.length > 0 && (
                    <div className="pnl-section" data-testid="slipsheet-qty-delta">
                      <div className="pnl-subhead">Quantity Delta ({slipQuantityDeltas.length})</div>
                      <ul className="pnl-list">
                        {slipQuantityDeltas.slice(0, 12).map((d) => (
                          <li key={d.key}>
                            {d.subject} ({d.metric}): {d.beforeQty} → {d.afterQty} {d.unit} ({d.delta >= 0 ? "+" : ""}{d.delta}, {d.status})
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          {running && onCancelRun ? (
            <button
              type="button"
              className="tool"
              data-testid="batch-cancel-run"
              onClick={onCancelRun}
            >
              {tr("dlg.macro.cancelRun")}
            </button>
          ) : null}
          <button className="tool" onClick={onClose}>
            {running ? tr("batch.minimize") : results ? tr("batch.close") : tr("batch.cancel")}
          </button>
          <button
            className="btn"
            onClick={() =>
              kind === "slip"
                ? onRunSlip?.({
                    matchBy: slipMatchBy,
                    keepSuperseded: slipKeepSuperseded,
                    preserveMarkups: slipPreserveMarkups,
                    autoCloudDiffs: slipAutoCloud,
                    flagOverlappingMarkups: slipAutoCloud && slipFlagConflicts,
                  })
                : kind === "link"
                  ? onRunLink?.()
                  : kind === "compare"
                    ? onRunCompare?.({
                        sensitivity: compareSensitivity,
                        autoAlign: compareAutoAlign,
                        suffix: compareSuffix.trim() || "_compared",
                      })
                    : kind === "overlay"
                      ? onRunOverlay?.({ name: overlayName.trim() || undefined })
                      : kind === "ocr"
                        ? onRunOcr?.({ lang: ocrLang, dpi: Number(ocrDpi) || 300, deskew: ocrDeskew })
                        : kind === "sign"
                          ? onRunSign?.({
                              id: signId,
                              passphrase: signPassphrase,
                              name: signName.trim(),
                              reason: signReason.trim(),
                              location: signLocation.trim(),
                              timestampUrl: signTimestampUrl.trim(),
                              certify: signCertify,
                            })
                          : kind === "security"
                            ? onRunSecurity?.({
                                ownerPassword: secOwnerPassword,
                                userPassword: secUserPassword,
                                permissions: secPerms,
                              })
                            : onRun(op)
            }
            disabled={!canRun}
            title={
              running
                ? "Batch run in progress…"
                : !available
                  ? "Batch operations require the desktop app"
                  : files.length === 0
                    ? "Choose PDFs first"
                    : twoGroup && replacements.length === 0
                      ? "Choose matching files first"
                      : rangeProblem ?? configProblem ?? undefined
            }
          >
            {running ? tr("batch.running") : tr("batch.run")}
          </button>
        </footer>
      </div>
    </div>
  );
}
