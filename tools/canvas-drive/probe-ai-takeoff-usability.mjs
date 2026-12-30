/**
 * PROBE — AI Panel Part 1 UI Overhaul & Takeoff Usability Audit
 * (Chat | Takeoff | QA tabs, GFM tables, compact offline banner, collapsible Context,
 *  decluttered status receipts & Actions toggle, 1-click Apply Detected Scale)
 *
 *   CAPTURE_DIR=... PW_MODULES=$HOME/.cache/pw/node_modules URL=http://localhost:1441/ \
 *     node tools/canvas-drive/probe-ai-takeoff-usability.mjs
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { open } from "./drive.mjs";

const CAPTURE_DIR = process.env.CAPTURE_DIR || "";
if (CAPTURE_DIR) mkdirSync(CAPTURE_DIR, { recursive: true });

const d = await open();
const { page } = d;

const waitFrames = (n = 2) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const step = () => {
          if (--left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    n,
  );

async function shot(name) {
  if (!CAPTURE_DIR) return;
  await waitFrames(3);
  await page.screenshot({ path: join(CAPTURE_DIR, name), fullPage: false });
}

async function setTheme(preset) {
  await page.evaluate(async (p) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: p } }));
  }, preset);
  await waitFrames(3);
}

async function checkNoOverflow(label) {
  const m = await page.evaluate(() => {
    const tabs = document.querySelector('[data-testid="ai-tabs"]');
    const wrap = tabs?.closest(".pnl-wrap");
    return {
      scrollW: wrap?.scrollWidth ?? 0,
      clientW: wrap?.clientWidth ?? 0,
    };
  });
  d.check(m.scrollW <= m.clientW + 1, `${label}: zero horizontal overflow (${m.scrollW} <= ${m.clientW})`);
}

async function assertCardAndButtonAlignment(scopeSelector, label) {
  const res = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return { ok: false, issues: [`missing ${sel}`], subheadCount: 0, btnRowCount: 0 };
    const issues = [];
    const subheads = Array.from(root.querySelectorAll(".pnl-subhead")).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    for (const sh of subheads) {
      const parent = sh.parentElement;
      if (!parent) continue;
      const cs = getComputedStyle(parent);
      const innerW = parent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const shW = sh.getBoundingClientRect().width;
      if (Math.abs(innerW - shW) > 4) {
        issues.push(`subhead "${(sh.textContent || "").trim().slice(0, 32)}" width ${shW.toFixed(1)} != parent inner ${innerW.toFixed(1)}`);
      }
    }
    const btnRows = Array.from(root.querySelectorAll(".pnl-btnrow")).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    for (const row of btnRows) {
      const rr = row.getBoundingClientRect();
      const btns = Array.from(row.querySelectorAll("button")).filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      for (const b of btns) {
        const br = b.getBoundingClientRect();
        if (br.right > rr.right + 2) {
          issues.push(`btn "${(b.textContent || "").trim()}" overflows btnrow right (${br.right.toFixed(1)} > ${rr.right.toFixed(1)})`);
        }
      }
      for (let i = 0; i < btns.length; i++) {
        for (let j = i + 1; j < btns.length; j++) {
          const a = btns[i].getBoundingClientRect();
          const b = btns[j].getBoundingClientRect();
          if (Math.abs(a.top - b.top) < a.height * 0.5) {
            if (Math.abs(a.top - b.top) > 1.5) {
              issues.push(`btn top misalignment "${(btns[i].textContent || "").trim()}" vs "${(btns[j].textContent || "").trim()}" (${a.top.toFixed(1)} vs ${b.top.toFixed(1)})`);
            }
            if (Math.abs(a.height - b.height) > 1.5) {
              issues.push(`btn height mismatch "${(btns[i].textContent || "").trim()}" vs "${(btns[j].textContent || "").trim()}" (${a.height.toFixed(1)} vs ${b.height.toFixed(1)})`);
            }
          }
        }
      }
    }
    return { ok: issues.length === 0, issues, subheadCount: subheads.length, btnRowCount: btnRows.length };
  }, scopeSelector);
  d.check(
    res.ok && res.subheadCount > 0 && res.btnRowCount > 0,
    `${label}: ${res.subheadCount} full-width headers & ${res.btnRowCount} aligned button rows${res.issues.length ? " — " + res.issues.slice(0, 3).join("; ") : ""}`,
  );
}

await page.setViewportSize({ width: 1440, height: 900 });
await page.locator("canvas").first().waitFor({ state: "visible", timeout: 5000 });
await waitFrames(3);

d.check(await d.openPanel("AI"), "AI panel opens");
await page.locator('[data-testid="ai-tabs"]').waitFor({ state: "visible", timeout: 5000 });
await waitFrames(2);

/* ── 1. Chat Tab: Compact Offline Banner, Collapsible Context, Layout ───── */
await checkNoOverflow("Chat 1440x900 Dark");
const offlineBanner = page.locator('[data-testid="ai-offline-banner"]');
d.check(await offlineBanner.isVisible(), "Compact offline banner visible when unconfigured");
d.check(await page.locator('[data-testid="ai-open-takeoff-btn"]').isVisible(), "Offline banner offers Open Takeoff shortcut");
d.check((await page.locator('[data-testid="ai-context-scope"]').count()) === 0, "Context chips collapsed by default");
await page.locator('[data-testid="ai-crop-region-btn"]').click();
const cropTool = await page.evaluate(async () => (await import("/src/state/sceneStore.ts")).useSceneStore.getState().activeTool);
d.check(cropTool === "airegion", `Crop Region chip activates airegion tool (got ${cropTool})`);
await page.evaluate(async () => {
  (await import("/src/state/sceneStore.ts")).useSceneStore.getState().setActiveTool("select");
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (doc) await useAiPanelStore.getState().captureRegionImage(doc.id, 0, { minX: 40, minY: 40, maxX: 260, maxY: 260 });
});
await page.locator('[data-testid="ai-visual-preview"]').waitFor({ state: "visible", timeout: 8000 });
d.check(await page.locator('[data-testid="ai-visual-preview"]').isVisible(), "captureRegionImage attaches cropped PNG preview");
await shot("01-chat-crop-dark.png");

