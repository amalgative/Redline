/**
 * Which open documents are READ-ONLY, and why — `spec.md` §63.6: "the canvas is read-only
 * and a banner says which of those it is, and who did it. ⚠ The tools are disabled rather
 * than failing on use."
 *
 * Keyed by the LOCAL document id. Set by `ui/huddleSession.ts` for a Huddle document that
 * is locked or removed, whose Huddle is finishing or finished, or whose attendee is View.
 * Enforced in two places, both here:
 * - the command history refuses edits, undo and redo on the ACTIVE read-only document
 *   (`History.guard`), and says why;
 * - a drawing tool armed while such a document is active falls back to Select, with the
 *   reason — so a tool is never armed only to have every stroke vanish.
 * ⚠ Navigation tools stay usable: a read-only canvas is still for looking at.
 */

import { create } from "zustand";
import { history } from "../engine/commands/history";
import { useDocumentsStore } from "./documentsStore";
import { useSceneStore, type ToolId } from "./sceneStore";
import { useAppStore } from "./store";

export interface ReadOnlyInfo {
  /** The banner's sentence. */
  message: string;
  /** Why, as a code: locked · removed · finishing · finished · view. */
  reason: string;
}

interface ReadOnlyState {
  docs: Record<string, ReadOnlyInfo>;
}

export const useReadOnlyStore = create<ReadOnlyState>(() => ({ docs: {} }));

export function setReadOnly(docId: string, info: ReadOnlyInfo | null): void {
  useReadOnlyStore.setState((s) => {
    if (info === null) {
      if (!(docId in s.docs)) return s;
      const { [docId]: _gone, ...docs } = s.docs;
      return { docs };
    }
    const prev = s.docs[docId];
    if (prev && prev.message === info.message && prev.reason === info.reason) return s;
    return { docs: { ...s.docs, [docId]: info } };
  });
  if (info && docId === useDocumentsStore.getState().activeDocId) dropDrawingTool(info.message);
}

/** The active document's read-only info, or null. */
export function activeReadOnly(): ReadOnlyInfo | null {
  const id = useDocumentsStore.getState().activeDocId;
  return id ? (useReadOnlyStore.getState().docs[id] ?? null) : null;
}

/** Tools that look, never write. Everything else creates, changes or erases something. */
export const LOOKING_TOOLS: ReadonlySet<ToolId> = new Set<ToolId>(["select", "pan", "zoom", "textselect", "loupe", "lasso"]);

function dropDrawingTool(why: string): void {
  const tool = useSceneStore.getState().activeTool;
  if (LOOKING_TOOLS.has(tool)) return;
  useSceneStore.getState().setActiveTool("select");
  useAppStore.getState().setNotice(why);
}

/* ⚠⚠ The document the COMMAND edits, when it says; the active one only when it does not.
   Judging the active one refused a carry-back into the user's own copy because the frozen
   Huddle copy was focused — and would let an edit aimed at a frozen copy through from
   another tab. Undo and redo are judged by the command they would reverse or replay. */
history.guard = (cmd) => {
  const id = cmd?.targetDocId ?? useDocumentsStore.getState().activeDocId;
  return id ? (useReadOnlyStore.getState().docs[id]?.message ?? null) : null;
};
history.onRefused = (why) => useAppStore.getState().setNotice(why);

/* A drawing tool armed on a read-only document goes back to Select — whichever surface armed
   it (toolbar, keyboard, menu, palette), because they all end in `setActiveTool`. */
useSceneStore.subscribe((s, prev) => {
  if (s.activeTool === prev.activeTool || LOOKING_TOOLS.has(s.activeTool)) return;
  const ro = activeReadOnly();
  if (ro) dropDrawingTool(ro.message);
});
/* …and switching TO a read-only document with a drawing tool armed does the same. */
useDocumentsStore.subscribe((s, prev) => {
  if (s.activeDocId === prev.activeDocId) return;
  const ro = activeReadOnly();
  if (ro) dropDrawingTool(ro.message);
});
