import type { Markup, Point } from "./scene/markup";
import { markupBounds, newId } from "./scene/markup";
import { translateMarkup } from "./scene/transform";
import { sceneOf, useSceneStore } from "../state/sceneStore";
import { useDocumentsStore } from "../state/documentsStore";
import { history } from "./commands/history";
import { AddMarkupsCommand, DeleteMarkupsCommand } from "./commands/markupCommands";

/**
 * Markup clipboard. Keeps a deep-cloned internal copy for fast same-document
 * paste, and best-effort writes JSON to the OS clipboard for future cross-app
 * use. Paste generates new UUIDs, cascades an offset, and routes to the active
 * layer of the ACTIVE document (spec Copy/Paste).
 */
let clipboard: Markup[] = [];
let pasteSeq = 0;

const PASTE_OFFSET = 14; // canonical points per cascade step
const OS_SIGNATURE = "AMED_CLIPBOARD";

const clone = (m: Markup): Markup => structuredClone(m);

/** The active document's scene, or null if nothing is open. */
function activeScene() {
  const docId = useDocumentsStore.getState().activeDocId;
  if (!docId) return null;
  return { docId, scene: sceneOf(useSceneStore.getState(), docId) };
}

async function writeOsClipboard(markups: Markup[]): Promise<void> {
  try {
    await navigator.clipboard.writeText(
      JSON.stringify({ type: OS_SIGNATURE, version: 1, markups }),
    );
  } catch {
    /* clipboard permission denied — internal clipboard still works */
  }
}

export function copySelection(): void {
  const active = activeScene();
  if (!active) return;
  const sel = new Set(active.scene.selection);
  const chosen = active.scene.markups.filter((m) => sel.has(m.id));
  if (chosen.length === 0) return;
  clipboard = chosen.map(clone);
  pasteSeq = 0;
  void writeOsClipboard(clipboard);
}

export function cutSelection(): void {
  const active = activeScene();
  if (!active || active.scene.selection.length === 0) return;
  copySelection();
  history.execute(new DeleteMarkupsCommand(active.docId, active.scene.selection));
}

export function paste(): void {
  if (clipboard.length === 0) return;
  const active = activeScene();
  if (!active) return;
  pasteSeq += 1;
  const dx = PASTE_OFFSET * pasteSeq;
  const dy = -PASTE_OFFSET * pasteSeq; // canonical Y-up: down-right on screen
  const activeLayerId = active.scene.activeLayerId;
  const pasted = clipboard.map((m) => ({
    ...translateMarkup(clone(m), dx, dy),
    id: newId(),
    layerId: activeLayerId,
  }));
  history.execute(new AddMarkupsCommand(active.docId, pasted));
}

/** Paste the clipboard at its ORIGINAL coordinates (no cascade offset) — Bluebeam's
 *  "Paste in Place". New ids, active layer; useful for copying markups to the same
 *  spot on another page/document. */
export function pasteInPlace(): void {
  if (clipboard.length === 0) return;
  const active = activeScene();
  if (!active) return;
  const activeLayerId = active.scene.activeLayerId;
  const pasted = clipboard.map((m) => ({
    ...clone(m),
    id: newId(),
    layerId: activeLayerId,
  }));
  history.execute(new AddMarkupsCommand(active.docId, pasted));
}

/** Paste the clipboard so its content's lower-left corner lands at `p` — i.e. it
 *  spawns up-and-to-the-right of the (right-click) cursor. Canonical Y-up. */
export function pasteAt(p: Point): void {
  if (clipboard.length === 0) return;
  const active = activeScene();
  if (!active) return;
  let minX = Infinity;
  let minY = Infinity;
  for (const m of clipboard) {
    const b = markupBounds(m);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
  }
  const dx = p.x - minX;
  const dy = p.y - minY;
  const activeLayerId = active.scene.activeLayerId;
  const pasted = clipboard.map((m) => ({
    ...translateMarkup(clone(m), dx, dy),
    id: newId(),
    layerId: activeLayerId,
  }));
  history.execute(new AddMarkupsCommand(active.docId, pasted));
}

export function hasClipboard(): boolean {
  return clipboard.length > 0;
}
