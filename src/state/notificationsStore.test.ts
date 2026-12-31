import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { useNotificationsStore } from "./notificationsStore.ts";
import { useAppStore } from "./store.ts";
import { summarizeSignatures } from "../ui/SignatureBanner.tsx";
import type { SignatureInfo } from "../engine/sign/signatures.ts";

describe("Notifications Store & Signature Alert Summary", () => {
  it("pushes, deduplicates consecutive duplicates within 3s, marks read, dismisses, and clears", () => {
    useNotificationsStore.getState().clearAll();
    const id1 = useNotificationsStore.getState().pushNotification({
      docId: "doc-1",
      severity: "info",
      message: "Imported 49 markups from this PDF's annotations.",
      source: "import",
      actionId: "openMarkups",
      actionLabel: "Markups List",
      createdAt: 1000,
    });
    const id2 = useNotificationsStore.getState().pushNotification({
      docId: "doc-1",
      severity: "info",
      message: "Imported 49 markups from this PDF's annotations.",
      source: "import",
      createdAt: 2500,
    });
    assert.equal(id2, id1, "expected consecutive duplicate within 3s to deduplicate");
    assert.equal(useNotificationsStore.getState().items.length, 1);
    assert.equal(useNotificationsStore.getState().items[0]!.read, false);

    useNotificationsStore.getState().markAllRead();
    assert.equal(useNotificationsStore.getState().items[0]!.read, true);

    useNotificationsStore.getState().dismissNotification(id1);
    assert.equal(useNotificationsStore.getState().items.length, 0);
  });

  it("mirrors useAppStore notice and error transitions into notification history", () => {
    useNotificationsStore.getState().clearAll();
    useAppStore.getState().setNotice(null);
    useAppStore.getState().setError(null);

    useAppStore.getState().setNotice("Exported 5D SOV workbook.");
    assert.equal(useNotificationsStore.getState().items[0]?.message, "Exported 5D SOV workbook.");
    assert.equal(useNotificationsStore.getState().items[0]?.severity, "info");

    useAppStore.getState().setError("Could not save PDF.");
    assert.equal(useNotificationsStore.getState().items[0]?.message, "Could not save PDF.");
    assert.equal(useNotificationsStore.getState().items[0]?.severity, "error");

    useAppStore.getState().setNotice(null);
    useAppStore.getState().setError(null);
  });

  it("summarizes signature problem, awaiting, and verified states cleanly", () => {
    const problem = summarizeSignatures([
      {
        fieldName: "Signature1",
        signed: true,
        status: { state: "modified-after" },
      } as unknown as SignatureInfo,
    ]);
    assert.equal(problem.kind, "problem");
    if (problem.kind === "problem") {
      assert.equal(problem.field, "Signature1");
      assert.equal(problem.reasonKey, "sigban.reasonModified");
    }

    const awaiting = summarizeSignatures([
      { fieldName: "SigField1", signed: false, status: { state: "unsigned" } } as unknown as SignatureInfo,
    ]);
    assert.equal(awaiting.kind, "awaiting");

    const verified = summarizeSignatures([
      { fieldName: "Sig1", signed: true, certifies: true, status: { state: "valid" } } as unknown as SignatureInfo,
    ]);
    assert.equal(verified.kind, "verified");
  });
});
