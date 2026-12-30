import { bus } from "../ipc/bus";
import { lastCollabQueueError } from "../ipc/collabQueueStore";
import { usePwaStore } from "../state/pwaStore";
import { retryHuddleSync, useHuddleStore } from "./huddleSession";
import { retryPlanroomSync, usePlanroomStore } from "./planroomSession";
import { useT } from "./useT";

export function OfflineSyncIndicator() {
  const t = useT();
  const isOffline = usePwaStore((s) => s.isOffline);
  const planroomRooms = usePlanroomStore((s) => s.rooms);
  const huddleRooms = useHuddleStore((s) => s.rooms);
  const prValues = Object.values(planroomRooms);
  const huValues = Object.values(huddleRooms);
  const queuedTotal =
    prValues.reduce((n, r) => n + (r.queuedCount ?? 0), 0) +
    huValues.reduce((n, r) => n + (r.queuedCount ?? 0), 0);
  const conflictTotal =
    prValues.reduce((n, r) => n + (r.merge?.lost.length ?? 0), 0) +
    huValues.reduce((n, r) => n + (r.merge?.lost.length ?? 0), 0);
  const refusedCount = prValues.filter((r) => Boolean(r.refused)).length;
  const persistErr = lastCollabQueueError();
  if (!isOffline && queuedTotal <= 0 && conflictTotal <= 0 && refusedCount <= 0 && !persistErr) return null;
  const hasWarn = conflictTotal > 0 || refusedCount > 0 || Boolean(persistErr);
  const parts: string[] = [];
  if (conflictTotal > 0) parts.push(`${conflictTotal} conflict${conflictTotal === 1 ? "" : "s"}`);
  if (refusedCount > 0) parts.push(`${refusedCount} refused`);
  if (persistErr) parts.push("queue unsaved");
  if (queuedTotal > 0) parts.push(t("status.offlineSync", { count: queuedTotal }));
  const label = parts.length > 0 ? parts.join(" · ") : t("status.offline");
  const titleParts: string[] = [];
  if (isOffline) titleParts.push("Network connection is offline");
  if (queuedTotal > 0) titleParts.push(`${queuedTotal} queued collaboration edit${queuedTotal === 1 ? "" : "s"}`);
  if (conflictTotal > 0) titleParts.push(`${conflictTotal} lost/conflicting edit${conflictTotal === 1 ? "" : "s"}`);
  if (refusedCount > 0) titleParts.push(`${refusedCount} refused room update${refusedCount === 1 ? "" : "s"}`);
  if (persistErr) titleParts.push(`Offline queue storage error: ${persistErr}`);
  const title = `${titleParts.join(" · ")} — click to inspect queue`;
  return (
    <button
      type="button"
      role="status"
      aria-live="polite"
      className={hasWarn ? "sb-toggle sb-offline-warn" : "sb-toggle"}
      data-testid="status-offline-sync"
      data-queued={queuedTotal}
      data-conflicts={conflictTotal}
      data-refused={refusedCount}
      title={title}
      onClick={() => {
        bus.emit("offlineQueue:open", undefined);
        if (isOffline && queuedTotal === 0 && conflictTotal === 0 && refusedCount === 0) {
          retryPlanroomSync();
          retryHuddleSync();
        }
      }}
    >
      {label}
    </button>
  );
}
