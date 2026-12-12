/**
 * What a click TICKS and what Accept ANSWERS — the chooser's two remaining
 * decisions, with no React and no filesystem in sight.
 *
 * ⚠⚠ **A separate file from `fileDialogModel.ts` on purpose.** That one is
 * pinned BYTE-IDENTICAL to Draft's copy by `chooserDrift.test.ts`, and these
 * rules only exist here because multi-select does (our own divergence). A new
 * module back-ports the way `ChooserThumbnail` does — by being copied, not by
 * being merged — and leaves the pinned file alone.
 *
 * ⚠⚠ **Every rule below was WRONG in the built app and no gate could see it.**
 * `FileChooser` has no DOM in this suite, so "the dialog returns what it shows"
 * was never a testable sentence until the sentence moved here. Driven on
 * 2026-08-12, all four seen:
 *
 *  1. Ctrl-clicking a ticked file UN-ticked it and the row stayed lit, because
 *     one highlight served both the caret and the tick — three rows lit, **two
 *     files returned**, and nothing on screen disagreed with the user.
 *  2. Ticks SURVIVED navigation. Two files ticked in one folder, then Open
 *     pressed in another with nothing lit at all, returned the two files left
 *     behind.
 *  3. Folder mode returned a FILE — double-clicked, or typed into the location
 *     bar — and the batch behind it failed with `Not a directory (os error 20)`.
 *  4. Open mode returned a FOLDER: the Open BUTTON with a directory selected
 *     handed the caller the directory, and the app said `Is a directory (os
 *     error 21)`. Double-click already entered it; the button never learned to.
 */

import type { DirEntry } from "./fileDialogModel";

/**
 * The tick set after a click on `entry`.
 *
 * ⚠ **A folder CLEARS the set rather than being skipped**, and that is the fix
 * for an ambiguity rather than a tidy-up. A folder is never an answer, so the
 * old code returned before touching the marks — which left a folder lit as the
 * caret while files stayed lit as ticks, two different "this one" on screen at
 * once and no way for Accept to tell which the user meant. Clearing makes a
 * plain click on ANY row mean the same thing it means in every file manager:
 * this row, and nothing else. The ticks vanish under the pointer that did it,
 * so nothing is lost silently.
 *
 * ⚠ `ctrl` on a folder is a no-op, NOT a clear: Ctrl is "add to the set", and a
 * folder cannot join it, so the set is left exactly as it was.
 */
export function markClick(
  marked: ReadonlySet<string>,
  entry: DirEntry,
  ctrl: boolean,
  allowMultiple: boolean,
): ReadonlySet<string> {
  if (!allowMultiple) return marked;
  if (entry.isDir) return ctrl ? marked : new Set();
  if (!ctrl) {
    // A plain click REPLACES the set, the way every file manager behaves;
    // otherwise ticks accumulate invisibly and Accept returns a surprise.
    return new Set([entry.path]);
  }
  const next = new Set(marked);
  if (next.has(entry.path)) next.delete(entry.path);
  else next.add(entry.path);
  return next;
}

/**
 * Is this row lit?
 *
 * ⚠⚠ **A file is lit by its TICK, a folder by the caret** — because those are
 * the two different things Accept does with them, and one highlight meaning
 * both is what let the dialog show three files and return two. In single-select
 * there are no ticks, so the caret is the whole story.
 */
export function rowIsLit(
  entry: DirEntry,
  selected: string | null,
  marked: ReadonlySet<string>,
  allowMultiple: boolean,
): boolean {
  if (!allowMultiple || entry.isDir) return selected === entry.path;
  return marked.has(entry.path);
}

/** What the accept button should DO, given everything the dialog knows. */
export type AcceptAction =
  /** Answer with the directory being browsed — folder mode's whole contract. */
  | { kind: "folder"; dir: string }
  /** Navigate into `path` rather than answering with it. */
  | { kind: "enter"; path: string }
  /** Answer with these files. */
  | { kind: "files"; paths: string[] }
  /** Save under this leaf name, once the caller has resolved the extension. */
  | { kind: "save" }
  /** Nothing to do — the button should have been disabled. */
  | { kind: "none" };

