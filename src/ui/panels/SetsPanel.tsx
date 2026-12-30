import { useMemo, useRef, useState } from "react";
import { useT } from "../useT";
import { PanelTitle } from "./PanelTitle";
import { describeCopiedMarkups, describePlan, planRevisionCopy, revisionCopyNotes } from "../../engine/sets/revisionCopy";
import { unflattenable } from "../../engine/flatten/flatten";
import { useFlattenStore } from "../../state/flattenStore";
import { newId } from "../../engine/scene/markup";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import {
  STANDARD_TAGS,
  addTag,
  enableAuto,
  moveTag,
  removeTag,
  tagValues,
  type StandardTag,
  type TagType,
  parseSheetNumber,
} from "../../engine/sets/tags";
import { stackByOptions, type RevisionStackBy } from "../../engine/sets/revisions";

/** §1235's field names, in the panel's words. */
const STACK_BY_LABEL: Record<RevisionStackBy, string> = {
  fileName: "File Name",
  pageLabel: "Page Label",
  pageIndex: "Page Index",
};
import {
  UNCATEGORIZED,
  groupByCategory,
  type CategorizeBy,
  type CategoryMode,
} from "../../engine/sets/categories";
import {
  analyseRevisions,
  latestRevisions,
  previousRevisions,
  visibleEntries,
  type PreviousRevisionDisplay,
  type RevisionFilter,
} from "../../engine/sets/revisions";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useSetsStore } from "../../state/setsStore";
import { useSearchStore } from "../../state/searchStore";
import { useLinksStore } from "../../state/linksStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { resolveAssemblies } from "../../engine/measure/assemblies";
import { readMarkupsPayload } from "../../engine/export/pdf/payload";
import {
  buildSetBidSummaryPdf,
  buildSetBidSummaryXlsx,
  computeSetBidSummary,
  type SetBidSheetInput,
} from "../../engine/sets/setBidSummary";
import { pushSetBidSummaryToSequence } from "../../engine/sets/setSequencePush";
import {
  buildSetMaster5dRollup,
  buildSetMaster5dXlsx,
  type SetMasterDocInput,
} from "../../engine/sets/setMaster5dWorkbook";
import {
  defaultSequenceServerUrl,
  loadStoredSequenceTarget,
  tokenForSequenceServer,
} from "../SendToSequenceDialog";
import {
  entryLabel,
  parseSet,
  serializeSet,
  SET_EXTENSION,
  type SetEntry,
  type SetSortBy,
  type SetSortOrder,
} from "../../engine/sets/sets";
import { pickSaveAnyFile, pickSavePdf, pickTextFile, readFileBytes, saveTextViaPicker, writeFileBytes } from "../../ipc/commands";
import { collateSet, describeCollation } from "../../engine/sets/printSet";
import { readSetEntrySource } from "../../engine/print/printRun";
import { packageSet, packageSources } from "../../engine/sets/publish";
import {
  DRAWING_LOG_META,
  serializeDrawingLog,
  type DrawingLogFormat,
} from "../../engine/sets/drawingLog";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import { Select } from "../common/Select";
import { Toggle } from "../common/Toggle";
import { useShell } from "../shell/ShellContext";
import { confirmAction } from "../../state/confirmStore";
import { describeSupersedeRun, planSupersedeStamps, runSupersedeTargets, stampSupersededPages } from "../../engine/sets/supersede";
import {
  formatPreindexStatus,
  startBackgroundSetPreindex,
  type SetPreindexHandle,
  type SetPreindexProgress,
} from "../../engine/search/setPreindex";
import { autoTagOpenSetEntries } from "../../engine/sets/batchAutoTag";
import type { SearchTarget } from "../../engine/search/textSearch";
import { useEffect } from "react";

/**
 * Sets panel (Feature_list.md §1155-1309) — **phase 1**.
 *
 * A Set is a collection of documents read as one, in a chosen order, **without
 * merging them** (§1156). This panel is the Sets menu (§1168-1196), the sort
 * options (§1203-1228), Show/Hide Thumbnails (§1308), and Search Set (§1306).
 *
 * Revisions (§1230-1256), Categories (§1257-1279) and Tags (§1281-1301) are all
 * live, as is **Publish ▸ Export Drawing Log** (§1192).
 *
 * **Publish is complete as of 2026-08-06**: Combine (§1188) writes one PDF with
 * the sheets in Set order, Package (§1190) writes a PDF Portfolio keeping each
 * source document whole, and Print Set (§1194) ships.
 *
 * ⚠ Combine collates through **`printSet.ts`'s `collateSet`** — the same
 * function Print Set uses — rather than owning a combiner. A `combineSet` was
 * written in `sets/publish.ts` and deleted the same day as a near-duplicate;
 * that file's header records why the C1 guard did not catch it.
 */
const SORT_BY: { id: SetSortBy; label: string }[] = [
  { id: "pageLabel", label: "Page Label Only" },
  { id: "fileNameThenLabel", label: "File Name, Page Label" },
  { id: "fileNameThenIndex", label: "File Name, Page Index" },
  { id: "manual", label: "Manual (as arranged)" },
];

const SORT_ORDER: { id: SetSortOrder; label: string }[] = [
  { id: "alphabeticAscending", label: "Alphabetic Ascending" },
  { id: "alphabeticDescending", label: "Alphabetic Descending" },
  { id: "alphanumericAscending", label: "Alphanumeric Ascending" },
  { id: "alphanumericDescending", label: "Alphanumeric Descending" },
];

