import { useEffect, useMemo, useState } from "react";
import { describeQueuedOp, type LostEdit } from "../ipc/collabSync";
import {
  deleteOfflineFieldPack,
  listOfflineFieldPacks,
  loadOfflineFieldPackBytes,
  loadOfflineFieldPackMarkups,
  type OfflineFieldPack,
} from "../engine/pwa/offlineFieldPack";
import { useSceneStore } from "../state/sceneStore";
import type { Markup } from "../engine/scene/markup";
import { formatBytes } from "../engine/pwa/storageManager";
import { bus } from "../ipc/bus";
import { useDocumentsStore } from "../state/documentsStore";
import { usePwaStore } from "../state/pwaStore";
import {
  clearHuddleQueuedOps,
  discardHuddleQueuedOp,
  resolveLostEdit,
  retryHuddleSync,
  useHuddleStore,
} from "./huddleSession";
import {
  clearPlanroomQueuedOps,
  discardPlanroomQueuedOp,
  resolvePlanroomLostEdit,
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
  const [packs, setPacks] = useState<OfflineFieldPack[]>([]);
  useEffect(() => {
    if (!open) return;
    void listOfflineFieldPacks().then(setPacks).catch(() => setPacks([]));
  }, [open]);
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
      refused: string | null;
      staleWarning: string | null;
      items: ReturnType<typeof describeQueuedOp>[];
      conflicts: LostEdit[];
    }[] = [];

    for (const [fileId, room] of Object.entries(planroomRooms)) {
      const ops = room.queuedOps ?? [];
      const conflicts = room.merge?.lost ?? [];
      const refused = room.refused ?? null;
      if (ops.length === 0 && (room.queuedCount ?? 0) === 0 && conflicts.length === 0 && !refused) continue;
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
        refused,
        staleWarning: stale,
        items: ops.map(describeQueuedOp),
        conflicts,
      });
    }

    for (const [docId, room] of Object.entries(huddleRooms)) {
      const ops = room.queuedOps ?? [];
      const conflicts = room.merge?.lost ?? [];
      if (ops.length === 0 && (room.queuedCount ?? 0) === 0 && conflicts.length === 0) continue;
      const hDoc = huddle?.documents.find((d) => d.docId === docId);
      list.push({
        scope: "huddle",
        key: docId,
        title: hDoc?.name ?? docName(room.localDocId),
        phase: room.state.phase,
        readOnly: room.readOnly,
        refused: null,
        staleWarning: null,
        items: ops.map(describeQueuedOp),
        conflicts,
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
                {g.refused ? (
                  <p className="pnl-note pnl-note--warn" data-testid="oq-refused-banner">
                    Server refused queued edits: {g.refused}
                  </p>
                ) : null}
                {g.staleWarning || g.readOnly ? (
                  <p className="pnl-note pnl-note--warn">
                    {g.staleWarning ??
                      "Room is read-only — queued edits may be rejected when flushed."}
                  </p>
                ) : null}
                {g.conflicts.length > 0 ? (
                  <div data-testid="oq-conflicts-section">
                    <p className="hint"><strong>Conflicts ({g.conflicts.length})</strong></p>
                    <ul className="oq-list">
                      {g.conflicts.map((c) => {
                        const mineDesc = describeQueuedOp(c.mine).summary;
                        const theirsDesc = c.theirs ? describeQueuedOp(c.theirs).summary : `Remote change by ${c.by ?? "another user"}`;
                        const act = (action: "restore" | "keepBoth" | "dismiss") =>
                          g.scope === "planroom"
                            ? resolvePlanroomLostEdit(g.key, c.key, action)
                            : resolveLostEdit(g.key, c.key, action);
                        return (
                          <li key={c.key} className="oq-row">
                            <span>
                              <strong>Local:</strong> {mineDesc}
                              {" · "}
                              <strong>Remote:</strong> {theirsDesc}
                            </span>
                            <span className="pnl-btnrow">
                              <button
                                type="button"
                                className="pnl-btn pnl-btn--sm"
                                data-testid="conflict-restore"
                                onClick={() => act("restore")}
                              >
                                Restore Mine
                              </button>
                              {c.mine.kind === "put" ? (
                                <button
                                  type="button"
                                  className="pnl-btn2 pnl-btn2--sm"
                                  data-testid="conflict-keep-both"
                                  onClick={() => act("keepBoth")}
                                >
                                  Keep Both
                                </button>
                              ) : null}
                              <button
                                type="button"
                                className="pnl-btn2 pnl-btn2--sm"
                                data-testid="conflict-dismiss"
                                onClick={() => act("dismiss")}
                              >
                                Keep Remote
                              </button>
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ) : null}
                {g.items.length > 0 ? (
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
                ) : null}
              </section>
            ))
          )}
          <section className="oq-group" data-testid="offline-packs-list">
            <div className="oq-group-head">
              <strong>Saved Offline Field Packs ({packs.length})</strong>
            </div>
            {packs.length === 0 ? (
              <p className="hint">No offline field packs pinned yet. Use Save Offline in Field Mode.</p>
            ) : (
              <ul className="oq-list">
                {packs.map((p) => (
                  <li key={p.id} className="oq-row">
                    <span>
                      {p.name} ({p.pageCount} p · {formatBytes(p.byteLength)}
                      {p.punchCount ? ` · ${p.punchCount} punch` : ""})
                    </span>
                    <span className="pnl-btnrow">
                      <button
                        type="button"
                        className="pnl-btn pnl-btn--sm"
                        onClick={() => {
                          void Promise.all([
                            loadOfflineFieldPackBytes(p.id),
                            loadOfflineFieldPackMarkups(p.id),
                          ]).then(([ab, markupsJson]) => {
                            if (ab) {
                              bus.emit("document:openBytes", {
                                name: p.name,
                                bytes: ab,
                                onOpened: (docId) => {
                                  if (!docId || !markupsJson) return;
                                  try {
                                    const parsed = JSON.parse(markupsJson) as Markup[];
                                    if (Array.isArray(parsed) && parsed.length > 0) {
                                      useSceneStore.getState().setMarkups(docId, parsed);
                                    }
                                  } catch {
                                    /* ignore malformed saved offline markup snapshot */
                                  }
                                },
                              });
                              onClose();
                            }
                          });
                        }}
                      >
                        Open
                      </button>
                      <button
                        type="button"
                        className="pnl-btn pnl-btn--sm"
                        onClick={() => {
                          void deleteOfflineFieldPack(p.id).then(() =>
                            setPacks((prev) => prev.filter((x) => x.id !== p.id)),
                          );
                        }}
                      >
                        Remove
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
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
