/**
 * Live Playwright probe for Phase X (`probe-0943-phase-x.mjs`).
 * Checks:
 *   X1 — BIM/3D grouped IFC inspector, section-plane presets/flip/coord readout,
 *        and live 2D→3D selection card in PropertiesPanel.
 *   X2 — Smart Drawing Hyperlinking v2: hyphenless/elevation/stacked callout matching,
 *        Callout Audit with case-mismatch & out-of-range detection, and Repair/Remove
 *        actions updating useLinksStore.
 *   X3 — Folder panel Cloud / CDE upload & version sync section + unified StatusBar
 *        offline/conflict/refused badge opening OfflineQueueModal.
 *
 * Captures Dark & Light screenshots into CAPTURE_DIR (optional).
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0943-phase-x.mjs
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { open } from "./drive.mjs";

const CAPTURE_DIR = process.env.CAPTURE_DIR || "";
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true });

async function shot(page, name) {
  if (!CAPTURE_DIR) return;
  await page.screenshot({ path: join(CAPTURE_DIR, name), fullPage: false });
}

const d = await open({ expandMarkups: false });
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

/* ── X1: BIM/3D inspector, section presets & Properties BIM link card ────── */
const x1Pure = await page.evaluate(async () => {
  const { groupBimProperties, summarizeBimCalloutText } = await import("/src/engine/model3d/inspector.ts");
  const { applySectionPreset, formatSectionCutCoord } = await import("/src/engine/model3d/section.ts");
  const groups = groupBimProperties(
    {
      id: "2O2Fr$t4X7Zf8NOew3FLOH",
      ifcType: "IfcWall",
      properties: {
        GlobalId: "2O2Fr$t4X7Zf8NOew3FLOH",
        Name: "Exterior Wall W1",
        "Pset_WallCommon.FireRating": "2HR",
        "Qto_WallBaseQuantities.NetSideArea": "48.5",
        CustomTag: "W-101",
      },
    },
    "",
  );
  const callout = summarizeBimCalloutText({
    label: "Exterior Wall W1",
    ifcType: "IfcWall",
    properties: { Material: "Concrete", Tag: "W-101" },
  });
  const preset = applySectionPreset("plan");
  const coord = formatSectionCutCoord(50, 0, 20, "m");
  return {
    identityCount: groups.find((g) => g.id === "identity")?.entries.length ?? 0,
    psetCount: groups.find((g) => g.id === "pset")?.entries.length ?? 0,
    qtoCount: groups.find((g) => g.id === "quantity")?.entries.length ?? 0,
    otherCount: groups.find((g) => g.id === "other")?.entries.length ?? 0,
    callout,
    preset,
    coord,
  };
});
d.check(
  x1Pure.identityCount >= 2 && x1Pure.psetCount === 1 && x1Pure.qtoCount === 1 && x1Pure.otherCount === 1,
  `X1 groupBimProperties splits identity/pset/quantity/other (${JSON.stringify(x1Pure)})`,
);
d.check(
  x1Pure.preset.section.yEnabled && x1Pure.preset.section.yPct === 50 && x1Pure.coord === "10.00 m",
  `X1 applySectionPreset & formatSectionCutCoord (${JSON.stringify({ preset: x1Pure.preset, coord: x1Pure.coord })})`,
);

// Seed a selected BIM node + BIM-linked markup and inspect PropertiesPanel
const x1Seeded = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useModel3DStore } = await import("/src/state/model3dStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { DEFAULT_STYLE } = await import("/src/engine/scene/markup.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return false;
  useModel3DStore.getState().setSelectedNode(docId, {
    id: "ifc-wall-1",
    label: "Exterior Wall W1",
    ifcType: "IfcWall",
    properties: { FireRating: "2HR" },
  });
  const m = {
    ...DEFAULT_STYLE,
    id: "mk-bim-probe",
    type: "rectangle",
    page: 0,
    layerId: null,
    x: 80,
    y: 80,
    width: 90,
    height: 50,
    author: "Probe",
    subject: "BIM Wall",
    createdAt: Date.now(),
    bimElementId: "ifc-wall-1",
  };
  useSceneStore.getState().addMarkup(docId, m);
  useSceneStore.getState().setSelection(docId, [m.id]);
  return true;
});
d.check(x1Seeded, "X1 seeded selected BIM node and BIM-linked markup");
await d.openPanel("Properties");
await page.waitForTimeout(300);
const propsBim = page.locator('[data-testid="props-bim-section"]');
await propsBim.scrollIntoViewIfNeeded().catch(() => {});
await page.waitForTimeout(150);
const propsBimVisible = await propsBim.isVisible().catch(() => false);
d.check(propsBimVisible, "X1 PropertiesPanel renders [data-testid=\"props-bim-section\"]");
await shot(page, "01-dark-x1-properties-bim.png");

// Open 3D Model panel to check section presets / empty state rendering cleanly
const opened3d = await d.openPanel("3D Model");
d.check(opened3d, "X1 3D Model panel opens from Activity Bar");
await page.waitForTimeout(300);
await shot(page, "02-dark-x1-model3d-panel.png");

