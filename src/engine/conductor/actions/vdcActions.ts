import { z } from "zod";
import { conductor } from "../conductor";
import { resolveDocId } from "./shared";
import { useDocumentsStore } from "../../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../../state/sceneStore";
import { useSettingsStore } from "../../../state/settingsStore";
import { resolvePageLabel } from "../../../state/pageModelStore";
import { docRegistry } from "../../documents/registry";

/**
 * Competitive Leapfrog Wave (Track 6) Conductor / MCP actions.
 *
 * ⚠ Every engine import lives dynamically inside `run` so registering these
 * actions adds almost zero bytes to the `index-*.js` startup bundle.
 */
export function registerVdcActions(): void {
  conductor.register({
    name: "takeoff.autoRooms",
    kind: "mutate",
    title: "Auto-segment floor-plan rooms",
    description:
      "Use when automating floor-plan takeoff on an architectural sheet: segments enclosed rooms offline, auto-names each room from interior text, and optionally creates Spaces, Floor Area, and Wall Perimeter markups.",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().min(0).optional(),
      apply: z.boolean().optional(),
      createSpaces: z.boolean().optional(),
      createAreas: z.boolean().optional(),
      createWalls: z.boolean().optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      if (!doc) throw new Error("No open document");
      const page = p.page ?? Math.max(0, doc.currentPage ?? 0);

      const [
        { runAutoRoomTakeoff, buildAutoRoomTakeoffArtifacts },
        { useCalibrationStore },
        { useSpacesStore },
        { history },
        { AddMarkupsCommand },
        { currentAuthor },
      ] = await Promise.all([
        import("../../measure/autoRoomRun"),
        import("../../../state/calibrationStore"),
        import("../../../state/spacesStore"),
        import("../../commands/history"),
        import("../../commands/markupCommands"),
        import("../../../state/authorStore"),
      ]);

      const existingSpaces = useSpacesStore.getState().byDoc[docId]?.spaces ?? [];
      const calibration = useCalibrationStore.getState().byDoc[docId] ?? null;
      const proposals = await runAutoRoomTakeoff(docId, page, { calibration, existingSpaces });

      let spacesCreated = 0;
      let markupsCreated = 0;
      if (p.apply && proposals.length > 0) {
        const sc = sceneOf(useSceneStore.getState(), docId);
        const artifacts = buildAutoRoomTakeoffArtifacts(proposals, {
          createSpaces: p.createSpaces ?? true,
          createAreas: p.createAreas ?? true,
          createWalls: p.createWalls ?? true,
          deductOpenings: true,
          page,
          layerId: sc.activeLayerId,
          author: currentAuthor(),
        });
        for (const sp of artifacts.spaces) {
          useSpacesStore.getState().add(docId, sp);
          spacesCreated++;
        }
        if (artifacts.markups.length > 0) {
          history.execute(new AddMarkupsCommand(docId, artifacts.markups, "Auto-Room Takeoff"));
          markupsCreated = artifacts.markups.length;
        }
      }

      return {
        page,
        roomCount: proposals.length,
        rooms: proposals.map((r) => ({
          name: r.name,
          areaLabel: r.areaLabel,
          perimeterLabel: r.perimeterLabel,
          openingGaps: r.openingGaps,
        })),
        spacesCreated,
        markupsCreated,
      };
    },
  });

  conductor.register({
    name: "takeoff.reconcileBim",
    kind: "read",
    title: "Reconcile 2D takeoff vs. 3D BIM",
    description:
      "Use when verifying 2D takeoff completeness against a loaded 3D IFC/BIM model: compares 2D sheet takeoff markups against 3D elements and returns matched categories, variances, BIM-only items, and 2D-only items.",
    params: z.object({
      docId: z.string().optional(),
      tolerancePct: z.number().min(0).max(100).optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const [{ reconcile2dAnd3dTakeoff }, { useModel3DStore }, { useCalibrationStore }, { useSpacesStore }] =
        await Promise.all([
          import("../../model3d/bimReconcile2d3d"),
          import("../../../state/model3dStore"),
          import("../../../state/calibrationStore"),
          import("../../../state/spacesStore"),
        ]);
      const sc = sceneOf(useSceneStore.getState(), docId);
      const bimRoots = useModel3DStore.getState().activeRootsByDoc[docId] ?? [];
      return reconcile2dAnd3dTakeoff({
        markups: sc.markups,
        bimRoots,
        calibration: useCalibrationStore.getState().byDoc[docId] ?? null,
        spaces: useSpacesStore.getState().byDoc[docId]?.spaces ?? [],
        ...(p.tolerancePct !== undefined ? { tolerancePct: p.tolerancePct } : {}),
      });
    },
  });

  conductor.register({
    name: "takeoff.exportSov",
    kind: "read",
    title: "Export 5D AIA G703 Schedule of Values",
    description:
      "Use when preparing a CSI MasterFormat Schedule of Values or pay-app export: computes a 5D bid rollup with Labor/Material/Equipment/Sub split and returns AIA G703 CSV text and totals.",
    params: z.object({
      docId: z.string().optional(),
      regionalFactor: z.number().positive().optional(),
      retainagePct: z.number().min(0).max(25).optional(),
      overheadPct: z.number().min(0).max(100).optional(),
      profitPct: z.number().min(0).max(100).optional(),
      taxPct: z.number().min(0).max(100).optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      const [
        { resolveAssemblies, rollupAssemblies },
        { computeBidRollup },
        { buildAiaG703Schedule, exportAiaG703Csv },
        { useCalibrationStore },
        { useSpacesStore },
      ] = await Promise.all([
        import("../../measure/assemblies"),
        import("../../measure/bidRollup"),
        import("../../measure/bidWorkbook5d"),
        import("../../../state/calibrationStore"),
        import("../../../state/spacesStore"),
      ]);
      const sc = sceneOf(useSceneStore.getState(), docId);
      const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
      const bom = rollupAssemblies(sc.markups, assemblies, useCalibrationStore.getState().byDoc[docId] ?? null);
      const rollup = computeBidRollup(bom, sc.markups, {
        groupBy: "csi",
        overheadPct: p.overheadPct ?? 10,
        profitPct: p.profitPct ?? 5,
        taxPct: p.taxPct ?? 0,
        spaces: useSpacesStore.getState().byDoc[docId]?.spaces ?? [],
      });
      const schedule = buildAiaG703Schedule(rollup, {
        projectTitle: doc?.name ?? "Project",
        ...(p.regionalFactor !== undefined ? { regionalFactor: p.regionalFactor } : {}),
        ...(p.retainagePct !== undefined ? { retainagePct: p.retainagePct } : {}),
      });
      return {
        totalScheduledValue: schedule.totalScheduledValue,
        rowCount: schedule.rows.length,
        csv: exportAiaG703Csv(schedule),
      };
    },
  });

  conductor.register({
    name: "qa.drawingGraph",
    kind: "read",
    title: "Build Drawing Knowledge Graph",
    description:
      "Use when auditing cross-sheet navigation or checking for unreferenced details before issuing a drawing set: indexes detail callouts, inbound back-references, orphan detail sheets, and broken callouts.",
    params: z.object({
      docId: z.string().optional(),
      maxPages: z.number().int().min(1).max(200).optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      if (!doc) throw new Error("No open document");
      const rt = docRegistry.get(docId);
      const [{ buildDrawingKnowledgeGraph }, { useLinksStore }] = await Promise.all([
        import("../../links/drawingGraph"),
        import("../../../state/linksStore"),
      ]);
      const limit = Math.min(doc.pageCount, p.maxPages ?? 40);
      const pageLabels: string[] = [];
      const pageRuns: { page: number; runs: import("../../render/PdfRenderer").TextRun[] }[] = [];
      for (let i = 0; i < limit; i++) {
        pageLabels.push(resolvePageLabel(docId, i, rt?.pageLabels));
        if (rt?.renderer.getPageTextRuns) {
          const runs = await rt.renderer.getPageTextRuns(i).catch(() => []);
          pageRuns.push({ page: i, runs });
        }
      }
      const lk = useLinksStore.getState().ofDoc(docId);
      return buildDrawingKnowledgeGraph({
        pageRuns,
        pageLabels,
        pageCount: doc.pageCount,
        existingLinks: lk.hyperlinks,
        places: lk.places,
      });
    },
  });
}
