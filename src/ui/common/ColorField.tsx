import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * ⚠⚠ **Every word this shows, supplied by the HOST.**
 *
 * This file is PORTABLE — Redline carries its own copy — so it may import
 * nothing outside `ui/common`, a catalogue least of all. Same contract as
 * `ChooserText` in `FileChooser.tsx` and `ThumbnailText` in
 * `ChooserThumbnail.tsx`, and the same three rules: **required, no English
 * defaults, and the parameterised one is a FUNCTION** so the host owns word
 * order.
 *
 * ⚠⚠ **`none` is NOT interchangeable with any other "None" in the app.** Draft's
 * catalogue already holds two, and they are different words in French:
 * `snap.none.label` is *Aucun* and `prop.opt.none` is *Aucune*, because French
 * agrees with the noun. A colour is *une couleur*. **Identical English is not
 * one concept**, which is why this contract asks for its own string rather than
 * naming a key someone else's surface owns.
 */
export interface ColorFieldText {
  /** The "no colour" row — agrees with COLOUR, not with whatever else says None. */
  readonly none: string;
  /** The row that opens the operating system's colour picker. */
  readonly custom: string;
  /**
   * ⚠ A FUNCTION, and for the same reason `noNamedPreview` is one: it builds an
   * aria-label around `ariaLabel` below, and English glues *custom* on the END
   * while French puts the adjective there and AGREES it with the noun. A
   * `{label}` hole in a plain string would have fixed the word order in place.
   */
  readonly customAria: (label: string) => string;
}

interface ColorFieldProps {
  /** Current colour, or null for "no colour" (e.g. no fill). */
  value: string | null;
  onChange: (v: string | null) => void;
  /** Commit point for undo coalescing (popup close / pick). */
  onCommit?: () => void;
  ariaLabel: string;
  /** Colour used when switching on from a null state. */
  defaultColor?: string;
  /** Show the "None" option (default true). */
  allowNone?: boolean;
  text: ColorFieldText;
}

const PRESETS = [
  "#e53935", "#fb8c00", "#fdd835", "#43a047", "#1e88e5",
  "#3949ab", "#8e24aa", "#000000", "#9e9e9e", "#ffffff",
];

/**
 * A colour swatch that opens a small palette popup — presets, a "None" option
 * (so fill / highlight can be turned off from the colour control itself instead
 * of a separate checkbox), and a native custom picker. Portaled to <body> so the
 * quick-settings bar / list overflow can't clip it.
 */
export function ColorField({
  value,
  onChange,
  onCommit,
  ariaLabel,
  defaultColor = "#ffff00",
  allowNone = true,
  text,
}: ColorFieldProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);

  const set = (v: string | null) => {
    onChange(v);
    onCommit?.();
  };

  useLayoutEffect(() => {
    if (!open) return;
    const b = btnRef.current;
    const pop = popRef.current;
    if (!b || !pop) return;
    const r = b.getBoundingClientRect();
    const ph = pop.offsetHeight;
    const below = window.innerHeight - r.bottom;
    const openUp = below < ph + 8 && r.top > below;
    setPos({
      left: Math.min(r.left, window.innerWidth - pop.offsetWidth - 4),
      ...(openUp ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }),
    });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false);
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
    <>
      <button
        ref={btnRef}
        type="button"
        aria-label={ariaLabel}
        className={`colorfield${value === null ? " colorfield--none" : ""}`}
        style={value ? { background: value } : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      />
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="colorfield-pop"
            style={{
              position: "fixed",
              left: pos?.left ?? -9999,
              top: pos?.top,
              bottom: pos?.bottom,
              visibility: pos ? "visible" : "hidden",
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {allowNone && (
              <button
                type="button"
                className={`colorfield-none${value === null ? " selected" : ""}`}
                onClick={() => {
                  set(null);
                  setOpen(false);
                }}
              >
                <span className="colorfield-none-sw" aria-hidden="true" />
                {text.none}
              </button>
            )}
            <div className="colorfield-grid">
              {PRESETS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={c}
                  className={`colorfield-sw${value?.toLowerCase() === c ? " selected" : ""}`}
                  style={{ background: c }}
                  onClick={() => {
                    set(c);
                    setOpen(false);
                  }}
                />
              ))}
            </div>
            <label className="colorfield-custom">
              <span
                className="colorfield-sw"
                style={{ background: value ?? defaultColor }}
                aria-hidden="true"
              />
              {text.custom}
              <input
                type="color"
                aria-label={text.customAria(ariaLabel)}
                value={value ?? defaultColor}
                onChange={(e) => onChange(e.target.value)}
                onBlur={() => onCommit?.()}
                style={{ position: "absolute", width: 0, height: 0, opacity: 0 }}
              />
            </label>
          </div>,
          document.body,
        )}
    </>
  );
}
