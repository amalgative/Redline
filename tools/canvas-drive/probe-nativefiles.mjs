/**
 * PROBE — in a browser that has the File System Access API, Open gives a real file
 * handle, Save writes BACK TO THAT FILE (no download), Save As writes where the
 * user chose, and Open Recent reopens the real file.
 *
 * ⚠⚠ **RULE 81.** Owner's call, 2026-09-14: the web preview is browser-native where
 * it can be. `src/ipc/browserFiles.ts` routes browser Open/Save through
 * `showOpenFilePicker` / `showSaveFilePicker` when both exist.
 *
 * ## ⚠⚠ WHAT THIS CANNOT SEE — the real OS picker and the real permission prompt
 *
 * Automation cannot drive the operating system's file dialog. So the pickers are
 * replaced, BEFORE the app loads, with fakes over an in-page "disk" that implement
 * the handle surface the app uses (`getFile`, `createWritable`, `queryPermission`,
 * `requestPermission`, `name`). This proves the APP's wiring: which calls happen,
 * that Save reaches the same handle, that no download happens, that the bytes
 * written are a PDF whose own markups payload carries the markup. It does not prove Chromium's picker,
 * permission UI or on-disk write — that half is checked by hand.
 * ⚠ Fake handles are not structured-cloneable, so IndexedDB refuses to store them;
 * Open Recent is exercised within the session (the in-memory registry), not across
 * a reload.
 *
 *   node tools/canvas-drive/probe-nativefiles.mjs   (see README.md for setup)
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;

await page.addInitScript(() => {
  const disk = new Map(); // name -> Uint8Array
  const calls = [];
  const downloads = [];
  class FakeHandle {
    constructor(name) {
      this.kind = "file";
      this.name = name;
    }
    async getFile() {
      calls.push(`getFile:${this.name}`);
      const b = disk.get(this.name);
      if (!b) throw new DOMException("NotFound", "NotFoundError");
      return new File([b], this.name, { type: "application/pdf" });
    }
    async createWritable() {
      calls.push(`createWritable:${this.name}`);
      const name = this.name;
      let buf = new Uint8Array(0);
      return {
        async write(data) {
          const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength);
          buf = bytes.slice();
        },
        async close() {
          disk.set(name, buf);
          calls.push(`close:${name}:${buf.length}`);
        },
      };
    }
    async queryPermission({ mode }) {
      calls.push(`query:${mode}:${this.name}`);
      return mode === "read" ? "granted" : "prompt";
    }
    async requestPermission({ mode }) {
      calls.push(`request:${mode}:${this.name}`);
      return "granted";
    }
  }
  window.__fake = { disk, calls, downloads, FakeHandle, nextOpen: null, nextSave: null };
  window.showOpenFilePicker = async (opts) => {
    calls.push(`showOpenFilePicker:${JSON.stringify(opts?.types?.[0]?.accept ?? null)}`);
    return [new FakeHandle(window.__fake.nextOpen)];
  };
  window.showSaveFilePicker = async (opts) => {
    calls.push(`showSaveFilePicker:${opts?.suggestedName}`);
    return new FakeHandle(window.__fake.nextSave ?? opts?.suggestedName);
  };
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      downloads.push(this.download);
      return;
    }
    return realClick.apply(this, arguments);
  };
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);

/* The "disk": one real PDF, fetched from the server's bundled sample. */
const seeded = await page.evaluate(async () => {
  const bytes = new Uint8Array(await (await fetch("/fixtures/sample.pdf").catch(() => fetch("/sample.pdf"))).arrayBuffer());
  window.__fake.disk.set("Drawing.pdf", bytes);
  window.__fake.nextOpen = "Drawing.pdf";
  const { nativeFilesAvailable } = await import("/src/ipc/browserFiles.ts");
  return { size: bytes.length, head: String.fromCharCode(...bytes.slice(0, 5)), native: nativeFilesAvailable() };
});
d.check(seeded.head === "%PDF-" && seeded.size > 1000, `fixture: the fake disk holds a real PDF (${JSON.stringify(seeded)})`);
d.check(seeded.native === true, "the app sees native file pickers");

