import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MarkupCustomColumnType } from "../../../engine/settings/schema";
import { Tooltip } from "../../common/Tooltip";
import type { ColumnDef } from "./columns";
import { BUILTIN_MARKUP_VIEWS, viewState, type ListArrangement, type MarkupListView } from "../markupViews";
/**
 * A trigger button and a menu portaled to <body>, placed edge-aware (it flips ABOVE the
 * trigger when there is no room below — the norm here, at the bottom of the screen) and
 * dismissed by an outside press, an outside scroll, a resize or Escape.
 *
 * ⚠ One copy, used by the column chooser and the Views menu. It was the column chooser's own
 * until the Views menu needed the same thing, and two copies is how the scroll defect below
 * would have been fixed in one of them.
 */
function useAnchoredMenu() {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight?: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  // Position the popup (edge-aware) once it can be measured, before paint.
  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const pop = popRef.current;
    if (!btn || !pop) return;
    const r = btn.getBoundingClientRect();
    const ph = pop.offsetHeight;
    const pw = Math.max(pop.offsetWidth, 160);
    const below = window.innerHeight - r.bottom;
    const openUp = below < ph + 8 && r.top > below;
    const avail = openUp ? r.top - 10 : below - 10;
    const maxHeight = Math.max(120, Math.min(Math.round(window.innerHeight * 0.6), avail));
    setPos({
      left: Math.max(6, Math.min(r.left, window.innerWidth - pw - 6)),
      maxHeight,
      ...(openUp ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }),
    });
  }, [open]);

  // Dismiss on outside pointer, scroll, resize, or Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    // ⚠⚠ A scroll INSIDE the menu is not a reason to close it. The listener is on the capture
    // phase, so it hears the menu's own scrolling too: with thirty-odd columns the list is
    // taller than its 60vh box, and turning the wheel over it — or focusing the "Add column…"
    // box at its foot, which scrolls it into view — closed the menu. Found by the probe for
    // Add column, whose name box vanished the moment it was focused.
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && popRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    // ⚠ Not while a NAME is being typed in the menu: that box takes Escape itself (cancel the
    // name, keep the menu). A ticked checkbox is an input too and is not "typing" — Escape
    // with one focused still closes the menu.
    const typing = (t: EventTarget | null) => t instanceof HTMLInputElement && t.type !== "checkbox";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !typing(e.target) && setOpen(false);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return { open, setOpen, pos, btnRef, popRef };
}

/**
 * Column chooser — a down-arrow trigger whose checkbox menu is portaled to
 * <body> (so the bottom sheet's overflow never clips it) and placed edge-aware:
 * it flips ABOVE the trigger when there isn't room below, which is the norm here
 * since the Markups List lives at the bottom of the screen.
 */
