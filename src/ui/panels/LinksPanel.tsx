import { useEffect, useMemo, useRef, useState } from "react";
import { PanelTitle } from "./PanelTitle";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { bus } from "../../ipc/bus";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { docRegistry } from "../../engine/documents/registry";
import { useLinksStore } from "../../state/linksStore";
import { history } from "../../engine/commands/history";
import { LinksCommand } from "../../engine/commands/linkCommands";
import { useSceneStore } from "../../state/sceneStore";
import { resolvePageLabel } from "../../state/pageModelStore";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, actionItem, uiItem, usePanelMenu } from "./panelMenu";
import { newId } from "../../engine/scene/markup";
import {
  linksBrokenByRename,
  matchesFilter,
  nextPlaceName,
  placeNameAvailable,
  placesByPage,
  type Hyperlink,
  type Place,
} from "../../engine/links/links";
import { describeFlagAction, type FlagAction, type FlagRect, type FlagView } from "../../engine/flags/flags";
import { runAction } from "../../engine/flags/runFlagAction";
import { hyperlinksFromUrlHits, urlPattern } from "../../engine/links/urlLinks";
import { DEFAULT_SEARCH_OPTIONS, runSearch, type SearchHit } from "../../engine/search/textSearch";
import { useShell } from "../shell/ShellContext";
import { redlineHost } from "../../licensing/redlineHost";
import { useAppStore } from "../../state/store";
import { launchExternal } from "../launchExternal";
import { FlagActionDialog } from "../FlagActionDialog";
import { confirmAction } from "../../state/confirmStore";
import { promptAction } from "../../state/promptStore";
import { cachedPageLabels, ensurePageLabels } from "../../engine/documents/registry";
import { usePageModelStore } from "../../state/pageModelStore";
import {
  buildAutoLinkRegex,
  collectAutoLinkTargets,
  hyperlinksFromAutoHits,
  type AutoLinkOptions,
} from "../../engine/links/autoLink";

/**
 * Links panel (Feature_list.md §1709-1740) — **two sections, by spec** (§1710).
 *
 * **Places** (§1714-1727) are named, reusable anchors: "defined and named
 * anchors that can be linked to quickly and easily, over and over". Grouped
 * under their page and expandable (§1717); a PDF authored elsewhere contributes
 * its Named Destinations (§1719).
 *
 * **Hyperlinks** (§1729-1740) are rectangles that navigate on click. Selecting
 * one jumps to it in the PDF (§1732).
 *
 * The rule worth knowing (§1725): **a link references a Place by NAME.** Moving a
 * Place keeps links working; renaming one breaks them — so renaming says exactly
 * which links it would break, rather than warning vaguely or silently orphaning
 * them.
 *
 * Links are followable: clicking one on the sheet runs its action (the same
 * runner flags use), and they export as PDF `/Link` annotations so they work in
 * Acrobat and Revu.
 *
 * Snapshot View actions pick a rectangle on the canvas via Get Rectangle (same
 * `snapshotregion` tool flags use). Batch Link (§378) ships under Automate ▸ Link…;
 * hyperlinking from the Folder panel (§1664) is planned separately. Hyperlink Checked
 * (§1420) lives in the Search panel; Create Hyperlinks from URLs (§569) is the
 * "From URLs" button below.
 */
