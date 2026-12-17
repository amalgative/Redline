import { useMemo, useState } from "react";
import { appCommandChords, displayShortcutForTool, effectiveChords, toolChords } from "../engine/input/keymap";
import { useSettingsStore } from "../state/settingsStore";
import { useShell } from "./shell/ShellContext";
import { TOOL_GROUPS, isEnabled } from "./toolList";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

const MOD = navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";

interface ShortcutRow {
  label: string;
  chord: string;
  category: string;
}

/**
 * Searchable Keyboard Shortcuts reference modal showing navigation, document,
 * and live customized tool bindings with a one-click jump to Settings.
 */
export function ShortcutsCheatsheetDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const shell = useShell();
  const t = useT();
  const shortcuts = useSettingsStore((s) => s.settings.shortcuts);
  const extraShortcuts = useSettingsStore((s) => s.settings.extraShortcuts);
  const [query, setQuery] = useState("");

  useModalEscape(open, onClose);

  const sections = useMemo(() => {
    const navLabel = t("shortcuts.cat.navigation");
    const docLabel = t("shortcuts.cat.document");
    const toolsLabel = t("shortcuts.cat.tools");

    const appMap = effectiveChords(appCommandChords(), shortcuts);
    const fmt = (id: string, fallback: string) =>
      (appMap.get(id) ?? fallback).replace(/\bMod\+/g, `${MOD}+`);

    const base: ShortcutRow[] = [
      { label: "Command Palette", chord: fmt("app:commandPalette", "Mod+K"), category: navLabel },
      { label: "Jump to Sheet", chord: fmt("app:jumpToSheet", "Mod+J"), category: navLabel },
      { label: "Find Text", chord: fmt("app:find", "Mod+F"), category: navLabel },
      { label: "Zoom In / Out", chord: `${MOD}+= / ${MOD}+-`, category: navLabel },
      { label: "Fit Page / Actual Size", chord: `${MOD}+0 / ${MOD}+1`, category: navLabel },
      { label: "Temporary Pan", chord: "Space+Drag", category: navLabel },
      { label: "Settings", chord: fmt("app:settings", "Mod+,"), category: navLabel },
      { label: "New PDF", chord: fmt("app:newPdf", "Mod+N"), category: docLabel },
      { label: "Open PDF", chord: fmt("app:open", "Mod+O"), category: docLabel },
      { label: "Save / Save As", chord: `${fmt("app:save", "Mod+S")} / ${fmt("app:saveAs", "Mod+Shift+S")}`, category: docLabel },
      { label: "Print", chord: fmt("app:print", "Mod+P"), category: docLabel },
      { label: "Undo / Redo", chord: `${MOD}+Z / ${MOD}+Shift+Z`, category: docLabel },
    ];

    const chords = toolChords();
    const toolRows: ShortcutRow[] = [];
    for (const grp of TOOL_GROUPS) {
      for (const tool of grp.tools) {
        if (!isEnabled(tool)) continue;
        const chord = displayShortcutForTool(tool.id, chords, shortcuts, extraShortcuts);
        if (!chord) continue;
        toolRows.push({ label: tool.label, chord, category: toolsLabel });
      }
    }

    const q = query.trim().toLowerCase();
    const all = [...base, ...toolRows].filter(
      (r) =>
        !q ||
        r.label.toLowerCase().includes(q) ||
        r.chord.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q),
    );

    const grouped = new Map<string, ShortcutRow[]>();
    for (const row of all) {
      const list = grouped.get(row.category) ?? [];
      list.push(row);
      grouped.set(row.category, list);
    }
    return [...grouped.entries()];
  }, [query, shortcuts, extraShortcuts, t]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label={t("shortcuts.title")}
        data-testid="shortcuts-cheatsheet-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{t("shortcuts.title")}</strong>
          <span className="spacer" />
          <input
            type="text"
            className="settings-search"
            placeholder={t("shortcuts.search")}
            aria-label={t("shortcuts.search")}
            data-testid="shortcuts-search"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
        </header>
        <div className="modal-body">
          {sections.length === 0 ? (
            <p className="hint">{t("shortcuts.empty")}</p>
          ) : (
            <div className="kbd-list">
              {sections.map(([category, rows]) => (
                <section className="kbd-section" key={category}>
                  <h4>{category}</h4>
                  {rows.map((r) => (
                    <div className="kbd-row" key={`${category}:${r.label}`}>
                      <span>{r.label}</span>
                      <kbd className="kbd-key">{r.chord}</kbd>
                    </div>
                  ))}
                </section>
              ))}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          <button
            type="button"
            className="tool"
            onClick={() => {
              onClose();
              shell.openSettings({ group: "General", sub: "Shortcuts" });
            }}
          >
            {t("shortcuts.customize")}
          </button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t("shortcuts.close")}
          </button>
        </footer>
      </div>
    </div>
  );
}
