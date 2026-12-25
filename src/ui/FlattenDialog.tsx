import { useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { describeFlatten, type FlattenScope } from "../engine/flatten/flatten";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Flatten Markups (§295, §400).
 *
 * Two things this dialog exists to get right:
 *
 * ⚠ **The irreversible case is the DEFAULT.** §297 makes recovery opt-in, so a
 * user who just clicks through loses editability permanently. The warning says
 * "CANNOT be undone" in those words rather than hedging, and the confirm button
 * changes label to match what is actually about to happen.
 *
 * ⚠ **Scope is explicit.** §295 is document-wide, but flattening everything when
 * the user meant the three markups they had selected is not recoverable without
 * the recovery option. So the scope is a choice, shown with its count.
 */

interface Props {
  open: boolean;
  /** How many markups each scope would consume, for the labels and the warning. */
  counts: { all: number; page: number; selection: number };
  currentPage: string;
  onClose: () => void;
  onFlatten: (scope: FlattenScope, allowRecovery: boolean) => void;
  /** The 0-based page a "this page" flatten would apply to. */
  pageIndex: number;
  selectionIds: readonly string[];
}

type ScopeKind = "all" | "page" | "selection";

export function FlattenDialog({
  open, counts, currentPage, onClose, onFlatten, pageIndex, selectionIds,
}: Props) {
  const tr = useT();
  const [kind, setKind] = useState<ScopeKind>("all");
  const [allowRecovery, setAllowRecovery] = useState(true);

  useModalEscape(open, onClose);

  if (!open) return null;

  const count = counts[kind];
  const scope: FlattenScope =
    kind === "all"
      ? { kind: "all" }
      : kind === "page"
        ? { kind: "page", page: pageIndex }
        : { kind: "selection", ids: selectionIds };

  const submit = () => {
    if (count === 0) return;
    onFlatten(scope, allowRecovery);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.flatten.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.flatten.title")}</strong>
        </header>
        <div className="modal-body">
          <label className="frow">
            <span>Flatten</span>
            <Select<ScopeKind>
              value={kind}
              ariaLabel="Flatten scope"
              onChange={setKind}
              options={[
                { value: "all", label: `Whole document (${counts.all})` },
                { value: "page", label: `Page ${currentPage} (${counts.page})` },
                { value: "selection", label: `Selection (${counts.selection})` },
              ]}
            />
          </label>

          <label className="frow">
            <span>Allow markup recovery</span>
            <input
              type="checkbox"
              checked={allowRecovery}
              onChange={(e) => setAllowRecovery(e.target.checked)}
            />
          </label>

          <p className="hint">
            {count === 0
              ? "Nothing to flatten in this scope."
              : describeFlatten(count, allowRecovery)}
          </p>
          {allowRecovery && count > 0 && (
            <p className="hint">
              Recovery metadata is saved in the PDF so Unflatten can restore these markups even after saving and reopening.
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button
            className="btn"
            onClick={submit}
            disabled={count === 0}
            title={count === 0 ? "Nothing to flatten in the selected scope" : undefined}
          >
            {allowRecovery ? tr("dlg.flatten.run") : tr("dlg.flatten.runPerm")}
          </button>
        </footer>
      </div>
    </div>
  );
}
