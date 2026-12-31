import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isPanelEnabled } from "./panels/activityPanels";
import { syncNativeMenu, useNativeMenuBar } from "./nativeMenu";
import type { HelpDialogKind } from "../licensing/ui/HelpDialogs";
const HelpDialog = lazy(() =>
  import("../licensing/ui/HelpDialogs").then((m) => ({ default: m.HelpDialog })),
);
import { KOFI_URL, SUPPORT_EMAIL, githubIssueUrl, issueMailBody, issueMailSubject, reportItems } from "../licensing/core/host";
import { DEFAULT_REPORT_TEXT } from "../licensing/core/text";
import { redlineHost } from "../licensing/redlineHost";
import { useUpdaterStore } from "../state/updaterStore";
import { explicitResult } from "../updater/core/policy";
import { sourceOf } from "../updater/core/host";
import { DEFAULT_UPDATER_TEXT } from "../updater/defaultText";
import { history } from "../engine/commands/history";
import {
  undoActive, redoActive, canUndoActive, canRedoActive, undoLabel, redoLabel,
} from "../engine/commands/undoRouting";
import { settingsHistory } from "../engine/settings/settingsHistory";
import { useUndoScopeStore } from "../state/undoScopeStore";
import { DeleteMarkupsCommand } from "../engine/commands/markupCommands";
import { copySelection, cutSelection, paste, pasteInPlace } from "../engine/clipboard";
import { useSceneStore } from "../state/sceneStore";
import { useDocumentsStore } from "../state/documentsStore";
import { useLayoutStore } from "../state/layoutStore";
import { useAppStore } from "../state/store";
import { launchExternal } from "./launchExternal";
import { bus } from "../ipc/bus";
import { translateMenuLabelRuntime as translateMenuLabel, type MessageKey, type SupportedLocale } from "../engine/i18n/runtime";
const ShortcutsCheatsheetDialog = lazy(() => import("./ShortcutsCheatsheetDialog").then((m) => ({ default: m.ShortcutsCheatsheetDialog })));
import { NotificationCenterBell } from "./NotificationCenterBell";
import { useLocale, useT } from "./useT";

const TOP_MENU_KEYS: Record<string, MessageKey> = {
  File: "menu.file",
  Edit: "menu.edit",
  Document: "menu.document",
  View: "menu.view",
  Tools: "menu.tools",
  Automate: "menu.automate",
  Window: "menu.window",
  Help: "menu.help",
};
import { hasTauri } from "../ipc/commands";
import { armFieldPlacement } from "../engine/forms/fieldPlacement";
import { dismissWebUpdate } from "../ipc/webUpdate";
import { usePwaStore } from "../state/pwaStore";
import { conductor } from "../engine/conductor/conductor";
import { pasteLabel, usePageClipboardStore } from "../engine/pages/pageClipboard";
import { usePageSelectionStore } from "../state/pageSelectionStore";
import { describeScope, selectedIndices } from "../engine/pages/pageSelection";
import { usePageModelStore } from "../state/pageModelStore";
import { useShell, type PanelId } from "./shell/ShellContext";
import {
  MULTIVIEW_COMMANDS,
  directionOf,
  // ⚠ Aliased: `toolList` already exports an `isEnabled`, and the two answer
  // completely different questions. Importing both unaliased silently gave the
  // TOOL predicate a MultiView command.
  isEnabled as multiViewEnabled,
  type MultiViewCommand,
} from "./shell/multiView";
import { SYNC_MODES, toggleSyncMode } from "../engine/viewport/viewSync";
import { useViewSyncStore } from "../state/viewSyncStore";

const loadAlignedCompare = () => import("./shell/alignedCompare");
import { TOOL_GROUPS, isEnabled, orderToolGroups, toolIdOf } from "./toolList";
import { displayShortcutForTool, toolChords } from "../engine/input/keymap";
import { selectionBoundsOnPage } from "../engine/scene/nudge";
import { revealOnPage } from "../engine/viewport/revealOnPage";
import { ToolIcon, ViewIcon, PanelIcon } from "./icons";
import { orderActivityPanels } from "./panels/activityPanels";
import { LAYOUT_PRESETS } from "./shell/layouts";
import { useSettingsStore } from "../state/settingsStore";
import { toggleSnapKind } from "../engine/settings/snapToggle";
import { useRecentFilesStore } from "../state/recentFilesStore";
import { useSessionStore } from "../state/sessionStore";
import { ProfileSelect } from "./ProfileSelect";
import { ThemeSelect } from "./ThemeSelect";
import {
  SheetDisplaySelect,
  SHEET_DISPLAY_LABELS,
  SHEET_DISPLAY_MODES,
  setSheetDisplay,
  sheetDisplayMode,
} from "./SheetDisplaySelect";
import { THEME_PRESETS, type ThemePreset } from "../theme/themes";
import { useFlattenStore } from "../state/flattenStore";
import { useHeaderFooterStore } from "../state/headerFooterStore";
import { useWatermarkStore } from "../state/watermarkStore";
import { isEmptyWatermark } from "../engine/watermark/watermark";
import { isEmptyHeaderFooter } from "../engine/headers/headers";
import { unflattenable } from "../engine/flatten/flatten";
import { useEraseStore } from "../state/eraseStore";
import { useEditTextStore } from "../state/editTextStore";
import { useEditImageStore } from "../state/editImageStore";
import { useEditVectorStore } from "../state/editVectorStore";
import { useReadAloudStore } from "../state/readAloudStore";
import { canCaptureTool, saveMarkupAsTool, canCaptureStamp, saveMarkupAsStamp, activateHangerTool } from "../engine/toolbox/toolbox";
import { LOOKING_TOOLS, useReadOnlyStore } from "../state/readOnlyStore";
const CarryOfferBar = lazy(() =>
  import("./huddles/CarryOfferBar").then((m) => ({ default: m.CarryOfferBar })),
);

const MOD = navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";

/** Grid pitches offered in View ▸ Grid & Snap, in canonical points (72pt = 1in). */
const GRID_SPACINGS = [
  { label: "1/4 in", pt: 18 },
  { label: "1/2 in", pt: 36 },
  { label: "1 in", pt: 72 },
  { label: "5 mm", pt: 14.17 },
  { label: "10 mm", pt: 28.35 },
] as const;
const EMPTY_SEL: string[] = [];

interface MenuItem {
  label: string;
  shortcut?: string;
  /** Tool id whose toolbar icon renders left of the label (Tools menu). */
  icon?: string;
  /** An arbitrary icon node rendered left of the label (View menu glyphs). */
  iconNode?: ReactNode;
  action?: () => void;
  disabled?: boolean;
  /** Hover text. ⚠ Used to say WHY a disabled row is disabled — a greyed row
   *  with no explanation is indistinguishable from a broken one. */
  title?: string;
  checked?: boolean;
  separatorBefore?: boolean;
  /** Renders as a non-clickable section label (e.g. a tool-group heading). */
  header?: boolean;
  /** Nested items — renders as a submenu that flies out on hover. */
  children?: MenuItem[];
}

interface Menu {
  label: string;
  items: MenuItem[];
}

/**
 * One menu row: a section header, a leaf that dispatches, or a parent that flies
 * out its children. RECURSIVE — a child may itself have children, so menus nest
 * arbitrarily deep (View ▸ Theme ▸ Sheet Display). Each parent owns its own open
 * state and opens on hover, so moving across siblings swaps the flyout; the
 * flyout is a DOM child of the wrapper, so moving into it never triggers
 * mouseleave.
 */
