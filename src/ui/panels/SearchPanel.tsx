import { useEffect, useMemo, useRef, useState } from "react";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSceneStore } from "../../state/sceneStore";
import {
  isCheckable,
  SEARCH_SCOPE_DEFERRED,
  SEARCH_SCOPE_LABELS,
  useSearchStore,
  type SearchScope,
} from "../../state/searchStore";
import {
  runVisualSearch,
  suggestColor,
  templatePreview as makeTemplatePreview,
  type VisualHit,
} from "../../engine/search/visualSearch";
import { AddMarkupsCommand } from "../../engine/commands/markupCommands";
import { history } from "../../engine/commands/history";
import { LinksCommand } from "../../engine/commands/linkCommands";
import { hyperlinksForCheckedHits } from "../../engine/search/hyperlinkChecked";
import { textMarkupsForCheckedHits } from "../../engine/search/textMarkupChecked";
import type { TextMarkupStyle } from "../../engine/scene/markup";
import { useLinksStore } from "../../state/linksStore";
import { matchRunsForPage, runSearch, searchRegex, type SearchHit, type SearchTarget } from "../../engine/search/textSearch";
import { searchTargetsForScope } from "../../engine/search/scope";
import { resolvePageLabel } from "../../state/pageModelStore";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { bus } from "../../ipc/bus";
import { hasTauri, listDirectory, pickSaveDirectory, readPdfBytes } from "../../ipc/commands";
import { PdfJsRenderer } from "../../engine/render/PdfJsRenderer";
import { useRecentFilesStore } from "../../state/recentFilesStore";
import { useShell } from "../shell/ShellContext";
import { useSetsStore } from "../../state/setsStore";
import { Toggle } from "../common/Toggle";
import { sortSetEntries } from "../../engine/sets/sets";

const FILE_DOC_PREFIX = "file:";

async function collectFolderPdfs(rootDir: string, recursive: boolean, limit = 500): Promise<string[]> {
  const queue = [rootDir];
  const seen = new Set<string>();
  const pdfs: string[] = [];
  while (queue.length > 0 && pdfs.length < limit) {
    const dir = queue.shift()!;
    if (seen.has(dir)) continue;
    seen.add(dir);
    let entries;
    try {
      entries = await listDirectory(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDir) {
        if (recursive && !seen.has(entry.path)) queue.push(entry.path);
      } else if (/\.pdf$/i.test(entry.name)) {
        pdfs.push(entry.path);
        if (pdfs.length >= limit) break;
      }
    }
  }
  return pdfs;
}

/**
 * Search panel — Text and Visual search (Feature_list.md §1311-1420). Ctrl/Cmd+F
 * opens it and focuses the field.
 *
 * **Text** (§1311-1375) indexes positioned runs, so every hit carries the
 * rectangles it occupies and can be highlighted and jumped to. **Visual**
 * (§1376-1400) matches a picked symbol by shape: pick a region, and the matcher
 * (`engine/search/visualMatch.ts`) finds every occurrence, optionally at seven
 * rotations. Its results carry a thumbnail rather than a snippet and are kept in
 * their own list, so nothing text-shaped can read them by accident.
 *
 * Mode switches (Search Markups, rotations, Filter by Color, Include Sub-Folders,
 * Limit by Selection) are `Toggle`s, not checkboxes — each turns a behaviour on
 * rather than including something in the run. Pages / Markups / Case / Whole
 * Words stay checkboxes because they are exactly that: things to include.
 *
 * Deliberate gaps, listed with a reason rather than hidden: Replace Checked
 * (§1366 — see {@link REPLACE_WHY}). Recents and Folder text scopes (with
 * optional subfolder recursion) scan PDFs on disk in the desktop app.
 */

/**
 * **Why Replace Checked is disabled — the measured reason, not the vague one.**
 *
 * ⚠⚠ This said *"needs content-layer text editing; see HANDOFF"* for months.
 * True, and useless: it names a missing subsystem without saying what makes it
 * hard, so nobody could argue with it or estimate it. `engine/search/
 * replaceBlocked.test.ts` measures the two properties that actually block it,
 * on a real bid set:
 *
 *  1. **A hit knows where text IS, not what drew it.** `SearchHit` carries page
 *     and canonical rects from pdf.js's text layer — no content-stream offset,
 *     no operator index, no font. Replacing would have to re-parse the page and
 *     re-find the run first.
 *  2. **Every embedded font is a SUBSET, and they are tiny.** 9 of 9 on
 *     `FHES_Bid_Set_Drawings.pdf` pages 1–4, the narrowest carrying **13 glyphs
 *     under a re-mapped encoding — 14% of printable ASCII**. Replacement text is
 *     limited to characters already on the page and cannot even be encoded
 *     without inverting the font's own `/Differences`.
 *
 * ⚠ And PDF text runs are positioned absolutely, so a replacement of a different
 * width overlaps its neighbour rather than reflowing.
 */
const REPLACE_WHY =
  "Not built. Replacing page text needs the content stream re-parsed (a search hit " +
  "carries geometry, not the operator that drew it) and every embedded font in a real " +
  "drawing set is a subset — the narrowest measured carries 13 glyphs, so most " +
  "replacement text has no glyph to draw with. See engine/search/replaceBlocked.test.ts.";
