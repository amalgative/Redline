import { Fragment, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Select } from "../common/Select";
import { ColorField } from "../common/ColorField";
import { useColorFieldText } from "../colorFieldText";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { markupBounds, type Markup } from "../../engine/scene/markup";
import { AddMarkupsCommand, DeleteMarkupsCommand, ModifyMarkupsCommand, ReorderMarkupsCommand } from "../../engine/commands/markupCommands";
import { AssignMarkupsToLayerCommand } from "../../engine/commands/layerCommands";
import { effectiveLocked, layerMap } from "../../engine/scene/layer";
import { conductor } from "../../engine/conductor/conductor";
import { copySelection } from "../../engine/clipboard";
import { confirmAction } from "../../state/confirmStore";
import { history } from "../../engine/commands/history";
import { docRegistry, ensurePageLabels } from "../../engine/documents/registry";
import { bus } from "../../ipc/bus";
import { currentOutline } from "../../engine/bookmarks/outlineState";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { Tooltip } from "../common/Tooltip";
import { rowMenuExtras, type RowMenuDeps } from "./markupRowMenu";
import type { ScaleCalibration } from "../../engine/measure/calibration";
import { computeMeasurement, measureAnchor } from "../../engine/measure/measurement";
import { computeBidRollup, exportBidRollupCsv, type BidRollupGroupBy } from "../../engine/measure/bidRollup";
import { buildConflictResolvePatch, isSlipConflictMarkup } from "../../engine/batch/slipConflictQueue";
import { useSpacesStore } from "../../state/spacesStore";
import { EMPTY_DOC_SPACES } from "../../engine/spaces/spaces";
import { saveTextViaPicker } from "../../ipc/commands";
import { resolveAssemblies, rollupAssemblies } from "../../engine/measure/assemblies";
import { computeEmbodiedCarbon6dReport } from "../../engine/measure/embodiedCarbon6d";
import { useT } from "../useT";
import {
  buildRevisionVarianceXlsxSheets,
  captureQuantitySnapshot,
  computeQuantityDelta,
  quantitySnapshotFromAmqty,
  computeRevisionCostVariance,
  exportRevisionVarianceCsv,
} from "../../engine/measure/quantityAudit";
import { applyUnitRatesToAssemblies, parseUnitRatesJson } from "../../engine/measure/unitRates";
import { buildTablesXlsx } from "../../engine/export/exportXlsx";
import { useQuantityAuditStore } from "../../state/quantityAuditStore";
import { displayLengthUnit, formatArea, formatLength, volumeUnitLabel } from "../../engine/measure/format";
import { convertArea, convertLength } from "../../engine/measure/units";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { useLayoutStore } from "../../state/layoutStore";
import { useSettingsStore } from "../../state/settingsStore";
import { PanelMenu, actionItem, uiItem, usePanelMenu } from "./panelMenu";
import { useCollabStore } from "../useCollabSession";
import { currentAuthor, useAuthorStore } from "../../state/authorStore";
import type { MarkupCustomColumn, MarkupCustomColumnType } from "../../engine/settings/schema";
import { evaluateCustomColumn, formatCustomNumber, validateFormula } from "../../engine/scene/customColumns";
import { labelPatch, markupLabel } from "../../engine/scene/markupLabel";
import { displayRows, groupRows } from "./markupGroups";
import { arrangementOf, removeView, renameView, saveView, updateView, type ListArrangement, type MarkupListView } from "./markupViews";
import {
  PICKUP_STATUS_BACK_CHECKED,
  PICKUP_STATUS_FOR_PICKUP,
  buildDraftHandoffUrls,
  buildDraftPickupPackage,
  parseDraftPickupPackage,
  previewDraftPickupReconcile,
  type DraftPickupPreview,
} from "../../engine/interop/draftPickups";
import { buildPlanroomRecordBlobRef, promoteMarkupsToRecordBundle, pushRecordPromotionToServer } from "../../engine/interop/recordBridge";
import { useServerAuthStore, tokenForServer } from "../../state/serverAuthStore";
import { isServerServiceEnabled } from "../../ipc/serverAuthClient";
import { hasTauri, openSuiteUrl, pickBinaryFile, pickSaveAnyFile, readFileBytes, writeFileBytes } from "../../ipc/commands";
import { requestFilePath } from "../common/fileDialogRequest";
import { useAppStore } from "../../state/store";

import {
  bookmarkTitlesByPage,
  BUILTIN_COLUMNS,
  compareKeys,
  EditableCell,
  EyeToggle,
  formatDate,
  typeLabel,
  type CellCtx,
  type ColCtx,
  type ColumnDef,
} from "./markupsList/columns";
import { ColumnsMenu, ViewsMenu } from "./markupsList/menus";
import { addReply, canEditReply, deleteReply, editReply, replyRows, type Reply } from "../../engine/scene/replyThread";
import { buildCollabHandoffUrls } from "../../engine/interop/collabHandoff";
import { currentHuddleSession, useHuddleStore } from "../huddleSession";
import { currentPlanroomSession, usePlanroomStore } from "../planroomSession";
import { computeVirtualWindow } from "../../engine/ui/virtualWindow";
import { parseMarkupViewsBundle, serializeMarkupViewsBundle } from "../../engine/settings/workspaceBundles";
export { addReply, canEditReply, deleteReply, editReply, replyRows };
/**
 * Markups List — the "object database" (spec §2.0 bottom sheet, §1.0). A
 * spreadsheet-like log of every markup that stays in sync with canvas selection
 * both ways. Reads the scene store directly; edits route through the command bus.
 * Columns (built-in + user-defined custom ones) are toggleable and sortable; the
 * Bookmark column resolves each markup's page to its PDF outline title, and
 * custom-column values live on each markup (`markup.custom`).
 */
