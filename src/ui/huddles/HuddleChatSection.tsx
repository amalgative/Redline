import { useEffect, useMemo, useState } from "react";
import { bus } from "../../ipc/bus";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { markupBounds } from "../../engine/scene/markup";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSceneStore } from "../../state/sceneStore";
import {
  jumpToHuddleChatRef,
  loadOlderHuddleChat,
  sendHuddleChat,
  setHuddleChatVisible,
  useHuddleStore,
} from "../huddleSession";
import { RoomChatSection } from "../common/RoomChatSection";
import { type ChatParticipant } from "../common/chatMentions";

/**
 * Live Huddle chat section rendered inside OpenHuddle.
 */
export function HuddleChatSection() {
  const huddle = useHuddleStore((s) => s.huddle);
  const rooms = useHuddleStore((s) => s.rooms);
  const chat = useHuddleStore((s) => s.chat);
  const chatSupported = useHuddleStore((s) => s.chatSupported);
  const chatLoading = useHuddleStore((s) => s.chatLoading);
  const chatHasMore = useHuddleStore((s) => s.chatHasMore);
  const chatLoadingMore = useHuddleStore((s) => s.chatLoadingMore);
  const chatError = useHuddleStore((s) => s.chatError);
  const selfIdentity = useHuddleStore((s) => s.selfIdentity);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const selectedMarkupId = useSceneStore((s) =>
    activeDocId && s.scenes[activeDocId]?.selection.length === 1
      ? s.scenes[activeDocId].selection[0]
      : null,
  );
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  useEffect(
    () =>
      bus.on("collab:highlightMessage", ({ roomKind, messageId }) => {
        if (roomKind === "huddle") setHighlightedMessageId(messageId);
      }),
    [],
  );

  const currentUser = selfIdentity || null;

  const participants = useMemo<ChatParticipant[]>(() => {
    if (!huddle) return [];
    const out: ChatParticipant[] = [];
    for (const a of huddle.attendees) out.push({ id: a.name, name: a.name, role: a.role });
    if (huddle.host) out.push({ id: huddle.host, name: huddle.host, role: "Host" });
    for (const r of Object.values(rooms)) {
      for (const p of r.peers) out.push({ id: p.name, name: p.name });
    }
    for (const m of chat) {
      out.push({ id: m.sender || m.senderName, name: m.senderName });
    }
    return out;
  }, [huddle, rooms, chat]);

  if (!huddle) return null;

  let activeHuddleDocId: string | null = null;
  if (activeDocId) {
    for (const [docId, r] of Object.entries(rooms)) {
      if (r.localDocId === activeDocId) {
        activeHuddleDocId = docId;
        break;
      }
    }
  }
  const activeDocName = activeHuddleDocId
    ? huddle.documents.find((d) => d.docId === activeHuddleDocId)?.name
    : undefined;
  const activePage = activeDocId
    ? useDocumentsStore.getState().documents.find((d) => d.id === activeDocId)?.currentPage
    : undefined;

  const docNames = new Map(huddle.documents.map((d) => [d.docId, d.name]));

  return (
    <RoomChatSection
      messages={chat}
      supported={chatSupported}
      loading={chatLoading}
      hasMore={chatHasMore}
      loadingMore={chatLoadingMore}
      error={chatError}
      canSend={huddle.state === "open" && chatSupported}
      readOnlyNote="Chat is read-only — this Huddle is finished."
      docNames={docNames}
      activeRef={
        activeDocName
          ? { label: `${activeDocName}${activePage !== undefined ? ` p.${activePage + 1}` : ""}` }
          : null
      }
      placeholder="Message the Huddle…"
      onSend={sendHuddleChat}
      onLoadMore={loadOlderHuddleChat}
      onJumpRef={jumpToHuddleChatRef}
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
      onVisibleChange={setHuddleChatVisible}
      testIdPrefix="huddle-chat"
      participants={participants}
      currentUser={currentUser}
    />
  );
}
