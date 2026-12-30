import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useT } from "../useT";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DockviewPanelApi } from "dockview-react";
import { docRegistry, ensurePageLabels, sourceRendererFor } from "../../engine/documents/registry";
import { useDocumentsStore } from "../../state/documentsStore";
import { resolvePageEntry } from "../../state/pageModelStore";
import { pasteLabel, usePageClipboardStore } from "../../engine/pages/pageClipboard";
import { pageRangeText } from "../../engine/export/pageOps";
import { usePageSelectionStore } from "../../state/pageSelectionStore";
import {
  EMPTY_SELECTION,
  commandScope,
  describeScope,
  isSelected,
  pruneSelection,
  selectAll,
  selectedIndices,
  selectionAfterClick,
} from "../../engine/pages/pageSelection";
import { usePageModelStore } from "../../state/pageModelStore";
import { EMPTY_OCR_PAGES, useOcrQueueStore } from "../../state/ocrQueueStore";
import { bus } from "../../ipc/bus";
import { conductor } from "../../engine/conductor/conductor";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import { Tooltip } from "../common/Tooltip";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { useShell } from "../shell/ShellContext";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { layerMap, effectiveHidden, type Layer } from "../../engine/scene/layer";
import type { Markup } from "../../engine/scene/markup";
import { drawMarkup } from "../../engine/render/MarkupRenderer";
import {
  PAGES_THUMB_MAX,
  PAGES_THUMB_MIN,
  useLayoutStore,
} from "../../state/layoutStore";
import { useDockOrientation } from "./useDockOrientation";
import { useHuddleStore } from "../huddleSession";
import { parseSheetNumber } from "../../engine/sets/tags";

const PAD = 8; // grid padding
const GAP = 8; // gap between thumbnails

/** A transparent canvas overlaying a page thumbnail, drawing that page's markups
 *  scaled to the thumbnail — so the Pages panel previews reflect the annotations
 *  (reactive to scene edits). Skips pages with no markups (no canvas cost). */
function ThumbMarkups({
  pageMarkups,
  layers,
  width,
  height,
  pageW,
  pageH,
}: {
  pageMarkups: readonly Markup[] | undefined;
  layers: Layer[];
  width: number;
  height: number;
  pageW: number;
  pageH: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!pageMarkups?.length) return;
    const cv = ref.current;
    if (!cv || pageW <= 0 || pageH <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.max(1, Math.round(width * dpr));
    cv.height = Math.max(1, Math.round(height * dpr));
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.save();
    ctx.scale(dpr, dpr);
    const vp = { scale: width / pageW, offsetX: 0, offsetY: 0 };
    const lm = layerMap(layers);
    for (const m of pageMarkups) {
      if (effectiveHidden(m, lm)) continue;
      drawMarkup(ctx, m, vp, pageH);
    }
    ctx.restore();
  }, [pageMarkups, layers, width, height, pageW, pageH]);
  if (!pageMarkups?.length) return null;
  return (
    <canvas
      ref={ref}
      className="page-thumb-markups"
      style={{ position: "absolute", left: 0, top: 0, width, height, pointerEvents: "none" }}
    />
  );
}
const LABEL_H = 30; // page-label height (2 lines, wrapped under the thumbnail)
const DEFAULT_ASPECT = 8.5 / 11; // letter portrait, until any real size is known
const STEP = 20; // size button increment

/**
 * Pages panel — a responsive, virtualized grid of page thumbnails for the ACTIVE
 * document. Columns reflow to the available width (1 when narrow / docked as a
 * side rail, many when wide / docked top-bottom); a size bar scales the previews.
 *
 * Mixed-size sets (8.5×11, 11×17, 24×36, landscape, …) are handled at true
 * proportions: every thumbnail shares the slider WIDTH but takes its own HEIGHT
 * from the page's real aspect ratio (fetched lazily via renderer.pageSize and
 * cached per doc), and each grid row sizes to its tallest thumbnail. Chrome only:
 * reads the documents store + the imperative docRegistry.
 */
