import {
  listOfflineFieldPacks,
  saveOfflineFieldPack,
  type OfflineFieldPack,
} from "./offlineFieldPack.ts";
import {
  listOfflineModels,
  saveOfflineModel,
  type OfflineModelEntry,
} from "./offlineModelCache.ts";

export interface JobsiteOfflinePackInput {
  id: string;
  name: string;
  pageCount: number;
  pdfBytes: Uint8Array | ArrayBuffer;
  markupsJson?: string;
  punchCount?: number;
  model?: {
    id: string;
    name: string;
    kind: "ambd" | "gltf" | "ifc";
    bytes: Uint8Array | ArrayBuffer;
  };
}

export interface JobsiteOfflinePackResult {
  fieldPack: OfflineFieldPack;
  model: OfflineModelEntry | null;
  totalBytes: number;
}

export interface JobsiteOfflinePackSummary {
  pdfCount: number;
  modelCount: number;
  totalBytes: number;
  latestSavedAt: number | null;
}

/**
 * Bundle the active PDF sheet set (plus optional markups/punch snapshot and
 * attached 3D BIM model) into the offline IndexedDB caches in one action.
 */
export async function saveJobsiteOfflinePack(
  input: JobsiteOfflinePackInput,
): Promise<JobsiteOfflinePackResult> {
  const fieldPack = await saveOfflineFieldPack({
    id: input.id,
    name: input.name,
    pageCount: Math.max(1, input.pageCount),
    bytes: input.pdfBytes,
    ...(input.markupsJson !== undefined ? { markupsJson: input.markupsJson } : {}),
    ...(input.punchCount !== undefined ? { punchCount: input.punchCount } : {}),
  });

  let model: OfflineModelEntry | null = null;
  if (input.model) {
    model = await saveOfflineModel({
      id: input.model.id,
      name: input.model.name,
      kind: input.model.kind,
      bytes: input.model.bytes,
    });
  }

  return {
    fieldPack,
    model,
    totalBytes: fieldPack.byteLength + (model?.byteLength ?? 0),
  };
}

/** Return aggregate counts and bytes across locally pinned offline PDFs and 3D models. */
export async function getJobsiteOfflinePackSummary(): Promise<JobsiteOfflinePackSummary> {
  const [packs, models] = await Promise.all([listOfflineFieldPacks(), listOfflineModels()]);
  let totalBytes = 0;
  let latestSavedAt: number | null = null;
  for (const p of packs) {
    totalBytes += p.byteLength;
    if (latestSavedAt === null || p.savedAt > latestSavedAt) latestSavedAt = p.savedAt;
  }
  for (const m of models) {
    totalBytes += m.byteLength;
    if (latestSavedAt === null || m.savedAt > latestSavedAt) latestSavedAt = m.savedAt;
  }
  return {
    pdfCount: packs.length,
    modelCount: models.length,
    totalBytes,
    latestSavedAt,
  };
}
