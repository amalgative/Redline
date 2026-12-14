import { useCallback, useEffect, useRef } from "react";
import { currentOutline } from "../../engine/bookmarks/outlineState";
import { conductor } from "../../engine/conductor/conductor";
import { docRegistry } from "../../engine/documents/registry";
import type { OutlineNode } from "../../engine/render/PdfRenderer";
import { markupBounds } from "../../engine/scene/markup";
import { bus } from "../../ipc/bus";
import { useDocumentsStore } from "../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import type { LabelSource } from "../CreatePageLabelsDialog";

interface PageLabelActionsDeps {
  setError: (msg: string | null) => void;
  setLoading: (busy: boolean) => void;
}

/**
 * Page numbering and bookmark/region page-label derivation actions extracted
 * from `App.tsx`.
 */
export function usePageLabelActions({ setError, setLoading }: PageLabelActionsDeps) {
  // Apply custom labels from Document ▸ Number Pages… onto the page model
  // (undoable via the conductor); the exporter bakes them into /PageLabels.
  const numberPages = useCallback((labels: { page: number; label: string }[]) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active || !labels.length) return;
    void conductor.dispatch("page.setLabels", { docId: active.id, labels });
  }, []);

  // Read the text inside a canonical rect on each page in `indices` and apply it
  // as that page's label (undoable page.setLabels). Shared by the Create Page
  // Labels region flows — a pre-selected rectangle and the in-tool "draw region".
  const applyRegionLabels = useCallback(
    async (rect: { minX: number; minY: number; maxX: number; maxY: number }, indices: number[]) => {
      const active = useDocumentsStore.getState().getActive();
      const rt = active ? docRegistry.get(active.id) : undefined;
      if (!active || !rt || !indices.length) return;
      try {
        setError(null);
        setLoading(true);
        const b = { x: rect.minX, y: rect.minY, width: rect.maxX - rect.minX, height: rect.maxY - rect.minY };
        const labels: { page: number; label: string }[] = [];
        for (const page of indices) {
          const text = await rt.renderer.getPageTextInRegion(page, b);
          if (text) labels.push({ page, label: text });
        }
        if (!labels.length) {
          setError("No text found in that region on the selected pages.");
          return;
        }
        await conductor.dispatch("page.setLabels", { docId: active.id, labels });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [setError, setLoading],
  );

  // Document ▸ Create Page Labels: derive labels from bookmarks (each page's first
  // outline title) or a page region. Region source uses the selected rectangle's
  // bounds; the dialog's "Draw region" path instead activates the label-region
  // tool (below) and applies once a rectangle is dragged. Applies via the same
  // undoable page.setLabels seam.
  const createPageLabels = useCallback(
    async (source: LabelSource, indices: number[]) => {
      const active = useDocumentsStore.getState().getActive();
      const rt = active ? docRegistry.get(active.id) : undefined;
      if (!active || !rt || !indices.length) return;
      if (source === "region") {
        const scene = sceneOf(useSceneStore.getState(), active.id);
        const sel = scene.markups.find((m) => m.id === scene.selection[0]);
        if (!sel) {
          setError("Select a single rectangle to use as the label region.");
          return;
        }
        await applyRegionLabels(markupBounds(sel), indices);
        return;
      }
      try {
        setError(null);
        setLoading(true);
        const want = new Set(indices);
        const labels: { page: number; label: string }[] = [];
        const outline = await currentOutline(active.id);
        const firstByPage = new Map<number, string>();
        const walk = (nodes: OutlineNode[]) => {
          for (const n of nodes) {
            if (n.pageIndex != null && n.title && !firstByPage.has(n.pageIndex)) {
              firstByPage.set(n.pageIndex, n.title);
            }
            if (n.children.length) walk(n.children);
          }
        };
        if (outline) walk(outline);
        for (const [page, title] of firstByPage) if (want.has(page)) labels.push({ page, label: title });
        if (!labels.length) {
          setError("No bookmarks point to the selected pages.");
          return;
        }
        await conductor.dispatch("page.setLabels", { docId: active.id, labels });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [applyRegionLabels, setError, setLoading],
  );

  // Create Page Labels ▸ Draw region: activate the label-region tool and remember
  // the page range; when the user drags a rectangle the Viewport emits
  // `pageLabels:regionPicked`, which the effect below turns into labels.
  const pendingLabelRangeRef = useRef<number[] | null>(null);
  const startLabelRegionDraw = useCallback(
    (indices: number[]) => {
      pendingLabelRangeRef.current = indices;
      useSceneStore.getState().setActiveTool("labelregion");
      setError("Drag a rectangle on the page to set the label region (Esc to cancel).");
    },
    [setError],
  );
  useEffect(() => {
    return bus.on("pageLabels:regionPicked", ({ rect }) => {
      const indices = pendingLabelRangeRef.current;
      pendingLabelRangeRef.current = null;
      useSceneStore.getState().setActiveTool("select");
      if (indices && indices.length) void applyRegionLabels(rect, indices);
    });
  }, [applyRegionLabels]);

  return {
    numberPages,
    createPageLabels,
    startLabelRegionDraw,
  };
}