function MenuRow({
  item,
  run,
  locale,
}: {
  item: MenuItem;
  run: (i: MenuItem) => void;
  locale: SupportedLocale;
}) {
  const [openSub, setOpenSub] = useState(false);
  const rowRef = useRef<HTMLButtonElement | null>(null);
  const subRef = useRef<HTMLDivElement | null>(null);
  const [subPos, setSubPos] = useState<{ left: number; top: number } | null>(null);

  /**
   * ⚠⚠ **A SUBMENU MUST ESCAPE ITS DROPDOWN, AND THAT IS WHY IT IS `fixed`.**
   *
   * `.menu-dropdown` scrolls (a menu taller than the window was otherwise
   * unreachable), and any `overflow` other than `visible` establishes a CLIPPING
   * context — CSS also forces the other axis out of `visible`, so an
   * `overflow-y: auto` parent clips horizontally too. A submenu positioned at
   * `left: 100%` sits outside that box by definition, so it was clipped to
   * nothing: **every submenu stopped appearing.** Regression found 2026-09-08,
   * the same day the scroll landed, and the two cannot both be solved in CSS.
   *
   * ▶ `position: fixed` takes the submenu out of the scroll container entirely,
   * so both properties hold at once. The coordinates come from the parent ROW.
   *
   * ⚠ It stays a DOM DESCENDANT of `.menu-subwrap`, which is what keeps the
   * hover intact: `mouseleave` does not fire when the pointer moves into a
   * descendant, however far from it that descendant is painted.
   */
  useLayoutEffect(() => {
    if (!openSub) {
      setSubPos(null);
      return;
    }
    const btn = rowRef.current;
    const sub = subRef.current;
    if (!btn || !sub) return;
    const r = btn.getBoundingClientRect();
    const w = sub.offsetWidth;
    const h = sub.offsetHeight;
    const rtl = document.documentElement.dir === "rtl";
    // Open to the right in LTR (to the left in RTL); flip when that side lacks room.
    const left = rtl
      ? (r.left - w >= 4 ? r.left - w : Math.min(window.innerWidth - w - 4, r.right))
      : (r.right + w + 4 <= window.innerWidth ? r.right : Math.max(4, r.left - w));
    // -5 keeps the first child level with its parent, as the old `top: -5px` did.
    const top = Math.max(4, Math.min(r.top - 5, window.innerHeight - h - 4));
    setSubPos({ left, top });
  }, [openSub]);

  const displayLabel = translateMenuLabel(locale, item.label);
  if (item.header) return <div className="menu-header">{displayLabel}</div>;

  const glyph = item.icon ? (
    <span className="menu-icon" aria-hidden="true"><ToolIcon tool={item.icon} /></span>
  ) : item.iconNode ? (
    <span className="menu-icon" aria-hidden="true">{item.iconNode}</span>
  ) : null;

  if (!item.children) {
    return (
      <button
        role="menuitem"
        className={`menu-item${item.disabled ? " disabled" : ""}`}
        aria-disabled={item.disabled || undefined}
        title={item.title}
        onClick={() => run(item)}
      >
        <span className="menu-check">{item.checked ? "✓" : ""}</span>
        {glyph}
        <span className="menu-label">{displayLabel}</span>
        {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
      </button>
    );
  }

  return (
    <div
      className="menu-subwrap"
      onMouseEnter={() => setOpenSub(true)}
      onMouseLeave={() => setOpenSub(false)}
    >
      <button
        ref={rowRef}
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={openSub}
        className={`menu-item menu-parent${openSub ? " open" : ""}`}
        onClick={() => setOpenSub((s) => !s)}
      >
        <span className="menu-check">{item.checked ? "✓" : ""}</span>
        {glyph}
        <span className="menu-label">{displayLabel}</span>
        <span className="menu-arrow">▸</span>
      </button>
      {openSub && (
        <div
          role="menu"
          className="menu-submenu"
          ref={subRef}
          /* ⚠ Hidden until measured, so it never paints at the wrong place for a
             frame — the same guard `common/Select.tsx` uses for its popup. */
          style={{
            left: subPos?.left ?? -9999,
            top: subPos?.top ?? -9999,
            visibility: subPos ? "visible" : "hidden",
          }}
        >
          {item.children.map((c, ci) => (
            <Fragment key={`${ci}:${c.label}`}>
              {c.separatorBefore && ci > 0 && <div className="menu-sep" />}
              <MenuRow item={c} run={run} locale={locale} />
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Top menu bar (File · Edit · View · Tools · Window). Chrome only — every item
 * dispatches through the command bus / shell actions / event bus. Foundation for
 * role-based workspaces (spec §23).
 */
/**
 * The Help menu's outward launches, with the app's own notice as the report.
 *
 * ⚠ The behaviour lives in `launchExternal` so it can be tested without
 * rendering a menu; this only supplies where the message goes. See that file
 * for what was wrong and why the fix is not in the vendored helpers.
 */
const launchOne = (what: string, run: () => Promise<void>): void =>
  launchExternal(what, run, (m) => useAppStore.getState().setNotice(m));

export function MenuBar() {
  /**
   * ⚠ Editor had NO Help menu until 2026-08-18. The licence gate is why one
   * exists: an agreement somebody accepted and cannot re-read is worse than no
   * agreement, and Acknowledgements is a LICENCE OBLIGATION — MIT, BSD and
   * Apache-2.0 all require their notices to travel with a binary.
   *
   * ⚠ The dialog is owned HERE rather than in App, because `MenuBar` takes no
   * props and already owns its own open/closed state. Lifting it would mean
   * threading a callback through a component that needs nothing else.
   */
  const [helpDialog, setHelpDialog] = useState<HelpDialogKind | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const pwaCanInstall = usePwaStore((s) => s.canInstall);
  const pwaInstalled = usePwaStore((s) => s.installed);
  const locale = useLocale();
  const t = useT();
  const shell = useShell();
  const [open, setOpen] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => bus.on("ui:openShortcuts", () => setShortcutsOpen(true)), []);

  // Re-render on history / scene changes so enabled + checked states stay live.
  const [, bump] = useState(0);
  useEffect(() => history.subscribe(() => bump((n) => n + 1)), []);
  useEffect(() => useSceneStore.subscribe(() => bump((n) => n + 1)), []);
  // ⚠ The SETTINGS history too, and the scope that chooses between them — the
  // Undo item reads both its label and its enabled bound from whichever stack
  // is active, and a bound that does not re-read is defect 33's shape.
  useEffect(() => settingsHistory.subscribe(() => bump((n) => n + 1)), []);
  const undoScope = useUndoScopeStore((s) => s.scope);

  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  /* §63.6 — the active document's read-only state (a frozen or locked Huddle document). */
  const readOnly = useReadOnlyStore((s) => (activeDocId ? (s.docs[activeDocId] ?? null) : null));
  const selection = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId]?.selection : undefined) ?? EMPTY_SEL);
  const activeTool = useSceneStore((s) => s.activeTool);
  const markupsCollapsed = useLayoutStore((s) => s.markupsCollapsed);
  const toggleMarkups = useLayoutStore((s) => s.toggleMarkups);
  const pageViewMode = useSettingsStore((s) => s.settings.behavior.pageViewMode);
  const sideBySide = useSettingsStore((s) => s.settings.behavior.pageSideBySide);
  const viewSync = useSettingsStore((s) => s.settings.behavior.viewSync);
  const syncAlignByLabel = useViewSyncStore((s) => s.alignByLabel);
  const showCoverPage = useSettingsStore((s) => s.settings.behavior.pageShowCoverPage);
  const activityPanelOrder = useSettingsStore((s) => s.settings.layout.activityPanelOrder);
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts);
  const extraShortcuts = useSettingsStore((s) => s.settings.extraShortcuts);
  const baseToolChords = toolChords();
  /**
   * Toolbar composition — the same three values `SettingsPanel`'s Toolbar
   * section edits and `panels/ToolsPanel.tsx` renders from. **One state, three
   * surfaces**, which is why nothing about visibility is decided here.
   *
   * ⚠ `toolGroups` is a RECORD, and a selector returning a fresh object each
   * render would loop `useSyncExternalStore` — the failure the `sessionCount`
   * note above records. It is safe because zustand hands back the same object
   * identity until `update` replaces it; the two ORDER arrays beside it are read
   * the same way and for the same reason.
   */
  const toolGroupVisibility = useSettingsStore((s) => s.settings.layout.toolGroups);
  const toolGroupOrder = useSettingsStore((s) => s.settings.layout.toolGroupOrder);
  const toolbarColumns = useSettingsStore((s) => s.settings.layout.toolbarColumns);
  const setToolGroupVisible = (id: string, visible: boolean) =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      layout: { ...s.layout, toolGroups: { ...s.layout.toolGroups, [id]: visible } },
    }));
  const setToolbarColumns = (columns: "auto" | 1 | 2 | 3) =>
    useSettingsStore.getState().update((s) => ({ ...s, layout: { ...s.layout, toolbarColumns: columns } }));
  const recent = useRecentFilesStore((s) => s.recent);
  // Reactive so the entry enables itself the moment the session is hydrated.
  // ⚠ A primitive, not the array — a selector returning a fresh array each
  // render loops useSyncExternalStore and takes the app down on mount.
  const sessionCount = useSessionStore((s) => s.session.previous.length);
  /**
   * §485-489. The four view options are the cross product of scroll mode and
   * pages-per-row, so each item sets BOTH — a menu that set only one would let
   * a user reach a state no item is checked for.
   */
  const setView = (mode: "single" | "continuous", sideBySide: boolean) =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, pageViewMode: mode, pageSideBySide: sideBySide },
    }));
  const toggleCoverPage = () =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, pageShowCoverPage: !s.behavior.pageShowCoverPage },
    }));
  // Sheet display (Normal · Dim 25/50/75% · Invert) — mirrors the menu-bar
  // dropdown; both go through setSheetDisplay, so dim and invert can never both
  // be on.
  const sheetDisplay = useSettingsStore((s) => sheetDisplayMode(s.settings.behavior));
  const outputPreview = useSettingsStore((s) => s.settings.behavior.outputPreview ?? "none");
  const setOutputPreview = (mode: "none" | "grayscale" | "cmyk-soft" | "high-contrast") =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, outputPreview: mode },
    }));
  // View-only viewport aids: rulers + crosshair.
  const showRulers = useSettingsStore((s) => s.settings.behavior.showRulers);
  const showCrosshair = useSettingsStore((s) => s.settings.behavior.showCrosshair);
  const fieldMode = useSettingsStore((s) => s.settings.behavior.fieldMode);
  const toggleRulers = () =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, showRulers: !s.behavior.showRulers } }));
  const toggleCrosshair = () =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, showCrosshair: !s.behavior.showCrosshair } }));
  const toggleFieldMode = () =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, fieldMode: !s.behavior.fieldMode } }));
  // §141 — the live takeoff summary over the sheet.
  const toolboxPropertiesMode = useSettingsStore((s) => s.settings.behavior.toolboxPropertiesMode);
  const toggleToolboxPropertiesMode = () =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, toolboxPropertiesMode: !s.behavior.toolboxPropertiesMode },
    }));
  const showLegend = useSettingsStore((s) => s.settings.behavior.showLegend);
  const toggleLegend = () =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, showLegend: !s.behavior.showLegend } }));
  const showSpaces = useSettingsStore((s) => s.settings.behavior.showSpaces);
  const toggleSpaces = () =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, showSpaces: !s.behavior.showSpaces } }));
  // Rotate View — VIEW-only, never written to the page model, so a saved or
  // printed PDF keeps its true orientation (that's Document ▸ Rotate).
  const viewRotation = useSettingsStore((s) => s.settings.behavior.viewRotation);
  const rotateView = (delta: number) =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, viewRotation: (((s.behavior.viewRotation + delta) % 360) + 360) % 360 as 0 | 90 | 180 | 270 },
    }));
  const resetViewRotation = () =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, viewRotation: 0 } }));
  const noLineWeights = useSettingsStore((s) => s.settings.behavior.disableLineWeights);
  // Grid + snapping. Each flag is independent: a visible grid you don't snap to
  // is a legitimate visual guide, and markup snapping works with no grid at all.
  const grid = useSettingsStore((s) => s.settings.behavior);
  // ⚠ The three snap kinds go through `toggleSnapKind`, the same door as the status bar's
  // Snap button, so unticking the LAST one here is remembered for that button to restore.
  const SNAP_KIND = { snapToGrid: "grid", snapToMarkup: "markup", snapToContent: "content" } as const;
  const toggleGrid = (key: "showGrid" | "snapToGrid" | "snapToMarkup" | "snapToContent") =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: key === "showGrid" ? { ...s.behavior, showGrid: !s.behavior.showGrid } : { ...s.behavior, ...toggleSnapKind(s.behavior, SNAP_KIND[key]) },
    }));
  const setGridSpacing = (pt: number) =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, gridSpacing: pt } }));
  const toggleLineWeights = () =>
    useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, disableLineWeights: !s.behavior.disableLineWeights } }));
  const themePreset = useSettingsStore((s) => s.settings.theme.preset);
  const setThemePreset = (p: ThemePreset) =>
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: p, colors: THEME_PRESETS[p] } }));
  const error = useAppStore((s) => s.error);
  const notice = useAppStore((s) => s.notice);
  const errorAction = useAppStore((s) => s.errorAction);
  const noticeAction = useAppStore((s) => s.noticeAction);
  const jobProgress = useAppStore((s) => s.jobProgress);
  // Auto-dismiss a surfaced error after a few seconds so it never lingers (it is
  // also click-to-dismiss). Each new error restarts the timer.
  // ⚠ Except one that needs a RELOAD: the page is broken until then, and a
  // sentence that vanishes after six seconds leaves nothing to act on.
  useEffect(() => {
    if (!error || errorAction === "reload") return;
    const t = setTimeout(() => useAppStore.getState().setError(null), 6000);
    return () => clearTimeout(t);
  }, [error, errorAction]);
  /**
   * ⚠ A notice lingers LONGER than an error, which looks backwards and is not.
   * An error is usually about the thing the user is watching happen; a notice
   * here says something about a file that has already been written and closed,
   * and they may well be reading it rather than the menu bar. Twelve seconds,
   * still click-to-dismiss.
   */
  useEffect(() => {
    // ⚠ A notice that offers Reload (a newer web version) waits for the user.
    if (!notice || noticeAction === "reload") return;
    const t = setTimeout(() => useAppStore.getState().setNotice(null), 12000);
    return () => clearTimeout(t);
  }, [notice, noticeAction]);
  const hasSel = selection.length > 0;
  const hasDoc = activeDocId != null;

  /**
   * §497-507 — the state the menu's enablement is computed from, and the one
   * dispatcher every item goes through.
   *
   * ⚠ `paneCount()` counts VIEW panes only; it used to count every dockable
   * panel, which would have lit these up whenever the Pages panel was open.
   */
  const multiViewState = { panes: shell.paneCount(), hasDocument: hasDoc };
  const runMultiView = (command: MultiViewCommand) => {
    switch (command) {
      case "splitVertical":
        return shell.splitView(directionOf("splitVertical"));
      case "splitHorizontal":
        return shell.splitView(directionOf("splitHorizontal"));
      case "toggleSplit":
        return shell.toggleSplit();
      case "switch":
        return shell.switchView();
      case "balance":
        return shell.balanceSplits();
      case "unsplit":
        return shell.unsplit();
    }
  };

  // §297 — how many markups the last recoverable flatten could put back, or null.
  const unflattenCount = unflattenable(useFlattenStore((st) => st.ofDoc(activeDocId)));
  /* ⚠ Read as STATE, not asked for on open: the item's label names what it will
     put back, so it has to re-render when an erase happens. */
  const eraseRecovery = useEraseStore((st) => st.ofDoc(activeDocId));
  const editTextRecovery = useEditTextStore((st) => st.ofDoc(activeDocId));
  const editImageRecovery = useEditImageStore((st) => st.recoveryOf(activeDocId));
  const editVectorRecovery = useEditVectorStore((st) => st.recoveryOf(activeDocId));
  const readingOrderVisible = useReadAloudStore((st) => st.readingOrderVisible);
  const readAloudStatus = useReadAloudStore((st) => st.status);
  // §269-271 — Add is for a document with none, Edit for one that has one.
  const hasHeaderFooter = !isEmptyHeaderFooter(useHeaderFooterStore((st) => st.ofDoc(activeDocId)));
  const hasWatermark = !isEmptyWatermark(useWatermarkStore((st) => st.ofDoc(activeDocId)));

  // Active document page state + page-management helpers for the Document menu.
  // These route through the conductor (the one undoable seam), like the Pages
  // panel — a positive rotation is clockwise, negative counter-clockwise.
  const activeDoc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const pageCount = activeDoc?.pageCount ?? 0;
  // ⚠ Subscribed so Paste Pages un-greys the moment something is copied — the
  // menu is built on render, not on open.
  const pageClip = usePageClipboardStore((s) => s.clip);

  /**
   * ⚠⚠ **The SAME page selection the Pages panel shows.** These commands and the
   * panel's have to scope to the same sheets — this pair has disagreed before,
   * over Replace/Flatten/Summary, which is `docs/TODO.md`'s A1-A3 class. It is
   * why the selection is a store and not `PagesPanel` state.
   */
  const activeDocIdForPages = useDocumentsStore((s) => s.activeDocId);
  const pageSel = usePageSelectionStore((s) => (activeDocIdForPages ? s.byDoc[activeDocIdForPages] : undefined));
  // ⚠ `modelOf`, not `byDoc[id] ?? []` — see PagesPanel and
  // `pageModelStore.selector.test.ts`: a fallback literal in a selector unmounts
  // the app, and it type-checks, builds and passes every other gate.
  const pageModel = usePageModelStore((s) => s.modelOf(activeDocIdForPages));
  const pageScope = pageSel ? selectedIndices(pageSel, pageModel) : [];
  const scopeArg = pageScope.length ? { pages: pageScope } : {};
  const scopeWord = describeScope(pageScope.length);
  const scopeCount = pageScope.length || 1;
  const currentPage = activeDoc?.currentPage ?? 0;
  const rotatePages = (pages: number[], deg: number) =>
    void conductor.dispatch("page.rotate", { pages, deltaDeg: deg });
  const rotateDocument = (deg: number) => void conductor.dispatch("page.rotate", { all: true, deltaDeg: deg });
  const insertBlankPage = () => void conductor.dispatch("page.insertBlank", { at: currentPage + 1 });
  const insertExternalPages = () => {
    if (activeDocId) bus.emit("pages:insertExternalRequest", { docId: activeDocId, at: currentPage + 1 });
  };
  const deleteCurrentPage = () => {
    if (pageCount > 1) void conductor.dispatch("page.delete", { pages: [currentPage] });
  };

  // Markup alignment / distribution / select-all (route through the conductor).
  const selCount = selection.length;
  const align = (mode: string) => void conductor.dispatch("markup.align", { mode });
  const distribute = (axis: "horizontal" | "vertical") =>
    void conductor.dispatch("markup.distribute", { axis });
  const flip = (axis: "horizontal" | "vertical") => void conductor.dispatch("markup.flip", { axis });
  const mirror = (axis: "horizontal" | "vertical") => void conductor.dispatch("markup.mirror", { axis });
  const selectAllMarkups = () => void conductor.dispatch("selection.all", {});
  const hideSelection = () => void conductor.dispatch("markup.hide", {});
  /**
   * ⚠ Rule 6 of the context-menu convention: a verb worth a right-click is worth
   * a menu-bar entry, dispatching the SAME action. Lock reached the canvas menu
   * in this session and had no menu-bar entry; Properties had neither.
   * ⚠ `unlock` is decided from the selection rather than kept in a toggle: the
   * label has to read the truth about what is selected, and a toggle would go
   * stale the moment the selection changed under it.
   */
  const lockSelection = (unlock: boolean) => void conductor.dispatch("markup.lock", { unlock });
  const openProperties = () => bus.emit("panel:open", { id: "properties" });
  /**
   * §179 Apply Redactions from the Menu Bar — the owner's call, 2026-08-31.
   *
   * ⚠⚠ **It REVEALS the panel and asks; it does not apply.** The panel owns the
   * confirmation and the queue, so a user is never one menu click from rewriting
   * a document irreversibly, and there is exactly one implementation of the most
   * destructive action in the app. ⚠ The panel ignores the request when nothing
   * is marked.
   */
  const applyRedactions = () => {
    bus.emit("panel:open", { id: "redaction" });
    bus.emit("redaction:apply", undefined);
  };
  const copySelectedImage = () => void conductor.dispatch("markup.copyImage", {});
  const offsetDuplicate = () => void conductor.dispatch("markup.duplicate", {});
  const groupSelection = () => void conductor.dispatch("markup.group", {});
  const ungroupSelection = () => void conductor.dispatch("markup.ungroup", {});
  // Whether the selection contains a grouped markup (enables Ungroup).
  const selHasGroup = (() => {
    const sc = activeDocId ? useSceneStore.getState().scenes[activeDocId] : undefined;
    return !!sc && sc.markups.some((m) => selection.includes(m.id) && m.groupId);
  })();
  /**
   * Is EVERY selected markup already locked? — which flips the Edit-menu item to
   * "Unlock".
   *
   * ⚠ `every`, not `some`. With a mixed selection the useful verb is Lock: it
   * finishes the job, and the ones already locked are unchanged by it. "Unlock"
   * on a mixed selection would silently unlock the protected ones as a side
   * effect of a label that read as though it applied to the rest.
   */
  const allSelLocked = (() => {
    const sc = activeDocId ? useSceneStore.getState().scenes[activeDocId] : undefined;
    if (!sc || !selection.length) return false;
    const sel = sc.markups.filter((m) => selection.includes(m.id));
    return sel.length > 0 && sel.every((m) => m.locked);
  })();
  // Format Painter: with exactly one markup selected, arm the brush (copy its
  // format); when already armed, the menu item disarms it. Painting happens on the
  // next canvas click (Viewport). `formatArmed` drives the checkmark.
  const formatArmed = useSceneStore((s) => s.formatBrush != null);
  const formatPainter = () => {
    if (formatArmed) useSceneStore.getState().setFormatBrush(null);
    else void conductor.dispatch("markup.copyFormat", {});
  };

  // Toolbox (Window ▸ Toolbox): save the selected single markup's style as a
  // tool, and toggle the panel's Symbol/Detail view.
  const selectedMarkup =
    activeDocId && selection.length === 1
      ? useSceneStore.getState().scenes[activeDocId]?.markups.find((m) => m.id === selection[0])
      : undefined;
  const canSaveTool = canCaptureTool(selectedMarkup);
  const canSaveStamp = canCaptureStamp(selectedMarkup);
  const toolboxView = useSettingsStore((s) => s.settings.toolbox.view);
  const setToolboxView = (v: "symbol" | "detail") =>
    useSettingsStore.getState().update((s) => ({ ...s, toolbox: { ...s.toolbox, view: v } }));
  const stampView = useSettingsStore((s) => s.settings.stampCollection.view);
  const setStampView = (v: "symbol" | "detail") =>
    useSettingsStore.getState().update((s) => ({ ...s, stampCollection: { ...s.stampCollection, view: v } }));
  const desktop = hasTauri();

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // One item per activity-bar panel (shared list, in the user's rail order).
  // Live panels toggle their drawer + track open state; stubs render disabled
  // ("coming soon"). Not filtered by rail visibility — the menu stays the way to
  // reach a panel hidden from the rail. Glyph renders left of the label.
  const activityItems: MenuItem[] = orderActivityPanels(activityPanelOrder).map((p) => ({
    label: p.label,
    iconNode: <PanelIcon id={p.id} />,
    checked: isPanelEnabled(p) && shell.isPanelOpen(p.id as PanelId),
    disabled: !isPanelEnabled(p),
    // ⚠ The menu row said nothing at all about why a stub was greyed — worse
    // than the rail, which at least said "coming soon". Same reason, both places.
    ...(isPanelEnabled(p) ? {} : { title: p.reason }),
    action: isPanelEnabled(p) ? () => shell.togglePanel(p.id as PanelId) : undefined,
  }));

  /**
   * One item per TOOL GROUP, in the user's toolbar order — Window ▸ Toolbars,
   * followed by column width choices and a direct door to Interface ▸ Toolbar.
   *
   * ⚠ Absent id → VISIBLE. Only hidden groups are recorded (the schema says so),
   * so the check is `!== false` and never `=== true`.
   *
   * ⚠ Hiding every group is ALLOWED, exactly as it is in `SettingsPanel`. A rule
   * enforced on one of two surfaces onto the same state is worse than no rule —
   * the user reaches the forbidden state through the other door and the app
   * disagrees with itself.
   *
   * ⚠ Deliberately NOT disabled while the whole tool bar is hidden
   * (`Window ▸ Toolbar` below): configuring the bar before showing it is a real
   * thing to want, and greying these would only say "nothing happens right now",
   * which is not the same as "you cannot do this".
   */
  const toolbarItems: MenuItem[] = [
    ...orderToolGroups(toolGroupOrder).map((g): MenuItem => ({
      label: g.label,
      checked: toolGroupVisibility[g.id] !== false,
      action: () => setToolGroupVisible(g.id, toolGroupVisibility[g.id] === false),
    })),
    // The tool chest's width — the other half of what the stub promised.
    {
      label: "Auto (Fit)",
      separatorBefore: true,
      checked: toolbarColumns === "auto",
      action: () => setToolbarColumns("auto"),
    },
    {
      label: "1 Column",
      checked: toolbarColumns === 1,
      action: () => setToolbarColumns(1),
    },
    { label: "2 Columns", checked: toolbarColumns === 2, action: () => setToolbarColumns(2) },
    { label: "3 Columns", checked: toolbarColumns === 3, action: () => setToolbarColumns(3) },
    {
      label: "Toolbar Options…",
      separatorBefore: true,
      action: () => shell.openSettings({ group: "Interface", sub: "Toolbar" }),
    },
  ];

  // File ▸ Open Recent — the recent list (most-recent first) + Clear. Disabled
  // when empty; each entry reopens its path via the shell.
  const recentChildren: MenuItem[] = recent.length
    ? [
        ...recent.map((r): MenuItem => ({ label: r.name, action: () => shell.openRecent(r.path) })),
        { label: "Clear Recent", separatorBefore: true, action: () => useRecentFilesStore.getState().clear() },
      ]
    : [{ label: "No recent files", disabled: true }];

  const menus: Menu[] = [
    {
      label: "File",
      items: [
        { label: "New PDF…", shortcut: `${MOD}+N`, action: shell.newPdf },
        { label: "New from Template…", action: shell.newFromTemplate },
        { label: "Create PDF from Files…", action: shell.createFromFiles },
        { label: "Create PDF from Scanner/Camera…", action: shell.fromScannerCamera },
        { label: "Open…", shortcut: `${MOD}+O`, action: shell.openDocument, separatorBefore: true },
        { label: "Open Recent", children: recentChildren },
        {
          // §1662 — the previous launch's documents, each on the page it was
          // showing. Distinct from Open Recent: that is a rolling list of
          // individual files, this is "put me back where I was".
          label: sessionCount
            ? `Reopen ${sessionCount} File${sessionCount === 1 ? "" : "s"} from Last Session`
            : "Reopen Files from Last Session",
          action: shell.reopenLastSession,
          disabled: sessionCount === 0,
        },
        /* §438, §758 — the stapler for LOOSE files. ⚠ NOT the Set's Combine
           (§1188), which writes an open SET and lives on the Sets panel; this
           one takes arbitrary PDFs and needs no document open. */
        { label: "Combine PDFs…", shortcut: `${MOD}+Shift+M`, action: shell.combineDocuments },
        { label: "Save", shortcut: `${MOD}+S`, action: shell.saveDocument, disabled: !hasDoc, separatorBefore: true },
        { label: "Save As…", shortcut: `${MOD}+Shift+S`, action: shell.saveDocumentAs, disabled: !hasDoc },
        // §58.1 — a NEW archival file; the open document is untouched.
        { label: "Save a Copy as PDF/A…", action: shell.saveCopyPdfA, disabled: !hasDoc },
        {
          label: "Export",
          separatorBefore: true,
          disabled: !hasDoc,
          children: [
            { label: "PDF/A…", action: shell.saveCopyPdfA, disabled: !hasDoc },
            /**
             * ⚠⚠ This read "Image (PNG / JPEG / TIFF)…". **A browser canvas
             * cannot encode TIFF** — `toBlob` does PNG, JPEG and WebP — so the
             * label named a format the app could never write. `rasterEncode`
             * carries the measurement and `exportFormats.test.ts` fails if the
             * word comes back.
             */
            { label: "Image (PNG / JPEG)…", separatorBefore: true, action: () => shell.exportAs("png"), disabled: !hasDoc },
            { label: "Document (.docx)…", action: () => shell.exportAs("docx"), disabled: !hasDoc },
            { label: "Presentation (.pptx)…", action: () => shell.exportAs("pptx"), disabled: !hasDoc },
            { label: "Spreadsheet (.xlsx)…", action: () => shell.exportAs("xlsx"), disabled: !hasDoc },
            { label: "Extract Schedule / Table…", action: shell.extractSchedules, disabled: !hasDoc },
            { label: "Text / HTML…", action: () => shell.exportAs("txt"), disabled: !hasDoc },
          ],
        },
        { label: "Print…", shortcut: `${MOD}+P`, disabled: !hasDoc, action: shell.printDocument },
        { label: "Close Current Document", shortcut: `${MOD}+W`, disabled: !hasDoc, separatorBefore: true, action: () => void shell.closeActiveDoc() },
        { label: "Close All Documents", shortcut: `${MOD}+Shift+W`, disabled: !hasDoc, action: () => void shell.closeAllDocs() },
        {
          label: "Markup List",
          separatorBefore: true,
          disabled: !hasDoc,
          children: [
            { label: "Import (JSON / XFDF)…", action: shell.importMarkups },
            // XFDF first: it's the interop format, the others are report views.
            { label: "Export as XFDF…", separatorBefore: true, action: () => shell.exportMarkups("xfdf") },
            { label: "Export as Spreadsheet (.xlsx)…", action: () => shell.exportMarkups("xlsx") },
            { label: "Export as JSON…", action: () => shell.exportMarkups("json") },
            { label: "Export as CSV…", action: () => shell.exportMarkups("csv") },
            { label: "Export as Markdown…", action: () => shell.exportMarkups("markdown") },
            { label: "Export as XML…", action: () => shell.exportMarkups("xml") },
            // §402/§1911 — a published REPORT, not another data export. Kept in
            // this submenu because that is where a user looks for it, and
            // labelled so the difference is visible.
            { label: "Markups Summary (PDF)…", separatorBefore: true, action: shell.markupSummary },
            { label: "Quantity Link (.xlsx)…", separatorBefore: true, action: shell.openQuantityLink },
          ],
        },
        { label: "Settings…", shortcut: `${MOD}+,`, action: shell.openSettings, separatorBefore: true },
      ],
    },
    {
      label: "Edit",
      items: [
        // ⚠ Label, action and bound all read the ACTIVE scope. The label is not
        // decoration: an undo that leaves the drawing alone has to say why, or
        // it reads as broken. See `engine/commands/undoRouting.ts`.
        { label: undoLabel(undoScope), shortcut: `${MOD}+Z`, action: undoActive, disabled: !canUndoActive() },
        { label: redoLabel(undoScope), shortcut: `${MOD}+Shift+Z`, action: redoActive, disabled: !canRedoActive() },
        { label: "Cut", shortcut: `${MOD}+X`, action: cutSelection, disabled: !hasSel, separatorBefore: true },
        { label: "Copy", shortcut: `${MOD}+C`, action: copySelection, disabled: !hasSel },
        { label: "Paste", shortcut: `${MOD}+V`, action: paste },
        {
          label: "Delete",
          shortcut: "Del",
          disabled: !hasSel,
          action: () => {
            const id = useDocumentsStore.getState().activeDocId;
            if (!id) return;
            const ids = useSceneStore.getState().scenes[id]?.selection ?? [];
            if (ids.length) history.execute(new DeleteMarkupsCommand(id, ids));
          },
        },
        { label: "Select All", shortcut: `${MOD}+A`, action: selectAllMarkups, disabled: !hasDoc, separatorBefore: true },
        {
          label: "Deselect",
          shortcut: `${MOD}+Shift+A`,
          disabled: !hasDoc,
          action: () => {
            const id = useDocumentsStore.getState().activeDocId;
            if (!id) return;
            useSceneStore.getState().setSelection(id, []);
            window.getSelection()?.removeAllRanges();
          },
        },
        { label: "Paste in Place", shortcut: `${MOD}+Shift+V`, action: pasteInPlace, disabled: !hasDoc },
        { label: "Offset", shortcut: `${MOD}+D`, action: offsetDuplicate, disabled: !hasSel },
        { label: "Multiply…", action: shell.multiply, disabled: !hasSel },
        { label: "Hide", action: hideSelection, disabled: !hasSel },
        {
          // Reads the selection: with every selected markup already locked the
          // only useful verb is the way back.
          label: allSelLocked ? "Unlock" : "Lock",
          action: () => lockSelection(allSelLocked),
          disabled: !hasSel,
        },
        { label: "Copy Image to Clipboard", action: copySelectedImage, disabled: selectedMarkup?.type !== "image" },
        // ⚠ Not disabled on an empty selection: the Properties panel is worth
        // opening before picking something, and Window ▸ Panels already opens it
        // unconditionally. This is the same action, reachable where the verbs it
        // belongs beside are.
        { label: "Properties", action: openProperties },
        { label: "Format Painter", action: formatPainter, checked: formatArmed, disabled: !formatArmed && selCount !== 1 },
        { label: "Group", shortcut: `${MOD}+G`, action: groupSelection, disabled: selCount < 2, separatorBefore: true },
        { label: "Ungroup", shortcut: `${MOD}+Shift+G`, action: ungroupSelection, disabled: !selHasGroup },
        {
          label: "Align",
          separatorBefore: true,
          children: [
            { label: "Align Left", action: () => align("left"), disabled: selCount < 2 },
            { label: "Align Top", action: () => align("top"), disabled: selCount < 2 },
            { label: "Align Right", action: () => align("right"), disabled: selCount < 2 },
            { label: "Align Bottom", action: () => align("bottom"), disabled: selCount < 2 },
            { label: "Align Center", action: () => align("centerX"), disabled: selCount < 2 },
            { label: "Align Middle", action: () => align("centerY"), disabled: selCount < 2 },
            { label: "Center in Document", separatorBefore: true, action: () => align("centerDoc"), disabled: selCount < 1 },
            { label: "Distribute Horizontally", separatorBefore: true, action: () => distribute("horizontal"), disabled: selCount < 3 },
            { label: "Distribute Vertically", action: () => distribute("vertical"), disabled: selCount < 3 },
            { label: "Flip Horizontal", separatorBefore: true, action: () => flip("horizontal"), disabled: selCount < 1 },
            { label: "Flip Vertical", action: () => flip("vertical"), disabled: selCount < 1 },
            { label: "Mirror Horizontal", action: () => mirror("horizontal"), disabled: selCount < 1 },
            { label: "Mirror Vertical", action: () => mirror("vertical"), disabled: selCount < 1 },
            { label: "Align Width", separatorBefore: true, action: () => align("sizeW"), disabled: selCount < 2 },
            { label: "Align Height", action: () => align("sizeH"), disabled: selCount < 2 },
            { label: "Align Size", action: () => align("sizeWH"), disabled: selCount < 2 },
          ],
        },
        /**
         * §338's **PDF Content** menu — operations on the sheet itself rather
         * than on markups, which is why they sit in their own submenu instead of
         * beside Cut and Copy.
         *
         * ⚠⚠ **Erase Content is DESTRUCTIVE and is not Delete.** Delete removes
         * a markup from the scene and ⌘Z brings it back; this takes text,
         * vectors and images out of the DOCUMENT. The undo beside it is a named
         * item rather than ⌘Z because replacing a document's bytes cannot
         * honestly be an undo-stack entry — see `state/eraseStore.ts`.
         */
        {
          label: "PDF Content",
          separatorBefore: true,
          children: [
            {
              // ⚠ No ellipsis: it arms a tool, it does not open a dialog. Crop
              // Pages is worded the same way for the same reason.
              label: "Erase Content",
              action: shell.eraseContent,
              disabled: !hasDoc,
              title: hasDoc
                ? "Drag a box; the text, vectors and images under it leave the page"
                : "Open a document first",
            },
            {
              // ⚠ The label names WHAT it will put back. "Undo Erase Content"
              // over an erase three minutes ago is a promise the user cannot
              // check; the sentence the erase reported is one they can.
              label: eraseRecovery ? `Undo Erase: ${eraseRecovery.what}` : "Undo Erase Content",
              action: shell.undoEraseContent,
              disabled: !eraseRecovery,
              title: eraseRecovery
                ? "Restore the document to just before the last erase"
                : "Nothing has been erased from this document",
            },
            {
              // §45.1 — arms a tool, so no ellipsis (Erase Content's rule).
              label: "Edit Text",
              action: shell.editText,
              disabled: !hasDoc,
              separatorBefore: true,
              title: hasDoc ? "Click the drawing's own text to change it in its own font" : "Open a document first",
            },
            {
              // §45.2 — arms a tool, so no ellipsis.
              label: "Edit Paragraph",
              action: shell.editParagraph,
              disabled: !hasDoc,
              title: hasDoc ? "Click a line of the drawing's own text to re-wrap its whole paragraph" : "Open a document first",
            },
            {
              // ⚠ ONE undo for both tools: each replaces the document's bytes, and the label
              // says which it was ("“A-101” → “A-102”" or "paragraph “…” (4 → 5 lines)").
              label: editTextRecovery ? `Undo Edit Text: ${editTextRecovery.what}` : "Undo Edit Text",
              action: shell.undoEditText,
              disabled: !editTextRecovery,
              title: editTextRecovery ? "Restore the document to just before the last text edit" : "No text has been edited in this document",
            },
            {
              label: "Edit Images",
              action: shell.editImages,
              disabled: !hasDoc,
              separatorBefore: true,
              title: hasDoc ? "Select, move, resize, replace, or delete embedded PDF images" : "Open a document first",
            },
            {
              label: "Insert Text Block…",
              action: shell.insertTextBlock,
              disabled: !hasDoc,
              title: hasDoc ? "Write a new styled text block directly onto the PDF page" : "Open a document first",
            },
            {
              label: "Insert Image…",
              action: shell.insertPdfImage,
              disabled: !hasDoc,
              title: hasDoc ? "Embed a raster image directly onto the current page" : "Open a document first",
            },
            {
              label: editImageRecovery ? `Undo Edit Image: ${editImageRecovery.what}` : "Undo Edit Image",
              action: shell.undoEditImage,
              disabled: !editImageRecovery,
              title: editImageRecovery ? "Restore the document to just before the last image edit" : "No embedded images have been edited in this document",
            },
            {
              label: "Edit Vectors",
              action: shell.editVectors,
              disabled: !hasDoc,
              separatorBefore: true,
              title: hasDoc ? "Select, move, recolor, or delete existing PDF vector paths on the sheet" : "Open a document first",
            },
            {
              label: editVectorRecovery ? `Undo Edit Vector: ${editVectorRecovery.what}` : "Undo Edit Vector",
              action: shell.undoEditVectors,
              disabled: !editVectorRecovery,
              title: editVectorRecovery ? "Restore the document to just before the last vector edit" : "No vector paths have been edited in this document",
            },
          ],
        },
      ],
    },
    {
      label: "Document",
      // Page management for the active PDF. Rotation is 90° increments; a positive
      // angle is clockwise. "Document" targets every page, "Page" the current one.
      items: [
        {
          label: "Rotate",
          children: [
            { label: "Rotate Page Clockwise", action: () => rotatePages([currentPage], 90), disabled: !hasDoc },
            { label: "Rotate Page Counter-clockwise", action: () => rotatePages([currentPage], -90), disabled: !hasDoc },
            { label: "Rotate Document Clockwise", separatorBefore: true, action: () => rotateDocument(90), disabled: !hasDoc },
            { label: "Rotate Document Counter-clockwise", action: () => rotateDocument(-90), disabled: !hasDoc },
          ],
        },
        {
          label: "Insert",
          separatorBefore: true,
          children: [
            { label: "Blank Page", action: insertBlankPage, disabled: !hasDoc },
            { label: "Pages from PDF…", action: insertExternalPages, disabled: !hasDoc },
            { label: "Layered Pages…", action: shell.insertLayeredPages, disabled: !hasDoc },
            /**
             * §H5 Phase 1 — was `soon()` until the CAMERA half shipped.
             *
             * ⚠ Not disabled on `!hasDoc`: "as a new document" is a real target
             * and the commonest one — somebody photographs a marked-up print
             * with nothing open. The dialog disables the *insert-here* option
             * instead, which is the choice that actually needs a document.
             */
            { label: "From Scanner/Camera…", action: () => shell.fromScannerCamera() },
          ],
        },
        // §1875-1881, the page clipboard. ⚠ Page-scoped, acting on the current
        // page — the same commands the Pages panel's menus dispatch, so the two
        // surfaces cannot drift (the A1-A3 class this menu and that panel
        // already disagreed over once, for Replace/Flatten/Summary).
        {
          label: `Cut ${scopeWord}`,
          separatorBefore: true,
          action: () => void conductor.dispatch("page.cut", scopeArg),
          disabled: !hasDoc || pageCount <= scopeCount,
          title: hasDoc && pageCount <= scopeCount ? "A document must keep at least one page" : undefined,
        },
        { label: `Copy ${scopeWord}`, action: () => void conductor.dispatch("page.copy", scopeArg), disabled: !hasDoc },
        {
          label: pasteLabel(pageClip),
          action: () => void conductor.dispatch("page.paste", {}),
          disabled: !hasDoc || !pageClip?.pages.length,
          title: pageClip?.pages.length
            ? undefined
            : "Nothing on the page clipboard — use Copy Pages or Cut Pages first",
        },
        {
          label: "Copy Page to Snapshot",
          action: () => void conductor.dispatch("page.copyToSnapshot", {}),
          disabled: !hasDoc,
        },
        {
          label: pageScope.length > 1 ? `Delete ${pageScope.length} pages` : "Delete Page",
          separatorBefore: true,
          action: () =>
            pageScope.length > 1 ? void conductor.dispatch("page.delete", scopeArg) : deleteCurrentPage(),
          disabled: !hasDoc || pageCount <= scopeCount,
          title: hasDoc && pageCount <= scopeCount ? "A document must keep at least one page" : undefined,
        },
        // ── Page & document operations ────────────────────────────────────────
        {
          label: "Crop Pages…",
          separatorBefore: true,
          action: shell.cropPage,
          disabled: !hasDoc,
        },
        { label: "Remove Crop", action: shell.removeCrop, disabled: !hasDoc },
        { label: "Extract Pages…", separatorBefore: true, action: shell.extractPages, disabled: !hasDoc },
        { label: "Split Document…", action: shell.splitDocument, disabled: !hasDoc || pageCount <= 1 },
        { label: "Replace Pages…", action: shell.replacePages, disabled: !hasDoc },
        { label: "Number Pages…", separatorBefore: true, action: shell.numberPages, disabled: !hasDoc },
        { label: "Create Page Labels…", action: shell.createPageLabels, disabled: !hasDoc },
        {
          label: "Title-Block Sheet Naming Wizard…",
          action: () => bus.emit("titleblockWizard:open", undefined),
          disabled: !hasDoc,
        },
        {
          // §269-271 — Add and Edit are the same dialog; which one you mean is
          // just whether the document already has one, so both open it and it
          // shows what is there. Remove is the dialog's own button.
          label: "Headers & Footers",
          separatorBefore: true,
          children: [
            { label: "Add…", action: shell.headersFooters, disabled: !hasDoc || hasHeaderFooter },
            { label: "Edit…", action: shell.headersFooters, disabled: !hasDoc || !hasHeaderFooter },
          ],
        },
        {
          // ⚠ Same shape as Headers above, and for the same reason: Add and Edit
          // are one dialog, and which you mean is only whether the document
          // already has one. Remove is the dialog's own button.
          label: "Watermark",
          children: [
            { label: "Add…", action: shell.watermark, disabled: !hasDoc || hasWatermark },
            { label: "Edit…", action: shell.watermark, disabled: !hasDoc || !hasWatermark },
          ],
        },
        {
          // §237 — the panel's File Properties section IS the dialog's content,
          // so this opens the panel rather than duplicating it in a modal that
          // would then have to be kept in step.
          label: "Document Properties…",
          separatorBefore: true,
          action: shell.documentProperties,
          disabled: !hasDoc,
        },
        {
          // §275 — clouds the pixel differences between two drawings onto the
          // revised one, where the Markups List can review them. Enabled with a
          // single document open: comparing two pages of one file is a real use
          // (a revision bound into the same PDF).
          label: "Stitching",
          checked: shell.isPanelOpen("stitching"),
          action: () => shell.togglePanel("stitching"),
          disabled: !hasDoc,
        },
        {
          label: "Compare Documents…",
          separatorBefore: true,
          action: shell.compareDocuments,
          disabled: !hasDoc,
        },
        {
          // §277 — a LAYERED PDF of two documents, which is a different OUTPUT
          // from Compare's markups rather than a different algorithm. Kept
          // beside it so the pair is visible.
          label: "Overlay Pages…",
          action: shell.overlayPages,
          disabled: !hasDoc,
        },
        {
          /**
           * §179 Apply Redactions — the owner's call, 2026-08-31, so a shipped
           * feature is findable rather than living only in a panel you have to
           * know to open.
           *
           * ⚠⚠ **This is the most destructive control in the app: it rewrites
           * the document's bytes and Undo cannot bring them back.** So it does
           * NOT apply from here — it reveals the Redaction panel and asks, and
           * the panel shows the queue and its own confirmation. One destructive
           * path, one confirmation, and the user always sees what will be purged
           * before they agree to it.
           *
           * ⚠ In **Document** for the same reason Check Spelling is: it is a
           * document-wide sweep, like Flatten and Repair, not a page operation.
           */
          label: "Apply Redactions…",
          separatorBefore: true,
          action: applyRedactions,
          disabled: !hasDoc,
        },
        {
          // §289 — analyse and strip what the document does not need. Writes a
          // NEW file, so it is safe to try on anything.
          label: "Reduce File Size…",
          separatorBefore: true,
          action: () => shell.optimizeDocument("reduce"),
          disabled: !hasDoc,
        },
        {
          // §291 — rebuild the structure behind "this displays wrongly".
          label: "Repair PDF…",
          action: () => shell.optimizeDocument("repair"),
          disabled: !hasDoc,
        },
        {
          label: "Sanitize Document…",
          action: () => shell.sanitizeDocument(),
          disabled: !hasDoc,
        },
        {
          /**
           * §H9.3 — check this document against PDF/X, PDF/A or PDF/E.
           *
           * ⚠⚠ **The engine has been finished for a long time; this row is what
           * was missing.** Measured 2026-09-02 its only caller was the AI action
           * registry, so a user without an API key could not reach it at all —
           * §138's shape, and the owner ruled the same way: give it a surface.
           * ⚠ Beside Reduce File Size and Repair because all three are
           * document-wide operations on the FILE rather than on a page, and it
           * is a REPORT — it writes nothing.
           */
          label: "Preflight…",
          action: () => shell.preflightDocument(),
          disabled: !hasDoc,
        },
        {
          /*
           * §H4a. ⚠ Beside Preflight deliberately: both are REPORTS that write
           * nothing, and grouping a measurement with the document operations
           * above would suggest it changes the file.
           * ⚠⚠ It is the only door `deskew.ts` has — 203 tested lines,
           * including a real-scan gate, that `door-census.mjs` listed as
           * reachable only from its own tests until 2026-09-09.
           */
          label: "Check Scan Skew…",
          action: () => shell.checkScanSkew(),
          disabled: !hasDoc,
        },
        {
          /**
           * §H4d — the door OCR did not have. `ocr_page` (Rust) and
           * `appendTextLayer` (TypeScript) were both built and gated with
           * nothing between them; `engine/ocr/pipeline.ts` is the seam and this
           * is how a person reaches it.
           *
           * ⚠ Beside Check Scan Skew, and that placement is a claim: skew is
           * what you check BEFORE recognising, because §H4b says Tesseract's
           * accuracy collapses on skewed input. The order on the menu is the
           * order of the work.
           *
           * ⚠⚠ It is the one item in this group that CHANGES THE DOCUMENT —
           * an invisible text layer is appended — so it carries an ellipsis and
           * its own progress notice, unlike the report above it.
           */
          label: "Recognize Text (OCR)…",
          action: () => shell.recogniseText(),
          disabled: !hasDoc,
          title: hasDoc
            ? "Add a searchable, invisible text layer to scanned pages"
            : "Open a document first",
        },
        {
          label: "Straighten Scanned Pages…",
          action: () => shell.straightenScans(),
          disabled: !hasDoc,
          title: hasDoc
            ? "Deskew and optionally despeckle scanned image pages (skips vector/text sheets)"
            : "Open a document first",
        },
        {
          /*
           * §34. ⚠⚠ AFTER the whole Preflight → Check Scan Skew → OCR run, and it took
           * TWO probe failures to land here. Those three are a locked SEQUENCE and each
           * link is pinned by a different probe:
           *   · `probe-scanskew` — Preflight and Check Scan Skew are adjacent because
           *     both are REPORTS that write nothing;
           *   · `probe-ocrdoor` — OCR follows Check Scan Skew because "the order on the
           *     menu is the order of the work": §H4b, skew is what you check BEFORE
           *     recognising, since Tesseract's accuracy collapses on skewed input.
           * ⚠ This item WRITES (a language, a title, field labels), so it belongs to
           * neither claim — it sits below the run rather than inside it. Moving it into
           * either gap breaks a real statement about how the menu reads, which is why
           * both probes exist and why neither failure was a nuisance.
           * ⚠ It is still a PAIR with Preflight ▸ PDF/UA-1 in USE — that reports what a
           * document lacks, this supplies what a person can, and the dialog points at it.
           * Neither generates structure tags: §34.4's NO-GO, said on screen.
           */
          label: "Accessibility…",
          action: () => shell.accessibilityDocument(),
          disabled: !hasDoc,
        },
        {
          /*
           * §34.6 — directly under Accessibility…, because they are one job in two steps:
           * that dialog supplies what only a person knows about the OPEN document (its
           * field labels), this one writes a NEW, tagged file. ⚠ "Save a … Copy", the
           * wording of File ▸ Save a Copy as PDF/A…, so it reads as what it is: it never
           * changes the document on screen.
           */
          label: "Save a Tagged Copy…",
          action: () => shell.saveTaggedCopy(),
          disabled: !hasDoc,
          title: hasDoc ? "Write a copy with accessibility tags — each sheet a described figure" : "Open a document first",
        },
        // §1873 — was `soon()` here and in the Pages panel. ⚠ Both surfaces are
        // wired together, deliberately: this menu and that panel disagreed once
        // already over Replace/Flatten/Summary, and that is the A1-A3 class.
        { label: "Page Setup…", action: shell.pageSetup, disabled: !hasDoc },
        /**
         * §356's Check Spelling menu, §358's command.
         *
         * ⚠ In **Document** because §358 scopes it to *"markups and form fields
         * in the active PDF"* — a document-wide sweep, like Flatten and Repair
         * beside it. §768 lists it next to Search and OCR; Search here is a
         * PANEL rather than a menu item.
         *
         * ⚠⚠ **This used to continue "and OCR is `soon()` under Automate, so
         * there is no such neighbourhood in this app's menu to join" — and that
         * sentence went FALSE on 2026-09-09 with nothing touching this file.**
         * Document ▸ Recognise Text (OCR)… now sits two rows above, so half of
         * §768's neighbourhood exists and Check Spelling is already in it.
         * ⚠ Automate's own OCR row is still correct and is a DIFFERENT item —
         * that one is batch OCR across a set of files, and it is still marked
         * `soon()` there, which is what `menu-census.mjs` reads.
         * ⚠⚠ **Do not spell that marker out with its label in a comment.**
         * `menu-census.mjs` extracts it with `/soon\("([^"]+)"\)/g` over this
         * file's TEXT, so an example written in full becomes a thirteenth
         * signposted item in a census nobody re-reads. Measured 2026-09-10:
         * this very sentence pushed the count 11 → 12.
         * ▶ A comment that reasons from what is ABSENT is a claim about the
         * whole MENU rather than about its own item, and a neighbour shipping
         * is what breaks it. Nothing checks a sentence like that, so it has to
         * be re-read whenever this menu gains a row.
         *
         * ⚠ The label carried "(Markups)" until field corrections could
         * actually be written. §358 names *"markups and form fields"*, and the
         * engine always collected both — but CORRECTING a field goes through
         * `setFieldValues`, which rewrites the document's bytes and reloads the
         * renderer, so it cannot fire per word inside a walker. Field
         * corrections now BATCH and apply on close, so the scope matches the
         * name and the qualifier is gone. ⚠⚠ **Until that landed the qualifier
         * was load-bearing**, not modesty: a label promising fields over a
         * walker that could not write them is the F11 defect this file has
         * already shipped once (`Image (PNG / JPEG / TIFF)` on a canvas that
         * cannot encode TIFF).
         *
         * ⚠ It still does not check the PDF's own page text (§360), decided
         * against separately and registered in `sourceHygiene`'s UNBUILT.
         */
        { label: "Check Spelling…", action: shell.checkSpelling, disabled: !hasDoc },
        { label: "Extract Schedule / Table…", action: shell.extractSchedules, disabled: !hasDoc },
        {
          label: "Flatten Markups…",
          separatorBefore: true,
          action: shell.flattenMarkups,
          disabled: !hasDoc,
        },
        {
          // §297 — recovery is opt-in at flatten time, so this is usually
          // unavailable. Shown DISABLED rather than hidden, so "why can't I
          // unflatten?" has a visible answer.
          label: unflattenCount ? `Unflatten ${unflattenCount} Markups` : "Unflatten Markups",
          action: shell.unflattenMarkups,
          disabled: !unflattenCount,
        },
        {
          label: "Signatures",
          separatorBefore: true,
          children: [
            {
              label: "Fill & Sign (E-Signature)…",
              action: () => bus.emit("panel:open", { id: "signatures" }),
              title: "Type, draw, or import a visual e-signature stamp",
            },
            {
              label: "Sign Document…",
              separatorBefore: true,
              action: () => bus.emit("sign:open", {}),
              disabled: !hasDoc,
              title: hasDoc ? "Sign this document with a Digital ID" : "Open a document first",
            },
            {
              label: "Certify Document…",
              action: () => bus.emit("sign:open", { certify: true }),
              disabled: !hasDoc,
              title: hasDoc ? "Certify this document and lock future changes" : "Open a document first",
            },
            {
              label: "Add Signature Field",
              action: () => {
                if (!activeDocId) return;
                armFieldPlacement(activeDocId, "signature");
                useSceneStore.getState().setActiveTool("formfield");
              },
              disabled: !hasDoc,
              title: hasDoc ? "Drag a signature field onto the sheet" : "Open a document first",
            },
            {
              label: "Send via DocuSign…",
              separatorBefore: true,
              action: () => bus.emit("docusign:open", {}),
              disabled: !hasDoc || !desktop,
              title: !desktop
                ? "DocuSign is available in the desktop app"
                : !hasDoc
                  ? "Open a document first"
                  : "Send signature fields via DocuSign",
            },
            {
              label: "Request Signatures…",
              action: () => bus.emit("sigreq:open", {}),
              disabled: !hasDoc,
              title: hasDoc
                ? "Assign multi-signer signature requests and track completion"
                : "Open a document first",
            },
            {
              label: "Manage Digital IDs…",
              separatorBefore: true,
              action: () => bus.emit("digitalIds:manage", {}),
              title: "Manage Digital IDs, trusted certificates, and signature appearances",
            },
          ],
        },
      ],
    },
    {
      label: "View",
      items: [
        {
          label: "Command Palette…",
          shortcut: `${MOD}+K`,
          action: () => bus.emit("commandPalette:open", undefined),
        },
        {
          label: "Jump to Sheet…",
          shortcut: `${MOD}+J`,
          disabled: !hasDoc,
          action: () => bus.emit("sheetJump:open", undefined),
        },
        {
          label: "Layout",
          separatorBefore: true,
          children: [
            ...LAYOUT_PRESETS.map((p): MenuItem => ({
              label: p.label,
              disabled: !hasDoc,
              action: () => shell.applyLayout(p),
            })),
            {
              label: "New View",
              separatorBefore: true,
              disabled: !hasDoc,
              action: shell.newView,
            },
            /**
             * §497-507 MultiView.
             *
             * ⚠⚠ Built from `MULTIVIEW_COMMANDS` and `multiViewEnabled` rather than
             * hand-written, so the menu and `multiView.test.ts` read the SAME
             * list — a second copy is how an item ends up citing the wrong §.
             * ⚠ Four of the six are DISABLED with one pane: there is no split
             * to reorient, nowhere to move the tab, one thing to balance and no
             * split to eliminate. A live control that changes nothing is the
             * defect this tier keeps paying for.
             */
            ...MULTIVIEW_COMMANDS.map((c, i): MenuItem => ({
              label: c.label,
              separatorBefore: i === 0,
              disabled: !multiViewEnabled(c.command, multiViewState),
              action: () => runMultiView(c.command),
            })),
            /**
             * §509 / §511 — sync the split windows.
             *
             * ⚠ Checked, not just clickable: they are MODES, and a reader needs
             * to see which is on. ⚠ Disabled below two panes for the same
             * reason the MultiView commands are — there is nothing to
             * synchronise with, and a live toggle that does nothing is the
             * defect this tier keeps paying for.
             */
            ...SYNC_MODES.map((m, i): MenuItem => ({
              label: m.label,
              separatorBefore: i === 0,
              checked: viewSync === m.mode,
              disabled: !hasDoc || shell.paneCount() < 2,
              action: () => {
                const next = toggleSyncMode(useSettingsStore.getState().settings.behavior.viewSync, m.mode);
                if (next === "document") {
                  void loadAlignedCompare().then((m) =>
                    m.prepareViewSyncDocs(useViewSyncStore.getState().alignByLabel),
                  );
                }
                useSettingsStore.getState().update((st) => ({
                  ...st,
                  behavior: { ...st.behavior, viewSync: next },
                }));
              },
            })),
            {
              label: "Align by Sheet Label (A-101 ↔ A-101)",
              separatorBefore: true,
              checked: syncAlignByLabel,
              disabled: !hasDoc || useDocumentsStore.getState().documents.length < 2,
              action: () => {
                const next = !useViewSyncStore.getState().alignByLabel;
                useViewSyncStore.getState().setAlignByLabel(next);
                if (next) {
                  if (shell.paneCount() < 2) shell.splitView("right");
                  void loadAlignedCompare().then((m) => m.prepareViewSyncDocs(true));
                  useSettingsStore.getState().update((s) => ({
                    ...s,
                    behavior: { ...s.behavior, viewSync: "document" },
                  }));
                }
              },
            },
            {
              label: "Align Sync Offset from Current Pages",
              disabled: !hasDoc || useDocumentsStore.getState().documents.length < 2,
              action: () => {
                const st = useDocumentsStore.getState();
                useViewSyncStore.getState().setAlignByLabel(false);
                useViewSyncStore.getState().alignFromCurrentPages(st.documents, st.activeDocId);
                void loadAlignedCompare().then((m) => m.saveCurrentPairOffsets());
                if (shell.paneCount() < 2) shell.splitView("right");
                useSettingsStore.getState().update((s) => ({
                  ...s,
                  behavior: { ...s.behavior, viewSync: "document" },
                }));
              },
            },
            {
              label: "Sync Page Offset +1 (This Doc)",
              disabled: !activeDocId,
              action: () => {
                if (activeDocId) {
                  useViewSyncStore.getState().nudgeOffset(activeDocId, 1);
                  void loadAlignedCompare().then((m) => m.saveCurrentPairOffsets());
                }
              },
            },
            {
              label: "Sync Page Offset −1 (This Doc)",
              disabled: !activeDocId,
              action: () => {
                if (activeDocId) {
                  useViewSyncStore.getState().nudgeOffset(activeDocId, -1);
                  void loadAlignedCompare().then((m) => m.saveCurrentPairOffsets());
                }
              },
            },
            {
              label: "Reset Sync Page Offsets",
              disabled: !hasDoc,
              action: () => {
                useViewSyncStore.getState().setAlignByLabel(false);
                useViewSyncStore.getState().resetOffsets();
                void loadAlignedCompare().then((m) => m.saveCurrentPairOffsets());
              },
            },
            {
              label: "Compare Aligned Pages…",
              separatorBefore: true,
              disabled: !hasDoc || useDocumentsStore.getState().documents.length < 2,
              action: () => void loadAlignedCompare().then((m) => m.compareAlignedPages(shell)),
            },
            {
              label: "Overlay Aligned Pages",
              disabled: !hasDoc || useDocumentsStore.getState().documents.length < 2,
              action: () => void loadAlignedCompare().then((m) => m.overlayAlignedPages()),
            },
          ],
        },
        { label: "Single Page", iconNode: <ViewIcon id="pageSingle" />, checked: pageViewMode === "single" && !sideBySide, action: () => setView("single", false), separatorBefore: true },
        // Continuous single-column layout — virtualizes all sheets in vertical scroll order.
        { label: "Scroll Through Pages", iconNode: <ViewIcon id="pageScroll" />, checked: pageViewMode === "continuous" && !sideBySide, action: () => setView("continuous", false) },
        // §485 / §487 — the other two corners of the same cross product.
        { label: "Side-by-Side", checked: pageViewMode === "single" && sideBySide, action: () => setView("single", true), disabled: !hasDoc },
        { label: "Continuous Side-by-Side", checked: pageViewMode === "continuous" && sideBySide, action: () => setView("continuous", true), disabled: !hasDoc },
        // §489. ⚠ Enabled only in a side-by-side view, because that is the only
        // place it does anything — a checkbox that silently no-ops is the
        // defect this tier keeps paying for.
        { label: "Show Cover Page in Side-by-Side", checked: showCoverPage, action: toggleCoverPage, disabled: !hasDoc || !sideBySide },
        { label: "Fit Page", iconNode: <ViewIcon id="fit" />, shortcut: `${MOD}+0`, action: () => bus.emit("view:command", "fit"), disabled: !hasDoc, separatorBefore: true },
        { label: "Fit Width", iconNode: <ViewIcon id="fitWidth" />, action: () => bus.emit("view:command", "fitWidth"), disabled: !hasDoc },
        { label: "Actual Size", action: () => bus.emit("view:command", "actualSize"), disabled: !hasDoc },
        {
          label: "Zoom to Selection",
          disabled: !hasDoc || selection.length === 0,
          title: !hasDoc
            ? "Open a document first"
            : selection.length === 0
              ? "Select one or more markups first"
              : "Frame the selected markups",
          action: () => {
            if (!activeDocId) return;
            const sc = useSceneStore.getState().scenes[activeDocId];
            const target = sc ? selectionBoundsOnPage(sc.markups, sc.selection) : null;
            if (target) revealOnPage({ docId: activeDocId, page: target.page, rect: target.rect, mode: "fit" });
          },
        },
        { label: "Zoom In", shortcut: `${MOD}+=`, action: () => bus.emit("view:command", "zoomIn"), disabled: !hasDoc, separatorBefore: true },
        { label: "Zoom Out", shortcut: `${MOD}+-`, action: () => bus.emit("view:command", "zoomOut"), disabled: !hasDoc },
        {
          label: "Theme",
          separatorBefore: true,
          children: [
            { label: "Dark", checked: themePreset === "dark", action: () => setThemePreset("dark") },
            { label: "Light", checked: themePreset === "light", action: () => setThemePreset("light") },
            { label: "OLED", checked: themePreset === "oled", action: () => setThemePreset("oled") },
          ],
        },
        {
          // Sits directly below Theme: it's how the SHEET is presented, next to
          // how the APP is themed. Mirrors the menu-bar dropdown + Settings ▸
          // Interface ▸ Theme, all writing through setSheetDisplay.
          label: "Sheet Display",
          // Ticked whenever the sheet is NOT in its plain state, so an active
          // dim/invert is visible without opening the flyout.
          checked: sheetDisplay !== "normal",
          children: SHEET_DISPLAY_MODES.map((m): MenuItem => ({
            label: SHEET_DISPLAY_LABELS[m],
            checked: sheetDisplay === m,
            separatorBefore: m === "invert",
            action: () => setSheetDisplay(m),
          })),
        },
        {
          label: "Output Preview",
          checked: outputPreview !== "none",
          children: [
            { label: "None (Document Colour)", checked: outputPreview === "none", action: () => setOutputPreview("none") },
            { label: "Grayscale Proof", checked: outputPreview === "grayscale", action: () => setOutputPreview("grayscale") },
            { label: "CMYK Soft Proof", checked: outputPreview === "cmyk-soft", action: () => setOutputPreview("cmyk-soft") },
            { label: "High-Contrast Black", checked: outputPreview === "high-contrast", action: () => setOutputPreview("high-contrast") },
          ],
        },
        // ── View helpers ──────────────────────────────────────────────────────
        // NOTE: Rotate VIEW is view-only (does not change the PDF); distinct from
        // Document ▸ Rotate, which permanently rotates the page.
        {
          label: "Rotate View",
          separatorBefore: true,
          children: [
            { label: "Rotate Clockwise", shortcut: `${MOD}+Shift+]`, action: () => rotateView(90) },
            { label: "Rotate Counter-clockwise", shortcut: `${MOD}+Shift+[`, action: () => rotateView(-90) },
            { label: "Reset View Rotation", separatorBefore: true, action: resetViewRotation, disabled: viewRotation === 0 },
          ],
        },
        { label: "Rulers", separatorBefore: true, checked: showRulers, action: toggleRulers },
        {
          // §141 — a live summary of the sheet's markups, by subject. A VIEW aid:
          // recomputed each paint so it cannot go stale, and not saved with the
          // document.
          label: "Dynamic Legend",
          checked: showLegend,
          action: toggleLegend,
          disabled: !hasDoc,
        },
        {
          // §141 — the PLACED legend, which is a property of the document rather
          // than of this user's view. Deliberately worded to distinguish it from
          // the overlay directly above.
          label: "Legend on Export…",
          action: shell.legendOnExport,
          disabled: !hasDoc,
        },
        {
          // §141 — a legend PLACED on this sheet as a markup: drag it, resize it, place more
          // than one (owner, 2026-10-02). Live like the two above — its rows are never stored.
          label: "Place Legend on This Sheet",
          action: () => bus.emit("legend:place", { scope: "page" }),
          disabled: !hasDoc,
        },
        {
          // §137 — the named rooms/zones, shaded in their own colour under the
          // markups. ⚠ Defect 25: `Space.color` had a palette and a docstring
          // and nothing that read it. Canvas only, never baked — the reasoning
          // is in `engine/render/spaceZone.ts`.
          label: "Show Spaces",
          checked: showSpaces,
          action: toggleSpaces,
          disabled: !hasDoc,
        },
        {
          label: "Reading Order Overlay",
          checked: readingOrderVisible,
          disabled: !hasDoc,
          action: () => {
            if (!activeDoc) return;
            void import("../engine/a11y/speechController").then((m) =>
              m.toggleReadingOrderOverlay(activeDoc.id, activeDoc.currentPage),
            );
          },
        },
        {
          label: "Read Out Loud",
          checked: readAloudStatus !== "idle",
          disabled: !hasDoc,
          children: [
            {
              label: "Read Current Page",
              disabled: !hasDoc,
              action: () => {
                if (activeDoc) {
                  void import("../engine/a11y/speechController").then((m) =>
                    m.startReadAloud(activeDoc.id, activeDoc.currentPage, "page"),
                  );
                }
              },
            },
            {
              label: "Read to End of Document",
              disabled: !hasDoc,
              action: () => {
                if (activeDoc) {
                  void import("../engine/a11y/speechController").then((m) =>
                    m.startReadAloud(activeDoc.id, activeDoc.currentPage, "document"),
                  );
                }
              },
            },
            {
              label: "Stop Reading",
              separatorBefore: true,
              disabled: readAloudStatus === "idle",
              action: () => {
                void import("../engine/a11y/speechController").then((m) => m.stopReadAloud(false));
              },
            },
          ],
        },
        { label: "Full-Screen Crosshair", checked: showCrosshair, action: toggleCrosshair },
        { label: "Field Quick Bar", checked: fieldMode, action: toggleFieldMode },
        { label: "Disable Line Weights", checked: noLineWeights, action: toggleLineWeights },
        {
          label: "Grid & Snap",
          children: [
            { label: "Show Grid", checked: grid.showGrid, action: () => toggleGrid("showGrid") },
            { label: "Snap to Grid", checked: grid.snapToGrid, action: () => toggleGrid("snapToGrid"), separatorBefore: true },
            { label: "Snap to Markup", checked: grid.snapToMarkup, action: () => toggleGrid("snapToMarkup") },
            { label: "Snap to Content", checked: grid.snapToContent, action: () => toggleGrid("snapToContent") },
            {
              label: "Ortho Track (F11)",
              checked: useSettingsStore.getState().settings.sketchToScale.objectTracking,
              action: () =>
                useSettingsStore.getState().update((s) => ({
                  ...s,
                  sketchToScale: { ...s.sketchToScale, objectTracking: !s.sketchToScale.objectTracking },
                })),
            },
            {
              label: "Grid Spacing",
              separatorBefore: true,
              children: GRID_SPACINGS.map((g) => ({
                label: g.label,
                checked: Math.abs(grid.gridSpacing - g.pt) < 0.01,
                action: () => setGridSpacing(g.pt),
              })),
            },
          ],
        },
      ],
    },
    {
      label: "Tools",
      // Each group is a submenu that flies out on hover. Not-yet-built tools
      // render disabled ("coming soon"); a group with a live active tool is
      // checkmarked.
      items: TOOL_GROUPS.map((g): MenuItem => {
        const children = g.tools.map((t): MenuItem => {
          /* ⚠ §63.6: on a read-only Huddle document a drawing tool is DISABLED WITH THE
             REASON, not left to fail on use. Looking tools stay. */
          const frozen = readOnly !== null && !LOOKING_TOOLS.has(toolIdOf(t));
          const enabled = isEnabled(t) && !frozen;
          return {
            label: t.label,
            shortcut: displayShortcutForTool(t.id, baseToolChords, shortcuts, extraShortcuts),
            icon: t.id,
            checked: enabled && activeTool === toolIdOf(t),
            disabled: !enabled,
            ...(frozen ? { title: readOnly.message } : {}),
            action: enabled
              ? t.id === "takeoff"
                ? () => activateHangerTool()
                : () => useSceneStore.getState().setActiveTool(toolIdOf(t))
              : undefined,
          };
        });
        return {
          label: g.label,
          checked: children.some((c) => c.checked),
          children,
        };
      }),
    },
    {
      // Batch / multi-document operations (each opens the batch runner or action wizard).
      label: "Automate",
      items: [
        // §364-390 — these operate on a GROUP OF FILES, not the open document,
        // so they need no document open and are never disabled on that basis.
        { label: "Crop & Page Setup…", action: () => shell.batch("crop") },
        { label: "Rotate Pages…", action: () => shell.batch("rotate") },
        { label: "Split Documents…", action: () => shell.batch("split") },
        { label: "Headers & Footers…", action: () => shell.batch("headers") },
        { label: "Apply Stamp…", action: () => shell.batch("stamp") },
        { label: "Apply Watermark…", action: () => shell.batch("watermark") },
        { label: "Link…", action: () => shell.batch("link") },
        { label: "Compare Documents…", action: () => shell.batch("compare"), separatorBefore: true },
        { label: "Overlay Pages…", action: () => shell.batch("overlay") },
        { label: "Slip Sheet…", action: () => shell.batch("slip") },
        { label: "Sign & Seal…", action: () => shell.batch("sign"), separatorBefore: true },
        { label: "Security…", action: shell.security, disabled: !hasDoc },
        { label: "Batch Security…", action: () => shell.batch("security") },
        { label: "OCR…", action: () => shell.batch("ocr"), separatorBefore: true },
        // §394 — "Scripts can be created and executed for multiple PDFs". The
        // Action Wizard's multi-document runner (spec §39.0, §203). ⚠ Like the
        // batch rows above it this operates on a GROUP OF FILES, so it needs no
        // document open and is never disabled on that basis.
        { label: "Script…", action: shell.macroRunner },
        { label: "Script Manager…", action: shell.scriptManager },
        { label: "Hot Folders…", action: shell.hotFolders },
        { label: "Reduce File Size…", action: () => shell.batch("reduce") },
        { label: "Repair PDF…", action: () => shell.batch("repair") },
        { label: "Flatten Markups…", action: () => shell.batch("flatten") },
        { label: "Summary Report…", action: () => shell.batch("summary"), separatorBefore: true },
        { label: "Collect Form Data…", action: shell.collectFormData },
        { label: "Build Submittal Package…", action: () => bus.emit("submittal:open", { mode: "submittal" }) },
        { label: "Build O&M Turnover Binder…", action: () => bus.emit("submittal:open", { mode: "om-turnover" }) },
        { label: "Draft Revision Round-Trip…", action: () => bus.emit("draft:revisionRoundTrip", undefined) },
        { label: "Print…", action: () => shell.batch("print") },
      ],
    },
    {
      label: "Window",
      items: [
        // All activity-bar panels (live + "coming soon" stubs) — top of Window.
        // The Activity Bar toggle below shows/hides the whole rail.
        { label: "Panels", children: activityItems },
        /**
         * Every tool group, plus the tool chest's width.
         *
         * ⚠ **"Toolbars", plural, and the rename is load-bearing.** This menu
         * already carries a `Toolbar` checkbox further down that shows and hides
         * the whole bar, so the submenu and the toggle were two items with the
         * SAME LABEL in one menu — one meaning "the bar", one meaning "what is
         * on it". They are a list and a switch, and they read as such now.
         */
        { label: "Toolbars", separatorBefore: true, children: toolbarItems },
        // Saved measurement / shape presets (Takeoff Hanger panel).
        {
          label: "Takeoff Hanger",
          children: [
            {
              label: "Takeoff Hanger Panel",
              checked: shell.isPanelOpen("toolbox"),
              action: () => shell.togglePanel("toolbox"),
            },
            {
              label: "Add Selection to My Tools",
              separatorBefore: true,
              disabled: !canSaveTool,
              action: () => selectedMarkup && saveMarkupAsTool(selectedMarkup),
            },
            {
              /**
               * §1826. ⚠⚠ The app was permanently in this mode and said so
               * nowhere, so a dimensioned markup saved as a tool came back with
               * its colour and without its size. The switch is the fix; the
               * silence was the defect.
               */
              label: "Properties Mode",
              separatorBefore: true,
              checked: toolboxPropertiesMode,
              title: toolboxPropertiesMode
                ? "Saving a tool keeps its appearance only — not its size or text"
                : "Saving a tool keeps its appearance AND its size and text",
              action: toggleToolboxPropertiesMode,
            },
            { label: "Symbol View", separatorBefore: true, checked: toolboxView === "symbol", action: () => setToolboxView("symbol") },
            { label: "Detail View", checked: toolboxView === "detail", action: () => setToolboxView("detail") },
          ],
        },
        // Stamp / symbol library (Stamp Collection panel).
        {
          label: "Stamp Collection",
          children: [
            {
              label: "Stamp Collection Panel",
              checked: shell.isPanelOpen("stamp-collection"),
              action: () => shell.togglePanel("stamp-collection"),
            },
            {
              label: "Add Selection as Stamp",
              separatorBefore: true,
              disabled: !canSaveStamp,
              action: () => selectedMarkup && saveMarkupAsStamp(selectedMarkup),
            },
            { label: "Symbol View", separatorBefore: true, checked: stampView === "symbol", action: () => setStampView("symbol") },
            { label: "Detail View", checked: stampView === "detail", action: () => setStampView("detail") },
          ],
        },
        { label: "Activity Bar", checked: shell.isActivityBarOpen(), action: shell.toggleActivityBar, separatorBefore: true },
        { label: "Toolbar", checked: shell.isToolsOpen(), action: shell.toggleTools },
        { label: "Markups List", checked: !markupsCollapsed, action: toggleMarkups },
        ...(desktop
          ? [
              {
                label: "Pop Out Tab to New Window",
                separatorBefore: true,
                disabled: !hasDoc,
                action: () => shell.popOutTab(),
              },
              ...(shell.isPopoutWindow
                ? [
                    {
                      label: "Move Tab to Main Window",
                      disabled: !hasDoc,
                      action: () => shell.reattachTab(),
                    },
                    {
                      label: "Focus Main Window",
                      action: () => shell.focusMainWindow(),
                    },
                  ]
                : []),
            ]
          : []),
      ],
    },
    {
      label: "Help",
      items: [
        { label: "Documentation…", action: () => launchOne("the documentation", () => redlineHost.openExternal(redlineHost.docsUrl)) },
        { label: "Interactive Role Tour…", action: () => bus.emit("onboarding:open", undefined) },
        { label: "Keyboard Shortcuts…", action: () => setShortcutsOpen(true) },
        ...(!hasTauri()
          ? [
              {
                label: pwaInstalled ? "Installed as Web App" : "Install Web App…",
                disabled: pwaInstalled,
                action: () => {
                  if (usePwaStore.getState().canInstall) void usePwaStore.getState().promptInstall();
                  else
                    useAppStore
                      .getState()
                      .setNotice(
                        "Use the install icon in your browser's address bar or browser menu to install Amalgative Redline.",
                      );
                },
              },
            ]
          : []),
        /**
         * ⚠ §5.1: an EXPLICIT check answers either way ("You're up to date" is an
         * answer; silence is not). An offer opens the panel; anything else is a
         * notice in the vendored policy's words, with U3's caveat on a build that
         * cannot replace itself. In a browser the answer is that the web version
         * updates by reloading.
         */
        { label: "Check for Updates…", action: () => void checkForUpdatesNow() },
        // Open source from 0.7.5 (owner, 2026-10-20): the governing document is the licence, not an agreement.
        { label: "License…", separatorBefore: true, action: () => setHelpDialog("eula") },
        { label: "Acknowledgements…", action: () => setHelpDialog("acknowledgements") },
        {
          label: "Report an Issue…",
          separatorBefore: true,
          action: () =>
            launchOne("your mail client", () =>
              redlineHost.openMail(
                SUPPORT_EMAIL,
                issueMailSubject(redlineHost.build, "Issue"),
                issueMailBody(redlineHost.build, "Issue"),
              ),
            ),
        },
        {
          label: "Request a Feature…",
          action: () =>
            launchOne("your mail client", () =>
              redlineHost.openMail(
                SUPPORT_EMAIL,
                issueMailSubject(redlineHost.build, "Feature request"),
                issueMailBody(redlineHost.build, "Feature request"),
              ),
            ),
        },
        /**
         * ⚠ THIRD, after the two private emails (the family's rule, decided 2026-10-10: both routes,
         * email listed first), and only while the licence module's record names a public repository
         * (`reportItems`). The hover text IS the public warning — the module's own sentence, so the
         * menu and the About box say the same thing. The URL is the module's (`githubIssueUrl`),
         * built from the record's repository — never spelled here.
         */
        ...(reportItems(redlineHost.eula).includes("github-issue")
          ? [
              {
                label: DEFAULT_REPORT_TEXT.openIssueOnGitHub,
                title: DEFAULT_REPORT_TEXT.githubIsPublic,
                action: () =>
                  launchOne("GitHub", async () => {
                    const url = githubIssueUrl(redlineHost.build, redlineHost.eula);
                    if (!url) throw new Error("This build names no public repository to open an issue in.");
                    await redlineHost.openExternal(url);
                  }),
              },
            ]
          : []),
        {
          label: "Support Development…",
          separatorBefore: true,
          action: () => launchOne("the support page", () => redlineHost.openExternal(KOFI_URL)),
        },
        { label: `About ${redlineHost.build.product}`, separatorBefore: true, action: () => setHelpDialog("about") },
      ],
    },
  ];

  const run = (item: MenuItem) => {
    if (item.disabled || !item.action) return;
    item.action();
    setOpen(null);
  };

  /**
   * ⚠⚠ macOS gets the SAME tree in the system menu bar — pushed, not re-declared.
   * `nativeMenu.ts` serialises `menus` and `appmenu.rs` builds the bar from it,
   * so there is still exactly one place a menu is defined. Off macOS this is a
   * no-op and the titles above render as they always have.
   *
   * ⚠ Runs on EVERY render because `disabled`/`checked` are derived from live
   * state (`hasDoc`, the view toggles) and the native bar has to follow them;
   * `syncNativeMenu` diffs the serialised tree and only crosses the boundary
   * when it actually changed.
   */
  const nativeMenuBar = useNativeMenuBar();
  useEffect(() => {
    void syncNativeMenu(menus, shell.openSettings);
  });

  /**
   * ⚠⚠ **THE BANNER IS NOT IN THE MENU BAR ANY MORE, AND THAT IS THE FIX.**
   * It rendered as a flex item of `.menubar` and was cut by `flex-shrink`, not
   * by its own `max-width`: the bar's fixed chrome wants ~891px before this
   * button asks for anything, so at the app's own `minWidth` of 800 the
   * leftover is NEGATIVE. Measured 2026-08-29 and re-measured 2026-08-30 in a
   * second tree, driving the app and counting characters whose Range rect
   * falls inside the element's content box:
   *
   *   1600px                       107 of 136 chars — clause cut
   *   1280px (the app's DEFAULT)    53 of 136 — cut mid-word
   *   1024px                        12 of 136
   *    800px (the app's minWidth)    0 of 136 — a failed save warned the user
   *                                             with NOTHING AT ALL
   *
   * ⚠ All four are the same 136-character sentence measured in one tree, with
   * the fix reverted. The 2026-08-29 record's `of 134` is the sentence before
   * its own re-ordering; do not read the two tables as one series.
   *
   * ⚠⚠ **No `max-width` value fixes that at any supported width**, and no
   * inline remedy does either — every one of them takes space from a control
   * that currently has it. So the message takes its OWN ROW, and only while it
   * is showing: nothing is displaced when there is no message, and ~28px of
   * canvas goes transiently when there is. The owner's call, of the three options
   * left open by the ninth session (own row / collapse the selects to icons /
   * a toast outside the bar).
   *
   * ⚠ It is one row for BOTH, because an error and a notice are mutually
   * exclusive and share this element. `probe-savebanner.mjs` asserts the whole
   * sentence is READABLE at 1600, 1280, 1024 and 800 — the geometry, never
   * `innerText`, which is blind to an ellipsis.
   */
  const banner = error ? (
    <Fragment>
      <button
        className="menubar-error"
        title={`${error} — click to dismiss`}
        onClick={() => useAppStore.getState().setError(null)}
      >
        {error}
      </button>
      {/* ⚠ A SIBLING, not a child: a button inside the dismiss button is invalid
          HTML, and a click on it would dismiss too. */}
      {errorAction === "reload" && (
        <button className="menubar-error-action" onClick={() => window.location.reload()}>
          Reload
        </button>
      )}
    </Fragment>
  ) : notice ? (
    /* ⚠⚠ A NOTICE IS NOT AN ERROR, and the colour is the entire message.
       `.menubar-error` is `color: var(--danger)`, so reusing it as-is for
       "saved, but …" would tell the user the save failed. The class is kept
       for the layout it already solves — ellipsis, click-to-dismiss — and only
       the colour changes.
       ⚠⚠ It was an INLINE style until 2026-08-29, justified by a claim that
       `tokens.css` was byte-identical with Draft's for its first ~2 378 lines.
       Measured: they differ at line 1, and Draft's own file opens by warning
       against exactly that claim. The rule lives in `tokens.css` beside
       `.menubar-error` now — see its comment. */
    <Fragment>
      <button
        className="menubar-error menubar-notice"
        title={`${notice} — click to dismiss`}
        onClick={() => {
          if (noticeAction === "reload") dismissWebUpdate();
          useAppStore.getState().setNotice(null);
        }}
      >
        {notice}
      </button>
      {noticeAction === "reload" && (
        <button
          className="menubar-error-action menubar-notice-action"
          onClick={() => {
            if (usePwaStore.getState().updateAvailable) usePwaStore.getState().applyUpdate();
            else window.location.reload();
          }}
        >
          Reload
        </button>
      )}
      {noticeAction === "openAi" && (
        <button
          className="menubar-error-action menubar-notice-action"
          data-testid="notice-action-open-ai"
          onClick={() => {
            bus.emit("panel:open", { id: "ai" });
            useAppStore.getState().setNotice(null);
          }}
        >
          {t("submittal.crossCheckSpec")}
        </button>
      )}
      {noticeAction === "openMarkupsBom" && (
        <button
          className="menubar-error-action menubar-notice-action"
          data-testid="notice-action-open-markups"
          onClick={() => {
            useLayoutStore.getState().setMarkupsCollapsed(false);
            useAppStore.getState().setNotice(null);
          }}
        >
          {t("markups.bom")}
        </button>
      )}
      {noticeAction === "openRecord" && (
        <button
          className="menubar-error-action menubar-notice-action"
          data-testid="notice-action-open-record"
          onClick={() => {
            void (async () => {
              const [{ useProjectWorkspaceStore }, { buildRecordJobDeepLink }, { hasTauri, openSuiteUrl }] =
                await Promise.all([
                  import("../state/projectWorkspaceStore"),
                  import("../engine/interop/recordBridge"),
                  import("../ipc/commands"),
                ]);
              const asset = useProjectWorkspaceStore.getState().manifest?.assets.find((a) => a.kind === "record-doc");
              const jobId = asset?.roomId || asset?.code || asset?.id;
              if (jobId) {
                const link = buildRecordJobDeepLink(jobId, {
                  server: asset?.serverUrl,
                  label: asset?.name,
                });
                await openSuiteUrl(hasTauri() ? link.appUrl : (link.webOpenUrl || link.universalUrl));
              }
              useAppStore.getState().setNotice(null);
            })();
          }}
        >
          {t("rec.openInRecord")}
        </button>
      )}
    </Fragment>
  ) : null;


  return (
    <Fragment>
      <div className="menubar" ref={barRef}>
        {(helpDialog || shortcutsOpen) && (
          <Suspense fallback={null}>
            {helpDialog && <HelpDialog kind={helpDialog} host={redlineHost} onClose={() => setHelpDialog(null)} />}
            {shortcutsOpen && <ShortcutsCheatsheetDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />}
          </Suspense>
        )}
        {/*
          ⚠⚠ On macOS these titles are NOT rendered — the same tree is in the
          system menu bar (`nativeMenu.ts`), and showing both would be the two
          menu bars this change exists to remove. The rest of this row stays on
          every platform: Undo/Redo and the view/theme/profile selects are
          CONTROLS, not menus, and macOS has nowhere else to put them.
          ⚠ The condition is the platform, not a setting — see `isMac()`.
        */}
        {!nativeMenuBar &&
          menus.map((menu, menuIdx) => (
          <div key={menu.label} className="menu">
            <button
              className={`menu-title${open === menu.label ? " open" : ""}`}
              aria-haspopup="menu"
              aria-expanded={open === menu.label}
              onClick={() => setOpen((o) => (o === menu.label ? null : menu.label))}
              onMouseEnter={() => open && setOpen(menu.label)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                  e.preventDefault();
                  const dir = e.key === "ArrowRight" ? 1 : -1;
                  const target = menus[(menuIdx + dir + menus.length) % menus.length]!;
                  if (open) setOpen(target.label);
                  const btns = [...(e.currentTarget.closest(".menubar")?.querySelectorAll<HTMLButtonElement>(".menu-title") ?? [])];
                  btns[(menuIdx + dir + btns.length) % btns.length]?.focus();
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setOpen(menu.label);
                }
              }}
            >
              {TOP_MENU_KEYS[menu.label] ? t(TOP_MENU_KEYS[menu.label]!) : menu.label}
            </button>
            {open === menu.label && (
              <div className="menu-dropdown" role="menu">
                {menu.items.map((item, i) => (
                  <Fragment key={`${i}:${item.header ? "h:" : ""}${item.label}`}>
                    {item.separatorBefore && i > 0 && <div className="menu-sep" />}
                    <MenuRow item={item} run={run} locale={locale} />
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        ))}

        <div className="menubar-actions">
          <button
            className="mb-btn"
            onClick={undoActive}
            disabled={!canUndoActive()}
            title={`${undoLabel(undoScope)} (${MOD}+Z)`}
          >
            ↶ {t("menu.undo")}
          </button>
          <button
            className="mb-btn"
            onClick={redoActive}
            disabled={!canRedoActive()}
            title={`${redoLabel(undoScope)} (${MOD}+Shift+Z)`}
          >
            ↷ {t("menu.redo")}
          </button>
          <button
            className="mb-btn"
            onClick={() => bus.emit("commandPalette:open", undefined)}
            title={`Command Palette (${MOD}+K or ${MOD}+Shift+P)`}
          >
            {t("menu.commands")}
          </button>
        </div>

        <span className="menubar-spacer" />
        {!hasTauri() && pwaCanInstall && !pwaInstalled && (
          <div className="menubar-theme">
            <button
              type="button"
              className="mb-btn"
              data-testid="menubar-install-pwa"
              title="Install Amalgative Redline as a standalone app"
              onClick={() => void usePwaStore.getState().promptInstall()}
            >
              Install App
            </button>
          </div>
        )}
        <div className="menubar-theme">
          <NotificationCenterBell />
        </div>
        <div className="menubar-theme">
          <SheetDisplaySelect />
        </div>
        <div className="menubar-theme">
          <ThemeSelect />
        </div>
        <div className="menubar-profile">
          <ProfileSelect />
        </div>
      </div>
      {/* ⚠ Outside `barRef` on purpose: clicking the message also closes an open
          menu, which is what a click anywhere else in the app already does. */}
      {banner && (
        <div
          className="menubar-msgrow"
          role={error ? "alert" : "status"}
          aria-live={error ? "assertive" : "polite"}
        >
          {banner}
        </div>
      )}
      {jobProgress && (
        <div className="menubar-msgrow">
          <div className="job-progress-banner" data-testid="job-progress-banner" role="status">
            <span className="job-progress-label">
              {jobProgress.label}: {jobProgress.detail ?? `${jobProgress.current}/${jobProgress.total}`}
            </span>
            <div className="job-progress-track" aria-hidden="true">
              <div
                className="job-progress-fill"
                style={{
                  width: `${Math.min(100, Math.round((jobProgress.current / Math.max(1, jobProgress.total)) * 100))}%`,
                }}
              />
            </div>
            {jobProgress.cancel ? (
              <button
                type="button"
                className="menubar-error-action"
                data-testid="job-progress-cancel"
                onClick={jobProgress.cancel}
              >
                Cancel
              </button>
            ) : null}
          </div>
        </div>
      )}
      {/* §63.6 — a read-only Huddle document says so for as long as it is one: its OWN row,
          never the dismissible notice, which a click or the next message would clear. */}
      {readOnly && (
        <div className="menubar-msgrow" role="status" aria-live="polite">
          <span className="menubar-error menubar-notice" data-testid="huddle-readonly" data-reason={readOnly.reason} title={readOnly.message}>
            {readOnly.message}
          </span>
        </div>
      )}
      {/* §63.10 — "Bring the final markups into my copy", on the document it concerns. */}
      <Suspense fallback={null}><CarryOfferBar /></Suspense>
    </Fragment>
  );
}

/** Help ▸ Check for Updates… — see the menu item. */
async function checkForUpdatesNow(): Promise<void> {
  const store = useUpdaterStore.getState();
  const notice = (m: string) => useAppStore.getState().setNotice(m);
  if (!store.host.isSupported()) {
    notice("The web version updates itself when you reload the page — the desktop app checks for new builds.");
    return;
  }
  await store.runCheck(Date.now(), useSettingsStore.getState().settings.updates.autoCheck, true);
  const after = useUpdaterStore.getState();
  if (after.stage === "available" || after.stage === "downloading" || after.stage === "ready") {
    bus.emit("updater:open", undefined);
    return;
  }
  notice(explicitResult(after, redlineHost.build.display, DEFAULT_UPDATER_TEXT, sourceOf(after.host)));
}
