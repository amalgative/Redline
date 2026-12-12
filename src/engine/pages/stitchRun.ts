import { docRegistry, exportSourcesFor } from "../documents/registry";
import { usePageModelStore } from "../../state/pageModelStore";
import { useSceneStore, sceneOf } from "../../state/sceneStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { useStitchStore } from "../../state/stitchStore";
import { exportAnnotatedPdf } from "../export/exportPdf";
import { EMPTY_DOC_FLAGS } from "../flags/flags";
import { effectiveHidden } from "../scene/layer";
import { bus } from "../../ipc/bus";
import { solveStitch } from "./stitch";
import { stitchPages } from "./stitchDoc";
import { planStitch } from "./stitchCompose";
import {
  buildStitchedPdf,
  stitchedCalibration,
  STITCHED_CALIBRATION_TEXT,
  PDF_MAX_PAGE_PT,
  type StitchedPdf,
} from "./stitchOutput";

/**
 * §279/§1757 — the final stitched drawing, as an app operation: the store-facing half of
 * `stitchOutput.ts`, on `printRun.ts`'s discipline (the engine stays bytes-to-bytes; this is
 * the only place that reads a store).
 *
 * The result opens as a NEW, untitled document — `document:openBytes`, as Overlay Pages does —
 * so it can be panned, zoomed and MEASURED ACROSS THE SEAM (the roadmap's "work in"), and
 * saved, exported or printed like any other (its "output").
 */

export interface StitchedDrawingReport {
  /** The new document's id, or null if it did not open. */
  docId: string | null;
  name: string;
  result: StitchedPdf;
  /** Sentences for the user — what was left out or not carried, never silent. */
  notes: string[];
}

/**
 * The markups that go into the drawing.
 * ⚠ HIDDEN markups stay out: §1757 flattens the markups "in your stitching regions", and a
 * flattened markup can never be hidden again — ink is not a view toggle. That is
 * `printableMarkups`' rule for the same reason. A no-print LAYER is kept: this makes a
 * document, not paper.
 */
function stitchMarkups(docId: string, include: boolean) {
  if (!include) return [];
  const scene = sceneOf(useSceneStore.getState(), docId);
  const byId = new Map(scene.layers.map((l) => [l.id, l]));
  return scene.markups.filter((m) => !effectiveHidden(m, byId as never));
}

export async function createStitchedDrawing(docId: string): Promise<StitchedDrawingReport> {
  const rt = docRegistry.get(docId);
  if (!rt) throw new Error(`Document ${docId} has no runtime — it is not open.`);
  const stitch = useStitchStore.getState().ofDoc(docId);
  const root = stitchPages(stitch)[0] ?? 0;
  // ⚠ The SAME root the panel solves from, so the drawing is the layout the preview showed.
  const plan = planStitch(stitch, solveStitch(stitch.matchlines, stitch.pairs, root));

  const scene = sceneOf(useSceneStore.getState(), docId);
  const calibration = useCalibrationStore.getState().ofDoc(docId);
  /**
   * ⚠⚠ The document AS SEEN — page model applied, markups baked as CONTENT — by the call print
   * and flatten use. The source bytes alone would be the wrong pages after a reorder or an
   * insert, and an embedded page carries no annotations, so a markup left as one would vanish.
   */
  const baked = await exportAnnotatedPdf(rt.pdfBytes.slice(0), stitchMarkups(docId, stitch.includeMarkups), {
    layers: scene.layers,
    activeLayerId: scene.activeLayerId,
    calibration,
    pageModel: usePageModelStore.getState().modelOf(docId),
    sources: exportSourcesFor(docId),
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "content",
    // A flattened measurement keeps its value in the ink — `flattenDocument`'s rule.
    units: useSettingsStore.getState().settings.units,
  });

  const base = (useDocumentsStore.getState().documents.find((d) => d.id === docId)?.name ?? "Document").replace(
    /\.pdf$/i,
    "",
  );
  const name = `${base} (stitched).pdf`;
  const result = await buildStitchedPdf(baked, plan, { title: `${base} (stitched)` });
  const cal = stitchedCalibration(plan, calibration);

  const notes: string[] = [];
  if (result.droppedPages.length) {
    notes.push(`Left out — not connected by a matched matchline: page ${result.droppedPages.map((p) => p + 1).join(", ")}.`);
  }
  if (result.missingPages.length) {
    notes.push(`Left out — the document no longer has page ${result.missingPages.map((p) => p + 1).join(", ")}.`);
  }
  if (cal.note) notes.push(STITCHED_CALIBRATION_TEXT[cal.note]);
  if (cal.regionsDropped) {
    notes.push(
      `${cal.regionsDropped} viewport scale${cal.regionsDropped === 1 ? " was" : "s were"} not carried — it does not sit wholly inside one stitching region.`,
    );
  }
  if (result.oversize) {
    notes.push(
      `The stitched sheet is ${Math.round(result.width / 72)}″ × ${Math.round(result.height / 72)}″, past the ${PDF_MAX_PAGE_PT / 72}″ some viewers and plotters accept.`,
    );
  }

  const bytes = result.bytes.buffer.slice(result.bytes.byteOffset, result.bytes.byteOffset + result.bytes.byteLength) as ArrayBuffer;
  const newId = await new Promise<string | null>((resolve) => bus.emit("document:openBytes", { name, bytes, onOpened: resolve }));
  if (newId && (cal.page || cal.regions.length)) {
    // ⚠ Set AFTER the open resolves: `finishOpen` writes a document's calibration from its
    // payload while opening, and this file has none — set earlier, it could be cleared.
    useCalibrationStore.getState().setDoc(newId, {
      regions: cal.regions,
      default: null,
      pages: cal.page ? { 0: cal.page } : {},
    });
  }
  return { docId: newId, name, result, notes };
}
