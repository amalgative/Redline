import { test } from "node:test";
import { stripComments } from "../engine/testing/stripComments.ts";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { confirmAction, useConfirmStore } from "./confirmStore.ts";

/**
 * The app's confirmation gate, and the ban that keeps it in place.
 *
 * ⚠⚠ **`window.confirm` PRESENTS NOTHING AND RETURNS TRUTHY in the shipped
 * desktop build** (WebKitGTK 2.52.5 + wry). Measured on `:97` with frame
 * captures ~114 ms apart: "Restore anyway" (24 frames, 2 distinct images) and
 * Bookmarks ▸ Delete (20 frames, 2 distinct images) each completed **inside one
 * frame of the click** with no dialog in any frame — and a modal waiting for
 * input would have blocked. `window.prompt` shows a dialog in the same build.
 *
 * ⚠ The logic is here rather than in the component because this repo has no
 * jsdom and no React testing library — the decision `aiApprovalStore` already
 * records. What a component can hide, this file measures.
 */

const reset = () => useConfirmStore.setState({ queue: [] });

test("a confirmed request resolves TRUE, and only after the answer", async () => {
  reset();
  let settled: boolean | "pending" = "pending";
  const p = confirmAction({ message: "Delete it?" }).then((v) => (settled = v));

  // ⚠ Not yet. A confirm that resolved before the user answered would be the
  // defect this replaces, wearing a promise.
  await Promise.resolve();
  assert.equal(settled, "pending", "resolved before anyone answered");

  const { id } = useConfirmStore.getState().queue[0];
  useConfirmStore.getState().answer(id, "confirm");
  await p;
  assert.equal(settled, true);
  assert.equal(useConfirmStore.getState().queue.length, 0, "the answered request is off the queue");
});

test("a cancelled request resolves FALSE", async () => {
  reset();
  const p = confirmAction({ message: "Delete it?" });
  useConfirmStore.getState().answer(useConfirmStore.getState().queue[0].id, "cancel");
  assert.equal(await p, false);
});

test("⚠⚠ cancelAll resolves everything outstanding FALSE — a dropped dialog refuses", () => {
  // The direction is the whole point. `window.confirm` returning truthy without
  // asking is what this replaces; a teardown that resolved true would put the
  // defect back through the door built to close it.
  reset();
  const a = confirmAction({ message: "one" });
  const b = confirmAction({ message: "two" });
  assert.equal(useConfirmStore.getState().queue.length, 2);
  useConfirmStore.getState().cancelAll();
  assert.equal(useConfirmStore.getState().queue.length, 0);
  return Promise.all([a, b]).then((r) => assert.deepEqual(r, [false, false]));
});

test("⚠ answering an unknown id is a no-op — a stale click cannot answer somebody else's question", async () => {
  reset();
  const p = confirmAction({ message: "the real one" });
  const stale = useConfirmStore.getState().queue[0].id - 1;
  useConfirmStore.getState().answer(stale, "confirm");
  assert.equal(useConfirmStore.getState().queue.length, 1, "the pending request was consumed by a stale id");
  useConfirmStore.getState().answer(useConfirmStore.getState().queue[0].id, "cancel");
  assert.equal(await p, false);
});

test("⚠ ids are monotonic, so a re-used id cannot answer twice", () => {
  reset();
  void confirmAction({ message: "one" });
  const first = useConfirmStore.getState().queue[0].id;
  useConfirmStore.getState().answer(first, "confirm");
  void confirmAction({ message: "two" });
  assert.notEqual(useConfirmStore.getState().queue[0].id, first);
  useConfirmStore.getState().cancelAll();
});

test("the queue is oldest-first, and confirmLabel defaults to OK", () => {
  reset();
  void confirmAction({ message: "first" });
  void confirmAction({ message: "second", confirmLabel: "Delete" });
  const q = useConfirmStore.getState().queue;
  assert.deepEqual(q.map((x) => x.message), ["first", "second"]);
  assert.deepEqual(q.map((x) => x.confirmLabel), ["OK", "Delete"]);
  useConfirmStore.getState().cancelAll();
});

