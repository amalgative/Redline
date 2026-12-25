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
