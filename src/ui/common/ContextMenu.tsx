import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { edgeEnabledMenuIndex, nextEnabledMenuIndex } from "./contextMenuNav";

export interface ContextMenuItem {
  label: ReactNode;
  /** Not called for an item with a `submenu` — that one opens its fly-out instead. */
  onClick: () => void;
  disabled?: boolean;
  /**
   * Why, on hover — and the reason a DISABLED item exists at all.
   *
   * ⚠⚠ **Added because a panel's docstring already claimed it was here.**
   * `FileAttachments` said "every disabled item carries the same REASON string
   * its button carries", and the type had nowhere to put one: the buttons had
   * tooltips, the menu items had nothing. That was survivable only while the
   * buttons were there to be hovered instead. A greyed item with no explanation
   * is the thing that panel goes out of its way to avoid.
   */
  title?: string;
  /** Draw a thin divider above this item. */
  separatorBefore?: boolean;
  /**
   * A fly-out of further items, ONE level deep (an item inside it cannot open another).
   * It opens when the pointer rests on the item or the item is pressed.
   */
  submenu?: ContextMenuItem[];
  /**
   * This item is one of a set of choices, and this says whether it is the current one.
   * A list in which ANY item sets it grows a tick column, so the labels stay aligned.
   */
  checked?: boolean;
}

