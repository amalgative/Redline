import { useEffect, useMemo, useRef, useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { checkServerInfo, useServerAuthStore } from "../../state/serverAuthStore";
import { describeCloudCapabilities } from "../../ipc/serverAuthClient";
import { serverBase } from "../../ipc/huddleClient";
import { Toggle } from "../common/Toggle";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import type { ContextMenuItem } from "../common/ContextMenu";
import { HuddlesPanel, openHuddlesDialog } from "../huddles/HuddlesPanel";
import { currentHuddleSession, jumpToHuddleChatRef, openHuddleDocument, useHuddleStore } from "../huddleSession";
import { BACKGROUND_CHECK_HINT } from "../huddles/huddlesModel";
import { PlanroomView, openPlanroomDialog } from "../planroom/PlanroomView";
import { currentPlanroomSession, jumpToPlanroomChatRef, openPlanroomFile, refreshPlanroom, usePlanroomStore } from "../planroomSession";
import { mayTakePlanroom } from "../../ipc/planroomProtocol";
import { ServerAccountSection } from "../settings/ServerAccountSection";
import { bus } from "../../ipc/bus";
import { hasTauri } from "../../ipc/commands";
import { readSequenceSheet, sequenceSnapshotToScheduleModel } from "../../ipc/sequenceClient";
import { renderSequenceToPdf } from "../../engine/export/sequenceConvert";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { useDocumentsStore } from "../../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { useSignatureRequestStore } from "../../state/signatureRequestStore";
import { useShell } from "../shell/ShellContext";
import { collectPunchItems } from "../../engine/flags/punchList";
import { markupBounds } from "../../engine/scene/markup";
import {
  buildProjectHubInbox,
  type ProjectHubInboxFilter,
} from "../../engine/collab/projectHubInbox";
import { defaultSequenceServerUrl, loadStoredSequenceTarget, saveStoredSequenceTarget, tokenForSequenceServer } from "../SendToSequenceDialog";
import { collectMentionsForUser, countUnreadMentions, type MentionInboxItem } from "../../engine/collab/mentionInbox";
import {
  buildCollabHandoffUrls,
  readSavedGuestName,
  saveGuestName,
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
  const huddleState = useHuddleStore((s) => s.huddle);
  const huddleChat = useHuddleStore((s) => s.chat);
  const huddleMe = useHuddleStore((s) => s.selfIdentity);
  const huddleUnread = useHuddleStore((s) => s.chatUnread);
  const planroomPhase = usePlanroomStore((s) => s.phase);
  const planroomSummary = usePlanroomStore((s) => s.summary);
  const planroomChat = usePlanroomStore((s) => s.chat);
  const planroomMe = usePlanroomStore((s) => s.selfIdentity);
  const planroomRole = planroomSummary?.role;
  const planroomUnread = usePlanroomStore((s) => s.chatUnread);
  const serverInfos = useServerAuthStore((s) => s.infos);

  const [tab, setTab] = useState<CollabTab>(() =>
    planroomPhase === "in" && huddlePhase !== "in" ? "planroom" : "huddles",
  );
  const [pendingHandoffFileId, setPendingHandoffFileId] = useState<string | null>(null);
  const [pendingHuddleDocId, setPendingHuddleDocId] = useState<string | null>(null);
  const [pendingDeepLink, setPendingDeepLink] = useState<{ page?: number; markupId?: string; pinId?: string } | null>(null);
  const [webHandoffTarget, setWebHandoffTarget] = useState<CollabHandoffTarget | null>(null);
  const [webHandoffAppUrl, setWebHandoffAppUrl] = useState<string | null>(null);
  const [guestName, setGuestName] = useState(() => readSavedGuestName());
  const [mentionsOpen, setMentionsOpen] = useState(false);
  const [activityOpen, setActivityOpen] = useState(false);
  const [hubOpen, setHubOpen] = useState(true);
  const [hubFilter, setHubFilter] = useState<ProjectHubInboxFilter>("all");
  const shell = useShell();
  const signatureEnvelopes = useSignatureRequestStore((s) => s.envelopes);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const activeMarkups = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId]?.markups : undefined) ?? EMPTY_SCENE.markups);
  const [seenMentionIds, setSeenMentionIds] = useState<string[]>(() => {
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem("amalgative-seen-mentions-v1") : null;
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string").slice(-500) : [];
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("amalgative-seen-mentions-v1", JSON.stringify(seenMentionIds.slice(-500)));
      }
    } catch {
      /* ignore storage quota failures */
    }
  }, [seenMentionIds]);
  const [seqServer, setSeqServer] = useState(() => loadStoredSequenceTarget().serverUrl || defaultSequenceServerUrl());
  const [seqRoomId, setSeqRoomId] = useState(() => loadStoredSequenceTarget().roomId);
  const [seqSheetId, setSeqSheetId] = useState(() => loadStoredSequenceTarget().sheetId);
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
  // and open any pinned fileId once the Plan Room or Huddle finishes joining.
  useEffect(() => {
    const applyHandoff = (target: CollabHandoffTarget) => {
      setPendingCollabHandoff(null);
      if (!hasTauri() && target.source === "web") {
        setWebHandoffTarget(target);
        setWebHandoffAppUrl(buildCollabHandoffUrls(target).appUrl);
      } else {
        setWebHandoffTarget(null);
        setWebHandoffAppUrl(null);
      }
      const identityPrefill = readSavedGuestName().trim() || undefined;
      if (target.page !== undefined || target.markupId || target.pinId) {
        setPendingDeepLink({
          ...(target.page !== undefined ? { page: target.page } : {}),
          ...(target.markupId ? { markupId: target.markupId } : {}),
          ...(target.pinId ? { pinId: target.pinId } : {}),
        });
      }
      if (target.kind === "planroom" || target.kind === "punch") {
        setTab("planroom");
        setPendingHandoffFileId(target.fileId ?? null);
        setPendingHuddleDocId(null);
        openPlanroomDialog({
          kind: "join",
          prefill: {
            ...(target.server ? { server: target.server } : {}),
            code: target.code,
            ...(identityPrefill ? { identity: identityPrefill } : {}),
          },
        });
      } else {
        setTab("huddles");
        setPendingHandoffFileId(null);
        setPendingHuddleDocId(target.fileId ?? null);
        openHuddlesDialog({
          kind: "join",
          prefill: {
            ...(target.server ? { server: target.server } : {}),
            code: target.code,
            ...(identityPrefill ? { identity: identityPrefill } : {}),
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
    void openPlanroomFile(fid).then(() => {
      const dl = pendingDeepLink;
      if (!dl) return;
      setPendingDeepLink(null);
      const docId = usePlanroomStore.getState().rooms[fid]?.localDocId ?? useDocumentsStore.getState().activeDocId;
      if (docId && dl.page !== undefined) {
        revealOnPage({ docId, page: dl.page, mode: "center" });
      }
      if (docId && dl.markupId) {
        useSceneStore.getState().setSelection(docId, [dl.markupId]);
      }
      if (dl.pinId) {
        bus.emit("panel:open", { id: "3d-model" });
        setTimeout(() => bus.emit("model3d:focusPin", { pinId: dl.pinId! }), 80);
      }
    });
  }, [planroomPhase, pendingHandoffFileId, pendingDeepLink]);

  useEffect(() => {
    if (huddlePhase !== "in" || !pendingHuddleDocId || !huddleState) return;
    const docEntry = huddleState.documents.find((d) => d.docId === pendingHuddleDocId) ?? huddleState.documents[0];
    if (!docEntry) return;
    setPendingHuddleDocId(null);
    void openHuddleDocument(docEntry.docId, docEntry.name).then(() => {
      const dl = pendingDeepLink;
      if (!dl) return;
      setPendingDeepLink(null);
      const docId = useHuddleStore.getState().rooms[docEntry.docId]?.localDocId ?? useDocumentsStore.getState().activeDocId;
      if (docId && dl.page !== undefined) {
        revealOnPage({ docId, page: dl.page, mode: "center" });
      }
      if (docId && dl.markupId) {
        useSceneStore.getState().setSelection(docId, [dl.markupId]);
      }
      if (dl.pinId) {
        bus.emit("panel:open", { id: "3d-model" });
        setTimeout(() => bus.emit("model3d:focusPin", { pinId: dl.pinId! }), 80);
      }
    });
  }, [huddlePhase, pendingHuddleDocId, huddleState, pendingDeepLink]);

  useEffect(() => {
    if (!pendingDeepLink || pendingHandoffFileId || pendingHuddleDocId) return;
    if (!pendingDeepLink.pinId && pendingDeepLink.page === undefined && !pendingDeepLink.markupId) return;
    const dl = pendingDeepLink;
    setPendingDeepLink(null);
    const docId = useDocumentsStore.getState().activeDocId;
    if (docId && dl.page !== undefined) revealOnPage({ docId, page: dl.page, mode: "center" });
    if (docId && dl.markupId) useSceneStore.getState().setSelection(docId, [dl.markupId]);
    if (dl.pinId) {
      bus.emit("panel:open", { id: "3d-model" });
      setTimeout(() => bus.emit("model3d:focusPin", { pinId: dl.pinId! }), 80);
    }
  }, [pendingDeepLink, pendingHandoffFileId, pendingHuddleDocId]);

  const activeCloudBadges = useMemo(() => {
    const urls = [currentHuddleSession()?.base, currentPlanroomSession()?.base].filter((u): u is string => !!u);
    const out: string[] = [];
    for (const u of urls) {
      const info = serverInfos[u];
      if (!info) continue;
      for (const cap of describeCloudCapabilities(info)) {
        if (!out.includes(cap)) out.push(cap);
      }
    }
    return out;
  }, [serverInfos, huddlePhase, planroomPhase]);

  const mentionItems = useMemo(() => {
    const sources: { sourceKind: "huddle" | "planroom"; roomName: string; messages: typeof huddleChat }[] = [];
    const me = huddleMe || planroomMe;
    if (huddlePhase === "in" && huddleChat.length > 0 && huddleMe) {
      sources.push({ sourceKind: "huddle", roomName: huddleState?.title || "Huddle", messages: huddleChat });
    }
    if (planroomPhase === "in" && planroomChat.length > 0 && planroomMe) {
      sources.push({ sourceKind: "planroom", roomName: planroomSummary?.title || "Plan Room", messages: planroomChat });
    }
    return collectMentionsForUser(sources, me);
  }, [huddlePhase, huddleChat, huddleMe, huddleState, planroomPhase, planroomChat, planroomMe, planroomSummary]);

  const unreadMentionCount = useMemo(
    () => countUnreadMentions(mentionItems, seenMentionIds),
    [mentionItems, seenMentionIds],
  );

  const projectHubEnabled = useMemo(() => {
    const urls = [currentHuddleSession()?.base, currentPlanroomSession()?.base].filter((u): u is string => !!u);
    return urls.some((u) => !!serverInfos[u]?.capabilities?.cloud?.projectHub);
  }, [serverInfos, huddlePhase, planroomPhase]);

  const checkedInfoRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const urls = [currentHuddleSession()?.base, currentPlanroomSession()?.base].filter((u): u is string => !!u);
    for (const u of urls) {
      const k = serverBase(u);
      if (!serverInfos[k] && !serverInfos[u] && !checkedInfoRef.current.has(k)) {
        checkedInfoRef.current.add(k);
        void checkServerInfo(k);
      }
    }
  }, [huddlePhase, planroomPhase, serverInfos]);

  const activityItems = useMemo(() => {
    interface ActivityEntry {
      id: string;
      at: number;
      target: "huddles" | "planroom";
      kindLabel: string;
      title: string;
      detail: string;
    }
    const items: ActivityEntry[] = [];
    if (huddlePhase === "in" && huddleState) {
      for (const m of huddleChat.slice(-6)) {
        items.push({
          id: `hc:${m.id}`,
          at: m.at,
          target: "huddles",
          kindLabel: "Huddle Chat",
          title: `${m.senderName || m.sender || "Teammate"} · ${huddleState.title}`,
          detail: m.body,
        });
      }
      for (const d of huddleState.documents) {
        items.push({
          id: `hd:${d.docId}:${d.status}`,
          at: 0,
          target: "huddles",
          kindLabel: `Huddle · ${d.status}`,
          title: d.name,
          detail: `Round ${huddleState.round} · ${huddleState.title}`,
        });
      }
    }
    if (planroomPhase === "in" && planroomSummary) {
      for (const m of planroomChat.slice(-6)) {
        items.push({
          id: `pc:${m.id}`,
          at: m.at,
          target: "planroom",
          kindLabel: "Plan Room Chat",
          title: `${m.senderName || m.sender || "Teammate"} · ${planroomSummary.title}`,
          detail: m.body,
        });
      }
      for (const f of planroomSummary.files) {
        if (f.checkout) {
          items.push({
            id: `pco:${f.fileId}:${f.checkout.since}`,
            at: f.checkout.since,
            target: "planroom",
            kindLabel: "Checked Out",
            title: f.name,
            detail: `${f.checkout.holder}${f.checkout.note ? ` — “${f.checkout.note}”` : ""}`,
          });
        }
      }
    }
    return items.sort((a, b) => b.at - a.at).slice(0, 12);
  }, [huddlePhase, huddleState, huddleChat, planroomPhase, planroomSummary, planroomChat]);

  const openGuestJoinFromBanner = () => {
    if (!webHandoffTarget) return;
    const clean = guestName.trim();
    if (clean) saveGuestName(clean);
    if (webHandoffTarget.kind === "planroom" || webHandoffTarget.kind === "punch") {
      setTab("planroom");
      openPlanroomDialog({
        kind: "join",
        prefill: {
          ...(webHandoffTarget.server ? { server: webHandoffTarget.server } : {}),
          code: webHandoffTarget.code,
          ...(clean ? { identity: clean } : {}),
        },
      });
    } else {
      setTab("huddles");
      openHuddlesDialog({
        kind: "join",
        prefill: {
          ...(webHandoffTarget.server ? { server: webHandoffTarget.server } : {}),
          code: webHandoffTarget.code,
          ...(clean ? { identity: clean } : {}),
        },
      });
    }
  };

  const handleMentionJump = (item: MentionInboxItem) => {
    setSeenMentionIds((prev) => (prev.includes(item.id) ? prev : [...prev, item.id]));
    if (item.sourceKind === "huddle") {
      setTab("huddles");
      if (item.refDocId) void jumpToHuddleChatRef(item.refDocId, item.refPage);
    } else {
      setTab("planroom");
      if (item.refDocId) void jumpToPlanroomChatRef(item.refDocId, item.refPage);
    }
  };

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
    <div className="pnl-body" data-testid="collab-panel" onContextMenu={bgMenu.open}>
      {webHandoffAppUrl ? (
        <div className="collab-handoff-banner" data-testid="collab-open-desktop-banner">
          <div className="collab-guest-row">
            <span>
              {webHandoffTarget
                ? `${webHandoffTarget.kind === "planroom" ? "Plan Room" : webHandoffTarget.kind === "punch" ? "Punch Item" : "Huddle"} ${webHandoffTarget.code}${webHandoffTarget.role === "view" ? " (View Only)" : ""}`
                : "Opening link in Web"}
            </span>
            <span className="pnl-btnrow">
              <a className="pnl-btn pnl-btn--sm" href={webHandoffAppUrl}>
                Open in Desktop App
              </a>
              {webHandoffTarget && (
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="collab-copy-universal-link"
                  onClick={() => {
                    const url = buildCollabHandoffUrls(webHandoffTarget).webUrl;
                    void navigator.clipboard?.writeText(url).catch(() => {});
                  }}
                >
                  Copy Universal Link
                </button>
              )}
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                onClick={() => { setWebHandoffAppUrl(null); setWebHandoffTarget(null); }}
                aria-label="Dismiss desktop app banner"
              >
                ×
              </button>
            </span>
          </div>
          {webHandoffTarget && (
            <div className="collab-guest-row">
              <input
                type="text"
                className="collab-guest-input"
                value={guestName}
                placeholder="Your display name"
                onChange={(e) => setGuestName(e.target.value)}
              />
              <button type="button" className="pnl-btn pnl-btn--sm" onClick={openGuestJoinFromBanner}>
                Join in Browser
              </button>
            </div>
          )}
        </div>
      ) : null}
      {(activeCloudBadges.length > 0 || mentionItems.length > 0 || activityItems.length > 0) && (
        <div className="collab-cloud-bar" data-testid="collab-cloud-inbox-bar">
          {activeCloudBadges.length > 0 && (
            <span className="hint">Cloud: {activeCloudBadges.join(" · ")}</span>
          )}
          {mentionItems.length > 0 && (
            <button
              type="button"
              className={`pnl-btn2 pnl-btn2--sm${unreadMentionCount > 0 ? " active" : ""}`}
              onClick={() => setMentionsOpen((v) => !v)}
            >
              @Mentions ({unreadMentionCount}/{mentionItems.length})
            </button>
          )}
          {activityItems.length > 0 && (
            <button
              type="button"
              className={`pnl-btn2 pnl-btn2--sm${activityOpen ? " active" : ""}`}
              data-testid="collab-activity-toggle"
              onClick={() => setActivityOpen((v) => !v)}
            >
              {projectHubEnabled ? "Project Hub" : "Activity"} ({activityItems.length})
            </button>
          )}
        </div>
      )}
      {activityOpen && activityItems.length > 0 && (
        <div className="collab-mention-box" data-testid="collab-activity-feed">
          <div className="collab-mention-head">
            <strong>{projectHubEnabled ? "Cloud Project Hub Activity" : "Project Activity"}</strong>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              onClick={() => setActivityOpen(false)}
            >
              Hide
            </button>
          </div>
          {activityItems.map((item) => (
            <button
              key={item.id}
              type="button"
              className="collab-mention-row"
              onClick={() => setTab(item.target)}
            >
              <span><strong>{item.kindLabel}</strong> · {item.title}</span>
              <span className="hint">{item.detail}</span>
            </button>
          ))}
        </div>
      )}
      {mentionsOpen && mentionItems.length > 0 && (
        <div className="collab-mention-box" data-testid="collab-mention-inbox">
          <div className="collab-mention-head">
            <strong>@Mentions</strong>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              onClick={() => setSeenMentionIds(mentionItems.map((m) => m.id))}
            >
              Mark all read
            </button>
          </div>
          {mentionItems.map((m) => {
            const unread = !seenMentionIds.includes(m.id);
            return (
              <button
                key={m.id}
                type="button"
                className={`collab-mention-row${unread ? " unread" : ""}`}
                onClick={() => handleMentionJump(m)}
              >
                <span><strong>{m.sender}</strong> ({m.roomName})</span>
                <span>{m.text}</span>
              </button>
            );
          })}
        </div>
      )}
      {(() => {
        const punchItems = collectPunchItems(activeMarkups);
        const hubItems = buildProjectHubInbox({
          mentions: mentionItems,
          seenMentionIds,
          punchItems,
          punchDocId: activeDocId,
          signatureEnvelopes,
          filter: hubFilter,
        });
        return (
          <div className="collab-mention-box" data-testid="collab-hub-inbox">
            <div className="collab-mention-head">
              <strong>Project Hub Inbox ({hubItems.length})</strong>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                onClick={() => setHubOpen((v) => !v)}
              >
                {hubOpen ? "Collapse" : "Expand"}
              </button>
            </div>
            {hubOpen && (
              <>
                <div className="pnl-btnrow pnl-btnrow--wrap">
                  {(["all", "mention", "punch", "signature"] as const).map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className={`pnl-btn2 pnl-btn2--sm${hubFilter === kind ? " active" : ""}`}
                      data-testid={`collab-hub-filter-${kind}`}
                      onClick={() => setHubFilter(kind)}
                    >
                      {kind === "all" ? "All" : kind === "mention" ? "Mentions" : kind === "punch" ? "Punch" : "Signatures"}
                    </button>
                  ))}
                </div>
                {hubItems.length === 0 ? (
                  <p className="hint">No pending mentions, open punch items, or signature requests.</p>
                ) : (
                  hubItems.slice(0, 12).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="collab-mention-row"
                      onClick={() => {
                        if (item.kind === "mention" && item.mention) {
                          handleMentionJump(item.mention);
                        } else if (item.kind === "punch" && item.docId && item.page !== undefined) {
                          const target = activeMarkups.find((m) => m.id === item.markupId);
                          if (item.markupId) useSceneStore.getState().setSelection(item.docId, [item.markupId]);
                          revealOnPage({
                            docId: item.docId,
                            page: item.page,
                            ...(target ? { rect: markupBounds(target) } : {}),
                            mode: "fitPage",
                          });
                        } else if (item.kind === "signature") {
                          if (!shell.isPanelOpen("signatures")) shell.togglePanel("signatures");
                        }
                      }}
                    >
                      <span><strong>[{item.badge}]</strong> {item.title}</span>
                      <span className="hint">{item.detail}</span>
                    </button>
                  ))
                )}
              </>
            )}
          </div>
        );
      })()}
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
