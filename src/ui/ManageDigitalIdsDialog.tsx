import { useEffect } from "react";
import { DigitalIds } from "./panels/DigitalIds";

export function ManageDigitalIdsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>Manage Digital IDs &amp; Trust</strong>
        </header>
        <DigitalIds />
        <div className="modal-foot">
          <span className="hint">Certificates stay in your local Redline digital-ids store.</span>
          <div className="btn-row">
            <button type="button" className="tool active" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