// ── The ban, and the component: source scans ─────────────────────────────

const here = fileURLToPath(new URL(".", import.meta.url));
const src = (rel: string) => readFileSync(join(here, rel), "utf8");

/** Every .ts/.tsx under `dir`, excluding tests. */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.tsx?$/.test(name) && !name.includes(".test.")) out.push(full);
  }
  return out;
}

/**
 * Comments out, then scan.
 *
 * ⚠⚠ **The ban used to read the raw bytes, and it fired on a docstring
 * EXPLAINING the ban** (2026-08-13: a panel documenting why deleting a saved
 * stamp now asks first quoted the banned call, and the sweep counted the prose as
 * an offender). That is the trap `panelControls.test.ts` and `ApprovalDialog`'s
 * className scan already record — **a scan that includes the prose about the code
 * is not a scan of the code** — and the answer is to fix the scan, never to stop
 * writing down why the rule exists. A call cannot hide in a comment; the only
 * thing stripping loses is a false positive.
 */
const codeOnly = (text: string) =>
  stripComments(text);

test("⚠⚠ NOTHING under src/ calls window.confirm — it is the defect, not an alternative", () => {
  // A re-introduced `window.confirm` compiles, runs, and silently returns true
  // on this platform. Nothing else in the repo would notice, which is why the
  // ban is a test rather than a convention.
  const files = sources(join(here, "..", "ui")).concat(sources(join(here, "..", "engine")));
  assert.ok(files.length > 50, `only ${files.length} sources scanned — the sweep is vacuous`);
  const offenders = files.filter((f) => /window\.confirm\s*\(/.test(codeOnly(readFileSync(f, "utf8"))));
  assert.deepEqual(
    offenders.map((f) => f.slice(f.indexOf("/src/") + 1)),
    [],
    "window.confirm presents nothing and returns truthy here — use confirmAction",
  );
});

test("⚠ …and the stripper does not eat the thing being banned", () => {
  // ⚠⚠ A stripper that removed too much would make the ban above VACUOUS while
  // reading green — the worse failure of the two, and invisible. So it is checked
  // in both directions on a fixture with a call in code and a call in prose.
  const fixture = [
    "// if (!window.confirm('prose')) return;",
    "/* window.confirm('block prose') */",
    "if (!window.confirm('real call')) return;",
  ].join("\n");
  const stripped = codeOnly(fixture);
  assert.match(stripped, /window\.confirm\('real call'\)/, "the stripper removed a real call — the ban would be vacuous");
  assert.doesNotMatch(stripped, /prose/, "the stripper left prose behind — the false positive is back");
});

test("⚠⚠ every class the confirm dialog uses EXISTS in the stylesheet", () => {
  // Nothing type-checks a className: an invented one renders as an unstyled box
  // and passes every gate. `tokens.css` is shared byte-for-byte with
  // `amalgative_draft`, so a new rule would mean a second commit in a second
  // repo — this reuses what ApprovalDialog already uses.
  const dialog = src("../ui/ConfirmDialog.tsx");
  const css = src("../theme/tokens.css");
  const used = new Set<string>();
  const body = dialog.replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  for (const m of body.matchAll(/className="([^"]*)"/g)) {
    for (const c of m[1].split(/\s+/)) if (c) used.add(c);
  }
  assert.ok(used.size >= 4, `only ${used.size} classes parsed — the scan is vacuous`);
  assert.deepEqual([...used].filter((c) => !css.includes(`.${c}`)), []);
});

