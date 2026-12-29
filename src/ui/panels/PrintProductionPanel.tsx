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
import { useAppStore } from "../../state/store";
import {
  renderTrapOverlayRgba,
  rgbToCmyk,
  type InkCoverageReport,
  type PlateVisibility,
  type TrapRiskReport,
} from "../../engine/print/inkCoverage";
import { analyzeInkCoverageFast, analyzeTrapRisksFast, renderPlatePreviewFast } from "../../engine/print/prepressNative";
import {
  CMYK_PROFILES,
  convertPdfRgbToCmyk,
  type CmykProfileId,
} from "../../engine/print/colorConversion";
import {
  buildBatchPdfASummaryCsv,
  buildBatchPdfASummaryPdf,
  runBatchPdfAConversion,
  type BatchPdfASummary,
} from "../../engine/pdfa/batchPdfA";
import type { PdfaStandard } from "../../engine/pdfa/convertPdfA";
import { convertToPdfX4 } from "../../engine/pdfa/convertPdfX4";
import { pdfaFontSourceNow } from "../../state/fontStore";
import { pickSaveAnyFile, pickSavePdf, writeFileBytes } from "../../ipc/commands";
import { bus } from "../../ipc/bus";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useFlattenStore } from "../../state/flattenStore";
import { useShell } from "../shell/ShellContext";
import { useT } from "../useT";
import { Select } from "../common/Select";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";

type PreviewMode = "none" | "grayscale" | "cmyk-soft" | "high-contrast";

