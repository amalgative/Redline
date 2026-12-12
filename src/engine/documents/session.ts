/**
 * "Reopen files from last session" (Feature_list.md §1662).
 *
 * > Opens all the files that were opened in the entire previous app session,
 * > from the time app was last opened to when it was closed. Each file is opened
 * > and viewed in the same way that it was when the file was closed.
 *
 * Pure model + serialization, so the rule that actually matters — what counts as
 * "the previous session" — is testable without a filesystem or a store.
 *
 * ## Why this is not the Recent Files list
 *
 * Recents is a rolling, capped, most-recent-first list of individual opens. A
 * SESSION is every file open between one launch and the next, reopened together
 * and *as they were*. They answer different questions ("what did I look at
 * lately?" vs "put me back where I was"), so a session records things recents
 * does not: the page you were on, and the order the files were opened in.
 *
 * ## The rotation is the whole feature
 *
 * ⚠ There must be TWO lists. On startup the current session is rotated into
 * `previous` and a fresh `current` is begun — if opens simply accumulated into
 * one list, then by the time the user reached for "last session" it would
 * already contain this session's files too, and the feature would reopen what is
 * open. The rotation happens exactly once per launch, which is why
 * `startSession` is idempotent per stored `startedAt`.
 *
 * ⚠ A session with no files must NOT overwrite `previous`. Launching the app,
 * opening nothing and quitting is the commonest way to lose the thing you wanted
 * back — and it is silent, because the menu entry simply goes grey.
 */

/** One document as it was when the session ended. */
export interface SessionFile {
  /** Source path — what makes it reopenable. */
  path: string;
  /** Display name, so the menu can list files without touching disk. */
  name: string;
  /** 0-based page the document was showing (§1662 "viewed in the same way"). */
  page: number;
  /** Order the file was opened in, so the restore rebuilds the same tab order. */
  order: number;
}

export interface SessionState {
  /** Files opened since this launch. */
  current: SessionFile[];
  /** The previous launch's files — what "Reopen" restores. */
  previous: SessionFile[];
  /** Epoch ms of the launch that produced `current`. Identifies the session. */
  startedAt: number;
  /**
   * The folder the Folder panel was last browsing (§1662's neighbour), or null.
   *
   * ⚠ **Here and NOT in `settings.json`.** Settings is the PORTABLE exported
   * template — a machine-specific absolute path in it would travel to another
   * machine and point at nothing. The session file is already per-machine and
   * already holds absolute paths, which is exactly what this is.
   *
   * ⚠ Not a `SessionFile`: it is a directory, it is not reopened as a document,
   * and it is one value rather than a list.
   */
  folderDir: string | null;
}

export const EMPTY_SESSION: SessionState = Object.freeze({
  current: [],
  previous: [],
  startedAt: 0,
  folderDir: null,
}) as SessionState;

/**
 * Begin a launch: rotate `current` into `previous` and start fresh.
 *
 * ⚠ Idempotent on `startedAt`. React strict mode double-invokes effects and a
 * hot reload re-runs module init; a second rotation would move the freshly
 * emptied `current` into `previous` and destroy the very list the user wants.
 * Calling this twice with the same `now` is therefore a no-op.
 *
 * ⚠ An empty `current` does not overwrite `previous`, so a launch where nothing
 * was opened preserves the session before it.
 */
export function startSession(state: SessionState, now: number): SessionState {
  if (state.startedAt === now) return state;
  const previous = state.current.length ? state.current : state.previous;
  // ⚠⚠ `folderDir` is CARRIED, not rotated. The launch rotation empties
  // `current`, and a field that is merely omitted here would be dropped on
  // every start — so the folder would persist perfectly all session and be gone
  // the one time it matters, with nothing to see in the file but an absent key.
  // This function rebuilds the object from scratch rather than spreading, which
  // is what makes the omission possible; the test asserts the carry.
  return { current: [], previous, startedAt: now, folderDir: state.folderDir };
}

