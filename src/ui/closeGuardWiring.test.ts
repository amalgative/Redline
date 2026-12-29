import { test } from "node:test";
import { stripComments } from "../engine/testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Every viewport panel must be created with the GUARDED tab.
 *
 * ⚠⚠ **One of the two was not, and the hole was invisible.** `finishOpen` set
 * `tabComponent: "view"`; `splitView` — which is `View ▸ Layout ▸ New View` —
 * did not, so its pane got dockview's DEFAULT tab, whose ✕ never reaches
 * `closeViewPanel`. Closing the last pane of a document with unsaved markups
 * then destroyed it **in silence**, with the close guard installed and passing
 * its own probe. Measured 2026-08-28 by driving the menu; nothing else found it.
 *
 * ⚠ **Nothing in TypeScript connects a panel to its tab.** `tabComponent` is an
 * optional string, so omitting it compiles, runs, and quietly opts that pane out
 * of the guard. Same shape as `autosaveWiring.test.ts`'s two lists and
 * `panelWiring.test.ts`'s silent whitelists, and pinned the same way: by SOURCE
 * TEXT, because importing `App.tsx` pulls in dockview, React and the shell.
 *
 * ⚠ The parse is asserted non-vacuous below — a regex that matched nothing would
 * make this pass while measuring nothing, which is the failure this repo keeps
 * paying for.
 */

const APP = readFileSync(fileURLToPath(new URL("./App.tsx", import.meta.url)), "utf8");
const DOC_ACTIONS = readFileSync(fileURLToPath(new URL("./shell/useDocumentActions.ts", import.meta.url)), "utf8");
const SHELL_RUNNERS = readFileSync(fileURLToPath(new URL("./shell/shellActionRunners.ts", import.meta.url)), "utf8");
const MANUFACTURED_SRC = `${APP}\n${DOC_ACTIONS}\n${SHELL_RUNNERS}`;

/** The `addPanel({…})` object literal containing each `component: "viewport"`. */
function viewportPanelBlocks(): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = APP.indexOf('component: "viewport"', from);
    if (at === -1) break;
    from = at + 1;
    // Walk back to the `addPanel({` that opens this literal, then match braces.
    const call = APP.lastIndexOf("addPanel({", at);
    assert.notEqual(call, -1, "a viewport component is not inside an addPanel call");
    const start = APP.indexOf("{", call);
    let depth = 0;
    for (let i = start; i < APP.length; i++) {
      if (APP[i] === "{") depth++;
      else if (APP[i] === "}" && --depth === 0) {
        out.push(APP.slice(start, i + 1));
        break;
      }
    }
  }
  return out;
}

test("⚠ the sweep actually finds the viewport panels", () => {
  const blocks = viewportPanelBlocks();
  assert.ok(
    blocks.length >= 2,
    `only ${blocks.length} viewport panel(s) found — the parse has stopped matching, and this ` +
      "guard would pass by measuring nothing",
  );
  assert.ok(
    blocks.every((b) => b.includes('component: "viewport"')),
    "a captured block is not the panel literal — the brace matching is wrong",
  );
});

test("⚠⚠ EVERY viewport panel is created with the guarded tab", () => {
  const missing = viewportPanelBlocks()
    .filter((b) => !/tabComponent:\s*"view"/.test(b))
    .map((b) => b.replace(/\s+/g, " ").slice(0, 120));
  assert.deepEqual(
    missing,
    [],
    "a view pane is created without `tabComponent: \"view\"`, so its ✕ bypasses the close guard " +
      "entirely and closing the last pane of a dirty document destroys it silently:\n  " +
      missing.join("\n  "),
  );
});