/* ── X2: Smart Drawing Hyperlinking v2 + Callout Audit & Repair ─────────── */
const x2Pure = await page.evaluate(async () => {
  const { normalizeSheetKey } = await import("/src/engine/links/sheetLinks.ts");
  const {
    buildAutoLinkRegex,
    collectAutoLinkTargets,
    hyperlinksFromAutoHits,
    pairStackedCalloutHits,
  } = await import("/src/engine/links/autoLink.ts");
  const { auditBrokenCallouts, repairBrokenLinks } = await import("/src/engine/links/calloutAudit.ts");

  const targets = collectAutoLinkTargets({
    pageCount: 3,
    pageLabels: ["G-001 Cover", "A-401 Wall Details", "A-201 Elevations"],
  });
  const rx = buildAutoLinkRegex(targets, { sheets: true, pageRefs: false, places: false, urls: false, detailCallouts: true });
  const matches = rx ? [..."See 3/A401 and ELEV 2/A201 SIM.".matchAll(rx)].map((m) => m[0]) : [];
  const stacked = pairStackedCalloutHits(
    [
      { str: "3", x: 108, y: 500, width: 8, height: 10 },
      { str: "A-401", x: 96, y: 486, width: 32, height: 10 },
    ],
    "probe",
    0,
    targets,
    { sheets: true, detailCallouts: true },
  );
  const autoRes = hyperlinksFromAutoHits(
    stacked,
    targets,
    3,
    [],
    () => "st-1",
    { sheets: true, pageRefs: false, places: false, urls: false, detailCallouts: true },
  );
  const report = auditBrokenCallouts({
    pageRuns: [],
    pageLabels: ["A-101 Floor Plan", "A-401 Details"],
    pageCount: 2,
    places: [{ id: "p1", name: "Pump Detail", page: 1, x: 10, y: 10 }],
    existingLinks: [
      { id: "bad-p", page: 0, x: 0, y: 0, width: 10, height: 10, title: "See A-401", action: { kind: "jumpPage", page: 9, zoom: "inherit" } },
      { id: "bad-c", page: 0, x: 20, y: 0, width: 10, height: 10, title: "Pump", action: { kind: "jumpPlace", place: "pump detail" } },
    ],
  });
  const rep = repairBrokenLinks(
    [
      { id: "bad-p", page: 0, x: 0, y: 0, width: 10, height: 10, title: "See A-401", action: { kind: "jumpPage", page: 9, zoom: "inherit" } },
      { id: "bad-c", page: 0, x: 20, y: 0, width: 10, height: 10, title: "Pump", action: { kind: "jumpPlace", place: "pump detail" } },
    ],
    report.findings,
    "repair",
  );
  return {
    normMatch: normalizeSheetKey("A-401") === normalizeSheetKey("A401"),
    matches,
    stackedMatch: stacked[0]?.match ?? null,
    stackedActionPage: autoRes.links[0]?.action?.page ?? -1,
    brokenCount: report.brokenLinkCount,
    repaired: rep.repaired,
  };
});
d.check(
  x2Pure.normMatch &&
    x2Pure.matches.includes("3/A401") &&
    x2Pure.matches.some((m) => m.startsWith("ELEV 2/A201 SIM")) &&
    x2Pure.stackedMatch === "3/A-401" &&
    x2Pure.stackedActionPage === 1 &&
    x2Pure.brokenCount === 2 &&
    x2Pure.repaired === 2,
  `X2 callout matching, stacked bubbles, audit & repair (${JSON.stringify(x2Pure)})`,
);

// Seed a broken link in active doc, run Callout Audit in LinksPanel, click Repair All
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useLinksStore } = await import("/src/state/linksStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  useLinksStore.getState().setDoc(docId, {
    places: [{ id: "pl-probe", name: "Main Lobby", page: 0, x: 100, y: 100 }],
    hyperlinks: [
      { id: "hl-case", page: 0, x: 10, y: 10, width: 60, height: 16, title: "Lobby Case", action: { kind: "jumpPlace", place: "main lobby" } },
      { id: "hl-dead", page: 0, x: 80, y: 10, width: 60, height: 16, title: "Empty File", action: { kind: "openFile", path: "" } },
    ],
  });
});
const openedLinks = await d.openPanel("Links");
d.check(openedLinks, "X2 Links panel opens from Activity Bar");
await page.locator('[data-testid="links-callout-audit-run"]').click();
await page.waitForTimeout(450);
const auditBox = page.locator('[data-testid="links-callout-audit-results"]');
d.check(await auditBox.isVisible(), "X2 Callout Audit results render");
const repairAllBtn = page.locator('[data-testid="links-repair-all"]');
d.check(await repairAllBtn.isVisible(), "X2 Repair All button renders for repairable finding");
await shot(page, "03-dark-x2-links-audit.png");
await repairAllBtn.click();
await page.waitForTimeout(200);
const afterRepair = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useLinksStore } = await import("/src/state/linksStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  const h = useLinksStore.getState().ofDoc(docId).hyperlinks.find((x) => x.id === "hl-case");
  return h?.action;
});
d.check(
  afterRepair?.kind === "jumpPlace" && afterRepair.place === "Main Lobby",
  `X2 Repair All fixed case mismatch in store (${JSON.stringify(afterRepair)})`,
);
await page.locator('[data-testid="links-remove-broken"]').click();
await page.waitForTimeout(150);
const afterRemove = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useLinksStore } = await import("/src/state/linksStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  return useLinksStore.getState().ofDoc(docId).hyperlinks.map((x) => x.id);
});
d.check(
  afterRemove.length === 1 && afterRemove[0] === "hl-case",
  `X2 Remove Broken removed only unrepairable link (${JSON.stringify(afterRemove)})`,
);

