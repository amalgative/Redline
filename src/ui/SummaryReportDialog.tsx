import { useState } from "react";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";
import {
  DEFAULT_SUMMARY_OPTIONS, type SummaryGroupBy, type SummaryOptions,
} from "../engine/export/summaryReport";

/**
 * Markups Summary (§402, §1911).
 *
 * ⚠ Distinct from the Markup List exports beside it in the menu. Those emit
 * CSV/Markdown/XML for a spreadsheet; this publishes a DOCUMENT you send someone.
 * The dialog says so, because the two sit two lines apart and would otherwise
 * look like six ways to do one thing.
 */
interface Props {
  open: boolean;
  documentName: string;
  markupCount: number;
  onClose: () => void;
  onGenerate: (opts: SummaryOptions) => void;
}

export function SummaryReportDialog({ open, documentName, markupCount, onClose, onGenerate }: Props) {
  const [opts, setOpts] = useState<SummaryOptions>({ ...DEFAULT_SUMMARY_OPTIONS });
  useModalEscape(open, onClose);
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Markups Summary" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Markups Summary</strong></header>
        <div className="modal-body">
          <p className="hint">
            Publishes a formatted PDF report of markups (use Markup List ▸ Export for CSV/spreadsheet data).
          </p>
          <label className="frow">
            <span>Title</span>
            <input
              type="text"
              autoFocus
              placeholder={documentName}
              value={opts.title}
              onChange={(e) => setOpts({ ...opts, title: e.target.value })}
            />
          </label>
          <label className="frow">
            <span>Group by</span>
            <Select<SummaryGroupBy>
              value={opts.groupBy}
              ariaLabel="Group by"
              onChange={(groupBy) => setOpts({ ...opts, groupBy })}
              options={[
                { value: "page", label: "Page" },
                { value: "subject", label: "Subject" },
                { value: "author", label: "Author" },
                { value: "none", label: "Nothing — one list" },
              ]}
            />
          </label>
          <label className="frow check">
            <input
              type="checkbox"
              checked={opts.onlyWithComments}
              onChange={(e) => setOpts({ ...opts, onlyWithComments: e.target.checked })}
            />
            <span>Only markups with a comment</span>
          </label>
          <label className="frow check">
            <input
              type="checkbox"
              checked={opts.includePhotos !== false}
              onChange={(e) => setOpts({ ...opts, includePhotos: e.target.checked })}
            />
            <span>Include attached site photos</span>
          </label>
          <p className="hint">
            {markupCount} markup{markupCount === 1 ? "" : "s"} in this document.
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button
            className="btn"
            onClick={() => { onGenerate(opts); onClose(); }}
            disabled={markupCount === 0}
            title={markupCount === 0 ? "Add at least one markup first" : undefined}
          >
            Generate
          </button>
        </footer>
      </div>
    </div>
  );
}