interface ContextMenuProps {
  /** Anchor point in viewport (client) pixels — usually the right-click position. */
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

/**
 * A body-portaled right-click menu, positioned at the cursor and flipped away
 * from the nearest window edge. Reuses the square `.uisel-popup` styling shared
 * with Select. Closes on item choice, click-away, Escape, or a scroll of anything
 * BEHIND it.
 *
 * ⚠ A scroll INSIDE the menu does not close it. It used to — any scroll at all did — and
 * the menu had no height cap either, so a long one (Group by lists thirty-odd columns)
 * ran off the window with no way to reach its end. It is capped to the window in
 * `tokens.css` and scrolls; the listener below tells the two kinds of scroll apart.
 */
export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  /** The open fly-out: which item, and where that item sat when it opened. */
  const [sub, setSub] = useState<{ index: number; left: number; right: number; top: number } | null>(null);
  const [subPos, setSubPos] = useState<{ left: number; top: number } | null>(null);
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const [subActiveIdx, setSubActiveIdx] = useState<number>(-1);
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const subItemRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Place at the cursor, nudged back inside the viewport if it would overflow.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 6;
    let left = x;
    let top = y;
    if (left + r.width > window.innerWidth - pad) left = Math.max(pad, x - r.width);
    if (top + r.height > window.innerHeight - pad) top = Math.max(pad, y - r.height);
    setPos({ left, top });
  }, [x, y]);

  // The fly-out sits beside its item, on whichever side has room, and is pulled up when it
  // would run off the bottom.
  useLayoutEffect(() => {
    const el = subRef.current;
    if (!sub || !el) {
      setSubPos(null);
      return;
    }
    const r = el.getBoundingClientRect();
    const pad = 6;
    const rtl = document.documentElement.dir === "rtl";
    let left = rtl ? sub.left - r.width - 2 : sub.right + 2;
    if (rtl && left < pad) left = Math.min(window.innerWidth - pad - r.width, sub.right + 2);
    else if (!rtl && left + r.width > window.innerWidth - pad) left = Math.max(pad, sub.left - r.width - 2);
    let top = sub.top - 3;
    if (top + r.height > window.innerHeight - pad) top = Math.max(pad, window.innerHeight - pad - r.height);
    setSubPos({ left, top });
  }, [sub]);

  // Keep keyboard-focused row scrolled into view.
  useEffect(() => {
    if (sub && subActiveIdx >= 0) {
      subItemRefs.current[subActiveIdx]?.scrollIntoView({ block: "nearest" });
    } else if (activeIdx >= 0) {
      itemRefs.current[activeIdx]?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIdx, sub, subActiveIdx]);

  // Dismiss on Escape or a scroll behind the menu; handle full keyboard navigation.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const rtl = document.documentElement.dir === "rtl";
      const openKey = rtl ? "ArrowLeft" : "ArrowRight";
      const closeKey = rtl ? "ArrowRight" : "ArrowLeft";
      const activeSub = sub ? items[sub.index]?.submenu : undefined;

      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (activeSub) {
          setSub(null);
          setSubActiveIdx(-1);
          return;
        }
        onClose();
        return;
      }

      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const delta: 1 | -1 = e.key === "ArrowDown" ? 1 : -1;
        if (activeSub) {
          setSubActiveIdx((cur) => nextEnabledMenuIndex(activeSub, cur, delta));
        } else {
          setActiveIdx((cur) => nextEnabledMenuIndex(items, cur, delta));
        }
        return;
      }

      if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        const edge = e.key === "Home" ? "first" : "last";
        if (activeSub) {
          setSubActiveIdx(edgeEnabledMenuIndex(activeSub, edge));
        } else {
          setActiveIdx(edgeEnabledMenuIndex(items, edge));
        }
        return;
      }

      if (e.key === closeKey && activeSub) {
        e.preventDefault();
        e.stopPropagation();
        setSub(null);
        setSubActiveIdx(-1);
        return;
      }

      if (e.key === openKey && !activeSub && activeIdx >= 0) {
        const it = items[activeIdx];
        const el = itemRefs.current[activeIdx];
        if (it && !it.disabled && it.submenu && el) {
          e.preventDefault();
          e.stopPropagation();
          if (hover.current) clearTimeout(hover.current);
          const r = el.getBoundingClientRect();
          setSub({ index: activeIdx, left: r.left, right: r.right, top: r.top });
          setSubActiveIdx(edgeEnabledMenuIndex(it.submenu, "first"));
        }
        return;
      }

      if (e.key === "Enter" || e.key === " ") {
        if (activeSub) {
          if (subActiveIdx >= 0) {
            const it = activeSub[subActiveIdx];
            if (it && !it.disabled) {
              e.preventDefault();
              e.stopPropagation();
              it.onClick();
              onClose();
            }
          }
          return;
        }
        if (activeIdx >= 0) {
          const it = items[activeIdx];
          if (!it || it.disabled) return;
          e.preventDefault();
          e.stopPropagation();
          if (it.submenu) {
            const el = itemRefs.current[activeIdx];
            if (el) {
              if (hover.current) clearTimeout(hover.current);
              const r = el.getBoundingClientRect();
              setSub({ index: activeIdx, left: r.left, right: r.right, top: r.top });
              setSubActiveIdx(edgeEnabledMenuIndex(it.submenu, "first"));
            }
            return;
          }
          it.onClick();
          onClose();
        }
      }
    };
    const onScroll = (e: Event) => {
      const t = e.target as Node | null;
      if (t && subRef.current?.contains(t)) return;
      // The list itself scrolled: the menu stays, but an open fly-out's item has moved.
      if (t && ref.current?.contains(t)) {
        setSub(null);
        setSubActiveIdx(-1);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [activeIdx, items, onClose, sub, subActiveIdx]);

  useEffect(
    () => () => {
      if (hover.current) clearTimeout(hover.current);
    },
    [],
  );

  const openSub = (index: number | null, el: HTMLElement | null) => {
    if (hover.current) clearTimeout(hover.current);
    if (index === null || !el) {
      setSub(null);
      setSubActiveIdx(-1);
      return;
    }
    const r = el.getBoundingClientRect();
    setSub({ index, left: r.left, right: r.right, top: r.top });
    setSubActiveIdx(-1);
  };
  /**
   * Resting on an item opens its fly-out, and resting on a different one closes it — after a
   * beat, so a pointer travelling diagonally to the fly-out does not lose it on the way.
   */
  const rest = (index: number | null, el: HTMLElement) => {
    if (hover.current) clearTimeout(hover.current);
    hover.current = setTimeout(() => openSub(index, el), 140);
  };

  const row = (it: ContextMenuItem, i: number, top: boolean, ticks: boolean) => {
    const parent = top && !!it.submenu;
    const choice = it.checked !== undefined;
    const focused = top ? !sub && activeIdx === i : subActiveIdx === i;
    return (
      <div
        key={i}
        ref={(el) => {
          if (top) itemRefs.current[i] = el;
          else subItemRefs.current[i] = el;
        }}
        role={choice ? "menuitemradio" : "menuitem"}
        aria-checked={choice ? !!it.checked : undefined}
        aria-disabled={it.disabled || undefined}
        aria-haspopup={parent ? "menu" : undefined}
        aria-expanded={parent ? sub?.index === i : undefined}
        title={it.title}
        className={
          "uisel-option" +
          (it.disabled ? " disabled" : "") +
          (parent ? " ctx-parent" : "") +
          (parent && sub?.index === i ? " ctx-open" : "") +
          (focused ? " ctx-focused" : "")
        }
        style={it.separatorBefore ? { borderTop: "1px solid var(--border)", marginTop: 2, paddingTop: 4 } : undefined}
        onPointerEnter={(e) => {
          if (!it.disabled) {
            if (top) setActiveIdx(i);
            else setSubActiveIdx(i);
          }
          if (top) rest(parent && !it.disabled ? i : null, e.currentTarget);
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          if (it.disabled) return;
          if (parent) return openSub(i, e.currentTarget);
          it.onClick();
          onClose();
        }}
      >
        {ticks && (
          <span className="ctx-tick" aria-hidden="true">
            {it.checked ? "✓" : ""}
          </span>
        )}
        {parent ? <span className="ctx-label">{it.label}</span> : it.label}
        {parent && (
          <span className="ctx-caret" aria-hidden="true">
            ▸
          </span>
        )}
      </div>
    );
  };
  const flyout = sub ? items[sub.index]?.submenu : undefined;
  const hasTicks = (list: ContextMenuItem[]) => list.some((it) => it.checked !== undefined);

  return createPortal(
    <>
      {/* Full-window backdrop catches the click-away (and any right-click). */}
      <div
        className="context-menu-backdrop"
        style={{ position: "fixed", inset: 0 }}
        onPointerDown={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={ref}
        role="menu"
        className="uisel-popup context-menu"
        style={{
          position: "fixed",
          left: pos?.left ?? -9999,
          top: pos?.top ?? -9999,
          // ⚠ NO inline zIndex. It is `.uisel-popup.context-menu` in tokens.css,
          // because an inline style beats the class and silently did for 320/321.
          visibility: pos ? "visible" : "hidden",
        }}
      >
        {items.map((it, i) => row(it, i, true, hasTicks(items)))}
      </div>
      {flyout && (
        <div
          ref={subRef}
          role="menu"
          className="uisel-popup context-menu context-submenu"
          style={{
            position: "fixed",
            left: subPos?.left ?? -9999,
            top: subPos?.top ?? -9999,
            visibility: subPos ? "visible" : "hidden",
          }}
          onPointerEnter={() => {
            if (hover.current) clearTimeout(hover.current);
          }}
        >
          {flyout.map((it, i) => row(it, i, false, hasTicks(flyout)))}
        </div>
      )}
    </>,
    document.body,
  );
}
