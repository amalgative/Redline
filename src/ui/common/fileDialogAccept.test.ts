import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptAction, acceptEnabled, markClick, rowIsLit } from "./fileDialogAccept.ts";
import type { DirEntry } from "./fileDialogModel.ts";

/**
 * The chooser's tick and accept rules — every one of them written after seeing
 * it wrong in the BUILT APP on 2026-08-12.
 *
 * ⚠⚠ **These tests pin the RULES, not their call sites.** There is no DOM in
 * this suite: `FileChooser` is never rendered here, so "the row that is lit is
 * the row Accept returns" is checked by driving the app and photographing it.
 * Delete the `rowIsLit` call from the row's className and every test below
 * still passes. That is the same limit the keyboard interlock's tests record,
 * and it is why the fixes were also driven.
 */

const file = (name: string): DirEntry => ({
  name,
  path: `/d/${name}`,
  isDir: false,
  size: 1,
  modified: 0,
  hidden: false,
});
const folder = (name: string): DirEntry => ({ ...file(name), path: `/d/${name}`, isDir: true, size: 0 });

const OPEN = { mode: "open" as const, dir: "/d", allowMultiple: true, selectedIsDir: false };

test("⚠ a plain click REPLACES the tick set, and Ctrl adds to it", () => {
  let marked: ReadonlySet<string> = new Set();
  marked = markClick(marked, file("a.pdf"), false, true);
  assert.deepEqual([...marked], ["/d/a.pdf"]);
  marked = markClick(marked, file("b.pdf"), true, true);
  assert.deepEqual([...marked].sort(), ["/d/a.pdf", "/d/b.pdf"]);
  // A plain click on a third file drops the other two rather than adding.
  marked = markClick(marked, file("c.pdf"), false, true);
  assert.deepEqual([...marked], ["/d/c.pdf"]);
});

test("⚠⚠ Ctrl-clicking a ticked file UN-ticks it — and the row must stop being lit", () => {
  /**
   * Driven: three files ticked, Ctrl-clicked one of them, all three rows stayed
   * blue and the batch dialog reported **2 files selected**. The un-tick worked;
   * the highlight was `selected === path || marked.has(path)`, so the caret the
   * Ctrl-click had just moved kept the row lit on its own.
   */
  const marked = markClick(new Set(["/d/a.pdf", "/d/b.pdf"]), file("b.pdf"), true, true);
  assert.deepEqual([...marked], ["/d/a.pdf"]);
  assert.equal(rowIsLit(file("b.pdf"), "/d/b.pdf", marked, true), false, "un-ticked but still lit");
  assert.equal(rowIsLit(file("a.pdf"), "/d/b.pdf", marked, true), true, "ticked but not lit");
});

test("⚠ a FOLDER is never ticked: a plain click clears the set, Ctrl leaves it alone", () => {
  assert.deepEqual([...markClick(new Set(["/d/a.pdf"]), folder("sub"), false, true)], []);
  assert.deepEqual([...markClick(new Set(["/d/a.pdf"]), folder("sub"), true, true)], ["/d/a.pdf"]);
});

test("⚠ single-select has no ticks at all — the set is left untouched in every mode", () => {
  const before = new Set(["/d/a.pdf"]);
  assert.equal(markClick(before, file("b.pdf"), false, false), before);
  assert.equal(markClick(before, file("b.pdf"), true, false), before);
  // …and the caret alone lights the row.
  assert.equal(rowIsLit(file("b.pdf"), "/d/b.pdf", new Set(), false), true);
  assert.equal(rowIsLit(file("a.pdf"), "/d/b.pdf", new Set(["/d/a.pdf"]), false), false);
});

test("⚠⚠ a FOLDER is ENTERED, never returned — the Open button used to hand back the directory", () => {
  /**
   * Driven: File ▸ Open, one click on a folder row, Open — and the app said
   * `Is a directory (os error 21)`. Double-click already navigated; the button
   * never learned to, so the two gestures on the same row did different things.
   */
  assert.deepEqual(
    acceptAction({ ...OPEN, selected: "/d/sub", selectedIsDir: true, marked: new Set() }),
    { kind: "enter", path: "/d/sub" },
  );
  assert.deepEqual(
    acceptAction({ ...OPEN, allowMultiple: false, selected: "/d/sub", selectedIsDir: true, marked: new Set() }),
    { kind: "enter", path: "/d/sub" },
  );
});