export function acceptAction(state: {
  mode: "open" | "save" | "folder";
  dir: string;
  selected: string | null;
  /** Whether `selected` names a directory. Null when it is not in the listing. */
  selectedIsDir: boolean;
  marked: ReadonlySet<string>;
  allowMultiple: boolean;
}): AcceptAction {
  // ⚠ In folder mode the answer is WHERE YOU ARE, not what is selected —
  // otherwise choosing a working folder would require selecting a file in it.
  if (state.mode === "folder") return { kind: "folder", dir: state.dir };
  if (state.mode === "save") return { kind: "save" };
  /**
   * ⚠ **Ticks OUTRANK the caret.** They are explicit, plural, and the only
   * thing here that can be lost; the caret is wherever the pointer last landed.
   * After `markClick` a lit folder and a ticked file cannot coexist except by
   * Ctrl-clicking a folder, and there the set is still the deliberate answer.
   */
  if (state.allowMultiple && state.marked.size > 0) return { kind: "files", paths: [...state.marked] };
  if (!state.selected) return { kind: "none" };
  if (state.selectedIsDir) return { kind: "enter", path: state.selected };
  /**
   * ⚠⚠ **In multi-select an un-ticked file is NOT an answer.** Ctrl-clicking
   * the last tick away used to leave `selected` pointing at it, so Accept
   * handed back the very file that had just been un-ticked — driven, and the
   * batch dialog read "1 file selected" with nothing lit. The button is
   * disabled in this state now (`acceptEnabled`), and this is the second half
   * of saying so.
   */
  if (state.allowMultiple) return { kind: "none" };
  return { kind: "files", paths: [state.selected] };
}

/**
 * Whether the accept button is live.
 *
 * ⚠ Derived from the SAME state as `acceptAction`, because a button that is
 * enabled for a state the action calls "none" is a button that does nothing
 * when pressed — which is how an un-tick came to look like it had not happened.
 */
export function acceptEnabled(state: {
  mode: "open" | "save" | "folder";
  name: string;
  selected: string | null;
  selectedIsDir: boolean;
  marked: ReadonlySet<string>;
  allowMultiple: boolean;
}): boolean {
  if (state.mode === "folder") return true;
  if (state.mode === "save") return state.name.trim().length > 0;
  if (state.allowMultiple) return state.marked.size > 0 || state.selectedIsDir;
  return state.selected !== null;
}

/* ── What DOUBLE-CLICKING a row does ──────────────────────────────────────── */

/**
 * What double-clicking a row should do — the other way out of the chooser.
 *
 * ⚠⚠ **This lives here because the two ways out disagreed, and only one of them
 * was watched.** `acceptAction` above was extracted and pinned by
 * `chooserDrift.test.ts`; the double-click rule was left inline in
 * `FileChooser.tsx`, where no gate in any of the three repos can see it. Draft
 * then lost a fix the Editor had made, and nobody noticed for a week:
 *
 * > **In FOLDER mode, double-clicking a FILE answered with the file.** Draft's
 * > `activate` read `if (e.isDir) goTo(...); if (isSave) setName(...); else
 * > chooseFile(e.path)`, and `chooseFile` in a non-save mode is
 * > `finish([path])`, unconditional. So `WORKFOLDER` and `TEMPLATEFOLDER` could
 * > be set to a file — and neither caller validates: both write it straight into
 * > a **persisted** setting. Reproduced in the shipped bundle on 2026-08-20.
 *
 * ⚠ The rows are not inert in any way that stops this. `.filedlg-row.is-inert`
 * is `opacity: 0.55` and nothing else — it DIMS a file in folder mode, it does
 * not stop the click reaching the handler. Looking disabled is not being
 * disabled.
 *
 * ⚠⚠ **The Accept BUTTON was right the whole time, and tested.** That is the
 * shape of the defect: a guard scoped to where the bug was FOUND rather than to
 * the rule. The fix is therefore the EXTRACTION, not the guard.
 */
export type ActivateAction =
  /** It is a directory — navigate into it rather than answering with it. */
  | { kind: "enter"; path: string }
  /** Save mode — put the leaf name in the name field, do not answer yet. */
  | { kind: "name"; name: string }
  /** Answer with this file. */
  | { kind: "files"; paths: string[] }
  /**
   * Do nothing at all.
   *
   * ⚠ Folder mode reaches this for every file, and that is the fix. A file
   * cannot answer a question whose only valid answer is a directory.
   */
  | { kind: "none" };

export function activateAction(state: {
  mode: "open" | "save" | "folder";
  entry: DirEntry;
}): ActivateAction {
  // ⚠ FIRST, and in every mode. Entering a folder is what a double-click means
  // wherever you are — including folder mode, which is how you get anywhere.
  if (state.entry.isDir) return { kind: "enter", path: state.entry.path };
  // ⚠⚠ The guard this exists for. Before it, this fell through to the `files`
  // answer below and set a drafter's working folder to a `.txt`.
  if (state.mode === "folder") return { kind: "none" };
  if (state.mode === "save") return { kind: "name", name: state.entry.name };
  return { kind: "files", paths: [state.entry.path] };
}
