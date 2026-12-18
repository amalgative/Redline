/**
 * PROBE — §179 **Apply Redactions**, driven.
 *
 * ⚠⚠ **RULE 81: no UI ships without a probe in the same commit**, and this is
 * the most dangerous control in the app — the one that rewrites the document's
 * bytes and cannot be undone. The engine underneath has 13 unit and fixture
 * tests; **none of them renders anything**. What only this can answer is whether
 * the button is visible, on top, clickable, and whether pressing it does what
 * its own label says.
 *
 * ⚠ `ui/classNames.test.ts` proves a class RESOLVES. It cannot prove a control
 * is reachable by a pointer — a class can resolve to a rule that positions it
 * off screen — so the checks below read COMPUTED values and `elementFromPoint`
 * rather than asserting a class is present.
 *
 * ⚠⚠ **THE CONTROL IS A STATE, NOT AN UNBUILT FEATURE** (rules 48/59). Apply is
 * disabled *while nothing is marked*, which is a condition this probe can create
 * at will and which no future feature can retire. The previous version of this
 * panel offered the opposite — a permanently disabled row — and that is exactly
 * the shape those rules exist to stop a probe depending on.
 *
 *   node tools/canvas-drive/probe-redactapply.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

/**
 * ⚠⚠⚠ **WHY THERE IS A TEXT ORACLE IN A UI PROBE AT ALL — MEASURED 2026-09-03.**
 * Until this was added, every one of this probe's 35 checks was about what the
 * PANEL SAYS. With `applyRedactions`'s result handed back over the ORIGINAL
 * bytes — the genuine report, an unchanged document — **the probe passed 35/35**:
 * the panel reported *"Redacted 1 page"*, the queue cleared, the Menu Bar
 * behaved, and not one word had left the file.
 *
 * ⚠⚠ **That is the shape the whole 2026-09-02 session was about**, one level up:
 * *the report said it removed things and nothing was removed.* And the handoff
 * had been leaning on this file — *"`probe-redactapply.mjs` is the only thing
 * that drives Apply Redactions through the live app. It passes."*
 *
 * ⚠ **pdf.js, not `deepText`.** `sample.pdf` writes its text as HEX glyph codes,
 * so a byte-and-dict scanner cannot see "PAGE 1" even BEFORE a redaction — it
 * reports a clean document either way, which is a vacuous oracle. The orphaned
 * -object question `deepText` exists for is covered by
 * `applyRedactions.fixture.test.ts`; what is missing HERE, and only here, is
 * whether the app hands the REDACTED document to its own store.
 */
async function pageText(bytes) {
  const doc = await pdfjs.getDocument({ data: Uint8Array.from(bytes) }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    out.push(tc.items.map((it) => it.str ?? "").join(""));
  }
  await doc.loadingTask.destroy();
  return out;
}

/** The bytes the APP is holding for the active document, right now. */
const liveBytes = (page) =>
  page.evaluate(async () => {
    const { docRegistry } = await import("/src/engine/documents/registry.ts");
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const id = useDocumentsStore.getState().getActive()?.id;
    const rt = id ? docRegistry.get(id) : undefined;
    return rt ? Array.from(new Uint8Array(rt.pdfBytes)) : null;
  });

const d = await open();

/** The Apply button, wherever the panel puts it. */
const applyBtn = () => d.page.getByRole("button", { name: /^Apply(\s*\(\d+\))?…$/ }).first();

d.check(await d.openPanel("Redaction"), "the Redaction panel opened");

/* ── the permanent warning, actually on screen ───────────────────────────── */

const note = d.page.locator("p.pnl-note").filter({ hasText: /Apply/ }).first();
d.check((await note.count()) > 0, "the panel carries its warning paragraph");
const noteText = await note.innerText().catch(() => "");
d.check(/stays in the file|does not remove it/i.test(noteText), `the warning says a mark does not remove content — got ${JSON.stringify(noteText)}`);
d.check(/Apply/.test(noteText), "…and names Apply as the thing that does");
/*
 * ⚠⚠ It used to end "applying … isn't built yet". If that sentence is still
 * here the panel is lying to the user in the one place it must not.
 */
