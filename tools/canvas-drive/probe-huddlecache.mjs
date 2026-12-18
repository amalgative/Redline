/**
 * PROBE — Huddle documents kept ACROSS A RESTART (owner, 2026-10-03: "Disk cache, also in the
 * web build"), and Settings ▸ Connections ▸ Collaboration's control for them.
 *
 * What Node cannot show and this does: REAL IndexedDB keeps the copy through a page RELOAD
 * (the restart), the copy comes back byte-identical under its hash, and the Settings control
 * reports it and clears it.
 * ⚠ The store is read DIRECTLY as well as through `diskCopies.ts`, so the module cannot vouch
 * for itself (`probe-browsersidecar.mjs`'s rule).
 *
 *   node tools/canvas-drive/probe-huddlecache.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

/** The copy store, read straight from IndexedDB — counts and one entry's size. */
const raw = (key) =>
  page.evaluate(
    (k) =>
      new Promise((resolve) => {
        const req = indexedDB.open("amalgative-huddle-copies");
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("pdf")) {
            db.close();
            return resolve({ missingStore: true });
          }
          const t = db.transaction(["pdf", "meta"], "readonly");
          const count = t.objectStore("meta").count();
          const one = t.objectStore("pdf").get(k);
          t.oncomplete = () => {
            const v = one.result;
            resolve({ count: count.result, bytes: v ? v.byteLength : null });
            db.close(); // ⚠ closed, or it would block the module's own connection
          };
        };
      }),
    key,
  );

/* ── 1. a copy kept, then the "restart" ──────────────────────────────────── */

const put = await page.evaluate(async () => {
  const m = await import("/src/ui/huddles/diskCopies.ts");
  await m.diskCopies.clear();
  // A distinctive 300 KB "PDF" — content is never parsed here, only kept and returned.
  const pdf = new Uint8Array(300 * 1024);
  for (let i = 0; i < pdf.length; i++) pdf[i] = (i * 31 + 7) & 0xff;
  pdf.set(new TextEncoder().encode("%PDF-1.7 probe"), 0);
  const d = await crypto.subtle.digest("SHA-256", pdf);
  const hash = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { hash, kept: await m.diskCopies.put(hash, pdf), size: pdf.byteLength };
});
d.check(put.kept === true, "a Huddle document's bytes were kept");
const before = await raw(put.hash);
d.check(before.count === 1 && before.bytes === put.size, `…and are IN IndexedDB, read directly (${JSON.stringify(before)})`);

await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);

const afterRaw = await raw(put.hash);
d.check(afterRaw.count === 1 && afterRaw.bytes === put.size, `⚠⚠ after the RELOAD — the restart — the copy is still there (${JSON.stringify(afterRaw)})`);
const back = await page.evaluate(async (hash) => {
  const m = await import("/src/ui/huddles/diskCopies.ts");
  const pdf = await m.diskCopies.get(hash);
  if (!pdf) return { found: false };
  const d = await crypto.subtle.digest("SHA-256", pdf);
  const again = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return { found: true, size: pdf.byteLength, same: again === hash };
}, put.hash);
d.check(back.found && back.same && back.size === put.size, `…and comes back byte-identical under its hash (${JSON.stringify(back)})`);

/* ── 2. Settings ▸ Connections ▸ Collaboration ───────────────────────────── */

await page.getByRole("button", { name: "File", exact: true }).click();
await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: /^Settings/ }).first().click();
await page.waitForTimeout(800);
await page.getByRole("button", { name: "Connections", exact: true }).click();
await page.waitForTimeout(300);
await page.getByRole("tab", { name: "Collaboration" }).click();
await page.waitForTimeout(800);

const box = page.locator('[data-testid="settings-huddle-cache"]');
d.check((await box.count()) === 1 && (await box.isVisible()), "Settings ▸ Connections ▸ Collaboration shows the kept-documents control");
const usage = await page.locator('[data-testid="settings-huddle-cache-usage"]').innerText();
d.check(/^1 · 0\.3 MB$/.test(usage), `…reporting the one copy and its size (${JSON.stringify(usage)})`);
const hint = await box.innerText();
d.check(/stay until you clear them here/.test(hint) && /1 GB/.test(hint), "…and saying plainly that they stay until cleared, up to 1 GB");

const clear = page.locator('[data-testid="settings-huddle-cache-clear"]');
const onTop = await clear.evaluate((el) => {
  const b = el.getBoundingClientRect();
  const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  return t === el || el.contains(t);
});
d.check((await clear.isEnabled()) && onTop, "Clear is enabled and on top");
await clear.click();
await page.waitForTimeout(800);
const usage2 = await page.locator('[data-testid="settings-huddle-cache-usage"]').innerText();
d.check(usage2 === "none", `after Clear the control says none (${JSON.stringify(usage2)})`);
const note = await page.locator('[data-testid="settings-huddle-cache-note"]').innerText();
d.check(/^Cleared\./.test(note), `…and says what it did (${JSON.stringify(note)})`);
const cleared = await raw(put.hash);
d.check(cleared.count === 0 && cleared.bytes === null, `⚠ and IndexedDB itself is empty — read directly (${JSON.stringify(cleared)})`);
d.check(!(await clear.isEnabled()), "…with Clear disabled, as there is nothing left");

process.exit(await d.report("Huddle documents kept across a restart — IndexedDB, and Settings' control"));
