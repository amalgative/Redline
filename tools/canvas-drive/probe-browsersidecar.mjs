/**
 * PROBE — in a browser, saved markups and PDF copies live in IndexedDB, and any
 * left in `localStorage` are MOVED there at startup, never dropped.
 *
 * ⚠⚠ **RULE 81.** 2026-09-14, web preview: `amedEmbedPdf` stored a whole PDF as
 * base64 in `localStorage` per path and nothing removed it; once the ~5-10 MB
 * quota filled, settings, profiles, Open Recent and the session silently stopped
 * saving. `src/ipc/browserSidecar.ts` moved both entry kinds to IndexedDB.
 *
 * ## What this can see that `browserSidecar.test.ts` cannot
 *
 * The unit test drives the migration against fakes in Node, which has no
 * IndexedDB. This drives the REAL one in Chromium: the startup move after a
 * reload, the wrappers `App.tsx` calls, and the database itself read back
 * independently of the module that wrote it.
 *
 * ⚠ The control: `amalgative-settings` must still be in `localStorage` — a
 * "fix" that cleared all of `localStorage` would pass every sidecar check.
 *
 *   node tools/canvas-drive/probe-browsersidecar.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

const SEEDED_PDF = "amed-pdf:/probe/seeded.pdf";
const SEEDED_DOC = "amed-doc:/probe/seeded.amed";
const PDF_VALUE = "JVBERi0xLjcKJ-probe-seeded-" + Date.now();
const DOC_VALUE = JSON.stringify({ probe: "seeded markups", at: Date.now() });

/** Read a key straight from IndexedDB — NOT through browserSidecar.ts, so the module cannot vouch for itself. */
const idbGet = (key) =>
  page.evaluate(
    (k) =>
      new Promise((resolve) => {
        const req = indexedDB.open("amalgative-redline");
        req.onerror = () => resolve({ error: String(req.error) });
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("sidecar")) return resolve({ missingStore: true });
          const g = db.transaction("sidecar", "readonly").objectStore("sidecar").get(k);
          /* ⚠ CLOSED after reading: an open connection left here would itself block
             the version-change check in section 3 and fail it for the probe's reason. */
          g.onsuccess = () => {
            resolve({ value: g.result ?? null });
            db.close();
          };
          g.onerror = () => {
            resolve({ error: String(g.error) });
            db.close();
          };
        };
      }),
    key,
  );

/* ── 1. the startup move ─────────────────────────────────────────────────── */

await page.evaluate(
  ([a, av, b, bv]) => {
    localStorage.setItem(a, av);
    localStorage.setItem(b, bv);
    localStorage.setItem("amalgative-settings", localStorage.getItem("amalgative-settings") ?? "{}");
  },
  [SEEDED_PDF, PDF_VALUE, SEEDED_DOC, DOC_VALUE],
);
d.check(
  (await page.evaluate((k) => localStorage.getItem(k), SEEDED_PDF)) === PDF_VALUE,
  "fixture: an old-style PDF copy is in localStorage before the reload",
);

await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);

const after = await page.evaluate(
  ([a, b]) => ({
    pdf: localStorage.getItem(a),
    doc: localStorage.getItem(b),
    settings: localStorage.getItem("amalgative-settings"),
    sidecarKeys: Object.keys(localStorage).filter((k) => k.startsWith("amed-pdf:") || k.startsWith("amed-doc:")),
  }),
  [SEEDED_PDF, SEEDED_DOC],
);
const movedPdf = await idbGet(SEEDED_PDF);
const movedDoc = await idbGet(SEEDED_DOC);