const fake = () => page.evaluate(() => ({ calls: [...window.__fake.calls], downloads: [...window.__fake.downloads], sizes: Object.fromEntries([...window.__fake.disk].map(([k, v]) => [k, v.length])) }));
const state = () =>
  page.evaluate(async () => {
    const docs = (await import("/src/state/documentsStore.ts")).useDocumentsStore.getState();
    const scenes = (await import("/src/state/sceneStore.ts")).useSceneStore.getState();
    const app = (await import("/src/state/store.ts")).useAppStore.getState();
    const recent = (await import("/src/state/recentFilesStore.ts")).useRecentFilesStore.getState().recent;
    const a = docs.documents.find((x) => x.id === docs.activeDocId);
    return { count: docs.documents.length, path: a?.path ?? null, name: a?.name ?? null, markups: a ? (scenes.scenes[a.id]?.markups?.length ?? 0) : 0, error: app.error, recent: recent.map((r) => r.path) };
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

/* ── Open ────────────────────────────────────────────────────────────────── */

d.check(await chooseMenu("File", /^Open…/), "File ▸ Open… resolved");
await page.waitForTimeout(3000);
let s = await state();
let f = await fake();
d.check(f.calls.some((c) => c.startsWith("showOpenFilePicker")), `⚠⚠ Open used the NATIVE picker — calls ${JSON.stringify(f.calls)}`);
d.check(typeof s.path === "string" && s.path.startsWith("fsa:") && s.path.endsWith("/Drawing.pdf"), `⚠⚠⚠ the document has a HANDLE path, not a download name — ${JSON.stringify(s.path)}`);
d.check(s.name === "Drawing.pdf", `the tab shows the file's own name (${s.name})`);
d.check(s.error === null, `no error on open (${JSON.stringify(s.error)})`);

/* ── draw, then Save ─────────────────────────────────────────────────────── */

d.check(await d.arm("Rectangle", { group: /^Draw/ }), "the Rectangle tool armed");
await d.dragCanonical(120, 240, 320, 360, { size: PAGE });
await page.waitForTimeout(700);
s = await state();
d.check(s.markups > 0, `fixture: a markup on the sheet (${s.markups})`);
const before = (await fake()).sizes["Drawing.pdf"];

d.check(await chooseMenu("File", /^Save(?! As)/), "File ▸ Save resolved");
await page.waitForTimeout(4000);
f = await fake();
s = await state();
d.check(f.downloads.length === 0, `⚠⚠⚠ Save did NOT download — downloads ${JSON.stringify(f.downloads)}`);
d.check(f.calls.some((c) => c === "request:readwrite:Drawing.pdf"), `⚠⚠ Save asked for WRITE permission on that file — calls ${JSON.stringify(f.calls.slice(-6))}`);
d.check(f.calls.some((c) => c.startsWith("close:Drawing.pdf:")), "⚠⚠⚠ Save wrote BACK TO THE SAME FILE");
d.check(!f.calls.some((c) => c.startsWith("showSaveFilePicker")), "…without asking where (it already knows)");
d.check(f.sizes["Drawing.pdf"] !== before, `the file on the fake disk changed (${before} → ${f.sizes["Drawing.pdf"]} bytes)`);
const written = await page.evaluate(() => {
  const b = window.__fake.disk.get("Drawing.pdf");
  let t = "";
  for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return { head: t.slice(0, 5), eof: /%%EOF\s*$/.test(t) };
});
/* ⚠ Not a raw-text search for `/Annots`: this probe's first run did that and FAILED on
   a correct file — pdf-lib saves with object streams, so the annotation dictionaries
   are compressed and no `/Annots` appears in the bytes as text. What proves the
   markup is IN the file is below: Open Recent reopens this file from the fake disk
   and the markup comes back. */
d.check(written.head === "%PDF-" && written.eof, `⚠⚠ what was written is a complete PDF (${JSON.stringify(written)})`);
/* ⚠⚠ The markup is proved IN THE FILE by reading the file's own markups payload —
   NOT by reopening it: a reopen restores markups from the sidecar kept under the
   same path, so "they came back" would pass even if the write had carried none. */
const payload = await page.evaluate(async () => {
  const { readMarkupsPayload } = await import("/src/engine/export/exportPdf.ts");
  const p = await readMarkupsPayload(window.__fake.disk.get("Drawing.pdf"));
  return p ? p.markups.length : null;
});
d.check(payload !== null && payload > 0, `⚠⚠⚠ the file ON THE FAKE DISK carries the markup itself — payload markups ${payload}`);
d.check(s.error === null, `no error on save (${JSON.stringify(s.error)})`);

/* ── Save As ─────────────────────────────────────────────────────────────── */

await page.evaluate(() => (window.__fake.nextSave = "Drawing — issued.pdf"));
d.check(await chooseMenu("File", /^Save As/), "File ▸ Save As… resolved");
await page.waitForTimeout(4000);
f = await fake();
s = await state();
d.check(f.calls.some((c) => c.startsWith("showSaveFilePicker:")), "⚠⚠ Save As used the NATIVE save picker");
d.check((f.sizes["Drawing — issued.pdf"] ?? 0) > 1000, `…and wrote the new file (${f.sizes["Drawing — issued.pdf"]} bytes)`);
d.check(f.downloads.length === 0, "…still with no download");
d.check(typeof s.path === "string" && s.path.endsWith("/Drawing — issued.pdf"), `the document now points at the new file (${s.path})`);
d.check(s.recent.some((p) => p.endsWith("/Drawing — issued.pdf")), "Open Recent lists it by its handle path");

/* ── Open Recent ▸ the original, reading the real file ───────────────────── */

const origPath = s.recent.find((p) => p.endsWith("/Drawing.pdf"));
d.check(!!origPath, `Open Recent also lists the original (${JSON.stringify(s.recent)})`);
const countBefore = s.count;
const getFilesBefore = f.calls.filter((c) => c === "getFile:Drawing.pdf").length;
await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.locator(".menu-parent").filter({ has: page.locator(".menu-label", { hasText: /^Open Recent$/ }) }).first().hover();
await page.waitForTimeout(350);
await page.locator(".menu-submenu .menu-item").filter({ has: page.locator(".menu-label", { hasText: /^Drawing\.pdf$/ }) }).first().click();
await page.waitForTimeout(3500);
f = await fake();
s = await state();
d.check(s.count === countBefore + 1, `Open Recent opened a document (${countBefore} → ${s.count})`);
d.check(f.calls.filter((c) => c === "getFile:Drawing.pdf").length > getFilesBefore, "⚠⚠⚠ …by reading the REAL file through its handle, not a kept copy");
d.check(s.markups > 0, `…and its markup is back (${s.markups}) — ⚠ from the file or its sidecar; the payload check above is what proves the file`);
d.check(s.error === null, `no error (${JSON.stringify(s.error)})`);

process.exit(await d.report("native pickers: Open gives a handle, Save writes back in place, Save As and Open Recent use real files"));
