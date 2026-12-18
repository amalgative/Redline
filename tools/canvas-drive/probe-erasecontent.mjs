/**
 * PROBE — Erase Content (`Feature_list.md:340`), driven, with a text oracle.
 *
 * ## ⚠⚠ RULE 81, AND THE SECOND-MOST DANGEROUS CONTROL IN THE APP
 *
 * Apply Redactions is the first. This is the second and for the same reason: it
 * rewrites the document's bytes. Its engine has 10 unit tests and **none of them
 * renders anything** — what only this can answer is whether the menu item is
 * reachable, whether the drag reaches a tool, and whether the app hands the
 * ERASED document to its own store.
 *
 * ## ⚠⚠⚠ THE ORACLE IS pdf.js OVER THE APP'S LIVE BYTES, NOT THE NOTICE
 *
 * `probe-redactapply.mjs` paid for this lesson on 2026-09-03: with the engine's
 * result handed back over the ORIGINAL bytes, every one of its 35 panel checks
 * passed while nothing had left the file. A sentence reading *"Erased 6
 * characters"* is a claim by the thing under test. **`PAGE 1` leaving a pdf.js
 * text extraction of the bytes the store is holding is not.**
 *
 * ⚠ pdf.js rather than a byte scan: `sample.pdf` writes its text as HEX glyph
 * codes, so a byte-level search cannot see `PAGE 1` even before the erase — a
 * clean report either way, which is a vacuous oracle.
 *
 * ## ⚠⚠ THE CONTROL IS A STATE, NOT AN UNBUILT FEATURE (rules 48/59)
 *
 * "Undo Erase Content" is disabled *until something has been erased* — a
 * condition this probe creates and then clears, and one no future feature can
 * retire. A probe that leaned on a permanently disabled row would go green for
 * ever the day the row was deleted.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-erasecontent.mjs
 */
import { menuRowDisabled, open } from "./drive.mjs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";

const d = await open();
const page = d.page;

/** The text of every page, read from bytes. */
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
const liveBytes = () =>
  page.evaluate(async () => {
    const { docRegistry } = await import("/src/engine/documents/registry.ts");
    const { useDocumentsStore } = await import("/src/state/documentsStore.ts");
    const id = useDocumentsStore.getState().getActive()?.id;
    const rt = id ? docRegistry.get(id) : undefined;
    return rt ? Array.from(new Uint8Array(rt.pdfBytes)) : null;
  });

const activeTool = () =>
  page.evaluate(async () => {
    const { useSceneStore } = await import("/src/state/sceneStore.ts");
    return useSceneStore.getState().activeTool;
  });

/**
 * Open a top-level menu and walk down it.
 *
 * ⚠⚠ Copied from `probe-watermark.mjs`, whose first three runs each died on a
 * different accessible-name surprise and NONE of them a product fault: a parent
 * row's name carries its chevron (`"PDF Content ▸"`), a leaf's carries its
 * shortcut, and **a parent must be HOVERED — clicking one toggles it shut**.
 */
async function menu(top, ...items) {
  await page.getByRole("button", { name: top, exact: true }).click();
  for (let i = 0; i < items.length; i++) {
    const row = page.getByRole("menuitem", { name: new RegExp(`^${items[i]}\\s*(▸)?(\\s+\\S+)?$`) }).first();
    if (i < items.length - 1) await row.hover();
    else await row.click();
  }
}

/** A row inside the open menu, without clicking it. */
async function row(label) {
  const el = page.getByRole("menuitem", { name: new RegExp(`^${label}`) }).first();
  return (await el.count()) > 0 ? el : null;
}

