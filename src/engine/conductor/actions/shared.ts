import { z } from "zod";
import { useDocumentsStore } from "../../../state/documentsStore";
import { useSettingsStore } from "../../../state/settingsStore";
import { DEFAULT_STYLE, newId } from "../../scene/markup";
import { readPdfBytes, writeFileBytes } from "../../../ipc/commands";
import type { BatchInput, BatchOutput } from "../../batch/batch";

export const REAL_UNITS = [
  "inch",
  "foot",
  "yard",
  "mile",
  "millimeter",
  "centimeter",
  "meter",
  "kilometer",
] as const;

/** Resolve a target doc id (explicit or the active one), or throw. */
export function resolveDocId(docId?: string): string {
  const id = docId ?? useDocumentsStore.getState().activeDocId;
  if (!id) throw new Error("No document open (pass a docId).");
  return id;
}

/** Current page of a doc (0-based). */
export function currentPage(docId: string): number {
  return useDocumentsStore.getState().documents.find((d) => d.id === docId)?.currentPage ?? 0;
}

/** Optional style overrides shared by drawing actions. */
export const styleShape = {
  strokeColor: z.string().optional(),
  strokeWidth: z.number().positive().optional(),
  strokeOpacity: z.number().min(0).max(1).optional(),
  fillColor: z.string().nullable().optional(),
  fillOpacity: z.number().min(0).max(1).optional(),
};

export function styleFrom(o: Record<string, unknown>, base: typeof DEFAULT_STYLE = DEFAULT_STYLE) {
  const s = { ...base };
  if (typeof o.strokeColor === "string") s.strokeColor = o.strokeColor;
  if (typeof o.strokeWidth === "number") s.strokeWidth = o.strokeWidth;
  if (typeof o.strokeOpacity === "number") s.strokeOpacity = o.strokeOpacity;
  if (o.fillColor === null || typeof o.fillColor === "string") s.fillColor = o.fillColor as string | null;
  if (typeof o.fillOpacity === "number") s.fillOpacity = o.fillOpacity;
  return s;
}

/** Common metadata for an AI-created markup. */
export function meta(subject: string) {
  const settings = useSettingsStore.getState().settings;
  return {
    id: newId(),
    author: settings.signature?.name || "AI",
    createdAt: Date.now(),
    subject,
  };
}

/**
 * Read a batch's inputs from absolute paths.
 *
 * ⚠ A path that cannot be read THROWS here rather than being skipped. Elsewhere
 * a batch reports a bad file and carries on, but that is about a file which
 * turned out not to be a usable PDF — a path the caller got wrong is a mistake in
 * the call, and silently comparing three of the four files they named would be
 * answering a different question from the one asked.
 */
export async function readBatchInputs(paths: readonly string[]): Promise<BatchInput[]> {
  const out: BatchInput[] = [];
  for (const path of paths) {
    const bytes = new Uint8Array(await readPdfBytes(path));
    out.push({ name: path.split(/[\\/]/).pop() ?? path, bytes });
  }
  return out;
}

/** Write a batch's outputs into `dir`, returning the paths written. */
export async function writeBatchOutputs(dir: string, files: readonly BatchOutput[]): Promise<string[]> {
  const written: string[] = [];
  for (const f of files) {
    const path = dir ? `${dir}/${f.name}` : f.name;
    await writeFileBytes(path, f.bytes);
    written.push(path);
  }
  return written;
}