const PREVIEW_MODES: readonly { value: PreviewMode; label: string }[] = [
  { value: "none", label: "Normal" },
  { value: "grayscale", label: "Grayscale" },
  { value: "cmyk-soft", label: "CMYK Proof" },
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
  const tr = useT();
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
  const [trapOverlay, setTrapOverlay] = useState(() => useAppStore.getState().trapOverlay.enabled);
  const [trapThreshold, setTrapThreshold] = useState<number>(() => useAppStore.getState().trapOverlay.thresholdPct);
  const [trapRisk, setTrapRisk] = useState<TrapRiskReport | null>(null);
  const [sampledPixels, setSampledPixels] = useState<{ rgba: Uint8ClampedArray; width: number; height: number } | null>(null);
  const [cursorInk, setCursorInk] = useState<{ c: number; m: number; y: number; k: number; tac: number } | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const batchPdfaInputRef = useRef<HTMLInputElement>(null);
  const [batchPdfaFiles, setBatchPdfaFiles] = useState<{ name: string; bytes: Uint8Array }[]>([]);
  const [batchPdfaStd, setBatchPdfaStd] = useState<PdfaStandard>("PDF/A-2b");
  const [batchPdfaSummary, setBatchPdfaSummary] = useState<BatchPdfASummary | null>(null);
  const [batchPdfaBusy, setBatchPdfaBusy] = useState(false);
  const [bleedIn, setBleedIn] = useState("0.125");
  const [trimIn, setTrimIn] = useState("0.25");
  const [cmykProfile, setCmykProfile] = useState<CmykProfileId>("fogra39");
  const [remapSpots, setRemapSpots] = useState(true);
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
    setTrapRisk(null);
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
    let cancelled = false;
    void renderPlatePreviewFast(sampledPixels.rgba, sampledPixels.width, sampledPixels.height, {
      plates,
      overprint: overprintSim,
      highlightTacLimit: tacHeatmap ? tacLimit : null,
    }).then((rendered) => {
      if (cancelled) return;
      canvas.width = sampledPixels.width;
      canvas.height = sampledPixels.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      if (trapOverlay) {
        const trap = renderTrapOverlayRgba(sampledPixels.rgba, sampledPixels.width, sampledPixels.height, trapThreshold);
        for (let off = 0; off < rendered.length; off += 4) {
          const ta = (trap[off + 3] ?? 0) / 255;
          if (ta > 0) {
            rendered[off] = Math.round((rendered[off] ?? 0) * (1 - ta) + (trap[off] ?? 0) * ta);
            rendered[off + 1] = Math.round((rendered[off + 1] ?? 0) * (1 - ta) + (trap[off + 1] ?? 0) * ta);
            rendered[off + 2] = Math.round((rendered[off + 2] ?? 0) * (1 - ta) + (trap[off + 2] ?? 0) * ta);
          }
        }
      }
      const imgData = new ImageData(new Uint8ClampedArray(rendered), sampledPixels.width, sampledPixels.height);
      ctx.putImageData(imgData, 0, 0);
    });
    return () => {
      cancelled = true;
    };
  }, [sampledPixels, plates, overprintSim, tacHeatmap, trapOverlay, trapThreshold, tacLimit]);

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
      const [inkRep, trapRep] = await Promise.all([
        analyzeInkCoverageFast(img.data, w, h, tacLimit),
        analyzeTrapRisksFast(img.data, w, h, trapThreshold),
      ]);
      setInk(inkRep);
      setTrapRisk(trapRep);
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

  const handleConvertCmyk = async () => {
    if (!docId || busy) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    setBusy(true);
    setNote(null);
    try {
      const res = await convertPdfRgbToCmyk(new Uint8Array(rt.pdfBytes), {
        profile: cmykProfile,
        remapSpotsToProcess: remapSpots,
      });
      await replaceDocumentBytes(docId, toExactBuf(res.bytes));
      const profLabel = CMYK_PROFILES.find((p) => p.id === cmykProfile)?.id.toUpperCase() ?? cmykProfile;
      setNote(
        `Converted ${res.rgbOpsConverted} RGB ops (${res.spotsRemapped} spot inks remapped) using ${profLabel} — save to keep.`,
      );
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
          <div className="pnl-subhead">{tr("pp.outputPreview")}</div>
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
          <div className="pnl-subhead">{tr("pp.inkCoverage")}</div>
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
              onChange={(v) => {
                const next = Number(v) || 300;
                setTacLimit(next);
                if (tacHeatmap) useAppStore.getState().setTacOverlay({ enabled: true, limitPct: next });
              }}
            />
          </div>
          <button
            type="button"
            className="pnl-btn pnl-btn--sm"
            disabled={!docId || busy}
            data-testid="pp-analyze-ink"
            onClick={() => void analyzeActivePage()}
          >
            {busy ? tr("pp.analyzing") : tr("pp.analyzeActivePage")}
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
          <div data-testid="pp-separations" className="pnl-sep-grid">
            <div className="pnl-subhead">{tr("pp.separations")}</div>
            <div className="pnl-row-wrap">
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
              {tr("pp.overprintSim")}
            </label>
            <label className="pnl-check">
              <input
                type="checkbox"
                data-testid="pp-tac-heatmap-toggle"
                checked={tacHeatmap}
                onChange={(e) => {
                  const next = e.target.checked;
                  setTacHeatmap(next);
                  useAppStore.getState().setTacOverlay({ enabled: next, limitPct: tacLimit });
                }}
              />
              Highlight TAC &gt; {tacLimit}% (magenta overlay)
            </label>
            <label className="pnl-check">
              <input
                type="checkbox"
                data-testid="pp-trap-heatmap-toggle"
                checked={trapOverlay}
                onChange={(e) => {
                  const next = e.target.checked;
                  setTrapOverlay(next);
                  useAppStore.getState().setTrapOverlay({ enabled: next, thresholdPct: trapThreshold });
                }}
              />
              {tr("pp.trapOverlay")}
            </label>
            <div className="pnl-field" data-testid="pp-trap-threshold">
              <span>{tr("pp.trapSensitivity")}</span>
              <Select<string>
                value={String(trapThreshold)}
                ariaLabel={tr("pp.trapSensitivity")}
                options={[
                  { value: "60", label: "60% (Strict)" },
                  { value: "85", label: "85% (Standard)" },
                  { value: "120", label: "120% (Relaxed)" },
                ]}
                onChange={(v) => {
                  const next = Number(v) || 85;
                  setTrapThreshold(next);
                  useAppStore.getState().setTrapOverlay({ thresholdPct: next });
                  if (sampledPixels) {
                    void analyzeTrapRisksFast(sampledPixels.rgba, sampledPixels.width, sampledPixels.height, next).then(setTrapRisk);
                  }
                }}
              />
            </div>
            {trapRisk && (
              <div className="pp-box-row" data-testid="pp-trap-summary">
                <span>{tr("pp.trapRisk")}</span>
                <span>
                  {trapRisk.riskEdgeCount === 0
                    ? tr("pp.trapNone")
                    : `${trapRisk.riskPct.toFixed(1)}% (${trapRisk.worstPair ?? "mixed"}, suggest ${trapRisk.suggestedTrapPt.toFixed(2)} pt)`}
                </span>
              </div>
            )}
            {sampledPixels && (
              <>
                <canvas
                  ref={previewCanvasRef}
                  data-testid="pp-preview-canvas"
                  className="pnl-preview-canvas"
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (rect.width <= 0 || rect.height <= 0) return;
                    const px = Math.max(0, Math.min(sampledPixels.width - 1, Math.floor(((e.clientX - rect.left) / rect.width) * sampledPixels.width)));
                    const py = Math.max(0, Math.min(sampledPixels.height - 1, Math.floor(((e.clientY - rect.top) / rect.height) * sampledPixels.height)));
                    const off = (py * sampledPixels.width + px) * 4;
                    const r = sampledPixels.rgba[off] ?? 255;
                    const g = sampledPixels.rgba[off + 1] ?? 255;
                    const b = sampledPixels.rgba[off + 2] ?? 255;
                    const cmyk = rgbToCmyk(r, g, b);
                    const c = Math.round(cmyk.c);
                    const m = Math.round(cmyk.m);
                    const y = Math.round(cmyk.y);
                    const k = Math.round(cmyk.k);
                    setCursorInk({ c, m, y, k, tac: c + m + y + k });
                  }}
                  onMouseLeave={() => setCursorInk(null)}
                />
                {cursorInk && (
                  <div className="pp-cursor-ink" data-testid="pp-cursor-ink">
                    C {cursorInk.c}% · M {cursorInk.m}% · Y {cursorInk.y}% · K {cursorInk.k}% · TAC {cursorInk.tac}%
                  </div>
                )}
              </>
            )}
            {ink?.plateBreakdown && (
              <div className="pp-plate-bars" data-testid="pp-plate-bars">
                {(["c", "m", "y", "k"] as const).map((ch) => {
                  const m = ink.plateBreakdown![ch];
                  return (
                    <div key={ch} className="pp-box-row">
                      <span>{ch.toUpperCase()} avg / peak</span>
                      <span>{m.meanPct.toFixed(1)}% / {m.peakPct.toFixed(0)}%</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="pnl-section" data-testid="pp-ink-manager">
          <div className="pnl-subhead">{tr("pp.spotInks")}</div>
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
              <div className="pp-box-row">
                <span>CMYK Profile</span>
                <Select<CmykProfileId>
                  value={cmykProfile}
                  ariaLabel="CMYK conversion profile"
                  onChange={setCmykProfile}
                  options={CMYK_PROFILES.map((p) => ({ value: p.id, label: p.id.toUpperCase() }))}
                />
              </div>
              <label className="dlg-check">
                <input
                  type="checkbox"
                  checked={remapSpots}
                  onChange={(e) => setRemapSpots(e.target.checked)}
                />
                <span>Remap Spot Inks → Process CMYK</span>
              </label>
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="print-convert-cmyk"
                disabled={!docId || busy}
                onClick={() => void handleConvertCmyk()}
              >
                Convert to CMYK…
              </button>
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
              <div className="pnl-bleed-grid">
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

        <div className="pnl-section" data-testid="pp-batch-pdfa-section">
          <div className="pnl-subhead">{tr("pp.batchPdfa")}</div>
          <div className="pnl-btnrow pnl-btnrow--wrap">
            <input
              ref={batchPdfaInputRef}
              type="file"
              accept=".pdf"
              multiple
              className="pnl-hidden-file"
              data-testid="pp-batch-pdfa-input"
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                e.target.value = "";
                if (files.length === 0) return;
                void Promise.all(
                  files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
                ).then((loaded) => {
                  setBatchPdfaFiles(loaded);
                  setBatchPdfaSummary(null);
                  setNote(`Queued ${loaded.length} PDF${loaded.length === 1 ? "" : "s"} for batch ${batchPdfaStd}.`);
                });
              }}
            />
            <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => batchPdfaInputRef.current?.click()}>
              Add PDFs… ({batchPdfaFiles.length})
            </button>
            <span data-testid="pp-batch-pdfa-std">
              <Select<PdfaStandard>
                className="pnl-inp"
                ariaLabel="Batch PDF/A standard"
                value={batchPdfaStd}
                onChange={setBatchPdfaStd}
                options={[
                  { value: "PDF/A-2b", label: "PDF/A-2b" },
                  { value: "PDF/A-3b", label: "PDF/A-3b" },
                ]}
              />
            </span>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="pp-batch-pdfa-run"
              disabled={batchPdfaBusy || batchPdfaFiles.length === 0}
              onClick={() => {
                void (async () => {
                  setBatchPdfaBusy(true);
                  try {
                    const summary = await runBatchPdfAConversion(batchPdfaFiles, {
                      standard: batchPdfaStd,
                      fonts: await pdfaFontSourceNow(),
                    });
                    setBatchPdfaSummary(summary);
                    setNote(`Batch ${batchPdfaStd}: ${summary.convertedCount}/${summary.total} converted.`);
                  } finally {
                    setBatchPdfaBusy(false);
                  }
                })();
              }}
            >
              {batchPdfaBusy ? "Converting…" : "Run Batch PDF/A"}
            </button>
          </div>
          {batchPdfaSummary && (
            <div className="pp-box-table">
              <div className="pnl-note" role="status" aria-live="polite">
                {batchPdfaSummary.convertedCount} converted · {batchPdfaSummary.needsApprovalCount} font approval ·{" "}
                {batchPdfaSummary.refusedCount} refused · {batchPdfaSummary.errorCount} errors
              </div>
              {batchPdfaSummary.items.map((it, idx) => (
                <div className="pp-batch-row" key={`${it.name}-${idx}`}>
                  <span>{it.name}</span>
                  <span className="hint">{it.status}</span>
                </div>
              ))}
              <div className="pnl-btnrow pnl-btnrow--wrap">
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="pp-batch-pdfa-pdf"
                  onClick={() => {
                    void (async () => {
                      const pdf = await buildBatchPdfASummaryPdf(batchPdfaSummary);
                      const out = await pickSavePdf(`batch-${batchPdfaStd.replace(/\W+/g, "-").toLowerCase()}-report.pdf`);
                      if (!out) return;
                      await writeFileBytes(out, pdf, "application/pdf");
                      setNote(`Saved Batch PDF/A summary report to ${out}.`);
                    })();
                  }}
                >
                  Summary PDF…
                </button>
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="pp-batch-pdfa-csv"
                  onClick={() => {
                    void (async () => {
                      const csv = buildBatchPdfASummaryCsv(batchPdfaSummary);
                      const out = await pickSaveAnyFile(`batch-${batchPdfaStd.replace(/\W+/g, "-").toLowerCase()}-report.csv`);
                      if (!out) return;
                      await writeFileBytes(out, new TextEncoder().encode(csv), "text/csv");
                      setNote(`Saved Batch PDF/A CSV report to ${out}.`);
                    })();
                  }}
                >
                  Summary CSV…
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="pnl-section">
          <div className="pnl-subhead">{tr("pp.prepressTools")}</div>
          <div className="pnl-btnrow pnl-btnrow--wrap">
            <button type="button" className="pnl-btn2 pnl-btn2--sm" disabled={!docId} onClick={() => shell.preflightDocument()}>
              Preflight…
            </button>
            <button type="button" className="pnl-btn2 pnl-btn2--sm" disabled={!docId} onClick={() => shell.saveCopyPdfA()}>
              PDF/A…
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="print-export-pdfx4"
              disabled={!docId || busy}
              onClick={() => {
                if (!docId) return;
                const rt = docRegistry.get(docId);
                if (!rt) return;
                void (async () => {
                  setBusy(true);
                  setNote(null);
                  try {
                    const baseName = (activeDoc?.name || "document.pdf").replace(/\.pdf$/i, "");
                    const res = await convertToPdfX4(new Uint8Array(rt.pdfBytes.slice(0)), {
                      title: baseName,
                      bleedInsetPt: Math.max(0, (Number(bleedIn) || 0) * 72),
                      trimInsetPt: Math.max(0, (Number(trimIn) || 0) * 72),
                    });
                    const out = await pickSavePdf(`${baseName}-pdfx4.pdf`);
                    if (!out) return;
                    await writeFileBytes(out, res.bytes, "application/pdf");
                    setNote(`Saved PDF/X-4 copy (${res.pagesUpdated} page${res.pagesUpdated === 1 ? "" : "s"}).`);
                  } catch (e) {
                    setNote(e instanceof Error ? e.message : String(e));
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              Export PDF/X-4…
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

        {note && <p className="pnl-note" role="status" aria-live="polite">{note}</p>}
      </div>
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}
