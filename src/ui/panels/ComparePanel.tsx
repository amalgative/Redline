import { useEffect, useMemo, useReducer, useState } from "react";
import { PanelTitle } from "./PanelTitle";
import { AddMarkupsCommand, DeleteMarkupsCommand } from "../../engine/commands/markupCommands";
import { history } from "../../engine/commands/history";
import { collectCompareDiffs, type CompareDiffItem, type CompareDiffKind } from "../../engine/compare/compareDiffList";
import { allMarkups, pairByLabel, runCompare } from "../../engine/compare/compareRun";
import { openDocSource } from "../../engine/compare/rasterSource";
import { docRegistry, ensurePageLabels } from "../../engine/documents/registry";
import { buildOverlayPdf, type OverlayLayer } from "../../engine/pages/overlay";
import { revealOnPage } from "../../engine/viewport/revealOnPage";
import { bus } from "../../ipc/bus";
import { confirmAction } from "../../state/confirmStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { POINTS_PER_SHEET, TOTAL_POINTS, useRegistrationStore } from "../../state/registrationStore";
import { useSceneStore } from "../../state/sceneStore";
import { Select } from "../common/Select";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { useShell } from "../shell/ShellContext";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";

type TintChoice = "red" | "blue" | "green" | "purple" | "original";

const TINT_VALUES: Record<TintChoice, readonly [number, number, number] | null> = {
  red: [0.85, 0.12, 0.12],
  blue: [0.1, 0.35, 0.9],
  green: [0.06, 0.65, 0.35],
  purple: [0.55, 0.2, 0.85],
  original: null,
};

const TINT_OPTIONS: { value: TintChoice; label: string }[] = [
  { value: "red", label: "Red Ink" },
  { value: "blue", label: "Blue Ink" },
  { value: "green", label: "Green Ink" },
  { value: "purple", label: "Purple Ink" },
  { value: "original", label: "Original Ink" },
];

/**
 * Compare & Overlay dockable panel: Difference navigator for Compare clouds
 * plus multi-document OCG Overlay builder with custom per-sheet tints.
 */
