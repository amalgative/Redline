/**
 * PROBE — the browser's silent no-ops now work: Combine adds PDFs, attachments are
 * added and saved, the settings template exports and imports; the desktop-only
 * messages name the right thing; About's platform line is honest; Quit stops.
 *
 * ⚠⚠ **RULE 81.** The 2026-09-14 web-preview inventory found these returned
 * nothing in a browser — `pickDocuments()` → `[]`, `pickAnyFile` / `pickOpenJson` /
 * `pickSaveJson` → `null` — so the buttons did NOTHING, with no message. The owner's
 * rule is browser-native where it can be; `ipc/browserFiles.ts` gives a browser real
 * picks (native handles in Chromium, uploads elsewhere).
 *
 * ⚠ `drive.mjs` hides the native pickers, so this drives the UPLOAD path — the
 * Firefox/Safari case — with Playwright answering the file input. The native half
 * of picking is `probe-nativefiles.mjs`.
 * ⚠ The settings template is driven through the functions its two buttons call
 * (`pickSaveJson` → `writeTextFile`, `pickOpenJson` → `readTextFile`), not by
 * navigating Settings; the buttons themselves did not change.
 *
 *   node --import tsx tools/canvas-drive/probe-browserpicks.mjs   (see README.md)
 */
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";

const SAMPLE = fileURLToPath(new URL("../../fixtures/sample.pdf", import.meta.url));

const d = await open();
const { page } = d;
await page.waitForTimeout(1000);

await page.evaluate(() => {
  window.__downloads = [];
  const realCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    window.__pendingBlob = blob;
    return realCreate(blob);
  };
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      const blob = window.__pendingBlob;
      window.__downloads.push({ name: this.download, text: blob ? blob.text() : null });
      return;
    }
    return realClick.apply(this, arguments);
  };
});

