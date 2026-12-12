import { bus, type AppEvents } from "../../ipc/bus";
import { useDocumentsStore } from "../../state/documentsStore";

/**
 * Go to a place in a document: switch to its page, then ask the viewport to reveal it.
 *
 * ## ⛔⛔ Why this exists — the ONLY door to `view:revealRect`
 *
 * The viewport does not change page for a reveal. It applies one aimed at the page on screen
 * and QUEUES one aimed at another page until that page is loaded — so a caller must switch the
 * page itself, "in the same tick" (`bus.ts`). Sixteen call sites knew the event; four did not
 * switch the page, and each of those silently did NOTHING when the target was on another
 * page, with the request left queued for a page nobody was going to:
 *
 *   - Markups List ▸ **Go to markup** (the owner's report, 2026-10-03: it did nothing when the markup was on another page);
 *   - the Forms panel's jump to a field;
 *   - Search & Redact's jump to a hit;
 *   - a File Attachment pinned to a page.
 *
 * Fixing the one that was reported is how the other three would have stayed broken — so the
 * rule moved here, and `revealOnPage.test.ts` refuses a bare `bus.emit("view:revealRect"`
 * anywhere else. A caller can no longer forget, because a caller no longer does it.
 *
 * ⚠ The page is set BEFORE the event, and that order is the contract: the viewport reads its
 * page when the event arrives, to decide between applying and queueing.
 */
export function revealOnPage(req: AppEvents["view:revealRect"]): void {
  useDocumentsStore.getState().setCurrentPage(req.docId, req.page);
  bus.emit("view:revealRect", req);
}
