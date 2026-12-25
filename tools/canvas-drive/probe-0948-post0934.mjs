/**
 * Live Playwright E2E probe (`probe-0948-post0934.mjs`):
 *   - BookmarksPanel: `Export ▾` -> `Generate from Page Labels`, `Audit` clean card,
 *     and `Fix Issues` repair button after introducing a duplicate sibling via conductor.
 *   - PrintProductionPanel: `Analyze Active Page` -> `pp-trap-heatmap-toggle` + `pp-trap-summary`.
 *   - SubmittalBuilderDialog: `submittal-draft-zip-import` loads a synthetic
 *     `amalgative-submittal-package` v1 ZIP and populates `submittal-draft-summary`.
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0948-post0934.mjs
 */
import { open } from "./drive.mjs";

const ENC = new TextEncoder();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeStoreZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nb = ENC.encode(name);
    const sum = crc32(data);
    const l = new Uint8Array(30 + nb.length + data.length);
    const lv = new DataView(l.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nb.length, true);
    l.set(nb, 30);
    l.set(data, 30 + nb.length);
    locals.push(l);

    const c = new Uint8Array(46 + nb.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nb.length, true);
    cv.setUint32(42, offset, true);
    c.set(nb, 46);
    centrals.push(c);
    offset += l.length;
  }
  const cSize = centrals.reduce((n, p) => n + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cSize + 22);
  let p = 0;
  for (const x of locals) { out.set(x, p); p += x.length; }
  for (const x of centrals) { out.set(x, p); p += x.length; }
  out.set(eocd, p);
  return out;
}

const d = await open({ expandMarkups: false });
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(400);

/* ── 1. BookmarksPanel: Generate from Page Labels + Audit + Fix Issues ───── */
d.check(await d.openPanel("Bookmarks"), "Bookmarks panel opens");
await page.waitForTimeout(250);

const exportBtn = page.getByTestId("bmk-export-btn");
d.check(await exportBtn.isEnabled(), "Export menu button enabled on open doc");
await exportBtn.click();
await page.getByRole("menuitem", { name: "Generate from Page Labels" }).click();
await page.waitForTimeout(250);

await page.getByTestId("bmk-audit-btn").click();
await page.waitForTimeout(200);
const cleanAudit = await page.getByTestId("bmk-audit-card").innerText();
d.check(/valid/i.test(cleanAudit), `Clean audit card after auto-TOC: "${cleanAudit.replace(/\s+/g, " ").trim()}"`);

// Inject a duplicate sibling via conductor and verify Fix Issues repairs it
const firstTitle = (await page.locator('.bmk-wrap [role="treeitem"]').first().innerText()).trim().replace(/\s+\d+$/, "");
const dupRes = await page.evaluate(async (title) => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  return await conductor.dispatch("bookmark.create", { title, page: 0 });
}, firstTitle);
d.check(Boolean(dupRes?.ok), `bookmark.create adds duplicate "${firstTitle}" (res=${JSON.stringify(dupRes).slice(0, 120)})`);
await page.getByTestId("bmk-audit-btn").click();
await page.waitForTimeout(250);
const dirtyAudit = await page.getByTestId("bmk-audit-card").innerText();
d.check(/issue/i.test(dirtyAudit), `Dirty audit card: "${dirtyAudit.replace(/\s+/g, " ").trim()}"`);
const repairBtn = page.getByTestId("bmk-audit-repair-btn");
d.check(await repairBtn.isVisible(), "Fix Issues button visible when audit finds duplicate");
await repairBtn.click();
await page.waitForTimeout(200);
const afterRepair = await page.getByTestId("bmk-audit-card").innerText();
d.check(/valid/i.test(afterRepair), `Audit clean after Fix Issues: "${afterRepair.replace(/\s+/g, " ").trim()}"`);

