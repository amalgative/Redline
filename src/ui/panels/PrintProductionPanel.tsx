import { useEffect, useReducer, useRef, useState } from "react";
import { PanelTitle } from "./PanelTitle";
import {
  applyPageBoxes,
  inspectPageBoxes,
  setPageBoxes,
  stripOverprintFlags,
  type PageBoxReport,
} from "../../engine/preflight/fixups";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import {
  analyzeInkCoverage,
  renderPlatePreviewRgba,
  type InkCoverageReport,
  type PlateVisibility,
} from "../../engine/print/inkCoverage";
import { bus } from "../../ipc/bus";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useFlattenStore } from "../../state/flattenStore";
import { useShell } from "../shell/ShellContext";
import { Select } from "../common/Select";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";

type PreviewMode = "none" | "grayscale" | "cmyk-soft" | "high-contrast";

const PREVIEW_MODES: readonly { value: PreviewMode; label: string }[] = [
  { value: "none", label: "None (Normal)" },
  { value: "grayscale", label: "Grayscale" },
  { value: "cmyk-soft", label: "CMYK Soft Proof" },
  { value: "high-contrast", label: "High Contrast" },
];

const fmtBox = (b?: readonly [number, number, number, number]): string => {
  if (!b) return "Not set";
  const wPt = b[2] - b[0];
  const hPt = b[3] - b[1];
  const wIn = (wPt / 72).toFixed(2);
  const hIn = (hPt / 72).toFixed(2);
  return `${Math.round(wPt)}×${Math.round(hPt)} pt (${wIn}×${hIn} in)`;
};

/**
 * Track 7A Print Production & Output Preview panel: live sheet simulation filters,
 * CMYK + Total Area Coverage (TAC) sampling, geometry box inspection/editing, and
 * one-click prepress workflow triggers.
 */