/**
 * ⚠⚠ **EVERY name the app MANUFACTURES goes through `uniqueDocumentName`.**
 *
 * `createNewPdf` passed the bare literal `"Untitled.pdf"`, so a second
 * `File ▸ New PDF…` produced a second tab with an identical label — and the quit
 * guard, whose only means of identifying what it is about to discard is the
 * name, said `"Untitled.pdf", "Untitled.pdf" have markups…`. Driven against the
 * release AppImage on 2026-08-28 with two stranded documents; that plural branch
 * had never executed before. `probe-closeguard.mjs` asserts of the SINGULAR path
 * that the question "names the document, so the answer is not a guess", and with
 * two documents it was exactly a guess.
 *
 * ⚠ Pinned here rather than in `uniqueName.test.ts` because that file proves the
 * function is correct and this one proves it is REACHED — the distinction
 * `destroy()` cost this project a session over. A new call site that opens a
 * manufactured name without deduping it compiles and runs perfectly.
 */
const MANUFACTURED = [
  // File ▸ New PDF… — the literal that was the whole defect.
  '"Untitled.pdf"',
  // File ▸ New from Template… — the same shape; two copies of one template collide.
  "`${base} (from template).pdf`",
];

test("⚠ the manufactured-name sweep actually finds its call sites", () => {
  for (const needle of MANUFACTURED) {
    const n = MANUFACTURED_SRC.split(needle).length - 1;
    assert.equal(n, 1, `App.tsx + useDocumentActions.ts contains ${needle} ${n} times, expected exactly 1 — the sweep below uses indexOf`);
  }
});

