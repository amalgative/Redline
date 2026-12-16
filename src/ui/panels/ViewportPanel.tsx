import type { IDockviewPanelProps } from "dockview-react";
import { Viewport } from "../Viewport";

/**
 * dockview panel hosting one document's canvas. Each open document (or split view
 * of one document) keeps its own viewport panel, zoom/pan, and active sheet.
 */
export function ViewportPanel({
  docId,
  panelApi,
}: {
  docId: string;
  panelApi?: IDockviewPanelProps["api"];
}) {
  return <Viewport docId={docId} panelApi={panelApi} />;
}
