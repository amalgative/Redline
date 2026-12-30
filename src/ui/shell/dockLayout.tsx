import { lazy, Suspense, type ReactNode } from "react";
import type { DockviewApi, IDockviewPanelProps } from "dockview-react";
import type { Edge, LayoutSettings } from "../../engine/settings/schema";
import type { PanelId } from "./ShellContext";
const ViewportPanel = lazy(() =>
  import("../panels/ViewportPanel").then((m) => ({ default: m.ViewportPanel })),
);
const ToolsPanel = lazy(() =>
  import("../panels/ToolsPanel").then((m) => ({ default: m.ToolsPanel })),
);
const ActivityBar = lazy(() =>
  import("../panels/ActivityBar").then((m) => ({ default: m.ActivityBar })),
);
const StartScreen = lazy(() =>
  import("../StartScreen").then((m) => ({ default: m.StartScreen })),
);

const PagesPanel = lazy(() => import("../panels/PagesPanel").then((m) => ({ default: m.PagesPanel })));
const BookmarksPanel = lazy(() => import("../panels/BookmarksPanel").then((m) => ({ default: m.BookmarksPanel })));
const LayersPanel = lazy(() => import("../panels/LayersPanel").then((m) => ({ default: m.LayersPanel })));
const FolderPanel = lazy(() => import("../panels/FolderPanel").then((m) => ({ default: m.FolderPanel })));
const AiPanel = lazy(() => import("../panels/AiPanel").then((m) => ({ default: m.AiPanel })));
const MeasurementsPanel = lazy(() => import("../panels/MeasurementsPanel").then((m) => ({ default: m.MeasurementsPanel })));
const PropertiesPanel = lazy(() => import("../panels/PropertiesPanel").then((m) => ({ default: m.PropertiesPanel })));
const TakeoffHangerPanel = lazy(() => import("../panels/TakeoffHangerPanel").then((m) => ({ default: m.TakeoffHangerPanel })));
const StampCollectionPanel = lazy(() => import("../panels/StampCollectionPanel").then((m) => ({ default: m.StampCollectionPanel })));
const HistoryPanel = lazy(() => import("../panels/HistoryPanel").then((m) => ({ default: m.HistoryPanel })));
const FlagsPanel = lazy(() => import("../panels/FlagsPanel").then((m) => ({ default: m.FlagsPanel })));
const SearchPanel = lazy(() => import("../panels/SearchPanel").then((m) => ({ default: m.SearchPanel })));
const SetsPanel = lazy(() => import("../panels/SetsPanel").then((m) => ({ default: m.SetsPanel })));
const RedactionPanel = lazy(() => import("../panels/RedactionPanel").then((m) => ({ default: m.RedactionPanel })));
const LinksPanel = lazy(() => import("../panels/LinksPanel").then((m) => ({ default: m.LinksPanel })));
const FormsPanel = lazy(() => import("../panels/FormsPanel").then((m) => ({ default: m.FormsPanel })));
const SpacesPanel = lazy(() => import("../panels/SpacesPanel").then((m) => ({ default: m.SpacesPanel })));
const SignaturesPanel = lazy(() => import("../panels/SignaturesPanel").then((m) => ({ default: m.SignaturesPanel })));
const PalettesPanel = lazy(() => import("../panels/PalettesPanel").then((m) => ({ default: m.PalettesPanel })));
const VersionPanel = lazy(() => import("../panels/VersionPanel").then((m) => ({ default: m.VersionPanel })));
const StitchingPanel = lazy(() => import("../panels/StitchingPanel").then((m) => ({ default: m.StitchingPanel })));
const CollabPanel = lazy(() => import("../panels/CollabPanel").then((m) => ({ default: m.CollabPanel })));
const Model3DPanel = lazy(() => import("../panels/Model3DPanel").then((m) => ({ default: m.Model3DPanel })));
const AttachmentsPanel = lazy(() => import("../panels/AttachmentsPanel").then((m) => ({ default: m.AttachmentsPanel })));
const PrintProductionPanel = lazy(() => import("../panels/PrintProductionPanel").then((m) => ({ default: m.PrintProductionPanel })));
const FieldMediaPanel = lazy(() => import("../panels/FieldMediaPanel").then((m) => ({ default: m.FieldMediaPanel })));
const ComparePanel = lazy(() => import("../panels/ComparePanel").then((m) => ({ default: m.ComparePanel })));

const lazyPanel = (node: ReactNode, label = "Loading…") => (
  <Suspense fallback={<div style={{ padding: 12, opacity: 0.7 }}>{label}</div>}>{node}</Suspense>
);

