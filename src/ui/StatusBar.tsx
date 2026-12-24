import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { useLayoutStore } from "../state/layoutStore";
import { EMPTY_SCENE, useSceneStore } from "../state/sceneStore";
import { useDocumentsStore } from "../state/documentsStore";
import { docRegistry } from "../engine/documents/registry";
import { resolvePageLabel, usePageModelStore } from "../state/pageModelStore";
import { useAppStore } from "../state/store";
import { useOcrQueueStore } from "../state/ocrQueueStore";
import { useSettingsStore } from "../state/settingsStore";
import { useCalibrationStore } from "../state/calibrationStore";
import { resolveCalibration, resolveOrigin, type ScaleCalibration } from "../engine/measure/calibration";
import { describeSize } from "../engine/pages/sheetSizes";
import { toOriginCoords } from "../engine/measure/pageOrigin";
import { formatArea, formatLength } from "../engine/measure/format";
import { computeMeasurement } from "../engine/measure/measurement";
import { MAX_ZOOM, MIN_ZOOM } from "../engine/viewport/ViewportTransform";
import { bus } from "../ipc/bus";
import { useShell } from "./shell/ShellContext";
import { LAYOUT_PRESETS } from "./shell/layouts";
import { Select } from "./common/Select";
import { Tooltip } from "./common/Tooltip";
import { ContextMenu } from "./common/ContextMenu";
import { anySnap, snapSummary, toggleSnap, toggleSnapKind, type SnapBehavior, type SnapKinds } from "../engine/settings/snapToggle";
import { ViewIcon } from "./icons";
import { useUpdaterStore } from "../state/updaterStore";
import { indicatorLabel, prominence } from "../updater/core/policy";
import { DEFAULT_UPDATER_TEXT } from "../updater/defaultText";
import { usePwaStore } from "../state/pwaStore";
import { retryHuddleSync, useHuddleStore } from "./huddleSession";
import { retryPlanroomSync, usePlanroomStore } from "./planroomSession";
import { useViewSyncStore } from "../state/viewSyncStore";
import {
  compareAlignedPages,
  overlayAlignedPages,
  prepareViewSyncDocs,
  saveCurrentPairOffsets,
} from "./shell/alignedCompare";
import { useT } from "./useT";

// Log-mapped zoom slider: even feel across the whole 0.1×–64× range.
const SLIDER_MAX = 1000;
const LOG_SPAN = Math.log(MAX_ZOOM / MIN_ZOOM);
const scaleToSlider = (s: number) => {
  // Never let a non-finite scale reach the slider's `value` (React warns on NaN).
  const safe = Number.isFinite(s) ? s : 1;
  return Math.round((Math.log(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, safe)) / MIN_ZOOM) / LOG_SPAN) * SLIDER_MAX);
};
const sliderToScale = (v: number) => MIN_ZOOM * Math.exp((v / SLIDER_MAX) * LOG_SPAN);

/**
 * Persistent footer status bar (spec §2.0). Always visible — the Markups List
 * bottom sheet collapses *into* this bar. Hosts the layout preset selector,
 * zoom controls (slider + fit page / fit width), page navigation, active file,
 * and the live cursor position (canonical PDF points).
 */
