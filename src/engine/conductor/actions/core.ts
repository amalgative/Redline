import { resolveDocId, currentPage } from "./shared";
import { z } from "zod";
import { conductor } from "../conductor";
import { useDocumentsStore } from "../../../state/documentsStore";
import { sceneOf, useSceneStore, type ToolId } from "../../../state/sceneStore";
import { useAppStore } from "../../../state/store";
import { docRegistry } from "../../documents/registry";
import { bus } from "../../../ipc/bus";
import { currentOutline } from "../../bookmarks/outlineState";

export function registerCoreActions(): void {
  // ── Reads ────────────────────────────────────────────────────────────────
  conductor.register({
    name: "app.listActions",
    title: "List actions",
    description: "List every conductor action (name, kind, description). Call this to discover what is available before planning a multi-step task.",
    kind: "read",
    params: z.object({}),
    handler: () => conductor.list(),
  });

  conductor.register({
    name: "doc.list",
    title: "List documents",
    description: "All open documents (id, name, path, page count, current page). Call this first whenever a request could mean more than one open document, or to get the docId every other action takes.",
    kind: "read",
    params: z.object({}),
    handler: () => {
      const s = useDocumentsStore.getState();
      return { activeDocId: s.activeDocId, documents: s.documents };
    },
  });

  conductor.register({
    name: "scene.get",
    title: "Get scene",
    description: "A document's full scene: markups, layers, selection, active layer. Call this when you need the whole picture at once — markups, layers and selection together — rather than one of markup.list or layer.list.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => sceneOf(useSceneStore.getState(), resolveDocId(docId)),
  });

  conductor.register({
    name: "markup.list",
    title: "List / filter markups",
    description:
      "Markups on a document, optionally filtered (FILTER_MARKUPS) by author, layer, type, page, or status. Call this to answer 'what is on this sheet', to count or summarise markups, or to find ids for markup.modify and markup.delete.",
    kind: "read",
    params: z.object({
      docId: z.string().optional(),
      author: z.string().optional(),
      layerId: z.string().optional(),
      type: z.string().optional(),
      page: z.number().int().nonnegative().optional(),
      status: z.string().optional(),
    }),
    handler: (p) => {
      const markups = sceneOf(useSceneStore.getState(), resolveDocId(p.docId)).markups;
      return markups.filter(
        (m) =>
          (p.author == null || m.author === p.author) &&
          (p.layerId == null || m.layerId === p.layerId) &&
          (p.type == null || m.type === p.type) &&
          (p.page == null || m.page === p.page) &&
          (p.status == null || (m.status ?? "") === p.status),
      );
    },
  });

  conductor.register({
    name: "layer.list",
    title: "List layers",
    description: "A document's layers and its active layer id. Call this before assigning or creating layers, and when the user asks what layers a drawing has.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => {
      const sc = sceneOf(useSceneStore.getState(), resolveDocId(docId));
      return { layers: sc.layers, activeLayerId: sc.activeLayerId };
    },
  });

  conductor.register({
    name: "view.get",
    title: "Get viewport",
    description: "The active viewport transform (scale, offsetX, offsetY) + current page. Call this when you need to know where the user is looking — which page, at what zoom — before navigating or describing something on screen.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => ({
      viewport: useAppStore.getState().viewport,
      currentPage: currentPage(resolveDocId(docId)),
    }),
  });

  conductor.register({
    name: "page.getText",
    title: "Get page text",
    description: "The plain-text content of a page (for search / Doc Explainer). Empty if scanned. Call this to read a page's words when you need the text itself rather than to find it; use search.text when the user is looking for something.",
    kind: "read",
    params: z.object({ docId: z.string().optional(), page: z.number().int().nonnegative().optional() }),
    handler: async ({ docId, page }) => {
      const id = resolveDocId(docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error("Document runtime not found.");
      return { text: await rt.renderer.getPageText(page ?? currentPage(id)) };
    },
  });

  conductor.register({
    name: "doc.getOutline",
    title: "Get bookmark outline",
    description:
      "The document's bookmark outline — titles, resolved page indices and nesting — or null when it has none. Call this to navigate a set by its own structure, or before adding a bookmark so a new one lands somewhere sensible. Paths used by bookmark.create and bookmark.move index into this tree: [0] is the first top-level bookmark, [0,2] its third child.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: async ({ docId }) => {
      // ⚠ `currentOutline`, NOT `renderer.getOutline()`. The renderer knows only
      // the file's ORIGINAL outline; `rt.outline` is the live tree once the
      // Bookmarks panel has edited anything. Reading the renderer returned the
      // pre-edit outline with no error and a perfectly plausible shape — this
      // action shipped with that bug.
      return (await currentOutline(resolveDocId(docId))) ?? null;
    },
  });

  // ── Mutations (through the command bus / stores) ──────────────────────────
  conductor.register({
    name: "tool.setActive",
    title: "Set active tool",
    description: "Set the app-global active tool (select, pan, zoom, textselect, or a markup tool). Call this when the user asks to switch tools, or to return to Select after an operation.",
    kind: "effect",
    params: z.object({ tool: z.string() }),
    handler: ({ tool }) => {
      useSceneStore.getState().setActiveTool(tool as ToolId);
      return { activeTool: useSceneStore.getState().activeTool };
    },
  });

  conductor.register({
    name: "view.navigate",
    title: "Navigate viewport",
    description: "NAVIGATE_VIEWPORT: go to a page (0-based) and/or set an absolute zoom level. Call this whenever the user should be shown something — after finding a search hit, a flag or a markup, so they are looking at what you are describing.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().nonnegative().optional(),
      zoom: z.number().positive().optional(),
    }),
    handler: ({ docId, page, zoom }) => {
      const id = resolveDocId(docId);
      if (page != null) useDocumentsStore.getState().setCurrentPage(id, page);
      if (zoom != null) bus.emit("view:setZoom", zoom);
      return { currentPage: currentPage(id) };
    },
  });
}