export function MarkupsListPanel() {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const activePage = useDocumentsStore((s) =>
    activeDocId ? s.documents.find((d) => d.id === activeDocId)?.currentPage ?? 0 : 0,
  );
  /**
   * ⚠⚠ Subscribed HERE, not only in the cell, and the reason is the SORT.
   * The Room column's comparator reads the store outside React (a comparator
   * cannot call a hook); without this subscription a change to `displaced` would
   * re-render the cells and leave the ROW ORDER stale — the rows would say the
   * right thing in the wrong places.
   */
  const displacedCount = useCollabStore((s) => s.displaced.length);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE);
  const setSelection = useSceneStore((s) => s.setSelection);
  const lastClickedIdRef = useRef<string | null>(null);
  /** Row context menu: viewport position + the markup id it opened on. */
  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; id: string } | null>(null);
  /**
   * The open reply box, if any — one at a time.
   *
   * ⚠ `markupId` is the thread's OWNER, always, even when answering a reply:
   * a reply has no geometry and no row of its own to hang state on, and the
   * command that saves it patches the markup.
   *
   * ⚠ `inReplyTo` set = answering that reply (nested). `editing` set = rewriting
   * that reply instead of adding one. The two are mutually exclusive and the
   * openers below enforce it, rather than the render guessing from which
   * fields happen to be present.
   */
  const [composer, setComposer] = useState<
    { markupId: string; inReplyTo?: string; editing?: string; text: string } | null
  >(null);
  /** Reply-row context menu: position + which reply, on which markup. */
  const [replyMenu, setReplyMenu] = useState<
    { x: number; y: number; markupId: string; replyId: string } | null
  >(null);
  /** ⚠ The SAME author every markup-creating path here uses — `tools.ts` (`author: currentAuthor()`),
   *  `Viewport.tsx`, `App.tsx`. A reply that disagreed with the markup it
   *  answers about who you are would be a bug nobody could explain. */
  /* Subscribed, so the "mine" filter follows a changed signature or a Huddle bind. */
  useSettingsStore((s) => s.settings.signature.name);
  useAuthorStore((s) => s.byDoc);
  const me = currentAuthor();
  const { markups, selection } = scene;

  const colVis = useLayoutStore((s) => s.markupColVis);
  const setColVis = useLayoutStore((s) => s.setMarkupColVis);
  const colOrder = useLayoutStore((s) => s.markupColOrder);
  const setColOrder = useLayoutStore((s) => s.setMarkupColOrder);
  const colWidths = useLayoutStore((s) => s.markupColWidths);
  const setColWidth = useLayoutStore((s) => s.setMarkupColWidth);
  const resetColWidths = useLayoutStore((s) => s.resetMarkupColWidths);
  const sortCol = useLayoutStore((s) => s.markupsSortCol);
  const sortDir = useLayoutStore((s) => s.markupsSortDir);
  const cycleSort = useLayoutStore((s) => s.cycleMarkupSort);
  const setSort = useLayoutStore((s) => s.setMarkupSort);
  const groupBy = useLayoutStore((s) => s.markupsGroupBy);
  const setGroupBy = useLayoutStore((s) => s.setMarkupsGroupBy);
  /** Folded group keys. Transient, and emptied when the grouping column changes — a key
   *  folded under "Label" means nothing under "Page". */
  const [foldedGroups, setFoldedGroups] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setFoldedGroups(new Set()), [groupBy]);
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number } | null>(null);
  const [bomOpen, setBomOpen] = useState(false);
  const [pendingPickupPreview, setPendingPickupPreview] = useState<{
    preview: DraftPickupPreview;
    selectedKeys: ReadonlySet<string>;
  } | null>(null);
  const snapshots = useQuantityAuditStore((s) => s.ofDoc(activeDocId));
  // ⚠ A named handler rather than an inline one: `panelWiring.test.ts` reads the row menu's
  // handler as the text between the first context-menu attribute in this file and the next
  // closing double brace, and an inline arrow in the header (which is above the rows) ended
  // that slice before it reached the row.
  // ⚠ And this note does not SPELL either of those two tokens: its first version did, became
  // the first occurrence itself, and failed the same test from the other side.
  const openGroupMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setGroupMenu({ x: r.left, y: r.bottom + 2 });
  };
  const selFocus3d =
    selection.length === 1 ? markups.find((m) => m.id === selection[0] && (m.bimPinId || m.bimElementId)) : undefined;
  const focusLinked3D = (m: Markup) => {
    bus.emit("panel:open", { id: "3d-model" });
    window.setTimeout(() => {
      if (m.bimPinId) bus.emit("model3d:focusPin", { pinId: m.bimPinId });
      else if (m.bimElementId) {
        bus.emit("model3d:focusElement", {
          elementId: m.bimElementId,
          ...(m.bimViewpointId ? { viewpointId: m.bimViewpointId } : {}),
        });
      }
    }, 80);
  };

  // Built-in + user-defined custom columns (custom values live on markup.custom),
  // arranged by the user's display order (unordered columns keep their natural
  // order after the ordered ones; the always-on # column stays pinned first).
  const customCols = useSettingsStore((s) => s.settings.markupCustomColumns);
  const customAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);
  const docCal = useCalibrationStore((s) => (activeDocId ? s.ofDoc(activeDocId) : null));
  const [bidGroupBy, setBidGroupBy] = useState<BidRollupGroupBy>("assembly");
  const [bidOverheadPct, setBidOverheadPct] = useState(10);
  const [bidProfitPct, setBidProfitPct] = useState(10);
  const [bidTaxPct, setBidTaxPct] = useState(0);
  const [snapshotPhase, setSnapshotPhase] = useState("Bid");
  const [compareFromId, setCompareFromId] = useState("");
  const [compareToId, setCompareToId] = useState("__live__");
  const bomRatesInputRef = useRef<HTMLInputElement>(null);
  const bomAmqtyInputRef = useRef<HTMLInputElement>(null);
  const docSpaces = useSpacesStore((s) => (activeDocId ? s.ofDoc(activeDocId).spaces : EMPTY_DOC_SPACES.spaces));
  const bomRows = useMemo(
    () => (bomOpen ? rollupAssemblies(markups, resolveAssemblies(customAssemblies), docCal) : []),
    [bomOpen, markups, customAssemblies, docCal],
  );
  const bomCarbon = useMemo(
    () =>
      bomOpen && (bomRows.length > 0 || markups.length > 0)
        ? computeEmbodiedCarbon6dReport({ projectTitle: "Active Document", bom: bomRows, markups })
        : null,
    [bomOpen, bomRows, markups],
  );
  const bidSummary = useMemo(
    () =>
      bomOpen
        ? computeBidRollup(bomRows, markups, {
            groupBy: bidGroupBy,
            overheadPct: bidOverheadPct,
            profitPct: bidProfitPct,
            taxPct: bidTaxPct,
            spaces: docSpaces,
          })
        : null,
    [bomOpen, bomRows, markups, bidGroupBy, bidOverheadPct, bidProfitPct, bidTaxPct, docSpaces],
  );
  const liveSnapshot = useMemo(
    () =>
      bomOpen
        ? captureQuantitySnapshot({
            label: "Live",
            phase: "Live",
            reason: "manual",
            markups,
            calibration: docCal,
            bidSummary,
          })
        : null,
    [bomOpen, markups, docCal, bidSummary],
  );
  const resolvedFromSnap = useMemo(() => {
    if (!snapshots.length) return null;
    return snapshots.find((s) => s.id === compareFromId) ?? snapshots[snapshots.length - 1]!;
  }, [snapshots, compareFromId]);
  const resolvedToSnap = useMemo(() => {
    if (!liveSnapshot) return null;
    if (compareToId === "__live__") return liveSnapshot;
    return snapshots.find((s) => s.id === compareToId) ?? liveSnapshot;
  }, [snapshots, compareToId, liveSnapshot]);
  const deltaRows = useMemo(() => {
    if (!bomOpen || !resolvedFromSnap || !resolvedToSnap) return [];
    return computeQuantityDelta(resolvedFromSnap, resolvedToSnap);
  }, [bomOpen, resolvedFromSnap, resolvedToSnap]);
  const costVariance = useMemo(() => {
    if (!bomOpen || !resolvedFromSnap || !resolvedToSnap) return null;
    return computeRevisionCostVariance(resolvedFromSnap, resolvedToSnap);
  }, [bomOpen, resolvedFromSnap, resolvedToSnap]);
  const allColumns = useMemo<ColumnDef[]>(() => {
    const custom: ColumnDef[] = customCols.map((cc) => {
      const colType = cc.type ?? "text";
      const isNum = colType === "number" || colType === "formula";
      return {
        id: `custom:${cc.id}`,
        label: cc.name || "(unnamed)",
        tdClass: isNum ? "mk-custom mk-num" : "mk-custom",
        render: (m, c) => {
          const raw = m.custom?.[cc.id] ?? "";
          if (colType === "checkbox") {
            const checked = raw === "true" || raw === "1" || raw.toLowerCase() === "yes";
            return (
              <input
                type="checkbox"
                checked={checked}
                aria-label={cc.name || "Checkbox"}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => c.setCustom(m, cc.id, e.target.checked ? "true" : "")}
              />
            );
          }
          if (colType === "choice") {
            const opts = cc.choices ?? [];
            return (
              <span onClick={(e) => e.stopPropagation()}>
                <Select
                  className="mk-edit-input"
                  value={raw}
                  ariaLabel={cc.name || "Choice"}
                  onChange={(v) => c.setCustom(m, cc.id, v)}
                  options={[
                    { value: "", label: "—" },
                    ...opts.map((opt) => ({ value: opt, label: opt })),
                    ...(raw && !opts.includes(raw) ? [{ value: raw, label: raw }] : []),
                  ]}
                />
              </span>
            );
          }
          if (colType === "date") {
            return (
              <input
                type="date"
                className="mk-edit-input"
                value={raw}
                aria-label={cc.name || "Date"}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => c.setCustom(m, cc.id, e.target.value)}
              />
            );
          }
          if (colType === "formula") {
            const ev = evaluateCustomColumn(cc, m, customCols, docCal);
            return (
              <span
                className={ev.error ? "mk-editable mk-formula-err" : "mk-editable"}
                title={ev.error ? `${ev.error} (${cc.formula ?? ""})` : `${cc.formula ?? ""}`}
              >
                {ev.text || "—"}
              </span>
            );
          }
          if (colType === "number") {
            const ev = evaluateCustomColumn(cc, m, customCols, docCal);
            return (
              <EditableCell
                value={ev.text}
                editValue={raw}
                onCommit={(v) => c.setCustom(m, cc.id, v)}
              />
            );
          }
          return (
            <EditableCell value={raw} onCommit={(v) => c.setCustom(m, cc.id, v)} />
          );
        },
        sort: (m) => {
          if (isNum) {
            return evaluateCustomColumn(cc, m, customCols, docCal).num ?? Number.NEGATIVE_INFINITY;
          }
          if (colType === "checkbox") {
            const raw = m.custom?.[cc.id] ?? "";
            return raw === "true" || raw === "1" || raw.toLowerCase() === "yes" ? 1 : 0;
          }
          return m.custom?.[cc.id] ?? "";
        },
        ...(isNum
          ? {
              group: (m) => evaluateCustomColumn(cc, m, customCols, docCal).text || "",
            }
          : {}),
      };
    });
    const cols = [...BUILTIN_COLUMNS, ...custom];
    const pos = new Map(colOrder.map((id, i) => [id, i]));
    const rank = (c: ColumnDef, i: number) =>
      c.alwaysOn ? -1 : pos.has(c.id) ? pos.get(c.id)! : cols.length + i;
    return cols.map((c, i) => ({ c, r: rank(c, i) })).sort((a, b) => a.r - b.r).map((x) => x.c);
  }, [customCols, docCal, colOrder]);

  const isVisible = (c: ColumnDef) => colVis[c.id] ?? c.defaultVisible !== false;
  const visibleColumns = useMemo(
    () => allColumns.filter((c) => c.alwaysOn || isVisible(c)),
    // isVisible closes over colVis; recompute when either changes.
    [allColumns, colVis], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const toggleableColumns = useMemo(() => allColumns.filter((c) => !c.alwaysOn), [allColumns]);

  // Drag-to-reorder columns by their header. Dropping the dragged column onto a
  // target inserts it before that target.
  const [dragId, setDragId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const dropColumn = (targetId: string) => {
    if (dragId && dragId !== targetId) {
      const ids = toggleableColumns.map((c) => c.id).filter((id) => id !== dragId);
      const ti = ids.indexOf(targetId);
      ids.splice(ti < 0 ? ids.length : ti, 0, dragId);
      setColOrder(ids);
    }
    setDragId(null);
    setDragOverId(null);
  };
  const shows = (id: string) => visibleColumns.some((c) => c.id === id);
  const bookmarkVisible = shows("bookmark");
  const pageLabelVisible = shows("pageLabel");

  // Text search over the markups (transient — resets when the sheet collapses).
  const [searchOpen, setSearchOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [uncheckedOnly, setUncheckedOnly] = useState(false);
  const [measurementsOnly, setMeasurementsOnly] = useState(false);
  const [currentPageOnly, setCurrentPageOnly] = useState(false);
  const [copiedTsvMsg, setCopiedTsvMsg] = useState<string | null>(null);
  const copiedTsvTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (copiedTsvTimerRef.current !== null) window.clearTimeout(copiedTsvTimerRef.current);
  }, []);
  const [batchSubject, setBatchSubject] = useState("");
  const [batchCostCode, setBatchCostCode] = useState("");
  const [batchAssignee, setBatchAssignee] = useState("");
  const [batchCustomCol, setBatchCustomCol] = useState("");
  const [batchCustomVal, setBatchCustomVal] = useState("");
  const [batchStrokeColor, setBatchStrokeColor] = useState("#ef4a4a");
  const [batchFillColor, setBatchFillColor] = useState<string | null>("#3b82f6");
  const [editingCustomColId, setEditingCustomColId] = useState<string | null>(null);
  const [editColDraft, setEditColDraft] = useState<{
    name: string;
    formula: string;
    unit: string;
    decimals: string;
    currency: boolean;
    includeInTotal: boolean;
  }>({ name: "", formula: "", unit: "", decimals: "2", currency: false, includeInTotal: true });
  const [search, setSearch] = useState("");
  const [conflictsOnly, setConflictsOnly] = useState(false);
  const conflictMarkups = useMemo(() => markups.filter(isSlipConflictMarkup), [markups]);
  useEffect(() => {
    if (conflictsOnly && conflictMarkups.length === 0) setConflictsOnly(false);
  }, [conflictsOnly, conflictMarkups.length]);
  const bgMenu = usePanelMenu();
  const searchRef = useRef<HTMLInputElement>(null);
  const q = search.trim().toLowerCase();

  // Saved views (`markupViews.ts`). The LIVE arrangement is this panel's own state — the
  // layout store's columns, sort and grouping, plus the search text; a view is a named copy.
  const listViews = useSettingsStore((st) => st.settings.markupListViews);
  const activeViewId = useSettingsStore((st) => st.settings.markupListActiveView);
  const liveArrangement: ListArrangement = {
    colVis,
    colOrder,
    sortCol,
    sortDir,
    groupBy,
    search,
    ...(statusFilter ? { statusFilter } : {}),
    ...(uncheckedOnly ? { uncheckedOnly: true } : {}),
    ...(measurementsOnly ? { measurementsOnly: true } : {}),
    ...(Object.keys(colWidths).length > 0 ? { colWidths } : {}),
  };
  const writeViews = (views: MarkupListView[], active: string | null) =>
    useSettingsStore.getState().update((st) => ({ ...st, markupListViews: views, markupListActiveView: active }));
  const applyView = (v: MarkupListView) => {
    const a = arrangementOf(v);
    useLayoutStore.getState().applyMarkupArrangement(a);
    setSearch(a.search);
    setSearchOpen(a.search !== "");
    setStatusFilter(a.statusFilter ?? "");
    setUncheckedOnly(Boolean(a.uncheckedOnly));
    setMeasurementsOnly(Boolean(a.measurementsOnly));
    if (activeViewId !== v.id) writeViews(listViews, v.id);
  };
  const saveViewAs = (name: string) => {
    const r = saveView(listViews, liveArrangement, name, crypto.randomUUID());
    if (r.id) writeViews(r.views, r.id);
  };
  const deleteView = (v: MarkupListView) => writeViews(removeView(listViews, v.id), activeViewId === v.id ? null : activeViewId);
  const exportViewsBundle = () => {
    const json = serializeMarkupViewsBundle(listViews, customCols);
    void saveTextViaPicker("markups-views.amviews.json", "json", json, "application/json");
  };
  const importViewsBundle = () => {
    void (async () => {
      try {
        const buf = await pickBinaryFile(".json,.amviews.json,application/json");
        if (!buf) return;
        const raw = new TextDecoder().decode(new Uint8Array(buf));
        const res = parseMarkupViewsBundle(raw);
        if (!res.ok) {
          useAppStore.getState().setError(res.error);
          return;
        }
        const incomingViews = res.payload.views as MarkupListView[];
        const incomingCols = (res.payload.customColumns ?? []) as MarkupCustomColumn[];
        useSettingsStore.getState().update((st) => {
          const existingIds = new Set(st.markupListViews.map((v) => v.id));
          const mergedViews = [...st.markupListViews, ...incomingViews.filter((v) => !existingIds.has(v.id))];
          const existingColIds = new Set(st.markupCustomColumns.map((c) => c.id));
          const mergedCols = [...st.markupCustomColumns, ...incomingCols.filter((c) => !existingColIds.has(c.id))];
          return { ...st, markupListViews: mergedViews, markupCustomColumns: mergedCols };
        });
        useAppStore.getState().setNotice(`Imported ${incomingViews.length} view${incomingViews.length === 1 ? "" : "s"}.`);
      } catch (e) {
        useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
      }
    })();
  };
  // ⚠ Nothing here applies a view at start. The list reopens AS IT WAS LEFT, saved view or
  // not — `markupListMemory.ts`, started by the app — and the menu's ✓ or • then says how
  // that compares with the view last chosen.

  const selected = useMemo(() => new Set(selection), [selection]);

  const rt = activeDocId ? docRegistry.get(activeDocId) : undefined;
  const [, bump] = useReducer((n: number) => n + 1, 0);

  /**
   * ⚠⚠ The Bookmark column reads `rt.outline`, which lives on the imperative
   * `docRegistry` — so it went stale exactly as the Bookmarks panel did.
   * Measured on `BB_test.pdf`: `bookmark.create` from the conductor added
   * "PROBE PAGE ONE" at page 0 and this column still showed "—" for all 74
   * markups on that page; clicking a sort header (any re-render at all) made it
   * appear. The data was there the whole time.
   * ⚠ `bookmarks:changed` already existed — `editOutline` emits it and the
   * Bookmarks panel subscribes. This panel was the second reader and was
   * missed, which is why the event is emitted at the mutation site rather than
   * per action.
   */
  useEffect(
    () => bus.on("bookmarks:changed", (e) => { if (e.docId === activeDocId) bump(); }),
    [activeDocId],
  );

  // Lazily fetch + cache the active doc's outline when the Bookmark column is
  // shown (the Bookmarks panel may never have been opened). Mirrors its caching.
  useEffect(() => {
    if (!bookmarkVisible || !rt || !activeDocId || rt.outline !== undefined) return;
    let cancelled = false;
    /**
     * ⚠⚠⚠ **THE FOURTH WRITER OF `rt.outline`, AND IT CACHED FAILURES AS
     * `null`.** Every reader of that cache — `currentOutline`, `editOutline`,
     * `bookmark.list`, the Bookmarks panel — takes null as *"this document has
     * no bookmarks"*, and `editOutline` editing from `[]` is how a save bakes an
     * `/Outlines` holding only what was added afterwards. Three writers were
     * known; **this one was not named anywhere**, and a sweep for the assignment
     * found it — the audit's grep keys on the `.catch` fallback value and both
     * of this file's have bodies.
     *
     * ▶ `currentOutline` caches a SUCCESS and propagates a failure.
     */
    void currentOutline(activeDocId)
      .then(() => {
        if (!cancelled) bump();
      })
      /**
       * ⚠ Swallowed HERE and nowhere else, deliberately. This is a display
       * COLUMN: on a failure it reads "—", which is what it already reads for a
       * page with no bookmark. Nothing WRITES from it, which is the line
       * `docs/CATCH_SITE_AUDIT.md` draws between class B and class C — and the
       * cache is no longer poisoned, so the panels and actions that DO write are
       * unaffected by a failure here.
       * ⚠ Class B: it needs a LOG and has none. This repo has no house logging
       * convention and choosing one per site is the owner's call, not a sweep's.
       */
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [bookmarkVisible, rt, activeDocId]);

  // Lazily fetch + cache page labels when the Page Label column is shown.
  useEffect(() => {
    if (!pageLabelVisible || !rt || !activeDocId || rt.pageLabels !== undefined) return;
    let cancelled = false;
      /**
       * ⚠⚠⚠ **A FAILED LABEL READ USED TO BE CACHED AS `rt.pageLabels = null`,
       * AND THAT STRIPS SHEET NUMBERS OUT OF THE USER'S FILE.**
       * `export/exportContext.ts` reads `rt.pageLabels === null` as *"this
       * document has no page labels"* — it does not re-read a cached null — and
       * maps every page to `null`, which `exportPdf`'s `bakePageLabels` WRITES.
       * On a drawing set the label IS the sheet number.
       *
       * ⚠ `documents/registry.ts` was fixed on 2026-09-07 for exactly this and
       * stopped caching failures. **This panel is a SECOND writer of the same
       * cache and was not covered**, so the defect stayed live through it. Found
       * by a sweep for the assignment, not by reading: the audit's grep keys on
       * the `.catch` FALLBACK VALUE and this one has a body.
       *
       * ▶ `ensurePageLabels` is that fixed writer. Going through it means there
       * is one place that decides what a failure means, instead of three.
       */
    void ensurePageLabels(activeDocId).then(() => {
      if (!cancelled) bump();
    });
    return () => {
      cancelled = true;
    };
  }, [pageLabelVisible, rt, activeDocId]);

  const bookmarkMap = useMemo(() => bookmarkTitlesByPage(rt?.outline), [rt?.outline]);
  const bookmarkOf = (page: number) => bookmarkMap.get(page) ?? "—";
  const pageLabelOf = (page: number) => resolvePageLabel(activeDocId, page, rt?.pageLabels);
  const layerNames = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of scene.layers) m.set(l.id, l.name);
    return m;
  }, [scene.layers]);
  const layerNameOf = (layerId: string | null) => (layerId && layerNames.get(layerId)) || "—";

  // Resolve a markup's effective scale at its measurement anchor (region-aware).
  const units = useSettingsStore((s) => s.settings.units);
  const calOf = useCallback(
    (m: Markup): ScaleCalibration | undefined => {
      if (!activeDocId) return undefined;
      const anchor = measureAnchor(m);
      return useCalibrationStore.getState().resolve(activeDocId, m.page, anchor ?? undefined);
    },
    [activeDocId],
  );

  // Status dropdown values from settings: a leading "" (none) then the user's
  // customized statuses (blanks dropped, de-duplicated).
  const markupStatuses = useSettingsStore((s) => s.settings.markupStatuses);
  const statusValues = useMemo(() => {
    const out = [""];
    const seen = new Set<string>();
    for (const s of markupStatuses) {
      if (s !== "" && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
    return out;
  }, [markupStatuses]);

  /** One undo step however many rows it touches — and none at all when nothing would change. */
  const modifyMany = (before: Markup[], after: (m: Markup) => Markup) => {
    if (!activeDocId || before.length === 0) return;
    history.execute(new ModifyMarkupsCommand(activeDocId, before, before.map(after)));
  };
  const setStatusFor = (ts: Markup[], status: string) =>
    modifyMany(ts.filter((t) => (t.status ?? "") !== status), (t) => ({ ...t, status }));
  const setStatus = (m: Markup, status: string) => setStatusFor([m], status);
  /**
   * The cell the row menu opened for typing — Rename's Subject or Edit Label's Label — and,
   * for a label, every row what is typed there is for. Held until that cell reports it is done.
   */
  const [editing, setEditing] = useState<{ id: string; col: "subject" | "label"; ids: string[] } | null>(null);
  const setLabel = (m: Markup, text: string) => {
    // ⚠ "Edit Label" on several selected rows: one label typed, all of them labelled.
    const many = editing?.col === "label" && editing.id === m.id && editing.ids.length > 1 ? editing.ids : null;
    const manySet = many ? new Set(many) : null;
    const ts = manySet ? markups.filter((x) => manySet.has(x.id)) : [m];
    modifyMany(ts.filter((t) => markupLabel(t) !== text.trim()), (t) => ({ ...t, ...labelPatch(t, text) }) as Markup);
  };
  const setSubject = (m: Markup, text: string) =>
    modifyMany((m.subject ?? "") === text.trim() ? [] : [m], (t) => ({ ...t, subject: text.trim() }));
  /** Open a row's Subject or Label cell for typing, showing that column first if it is hidden. */
  const startEdit = (col: "subject" | "label", m: Markup, ids: string[]) => {
    if (!shows(col)) setColVis(col, true);
    setEditing({ id: m.id, col, ids });
  };
  /** A custom column made from the list's own column menu — created AND shown. */
  const addCustomColumn = (name: string, type: MarkupCustomColumnType = "text", formula?: string) => {
    const id = crypto.randomUUID();
    const nextCol: MarkupCustomColumn = { id, name, type, ...(formula ? { formula } : {}) };
    useSettingsStore.getState().update((st) => ({ ...st, markupCustomColumns: [...st.markupCustomColumns, nextCol] }));
    setColVis(`custom:${id}`, true);
  };
  const setCustom = (m: Markup, colId: string, value: string) => {
    if (!activeDocId || (m.custom?.[colId] ?? "") === value) return;
    const custom = { ...(m.custom ?? {}), [colId]: value };
    history.execute(new ModifyMarkupsCommand(activeDocId, [m], [{ ...m, custom }]));
  };
  const patch = (
    m: Markup,
    p: {
      checked?: boolean;
      locked?: boolean;
      hidden?: boolean;
      comments?: string;
      costCode?: string;
      author?: string;
      depth?: number;
      strokeColor?: string;
      fillColor?: string | null;
    },
  ) => {
    if (!activeDocId) return;
    // Skip a no-op (e.g. committing an unchanged Comments edit).
    const changed =
      (p.checked !== undefined && !!p.checked !== !!m.checked) ||
      (p.locked !== undefined && !!p.locked !== !!m.locked) ||
      (p.hidden !== undefined && !!p.hidden !== !!m.hidden) ||
      (p.comments !== undefined && (p.comments ?? "") !== (m.comments ?? "")) ||
      (p.costCode !== undefined && (p.costCode ?? "") !== (m.costCode ?? "")) ||
      (p.author !== undefined && (p.author ?? "") !== (m.author ?? "")) ||
      (p.depth !== undefined && (p.depth || 0) !== (m.depth || 0)) ||
      (p.strokeColor !== undefined && p.strokeColor !== m.strokeColor) ||
      (p.fillColor !== undefined && (p.fillColor ?? null) !== (m.fillColor ?? null));
    if (!changed) return;
    history.execute(new ModifyMarkupsCommand(activeDocId, [m], [{ ...m, ...p }]));
  };

  /**
   * Write a thread change through the SAME command every other panel edit uses,
   * so a reply is undoable beside the markup it hangs on.
   *
   * ⚠ `replies` is deleted rather than set to `[]` when the last one goes. The
   * model's rule is that absent means "no thread" and empty means "a thread with
   * nothing in it" — and the exporter branches on `m.replies?.length`, so an
   * empty array would be written on every save of a markup that never had one.
   */
  const setReplies = (m: Markup, replies: Reply[]) => {
    if (!activeDocId) return;
    const next: Markup = { ...m };
    if (replies.length) next.replies = replies;
    else delete next.replies;
    history.execute(new ModifyMarkupsCommand(activeDocId, [m], [next]));
  };

  /**
   * Save whatever the reply box is holding.
   *
   * ⚠ Blank is a CANCEL, not an empty reply — a stray Enter must not put a
   * nameless empty comment into a file that goes back to a consultant.
   * ⚠ Editing re-checks `canEditReply` at COMMIT time: the box could have been
   * opened before an undo or another session's change took the reply away.
   */
  const commitComposer = () => {
    if (!composer) return;
    const m = markups.find((x) => x.id === composer.markupId);
    const text = composer.text.trim();
    if (!m || !text) { setComposer(null); return; }
    if (composer.editing) {
      const r = (m.replies ?? []).find((x) => x.id === composer.editing);
      if (r && canEditReply(r, me) && r.text !== text) {
        setReplies(m, editReply(m, composer.editing, text, Date.now()));
      }
    } else {
      setReplies(m, addReply(m, {
        id: crypto.randomUUID(),
        author: me,
        text,
        at: Date.now(),
        ...(composer.inReplyTo ? { inReplyTo: composer.inReplyTo } : {}),
      }));
    }
    setComposer(null);
  };

  /**
   * What `markupRowMenu.ts` needs to offer the newer verbs. ⚠ Each line is the handler the
   * rest of the app already uses for that verb — the conductor's duplicate and group, the
   * Layers panel's assign command, the canvas menu's reorder — never a second copy of it.
   */
  const rowMenuDeps: RowMenuDeps = {
    markups,
    layers: scene.layers,
    statusValues,
    typeOf: typeLabel,
    rename: (m) => startEdit("subject", m, [m.id]),
    editLabel: (m, ids) => startEdit("label", m, ids),
    setStatus: setStatusFor,
    openProperties: (ids) => {
      if (activeDocId) setSelection(activeDocId, ids);
      bus.emit("panel:open", { id: "properties" });
    },
    copy: (ids) => {
      // The clipboard copies the SELECTION, so make it these rows first.
      if (activeDocId) setSelection(activeDocId, ids);
      copySelection();
    },
    duplicate: (ids) => void conductor.dispatch("markup.duplicate", { docId: activeDocId ?? undefined, ids }),
    moveToLayer: (ids, layerId) => {
      if (activeDocId) history.execute(new AssignMarkupsToLayerCommand(activeDocId, ids, layerId));
    },
    group: (ids) => void conductor.dispatch("markup.group", { docId: activeDocId ?? undefined, ids }),
    ungroup: (ids) => void conductor.dispatch("markup.ungroup", { docId: activeDocId ?? undefined, ids }),
    reorder: (next) => {
      if (activeDocId && next !== markups) history.execute(new ReorderMarkupsCommand(activeDocId, markups, next));
    },
    select: (ids) => {
      if (activeDocId) setSelection(activeDocId, ids);
    },
  };

  const exportPickupsJson = async (onlyOpen: boolean) => {
    if (!activeDocId) return;
    const docName = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId)?.name ?? "document.pdf";
    const pkg = buildDraftPickupPackage(markups, docName, { onlyOpen });
    const base = docName.replace(/\.pdf$/i, "");
    const fileName = `${base}.pickups.json`;
    const bytes = new TextEncoder().encode(JSON.stringify(pkg, null, 2));
    try {
      if (hasTauri()) {
        const outPath = await pickSaveAnyFile(fileName);
        if (!outPath) return;
        await writeFileBytes(outPath, bytes);
      } else {
        const blob = new Blob([bytes], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        a.click();
        URL.revokeObjectURL(url);
      }
      useAppStore.getState().setNotice(`Exported ${pkg.count} Draft pickup${pkg.count === 1 ? "" : "s"} to ${fileName}.`);
    } catch (e) {
      useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
    }
  };

  const activePlanroomBlobRef = () => {
    if (!activeDocId) return undefined;
    const pr = currentPlanroomSession();
    if (!pr) return undefined;
    const prState = usePlanroomStore.getState();
    const entry = Object.entries(prState.rooms).find(([, r]) => r.localDocId === activeDocId);
    if (!entry) return undefined;
    const [fileId] = entry;
    const file = prState.summary?.files.find((f) => f.fileId === fileId);
    if (!file) return undefined;
    const saved = useSettingsStore.getState().settings.collab.planrooms.find((p) => p.planroomId === pr.planroomId);
    return buildPlanroomRecordBlobRef({
      server: pr.base,
      planroomId: pr.planroomId,
      planroomCode: saved?.code,
      fileId: file.fileId,
      version: file.currentVersion,
      fileName: file.name,
      pdfSha256: file.pdfHash,
      bytes: file.bytes,
    });
  };

  const promoteMarkupsToRecord = async (targets: readonly Markup[]) => {
    if (!activeDocId || targets.length === 0) return;
    try {
      const rt = docRegistry.get(activeDocId);
      const docMeta = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
      const docName = docMeta?.name ?? "document.pdf";
      const pageCount = docMeta?.pageCount ?? rt?.pageLabels?.length ?? 0;
      const pageLabels = Array.from({ length: pageCount }, (_, i) => resolvePageLabel(activeDocId, i, rt?.pageLabels));
      const blobRef = activePlanroomBlobRef();
      const pkg = promoteMarkupsToRecordBundle(targets, {
        documentName: docName,
        pageLabels,
        ...(blobRef ? { blobRef } : {}),
      });
      const json = JSON.stringify(pkg, null, 2);
      const fileName = `${docName.replace(/\.pdf$/i, "")}.record-issues.json`;
      if (hasTauri()) {
        const target = await pickSaveAnyFile(fileName);
        if (!target) return;
        await writeFileBytes(target, new TextEncoder().encode(json));
      } else {
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        a.click();
        URL.revokeObjectURL(url);
      }
      useAppStore.getState().setNotice(
        `Exported ${pkg.count} Record issue${pkg.count === 1 ? "" : "s"} to ${fileName}${blobRef ? ` (SHA-256 ${blobRef.sha256.slice(0, 12)}… attached)` : ""}.`,
      );
    } catch (e) {
      useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
    }
  };

  const pushMarkupsToRecordServer = async (targets: readonly Markup[]) => {
    const pr = currentPlanroomSession();
    if (!activeDocId || !pr || targets.length === 0) return;
    try {
      const rt = docRegistry.get(activeDocId);
      const docMeta = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
      const docName = docMeta?.name ?? "document.pdf";
      const pageCount = docMeta?.pageCount ?? rt?.pageLabels?.length ?? 0;
      const pageLabels = Array.from({ length: pageCount }, (_, i) => resolvePageLabel(activeDocId, i, rt?.pageLabels));
      const blobRef = activePlanroomBlobRef();
      const pkg = promoteMarkupsToRecordBundle(targets, {
        documentName: docName,
        pageLabels,
        ...(blobRef ? { blobRef } : {}),
      });
      const res = await pushRecordPromotionToServer({
        server: pr.base,
        workspace: pr.planroomId,
        pkg,
        actor: currentAuthor(),
        bearerToken: tokenForServer(pr.base) ?? undefined,
      });
      if (!res.ok) {
        useAppStore.getState().setError(`Record push failed: ${res.error}`);
        return;
      }
      useAppStore.getState().setNotice(
        `Pushed ${pkg.count} issue${pkg.count === 1 ? "" : "s"} (${res.accepted} event${res.accepted === 1 ? "" : "s"}) to Record workspace ${pr.planroomId}.`,
      );
    } catch (e) {
      useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
    }
  };

  const applyPendingPickups = () => {
    if (!activeDocId || !pendingPickupPreview) return;
    const { preview, selectedKeys } = pendingPickupPreview;
    const byId = new Map(markups.map((m) => [m.id, m]));
    const before: Markup[] = [];
    const after: Markup[] = [];
    const toCreate: Markup[] = [];
    for (const r of preview.rows) {
      if (!selectedKeys.has(r.key)) continue;
      if (r.changed && r.markupId && r.after) {
        const orig = byId.get(r.markupId);
        if (!orig) continue;
        before.push(orig);
        after.push({ ...orig, ...(r.after as Partial<Markup>) } as Markup);
      } else if (!r.markupId && r.createMarkup && !byId.has(r.createMarkup.id)) {
        toCreate.push(r.createMarkup);
        byId.set(r.createMarkup.id, r.createMarkup);
      }
    }
    if (toCreate.length > 0) {
      history.execute(new AddMarkupsCommand(activeDocId, toCreate));
    }
    if (before.length > 0) {
      history.execute(new ModifyMarkupsCommand(activeDocId, before, after));
    }
    setPendingPickupPreview(null);
    useAppStore.getState().setNotice(
      `Reconciled ${preview.matched} pickup${preview.matched === 1 ? "" : "s"} (${before.length} updated${toCreate.length ? `, ${toCreate.length} added` : ""}${preview.unmatchedCount > toCreate.length ? `, ${preview.unmatchedCount - toCreate.length} unmatched` : ""}).`,
    );
  };

  const importPickupsJson = async () => {
    if (!activeDocId) return;
    try {
      let raw = "";
      if (hasTauri()) {
        const picked = await requestFilePath({
          mode: "open",
          title: "Import Draft / Record Pickups (.json)",
          formats: [{ label: "JSON", extensions: ["json"] }],
        });
        if (!picked) return;
        const buf = await readFileBytes(picked);
        raw = new TextDecoder().decode(new Uint8Array(buf));
      } else {
        const buf = await pickBinaryFile(".json,application/json");
        if (!buf) return;
        raw = new TextDecoder().decode(new Uint8Array(buf));
      }
      const docMeta = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
      const pageCount = docMeta?.pageCount ?? rt?.pageLabels?.length ?? 0;
      const pageLabels = Array.from({ length: pageCount }, (_, i) => resolvePageLabel(activeDocId, i, rt?.pageLabels));
      const pkg = parseDraftPickupPackage(raw, { pageLabels });
      const preview = previewDraftPickupReconcile(markups, pkg, { maxPage: Math.max(0, pageCount - 1) });
      const selectedKeys = new Set(
        preview.rows.filter((r) => (r.changed && r.markupId) || r.createMarkup).map((r) => r.key),
      );
      setPendingPickupPreview({ preview, selectedKeys });
    } catch (e) {
      useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
    }
  };

  const sendMarkupToSequence = (m: Markup) => {
    const textVal =
      ("text" in m && typeof m.text === "string" && m.text) ||
      ("contents" in m && typeof m.contents === "string" && m.contents) ||
      m.comments ||
      "";
    bus.emit("sequence:sendOpen", {
      title: m.subject || typeLabel(m),
      notes: `${textVal ? `${textVal} · ` : ""}p.${m.page + 1}`,
      markupId: m.id,
      page: m.page,
    });
  };

  const openMarkupInDraft = async (m: Markup) => {
    if (!activeDocId) return;
    const docName = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId)?.name ?? "document.pdf";
    const b = markupBounds(m);
    const urls = buildDraftHandoffUrls({
      docName,
      page: m.page,
      ...(b ? { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 } : {}),
    });
    try {
      await openSuiteUrl(hasTauri() ? urls.desktopUrl : urls.webUrl);
    } catch (e) {
      useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
    }
  };

  const copyMarkupDeepLink = async (m: Markup) => {
    if (!activeDocId) return;
    const pr = currentPlanroomSession();
    const prRooms = usePlanroomStore.getState().rooms;
    const prEntry = Object.entries(prRooms).find(([, r]) => r.localDocId === activeDocId);
    const hu = currentHuddleSession();
    const huRooms = useHuddleStore.getState().rooms;
    const huEntry = Object.entries(huRooms).find(([, r]) => r.localDocId === activeDocId);
    let url = `https://redline.amalgative.com/?page=${m.page + 1}&markupId=${encodeURIComponent(m.id)}`;
    if (pr && prEntry) {
      const saved = useSettingsStore.getState().settings.collab.planrooms.find((p) => p.planroomId === pr.planroomId);
      if (saved?.code) {
        url = buildCollabHandoffUrls({
          kind: "planroom",
          server: pr.base,
          code: saved.code,
          fileId: prEntry[0],
          page: m.page,
          markupId: m.id,
        }).webUrl;
      }
    } else if (hu && huEntry) {
      const saved = useSettingsStore.getState().settings.collab.huddles.find((h) => h.huddleId === hu.huddleId);
      if (saved?.code) {
        url = buildCollabHandoffUrls({
          kind: "huddle",
          server: hu.base,
          code: saved.code,
          fileId: huEntry[0],
          page: m.page,
          markupId: m.id,
        }).webUrl;
      }
    }
    try {
      await navigator.clipboard?.writeText(url);
    } catch (e) {
      useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
    }
  };

  const suiteRowMenuItems = (
    m: Markup,
    targets: () => Markup[],
    suffix: string,
    anyLocked: boolean,
  ): ContextMenuItem[] => {
    const pr = currentPlanroomSession();
    const canPushRecord = Boolean(
      pr && isServerServiceEnabled(useServerAuthStore.getState().infos[pr.base], "record"),
    );
    return [
      { label: `Mark “For Pickup”${suffix}`, separatorBefore: true, onClick: () => rowMenuDeps.setStatus(targets(), PICKUP_STATUS_FOR_PICKUP), disabled: anyLocked },
      { label: `Mark “Back-Checked”${suffix}`, onClick: () => rowMenuDeps.setStatus(targets(), PICKUP_STATUS_BACK_CHECKED), disabled: anyLocked },
      { label: "Send to Sequence…", separatorBefore: true, onClick: () => sendMarkupToSequence(m), disabled: !activeDocId },
      { label: `${tr("rec.promoteIssue")}${suffix} (.json)…`, onClick: () => void promoteMarkupsToRecord(targets()), disabled: !activeDocId },
      ...(canPushRecord
        ? [{ label: `${tr("rec.pushServer")}${suffix}`, onClick: () => void pushMarkupsToRecordServer(targets()), disabled: !activeDocId }]
        : []),
      { label: "Open in Draft…", onClick: () => void openMarkupInDraft(m), disabled: !activeDocId },
      { label: "Copy Deep Link", onClick: () => void copyMarkupDeepLink(m), disabled: !activeDocId },
      { label: "Export Open Pickups for Draft (.json)…", onClick: () => void exportPickupsJson(true), disabled: !activeDocId || markups.length === 0 },
    ];
  };

  /**
   * Row menu — the ROADMAP's right-click convention, Bookmarks is the worked
   * example. This is a LIST panel showing markups, so it takes the standard
   * panel-row baseline (primary action · CRUD · panel-specific) rather than the
   * standard MARKUP baseline.
   *
   * ⚠ It is deliberately NOT the canvas menu. `Viewport.contextItemsFor` is a
   * closure over the viewport transform and the click POINT — "Edit text" opens
   * an editor at a canvas position, "Add vertex" needs the point clicked. None
   * of that has a meaning from a list row, and lifting it out to share would
   * mean passing a fake point. The verbs that do survive the move are here, and
   * each calls the same handler the row's own control calls.
   *
   * ⚠ Selection-count aware (convention rule 4): with several rows selected the
   * destructive and visibility verbs act on ALL of them, and say so, because
   * silently acting on one of five is the worse surprise.
   */
  const rowMenuItems = (m: Markup): ContextMenuItem[] => {
    const ids = selected.has(m.id) && selection.length > 1 ? selection : [m.id];
    const n = ids.length;
    const suffix = n > 1 ? ` (${n})` : "";
    const idSet = new Set(ids);
    const targetList = sortedMarkups.filter((x) => idSet.has(x.id));
    const targets = () => targetList;
    const patchAll = (p: Parameters<typeof patch>[1]) => { for (const t of targets()) patch(t, p); };
    // ⚠ A locked markup is locked against edits — the same rule the canvas menu
    // applies by returning no items at all for one.
    const anyLocked = targets().some((x) => x.locked);
    const more = rowMenuExtras(m, targets(), rowMenuDeps);
    const sep = (items: ContextMenuItem[]) => items.map((it, i) => (i === 0 ? { ...it, separatorBefore: true } : it));
    return [
      {
        label: "Go to markup",
        onClick: () => {
          if (!activeDocId) return;
          setSelection(activeDocId, [m.id]);
          // The viewport queues this until that page's raster is up, so setting
          // the page and revealing in one tick is safe.
          revealOnPage({ docId: activeDocId, page: m.page, rect: markupBounds(m), mode: "center" });
        },
        disabled: !activeDocId,
      },
      more.properties,
      {
        /**
         * §543's other half — authoring, shipped in 1.0 (owner's call,
         * 2026-08-20, reversing the 1.1 deferral once the engine and the round
         * trip were proven against Revu).
         *
         * ⚠ Singular even with several rows selected. Every other verb in this
         * menu is selection-count aware, but one comment posted verbatim onto
         * five unrelated markups is not a thing a reviewer means, and the
         * `suffix` convention would promise exactly that.
         */
        label: "Reply…",
        separatorBefore: true,
        onClick: () => setComposer({ markupId: m.id, text: "" }),
        disabled: !activeDocId || !!m.locked,
      },
      ...sep(more.edit),
      {
        label: (m.checked ? "Uncheck" : "Check") + suffix,
        onClick: () => patchAll({ checked: !m.checked }),
        disabled: anyLocked,
      },
      ...sep(more.clipboard),
      {
        label: `Delete${suffix}`,
        onClick: () => {
          if (!activeDocId) return;
          // ⚠ Pass IDS and let the command decide. It skips markups locked
          // directly OR via their layer — a second filter here would disagree
          // with it about layer-locking and delete nothing while looking fine.
          history.execute(new DeleteMarkupsCommand(activeDocId, ids));
        },
        // ⚠ Direct locks only. Layer-locking is the command's call, and
        // duplicating that rule here is exactly how the two would drift.
        disabled: !activeDocId || targets().every((x) => x.locked),
      },
      ...sep(more.arrange),
      { ...more.select, separatorBefore: true },
      {
        label: (m.hidden ? "Show" : "Hide") + suffix,
        separatorBefore: true,
        onClick: () => patchAll({ hidden: !m.hidden }),
      },
      {
        label: (m.locked ? "Unlock" : "Lock") + suffix,
        onClick: () => patchAll({ locked: !m.locked }),
      },
      ...suiteRowMenuItems(m, targets, suffix, anyLocked),
    ];
  };

  /* ── the column header's own menu ────────────────────────────────────────── */

  const [headMenu, setHeadMenu] = useState<{ x: number; y: number; col: string } | null>(null);
  /** The custom column whose header is open for typing a new name. */
  const [renamingCol, setRenamingCol] = useState<string | null>(null);
  // ⚠ Named, not inline, for the reason `openGroupMenu` gives above: the header is drawn
  // before the rows, and an inline handler here ends the slice that guard reads.
  const openHeadMenu = (e: React.MouseEvent, col: string) => {
    e.preventDefault();
    setHeadMenu({ x: e.clientX, y: e.clientY, col });
  };
  const customIdOf = (c: ColumnDef) => (c.id.startsWith("custom:") ? c.id.slice("custom:".length) : null);
  const renameColumn = (c: ColumnDef, name: string) => {
    const id = customIdOf(c);
    const next = name.trim();
    // A blank name is a cancel — a column with no heading cannot be found again to rename it.
    if (!id || !next || next === c.label) return;
    useSettingsStore.getState().update((st) => ({
      ...st,
      markupCustomColumns: st.markupCustomColumns.map((cc) => (cc.id === id ? { ...cc, name: next } : cc)),
    }));
  };
  /**
   * ⚠ Asks first ONLY when this document has something in the column. The column is a
   * setting, so removing it is not an undo step; each markup keeps what was typed, but with
   * the column gone nothing shows it. An empty column goes without a question.
   */
  const deleteColumn = async (c: ColumnDef) => {
    const id = customIdOf(c);
    if (!id) return;
    const filled = markups.filter((m) => (m.custom?.[id] ?? "") !== "").length;
    if (
      filled > 0 &&
      !(await confirmAction({
        message: `Delete column “${c.label}”? ${filled} markup${filled === 1 ? "" : "s"} have values in it. This can't be undone.`,
        confirmLabel: "Delete Column",
      }))
    )
      return;
    if (useLayoutStore.getState().markupsSortCol === c.id) setSort(null, 1);
    if (useLayoutStore.getState().markupsGroupBy === c.id) setGroupBy(null);
    useSettingsStore.getState().update((st) => ({ ...st, markupCustomColumns: st.markupCustomColumns.filter((cc) => cc.id !== id) }));
  };
  const headMenuItems = (c: ColumnDef): ContextMenuItem[] => {
    const canGroup = !c.alwaysOn && !!(c.sort || c.group);
    const grouped = groupBy === c.id;
    const noSort = c.sort ? {} : { disabled: true, title: "Not sortable" };
    return [
      { label: "Sort Ascending", checked: sortCol === c.id && sortDir === 1, onClick: () => setSort(c.id, 1), ...noSort },
      { label: "Sort Descending", checked: sortCol === c.id && sortDir === -1, onClick: () => setSort(c.id, -1), ...noSort },
      { label: "Clear Sort", onClick: () => setSort(null, 1), disabled: sortCol === null },
      {
        label: grouped ? "Stop Grouping" : "Group by This Column",
        separatorBefore: true,
        onClick: () => setGroupBy(grouped ? null : c.id),
        disabled: !canGroup,
      },
      {
        label: "Hide This Column",
        separatorBefore: true,
        onClick: () => setColVis(c.id, false),
        ...(c.alwaysOn ? { disabled: true, title: "Required column" } : {}),
      },
      {
        label: "Reset Column Widths",
        disabled: Object.keys(colWidths).length === 0,
        onClick: () => resetColWidths(),
      },
      ...(customIdOf(c)
        ? [
            { label: "Rename Column", separatorBefore: true, onClick: () => setRenamingCol(c.id) },
            {
              label: tr("markups.editColumn"),
              onClick: () => {
                const cid = customIdOf(c);
                const def = cid ? customCols.find((x) => x.id === cid) : undefined;
                if (!def) return;
                setEditingCustomColId(def.id);
                setEditColDraft({
                  name: def.name ?? "",
                  formula: def.formula ?? "",
                  unit: def.unit ?? "",
                  decimals: def.decimals !== undefined ? String(def.decimals) : "2",
                  currency: Boolean(def.currency),
                  includeInTotal: def.includeInTotal !== false,
                });
              },
            },
            { label: "Delete Column", onClick: () => void deleteColumn(c) },
          ]
        : []),
    ];
  };

  const ctxFor = (index: number): CellCtx => ({
    index,
    bookmarkOf,
    pageLabelOf,
    layerNameOf,
    calOf,
    units,
    setStatus,
    statusValues,
    setCustom,
    setLabel,
    setSubject,
    editing,
    endEdit: () => setEditing(null),
    patch,
  });

  // Text search: case-insensitive substring over each markup's shown fields.
  const filteredMarkups = useMemo(() => {
    let base = conflictsOnly ? markups.filter(isSlipConflictMarkup) : markups;
    if (statusFilter === "__open__") {
      base = base.filter((m) => !/^(completed|accepted|cancelled|closed|resolved)$/i.test((m.status ?? "").trim()));
    } else if (statusFilter) {
      base = base.filter((m) => (m.status ?? "") === statusFilter);
    }
    if (uncheckedOnly) {
      base = base.filter((m) => !m.checked);
    }
    if (measurementsOnly) {
      base = base.filter((m) =>
        m.type === "length" || m.type === "polylength" || m.type === "area" || m.type === "count" || m.type === "lengthdim" || m.type === "arc",
      );
    }
    if (currentPageOnly) {
      base = base.filter((m) => m.page === activePage);
    }
    if (!q) return base;
    const labelOf = (p: number) => resolvePageLabel(activeDocId, p, rt?.pageLabels);
    return base.filter((m) =>
      [
        typeLabel(m),
        m.subject,
        m.author,
        m.costCode ?? "",
        formatDate(m.createdAt),
        String(m.page + 1),
        labelOf(m.page),
        bookmarkMap.get(m.page) ?? "",
        m.status ?? "",
        m.comments ?? "",
        markupLabel(m),
        ...Object.values(m.custom ?? {}),
        ...customCols.map((cc) => evaluateCustomColumn(cc, m, customCols, docCal).text),
      ]
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markups, conflictsOnly, statusFilter, uncheckedOnly, measurementsOnly, currentPageOnly, activePage, q, bookmarkMap, rt?.pageLabels, customCols, docCal]);

  // View-only sort (never mutates scene order). Stable: ties keep insertion
  // order. The row number (#) then reflects the sorted position.
  const sortedMarkups = useMemo(() => {
    const col = sortCol ? allColumns.find((c) => c.id === sortCol) : undefined;
    if (!col?.sort) return filteredMarkups;
    const ctx: ColCtx = { bookmarkOf: (p) => bookmarkMap.get(p) ?? "", pageLabelOf, layerNameOf, calOf, units };
    return filteredMarkups
      .map((m, i) => ({ m, i, k: col.sort!(m, ctx) }))
      .sort((a, b) => compareKeys(a.k, b.k) * sortDir || a.i - b.i)
      .map((x) => x.m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filteredMarkups, sortCol, sortDir, bookmarkMap, allColumns, rt?.pageLabels]);

  // Group by (owner, 2026-10-03): any column that can be sorted can be grouped by. A view,
  // like the sort — it never changes the scene, and the rows inside a group keep the sort.
  const groupableColumns = useMemo(() => toggleableColumns.filter((c) => c.sort || c.group), [toggleableColumns]);
  const groupCol = groupBy ? groupableColumns.find((c) => c.id === groupBy) : undefined;
  const shownRows = useMemo(() => {
    if (!groupCol) return sortedMarkups.map((row, index) => ({ kind: "row" as const, row, index }));
    const ctx: ColCtx = { bookmarkOf: (p) => bookmarkMap.get(p) ?? "", pageLabelOf, layerNameOf, calOf, units };
    const keyOf = (m: Markup) => (groupCol.group ? groupCol.group(m, ctx) : String(groupCol.sort!(m, ctx)));
    return displayRows(groupRows(sortedMarkups, keyOf), foldedGroups);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedMarkups, groupCol, foldedGroups, bookmarkMap, rt?.pageLabels]);
  const toggleGroup = (key: string) =>
    setFoldedGroups((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(420);
  const scrollRafRef = useRef<number | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const updateH = () => {
      if (el.clientHeight > 0) setViewportHeight(el.clientHeight);
    };
    updateH();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(updateH);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    },
    [],
  );

  const pinnedRowIndices = useMemo(() => {
    if (!composer) return [];
    const idx = shownRows.findIndex((entry) => entry.kind === "row" && entry.row.id === composer.markupId);
    return idx >= 0 ? [idx] : [];
  }, [composer, shownRows]);

  const virtualWin = useMemo(
    () =>
      computeVirtualWindow({
        totalCount: shownRows.length,
        scrollTop,
        viewportHeight,
        rowHeight: 26,
        overscan: 18,
        threshold: 120,
        pinnedIndices: pinnedRowIndices,
      }),
    [shownRows.length, scrollTop, viewportHeight, pinnedRowIndices],
  );

  const virtualOrderIndices = useMemo(
    () => [...virtualWin.pinnedBefore, ...virtualWin.indices, ...virtualWin.pinnedAfter],
    [virtualWin.pinnedBefore, virtualWin.indices, virtualWin.pinnedAfter],
  );
  const handleListScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const top = e.currentTarget.scrollTop;
    if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      setScrollTop(top);
    });
  };

  const totalCustomCols = useMemo(
    () =>
      customCols.filter((cc) => {
        const t = cc.type ?? "text";
        return (t === "number" || t === "formula") && cc.includeInTotal !== false && shows(`custom:${cc.id}`);
      }),
    // shows closes over visibleColumns; keep aligned
    [customCols, visibleColumns], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const customTotalsFor = (scope: readonly Markup[]) =>
    totalCustomCols
      .map((cc) => {
        let sum = 0;
        let count = 0;
        for (const m of scope) {
          const ev = evaluateCustomColumn(cc, m, customCols, docCal);
          if (ev.num !== null && Number.isFinite(ev.num)) {
            sum += ev.num;
            count++;
          }
        }
        return count > 0 ? { id: cc.id, name: cc.name || "(unnamed)", text: formatCustomNumber(sum, cc) } : null;
      })
      .filter((x): x is { id: string; name: string; text: string } => x !== null);

  const groupedMarkups = useMemo(() => {
    if (!groupCol) return new Map<string, Markup[]>();
    const ctx: ColCtx = { bookmarkOf: (p) => bookmarkMap.get(p) ?? "", pageLabelOf, layerNameOf, calOf, units };
    const keyOf = (m: Markup) => (groupCol.group ? groupCol.group(m, ctx) : String(groupCol.sort!(m, ctx)));
    const map = new Map<string, Markup[]>();
    for (const m of sortedMarkups) {
      const k = keyOf(m);
      let list = map.get(k);
      if (!list) {
        list = [];
        map.set(k, list);
      }
      list.push(m);
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedMarkups, groupCol, bookmarkMap, rt?.pageLabels, customCols, docCal]);

  const subtotals = useMemo(() => {
    const scope = selected.size > 0 ? sortedMarkups.filter((m) => selected.has(m.id)) : sortedMarkups;
    if (scope.length === 0) return null;
    let totalLen = 0;
    let lenCount = 0;
    let lenCal: ScaleCalibration | null = null;
    let uncalLenPt = 0;
    let uncalLenCount = 0;
    let totalArea = 0;
    let areaCount = 0;
    let areaCal: ScaleCalibration | null = null;
    let uncalAreaPt = 0;
    let uncalAreaCount = 0;
    let totalVolDisplay = 0;
    let volCount = 0;
    let countTotal = 0;
    const volUnit = displayLengthUnit(units);
    for (const m of scope) {
      if (m.type === "count") {
        countTotal++;
        continue;
      }
      const cal = calOf(m);
      const meas = computeMeasurement(m, cal);
      if (!meas) continue;
      if (!meas.calibrated || !cal) {
        if (meas.kind === "length") {
          uncalLenPt += meas.value;
          uncalLenCount++;
        } else if (meas.kind === "area") {
          uncalAreaPt += meas.value;
          uncalAreaCount++;
        }
        continue;
      }
      if (meas.kind === "length") {
        if (!lenCal) lenCal = cal;
        totalLen += convertLength(meas.value, cal.unit, lenCal.unit);
        lenCount++;
      } else if (meas.kind === "area") {
        if (!areaCal) areaCal = cal;
        totalArea += convertArea(meas.value, cal.unit, areaCal.unit);
        areaCount++;
        if (m.type === "area" && m.depth != null && Number.isFinite(m.depth) && m.depth > 0) {
          totalVolDisplay += convertArea(meas.value, cal.unit, volUnit) * m.depth;
          volCount++;
        }
      }
    }
    const customTotals = customTotalsFor(scope);
    if (
      lenCount === 0 &&
      uncalLenCount === 0 &&
      areaCount === 0 &&
      uncalAreaCount === 0 &&
      volCount === 0 &&
      countTotal === 0 &&
      customTotals.length === 0
    ) {
      return null;
    }
    return {
      isSelection: selected.size > 0,
      lengthText:
        lenCal && lenCount > 0
          ? formatLength(totalLen, lenCal, units)
          : uncalLenCount > 0
            ? `${uncalLenPt.toFixed(1)} pt`
            : null,
      areaText:
        areaCal && areaCount > 0
          ? formatArea(totalArea, areaCal, units)
          : uncalAreaCount > 0
            ? `${uncalAreaPt.toFixed(1)} pt²`
            : null,
      volumeText:
        volCount > 0
          ? units.showUnits
            ? `${totalVolDisplay.toFixed(units.decimalPlaces)} ${volumeUnitLabel(units)}`
            : totalVolDisplay.toFixed(units.decimalPlaces)
          : null,
      countTotal,
      customTotals,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sortedMarkups, selected, calOf, units, totalCustomCols, customCols, docCal]);

  /**
   * **The panel's BACKGROUND menu — what a right-click on empty space offers.**
   *
   * ⚠⚠ **This panel was EXEMPT from the background-menu sweep, and the exemption
   * was right about its own reasoning and wrong about its conclusion.** It said:
   * nothing here makes a markup, so there is no create verb; the two panel-scoped
   * verbs are exports needing a save dialog; *"the weakest exemption here: Select
   * All would be defensible."*
   *
   * ⚠ Select All alone would NOT have been defensible, and the criterion in
   * `panelMenu.test.ts` is why: *a menu of permanently-disabled rows is worse
   * than none.* A background menu exists for the state with no row to
   * right-click — and in that state there is nothing to select, so Select All is
   * the greyed row the rule warns about.
   *
   * ⚠⚠ **What earns it is the OTHER empty state, which this panel already
   * distinguishes in its own message:** `q && markups.length > 0` renders *"No
   * markups match …"*. A filter can hide every row, and then the panel shows no
   * rows, offers no row to right-click, and the one thing wanted — clear the
   * filter — is reachable only by finding a small icon in the header gutter.
   * That is a verb that acts without a row, enabled exactly when the surface is
   * otherwise a dead end.
   */
  const bgItems = [
    actionItem("selection.all", {}, {
      label: "Select All",
      disabled: sortedMarkups.length === 0,
      title: sortedMarkups.length === 0
        ? (q ? "No matching markups" : "No markups")
        : undefined,
    }),
    uiItem(
      "Clear search",
      "panel-local filter state — `search` lives in this component and no conductor action owns it",
      () => { setSearch(""); setSearchOpen(false); },
      {
        disabled: !q,
        separatorBefore: true,
        ...(q ? {} : { title: "No active search" }),
      },
    ),
    uiItem(
      searchOpen ? "Hide search" : "Search markups…",
      "toggles this panel's own search box — a UI affordance, not a scriptable capability",
      () => setSearchOpen((o) => !o),
    ),
    uiItem(
      "Export Open Pickups for Draft (.json)…",
      "interop export of open pickup markups for Amalgative Draft — panel export, not a conductor action",
      () => void exportPickupsJson(true),
      {
        separatorBefore: true,
        disabled: !activeDocId || markups.length === 0,
      },
    ),
    uiItem(
      "Draft Revision Round-Trip…",
      "opens Draft Revision Round-Trip swipe diff & back-check queue dialog",
      () => bus.emit("draft:revisionRoundTrip", undefined),
      {
        disabled: !activeDocId,
      },
    ),
    uiItem(
      "Import Draft / Record Pickups (.json)…",
      "interop import of updated pickup statuses from Amalgative Draft — panel import, not a conductor action",
      () => void importPickupsJson(),
      {
        disabled: !activeDocId || markups.length === 0,
      },
    ),
  ];

  const topSpacerStyle = virtualWin.topSpacerPx > 0 ? { height: virtualWin.topSpacerPx } : undefined;
  const bottomSpacerStyle = virtualWin.bottomSpacerPx > 0 ? { height: virtualWin.bottomSpacerPx } : undefined;
  const hasCustomColWidths = Object.keys(colWidths).length > 0;
  const DEFAULT_COL_WIDTHS: Record<string, number> = {
    num: 42,
    type: 96,
    subject: 150,
    label: 110,
    author: 110,
    date: 132,
    page: 56,
    pageLabel: 82,
    bookmark: 120,
    layer: 100,
    color: 56,
    fill: 56,
    status: 118,
    checked: 52,
    locked: 52,
    comments: 160,
    costCode: 96,
    length: 84,
    area: 84,
    volume: 84,
    count: 64,
    depth: 68,
    slope: 68,
    riseDrop: 74,
    room: 96,
  };
  const colWidthStyle = (id: string): { width: number } | undefined =>
    hasCustomColWidths ? { width: colWidths[id] ?? DEFAULT_COL_WIDTHS[id] ?? 110 } : undefined;
  const handleColResizeDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    const colId = e.currentTarget.dataset.colId;
    const th = e.currentTarget.closest("th");
    if (!colId || !th) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = colWidths[colId] ?? Math.round(th.getBoundingClientRect().width);
    const rtl = document.documentElement.dir === "rtl";
    const onMove = (mv: PointerEvent) => {
      const dx = rtl ? startX - mv.clientX : mv.clientX - startX;
      setColWidth(colId, startW + dx);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  const handleColResizeDblClick = (e: React.MouseEvent<HTMLSpanElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const colId = e.currentTarget.dataset.colId;
    if (colId) setColWidth(colId, null);
  };
  const stopColResizeClick = (e: React.MouseEvent<HTMLSpanElement>) => {
    e.stopPropagation();
  };

  const copySelectedAsTsv = () => {
    const rowsToCopy = sortedMarkups.filter((m) => selected.has(m.id));
    if (rowsToCopy.length === 0) return;
    const skipCols = new Set(["num", "color", "fill", "room", "check", "lock"]);
    const cols = visibleColumns.filter((c) => !skipCols.has(c.id));
    if (cols.length === 0) return;
    const clean = (v: string) => v.replace(/[\t\r\n]+/g, " ").trim();
    const cellText = (m: Markup, colId: string): string => {
      if (colId.startsWith("custom:")) {
        const ccId = colId.slice("custom:".length);
        const cc = customCols.find((x) => x.id === ccId);
        if (!cc) return "";
        if ((cc.type ?? "text") === "formula" || (cc.type ?? "text") === "number") {
          return evaluateCustomColumn(cc, m, customCols, docCal).text;
        }
        return m.custom?.[cc.id] ?? "";
      }
      const cal = calOf(m);
      const meas = computeMeasurement(m, cal);
      switch (colId) {
        case "type":
          return typeLabel(m);
        case "subject":
          return m.subject ?? "";
        case "label":
          return markupLabel(m);
        case "author":
          return m.author ?? "";
        case "date":
          return formatDate(m.createdAt);
        case "page":
          return String(m.page + 1);
        case "pageLabel":
          return pageLabelOf(m.page);
        case "bookmark":
          return bookmarkMap.get(m.page) ?? "";
        case "status":
          return m.status ?? "";
        case "costCode":
          return m.costCode ?? "";
        case "comments":
          return m.comments ?? "";
        case "layer":
          return layerNameOf(m.layerId);
        case "length":
          return meas && meas.kind === "length" ? (cal ? formatLength(meas.value, cal, units) : `${meas.value.toFixed(1)} pt`) : "";
        case "area":
          return meas && meas.kind === "area" ? (cal ? formatArea(meas.value, cal, units) : `${meas.value.toFixed(1)} pt²`) : "";
        case "count":
          return m.type === "count" ? "1" : "";
        case "measurement":
          if (m.type === "count") return "1";
          if (!meas) return "";
          return meas.kind === "area"
            ? cal ? formatArea(meas.value, cal, units) : `${meas.value.toFixed(1)} pt²`
            : cal ? formatLength(meas.value, cal, units) : `${meas.value.toFixed(1)} pt`;
        case "unit":
          if (m.type === "count") return "EA";
          if (!meas) return "";
          return meas.kind === "area" ? (cal ? displayLengthUnit(units) + "²" : "pt²") : (cal ? displayLengthUnit(units) : "pt");
        default:
          return "";
      }
    };
    const header = cols.map((c) => clean(c.label)).join("\t");
    const body = rowsToCopy.map((m) => cols.map((c) => clean(cellText(m, c.id))).join("\t"));
    const tsv = [header, ...body].join("\n");
    const flash = (msg: string) => {
      setCopiedTsvMsg(msg);
      if (copiedTsvTimerRef.current !== null) window.clearTimeout(copiedTsvTimerRef.current);
      copiedTsvTimerRef.current = window.setTimeout(() => setCopiedTsvMsg(null), 2500);
    };
    const fallbackCopy = () => {
      try {
        const ta = document.createElement("textarea");
        ta.value = tsv;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        /* ignore restricted headless clipboard */
      }
      flash(`Copied ${rowsToCopy.length} row${rowsToCopy.length === 1 ? "" : "s"} (TSV)`);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(tsv).then(
        () => flash(`Copied ${rowsToCopy.length} row${rowsToCopy.length === 1 ? "" : "s"} (TSV)`),
        fallbackCopy,
      );
    } else {
      fallbackCopy();
    }
  };

  return (
    <div
      className="mk-list"
      tabIndex={-1}
      onKeyDown={(e) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target as HTMLElement | null)?.isContentEditable) return;
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "c") {
          if (selection.length > 0) {
            e.preventDefault();
            copySelectedAsTsv();
          }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "a") {
          if (!activeDocId || sortedMarkups.length === 0) return;
          e.preventDefault();
          setSelection(activeDocId, sortedMarkups.map((x) => x.id));
          lastClickedIdRef.current = sortedMarkups[sortedMarkups.length - 1]!.id;
          return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Home" || e.key === "End") {
          if (!activeDocId || sortedMarkups.length === 0) return;
          e.preventDefault();
          const curId = lastClickedIdRef.current ?? selection[selection.length - 1] ?? null;
          const curIdx = curId ? sortedMarkups.findIndex((x) => x.id === curId) : -1;
          let nextIdx: number;
          if (e.key === "Home") nextIdx = 0;
          else if (e.key === "End") nextIdx = sortedMarkups.length - 1;
          else if (e.key === "ArrowDown") nextIdx = curIdx < 0 ? 0 : Math.min(sortedMarkups.length - 1, curIdx + 1);
          else nextIdx = curIdx < 0 ? sortedMarkups.length - 1 : Math.max(0, curIdx - 1);
          const target = sortedMarkups[nextIdx];
          if (!target) return;
          if (e.shiftKey && curId && curIdx >= 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            const anchorId = selection[0] ?? curId;
            const anchorIdx = sortedMarkups.findIndex((x) => x.id === anchorId);
            if (anchorIdx >= 0) {
              const [lo, hi] = anchorIdx <= nextIdx ? [anchorIdx, nextIdx] : [nextIdx, anchorIdx];
              setSelection(activeDocId, sortedMarkups.slice(lo, hi + 1).map((x) => x.id));
              lastClickedIdRef.current = target.id;
            }
          } else {
            lastClickedIdRef.current = target.id;
            setSelection(activeDocId, [target.id]);
            revealOnPage({ docId: activeDocId, page: target.page, rect: markupBounds(target), mode: "center" });
          }
          requestAnimationFrame(() => {
            const row = scrollRef.current?.querySelector<HTMLElement>(`tr[data-markup-id="${CSS.escape(target.id)}"]`);
            row?.scrollIntoView({ block: "nearest" });
          });
          return;
        }
        if (selection.length === 0) return;
        if (e.key === " " || e.key === "Spacebar") {
          const lm = layerMap(scene.layers);
          const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
          if (unlocked.length > 0) {
            e.preventDefault();
            const allChecked = unlocked.every((m) => m.checked);
            for (const m of unlocked) patch(m, { checked: !allChecked });
          }
          return;
        }
        if (e.key === "Enter" && activeDocId) {
          const primary = markups.find((m) => m.id === selection[selection.length - 1]);
          if (primary) {
            e.preventDefault();
            revealOnPage({ docId: activeDocId, page: primary.page, rect: markupBounds(primary), mode: "center" });
          }
          return;
        }
        if (e.key === "F2") {
          const primary = markups.find((m) => m.id === selection[selection.length - 1]);
          if (primary && visibleColumns.some((c) => c.id === "subject")) {
            e.preventDefault();
            setEditing({ id: primary.id, col: "subject", ids: [primary.id] });
          }
          return;
        }
        if (e.key >= "1" && e.key <= "5") {
          const idx = Number(e.key);
          const nextStatus = idx === 5 ? "" : (statusValues[idx] ?? null);
          if (nextStatus === null) return;
          const lm = layerMap(scene.layers);
          const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
          if (unlocked.length > 0) {
            e.preventDefault();
            setStatusFor(unlocked, nextStatus);
          }
        }
      }}
    >
      {searchOpen && (
        <div className="mk-searchbar">
          <input
            ref={searchRef}
            className="mk-search-input"
            type="text"
            autoFocus
            placeholder={tr("mklist.searchPlaceholder")}
            value={search}
            aria-label={tr("mklist.searchAria")}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearch("");
                setSearchOpen(false);
              }
            }}
          />
          {search && (
            <button
              className="mk-search-clear"
              aria-label={tr("mklist.clearSearchAria")}
              title={tr("mklist.clearTitle")}
              onClick={() => {
                setSearch("");
                searchRef.current?.focus();
              }}
            >
              ×
            </button>
          )}
          <span className="mk-search-count">
            {sortedMarkups.length}/{markups.length}
          </span>
        </div>
      )}
      {/* ⚠⚠⚠ THE COLUMN IS HIDDEN BY DEFAULT, SO WITHOUT THIS LINE NOBODY SEES
          THE BADGE. A column nobody has turned on is not a surface; this is what
          makes the displaced markups discoverable at the moment they exist, and
          it disappears when there are none. */}
      {displacedCount > 0 ? (
        <p className="pnl-note pnl-note--warn" data-testid="mk-displaced-note">
          {`${displacedCount} local markup${displacedCount === 1 ? "" : "s"} not in Room. `}
          <button type="button" className="pnl-linkbtn" onClick={() => setColVis("room", true)}>
            Show Room column
          </button>
        </p>
      ) : null}
      {pendingPickupPreview ? (
        <div className="mk-pickup-preview" data-testid="draft-pickup-preview">
          <div className="mk-pickup-preview-head">
            <span>
              <strong>Pickups Preview:</strong> {pendingPickupPreview.preview.matched} matched ·{" "}
              {pendingPickupPreview.preview.changedCount} changed
              {pendingPickupPreview.preview.createCount ? ` · ${pendingPickupPreview.preview.createCount} new` : ""}
              {pendingPickupPreview.preview.unmatchedCount > pendingPickupPreview.preview.createCount
                ? ` · ${pendingPickupPreview.preview.unmatchedCount - pendingPickupPreview.preview.createCount} unmatched`
                : ""}
            </span>
            <span className="mk-pickup-preview-actions">
              <button
                type="button"
                className="pnl-btn pnl-btn--sm"
                data-testid="draft-pickup-apply"
                disabled={pendingPickupPreview.selectedKeys.size === 0}
                onClick={applyPendingPickups}
              >
                Apply Selected ({pendingPickupPreview.selectedKeys.size})
              </button>
              <button
                type="button"
                className="tool"
                data-testid="draft-pickup-cancel"
                onClick={() => setPendingPickupPreview(null)}
              >
                Cancel
              </button>
            </span>
          </div>
          <div className="mk-pickup-preview-list">
            {pendingPickupPreview.preview.rows.map((r) => (
              <label key={r.key} className="mk-pickup-preview-row">
                <input
                  type="checkbox"
                  disabled={!((r.changed && r.markupId) || r.createMarkup)}
                  checked={pendingPickupPreview.selectedKeys.has(r.key)}
                  onChange={(e) => {
                    const next = new Set(pendingPickupPreview.selectedKeys);
                    if (e.target.checked) next.add(r.key);
                    else next.delete(r.key);
                    setPendingPickupPreview({ ...pendingPickupPreview, selectedKeys: next });
                  }}
                />
                <span>p.{r.page + 1}</span>
                <span className={`mk-pickup-badge mk-pickup-badge--${r.matchBy}`}>
                  {r.matchBy === "id" ? "ID" : r.matchBy === "spatial" ? "Spatial" : r.createMarkup ? "New" : "Unmatched"}
                </span>
                <span>{r.subject}</span>
                <span className="pnl-sub">
                  {r.currentStatus || "None"} → {r.incomingStatus || "—"}
                </span>
              </label>
            ))}
          </div>
        </div>
      ) : null}
      {conflictMarkups.length > 0 && (() => {
        const curIdx = Math.max(0, conflictMarkups.findIndex((m) => selected.has(m.id)));
        const activeConflict = conflictMarkups[curIdx]!;
        const jumpConflict = (nextIdx: number) => {
          if (!activeDocId) return;
          const m = conflictMarkups[(nextIdx + conflictMarkups.length) % conflictMarkups.length]!;
          useSceneStore.getState().setSelection(activeDocId, [m.id]);
          useDocumentsStore.getState().setCurrentPage(activeDocId, m.page);
          revealOnPage({ docId: activeDocId, page: m.page, rect: markupBounds(m), mode: "center" });
        };
        return (
          <div className="mk-conflict-bar" data-testid="mk-slip-conflict-bar">
            <span className="mk-conflict-bar-label">
              {conflictMarkups.length} slip-sheet conflict{conflictMarkups.length === 1 ? "" : "s"}
            </span>
            <div className="mk-conflict-bar-actions">
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${conflictsOnly ? " active" : ""}`}
                data-testid="mk-conflict-filter-btn"
                onClick={() => setConflictsOnly((v) => !v)}
              >
                {conflictsOnly ? "Show All" : "Filter"}
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="mk-conflict-prev"
                onClick={() => jumpConflict(curIdx - 1)}
              >
                Prev
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="mk-conflict-next"
                onClick={() => jumpConflict(curIdx + 1)}
              >
                Next
              </button>
              <button
                type="button"
                className="pnl-btn pnl-btn--sm"
                data-testid="mk-conflict-accept"
                onClick={() => {
                  if (!activeDocId) return;
                  const after = { ...activeConflict, ...buildConflictResolvePatch(activeConflict, "accept") } as Markup;
                  history.execute(new ModifyMarkupsCommand(activeDocId, [activeConflict], [after]));
                }}
              >
                Accept
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="mk-conflict-reviewed"
                onClick={() => {
                  if (!activeDocId) return;
                  const after = { ...activeConflict, ...buildConflictResolvePatch(activeConflict, "reviewed") } as Markup;
                  history.execute(new ModifyMarkupsCommand(activeDocId, [activeConflict], [after]));
                }}
              >
                Reviewed
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm danger"
                data-testid="mk-conflict-delete"
                onClick={() => {
                  if (!activeDocId) return;
                  history.execute(new DeleteMarkupsCommand(activeDocId, [activeConflict.id]));
                }}
              >
                Delete
              </button>
            </div>
          </div>
        );
      })()}
      {editingCustomColId && (() => {
        const def = customCols.find((c) => c.id === editingCustomColId);
        if (!def) return null;
        const isFormula = (def.type ?? "text") === "formula";
        const isNum = isFormula || def.type === "number";
        const fErr = isFormula && editColDraft.formula.trim() ? validateFormula(editColDraft.formula, customCols, def.id) : null;
        return (
          <div className="pnl-toolbar mk-batch-bar" data-testid="mk-col-editor">
            <span className="hint"><strong>Edit Column</strong></span>
            <input
              type="text"
              className="pnl-inp"
              aria-label={tr("mklist.colNameAria")}
              value={editColDraft.name}
              onChange={(e) => setEditColDraft((d) => ({ ...d, name: e.target.value }))}
            />
            {isFormula && (
              <>
                <input
                  type="text"
                  className="pnl-inp"
                  aria-label={tr("mklist.colFormulaAria")}
                  placeholder={tr("mklist.colFormulaPlaceholder")}
                  value={editColDraft.formula}
                  onChange={(e) => setEditColDraft((d) => ({ ...d, formula: e.target.value }))}
                />
                <span className="pnl-row-wrap" data-testid="mk-formula-presets">
                  {[
                    { label: "+10% Waste", expr: "length * 1.1" },
                    { label: "+5% Area", expr: "area * 1.05" },
                    { label: "Vol (A×D)", expr: "area * depth" },
                    { label: "Count × 100", expr: "count * 100" },
                  ].map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      className="pnl-linkbtn"
                      title={`Set formula to ${p.expr}`}
                      onClick={() => setEditColDraft((d) => ({ ...d, formula: p.expr }))}
                    >
                      {p.label}
                    </button>
                  ))}
                </span>
              </>
            )}
            {isNum && (
              <>
                <input
                  type="text"
                  className="pnl-inp"
                  aria-label={tr("mklist.colUnitAria")}
                  placeholder={tr("mklist.colUnitPlaceholder")}
                  value={editColDraft.unit}
                  onChange={(e) => setEditColDraft((d) => ({ ...d, unit: e.target.value }))}
                />
                <input
                  type="number"
                  min={0}
                  max={6}
                  className="pnl-inp dlg-num-xs"
                  aria-label={tr("mklist.decimalsAria")}
                  value={editColDraft.decimals}
                  onChange={(e) => setEditColDraft((d) => ({ ...d, decimals: e.target.value }))}
                />
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    checked={editColDraft.currency}
                    onChange={(e) => setEditColDraft((d) => ({ ...d, currency: e.target.checked }))}
                  />
                  $
                </label>
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    checked={editColDraft.includeInTotal}
                    onChange={(e) => setEditColDraft((d) => ({ ...d, includeInTotal: e.target.checked }))}
                  />
                  Total
                </label>
              </>
            )}
            {fErr && <span className="hint warn">{fErr}</span>}
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              disabled={Boolean(fErr) || !editColDraft.name.trim()}
              onClick={() => {
                const dec = Number(editColDraft.decimals);
                useSettingsStore.getState().update((st) => ({
                  ...st,
                  markupCustomColumns: st.markupCustomColumns.map((c) =>
                    c.id === def.id
                      ? {
                          ...c,
                          name: editColDraft.name.trim(),
                          ...(isFormula ? { formula: editColDraft.formula.trim() } : {}),
                          ...(isNum
                            ? {
                                unit: editColDraft.unit.trim() || undefined,
                                decimals: Number.isFinite(dec) ? Math.max(0, Math.min(6, Math.round(dec))) : 2,
                                currency: editColDraft.currency ? (c.currency || "$") : undefined,
                                includeInTotal: editColDraft.includeInTotal,
                              }
                            : {}),
                        }
                      : c,
                  ),
                }));
                setEditingCustomColId(null);
              }}
            >
              Save
            </button>
            <button type="button" className="tool" onClick={() => setEditingCustomColId(null)}>
              Cancel
            </button>
          </div>
        );
      })()}
      <div className="mk-chip-bar" data-testid="mk-status-chips" role="group" aria-label={tr("mklist.statusFiltersAria")}>
        {(
          [
            ["all", "All", !statusFilter && !uncheckedOnly && !measurementsOnly && !currentPageOnly],
            ["thisPage", tr("markups.thisPage"), currentPageOnly],
            ["open", "Open", statusFilter === "__open__"],
            ["For Pickup", "For Pickup", statusFilter === "For Pickup"],
            ["Back-Checked", "Back-Checked", statusFilter === "Back-Checked"],
            ["Approved", "Approved", statusFilter === "Approved"],
            ["unchecked", "Unchecked", uncheckedOnly],
            ["takeoffs", "Takeoffs", measurementsOnly],
          ] as const
        ).map(([key, label, active]) => (
          <button
            key={key}
            type="button"
            data-testid={key === "thisPage" ? "mk-chip-this-page" : undefined}
            className={`ai-chip${active ? " ai-chip--active" : ""}`}
            onClick={() => {
              if (key === "all") {
                setStatusFilter("");
                setUncheckedOnly(false);
                setMeasurementsOnly(false);
                setCurrentPageOnly(false);
              } else if (key === "thisPage") {
                setCurrentPageOnly((v) => !v);
              } else if (key === "open") {
                setStatusFilter(statusFilter === "__open__" ? "" : "__open__");
              } else if (key === "unchecked") {
                setUncheckedOnly((v) => !v);
              } else if (key === "takeoffs") {
                setMeasurementsOnly((v) => !v);
              } else {
                setStatusFilter(statusFilter === key ? "" : key);
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>
      {selection.length <= 1 && (statusFilter || uncheckedOnly || measurementsOnly || currentPageOnly) && (
        <div className="pnl-toolbar" data-testid="mk-active-view-filter">
          <span className="hint">
            Filtered: {[currentPageOnly ? `This Page (p.${activePage + 1})` : "", statusFilter === "__open__" ? "Open Issues" : statusFilter, uncheckedOnly ? "Unchecked" : "", measurementsOnly ? "Takeoff Quantities" : ""].filter(Boolean).join(" · ")}
          </span>
          <button
            type="button"
            className="pnl-linkbtn"
            onClick={() => {
              setStatusFilter("");
              setUncheckedOnly(false);
              setMeasurementsOnly(false);
              setCurrentPageOnly(false);
            }}
          >
            Clear Filter
          </button>
        </div>
      )}
      <div
        className="mk-scroll"
        ref={scrollRef}
        onContextMenu={bgMenu.open}
        onScroll={handleListScroll}
      >
      <table className={`mk-table${hasCustomColWidths ? " mk-table--fixed" : ""}`}>
        <colgroup>
          <col className="mk-col-gutter" />
          {visibleColumns.map((c) => (
            <col key={c.id} style={colWidthStyle(c.id)} />
          ))}
        </colgroup>
        <thead>
          <tr>
            <th className="mk-gutter">
              <div className="mk-gutter-tools">
                <ColumnsMenu
                  columns={toggleableColumns}
                  isVisible={isVisible}
                  onToggle={(c) => setColVis(c.id, !isVisible(c))}
                  onAdd={addCustomColumn}
                  formulaCols={customCols}
                />
                <ViewsMenu
                  views={listViews}
                  activeId={activeViewId}
                  live={liveArrangement}
                  onApply={applyView}
                  onSave={saveViewAs}
                  onUpdate={(v) => writeViews(updateView(listViews, v.id, liveArrangement), v.id)}
                  onDelete={deleteView}
                  onRename={(v, nextName) => writeViews(renameView(listViews, v.id, nextName), activeViewId)}
                  onExport={exportViewsBundle}
                  onImport={importViewsBundle}
                />
                <Tooltip content={groupCol ? `Grouped by ${groupCol.label} — click to change` : "Group by"} placement="bottom">
                  <button
                    className={`mk-search-btn${groupCol ? " active" : ""}`}
                    aria-label={tr("mklist.groupByAria")}
                    aria-haspopup="menu"
                    aria-expanded={!!groupMenu}
                    aria-description={groupCol ? `Grouped by ${groupCol.label}` : undefined}
                    onClick={openGroupMenu}
                  >
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                      <path d="M2 3.5h12M5 8h9M5 12.5h9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  </button>
                </Tooltip>
                <Tooltip content={searchOpen ? "Close search" : "Search markups"} placement="bottom">
                  <button
                    className={`mk-search-btn${searchOpen ? " active" : ""}`}
                    aria-label={tr("mklist.searchAria")}
                    aria-pressed={searchOpen}
                    onClick={() =>
                      setSearchOpen((o) => {
                        if (o) setSearch("");
                        return !o;
                      })
                    }
                  >
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                      <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                      <path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                  </button>
                </Tooltip>
                <button
                  type="button"
                  className={`mk-search-btn mk-search-btn--text${bomOpen ? " active" : ""}`}
                  data-testid="markups-bom-toggle"
                  aria-label={tr("mklist.bomDeltaAria")}
                  aria-pressed={bomOpen}
                  title={tr("mklist.bomDeltaTitle")}
                  onClick={() => setBomOpen((o) => !o)}
                >
                  {tr("markups.bom")}
                </button>
                {selFocus3d && (
                  <button
                    type="button"
                    className="mk-search-btn mk-search-btn--text"
                    data-testid="markup-focus-3d-btn"
                    title={tr("mklist.focus3dTitle")}
                    onClick={() => focusLinked3D(selFocus3d)}
                  >
                    3D
                  </button>
                )}
              </div>
            </th>
            {visibleColumns.map((c) => {
              const active = sortCol === c.id;
              const ariaSort = active ? (sortDir === 1 ? "ascending" : "descending") : undefined;
              // The always-on # column stays pinned; every other header can be
              // dragged to reorder (drop = insert before the target).
              const renaming = renamingCol === c.id;
              const draggable = !c.alwaysOn && !renaming;
              const cls = [
                c.thClass,
                !renaming && c.sort ? "mk-th-sort" : "",
                draggable ? "mk-draggable" : "",
                dragOverId === c.id ? "mk-drag-over" : "",
              ]
                .filter(Boolean)
                .join(" ");
              return (
                <th
                  key={c.id}
                  className={cls || undefined}
                  aria-sort={ariaSort}
                  draggable={draggable}
                  onDragStart={draggable ? () => setDragId(c.id) : undefined}
                  onDragOver={
                    draggable
                      ? (e) => {
                          e.preventDefault();
                          if (dragId && dragId !== c.id) setDragOverId(c.id);
                        }
                      : undefined
                  }
                  onDragLeave={draggable ? () => setDragOverId((p) => (p === c.id ? null : p)) : undefined}
                  onDrop={draggable ? () => dropColumn(c.id) : undefined}
                  onDragEnd={draggable ? () => { setDragId(null); setDragOverId(null); } : undefined}
                  title={draggable ? "Drag to reorder" : undefined}
                  onContextMenu={(e) => openHeadMenu(e, c.id)}
                >
                  {renaming ? (
                    <EditableCell value={c.label} onCommit={(v) => renameColumn(c, v)} requested onDone={() => setRenamingCol(null)} />
                  ) : c.sort ? (
                    <button
                      className={`mk-sort${active ? " active" : ""}`}
                      onClick={() => cycleSort(c.id)}
                      title={`Sort by ${c.label}`}
                    >
                      <span>{c.label}</span>
                      <span className="mk-sort-caret" aria-hidden="true">
                        {active ? (sortDir === 1 ? "▲" : "▼") : ""}
                      </span>
                    </button>
                  ) : (
                    c.label
                  )}
                  <span
                    className="mk-col-resizer"
                    data-col-id={c.id}
                    onPointerDown={handleColResizeDown}
                    onDoubleClick={handleColResizeDblClick}
                    onClick={stopColResizeClick}
                    title={tr("mklist.resizeColTitle")}
                  />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sortedMarkups.length === 0 && (
            <tr className="mk-empty">
              <td colSpan={visibleColumns.length + 1}>
                {q && markups.length > 0
                  ? `No markups match “${search.trim()}”.`
                  : "No markups yet."}
              </td>
            </tr>
          )}
          {topSpacerStyle && (
            <tr aria-hidden="true" className="mk-vspacer">
              <td colSpan={visibleColumns.length + 1} style={topSpacerStyle} />
            </tr>
          )}
          {virtualOrderIndices.map((shownIdx) => {
            const shown = shownRows[shownIdx];
            if (!shown) return null;
            if (shown.kind === "group") {
              const gTotals = customTotalsFor(groupedMarkups.get(shown.key) ?? []);
              return (
                <tr
                  key={`group:${shown.key}`}
                  className="mk-group"
                  data-group={shown.key}
                  aria-expanded={!shown.collapsed}
                  onClick={() => toggleGroup(shown.key)}
                >
                  <td colSpan={visibleColumns.length + 1}>
                    <span className="mk-group-chev" aria-hidden="true">{shown.collapsed ? "▸" : "▾"}</span>
                    <span className="mk-group-name">
                      {groupCol?.label}: {shown.key || "(none)"}
                    </span>
                    <span className="mk-group-count">{shown.count}</span>
                    {gTotals.length > 0 && (
                      <span className="mk-group-totals">
                        {gTotals.map((gt) => `${gt.name}: ${gt.text}`).join(" · ")}
                      </span>
                    )}
                  </td>
                </tr>
              );
            }
            const { row: m, index: i } = shown;
            const handleRowClick = (ev: React.MouseEvent<HTMLTableRowElement>) => {
              if (!activeDocId) return;
              if (ev.target instanceof HTMLElement && ev.target.closest("input, select, button, textarea")) {
                return;
              }
              if (ev.shiftKey && lastClickedIdRef.current) {
                const a = sortedMarkups.findIndex((x) => x.id === lastClickedIdRef.current);
                const b = sortedMarkups.findIndex((x) => x.id === m.id);
                if (a >= 0 && b >= 0) {
                  const [lo, hi] = a <= b ? [a, b] : [b, a];
                  setSelection(activeDocId, sortedMarkups.slice(lo, hi + 1).map((x) => x.id));
                  return;
                }
              }
              if (ev.metaKey || ev.ctrlKey) {
                const next = selected.has(m.id)
                  ? selection.filter((id) => id !== m.id)
                  : [...selection, m.id];
                setSelection(activeDocId, next);
                lastClickedIdRef.current = m.id;
                return;
              }
              lastClickedIdRef.current = m.id;
              setSelection(activeDocId, [m.id]);
              revealOnPage({ docId: activeDocId, page: m.page, rect: markupBounds(m), mode: "center" });
            };
            return (
            <Fragment key={m.id}>
            <tr
              className={`mk-row${selected.has(m.id) ? " mk-selected" : ""}${m.hidden ? " mk-hidden" : ""}`}
              data-markup-id={m.id}
              onClick={handleRowClick}
              // ⚠ SELECT FIRST unless this row is already part of a multi-row
              // selection — right-clicking one of five selected rows must not
              // silently collapse the selection to that one and then act on it.
              onContextMenu={(ev) => {
                ev.preventDefault();
                if (activeDocId && !selected.has(m.id)) setSelection(activeDocId, [m.id]);
                setRowMenu({ x: ev.clientX, y: ev.clientY, id: m.id });
              }}
            >
              <td className="mk-gutter">
                <EyeToggle hidden={!!m.hidden} onToggle={() => patch(m, { hidden: !m.hidden })} />
              </td>
              {visibleColumns.map((c) => (
                <td key={c.id} className={c.tdClass}>
                  {c.render(m, ctxFor(i))}
                </td>
              ))}
            </tr>
            {replyRows(m).map((r) => (
              /**
               * ⚠⚠ **READ-ONLY, and that is the 1.0 scope** (`docs/REPLIES.md`,
               * owner's call): a consultant's reply was unreadable here, which
               * made a review round trip one-way. The reply box is 1.1.
               *
               * ⚠ Indented per DEPTH, because a reply can answer another reply —
               * measured in Revu, whose own Markups List nests them the same way.
               * A flat render would say two different conversations were one.
               *
               * ⚠ Clicking selects the PARENT markup. A reply has no geometry of
               * its own, so there is nothing else for a click to mean, and doing
               * nothing would read as a dead row.
               */
              <tr
                key={r.reply.id}
                className={`mk-row mk-reply${selected.has(m.id) ? " mk-selected" : ""}`}
                onClick={() => activeDocId && setSelection(activeDocId, [m.id])}
                /**
                 * ⚠ A reply's own menu, and it is NOT `rowMenuItems`: those
                 * verbs (Go to markup, Delete, the visibility toggles) act on a
                 * markup, and a reply has no geometry for them to act on. Reusing
                 * that menu here would offer "Delete" meaning the whole markup on
                 * a row showing one comment.
                 *
                 * ⚠ Selects the parent first, same as the row click, so the
                 * canvas and the list do not disagree about what is selected
                 * while a menu is open on it.
                 */
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  if (activeDocId && !selected.has(m.id)) setSelection(activeDocId, [m.id]);
                  setReplyMenu({ x: ev.clientX, y: ev.clientY, markupId: m.id, replyId: r.reply.id });
                }}
              >
                <td className="mk-gutter" />
                {visibleColumns.map((c) => (
                  <td key={c.id} className={c.tdClass}>
                    {c.id === "subject" ? (
                      /**
                       * ⚠⚠ **The TEXT goes here unless the Comments column is
                       * showing.** `comments` is not on by default, and the first
                       * render of this put `Re: <subject>` in Subject and the text
                       * in Comments — so a three-reply thread came out as three
                       * IDENTICAL rows saying "Re: Rectangle". Driven in the real
                       * app, where it was obvious; invisible to every test, which
                       * only ever asked whether the rows existed.
                       */
                      <span style={{ paddingLeft: `${1 + r.depth * 1.1}em`, opacity: 0.85 }}>
                        ↳ {r.reply.status
                          ? `set status: ${r.reply.status}`
                          : visibleColumns.some((v) => v.id === "comments")
                            ? `Re: ${m.subject || typeLabel(m)}`
                            : r.reply.text}
                      </span>
                    ) : c.id === "comments" ? (
                      <span style={{ opacity: 0.85 }}>{r.reply.text}</span>
                    ) : c.id === "author" ? (
                      <span style={{ opacity: 0.85 }}>{r.reply.author}</span>
                    ) : c.id === "date" ? (
                      /**
                       * The CREATION date, and deliberately NOTHING about `/M`.
                       *
                       * ⚠⚠ **A "· edited" marker was built here and WITHDRAWN
                       * the moment it was looked at.** It marked all three of
                       * Revu's replies as edited, and that is not what a
                       * differing `/M` means on a Revu reply: the `/Square` in
                       * the same file has `/CreationDate` == `/M` exactly, while
                       * every reply trails its own creation by 6–26 seconds. If
                       * `/M` were bumped on SAVE the three would share one
                       * instant; they do not. It is the gap between creating the
                       * annotation and committing the text — TYPING time.
                       *
                       * ⚠ So `modifiedAt` is preserved through the round trip,
                       * because `/M` is the file's and dropping it is data loss,
                       * but no claim is made about it here. We cannot tell our
                       * own edit from Revu's typing gap after a reload, and
                       * "edited" beside a comment nobody edited is a false
                       * statement about what a person wrote.
                       *
                       * ⚠ Empty when the date is 0: a file that told us nothing
                       * about when a reply was written must not be shown a date
                       * we invented. (Until this session every reply we saved
                       * came back 0 — the export wrote no date at all.)
                       */
                      <span style={{ opacity: 0.85 }}>
                        {r.reply.createdAt ? formatDate(r.reply.createdAt) : ""}
                      </span>
                    ) : null}
                  </td>
                ))}
              </tr>
            ))}
            {composer?.markupId === m.id && (
              /**
               * The reply box. One row, spanning the table, under the thread it
               * joins.
               *
               * ⚠ Rendered INSIDE the markup's Fragment rather than floating,
               * so it moves with its row when the list is re-sorted and cannot
               * end up under a different markup than the one it will patch.
               *
               * ⚠ Escape cancels and Ctrl/Cmd+Enter commits — a bare Enter has
               * to stay a newline, because a reply on a drawing review is
               * routinely several lines and losing one to a submit is the kind
               * of thing people stop trusting a tool over.
               */
              <tr className="mk-row mk-reply">
                <td className="mk-gutter" />
                <td colSpan={visibleColumns.length}>
                  <div className="pnl-reply-composer">
                    <span style={{ opacity: 0.75, fontSize: "0.9em" }}>
                      {composer.editing
                        ? "Editing your reply"
                        : composer.inReplyTo
                          ? `Replying to ${(m.replies ?? []).find((x) => x.id === composer.inReplyTo)?.author ?? "a reply"}`
                          : `Replying to ${m.subject || typeLabel(m)}`}
                      {" · "}
                      <span>as {me}</span>
                    </span>
                    <textarea
                      autoFocus
                      className="pnl-inp pnl-textarea"
                      aria-label={tr("mklist.replyAria")}
                      value={composer.text}
                      rows={3}
                      onClick={(ev) => ev.stopPropagation()}
                      onChange={(ev) => setComposer({ ...composer, text: ev.target.value })}
                      onKeyDown={(ev) => {
                        if (ev.key === "Escape") { ev.preventDefault(); setComposer(null); }
                        else if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); commitComposer(); }
                      }}
                    />
                    <div className="pnl-btnrow">
                      <button
                        type="button"
                        className="pnl-btn pnl-btn--sm"
                        onClick={(ev) => { ev.stopPropagation(); commitComposer(); }}
                        disabled={!composer.text.trim()}
                      >
                        {composer.editing ? "Save" : "Reply"}
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={(ev) => { ev.stopPropagation(); setComposer(null); }}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </td>
              </tr>
            )}
            </Fragment>
            );
          })}
          {bottomSpacerStyle && (
            <tr aria-hidden="true" className="mk-vspacer">
              <td colSpan={visibleColumns.length + 1} style={bottomSpacerStyle} />
            </tr>
          )}
        </tbody>
      </table>
      </div>
      {subtotals && (
        <div
          data-testid="mk-subtotals"
          className="pnl-subtotals-bar"
        >
          <span>{subtotals.isSelection ? "Selected:" : "Totals:"}</span>
          {subtotals.lengthText && <span>Length {subtotals.lengthText}</span>}
          {subtotals.areaText && <span>Area {subtotals.areaText}</span>}
          {subtotals.volumeText && <span>Volume {subtotals.volumeText}</span>}
          {subtotals.countTotal > 0 && <span>Count {subtotals.countTotal}</span>}
          {subtotals.customTotals.map((ct) => (
            <span key={ct.id}>{ct.name} {ct.text}</span>
          ))}
        </div>
      )}
      {selection.length > 1 && (
        <div className="pnl-toolbar mk-batch-bar" data-testid="mk-batch-edit-bar">
          <span className="hint"><strong>{selection.length} selected</strong></span>
          {(statusFilter || uncheckedOnly || measurementsOnly || currentPageOnly) && (
            <button
              type="button"
              className="pnl-linkbtn"
              onClick={() => {
                setStatusFilter("");
                setUncheckedOnly(false);
                setMeasurementsOnly(false);
                setCurrentPageOnly(false);
              }}
            >
              Clear View Filter
            </button>
          )}
          <input
            type="text"
            className="pnl-inp"
            placeholder={tr("mklist.batchSubjectPlaceholder")}
            aria-label={tr("mklist.batchSubjectAria")}
            value={batchSubject}
            onChange={(e) => setBatchSubject(e.target.value)}
          />
          <input
            type="text"
            className="pnl-inp"
            placeholder={tr("mklist.costCodePlaceholder")}
            aria-label={tr("mklist.batchCostCodeAria")}
            value={batchCostCode}
            onChange={(e) => setBatchCostCode(e.target.value)}
          />
          <input
            type="text"
            className="pnl-inp"
            data-testid="mk-batch-assignee"
            placeholder="@Assignee…"
            aria-label={tr("mklist.batchAssigneeAria")}
            value={batchAssignee}
            onChange={(e) => setBatchAssignee(e.target.value)}
          />
          <Select
            className="pnl-select"
            ariaLabel="Batch status"
            value="__keep__"
            buttonLabel={tr("mk.batchStatus")}
            onChange={(val) => {
              if (val === "__keep__") return;
              const lm = layerMap(scene.layers);
              const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
              setStatusFor(unlocked, val);
            }}
            options={statusValues.map((s) => ({ value: s, label: s || "(Clear)" }))}
          />
          <Select
            className="pnl-select"
            ariaLabel="Batch layer"
            value="__keep__"
            buttonLabel={tr("mk.batchLayer")}
            onChange={(val) => {
              if (val === "__keep__" || !activeDocId) return;
              const targetLayerId = val === "__none__" ? null : val;
              const lm = layerMap(scene.layers);
              const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
              if (unlocked.length > 0) {
                history.execute(new AssignMarkupsToLayerCommand(activeDocId, unlocked.map((m) => m.id), targetLayerId));
              }
            }}
            options={[
              { value: "__none__", label: "(None)" },
              ...scene.layers.map((l) => ({ value: l.id, label: l.name })),
            ]}
          />
          {customCols.some((c) => (c.type ?? "text") !== "formula") && (
            <>
              <span data-testid="mk-batch-custom-col">
                <Select
                  className="pnl-select"
                  ariaLabel="Batch custom column"
                  value={batchCustomCol}
                  onChange={(v) => setBatchCustomCol(v)}
                  options={[
                    { value: "", label: "Custom field…" },
                    ...customCols
                      .filter((c) => (c.type ?? "text") !== "formula")
                      .map((c) => ({ value: c.id, label: c.name || "(unnamed)" })),
                  ]}
                />
              </span>
              {batchCustomCol && (
                <input
                  type="text"
                  className="pnl-inp"
                  data-testid="mk-batch-custom-val"
                  placeholder={tr("mklist.valuePlaceholder")}
                  aria-label={tr("mklist.batchCustomValAria")}
                  value={batchCustomVal}
                  onChange={(e) => setBatchCustomVal(e.target.value)}
                />
              )}
            </>
          )}
          <span
            data-testid="mk-batch-stroke-color"
            title={tr("mklist.applyStrokeTitle")}
            style={{ display: "inline-flex" }}
          >
            <ColorField
              text={colorFieldText}
              allowNone={false}
              ariaLabel="Batch stroke color"
              value={batchStrokeColor}
              onChange={(color) => {
                if (!color) return;
                setBatchStrokeColor(color);
                const lm = layerMap(scene.layers);
                const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
                modifyMany(unlocked, (m) => ({ ...m, strokeColor: color }));
              }}
            />
          </span>
          <span
            data-testid="mk-batch-fill-color"
            title={tr("mklist.applyFillTitle")}
            style={{ display: "inline-flex" }}
          >
            <ColorField
              text={colorFieldText}
              allowNone={true}
              ariaLabel="Batch fill color"
              value={batchFillColor}
              onChange={(color) => {
                setBatchFillColor(color);
                const lm = layerMap(scene.layers);
                const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
                modifyMany(unlocked, (m) => ({ ...m, fillColor: color }));
              }}
            />
          </span>
          <span data-testid="mk-batch-opacity">
            <Select
              className="pnl-select"
              ariaLabel="Batch opacity"
              value="__keep__"
              buttonLabel={tr("mk.batchOpacity")}
              onChange={(val) => {
                if (val === "__keep__") return;
                const op = Number(val);
                const lm = layerMap(scene.layers);
                const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
                modifyMany(unlocked, (m) => ({ ...m, strokeOpacity: op, fillOpacity: op }));
              }}
              options={[
                { value: "1", label: "100%" },
                { value: "0.75", label: "75%" },
                { value: "0.5", label: "50%" },
                { value: "0.25", label: "25%" },
              ]}
            />
          </span>
          <button
            type="button"
            className="tool"
            data-testid="mk-batch-check"
            title={tr("mklist.checkSelectedTitle")}
            onClick={() => {
              const lm = layerMap(scene.layers);
              const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
              modifyMany(unlocked, (m) => ({ ...m, checked: true }));
            }}
          >
            Check
          </button>
          <button
            type="button"
            className="tool"
            data-testid="mk-batch-uncheck"
            title={tr("mklist.uncheckSelectedTitle")}
            onClick={() => {
              const lm = layerMap(scene.layers);
              const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
              modifyMany(unlocked, (m) => ({ ...m, checked: false }));
            }}
          >
            Uncheck
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="mk-batch-copy-tsv"
            title={tr("mklist.copyTsvTitle")}
            onClick={copySelectedAsTsv}
          >
            {tr("markups.copyTsv")}
          </button>
          {copiedTsvMsg && (
            <span className="hint" data-testid="mk-copy-tsv-status">{copiedTsvMsg}</span>
          )}
          <button
            type="button"
            className="tool"
            data-testid="mk-batch-apply"
            disabled={!batchSubject.trim() && !batchCostCode.trim() && !batchAssignee.trim() && !(batchCustomCol && batchCustomVal.trim())}
            onClick={() => {
              const lm = layerMap(scene.layers);
              const unlocked = markups.filter((m) => selected.has(m.id) && !effectiveLocked(m, lm));
              if (!unlocked.length) return;
              const subj = batchSubject.trim();
              const cc = batchCostCode.trim();
              const assignee = batchAssignee.trim().replace(/^@+/, "");
              const cCol = batchCustomCol;
              const cVal = batchCustomVal.trim();
              modifyMany(unlocked, (m) => ({
                ...m,
                ...(subj ? { subject: subj } : {}),
                ...(cc ? { costCode: cc } : {}),
                ...(assignee
                  ? {
                      punch: {
                        ...(m.punch ?? { status: "open" as const }),
                        assignee,
                      },
                    }
                  : {}),
                ...(cCol && cVal
                  ? { custom: { ...(m.custom ?? {}), [cCol]: cVal } }
                  : {}),
              }));
              setBatchSubject("");
              setBatchCostCode("");
              setBatchAssignee("");
              setBatchCustomVal("");
            }}
          >
            Apply Batch
          </button>
          <span className="pnl-row-wrap" data-testid="mk-suite-jumps">
            <button
              type="button"
              className="tool"
              disabled={!activeDocId || selection.length === 0}
              onClick={() => {
                const first = markups.find((m) => selected.has(m.id));
                if (first) void openMarkupInDraft(first);
              }}
            >
              Draft
            </button>
            <button
              type="button"
              className="tool"
              disabled={!activeDocId || selection.length === 0}
              onClick={() => {
                const first = markups.find((m) => selected.has(m.id));
                if (first) sendMarkupToSequence(first);
              }}
            >
              Sequence
            </button>
          </span>
        </div>
      )}
      {bomOpen && (
        <div
          className="sigreq-card pnl-bom-drawer"
          data-testid="markups-bom-drawer"
        >
          <div className="sigreq-row">
            <strong>
              {tr("markups.baselineHeader")} ({bomRows.length} BOM · {snapshots.length} snap
              {bomCarbon && bomCarbon.totalTCo2e > 0 ? ` · ${bomCarbon.totalTCo2e.toFixed(2)} tCO2e` : ""})
            </strong>
            <div className="pnl-row-wrap">
              <span data-testid="bid-rollup-groupby">
                <Select<BidRollupGroupBy>
                  className="pnl-inp"
                  ariaLabel="Bid rollup group by"
                  value={bidGroupBy}
                  onChange={setBidGroupBy}
                  options={[
                    { value: "assembly", label: tr("bom.groupAssembly") },
                    { value: "space", label: tr("bom.groupSpace") },
                    { value: "subject", label: tr("bom.groupSubject") },
                    { value: "csi", label: tr("bom.groupCsi") },
                  ]}
                />
              </span>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="bid-export-csv-btn"
                disabled={!bidSummary || bidSummary.lines.length === 0}
                onClick={() => {
                  if (!bidSummary) return;
                  void saveTextViaPicker("bid-rollup.csv", "csv", exportBidRollupCsv(bidSummary), "text/csv");
                }}
              >
                Export Bid CSV
              </button>
              <span data-testid="bom-snapshot-phase">
                <Select
                  className="pnl-inp"
                  ariaLabel="Revision snapshot phase"
                  value={snapshotPhase}
                  onChange={(v) => setSnapshotPhase(v)}
                  options={[
                    { value: "Bid", label: "Bid" },
                    { value: "Addendum 1", label: "Addendum 1" },
                    { value: "Addendum 2", label: "Addendum 2" },
                    { value: "IFC", label: "IFC" },
                  ]}
                />
              </span>
              <input
                ref={bomRatesInputRef}
                type="file"
                accept=".json,.amrates.json"
                className="pnl-hidden-file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  void f.text().then((txt) => {
                    const pack = parseUnitRatesJson(txt);
                    if (!pack) {
                      useAppStore.getState().setError("Invalid .amrates.json unit-rate library.");
                      return;
                    }
                    const current = resolveAssemblies(customAssemblies);
                    const applied = applyUnitRatesToAssemblies(current, pack);
                    useSettingsStore.getState().update((st) => ({
                      ...st,
                      takeoffAssemblies: applied.assemblies.map((a) => ({ ...a, components: [...a.components] })),
                    }));
                    useAppStore.getState().setNotice(`Applied "${pack.name}" (${applied.matchedCount} unit rates updated).`);
                  });
                }}
              />
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="bom-rates-import"
                onClick={() => bomRatesInputRef.current?.click()}
              >
                Load .amrates
              </button>
              <input
                ref={bomAmqtyInputRef}
                type="file"
                accept=".amqty,.json"
                className="sr-only"
                data-testid="bom-amqty-input"
                onChange={(ev) => {
                  const f = ev.target.files?.[0];
                  ev.target.value = "";
                  if (!f || !activeDocId) return;
                  void f.arrayBuffer().then(async (buf) => {
                    try {
                      const { parseDraftQuantityLinks } = await import("../../engine/interop/draftBimInterop");
                      const parsed = parseDraftQuantityLinks(new Uint8Array(buf));
                      if (parsed.links.length === 0) {
                        useAppStore.getState().setError("No quantity links found in the selected .amqty file.");
                        return;
                      }
                      const snap = quantitySnapshotFromAmqty(parsed);
                      useQuantityAuditStore.getState().appendSnapshot(activeDocId, snap);
                      setCompareFromId(snap.id);
                      setCompareToId("__live__");
                      useAppStore.getState().setNotice(
                        `Loaded BIM .amqty baseline "${parsed.project.name || f.name}" (${parsed.links.length} link${parsed.links.length === 1 ? "" : "s"}) for 2D variance comparison.`,
                      );
                    } catch (e) {
                      useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
                    }
                  });
                }}
              />
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="bom-amqty-import"
                disabled={!activeDocId}
                onClick={() => bomAmqtyInputRef.current?.click()}
              >
                {tr("markups.loadAmqtyBaseline")}
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="bom-amqty-export"
                disabled={!activeDocId || markups.length === 0}
                onClick={() => {
                  if (!activeDocId) return;
                  void (async () => {
                    try {
                      const { buildTakeoffAmqtyDocument } = await import("../../engine/export/quantityLink");
                      const docMeta = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
                      const docName = docMeta?.name ?? "takeoff.pdf";
                      const base = docName.replace(/\.pdf$/i, "");
                      const { bytes, doc } = buildTakeoffAmqtyDocument([
                        {
                          docName,
                          markups,
                          calibration: docCal,
                          spaces: docSpaces,
                          customColumns: customCols,
                          assemblies: customAssemblies,
                        },
                      ], { projectName: base });
                      if (doc.links.length === 0) {
                        useAppStore.getState().setNotice("No takeoff quantities found to export.");
                        return;
                      }
                      const fileName = `${base}.amqty`;
                      if (hasTauri()) {
                        const target = await pickSaveAnyFile(fileName);
                        if (!target) return;
                        await writeFileBytes(target, bytes, "application/json");
                      } else {
                        const blob = new Blob([bytes], { type: "application/json" });
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = fileName;
                        a.click();
                        URL.revokeObjectURL(url);
                      }
                      const { useProjectWorkspaceStore } = await import("../../state/projectWorkspaceStore");
                      const hasRecordJob = Boolean(
                        useProjectWorkspaceStore.getState().manifest?.assets.some((a) => a.kind === "record-doc"),
                      );
                      useAppStore.getState().setNotice(
                        `Exported ${doc.links.length} takeoff quantit${doc.links.length === 1 ? "y" : "ies"} to ${fileName}.`,
                        hasRecordJob ? "openRecord" : null,
                      );
                    } catch (e) {
                      useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
                    }
                  })();
                }}
              >
                {tr("markups.exportAmqty")}
              </button>
              <button
                type="button"
                className="pnl-btn pnl-btn--sm"
                data-testid="markups-capture-baseline-btn"
                disabled={!activeDocId}
                onClick={() => {
                  if (!activeDocId) return;
                  useQuantityAuditStore.getState().appendSnapshot(
                    activeDocId,
                    captureQuantitySnapshot({
                      label: `Baseline ${snapshots.length + 1}`,
                      phase: snapshotPhase,
                      reason: "manual",
                      markups,
                      calibration: docCal,
                      bidSummary,
                    }),
                  );
                }}
              >
                {tr("markups.captureBaseline")}
              </button>
            </div>
          </div>
          {bidSummary && (
            <div className="pnl-row-wrap" data-testid="bid-rollup-totals">
              <label className="pnl-check">
                OH%
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  className="pnl-inp dlg-num-xs"
                  aria-label={tr("mklist.overheadPctAria")}
                  value={bidOverheadPct}
                  onChange={(e) => setBidOverheadPct(Number(e.target.value) || 0)}
                />
              </label>
              <label className="pnl-check">
                Profit%
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  className="pnl-inp dlg-num-xs"
                  aria-label={tr("mklist.profitPctAria")}
                  value={bidProfitPct}
                  onChange={(e) => setBidProfitPct(Number(e.target.value) || 0)}
                />
              </label>
              <label className="pnl-check">
                Tax%
                <input
                  type="number"
                  min={0}
                  max={50}
                  step="0.25"
                  className="pnl-inp dlg-num-xs"
                  aria-label={tr("mklist.taxPctAria")}
                  value={bidTaxPct}
                  onChange={(e) => setBidTaxPct(Number(e.target.value) || 0)}
                />
              </label>
              <span className="pnl-grow" />
              <span className="hint">Direct ${bidSummary.directSubtotal.toFixed(2)}</span>
              <strong>Grand Total ${bidSummary.grandTotal.toFixed(2)}</strong>
            </div>
          )}
          {(bidSummary?.lines ?? []).map((l) => (
            <div className="sigreq-row" key={l.key}>
              <button
                type="button"
                className="pnl-linkbtn"
                onClick={() => activeDocId && setSelection(activeDocId, l.markupIds)}
              >
                {l.label}
              </button>
              {l.bimAreaSqM !== undefined && (
                <button
                  type="button"
                  className="space-bim-badge"
                  data-testid="bid-line-bim-badge"
                  title={l.bimRoomName ? `Focus 3D room: ${l.bimRoomName}` : "Focus linked 3D room"}
                  onClick={() => {
                    bus.emit("panel:open", { id: "3d-model" });
                    if (l.bimRoomId) {
                      window.setTimeout(() => bus.emit("model3d:focusElement", { elementId: l.bimRoomId! }), 80);
                    }
                  }}
                >
                  {l.bimRoomName ?? "3D"} · {l.bimAreaSqM.toFixed(1)} m²
                  {l.bimVolumeCuM !== undefined ? ` / ${l.bimVolumeCuM.toFixed(1)} m³` : ""}
                </button>
              )}
              <span>
                {l.quantity} {l.unit} (${l.directCost.toFixed(2)})
              </span>
            </div>
          ))}
          {snapshots.length > 0 && (
            <div className="pnl-row-wrap" data-testid="bom-variance-bar">
              <span data-testid="bom-compare-from">
                <Select
                  className="pnl-inp"
                  ariaLabel="Compare variance from snapshot"
                  value={resolvedFromSnap?.id ?? ""}
                  onChange={(v) => setCompareFromId(v)}
                  options={snapshots.map((s) => ({
                    value: s.id,
                    label: s.phase ? `${s.phase} · ${s.label}` : s.label,
                  }))}
                />
              </span>
              <span className="hint">→</span>
              <span data-testid="bom-compare-to">
                <Select
                  className="pnl-inp"
                  ariaLabel="Compare variance to snapshot"
                  value={compareToId}
                  onChange={(v) => setCompareToId(v)}
                  options={[
                    { value: "__live__", label: tr("bom.liveSnapshot") },
                    ...snapshots.map((s) => ({
                      value: s.id,
                      label: s.phase ? `${s.phase} · ${s.label}` : s.label,
                    })),
                  ]}
                />
              </span>
              {costVariance && (
                <>
                  <span className="hint">
                    Δ ${costVariance.grandTotalDelta >= 0 ? "+" : ""}
                    {costVariance.grandTotalDelta.toFixed(2)}
                    {costVariance.grandTotalPctDelta !== null
                      ? ` (${costVariance.grandTotalPctDelta >= 0 ? "+" : ""}${costVariance.grandTotalPctDelta.toFixed(1)}%)`
                      : ""}
                  </span>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="bom-variance-csv"
                    onClick={() =>
                      void saveTextViaPicker("estimating-variance.csv", "csv", exportRevisionVarianceCsv(costVariance), "text/csv")
                    }
                  >
                    Variance CSV
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="bom-variance-xlsx"
                    onClick={() => {
                      void (async () => {
                        const out = await pickSaveAnyFile("estimating-variance.xlsx");
                        if (!out) return;
                        const bytes = buildTablesXlsx(buildRevisionVarianceXlsxSheets(costVariance));
                        await writeFileBytes(
                          out,
                          bytes,
                          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        );
                      })();
                    }}
                  >
                    Variance XLSX
                  </button>
                </>
              )}
            </div>
          )}
          {deltaRows.map((d) => (
            <div className="sigreq-row" key={d.key}>
              <button
                type="button"
                className={d.status === "unchanged" ? "pnl-linkbtn pnl-bom-delta--unchanged" : "pnl-linkbtn"}
                onClick={() => activeDocId && setSelection(activeDocId, d.markupIds)}
              >
                Δ {d.subject} ({d.metric})
              </button>
              <span className={d.status === "unchanged" ? "hint" : undefined}>
                {d.beforeQty} → {d.afterQty} {d.unit} ({d.delta >= 0 ? "+" : ""}
                {d.delta}, {d.status})
              </span>
            </div>
          ))}
        </div>
      )}
      {rowMenu && (() => {
        // ⚠ Resolve FROM the id at render time — a delete or a re-sort would
        // otherwise leave the menu holding a markup that has moved or gone.
        const m = sortedMarkups.find((x) => x.id === rowMenu.id);
        if (!m) return null;
        return (
          <ContextMenu
            x={rowMenu.x}
            y={rowMenu.y}
            items={rowMenuItems(m)}
            onClose={() => setRowMenu(null)}
          />
        );
      })()}
      {replyMenu && (() => {
        // ⚠ Resolved at render time for the same reason as the row menu — and
        // here an UNDO can take the reply out from under an open menu.
        const m = sortedMarkups.find((x) => x.id === replyMenu.markupId);
        const r = m && (m.replies ?? []).find((x) => x.id === replyMenu.replyId);
        if (!m || !r) return null;
        /**
         * ⚠⚠ **Edit and Delete are yours only** — `canEditReply`. Rewriting a
         * consultant's comment in place, under their name, is forgery, and the
         * whole value of this round trip is that their words come back as they
         * wrote them. A review STATE is not editable text at all.
         *
         * ⚠ Present-but-disabled rather than hidden, so it is visible that the
         * verb exists and why it does not apply — a menu that silently changes
         * shape per row reads as a bug.
         */
        const mine = canEditReply(r, me);
        return (
          <ContextMenu
            x={replyMenu.x}
            y={replyMenu.y}
            items={[
              {
                label: "Reply to this…",
                onClick: () => setComposer({ markupId: m.id, inReplyTo: r.id, text: "" }),
                disabled: !activeDocId || !!m.locked,
              },
              {
                label: "Edit…",
                separatorBefore: true,
                onClick: () => setComposer({ markupId: m.id, editing: r.id, text: r.text }),
                disabled: !activeDocId || !!m.locked || !mine,
              },
              {
                label: "Delete reply",
                onClick: () => setReplies(m, deleteReply(m, r.id)),
                disabled: !activeDocId || !!m.locked || !mine,
              },
            ]}
            onClose={() => setReplyMenu(null)}
          />
        );
      })()}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
      {/* ⚠ AFTER the row and reply menus, on purpose: `panelWiring.test.ts` reads the FIRST
          `<ContextMenu` in this file as the row menu and checks that it re-resolves its
          target. A second menu placed above it made that test look at this one instead. */}
      {groupMenu && (
        <ContextMenu
          x={groupMenu.x}
          y={groupMenu.y}
          items={[
            { label: <><span className="mk-group-tick">{groupCol ? "" : "✓"}</span>No grouping</>, onClick: () => setGroupBy(null) },
            ...groupableColumns.map((c, n) => ({
              label: <><span className="mk-group-tick">{groupCol?.id === c.id ? "✓" : ""}</span>{c.label || "(unnamed)"}</>,
              onClick: () => setGroupBy(c.id),
              separatorBefore: n === 0,
            })),
          ]}
          onClose={() => setGroupMenu(null)}
        />
      )}
      {headMenu && (() => {
        // Resolved from the id at render time, like the row menu: a column can be deleted
        // (in Settings, or by this very menu) while its menu is open.
        const c = allColumns.find((x) => x.id === headMenu.col);
        if (!c) return null;
        return <ContextMenu x={headMenu.x} y={headMenu.y} items={headMenuItems(c)} onClose={() => setHeadMenu(null)} />;
      })()}
    </div>
  );
}
