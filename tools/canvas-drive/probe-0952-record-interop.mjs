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

// 4. Verify diff region promotion, blobRef & deterministic 2D takeoff .amqty builders in live browser runtime.
const promo = await page.evaluate(async () => {
  const { buildPlanroomRecordBlobRef, promoteDiffRegionsToRecordBundle } = await import("/src/engine/interop/recordBridge.ts");
  const { buildTakeoffAmqtyDocument } = await import("/src/engine/export/quantityLink.ts");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const docMeta = useDocumentsStore.getState().documents.find((x) => x.id === docId);
  const markups = useSceneStore.getState().scenes[docId]?.markups ?? [];
  const amqty1 = buildTakeoffAmqtyDocument(
    [{ docName: docMeta?.name ?? "sheet.pdf", markups }],
    { projectName: "Civic Center", projectNumber: "26-101" },
  );
  const amqty2 = buildTakeoffAmqtyDocument(
    [{ docName: docMeta?.name ?? "sheet.pdf", markups }],
    { projectName: "Civic Center", projectNumber: "26-101" },
  );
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
  return {
    schema: pkg.schema,
    blobSchema: pkg.blobRef?.schema,
    count: pkg.count,
    hasUrl: Boolean(pkg.blobRef?.recordBlobUrl),
    amqtyDeterministic: amqty1.bytes.length === amqty2.bytes.length && amqty1.bytes.every((b, i) => b === amqty2.bytes[i]),
    amqtyLinks: amqty1.doc.links.length,
    amqtyProjectNum: amqty1.doc.project.number,
  };
});
d.check(
  promo.schema === "amalgative.record.promotion.v1" && promo.blobSchema === "amalgative.record.blobref.v1" && promo.count === 1 && promo.hasUrl,
  "Browser promotion & blobRef payloads valid",
);
d.check(
  promo.amqtyDeterministic && promo.amqtyLinks >= 1 && promo.amqtyProjectNum === "26-101",
  `Browser .amqty export deterministic (${JSON.stringify(promo)})`,
);

