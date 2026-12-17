import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import {
  AmbientLight,
  Box3,
  BoxHelper,
  BufferGeometry,
  Color,
  DirectionalLight,
  Group,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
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
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import { useDocumentsStore } from "../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { AddMarkupCommand } from "../../engine/commands/markupCommands";
import { history } from "../../engine/commands/history";
import { newId, type ImageMarkup } from "../../engine/scene/markup";
import { currentAuthor } from "../../state/authorStore";
import {
  DEFAULT_SECTION_STATE,
  formatBoxDimensions,
  formatDistance3D,
  measurePoints3D,
  orthoFrustumForDistance,
  sectionPlaneConstant,
  type Point3,
  type ProjectionMode,
  type SavedViewpoint,
  type SectionState,
} from "../../engine/model3d/section";
import { useModel3DStore } from "../../state/model3dStore";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { bus } from "../../ipc/bus";
import { describe3DContent, find3DAnnotations, type Model3DAnnotation } from "../../engine/documents/model3d";
import { findEmbeddedModels, type EmbeddedModel } from "../../engine/model3d/embedded";
import { classifyModel, create3DPdf, defaultPlacement, embed3DContent, type Embed3DPlacement } from "../../engine/model3d/embed";
import { find3DWindows, model3DWindowMarkups } from "../../engine/model3d/window";
import { describeGltf, readGltf } from "../../engine/model3d/gltf";
import { describeIfc, IFC_NO_GEOMETRY, looksLikeIfc, readIfc } from "../../engine/model3d/ifc";
import { flattenNodes, type BimNode } from "../../engine/model3d/tree";
import {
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
    kind: "gltf" | "ifc";
    /** The one-line description under the header. */
    line: string;
    roots: BimNode[];
    /** The honest-degrade sentence, when the source has one. */
    note: string | null;
    /** Non-fatal problems the reader found, for the line beneath. */
    warnings: string[];
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [treeFilter, setTreeFilter] = useState("");
  const [sectionOpen, setSectionOpen] = useState(false);
  const [section, setSection] = useState<SectionState>(DEFAULT_SECTION_STATE);
  const [projection, setProjection] = useState<ProjectionMode>("perspective");
  const [measureActive, setMeasureActive] = useState(false);
  const [measurePts, setMeasurePts] = useState<Point3[]>([]);
  const [modelDims, setModelDims] = useState<string | null>(null);
  const [viewpoints, setViewpoints] = useState<SavedViewpoint[]>([]);

  const activeDocIdRef = useRef<string | null>(activeDocId);
  activeDocIdRef.current = activeDocId;
  const sectionRef = useRef(section);
  sectionRef.current = section;
  const projectionRef = useRef(projection);
  projectionRef.current = projection;
  const viewpointsRef = useRef(viewpoints);
  viewpointsRef.current = viewpoints;
  const measureActiveRef = useRef(measureActive);
  measureActiveRef.current = measureActive;

  const persistEntry = useCallback(
    (
      label: string | undefined,
      patch: Partial<{ viewpoints: SavedViewpoint[]; section: SectionState; projection: ProjectionMode }>,
    ) => {
      const docId = activeDocIdRef.current;
      if (!docId || !label) return;
      useModel3DStore.getState().setModelEntry(docId, label, {
        viewpoints: patch.viewpoints ?? viewpointsRef.current,
        section: patch.section ?? sectionRef.current,
        projection: patch.projection ?? projectionRef.current,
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
      view = new ModelView(canvas, (clientX, clientY, id) => pickRef.current(clientX, clientY, id));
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
    viewRef.current?.setMeasurePoints([]);
    const persisted = useModel3DStore.getState().entryOf(activeDocIdRef.current, label);
    setSection(persisted.section);
    setProjection(persisted.projection);
    setModelDims(null);
    setViewpoints(persisted.viewpoints);

    /* ⚠⚠ SNIFFED FROM THE BYTES, never from the extension. An IFC opens
       `ISO-10303-21;` and a GLB opens with its own magic, so the file itself
       answers which reader to use — a `.ifc` that is really a GLB, or a model
       arriving out of a PDF attachment with a misleading filespec name, reaches
       the right reader anyway. Dispatching on the name would make a renamed
       file a refusal with the wrong reason attached. */
    if (looksLikeIfc(bytes)) {
      const read = readIfc(bytes);
      if (!read.ok) {
        setProblem(`${label}: ${read.reason}`);
        viewRef.current?.clear();
        return;
      }
      /* ⚠ The viewport is CLEARED, deliberately. Leaving the previous model on
         screen beside an IFC tree would read as "this IFC rendered", which is
         the exact claim §H10.1a forbids. */
      viewRef.current?.clear();
      setActive({
        label,
        kind: "ifc",
        line: describeIfc(read),
        roots: read.roots,
        note: IFC_NO_GEOMETRY,
        warnings: read.warnings,
      });
      return;
    }

    /* ⚠⚠ OUR reader first, three.js second, and the order is the point. It
       answers "is this glTF at all" without a GPU and produces the refusal
       sentence; GLTFLoader then does the geometry. A loader failure and a
       not-glTF file are different things to tell somebody. */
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
      const mbox = viewRef.current?.getModelBox();
      setModelDims(mbox ? formatBoxDimensions(mbox) : null);
      setActive({ label, kind: "gltf", line: describeGltf(read), roots: read.roots, note: null, warnings: [] });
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
    () => (q ? nodes.filter((n) => n.node.label.toLowerCase().includes(q)) : nodes),
    [nodes, q],
  );
  const selectedNode = useMemo(() => nodes.find((n) => n.node.id === selected)?.node ?? null, [nodes, selected]);

  /* ── file input, for a loose .glb that never went into a PDF ────────────── */

  const fileRef = useRef<HTMLInputElement>(null);
  const onPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await load(file.name, new Uint8Array(await file.arrayBuffer()));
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
    /* ⚠ By `node.id` (`node:<i>`), NOT by `node.label`, since 2026-09-19. The
       label is what a row READS; the id is what the panel's selection is keyed
       on, and `ModelView` resolves it through GLTFLoader's own associations map.
       Two glTF nodes are allowed to share a name, and `getObjectByName` would
       then have framed whichever came first — silently the wrong element. One
       identity, used by both directions of §44.2's sync. */
    if (active?.kind === "gltf") viewRef.current?.frame(node.id);
  };

  /**
   * ⚠⚠ **§44.2's canvas→tree direction.** `ModelView` has already raycast; this
   * is only what the panel does about the answer.
   *
   * ⚠ The glTF guard is the honest-scope line, not defensiveness — see the
   * banner at the top of this file. An IFC has no viewport, so a click on that
   * blank canvas must not touch a selection the tree owns.
   *
   * ⚠ `select`, never `frame`: the camera stays exactly where it was.
   */
  const onCanvasPick = useCallback((clientX: number, clientY: number, id: string | null) => {
    if (activeRef.current?.kind !== "gltf") return;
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
    if (!id) return;
    scrollTargetRef.current = id;
    setScrollNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    pickRef.current = onCanvasPick;
    activeRef.current = active;
  });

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
      /* ⚠ Disabled on an IFC row — see `frameNode`. An enabled verb that does
         nothing is worse than an absent one: it reads as a broken camera
         rather than as the stated absence of IFC geometry. */
      { disabled: active?.kind !== "gltf" },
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
      { separatorBefore: true, disabled: active?.kind !== "gltf" },
    ),
  ];

  const degrade = describe3DContent(refused);
  const hideStage = active?.kind === "ifc" || (!active && refused.length > 0);

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`} data-testid="model3d-panel">
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.3d-model" /></span>
        <button className="pnl-btn pnl-btn--sm" onClick={() => fileRef.current?.click()}>
          Open model…
        </button>
        {/* ⚠ `Feature_list.md:354`'s first clause. Disabled with no document —
            "add to an existing PDF" needs the existing PDF. */}
        <button
          className="pnl-btn pnl-btn--sm"
          data-testid="model3d-add"
          disabled={busy}
          onClick={() => embedRef.current?.click()}
        >
          {busy ? "Adding…" : activeDocId ? "Add to PDF…" : "New 3D PDF…"}
        </button>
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
          accept=".glb,.gltf,.ifc,model/gltf-binary,model/gltf+json,application/x-step"
          data-testid="model3d-file"
          className="pnl-hidden-file"
          onChange={onPick}
        />
      </div>

      {/* ⚠⚠ The BACKGROUND surface. `bgMenu.open` ignores an event a row has
          already `preventDefault`ed, so a right-click on a tree row opens the
          row menu and this one stays shut — see `panelMenu.tsx`. */}
      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
      <div
        className="m3d-stage"
        style={hideStage ? { height: 0, minHeight: 0, overflow: "hidden", border: "none", padding: 0 } : undefined}
      >
        <canvas ref={canvasRef} className="m3d-canvas" data-testid="model3d-canvas" aria-label="3D model view" />
        {!active && !problem ? (
          <div className="m3d-placeholder" data-testid="model3d-empty">
            {!activeDocId
              ? "Open a glTF, GLB, or IFC file to view it."
              : scanned && !models.length
                ? "No 3D model in this document. Open a glTF, GLB, or IFC file."
                : "Loading…"}
          </div>
        ) : null}
      </div>

      {active?.kind === "gltf" ? (
        <>
          <div className="pnl-btnrow" style={{ flexWrap: "wrap" }}>
            <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => viewRef.current?.frame()} title="Fit model in view">Fit</button>
            <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => viewRef.current?.setView("iso")} title="Isometric view">Iso</button>
            <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => viewRef.current?.setView("top")} title="Top view">Top</button>
            <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => viewRef.current?.setView("front")} title="Front view">Front</button>
            <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => viewRef.current?.setView("side")} title="Side view">Side</button>
            <button
              type="button"
              className={`pnl-btn pnl-btn--sm${projection === "orthographic" ? " active" : ""}`}
              data-testid="m3d-projection-toggle"
              onClick={() => {
                const next: ProjectionMode = projection === "perspective" ? "orthographic" : "perspective";
                setProjection(next);
                viewRef.current?.setProjection(next);
                persistEntry(active.label, { projection: next });
              }}
              title="Toggle Perspective / Orthographic camera projection"
            >
              {projection === "orthographic" ? "Ortho" : "Persp"}
            </button>
            <button
              type="button"
              className={`pnl-btn pnl-btn--sm${measureActive ? " active" : ""}`}
              data-testid="m3d-measure-toggle"
              onClick={() => {
                setMeasureActive((v) => !v);
              }}
              title="Measure point-to-point distance in 3D"
            >
              Measure 3D
            </button>
            <button
              type="button"
              className={`pnl-btn pnl-btn--sm${sectionOpen ? " active" : ""}`}
              data-testid="model3d-section-toggle"
              onClick={() => setSectionOpen((v) => !v)}
              title="Toggle X / Y / Z section planes"
            >
              Section
            </button>
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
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
          </div>
          {sectionOpen ? (
            <div className="m3d-props" data-testid="model3d-section">
              {(
                [
                  ["X", "xEnabled", "xPct"] as const,
                  ["Y", "yEnabled", "yPct"] as const,
                  ["Z", "zEnabled", "zPct"] as const,
                ]
              ).map(([axisLabel, enKey, pctKey]) => (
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
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <input
                      type="range"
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
                    <span>{section[pctKey]}%</span>
                  </span>
                </div>
              ))}
              <div className="pnl-btnrow">
                <button
                  type="button"
                  className="pnl-btn pnl-btn--sm"
                  onClick={() => {
                    setSection(DEFAULT_SECTION_STATE);
                    viewRef.current?.setSectionState(DEFAULT_SECTION_STATE);
                    persistEntry(active.label, { section: DEFAULT_SECTION_STATE });
                  }}
                >
                  Reset cuts
                </button>
              </div>
            </div>
          ) : null}
          {measureActive || measurePts.length > 0 ? (
            <div className="pnl-kv" data-testid="m3d-measure-readout">
              <span>
                {measurePts.length === 2
                  ? `3D Dist: ${formatDistance3D(measurePoints3D(measurePts[0], measurePts[1]))}`
                  : measurePts.length === 1
                    ? "Pick second 3D point on model…"
                    : "Pick first 3D point on model…"}
              </span>
              {measurePts.length > 0 ? (
                <button
                  type="button"
                  className="pnl-btn pnl-btn--sm"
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
          <div className="pnl-btnrow" style={{ flexWrap: "wrap", alignItems: "center" }} data-testid="model3d-viewpoints">
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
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
                persistEntry(active.label, { viewpoints: next });
              }}
            >
              + Save View
            </button>
            {viewpoints.map((vp) => (
              <span key={vp.id} style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                <button
                  type="button"
                  className="pnl-btn pnl-btn--sm"
                  onClick={() => {
                    const nextProj = vp.projection ?? projection;
                    const nextSec = vp.section ?? section;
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
                  className="pnl-btn pnl-btn--sm"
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
              className={`pnl-btn pnl-btn--sm${active?.label === m.name ? " active" : ""}`}
              onClick={() => void load(m.name, m.bytes)}
            >
              {m.name}
            </button>
          ))}
        </div>
      ) : null}

      {nodes.length >= 6 ? (
        <div style={{ marginBottom: 4 }}>
          <input
            className="pnl-inp"
            type="text"
            value={treeFilter}
            placeholder="Filter tree…"
            aria-label="Filter model tree"
            onChange={(e) => setTreeFilter(e.target.value)}
          />
        </div>
      ) : null}

      {nodes.length ? (
        <ul className="m3d-tree" ref={treeRef} data-testid="model3d-tree" aria-label="Model tree">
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

      {selectedNode ? (
        <div className="m3d-props" data-testid="model3d-props">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, marginBottom: 4 }}>
            <strong>{selectedNode.label}</strong>
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              onClick={() => {
                setSelected(null);
                viewRef.current?.select(null);
              }}
            >
              Clear
            </button>
          </div>
          {Object.entries(selectedNode.properties).map(([k, v]) => (
            /* ⚠ No class on the key — `.pnl-kv > span:first-child` dims it.
               `pnl-label` looked like the obvious name and is defined nowhere;
               `classNames.test.ts` caught it before it shipped unstyled, which
               is the defect family that guard exists for. */
            <div className="pnl-kv" key={k}>
              <span>{k}</span>
              <span>{String(v)}</span>
            </div>
          ))}
          {selectedNode.extraKeysDropped ? (
            /* ⚠ Said out loud rather than implied: the list is not everything
               the file carries, and a panel that silently truncates is worse
               than one that admits it. */
            <div className="pnl-sub">
              {selectedNode.extraKeysDropped} complex {selectedNode.extraKeysDropped === 1 ? "property" : "properties"} hidden
            </div>
          ) : null}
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
  private measureGroup: Group | null = null;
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
  /** `Object3D` → `BimNode` id, from GLTFLoader's `parser.associations`. */
  private idOf = new Map<Object3D, string>();
  /** The inverse, for framing and highlighting by id. */
  private byId = new Map<string, Object3D>();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** Called on a CLICK (not a drag) with client coords and picked node id (or null). */
    private readonly onPick: (clientX: number, clientY: number, id: string | null) => void = () => {},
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
    if (this.root) this.scene.remove(this.root);
    if (this.highlight) this.scene.remove(this.highlight);
    this.setMeasurePoints([]);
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
    this.render();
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

  setSectionState(s: SectionState): void {
    const box = this.modelBox;
    if (!box) {
      this.renderer.clippingPlanes = [];
      this.render();
      return;
    }
    const planes: Plane[] = [];
    if (s.xEnabled) {
      planes.push(new Plane(new Vector3(-1, 0, 0), sectionPlaneConstant(box.min[0], box.max[0], s.xPct)));
    }
    if (s.yEnabled) {
      planes.push(new Plane(new Vector3(0, -1, 0), sectionPlaneConstant(box.min[1], box.max[1], s.yPct)));
    }
    if (s.zEnabled) {
      planes.push(new Plane(new Vector3(0, 0, -1), sectionPlaneConstant(box.min[2], box.max[2], s.zPct)));
    }
    this.renderer.clippingPlanes = planes;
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
      if (this.isClippedOut(hit.point)) continue;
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

  setView(preset: "iso" | "top" | "front" | "side"): void {
    if (!this.root) return;
    const angles =
      preset === "top"
        ? { theta: 0, phi: 0.08 }
        : preset === "front"
          ? { theta: 0, phi: Math.PI / 2 }
          : preset === "side"
            ? { theta: Math.PI / 2, phi: Math.PI / 2 }
            : { theta: Math.PI / 4, phi: Math.PI / 3 };
    this.orbit = { ...angles, distance: this.fitted };
    this.apply();
    this.render();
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
      if (this.isClippedOut(hit.point)) continue;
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

  private fit(subject: Object3D): void {
    const box = new Box3().setFromObject(subject);
    if (box.isEmpty()) return;
    const engineBox: EngineBox3 = { min: box.min.toArray(), max: box.max.toArray() };
    const fit = fitBox(engineBox, { fovDeg: FOV_DEG, aspect: this.aspect(), margin: MARGIN });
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