/* ── 2. PrintProductionPanel: Trap/Knockout risk & cyan overlay toggle ───── */
d.check(await d.openPanel("Print Production"), "Print Production panel opens");
await page.waitForTimeout(300);
await page.getByTestId("pp-analyze-ink").click();
await page.getByTestId("pp-trap-summary").waitFor({ state: "visible", timeout: 10000 });
const trapText = await page.getByTestId("pp-trap-summary").innerText();
d.check(/Trap \/ knockout risk/i.test(trapText), `Trap summary rendered: "${trapText.replace(/\s+/g, " ").trim()}"`);
const trapToggle = page.getByTestId("pp-trap-heatmap-toggle");
d.check(await trapToggle.isVisible(), "Trap overlay toggle visible");
await trapToggle.check();
d.check(await trapToggle.isChecked(), "Trap overlay toggle checks cleanly");
const trapStoreEnabled = await page.evaluate(async () => {
  const { useAppStore } = await import("/src/state/store.ts");
  return useAppStore.getState().trapOverlay.enabled;
});
d.check(trapStoreEnabled === true, "trapOverlay store syncs enabled=true for live viewport");
const trapActionRes = await page.evaluate(async () => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  return await conductor.dispatch("prepress.analyzeTrap", {});
});
d.check(
  Boolean(trapActionRes?.ok && typeof trapActionRes.result?.sampledEdges === "number"),
  `prepress.analyzeTrap action succeeded (sampled=${trapActionRes?.result?.sampledEdges})`,
);
const inkActionRes = await page.evaluate(async () => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  return await conductor.dispatch("prepress.analyzeInk", {});
});
d.check(
  Boolean(inkActionRes?.ok && typeof inkActionRes.result?.sampleCount === "number"),
  `prepress.analyzeInk action succeeded (samples=${inkActionRes?.result?.sampleCount})`,
);
const auditAllRes = await page.evaluate(async () => {
  const { conductor } = await import("/src/engine/conductor/conductor.ts");
  return await conductor.dispatch("bookmark.auditAll", {});
});
d.check(
  Boolean(auditAllRes?.ok && auditAllRes.result?.documentCount >= 1),
  `bookmark.auditAll succeeded (docs=${auditAllRes?.result?.documentCount}, total=${auditAllRes?.result?.totalBookmarks})`,
);
const trapThreshBtn = page.getByTestId("pp-trap-threshold");
d.check(await trapThreshBtn.isVisible(), "Trap sensitivity selector visible");

/* ── 3. SubmittalBuilderDialog: Import Draft .zip ────────────────────────── */
await page.evaluate(async () => {
  const { bus } = await import("/src/ipc/bus.ts");
  bus.emit("submittal:open", { mode: "submittal" });
});
await page.getByTestId("submittal-builder-dialog").waitFor({ state: "visible", timeout: 10000 });
d.check(await page.getByTestId("submittal-draft-zip-import").isVisible(), "Import Draft .zip button visible");

const zipBytes = makeStoreZip([
  {
    name: "manifest.json",
    data: ENC.encode(JSON.stringify({
      format: "amalgative-submittal-package",
      version: 1,
      projectName: "Civic Center Annex",
      projectNumber: "26-205",
      generatedAt: "2026-12-24T12:00:00.000Z",
      counts: { levels: 2, elements: 18, views: 4, sheets: 2, specItems: 1, takeoffGrandTotal: 4200 },
    })),
  },
  {
    name: "sheets-index.csv",
    data: ENC.encode("Number,Name,Viewports\nA1.01,Level 1 Plan,2\nS1.01,Foundation,1\n"),
  },
  {
    name: "finish-schedule.csv",
    data: ENC.encode("Key,Item\nF-1,Oak Slat Panel\n"),
  },
  {
    name: "transmittal-cover.pdf",
    data: ENC.encode("%PDF-1.4\n%stub\n"),
  },
  {
    name: "spec-book.amspec.json",
    data: ENC.encode(JSON.stringify({
      format: "amalgative-spec",
      schemaVersion: 1,
      classification: "csi-masterformat",
      project: { name: "Civic Center Annex", number: "26-205" },
      updatedAt: "2026-12-24T12:00:00.000Z",
      items: [{
        id: "sp-1",
        code: "03 30 00",
        division: "03",
        title: "Cast-in-Place Concrete",
        keynote: "CIP",
        status: "active",
        mode: "outline",
        metadata: {},
      }],
    })),
  },
]);

await page.getByTestId("submittal-draft-zip-input").setInputFiles({
  name: "civic-center-submittal-package.zip",
  mimeType: "application/zip",
  buffer: Buffer.from(zipBytes),
});
await page.getByTestId("submittal-draft-summary").waitFor({ state: "visible", timeout: 10000 });
const summaryText = await page.getByTestId("submittal-draft-summary").innerText();
d.check(
  summaryText.includes("Civic Center Annex") && summaryText.includes(".amspec (1 item)") && summaryText.includes("1 PDF queued"),
  `Draft/Sequence summary rendered: "${summaryText}"`,
);
const projVal = await page.getByTestId("submittal-project-input").inputValue();
d.check(projVal === "Civic Center Annex", `Project title updated from Draft .zip: "${projVal}"`);
const crossCheckBtn = page.getByTestId("submittal-draft-crosscheck-btn");
d.check(await crossCheckBtn.isVisible(), "Cross-Check Spec in AI button visible when .amspec bundled");
await crossCheckBtn.click();
await page.waitForTimeout(250);
d.check(
  !(await page.getByTestId("submittal-builder-dialog").isVisible().catch(() => false)),
  "SubmittalBuilderDialog closes after launching AI spec cross-check",
);
const aiSpecLabel = await page.evaluate(async () => {
  const { useAiPanelStore } = await import("/src/state/aiPanelStore.ts");
  return useAiPanelStore.getState().specLabel;
});
d.check(aiSpecLabel.includes("Civic Center Annex"), `AI panel specLabel seeded: "${aiSpecLabel}"`);

d.report("Post-0.9.34 E2E — Bookmark Repair/Auto-TOC, Prepress Trap Overlay & Draft Submittal ZIP Import");
