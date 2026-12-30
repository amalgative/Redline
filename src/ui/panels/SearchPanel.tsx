import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../useT";
import { PanelTitle } from "./PanelTitle";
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
  captureVisualTemplatePatch,
  runMultiSymbolVisualSearch,
  runVisualSearch,
  suggestColor,
  templatePreview as makeTemplatePreview,
  type VisualHit,
  type VisualSearchTarget,
} from "../../engine/search/visualSearch";
import type { Gray } from "../../engine/search/visualMatch";
import { AddMarkupsCommand, ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import {
  bucketAutoCountByConfidence,
  buildAutoCountVerifyPrompt,
  buildAutoCountVisionPrompt,
  filterAndSelectAutoCountHits,
  parseAutoCountVerifyDecisions,
  summarizeAutoCountProposal,
  visualHitKey,
} from "../../engine/ai/autoCountProposal";
import { buildAutoCountCropsFromCanvases } from "../../engine/ai/autoCountCrop";
import { docRegistry } from "../../engine/documents/registry";
import { conductor } from "../../engine/conductor/conductor";
import { history } from "../../engine/commands/history";
import { LinksCommand } from "../../engine/commands/linkCommands";
import { hyperlinksForCheckedHits } from "../../engine/search/hyperlinkChecked";
import { textMarkupsForCheckedHits } from "../../engine/search/textMarkupChecked";
import { newId, type CountStyle, type LegendMarkup, type Markup, type TextMarkupStyle } from "../../engine/scene/markup";
import {
  buildAutoCountMarkups,
  buildMultiSymbolAutoCountMarkups,
  filterVisualHitsByMinScore,
  groupVisualHits,
  mergeLegendSubjects,
  type AutoCountConfig,
  type VisualSortMode,
} from "../../engine/search/visualGroup";
import {
  BUILTIN_TRADE_VISUAL_PACKS,
  decodeGrayPatch,
  deleteVisualTemplate,
  encodeGrayPatch,
  importVisualTemplatePack,
  loadTradeVisualPack,
  removeSymbolFromVisualTemplate,
  saveSymbolToVisualTemplate,
  serializeVisualTemplatePack,
  setActiveVisualTemplate,
  useVisualTemplateStore,
} from "../../state/visualTemplateStore";
import { resolveAssemblies } from "../../engine/measure/assemblies";
import { useSettingsStore } from "../../state/settingsStore";
import { TAKEOFF_TOOLS } from "../../engine/toolbox/takeoffCatalog";
import { addToMyTools } from "../../engine/toolbox/toolbox";
import { boxFromHitRect, redactionFields } from "../../engine/redaction/redactionMark";
import { currentAuthor } from "../../state/authorStore";
import { useLinksStore } from "../../state/linksStore";
import { runSearch, searchRegex, type SearchHit, type SearchTarget } from "../../engine/search/textSearch";
import {
  formatPreindexStatus,
  startBackgroundSetPreindex,
  type SetPreindexHandle,
  type SetPreindexProgress,
} from "../../engine/search/setPreindex";
import {
  FILE_DOC_PREFIX,
  collectFolderFiles,
  formatExternalSearchNote,
  runExternalSearch,
} from "../../engine/search/unopenedSearch";
import { readUnopenedDocumentBytes, readUnopenedMarkups } from "../../ipc/readUnopenedDoc";
import { searchTargetsForScope } from "../../engine/search/scope";
import { resolvePageLabel } from "../../state/pageModelStore";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { bus } from "../../ipc/bus";
import {
  listDirectory,
  pickFolder,
  pickSaveAnyFile,
  writeFileBytes,
} from "../../ipc/commands";
import { browserDirDisplayPath } from "../../ipc/browserFiles";
import { PdfJsRenderer } from "../../engine/render/PdfJsRenderer";
import { useRecentFilesStore } from "../../state/recentFilesStore";
import { useShell } from "../shell/ShellContext";
import { useSetsStore } from "../../state/setsStore";
import { Toggle } from "../common/Toggle";
import { Select } from "../common/Select";
import { ColorField } from "../common/ColorField";
import { useColorFieldText } from "../colorFieldText";
import { sortSetEntries } from "../../engine/sets/sets";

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
 * Note: Replace Checked is not offered here because replacing PDF content
 * text reliably requires re-parsing content streams and subsetted embedded
 * fonts often lack glyphs for replacement characters (`replaceBlocked.test.ts`).
 */

/** §1426-1432 in the spec's own order, with the labels it uses. */
const TEXT_MARKUP_ORDER: TextMarkupStyle[] = ["highlight", "underline", "squiggly", "strikeout"];
const TEXT_MARKUP_LABEL: Record<TextMarkupStyle, string> = {
  highlight: "Highlight",
  underline: "Underline",
  squiggly: "Squiggly",
  strikeout: "Strikethrough",
};

const SCOPES: SearchScope[] = ["document", "page", "openDocs", "set", "recents", "folder"];

const COUNT_STYLE_OPTIONS: { value: CountStyle; label: string }[] = [
  { value: "dot", label: "Dot" },
  { value: "checkmark", label: "Checkmark" },
  { value: "cross", label: "Cross" },
  { value: "star", label: "Star" },
  { value: "triangle", label: "Triangle" },
  { value: "square", label: "Square" },
];

const TAKEOFF_COUNT_PRESETS = TAKEOFF_TOOLS.filter((t) => t.baseTool === "count");

export function SearchPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastQueryRef = useRef("");
  const checkMenuRef = useRef<HTMLDivElement>(null);
  const preindexHandleRef = useRef<SetPreindexHandle | null>(null);
  const [preindexState, setPreindexState] = useState<SetPreindexProgress>({
    status: "idle",
    indexed: 0,
    total: 0,
    newlyIndexed: 0,
    elapsedMs: 0,
  });

  const [docRev, setDocRev] = useState(0);
  void docRev;
  useEffect(() => {
    const bump = () => setDocRev((n) => n + 1);
    const offBytes = bus.on("document:bytesChanged", bump);
    const offPages = bus.on("pages:changed", bump);
    return () => {
      offBytes();
      offPages();
      preindexHandleRef.current?.cancel();
    };
  }, []);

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
    externalNote,
    setQuery,
    setScope,
    setFolderPath,
    setIncludeSubfolders,
    setOptions,
    setActive,
    setExternalNote,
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

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (checkMenuRef.current && !checkMenuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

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
  /** User-marked negative example patches ("Not This") to suppress false positives. */
  const [negativePatches, setNegativePatches] = useState<Gray[]>([]);
  /** §1394 — what Limit by Selection did on the last run, shown beside the
   *  toggle. A scan has no vector objects to filter, and an option that
   *  silently did nothing looks exactly like one that worked. */
  const [limitNote, setLimitNote] = useState<string | null>(null);
  /** Options collapsed away — they're set once and then in the way. */
  const [showOptions, setShowOptions] = useState(false);
  /** Auto-Count styling & preset controls (Takeoff Hanger / custom count settings). */
  const [showAutoCount, setShowAutoCount] = useState(false);
  const [countPresetId, setCountPresetId] = useState("");
  const [countSubject, setCountSubject] = useState("Visual search");
  const [countLabel, setCountLabel] = useState("");
  const [countColor, setCountColor] = useState("#e5484d");
  const [countStyle, setCountStyle] = useState<CountStyle>("dot");
  const [groupAsOne, setGroupAsOne] = useState(false);
  const [countAssemblyId, setCountAssemblyId] = useState("");
  const takeoffAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);
  const availableAssemblies = useMemo(() => resolveAssemblies(takeoffAssemblies), [takeoffAssemblies]);
  const [selectedTradePack, setSelectedTradePack] = useState(BUILTIN_TRADE_VISUAL_PACKS[0]?.id ?? "");
  const visualPackImportRef = useRef<HTMLInputElement>(null);
  /** Visual results filtering & grouping (synced with `useSearchStore.visualMinScore`). */
  const visualMinScore = useSearchStore((s) => s.visualMinScore);
  const setVisualMinScore = useSearchStore((s) => s.setVisualMinScore);
  const minScorePct = Math.round(visualMinScore * 100);
  const setMinScorePct = (pct: number) => setVisualMinScore(pct / 100);
  const [visualSort, setVisualSort] = useState<VisualSortMode>("page");
  /** Saved multi-symbol Count Templates + Dynamic Legend linking. */
  const templates = useVisualTemplateStore((s) => s.templates);
  const activeTemplateId = useVisualTemplateStore((s) => s.activeTemplateId);
  const [showTemplates, setShowTemplates] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [autoLinkLegend, setAutoLinkLegend] = useState(true);
  const [visibleLimit, setVisibleLimit] = useState(200);
  const pendingHitsRef = useRef<SearchHit[]>([]);
  const flushTimerRef = useRef<number | null>(null);

  const flushQueuedHits = () => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (pendingHitsRef.current.length > 0) {
      addHits(pendingHitsRef.current.splice(0));
    }
  };

  const queueHits = (hits: SearchHit[]) => {
    if (!hits.length) return;
    pendingHitsRef.current.push(...hits);
    if (flushTimerRef.current === null) {
      flushTimerRef.current = window.setTimeout(() => {
        flushTimerRef.current = null;
        if (pendingHitsRef.current.length > 0) {
          addHits(pendingHitsRef.current.splice(0));
        }
      }, 60);
    }
  };

  useEffect(() => {
    return () => {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      pendingHitsRef.current = [];
    };
  }, []);
  const activeTemplate = useMemo(
    () => templates.find((t) => t.id === activeTemplateId) ?? null,
    [templates, activeTemplateId],
  );
  const symbolSubjectMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of templates) {
      for (const s of t.symbols) map.set(s.id, s.subject);
    }
    return map;
  }, [templates]);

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

  const resolveVisualTargets = (): VisualSearchTarget[] => {
    const active: VisualSearchTarget[] = targets
      .filter((t) => t.pages.length > 0)
      .map((t) => ({ docId: t.docId, pages: t.pages }));
    if (active.length > 0) return active;
    if (!activeDocId) return [];
    const fallback = targets.find((t) => t.docId === activeDocId)?.pages ?? [];
    return fallback.length ? [{ docId: activeDocId, pages: fallback }] : [];
  };

  const startVisual = () => {
    if (!activeDocId || !template) return;
    const visualTargets = resolveVisualTargets();
    const totalPages = visualTargets.reduce((n, t) => n + t.pages.length, 0);
    if (!totalPages) return;
    setLimitNote(null);
    const run = runVisualSearch(
      activeDocId,
      template.page,
      template.rect,
      visualTargets,
      { ...visual, ...(negativePatches.length ? { negatives: negativePatches } : {}) },
      {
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
      },
    );
    beginVisual(run, totalPages);
  };

  /** Jump to a visual match. */
  const goToVisual = (h: VisualHit) => {
    setActive(h.id);
    useDocumentsStore.getState().setActiveDoc(h.docId);
    revealOnPage({ docId: h.docId, page: h.page, rect: h.bounds, mode: "center" });
  };

  const visibleVisualResults = useMemo(
    () => filterVisualHitsByMinScore(visualResults, minScorePct / 100),
    [visualResults, minScorePct],
  );
  const [visualVerifyNote, setVisualVerifyNote] = useState<string | null>(null);
  const [visualVerifying, setVisualVerifying] = useState(false);
  const verifyBorderlineVisualHits = async () => {
    const buckets = bucketAutoCountByConfidence(visibleVisualResults);
    if (buckets.medium.length === 0) {
      setVisualVerifyNote("No borderline (65–84%) hits to verify.");
      return;
    }
    setVisualVerifying(true);
    setVisualVerifyNote(null);
    const applyOfflineCutoff = () => {
      const next = new Set(checked);
      let rejected = 0;
      for (const h of buckets.medium) {
        if (h.score < 0.75) {
          next.delete(h.id);
          rejected++;
        }
      }
      useSearchStore.getState().setCheckedIds(next);
      setVisualVerifyNote(`Local cutoff (≥75%) applied; unchecked ${rejected} borderline hit(s).`);
    };
    try {
      const validIds = new Set(buckets.medium.map((h) => h.id));
      const activeDocId = activeDoc?.id;
      const crops = buildAutoCountCropsFromCanvases(
        buckets.medium,
        (pg) => {
          const canvas = document.querySelector<HTMLCanvasElement>(".viewport canvas");
          const sz = activeDocId ? docRegistry.get(activeDocId)?.pageSizes.get(pg) : undefined;
          if (!canvas || !sz || activeDoc?.currentPage !== pg) return null;
          return { canvas, widthPt: sz.width, heightPt: sz.height };
        },
        12,
      );
      const refCrop = buckets.high[0]
        ? buildAutoCountCropsFromCanvases(
            [buckets.high[0]],
            (pg) => {
              const canvas = document.querySelector<HTMLCanvasElement>(".viewport canvas");
              const sz = activeDocId ? docRegistry.get(activeDocId)?.pageSizes.get(pg) : undefined;
              if (!canvas || !sz || activeDoc?.currentPage !== pg) return null;
              return { canvas, widthPt: sz.width, heightPt: sz.height };
            },
            1,
          )[0]
        : undefined;
      const visionPayload =
        refCrop && crops.length > 0
          ? buildAutoCountVisionPrompt(refCrop, crops, "matched symbol")
          : null;
      const res = await conductor.dispatch("ai.ask", {
        prompt: visionPayload ? visionPayload.prompt : buildAutoCountVerifyPrompt(buckets.medium, "matched symbol"),
        ...(visionPayload ? { images: visionPayload.images } : {}),
      });
      if (res.ok) {
        const text =
          typeof (res.result as { text?: unknown } | undefined)?.text === "string"
            ? (res.result as { text: string }).text
            : "";
        const decisions = parseAutoCountVerifyDecisions(text, validIds);
        if (decisions.size > 0) {
          const next = new Set(checked);
          let rejected = 0;
          for (const [id, keep] of decisions) {
            if (!keep) {
              next.delete(id);
              rejected++;
            }
          }
          useSearchStore.getState().setCheckedIds(next);
          setVisualVerifyNote(`AI reviewed ${decisions.size} borderline hit(s); unchecked ${rejected}.`);
          return;
        }
      }
      applyOfflineCutoff();
    } catch {
      applyOfflineCutoff();
    } finally {
      setVisualVerifying(false);
    }
  };
  const visualGroups = useMemo(
    () => groupVisualHits(visibleVisualResults, visualSort),
    [visibleVisualResults, visualSort],
  );

  const markHitAsNegative = async (hit: VisualHit) => {
    const captured = await captureVisualTemplatePatch(hit.docId, hit.page, hit.bounds, {
      searchMarkups: visual.searchMarkups,
      color: visual.color,
    });
    if (!captured) {
      setReport("Could not capture negative example patch.");
      return;
    }
    setNegativePatches((prev) => [...prev, captured.gray]);
    if (checked.has(hit.id)) {
      const next = new Set(checked);
      next.delete(hit.id);
      useSearchStore.getState().setCheckedIds(next);
    }
    setReport("Added negative example — re-run Search to reject similar lookalikes.");
  };

  const applyTakeoffPreset = (presetId: string) => {
    setCountPresetId(presetId);
    const tool = TAKEOFF_COUNT_PRESETS.find((t) => t.id === presetId);
    if (!tool) return;
    setCountSubject(tool.subject ?? tool.name);
    setCountLabel(tool.label ?? "");
    setCountColor(tool.style?.strokeColor ?? "#e5484d");
  };

  const saveCountPresetToToolbox = () => {
    const subject = countSubject.trim() || "Visual search";
    const label = countLabel.trim();
    addToMyTools({
      id: newId(),
      name: subject,
      baseTool: "count",
      subject,
      ...(label ? { label } : {}),
      style: { strokeColor: countColor, strokeWidth: 2 },
    });
    setReport(`Saved "${subject}" count preset to My Tools.`);
  };

  const saveSymbolToTemplate = async () => {
    if (!activeDocId || !template) return;
    const captured = await captureVisualTemplatePatch(activeDocId, template.page, template.rect, {
      searchMarkups: visual.searchMarkups,
      color: visual.color,
      limitBySelection: visual.limitBySelection,
    });
    if (!captured) return;
    const enc = encodeGrayPatch(captured.gray);
    const subject = countSubject.trim() || "Visual search";
    const name = templateName.trim() || activeTemplate?.name || "Takeoff Symbols";
    const saved = saveSymbolToVisualTemplate(
      name,
      {
        subject,
        label: countLabel.trim(),
        color: countColor,
        countStyle,
        groupAsOne,
        previewDataUrl: captured.previewDataUrl,
        patchWidth: enc.width,
        patchHeight: enc.height,
        patchGrayBase64: enc.base64,
        ...(countAssemblyId ? { assemblyId: countAssemblyId } : {}),
      },
      !templateName.trim() && activeTemplate ? activeTemplate.id : undefined,
    );
    setShowTemplates(true);
    setReport(`Saved "${subject}" into template "${saved.name}".`);
  };

  const startTemplateVisualSearch = () => {
    if (!activeTemplate || activeTemplate.symbols.length === 0) return;
    const visualTargets = resolveVisualTargets();
    const totalPages = visualTargets.reduce((n, t) => n + t.pages.length, 0);
    if (!totalPages) return;
    setLimitNote(null);
    const decoded = activeTemplate.symbols.map((s) => ({
      id: s.id,
      gray: decodeGrayPatch(s),
    }));
    const run = runMultiSymbolVisualSearch(
      visualTargets,
      decoded,
      [],
      { ...visual, ...(negativePatches.length ? { negatives: negativePatches } : {}) },
      {
        onHits: (hits) => addVisualHits(hits),
        onProgress: (done, all) => setProgress(done, all),
        onDone: (cancelled) => finish(cancelled),
      },
    );
    beginVisual(run, totalPages);
  };

  const syncLinkedLegend = (docId: string, addedSubjects: readonly string[]) => {
    const subjects = mergeLegendSubjects([], addedSubjects);
    if (!subjects.length) return;
    const legendName = activeTemplate?.name || "Visual Search Count";
    const page = useDocumentsStore.getState().documents.find((d) => d.id === docId)?.currentPage ?? 0;
    const scene = useSceneStore.getState().scenes[docId];
    const existing = scene?.markups.find(
      (m): m is LegendMarkup =>
        m.type === "legend" && m.page === page && m.scope === "toolset" && m.toolSetName === legendName,
    );
    if (existing) {
      const merged = mergeLegendSubjects(existing.toolSubjects ?? [], subjects);
      if (merged.length !== (existing.toolSubjects ?? []).length) {
        history.execute(new ModifyMarkupsCommand(docId, [existing], [{ ...existing, toolSubjects: merged }]));
      }
      return;
    }
    bus.emit("legend:place", { scope: "toolset", toolSubjects: subjects, toolSetName: legendName });
  };

  /**
   * §1400 — Apply Count Measurement to Checked. Drops a count markup at the
   * centre of every ticked match, which is the whole point of visual search in a
   * takeoff: find the symbol, count it, and have the total flow to the panel.
   */
  const applyCountToChecked = () => {
    setMenuOpen(false);
    const picked = visibleVisualResults.filter((h) => checked.has(h.id));
    if (!picked.length) {
      setReport("No checked results.");
      return;
    }
    const fallback: AutoCountConfig = {
      subject: countSubject,
      label: countLabel,
      color: countColor,
      countStyle,
      groupAsOne,
      author: currentAuthor(),
      ...(countAssemblyId ? { assemblyId: countAssemblyId } : {}),
    };
    const bySymbol = new Map<string, AutoCountConfig>();
    for (const t of templates) {
      for (const s of t.symbols) {
        bySymbol.set(s.id, {
          subject: s.subject,
          label: s.label,
          color: s.color,
          countStyle: s.countStyle,
          groupAsOne: s.groupAsOne,
          author: currentAuthor(),
          ...(s.assemblyId ? { assemblyId: s.assemblyId } : countAssemblyId ? { assemblyId: countAssemblyId } : {}),
        });
      }
    }
    const byDoc = new Map<string, VisualHit[]>();
    for (const h of picked) {
      let arr = byDoc.get(h.docId);
      if (!arr) {
        arr = [];
        byDoc.set(h.docId, arr);
      }
      arr.push(h);
    }

    let totalApplied = 0;
    for (const [docId, docHits] of byDoc.entries()) {
      const activeLayerId = useSceneStore.getState().scenes[docId]?.activeLayerId ?? null;
      const hasTemplateHits = docHits.some((h) => !!h.symbolId);
      const markups = hasTemplateHits
        ? buildMultiSymbolAutoCountMarkups(docHits, bySymbol, fallback, () => activeLayerId)
        : buildAutoCountMarkups(docHits, fallback, () => activeLayerId);
      if (!markups.length) continue;
      // Through the command stack, so one Ctrl+Z takes back each document's batch.
      history.execute(new AddMarkupsCommand(docId, markups as never, "Apply Auto-Count"));
      totalApplied += markups.length;
      if (autoLinkLegend) {
        syncLinkedLegend(
          docId,
          markups.map((m) => m.subject),
        );
      }
    }
    const docNote = byDoc.size > 1 ? ` across ${byDoc.size} documents` : "";
    setReport(`${totalApplied} count measurement${totalApplied === 1 ? "" : "s"} applied${docNote}.`);
  };
  const applyCountRef = useRef(applyCountToChecked);
  applyCountRef.current = applyCountToChecked;
  useEffect(() => bus.on("search:applyAutoCount", () => applyCountRef.current()), []);

  /** What's on, for the collapsed Options row — hiding a setting must not hide
   *  that it's active, or a search behaves oddly with no visible reason. */
  const visualSummary = useMemo(() => {
    const on = [`${Math.round(visual.sensitivity * 100)}%`];
    if (visual.searchMarkups) on.push("markups");
    if (visual.rotations) on.push("rotations");
    if (visual.color) on.push("color");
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

  // Every visible visual match is actionable (§1400); only content-layer text hits are.
  const checkableCount = useMemo(
    () => (mode === "visual" ? visibleVisualResults.length : results.filter(isCheckable).length),
    [mode, results, visibleVisualResults],
  );
  const checkedActionCount = useMemo(() => {
    if (mode !== "visual") return checked.size;
    return visibleVisualResults.filter((h) => checked.has(h.id)).length;
  }, [mode, checked, visibleVisualResults]);
  const allChecked = checkableCount > 0 && checkedActionCount === checkableCount;
  const checkEverything = (on: boolean) => {
    if (mode !== "visual") return checkAll(on);
    useSearchStore.setState({ checked: on ? new Set(visibleVisualResults.map((h) => h.id)) : new Set<string>() });
  };
  const checkAboveScore = (pct: number) => {
    const matches = filterVisualHitsByMinScore(visualResults, pct / 100);
    useSearchStore.setState({ checked: new Set(matches.map((h) => h.id)) });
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
          ? "Skipped: can't mark text inside markups."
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
    if (duplicates) parts.push(`${duplicates} skipped (already linked)`);
    if (unresolved.length) {
      parts.push(
        `${unresolved.length} term${unresolved.length === 1 ? "" : "s"} matched no sheet ` +
          `(${unresolved.slice(0, 3).join(", ")}${unresolved.length > 3 ? "…" : ""})`,
      );
    }
    setReport(parts.join(" · "));
  };

  const redactChecked = () => {
    setMenuOpen(false);
    if (!activeDocId) return;
    const hits = results.filter((h) => checked.has(h.id) && h.docId === activeDocId);
    if (!hits.length) {
      setReport("No checked results on this document.");
      return;
    }
    const author = currentAuthor();
    const activeLayerId = useSceneStore.getState().scenes[activeDocId]?.activeLayerId ?? null;
    const now = Date.now();
    const marks: Markup[] = [];
    for (const h of hits) {
      if (h.source !== "page") continue;
      for (const r of h.rects) {
        const box = boxFromHitRect(h.page, r);
        if (!box) continue;
        marks.push({
          id: newId(),
          layerId: activeLayerId,
          author,
          createdAt: now,
          ...redactionFields(box),
        } as Markup);
      }
    }
    if (!marks.length) {
      setReport("No page text geometry in checked results.");
      return;
    }
    history.execute(new AddMarkupsCommand(activeDocId, marks, "Mark search results for redaction"));
    setReport(
      `Marked ${marks.length} box${marks.length === 1 ? "" : "es"} from ${hits.length} match${hits.length === 1 ? "" : "es"} for redaction. Apply in Redaction panel.`,
    );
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
    lastQueryRef.current = query;
    pendingHitsRef.current = [];
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    setVisibleLimit(200);
    if (scope === "recents" || scope === "folder") {
      if (!searchRegex(query, options)) return;
      let cancelled = false;
      const staticPaths =
        scope === "recents"
          ? [...new Set(recentFiles.map((r) => r.path).filter((p) => /\.(pdf|amed)$/i.test(p)))]
          : [];
      const extRun = runExternalSearch(
        query,
        options,
        staticPaths,
        {
          openDocs: documents.map((d) => ({
            id: d.id,
            path: d.path,
            amedPath: d.amedPath,
            pageCount: d.pageCount,
          })),
          runOpenSearch: (openTargets, openCb) => runSearch(query, options, openTargets, openCb),
          readPdfBytes: readUnopenedDocumentBytes,
          loadMarkups: readUnopenedMarkups,
          createRenderer: () => new PdfJsRenderer(),
          ...(scope === "folder" && folderPath
            ? {
                resolveSources: () =>
                  collectFolderFiles(folderPath, {
                    recursive: includeSubfolders,
                    isCancelled: () => cancelled,
                    listDirectory,
                  }),
              }
            : {}),
        },
        {
          onHits: (hits) => queueHits(hits),
          onProgress: (done, all) => setProgress(done, all),
          onDone: (wasCancelled, summary) => {
            flushQueuedHits();
            setExternalNote(formatExternalSearchNote(summary));
            finish(wasCancelled, extRun);
          },
        },
      );
      const origCancel = extRun.cancel;
      extRun.cancel = () => {
        cancelled = true;
        origCancel();
      };
      begin(extRun, 1);
      return;
    }

    if (!targets.length) return;
    const total = targets.reduce((n, t) => n + t.pages.length, 0);
    const run = runSearch(query, options, targets, {
      onHits: (hits) => queueHits(hits),
      onProgress: (done, all) => setProgress(done, all),
      onDone: (cancelled) => {
        flushQueuedHits();
        finish(cancelled, run);
      },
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
      const visualHit = visualResults.find((h) => h.id === m.id);
      if (visualHit) {
        items.push({
          label: "Mark Not This (Reject Similar)",
          separatorBefore: true,
          onClick: () => void markHitAsNegative(visualHit),
        });
      }
      items.push({
        label: `Apply Count Measurement to Checked (${checkedActionCount})`,
        separatorBefore: true,
        onClick: applyCountToChecked,
        disabled: !checkedActionCount,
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
        label: "Mark Checked for Redaction",
        separatorBefore: true,
        onClick: redactChecked,
        disabled: !checked.size,
      });
    }
    return items;
  };

  const goTo = (h: SearchHit) => {
    setActive(h.id);
    if (h.docId.startsWith(FILE_DOC_PREFIX)) {
      void shell.openRecent(h.docId.slice(FILE_DOC_PREFIX.length), h.page, h.bounds);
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

  // Results are grouped by document, then page (§1362), windowed to keep large bid sets responsive.
  const visibleResults = useMemo(() => results.slice(0, visibleLimit), [results, visibleLimit]);
  const groups = useMemo(() => groupResults(visibleResults, documents), [visibleResults, documents]);
  const multiDoc = groups.length > 1;

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.search" /></span>
        <span className="pnl-count" role="status" aria-live="polite">
          {mode === "visual"
            ? minScorePct > 0 && visibleVisualResults.length !== visualResults.length
              ? `${visibleVisualResults.length}/${visualResults.length}`
              : visualResults.length
            : results.length}
        </span>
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
          title={tr("search.visualTitle")}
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
                      title={tr("search.colorTolerance")}
                    />
                  </span>
                )}
              </div>
            </div>
          )}

          <div className="pnl-toolbar">
            <button className="tool" onClick={pickSymbol} disabled={!activeDocId}>
              {tr("search.selectArea")}
            </button>
            <button
              className={`tool${showColors && visual.color ? " sel" : ""}`}
              onClick={() => setShowColors((v) => !v)}
              disabled={!visual.color}
              title={
                visual.color
                  ? "Adjust color tolerance"
                  : "Turn on Filter by Color first"
              }
            >
              Adjust Colors
            </button>
            <button className="tool" onClick={reset} disabled={status === "idle" && !visualResults.length}>
              {tr("search.clear")}
            </button>
            <button className="btn" onClick={startVisual} disabled={!template || status === "running"}>
              Search
            </button>
          </div>

          <Select<SearchScope>
            className="pnl-search-scope"
            value={scope}
            onChange={setScope}
            options={SCOPES.map((s) => ({
              value: s,
              disabled: !!SEARCH_SCOPE_DEFERRED[s] || s === "recents" || s === "folder",
              label:
                SEARCH_SCOPE_LABELS[s] +
                (s === "recents" || s === "folder"
                  ? " — text search only"
                  : SEARCH_SCOPE_DEFERRED[s]
                    ? " — not available"
                    : ""),
            }))}
          />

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
            <label title={tr("search.accuracyTitle")}>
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
              title={tr("search.includeMarkups")}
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
                  ? "Match by color"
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
                  ? "Ignore vector lines extending outside selection"
                  : "Select an area first"
              }
              note={limitNote ?? undefined}
            />
          </div>)}

          <button
            className="pnl-disclosure"
            aria-expanded={showAutoCount}
            onClick={() => setShowAutoCount((v) => !v)}
          >
            <span className="pnl-disclosure-caret" aria-hidden="true">{showAutoCount ? "▾" : "▸"}</span>
            Auto-Count
            {!showAutoCount && (
              <span className="pnl-disclosure-summary">
                {countSubject.trim() || "Visual search"} · {countStyle}
              </span>
            )}
          </button>

          {showAutoCount && (
            <div className="pnl-search-opts pnl-visual-opts">
              <label title={tr("search.presetTitle")}>
                <span>Preset</span>
                <Select
                  className="pnl-search-scope"
                  value={countPresetId}
                  onChange={applyTakeoffPreset}
                  options={[
                    { value: "", label: tr("search.customCount") },
                    ...TAKEOFF_COUNT_PRESETS.map((t) => ({ value: t.id, label: t.name })),
                  ]}
                />
              </label>
              <label title={tr("search.countSubjectTitle")}>
                <span>Subject</span>
                <input
                  type="text"
                  className="pnl-search-input"
                  value={countSubject}
                  onChange={(e) => setCountSubject(e.target.value)}
                  placeholder={tr("search.visualPlaceholder")}
                />
              </label>
              <label title={tr("search.optLabelTitle")}>
                <span>Label</span>
                <input
                  type="text"
                  className="pnl-search-input"
                  value={countLabel}
                  onChange={(e) => setCountLabel(e.target.value)}
                  placeholder={tr("search.optional")}
                />
              </label>
              <label title={tr("search.glyphTitle")}>
                <span>Style</span>
                <Select<CountStyle>
                  className="pnl-search-scope"
                  value={countStyle}
                  onChange={setCountStyle}
                  options={COUNT_STYLE_OPTIONS}
                />
              </label>
              <div title={tr("search.countColorTitle")} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span>Colour</span>
                <ColorField
                  text={colorFieldText}
                  allowNone={false}
                  ariaLabel="Count marker colour"
                  value={countColor}
                  onChange={(v) => v && setCountColor(v)}
                />
              </div>
              <label title={tr("search.assemblyLinkTitle")} style={{ flex: "1 1 100%", minWidth: 0 }}>
                <span>Assembly</span>
                <span data-testid="visual-autocount-assembly" style={{ flex: 1, minWidth: 0, display: "inline-flex" }}>
                  <Select
                    className="pnl-search-scope"
                    value={countAssemblyId}
                    onChange={setCountAssemblyId}
                    options={[
                      { value: "", label: "None" },
                      ...availableAssemblies.map((a) => ({ value: a.id, label: a.name })),
                    ]}
                  />
                </span>
              </label>
              <label title={tr("search.groupBatchTitle")}>
                <input
                  type="checkbox"
                  checked={groupAsOne}
                  onChange={(e) => setGroupAsOne(e.target.checked)}
                />
                Group batch
              </label>
              <label title={tr("search.autoLegendTitle")}>
                <input
                  type="checkbox"
                  checked={autoLinkLegend}
                  onChange={(e) => setAutoLinkLegend(e.target.checked)}
                />
                Auto-link Dynamic Legend
              </label>
              <div className="pnl-toolbar">
                <button
                  className="tool"
                  onClick={saveCountPresetToToolbox}
                  title={tr("search.saveMyToolsTitle")}
                >
                  Save to My Tools
                </button>
                <button
                  className="tool"
                  disabled={!activeDocId}
                  onClick={() => {
                    if (!activeDocId) return;
                    const subjects =
                      activeTemplate?.symbols.map((s) => s.subject) ?? [countSubject.trim() || "Visual search"];
                    syncLinkedLegend(activeDocId, subjects);
                  }}
                  title={tr("search.syncLegendTitle")}
                >
                  Place / Update Legend
                </button>
              </div>
            </div>
          )}

          <button
            className="pnl-disclosure"
            aria-expanded={showTemplates}
            onClick={() => setShowTemplates((v) => !v)}
          >
            <span className="pnl-disclosure-caret" aria-hidden="true">{showTemplates ? "▾" : "▸"}</span>
            Count Templates
            {!showTemplates && (
              <span className="pnl-disclosure-summary">
                {activeTemplate ? `${activeTemplate.name} (${activeTemplate.symbols.length})` : `${templates.length} saved`}
              </span>
            )}
          </button>

          {showTemplates && (
            <div className="pnl-search-opts pnl-visual-opts" data-testid="visual-count-templates">
              <div className="pnl-toolbar">
                <Select
                  className="pnl-search-scope"
                  value={activeTemplateId}
                  onChange={setActiveVisualTemplate}
                  ariaLabel="Saved visual count template"
                  options={[
                    { value: "", label: tr("search.newTemplate") },
                    ...templates.map((t) => ({ value: t.id, label: `${t.name} (${t.symbols.length})` })),
                  ]}
                />
                <button
                  className="tool"
                  disabled={!template || !activeDocId}
                  onClick={() => void saveSymbolToTemplate()}
                  title={tr("search.saveSymbolTitle")}
                >
                  + Save Symbol
                </button>
              </div>
              <input
                type="text"
                className="pnl-search-input"
                value={templateName}
                onChange={(e) => setTemplateName(e.target.value)}
                placeholder={activeTemplate ? `Rename or new template (${activeTemplate.name})` : "Template name (e.g. Electrical)"}
              />
              <div className="pnl-toolbar">
                <span data-testid="visual-trade-pack-select">
                  <Select
                    className="pnl-search-scope"
                    value={selectedTradePack}
                    onChange={setSelectedTradePack}
                    ariaLabel="Trade starter pack"
                    options={BUILTIN_TRADE_VISUAL_PACKS.map((p) => ({ value: p.id, label: p.name }))}
                  />
                </span>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="visual-trade-pack-load"
                  onClick={() => {
                    const loaded = loadTradeVisualPack(selectedTradePack);
                    if (loaded) setReport(`Loaded "${loaded.name}" (${loaded.symbols.length} symbols).`);
                  }}
                >
                  Load Pack
                </button>
              </div>
              <div className="pnl-toolbar">
                <input
                  ref={visualPackImportRef}
                  type="file"
                  accept=".json,.amvc.json"
                  className="pnl-hidden-file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = "";
                    if (!file) return;
                    void file.text().then((txt) => {
                      const imported = importVisualTemplatePack(txt);
                      setReport(
                        imported
                          ? `Imported ${imported.length} template${imported.length === 1 ? "" : "s"} from ${file.name}.`
                          : "Invalid .amvc.json visual template pack.",
                      );
                    });
                  }}
                />
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="visual-pack-import"
                  onClick={() => visualPackImportRef.current?.click()}
                >
                  Import .amvc…
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="visual-pack-export"
                  disabled={templates.length === 0}
                  onClick={() => {
                    void (async () => {
                      const list = activeTemplate ? [activeTemplate] : templates;
                      const out = await pickSaveAnyFile(`${(activeTemplate?.name || "visual-templates").replace(/\W+/g, "-").toLowerCase()}.amvc.json`);
                      if (!out) return;
                      await writeFileBytes(out, new TextEncoder().encode(serializeVisualTemplatePack(list)), "application/json");
                      setReport(`Exported ${list.length} template${list.length === 1 ? "" : "s"} to ${out}.`);
                    })();
                  }}
                >
                  Export .amvc…
                </button>
              </div>
              {activeTemplate && activeTemplate.symbols.length > 0 && (
                <>
                  <div className="pnl-visual-chips">
                    {activeTemplate.symbols.map((s) => (
                      <span
                        key={s.id}
                        className="pnl-visual-chip"
                        style={{ ["--chip-color" as string]: s.color }}
                      >
                        <span className="pnl-visual-chip-swatch" />
                        {s.previewDataUrl ? (
                          <img className="pnl-visual-chip-thumb" src={s.previewDataUrl} alt="" />
                        ) : null}
                        <span>{s.subject}</span>
                        <button
                          type="button"
                          className="pnl-linkbtn"
                          aria-label={`Remove ${s.subject}`}
                          onClick={() => removeSymbolFromVisualTemplate(activeTemplate.id, s.id)}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                  <div className="pnl-toolbar">
                    <button
                      className="btn"
                      disabled={!activeDocId || status === "running"}
                      onClick={startTemplateVisualSearch}
                    >
                      Search Template ({activeTemplate.symbols.length})
                    </button>
                    <button
                      type="button"
                      className="tool"
                      onClick={() => deleteVisualTemplate(activeTemplate.id)}
                    >
                      Delete
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {visualResults.length > 0 && (
            <div className="pnl-search-opts pnl-visual-opts">
              <label title={tr("search.minScoreTitle")}>
                <span>Min score</span>
                <input
                  type="range"
                  min={0}
                  max={95}
                  step={5}
                  value={minScorePct}
                  onChange={(e) => setMinScorePct(Number(e.target.value))}
                />
                <span className="pnl-search-page">{minScorePct ? `${minScorePct}%` : "All"}</span>
              </label>
              <div className="pnl-toolbar">
                <Select<VisualSortMode>
                  className="pnl-search-scope"
                  value={visualSort}
                  onChange={setVisualSort}
                  title={tr("search.sortTitle")}
                  options={[
                    { value: "page", label: tr("search.sortByPage") },
                    { value: "score", label: tr("search.sortBestScore") },
                  ]}
                />
                <button
                  className="tool"
                  onClick={() => checkAboveScore(minScorePct || 80)}
                  title={`Check all matches ≥ ${minScorePct || 80}%`}
                >
                  Check ≥ {minScorePct || 80}%
                </button>
                <span className="pnl-search-page" data-testid="visual-review-summary">
                  {(() => {
                    const excluded = new Set(
                      visibleVisualResults.filter((h) => !checked.has(h.id)).map(visualHitKey),
                    );
                    const { candidates, selected } = filterAndSelectAutoCountHits(visibleVisualResults, {
                      minScore: minScorePct / 100,
                      excludedKeys: excluded,
                    });
                    const summary = summarizeAutoCountProposal(candidates, selected);
                    return `${summary.selected}/${summary.total}`;
                  })()}
                </span>
              </div>
              {(() => {
                const buckets = bucketAutoCountByConfidence(visibleVisualResults);
                return (
                  <div className="pnl-toolbar" data-testid="visual-confidence-tiers">
                    <span className="form-resp-pill" title={tr("search.scoreHighTitle")}>High: {buckets.high.length}</span>
                    <span className="form-resp-pill" title={tr("search.scoreMedTitle")}>Med: {buckets.medium.length}</span>
                    <span className="form-resp-pill" title={tr("search.scoreLowTitle")}>Low: {buckets.low.length}</span>
                    {buckets.medium.length > 0 && (
                      <button
                        type="button"
                        className="tool"
                        data-testid="visual-verify-borderline"
                        disabled={visualVerifying}
                        onClick={() => void verifyBorderlineVisualHits()}
                        title={tr("search.aiVerifyTitle")}
                      >
                        {visualVerifying ? "Verifying…" : "AI Verify Borderline"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="tool"
                      data-testid="visual-add-negative"
                      disabled={!visibleVisualResults.some((h) => h.id === activeId)}
                      onClick={() => {
                        const hit = visibleVisualResults.find((h) => h.id === activeId);
                        if (hit) void markHitAsNegative(hit);
                      }}
                      title={tr("search.markNegativeTitle")}
                    >
                      Mark Not This
                    </button>
                    {negativePatches.length > 0 && (
                      <button
                        type="button"
                        className="pnl-linkbtn"
                        data-testid="visual-clear-negatives"
                        onClick={() => setNegativePatches([])}
                        title={tr("search.clearNegativesTitle")}
                      >
                        {negativePatches.length} excluded ×
                      </button>
                    )}
                    {visualVerifyNote && <span className="pnl-note">{visualVerifyNote}</span>}
                  </div>
                );
              })()}
            </div>
          )}

          {!template && (
            <p className="pnl-note">
              Click <strong>Select an Area</strong> and drag around a symbol to search.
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
          placeholder={tr("search.findText")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              // Re-run when the query changed; step through hits when unchanged.
              if (status === "done" && results.length && query === lastQueryRef.current) {
                step(e.shiftKey ? -1 : 1);
              } else {
                start();
              }
            } else if (e.key === "Escape") {
              reset();
            }
          }}
        />
        <Select<SearchScope>
          className="pnl-search-scope"
          value={scope}
          onChange={setScope}
          title={tr("search.whereToSearch")}
          options={SCOPES.map((s) => ({
            value: s,
            disabled: !!SEARCH_SCOPE_DEFERRED[s],
            label: SEARCH_SCOPE_LABELS[s] + (SEARCH_SCOPE_DEFERRED[s] ? " — not available" : ""),
          }))}
        />
        {scope !== "recents" && scope !== "folder" && targets.length > 0 && (
          <div className="pnl-toolbar">
            <button
              type="button"
              className="tool"
              data-testid="search-preindex-btn"
              title={tr("search.preindexTitle")}
              onClick={() => {
                if (preindexState.status === "indexing") {
                  preindexHandleRef.current?.cancel();
                  return;
                }
                preindexHandleRef.current?.cancel();
                preindexHandleRef.current = startBackgroundSetPreindex(targets, (p) => setPreindexState(p));
              }}
            >
              {preindexState.status === "indexing" ? "Stop Index" : "Pre-Index"}
            </button>
            {preindexState.status !== "idle" && (
              <span className="hint" role="status" aria-live="polite" data-testid="search-preindex-badge">
                {formatPreindexStatus(preindexState)}
              </span>
            )}
          </div>
        )}
        {scope === "set" && !targets.length && (
          <p className="pnl-note">
            {openSet
              ? "No pages in this Set belong to an open document — open the files to search them."
              : "No Set is open. Create one in the Sets panel."}
          </p>
        )}
        {scope === "recents" && !recentFiles.some((r) => /\.(pdf|amed)$/i.test(r.path)) && (
          <p className="pnl-note">No recent PDF or .amed files recorded yet.</p>
        )}
        {scope === "folder" && (
          <div className="pnl-toolbar">
            <button
              className="tool"
              onClick={() => void pickFolder().then((dir) => dir && setFolderPath(dir))}
              title={tr("search.pickFolderTitle")}
            >
              Choose Folder…
            </button>
            {folderPath && (
              <span className="pnl-search-src" title={browserDirDisplayPath(folderPath)}>
                {browserDirDisplayPath(folderPath).split(/[\\/]/).pop() || browserDirDisplayPath(folderPath)}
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
          <label title={tr("search.searchPagesTitle")}>
            <input
              type="checkbox"
              checked={options.searchPages}
              onChange={(e) => setOptions({ searchPages: e.target.checked })}
            />
            Pages
          </label>
          <label title={tr("search.searchMarkupsTitle")}>
            <input
              type="checkbox"
              checked={options.searchMarkups}
              onChange={(e) => setOptions({ searchMarkups: e.target.checked })}
            />
            Markups
          </label>
          <label title={tr("search.caseTitle")}>
            <input
              type="checkbox"
              checked={options.caseSensitive}
              onChange={(e) => setOptions({ caseSensitive: e.target.checked })}
            />
            Case
          </label>
          <label title={tr("search.wholeWordsTitle")}>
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
            disabled={scope !== "folder"}
            note={scope === "folder" ? undefined : "Folder scope"}
            title={tr("search.subfoldersTitle")}
          />
        </div>)}

        <div className="pnl-toolbar">
          <button
            className="btn"
            onClick={start}
            disabled={
              !query.trim() ||
              (scope === "recents"
                ? !recentFiles.some((r) => /\.(pdf|amed)$/i.test(r.path))
                : scope === "folder"
                  ? !folderPath
                  : !targets.length)
            }
          >
            Search
          </button>
          <button className="tool" onClick={() => step(-1)} disabled={!results.length} title={tr("search.prevHit")}>
            ‹
          </button>
          <button className="tool" onClick={() => step(1)} disabled={!results.length} title={tr("search.nextHit")}>
            ›
          </button>
          <button
            className="tool"
            onClick={() => {
              if (status === "running") {
                reset();
              } else {
                reset();
                setQuery("");
              }
            }}
            disabled={status === "idle" && !results.length && !query}
          >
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
          <label className="pnl-check" title={tr("search.selectAllActionable")}>
            <input
              type="checkbox"
              checked={allChecked}
              ref={(el) => {
                if (el) el.indeterminate = checkedActionCount > 0 && !allChecked;
              }}
              onChange={(e) => checkEverything(e.target.checked)}
            />
            <span>All</span>
          </label>
          <span className="pnl-count" role="status" aria-live="polite">{checkedActionCount} checked</span>
          {mode === "visual" && (
            <button
              className="btn"
              disabled={!checkedActionCount}
              onClick={applyCountToChecked}
              title={tr("search.applyCountTitle")}
            >
              Apply Count ({checkedActionCount})
            </button>
          )}
          <div className="pnl-menu-wrap" ref={checkMenuRef}>
            <button
              className="tool"
              disabled={!checkedActionCount}
              onClick={() => setMenuOpen((v) => !v)}
              title={tr("search.checkOptsTitle")}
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
                    <button className="menu-item" role="menuitem" onClick={redactChecked}>
                      Mark Checked for Redaction
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {report && (
        <p className="pnl-note" onClick={() => setReport(null)} title={tr("search.dismissReport")}>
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
                  ? "No matches. Try lower Accuracy or enable rotations."
                  : "Ready — click Search."
                : "No area selected yet."}
            </p>
          ) : visibleVisualResults.length === 0 ? (
            <p className="pnl-note">
              No matches at ≥ {minScorePct}%. Lower Min score to see all {visualResults.length}.
            </p>
          ) : (
            visualGroups.map((g) => {
              const multiVisualDoc = new Set(visualGroups.map((x) => x.docId)).size > 1;
              const groupDocName = multiVisualDoc
                ? (documents.find((d) => d.id === g.docId)?.name ?? g.docId)
                : "";
              const allPageChecked = g.hits.every((h) => checked.has(h.id));
              const somePageChecked = !allPageChecked && g.hits.some((h) => checked.has(h.id));
              const togglePage = (on: boolean) => {
                const next = new Set(checked);
                for (const h of g.hits) {
                  if (on) next.add(h.id);
                  else next.delete(h.id);
                }
                useSearchStore.setState({ checked: next });
              };
              return (
                <div key={`${g.docId}:${g.page}`} className="pnl-search-group">
                  <div className="pnl-subhead pnl-toolbar">
                    <label className="pnl-check" title={tr("search.pageCheckTitle")}>
                      <input
                        type="checkbox"
                        checked={allPageChecked}
                        ref={(el) => {
                          if (el) el.indeterminate = somePageChecked;
                        }}
                        onChange={(e) => togglePage(e.target.checked)}
                      />
                      <span>
                        {groupDocName ? `${groupDocName} · ` : ""}p. {resolvePageLabel(g.docId, g.page, null)} ({g.hits.length})
                      </span>
                    </label>
                  </div>
                  <ul className="pnl-visual-results" role="list">
                    {g.hits.map((h) => (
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
                            {h.symbolId && symbolSubjectMap.get(h.symbolId)
                              ? `${symbolSubjectMap.get(h.symbolId)} · `
                              : ""}
                            {Math.round(h.score * 100)}%{h.rotation ? ` · ${h.rotation}°` : ""}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })
          )
        ) : !activeDoc && scope !== "recents" && scope !== "folder" ? (
          <p className="pnl-note">Open a document to search it.</p>
        ) : status === "idle" ? (
          <p className="pnl-note">
            {scope === "folder" && !folderPath
              ? "Choose a folder above, then enter text to search."
              : "Enter text to search. (Scanned pages need OCR.)"}
          </p>
        ) : results.length === 0 && status !== "running" ? (
          <>
            <p className="pnl-note">No results for “{query}”.</p>
            {externalNote && <p className="pnl-note">{externalNote}</p>}
          </>
        ) : (
          <>
            {externalNote && status !== "running" && <p className="pnl-note">{externalNote}</p>}
            {groups.map((g) => (
            <div key={g.docId} className="pnl-search-group">
              {(multiDoc || scope === "recents" || scope === "folder") && (
                <div className="pnl-subhead">{g.name}</div>
              )}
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
                        title={tr("search.includeInCmdTitle")}
                      />
                    ) : (
                      <span
                        className="pnl-search-check pnl-search-check--none"
                        title={
                          h.docId.startsWith(FILE_DOC_PREFIX)
                            ? "Open this file to run bulk actions on its hits"
                            : "Bulk actions apply to page text only"
                        }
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
            ))}
            {results.length > visibleLimit && (
              <div className="pnl-btnrow">
                <button
                  type="button"
                  className="tool"
                  data-testid="search-show-more"
                  onClick={() => setVisibleLimit((n) => n + 200)}
                >
                  Show more results ({results.length - visibleLimit} remaining)
                </button>
              </div>
            )}
          </>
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
