/**
 * Who a NEW markup is by — the one place that decides it.
 *
 * ⚠⚠ It was decided in FOURTEEN places, each `settings.signature.name || "user"`. In a
 * Huddle that credits every attendee's markup to whatever their app's signature says —
 * "user", for anyone who never set one — so the finished Huddle's report (§63.8, "the
 * artefact people take to a meeting") could not say who said what. Found by
 * `probe-huddle-finish.mjs`, whose downloaded report read `user` against an attendee's
 * rectangle. ▶ `authorStore.test.ts` fails if the pattern is copied back anywhere.
 *
 * A document bound to a Huddle room authors as the person's HUDDLE identity (set by
 * `ui/huddleSession.ts` on bind, cleared on close); everything else as before.
 */
import { create } from "zustand";
import { useDocumentsStore } from "./documentsStore";
import { useSettingsStore } from "./settingsStore";

interface AuthorState {
  /** Local document id → the name markups made in it are by. */
  byDoc: Record<string, string>;
}

export const useAuthorStore = create<AuthorState>(() => ({ byDoc: {} }));

export function setDocumentAuthor(docId: string, name: string | null): void {
  useAuthorStore.setState((s) => {
    if (name === null || name.trim() === "") {
      const { [docId]: _gone, ...byDoc } = s.byDoc;
      return { byDoc };
    }
    return { byDoc: { ...s.byDoc, [docId]: name.trim() } };
  });
}

/** The author of a markup made now in `docId` (default: the active document). */
export function currentAuthor(docId?: string | null): string {
  const id = docId === undefined ? useDocumentsStore.getState().activeDocId : docId;
  const bound = id ? useAuthorStore.getState().byDoc[id] : undefined;
  return bound || useSettingsStore.getState().settings.signature.name || "user";
}
