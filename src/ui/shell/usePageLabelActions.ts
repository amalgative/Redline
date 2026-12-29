import { useCallback, useEffect, useRef } from "react";
import { conductor } from "../../engine/conductor/conductor";
import { bus } from "../../ipc/bus";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSceneStore } from "../../state/sceneStore";
import type { LabelSource } from "../CreatePageLabelsDialog";

interface PageLabelActionsDeps {
  setError: (msg: string | null) => void;
  setLoading: (busy: boolean) => void;
}

/**
 * Page numbering and bookmark/region page-label derivation actions extracted
 * from `App.tsx`, loading runner implementations lazily.
 */
export function usePageLabelActions({ setError, setLoading }: PageLabelActionsDeps) {
  const numberPages = useCallback((labels: { page: number; label: string }[]) => {
    const active = useDocumentsStore.getState().getActive();
    if (!active || !labels.length) return;
    void conductor.dispatch("page.setLabels", { docId: active.id, labels });
  }, []);

  const applyRegionLabels = useCallback(
    async (rect: { minX: number; minY: number; maxX: number; maxY: number }, indices: number[]) => {
      const { executeApplyRegionLabels } = await import("./shellActionRunners");
      await executeApplyRegionLabels(rect, indices, { setError, setLoading });
    },
    [setError, setLoading],
  );

  const createPageLabels = useCallback(
    async (source: LabelSource, indices: number[]) => {
      const { executeCreatePageLabels } = await import("./shellActionRunners");
      await executeCreatePageLabels(source, indices, { setError, setLoading });
    },
    [setError, setLoading],
  );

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
