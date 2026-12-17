import { useEffect, useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { Toggle } from "../common/Toggle";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import type { ContextMenuItem } from "../common/ContextMenu";
import { HuddlesPanel, openHuddlesDialog } from "../huddles/HuddlesPanel";
import { useHuddleStore } from "../huddleSession";
import { BACKGROUND_CHECK_HINT } from "../huddles/huddlesModel";
import { PlanroomView, openPlanroomDialog } from "../planroom/PlanroomView";
import { openPlanroomFile, refreshPlanroom, usePlanroomStore } from "../planroomSession";
import { mayTakePlanroom } from "../../ipc/planroomProtocol";
import { ServerAccountSection } from "../settings/ServerAccountSection";
import { bus } from "../../ipc/bus";
import { hasTauri } from "../../ipc/commands";
import { readSequenceSheet, sequenceSnapshotToScheduleModel } from "../../ipc/sequenceClient";
import { renderSequenceToPdf } from "../../engine/export/sequenceConvert";
import { defaultSequenceServerUrl, saveStoredSequenceTarget, tokenForSequenceServer } from "../SendToSequenceDialog";
import {
  buildCollabHandoffUrls,
  takePendingCollabHandoff,
  setPendingCollabHandoff,
  type CollabHandoffTarget,
} from "../../engine/interop/collabHandoff";

type CollabTab = "huddles" | "planroom" | "server";

/**
 * The Collaboration panel host — unifies Huddles, Plan Room, and Server Account
 * into one tabbed collaboration panel (`id: "collaboration"`, visible on both
 * desktop and web builds).
 */
export function CollabPanel() {
  const enabled = useSettingsStore((s) => s.settings.collab.backgroundCheck);
  const update = useSettingsStore((s) => s.update);
  const huddlePhase = useHuddleStore((s) => s.phase);
  const huddleUnread = useHuddleStore((s) => s.chatUnread);
  const planroomPhase = usePlanroomStore((s) => s.phase);
  const planroomRole = usePlanroomStore((s) => s.summary?.role);
  const planroomUnread = usePlanroomStore((s) => s.chatUnread);

  const [tab, setTab] = useState<CollabTab>(() =>
    planroomPhase === "in" && huddlePhase !== "in" ? "planroom" : "huddles",
  );
  const [pendingHandoffFileId, setPendingHandoffFileId] = useState<string | null>(null);
  const [webHandoffAppUrl, setWebHandoffAppUrl] = useState<string | null>(null);
  const [seqServer, setSeqServer] = useState(() => defaultSequenceServerUrl());
  const [seqRoomId, setSeqRoomId] = useState("");
  const [seqSheetId, setSeqSheetId] = useState("");
  const [seqBusy, setSeqBusy] = useState(false);
  const [seqStatus, setSeqStatus] = useState<string | null>(null);
  const [seqError, setSeqError] = useState<string | null>(null);

  // Auto-focus the tab whose session just entered "in" state.
  useEffect(() => {
    if (huddlePhase === "in" && planroomPhase !== "in") setTab("huddles");
  }, [huddlePhase, planroomPhase]);
  useEffect(() => {
    if (planroomPhase === "in" && huddlePhase !== "in") setTab("planroom");
  }, [planroomPhase, huddlePhase]);

  // Draft / Web collaboration handoff listener: focus tab, prefill Join dialog,
  // and open any pinned fileId once the Plan Room finishes joining.
  useEffect(() => {
    const applyHandoff = (target: CollabHandoffTarget) => {
      setPendingCollabHandoff(null);
      if (!hasTauri() && target.source === "web") {
        setWebHandoffAppUrl(buildCollabHandoffUrls(target).appUrl);
      } else {
        setWebHandoffAppUrl(null);
      }
      if (target.kind === "planroom") {
        setTab("planroom");
        setPendingHandoffFileId(target.fileId ?? null);
        openPlanroomDialog({
          kind: "join",
          prefill: {
            ...(target.server ? { server: target.server } : {}),
            code: target.code,
          },
        });
      } else {
        setTab("huddles");
        openHuddlesDialog({
          kind: "join",
          prefill: {
            ...(target.server ? { server: target.server } : {}),
            code: target.code,
          },
        });
      }
    };
    const pending = takePendingCollabHandoff();
    if (pending) applyHandoff(pending);
    return bus.on("collab:handoff", applyHandoff);
  }, []);

  useEffect(() => {
    if (planroomPhase !== "in" || !pendingHandoffFileId) return;
    const fid = pendingHandoffFileId;
    setPendingHandoffFileId(null);
    void openPlanroomFile(fid);
  }, [planroomPhase, pendingHandoffFileId]);

  const handlePullSequencePdf = async () => {
    const srv = seqServer.trim() || defaultSequenceServerUrl();
    const roomId = seqRoomId.trim();
    const sheetId = seqSheetId.trim();
    if (!roomId || !sheetId) {
      setSeqError("Enter both Room ID and Sheet ID from Amalgative Sequence.");
      return;
    }
    setSeqBusy(true);
    setSeqError(null);
    setSeqStatus(null);
    try {
      const token = tokenForSequenceServer(srv);
      const snap = await readSequenceSheet(srv, token, { roomId, sheetId });
      const model = sequenceSnapshotToScheduleModel(snap);
      if (model.tasks.length === 0) {
        setSeqError("Loaded sheet has 0 rows.");
        return;
      }
      const pdfBytes = await renderSequenceToPdf(model);
      const ab = pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer;
      const docTitle = `${(model.title || "Sequence Schedule").replace(/[^\w.-]+/g, "_")}.pdf`;
      saveStoredSequenceTarget({ serverUrl: srv, roomId, sheetId });
      bus.emit("document:openBytes", { name: docTitle, bytes: ab });
      setSeqStatus(`Opened ${model.tasks.length} schedule tasks as ${docTitle}.`);
    } catch (e) {
      setSeqError(e instanceof Error ? e.message : String(e));
    } finally {
      setSeqBusy(false);
    }
  };

  const isHttpsWeb =
    typeof window !== "undefined" && window.location?.protocol === "https:";

  /* The background is a menu surface too (`panelMenu.test.ts`). */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] =
    tab === "planroom"
      ? planroomPhase === "in"
        ? [
            ...(planroomRole && mayTakePlanroom(planroomRole, "addFile")
              ? [{ label: "Add files…", onClick: () => openPlanroomDialog({ kind: "add", folder: "/" }) }]
              : []),
            ...(planroomRole && mayTakePlanroom(planroomRole, "editFolders")
              ? [{ label: "New folder…", onClick: () => openPlanroomDialog({ kind: "newFolder", parent: "/" }) }]
              : []),
            { label: "Refresh", onClick: () => void refreshPlanroom() },
          ]
        : [
            { label: "Create a Plan Room…", onClick: () => openPlanroomDialog({ kind: "create" }) },
            { label: "Join a Plan Room…", onClick: () => openPlanroomDialog({ kind: "join" }) },
          ]
      : [
          { label: "Start a Huddle…", onClick: () => openHuddlesDialog({ kind: "start" }) },
          { label: "Join a Huddle…", onClick: () => openHuddlesDialog({ kind: "join" }) },
          { label: "Create a Plan Room…", separatorBefore: true, onClick: () => { setTab("planroom"); openPlanroomDialog({ kind: "create" }); } },
          { label: "Join a Plan Room…", onClick: () => { setTab("planroom"); openPlanroomDialog({ kind: "join" }); } },
        ];

  return (
    <div className="pnl-body pnl-body--pad" data-testid="collab-panel" onContextMenu={bgMenu.open}>
      {webHandoffAppUrl ? (
        <div className="collab-handoff-banner" data-testid="collab-open-desktop-banner">
          <span>Opening link in Web</span>
          <span className="pnl-btnrow">
            <a className="pnl-btn pnl-btn--sm" href={webHandoffAppUrl}>
              Open in Desktop App
            </a>
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              onClick={() => setWebHandoffAppUrl(null)}
              aria-label="Dismiss desktop app banner"
            >
              ×
            </button>
          </span>
        </div>
      ) : null}
      <div className="pnl-sig-tabs" role="tablist" aria-label="Collaboration sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "huddles"}
          className={tab === "huddles" ? "tool active" : "tool"}
          data-testid="collab-tab-huddles"
          onClick={() => setTab("huddles")}
        >
          <span>Huddles</span>
          {huddleUnread > 0 ? <span className="pnl-badge">{huddleUnread > 99 ? "99+" : huddleUnread}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "planroom"}
          className={tab === "planroom" ? "tool active" : "tool"}
          data-testid="collab-tab-planroom"
          onClick={() => setTab("planroom")}
        >
          <span>Plan Room</span>
          {planroomUnread > 0 ? <span className="pnl-badge">{planroomUnread > 99 ? "99+" : planroomUnread}</span> : null}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "server"}
          className={tab === "server" ? "tool active" : "tool"}
          data-testid="collab-tab-server"
          onClick={() => setTab("server")}
        >
          Server
        </button>
      </div>

      {tab === "huddles" ? (
        <>
          <HuddlesPanel />
          {huddlePhase !== "in" ? (
            <div className="pnl-section" data-testid="collab-enabled">
              {/* ⚠ The explanation is a HINT LINE, not the toggle's `note`: a note never shrinks,
                  so a sentence ran out of the panel (found by the support site's screenshots). */}
              <Toggle
                label="Check my Huddles in the background"
                checked={enabled}
                onChange={(v) => update((s) => ({ ...s, collab: { ...s.collab, backgroundCheck: v } }))}
              />
              <p className="hint">{BACKGROUND_CHECK_HINT}</p>
            </div>
          ) : null}
        </>
      ) : null}

      {tab === "planroom" ? (
        <div data-testid="planroom-host">
          <PlanroomView />
        </div>
      ) : null}

      {tab === "server" ? (
        <div className="pnl-section" data-testid="collab-server-tab">
          {isHttpsWeb ? (
            <p className="hint">
              Web browsers connect to HTTPS (https:// / wss://) Amalgative Servers. To reach an http:// LAN server, use the desktop app.
            </p>
          ) : null}
          <ServerAccountSection />
          <div className="pnl-section" data-testid="collab-pull-sequence" style={{ marginTop: 14 }}>
            <div className="pnl-subhead">
              <span>Pull Live Sequence Schedule to PDF</span>
            </div>
            <p className="hint">
              Render a live Amalgative Sequence schedule or Gantt sheet into Redline via Server MCP.
            </p>
            <div className="frow">
              <span>Server</span>
              <input
                type="url"
                className="pnl-inp"
                value={seqServer}
                onChange={(e) => setSeqServer(e.target.value)}
                placeholder="https://collab.firm.example"
              />
            </div>
            <div className="frow">
              <span>Room ID</span>
              <input
                type="text"
                className="pnl-inp"
                value={seqRoomId}
                onChange={(e) => setSeqRoomId(e.target.value)}
                placeholder="Sequence room / project ID"
              />
            </div>
            <div className="frow">
              <span>Sheet ID</span>
              <input
                type="text"
                className="pnl-inp"
                value={seqSheetId}
                onChange={(e) => setSeqSheetId(e.target.value)}
                placeholder="Schedule sheet ID"
              />
            </div>
            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn pnl-btn--sm"
                disabled={seqBusy || !seqRoomId.trim() || !seqSheetId.trim()}
                onClick={() => void handlePullSequencePdf()}
              >
                {seqBusy ? "Pulling…" : "Pull Schedule to PDF"}
              </button>
            </div>
            {seqStatus ? <p className="hint">{seqStatus}</p> : null}
            {seqError ? <p className="err">{seqError}</p> : null}
          </div>
        </div>
      ) : null}

      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
