/**
 * PROBE — in a real BROWSER, a desktop-only IPC call says "needs the desktop app"
 * rather than throwing Tauri's raw TypeError.
 *
 * ⚠⚠ **RULE 81: no UI ships without a probe in the same commit.** On 2026-09-14 an
 * inventory for the web preview found paths a browser user or the AI could reach
 * that ended in an unguarded `invoke`/`tempDir`, where `@tauri-apps/api`
 * dereferences `window.__TAURI_INTERNALS__` and throws *"Cannot read properties of
 * undefined (reading 'invoke')"*. The file chooser shows that text verbatim.
 *
 * ## ⚠⚠ WHY A BROWSER, WHEN `ipc/tauriGuard.test.ts` ALREADY GUARDS IT
 *
 * That test is a STATIC census of source shapes, run under Node, where there is no
 * `window` at all. It cannot see what the bundled `@tauri-apps/api` actually does
 * in a page. This drives the calls in the dev server's Chromium, where the raw
 * TypeError was the real behaviour — a different instrument, pointed at the
 * runtime rather than the source.
 *
 * ⚠ The control: `readPdfBytes` has a browser FALLBACK (fetch), so it must NOT
 * reject with the desktop sentence — otherwise a guard that refused everything
 * would pass every check below.
 *
 *   node tools/canvas-drive/probe-desktoponly.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

const results = await page.evaluate(async () => {
  const cmd = await import("/src/ipc/commands.ts");
  const { chooserFs } = await import("/src/ipc/chooserFs.ts");
  const { spoolComposedFiles } = await import("/src/engine/print/printRun.ts");
  const outcome = async (fn) => {
    try {
      await fn();
      return { ok: true };
    } catch (e) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  };
  return {
    hasTauri: cmd.hasTauri(),
    readFileBytes: await outcome(() => cmd.readFileBytes("/nowhere/a.pdf")),
    makeDir: await outcome(() => chooserFs.makeDir("/nowhere/new")),
    rename: await outcome(() => chooserFs.rename("/nowhere/a", "/nowhere/b")),
    remove: await outcome(() => chooserFs.remove("/nowhere/a")),
    createFile: await outcome(() => chooserFs.createFile("/nowhere/a.txt")),
    batchSpool: await outcome(() => spoolComposedFiles([{ name: "a.pdf", bytes: new Uint8Array([37]) }], "Office", {})),
    /* the control — a call that HAS a browser fallback */
    readPdfBytes: await outcome(() => cmd.readPdfBytes("/fixtures/sample.pdf")),
  };
});

d.check(results.hasTauri === false, `this is a browser, not the desktop shell — hasTauri() is ${results.hasTauri}`);

const RAW = /reading 'invoke'|__TAURI_INTERNALS__|Cannot read properties of undefined/;
for (const key of ["readFileBytes", "makeDir", "rename", "remove", "createFile", "batchSpool"]) {
  const r = results[key];
  d.check(r.ok === false, `${key} is REFUSED in a browser`);
  d.check(!RAW.test(r.message ?? ""), `${key} does not surface Tauri's raw TypeError — got: ${JSON.stringify(r.message)}`);
  d.check(/needs the desktop app\.$/.test(r.message ?? ""), `${key} says it needs the desktop app — got: ${JSON.stringify(r.message)}`);
}

/* ⚠ POSITIVE, not "the message lacks the sentence": an absence check passes on an
   empty subject too (probeAssertionShape.test.ts flagged the first version). The
   fallback must actually SUCCEED — a guard that refused everything cannot. */
/* ⚠⚠ **`/fixtures/sample.pdf`, NEVER a bare `sample.pdf`.** This control asked for
   `sample.pdf` until 2026-09-16 and PASSED ONCE, on a 2026-09-14 Mac checkout that
   still had a stale `public/sample.pdf` — untracked, and hidden from `git status`
   by `.gitignore`'s `public/*.pdf`. `dc3e8fa` (2026-08-18) moved every fixture out
   of `public/` because 158 MB of client drawings were being bundled into every
   build. On any clean tree Vite answers `/sample.pdf` with its own `index.html`,
   `looksLikePdf` correctly refuses it, and the control reported the PRODUCT broken.
   ▶ `fixtures/sample.pdf` is TRACKED and in HEAD (verified), and Vite serves the
   project root in dev, so a fresh clone has it. **Do not fix this by putting a PDF
   back in `public/` — that is the 158 MB `dc3e8fa` removed.** */
d.check(
  results.readPdfBytes.ok === true,
  `THE CONTROL — readPdfBytes has a browser fallback and SUCCEEDS (${JSON.stringify(results.readPdfBytes)})`,
);

process.exit(await d.report("desktop-only IPC calls refuse in words, never with Tauri's raw TypeError"));