/** dockview id of the always-present tool chest side panel. */
export const TOOLS_PANEL_ID = "tools";
/** dockview id of the activity bar (panel launcher rail). */
export const ACTIVITY_PANEL_ID = "activity";
/** dockview id of the flexible center placeholder shown when no document is
 *  open. It absorbs the layout's slack so the fixed-width rails (tool chest,
 *  activity bar) stay pinned to their edges instead of collapsing together. */
export const EMPTY_PANEL_ID = "empty";

/** Left/right dockview drawer panels (built in the next increment). */
export const TOGGLEABLE: Record<PanelId, { title: string; component: string }> = {
  pages: { title: "Pages", component: "pages" },
  bookmarks: { title: "Bookmarks", component: "bookmarks" },
  layers: { title: "Layers", component: "layers" },
  files: { title: "Folder", component: "files" },
  ai: { title: "AI", component: "ai" },
  flags: { title: "Flags", component: "flags" },
  search: { title: "Search", component: "search" },
  sets: { title: "Sets", component: "sets" },
  redaction: { title: "Redaction", component: "redaction" },
  links: { title: "Links", component: "links" },
  forms: { title: "Forms", component: "forms" },
  spaces: { title: "Spaces", component: "spaces" },
  stitching: { title: "Stitching", component: "stitching" },
  collaboration: { title: "Collaboration", component: "collaboration" },
  measurements: { title: "Measurements", component: "measurements" },
  properties: { title: "Properties", component: "properties" },
  toolbox: { title: "Takeoff Hanger", component: "toolbox" },
  "stamp-collection": { title: "Stamp Collection", component: "stamp-collection" },
  "audit-log": { title: "History", component: "audit-log" },
  "version-control": { title: "Version Control", component: "version-control" },
  "3d-model": { title: "Model", component: "3d-model" },
  signatures: { title: "Signatures", component: "signatures" },
  "color-palettes": { title: "Palettes", component: "color-palettes" },
  attachments: { title: "Attachments", component: "attachments" },
  "print-production": { title: "Print Production", component: "print-production" },
  "field-media": { title: "Field Media", component: "field-media" },
  compare: { title: "Compare & Overlay", component: "compare" },
};

// dockview panel component registry. Panels read the Zustand stores directly.
// Each viewport panel is one open document, bound via its `docId` param; closing
// the tab closes the document. (The Markups List is a bottom sheet — see
// BottomSheet.)
export const DOCK_COMPONENTS: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  viewport: (props) => lazyPanel(<ViewportPanel docId={props.params.docId as string} panelApi={props.api} />, "Loading sheet…"),
  tools: (props) => lazyPanel(<ToolsPanel api={props.api} />),
  activity: (props) => lazyPanel(<ActivityBar api={props.api} />),
  pages: (props) => lazyPanel(<PagesPanel api={props.api} />),
  bookmarks: (props) => lazyPanel(<BookmarksPanel api={props.api} />),
  layers: (props) => lazyPanel(<LayersPanel api={props.api} />),
  files: (props) => lazyPanel(<FolderPanel api={props.api} />),
  ai: (props) => lazyPanel(<AiPanel api={props.api} />),
  measurements: (props) => lazyPanel(<MeasurementsPanel api={props.api} />),
  properties: (props) => lazyPanel(<PropertiesPanel api={props.api} />),
  toolbox: (props) => lazyPanel(<TakeoffHangerPanel api={props.api} />),
  "stamp-collection": (props) => lazyPanel(<StampCollectionPanel api={props.api} />),
  flags: (props) => lazyPanel(<FlagsPanel api={props.api} />),
  search: (props) => lazyPanel(<SearchPanel api={props.api} />),
  sets: (props) => lazyPanel(<SetsPanel api={props.api} />),
  redaction: (props) => lazyPanel(<RedactionPanel api={props.api} />),
  links: (props) => lazyPanel(<LinksPanel api={props.api} />),
  forms: (props) => lazyPanel(<FormsPanel api={props.api} />),
  spaces: (props) => lazyPanel(<SpacesPanel api={props.api} />),
  stitching: (props) => lazyPanel(<StitchingPanel api={props.api} />),
  collaboration: () => lazyPanel(<CollabPanel />),
  "audit-log": (props) => lazyPanel(<HistoryPanel api={props.api} />),
  "version-control": (props) => lazyPanel(<VersionPanel api={props.api} />),
  "3d-model": (props) => lazyPanel(<Model3DPanel api={props.api} />, "Loading 3D viewer…"),
  signatures: (props) => lazyPanel(<SignaturesPanel api={props.api} />),
  "color-palettes": (props) => lazyPanel(<PalettesPanel api={props.api} />),
  attachments: (props) => lazyPanel(<AttachmentsPanel api={props.api} />),
  "print-production": (props) => lazyPanel(<PrintProductionPanel api={props.api} />),
  "field-media": (props) => lazyPanel(<FieldMediaPanel api={props.api} />),
  compare: (props) => lazyPanel(<ComparePanel api={props.api} />),
  empty: () => lazyPanel(<StartScreen />, ""),
};