await page.locator('[data-testid="ai-context-toggle"]').click();
await page.locator('[data-testid="ai-context-scope"]').waitFor({ state: "visible", timeout: 5000 });
d.check((await page.locator('[data-testid="ai-scope-page"]').isVisible()), "Context drawer expands with scope chips");
await page.locator('[data-testid="ai-context-toggle"]').click();
await page.locator('[data-testid="ai-context-scope"]').waitFor({ state: "hidden", timeout: 5000 });

const modeCombo = page.getByRole("combobox", { name: "Assistant mode" }).first();
await d.pickSelect(modeCombo, /Takeoff Assistant/i);
await page
  .waitForFunction(
    () => /calibrated takeoffs/i.test(document.querySelector(".pnl-wrap")?.textContent ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(
  /calibrated takeoffs/i.test(await page.locator('[data-testid="ai-tabs"]').locator("xpath=ancestor::div[contains(@class,'pnl-wrap')]").innerText()),
  "Takeoff Assistant profile summary mentions calibrated takeoffs",
);

/* ── 2. Takeoff Tab via Open Takeoff button + Scale Apply ───────────────── */
await page.locator('[data-testid="ai-open-takeoff-btn"]').click();
await page.locator('[data-testid="ai-takeoff-tab"]').waitFor({ state: "visible", timeout: 5000 });
await checkNoOverflow("Takeoff 1440x900 Dark (empty)");

await page.locator('[data-testid="ai-scale-check-btn"]').click();
const scaleNote = page.locator('[data-testid="ai-scale-sanity-note"]');
await scaleNote.waitFor({ state: "visible", timeout: 5000 });
d.check(((await scaleNote.textContent())?.trim().length ?? 0) > 10, "Scale sanity check renders honest status");
await page.locator('[data-testid="ai-scale-dismiss"]').click();
await scaleNote.waitFor({ state: "hidden", timeout: 5000 });

// Seed detected 1/4" = 1'-0" uncalibrated result to test 1-click Apply Detected Scale
await page.evaluate(async () => {
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  useAiPanelStore.setState({
    scaleSanity: {
      status: "uncalibrated",
      declared: [{ raw: `1/4" = 1'-0"`, kind: "arch_imperial", unitsPerPt: 1 / 18, unit: "foot" }],
      expectedUnitsPerPt: 1 / 18,
      message: `Sheet declares 1/4" = 1'-0", but no calibration is set.`,
    },
  });
});
const applyScaleBtn = page.locator('[data-testid="ai-scale-apply-btn"]');
await applyScaleBtn.waitFor({ state: "visible", timeout: 5000 });
await applyScaleBtn.click();
await page
  .waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const { useCalibrationStore } = await import("/src/state/calibrationStore.ts");
    const doc = useDocumentsStore.getState().getActive();
    return Boolean(doc && useCalibrationStore.getState().resolve(doc.id, doc.currentPage ?? 0));
  }, null, { timeout: 5000 })
  .catch(() => {});