d.check(!/isn't built|is not built|not built yet/i.test(noteText), "the warning no longer claims applying is unbuilt");

const noteStyle = await note.evaluate((el) => {
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return { display: cs.display, visibility: cs.visibility, color: cs.color, w: r.width, h: r.height };
});
d.check(noteStyle.display !== "none" && noteStyle.visibility !== "hidden", "the warning is not hidden by CSS");
d.check(noteStyle.w > 40 && noteStyle.h > 8, `the warning has real size (${Math.round(noteStyle.w)}×${Math.round(noteStyle.h)})`);
d.check(/rgb/.test(noteStyle.color), `the warning has a resolved colour (${noteStyle.color})`);

/* ── THE CONTROL: disabled while nothing is marked ───────────────────────── */

d.check((await applyBtn().count()) > 0, "the Apply Redactions button is in the DOM");
d.check(await applyBtn().isDisabled(), "⚠ THE CONTROL — Apply is DISABLED while nothing is marked");

/* ── mark something ──────────────────────────────────────────────────────── */

const armed = await d.arm("Rectangle Redact", { group: /^Markup|^Annotate|^Tools/ });
d.check(armed, "the redaction tool armed");

await d.dragCanonical(120, 380, 380, 440);
await d.page.waitForTimeout(900);

/**
 * ⚠ Read BEFORE the apply, so the oracle is proved able to see the word at all.
 * A check that "PAGE 1" is gone means nothing if it was never there — and on
 * this fixture the byte-level oracle genuinely cannot see it.
 */
const textBefore = await pageText(await liveBytes(d.page));
d.check(
  (textBefore[0] ?? "").includes("PAGE 1"),
  `THE ORACLE SEES IT FIRST — page 1 reads ${JSON.stringify(textBefore[0] ?? "")}`,
);

const count = await d.page.locator("span.pnl-count").first().innerText().catch(() => "0");
d.check(count.trim() === "1", `the panel's queue shows the mark (count = ${count.trim()})`);
d.check(!(await applyBtn().isDisabled()), "Apply is ENABLED once something is marked");

/*
 * ⚠⚠ Reachability, not just presence. A control can resolve every class, have a
 * real size, and still sit under something — which no unit test can see.
 */
const onTop = await applyBtn().evaluate((el) => {
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return hit === el || el.contains(hit);
});
d.check(onTop, "the Apply button is what a click at its own centre would reach");

/* ── it asks first, and Cancel really cancels ────────────────────────────── */

await applyBtn().click();
await d.page.waitForTimeout(500);

const warn = d.page.locator(".pnl-note--warn").first();
d.check((await warn.count()) > 0, "pressing Apply asks for confirmation rather than acting");
const warnText = await warn.innerText().catch(() => "");
d.check(/cannot be undone/i.test(warnText), `the confirmation says it cannot be undone — got ${JSON.stringify(warnText)}`);

/*
 * ⚠⚠ **A PROBE MUST SURVIVE THE DEFECT IT HUNTS — and the first version of this
 * one did not.** Run against a panel that applies immediately, there is no
 * Cancel button, and an unguarded `click()` waits 30 s and throws a stack trace:
 * **0 checks reported, the run dead, and nothing saying "there was no
 * confirmation step".** That is rule 81's own recorded lesson, reproduced here
 * before it was read. Every interaction below is guarded on presence so a
 * missing control is REPORTED rather than fatal.
 */
const cancel = d.page.getByRole("button", { name: /^Cancel$/ }).first();
const hasCancel = (await cancel.count()) > 0;
d.check(hasCancel, "the confirmation offers a way out");
if (hasCancel) {
  await cancel.click();
  await d.page.waitForTimeout(500);
}
/*
 * ⚠ THE CONTROL FOR THE CONTROL: a Cancel that silently applied anyway would
 * pass every check above. The mark must still be queued.
 */
const afterCancel = await d.page.locator("span.pnl-count").first().innerText().catch(() => "");
d.check(afterCancel.trim() === "1", `Cancel changed nothing — the mark is still queued (${afterCancel.trim()})`);
d.check((await d.page.locator(".pnl-note--warn").count()) === 0, "…and the confirmation closed");

/* ── apply for real ──────────────────────────────────────────────────────── */

if (!(await applyBtn().isDisabled())) await applyBtn().click();
await d.page.waitForTimeout(400);
const purge = d.page.getByRole("button", { name: /^Purge now$/ }).first();
const hasPurge = (await purge.count()) > 0;
d.check(hasPurge, "the confirmation offers Purge now");
if (hasPurge) await purge.click();

/* ⚠ `replaceDocumentBytes` reloads the renderer off the new bytes — this is not
   instant, and a probe that reads the panel too early sees the pre-apply state
   and reports a working feature as broken. */
await d.page.waitForTimeout(6000);

const body = await d.text();
const reportLine = (body.match(/Redacted [^\n]{0,80}/i) ?? ["(none found)"])[0];
d.check(/Redacted \d+ page/i.test(body), `the panel reports what it did — ${JSON.stringify(reportLine)}`);
/* ⚠ The first version logged `body.slice(0, 0)`, which is always the empty
   string, so a PASSING check printed "no report line". A message that
   contradicts its own verdict is how a real failure gets read as noise. */
d.check(/Save the document/i.test(body), "…and says the change still has to be saved");

/*
 * ⚠⚠ The mark is SPENT: its page was applied, so it leaves the queue. A mark
 * that stayed would tell the user there is still work outstanding when there is
 * not — and one that vanished on a REFUSED page would do the opposite, which is
 * why the panel keys this on the page's outcome rather than on success.
 */
const afterApply = await d.page.locator("span.pnl-count").first().innerText().catch(() => "");
d.check(afterApply.trim() === "0", `the applied mark left the queue (count = ${afterApply.trim()})`);
d.check(await applyBtn().isDisabled(), "…and Apply is disabled again, the queue being empty");

/*
 * ⚠⚠⚠ **AND THE DOCUMENT THE APP NOW HOLDS HAS ACTUALLY LOST THE WORDS.** Every
 * check above this line passes against a build that reports a redaction and
 * changes nothing — measured, 35/35. This is the one that does not.
 */
const textAfter = await pageText(await liveBytes(d.page));
d.check(
  !(textAfter[0] ?? "").includes("PAGE 1"),
  `⚠⚠ the marked words are GONE from the document the app is holding — page 1 now reads ${JSON.stringify(textAfter[0] ?? "")}`,
);
/**
 * ⚠⚠ **TWO CONTROLS, because "the words are gone" is also true of a blank
 * document and of a broken one.** The first keeps the mark honest about its own
 * page; the second keeps it off every other page — over-redaction is the failure
 * rule 2 does not licence, and it would otherwise read as a clean pass.
 *
 * ⚠ **Each was proved able to fail, and they were proved DIFFERENTLY, which is
 * recorded rather than smoothed over.** The cross-page one dies to a UI mutant
 * that applies each mark to every page: *"page 2 … ('Sheet A-02 11×8.5')"*. The
 * blanket-wipe one could not be settled that way — widening the mark to the whole
 * sheet leaves a page with no content, and the probe then CRASHES in a later
 * `dragCanonical` before `report()` ever runs, so the kill is real but silent.
 * It was settled at engine level instead: a mark of 5000×5000 on page 0 leaves
 * `getTextContent` returning **""**, so the check fails. *A guard whose failure
 * mode is a crash cannot be told from a timeout* — said here so the next reader
 * does not mistake that crash for a broken harness.
 */
d.check(
  (textAfter[0] ?? "").includes("Sheet A-01"),
  "…and the text OUTSIDE the mark on that page survived — not a blanket wipe",
);
d.check(
  (textAfter[1] ?? "").includes("PAGE 2"),
  `…and page 2 is untouched — the mark did not reach another sheet (${JSON.stringify(textAfter[1] ?? "")})`,
);

/* ⚠ The warning must SURVIVE the apply — it is about marks in general, not about
   this document's state, and a panel that dropped it after one apply would tell
   the next user a mark removes content. */
d.check((await d.page.locator("p.pnl-note").filter({ hasText: /Apply/ }).count()) > 0, "the permanent warning is still on screen after applying");

/* ── the Menu Bar path ───────────────────────────────────────────────────── */

/*
 * ⚠⚠ **A FOURTH SURFACE THAT MUST AGREE WITH THE OTHER THREE.** Document ▸ Apply
 * Redactions reveals the panel and ASKS; it must never apply on its own, or the
 * most destructive action in the app would have two implementations and one
 * confirmation. Driven rather than read: the menu item existing proves nothing
 * about what it does.
 */
await d.page.waitForTimeout(500);
const armed2 = await d.arm("Rectangle Redact", { group: /^Markup|^Annotate|^Tools/ });
d.check(armed2, "the redaction tool armed again for the Menu Bar case");
await d.dragCanonical(120, 300, 380, 350);
await d.page.waitForTimeout(900);
d.check(
  (await d.page.locator("span.pnl-count").first().innerText().catch(() => "")).trim() === "1",
  "a second mark is queued, so the Menu Bar item has something to act on",
);

/*
 * ⚠ Driven the way `drive.mjs`'s own `arm()` drives the Tools menu — there is no
 * `d.menu()` helper, and the first version of this block called one, which would
 * have thrown rather than reported. *A helper you remember is not a helper that
 * exists.*
 */
async function chooseMenu(top, label) {
  await d.page.getByRole("button", { name: top, exact: true }).click();
  await d.page.waitForTimeout(300);
  const item = d.page.getByRole("menuitem", { name: label }).first();
  if (!(await item.count())) {
    await d.page.keyboard.press("Escape");
    return false;
  }
  await item.click();
  await d.page.waitForTimeout(600);
  return true;
}

const chose = await chooseMenu("Document", /^Apply Redactions/);
d.check(chose, "Document ▸ Apply Redactions resolved in the Menu Bar");
await d.page.waitForTimeout(900);

const warn2 = d.page.locator(".pnl-note--warn").first();
d.check((await warn2.count()) > 0, "…and it ASKS through the panel rather than applying");
/* ⚠ THE CONTROL: it must not have applied. The mark is still queued. */
d.check(
  (await d.page.locator("span.pnl-count").first().innerText().catch(() => "")).trim() === "1",
  "⚠ the Menu Bar item did NOT apply on its own — the mark is still queued",
);

const cancel2 = d.page.getByRole("button", { name: /^Cancel$/ }).first();
if ((await cancel2.count()) > 0) await cancel2.click();

/* ── the SAVE path, which is where rule 46 lives ─────────────────────────── */

/*
 * ⚠⚠⚠ **APPLY CHANGES THE DOCUMENT IN MEMORY; THE USER STILL HAS TO SAVE IT —
 * AND RULE 46 IS THREE BROWSER-BUILD BRANCHES THAT `return` WITHOUT DOING
 * ANYTHING**, where a save looked exactly like a cancel. If that happened here
 * the user would redact, "save", and keep the original file with the words in
 * it, having been told the redaction succeeded. **Nothing else in this repo
 * tests that path after an Apply.**
 *
 * ⚠ The sink intercepts the `<a download>` the browser build uses, which is the
 * same shim `probe-spellcheck.mjs` installs for its exports.
 */
await d.page.evaluate(() => {
  window.__files = [];
  const realCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => { window.__pending = blob; return realCreate(blob); };
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download && window.__pending) {
      const blob = window.__pending;
      window.__pending = null;
      // ⚠ The BYTES, not just the size — see the check at the end of this file.
      window.__files.push(
        blob.arrayBuffer().then((buf) => {
          const b = new Uint8Array(buf);
          let s = "";
          for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
          return { name: this.download, type: blob.type, size: blob.size, b64: btoa(s) };
        }),
      );
      return;
    }
    return realClick.apply(this, arguments);
  };
});

