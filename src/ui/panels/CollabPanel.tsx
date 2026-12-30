import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Select } from "../common/Select";
import { useSettingsStore } from "../../state/settingsStore";
import { checkServerAuthConfig, checkServerInfo, tokenForServer, useServerAuthStore } from "../../state/serverAuthStore";
import { describeCloudCapabilities, fetchMySpaces, isServerServiceEnabled, normalizeMySpaces, type MySpacesResponse } from "../../ipc/serverAuthClient";
import {
  addCloudProjectLink,
  createCloudProject,
  deleteCloudProject,
  fetchCloudAuditEvents,
  fetchCloudMe,
  fetchCloudNotifications,
  fetchCloudOrgDetails,
  fetchCloudProjectActivity,
  fetchCloudProjectLinks,
  fetchCloudProjects,
  inviteCloudProjectMember,
  isCloudOrgOwner,
  markCloudNotificationRead,
  openCloudBillingSession,
  removeCloudProjectLink,
  subscribeCloudNotificationStream,
  updateCloudOrg,
  type CloudMeResponse,
  type CloudOrg,
  type CloudOrgDetails,
  type CloudProject,
  type CloudProjectActivityItem,
} from "../../ipc/cloudClient";
import { serverBase, sha256Hex } from "../../ipc/huddleClient";
import { resumableUpload, uploadMailShare } from "../../ipc/resumableUpload";
import { openDocumentSource } from "../huddles/uploadToHuddle";
import { LanAutoDiscoveryBanner } from "../huddles/collabSetupHelpers";
import { Toggle } from "../common/Toggle";
import { PanelMenu, usePanelMenu } from "./panelMenu";
import { useT } from "../useT";
import type { ContextMenuItem } from "../common/ContextMenu";
import { openHuddlesDialog } from "../huddles/huddlesDialogStore";
import { currentHuddleSession, jumpToHuddleChatRef, openHuddleDocument, useHuddleStore } from "../huddleSession";
import { BACKGROUND_CHECK_HINT } from "../huddles/huddlesModel";
import { openPlanroomDialog } from "../planroom/planroomDialogStore";
import { currentPlanroomSession, jumpToPlanroomChatRef, openPlanroomFile, refreshPlanroom, sendPlanroomChat, usePlanroomStore } from "../planroomSession";
import { useCalibrationStore } from "../../state/calibrationStore";
import { currentAuthor } from "../../state/authorStore";
import { resolveAssemblies } from "../../engine/measure/assemblies";
import {
  STANDARD_BID_DIVISIONS,
  analyzeBidDayDivisionBoard,
  parseBidDayClaimsFromChat,
  serializeBidDayClaimChatTag,
  type BidDayDivisionClaim,
} from "../../engine/measure/bidDayBoard";
import { mayTakePlanroom } from "../../ipc/planroomProtocol";
const HuddlesPanel = lazy(() =>
  import("../huddles/HuddlesPanel").then((m) => ({ default: m.HuddlesPanel })),
);
const PlanroomView = lazy(() =>
  import("../planroom/PlanroomView").then((m) => ({ default: m.PlanroomView })),
);
const ServerAccountSection = lazy(() =>
  import("../settings/ServerAccountSection").then((m) => ({ default: m.ServerAccountSection })),
);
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
import { useMentionInboxStore } from "../../state/mentionInboxStore";
import { useProjectWorkspaceStore } from "../../state/projectWorkspaceStore";
import { useSetsStore } from "../../state/setsStore";
import {
  amprojAppBadge,
  buildAmprojJumpUrl,
  parseAmproj,
  serializeAmproj,
} from "../../engine/interop/amproj";
import {
  buildSignedAuditBundle,
  buildSignedAuditReportPdf,
  exportSignedAuditCsv,
  exportSignedAuditJson,
  verifyAuditBundleHashChain,
  type OrgAuditRecord,
} from "../../engine/collab/auditLogExport";
import { openSuiteUrl, pickSaveAnyFile, writeFileBytes } from "../../ipc/commands";
import { buildReviewStream, filterReviewStream, type ReviewStreamScope } from "../../engine/collab/reviewStream";
import { addReply } from "../../engine/scene/replyThread";
import { ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import { history } from "../../engine/commands/history";
import { newId } from "../../engine/scene/markup";
import {
  DISCIPLINES,
  buildSignoffCoverPdf,
  type DisciplineSignoffRecord,
  type SignoffDiscipline,
  type SignoffStatus,
} from "../../engine/interop/disciplineSignoff";
import {
  buildCollabHandoffUrls,
  buildServerResourceOpenUrl,
  parseCollabHandoffUrl,
  readSavedGuestName,
  saveGuestName,
  takePendingCollabHandoff,
  setPendingCollabHandoff,
  type CollabHandoffTarget,
} from "../../engine/interop/collabHandoff";

type CollabTab = "huddles" | "planroom" | "review" | "server";

/**
 * The Collaboration panel host — unifies Huddles, Plan Room, and Server Account
 * into one tabbed collaboration panel (`id: "collaboration"`, visible on both
 * desktop and web builds).
 */
export function CollabPanel() {
  const t = useT();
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
  const [hubOpen, setHubOpen] = useState(false);
  const openingHandoffRef = useRef(false);
  const [cloudOrg, setCloudOrg] = useState<CloudOrg | null>(null);
  const [cloudOrgDetails, setCloudOrgDetails] = useState<CloudOrgDetails | null>(null);
  const [cloudActor, setCloudActor] = useState<CloudMeResponse["actor"] | null>(null);
  const [cloudProjects, setCloudProjects] = useState<CloudProject[]>([]);
  const [cloudActivityByProject, setCloudActivityByProject] = useState<Record<string, CloudProjectActivityItem[] | null>>({});
  const [cloudActivityOpen, setCloudActivityOpen] = useState<Record<string, boolean>>({});
  const [cloudBrowserQuery, setCloudBrowserQuery] = useState("");
  const [cloudBrowserKind, setCloudBrowserKind] = useState<"all" | "planroom" | "huddle" | "draft_space" | "sequence_room" | "mail_thread" | "record_job" | "active_file">("all");
  const [mySpaces, setMySpaces] = useState<MySpacesResponse | null>(null);
  const [mySpacesServer, setMySpacesServer] = useState<string>("");
  const [mySpacesStatus, setMySpacesStatus] = useState<string | null>(null);
  const [mySpacesBusy, setMySpacesBusy] = useState(false);
  const [cloudSseState, setCloudSseState] = useState<"off" | "connecting" | "live" | "error">("off");
  const [orgDisplayDraft, setOrgDisplayDraft] = useState("");
  const [newProjectName, setNewProjectName] = useState("");
  const [inviteDrafts, setInviteDrafts] = useState<Record<string, string>>({});
  const [inviteRoles, setInviteRoles] = useState<Record<string, "member" | "viewer" | "owner">>({});
  const [cloudOwnerStatus, setCloudOwnerStatus] = useState<string | null>(null);
  const [cloudOwnerBusy, setCloudOwnerBusy] = useState(false);
  const cloudMentions = useMentionInboxStore((s) => s.cloudMentions);
  const upsertCloudMention = useMentionInboxStore((s) => s.upsertCloudMention);
  const setCloudMentions = useMentionInboxStore((s) => s.setCloudMentions);
  const clearCloudMentions = useMentionInboxStore((s) => s.clearCloudMentions);
  const authSessions = useServerAuthStore((s) => s.sessions);
  const [hubFilter, setHubFilter] = useState<ProjectHubInboxFilter>("all");
  const [reviewScope, setReviewScope] = useState<ReviewStreamScope>("all");
  const [reviewQuery, setReviewQuery] = useState("");
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const shell = useShell();
  const signatureEnvelopes = useSignatureRequestStore((s) => s.envelopes);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const signoffStorageKey = activeDocId ? `redline.signoff.v1:${activeDocId}` : null;
  const [signoffRecords, setSignoffRecords] = useState<Record<SignoffDiscipline, DisciplineSignoffRecord>>(() => {
    const base = {} as Record<SignoffDiscipline, DisciplineSignoffRecord>;
    for (const d of DISCIPLINES) base[d] = { discipline: d, status: "pending", by: "", at: 0 };
    return base;
  });
  const [signoffNote, setSignoffNote] = useState<string | null>(null);
  useEffect(() => {
    const base = {} as Record<SignoffDiscipline, DisciplineSignoffRecord>;
    for (const d of DISCIPLINES) base[d] = { discipline: d, status: "pending", by: "", at: 0 };
    if (signoffStorageKey) {
      try {
        const raw = localStorage.getItem(signoffStorageKey);
        if (raw) {
          const parsed = JSON.parse(raw) as Partial<Record<SignoffDiscipline, DisciplineSignoffRecord>>;
          for (const d of DISCIPLINES) {
            if (parsed[d] && typeof parsed[d] === "object") {
              base[d] = { ...base[d], ...parsed[d], discipline: d };
            }
          }
        }
      } catch {
        /* ignore malformed localStorage */
      }
    }
    setSignoffRecords(base);
  }, [signoffStorageKey]);
  const updateSignoff = (d: SignoffDiscipline, status: SignoffStatus) => {
    const next = {
      ...signoffRecords,
      [d]: {
        discipline: d,
        status,
        by: guestName.trim() || "Reviewer",
        at: status === "pending" ? 0 : Date.now(),
      },
    };
    setSignoffRecords(next);
    if (signoffStorageKey) {
      try {
        localStorage.setItem(signoffStorageKey, JSON.stringify(next));
      } catch {
        /* ignore quota */
      }
    }
  };
  const exportStandaloneSignoffPdf = async () => {
    const docName = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId)?.name ?? "Sheet Set";
    const bytes = await buildSignoffCoverPdf({
      projectTitle: docName,
      fileName: docName,
      records: signoffRecords,
    });
    const fileName = `${docName.replace(/\.pdf$/i, "")}-signoff-cover.pdf`;
    if (hasTauri()) {
      const outPath = await pickSaveAnyFile(fileName);
      if (!outPath) return;
      await writeFileBytes(outPath, bytes);
    } else {
      const blob = new Blob([new Uint8Array(bytes)], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    setSignoffNote("Exported Approval Cover Sheet PDF.");
  };
  const activeMarkups = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId]?.markups : undefined) ?? EMPTY_SCENE.markups);
  const seenMentionIds = useMentionInboxStore((s) => s.seenIds);
  const markMentionSeen = useMentionInboxStore((s) => s.markSeen);
  const markAllMentionsSeen = useMentionInboxStore((s) => s.markAllSeen);
  const [seqServer, setSeqServer] = useState(() => loadStoredSequenceTarget().serverUrl || defaultSequenceServerUrl());
  const [seqRoomId, setSeqRoomId] = useState(() => loadStoredSequenceTarget().roomId);
  const [seqSheetId, setSeqSheetId] = useState(() => loadStoredSequenceTarget().sheetId);
  const [seqBusy, setSeqBusy] = useState(false);
  const [seqStatus, setSeqStatus] = useState<string | null>(null);
  const [seqError, setSeqError] = useState<string | null>(null);
  const [bidClaimDiv, setBidClaimDiv] = useState<string>("09");
  const [localBidClaims, setLocalBidClaims] = useState<BidDayDivisionClaim[]>(() => {
    try {
      const raw = localStorage.getItem("amalgative-bid-day-claims");
      return raw ? (JSON.parse(raw) as BidDayDivisionClaim[]) : [];
    } catch {
      return [];
    }
  });
  const activeCal = useCalibrationStore((s) => (activeDocId ? (s.byDoc[activeDocId] ?? null) : null));
  const customAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);

  const bidDayBoard = useMemo(() => {
    const chatClaims = parseBidDayClaimsFromChat(
      planroomChat.map((m) => ({
        author: typeof m.author === "string" ? m.author : undefined,
        text: typeof m.text === "string" ? m.text : undefined,
        ts: typeof m.ts === "number" ? m.ts : undefined,
      })),
    );
    return analyzeBidDayDivisionBoard({
      markups: activeMarkups,
      assemblies: resolveAssemblies(customAssemblies),
      calibration: activeCal,
      claims: [...localBidClaims, ...chatClaims],
    });
  }, [activeMarkups, customAssemblies, activeCal, localBidClaims, planroomChat]);

  const handleClaimBidDivision = () => {
    const divInfo = STANDARD_BID_DIVISIONS.find((d) => d.csiDivision === bidClaimDiv) ?? STANDARD_BID_DIVISIONS[0]!;
    const ownerName = currentAuthor()?.trim() || "Estimator";
    const claim: BidDayDivisionClaim = {
      csiDivision: divInfo.csiDivision,
      csiLabel: divInfo.csiLabel,
      ownerName,
      status: "in-progress",
      updatedAt: Date.now(),
    };
    setLocalBidClaims((prev) => {
      const next = [...prev.filter((c) => c.csiDivision !== claim.csiDivision), claim];
      try {
        localStorage.setItem("amalgative-bid-day-claims", JSON.stringify(next));
      } catch {
        /* ignore storage error */
      }
      return next;
    });
    if (planroomPhase === "in") {
      void sendPlanroomChat(serializeBidDayClaimChatTag(claim));
    }
  };
  const projManifest = useProjectWorkspaceStore((s) => s.manifest);
  const projDirty = useProjectWorkspaceStore((s) => s.dirty);
  const projInputRef = useRef<HTMLInputElement | null>(null);
  const [auditStatus, setAuditStatus] = useState<string | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);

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
      if (target.kind === "connect") {
        setTab("server");
        if (target.server) void checkServerInfo(serverBase(target.server));
        return;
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
    openingHandoffRef.current = true;
    setPendingHandoffFileId(null);
    void openPlanroomFile(fid)
      .then(() => {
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
          requestAnimationFrame(() => bus.emit("model3d:focusPin", { pinId: dl.pinId! }));
        }
      })
      .finally(() => {
        openingHandoffRef.current = false;
      });
  }, [planroomPhase, pendingHandoffFileId, pendingDeepLink]);

  useEffect(() => {
    if (huddlePhase !== "in" || !pendingHuddleDocId || !huddleState) return;
    const docEntry = huddleState.documents.find((d) => d.docId === pendingHuddleDocId) ?? huddleState.documents[0];
    if (!docEntry) return;
    openingHandoffRef.current = true;
    setPendingHuddleDocId(null);
    void openHuddleDocument(docEntry.docId, docEntry.name)
      .then(() => {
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
          requestAnimationFrame(() => bus.emit("model3d:focusPin", { pinId: dl.pinId! }));
        }
      })
      .finally(() => {
        openingHandoffRef.current = false;
      });
  }, [huddlePhase, pendingHuddleDocId, huddleState, pendingDeepLink]);

  useEffect(() => {
    if (!pendingDeepLink || pendingHandoffFileId || pendingHuddleDocId || openingHandoffRef.current) return;
    if (!pendingDeepLink.pinId && pendingDeepLink.page === undefined && !pendingDeepLink.markupId) return;
    const dl = pendingDeepLink;
    setPendingDeepLink(null);
    const docId = useDocumentsStore.getState().activeDocId;
    if (docId && dl.page !== undefined) revealOnPage({ docId, page: dl.page, mode: "center" });
    if (docId && dl.markupId) useSceneStore.getState().setSelection(docId, [dl.markupId]);
    if (dl.pinId) {
      bus.emit("panel:open", { id: "3d-model" });
      requestAnimationFrame(() => bus.emit("model3d:focusPin", { pinId: dl.pinId! }));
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
    const local = collectMentionsForUser(sources, me);
    const byId = new Map<string, MentionInboxItem>();
    for (const item of local) byId.set(item.id, item);
    for (const item of cloudMentions) byId.set(item.id, item);
    return [...byId.values()].sort((a, b) => b.ts - a.ts);
  }, [huddlePhase, huddleChat, huddleMe, huddleState, planroomPhase, planroomChat, planroomMe, planroomSummary, cloudMentions]);

  const activeCloudServer = useMemo(() => {
    const candidates = [...new Set([
      currentHuddleSession()?.base,
      currentPlanroomSession()?.base,
      ...Object.keys(authSessions),
    ].filter((u): u is string => !!u).map(serverBase))];
    return (
      candidates.find((u) => serverInfos[u]?.capabilities?.cloud?.clientApi === true && !!authSessions[u]?.token) ??
      null
    );
  }, [serverInfos, authSessions, huddlePhase, planroomPhase]);

  useEffect(() => {
    if (!activeCloudServer) {
      setCloudOrg(null);
      setCloudOrgDetails(null);
      setCloudActor(null);
      setCloudProjects([]);
      setCloudActivityByProject({});
      setCloudSseState("off");
      clearCloudMentions();
      return;
    }
    const token = tokenForServer(activeCloudServer);
    if (!token) return;
    const ctrl = new AbortController();
    let cancelled = false;
    setCloudSseState("connecting");

    void (async () => {
      const me = await fetchCloudMe(activeCloudServer, token);
      if (cancelled) return;
      if (me) {
        setCloudOrg(me.org);
        setCloudActor(me.actor);
        setOrgDisplayDraft(me.org.displayName);
        const projects = me.projects?.length ? me.projects : await fetchCloudProjects(activeCloudServer, token, me.org.orgId);
        if (!cancelled) setCloudProjects(projects);
        if (isCloudOrgOwner(me.org, me.actor)) {
          const details = await fetchCloudOrgDetails(activeCloudServer, token, me.org.orgId);
          if (!cancelled) setCloudOrgDetails(details);
        } else if (!cancelled) {
          setCloudOrgDetails(null);
        }
        const notes = await fetchCloudNotifications(activeCloudServer, token, { unreadOnly: true, orgId: me.org.orgId });
        if (!cancelled) {
          setCloudMentions(
            notes.map((n) => ({
              id: `cloud:${n.id}`,
              sourceKind: "cloud",
              roomName: n.resourceKind,
              sender: n.actor,
              text: n.excerpt,
              ts: n.at,
              cloudNotificationId: n.id,
              cloudServer: activeCloudServer,
              projectId: n.projectId,
              resourceKind: n.resourceKind,
              resourceId: n.resourceId,
            })),
          );
        }
        void subscribeCloudNotificationStream({
          server: activeCloudServer,
          token,
          orgId: me.org.orgId,
          signal: ctrl.signal,
          onConnected: () => !cancelled && setCloudSseState("live"),
          onError: () => !cancelled && setCloudSseState("error"),
          onMention: (n) => {
            if (cancelled) return;
            upsertCloudMention({
              id: `cloud:${n.id}`,
              sourceKind: "cloud",
              roomName: n.resourceKind,
              sender: n.actor,
              text: n.excerpt,
              ts: n.at,
              cloudNotificationId: n.id,
              cloudServer: activeCloudServer,
              projectId: n.projectId,
              resourceKind: n.resourceKind,
              resourceId: n.resourceId,
            });
          },
        });
      }
    })();

    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [activeCloudServer, clearCloudMentions, setCloudMentions, upsertCloudMention]);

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
    markMentionSeen(item.id);
    if (item.sourceKind === "cloud") {
      if (item.cloudServer && item.cloudNotificationId) {
        const tok = tokenForServer(item.cloudServer);
        if (tok) void markCloudNotificationRead(item.cloudServer, tok, item.cloudNotificationId, cloudOrg?.orgId);
      }
      if (item.resourceKind === "huddle") setTab("huddles");
      else if (item.resourceKind === "planroom") setTab("planroom");
      return;
    }
    const msgId = item.messageId ?? item.id;
    if (item.sourceKind === "huddle") {
      setTab("huddles");
      if (item.refDocId) void jumpToHuddleChatRef(item.refDocId, item.refPage, item.markupId);
    } else {
      setTab("planroom");
      if (item.refDocId) void jumpToPlanroomChatRef(item.refDocId, item.refPage, item.markupId);
    }
    window.setTimeout(() => {
      bus.emit("collab:highlightMessage", { roomKind: item.sourceKind === "huddle" ? "huddle" : "planroom", messageId: msgId });
    }, 60);
  };

  const handlePullSequencePdf = async () => {
    const pairedFallback =
      currentPlanroomSession()?.base ||
      currentHuddleSession()?.base ||
      Object.keys(authSessions)[0] ||
      defaultSequenceServerUrl();
    const srv = seqServer.trim() || pairedFallback;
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
      const wsSt = useProjectWorkspaceStore.getState();
      if (wsSt.manifest) {
        wsSt.logActivity({
          app: "sequence",
          summary: `Pulled ${model.tasks.length} schedule tasks into ${docTitle}`,
        });
      }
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
                aria-label={t("collab.dismissBannerAria")}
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
                placeholder={t("collab.displayNamePlaceholder")}
                onChange={(e) => setGuestName(e.target.value)}
              />
              <button type="button" className="pnl-btn pnl-btn--sm" onClick={openGuestJoinFromBanner}>
                Join in Browser
              </button>
            </div>
          )}
        </div>
      ) : null}
      {activeCloudBadges.length > 0 && (
        <div className="collab-cloud-banner" data-testid="collab-cloud-banner">
          <strong>Amalgative Cloud</strong>
          <span className="hint">{activeCloudBadges.join(" · ")}</span>
        </div>
      )}
      <LanAutoDiscoveryBanner
        knownUrls={[
          ...(useSettingsStore.getState().settings.collab.pairedServers ?? []),
          ...useSettingsStore.getState().settings.collab.huddles.map((h) => h.server),
          ...useSettingsStore.getState().settings.collab.planrooms.map((p) => p.server),
          ...Object.keys(authSessions),
        ]}
        onConnect={(url) => {
          const base = serverBase(url);
          update((st) => ({
            ...st,
            collab: {
              ...st.collab,
              pairedServers: [...new Set([...(st.collab.pairedServers ?? []), base])],
            },
          }));
          void checkServerAuthConfig(base).catch(() => {});
          setTab("server");
        }}
      />
      <details className="pnl-collapsible" data-testid="collab-amproj-workspace">
        <summary className="pnl-subhead">
          Project Workspace (.amproj){projManifest ? ` · ${projManifest.name}${projDirty ? "*" : ""}` : ""}
        </summary>
        <div className="pnl-btnrow pnl-btnrow--wrap">
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="amproj-new-btn"
            onClick={() => {
              const activeDoc = useDocumentsStore.getState().getActive();
              useProjectWorkspaceStore.getState().newProject({
                name: activeDoc ? activeDoc.name.replace(/\.[^.]+$/, "") : "New Project",
                ...(activeCloudServer ? { serverUrl: activeCloudServer } : {}),
              });
            }}
          >
            New
          </button>
          <button
            type="button"
            className="pnl-btn2 pnl-btn2--sm"
            data-testid="amproj-open-btn"
            onClick={() => projInputRef.current?.click()}
          >
            Open…
          </button>
          <input
            ref={projInputRef}
            type="file"
            accept=".amproj,.json,application/json"
            className="pnl-hidden-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              void file.text().then((txt) => {
                const parsed = parseAmproj(txt);
                if (parsed) {
                  useProjectWorkspaceStore.getState().loadManifest(parsed, null);
                } else {
                  setAuditStatus("Invalid .amproj workspace manifest.");
                }
              });
            }}
          />
          {projManifest && (
            <>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="amproj-save-btn"
                onClick={() => {
                  void (async () => {
                    const name = `${projManifest.name.replace(/[^a-zA-Z0-9._-]+/g, "_")}.amproj`;
                    const target = await pickSaveAnyFile(name);
                    if (!target) return;
                    await writeFileBytes(target, new TextEncoder().encode(serializeAmproj(projManifest)), "application/json");
                    useProjectWorkspaceStore.getState().markSaved(target);
                  })();
                }}
              >
                Save…
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="amproj-link-doc-btn"
                onClick={() => {
                  const doc = useDocumentsStore.getState().getActive();
                  if (!doc) return;
                  useProjectWorkspaceStore.getState().addAsset({
                    kind: "redline-pdf",
                    name: doc.name,
                    ...(doc.path ? { path: doc.path } : {}),
                  });
                }}
              >
                + Doc
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                onClick={() => {
                  const openSet = useSetsStore.getState().set;
                  if (!openSet) return;
                  useProjectWorkspaceStore.getState().addAsset({
                    kind: "redline-set",
                    name: `${openSet.name}.amset`,
                    ...(openSet.path ? { path: openSet.path } : {}),
                  });
                }}
              >
                + Set
              </button>
            </>
          )}
        </div>
        {projManifest && projManifest.assets.length > 0 ? (
          <div className="pnl-list">
            {projManifest.assets.map((asset) => {
              const jumpUrl = buildAmprojJumpUrl(asset, projManifest);
              return (
                <div key={asset.id} className="sigreq-row">
                  <button
                    type="button"
                    className="collab-mention-row"
                    onClick={() => {
                      if (jumpUrl) {
                        if (hasTauri()) void openSuiteUrl(jumpUrl);
                        else window.open(jumpUrl, "_blank", "noopener");
                      } else if (asset.kind === "redline-pdf") {
                        const match = useDocumentsStore.getState().documents.find((d) => d.path === asset.path || d.name === asset.name);
                        if (match) bus.emit("document:focus", { docId: match.id });
                      }
                    }}
                  >
                    <span><strong>[{amprojAppBadge(asset.kind)}]</strong> {asset.name}</span>
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    aria-label={`Remove ${asset.name}`}
                    onClick={() => useProjectWorkspaceStore.getState().removeAsset(asset.id)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="hint">Link Redline Sets, Draft CAD/BIM, Sequence schedules, and Cloud rooms into one manifest.</p>
        )}
      </details>

      <details className="pnl-collapsible" data-testid="collab-audit-export">
        <summary className="pnl-subhead">Organization Audit Log</summary>
        <div className="pnl-btnrow pnl-btnrow--wrap">
          {(["json", "csv", "pdf"] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              disabled={auditBusy}
              data-testid={`collab-audit-export-${fmt}`}
              onClick={() => {
                void (async () => {
                  setAuditBusy(true);
                  setAuditStatus(null);
                  try {
                    const fetchAllChat = async (
                      sess: { listChat: (opts?: { before?: number; limit?: number }) => Promise<{ ok: true; value: { messages: typeof huddleChat; hasMore: boolean } } | { ok: false }> } | null,
                      fallback: typeof huddleChat,
                    ) => {
                      if (!sess) return fallback;
                      const seen = new Map<string, (typeof huddleChat)[number]>();
                      for (const m of fallback) seen.set(m.id, m);
                      let before: number | undefined;
                      for (let page = 0; page < 20; page++) {
                        const r = await sess.listChat({ ...(before !== undefined ? { before } : {}), limit: 100 });
                        if (!r.ok) break;
                        if (r.value.messages.length === 0) break;
                        let oldest = Number.POSITIVE_INFINITY;
                        for (const m of r.value.messages) {
                          seen.set(m.id, m);
                          if (m.at < oldest) oldest = m.at;
                        }
                        if (!r.value.hasMore || !Number.isFinite(oldest) || oldest === before) break;
                        before = oldest;
                      }
                      return [...seen.values()].sort((a, b) => a.at - b.at);
                    };
                    const [allHuddleChat, allPlanroomChat] = await Promise.all([
                      fetchAllChat(currentHuddleSession(), huddleChat),
                      fetchAllChat(currentPlanroomSession(), planroomChat),
                    ]);
                    const records: Omit<OrgAuditRecord, "entryHash">[] = [
                      ...allHuddleChat.map((m) => ({
                        ts: m.at,
                        source: "huddle" as const,
                        actor: m.senderName || m.sender,
                        action: "chat",
                        detail: m.body,
                      })),
                      ...allPlanroomChat.map((m) => ({
                        ts: m.at,
                        source: "planroom" as const,
                        actor: m.senderName || m.sender,
                        action: "chat",
                        detail: m.body,
                      })),
                      ...(projManifest?.activity ?? []).map((a) => ({
                        ts: a.ts,
                        source: (a.app === "cloud" ? "cloud" : "workspace") as OrgAuditRecord["source"],
                        actor: a.actor || "local",
                        action: a.app,
                        detail: a.summary,
                      })),
                    ];
                    if (activeCloudServer) {
                      const tok = tokenForServer(activeCloudServer);
                      if (tok) {
                        const cloud = await fetchCloudAuditEvents(activeCloudServer, tok, { orgId: cloudOrg?.orgId });
                        for (const ev of cloud.events) {
                          records.push({ ts: ev.ts, source: "cloud", actor: ev.actor, action: ev.action, detail: ev.detail });
                        }
                      }
                    }
                    const bundle = await buildSignedAuditBundle(cloudOrg?.displayName ?? projManifest?.name ?? "Amalgative Workspace", records);
                    const verified = await verifyAuditBundleHashChain(bundle);
                    const baseName = `audit-log-${new Date().toISOString().slice(0, 10)}.${fmt}`;
                    const target = await pickSaveAnyFile(baseName);
                    if (!target) return;
                    if (fmt === "json") {
                      await writeFileBytes(target, new TextEncoder().encode(exportSignedAuditJson(bundle)), "application/json");
                    } else if (fmt === "csv") {
                      await writeFileBytes(target, new TextEncoder().encode(exportSignedAuditCsv(bundle)), "text/csv");
                    } else {
                      const pdfBytes = await buildSignedAuditReportPdf(bundle);
                      await writeFileBytes(target, pdfBytes, "application/pdf");
                    }
                    setAuditStatus(`Exported ${bundle.entryCount} entries${verified ? " · ✓ chain verified" : ""} (root ${bundle.chainRootSha256.slice(0, 10)}…).`);
                  } catch (e) {
                    setAuditStatus(e instanceof Error ? e.message : String(e));
                  } finally {
                    setAuditBusy(false);
                  }
                })();
              }}
            >
              Export {fmt.toUpperCase()}
            </button>
          ))}
        </div>
        {auditStatus ? <p className="hint" role="status" aria-live="polite">{auditStatus}</p> : null}
      </details>

      {cloudOrg && (() => {
        const isOwner = isCloudOrgOwner(cloudOrg, cloudActor);
        const prSess = currentPlanroomSession();
        const huSess = currentHuddleSession();
        const activeRoomInfo = prSess
          ? {
              kind: "planroom" as const,
              server: prSess.base,
              id: prSess.planroomId,
              code: useSettingsStore.getState().settings.collab.planrooms.find((p) => p.planroomId === prSess.planroomId)?.code ?? "",
              label: planroomSummary?.title || "Plan Room",
            }
          : huSess
            ? {
                kind: "huddle" as const,
                server: huSess.base,
                id: huSess.huddleId,
                code: useSettingsStore.getState().settings.collab.huddles.find((h) => h.huddleId === huSess.huddleId)?.code ?? "",
                label: huddleState?.title || "Huddle",
              }
            : null;
        const activeDeepLinkCap = activeRoomInfo ? serverInfos[serverBase(activeRoomInfo.server)]?.deepLinks : undefined;
        const activeRedlineDisabled =
          (activeCloudServer !== null && !isServerServiceEnabled(serverInfos[activeCloudServer], "redline")) ||
          (activeRoomInfo !== null && !isServerServiceEnabled(serverInfos[serverBase(activeRoomInfo.server)], "redline"));
        return (
          <div className="collab-cloud-card" data-testid="collab-cloud-projects">
            {activeRedlineDisabled && (
              <div className="pnl-note pnl-note--warn" data-testid="collab-redline-disabled">
                {t("collab.redlineDisabled")}
              </div>
            )}
            <div className="collab-mention-head">
              <strong>
                {cloudOrg.displayName}
                {cloudOrg.planTier ? ` (${cloudOrg.planTier})` : ""}
              </strong>
              <span className="hint" data-testid="collab-sse-status">
                SSE: {cloudSseState}
              </span>
            </div>
            {cloudOrgDetails?.usage && (
              <div className="hint" data-testid="collab-cloud-org-usage">
                {`${cloudOrgDetails.usage.projects} project${cloudOrgDetails.usage.projects === 1 ? "" : "s"} · ${cloudOrgDetails.usage.seats} seat${cloudOrgDetails.usage.seats === 1 ? "" : "s"} · ${(cloudOrgDetails.usage.storageBytes / (1024 * 1024)).toFixed(1)} MB used`}
                {cloudOrgDetails.members ? ` · ${cloudOrgDetails.members.length} members` : ""}
              </div>
            )}
            {(() => {
              const items: {
                key: string;
                kind: "planroom" | "huddle" | "draft_space" | "sequence_room" | "mail_thread" | "record_job" | "active_file";
                label: string;
                meta: string;
                onOpen: () => void;
                webUrl?: string;
              }[] = [];
              for (const proj of cloudProjects) {
                for (const lk of proj.links ?? []) {
                  const targetUrl = lk.openUrl || lk.webOpenUrl || "";
                  items.push({
                    key: `link:${proj.id}:${lk.kind}:${lk.resourceId}`,
                    kind: lk.kind,
                    label: lk.label || lk.resourceId,
                    meta: `${proj.name} · ${lk.kind.replace("_", " ")}`,
                    ...(lk.webOpenUrl ? { webUrl: lk.webOpenUrl } : {}),
                    onOpen: () => {
                      if (!targetUrl) return;
                      if (lk.kind === "planroom" || lk.kind === "huddle") {
                        const parsed =
                          parseCollabHandoffUrl(targetUrl) ??
                          (lk.webOpenUrl ? parseCollabHandoffUrl(lk.webOpenUrl) : null);
                        if (parsed) {
                          bus.emit("collab:handoff", parsed);
                          return;
                        }
                      }
                      const openTarget = hasTauri() ? lk.openUrl || lk.webOpenUrl : lk.webOpenUrl || lk.openUrl;
                      if (!openTarget) return;
                      if (hasTauri()) void openSuiteUrl(openTarget);
                      else window.open(openTarget, "_blank", "noopener");
                    },
                  });
                }
              }
              if (planroomPhase === "in" && planroomSummary) {
                for (const f of planroomSummary.files) {
                  items.push({
                    key: `prfile:${f.fileId}`,
                    kind: "active_file",
                    label: f.name,
                    meta: `Plan Room · v${f.currentVersion}`,
                    onOpen: () => {
                      setTab("planroom");
                      void openPlanroomFile(f.fileId);
                    },
                  });
                }
              }
              if (huddlePhase === "in" && huddleState) {
                for (const d of huddleState.documents) {
                  items.push({
                    key: `hdoc:${d.docId}`,
                    kind: "active_file",
                    label: d.name,
                    meta: `Huddle · ${d.status}`,
                    onOpen: () => {
                      setTab("huddles");
                      void openHuddleDocument(d.docId, d.name);
                    },
                  });
                }
              }
              const q = cloudBrowserQuery.trim().toLowerCase();
              const filtered = items.filter((it) => {
                if (cloudBrowserKind !== "all" && it.kind !== cloudBrowserKind) return false;
                if (q && !`${it.label} ${it.meta}`.toLowerCase().includes(q)) return false;
                return true;
              });
              return (
                <details className="pnl-collapsible" data-testid="collab-cloud-browser">
                  <summary className="pnl-subhead">Cloud Resources &amp; Files ({filtered.length})</summary>
                  <div className="cloud-browser">
                    <input
                      type="search"
                      className="pnl-inp"
                      placeholder={t("collab.filterCloudPlaceholder")}
                      aria-label={t("collab.filterCloudAria")}
                      value={cloudBrowserQuery}
                      onChange={(e) => setCloudBrowserQuery(e.target.value)}
                    />
                    <div className="ai-chip-row">
                      {(
                        [
                          ["all", "All"],
                          ["planroom", "Plan Rooms"],
                          ["huddle", "Huddles"],
                          ["draft_space", "Draft"],
                          ["sequence_room", "Sequence"],
                          ["mail_thread", "Mail"],
                          ["record_job", "Record"],
                          ["active_file", "Active Files"],
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          className={`ai-chip${cloudBrowserKind === k ? " ai-chip--active" : ""}`}
                          onClick={() => setCloudBrowserKind(k)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                    {filtered.length === 0 ? (
                      <p className="hint">No matching Cloud resources or active files.</p>
                    ) : (
                      filtered.slice(0, 20).map((it) => (
                        <div key={it.key} className="dlg-row-inline">
                          <button type="button" className="collab-mention-row dlg-grow" onClick={it.onOpen}>
                            <span><strong>{it.label}</strong></span>
                            <span className="hint">{it.meta}</span>
                          </button>
                          {it.webUrl && (
                            <button
                              type="button"
                              className="pnl-btn2 pnl-btn2--sm"
                              onClick={() => {
                                if (hasTauri()) void openSuiteUrl(it.webUrl!);
                                else window.open(it.webUrl!, "_blank", "noopener");
                              }}
                            >
                              Web
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </details>
              );
            })()}
            {activeCloudServer && (
              <div className="pnl-btnrow pnl-btnrow--wrap" data-testid="collab-cloud-quick-actions">
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="collab-start-huddle-current"
                  onClick={() => {
                    setTab("huddles");
                    openHuddlesDialog({ kind: "start" });
                  }}
                >
                  Start Huddle
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="collab-mail-share-btn"
                  disabled={cloudOwnerBusy || !activeDocId || !isServerServiceEnabled(serverInfos[activeCloudServer], "mailShares")}
                  title={
                    !isServerServiceEnabled(serverInfos[activeCloudServer], "mailShares")
                      ? t("collab.mailSharesDisabled")
                      : !activeDocId
                        ? "Open a PDF first"
                        : "Upload the active PDF as a 14-day expiring Mail Share link"
                  }
                  onClick={() => {
                    if (!isServerServiceEnabled(serverInfos[activeCloudServer], "mailShares")) {
                      setCloudOwnerStatus("Service disabled on server (mailShares).");
                      return;
                    }
                    const tok = tokenForServer(activeCloudServer);
                    const doc = activeDocId ? useDocumentsStore.getState().documents.find((d) => d.id === activeDocId) : undefined;
                    if (!tok || !doc) {
                      setCloudOwnerStatus("Sign in and open a PDF before sharing a 14-day link.");
                      return;
                    }
                    setCloudOwnerBusy(true);
                    setCloudOwnerStatus(`Creating 14-day share link for ${doc.name}…`);
                    void (async () => {
                      try {
                        const src = openDocumentSource(doc);
                        const bytes = await src.bytes();
                        const sha256 = await sha256Hex(bytes);
                        const res = await uploadMailShare({
                          baseUrl: activeCloudServer,
                          bearerToken: tok,
                          name: src.name,
                          bytes,
                          sha256,
                          onProgress: (f) => setCloudOwnerStatus(`Uploading ${src.name}… ${Math.round(f * 100)}%`),
                        });
                        if (res.ok) {
                          void navigator.clipboard?.writeText(res.value.downloadUrl);
                          setCloudOwnerStatus(`14-day share link copied for ${res.value.name}.`);
                        } else {
                          setCloudOwnerStatus(res.message);
                        }
                      } catch (e) {
                        setCloudOwnerStatus(e instanceof Error ? e.message : String(e));
                      } finally {
                        setCloudOwnerBusy(false);
                      }
                    })();
                  }}
                >
                  Share PDF Link (14d)
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="cloud-upload-current"
                  disabled={cloudOwnerBusy || !activeDocId}
                  title={!activeDocId ? "Open a PDF first" : "Upload the active PDF to the connected server"}
                  onClick={() => {
                    const tok = tokenForServer(activeCloudServer);
                    const doc = activeDocId ? useDocumentsStore.getState().documents.find((d) => d.id === activeDocId) : undefined;
                    if (!tok || !doc) {
                      setCloudOwnerStatus("Open a PDF before uploading.");
                      return;
                    }
                    const target = activeRoomInfo
                      ? { kind: activeRoomInfo.kind, id: activeRoomInfo.id }
                      : cloudProjects[0]
                        ? { kind: "draft-asset" as const, id: cloudProjects[0].id }
                        : null;
                    if (!target) {
                      setCloudOwnerStatus("Join a Huddle/Plan Room or create a Cloud project first.");
                      return;
                    }
                    setCloudOwnerBusy(true);
                    setCloudOwnerStatus(`Uploading ${doc.name}…`);
                    void (async () => {
                      try {
                        const src = openDocumentSource(doc);
                        const bytes = await src.bytes();
                        const sha256 = await sha256Hex(bytes);
                        const up = await resumableUpload({
                          baseUrl: activeCloudServer,
                          bearerToken: tok,
                          target: target.kind,
                          targetId: target.id,
                          bytes,
                          sha256,
                          name: src.name,
                        });
                        if (up.kind === "completed") {
                          setCloudOwnerStatus(`Uploaded ${doc.name}.`);
                        } else if (up.kind === "fallback-direct") {
                          setCloudOwnerStatus("This server does not expose direct Cloud PDF uploads yet — add it via a Huddle or Plan Room.");
                        } else {
                          setCloudOwnerStatus(up.message || "Upload failed.");
                        }
                      } catch (e) {
                        setCloudOwnerStatus(e instanceof Error ? e.message : String(e));
                      } finally {
                        setCloudOwnerBusy(false);
                      }
                    })();
                  }}
                >
                  Upload Current PDF
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="cloud-request-sign"
                  onClick={() => {
                    if (!shell.isPanelOpen("signatures")) shell.togglePanel("signatures");
                  }}
                >
                  Request Signatures…
                </button>
                {activeRoomInfo && activeDeepLinkCap?.enabled && (
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    data-testid="collab-copy-deeplink"
                    onClick={() => {
                      const { webOpenUrl, appOpenUrl } = buildServerResourceOpenUrl(
                        activeRoomInfo.server,
                        {
                          kind: activeRoomInfo.kind,
                          id: activeRoomInfo.id,
                          code: activeRoomInfo.code || undefined,
                          label: activeRoomInfo.label,
                        },
                        activeDeepLinkCap,
                      );
                      const copyText = webOpenUrl || appOpenUrl;
                      void navigator.clipboard?.writeText(copyText).catch(() => {});
                      setCloudOwnerStatus(`Copied deep link for ${activeRoomInfo.label}.`);
                    }}
                  >
                    Copy Deep Link
                  </button>
                )}
              </div>
            )}
            {cloudProjects.map((proj) => (
              <div key={proj.id} className="pnl-section">
                <div className="sigreq-row">
                  <span>
                    <strong>{proj.name}</strong> ({proj.links?.length ?? 0} links)
                  </span>
                  <span className="dlg-row-inline">
                    {activeCloudServer && (
                      <button
                        type="button"
                        className="pnl-btn2 pnl-btn2--sm"
                        onClick={() => {
                          const tok = tokenForServer(activeCloudServer);
                          if (!tok) return;
                          void fetchCloudProjectLinks(activeCloudServer, tok, proj.id, cloudOrg.orgId).then((links) => {
                            setCloudProjects((prev) => prev.map((p) => (p.id === proj.id ? { ...p, links } : p)));
                          });
                        }}
                      >
                        Sync Links
                      </button>
                    )}
                    {activeCloudServer && (
                      <button
                        type="button"
                        className={`pnl-btn2 pnl-btn2--sm${cloudActivityOpen[proj.id] ? " active" : ""}`}
                        data-testid="collab-cloud-project-activity-btn"
                        onClick={() => {
                          const nextOpen = !cloudActivityOpen[proj.id];
                          setCloudActivityOpen((prev) => ({ ...prev, [proj.id]: nextOpen }));
                          if (nextOpen && !cloudActivityByProject[proj.id]) {
                            const tok = tokenForServer(activeCloudServer);
                            if (!tok) return;
                            void fetchCloudProjectActivity(activeCloudServer, tok, proj.id, cloudOrg.orgId).then((events) => {
                              setCloudActivityByProject((prev) => ({ ...prev, [proj.id]: events }));
                            });
                          }
                        }}
                      >
                        Activity
                      </button>
                    )}
                    {isOwner && activeCloudServer && activeRoomInfo && (
                      <button
                        type="button"
                        className="tool"
                        disabled={cloudOwnerBusy}
                        title={`Link active ${activeRoomInfo.kind} to ${proj.name}`}
                        onClick={() => {
                          const tok = tokenForServer(activeCloudServer);
                          if (!tok) return;
                          setCloudOwnerBusy(true);
                          void addCloudProjectLink(
                            activeCloudServer,
                            tok,
                            proj.id,
                            { kind: activeRoomInfo.kind, resourceId: activeRoomInfo.id, label: activeRoomInfo.label },
                            cloudOrg.orgId,
                          )
                            .then((created) => {
                              if (created) {
                                setCloudProjects((prev) =>
                                  prev.map((p) => (p.id === proj.id ? { ...p, links: [...(p.links ?? []), created] } : p)),
                                );
                                setCloudOwnerStatus(`Linked "${activeRoomInfo.label}" to ${proj.name}.`);
                              }
                            })
                            .finally(() => setCloudOwnerBusy(false));
                        }}
                      >
                        Link Active
                      </button>
                    )}
                    {isOwner && activeCloudServer && (
                      <button
                        type="button"
                        className="tool"
                        disabled={cloudOwnerBusy}
                        aria-label={`Delete project ${proj.name}`}
                        onClick={() => {
                          const tok = tokenForServer(activeCloudServer);
                          if (!tok) return;
                          setCloudOwnerBusy(true);
                          void deleteCloudProject(activeCloudServer, tok, proj.id, cloudOrg.orgId)
                            .then((ok) => {
                              if (ok) {
                                setCloudProjects((prev) => prev.filter((p) => p.id !== proj.id));
                                setCloudOwnerStatus(`Deleted project "${proj.name}".`);
                              }
                            })
                            .finally(() => setCloudOwnerBusy(false));
                        }}
                      >
                        ×
                      </button>
                    )}
                  </span>
                </div>
                {proj.links && proj.links.length > 0 && (
                  <ul className="pnl-list">
                    {proj.links.map((lk) => {
                      const targetUrl = lk.openUrl || lk.webOpenUrl || "";
                      return (
                        <li key={`${lk.kind}:${lk.resourceId}`} className="dlg-row-inline">
                          <button
                            type="button"
                            className="collab-mention-row dlg-grow"
                            data-testid="collab-cloud-link"
                            disabled={!targetUrl}
                            onClick={() => {
                              if (!targetUrl) return;
                              if (lk.kind === "planroom" || lk.kind === "huddle") {
                                const parsed = parseCollabHandoffUrl(targetUrl) ?? (lk.webOpenUrl ? parseCollabHandoffUrl(lk.webOpenUrl) : null);
                                if (parsed) {
                                  bus.emit("collab:handoff", parsed);
                                  return;
                                }
                              }
                              const openTarget = hasTauri() ? lk.openUrl || lk.webOpenUrl : lk.webOpenUrl || lk.openUrl;
                              if (!openTarget) return;
                              if (hasTauri()) void openSuiteUrl(openTarget);
                              else window.open(openTarget, "_blank", "noopener");
                            }}
                          >
                            {lk.label || lk.resourceId} ({lk.kind})
                          </button>
                          {(lk.webOpenUrl || lk.openUrl) && (
                            <button
                              type="button"
                              className="pnl-btn2 pnl-btn2--sm"
                              title={t("collab.openBrowserTitle")}
                              onClick={() => {
                                const dlUrl = lk.webOpenUrl || lk.openUrl!;
                                if (hasTauri()) void openSuiteUrl(dlUrl);
                                else window.open(dlUrl, "_blank", "noopener");
                              }}
                            >
                              Open
                            </button>
                          )}
                          {isOwner && activeCloudServer && (
                            <button
                              type="button"
                              className="tool"
                              aria-label={`Remove link ${lk.label || lk.resourceId}`}
                              onClick={() => {
                                const tok = tokenForServer(activeCloudServer);
                                if (!tok) return;
                                void removeCloudProjectLink(activeCloudServer, tok, proj.id, lk.kind, lk.resourceId, cloudOrg.orgId).then(
                                  (ok) => {
                                    if (ok) {
                                      setCloudProjects((prev) =>
                                        prev.map((p) =>
                                          p.id === proj.id
                                            ? { ...p, links: (p.links ?? []).filter((x) => !(x.kind === lk.kind && x.resourceId === lk.resourceId)) }
                                            : p,
                                        ),
                                      );
                                    }
                                  },
                                );
                              }}
                            >
                              ×
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {activeCloudServer && (
                  <div className="dlg-row-inline" data-testid="cloud-invite-member">
                    <input
                      type="email"
                      className="pnl-inp dlg-grow"
                      placeholder={t("collab.inviteEmailPlaceholder")}
                      aria-label={`Invite member to ${proj.name}`}
                      value={inviteDrafts[proj.id] ?? ""}
                      onChange={(e) => setInviteDrafts((prev) => ({ ...prev, [proj.id]: e.target.value }))}
                    />
                    <Select<"member" | "viewer" | "owner">
                      className="pnl-inp"
                      ariaLabel={`Role for ${proj.name} invite`}
                      value={inviteRoles[proj.id] ?? "member"}
                      onChange={(v) =>
                        setInviteRoles((prev) => ({
                          ...prev,
                          [proj.id]: v,
                        }))
                      }
                      options={[
                        { value: "member", label: "Member" },
                        { value: "viewer", label: "Viewer" },
                        { value: "owner", label: "Owner" },
                      ]}
                    />
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      disabled={cloudOwnerBusy || !(inviteDrafts[proj.id] ?? "").trim()}
                      onClick={() => {
                        const tok = tokenForServer(activeCloudServer);
                        const identity = (inviteDrafts[proj.id] ?? "").trim();
                        if (!tok || !identity) return;
                        setCloudOwnerBusy(true);
                        void inviteCloudProjectMember(
                          activeCloudServer,
                          tok,
                          proj.id,
                          { identity, role: inviteRoles[proj.id] ?? "member" },
                          cloudOrg.orgId,
                        )
                          .then((res) => {
                            if (res.ok) {
                              setInviteDrafts((prev) => ({ ...prev, [proj.id]: "" }));
                              setCloudOwnerStatus(`Invited ${res.member.identity} to ${proj.name}.`);
                            } else {
                              setCloudOwnerStatus(res.error);
                            }
                          })
                          .finally(() => setCloudOwnerBusy(false));
                      }}
                    >
                      Invite
                    </button>
                  </div>
                )}
                {cloudActivityOpen[proj.id] && (
                  <div className="cloud-activity-list" data-testid="collab-cloud-project-activity">
                    {(cloudActivityByProject[proj.id] ?? null) === null ? (
                      <span className="hint">Loading activity…</span>
                    ) : (cloudActivityByProject[proj.id] ?? []).length === 0 ? (
                      <span className="hint">No project activity reported.</span>
                    ) : (
                      (cloudActivityByProject[proj.id] ?? []).slice(0, 12).map((ev) => (
                        <div key={ev.id} className="hint">
                          <strong>{ev.actor}</strong> · {ev.action}
                          {ev.detail ? ` — ${ev.detail}` : ""}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            ))}
            {isOwner && activeCloudServer && (
              <details className="pnl-collapsible" data-testid="collab-cloud-owner-controls">
                <summary className="pnl-subhead">Org Owner &amp; Billing</summary>
                <div className="dlg-row-inline">
                  <input
                    type="text"
                    className="pnl-inp dlg-grow"
                    aria-label={t("collab.orgNameAria")}
                    value={orgDisplayDraft}
                    onChange={(e) => setOrgDisplayDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="tool"
                    disabled={cloudOwnerBusy || !orgDisplayDraft.trim()}
                    onClick={() => {
                      const tok = tokenForServer(activeCloudServer);
                      if (!tok) return;
                      setCloudOwnerBusy(true);
                      void updateCloudOrg(activeCloudServer, tok, { displayName: orgDisplayDraft.trim() }, cloudOrg.orgId)
                        .then((updated) => {
                          if (updated) {
                            setCloudOrg(updated);
                            setCloudOwnerStatus(`Updated org name to "${updated.displayName}".`);
                          }
                        })
                        .finally(() => setCloudOwnerBusy(false));
                    }}
                  >
                    Save Org
                  </button>
                </div>
                <div className="dlg-row-inline">
                  <input
                    type="text"
                    className="pnl-inp dlg-grow"
                    placeholder={t("collab.newProjPlaceholder")}
                    aria-label={t("collab.newProjAria")}
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                  />
                  <button
                    type="button"
                    className="tool"
                    disabled={cloudOwnerBusy || !newProjectName.trim()}
                    onClick={() => {
                      const tok = tokenForServer(activeCloudServer);
                      if (!tok) return;
                      setCloudOwnerBusy(true);
                      void createCloudProject(activeCloudServer, tok, newProjectName.trim(), cloudOrg.orgId)
                        .then((created) => {
                          if (created) {
                            setCloudProjects((prev) => [...prev, created]);
                            setNewProjectName("");
                            setCloudOwnerStatus(`Created project "${created.name}".`);
                          }
                        })
                        .finally(() => setCloudOwnerBusy(false));
                    }}
                  >
                    + Project
                  </button>
                </div>
                <div className="pnl-btnrow pnl-btnrow--wrap">
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    disabled={cloudOwnerBusy}
                    onClick={() => {
                      const tok = tokenForServer(activeCloudServer);
                      if (!tok) return;
                      setCloudOwnerBusy(true);
                      void openCloudBillingSession(activeCloudServer, tok, "portal", undefined, cloudOrg.orgId)
                        .then((res) => {
                          if (!res.ok) {
                            setCloudOwnerStatus(res.error);
                            return;
                          }
                          if (hasTauri()) void openSuiteUrl(res.url);
                          else window.open(res.url, "_blank", "noopener");
                        })
                        .finally(() => setCloudOwnerBusy(false));
                    }}
                  >
                    Billing Portal…
                  </button>
                  <button
                    type="button"
                    className="pnl-btn2 pnl-btn2--sm"
                    disabled={cloudOwnerBusy}
                    onClick={() => {
                      const tok = tokenForServer(activeCloudServer);
                      if (!tok) return;
                      setCloudOwnerBusy(true);
                      void openCloudBillingSession(activeCloudServer, tok, "checkout", undefined, cloudOrg.orgId)
                        .then((res) => {
                          if (!res.ok) {
                            setCloudOwnerStatus(res.error);
                            return;
                          }
                          if (hasTauri()) void openSuiteUrl(res.url);
                          else window.open(res.url, "_blank", "noopener");
                        })
                        .finally(() => setCloudOwnerBusy(false));
                    }}
                  >
                    Upgrade…
                  </button>
                </div>
              </details>
            )}
            {cloudOwnerStatus ? <p className="hint">{cloudOwnerStatus}</p> : null}
          </div>
        );
      })()}
      {(activeCloudBadges.length > 0 || mentionItems.length > 0 || activityItems.length > 0) && (
        <div className="collab-cloud-bar" data-testid="collab-cloud-inbox-bar">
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
              onClick={() => markAllMentionsSeen(mentionItems.map((m) => m.id))}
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
                          const reqId = item.id.replace(/^sig:/, "");
                          if (!shell.isPanelOpen("signatures")) shell.togglePanel("signatures");
                          bus.emit("sigreq:open", { reqId });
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
      <div className="pnl-sig-tabs collab-tabs" role="tablist" aria-label={t("collab.sectionsAria")}>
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
          aria-selected={tab === "review"}
          className={tab === "review" ? "tool active" : "tool"}
          data-testid="collab-tab-review"
          onClick={() => setTab("review")}
        >
          Review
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
          <Suspense fallback={null}>
            <HuddlesPanel />
          </Suspense>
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
          <details
            className="pnl-collapsible"
            data-testid="collab-bid-day-board"
            open={bidDayBoard.collisions.length > 0 || bidDayBoard.divisions.length > 0}
          >
            <summary className="pnl-subhead">
              Bid-Day Division Board ({bidDayBoard.divisions.length} divs
              {bidDayBoard.collisions.length > 0 ? ` · ${bidDayBoard.collisions.length} collision` : ""})
            </summary>
            <p className="hint">
              Claim CSI divisions across estimators in a Plan Room and catch same-sheet double-count collisions before SOV export.
            </p>
            <div className="pnl-row-wrap">
              <span style={{ flex: "1 1 130px", minWidth: 110 }}>
                <Select
                  className="pnl-inp"
                  ariaLabel="CSI Division to claim"
                  value={bidClaimDiv}
                  onChange={setBidClaimDiv}
                  options={STANDARD_BID_DIVISIONS.map((d) => ({ value: d.csiDivision, label: d.csiLabel }))}
                />
              </span>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="collab-bid-claim-btn"
                onClick={handleClaimBidDivision}
              >
                Claim Division
              </button>
            </div>
            {bidDayBoard.divisions.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 3, marginTop: 6 }}>
                {bidDayBoard.divisions.map((row) => (
                  <div key={row.csiDivision} className="pnl-kv">
                    <span>
                      <strong>{row.csiLabel}</strong>
                      {row.ownerName ? ` · ${row.ownerName}` : " · Unclaimed"}
                    </span>
                    <span>
                      {row.markupCount} mk · ${row.directCost.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {bidDayBoard.collisions.length > 0 && (
              <div data-testid="collab-bid-collisions" style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
                {bidDayBoard.collisions.map((col, idx) => (
                  <button
                    key={`${col.page}:${col.csiDivision}:${idx}`}
                    type="button"
                    className="pnl-note pnl-note--warn"
                    style={{ textAlign: "left" }}
                    onClick={() => {
                      if (!activeDocId) return;
                      useDocumentsStore.getState().setCurrentPage(activeDocId, col.page);
                      useSceneStore.getState().setSelection(activeDocId, col.markupIds);
                    }}
                  >
                    <strong>Double-Count Guard:</strong> {col.reason}
                  </button>
                ))}
              </div>
            )}
          </details>
          <Suspense fallback={null}>
            <PlanroomView />
          </Suspense>
          <details className="pnl-collapsible" data-testid="collab-signoff-matrix">
            <summary className="pnl-subhead">Discipline Sign-Off Matrix (Local / Standalone)</summary>
            <p className="hint">Track discipline approvals on the active sheet set even without an active Plan Room.</p>
            <div className="pp-box-table">
              {DISCIPLINES.map((d) => {
                const rec = signoffRecords[d];
                return (
                  <div className="pp-box-row" key={d}>
                    <span>{d}</span>
                    <span className="pnl-actions">
                      {(["pending", "approved", "revise"] as const).map((st) => (
                        <button
                          key={st}
                          type="button"
                          className={`tool${rec.status === st ? " active" : ""}`}
                          aria-label={`${d} ${st}`}
                          onClick={() => updateSignoff(d, st)}
                        >
                          {st === "pending" ? "Pending" : st === "approved" ? "OK" : "Rev"}
                        </button>
                      ))}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="collab-signoff-export-pdf"
                onClick={() => void exportStandaloneSignoffPdf()}
              >
                Export Approval Cover PDF
              </button>
            </div>
            {signoffNote ? <p className="hint">{signoffNote}</p> : null}
          </details>
        </div>
      ) : null}

      {tab === "review" ? (
        <div className="pnl-section" data-testid="collab-review-stream">
          <div className="pnl-subhead">Unified Review &amp; @mentions</div>
          <div className="ai-chip-row">
            {(
              [
                ["all", "All"],
                ["mentions", "@Me"],
                ["unresolved", "Unresolved"],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`ai-chip${reviewScope === k ? " ai-chip--active" : ""}`}
                onClick={() => setReviewScope(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
          <input
            type="search"
            className="pnl-inp"
            aria-label={t("collab.filterReviewAria")}
            placeholder={t("collab.searchCommentsPlaceholder")}
            value={reviewQuery}
            onChange={(e) => setReviewQuery(e.target.value)}
          />
          {(() => {
            const selfHandle = huddleMe || planroomMe || guestName || "";
            const stream = buildReviewStream({
              markups: activeMarkups,
              mentions: mentionItems,
              selfHandle,
              docId: activeDocId,
            });
            const filtered = filterReviewStream(stream, {
              scope: reviewScope,
              query: reviewQuery,
            });
            if (filtered.length === 0) {
              return <p className="hint">No review items match the current filter.</p>;
            }
            return (
              <ul className="pnl-list">
                {filtered.map((item) => {
                  const draft = replyDrafts[item.id] ?? "";
                  return (
                    <li key={item.id} className="signoff-card">
                      <div className="dlg-row-inline">
                        <strong className="dlg-grow pnl-text-ellipsis">{item.subject}</strong>
                        <span className="dlg-foot-meta">{item.sourceLabel}</span>
                      </div>
                      <p className="hint" style={{ margin: "2px 0" }}>
                        {item.author}: {item.body}
                      </p>
                      {item.replies.map((rep) => (
                        <p key={rep.id} className="dlg-foot-meta" style={{ margin: "2px 0 2px 10px" }}>
                          ↳ {rep.author}: {rep.text}
                        </p>
                      ))}
                      <div className="pnl-btnrow pnl-btnrow--wrap">
                        {item.page !== undefined && (
                          <button
                            type="button"
                            className="tool"
                            onClick={() => {
                              if (!item.docId) return;
                              const target = activeMarkups.find((m) => m.id === item.markupId);
                              if (target) {
                                useSceneStore.getState().setSelection(item.docId, [target.id]);
                                revealOnPage({ docId: item.docId, page: target.page, rect: markupBounds(target), mode: "inherit" });
                              } else {
                                useDocumentsStore.getState().setCurrentPage(item.docId, item.page!);
                              }
                            }}
                          >
                            Jump
                          </button>
                        )}
                        {item.kind === "markup" && item.markupId && activeDocId && (
                          <>
                            <button
                              type="button"
                              className="tool"
                              onClick={() => {
                                const target = activeMarkups.find((m) => m.id === item.markupId);
                                if (!target) return;
                                const nextStatus = item.status.toLowerCase() === "completed" ? "Open" : "Completed";
                                history.execute(
                                  new ModifyMarkupsCommand(
                                    activeDocId,
                                    [target],
                                    [{ ...target, status: nextStatus }],
                                  ),
                                );
                              }}
                            >
                              {item.status.toLowerCase() === "completed" ? "Reopen" : "Complete"}
                            </button>
                            <input
                              type="text"
                              className="pnl-inp dlg-grow"
                              placeholder={t("collab.quickReplyPlaceholder")}
                              aria-label={`Reply to ${item.subject}`}
                              value={draft}
                              onChange={(e) => setReplyDrafts((p) => ({ ...p, [item.id]: e.target.value }))}
                              onKeyDown={(e) => {
                                if (e.key !== "Enter" || !draft.trim()) return;
                                const target = activeMarkups.find((m) => m.id === item.markupId);
                                if (!target) return;
                                const nextReplies = addReply(target, {
                                  id: newId(),
                                  author: selfHandle || "Reviewer",
                                  text: draft.trim(),
                                  at: Date.now(),
                                });
                                history.execute(
                                  new ModifyMarkupsCommand(
                                    activeDocId,
                                    [target],
                                    [{ ...target, replies: nextReplies }],
                                  ),
                                );
                                setReplyDrafts((p) => ({ ...p, [item.id]: "" }));
                              }}
                            />
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            );
          })()}
        </div>
      ) : null}

      {tab === "server" ? (
        <div className="pnl-section" data-testid="collab-server-tab">
          {isHttpsWeb ? (
            <p className="hint">
              Web browsers connect to HTTPS (https:// / wss://) Amalgative Servers. To reach an http:// LAN server, use the desktop app.
            </p>
          ) : null}
          <Suspense fallback={<p className="hint">Loading server settings…</p>}>
            <ServerAccountSection />
          </Suspense>
          <details className="pnl-collapsible" data-testid="collab-my-spaces">
            <summary className="pnl-subhead">My Spaces</summary>
            {Object.keys(authSessions).length > 1 && (
              <div className="pnl-field">
                <Select
                  ariaLabel="Server for My Spaces"
                  value={mySpacesServer && authSessions[mySpacesServer] ? mySpacesServer : (Object.keys(authSessions)[0] ?? "")}
                  onChange={(v) => setMySpacesServer(v)}
                  options={Object.keys(authSessions).map((srv) => ({ value: srv, label: srv }))}
                />
              </div>
            )}
            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="collab-my-spaces-load"
                disabled={mySpacesBusy}
                onClick={() => {
                  const sessions = Object.entries(authSessions);
                  const chosenUrl = mySpacesServer && authSessions[mySpacesServer] ? mySpacesServer : sessions[0]?.[0];
                  const chosen = chosenUrl ? authSessions[chosenUrl] : undefined;
                  if (!chosenUrl || !chosen) {
                    setMySpacesStatus("Sign in to an Amalgative Server above first.");
                    return;
                  }
                  setMySpacesServer(chosenUrl);
                  setMySpacesBusy(true);
                  setMySpacesStatus("Loading accessible spaces…");
                  void (async () => {
                    try {
                      const res = await fetchMySpaces(chosenUrl, chosen.token);
                      if (res.ok) {
                        const list = normalizeMySpaces(res.value);
                        setMySpaces(res.value);
                        setMySpacesStatus(
                          `${list.length} accessible space${list.length === 1 ? "" : "s"}`,
                        );
                      } else {
                        setMySpacesStatus(res.message);
                      }
                    } finally {
                      setMySpacesBusy(false);
                    }
                  })();
                }}
              >
                {mySpacesBusy ? "Loading…" : "Load My Spaces"}
              </button>
            </div>
            {mySpacesStatus ? <p className="hint" role="status" aria-live="polite">{mySpacesStatus}</p> : null}
            {mySpaces && (() => {
              const items = normalizeMySpaces(mySpaces);
              if (items.length === 0) return null;
              const targetServer = mySpacesServer && authSessions[mySpacesServer] ? mySpacesServer : (Object.keys(authSessions)[0] ?? "");
              const kindLabel = (k: string) =>
                k === "planroom"
                  ? "Plan Room"
                  : k === "draft_space"
                    ? "Draft Space"
                    : k === "huddle"
                      ? "Huddle"
                      : k === "sequence_room" || k === "sequence"
                        ? "Sequence"
                        : k;
              return (
                <div className="cloud-browser">
                  {items.map((sp) => {
                    const meta = `${kindLabel(sp.kind)}${sp.role ? ` · ${sp.role}` : ""}`;
                    if (sp.kind === "planroom" || sp.kind === "huddle") {
                      return (
                        <button
                          key={`my-sp:${sp.kind}:${sp.id}`}
                          type="button"
                          className="collab-mention-row"
                          onClick={() => {
                            bus.emit("collab:handoff", {
                              kind: sp.kind as "planroom" | "huddle",
                              server: targetServer,
                              code: sp.id,
                              resourceId: sp.id,
                            });
                          }}
                        >
                          <span><strong>{sp.label}</strong></span>
                          <span className="hint">{meta}</span>
                        </button>
                      );
                    }
                    return (
                      <div key={`my-sp:${sp.kind}:${sp.id}`} className="pnl-note">
                        <strong>{sp.label}</strong> <span className="hint">{meta}</span>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </details>
          <details className="pnl-collapsible" data-testid="collab-pull-sequence">
            <summary className="pnl-subhead">Pull Live Sequence Schedule (MCP)</summary>
            <p className="hint">
              Render a live Amalgative Sequence schedule or Gantt sheet into Redline via Server MCP.
            </p>
            <div className="frow">
              <span>Sequence URL</span>
              <input
                type="url"
                className="pnl-inp"
                value={seqServer}
                onChange={(e) => setSeqServer(e.target.value)}
                placeholder={t("collab.seqServerPlaceholder")}
              />
            </div>
            <div className="frow">
              <span>Room ID</span>
              <input
                type="text"
                className="pnl-inp"
                value={seqRoomId}
                onChange={(e) => setSeqRoomId(e.target.value)}
                placeholder={t("collab.seqRoomPlaceholder")}
              />
            </div>
            <div className="frow">
              <span>Sheet ID</span>
              <input
                type="text"
                className="pnl-inp"
                value={seqSheetId}
                onChange={(e) => setSeqSheetId(e.target.value)}
                placeholder={t("collab.seqSheetPlaceholder")}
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
          </details>
        </div>
      ) : null}

      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
