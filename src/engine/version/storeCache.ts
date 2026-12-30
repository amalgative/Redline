import type { VersionStore } from "./repo";

/**
 * Shared `.amed` version-store cache kept in a zero-runtime-dependency leaf module
 * so closing a tab (`forgetDocumentState`) does not pull `version/repo.ts` into the
 * startup bundle.
 */
export const versionStores = new Map<string, VersionStore>();

/**
 * How many stores are cached.
 *
 * Exists so a test can prove the cache is PRUNED on close.
 */
export function cachedVersionStoreCountForTest(): number {
  return versionStores.size;
}

/** Drop cached stores. For tests, and for closing a document. */
export function forgetVersionStore(amedPath?: string): void {
  if (amedPath === undefined) versionStores.clear();
  else versionStores.delete(amedPath);
}
