import { docRegistry, ensurePageLabels } from "../../engine/documents/registry";
import { computeRelativePageOffset } from "../../engine/viewport/viewSync";
import { bus } from "../../ipc/bus";
import { useDocumentsStore } from "../../state/documentsStore";
import { useAppStore } from "../../state/store";
import { useViewSyncStore } from "../../state/viewSyncStore";
import type { ComparePrefill, ShellApi } from "./ShellContext";

/** Find the primary and secondary open documents for synced comparison/overlay. */
function alignedDocPair(): {
  active: { id: string; name: string; currentPage: number; pageCount: number };
  other: { id: string; name: string; currentPage: number; pageCount: number };
} | null {
  const { documents, activeDocId } = useDocumentsStore.getState();
  if (documents.length < 2) return null;
  const active = documents.find((d) => d.id === activeDocId) ?? documents[0];
  const other = documents.find((d) => d.id !== active.id);
  if (!active || !other) return null;
  return { active, other };
}

/** Persist current View Sync document offsets keyed by document filename pair. */
export function saveCurrentPairOffsets(): void {
  const { documents, activeDocId } = useDocumentsStore.getState();
  if (documents.length < 2) return;
  const anchor = documents.find((d) => d.id === activeDocId) ?? documents[0];
  if (!anchor) return;
  const { offsets, savePairOffset } = useViewSyncStore.getState();
  const anchorOffset = offsets[anchor.id] ?? 0;
  for (const d of documents) {
    if (d.id === anchor.id) continue;
    const rel = computeRelativePageOffset(anchorOffset, offsets[d.id] ?? 0);
    savePairOffset(anchor.name, d.name, rel);
  }
}

/** Hydrate any remembered View Sync pair offsets and pre-load PDF page labels when needed. */
export function prepareViewSyncDocs(alignByLabel: boolean): void {
  const { documents, activeDocId } = useDocumentsStore.getState();
  if (documents.length >= 2) {
    useViewSyncStore.getState().hydratePairOffsets(documents, activeDocId);
  }
  if (alignByLabel) {
    for (const d of documents) {
      void ensurePageLabels(d.id);
    }
  }
}

/** Launch Compare Documents pre-seeded to the two synced/active documents and their current pages. */
export function compareAlignedPages(shell: Pick<ShellApi, "compareDocuments">): void {
  const pair = alignedDocPair();
  if (!pair) return;
  const prefill: ComparePrefill = {
    originalId: pair.other.id,
    revisedId: pair.active.id,
    originalPage: pair.other.currentPage + 1,
    revisedPage: pair.active.currentPage + 1,
    scope: "current",
  };
  shell.compareDocuments(prefill);
}

/** Create a 2-layer tinted overlay PDF of the two currently aligned sheets and open it cleanly. */
export async function overlayAlignedPages(): Promise<void> {
  const pair = alignedDocPair();
  if (!pair) return;
  const a = docRegistry.get(pair.other.id);
  const b = docRegistry.get(pair.active.id);
  if (!a || !b) {
    useAppStore.getState().setNotice("One of the aligned documents is no longer loaded.");
    return;
  }
  const { buildOverlayPdf } = await import("../../engine/pages/overlay");
  const res = await buildOverlayPdf([
    {
      name: pair.other.name,
      bytes: new Uint8Array(a.pdfBytes),
      pages: [Math.min(Math.max(0, pair.other.currentPage), Math.max(0, pair.other.pageCount - 1))],
      tint: [0.85, 0.16, 0.16],
    },
    {
      name: pair.active.name,
      bytes: new Uint8Array(b.pdfBytes),
      pages: [Math.min(Math.max(0, pair.active.currentPage), Math.max(0, pair.active.pageCount - 1))],
      tint: [0.14, 0.42, 0.85],
    },
  ]);
  const copy = new Uint8Array(res.bytes.byteLength);
  copy.set(res.bytes);
  const baseName = pair.other.name.replace(/\.pdf$/i, "");
  const revName = pair.active.name.replace(/\.pdf$/i, "");
  bus.emit("document:openBytes", {
    name: `${baseName} vs ${revName} (p.${pair.active.currentPage + 1} overlay).pdf`,
    bytes: copy.buffer,
  });
}
