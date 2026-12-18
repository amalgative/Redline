import { lazy, Suspense, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useLayoutStore } from "../../state/layoutStore";

const MarkupsListPanel = lazy(() => import("./MarkupsListPanel").then((m) => ({ default: m.MarkupsListPanel })));

/**
 * The Markups List bottom sheet (spec §2.0) — resizable via a top drag handle,
 * double-click the handle to minimize into the footer status bar. Not a dockview
 * panel: it's the app's dedicated "object database" region, always available
 * from the status bar (never closeable). Renders nothing when collapsed.
 */
export function BottomSheet() {
  const collapsed = useLayoutStore((s) => s.markupsCollapsed);
  const height = useLayoutStore((s) => s.markupsHeight);
  const setHeight = useLayoutStore((s) => s.setMarkupsHeight);
  const setCollapsed = useLayoutStore((s) => s.setMarkupsCollapsed);

  const drag = useRef<{ startY: number; startH: number } | null>(null);

  const onHandleDown = (e: ReactPointerEvent) => {
    drag.current = { startY: e.clientY, startH: height };
    // Capture keeps pointer events flowing during the drag; never let a capture
    // failure abort the resize.
    try {
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    } catch {
      /* ignore */
    }
  };
  const onHandleMove = (e: ReactPointerEvent) => {
    if (!drag.current) return;
    const rawH = drag.current.startH + (drag.current.startY - e.clientY);
    const maxCap =
      typeof window !== "undefined" && window.innerWidth <= 900
        ? Math.max(140, Math.round(window.innerHeight * 0.48))
        : Math.max(240, Math.round((typeof window !== "undefined" ? window.innerHeight : 900) * 0.78));
    // Dragging the handle upward grows the sheet, clamped so portrait/tablet viewports stay usable.
    setHeight(Math.min(maxCap, rawH));
  };
  const onHandleUp = (e: ReactPointerEvent) => {
    drag.current = null;
    try {
      (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
    } catch {
      /* ignore */
    }
  };

  if (collapsed) return null;

  return (
    <section className="bottomsheet" style={{ height }}>
      <div
        className="sheet-handle"
        title="Drag to resize · double-click to collapse"
        onPointerDown={onHandleDown}
        onPointerMove={onHandleMove}
        onPointerUp={onHandleUp}
        onDoubleClick={() => setCollapsed(true)}
      >
        <span className="sheet-grip" />
      </div>
      <Suspense fallback={null}>
        <MarkupsListPanel />
      </Suspense>
    </section>
  );
}
