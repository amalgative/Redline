import { useEffect, useRef } from "react";
import { useT } from "./useT";
import { DigitalIds } from "./panels/DigitalIds";
import { useModalEscape } from "./useModalEscape";

export function ManageDigitalIdsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useModalEscape(open, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal modal-wide"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.ids.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.ids.title")}</strong>
        </header>
        <DigitalIds />
        <div className="modal-foot">
          <span className="hint">Certificates stay in your local Redline digital-ids store.</span>
          <div className="btn-row">
            <button type="button" className="tool active" onClick={onClose}>
              {tr("settings.done")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