export function LinksPanel({ api }: { api: DockviewPanelApi }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const shell = useShell();
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId));
  const links = useLinksStore((s) => s.ofDoc(activeDocId));
  const store = useLinksStore;

  const [tab, setTab] = useState<"links" | "places">("links");
  const [filter, setFilter] = useState("");
  /**
   * Two row TYPES in one panel, so the menu carries which one it was opened on.
   * A single `{x,y,id}` would have to guess, and a Place and a Hyperlink share
   * neither their verbs (Edit Place vs Edit Action) nor their delete call.
   */
  const [menu, setMenu] = useState<
    { x: number; y: number; kind: "place"; place: Place } | { x: number; y: number; kind: "link"; link: Hyperlink } | null
  >(null);
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const scanRunRef = useRef<{ cancel: () => void } | null>(null);
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoOpts, setAutoOpts] = useState<AutoLinkOptions>({
    sheets: true,
    pageRefs: true,
    places: true,
    urls: true,
  });
  const [sheetTargetCount, setSheetTargetCount] = useState(0);
  const [urlReport, setUrlReport] = useState<string | null>(null);

  useEffect(() => {
    scanRunRef.current?.cancel();
    scanRunRef.current = null;
    setScanning(false);
    setUrlReport(null);
  }, [activeDocId]);

  const snapshotTargets = async (docId: string, pageCount: number, ensurePdfLabels: boolean) => {
    const pdfLabels = ensurePdfLabels ? (await ensurePageLabels(docId)) ?? [] : cachedPageLabels(docId) ?? [];
    const entries = usePageModelStore.getState().modelOf(docId);
    const pageLabels = Array.from({ length: pageCount }, (_, i) => entries[i]?.label || pdfLabels[i]);
    const rt = docRegistry.get(docId);
    return collectAutoLinkTargets({
      pageCount,
      pageLabels,
      outline: rt?.outline,
      places: useLinksStore.getState().ofDoc(docId).places,
    });
  };

  const toggleAutoLink = () => {
    if (!autoOpen && activeDocId && doc) {
      const rt = docRegistry.get(activeDocId);
      const pdfLabels = cachedPageLabels(activeDocId) ?? [];
      const entries = usePageModelStore.getState().modelOf(activeDocId);
      const pageLabels = Array.from({ length: doc.pageCount }, (_, i) => entries[i]?.label || pdfLabels[i]);
      const targets = collectAutoLinkTargets({
        pageCount: doc.pageCount,
        pageLabels,
        outline: rt?.outline,
        places: links.places,
      });
      setSheetTargetCount(targets.sheets.length);
    }
    setAutoOpen((v) => !v);
  };

  /**
   * Auto-Link PDF — scan every page's text for sheet references, page/sheet
   * pointers, Named Places, and web URLs in one undoable pass.
   */
  const runAutoLink = async (optsOverride?: AutoLinkOptions) => {
    if (!activeDocId || !doc || scanning) return;
    const opts = optsOverride ?? autoOpts;
    setUrlReport(null);
    setScanning(true);
    setScanProgress({ done: 0, total: doc.pageCount });
    const docId = activeDocId;
    const targets = await snapshotTargets(docId, doc.pageCount, true);
    setSheetTargetCount(targets.sheets.length);
    const regex = buildAutoLinkRegex(targets, opts);
    if (!regex) {
      setScanning(false);
      setUrlReport("No matching sources available — add page labels, bookmarks, Places, or enable Page refs / Web URLs.");
      return;
    }

    const hits: SearchHit[] = [];
    const pages = Array.from({ length: doc.pageCount }, (_, i) => i);
    scanRunRef.current = runSearch(
      regex,
      { ...DEFAULT_SEARCH_OPTIONS, searchMarkups: false },
      [{ docId, pages }],
      {
        onHits: (h) => hits.push(...h),
        onProgress: (done, total) => setScanProgress({ done, total }),
        onDone: (cancelled) => {
          scanRunRef.current = null;
          setScanning(false);
          if (cancelled) {
            setUrlReport("Auto-link scan cancelled.");
            return;
          }
          const cur = useLinksStore.getState().ofDoc(docId);
          const stamp = Date.now();
          let i = 0;
          const res = hyperlinksFromAutoHits(
            hits,
            targets,
            doc.pageCount,
            cur.hyperlinks,
            () => `auto-${stamp}-${i++}`,
            opts,
          );
          if (res.links.length) {
            history.execute(
              new LinksCommand(docId, "Auto-Link PDF", () => {
                useLinksStore.getState().setDoc(docId, {
                  ...cur,
                  hyperlinks: [...cur.hyperlinks, ...res.links],
                });
              }),
            );
          }
          const parts = [`${res.links.length} hyperlink${res.links.length === 1 ? "" : "s"} created`];
          const breakdown: string[] = [];
          if (res.counts.sheets) breakdown.push(`${res.counts.sheets} sheet${res.counts.sheets === 1 ? "" : "s"}`);
          if (res.counts.pageRefs) breakdown.push(`${res.counts.pageRefs} page ref${res.counts.pageRefs === 1 ? "" : "s"}`);
          if (res.counts.places) breakdown.push(`${res.counts.places} Place${res.counts.places === 1 ? "" : "s"}`);
          if (res.counts.urls) breakdown.push(`${res.counts.urls} URL${res.counts.urls === 1 ? "" : "s"}`);
          if (breakdown.length) parts.push(`(${breakdown.join(", ")})`);
          if (res.duplicates) parts.push(`${res.duplicates} already linked`);
          if (!res.links.length && !res.duplicates) parts.push("no matching references found");
          setUrlReport(parts.join(" · "));
        },
      },
    );
  };

  /**
   * Create Hyperlinks from URLs (§569) — scan every page's text for web
   * addresses and turn each into a real link.
   */
  const createFromUrls = () => {
    if (!activeDocId || !doc || scanning) return;
    setUrlReport(null);
    setScanning(true);
    setScanProgress({ done: 0, total: doc.pageCount });
    const docId = activeDocId;
    const hits: SearchHit[] = [];
    const pages = Array.from({ length: doc.pageCount }, (_, i) => i);
    scanRunRef.current = runSearch(
      urlPattern(),
      { ...DEFAULT_SEARCH_OPTIONS, searchMarkups: false },
      [{ docId, pages }],
      {
        onHits: (h) => hits.push(...h),
        onProgress: (done, total) => setScanProgress({ done, total }),
        onDone: (cancelled) => {
          scanRunRef.current = null;
          setScanning(false);
          if (cancelled) return;
          const cur = useLinksStore.getState().ofDoc(docId);
          const stamp = Date.now();
          let i = 0;
          const { links: made, duplicates } = hyperlinksFromUrlHits(
            hits,
            cur.hyperlinks,
            () => `url-${stamp}-${i++}`,
          );
          if (made.length) {
            history.execute(
              new LinksCommand(docId, "Create hyperlinks from URLs", () => {
                useLinksStore.getState().setDoc(docId, {
                  ...cur,
                  hyperlinks: [...cur.hyperlinks, ...made],
                });
              }),
            );
          }
          const parts = [`${made.length} hyperlink${made.length === 1 ? "" : "s"} created`];
          if (duplicates) parts.push(`${duplicates} already linked`);
          if (!made.length && !duplicates) parts.push("no web addresses found in this document");
          setUrlReport(parts.join(" · "));
        },
      },
    );
  };
  const [collapsed, setCollapsed] = useState<Set<number>>(new Set());
  const [selPlace, setSelPlace] = useState<string | null>(null);
  const [selLink, setSelLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const groups = useMemo(
    () => placesByPage(links.places.filter((p) => matchesFilter(p.name, filter))),
    [links.places, filter],
  );
  const visibleLinks = useMemo(
    () =>
      links.hyperlinks.filter((h) =>
        matchesFilter(`${h.title ?? ""} ${describeFlagAction(h.action)}`, filter),
      ),
    [links.hyperlinks, filter],
  );

  /** §1723 Add Place — anchors at the center of the current page. */
  const addPlace = () => {
    if (!activeDocId || !doc) return;
    const rt = docRegistry.get(activeDocId);
    const ps = rt?.pageSizes.get(doc.currentPage) ?? rt?.pages.get(doc.currentPage);
    const place: Place = {
      id: newId(),
      name: nextPlaceName(links.places),
      page: doc.currentPage,
      x: (ps?.width ?? 612) / 2,
      y: (ps?.height ?? 792) / 2,
    };
    history.execute(
      new LinksCommand(activeDocId, "Add Place", () => {
        store.getState().addPlace(activeDocId, place);
      }),
    );
    setSelPlace(place.id);
    setTab("places");
  };

  const removePlaceById = (placeId: string) => {
    if (!activeDocId) return;
    history.execute(
      new LinksCommand(activeDocId, "Delete Place", () => {
        store.getState().removePlace(activeDocId, placeId);
      }),
    );
    if (selPlace === placeId) setSelPlace(null);
  };

  const removeLinkById = (linkId: string) => {
    if (!activeDocId) return;
    history.execute(
      new LinksCommand(activeDocId, "Delete hyperlink", () => {
        store.getState().removeHyperlink(activeDocId, linkId);
      }),
    );
    if (selLink === linkId) setSelLink(null);
  };

  /** §1725 Edit Place — renaming is the breaking edit, so it says what breaks. */
  const editPlace = async (p: Place) => {
    if (!activeDocId) return;
    if (p.fromPdf) {
      setError(`“${p.name}” is a Named Destination from the PDF — it can't be renamed here.`);
      return;
    }
    const next = await promptAction({
      title: "Rename Place",
      label: "Place name",
      initial: p.name,
      confirmLabel: "Save",
    });
    if (next === null) return;
    const name = next.trim();
    if (!name) return;
    if (!placeNameAvailable(links.places, name, p.id)) {
      setError(`A Place named “${name}” already exists.`);
      return;
    }
    const broken = linksBrokenByRename(links.hyperlinks, p, name);
    if (broken.length) {
      const ok = await confirmAction({
        message: `Renaming “${p.name}” to “${name}” will break ${broken.length} hyperlink${broken.length === 1 ? "" : "s"} that point at it. Rename anyway?`,
        confirmLabel: "Rename anyway",
      });
      if (!ok) return;
    }
    history.execute(
      new LinksCommand(activeDocId, "Rename Place", () => {
        store.getState().replacePlace(activeDocId, { ...p, name });
      }),
    );
  };

  const goToPlace = (p: Place) => {
    if (!activeDocId) return;
    setSelPlace(p.id);
    revealOnPage({
      docId: activeDocId,
      page: p.page,
      rect: { minX: p.x - 1, minY: p.y - 1, maxX: p.x + 1, maxY: p.y + 1 },
      mode: "center",
    });
  };

  /** §1732 selecting a hyperlink jumps to it in the PDF. */
  const goToLink = (h: Hyperlink) => {
    if (!activeDocId) return;
    setSelLink(h.id);
    revealOnPage({
      docId: activeDocId,
      page: h.page,
      rect: { minX: h.x, minY: h.y, maxX: h.x + h.width, maxY: h.y + h.height },
      mode: "center",
    });
  };

  /** Executes a hyperlink's target action (page/place/space/snapshot/URL jump). */
  const followLink = (h: Hyperlink) => {
    if (!activeDocId) return;
    setSelLink(h.id);
    const err = runAction(activeDocId, h.action, {
      openFile: shell.openRecent,
      openExternal: (url) =>
        launchExternal(url, () => redlineHost.openExternal(url), (m) =>
          useAppStore.getState().setError?.(m),
        ),
      fallbackPage: h.page,
    });
    if (err) setError(err);
  };

  /** §1736 Hyperlink — drag a rectangle on the sheet to define the clickable area. */
  const drawLink = () => {
    if (!activeDocId) return;
    useSceneStore.getState().setActiveTool("hyperlink");
  };

  /**
   * §1738 Edit Action — the SAME dialog flags use, so all six actions are
   * available and a hyperlink and a flag pointing at the same target behave
   * identically. The dialog is written against a FlagView, so a hyperlink is
   * presented as one (`linked: false`, which is what makes actions editable).
   */
  const [actionFor, setActionFor] = useState<Hyperlink | null>(null);
  const [pickedRect, setPickedRect] = useState<{ page: number; rect: FlagRect } | null>(null);
  const awaitingRect = useRef<Hyperlink | null>(null);

  useEffect(
    () =>
      bus.on("flags:snapshotPicked", (p) => {
        if (p.docId !== activeDocId || !awaitingRect.current) return;
        const target = awaitingRect.current;
        awaitingRect.current = null;
        useSceneStore.getState().setActiveTool("select");
        setPickedRect({ page: p.page, rect: p.rect });
        setActionFor(target);
      }),
    [activeDocId],
  );

  const openActionFor = (h: Hyperlink) => {
    setPickedRect(null);
    setActionFor(h);
  };

  const getRectangle = (h: Hyperlink) => {
    awaitingRect.current = h;
    setActionFor(null);
    setPickedRect(null);
    useSceneStore.getState().setActiveTool("snapshotregion");
  };
  const asFlagView = (h: Hyperlink): FlagView => ({
    key: h.id,
    linked: false,
    id: h.id,
    title: h.title || "Hyperlink",
    color: "#ef4a4a",
    bold: false,
    italic: false,
    page: h.page,
    action: h.action,
  });
  const applyAction = (h: Hyperlink, action: FlagAction) => {
    if (!activeDocId) return;
    history.execute(
      new LinksCommand(activeDocId, "Edit hyperlink action", () => {
        store.getState().replaceHyperlink(activeDocId, { ...h, action });
      }),
    );
  };

  const clearAllLinks = async () => {
    if (!activeDocId || !links.hyperlinks.length) return;
    const count = links.hyperlinks.length;
    const ok = await confirmAction({
      message: `Delete all ${count} hyperlink${count === 1 ? "" : "s"} in this document?`,
      confirmLabel: "Delete All",
    });
    if (!ok) return;
    history.execute(
      new LinksCommand(activeDocId, "Delete all hyperlinks", () => {
        const cur = useLinksStore.getState().ofDoc(activeDocId);
        useLinksStore.getState().setDoc(activeDocId, { ...cur, hyperlinks: [] });
      }),
    );
    setSelLink(null);
  };

  const toggle = (page: number) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(page)) next.delete(page);
      else next.add(page);
      return next;
    });

  /** Places: primary · CRUD · the panel verb that creates one. */
  const placeMenuItems = (pl: Place): ContextMenuItem[] => [
    { label: "Go to Place", onClick: () => goToPlace(pl) },
    { label: "Edit Place…", separatorBefore: true, onClick: () => void editPlace(pl) },
    {
      label: "Delete",
      onClick: () => removePlaceById(pl.id),
      disabled: !activeDocId,
    },
    { label: "Add Place", separatorBefore: true, onClick: addPlace, disabled: !activeDocId },
  ];

  /** Hyperlinks: same shape, different verbs — Edit Action is what a link has
   *  instead of a rename, because §1729's link IS its action. */
  const linkMenuItems = (h: Hyperlink): ContextMenuItem[] => [
    { label: "Follow link", onClick: () => followLink(h) },
    { label: "Go to link", onClick: () => goToLink(h) },
    { label: "Edit Action…", separatorBefore: true, onClick: () => openActionFor(h) },
    {
      label: "Delete",
      onClick: () => removeLinkById(h.id),
      disabled: !activeDocId,
    },
    { label: "Add Link", separatorBefore: true, onClick: drawLink, disabled: !activeDocId },
    {
      label: scanning ? "Scanning…" : "Auto-Link PDF…",
      onClick: () => void runAutoLink(),
      disabled: scanning || !activeDocId,
    },
    {
      label: "From URLs",
      onClick: createFromUrls,
      disabled: scanning || !activeDocId,
    },
    ...(links.hyperlinks.length > 0
      ? [{ label: "Delete All Links…", separatorBefore: true, onClick: () => void clearAllLinks() }]
      : []),
  ];

  /**
   * The BACKGROUND menu — the three ways this panel makes something, on a
   * surface that is entirely empty until one of them is used.
   *
   * ⚠ Both sub-lists' create verbs are here, not just the one under the cursor.
   * The body scrolls Places and Hyperlinks together, so a hit test would make
   * the menu depend on which half of a shared scroll the cursor happened to be
   * over — a distinction the panel draws nowhere else.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    uiItem(
      "Add Place",
      "§1723 anchors a Place at the centre of the page being viewed and names it " +
        "from the existing ones (`nextPlaceName`). There is no `place.create` action — " +
        "`link.create` makes a HYPERLINK — and inventing one to satisfy the rule would " +
        "add an MCP tool nothing has asked for.",
      addPlace,
      { disabled: !activeDocId, title: activeDocId ? "Define a Place on this page" : "Open a document first" },
    ),
    actionItem("tool.setActive", { tool: "hyperlink" }, {
      label: "New hyperlink",
      separatorBefore: true,
      disabled: !activeDocId,
      title: activeDocId ? "Then drag a rectangle over the clickable area" : "Open a document first",
    }),
    uiItem(
      scanning ? "Scanning…" : "Hyperlinks from URLs",
      "`createFromUrls` drives the panel's own progress and error surface — the " +
        "`scanning` flag this label reads. `link.batchCreate` is the scriptable form " +
        "of the same sweep and is what an AI client should call; what the panel needs " +
        "is the one that reports back into it.",
      () => void createFromUrls(),
      { disabled: scanning || !activeDocId, title: "Scan every page for web addresses" },
    ),
  ];

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.links" /></span>
        <span className="pnl-count">{links.places.length + links.hyperlinks.length}</span>
      </div>

      {error && <p className="pnl-note err" onClick={() => setError(null)}>{error}</p>}

      {activeDocId && (
        <>
          <div className="pnl-toolbar pnl-mode-row" role="tablist" aria-label="Links view">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "links"}
              className={`tool${tab === "links" ? " sel" : ""}`}
              onClick={() => setTab("links")}
            >
              Hyperlinks ({links.hyperlinks.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "places"}
              className={`tool${tab === "places" ? " sel" : ""}`}
              onClick={() => setTab("places")}
            >
              Places ({links.places.length})
            </button>
          </div>
          <div className="pnl-toolbar">
            <input
              type="text"
              className="pnl-search-input"
              placeholder={tab === "links" ? "Filter hyperlinks…" : "Filter Places…"}
              aria-label={tab === "links" ? "Filter hyperlinks" : "Filter Places"}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            {filter && (
              <button type="button" className="tool" onClick={() => setFilter("")} aria-label="Clear filter" title="Clear">
                ×
              </button>
            )}
          </div>
        </>
      )}

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {!activeDocId ? (
          <p className="pnl-note">Open a document to add hyperlinks or Places.</p>
        ) : tab === "places" ? (
          <>
            <div className="pnl-toolbar">
              <button className="tool" onClick={addPlace} title="Define a Place on this page">Add Place</button>
              <button
                className="tool"
                disabled={!selPlace}
                onClick={() => {
                  const p = links.places.find((x) => x.id === selPlace);
                  if (p) void editPlace(p);
                }}
                title="Rename selected Place"
              >
                Edit Place
              </button>
              <button
                className="tool"
                disabled={!selPlace}
                onClick={() => selPlace && removePlaceById(selPlace)}
              >
                Delete
              </button>
            </div>

            {groups.length === 0 ? (
              <p className="pnl-note">
                {filter.trim()
                  ? "No Places match that filter."
                  : "No Places. Add a named location to link to from hyperlinks or flags."}
              </p>
            ) : (
              groups.map((g) => (
                <div key={g.page}>
                  <button className="pnl-flag-row" onClick={() => toggle(g.page)}>
                    <span className="pnl-flag-label">
                      {collapsed.has(g.page) ? "▸" : "▾"} p. {resolvePageLabel(activeDocId, g.page, null)}
                    </span>
                    <span className="pnl-flag-page">{g.places.length}</span>
                  </button>
                  {!collapsed.has(g.page) && (
                    <ul className="pnl-flags" role="list">
                      {g.places.map((p) => (
                        <li key={p.id}>
                          <button
                            className={`pnl-flag-row${p.id === selPlace ? " sel" : ""}`}
                            onClick={() => goToPlace(p)}
                            onDoubleClick={() => void editPlace(p)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setSelPlace(p.id);
                              setMenu({ x: e.clientX, y: e.clientY, kind: "place", place: p });
                            }}
                            title={p.fromPdf ? "Named Destination from the PDF" : "Go to this Place"}
                          >
                            <span className="pnl-flag-label">{p.name}</span>
                            {p.fromPdf && <span className="pnl-search-src">pdf</span>}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))
            )}
          </>
        ) : (
          <>
            <div className="pnl-toolbar">
              <button className="tool" onClick={drawLink} title="Drag a rectangle on the page">Add Link</button>
              <button
                className="tool"
                disabled={!selLink}
                onClick={() => {
                  const h = links.hyperlinks.find((x) => x.id === selLink);
                  if (h) openActionFor(h);
                }}
                title="Edit click action"
              >
                Edit Action
              </button>
              <button
                className="tool"
                disabled={!selLink}
                onClick={() => selLink && removeLinkById(selLink)}
                title="Delete selected hyperlink"
              >
                Delete
              </button>
              <button
                className={`tool${autoOpen ? " sel" : ""}`}
                disabled={!activeDocId}
                onClick={toggleAutoLink}
                title="Auto-create hyperlinks across the entire PDF"
              >
                {scanning ? `Scanning (${scanProgress.done}/${scanProgress.total})…` : "Auto-Link…"}
              </button>
            </div>
            {autoOpen && (
              <div className="pnl-autolink">
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    checked={autoOpts.sheets}
                    onChange={(e) => setAutoOpts((o) => ({ ...o, sheets: e.target.checked }))}
                  />
                  Sheet numbers ({sheetTargetCount})
                </label>
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    checked={autoOpts.pageRefs}
                    onChange={(e) => setAutoOpts((o) => ({ ...o, pageRefs: e.target.checked }))}
                  />
                  Page / Sheet refs (“Page 5”, “Sheet 12”)
                </label>
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    checked={autoOpts.places}
                    onChange={(e) => setAutoOpts((o) => ({ ...o, places: e.target.checked }))}
                  />
                  Places ({links.places.length})
                </label>
                <label className="pnl-check">
                  <input
                    type="checkbox"
                    checked={autoOpts.urls}
                    onChange={(e) => setAutoOpts((o) => ({ ...o, urls: e.target.checked }))}
                  />
                  Web URLs (http / www)
                </label>
                <div className="pnl-autolink-actions">
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    disabled={
                      scanning || (!autoOpts.sheets && !autoOpts.pageRefs && !autoOpts.places && !autoOpts.urls)
                    }
                    title={
                      !autoOpts.sheets && !autoOpts.pageRefs && !autoOpts.places && !autoOpts.urls
                        ? "Select at least one link source above"
                        : "Scan every page and create matching hyperlinks"
                    }
                    onClick={() => void runAutoLink()}
                  >
                    {scanning ? `Scanning ${scanProgress.done}/${scanProgress.total}…` : "Run Auto-Link"}
                  </button>
                  {scanning ? (
                    <button
                      type="button"
                      className="tool"
                      onClick={() => scanRunRef.current?.cancel()}
                      title="Cancel auto-link scan"
                    >
                      Cancel
                    </button>
                  ) : links.hyperlinks.length > 0 ? (
                    <button
                      type="button"
                      className="tool"
                      onClick={() => void clearAllLinks()}
                      title="Delete all hyperlinks in this document"
                    >
                      Delete All
                    </button>
                  ) : null}
                </div>
              </div>
            )}
            {urlReport && <div className="pnl-note" onClick={() => setUrlReport(null)}>{urlReport}</div>}

            {visibleLinks.length === 0 ? (
              <p className="pnl-note">
                {filter.trim()
                  ? "No hyperlinks match that filter."
                  : <>No hyperlinks. Click <strong>Add Link</strong> and drag on the page.</>}
              </p>
            ) : (
              <ul className="pnl-flags" role="list">
                {visibleLinks.map((h) => (
                  <li key={h.id}>
                    <button
                      className={`pnl-flag-row${h.id === selLink ? " sel" : ""}`}
                      onClick={() => goToLink(h)}
                      onDoubleClick={() => followLink(h)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setSelLink(h.id);
                        setMenu({ x: e.clientX, y: e.clientY, kind: "link", link: h });
                      }}
                      title={describeFlagAction(h.action)}
                    >
                      <span className="pnl-flag-label">{h.title || describeFlagAction(h.action)}</span>
                      <span className="pnl-flag-page">p. {resolvePageLabel(activeDocId, h.page, null)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.kind === "place" ? placeMenuItems(menu.place) : linkMenuItems(menu.link)}
          onClose={() => setMenu(null)}
        />
      )}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />

      <FlagActionDialog
        flag={actionFor ? asFlagView(actionFor) : null}
        dialogTitle="Link Action"
        pageCount={doc?.pageCount ?? 1}
        pickedRect={pickedRect}
        onGetRectangle={() => actionFor && getRectangle(actionFor)}
        onClose={() => {
          setActionFor(null);
          setPickedRect(null);
        }}
        onApply={(a) => actionFor && applyAction(actionFor, a)}
      />
    </div>
  );
}