export function ComparePanel(_props?: { api?: unknown }) {
  const shell = useShell();
  const documents = useDocumentsStore((s) => s.documents);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined));
  const selection = scene?.selection ?? [];
  const regSession = useRegistrationStore((s) => s.session);

  const [tab, setTab] = useState<"compare" | "overlay">("compare");
  const [diffFilter, setDiffFilter] = useState<"all" | CompareDiffKind>("all");
  const [menu, setMenu] = useState<{ x: number; y: number; item: CompareDiffItem } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const [selectedDocs, setSelectedDocs] = useState<Record<string, boolean>>({});
  const [docTints, setDocTints] = useState<Record<string, TintChoice>>({});
  const [, reloadBytes] = useReducer((n: number) => n + 1, 0);

  useEffect(
    () => bus.on("document:bytesChanged", (e) => { if (e.docId === activeDocId) reloadBytes(); }),
    [activeDocId],
  );

  const { items: diffItems, counts } = useMemo(
    () => collectCompareDiffs(scene?.markups ?? [], diffFilter),
    [scene?.markups, diffFilter],
  );

  const activeDiffIndex = useMemo(
    () => diffItems.findIndex((item) => selection.includes(item.markupId)),
    [diffItems, selection],
  );

  const jumpToDiff = (item: CompareDiffItem) => {
    if (!activeDocId) return;
    useSceneStore.getState().setSelection(activeDocId, [item.markupId]);
    revealOnPage({ docId: activeDocId, page: item.page, rect: item.bounds, mode: "inherit" });
  };

  const stepDiff = (delta: number) => {
    if (diffItems.length === 0) return;
    const base = activeDiffIndex < 0 ? (delta > 0 ? -1 : 0) : activeDiffIndex;
    const nextIdx = (base + delta + diffItems.length) % diffItems.length;
    jumpToDiff(diffItems[nextIdx]!);
  };

  const deleteDiff = (item: CompareDiffItem) => {
    if (!activeDocId || !scene) return;
    const target = scene.markups.find((m) => m.id === item.markupId);
    if (!target) return;
    history.execute(new DeleteMarkupsCommand(activeDocId, [target.id]));
  };

  const clearAllDiffs = async () => {
    if (!activeDocId || !scene || counts.total === 0) return;
    const ok = await confirmAction({
      message: `Remove all ${counts.total} Compare revision cloud(s) from this document?`,
      confirmLabel: "Clear All",
    });
    if (!ok) return;
    const toRemoveIds = collectCompareDiffs(scene.markups, "all").items.map((x) => x.markupId);
    if (toRemoveIds.length > 0) {
      history.execute(new DeleteMarkupsCommand(activeDocId, toRemoveIds));
      setNote(`Cleared ${toRemoveIds.length} Compare cloud(s).`);
    }
  };

  const cloudAllDiffs = async () => {
    if (documents.length < 2 || busy) return;
    const revisedDoc = documents.find((d) => d.id === activeDocId) ?? documents[0];
    const origDoc = documents.find((d) => d.id !== revisedDoc?.id);
    if (!origDoc || !revisedDoc) return;
    setBusy(true);
    setNote(null);
    try {
      await Promise.all([ensurePageLabels(origDoc.id), ensurePageLabels(revisedDoc.id)]);
      const origLabels = docRegistry.get(origDoc.id)?.pageLabels;
      const revLabels = docRegistry.get(revisedDoc.id)?.pageLabels;
      const hasCustomLabels =
        (origLabels?.some((l) => !!l?.trim()) ?? false) &&
        (revLabels?.some((l) => !!l?.trim()) ?? false);
      const { pairs } = hasCustomLabels
        ? pairByLabel(origLabels, origDoc.pageCount, revLabels, revisedDoc.pageCount)
        : pairByLabel(null, origDoc.pageCount, null, revisedDoc.pageCount);
      if (pairs.length === 0) {
        setNote("No matching pages found to compare.");
        return;
      }
      const summary = await new Promise<import("../../engine/compare/compareRun").CompareSummary>((resolve) => {
        runCompare(
          {
            original: openDocSource(origDoc.id, origDoc.pageCount),
            revised: openDocSource(revisedDoc.id, revisedDoc.pageCount),
            pages: pairs,
            autoAlign: true,
            author: "Compare",
          },
          { onProgress: () => undefined, onDone: resolve },
        );
      });
      const marks = allMarkups(summary);
      if (marks.length > 0) {
        history.execute(new AddMarkupsCommand(revisedDoc.id, marks));
        setNote(`Added ${marks.length} revision cloud(s) to ${revisedDoc.name}.`);
      } else {
        setNote("No visual differences detected between open sheets.");
      }
    } finally {
      setBusy(false);
    }
  };

  const includedOverlayDocs = documents.filter((d, idx) =>
    d.id in selectedDocs ? !!selectedDocs[d.id] : idx < 2,
  );

  const runOverlay = async () => {
    if (includedOverlayDocs.length < 2 || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const defaults: TintChoice[] = ["red", "blue", "green", "purple"];
      const layers: OverlayLayer[] = [];
      for (let i = 0; i < includedOverlayDocs.length; i++) {
        const d = includedOverlayDocs[i]!;
        const rt = docRegistry.get(d.id);
        if (!rt) throw new Error(`Document “${d.name}” has no loaded PDF bytes.`);
        const tintKey = docTints[d.id] ?? defaults[i % defaults.length]!;
        const pageCount = await rt.renderer.pageCount();
        layers.push({
          name: d.name,
          bytes: new Uint8Array(rt.pdfBytes.slice(0)),
          pages: Array.from({ length: pageCount }, (_, p) => p),
          tint: TINT_VALUES[tintKey],
        });
      }
      const res = await buildOverlayPdf(layers);
      const buf = res.bytes.buffer.slice(res.bytes.byteOffset, res.bytes.byteOffset + res.bytes.byteLength) as ArrayBuffer;
      bus.emit("document:openBytes", { name: "Overlay.pdf", bytes: buf });
      setNote(`Opened ${res.pageCount}-page overlay with ${layers.length} layers.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const openDiffMenu = (e: React.MouseEvent, item: CompareDiffItem) => {
    e.preventDefault();
    if (activeDocId) useSceneStore.getState().setSelection(activeDocId, [item.markupId]);
    setMenu({ x: e.clientX, y: e.clientY, item });
  };

  const rowMenuItems = (item: CompareDiffItem): ContextMenuItem[] => [
    { label: "Jump to Difference", onClick: () => jumpToDiff(item) },
    { label: "Delete Difference Cloud", separatorBefore: true, onClick: () => deleteDiff(item) },
  ];

  const bgMenu = usePanelMenu();
  const bgItems = [
    uiItem(
      "Compare Documents…",
      "Opens CompareDocumentsDialog via shell.compareDocuments so two sheets can be paired with sensitivity and alignment options.",
      () => shell.compareDocuments(),
      { disabled: documents.length < 1, title: "Open Compare Documents setup dialog" },
    ),
    uiItem(
      "Overlay Pages…",
      "Opens OverlayPagesDialog via shell.overlayPages for 3-point registration and layered overlay creation.",
      () => shell.overlayPages(),
      { disabled: documents.length < 2, title: documents.length < 2 ? "Open at least 2 documents to overlay" : "Open 3-point Overlay Pages dialog" },
    ),
    uiItem(
      "Clear Compare Clouds",
      "Confirms and deletes all Compare revision clouds on the active document via undoable DeleteMarkupsCommand.",
      () => void clearAllDiffs(),
      { disabled: counts.total === 0, title: counts.total === 0 ? "No Compare clouds in document" : "Remove all Compare clouds" },
    ),
  ];

  return (
    <div className="panel" data-testid="compare-panel" onContextMenu={bgMenu.open}>
      <div className="pnl-head">
        <span><PanelTitle id="panel.compare" /></span>
      </div>
      <div className="pnl-body">
        <div className="cmp-tabs">
          <button
            type="button"
            className={`cmp-tab${tab === "compare" ? " cmp-tab--active" : ""}`}
            data-testid="cmp-tab-compare"
            onClick={() => setTab("compare")}
          >
            Compare ({counts.total})
          </button>
          <button
            type="button"
            className={`cmp-tab${tab === "overlay" ? " cmp-tab--active" : ""}`}
            data-testid="cmp-tab-overlay"
            onClick={() => setTab("overlay")}
          >
            Overlay ({documents.length})
          </button>
        </div>

        {regSession && (
          <p className="pnl-note">
            3-Point Alignment active: {regSession.picks.length}/{TOTAL_POINTS} points picked ({POINTS_PER_SHEET} per sheet).
          </p>
        )}

        {tab === "compare" ? (
          <>
            <div className="pnl-btnrow pnl-btnrow--wrap">
              <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => shell.compareDocuments()}>
                Compare Documents…
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="compare-auto-cloud-btn"
                disabled={documents.length < 2 || busy}
                title={documents.length < 2 ? "Open at least 2 documents to auto-cloud differences" : "Compare open documents and cloud all differences"}
                onClick={() => void cloudAllDiffs()}
              >
                {busy ? "Clouding…" : "Cloud All Differences"}
              </button>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                disabled={documents.length < 1}
                onClick={() => shell.splitView("right")}
              >
                Split View
              </button>
            </div>

            <div className="pnl-section" data-testid="cmp-diff-nav">
              <div className="pnl-subhead">Differences ({counts.total})</div>
              <div className="ai-chip-row">
                {(
                  [
                    ["all", `All (${counts.total})`],
                    ["added", `Added (${counts.added})`],
                    ["removed", `Deleted (${counts.removed})`],
                    ["changed", `Modified (${counts.changed})`],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    className={`ai-chip${diffFilter === k ? " ai-chip--active" : ""}`}
                    onClick={() => setDiffFilter(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div className="pnl-btnrow">
                <button type="button" className="tool" disabled={diffItems.length === 0} onClick={() => stepDiff(-1)}>
                  Prev
                </button>
                <button type="button" className="tool" disabled={diffItems.length === 0} onClick={() => stepDiff(1)}>
                  Next
                </button>
                <button
                  type="button"
                  className="tool"
                  disabled={counts.total === 0}
                  onClick={() => void clearAllDiffs()}
                >
                  Clear All
                </button>
              </div>

              {diffItems.length === 0 ? (
                <p className="pnl-note">
                  No Compare revision clouds on this document. Run Compare Documents… to mark sheet changes.
                </p>
              ) : (
                <ul className="cmp-diff-list" role="list">
                  {diffItems.map((item) => (
                    <li key={item.markupId}>
                      <button
                        type="button"
                        className={`pnl-flag-row${selection.includes(item.markupId) ? " sel" : ""}`}
                        onClick={() => jumpToDiff(item)}
                        onContextMenu={(e) => openDiffMenu(e, item)}
                      >
                        <span className="cmp-row">
                          <span className="cmp-badge">{item.kind}</span>
                          <span className="pnl-flag-label">{item.label}</span>
                        </span>
                        <span className="pnl-flag-page">p.{item.page + 1}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        ) : (
          <div className="pnl-section">
            <div className="pnl-subhead">Multi-Sheet OCG Overlay</div>
            {documents.length < 2 ? (
              <p className="pnl-note">Open at least 2 documents to combine them into a tinted layer overlay.</p>
            ) : (
              <>
                {documents.map((d, idx) => {
                  const defaults: TintChoice[] = ["red", "blue", "green", "purple"];
                  const checked = d.id in selectedDocs ? !!selectedDocs[d.id] : idx < 2;
                  const tint = docTints[d.id] ?? defaults[idx % defaults.length]!;
                  return (
                    <div className="cmp-overlay-row" key={d.id}>
                      <label className="att-toggle">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => setSelectedDocs((p) => ({ ...p, [d.id]: e.target.checked }))}
                        />
                        <span>{d.name}</span>
                      </label>
                      <Select<TintChoice>
                        value={tint}
                        ariaLabel={`Tint for ${d.name}`}
                        options={TINT_OPTIONS}
                        onChange={(v) => setDocTints((p) => ({ ...p, [d.id]: v }))}
                      />
                    </div>
                  );
                })}
                <div className="pnl-btnrow pnl-btnrow--wrap">
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    disabled={includedOverlayDocs.length < 2 || busy}
                    data-testid="cmp-build-overlay"
                    onClick={() => void runOverlay()}
                  >
                    {busy ? "Building…" : `Build Overlay (${includedOverlayDocs.length})`}
                  </button>
                  <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => shell.overlayPages()}>
                    3-Point Align…
                  </button>
                  <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => shell.togglePanel("layers")}>
                    Layers
                  </button>
                </div>
              </>
            )}
          </div>
        )}
        {note && <p className="pnl-note" onClick={() => setNote(null)}>{note}</p>}
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={rowMenuItems(menu.item)} onClose={() => setMenu(null)} />}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