/**
 * ⚠⚠⚠ **A DISABLED MENU ROW CARRIES A CLASS, NOT THE `disabled` ATTRIBUTE.**
 * `MenuRow` renders `<button className={"menu-item" + (item.disabled ? " disabled" : "")}>`
 * and never sets the property, so **`locator.isDisabled()` is `false` for every
 * row in this menu bar** — including ones the app correctly refuses to run.
 *
 * ▶ Measured on this probe's first run, 22 checks in: the "disabled before any
 * erase" check FAILED and the "enabled after an erase" check PASSED — the
 * second one vacuously, since `!isDisabled()` is true of every row there is.
 * ⚠ Read naively that is a report of a broken product. `MenuBar`'s `run()` does
 * check `item.disabled` and returns without acting, which is why the
 * behavioural check below is here as well as the class one: a class is what the
 * user SEES, and the click is what they GET.
 */
/* ⚠ Moved to `drive.mjs` as `menuRowDisabled` on 2026-09-13, after two later probes
   repeated the trap this comment documents. Aliased so the calls below read the same. */
const rowDisabled = menuRowDisabled;

/* ── 1 · the oracle can see the word BEFORE anything happens ──────────────── */

/**
 * ⚠ Read first, deliberately. "PAGE 1 is gone" means nothing if it was never
 * there, and that is the exact shape of a vacuous oracle.
 */
const before = await pageText(await liveBytes());
d.check((before[0] ?? "").includes("PAGE 1"), `THE ORACLE SEES IT FIRST — page 1 reads ${JSON.stringify(before[0] ?? "")}`);

/* ── 2 · the door, and the control ────────────────────────────────────────── */

await page.getByRole("button", { name: "Edit", exact: true }).click();
await page.waitForTimeout(200);
const parent = await row("PDF Content");
d.check(parent !== null, "Edit offers a PDF Content submenu (§338)");
if (parent) await parent.hover();
await page.waitForTimeout(250);

const eraseRow = await row("Erase Content");
d.check(eraseRow !== null, "…containing Erase Content");
const undoRow = await row("Undo Erase Content");
d.check(undoRow !== null, "…and its named undo");
/*
 * ⚠⚠ THE CONTROL. Disabled because nothing has been erased — a STATE. Step 7
 * proves the same row enables, so neither half can be satisfied by a row that
 * is simply always dead.
 */
d.check(undoRow !== null && (await rowDisabled(undoRow)), "⚠ THE CONTROL — Undo Erase is DISABLED before any erase");

/**
 * ⚠⚠ And it does nothing when clicked, which is the half a class cannot prove.
 * `run()` returns before `setOpen(null)` on a disabled row, so the menu staying
 * OPEN is itself the evidence that the click was refused.
 */
if (undoRow) await undoRow.click({ force: true });
await page.waitForTimeout(300);
d.check(
  (await page.evaluate(() => document.querySelector(".menubar-notice")?.textContent?.trim() ?? "")) === "",
  "…and clicking it does nothing at all — no notice, nothing restored",
);

/**
 * ⚠ It is a TOOL, not a dialog, and the label must not promise otherwise — an
 * ellipsis on a row that arms a drag tells the user a dialog is coming.
 *
 * ⚠⚠ Asserted as an EQUALITY rather than as "no ellipsis". The absence form
 * passes on an empty read, and `probeAssertionShape.test.ts` is right to flag
 * it: `innerText()` of a row that rendered nothing is `""`, which contains no
 * ellipsis either.
 */
const eraseLabel = eraseRow ? (await eraseRow.innerText()).trim() : "";
d.check(eraseLabel === "Erase Content", `the row reads exactly "Erase Content" — a tool, not a dialog (${JSON.stringify(eraseLabel)})`);

/* ── 3 · clicking it arms the region tool ─────────────────────────────────── */

if (eraseRow) await eraseRow.click();
await page.waitForTimeout(300);
d.check((await activeTool()) === "eraseregion", `the menu item ARMS the tool (activeTool = ${await activeTool()})`);

/* ── 4 · the drag, over the same region probe-redactapply erases ──────────── */

await d.dragCanonical(120, 380, 380, 440);