export function StatusBar() {
  const shell = useShell();
  const collapsed = useLayoutStore((s) => s.markupsCollapsed);
  const toggleMarkups = useLayoutStore((s) => s.toggleMarkups);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const setCurrentPage = useDocumentsStore((s) => s.setCurrentPage);
  const selectedScene = useSceneStore(
    (s) => (activeDocId ? s.scenes[activeDocId] : undefined) ?? EMPTY_SCENE,
  );
  const count = selectedScene.markups.length;
  const activeTool = useSceneStore((s) => s.activeTool);
  const scale = useAppStore((s) => s.viewport.scale);

  // Live cursor readout. Coalesce high-frequency pointer events with rAF so the
  // footer never re-renders more than once per frame.
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const pending = useRef<{ x: number; y: number } | null>(null);
  const raf = useRef<number | null>(null);
  useEffect(() => {
    return bus.on("cursor:moved", (p) => {
      pending.current = p;
      if (raf.current != null) return;
      raf.current = requestAnimationFrame(() => {
        raf.current = null;
        setCursor(pending.current);
      });
    });
  }, []);
  useEffect(() => () => { if (raf.current != null) cancelAnimationFrame(raf.current); }, []);

  const fileName = doc?.name ?? null;
  const pageCount = doc?.pageCount ?? 0;
  const page = doc?.currentPage ?? 0;
  const hasDoc = !!activeDocId;
  usePageModelStore((s) => s.modelOf(activeDocId));
  const [labelTick, bumpLabels] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const u1 = bus.on("pages:changed", ({ docId }) => {
      if (docId === activeDocId) bumpLabels();
    });
    const u2 = bus.on("document:bytesChanged", ({ docId }) => {
      if (docId === activeDocId) bumpLabels();
    });
    return () => {
      u1();
      u2();
    };
  }, [activeDocId]);
  const rtLabels = activeDocId ? docRegistry.get(activeDocId)?.pageLabels ?? null : null;
  const sheetLabel = activeDocId ? resolvePageLabel(activeDocId, page, rtLabels) : "";

  // Per-element visibility (Settings ▸ Interface ▸ Status Bar).
  const sb = useSettingsStore((s) => s.settings.layout.statusBar);
  const ocrJob = useOcrQueueStore((s) => s.job);

  const footerRef = useRef<HTMLElement>(null);

  // Inline editing of the zoom % and page number (click → type a value → Enter).
  const [edit, setEdit] = useState<null | "zoom" | "page">(null);
  const [draft, setDraft] = useState("");
  const beginEdit = (which: "zoom" | "page", initial: string) => {
    setDraft(initial);
    setEdit(which);
  };
  const commitZoom = () => {
    const pct = parseFloat(draft);
    if (Number.isFinite(pct) && pct > 0) bus.emit("view:setZoom", pct / 100);
    setEdit(null);
  };
  const commitPage = () => {
    if (activeDocId) {
      const trimmed = draft.trim();
      const lower = trimmed.toLowerCase();
      let matched = -1;
      for (let i = 0; i < pageCount; i++) {
        if (resolvePageLabel(activeDocId, i, rtLabels).toLowerCase() === lower) {
          matched = i;
          break;
        }
      }
      if (matched >= 0) {
        setCurrentPage(activeDocId, matched);
      } else {
        const n = parseInt(trimmed, 10);
        if (Number.isFinite(n)) setCurrentPage(activeDocId, n - 1); // clamps
      }
    }
    setEdit(null);
  };

  // Active page's effective scale (Set Scale tool): page override → set default.
  const units = useSettingsStore((s) => s.settings.units);
  const pageViewMode = useSettingsStore((s) => s.settings.behavior.pageViewMode);
  const sideBySide = useSettingsStore((s) => s.settings.behavior.pageSideBySide);
  const viewSync = useSettingsStore((s) => s.settings.behavior.viewSync);
  const syncOffsets = useViewSyncStore((s) => s.offsets);
  const syncAlignByLabel = useViewSyncStore((s) => s.alignByLabel);
  const activeSyncOffset = activeDocId ? (syncOffsets[activeDocId] ?? 0) : 0;
  const hasAnySyncOffset = Object.values(syncOffsets).some((v) => v !== 0);
  const [syncMenu, setSyncMenu] = useState<{ x: number; y: number } | null>(null);
  const setViewSyncMode = (next: "off" | "document" | "page") => {
    if (next !== "off" && shell.paneCount() < 2) {
      shell.splitView("right");
    }
    if (next === "document") {
      prepareViewSyncDocs(useViewSyncStore.getState().alignByLabel);
    }
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, viewSync: next },
    }));
  };
  const togglePageViewMode = () =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, pageViewMode: s.behavior.pageViewMode === "single" ? "continuous" : "single" },
    }));
  const toggleSideBySide = () =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, pageSideBySide: !s.behavior.pageSideBySide },
    }));
  const cycleViewSync = () => {
    const next = viewSync === "off" ? "document" : viewSync === "document" ? "page" : "off";
    setViewSyncMode(next);
  };
  // Snapping (`engine/settings/snapToggle.ts`). The button is on when ANY kind is on — there
  // is no master switch, so View ▸ Grid & Snap's ticks can never disagree with it.
  const snapGrid = useSettingsStore((s) => s.settings.behavior.snapToGrid);
  const snapMarkup = useSettingsStore((s) => s.settings.behavior.snapToMarkup);
  const snapContent = useSettingsStore((s) => s.settings.behavior.snapToContent);
  const snapKinds: SnapKinds = { grid: snapGrid, markup: snapMarkup, content: snapContent };
  const snapOn = anySnap(snapKinds);
  const writeSnap = (f: (b: SnapBehavior) => SnapBehavior) =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, ...f(s.behavior) } }));
  const [snapMenu, setSnapMenu] = useState<{ x: number; y: number } | null>(null);
  const [polarMenu, setPolarMenu] = useState<{ x: number; y: number } | null>(null);
  const [scaleMenu, setScaleMenu] = useState<{ x: number; y: number } | null>(null);
  const [zoomMenu, setZoomMenu] = useState<{ x: number; y: number } | null>(null);
  const [cadMenu, setCadMenu] = useState<{ x: number; y: number } | null>(null);
  const orthoOn = useSettingsStore((s) => s.settings.sketchToScale.ortho);
  const polarOn = useSettingsStore((s) => s.settings.sketchToScale.polarTracking);
  const polarInc = useSettingsStore((s) => s.settings.sketchToScale.polarIncrementDeg);
  const otrackOn = useSettingsStore((s) => s.settings.sketchToScale.objectTracking);
  const [pageSizePt, setPageSizePt] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    if (!activeDocId) {
      setPageSizePt(null);
      return;
    }
    const rt = docRegistry.get(activeDocId);
    const cached = rt?.pageSizes.get(page);
    if (cached) {
      setPageSizePt(cached);
      return;
    }
    let cancelled = false;
    setPageSizePt(null);
    if (rt?.renderer?.pageSize) {
      void rt.renderer
        .pageSize(page)
        .then((sz) => {
          if (!cancelled && sz) setPageSizePt(sz);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [activeDocId, page, pageCount, labelTick]);
  const pageSizeLabel = pageSizePt ? describeSize(pageSizePt.width, pageSizePt.height) : null;
  const QUICK_SCALES: { label: string; cal: ScaleCalibration }[] = [
    { label: '1/16" = 1\'-0"', cal: { name: '1/16" = 1\'-0"', scaleX: 16 / 72, scaleY: 16 / 72, isAnisotropic: false, unit: "foot" } },
    { label: '1/8" = 1\'-0"', cal: { name: '1/8" = 1\'-0"', scaleX: 8 / 72, scaleY: 8 / 72, isAnisotropic: false, unit: "foot" } },
    { label: '3/16" = 1\'-0"', cal: { name: '3/16" = 1\'-0"', scaleX: 1 / (0.1875 * 72), scaleY: 1 / (0.1875 * 72), isAnisotropic: false, unit: "foot" } },
    { label: '1/4" = 1\'-0"', cal: { name: '1/4" = 1\'-0"', scaleX: 4 / 72, scaleY: 4 / 72, isAnisotropic: false, unit: "foot" } },
    { label: '1/2" = 1\'-0"', cal: { name: '1/2" = 1\'-0"', scaleX: 2 / 72, scaleY: 2 / 72, isAnisotropic: false, unit: "foot" } },
    { label: '1" = 1\'-0"', cal: { name: '1" = 1\'-0"', scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" } },
    { label: '1" = 10\'', cal: { name: '1" = 10\'', scaleX: 10 / 72, scaleY: 10 / 72, isAnisotropic: false, unit: "foot" } },
    { label: '1" = 20\'', cal: { name: '1" = 20\'', scaleX: 20 / 72, scaleY: 20 / 72, isAnisotropic: false, unit: "foot" } },
    { label: '1" = 50\'', cal: { name: '1" = 50\'', scaleX: 50 / 72, scaleY: 50 / 72, isAnisotropic: false, unit: "foot" } },
    { label: "1:50 (metric)", cal: { name: "1:50", scaleX: (50 * 25.4) / 72 / 1000, scaleY: (50 * 25.4) / 72 / 1000, isAnisotropic: false, unit: "meter" } },
    { label: "1:100 (metric)", cal: { name: "1:100", scaleX: (100 * 25.4) / 72 / 1000, scaleY: (100 * 25.4) / 72 / 1000, isAnisotropic: false, unit: "meter" } },
    { label: "1:200 (metric)", cal: { name: "1:200", scaleX: (200 * 25.4) / 72 / 1000, scaleY: (200 * 25.4) / 72 / 1000, isAnisotropic: false, unit: "meter" } },
    { label: "1:500 (metric)", cal: { name: "1:500", scaleX: (500 * 25.4) / 72 / 1000, scaleY: (500 * 25.4) / 72 / 1000, isAnisotropic: false, unit: "meter" } },
  ];
  const t = useT();
  const snapItem = (kind: keyof SnapKinds, label: string) => ({
    label: (
      <>
        <span className="sb-snap-check">{snapKinds[kind] ? "✓" : ""}</span>
        {label}
      </>
    ),
    onClick: () => writeSnap((b) => toggleSnapKind(b, kind)),
  });
  const docCal = useCalibrationStore((s) => (activeDocId ? s.byDoc[activeDocId] : undefined));
  const pageCal = docCal?.pages[page];
  const calibration = pageCal ?? docCal?.default ?? undefined;
  const inheritedFromSet = !pageCal && !!docCal?.default;

  // Responsive collapse: as the bar narrows, hide peripheral groups by ascending
  // `data-sbcollapse` priority (1 = first to go: scale → location → filename →
  // zoom → view buttons → layout) until the single row fits. The markups toggle
  // and the page-nav are never tagged, so they always stay. Re-runs on resize
  // (ResizeObserver) and when the visible content changes (deps below).
  useLayoutEffect(() => {
    const footer = footerRef.current;
    if (!footer) return;
    const relayout = () => {
      // Each side (grid cell) is measured on its own: reveal all its tagged
      // groups, then hide them by ascending priority until the side fits its
      // cell — so the centred page-nav is never crowded or overlapped. Overflow
      // is the span of the visible children (last.right − first.left), which
      // works whether the side is left- or right-aligned (scrollWidth misses the
      // right side's left-spilling overflow).
      for (const side of footer.querySelectorAll<HTMLElement>(".sb-left, .sb-right")) {
        const items = Array.from(
          side.querySelectorAll<HTMLElement>("[data-sbcollapse]"),
        ).sort((a, b) => Number(a.dataset.sbcollapse) - Number(b.dataset.sbcollapse));
        items.forEach((el) => el.classList.remove("sb-hidden"));
        const overflows = () => {
          const kids = Array.from(side.children).filter(
            (c) => !c.classList.contains("sb-hidden") && c.getBoundingClientRect().width > 0,
          );
          if (kids.length === 0) return false;
          const rects = kids.map((k) => k.getBoundingClientRect());
          const minL = Math.min(...rects.map((r) => r.left));
          const maxR = Math.max(...rects.map((r) => r.right));
          return maxR - minL > side.clientWidth + 1;
        };
        for (const el of items) {
          if (!overflows()) break;
          el.classList.add("sb-hidden");
        }
      }
    };
    relayout();
    const ro = new ResizeObserver(relayout);
    ro.observe(footer);
    return () => ro.disconnect();
  }, [hasDoc, pageCount, page, calibration, inheritedFromSet, pageSizeLabel, sb]);

  return (
    <footer className="statusbar" aria-label="Status bar" ref={footerRef}>
      <span
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="status-sr-live"
      >
        {hasDoc
          ? `${fileName ?? "Document"}, Page ${sheetLabel && sheetLabel !== String(page + 1) ? `${sheetLabel} (${page + 1} of ${pageCount})` : `${page + 1} of ${pageCount}`}, ${Math.round(scale * 100)}%, tool ${activeTool}`
          : "No document open"}
      </span>
      {/* LEFT: markups toggle · subtotal · layout · view controls */}
      <div className="sb-left">
      {/* markups toggle */}
      {sb.markupList && (
      <Tooltip content={`${collapsed ? "Show" : "Collapse"} markups list (${count})`} placement="top">
        <button
          className={`sb-toggle${collapsed ? "" : " active"}`}
          aria-label={t("status.markupsList")}
          aria-pressed={!collapsed}
          onClick={toggleMarkups}
        >
          <span className="sb-toggle-ico"><ViewIcon id="markups" /></span>
          <span className="sb-count">{count}</span>
        </button>
      </Tooltip>
      )}
      {/* running takeoff subtotal when measurements are selected */}
      {hasDoc && activeDocId && selectedScene.selection.length > 0 && (() => {
        const MEASURE_KINDS = new Set(["length", "polylength", "area", "count", "lengthdim"]);
        const selMeas = selectedScene.markups.filter(
          (m) => selectedScene.selection.includes(m.id) && MEASURE_KINDS.has(m.type),
        );
        if (selMeas.length === 0) return null;
        let lenSum = 0;
        let areaSum = 0;
        let countSum = 0;
        let lastCal = calibration;
        for (const m of selMeas) {
          if (m.type === "count") {
            countSum += 1;
            continue;
          }
          const mCal = resolveCalibration(useCalibrationStore.getState().ofDoc(activeDocId), m.page, undefined);
          if (mCal) lastCal = mCal;
          const res = computeMeasurement(m, mCal);
          if (!res) continue;
          if (res.kind === "length") lenSum += res.value;
          else if (res.kind === "area") areaSum += res.value;
        }
        const parts: string[] = [];
        if (lenSum > 0 && lastCal) parts.push(formatLength(lenSum, lastCal, units));
        if (areaSum > 0 && lastCal) parts.push(formatArea(areaSum, lastCal, units));
        if (countSum > 0) parts.push(`${countSum} ct`);
        if (parts.length === 0) return null;
        return (
          <span
            className="sb-item"
            data-testid="sb-measure-subtotal"
            data-sbcollapse="2.5"
            title={`Selected measurement subtotal (${selMeas.length} item${selMeas.length === 1 ? "" : "s"})`}
          >
            Σ {parts.join(" · ")}
          </span>
        );
      })()}
      <OfflineSyncIndicator />
      <UpdateIndicator />

      {/* layout + new-view */}
      {sb.layout && (
      <div className="sb-group" data-sbcollapse="6">
        <Select
          value=""
          buttonLabel={<ViewIcon id="layout" />}
          tooltip="Viewport layout"
          disabled={!hasDoc}
          ariaLabel="Viewport layout"
          options={LAYOUT_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
          onChange={(id) => {
            const p = LAYOUT_PRESETS.find((x) => x.id === id);
            if (p) shell.applyLayout(p);
          }}
        />
        <Tooltip content="New view of the active document" placement="top">
          <button className="sb-btn sb-icon" aria-disabled={!hasDoc} aria-label="New view"
            onClick={() => hasDoc && shell.newView()}>
            <ViewIcon id="addView" />
          </button>
        </Tooltip>
      </div>
      )}

      {/* Viewport controls: page-view mode + 1:1 + fit */}
      {sb.viewport && (
      <div className="sb-group" data-sbcollapse="5">
        <Tooltip
          placement="top"
          content={
            /* ⚠ This button owns the SCROLL axis only; §485's spread is its own
               setting on the View menu. The wording follows both so it cannot
               claim "one page" while two are on screen. */
            pageViewMode === "single"
              ? sideBySide
                ? "Single spread (wheel pans) — click to scroll"
                : "Single page (wheel pans) — click to scroll"
              : sideBySide
                ? "Continuous spreads — click for single spread"
                : "Scroll pages — click for single page"
          }
        >
          <button
            className={`sb-btn sb-icon${pageViewMode === "continuous" ? " active" : ""}`}
            aria-label="Page view mode"
            aria-pressed={pageViewMode === "continuous"}
            onClick={togglePageViewMode}
          >
            <ViewIcon id={pageViewMode === "continuous" ? "pageScroll" : "pageSingle"} />
          </button>
        </Tooltip>
        <Tooltip
          placement="top"
          content={sideBySide ? "Side-by-Side (2-up) — click for 1-up" : "1-up — click for Side-by-Side (2-up)"}
        >
          <button
            className={`sb-btn sb-icon${sideBySide ? " active" : ""}`}
            aria-label="Side-by-side pages"
            aria-pressed={sideBySide}
            aria-disabled={!hasDoc}
            onClick={() => hasDoc && toggleSideBySide()}
          >
            <ViewIcon id="pageSpread" />
          </button>
        </Tooltip>
        <Tooltip
          placement="top"
          content={
            viewSync === "document"
              ? `View Sync: Document${activeSyncOffset !== 0 ? ` — page offset ${activeSyncOffset > 0 ? `+${activeSyncOffset}` : activeSyncOffset}` : ""} — click for Page`
              : viewSync === "page"
                ? "View Sync: Page — click to turn off"
                : shell.paneCount() < 2
                  ? "Split right & Synchronize views"
                  : "View Sync: Off — click for Synchronize Document"
          }
        >
          <button
            type="button"
            data-testid="sb-viewsync-btn"
            className={`sb-btn sb-icon${viewSync !== "off" ? " active" : ""}`}
            aria-label="Synchronize split views"
            aria-pressed={viewSync !== "off"}
            aria-disabled={!hasDoc}
            onClick={() => hasDoc && cycleViewSync()}
          >
            <ViewIcon id="viewSync" />
            <span style={{ marginInlineStart: 4 }}>
              {viewSync === "document"
                ? syncAlignByLabel
                  ? t("status.syncLabels")
                  : `${t("status.syncDoc")}${activeSyncOffset !== 0 ? ` (${activeSyncOffset > 0 ? `+${activeSyncOffset}` : activeSyncOffset})` : ""}`
                : viewSync === "page"
                  ? t("status.syncPage")
                  : t("status.sync")}
            </span>
          </button>
        </Tooltip>
        {hasDoc && activeDocId && viewSync === "document" && !syncAlignByLabel && (
          <span className="sb-group" data-testid="sb-sync-offset-pill">
            <button
              type="button"
              className="sb-btn"
              title="Decrease cover-page offset by 1"
              onClick={() => {
                useViewSyncStore.getState().nudgeOffset(activeDocId, -1);
                saveCurrentPairOffsets();
              }}
            >
              −
            </button>
            <button
              type="button"
              className="sb-btn"
              title="Reset cover-page offset to 0"
              onClick={() => {
                useViewSyncStore.getState().resetOffsets();
                saveCurrentPairOffsets();
              }}
            >
              {activeSyncOffset > 0 ? `+${activeSyncOffset}` : activeSyncOffset}
            </button>
            <button
              type="button"
              className="sb-btn"
              title="Increase cover-page offset by 1"
              onClick={() => {
                useViewSyncStore.getState().nudgeOffset(activeDocId, 1);
                saveCurrentPairOffsets();
              }}
            >
              +
            </button>
            <button
              type="button"
              className="sb-btn"
              title="Match current pages across split views"
              onClick={() => {
                useViewSyncStore.getState().alignFromCurrentPages(useDocumentsStore.getState().documents, activeDocId);
                saveCurrentPairOffsets();
              }}
            >
              Match
            </button>
          </span>
        )}
        <Tooltip content="View Sync options & cover-page offset" placement="top">
          <button
            type="button"
            className="sb-btn sb-caret"
            data-testid="sb-viewsync-menu"
            disabled={!hasDoc}
            aria-label="View Sync options"
            aria-haspopup="menu"
            aria-expanded={!!syncMenu}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setSyncMenu({ x: r.left, y: r.top });
            }}
          >
            ▾
          </button>
        </Tooltip>
        {syncMenu && activeDocId && (
          <ContextMenu
            x={syncMenu.x}
            y={syncMenu.y}
            items={[
              {
                label: (
                  <>
                    <span className="sb-snap-check">{viewSync === "document" ? "✓" : ""}</span>
                    Synchronize Document
                  </>
                ),
                onClick: () => setViewSyncMode("document"),
              },
              {
                label: (
                  <>
                    <span className="sb-snap-check">{viewSync === "page" ? "✓" : ""}</span>
                    Synchronize Page (Independent)
                  </>
                ),
                onClick: () => setViewSyncMode("page"),
              },
              {
                label: (
                  <>
                    <span className="sb-snap-check">{viewSync === "off" ? "✓" : ""}</span>
                    {t("status.syncOff")}
                  </>
                ),
                onClick: () => setViewSyncMode("off"),
              },
              {
                label: (
                  <>
                    <span className="sb-snap-check">{syncAlignByLabel ? "✓" : ""}</span>
                    {t("status.alignByLabel")}
                  </>
                ),
                separatorBefore: true,
                disabled: useDocumentsStore.getState().documents.length < 2,
                onClick: () => {
                  const next = !useViewSyncStore.getState().alignByLabel;
                  useViewSyncStore.getState().setAlignByLabel(next);
                  if (next) {
                    setViewSyncMode("document");
                  }
                },
              },
              {
                label: t("status.alignCurrent"),
                disabled: useDocumentsStore.getState().documents.length < 2,
                onClick: () => {
                  const docs = useDocumentsStore.getState().documents;
                  useViewSyncStore.getState().setAlignByLabel(false);
                  useViewSyncStore.getState().alignFromCurrentPages(docs, activeDocId);
                  saveCurrentPairOffsets();
                  setViewSyncMode("document");
                },
              },
              {
                label: `Page Offset +1 (This Doc)${activeSyncOffset ? ` [${activeSyncOffset > 0 ? `+${activeSyncOffset}` : activeSyncOffset}]` : ""}`,
                onClick: () => {
                  useViewSyncStore.getState().nudgeOffset(activeDocId, 1);
                  saveCurrentPairOffsets();
                },
              },
              {
                label: "Page Offset −1 (This Doc)",
                onClick: () => {
                  useViewSyncStore.getState().nudgeOffset(activeDocId, -1);
                  saveCurrentPairOffsets();
                },
              },
              {
                label: t("status.resetOffsets"),
                disabled: !hasAnySyncOffset && !syncAlignByLabel,
                onClick: () => {
                  useViewSyncStore.getState().setAlignByLabel(false);
                  useViewSyncStore.getState().resetOffsets();
                  saveCurrentPairOffsets();
                },
              },
              {
                label: t("status.compareAligned"),
                separatorBefore: true,
                disabled: useDocumentsStore.getState().documents.length < 2,
                onClick: () => compareAlignedPages(shell),
              },
              {
                label: t("status.overlayAligned"),
                disabled: useDocumentsStore.getState().documents.length < 2,
                onClick: () => void overlayAlignedPages(),
              },
            ]}
            onClose={() => setSyncMenu(null)}
          />
        )}
        <Tooltip content="Actual size — zoom to 100% (1:1)" placement="top">
          <button className="sb-btn sb-icon" aria-disabled={!hasDoc} aria-label="Actual size"
            onClick={() => hasDoc && bus.emit("view:command", "actualSize")}>
            <ViewIcon id="actualSize" />
          </button>
        </Tooltip>
        <Tooltip content="Fit page — zoom so the whole page fits the view" placement="top">
          <button className="sb-btn sb-icon" aria-disabled={!hasDoc} aria-label="Fit page"
            onClick={() => hasDoc && bus.emit("view:command", "fit")}>
            <ViewIcon id="fit" />
          </button>
        </Tooltip>
        <Tooltip content="Fit width — zoom so the page fills the view horizontally" placement="top">
          <button className="sb-btn sb-icon" aria-disabled={!hasDoc} aria-label="Fit width"
            onClick={() => hasDoc && bus.emit("view:command", "fitWidth")}>
            <ViewIcon id="fitWidth" />
          </button>
        </Tooltip>
      </div>
      )}

      </div>

      {/* CENTER: page navigation + sheet size — pinned to the exact middle by the grid column. */}
      <div className="sb-center">
      {hasDoc && sb.pages && (
        <div className="sb-group sb-pages">
          <Tooltip content="First page" placement="top">
            <button className="sb-btn" aria-disabled={page <= 0} aria-label="First page"
              onClick={() => activeDocId && page > 0 && setCurrentPage(activeDocId, 0)}>
              ⏮
            </button>
          </Tooltip>
          <Tooltip content="Previous page" placement="top">
            <button className="sb-btn" aria-disabled={page <= 0} aria-label="Previous page"
              onClick={() => activeDocId && page > 0 && setCurrentPage(activeDocId, page - 1)}>
              ◀
            </button>
          </Tooltip>
          {edit === "page" ? (
            <span className="sb-item sb-pagelabel">
              Page{" "}
              <input
                className="sb-numinput"
                type="text"
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                aria-label="Page number or sheet label"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitPage();
                  else if (e.key === "Escape") setEdit(null);
                }}
                onBlur={() => setEdit(null)}
              />
              /{pageCount}
            </span>
          ) : (
            <Tooltip content="Page — click to type a number or sheet label" placement="top">
              <button
                className="sb-item sb-pagelabel sb-editable"
                aria-label="Page number (click to edit)"
                onClick={() => beginEdit("page", sheetLabel || String(page + 1))}
              >
                {sheetLabel && sheetLabel !== String(page + 1)
                  ? `Page ${sheetLabel} (${page + 1}/${pageCount})`
                  : `Page ${page + 1}/${pageCount}`}
              </button>
            </Tooltip>
          )}
          <Tooltip content="Next page" placement="top">
            <button className="sb-btn" aria-disabled={page >= pageCount - 1} aria-label="Next page"
              onClick={() => activeDocId && page < pageCount - 1 && setCurrentPage(activeDocId, page + 1)}>
              ▶
            </button>
          </Tooltip>
          <Tooltip content="Last page" placement="top">
            <button className="sb-btn" aria-disabled={page >= pageCount - 1} aria-label="Last page"
              onClick={() => activeDocId && page < pageCount - 1 && setCurrentPage(activeDocId, pageCount - 1)}>
              ⏭
            </button>
          </Tooltip>
        </div>
      )}
      {hasDoc && sb.pageSize && pageSizeLabel && (() => {
        const cachedSizes = activeDocId ? docRegistry.get(activeDocId)?.pageSizes : undefined;
        let hasMixedSizes = false;
        if (cachedSizes && cachedSizes.size > 1) {
          let firstKey: string | null = null;
          for (const sz of cachedSizes.values()) {
            const lo = Math.round(Math.min(sz.width, sz.height));
            const hi = Math.round(Math.max(sz.width, sz.height));
            const key = `${lo}x${hi}`;
            if (firstKey === null) firstKey = key;
            else if (firstKey !== key) {
              hasMixedSizes = true;
              break;
            }
          }
        }
        const tip = hasMixedSizes
          ? "Mixed sheet sizes detected — click to open Page Setup / Normalize"
          : "Current page dimensions — click to open Page Setup / Normalize";
        return (
          <Tooltip content={tip} placement="top">
            <button
              type="button"
              className={`sb-btn sb-pagesize${hasMixedSizes ? " sb-pagesize--mixed" : ""}`}
              data-testid="sb-page-size"
              aria-label={tip}
              onClick={() => shell.pageSetup()}
            >
              {pageSizeLabel}
              {hasMixedSizes ? " · mixed" : ""}
            </button>
          </Tooltip>
        );
      })()}
      </div>

      {/* RIGHT: scale · zoom · snap · CAD precision · cursor */}
      <div className="sb-right">
      {/* scale + quick dropdown (paired with zoom & CAD drafting aids) */}
      {hasDoc && sb.scale && (
        <div className="sb-group" data-sbcollapse="3.8">
          <Tooltip
            content={
              inheritedFromSet
                ? "Scale inherited from Set default — click to override or calibrate this page"
                : "Current page scale — click to change or calibrate"
            }
            placement="top"
          >
            <button
              type="button"
              className={`sb-btn sb-scale${calibration ? " active" : " sb-scale-off"}`}
              data-testid="sb-scale-btn"
              aria-label="Page scale — click to change"
              aria-pressed={!!calibration}
              aria-haspopup="menu"
              aria-expanded={!!scaleMenu}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setScaleMenu({ x: r.left, y: r.top });
              }}
            >
              {calibration
                ? (calibration.name && !calibration.isAnisotropic
                    ? calibration.name
                    : calibration.isAnisotropic
                      ? `H 1" = ${formatLength(72 * calibration.scaleX, calibration, units)} · V 1" = ${formatLength(72 * calibration.scaleY, calibration, units)}`
                      : `1" = ${formatLength(72 * calibration.scaleX, calibration, units)}`) +
                  (inheritedFromSet ? " (set)" : "")
                : t("status.uncalibrated")}
            </button>
          </Tooltip>
          <Tooltip content="Scale presets" placement="top">
            <button
              type="button"
              className="sb-btn sb-caret"
              data-testid="sb-scale-caret"
              aria-label="Page scale presets"
              aria-haspopup="menu"
              aria-expanded={!!scaleMenu}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setScaleMenu({ x: r.left, y: r.top });
              }}
            >
              ▾
            </button>
          </Tooltip>
          {scaleMenu && (
            <ContextMenu
              x={scaleMenu.x}
              y={scaleMenu.y}
              items={[
                ...QUICK_SCALES.map((preset) => ({
                  label: (
                    <>
                      <span className="sb-snap-check">{calibration?.name === preset.cal.name ? "✓" : ""}</span>
                      {preset.label}
                    </>
                  ),
                  onClick: () => {
                    if (activeDocId) useCalibrationStore.getState().setPage(activeDocId, page, preset.cal);
                  },
                })),
                {
                  label: t("status.calibrateTwoPoints"),
                  separatorBefore: true,
                  onClick: () => {
                    useSceneStore.getState().setActiveTool("setscale");
                    useAppStore.getState().setNotice(t("status.calibrateNotice"));
                  },
                },
                ...(pageCal
                  ? [
                      {
                        label: "Clear Page Scale Override",
                        onClick: () => {
                          if (activeDocId) useCalibrationStore.getState().clearPage(activeDocId, page);
                        },
                      },
                    ]
                  : []),
              ]}
              onClose={() => setScaleMenu(null)}
            />
          )}
        </div>
      )}
      {/* Zoom cluster (right of the page-nav): − · slider · + · editable % */}
      {sb.zoom && (
      <div className="sb-group" data-sbcollapse="4">
        <Tooltip content="Zoom out" placement="top">
          <button className="sb-btn" aria-disabled={!hasDoc} aria-label={t("status.zoomOut")}
            onClick={() => hasDoc && bus.emit("view:command", "zoomOut")}>
            −
          </button>
        </Tooltip>
        <input
          className="sb-zoom"
          type="range"
          min={0}
          max={SLIDER_MAX}
          value={scaleToSlider(scale)}
          disabled={!hasDoc}
          title="Zoom"
          onChange={(e) => bus.emit("view:setZoom", sliderToScale(Number(e.target.value)))}
        />
        <Tooltip content="Zoom in" placement="top">
          <button className="sb-btn" aria-disabled={!hasDoc} aria-label={t("status.zoomIn")}
            onClick={() => hasDoc && bus.emit("view:command", "zoomIn")}>
            +
          </button>
        </Tooltip>
        {edit === "zoom" ? (
          <input
            className="sb-numinput"
            type="number"
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            aria-label="Zoom percent"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitZoom();
              else if (e.key === "Escape") setEdit(null);
            }}
            onBlur={() => setEdit(null)}
          />
        ) : (
          <Tooltip content="Zoom — click to type a %" placement="top">
            <button
              className="sb-item sb-zoompct sb-editable"
              disabled={!hasDoc}
              aria-label="Zoom percent (click to edit)"
              onClick={() => beginEdit("zoom", String(Math.round(scale * 100)))}
            >
              {Math.round(scale * 100)}%
            </button>
          </Tooltip>
        )}
        <Tooltip content={t("status.zoomPresets")} placement="top">
          <button
            className="sb-btn sb-caret"
            disabled={!hasDoc}
            aria-label="Zoom presets"
            aria-haspopup="menu"
            aria-expanded={!!zoomMenu}
            data-testid="sb-zoom-presets"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setZoomMenu({ x: r.left, y: r.top });
            }}
          >
            ▾
          </button>
        </Tooltip>
        {zoomMenu && (
          <ContextMenu
            x={zoomMenu.x}
            y={zoomMenu.y}
            items={[
              ...[25, 50, 75, 100, 125, 150, 200, 400].map((pct) => ({
                label: (
                  <>
                    <span className="sb-snap-check">{Math.round(scale * 100) === pct ? "✓" : ""}</span>
                    {pct}%
                  </>
                ),
                onClick: () => bus.emit("view:setZoom", pct / 100),
              })),
              {
                label: "Fit Page",
                separatorBefore: true,
                onClick: () => bus.emit("view:command", "fit"),
              },
              {
                label: "Fit Width",
                onClick: () => bus.emit("view:command", "fitWidth"),
              },
            ]}
            onClose={() => setZoomMenu(null)}
          />
        )}
      </div>
      )}

      {/* Compact CAD popover shown on narrow/tablet viewports (<= 1160px) */}
      <div className="sb-group sb-cad-compact-wrap">
        <Tooltip content="Snap & CAD drafting aids (ORTHO, POLAR, OTRACK)" placement="top">
          <button
            type="button"
            className={`sb-btn${snapOn || orthoOn || polarOn || otrackOn ? " active" : ""}`}
            data-testid="sb-cad-compact"
            aria-label="CAD drafting aids"
            aria-haspopup="menu"
            aria-expanded={!!cadMenu}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setCadMenu({ x: r.left, y: r.top });
            }}
          >
            {(() => {
              const cadActiveCount = (snapOn ? 1 : 0) + (orthoOn ? 1 : 0) + (polarOn ? 1 : 0) + (otrackOn ? 1 : 0);
              return `${t("status.cadAids")}${cadActiveCount > 0 ? ` (${cadActiveCount})` : ""} ▾`;
            })()}
          </button>
        </Tooltip>
        {cadMenu && (
          <ContextMenu
            x={cadMenu.x}
            y={cadMenu.y}
            items={[
              snapItem("grid", "Snap to grid"),
              snapItem("markup", "Snap to markups"),
              snapItem("content", "Snap to PDF content"),
              {
                label: (
                  <>
                    <span className="sb-snap-check">{orthoOn ? "✓" : ""}</span>
                    ORTHO (F8)
                  </>
                ),
                separatorBefore: true,
                onClick: () =>
                  useSettingsStore.getState().update((s) => ({
                    ...s,
                    sketchToScale: { ...s.sketchToScale, ortho: !s.sketchToScale.ortho },
                  })),
              },
              {
                label: (
                  <>
                    <span className="sb-snap-check">{polarOn ? "✓" : ""}</span>
                    POLAR {polarInc}° (F10)
                  </>
                ),
                onClick: () =>
                  useSettingsStore.getState().update((s) => ({
                    ...s,
                    sketchToScale: { ...s.sketchToScale, polarTracking: !s.sketchToScale.polarTracking },
                  })),
              },
              {
                label: (
                  <>
                    <span className="sb-snap-check">{otrackOn ? "✓" : ""}</span>
                    OTRACK (F11)
                  </>
                ),
                onClick: () =>
                  useSettingsStore.getState().update((s) => ({
                    ...s,
                    sketchToScale: { ...s.sketchToScale, objectTracking: !s.sketchToScale.objectTracking },
                  })),
              },
            ]}
            onClose={() => setCadMenu(null)}
          />
        )}
      </div>

      {/* Snap: one button for all of it, and a small menu for which kinds (owner, 2026-10-03). */}
      {sb.snap && (
      <div className="sb-group sb-cad-inline" data-sbcollapse="3.5">
        <Tooltip content={snapSummary(snapKinds)} placement="top">
          <button
            className={`sb-btn sb-icon${snapOn ? " active" : ""}`}
            aria-label="Snapping"
            aria-pressed={snapOn}
            onClick={() => writeSnap(toggleSnap)}
          >
            <ViewIcon id="snap" />
          </button>
        </Tooltip>
        <Tooltip content="Choose what to snap to" placement="top">
          <button
            className="sb-btn sb-caret"
            aria-label="Snap to…"
            aria-haspopup="menu"
            aria-expanded={!!snapMenu}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              // The menu flips above its anchor when it would run off the window's bottom,
              // which down here is always.
              setSnapMenu({ x: r.left, y: r.top });
            }}
          >
            ▾
          </button>
        </Tooltip>
        {snapMenu && (
          <ContextMenu
            x={snapMenu.x}
            y={snapMenu.y}
            items={[snapItem("grid", "Snap to grid"), snapItem("markup", "Snap to markups"), snapItem("content", "Snap to PDF content")]}
            onClose={() => setSnapMenu(null)}
          />
        )}
      </div>
      )}

      <div className="sb-group sb-cad-inline" data-sbcollapse="3.5">
        <Tooltip content="Ortho lock (F8) — constrain to 90° angles (Shift inverts)" placement="top">
          <button
            type="button"
            className={`sb-btn${orthoOn ? " active" : ""}`}
            data-testid="sb-ortho-toggle"
            aria-label="Ortho mode"
            aria-pressed={orthoOn}
            onClick={() =>
              useSettingsStore.getState().update((s) => ({
                ...s,
                sketchToScale: { ...s.sketchToScale, ortho: !s.sketchToScale.ortho },
              }))
            }
          >
            ORTHO
          </button>
        </Tooltip>
        <Tooltip content={`Polar tracking (F10) — guide rays every ${polarInc}°`} placement="top">
          <button
            type="button"
            className={`sb-btn${polarOn ? " active" : ""}`}
            data-testid="sb-polar-toggle"
            aria-label="Polar tracking"
            aria-pressed={polarOn}
            onClick={() =>
              useSettingsStore.getState().update((s) => ({
                ...s,
                sketchToScale: { ...s.sketchToScale, polarTracking: !s.sketchToScale.polarTracking },
              }))
            }
          >
            POLAR {polarInc}°
          </button>
        </Tooltip>
        <Tooltip content="Polar angle increment" placement="top">
          <button
            type="button"
            className="sb-btn sb-caret"
            aria-label="Polar increment…"
            aria-haspopup="menu"
            aria-expanded={!!polarMenu}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setPolarMenu({ x: r.left, y: r.top });
            }}
          >
            ▾
          </button>
        </Tooltip>
        <Tooltip content="Ortho Track (F11) — align to horizontal & vertical edges of adjacent objects" placement="top">
          <button
            type="button"
            className={`sb-btn${otrackOn ? " active" : ""}`}
            data-testid="sb-otrack-toggle"
            aria-label="Ortho Track"
            aria-pressed={otrackOn}
            onClick={() =>
              useSettingsStore.getState().update((s) => ({
                ...s,
                sketchToScale: { ...s.sketchToScale, objectTracking: !s.sketchToScale.objectTracking },
              }))
            }
          >
            OTRACK
          </button>
        </Tooltip>
        {polarMenu && (
          <ContextMenu
            x={polarMenu.x}
            y={polarMenu.y}
            items={([15, 30, 45, 90] as const).map((deg) => ({
              label: (
                <>
                  <span className="sb-snap-check">{polarInc === deg ? "✓" : ""}</span>
                  {deg}°
                </>
              ),
              onClick: () =>
                useSettingsStore.getState().update((s) => ({
                  ...s,
                  sketchToScale: { ...s.sketchToScale, polarTracking: true, polarIncrementDeg: deg },
                })),
            }))}
            onClose={() => setPolarMenu(null)}
          />
        )}
      </div>

      {ocrJob && (
        <span className="sb-item" data-testid="sb-ocr-queue-pill" style={{ gap: 4 }}>
          <span>OCR {ocrJob.done}/{ocrJob.total}{ocrJob.status === "paused" ? " (paused)" : ""}</span>
          <button
            type="button"
            className="sb-toggle"
            aria-label={ocrJob.status === "paused" ? "Resume OCR" : "Pause OCR"}
            onClick={() =>
              ocrJob.status === "paused"
                ? useOcrQueueStore.getState().resume()
                : useOcrQueueStore.getState().pause()
            }
          >
            {ocrJob.status === "paused" ? "▶" : "⏸"}
          </button>
          <button
            type="button"
            className="sb-toggle"
            aria-label="Stop OCR keeping completed pages"
            onClick={() => useOcrQueueStore.getState().cancelKeepingCompleted()}
          >
            ■
          </button>
        </span>
      )}
      {/* location (cursor) */}
      {sb.cursorLocation && (
        <span className="sb-item sb-cursor" data-sbcollapse="1.5">
          {(() => {
            if (!cursor) return "x —, y —";
            /*
             * §43.1.3 — over a page or Viewport with an origin, the readout is the
             * coordinate a user would TYPE to land here: from the origin, along its
             * axes, in the drawing's units. Elsewhere it stays in PDF points and says
             * `pt`, so the two can never be read as each other.
             * ⚠ `units.system === "pixel"` keeps points: that setting asks for them.
             */
            const o = resolveOrigin(docCal, page, cursor);
            const c = o ? resolveCalibration(docCal, page, cursor) : undefined;
            if (o && c && units.system !== "pixel") {
              const r = toOriginCoords(cursor, o.origin, c);
              const where = o.scope === "region" ? "viewport origin" : "origin";
              return `X ${formatLength(r.x, c, units)}, Y ${formatLength(r.y, c, units)} from ${where}`;
            }
            return `x ${cursor.x.toFixed(1)}, y ${cursor.y.toFixed(1)} pt`;
          })()}
        </span>
      )}
      </div>
    </footer>
  );
}