d.check(await chooseMenu("File", /^Save As/), "File ▸ Save As… resolved");
await d.page.waitForTimeout(4000);

const saved = await d.page.evaluate(async () => (await Promise.all(window.__files ?? [])).map((f) => ({ ...f })));
d.check(saved.length > 0, `the save path produced a file (${saved.length} captured)`);
const pdf = saved.find((f) => /\.pdf$/i.test(f.name ?? ""));
d.check(!!pdf, `…and it is a PDF (${JSON.stringify(saved.map((f) => f.name))})`);
/*
 * ⚠ A size FLOOR is a weak oracle (rule 35: PNG size scaled with pixel count,
 * not content) — but here it separates the failure this is actually hunting: a
 * browser branch that returns without writing produces NOTHING, not something
 * small. The claim is "a save happened at all", and that is what it can support.
 */
d.check((pdf?.size ?? 0) > 1000, `…and it has real bytes (${pdf?.size ?? 0})`);

/* ─────────────────────────────────────────────────────────────────────────
 * ⚠⚠⚠ AND THE WORDS ARE GONE FROM THE FILE THAT WAS WRITTEN
 *
 * Everything above proves the purge happened to the document THE APP IS
 * HOLDING, and that a save produced a file of a plausible size. **Neither is
 * the promise.** The promise is that the bytes on disk no longer contain the
 * words — and a size floor cannot tell a redacted file from the original,
 * which is within a few hundred bytes of it.
 *
 * ⚠ Reported by the owner 2026-09-08: he applied redactions, saved, and the
 * delivered file had **every word intact, no black boxes, and zero markups** —
 * the marks spent for a redaction that never reached the file. This is the
 * check that would have caught that, and it did not exist.
 * ───────────────────────────────────────────────────────────────────────── */
