import { create } from "zustand";
import type { OcrQueueController } from "../engine/ocr/ocrQueue";

export const EMPTY_OCR_PAGES: readonly number[] = Object.freeze([]);

export interface OcrQueueJob {
  docId: string;
  docName: string;
  done: number;
  total: number;
  status: "running" | "paused";
}

interface OcrQueueState {
  job: OcrQueueJob | null;
  completedPagesByDoc: Record<string, readonly number[]>;
  controller: OcrQueueController | null;
  setJob: (job: OcrQueueJob | null, controller?: OcrQueueController | null) => void;
  updateProgress: (docId: string, done: number, total: number, paused: boolean, completedPages: readonly number[]) => void;
  markPagesCompleted: (docId: string, pages: readonly number[]) => void;
  pause: () => void;
  resume: () => void;
  cancelKeepingCompleted: () => void;
}

export const useOcrQueueStore = create<OcrQueueState>((set, get) => ({
  job: null,
  completedPagesByDoc: {},
  controller: null,
  setJob: (job, controller) =>
    set((s) => ({
      job,
      controller: controller === undefined ? (job ? s.controller : null) : controller,
    })),
  updateProgress: (docId, done, total, paused, completedPages) =>
    set((s) => {
      const prev = s.completedPagesByDoc[docId] ?? EMPTY_OCR_PAGES;
      const merged =
        completedPages.length > 0
          ? Object.freeze([...new Set([...prev, ...completedPages])].sort((a, b) => a - b))
          : prev;
      return {
        job: s.job && s.job.docId === docId ? { ...s.job, done, total, status: paused ? "paused" : "running" } : s.job,
        completedPagesByDoc:
          merged === prev ? s.completedPagesByDoc : { ...s.completedPagesByDoc, [docId]: merged },
      };
    }),
  markPagesCompleted: (docId, pages) =>
    set((s) => {
      if (!pages.length) return s;
      const prev = s.completedPagesByDoc[docId] ?? EMPTY_OCR_PAGES;
      const merged = Object.freeze([...new Set([...prev, ...pages])].sort((a, b) => a - b));
      return {
        completedPagesByDoc: { ...s.completedPagesByDoc, [docId]: merged },
      };
    }),
  pause: () => {
    const { controller, job } = get();
    controller?.pause();
    if (job) set({ job: { ...job, status: "paused" } });
  },
  resume: () => {
    const { controller, job } = get();
    controller?.resume();
    if (job) set({ job: { ...job, status: "running" } });
  },
  cancelKeepingCompleted: () => {
    get().controller?.cancelKeepingCompleted();
  },
}));
