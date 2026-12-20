import { useCallback, useEffect, useRef, useState } from "react";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { Select } from "./Select";
import { Toggle } from "./Toggle";
import {
  formatModified,
  formatSize,
  joinPath,
  renameForFormat,
  resolveSaveName,
  visibleEntries,
  type DirEntry,
} from "./fileDialogModel";
import {
  ALL_FILES,
  recalledDir,
  rememberDir,
  serveFileDialog,
  type FileDialogRequest,
} from "./fileDialogRequest";
import { acceptAction, acceptEnabled, markClick, rowIsLit } from "./fileDialogAccept";

/**
 * Draft's own Open / Save dialog (spec.md §13).
 *
 * ⚠⚠ **It exists because a native chooser cannot be made to look like the app.**
 * GTK styles its own dialog, and on Linux the AppImage's bundled theme hook was
 * caught handing it the wrong variant outright — a white file chooser against a
 * dark app, reported from the desktop build. AutoCAD ships its own dialog for
 * the same reason. `fileDialogModel.ts` holds every rule this renders, so the
 * decisions are tested without a window and this file stays wiring.
 *
 * ⚠ **Mounted once, by `App`**, and it answers `requestFilePath`. A command
 * awaiting a path knows nothing about React; the promise is what joins them.
 */
/**
 * What the chooser needs from its HOST to reach a filesystem.
 *
 * ⚠⚠ **An adapter, so this component belongs to no application.** It was written
 * importing Draft's `ipc/commands` and settings store directly, which made it
 * Draft's forever — and the owner asked for Editor and Manage to be able to use it.
 * Each of these is a thin wrapper over a Tauri command in the host app; nothing
 * here knows that, and nothing here may.
 */
export interface ChooserFs {
  listDir(path: string): Promise<DirEntry[]>;
  /** `[label, path]` for the sidebar. Only folders that EXIST. */
  userPlaces(): Promise<[string, string][]>;
  pathExists(path: string): Promise<boolean>;
  parentDir(path: string): Promise<string | null>;
  makeDir(path: string): Promise<void>;
  isDir(path: string): Promise<boolean>;
  /** ⚠ Must refuse to overwrite — see the Rust command's note. */
  rename(from: string, to: string): Promise<void>;
  /**
   * ⚠ Moves to the host's TRASH — recoverable, not a delete. A host that
   * cannot trash must REPORT, never fall back to destroying the file.
   */
  remove(path: string): Promise<void>;
  createFile(path: string): Promise<void>;
  /**
   * One line ABOUT the selected file, or null for nothing to say.
   *
   * ⚠⚠ **Deliberately a string, and deliberately optional.** Draft wants to show
   * a drawing's §18 branch and latest version here — but "branch" is Draft's
   * idea, and a chooser that knew about it would stop being portable the moment
   * it did. The host answers whatever its files mean; this only finds room for
   * the answer. `portable.test.ts` is what keeps that honest IN DRAFT, where that
   * gate lives; ⚠ nothing in THIS repo enforces it, and `FileChooser.tsx` is
   * deliberately unpinned here, so the rule is a convention on this side.
   * Corrected 2026-08-28 — it read as a live guard on this tree and is not one.
   */
  describeSelection?(path: string): Promise<string | null>;
}

/**
 * Something the HOST draws about the selected file, or nothing.
 *
 * ⚠⚠ **A component rather than data, and that is the whole design.** Draft shows
 * a drawing's version tree here — but a tree is §18's shape, drawn from a
 * summary this file must never learn to read. Handing back a node means the
 * chooser needs to know nothing about branches, nothing about SQLite, and
 * nothing about loading: the host's component does its own fetching and its own
 * empty state. `portable.test.ts` is what keeps that from eroding IN DRAFT; ⚠ as
 * above, this repo has no such gate. Corrected 2026-08-28.
 *
 * ⚠ **The chooser gives it ROOM and no more.** It does not ask how tall the
 * preview is or what it means, so a host that returns null for most files costs
 * nothing.
 */
export type ChooserPreview = (path: string) => React.ReactNode;

/**
 * The host's preferences, passed in rather than read from a store.
 *
 * ⚠ **Favourites come in as a value and go out as a callback**, so the chooser
 * never learns where they are kept. Draft keeps them in `settings.json`; another
 * app may keep them anywhere, and neither has to tell this file.
 */
export interface ChooserPrefs {
  /** Where to start when nothing better is known. Empty for "no opinion". */
  workingFolder?: string;
  favourites: readonly string[];
  onFavouritesChange(next: string[]): void;
  /** Recently used paths, newest first. */
  recent: readonly string[];
}

/**
 * ⚠⚠ **THE HOST'S BUTTON VOCABULARY, AND IT IS REQUIRED RATHER THAN DEFAULTED.**
 *
 * This component used to hardcode `className="btn"` on all eighteen of its
 * buttons, and `btn` means opposite things in the apps that take it: **Draft's
 * `.btn` is NEUTRAL, Sequence's and Redline's is the ACCENT FILL.** One
 * identical file therefore produced opposite symptoms — in Draft the affirming
 * action had no emphasis; in Sequence and Redline the DISMISSING one had all of
 * it, and the navigation arrows rendered as accent-filled buttons alongside.
 * Measured in Sequence's running app: Back, Forward, `Open`, `Cancel` and
 * `Keep it` all `rgb(0,162,255)`, the last of those sitting beside a red
 * `Move to Trash` while shouting just as loudly as it.
 *
 * ⚠ **Required, not optional with a `"btn"` default.** A default would let a
 * host take this component and silently keep the defect, which is exactly the
 * failure the `updater` module was caught making the same day: a host satisfied
 * its four-name CSS contract in full and still rendered both footer buttons
 * identically. **A list of class names cannot promise an appearance.** Making
 * the caller name its own vocabulary is what turns a silent assumption into a
 * compile error.
 *
 * Sequence and Redline: `tool` / `btn` / `btn btn-danger`.
 * Draft: `btn` / `btn btn-primary` / `btn btn-danger`.
 */
