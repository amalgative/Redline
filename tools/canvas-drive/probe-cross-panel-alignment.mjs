/**
 * PROBE — Cross-Panel Button & Header Alignment Sweep
 * Audits Model3DPanel, CollabPanel, LinksPanel, SetsPanel, and Settings ▸ Tools ▸ Assemblies
 * across 1440x900 & 1024x720 in Dark and Light themes.
 */
import { open } from "./drive.mjs";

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

async function setTheme(preset) {
  await page.evaluate(async (p) => {
    const { useSettingsStore } = await import("/src/state/settingsStore.ts");
    useSettingsStore.getState().update((s) => ({ ...s, theme: { ...s.theme, preset: p } }));
  }, preset);
  await waitFrames(3);
}

async function auditPanelGeometry(scopeSel, label) {
  const res = await page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return { ok: false, issues: [`missing ${sel}`], scrollW: 0, clientW: 0, btnRows: 0 };
    const wrap = root.closest(".pnl-wrap") || root;
    const issues = [];
    const scrollW = wrap.scrollWidth;
    const clientW = wrap.clientWidth;
    if (scrollW > clientW + 1) issues.push(`overflow ${scrollW} > ${clientW}`);

    const btnRows = Array.from(root.querySelectorAll(".pnl-btnrow")).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    for (const row of btnRows) {
      const rr = row.getBoundingClientRect();
      const btns = Array.from(row.querySelectorAll("button, a.pnl-btn, a.pnl-btn2")).filter((b) => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      for (const b of btns) {
        const br = b.getBoundingClientRect();
        if (br.right > rr.right + 2) {
          issues.push(`btn "${(b.textContent || "").trim()}" overflows right (${br.right.toFixed(1)} > ${rr.right.toFixed(1)})`);
        }
      }
      for (let i = 0; i < btns.length; i++) {
        for (let j = i + 1; j < btns.length; j++) {
          const a = btns[i].getBoundingClientRect();
          const b = btns[j].getBoundingClientRect();
          if (Math.abs(a.top - b.top) < a.height * 0.5) {
            if (Math.abs(a.top - b.top) > 1.5) {
              issues.push(`top misalignment "${(btns[i].textContent || "").trim()}" vs "${(btns[j].textContent || "").trim()}" (${a.top.toFixed(1)} vs ${b.top.toFixed(1)})`);
            }
            if (Math.abs(a.height - b.height) > 1.5) {
              issues.push(`height mismatch "${(btns[i].textContent || "").trim()}" vs "${(btns[j].textContent || "").trim()}" (${a.height.toFixed(1)} vs ${b.height.toFixed(1)})`);
            }
          }
        }
      }
    }
    return { ok: issues.length === 0, issues, scrollW, clientW, btnRows: btnRows.length };
  }, scopeSel);
  d.check(
    res.ok,
    `${label}: overflow ${res.scrollW}<=${res.clientW}, ${res.btnRows} aligned btnrow(s)${res.issues.length ? " — " + res.issues.slice(0, 3).join("; ") : ""}`,
  );
}

await page.setViewportSize({ width: 1440, height: 900 });
await page.locator("canvas").first().waitFor({ state: "visible", timeout: 5000 });
await waitFrames(3);

for (const theme of ["dark", "light"]) {
  await setTheme(theme);
  for (const vp of [
    { width: 1440, height: 900, tag: "1440x900" },
    { width: 1024, height: 720, tag: "1024x720" },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await waitFrames(2);

    // 1. Sets Panel
    d.check(await d.openPanel("Sets"), `Sets opens (${theme} ${vp.tag})`);
    await waitFrames(2);
    await auditPanelGeometry(".pnl-wrap", `Sets (${theme} ${vp.tag})`);

    // 2. Links Panel
    d.check(await d.openPanel("Links"), `Links opens (${theme} ${vp.tag})`);
    await waitFrames(2);
    await auditPanelGeometry(".pnl-wrap", `Links (${theme} ${vp.tag})`);

    // 3. Collaboration Panel
    d.check(await d.openPanel("Collaboration"), `Collaboration opens (${theme} ${vp.tag})`);
    await page.locator('[data-testid="collab-panel"]').waitFor({ state: "visible", timeout: 5000 });
    await waitFrames(2);
    await auditPanelGeometry('[data-testid="collab-panel"]', `Collaboration (${theme} ${vp.tag})`);

    // 4. 3D Model Panel
    d.check(await d.openPanel("3D Model"), `3D Model opens (${theme} ${vp.tag})`);
    await waitFrames(2);
    await auditPanelGeometry(".pnl-wrap", `3D Model (${theme} ${vp.tag})`);
  }
}

await page.setViewportSize({ width: 1440, height: 900 });
await setTheme("dark");

// 5. Settings -> Tools -> Assemblies: Export 5D Rates CSV visible & aligned
await page.getByRole("button", { name: "File", exact: true }).click();
await page.getByRole("menuitem", { name: /^Settings/i }).click();
const dlg = page.locator('[role="dialog"]').first();
await dlg.waitFor({ state: "visible", timeout: 5000 });
await dlg.getByRole("button", { name: "Tools", exact: true }).click();
await dlg.getByRole("tab", { name: "Assemblies", exact: true }).click();
const csvBtn = dlg.locator('[data-testid="assemblies-rates-csv-export"]');
await csvBtn.waitFor({ state: "visible", timeout: 5000 });
d.check(await csvBtn.isVisible(), "Settings ▸ Tools ▸ Assemblies exposes Export 5D Rates CSV button");
await auditPanelGeometry('[role="dialog"]', "Settings Assemblies (Dark 1440x900)");

process.exit(await d.report("Cross-Panel Button & Header Alignment Sweep"));