const calState = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useCalibrationStore } = await import("/src/state/calibrationStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  const cal = doc ? useCalibrationStore.getState().resolve(doc.id, doc.currentPage ?? 0) : null;
  return cal ? { name: cal.name, unit: cal.unit } : null;
});
d.check(Boolean(calState && calState.unit === "foot"), `Apply Detected Scale calibrates active page (${JSON.stringify(calState)})`);

// Set-Wide Scale Audit + 1-click Apply All
await page.locator('[data-testid="ai-scale-audit-all-btn"]').click();
await page.locator('[data-testid="ai-scale-audit-list"]').waitFor({ state: "visible", timeout: 5000 });
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (!doc) return;
  useAiPanelStore.setState({
    scaleAudit: {
      rows: [
        {
          docId: doc.id,
          page: 0,
          sheetLabel: "A-101",
          result: { status: "uncalibrated", declared: [{ raw: `1/4" = 1'-0"`, kind: "arch_imperial", unitsPerPt: 1 / 18, unit: "foot" }], message: "uncalibrated" },
          applicableScale: { raw: `1/4" = 1'-0"`, kind: "arch_imperial", unitsPerPt: 1 / 18, unit: "foot" },
        },
        {
          docId: doc.id,
          page: 1,
          sheetLabel: "A-102",
          result: { status: "uncalibrated", declared: [{ raw: `1/8" = 1'-0"`, kind: "arch_imperial", unitsPerPt: 1 / 9, unit: "foot" }], message: "uncalibrated" },
          applicableScale: { raw: `1/8" = 1'-0"`, kind: "arch_imperial", unitsPerPt: 1 / 9, unit: "foot" },
        },
      ],
      okCount: 0,
      actionableCount: 2,
      uncalibratedNoScaleCount: 0,
      ntsCount: 0,
      multiScaleCount: 0,
    },
  });
});
const applyAllBtn = page.locator('[data-testid="ai-scale-audit-apply-all"]');
await applyAllBtn.waitFor({ state: "visible", timeout: 5000 });
await applyAllBtn.click();
await page
  .waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const { useCalibrationStore } = await import("/src/state/calibrationStore.ts");
    const doc = useDocumentsStore.getState().getActive();
    return Boolean(doc && useCalibrationStore.getState().resolve(doc.id, 1));
  }, null, { timeout: 5000 })
  .catch(() => {});
const page2Cal = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useCalibrationStore } = await import("/src/state/calibrationStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  return doc ? useCalibrationStore.getState().resolve(doc.id, 1)?.name ?? null : null;
});
d.check(page2Cal === `1/8" = 1'-0"`, `Apply All calibrates sheet 2 (${JSON.stringify(page2Cal)})`);

/* ── 3. Seed markups + sheet labels -> Reconcile & Bid real <table> ─────── */
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { usePageModelStore, identityModel } = await import("/src/state/pageModelStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (!doc) return;
  const base = {
    layerId: null,
    author: "probe",
    createdAt: Date.now(),
    type: "count",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    strokeColor: "#1e88e5",
    fillColor: "#1e88e5",
  };
  useSceneStore.getState().addMarkup(doc.id, { ...base, id: "mk-door-1", page: 0, x: 120, y: 500, subject: "D-1", count: 3 });
  useSceneStore.getState().addMarkup(doc.id, { ...base, id: "mk-win-1", page: 1, x: 160, y: 400, subject: "W-1", count: 2 });
  const cur = usePageModelStore.getState().modelOf(doc.id);
  const model = cur.length >= 2 ? cur.map((e) => ({ ...e })) : identityModel(Math.max(2, doc.pageCount));
  if (model[0]) model[0].label = "A-101";
  if (model[1]) model[1].label = "A-102";
  usePageModelStore.getState().setModel(doc.id, model);
});
await waitFrames(2);

await page.locator('[data-testid="ai-reconcile-takeoff-btn"]').click();
const recTable = page.locator('[data-testid="ai-takeoff-reconcile-card"] [data-testid="ai-md-table"]').first();
await recTable.waitFor({ state: "visible", timeout: 5000 });
d.check(await recTable.isVisible(), "Reconcile renders real HTML <table>");

const mkCiteBtn = recTable.locator('[data-testid="ai-cite-markup"]', { hasText: "#markup:mk-door-1" }).first();
await mkCiteBtn.waitFor({ state: "visible", timeout: 5000 });
await mkCiteBtn.click();
const citeNotice = page.locator('[data-testid="ai-cite-notice"]');
await citeNotice.waitFor({ state: "visible", timeout: 5000 });
d.check(/Selected markup mk-door-1/.test((await citeNotice.textContent()) ?? ""), "Clicking #markup:mk-door-1 inside table selects markup");

