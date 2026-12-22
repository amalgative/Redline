import { useCallback, useEffect, useState } from "react";
import { useT } from "../useT";
import { useSettingsStore } from "../../state/settingsStore";
import {
  CRITICAL_LOCAL_KEYS,
  clearHuddleCache,
  clearNonCriticalLocalData,
  clearOfflineModelsCache,
  clearOfflinePacksCache,
  clearShellCache,
  evictOldestOfflineItems,
  formatBytes,
  inspectStorageUsage,
  requestPersistentStorage,
  type StorageBreakdown,
} from "../../engine/pwa/storageManager";
import { deleteOfflineFieldPack } from "../../engine/pwa/offlineFieldPack";
import { deleteOfflineModel } from "../../engine/pwa/offlineModelCache";
import {
  detectRenderCapabilities,
  getTileTelemetry,
  planVisibleTiles,
  resetTileTelemetry,
} from "../../engine/render/tileRenderer";

/**
 * Settings ▸ Advanced ▸ Storage tab for inspecting browser/PWA quota and clearing caches safely.
 */
export function StorageSettingsTab() {
  const tr = useT();
  const behavior = useSettingsStore((s) => s.settings.behavior);
  const updateSettings = useSettingsStore((s) => s.update);
  const [info, setInfo] = useState<StorageBreakdown | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const renderCaps = detectRenderCapabilities();
  const sampleTiles = planVisibleTiles({
    pageWidth: 2592,
    pageHeight: 1728,
    visibleRect: { x: 400, y: 300, w: 1200, h: 900 },
    tileSizePt: 512,
    maxTiles: 32,
  });
  const archETiles = planVisibleTiles({
    pageWidth: 3456,
    pageHeight: 2592,
    visibleRect: { x: 0, y: 0, w: 3456, h: 2592 },
    tileSizePt: 512,
    maxTiles: 64,
  });
  const [telemetry, setTelemetry] = useState(() => getTileTelemetry());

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

          <div className="storage-row" data-testid="storage-offline-models-row">
            <div>
              <strong>{tr("storage.offlineModels")}</strong>
              <div className="hint">
                {info.offlineModelsCount} cached model{info.offlineModelsCount === 1 ? "" : "s"} ·{" "}
                {formatBytes(info.offlineModelsBytes)}
              </div>
            </div>
            <button
              type="button"
              className="tool"
              disabled={busy || info.offlineModelsCount === 0}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  try {
                    await clearOfflineModelsCache();
                    setStatus("Cleared offline 3D models.");
                  } catch (e) {
                    setStatus(e instanceof Error ? e.message : String(e));
                  }
                  await refresh();
                })();
              }}
            >
              Clear Offline Models
            </button>
          </div>

          <div className="storage-row" data-testid="storage-cached-items">
            <div style={{ flex: "1 1 auto", minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <strong>Cached Offline Items ({info.offlinePackItems.length + info.offlineModelItems.length})</strong>
                <button
                  type="button"
                  className="tool"
                  data-testid="storage-evict-lru"
                  disabled={busy || (info.offlinePackItems.length === 0 && info.offlineModelItems.length === 0)}
                  onClick={() => {
                    void (async () => {
                      setBusy(true);
                      try {
                        const res = await evictOldestOfflineItems(0.5);
                        setStatus(
                          `Evicted ${res.removedPacks} pack${res.removedPacks === 1 ? "" : "s"} and ${res.removedModels} model${res.removedModels === 1 ? "" : "s"} (${formatBytes(res.freedBytes)} freed).`,
                        );
                      } catch (e) {
                        setStatus(e instanceof Error ? e.message : String(e));
                      }
                      await refresh();
                    })();
                  }}
                >
                  {tr("storage.evictLru")}
                </button>
              </div>
              {info.offlinePackItems.length === 0 && info.offlineModelItems.length === 0 ? (
                <div className="hint">No individual offline packs or 3D models cached.</div>
              ) : (
                <div className="storage-cached-list">
                  {info.offlinePackItems.map((pk) => (
                    <div key={`pack-${pk.id}`} className="storage-cached-item">
                      <span>PDF · {pk.name} ({formatBytes(pk.byteLength)})</span>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => {
                          void (async () => {
                            setBusy(true);
                            await deleteOfflineFieldPack(pk.id);
                            setStatus(`Removed offline pack "${pk.name}".`);
                            await refresh();
                          })();
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  {info.offlineModelItems.map((md) => (
                    <div key={`model-${md.id}`} className="storage-cached-item">
                      <span>3D ({md.kind}) · {md.name} ({formatBytes(md.byteLength)})</span>
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => {
                          void (async () => {
                            setBusy(true);
                            await deleteOfflineModel(md.id);
                            setStatus(`Removed offline 3D model "${md.name}".`);
                            await refresh();
                          })();
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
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

      <h4>Rendering Engine &amp; Tile Acceleration</h4>
      <div className="dlg-card" data-testid="perf-render-backend">
        <div className="perf-cap-row">
          <span className={`perf-cap-pill${renderCaps.offscreenCanvas ? " perf-cap-pill--on" : ""}`}>
            OffscreenCanvas: {renderCaps.offscreenCanvas ? "Yes" : "No"}
          </span>
          <span className={`perf-cap-pill${renderCaps.webgl2 ? " perf-cap-pill--on" : ""}`}>
            WebGL2: {renderCaps.webgl2 ? "Yes" : "No"}
          </span>
          <span className={`perf-cap-pill${renderCaps.webgpu ? " perf-cap-pill--on" : ""}`}>
            WebGPU: {renderCaps.webgpu ? "Detected" : "Unavailable"}
          </span>
        </div>
        <p className="hint">{renderCaps.summary}</p>
        <p className="hint">
          ARCH-D (36×24 in): {sampleTiles.length} center-first 512 pt tiles · ARCH-E (48×36 in) full sheet: {archETiles.length} tiles.
        </p>
        <div className="frow" data-testid="perf-tile-telemetry">
          <span className="hint">
            {`Renders: ${telemetry.renders} · Offscreen: ${telemetry.offscreenHits} · Fallbacks: ${telemetry.canvas2dFallbacks} · Clamped: ${telemetry.clampedCount} · Aborts: ${telemetry.aborts} · Avg/P95: ${telemetry.avgMs.toFixed(1)}/${telemetry.p95Ms.toFixed(1)} ms · Peak: ${(telemetry.peakBytes / (1024 * 1024)).toFixed(1)} MB`}
          </span>
          <span className="pnl-btnrow">
            <button
              type="button"
              className="tool"
              onClick={() => setTelemetry(getTileTelemetry())}
            >
              Refresh
            </button>
            <button
              type="button"
              className="tool"
              data-testid="perf-tile-telemetry-reset"
              onClick={() => {
                resetTileTelemetry();
                setTelemetry(getTileTelemetry());
              }}
            >
              Reset Telemetry
            </button>
          </span>
        </div>
        <label className="dlg-check">
          <input
            type="checkbox"
            data-testid="perf-offscreen-tiles"
            checked={behavior.offscreenTileRender}
            onChange={(e) =>
              updateSettings((s) => ({
                ...s,
                behavior: { ...s.behavior, offscreenTileRender: e.target.checked },
              }))
            }
          />
          <span>Prefer OffscreenCanvas for deep-zoom tile rendering</span>
        </label>
      </div>
    </section>
  );
}
