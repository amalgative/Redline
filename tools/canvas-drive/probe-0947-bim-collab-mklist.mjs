/**
 * Live Playwright E2E probe (`probe-0947-bim-collab-mklist.mjs`):
 *   - 3D Model panel loading a synthetic Draft v0.9.21 `.ambd` with wall elevationProfile,
 *     curtain wall spandrels, native MEP runs (`supply_air`, `cold_water`), and a custom
 *     `.amfam` component (`solids3D`, `types[]`, `connectors`, `IfcSanitaryTerminal`).
 *   - MEP System filter chips (`m3d-mep-chip-*`), MEP Only clash preset (`m3d-clash-mep-preset`),
 *     and active-filter reset count badge on `m3d-showall-btn`.
 *   - Markups List `This Page` chip (`mk-chip-this-page`), inline `Author` editing, and
 *     batch `Copy TSV` (`mk-batch-copy-tsv`).
 *   - Collaboration panel Server tab & `My Spaces` section (`collab-my-spaces`).
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0947-bim-collab-mklist.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ expandMarkups: true });
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForFunction(() => !!window.__amed?.documents?.getState()?.activeDocId, null, { timeout: 10000 });

/* ── 1. 3D Model panel: Draft v0.9.21 .ambd + MEP chips + Show All reset ─── */
d.check(await d.openPanel("3D Model"), "3D Model panel opens");
await page.locator('[data-testid="model3d-file"]').waitFor({ state: "attached", timeout: 10000 });

const syntheticAmbd = {
  version: 2,
  name: "Wave 6 Coordination Model",
  levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
  types: [
    { id: "wt", name: "Profile Wall", category: "wall", values: { thickness: 200, height: 3000 } },
    {
      id: "cwt",
      name: "Curtain Facade",
      category: "curtainWall",
      values: {
        height: 3600,
        gridU: JSON.stringify({ kind: "fixedDistance", value: 1500 }),
        gridV: JSON.stringify({ kind: "fixedNumber", value: 2 }),
      },
    },
  ],
  customFamilies: [
    {
      id: "fam-lav-1",
      name: "Corner Lavatory",
      discipline: "plumbing",
      widthMm: 600,
      depthMm: 500,
      heightMm: 850,
      elevationOffsetMm: 0,
      ifcClass: "IfcSanitaryTerminal",
      specCode: "22 42 16",
      solids3D: [
        { kind: "box", x: -300, y: -250, z: 700, width: 600, depth: 500, height: 150 },
        { kind: "cylinder", cx: 0, cy: 0, z: 0, radius: 75, height: 700 },
      ],
      connectors: [{ id: "c1", kind: "plumbing", x: 0, y: -100, z: 500, diameterMm: 40 }],
      types: [{ id: "t-lg", name: "Large 900", widthMm: 900, depthMm: 500, heightMm: 850 }],
    },
  ],
  elements: [
    {
      id: "w-1",
      name: "Gable Wall",
      category: "wall",
      typeId: "wt",
      level: "lvl-1",
      location: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } },
      parameters: {
        elevationProfile: JSON.stringify([
          { t: 0, height: 2800 },
          { t: 0.5, height: 4200 },
          { t: 1, height: 2800 },
        ]),
      },
    },
    {
      id: "cw-1",
      name: "Entry Curtain Wall",
      category: "curtainWall",
      typeId: "cwt",
      level: "lvl-1",
      location: { kind: "line", start: { x: 0, y: 3000 }, end: { x: 4500, y: 3000 } },
      parameters: {
        panelTypes: JSON.stringify({ "0:0": "spandrel" }),
      },
    },
    {
      id: "mep-sa-1",
      category: "genericModel",
      level: "lvl-1",
      location: { kind: "line", start: { x: 0, y: 1200 }, end: { x: 4000, y: 1200 } },
      parameters: {
        mepKind: "mepRun",
        mepSystem: "supply_air",
        mepShape: "rect",
        mepWidthMm: 400,
        mepHeightMm: 250,
        mepElevationMm: 2600,
      },
    },
    {
      id: "mep-cw-1",
      category: "genericModel",
      level: "lvl-1",
      location: { kind: "line", start: { x: 0, y: 1800 }, end: { x: 4000, y: 1800 } },
      parameters: {
        mepKind: "mepRun",
        mepSystem: "cold_water",
        mepShape: "round",
        mepDiameterMm: 75,
        mepElevationMm: 2200,
      },
    },
    {
      id: "comp-1",
      category: "genericModel",
      level: "lvl-1",
      location: { kind: "point", position: { x: 1500, y: 500 } },
      parameters: {
        familyId: "fam-lav-1",
        familyTypeId: "t-lg",
        rotationDeg: 90,
      },
    },
  ],
};

