import { resolveDocId } from "./shared";
import { z } from "zod";
import { conductor } from "../conductor";
import { docRegistry } from "../../documents/registry";
import { useDocumentsStore } from "../../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../../state/sceneStore";
import { useSettingsStore } from "../../../state/settingsStore";
import { history } from "../../commands/history";
import { AddMarkupCommand } from "../../commands/markupCommands";
import { DEFAULT_STYLE, newId } from "../../scene/markup";
import { bus } from "../../../ipc/bus";
import type { OutlineNode } from "../../render/PdfRenderer";
import { searchTargetsForScope, countScopePages, type ScopeName } from "../../search/scope";
import { UNCAPPED } from "../../search/collect";
import type { SearchHit } from "../../search/textSearch";
import type { VisualHit } from "../../search/visualSearch";
import { useSearchStore } from "../../../state/searchStore";
import { useSetsStore } from "../../../state/setsStore";
import { sortSetEntries } from "../../sets/sets";
import { useSpacesStore } from "../../../state/spacesStore";
import { SpacesCommand, DeleteSpaceCommand } from "../../commands/spaceCommands";
import { applySpaceDelete, markupsInSpace, nextSpaceColor, nextSpaceName, spaceBounds } from "../../spaces/spaces";
import { useFlagsStore } from "../../../state/flagsStore";
import { useLinksStore } from "../../../state/linksStore";
import { LinksCommand } from "../../commands/linkCommands";
import { flagViews } from "../../flags/flags";
import { newFlagRecord } from "../../flags/flags";
import { SYMBOLS, SYMBOL_GROUPS, getSymbol, symbolSize } from "../../symbols/symbols";
import { FlagsCommand } from "../../commands/flagCommands";
import type { FlagMarkup, SymbolMarkup } from "../../scene/markup";
import type { CompareSummary } from "../../compare/compareRun";
import { COMPARE_SUBJECT } from "../../compare/compareMarkups";
import { currentAuthor } from "../../../state/authorStore";

