import { useState } from "react";
import { Select } from "./common/Select";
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
  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <header className="modal-head"><strong>Markups Summary</strong></header>
        <div className="modal-body">
          <p className="hint">
            Publishes a PDF report of this document's markups — grouped, numbered and ready to
            send. For data to open in a spreadsheet, use Markup List ▸ Export instead.
          </p>
          <label className="frow">
            <span>Title</span>
            <input
              type="text"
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
          <p className="hint">
            {markupCount} markup{markupCount === 1 ? "" : "s"} in this document.
            {" "}⚠ Thumbnail clippings are not included yet — each needs its page region
            rasterized, which the report generator deliberately can't reach.
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button className="btn" onClick={() => { onGenerate(opts); onClose(); }} disabled={markupCount === 0}>
            Generate
          </button>
        </footer>
      </div>
    </div>
  );
}
