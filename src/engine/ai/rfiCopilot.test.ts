import test from "node:test";
import assert from "node:assert/strict";
import { buildEnrichedRfiDraft, extractCsiSpecCitations, extractSheetReferences } from "./rfiCopilot";

test("rfiCopilot extracts CSI citations and sheet references into enriched RFI drafts", () => {
  const text = "Conflict between Section 23 05 00 ductwork and 09 21 16 framing shown on A-101 and M-202A.";
  const csi = extractCsiSpecCitations(text);
  assert.deepEqual(csi.map((c) => c.code), ["23 05 00", "09 21 16"]);
  assert.deepEqual(extractSheetReferences(text), ["A-101", "M-202A"]);

  const draft = buildEnrichedRfiDraft({
    aiText: text,
    rfiNumber: "RFI-042",
    activeDocName: "Permit.pdf",
    pageLabel: "M-202A",
    author: "L. Rose",
    croppedSnapshotDataUrl: "data:image/png;base64,AAAA",
  });
  assert.equal(draft.rfiNumber, "RFI-042");
  assert.ok(draft.question?.includes("Spec References: 23 05 00, 09 21 16"));
  assert.ok(draft.question?.includes("Drawing Sheets: A-101, M-202A"));
});