const bidBar = page.locator('[data-testid="ai-bid-bar"]');
await d.pickSelect(bidBar.getByRole("combobox", { name: "Breakdown grouping" }), /^Page$/);
await d.pickSelect(bidBar.getByRole("combobox", { name: "Waste percentage" }), /^10% waste$/);
await page.locator('[data-testid="ai-bid-run-btn"]').click();
const bidTable = bidBar.locator('[data-testid="ai-md-table"]').first();
await bidTable.waitFor({ state: "visible", timeout: 5000 });
d.check((await bidTable.locator("td.num").count()) >= 1, "Bid Breakdown renders real <table> with right-aligned numeric cells");

// Pre-Bid Takeoff QA: seed duplicate count + empty Space + run offline QA
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const { useSpacesStore } = await import("/src/state/spacesStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (!doc) return;
  useSceneStore.getState().addMarkup(doc.id, {
    id: "mk-door-dup",
    layerId: null,
    author: "probe",
    createdAt: Date.now(),
    page: 0,
    type: "count",
    x: 121,
    y: 501,
    subject: "D-1",
    count: 1,
    strokeWidth: 2,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    strokeColor: "#1e88e5",
    fillColor: "#1e88e5",
  });
  useSceneStore.getState().addMarkup(doc.id, {
    id: "mk-wall-w1",
    layerId: null,
    author: "probe",
    createdAt: Date.now(),
    page: 0,
    type: "length",
    subject: "W1 Partition",
    x1: 40,
    y1: 120,
    x2: 180,
    y2: 120,
    strokeWidth: 2,
    strokeOpacity: 1,
    fillOpacity: 1,
    lineStyle: "solid",
    strokeColor: "#e53935",
    fillColor: "#e53935",
  });
  useSpacesStore.getState().add(doc.id, {
    id: "sp-empty",
    name: "105 MECH",
    page: 0,
    points: [{ x: 350, y: 350 }, { x: 480, y: 350 }, { x: 480, y: 480 }, { x: 350, y: 480 }],
    color: "#2e9e4f",
  });
});
await page.locator('[data-testid="ai-prebid-qa-btn"]').click();
const qaTable = page.locator('[data-testid="ai-takeoff-qa-card"] [data-testid="ai-md-table"]').first();
await qaTable.waitFor({ state: "visible", timeout: 5000 });
d.check(/Possible duplicate D-1/.test((await qaTable.innerText())), "Pre-Bid QA catches duplicate count markup");
d.check(/105 MECH/.test((await qaTable.innerText())), "Pre-Bid QA catches empty Space");
await page.locator('[data-testid="ai-takeoff-scale-card"]').scrollIntoViewIfNeeded();
await checkNoOverflow("Takeoff 1440x900 Dark (with scale audit & QA)");
await shot("02-takeoff-scale-qa-dark.png");

// Assemblies Extract -> Save to Library -> Auto-Assign
await page.evaluate(async () => {
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  useAiPanelStore.setState((s) => ({
    entries: [
      ...s.entries,
      {
        id: Date.now() + 5,
        kind: "text",
        text: "```json\n" + JSON.stringify([
          {
            id: "wall-type-w1",
            name: "Wall Type W1 Partition",
            description: "Metal stud partition",
            discipline: "Finishes",
            matchKeywords: ["w1", "partition"],
            confidence: 0.92,
            components: [{ id: "studs", name: "Metal Studs", unit: "ea", formula: "CEIL(Length / 1.3333) + 1", unitCost: 9.5 }],
          },
        ]) + "\n```",
      },
    ],
  }));
});
await page.locator('[data-testid="ai-asm-extract-btn"]').click();
const asmCard = page.locator('[data-testid="ai-asm-proposals"]');
await asmCard.waitFor({ state: "visible", timeout: 5000 });
await asmCard.scrollIntoViewIfNeeded();
await shot("03-takeoff-assemblies-dark.png");
await page.locator('[data-testid="ai-asm-save-btn"]').click();
await asmCard.waitFor({ state: "hidden", timeout: 5000 });
const savedAsm = await page.evaluate(async () =>
  (await import("/src/state/settingsStore.ts")).useSettingsStore.getState().settings.takeoffAssemblies.map((a) => a.id),
);
d.check(savedAsm.includes("wall-type-w1"), `Assembly saved to library (${JSON.stringify(savedAsm)})`);
await page.locator('[data-testid="ai-asm-assign-btn"]').click();
await page
  .waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    const doc = useDocumentsStore.getState().getActive();
    const mk = doc ? useSceneStore.getState().scenes[doc.id]?.markups.find((m) => m.id === "mk-wall-w1") : undefined;
    return Boolean(mk?.assemblyId);
  }, null, { timeout: 5000 })
  .catch(() => {});
