import test from "node:test";
import assert from "node:assert/strict";
import { tryNativeExtractIfcMeshes, unpackIfcGeoBinary } from "./ifcGeometryNative.ts";

test("tryNativeExtractIfcMeshes returns null outside Tauri", async () => {
  assert.equal(await tryNativeExtractIfcMeshes(new Uint8Array([1, 2, 3])), null);
});

test("unpackIfcGeoBinary decodes header + unaligned binary typed arrays cleanly", () => {
  const hdr = JSON.stringify({
    parts: [
      {
        nodeId: "ifc:1",
        ifcType: "IFCWALL",
        name: "Wall 1",
        color: [0.8, 0.8, 0.8],
        opacity: 1,
        posOffset: 0,
        posLen: 9,
        normOffset: 0,
        normLen: 9,
        idxOffset: 0,
        idxLen: 3,
      },
    ],
    storeys: [{ nodeId: "ifc:2", label: "L1", elevation: 0 }],
    lengthUnitScale: 0.001,
    lengthUnitLabel: "mm",
    bbox: { min: [0, 0, 0], max: [1, 1, 0] },
    totalPosFloats: 9,
    totalNormFloats: 9,
    totalIdxU32s: 3,
  });
  const hdrBytes = new TextEncoder().encode(hdr);
  const pos = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const idx = new Uint32Array([0, 1, 2]);
  const out = new Uint8Array(4 + hdrBytes.byteLength + pos.byteLength + nrm.byteLength + idx.byteLength);
  new DataView(out.buffer).setUint32(0, hdrBytes.byteLength, true);
  out.set(hdrBytes, 4);
  let off = 4 + hdrBytes.byteLength;
  out.set(new Uint8Array(pos.buffer), off); off += pos.byteLength;
  out.set(new Uint8Array(nrm.buffer), off); off += nrm.byteLength;
  out.set(new Uint8Array(idx.buffer), off);

  const decoded = unpackIfcGeoBinary(out.buffer);
  assert.ok(decoded);
  assert.equal(decoded.parts.length, 1);
  assert.equal(decoded.parts[0]!.nodeId, "ifc:1");
  assert.deepEqual([...decoded.parts[0]!.positions], [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual([...decoded.parts[0]!.indices], [0, 1, 2]);
  assert.equal(decoded.storeys[0]!.label, "L1");
});
