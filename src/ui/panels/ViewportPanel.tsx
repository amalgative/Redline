import { Viewport } from "../Viewport";

/**
 * dockview panel hosting one document's canvas. Each open document has its own
 * viewport panel (tab), bound to its document id via the panel params, so every
 * document keeps its own transform state and renders its own scene.
 */
export function ViewportPanel({ docId }: { docId: string }) {
  return <Viewport docId={docId} />;
}
