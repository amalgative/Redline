import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import {
  describeCameraError,
  listCameras,
  mediaDevicesHost,
  openCamera,
  type CameraDevice,
  type CameraStream,
} from "../engine/scan/camera";
import {
  applyScanFilter,
  describeScan,
  runCameraScan,
  type ScanFilter,
  type ScanTarget,
} from "../engine/scan/pipeline";
import type { Point, Quad } from "../engine/scan/perspective";
import type { Bitmap } from "../engine/ocr/deskew";
import type { ScanEncoder, ScanPage } from "../engine/scan/scanToPdf";
import {
  DEFAULT_SHEET,
  SCANNER_COLOR_MODES,
  SCANNER_DPI_CHOICES,
  SCANNER_SOURCES,
  SHEET_CHOICES,
  clampJpegQuality,
  describeCompression,
  deskewCaveat,
  initialScanState,
  insertAction,
  moveCorner,
  normaliseQuad,
  quadProblem,
  resolutionFor,
  scannerStatus,
  seedQuad,
  sheetInches,
  traySummary,
  type ScanDialogState,
  type ScanSourceMode,
  type Shot,
} from "./scanDialogModel";
import {
  acquireFromScanner,
  base64ToArrayBuffer,
  hasTauri,
  listScanners,
  openScanApp,
  type ScannerListResult,
} from "../ipc/commands";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Insert ▸ From Scanner/Camera…
 *
 * Supports camera capture, image import, and native desktop hardware scanners
 * (SANE/ADF on Linux, WIA on Windows, SANE/Image Capture handoff on macOS).
 *
 * ## ⚠ Every number and every sentence is decided in `scanDialogModel.ts`
 *
 * Not tidiness: the unit suite does not render and a probe reads what is on
 * screen rather than whether it is right, so arithmetic inside this JSX would be
 * checkable by neither. `ocrDialogModel.ts` makes the same argument.
 *
 * ## ⚠⚠ THE TWO THINGS THIS DIALOG EXISTS TO SAY OUT LOUD
 *
 * 1. **What resolution this really is**, per sheet, BEFORE the shutter — a 4K
 *    capture of an ARCH-D sheet is 107 DPI against §H5.3's 300 floor.
 * 2. **That straightening is not a substitute for dragging the corners** — §H4a's
 *    ±15° is a scanner's range, and past ~18° it reports a tilted page as
 *    straight. The warning shows on exactly one combination and disappears the
 *    moment a corner moves.
 *
 * ## ⚠⚠ THE CAMERA IS STOPPED ON EVERY EXIT PATH
 *
 * A stream left running keeps the indicator light on after the dialog closes,
 * which users correctly read as a program spying on them. The effect's cleanup
 * is the single owner of that — not the Cancel handler, which is one path of
 * several (Escape, the backdrop, an unmount, a re-open on another device).
 */

export interface ScanDialogProps {
  open: boolean;
  /** For the "insert after page N" wording. 0 when no document is open. */
  pageCount: number;
  /** 0-based. */
  currentPage: number;
  onClose: () => void;
  /** Hands over the finished captures. The caller owns the document and undo. */
  onInsert: (pages: ScanPage[], target: ScanTarget, encode?: ScanEncoder) => void;
}

function makeJpegEncoder(quality: number): ScanEncoder {
  const q = clampJpegQuality(quality);
  return async (img: Bitmap) => {
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable for JPEG encoding.");
    ctx.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, "image/jpeg", q));
    if (!blob) throw new Error("JPEG compression failed.");
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: "image/jpeg" };
  };
}
/** How wide the preview is drawn, in CSS pixels. The frame is scaled to it. */
const PREVIEW_W = 520;