// Grip "tab" for chrome panels — no title/close, just a short full-width drag
// handle (a 2×3 dot grid).
export const GripTab = () => (
  <div className="grip-tab" title="Drag to move">
    <svg width="16" height="7" viewBox="0 0 16 7" aria-hidden="true">
      <g fill="currentColor">
        <circle cx="3" cy="2" r="1" />
        <circle cx="8" cy="2" r="1" />
        <circle cx="13" cy="2" r="1" />
        <circle cx="3" cy="5" r="1" />
        <circle cx="8" cy="5" r="1" />
        <circle cx="13" cy="5" r="1" />
      </g>
    </svg>
  </div>
);

// Headerless "tab" for the center placeholder — its group's header row is
// collapsed via CSS (:has(.blank-tab)), so the watermark shows no chrome.
export const BlankTab = () => <div className="blank-tab" />;

/**
 * dockview's OWN watermark — the frame it paints when a group has no panel at
 * all. ⚠ Not the start screen: the placeholder PANEL renders `StartScreen`, and
 * this is the rarer state underneath it. Left as a line of text on purpose —
 * two full start screens on screen at once is worse than one plus a caption.
 */
export const Watermark = () => (
  <div className="viewport-empty">Open a PDF to begin (File ▸ Open)</div>
);

export const docIdOfPanel = (p: { params?: Record<string, unknown> } | undefined): string | null => {
  const id = p?.params?.docId;
  return typeof id === "string" ? id : null;
};

export const isViewPanel = (p: { params?: Record<string, unknown> }) => docIdOfPanel(p) !== null;

const RAIL_WIDTH = 28; // fixed rail thickness (px, before interface-size scale)

type DvDirection = "left" | "right" | "above" | "below";
const isHorizontalEdge = (e: Edge) => e === "top" || e === "bottom";
/** Map a settings edge to a dockview dock direction. */
const dirOf = (e: Edge): DvDirection =>
  e === "top" ? "above" : e === "bottom" ? "below" : e;
/** The direction from an edge toward the center (where the document sits). */
const innerDir = (e: Edge): DvDirection =>
  e === "left" ? "right" : e === "right" ? "left" : e === "top" ? "below" : "above";

/**
 * Add a fixed-thickness chrome rail (tool chest or activity bar) with a grip
 * "tab" as its only header, pinned to `edge`. Equal min/max on the cross axis →
 * dockview shows no resize sash; useRail refines the exact size + orientation
 * once mounted (a horizontal strip when docked top/bottom).
 */
function addRailPanel(
  api: DockviewApi,
  opts: { id: string; component: string; title: string; uiScale: number },
  edge: Edge,
) {
  const w = Math.round(RAIL_WIDTH * opts.uiScale);
  const horizontal = isHorizontalEdge(edge);
  api.addPanel({
    id: opts.id,
    component: opts.component,
    tabComponent: "grip",
    title: opts.title,
    ...(horizontal ? { minimumHeight: w, maximumHeight: w } : { minimumWidth: w, maximumWidth: w }),
    position: { direction: dirOf(edge) },
  });
  api.getPanel(opts.id)?.api.setSize(horizontal ? { height: w } : { width: w });
}

/** Activity bar, pinned to its configured edge (settings.layout.activityBar). */
export function addActivityPanel(api: DockviewApi, uiScale: number, edge: Edge) {
  addRailPanel(api, { id: ACTIVITY_PANEL_ID, component: "activity", title: "Activity", uiScale }, edge);
}

/** Tool chest, pinned to its configured edge (settings.layout.toolbar). */
export function addToolsPanel(api: DockviewApi, uiScale: number, edge: Edge) {
  addRailPanel(api, { id: TOOLS_PANEL_ID, component: "tools", title: "Tools", uiScale }, edge);
}

const EDGES: Edge[] = ["left", "right", "top", "bottom"];
const railOnSide = (layout: LayoutSettings, edge: Edge): string | null =>
  layout.activityBar === edge ? ACTIVITY_PANEL_ID : layout.toolbar === edge ? TOOLS_PANEL_ID : null;

/** The dockable drawer panel ids (Pages/Bookmarks/Layers). */
export const DRAWER_IDS = Object.keys(TOGGLEABLE) as PanelId[];