export function registerNavigationActions(): void {
  // ── §H1.8 search.* — "the single biggest gap" ──────────────────────────────
  // The spec's words: "find every door tag" is the most obvious thing to ask an
  // assistant, and it was impossible. All three are `read`: they run the engine
  // and RETURN the answer rather than driving the Search panel, so a call never
  // fights a run the user already has in flight, and the result is the caller's
  // to use. `search.results` is the one that looks at the panel.

  /** The scope context the panel builds, assembled from the same stores. */
  function scopeContext() {
    const openSet = useSetsStore.getState().set;
    return {
      documents: useDocumentsStore.getState().documents.map((d) => ({
        id: d.id,
        pageCount: d.pageCount,
        currentPage: d.currentPage,
      })),
      activeDocId: useDocumentsStore.getState().activeDocId,
      setEntries: openSet ? sortSetEntries(openSet.entries, openSet.options) : [],
    };
  }

  const SCOPE_VALUES = ["document", "page", "openDocs", "set", "recents", "folder"] as const;

  conductor.register({
    name: "search.text",
    title: "Search text",
    description:
      "Find text across the open document, the current page, all open documents or the current Set (§1311). Call this whenever the user asks where something is, how many of something there are, or to list occurrences — 'find every door tag', 'which sheets mention fire rating', 'how many times does RFI appear'. Searches the PDF's own text and the text carried by markups. Returns each hit with its page, a snippet and the rectangle it occupies, so a result can be navigated to with view.navigate. ⚠ Read `truncated` before reporting a count: it means more hits exist than were returned, and `total` is the real number.",
    kind: "read",
    params: z.object({
      query: z.string().min(1),
      /** Defaults to the whole active document. */
      scope: z.enum(SCOPE_VALUES).optional(),
      caseSensitive: z.boolean().optional(),
      wholeWords: z.boolean().optional(),
      /** Search the PDF content layer (§1352). */
      searchPages: z.boolean().optional(),
      /** Search text carried by markups (§1356). */
      searchMarkups: z.boolean().optional(),
      /** Cap on returned hits. `total` still counts them all. */
      maxResults: z.number().int().min(0).optional(),
    }),
    handler: async ({ query, scope, maxResults, ...opts }) => {
      const targets = searchTargetsForScope((scope ?? "document") as ScopeName, scopeContext());
      const pagesInScope = countScopePages(targets);
      // ⚠ "Nowhere to look" and "looked everywhere, found nothing" are both zero
      // hits and are entirely different facts. Say which one this is.
      if (!targets.length || pagesInScope === 0) {
        return {
          hits: [],
          total: 0,
          truncated: false,
          pagesSearched: 0,
          pagesInScope: 0,
          searchable: false,
          note: "No pages are in scope — no document is open, or the chosen scope covers nothing.",
        };
      }
      const [{ DEFAULT_SEARCH_OPTIONS, runSearch }, { collectRun }] = await Promise.all([
        import("../../search/textSearch"),
        import("../../search/collect"),
      ]);
      const options = {
        ...DEFAULT_SEARCH_OPTIONS,
        ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)),
      };
      const r = await collectRun<SearchHit>(
        (cb) => runSearch(query, options, targets, cb),
        maxResults ?? 500,
      );
      return {
        hits: r.hits.map((h) => ({
          id: h.id,
          docId: h.docId,
          page: h.page,
          source: h.source,
          markupId: h.markupId,
          match: h.match,
          snippet: h.snippet,
          bounds: h.bounds,
        })),
        total: r.total,
        truncated: r.truncated,
        pagesSearched: r.pagesSearched,
        pagesInScope,
        searchable: true,
      };
    },
  });

  conductor.register({
    name: "search.visual",
    title: "Search for a symbol visually",
    description:
      "Find every occurrence of a SYMBOL by shape rather than by text (§1376) — the way to count door tags, valves, outlets or any repeated block on a drawing, including on a scanned sheet with no text layer. Give the rectangle of one example (canonical PDF points, Y-up, origin at the CropBox) and it matches the rest. Prefer search.text when the thing has text; use this when it does not, or when the sheet is a scan. ⚠ Rasterizes every page in scope, so it is slow on a large set; narrow the scope when you can.",
    kind: "read",
    params: z.object({
      docId: z.string().optional(),
      /** 0-based page carrying the example symbol. */
      page: z.number().int().min(0),
      /** The example symbol's rectangle, canonical (Y-up, CropBox origin). */
      rect: z.object({
        minX: z.number(),
        minY: z.number(),
        maxX: z.number(),
        maxY: z.number(),
      }),
      scope: z.enum(SCOPE_VALUES).optional(),
      /** Presented as Accuracy. Higher matches more strictly. */
      sensitivity: z.number().min(0).max(1).optional(),
      /** Also match the symbol rotated (§1391) — seven orientations, ~7x slower. */
      rotations: z.boolean().optional(),
      searchMarkups: z.boolean().optional(),
      maxResults: z.number().int().min(0).optional(),
    }),
    handler: async ({ docId, page, rect, scope, sensitivity, rotations, searchMarkups, maxResults }) => {
      const id = resolveDocId(docId);
      if (rect.maxX <= rect.minX || rect.maxY <= rect.minY) {
        throw new Error("The example rectangle has no area (expects canonical Y-up points).");
      }
      const targets = searchTargetsForScope((scope ?? "document") as ScopeName, scopeContext());
      // ⚠ The template is a region of THIS document, so only this document's
      // pages can be searched — the same restriction the panel applies.
      const pages = targets.find((t) => t.docId === id)?.pages ?? [];
      if (!pages.length) {
        return {
          hits: [],
          total: 0,
          truncated: false,
          pagesSearched: 0,
          pagesInScope: 0,
          searchable: false,
          note: "No pages of this document are in scope — a visual search can only cover the document the example came from.",
        };
      }
      const [{ runVisualSearch }, { collectRun }] = await Promise.all([
        import("../../search/visualSearch"),
        import("../../search/collect"),
      ]);
      const r = await collectRun<VisualHit>(
        (cb) =>
          runVisualSearch(
            id,
            page,
            rect,
            pages,
            {
              sensitivity: sensitivity ?? 0.72,
              rotations: rotations ?? false,
              searchMarkups: searchMarkups ?? false,
            },
            cb,
          ),
        maxResults ?? 500,
      );
      return {
        // ⚠ `thumbnail` is a data URL and is dropped on purpose: a few hundred
        // of them is megabytes of base64 across the MCP bridge for no benefit
        // to a caller that cannot display them.
        hits: r.hits.map((h) => ({
          id: h.id,
          docId: h.docId,
          page: h.page,
          bounds: h.bounds,
          score: h.score,
          rotation: h.rotation,
        })),
        total: r.total,
        truncated: r.truncated,
        pagesSearched: r.pagesSearched,
        pagesInScope: pages.length,
        searchable: true,
      };
    },
  });

  /**
   * §1311's entry point for the ASSISTANT, as an effect.
   *
   * ⚠⚠ **`search.text` stays a `read` and stays the one that answers questions.**
   * This does not return hits and cannot: it hands the query to the panel and
   * the panel runs it asynchronously, so anything returned here would be the
   * PREVIOUS run's results wearing this call's query. An agent that wants an
   * answer calls `search.text`; this is for "show me", when the user should end
   * up looking at the Search panel with the term in it.
   *
   * ⚠ The request goes into `searchStore` and the bus event only opens the dock,
   * because the panel is usually not mounted when the request is made — see the
   * `search:run` comment in `ipc/bus.ts`.
   */
  conductor.register({
    name: "search.run",
    title: "Run a search in the Search panel",
    description:
      "Put a query into the Search panel and run it, opening the panel if it is closed. Use this when the user wants to SEE results on screen — 'show me every door tag', 'search this set for fire rating' — or when they will work with the results (check them, hyperlink them). ⚠ This returns NOTHING to you: the panel runs asynchronously. To get hits back and answer a question, call search.text instead; to read what the panel already found, call search.results.",
    kind: "effect",
    params: z.object({
      query: z.string().min(1),
      /** Defaults to the current document, as §1344 requires of a handed-over term. */
      scope: z.enum(SCOPE_VALUES).optional(),
      caseSensitive: z.boolean().optional(),
      wholeWords: z.boolean().optional(),
      searchPages: z.boolean().optional(),
      searchMarkups: z.boolean().optional(),
    }),
    handler: ({ query, scope, ...opts }) => {
      // ⚠ Refuse rather than fill a panel that cannot search anything. A query
      // sitting in an empty panel reads as "searched, found nothing".
      if (!useDocumentsStore.getState().documents.length) {
        throw new Error("No document is open, so there is nothing to search.");
      }
      // ⚠ Only the options the caller actually named. These are the user's own
      // panel toggles; silently resetting the ones they did not mention would
      // change the next search they run by hand.
      const named = Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined));
      if (Object.keys(named).length) useSearchStore.getState().setOptions(named);
      useSearchStore.getState().requestRun(query, (scope ?? "document") as ScopeName);
      // The panel owns the dock; this only asks for it to be opened.
      bus.emit("search:run", undefined);
      return {
        query,
        scope: scope ?? "document",
        note: "The Search panel is running this. Call search.results to read the hits once it finishes, or search.text to search without the panel.",
      };
    },
  });

  conductor.register({
    name: "search.results",
    title: "Get the Search panel's current results",
    description:
      "What the user is looking at in the Search panel right now — the query they ran, its results, and whether it is still running. Use this to answer questions about 'these results' or 'the search I just ran'. ⚠ This does NOT run a search: it reads the panel. Call search.text to find something.",
    kind: "read",
    params: z.object({
      /** Cap on returned hits; `total` still reports the panel's full count. */
      maxResults: z.number().int().min(0).optional(),
    }),
    handler: ({ maxResults }) => {
      const s = useSearchStore.getState();
      const cap = maxResults ?? 500;
      const text = s.results;
      const visual = s.visualResults;
      const clip = <T,>(xs: T[]) => (cap === UNCAPPED ? xs : xs.slice(0, cap));
      return {
        mode: s.mode,
        query: s.query,
        scope: s.scope,
        status: s.status,
        progress: s.progress,
        checkedCount: s.checked.size,
        text: {
          hits: clip(text).map((h) => ({
            id: h.id,
            docId: h.docId,
            page: h.page,
            source: h.source,
            match: h.match,
            snippet: h.snippet,
            bounds: h.bounds,
          })),
          total: text.length,
          truncated: clip(text).length < text.length,
        },
        visual: {
          hits: clip(visual).map((h) => ({
            id: h.id,
            docId: h.docId,
            page: h.page,
            bounds: h.bounds,
            score: h.score,
            rotation: h.rotation,
          })),
          total: visual.length,
          truncated: clip(visual).length < visual.length,
        },
      };
    },
  });


  // ── §H1.8 read coverage: space / flag / link / set ─────────────────────────
  // The four remaining engines whose state lives in a store, so a read costs no
  // PDF parsing. They are what let an assistant SEE a document — which rooms are
  // defined, which flags are outstanding, where the links go, what is in the Set
  // — before it is asked to change anything.

  conductor.register({
    name: "space.list",
    title: "List Spaces",
    description:
      "The Spaces (rooms/zones) defined on this document, each with its page and boundary. Call this when the user refers to a room or area by name — 'how many outlets in Ward 3', 'what's in the corridor' — because a Space is how markups get attributed to a room. Returns an empty list when none are defined, which means the document has not been zoned rather than that the room does not exist.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => {
      const spaces = useSpacesStore.getState().ofDoc(resolveDocId(docId)).spaces;
      return {
        spaces: spaces.map((sp) => ({
          id: sp.id,
          name: sp.name,
          page: sp.page,
          color: sp.color,
          /** The boundary is often dozens of points; a caller wants the extent. */
          vertexCount: sp.points.length,
          bounds: sp.points.length
            ? {
                minX: Math.min(...sp.points.map((q) => q.x)),
                minY: Math.min(...sp.points.map((q) => q.y)),
                maxX: Math.max(...sp.points.map((q) => q.x)),
                maxY: Math.max(...sp.points.map((q) => q.y)),
              }
            : null,
        })),
        total: spaces.length,
      };
    },
  });

  conductor.register({
    name: "flag.list",
    title: "List flags",
    description:
      "Every flag on this document, in the order the Flags panel shows them. Call this when the user asks what is flagged, what still needs attention, or to walk through the flags. ⚠ Returns BOTH kinds (§1554): a LINKED flag is backed by a markup on the sheet and its action is fixed to that location, while an UNLINKED flag is panel-only, invisible on the sheet, and carries a configurable action. The `linked` field says which, and they are not interchangeable.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => {
      const id = resolveDocId(docId);
      const flags = useFlagsStore.getState().ofDoc(id);
      // ⚠ Composed with the panel's own `flagViews`, not by reading
      // `flags.unlinked` alone. Feature_list §1554-1625 specifies linked AND
      // unlinked flags, and shipping only the half that lives in the store is
      // exactly how Flag came to be marked complete while half-built (CLAUDE.md).
      const markups = sceneOf(useSceneStore.getState(), id).markups.filter((m): m is FlagMarkup => m.type === "flag");
      const views = flagViews(flags, markups);
      return {
        flags: views.map((v) => ({
          id: v.id,
          linked: v.linked,
          title: v.title,
          page: v.page,
          color: v.color,
        })),
        total: views.length,
        linkedCount: views.filter((v) => v.linked).length,
        unlinkedCount: views.filter((v) => !v.linked).length,
      };
    },
  });

  conductor.register({
    name: "link.list",
    title: "List places and hyperlinks",
    description:
      "The document's navigation targets: PLACES (named destinations that links jump to, §1725) and HYPERLINKS (clickable rectangles on a page, §1738). Call this when asked where a link goes, whether a sheet is cross-referenced, or to audit links before issuing a set. A place marked `fromPdf` came from the file's own /Dests and is read-only here.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: ({ docId }) => {
      const links = useLinksStore.getState().ofDoc(resolveDocId(docId));
      return {
        places: links.places.map((pl) => ({
          id: pl.id,
          name: pl.name,
          page: pl.page,
          x: pl.x,
          y: pl.y,
          fromPdf: pl.fromPdf ?? false,
        })),
        hyperlinks: links.hyperlinks.map((h) => ({
          id: h.id,
          page: h.page,
          rect: { x: h.x, y: h.y, width: h.width, height: h.height },
          action: h.action,
        })),
        placeCount: links.places.length,
        hyperlinkCount: links.hyperlinks.length,
      };
    },
  });

  // ── §H1.8 compare.run — two OPEN documents ─────────────────────────────────
  // ⚠ Distinct from `batch.compare`, which runs over files ON DISK that were
  // never opened. This one compares what is loaded, and — per §H1.8 — RETURNS
  // the differences rather than clouding them: "the caller decides whether to
  // cloud them". It is `read` for exactly that reason; nothing enters the scene.

  const SUBJECT_KIND = new Map(
    Object.entries(COMPARE_SUBJECT).map(([kind, subject]) => [subject as string, kind]),
  );

  conductor.register({
    name: "compare.run",
    title: "Compare two open documents",
    description:
      "Find what changed between two OPEN documents, page by page (§275). Call this when the user asks what changed between revisions, to review a resubmittal, or to check a drawing against an earlier issue. Returns the differences as rectangles with their kind (added / deleted / modified) — it does NOT draw clouds or change either document, so the caller chooses what to do with them. Optionally takes a §171 registration from doc.register to align sheets plotted at different scales. ⚠ Read `offPageRegions` and `droppedRegions` before quoting a count: when either is non-zero, more differences were FOUND than are listed here, and `totals` says how many. ⚠ For files that are not open, use batch.compare instead.",
    kind: "read",
    params: z.object({
      originalDocId: z.string(),
      revisedDocId: z.string(),
      /** Explicit 0-based page pairs. Omit to pair every page by index. */
      pages: z
        .array(z.object({ original: z.number().int().min(0), revised: z.number().int().min(0) }))
        .optional(),
      /** A §171 transform from `doc.register`, in canonical points. */
      align: z
        .object({ a: z.number(), b: z.number(), c: z.number(), d: z.number(), e: z.number(), f: z.number() })
        .optional(),
      /** Diff tolerance in raster pixels; omit for the default. */
      tolerance: z.number().min(0).optional(),
      /** Cap on returned difference rectangles. Counts are never capped. */
      maxDifferences: z.number().int().min(0).optional(),
    }),
    handler: async ({ originalDocId, revisedDocId, pages, align, tolerance, maxDifferences }) => {
      if (originalDocId === revisedDocId) {
        throw new Error("Comparing a document with itself finds no differences.");
      }
      const docs = useDocumentsStore.getState().documents;
      const o = docs.find((d) => d.id === originalDocId);
      const r = docs.find((d) => d.id === revisedDocId);
      if (!o) throw new Error(`Original document ${originalDocId} is not open.`);
      if (!r) throw new Error(`Revised document ${revisedDocId} is not open.`);

      const [{ allMarkups, pairByIndex, runCompare, summarize }, { openDocSource }] = await Promise.all([
        import("../../compare/compareRun"),
        import("../../compare/rasterSource"),
      ]);
      const paired = pages ?? pairByIndex(o.pageCount, r.pageCount).pairs;
      // ⚠ Unpaired pages are the thing a reviewer most needs told: a revision
      // that added two sheets must not look like one that changed nothing on
      // them. Reported, never silently truncated away.
      const unpaired = pages ? 0 : pairByIndex(o.pageCount, r.pageCount).unpaired;
      if (!paired.length) {
        return {
          pages: [],
          differences: [],
          totals: null,
          unpairedPages: unpaired,
          note: "No page pairs to compare — one of the documents has no pages.",
        };
      }

      const summary = await new Promise<CompareSummary>((resolve) => {
        runCompare(
          {
            // ⚠ openDocSource, not a bytes source: this compares what is LOADED,
            // which is what the user is looking at.
            original: openDocSource(originalDocId, o.pageCount),
            revised: openDocSource(revisedDocId, r.pageCount),
            pages: paired,
            ...(align ? { align } : {}),
            ...(tolerance != null ? { diff: { tolerance } } : {}),
            author: "AI",
          },
          { onProgress: () => undefined, onDone: resolve },
        );
      });

      const totals = summarize(summary);
      const cap = maxDifferences ?? 500;
      const all = allMarkups(summary);
      return {
        pages: summary.pages.map((p) => ({
          original: p.pair.original,
          revised: p.pair.revised,
          added: p.added,
          removed: p.removed,
          changed: p.changed,
          /** Rectangles actually produced for this page. */
          differences: p.markups.length,
          /** ⚠ Non-zero means added+removed+changed exceeds `differences`. */
          offPageRegions: p.offPageRegions,
          droppedRegions: p.droppedRegions,
          sizeMismatch: p.sizeMismatch,
          skipped: p.skipped,
        })),
        differences: all.slice(0, cap).map((m) => ({
          page: m.page,
          kind: SUBJECT_KIND.get(m.subject ?? "") ?? "changed",
          x: m.x,
          y: m.y,
          width: m.width,
          height: m.height,
        })),
        truncated: all.length > cap,
        differenceCount: all.length,
        totals,
        unpairedPages: unpaired,
        toleranceUsed: summary.toleranceUsed,
        cancelled: summary.cancelled,
      };
    },
  });


  // ── §H1.8 space mutations ──────────────────────────────────────────────────
  // ⚠ §H1.8's table proposes `space.assign`. **It cannot exist as specified.**
  // Tagging is DERIVED, never stored (`engine/spaces` header): a markup carries
  // no `space` field, because a stored tag goes stale the moment either the
  // markup or the Space moves, and "a takeoff silently attributed to the wrong
  // room is worse than one with no room at all". There is nothing to assign.
  // What a caller actually wants — "which markups are in Ward 3" — is a READ,
  // and that is `space.markups` below.

  /** A Space by id or by name — id first, then a trimmed case-insensitive name. */
  function findSpace<T extends { id: string; name: string }>(spaces: readonly T[], ref: string): T | undefined {
    const needle = ref.trim().toLowerCase();
    return spaces.find((sp) => sp.id === ref) ?? spaces.find((sp) => sp.name.trim().toLowerCase() === needle);
  }

  conductor.register({
    name: "space.create",
    title: "Create a Space",
    description:
      "Define a named room or zone on a page from a polygon boundary (§137). Call this when the user wants to divide a sheet into rooms or areas so markups can be counted per room — 'make the east wing a space', 'zone this floor plan'. Markups inside are tagged with it automatically; nothing needs assigning afterwards. Points are canonical (Y-up, CropBox origin) and at least 3 are required.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().min(0),
      /** The boundary, canonical points. Rooms are rarely rectangles. */
      points: z.array(z.object({ x: z.number(), y: z.number() })).min(3),
      /** Omit for the next automatic name ("Space 3"). */
      name: z.string().optional(),
      /** Omit for the next colour in the palette. */
      color: z.string().optional(),
    }),
    handler: ({ docId, page, points, name, color }) => {
      const id = resolveDocId(docId);
      const existing = useSpacesStore.getState().ofDoc(id).spaces;
      if (name && existing.some((sp) => sp.name.trim().toLowerCase() === name.trim().toLowerCase())) {
        // ⚠ Names are the join key for a `jumpSpace` action (§1634), so two
        // Spaces sharing one is not a cosmetic clash — it makes which one an
        // action reaches arbitrary.
        throw new Error(`A Space named "${name}" already exists on this document.`);
      }
      const space = {
        id: newId(),
        name: name?.trim() || nextSpaceName(existing),
        page,
        points,
        color: color ?? nextSpaceColor(existing.length),
      };
      history.execute(
        new SpacesCommand(id, "Add space", () => {
          useSpacesStore.getState().add(id, space);
        }),
      );
      return { id: space.id, name: space.name, page: space.page, color: space.color };
    },
  });

  conductor.register({
    name: "space.delete",
    title: "Delete a Space",
    description:
      "Remove a room/zone, given its name or its id. Call this when the user wants a room deleted or re-drawn, or when zoning was done wrong and needs redoing. ⚠ Any flag or hyperlink action that jumped to it becomes a Snapshot View of the area it occupied rather than breaking (§1634) — the returned `convertedActions` says how many, and the user should be told, because those actions now do something different from what they set up. Markups are never deleted; they simply stop being tagged with this Space.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      /** ⚠ ONE required field taking an id OR a name. Two optional fields of
       *  which exactly one must be set is a shape JSON Schema cannot express —
       *  a model reads "nothing required" and calls with {}. */
      space: z.string().min(1),
    }),
    handler: ({ docId, space: ref }) => {
      const id = resolveDocId(docId);
      const spaces = useSpacesStore.getState().ofDoc(id).spaces;
      const space = findSpace(spaces, ref);
      if (!space) throw new Error(`No Space matching ${JSON.stringify(ref)} on this document.`);

      const flags = useFlagsStore.getState().ofDoc(id);
      const links = useLinksStore.getState().ofDoc(id);
      const { flags: nextFlags, links: nextLinks, converted } = applySpaceDelete(space, flags, links);
      history.execute(
        new DeleteSpaceCommand(id, () => {
          if (converted) {
            useFlagsStore.getState().setDoc(id, nextFlags);
            useLinksStore.getState().setDoc(id, nextLinks);
          }
          useSpacesStore.getState().remove(id, space.id);
        }),
      );
      return {
        deleted: { id: space.id, name: space.name, page: space.page },
        /** ⚠ A DEGRADE, not a no-op. Say so. */
        convertedActions: converted,
      };
    },
  });

  conductor.register({
    name: "space.markups",
    title: "Markups in a Space",
    description:
      "Every markup inside a room/zone, given its name or its id (§137 auto-tagging) — this is how takeoff-by-room is answered. Call this for 'how many outlets in Ward 3', 'what's measured in the corridor', 'list the RFIs in this area'. ⚠ Membership is computed from geometry each time, never stored, so it is always current with where the markup and the Space actually are. Returns a per-type breakdown as well as the markups.",
    kind: "read",
    params: z.object({
      docId: z.string().optional(),
      /** The Space's id or its name — see the note on space.delete. */
      space: z.string().min(1),
    }),
    handler: ({ docId, space: ref }) => {
      const id = resolveDocId(docId);
      const spaces = useSpacesStore.getState().ofDoc(id).spaces;
      const space = findSpace(spaces, ref);
      if (!space) throw new Error(`No Space matching ${JSON.stringify(ref)} on this document.`);
      const all = sceneOf(useSceneStore.getState(), id).markups;
      const inside = markupsInSpace(spaces, all, space);
      const byType: Record<string, number> = {};
      for (const m of inside) byType[m.type] = (byType[m.type] ?? 0) + 1;
      return {
        space: { id: space.id, name: space.name, page: space.page, bounds: spaceBounds(space) },
        markups: inside.map((m) => ({ id: m.id, type: m.type, page: m.page, subject: m.subject ?? null })),
        total: inside.length,
        byType,
      };
    },
  });

  // ── §H1.8 link mutations ───────────────────────────────────────────────────
  // ⚠ `mutate`, unlike the `set.*` actions above. Links are per-document state
  // persisted alongside markups, and their direct peer is Flags — same
  // FlagAction model, same "Edit Action" dialog — which routes the history.
  // Links did not, so drawing a hyperlink could not be undone; `LinksCommand`
  // fixes that and every user-facing writer was converted with it.

  const LINK_ACTION = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("location") }),
    z.object({
      kind: z.literal("jumpPage"),
      page: z.number().int().min(0),
      zoom: z.enum(["inherit", "fitPage", "actualSize", "fitWidth"]).optional(),
    }),
    z.object({ kind: z.literal("jumpPlace"), place: z.string() }),
    z.object({ kind: z.literal("jumpSpace"), space: z.string() }),
    z.object({
      kind: z.literal("snapshot"),
      page: z.number().int().min(0),
      rect: z.object({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() }),
    }),
    z.object({ kind: z.literal("hyperlink"), url: z.string() }),
    z.object({ kind: z.literal("openFile"), path: z.string(), page: z.number().int().min(0).optional() }),
  ]);

  conductor.register({
    name: "link.create",
    title: "Create a hyperlink",
    description:
      "Put a clickable rectangle on a page (§1738). Call this when the user wants a sheet cross-referenced — 'link this detail bubble to sheet A-501', 'make this callout jump to the section'. The rectangle is canonical (Y-up, CropBox origin). The action is the same six-kind model flags use: jumpPage, jumpPlace, jumpSpace, snapshot, hyperlink (a URL) or openFile. ⚠ jumpPlace and jumpSpace are matched by NAME, and a name that does not exist yet will simply do nothing when clicked — create the Place or Space first, or use link.list to check.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().min(0),
      rect: z.object({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() }),
      action: LINK_ACTION,
      title: z.string().optional(),
    }),
    handler: ({ docId, page, rect, action, title }) => {
      const id = resolveDocId(docId);
      if (rect.maxX <= rect.minX || rect.maxY <= rect.minY) {
        throw new Error("The link rectangle has no area (expects canonical Y-up points).");
      }
      // ⚠ A dangling jump is silent at click time — nothing happens and the
      // user cannot tell a broken link from a link they mis-clicked. Refuse
      // rather than create one.
      if (action.kind === "jumpPlace") {
        const places = useLinksStore.getState().ofDoc(id).places;
        if (!places.some((pl) => pl.name.trim().toLowerCase() === action.place.trim().toLowerCase())) {
          throw new Error(`No Place named "${action.place}" on this document — a link to it would do nothing.`);
        }
      }
      if (action.kind === "jumpSpace") {
        const spaces = useSpacesStore.getState().ofDoc(id).spaces;
        if (!spaces.some((sp) => sp.name.trim().toLowerCase() === action.space.trim().toLowerCase())) {
          throw new Error(`No Space named "${action.space}" on this document — a link to it would do nothing.`);
        }
      }
      const link = {
        id: newId(),
        page,
        x: rect.minX,
        y: rect.minY,
        width: rect.maxX - rect.minX,
        height: rect.maxY - rect.minY,
        action,
        ...(title ? { title } : {}),
      };
      history.execute(
        new LinksCommand(id, "Add hyperlink", () => {
          useLinksStore.getState().addHyperlink(id, link);
        }),
      );
      return { id: link.id, page: link.page, action: link.action };
    },
  });

  conductor.register({
    name: "link.batchCreate",
    title: "Create hyperlinks from URLs",
    description:
      "Scan the document's text for web addresses and put a working hyperlink over each one (§569). Call this when the user asks to make the URLs in a drawing clickable, or is preparing a set for issue. ⚠ Running it twice does not stack two links on the same words — URLs that already have a link are counted as `duplicates` and skipped, so it is safe to re-run after adding sheets. Reports how many it made AND how many it skipped, because a second run that correctly does nothing looks identical to one that failed.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      /** Limit to one page; omit to scan the whole document. */
      page: z.number().int().min(0).optional(),
    }),
    handler: async ({ docId, page }) => {
      const id = resolveDocId(docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      if (!doc) throw new Error(`Document ${id} is not open.`);
      const pages = page != null ? [page] : Array.from({ length: doc.pageCount }, (_, i) => i);
      const [{ DEFAULT_SEARCH_OPTIONS, runSearch }, { collectRun, UNCAPPED }, { hyperlinksFromUrlHits, urlPattern }] =
        await Promise.all([
          import("../../search/textSearch"),
          import("../../search/collect"),
          import("../../links/urlLinks"),
        ]);
      // Reuses the search runner's page index and rects rather than scanning
      // the text a second time — the reason `runSearch` takes a RegExp.
      const found = await collectRun<SearchHit>(
        (cb) => runSearch(urlPattern(), { ...DEFAULT_SEARCH_OPTIONS, searchMarkups: false }, [{ docId: id, pages }], cb),
        UNCAPPED,
      );
      const cur = useLinksStore.getState().ofDoc(id);
      let i = 0;
      const stamp = `${cur.hyperlinks.length}-${found.total}`;
      const { links: made, duplicates } = hyperlinksFromUrlHits(
        found.hits,
        cur.hyperlinks,
        () => `url-${stamp}-${i++}`,
      );
      if (made.length) {
        history.execute(
          new LinksCommand(id, "Create hyperlinks from URLs", () => {
            useLinksStore.getState().setDoc(id, { ...cur, hyperlinks: [...cur.hyperlinks, ...made] });
          }),
        );
      }
      return {
        created: made.length,
        /** ⚠ Already linked, so skipped. Re-running is safe and this says so. */
        duplicates,
        urlsFound: found.total,
        pagesScanned: found.pagesSearched,
        links: made.map((h) => ({ id: h.id, page: h.page, action: h.action })),
      };
    },
  });

  // ── §H1.8 bookmark mutations ───────────────────────────────────────────────
  // ⚠ `effect`. Bookmarks live on the DocRuntime, not in a store and not in the
  // scene, and the panel edits them straight there — no command bus, so no ⌘Z.
  //
  // ⚠⚠ Two invariants the PANEL maintains that an action must maintain itself,
  // both silent when missed (see `bookmarks/outlineState`): the outline must be
  // LOADED before it is edited (editing from `[]` discards every bookmark the
  // file already had), and `outlineEdited` must be set (it is the gate that
  // makes a save bake `/Outlines`; without it the edit dies at save time and
  // everything looks right until then).

  const BOOKMARK_PATH = z.array(z.number().int().min(0));

  conductor.register({
    name: "bookmark.create",
    title: "Add a bookmark",
    description:
      "Add a bookmark pointing at a page (§1461). Call this when the user wants a sheet marked for quick access, or wants a set given a navigable structure. `path` says where it goes in the tree — omit it to append at the top level, pass [2] to insert as the third top-level entry, [0,1] to make it the second child of the first. Use doc.getOutline first to see the existing shape. ⚠ Bookmark edits are baked into the file only when the document is SAVED or exported.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      title: z.string().min(1),
      /** 0-based destination page, or null for a heading with no target. */
      page: z.number().int().min(0).nullable(),
      path: BOOKMARK_PATH.optional(),
    }),
    handler: async ({ docId, title, page, path }) => {
      const id = resolveDocId(docId);
      const [{ editOutline }, { insertAt, countTree, newBookmark }] = await Promise.all([
        import("../../bookmarks/outlineState"),
        import("../../bookmarks/bookmarks"),
      ]);
      const next = await editOutline(id, (t) => insertAt(t, path ?? [], newBookmark(title, page)));
      return {
        title,
        page,
        path: path ?? [next.length - 1],
        total: countTree(next),
        /** ⚠ In the session's tree; the file gets it on save/export. */
        savedToDisk: false,
      };
    },
  });

  conductor.register({
    name: "bookmark.move",
    title: "Move a bookmark",
    description:
      "Reorder or re-nest a bookmark by moving it from one position in the tree to another. Call this when the user wants the bookmark list rearranged, or a sheet grouped under a heading. Both positions are paths into the tree from doc.getOutline. ⚠ Moving a bookmark takes its children with it, and a move INTO its own subtree is refused rather than silently ignored — that would detach the branch from the tree.",
    kind: "effect",
    params: z.object({
      docId: z.string().optional(),
      from: BOOKMARK_PATH.min(1),
      to: BOOKMARK_PATH.min(1),
    }),
    handler: async ({ docId, from, to }) => {
      const id = resolveDocId(docId);
      /**
       * ⚠⚠ **THE TREE IS COMPUTED INSIDE `editOutline`, AND THAT IS THE WHOLE
       * POINT.** This handler used to read `currentOutline(id)` itself and pass
       * `() => moved` — so `editOutline`'s re-verify (which re-reads an empty
       * outline it did not fetch, because two other writers still cache `null`
       * on a FAILED read) corrected a `before` this handler then ignored.
       *
       * ▶ Measured on a poisoned cache — `rt.outline = null` for a file holding
       * three bookmarks — before anything was changed:
       *
       *     bookmark.create  ok:true, appended to the file's own three  ← guarded
       *     bookmark.move    ok:false, "No bookmark at path [1]."       ← NOT
       *
       * ⚠ So it failed CLOSED, not destructively, and the handoff that sent me
       * here said the poisoned tree wins. It does not — `nodeAt([], …)` throws
       * first. **The defect is the ANSWER, not a lost file:** the action tells
       * the AI, the MCP client or an Action Wizard macro that a document HAS NO
       * BOOKMARK at a path where it plainly has one, in the same confident shape
       * as a real answer. That is `.catch(() => null)` moved up a level — a
       * failure wearing the clothes of a fact about the document.
       *
       * ⚠ And the structural hole is real regardless of what masks it today:
       * computing outside `editOutline` means the one guard that exists for this
       * cannot reach this path. `fn` throwing propagates before `rt.outline` or
       * `outlineEdited` is touched and before `bookmarks:changed` is emitted, so
       * the two refusals below still refuse, atomically.
       */
      let outcome: { node: OutlineNode; moved: OutlineNode[] } | undefined;
      const [{ editOutline }, { moveTo, nodeAt, countTree }] = await Promise.all([
        import("../../bookmarks/outlineState"),
        import("../../bookmarks/bookmarks"),
      ]);
      const next = await editOutline(id, (before) => {
        const node = nodeAt(before, from);
        // ⚠ `moveTo` returns the tree UNCHANGED for a missing node or a move into
        // its own subtree. Passing that through as success would report a
        // rearrangement that did not happen, on a list the caller cannot see.
        if (!node) throw new Error(`No bookmark at path [${from.join(",")}].`);
        const moved = moveTo(before, from, to);
        if (moved === before || JSON.stringify(moved) === JSON.stringify(before)) {
          throw new Error(
            `That move would put "${node.title}" inside its own subtree, which would detach it. ` +
              `Nothing was changed.`,
          );
        }
        outcome = { node, moved };
        return moved;
      });
      // ⚠ Unreachable: `editOutline` rejects rather than returning when `fn`
      // throws. Stated rather than asserted with `!`, so a future `editOutline`
      // that swallowed a callback error would fail here instead of reporting a
      // move it never made.
      if (!outcome) throw new Error("bookmark.move: the outline edit did not run.");
      return {
        title: outcome.node.title,
        from,
        to,
        movedWithChildren: countTree([outcome.node]) - 1,
        total: countTree(next),
        savedToDisk: false,
      };
    },
  });

  conductor.register({
    name: "bookmark.audit",
    title: "Audit bookmarks",
    description:
      "Audit the document's bookmark outline for blank titles, leaf bookmarks missing a page target, out-of-range page indices, and duplicate sibling titles. Call this when checking a drawing set's outline before publishing or after reordering pages.",
    kind: "read",
    params: z.object({ docId: z.string().optional() }),
    handler: async (params) => {
      const id = resolveDocId(params.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      const rt = docRegistry.get(id);
      if (!doc || !rt) throw new Error(`No open document with id "${id}".`);
      const [{ currentOutline }, { auditBookmarks }] = await Promise.all([
        import("../../bookmarks/outlineState"),
        import("../../bookmarks/bookmarkAudit"),
      ]);
      const outline = await currentOutline(id);
      return auditBookmarks(outline ?? [], doc.pageCount);
    },
  });

  conductor.register({
    name: "bookmark.export",
    title: "Export bookmark outline",
    description:
      "Export the document's bookmark outline as an indented Markdown list or RFC 4180 CSV. Call this when the user wants a shareable sheet index or outline table exported from the document's bookmarks.",
    kind: "read",
    params: z.object({
      docId: z.string().optional(),
      format: z.enum(["markdown", "csv"]).default("markdown"),
    }),
    handler: async (params) => {
      const id = resolveDocId(params.docId);
      const rt = docRegistry.get(id);
      if (!rt) throw new Error(`No open document with id "${id}".`);
      const [{ currentOutline }, { bookmarksToCsv, bookmarksToMarkdown }, { countTree }, { resolvePageLabel }] =
        await Promise.all([
          import("../../bookmarks/outlineState"),
          import("../../bookmarks/bookmarkAudit"),
          import("../../bookmarks/bookmarks"),
          import("../../../state/pageModelStore"),
        ]);
      const outline = (await currentOutline(id)) ?? [];
      const pageLabel = (p: number) => resolvePageLabel(id, p, rt.pageLabels ?? null);
      const content =
        params.format === "csv"
          ? bookmarksToCsv(outline, pageLabel)
          : bookmarksToMarkdown(outline, pageLabel);
      return { format: params.format, count: countTree(outline), content };
    },
  });

  conductor.register({
    name: "bookmark.auditAll",
    title: "Audit bookmarks across all open documents",
    description:
      "Audit bookmark outlines across every currently open document for blank titles, missing leaf targets, out-of-range pages, and duplicate sibling titles. Call this before publishing a multi-file drawing package or running a cross-document outline check.",
    kind: "read",
    params: z.object({}),
    handler: async () => {
      const docs = useDocumentsStore.getState().documents;
      const [{ currentOutline }, { auditBookmarks }] = await Promise.all([
        import("../../bookmarks/outlineState"),
        import("../../bookmarks/bookmarkAudit"),
      ]);
      const documents = [];
      let totalBookmarks = 0;
      let totalIssues = 0;
      for (const d of docs) {
        const outline = await currentOutline(d.id);
        const rep = auditBookmarks(outline ?? [], d.pageCount);
        totalBookmarks += rep.total;
        totalIssues += rep.findings.length;
        documents.push({
          docId: d.id,
          name: d.name,
          total: rep.total,
          issueCount: rep.findings.length,
          counts: rep.counts,
        });
      }
      return {
        documentCount: docs.length,
        totalBookmarks,
        totalIssues,
        documents,
      };
    },
  });

  conductor.register({
    name: "bookmark.repair",
    title: "Repair bookmarks",
    description:
      "Trim whitespace on bookmark titles, remove blank or broken/out-of-range leaf bookmarks, clear out-of-range targets on parent headings, and deduplicate sibling titles. Call this after bookmark.audit reports issues or after deleting/reordering pages.",
    kind: "effect",
    params: z.object({ docId: z.string().optional() }),
    handler: async (params) => {
      const id = resolveDocId(params.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      if (!doc) throw new Error(`No open document with id "${id}".`);
      const [{ editOutline }, { repairBookmarks }] = await Promise.all([
        import("../../bookmarks/outlineState"),
        import("../../bookmarks/bookmarkAudit"),
      ]);
      let stats = { removed: 0, renamed: 0, trimmed: 0, clearedTargets: 0 };
      const next = await editOutline(id, (tree) => {
        const res = repairBookmarks(tree, doc.pageCount);
        stats = {
          removed: res.removed,
          renamed: res.renamed,
          trimmed: res.trimmed,
          clearedTargets: res.clearedTargets,
        };
        return res.tree;
      });
      return { ...stats, total: next.length, savedToDisk: false };
    },
  });

  conductor.register({
    name: "bookmark.generateFromLabels",
    title: "Generate bookmarks from page labels",
    description:
      "Replace the document's bookmark outline with a flat sheet index generated from each page's resolved label (for example A1.01, S1.01, or Page 1). Call this when a drawing set has page labels configured and needs a quick navigable outline.",
    kind: "effect",
    params: z.object({ docId: z.string().optional() }),
    handler: async (params) => {
      const id = resolveDocId(params.docId);
      const doc = useDocumentsStore.getState().documents.find((d) => d.id === id);
      const rt = docRegistry.get(id);
      if (!doc || !rt) throw new Error(`No open document with id "${id}".`);
      const [{ editOutline }, { buildBookmarksFromPageLabels }, { resolvePageLabel }] = await Promise.all([
        import("../../bookmarks/outlineState"),
        import("../../bookmarks/bookmarkAudit"),
        import("../../../state/pageModelStore"),
      ]);
      const pageLabel = (p: number) => resolvePageLabel(id, p, rt.pageLabels ?? null);
      const next = await editOutline(id, () => buildBookmarksFromPageLabels(doc.pageCount, pageLabel));
      return { count: next.length, savedToDisk: false };
    },
  });


  // ── §H1.8 flag.create and symbol.* ─────────────────────────────────────────

  conductor.register({
    name: "flag.create",
    title: "Add a flag",
    description:
      "Add a flag so a location can be found again (§1554). ⚠ There are TWO kinds and they are not interchangeable. A LINKED flag is a markup drawn on the sheet, needs a rectangle, and always jumps to itself. An UNLINKED flag is panel-only, invisible on the drawing, and jumps to the page it was made on — use it for 'come back to this sheet' without marking the drawing. Pass `rect` for a linked flag; omit it for an unlinked one. Both appear in the Flags panel and both are undoable. Call this when the user wants to mark a place to come back to.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      page: z.number().int().min(0),
      title: z.string().optional(),
      /** Present = LINKED (drawn on the sheet). Absent = UNLINKED (panel only). */
      rect: z
        .object({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() })
        .optional(),
      color: z.string().optional(),
    }),
    handler: ({ docId, page, title, rect, color }) => {
      const id = resolveDocId(docId);
      const defaults = useSettingsStore.getState().settings.flagDefaults;
      if (rect) {
        if (rect.maxX <= rect.minX || rect.maxY <= rect.minY) {
          throw new Error("The flag rectangle has no area (expects canonical Y-up points).");
        }
        // ⚠ A LINKED flag IS a markup, so it routes AddMarkupCommand like any
        // other — same undo step the canvas tool produces.
        const markup: FlagMarkup = {
          id: newId(),
          type: "flag",
          page,
          layerId: sceneOf(useSceneStore.getState(), id).activeLayerId,
          x: rect.minX,
          y: rect.minY,
          width: rect.maxX - rect.minX,
          height: rect.maxY - rect.minY,
          ...(title ? { label: title } : {}),
          ...DEFAULT_STYLE,
          strokeColor: color ?? defaults.color,
          author: currentAuthor(),
          createdAt: Date.now(),
        } as FlagMarkup;
        history.execute(new AddMarkupCommand(id, markup));
        return { id: markup.id, linked: true, page, title: title ?? null };
      }
      // ⚠ An UNLINKED flag is NOT a markup — it lives in the flags store, and
      // its command is FlagsCommand. Creating it as a markup would put an
      // invisible box on the sheet and in the Markups List (§1554).
      // ⚠ Spread FIRST, then override. The other way round the defaults
      // overwrite the caller's colour silently — the compiler caught it.
      const rec = newFlagRecord(newId(), page, { ...defaults, color: color ?? defaults.color });
      const withTitle = title ? { ...rec, title } : rec;
      history.execute(
        new FlagsCommand(id, "Add flag", () => {
          useFlagsStore.getState().addUnlinked(id, withTitle);
        }, withTitle.title),
      );
      return { id: withTitle.id, linked: false, page, title: withTitle.title };
    },
  });

  conductor.register({
    name: "symbol.list",
    title: "List the symbol library",
    description:
      "Every symbol the app can place — keynotes, elevation marks, detail bubbles, electrical and plumbing glyphs — with its id and group. Call this before symbol.place to find the right id, or when the user asks what symbols are available. Filter by `group` to narrow it. A symbol with `hasLabel` shows editable text inside the glyph (a keynote number, an elevation value).",
    kind: "read",
    params: z.object({
      /** Restrict to one group; omit for all. */
      group: z.string().optional(),
      /** Case-insensitive substring of the name or id. */
      search: z.string().optional(),
    }),
    handler: ({ group, search }) => {
      const q = search?.trim().toLowerCase();
      const matches = SYMBOLS.filter(
        (d) =>
          (!group || d.group === group) &&
          (!q || d.name.toLowerCase().includes(q) || d.id.toLowerCase().includes(q)),
      );
      return {
        symbols: matches.map((d) => {
          const size = symbolSize(d);
          return {
            id: d.id,
            name: d.name,
            group: d.group,
            hasLabel: Boolean(d.hasLabel),
            defaultLabel: d.defaultLabel ?? null,
            defaultSize: size,
          };
        }),
        total: matches.length,
        /** ⚠ The library total, so a filtered result cannot be read as "all". */
        libraryTotal: SYMBOLS.length,
        groups: SYMBOL_GROUPS.map((g) => ({ id: g.group, label: g.label })),
      };
    },
  });

  conductor.register({
    name: "symbol.place",
    title: "Place a symbol",
    description:
      "Put a library symbol on a page — a keynote, elevation mark, detail bubble or an equipment glyph. Call this to mark up a drawing with standard symbols rather than freehand shapes; placed symbols also feed count takeoff, so 'put a valve symbol at each of these points' produces a countable set. Use symbol.list to find the id. Omit `rect` to place it at `at` in the symbol's own default size, which is usually what is wanted.",
    kind: "mutate",
    params: z.object({
      docId: z.string().optional(),
      symbolId: z.string(),
      page: z.number().int().min(0),
      /** Centre point, canonical. Used when `rect` is omitted. */
      at: z.object({ x: z.number(), y: z.number() }).optional(),
      /** Explicit box, canonical. Overrides `at` and the default size. */
      rect: z
        .object({ minX: z.number(), minY: z.number(), maxX: z.number(), maxY: z.number() })
        .optional(),
      /** Text inside the glyph — only symbols with `hasLabel` show it. */
      label: z.string().optional(),
      color: z.string().optional(),
    }),
    handler: ({ docId, symbolId, page, at, rect, label, color }) => {
      const id = resolveDocId(docId);
      const def = getSymbol(symbolId);
      // ⚠ An unknown id would otherwise place a markup that renders as nothing
      // — present in the Markups List, invisible on the sheet.
      if (!def) throw new Error(`No symbol "${symbolId}". Use symbol.list to find valid ids.`);
      if (!rect && !at) throw new Error("Pass either `at` (a centre point) or `rect`.");
      const size = symbolSize(def);
      const box = rect
        ? { x: rect.minX, y: rect.minY, width: rect.maxX - rect.minX, height: rect.maxY - rect.minY }
        : { x: at!.x - size.w / 2, y: at!.y - size.h / 2, width: size.w, height: size.h };
      if (box.width <= 0 || box.height <= 0) throw new Error("The symbol rectangle has no area.");
      const markup: SymbolMarkup = {
        id: newId(),
        type: "symbol",
        page,
        layerId: sceneOf(useSceneStore.getState(), id).activeLayerId,
        ...box,
        symbolId,
        // ⚠ Only seed a label on a symbol that HAS a label slot; on one that
        // does not it would be stored, never drawn, and silently lost.
        ...(def.hasLabel ? { label: label ?? def.defaultLabel ?? "" } : {}),
        ...DEFAULT_STYLE,
        strokeColor: color ?? def.color ?? DEFAULT_STYLE.strokeColor,
        author: currentAuthor(),
        createdAt: Date.now(),
      } as SymbolMarkup;
      history.execute(new AddMarkupCommand(id, markup));
      return {
        id: markup.id,
        symbolId,
        name: def.name,
        page,
        bounds: { minX: box.x, minY: box.y, maxX: box.x + box.width, maxY: box.y + box.height },
        labelApplied: Boolean(def.hasLabel),
        /** ⚠ False when a label was passed to a symbol with no label slot. */
        labelIgnored: Boolean(label) && !def.hasLabel,
      };
    },
  });
}