export function ScanDialog({ open, pageCount, currentPage, onClose, onInsert }: ScanDialogProps) {
  const tr = useT();
  const [sourceMode, setSourceMode] = useState<ScanSourceMode>("camera");
  const [scannerList, setScannerList] = useState<ScannerListResult | null>(null);
  const [selectedScannerId, setSelectedScannerId] = useState<string>("");
  const [scannerDpi, setScannerDpi] = useState<number>(300);
  const [scannerColor, setScannerColor] = useState<string>("Color");
  const [scannerSource, setScannerSource] = useState<string>("Flatbed");
  const [scanningHw, setScanningHw] = useState(false);

  const [state, setState] = useState<ScanDialogState>(initialScanState);
  const [devices, setDevices] = useState<CameraDevice[]>([]);
  const [activeDeviceId, setActiveDeviceId] = useState<string | null>(null);
  const [labelsKnown, setLabelsKnown] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [hasImportedPhoto, setHasImportedPhoto] = useState(false);
  /**
   * What the LAST capture's chain actually did.
   *
   * ⚠⚠ **A step that silently skipped and a step that silently failed produce
   * the same image.** `runCameraScan` reports both and this is where it is read:
   * "Not rectified — three of those corners are in a line" is something the user
   * fixes by moving a handle, and without it the only difference from a
   * successful capture is a thumbnail nobody can judge at 48px.
   * ⚠ The LAST one, not all of them: the settings apply to every shot, so a list
   * would repeat the same sentence per thumbnail.
   */
  const [lastScan, setLastScan] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoPreviewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const importedFrameRef = useRef<Bitmap | null>(null);
  const importedPreviewRef = useRef<Bitmap | null>(null);
  const streamRef = useRef<CameraStream | null>(null);
  /** ⚠ The captured PIXELS, off React state — a few 4K bitmaps in a `useState`
   *  is tens of megabytes copied on every keystroke. */
  const pixelsRef = useRef<Map<string, Bitmap>>(new Map());

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSourceMode("camera");
    setScanningHw(false);
    importedFrameRef.current = null;
    importedPreviewRef.current = null;
    setHasImportedPhoto(false);
    setState(initialScanState());
    pixelsRef.current.clear();
    setLastScan(null);
    setFrame(null);
    setActiveDeviceId(null);
    void listScanners().then((res) => {
      setScannerList(res);
      if (res.devices[0]) setSelectedScannerId(res.devices[0].id);
    });
  }, [open]);

  useEffect(() => {
    if (!open || sourceMode !== "camera") return;
    let cancelled = false;
    setError(null);

    const run = async () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (!video || !canvas) return;
      const host = mediaDevicesHost(video, canvas);
      try {
        const stream = await openCamera(host, state.deviceId ?? undefined);
        if (cancelled) {
          stream.stop();
          return;
        }
        streamRef.current = stream;
        const s = stream.settings();
        setFrame({ width: s.width, height: s.height });
        setState((prev) => ({ ...prev, quad: seedQuad(s.width, s.height) }));
        /* ⚠ Enumerated AFTER the stream opens: `enumerateDevices` withholds
           labels until permission has been granted once, so a list read before
           this is a column of empty strings. */
        const list = await listCameras(host);
        if (cancelled) return;
        setDevices(list.devices);
        setLabelsKnown(list.labelsKnown);
        setActiveDeviceId(s.deviceId ?? list.devices[0]?.id ?? null);
      } catch (e) {
        if (!cancelled) setError(describeCameraError(e));
      }
    };
    void run();

    return () => {
      cancelled = true;
      streamRef.current?.stop();
      streamRef.current = null;
    };
  }, [open, sourceMode, state.deviceId]);

  const resolution = useMemo(
    () => resolutionFor(frame?.width ?? 0, state.sheetId),
    [frame?.width, state.sheetId],
  );
  const caveat = deskewCaveat(state, frame);
  const problem = quadProblem(state.quad);
  const action = insertAction(state);
  const scale = frame ? PREVIEW_W / frame.width : 1;

  const toFrame = useCallback(
    (e: { clientX: number; clientY: number }, box: DOMRect): Point => ({
      x: (e.clientX - box.left) / scale,
      y: (e.clientY - box.top) / scale,
    }),
    [scale],
  );

  const importPhotoFile = async (file: File | null) => {
    if (!file) return;
    setError(null);
    try {
      const bmp = await createImageBitmap(file);
      const fullCanvas = document.createElement("canvas");
      fullCanvas.width = bmp.width;
      fullCanvas.height = bmp.height;
      const fullCtx = fullCanvas.getContext("2d");
      if (!fullCtx) {
        bmp.close();
        throw new Error("Canvas context unavailable for image decode.");
      }
      fullCtx.drawImage(bmp, 0, 0);
      const fullData = fullCtx.getImageData(0, 0, bmp.width, bmp.height);
      const fullBitmap: Bitmap = { width: bmp.width, height: bmp.height, data: fullData.data };

      // Build lightweight preview bitmap scaled to <= PREVIEW_W for live filter sliders
      const pw = Math.min(PREVIEW_W, Math.max(1, bmp.width));
      const ph = Math.max(1, Math.round((bmp.height / bmp.width) * pw));
      const prevCanvas = document.createElement("canvas");
      prevCanvas.width = pw;
      prevCanvas.height = ph;
      const prevCtx = prevCanvas.getContext("2d");
      if (prevCtx) {
        prevCtx.drawImage(bmp, 0, 0, pw, ph);
        const pData = prevCtx.getImageData(0, 0, pw, ph);
        importedPreviewRef.current = { width: pw, height: ph, data: pData.data };
      } else {
        importedPreviewRef.current = fullBitmap;
      }
      bmp.close();

      importedFrameRef.current = fullBitmap;
      setHasImportedPhoto(true);
      setFrame({ width: fullBitmap.width, height: fullBitmap.height });
      setState((prev) => ({ ...prev, quad: seedQuad(fullBitmap.width, fullBitmap.height) }));
      setLastScan(`Loaded photo ${file.name} (${fullBitmap.width}×${fullBitmap.height} px).`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    if (!hasImportedPhoto) return;
    const prevBmp = importedPreviewRef.current;
    const canvas = photoPreviewCanvasRef.current;
    if (!prevBmp || !canvas) return;
    const filtered = applyScanFilter(
      prevBmp,
      state.post.filter ?? "original",
      state.post.brightness ?? 0,
      state.post.contrast ?? 0,
    );
    canvas.width = filtered.width;
    canvas.height = filtered.height;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(filtered.data), filtered.width, filtered.height), 0, 0);
    }
  }, [hasImportedPhoto, frame, state.post.filter, state.post.brightness, state.post.contrast]);

  const capture = async () => {
    if (!frame) return;
    let raw: Bitmap | null = importedFrameRef.current;
    if (!raw) {
      const stream = streamRef.current;
      if (!stream) return;
      raw = await stream.grab();
      if (!raw) {
        setError("The camera stopped before the picture was taken. Try again.");
        return;
      }
    }
    const quad = state.quad === null ? null : normaliseQuad(state.quad);
    const { image, report } = runCameraScan(raw, quad, state.post);
    setLastScan(describeScan(report));
    const id = `shot-${Date.now()}-${state.shots.length}`;
    pixelsRef.current.set(id, image);

    /* A thumbnail, drawn small so the tray does not hold four 4K images. */
    const canvas = canvasRef.current;
    let thumb = "";
    if (canvas) {
      const tw = 96;
      const th = Math.max(1, Math.round((image.height / image.width) * tw));
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const src = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
        const bmp = await createImageBitmap(src);
        ctx.drawImage(bmp, 0, 0, tw, th);
        bmp.close();
        thumb = canvas.toDataURL("image/png");
      }
    }
    const shot: Shot = { id, width: image.width, height: image.height, thumb };
    setState((prev) => ({ ...prev, shots: [...prev.shots, shot] }));
  };

  const refreshScanners = async () => {
    setError(null);
    const res = await listScanners();
    setScannerList(res);
    if (res.devices[0] && !res.devices.some((d) => d.id === selectedScannerId)) {
      setSelectedScannerId(res.devices[0].id);
    }
  };

  const captureFromScanner = async () => {
    if (!selectedScannerId || scanningHw) return;
    setError(null);
    setScanningHw(true);
    try {
      const acquired = await acquireFromScanner(selectedScannerId, scannerDpi, scannerColor, scannerSource);
      const batch = acquired.pages?.length ? acquired.pages : [acquired.pngBase64];
      const addedShots: Shot[] = [];
      let lastReport = "";
      for (let i = 0; i < batch.length; i++) {
        const ab = base64ToArrayBuffer(batch[i]!);
        const blob = new Blob([ab], { type: "image/png" });
        const bmp = await createImageBitmap(blob);
        const c = document.createElement("canvas");
        c.width = bmp.width;
        c.height = bmp.height;
        const ctx = c.getContext("2d");
        if (!ctx) {
          bmp.close();
          throw new Error("Canvas context unavailable for scanned PNG decode.");
        }
        ctx.drawImage(bmp, 0, 0);
        bmp.close();
        const imgData = ctx.getImageData(0, 0, c.width, c.height);
        const rawImage: Bitmap = { width: c.width, height: c.height, data: imgData.data };
        const scanned = runCameraScan(rawImage, null, { ...state.post, perspective: false, filter: "original" });
        const image = applyScanFilter(
          scanned.image,
          state.post.filter ?? "original",
          state.post.brightness ?? 0,
          state.post.contrast ?? 0,
        );
        lastReport = describeScan(scanned.report);
        const id = `scan-${Date.now()}-${state.shots.length + i}`;
        pixelsRef.current.set(id, image);

        let thumb = "";
        const tw = 96;
        const th = Math.max(1, Math.round((image.height / image.width) * tw));
        const tCanvas = canvasRef.current;
        if (tCanvas) {
          tCanvas.width = tw;
          tCanvas.height = th;
          const tCtx = tCanvas.getContext("2d");
          if (tCtx) {
            const outData = new ImageData(new Uint8ClampedArray(image.data), image.width, image.height);
            const outBmp = await createImageBitmap(outData);
            tCtx.drawImage(outBmp, 0, 0, tw, th);
            outBmp.close();
            thumb = tCanvas.toDataURL("image/png");
          }
        }
        addedShots.push({ id, width: image.width, height: image.height, dpi: acquired.dpi, thumb });
      }
      setLastScan(
        `Acquired ${addedShots.length} page${addedShots.length === 1 ? "" : "s"} @ ${acquired.dpi} DPI from ${acquired.deviceId}${lastReport ? ` · ${lastReport}` : ""}`,
      );
      setState((prev) => ({
        ...prev,
        shots: [...prev.shots, ...addedShots],
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setScanningHw(false);
    }
  };

  const launchOsScanApp = async () => {
    setError(null);
    try {
      const msg = await openScanApp();
      setLastScan(msg);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const removeShot = (id: string) => {
    pixelsRef.current.delete(id);
    setState((prev) => ({ ...prev, shots: prev.shots.filter((s) => s.id !== id) }));
  };

  const submit = () => {
    if (!action.enabled) return;
    const pages: ScanPage[] = [];
    for (const s of state.shots) {
      const image = pixelsRef.current.get(s.id);
      if (!image) continue;
      /* ⚠ The DPI travels WITH the page, because it is what decides the page's
         real size — and a wrongly-sized page makes every measurement taken on it
         wrong, silently. `scanToPdf.ts`'s header carries the argument. */
      pages.push({ image, dpi: s.dpi ?? resolution.dpi });
    }
    if (pages.length === 0) return;
    const encode = state.compression === "jpeg" ? makeJpegEncoder(state.jpegQuality) : undefined;
    onInsert(pages, state.target, encode);
    onClose();
  };

  useModalEscape(open, onClose);

  if (!open) return null;

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={tr("dlg.scan.title")} onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <header className="modal-head">
          <strong>{tr("dlg.scan.title")}</strong>
          <span className="spacer" />
          <div className="ai-chip-row" role="group" aria-label="Capture source">
            <button
              type="button"
              className={`ai-chip${sourceMode === "camera" ? " ai-chip--active" : ""}`}
              data-testid="scan-source-camera"
              onClick={() => setSourceMode("camera")}
            >
              Camera
            </button>
            <button
              type="button"
              className={`ai-chip${sourceMode === "scanner" ? " ai-chip--active" : ""}`}
              data-testid="scan-source-scanner"
              onClick={() => setSourceMode("scanner")}
            >
              Hardware Scanner
            </button>
          </div>
        </header>
        <div className="modal-body">
          {error ? (
            <p className="hint warn" data-testid="scan-error">
              {error}
            </p>
          ) : null}

          {sourceMode === "scanner" ? (
            <section>
              <p className="hint" data-testid="scan-scanner-status">
                {scannerStatus(typeof navigator === "undefined" ? "" : navigator.platform, hasTauri())}
              </p>
              <p className="hint">
                {scannerList ? `${scannerList.backend.toUpperCase()}: ${scannerList.message}` : "Probing hardware scanners…"}
              </p>
              <label className="frow">
                <span>Scanner device</span>
                <select
                  value={selectedScannerId}
                  disabled={!scannerList || scannerList.devices.length === 0}
                  onChange={(e) => setSelectedScannerId(e.target.value)}
                >
                  {!scannerList || scannerList.devices.length === 0 ? (
                    <option value="">No scanner devices detected</option>
                  ) : (
                    scannerList.devices.map((dev) => (
                      <option key={dev.id} value={dev.id}>
                        {dev.name}
                      </option>
                    ))
                  )}
                </select>
              </label>
              <label className="frow">
                <span>Resolution (DPI)</span>
                <select value={String(scannerDpi)} onChange={(e) => setScannerDpi(Number(e.target.value) || 300)}>
                  {SCANNER_DPI_CHOICES.map((d) => (
                    <option key={d} value={String(d)}>
                      {d} DPI
                    </option>
                  ))}
                </select>
              </label>
              <label className="frow">
                <span>Color mode</span>
                <select value={scannerColor} onChange={(e) => setScannerColor(e.target.value)}>
                  {SCANNER_COLOR_MODES.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
              <label className="frow">
                <span>Source</span>
                <select
                  data-testid="scan-source"
                  value={scannerSource}
                  onChange={(e) => setScannerSource(e.target.value)}
                >
                  {SCANNER_SOURCES.map((src) => (
                    <option key={src} value={src}>
                      {src}
                    </option>
                  ))}
                </select>
              </label>
              <div className="pnl-btnrow">
                <button type="button" className="tool" onClick={() => void refreshScanners()}>
                  Refresh Scanners
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!hasTauri() || !selectedScannerId || scanningHw}
                  onClick={() => void captureFromScanner()}
                >
                  {scanningHw ? "Scanning…" : "Scan Page"}
                </button>
                {hasTauri() && (
                  <button type="button" className="tool" onClick={() => void launchOsScanApp()}>
                    Open OS Scan App…
                  </button>
                )}
              </div>
            </section>
          ) : (
            <>
              {/* The preview, with the four handles over it. */}
              <div
                data-testid="scan-preview"
                style={{ position: "relative", width: PREVIEW_W, maxWidth: "100%", userSelect: "none" }}
                onPointerMove={(e) => {
                  if (dragging === null || state.quad === null || !frame) return;
                  const box = e.currentTarget.getBoundingClientRect();
                  setState((prev) => ({
                    ...prev,
                    quad: prev.quad === null ? null : moveCorner(prev.quad, dragging, toFrame(e, box), frame),
                  }));
                }}
                onPointerUp={() => setDragging(null)}
                onPointerLeave={() => setDragging(null)}
              >
                <video
                  ref={videoRef}
                  data-testid="scan-video"
                  playsInline
                  muted
                  style={{
                    width: "100%",
                    display: hasImportedPhoto ? "none" : "block",
                    background: "var(--bg-elev)",
                  }}
                />
                {hasImportedPhoto && (
                  <canvas
                    ref={photoPreviewCanvasRef}
                    data-testid="scan-photo-preview"
                    style={{ width: "100%", display: "block", background: "var(--bg-elev)" }}
                  />
                )}
                {state.quad?.map((p, i) => (
                  <div
                    key={i}
                    data-testid={`scan-handle-${i}`}
                    role="slider"
                    tabIndex={0}
                    aria-label={["Top left", "Top right", "Bottom right", "Bottom left"][i]}
                    aria-valuenow={Math.round(p.x)}
                    onPointerDown={() => setDragging(i)}
                    style={{
                      position: "absolute",
                      left: p.x * scale - 7,
                      top: p.y * scale - 7,
                      width: 14,
                      height: 14,
                      borderRadius: 7,
                      border: "2px solid var(--accent)",
                      background: "var(--bg-panel)",
                      cursor: "grab",
                    }}
                  />
                ))}
              </div>

              {problem ? (
                <p className="hint warn" data-testid="scan-quad-problem">
                  {problem}
                </p>
              ) : null}

              <p className="hint" data-testid="scan-scanner-status">
                {scannerStatus(typeof navigator === "undefined" ? "" : navigator.platform, hasTauri())}
              </p>

              <div className="pnl-btnrow">
                <button
                  type="button"
                  className="tool"
                  data-testid="scan-import-photo"
                  onClick={() => photoInputRef.current?.click()}
                >
                  Import Photo…
                </button>
                {hasImportedPhoto && (
                  <button
                    type="button"
                    className="tool"
                    onClick={() => {
                      importedFrameRef.current = null;
                      importedPreviewRef.current = null;
                      setHasImportedPhoto(false);
                      const s = streamRef.current?.settings();
                      if (s) {
                        setFrame({ width: s.width, height: s.height });
                        setState((p) => ({ ...p, quad: seedQuad(s.width, s.height) }));
                      } else {
                        setFrame(null);
                      }
                    }}
                  >
                    Use Live Camera
                  </button>
                )}
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: "none" }}
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    void importPhotoFile(f);
                    e.target.value = "";
                  }}
                />
              </div>

              <label className="frow">
                <span>Camera</span>
                <select
                  data-testid="scan-device"
                  value={state.deviceId ?? activeDeviceId ?? ""}
                  disabled={devices.length === 0}
                  onChange={(e) => setState((p) => ({ ...p, deviceId: e.target.value }))}
                >
                  {devices.map((d, i) => (
                    <option key={d.id} value={d.id}>
                      {d.label === "" ? `Camera ${i + 1}` : d.label}
                    </option>
                  ))}
                </select>
              </label>
              {!labelsKnown && devices.length > 0 ? (
                <p className="hint" data-testid="scan-labels-hint">
                  Allow camera access to see the device names.
                </p>
              ) : null}

              <label className="frow">
                <span>Sheet size</span>
                <select
                  data-testid="scan-sheet"
                  value={state.sheetId}
                  onChange={(e) => setState((p) => ({ ...p, sheetId: e.target.value }))}
                >
                  {SHEET_CHOICES.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className={resolution.verdict === "ocr" ? "hint" : "hint warn"} data-testid="scan-resolution">
                {resolution.sentence}
              </p>

              <label className="frow">
                <span>Correct perspective</span>
                <input
                  type="checkbox"
                  data-testid="scan-perspective"
                  checked={state.post.perspective !== false}
                  onChange={(e) => setState((p) => ({ ...p, post: { ...p.post, perspective: e.target.checked } }))}
                />
              </label>
              <label className="frow">
                <span>Straighten</span>
                <input
                  type="checkbox"
                  data-testid="scan-deskew"
                  checked={state.post.deskew === true}
                  onChange={(e) => setState((p) => ({ ...p, post: { ...p.post, deskew: e.target.checked } }))}
                />
              </label>
              {caveat ? (
                <p className="hint warn" data-testid="scan-deskew-caveat">
                  {caveat}
                </p>
              ) : null}
              <label className="frow">
                <span>Remove specks</span>
                <input
                  type="checkbox"
                  data-testid="scan-despeckle"
                  checked={state.post.despeckle === true}
                  onChange={(e) => setState((p) => ({ ...p, post: { ...p.post, despeckle: e.target.checked } }))}
                />
              </label>
              <label className="frow">
                <span>Filter</span>
                <select
                  data-testid="scan-filter-select"
                  value={state.post.filter ?? "original"}
                  onChange={(e) =>
                    setState((p) => ({ ...p, post: { ...p.post, filter: e.target.value as ScanFilter } }))
                  }
                >
                  <option value="original">Original (preserves colored redlines)</option>
                  <option value="enhance">Enhance Whitepaper &amp; Ink</option>
                  <option value="grayscale">Grayscale</option>
                  <option value="bw">Black &amp; White (Binarize)</option>
                </select>
              </label>
              <label className="frow">
                <span>Brightness ({state.post.brightness ?? 0})</span>
                <input
                  type="range"
                  data-testid="scan-brightness"
                  min={-100}
                  max={100}
                  step={5}
                  value={state.post.brightness ?? 0}
                  onChange={(e) =>
                    setState((p) => ({ ...p, post: { ...p.post, brightness: Number(e.target.value) } }))
                  }
                />
              </label>
              <label className="frow">
                <span>Contrast ({state.post.contrast ?? 0})</span>
                <input
                  type="range"
                  data-testid="scan-contrast"
                  min={-100}
                  max={100}
                  step={5}
                  value={state.post.contrast ?? 0}
                  onChange={(e) =>
                    setState((p) => ({ ...p, post: { ...p.post, contrast: Number(e.target.value) } }))
                  }
                />
              </label>
            </>
          )}

          <label className="frow">
            <span>Add</span>
            <select
              data-testid="scan-target"
              value={state.target.kind}
              onChange={(e) =>
                setState((p) => ({
                  ...p,
                  target:
                    e.target.value === "new-document"
                      ? { kind: "new-document" }
                      : { kind: "insert-pages", after: currentPage },
                }))
              }
            >
              <option value="new-document">As a new document</option>
              <option value="insert-pages" disabled={pageCount === 0}>
                {`After page ${currentPage + 1} of this document`}
              </option>
            </select>
          </label>
          <label className="frow">
            <span>Compression</span>
            <select
              data-testid="scan-compression"
              value={state.compression}
              onChange={(e) =>
                setState((p) => ({
                  ...p,
                  compression: e.target.value === "jpeg" ? "jpeg" : "png",
                }))
              }
            >
              <option value="png">Lossless PNG (best for drawings &amp; OCR)</option>
              <option value="jpeg">JPEG (smaller file size)</option>
            </select>
          </label>
          {state.compression === "jpeg" && (
            <label className="frow">
              <span>JPEG quality ({Math.round(clampJpegQuality(state.jpegQuality) * 100)}%)</span>
              <input
                type="range"
                data-testid="scan-jpeg-quality"
                min={50}
                max={95}
                step={5}
                value={Math.round(clampJpegQuality(state.jpegQuality) * 100)}
                onChange={(e) =>
                  setState((p) => ({
                    ...p,
                    jpegQuality: clampJpegQuality(Number(e.target.value) / 100),
                  }))
                }
              />
            </label>
          )}
          <p className="hint" data-testid="scan-compression-hint">
            {describeCompression(state.compression, state.jpegQuality)}
          </p>

          <div data-testid="scan-tray" className="dlg-row-inline--wrap">
            {state.shots.map((s) => (
              <button
                key={s.id}
                type="button"
                className="tool"
                data-testid="scan-shot"
                title="Remove this photograph"
                onClick={() => removeShot(s.id)}
              >
                {s.thumb === "" ? `${s.width}×${s.height}` : <img src={s.thumb} alt="" width={48} />}
              </button>
            ))}
          </div>
          {lastScan ? (
            <p className="hint" data-testid="scan-last">
              {lastScan}
            </p>
          ) : null}
        </div>
        <footer className="modal-foot">
          <span className="dlg-foot-meta" data-testid="scan-tray-summary">
            {traySummary(state, resolution)}
          </span>
          {sourceMode === "camera" && (
            <button type="button" className="btn" data-testid="scan-capture" disabled={!frame} onClick={() => void capture()}>
              Take photograph
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            data-testid="scan-insert"
            disabled={!action.enabled}
            title={action.reason ?? ""}
            onClick={submit}
          >
            {action.label}
          </button>
        </footer>
        {/* ⚠ Off-screen rather than hidden: a `display:none` canvas has no
            backing store in some engines and `drawImage` into it is a no-op. */}
        <canvas ref={canvasRef} style={{ position: "absolute", left: -10000, top: -10000 }} />
      </div>
    </div>
  );
}

/** ⚠ Re-exported so `App.tsx` need not reach into the model for one type. */
export type { ScanTarget };
export const SCAN_DEFAULT_SHEET_INCHES = sheetInches(DEFAULT_SHEET);
export type { Quad };
