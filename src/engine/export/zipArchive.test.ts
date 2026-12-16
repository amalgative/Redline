import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync, crc32 as nodeCrc32 } from "node:zlib";
import { buildZip, readZip } from "./zipArchive.ts";

test("buildZip and readZip round-trip STORE entries including UTF-8 filenames", async () => {
  const enc = new TextEncoder();
  const payloadA = enc.encode("Hello OOXML Sheet 1\nRow 2");
  const payloadB = new Uint8Array([0, 1, 2, 254, 255]);
  const zip = buildZip([
    { name: "xl/workbook.xml", data: payloadA },
    { name: "notes/résumé—sheet.bin", data: payloadB },
  ]);

  const map = await readZip(zip);
  assert.equal(map.size, 2);
  assert.deepEqual(map.get("xl/workbook.xml"), payloadA);
  assert.deepEqual(map.get("notes/résumé—sheet.bin"), payloadB);
});

test("readZip decompresses method 8 (DEFLATE) archives such as Excel-saved .xlsx", async () => {
  const raw = new TextEncoder().encode("<worksheet><sheetData><row r=\"1\"/></sheetData></worksheet>");
  const comp = new Uint8Array(deflateRawSync(raw));
  const name = new TextEncoder().encode("xl/worksheets/sheet1.xml");
  const crc = nodeCrc32(raw) >>> 0;

  const local = new Uint8Array(30 + name.length + comp.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);
  lv.setUint16(6, 0x0800, true);
  lv.setUint16(8, 8, true); // DEFLATE
  lv.setUint32(14, crc, true);
  lv.setUint32(18, comp.length, true);
  lv.setUint32(22, raw.length, true);
  lv.setUint16(26, name.length, true);
  local.set(name, 30);
  local.set(comp, 30 + name.length);

  const central = new Uint8Array(46 + name.length);
  const cv = new DataView(central.buffer);
  cv.setUint32(0, 0x02014b50, true);
  cv.setUint16(4, 20, true);
  cv.setUint16(6, 20, true);
  cv.setUint16(8, 0x0800, true);
  cv.setUint16(10, 8, true);
  cv.setUint32(16, crc, true);
  cv.setUint32(20, comp.length, true);
  cv.setUint32(24, raw.length, true);
  cv.setUint16(28, name.length, true);
  central.set(name, 46);

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, 1, true);
  ev.setUint16(10, 1, true);
  ev.setUint32(12, central.length, true);
  ev.setUint32(16, local.length, true);

  const out = new Uint8Array(local.length + central.length + eocd.length);
  out.set(local, 0);
  out.set(central, local.length);
  out.set(eocd, local.length + central.length);

  const map = await readZip(out);
  assert.deepEqual(map.get("xl/worksheets/sheet1.xml"), raw);
});
