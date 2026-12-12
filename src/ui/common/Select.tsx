import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Tooltip } from "./Tooltip";

export interface SelectOption<T extends string = string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

interface SelectProps<T extends string> {
  value: T;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  /** Extra class(es) on the trigger button (for sizing per context). */
  className?: string;
  /**
   * Shown on the trigger when no option matches `value`.
   *
   * ✅ **NO LONGER ENGLISH.** The default was `"Select…"` until 2026-08-28 — the
   * last English string in `ui/common`, and an English default is exactly the
   * wrong thing for a portable component to hold (see `ChooserText` in
   * `FileChooser.tsx` for the argument).
   *
   * ⚠⚠ **The default is an EM DASH, not a required prop, and the counting is
   * why.** Making it required was tried on 2026-08-27 and reverted the same
   * hour; the note left behind blamed "six `plotDrift`-gated consumers", which
   * was the shape of the problem but not its size. Counted on 2026-08-28:
   *
   *     grep -c '<Select' across src/ui/ in both repos
   *
   * **116 call sites pass neither `placeholder` nor `buttonLabel`** — 18 in
   * Draft, 98 in Redline. A required prop would have added ~18 catalogue keys
   * and ~98 English literals for text almost none of them can ever render,
   * INFLATING the untranslated surface in order to remove one string.
   *
   * ⚠ `—` is this codebase's own idiom for *no value*: `PropertiesBar` passes
   * `placeholder="—"` four times, `layer.flag.none` IS `—` in both languages,
   * and `literalRenderedAttrs` already exempts `title="—"` as punctuation
   * rather than prose. It carries no language and is still VISIBLE, which an
   * empty trigger would not be.
   *
   * ⛔ **This is a fallback for a BROKEN state, not an empty-state prompt.** A
   * caller that wants a real prompt passes one — `PlotSheetsControl` passes
   * `text.all`. And a `value` that its own `options` cannot display is usually
   * a defect at the CALL SITE: it has now been found twice in the language
   * chooser alone, in `SettingsPanel` and then in `GateLanguage`, where a
   * withdrawn language stranded the control. `languageChooserValue.test.ts`
   * guards that pair.
   *
   * ⚠⚠ **A portable component's blast radius is its callers, not itself**, and
   * `SHARED_UI_I18N.md`'s gating table lists FILES when the file is not the
   * unit. That lesson is what this comment is really for.
   */
  placeholder?: string;
  /**
   * Command-menu mode: the trigger always shows this instead of the selected
   * option (e.g. a "Layout ▾" action menu that doesn't hold a value).
   */
  buttonLabel?: ReactNode;
  /** Hover/focus tooltip on the trigger (for icon-only triggers). */
  tooltip?: ReactNode;
  /** Force the tooltip's side (default "top"). */
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
}

/** Plain text of an option label for type-ahead matching. */
function optionText(label: ReactNode): string {
  return typeof label === "string" ? label : "";
}

/**
 * A square, themeable dropdown that replaces the native <select> so the popup
 * matches the app's design across OSes. Accessible: combobox + listbox roles,
 * arrow/Home/End/Enter/Escape keys, type-ahead, and edge-aware up/down
 * placement. The popup is portaled to <body> so ancestor overflow never clips it.
 */
