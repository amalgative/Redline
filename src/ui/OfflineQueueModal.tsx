import { useMemo } from "react";
import { describeQueuedOp } from "../ipc/collabSync";
import { useDocumentsStore } from "../state/documentsStore";
import { usePwaStore } from "../state/pwaStore";
import {
  clearHuddleQueuedOps,
  discardHuddleQueuedOp,
  retryHuddleSync,
  useHuddleStore,
} from "./huddleSession";
import {
  clearPlanroomQueuedOps,
  discardPlanroomQueuedOp,
  retryPlanroomSync,
  usePlanroomStore,
} from "./planroomSession";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

interface Props {
  open: boolean;
  onClose: () => void;
}

export function OfflineQueueModal({ open, onClose }: Props) {
  useModalEscape(open, onClose);
  const t = useT();
  const isOffline = usePwaStore((s) => s.isOffline);
  const planroomSummary = usePlanroomStore((s) => s.summary);
  const planroomRooms = usePlanroomStore((s) => s.rooms);
  const huddle = useHuddleStore((s) => s.huddle);
  const huddleRooms = useHuddleStore((s) => s.rooms);
  const documents = useDocumentsStore((s) => s.documents);

  const groups = useMemo(() => {
    const docName = (localDocId: string) =>
      documents.find((d) => d.id === localDocId)?.name ?? localDocId;

    const list: {
      scope: "planroom" | "huddle";
      key: string;
      title: string;
      phase: string;
      readOnly: boolean;
      staleWarning: string | null;
      items: ReturnType<typeof describeQueuedOp>[];
    }[] = [];

    for (const [fileId, room] of Object.entries(planroomRooms)) {
      const ops = room.queuedOps ?? [];
      if (ops.length === 0 && (room.queuedCount ?? 0) === 0) continue;
      const summaryFile = planroomSummary?.files.find((f) => f.fileId === fileId);
      const stale =
        summaryFile && summaryFile.currentVersion > room.version
          ? `Remote file updated to v${summaryFile.currentVersion} while you were on v${room.version}`
          : null;
      list.push({
        scope: "planroom",
        key: fileId,
        title: summaryFile?.name ?? docName(room.localDocId),
        phase: room.state.phase,
        readOnly: room.readOnly,
        staleWarning: stale,
        items: ops.map(describeQueuedOp),
      });
    }

    for (const [docId, room] of Object.entries(huddleRooms)) {
      const ops = room.queuedOps ?? [];
      if (ops.length === 0 && (room.queuedCount ?? 0) === 0) continue;
      const hDoc = huddle?.documents.find((d) => d.docId === docId);
      list.push({
        scope: "huddle",
        key: docId,
        title: hDoc?.name ?? docName(room.localDocId),
        phase: room.state.phase,
        readOnly: room.readOnly,
        staleWarning: null,
        items: ops.map(describeQueuedOp),
      });
    }

    return list;
  }, [planroomRooms, planroomSummary, huddleRooms, huddle, documents]);

  if (!open) return null;

  const totalOps = groups.reduce((n, g) => n + g.items.length, 0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-label={t("offline.title")}
        data-testid="offline-queue-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{t("offline.title")}</strong>
          <span className="spacer" />
          <span className="hint">{isOffline ? "Offline" : `${totalOps} queued`}</span>
        </header>
        <div className="modal-body oq-body">
          {groups.length === 0 ? (
            <p className="hint">No offline markup edits are queued.</p>
          ) : (
            groups.map((g) => (
              <section key={`${g.scope}:${g.key}`} className="oq-group">
                <div className="oq-group-head">
                  <strong>{g.title}</strong>
                  <span className="hint">
                    {g.scope === "planroom" ? "Plan Room" : "Huddle"} · {g.phase}
                    {g.readOnly ? " · read-only" : ""}
                  </span>
                </div>
                {g.staleWarning || g.readOnly ? (
                  <p className="pnl-note pnl-note--warn">
                    {g.staleWarning ??
                      "Room is read-only — queued edits may be rejected when flushed."}
                  </p>
                ) : null}
                <ul className="oq-list">
                  {g.items.map((item) => (
                    <li key={`${item.entityKey}:${item.ts}`} className="oq-row">
                      <span>{item.summary}</span>
                      <button
                        type="button"
                        className="pnl-btn pnl-btn--sm"
                        onClick={() =>
                          g.scope === "planroom"
                            ? discardPlanroomQueuedOp(g.key, item.entityKey)
                            : discardHuddleQueuedOp(g.key, item.entityKey)
                        }
                      >
                        Discard
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        <footer className="modal-foot">
          {totalOps > 0 ? (
            <button
              type="button"
              className="tool"
              data-testid="oq-discard-all"
              onClick={() => {
                for (const g of groups) {
                  if (g.scope === "planroom") clearPlanroomQueuedOps(g.key);
                  else clearHuddleQueuedOps(g.key);
                }
              }}
            >
              {t("offline.discardAll")}
            </button>
          ) : null}
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>
            {t("dialog.close")}
          </button>
          <button
            type="button"
            className="btn"
            data-testid="oq-sync-now"
            disabled={totalOps === 0}
            onClick={() => {
              retryPlanroomSync();
              retryHuddleSync();
            }}
          >
            {t("offline.syncNow")}
          </button>
        </footer>
      </div>
    </div>
  );
}
