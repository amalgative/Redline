/**
 * Live Playwright E2E probe (`probe-0952-record-interop.mjs`):
 *   - SignatureRequestDialog Record return-loop UI: Signed SHA-256,
 *     "Ready to discharge" badge, linked Record Job ID, and "Open in Record".
 *   - Record `.pickups.json` idempotent round-trip preserving `rec-anchor-*` IDs
 *     (initial create + updated reconcile -> 0 duplicates).
 *   - MarkupsListPanel row ContextMenu exposes "Promote to Record Issue (.json)…".
 *   - Browser runtime check of `promoteDiffRegionsToRecordBundle` & `buildPlanroomRecordBlobRef`.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0952-record-interop.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ expandMarkups: true });
const { page } = d;
await page.waitForTimeout(350);

// 1. Seed a completed Record-linked signing envelope and open SignatureRequestDialog.
await page.evaluate(async () => {
  const { useSignatureRequestStore } = await import("/src/state/signatureRequestStore.ts");
  const { bus } = await import("/src/ipc/bus.ts");
  const signedSha = "f".repeat(64);
  useSignatureRequestStore.getState().upsertEnvelope({
    schemaVersion: 1,
    id: "sr-rec-e2e",
    title: "CO #12 Owner Approval",
    documentName: "CO-12.pdf",
    documentSha256: "a".repeat(64),
    signedSha256: signedSha,
    createdAt: Date.now(),
    createdBy: "Amalgative Record",
    routingOrder: "sequential",
    signers: [
      {
        id: "sig-owner",
        order: 1,
        name: "Owner",
        email: "owner@example.com",
        role: "Owner",
        status: "signed",
        updatedAt: Date.now(),
      },
    ],
    fieldAssignments: [],
    events: [
      { at: Date.now(), signerId: "sender", signerName: "Amalgative Record", action: "created" },
      { at: Date.now(), signerId: "sig-owner", signerName: "Owner", action: "signed" },
    ],
    status: "completed",
    server: "https://collab.firm.example",
    recordJobId: "job-e2e-42",
    recordWorkspace: "ws-e2e",
  });
  bus.emit("sigreq:open", {
    reqId: "sr-rec-e2e",
    recordJobId: "job-e2e-42",
    recordWorkspace: "ws-e2e",
  });
});

await page.waitForSelector('[data-testid="sigreq-dialog"]', { timeout: 5000 });
const dlgText = await page.locator('[data-testid="sigreq-env-sr-rec-e2e"]').innerText();
d.check(await page.locator('[data-testid="sigreq-ready-discharge"]').isVisible(), "Ready to discharge badge visible");
d.check(dlgText.includes("Signed SHA-256 ffffffffffff"), `Signed SHA-256 shown in card (${dlgText.slice(0, 140)})`);
d.check(dlgText.includes("Record Job job-e2e-42"), "Linked Record Job ID shown in card");
d.check(await page.locator('[data-testid="sigreq-open-record"]').isEnabled(), "Open in Record button enabled");

await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// 2. Round-trip Record exportAnchorsToPickups JSON in live sceneStore without duplicates.
const roundTrip = await page.evaluate(async () => {
  const { parseDraftPickupPackage, previewDraftPickupReconcile } = await import("/src/engine/interop/draftPickups.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { AddMarkupsCommand, ModifyMarkupsCommand } = await import("/src/engine/commands/markupCommands.ts");
  const { history } = await import("/src/engine/commands/history.ts");
  const docId = useDocumentsStore.getState().activeDocId;

  const pkg1 = parseDraftPickupPackage(
    JSON.stringify({
      schema: "amalgative.redline.pickups.v1",
      document: "Civic-Center.pdf",
      exportedAt: "2026-12-26T00:00:00Z",
      count: 1,
      markups: [
        {
          id: "rec-anchor-e2e-1",
          kind: "callout",
          author: "Amalgative Record",
          subject: "A-101 · punch",
          status: "For Pickup",
          text: "Missing firestop at Grid C",
          color: "#e11d48",
          page: 1,
          rect: [100, 120, 24, 24],
        },
      ],
    }),
  );

  const cur0 = useSceneStore.getState().scenes[docId]?.markups ?? [];
  const p1 = previewDraftPickupReconcile(cur0, pkg1, { maxPage: 9 });
  const toAdd = p1.rows.map((r) => r.createMarkup).filter(Boolean);
  history.execute(new AddMarkupsCommand(docId, toAdd));

  const cur1 = useSceneStore.getState().scenes[docId]?.markups ?? [];
  const pkg2 = parseDraftPickupPackage(
    JSON.stringify({
      schema: "amalgative.redline.pickups.v1",
      document: "Civic-Center.pdf",
      exportedAt: "2026-12-26T01:00:00Z",
      count: 1,
      markups: [
        {
          id: "rec-anchor-e2e-1",
          kind: "callout",
          author: "Amalgative Record",
          subject: "A-101 · punch",
          status: "Back-Checked",
          text: "Firestop installed and inspected",
          color: "#e11d48",
          page: 1,
          rect: [100, 120, 24, 24],
        },
      ],
    }),
  );
  const p2 = previewDraftPickupReconcile(cur1, pkg2, { maxPage: 9 });
  const byId = new Map(cur1.map((m) => [m.id, m]));
  const before = [];
  const after = [];
  for (const r of p2.rows) {
    if (r.changed && r.markupId && r.after && byId.has(r.markupId)) {
      const orig = byId.get(r.markupId);
      before.push(orig);
      after.push({ ...orig, ...r.after });
    }
  }
  if (before.length > 0) history.execute(new ModifyMarkupsCommand(docId, before, after));
  const cur2 = useSceneStore.getState().scenes[docId]?.markups ?? [];
  const target = cur2.find((m) => m.id === "rec-anchor-e2e-1");

  return {
    firstCreateCount: p1.createCount,
    countAfterFirst: cur1.filter((m) => m.id === "rec-anchor-e2e-1").length,
    secondMatched: p2.matched,
    secondCreateCount: p2.createCount,
    secondChangedCount: p2.changedCount,
    countAfterSecond: cur2.filter((m) => m.id === "rec-anchor-e2e-1").length,
    finalStatus: target?.status,
    finalContent: target?.content,
  };
});

d.check(roundTrip.firstCreateCount === 1 && roundTrip.countAfterFirst === 1, `First import created 1 rec-anchor markup (${JSON.stringify(roundTrip)})`);
d.check(roundTrip.secondMatched === 1 && roundTrip.secondCreateCount === 0 && roundTrip.secondChangedCount === 1, "Second import reconciled by ID with 0 duplicates");
d.check(roundTrip.countAfterSecond === 1 && roundTrip.finalStatus === "Back-Checked", "Markup updated in place to Back-Checked");

// 3. Right-click rec-anchor row in Markups List and verify "Promote to Record Issue (.json)…" item.
await page.waitForTimeout(200);
const row = page.locator('.mk-list tbody tr[data-markup-id="rec-anchor-e2e-1"], .mk-list tbody tr[data-markup-id]').first();
await row.click({ button: "right" });
await page.waitForTimeout(150);
const menuText = await page.locator('.context-menu[role="menu"]').first().innerText();
d.check(menuText.includes("Promote to Record Issue"), `Row ContextMenu includes Promote to Record Issue (${menuText.slice(0, 160)})`);
await page.keyboard.press("Escape");

// 4. Verify diff region promotion & blobRef builders in live browser runtime.
const promo = await page.evaluate(async () => {
  const { buildPlanroomRecordBlobRef, promoteDiffRegionsToRecordBundle } = await import("/src/engine/interop/recordBridge.ts");
  const blobRef = buildPlanroomRecordBlobRef({
    server: "https://collab.firm.example",
    planroomId: "pr-1",
    planroomCode: "PR-1",
    fileId: "f-9",
    version: 2,
    fileName: "A-101.pdf",
    pdfSha256: "b".repeat(64),
    bytes: 12345,
    recordWorkspace: "ws-1",
  });
  const pkg = promoteDiffRegionsToRecordBundle(
    [{ page: 0, sheetLabel: "A-101", kind: "changed", rect: [10, 20, 110, 120] }],
    { documentName: "A-101.pdf", jobId: "job-1", blobRef },
  );
  return { schema: pkg.schema, blobSchema: pkg.blobRef?.schema, count: pkg.count, hasUrl: Boolean(pkg.blobRef?.recordBlobUrl) };
});
d.check(promo.schema === "amalgative.record.promotion.v1" && promo.blobSchema === "amalgative.record.blobref.v1" && promo.count === 1 && promo.hasUrl, "Browser promotion & blobRef payloads valid");

await d.report("Post-0.9.38 E2E — Record & Server v0.2.19 Interop");
