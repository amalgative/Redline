import { useEffect, useMemo, useRef, useState } from "react";
import { docRegistry } from "../engine/documents/registry";
import { displayShortcutForTool, toolChords } from "../engine/input/keymap";
import type { OutlineNode } from "../engine/render/PdfRenderer";
import { selectionBoundsOnPage } from "../engine/scene/nudge";
import { toggleSnap } from "../engine/settings/snapToggle";
import { canRedoActive, canUndoActive, redoActive, undoActive } from "../engine/commands/undoRouting";
import { revealOnPage } from "../engine/viewport/revealOnPage";
import { SYNC_MODES, toggleSyncMode } from "../engine/viewport/viewSync";
import { hasTauri, pickSaveAnyFile, writeFileBytes } from "../ipc/commands";
import { conductor } from "../engine/conductor/conductor";
import { usePwaStore } from "../state/pwaStore";
import { useAppStore } from "../state/store";
import { bus } from "../ipc/bus";
import { useDocumentsStore } from "../state/documentsStore";
import { useLayoutStore } from "../state/layoutStore";
import { resolvePageLabel } from "../state/pageModelStore";
import { LOOKING_TOOLS, useReadOnlyStore } from "../state/readOnlyStore";
import { useRecentFilesStore } from "../state/recentFilesStore";
import { EMPTY_SCENE, useSceneStore, type ToolId } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";
import {
  filterCommands,
  nextSelectionIndex,
  parsePageJumpQuery,
  recordRecentCommand,
  type PaletteCommand,
} from "./commandPaletteModel";
import { ACTIVITY_PANELS, isPanelEnabled, isPanelVisible } from "./panels/activityPanels";
import { setSheetDisplay } from "./SheetDisplaySelect";
import { startReadAloud, toggleReadingOrderOverlay } from "../engine/a11y/speechController";
import { useShell, type PanelId } from "./shell/ShellContext";
import { LAYOUT_PRESETS } from "./shell/layouts";
import { TOOL_GROUPS, isEnabled } from "./toolList";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

const MOD = navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl";
let recentCommandIds: string[] = [];

function flattenOutline(
  nodes: readonly OutlineNode[],
  prefix = "",
  out: { title: string; breadcrumb: string; pageIndex: number }[] = [],
  limit = 100,
): { title: string; breadcrumb: string; pageIndex: number }[] {
  for (const n of nodes) {
    if (out.length >= limit) break;
    const breadcrumb = prefix ? `${prefix} ▸ ${n.title}` : n.title;
    if (n.pageIndex !== null) {
      out.push({ title: n.title, breadcrumb, pageIndex: n.pageIndex });
    }
    if (n.children.length && out.length < limit) {
      flattenOutline(n.children, breadcrumb, out, limit);
    }
  }
  return out;
}