/**
 * Where a new document view (or the empty placeholder) docks: as a tab beside
 * existing views, else toward the center. With no view open, dock just INSIDE
 * the innermost chrome on the way to center: an open drawer sits inside its rail,
 * so reference the drawer if one is open (keeps it pinned to its edge — otherwise
 * inserting beside the rail shoves the drawer inward); else the first rail found.
 */
export function docAreaPosition(api: DockviewApi, layout: LayoutSettings) {
  const firstView = api.panels.find(isViewPanel);
  if (firstView) return { referencePanel: firstView.id, direction: "within" as const };
  const openDrawer = DRAWER_IDS.find((id) => api.getPanel(id));
  if (openDrawer) return { referencePanel: openDrawer, direction: innerDir(layout.drawers) };
  for (const edge of EDGES) {
    const rail = railOnSide(layout, edge);
    if (rail && api.getPanel(rail)) return { referencePanel: rail, direction: innerDir(edge) };
  }
  return undefined;
}

/**
 * Where a drawer (Pages/Bookmarks/Layers) docks: just INSIDE its configured edge,
 * i.e. between the document and that edge (VS Code style). Falls back to that
 * edge's rail, else the absolute edge.
 */
function drawerPosition(api: DockviewApi, layout: LayoutSettings) {
  const edge = layout.drawers;
  const firstView = api.panels.find(isViewPanel);
  if (firstView) return { referencePanel: firstView.id, direction: dirOf(edge) };
  const rail = railOnSide(layout, edge);
  if (rail && api.getPanel(rail)) return { referencePanel: rail, direction: innerDir(edge) };
  return { direction: dirOf(edge) };
}

/** Default drawer width (px, pre-ui-scale) per panel. The Layers rows pack many
 *  controls (eye/lock/print/active/color/↑↓✕), so they need more room for the
 *  layer name to be visible; Pages/Bookmarks are comfortable narrower. */
const DRAWER_WIDTH: Record<PanelId, number> = {
  // Unified Collaboration (Huddles + Plan Room + Server): needs room for folder tree rows.
  collaboration: 300,
  // Forms rows carry name + type + value + flags, so they need Layers-like room.
  forms: 280,
  pages: 180,
  bookmarks: 180,
  layers: 260,
  files: 220,
  ai: 280,
  flags: 220,
  search: 280,
  sets: 260,
  redaction: 250,
  links: 260,
  spaces: 250,
  stitching: 270,
  measurements: 240,
  properties: 250,
  toolbox: 240,
  "stamp-collection": 240,
  "audit-log": 220,
  // Version rows carry a version, a message and tag badges on one line.
  "version-control": 260,
  // Signature rows are a stacked key/value block, not a single line.
  signatures: 280,
  // §H10.2 — the viewport is the content, and a narrow one crops the model left
  // and right rather than showing less of it (`camera.ts`'s aspect term).
  "3d-model": 300,
  // A palette row is a name + two buttons above a wrapping swatch grid; the
  // line-style and hatch inventories below it carry a 64 px preview + a label.
  "color-palettes": 250,
  attachments: 280,
  "print-production": 310,
  "field-media": 300,
  compare: 310,
};

/** Add a drawer panel (Pages/Bookmarks/Layers) at its configured edge. */
export function addDrawerPanel(
  api: DockviewApi,
  id: PanelId,
  layout: LayoutSettings,
  uiScale: number,
) {
  const { title, component } = TOGGLEABLE[id];
  const pos = drawerPosition(api, layout);
  api.addPanel({ id, component, tabComponent: "grip", title, minimumWidth: 120, position: pos });
  api.getPanel(id)?.api.setSize({ width: Math.round(DRAWER_WIDTH[id] * uiScale) });
}

/**
 * Add the flexible center placeholder (watermark) in the document area, so the
 * fixed-width rails keep their edges when no document is open. Docks where a
 * document view would (docAreaPosition), i.e. just inside any open drawer / the
 * rails. No-op if it's already present or a document view exists.
 *
 * Removing the last view frees its space to the adjacent drawer (dockview splits
 * it proportionally), leaving the drawer oversized; after docking the
 * placeholder, restore open drawers to their default width so the placeholder
 * absorbs the slack instead.
 */
export function addEmptyPanel(api: DockviewApi, layout: LayoutSettings, uiScale: number) {
  if (api.getPanel(EMPTY_PANEL_ID) || api.panels.some(isViewPanel)) return;
  const pos = docAreaPosition(api, layout);
  api.addPanel({
    id: EMPTY_PANEL_ID,
    component: "empty",
    tabComponent: "blank",
    title: "",
    ...(pos ? { position: pos } : {}),
  });
  for (const id of DRAWER_IDS) {
    if (api.getPanel(id)) api.getPanel(id)!.api.setSize({ width: Math.round(DRAWER_WIDTH[id] * uiScale) });
  }
}
