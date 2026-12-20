import test from "node:test";
import assert from "node:assert/strict";
import { decodeTiffPagesToRgba, isTiffBytes } from "./tiffDecode.ts";

function buildTwoPageTiff(): Uint8Array {
  // Two 2x1 pages: page 1 uncompressed RGB (red, blue), page 2 PackBits grayscale (white, black, WhiteIsZero)
  const buf = new Uint8Array(512);
  const view = new DataView(buf.buffer);
  // Header: II*\0, first IFD at 8
  buf[0] = 0x49; buf[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);

  const writeIfd = (offset: number, entries: [number, number, number, number][], nextIfd: number) => {
    view.setUint16(offset, entries.length, true);
    let p = offset + 2;
    for (const [tag, type, count, val] of entries) {
      view.setUint16(p, tag, true);
      view.setUint16(p + 2, type, true);
      view.setUint32(p + 4, count, true);
      if (type === 3 && count === 1) view.setUint16(p + 8, val, true);
      else view.setUint32(p + 8, val, true);
      p += 12;
    }
    view.setUint32(p, nextIfd, true);
  };

  // Extra data areas
  const bpsOffset = 250; // 3 x uint16 = 8,8,8
  view.setUint16(bpsOffset, 8, true);
  view.setUint16(bpsOffset + 2, 8, true);
  view.setUint16(bpsOffset + 4, 8, true);

  const p1Data = 260; // 6 bytes RGB
  buf.set([255, 0, 0, 0, 0, 255], p1Data);

  const p2Data = 270; // PackBits: literal 2 bytes [0, 255] => [0x01, 0, 255]
  buf.set([0x01, 0x00, 0xff], p2Data);

  // Page 1 IFD at 8 (8 entries -> 2 + 96 + 4 = 102 bytes -> ends at 110)
  writeIfd(8, [
    [256, 4, 1, 2],       // width
    [257, 4, 1, 1],       // height
    [258, 3, 3, bpsOffset], // bitsPerSample
    [259, 3, 1, 1],       // compression = none
    [262, 3, 1, 2],       // photometric = RGB
    [273, 4, 1, p1Data],  // stripOffsets
    [277, 3, 1, 3],       // samplesPerPixel
    [279, 4, 1, 6],       // stripByteCounts
  ], 120);

  // Page 2 IFD at 120
  writeIfd(120, [
    [256, 4, 1, 2],
    [257, 4, 1, 1],
    [258, 3, 1, 8],
    [259, 3, 1, 32773],   // PackBits
    [262, 3, 1, 0],       // WhiteIsZero
    [273, 4, 1, p2Data],
    [277, 3, 1, 1],
    [279, 4, 1, 3],
  ], 0);

  return buf;
}

test("isTiffBytes and decodeTiffPagesToRgba decode multi-page uncompressed and PackBits TIFFs", () => {
  const tiff = buildTwoPageTiff();
  assert.equal(isTiffBytes(tiff), true);
  assert.equal(isTiffBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0])), false);

  const pages = decodeTiffPagesToRgba(tiff);
  assert.equal(pages.length, 2);
  assert.equal(pages[0]!.width, 2);
  assert.equal(pages[0]!.height, 1);
  assert.deepEqual(Array.from(pages[0]!.data), [255, 0, 0, 255, 0, 0, 255, 255]);

  // WhiteIsZero: raw 0 -> 255 (white), raw 255 -> 0 (black)
  assert.deepEqual(Array.from(pages[1]!.data), [255, 255, 255, 255, 0, 0, 0, 255]);
});