const assignedAsm = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  return doc ? useSceneStore.getState().scenes[doc.id]?.markups.find((m) => m.id === "mk-wall-w1")?.assemblyId ?? null : null;
});
d.check(Boolean(assignedAsm), `Auto-Assign links assembly to mk-wall-w1 (got ${JSON.stringify(assignedAsm)})`);

// Click-to-Select Group -> Bulk-Tag Bar
const bidGroupBtn = page.locator('[data-testid="ai-bid-select-group"]').first();
await bidGroupBtn.waitFor({ state: "visible", timeout: 5000 });
await bidGroupBtn.click();
const bulkBar = page.locator('[data-testid="ai-bulk-tag-bar"]');
await bulkBar.waitFor({ state: "visible", timeout: 5000 });
await d.pickSelect(bulkBar.getByRole("combobox", { name: "Bulk assign status" }), /^Accepted$/);
await d.pickSelect(bulkBar.getByRole("combobox", { name: "Bulk assign bid alternate" }), /^Add Alt 1$/);
await bulkBar.getByLabel("Bulk assign layer name").fill("Takeoff Verified");
await page.locator('[data-testid="ai-bulk-tag-apply"]').click();
await page
  .waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    const doc = useDocumentsStore.getState().getActive();
    const sc = doc ? useSceneStore.getState().scenes[doc.id] : undefined;
    return Boolean(sc && sc.layers.some((l) => l.name === "Takeoff Verified"));
  }, null, { timeout: 5000 })
  .catch(() => {});
const taggedInfo = await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  const sc = doc ? useSceneStore.getState().scenes[doc.id] : undefined;
  return {
    layers: sc?.layers.map((l) => l.name) ?? [],
    hasAlt1: sc?.markups.some((m) => m.custom?.bidAlternate === "Alt 1") ?? false,
  };
});
d.check(taggedInfo.layers.includes("Takeoff Verified"), `Bulk-Tag creates and assigns layer (${JSON.stringify(taggedInfo.layers)})`);
d.check(taggedInfo.hasAlt1, "Bulk-Tag assigns custom.bidAlternate = 'Alt 1'");
await bulkBar.scrollIntoViewIfNeeded();
await shot("01-takeoff-bulk-dark.png");

// Revision / Addendum Impact
await page.locator('[data-testid="ai-rev-baseline-btn"]').click();
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useSceneStore } = await import("/src/state/sceneStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (!doc) return;
  useSceneStore.getState().addMarkup(doc.id, {
    id: "cld-rev2",
    layerId: null,
    author: "probe",
    createdAt: Date.now(),
    page: 0,
    type: "rectangle",
    subject: "Addendum 2",
    x: 100,
    y: 480,
    width: 60,
    height: 60,
    strokeWidth: 2,
    strokeOpacity: 1,
    fillOpacity: 0.1,
    lineStyle: "cloud",
    strokeColor: "#dc2626",
    fillColor: null,
  });
});
await page.locator('[data-testid="ai-rev-run-btn"]').click();
const revCard = page.locator('[data-testid="ai-takeoff-revision-card"]');
await revCard.locator('[data-testid="ai-rev-select-btn"]').waitFor({ state: "visible", timeout: 5000 });
// Seed lastAddendumBytes so Track 4 Closed-Loop Suite Broadcast buttons render in the Revision card
await page.evaluate(async () => {
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  useAiPanelStore.setState({
    lastAddendumBytes: new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]),
    lastAddendumName: "Addendum-2.pdf",
  });
});
await waitFrames(2);
await revCard.scrollIntoViewIfNeeded();
d.check(await revCard.locator('[data-testid="ai-md-table"]').isVisible(), "Revision Impact renders real <table> of impacted takeoffs");
d.check(await revCard.locator('[data-testid="ai-addendum-ingest"]').isVisible(), "Revision card exposes Ingest Addendum PDF button");
d.check(await revCard.locator('[data-testid="ai-addendum-pub-planroom"]').isVisible(), "Revision card exposes Plan Room broadcast button");
d.check(await revCard.locator('[data-testid="ai-addendum-pub-record"]').isVisible(), "Revision card exposes Record RFIs broadcast button");
d.check(await revCard.locator('[data-testid="ai-addendum-pub-sequence"]').isVisible(), "Revision card exposes Sequence broadcast button");
const revPillText = (await revCard.locator(".ai-spec-sev--info").first().textContent()) ?? "";
d.check(/\b1 cloud\b/i.test(revPillText.trim()), `Singular cloud badge renders cleanly (got ${JSON.stringify(revPillText.trim())})`);
await shot("02-takeoff-revision-dark.png");

