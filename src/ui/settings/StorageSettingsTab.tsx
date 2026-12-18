import { useCallback, useEffect, useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import {
  CRITICAL_LOCAL_KEYS,
  clearHuddleCache,
  clearNonCriticalLocalData,
  clearOfflinePacksCache,
  clearShellCache,
  formatBytes,
  inspectStorageUsage,
  requestPersistentStorage,
  type StorageBreakdown,
} from "../../engine/pwa/storageManager";

/**
 * Settings ▸ Advanced ▸ Storage tab for inspecting browser/PWA quota and clearing caches safely.
 */
export function StorageSettingsTab() {
  const behavior = useSettingsStore((s) => s.settings.behavior);
  const updateSettings = useSettingsStore((s) => s.update);
  const [info, setInfo] = useState<StorageBreakdown | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      setInfo(await inspectStorageUsage());
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const pct =
    info && info.quotaBytes > 0
      ? Math.min(100, Math.max(0, Math.round((info.usageBytes / info.quotaBytes) * 100)))
      : 0;

  return (
    <section data-testid="storage-settings-tab">
      <h4>Offline & Browser Storage</h4>
      <p className="hint">
        Inspect offline storage quota across cached Huddle PDFs, document sidecars, and Service Worker assets.
        Licenses and digital signing IDs ({CRITICAL_LOCAL_KEYS.length} protected keys) are always preserved.
      </p>

      <div className="storage-meter-wrap">
        <div className="storage-meter-head">
          <span>
            {info
              ? info.supported
                ? `${formatBytes(info.usageBytes)} used of ${formatBytes(info.quotaBytes)} (${pct}%)`
                : "Storage quota API unavailable in this environment"
              : "Measuring storage…"}
          </span>
          <span className="hint">
            Persistence:{" "}
            {info?.persisted === true
              ? "Granted (protected from eviction)"
              : info?.persisted === false
                ? "Best-effort"
                : "Unknown"}
          </span>
        </div>
        <div className="storage-meter" aria-hidden="true">
          <div className="storage-meter-fill" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="pnl-btnrow">
        <button type="button" className="tool" disabled={busy} onClick={() => void refresh()}>
          Refresh Usage
        </button>
        <button
          type="button"
          className="btn"
          disabled={busy || info?.persisted === true}
          onClick={() => {
            void (async () => {
              setBusy(true);
              const granted = await requestPersistentStorage();
              setStatus(
                granted
                  ? "Persistent offline storage granted."
                  : "Persistent storage request declined or unsupported by browser.",
              );
              await refresh();
            })();
          }}
        >
          {info?.persisted === true ? "Persistent Storage Active" : "Request Persistent Storage"}
        </button>
      </div>

      {info && (
        <div className="storage-buckets">
          <div className="storage-row">
            <div>
              <strong>Huddle Offline PDF Cache</strong>
              <div className="hint">
                {info.huddleCopiesCount} cached file{info.huddleCopiesCount === 1 ? "" : "s"} ·{" "}
                {formatBytes(info.huddleCopiesBytes)}
              </div>
            </div>
            <button
              type="button"
              className="tool"
              disabled={busy || info.huddleCopiesCount === 0}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  try {
                    await clearHuddleCache();
                    setStatus("Cleared cached Huddle PDF copies.");
                  } catch (e) {
                    setStatus(e instanceof Error ? e.message : String(e));
                  }
                  await refresh();
                })();
              }}
            >
              Clear Huddle Cache
            </button>
          </div>

          <div className="storage-row" data-testid="storage-offline-packs">
            <div>
              <strong>Offline Field Packs</strong>
              <div className="hint">
                {info.offlinePacksCount} pinned field pack{info.offlinePacksCount === 1 ? "" : "s"} ·{" "}
                {formatBytes(info.offlinePacksBytes)}
              </div>
            </div>
            <button
              type="button"
              className="tool"
              disabled={busy || info.offlinePacksCount === 0}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  try {
                    await clearOfflinePacksCache();
                    setStatus("Cleared offline field packs.");
                  } catch (e) {
                    setStatus(e instanceof Error ? e.message : String(e));
                  }
                  await refresh();
                })();
              }}
            >
              Clear Offline Packs
            </button>
          </div>

          <div className="storage-row">
            <div>
              <strong>PWA Offline App Shell Cache</strong>
              <div className="hint">
                {info.cacheKeys.length
                  ? `${info.cacheKeys.join(", ")}`
                  : "No active Service Worker cache"}
              </div>
            </div>
            <button
              type="button"
              className="tool"
              disabled={busy || info.cacheKeys.length === 0}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  const deleted = await clearShellCache();
                  setStatus(`Cleared ${deleted} Service Worker cache bucket${deleted === 1 ? "" : "s"}.`);
                  await refresh();
                })();
              }}
            >
              Clear Shell Cache
            </button>
          </div>

          <div className="storage-row">
            <div>
              <strong>Local Sidecar & Sync Queues</strong>
              <div className="hint">
                {info.sidecarEntryCount} document sidecar record{info.sidecarEntryCount === 1 ? "" : "s"} (
                {formatBytes(info.sidecarApproxBytes)}) · {info.collabQueueCount} pending collab queue
                {info.collabQueueCount === 1 ? "" : "s"} (protected)
              </div>
            </div>
          </div>

          <div className="storage-row">
            <div>
              <strong>Browser Preferences & UI State</strong>
              <div className="hint">
                {info.localStorageKeys} keys ({formatBytes(info.localStorageBytes)}) · {info.preservedKeyCount}{" "}
                critical keys protected
              </div>
            </div>
            <button
              type="button"
              className="tool danger"
              disabled={busy || info.localStorageKeys <= info.preservedKeyCount}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  const res = clearNonCriticalLocalData();
                  setStatus(
                    `Removed ${res.removedCount} non-critical key${res.removedCount === 1 ? "" : "s"} (${res.keptKeys.length} protected kept).`,
                  );
                  await refresh();
                })();
              }}
            >
              Clear Preferences Cache
            </button>
          </div>
        </div>
      )}

      {status && (
        <div className="pnl-note" data-testid="storage-status">
          {status}
        </div>
      )}

      <h4>Large Bid-Set Memory &amp; Cache Budgets</h4>
      <p className="hint">
        Tune rendered sheet and thumbnail LRU cache caps for 500–2,000+ sheet plan sets. Changes apply immediately.
      </p>
      <label className="frow">
        <span>Cached pages per document (8–128)</span>
        <input
          type="number"
          data-testid="perf-cache-pages"
          min={8}
          max={128}
          step={4}
          value={behavior.rasterCachePages}
          onChange={(e) => {
            const v = Math.max(8, Math.min(128, Math.round(Number(e.target.value) || 24)));
            updateSettings((s) => ({ ...s, behavior: { ...s.behavior, rasterCachePages: v } }));
          }}
        />
      </label>
      <label className="frow">
        <span>Raster cache memory budget (64–1024 MB)</span>
        <input
          type="number"
          data-testid="perf-cache-mb"
          min={64}
          max={1024}
          step={32}
          value={behavior.rasterCacheMb}
          onChange={(e) => {
            const v = Math.max(64, Math.min(1024, Math.round(Number(e.target.value) || 256)));
            updateSettings((s) => ({ ...s, behavior: { ...s.behavior, rasterCacheMb: v } }));
          }}
        />
      </label>
      <label className="frow">
        <span>Thumbnail cache limit per document (60–1000)</span>
        <input
          type="number"
          data-testid="perf-cache-thumbs"
          min={60}
          max={1000}
          step={20}
          value={behavior.thumbnailCacheEntries}
          onChange={(e) => {
            const v = Math.max(60, Math.min(1000, Math.round(Number(e.target.value) || 240)));
            updateSettings((s) => ({ ...s, behavior: { ...s.behavior, thumbnailCacheEntries: v } }));
          }}
        />
      </label>
    </section>
  );
}
