import { useEffect, useMemo, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { useStitchStore } from "../../state/stitchStore";
import { useSceneStore } from "../../state/sceneStore";
import {
  matchToOptions,
  pageContents,
  partnerOf,
  stitchPages,
} from "../../engine/pages/stitchDoc";
import { solveStitch, stitchProblemPages, STITCH_PROBLEM_TEXT } from "../../engine/pages/stitch";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, actionItem, uiItem, usePanelMenu } from "./panelMenu";
import { planStitch } from "../../engine/pages/stitchCompose";
import { drawStitchPreview } from "../../engine/render/stitchPreview";
import { renderStitched } from "../../engine/render/stitchRender";
import { rasterizeSheets } from "../../engine/pages/stitchRaster";
import { createStitchedDrawing } from "../../engine/pages/stitchRun";
import { resolvePageLabel } from "../../state/pageModelStore";
import { Toggle } from "../common/Toggle";
import { StitchAppearanceDialog } from "../StitchAppearanceDialog";
import { matchlineStyle, regionStyle } from "../../engine/pages/stitchStyle";

/**
 * Stitching panel (Feature_list.md §1742-1760).
 *
 * "An overview of all sheets within your PDF that you intend to combine. You can
 * view the regions and matchlines across your PDF." One row per page carrying
 * anything; expand a row (§1747) to see its regions and matchlines (§1749),
 * rename a matchline (§1753), point it at one on another page (§1755), toggle
 * Include markups (§1757) and Erase All (§1759).
 *
 * ⚠ **Every edit goes through `engine/pages/stitchDoc.ts`**, never inline here.
 * The pairing rules are the reason: re-pointing Match to must RELEASE both
 * matchlines' previous partners, or the page becomes reachable by two chains and
 * `solveStitch` drops it — a sheet vanishing from a dropdown that looked like it
 * replaced a value.
 *
 * ⚠ **Deliberate gap:** §1764-1785 configure a region or matchline by selecting
 * it and using the Properties panel. These are not markups (see `stitchDoc.ts`
 * for why), so their appearance is set from "Appearance…" on their row here
 * instead (`StitchAppearanceDialog.tsx`, 2026-10-02 — this line said they drew
 * with a fixed appearance until then). Recorded in ROADMAP.
 *
 * ⚠ **This docstring used to say the drawing tools and the composed render were
 * not built. Both are, and were when it was written** — `Add Region` /
 * `Add Matchline` set the `stitchregion` and `matchline` tools below, and
 * `renderStitched` + `rasterizeSheets` paint the sheets into the layout.
 * `tools/canvas-drive/probe-stitching.mjs` drives the whole path and reads the
 * composited page ink straight off the canvas. Corrected 2026-08-05.
 */