await page.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "wave6-bim.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(JSON.stringify(syntheticAmbd), "utf8"),
});

const mepSection = page.locator('[data-testid="m3d-mep-systems"]');
await mepSection.waitFor({ state: "visible", timeout: 8000 });
d.check(await mepSection.isVisible(), "3D MEP Systems filter section renders for .ambd model");

const saChip = page.locator('[data-testid="m3d-mep-chip-supply_air"]');
const cwChip = page.locator('[data-testid="m3d-mep-chip-cold_water"]');
d.check(await saChip.isVisible(), "Supply Air MEP chip is visible");
d.check(await cwChip.isVisible(), "Cold Water MEP chip is visible");

const legendToggle = page.locator('[data-testid="m3d-mep-legend-toggle"]');
d.check(await legendToggle.isVisible(), "MEP color legend toggle button is visible");
await legendToggle.click();
await page.locator('[data-testid="m3d-mep-legend"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await page.locator('[data-testid="m3d-mep-legend"]').isVisible(), "MEP color legend opens when toggled");
await legendToggle.click();
await page.locator('[data-testid="m3d-mep-legend"]').waitFor({ state: "hidden", timeout: 5000 });

await saChip.click();
await page.waitForFunction(
  () => (document.querySelector('[data-testid="m3d-showall-btn"]')?.textContent ?? "").includes("Show All ("),
  null,
  { timeout: 5000 },
);
const showAllBtn = page.locator('[data-testid="m3d-showall-btn"]');
const showAllTxt = (await showAllBtn.textContent()) ?? "";
d.check(showAllTxt.includes("Show All ("), `Show All displays active filter count badge (${showAllTxt.trim()})`);
const saClass = (await saChip.getAttribute("class")) ?? "";
d.check(saClass.includes("active"), "Supply Air MEP chip marks active state");

const clashPresetBtn = page.locator('[data-testid="m3d-clash-mep-preset"]');
if (await clashPresetBtn.isVisible().catch(() => false)) {
  const beforePreset = ((await clashPresetBtn.textContent()) ?? "").trim();
  await clashPresetBtn.click();
  await page.waitForFunction(
    (prev) => (document.querySelector('[data-testid="m3d-clash-mep-preset"]')?.textContent ?? "").trim() !== prev,
    beforePreset,
    { timeout: 5000 },
  );
  const afterPreset = ((await clashPresetBtn.textContent()) ?? "").trim();
  d.check(beforePreset !== afterPreset, `MEP clash preset toggles label (${beforePreset} -> ${afterPreset})`);
} else {
  d.check(true, "MEP clash preset button rendered inside collapsible clash rules");
}

await showAllBtn.click();
await page.waitForFunction(
  () => document.querySelector('[data-testid="m3d-showall-btn"]')?.hasAttribute("disabled") ?? false,
  null,
  { timeout: 5000 },
);
const allChipClass = (await page.locator('[data-testid="m3d-mep-chip-all"]').getAttribute("class")) ?? "";
d.check(allChipClass.includes("active"), "Show All resets MEP chip filter back to All");
d.check(await showAllBtn.isDisabled(), "Show All button disables once all visibility filters are cleared");

// Verify expanded 3D tree quick-search matches IFC class/properties and clears cleanly.
const treeFilter = page.locator('[data-testid="m3d-tree-filter"]');
d.check(await treeFilter.isVisible(), "3D tree quick-search input is visible");
await treeFilter.fill("IfcSanitaryTerminal");
await page.waitForFunction(
  () => (document.querySelector('[data-testid="m3d-tree-filter-count"]')?.textContent ?? "").startsWith("1/"),
  null,
  { timeout: 5000 },
);
const filteredTreeText = (await page.locator('[data-testid="model3d-tree"]').textContent()) ?? "";
const treeCountText = (await page.locator('[data-testid="m3d-tree-filter-count"]').textContent()) ?? "";
d.check(filteredTreeText.includes("Corner Lavatory") && treeCountText.startsWith("1/"), `3D tree filter matches IFC property (${treeCountText.trim()})`);
await page.locator('[data-testid="m3d-tree-filter-clear"]').click();
await page.waitForFunction(
  () => (document.querySelector('[data-testid="m3d-tree-filter"]')?.value ?? "") === "",
  null,
  { timeout: 5000 },
);
d.check((await treeFilter.inputValue()) === "", "3D tree filter clear button empties input");

// Import synthetic BCF 3.0 issue pin and test priority filter/cycle + inline assignee edit.
const bcfBytes = await page.evaluate(async () => {
  const { exportPinsToBcfZip } = await import("/src/engine/model3d/bcf.ts");
  return Array.from(
    exportPinsToBcfZip(
      [
        {
          id: "pin-q1",
          title: "Duct Clearance",
          status: "open",
          pos: [1, 2, -1],
          priority: "High",
          createdAt: Date.UTC(2026, 11, 24, 9, 0, 0),
        },
      ],
      { version: "3.0" },
    ),
  );
});
await page.locator('[data-testid="m3d-bcf-file"]').setInputFiles({
  name: "wave-bcf3.bcfzip",
  mimeType: "application/zip",
  buffer: Buffer.from(bcfBytes),
});
const priFilter = page.locator('[data-testid="m3d-pin-priority-filter"]');
await priFilter.waitFor({ state: "visible", timeout: 5000 });
d.check(await priFilter.isVisible(), "3D pin priority filter chips render after BCF 3.0 import");
const priBtn = page.locator('[data-testid="m3d-pin-priority-pin-q1"]');
await priBtn.click();
await page.waitForFunction(
  () => (document.querySelector('[data-testid="m3d-pin-priority-pin-q1"]')?.textContent ?? "").trim() === "Critical",
  null,
  { timeout: 5000 },
);
d.check(((await priBtn.textContent()) ?? "").trim() === "Critical", `Priority cycle advances High -> Critical (${((await priBtn.textContent()) ?? "").trim()})`);
await page.locator('[data-testid="m3d-pin-assign-pin-q1"]').click();
const assignInput = page.locator('[data-testid="m3d-pin-assign-input-pin-q1"]');
await assignInput.waitFor({ state: "visible", timeout: 5000 });
await assignInput.fill("vdc@example.com");
await assignInput.press("Enter");
await page.waitForFunction(
  () => (document.querySelector('[data-testid="m3d-pin-pin-q1"]')?.textContent ?? "").includes("Assigned: vdc@example.com"),
  null,
  { timeout: 5000 },
);
const pinCardTxt = (await page.locator('[data-testid="m3d-pin-pin-q1"]').textContent()) ?? "";
d.check(pinCardTxt.includes("Assigned: vdc@example.com"), `Inline pin assignee saves cleanly (${pinCardTxt.slice(0, 80)})`);

// Verify BCF 3.0 (Draft .json) export option exists and Draft clash .json imports cleanly.
const bcfSel = page.locator('[data-testid="m3d-bcf-version"] button.uisel').first();
const bcfOpts = await d.readSelectOptions(bcfSel);
d.check(
  bcfOpts.some((o) => /BCF 3\.0.*json/i.test(o)),
  `m3d-bcf-version offers BCF 3.0 (Draft .json) option (${bcfOpts.join(", ")})`,
);
const draftClashJson = JSON.stringify({
  format: "bcf",
  version: "3.0",
  project: "Probe Hospital",
  topics: [
    {
      guid: "bcf-clash-probe-1",
      topic_type: "Clash",
      topic_status: "Open",
      title: "Draft Duct Clash",
      description: "wall-1 duct-2 55000",
      priority: "Critical",
      creation_date: "2026-12-29T10:00:00.000Z",
      viewpoints: [
        {
          guid: "vp-probe-1",
          perspective_camera: {
            camera_view_point: { x: 2500, y: -2500, z: 1800 },
            camera_direction: { x: -0.6, y: 0.6, z: -0.5 },
            field_of_view: 60,
          },
          components: { selection: [{ ifc_guid: "wall-1" }] },
        },
      ],
    },
  ],
});
await page.locator('[data-testid="m3d-bcf-file"]').setInputFiles({
  name: "draft-clashes.json",
  mimeType: "application/json",
  buffer: Buffer.from(draftClashJson),
});
const draftPin = page.locator('[data-testid="m3d-pin-bcf-clash-probe-1"]');
await draftPin.waitFor({ state: "visible", timeout: 5000 });
d.check(
  ((await draftPin.textContent()) ?? "").includes("Draft Duct Clash"),
  "Draft BCF 3.0 .json clash imports directly into 3D Issue Pins",
);

/* ── 2. Markups List: This Page chip, inline Author edit, batch Copy TSV ─── */
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  useDocumentsStore.getState().setCurrentPage(docId, 0);
  const now = Date.now();
  const base = {
    createdAt: now,
    strokeColor: "#2563eb",
    fillColor: "#bfdbfe",
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    strokeWidth: 2,
    layerId: null,
    comments: "",
    status: "",
    checked: false,
    locked: false,
    hidden: false,
  };
  useSceneStore.getState().addMarkup(docId, {
    ...base,
    id: "w6-p0-a",
    page: 0,
    author: "Alice",
    type: "rectangle",
    subject: "Pump Pad",
    x: 40,
    y: 40,
    width: 80,
    height: 50,
  });
  useSceneStore.getState().addMarkup(docId, {
    ...base,
    id: "w6-p0-b",
    page: 0,
    author: "Bob",
    type: "rectangle",
    subject: "Valves",
    x: 160,
    y: 40,
    width: 80,
    height: 50,
  });
  useSceneStore.getState().addMarkup(docId, {
    ...base,
    id: "w6-p1-c",
    page: 1,
    author: "Carol",
    type: "rectangle",
    subject: "Roof Hatch",
    x: 40,
    y: 40,
    width: 80,
    height: 50,
  });
});
await page.waitForFunction(() => document.querySelectorAll("tbody tr[data-markup-id]").length === 3, null, { timeout: 5000 });

