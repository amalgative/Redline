import { lazy, Suspense } from "react";
import type { DockviewApi, IDockviewPanelProps } from "dockview-react";
import type { Edge, LayoutSettings } from "../../engine/settings/schema";
import type { PanelId } from "./ShellContext";
import { ViewportPanel } from "../panels/ViewportPanel";
import { ToolsPanel } from "../panels/ToolsPanel";
import { ActivityBar } from "../panels/ActivityBar";
import { PagesPanel } from "../panels/PagesPanel";
import { BookmarksPanel } from "../panels/BookmarksPanel";
import { LayersPanel } from "../panels/LayersPanel";
import { FolderPanel } from "../panels/FolderPanel";
import { AiPanel } from "../panels/AiPanel";
import { MeasurementsPanel } from "../panels/MeasurementsPanel";
import { PropertiesPanel } from "../panels/PropertiesPanel";
import { TakeoffHangerPanel } from "../panels/TakeoffHangerPanel";
import { StampCollectionPanel } from "../panels/StampCollectionPanel";
import { HistoryPanel } from "../panels/HistoryPanel";
import { FlagsPanel } from "../panels/FlagsPanel";
import { SearchPanel } from "../panels/SearchPanel";
import { SetsPanel } from "../panels/SetsPanel";
import { RedactionPanel } from "../panels/RedactionPanel";
import { LinksPanel } from "../panels/LinksPanel";
import { FormsPanel } from "../panels/FormsPanel";
import { SpacesPanel } from "../panels/SpacesPanel";
import { SignaturesPanel } from "../panels/SignaturesPanel";
import { PalettesPanel } from "../panels/PalettesPanel";
import { VersionPanel } from "../panels/VersionPanel";
import { StitchingPanel } from "../panels/StitchingPanel";
import { CollabPanel } from "../panels/CollabPanel";
import { PlanroomPanel } from "../panels/PlanroomPanel";
import { StartScreen } from "../StartScreen";

const Model3DPanel = lazy(() => import("../panels/Model3DPanel").then((m) => ({ default: m.Model3DPanel })));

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
  collaboration: { title: "Huddles", component: "collaboration" },
  planroom: { title: "Plan Room", component: "planroom" },
  measurements: { title: "Measurements", component: "measurements" },
  properties: { title: "Properties", component: "properties" },
  toolbox: { title: "Takeoff Hanger", component: "toolbox" },
  "stamp-collection": { title: "Stamp Collection", component: "stamp-collection" },
  "audit-log": { title: "History", component: "audit-log" },
  "version-control": { title: "Version Control", component: "version-control" },
  "3d-model": { title: "Model", component: "3d-model" },
  signatures: { title: "Signatures", component: "signatures" },
  "color-palettes": { title: "Palettes", component: "color-palettes" },
};

// dockview panel component registry. Panels read the Zustand stores directly.
// Each viewport panel is one open document, bound via its `docId` param; closing
// the tab closes the document. (The Markups List is a bottom sheet — see
// BottomSheet.)
export const DOCK_COMPONENTS: Record<string, React.FunctionComponent<IDockviewPanelProps>> = {
  viewport: (props) => <ViewportPanel docId={props.params.docId as string} />,
  tools: (props) => <ToolsPanel api={props.api} />,
  activity: (props) => <ActivityBar api={props.api} />,
  pages: (props) => <PagesPanel api={props.api} />,
  bookmarks: (props) => <BookmarksPanel api={props.api} />,
  layers: (props) => <LayersPanel api={props.api} />,
  files: (props) => <FolderPanel api={props.api} />,
  ai: (props) => <AiPanel api={props.api} />,
  measurements: (props) => <MeasurementsPanel api={props.api} />,
  properties: (props) => <PropertiesPanel api={props.api} />,
  toolbox: (props) => <TakeoffHangerPanel api={props.api} />,
  "stamp-collection": (props) => <StampCollectionPanel api={props.api} />,
  flags: (props) => <FlagsPanel api={props.api} />,
  search: (props) => <SearchPanel api={props.api} />,
  sets: (props) => <SetsPanel api={props.api} />,
  redaction: (props) => <RedactionPanel api={props.api} />,
  links: (props) => <LinksPanel api={props.api} />,
  forms: (props) => <FormsPanel api={props.api} />,
  spaces: (props) => <SpacesPanel api={props.api} />,
  stitching: (props) => <StitchingPanel api={props.api} />,
  collaboration: () => <CollabPanel />,
  planroom: () => <PlanroomPanel />,
  "audit-log": (props) => <HistoryPanel api={props.api} />,
  "version-control": (props) => <VersionPanel api={props.api} />,
  "3d-model": (props) => (
    <Suspense fallback={<div style={{ padding: 12, opacity: 0.7 }}>Loading 3D viewer…</div>}>
      <Model3DPanel api={props.api} />
    </Suspense>
  ),
  signatures: (props) => <SignaturesPanel api={props.api} />,
  "color-palettes": (props) => <PalettesPanel api={props.api} />,
  empty: () => <StartScreen />,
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
  // §H12 — the rooms list plus a peer roster; narrower than Layers, wider than Pages.
  collaboration: 260,
  // §64 — a folder tree whose file rows carry a version, a check-out line and buttons.
  planroom: 300,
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