test("⚠⚠ every manufactured document name is deduped before it becomes a tab", () => {
  for (const needle of MANUFACTURED) {
    const at = MANUFACTURED_SRC.indexOf(needle);
    // The call wraps the literal, so `uniqueDocumentName(` opens immediately before it.
    const before = MANUFACTURED_SRC.slice(Math.max(0, at - 120), at);
    assert.match(
      before,
      /uniqueDocumentName\($/,
      `${needle} reaches a document tab without uniqueDocumentName — a second one would be indistinguishable, ` +
        `and the quit guard would name both identically. Context: ${JSON.stringify(before.slice(-80))}`,
    );
  }
});

test("⚠ the taken-name list is read from the store, not from a stale capture", () => {
  assert.match(
    APP,
    /function openDocumentNames\(\)[^}]*useDocumentsStore\.getState\(\)\.documents\.map\(/,
    "openDocumentNames must read the store at call time — newFromTemplate awaits a file chooser first",
  );
});

/**
 * ⚠⚠ **BOTH GUARDS ASK THE SAME COMPOSER, AND NEITHER HOLDS THE WORDS ITSELF.**
 *
 * They used to hold one literal each, and the literals disagreed. Driven
 * 2026-08-28 in the release AppImage against a PDF in a read-only directory —
 * sidecar uncreatable, every write to it throwing — the tab's ✕ said *"writing
 * them just now failed"* and `WM_DELETE_WINDOW`, on the same document seconds
 * later, said *"and no file to save them to."* The second is false, and it
 * points at the wrong remedy: Save As, rather than the permission that is about
 * to strand every other open document too.
 *
 * ⚠ Pinned by SOURCE TEXT for the same reason as everything above — importing
 * `App.tsx` pulls in dockview, React and the shell. `discardQuestion.test.ts`
 * proves the sentence is CORRECT; this proves it is REACHED, which is the
 * distinction `destroy()` cost this project a session over.
 */

/** The body of a top-level `async function <name>(`, by brace matching. */
function functionBody(name: string): string {
  const at = APP.indexOf(`async function ${name}(`);
  assert.notEqual(at, -1, `App.tsx has no \`async function ${name}(\` — this guard is measuring nothing`);
  const open = APP.indexOf("{", APP.indexOf(")", at));
  let depth = 0;
  for (let i = open; i < APP.length; i++) {
    if (APP[i] === "{") depth++;
    else if (APP[i] === "}" && --depth === 0) return APP.slice(open, i + 1);
  }
  throw new Error(`unbalanced braces walking ${name}`);
}

/** The `onCloseRequested(async (event) => {…})` handler — the quit guard. */
function quitHandlerBody(): string {
  const at = APP.indexOf(".onCloseRequested(");
  assert.notEqual(at, -1, "App.tsx has no `.onCloseRequested(` — the quit guard is gone entirely");
  const open = APP.indexOf("{", APP.indexOf("=>", at));
  let depth = 0;
  for (let i = open; i < APP.length; i++) {
    if (APP[i] === "{") depth++;
    else if (APP[i] === "}" && --depth === 0) return APP.slice(open, i + 1);
  }
  throw new Error("unbalanced braces walking the quit handler");
}

test("⚠ the guard bodies are actually being read", () => {
  for (const [what, body] of [
    ["closeViewPanel", functionBody("closeViewPanel")],
    ["flushSavable", functionBody("flushSavable")],
    ["the quit handler", quitHandlerBody()],
  ] as const) {
    assert.ok(body.length > 120, `${what}'s body came back as ${body.length} chars — the parse is wrong`);
    assert.ok(body.startsWith("{") && body.endsWith("}"), `${what}'s body is not a brace-matched block`);
  }
});

test("⚠⚠ NEITHER reason sentence is written in App.tsx — discardQuestion owns both", () => {
  for (const words of ["no file to save them to", "writing them just now failed"]) {
    assert.ok(
      !APP.includes(words),
      `App.tsx composes "${words}" itself. That is the drift: two call sites, two copies, and one ` +
        "of them was wrong about a real document. The words belong to engine/documents/discardQuestion.ts.",
    );
  }
});

test("⚠⚠ BOTH guards compose their question with discardQuestion, and say which gesture", () => {
  assert.match(
    functionBody("closeViewPanel"),
    /message:\s*discardQuestion\(stranded,\s*"close"\)/,
    "the tab's ✕ is composing its own question again",
  );
  assert.match(
    quitHandlerBody(),
    /message:\s*discardQuestion\(stranded,\s*"quit"\)/,
    "the window's ✕ is composing its own question again — this is the half that was wrong",
  );
});

test("⚠⚠ ONE flush: closeViewPanel goes through flushSavable, not its own try/catch", () => {
  const body = functionBody("closeViewPanel");
  assert.match(body, /await flushSavable\(\[/, "closeViewPanel is not flushing through flushSavable");
  assert.ok(
    !body.includes("amedSaveDoc"),
    "closeViewPanel is writing the sidecar itself again. Two copies of the flush is how the two " +
      "guards came to disagree about whether a write had failed.",
  );
  assert.match(quitHandlerBody(), /await flushSavable\(pending\)/, "the quit guard is not flushing at all");
});

/**
 * ⚠⚠ **THIS GUARD WAS REWRITTEN THE SAME DAY IT WAS WRITTEN, AND THE FIRST
 * VERSION WAS THE PROBLEM.** It keyed on `} catch {` being INSIDE
 * `flushSavable`. The catch then moved into `writeSidecar` — the correct
 * change, one writer — and the guard went red about an improvement. **It was
 * pinning an implementation detail while claiming to pin a rule.** The rule is
 * which REASON each stranded document is given; where the try/catch physically
 * sits is not the rule and never was.
 */
test("⚠⚠ flushSavable reports WHY each document is stranded, and the two cases are not swapped", () => {
  const body = functionBody("flushSavable");
  const noPath = body.indexOf("if (!d.amedPath)");
  const failed = body.indexOf("writeSidecar(");
  assert.notEqual(noPath, -1, "flushSavable no longer branches on a missing sidecar");
  assert.notEqual(failed, -1, "flushSavable is not writing through writeSidecar");
  assert.ok(noPath < failed, "the parse assumed the no-sidecar branch comes first and it no longer does");
  assert.match(
    body.slice(noPath, failed),
    /writeFailed:\s*false/,
    "a document that never had a sidecar is being reported as a FAILED WRITE — it would be told a " +
      "write was refused when none was ever attempted",
  );
  assert.match(
    body.slice(failed),
    /writeFailed:\s*true/,
    "a document whose write FAILED is being reported as having nowhere to save — this is the driven " +
      "defect, restored",
  );
});

/**
 * ⚠⚠ **ONE WRITER, AND BOTH OUTCOMES RECORDED TOGETHER.**
 *
 * Autosave's rejection handler was `() => {}` — driven 2026-08-28 with the
 * sidecar on a read-only path: nine seconds of failing ticks and the app said
 * nothing at all, so the work existed only in memory and the only party that
 * knew was that line. The fix is not "add a catch": it is that a resolved write
 * updates the unsaved baseline AND clears the failure, a rejected one records
 * the failure and leaves the baseline alone, and there is exactly one place
 * where that pairing can be got wrong.
 *
 * ⚠ `saveHealthStore.test.ts` proves the CONDITION is modelled correctly. These
 * prove it is REACHED — the distinction `destroy()` cost this project a session
 * over, and the reason a correct-and-unreached function is the same failure as
 * a wrong one.
 */

test("⚠⚠ amedSaveDoc is CALLED in exactly one place — writeSidecar owns the write", () => {
  // The import line names it too; count only call sites.
  const calls = APP.split(/amedSaveDoc\(/).length - 1;
  assert.equal(
    calls,
    1,
    `App.tsx calls amedSaveDoc ${calls} times. A second writer is a second place to record only ` +
      "half of the outcome, which is how the close guard and the quit guard came to disagree.",
  );
  assert.match(
    functionBody("writeSidecar"),
    /await amedSaveDoc\(/,
    "the one call site is not inside writeSidecar",
  );
});

test("⚠⚠ writeSidecar records BOTH outcomes — a resolved write clears, a rejected one records", () => {
  const body = functionBody("writeSidecar");
  const caught = body.indexOf("} catch");
  assert.notEqual(caught, -1, "writeSidecar no longer catches — a failed write would throw at the caller");
  const resolved = body.slice(0, caught);
  const rejected = body.slice(caught);
  assert.match(resolved, /noteSaved\(/, "a resolved write no longer updates the unsaved baseline");
  assert.match(
    resolved,
    /useSaveHealthStore\.getState\(\)\.clear\(/,
    "a resolved write leaves a stale failure marker standing — the tab would claim a document is " +
      "not saving while it is",
  );
  assert.ok(
    !rejected.includes("noteSaved("),
    "a REJECTED write is updating the unsaved baseline. That is the one direction this can lie that " +
      "costs work: it reports saved what is not saved, and the close guard would then close it silently.",
  );
  assert.match(
    rejected,
    /useSaveHealthStore\.getState\(\)\.fail\(/,
    "a rejected write records nothing — this is the `() => {}` defect, restored",
  );
});

test("⚠⚠ the autosave tick SURFACES a failed write, and only on the first of a run", () => {
  const body = APP.slice(APP.indexOf("const schedule = () => {"));
  const tick = body.slice(0, body.indexOf("}, interval * 1000);"));
  assert.ok(tick.length > 200, "the autosave tick did not parse — this guard is measuring nothing");
  assert.match(tick, /writeSidecar\(/, "autosave is not writing through writeSidecar");
  assert.match(
    tick,
    /res\.announce/,
    "autosave is not consulting `announce`, so it either says nothing (the original defect) or " +
      "re-raises the banner every autoSaveInterval, which is the nagging cadence.ts warns about",
  );
  assert.match(tick, /setError\(saveFailureMessage\(/, "the failure is recorded but never surfaced");
  /**
   * ⚠⚠ **COMMENTS ARE STRIPPED FIRST, AND SKIPPING THAT MADE THIS GUARD FIRE ON
   * ITS OWN SUBJECT.** The tick carries a comment quoting the defect verbatim —
   * "THE REJECTION HANDLER HERE WAS `() => {}`" — so the scan matched the prose
   * describing the fix and reported the fix as the defect. A source-text guard
   * that reads comments is not reading the code.
   */
  const code = stripComments(tick);
  assert.ok(
    !/\(\)\s*=>\s*\{\s*\}/.test(code),
    "there is an empty handler in the autosave tick again — a failed write would go back to being " +
      "silent, which is the whole defect",
  );
});

test("⚠⚠ a closed document's failure state is forgotten alongside its baseline", () => {
  const at = APP.indexOf("forgetDocumentState({");
  assert.notEqual(at, -1, "forgetDocumentState is no longer called on close");
  const after = APP.slice(at, at + 900);
  assert.match(
    after,
    /useSaveHealthStore\.getState\(\)\.forget\(docId\)/,
    "a closed document keeps its failure marker. Ids are reused, and the next document to take " +
      "this one's would claim on its tab that a file on disk could not be written.",
  );
});

test("⚠⚠ the tab marker is an ATTRIBUTE on dockview's own element, not a rewritten title", () => {
  const body = APP.slice(APP.indexOf("const ViewTab = ("), APP.indexOf("const DOCK_TABS"));
  assert.ok(body.length > 200, "ViewTab did not parse");
  assert.match(body, /"data-save-failed"/, "the tab no longer carries the failure marker");
  assert.match(body, /useSaveHealthStore\(/, "ViewTab is not subscribed, so the marker updates by luck");
  assert.ok(
    !/setTitle\(/.test(body),
    "the marker is being spliced into the TITLE. The name is the document's identity — Save As and " +
      "four export stems derive from it — and a marker there has to be spliced back out, exactly, " +
      "on every recovery.",
  );
});

test("⚠ Save As does NOT leave a failure marker on a document it gave no sidecar", () => {
  const at = APP.indexOf("const adoptSavedPath");
  assert.notEqual(at, -1, "adoptSavedPath is gone");
  const body = APP.slice(at, APP.indexOf("const name = fileNameOf(target);", at));
  assert.match(body, /writeSidecar\(/, "Save As is not writing through writeSidecar");
  assert.match(
    body,
    /useSaveHealthStore\.getState\(\)\.clear\(docId\)/,
    "a Save As whose sidecar could not be established leaves a 'last write failed' marker on a " +
      "document that ends with amedPath: null. The tab would then say the write failed while the " +
      "close guard says there is nowhere to save — the same contradiction discardQuestion.ts ended.",
  );
});

/**
 * ⚠⚠ **THE QUIT HANDLER MUST NEVER LET TAURI CLOSE THE WINDOW FOR IT.**
 *
 * `@tauri-apps/api`'s `onCloseRequested` ends its own listener with
 *
 *     await handler(evt);
 *     if (!evt.isPreventDefault()) await this.destroy();
 *
 * and `src-tauri/capabilities/default.json` grants `core:default` +
 * `dialog:default` only — no destroy. So "return without preventing, and let it
 * close" routes into a call this app is not permitted to make, whose rejection
 * is swallowed inside Tauri's listener.
 *
 * ⚠⚠ **Measured 2026-08-28 with NOTHING unsaved: two real `WM_DELETE_WINDOW`
 * messages, the window still open, nothing in the log.** The quit guard caused
 * it — before it there was no `onCloseRequested` at all — and it shipped because
 * every drive of the handler had used a document with unsaved work, which takes
 * the `license_quit` branch. The clean exit is the COMMON case and had never
 * been run.
 *
 * ⚠ Third instance of one defect in this file's history: a permitted-looking
 * window call, denied at runtime, rejection swallowed.
 */
test("⚠⚠ the quit handler prevents the default ALWAYS — Tauri's fallback is a denied destroy()", () => {
  const body = quitHandlerBody();
  const prevent = body.indexOf("event.preventDefault()");
  assert.notEqual(prevent, -1, "the handler no longer prevents the default at all");
  const beforePrevent = stripComments(body.slice(0, prevent));
  assert.ok(
    !/\breturn\b/.test(beforePrevent),
    "there is a `return` BEFORE preventDefault(). That path hands the close back to Tauri, which " +
      "calls destroy() — not granted by capabilities/default.json — and swallows the rejection, " +
      "leaving a window that cannot be closed. Measured: two WM_DELETE_WINDOWs, nothing happened.",
  );
});

test("⚠⚠ license_quit is the ONLY way this app exits, and every path reaches it", () => {
  /**
   * ⚠⚠ **COMMENTS STRIPPED FIRST — twice today a guard fired on its own subject.**
   * This handler's comment QUOTES Tauri's `await this.destroy();` to explain why
   * the rule exists, so a scan of the raw text reports the explanation as the
   * defect. The other instance is in the autosave tick above. **A source-text
   * guard that reads comments is not reading the code**, and both times the
   * prose it tripped on was the prose describing the fix.
   */
  const code = stripComments(quitHandlerBody());
  assert.ok(
    !/\.destroy\(\)/.test(code),
    "the quit handler calls destroy() again — denied at runtime, and it typechecks perfectly",
  );
  const quits = code.split('invoke("license_quit")').length - 1;
  assert.equal(quits, 1, `license_quit is invoked ${quits} times; there must be exactly one exit`);
  // Every `return` in the handler must be a STAY-OPEN (the Cancel), never a fall-through-to-close.
  const tail = code.slice(code.indexOf('invoke("license_quit")'));
  assert.ok(
    !/\breturn\b/.test(tail),
    "there is a return AFTER the quit — unreachable, or the quit is conditional in a way this " +
      "guard cannot see",
  );
});

/**
 * ⚠⚠ **THE TICK WRITES EVERY UNSAVED DOCUMENT, NOT THE ACTIVE ONE.**
 *
 * It used to read `getActive()` twice — once to arm the timer and once when it
 * fired — and bail if they disagreed. The cost was not the background documents
 * the old comment described. **It cancelled the pending write of the document
 * you had just drawn on**, whenever you changed tabs inside the interval, and
 * nothing rescheduled it.
 *
 * ⚠⚠ Driven 2026-08-28 on two sheets opened from disk: a markup drawn on
 * `sheetA`, `sheetB`'s tab clicked ONE SECOND later, 25 s of waiting —
 * `sheetA.amed` byte-identical, holding 1 markup while the document held 2.
 * Re-activating `sheetA` and waiting 12 s more left it byte-identical still, so
 * the work stays in memory INDEFINITELY, until that document happens to change
 * again. Nothing on screen says so; it is not a failed write, it is a skipped one.
 *
 * ⚠ Kept beside the other tick assertions rather than in `autosaveWiring.test.ts`
 * so the parse of the tick has one owner.
 */
test("⚠⚠ the autosave tick iterates EVERY unsaved document and does not key on the active one", () => {
  const body = APP.slice(APP.indexOf("const schedule = () => {"));
  const tick = body.slice(0, body.indexOf("}, interval * 1000);"));
  assert.ok(tick.length > 200, "the autosave tick did not parse — this guard is measuring nothing");
  const code = stripComments(tick);
  assert.match(
    code,
    /for \(const \w+ of unsavedDocuments\(\)\)/,
    "the tick no longer walks unsavedDocuments(), so a document that is not in front is not written",
  );
  assert.ok(
    !/getActive\(\)/.test(code),
    "the tick reads getActive() again. That is the defect: the write is armed for one document and " +
      "discarded if another is active when it fires — the one you just drew on, if you changed tabs " +
      "within autoSaveInterval. Measured: the markup never reached disk, ever.",
  );
});

test("⚠ a document with nowhere to save is skipped by the tick, not written", () => {
  const body = APP.slice(APP.indexOf("const schedule = () => {"));
  const tick = body.slice(0, body.indexOf("}, interval * 1000);"));
  const code = stripComments(tick);
  assert.match(
    code,
    /if \(!\w+\.amedPath\) continue;/,
    "the tick no longer skips documents with amedPath: null. They have nowhere to go — the close " +
      "and quit guards ask about them instead — and writeSidecar would be called with a null path.",
  );
});

test("⚠⚠⚠ closing a document drops its VERSION STORE — the call site, not just the function", () => {
  /*
   * ## THE LEAK
   *
   * `amedStore`'s `stores` map grew by one entry per document opened and was
   * never pruned: `forgetVersionStore` had **no caller in the product at all**,
   * while this handler dropped thirteen other kinds of per-document state.
   * Found by `tools/door-census.mjs`, 2026-09-06.
   *
   * ## ⚠⚠ WHY A SOURCE SCAN AND NOT A PROBE
   *
   * A version store only exists for a document with a `.amed` sidecar —
   * `versionPathFor` THROWS when `amedPath` is null, and the probe harness opens
   * through the file input, which is `openBytes`: `amedPath: null`, no sidecar
   * in the browser build at all. **No canvas probe can reach this path**, so
   * rule 81's usual instrument is unavailable and this is what is left.
   *
   * ⚠ `forgetDocument.test.ts` proves the FUNCTION. This proves the handler
   * still calls it — the half that a unit test cannot see, and the half that
   * was missing for the entire life of `forgetVersionStore`.
   */
  const at = APP.indexOf("forgetDocumentState({");
  assert.notEqual(at, -1, "the close handler no longer forgets engine-side document state");
  const call = APP.slice(at, at + 400);
  assert.match(
    call,
    /amedPath:/,
    "forgetDocumentState is called without an amedPath, so the version store is never dropped — " +
      "which is the leak this call was added to close",
  );
  /*
   * ⚠⚠ The path must be read BEFORE `removeDocument` takes the row away.
   * Reading it after would pass `null` every time: the cache would go on
   * growing and every test here would still pass, because a null path is a
   * legal argument.
   */
  const removeAt = APP.indexOf("removeDocument(docId)", at);
  assert.notEqual(removeAt, -1, "removeDocument no longer follows the forget — the ordering is unguarded");
  assert.ok(
    removeAt > at,
    "removeDocument now runs BEFORE forgetDocumentState, so the document's amedPath reads as null " +
      "and the version store is silently never dropped",
  );
});

/* ─────────────────────────────────────────────────────────────────────────
 * ⚠⚠⚠ THE SECOND QUESTION — "is your work in the PDF?", which is not
 * "is your work safe?"
 *
 * The owner reported two things on 2026-09-08: the app never asks to save before
 * closing, and a saved PDF did not contain his markups. **They were one thing.**
 * The autosave writes the `.amed` SIDECAR and calls `noteSaved`, so `isUnsaved`
 * is false continuously and the guard above has nothing to ask about — while the
 * user's own PDF contains none of the work.
 *
 * ⚠ Pinned by SOURCE because no browser probe can reach it, and that is
 * MEASURED rather than assumed: `probe-closeguard.mjs` reports its document as
 * having *"no file to save them to"*, i.e. the harness opens through a browser
 * file input and the document has no filesystem path — so `askToBakePdf` skips
 * it by design. Same reason `App.tsx` already records for the quit guard: *"the
 * desktop build is the real one"*.
 * ✅ What the probe DOES still prove is the regression risk: *"closing an
 * UNTOUCHED document asks NOTHING — the guard does not nag"* still passes, so
 * the new question does not fire on a clean document.
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ both close paths ask whether to bake the PDF, and a CANCEL stops the close", () => {
  const at = APP.indexOf("async function askToBakePdf(");
  assert.notEqual(at, -1, "askToBakePdf is gone — the close prompt is unwired");

  // ⚠ Two callers: the tab's ✕ and the window's. The quit path destroys EVERY
  // open document, so missing it is the larger half of the same defect — which
  // is exactly how the original close-guard bug was described.
  // ⚠ And a THIRD since 2026-09-14: the updater's restart exits the app like a quit.
  const calls = [...APP.matchAll(/await askToBakePdf\(/g)].length;
  assert.equal(calls, 3, `askToBakePdf has ${calls} caller(s); the tab close, the quit and the update restart need it`);

  /**
   * ⚠⚠ Every caller must ACT on the answer. A call whose result is discarded
   * asks the question, ignores "Cancel", and closes anyway — worse than not
   * asking, because the user believes they stopped it.
   * ⚠ Comments stripped: both call sites carry a paragraph explaining WHY they
   * sit where they do, and those paragraphs contain the words being matched.
   */
  const code = stripComments(APP);
  const guarded = [...code.matchAll(/!\(await askToBakePdf\([\s\S]{0,300}?\)\)\)\s*return/g)].length;
  assert.equal(guarded, 2, `only ${guarded} of 2 close/quit callers treat a cancelled answer as "do not close"`);
  // The update restart RETURNS the answer, and the panel installs only on `true`.
  assert.match(code, /return await askToBakePdf\(openDocs\);/, "the update restart discards the bake answer");
  assert.match(readFileSync("src/updater/ui/UpdatePanel.tsx", "utf8"), /\.then\(\(ok\) => \(ok \? host\.installAndRestart\(\) : undefined\)\)/, "the panel installs whatever the answer");
});

test("⚠⚠ the prompt is gated on the PDF being STALE, not on the document being unsaved", () => {
  /**
   * ⚠ The whole distinction. Asking `isUnsaved` here would reproduce the defect
   * exactly: satisfied about the sidecar, silent about the file the user opens
   * in Acrobat.
   */
  const code = stripComments(APP);
  const at = code.indexOf("async function askToBakePdf(");
  const body = code.slice(at, code.indexOf("\n}", at));
  assert.match(body, /isPdfStale\(/, "the prompt does not consult the PDF baseline");
  assert.ok(!/isUnsaved\(/.test(body), "the prompt is gated on the SIDECAR baseline — the defect, restored");
  // ⚠ And the tab-close call must sit OUTSIDE the `isUnsaved` branch, or a
  // document whose sidecar is current is never asked about — which is every
  // document, a few seconds after any edit.
  const tabAt = code.indexOf("props.api.close();");
  const before = code.slice(Math.max(0, tabAt - 1200), tabAt);
  const askAt = before.lastIndexOf("askToBakePdf(");
  const branchAt = before.lastIndexOf("if (doc && isUnsaved(");
  assert.ok(askAt > branchAt, "the bake prompt sits inside the isUnsaved branch — it will rarely fire");
});

test("⚠⚠⚠ a failed bake does NOT close the document", () => {
  /**
   * ⚠ The user asked for the work to go into the file and it did not. Closing
   * anyway discards the answer they gave. `unsaved.ts`'s rule applies to the
   * baseline too: `notePdfSaved` is reached only on the resolved path.
   */
  // ⚠ Stripped — the catch carries a paragraph, and a window measured in
  // characters over raw source is the fixed-window guard that expired three
  // times on 2026-09-08.
  const code = stripComments(APP);
  const at = code.indexOf("async function askToBakePdf(");
  const body = code.slice(at, code.indexOf("\n}", at));
  const writeAt = body.indexOf("await writeFileBytes(known, out)");
  const noteAt = body.indexOf("notePdfSaved(");
  assert.ok(writeAt > 0 && noteAt > writeAt, "notePdfSaved runs before the write resolves — it would record a lie");
  assert.match(body, /catch[\s\S]*?return false/, "a failed bake must return false, so the close is cancelled");
});

/**
 * ⚠⚠ The UPDATER's restart exits the app too (2026-09-14), so it runs the quit
 * guard's own sequence: flush through `flushSavable`, ask with `discardQuestion`
 * in its own gesture, then the stale-PDF question. A lighter exit path is the one
 * that would lose work.
 */
test("⚠⚠ the updater's restart is as careful as quitting — flush, ask, bake", () => {
  const body = functionBody("prepareToRestartForUpdate");
  assert.match(body, /await flushSavable\(pending\)/, "the update restart does not flush unsaved markups");
  assert.match(body, /message:\s*discardQuestion\(stranded,\s*"restart"\)/, "the update restart composes its own discard question");
  assert.match(body, /askToBakePdf\(openDocs\)/, "the update restart skips the stale-PDF question the quit guard asks");
  assert.match(APP, /prepareToRestart=\{prepareToRestartForUpdate\}/, "the update panel is not given the guarded restart");
});