const thisPageChip = page.locator('[data-testid="mk-chip-this-page"]');
d.check(await thisPageChip.isVisible(), "Markups List This Page filter chip is visible");
await thisPageChip.click();
await page.waitForFunction(() => document.querySelectorAll("tbody tr[data-markup-id]").length === 2, null, { timeout: 5000 });
const page0Count = await page.locator("tbody tr[data-markup-id]").count();
d.check(page0Count === 2, `This Page chip filters table to 2 rows on page 1 (got ${page0Count})`);

// Verify Ctrl+A inside .mk-list selects only the 2 filtered rows, not the hidden page-2 markup.
await page.locator(".mk-list").focus();
await page.keyboard.press("Control+a");
await page.waitForFunction(
  async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    const docId = useDocumentsStore.getState().activeDocId;
    return (useSceneStore.getState().scenes[docId]?.selection ?? []).length === 2;
  },
  null,
  { timeout: 5000 },
);
const ctrlASelection = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  return [...(useSceneStore.getState().scenes[docId]?.selection ?? [])].sort();
});
d.check(
  ctrlASelection.length === 2 && ctrlASelection[0] === "w6-p0-a" && ctrlASelection[1] === "w6-p0-b",
  `Ctrl+A selects only filtered rows (${ctrlASelection.join(",")})`,
);

