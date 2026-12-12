/**
 * The webview's own right-click menu, and why the Editor must never show it.
 *
 * ⚠⚠ **PORTED FROM DRAFT, where the owner reported it**, and the same hole was here:
 * ten panels here already have their own
 * `contextmenu` handlers — more than Draft had — and it made no difference,
 * because the ones WITHOUT a handler still reached the webview. A partial
 * defence against this is no defence: the failure is at whichever surface
 * nobody thought about. Ported rather than
 * re-derived because the EXEMPTION below is the part worth not rediscovering.
 *
 * ⚠⚠ **Reported by USE:** right-clicking almost anywhere produced
 * *back / forward / stop / reload* — WebKit's default menu for non-editable
 * content. It is not merely useless in a drafting application, it is actively
 * wrong: "back" in a single-page app is a navigation Draft has no concept of,
 * and a drafter who takes it loses the session.
 *
 * ⚠ **The cause was an ABSENCE, not a bug.** Six surfaces handled `contextmenu`
 * and every one of them called `preventDefault` correctly. Everywhere else —
 * seven of the nine §11.4 panels, the status bar, the command line, the document
 * tabs — nothing was listening, so the event reached the webview. A menu that
 * appears wherever nobody thought to look is the shape of defect that gets
 * reported as "random".
 *
 * The fix is at the DOCUMENT, in the bubble phase, so it runs after every
 * surface has had its chance to open a menu of its own. `preventDefault` only
 * suppresses the NATIVE menu; it does not interfere with a React handler that
 * has already opened `ContextMenu`, and calling it twice is harmless.
 */

/**
 * Where the native menu is still the RIGHT answer.
 *
 * ⚠⚠ **Text fields are exempt, deliberately.** In an editable field the webview
 * menu is not back/forward/reload — it is Cut / Copy / Paste / Select All, and
 * The Editor has no replacement for it. Suppressing it everywhere would have fixed a
 * nuisance by removing the only clipboard menu every rename, search and annotation field has. That is the trade the exemption exists to avoid, and it is narrow:
 * only somewhere text is actually being typed.
 */
export const EDITABLE_SELECTOR = "input, textarea, [contenteditable='true']";

/** The minimum of an `Element` this decision needs — so it is testable with no DOM. */
export interface ContextMenuTarget {
  closest(selector: string): unknown;
}

/**
 * Should the native menu be suppressed for this event target?
 *
 * `closest` rather than a tag check, because the event fires on whatever was
 * under the cursor — a `<span>` inside a `contenteditable` is a target whose own
 * tag says nothing about whether text is being edited.
 */
export function suppressesNativeMenu(target: ContextMenuTarget | null): boolean {
  if (!target) return true;
  return !target.closest(EDITABLE_SELECTOR);
}

/**
 * Install the suppressor. Returns the uninstaller.
 *
 * ⚠ Installed from `main.tsx` at module scope rather than from an App effect, so
 * it covers the licence gate and anything else rendered before or instead of the
 * shell. A right-click on the agreement should not offer to navigate away from
 * it either.
 */
export function installNativeContextMenuSuppressor(doc: Document = document): () => void {
  const onContextMenu = (e: MouseEvent) => {
    if (suppressesNativeMenu(e.target as unknown as ContextMenuTarget | null)) {
      e.preventDefault();
    }
  };
  doc.addEventListener("contextmenu", onContextMenu);
  return () => doc.removeEventListener("contextmenu", onContextMenu);
}