d.check(movedPdf.value === PDF_VALUE, `⚠⚠⚠ the PDF copy ARRIVED in IndexedDB intact after the reload — got ${JSON.stringify(movedPdf).slice(0, 120)}`);
d.check(movedDoc.value === DOC_VALUE, `⚠⚠⚠ the markups ARRIVED in IndexedDB intact — got ${JSON.stringify(movedDoc).slice(0, 120)}`);
d.check(after.pdf === null && after.doc === null, `…and both were FREED from localStorage — pdf ${JSON.stringify(after.pdf)}, doc ${JSON.stringify(after.doc)}`);
d.check(after.sidecarKeys.length === 0, `no sidecar entry is left in localStorage at all — found ${JSON.stringify(after.sidecarKeys)}`);
d.check(typeof after.settings === "string" && after.settings.length > 0, "THE CONTROL — settings are still in localStorage, untouched");

/* ── 2. the wrappers App.tsx calls ───────────────────────────────────────── */

const roundTrip = await page.evaluate(async () => {
  const c = await import("/src/ipc/commands.ts");
  const path = "/probe/roundtrip.amed";
  const pdf = "JVBERi0-roundtrip-" + Math.random().toString(36).slice(2);
  const doc = JSON.stringify({ markups: [{ id: "m1" }], nonce: Math.random() });
  await c.amedEmbedPdf(path, pdf);
  await c.amedSaveDoc(path, doc);
  return {
    pdfBack: (await c.amedLoadPdf(path)) === pdf,
    docBack: (await c.amedLoadDoc(path)) === doc,
    inLocalStorage: localStorage.getItem("amed-pdf:" + path) !== null || localStorage.getItem("amed-doc:" + path) !== null,
    absent: await c.amedLoadDoc("/probe/never-written.amed"),
    path,
  };
});
d.check(roundTrip.pdfBack, "amedEmbedPdf → amedLoadPdf returns the same PDF copy");
d.check(roundTrip.docBack, "amedSaveDoc → amedLoadDoc returns the same markups");
d.check(roundTrip.inLocalStorage === false, "⚠⚠ neither write touched localStorage");
d.check(roundTrip.absent === null, `a document never saved reads back as null, not "" or undefined — got ${JSON.stringify(roundTrip.absent)}`);
d.check((await idbGet("amed-pdf:" + roundTrip.path)).value !== null, "…and the write is really in IndexedDB, read back without the module");

/* ── 3. a NEWER version in another tab is not blocked by this one ───────── */

/* ⚠⚠ The database went v1 → v2 (a handle store, 2026-09-14). A tab holding an older
   connection that does not give way makes the new build's open wait for ever. This
   page's app has the store open; a SEPARATE connection asks for a HIGHER version.
   A version change reaches every other open connection — the app's included — so
   with `onversionchange` closing it, the upgrade must succeed promptly.
   ⚠ In THIS page, not a second one: the probe's first run tried
   `page.context().newPage()`, which Playwright refuses for a page from
   `browser.newPage()`; a fresh context would have separate storage anyway. */
await page.evaluate(async () => {
  const c = await import("/src/ipc/commands.ts");
  await c.amedLoadDoc("/probe/ensure-open.amed"); // the app's connection is OPEN now
});
const upgrade = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const probe = indexedDB.open("amalgative-redline");
      probe.onsuccess = () => {
        const v = probe.result.version;
        probe.result.close();
        const req = indexedDB.open("amalgative-redline", v + 1);
        const timer = setTimeout(() => resolve({ outcome: "timed out", from: v }), 8000);
        req.onblocked = () => {
          clearTimeout(timer);
          resolve({ outcome: "blocked", from: v });
        };
        req.onsuccess = () => {
          clearTimeout(timer);
          const to = req.result.version;
          req.result.close();
          resolve({ outcome: "upgraded", from: v, to });
        };
        req.onerror = () => resolve({ outcome: String(req.error), from: v });
      };
    }),
);
d.check(upgrade.from >= 2, `fixture: the database is at version 2 or later (${JSON.stringify(upgrade)})`);
d.check(upgrade.outcome === "upgraded", `⚠⚠⚠ a newer version in another tab is NOT blocked by this one — got ${JSON.stringify(upgrade)}`);

process.exit(await d.report("browser markups and PDF copies live in IndexedDB; old localStorage entries move, settings stay"));