// 5. Open QuantityLinkDialog & verify .amqty import/export controls + Dark/Light modal geometry.
for (const theme of ["dark", "light"]) {
  await page.evaluate(async (preset) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset } }));
  }, theme);
  await page.waitForTimeout(150);

  // Open Quantity Link via Command Palette
  await page.keyboard.press("Control+k");
  await page.waitForTimeout(150);
  await page.keyboard.type("Quantity Link");
  await page.waitForTimeout(150);
  await page.keyboard.press("Enter");
  await page.waitForSelector('[data-testid="qlink-export-amqty"]', { timeout: 5000 });

  const qlinkCheck = await page.evaluate(() => {
    const modal = document.querySelector(".modal");
    const imp = document.querySelector('[data-testid="qlink-import-draft"]');
    const exp = document.querySelector('[data-testid="qlink-export-amqty"]');
    if (!modal || !imp || !exp) return { ok: false, reason: "missing controls" };
    const r = modal.getBoundingClientRect();
    const cs = getComputedStyle(modal);
    const fitsViewport = r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1;
    return {
      ok: fitsViewport && cs.color !== cs.backgroundColor,
      fitsViewport,
      importText: imp.textContent?.trim(),
      exportText: exp.textContent?.trim(),
      exportDisabled: exp.hasAttribute("disabled"),
    };
  });
  d.check(
    qlinkCheck.ok && !qlinkCheck.exportDisabled && qlinkCheck.importText?.includes(".amqty") && qlinkCheck.exportText?.includes(".amqty"),
    `QuantityLinkDialog (${theme} theme) fits viewport with .amqty controls (${JSON.stringify(qlinkCheck)})`,
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);

  // Re-open SignatureRequestDialog and confirm theme contrast & bounds
  await page.evaluate(async () => {
    const { bus } = await import("/src/ipc/bus.ts");
    bus.emit("sigreq:open", { reqId: "sr-rec-e2e", recordJobId: "job-e2e-42", recordWorkspace: "ws-e2e" });
  });
  await page.waitForSelector('[data-testid="sigreq-dialog"]', { timeout: 5000 });
  const sigCheck = await page.evaluate(() => {
    const modal = document.querySelector('[data-testid="sigreq-dialog"]');
    const badge = document.querySelector('[data-testid="sigreq-ready-discharge"]');
    if (!modal || !badge) return { ok: false };
    const r = modal.getBoundingClientRect();
    const cs = getComputedStyle(modal);
    return {
      ok: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 && cs.color !== cs.backgroundColor,
      badgeText: badge.textContent?.trim(),
    };
  });
  d.check(sigCheck.ok, `SignatureRequestDialog (${theme} theme) fits viewport & contrasts cleanly (${JSON.stringify(sigCheck)})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
}

// 6. Verify Draft 0.9.30 Full CD Set ZIP intake & BIM .amqty vs 2D variance in live browser runtime.
const cdAndVariance = await page.evaluate(async () => {
  const { buildZip } = await import("/src/engine/export/zipArchive.ts");
  const { parseSubmittalPackageZip, CD_SET_PACKAGE_FORMAT } = await import("/src/engine/interop/submittalPackage.ts");
  const { quantitySnapshotFromAmqty, captureQuantitySnapshot, computeQuantityDelta } = await import("/src/engine/measure/quantityAudit.ts");
  const enc = new TextEncoder();
  const cdZip = buildZip([
    {
      name: "manifest.json",
      data: enc.encode(
        JSON.stringify({
          format: CD_SET_PACKAGE_FORMAT,
          version: 1,
          projectName: "Civic Library",
          projectNumber: "26-305",
          generatedAt: "2026-12-26T18:00:00Z",
          counts: { levels: 2, elements: 40, views: 4, sheets: 2, specItems: 0, takeoffGrandTotal: 1000 },
        }),
      ),
    },
    { name: "sheets-index.csv", data: enc.encode("Number,Name,Viewports\nA1.01,Level 1,2\n") },
    { name: "schedules/doors.csv", data: enc.encode("Mark,Type\nD101,Single\nD102,Double\n") },
    { name: "sheets-set.pdf", data: enc.encode("%PDF-1.4\n%sheets\n") },
    { name: "project-manual.pdf", data: enc.encode("%PDF-1.4\n%manual\n") },
  ]);
  const parsedCd = await parseSubmittalPackageZip(cdZip);

  const bimSnap = quantitySnapshotFromAmqty({
    schemaVersion: 1,
    project: { name: "Civic Library", number: "26-305" },
    links: [
      { id: "q1", name: "Duplex Receptacle", measure: "count", value: 5, unit: "ea", basisText: "", elementCount: 5, phase: null },
    ],
  });
  const liveSnap = captureQuantitySnapshot({
    label: "Live 2D",
    reason: "manual",
    markups: [],
    calibration: null,
  });
  const deltas = computeQuantityDelta(bimSnap, liveSnap);

  return {
    cdKind: parsedCd.packageKind,
    doorsCount: parsedCd.scheduleCounts.doors,
    pdfCount: parsedCd.bundledPdfs.length,
    varianceDelta: deltas[0]?.delta,
    varianceStatus: deltas[0]?.status,
  };
});
d.check(
  cdAndVariance.cdKind === "cd-set" && cdAndVariance.doorsCount === 2 && cdAndVariance.pdfCount === 2,
  `Browser CD Set ZIP intake valid (${JSON.stringify(cdAndVariance)})`,
);
d.check(
  cdAndVariance.varianceDelta === -5 && cdAndVariance.varianceStatus === "removed",
  `Browser BIM .amqty vs 2D variance valid (${JSON.stringify(cdAndVariance)})`,
);

// Verify Markups List BOM drawer exposes Load .amqty Baseline & Export .amqty buttons.
const bomToggle = page.locator('[data-testid="markups-bom-toggle"], button:has-text("BOM")').first();
if (await bomToggle.isVisible().catch(() => false)) {
  await bomToggle.click();
  await page.waitForTimeout(150);
  const hasImport = await page.locator('[data-testid="bom-amqty-import"]').isVisible();
  const hasExport = await page.locator('[data-testid="bom-amqty-export"]').isVisible();
  d.check(hasImport && hasExport, `Markups List BOM drawer exposes Load .amqty Baseline & Export .amqty (${hasImport}/${hasExport})`);
}

await d.report("Post-0.9.39 E2E — Record, .amqty, CD Set & Dark/Light Theme Interop");