export function FileChooser({
  fs,
  prefs,
  preview,
  neutralButtonClass,
  affirmingButtonClass,
  dangerButtonClass,
}: {
  fs: ChooserFs;
  prefs: ChooserPrefs;
  preview?: ChooserPreview;
  /** Navigation, toolbar actions and every dismissal — recedes. */
  neutralButtonClass: string;
  /** Open, Save, Rename, Create — the one action the surface is FOR. */
  affirmingButtonClass: string;
  /** ⚠ Destructive and irreversible only: Move to Trash, Replace. */
  dangerButtonClass: string;
}) {
  const [req, setReq] = useState<FileDialogRequest | null>(null);
  const resolveRef = useRef<((paths: string[] | null) => void) | null>(null);
  /**
   * The extra files ticked in `multiple` mode, beyond `selected`.
   *
   * ⚠ Kept BESIDE `selected` rather than replacing it: `selected` still
   * drives the preview, the name field and the context menu, all of which are
   * about one file. This only answers "what does Accept return".
   */
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());

  const [dir, setDir] = useState("/");
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [places, setPlaces] = useState<[string, string][]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [showHidden, setShowHidden] = useState(false);
  const [confirmOverwrite, setConfirmOverwrite] = useState<string | null>(null);
  const [formatIndex, setFormatIndex] = useState(0);
  const [pathText, setPathText] = useState("");
  const [newFolder, setNewFolder] = useState<string | null>(null);
  /**
   * ⚠ **Two stacks, not an index into one list** — browser semantics, which is
   * what a Back button trains a hand to expect: going somewhere new after Back
   * discards what was Forward, rather than stranding a branch nobody can reach.
   */
  const [back, setBack] = useState<string[]>([]);
  const [forward, setForward] = useState<string[]>([]);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: DirEntry | null } | null>(null);
  const [renaming, setRenaming] = useState<{ path: string; name: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<DirEntry | null>(null);
  const [newFile, setNewFile] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const favourites = prefs.favourites;
  const recent = prefs.recent;
  const nameRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async (target: string) => {
    try {
      const rows = await fs.listDir(target);
      setEntries(rows);
      setDir(target);
      setPathText(target);
      setError(null);
      setSelected(null);
      /**
       * ⚠⚠ **The ticks are cleared with the listing, and they were not.**
       * `marked` outlived the folder it was made in: two files ticked here,
       * navigate away, and Open in a folder where NOTHING was lit still
       * returned the two left behind — driven, and the batch dialog read "2
       * files selected" over a folder holding one file. A tick is about a row
       * on screen, so it cannot outlive the rows.
       *
       * ⚠ This clears on a refresh too (`goToTyped` re-`load`s the same
       * folder). That is the same answer as `setSelected(null)` above and for
       * the same reason: the rows have been replaced, so nothing may claim to
       * point at one of the old ones.
       */
      setMarked(new Set());
      rememberDir(target);
    } catch (err) {
      // ⚠ The listing fails and the dialog STAYS. A folder that cannot be read
      // is the one thing a drafter needs told, and closing on it would look
      // like a cancelled command.
      setError(String(err));
    }
  }, []);

  /** Go somewhere, remembering where we were. Back/Forward use `load` directly. */
  const goTo = useCallback(
    async (target: string, from: string) => {
      if (target === from) return;
      setBack((b) => (from ? [...b, from] : b));
      // Navigating somewhere new abandons the forward branch, as a browser does.
      setForward([]);
      await load(target);
    },
    [load],
  );


  useEffect(
    () =>
      serveFileDialog((request, resolve) => {
        resolveRef.current = resolve;
        setReq(request);
        setName(request.defaultName ?? "");
        setConfirmOverwrite(null);
        setFormatIndex(0);
        setNewFolder(null);
        /**
         * ⚠ **The places are AWAITED and used from the result, never read back
         * out of state.** The first version kicked off `fs.userPlaces()` and then
         * chose the starting directory from the `places` variable in the same
         * handler — which is the render's stale copy, still empty. Every first
         * Open landed at `/`, which for a drawing filter shows an empty list and
         * reads as "there are no drawings on this machine". Found by opening the
         * dialog in the built app; nothing in the types objects to it.
         */
        void (async () => {
          let found: [string, string][] = [];
          try {
            found = await fs.userPlaces();
          } catch {
            found = [];
          }
          setPlaces(found);
          // Home is `user_places`'s first entry, and the right place to start
          // when nothing better is remembered.
          // ⚠ Last used, then the WORKING FOLDER, then home. The working folder
          // is a drafter's project; falling straight to home would make them
          // walk the same tree every morning.
          const working = prefs.workingFolder;
          /**
           * ⚠⚠ **`recalledDir()` was written and never read.** `load` calls
           * `rememberDir` on every navigation and `recalledDir` was exported for
           * exactly this line — its own note says module state exists so that "a
           * drafter who exports a DXF beside their drawing and then imports one
           * expects to be in the same place". This chain skipped it, so the
           * remembered directory could not affect anything: Open in a folder,
           * then Save As, and you were back at `$HOME` walking the tree again.
           * Seen in the built app — Open from a scratch folder, Save As opened at
           * `/home/dev` — and the comment below already claimed otherwise.
           */
          await load(
            request.startDir ?? recalledDir() ?? (working || undefined) ?? found[0]?.[1] ?? "/",
          );
        })();
      }),
    [load],
  );

  /**
   * Describe whatever is selected.
   *
   * ⚠ **Guarded against the answer arriving late.** Selection moves with the
   * arrow keys, so several of these can be in flight; without the check a slow
   * one lands after a faster one and labels the wrong file. `stale` is the
   * cheapest correct answer — the request cannot be cancelled, but its result
   * can be ignored.
   */
  useEffect(() => {
    const describe = fs.describeSelection;
    if (!describe || !selected) {
      setDetail(null);
      return;
    }
    let stale = false;
    setDetail(null);
    void describe(selected)
      .then((text) => {
        if (!stale) setDetail(text);
      })
      .catch(() => {
        // A description is a courtesy; failing to produce one costs nothing.
        if (!stale) setDetail(null);
      });
    return () => {
      stale = true;
    };
  }, [selected, fs]);

  // The name field is where a Save begins, and the list is where an Open does.
  useEffect(() => {
    if (req?.mode === "save") nameRef.current?.select();
  }, [req]);

  if (!req) return null;

  // ⚠ ALL_FILES is appended HERE so no caller can forget it. Without a row that
  // matches everything, a file outside the filter is not merely hidden but
  // unreachable — which is exactly how SVG import broke.
  const formats = [...req.formats, ALL_FILES];
  const format = formats[Math.min(formatIndex, formats.length - 1)];
  const rows = visibleEntries(entries, format.extensions, showHidden);
  const isSave = req.mode === "save";
  const isFolder = req.mode === "folder";
  // ⚠ Open only. "Several" is meaningless for a save name or a folder pick.
  const allowMultiple = !!req.multiple && !isSave && !isFolder;
  const pinned = favourites.includes(dir);
  // The selected file's own leaf name, so Rename can tell an edit from the
  // name as listed. Null selection reads as "" and disables the button.
  const selectedLeaf = selected ? (selected.split("/").pop() ?? "") : "";
  /**
   * Is the caret on a folder? Read off the ROW rather than asked of the host,
   * so Accept stays synchronous.
   *
   * ⚠ A path not in `rows` reads as a file, which is right for the one way that
   * happens: the Recent buttons select a file and load its parent, and a file
   * outside the current filter is still a file.
   */
  const selectedIsDir = !!rows.find((r) => r.path === selected)?.isDir;

  /**
   * History, as functions rather than inline in the buttons — ⚠ the mouse's
   * Back/Forward must move the SAME stacks, and a second copy of "pop one, push
   * the other" is how the two ends drift until neither stack ever empties.
   */
  const goBack = () => {
    const prev = back[back.length - 1];
    if (!prev) return;
    setBack((b) => b.slice(0, -1));
    setForward((f) => [...f, dir]);
    void load(prev);
  };
  const goForward = () => {
    const next = forward[forward.length - 1];
    if (!next) return;
    setForward((f) => f.slice(0, -1));
    setBack((b) => [...b, dir]);
    void load(next);
  };
  const now = Date.now();

  const finish = (paths: string[] | null) => {
    resolveRef.current?.(paths);
    resolveRef.current = null;
    setReq(null);
    setConfirmOverwrite(null);
    setMarked(new Set());
  };

  const chooseFile = async (path: string) => {
    if (!isSave) return finish([path]);
    // ⚠ Overwriting is CONFIRMED, and this is the only place that can ask —
    // the writer behind it takes a path and does as it is told.
    if (await fs.pathExists(path)) return setConfirmOverwrite(path);
    finish([path]);
  };

  /**
   * ⚠ **The decision is `acceptAction`'s and this is only the doing of it.**
   * Four different wrong answers came out of this function — a folder returned
   * as a document, a file returned as a folder, an un-ticked file returned, and
   * ticks from a folder nobody was looking at — none of which any test could
   * reach while the rules lived inside a component with no DOM to render it in.
   */
  const accept = async () => {
    const action = acceptAction({
      mode: req.mode,
      dir,
      selected,
      selectedIsDir,
      marked,
      allowMultiple,
    });
    switch (action.kind) {
      case "folder":
        return finish([action.dir]);
      case "save": {
        const leaf = resolveSaveName(name, format.extensions[0] ?? "");
        if (!leaf) return;
        await chooseFile(joinPath(dir, leaf));
        return;
      }
      case "enter":
        return goTo(action.path, dir);
      case "files":
        // ⚠ Several files answer as several, and `chooseFile` is skipped
        // deliberately: its only extra job is the overwrite prompt, which is a
        // SAVE concern, and `multiple` is open-only. One file still goes
        // through it, because a single Open must still be able to ask.
        if (action.paths.length > 1) return finish(action.paths);
        return chooseFile(action.paths[0]);
      case "none":
        return;
    }
  };

  /** Go to a typed path: a folder is navigated into, a file is chosen. */
  const goToTyped = async () => {
    const target = pathText.trim();
    if (!target) return;
    if (await fs.isDir(target)) {
      /**
       * ⚠⚠ **Submitting the path you are ALREADY at is a REFRESH.** `goTo`
       * returns early when the target equals where you are — right for a
       * navigation, because pushing the same folder onto the Back stack would
       * make Back do nothing — but it left the chooser with no way to re-read a
       * folder at all. A file written while the dialog was open could not be
       * seen without navigating away and coming back, and the obvious gesture
       * for "look again", which is Enter in the location bar, was the one that
       * did nothing.
       *
       * ⚠ `load` rather than `goTo`: a refresh is not a move, so it must not
       * touch the Back and Forward stacks. That is the whole difference between
       * the two functions and the reason both exist.
       */
      if (target === dir) return load(dir);
      return goTo(target, dir);
    }
    // ⚠ A typed FILE is an answer, not an error. Somebody who pastes the full
    // path of a drawing has said which one they want more precisely than any
    // amount of clicking would.
    if (await fs.pathExists(target)) {
      /**
       * ⚠⚠ **Except in folder mode, where the answer is the folder it is IN.**
       * This path accepted the file outright — driven by typing a `.txt` into
       * the Folder panel's chooser, which then reported `Not a directory (os
       * error 20)` and kept showing the previous listing underneath. Going to
       * the parent honours the same reading as the comment above (a pasted path
       * says where you want to be, precisely) without being able to answer with
       * the one thing this mode may never return.
       */
      if (isFolder) {
        const up = await fs.parentDir(target);
        if (up) return goTo(up, dir);
        setError(`Not a folder: ${target}`);
        return;
      }
      if (isSave) setName(target.split("/").pop() ?? "");
      else await chooseFile(target);
      return;
    }
    setError(`No such file or folder: ${target}`);
  };

  /** Rename, refusing an empty name and reporting a refusal from the host. */
  const doRename = async () => {
    if (!renaming) return;
    const leaf = renaming.name.trim();
    if (!leaf) return;
    const target = joinPath(dir, leaf);
    try {
      await fs.rename(renaming.path, target);
      setRenaming(null);
      await load(dir);
      setSelected(target);
    } catch (err) {
      // ⚠ Reported and the prompt KEPT, so the name they typed is still there
      // to correct — "already exists" is the common case and retyping it is the
      // last thing they want.
      setError(String(err));
    }
  };

  const doDelete = async () => {
    if (!confirmDelete) return;
    try {
      await fs.remove(confirmDelete.path);
      setConfirmDelete(null);
      await load(dir);
    } catch (err) {
      setError(String(err));
      setConfirmDelete(null);
    }
  };

  const doCreateFile = async () => {
    if (newFile === null) return;
    const leaf = newFile.trim();
    if (!leaf) return;
    try {
      await fs.createFile(joinPath(dir, leaf));
      setNewFile(null);
      await load(dir);
      setSelected(joinPath(dir, leaf));
    } catch (err) {
      setError(String(err));
    }
  };

  /**
   * The right-click menu. `entry` is null when empty space was clicked.
   *
   * ⚠ **Delete is last and separated.** It is the one item here with no undo,
   * and putting it against the edge of the menu rather than beside Rename is
   * the cheapest thing that stops a slipped click from being irreversible.
   */
  const contextItems = (entry: DirEntry | null): ContextMenuItem[] => {
    const onEntry: ContextMenuItem[] = entry
      ? [
          {
            label: entry.isDir ? "Open folder" : "Choose",
            onClick: () => void activate(entry),
          },
          {
            label: "Rename…",
            onClick: () => setRenaming({ path: entry.path, name: entry.name }),
          },
        ]
      : [];
    return [
      ...onEntry,
      { label: "New folder…", onClick: () => setNewFolder(""), separatorBefore: onEntry.length > 0 },
      { label: "New file…", onClick: () => setNewFile("") },
      { label: "Refresh", onClick: () => void load(dir) },
      ...(entry
        ? [
            {
              label: "Delete…",
              onClick: () => setConfirmDelete(entry),
              separatorBefore: true,
            },
          ]
        : []),
    ];
  };

  const activate = async (e: DirEntry) => {
    if (e.isDir) return goTo(e.path, dir);
    /**
     * ⚠⚠ **A FILE cannot answer a folder request.** Double-clicking one used to
     * close this dialog with the file's path as the chosen folder: driven, and
     * the batch behind it wrote `Not a directory (os error 20)` across the
     * title bar. Files stay listed here — "which folder holds my PDFs" is the
     * question a person is answering when they choose an output folder — but
     * they are inert, and `.is-inert` is what says so on screen.
     */
    if (isFolder) return;
    if (isSave) setName(e.name);
    else await chooseFile(e.path);
  };

  return (
    <div className="modal-backdrop" onClick={() => finish(null)}>
      <div
        className="modal modal-wide filedlg"
        onClick={(ev) => ev.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={req.title}
        onKeyDown={(ev) => {
          if (ev.key === "Tab") {
            const nodes = [
              ...ev.currentTarget.querySelectorAll<HTMLElement>(
                'button:not(:disabled), a[href], input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
              ),
            ].filter((el) => el.offsetParent !== null);
            if (nodes.length > 0) {
              const cur = nodes.indexOf(document.activeElement as HTMLElement);
              const next = ev.shiftKey
                ? cur <= 0 ? nodes.length - 1 : cur - 1
                : cur < 0 || cur >= nodes.length - 1 ? 0 : cur + 1;
              ev.preventDefault();
              nodes[next]!.focus();
            }
            return;
          }
          if (ev.key === "Escape") {
            /**
             * ⚠⚠ **Escape closes the INNERMOST thing open, not the dialog.**
             * Found by driving: opening the format dropdown and pressing Escape
             * to dismiss it cancelled the whole Save — losing the name typed and
             * the folder navigated to, for pressing the key that everywhere else
             * means "never mind, not that".
             *
             * ⚠ **A `Select` renders its list through a PORTAL**, so it is not a
             * DOM ancestor of this handler and cannot stop the event on its way
             * up. Asking the document whether a popup is open is what answers
             * "is something nearer than me listening" — inspecting the event's
             * target cannot, because the target is outside this tree.
             */
            if (document.querySelector(".uisel-popup")) return;
            ev.stopPropagation();
            finish(null);
            return;
          }
          /**
           * ⚠ **Enter accepts from anywhere in the dialog, not only the name
           * field.** Found by driving: with focus away from that field, Enter
           * did nothing and the button had to be clicked — in a dialog that had
           * just been given arrow keys and type-ahead, which is exactly where a
           * drafter's hands would be.
           *
           * ⚠ **Skipped when something nearer has already answered.** The path
           * box navigates, the list opens a folder, a `Select` chooses an
           * option, and a button turns Enter into its own click. Accepting on
           * top of any of those makes one keypress do two things — which on a
           * Save that overwrites is the worst possible pair.
           */
          if (ev.key !== "Enter" || ev.defaultPrevented) return;
          // A `Select` with its list OPEN owns Enter — that keypress is choosing
          // an option, not accepting the dialog. Same portal problem as Escape,
          // so the same question: ask the document, not the target.
          if (document.querySelector(".uisel-popup")) return;
          const el = ev.target as HTMLElement;
          /**
           * ⚠ **A CLOSED `Select` does NOT swallow Enter, and the first version
           * of this fix got that wrong.** It skipped `.uisel` outright, which
           * left the exact case that prompted it — focus on the format dropdown,
           * Enter, nothing happens — still dead. Verified by driving, which is
           * also the only way it was ever going to be noticed.
           *
           * Real buttons keep their own Enter, because Enter on Cancel must
           * cancel rather than save. The select TRIGGER is a button too, hence
           * the exception rather than a plain button check.
           */
          if (el.closest("button") && !el.closest(".uisel")) return;
          ev.preventDefault();
          void accept();
        }}
      >
        <header className="modal-head">
          <strong>{req.title}</strong>
          <span className="spacer" />
          {/* ⚠ The app's Toggle, not a raw checkbox. The owner's standing rule —
              a toggle wherever one is possible — and `Toggle`'s own note gives
              the reason: a checkbox says "include this in what I am about to
              do", a switch says "this mode is on", and showing hidden files is
              a mode. It also carries `role="switch"`, so a screen reader
              announces on/off rather than checked/unchecked. */}
          {/**
           * ⚠⚠ The app's own `Toggle` — a pill track that fills with the accent
           * colour and carries a SQUARE thumb. Five attempts to match this went
           * wrong in three different layers: `inline` (a toolbar width nothing
           * else uses), then a bare checkbox, then Settings' `label.frow` — and
           * the checkbox route was doomed because `input[type=checkbox]` is
           * styled as a SQUARE box, not a pill.
           *
           * ⚠ It was briefly correct at attempt 3 and never seen: that landed in
           * the round where `Ctrl+R` was silently not reloading the webview, so
           * every judgement made against the running app was against stale code.
           */}
          {/**
           * ⚠⚠ **`inline`, because this header is a horizontal bar.** Without it
           * `.ui-toggle`'s `width: 100%` swallowed the row: the title was
           * squeezed until "Save PDF" WRAPPED onto two lines, and the `.spacer`
           * had no space left to push with, so the switch sat mid-bar rather than
           * at the right edge. `Toggle`'s own prop note already had the answer —
           * "in a horizontal toolbar it makes the switch swallow every pixel of
           * free space… Toolbars pass `inline`" — and it records the same
           * measurement from Manage, 641px of 935.
           *
           * ⚠ The tempting fix is `.modal-head strong`, which is app-wide and
           * treats the symptom: constraining the title there ellipsised it to
           * "Save …" and moved the switch not one pixel.
           */}
          <Toggle inline label="Hidden files" checked={showHidden} onChange={setShowHidden} />
        </header>

        <div className="filedlg-crumbs">
          {/* ⚠ Back and Forward move WITHOUT recording, or the two buttons
              would fight each other: stepping back and then forward would push
              each step onto the other stack and neither would ever empty. */}
          <button
            className={neutralButtonClass}
            title="Back"
            aria-label="Back"
            disabled={back.length === 0}
            onClick={goBack}
          >
            ←
          </button>
          <button
            className={neutralButtonClass}
            title="Forward"
            aria-label="Forward"
            disabled={forward.length === 0}
            onClick={goForward}
          >
            →
          </button>
          <button
            className={neutralButtonClass}
            title="Up one folder"
            aria-label="Up one folder"
            onClick={async () => {
              const up = await fs.parentDir(dir);
              if (up && up !== dir) await goTo(up, dir);
            }}
          >
            ↑
          </button>
          {/* ⚠ Typing a path is the other half of reachability: the filter picker
              lets an unexpected FILE be seen, this lets an unexpected FOLDER be
              got to, and between them nothing on the disk is unreachable.
              ⚠ It spans the bar because the READ-ONLY breadcrumb trail that used
              to share this row is gone (the owner's call) — one address, editable,
              rather than the same path twice with only one of them usable. `↑`
              is what replaces climbing the trail by clicking a crumb. */}
          <input
            className="filedlg-path"
            aria-label="Path"
            value={pathText}
            spellCheck={false}
            onChange={(ev) => setPathText(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                void goToTyped();
              }
            }}
          />
          <button
            className={neutralButtonClass}
            title={pinned ? "Remove this folder from favourites" : "Add this folder to favourites"}
            aria-label={pinned ? "Remove from favourites" : "Add to favourites"}
            onClick={() =>
              prefs.onFavouritesChange(
                pinned ? favourites.filter((f) => f !== dir) : [...favourites, dir],
              )
            }
          >
            {pinned ? "★" : "☆"}
          </button>
          <button className={`${neutralButtonClass} filedlg-wide`} title="New folder" onClick={() => setNewFolder("")}>
            + Folder
          </button>
        </div>

        {/* ⚠ Mouse buttons 3/4 are Back/Forward on every file manager, and the
            browser reports them on `mouseup` as `button` 3 and 4. Bound on the
            dialog rather than the list so they work wherever the pointer is. */}
        <div
          className="filedlg-main"
          onMouseUp={(ev) => {
            if (ev.button === 3) {
              ev.preventDefault();
              goBack();
            } else if (ev.button === 4) {
              ev.preventDefault();
              goForward();
            }
          }}
        >
          <nav className="filedlg-places" aria-label="Places">
            {favourites.length > 0 && (
              <>
                <span className="filedlg-place-head">Favourites</span>
                {favourites.map((p) => (
                  <span key={p} className="filedlg-fav-row">
                    <button
                      className={"filedlg-place" + (p === dir ? " is-current" : "")}
                      title={p}
                      onClick={() => void goTo(p, dir)}
                    >
                      {p.split("/").filter(Boolean).pop() || p}
                    </button>
                    {/* ⚠ Unpinning lives WITH the favourite. A pinned folder that
                        can only be removed by editing settings.json is a door
                        that opens one way. */}
                    <button
                      className="filedlg-unpin"
                      title={`Remove ${p} from favourites`}
                      aria-label={`Remove ${p} from favourites`}
                      onClick={() =>
                        prefs.onFavouritesChange(favourites.filter((f) => f !== p))
                      }
                    >
                      ×
                    </button>
                  </span>
                ))}
              </>
            )}
            {recent.length > 0 && (
              <>
                <span className="filedlg-place-head">Recent</span>
                {/* The app already keeps this list for its own menu; showing it
                    here costs one read and saves the walk back to a folder the
                    drafter was in ten minutes ago. */}
                {recent.slice(0, 5).map((p) => (
                  <button
                    key={p}
                    className="filedlg-place filedlg-recent"
                    title={p}
                    onClick={() => {
                      setSelected(p);
                      void (async () => {
                        const up = await fs.parentDir(p);
                        if (up) await load(up);
                        setSelected(p);
                        if (isSave) setName(p.split("/").pop() ?? "");
                      })();
                    }}
                  >
                    {p.split("/").pop()}
                  </button>
                ))}
                <span className="filedlg-place-head">Places</span>
              </>
            )}
            {places.map(([label, path]) => (
              <button
                key={path}
                className={"filedlg-place" + (path === dir ? " is-current" : "")}
                onClick={() => void goTo(path, dir)}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* ⚠ Arrow keys, Enter and type-ahead, because this is a CAD app and
              the drafter's hands are already on the keyboard — the same argument
              §11.1 makes for every action being typeable. */}
          <div
            className="filedlg-list"
            role="listbox"
            aria-label="Files"
            tabIndex={0}
            ref={listRef}
            onContextMenu={(ev) => {
              // ⚠ Right-clicking EMPTY space is still a menu — that is where
              // "new folder" and "new file" are asked for, and an empty folder
              // is exactly when a drafter wants them.
              if (ev.target !== ev.currentTarget) return;
              ev.preventDefault();
              setMenu({ x: ev.clientX, y: ev.clientY, entry: null });
            }}
            onKeyDown={(ev) => {
              if (rows.length === 0) return;
              const at = rows.findIndex((r) => r.path === selected);
              if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
                ev.preventDefault();
                const next =
                  ev.key === "ArrowDown"
                    ? Math.min(rows.length - 1, at + 1)
                    : Math.max(0, at <= 0 ? 0 : at - 1);
                const row = rows[next];
                setSelected(row.path);
                if (!row.isDir && isSave) setName(row.name);
                return;
              }
              if (ev.key === "Enter") {
                ev.preventDefault();
                const row = rows[at];
                if (row) void activate(row);
                return;
              }
              // Type-ahead: jump to the next entry starting with the letter.
              if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
                const ch = ev.key.toLowerCase();
                const from = at + 1;
                const order = [...rows.slice(from), ...rows.slice(0, Math.max(0, from))];
                const hit = order.find((r) => r.name.toLowerCase().startsWith(ch));
                if (hit) setSelected(hit.path);
              }
            }}
          >
            {error && <p className="filedlg-error">{error}</p>}
            {!error && rows.length === 0 && (
              <p className="filedlg-empty">
                Nothing here matching {format.label}.
              </p>
            )}
            {rows.map((e) => (
              <div
                key={e.path}
                role="option"
                aria-selected={rowIsLit(e, selected, marked, allowMultiple)}
                className={
                  "filedlg-row" +
                  (e.isDir ? " is-dir" : "") +
                  // ⚠ A file in FOLDER mode is context, not a choice. It is
                  // listed because "does this folder hold my drawings" is the
                  // question being answered, and dimmed because double-clicking
                  // it does nothing at all.
                  (isFolder && !e.isDir ? " is-inert" : "") +
                  (rowIsLit(e, selected, marked, allowMultiple) ? " is-selected" : "")
                }
                onClick={(ev) => {
                  setSelected(e.path);
                  // ⚠ In EVERY mode, not just save: the name bar is what Rename
                  // edits, so an open-mode selection has to reach it too.
                  if (!e.isDir) setName(e.name);
                  // ⚠ The tick rules live in `fileDialogAccept`, where they can
                  // be tested — a folder is never ticked, and what a plain
                  // click does to the set is the whole of why it has a name.
                  setMarked((prev) => markClick(prev, e, ev.ctrlKey || ev.metaKey, allowMultiple));
                }}
                onDoubleClick={() => void activate(e)}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  setSelected(e.path);
                  setMenu({ x: ev.clientX, y: ev.clientY, entry: e });
                }}
              >
                <span className="filedlg-name">
                  {e.isDir ? "📁" : "📄"} {e.name}
                </span>
                <span className="filedlg-size">{formatSize(e.size, e.isDir)}</span>
                <span className="filedlg-when">{formatModified(e.modified, now)}</span>
              </div>
            ))}
          </div>

          {/* ⚠ **Keyed by the path**, so moving the selection remounts the
              host's component rather than leaving it showing the last file's
              history while it loads the next one's. Selection moves with the
              arrow keys, so that stale frame would be most of what a drafter
              sees. */}
          {/* ⚠ The column is held open from the moment a host supplies a
              preview at all, not from the first selection. Rendering it only
              once something is selected narrowed the file list by its whole
              width under the pointer that had just clicked a row — the same
              reflow the fixed width exists to prevent, moved to the one moment
              it is most disruptive. A host that offers previews has spent the
              width; when to spend it is not a second decision. */}
          {/**
           * ⚠⚠ NO `key={selected}`, and NOT conditional on a selection.
           * A changing key REMOUNTS the whole subtree on every click, so the
           * pager and zoom bar were destroyed and rebuilt each time — that is
           * the flash. Rendering `null` when nothing is picked did the same
           * from the other side: the controls vanished and came back. The
           * host's preview stays mounted and is handed "" for "no selection",
           * so the bar is furniture rather than something that appears.
           */}
          {preview && (
            <aside className="filedlg-preview">{preview(selected ?? "")}</aside>
          )}
        </div>

        <footer className="modal-foot filedlg-foot">
          <div className="filedlg-foot-fields">
          {/**
           * The selected file's name, editable — a save NAMES with it and an
           * open RENAMES with it.
           *
           * ⚠⚠ Enter still ACCEPTS, and renaming is a button on purpose. In open
           * mode the same keystroke would otherwise mean both "open this" and
           * "commit my edit", and the reading it took would be whichever the
           * code checked first — with the loser silently discarded or the wrong
           * file opened. The button is only live when the text actually differs.
           */}
          {!isFolder && (
            <div className="filedlg-foot-row">
              {!isSave && (
                <button
                  className={neutralButtonClass}
                  disabled={!selected || !name.trim() || name.trim() === selectedLeaf}
                  title="Rename the selected file"
                  onClick={async () => {
                    if (!selected) return;
                    try {
                      // ⚠ The Rust side REFUSES to overwrite and says so; this
                      // shows that refusal rather than swallowing it, because
                      // the alternative is a rename that silently destroyed a file.
                      await fs.rename(selected, joinPath(dir, name.trim()));
                      setSelected(null);
                      await goTo(dir, dir);
                    } catch (e) {
                      setError(String(e));
                    }
                  }}
                >
                  Rename
                </button>
              )}
              <input
                ref={nameRef}
                className="filedlg-nameinput"
                value={name}
                aria-label="File name"
                spellCheck={false}
                onChange={(ev) => setName(ev.target.value)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter") void accept();
                }}
              />
            </div>
          )}
          {/* ⚠ In SAVE mode this chooses the format WRITTEN, not merely what is
              listed — the owner's point that a new file type should not need a new
              command and a new menu entry. The typed name follows the choice. */}
          {/* ⚠ Its own row, spanning the dialog, below the name bar it acts on:
              in save mode changing it REWRITES that name's extension, so the
              two belong stacked and adjacent rather than at opposite ends of a
              single strip. */}
          {!isFolder && (
          <div className="filedlg-foot-row">
          <Select
            ariaLabel={isSave ? "Save as type" : "Files of type"}
            className="filedlg-format"
            value={String(formatIndex)}
            options={formats.map((f, i) => ({
              value: String(i),
              label: f.extensions.length
                ? `${f.label} (${f.extensions.map((e) => "." + e).join(", ")})`
                : f.label,
            }))}
            onChange={(v: string) => {
              const next = Number(v);
              const from = format.extensions[0] ?? "";
              const to = formats[next]?.extensions[0] ?? "";
              setFormatIndex(next);
              if (isSave) setName((n) => renameForFormat(n, from, to));
            }}
          />
          </div>
          )}
            {detail && <span className="filedlg-detail">{detail}</span>}
          </div>
          {/* ⚠ A COLUMN at the right, beside the fields rather than under them
              (the owner's call). Without a container of its own the footer's own
              column layout stretched each button across the whole dialog. */}
          <div className="filedlg-foot-actions">
            {/* ⚠ The primary action FIRST, so it lands beside the name bar it
                acts on; Cancel sits under it beside the format row. */}
            <button
              className={affirmingButtonClass}
              /* ⚠ Derived from the same state as `accept`, so the button is
                 never live for a state the action calls "none" — pressing Open
                 with every tick removed used to look like nothing happened,
                 while it in fact returned the file just un-ticked. */
              disabled={
                !acceptEnabled({
                  mode: req.mode,
                  name,
                  selected,
                  selectedIsDir,
                  marked,
                  allowMultiple,
                })
              }
              onClick={() => void accept()}
            >
              {isFolder ? "Choose Folder" : isSave ? "Save" : "Open"}
            </button>
            <button className={neutralButtonClass} onClick={() => finish(null)}>
              Cancel
            </button>
          </div>
        </footer>

        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            onClose={() => setMenu(null)}
            items={contextItems(menu.entry)}
          />
        )}

        {renaming && (
          <div className="filedlg-confirm">
            <p>
              Rename <strong>{renaming.path.split("/").pop()}</strong>
            </p>
            <input
              className="filedlg-nameinput"
              aria-label="New name"
              autoFocus
              value={renaming.name}
              spellCheck={false}
              onChange={(ev) => setRenaming({ ...renaming, name: ev.target.value })}
            />
            <div className="filedlg-confirm-actions">
              <button className={neutralButtonClass} onClick={() => setRenaming(null)}>
                Cancel
              </button>
              <button
                className={affirmingButtonClass}
                disabled={!renaming.name.trim()}
                onClick={() => void doRename()}
              >
                Rename
              </button>
            </div>
          </div>
        )}

        {newFile !== null && (
          <div className="filedlg-confirm">
            <p>New file in <strong>{dir.split("/").pop() || "/"}</strong></p>
            <input
              className="filedlg-nameinput"
              aria-label="New file name"
              autoFocus
              value={newFile}
              spellCheck={false}
              onChange={(ev) => setNewFile(ev.target.value)}
            />
            <div className="filedlg-confirm-actions">
              <button className={neutralButtonClass} onClick={() => setNewFile(null)}>
                Cancel
              </button>
              <button
                className={affirmingButtonClass}
                disabled={!newFile.trim()}
                onClick={() => void doCreateFile()}
              >
                Create
              </button>
            </div>
          </div>
        )}

        {confirmDelete && (
          <div className="filedlg-confirm">
            <p>
              Move <strong>{confirmDelete.name}</strong> to Trash?
              <br />
              {/* ⚠ The copy CHANGED with the mechanism. It read "this cannot be
                  undone — there is no trash", which was true of an unlink and is
                  now a lie: a warning that overstates is a warning a drafter
                  learns to click past. */}
              <span className="filedlg-note">You can restore it from your system Trash.</span>
            </p>
            <div className="filedlg-confirm-actions">
              <button className={neutralButtonClass} onClick={() => setConfirmDelete(null)}>
                Keep it
              </button>
              <button className={dangerButtonClass} onClick={() => void doDelete()}>
                Move to Trash
              </button>
            </div>
          </div>
        )}

        {newFolder !== null && (
          <div className="filedlg-confirm">
            <p>New folder in <strong>{dir.split("/").pop() || "/"}</strong></p>
            <input
              className="filedlg-nameinput"
              aria-label="New folder name"
              autoFocus
              value={newFolder}
              spellCheck={false}
              onChange={(ev) => setNewFolder(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter") ev.currentTarget.blur();
              }}
            />
            <div className="filedlg-confirm-actions">
              <button className={neutralButtonClass} onClick={() => setNewFolder(null)}>
                Cancel
              </button>
              <button
                className={affirmingButtonClass}
                disabled={!newFolder.trim()}
                onClick={() => {
                  const target = joinPath(dir, newFolder.trim());
                  void (async () => {
                    try {
                      await fs.makeDir(target);
                      setNewFolder(null);
                      await load(target);
                    } catch (err) {
                      // ⚠ Reported INSIDE the prompt, so the name they typed is
                      // still there to correct rather than retyped from scratch.
                      setError(String(err));
                      setNewFolder(null);
                    }
                  })();
                }}
              >
                Create
              </button>
            </div>
          </div>
        )}

        {confirmOverwrite && (
          <div className="filedlg-confirm">
            <p>
              <strong>{confirmOverwrite.split("/").pop()}</strong> already exists. Replace it?
            </p>
            <div className="filedlg-confirm-actions">
              <button className={neutralButtonClass} onClick={() => setConfirmOverwrite(null)}>
                Keep it
              </button>
              {/* ⚠ The DESTRUCTIVE action is not the primary one. Both were
                  accent-filled and indistinguishable, which on a confirm about
                  overwriting a drawing is the one place that must not be a
                  coin-toss. */}
              <button className={dangerButtonClass} onClick={() => finish([confirmOverwrite])}>
                Replace
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
