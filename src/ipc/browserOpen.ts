/**
 * ## Reopening a document by path, in a browser — Open Recent and session restore
 *
 * ⚠⚠ **IN A BROWSER A "PATH" IS A DOWNLOAD'S NAME, AND NOTHING CAN READ IT BACK.**
 * Save / Save As record `{ path: "<name>.pdf" }` in Open Recent and the session —
 * the name the browser suggested for the download — and `openPath` then asked the
 * web server for it. A static host answers 404 ("Failed to load"); the dev server
 * answers its own index.html with status 200, which `openPath` then stored AS the
 * document's PDF copy before pdf.js failed to parse it. Found 2026-09-14 by the
 * web-preview inventory.
 *
 * ▶ What a browser CAN reopen is the copy the save itself kept: `adoptSavedPath`
 * embeds the saved PDF and writes the markups at `sidecarPath(<name>)`, in
 * IndexedDB (`browserSidecar.ts`). So that copy is tried first, then the server
 * (which is how a bundled document like `sample.pdf` opens), and when neither has
 * it the user is told what happened in words.
 *
 * ⚠ The copy WINS over the server: it is what the user last saved under that name.
 * ⚠ Desktop builds never call this — `openPath` reads real files there.
 */

import { isHandlePath } from "./browserFiles";

export interface BrowserOpenDeps {
  sidecarPath(path: string): Promise<string>;
  /** The embedded PDF copy, base64, or null. */
  loadPdfCopy(amedPath: string): Promise<string | null>;
  loadMarkups(amedPath: string): Promise<string | null>;
  /** The server's copy — throws when there is none, or it is not a PDF. */
  fetchPdf(path: string): Promise<ArrayBuffer>;
}

export type BrowserOpen =
  | { kind: "copy"; amedPath: string; pdfBase64: string; markupsRaw: string | null }
  | { kind: "fetched"; amedPath: string; pdfBytes: ArrayBuffer; markupsRaw: string | null };

/** The sentence a browser says when a recent document cannot be reopened. */
export function cannotReopen(name: string): string {
  return (
    `"${name}" was saved as a download, and a browser cannot open a file from your computer by its name. ` +
    "Use File ▸ Open… to choose it."
  );
}

export async function resolveBrowserOpen(path: string, deps: BrowserOpenDeps): Promise<BrowserOpen> {
  const amedPath = await deps.sidecarPath(path);
  /*
   * ⚠⚠ A NATIVE FILE (`fsa:` — browserFiles.ts) is read FIRST: it is the real file,
   * which may have changed since it was saved here. The kept copy is only the
   * fallback, when the handle is gone or permission is refused — and then the
   * refusal is what the user is told if there is no copy either.
   */
  if (isHandlePath(path)) {
    let failure: unknown;
    try {
      return { kind: "fetched", amedPath, pdfBytes: await deps.fetchPdf(path), markupsRaw: await deps.loadMarkups(amedPath) };
    } catch (e) {
      failure = e;
    }
    const copy = await deps.loadPdfCopy(amedPath);
    if (copy) return { kind: "copy", amedPath, pdfBase64: copy, markupsRaw: await deps.loadMarkups(amedPath) };
    throw failure instanceof Error ? failure : new Error(String(failure));
  }
  const pdfBase64 = await deps.loadPdfCopy(amedPath);
  if (pdfBase64) {
    return { kind: "copy", amedPath, pdfBase64, markupsRaw: await deps.loadMarkups(amedPath) };
  }
  let pdfBytes: ArrayBuffer;
  try {
    pdfBytes = await deps.fetchPdf(path);
  } catch {
    throw new Error(cannotReopen(path.split(/[\\/]/).pop() ?? path));
  }
  return { kind: "fetched", amedPath, pdfBytes, markupsRaw: await deps.loadMarkups(amedPath) };
}