export function Select<T extends string>({
  value,
  options,
  onChange,
  disabled,
  title,
  ariaLabel,
  className,
  placeholder = "—",
  buttonLabel,
  tooltip,
  tooltipPlacement = "top",
}: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const typeahead = useRef<{ buffer: string; at: number }>({ buffer: "", at: 0 });
  const listId = useId();

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  const openMenu = () => {
    if (disabled) return;
    setHighlight(selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    setPos(null);
    if (refocus) btnRef.current?.focus();
  };
  const choose = (i: number) => {
    const o = options[i];
    if (!o || o.disabled) return;
    onChange(o.value);
    close();
  };

  // Position the popup (edge-aware) once it can be measured, before paint.
  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const pop = popRef.current;
    if (!btn || !pop) return;
    const r = btn.getBoundingClientRect();
    const ph = pop.offsetHeight;
    const below = window.innerHeight - r.bottom;
    const openUp = below < ph + 8 && r.top > below;
    /*
     * ⚠⚠ The popup's OWN width, not a guess at it. This clamped against
     * `Math.max(r.width, 150)` while measuring `offsetHeight` for the flip two
     * lines up — it had the element in hand and estimated anyway. A popup is
     * routinely WIDER than its button (`minWidth: r.width` is a floor; the
     * longest option sets the rest), so for the Profile select at the far right
     * of the menu bar the clamp allowed a left that put "＋ Save current
     * settings…" past the window edge, clipped and unreadable. Reported
     * 2026-09-08.
     * ⚠ `Math.max(4, …)` on the outside so a popup wider than the window pins
     * to the left edge instead of being pushed off it.
     */
    const pw = Math.max(pop.offsetWidth, r.width);
    setPos({
      left: Math.max(4, Math.min(r.left, window.innerWidth - pw - 4)),
      width: r.width,
      ...(openUp ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }),
    });
  }, [open]);

  // Dismiss on outside pointer, scroll, or resize.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) close(false);
    };
    // Close when the PAGE scrolls under the popup, but not when the user scrolls
    // WITHIN the (overflowing) list itself — otherwise a long menu can't be read.
    const onScroll = (e: Event) => {
      if (popRef.current?.contains(e.target as Node)) return;
      close(false);
    };
    /**
     * ⚠⚠ **Escape dismisses an open list from ANYWHERE, not only from the
     * trigger.** `onKeyDown` below already handles it — but that handler lives
     * on the trigger, so it only ever runs while the trigger holds focus. Open
     * the list with the MOUSE and focus is elsewhere, so Escape reached nothing
     * and the list could not be dismissed by keyboard at all.
     *
     * ⚠ Found inside Draft's file chooser, where it was worse than a stuck
     * menu: the dialog treats an open popup as "something nearer is listening"
     * and steps back from Escape, so with nothing actually listening the key
     * did nothing whatsoever. The outside-click and scroll dismissals directly
     * above are the same idea; Escape simply had not been given the same reach.
     *
     * CAPTURE phase, matching `mousedown` above, so it answers before anything
     * on the way down can swallow it.
     */
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      close();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    window.addEventListener("keydown", onEsc, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      window.removeEventListener("keydown", onEsc, true);
    };
  }, [open]);

  const step = (from: number, dir: 1 | -1): number => {
    const n = options.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + dir * k + n * k) % n;
      if (!options[i]?.disabled) return i;
    }
    return from;
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        openMenu();
      }
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlight((h) => step(h, 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlight((h) => step(h, -1));
        break;
      case "Home":
        e.preventDefault();
        setHighlight(step(-1, 1));
        break;
      case "End":
        e.preventDefault();
        setHighlight(step(0, -1));
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        choose(highlight);
        break;
      case "Escape":
        e.preventDefault();
        close();
        break;
      case "Tab":
        close(false);
        break;
      default:
        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
          const now = Date.now();
          const ta = typeahead.current;
          ta.buffer = now - ta.at > 700 ? e.key : ta.buffer + e.key;
          ta.at = now;
          const q = ta.buffer.toLowerCase();
          const idx = options.findIndex((o) => optionText(o.label).toLowerCase().startsWith(q));
          if (idx >= 0) setHighlight(idx);
        }
    }
  };

  const trigger = (
    <button
      ref={btnRef}
      type="button"
      role="combobox"
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
      aria-activedescendant={open ? `${listId}-${highlight}` : undefined}
      aria-label={ariaLabel}
      className={`uisel${className ? " " + className : ""}`}
      title={title}
      disabled={disabled}
      onClick={() => (open ? close() : openMenu())}
      onKeyDown={onKeyDown}
    >
      <span className="uisel-label">
        {buttonLabel ?? selected?.label ?? placeholder}
      </span>
      <span className="uisel-caret" aria-hidden="true">
        ▾
      </span>
    </button>
  );

  return (
    <>
      {tooltip ? (
        <Tooltip content={tooltip} placement={tooltipPlacement}>
          {trigger}
        </Tooltip>
      ) : (
        trigger
      )}

      {open &&
        createPortal(
          <div
            ref={popRef}
            id={listId}
            role="listbox"
            className="uisel-popup"
            style={{
              position: "fixed",
              left: pos?.left ?? -9999,
              top: pos?.top,
              bottom: pos?.bottom,
              minWidth: pos?.width,
              visibility: pos ? "visible" : "hidden",
            }}
          >
            {options.map((o, i) => (
              <div
                key={o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={o.value === value}
                aria-disabled={o.disabled || undefined}
                className={
                  "uisel-option" +
                  (i === highlight ? " highlight" : "") +
                  (o.value === value ? " selected" : "") +
                  (o.disabled ? " disabled" : "")
                }
                onMouseEnter={() => !o.disabled && setHighlight(i)}
                onMouseDown={(e) => {
                  e.preventDefault(); // keep focus on the trigger
                  choose(i);
                }}
              >
                {o.label}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