test("⚠⚠ folder mode answers with WHERE YOU ARE, whatever is selected", () => {
  assert.deepEqual(
    acceptAction({
      mode: "folder",
      dir: "/d",
      selected: "/d/notes.txt",
      selectedIsDir: false,
      marked: new Set(["/d/a.pdf"]),
      allowMultiple: false,
    }),
    { kind: "folder", dir: "/d" },
  );
});

test("⚠⚠ with every tick removed, Accept does NOTHING — it used to return the file just un-ticked", () => {
  /**
   * Driven: one file clicked, the same file Ctrl-clicked to clear it, Open —
   * and the batch dialog read **1 file selected** with nothing ticked. The
   * caret was still on it, and Accept fell back to the caret.
   */
  const state = { ...OPEN, selected: "/d/a.pdf", marked: new Set<string>() };
  assert.deepEqual(acceptAction(state), { kind: "none" });
  assert.equal(
    acceptEnabled({ ...state, name: "" }),
    false,
    "the button must not be live for a state the action calls none",
  );
});

test("⚠ ticks outrank the caret, and several files answer as several", () => {
  assert.deepEqual(
    acceptAction({ ...OPEN, selected: "/d/c.pdf", marked: new Set(["/d/a.pdf", "/d/b.pdf"]) }),
    { kind: "files", paths: ["/d/a.pdf", "/d/b.pdf"] },
  );
});

test("⚠ single-select still answers with the caret's file", () => {
  assert.deepEqual(
    acceptAction({ ...OPEN, allowMultiple: false, selected: "/d/a.pdf", marked: new Set() }),
    { kind: "files", paths: ["/d/a.pdf"] },
  );
  assert.deepEqual(
    acceptAction({ ...OPEN, allowMultiple: false, selected: null, marked: new Set() }),
    { kind: "none" },
  );
});

test("⚠ the accept button's live-ness agrees with the action, mode by mode", () => {
  const base = { selected: null, selectedIsDir: false, marked: new Set<string>(), allowMultiple: false };
  // Folder mode is always live: the answer is the folder you are looking at.
  assert.equal(acceptEnabled({ ...base, mode: "folder", name: "" }), true);
  // Save needs a name and nothing else.
  assert.equal(acceptEnabled({ ...base, mode: "save", name: "  " }), false);
  assert.equal(acceptEnabled({ ...base, mode: "save", name: "plan" }), true);
  // Multi-select is live for a tick, or for a folder to walk into.
  assert.equal(acceptEnabled({ ...base, mode: "open", name: "", allowMultiple: true }), false);
  assert.equal(
    acceptEnabled({ ...base, mode: "open", name: "", allowMultiple: true, marked: new Set(["/d/a.pdf"]) }),
    true,
  );
  assert.equal(
    acceptEnabled({ ...base, mode: "open", name: "", allowMultiple: true, selected: "/d/sub", selectedIsDir: true }),
    true,
  );
});

test("⚠⚠ SWEEP: every action a state can produce is one the button is live for", () => {
  /**
   * ⚠ The pair `acceptAction`/`acceptEnabled` is the defect class itself — a
   * button live for a state whose action is "none" does nothing when pressed,
   * which is precisely how an un-tick came to look like it had not happened.
   * Enumerated rather than sampled, because the two functions are written
   * separately and will be edited separately.
   */
  for (const mode of ["open", "save", "folder"] as const) {
    for (const selected of [null, "/d/a.pdf", "/d/sub"]) {
      for (const selectedIsDir of [false, true]) {
        for (const marked of [new Set<string>(), new Set(["/d/a.pdf"])]) {
          for (const allowMultiple of [false, true]) {
            for (const name of ["", "plan"]) {
              if (selected === null && selectedIsDir) continue;
              const state = { mode, dir: "/d", selected, selectedIsDir, marked, allowMultiple };
              const action = acceptAction(state);
              const live = acceptEnabled({ ...state, name });
              if (action.kind === "none") {
                assert.equal(live, false, `live button with nothing to do: ${JSON.stringify(state)}`);
              }
              if (live && mode === "open") {
                assert.notEqual(action.kind, "none", `dead button: ${JSON.stringify(state)}`);
              }
            }
          }
        }
      }
    }
  }
});