export function CommandPaletteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const shell = useShell();
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const documents = useDocumentsStore((s) => s.documents);
  const activeDoc = documents.find((d) => d.id === activeDocId) ?? null;
  const recentFiles = useRecentFilesStore((s) => s.recent);
  const readOnly = useReadOnlyStore((s) => (activeDocId ? s.docs[activeDocId]?.message : undefined));
  const selectionCount = useSceneStore(
    (s) => (activeDocId ? s.scenes[activeDocId] : undefined)?.selection.length ?? 0,
  );
  const settings = useSettingsStore((s) => s.settings);
  const hasDoc = !!activeDocId;
  const desktop = hasTauri();

  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRowRef = useRef<HTMLButtonElement>(null);

  useModalEscape(open, onClose);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    const t = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(t);
  }, [open]);

  const pageLabels = useMemo(() => {
    if (!open || !activeDoc) return undefined;
    const rt = docRegistry.get(activeDoc.id);
    return Array.from({ length: activeDoc.pageCount }, (_, i) =>
      resolvePageLabel(activeDoc.id, i, rt?.pageLabels),
    );
  }, [open, activeDoc]);

  const commands = useMemo<PaletteCommand[]>(() => {
    if (!open) return [];
    const baseChords = toolChords();
    const out: PaletteCommand[] = [];

    // 1. Tools (showing customized shortcuts + extra bindings)
    for (const grp of TOOL_GROUPS) {
      for (const tool of grp.tools) {
        if (!isEnabled(tool)) continue;
        const allowedWhileReadOnly = LOOKING_TOOLS.has(tool.id as ToolId);
        const disabled = !hasDoc || (!!readOnly && !allowedWhileReadOnly);
        const disabledReason = !hasDoc
          ? "Open a document first"
          : readOnly && !allowedWhileReadOnly
            ? readOnly
            : undefined;
        out.push({
          id: `tool:${tool.id}`,
          label: tool.label,
          category: "Tool",
          keywords: [grp.label, tool.id, ...(tool.hint ? [tool.hint] : [])],
          shortcut: displayShortcutForTool(tool.id, baseChords, settings.shortcuts, settings.extraShortcuts),
          disabled,
          disabledReason,
          run: () => useSceneStore.getState().setActiveTool(tool.id as ToolId),
        });
      }
    }

    // 2. Panels
    out.push({
      id: "panel:markups-list",
      label: "Markups List",
      category: "Panel",
      keywords: ["annotations", "comments", "bottom sheet", "table"],
      run: () => useLayoutStore.getState().toggleMarkups(),
    });
    for (const p of ACTIVITY_PANELS) {
      if (!isPanelVisible(p) || !isPanelEnabled(p)) continue;
      const isOpen = shell.isPanelOpen(p.id as PanelId);
      out.push({
        id: `panel:${p.id}`,
        label: p.label,
        category: "Panel",
        keywords: ["panel", "sidebar", isOpen ? "close hide" : "open show"],
        run: () => shell.togglePanel(p.id as PanelId),
      });
    }

    // 3. Navigate (open documents & bookmarks)
    for (const d of documents) {
      if (d.id === activeDocId) continue;
      out.push({
        id: `nav:doc:${d.id}`,
        label: `Switch to ${d.name} (p.${d.currentPage + 1}/${d.pageCount})`,
        category: "Navigate",
        keywords: ["tab", "switch", "document", "window", d.name],
        run: () => bus.emit("document:focus", { docId: d.id }),
      });
    }
    if (activeDocId) {
      const outline = docRegistry.get(activeDocId)?.outline ?? [];
      for (const b of flattenOutline(outline)) {
        out.push({
          id: `nav:bm:${b.pageIndex}:${b.breadcrumb}`,
          label: b.breadcrumb,
          category: "Navigate",
          keywords: ["bookmark", "section", `page ${b.pageIndex + 1}`],
          run: () => useDocumentsStore.getState().setCurrentPage(activeDocId, b.pageIndex),
        });
      }
    }

    // 4. File
    const noDocReason = "Open a document first";
    out.push(
      { id: "file:new", label: "New PDF…", category: "File", shortcut: `${MOD}+N`, run: shell.newPdf },
      { id: "help:shortcuts", label: "Keyboard Shortcuts Reference…", category: "View", keywords: ["cheatsheet", "keys", "hotkeys"], run: () => bus.emit("ui:openShortcuts", undefined) },
      { id: "settings:language", label: "Change Interface Language…", category: "File", keywords: ["i18n", "locale", "translation", "spanish", "french", "german"], run: () => shell.openSettings({ group: "General", sub: "General" }) },
      { id: "file:template", label: "New from Template…", category: "File", run: shell.newFromTemplate },
      {
        id: "file:create-from-file",
        label: "Create PDF from Files…",
        category: "File",
        keywords: ["import", "convert", "image", "png", "jpeg", "webp", "text", "markdown", "html", "csv"],
        run: shell.createFromFiles,
      },
      { id: "file:open", label: "Open…", category: "File", shortcut: `${MOD}+O`, run: shell.openDocument },
      { id: "file:combine", label: "Combine PDFs…", category: "File", shortcut: `${MOD}+Shift+M`, keywords: ["merge", "staple"], run: shell.combineDocuments },
      { id: "file:save", label: "Save", category: "File", shortcut: `${MOD}+S`, disabled: !hasDoc, disabledReason: noDocReason, run: shell.saveDocument },
      { id: "file:save-as", label: "Save As…", category: "File", shortcut: `${MOD}+Shift+S`, disabled: !hasDoc, disabledReason: noDocReason, run: shell.saveDocumentAs },
      { id: "file:pdfa", label: "Save a Copy as PDF/A…", category: "File", keywords: ["archive", "pdf/a"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.saveCopyPdfA },
      { id: "file:export-png", label: "Export as PNG…", category: "File", keywords: ["image", "raster"], disabled: !hasDoc, disabledReason: noDocReason, run: () => shell.exportAs("png") },
      { id: "file:export-jpg", label: "Export as JPEG…", category: "File", keywords: ["image", "photo"], disabled: !hasDoc, disabledReason: noDocReason, run: () => shell.exportAs("jpg") },
      { id: "file:export-docx", label: "Export as Document (.docx)…", category: "File", keywords: ["docx", "document", "text"], disabled: !hasDoc, disabledReason: noDocReason, run: () => shell.exportAs("docx") },
      { id: "file:export-pptx", label: "Export as Presentation (.pptx)…", category: "File", keywords: ["pptx", "slides", "deck"], disabled: !hasDoc, disabledReason: noDocReason, run: () => shell.exportAs("pptx") },
      { id: "file:export-xlsx", label: "Export as Spreadsheet (.xlsx)…", category: "File", keywords: ["xlsx", "spreadsheet", "takeoff", "workbook"], disabled: !hasDoc, disabledReason: noDocReason, run: () => shell.exportAs("xlsx") },
      { id: "file:quantity-link", label: "Quantity Link (.xlsx / Sequence / .amqty)…", category: "File", keywords: ["quantity", "link", "xlsx", "sequence", "amqty", "record", "draft", "takeoff", "workbook", "cells"], run: shell.openQuantityLink },
      {
        id: "file:export-amqty",
        label: t("rec.exportAmqty"),
        category: "File",
        keywords: ["amqty", "quantity", "takeoff", "record", "draft", "sov", "export"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () => {
          void (async () => {
            const res = await conductor.dispatch("export.quantityLinksAmqty", { docId: activeDocId ?? undefined });
            if (!res.ok) {
              useAppStore.getState().setError(res.error);
              return;
            }
            const data = res.result as { count: number; json: string };
            if (data.count === 0) {
              useAppStore.getState().setNotice("No takeoff quantities found to export.");
              return;
            }
            const docName = useDocumentsStore.getState().getActive()?.name ?? "takeoff.pdf";
            const fileName = `${docName.replace(/\.pdf$/i, "")}.amqty`;
            const bytes = new TextEncoder().encode(data.json);
            if (hasTauri()) {
              const target = await pickSaveAnyFile(fileName);
              if (!target) return;
              await writeFileBytes(target, bytes, "application/json");
            } else {
              const blob = new Blob([bytes], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = fileName;
              a.click();
              URL.revokeObjectURL(url);
            }
            useAppStore.getState().setNotice(`Exported ${data.count} takeoff quantit${data.count === 1 ? "y" : "ies"} to ${fileName}.`);
          })();
        },
      },
      {
        id: "record:promote-selection",
        label: `${t("rec.promoteIssue")} (.json)…`,
        category: "File",
        keywords: ["record", "issue", "promote", "anchor", "punch", "rfi", "export"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () => {
          void (async () => {
            const res = await conductor.dispatch("record.promoteSelection", { docId: activeDocId ?? undefined });
            if (!res.ok) {
              useAppStore.getState().setError(res.error);
              return;
            }
            const data = res.result as { count: number; json: string };
            const docName = useDocumentsStore.getState().getActive()?.name ?? "document.pdf";
            const fileName = `${docName.replace(/\.pdf$/i, "")}.record-issues.json`;
            const bytes = new TextEncoder().encode(data.json);
            if (hasTauri()) {
              const target = await pickSaveAnyFile(fileName);
              if (!target) return;
              await writeFileBytes(target, bytes, "application/json");
            } else {
              const blob = new Blob([bytes], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = fileName;
              a.click();
              URL.revokeObjectURL(url);
            }
            useAppStore.getState().setNotice(`Exported ${data.count} Record issue${data.count === 1 ? "" : "s"} to ${fileName}.`);
          })();
        },
      },
      {
        id: "sequence:send",
        label: "Send to Sequence…",
        category: "File",
        keywords: ["sequence", "task", "schedule", "punch", "gantt", "mcp"],
        run: () =>
          bus.emit("sequence:sendOpen", {
            title: useDocumentsStore.getState().getActive()?.name ?? "Redline Review Task",
          }),
      },
      {
        id: "sequence:pull-schedule",
        label: "Pull Live Sequence Schedule to PDF…",
        category: "Panel",
        keywords: ["sequence", "schedule", "gantt", "pdf", "mcp", "collaboration"],
        run: () => bus.emit("panel:open", { id: "collaboration" }),
      },
      { id: "file:export-txt", label: "Export as Text…", category: "File", disabled: !hasDoc, disabledReason: noDocReason, run: () => shell.exportAs("txt") },
      { id: "file:print", label: "Print…", category: "File", keywords: ["printer", "pdf", "paper", "grayscale"], shortcut: `${MOD}+P`, disabled: !hasDoc, disabledReason: noDocReason, run: shell.printDocument },
    );

    // 5. Edit
    out.push(
      { id: "edit:undo", label: "Undo", category: "Edit", shortcut: `${MOD}+Z`, disabled: !canUndoActive(), disabledReason: "Nothing to undo", run: undoActive },
      { id: "edit:redo", label: "Redo", category: "Edit", shortcut: `${MOD}+Shift+Z`, disabled: !canRedoActive(), disabledReason: "Nothing to redo", run: redoActive },
      {
        id: "edit:find",
        label: "Find in Document",
        category: "Edit",
        shortcut: `${MOD}+F`,
        keywords: ["search", "text"],
        run: () => {
          if (!shell.isPanelOpen("search")) shell.togglePanel("search");
        },
      },
      { id: "edit:spell", label: "Check Spelling…", category: "Edit", disabled: !hasDoc, disabledReason: noDocReason, run: shell.checkSpelling },
      { id: "edit:erase-content", label: "Erase Content", category: "Edit", keywords: ["pdf content", "erase", "remove"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.eraseContent },
      { id: "edit:edit-text", label: "Edit PDF Text", category: "Edit", keywords: ["pdf content", "text"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.editText },
      { id: "edit:edit-paragraph", label: "Edit PDF Paragraph", category: "Edit", keywords: ["pdf content", "reflow"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.editParagraph },
      { id: "edit:edit-images", label: "Edit PDF Images", category: "Edit", keywords: ["pdf content", "image", "raster", "picture", "replace", "resize"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.editImages },
      { id: "edit:edit-vectors", label: "Edit PDF Vectors", category: "Edit", keywords: ["pdf content", "vector", "path", "stroke", "fill", "line"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.editVectors },
      { id: "edit:insert-image", label: "Insert PDF Image…", category: "Edit", keywords: ["pdf content", "image", "embed", "photo", "logo"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.insertPdfImage },
      { id: "edit:settings", label: "Settings…", category: "Edit", shortcut: `${MOD}+,`, keywords: ["preferences", "shortcuts", "theme"], run: shell.openSettings },
    );

    // 6. View
    out.push(
      { id: "view:zoom-in", label: "Zoom In", category: "View", shortcut: `${MOD}+=`, disabled: !hasDoc, disabledReason: noDocReason, run: () => bus.emit("view:command", "zoomIn") },
      { id: "view:zoom-out", label: "Zoom Out", category: "View", shortcut: `${MOD}+-`, disabled: !hasDoc, disabledReason: noDocReason, run: () => bus.emit("view:command", "zoomOut") },
      { id: "view:fit", label: "Fit Page", category: "View", shortcut: `${MOD}+0`, disabled: !hasDoc, disabledReason: noDocReason, run: () => bus.emit("view:command", "fit") },
      { id: "view:fit-width", label: "Fit Width", category: "View", disabled: !hasDoc, disabledReason: noDocReason, run: () => bus.emit("view:command", "fitWidth") },
      { id: "view:actual", label: "Actual Size (100%)", category: "View", disabled: !hasDoc, disabledReason: noDocReason, run: () => bus.emit("view:command", "actualSize") },
      {
        id: "view:zoom-selection",
        label: "Zoom to Selection",
        category: "View",
        keywords: ["frame", "focus", "markup"],
        disabled: !hasDoc || selectionCount === 0,
        disabledReason: !hasDoc ? noDocReason : "Select a markup first",
        run: () => {
          if (!activeDocId) return;
          const sc = useSceneStore.getState().scenes[activeDocId] ?? EMPTY_SCENE;
          const target = selectionBoundsOnPage(sc.markups, sc.selection);
          if (target) revealOnPage({ docId: activeDocId, page: target.page, rect: target.rect, mode: "fit" });
        },
      },
      {
        id: "view:rulers",
        label: "Toggle Rulers",
        category: "View",
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, showRulers: !s.behavior.showRulers } })),
      },
      {
        id: "view:grid",
        label: "Toggle Grid",
        category: "View",
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, showGrid: !s.behavior.showGrid } })),
      },
      {
        id: "view:crosshair",
        label: "Toggle Crosshair",
        category: "View",
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, showCrosshair: !s.behavior.showCrosshair } })),
      },
      {
        id: "view:field-bar",
        label: "Toggle Field Quick Bar",
        category: "View",
        keywords: ["tablet", "touch", "stylus", "field"],
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, fieldMode: !s.behavior.fieldMode } })),
      },
      {
        id: "view:reading-order",
        label: "Toggle Reading Order Overlay",
        category: "View",
        keywords: ["accessibility", "tts", "blocks", "reading order"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () => {
          const doc = useDocumentsStore.getState().getActive();
          if (doc) toggleReadingOrderOverlay(doc.id, doc.currentPage);
        },
      },
      {
        id: "view:read-out-loud",
        label: "Read Out Loud (Current Page)",
        category: "View",
        keywords: ["accessibility", "tts", "speak", "speech", "voice", "read aloud"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () => {
          const doc = useDocumentsStore.getState().getActive();
          if (doc) void startReadAloud(doc.id, doc.currentPage, "page");
        },
      },
      {
        id: "view:snap",
        label: "Toggle Snapping",
        category: "View",
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, ...toggleSnap(s.behavior) } })),
      },
      { id: "view:sheet-normal", label: "Sheet Display: Normal", category: "View", keywords: ["dim", "invert"], run: () => setSheetDisplay("normal") },
      { id: "view:sheet-dim50", label: "Sheet Display: Dim 50%", category: "View", keywords: ["glare"], run: () => setSheetDisplay("dim50") },
      { id: "view:sheet-invert", label: "Sheet Display: Invert Sheet", category: "View", keywords: ["dark"], run: () => setSheetDisplay("invert") },
      {
        id: "view:preview-none",
        label: "Output Preview: Off (Document Colour)",
        category: "View",
        keywords: ["print", "production", "color", "proof"],
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, outputPreview: "none" } })),
      },
      {
        id: "view:preview-grayscale",
        label: "Output Preview: Grayscale Proof",
        category: "View",
        keywords: ["print", "production", "mono", "black"],
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, outputPreview: "grayscale" } })),
      },
      {
        id: "view:preview-cmyk",
        label: "Output Preview: CMYK Soft Proof",
        category: "View",
        keywords: ["print", "production", "cmyk", "proof"],
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, outputPreview: "cmyk-soft" } })),
      },
      {
        id: "view:preview-contrast",
        label: "Output Preview: High-Contrast Black",
        category: "View",
        keywords: ["print", "production", "contrast"],
        run: () => useSettingsStore.getState().update((s) => ({ ...s, behavior: { ...s.behavior, outputPreview: "high-contrast" } })),
      },
      { id: "view:new-view", label: "New View", category: "View", keywords: ["split", "pane"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.newView },
      {
        id: "view:mode-single",
        label: "View: Single Page",
        category: "View",
        keywords: ["page", "layout", "1-up"],
        run: () =>
          useSettingsStore.getState().update((s) => ({
            ...s,
            behavior: { ...s.behavior, pageViewMode: "single", pageSideBySide: false },
          })),
      },
      {
        id: "view:mode-continuous",
        label: "View: Scroll Through Pages (Continuous)",
        category: "View",
        keywords: ["continuous", "scroll", "stack"],
        run: () =>
          useSettingsStore.getState().update((s) => ({
            ...s,
            behavior: { ...s.behavior, pageViewMode: "continuous", pageSideBySide: false },
          })),
      },
      {
        id: "view:mode-sidebyside",
        label: "View: Side-by-Side",
        category: "View",
        keywords: ["spread", "two-up", "facing"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () =>
          useSettingsStore.getState().update((s) => ({
            ...s,
            behavior: { ...s.behavior, pageViewMode: "single", pageSideBySide: true },
          })),
      },
      {
        id: "view:mode-continuous-sidebyside",
        label: "View: Continuous Side-by-Side",
        category: "View",
        keywords: ["continuous", "spread", "two-up", "scroll"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () =>
          useSettingsStore.getState().update((s) => ({
            ...s,
            behavior: { ...s.behavior, pageViewMode: "continuous", pageSideBySide: true },
          })),
      },
      ...SYNC_MODES.map((m): PaletteCommand => ({
        id: `view:sync-${m.mode}`,
        label: `View: ${m.label}`,
        category: "View",
        keywords: ["sync", "split", "pan", "zoom"],
        disabled: !hasDoc || shell.paneCount() < 2,
        disabledReason: !hasDoc ? noDocReason : "Open a split view first",
        run: () =>
          useSettingsStore.getState().update((s) => ({
            ...s,
            behavior: { ...s.behavior, viewSync: toggleSyncMode(s.behavior.viewSync, m.mode) },
          })),
      })),
      ...LAYOUT_PRESETS.map((p): PaletteCommand => ({
        id: `view:layout-${p.id}`,
        label: `Layout: ${p.label}`,
        category: "View",
        keywords: ["split", "grid", "tiles"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () => shell.applyLayout(p),
      })),
    );

    if (desktop) {
      out.push({
        id: "window:popout",
        label: "Pop Out Tab to New Window",
        category: "View",
        keywords: ["detach", "monitor", "window", "tab"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () => shell.popOutTab(),
      });
      if (shell.isPopoutWindow) {
        out.push(
          {
            id: "window:reattach",
            label: "Move Tab to Main Window",
            category: "View",
            keywords: ["dock", "attach", "window", "tab"],
            disabled: !hasDoc,
            disabledReason: noDocReason,
            run: () => shell.reattachTab(),
          },
          {
            id: "window:focus-main",
            label: "Focus Main Window",
            category: "View",
            keywords: ["main", "window"],
            run: () => shell.focusMainWindow(),
          },
        );
      }
    }

    // 7. Document
    out.push(
      { id: "doc:setup", label: "Page Setup…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.pageSetup },
      { id: "doc:extract", label: "Extract Pages…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.extractPages },
      { id: "doc:split", label: "Split Document…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.splitDocument },
      { id: "doc:replace", label: "Replace Pages…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.replacePages },
      { id: "doc:number", label: "Number Pages…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.numberPages },
      { id: "doc:labels", label: "Create Page Labels…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.createPageLabels },
      { id: "doc:headers", label: "Headers & Footers…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.headersFooters },
      { id: "doc:watermark", label: "Watermark…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.watermark },
      { id: "doc:flatten", label: "Flatten Markups…", category: "Document", disabled: !hasDoc, disabledReason: noDocReason, run: shell.flattenMarkups },
      { id: "doc:compare", label: "Compare Documents…", category: "Document", keywords: ["diff", "cloud"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.compareDocuments },
      { id: "doc:overlay", label: "Overlay Pages…", category: "Document", keywords: ["layers", "stack"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.overlayPages },
      { id: "doc:ocr", label: "Recognize Text (OCR)…", category: "Document", keywords: ["scan", "tesseract", "searchable"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.recogniseText },
      { id: "doc:skew", label: "Check Scan Skew…", category: "Document", keywords: ["ocr", "angle"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.checkScanSkew },
      { id: "doc:straighten", label: "Straighten Scanned Pages…", category: "Document", keywords: ["deskew", "despeckle"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.straightenScans },
      { id: "doc:reduce", label: "Reduce File Size…", category: "Document", keywords: ["optimize", "compress"], disabled: !hasDoc, disabledReason: noDocReason, run: () => shell.optimizeDocument("reduce") },
      { id: "doc:repair", label: "Repair PDF…", category: "Document", keywords: ["optimize", "rebuild"], disabled: !hasDoc, disabledReason: noDocReason, run: () => shell.optimizeDocument("repair") },
      { id: "doc:sanitize", label: "Sanitize Document…", category: "Document", keywords: ["metadata", "hidden", "strip", "privacy", "clean"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.sanitizeDocument },
      { id: "doc:preflight", label: "Preflight…", category: "Document", keywords: ["pdf/a", "pdf/x", "pdf/ua"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.preflightDocument },
      { id: "doc:a11y", label: "Accessibility…", category: "Document", keywords: ["language", "title", "tags"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.accessibilityDocument },
      { id: "doc:tagged", label: "Save a Tagged Copy…", category: "Document", keywords: ["accessibility", "pdf/ua"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.saveTaggedCopy },
      { id: "doc:security", label: "Security…", category: "Document", keywords: ["password", "encrypt", "permissions"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.security },
      { id: "batch:security", label: "Batch Security…", category: "Document", keywords: ["batch", "password", "encrypt", "permissions"], run: () => shell.batch("security") },
      { id: "automate:scripts", label: "Script Manager…", category: "Document", keywords: ["macro", "record", "script", "automation"], run: shell.scriptManager },
      { id: "automate:hotfolders", label: "Hot Folders…", category: "Document", keywords: ["watch", "daemon", "automation", "folder"], run: shell.hotFolders },
      {
        id: "automate:collect-form-data",
        label: "Collect Form Data…",
        category: "Document",
        keywords: ["form", "responses", "export", "csv", "json", "xfdf"],
        run: shell.collectFormData,
      },
      {
        id: "automate:submittal",
        label: "Build Submittal Package…",
        category: "Document",
        keywords: ["submittal", "package", "toc", "bookmarks", "cover", "combine"],
        run: () => bus.emit("submittal:open", undefined),
      },
      {
        id: "doc:titleblock-wizard",
        label: "Title-Block Sheet Naming Wizard…",
        category: "Document",
        keywords: ["title block", "page labels", "ocr", "sheet number", "bookmarks", "discipline"],
        disabled: !hasDoc,
        disabledReason: noDocReason,
        run: () => bus.emit("titleblockWizard:open", undefined),
      },
      { id: "doc:summary", label: "Markups Summary…", category: "Document", keywords: ["report", "pdf"], disabled: !hasDoc, disabledReason: noDocReason, run: shell.markupSummary },
      { id: "doc:fillSign", label: "Fill & Sign (E-Signature)…", category: "Document", keywords: ["signature", "e-sign", "stamp"], run: () => bus.emit("panel:open", { id: "signatures" }) },
      { id: "doc:sign", label: "Sign Document…", category: "Document", keywords: ["digital id", "signature"], disabled: !hasDoc, disabledReason: noDocReason, run: () => bus.emit("sign:open", {}) },
      { id: "doc:request-signatures", label: "Request Signatures…", category: "Document", keywords: ["envelope", "multi-signer", "signature", "audit"], disabled: !hasDoc, disabledReason: noDocReason, run: () => bus.emit("sigreq:open", {}) },
      { id: "doc:ids", label: "Manage Digital IDs…", category: "Document", keywords: ["certificates", "signature"], run: () => bus.emit("digitalIds:manage", {}) },
      ...(!desktop && !usePwaStore.getState().installed
        ? [
            {
              id: "app:install-pwa",
              label: "Install Web App (PWA)…",
              category: "File" as const,
              keywords: ["pwa", "install", "desktop app", "offline", "standalone"],
              run: () => {
                if (usePwaStore.getState().canInstall) void usePwaStore.getState().promptInstall();
                else
                  useAppStore
                    .getState()
                    .setNotice("Use the install icon in your browser's address bar or browser menu to install Amalgative Redline.");
              },
            },
          ]
        : []),
    );

    // 8. Recent files
    for (const r of recentFiles) {
      out.push({
        id: `recent:${r.path}`,
        label: `Open ${r.name}`,
        category: "Recent",
        keywords: ["recent", "file", r.path],
        run: () => shell.openRecent(r.path),
      });
    }

    return out;
  }, [
    open,
    hasDoc,
    activeDocId,
    documents,
    recentFiles,
    readOnly,
    selectionCount,
    desktop,
    settings.shortcuts,
    settings.extraShortcuts,
    shell,
  ]);

  const filtered = useMemo(() => {
    const base = filterCommands(commands, query, 60, recentCommandIds);
    if (!activeDoc) return base;
    const jump = parsePageJumpQuery(query, activeDoc.pageCount, pageLabels);
    if (!jump) return base;
    const jumpCmd: PaletteCommand = {
      id: `nav:page:${jump.page}`,
      label: `Go to ${jump.label}`,
      category: "Navigate",
      run: () => useDocumentsStore.getState().setCurrentPage(activeDoc.id, jump.page),
    };
    return [jumpCmd, ...base.slice(0, 59)];
  }, [commands, query, activeDoc, pageLabels]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    activeRowRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  if (!open) return null;

  const execute = (cmd: PaletteCommand | undefined) => {
    if (!cmd || cmd.disabled) return;
    if (!cmd.id.startsWith("nav:page:")) {
      recentCommandIds = recordRecentCommand(recentCommandIds, cmd.id);
    }
    onClose();
    cmd.run();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label={t("palette.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{t("palette.title")}</strong>
          <span className="spacer" />
          <span className="hint">
            {filtered.length} {filtered.length === 1 ? "command" : "commands"}
          </span>
        </header>
        <div className="modal-body">
          <div className="act-reorder" style={{ width: "100%", marginBottom: 8 }}>
            <input
              ref={inputRef}
              type="text"
              className="pnl-input"
              placeholder={t("palette.placeholder")}
              aria-label={t("palette.title")}
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (query) setQuery("");
                  else onClose();
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActiveIndex((i) => nextSelectionIndex(i, 1, filtered.length));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActiveIndex((i) => nextSelectionIndex(i, -1, filtered.length));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  execute(filtered[activeIndex]);
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="tool"
                aria-label="Clear command search"
                onClick={() => {
                  setQuery("");
                  inputRef.current?.focus();
                }}
              >
                ✕
              </button>
            )}
          </div>

          <div
            role="listbox"
            aria-label="Matching commands"
            style={{ maxHeight: 340, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2 }}
          >
            {filtered.length === 0 ? (
              <p className="hint">No commands match “{query.trim()}”.</p>
            ) : (
              filtered.map((cmd, idx) => {
                const selected = idx === activeIndex;
                const isRecent = !query.trim() && recentCommandIds.includes(cmd.id);
                return (
                  <button
                    key={cmd.id}
                    ref={selected ? activeRowRef : undefined}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={cmd.disabled}
                    title={cmd.disabled ? cmd.disabledReason : cmd.label}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => execute(cmd)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      width: "100%",
                      textAlign: "start",
                      padding: "6px 8px",
                      border: "none",
                      borderRadius: 4,
                      background: selected ? "rgba(255, 255, 255, 0.1)" : "transparent",
                      color: cmd.disabled ? "var(--muted, #888)" : "inherit",
                      cursor: cmd.disabled ? "not-allowed" : "pointer",
                      opacity: cmd.disabled ? 0.6 : 1,
                    }}
                  >
                    <span className="hint" style={{ minWidth: 68 }}>
                      {isRecent ? "Recent" : cmd.category}
                    </span>
                    <span style={{ flex: 1 }}>
                      {cmd.label}
                      {cmd.disabled && cmd.disabledReason ? (
                        <span className="hint"> — {cmd.disabledReason}</span>
                      ) : null}
                    </span>
                    {cmd.shortcut && <span className="menu-shortcut">{cmd.shortcut}</span>}
                  </button>
                );
              })
            )}
          </div>
          <p className="hint" style={{ marginTop: 8, marginBottom: 0 }}>
            ↑↓ navigate · Enter run · :page or :label jump · Esc clear or close
          </p>
        </div>
      </div>
    </div>
  );
}