/** §1426-1432 in the spec's own order, with the labels it uses. */
const TEXT_MARKUP_ORDER: TextMarkupStyle[] = ["highlight", "underline", "squiggly", "strikeout"];
const TEXT_MARKUP_LABEL: Record<TextMarkupStyle, string> = {
  highlight: "Highlight",
  underline: "Underline",
  squiggly: "Squiggly",
  strikeout: "Strikethrough",
};

const SCOPES: SearchScope[] = ["document", "page", "openDocs", "set", "recents", "folder"];

export function SearchPanel({ api }: { api: DockviewPanelApi }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const inputRef = useRef<HTMLInputElement>(null);

  const documents = useDocumentsStore((s) => s.documents);
  // The open Set's pages, for the Current Set scope.
  const openSet = useSetsStore((s) => s.set);
  const setEntries = useMemo(() => (openSet ? sortSetEntries(openSet.entries, openSet.options) : []), [openSet]);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const activeDoc = documents.find((d) => d.id === activeDocId);
  const {
    query,
    scope,
    folderPath,
    includeSubfolders,
    options,
    results,
    activeId,
    status,
    progress,
    setQuery,
    setScope,
    setFolderPath,
    setIncludeSubfolders,
    setOptions,
    setActive,
    begin,
    addHits,
    setProgress,
    finish,
    reset,
    checked,
    toggleChecked,
    checkAll,
  } = useSearchStore();
  const shell = useShell();
  const recentFiles = useRecentFilesStore((s) => s.recent);
  const desktop = hasTauri();

  /**
   * The result-row menu. ⚠ Distinct from `menuOpen` (the Check Options
   * dropdown): that one acts on the CHECKED set, this one on the row under the
   * cursor, and conflating them would make a right-click silently act on a
   * selection the user cannot see from where they clicked.
   */
  const [rowMenu, setRowMenu] = useState<
    { x: number; y: number; id: string; checkable: boolean; visual: boolean; go: () => void } | null
  >(null);
  /** The Check Options menu and the message it leaves behind. */
  const [menuOpen, setMenuOpen] = useState(false);
  const [report, setReport] = useState<string | null>(null);

  // ── Visual search (§1376-1400) ────────────────────────────────────────────
  const mode = useSearchStore((s) => s.mode);
  const setMode = useSearchStore((s) => s.setMode);
  const visual = useSearchStore((s) => s.visual);
  const setVisual = useSearchStore((s) => s.setVisual);
  const template = useSearchStore((s) => s.template);
  const setTemplate = useSearchStore((s) => s.setTemplate);
  const visualResults = useSearchStore((s) => s.visualResults);
  const addVisualHits = useSearchStore((s) => s.addVisualHits);
  const beginVisual = useSearchStore((s) => s.beginVisual);
  const preview = useSearchStore((s) => s.templatePreview);
  const setTemplatePreview = useSearchStore((s) => s.setTemplatePreview);
  /** Whether the colour swatch + tolerance are showing — §1394's "Refine Colors". */
  const [showColors, setShowColors] = useState(false);
  /** §1394 — what Limit by Selection did on the last run, shown beside the
   *  toggle. A scan has no vector objects to filter, and an option that
   *  silently did nothing looks exactly like one that worked. */
  const [limitNote, setLimitNote] = useState<string | null>(null);
  /** Options collapsed away — they're set once and then in the way. */
  const [showOptions, setShowOptions] = useState(true);

  /** The region picker delivered a symbol — remember it and switch to Visual. */
  useEffect(
    () =>
      bus.on("search:visualRegion", ({ docId, page, rect }) => {
        if (docId !== useDocumentsStore.getState().activeDocId) return;
        setTemplate({ page, rect });
        setMode("visual");
        useSceneStore.getState().setActiveTool("select");
        const opts = { searchMarkups: useSearchStore.getState().visual.searchMarkups };
        void makeTemplatePreview(docId, page, rect, opts).then(setTemplatePreview);
      }),
    [setTemplate, setMode, setTemplatePreview],
  );

  const pickSymbol = () => useSceneStore.getState().setActiveTool("visualregion");

  /**
   * Adjust Colors (§1394) — match on colour instead of lightness. Seeded with
   * the picked region's most saturated ink, so the first click already isolates
   * the symbol's own colour rather than asking for a value out of nowhere.
   */
  const toggleColor = async () => {
    if (visual.color) {
      setShowColors(false);
      return setVisual({ color: null });
    }
    if (!activeDocId || !template) return;
    const c = await suggestColor(activeDocId, template.page, template.rect, {
      searchMarkups: visual.searchMarkups,
    });
    setVisual({ color: c ?? { r: 0, g: 0, b: 0, tolerance: 120 } });
    setShowColors(true);
  };

  const startVisual = () => {
    if (!activeDocId || !template) return;
    // Visual search reuses the scope's page list, so Current Page / Current
    // Document / All Open behave the same way they do for text — but only for
    // THIS document, since the template is a region of one of its pages.
    const pages = targets.find((t) => t.docId === activeDocId)?.pages ?? [];
    if (!pages.length) return;
    setLimitNote(null);
    const run = runVisualSearch(activeDocId, template.page, template.rect, pages, visual, {
      onHits: (hits) => addVisualHits(hits),
      onProgress: (done, all) => setProgress(done, all),
      onDone: (cancelled) => finish(cancelled),
      // §1394 — say what it actually did. A scanned sheet has no vector objects
      // to filter, and a silent no-op is indistinguishable from a working option.
      onLimit: ({ vector, erased }) =>
        setLimitNote(
          !vector
            ? "no vector content on this page"
            : erased
              ? `${erased} object${erased === 1 ? "" : "s"} ignored`
              : "nothing crossed the selection",
        ),
    });
    beginVisual(run, pages.length);
  };

  /** Jump to a visual match. */
  const goToVisual = (h: VisualHit) => {
    setActive(h.id);
    useDocumentsStore.getState().setActiveDoc(h.docId);
    revealOnPage({ docId: h.docId, page: h.page, rect: h.bounds, mode: "center" });
  };

  /**
   * §1400 — Apply Count Measurement to Checked. Drops a count markup at the
   * centre of every ticked match, which is the whole point of visual search in a
   * takeoff: find the symbol, count it, and have the total flow to the panel.
   */
  const applyCountToChecked = () => {
    setMenuOpen(false);
    if (!activeDocId) return;
    const picked = visualResults.filter((h) => checked.has(h.id));
    if (!picked.length) {
      setReport("No checked results.");
      return;
    }
    const stamp = Date.now();
    const markups = picked.map((h, i) => ({
      id: `vc-${stamp}-${i}`,
      page: h.page,
      layerId: useSceneStore.getState().scenes[activeDocId]?.activeLayerId ?? null,
      type: "count" as const,
      x: (h.bounds.minX + h.bounds.maxX) / 2,
      y: (h.bounds.minY + h.bounds.maxY) / 2,
      strokeColor: "#e5484d",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid" as const,
      author: "",
      createdAt: stamp + i,
      subject: "Visual search",
    }));
    // Through the command stack, so one Ctrl+Z takes back the whole batch.
    history.execute(new AddMarkupsCommand(activeDocId, markups as never));
    setReport(`${markups.length} count measurement${markups.length === 1 ? "" : "s"} applied.`);
  };

  /** What's on, for the collapsed Options row — hiding a setting must not hide
   *  that it's active, or a search behaves oddly with no visible reason. */
  const visualSummary = useMemo(() => {
    const on = [`${Math.round(visual.sensitivity * 100)}%`];
    if (visual.searchMarkups) on.push("markups");
    if (visual.rotations) on.push("rotations");
    if (visual.color) on.push("colour");
    if (visual.limitBySelection) on.push("limited");
    return on.join(" · ");
  }, [visual]);

  const textSummary = useMemo(() => {
    const on: string[] = [];
    if (options.searchPages) on.push("pages");
    if (options.searchMarkups) on.push("markups");
    if (options.caseSensitive) on.push("case");
    if (options.wholeWords) on.push("whole words");
    return on.length ? on.join(" · ") : "none";
  }, [options]);

  // Every visual match is actionable (§1400); only content-layer text hits are.
  const checkableCount = useMemo(
    () => (mode === "visual" ? visualResults.length : results.filter(isCheckable).length),
    [mode, results, visualResults],
  );
  const allChecked = checkableCount > 0 && checked.size === checkableCount;
  const checkEverything = (on: boolean) => {
    if (mode !== "visual") return checkAll(on);
    useSearchStore.setState({ checked: on ? new Set(visualResults.map((h) => h.id)) : new Set<string>() });
  };

  /**
   * §1426-1432 — Highlight / Underline / Squiggly / Strikethrough Checked.
   *
   * ⚠ The construction lives in `textMarkupsForCheckedHits`; this supplies the
   * ids, the layer and the clock, and reports what came back. Everything the
   * engine could not mark is surfaced — a run that marks 12 of 20 checked
   * results without saying so is one the user has no way to notice.
   */
  const textMarkupChecked = (style: TextMarkupStyle) => {
    setMenuOpen(false);
    if (!activeDocId) return;
    const hits = results.filter((h) => checked.has(h.id) && h.docId === activeDocId);
    if (!hits.length) {
      setReport("No checked results on this document.");
      return;
    }
    const stamp = Date.now();
    const { markups, skippedMarkupHits, skippedNoGeometry } = textMarkupsForCheckedHits(
      hits,
      style,
      useSceneStore.getState().scenes[activeDocId]?.activeLayerId ?? null,
      (i) => `tm-${stamp}-${i}`,
      stamp,
    );
    if (!markups.length) {
      setReport(
        skippedMarkupHits
          ? "Those results are inside other markups' text, which cannot carry one."
          : "Those results carry no page geometry to mark.",
      );
      return;
    }
    // Through the command stack, so one Ctrl+Z takes back the whole batch.
    history.execute(new AddMarkupsCommand(activeDocId, markups as never));
    const skipped = skippedMarkupHits + skippedNoGeometry;
    setReport(
      `${markups.length} ${TEXT_MARKUP_LABEL[style].toLowerCase()} markup${markups.length === 1 ? "" : "s"} applied` +
        (skipped ? ` — ${skipped} result${skipped === 1 ? "" : "s"} could not be marked.` : "."),
    );
  };

  /**
   * Hyperlink Checked (§1420) — turn every ticked sheet reference into a link.
   * The resolving lives in the engine; this only supplies the page labels and
   * reports what came back.
   */
  const hyperlinkChecked = () => {
    setMenuOpen(false);
    if (!activeDocId || !activeDoc) return;
    const hits = results.filter((h) => checked.has(h.id) && h.docId === activeDocId);
    if (!hits.length) {
      setReport("No checked results on this document.");
      return;
    }
    const links = useLinksStore.getState().ofDoc(activeDocId);
    const stamp = Date.now();
    const { links: made, unresolved, duplicates } = hyperlinksForCheckedHits(
      hits,
      (p) => resolvePageLabel(activeDocId, p, null),
      activeDoc.pageCount,
      links.hyperlinks,
      (i) => `hl-${stamp}-${i}`,
    );
    if (made.length) {
      history.execute(
        new LinksCommand(activeDocId, "Hyperlink checked results", () => {
          useLinksStore.getState().setDoc(activeDocId, {
            ...links,
            hyperlinks: [...links.hyperlinks, ...made],
          });
        }),
      );
    }
    const parts = [`${made.length} hyperlink${made.length === 1 ? "" : "s"} created`];
    if (duplicates) parts.push(`${duplicates} skipped as already linked or self-referential`);
    if (unresolved.length) {
      parts.push(
        `${unresolved.length} term${unresolved.length === 1 ? "" : "s"} matched no sheet ` +
          `(${unresolved.slice(0, 3).join(", ")}${unresolved.length > 3 ? "…" : ""})`,
      );
    }
    setReport(parts.join(" · "));
  };

  // Ctrl/Cmd+F (and the activity-bar launcher) focus the field — the panel is
  // useless without the caret in it.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
    return bus.on("search:focus", () => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, []);

  /** The pages this scope covers, per document.
   *  ⚠ The rule itself lives in `engine/search/scope` so the conductor's
   *  `search.text` resolves a scope identically — see the note there. */
  const targets = useMemo(
    (): SearchTarget[] =>
      searchTargetsForScope(scope, {
        documents,
        activeDocId: activeDocId ?? null,
        setEntries,
      }),
    [scope, activeDocId, documents, setEntries],
  );

  const start = () => {
    if (!query.trim()) return;
    if (scope === "recents" || scope === "folder") {
      if (!desktop) return;
      const re = searchRegex(query, options);
      if (!re) return;
      let cancelled = false;
      let openRun: { cancel: () => void } | null = null;
      begin(
        {
          cancel: () => {
            cancelled = true;
            openRun?.cancel();
          },
        },
        1,
      );
      void (async () => {
        try {
          const paths =
            scope === "recents"
              ? [...new Set(recentFiles.map((r) => r.path).filter((p) => /\.pdf$/i.test(p)))]
              : folderPath
                ? await collectFolderPdfs(folderPath, includeSubfolders)
                : [];
          if (cancelled || paths.length === 0) {
            finish(cancelled);
            return;
          }
          const openByPath = new Map(documents.filter((d) => d.path).map((d) => [d.path!, d]));
          const openTargets: SearchTarget[] = [];
          const diskPaths: string[] = [];
          for (const p of paths) {
            const open = openByPath.get(p);
            if (open) {
              openTargets.push({ docId: open.id, pages: Array.from({ length: open.pageCount }, (_, i) => i) });
            } else {
              diskPaths.push(p);
            }
          }
          let donePages = 0;
          let totalPages = openTargets.reduce((n, t) => n + t.pages.length, 0) + diskPaths.length;
          setProgress(0, Math.max(1, totalPages));

          if (openTargets.length > 0 && !cancelled) {
            await new Promise<void>((resolve) => {
              const baseDone = donePages;
              openRun = runSearch(query, options, openTargets, {
                onHits: (hits) => addHits(hits),
                onProgress: (d) => setProgress(baseDone + d, totalPages),
                onDone: () => {
                  donePages = baseDone + openTargets.reduce((n, t) => n + t.pages.length, 0);
                  openRun = null;
                  resolve();
                },
              });
            });
          }

          for (const diskPath of diskPaths) {
            if (cancelled) break;
            const r = new PdfJsRenderer();
            try {
              const raw = await readPdfBytes(diskPath);
              if (cancelled) break;
              await r.load(raw.slice(0));
              const count = r.pageCount();
              totalPages += Math.max(0, count - 1);
              setProgress(donePages, Math.max(1, totalPages));
              const docKey = `${FILE_DOC_PREFIX}${diskPath}`;
              for (let p = 0; p < count; p++) {
                if (cancelled) break;
                if (options.searchPages) {
                  try {
                    const runs = await r.getPageTextRuns(p);
                    const pageHits = matchRunsForPage(
                      docKey,
                      p,
                      runs,
                      new RegExp(re.source, re.flags),
                    );
                    if (pageHits.length) addHits(pageHits);
                  } catch {
                    // malformed page stream must not abort folder/recent sweep
                  }
                }
                donePages++;
                setProgress(donePages, Math.max(1, totalPages));
              }
            } catch {
              donePages++;
              setProgress(donePages, Math.max(1, totalPages));
            } finally {
              r.destroy();
            }
          }
          finish(cancelled);
        } catch {
          finish(cancelled);
        }
      })();
      return;
    }

    if (!targets.length) return;
    const total = targets.reduce((n, t) => n + t.pages.length, 0);
    const run = runSearch(query, options, targets, {
      onHits: (hits) => addHits(hits),
      onProgress: (done, all) => setProgress(done, all),
      onDone: (cancelled) => finish(cancelled),
    });
    begin(run, total);
  };

  /**
   * §1344 — a term handed over by right-click ▸ Search. `requestRun` has already
   * put the query and the Current Document scope in the store; this reacts once
   * `targets` reflect that scope, so the run isn't fired against the previous one.
   */
  const runToken = useSearchStore((s) => s.runToken);
  const lastToken = useRef(0);
  useEffect(() => {
    if (!runToken || runToken === lastToken.current) return;
    if (!query.trim() || !targets.length) return;
    lastToken.current = runToken;
    start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runToken, query, targets]);

  /** Jump to a hit: navigate, centre it, and select the markup for a markup hit. */
  /**
   * The result-row menu.
   *
   * ⚠ Check/Uncheck is offered only where a checkbox exists. §1414: a MARKUP hit
   * is not in the content layer, so no bulk operation can touch it — the row
   * shows a spacer instead of a checkbox for exactly that reason, and a menu
   * item that checked it anyway would re-open the gap the spacer closes.
   * ⚠ The bulk verbs act on the CHECKED SET, not on this row, and say so — they
   * are the same handlers the Check Options dropdown calls.
   */
  const rowMenuItems = (m: {
    id: string;
    checkable: boolean;
    visual: boolean;
    go: () => void;
  }): ContextMenuItem[] => {
    const isChecked = checked.has(m.id);
    const items: ContextMenuItem[] = [
      { label: "Go to result", onClick: m.go },
    ];
    if (m.checkable) {
      items.push({
        label: isChecked ? "Uncheck" : "Check",
        separatorBefore: true,
        onClick: () => toggleChecked(m.id),
      });
    }
    items.push({
      label: `Check all (${checkableCount})`,
      separatorBefore: true,
      onClick: () => checkEverything(true),
    });
    items.push({ label: "Uncheck all", onClick: () => checkEverything(false) });
    if (m.visual) {
      items.push({
        label: `Apply Count Measurement to Checked (${checked.size})`,
        separatorBefore: true,
        onClick: applyCountToChecked,
        disabled: !checked.size,
      });
    } else {
      items.push({
        label: `Hyperlink Checked (${checked.size})`,
        separatorBefore: true,
        onClick: hyperlinkChecked,
        disabled: !checked.size,
      });
      // §1426-1432 — the four text markups, in the spec's own order.
      for (const style of TEXT_MARKUP_ORDER) {
        items.push({
          label: `${TEXT_MARKUP_LABEL[style]} Checked (${checked.size})`,
          separatorBefore: style === "highlight",
          onClick: () => textMarkupChecked(style),
          disabled: !checked.size,
        });
      }
      items.push({
        label: "Replace Checked — not built",
        onClick: () => {},
        // ⚠ The SAME reason string the dropdown shows — one sentence, one place.
        title: REPLACE_WHY,
        disabled: true,
      });
    }
    return items;
  };

  const goTo = (h: SearchHit) => {
    setActive(h.id);
    if (h.docId.startsWith(FILE_DOC_PREFIX)) {
      shell.openRecent(h.docId.slice(FILE_DOC_PREFIX.length));
      return;
    }
    useDocumentsStore.getState().setActiveDoc(h.docId);
    useDocumentsStore.getState().setCurrentPage(h.docId, h.page);
    if (h.markupId) useSceneStore.getState().setSelection(h.docId, [h.markupId]);
    revealOnPage({ docId: h.docId, page: h.page, rect: h.bounds, mode: "center" });
  };

  const step = (delta: number) => {
    if (!results.length) return;
    const at = results.findIndex((h) => h.id === activeId);
    const next = results[(at + delta + results.length * 2) % results.length];
    if (next) goTo(next);
  };

  // Results are grouped by document, then page (§1362).
  const groups = useMemo(() => groupResults(results, documents), [results, documents]);
  const multiDoc = groups.length > 1;

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title">Search</span>
        <span className="pnl-count">{mode === "visual" ? visualResults.length : results.length}</span>
      </div>

      {/* §1312 — the panel does Text or Visual. */}
      <div className="pnl-toolbar pnl-mode-row" role="tablist">
        <button
          role="tab"
          aria-selected={mode === "text"}
          className={`tool${mode === "text" ? " sel" : ""}`}
          onClick={() => setMode("text")}
        >
          Text
        </button>
        <button
          role="tab"
          aria-selected={mode === "visual"}
          className={`tool${mode === "visual" ? " sel" : ""}`}
          onClick={() => setMode("visual")}
          title="Find repeated symbols by shape"
        >
          Visual
        </button>
      </div>

      {mode === "visual" && (
        <div className="pnl-search-form">
          {/* What will actually be searched for — first, so it reads as the
              subject of every control under it. */}
          {preview && (
            <div className="pnl-visual-preview">
              <img src={preview} alt="Selected area" />
              <div className="pnl-visual-preview-meta">
                <span>Searching for this</span>
                {visual.color && showColors && (
                  <span className="pnl-visual-swatch-row">
                    <span
                      className="pnl-visual-swatch"
                      style={{ background: `rgb(${visual.color.r},${visual.color.g},${visual.color.b})` }}
                    />
                    <input
                      type="range"
                      min={20}
                      max={200}
                      value={visual.color.tolerance}
                      onChange={(e) =>
                        setVisual({ color: { ...visual.color!, tolerance: Number(e.target.value) } })
                      }
                      title="Colour tolerance — how far a pixel may be from the picked colour"
                    />
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="pnl-toolbar">
            <button className="tool" onClick={pickSymbol} disabled={!activeDocId}>
              Select an Area
            </button>
            <button
              className={`tool${showColors && visual.color ? " sel" : ""}`}
              onClick={() => setShowColors((v) => !v)}
              disabled={!visual.color}
              title={
                visual.color
                  ? "Refine the matched colour and how far a pixel may stray from it"
                  : "Turn on Filter by Color first"
              }
            >
              Adjust Colors
            </button>
            <button className="tool" onClick={reset} disabled={status === "idle" && !visualResults.length}>
              Clear
            </button>
            <button className="btn" onClick={startVisual} disabled={!template || status === "running"}>
              Search
            </button>
          </div>

          <select
            className="pnl-search-scope"
            value={scope}
            onChange={(e) => setScope(e.target.value as SearchScope)}
          >
            {SCOPES.map((s) => (
              <option key={s} value={s} disabled={!!SEARCH_SCOPE_DEFERRED[s] || s === "openDocs" || s === "recents" || s === "folder"}>
                {SEARCH_SCOPE_LABELS[s]}
                {s === "openDocs"
                  ? " — this document only"
                  : s === "recents" || s === "folder"
                    ? " — text search only"
                    : SEARCH_SCOPE_DEFERRED[s]
                      ? " — not available"
                      : ""}
              </option>
            ))}
          </select>

          <button
            className="pnl-disclosure"
            aria-expanded={showOptions}
            onClick={() => setShowOptions((v) => !v)}
          >
            <span className="pnl-disclosure-caret" aria-hidden="true">{showOptions ? "▾" : "▸"}</span>
            Options
            {!showOptions && <span className="pnl-disclosure-summary">{visualSummary}</span>}
          </button>

          {/* ⚠⚠ CONDITIONALLY RENDERED, not `hidden={!showOptions}`. The `hidden`
              ATTRIBUTE works through the UA stylesheet's `[hidden]{display:none}`,
              which any author `display` rule outranks — and `.pnl-search-opts`
              sets `display:flex`. The caret flipped and the summary appeared
              while the options themselves never collapsed. Owner-reported. */}
          {showOptions && (
          <div className="pnl-search-opts pnl-visual-opts">
            <label title="Lower finds near-misses and more false positives; higher demands a closer match">
              <span>Accuracy</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.02}
                value={visual.sensitivity}
                onChange={(e) => setVisual({ sensitivity: Number(e.target.value) })}
              />
              <span className="pnl-search-page">{Math.round(visual.sensitivity * 100)}%</span>
            </label>

            {/* Modes, below Accuracy — switches rather than checkboxes, because
                each turns a behaviour on rather than including something. */}
            <Toggle
              label="Search Markups"
              checked={visual.searchMarkups}
              onChange={(on) => setVisual({ searchMarkups: on })}
              title="Include this document's own markups in the searched image, so a symbol you drew is findable too"
            />
            <Toggle
              label="Search multiple rotations"
              checked={visual.rotations}
              onChange={(on) => setVisual({ rotations: on })}
              title="0, 45, 90, 135, 180, 225 and 270 degrees"
            />
            <Toggle
              label="Filter by Color"
              checked={!!visual.color}
              onChange={() => void toggleColor()}
              disabled={!template}
              title={
                template
                  ? "Match on colour instead of lightness, seeded from the selected area's own ink"
                  : "Select an area first"
              }
            />
            <Toggle
              label="Limit by Selection"
              checked={visual.limitBySelection}
              onChange={(on) => setVisual({ limitBySelection: on })}
              disabled={!template}
              title={
                template
                  ? "On a vector PDF, ignore objects that extend out of the selection (a wall or leader caught behind the symbol)"
                  : "Select an area first"
              }
              note={limitNote ?? undefined}
            />
          </div>)}

          {!template && (
            <p className="pnl-note">
              <strong>Select an Area</strong>, then drag a box around one instance of the symbol on the sheet.
              Matching is on shape by default; <strong>Filter by Color</strong> makes it colour-aware, and{" "}
              <strong>Search Markups</strong> includes symbols you drew yourself.
            </p>
          )}
        </div>
      )}

      {mode === "text" && (
      <div className="pnl-search-form">
        <input
          ref={inputRef}
          type="text"
          className="pnl-search-input"
          placeholder="Find text…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              // Enter re-runs; Shift+Enter / Enter on an existing result set steps.
              if (status === "done" && results.length) step(e.shiftKey ? -1 : 1);
              else start();
            } else if (e.key === "Escape") {
              reset();
            }
          }}
        />
        <select
          className="pnl-search-scope"
          value={scope}
          onChange={(e) => setScope(e.target.value as SearchScope)}
          title="Where to search"
        >
          {SCOPES.map((s) => (
            <option key={s} value={s} disabled={!!SEARCH_SCOPE_DEFERRED[s]}>
              {SEARCH_SCOPE_LABELS[s]}
              {SEARCH_SCOPE_DEFERRED[s] ? " — not available" : ""}
            </option>
          ))}
        </select>
        {scope === "set" && !targets.length && (
          <p className="pnl-note">
            {openSet
              ? "No pages in this Set belong to an open document — open the files to search them."
              : "No Set is open. Create one in the Sets panel."}
          </p>
        )}
        {scope === "recents" && !desktop && (
          <p className="pnl-note">Searching Recent files requires the desktop app.</p>
        )}
        {scope === "recents" && desktop && !recentFiles.some((r) => /\.pdf$/i.test(r.path)) && (
          <p className="pnl-note">No recent PDF files recorded yet.</p>
        )}
        {scope === "folder" && !desktop && (
          <p className="pnl-note">Searching a folder requires the desktop app.</p>
        )}
        {scope === "folder" && desktop && (
          <div className="pnl-toolbar">
            <button
              className="tool"
              onClick={() => void pickSaveDirectory().then((dir) => dir && setFolderPath(dir))}
              title="Pick a folder of PDFs to search"
            >
              Choose Folder…
            </button>
            {folderPath && (
              <span className="pnl-search-src" title={folderPath}>
                {folderPath.split(/[\\/]/).pop() || folderPath}
              </span>
            )}
          </div>
        )}

        <button
          className="pnl-disclosure"
          aria-expanded={showOptions}
          onClick={() => setShowOptions((v) => !v)}
        >
          <span className="pnl-disclosure-caret" aria-hidden="true">{showOptions ? "▾" : "▸"}</span>
          Options
          {!showOptions && <span className="pnl-disclosure-summary">{textSummary}</span>}
        </button>

        {/* ⚠⚠ Conditionally rendered — see the note on the Visual block above.
            `hidden` loses to `.pnl-search-opts { display: flex }`. */}
        {showOptions && (
        <div className="pnl-search-opts">
          <label title="Search the PDF's own text">
            <input
              type="checkbox"
              checked={options.searchPages}
              onChange={(e) => setOptions({ searchPages: e.target.checked })}
            />
            Pages
          </label>
          <label title="Search text carried by markups">
            <input
              type="checkbox"
              checked={options.searchMarkups}
              onChange={(e) => setOptions({ searchMarkups: e.target.checked })}
            />
            Markups
          </label>
          <label title="Match the exact case typed">
            <input
              type="checkbox"
              checked={options.caseSensitive}
              onChange={(e) => setOptions({ caseSensitive: e.target.checked })}
            />
            Case
          </label>
          <label title="Only whole words">
            <input
              type="checkbox"
              checked={options.wholeWords}
              onChange={(e) => setOptions({ wholeWords: e.target.checked })}
            />
            Whole words
          </label>
          <Toggle
            label="Include Sub-Folders"
            checked={includeSubfolders}
            onChange={setIncludeSubfolders}
            disabled={scope !== "folder" || !desktop}
            note={scope === "folder" ? (desktop ? undefined : "desktop app") : "Folder scope"}
            title="Recurse into nested subfolders when searching a Folder"
          />
        </div>)}

        <div className="pnl-toolbar">
          <button
            className="btn"
            onClick={start}
            disabled={
              !query.trim() ||
              (scope === "recents"
                ? !desktop || !recentFiles.some((r) => /\.pdf$/i.test(r.path))
                : scope === "folder"
                  ? !desktop || !folderPath
                  : !targets.length)
            }
          >
            Search
          </button>
          <button className="tool" onClick={() => step(-1)} disabled={!results.length} title="Previous hit">
            ‹
          </button>
          <button className="tool" onClick={() => step(1)} disabled={!results.length} title="Next hit (Enter)">
            ›
          </button>
          <button className="tool" onClick={reset} disabled={status === "idle" && !results.length}>
            {status === "running" ? "Stop" : "Clear"}
          </button>
        </div>

      </div>
      )}

      {status === "running" && (
        <div className="pnl-progress" title={`${progress.done} / ${progress.total} pages`}>
          <div
            className="pnl-progress-bar"
            style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }}
          />
        </div>
      )}

      {/* Results toolbar (§1410-1420) — only once there is something to act on. */}
      {checkableCount > 0 && (
        <div className="pnl-toolbar pnl-toolbar--results">
          <label className="pnl-check" title="Select every result that can be acted on">
            <input
              type="checkbox"
              checked={allChecked}
              ref={(el) => {
                if (el) el.indeterminate = checked.size > 0 && !allChecked;
              }}
              onChange={(e) => checkEverything(e.target.checked)}
            />
            <span>All</span>
          </label>
          <span className="pnl-count">{checked.size} checked</span>
          <div className="pnl-menu-wrap">
            <button
              className="tool"
              disabled={!checked.size}
              onClick={() => setMenuOpen((v) => !v)}
              title="Commands that act on every checked result"
            >
              Check Options ▾
            </button>
            {menuOpen && (
              <div className="pnl-menu" role="menu">
                {mode === "visual" ? (
                  <button className="menu-item" role="menuitem" onClick={applyCountToChecked}>
                    Apply Count Measurement to Checked
                  </button>
                ) : (
                  <>
                    <button className="menu-item" role="menuitem" onClick={hyperlinkChecked}>
                      Hyperlink Checked
                    </button>
                    {TEXT_MARKUP_ORDER.map((style) => (
                      <button
                        key={style}
                        className="menu-item"
                        role="menuitem"
                        onClick={() => textMarkupChecked(style)}
                      >
                        {TEXT_MARKUP_LABEL[style]} Checked
                      </button>
                    ))}
                    <button
                      className="menu-item"
                      role="menuitem"
                      disabled
                      title={REPLACE_WHY}
                    >
                      Replace Checked — not built
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {report && (
        <p className="pnl-note" onClick={() => setReport(null)} title="Click to dismiss">
          {report}
        </p>
      )}

      <div className="pnl-body pnl-scroll">
        {mode === "visual" ? (
          !activeDoc ? (
            <p className="pnl-note">Open a document to search it.</p>
          ) : visualResults.length === 0 && status !== "running" ? (
            <p className="pnl-note">
              {template
                ? status === "done"
                  ? "No matches. Try lowering Accuracy, or enabling rotations if the symbol appears turned."
                  : "Area selected — choose Search."
                : "No area selected yet."}
            </p>
          ) : (
            <ul className="pnl-visual-results" role="list">
              {visualResults.map((h) => (
                <li key={h.id} className="pnl-search-row">
                  <input
                    type="checkbox"
                    className="pnl-search-check"
                    checked={checked.has(h.id)}
                    onChange={() => toggleChecked(h.id)}
                  />
                  <button
                    className={`pnl-visual-hit${h.id === activeId ? " sel" : ""}`}
                    onClick={() => goToVisual(h)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setRowMenu({
                        x: e.clientX,
                        y: e.clientY,
                        id: h.id,
                        checkable: true,
                        visual: true,
                        go: () => goToVisual(h),
                      });
                    }}
                    title={`Score ${h.score.toFixed(3)}${h.rotation ? `, rotated ${h.rotation}°` : ""}`}
                  >
                    {h.thumbnail ? (
                      <img className="pnl-visual-thumb" src={h.thumbnail} alt="" />
                    ) : (
                      <span className="pnl-visual-thumb" />
                    )}
                    <span className="pnl-search-page">
                      p. {resolvePageLabel(h.docId, h.page, null)}
                    </span>
                    <span className="pnl-search-text">
                      {Math.round(h.score * 100)}%{h.rotation ? ` · ${h.rotation}°` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : !activeDoc ? (
          <p className="pnl-note">Open a document to search it.</p>
        ) : status === "idle" ? (
          <p className="pnl-note">
            Type a term and press Enter. Text search reads the PDF's text layer — a scanned sheet has none until
            it's OCR'd.
          </p>
        ) : results.length === 0 && status !== "running" ? (
          <p className="pnl-note">No results for “{query}”.</p>
        ) : (
          groups.map((g) => (
            <div key={g.docId} className="pnl-search-group">
              {multiDoc && <div className="pnl-subhead">{g.name}</div>}
              <ul className="pnl-search-results" role="list">
                {g.hits.map((h) => (
                  <li key={h.id} className="pnl-search-row">
                    {/* §1414: only content-layer hits get a checkbox. A markup hit
                        shows a spacer, so the list stays aligned and the absence
                        reads as deliberate rather than missing. */}
                    {isCheckable(h) ? (
                      <input
                        type="checkbox"
                        className="pnl-search-check"
                        checked={checked.has(h.id)}
                        onChange={() => toggleChecked(h.id)}
                        onClick={(e) => e.stopPropagation()}
                        title="Include in Check Options commands"
                      />
                    ) : (
                      <span
                        className="pnl-search-check pnl-search-check--none"
                        title="Markup text isn't in the content layer, so bulk operations can't touch it"
                        aria-hidden="true"
                      />
                    )}
                    <button
                      className={`pnl-search-hit${h.id === activeId ? " sel" : ""}`}
                      onClick={() => goTo(h)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setRowMenu({
                          x: e.clientX,
                          y: e.clientY,
                          id: h.id,
                          checkable: isCheckable(h),
                          visual: false,
                          go: () => goTo(h),
                        });
                      }}
                      title={h.source === "markup" ? "Found in a markup — not in the PDF content layer" : undefined}
                    >
                      <span className="pnl-search-page">
                        {resolvePageLabel(h.docId, h.page, null)}
                      </span>
                      <span className="pnl-search-text">
                        {h.snippet.slice(0, h.snippetStart)}
                        <mark>{h.snippet.slice(h.snippetStart, h.snippetEnd)}</mark>
                        {h.snippet.slice(h.snippetEnd)}
                      </span>
                      {h.source === "markup" && <span className="pnl-search-src">markup</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
        {status === "done" && results.length > 0 && (
          <p className="pnl-note">
            {results.length} result{results.length === 1 ? "" : "s"}. Tick sheet references and use{" "}
            <strong>Check Options ▸ Hyperlink Checked</strong> to turn them into navigation. Visual search is
            the <strong>Visual</strong> tab above; Search &amp; Replace is a separate, unbuilt effort.
          </p>
        )}
      </div>
      {rowMenu && (
        <ContextMenu x={rowMenu.x} y={rowMenu.y} items={rowMenuItems(rowMenu)} onClose={() => setRowMenu(null)} />
      )}
    </div>
  );
}


function groupResults(
  results: SearchHit[],
  documents: { id: string; name: string }[],
): { docId: string; name: string; hits: SearchHit[] }[] {
  const out: { docId: string; name: string; hits: SearchHit[] }[] = [];
  for (const h of results) {
    let g = out.find((x) => x.docId === h.docId);
    if (!g) {
      const name = h.docId.startsWith(FILE_DOC_PREFIX)
        ? (h.docId.slice(FILE_DOC_PREFIX.length).split(/[\\/]/).pop() ?? "Document")
        : (documents.find((d) => d.id === h.docId)?.name ?? "Document");
      g = { docId: h.docId, name, hits: [] };
      out.push(g);
    }
    g.hits.push(h);
  }
  return out;
}
