import { useDocumentsStore } from "../../state/documentsStore";
import { FileAttachments } from "./FileAttachments";
import { PanelTitle } from "./PanelTitle";

/** Dockable Attachments panel exposing embedded files, drop-to-attach, filter, preview, save, and delete. */
export function AttachmentsPanel(_props?: { api?: unknown }) {
  const activeDocId = useDocumentsStore((s) => s.activeDocId);

  return (
    <div className="panel" data-testid="attachments-panel">
      <div className="pnl-head">
        <span><PanelTitle id="panel.attachments" /></span>
      </div>
      <div className="pnl-body">
        {!activeDocId ? (
          <p className="pnl-note">Open a document to view, attach, or extract embedded files.</p>
        ) : (
          <FileAttachments docId={activeDocId} standalone />
        )}
      </div>
    </div>
  );
}
