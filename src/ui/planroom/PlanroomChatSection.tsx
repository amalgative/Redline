import { useEffect, useMemo, useState } from "react";
import { bus } from "../../ipc/bus";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { markupBounds } from "../../engine/scene/markup";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSceneStore } from "../../state/sceneStore";
import {
  currentPlanroomSession,
  jumpToPlanroomChatRef,
  loadOlderPlanroomChat,
  sendPlanroomChat,
  setPlanroomChatVisible,
  usePlanroomStore,
} from "../planroomSession";
import { RoomChatSection } from "../common/RoomChatSection";
import { type ChatParticipant } from "../common/chatMentions";

/**
 * Live Plan Room chat section rendered inside OpenPlanroom.
 */
export function PlanroomChatSection() {
  const summary = usePlanroomStore((s) => s.summary);
  const rooms = usePlanroomStore((s) => s.rooms);
  const controlPeers = usePlanroomStore((s) => s.controlPeers);
  const histories = usePlanroomStore((s) => s.histories);
  const chat = usePlanroomStore((s) => s.chat);
  const chatSupported = usePlanroomStore((s) => s.chatSupported);
  const chatLoading = usePlanroomStore((s) => s.chatLoading);
  const chatHasMore = usePlanroomStore((s) => s.chatHasMore);
  const chatLoadingMore = usePlanroomStore((s) => s.chatLoadingMore);
  const chatError = usePlanroomStore((s) => s.chatError);
  const selfIdentity = usePlanroomStore((s) => s.selfIdentity);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const selectedMarkupId = useSceneStore((s) =>
    activeDocId && s.scenes[activeDocId]?.selection.length === 1
      ? s.scenes[activeDocId].selection[0]
      : null,
  );
  const [invitees, setInvitees] = useState<{ email: string; role: string }[]>([]);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  useEffect(
    () =>
      bus.on("collab:highlightMessage", ({ roomKind, messageId }) => {
        if (roomKind === "planroom") setHighlightedMessageId(messageId);
      }),
    [],
  );

  useEffect(() => {
    if (!summary?.planroomId) {
      setInvitees([]);
      return;
    }
    const sess = currentPlanroomSession();
    if (!sess) return;
    let cancelled = false;
    void sess.listInvites().then((res) => {
      if (!cancelled && res.ok) {
        setInvitees(res.value.invites.map((inv) => ({ email: inv.email, role: inv.role })));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [summary?.planroomId]);

  const currentUser = selfIdentity || null;

  const participants = useMemo<ChatParticipant[]>(() => {
    if (!summary) return [];
    const out: ChatParticipant[] = [];
    for (const p of controlPeers) out.push({ id: p.name, name: p.name });
    for (const r of Object.values(rooms)) {
      for (const p of r.peers) out.push({ id: p.name, name: p.name });
    }
    for (const f of summary.files) {
      if (f.checkout?.holder) out.push({ id: f.checkout.holder, name: f.checkout.holder });
    }
    for (const h of Object.values(histories)) {
      for (const v of h.versions) {
        if (v.author) out.push({ id: v.author, name: v.author });
      }
    }
    for (const inv of invitees) {
      if (inv.email) out.push({ id: inv.email, name: inv.email, role: inv.role });
    }
    for (const m of chat) {
      out.push({ id: m.sender || m.senderName, name: m.senderName });
    }
    return out;
  }, [summary, controlPeers, rooms, histories, invitees, chat]);

  if (!summary) return null;

  let activeFileId: string | null = null;
  if (activeDocId) {
    for (const [fileId, r] of Object.entries(rooms)) {
      if (r.localDocId === activeDocId) {
        activeFileId = fileId;
        break;
      }
    }
  }
  const activeFileName = activeFileId
    ? summary.files.find((f) => f.fileId === activeFileId)?.name
    : undefined;
  const activePage = activeDocId
    ? useDocumentsStore.getState().documents.find((d) => d.id === activeDocId)?.currentPage
    : undefined;

  const docNames = new Map(summary.files.map((f) => [f.fileId, f.name]));

  return (
    <RoomChatSection
      messages={chat}
      supported={chatSupported}
      loading={chatLoading}
      hasMore={chatHasMore}
      loadingMore={chatLoadingMore}
      error={chatError}
      canSend={summary.state === "open" && chatSupported}
      readOnlyNote="Chat is read-only."
      docNames={docNames}
      activeRef={
        activeFileName
          ? { label: `${activeFileName}${activePage !== undefined ? ` p.${activePage + 1}` : ""}` }
          : null
      }
      placeholder="Message the Plan Room…"
      onSend={sendPlanroomChat}
      onLoadMore={loadOlderPlanroomChat}
      onJumpRef={jumpToPlanroomChatRef}
      highlightedMessageId={highlightedMessageId}
      selectedMarkupId={selectedMarkupId}
      onJumpMarkup={(mkId) => {
        const docId = useDocumentsStore.getState().activeDocId;
        if (!docId) return;
        const target = useSceneStore.getState().scenes[docId]?.markups.find((m) => m.id === mkId);
        if (!target) return;
        useSceneStore.getState().setSelection(docId, [mkId]);
        useDocumentsStore.getState().setCurrentPage(docId, target.page);
        revealOnPage({ docId, page: target.page, rect: markupBounds(target), mode: "center" });
      }}
      onVisibleChange={setPlanroomChatVisible}
      testIdPrefix="planroom-chat"
      participants={participants}
      currentUser={currentUser}
    />
  );
}
