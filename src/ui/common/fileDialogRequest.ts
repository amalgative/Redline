/**
 * The seam between a COMMAND that needs a path and the surface that asks for one.
 *
 * ⚠⚠ **Draft browses the filesystem itself now, instead of opening a GTK
 * chooser.** A native dialog is styled by the toolkit and not by us, so it can
 * never look like the app — and on Linux the AppImage's own theme hook has
 * already been caught handing it the wrong variant (`lib.rs`). The established
 * CAD applications ship their own file dialogs for exactly this reason.
 *
 * ⚠ **A promise, not a callback, because `pickDrawing` is `await`ed from plain
 * async command code** that knows nothing about React. This module is the only
 * thing both halves import: `ipc/commands.ts` calls `requestFilePath`, the
 * mounted `<FileDialog/>` answers it. Same shape as `CommandSession.getPoint`,
 * which parks a command on a promise until a surface supplies the answer.
 */

/**
 * One entry in the format dropdown.
 *
 * ⚠ **A LIST, not one format, decided with the reason stated:** when support
 * for another file type is added, no new menu should have to be added with it.
 * A dialog that takes the format as data is a dialog that never needs changing
 * again — where one command per format means a new command, a new menu item and
 * a new place to forget, every time a writer is added.
 */
export interface FileFormat {
  /** What a drafter calls it — "Amalgative drawing", "DXF", "All files". */
  label: string;
  /** Lower-case, no dot. Empty means "anything", for the All-files row. */
  extensions: readonly string[];
}

/** Every file, whatever it is called. The row that makes a disk reachable. */
export const ALL_FILES: FileFormat = { label: "All files", extensions: [] };

export interface FileDialogRequest {
  /**
   * ⚠ **`folder` picks a DIRECTORY rather than a file**, which is what setting a
   * working folder needs. The same chooser, with the accept button answering
   * "where you are" instead of "what is selected" — a second dialog for it would
   * be a second place to fix everything found here.
   */
  mode: "open" | "save" | "folder";
  /** Window title — "Open Drawing", "Export DXF". */
  title: string;
  /**
   * The formats offered, first one selected.
   *
   * ⚠ **`ALL_FILES` is appended by the DIALOG, not by callers**, so no caller can
   * forget it. Before there was a picker at all, a file outside the filter was
   * not merely hidden but unreachable — which is exactly how SVG import broke:
   * it asked for the drawing filter and could therefore never show an `.svg`.
   */
  formats: readonly FileFormat[];
  /**
   * Open only: let several files be chosen at once.
   *
   * ⚠⚠ **Added for a batch operation, and deliberately NOT an editor idea.**
   * "Several files" is a chooser's own concept — nothing here learns what they
   * are for — so this stays portable and the same patch suits Draft. A host
   * that never asks for it is unaffected: absent means one, exactly as before.
   *
   * ⚠ Ignored in `save` and `folder` modes, where "several" is meaningless.
   */
  multiple?: boolean;
  /** Save only: the name to start with. */
  defaultName?: string;
  /** Where to open. Absent starts at the last directory used. */
  startDir?: string;
}

type Listener = (req: FileDialogRequest, resolve: (paths: string[] | null) => void) => void;

let listener: Listener | null = null;

/**
 * Mount the surface that answers requests. Returns its own unsubscribe.
 *
 * ⚠ **One listener, replaced rather than added to.** Two mounted dialogs would
 * both try to answer one request and the second `resolve` would be ignored
 * silently — the shape `CommandSession`'s prompt displacement already cost a
 * session to find.
 */
export function serveFileDialog(fn: Listener): () => void {
  listener = fn;
  return () => {
    if (listener === fn) listener = null;
  };
}

/** True when a surface is mounted to answer. */
export function fileDialogAvailable(): boolean {
  return listener !== null;
}

/**
 * Ask for a path. Resolves to the chosen path, or null if cancelled.
 *
 * ⚠ **Resolves NULL rather than throwing when nothing is mounted** — headless
 * use (a test, an export driven from a script) has no dialog, and every caller
 * already treats null as "cancelled" and stops. Throwing would turn a missing
 * surface into a failed SAVE.
 */
/**
 * How many requests are on screen waiting to be answered.
 *
 * ⚠ A COUNT rather than a boolean because `requestFilePaths` is the only thing
 * that knows, and nothing stops two callers asking: the count is right whichever
 * one is answered first, where a flag set by the second and cleared by the first
 * would report "no dialog" with one still open.
 */
let pending = 0;

export function requestFilePaths(req: FileDialogRequest): Promise<string[] | null> {
  const fn = listener;
  if (!fn) return Promise.resolve(null);
  return new Promise((resolve) => {
    let done = false;
    pending++;
    try {
      fn(req, (paths) => {
        // The dialog closing and a double-click landing can both answer; the
        // first one wins and the rest are dropped rather than re-resolving.
        if (done) return;
        done = true;
        pending--;
        resolve(paths && paths.length > 0 ? paths : null);
      });
    } catch (err) {
      // A surface that throws while opening never answers, so the count must
      // not be left standing — it would suspend the app's keyboard for good.
      if (!done) {
        done = true;
        pending--;
      }
      throw err;
    }
  });
}

/**
 * True while a chooser is on screen waiting for an answer.
 *
 * ⚠⚠ **The app's own keyboard shortcuts must stand down while it is.** The
 * chooser is modal on screen and was not modal to the KEYBOARD: `Viewport`'s
 * window-level handler only skipped events aimed at a text field, so with the
 * focus on a file row instead — one click, the ordinary way to pick a file —
 * every bare letter still switched the active tool, and **Delete deleted the
 * selected markup in the document behind the dialog.** Driven and counted: 74
 * markups, one Delete pressed inside an open chooser, 73 left, with the canvas
 * hidden behind the dialog the whole time.
 *
 * ⚠ `Ctrl+S` was the same hole with a worse end: it would ask for a SECOND path
 * while the first request was unanswered, and `serveFileDialog`'s single
 * listener is replaced rather than added to — so the first caller's promise
 * would never resolve and its save would hang, silently, forever.
 */
export function fileDialogShowing(): boolean {
  return pending > 0;
}

/**
 * Ask for ONE path. Resolves to the chosen path, or null if cancelled.
 *
 * ⚠ The single-path contract is kept as its own function rather than making
 * every caller index into an array — nine of the ten callers here want one
 * file, and `paths[0]` at each of them is nine chances to forget the null.
 */
export function requestFilePath(req: FileDialogRequest): Promise<string | null> {
  return requestFilePaths(req).then((paths) => paths?.[0] ?? null);
}

/**
 * The directory a chooser should open in: the last one used, then the drawing's
 * own folder, then home.
 *
 * ⚠ **Remembered across dialogs, which is the whole of why it is module state.**
 * A drafter who exports a DXF beside their drawing and then imports one expects
 * to be in the same place; a chooser that reopens at `$HOME` every time makes
 * them walk the tree again on every operation.
 */
let lastDir: string | null = null;

export function rememberDir(dir: string | null): void {
  if (dir) lastDir = dir;
}

export function recalledDir(): string | undefined {
  return lastDir ?? undefined;
}
