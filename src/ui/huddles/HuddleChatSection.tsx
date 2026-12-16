import { useDocumentsStore } from "../../state/documentsStore";
import {
  jumpToHuddleChatRef,
  loadOlderHuddleChat,
  sendHuddleChat,
  setHuddleChatVisible,
  useHuddleStore,
} from "../huddleSession";
import { RoomChatSection } from "../common/RoomChatSection";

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
  const activeDocId = useDocumentsStore((s) => s.activeDocId);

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
      onVisibleChange={setHuddleChatVisible}
      testIdPrefix="huddle-chat"
    />
  );
}