/**
 * ⚠ Waited for by CONTENT. A fixed delay long enough to be safe on a slow
 * machine is one that hides a hang on a fast one — `probe-scanskew.mjs`'s rule.
 */
let notice = "";
for (let i = 0; i < 60; i++) {
  notice = await page.evaluate(() => document.querySelector(".menubar-notice")?.textContent?.trim() ?? "");
  if (notice && !/Erasing…/.test(notice)) break;
  await page.waitForTimeout(500);
}
d.check(notice.length > 0, `a report arrived (${JSON.stringify(notice)})`);
d.check(!/Erasing…/.test(notice), "…and it is the ANSWER, not the in-progress message");
d.check(/^Erased .*\d/.test(notice), `⚠ the report carries COUNTS (${JSON.stringify(notice)})`);
d.check(!/Nothing was under/.test(notice), "…and the drag landed on content — an empty region has its own sentence");

/**
 * ⚠⚠ The tool disarms itself. Left armed, a second drag would start against
 * bytes already being replaced and write its result over the first erase.
 */
d.check((await activeTool()) === "select", `the tool reverts to Select (activeTool = ${await activeTool()})`);

/* ── 5 · ⚠⚠⚠ THE ORACLE ───────────────────────────────────────────────────── */

const after = await pageText(await liveBytes());
d.check(!(after[0] ?? "").includes("PAGE 1"), `⚠⚠⚠ THE ORACLE — the erased text is GONE from the app's own bytes (${JSON.stringify(after[0] ?? "")})`);
/*
 * ⚠ The rest of the sheet is the control that separates an erase from a wipe.
 * `removePaths` over-covers on purpose, so "everything went" is a real possible
 * outcome and would otherwise pass the check above.
 */
d.check((after[0] ?? "").length > 0, "…and the rest of page 1 survives — an erase is not a wipe");
d.check((after[1] ?? "") === (before[1] ?? ""), "…and page 2 is untouched, character for character");

/* ── 6 · ⚠⚠ IT DID NOT TAKE THE MARKUPS ───────────────────────────────────── */

/**
 * ⚠⚠ `Feature_list.md:340` scopes this to text, vectors and images. This is the
 * one behaviour that separates Erase Content from Apply Redactions in the UI,
 * and a build that shared redaction's annotation pass would still print the
 * sentence above.
 */
const rows = await d.countRows();
d.check(rows === 0, `the scene is untouched — no markup was added or taken (${rows} rows)`);

/* ── 7 · the undo names what it will put back, and does ───────────────────── */

await page.getByRole("button", { name: "Edit", exact: true }).click();
await page.waitForTimeout(200);
const parent2 = await row("PDF Content");
if (parent2) await parent2.hover();
await page.waitForTimeout(250);

const undo2 = await row("Undo Erase");
d.check(undo2 !== null, "the undo row is still there after an erase");
d.check(undo2 !== null && !(await rowDisabled(undo2)), "⚠ THE CONTROL, OTHER WAY — it is ENABLED once something has been erased");
/*
 * ⚠ The label names WHAT it will put back. "Undo Erase Content" over an erase
 * three minutes ago is a promise the user cannot check; the sentence the erase
 * reported is one they can.
 */
const undoLabel = undo2 ? (await undo2.innerText()).trim() : "";
d.check(/Erased .*\d/.test(undoLabel), `…and it NAMES what it will restore (${JSON.stringify(undoLabel)})`);

if (undo2) await undo2.click();
await page.waitForTimeout(1200);

const restored = await pageText(await liveBytes());
d.check(
  (restored[0] ?? "").includes("PAGE 1"),
  `⚠⚠ THE SECOND ORACLE — the undo put the text back (${JSON.stringify(restored[0] ?? "")})`,
);
d.check((restored[0] ?? "") === (before[0] ?? ""), "…and page 1 reads exactly as it did before the erase");

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("Erase Content — the drag erases, the store holds it, the undo puts it back"));
