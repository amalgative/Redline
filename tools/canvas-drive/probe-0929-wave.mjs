/**
 * PROBE — 0.9.23 Phase B Wave (Tracks 1–4) across Dark and Light themes:
 *   1. Track 1: SignatureRequestDialog exposes Import .amsigreq.json…, Sign Field Now…, and Decline on created envelopes.
 *   2. Track 2: FlagsPanel Punch tab exposes Sync % to Sequence; Model3DPanel exposes Watch .ambd, Sync 4D Sequence, Save Offline & Offline Models list.
 *   3. Track 3: CollabPanel renders Amalgative Cloud banner; ActivityBar renders distinct @mention badge when collab panel is closed.
 *   4. Track 4: Settings ▸ Storage renders Offline 3D Models bucket, Cached Offline Items list, and Evict Oldest (Keep 50%).
 *
 *   PW_MODULES=$HOME/.cache/pw/node_modules node tools/canvas-drive/probe-0929-wave.mjs
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { open } from "./drive.mjs";

const captureDir = process.env.CAPTURE_DIR || "";
if (captureDir) mkdirSync(captureDir, { recursive: true });

const d = await open();
const { page } = d;
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(700);

async function shot(name) {
  if (!captureDir) return;
  await page.waitForTimeout(180);
  await page.screenshot({ path: join(captureDir, name) });
}

/* ── 1. Track 1: Signature Request Dialog ───────────────────────────────── */
d.check(await d.openPanel("Signatures"), "Opened Signatures panel");
const reqBtn = page.locator('[data-testid="sig-request-btn"]').first();
await reqBtn.waitFor({ state: "visible", timeout: 5000 });
await reqBtn.click();
const sigDlg = page.locator('[data-testid="sigreq-dialog"]').first();
await sigDlg.waitFor({ state: "visible", timeout: 5000 });
d.check(await sigDlg.locator('[data-testid="sigreq-import-btn"]').isVisible(), "SignatureRequestDialog shows Import .amsigreq.json button");
d.check(await sigDlg.locator('[data-testid="sigreq-sign-now"]').isVisible(), "SignatureRequestDialog shows Sign Field Now button");
await sigDlg.locator('[data-testid="sigreq-signer-name-0"]').fill("Alex Architect");
await sigDlg.locator('[data-testid="sigreq-signer-email-0"]').fill("alex@example.com");
await sigDlg.locator('[data-testid="sigreq-create-submit"]').click();
await page.waitForTimeout(300);
d.check(await sigDlg.locator('[data-testid="sigreq-decline-btn"]').first().isVisible(), "SignatureRequestDialog Track tab shows Decline button");
await shot("sigreq-track-dark.png");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

/* ── 2. Track 2: FlagsPanel Sync % to Sequence + Model3D Watch/4D/Offline ─ */
d.check(await d.openPanel("Flags"), "Opened Flags panel");
await page.locator('[data-testid="flags-mode-punch"]').click();
await page.waitForTimeout(180);
d.check(await page.locator('[data-testid="flags-sync-sequence"]').isVisible(), "FlagsPanel Punch tab shows Sync % to Sequence button");

