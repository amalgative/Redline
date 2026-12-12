import { create } from "zustand";
import {
  EMPTY_SESSION,
  canReopen,
  filesToReopen,
  recordClose,
  recordFolder,
  recordOpen,
  recordPage,
  startSession,
  type SessionFile,
  type SessionState,
} from "../engine/documents/session";

interface SessionStore {
  session: SessionState;
  /** Rotate last launch's files into `previous` and begin a fresh session. */
  begin: (now: number) => void;
  /** Replace the whole session (hydrating from disk). */
  hydrate: (s: SessionState) => void;
  open: (file: { path: string; name: string }) => void;
  page: (path: string, page: number) => void;
  close: (path: string) => void;
  /** Remember the folder the Folder panel is browsing (null = none). */
  setFolderDir: (dir: string | null) => void;
  /** The previous session's files, in the order they were opened. */
  toReopen: () => SessionFile[];
  canReopen: () => boolean;
}

/**
 * The app session (Feature_list.md §1662) — which files were open between one
 * launch and the next, and where each was.
 *
 * A thin store over `engine/documents/session.ts`; every rule lives there, so
 * the rotation that makes the feature work is unit-tested rather than tangled
 * with React lifecycles. ⚠ Hydrating must happen BEFORE `begin`, or the launch
 * rotates an empty in-memory session and throws away what was on disk.
 */
export const useSessionStore = create<SessionStore>((set, get) => ({
  session: EMPTY_SESSION,
  begin: (now) => set((s) => ({ session: startSession(s.session, now) })),
  hydrate: (session) => set({ session }),
  open: (file) => set((s) => ({ session: recordOpen(s.session, file) })),
  page: (path, page) => set((s) => ({ session: recordPage(s.session, path, page) })),
  close: (path) => set((s) => ({ session: recordClose(s.session, path) })),
  setFolderDir: (dir) => set((s) => ({ session: recordFolder(s.session, dir) })),
  toReopen: () => filesToReopen(get().session),
  canReopen: () => canReopen(get().session),
}));
