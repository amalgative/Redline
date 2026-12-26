import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Tooltip } from "./common/Tooltip";
import { DEFAULT_FAMILIES, filterFamilies, type FontFamilyEntry } from "../engine/fonts/fontCatalog";
import { pickAndLoadFontFiles, supportsLocalFonts, useFontStore } from "../state/fontStore";
import { cssFontFamily } from "../engine/fonts/cssFamily";
import { useT } from "./useT";

/**
 * `spec.md` §62.2 — a searchable picker over the computer's font FAMILIES, each row
 * drawn in its own font.
 *
 * ⚠ Redline-only, not in `ui/common/`: `Select` there is held byte-identical with
 * Draft (the landing rule), and a search field is not a change to make to a shared
 * control from one side.
 * ⚠ In the web preview, opening the picker silently reads local fonts only if
 * `local-fonts` permission is already granted, and otherwise offers an explicit
 * `"Load system fonts…"` button so clicking it provides user activation without
 * ambushing users on first dropdown open or at launch (§62.1).
 */

/** Rows rendered at once. Past this the user is asked to keep typing — a thousand
 *  rows each loading its own font is slow to open for no benefit. */
const ROW_LIMIT = 200;

/**
 * The saved family is shown even when this computer lacks it (§62.4), marked, and
 * never replaced by the picker's own idea of the nearest installed font.
 */
export function FontPicker({
  value,
  onChange,
  tooltipPlacement = "top",
}: {
  value: string;
  onChange: (family: string) => void;
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
}) {
  const t = useT();
  const { status, families, reason, source, load, loadIfGranted } = useFontStore();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState(0);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  // ⚠ When the list is unavailable (or still loading) the six old names stay
  // choosable alongside any font files loaded by the user in this browser session.
  const all: FontFamilyEntry[] = useMemo(() => {
    if (status === "ready" && families.length) return families;
    const seen = new Set(families.map((f) => f.name.toLowerCase()));
    const defaults = DEFAULT_FAMILIES.filter((name) => !seen.has(name.toLowerCase())).map((name) => ({
      name,
      hasBold: true,
      hasItalic: true,
      hasBoldItalic: true,
    }));
    return [...families, ...defaults];
  }, [status, families]);
  const shown = useMemo(() => filterFamilies(all, query), [all, query]);
  const visible = shown.slice(0, ROW_LIMIT);
  const installed = status !== "ready" || all.some((f) => f.name.toLowerCase() === value.trim().toLowerCase());
  const canLoadLocalFonts = source.kind === "web" && status !== "ready" && supportsLocalFonts();
  const canLoadFontFile = source.kind === "web";

  const close = (refocus = true) => {
    setOpen(false);
    setPos(null);
    setQuery("");
    if (refocus) btnRef.current?.focus();
  };
  const openMenu = () => {
    if (source.kind === "web") {
      if (supportsLocalFonts()) void loadIfGranted();
      else void load();
    } else {
      void load();
    }
    setHighlight(0);
    setOpen(true);
  };
  const choose = (f: FontFamilyEntry | undefined) => {
    if (!f) return;
    onChange(f.name);
    close();
  };

  useLayoutEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    const pop = popRef.current;
    if (!btn || !pop) return;
    const r = btn.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const openUp = below < pop.offsetHeight + 8 && r.top > below;
    const pw = Math.max(pop.offsetWidth, r.width);
    setPos({
      left: Math.max(4, Math.min(r.left, window.innerWidth - pw - 4)),
      width: r.width,
      ...(openUp ? { bottom: window.innerHeight - r.top + 2 } : { top: r.bottom + 2 }),
    });
  }, [open, status]);

  /* ⚠⚠ Focus AFTER the popup is positioned, never in the effect above. Until `pos`
     is set the popup is `visibility: hidden`, and a hidden input silently refuses
     focus — so the first keystrokes went to the CANVAS as tool shortcuts, which
     closed the picker (probe-fonts, first run: the filter read as empty). */
  useEffect(() => {
    if (open && pos) inputRef.current?.focus();
  }, [open, pos]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) close(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      close();
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onEsc, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onEsc, true);
    };
  }, [open, status]);

  useEffect(() => setHighlight(0), [query]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, visible.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(visible[highlight]);
    } else if (e.key === "Tab") close(false);
  };

  return (
    <>
      <Tooltip content={installed ? t("fontp.label") : t("fontp.missing", { font: value })} placement={tooltipPlacement}>
        <button
          ref={btnRef}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-label={t("fontp.label")}
          className={`uisel font-picker${installed ? "" : " font-missing"}`}
          data-font-picker
          onClick={() => (open ? close() : openMenu())}
          onKeyDown={(e) => {
            if (!open && ["ArrowDown", "Enter", " "].includes(e.key)) {
              e.preventDefault();
              openMenu();
            }
          }}
        >
          <span className="uisel-label" style={{ fontFamily: `${cssFontFamily(value)}, sans-serif` }}>
            {value}
          </span>
          <span className="uisel-caret" aria-hidden="true">
            ▾
          </span>
        </button>
      </Tooltip>
      {open &&
        createPortal(
          <div
            ref={popRef}
            className="uisel-popup font-picker-pop"
            data-font-picker-pop
            style={{
              position: "fixed",
              left: pos?.left ?? -9999,
              top: pos?.top,
              bottom: pos?.bottom,
              minWidth: Math.max(pos?.width ?? 0, 240),
              visibility: pos ? "visible" : "hidden",
            }}
          >
            <input
              ref={inputRef}
              className="font-picker-search"
              type="search"
              placeholder={t("fontp.search")}
              aria-label={t("fontp.search")}
              aria-controls={listId}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKey}
            />
            {!installed && <div className="font-picker-note">{t("fontp.missing", { font: value })}</div>}
            {status === "loading" && <div className="font-picker-note">{t("fontp.loading")}</div>}
            {reason && <div className="font-picker-note">{reason}</div>}
            <div id={listId} role="listbox" aria-label="Fonts" className="font-picker-list">
              {visible.map((f, i) => (
                <div
                  key={f.name}
                  role="option"
                  aria-selected={f.name.toLowerCase() === value.trim().toLowerCase()}
                  className={
                    "uisel-option" +
                    (i === highlight ? " highlight" : "") +
                    (f.name.toLowerCase() === value.trim().toLowerCase() ? " selected" : "")
                  }
                  style={{ fontFamily: `${cssFontFamily(f.name)}, sans-serif` }}
                  onMouseEnter={() => setHighlight(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(f);
                  }}
                >
                  {f.name}
                </div>
              ))}
              {shown.length === 0 && <div className="font-picker-note">{t("fontp.noMatch", { q: query })}</div>}
              {shown.length > ROW_LIMIT && (
                <div className="font-picker-note">
                  {t("fontp.more", { count: shown.length - ROW_LIMIT })}
                </div>
              )}
            </div>
            {canLoadLocalFonts && (
              <button
                type="button"
                className="tool"
                data-load-local-fonts
                disabled={status === "loading"}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => void load({ retry: true })}
              >
                {t("fontp.loadSystem")}
              </button>
            )}
            {canLoadFontFile && (
              <button
                type="button"
                className="tool"
                data-load-font-file
                onMouseDown={(e) => e.preventDefault()}
                onClick={() =>
                  void pickAndLoadFontFiles().then((loaded) => {
                    if (loaded.length > 0) {
                      onChange(loaded[0]!);
                      close();
                    }
                  })
                }
              >
                {t("fontp.loadFile")}
              </button>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