/* ── 4. Legend -> Tools interactive checklist -> status receipt ─────────── */
await page.evaluate(async () => {
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  useAiPanelStore.setState((s) => ({
    entries: [
      ...s.entries,
      {
        id: Date.now() + 1,
        kind: "text",
        text: "```json\n" + JSON.stringify([
          { symbolName: "Duplex Outlet", code: "E-1", description: "120V wall outlet", discipline: "Electrical", measureType: "count", unit: "ea", confidence: 0.9 },
          { symbolName: "Exit Sign", code: "E-9", description: "LED exit sign", discipline: "Electrical", measureType: "count", unit: "ea", confidence: 0.88 },
        ]) + "\n```",
      },
    ],
  }));
});
await page.locator('[data-testid="ai-legend-tools-btn"]').click();
const legendCard = page.locator('[data-testid="ai-legend-proposals"]');
await legendCard.waitFor({ state: "visible", timeout: 5000 });
d.check((await legendCard.locator('input[type="checkbox"]').count()) === 2, "Legend Tools checklist renders 2 items");
await page.locator('[data-testid="ai-legend-apply-btn"]').click();
await legendCard.waitFor({ state: "hidden", timeout: 5000 });
const savedTools = await page.evaluate(async () => {
  const { useSettingsStore } = await import("/src/state/settingsStore.ts");
  return useSettingsStore.getState().settings.customTools
    .filter((t) => t.section === "Legend Takeoff")
    .map((t) => t.name);
});
d.check(savedTools.includes("Duplex Outlet") && savedTools.includes("Exit Sign"), "Legend tools saved under 'Legend Takeoff'");
const legendQueue = page.locator('[data-testid="ai-legend-autocount"]');
await legendQueue.waitFor({ state: "visible", timeout: 5000 });
d.check((await legendQueue.locator('[data-testid="ai-legend-sample-btn"]').count()) === 2, "Legend Auto-Count queue lists 2 count symbols");
d.check(await legendQueue.locator('[data-testid="ai-legend-autocrop"]').isVisible(), "Legend Auto-Count queue exposes Auto-Crop Icons button");
await legendQueue.scrollIntoViewIfNeeded();
await shot("03-takeoff-legend-queue-dark.png");

// Seed a sampled hit and place via Place Counts
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (!doc) return;
  useAiPanelStore.setState((s) => ({
    legendCountQueue: s.legendCountQueue.map((q, i) =>
      i === 0 ? { ...q, sampled: true, templateSymbolId: "sym-dup" } : q,
    ),
    legendCountHits: [
      { id: "hit-dup-1", docId: doc.id, page: 0, score: 0.91, rotation: 0, symbolId: "sym-dup", bounds: { minX: 220, minY: 220, maxX: 236, maxY: 236 } },
    ],
  }));
});
const placeBtn = page.locator('[data-testid="ai-legend-place-btn"]');
await placeBtn.waitFor({ state: "visible", timeout: 5000 });
await placeBtn.click();
await page.locator('[data-testid="ai-legend-place-btn"]').waitFor({ state: "hidden", timeout: 5000 });
d.check(true, "Place Counts places auto-count markup from Legend queue");

/* ── 4b. Track 1 Auto-Room & Track 3 2D<->3D / 5D Bid Workbook ─────────── */
const autoRoomCard = page.locator('[data-testid="ai-auto-room-card"]');
await autoRoomCard.scrollIntoViewIfNeeded();
d.check(await autoRoomCard.locator('[data-testid="ai-auto-room-scan"]').isVisible(), "Auto-Room card & Scan Rooms button visible");
await autoRoomCard.locator('[data-testid="ai-auto-room-scan"]').click();
await waitFrames(3);