async function chooseMenu(top, label) {
  await page.getByRole("button", { name: top, exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.getByRole("menuitem", { name: label }).first();
  if (!(await item.count())) {
    await page.keyboard.press("Escape");
    return false;
  }
  await item.click();
  await page.waitForTimeout(800);
  return true;
}

/* ── 1. File ▸ Combine ▸ Add PDFs… ───────────────────────────────────────── */

d.check(await chooseMenu("File", /^Combine/), "File ▸ Combine… opened");
/* ⚠ A CSS locator, not getByRole: measured, the button (inside the dialog's
   <label className="frow">) is in the DOM with exactly this text while
   getByRole("button", { name: /Add PDFs/ }) counts 0. */
const addPdfs = page.locator(".modal button", { hasText: /^Add PDFs…$/ }).first();
d.check((await addPdfs.count()) === 1, "the dialog offers Add PDFs…");
const chooser1 = page.waitForEvent("filechooser", { timeout: 15_000 });
await addPdfs.click();
const fc1 = await chooser1.catch(() => null);
d.check(!!fc1, "⚠⚠ Add PDFs… opened a file picker (it used to return [] and do nothing)");
d.check(fc1?.isMultiple() === true, "…which accepts several files");
if (fc1) await fc1.setFiles([SAMPLE, SAMPLE]);
await page.waitForTimeout(1200);
const rows = await page.evaluate(() => {
  const modal = [...document.querySelectorAll(".modal")].find((m) => /Combine PDFs/.test(m.textContent ?? ""));
  if (!modal) return null;
  const buttons = [...modal.querySelectorAll("button")];
  const combine = buttons.find((b) => /^Combine\b/.test((b.textContent ?? "").trim()) && !/Combine PDFs/.test(b.textContent ?? ""));
  return { text: modal.textContent ?? "", combineDisabled: combine?.disabled ?? null, buttons: buttons.map((b) => (b.textContent ?? "").trim()) };
});
d.check(!!rows && (rows.text.match(/sample\.pdf/g) ?? []).length >= 2, `⚠⚠⚠ both picked PDFs are in the list — ${rows ? (rows.text.match(/sample\.pdf/g) ?? []).length : "no dialog"} rows`);
d.check(rows?.combineDisabled === false, `…and Combine is no longer refused (${rows?.combineDisabled}; buttons ${JSON.stringify(rows?.buttons)})`);
await page.keyboard.press("Escape");
await page.getByRole("button", { name: "Cancel", exact: true }).first().click().catch(() => {});
await page.waitForTimeout(500);

/* ── 2. Attachments: Add New…, then Save a copy… ─────────────────────────── */

const rail = page.getByRole("toolbar").filter({ has: page.getByRole("button", { name: "Pages", exact: true }) }).first();
await rail.getByRole("button", { name: "Properties", exact: true }).first().click();
await page.waitForTimeout(800);
const section = page.locator(".pnl-section").filter({ has: page.locator(".pnl-subhead", { hasText: /^File Attachments$/ }) }).first();
d.check((await section.count()) === 1, "the File Attachments section is showing");
const addNew = section.getByRole("button", { name: "Attach…", exact: true }).first();
d.check((await addNew.count()) === 1 && (await addNew.isEnabled()), "⚠⚠ Attach… is ENABLED in a browser (it said 'needs the desktop app')");
const chooser2 = page.waitForEvent("filechooser", { timeout: 15_000 });
await addNew.click();
const fc2 = await chooser2.catch(() => null);
d.check(!!fc2, "Add New… opened a file picker");
if (fc2) await fc2.setFiles(SAMPLE);
await page.waitForTimeout(2500);
const note = ((await section.locator(".pnl-note").allTextContents()) ?? []).join(" | ");
d.check(/Attached sample\.pdf/.test(note), `⚠⚠⚠ the file was attached — note: ${JSON.stringify(note)}`);
const listed = section.getByRole("button").filter({ hasText: /sample\.pdf/ }).first();
d.check((await listed.count()) === 1, "…and it is listed");

if (await listed.count()) {
  await listed.click({ button: "right" });
  await page.waitForTimeout(400);
  const saveCopy = page.getByRole("menuitem", { name: /^Save a copy/ }).first();
  const saveBtn = (await saveCopy.count()) ? saveCopy : page.locator("button, [role=menuitem]").filter({ hasText: /^Save a copy…$/ }).first();
  d.check((await saveBtn.count()) > 0, "the row menu offers Save a copy…");
  if (await saveBtn.count()) {
    await saveBtn.click();
    await page.waitForTimeout(1500);
  }
  const dls = await page.evaluate(() => window.__downloads.map((x) => x.name));
  d.check(dls.includes("sample.pdf"), `⚠⚠ Save a copy… produced the file (download ${JSON.stringify(dls)})`);
}

/* ── 3. The settings template — the functions its buttons call ───────────── */

const template = await page.evaluate(async () => {
  const c = await import("/src/ipc/commands.ts");
  const path = await c.pickSaveJson("amalgative-settings.json");
  if (path) await c.writeTextFile(path, JSON.stringify({ probe: "exported" }));
  const dl = window.__downloads.find((x) => x.name === "amalgative-settings.json");
  return { path, exported: dl ? await dl.text : null };
});
d.check(template.path === "amalgative-settings.json", `⚠⚠ Export… gets a place to save in a browser (it returned null) — ${JSON.stringify(template.path)}`);
d.check(template.exported === JSON.stringify({ probe: "exported" }), `…and the JSON is downloaded intact (${JSON.stringify(template.exported)})`);

/* ⚠ The listener FIRST: the probe's first run started the pick, then listened, and
   the input's filechooser event had already fired — four failures for the probe's reason. */
const chooser3 = page.waitForEvent("filechooser", { timeout: 15_000 }).catch(() => null);
const importPick = page.evaluate(async () => {
  const c = await import("/src/ipc/commands.ts");
  const path = await c.pickOpenJson();
  return { path, text: path ? await c.readTextFile(path) : null };
});
const fc3 = await chooser3;
d.check(!!fc3, "⚠⚠ Import… opens a file picker in a browser (it returned null)");
if (fc3) await fc3.setFiles({ name: "my-template.json", mimeType: "application/json", buffer: Buffer.from('{"probe":"imported"}') });
const imported = await importPick;
d.check(/^mem:.+\/my-template\.json$/.test(imported.path ?? ""), `…the upload has a readable path (${imported.path})`);
d.check(imported.text === '{"probe":"imported"}', `⚠⚠⚠ …and readTextFile returns its contents (${JSON.stringify(imported.text)})`);

/* ── 4. Desktop-only messages name the RIGHT thing ───────────────────────── */

const msgs = await page.evaluate(async () => {
  const c = await import("/src/ipc/commands.ts");
  const why = async (fn) => {
    try {
      await fn();
      return "resolved";
    } catch (e) {
      return String(e?.message ?? e);
    }
  };
  return {
    timestamp: await why(() => c.timestampDocument({ pdf: new Uint8Array([37]), outputPath: "out.pdf", timestampUrl: "" })),
    docusign: await why(() => c.docusignSession()),
    idImport: await why(() => c.idImport("x.p12", "pw")),
  };
});
d.check(/timestamp|TSA|URL/i.test(msgs.timestamp) && msgs.timestamp.indexOf("Cannot read") === -1, `browser timestamping validates its TSA URL cleanly — ${JSON.stringify(msgs.timestamp)}`);
d.check(msgs.docusign === "Sending documents through DocuSign needs the desktop app.", `DocuSign says what it is — ${JSON.stringify(msgs.docusign)}`);
d.check(/is no longer available|Digital IDs/.test(msgs.idImport), `browser Digital IDs run locally without desktop-only refusal (${JSON.stringify(msgs.idImport).slice(0, 60)})`);

/* ── 5. About's platform line ────────────────────────────────────────────── */

const platform = await page.evaluate(async () => (await import("/src/licensing/redlineHost.ts")).redlineHost.build.platform);
d.check(/^(macos|windows|linux) \(web browser\)$/.test(platform), `⚠⚠ About names a web browser and guesses no CPU — ${JSON.stringify(platform)}`);

/* ── 6. Quit (last — it stops the app) ───────────────────────────────────── */

await page.evaluate(async () => (await import("/src/licensing/redlineHost.ts")).redlineHost.quit());
await page.waitForTimeout(500);
const closed = await page.evaluate(() => ({ text: document.body.textContent?.trim() ?? "", marked: !!document.querySelector("[data-redline-closed]") }));
d.check(closed.marked && closed.text === "Amalgative Redline has closed. Reload this page to start again.", `⚠⚠⚠ Quit stops the app in a browser (it did nothing) — ${JSON.stringify(closed.text).slice(0, 80)}`);

process.exit(await d.report("browser picks work (Combine, attachments, settings template); messages, platform and Quit are honest"));
