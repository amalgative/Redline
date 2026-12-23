import type { ShellApi } from "./shell/ShellContext";
import { history } from "../engine/commands/history";
import { DeleteMarkupsCommand, ReorderMarkupsCommand } from "../engine/commands/markupCommands";
import { conductor } from "../engine/conductor/conductor";
import { reorderForZ } from "../engine/scene/markup";
import { bus } from "../ipc/bus";
import { useDocumentsStore } from "../state/documentsStore";
import { useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";

function runZOrder(op: "front" | "back"): void {
  const id = useDocumentsStore.getState().activeDocId;
  if (!id) return;
  const scene = useSceneStore.getState().scenes[id];
  if (!scene?.selection.length) return;
  let next = scene.markups;
  for (const mid of scene.selection) next = reorderForZ(next, mid, op);
  if (next !== scene.markups) {
    history.execute(new ReorderMarkupsCommand(id, scene.markups, next));
  }
}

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
  {
    id: "cmd-pages",
    label: "Page Organize",
    defaultVisible: false,
    items: [
      { id: "cmd:extractPages", label: "Extract Pages", shortLabel: "Ext", title: "Extract Pages…", glyph: "⤴", requiresDoc: true, run: (s) => s.extractPages() },
      { id: "cmd:replacePages", label: "Replace Pages", shortLabel: "Rep", title: "Replace Pages…", glyph: "⇄", requiresDoc: true, run: (s) => s.replacePages() },
      { id: "cmd:splitDoc", label: "Split Document", shortLabel: "Spl", title: "Split Document…", glyph: "⫿", requiresDoc: true, run: (s) => s.splitDocument() },
      { id: "cmd:numberPages", label: "Number Pages", shortLabel: "#", title: "Number Pages…", glyph: "#", requiresDoc: true, run: (s) => s.numberPages() },
      { id: "cmd:headersFooters", label: "Headers & Footers", shortLabel: "H/F", title: "Headers & Footers…", glyph: "⌸", requiresDoc: true, run: (s) => s.headersFooters() },
      { id: "cmd:watermark", label: "Watermark", shortLabel: "Wm", title: "Watermark…", glyph: "◩", requiresDoc: true, run: (s) => s.watermark() },
      { id: "cmd:pageSetupBtn", label: "Page Setup", shortLabel: "PS", title: "Page Setup / Normalize…", glyph: "▭", requiresDoc: true, run: (s) => s.pageSetup() },
    ],
  },
  {
    id: "cmd-align",
    label: "Align & Arrange",
    defaultVisible: false,
    items: [
      { id: "cmd:alignLeft", label: "Align Left", shortLabel: "AL", title: "Align Left (2+ selected)", glyph: "◧", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.align", { mode: "left" }) },
      { id: "cmd:alignCenter", label: "Align Center", shortLabel: "AC", title: "Align Center (2+ selected)", glyph: "◫", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.align", { mode: "centerX" }) },
      { id: "cmd:alignRight", label: "Align Right", shortLabel: "AR", title: "Align Right (2+ selected)", glyph: "◨", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.align", { mode: "right" }) },
      { id: "cmd:alignTop", label: "Align Top", shortLabel: "AT", title: "Align Top (2+ selected)", glyph: "⊤", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.align", { mode: "top" }) },
      { id: "cmd:alignMiddle", label: "Align Middle", shortLabel: "AM", title: "Align Middle (2+ selected)", glyph: "⊟", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.align", { mode: "centerY" }) },
      { id: "cmd:alignBottom", label: "Align Bottom", shortLabel: "AB", title: "Align Bottom (2+ selected)", glyph: "⊥", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.align", { mode: "bottom" }) },
      { id: "cmd:distH", label: "Distribute Horizontal", shortLabel: "DH", title: "Distribute Horizontally (3+ selected)", glyph: "⋮", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.distribute", { axis: "horizontal" }) },
      { id: "cmd:distV", label: "Distribute Vertical", shortLabel: "DV", title: "Distribute Vertically (3+ selected)", glyph: "⋯", requiresDoc: true, requiresSel: true, run: () => void conductor.dispatch("markup.distribute", { axis: "vertical" }) },
      { id: "cmd:zFront", label: "Bring to Front", shortLabel: "Fr", title: "Bring selected to Front", glyph: "⤒", requiresDoc: true, requiresSel: true, run: () => runZOrder("front") },
      { id: "cmd:zBack", label: "Send to Back", shortLabel: "Bk", title: "Send selected to Back", glyph: "⤓", requiresDoc: true, requiresSel: true, run: () => runZOrder("back") },
    ],
  },
  {
    id: "cmd-forms",
    label: "Forms & Signatures",
    defaultVisible: false,
    items: [
      { id: "cmd:formsPanel", label: "Forms Panel", shortLabel: "Frm", title: "Toggle Forms Panel", glyph: "▤", run: (s) => s.togglePanel("forms") },
      { id: "cmd:sigsPanel", label: "Signatures Panel", shortLabel: "Sig", title: "Toggle Signatures Panel", glyph: "✍", run: (s) => s.togglePanel("signatures") },
      { id: "cmd:collectForms", label: "Collect Form Data", shortLabel: "Col", title: "Collect Form Data…", glyph: "⊞", run: (s) => s.collectFormData() },
      { id: "cmd:reqSign", label: "Request Signatures", shortLabel: "Req", title: "Request Signatures…", glyph: "✉", requiresDoc: true, run: () => bus.emit("sigreq:open", {}) },
    ],
  },
  {
    id: "cmd-security",
    label: "Security & Redaction",
    defaultVisible: false,
    items: [
      { id: "cmd:redactTool", label: "Mark for Redaction", shortLabel: "Red", title: "Mark for Redaction tool", glyph: "■", requiresDoc: true, run: () => useSceneStore.getState().setActiveTool("redaction") },
      { id: "cmd:sanitize", label: "Sanitize Document", shortLabel: "San", title: "Sanitize Document…", glyph: "✕", requiresDoc: true, run: (s) => s.sanitizeDocument() },
      { id: "cmd:security", label: "Document Security", shortLabel: "Sec", title: "Encrypt / Document Security…", glyph: "🔒", requiresDoc: true, run: (s) => s.security() },
      { id: "cmd:reduce", label: "Reduce File Size", shortLabel: "Opt", title: "Reduce File Size…", glyph: "⇣", requiresDoc: true, run: (s) => s.optimizeDocument("reduce") },
      { id: "cmd:pdfa", label: "Save PDF/A", shortLabel: "A", title: "Save a Copy as PDF/A…", glyph: "A", requiresDoc: true, run: (s) => s.saveCopyPdfA() },
      { id: "cmd:a11y", label: "Accessibility", shortLabel: "A11y", title: "Accessibility Check…", glyph: "♿", requiresDoc: true, run: (s) => s.accessibilityDocument() },
    ],
  },
  {
    id: "cmd-takeoff",
    label: "Takeoff & Precision",
    defaultVisible: false,
    items: [
      { id: "cmd:calibrate", label: "Calibrate Scale", shortLabel: "Cal", title: "Calibrate Page Scale (two points)", glyph: "📐", requiresDoc: true, run: () => useSceneStore.getState().setActiveTool("setscale") },
      { id: "cmd:placeLegend", label: "Place Dynamic Legend", shortLabel: "Leg", title: "Place Dynamic Legend on sheet", glyph: "▦", requiresDoc: true, run: () => bus.emit("legend:place", { scope: "page" }) },
      {
        id: "cmd:ortho",
        label: "Toggle Ortho",
        shortLabel: "Ort",
        title: "Toggle Ortho lock (F8)",
        glyph: "∟",
        run: () =>
          useSettingsStore.getState().update((st) => ({
            ...st,
            sketchToScale: { ...st.sketchToScale, ortho: !st.sketchToScale.ortho },
          })),
      },
      {
        id: "cmd:polar",
        label: "Toggle Polar",
        shortLabel: "Pol",
        title: "Toggle Polar tracking (F10)",
        glyph: "∠",
        run: () =>
          useSettingsStore.getState().update((st) => ({
            ...st,
            sketchToScale: { ...st.sketchToScale, polarTracking: !st.sketchToScale.polarTracking },
          })),
      },
      {
        id: "cmd:otrack",
        label: "Toggle OTRACK",
        shortLabel: "OTr",
        title: "Toggle Ortho Track (F11)",
        glyph: "┼",
        run: () =>
          useSettingsStore.getState().update((st) => ({
            ...st,
            sketchToScale: { ...st.sketchToScale, objectTracking: !st.sketchToScale.objectTracking },
          })),
      },
      { id: "cmd:summary", label: "Markups Summary", shortLabel: "Sum", title: "Markups & Takeoff Summary…", glyph: "Σ", requiresDoc: true, run: (s) => s.markupSummary() },
      { id: "cmd:qtyLink", label: "Quantity Link", shortLabel: "Qty", title: "Quantity Link (.xlsx / Sequence)…", glyph: "⛓", requiresDoc: true, run: (s) => s.openQuantityLink() },
    ],
  },
  {
    id: "cmd-collab",
    label: "Collaboration & Suite",
    defaultVisible: false,
    items: [
      { id: "cmd:collabPanel", label: "Collaboration", shortLabel: "Col", title: "Toggle Collaboration Panel", glyph: "👥", run: (s) => s.togglePanel("collaboration") },
      { id: "cmd:model3dPanel", label: "3D Model", shortLabel: "3D", title: "Toggle 3D Model Panel", glyph: "⬡", run: (s) => s.togglePanel("3d-model") },
      { id: "cmd:setsPanel", label: "Sets Panel", shortLabel: "Set", title: "Toggle Sets Panel", glyph: "◫", run: (s) => s.togglePanel("sets") },
      { id: "cmd:schedules", label: "Extract Schedules", shortLabel: "Sch", title: "Extract Schedules / Tables…", glyph: "⊞", requiresDoc: true, run: (s) => s.extractSchedules() },
      { id: "cmd:exportXlsx", label: "Export XLSX", shortLabel: "XLS", title: "Export Markups as Spreadsheet (.xlsx)", glyph: "X", requiresDoc: true, run: (s) => s.exportMarkups("xlsx") },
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