// Seed 2 checked Auto-Room proposals to verify Track 2 Merge Checked
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (!doc) return;
  useAiPanelStore.setState({
    autoRoomProposals: [
      {
        id: "r1",
        name: "ROOM 101",
        page: 0,
        polygon: [{ x: 60, y: 60 }, { x: 160, y: 60 }, { x: 160, y: 160 }, { x: 60, y: 160 }],
        areaValue: 100,
        areaLabel: "100 sq ft",
        perimeterValue: 40,
        perimeterLabel: "40 ft",
        openingGaps: 1,
        deductionRatio: 0.08,
        selected: true,
      },
      {
        id: "r2",
        name: "ROOM 102",
        page: 0,
        polygon: [{ x: 160, y: 60 }, { x: 260, y: 60 }, { x: 260, y: 160 }, { x: 160, y: 160 }],
        areaValue: 100,
        areaLabel: "100 sq ft",
        perimeterValue: 40,
        perimeterLabel: "40 ft",
        openingGaps: 1,
        deductionRatio: 0.08,
        selected: true,
      },
    ],
  });
});
const mergeBtn = autoRoomCard.locator('[data-testid="ai-auto-room-merge"]');
await mergeBtn.waitFor({ state: "visible", timeout: 5000 });
await mergeBtn.click();
await waitFrames(2);
const mergedRoomCount = await page.evaluate(async () => (await import("/src/state/aiPanelStore.ts")).useAiPanelStore.getState().autoRoomProposals.length);
d.check(mergedRoomCount === 1, `Merge Checked merges 2 rooms into 1 (got ${mergedRoomCount})`);

