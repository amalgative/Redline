import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { useT } from "../useT";
import {
  AmbientLight,
  Box3,
  BoxGeometry,
  BoxHelper,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  GridHelper,
  Group,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  LineSegments,
  Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  /* ⚠ A VALUE import, not `type Object3D`. `indexNodes` below filters
     GLTFLoader's `associations` map — whose keys are Object3Ds, Materials AND
     Textures — with an `instanceof`, and a type-only import erases at compile
     time and would leave `Object3D is not defined` at runtime. */
  Object3D,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  Raycaster,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { useDockOrientation } from "./useDockOrientation";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { Select } from "../common/Select";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import { extractBimRooms } from "../../engine/model3d/roomLink";
import {
  buildLinked2D3DRfiPinPayload,
  computeStoreySectionBox,
  match2DSpaceTo3DStorey,
} from "../../engine/model3d/storeySectionSync";
import { buildClashPunchReportPdf, projectClashesTo2DPunchMarkups } from "../../engine/model3d/clashReport";
import { getDocPdfBytes } from "../../state/model3dActions";
import { useDocumentsStore } from "../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { AddMarkupCommand, AddMarkupsCommand, DeleteMarkupsCommand, ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import { history } from "../../engine/commands/history";
import { markupBounds, newId, type CalloutMarkup, type ImageMarkup } from "../../engine/scene/markup";
import { currentAuthor } from "../../state/authorStore";
import { mergeEstimatingColumns } from "../../engine/scene/estimating";
import { useSettingsStore } from "../../state/settingsStore";
import { sendHuddleChat, currentHuddleSession, useHuddleStore } from "../huddleSession";
import { sendPlanroomChat, currentPlanroomSession, usePlanroomStore } from "../planroomSession";
import { buildCollabHandoffUrls } from "../../engine/interop/collabHandoff";
import {
  DEFAULT_SECTION_STATE,
  applySectionPreset,
  formatBoxDimensions,
  formatDistance3D,
  formatSectionCutCoord,
  measurePoints3D,
  orthoFrustumForDistance,
  sectionBoxPlanes,
  type Model3DPin,
  type Model3DSheetLink,
  type Point3,
  type ProjectionMode,
  type SavedViewpoint,
  type SectionPresetId,
  type SectionState,
} from "../../engine/model3d/section";
import { groupBimProperties, summarizeBimCalloutText } from "../../engine/model3d/inspector";
import { buildTakeoffMarkupsFromBim, extractBimTakeoffItems } from "../../engine/model3d/bimTakeoff";
import { useModel3DStore } from "../../state/model3dStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { bus } from "../../ipc/bus";
import { describe3DContent, find3DAnnotations, type Model3DAnnotation } from "../../engine/documents/model3d";
import { findEmbeddedModels, type EmbeddedModel } from "../../engine/model3d/embedded";
import { classifyModel, create3DPdf, defaultPlacement, embed3DContent, type Embed3DPlacement } from "../../engine/model3d/embed";
import { find3DWindows, model3DWindowMarkups } from "../../engine/model3d/window";
import { describeGltf, readGltf } from "../../engine/model3d/gltf";
import { describeIfc, IFC_NO_GEOMETRY, looksLikeIfc, readIfc } from "../../engine/model3d/ifc";
import { type IfcMeshPart, type IfcStoreyInfo } from "../../engine/model3d/ifcGeometry";
import { extractIfcMeshesAsync } from "../../engine/model3d/ifcGeometryWorker";
import {
  looksLikeAmbd,
  readAmbd,
  type AmbdCdSheetSummary,
  type AmbdSectionViewSummary,
  type AmbdWorksetSummary,
} from "../../engine/model3d/ambd";
import { projectSectionCutTo2D, type SectionCutAxis } from "../../engine/model3d/sectionProjection";
import {
  buildAmbdDiffColorMap,
  buildPinsFromAmbdDiff,
  diffAmbdModels,
  mergeAmbdDiffMeshes,
  type AmbdDiffFilter,
  type AmbdDiffResult,
} from "../../engine/model3d/ambdDiff";
import { exportPinsToBcf3Json, exportPinsToBcfZip, importPinsFromBcfFile, orbitFromCameraDirection } from "../../engine/model3d/bcf";
import { bcfPinsToPunchMarkups, punchAndRfiToBcfPins } from "../../engine/model3d/bcfPunchBridge";
import { collectPunchItems } from "../../engine/flags/punchList";
import { useRfiLogStore } from "../../state/rfiLogStore";
import { map2DPointTo3DTarget } from "../../engine/model3d/sheetSync2d";
import {
  ALL_CLASH_PAIRS,
  clashesToPins,
  groupBimClashes,
  runBimClashCheck,
  type BimClash,
  type ClashPairKey,
  type ClashStatus,
} from "../../engine/model3d/clashCheck";
import {
  buildDraftQuantityLinks,
  readScheduleStatusDocument,
  resolveNode4DColors,
  scheduleDateRange,
  type ScheduleStatusDocument,
} from "../../engine/interop/draftBimInterop";
import { buildDraftHandoffUrls } from "../../engine/interop/draftPickups";
import { sequenceSnapshotTo4DStatusDoc } from "../../engine/interop/sequencePunchSync";
import { readSequenceSheet } from "../../ipc/sequenceClient";
import { loadStoredSequenceTarget, tokenForSequenceServer } from "../SendToSequenceDialog";
import { pickOpenFileWithHandle } from "../../ipc/browserFiles";
import { hasTauri, openSuiteUrl, pickAnyFile, pickSaveAnyFile, readFileBytes, statFile, writeFileBytes } from "../../ipc/commands";
import {
  deleteOfflineModel,
  listOfflineModels,
  loadOfflineModelBytes,
  saveOfflineModel,
  type OfflineModelEntry,
} from "../../engine/pwa/offlineModelCache";
import { flattenNodes, type BimNode } from "../../engine/model3d/tree";
import {
  PHI_EPSILON,
  fitBox,
  orbitDrag,
  orbitOfFit,
  orbitPosition,
  orbitZoom,
  pointerToNdc,
  type Box3 as EngineBox3,
  type Orbit,
} from "../../engine/model3d/camera";

/**
 * **Model view — `spec_hard.md` §H10.2, built.**
 *
 * ## ⚠⚠⚠ THIS CANVAS IS NOT IN THE THREE-CANVAS STACK, AND MUST NEVER BE
 *
 * `plan.md` A5 fixes those three to **raster / markup / interaction**, and
 * §H10.2 is explicit about why a fourth WebGL one cannot join them: *"a WebGL
 * context inside that stack would fight the 2D compositor."* So this is a
 * **separate `<canvas>` in its own dock panel**, three.js owns it end to end,
 * and the engine's only contribution is the annotation's page-space rect —
 * **PDF points, Y-up** per `plan.md` §3.2, with the flip staying in the
 * viewport transform as everywhere else. Nothing here touches `CanvasStack`.
 *
 * ## ⚠⚠ What renders and what does not — §H10.1's table, on screen
 *
 * | content | what this panel does |
 * |---|---|
 * | **glTF / GLB** | renders it, and trees it from node `extras` |
 * | **IFC** | **trees it from the spatial hierarchy and property sets — NO geometry** |
 * | **PRC / U3D** | lists it, says it is kept intact and not rendered |
 *
 * ⚠⚠ **Refusing to fake the PRC row is the design.** §H10.1: a viewport showing
 * a grey box where a Revit model should be *"would be the exact Flag mistake —
 * built from a roadmap line, marked done, half shipped — repeated at ten times
 * the cost."* A U3D annotation therefore gets a ROW and a sentence, never a
 * viewport. §H10.3 says the same about the tree: *"not a blank panel."*
 *
 * ## ⚠ Deliberate gaps, stated rather than left silent
 *
 * - **`Feature_list.md:354`** (*"Adds 3D content to an existing PDF and enables
 *   resizing and moving existing 3D model windows"*) — **CLOSED, 2026-09-19.**
 *   The resize/move half is `src/engine/model3d/window.ts`, which mints a
 *   `model3d` proxy markup on the PAGE canvas and writes a moved `/Rect` back.
 *   The ADD half is this panel's *Add to PDF…*, which arms drag-to-place on
 *   the sheet (`snapshotregion`) with a one-click *Place at default size*
 *   fallback, embedding via `src/engine/model3d/embed.ts`.
 * - **`Feature_list.md:420`** (*"3D PDF files can be created from U3D and IFC"*)
 *   — **CLOSED FOR U3D; the IFC half is REFUSED, not owed.** With no document
 *   open the same button reads *New 3D PDF…* and `create3DPdf` builds one.
 *   ⚠⚠ An IFC cannot become a 3D PDF: ISO 32000 defines only PRC and U3D as 3D
 *   payloads, so it would mean converting IFC geometry to U3D — §H10.1a's
 *   multi-month CSG-boolean reader **plus** a U3D encoder nothing here has.
 *   `IFC_NO_3D_PDF` is that sentence and the panel shows it verbatim.
 * - **`Feature_list.md:205`** (the IFC/Revit BIM tree) — **closed for the IFC
 *   half.** `engine/model3d/ifc.ts` walks project → site → building → storey →
 *   element and reads `IfcPropertySet` / `IfcElementQuantity`, and it fills
 *   **this same tree**, which §H10.3 asks for (*"driven by whatever we could
 *   actually parse — IFC property sets or glTF extras"*). ⚠ The `.rvt` half
 *   stays owed and always will: §H10.5 rules out Revit's proprietary format.
 * - ⚠⚠ **An IFC gets NO VIEWPORT, and that is §H10.1a's ruling, not a gap in
 *   the plumbing.** Route 1 of its four is *"own metadata parser, no IFC
 *   geometry"*, because a door is an `IfcOpeningElement` SUBTRACTED from a wall
 *   and drawing solid walls with no openings is *"worse than rendering
 *   nothing"*. The panel says that sentence out loud rather than leaving an
 *   empty rectangle that reads as a failed load.
 *
 * ## ⚠⚠ §44.2's OTHER DIRECTION — canvas→tree picking, and it is glTF ONLY
 *
 * Clicking a mesh in the viewport selects that node's row in the tree and
 * scrolls it into view (`onCanvasPick` below). It is a **raycast**, three.js's
 * own, against the loaded scene — not hit-testing we invented.
 *
 * ⚠⚠⚠ **IT APPLIES TO THE glTF PATH AND NOTHING ELSE, BY CONSTRUCTION.** An IFC
 * gets **no viewport at all** — `load()` CLEARS the canvas for one, because
 * §H10.1a rules out IFC geometry — so on an IFC there is not one triangle to
 * cast a ray at. `onCanvasPick` therefore returns early on `kind !== "gltf"`,
 * and that guard is deliberate rather than defensive: without it, clicking the
 * blank canvas beside an IFC tree would silently CLEAR a row the user had
 * selected, which is a picking gesture appearing to work on a path that has
 * nothing to pick. **Do not read §44.2 as closed for IFC.** Making it true
 * there needs IFC geometry, which is §H10.1a's multi-month CSG half.
 *
 * ⚠ **Picking does NOT move the camera, and that is the point of it being a
 * separate verb from {@link ModelView.frame}.** You clicked at that place on
 * screen; flying the camera would move the thing you were pointing at out from
 * under the cursor. §44's own text asks for exactly this and no more: *"query
 * its object ID, add it to `selectedNodeIds`, expand the matching tree nodes in
 * the sidebar panel, and scroll the tree row into view."* Framing is the
 * TREE→canvas direction's job.
 *
 * ⚠ **"Expand the matching tree nodes" has nothing to do here**: `flattenNodes`
 * renders every level at once and there is no collapsed state to expand. The
 * scroll is the part of that sentence which is real.
 *
 * ⚠ **A miss is a real outcome.** A ray that hits nothing clears the selection,
 * rather than leaving the previous row lit — a row that stays selected after you
 * deliberately clicked empty space is indistinguishable from a pick that never
 * ran.
 */
export function Model3DPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);

  /** What the open document carries. Re-read whenever its bytes change. */
  const [models, setModels] = useState<EmbeddedModel[]>([]);
  const [refused, setRefused] = useState<Model3DAnnotation[]>([]);
  const [scanned, setScanned] = useState(false);

  /**
   * What is currently open, from EITHER reader.
   *
   * ⚠⚠ One state, not two. `kind` is the only thing downstream branches on —
   * the tree, the properties and the row menu are identical either way, and a
   * second `activeIfc` beside this one is how two trees get built by accident.
   */
  const [active, setActive] = useState<{
    label: string;
    kind: "gltf" | "ifc" | "ambd";
    hasGeometry: boolean;
    /** The one-line description under the header. */
    line: string;
    roots: BimNode[];
    storeys: IfcStoreyInfo[];
    unitLabel?: string;
    /** The honest-degrade sentence, when the source has one. */
    note: string | null;
    /** Non-fatal problems the reader found, for the line beneath. */
    warnings: string[];
    cdSheets?: AmbdCdSheetSummary[];
    worksets?: AmbdWorksetSummary[];
    sectionViews?: AmbdSectionViewSummary[];
    specItemCount?: number;
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [treeFilter, setTreeFilter] = useState("");
  const [propsFilter, setPropsFilter] = useState("");
  const [sectionOpen, setSectionOpen] = useState(false);
  const [section, setSection] = useState<SectionState>(DEFAULT_SECTION_STATE);
  const [bcfVersion, setBcfVersion] = useState<"2.1" | "3.0" | "3.0-json">("2.1");
  const [sync2dEnabled, setSync2dEnabled] = useState(true);
  const [lastClashes, setLastClashes] = useState<BimClash[]>([]);
  const [clashFilter, setClashFilter] = useState<"all" | ClashStatus>("all");
  const [clashGroupsOpen, setClashGroupsOpen] = useState(true);
  const [clashStatuses, setClashStatuses] = useState<Record<string, ClashStatus>>({});
  const [clashClearanceMm, setClashClearanceMm] = useState(-5);
  const [clashPairs, setClashPairs] = useState<ClashPairKey[]>([...ALL_CLASH_PAIRS]);
  const [cutAxis, setCutAxis] = useState<SectionCutAxis>("y");
  const lastSectionCutIdsRef = useRef<string[]>([]);
  const [projection, setProjection] = useState<ProjectionMode>("perspective");
  const [measureActive, setMeasureActive] = useState(false);
  const [measurePts, setMeasurePts] = useState<Point3[]>([]);
  const [modelDims, setModelDims] = useState<string | null>(null);
  const [viewpoints, setViewpoints] = useState<SavedViewpoint[]>([]);
  const [activeViewpointId, setActiveViewpointId] = useState<string | undefined>(undefined);
  const [sheetLinks, setSheetLinks] = useState<Model3DSheetLink[]>([]);
  const [pins, setPins] = useState<Model3DPin[]>([]);
  const [pinMode, setPinMode] = useState(false);
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [pinPriorityFilter, setPinPriorityFilter] = useState<string>("all");
  const [editingPinAssigneeId, setEditingPinAssigneeId] = useState<string | null>(null);
  const [pinAssigneeDraft, setPinAssigneeDraft] = useState("");
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set());
  const [isolatedIds, setIsolatedIds] = useState<Set<string> | null>(null);
  const [activeMepFilter, setActiveMepFilter] = useState<string | null>(null);
  const [mepLegendOpen, setMepLegendOpen] = useState(false);
  const [xray, setXray] = useState(false);
  const [gridVisible, setGridVisible] = useState(false);
  const [gizmoAngles, setGizmoAngles] = useState<{ theta: number; phi: number }>({ theta: Math.PI / 4, phi: Math.PI / 3 });
  const [projectedPins, setProjectedPins] = useState<{ pin: Model3DPin; index: number; x: number; y: number }[]>([]);
  const [storeyCutId, setStoreyCutId] = useState("");
  const [schedDoc, setSchedDoc] = useState<ScheduleStatusDocument | null>(null);
  const [schedDates, setSchedDates] = useState<string[]>([]);
  const [schedIdx, setSchedIdx] = useState(0);

  const activeDocIdRef = useRef<string | null>(activeDocId);
  activeDocIdRef.current = activeDocId;
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const projectionRef = useRef(projection);
  projectionRef.current = projection;
  const viewpointsRef = useRef(viewpoints);
  viewpointsRef.current = viewpoints;
  const sheetLinksRef = useRef(sheetLinks);
  sheetLinksRef.current = sheetLinks;
  const pinsRef = useRef(pins);
  pinsRef.current = pins;
  const pinModeRef = useRef(pinMode);
  pinModeRef.current = pinMode;
  const measureActiveRef = useRef(measureActive);
  measureActiveRef.current = measureActive;
  const hiddenIdsRef = useRef(hiddenIds);
  hiddenIdsRef.current = hiddenIds;
  const isolatedIdsRef = useRef(isolatedIds);
  isolatedIdsRef.current = isolatedIds;
  const xrayRef = useRef(xray);
  xrayRef.current = xray;

  const clashStatusesRef = useRef(clashStatuses);
  clashStatusesRef.current = clashStatuses;

  const persistEntry = useCallback(
    (
      label: string | undefined,
      patch: Partial<{
        viewpoints: SavedViewpoint[];
        section: SectionState;
        projection: ProjectionMode;
        sheetLinks: Model3DSheetLink[];
        pins: Model3DPin[];
        clashStatuses: Record<string, ClashStatus>;
      }>,
    ) => {
      const docId = activeDocIdRef.current;
      if (!docId || !label) return;
      useModel3DStore.getState().setModelEntry(docId, label, {
        viewpoints: patch.viewpoints ?? viewpointsRef.current,
        section: patch.section ?? sectionRef.current,
        projection: patch.projection ?? projectionRef.current,
        sheetLinks: patch.sheetLinks ?? sheetLinksRef.current,
        pins: patch.pins ?? pinsRef.current,
        clashStatuses: patch.clashStatuses ?? clashStatusesRef.current,
      });
    },
    [],
  );

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<ModelView | null>(null);
  const treeRef = useRef<HTMLUListElement>(null);

  /**
   * ⚠⚠ The pick handler reaches `ModelView` through a REF, and that is not
   * ceremony. The view is constructed once, in an effect with `[]` deps, so a
   * handler passed straight to the constructor would close over the FIRST
   * render's `active` for ever — and `active` is precisely what the glTF-only
   * guard reads. Read through a ref, it is always the current one.
   */
  const pickRef = useRef<(clientX: number, clientY: number, id: string | null) => void>(() => {});
  const syncOverlayRef = useRef<() => void>(() => {});
  const activeRef = useRef<typeof active>(null);
  /** The node whose row the next render should scroll to, consumed once. */
  const scrollTargetRef = useRef<string | null>(null);
  const [scrollNonce, setScrollNonce] = useState(0);

  /* ── what is in the document ───────────────────────────────────────────── */

  const scan = useCallback(async (docId: string | null) => {
    setScanned(false);
    if (!docId) {
      setModels([]);
      setRefused([]);
      setScanned(true);
      return;
    }
    const rt = docRegistry.get(docId);
    if (!rt) {
      setModels([]);
      setRefused([]);
      setScanned(true);
      return;
    }
    /* ⚠ `.slice(0)` on each, and a SEPARATE copy per reader. Both hand the
       buffer to pdf-lib, which is entitled to keep a reference; the document's
       own bytes must not be aliased, and the two must not share one either. */
    const [embedded, annotations] = await Promise.all([
      findEmbeddedModels(rt.pdfBytes.slice(0)).catch(() => [] as EmbeddedModel[]),
      find3DAnnotations(rt.pdfBytes.slice(0)).catch(() => [] as Model3DAnnotation[]),
    ]);
    setModels(embedded);
    setRefused(annotations);
    setScanned(true);
  }, []);

  useEffect(() => {
    void scan(activeDocId);
  }, [activeDocId, scan]);

  useEffect(
    () =>
      bus.on("document:bytesChanged", (e) => {
        if (e.docId === activeDocId) void scan(activeDocId);
      }),
    [activeDocId, scan],
  );

  /* ── the viewport ──────────────────────────────────────────────────────── */

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let view: ModelView | null = null;
    try {
      view = new ModelView(
        canvas,
        (clientX, clientY, id) => pickRef.current(clientX, clientY, id),
        () => syncOverlayRef.current(),
      );
    } catch (e) {
      // ⚠ A machine with no WebGL is a real user, not an error path. Say so
      // rather than leaving a blank rectangle that looks like a failed load.
      setProblem(`3D cannot be drawn here: ${(e as Error)?.message ?? "WebGL is unavailable"}`);
      return;
    }
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view?.dispose();
    };
  }, []);

  const load = useCallback(async (label: string, bytes: Uint8Array) => {
    setProblem(null);
    setStatus(null);
    setSelected(null);
    setTreeFilter("");
    setActive(null);
    setMeasurePts([]);
    setHiddenIds(new Set());
    setIsolatedIds(null);
    setActiveMepFilter(null);
    setXray(false);
    setGridVisible(false);
    viewRef.current?.setGridVisible(false);
    setStoreyCutId("");
    setSchedDoc(null);
    setSchedDates([]);
    setSchedIdx(0);
    activeAmbdBytesRef.current = null;
    activeRawBytesRef.current = bytes;
    baseAmbdPartsRef.current = [];
    setAmbdDiff(null);
    setAmbdDiffFilter("all");
    viewRef.current?.applyNodeColors(null);
    viewRef.current?.setMeasurePoints([]);
    const persisted = useModel3DStore.getState().entryOf(activeDocIdRef.current, label);
    setSection(persisted.section);
    setProjection(persisted.projection);
    setModelDims(null);
    setViewpoints(persisted.viewpoints);
    setSheetLinks(persisted.sheetLinks ?? []);
    const nextPins = persisted.pins ?? [];
    setPins(nextPins);
    setSelectedPinId(nextPins[0]?.id ?? null);
    setClashStatuses(persisted.clashStatuses ?? {});
    setPinMode(false);

    if (looksLikeAmbd(bytes, label)) {
      const read = readAmbd(bytes);
      if (!read.ok) {
        setProblem(`${label}: ${read.reason}`);
        viewRef.current?.clear();
        return;
      }
      activeAmbdBytesRef.current = bytes;
      baseAmbdPartsRef.current = read.parts;
      if (read.parts.length > 0 && viewRef.current) {
        viewRef.current.loadMeshes(read.parts);
        viewRef.current.setProjection(persisted.projection);
        viewRef.current.setSectionState(persisted.section);
        viewRef.current.setPins(nextPins, nextPins[0]?.id ?? null);
        const mbox = viewRef.current.getModelBox();
        setModelDims(mbox ? formatBoxDimensions(mbox) : null);
        if (activeDocId) {
          useModel3DStore.getState().setActiveRooms(activeDocId, extractBimRooms(viewRef.current.getMeshParts(), read.roots, read.storeys));
          useModel3DStore.getState().setActiveRoots(activeDocId, read.roots);
        }
        setActive({
          label,
          kind: "ambd",
          hasGeometry: true,
          line: read.line,
          roots: read.roots,
          storeys: read.storeys,
          unitLabel: read.unitLabel,
          note: null,
          warnings: read.warnings,
          ...(read.cdSheets ? { cdSheets: read.cdSheets } : {}),
          ...(read.worksets ? { worksets: read.worksets } : {}),
          ...(read.sectionViews ? { sectionViews: read.sectionViews } : {}),
          ...(read.specItemCount ? { specItemCount: read.specItemCount } : {}),
        });
      } else {
        viewRef.current?.clear();
        setActive({
          label,
          kind: "ambd",
          hasGeometry: false,
          line: read.line,
          roots: read.roots,
          storeys: read.storeys,
          unitLabel: read.unitLabel,
          note: "Draft BIM (.ambd) contains metadata elements with no 3D locations.",
          warnings: read.warnings,
          ...(read.cdSheets ? { cdSheets: read.cdSheets } : {}),
          ...(read.worksets ? { worksets: read.worksets } : {}),
          ...(read.sectionViews ? { sectionViews: read.sectionViews } : {}),
          ...(read.specItemCount ? { specItemCount: read.specItemCount } : {}),
        });
      }
      return;
    }

    if (looksLikeIfc(bytes)) {
      const read = readIfc(bytes);
      if (!read.ok) {
        setProblem(`${label}: ${read.reason}`);
        viewRef.current?.clear();
        return;
      }
      const geo = await extractIfcMeshesAsync(bytes);
      if (geo.parts.length > 0 && viewRef.current) {
        viewRef.current.loadMeshes(geo.parts);
        viewRef.current.setProjection(persisted.projection);
        viewRef.current.setSectionState(persisted.section);
        viewRef.current.setPins(nextPins, nextPins[0]?.id ?? null);
        const mbox = viewRef.current.getModelBox();
        setModelDims(mbox ? formatBoxDimensions(mbox) : null);
        if (activeDocId) {
          useModel3DStore.getState().setActiveRooms(activeDocId, extractBimRooms(viewRef.current.getMeshParts(), read.roots, geo.storeys));
          useModel3DStore.getState().setActiveRoots(activeDocId, read.roots);
        }
        setActive({
          label,
          kind: "ifc",
          hasGeometry: true,
          line: describeIfc(read),
          roots: read.roots,
          storeys: geo.storeys,
          unitLabel: geo.lengthUnitLabel,
          note: null,
          warnings: read.warnings,
        });
      } else {
        viewRef.current?.clear();
        setActive({
          label,
          kind: "ifc",
          hasGeometry: false,
          line: describeIfc(read),
          roots: read.roots,
          storeys: geo.storeys,
          unitLabel: geo.lengthUnitLabel,
          note: IFC_NO_GEOMETRY,
          warnings: read.warnings,
        });
      }
      return;
    }

    const read = readGltf(bytes);
    if (!read.ok) {
      setProblem(`${label}: ${read.reason}`);
      viewRef.current?.clear();
      return;
    }
    try {
      await viewRef.current?.load(bytes);
      viewRef.current?.setProjection(persisted.projection);
      viewRef.current?.setSectionState(persisted.section);
      viewRef.current?.setPins(nextPins, nextPins[0]?.id ?? null);
      const mbox = viewRef.current?.getModelBox();
      setModelDims(mbox ? formatBoxDimensions(mbox) : null);
      setActive({
        label,
        kind: "gltf",
        hasGeometry: true,
        line: describeGltf(read),
        roots: read.roots,
        storeys: [],
        note: null,
        warnings: [],
      });
    } catch (e) {
      setProblem(`${label}: ${(e as Error)?.message ?? "could not be rendered"}`);
    }
  }, []);

  /** Auto-open the first model a document carries — one click fewer, and it is
   *  what "Model view" means when a sheet has exactly one model on it. */
  useEffect(() => {
    if (!scanned || !models.length) return;
    void load(models[0].name, models[0].bytes);
  }, [scanned, models, load]);

  const nodes = useMemo(() => (active ? flattenNodes(active.roots) : []), [active]);
  const q = treeFilter.trim().toLowerCase();
  const visibleNodes = useMemo(
    () =>
      q
        ? nodes.filter((n) => {
            if (n.node.label.toLowerCase().includes(q)) return true;
            if ((n.node.ifcType ?? "").toLowerCase().includes(q)) return true;
            for (const [k, v] of Object.entries(n.node.properties)) {
              if (k.toLowerCase().includes(q) || String(v).toLowerCase().includes(q)) return true;
            }
            return false;
          })
        : nodes,
    [nodes, q],
  );
  const selectedNode = useMemo(() => nodes.find((n) => n.node.id === selected)?.node ?? null, [nodes, selected]);

  useEffect(() => {
    if (!activeDocId) return;
    useModel3DStore.getState().setSelectedNode(
      activeDocId,
      selectedNode
        ? {
            id: selectedNode.id,
            label: selectedNode.label,
            ...(selectedNode.ifcType ? { ifcType: selectedNode.ifcType } : {}),
            properties: selectedNode.properties,
          }
        : null,
    );
  }, [activeDocId, selectedNode]);

  // Consume any deferred 2D -> 3D focus request once the model is loaded.
  useEffect(() => {
    if (!activeDocId || !active) return;
    const req = useModel3DStore.getState().consumePendingFocus(activeDocId);
    if (!req) return;
    if (req.pinId) {
      const found = pinsRef.current.find((p) => p.id === req.pinId);
      if (found) {
        setSelectedPinId(found.id);
        viewRef.current?.setPins(pinsRef.current, found.id);
        viewRef.current?.framePoint(found.pos, { direction: found.cameraDirection, fov: found.cameraFov });
        if (found.elementId) {
          setSelected(found.elementId);
          scrollTargetRef.current = found.elementId;
          setScrollNonce((n) => n + 1);
          viewRef.current?.select(found.elementId);
        }
        return;
      }
    }
    if (req.elementId) {
      setSelected(req.elementId);
      scrollTargetRef.current = req.elementId;
      setScrollNonce((n) => n + 1);
      viewRef.current?.select(req.elementId);
      viewRef.current?.frame(req.elementId);
      if (req.isolate) {
        const nextIso = new Set([req.elementId]);
        setIsolatedIds(nextIso);
        viewRef.current?.setVisibility(hiddenIdsRef.current, nextIso, xrayRef.current, req.elementId);
      }
    }
  }, [activeDocId, active]);

  // Live 2D -> 3D selection sync when enabled: selecting a single linked markup highlights it in 3D.
  const activeSelFirstBimId = useSceneStore((s) => {
    if (!sync2dEnabled || !activeDocId) return null;
    const sc = s.scenes[activeDocId];
    if (!sc || sc.selection.length !== 1) return null;
    const m = sc.markups.find((x) => x.id === sc.selection[0]);
    return m?.bimElementId ?? null;
  });
  useEffect(() => {
    if (!sync2dEnabled || !activeSelFirstBimId || !active) return;
    if (activeSelFirstBimId === selected) return;
    if (!nodes.some((n) => n.node.id === activeSelFirstBimId)) return;
    setSelected(activeSelFirstBimId);
    scrollTargetRef.current = activeSelFirstBimId;
    setScrollNonce((n) => n + 1);
    viewRef.current?.select(activeSelFirstBimId);
  }, [sync2dEnabled, activeSelFirstBimId, active, nodes, selected]);

  /* ── file input, for a loose .glb that never went into a PDF ────────────── */

  const fileRef = useRef<HTMLInputElement>(null);
  const bcfFileRef = useRef<HTMLInputElement>(null);
  const schedFileRef = useRef<HTMLInputElement>(null);
  const ambdDiffFileRef = useRef<HTMLInputElement>(null);
  const activeAmbdBytesRef = useRef<Uint8Array | null>(null);
  const activeRawBytesRef = useRef<Uint8Array | null>(null);
  const activeModelPathRef = useRef<string | null>(null);
  const activeModelMtimeRef = useRef<number>(0);
  const [watchAmbd, setWatchAmbd] = useState(false);
  const [offlineModels, setOfflineModels] = useState<OfflineModelEntry[]>([]);
  const baseAmbdPartsRef = useRef<IfcMeshPart[]>([]);
  const refreshOfflineModels = useCallback(async () => {
    try {
      setOfflineModels(await listOfflineModels());
    } catch {
      /* ignore unavailable IndexedDB */
    }
  }, []);
  useEffect(() => {
    void refreshOfflineModels();
  }, [refreshOfflineModels]);
  useEffect(
    () =>
      bus.on("model3d:apply4dSchedule", ({ doc, sourceLabel }) => {
        const range = scheduleDateRange(doc);
        setSchedDoc(doc);
        setSchedDates(range.dates);
        const initialIdx = Math.max(0, range.dates.length - 1);
        setSchedIdx(initialIdx);
        const activeDate = range.dates[initialIdx];
        if (active && activeDate) {
          viewRef.current?.applyNodeColors(resolveNode4DColors(active.roots, doc, activeDate));
        }
        setStatus(`Applied 4D schedule from ${sourceLabel} (${doc.entries.length} entries).`);
      }),
    [active],
  );
  useEffect(() => {
    if (!watchAmbd) return;
    const path = activeModelPathRef.current;
    if (!path) return;
    const timer = window.setInterval(() => {
      void (async () => {
        const st = await statFile(path);
        if (!st) return;
        const stamp = st.modified || st.size;
        if (stamp === activeModelMtimeRef.current) return;
        activeModelMtimeRef.current = stamp;
        try {
          const nextBytes = new Uint8Array(await readFileBytes(path));
          const prevBytes = activeAmbdBytesRef.current;
          const label = active?.label ?? path.split(/[\\/]/).pop() ?? "model.ambd";
          const diff = prevBytes ? diffAmbdModels(prevBytes, nextBytes, label, label) : null;
          await load(label, nextBytes);
          if (diff) {
            setStatus(`Hot-reloaded ${label} (+${diff.added.length} / ~${diff.modified.length} / -${diff.removed.length}).`);
          } else {
            setStatus(`Hot-reloaded ${label}.`);
          }
        } catch (err) {
          setProblem(`Live reload failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
    }, 2500);
    return () => window.clearInterval(timer);
  }, [watchAmbd, active?.label]);
  const [ambdDiff, setAmbdDiff] = useState<AmbdDiffResult | null>(null);
  const [ambdDiffFilter, setAmbdDiffFilter] = useState<AmbdDiffFilter>("all");
  const onPickAmbdDiff = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const compBytes = new Uint8Array(await file.arrayBuffer());
      const baseBytes =
        activeAmbdBytesRef.current ??
        new TextEncoder().encode(JSON.stringify({ name: active?.label ?? "Baseline", levels: [], elements: [] }));
      const diff = diffAmbdModels(baseBytes, compBytes, active?.label ?? "Current BIM", file.name);
      if (!diff) {
        setProblem(`Could not parse "${file.name}" as Draft BIM (.ambd) JSON.`);
        return;
      }
      const compRead = readAmbd(compBytes);
      if (compRead.ok && viewRef.current) {
        const merged = mergeAmbdDiffMeshes(baseAmbdPartsRef.current, compRead.parts, diff);
        if (merged.length > 0) viewRef.current.loadMeshes(merged);
        viewRef.current.applyNodeColors(buildAmbdDiffColorMap(diff, "all"));
      }
      setAmbdDiffFilter("all");
      setAmbdDiff(diff);
      setStatus(diff.summaryLine);
    } catch (err) {
      setProblem(`BIM diff failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await load(file.name, new Uint8Array(await file.arrayBuffer()));
  };
  const onPickBcf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !active) return;
    try {
      const imported = await importPinsFromBcfFile(new Uint8Array(await file.arrayBuffer()), file.name);
      if (imported.length === 0) {
        setStatus("No BCF topics found in archive.");
        return;
      }
      const byId = new Map(pins.map((p) => [p.id, p]));
      const added: Model3DPin[] = [];
      let updatedCount = 0;
      const mergedExisting = new Map<string, Model3DPin>();
      for (const imp of imported) {
        const cur = byId.get(imp.id);
        if (!cur) {
          added.push(imp);
          continue;
        }
        const curComments = cur.comments ?? [];
        const seenCmt = new Set(curComments.map((c) => `${c.id}::${c.text}`));
        const newComments = (imp.comments ?? []).filter((c) => !seenCmt.has(`${c.id}::${c.text}`));
        if (cur.status !== imp.status || newComments.length > 0) {
          mergedExisting.set(cur.id, {
            ...cur,
            status: imp.status,
            ...(curComments.length + newComments.length > 0
              ? { comments: [...curComments, ...newComments] }
              : {}),
          });
          updatedCount++;
        }
      }
      const next = [
        ...pins.map((p) => mergedExisting.get(p.id) ?? p),
        ...added,
      ];
      setPins(next);
      const focus = added[0] ?? imported[0]!;
      setSelectedPinId(focus.id);
      viewRef.current?.setPins(next, focus.id);
      viewRef.current?.framePoint(focus.pos, { direction: focus.cameraDirection, fov: focus.cameraFov });
      persistEntry(active.label, { pins: next });
      setStatus(
        `Imported ${added.length} new, updated ${updatedCount} existing BCF issue${updatedCount === 1 ? "" : "s"} (${imported.length} total in archive).`,
      );
    } catch (err) {
      setProblem(`BCF import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const onPick4D = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !active) return;
    try {
      const doc = readScheduleStatusDocument(new Uint8Array(await file.arrayBuffer()));
      const range = scheduleDateRange(doc);
      setSchedDoc(doc);
      setSchedDates(range.dates);
      const initialIdx = Math.max(0, range.dates.length - 1);
      setSchedIdx(initialIdx);
      const activeDate = range.dates[initialIdx]!;
      const colorMap = resolveNode4DColors(active.roots, doc, activeDate);
      viewRef.current?.applyNodeColors(colorMap);
      setStatus(`Loaded 4D schedule (${doc.entries.length} entries, ${range.minDate} .. ${range.maxDate}).`);
    } catch (err) {
      setProblem(`4D schedule load failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /* ── `Feature_list.md:354`, FIRST clause — add 3D content to this PDF ────── */

  /**
   * **Embed a model into the open document.**
   *
   * ⚠⚠ Two steps, and the second one is the easy one to forget: the bytes are
   * rewritten (`replaceDocumentBytes`, which emits `document:bytesChanged` and
   * re-scans this panel) AND the new window is inserted into the scene as a
   * `model3d` markup. Without the second, the frame exists in the FILE and is
   * invisible and unmovable until the document is closed and reopened — because
   * `App.tsx` mints those proxies on IMPORT and nothing re-runs it on a byte
   * change. That is the difference between "it worked" and "it worked and you
   * can see it".
   *
   * ⚠ Only the window that is actually NEW is inserted, matched by the `/NM`
   * `embed3DContent` minted. Re-inserting the others would duplicate every
   * existing frame in the scene on each add.
   *
   * ⚠⚠ **An IFC is refused here, loudly, and that refusal is the honest answer
   * to `Feature_list.md:420`** — see `engine/model3d/embed.ts`. The message is
   * the engine's own sentence, never a second copy written for the UI.
   */
  const embedRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pendingEmbedRef = useRef<{ fileName: string; bytes: Uint8Array; warnings: string[] } | null>(null);
  const [placingName, setPlacingName] = useState<string | null>(null);

  const finishEmbed = useCallback(
    async (
      docId: string,
      pending: { fileName: string; bytes: Uint8Array; warnings: string[] },
      place: Embed3DPlacement,
    ) => {
      const rt = docRegistry.get(docId);
      if (!rt) return;
      setBusy(true);
      try {
        const r = await embed3DContent(rt.pdfBytes.slice(0), { fileName: pending.fileName, bytes: pending.bytes }, place);
        const next = r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer;
        await replaceDocumentBytes(docId, next);

        const added = model3DWindowMarkups(
          (await find3DWindows(next)).filter((w) => w.name === r.name),
          { layerId: null },
        );
        if (added.length) useSceneStore.getState().insertMarkups(docId, added);

        // ⚠ A warning is not a failure — it is shown and the model is still there.
        setStatus(
          pending.warnings.length
            ? `Added ${pending.fileName} to page ${place.page + 1}. ${pending.warnings.join(" ")}`
            : `Added ${pending.fileName} to page ${place.page + 1} — drag frame to move or resize.`,
        );
      } catch (err) {
        setStatus(null);
        setProblem(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  useEffect(
    () =>
      bus.on("flags:snapshotPicked", (p) => {
        if (p.docId !== activeDocId || !pendingEmbedRef.current) return;
        const pending = pendingEmbedRef.current;
        pendingEmbedRef.current = null;
        setPlacingName(null);
        useSceneStore.getState().setActiveTool("select");
        const place: Embed3DPlacement = {
          page: p.page,
          x: p.rect.minX,
          y: p.rect.minY,
          width: Math.max(24, p.rect.maxX - p.rect.minX),
          height: Math.max(24, p.rect.maxY - p.rect.minY),
        };
        void finishEmbed(p.docId, pending, place);
      }),
    [activeDocId, finishEmbed],
  );

  useEffect(() => {
    pendingEmbedRef.current = null;
    setPlacingName(null);
  }, [activeDocId]);

  const placeAtDefault = async () => {
    const docId = activeDocId;
    const pending = pendingEmbedRef.current;
    const rt = docId ? docRegistry.get(docId) : undefined;
    if (!docId || !rt || !pending) return;
    pendingEmbedRef.current = null;
    setPlacingName(null);
    useSceneStore.getState().setActiveTool("select");
    const page = Math.max(0, useDocumentsStore.getState().getActive()?.currentPage ?? 0);
    const place = await defaultPlacement(rt.pdfBytes.slice(0), page);
    await finishEmbed(docId, pending, place);
  };

  const cancelPlacement = () => {
    pendingEmbedRef.current = null;
    setPlacingName(null);
    setStatus(null);
    setProblem(null);
    useSceneStore.getState().setActiveTool("select");
  };

  const onEmbed = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    const docId = activeDocId;
    if (!file) return;
    const rt = docId ? docRegistry.get(docId) : undefined;
    setBusy(true);
    setStatus(null);
    setProblem(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // ⚠ Classified BEFORE the write so a refusal costs nothing — and so the
      // reason names the file rather than arriving as a bare throw.
      const kind = classifyModel(file.name, bytes);
      if (!kind.carrier) throw new Error(kind.refusal!);

      /**
       * ⚠⚠ **WITH NO DOCUMENT OPEN, THE SAME GESTURE CREATES ONE** —
       * `Feature_list.md:420`, *"3D PDF files can be created from U3D and IFC
       * files"*, for the U3D half that is possible at all.
       *
       * ⚠ This is also `create3DPdf`'s only DOOR, and that is the point rather
       * than a side effect: `doorCensus.test.ts` refused the capability while it
       * was reachable from its tests alone, and it was right to. A `:420` that
       * exists as a library function is satisfied for a caller nobody has, not
       * for a user — so the clause would have been overclaimed.
       */
      if (!rt || !docId) {
        const made = await create3DPdf({ fileName: file.name, bytes });
        const out = made.bytes.buffer.slice(
          made.bytes.byteOffset,
          made.bytes.byteOffset + made.bytes.byteLength,
        ) as ArrayBuffer;
        // ⚠ `document:openBytes` is the app's existing channel for a document it
        // produced itself (Overlay Pages uses it). A panel cannot open one.
        bus.emit("document:openBytes", { name: `${file.name.replace(/\.[^.]+$/, "")} (3D).pdf`, bytes: out });
        setStatus(
          `Created 3D PDF from ${file.name}.` +
            (kind.warnings.length ? ` ${kind.warnings.join(" ")}` : ""),
        );
        return;
      }

      pendingEmbedRef.current = { fileName: file.name, bytes, warnings: kind.warnings };
      setPlacingName(file.name);
      useSceneStore.getState().setActiveTool("snapshotregion");
      setStatus(`Drag on the page to place ${file.name}, or Place at default size.`);
    } catch (err) {
      setStatus(null);
      setProblem(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  /**
   * ⚠⚠ Framing is a glTF-only verb, and the guard is explicit rather than
   * relying on `frame()` returning early on an empty scene. An IFC tree row
   * selects and shows its properties; there is nothing in the viewport to fly
   * to, and a camera move that silently did nothing would look like a defect
   * in the framing rather than the stated absence of IFC geometry.
   */
  const frameNode = (node: BimNode) => {
    setSelected(node.id);
    if (active?.hasGeometry) {
      viewRef.current?.frame(node.id);
      viewRef.current?.setVisibility(hiddenIds, isolatedIds, xray, node.id);
    }
    const kind = String(node.properties?.ifcType ?? node.properties?.type ?? node.label ?? "").toLowerCase();
    if (kind.includes("space") || kind.includes("room")) {
      bus.emit("model3d:roomSelected", {
        roomName: node.label,
        roomId: node.id,
        docId: activeDocId ?? undefined,
      });
    }
  };

  const applyVis = useCallback(
    (nextHidden: Set<string>, nextIso: Set<string> | null, nextXray: boolean, selId: string | null) => {
      setHiddenIds(nextHidden);
      setIsolatedIds(nextIso);
      setXray(nextXray);
      viewRef.current?.setVisibility(nextHidden, nextIso, nextXray, selId);
    },
    [],
  );

  const dropLinked2D3DRfi = useCallback(
    (targetNode?: BimNode | null) => {
      if (!activeDocId || !active) return;
      const node = targetNode ?? selectedNode;
      if (!node) return;
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
      const page = Math.max(0, doc?.currentPage ?? 0);
      const box = viewRef.current?.getModelBox();
      const pos3d: Point3 = box
        ? [
            (box.min[0] + box.max[0]) / 2,
            (box.min[1] + box.max[1]) / 2,
            (box.min[2] + box.max[2]) / 2,
          ]
        : [0, 0, 0];
      const sc = sceneOf(useSceneStore.getState(), activeDocId);
      const { markup, pin } = buildLinked2D3DRfiPinPayload({
        elementId: node.id,
        elementName: node.label,
        pos3d,
        page,
        x2d: 180,
        y2d: 260,
        author: currentAuthor(),
        layerId: sc.activeLayerId,
      });
      history.execute(new AddMarkupCommand(activeDocId, markup));
      useSceneStore.getState().setSelection(activeDocId, [markup.id]);
      const updated = [...pinsRef.current, pin];
      setPins(updated);
      setSelectedPinId(pin.id);
      viewRef.current?.setPins(updated, pin.id);
      persistEntry(active.label, { pins: updated });
      setStatus(`Dropped linked 2D+3D RFI for "${node.label}" on page ${page + 1}.`);
    },
    [activeDocId, active, selectedNode, persistEntry],
  );

  const linkCurrent2DSheet = useCallback(
    (targetNode?: BimNode | null) => {
      if (!activeDocId || !active) return;
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
      const page = Math.max(0, doc?.currentPage ?? 0);
      const pageLabels = docRegistry.get(activeDocId)?.pageLabels ?? null;
      const sheetLabel = resolvePageLabel(activeDocId, page, pageLabels);
      const node = targetNode ?? selectedNode;
      const entryLabel = node ? node.label : `Sheet ${sheetLabel || `Page ${page + 1}`}`;
      const newLink: Model3DSheetLink = {
        id: `sl-${Date.now().toString(36)}-${sheetLinksRef.current.length}`,
        label: entryLabel,
        page,
        sheetLabel: sheetLabel || `Page ${page + 1}`,
        ...(node ? { nodeId: node.id } : {}),
      };
      const next = [...sheetLinksRef.current, newLink];
      setSheetLinks(next);
      persistEntry(active.label, { sheetLinks: next });
      setStatus(`Linked "${entryLabel}" to ${newLink.sheetLabel}.`);
    },
    [activeDocId, active, selectedNode, persistEntry],
  );

  const onCanvasPick = useCallback((clientX: number, clientY: number, id: string | null) => {
    if (!activeRef.current?.hasGeometry) return;
    if (pinModeRef.current) {
      const pt = viewRef.current?.pickWorldPoint(clientX, clientY) ?? null;
      if (!pt) {
        setStatus("Click directly on a 3D surface to drop an issue pin.");
        return;
      }
      const node = id ? flattenNodes(activeRef.current.roots).find((r) => r.node.id === id)?.node : undefined;
      const prevPins = pinsRef.current;
      const pin: Model3DPin = {
        id: `pin-${Date.now().toString(36)}-${prevPins.length + 1}`,
        title: node ? `Issue: ${node.label}` : `Issue Pin #${prevPins.length + 1}`,
        status: "open",
        pos: pt,
        ...(node ? { elementId: node.id, elementName: node.label } : {}),
        ...(activeViewpointId ? { viewpointId: activeViewpointId } : {}),
        ...(viewRef.current?.captureSnapshotDataUrl() ? { snapshotDataUrl: viewRef.current.captureSnapshotDataUrl()! } : {}),
        createdAt: Date.now(),
        author: currentAuthor(),
      };
      const updated = [...prevPins, pin];
      setPins(updated);
      setSelectedPinId(pin.id);
      setPinMode(false);
      viewRef.current?.setPins(updated, pin.id);
      persistEntry(activeRef.current.label, { pins: updated });
      setStatus(`Dropped 3D issue pin "${pin.title}".`);
      return;
    }
    const pickedPinId = viewRef.current?.pickPin(clientX, clientY) ?? null;
    if (pickedPinId) {
      const foundPin = pinsRef.current.find((p) => p.id === pickedPinId);
      if (foundPin) {
        setSelectedPinId(foundPin.id);
        viewRef.current?.setPins(pinsRef.current, foundPin.id);
        viewRef.current?.framePoint(foundPin.pos, { animate: true, direction: foundPin.cameraDirection, fov: foundPin.cameraFov });
        setStatus(`Selected pin "${foundPin.title}".`);
        return;
      }
    }
    if (measureActiveRef.current) {
      const pt = viewRef.current?.pickWorldPoint(clientX, clientY) ?? null;
      if (!pt) return;
      setMeasurePts((prev) => {
        const next = prev.length >= 2 ? [pt] : [...prev, pt];
        viewRef.current?.setMeasurePoints(next);
        return next;
      });
      return;
    }
    setSelected(id);
    viewRef.current?.select(id);
    viewRef.current?.setVisibility(hiddenIdsRef.current, isolatedIdsRef.current, xrayRef.current, id);
    if (!id) return;
    const pickedNode = activeRef.current
      ? flattenNodes(activeRef.current.roots).find((r) => r.node.id === id)?.node
      : undefined;
    if (pickedNode) {
      const kind = String(pickedNode.properties?.ifcType ?? pickedNode.properties?.type ?? pickedNode.label ?? "").toLowerCase();
      if (kind.includes("space") || kind.includes("room")) {
        bus.emit("model3d:roomSelected", {
          roomName: pickedNode.label,
          roomId: pickedNode.id,
          docId: activeDocIdRef.current ?? undefined,
        });
      }
    }
    scrollTargetRef.current = id;
    setScrollNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    pickRef.current = onCanvasPick;
    activeRef.current = active;
    syncOverlayRef.current = () => {
      const v = viewRef.current;
      if (!v) return;
      const orb = v.getOrbitState();
      setGizmoAngles((prev) =>
        Math.abs(prev.theta - orb.theta) < 0.01 && Math.abs(prev.phi - orb.phi) < 0.01
          ? prev
          : { theta: orb.theta, phi: orb.phi },
      );
      setProjectedPins(v.projectPins(pinsRef.current));
    };
  });

  useEffect(() => {
    setProjectedPins(viewRef.current ? viewRef.current.projectPins(pins) : []);
  }, [pins, section, active?.label]);

  useEffect(() => {
    return bus.on("model3d:syncFrom2D", (payload) => {
      if (!sync2dEnabled) return;
      const box = viewRef.current?.getModelBox();
      if (!box) return;
      const storeys = active?.storeys ?? [];
      const storeyInfos = storeys.map((s) => ({ id: s.nodeId, label: s.label, elevation: s.elevation }));
      const rooms = activeDocId ? (useModel3DStore.getState().activeRoomsByDoc[activeDocId] ?? []) : [];
      const mapped = map2DPointTo3DTarget({
        xPt: payload.xPt,
        yPt: payload.yPt,
        pageW: payload.pageW,
        pageH: payload.pageH,
        sheetLabel: payload.sheetLabel,
        spaceName: payload.spaceName,
        modelBox: { min: box.min, max: box.max },
        storeys: storeys.map((s) => ({ id: s.nodeId, name: s.label, elevation: s.elevation })),
      });
      viewRef.current?.framePoint(mapped.target, { animate: true });
      const spaceMatch = payload.spaceName
        ? match2DSpaceTo3DStorey(
            { name: payload.spaceName, bimStorey: payload.storeyName },
            storeyInfos,
            rooms,
          )
        : { storey: null, room: null };
      const targetStoreyLabel =
        payload.storeyName ||
        spaceMatch.storey?.label ||
        storeys.find((s) => s.nodeId === mapped.storeyId)?.label ||
        "";
      const boxSync = targetStoreyLabel
        ? computeStoreySectionBox(storeyInfos, targetStoreyLabel, { min: box.min, max: box.max }, section)
        : null;
      if (boxSync) {
        setStoreyCutId(boxSync.matchedStorey.id);
        setSection(boxSync.section);
        viewRef.current?.setSectionState(boxSync.section);
      } else if (mapped.storeyId && mapped.cutElevation !== undefined) {
        setStoreyCutId(mapped.storeyId);
        const spanY = Math.max(1e-3, box.max[1] - box.min[1]);
        const pct = Math.max(0, Math.min(100, Math.round(((mapped.cutElevation - box.min[1]) / spanY) * 100)));
        const nextSection: SectionState = { ...section, yEnabled: true, yPct: pct };
        setSection(nextSection);
        viewRef.current?.setSectionState(nextSection);
      }
      setStatus(
        `Synced camera${boxSync ? ` & sliced ${boxSync.matchedStorey.label}` : ""} from 2D${payload.spaceName ? ` Space "${payload.spaceName}"` : payload.sheetLabel ? ` (${payload.sheetLabel})` : ""}.`,
      );
    });
  }, [sync2dEnabled, active?.storeys, activeDocId, section]);

  useEffect(() => {
    return bus.on("model3d:focusPin", ({ pinId, isolate }) => {
      const found = pinsRef.current.find((p) => p.id === pinId);
      if (!found) return;
      setSelectedPinId(found.id);
      viewRef.current?.setPins(pinsRef.current, found.id);
      viewRef.current?.framePoint(found.pos);
      if (found.elementId) {
        setSelected(found.elementId);
        viewRef.current?.select(found.elementId);
        if (isolate) {
          const nextIso = new Set([found.elementId]);
          setIsolatedIds(nextIso);
          viewRef.current?.setVisibility(hiddenIdsRef.current, nextIso, xrayRef.current, found.elementId);
        }
      }
      setStatus(`Focused 3D pin "${found.title}".`);
    });
  }, []);

  useEffect(() => {
    return bus.on("model3d:focusElement", ({ elementId, viewpointId, isolate }) => {
      setSelected(elementId);
      scrollTargetRef.current = elementId;
      setScrollNonce((n) => n + 1);
      viewRef.current?.select(elementId);
      viewRef.current?.frame(elementId);
      if (isolate) {
        const nextIso = new Set([elementId]);
        setIsolatedIds(nextIso);
        viewRef.current?.setVisibility(hiddenIdsRef.current, nextIso, xrayRef.current, elementId);
      }
      if (viewpointId) {
        const vp = viewpoints.find((v) => v.id === viewpointId);
        if (vp) {
          if (vp.projection) {
            setProjection(vp.projection);
            viewRef.current?.setProjection(vp.projection);
          }
          if (vp.section) {
            setSection(vp.section);
            viewRef.current?.setSectionState(vp.section);
          }
          viewRef.current?.setCameraState(vp);
        }
      }
      setStatus(`Focused BIM element "${elementId}".`);
    });
  }, [viewpoints]);

  /**
   * Scroll the picked row into view — §44's *"scroll the tree row into view"*.
   *
   * ⚠ Driven by a NONCE rather than by `selected`, so it fires only for a pick.
   * Clicking a row that is already on screen has no business scrolling anything,
   * and a keyboard user moving down the tree has the browser doing it already.
   *
   * ⚠ Matched on `dataset.nodeId` rather than with a CSS selector: an id is
   * `node:3`, whose colon needs `CSS.escape` in a selector, and an unescaped one
   * throws `SyntaxError` at the call rather than failing to match.
   */
  useEffect(() => {
    const id = scrollTargetRef.current;
    scrollTargetRef.current = null;
    if (!id || !treeRef.current) return;
    const row = [...treeRef.current.querySelectorAll<HTMLElement>("[data-node-id]")].find(
      (el) => el.dataset.nodeId === id,
    );
    row?.scrollIntoView({ block: "nearest" });
  }, [scrollNonce]);

  /* ── the two menus the panel convention requires ────────────────────────── */

  const [rowMenu, setRowMenu] = useState<{ x: number; y: number; node: BimNode } | null>(null);

  /**
   * The ROW menu — primary verb first, then what you can take away with you.
   *
   * ⚠ Every item calls the SAME handler the row's own click calls (the panel
   * convention's rule 6), so a right-click can never do something a left-click
   * cannot. ⚠ `uiItem`, not `actionItem`: framing a node is a view affordance
   * inside one panel, not a scriptable capability, and registering it as a
   * conductor action would grow the MCP surface `npm run surface` exists to
   * hold still — for no caller.
   */
  const rowMenuItems = (node: BimNode): ContextMenuItem[] => [
    uiItem(
      "Frame this element",
      "a camera move inside one panel's own WebGL view — it changes no document state, produces no " +
        "undo entry and has nothing a schema could validate, so registering it would grow the MCP surface for no caller",
      () => frameNode(node),
      { disabled: !active?.hasGeometry || !viewRef.current?.hasNodeMesh(node.id) },
    ),
    uiItem(
      "Hide element",
      "transient visibility state inside one panel's WebGL viewport — changes no document bytes or undo history, so registering an MCP action adds surface area for no caller",
      () => {
        const next = new Set(hiddenIds);
        next.add(node.id);
        applyVis(next, null, xray, selected);
      },
      { disabled: !active?.hasGeometry || !viewRef.current?.hasNodeMesh(node.id) },
    ),
    uiItem(
      "Isolate element",
      "transient isolation state inside one panel's WebGL viewport — changes no document bytes or undo history, so registering an MCP action adds surface area for no caller",
      () => applyVis(new Set(), new Set([node.id]), xray, node.id),
      { disabled: !active?.hasGeometry || !viewRef.current?.hasNodeMesh(node.id) },
    ),
    uiItem(
      "Show all elements",
      "resets transient viewport visibility inside this panel without touching document bytes or undo history, so registering an MCP action adds surface area for no caller",
      () => applyVis(new Set(), null, false, selected),
      { disabled: hiddenIds.size === 0 && !isolatedIds && !xray },
    ),
    uiItem(
      "Link to Current 2D Sheet",
      "panel-local bookmark tying this 3D element to the active 2D PDF viewport location for quick navigation — no document bytes change",
      () => linkCurrent2DSheet(node),
      { separatorBefore: true, disabled: !activeDocId },
    ),
    uiItem(
      "Drop Linked 2D+3D RFI Pin",
      "places a synchronized 2D callout RFI on the active PDF sheet and a linked 3D issue pin on this element",
      () => dropLinked2D3DRfi(node),
      { disabled: !activeDocId },
    ),
    uiItem(
      "Copy properties",
      "a clipboard convenience over values that are already on screen — the document is untouched, and an " +
        "action returning text a caller already has would be a second way to read the same panel",
      () => {
        const lines = Object.entries(node.properties).map(([k, v]) => `${k}\t${v}`);
        void navigator.clipboard?.writeText([node.label, ...lines].join("\n")).catch(() => {});
      },
      { separatorBefore: true, disabled: !Object.keys(node.properties).length },
    ),
  ];

  /**
   * The BACKGROUND menu — the space around the tree, and the whole panel when
   * a document carries no model at all.
   *
   * ⚠⚠ That empty case is exactly why this exists: a panel whose only verbs
   * live on rows offers nothing on the documents where "open a model" is the
   * thing you want. Same lesson `SpacesPanel.tsx` records.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    uiItem(
      "Open model…",
      "it clicks a hidden file input, so the whole operation is a browser gesture the user completes in a " +
        "native dialog — there is no document state to script and no result an action could return",
      () => fileRef.current?.click(),
    ),
    uiItem(
      activeDocId ? "Add 3D content to this PDF…" : "Create a 3D PDF from a model…",
      "it clicks a hidden file input and the whole gesture completes in a native dialog — there is no " +
        "document state to script until the user has chosen a file, and an action taking model BYTES would " +
        "grow the MCP surface for no caller that exists",
      () => embedRef.current?.click(),
      { disabled: busy },
    ),
    uiItem(
      "Fit to model",
      "a camera move inside one panel's own WebGL view — the same reason as Frame above: no document state, " +
        "no undo entry, nothing a schema-validated action could usefully carry",
      () => viewRef.current?.frame(),
      { separatorBefore: true, disabled: !active?.hasGeometry },
    ),
  ];

  const degrade = describe3DContent(refused);
  const hideStage = (!!active && !active.hasGeometry) || (!active && refused.length > 0);

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`} data-testid="model3d-panel">
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.3d-model" /></span>
        <input
          ref={embedRef}
          type="file"
          accept=".u3d,.prc,.glb,.gltf,.ifc"
          data-testid="model3d-embed-file"
          className="pnl-hidden-file"
          onChange={onEmbed}
        />
        {/* ⚠ A real file input, not a native picker: it is the path a browser
            build takes, and `drive.mjs` deletes `showOpenFilePicker` from every
            probe so this is also the path a probe can drive. */}
        <input
          ref={fileRef}
          type="file"
          accept=".glb,.gltf,.ifc,.ambd,model/gltf-binary,model/gltf+json,application/x-step,application/json"
          data-testid="model3d-file"
          className="pnl-hidden-file"
          onChange={onPick}
        />
        <input
          ref={bcfFileRef}
          type="file"
          accept=".bcfzip,.bcf,.json,.zip,application/zip,application/json"
          data-testid="m3d-bcf-file"
          className="pnl-hidden-file"
          onChange={(e) => void onPickBcf(e)}
        />
        <input
          ref={schedFileRef}
          type="file"
          accept=".amsts,.json,application/json"
          data-testid="m3d-4d-file"
          className="pnl-hidden-file"
          onChange={(e) => void onPick4D(e)}
        />
        <input
          ref={ambdDiffFileRef}
          type="file"
          accept=".ambd,.json,application/json"
          data-testid="m3d-ambd-diff-file"
          className="pnl-hidden-file"
          onChange={(e) => void onPickAmbdDiff(e)}
        />
      </div>

      {/* ⚠⚠ The BACKGROUND surface. `bgMenu.open` ignores an event a row has
          already `preventDefault`ed, so a right-click on a tree row opens the
          row menu and this one stays shut — see `panelMenu.tsx`. */}
      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        <div className="pnl-btnrow pnl-btnrow--wrap">
          <button type="button" className="pnl-btn2 pnl-btn2--sm active" onClick={() => fileRef.current?.click()}>
            Open model…
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="model3d-add"
            disabled={busy}
            onClick={() => embedRef.current?.click()}
          >
            {busy ? "Adding…" : activeDocId ? "Add to PDF…" : "New 3D PDF…"}
          </button>
        </div>
      <div
        className="m3d-stage"
        style={hideStage ? { height: 0, minHeight: 0, overflow: "hidden", border: "none", padding: 0 } : undefined}
      >
        <canvas ref={canvasRef} className="m3d-canvas" data-testid="model3d-canvas" aria-label="3D model view" />
        {active?.hasGeometry ? (
          <>
            {projectedPins.length > 0 ? (
              <div className="m3d-pin-overlay">
                {projectedPins.map(({ pin, index, x, y }) => (
                  <button
                    key={pin.id}
                    type="button"
                    className={`m3d-pin-badge${selectedPinId === pin.id ? " active" : ""}${pin.status === "resolved" ? " resolved" : ""}`}
                    data-testid={`m3d-pin-badge-${index}`}
                    title={`${pin.title} (${pin.status})`}
                    aria-label={`${pin.title} (${pin.status})`}
                    style={{ left: x, top: y }}
                    onClick={() => {
                      setSelectedPinId(pin.id);
                      viewRef.current?.setPins(pins, pin.id);
                      viewRef.current?.framePoint(pin.pos, { animate: true, direction: pin.cameraDirection, fov: pin.cameraFov });
                      if (pin.elementId) {
                        setSelected(pin.elementId);
                        viewRef.current?.select(pin.elementId);
                        scrollTargetRef.current = pin.elementId;
                        setScrollNonce((n) => n + 1);
                      }
                      setStatus(`Focused 3D pin "${pin.title}".`);
                    }}
                  >
                    {index + 1}
                  </button>
                ))}
              </div>
            ) : null}
            <div className="m3d-gizmo" data-testid="m3d-gizmo" aria-label="3D Orientation ViewCube">
              {(() => {
                const { theta, phi } = gizmoAngles;
                const sinT = Math.sin(theta);
                const cosT = Math.cos(theta);
                const sinP = Math.sin(phi);
                const cosP = Math.cos(phi);
                // Right (+X_cam), Up (+Y_cam) basis vectors from camera eye-to-target
                const proj = (vx: number, vy: number, vz: number) => {
                  const sx = cosT * vx - sinT * vz;
                  const sy = -cosP * sinT * vx + sinP * vy - cosP * cosT * vz;
                  return [22 + sx * 13, 18 - sy * 13] as const;
                };
                const px = proj(1, 0, 0);
                const py = proj(0, 1, 0);
                const pz = proj(0, 0, 1);
                return (
                  <svg className="m3d-gizmo-triad" viewBox="0 0 44 36" aria-hidden="true">
                    <line x1="22" y1="18" x2={px[0]} y2={px[1]} stroke="#ef4444" strokeWidth="1.6" />
                    <line x1="22" y1="18" x2={py[0]} y2={py[1]} stroke="#10b981" strokeWidth="1.6" />
                    <line x1="22" y1="18" x2={pz[0]} y2={pz[1]} stroke="#3b82f6" strokeWidth="1.6" />
                    <circle cx={px[0]} cy={px[1]} r="2.2" fill="#ef4444" />
                    <circle cx={py[0]} cy={py[1]} r="2.2" fill="#10b981" />
                    <circle cx={pz[0]} cy={pz[1]} r="2.2" fill="#3b82f6" />
                  </svg>
                );
              })()}
              <div className="m3d-gizmo-bar">
                <button type="button" className="m3d-gizmo-btn" title={tr("m3d.titleTop")} onClick={() => viewRef.current?.setView("top", { animate: true })}>T</button>
                <button type="button" className="m3d-gizmo-btn" title={tr("m3d.titleFront")} onClick={() => viewRef.current?.setView("front", { animate: true })}>F</button>
                <button type="button" className="m3d-gizmo-btn" title={tr("m3d.titleSide")} onClick={() => viewRef.current?.setView("side", { animate: true })}>R</button>
                <button
                  type="button"
                  className="m3d-gizmo-home"
                  data-testid="m3d-gizmo-home"
                  title={tr("m3d.titleHome")}
                  onClick={() => {
                    viewRef.current?.frame();
                    viewRef.current?.setView("iso", { animate: true });
                  }}
                >
                  ⌂
                </button>
              </div>
            </div>
          </>
        ) : null}
        {!active && !problem ? (
          <div className="m3d-placeholder" data-testid="model3d-empty">
            {!activeDocId
              ? tr("m3d.emptyNoDoc")
              : scanned && !models.length
                ? tr("m3d.emptyNoModel")
                : tr("m3d.loading")}
          </div>
        ) : null}
      </div>

      {active?.hasGeometry ? (
        <>
          <div className="m3d-toolgroup">
            <span className="m3d-toolgroup-lbl">{tr("m3d.viewGroup")}</span>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => viewRef.current?.frame()} title={tr("m3d.titleFit")}>{tr("m3d.viewFit")}</button>
              <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => viewRef.current?.setView("iso", { animate: true })} title={tr("m3d.titleIso")}>{tr("m3d.viewIso")}</button>
              <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => viewRef.current?.setView("top", { animate: true })} title={tr("m3d.titleTop")}>{tr("m3d.viewTop")}</button>
              <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => viewRef.current?.setView("front", { animate: true })} title={tr("m3d.titleFront")}>{tr("m3d.viewFront")}</button>
              <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => viewRef.current?.setView("side", { animate: true })} title={tr("m3d.titleSide")}>{tr("m3d.viewSide")}</button>
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${projection === "orthographic" ? " active" : ""}`}
                data-testid="m3d-projection-toggle"
                onClick={() => {
                  const next: ProjectionMode = projection === "perspective" ? "orthographic" : "perspective";
                  setProjection(next);
                  viewRef.current?.setProjection(next);
                  persistEntry(active.label, { projection: next });
                }}
                title={tr("m3d.titleProj")}
              >
                {projection === "orthographic" ? tr("m3d.projOrtho") : tr("m3d.projPersp")}
              </button>
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${gridVisible ? " active" : ""}`}
                data-testid="m3d-grid-toggle"
                onClick={() => {
                  const next = !gridVisible;
                  setGridVisible(next);
                  viewRef.current?.setGridVisible(next);
                }}
                title={tr("m3d.titleGrid")}
              >
                {tr("m3d.grid")}
              </button>
            </div>
          </div>

          <div className="m3d-toolgroup">
            <span className="m3d-toolgroup-lbl">{tr("m3d.inspectGroup")}</span>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${measureActive ? " active" : ""}`}
                data-testid="m3d-measure-btn"
                onClick={() => {
                  setMeasureActive((v) => !v);
                }}
                title={tr("m3d.titleMeasure")}
              >
                {tr("m3d.measure3d")}
              </button>
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${sectionOpen ? " active" : ""}`}
                data-testid="model3d-section-toggle"
                onClick={() => setSectionOpen((v) => !v)}
                title={tr("m3d.titleSection")}
              >
                {tr("m3d.section")}
              </button>
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${section.boxEnabled ? " active" : ""}`}
                data-testid="m3d-section-box-toggle"
                onClick={() => {
                  const next: SectionState = {
                    ...section,
                    boxEnabled: !section.boxEnabled,
                    minXPct: section.minXPct ?? 0,
                    maxXPct: section.maxXPct ?? 100,
                    minYPct: section.minYPct ?? 0,
                    maxYPct: section.maxYPct ?? 100,
                    minZPct: section.minZPct ?? 0,
                    maxZPct: section.maxZPct ?? 100,
                  };
                  if (next.boxEnabled) setSectionOpen(true);
                  setSection(next);
                  viewRef.current?.setSectionState(next);
                  persistEntry(active.label, { section: next });
                }}
                title={tr("m3d.titleSectionBox")}
              >
                {tr("m3d.sectionBox")}
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="m3d-hide-btn"
                disabled={!selected || !viewRef.current?.hasNodeMesh(selected)}
                onClick={() => {
                  if (!selected) return;
                  const next = new Set(hiddenIds);
                  next.add(selected);
                  applyVis(next, null, xray, selected);
                }}
                title={tr("m3d.titleHide")}
              >
                {tr("m3d.hide")}
              </button>
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${isolatedIds ? " active" : ""}`}
                data-testid="m3d-isolate-btn"
                disabled={!selected || !viewRef.current?.hasNodeMesh(selected)}
                onClick={() => {
                  if (!selected) return;
                  setActiveMepFilter(null);
                  applyVis(new Set(), new Set([selected]), xray, selected);
                }}
                title={tr("m3d.isolateTitle")}
              >
                Isolate
              </button>
              {(() => {
                const activeFilterCount =
                  hiddenIds.size + (isolatedIds ? 1 : 0) + (activeMepFilter ? 1 : 0) + (xray ? 1 : 0);
                return (
                  <button
                    type="button"
                    className={`pnl-btn2 pnl-btn2--sm${activeFilterCount > 0 ? " active" : ""}`}
                    data-testid="m3d-showall-btn"
                    disabled={activeFilterCount === 0}
                    onClick={() => {
                      setActiveMepFilter(null);
                      applyVis(new Set(), null, false, selected);
                    }}
                    title={tr("m3d.showAllTitle")}
                  >
                    {activeFilterCount > 0 ? `${tr("m3d.showAll")} (${activeFilterCount})` : tr("m3d.showAll")}
                  </button>
                );
              })()}
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${xray ? " active" : ""}`}
                data-testid="m3d-xray-btn"
                onClick={() => applyVis(hiddenIds, isolatedIds, !xray, selected)}
                title={tr("m3d.xrayTitle")}
              >
                X-Ray
              </button>
            </div>
          </div>

          <div className="m3d-toolgroup">
            <span className="m3d-toolgroup-lbl">BIM &amp; Sheet</span>
            <div className="pnl-btnrow pnl-btnrow--wrap">
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="model3d-snapshot"
              disabled={!activeDocId}
              title={activeDocId ? "Place rendered 3D snapshot onto active PDF page" : "Open a PDF first"}
              onClick={() => {
                if (!activeDocId) return;
                const dataUrl = viewRef.current?.captureSnapshotDataUrl();
                if (!dataUrl) {
                  setProblem("Nothing rendered to snapshot.");
                  return;
                }
                const doc = useDocumentsStore.getState().getActive();
                const page = Math.max(0, doc?.currentPage ?? 0);
                const rt = docRegistry.get(activeDocId);
                const sz = rt?.pages.get(page);
                const canvasW = Math.max(1, canvasRef.current?.clientWidth || 320);
                const canvasH = Math.max(1, canvasRef.current?.clientHeight || 220);
                const wPt = 260;
                const hPt = Math.max(60, Math.round((wPt * canvasH) / canvasW));
                const pageW = sz?.width ?? 612;
                const pageH = sz?.height ?? 792;
                const sc = sceneOf(useSceneStore.getState(), activeDocId);
                const markup: ImageMarkup = {
                  id: newId(),
                  type: "image",
                  page,
                  layerId: sc.activeLayerId,
                  author: currentAuthor(),
                  createdAt: Date.now(),
                  subject: `3D Snapshot — ${active.label}`,
                  strokeColor: "#1a73e8",
                  fillColor: "#1a73e8",
                  strokeWidth: 1,
                  strokeOpacity: 1,
                  fillOpacity: 1,
                  lineStyle: "solid",
                  src: dataUrl,
                  x: Math.max(24, (pageW - wPt) / 2),
                  y: Math.max(24, (pageH - hPt) / 2),
                  width: wPt,
                  height: hPt,
                };
                history.execute(new AddMarkupCommand(activeDocId, markup));
                useSceneStore.getState().setSelection(activeDocId, [markup.id]);
                setStatus(`Captured 3D snapshot onto page ${page + 1}.`);
              }}
            >
              Snapshot
            </button>
            <button
              type="button"
              className={`pnl-btn2 pnl-btn2--sm${pinMode ? " active" : ""}`}
              data-testid="m3d-pin-toggle"
              onClick={() => {
                setMeasureActive(false);
                setPinMode((v) => !v);
              }}
              title={tr("m3d.dropPinTitle")}
            >
              {pinMode ? "Click Surface…" : "Pin Issue"}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-takeoff-btn"
              disabled={!activeDocId || nodes.length === 0}
              title={activeDocId ? "Send BIM element quantities to the Markups List takeoff" : "Open a PDF first"}
              onClick={() => {
                if (!activeDocId) return;
                const selectedIds = isolatedIds ? [...isolatedIds] : selected ? [selected] : undefined;
                const groups = extractBimTakeoffItems(active.roots, {
                  selectedIds,
                  unitLabel: active.unitLabel,
                });
                if (groups.length === 0) {
                  setStatus("No physical BIM elements found for takeoff.");
                  return;
                }
                const doc = useDocumentsStore.getState().getActive();
                const page = Math.max(0, doc?.currentPage ?? 0);
                const sc = sceneOf(useSceneStore.getState(), activeDocId);
                const markups = buildTakeoffMarkupsFromBim(groups, {
                  page,
                  layerId: sc.activeLayerId,
                  author: currentAuthor(),
                });
                useSettingsStore.getState().update((s) => ({
                  ...s,
                  markupCustomColumns: mergeEstimatingColumns(s.markupCustomColumns),
                }));
                history.execute(new AddMarkupsCommand(activeDocId, markups, "BIM Takeoff"));
                useSceneStore.getState().setSelection(activeDocId, markups.map((m) => m.id));
                setStatus(`Added ${markups.length} BIM takeoff group${markups.length === 1 ? "" : "s"} to page ${page + 1}.`);
              }}
            >
              Send to Takeoff
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-reconcile-2d-btn"
              disabled={!activeDocId || nodes.length === 0}
              title={tr("m3d.reconcile2dTitle")}
              onClick={() => {
                if (!activeDocId) return;
                useModel3DStore.getState().setActiveRoots(activeDocId, active.roots);
                void import("../../state/aiPanelStore").then(async ({ useAiPanelStore }) => {
                  const st = useAiPanelStore.getState();
                  st.setActiveTab("takeoff");
                  const count = await st.runBimReconcile();
                  setStatus(`Reconciled ${count} 2D ↔ 3D BIM categor${count === 1 ? "y" : "ies"} in AI Takeoff tab.`);
                });
              }}
            >
              Reconcile 2D
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-clash-btn"
              title={tr("m3d.clashCheckTitle")}
              onClick={() => {
                const parts = viewRef.current?.getMeshParts() ?? [];
                const clashes = runBimClashCheck(parts, {
                  clearance: clashClearanceMm / 1000,
                  allowedPairs: clashPairs,
                });
                setLastClashes(clashes);
                if (clashes.length === 0) {
                  setStatus("No cross-discipline clashes detected.");
                  return;
                }
                const newPins = clashesToPins(clashes, pins);
                const next = [...pins, ...newPins];
                setPins(next);
                const focus = newPins[0] ?? pins.find((p) => p.id === clashes[0]!.id) ?? null;
                if (focus) {
                  setSelectedPinId(focus.id);
                  viewRef.current?.setPins(next, focus.id);
                  viewRef.current?.framePoint(focus.pos, { direction: focus.cameraDirection, fov: focus.cameraFov });
                } else {
                  viewRef.current?.setPins(next, selectedPinId);
                }
                persistEntry(active.label, { pins: next });
                setStatus(`Detected ${clashes.length} clash${clashes.length === 1 ? "" : "es"} (${newPins.length} new pin${newPins.length === 1 ? "" : "s"}).`);
              }}
            >
              Check Clashes
            </button>
            {lastClashes.length > 0 && (
              <>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="m3d-clash-project-2d"
                  title={tr("m3d.projectClashesTitle")}
                  onClick={() => {
                    if (!activeDocId) return;
                    const doc = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
                    const sc = sceneOf(useSceneStore.getState(), activeDocId);
                    const page = doc?.currentPage ?? 0;
                    const layerId = sc.activeLayerId || sc.layers[0]?.id || "default";
                    const existing = sc.markups.filter((m) => m.punch).length;
                    const flags = projectClashesTo2DPunchMarkups(lastClashes, pins, {
                      modelBox: viewRef.current?.getModelBox() ?? null,
                      page,
                      pageWidth: 612,
                      pageHeight: 792,
                      layerId,
                      startIndex: existing + 1,
                    });
                    history.execute(new AddMarkupsCommand(activeDocId, flags, "Project 3D Clashes to 2D Punch"));
                    useSceneStore.getState().setSelection(activeDocId, flags.map((m) => m.id));
                    setStatus(`Projected ${flags.length} clash${flags.length === 1 ? "" : "es"} to 2D punch pins on p.${page + 1}.`);
                    bus.emit("panel:open", { id: "flags" });
                  }}
                >
                  Project to 2D Punch
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="m3d-clash-report-pdf"
                  title={tr("m3d.clashPdfTitle")}
                  onClick={() => {
                    void (async () => {
                      const punchItems = activeDocId ? collectPunchItems(sceneOf(useSceneStore.getState(), activeDocId).markups) : [];
                      const srcBytes = activeDocId ? getDocPdfBytes(activeDocId) : undefined;
                      const rep = await buildClashPunchReportPdf({
                        title: `Clash & Punch Report — ${active.label}`,
                        modelName: active.label,
                        clashes: lastClashes,
                        punchItems,
                        sourcePdfBytes: srcBytes,
                      });
                      const ab = rep.bytes.buffer.slice(rep.bytes.byteOffset, rep.bytes.byteOffset + rep.bytes.byteLength) as ArrayBuffer;
                      bus.emit("document:openBytes", { name: "bim-clash-punch-report.pdf", bytes: ab });
                      setStatus(`Opened combined Clash/Punch PDF (${rep.pageCount} pages).`);
                    })();
                  }}
                >
                  Clash/Punch PDF
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="m3d-coord-report-pdf"
                  title={tr("m3d.coordPdfTitle")}
                  onClick={() => {
                    void (async () => {
                      const { buildCoordinationReportPdf } = await import("../../engine/model3d/coordinationReport");
                      const mkList = activeDocId ? sceneOf(useSceneStore.getState(), activeDocId).markups : [];
                      const linkedIssues: import("../../engine/model3d/coordinationReport").CoordinationIssueItem[] = mkList
                        .filter((m) => m.bimElementId || m.bimPinId || m.bimViewpointId)
                        .map((m) => ({
                          id: m.id,
                          title: m.subject || m.type,
                          status: m.status || "Open",
                          author: m.author || "Unknown",
                          page: m.page,
                          elementId: m.bimElementId,
                          pinId: m.bimPinId,
                          viewpointId: m.bimViewpointId,
                          comments: m.comments,
                        }));
                      for (const p of pinsRef.current) {
                        if (!linkedIssues.some((i) => i.pinId === p.id)) {
                          linkedIssues.push({
                            id: p.id,
                            title: p.title,
                            status: p.status || "Open",
                            author: p.author || "3D Pin",
                            page: p.linkedPage,
                            elementId: p.elementId,
                            pinId: p.id,
                            viewpointId: p.viewpointId,
                            comments: p.notes,
                          });
                        }
                      }
                      const snap = viewRef.current?.captureSnapshotDataUrl?.() ?? null;
                      const rep = await buildCoordinationReportPdf({
                        title: `Coordination Report — ${active.label}`,
                        modelName: active.label,
                        issues: linkedIssues,
                        snapshotDataUrl: snap,
                      });
                      const ab = rep.bytes.buffer.slice(rep.bytes.byteOffset, rep.bytes.byteOffset + rep.bytes.byteLength) as ArrayBuffer;
                      bus.emit("document:openBytes", { name: "coordination-issue-report.pdf", bytes: ab });
                      setStatus(`Opened 2D+3D Coordination Report (${rep.pageCount} pages).`);
                    })();
                  }}
                >
                  Coord Report PDF
                </button>
              </>
            )}
            <button
              type="button"
              className={`pnl-btn2 pnl-btn2--sm${sync2dEnabled ? " active on" : ""}`}
              data-testid="m3d-sync-2d"
              aria-pressed={sync2dEnabled}
              title={tr("m3d.sync2dTitle")}
              onClick={() => setSync2dEnabled((v) => !v)}
            >
              {tr("m3d.sync2d")}
            </button>
            <span data-testid="m3d-bcf-version">
              <Select<"2.1" | "3.0" | "3.0-json">
                className="pnl-inp"
                ariaLabel="BCF export version"
                value={bcfVersion}
                onChange={setBcfVersion}
                options={[
                  { value: "2.1", label: "BCF 2.1" },
                  { value: "3.0", label: "BCF 3.0" },
                  { value: "3.0-json", label: tr("m3d.bcf3Json") },
                ]}
              />
            </span>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-bcf-export"
              disabled={pins.length === 0}
              title={
                bcfVersion === "3.0-json"
                  ? "Export 3D Issue Pins as Draft-compatible BCF 3.0 JSON (.bcf.json)"
                  : `Export 3D Issue Pins as a BCF ${bcfVersion} .bcfzip archive`
              }
              onClick={() => {
                void (async () => {
                  const base = active.label.replace(/\.[^.]+$/, "") || "model";
                  if (bcfVersion === "3.0-json") {
                    const json = exportPinsToBcf3Json(pins, { projectName: active.label });
                    const target = await pickSaveAnyFile(`${base}-issues.bcf.json`);
                    if (!target) return;
                    await writeFileBytes(target, new TextEncoder().encode(json), "application/json");
                    setStatus(`Exported ${pins.length} issue${pins.length === 1 ? "" : "s"} (BCF 3.0 JSON) to ${target}.`);
                    return;
                  }
                  const zipBytes = exportPinsToBcfZip(pins, {
                    modelName: active.label,
                    viewpoints,
                    section,
                    modelBox: viewRef.current?.getModelBox() ?? undefined,
                    version: bcfVersion,
                  });
                  const target = await pickSaveAnyFile(`${base}-issues.bcfzip`);
                  if (!target) return;
                  await writeFileBytes(target, zipBytes, "application/zip");
                  setStatus(`Exported ${pins.length} issue${pins.length === 1 ? "" : "s"} (BCF ${bcfVersion}) to ${target}.`);
                })();
              }}
            >
              {tr("m3d.bcfExport")}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-bcf-sync-punch"
              disabled={!activeDocIdRef.current}
              title={tr("m3d.syncPinsTitle")}
              onClick={() => {
                const docId = activeDocIdRef.current;
                if (!docId) return;
                const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
                const page = doc?.currentPage ?? 0;
                if (pins.length > 0) {
                  const sz = docRegistry.get(docId)?.pageSizes.get(page);
                  const layerId = useSceneStore.getState().scenes[docId]?.activeLayerId ?? null;
                  const created = bcfPinsToPunchMarkups(pins, {
                    page,
                    pageWidth: sz?.width ?? 612,
                    pageHeight: sz?.height ?? 792,
                    layerId,
                  });
                  if (created.length) {
                    history.execute(new AddMarkupsCommand(docId, created, "Sync 3D pins to Punch List"));
                    setStatus(`Synced ${created.length} 3D pin${created.length === 1 ? "" : "s"} to Punch List on p. ${page + 1}.`);
                    bus.emit("panel:open", { id: "flags" });
                  }
                } else {
                  const punchItems = collectPunchItems(sceneOf(useSceneStore.getState(), docId).markups);
                  const rfiEntries = useRfiLogStore.getState().entries;
                  const merged = punchAndRfiToBcfPins(punchItems, rfiEntries, pins);
                  if (merged.length > pins.length) {
                    setPins(merged);
                    viewRef.current?.setPins(merged, null);
                    setStatus(`Pulled ${merged.length - pins.length} Punch/RFI item(s) as 3D pins.`);
                  } else {
                    setStatus("No 3D pins or Punch/RFI items to sync.");
                  }
                }
              }}
            >
              {tr("m3d.bcfSyncPunch")}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-bcf-import"
              title={tr("m3d.importBcfTitle")}
              onClick={() => bcfFileRef.current?.click()}
            >
              {tr("m3d.bcfImport")}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-draft-qty-export"
              disabled={nodes.length === 0}
              title={tr("m3d.exportQtyTitle")}
              onClick={() => {
                void (async () => {
                  const { bytes, doc } = buildDraftQuantityLinks(active.roots, active.label, active.unitLabel);
                  const base = active.label.replace(/\.[^.]+$/, "") || "bim";
                  const target = await pickSaveAnyFile(`${base}-quantities.json`);
                  if (!target) return;
                  await writeFileBytes(target, bytes, "application/json");
                  setStatus(`Exported ${doc.links.length} Draft quantity link${doc.links.length === 1 ? "" : "s"} to ${target}.`);
                })();
              }}
            >
              {tr("m3d.exportDraftQty")}
            </button>
            <button
              type="button"
              className={`pnl-btn2 pnl-btn2--sm${schedDoc ? " active" : ""}`}
              data-testid="m3d-4d-load"
              title={tr("m3d.load4dTitle")}
              onClick={() => schedFileRef.current?.click()}
            >
              {tr("m3d.load4d")}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-4d-sync-seq"
              title={tr("m3d.syncSeq4dTitle")}
              onClick={() => {
                void (async () => {
                  const target = loadStoredSequenceTarget();
                  if (!target?.serverUrl || !target.roomId || !target.sheetId) {
                    setStatus("No Sequence sheet linked yet. Use Send to Sequence once to link a schedule sheet.");
                    return;
                  }
                  try {
                    const token = tokenForSequenceServer(target.serverUrl);
                    const snap = await readSequenceSheet(target.serverUrl, token, {
                      roomId: target.roomId,
                      sheetId: target.sheetId,
                    });
                    const docId = activeDocIdRef.current;
                    const punches = docId ? collectPunchItems(sceneOf(useSceneStore.getState(), docId).markups) : [];
                    const doc4d = sequenceSnapshotTo4DStatusDoc(snap, punches);
                    const range = scheduleDateRange(doc4d);
                    setSchedDoc(doc4d);
                    setSchedDates(range.dates);
                    const initialIdx = Math.max(0, range.dates.length - 1);
                    setSchedIdx(initialIdx);
                    const activeDate = range.dates[initialIdx];
                    if (activeDate) {
                      viewRef.current?.applyNodeColors(resolveNode4DColors(active.roots, doc4d, activeDate));
                    }
                    setStatus(`Synced 4D schedule from Sequence (${doc4d.entries.length} entries).`);
                  } catch (e) {
                    setProblem(`Sequence 4D sync failed: ${e instanceof Error ? e.message : String(e)}`);
                  }
                })();
              }}
            >
              {tr("m3d.syncSeq4d")}
            </button>
            <button
              type="button"
              className={`pnl-btn2 pnl-btn2--sm${watchAmbd ? " active on" : ""}`}
              data-testid="m3d-watch-ambd"
              aria-pressed={watchAmbd}
              title={tr("m3d.watchAmbdTitle")}
              onClick={() => {
                void (async () => {
                  if (activeModelPathRef.current) {
                    setWatchAmbd((v) => !v);
                    return;
                  }
                  try {
                    if (hasTauri()) {
                      const picked = await pickAnyFile();
                      if (!picked) return;
                      const bytes = new Uint8Array(await readFileBytes(picked));
                      const st = await statFile(picked);
                      activeModelPathRef.current = picked;
                      activeModelMtimeRef.current = st?.modified || st?.size || 0;
                      const name = picked.split(/[\\/]/).pop() ?? "model.ambd";
                      await load(name, bytes);
                      setWatchAmbd(true);
                      setStatus(`Watching ${name} for live updates.`);
                    } else {
                      const picked = await pickOpenFileWithHandle(".ambd,.json");
                      if (!picked) {
                        setStatus("Live .ambd file watch requires Desktop or a Chromium browser.");
                        return;
                      }
                      activeModelPathRef.current = picked.path;
                      activeModelMtimeRef.current = picked.modified || picked.bytes.byteLength;
                      await load(picked.name, picked.bytes);
                      setWatchAmbd(true);
                      setStatus(`Watching ${picked.name} for live updates.`);
                    }
                  } catch (e) {
                    setProblem(`Watch .ambd failed: ${e instanceof Error ? e.message : String(e)}`);
                  }
                })();
              }}
            >
              {watchAmbd ? "Watching .ambd" : "Watch .ambd"}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-save-offline"
              disabled={!activeRawBytesRef.current}
              title={tr("m3d.cacheOfflineTitle")}
              onClick={() => {
                void (async () => {
                  const raw = activeRawBytesRef.current;
                  if (!raw) return;
                  try {
                    await saveOfflineModel({
                      id: active.label,
                      name: active.label,
                      kind: active.kind,
                      bytes: raw,
                    });
                    await refreshOfflineModels();
                    setStatus(`Saved "${active.label}" to offline 3D cache.`);
                  } catch (e) {
                    setProblem(`Offline save failed: ${e instanceof Error ? e.message : String(e)}`);
                  }
                })();
              }}
            >
              Save Offline
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-open-draft-bim"
              title={tr("m3d.openInDraftTitle")}
              onClick={() => {
                const urls = buildDraftHandoffUrls({
                  docName: active.label,
                  workspace: "bim",
                  ...(selected ? { elementId: selected } : {}),
                  ...(selectedPinId ? { pinId: selectedPinId } : {}),
                });
                void openSuiteUrl(hasTauri() ? urls.desktopUrl : urls.webUrl);
                setStatus("Opened handoff to Amalgative Draft BIM Workspace.");
              }}
            >
              Open Draft BIM
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-project-cut-2d"
              disabled={!activeDocId || !active.hasGeometry}
              title={tr("m3d.projectCutTitle")}
              onClick={() => {
                if (!activeDocId) return;
                const parts = viewRef.current?.getMeshParts() ?? [];
                if (parts.length === 0) {
                  setStatus("No 3D mesh geometry loaded to project.");
                  return;
                }
                const doc = useDocumentsStore.getState().getActive();
                const page = Math.max(0, doc?.currentPage ?? 0);
                const rt = docRegistry.get(activeDocId);
                const sz = rt?.pages.get(page);
                const sc = sceneOf(useSceneStore.getState(), activeDocId);
                const resolvedAxis: SectionCutAxis =
                  section.xEnabled && !section.yEnabled && !section.zEnabled
                    ? "x"
                    : section.zEnabled && !section.yEnabled && !section.xEnabled
                      ? "z"
                      : cutAxis;
                setCutAxis(resolvedAxis);
                const projected = projectSectionCutTo2D({
                  parts,
                  box: viewRef.current?.getModelBox() ?? null,
                  section,
                  page,
                  pageSize: { width: sz?.width ?? 612, height: sz?.height ?? 792 },
                  layerId: sc.activeLayerId,
                  author: currentAuthor(),
                  axis: resolvedAxis,
                  alignToModelBox: true,
                });
                if (projected.markups.length === 0) {
                  setStatus(`No triangles intersected cut plane at ${resolvedAxis.toUpperCase()}=${projected.cutElevation}.`);
                  return;
                }
                const prevIds = new Set(lastSectionCutIdsRef.current);
                const staleIds = sc.markups
                  .filter((m) => m.page === page && prevIds.has(m.id))
                  .map((m) => m.id);
                if (staleIds.length > 0) {
                  history.execute(new DeleteMarkupsCommand(activeDocId, staleIds));
                }
                history.execute(new AddMarkupsCommand(activeDocId, projected.markups, "Project 3D Section Cut"));
                lastSectionCutIdsRef.current = projected.markups.map((m) => m.id);
                useSceneStore.getState().setSelection(activeDocId, lastSectionCutIdsRef.current);
                setStatus(
                  `Projected ${projected.segmentsCount} section segment${projected.segmentsCount === 1 ? "" : "s"} (${projected.elementsCount} element${projected.elementsCount === 1 ? "" : "s"}) along ${resolvedAxis.toUpperCase()} to page ${page + 1}.`,
                );
              }}
            >
              Project Cut 2D
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-ambd-diff-btn"
              title={tr("m3d.compareAmbdTitle")}
              onClick={() => ambdDiffFileRef.current?.click()}
            >
              Compare .ambd…
            </button>
            </div>
            {active.hasGeometry && (
              <div className="m3d-clash-rules" data-testid="m3d-clash-rules">
                {ALL_CLASH_PAIRS.map((pair) => {
                  const checked = clashPairs.includes(pair);
                  return (
                    <label key={pair} className="m3d-clash-rule-chk">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setClashPairs((cur) =>
                            e.target.checked
                              ? [...new Set([...cur, pair])]
                              : cur.filter((p) => p !== pair),
                          );
                        }}
                      />
                      <span>{pair.replace(":", " × ")}</span>
                    </label>
                  );
                })}
                <label className="m3d-clash-clearance-lbl">
                  <span>Tol (mm)</span>
                  <input
                    type="number"
                    className="pnl-inp"
                    data-testid="m3d-clash-clearance"
                    style={{ width: 64 }}
                    value={clashClearanceMm}
                    onChange={(e) => setClashClearanceMm(Number(e.target.value) || 0)}
                    title={tr("m3d.clashTolTitle")}
                  />
                </label>
                {(() => {
                  const isMepOnly =
                    clashPairs.length === 2 &&
                    clashPairs.includes("MEP:Structural") &&
                    clashPairs.includes("MEP:Architectural");
                  return (
                    <button
                      type="button"
                      className={`pnl-btn2 pnl-btn2--sm${isMepOnly ? " active" : ""}`}
                      data-testid="m3d-clash-mep-preset"
                      onClick={() =>
                        setClashPairs(
                          isMepOnly ? [...ALL_CLASH_PAIRS] : ["MEP:Structural", "MEP:Architectural"],
                        )
                      }
                    >
                      {isMepOnly ? tr("m3d.allPairs") : tr("m3d.mepOnly")}
                    </button>
                  );
                })()}
              </div>
            )}
          </div>
          {ambdDiff ? (
            <div className="m3d-props" data-testid="m3d-ambd-diff-summary">
              <div className="pnl-kv">
                <span>{ambdDiff.summaryLine}</span>
                <span className="pnl-btnrow">
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    disabled={!activeDocId || ambdDiff.added.length + ambdDiff.modified.length + ambdDiff.removed.length === 0}
                    onClick={() => {
                      if (!activeDocId) return;
                      const doc = useDocumentsStore.getState().getActive();
                      const page = Math.max(0, doc?.currentPage ?? 0);
                      const rt = docRegistry.get(activeDocId);
                      const sz = rt?.pages.get(page);
                      const sc = sceneOf(useSceneStore.getState(), activeDocId);
                      const diffPins = buildPinsFromAmbdDiff(ambdDiff, {
                        page,
                        pageSize: { width: sz?.width ?? 612, height: sz?.height ?? 792 },
                        layerId: sc.activeLayerId,
                        author: currentAuthor(),
                      });
                      if (diffPins.length === 0) return;
                      history.execute(new AddMarkupsCommand(activeDocId, diffPins, "Pin BIM Diffs"));
                      useSceneStore.getState().setSelection(activeDocId, diffPins.map((m) => m.id));
                      setStatus(`Pinned ${diffPins.length} BIM revision change${diffPins.length === 1 ? "" : "s"} on page ${page + 1}.`);
                    }}
                  >
                    Pin Diffs
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    onClick={() => {
                      if (viewRef.current) {
                        if (baseAmbdPartsRef.current.length > 0) viewRef.current.loadMeshes(baseAmbdPartsRef.current);
                        viewRef.current.applyNodeColors(null);
                      }
                      setAmbdDiffFilter("all");
                      setAmbdDiff(null);
                    }}
                  >
                    Clear
                  </button>
                </span>
              </div>
              <div className="pnl-btnrow pnl-btnrow--wrap">
                {(["all", "added", "modified", "removed"] as const).map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    className={`pnl-btn2 pnl-btn2--sm${ambdDiffFilter === kind ? " active" : ""}`}
                    data-testid={`m3d-diff-filter-${kind}`}
                    onClick={() => {
                      setAmbdDiffFilter(kind);
                      viewRef.current?.applyNodeColors(buildAmbdDiffColorMap(ambdDiff, kind));
                    }}
                  >
                    {kind === "all"
                      ? "All"
                      : kind === "added"
                        ? `Added (${ambdDiff.added.length})`
                        : kind === "modified"
                          ? `Modified (${ambdDiff.modified.length})`
                          : `Removed (${ambdDiff.removed.length})`}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {schedDoc && schedDates.length > 0 ? (
            <div className="m3d-4d-scrub" data-testid="m3d-4d-scrub">
              <div className="pnl-kv">
                <span>4D Date: {schedDates[schedIdx]}</span>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="m3d-4d-reset"
                  onClick={() => {
                    setSchedDoc(null);
                    setSchedDates([]);
                    viewRef.current?.applyNodeColors(null);
                  }}
                >
                  Clear 4D
                </button>
              </div>
              <input
                type="range"
                className="m3d-4d-range"
                min={0}
                max={Math.max(0, schedDates.length - 1)}
                value={schedIdx}
                aria-label="4D Schedule Date Scrubber"
                onChange={(e) => {
                  const idx = Number(e.target.value) || 0;
                  setSchedIdx(idx);
                  const d = schedDates[idx];
                  if (d && active) {
                    viewRef.current?.applyNodeColors(resolveNode4DColors(active.roots, schedDoc, d));
                  }
                }}
              />
            </div>
          ) : null}
          {active.storeys.length > 0 ? (
            <div className="pnl-kv" data-testid="model3d-storey-cut">
              <span>{tr("m3d.storeyCut")}</span>
              <Select
                ariaLabel="Storey quick cut"
                value={storeyCutId}
                onChange={(id) => {
                  setStoreyCutId(id);
                  if (!id) {
                    const next = { ...section, yEnabled: false, yPct: 100 };
                    setSection(next);
                    viewRef.current?.setSectionState(next);
                    persistEntry(active.label, { section: next });
                    return;
                  }
                  const stIdx = active.storeys.findIndex((s) => s.nodeId === id);
                  const box = viewRef.current?.getModelBox();
                  if (stIdx < 0 || !box) return;
                  const st = active.storeys[stIdx]!;
                  const nextElev = active.storeys[stIdx + 1]?.elevation ?? st.elevation + 3.0;
                  const cutY = st.elevation + Math.min(2.6, Math.max(0.5, (nextElev - st.elevation) * 0.85));
                  const spanY = Math.max(0.001, box.max[1] - box.min[1]);
                  const pct = Math.max(5, Math.min(100, Math.round(((cutY - box.min[1]) / spanY) * 100)));
                  const next = { ...section, yEnabled: true, yPct: pct };
                  setSection(next);
                  viewRef.current?.setSectionState(next);
                  persistEntry(active.label, { section: next });
                }}
                options={[
                  { value: "", label: tr("m3d.allStoreys") },
                  ...active.storeys.map((st) => ({ value: st.nodeId, label: st.label })),
                ]}
              />
            </div>
          ) : null}
          {sectionOpen ? (
            <div className="m3d-props" data-testid="model3d-section">
              <div className="m3d-preset-row" data-testid="m3d-section-presets">
                {(
                  [
                    ["plan", "Plan Cut"],
                    ["ns", "N-S"],
                    ["ew", "E-W"],
                    ["cutaway", "Cutaway"],
                    ["reset", "Reset"],
                  ] as ReadonlyArray<[SectionPresetId, string]>
                ).map(([presetId, presetLabel]) => (
                  <button
                    key={presetId}
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid={`m3d-preset-${presetId}`}
                    onClick={() => {
                      const st = active.storeys.find((x) => x.nodeId === storeyCutId);
                      const mbox = viewRef.current?.getModelBox() ?? null;
                      const storeyRatio =
                        st && mbox && mbox.max[1] > mbox.min[1]
                          ? (st.elevation - mbox.min[1]) / (mbox.max[1] - mbox.min[1])
                          : undefined;
                      const applied = applySectionPreset(presetId, { storeyRatio });
                      if (presetId === "reset") setStoreyCutId("");
                      setSection(applied.section);
                      viewRef.current?.setSectionState(applied.section);
                      viewRef.current?.setView(applied.view);
                      persistEntry(active.label, { section: applied.section });
                    }}
                  >
                    {presetLabel}
                  </button>
                ))}
              </div>
              {(
                [
                  ["X", "xEnabled", "xPct", "xFlip", 0] as const,
                  ["Y", "yEnabled", "yPct", "yFlip", 1] as const,
                  ["Z", "zEnabled", "zPct", "zFlip", 2] as const,
                ]
              ).map(([axisLabel, enKey, pctKey, flipKey, axisIdx]) => {
                const mbox = viewRef.current?.getModelBox() ?? null;
                const coordText =
                  section[enKey] && mbox
                    ? formatSectionCutCoord(section[pctKey], mbox.min[axisIdx], mbox.max[axisIdx], active.unitLabel)
                    : `${section[pctKey]}%`;
                return (
                  <div className="pnl-kv" key={axisLabel}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <input
                        type="checkbox"
                        checked={section[enKey]}
                        onChange={(e) => {
                          const next = { ...section, [enKey]: e.target.checked };
                          setSection(next);
                          viewRef.current?.setSectionState(next);
                          persistEntry(active.label, { section: next });
                        }}
                      />
                      <span>{axisLabel} Cut</span>
                    </label>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <input
                        type="range"
                        className="m3d-range"
                        min={0}
                        max={100}
                        value={section[pctKey]}
                        disabled={!section[enKey]}
                        aria-label={`${axisLabel} section plane position`}
                        onChange={(e) => {
                          const next = { ...section, [pctKey]: Number(e.target.value) };
                          setSection(next);
                          viewRef.current?.setSectionState(next);
                          persistEntry(active.label, { section: next });
                        }}
                      />
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        disabled={!section[enKey]}
                        title={`Flip ${axisLabel} cut direction`}
                        aria-pressed={!!section[flipKey]}
                        onClick={() => {
                          const next = { ...section, [flipKey]: !section[flipKey] };
                          setSection(next);
                          viewRef.current?.setSectionState(next);
                          persistEntry(active.label, { section: next });
                        }}
                      >
                        ⇄
                      </button>
                      <span>{coordText}</span>
                    </span>
                  </div>
                );
              })}
              <div className="pnl-btnrow">
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  onClick={() => {
                    setStoreyCutId("");
                    setSection(DEFAULT_SECTION_STATE);
                    viewRef.current?.setSectionState(DEFAULT_SECTION_STATE);
                    persistEntry(active.label, { section: DEFAULT_SECTION_STATE });
                  }}
                >
                  Reset cuts
                </button>
              </div>
              {section.boxEnabled ? (
                <>
                  {(
                    [
                      ["X Min", "minXPct", 0],
                      ["X Max", "maxXPct", 100],
                      ["Y Min", "minYPct", 0],
                      ["Y Max", "maxYPct", 100],
                      ["Z Min", "minZPct", 0],
                      ["Z Max", "maxZPct", 100],
                    ] as const
                  ).map(([lbl, key, def]) => (
                    <div className="pnl-kv" key={key}>
                      <span>{lbl}</span>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <input
                          type="range"
                          className="m3d-range"
                          min={0}
                          max={100}
                          value={section[key] ?? def}
                          aria-label={`${lbl} section box`}
                          onChange={(e) => {
                            const next = { ...section, [key]: Number(e.target.value) };
                            setSection(next);
                            viewRef.current?.setSectionState(next);
                            persistEntry(active.label, { section: next });
                          }}
                        />
                        <span>{section[key] ?? def}%</span>
                      </span>
                    </div>
                  ))}
                </>
              ) : null}
            </div>
          ) : null}
          {measureActive || measurePts.length > 0 ? (
            <div className="pnl-kv" data-testid="m3d-measure-readout">
              <span>
                {measurePts.length === 2
                  ? `3D Dist: ${formatDistance3D(measurePoints3D(measurePts[0], measurePts[1]), active.unitLabel)}`
                  : measurePts.length === 1
                    ? "Pick second 3D point on model…"
                    : "Pick first 3D point on model…"}
              </span>
              {measurePts.length > 0 ? (
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  onClick={() => {
                    setMeasurePts([]);
                    viewRef.current?.setMeasurePoints([]);
                  }}
                >
                  Clear
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="pnl-btnrow pnl-btnrow--wrap" data-testid="model3d-viewpoints">
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-save-viewpoint-btn"
              onClick={() => {
                const cam = viewRef.current?.getCameraState();
                if (!cam) return;
                const vp: SavedViewpoint = {
                  id: `vp-${Date.now()}-${viewpoints.length}`,
                  name: `View ${viewpoints.length + 1}`,
                  orbit: cam.orbit,
                  target: cam.target,
                  projection,
                  section: { ...section },
                };
                const next = [...viewpoints, vp];
                setViewpoints(next);
                setActiveViewpointId(vp.id);
                persistEntry(active.label, { viewpoints: next });
              }}
            >
              + Save View
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="m3d-link-sheet"
              disabled={!activeDocId}
              title={activeDocId ? "Link selected 3D element (or view) to current PDF page" : "Open a PDF first"}
              onClick={() => linkCurrent2DSheet()}
            >
              + Link Sheet
            </button>
            {viewpoints.map((vp) => (
              <span key={vp.id} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  onClick={() => {
                    const nextProj = vp.projection ?? projection;
                    const nextSec = vp.section ?? section;
                    setActiveViewpointId(vp.id);
                    if (vp.projection) {
                      setProjection(vp.projection);
                      viewRef.current?.setProjection(vp.projection);
                    }
                    if (vp.section) {
                      setSection(vp.section);
                      viewRef.current?.setSectionState(vp.section);
                    }
                    viewRef.current?.setCameraState(vp);
                    persistEntry(active.label, { projection: nextProj, section: nextSec });
                  }}
                >
                  {vp.name}
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  aria-label={`Remove ${vp.name}`}
                  onClick={() => {
                    const next = viewpoints.filter((item) => item.id !== vp.id);
                    setViewpoints(next);
                    persistEntry(active.label, { viewpoints: next });
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
          {modelDims ? (
            <div className="pnl-sub" data-testid="model3d-dims">
              Bounds (W × H × D): {modelDims}
              {selected && viewRef.current?.getNodeBox(selected)
                ? ` · Selected: ${formatBoxDimensions(viewRef.current.getNodeBox(selected)!)}`
                : ""}
            </div>
          ) : null}
          {sheetLinks.length > 0 ? (
            <div className="m3d-props" data-testid="model3d-sheetlinks">
              <div className="pnl-sub">2D Sheet Links ({sheetLinks.length})</div>
              {sheetLinks.map((sl) => (
                <div className="pnl-kv" key={sl.id}>
                  <span>{sl.label} → {sl.sheetLabel ?? `p.${sl.page + 1}`}</span>
                  <span className="pnl-btnrow">
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      disabled={!activeDocId}
                      onClick={() => {
                        if (!activeDocId) return;
                        revealOnPage({
                          docId: activeDocId,
                          page: sl.page,
                          ...(sl.rect ? { rect: { minX: sl.rect.x, minY: sl.rect.y, maxX: sl.rect.x + sl.rect.width, maxY: sl.rect.y + sl.rect.height } } : {}),
                          mode: "fitPage",
                        });
                      }}
                    >
                      2D
                    </button>
                    {sl.nodeId ? (
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => {
                          setSelected(sl.nodeId!);
                          viewRef.current?.frame(sl.nodeId!);
                        }}
                      >
                        3D
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      aria-label={`Remove link ${sl.label}`}
                      onClick={() => {
                        const next = sheetLinks.filter((x) => x.id !== sl.id);
                        setSheetLinks(next);
                        persistEntry(active.label, { sheetLinks: next });
                      }}
                    >
                      ×
                    </button>
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          {offlineModels.length > 0 ? (
            <div className="m3d-offline-bar" data-testid="m3d-offline-models">
              <div className="pnl-kv">
                <strong>Offline 3D Models ({offlineModels.length})</strong>
              </div>
              {offlineModels.map((om) => (
                <div className="pnl-kv" key={om.id}>
                  <button
                    type="button"
                    className="pnl-linkbtn"
                    onClick={() => {
                      void (async () => {
                        const ab = await loadOfflineModelBytes(om.id);
                        if (!ab) {
                          setProblem(`Offline model "${om.name}" not found.`);
                          return;
                        }
                        await load(om.name, new Uint8Array(ab));
                        setStatus(`Opened offline 3D model "${om.name}".`);
                      })();
                    }}
                  >
                    {om.name} ({om.kind})
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    onClick={() => {
                      void (async () => {
                        await deleteOfflineModel(om.id);
                        await refreshOfflineModels();
                      })();
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {pins.length > 0 ? (() => {
            const hasAnyPriority = pins.some((p) => Boolean(p.priority));
            const priorityLevels = ["Low", "Normal", "High", "Critical"] as const;
            const priorityLabel = (lvl: string) => {
              const lower = lvl.toLowerCase();
              if (lower === "low") return tr("m3d.priorityLow");
              if (lower === "high") return tr("m3d.priorityHigh");
              if (lower === "critical") return tr("m3d.priorityCritical");
              return lower === "normal" ? tr("m3d.priorityNormal") : lvl;
            };
            const commitPinAssignee = (pinId: string) => {
              const trimmed = pinAssigneeDraft.trim();
              const next = pins.map((p) => {
                if (p.id !== pinId) return p;
                const { assignedTo: _prev, ...rest } = p;
                return trimmed ? { ...rest, assignedTo: trimmed } : rest;
              });
              setPins(next);
              viewRef.current?.setPins(next, selectedPinId);
              persistEntry(active.label, { pins: next });
              setEditingPinAssigneeId(null);
              setPinAssigneeDraft("");
            };
            const visiblePins =
              pinPriorityFilter === "all"
                ? pins
                : pins.filter((p) => (p.priority ?? "Normal").toLowerCase() === pinPriorityFilter.toLowerCase());
            return (
            <div className="m3d-props" data-testid="model3d-pins">
              <div className="pnl-sub">3D Issue Pins ({visiblePins.length}/{pins.length})</div>
              {hasAnyPriority && (
                <div className="pnl-row-wrap" data-testid="m3d-pin-priority-filter">
                  {["all", ...priorityLevels].map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      className={`pnl-btn2 pnl-btn2--sm${pinPriorityFilter === lvl ? " active" : ""}`}
                      onClick={() => setPinPriorityFilter(lvl)}
                    >
                      {lvl === "all" ? "All" : priorityLabel(lvl)}
                    </button>
                  ))}
                </div>
              )}
              <div className="m3d-pin-list">
                {visiblePins.map((pin) => (
                  <div
                    key={pin.id}
                    className={`m3d-pin-item${selectedPinId === pin.id ? " selected" : ""}`}
                    data-testid={`m3d-pin-${pin.id}`}
                  >
                    <div className="m3d-pin-head">
                      <span className="m3d-pin-title">{pin.title}</span>
                      {pin.comments && pin.comments.length > 0 && (
                        <span className="m3d-pin-comments" title={tr("m3d.bcfCommentsTitle")}>
                          {pin.comments.length} cmt
                        </span>
                      )}
                      <span className={`m3d-pin-badge ${pin.status}`}>{pin.status}</span>
                    </div>
                    {pin.elementName ? <div className="hint">{pin.elementName}</div> : null}
                    {(pin.priority || pin.assignedTo) ? (
                      <div className="hint">
                        {[
                          pin.priority ? `${tr("m3d.priority")}: ${priorityLabel(pin.priority)}` : "",
                          pin.assignedTo ? `${tr("m3d.assigned")}: ${pin.assignedTo}` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    ) : null}
                    {editingPinAssigneeId === pin.id ? (
                      <div className="pnl-row-wrap">
                        <input
                          type="text"
                          className="pnl-inp"
                          autoFocus
                          data-testid={`m3d-pin-assign-input-${pin.id}`}
                          placeholder={tr("m3d.assigneePlaceholder")}
                          value={pinAssigneeDraft}
                          onChange={(e) => setPinAssigneeDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitPinAssignee(pin.id);
                            else if (e.key === "Escape") {
                              setEditingPinAssigneeId(null);
                              setPinAssigneeDraft("");
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="pnl-btn2 pnl-btn2--sm"
                          onClick={() => commitPinAssignee(pin.id)}
                        >
                          Save
                        </button>
                      </div>
                    ) : null}
                    <div className="pnl-btnrow pnl-btnrow--wrap">
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => {
                          setSelectedPinId(pin.id);
                          viewRef.current?.setPins(pins, pin.id);
                          viewRef.current?.framePoint(pin.pos, { direction: pin.cameraDirection, fov: pin.cameraFov });
                          if (pin.elementId) {
                            setSelected(pin.elementId);
                            viewRef.current?.select(pin.elementId);
                          }
                        }}
                      >
                        Focus 3D
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid={`m3d-pin-priority-${pin.id}`}
                        title={tr("m3d.cyclePriorityTitle")}
                        onClick={() => {
                          const curIdx = priorityLevels.findIndex(
                            (l) => l.toLowerCase() === (pin.priority ?? "Normal").toLowerCase(),
                          );
                          const nextPri = priorityLevels[(curIdx + 1) % priorityLevels.length]!;
                          const next = pins.map((p) => (p.id === pin.id ? { ...p, priority: nextPri } : p));
                          setPins(next);
                          viewRef.current?.setPins(next, selectedPinId);
                          persistEntry(active.label, { pins: next });
                        }}
                      >
                        {priorityLabel(pin.priority ?? "Normal")}
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        data-testid={`m3d-pin-assign-${pin.id}`}
                        title={tr("m3d.editAssigneeTitle")}
                        onClick={() => {
                          if (editingPinAssigneeId === pin.id) {
                            setEditingPinAssigneeId(null);
                            setPinAssigneeDraft("");
                          } else {
                            setEditingPinAssigneeId(pin.id);
                            setPinAssigneeDraft(pin.assignedTo ?? "");
                          }
                        }}
                      >
                        {tr("m3d.assign")}
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => {
                          const nextStatus: "open" | "resolved" = pin.status === "open" ? "resolved" : "open";
                          const next = pins.map((p) => (p.id === pin.id ? { ...p, status: nextStatus } : p));
                          setPins(next);
                          viewRef.current?.setPins(next, selectedPinId);
                          persistEntry(active.label, { pins: next });
                        }}
                      >
                        {pin.status === "open" ? "Resolve" : "Reopen"}
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        disabled={!activeDocId}
                        onClick={() => {
                          if (!activeDocId) return;
                          if (pin.linkedPage !== undefined && pin.linkedMarkupId) {
                            revealOnPage({ docId: activeDocId, page: pin.linkedPage, mode: "fitPage" });
                            useSceneStore.getState().setSelection(activeDocId, [pin.linkedMarkupId]);
                            return;
                          }
                          const doc = useDocumentsStore.getState().getActive();
                          const page = Math.max(0, doc?.currentPage ?? 0);
                          const sc = sceneOf(useSceneStore.getState(), activeDocId);
                          const callout: CalloutMarkup = {
                            id: newId(),
                            type: "callout",
                            page,
                            layerId: sc.activeLayerId,
                            author: currentAuthor(),
                            createdAt: Date.now(),
                            subject: `3D Pin: ${pin.title}`,
                            content: `${pin.title}${pin.elementName ? ` (${pin.elementName})` : ""}`,
                            fontFamily: "sans-serif",
                            fontSize: 10,
                            textColor: "#b91c1c",
                            bold: false,
                            italic: false,
                            underline: false,
                            align: "left",
                            lineHeight: 1.25,
                            x: 160,
                            y: 620,
                            width: 150,
                            height: 36,
                            leaders: [[{ x: 160, y: 638 }, { x: 116, y: 610 }]],
                            strokeColor: "#dc2626",
                            fillColor: "#fef2f2",
                            strokeWidth: 1.5,
                            strokeOpacity: 1,
                            fillOpacity: 0.9,
                            lineStyle: "solid",
                            bimPinId: pin.id,
                            ...(pin.elementId ? { bimElementId: pin.elementId } : {}),
                            ...(pin.viewpointId ? { bimViewpointId: pin.viewpointId } : {}),
                          };
                          history.execute(new AddMarkupCommand(activeDocId, callout));
                          useSceneStore.getState().setSelection(activeDocId, [callout.id]);
                          const next = pins.map((p) =>
                            p.id === pin.id ? { ...p, linkedMarkupId: callout.id, linkedPage: page } : p,
                          );
                          setPins(next);
                          persistEntry(active.label, { pins: next });
                          setStatus(`Linked pin "${pin.title}" to 2D callout on page ${page + 1}.`);
                        }}
                      >
                        {pin.linkedMarkupId ? "Show 2D" : "Link 2D"}
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => {
                          void (async () => {
                            const msg = `[3D Pin · ${pin.status.toUpperCase()}] ${pin.title}${pin.elementName ? ` on ${pin.elementName}` : ""} @ (${pin.pos.map((v) => v.toFixed(2)).join(", ")})`;
                            const hErr = await sendHuddleChat(msg, { tagCurrentPage: true });
                            if (!hErr) {
                              setStatus(`Posted pin "${pin.title}" to Huddle chat.`);
                              return;
                            }
                            const pErr = await sendPlanroomChat(msg, { tagCurrentPage: true });
                            if (!pErr) {
                              setStatus(`Posted pin "${pin.title}" to Plan Room chat.`);
                              return;
                            }
                            await navigator.clipboard?.writeText(msg).catch(() => {});
                            setStatus(`Copied 3D pin note for chat (not in a Huddle/Plan Room).`);
                          })();
                        }}
                      >
                        Chat
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => {
                          void (async () => {
                            const docId = activeDocIdRef.current;
                            const pr = currentPlanroomSession();
                            const prEntry = docId ? Object.entries(usePlanroomStore.getState().rooms).find(([, r]) => r.localDocId === docId) : undefined;
                            const hu = currentHuddleSession();
                            const huEntry = docId ? Object.entries(useHuddleStore.getState().rooms).find(([, r]) => r.localDocId === docId) : undefined;
                            let url = `https://redline.amalgative.com/?pinId=${encodeURIComponent(pin.id)}${pin.linkedPage !== undefined ? `&page=${pin.linkedPage + 1}` : ""}`;
                            if (pr && prEntry) {
                              const saved = useSettingsStore.getState().settings.collab.planrooms.find((p) => p.planroomId === pr.planroomId);
                              if (saved?.code) {
                                url = buildCollabHandoffUrls({
                                  kind: "planroom",
                                  server: pr.base,
                                  code: saved.code,
                                  fileId: prEntry[0],
                                  pinId: pin.id,
                                  ...(pin.linkedPage !== undefined ? { page: pin.linkedPage } : {}),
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
                                  pinId: pin.id,
                                  ...(pin.linkedPage !== undefined ? { page: pin.linkedPage } : {}),
                                }).webUrl;
                              }
                            }
                            await navigator.clipboard?.writeText(url).catch(() => {});
                            setStatus(`Copied deep link for pin "${pin.title}".`);
                          })();
                        }}
                      >
                        Link
                      </button>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        aria-label={`Remove pin ${pin.title}`}
                        onClick={() => {
                          const next = pins.filter((p) => p.id !== pin.id);
                          setPins(next);
                          const nextSel = selectedPinId === pin.id ? null : selectedPinId;
                          setSelectedPinId(nextSel);
                          viewRef.current?.setPins(next, nextSel);
                          persistEntry(active.label, { pins: next });
                        }}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            );
          })() : null}
        </>
      ) : null}

      {status ? (
        <div className="pnl-note" data-testid="model3d-status">
          {status}
        </div>
      ) : null}

      {problem ? (
        <div className="pnl-note pnl-note--warn" data-testid="model3d-problem">
          {problem}
        </div>
      ) : null}

      {placingName ? (
        <div className="pnl-btnrow">
          <button className="tool" disabled={busy} onClick={() => void placeAtDefault()}>
            Place at default size
          </button>
          <button className="tool" disabled={busy} onClick={cancelPlacement}>
            Cancel
          </button>
        </div>
      ) : null}

      {active ? (
        <div className="pnl-note" data-testid="model3d-summary">
          <strong>{active.label}</strong> — {active.line}
        </div>
      ) : null}

      {active?.cdSheets?.length ? (
        <details className="pnl-collapsible" data-testid="m3d-cd-sheets">
          <summary className="pnl-subhead">CD Sheets ({active.cdSheets.length})</summary>
          {active.cdSheets.slice(0, 20).map((sh) => (
            <div key={sh.id} className="pnl-note">
              <strong>{sh.number}</strong> {sh.name}
              {sh.paperSize ? ` · ${sh.paperSize}` : ""}
              {sh.viewportCount ? ` (${sh.viewportCount} vp)` : ""}
            </div>
          ))}
        </details>
      ) : null}

      {active?.worksets?.length ? (
        <details className="pnl-collapsible" data-testid="m3d-worksets">
          <summary className="pnl-subhead">Worksets ({active.worksets.length})</summary>
          {active.worksets.map((ws) => (
            <div key={ws.id} className="pnl-note">
              <strong>{ws.name}</strong> · {ws.discipline}
              {ws.owner ? ` · ${ws.owner}` : ""} ({ws.elementCount})
              {ws.lockedBy ? ` · locked by ${ws.lockedBy}` : ""}
            </div>
          ))}
        </details>
      ) : null}

      {active?.sectionViews?.length ? (
        <details className="pnl-collapsible" data-testid="m3d-section-views">
          <summary className="pnl-subhead">Draft Section Views ({active.sectionViews.length})</summary>
          <div className="pnl-row-wrap">
            {active.sectionViews.map((sv) => (
              <button
                key={sv.id}
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                title={`Apply ${sv.axis.toUpperCase()} cut at ${sv.cutCoordM} m`}
                onClick={() => {
                  const next: SectionState = {
                    ...sectionRef.current,
                    xEnabled: sv.axis === "x",
                    xPct: sv.axis === "x" ? 50 : sectionRef.current.xPct,
                    xFlip: sv.axis === "x" ? sv.flip : sectionRef.current.xFlip,
                    zEnabled: sv.axis === "z",
                    zPct: sv.axis === "z" ? 50 : sectionRef.current.zPct,
                    zFlip: sv.axis === "z" ? sv.flip : sectionRef.current.zFlip,
                  };
                  setSection(next);
                  persistEntry(active.label, { section: next });
                }}
              >
                {sv.name} ({sv.axis.toUpperCase()})
              </button>
            ))}
          </div>
        </details>
      ) : null}

      {active?.specItemCount ? (
        <div className="pnl-note" data-testid="m3d-spec-badge">
          Embedded <code>.amspec</code>: {active.specItemCount} spec item{active.specItemCount === 1 ? "" : "s"}
        </div>
      ) : null}

      {(() => {
        if (!active?.roots?.length) return null;
        const mepMap = new Map<string, string[]>();
        const walkMep = (nodes: readonly BimNode[]) => {
          for (const n of nodes) {
            const sys = n.properties?.MepSystem;
            if (typeof sys === "string" && sys.trim()) {
              const k = sys.trim().toLowerCase();
              const arr = mepMap.get(k) ?? [];
              arr.push(n.id);
              mepMap.set(k, arr);
            }
            if (n.children.length) walkMep(n.children);
          }
        };
        walkMep(active.roots);
        if (mepMap.size === 0) return null;
        const sysLabels: Record<string, string> = {
          supply_air: "Supply Air",
          return_air: "Return Air",
          cold_water: "Cold Water",
          hot_water: "Hot Water",
          sanitary: "Sanitary",
          conduit: "Conduit",
        };
        const sysColors: Record<string, string> = {
          supply_air: "#0284c7",
          return_air: "#0ea5e9",
          cold_water: "#2563eb",
          hot_water: "#dc2626",
          sanitary: "#16a34a",
          conduit: "#d97706",
        };
        let totalRuns = 0;
        for (const ids of mepMap.values()) totalRuns += ids.length;
        return (
          <details className="pnl-collapsible" open data-testid="m3d-mep-systems">
            <summary className="pnl-subhead">{tr("m3d.mepSystems")} ({totalRuns})</summary>
            <div className="pnl-row-wrap">
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${!activeMepFilter ? " active" : ""}`}
                data-testid="m3d-mep-chip-all"
                onClick={() => {
                  setActiveMepFilter(null);
                  applyVis(hiddenIds, null, xray, selected);
                }}
              >
                All
              </button>
              {[...mepMap.entries()].map(([sys, ids]) => (
                <button
                  key={sys}
                  type="button"
                  className={`pnl-btn2 pnl-btn2--sm${activeMepFilter === sys ? " active" : ""}`}
                  data-testid={`m3d-mep-chip-${sys}`}
                  onClick={() => {
                    setActiveMepFilter(sys);
                    applyVis(hiddenIds, new Set(ids), xray, selected);
                  }}
                >
                  {sysLabels[sys] ?? sys} ({ids.length})
                </button>
              ))}
              <button
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${mepLegendOpen ? " active" : ""}`}
                data-testid="m3d-mep-legend-toggle"
                aria-pressed={mepLegendOpen}
                onClick={() => setMepLegendOpen((v) => !v)}
              >
                Legend
              </button>
            </div>
            {mepLegendOpen ? (
              <div className="pnl-row-wrap" data-testid="m3d-mep-legend">
                {[...mepMap.keys()].map((sys) => (
                  <span key={sys} className="pnl-sub">
                    <span
                      style={{
                        display: "inline-block",
                        width: 8,
                        height: 8,
                        background: sysColors[sys] ?? "#64748b",
                        marginRight: 4,
                        verticalAlign: "middle",
                      }}
                    />
                    {sysLabels[sys] ?? sys}
                  </span>
                ))}
              </div>
            ) : null}
          </details>
        );
      })()}

      {/* ⚠⚠ §H10.1a's ruling, on screen. An IFC tree beside an empty canvas with
          no sentence would be read as a renderer that failed; §H10.3 makes the
          same demand of the PRC case — "not a blank panel". */}
      {active?.note ? (
        <div className="pnl-note pnl-note--warn" data-testid="model3d-nogeometry">
          {active.note}
        </div>
      ) : null}

      {/* ⚠ A dangling reference or a duplicate instance id does not stop the
          read, and saying nothing about it would make a partial tree look
          complete. The COUNT is the honest headline; the first one is the
          example that makes it actionable. */}
      {active?.warnings.length ? (
        <div className="pnl-sub" data-testid="model3d-warnings">
          {active.warnings.length} warning{active.warnings.length === 1 ? "" : "s"}: {active.warnings[0]}
        </div>
      ) : null}

      {/* ⚠⚠ §H10.3: "For a PDF whose only 3D content is PRC, the tree is empty
          and says so … Not a blank panel." This is that sentence, and it is the
          honest-degrade half of §H10.1 made visible. */}
      {degrade ? (
        <div className="pnl-note pnl-note--warn" data-testid="model3d-degrade">
          {degrade}
        </div>
      ) : null}

      {models.length > 1 ? (
        <div className="m3d-sources" data-testid="model3d-sources">
          {models.map((m) => (
            <button
              key={`${m.source}:${m.name}`}
              className={`pnl-btn2 pnl-btn2--sm${active?.label === m.name ? " active" : ""}`}
              onClick={() => void load(m.name, m.bytes)}
            >
              {m.name}
            </button>
          ))}
        </div>
      ) : null}

      {nodes.length >= 2 ? (
        <div className="pnl-row-wrap" data-testid="m3d-tree-filter-wrap">
          <input
            className="pnl-inp"
            data-testid="m3d-tree-filter"
            type="text"
            value={treeFilter}
            placeholder={tr("m3d.filterTreePlaceholder")}
            aria-label={tr("m3d.filterTreeAria")}
            onChange={(e) => setTreeFilter(e.target.value)}
          />
          {treeFilter ? (
            <>
              <span className="hint" data-testid="m3d-tree-filter-count">
                {visibleNodes.length}/{nodes.length}
              </span>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="m3d-tree-filter-clear"
                aria-label={tr("m3d.clearTreeAria")}
                onClick={() => setTreeFilter("")}
              >
                ×
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {nodes.length ? (
        <ul className="m3d-tree" ref={treeRef} data-testid="model3d-tree" aria-label={tr("m3d.treeAria")}>
          {visibleNodes.map(({ node, depth }) => (
            <li key={node.id}>
              <button
                className={`m3d-node${selected === node.id ? " active" : ""}`}
                /* ⚠ The pick's scroll target, and the SAME string the selection
                   is keyed on. A probe also reads it, so the row a canvas click
                   selected can be named rather than counted. */
                data-node-id={node.id}
                style={{ paddingLeft: `${6 + (q ? 0 : depth) * 14}px` }}
                onClick={() => frameNode(node)}
                /* ⚠ `preventDefault` is what distinguishes a row from empty
                   space — `opensBackgroundMenu` reads exactly this, and without
                   it both menus open and the second paints over the first. */
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSelected(node.id);
                  setRowMenu({ x: e.clientX, y: e.clientY, node });
                }}
                aria-pressed={selected === node.id}
              >
                {node.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {lastClashes.length > 0 && active && (() => {
        const groups = groupBimClashes(lastClashes, clashStatuses);
        const visibleGroups = groups
          .map((g) => ({
            ...g,
            items: clashFilter === "all" ? g.items : g.items.filter((c) => (clashStatuses[c.id] ?? "open") === clashFilter),
          }))
          .filter((g) => g.items.length > 0);
        return (
          <div className="m3d-clash-groups" data-testid="m3d-clash-groups">
            <div className="pnl-row-wrap">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                onClick={() => setClashGroupsOpen((v) => !v)}
              >
                {clashGroupsOpen ? "▾" : "▸"} Clashes ({lastClashes.length})
              </button>
              <Select<"all" | ClashStatus>
                className="pnl-inp"
                ariaLabel="Filter clashes by status"
                value={clashFilter}
                onChange={setClashFilter}
                options={[
                  { value: "all", label: "All" },
                  { value: "open", label: "Open" },
                  { value: "approved", label: "Approved" },
                  { value: "resolved", label: "Resolved" },
                ]}
              />
            </div>
            {clashGroupsOpen && visibleGroups.map((g) => (
              <div className="m3d-clash-group" key={g.key}>
                <div className="pnl-row-wrap">
                  <strong>{g.label}</strong>
                  <span className="hint">
                    {g.openCount} open · {g.approvedCount} approved · {g.resolvedCount} resolved
                  </span>
                </div>
                {g.items.map((c) => {
                  const st = clashStatuses[c.id] ?? "open";
                  return (
                    <div className="m3d-clash-row" key={c.id}>
                      <button
                        type="button"
                        className="pnl-linkbtn"
                        onClick={() => {
                          setSelectedPinId(c.id);
                          viewRef.current?.setPins(pins, c.id);
                          viewRef.current?.framePoint(c.point, { animate: true });
                        }}
                      >
                        {c.aName} × {c.bName}
                      </button>
                      <Select<ClashStatus>
                        className="pnl-inp"
                        ariaLabel={`Status for ${c.aName} vs ${c.bName}`}
                        value={st}
                        onChange={(nextSt) => {
                          const nextStatuses = { ...clashStatuses, [c.id]: nextSt };
                          setClashStatuses(nextStatuses);
                          const nextPins = pins.map((p) =>
                            p.id === c.id
                              ? { ...p, status: (nextSt === "resolved" ? "resolved" : "open") as Model3DPin["status"] }
                              : p,
                          );
                          setPins(nextPins);
                          viewRef.current?.setPins(nextPins, selectedPinId);
                          if (activeDocIdRef.current) {
                            useModel3DStore.getState().setClashStatus(activeDocIdRef.current, active.label, c.id, nextSt);
                          }
                          persistEntry(active.label, { clashStatuses: nextStatuses, pins: nextPins });
                        }}
                        options={[
                          { value: "open", label: "Open" },
                          { value: "approved", label: "Approved" },
                          { value: "resolved", label: "Resolved" },
                        ]}
                      />
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        );
      })()}

      {selectedNode ? (
        <div className="m3d-props" data-testid="model3d-props">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 4 }}>
            <span>
              <strong>{selectedNode.label}</strong>
              {selectedNode.ifcType ? <span className="m3d-type-badge">{selectedNode.ifcType}</span> : null}
            </span>
            <div style={{ display: "flex", gap: 4 }}>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="m3d-show-2d-space"
                onClick={() => {
                  bus.emit("model3d:roomSelected", {
                    roomName: selectedNode.label,
                    roomId: selectedNode.id,
                    docId: activeDocId ?? undefined,
                  });
                  bus.emit("panel:open", { id: "spaces" });
                }}
              >
                Show 2D Space
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                onClick={() => {
                  setSelected(null);
                  setPropsFilter("");
                  viewRef.current?.select(null);
                }}
              >
                Clear
              </button>
            </div>
          </div>
          <input
            type="search"
            className="pnl-input"
            data-testid="m3d-props-filter"
            placeholder={tr("m3d.filterPropsPlaceholder")}
            aria-label={tr("m3d.filterPropsAria")}
            value={propsFilter}
            onChange={(e) => setPropsFilter(e.target.value)}
          />
          {groupBimProperties(selectedNode, propsFilter).map((grp) => (
            <div className="m3d-props-group" key={grp.id}>
              <div className="m3d-props-head">{grp.label}</div>
              {grp.entries.map((entry) => (
                <div className="pnl-kv" key={entry.key}>
                  <span>{entry.label}</span>
                  <span title={entry.value}>{entry.value}</span>
                </div>
              ))}
            </div>
          ))}
          {selectedNode.extraKeysDropped ? (
            <div className="pnl-sub">
              {selectedNode.extraKeysDropped} complex {selectedNode.extraKeysDropped === 1 ? "property" : "properties"} hidden
            </div>
          ) : null}
          <div className="m3d-props-group" data-testid="m3d-linked-2d">
            <div className="m3d-props-head">Linked 2D Markups</div>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="m3d-place-callout"
                disabled={!activeDocId}
                onClick={() => {
                  if (!activeDocId) return;
                  const doc = useDocumentsStore.getState().getActive();
                  const page = Math.max(0, doc?.currentPage ?? 0);
                  const sc = sceneOf(useSceneStore.getState(), activeDocId);
                  const callout: CalloutMarkup = {
                    id: newId(),
                    type: "callout",
                    page,
                    layerId: sc.activeLayerId,
                    author: currentAuthor(),
                    createdAt: Date.now(),
                    subject: `BIM: ${selectedNode.label}`,
                    content: summarizeBimCalloutText(selectedNode),
                    fontFamily: "sans-serif",
                    fontSize: 10,
                    textColor: "#0f766e",
                    bold: false,
                    italic: false,
                    underline: false,
                    align: "left",
                    lineHeight: 1.25,
                    x: 160,
                    y: 620,
                    width: 170,
                    height: 36,
                    leaders: [[{ x: 160, y: 638 }, { x: 116, y: 610 }]],
                    strokeColor: "#0d9488",
                    fillColor: "#f0fdfa",
                    strokeWidth: 1.5,
                    strokeOpacity: 1,
                    fillOpacity: 0.92,
                    lineStyle: "solid",
                    bimElementId: selectedNode.id,
                  };
                  history.execute(new AddMarkupCommand(activeDocId, callout));
                  useSceneStore.getState().setSelection(activeDocId, [callout.id]);
                  revealOnPage({ docId: activeDocId, page, rect: markupBounds(callout), mode: "center" });
                  setStatus(`Placed linked 2D callout for "${selectedNode.label}".`);
                }}
              >
                Place Linked 2D Callout
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="m3d-link-selected"
                disabled={!activeDocId}
                onClick={() => {
                  if (!activeDocId) return;
                  const sc = sceneOf(useSceneStore.getState(), activeDocId);
                  const targets = sc.markups.filter((m) => sc.selection.includes(m.id));
                  if (!targets.length) {
                    setStatus("Select a 2D markup first to link it.");
                    return;
                  }
                  history.execute(
                    new ModifyMarkupsCommand(
                      activeDocId,
                      targets,
                      targets.map((m) => ({ ...m, bimElementId: selectedNode.id })),
                    ),
                  );
                  setStatus(`Linked ${targets.length} 2D markup(s) to "${selectedNode.label}".`);
                }}
              >
                Link Selected 2D
              </button>
            </div>
            {(() => {
              if (!activeDocId) return null;
              const linked = sceneOf(useSceneStore.getState(), activeDocId).markups.filter(
                (m) => m.bimElementId === selectedNode.id,
              );
              if (!linked.length) return <div className="hint">No 2D markups linked yet.</div>;
              return linked.map((m) => (
                <div className="m3d-linked-row" key={m.id}>
                  <span className="hint">
                    p.{m.page + 1} · {m.subject || m.type}
                  </span>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    onClick={() => {
                      useSceneStore.getState().setSelection(activeDocId, [m.id]);
                      revealOnPage({ docId: activeDocId, page: m.page, rect: markupBounds(m), mode: "fit" });
                    }}
                  >
                    Jump to 2D
                  </button>
                </div>
              ));
            })()}
          </div>
        </div>
      ) : null}

      {models.map((m) =>
        m.rect ? (
          /* ⚠⚠ §H10.2's one engine contribution, shown because it is the thing
             `Feature_list.md:354` will need: the annotation's rect in PDF
             POINTS, Y-UP. Nothing here flips it. */
          <div className="pnl-sub" key={`rect:${m.name}`} data-testid="model3d-rect">
            {m.name} — page {m.page === null ? "—" : m.page + 1}, {Math.round(m.rect.width)} ×{" "}
            {Math.round(m.rect.height)} pt at ({Math.round(m.rect.x)}, {Math.round(m.rect.y)})
          </div>
        ) : null,
      )}
      </div>

      {rowMenu ? (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          items={rowMenuItems(rowMenu.node)}
          onClose={() => setRowMenu(null)}
        />
      ) : null}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}

/**
 * The three.js side, kept out of React entirely.
 *
 * ⚠ **Render ON DEMAND, never on `requestAnimationFrame`.** A dock panel that
 * paints 60 times a second to show a static model costs a laptop its battery
 * for nothing, and the probe would have to race the loop to read a frame.
 * Everything that changes the image calls `render()` itself.
 *
 * ⚠⚠ **`preserveDrawingBuffer` is ON, deliberately.** Without it the colour
 * buffer is undefined after compositing, so `drawImage` from this canvas gives
 * an empty image — and `probe-model3d.mjs`'s whole oracle is reading the pixels
 * back. It costs a copy per frame on a canvas that paints only when something
 * changed. ▶ A renderer nobody can read is a renderer nobody can prove.
 *
 * ⚠ `alpha: true` with a fully transparent clear: the panel's own CSS paints
 * the background, so the view follows the theme — and, usefully, background
 * pixels read back with **alpha 0**, which is a cleaner discriminator for the
 * probe than any colour comparison could be.
 *
 * ## ⚠⚠ Picking — three.js's raycaster, and ONE identity for both directions
 *
 * {@link pick} casts a ray through the clicked pixel and answers with a
 * **`BimNode` id** — `node:<i>`, the very string `gltf.ts` puts on the tree row
 * — so §44.2's two directions agree about what a node IS. The map comes from
 * **GLTFLoader's own `parser.associations`**, which records the glTF node index
 * each `Object3D` came from; nothing here guesses from names.
 *
 * ⚠⚠ That replaced a `getObjectByName(label)` lookup, and it was not a
 * refactor. glTF permits two nodes to share a name, and the old framing would
 * then have flown to whichever three.js found first — the wrong element,
 * silently, with the right row highlighted.
 */
class ModelView {
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly persp = new PerspectiveCamera(FOV_DEG, 1, 0.1, 100);
  private readonly ortho = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  private projection: ProjectionMode = "perspective";
  private readonly resizeObserver: ResizeObserver;
  private root: Object3D | null = null;
  private highlight: BoxHelper | null = null;
  private sectionBoxHelper: LineSegments | null = null;
  private gridHelper: GridHelper | null = null;
  private gridShown = false;
  private measureGroup: Group | null = null;
  private pinGroup: Group | null = null;
  private target: [number, number, number] = [0, 0, 0];
  private orbit: Orbit = { theta: 0, phi: Math.PI / 2, distance: 5 };
  private fitted = 5;
  private modelBox: EngineBox3 | null = null;
  private dragging: { x: number; y: number } | null = null;
  /**
   * The gesture in flight, and how far it has travelled in CSS pixels.
   *
   * ⚠⚠ **A pick and an orbit are the same two buttons on the same surface**, so
   * the discriminator is DISTANCE, measured on pointerup. Without it, every
   * orbit drag would end by selecting whatever happened to be under the cursor
   * when the mouse came up.
   */
  private gesture: { moved: number } | null = null;
  private readonly raycaster = new Raycaster();
  /** `Object3D` → `BimNode` id, from GLTFLoader's `parser.associations` or IFC mesh builder. */
  private idOf = new Map<Object3D, string>();
  /** The inverse, for framing and highlighting by id. */
  private byId = new Map<string, Object3D>();
  private origOpacity = new WeakMap<Material, number>();
  private origColor = new WeakMap<Material, Color>();
  private loadedParts: IfcMeshPart[] = [];
  private flyRaf: number | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** Called on a CLICK (not a drag) with client coords and picked node id (or null). */
    private readonly onPick: (clientX: number, clientY: number, id: string | null) => void = () => {},
    private readonly onCameraSync?: () => void,
  ) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.localClippingEnabled = true;
    this.renderer.setClearColor(new Color(0, 0, 0), 0);
    /* ⚠ A modest cap on device pixel ratio. A 3× display would otherwise ask
       SwiftShader — and a laptop GPU — for nine times the fragments to draw a
       panel the size of a postcard. */
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    this.scene.add(new AmbientLight(0xffffff, 1.4));
    const key = new DirectionalLight(0xffffff, 1.6);
    key.position.set(1, 2, 3);
    this.scene.add(key);
    this.scene.add(new HemisphereLight(0xffffff, 0x475569, 0.35));
    const rim = new DirectionalLight(0xdbeafe, 0.4);
    rim.position.set(-2, 1.5, -2);
    this.scene.add(rim);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerup", this.onUp);
    /* ⚠ A CANCEL is not a click. Routing both to `onUp` — which is what this
       did before picking existed — would make an interrupted gesture (a
       scroll takeover, a lost capture) select something the user never
       released the button over. */
    canvas.addEventListener("pointercancel", this.onCancel);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.resize();
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener("pointerdown", this.onDown);
    this.canvas.removeEventListener("pointermove", this.onMove);
    this.canvas.removeEventListener("pointerup", this.onUp);
    this.canvas.removeEventListener("pointercancel", this.onCancel);
    this.canvas.removeEventListener("wheel", this.onWheel);
    this.clear();
    this.renderer.dispose();
  }

  clear(): void {
    this.cancelFly();
    if (this.root) this.scene.remove(this.root);
    if (this.highlight) this.scene.remove(this.highlight);
    this.clearSectionBoxHelper();
    this.clearGridHelper();
    this.setMeasurePoints([]);
    this.setPins([], null);
    this.root = null;
    this.highlight = null;
    this.modelBox = null;
    this.renderer.clippingPlanes = [];
    /* ⚠ The id maps go with the scene they describe. A stale entry would let a
       pick or a frame resolve to an object that is no longer in the graph —
       and `intersectObject` on a detached root returns nothing, so it would
       read as "picking stopped working" rather than as a leak. */
    this.idOf = new Map();
    this.byId = new Map();
    this.loadedParts = [];
    this.render();
  }

  async load(bytes: Uint8Array): Promise<void> {
    /* ⚠ `.slice()` — GLTFLoader keeps the ArrayBuffer, and the caller's copy may
       be a view into the document's own bytes. */
    const copy = bytes.slice();
    const buffer = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength) as ArrayBuffer;
    const gltf = await new GLTFLoader().parseAsync(buffer, "");
    this.clear();
    this.root = gltf.scene;
    this.indexNodes(gltf.parser?.associations);
    this.scene.add(this.root);
    const fullBox = new Box3().setFromObject(this.root);
    this.modelBox = fullBox.isEmpty() ? null : { min: fullBox.min.toArray(), max: fullBox.max.toArray() };
    this.fit(this.root);
    this.updateGrid();
    this.render();
  }

  loadMeshes(parts: readonly IfcMeshPart[]): void {
    this.clear();
    this.loadedParts = [...parts];
    const root = new Group();
    const byNode = new Map<string, Mesh[]>();
    for (const part of parts) {
      const geo = new BufferGeometry();
      geo.setAttribute("position", new BufferAttribute(part.positions, 3));
      geo.setAttribute("normal", new BufferAttribute(part.normals, 3));
      geo.setIndex(new BufferAttribute(part.indices, 1));
      geo.computeBoundingSphere();
      const mat = new MeshStandardMaterial({
        color: new Color(part.color[0], part.color[1], part.color[2]),
        opacity: part.opacity,
        transparent: part.opacity < 1,
        side: DoubleSide,
        roughness: 0.72,
        metalness: 0.08,
      });
      const mesh = new Mesh(geo, mat);
      mesh.name = part.name;
      this.idOf.set(mesh, part.nodeId);
      const arr = byNode.get(part.nodeId) ?? [];
      arr.push(mesh);
      byNode.set(part.nodeId, arr);
    }
    for (const [nodeId, meshes] of byNode) {
      if (meshes.length === 1) {
        root.add(meshes[0]!);
        this.byId.set(nodeId, meshes[0]!);
      } else {
        const g = new Group();
        for (const m of meshes) g.add(m);
        root.add(g);
        this.byId.set(nodeId, g);
      }
    }
    this.root = root;
    this.scene.add(root);
    const fullBox = new Box3().setFromObject(root);
    this.modelBox = fullBox.isEmpty() ? null : { min: fullBox.min.toArray(), max: fullBox.max.toArray() };
    this.fit(root, 0.88);
    this.updateGrid();
    this.render();
  }

  hasNodeMesh(nodeId: string): boolean {
    return this.byId.has(nodeId);
  }

  getMeshParts(): readonly IfcMeshPart[] {
    if (this.loadedParts.length > 0) return this.loadedParts;
    if (!this.root) return [];
    const extracted: IfcMeshPart[] = [];
    this.root.traverse((obj) => {
      if (!(obj instanceof Mesh) || !obj.geometry) return;
      const posAttr = obj.geometry.getAttribute("position");
      if (!posAttr) return;
      const nodeId = this.nodeIdOfObject(obj) || obj.name || `mesh-${extracted.length}`;
      const pos = new Float32Array(posAttr.count * 3);
      const v = new Vector3();
      for (let i = 0; i < posAttr.count; i++) {
        v.fromBufferAttribute(posAttr, i).applyMatrix4(obj.matrixWorld);
        pos[i * 3] = v.x;
        pos[i * 3 + 1] = v.y;
        pos[i * 3 + 2] = v.z;
      }
      extracted.push({
        nodeId,
        ifcType: obj.name || "IfcBuildingElementProxy",
        name: obj.name || nodeId,
        positions: pos,
        normals: new Float32Array(pos.length),
        indices: new Uint32Array(0),
        color: [0.7, 0.7, 0.7],
        opacity: 1,
      });
    });
    return extracted;
  }

  applyNodeColors(colorMap: ReadonlyMap<string, [number, number, number]> | null): void {
    if (!this.root) return;
    this.root.traverse((obj) => {
      const id = this.nodeIdOfObject(obj);
      if (!id || !(obj instanceof Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || !("color" in m)) continue;
        const mat = m as MeshStandardMaterial;
        if (!this.origColor.has(mat)) this.origColor.set(mat, mat.color.clone());
        const nextRgb = colorMap?.get(id);
        if (nextRgb) {
          mat.color.setRGB(nextRgb[0], nextRgb[1], nextRgb[2]);
        } else {
          const base = this.origColor.get(mat);
          if (base) mat.color.copy(base);
        }
        mat.needsUpdate = true;
      }
    });
    this.render();
  }

  setVisibility(
    hiddenIds: ReadonlySet<string>,
    isolatedIds: ReadonlySet<string> | null,
    xray: boolean,
    selectedId: string | null,
  ): void {
    if (!this.root) return;
    this.root.traverse((obj) => {
      const id = this.nodeIdOfObject(obj);
      if (id) {
        const visible = isolatedIds ? isolatedIds.has(id) : !hiddenIds.has(id);
        obj.visible = visible;
        if (obj instanceof Mesh) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!m) continue;
            if (!this.origOpacity.has(m)) this.origOpacity.set(m, m.opacity);
            const baseOp = this.origOpacity.get(m) ?? 1;
            const ghost = xray && id !== selectedId;
            m.opacity = ghost ? Math.min(baseOp, 0.22) : baseOp;
            m.transparent = m.opacity < 1;
            m.needsUpdate = true;
          }
        }
      }
    });
    // Ensure ancestors of any visible isolated mesh stay visible.
    if (isolatedIds) {
      for (const id of isolatedIds) {
        let cur = this.byId.get(id) ?? null;
        while (cur && cur !== this.root) {
          cur.visible = true;
          cur = cur.parent;
        }
      }
    }
    this.render();
  }

  private nodeIdOfObject(obj: Object3D): string | null {
    for (let o: Object3D | null = obj; o; o = o.parent) {
      const id = this.idOf.get(o);
      if (id) return id;
      if (o === this.root) break;
    }
    return null;
  }

  private isObjectVisible(obj: Object3D): boolean {
    for (let o: Object3D | null = obj; o; o = o.parent) {
      if (!o.visible) return false;
      if (o === this.root) break;
    }
    return true;
  }

  getModelBox(): EngineBox3 | null {
    return this.modelBox;
  }

  getNodeBox(nodeId: string): EngineBox3 | null {
    const obj = this.byId.get(nodeId);
    if (!obj) return null;
    const b = new Box3().setFromObject(obj);
    return b.isEmpty() ? null : { min: b.min.toArray(), max: b.max.toArray() };
  }

  private clearSectionBoxHelper(): void {
    if (!this.sectionBoxHelper) return;
    this.scene.remove(this.sectionBoxHelper);
    this.sectionBoxHelper.geometry.dispose();
    if (this.sectionBoxHelper.material instanceof Material) this.sectionBoxHelper.material.dispose();
    this.sectionBoxHelper = null;
  }

  private clearGridHelper(): void {
    if (!this.gridHelper) return;
    this.scene.remove(this.gridHelper);
    this.gridHelper.geometry.dispose();
    if (Array.isArray(this.gridHelper.material)) {
      for (const m of this.gridHelper.material) m.dispose();
    } else if (this.gridHelper.material instanceof Material) {
      this.gridHelper.material.dispose();
    }
    this.gridHelper = null;
  }

  private updateGrid(): void {
    this.clearGridHelper();
    const box = this.modelBox;
    if (!this.gridShown || !box) return;
    const spanX = box.max[0] - box.min[0];
    const spanZ = box.max[2] - box.min[2];
    const size = Math.max(2, Math.max(spanX, spanZ) * 1.4);
    const grid = new GridHelper(size, 12, 0x64748b, 0x334155);
    grid.position.set((box.min[0] + box.max[0]) / 2, box.min[1] - 0.002, (box.min[2] + box.max[2]) / 2);
    this.gridHelper = grid;
    this.scene.add(grid);
  }

  setGridVisible(visible: boolean): void {
    if (this.gridShown === visible) return;
    this.gridShown = visible;
    this.updateGrid();
    this.render();
  }

  setSectionState(s: SectionState): void {
    this.clearSectionBoxHelper();
    const box = this.modelBox;
    if (!box) {
      this.renderer.clippingPlanes = [];
      this.render();
      return;
    }
    this.renderer.clippingPlanes = sectionBoxPlanes(box, s).map(
      (pl) => new Plane(new Vector3(pl.normal[0], pl.normal[1], pl.normal[2]), pl.constant),
    );
    if (s.boxEnabled) {
      const spanX = Math.max(0.01, box.max[0] - box.min[0]);
      const spanY = Math.max(0.01, box.max[1] - box.min[1]);
      const spanZ = Math.max(0.01, box.max[2] - box.min[2]);
      const x0 = box.min[0] + ((s.minXPct ?? 0) / 100) * spanX;
      const x1 = box.min[0] + ((s.maxXPct ?? 100) / 100) * spanX;
      const y0 = box.min[1] + ((s.minYPct ?? 0) / 100) * spanY;
      const y1 = box.min[1] + ((s.maxYPct ?? 100) / 100) * spanY;
      const z0 = box.min[2] + ((s.minZPct ?? 0) / 100) * spanZ;
      const z1 = box.min[2] + ((s.maxZPct ?? 100) / 100) * spanZ;
      const edges = new EdgesGeometry(
        new BoxGeometry(Math.max(0.01, x1 - x0), Math.max(0.01, y1 - y0), Math.max(0.01, z1 - z0)),
      );
      const wire = new LineSegments(
        edges,
        new LineBasicMaterial({ color: 0xef4a4a, transparent: true, opacity: 0.78 }),
      );
      wire.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      this.sectionBoxHelper = wire;
      this.scene.add(wire);
    }
    this.render();
  }

  getCameraState(): { orbit: Orbit; target: [number, number, number] } {
    return { orbit: { ...this.orbit }, target: [...this.target] as [number, number, number] };
  }

  setCameraState(st: { orbit: Orbit; target: [number, number, number] }): void {
    this.orbit = { ...st.orbit };
    this.target = [...st.target] as [number, number, number];
    this.apply();
    this.render();
  }

  setProjection(mode: ProjectionMode): void {
    if (this.projection === mode) return;
    this.projection = mode;
    this.apply();
    this.render();
  }

  private isClippedOut(pt: Vector3): boolean {
    const planes = this.renderer.clippingPlanes;
    if (!planes || planes.length === 0) return false;
    return planes.some((pl) => pl.distanceToPoint(pt) < -1e-4);
  }

  pickWorldPoint(clientX: number, clientY: number): Point3 | null {
    if (!this.root) return null;
    const ndc = pointerToNdc(clientX, clientY, this.canvas.getBoundingClientRect());
    if (!ndc) return null;
    this.raycaster.setFromCamera(new Vector2(ndc[0], ndc[1]), this.activeCamera());
    for (const hit of this.raycaster.intersectObject(this.root, true)) {
      if (!this.isObjectVisible(hit.object) || this.isClippedOut(hit.point)) continue;
      return [hit.point.x, hit.point.y, hit.point.z];
    }
    return null;
  }

  setMeasurePoints(pts: readonly Point3[]): void {
    if (this.measureGroup) {
      this.scene.remove(this.measureGroup);
      this.measureGroup.traverse((o) => {
        if ((o as Mesh).geometry) (o as Mesh).geometry.dispose();
        if ((o as Line).geometry) (o as Line).geometry.dispose();
      });
      this.measureGroup = null;
    }
    if (pts.length === 0) {
      this.render();
      return;
    }
    const group = new Group();
    const radius = Math.max(0.015, this.fitted * 0.012);
    const mat = new MeshBasicMaterial({ color: 0x10b981, depthTest: false });
    const sphere = new SphereGeometry(radius, 12, 12);
    for (const p of pts) {
      const m = new Mesh(sphere.clone(), mat);
      m.position.set(p[0], p[1], p[2]);
      group.add(m);
    }
    sphere.dispose();
    if (pts.length >= 2) {
      const lineGeo = new BufferGeometry().setFromPoints(
        pts.slice(0, 2).map((p) => new Vector3(p[0], p[1], p[2])),
      );
      group.add(new Line(lineGeo, new LineBasicMaterial({ color: 0x10b981, depthTest: false })));
    }
    this.measureGroup = group;
    this.scene.add(group);
    this.render();
  }

  setPins(pins: readonly Model3DPin[], selectedPinId: string | null): void {
    if (this.pinGroup) {
      this.scene.remove(this.pinGroup);
      this.pinGroup.traverse((o) => {
        if ((o as Mesh).geometry) (o as Mesh).geometry.dispose();
      });
      this.pinGroup = null;
    }
    if (pins.length === 0) {
      this.render();
      return;
    }
    const group = new Group();
    const radius = Math.max(0.025, this.fitted * 0.018);
    const geo = new SphereGeometry(radius, 14, 14);
    for (const pin of pins) {
      const isSelected = pin.id === selectedPinId;
      const color = pin.status === "resolved" ? 0x10b981 : isSelected ? 0xf59e0b : 0xdc2626;
      const mat = new MeshBasicMaterial({ color, depthTest: false });
      const mesh = new Mesh(geo.clone(), mat);
      mesh.position.set(pin.pos[0], pin.pos[1], pin.pos[2]);
      mesh.scale.setScalar(isSelected ? 1.35 : 1);
      mesh.userData.pinId = pin.id;
      group.add(mesh);
    }
    geo.dispose();
    this.pinGroup = group;
    this.scene.add(group);
    this.render();
  }

  pickPin(clientX: number, clientY: number): string | null {
    if (!this.pinGroup) return null;
    const ndc = pointerToNdc(clientX, clientY, this.canvas.getBoundingClientRect());
    if (!ndc) return null;
    this.raycaster.setFromCamera(new Vector2(ndc[0], ndc[1]), this.activeCamera());
    const hits = this.raycaster.intersectObject(this.pinGroup, true);
    for (const hit of hits) {
      const pid = hit.object.userData?.pinId;
      if (typeof pid === "string") return pid;
    }
    return null;
  }

  getOrbitState(): Orbit {
    return { ...this.orbit };
  }

  projectPins(pins: readonly Model3DPin[]): { pin: Model3DPin; index: number; x: number; y: number }[] {
    if (!pins.length) return [];
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w < 8 || h < 8) return [];
    const cam = this.activeCamera();
    cam.updateMatrixWorld();
    const out: { pin: Model3DPin; index: number; x: number; y: number }[] = [];
    for (let i = 0; i < pins.length; i++) {
      const pin = pins[i]!;
      const wp = new Vector3(pin.pos[0], pin.pos[1], pin.pos[2]);
      if (this.isClippedOut(wp)) continue;
      wp.project(cam);
      if (wp.z < -1 || wp.z > 1) continue;
      const x = (wp.x * 0.5 + 0.5) * w;
      const y = (-wp.y * 0.5 + 0.5) * h;
      if (x < 6 || x > w - 6 || y < 6 || y > h - 6) continue;
      out.push({ pin, index: i, x: Math.round(x), y: Math.round(y) });
    }
    return out;
  }

  private cancelFly(): void {
    if (this.flyRaf !== null) {
      cancelAnimationFrame(this.flyRaf);
      this.flyRaf = null;
    }
  }

  flyTo(
    nextOrbit: Orbit,
    nextTarget: [number, number, number],
    opts?: { durationMs?: number; animate?: boolean },
  ): void {
    this.cancelFly();
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const dur = opts?.durationMs ?? 220;
    const clampedPhi = Math.max(PHI_EPSILON, Math.min(Math.PI - PHI_EPSILON, nextOrbit.phi));
    if (!opts?.animate || dur <= 0 || reduced || typeof requestAnimationFrame !== "function") {
      this.orbit = { ...nextOrbit, phi: clampedPhi };
      this.target = [...nextTarget] as [number, number, number];
      this.apply();
      this.render();
      return;
    }
    const startOrbit = { ...this.orbit };
    const startTarget: [number, number, number] = [...this.target];
    const dTheta = ((nextOrbit.theta - startOrbit.theta + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
    const dPhi = clampedPhi - startOrbit.phi;
    const dDist = nextOrbit.distance - startOrbit.distance;
    const t0 = performance.now();
    const step = (now: number) => {
      const u = Math.min(1, (now - t0) / dur);
      const ease = 1 - Math.pow(1 - u, 3);
      this.orbit = {
        theta: startOrbit.theta + dTheta * ease,
        phi: Math.max(PHI_EPSILON, Math.min(Math.PI - PHI_EPSILON, startOrbit.phi + dPhi * ease)),
        distance: startOrbit.distance + dDist * ease,
      };
      this.target = [
        startTarget[0] + (nextTarget[0] - startTarget[0]) * ease,
        startTarget[1] + (nextTarget[1] - startTarget[1]) * ease,
        startTarget[2] + (nextTarget[2] - startTarget[2]) * ease,
      ];
      this.apply();
      this.render();
      if (u < 1) {
        this.flyRaf = requestAnimationFrame(step);
      } else {
        this.flyRaf = null;
      }
    };
    this.flyRaf = requestAnimationFrame(step);
  }

  framePoint(pos: Point3, opts?: { animate?: boolean; direction?: Point3; fov?: number }): void {
    const nextDist = Math.max(0.6, Math.min(this.orbit.distance, this.fitted * 0.45));
    const oriented = opts?.direction ? orbitFromCameraDirection(opts.direction) : null;
    if (typeof opts?.fov === "number" && Number.isFinite(opts.fov) && opts.fov >= 10 && opts.fov <= 120) {
      this.persp.fov = opts.fov;
      this.persp.updateProjectionMatrix();
    }
    this.flyTo(
      {
        theta: oriented?.theta ?? this.orbit.theta,
        phi: oriented?.phi ?? this.orbit.phi,
        distance: nextDist,
      },
      [pos[0], pos[1], pos[2]],
      opts,
    );
  }

  private activeCamera(): PerspectiveCamera | OrthographicCamera {
    return this.projection === "orthographic" ? this.ortho : this.persp;
  }

  captureSnapshotDataUrl(): string | null {
    if (!this.root) return null;
    this.render();
    try {
      return this.canvas.toDataURL("image/png");
    } catch {
      return null;
    }
  }

  /**
   * Build the `Object3D` ↔ `BimNode` id maps from GLTFLoader's associations.
   *
   * ⚠⚠ `associations` is keyed by `Object3D` **and by `Material` and
   * `Texture`** — the loader uses one map for all three — and a material's
   * mapping has no `nodes` field. Both filters below are load-bearing: without
   * the `typeof === "number"` a material would land in the map under
   * `node:undefined`, and without the `instanceof` a `Material` would be a key
   * in a `Map<Object3D, …>` that TypeScript believes is type-safe.
   *
   * ⚠ A node the loader did not associate (it is allowed — `reduceAssociations`
   * drops anything that did not make it into the scene) simply has no entry,
   * and a ray that hits it walks up to its nearest associated ancestor. That is
   * the honest answer: the row that exists is the one that gets selected.
   */
  private indexNodes(associations?: Map<unknown, { nodes?: number }>): void {
    this.idOf = new Map();
    this.byId = new Map();
    if (!associations) return;
    for (const [key, mapping] of associations) {
      if (typeof mapping?.nodes !== "number") continue;
      if (!(key instanceof Object3D)) continue;
      const id = `node:${mapping.nodes}`;
      this.idOf.set(key, id);
      if (!this.byId.has(id)) this.byId.set(id, key);
    }
  }

  /**
   * Frame the whole model, or one node within it — the TREE→canvas direction.
   *
   * ⚠ Takes a `BimNode` id, not a label. See the class banner.
   */
  frame(nodeId?: string): void {
    if (!this.root) return;
    const subject = nodeId ? (this.byId.get(nodeId) ?? this.root) : this.root;
    this.fit(subject);
    this.setHighlight(nodeId ? subject : null);
    this.render();
  }

  setView(preset: "iso" | "top" | "bottom" | "front" | "back" | "left" | "right" | "side", opts?: { animate?: boolean }): void {
    if (!this.root) return;
    const angles =
      preset === "top"
        ? { theta: 0, phi: 0.08 }
        : preset === "bottom"
          ? { theta: 0, phi: Math.PI - 0.08 }
          : preset === "front"
            ? { theta: 0, phi: Math.PI / 2 }
            : preset === "back"
              ? { theta: Math.PI, phi: Math.PI / 2 }
              : preset === "left"
                ? { theta: -Math.PI / 2, phi: Math.PI / 2 }
                : preset === "side" || preset === "right"
                  ? { theta: Math.PI / 2, phi: Math.PI / 2 }
                  : { theta: Math.PI / 4, phi: Math.PI / 3 };
    this.flyTo({ ...angles, distance: this.fitted }, this.target, opts);
  }

  /**
   * Highlight a node **without touching the camera** — the CANVAS→tree
   * direction's half of §44.2.
   *
   * ⚠⚠ The separation from {@link frame} is the whole design. A click is a
   * gesture at a PLACE on screen; refitting the camera would move the thing
   * being pointed at out from under the cursor, and would make the picked row
   * and the framed row indistinguishable to anybody testing this.
   */
  select(nodeId: string | null): void {
    this.setHighlight(nodeId ? (this.byId.get(nodeId) ?? null) : null);
    this.render();
  }

  /**
   * Which node is under this client point, or `null` for a miss.
   *
   * ⚠ `intersectObject(this.root, …)` — the ROOT, never the scene. The
   * {@link highlight} box is a child of the scene, so casting at the scene
   * would let the selection's own wireframe swallow the next click.
   *
   * ⚠ A MISS is a real answer and is returned as one. §44.2's sync is about
   * what you pointed at, and empty space is a thing you can point at.
   *
   * ⚠⚠ The client→NDC arithmetic is `camera.ts`'s {@link pointerToNdc}, not an
   * expression inline here, **because the probe cannot see it go wrong**: the
   * fixture is symmetric about both axes, so a mirrored ray hits the same
   * colour. `camera.test.ts` pins the four corners by name.
   */
  pick(clientX: number, clientY: number): string | null {
    if (!this.root) return null;
    const ndc = pointerToNdc(clientX, clientY, this.canvas.getBoundingClientRect());
    if (!ndc) return null;
    this.raycaster.setFromCamera(new Vector2(ndc[0], ndc[1]), this.activeCamera());
    for (const hit of this.raycaster.intersectObject(this.root, true)) {
      if (!this.isObjectVisible(hit.object) || this.isClippedOut(hit.point)) continue;
      /* Nearest first, and from each hit walk UP to the nearest object the
         loader associated with a glTF node — a multi-primitive mesh arrives as
         a Group of children that have no node index of their own. */
      for (let o: Object3D | null = hit.object; o; o = o.parent) {
        const id = this.idOf.get(o);
        if (id) return id;
        if (o === this.root) break;
      }
    }
    return null;
  }

  /**
   * ⚠ A wire box, not an emissive tint. Tinting means cloning the material —
   * and the fixture's materials are deliberately exact colours, so tinting one
   * would change the very pixels the probe classifies.
   */
  private setHighlight(subject: Object3D | null): void {
    if (this.highlight) this.scene.remove(this.highlight);
    this.highlight = null;
    if (!subject || subject === this.root || !hasGeometry(subject)) return;
    this.highlight = new BoxHelper(subject, 0xffaa00);
    this.scene.add(this.highlight);
  }

  private fit(subject: Object3D, margin = MARGIN): void {
    const box = new Box3().setFromObject(subject);
    if (box.isEmpty()) return;
    const engineBox: EngineBox3 = { min: box.min.toArray(), max: box.max.toArray() };
    const fit = fitBox(engineBox, { fovDeg: FOV_DEG, aspect: this.aspect(), margin });
    this.target = fit.target;
    this.orbit = orbitOfFit(fit);
    this.fitted = fit.distance;
    this.persp.near = fit.near;
    this.persp.far = fit.far;
    this.ortho.near = Math.max(0.001, fit.near);
    this.ortho.far = fit.far * 2;
    this.apply();
  }

  private apply(): void {
    const p = orbitPosition(this.orbit, this.target);
    const look = new Vector3(this.target[0], this.target[1], this.target[2]);
    this.persp.position.set(p[0], p[1], p[2]);
    this.persp.lookAt(look);
    this.persp.updateProjectionMatrix();

    const f = orthoFrustumForDistance(this.orbit.distance, FOV_DEG, this.aspect());
    this.ortho.left = f.left;
    this.ortho.right = f.right;
    this.ortho.top = f.top;
    this.ortho.bottom = f.bottom;
    this.ortho.position.set(p[0], p[1], p[2]);
    this.ortho.lookAt(look);
    this.ortho.updateProjectionMatrix();
    this.onCameraSync?.();
  }

  private aspect(): number {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    return w / h;
  }

  private resize(): void {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    this.renderer.setSize(w, h, false);
    this.persp.aspect = w / h;
    this.apply();
    this.render();
  }

  private render(): void {
    this.renderer.render(this.scene, this.activeCamera());
  }

  private onDown = (e: PointerEvent) => {
    this.cancelFly();
    this.dragging = { x: e.clientX, y: e.clientY };
    this.gesture = { moved: 0 };
    this.canvas.setPointerCapture?.(e.pointerId);
  };

  private onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.dragging.x;
    const dy = e.clientY - this.dragging.y;
    /* ⚠ ACCUMULATED, not the straight-line distance from where the press
       started: a drag that wanders out and comes back would otherwise release
       within the slop and select something. */
    if (this.gesture) this.gesture.moved += Math.abs(dx) + Math.abs(dy);
    this.orbit = orbitDrag(this.orbit, dx, dy);
    this.dragging = { x: e.clientX, y: e.clientY };
    this.apply();
    this.render();
  };

  private onUp = (e: PointerEvent) => {
    const gesture = this.gesture;
    this.dragging = null;
    this.gesture = null;
    this.canvas.releasePointerCapture?.(e.pointerId);
    /* ⚠ `<=`, and the slop is in CSS pixels. A trackpad tap that moves one or
       two pixels is a click to everybody except an exact comparison. */
    if (gesture && gesture.moved <= PICK_SLOP_PX) this.onPick(e.clientX, e.clientY, this.pick(e.clientX, e.clientY));
  };

  private onCancel = (e: PointerEvent) => {
    this.dragging = null;
    this.gesture = null;
    this.canvas.releasePointerCapture?.(e.pointerId);
  };

  private onWheel = (e: WheelEvent) => {
    // ⚠ Prevented: otherwise the dock panel scrolls under the cursor while the
    // model appears not to respond.
    e.preventDefault();
    this.cancelFly();
    this.orbit = orbitZoom(this.orbit, e.deltaY, this.fitted);
    this.apply();
    this.render();
  };
}

/** Vertical field of view, degrees — shared with the framing arithmetic. */
const FOV_DEG = 45;
/** How much slack the fit leaves around the bounding sphere. */
const MARGIN = 1.25;
/**
 * How far a press may travel and still count as a CLICK, in CSS pixels
 * (Manhattan, accumulated over the whole gesture).
 *
 * ⚠ Small on purpose. The orbit responds to every pixel of movement, so a
 * generous slop would let a gesture that visibly turned the model also select
 * something — two outcomes from one motion, which is the worse failure of the
 * two. A press that moves nothing reads 0.
 */
const PICK_SLOP_PX = 4;

/** Whether an object or any of its descendants actually draws something. */
function hasGeometry(o: Object3D): boolean {
  let found = false;
  o.traverse((c) => {
    if (c instanceof Mesh) found = true;
  });
  return found;
}
