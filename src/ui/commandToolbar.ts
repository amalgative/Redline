import type { ShellApi } from "./shell/ShellContext";
import { history } from "../engine/commands/history";
import { DeleteMarkupsCommand } from "../engine/commands/markupCommands";
import { conductor } from "../engine/conductor/conductor";
import { bus } from "../ipc/bus";
import { useDocumentsStore } from "../state/documentsStore";
import { useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";

export interface CommandToolbarItem {
  id: string;
  label: string;
  shortLabel: string;
  title: string;
  glyph: string;
  requiresDoc?: boolean;
  requiresSel?: boolean;
  run: (shell: ShellApi) => void;
}

export interface CommandToolbarGroup {
  id: string;
  label: string;
  defaultVisible: boolean;
  items: CommandToolbarItem[];
}

/**
 * Extra command toolbars for common Edit / Document / View / Review commands
 * that live outside `TOOL_GROUPS` (which is strictly reserved for `ToolId`s).
 */
export const COMMAND_TOOL_GROUPS: CommandToolbarGroup[] = [
  {
    id: "cmd-edit",
    label: "Edit Commands",
    defaultVisible: false,
    items: [
      { id: "cmd:undo", label: "Undo", shortLabel: "↶", title: "Undo (Mod+Z)", glyph: "↶", run: () => history.undo() },
      { id: "cmd:redo", label: "Redo", shortLabel: "↷", title: "Redo (Mod+Shift+Z)", glyph: "↷", run: () => history.redo() },
      {
        id: "cmd:duplicate",
        label: "Duplicate",
        shortLabel: "⧉",
        title: "Duplicate / Offset selection (Mod+D)",
        glyph: "⧉",
        requiresDoc: true,
        requiresSel: true,
        run: () => void conductor.dispatch("markup.duplicate", {}),
      },
      {
        id: "cmd:delete",
        label: "Delete",
        shortLabel: "⌫",
        title: "Delete selected markups (Del)",
        glyph: "⌫",
        requiresDoc: true,
        requiresSel: true,
        run: () => {
          const id = useDocumentsStore.getState().activeDocId;
          if (!id) return;
          const ids = useSceneStore.getState().scenes[id]?.selection ?? [];
          if (ids.length) history.execute(new DeleteMarkupsCommand(id, ids));
        },
      },
    ],
  },
  {
    id: "cmd-document",
    label: "Document Commands",
    defaultVisible: false,
    items: [
      { id: "cmd:save", label: "Save", shortLabel: "S", title: "Save document (Mod+S)", glyph: "💾", requiresDoc: true, run: (s) => void s.saveDocument() },
      { id: "cmd:print", label: "Print", shortLabel: "P", title: "Print document (Mod+P)", glyph: "🖨", requiresDoc: true, run: (s) => s.printDocument() },
      { id: "cmd:crop", label: "Crop Page", shortLabel: "C", title: "Crop Pages", glyph: "⊞", requiresDoc: true, run: (s) => s.cropPage() },
      { id: "cmd:pagesetup", label: "Page Setup", shortLabel: "PS", title: "Page Setup / Normalize…", glyph: "▭", requiresDoc: true, run: (s) => s.pageSetup() },
      { id: "cmd:ocr", label: "Recognize Text (OCR)", shortLabel: "OCR", title: "Recognize Text (OCR)…", glyph: "T", requiresDoc: true, run: (s) => s.recogniseText() },
    ],
  },
  {
    id: "cmd-view",
    label: "View Commands",
    defaultVisible: false,
    items: [
      { id: "cmd:fit", label: "Fit Page", shortLabel: "Fit", title: "Fit Page", glyph: "⊡", requiresDoc: true, run: () => bus.emit("view:command", "fit") },
      { id: "cmd:fitwidth", label: "Fit Width", shortLabel: "FW", title: "Fit Width", glyph: "↔", requiresDoc: true, run: () => bus.emit("view:command", "fitWidth") },
      { id: "cmd:zoom100", label: "Actual Size (100%)", shortLabel: "1:1", title: "Actual Size (100%)", glyph: "1:1", requiresDoc: true, run: () => bus.emit("view:setZoom", 1) },
      { id: "cmd:split", label: "Split View", shortLabel: "◫", title: "Split View", glyph: "◫", requiresDoc: true, run: (s) => s.splitView("right") },
      {
        id: "cmd:rulers",
        label: "Toggle Rulers",
        shortLabel: "Rul",
        title: "Show / Hide Rulers",
        glyph: "📏",
        run: () =>
          useSettingsStore.getState().update((st) => ({
            ...st,
            behavior: { ...st.behavior, showRulers: !st.behavior.showRulers },
          })),
      },
      {
        id: "cmd:grid",
        label: "Toggle Grid",
        shortLabel: "Grd",
        title: "Show / Hide Grid",
        glyph: "#",
        run: () =>
          useSettingsStore.getState().update((st) => ({
            ...st,
            behavior: { ...st.behavior, showGrid: !st.behavior.showGrid },
          })),
      },
    ],
  },
  {
    id: "cmd-review",
    label: "Review Commands",
    defaultVisible: false,
    items: [
      { id: "cmd:group", label: "Group", shortLabel: "Grp", title: "Group selected markups (Mod+G)", glyph: "▣", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.group", {}) },
      { id: "cmd:ungroup", label: "Ungroup", shortLabel: "Ung", title: "Ungroup selection (Mod+Shift+G)", glyph: "▢", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.ungroup", {}) },
      { id: "cmd:flatten", label: "Flatten", shortLabel: "Flt", title: "Flatten Markups…", glyph: "⌺", requiresDoc: true, run: (s) => s.flattenMarkups() },
      { id: "cmd:compare", label: "Compare Documents", shortLabel: "Cmp", title: "Compare Documents…", glyph: "⇆", requiresDoc: true, run: (s) => s.compareDocuments() },
      { id: "cmd:preflight", label: "Preflight", shortLabel: "Pre", title: "Preflight…", glyph: "✓", requiresDoc: true, run: (s) => s.preflightDocument() },
    ],
  },
];

export function orderCommandToolGroups(order: readonly string[]): CommandToolbarGroup[] {
  if (!order.length) return [...COMMAND_TOOL_GROUPS];
  const byId = new Map(COMMAND_TOOL_GROUPS.map((g) => [g.id, g]));
  const out: CommandToolbarGroup[] = [];
  const seen = new Set<string>();
  for (const id of order) {
    const g = byId.get(id);
    if (g && !seen.has(id)) {
      seen.add(id);
      out.push(g);
    }
  }
  for (const g of COMMAND_TOOL_GROUPS) {
    if (!seen.has(g.id)) out.push(g);
  }
  return out;
}

export function isCommandToolGroupVisible(
  map: Readonly<Record<string, boolean>> | undefined,
  group: CommandToolbarGroup,
): boolean {
  if (map && Object.prototype.hasOwnProperty.call(map, group.id)) {
    return !!map[group.id];
  }
  return group.defaultVisible;
}
