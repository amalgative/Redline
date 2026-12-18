import { extractIfcMeshes, type IfcGeometryResult } from "./ifcGeometry.ts";

export interface IfcGeometryRequest {
  id: number;
  bytes: Uint8Array;
}

export type IfcGeometryResponse =
  | { id: number; result: IfcGeometryResult }
  | { id: number; error: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<IfcGeometryRequest>) => void) | null;
  postMessage: (m: IfcGeometryResponse) => void;
};

ctx.onmessage = (e) => {
  const { id, bytes } = e.data;
  try {
    const result = extractIfcMeshes(bytes);
    ctx.postMessage({ id, result });
  } catch (err) {
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