test("⚠ the dialog holds no logic — it reads the store and answers by id", () => {
  const dialog = src("../ui/ConfirmDialog.tsx");
  assert.match(dialog, /answer\(pending\.id, "cancel"\)/, "Cancel must answer the pending id");
  assert.match(dialog, /answer\(pending\.id, "confirm"\)/, "the confirming button must answer the pending id");
  assert.match(dialog, /answer\(pending\.id, "deny"\)/, "the third button must answer the pending id");
  // ⚠ Cancel is first and focused so a stray Return refuses. Same direction as
  // `cancelAll`; losing it would make the safe answer the harder one to give.
  assert.match(
    dialog,
    /autoFocus[\s\S]{0,80}answer\(pending\.id, "cancel"\)/,
    "Cancel should be the focused button",
  );
  /**
   * ⚠⚠ **"Don't Save" must sit BETWEEN Cancel and the confirming verb.** It
   * discards work; placing it where a two-button dialog's confirm used to be
   * would hand it every stray click aimed at the old layout.
   */
  const iCancel = dialog.indexOf('answer(pending.id, "cancel")');
  const iDeny = dialog.indexOf('answer(pending.id, "deny")');
  const iConfirm = dialog.indexOf('answer(pending.id, "confirm")');
  assert.ok(iCancel < iDeny && iDeny < iConfirm, "the three buttons are not in Cancel · deny · confirm order");
});

/* ── the third answer ─────────────────────────────────────────────────────── */

test("⚠⚠ askThreeWay reports each of the three answers distinctly", async () => {
  for (const want of ["confirm", "deny", "cancel"] as const) {
    reset();
    const p = useConfirmStore
      .getState()
      .askThreeWay({ message: "Save markups into the PDF?", confirmLabel: "Save", denyLabel: "Don't Save" });
    const { id } = useConfirmStore.getState().queue[0]!;
    useConfirmStore.getState().answer(id, want);
    assert.equal(await p, want);
  }
});

test("⚠⚠⚠ a TORN-DOWN three-way dialog answers `cancel`, never `deny`", async () => {
  /**
   * ⚠ The safety property of the whole change. `deny` means DISCARD THE WORK and
   * `cancel` means change nothing; a dropped dialog resolving `deny` would throw
   * away a document's markups without anybody answering — which is precisely the
   * `window.confirm`-returns-truthy defect this store was built to end, rebuilt
   * one layer up.
   */
  reset();
  const p = useConfirmStore
    .getState()
    .askThreeWay({ message: "Save markups into the PDF?", confirmLabel: "Save", denyLabel: "Don't Save" });
  useConfirmStore.getState().cancelAll();
  assert.equal(await p, "cancel");
});

test("⚠ a two-button confirm is UNCHANGED — deny and cancel both read false", async () => {
  /**
   * ⚠ Nine existing call sites go through `ask`, several of them destructive
   * (deleting a bookmark and its children, resetting all settings). Adding a
   * third answer must not change what any of them sees.
   */
  reset();
  const p = confirmAction({ message: "Delete it?" });
  const { id } = useConfirmStore.getState().queue[0]!;
  assert.equal(useConfirmStore.getState().queue[0]!.denyLabel, undefined, "an ordinary confirm has no third button");
  useConfirmStore.getState().answer(id, "deny");
  assert.equal(await p, false, "`deny` must read as false to a two-button caller");
});

test("⚠⚠ ConfirmDialog/PromptDialog mount AFTER modal dialogs in App.tsx so Delete Digital ID is never hidden behind a backdrop", () => {
  const app = src("../ui/App.tsx");
  const idxConfirm = app.indexOf("<ConfirmDialog />");
  const idxPrompt = app.indexOf("<PromptDialog />");
  const idxManageIds = app.indexOf("<ManageDigitalIdsDialog");
  const idxSignDoc = app.indexOf("<SignDocumentDialog");
  assert.ok(idxConfirm > 0 && idxPrompt > 0 && idxManageIds > 0 && idxSignDoc > 0);
  assert.ok(idxConfirm > idxManageIds, "ConfirmDialog must render after ManageDigitalIdsDialog");
  assert.ok(idxConfirm > idxSignDoc, "ConfirmDialog must render after SignDocumentDialog");
  assert.ok(idxPrompt > idxManageIds, "PromptDialog must render after ManageDigitalIdsDialog");
});
