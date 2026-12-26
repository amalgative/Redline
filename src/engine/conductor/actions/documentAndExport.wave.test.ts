import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { conductor } from "../conductor";
import { registerDocumentAndExportActions } from "./documentAndExport";
import { docRegistry } from "../../documents/registry";
import { useDocumentsStore } from "../../../state/documentsStore";
import { useAppStore } from "../../../state/store";

registerDocumentAndExportActions();

async function makeMinimalPdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText("Sheet A-101 Floor Plan");
  return doc.save();
}

test("prepress.setOverlays toggles live TAC and trap overlays without mutating documents", async () => {
  const res = await conductor.dispatch("prepress.setOverlays", {
    tacEnabled: true,
    tacLimitPct: 280,
    trapEnabled: true,
    trapThresholdPct: 75,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    const val = res.result as {
      tacOverlay: { enabled: boolean; limitPct: number };
      trapOverlay: { enabled: boolean; thresholdPct: number };
    };
    assert.equal(val.tacOverlay.enabled, true);
    assert.equal(val.tacOverlay.limitPct, 280);
    assert.equal(val.trapOverlay.enabled, true);
    assert.equal(val.trapOverlay.thresholdPct, 75);
  }
  useAppStore.getState().setTacOverlay({ enabled: false, limitPct: 300 });
  useAppStore.getState().setTrapOverlay({ enabled: false, thresholdPct: 85 });
});

test("accessibility.audit and accessibility.saveTaggedCopy inspect and tag a loaded PDF cleanly", async () => {
  const docId = "test-a11y-wave-doc";
  const bytes = await makeMinimalPdfBytes();
  useDocumentsStore.setState((s) => ({
    documents: [
      ...s.documents.filter((d) => d.id !== docId),
      {
        id: docId,
        name: "A-101.pdf",
        path: null,
        pageCount: 1,
        currentPage: 0,
        zoom: 1,
        dirty: false,
      } as never,
    ],
    activeDocId: docId,
  }));
  docRegistry.set(docId, {
    pdfBytes: bytes.slice().buffer as ArrayBuffer,
    pageLabels: ["A-101"],
    renderer: { pageCount: () => 1, getPageText: async () => "Sheet A-101 Floor Plan" },
    pages: new Map(),
  } as never);

  try {
    const audit = await conductor.dispatch("accessibility.audit", { docId });
    assert.equal(audit.ok, true);
    if (audit.ok) {
      const val = audit.result as { tagged: boolean; pages: number; uaIssueCount: number };
      assert.equal(val.tagged, false);
      assert.equal(val.pages, 1);
      assert.ok(val.uaIssueCount >= 1);
    }

    const tagged = await conductor.dispatch("accessibility.saveTaggedCopy", {
      docId,
      lang: "en-US",
      title: "Sheet A-101",
      exposeTextRuns: true,
    });
    assert.equal(tagged.ok, true);
    if (tagged.ok) {
      const val = tagged.result as { ok: boolean; pages: number; byteLength: number; textRuns: number };
      assert.equal(val.ok, true);
      assert.equal(val.pages, 1);
      assert.ok(val.byteLength > bytes.byteLength);
      assert.ok(val.textRuns >= 1);
    }
  } finally {
    docRegistry.delete(docId);
    useDocumentsStore.setState((s) => ({
      documents: s.documents.filter((d) => d.id !== docId),
      activeDocId: null,
    }));
  }
});

test("compare.revisionMatrix refuses comparing a document with itself and succeeds for two sets", async () => {
  const selfRes = await conductor.dispatch("compare.revisionMatrix", {
    originalDocId: "same",
    revisedDocId: "same",
  });
  assert.equal(selfRes.ok, false);

  const a = "rev-a";
  const b = "rev-b";
  const bytes = await makeMinimalPdfBytes();
  docRegistry.set(a, {
    pdfBytes: bytes.slice().buffer as ArrayBuffer,
    pageLabels: ["A-101"],
    renderer: { pageCount: () => 1, getPageText: async () => "Original text" },
    pages: new Map(),
  } as never);
  docRegistry.set(b, {
    pdfBytes: bytes.slice().buffer as ArrayBuffer,
    pageLabels: ["A-101"],
    renderer: { pageCount: () => 1, getPageText: async () => "Revised text" },
    pages: new Map(),
  } as never);

  try {
    const res = await conductor.dispatch("compare.revisionMatrix", {
      originalDocId: a,
      revisedDocId: b,
      includeCsv: true,
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      const val = res.result as { summary: { modified: number }; csv?: string };
      assert.equal(val.summary.modified, 1);
      assert.ok(typeof val.csv === "string" && val.csv.includes("modified"));
    }
  } finally {
    docRegistry.delete(a);
    docRegistry.delete(b);
  }
});

test("record.promoteSelection, record.pushSelection, and export.quantityLinksAmqty operate on open scene markups", async () => {
  const { useSceneStore } = await import("../../../state/sceneStore");
  const { DEFAULT_STYLE } = await import("../../scene/markup");
  const docId = "test-record-amqty-doc";
  useDocumentsStore.setState((s) => ({
    documents: [
      ...s.documents.filter((d) => d.id !== docId),
      {
        id: docId,
        name: "A-101.pdf",
        path: null,
        pageCount: 1,
        currentPage: 0,
        zoom: 1,
        dirty: false,
      } as never,
    ],
    activeDocId: docId,
  }));
  useSceneStore.setState((s) => ({
    scenes: {
      ...s.scenes,
      [docId]: {
        markups: [
          {
            id: "mk-q-1",
            type: "count",
            page: 0,
            layerId: null,
            author: "Estimator",
            subject: "Fire Damper",
            createdAt: 1,
            x: 120,
            y: 220,
            ...DEFAULT_STYLE,
          },
          {
            id: "mk-q-2",
            type: "length",
            page: 0,
            layerId: null,
            author: "Estimator",
            subject: "2-Hr Wall",
            createdAt: 2,
            x1: 0,
            y1: 0,
            x2: 144,
            y2: 0,
            ...DEFAULT_STYLE,
          },
        ],
        selection: ["mk-q-1"],
        layers: [],
        activeLayerId: null,
      },
    },
  }));

  try {
    const promo = await conductor.dispatch("record.promoteSelection", { docId, jobId: "job-7" });
    assert.equal(promo.ok, true);
    if (promo.ok) {
      const val = promo.result as { schema: string; count: number; json: string };
      assert.equal(val.schema, "amalgative.record.promotion.v1");
      assert.equal(val.count, 1);
      assert.ok(val.json.includes("Fire Damper"));
    }

    const amqty = await conductor.dispatch("export.quantityLinksAmqty", {
      docId,
      projectName: "Civic Center",
      projectNumber: "26-101",
    });
    assert.equal(amqty.ok, true);
    if (amqty.ok) {
      const val = amqty.result as { schemaVersion: number; count: number; project: { name: string; number: string } };
      assert.equal(val.schemaVersion, 1);
      assert.equal(val.count, 2);
      assert.deepEqual(val.project, { name: "Civic Center", number: "26-101" });
    }

    // record.pushSelection refuses cleanly without a connected Plan Room or explicit server/workspace
    const pushRefused = await conductor.dispatch("record.pushSelection", { docId });
    assert.equal(pushRefused.ok, false);

    // document.importCdSet parses a Draft 0.9.30 Full CD Set ZIP from base64
    const { buildZip } = await import("../../export/zipArchive");
    const enc = new TextEncoder();
    const cdZip = buildZip([
      {
        name: "manifest.json",
        data: enc.encode(
          JSON.stringify({
            format: "amalgative-cd-set",
            version: 1,
            projectName: "Harbor Station",
            projectNumber: "26-410",
            generatedAt: "2026-12-26T18:00:00Z",
            counts: { levels: 2, elements: 30, views: 4, sheets: 2, specItems: 0, takeoffGrandTotal: 5000 },
          }),
        ),
      },
      { name: "sheets-index.csv", data: enc.encode("Number,Name,Viewports\nA1.01,Plan,2\n") },
      { name: "schedules/doors.csv", data: enc.encode("Mark,Type\nD1,Single\n") },
      { name: "sheets-set.pdf", data: enc.encode("%PDF-1.4\n%stub\n") },
    ]);
    let bin = "";
    for (let i = 0; i < cdZip.length; i++) bin += String.fromCharCode(cdZip[i]!);
    const cdRes = await conductor.dispatch("document.importCdSet", { base64: btoa(bin) });
    assert.equal(cdRes.ok, true);
    if (cdRes.ok) {
      const val = cdRes.result as { packageKind: string; projectName: string; sheetCount: number; hasSheetsPdf: boolean; scheduleCounts: Record<string, number> };
      assert.equal(val.packageKind, "cd-set");
      assert.equal(val.projectName, "Harbor Station");
      assert.equal(val.sheetCount, 1);
      assert.equal(val.hasSheetsPdf, true);
      assert.equal(val.scheduleCounts.doors, 1);
    }
  } finally {
    useSceneStore.setState((s) => {
      const next = { ...s.scenes };
      delete next[docId];
      return { scenes: next };
    });
    useDocumentsStore.setState((s) => ({
      documents: s.documents.filter((d) => d.id !== docId),
      activeDocId: null,
    }));
  }
});