export function PagesPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const shell = useShell();
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const setCurrentPage = useDocumentsStore((s) => s.setCurrentPage);
  const pageCount = doc?.pageCount ?? 0;
  const currentPage = doc?.currentPage ?? 0;
  const ocrCompleted = useOcrQueueStore((s) => (activeDocId ? s.completedPagesByDoc[activeDocId] : undefined) ?? EMPTY_OCR_PAGES);
  const ocrCompletedSet = useMemo(() => new Set(ocrCompleted), [ocrCompleted]);

  const thumbW = useLayoutStore((s) => s.pagesThumbSize);
  const setThumbSize = useLayoutStore((s) => s.setPagesThumbSize);

  const rt = activeDocId ? docRegistry.get(activeDocId) : undefined;
  const cache = rt?.thumbnails ?? null;
  const sizes = rt?.pageSizes;

  const scrollRef = useRef<HTMLDivElement>(null);
  const activeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [width, setWidth] = useState(200);
  const [disciplineFilter, setDisciplineFilter] = useState("");
  const [, bump] = useReducer((n: number) => n + 1, 0);
  // Bumped when a page size resolves — triggers a re-measure of the grid.
  const [sizeVersion, bumpSize] = useReducer((n: number) => n + 1, 0);
  const inflight = useRef<Set<number>>(new Set());

  // Real PDF page labels (e.g. "A-1"), fetched once per doc; fall back to numbers.
  // A label belongs to its SOURCE page, so it follows the page through reorder/
  // insert (resolve the logical index → source via the page model); a blank
  // inserted sheet has no source label, so it shows its sequential number.
  const labels = rt?.pageLabels;
  const labelOf = (i: number) => {
    const e = resolvePageEntry(activeDocId, i);
    if (e?.label != null && e.label !== "") return e.label; // user override (Number Pages)
    if (e?.blank) return String(i + 1);
    const src = e?.sourceIndex ?? i;
    return (labels && labels[src]) || String(i + 1);
  };
  useEffect(() => {
    if (!rt || !activeDocId || rt.pageLabels !== undefined) return; // undefined = not yet fetched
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
  }, [rt, activeDocId]);

  // Aspect (w/h) of a page, from the per-doc size cache; page 0 (rendered on
  // open) seeds a sensible default for pages whose size hasn't loaded yet.
  const seed = sizes?.get(0) ?? rt?.pages.get(0);
  const defaultAspect = seed && seed.height > 0 ? seed.width / seed.height : DEFAULT_ASPECT;
  const aspectOf = (i: number) => {
    const s = sizes?.get(i);
    return s && s.height > 0 ? s.width / s.height : defaultAspect;
  };

  const availableDisciplines = (() => {
    const counts = new Map<string, number>();
    for (let i = 0; i < pageCount; i++) {
      const parsed = parseSheetNumber(labelOf(i));
      const disc = parsed?.discipline;
      if (disc) counts.set(disc, (counts.get(disc) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  })();
  const visiblePageIndices = useMemo(() => {
    const all = Array.from({ length: pageCount }, (_, i) => i);
    if (!disciplineFilter) return all;
    return all.filter((i) => parseSheetNumber(labelOf(i))?.discipline === disciplineFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageCount, disciplineFilter, labels, activeDocId]);
  const effCount = visiblePageIndices.length;

  // Cap the chosen size to what fits the panel so a large thumbnail in a narrow
  // dock shrinks to fit (and grows back when there's room) instead of overflowing.
  const effThumbW = Math.min(thumbW, Math.max(PAGES_THUMB_MIN, width - PAD * 2));
  // Columns fit uniform-width thumbnails; rows take the tallest page in the row.
  const cols = Math.max(1, Math.floor((width - PAD * 2 + GAP) / (effThumbW + GAP)));
  const rowCount = Math.ceil(effCount / cols);
  const rowHeightOf = (rowIndex: number) => {
    let maxThumbH = 0;
    for (let c = 0; c < cols; c++) {
      const slot = rowIndex * cols + c;
      if (slot < effCount) {
        const idx = visiblePageIndices[slot]!;
        maxThumbH = Math.max(maxThumbH, effThumbW / aspectOf(idx));
      }
    }
    if (maxThumbH === 0) maxThumbH = effThumbW / defaultAspect;
    return maxThumbH + LABEL_H + GAP;
  };

  // Track the scroll container's width so the grid reflows.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Re-render this panel when a thumbnail finishes rendering.
  useEffect(() => {
    if (!cache) return;
    return cache.subscribe(bump);
  }, [cache]);

  // A page-model change (reorder/insert/delete/rotate) remapped logical indices:
  // the per-index size cache is stale, so drop in-flight tracking and re-measure.
  useEffect(() => {
    const unsubPages = bus.on("pages:changed", ({ docId }) => {
      if (docId !== activeDocId) return;
      inflight.current.clear();
      bumpSize();
      bump();
    });
    const unsubBytes = bus.on("document:bytesChanged", ({ docId }) => {
      if (docId !== activeDocId) return;
      void ensurePageLabels(activeDocId).then(() => bump());
    });
    return () => {
      unsubPages();
      unsubBytes();
    };
  }, [activeDocId]);

  const rowVirtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => rowHeightOf(i),
    overscan: 4,
  });

  // Re-measure when layout inputs or known page sizes change.
  useEffect(() => {
    rowVirtualizer.measure();
  }, [cols, effThumbW, sizeVersion, pageCount, rowVirtualizer]);

  const rows = rowVirtualizer.getVirtualItems();
  const activeScene = useSceneStore((s) => (activeDocId ? sceneOf(s, activeDocId) : undefined));
  const huddleAttendees = useHuddleStore((s) => s.huddle?.attendees);
  const huddleRooms = useHuddleStore((s) => s.rooms);
  const huddleSelf = useHuddleStore((s) => s.selfIdentity);
  const peerBadgesByPage = useMemo(() => {
    const map = new Map<number, string[]>();
    if (!activeDocId || !huddleAttendees?.length) return map;
    const roomEntry = Object.entries(huddleRooms).find(([, r]) => r.localDocId === activeDocId);
    const huddleDocId = roomEntry?.[0];
    if (!huddleDocId) return map;
    for (const a of huddleAttendees) {
      if (a.name === huddleSelf) continue;
      if (a.looking?.docId !== huddleDocId || typeof a.looking.page !== "number") continue;
      const initials =
        a.name
          .trim()
          .split(/\s+/)
          .map((w) => w[0]?.toUpperCase() ?? "")
          .join("")
          .slice(0, 2) || "?";
      const list = map.get(a.looking.page) ?? [];
      if (!list.includes(initials)) list.push(initials);
      map.set(a.looking.page, list);
    }
    return map;
  }, [activeDocId, huddleAttendees, huddleRooms, huddleSelf]);
  const markupsByPage = useMemo(() => {
    const map = new Map<number, Markup[]>();
    if (!activeScene?.markups.length) return map;
    for (const m of activeScene.markups) {
      const list = map.get(m.page);
      if (list) list.push(m);
      else map.set(m.page, [m]);
    }
    return map;
  }, [activeScene?.markups]);

  // Request thumbnails + true sizes for the visible rows (idempotent).
  const renderTargetW = Math.min(600, Math.round(effThumbW * (window.devicePixelRatio || 1)));
  useEffect(() => {
    const visibleIndices = new Set<number>();
    for (const row of rows) {
      for (let c = 0; c < cols; c++) {
        const slot = row.index * cols + c;
        if (slot >= effCount) continue;
        visibleIndices.add(visiblePageIndices[slot]!);
      }
    }
    cache?.prunePending(visibleIndices);
    for (const row of rows) {
      for (let c = 0; c < cols; c++) {
        const slot = row.index * cols + c;
        if (slot >= effCount) continue;
        const index = visiblePageIndices[slot]!;
        if (cache) cache.request(index, renderTargetW);
        if (rt && sizes && !sizes.has(index) && !inflight.current.has(index)) {
          // Resolve the LOGICAL page → its source page + rotation (or a blank's
          // known size) via the page-order model.
          const e = resolvePageEntry(activeDocId, index);
          if (e?.blank) {
            sizes.set(index, { width: e.blank.width, height: e.blank.height });
            bumpSize();
            continue;
          }
          inflight.current.add(index);
          const renderer = (e && sourceRendererFor(rt, e)) || rt.renderer;
          renderer
            .pageSize(e?.sourceIndex ?? index, e?.rotate ?? 0, e?.crop)
            .then((sz) => {
              sizes.set(index, sz);
              inflight.current.delete(index);
              bumpSize();
            })
            .catch(() => inflight.current.delete(index));
        }
      }
    }
  }, [cache, rt, sizes, rows, cols, effCount, visiblePageIndices, renderTargetW, sizeVersion]);

  // Keep the active page's row in view (status-bar nav, keyboard, etc.).
  useEffect(() => {
    const pos = visiblePageIndices.indexOf(currentPage);
    if (pos >= 0) rowVirtualizer.scrollToIndex(Math.floor(pos / cols), { align: "auto" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, effCount, cols]);

  // When navigation happens while the panel holds focus, move focus to the new
  // active thumbnail (after a frame so the virtualizer has rendered it). Never
  // steal focus when the nav came from elsewhere (status bar, keyboard shortcut).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !el.contains(document.activeElement)) return;
    const raf = requestAnimationFrame(() => activeBtnRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [currentPage]);

  // Arrow/Home/End navigation across the grid (←/→ by one, ↑/↓ by a row).
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (pageCount === 0 || !activeDocId) return;
    // Keyboard shortcuts: grid arrows + Home/End + Ctrl/Cmd+A / Delete / F2 / Esc.
    if (editingLabel !== null) return;
    if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      e.stopPropagation();
      setSelection(selectAll(model));
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      deletePage();
      return;
    }
    if (e.key === "F2") {
      e.preventDefault();
      e.stopPropagation();
      startEditLabel(currentPage);
      return;
    }
    if (e.key === "Escape" && selIdx.length > 0 && activeDocId) {
      e.preventDefault();
      e.stopPropagation();
      usePageSelectionStore.getState().clear(activeDocId);
      return;
    }
    let next: number;
    switch (e.key) {
      case "ArrowLeft": next = currentPage - 1; break;
      case "ArrowRight": next = currentPage + 1; break;
      case "ArrowUp": next = currentPage - cols; break;
      case "ArrowDown": next = currentPage + cols; break;
      case "Home": next = 0; break;
      case "End": next = pageCount - 1; break;
      default: return;
    }
    e.preventDefault();
    next = Math.max(0, Math.min(pageCount - 1, next));
    if (next !== currentPage) setCurrentPage(activeDocId, next);
  };

  // Page-management actions dispatch through the conductor (the one seam every
  // driver — GUI, AI, MCP — routes through; commands stay undoable). They act on
  // the CURRENT page of the active doc.
  const canDeleteSel = pageCount > 1;
  void canDeleteSel;
  // ⚠ Subscribed, not read once: both menus are rebuilt on open, and a Paste
  // item that read a stale clipboard would stay greyed out after a Copy.
  const clip = usePageClipboardStore((s) => s.clip);

  /**
   * §1875-1905's commands all say *selected* pages, and until now the panel had
   * no selection at all — every one of them acted on the current page while
   * wearing a plural name.
   *
   * ⚠ The selection lives in a STORE, not in this component: the Menu Bar's
   * Cut/Copy Pages and Delete Page have to scope to the same sheets, and these
   * two surfaces have already disagreed once (Replace/Flatten/Summary, the
   * A1-A3 class).
   */
  const rawSel = usePageSelectionStore((s) => (activeDocId ? s.byDoc[activeDocId] : undefined));
  /**
   * ⚠⚠ `s.modelOf(activeDocId)`, NOT `s.byDoc[id] ?? []`. A `?? []` inside a
   * zustand selector builds a fresh array every call, so `useSyncExternalStore`
   * never gets a stable snapshot, re-renders to obtain one, gets another new
   * array, and loops until React tears the tree down — the page goes blank.
   * `modelOf` returns one shared frozen empty. `pageModelStore.selector.test.ts`
   * sweeps the whole `ui/` tree for this and caught it here.
   */
  const model = usePageModelStore((s) => s.modelOf(activeDocId));
  // ⚠ Pruned on read so a selection cannot accumulate ids of deleted pages;
  // `pruneSelection` returns the same object when nothing changed.
  // ⚠ The shared EMPTY_SELECTION, not a fresh literal — same reasoning as the
  // model selector above, and it keeps the identity stable across renders when
  // nothing is selected.
  const selection = pruneSelection(rawSel ?? EMPTY_SELECTION, model);
  const selIdx = selectedIndices(selection, model);
  const setSelection = (next: typeof selection) =>
    activeDocId && usePageSelectionStore.getState().set(activeDocId, next);

  /** The pages a command invoked on `page` should act on (§ the file-manager rule). */
  const scopeFor = (page: number) => commandScope(selection, model, page);
  /** The pages a PANEL-level command acts on: the selection, else the current page. */
  const panelScope = selIdx.length ? selIdx : [currentPage];
  const scopeLabel = describeScope(selIdx.length);
  const canDelete = pageCount > panelScope.length;
  const insertBlank = () => void conductor.dispatch("page.insertBlank", { at: currentPage + 1 });
  const rotatePage = () => void conductor.dispatch("page.rotate", { pages: panelScope, deltaDeg: 90 });
  const insertExternal = () => {
    if (activeDocId) bus.emit("pages:insertExternalRequest", { docId: activeDocId, at: currentPage + 1 });
  };
  const deletePage = () => {
    if (canDelete) void conductor.dispatch("page.delete", { pages: panelScope });
  };
  // Insert a blank sheet at a boundary (logical index `at`) — used by the
  // right-click menu and the hover "+" that appears between thumbnails.
  const insertBlankAt = (at: number) => void conductor.dispatch("page.insertBlank", { at });

  // Right-click context menu on a specific page thumbnail.
  const [menu, setMenu] = useState<{ x: number; y: number; page: number } | null>(null);
  const [dragPage, setDragPage] = useState<number | null>(null);
  const [dropPage, setDropPage] = useState<number | null>(null);
  const [extDropOver, setExtDropOver] = useState(false);
  const [extDropAt, setExtDropAt] = useState<number | null>(null);

  const isExternalFiles = (e: React.DragEvent) =>
    dragPage === null && Array.from(e.dataTransfer.types).includes("Files");

  const emitExternalFilesDrop = async (files: FileList | File[], at: number) => {
    if (!activeDocId) return;
    const dropped = Array.from(files);
    if (!dropped.length) return;
    const entries: { name: string; bytes: Uint8Array }[] = [];
    for (const f of dropped) {
      entries.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    }
    bus.emit("pages:insertDroppedFiles", { docId: activeDocId, at, entries });
  };

  // Inline page-label editing (right-click ▸ Edit page label). The label under the
  // thumbnail becomes an input; commit routes through the undoable page.setLabels
  // conductor action (an empty value clears the override → reverts to the source
  // label). Same seam as Number Pages / Create Page Labels.
  const [editingLabel, setEditingLabel] = useState<number | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const startEditLabel = (page: number) => {
    setLabelDraft(labelOf(page));
    setEditingLabel(page);
  };
  const commitLabel = () => {
    const page = editingLabel;
    if (page == null || !activeDocId) return;
    setEditingLabel(null);
    const value = labelDraft.trim();
    if (value === labelOf(page)) return; // unchanged
    void conductor.dispatch("page.setLabels", { docId: activeDocId, labels: [{ page, label: value || null }] });
  };

  const pageMenuItems = (page: number): ContextMenuItem[] => {
    const hasOverride = !!resolvePageEntry(activeDocId, page)?.label;
    const overriddenPages: number[] = [];
    for (let i = 0; i < pageCount; i++) {
      if (resolvePageEntry(activeDocId, i)?.label) overriddenPages.push(i);
    }
    const scope = scopeFor(page);
    const n = scope.length;
    const rangeText = pageRangeText(scope);
    return [
      { label: "Page Setup…", disabled: !doc, onClick: shell.pageSetup },
      { label: "Set Scale…", disabled: !activeDocId, onClick: () => useSceneStore.getState().setActiveTool("setscale") },
      // §1875-1881. ⚠ Scoped by `commandScope`: the whole selection when the
      // clicked page is part of it, that page alone otherwise — the file-manager
      // rule, and the safe direction to be wrong in.
      { label: n === 1 ? "Cut Page" : `Cut ${n} Pages`, separatorBefore: true, disabled: pageCount <= n,
        title: pageCount <= n ? "Can't cut the last page" : undefined,
        onClick: () => pageCount > n && void conductor.dispatch("page.cut", { pages: scope }) },
      { label: n === 1 ? "Copy Page" : `Copy ${n} Pages`, onClick: () => void conductor.dispatch("page.copy", { pages: scope }) },
      { label: "Copy Page to Snapshot", onClick: () => void conductor.dispatch("page.copyToSnapshot", { page }) },
      // ⚠ Pastes BEFORE the clicked page, not after. Right-clicking a thumbnail
      // addresses that sheet, and "paste here" reads as "put them at this
      // position" — the same sense as Insert blank before.
      { label: pasteLabel(clip), disabled: !clip?.pages.length,
        title: clip?.pages.length ? undefined : "Clipboard is empty",
        onClick: () => clip?.pages.length && void conductor.dispatch("page.paste", { at: page }) },
      { label: "Apply Stamp…", separatorBefore: true, disabled: !doc, onClick: () => shell.batch("stamp") },
      {
        label: "Insert Blank Page",
        separatorBefore: true,
        onClick: () => insertBlankAt(page + 1),
        submenu: [
          { label: "Before Page", onClick: () => insertBlankAt(page) },
          { label: "After Page", onClick: () => insertBlankAt(page + 1) },
        ],
      },
      {
        label: "Insert Pages…",
        onClick: () => activeDocId && bus.emit("pages:insertExternalRequest", { docId: activeDocId, at: page + 1 }),
      },
      { label: "Extract Pages…", disabled: !doc, onClick: () => shell.extractPages() },
      { label: "Replace Pages…", disabled: !doc, onClick: shell.replacePages },
      {
        label: n === 1 ? "Delete Page…" : `Delete ${n} Pages…`,
        // ⚠ `pageCount <= n`, not `<= 1`: deleting the whole selection must not
        // be offered when it would empty the document. `DeletePagesCommand`
        // refuses that anyway, so without this the item would appear to work
        // and do nothing.
        disabled: pageCount <= n,
        title: pageCount <= n ? "Can't delete the last page" : undefined,
        onClick: () => pageCount > n && void conductor.dispatch("page.delete", { pages: scope }),
      },
      {
        label: n === 1 ? "Rotate Pages" : `Rotate ${n} Pages`,
        onClick: () => {},
        submenu: [
          { label: "90° Clockwise", onClick: () => void conductor.dispatch("page.rotate", { pages: scope, deltaDeg: 90 }) },
          { label: "90° Counter-clockwise", onClick: () => void conductor.dispatch("page.rotate", { pages: scope, deltaDeg: -90 }) },
          { label: "180°", onClick: () => void conductor.dispatch("page.rotate", { pages: scope, deltaDeg: 180 }) },
          { label: "Rotate Pages (Batch)…", separatorBefore: true, disabled: !doc, onClick: () => shell.batch("rotate") },
        ],
      },
      { label: "Number Pages…", disabled: !doc, onClick: () => shell.numberPages() },
      { label: "Rename Page Label", onClick: () => startEditLabel(page) },
      ...(hasOverride
        ? [
            {
              label: "Reset Page Label",
              onClick: () =>
                activeDocId &&
                void conductor.dispatch("page.setLabels", { docId: activeDocId, labels: [{ page, label: null }] }),
            } as ContextMenuItem,
          ]
        : []),
      {
        label: "Reset All Page Labels",
        disabled: overriddenPages.length === 0 || !activeDocId,
        title: overriddenPages.length === 0 ? "No custom page labels to reset" : undefined,
        onClick: () =>
          activeDocId &&
          overriddenPages.length > 0 &&
          void conductor.dispatch("page.setLabels", {
            docId: activeDocId,
            labels: overriddenPages.map((p) => ({ page: p, label: null })),
          }),
      },
      {
        label: "Export Pages",
        separatorBefore: true,
        disabled: !doc,
        onClick: () => {},
        submenu: [
          { label: "PNG Images…", onClick: () => shell.exportAs("png", rangeText) },
          { label: "JPEG Images…", onClick: () => shell.exportAs("jpg", rangeText) },
          { label: "Document (.docx)…", separatorBefore: true, onClick: () => shell.exportAs("docx", rangeText) },
          { label: "Presentation (.pptx)…", onClick: () => shell.exportAs("pptx", rangeText) },
          { label: "Spreadsheet (.xlsx)…", onClick: () => shell.exportAs("xlsx", rangeText) },
          { label: "Plain Text (.txt)…", separatorBefore: true, onClick: () => shell.exportAs("txt", rangeText) },
          { label: "HTML (.html)…", onClick: () => shell.exportAs("html", rangeText) },
        ],
      },
      { label: "Print Pages…", disabled: !doc, onClick: shell.printPages },
      { label: "Repair PDF", separatorBefore: true, disabled: !doc, onClick: () => shell.optimizeDocument("repair") },
      { label: "Flatten…", disabled: !doc, onClick: shell.flattenMarkups },
      { label: "Markup Summary…", disabled: !doc, onClick: shell.markupSummary },
    ];
  };

  // The Pages-panel "Pages menu" dropdown (Feature_list "Pages Panel ▸ Pages
  // menu"). The quick-action toolbar buttons stay for the common ops; this menu
  // surfaces the fuller page-op set — every item dispatches through the
  // conductor / shell.
  //
  // ⚠⚠ **There is no `soon()` helper here any more: EVERY ITEM IN THIS MENU IS
  // BUILT** (Page Setup and Print Pages shipped 2026-08-21, Export Pages once
  // F13's exporters existed). ⚠ That is why `probe-pagesmenu.mjs`'s control is a
  // disabled STATE — Paste Pages with an empty clipboard — rather than an
  // unbuilt row: the row-based control ran out, and a probe should never need a
  // feature to stay broken. Do not re-add a stub just to give it one.
  const [pagesMenu, setPagesMenu] = useState<{ x: number; y: number } | null>(null);
  const pagesMenuItems: ContextMenuItem[] = [
    { label: "Insert Blank Page", onClick: () => insertBlankAt(currentPage + 1) },
    { label: "Insert Pages from PDF…", onClick: insertExternal },
    { label: "Extract Pages…", separatorBefore: true, onClick: () => shell.extractPages() },
    { label: "Split Document…", onClick: () => shell.splitDocument(), disabled: pageCount <= 1 },
    { label: "Number Pages…", separatorBefore: true, onClick: () => shell.numberPages() },
    { label: "Create Page Labels…", onClick: () => shell.createPageLabels() },
    { label: "Re-Label This Page", onClick: () => startEditLabel(currentPage) },
    {
      label: "Rotate Clockwise",
      separatorBefore: true,
      onClick: () => void conductor.dispatch("page.rotate", { pages: panelScope, deltaDeg: 90 }),
    },
    {
      label: "Rotate Counter-clockwise",
      onClick: () => void conductor.dispatch("page.rotate", { pages: panelScope, deltaDeg: -90 }),
    },
    /**
     * §1875-1881. ⚠⚠ These act on the SELECTION when there is one, and on the
     * current page otherwise — the panel had no selection at all when they were
     * written, so "Cut Pages" was a plural name for a single-page command.
     * ⚠ The labels say which, because "Cut Pages" giving one sheet or eleven
     * depending on invisible state is the thing that makes a menu untrustworthy.
     */
    { label: `Cut ${scopeLabel}`, separatorBefore: true, disabled: pageCount <= panelScope.length,
      title: pageCount <= panelScope.length ? "Can't delete the last page" : undefined,
      onClick: () => pageCount > panelScope.length && void conductor.dispatch("page.cut", { pages: panelScope }) },
    { label: `Copy ${scopeLabel}`, onClick: () => void conductor.dispatch("page.copy", { pages: panelScope }) },
    { label: pasteLabel(clip), disabled: !clip?.pages.length,
      title: clip?.pages.length ? undefined : "Clipboard is empty",
      onClick: () => clip?.pages.length && void conductor.dispatch("page.paste", {}) },
    // ⚠ Deliberately singular: a Snapshot is ONE image on the clipboard, and the
    // clipboard holds one. Scoping it to a selection would put the last sheet
    // there and look like it had copied them all.
    { label: "Copy Page to Snapshot", onClick: () => void conductor.dispatch("page.copyToSnapshot", {}) },
    { label: selIdx.length > 1 ? `Delete ${selIdx.length} pages` : "Delete Page", separatorBefore: true,
      disabled: pageCount <= panelScope.length,
      title: pageCount <= panelScope.length ? "Can't delete the last page" : undefined,
      onClick: () => pageCount > panelScope.length && void conductor.dispatch("page.delete", { pages: panelScope }) },
    { label: "Select all pages", disabled: pageCount === 0 || selIdx.length === pageCount,
      onClick: () => setSelection(selectAll(model)) },
    { label: "Clear page selection", disabled: selIdx.length === 0,
      onClick: () => activeDocId && usePageSelectionStore.getState().clear(activeDocId) },
    /**
     * ⚠⚠ **Three of these used to be greyed out beside a comment saying they
     * "need subsystems not yet built", while the SAME `shell` command sat
     * enabled in the Menu Bar one file over** — `Document ▸ Replace Pages…`,
     * `Document ▸ Flatten Markups…` and `File ▸ Markups Summary (PDF)…` in
     * `MenuBar.tsx`, each with its engine, dialog and wiring all shipping.
     * ⚠ Cited by MENU PATH, not by line. The three numbers that used to be here
     * — `:537`, `:600`, `:429` — pointed at a closing brace, the Format Painter
     * row and a `conductor.dispatch` respectively, and had done for a long time.
     * `pathCitations.test.ts` only refuses a pin that lands on a BLANK line, so
     * all three drifted onto other code and stayed green. A user who opened this
     * panel was told a built feature did not exist. Wired on the owner's call,
     * 2026-08-21.
     *
     * ⚠ This is the `docs/TODO.md` A1-A3 class ("on screen, actively
     * misleading"), which was closed 2026-08-05 — and `sourceHygiene` could not
     * see it, because the claim was a **disabled menu item** rather than prose.
     */
    { label: "Replace Pages…", separatorBefore: true, onClick: shell.replacePages, disabled: !doc },
    { label: "Flatten Markups…", onClick: shell.flattenMarkups, disabled: !doc },
    { label: "Markups Summary (PDF)…", onClick: shell.markupSummary, disabled: !doc },
    /**
     * ⚠⚠ **This docstring used to call all three rows below "still planned",
     * with Page Setup "genuinely unbuilt — `soon()` in the Menu Bar too
     * (`MenuBar.tsx:598` (sic))".** All three shipped 2026-08-21 and are wired
     * immediately beneath it. `MenuBar.tsx:598` (sic) is `soon("Layered Pages…")`
     * today and Page Setup is `{ label: "Page Setup…", action: shell.pageSetup, … }` in
     * `MenuBar.tsx`, enabled — **a stale line
     * citation reads perfectly while naming something else entirely**, which is
     * the §n trap one level down, in source rather than in the spec.
     *
     * ⚠ It survived two guards at once: `sourceHygiene`'s claim regex said
     * `not built` and this said `unbuilt`, and `NOT_A_CLAIM` exempted this file
     * by BARE NAME — every line in it, which is what that list's own comment
     * warns about after `sets.ts` did the same. Both corrected 2026-08-26.
     */
    { label: "Page Setup…", separatorBefore: true, onClick: shell.pageSetup, disabled: !doc },
    /**
     * §1901 — the same Export dialog, scoped to this panel's selection.
     *
     * ⚠⚠ It was `soon()` and genuinely blocked: "in one of several formats",
     * and there were none. F13's image / text exporters shipped 2026-08-21 and
     * unblocked it. ⚠ It was also `probe-pagesmenu.mjs`'s LAST disabled row —
     * that probe's control is a disabled STATE now (Paste Pages with an empty
     * clipboard), so it no longer depends on a feature staying unbuilt.
     */
    { label: "Export Pages…", onClick: () => shell.exportAs("png", pageRangeText(panelScope)), disabled: !doc },
    // §1905 — the Print dialog, which offers "Selected pages" whenever the panel
    // has a selection. ⚠ Not a second dialog; see `shell.printPages`.
    { label: "Print Pages…", onClick: shell.printPages, disabled: !doc },
  ];
  const openPagesMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setPagesMenu({ x: r.left, y: r.bottom });
  };

  /**
   * The BACKGROUND menu — the strip beside and below the thumbnails.
   *
   * ⚠ It is `pagesMenuItems` ITSELF, not a shorter copy of it. Convention rule 6
   * says the surfaces dispatch the same action; the strongest form of that is
   * one array. The alternative — a hand-picked "background subset" — is a second
   * list of page operations that starts identical and drifts the first time
   * either is edited, and nothing would report the drift.
   *
   * ⚠ Every item here is page-scoped rather than row-scoped: they act on the
   * CURRENT page, which is what the "…" toolbar button opening the same list has
   * always meant. Right-clicking beside a thumbnail is not a way to address that
   * thumbnail — that is what right-clicking the thumbnail is for.
   */
  const bgMenu = usePanelMenu();

  if (!doc) {
    return (
      <div ref={wrapRef} className={`pages-panel-wrap pages-panel-wrap--${orientation} pages-empty`}>
        No document open
      </div>
    );
  }

  return (
    <div ref={wrapRef} className={`pages-panel-wrap pages-panel-wrap--${orientation}`}>
      <div className="pages-toolbar" role="toolbar" aria-label={tr("pages.actionsAria")}>
        <Tooltip content="Insert blank page" placement="bottom">
          <button className="pages-tool-btn" onClick={insertBlank} aria-label={tr("pages.insertBlankAria")}>
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
              <rect x="3" y="1.5" width="8" height="11" fill="none" stroke="currentColor" strokeWidth="1.2" />
              <line x1="10.5" y1="10.5" x2="14.5" y2="14.5" stroke="currentColor" strokeWidth="1.2" />
              <line x1="12.5" y1="10.5" x2="12.5" y2="14.5" stroke="currentColor" strokeWidth="1.2" />
              <line x1="10.5" y1="12.5" x2="14.5" y2="12.5" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </button>
        </Tooltip>
        <Tooltip content={selIdx.length > 1 ? `Rotate ${selIdx.length} pages 90° CW` : "Rotate 90° CW"} placement="bottom">
          <button className="pages-tool-btn" onClick={rotatePage} aria-label={tr("pages.rotateAria")}>
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
              <path
                d="M12.5 5.5a5 5 0 1 0 1 3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
              <path d="M12.8 2.5 L13 5.7 L9.9 5.2 Z" fill="currentColor" />
            </svg>
          </button>
        </Tooltip>
        <Tooltip content="Insert from PDF…" placement="bottom">
          <button className="pages-tool-btn" onClick={insertExternal} aria-label={tr("pages.insertPdfAria")}>
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
              <rect x="2.5" y="1.5" width="7" height="10" fill="none" stroke="currentColor" strokeWidth="1.2" />
              <line x1="12" y1="6" x2="12" y2="13.5" stroke="currentColor" strokeWidth="1.2" />
              <path d="M9.8 11.3 L12 13.8 L14.2 11.3" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </button>
        </Tooltip>
        <div className="pages-tool-sep" />
        <Tooltip content={selIdx.length > 1 ? `Delete ${selIdx.length} pages` : "Delete page"} placement="bottom">
          <button
            className="pages-tool-btn pages-tool-danger"
            onClick={deletePage}
            aria-label={tr("pages.deleteAria")}
            aria-disabled={!canDelete}
            disabled={!canDelete}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
              <line x1="2.5" y1="4" x2="13.5" y2="4" stroke="currentColor" strokeWidth="1.2" />
              <path d="M4 4 L4.7 14 H11.3 L12 4" fill="none" stroke="currentColor" strokeWidth="1.2" />
              <line x1="6.5" y1="2" x2="9.5" y2="2" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </button>
        </Tooltip>
        <Tooltip content="More page actions" placement="bottom">
          <button
            className="pages-tool-btn pages-tool-menu"
            onClick={openPagesMenu}
            aria-label={tr("pages.menuAria")}
            aria-haspopup="menu"
          >
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
              <circle cx="8" cy="3.5" r="1.4" fill="currentColor" />
              <circle cx="8" cy="8" r="1.4" fill="currentColor" />
              <circle cx="8" cy="12.5" r="1.4" fill="currentColor" />
            </svg>
          </button>
        </Tooltip>
      </div>
      {availableDisciplines.length > 0 && (
        <div className="mk-chip-bar" data-testid="pages-discipline-chips" role="group" aria-label={tr("pages.filterDisciplineAria")}>
          <button
            type="button"
            className={`ai-chip${!disciplineFilter ? " ai-chip--active" : ""}`}
            onClick={() => setDisciplineFilter("")}
          >
            All ({pageCount})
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
      {selIdx.length > 1 && (
        <div className="pnl-toolbar" data-testid="pages-batch-bar">
          <span className="pnl-count">{selIdx.length} selected</span>
          <button type="button" className="tool" onClick={rotatePage} title={tr("pages.rotateSelectedTitle")}>
            {tr("pages.rotate")}
          </button>
          <button type="button" className="tool" onClick={() => shell.numberPages()} title={tr("pages.renumberTitle")}>
            {tr("pages.renumber")}
          </button>
          <button type="button" className="tool" onClick={() => shell.extractPages()} title={tr("pages.extractTitle")}>
            {tr("pages.extract")}
          </button>
          <button type="button" className="tool" disabled={!canDelete} onClick={deletePage} title={canDelete ? "Delete selected pages" : "Document must keep at least 1 page"}>
            {tr("pages.delete")}
          </button>
          <span className="pnl-grow" />
          <button
            className="pnl-linkbtn"
            onClick={() => activeDocId && usePageSelectionStore.getState().clear(activeDocId)}
          >
            {tr("pages.clear")}
          </button>
        </div>
      )}
      <div
        className={`pages-panel${extDropOver ? " pages-panel--ext-drop" : ""}`}
        ref={scrollRef}
        data-pages-drop="true"
        onKeyDown={onKeyDown}
        onContextMenu={bgMenu.open}
        onDragEnter={(e) => {
          if (!isExternalFiles(e) || !activeDocId) return;
          e.preventDefault();
          e.stopPropagation();
          setExtDropOver(true);
        }}
        onDragOver={(e) => {
          if (!isExternalFiles(e) || !activeDocId) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          if (!extDropOver) setExtDropOver(true);
          if (extDropAt !== pageCount) setExtDropAt(pageCount);
        }}
        onDragLeave={(e) => {
          if (!isExternalFiles(e)) return;
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setExtDropOver(false);
            setExtDropAt(null);
          }
        }}
        onDrop={(e) => {
          if (!isExternalFiles(e) || !activeDocId) return;
          e.preventDefault();
          e.stopPropagation();
          setExtDropOver(false);
          setExtDropAt(null);
          void emitExternalFilesDrop(e.dataTransfer.files, pageCount);
        }}
      >
        <div className="pages-inner" style={{ height: rowVirtualizer.getTotalSize() }}>
          {rows.map((row) => (
            <div
              key={row.key}
              className="pages-row"
              style={{ transform: `translateY(${row.start}px)`, height: row.size, gap: GAP }}
            >
              {Array.from({ length: cols }, (_, c) => {
                const slot = row.index * cols + c;
                if (slot >= effCount) return null;
                const index = visiblePageIndices[slot]!;
                const url = cache?.get(index);
                const active = index === currentPage;
                const h = effThumbW / aspectOf(index);
                const label = labelOf(index);
                const extCellHighlight =
                  extDropOver && (extDropAt === index || (extDropAt === index + 1 && index === pageCount - 1));
                return (
                  <div
                    key={index}
                    className={`page-cell${extCellHighlight ? " page-cell--ext-drop" : ""}`}
                    data-page-index={index}
                  >
                  <button
                    ref={active ? activeBtnRef : undefined}
                    tabIndex={active ? 0 : -1}
                    draggable={!disciplineFilter && editingLabel === null && pageCount > 1}
                    className={`page-thumb-row${active ? " active" : ""}${isSelected(selection, model, index) ? " selected" : ""}`}
                    style={{
                      ...(dropPage === index ? { outline: "2px solid var(--accent)", outlineOffset: -2 } : {}),
                      ...(dragPage === index ? { opacity: 0.45 } : {}),
                    }}
                    onDragStart={(e) => {
                      setDragPage(index);
                      e.dataTransfer.effectAllowed = "move";
                      e.dataTransfer.setData("text/plain", String(index));
                    }}
                    onDragOver={(e) => {
                      if (isExternalFiles(e) && activeDocId) {
                        e.preventDefault();
                        e.stopPropagation();
                        e.dataTransfer.dropEffect = "copy";
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const at = e.clientY < r.top + r.height * 0.4 ? index : index + 1;
                        if (!extDropOver) setExtDropOver(true);
                        if (extDropAt !== at) setExtDropAt(at);
                        return;
                      }
                      if (dragPage === null || dragPage === index) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (dropPage !== index) setDropPage(index);
                    }}
                    onDragLeave={() => {
                      if (dropPage === index) setDropPage(null);
                    }}
                    onDrop={(e) => {
                      if (isExternalFiles(e) && activeDocId) {
                        e.preventDefault();
                        e.stopPropagation();
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const at = e.clientY < r.top + r.height * 0.4 ? index : index + 1;
                        setExtDropOver(false);
                        setExtDropAt(null);
                        void emitExternalFilesDrop(e.dataTransfer.files, at);
                        return;
                      }
                      e.preventDefault();
                      if (dragPage !== null && dragPage !== index && activeDocId) {
                        void conductor.dispatch("page.reorder", { docId: activeDocId, from: dragPage, to: index });
                      }
                      setDragPage(null);
                      setDropPage(null);
                    }}
                    onDragEnd={() => {
                      setDragPage(null);
                      setDropPage(null);
                    }}
                    onClick={(e) => {
                      if (!activeDocId) return;
                      setSelection(selectionAfterClick(selection, model, index, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }));
                      // ⚠ Navigation is UNCONDITIONAL and deliberately survives
                      // the new gesture: clicking a thumbnail has always gone to
                      // that page, and making it conditional on the modifiers
                      // would break the panel's oldest behaviour to add a new one.
                      setCurrentPage(activeDocId, index);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      if (!activeDocId) return;
                      /**
                       * ⚠⚠ Right-clicking OUTSIDE the selection selects that page
                       * first, so what the menu will act on is what is highlighted.
                       * Leaving a stale multi-page selection on screen while the
                       * menu silently scoped to one page — or the reverse — is how
                       * a Delete takes sheets the user was not looking at.
                       */
                      if (!isSelected(selection, model, index)) {
                        setSelection(selectionAfterClick(selection, model, index));
                      }
                      setCurrentPage(activeDocId, index);
                      setMenu({ x: e.clientX, y: e.clientY, page: index });
                    }}
                    aria-label={`Go to page ${label}`}
                    aria-current={active ? "true" : undefined}
                    aria-selected={isSelected(selection, model, index) || undefined}
                    title={`Page ${label}`}
                  >
                    <span className="page-thumb" style={{ width: effThumbW, height: h, position: "relative" }}>
                      {url ? (
                        <img src={url} alt="" width={effThumbW} height={h} draggable={false} decoding="async" />
                      ) : (
                        <span className="page-thumb-skeleton" />
                      )}
                      {activeDocId && activeScene && (() => {
                        const ps = sizes?.get(index) ?? rt?.pages.get(index);
                        return ps ? (
                          <ThumbMarkups
                            pageMarkups={markupsByPage.get(index)}
                            layers={activeScene.layers}
                            width={effThumbW}
                            height={h}
                            pageW={ps.width}
                            pageH={ps.height}
                          />
                        ) : null;
                      })()}
                      {ocrCompletedSet.has(index) && (
                        <span
                          className="pg-ocr-badge"
                          data-testid={`page-txt-badge-${index}`}
                          title={tr("pages.ocrAddedTitle")}
                        >
                          TXT
                        </span>
                      )}
                      {peerBadgesByPage.get(index)?.length ? (
                        <span className="pg-peer-badges" data-testid={`page-peer-badges-${index}`}>
                          {peerBadgesByPage.get(index)!.slice(0, 3).map((b) => (
                            <span key={b} className="pg-peer-badge">
                              {b}
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </span>
                    <span
                      className="page-thumb-label"
                      style={{ width: effThumbW }}
                      onDoubleClick={
                        editingLabel === index
                          ? undefined
                          : (e) => {
                              e.stopPropagation();
                              startEditLabel(index);
                            }
                      }
                      title={editingLabel === index ? undefined : "Double-click to edit label"}
                    >
                      {editingLabel === index ? (
                        <input
                          className="page-label-input"
                          autoFocus
                          value={labelDraft}
                          aria-label={`Page ${index + 1} label`}
                          onChange={(e) => setLabelDraft(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") commitLabel();
                            else if (e.key === "Escape") setEditingLabel(null);
                          }}
                          onBlur={commitLabel}
                        />
                      ) : (
                        <>
                          <span className="page-thumb-title">{label}</span>
                          {label !== String(index + 1) && (
                            <span className="page-thumb-seq">{index + 1}</span>
                          )}
                        </>
                      )}
                    </span>
                  </button>
                  {/* Hover "+" between pages → insert a blank sheet at this boundary. */}
                  <button
                    className="page-insert-after"
                    onClick={() => insertBlankAt(index + 1)}
                    aria-label={`Insert blank page after page ${label}`}
                    title={tr("pages.insertBlankTitle")}
                  >
                    <span className="page-insert-plus">+</span>
                  </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="pages-sizebar">
        <button
          className="pages-size-btn"
          onClick={() => setThumbSize(thumbW - STEP)}
          disabled={thumbW <= PAGES_THUMB_MIN}
          aria-label={tr("pages.smallerThumbsAria")}
          title={tr("pages.smallerTitle")}
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
            <rect x="5" y="5" width="6" height="6" fill="currentColor" />
          </svg>
        </button>
        <input
          className="pages-size-slider"
          type="range"
          min={PAGES_THUMB_MIN}
          max={PAGES_THUMB_MAX}
          value={thumbW}
          onChange={(e) => setThumbSize(Number(e.target.value))}
          aria-label={tr("pages.thumbSizeAria")}
        />
        <button
          className="pages-size-btn"
          onClick={() => setThumbSize(thumbW + STEP)}
          disabled={thumbW >= PAGES_THUMB_MAX}
          aria-label={tr("pages.largerThumbsAria")}
          title={tr("pages.largerTitle")}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <rect x="2" y="2" width="12" height="12" fill="currentColor" />
          </svg>
        </button>
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={pageMenuItems(menu.page)} onClose={() => setMenu(null)} />
      )}
      {pagesMenu && (
        <ContextMenu x={pagesMenu.x} y={pagesMenu.y} items={pagesMenuItems} onClose={() => setPagesMenu(null)} />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={pagesMenuItems} onClose={bgMenu.close} />
    </div>
  );
}
