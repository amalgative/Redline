import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { normalizePdfSheets, parsePageRange } from "../engine/export/pageOps";
import { docRegistry, replaceDocumentBytes } from "../engine/documents/registry";
import { conductor } from "../engine/conductor/conductor";
import { SHEET_SIZES } from "../engine/pages/sheetSizes";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

/**
 * Document ▸ Page Setup (Feature_list.md §1873, §239) — set the size and/or
 * rotation of a range of pages.
 *
 * ⚠⚠ **This dialog's job is to be honest about a limit the model has.** Pages
 * are resized by cropping the source sheet, so a page can only be made SMALLER;
 * nothing in this editor can enlarge a page or scale its content (see
 * `engine/pages/pageSetup.ts` for the measurement). A dialog that offered every
 * sheet size and then quietly did nothing on the ones that did not fit would be
 * `docs/TODO.md`'s F11 defect — a control doing something other than what its
 * label says — so the preview below names the refusals **before** Apply is
 * pressed, and Apply is disabled when nothing would change.
 *
 * ⚠ The preview comes from `page.setup` with `dryRun`, not from a plan computed
 * here. Whether a size fits depends on each page's source size, which is
 * resolved through the renderer when the Pages panel's cache is cold; a second
 * implementation in this file would disagree with the real one on exactly the
 * pages nobody had looked at yet.
 */

interface Props {
  open: boolean;
  docId: string | null;
  pageCount: number;
  /** Current page (0-based) — seeds the default range. */
  currentPage: number;
  onClose: () => void;
}

type Rotation = 0 | 90 | 180 | 270;

interface Preview {
  resized: number;
  rotated: number;
  unchanged: number;
  refused: { page: number; reason: string }[];
  summary: string;
}

const KEEP = "__keep__";
const CUSTOM = "__custom__";

