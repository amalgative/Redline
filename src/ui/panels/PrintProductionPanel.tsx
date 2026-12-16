import { useEffect, useReducer, useState } from "react";
import { inspectPageBoxes, setPageBoxes, type PageBoxReport } from "../../engine/preflight/fixups";
import { docRegistry, replaceDocumentBytes } from "../../engine/documents/registry";
import { analyzeInkCoverage, type InkCoverageReport } from "../../engine/print/inkCoverage";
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
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [reloadKey, reload] = useReducer((n: number) => n + 1, 0);

  useEffect(
    () => bus.on("document:bytesChanged", (e) => { if (e.docId === docId) reload(); }),
    [docId],
  );

  useEffect(() => {
    setInk(null);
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
      setInk(analyzeInkCoverage(img.data, w, h, tacLimit));
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyStandardBleedTrim = async () => {
    if (!docId || !boxes || busy) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    const [x0, y0, x1, y1] = boxes.mediaBox;
    const bleedMargin = 9; // 0.125 in
    const trimMargin = 18; // 0.25 in
    if (x1 - x0 <= trimMargin * 2 || y1 - y0 <= trimMargin * 2) {
      setNote("Page is too small for 0.125 in bleed + trim insets.");
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      const next = await setPageBoxes(rt.pdfBytes.slice(0), currentPage, {
        bleedBox: [x0 + bleedMargin, y0 + bleedMargin, x1 - bleedMargin, y1 - bleedMargin],
        trimBox: [x0 + trimMargin, y0 + trimMargin, x1 - trimMargin, y1 - trimMargin],
      });
      const buf = next.buffer.slice(next.byteOffset, next.byteOffset + next.byteLength) as ArrayBuffer;
      await replaceDocumentBytes(docId, buf);
      setNote(`Applied 0.125 in BleedBox & TrimBox on p.${currentPage + 1} — save to keep.`);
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
        <span>Print Production</span>
      </div>
      <div className="pnl-body">
        <div className="pnl-section" data-testid="pp-output-preview">
          <div className="pnl-subhead">Output Preview</div>
          <div className="pp-mode-grid">
            {PREVIEW_MODES.map((m) => (
              <button
                key={m.value}
                type="button"
                className={`pnl-btn${outputPreview === m.value ? " on" : ""}`}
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
            className="pnl-btn"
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
              <button
                type="button"
                className="pnl-btn"
                disabled={busy}
                onClick={() => void applyStandardBleedTrim()}
              >
                Set 0.125 in Bleed &amp; Trim
              </button>
            </div>
          )}
        </div>

        <div className="pnl-section">
          <div className="pnl-subhead">Prepress Tools</div>
          <div className="pnl-btnrow">
            <button type="button" className="pnl-btn" disabled={!docId} onClick={() => shell.preflightDocument()}>
              Preflight…
            </button>
            <button type="button" className="pnl-btn" disabled={!docId} onClick={() => shell.saveCopyPdfA()}>
              PDF/A…
            </button>
            <button type="button" className="pnl-btn" disabled={!docId} onClick={() => shell.flattenMarkups()}>
              Flatten…
            </button>
            {canUnflatten && (
              <button type="button" className="pnl-btn" onClick={() => shell.unflattenMarkups()}>
                Unflatten
              </button>
            )}
            <button type="button" className="pnl-btn" disabled={!docId} onClick={() => shell.printDocument()}>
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
