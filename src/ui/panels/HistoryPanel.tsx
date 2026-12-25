import { useEffect, useReducer, useRef, useState } from "react";
import { useT } from "../useT";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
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
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => history.subscribe(bump), []);

  const entries = history.entries(); // oldest → newest
  const redoEntries = history.redoEntries(); // nearest redo → furthest future
  const [menu, setMenu] = useState<{ x: number; y: number; index: number; label: string } | null>(null);
  const [hoverPos, setHoverPos] = useState<number | null>(null);

  /**
   * The row menu.
   *
   * ⚠ "Restore to “label”" is the row's own click, spelled out.
   */
  const rowMenuItems = (i: number, label: string): ContextMenuItem[] => [
    { label: `Restore to “${label}”`, onClick: () => history.undoTo(i + 1) },
    { label: "Undo", separatorBefore: true, onClick: () => history.undo(), disabled: !history.canUndo() },
    { label: "Redo", onClick: () => history.redo(), disabled: !history.canRedo() },
    { label: "Undo all", separatorBefore: true, onClick: () => history.undoTo(0) },
  ];

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.audit-log" /></span>
        <span
          className="pnl-count"
          title={redoEntries.length ? `${entries.length} undoable, ${redoEntries.length} redoable` : undefined}
        >
          {entries.length}
        </span>
        <button
          className="pnl-head-btn"
          disabled={!history.canUndo()}
          onClick={() => history.undo()}
          title="Undo"
        >
          Undo
        </button>
        <button
          className="pnl-head-btn"
          disabled={!history.canRedo()}
          onClick={() => history.redo()}
          title="Redo"
        >
          Redo
        </button>
      </div>
      <div className="pnl-body pnl-scroll">
        {entries.length === 0 && redoEntries.length === 0 ? (
          <p className="pnl-note">{tr("history.empty")}</p>
        ) : (
          <ul className="pnl-hist" role="list" onMouseLeave={() => setHoverPos(null)}>
            {[...redoEntries]
              .reverse()
              .map((r, revIdx) => {
                const steps = redoEntries.length - revIdx;
                return (
                  <li key={`redo-${revIdx}`}>
                    <button
                      className="pnl-hist-row"
                      style={{ opacity: 0.48, fontStyle: "italic" }}
                      onClick={() => history.redoTo(steps)}
                      title={`Redo to “${r.label}”`}
                    >
                      <span className="pnl-hist-main">
                        <span className="pnl-hist-label">{r.label}</span>
                        {r.detail && <span className="pnl-hist-detail">{r.detail}</span>}
                      </span>
                      <span className="pnl-hist-time">{fmtTime(r.time)}</span>
                    </button>
                  </li>
                );
              })}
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
                    style={hoverPos != null && displayPos < hoverPos ? { opacity: 0.65 } : undefined}
                    onClick={() => history.undoTo(i + 1)}
                    onMouseEnter={() => setHoverPos(displayPos)}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      setMenu({ x: ev.clientX, y: ev.clientY, index: i, label: e.label });
                    }}
                    title={`Restore to “${e.label}”`}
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
                style={hoverPos != null ? { opacity: 0.65 } : undefined}
                onClick={() => history.undoTo(0)}
                onMouseEnter={() => setHoverPos(entries.length)}
                title="Undo all edits"
              >
                <span className="pnl-hist-main">
                  <span className="pnl-hist-label">Initial state</span>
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
