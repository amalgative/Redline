import { useEffect, useReducer, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { history } from "../../engine/commands/history";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";

/** Short local time (HH:MM:SS) for a history row. */
const fmtTime = (t: number): string =>
  new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/**
 * Undo History panel — the undo stack, newest at the top (Bluebeam "Undo
 * History"). Clicking an entry undoes THAT operation and every operation after
 * it. Read-only view over the global command history; subscribes for live
 * updates. (History is a single global stack across docs — plan.md known limit.)
 */
export function HistoryPanel({ api }: { api: DockviewPanelApi }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => history.subscribe(bump), []);

  const entries = history.entries(); // oldest → newest
  const [menu, setMenu] = useState<{ x: number; y: number; index: number; label: string } | null>(null);

  /**
   * The row menu.
   *
   * ⚠ "Restore to just after this" is the row's own click, spelled out. The
   * click is a Photoshop-style history jump and nothing on screen says so — the
   * title attribute does, but only on hover — so naming it in the menu is the
   * one place the model is stated in words the user can read at leisure.
   * ⚠ There is no "delete this step": the stack is a record of what happened,
   * and a hole in it would make every index after it mean something else.
   */
  const rowMenuItems = (i: number, label: string): ContextMenuItem[] => [
    { label: `Restore to just after “${label}”`, onClick: () => history.undoTo(i + 1) },
    { label: "Undo one step", separatorBefore: true, onClick: () => history.undo(), disabled: !history.canUndo() },
    { label: "Redo one step", onClick: () => history.redo(), disabled: !history.canRedo() },
    { label: "Undo all — back to before these edits", separatorBefore: true, onClick: () => history.undoTo(0) },
  ];

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title">History</span>
        <span className="pnl-count">{entries.length}</span>
      </div>
      <div className="pnl-body pnl-scroll">
        {entries.length === 0 ? (
          <p className="pnl-note">No actions yet. Edits you make appear here — click one to jump back to that state.</p>
        ) : (
          <ul className="pnl-hist" role="list">
            {entries
              .map((e, i) => ({ e, i }))
              .reverse()
              .map(({ e, i }, displayPos) => (
                <li key={i}>
                  <button
                    // Restore the document to the state right AFTER this operation:
                    // keep everything up to and including it, undo only what came
                    // after (Photoshop "history state" model, not "undo this too").
                    // The current state is the top row → clicking it is a no-op.
                    className={`pnl-hist-row${displayPos === 0 ? " current" : ""}`}
                    onClick={() => history.undoTo(i + 1)}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      setMenu({ x: ev.clientX, y: ev.clientY, index: i, label: e.label });
                    }}
                    title={`Restore to just after “${e.label}”`}
                  >
                    <span className="pnl-hist-main">
                      <span className="pnl-hist-label">{e.label}</span>
                      {e.detail && <span className="pnl-hist-detail">{e.detail}</span>}
                    </span>
                    <span className="pnl-hist-time">{fmtTime(e.time)}</span>
                  </button>
                </li>
              ))}
            <li>
              <button
                className="pnl-hist-row pnl-hist-base"
                onClick={() => history.undoTo(0)}
                title="Undo all — back to the document before these edits"
              >
                <span className="pnl-hist-main">
                  <span className="pnl-hist-label">Before edits</span>
                </span>
              </button>
            </li>
          </ul>
        )}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={rowMenuItems(menu.index, menu.label)}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