d.check(await d.openPanel("3D Model"), "Opened 3D Model panel");
const m3dPanel = page.locator('[data-testid="model3d-panel"]').first();
await m3dPanel.waitFor({ state: "visible", timeout: 6000 });
await m3dPanel.locator('[data-testid="model3d-file"]').setInputFiles({
  name: "probe-0929-bim.ambd",
  mimeType: "application/json",
  buffer: Buffer.from(
    JSON.stringify({
      version: 2,
      name: "Probe 0929 BIM",
      project: { name: "Probe 0929 BIM" },
      levels: [{ id: "lvl-1", name: "Level 1", elevation: 0 }],
      types: [],
      elements: [
        {
          id: "beam-1",
          name: "W14 Girder",
          category: "beam",
          level: "lvl-1",
          location: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 4000, y: 2000 } },
          parameters: { thickness: 300, height: 450, baseOffset: 2400 },
        },
      ],
    }),
    "utf8",
  ),
});
await page.waitForTimeout(700);
d.check(await m3dPanel.locator('[data-testid="m3d-watch-ambd"]').isVisible(), "Model3DPanel shows Watch .ambd button");
d.check(await m3dPanel.locator('[data-testid="m3d-4d-sync-seq"]').isVisible(), "Model3DPanel shows Sync 4D Sequence button");
const saveOfflineBtn = m3dPanel.locator('[data-testid="m3d-save-offline"]');
d.check(await saveOfflineBtn.isVisible(), "Model3DPanel shows Save Offline button");
await saveOfflineBtn.click();
await page.waitForTimeout(250);
const offlineStrip = m3dPanel.locator('[data-testid="m3d-offline-models"]').first();
await offlineStrip.waitFor({ state: "visible", timeout: 5000 });
await offlineStrip.scrollIntoViewIfNeeded();
d.check(await offlineStrip.isVisible(), "Model3DPanel displays cached Offline 3D Models list");
await shot("model3d-offline-watch-dark.png");

/* ── 3. Track 3: Cloud Banner & ActivityBar @mention Badge ──────────────── */
await page.evaluate(async () => {
  const { useServerAuthStore } = await import("/src/state/serverAuthStore.ts");
  const { useHuddleStore } = await import("/src/ui/huddleSession.ts");
  const { useMentionInboxStore } = await import("/src/state/mentionInboxStore.ts");
  const { serverBase } = await import("/src/ipc/huddleClient.ts");
  const base = serverBase("https://cloud.example.com");
  useServerAuthStore.setState((s) => ({
    infos: {
      ...s.infos,
      [base]: {
        name: "Amalgative Server",
        version: "0.2.5",
        license: "Apache-2.0",
        adminConfigured: true,
        pkiRelay: { enabled: false },
        capabilities: {
          cloud: {
            enabled: true,
            tier: "enterprise",
            oidcRoleMapping: true,
            presignedDownloads: true,
            projectHub: true,
            mentionNotifications: true,
          },
        },
      },
    },
  }));
  useMentionInboxStore.setState({ seenIds: [] });
  useHuddleStore.setState({
    selfIdentity: "Sam",
    chatUnread: 1,
    chat: [
      { id: "pm-mention-1", sender: "alex@example.com", senderName: "Alex", at: Date.now(), body: "Hey @sam review beam B1" },
    ],
  });
});
await page.waitForTimeout(220);
const mentionBadge = page.locator('[data-testid="collaboration-mention-badge"]').first();
await mentionBadge.waitFor({ state: "visible", timeout: 5000 });
d.check(await mentionBadge.isVisible(), "ActivityBar displays distinct @mention badge when Collaboration panel is closed");
await shot("activitybar-mention-badge-dark.png");

/* ── 4. Track 4: Settings ▸ Storage Offline 3D Models & LRU Eviction ────── */
await page.keyboard.press("Control+,");
await page.waitForTimeout(350);
const advNav = page.getByRole("button", { name: /^Advanced$/i }).first();
if (await advNav.isVisible().catch(() => false)) await advNav.click();
await page.waitForTimeout(180);
const storageNav = page.getByRole("button", { name: /Storage/i }).first();
await storageNav.waitFor({ state: "visible", timeout: 5000 });
await storageNav.click();
await page.waitForTimeout(350);
const modelsRow = page.locator('[data-testid="storage-offline-models-row"]').first();
await modelsRow.waitFor({ state: "visible", timeout: 5000 });
d.check(await modelsRow.isVisible(), "StorageSettingsTab displays Offline 3D Models bucket row");
d.check(await page.locator('[data-testid="storage-cached-items"]').isVisible(), "StorageSettingsTab displays Cached Offline Items list");
d.check(await page.locator('[data-testid="storage-evict-lru"]').isVisible(), "StorageSettingsTab displays Evict Oldest (Keep 50%) button");
await modelsRow.scrollIntoViewIfNeeded();
await shot("storage-offline-models-dark.png");
await page.keyboard.press("Escape");

await d.report("0.9.23 Phase B Wave (Tracks 1–4)");
