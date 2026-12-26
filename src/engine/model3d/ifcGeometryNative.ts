/**
 * Desktop-only native Rust IFC STEP 3D geometry bridge (`src-tauri/src/ifc_geometry.rs`).
 *
 * Zero-base64 raw binary IPC: sends raw IFC STEP bytes and unpacks a single
 * contiguous `ArrayBuffer` into `Float32Array` / `Uint32Array` mesh parts:
 *   `[hdr_len u32 LE][hdr_json UTF-8][positions f32 LE][normals f32 LE][indices u32 LE]`
 *
 * Web builds (`redline.amalgative.com`) and IPC errors fall back seamlessly to
 * `ifcGeometry.worker.ts` / `extractIfcMeshes`.
 */
import { invoke } from "@tauri-apps/api/core";
import { hasTauri } from "../../ipc/commands";
import type { IfcGeometryResult, IfcMeshPart, IfcStoreyInfo } from "./ifcGeometry";

interface PackedPartHeader {
  nodeId: string;
  ifcType: string;
  name: string;
  color: [number, number, number];
  opacity: number;
  posOffset: number;
  posLen: number;
  normOffset: number;
  normLen: number;
  idxOffset: number;
  idxLen: number;
}

interface PackedIfcHeader {
  parts: PackedPartHeader[];
  storeys: IfcStoreyInfo[];
  lengthUnitScale: number;
  lengthUnitLabel: string;
  bbox: { min: [number, number, number]; max: [number, number, number] } | null;
  totalPosFloats: number;
  totalNormFloats: number;
  totalIdxU32s: number;
}

/** Decode the binary frame emitted by `pack_ifc_geo_binary` in `src-tauri/src/ifc_geometry.rs`. */
export function unpackIfcGeoBinary(buf: ArrayBuffer): IfcGeometryResult | null {
  if (buf.byteLength < 4) return null;
  const view = new DataView(buf);
  const hdrLen = view.getUint32(0, true);
  if (4 + hdrLen > buf.byteLength) return null;
  const hdrBytes = new Uint8Array(buf, 4, hdrLen);
  const header = JSON.parse(new TextDecoder().decode(hdrBytes)) as PackedIfcHeader;

  const posStart = 4 + hdrLen;
  const normStart = posStart + header.totalPosFloats * 4;
  const idxStart = normStart + header.totalNormFloats * 4;
  const expectedEnd = idxStart + header.totalIdxU32s * 4;
  if (buf.byteLength < expectedEnd) return null;

  // Slice to 4-byte-aligned buffers so TypedArray views work regardless of header length mod 4.
  const posAll = new Float32Array(buf.slice(posStart, normStart));
  const normAll = new Float32Array(buf.slice(normStart, idxStart));
  const idxAll = new Uint32Array(buf.slice(idxStart, expectedEnd));

  const parts: IfcMeshPart[] = header.parts.map((p) => ({
    nodeId: p.nodeId,
    ifcType: p.ifcType,
    name: p.name,
    color: p.color,
    opacity: p.opacity,
    positions: posAll.subarray(p.posOffset, p.posOffset + p.posLen),
    normals: normAll.subarray(p.normOffset, p.normOffset + p.normLen),
    indices: idxAll.subarray(p.idxOffset, p.idxOffset + p.idxLen),
  }));

  return {
    parts,
    storeys: header.storeys,
    lengthUnitScale: header.lengthUnitScale,
    lengthUnitLabel: header.lengthUnitLabel,
    bbox: header.bbox,
  };
}

/** Attempt native Rust IFC tessellation; returns `null` when unavailable or errored. */
export async function tryNativeExtractIfcMeshes(bytes: Uint8Array): Promise<IfcGeometryResult | null> {
  if (!hasTauri()) return null;
  try {
    const raw = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    const buf = await invoke<ArrayBuffer>("model3d_extract_ifc_meshes", raw, { headers: {} });
    return unpackIfcGeoBinary(buf);
  } catch {
    return null;
  }
}