/**
 * The update indicator — `updates.md` §5: quiet when an update is waiting, louder
 * after seven days of "Later", never modal. Silent while checking or on a failed
 * check (the vendored `indicatorLabel` returns null): a notification every four
 * hours saying nothing happened would be noise. Clicking opens the panel.
 */
function UpdateIndicator() {
  const state = useUpdaterStore();
  const label = indicatorLabel(state, DEFAULT_UPDATER_TEXT);
  if (label === null) return null;
  const loud = prominence(Date.now(), state) === "prominent";
  return (
    <button
      type="button"
      className={`sb-toggle sb-update${loud ? " active" : ""}`}
      title={`${label} — click for details`}
      data-update-indicator
      onClick={() => bus.emit("updater:open", undefined)}
    >
      {label}
    </button>
  );
}

function OfflineSyncIndicator() {
  const t = useT();
  const isOffline = usePwaStore((s) => s.isOffline);
  const planroomRooms = usePlanroomStore((s) => s.rooms);
  const huddleRooms = useHuddleStore((s) => s.rooms);
  const prValues = Object.values(planroomRooms);
  const huValues = Object.values(huddleRooms);
  const queuedTotal =
    prValues.reduce((n, r) => n + (r.queuedCount ?? 0), 0) +
    huValues.reduce((n, r) => n + (r.queuedCount ?? 0), 0);
  const conflictTotal =
    prValues.reduce((n, r) => n + (r.merge?.lost.length ?? 0), 0) +
    huValues.reduce((n, r) => n + (r.merge?.lost.length ?? 0), 0);
  const refusedCount = prValues.filter((r) => Boolean(r.refused)).length;
  if (!isOffline && queuedTotal <= 0 && conflictTotal <= 0 && refusedCount <= 0) return null;
  const hasWarn = conflictTotal > 0 || refusedCount > 0;
  const parts: string[] = [];
  if (conflictTotal > 0) parts.push(`${conflictTotal} conflict${conflictTotal === 1 ? "" : "s"}`);
  if (refusedCount > 0) parts.push(`${refusedCount} refused`);
  if (queuedTotal > 0) parts.push(t("status.offlineSync", { count: queuedTotal }));
  const label = parts.length > 0 ? parts.join(" · ") : t("status.offline");
  const titleParts: string[] = [];
  if (isOffline) titleParts.push("Network connection is offline");
  if (queuedTotal > 0) titleParts.push(`${queuedTotal} queued collaboration edit${queuedTotal === 1 ? "" : "s"}`);
  if (conflictTotal > 0) titleParts.push(`${conflictTotal} lost/conflicting edit${conflictTotal === 1 ? "" : "s"}`);
  if (refusedCount > 0) titleParts.push(`${refusedCount} refused room update${refusedCount === 1 ? "" : "s"}`);
  const title = `${titleParts.join(" · ")} — click to inspect queue`;
  return (
    <button
      type="button"
      className={hasWarn ? "sb-toggle sb-offline-warn" : "sb-toggle"}
      data-testid="status-offline-sync"
      data-queued={queuedTotal}
      data-conflicts={conflictTotal}
      data-refused={refusedCount}
      title={title}
      onClick={() => {
        bus.emit("offlineQueue:open", undefined);
        if (isOffline && queuedTotal === 0 && conflictTotal === 0 && refusedCount === 0) {
          retryPlanroomSync();
          retryHuddleSync();
        }
      }}
    >
      {label}
    </button>
  );
}
