import { resolveLinkedFilePath } from "../../engine/links/resolveLinkedFile";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSessionStore } from "../../state/sessionStore";
import { useSetsStore } from "../../state/setsStore";

/** Resolve a cross-file link target path and open/jump via `shell.openRecent`. */
export function openLinkedFile(
  rawPath: string,
  page: number | undefined,
  activeDocId: string | null,
  openRecent: (path: string, page?: number) => unknown,
): void {
  const docs = useDocumentsStore.getState().documents;
  const activeDoc = activeDocId ? docs.find((d) => d.id === activeDocId) : undefined;
  const setEntries = useSetsStore.getState().set?.entries ?? [];
  const resolved = resolveLinkedFilePath(rawPath, {
    activeDocPath: activeDoc?.path ?? activeDoc?.amedPath ?? null,
    openDocs: docs.map((d) => ({
      id: d.id,
      name: d.name,
      path: d.path,
      amedPath: d.amedPath,
    })),
    setPaths: setEntries.map((e) => e.path).filter((p): p is string => Boolean(p)),
    folderDir: useSessionStore.getState().session.folderDir,
  });
  void openRecent(resolved, page);
}