/**
 * Remember the folder the Folder panel is browsing.
 *
 * ⚠ A no-op when unchanged. The panel re-browses whenever the user switches
 * back to Explorer, and writing on every re-browse would make the session file
 * churn (and the debounced save fire) for a folder that did not move.
 */
export function recordFolder(state: SessionState, dir: string | null): SessionState {
  if ((state.folderDir ?? null) === (dir ?? null)) return state;
  return { ...state, folderDir: dir ?? null };
}

/**
 * Record that a document is open.
 *
 * Re-opening a path already in this session UPDATES it rather than appending —
 * otherwise closing and reopening a file mid-session would restore it twice, as
 * two tabs of the same drawing.
 */
export function recordOpen(
  state: SessionState,
  file: { path: string; name: string; page?: number },
): SessionState {
  const existing = state.current.find((f) => f.path === file.path);
  if (existing) {
    // ⚠ The PAGE is deliberately left alone. Opening a document that is already
    // in this session is a duplicate open — the app focuses the existing tab
    // rather than moving anyone — so taking the caller's page here would reset a
    // remembered position to 0 every time. Page is owned by `recordPage`:
    // opening does not move you, navigating does.
    return {
      ...state,
      current: state.current.map((f) => (f.path === file.path ? { ...f, name: file.name } : f)),
    };
  }
  return {
    ...state,
    current: [
      ...state.current,
      { path: file.path, name: file.name, page: file.page ?? 0, order: state.current.length },
    ],
  };
}

/**
 * Update the page a document is showing.
 *
 * §1662's "viewed in the same way that it was when the file was closed" is the
 * reason this is tracked continuously rather than captured on close: a desktop
 * app is not reliably told it is closing, and a page recorded only at open time
 * would put every restore back on page 1.
 */
export function recordPage(state: SessionState, path: string, page: number): SessionState {
  if (!state.current.some((f) => f.path === path)) return state;
  return {
    ...state,
    current: state.current.map((f) => (f.path === path ? { ...f, page } : f)),
  };
}

/** Forget a document that has been closed — it is no longer part of the session. */
export function recordClose(state: SessionState, path: string): SessionState {
  const kept = state.current.filter((f) => f.path !== path);
  if (kept.length === state.current.length) return state;
  // Renumber, or a later restore reopens in gappy order.
  return { ...state, current: kept.map((f, i) => ({ ...f, order: i })) };
}

/** The previous session's files, in the order they were opened. */
export function filesToReopen(state: SessionState): SessionFile[] {
  return [...state.previous].sort((a, b) => a.order - b.order);
}

/** Whether the menu entry should be available at all. */
export function canReopen(state: SessionState): boolean {
  return state.previous.length > 0;
}

/**
 * Parse a persisted session, discarding anything malformed.
 *
 * ⚠ Returns EMPTY rather than throwing: this is read at startup, and a corrupt
 * entry must not stop the app from launching.
 */
export function parseSession(raw: unknown): SessionState {
  if (!raw || typeof raw !== "object") return EMPTY_SESSION;
  const o = raw as Record<string, unknown>;
  const list = (v: unknown): SessionFile[] => {
    if (!Array.isArray(v)) return [];
    return v
      .filter(
        (f): f is Record<string, unknown> =>
          !!f && typeof f === "object" && typeof (f as Record<string, unknown>).path === "string",
      )
      .map((f, i) => ({
        path: String(f.path),
        name: typeof f.name === "string" ? f.name : String(f.path).split("/").pop() || "Untitled",
        page: Number.isFinite(f.page) ? Math.max(0, Math.floor(Number(f.page))) : 0,
        order: Number.isFinite(f.order) ? Number(f.order) : i,
      }));
  };
  return {
    current: list(o.current),
    previous: list(o.previous),
    startedAt: Number.isFinite(o.startedAt) ? Number(o.startedAt) : 0,
    // ⚠ Absent in every session file written before this existed, which is the
    // normal case on first run after an update — not a corruption.
    folderDir: typeof o.folderDir === "string" && o.folderDir ? o.folderDir : null,
  };
}

export function serializeSession(state: SessionState): string {
  return JSON.stringify(state);
}
