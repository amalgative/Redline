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

  conductor.register({
    name: "takeoff.autoTrace",
    kind: "mutate",
    title: "Vector auto-trace CAD runs and areas",
    description:
      "Use when tracing connected CAD vector walls, pipes, ducts, or closed boundaries on a sheet into calibrated Polylength or Area markups.",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().min(0).optional(),
      x: z.number().optional(),
      y: z.number().optional(),
      mode: z.enum(["auto", "polylength", "area"]).optional(),
      apply: z.boolean().optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      const rt = docRegistry.get(docId);
      if (!doc || !rt) throw new Error("No open document");
      const page = p.page ?? Math.max(0, doc.currentPage ?? 0);
      const [
        { traceVectorFromPoint, tracePageVectorCandidates, buildAutoTraceMarkup },
        { useCalibrationStore },
        { history },
        { AddMarkupsCommand },
        { currentAuthor },
      ] = await Promise.all([
        import("../../measure/vectorAutoTrace"),
        import("../../../state/calibrationStore"),
        import("../../commands/history"),
        import("../../commands/markupCommands"),
        import("../../../state/authorStore"),
      ]);
      const cal = useCalibrationStore.getState().byDoc[docId] ?? null;
      const subRes = rt.renderer.getPageSubpaths
        ? await rt.renderer.getPageSubpaths(page, { minX: -1e6, minY: -1e6, maxX: 1e6, maxY: 1e6 })
        : { subpaths: [] };
      const candidates =
        typeof p.x === "number" && typeof p.y === "number"
          ? (() => {
              const one = traceVectorFromPoint(subRes.subpaths, { x: p.x, y: p.y }, { mode: p.mode ?? "auto", calibration: cal, page });
              return one ? [one] : [];
            })()
          : tracePageVectorCandidates(subRes.subpaths, { mode: p.mode ?? "auto", calibration: cal, page });
      let created = 0;
      if (p.apply && candidates.length > 0) {
        const sc = sceneOf(useSceneStore.getState(), docId);
        const markups = candidates.slice(0, 12).map((c) =>
          buildAutoTraceMarkup(c, { page, author: currentAuthor(), layerId: sc.activeLayerId }),
        );
        history.execute(new AddMarkupsCommand(docId, markups, "Vector Auto-Trace"));
        created = markups.length;
      }
      return { page, candidateCount: candidates.length, created, labels: candidates.slice(0, 12).map((c) => c.label) };
    },
  });

  conductor.register({
    name: "takeoff.detectMepFittings",
    kind: "mutate",
    title: "Detect MEP fittings and vertical risers",
    description:
      "Use when analyzing linear MEP duct, pipe, or conduit polylength runs to auto-count 90° elbows, 45° bends, tees, crosses, and vertical riser allowances.",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().min(0).optional(),
      apply: z.boolean().optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      if (!doc) throw new Error("No open document");
      const page = p.page ?? Math.max(0, doc.currentPage ?? 0);
      const sc = sceneOf(useSceneStore.getState(), docId);
      const [
        { analyzeMepLinearNetwork },
        { useCalibrationStore },
        { history },
        { AddMarkupsCommand, ModifyMarkupsCommand },
        { currentAuthor },
      ] = await Promise.all([
        import("../../measure/mepNetworkTakeoff"),
        import("../../../state/calibrationStore"),
        import("../../commands/history"),
        import("../../commands/markupCommands"),
        import("../../../state/authorStore"),
      ]);
      const rt = docRegistry.get(docId);
      const rawText = rt?.renderer.getPageTextRuns ? await rt.renderer.getPageTextRuns(page).catch(() => []) : [];
      const textRuns = Array.isArray(rawText)
        ? rawText.map((t) => ({
            str: String(t.str ?? ""),
            x: Number(t.x ?? 0),
            y: Number(t.y ?? 0),
            width: Number(t.width ?? 0),
            height: Number(t.height ?? 0),
          }))
        : [];
      const res = analyzeMepLinearNetwork({
        markups: sc.markups,
        page,
        textRuns,
        calibration: useCalibrationStore.getState().byDoc[docId] ?? null,
        author: currentAuthor(),
        layerId: sc.activeLayerId,
      });
      if (p.apply !== false) {
        if (res.fittingMarkups.length > 0) {
          history.execute(new AddMarkupsCommand(docId, res.fittingMarkups, "MEP Fittings Auto-Takeoff"));
        }
        if (res.runUpdates.length > 0) {
          history.execute(
            new ModifyMarkupsCommand(
              docId,
              res.runUpdates.map((u) => u.before),
              res.runUpdates.map((u) => u.after),
            ),
          );
        }
      }
      return {
        page,
        analyzedRuns: res.analyzedRuns,
        countsByKind: res.countsByKind,
        totalVerticalRise: res.totalVerticalRise,
      };
    },
  });

  conductor.register({
    name: "takeoff.analyzeEarthworkSlope",
    kind: "mutate",
    title: "Analyze civil cut/fill earthwork and roof slope",
    description:
      "Use when analyzing grading or roofing Area markups: computes Cut/Fill CY from spot elevations and applies detected roof pitch/grade slopes.",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().min(0).optional(),
      apply: z.boolean().optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      if (!doc) throw new Error("No open document");
      const page = p.page ?? Math.max(0, doc.currentPage ?? 0);
      const sc = sceneOf(useSceneStore.getState(), docId);
      const [{ analyzeEarthworkAndRoofSlope }, { useCalibrationStore }, { history }, { ModifyMarkupsCommand }] =
        await Promise.all([
          import("../../measure/earthworkAndSlopeTakeoff"),
          import("../../../state/calibrationStore"),
          import("../../commands/history"),
          import("../../commands/markupCommands"),
        ]);
      const rt = docRegistry.get(docId);
      const rawText = rt?.renderer.getPageTextRuns ? await rt.renderer.getPageTextRuns(page).catch(() => []) : [];
      const textRuns = Array.isArray(rawText)
        ? rawText.map((t) => ({
            str: String(t.str ?? ""),
            x: Number(t.x ?? 0),
            y: Number(t.y ?? 0),
            width: Number(t.width ?? 0),
            height: Number(t.height ?? 0),
          }))
        : [];
      const res = analyzeEarthworkAndRoofSlope({
        markups: sc.markups,
        page,
        textRuns,
        calibration: useCalibrationStore.getState().byDoc[docId] ?? null,
      });
      if (p.apply !== false && res.markupUpdates.length > 0) {
        history.execute(
          new ModifyMarkupsCommand(
            docId,
            res.markupUpdates.map((u) => u.before),
            res.markupUpdates.map((u) => u.after),
          ),
        );
      }
      return {
        page,
        earthworkZones: res.earthworkZones.length,
        slopedRoofs: res.slopedRoofs.length,
        totalCutCy: res.totalCutCy,
        totalFillCy: res.totalFillCy,
        totalNetCy: res.totalNetCy,
      };
    },
  });

  conductor.register({
    name: "takeoff.analyzeStructural",
    kind: "mutate",
    title: "Analyze structural concrete, formwork, rebar and steel",
    description:
      "Use when taking off structural concrete slabs/beams or wide-flange steel: parses thickness, rebar grids (#3-#11), and W-shapes into CY, SFCA, rebar tons, and steel tons.",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().min(0).optional(),
      apply: z.boolean().optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      if (!doc) throw new Error("No open document");
      const page = p.page ?? Math.max(0, doc.currentPage ?? 0);
      const sc = sceneOf(useSceneStore.getState(), docId);
      const [{ analyzeStructuralConcreteAndSteel }, { useCalibrationStore }, { history }, { ModifyMarkupsCommand }] =
        await Promise.all([
          import("../../measure/structuralConcreteTakeoff"),
          import("../../../state/calibrationStore"),
          import("../../commands/history"),
          import("../../commands/markupCommands"),
        ]);
      const rt = docRegistry.get(docId);
      const rawText = rt?.renderer.getPageTextRuns ? await rt.renderer.getPageTextRuns(page).catch(() => []) : [];
      const textRuns = Array.isArray(rawText)
        ? rawText.map((t) => ({
            str: String(t.str ?? ""),
            x: Number(t.x ?? 0),
            y: Number(t.y ?? 0),
            width: Number(t.width ?? 0),
            height: Number(t.height ?? 0),
          }))
        : [];
      const res = analyzeStructuralConcreteAndSteel({
        markups: sc.markups,
        page,
        textRuns,
        calibration: useCalibrationStore.getState().byDoc[docId] ?? null,
      });
      if (p.apply !== false && res.markupUpdates.length > 0) {
        history.execute(
          new ModifyMarkupsCommand(
            docId,
            res.markupUpdates.map((u) => u.before),
            res.markupUpdates.map((u) => u.after),
          ),
        );
      }
      return {
        page,
        elementCount: res.rows.length,
        totalConcreteCy: res.totalConcreteCy,
        totalFormworkSfca: res.totalFormworkSfca,
        totalRebarTons: res.totalRebarTons,
        totalSteelTons: res.totalSteelTons,
      };
    },
  });

  conductor.register({
    name: "takeoff.embodiedCarbon",
    kind: "read",
    title: "Compute 6D embodied carbon and UNIFORMAT II rollup",
    description:
      "Use when evaluating 6D A1-A3 embodied carbon (kgCO2e / tCO2e) and UNIFORMAT II cost/carbon totals across takeoff assemblies and structural elements.",
    params: z.object({
      docId: z.string().optional(),
      lowCarbonAlternate: z.boolean().optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      const [{ resolveAssemblies, rollupAssemblies }, { computeEmbodiedCarbon6dReport }, { useCalibrationStore }] =
        await Promise.all([
          import("../../measure/assemblies"),
          import("../../measure/embodiedCarbon6d"),
          import("../../../state/calibrationStore"),
        ]);
      const sc = sceneOf(useSceneStore.getState(), docId);
      const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
      const bom = rollupAssemblies(sc.markups, assemblies, useCalibrationStore.getState().byDoc[docId] ?? null);
      return computeEmbodiedCarbon6dReport({
        projectTitle: doc?.name ?? "Project",
        bom,
        markups: sc.markups,
        lowCarbonAlternate: p.lowCarbonAlternate,
      });
    },
  });

  conductor.register({
    name: "takeoff.syncSequenceBid",
    kind: "effect",
    title: "Sync 5D SOV or 6D carbon workbook to Sequence",
    description:
      "Use when pushing Redline's 5D AIA G703 SOV or 6D UNIFORMAT II Embodied Carbon workbook to a live Amalgative Sequence room via batch grid upsert.",
    params: z.object({
      docId: z.string().optional(),
      mode: z.enum(["sov", "energyAudit"]).optional(),
      sheetId: z.string().optional(),
    }),
    handler: async (p) => {
      const docId = resolveDocId(p.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === docId);
      if (!doc) throw new Error("No open document");
      const [
        { resolveAssemblies, rollupAssemblies },
        { computeBidRollup },
        { buildAiaG703Schedule },
        { summarizeFieldProgress },
        { buildSequenceSovUpsertPayload },
        { computeEmbodiedCarbon6dReport, buildSequenceEnergyAuditUpsertPayload },
        { upsertSequenceGrid },
        { loadStoredSequenceTarget, defaultSequenceServerUrl, tokenForSequenceServer },
        { useCalibrationStore },
        { useSpacesStore },
      ] = await Promise.all([
        import("../../measure/assemblies"),
        import("../../measure/bidRollup"),
        import("../../measure/bidWorkbook5d"),
        import("../../measure/fieldProgress"),
        import("../../measure/sequence5dSync"),
        import("../../measure/embodiedCarbon6d"),
        import("../../../ipc/sequenceClient"),
        import("../../../ui/SendToSequenceDialog"),
        import("../../../state/calibrationStore"),
        import("../../../state/spacesStore"),
      ]);
      const sc = sceneOf(useSceneStore.getState(), docId);
      const cal = useCalibrationStore.getState().byDoc[docId] ?? null;
      const assemblies = resolveAssemblies(useSettingsStore.getState().settings.takeoffAssemblies);
      const bom = rollupAssemblies(sc.markups, assemblies, cal);
      const target = loadStoredSequenceTarget();
      const serverUrl = target.serverUrl.trim() || defaultSequenceServerUrl();
      const roomId = target.roomId.trim();
      const sheetId = p.sheetId?.trim() || target.sheetId.trim() || (p.mode === "energyAudit" ? "energy-audit-6d" : "sov-5d");

      const payload =
        p.mode === "energyAudit"
          ? buildSequenceEnergyAuditUpsertPayload(
              computeEmbodiedCarbon6dReport({ projectTitle: doc.name, bom, markups: sc.markups }),
              sheetId,
            )
          : buildSequenceSovUpsertPayload(
              buildAiaG703Schedule(
                computeBidRollup(bom, sc.markups, {
                  groupBy: "csi",
                  overheadPct: 10,
                  profitPct: 5,
                  taxPct: 0,
                  spaces: useSpacesStore.getState().byDoc[docId]?.spaces ?? [],
                }),
                { projectTitle: doc.name, progressByKey: summarizeFieldProgress(sc.markups).progressByKey },
              ),
              sc.markups,
              { sheetId, docName: doc.name },
            );

      if (!roomId) {
        return { synced: false, rowCount: payload.rows.length, sheetId, note: "No Sequence room configured" };
      }
      const res = await upsertSequenceGrid(serverUrl, tokenForSequenceServer(serverUrl), roomId, payload);
      return { synced: true, ...res, sheetId };
    },
  });
}