export function StitchingPanel({ api }: { api: DockviewPanelApi }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const doc = useStitchStore((s) => s.ofDoc(activeDocId));
  const store = useStitchStore();
  const showOnSheet = useStitchStore((s) => s.showOnSheet);
  const setShowOnSheet = useStitchStore((s) => s.setShowOnSheet);
  /** §1762 — which region or matchline's appearance is open. Ids only; see `styled`. */
  const [styling, setStyling] = useState<{ kind: "region" | "matchline"; id: string } | null>(null);

  /** §1747 — "By default, all pages are collapsed." */
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const pages = useMemo(() => stitchPages(doc), [doc]);

  /**
   * What the solver makes of the current layout, keyed by page.
   *
   * ⚠ Recomputed from the model rather than stored. A cached problem list goes
   * stale the moment a pairing changes, and a stale "this page is unreachable"
   * beside a page that is now fine is worse than not saying anything.
   */
  const problems = useMemo(() => {
    if (!doc.matchlines.length) return new Map<number, string[]>();
    const root = pages[0] ?? 0;
    const layout = solveStitch(doc.matchlines, doc.pairs, root);
    const byPage = new Map<number, string[]>();
    for (const p of layout.problems) {
      // ⚠⚠ Through `stitchProblemPages`, NOT `"page" in p ? … : find(p.id)`.
      // That test was true of four kinds out of five: `length-mismatch` names a
      // PAIR and carries neither a page nor an id, so it fell through both
      // branches and was dropped in silence — the one message that explains a
      // scale difference never reached a screen, and the user got `unreachable`
      // ("no matchline connecting it") instead, which is false when a pairing
      // exists and was refused.
      for (const page of stitchProblemPages(p, doc.matchlines)) {
        const list = byPage.get(page) ?? [];
        list.push(STITCH_PROBLEM_TEXT[p.kind]);
        byPage.set(page, list);
      }
    }
    return byPage;
  }, [doc, pages]);

  // ⚠ Prefixed. `resolvePageLabel` returns the document's own label — often just
  // "1" — and a bare "1" sitting beside "1 region · 1 matchline" reads as another
  // count rather than as the sheet. Reads correctly for lettered labels too
  // ("Page A-01"), which is why the prefix is unconditional.
  /**
   * The layout preview.
   *
   * ⚠ This is NOT the composed drawing — it shows where each sheet lands and
   * which seams are joined, and does not rasterize the pages. The full-fidelity
   * output is the one part this harness cannot verify (trap 11), so the
   * schematic ships first and the raster stays a separate, thin step.
   */
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** Off by default: rasterizing every sheet is seconds of work on a real set,
   *  and the schematic is what you look at while pairing. */
  const [showSheets, setShowSheets] = useState(false);
  const [renderNote, setRenderNote] = useState<string | null>(null);
  /** §279 — making the stitched drawing: busy, then what it left out (never silent). */
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<{ ok: boolean; text: string[] } | null>(null);
  /** Region and matchline sub-rows share a menu; the kind picks the verbs. */
  const [menu, setMenu] = useState<
    | { x: number; y: number; kind: "region"; id: string }
    | { x: number; y: number; kind: "matchline"; id: string; name: string }
    | null
  >(null);
  const plan = useMemo(() => {
    if (!doc.matchlines.length && !doc.regions.length) return null;
    return planStitch(doc, solveStitch(doc.matchlines, doc.pairs, pages[0] ?? 0));
  }, [doc, pages]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const ctx2d = c.getContext("2d");
    if (!ctx2d) return;
    // Sized from the element so the preview follows the docked panel's width.
    const w = Math.max(1, c.clientWidth);
    const h = Math.max(1, c.clientHeight);
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    ctx2d.clearRect(0, 0, w, h);
    if (!plan) return;

    if (!showSheets) {
      setRenderNote(null);
      drawStitchPreview(ctx2d, plan, { width: w, height: h });
      return;
    }

    // §279 — the composed drawing. ⚠ Cancelled on re-run: rasterizing a real set
    // takes seconds, and a stale pass finishing after a newer one would paint
    // the previous layout over the current one.
    let live = true;
    setRenderNote("Rendering sheets…");
    void rasterizeSheets(activeDocId!, [...new Set(plan.regions.map((r) => r.page))], {
      includeMarkups: plan.includeMarkups,
    }).then((rasters) => {
      if (!live) return;
      ctx2d.clearRect(0, 0, w, h);
      const res = renderStitched(ctx2d, plan, { width: w, height: h, background: "#fff", rasters });
      // Seams on top, so the joins stay readable over the drawing.
      drawStitchPreview(ctx2d, { ...plan, regions: [] }, { width: w, height: h });
      setRenderNote(
        res.missing.length
          ? `Page${res.missing.length === 1 ? "" : "s"} ${res.missing.map((n) => n + 1).join(", ")} could not be rendered.`
          : null,
      );
    });
    return () => {
      live = false;
    };
  }, [plan, showSheets, activeDocId]);

  /**
   * ⚠ The sub-rows are the only place regions and matchlines can be acted on,
   * and until now the ONLY verb either had was a ✕ button — no way to rename a
   * matchline except double-clicking its label, and no way to reach Erase All
   * without travelling back to the toolbar. Pairing stays in the dropdown: it
   * needs to show which targets exist, which a flat menu cannot.
   */
  const regionMenuItems = (id: string): ContextMenuItem[] => [
    { label: "Appearance…", onClick: () => setStyling({ kind: "region", id }) },
    { label: "Remove region", onClick: () => activeDocId && store.removeRegion(activeDocId, id) },
    { label: "Add Region", separatorBefore: true, onClick: () => useSceneStore.getState().setActiveTool("stitchregion"), disabled: !activeDocId },
    { label: "Add Matchline", onClick: () => useSceneStore.getState().setActiveTool("matchline"), disabled: !activeDocId },
    { label: "Erase All", separatorBefore: true, onClick: () => activeDocId && store.eraseAll(activeDocId), disabled: empty || !activeDocId },
  ];

  const matchlineMenuItems = (id: string, name: string): ContextMenuItem[] => [
    {
      label: "Rename…",
      onClick: () => {
        setEditing(id);
        setDraft(name);
      },
    },
    { label: "Appearance…", onClick: () => setStyling({ kind: "matchline", id }) },
    // ⚠ Removing a matchline removes its pairing too — `solveStitch` would
    // otherwise report `unknown-matchline`, a problem naming something no row
    // still shows. The store already does that; the menu just says what it does.
    { label: "Remove matchline (and its pairing)", onClick: () => activeDocId && store.removeMatchline(activeDocId, id) },
    { label: "Add Matchline", separatorBefore: true, onClick: () => useSceneStore.getState().setActiveTool("matchline"), disabled: !activeDocId },
    { label: "Add Region", onClick: () => useSceneStore.getState().setActiveTool("stitchregion"), disabled: !activeDocId },
    { label: "Erase All", separatorBefore: true, onClick: () => activeDocId && store.eraseAll(activeDocId), disabled: empty || !activeDocId },
  ];

  const label = (page: number) =>
    `Page ${resolvePageLabel(activeDocId, page, null) || page + 1}`;

  const toggleRow = (page: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(page)) next.delete(page);
      else next.add(page);
      return next;
    });

  const commitRename = (id: string) => {
    if (activeDocId) store.renameMatchline(activeDocId, id, draft);
    setEditing(null);
  };

  const empty = !pages.length;

  /**
   * The item whose appearance is open, RESOLVED FROM THE STORE on every render — never a
   * copy taken when the dialog opened. The dialog is live, so a stale copy would show the
   * value before the last change; and an item removed while it is open simply closes it.
   */
  const styled = (() => {
    if (!styling) return null;
    if (styling.kind === "region") {
      const i = doc.regions.findIndex((r) => r.id === styling.id);
      const r = doc.regions[i];
      if (!r) return null;
      const n = pageContents(doc, r.page).regions.findIndex((x) => x.id === r.id) + 1;
      return { kind: "region" as const, id: r.id, name: `Region ${n}`, style: regionStyle(r) };
    }
    const m = doc.matchlines.find((x) => x.id === styling.id);
    return m ? { kind: "matchline" as const, id: m.id, name: m.name, style: matchlineStyle(m) } : null;
  })();

  /**
   * The BACKGROUND menu — the two tools this panel arms, and the one verb that
   * clears what they made.
   *
   * ⚠ Attached to the WRAPPER, not to a scroll body, because this panel has no
   * single one: the preview canvas, the Include-markups toggle, the note and the
   * region list are siblings, and the list is not rendered at all until a region
   * exists. Wiring the list would have put the menu everywhere except the empty
   * panel, which is the only place it was needed.
   */
  const bgMenu = usePanelMenu();
  const bgItems: ContextMenuItem[] = [
    actionItem("tool.setActive", { tool: "stitchregion" }, {
      label: "Add Region",
      disabled: !activeDocId,
      title: activeDocId ? "Drag the part of this sheet that should appear in the composed view" : "Open a document first",
    }),
    actionItem("tool.setActive", { tool: "matchline" }, {
      label: "Add Matchline",
      disabled: !activeDocId,
      title: activeDocId
        ? "Drag the edge this sheet continues across. ⚠ Draw it in the same direction on both sheets — matchlines join start to start."
        : "Open a document first",
    }),
    uiItem(
      "Erase All",
      "`store.eraseAll` clears this document's stitching model and deliberately keeps " +
        "the Include-markups setting (§1757). There is no stitching action on the " +
        "conductor at all — the whole subsystem is panel-and-canvas — so this is not a " +
        "case of bypassing one that exists.",
      () => activeDocId && store.eraseAll(activeDocId),
      {
        separatorBefore: true,
        disabled: empty || !activeDocId,
        title: "Remove all matchlines and regions. The Include markups setting is kept.",
      },
    ),
  ];

  return (
    <div ref={wrapRef} className={`pnl pnl-stitching pnl--${orientation}`} onContextMenu={bgMenu.open}>
      <div className="pnl-toolbar">
        <span className="pnl-count">{doc.matchlines.length}</span>
        <span className="pnl-toolbar-label">
          {doc.matchlines.length === 1 ? "matchline" : "matchlines"}
        </span>
        {/* Armed from here rather than the Tools menu, the way Spaces are: this
            panel is where they are managed, and a tool you cannot reach is the
            same as one that does not exist. */}
        <button
          className="tool"
          disabled={!activeDocId}
          title="Drag the part of this sheet that should appear in the composed view"
          onClick={() => useSceneStore.getState().setActiveTool("stitchregion")}
        >
          Add Region
        </button>
        <button
          className="tool"
          disabled={!activeDocId}
          title="Drag the edge this sheet continues across. ⚠ Draw it in the same direction on both sheets — matchlines join start to start."
          onClick={() => useSceneStore.getState().setActiveTool("matchline")}
        >
          Add Matchline
        </button>
        <button
          className="tool"
          disabled={empty || !activeDocId}
          title="Remove all matchlines and regions. The Include markups setting is kept."
          onClick={() => activeDocId && store.eraseAll(activeDocId)}
        >
          Erase All
        </button>
      </div>

      {/* §1757 — "By default, Include markups in stitching result is enabled." */}
      <div className="pnl-search-opts">
        <Toggle
          label="Include markups in stitching result"
          checked={doc.includeMarkups}
          onChange={(on) => activeDocId && store.setIncludeMarkups(activeDocId, on)}
          disabled={!activeDocId}
          title="Markups inside a stitching region are flattened into the result"
          note={doc.includeMarkups ? "flattened into the result" : undefined}
        />
        {/* ⚠ A VIEW preference, not part of the document — see `stitchStore.showOnSheet`. */}
        <Toggle
          label="Show on sheet"
          checked={showOnSheet}
          onChange={setShowOnSheet}
          title="Draw the regions and matchlines on the drawing. Changes nothing about the stitched result."
        />
      </div>

      {plan && plan.regions.length > 0 && (
        <div className="pnl-stitch-preview">
          <canvas ref={canvasRef} className="pnl-stitch-canvas" aria-label="Stitched layout preview" />
          <Toggle
            label="Show sheets"
            checked={showSheets}
            onChange={setShowSheets}
            title="Render the drawings themselves into the layout. Slower: every sheet is rasterized."
            note={renderNote ?? undefined}
          />
          <p className="pnl-note">
            Layout preview — where each sheet lands and which seams are joined.
            {/* Saying this beats letting a schematic pass for the real output. */}
            {!showSheets && " ⚠ Schematic only — turn on Show sheets to render the drawings."}
            {plan.droppedPages.length > 0 && (
              <>
                {" "}
                <strong>
                  Page{plan.droppedPages.length === 1 ? "" : "s"}{" "}
                  {plan.droppedPages.map((p) => p + 1).join(", ")} could not be placed
                </strong>{" "}
                and {plan.droppedPages.length === 1 ? "is" : "are"} not in the view — pair
                {plan.droppedPages.length === 1 ? " its" : " their"} matchlines to bring
                {plan.droppedPages.length === 1 ? " it" : " them"} in.
              </>
            )}
          </p>
          {/* §279/§1757 — the "final stitched drawing": ONE page, vector, opened as a new document
              so it can be measured across the seam, saved, exported and printed. */}
          <div className="pnl-toolbar">
            <button
              className="tool"
              data-stitch-create
              disabled={!activeDocId || making}
              title={
                doc.includeMarkups
                  ? "Open the stitched sheets as one new drawing. Markups in the regions are flattened into it."
                  : "Open the stitched sheets as one new drawing, without markups."
              }
              onClick={async () => {
                if (!activeDocId) return;
                setMaking(true);
                setMade(null);
                try {
                  const r = await createStitchedDrawing(activeDocId);
                  setMade({
                    ok: !!r.docId,
                    text: r.docId ? [`Opened ${r.name}.`, ...r.notes] : [`${r.name} could not be opened.`, ...r.notes],
                  });
                } catch (e) {
                  setMade({ ok: false, text: [e instanceof Error ? e.message : String(e)] });
                } finally {
                  setMaking(false);
                }
              }}
            >
              {making ? "Creating…" : "Create Stitched Drawing"}
            </button>
          </div>
        </div>
      )}

      {/* ⚠ OUTSIDE the preview block, deliberately: the new drawing opens as the ACTIVE
          document, this panel follows it, and that document has no regions — so a report
          inside the preview vanished the moment it was written (probe-stitchout caught it). */}
      {made && (
        <p className={made.ok && made.text.length === 1 ? "pnl-note" : "pnl-note pnl-note--warn"} role="status" data-stitch-made>
          {made.text.join(" ")}
        </p>
      )}

      {empty ? (
        <p className="pnl-note">
          <strong>No regions or matchlines yet.</strong> Stitching combines several
          drawing sheets into one continuous view by pairing the matchlines that say
          &ldquo;this edge continues on sheet 4&rdquo;.
          <br />
          Use <strong>Add Region</strong> and <strong>Add Matchline</strong> above,
          then pair each matchline with the one it meets on the adjoining sheet.
          <br />
          Pairing lays the sheets out, reports any conflicts, and draws the
          composed view — an unpaired sheet is named as dropped rather than
          silently omitted.
        </p>
      ) : (
        <ul className="pnl-list">
          {pages.map((page) => {
            const { regions, matchlines } = pageContents(doc, page);
            const open = expanded.has(page);
            const trouble = problems.get(page);
            return (
              <li key={page} className="pnl-row-group">
                <button
                  className="pnl-disclosure"
                  aria-expanded={open}
                  onClick={() => toggleRow(page)}
                >
                  <span className="pnl-disclosure-caret" aria-hidden="true">
                    {open ? "▾" : "▸"}
                  </span>
                  {label(page)}
                  <span className="pnl-disclosure-summary">
                    {regions.length} region{regions.length === 1 ? "" : "s"} ·{" "}
                    {matchlines.length} matchline{matchlines.length === 1 ? "" : "s"}
                  </span>
                </button>

                {trouble && (
                  <p className="pnl-note pnl-note--warn" role="status">
                    {trouble.join(" ")}
                  </p>
                )}

                {open && (
                  <div className="pnl-sub">
                    {regions.map((r, i) => (
                      <div
                        key={r.id}
                        className="pnl-subrow"
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setMenu({ x: e.clientX, y: e.clientY, kind: "region", id: r.id });
                        }}
                      >
                        <span className="pnl-ico" aria-hidden="true">
                          ▢
                        </span>
                        <span className="pnl-subrow-label">Region {i + 1}</span>
                        {/* §1762 — ⚠ a VISIBLE door: the swatch shows the region's own colour and
                            opens its appearance. A context-menu entry alone is a control nobody finds. */}
                        <button
                          className="tool stitch-swatch"
                          data-testid="stitch-style-region"
                          title={`Appearance of Region ${i + 1}`}
                          aria-label={`Appearance of Region ${i + 1}`}
                          onClick={() => setStyling({ kind: "region", id: r.id })}
                        >
                          {/* ⚠ The colour is on a CHIP whose class declares no background — an inline
                              `color` on the button would override `.tool`'s own (`inlineOverridesClass`). */}
                          <span className="stitch-chip" style={{ background: regionStyle(r).strokeColor }} aria-hidden="true" />
                        </button>
                        <button
                          className="tool"
                          title="Remove this region"
                          onClick={() => activeDocId && store.removeRegion(activeDocId, r.id)}
                        >
                          ✕
                        </button>
                      </div>
                    ))}

                    {matchlines.map((m) => (
                      <div
                        key={m.id}
                        className="pnl-subrow"
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setMenu({ x: e.clientX, y: e.clientY, kind: "matchline", id: m.id, name: m.name });
                        }}
                      >
                        <span className="pnl-ico" aria-hidden="true">
                          ⌇
                        </span>
                        {/* §1753 — "rename matchlines by selecting the name". */}
                        {editing === m.id ? (
                          <input
                            className="pnl-inline-input"
                            autoFocus
                            value={draft}
                            aria-label={`Rename ${m.name}`}
                            onChange={(e) => setDraft(e.target.value)}
                            onBlur={() => commitRename(m.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") commitRename(m.id);
                              else if (e.key === "Escape") setEditing(null);
                            }}
                          />
                        ) : (
                          <button
                            className="pnl-subrow-label pnl-rename"
                            title="Rename this matchline"
                            onClick={() => {
                              setEditing(m.id);
                              setDraft(m.name);
                            }}
                          >
                            {m.name}
                          </button>
                        )}

                        {/* §1755 — "The Match to dropdown allows you to select a
                            matchline on another page." Same-page targets are not
                            offered: they can only ever produce a problem. */}
                        <select
                          className="pnl-select"
                          aria-label={`Match ${m.name} to`}
                          value={partnerOf(doc, m.id) ?? ""}
                          onChange={(e) =>
                            activeDocId &&
                            store.setPair(activeDocId, m.id, e.target.value || null)
                          }
                        >
                          <option value="">Match to…</option>
                          {matchToOptions(doc, m.id).map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.name} — {label(o.page)}
                            </option>
                          ))}
                        </select>

                        <button
                          className="tool stitch-swatch"
                          data-testid="stitch-style-matchline"
                          title={`Appearance of ${m.name}`}
                          aria-label={`Appearance of ${m.name}`}
                          onClick={() => setStyling({ kind: "matchline", id: m.id })}
                        >
                          <span className="stitch-chip" style={{ background: matchlineStyle(m).strokeColor }} aria-hidden="true" />
                        </button>
                        <button
                          className="tool"
                          title="Remove this matchline and its pairing"
                          onClick={() => activeDocId && store.removeMatchline(activeDocId, m.id)}
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.kind === "region" ? regionMenuItems(menu.id) : matchlineMenuItems(menu.id, menu.name)}
          onClose={() => setMenu(null)}
        />
      )}
      {styled && activeDocId ? (
        <StitchAppearanceDialog
          kind={styled.kind}
          name={styled.name}
          style={styled.style}
          onChange={(next) =>
            styled.kind === "region"
              ? store.setRegionStyle(activeDocId, styled.id, next)
              : store.setMatchlineStyle(activeDocId, styled.id, next)
          }
          onClose={() => setStyling(null)}
        />
      ) : null}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