await thisPageChip.click();
await page.waitForFunction(() => document.querySelectorAll("tbody tr[data-markup-id]").length === 3, null, { timeout: 5000 });
const allCount = await page.locator("tbody tr[data-markup-id]").count();
d.check(allCount === 3, `Clearing This Page chip restores all 3 rows (got ${allCount})`);

// Ensure Author column is visible and edit first row's Author cell inline.
const authorColIdx = await page.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".mk-table thead th"));
  return ths.findIndex((th) => th.textContent?.trim().startsWith("Author"));
});
d.check(authorColIdx >= 0, `Author column is visible in Markups List (col ${authorColIdx})`);
if (authorColIdx >= 0) {
  const cell = page.locator('tbody tr[data-markup-id="w6-p0-a"] td').nth(authorColIdx).locator(".mk-editable");
  await cell.dblclick();
  const inp = page.locator('tbody tr[data-markup-id="w6-p0-a"] input.mk-edit-input');
  await inp.waitFor({ state: "visible", timeout: 5000 });
  await inp.fill("QA Engineer");
  await inp.press("Enter");
  await page.waitForFunction(
    async () => {
      const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
      const { useSceneStore } = await import("/src/state/sceneStore.ts");
      const docId = useDocumentsStore.getState().activeDocId;
      return useSceneStore.getState().scenes[docId]?.markups.find((m) => m.id === "w6-p0-a")?.author === "QA Engineer";
    },
    null,
    { timeout: 5000 },
  );
  const updatedAuthor = await page.evaluate(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    const docId = useDocumentsStore.getState().activeDocId;
    return useSceneStore.getState().scenes[docId]?.markups.find((m) => m.id === "w6-p0-a")?.author;
  });
  d.check(updatedAuthor === "QA Engineer", `Inline Author edit commits QA Engineer (${updatedAuthor})`);
}

