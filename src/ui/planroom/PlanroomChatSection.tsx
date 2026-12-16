import { useDocumentsStore } from "../../state/documentsStore";
import {
  jumpToPlanroomChatRef,
  loadOlderPlanroomChat,
  sendPlanroomChat,
  setPlanroomChatVisible,
  usePlanroomStore,
} from "../planroomSession";
import { RoomChatSection } from "../common/RoomChatSection";

/**
 * Live Plan Room chat section rendered inside OpenPlanroom.
 */
export function PlanroomChatSection() {
  const summary = usePlanroomStore((s) => s.summary);
  const rooms = usePlanroomStore((s) => s.rooms);
  const chat = usePlanroomStore((s) => s.chat);
  const chatSupported = usePlanroomStore((s) => s.chatSupported);
  const chatLoading = usePlanroomStore((s) => s.chatLoading);
  const chatHasMore = usePlanroomStore((s) => s.chatHasMore);
  const chatLoadingMore = usePlanroomStore((s) => s.chatLoadingMore);
  const chatError = usePlanroomStore((s) => s.chatError);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);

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
      onVisibleChange={setPlanroomChatVisible}
      testIdPrefix="planroom-chat"
    />
  );
}