export function PageSetupDialog({ open, docId, pageCount, currentPage, onClose }: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<"crop" | "normalize">("crop");
  const [normMode, setNormMode] = useState<"fit" | "pad">("fit");
  const [normForceLandscape, setNormForceLandscape] = useState(false);
  const [range, setRange] = useState("");
  const [sizeId, setSizeId] = useState<string>(KEEP);
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const [customW, setCustomW] = useState("");
  const [customH, setCustomH] = useState("");
  const [rotate, setRotate] = useState<Rotation | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const indices = useMemo(() => {
    const text = range.trim();
    if (!text) return [Math.min(Math.max(currentPage, 0), pageCount - 1)];
    return parsePageRange(text, pageCount);
  }, [range, currentPage, pageCount]);

  // The arguments the action will be given — one place, so the preview and the
  // apply cannot be asked different questions.
  const args = useMemo(() => {
    const a: Record<string, unknown> = { docId, pages: indices };
    if (sizeId === CUSTOM) {
      const w = Number(customW);
      const h = Number(customH);
      if (w > 0 && h > 0) {
        a.width = w;
        a.height = h;
        a.orientation = orientation;
      }
    } else if (sizeId !== KEEP) {
      a.sizeId = sizeId;
      a.orientation = orientation;
    }
    if (rotate !== null) a.rotate = rotate;
    return a;
  }, [docId, indices, sizeId, customW, customH, orientation, rotate]);

  const asksForSomething = "sizeId" in args || "width" in args || "rotate" in args;

  useEffect(() => {
    if (!open || !docId || !indices.length || !asksForSomething) {
      setPreview(null);
      setError("");
      return;
    }
    let cancelled = true;
    // ⚠ The cancel flag guards against an out-of-order reply overwriting a
    // newer preview: the size resolution is async and a slow page can answer
    // after the user has already changed the sheet.
    cancelled = false;
    void (async () => {
      /**
       * ⚠⚠ `conductor.dispatch` NEVER THROWS — every outcome comes back as a
       * `DispatchResult`, so a `catch` here would never fire and a refused
       * preview would read as a successful empty one. The typechecker is what
       * said so; the first version of this file had a try/catch and an `as`.
       */
      const r = await conductor.dispatch("page.setup", { ...args, dryRun: true });
      if (cancelled) return;
      if (!r.ok) {
        setPreview(null);
        setError(r.error);
        return;
      }
      setPreview(r.result as Preview);
      setError("");
    })();
    return () => {
      cancelled = true;
    };
  }, [open, docId, args, indices.length, asksForSomething]);

  useModalEscape(open, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  const normSize = useMemo(() => {
    if (sizeId === CUSTOM) {
      const w = Number(customW);
      const h = Number(customH);
      return w >= 8 && h >= 8 ? { w, h } : null;
    }
    const found = SHEET_SIZES.find((s) => s.id === sizeId) ?? SHEET_SIZES[0];
    if (!found) return null;
    const isLand = orientation === "landscape";
    const lo = Math.min(found.width, found.height);
    const hi = Math.max(found.width, found.height);
    return isLand ? { w: hi, h: lo } : { w: lo, h: hi };
  }, [sizeId, customW, customH, orientation]);

  if (!open) return null;

  const willChange =
    mode === "normalize"
      ? !!docId && indices.length > 0 && !!normSize
      : !!preview && preview.resized + preview.rotated > 0;

  const submit = async () => {
    if (!willChange || busy || !docId) return;
    if (mode === "normalize") {
      if (!normSize) return;
      setBusy(true);
      setError("");
      try {
        const srcBuf = docRegistry.get(docId)?.pdfBytes;
        if (!srcBuf) throw new Error("Document bytes are not available for normalization.");
        const outBytes = await normalizePdfSheets(new Uint8Array(srcBuf), {
          targetWidthPt: normSize.w,
          targetHeightPt: normSize.h,
          mode: normMode,
          forceLandscape: normForceLandscape,
          pages: indices,
        });
        const ab = outBytes.buffer.slice(outBytes.byteOffset, outBytes.byteOffset + outBytes.byteLength) as ArrayBuffer;
        await replaceDocumentBytes(docId, ab);
        onClose();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    // ⚠ Same again: a failed apply returns `{ok:false}` rather than throwing, so
    // closing on anything but an explicit success would dismiss the dialog as
    // though the pages had been changed.
    const r = await conductor.dispatch("page.setup", args);
    setBusy(false);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") void submit();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.pageSetup.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head">
          <strong>{tr("dlg.pageSetup.title")}</strong>
        </header>
        <div className="modal-body">
          <div className="pnl-sig-tabs" role="tablist" aria-label="Page Setup mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "crop"}
              className={`tool${mode === "crop" ? " sel" : ""}`}
              onClick={() => { setMode("crop"); setError(""); }}
            >
              Crop / Rotate
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "normalize"}
              className={`tool${mode === "normalize" ? " sel" : ""}`}
              data-testid="ps-normalize-mode"
              onClick={() => { setMode("normalize"); setError(""); }}
            >
              Normalize &amp; Scale (pdf-lib)
            </button>
          </div>
          <p className="hint">
            Set the size and rotation of pages. The document has <strong>{pageCount}</strong>{" "}
            {pageCount === 1 ? "page" : "pages"}.
          </p>

          <label className="frow">
            <span>Pages</span>
            <input
              type="text"
              autoFocus
              placeholder={`e.g. 1-3, 5 (default: page ${currentPage + 1})`}
              value={range}
              onChange={(e) => setRange(e.target.value)}
            />
          </label>

          <label className="frow">
            <span>Page size</span>
            <Select<string>
              value={sizeId}
              ariaLabel="Page size"
              onChange={setSizeId}
              options={[
                { value: KEEP, label: "Leave unchanged" },
                ...SHEET_SIZES.map((s) => ({ value: s.id, label: s.label })),
                { value: CUSTOM, label: "Custom…" },
              ]}
            />
          </label>

          {sizeId === CUSTOM && (
            <label className="frow">
              <span>Width × height (pt)</span>
              <span className="act-reorder">
                <input type="number" min={8} aria-label="Custom width" value={customW}
                  onChange={(e) => setCustomW(e.target.value)} />
                <input type="number" min={8} aria-label="Custom height" value={customH}
                  onChange={(e) => setCustomH(e.target.value)} />
              </span>
            </label>
          )}

          {sizeId !== KEEP && (
            <label className="frow">
              <span>Orientation</span>
              <Select<"portrait" | "landscape">
                value={orientation}
                ariaLabel="Orientation"
                onChange={setOrientation}
                options={[
                  { value: "portrait", label: "Portrait" },
                  { value: "landscape", label: "Landscape" },
                ]}
              />
            </label>
          )}

          {mode === "normalize" ? (
            <>
              <label className="frow">
                <span>Scaling</span>
                <Select<"fit" | "pad">
                  value={normMode}
                  ariaLabel="Normalization scaling mode"
                  onChange={setNormMode}
                  options={[
                    { value: "fit", label: "Fit proportionally (enlarge or shrink)" },
                    { value: "pad", label: "Pad / center (shrink only if larger)" },
                  ]}
                />
              </label>
              <label className="pnl-check">
                <input
                  type="checkbox"
                  checked={normForceLandscape}
                  onChange={(e) => setNormForceLandscape(e.target.checked)}
                />
                Force landscape sheet orientation
              </label>
              <p className="hint">
                Embeds selected sheets onto uniform {normSize ? `${Math.round(normSize.w)}×${Math.round(normSize.h)} pt` : "target"} pages via pdf-lib (supports both enlarging and shrinking).
              </p>
            </>
          ) : (
            <label className="frow">
              <span>Rotation</span>
              <Select<string>
                value={rotate === null ? KEEP : String(rotate)}
                ariaLabel="Rotation"
                onChange={(v) => setRotate(v === KEEP ? null : (Number(v) as Rotation))}
                options={[
                  { value: KEEP, label: "Leave unchanged" },
                  { value: "0", label: "0° (upright)" },
                  { value: "90", label: "90° clockwise" },
                  { value: "180", label: "180°" },
                  { value: "270", label: "270° clockwise" },
                ]}
              />
            </label>
          )}

          {/* ⚠⚠ The honest part. A size larger than the source cannot be applied,
              and this says so per page BEFORE Apply, naming what the sheet
              actually is — on a mixed set the answer differs sheet by sheet. */}
          {mode === "crop" && preview && (
            <p className="hint">
              {indices.length} {indices.length === 1 ? "page" : "pages"} selected — {preview.summary}.
            </p>
          )}
          {mode === "crop" && preview && preview.refused.length > 0 && (
            <div className="hint warn">
              <strong>
                {preview.refused.length} {preview.refused.length === 1 ? "page" : "pages"} cannot take that size.
              </strong>{" "}
              Pages are resized by cropping, so they can only be made smaller — this editor cannot
              enlarge a page or scale its content.
              <ul style={{ margin: "4px 0 0", paddingLeft: "1.2em" }}>
                {preview.refused.slice(0, 5).map((r) => (
                  <li key={r.page}>
                    Page {r.page + 1}: {r.reason}
                  </li>
                ))}
                {preview.refused.length > 5 && <li>…and {preview.refused.length - 5} more.</li>}
              </ul>
            </div>
          )}
          {!indices.length && <p className="hint">Enter a valid page range.</p>}
          {error && (
            <p className="hint warn">
              {error}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button
            className="btn"
            onClick={() => void submit()}
            disabled={!willChange || busy}
            title={willChange ? undefined : "Nothing would change — choose a size or rotation these pages can take"}
          >
            {busy ? tr("dlg.pageSetup.applying") : tr("dlg.hf.apply")}
          </button>
        </footer>
      </div>
    </div>
  );
}
