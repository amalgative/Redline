import { useEffect, useState } from "react";
import { detectSheetScaleAndLabel, type SheetAutoDetectResult } from "../../engine/measure/autoDetectSheet";
import { conductor } from "../../engine/conductor/conductor";
import { docRegistry } from "../../engine/documents/registry";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useFormsUiStore } from "../../state/formsUiStore";
import { usePageModelStore } from "../../state/pageModelStore";

const dismissedKeys = new Set<string>();

/**
 * Compact dismissible banner inside the viewport offering one-click application
 * of a heuristically detected drawing scale and/or bottom-right sheet label.
 */
export function SheetAutoDetectBanner({ docId, page }: { docId: string | null; page: number }) {
  const [detected, setDetected] = useState<SheetAutoDetectResult | null>(null);
  const [dismissTick, setDismissTick] = useState(0);
  const pageCal = useCalibrationStore((s) => (docId ? s.byDoc[docId]?.pages?.[page] ?? s.byDoc[docId]?.default : null));
  const labelOverride = usePageModelStore((s) => (docId ? s.byDoc[docId]?.[page]?.label ?? null : null));
  const editFieldsMode = useFormsUiStore((s) => s.editFieldsMode);

  const key = `${docId ?? ""}:${page}`;
  const dismissed = dismissedKeys.has(key);

  useEffect(() => {
    void dismissTick;
    if (!docId || dismissed) {
      setDetected(null);
      return;
    }
    const rt = docRegistry.get(docId);
    if (!rt) {
      setDetected(null);
      return;
    }
    const sz = rt.pageSizes.get(page);
    if (!sz) {
      setDetected(null);
      return;
    }
    let cancelled = false;
    const renderer = rt.renderer;
    if (typeof renderer?.getPageTextRuns !== "function") {
      setDetected(null);
      return;
    }
    void renderer
      .getPageTextRuns(page)
      .then((runs) => {
        if (cancelled) return;
        const mapped = runs.map((r) => ({
          text: r.str,
          bounds: { minX: r.x, minY: r.y, maxX: r.x + r.width, maxY: r.y + r.height },
        }));
        const res = detectSheetScaleAndLabel(mapped, sz.width, sz.height);
        const showScale = !!res.scale && !pageCal;
        const showSheet = !!res.sheet && !labelOverride;
        if (!showScale && !showSheet) setDetected(null);
        else setDetected({ scale: showScale ? res.scale : null, sheet: showSheet ? res.sheet : null });
      })
      .catch(() => {
        if (!cancelled) setDetected(null);
      });
    return () => {
      cancelled = true;
    };
  }, [docId, page, pageCal, labelOverride, dismissed, dismissTick]);

  if (!docId || editFieldsMode || !detected || (!detected.scale && !detected.sheet)) return null;

  const applyScale = () => {
    if (!detected.scale) return;
    useCalibrationStore.getState().setPage(docId, page, detected.scale.cal);
    setDetected((cur) => (cur ? { ...cur, scale: null } : null));
  };

  const applyLabel = () => {
    if (!detected.sheet) return;
    void conductor.dispatch("page.setLabels", { docId, labels: { [page]: detected.sheet.label } });
    setDetected((cur) => (cur ? { ...cur, sheet: null } : null));
  };

  const applyBoth = () => {
    if (detected.scale) useCalibrationStore.getState().setPage(docId, page, detected.scale.cal);
    if (detected.sheet) {
      void conductor.dispatch("page.setLabels", { docId, labels: { [page]: detected.sheet.label } });
    }
    dismissedKeys.add(key);
    setDetected(null);
    setDismissTick((n) => n + 1);
  };

  const dismiss = () => {
    dismissedKeys.add(key);
    setDetected(null);
    setDismissTick((n) => n + 1);
  };

  return (
    <div className="vp-autodetect-banner" role="status" data-testid="sheet-autodetect-banner">
      <span>
        Detected{" "}
        {detected.scale && <strong>{detected.scale.label}</strong>}
        {detected.scale && detected.sheet && " · "}
        {detected.sheet && <strong>{detected.sheet.label}</strong>}
      </span>
      <div className="pnl-btnrow">
        {detected.scale && detected.sheet && (
          <button type="button" className="pnl-btn pnl-btn--sm" data-testid="autodetect-apply-both" onClick={applyBoth}>
            Apply Both
          </button>
        )}
        {detected.scale && (
          <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="autodetect-apply-scale" onClick={applyScale}>
            Apply Scale
          </button>
        )}
        {detected.sheet && (
          <button type="button" className="pnl-btn2 pnl-btn2--sm" data-testid="autodetect-apply-label" onClick={applyLabel}>
            Apply Label
          </button>
        )}
        <button type="button" className="pnl-btn2 pnl-btn2--sm pnl-icon-x" aria-label="Dismiss detected sheet info" onClick={dismiss}>
          ×
        </button>
      </div>
    </div>
  );
}