export function SetsPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const shell = useShell();
  const documents = useDocumentsStore((s) => s.documents);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const { set, cursor, dirty } = useSetsStore();
  const [showOptions, setShowOptions] = useState(false);
  const [filter, setFilter] = useState("");
  const [disciplineFilter, setDisciplineFilter] = useState("");
  // §1208's precondition and §1235's available fields, both taken from the
  // engine's own rules rather than restated here — a second copy of either
  // would let the control and the behaviour drift apart.
  const hasSheetNumberTag = !!set?.options.tags.tags.some((t) => t.standard === "sheetNumber");
  const stackByChoices = stackByOptions(set?.options.sortBy ?? "manual");
  const store = useSetsStore;
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** Row context menu: viewport position + the FLAT entry index it opened on. */
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; index: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * A success line for Publish, dismissed by clicking it like `error` is.
   *
   * ⚠ Separate from `error` on purpose. Both Combine and Package can succeed
   * while dropping sheets, and "Combined 40 of 43 sheets · 3 superseded" has to
   * be readable as a RESULT rather than as a failure — showing it in the error
   * slot would train the user to dismiss the count that matters.
   */
  const [notice, setNotice] = useState<string | null>(null);
  /** §1281-1301 — the custom tag being composed, before it is added. */
  const [newTagName, setNewTagName] = useState("");
  const [newTagType, setNewTagType] = useState<TagType>("text");
  const [preindexState, setPreindexState] = useState<SetPreindexProgress>({
    status: "idle",
    indexed: 0,
    total: 0,
    newlyIndexed: 0,
    elapsedMs: 0,
  });
  const preindexHandleRef = useRef<SetPreindexHandle | null>(null);

  useEffect(() => {
    return () => {
      preindexHandleRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    preindexHandleRef.current?.cancel();
    preindexHandleRef.current = null;
    setPreindexState({ status: "idle", indexed: 0, total: 0, newlyIndexed: 0, elapsedMs: 0 });
  }, [set?.name]);

  /** The Set in its sorted order — the FULL list, before revision filtering.
   *  Select Previous still has to reach a sheet that Hide took off the list. */
  const sorted = useMemo(() => store.getState().ordered(), [set, store]);

  /** Add every page of the active document (§1302 Add Files to Set). */
  const addActiveDoc = () => {
    const doc = documents.find((d) => d.id === activeDocId);
    if (!doc) return;
    if (!set) store.getState().newSet(doc.name.replace(/\.pdf$/i, "") + " Set");
    const added: SetEntry[] = Array.from({ length: doc.pageCount }, (_, i) => ({
      docId: doc.id,
      path: doc.path,
      fileName: doc.name,
      pageIndex: i,
      pageLabel: resolvePageLabel(doc.id, i, null) ?? String(i + 1),
    }));
    store.getState().addEntries(added);
  };

  /** Jump to an entry — the Set's own navigation (§1162). */
  const goTo = (e: SetEntry, i: number) => {
    store.getState().setCursor(i);
    if (!e.docId) {
      setError(`${e.fileName} isn't open. Open it to view this sheet.`);
      return;
    }
    useDocumentsStore.getState().setActiveDoc(e.docId);
    useDocumentsStore.getState().setCurrentPage(e.docId, e.pageIndex);
  };

  const saveSet = async (saveAs: boolean) => {
    const s = store.getState().set;
    if (!s) return;
    const name = `${s.name}.${SET_EXTENSION}`;
    const path = await saveTextViaPicker(
      name,
      SET_EXTENSION,
      serializeSet(s),
      "application/json",
    );
    if (path !== null || !saveAs)
      store
        .getState()
        .markSaved(typeof path === "string" ? path : (s.path ?? name));
  };

  /**
   * §1192 — write the Set's drawing log.
   *
   * ⚠ Built from the Set's ENTRIES, not from the rows this panel is showing.
   * The panel hides superseded sheets under the default revision filter; a log
   * that inherited that would answer "what is current" while looking like it
   * answered "what exists", which is the one thing a log must not do.
   */
  const exportDrawingLog = async (format: DrawingLogFormat) => {
    const s = store.getState().set;
    if (!s?.entries.length) return;
    const meta = DRAWING_LOG_META[format];
    await saveTextViaPicker(
      `${s.name} Drawing Log.${meta.extension}`,
      meta.extension,
      serializeDrawingLog(s, format),
      meta.mime,
    );
  };

  /**
   * §1188 Publish ▸ Combine — the Set as ONE PDF.
   *
   * ⚠⚠ Collated through **`collateSet`**, the same function Print Set uses. It
   * is not re-implemented here: a second combiner would be the "two export
   * paths reasoning separately about one artifact" failure this branch has hit
   * four times, and one was in fact written and deleted on 2026-08-06 (see
   * `sets/publish.ts`).
   *
   * ⚠ `includeSuperseded: true`, the OPPOSITE of Print Set's default and
   * deliberately so. Print excludes them because paper is spent and a stack is
   * what somebody builds from; a combined PDF is an archive of the Set as it
   * stands, and a digital file that silently dropped sheets would be the more
   * dangerous default. Whatever is dropped is still reported.
   */
  const combineToPdf = async () => {
    const s = store.getState().set;
    if (!s?.entries.length) return;
    try {
      setError(null);
      setNotice(null);
      const r = await collateSet(s, readSetEntrySource, { includeSuperseded: true });
      if (!r.printed.length) {
        setError(`Nothing in this Set could be combined (${describeCollation(r)}).`);
        return;
      }
      const target = await pickSavePdf(`${s.name}.pdf`);
      if (!target) return;
      await writeFileBytes(target, r.bytes);
      // ⚠ The count is surfaced even on success: "40 of 43" is the sentence
      // that makes a partial result safe to have.
      setNotice(`Combined ${describeCollation(r)} to ${target}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /**
   * §1190 Publish ▸ Package — a PDF Portfolio holding each source file whole.
   *
   * ⚠ The source list comes from **`packageSources`**, which orders by the Set
   * and deduplicates by source — the same function `set.package` uses. This
   * panel deduplicated over `set.entries` itself and so put the cover page in
   * the order the files were ADDED; see that function for the drive that found
   * it.
   */
  const packageToPortfolio = async () => {
    const s = store.getState().set;
    if (!s?.entries.length) return;
    try {
      setError(null);
      setNotice(null);
      const files: { fileName: string; bytes: Uint8Array }[] = [];
      const unreadable: string[] = [];
      for (const e of packageSources(s)) {
        const bytes = await readSetEntrySource(e);
        if (bytes) files.push({ fileName: e.fileName, bytes });
        else unreadable.push(e.fileName);
      }
      if (!files.length) {
        setError("None of this Set's source files could be read.");
        return;
      }
      const r = await packageSet(files, { title: s.name });
      const target = await pickSavePdf(`${s.name} — portfolio.pdf`);
      if (!target) return;
      await writeFileBytes(target, r.bytes);
      const lost = unreadable.length + r.skipped.length;
      setNotice(
        `Packaged ${r.fileCount} document${r.fileCount === 1 ? "" : "s"} to ${target}` +
          (lost ? ` — ${lost} could not be read.` : "."),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const openSetFile = async () => {
    const raw = await pickTextFile(`.${SET_EXTENSION},application/json`);
    if (!raw) return;
    const parsed = parseSet(raw, `set-${Date.now()}`, null);
    if (!parsed) {
      setError("That isn't a Set file.");
      return;
    }
    // Re-link entries to any matching document that happens to be open.
    parsed.entries = parsed.entries.map((e) => ({
      ...e,
      docId:
        documents.find((d) => d.path === e.path || d.name === e.fileName)?.id ??
        null,
    }));
    store.getState().openSet(parsed);
  };

  /** §1306 — Search Set opens Search with Current Set selected. */
  const searchSet = () => {
    useSearchStore.getState().setScope("set");
    if (!shell.isPanelOpen("search")) shell.togglePanel("search");
  };

  const buildCurrentSetBidSummary = async () => {
    const s = store.getState().set;
    if (!s?.entries.length) return null;
    const supersededSet = new Set(previousRevisions(sorted, revInfo));
    const payloadCache = new Map<string, Awaited<ReturnType<typeof readMarkupsPayload>>>();
    const sheetInputs: SetBidSheetInput[] = [];
    for (const e of sorted) {
      let markups = e.docId ? sceneOf(useSceneStore.getState(), e.docId).markups : undefined;
      let calibration = e.docId ? useCalibrationStore.getState().ofDoc(e.docId) : null;
      if (!markups) {
        const key = e.path ?? e.fileName;
        if (!payloadCache.has(key)) {
          try {
            const bytes = await readSetEntrySource(e);
            payloadCache.set(key, bytes ? await readMarkupsPayload(bytes) : null);
          } catch {
            payloadCache.set(key, null);
          }
        }
        const loaded = payloadCache.get(key);
        markups = loaded?.markups ?? [];
        calibration = loaded?.calibration ?? null;
      }
      sheetInputs.push({
        fileName: e.fileName,
        sheetLabel: entryLabel(e, s.options.show),
        pageIndex: e.pageIndex,
        isSuperseded: supersededSet.has(e),
        markups,
        calibration,
      });
    }
    const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
    return computeSetBidSummary({ setName: s.name, sheets: sheetInputs, assemblies });
  };

  const exportBidSummaryXlsx = async () => {
    const s = store.getState().set;
    if (!s?.entries.length) return;
    try {
      setError(null);
      setNotice(null);
      const summary = await buildCurrentSetBidSummary();
      if (!summary) return;
      const bytes = buildSetBidSummaryXlsx(summary);
      const target = await pickSaveAnyFile(`${s.name} — Bid Summary.xlsx`);
      if (!target) return;
      await writeFileBytes(
        target,
        bytes,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      setNotice(
        `Exported Bid Summary (${summary.sheetCount} sheets, $${summary.totalEstimatedCost.toFixed(2)}) to ${target}.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportBidCoverPdf = async () => {
    const s = store.getState().set;
    if (!s?.entries.length) return;
    try {
      setError(null);
      setNotice(null);
      const summary = await buildCurrentSetBidSummary();
      if (!summary) return;
      const bytes = await buildSetBidSummaryPdf(summary);
      const target = await pickSavePdf(`${s.name} — Bid Cover.pdf`);
      if (!target) return;
      await writeFileBytes(target, bytes);
      setNotice(`Exported Set Bid Cover (${summary.sheetCount} sheets) to ${target}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const pushBidToSequence = async () => {
    const s = store.getState().set;
    if (!s?.entries.length) return;
    try {
      setError(null);
      setNotice(null);
      const target = loadStoredSequenceTarget();
      const serverUrl = target.serverUrl.trim() || defaultSequenceServerUrl();
      if (!target.roomId.trim() || !target.sheetId.trim()) {
        setError("Configure an Amalgative Sequence Room ID and Sheet ID in Collaboration or Send to Sequence before pushing.");
        return;
      }
      const summary = await buildCurrentSetBidSummary();
      if (!summary) return;
      const token = tokenForSequenceServer(serverUrl);
      const res = await pushSetBidSummaryToSequence({
        serverUrl,
        token,
        roomId: target.roomId,
        sheetId: target.sheetId,
        summary,
        atomicUpsert: true,
      });
      setNotice(`Pushed ${res.pushed} Set Bid row${res.pushed === 1 ? "" : "s"} to Sequence sheet ${target.sheetId}${res.mode ? ` (${res.mode})` : ""}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const exportSetMaster5d6dXlsx = async () => {
    const s = store.getState().set;
    if (!s?.entries.length) return;
    try {
      setError(null);
      setNotice(null);
      const supersededSet = new Set(previousRevisions(sorted, revInfo));
      const payloadCache = new Map<string, Awaited<ReturnType<typeof readMarkupsPayload>>>();
      const byFile = new Map<string, SetMasterDocInput>();
      for (const e of sorted) {
        const key = e.docId ?? e.path ?? e.fileName;
        let markups = e.docId ? sceneOf(useSceneStore.getState(), e.docId).markups : undefined;
        let calibration = e.docId ? useCalibrationStore.getState().ofDoc(e.docId) : null;
        if (!markups) {
          const pKey = e.path ?? e.fileName;
          if (!payloadCache.has(pKey)) {
            try {
              const bytes = await readSetEntrySource(e);
              payloadCache.set(pKey, bytes ? await readMarkupsPayload(bytes) : null);
            } catch {
              payloadCache.set(pKey, null);
            }
          }
          const loaded = payloadCache.get(pKey);
          markups = loaded?.markups ?? [];
          calibration = loaded?.calibration ?? null;
        }
        const cur = byFile.get(key) ?? {
          docId: key,
          docName: e.fileName,
          markups: [],
          calibration,
          spaces: [],
          supersededPages: new Set<number>(),
        };
        if (supersededSet.has(e)) {
          (cur.supersededPages as Set<number>).add(e.pageIndex);
        } else {
          const pageMarkups = markups.filter((m) => m.page === e.pageIndex);
          cur.markups = [...cur.markups, ...pageMarkups];
        }
        byFile.set(key, cur);
      }
      const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
      const master = buildSetMaster5dRollup({
        setName: s.name,
        docs: [...byFile.values()],
        assemblies,
      });
      const bytes = buildSetMaster5dXlsx(master);
      const target = await pickSaveAnyFile(`${s.name} — Master 5D-6D.xlsx`);
      if (!target) return;
      await writeFileBytes(
        target,
        bytes,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      );
      setNotice(
        `Exported Set Master 5D/6D (${master.docCount} PDFs, $${master.schedule.totalScheduledValue.toFixed(2)}, ${master.carbon.totalTCo2e.toFixed(2)} tCO2e) to ${target}.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const bgMenu = usePanelMenu();

  /**
   * The Sets menu — the toolbar's "…" button, and the panel's BACKGROUND.
   *
   * ⚠ One array, not a background subset of it. Every item here is set-scoped
   * rather than row-scoped, which is what makes the whole list the right answer
   * for a right-click on the space around the rows; picking a few of them would
   * be a second, quieter definition of "what this panel does" that nothing keeps
   * in step with this one.
   */
  const menuItems = (): ContextMenuItem[] => [
    { label: "New Set", onClick: () => store.getState().newSet() },
    { label: "Open Set…", onClick: () => void openSetFile() },
    {
      label: "Close Set",
      onClick: () => store.getState().closeSet(),
      disabled: !set,
    },
    {
      label: "Save Set",
      onClick: () => void saveSet(false),
      disabled: !set,
      separatorBefore: true,
    },
    {
      label: "Save Set As…",
      onClick: () => void saveSet(true),
      disabled: !set,
    },
    {
      label: "Add Open Document",
      onClick: addActiveDoc,
      disabled: !activeDocId,
      separatorBefore: true,
    },
    { label: "Search Set", onClick: searchSet, disabled: !set?.entries.length },
    {
      label: "Auto-Link Set…",
      onClick: () => {
        useLinksStore.getState().setPendingAutoLink({ scope: "set" });
        if (!shell.isPanelOpen("links")) shell.togglePanel("links");
      },
      disabled: !set?.entries.length,
    },
    {
      // §1182/§1184 define these as SELECTIONS, but the panel has a single
      // cursor and no multi-select — so they navigate, and are labelled as
      // navigation rather than claiming a selection that doesn't exist.
      // §1182: "Pages that have no revisions are also selected."
      label: `Go to latest revision (${latestRevisions(sorted, revInfo).length})`,
      onClick: () => {
        const first = latestRevisions(sorted, revInfo)[0];
        if (first) goTo(first, sorted.indexOf(first));
      },
      disabled: !set || revInfo.size === 0,
      separatorBefore: true,
    },
    {
      label: "Carry markups forward…",
      onClick: () => void carryForward(),
      disabled: !set || (!set.options.revisionCopy.copyMarkups && !set.options.revisionCopy.stampSuperseded),
    },
    {
      // §1184: "Pages that have no revisions are not selected."
      label: `Go to previous revision (${previousRevisions(sorted, revInfo).length})`,
      onClick: () => {
        const first = previousRevisions(sorted, revInfo)[0];
        if (first) goTo(first, sorted.indexOf(first));
      },
      disabled: !set || previousRevisions(sorted, revInfo).length === 0,
    },
    {
      // §1192 — the register that travels with the set. Superseded sheets are
      // INCLUDED and marked, which is why this reads the Set's entries rather
      // than the filtered rows this panel is showing.
      label: "Publish ▸ Export Drawing Log (CSV)…",
      separatorBefore: true,
      onClick: () => void exportDrawingLog("csv"),
      disabled: !set?.entries.length,
    },
    {
      label: "Publish ▸ Export Drawing Log (Markdown)…",
      onClick: () => void exportDrawingLog("markdown"),
      disabled: !set?.entries.length,
    },
    {
      // §1188 — one PDF, sheets in Set order, via the same collator as Print.
      label: "Publish ▸ Combine to one PDF…",
      onClick: () => void combineToPdf(),
      disabled: !set?.entries.length,
    },
    {
      // §1190 — a PDF Portfolio; each source document stays whole.
      label: "Publish ▸ Package as Portfolio…",
      onClick: () => void packageToPortfolio(),
      disabled: !set?.entries.length,
    },
    uiItem(
      "Publish ▸ Export Set Bid Summary (.xlsx)…",
      "reads open Set documents and assembly pricing to build a multi-sheet .xlsx workbook via a save picker and reports totals in the Sets panel notice",
      () => void exportBidSummaryXlsx(),
      { disabled: !set?.entries.length },
    ),
    uiItem(
      "Publish ▸ Export Set Master 5D/6D (.xlsx)…",
      "aggregates active Set documents into a 4-tab 5D SOV and 6D UNIFORMAT II Embodied Carbon .xlsx workbook via a save picker",
      () => void exportSetMaster5d6dXlsx(),
      { disabled: !set?.entries.length },
    ),
    uiItem(
      "Publish ▸ Export Set Bid Cover (.pdf)…",
      "aggregates active Set sheets and assembly BOM into a standalone PDF cover sheet via a save picker and reports status in the Sets panel notice",
      () => void exportBidCoverPdf(),
      { disabled: !set?.entries.length },
    ),
    uiItem(
      "Publish ▸ Push Set Bid to Sequence…",
      "reads open Set documents and saved Sequence target metadata to push BOM rows via MCP and reports results inside the Sets panel notice",
      () => void pushBidToSequence(),
      { disabled: !set?.entries.length },
    ),
    {
      // §1194. ⚠⚠ Superseded sheets are EXCLUDED by default — the OPPOSITE of
      // the Drawing Log above, and deliberately so: a log records what exists,
      // a printed set is what somebody BUILDS FROM, and paper carries no
      // revision filter to switch back on. What was left out is reported.
      label: "Print Set…",
      onClick: () => shell.printSet(),
      disabled: !set?.entries.length,
    },
  ];

  const revOpts = set?.options.revisions;
  // §1230-1247 — analysed from the file names, then applied to what the list
  // shows. `sorted` stays the full set so Select Previous can still reach a
  // superseded sheet that Hide took off the list.
  const revInfo = useMemo(
    () => (set && revOpts ? analyseRevisions(sorted, revOpts) : new Map()),
    [set, sorted, revOpts],
  );
  const entries = useMemo(
    () => (set && revOpts ? visibleEntries(sorted, revInfo, revOpts) : sorted),
    [set, sorted, revInfo, revOpts],
  );

  /**
   * Row menu — the ROADMAP's right-click convention, Bookmarks is the worked
   * example. Baseline order: primary action · CRUD · panel-specific.
   *
   * ⚠ Distinct from `menuItems` above, which is the PANEL menu (New Set, Save
   * Set, Publish). Those act on the Set; these act on one sheet in it, and
   * merging them would put "Close Set" one slip away from "Remove from Set".
   *
   * ⚠ Every item calls the SAME handler the row's own control calls — `goTo`
   * and `removeEntry`, both keyed off the FLAT index `i`, which is the thing the
   * row rendering already warns about: a per-group index moves the wrong sheet.
   *
   * ⚠ No Move Up/Down. The order is `sortBy`, and with a non-manual sort a
   * nudge would be silently undone by the next re-sort. The Set options are
   * where order is decided; a disabled pair here would just be decoration.
   */
  const rowMenuItems = (e: SetEntry, i: number): ContextMenuItem[] => [
    {
      label: "Go to sheet",
      onClick: () => goTo(e, i),
      // ⚠ An entry whose file is not open cannot be navigated to. The row
      // already says so in its title; the menu must not offer it anyway.
      disabled: !e.docId,
    },
    { label: "Remove from Set", separatorBefore: true, onClick: () => store.getState().removeEntry(i) },
  ];

  /**
   * §1249-1255 — carry markups from the previously-current revision onto the
   * newest, and list what was superseded.
   *
   * Planned first, confirmed, then applied: the plan says exactly how many
   * markups land on how many sheets and what it skipped, because "nothing
   * happened" and "the source file wasn't open" look identical otherwise.
   */
  const carryForward = async () => {
    if (!set) return;
    const flattenState = useFlattenStore.getState();
    const canUnflatten = (e: SetEntry) => !!e.docId && unflattenable(flattenState.ofDoc(e.docId)) !== null;
    const scenes = useSceneStore.getState();
    let plan = planRevisionCopy(
      sorted,
      revInfo,
      set.options.revisionCopy,
      (e) => (e.docId ? sceneOf(scenes, e.docId).markups : []),
      newId,
      canUnflatten,
    );
    if (!plan.steps.length && !plan.supersede.length && !plan.unflattenSources.length) {
      setError(plan.skipped[0]?.reason ?? "Nothing to carry forward.");
      return;
    }
    if (!(await confirmAction({ message: `${describePlan(plan)}. Apply?`, confirmLabel: "Apply" }))) return;

    let unflattenedDocs = 0;
    if (plan.unflattenSources.length > 0) {
      const { unflattenDocument } = await import("../../engine/flatten/flattenRun");
      for (const src of plan.unflattenSources) {
        if (!src.docId) continue;
        const restored = await unflattenDocument(src.docId);
        if (restored !== null) unflattenedDocs++;
      }
    }

    const freshScenes = useSceneStore.getState();
    if (unflattenedDocs > 0) {
      plan = planRevisionCopy(
        sorted,
        revInfo,
        { ...set.options.revisionCopy, unflattenBefore: false },
        (e) => (e.docId ? sceneOf(freshScenes, e.docId).markups : []),
        newId,
      );
    }

    for (const step of plan.steps) {
      if (step.to.docId) freshScenes.insertMarkups(step.to.docId, step.markups);
    }

    let flattenedDocs = 0;
    if (plan.flattenTargets.length > 0) {
      const { flattenDocument } = await import("../../engine/flatten/flattenRun");
      for (const tgt of plan.flattenTargets) {
        if (!tgt.docId) continue;
        const r = await flattenDocument(tgt.docId, { kind: "all" }, true);
        if (r && r.flattened > 0) flattenedDocs++;
      }
    }

    const stamped = await runSupersedeStamps(plan.supersede);
    /**
     * ⚠⚠ **`setNotice`, not `setError`.** ✅ Measured on `:97`: the first real
     * §1255 run reported *"3 superseded sheets stamped into copies"* in the DANGER
     * colour, because this handler has always reported its success through
     * `setError`. That is the exact inversion `BatchFileResult.note` was added to
     * prevent — a clean run rendered as a failure trains the user to distrust it.
     * The failure path below still uses `setError`, which is what it is for.
     *
     * ⚠ And the sentence is built from what was DONE (`describeCopiedMarkups` +
     * the stamp run), never from the plan: `describePlan` is the promise shown in
     * the confirmation, and printing it afterwards beside the outcome read as
     * "3 sheet(s) stamped Superseded 3 superseded sheets stamped into copies."
     */
    const parts: (string | null)[] = [
      unflattenedDocs > 0 ? `Unflattened ${unflattenedDocs} previous document${unflattenedDocs === 1 ? "" : "s"}.` : null,
      describeCopiedMarkups(plan),
      flattenedDocs > 0 ? `Flattened ${flattenedDocs} current document${flattenedDocs === 1 ? "" : "s"}.` : null,
      stamped,
    ];
    const done = parts.filter(Boolean).join(" ");
    const skips = plan.skipped.length
      ? ` ${plan.skipped.length} skipped: ${plan.skipped[0].sheet} — ${plan.skipped[0].reason}`
      : "";
    setNotice((done || "Nothing changed.") + skips);
  };

  /**
   * §1255 — write the stamped copies (defect 23, the writer that was missing).
   *
   * ⚠⚠ For two sessions `plan.supersede` was read only for its `.length`, so the
   * panel said *"3 sheet(s) stamped Superseded"* and stamped nothing. The plan was
   * right the whole time; nothing called a writer, because there wasn't one.
   *
   * ⚠ Copies alongside, originals untouched, and a copy that already exists is
   * LEFT ALONE (the owner, 2026-08-13): a Set re-reads its revisions whenever files are
   * added, so this runs more than once, and re-stamping would rewrite a file the
   * user may have issued since. Existence is probed by reading — there is no
   * `exists` in the IPC surface, and a read that fails is the same answer.
   */
  const runSupersedeStamps = async (supersede: readonly SetEntry[]): Promise<string | null> => {
    if (!supersede.length) return null;
    // ⚠ The loop itself lives in the engine (`runSupersedeTargets`) so it can be
    // measured against a fake disk. It was a dozen lines here, source-scanned,
    // and defect 36 hid in the one branch only a SECOND run reaches.
    const { sheets, existing, repoints, skipped } = await runSupersedeTargets(
      planSupersedeStamps(supersede),
      { read: readFileBytes, write: writeFileBytes },
      stampSupersededPages,
    );
    if (repoints.length) useSetsStore.getState().repointEntries(repoints);
    const line = describeSupersedeRun(sheets, existing, skipped);
    return skipped.length && line ? `${line} ${skipped[0].sheet}: ${skipped[0].reason}` : line;
  };

  const tagOpts = set?.options.tags;
  // §1281-1301 — the enabled tags' values per sheet, shown as the row's second
  // line. Computed over the FULL ordered list because §1296's revision is a
  // sheet's position among its namesakes, which a filtered list would renumber.
  const tagText = useMemo(() => {
    const m = new Map<SetEntry, string>();
    if (!set || !tagOpts) return m;
    for (const e of sorted) {
      const v = tagValues(e, tagOpts, sorted);
      const parts = tagOpts.tags
        .map((t) => v[t.id])
        .filter((x): x is string => !!x && x.trim().length > 0);
      if (parts.length) m.set(e, parts.join(" · "));
    }
    return m;
  }, [set, sorted, tagOpts]);

  const catOpts = set?.options.categories;
  // §1257-1279 — grouped for display only; `entries` stays the flat list so the
  // cursor index and every existing action keep meaning the same thing.
  const groups = useMemo(
    () =>
      set && catOpts
        ? groupByCategory(entries, catOpts)
        : [{ category: null, label: "", entries }],
    [set, entries, catOpts],
  );

  const show = set?.options.show ?? {
    fileNames: true,
    pageLabels: true,
    sheetNames: false,
    sheetNumbers: true,
  };

  const availableDisciplines = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entries) {
      const disc = parseSheetNumber(e.pageLabel)?.discipline;
      if (disc) counts.set(disc, (counts.get(disc) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [entries]);

  const q = filter.trim().toLowerCase();
  const filteredGroups = useMemo(() => {
    if (!q && !disciplineFilter) return groups;
    return groups
      .map((g) => ({
        ...g,
        entries: g.entries.filter((e) => {
          if (disciplineFilter && parseSheetNumber(e.pageLabel)?.discipline !== disciplineFilter) return false;
          if (!q) return true;
          const label = entryLabel(e, show).toLowerCase();
          const tag = (tagText.get(e) ?? "").toLowerCase();
          return label.includes(q) || e.fileName.toLowerCase().includes(q) || tag.includes(q);
        }),
      }))
      .filter((g) => g.entries.length > 0);
  }, [groups, q, disciplineFilter, show, tagText]);

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span
          className="pnl-title"
          title={set ? `${set.name}${dirty ? " (unsaved)" : ""}` : "Sets"}
        >
          {set ? `${set.name}${dirty ? " •" : ""}` : <PanelTitle id="panel.sets" />}
        </span>
        <span className="pnl-count">{entries.length}</span>
      </div>

      <div className="pnl-toolbar">
        <button
          className="tool"
          onClick={(e) => setMenu({ x: e.clientX, y: e.clientY })}
          title="Sets menu"
        >
          Sets ▾
        </button>
        <button
          className="tool"
          onClick={addActiveDoc}
          disabled={!activeDocId}
          title="Add the active document's pages"
        >
          Add
        </button>
        <button
          className="tool"
          onClick={searchSet}
          disabled={!set?.entries.length}
          title="Search every document in this Set"
        >
          Search
        </button>
        <button
          type="button"
          className="tool"
          data-testid="sets-preindex-btn"
          disabled={!sorted.some((e) => Boolean(e.docId))}
          title="Pre-index open sheets in this Set in the background for instant repeat search"
          onClick={() => {
            if (preindexState.status === "indexing") {
              preindexHandleRef.current?.cancel();
              return;
            }
            const byDoc = new Map<string, Set<number>>();
            for (const e of sorted) {
              if (!e.docId) continue;
              let pages = byDoc.get(e.docId);
              if (!pages) {
                pages = new Set<number>();
                byDoc.set(e.docId, pages);
              }
              pages.add(e.pageIndex);
            }
            const targets: SearchTarget[] = [...byDoc.entries()].map(([docId, pages]) => ({
              docId,
              pages: [...pages].sort((a, b) => a - b),
            }));
            if (targets.length === 0) return;
            preindexHandleRef.current?.cancel();
            preindexHandleRef.current = startBackgroundSetPreindex(targets, (p) => setPreindexState(p));
          }}
        >
          {preindexState.status === "indexing" ? "Stop" : "Pre-Index"}
        </button>
      </div>
      {preindexState.status !== "idle" && (
        <div className="pnl-toolbar">
          <span className="hint" role="status" aria-live="polite" data-testid="sets-preindex-status">
            {formatPreindexStatus(preindexState)}
          </span>
        </div>
      )}

      {set && entries.length >= 4 && (
        <div className="pnl-toolbar">
          <input
            type="text"
            className="pnl-search-input"
            placeholder={tr("sets.filterSheets")}
            aria-label="Filter sheets"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {filter && (
            <button
              className="tool"
              onClick={() => setFilter("")}
              aria-label="Clear filter"
              title="Clear"
            >
              ×
            </button>
          )}
        </div>
      )}

      {set && availableDisciplines.length > 0 && (
        <div className="mk-chip-bar" data-testid="sets-discipline-chips" role="group" aria-label="Filter Set sheets by discipline">
          <button
            type="button"
            className={`ai-chip${!disciplineFilter ? " ai-chip--active" : ""}`}
            onClick={() => setDisciplineFilter("")}
          >
            All ({entries.length})
          </button>
          {availableDisciplines.map(([disc, cnt]) => (
            <button
              key={disc}
              type="button"
              className={`ai-chip${disciplineFilter === disc ? " ai-chip--active" : ""}`}
              onClick={() => setDisciplineFilter(disciplineFilter === disc ? "" : disc)}
            >
              {disc} ({cnt})
            </button>
          ))}
        </div>
      )}

      {set && (
        <button
          type="button"
          className="pnl-disclosure"
          aria-expanded={showOptions}
          onClick={() => setShowOptions((v) => !v)}
        >
          <span className="pnl-disclosure-caret" aria-hidden="true">
            {showOptions ? "▾" : "▸"}
          </span>
          <span>Options</span>
          {!showOptions && (
            <span className="pnl-disclosure-summary">
              {SORT_BY.find((o) => o.id === set.options.sortBy)?.label ?? set.options.sortBy}
            </span>
          )}
        </button>
      )}

      {set && showOptions && (
        <div className="pnl-search-form">
          <label className="frow">
            <span>Sort By</span>
            <Select<SetSortBy>
              value={set.options.sortBy}
              ariaLabel="Sort By"
              onChange={(sortBy) => store.getState().setOptions({ sortBy })}
              options={SORT_BY.map((o) => ({ value: o.id, label: o.label }))}
            />
          </label>
          <label className="frow">
            <span>Sort Order</span>
            <Select<SetSortOrder>
              value={set.options.sortOrder}
              ariaLabel="Sort Order"
              disabled={set.options.sortBy === "manual"}
              title={
                set.options.sortBy === "manual"
                  ? "Not used in manual order"
                  : undefined
              }
              onChange={(sortOrder) => store.getState().setOptions({ sortOrder })}
              options={SORT_ORDER.map((o) => ({ value: o.id, label: o.label }))}
            />
          </label>
          {/*
            §1235 — *"Selections available here are determined by the Sort By
            selection… If the Set is being sorted by a single field, this option
            is grayed out."* The available fields come from `stackByOptions`, the
            engine's own rule, so this cannot drift from what the filter does.
          */}
          <label className="frow">
            <span>Stack revisions by</span>
            <Select<RevisionStackBy>
              value={set.options.revisions.stackBy}
              ariaLabel="Stack revisions by"
              disabled={stackByChoices.length === 0}
              title={
                stackByChoices.length === 0
                  ? "Requires sorting by two fields"
                  : "Which field carries the revision token"
              }
              onChange={(stackBy) =>
                store.getState().setOptions({ revisions: { ...set.options.revisions, stackBy } })
              }
              options={(stackByChoices.length ? stackByChoices : [set.options.revisions.stackBy]).map(
                (f) => ({ value: f, label: STACK_BY_LABEL[f] }),
              )}
            />
          </label>
          <label className="frow">
            <span>Revision filter</span>
            <Select<RevisionFilter>
              value={set.options.revisions.filter}
              ariaLabel="Revision filter"
              onChange={(filter) =>
                store.getState().setOptions({
                  revisions: { ...set.options.revisions, filter },
                })
              }
              options={[
                { value: "off", label: "Off" },
                { value: "auto", label: "Auto" },
                { value: "wildcard", label: "Wildcard" },
              ]}
            />
          </label>
          {set.options.revisions.filter === "wildcard" && (
            <label className="frow">
              <span>Wildcard</span>
              <input
                type="text"
                placeholder="*_Rev*"
                value={set.options.revisions.wildcard}
                onChange={(e) =>
                  store.getState().setOptions({
                    revisions: {
                      ...set.options.revisions,
                      wildcard: e.target.value,
                    },
                  })
                }
              />
            </label>
          )}
          {set.options.revisions.filter !== "off" && (
            <label className="frow">
              <span>Previous revisions</span>
              <Select<PreviousRevisionDisplay>
                value={set.options.revisions.previous}
                ariaLabel="Previous revisions"
                onChange={(previous) =>
                  store.getState().setOptions({
                    revisions: { ...set.options.revisions, previous },
                  })
                }
                options={[
                  { value: "hide", label: "Hide" },
                  { value: "grayOut", label: "Gray out" },
                  { value: "crossOut", label: "Cross out" },
                  { value: "show", label: "Show" },
                ]}
              />
            </label>
          )}
          <label className="frow">
            <span>Categories</span>
            <Select<CategoryMode>
              value={set.options.categories.mode}
              ariaLabel="Categories"
              onChange={(mode) =>
                store.getState().setOptions({
                  categories: { ...set.options.categories, mode },
                })
              }
              options={[
                { value: "off", label: "Off" },
                { value: "manual", label: "Manual" },
                { value: "auto", label: "Auto" },
              ]}
            />
          </label>
          {set.options.categories.mode !== "off" && (
            <label className="frow">
              <span>Categorize by</span>
              <Select<CategorizeBy>
                value={set.options.categories.by}
                ariaLabel="Categorize by"
                onChange={(by) =>
                  store.getState().setOptions({
                    categories: { ...set.options.categories, by },
                  })
                }
                options={[
                  { value: "fileName", label: "File name" },
                  { value: "drawingNumber", label: "Drawing number" },
                ]}
              />
            </label>
          )}
          <div className="pnl-subhead">{tr("sets.revisions")}</div>
          <Toggle
            label="Copy markups to new revisions"
            checked={set.options.revisionCopy.copyMarkups}
            onChange={(copyMarkups) =>
              store.getState().setOptions({
                revisionCopy: { ...set.options.revisionCopy, copyMarkups },
              })
            }
          />
          <Toggle
            label="Stamp superseded revisions"
            checked={set.options.revisionCopy.stampSuperseded}
            onChange={(stampSuperseded) =>
              store.getState().setOptions({
                revisionCopy: { ...set.options.revisionCopy, stampSuperseded },
              })
            }
          />
          <Toggle
            label="Unflatten before copy"
            checked={set.options.revisionCopy.unflattenBefore}
            title={revisionCopyNotes.unflattenBefore}
            onChange={(unflattenBefore) =>
              store.getState().setOptions({
                revisionCopy: { ...set.options.revisionCopy, unflattenBefore },
              })
            }
          />
          <Toggle
            label="Flatten after copy"
            checked={set.options.revisionCopy.flattenAfter}
            title={revisionCopyNotes.flattenAfter}
            onChange={(flattenAfter) =>
              store.getState().setOptions({
                revisionCopy: { ...set.options.revisionCopy, flattenAfter },
              })
            }
          />
          <div className="pnl-subhead">{tr("sets.tags")}</div>
          <div className="pnl-toolbar">
            <button
              type="button"
              className="tool"
              data-testid="sets-autotag-btn"
              disabled={!sorted.some((e) => Boolean(e.docId))}
              title="Extract sheet numbers, titles, disciplines, and revisions from open title blocks"
              onClick={() => {
                void (async () => {
                  const res = await autoTagOpenSetEntries(sorted, set.options.tags);
                  store.getState().setOptions({ tags: res.nextTags });
                  setNotice(
                    `Auto-tagged ${res.taggedCount} sheet(s)${res.skippedCount ? ` (${res.skippedCount} unopened skipped)` : ""}.`,
                  );
                })();
              }}
            >
              Auto-Tag Sheets
            </button>
          </div>
          {(["revision", "discipline", "sheetType"] as const).map((which) => (
            <Toggle
              key={which}
              label={
                which === "sheetType"
                  ? "Auto Sheet Type"
                  : which === "revision"
                    ? "Auto Revision"
                    : "Auto Discipline"
              }
              checked={
                which === "revision"
                  ? set.options.tags.autoRevision
                  : which === "discipline"
                    ? set.options.tags.autoDiscipline
                    : set.options.tags.autoSheetType
              }
              onChange={(on) =>
                store.getState().setOptions({ tags: enableAuto(set.options.tags, which, on) })
              }
            />
          ))}
          {/*
            §1293 — the tag list, in DISPLAY ORDER, each row carrying its own
            reorder and remove.

            ⚠⚠ **This list could REMOVE and not add for as long as it has
            existed.** `addTag` and `moveTag` were written and unit-tested in
            `tags.ts`, and measured 2026-09-03 **neither had a caller anywhere in
            the product** — so a user could delete a tag they had no way to
            create or reorder. Found by the census in
            `docs/CAPABILITIES_WITHOUT_DOORS.md`.

            ⚠ Arrows, not drag. §1293 says "drag to reorder" and `moveTag` takes
            the from/to a drag would produce, so the engine is ready for one —
            but a drag is close to unprobeable, and Rule 81 wants the evidence in
            the same commit as the UI. Arrows are also the only route available
            by keyboard.
          */}
          <ul className="pnl-taglist">
            {set.options.tags.tags.map((t, i) => (
              <li key={t.id} className="pnl-tagrow">
                <span className="pnl-tagname">{t.name}</span>
                {/*
                  ⚠ Disabled at the ends rather than absent. A control that
                  VANISHES at the first and last row moves the other buttons
                  under the pointer between clicks, which is how a reorder turns
                  into a deletion.
                */}
                <button
                  className="pnl-tagbtn"
                  title={`Move ${t.name} earlier`}
                  aria-label={`Move ${t.name} earlier`}
                  disabled={i === 0}
                  onClick={() =>
                    store.getState().setOptions({ tags: moveTag(set.options.tags, i, i - 1) })
                  }
                >
                  ▲
                </button>
                <button
                  className="pnl-tagbtn"
                  title={`Move ${t.name} later`}
                  aria-label={`Move ${t.name} later`}
                  disabled={i === set.options.tags.tags.length - 1}
                  onClick={() =>
                    store.getState().setOptions({ tags: moveTag(set.options.tags, i, i + 1) })
                  }
                >
                  ▼
                </button>
                <button
                  className="pnl-tagbtn"
                  title={`Remove the ${t.name} tag`}
                  aria-label={`Remove the ${t.name} tag`}
                  onClick={() =>
                    store.getState().setOptions({ tags: removeTag(set.options.tags, t.id) })
                  }
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>

          {/*
            §1287's "standard" tags that are not in use yet, one click each.
            ⚠⚠ These need the `standard` field set, not merely the right NAME —
            `tagValues` derives a standard tag's value from it, so a tag typed by
            hand as "Sheet Name" would render an empty column for ever. That is
            the whole reason this is a separate control from the custom field
            below rather than a placeholder in it.
            ⚠ `removeTag` can drop Sheet Name and File Name, and no auto toggle
            brings them back — before this row they were unrecoverable.
          */}
          {(Object.keys(STANDARD_TAGS) as StandardTag[]).filter(
            (k) => !set.options.tags.tags.some((t) => t.standard === k),
          ).length > 0 && (
            <p className="pnl-note">
              {(Object.keys(STANDARD_TAGS) as StandardTag[])
                .filter((k) => !set.options.tags.tags.some((t) => t.standard === k))
                .map((k) => (
                  <button
                    key={k}
                    className="pnl-linkbtn"
                    title={`Add the ${STANDARD_TAGS[k].name} tag`}
                    onClick={() =>
                      store.getState().setOptions({
                        tags: addTag(set.options.tags, {
                          id: k,
                          name: STANDARD_TAGS[k].name,
                          type: STANDARD_TAGS[k].type,
                          standard: k,
                        }),
                      })
                    }
                  >
                    ＋ {STANDARD_TAGS[k].name}
                  </button>
                ))}
            </p>
          )}

          {/* §1282 — "added or removed, as desired": a tag of the user's own. */}
          <div className="pnl-tagadd">
            <input
              className="pnl-input"
              value={newTagName}
              placeholder="New tag name"
              aria-label="New tag name"
              onChange={(e) => setNewTagName(e.target.value)}
            />
            <Select<TagType>
              className="pnl-select"
              value={newTagType}
              ariaLabel="New tag type"
              onChange={(v) => setNewTagType(v)}
              options={(["text", "number", "date"] as TagType[]).map((ty) => ({ value: ty, label: ty }))}
            />
            <button
              className="pnl-linkbtn"
              style={{ whiteSpace: "nowrap", flexShrink: 0 }}
              disabled={!newTagName.trim()}
              onClick={() => {
                const opts = set.options.tags;
                const next = addTag(opts, {
                  id: newId(),
                  name: newTagName.trim(),
                  type: newTagType,
                });
                /*
                  ⚠⚠ `addTag` REFUSES a duplicate name by returning the options
                  unchanged — "two Discipline columns are useless", as it says.
                  An unchanged object is indistinguishable from a dead button
                  from the outside, so the refusal is SAID. This panel's own rule
                  a few lines down: a switch that silently does nothing is worse
                  than one that says why not.
                */
                if (next === opts) {
                  setError(`A tag called "${newTagName.trim()}" is already in this Set.`);
                  return;
                }
                setError(null);
                store.getState().setOptions({ tags: next });
                setNewTagName("");
              }}
            >
              Add tag
            </button>
          </div>
          <Toggle
            label="Stack multi-page documents"
            checked={set.options.stackMultiPage}
            onChange={(stackMultiPage) => store.getState().setOptions({ stackMultiPage })}
          />
          {/*
            §1208. ⚠ Disabled — with a reason the user can read — when the Sheet
            Number tag is not in use, which is the spec's own precondition
            ("Only applicable when the Sheet Number tag is in use"). A switch
            that silently does nothing is worse than one that says why not.
          */}
          <Toggle
            label="Sort tagged sheets by sheet number"
            checked={set.options.sortTaggedBySheetNumber}
            disabled={!hasSheetNumberTag}
            title={
              hasSheetNumberTag
                ? "Sort tagged sheets by Sheet Number"
                : "Requires Sheet Number tag"
            }
            onChange={(sortTaggedBySheetNumber) =>
              store.getState().setOptions({ sortTaggedBySheetNumber })
            }
          />
        </div>
      )}

      {error && (
        <p className="pnl-note err" onClick={() => setError(null)}>
          {error}
        </p>
      )}

      {notice && (
        <p className="pnl-note" onClick={() => setNotice(null)}>
          {notice}
        </p>
      )}

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {!set ? (
          <div className="pnl-section">
            <p className="pnl-note">No Set open. Create or open a Set to view multiple PDFs together.</p>
            <div className="pnl-btnrow">
              <button type="button" className="pnl-btn" onClick={() => store.getState().newSet()}>
                New Set
              </button>
              <button type="button" className="pnl-btn2" onClick={() => void openSetFile()}>
                Open Set…
              </button>
            </div>
          </div>
        ) : entries.length === 0 ? (
          <div className="pnl-section">
            <p className="pnl-note">
              <strong>{set.name}</strong> is empty. Click Add to include the current PDF.
            </p>
            {activeDocId && (
              <div className="pnl-btnrow">
                <button type="button" className="pnl-btn" onClick={addActiveDoc}>
                  Add Open Document
                </button>
              </div>
            )}
          </div>
        ) : filteredGroups.length === 0 ? (
          <p className="pnl-note">No sheets match “{filter.trim()}”.</p>
        ) : (
          <ul className="pnl-flags" role="list">
            {filteredGroups.flatMap((g) =>
              g.entries.map((e, gi) => {
                // ⚠ The index passed on is the one in the FLAT list, not the
                // group — the cursor, goTo and removeEntry all key off that, and
                // handing them a per-group index would move the wrong sheet.
                const i = entries.indexOf(e);
                const heading = gi === 0 && g.label ? g.label : null;
                return (
                  <li key={`${e.fileName}:${e.pageIndex}:${i}`}>
                    {heading && (
                      <div
                        className="pnl-subhead"
                        title={
                          heading === UNCATEGORIZED
                            ? "No filter matched these sheets"
                            : undefined
                        }
                      >
                        {heading}{" "}
                        <span className="pnl-count">{g.entries.length}</span>
                      </div>
                    )}
                    <button
                      className={
                        `pnl-flag-row${i === cursor ? " sel" : ""}${e.docId ? "" : " oncur"}` +
                        (revInfo.get(e)?.isCurrent === false
                          ? " rev-prev"
                          : "") +
                        (revInfo.get(e)?.isCurrent &&
                        (revInfo.get(e)?.siblings ?? 1) > 1
                          ? " rev-current"
                          : "")
                      }
                      style={
                        revInfo.get(e)?.isCurrent === false &&
                        revOpts?.previous === "grayOut"
                          ? { opacity: 0.45 }
                          : revInfo.get(e)?.isCurrent === false &&
                              revOpts?.previous === "crossOut"
                            ? { textDecoration: "line-through", opacity: 0.7 }
                            : undefined
                      }
                      onClick={() => goTo(e, i)}
                      // ⚠ Records the FLAT index, the same one goTo and
                      // removeEntry take. A group-relative index here would
                      // remove a different sheet than the one right-clicked.
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        setRowMenu({ x: ev.clientX, y: ev.clientY, index: i });
                      }}
                      title={
                        e.docId
                          ? `${e.fileName} — page ${e.pageIndex + 1}`
                          : `${e.fileName} is not open`
                      }
                    >
                      <span className="pnl-flag-label">
                        {entryLabel(e, show)}
                        {tagText.get(e) && <em className="pnl-flag-page"> {tagText.get(e)}</em>}
                      </span>
                      <span className="pnl-flag-page">{e.pageIndex + 1}</span>
                    </button>
                    <button
                      className="pnl-flag-del"
                      onClick={() => store.getState().removeEntry(i)}
                      title="Remove from Set"
                    >
                      ×
                    </button>
                  </li>
                );
              }),
            )}
          </ul>
        )}
      </div>

      {rowMenu && (() => {
        // ⚠ Resolve the entry FROM the index at render time. Holding the object
        // would leave the menu acting on a sheet that a re-sort had moved, or
        // one that Remove had already taken out.
        const e = entries[rowMenu.index];
        if (!e) return null;
        return (
          <ContextMenu
            x={rowMenu.x}
            y={rowMenu.y}
            items={rowMenuItems(e, rowMenu.index)}
            onClose={() => setRowMenu(null)}
          />
        );
      })()}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems()}
          onClose={() => setMenu(null)}
        />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={menuItems()} onClose={bgMenu.close} />
    </div>
  );
}