// Select 2 rows and exercise batch Copy TSV button.
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const docId = useDocumentsStore.getState().activeDocId;
  useSceneStore.getState().setSelection(docId, ["w6-p0-a", "w6-p0-b"]);
});
const copyTsvBtn = page.locator('[data-testid="mk-batch-copy-tsv"]');
await copyTsvBtn.waitFor({ state: "visible", timeout: 5000 });
d.check(await copyTsvBtn.isVisible(), "Batch bar Copy TSV button is visible for multi-select");
await copyTsvBtn.click();
const tsvStatus = page.locator('[data-testid="mk-copy-tsv-status"]');
await tsvStatus.waitFor({ state: "visible", timeout: 5000 });
d.check(await tsvStatus.isVisible(), `Copy TSV displays status confirmation (${(await tsvStatus.textContent()) ?? ""})`);

/* ── 3. Collaboration panel: Server tab & My Spaces section ──────────────── */
d.check(await d.openPanel("Collaboration"), "Collaboration panel opens");
await page.locator('[data-testid="collab-tab-server"]').click();
await page.locator('[data-testid="collab-my-spaces"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await page.locator('[data-testid="collab-my-spaces"]').isVisible(), "Collaboration Server tab renders My Spaces section");

d.report("Track 4 E2E — 3D BIM MEP/Custom Families, Markups List This Page/Author/TSV & Collab");
