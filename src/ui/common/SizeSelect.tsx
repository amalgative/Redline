import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface SizeSelectProps {
  value: number;
  /** Preset values shown in the dropdown. */
  presets: number[];
  /** Live update as the user types or picks a preset. */
  onChange: (n: number) => void;
  /** Commit point (blur / Enter / preset pick) for undo coalescing. */
  onCommit?: () => void;
  min?: number;
  ariaLabel: string;
  title?: string;
  /** Unit suffix shown after the value (e.g. "pt"). */
  suffix?: string;
}

/**
 * An editable numeric combobox: a free-text number field (no spinner arrows)
 * plus a caret that opens a themed list of preset sizes. Matches the app's
 * square dropdown look and reuses the `.uisel-popup` styling. Used for the
 * quick-settings font size / stroke width where users want both presets and an
 * exact typed value.
 */
export function SizeSelect({
  value,
  presets,
  onChange,
  onCommit,
  min = 0,
  ariaLabel,
  title,
  suffix,
}: SizeSelectProps) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(String(value));
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null);
  const wrapRef = useRef<HTMLSpanElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  // Reflect external value changes (selecting a different markup, etc.).
  useEffect(() => setText(String(value)), [value]);

  const commitText = () => {
    const n = Number(text);
    if (Number.isFinite(n) && n >= min) {
      onChange(n);
      onCommit?.();
    } else {
      setText(String(value)); // revert an invalid entry
    }
  };

  const pick = (n: number) => {
    setText(String(n));
    onChange(n);
    onCommit?.();
    setOpen(false);
  };

  // Position the popup, edge-aware, before paint.
  useLayoutEffect(() => {
    if (!open) return;
    const el = wrapRef.current;
    const pop = popRef.current;
    if (!el || !pop) return;
    const r = el.getBoundingClientRect();
    const ph = pop.offsetHeight;
    const below = window.innerHeight - r.bottom;
    const openUp = below < ph + 8 && r.top > below;
    setPos({
      left: Math.min(r.left, window.innerWidth - Math.max(r.width, 60) - 4),
      width: r.width,
      ...(openUp ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }),
    });
  }, [open]);

  // Dismiss on outside pointer / scroll / resize.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!wrapRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
    };
    const onScroll = () => setOpen(false);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  return (
    <span className="numsel" ref={wrapRef} title={title}>
      <input
        className="numsel-input"
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n >= min) onChange(n);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitText();
            (e.target as HTMLInputElement).blur();
          } else if (e.key === "Escape") {
            setText(String(value));
          }
        }}
        onBlur={commitText}
      />
      {suffix && <span className="numsel-suffix">{suffix}</span>}
      <button
        type="button"
        className="numsel-caret"
        aria-label={`${ariaLabel} presets`}
        tabIndex={-1}
        onMouseDown={(e) => {
          e.preventDefault();
          setOpen((o) => !o);
        }}
      >
        ▾
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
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
            {presets.map((n) => (
              <div
                key={n}
                role="option"
                aria-selected={n === value}
                className={"uisel-option" + (n === value ? " selected" : "")}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(n);
                }}
              >
                {n}
                {suffix ? ` ${suffix}` : ""}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </span>
  );
}