export function ColumnsMenu({
  columns,
  isVisible,
  onToggle,
  onAdd,
}: {
  columns: ColumnDef[];
  isVisible: (c: ColumnDef) => boolean;
  onToggle: (c: ColumnDef) => void;
  /** Create a custom column with this name and optional type. */
  onAdd: (name: string, type?: MarkupCustomColumnType) => void;
}) {
  const [adding, setAdding] = useState<string | null>(null);
  const [addingType, setAddingType] = useState<MarkupCustomColumnType>("text");
  const commitAdd = () => {
    const name = (adding ?? "").trim();
    if (name) onAdd(name, addingType);
    setAdding(null);
    setAddingType("text");
  };
  const { open, setOpen, pos, btnRef, popRef } = useAnchoredMenu();

  return (
    <div className="mk-cols">
      {/* ⚠ The app's own tooltip on all four header buttons, not `title`: the desktop
          webview does not show a native one, so these four had no hint at all (owner,
          2026-10-06). */}
      <Tooltip content="Choose columns" placement="bottom">
        <button
          ref={btnRef}
          className="mk-cols-btn"
          onClick={() => setOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Choose columns"
        >
          <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="mk-cols-menu"
            role="menu"
            style={{
              position: "fixed",
              left: pos?.left ?? -9999,
              top: pos?.top,
              bottom: pos?.bottom,
              maxHeight: pos?.maxHeight,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            {columns.map((c) => (
              <label key={c.id} className="mk-cols-item">
                <input type="checkbox" checked={isVisible(c)} onChange={() => onToggle(c)} />
                <span>{c.label || "(unnamed)"}</span>
              </label>
            ))}
            <div className="mk-cols-add">
              {adding === null ? (
                <button type="button" className="mk-cols-addbtn" onClick={() => { setAdding(""); setAddingType("text"); }}>
                  Add column…
                </button>
              ) : (
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 4 }}
                  onBlur={(e) => {
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    if ((adding ?? "").trim()) commitAdd();
                    else {
                      setAdding(null);
                      setAddingType("text");
                    }
                  }}
                >
                  <input
                    className="mk-edit-input"
                    autoFocus
                    aria-label="New column name"
                    placeholder="Column name"
                    value={adding}
                    onChange={(e) => setAdding(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitAdd();
                      else if (e.key === "Escape") {
                        e.stopPropagation();
                        setAdding(null);
                        setAddingType("text");
                      }
                    }}
                  />
                  <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                    <select
                      aria-label="New column type"
                      value={addingType}
                      onChange={(e) => setAddingType(e.target.value as MarkupCustomColumnType)}
                      style={{ flex: 1, fontSize: 11 }}
                    >
                      <option value="text">Text</option>
                      <option value="number">Number</option>
                      <option value="choice">Choice</option>
                      <option value="checkbox">Checkbox</option>
                      <option value="date">Date</option>
                      <option value="formula">Formula</option>
                    </select>
                    <button type="button" className="mk-cols-addbtn" style={{ marginLeft: "auto" }} onClick={commitAdd}>
                      Add
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * Saved views (owner, 2026-10-03) — named arrangements of the list to switch between, and
 * the place to add or remove them. `markupViews.ts` holds the rules; this is the menu.
 *
 * ⚠ The mark beside a view is `viewState`'s: ✓ when the list IS that view, • when it is the
 * view last applied and the list has changed since — which is when "Update" is offered.
 */
export function ViewsMenu({
  views,
  activeId,
  live,
  onApply,
  onSave,
  onUpdate,
  onDelete,
}: {
  views: MarkupListView[];
  activeId: string | null;
  live: ListArrangement;
  onApply: (v: MarkupListView) => void;
  onSave: (name: string) => void;
  onUpdate: (v: MarkupListView) => void;
  onDelete: (v: MarkupListView) => void;
}) {
  const { open, setOpen, pos, btnRef, popRef } = useAnchoredMenu();
  const [naming, setNaming] = useState<string | null>(null);
  const commitName = () => {
    const name = (naming ?? "").trim();
    if (name) onSave(name);
    setNaming(null);
  };
  const active = views.find((v) => v.id === activeId);
  const changed = !!active && viewState(active, activeId, live) === "changed";
  const title = active ? `View: ${active.name}${changed ? " (changed)" : ""}` : "Saved views";
  return (
    <div className="mk-cols">
      <Tooltip content={title} placement="bottom">
        <button
          ref={btnRef}
          className={`mk-search-btn${active && !changed ? " active" : ""}`}
          onClick={() => setOpen((o) => !o)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label="Saved views"
          // ⚠ The button's STATE — which view, and whether the list has moved on from it —
          // used to be readable from `title`. The hint is the app's Tooltip now, so the state
          // is given to a screen reader (and to `probe-markupviews`) here instead.
          aria-description={title}
        >
          <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
            <rect x="2" y="2.5" width="12" height="11" rx="1" fill="none" stroke="currentColor" strokeWidth="1.4" />
            <path d="M2 6h12M6.5 6v7.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
          </svg>
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="mk-cols-menu mk-views-menu"
            role="menu"
            aria-label="Saved views"
            style={{
              position: "fixed",
              left: pos?.left ?? -9999,
              top: pos?.top,
              bottom: pos?.bottom,
              maxHeight: pos?.maxHeight,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            {BUILTIN_MARKUP_VIEWS.map((v) => {
              const st = viewState(v, activeId, live);
              return (
                <div key={v.id} className="mk-views-item" data-view-state={st} data-testid={`mk-builtin-view-${v.id}`}>
                  <button
                    type="button"
                    className="mk-views-apply"
                    title="Apply built-in view preset"
                    onClick={() => onApply(v)}
                  >
                    <span className="mk-group-tick">{st === "active" ? "✓" : ""}</span>
                    {v.name}
                  </button>
                </div>
              );
            })}
            {views.length === 0 && <p className="mk-views-none">No saved views yet.</p>}
            {views.map((v) => {
              const st = viewState(v, activeId, live);
              return (
                <div key={v.id} className="mk-views-item" data-view-state={st}>
                  <button
                    type="button"
                    className="mk-views-apply"
                    title={st === "changed" ? "Modified — click to restore" : "Apply view"}
                    onClick={() => onApply(v)}
                  >
                    <span className="mk-group-tick">{st === "active" ? "✓" : st === "changed" ? "•" : ""}</span>
                    {v.name || "(unnamed)"}
                  </button>
                  <button type="button" className="mk-views-del" aria-label={`Delete view ${v.name}`} title="Delete this view" onClick={() => onDelete(v)}>
                    ×
                  </button>
                </div>
              );
            })}
            <div className="mk-cols-add">
              {active && changed && (
                <button type="button" className="mk-cols-addbtn" onClick={() => onUpdate(active)}>
                  Update “{active.name}”
                </button>
              )}
              {naming === null ? (
                <button type="button" className="mk-cols-addbtn" onClick={() => setNaming("")}>
                  Save view as…
                </button>
              ) : (
                <input
                  className="mk-edit-input"
                  autoFocus
                  aria-label="New view name"
                  placeholder="View name"
                  value={naming}
                  onChange={(e) => setNaming(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") commitName();
                    else if (e.key === "Escape") {
                      e.stopPropagation();
                      setNaming(null);
                    }
                  }}
                  onBlur={commitName}
                />
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