if (pdf?.b64) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { createRequire } = await import("node:module");
  pdfjs.GlobalWorkerOptions.workerSrc = createRequire(import.meta.url).resolve(
    "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
  );
  const bytes = Buffer.from(pdf.b64, "base64");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
  const tc = await (await doc.getPage(1)).getTextContent();
  const text = tc.items.map((i) => i.str).join(" ").replace(/\s+/g, " ");
  /**
   * ⚠⚠ **THE LITERAL, deliberately, and not a shared constant.**
   * `probeAssertionShape.test.ts` scans these probes for assertions that can
   * pass without their subject and keys its REGISTER on **the string literal
   * inside `.includes(`**. Hoisting "PAGE 1" into a `REDACTED_WORDS` array —
   * which is what I did first, to stop the two checks drifting — made this
   * absence assertion INVISIBLE to that scanner and rotted the register entry
   * for the one above it. **Tidier, and less covered.**
   * ▶ Two literals, both flagged, both registered with their own note. The
   * duplication is the price of being seen, and the two sit in one file.
   */
  d.check(
    !text.includes("PAGE 1"),
    `⚠⚠ THE SAVED FILE NO LONGER CONTAINS THE REDACTED WORD (page 1 reads ${JSON.stringify(text.trim())})`,
  );
  /**
   * ⚠⚠ A control, because "the words are gone" is also true of a blank page, a
   * truncated file, or a save that wrote nothing readable. It names the text
   * that was NOT covered rather than a length threshold — my first version used
   * `length > 20` and failed on a page that legitimately has 17 characters left,
   * which is a control reporting a defect that is not there.
   */
  d.check(
    text.includes("Sheet A-01"),
    `…and the text OUTSIDE the mark survived in the file — not a blank page (${JSON.stringify(text.trim())})`,
  );
}

process.exit(await d.report("§179 Apply Redactions — the panel, the Menu Bar, the confirmation, the purge and the SAVE"));