/* ── X3: Folder Cloud / CDE sync + unified StatusBar conflict badge ──────── */
const openedFolder = await d.openPanel("Folder");
d.check(openedFolder, "X3 Folder panel opens from Activity Bar");
await page.getByRole("button", { name: "Cloud / CDE" }).click();
await page.waitForTimeout(250);
d.check(await page.locator('[data-testid="folder-cloud-sync"]').isVisible(), "X3 Folder Cloud sync section renders");
d.check(await page.locator('[data-testid="folder-cloud-upload-btn"]').isVisible(), "X3 Upload Active PDF button renders");

// Seed a Plan Room conflict (2 lost edits) and verify StatusBar badge
await page.evaluate(async () => {
  const { usePlanroomStore } = await import("/src/ui/planroomSession.ts");
  usePlanroomStore.setState({
    rooms: {
      "probe-file": {
        localDocId: "probe-doc",
        version: 1,
        state: { phase: "joined", clock: 5 },
        readOnly: false,
        peers: [],
        queuedCount: 0,
        merge: {
          downMs: 1000,
          merged: 1,
          lost: [
            {
              key: "mk-1",
              mine: { kind: "delete", id: "mk-1", stamp: { clock: 2, author: "Me" }, ts: Date.now() },
              by: "Alex",
              why: "later-change",
            },
            {
              key: "mk-2",
              mine: { kind: "delete", id: "mk-2", stamp: { clock: 3, author: "Me" }, ts: Date.now() },
              by: "Sam",
              why: "later-change",
            },
          ],
        },
      },
    },
  });
});
await page.waitForTimeout(250);
const badge = page.locator('[data-testid="status-offline-sync"]');
const badgeInfo = await badge.evaluate((el) => ({
  conflicts: el.getAttribute("data-conflicts"),
  hasWarn: el.classList.contains("sb-offline-warn"),
  text: el.textContent?.trim() ?? "",
}));
d.check(
  badgeInfo.conflicts === "2" && badgeInfo.hasWarn && badgeInfo.text.includes("2 conflicts"),
  `X3 StatusBar surfaces unified conflict badge (${JSON.stringify(badgeInfo)})`,
);
await shot(page, "04-dark-x3-folder-cloud-conflict.png");

// Click badge -> Offline Queue modal opens (lazy-loaded)
await badge.click();
const oqModal = page.locator('[data-testid="offline-queue-modal"]');
const modalOpen = await oqModal.waitFor({ state: "visible", timeout: 8000 }).then(() => true).catch(() => false);
d.check(modalOpen, "X3 clicking unified StatusBar conflict badge opens Offline Queue modal");
await page.keyboard.press("Escape");
await oqModal.waitFor({ state: "hidden", timeout: 5000 }).catch(async () => {
  await page.locator(".modal-backdrop").click({ position: { x: 10, y: 10 } }).catch(() => {});
});
await page.waitForTimeout(200);

// Light theme visual check on Folder Cloud + conflict badge & Links Audit
await page.locator(".menubar-theme button").filter({ hasText: /Dark/i }).click();
await page.waitForTimeout(150);
await page.locator(".uisel-option").filter({ hasText: /^Light$/i }).click();
await page.waitForTimeout(250);
await shot(page, "05-light-x3-folder-cloud-conflict.png");
await d.openPanel("Properties");
await page.locator('[data-testid="props-bim-section"]').scrollIntoViewIfNeeded().catch(() => {});
await page.waitForTimeout(200);
await shot(page, "06-light-x1-properties-bim.png");

// Clean up seeded conflict state & BIM probe markup
await page.evaluate(async () => {
  const { usePlanroomStore } = await import("/src/ui/planroomSession.ts");
  usePlanroomStore.setState({ rooms: {} });
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  if (docId) {
    useSceneStore.getState().removeMarkups(docId, ["mk-bim-probe"]);
    useSceneStore.getState().setSelection(docId, []);
  }
});

const lightOverflow = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);
d.check(lightOverflow <= 0, `Light theme zero horizontal overflow (${lightOverflow}px)`);

await d.report("Phase X — BIM/3D Deep Sync, Smart Drawing Hyperlinking v2 & Cloud Folder/StatusBar");
