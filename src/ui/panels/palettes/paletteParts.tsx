import { useEffect, useState } from "react";
import { hatchGeometry, type HatchId } from "../../../engine/scene/hatch";

/**
 * One hatch cell, drawn from {@link hatchGeometry} — the table `hatch.ts` calls
 * *"one geometry, two renderers"*.
 *
 * ⚠⚠ This is a THIRD reader of that table and deliberately not a third COPY of
 * it. The unit cell is 0..1 on both axes with y up (PDF convention), so the
 * `1 - y` here is the same flip `paintHatchCell` applies for the canvas; the
 * numbers are not restated anywhere.
 * ⚠ The preview draws one cell only, so the corner-to-corner duplicates that
 * exist to close a tiling seam are clipped by the viewBox. That is correct for a
 * thumbnail and is why this is not evidence about tiling.
 */
export function HatchPreview({ id }: { id: HatchId }) {
  const g = hatchGeometry(id);
  const S = 16;
  return (
    <svg className="pal-preview" viewBox={`0 0 ${S} ${S}`} aria-hidden="true">
      {g.lines.map(([x1, y1, x2, y2], i) => (
        <line
          key={i}
          x1={x1 * S}
          y1={(1 - y1) * S}
          x2={x2 * S}
          y2={(1 - y2) * S}
          stroke="currentColor"
          strokeWidth="1"
        />
      ))}
      {(g.dots ?? []).map(([cx, cy], i) => (
        <circle key={i} cx={cx * S} cy={(1 - cy) * S} r={1.4} fill="currentColor" />
      ))}
    </svg>
  );
}

/**
 * How a section writes its collection back. ⚠ Named rather than inlined three
 * times: `label` reaches the undo stack and `detail` reaches the History panel,
 * and a section that forgot one would produce an undo entry saying nothing.
 */
export type SetEditor<T> = (label: string, fn: (list: T) => T, detail?: string) => void;

/**
 * A small text field that REVERTS when what was typed cannot be stored.
 *
 * ## ⚠⚠⚠ THE REVERT IS THE FEATURE, NOT THE TIDYING
 *
 * Every engine mutator behind these fields refuses a patch that would not
 * validate and returns the list unchanged (`editElement`, `editFamily`). Without
 * the revert the store keeps the old value while the input keeps showing the new
 * one — **the panel would be telling the user their dash is `6 x 4` while the
 * preview beside it draws `6 4`**, with nothing anywhere saying which is real.
 * That is `precisionInput.ts`'s rule reached through a UI: a mis-parse is
 * silent, and here it is silent while looking accepted.
 *
 * ⚠ `onCommit` returns whether the value was TAKEN. It is the caller's job to
 * ask the same validator the store will ask, so the two cannot disagree.
 */
export function Field({
  value,
  label,
  caption,
  testid,
  onCommit,
  width = 68,
}: {
  value: string;
  label: string;
  caption?: string;
  testid?: string;
  onCommit: (text: string) => boolean;
  width?: number;
}) {
  const [draft, setDraft] = useState(value);
  // ⚠ Re-seeded when the stored value changes under us — an undo is exactly
  // that, and a field that ignored it would show the undone value forever.
  useEffect(() => setDraft(value), [value]);
  const input = (
    <input
      className="pal-num"
      style={{ width }}
      value={draft}
      aria-label={label}
      title={label}
      data-testid={testid}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (!onCommit(draft)) setDraft(value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(value);
      }}
    />
  );
  if (!caption) return input;
  return (
    <label style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
      <span className="pnl-sub">{caption}</span>
      {input}
    </label>
  );
}

/** The head of a set block: an inline rename, a count, and the set's own verbs. */
export function SetHead({
  name,
  count,
  onRename,
  onDelete,
  children,
}: {
  name: string;
  count: number;
  onRename: (next: string) => void;
  onDelete: () => void;
  children?: React.ReactNode;
}) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="pal-sethead">
      {renaming ? (
        <form
          className="pnl-inline"
          onSubmit={(e) => {
            e.preventDefault();
            onRename(String(new FormData(e.currentTarget).get("name") ?? ""));
            setRenaming(false);
          }}
        >
          <input className="pnl-inline-input" name="name" defaultValue={name} aria-label="Set name" autoFocus />
          <button type="submit" className="pnl-btn pnl-btn--sm">
            Rename
          </button>
        </form>
      ) : (
        <span className="pal-name">{name}</span>
      )}
      <span className="pnl-count">{count}</span>
      {children}
      <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => setRenaming(true)}>
        Rename
      </button>
      <button type="button" className="pnl-btn2 pnl-btn2--sm danger" onClick={onDelete}>
        Delete
      </button>
    </div>
  );
}

/** An inline "name it" form, shared by every *New …* verb in the two sections. */
export function NewNameForm({ placeholder, testid, onDone }: { placeholder: string; testid: string; onDone: (name: string) => void }) {
  return (
    <form
      className="pnl-inline"
      onSubmit={(e) => {
        e.preventDefault();
        onDone(String(new FormData(e.currentTarget).get("name") ?? ""));
      }}
    >
      <input
        className="pnl-inline-input"
        name="name"
        defaultValue={placeholder}
        aria-label={placeholder}
        data-testid={`${testid}-name`}
        autoFocus
      />
      <button type="submit" className="pnl-btn pnl-btn--sm" data-testid={`${testid}-ok`}>
        Add
      </button>
    </form>
  );
}