export function PrintProductionPanel(_props?: { api?: unknown }) {
  const shell = useShell();
  const activeDoc = useDocumentsStore((s) => s.getActive());
  const docId = activeDoc?.id ?? null;
  const currentPage = activeDoc?.currentPage ?? 0;

  const outputPreview = useSettingsStore((s) => (s.settings.behavior.outputPreview ?? "none") as PreviewMode);
  const setOutputPreview = (mode: PreviewMode) =>
    useSettingsStore.getState().update((s) => ({
      ...s,
      behavior: { ...s.behavior, outputPreview: mode },
    }));

  const flattenState = useFlattenStore((s) => (docId ? s.ofDoc(docId) : undefined));
  const canUnflatten = !!flattenState;

  const [boxes, setBoxes] = useState<PageBoxReport | null>(null);
  const [ink, setInk] = useState<InkCoverageReport | null>(null);
  const [tacLimit, setTacLimit] = useState<number>(300);
  const [plates, setPlates] = useState<PlateVisibility>({ c: true, m: true, y: true, k: true });
  const [overprintSim, setOverprintSim] = useState(false);
  const [tacHeatmap, setTacHeatmap] = useState(false);
  const [sampledPixels, setSampledPixels] = useState<{ rgba: Uint8ClampedArray; width: number; height: number } | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [bleedIn, setBleedIn] = useState("0.125");
  const [trimIn, setTrimIn] = useState("0.25");
  const [applyAllPages, setApplyAllPages] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [reloadKey, reload] = useReducer((n: number) => n + 1, 0);

  useEffect(
    () => bus.on("document:bytesChanged", (e) => { if (e.docId === docId) reload(); }),
    [docId],
  );

  useEffect(() => {
    setInk(null);
    setSampledPixels(null);
    if (!docId) {
      setBoxes(null);
      return;
    }
    const rt = docRegistry.get(docId);
    if (!rt) {
      setBoxes(null);
      return;
    }
    let cancelled = false;
    inspectPageBoxes(rt.pdfBytes.slice(0), currentPage)
      .then((rep) => { if (!cancelled) setBoxes(rep); })
      .catch(() => { if (!cancelled) setBoxes(null); });
    return () => { cancelled = true; };
  }, [docId, currentPage, reloadKey]);

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !sampledPixels) return;
    canvas.width = sampledPixels.width;
    canvas.height = sampledPixels.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const rendered = renderPlatePreviewRgba(sampledPixels.rgba, sampledPixels.width, sampledPixels.height, {
      plates,
      overprint: overprintSim,
      highlightTacLimit: tacHeatmap ? tacLimit : null,
    });
    const imgData = new ImageData(new Uint8ClampedArray(rendered), sampledPixels.width, sampledPixels.height);
    ctx.putImageData(imgData, 0, 0);
  }, [sampledPixels, plates, overprintSim, tacHeatmap, tacLimit]);

  const toExactBuf = (u8: Uint8Array): ArrayBuffer => {
    const copy = new Uint8Array(u8.byteLength);
    copy.set(u8);
    return copy.buffer;
  };

  const analyzeActivePage = async () => {
    if (!docId) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    setBusy(true);
    setNote(null);
    try {
      const cached = rt.pages.get(currentPage);
      const rendered = cached ?? (await rt.renderer.renderPage(currentPage, 1));
      const scale = rendered.renderScale ?? 1;
      const maxDim = 640;
      const rawW = Math.max(1, Math.round(rendered.width * scale));
      const rawH = Math.max(1, Math.round(rendered.height * scale));
      const ratio = Math.min(1, maxDim / Math.max(rawW, rawH));
      const w = Math.max(1, Math.round(rawW * ratio));
      const h = Math.max(1, Math.round(rawH * ratio));

      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2D canvas context unavailable.");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(rendered.bitmap, 0, 0, w, h);
      const img = ctx.getImageData(0, 0, w, h);
      setSampledPixels({ rgba: new Uint8ClampedArray(img.data), width: w, height: h });
      setInk(analyzeInkCoverage(img.data, w, h, tacLimit));
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyCustomBoxes = async () => {
    if (!docId || !boxes || busy) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    const bleedMargin = Math.max(0, (Number(bleedIn) || 0) * 72);
    const trimMargin = Math.max(0, (Number(trimIn) || 0) * 72);
    const [x0, y0, x1, y1] = boxes.mediaBox;
    const maxMargin = Math.max(bleedMargin, trimMargin);
    if (x1 - x0 <= maxMargin * 2 || y1 - y0 <= maxMargin * 2) {
      setNote("Page is too small for the requested bleed/trim insets.");
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const next = applyAllPages
        ? await applyPageBoxes(rt.pdfBytes.slice(0), {
            pageIndex: currentPage,
            allPages: true,
            bleedInsetPt: bleedMargin,
            trimInsetPt: trimMargin,
          })
        : await setPageBoxes(rt.pdfBytes.slice(0), currentPage, {
            bleedBox: [x0 + bleedMargin, y0 + bleedMargin, x1 - bleedMargin, y1 - bleedMargin],
            trimBox: [x0 + trimMargin, y0 + trimMargin, x1 - trimMargin, y1 - trimMargin],
          });
      await replaceDocumentBytes(docId, toExactBuf(next));
      setNote(
        applyAllPages
          ? `Applied ${bleedIn}" bleed & ${trimIn}" trim across all ${boxes.pageCount} pages — save to keep.`
          : `Applied ${bleedIn}" bleed & ${trimIn}" trim on p.${currentPage + 1} — save to keep.`,
      );
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleStripOverprint = async () => {
    if (!docId || busy) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await stripOverprintFlags(rt.pdfBytes.slice(0));
      if (res.cleared === 0) {
        setNote("No /OP or /op overprint flags found in document resources.");
        return;
      }
      await replaceDocumentBytes(docId, toExactBuf(res.bytes));
      setNote(`Cleared overprint flags on ${res.cleared} graphics state(s) — save to keep.`);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const bgMenu = usePanelMenu();
  const bgItems = [
    uiItem(
      "Analyze Ink Coverage",
      "Samples the rendered page bitmap from docRegistry and runs RGB-to-CMYK TAC estimation inside PrintProductionPanel.",
      () => void analyzeActivePage(),
      { disabled: !docId || busy, title: docId ? "Sample CMYK and TAC on the current sheet" : "Open a document first" },
    ),
    uiItem(
      "Reset Output Preview",
      "Resets settings.behavior.outputPreview back to None so the viewport displays original unsimulated colours.",
      () => setOutputPreview("none"),
      { disabled: outputPreview === "none", title: "Return viewport preview to normal colour" },
    ),
  ];

  return (
    <div className="panel" data-testid="print-production-panel" onContextMenu={bgMenu.open}>
      <div className="pnl-head">
        <span><PanelTitle id="panel.print-production" /></span>
      </div>
      <div className="pnl-body">
        <div className="pnl-section" data-testid="pp-output-preview">
          <div className="pnl-subhead">Output Preview</div>
          <div className="pp-mode-grid">
            {PREVIEW_MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                className={`pnl-btn2 pnl-btn2--sm${outputPreview === m.value ? " active on" : ""}`}
                aria-pressed={outputPreview === m.value}
                data-testid={`pp-mode-${m.value}`}
                onClick={() => setOutputPreview(m.value)}
              >
                {m.label}
              </button>
            ))}
          </div>
          <p className="pnl-note">
            View-only simulation on the PDF sheet raster (vector markups remain unstyled).
          </p>
        </div>

        <div className="pnl-section" data-testid="pp-ink-coverage">
          <div className="pnl-subhead">Ink Coverage &amp; TAC</div>
          <div className="pnl-field">
            <span>TAC Warning Limit</span>
            <Select<string>
              value={String(tacLimit)}
              ariaLabel="TAC limit"
              options={[
                { value: "240", label: "240% (Newsprint)" },
                { value: "280", label: "280% (Uncoated)" },
                { value: "300", label: "300% (Standard Sheet)" },
                { value: "320", label: "320% (Coated)" },
              ]}
              onChange={(v) => setTacLimit(Number(v) || 300)}
            />
          </div>
          <button
            type="button"
            className="pnl-btn pnl-btn--sm"
            disabled={!docId || busy}
            data-testid="pp-analyze-ink"
            onClick={() => void analyzeActivePage()}
          >
            {busy ? "Analyzing…" : "Analyze Active Page"}
          </button>
          {ink && (
            <div className="pp-ink-list" data-testid="pp-ink-results">
              {(
                [
                  ["Cyan (C)", ink.avgC, "c"],
                  ["Magenta (M)", ink.avgM, "m"],
                  ["Yellow (Y)", ink.avgY, "y"],
                  ["Black (K)", ink.avgK, "k"],
                ] as const
              ).map(([label, val, cls]) => (
                <div className="pp-ink-row" key={cls}>
                  <div className="pp-ink-head">
                    <span>{label}</span>
                    <span>{val.toFixed(1)}%</span>
                  </div>
                  <div className="pp-ink-bar">
                    <div className={`pp-ink-fill pp-ink-fill--${cls}`} style={{ width: `${Math.min(100, val)}%` }} />
                  </div>
                </div>
              ))}
              <div className="pp-box-row">
                <span>Peak TAC</span>
                <strong>{ink.maxTacPct.toFixed(1)}%</strong>
              </div>
              <div className="pp-box-row">
                <span>Over {ink.limitPct}% limit</span>
                <strong>{ink.overLimitPct.toFixed(1)}% of page</strong>
              </div>
            </div>
          )}
          <div data-testid="pp-separations" style={{ marginTop: 8, display: "grid", gap: 4 }}>
            <div className="pnl-subhead">Plates, Overprint &amp; TAC Heatmap</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {(["c", "m", "y", "k"] as const).map((ch) => (
                <label key={ch} className="pnl-check">
                  <input
                    type="checkbox"
                    data-testid={`pp-plate-${ch}`}
                    checked={plates[ch]}
                    onChange={(e) => setPlates((p) => ({ ...p, [ch]: e.target.checked }))}
                  />
                  {ch.toUpperCase()}
                </label>
              ))}
            </div>
            <label className="pnl-check">
              <input
                type="checkbox"
                data-testid="pp-overprint-toggle"
                checked={overprintSim}
                onChange={(e) => setOverprintSim(e.target.checked)}
              />
              Overprint black ink simulation
            </label>
            <label className="pnl-check">
              <input
                type="checkbox"
                data-testid="pp-tac-heatmap-toggle"
                checked={tacHeatmap}
                onChange={(e) => setTacHeatmap(e.target.checked)}
              />
              Highlight TAC &gt; {tacLimit}% (magenta overlay)
            </label>
            {sampledPixels && (
              <canvas
                ref={previewCanvasRef}
                data-testid="pp-preview-canvas"
                style={{ width: "100%", borderRadius: 4, border: "1px solid var(--border-subtle)" }}
              />
            )}
          </div>
        </div>

        <div className="pnl-section" data-testid="pp-ink-manager">
          <div className="pnl-subhead">Spot Inks &amp; Overprint States</div>
          {!boxes ? (
            <p className="pnl-note">Open a document to inspect spot ink separations and overprint states.</p>
          ) : (
            <div className="pp-box-table">
              <div className="pp-box-row">
                <span>Spot / DeviceN Inks</span>
                <span>{boxes.spotInks.length ? `${boxes.spotInks.length} detected` : "Process only"}</span>
              </div>
              {boxes.spotInks.map((inkInfo) => (
                <div className="pp-box-row" key={`${inkInfo.kind}:${inkInfo.name}`}>
                  <span>{inkInfo.name}</span>
                  <span>{`${inkInfo.kind} → ${inkInfo.alternate}`}</span>
                </div>
              ))}
              <div className="pp-box-row">
                <span>Overprint (/OP, /op)</span>
                <span>
                  {boxes.overprint.strokeOverprint || boxes.overprint.fillOverprint
                    ? `Active (OPM ${boxes.overprint.overprintMode})`
                    : "None detected"}
                </span>
              </div>
              {(boxes.overprint.strokeOverprint || boxes.overprint.fillOverprint) && (
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  disabled={busy}
                  onClick={() => void handleStripOverprint()}
                >
                  Strip Overprint Flags
                </button>
              )}
            </div>
          )}
        </div>

        <div className="pnl-section" data-testid="pp-page-boxes">
          <div className="pnl-subhead">
            Page Boxes &amp; Colour {boxes ? `(p. ${boxes.pageNumber}/${boxes.pageCount})` : ""}
          </div>
          {!docId ? (
            <p className="pnl-note">Open a document to inspect page geometry boxes and colour spaces.</p>
          ) : !boxes ? (
            <p className="pnl-note">Inspecting page…</p>
          ) : (
            <div className="pp-box-table">
              <div className="pp-box-row"><span>MediaBox</span><span>{fmtBox(boxes.mediaBox)}</span></div>
              <div className="pp-box-row"><span>CropBox</span><span>{fmtBox(boxes.cropBox)}</span></div>
              <div className="pp-box-row"><span>TrimBox</span><span>{fmtBox(boxes.trimBox)}</span></div>
              <div className="pp-box-row"><span>BleedBox</span><span>{fmtBox(boxes.bleedBox)}</span></div>
              <div className="pp-box-row"><span>ArtBox</span><span>{fmtBox(boxes.artBox)}</span></div>
              <div className="pp-box-row">
                <span>Colour Spaces</span>
                <span>{boxes.colorSpaces.length ? boxes.colorSpaces.join(", ") : "None detected"}</span>
              </div>
              <div className="pp-box-row">
                <span>Output Intent</span>
                <span>{boxes.hasOutputIntent ? "Present" : "Missing"}</span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 4, marginTop: 4 }}>
                <label className="pnl-field">
                  <span>Bleed (in)</span>
                  <input type="number" step="0.0625" min="0" className="pnl-inp" value={bleedIn} onChange={(e) => setBleedIn(e.target.value)} />
                </label>
                <label className="pnl-field">
                  <span>Trim (in)</span>
                  <input type="number" step="0.0625" min="0" className="pnl-inp" value={trimIn} onChange={(e) => setTrimIn(e.target.value)} />
                </label>
              </div>
              <label className="pnl-check">
                <input type="checkbox" checked={applyAllPages} onChange={(e) => setApplyAllPages(e.target.checked)} />
                {`Apply to all ${boxes.pageCount} pages`}
              </label>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                disabled={busy}
                onClick={() => void applyCustomBoxes()}
              >
                Apply Bleed &amp; Trim
              </button>
            </div>
          )}
        </div>

        <div className="pnl-section">
          <div className="pnl-subhead">Prepress Tools</div>
          <div className="pnl-btnrow pnl-btnrow--wrap">
            <button type="button" className="pnl-btn2 pnl-btn2--sm" disabled={!docId} onClick={() => shell.preflightDocument()}>
              Preflight…
            </button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" disabled={!docId} onClick={() => shell.saveCopyPdfA()}>
              PDF/A…
            </button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" disabled={!docId} onClick={() => shell.flattenMarkups()}>
              Flatten…
            </button>
            {canUnflatten && (
              <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => shell.unflattenMarkups()}>
                Unflatten
              </button>
            )}
            <button type="button" className="pnl-btn2 pnl-btn2--sm" disabled={!docId} onClick={() => shell.printDocument()}>
              Print…
            </button>
          </div>
        </div>

        {note && <p className="pnl-note">{note}</p>}
      </div>
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