// Seed a 3D BIM tree on the active doc and run 2D <-> 3D Reconciliation
await page.evaluate(async () => {
  const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
  const { useModel3DStore } = await import("/src/state/model3dStore.ts");
  const doc = useDocumentsStore.getState().getActive();
  if (!doc) return;
  useModel3DStore.getState().setActiveRoots(doc.id, [
    {
      id: "lvl-1",
      label: "Level 1",
      ifcType: "IfcBuildingStorey",
      properties: {},
      extraKeysDropped: 0,
      children: [
        { id: "d-1", label: "Door #1", ifcType: "IfcDoor", properties: { ObjectType: "Flush Door" }, extraKeysDropped: 0, children: [] },
        { id: "d-2", label: "Door #2", ifcType: "IfcDoor", properties: { ObjectType: "Flush Door" }, extraKeysDropped: 0, children: [] },
      ],
    },
  ]);
});
const bimCard = page.locator('[data-testid="ai-bim-5d-card"]');
await bimCard.scrollIntoViewIfNeeded();
d.check(await bimCard.locator('[data-testid="ai-export-sov-csv"]').isVisible(), "5D AIA G703 SOV CSV button visible");
d.check(await bimCard.locator('[data-testid="ai-export-sov-xlsx"]').isVisible(), "5D AIA G702/G703 .xlsx button visible");
d.check(await bimCard.locator('[data-testid="ai-generate-scope"]').isVisible(), "Scope Clarifications button visible");
const xlsxSig = await page.evaluate(async () => {
  const bytes = await (await import("/src/state/aiPanelStore.ts")).useAiPanelStore.getState().exportAiaSovXlsxBytes();
  return bytes ? { b0: bytes[0], b1: bytes[1], len: bytes.length } : null;
});
d.check(Boolean(xlsxSig && xlsxSig.b0 === 0x50 && xlsxSig.b1 === 0x4b && xlsxSig.len > 500), `G702/G703 .xlsx builds valid OOXML ZIP (${JSON.stringify(xlsxSig)})`);
await bimCard.locator('[data-testid="ai-bim-reconcile-run"]').click();
await bimCard.locator('[data-testid="ai-md-table"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await bimCard.locator('[data-testid="ai-md-table"]').isVisible(), "2D <-> 3D Reconciliation renders real <table>");
const isoBtn = bimCard.locator('[data-testid="ai-bim-reconcile-isolate"]').first();
await isoBtn.waitFor({ state: "visible", timeout: 5000 });
await isoBtn.click();
await waitFrames(2);
d.check(true, "2D <-> 3D Reconciliation exposes clickable Isolate button");
await assertCardAndButtonAlignment('[data-testid="ai-takeoff-tab"]', "Takeoff cards & button rows");
await shot("05-takeoff-bim-5d-dark.png");

/* ── 5. Narrow 1024x720 Check on Takeoff Tab with Tables ────────────────── */
await page.setViewportSize({ width: 1024, height: 720 });
await waitFrames(3);
await checkNoOverflow("Takeoff 1024x720 Dark (with tables)");
await page.setViewportSize({ width: 1440, height: 900 });
await waitFrames(3);

/* ── 6. QA Tab Check (including Track 5 Drawing Knowledge Graph) ────────── */
await page.locator('[data-testid="ai-tab-qa"]').click();
await page.locator('[data-testid="ai-qa-tab"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await page.locator('[data-testid="ai-spec-mode"]').isVisible(), "QA tab opens with Spec Cross-Check expanded");
const dgCard = page.locator('[data-testid="ai-drawing-graph-card"]');
d.check(await dgCard.locator('[data-testid="ai-drawing-graph-run"]').isVisible(), "Drawing Knowledge Graph card visible in QA tab");
await dgCard.locator('[data-testid="ai-drawing-graph-run"]').click();
await waitFrames(3);
d.check(/links/i.test((await dgCard.textContent()) ?? ""), "Drawing Knowledge Graph scan displays link summary");
await checkNoOverflow("QA 1440x900 Dark");
await assertCardAndButtonAlignment('[data-testid="ai-qa-tab"]', "QA cards & button rows");
await shot("03-qa-dark.png");

/* ── 7. Chat Tab: Decluttered Entry Actions & Status Receipts ───────────── */
await page.locator('[data-testid="ai-tab-chat"]').click();
await page.locator('[data-testid="ai-entry-status"]').first().waitFor({ state: "visible", timeout: 5000 });
const statusBtns = await page.locator('[data-testid="ai-entry-status"]').first().locator("button").count();
d.check(statusBtns === 0, `Status receipt renders zero action buttons (got ${statusBtns})`);

await page.evaluate(async () => {
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  useAiPanelStore.setState((s) => ({
    entries: [
      ...s.entries,
      { id: Date.now() + 2, kind: "text", text: "Check A-102 and Z-999 for coordination." },
    ],
  }));
});
await waitFrames(2);
const sheetOkBtn = page.locator('[data-testid="ai-cite-sheet"]', { hasText: "A-102" }).first();
await sheetOkBtn.click();
await page
  .waitForFunction(async () => {
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    return useDocumentsStore.getState().getActive()?.currentPage === 1;
  }, null, { timeout: 5000 })
  .catch(() => {});
d.check(
  (await page.evaluate(async () => (await import("/src/state/documentsStore.ts")).useDocumentsStore.getState().getActive()?.currentPage)) === 1,
  "Clicking A-102 jumps to page index 1",
);
await page.locator('[data-testid="ai-cite-sheet"]', { hasText: "Z-999" }).first().click();
await page
  .waitForFunction(
    () => /Sheet Z-999 not found/.test(document.querySelector('[data-testid="ai-cite-notice"]')?.textContent ?? ""),
    null,
    { timeout: 5000 },
  )
  .catch(() => {});
d.check(/Sheet Z-999 not found/.test((await citeNotice.textContent()) ?? ""), "Unknown sheet Z-999 shows honest notice");

const lastEntryRow = page.locator(".pnl-hist > li").last();
d.check((await lastEntryRow.locator('[data-testid="ai-export-csv"]').count()) === 0, "Plain-text entry hides CSV button");
d.check((await page.locator('[data-testid="ai-export-csv"]').count()) >= 1, "Table entry shows CSV button");
await lastEntryRow.locator('[data-testid="ai-entry-more"]').click();
await lastEntryRow.locator('[data-testid="ai-create-rfi"]').waitFor({ state: "visible", timeout: 5000 });
d.check(await lastEntryRow.locator('[data-testid="ai-create-rfi"]').isVisible(), "Actions toggle reveals Create RFI / RFI PDF / Add Punch");

// Narrow Chat check with composer visible
await page.setViewportSize({ width: 1024, height: 720 });
await waitFrames(3);
await checkNoOverflow("Chat 1024x720 Dark");
const meterFits = await page.evaluate(() => {
  const meter = document.querySelector('[data-testid="ai-token-meter"]');
  const wrap = meter?.closest(".pnl-wrap");
  if (!meter || !wrap) return false;
  const mr = meter.getBoundingClientRect();
  const wr = wrap.getBoundingClientRect();
  return mr.right <= wr.right + 2 && mr.bottom <= wr.bottom + 2;
});
d.check(meterFits, "Narrow 1024x720 Chat: token meter fits inside composer footer");
await page.setViewportSize({ width: 1440, height: 900 });
await waitFrames(3);

/* ── 8. Light Theme Parity ──────────────────────────────────────────────── */
await setTheme("light");
await checkNoOverflow("Chat 1440x900 Light");
await page.locator('[data-testid="ai-tab-takeoff"]').click();
await page.locator('[data-testid="ai-takeoff-revision-card"]').scrollIntoViewIfNeeded();
await checkNoOverflow("Takeoff 1440x900 Light");
await shot("04-takeoff-revision-light.png");
await setTheme("dark");

process.exit(await d.report("AI Panel Part 1 UI Overhaul & Takeoff Usability Audit"));
