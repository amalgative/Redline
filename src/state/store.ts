import { create } from "zustand";
import type { ViewportState } from "../engine/viewport/ViewportTransform";
import { ASSET_LOAD_FAILED, isAssetLoadFailure } from "../engine/errors/assetLoad";

export interface JobProgress {
  id: string;
  label: string;
  current: number;
  total: number;
  detail?: string;
  cancel?: () => void;
}

/**
 * UI-facing app state (Zustand). Note: the live viewport used by the render hot
 * path is held imperatively in Viewport.tsx; the copy here is a throttled mirror
 * of the ACTIVE viewport for chrome (zoom %) — not the render source of truth.
 * Per-document state lives in documentsStore; per-document scenes in sceneStore.
 */
interface AppStore {
  viewport: ViewportState;
  loading: boolean;
  error: string | null;
  /**
   * A thing that HAPPENED and is worth saying — not a failure.
   *
   * ⚠⚠ **Separate from `error`, and that separation is the whole point.** The
   * app had exactly one notification channel and it renders in `--danger`, so
   * *"saved, but 3 markups were written without an appearance"* would have read
   * as a failed save — which is worse than saying nothing, because the user
   * reaches for a file they think was not written. The export degrade sink
   * (`ExportOptions.onAnnotationDegrade`) is the first real producer.
   * ⚠ An error OUTRANKS a notice: they share one slot in the menu bar, and if
   * both are set the failure is the one that must be seen.
   */
  notice: string | null;
  /**
   * What the error banner offers besides dismissing it. `"reload"` when part of
   * the app itself failed to load (`engine/errors/assetLoad.ts`) — the page is
   * broken until it reloads, so the banner must not quietly time out either.
   */
  errorAction: "reload" | null;
  /**
   * What the NOTICE offers besides dismissing it. `"reload"` when a newer web
   * version has been deployed (`ipc/webUpdate.ts`). ⚠ A notice with an action does
   * not time out — it is waiting for the user, who may be mid-drawing.
   */
  noticeAction: "reload" | "openAi" | "openMarkupsBom" | "openRecord" | null;
  /** Active non-blocking progress banner for long-running OCR / Batch / Export jobs. */
  jobProgress: JobProgress | null;
  /** Live viewport Total Area Coverage (TAC) heatmap overlay state. */
  tacOverlay: { enabled: boolean; limitPct: number };
  /** Live viewport prepress trap/knockout edge overlay state. */
  trapOverlay: { enabled: boolean; thresholdPct: number };
  setViewport: (vp: ViewportState) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setNotice: (notice: string | null, action?: "reload" | "openAi" | "openMarkupsBom" | "openRecord" | null) => void;
  setJobProgress: (job: JobProgress | null) => void;
  setTacOverlay: (next: Partial<{ enabled: boolean; limitPct: number }>) => void;
  setTrapOverlay: (next: Partial<{ enabled: boolean; thresholdPct: number }>) => void;
}

export const useAppStore = create<AppStore>((set) => ({
  viewport: { scale: 1, offsetX: 0, offsetY: 0 },
  loading: false,
  error: null,
  notice: null,
  errorAction: null,
  noticeAction: null,
  jobProgress: null,
  tacOverlay: { enabled: false, limitPct: 300 },
  trapOverlay: { enabled: false, thresholdPct: 85 },
  setViewport: (viewport) => set({ viewport }),
  setLoading: (loading) => set({ loading }),
  /* ⚠ Mapped HERE, once, rather than at each `catch`: every open, create and
     import path reports through `setError`, and a worker that cannot load fails
     all of them the same way. */
  setError: (error) =>
    isAssetLoadFailure(error)
      ? set({ error: ASSET_LOAD_FAILED, errorAction: "reload" })
      : set({ error, errorAction: null }),
  setNotice: (notice, action = null) => set({ notice, noticeAction: notice === null ? null : action }),
  setJobProgress: (jobProgress) => set({ jobProgress }),
  setTacOverlay: (next) => set((s) => ({ tacOverlay: { ...s.tacOverlay, ...next } })),
  setTrapOverlay: (next) => set((s) => ({ trapOverlay: { ...s.trapOverlay, ...next } })),
}));
