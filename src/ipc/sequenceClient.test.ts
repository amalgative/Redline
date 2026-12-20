import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import {
  appendSequenceTaskRow,
  attachSequenceMedia,
  importRedlineMarkupsToSequence,
  matchSpacesToSequenceSnapshot,
  normalizeSequenceSnapshot,
  readSequenceSheet,
  sequenceSnapshotToScheduleModel,
  SPACE_STATUS_COLORS,
  writeSequenceCells,
} from "./sequenceClient.ts";
import { renderSequenceToPdf } from "../engine/export/sequenceConvert.ts";

test("readSequenceSheet, writeSequenceCells, and appendSequenceTaskRow speak Sequence MCP JSON-RPC cleanly", async () => {
  const calls: Array<{ url: string; body: { method: string; params: { name: string; arguments: Record<string, unknown> } } }> = [];
  const fakeFetch: typeof fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as {
      method: string;
      params: { name: string; arguments: Record<string, unknown> };
    };
    calls.push({ url: String(url), body: parsed });
    if (parsed.params.name === "sheet.readSnapshot") {
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "1",
          result: {
            structuredContent: {
              title: "Tower Level 2 Build",
              columns: [
                { id: "c_name", name: "Task Name", system: "taskName" },
                { id: "c_pct", name: "% Complete", system: "percentCompleteDuration" },
                { id: "c_finish", name: "Finish", system: "finish" },
              ],
              rows: [
                { id: "r1", parentId: null, cells: { c_name: "Zone A Framing", c_pct: 100, c_finish: "2026-06-01" } },
                { id: "r2", parentId: null, cells: { c_name: "Zone B Drywall", c_pct: 40, c_finish: "2026-06-15" } },
              ],
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: "2", result: { structuredContent: { ok: true, rowId: "r-new" } } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const snap = await readSequenceSheet("wss://seq.example.com", "tok_123", { roomId: "rm1", sheetId: "sh1" }, fakeFetch);
  assert.equal(calls[0]?.url, "https://seq.example.com/mcp");
  assert.equal(snap.title, "Tower Level 2 Build");
  assert.equal(snap.rows.length, 2);

  const wRes = await writeSequenceCells(
    "https://seq.example.com",
    "tok_123",
    { roomId: "rm1", sheetId: "sh1", writes: [{ rowId: "r1", columnId: "c_pct", value: 100 }] },
    fakeFetch,
  );
  assert.equal(wRes.written, 1);

  const aRes = await appendSequenceTaskRow(
    "https://seq.example.com",
    "tok_123",
    { roomId: "rm1", sheetId: "sh1", cells: { c_name: "Punch Item #1" } },
    fakeFetch,
  );
  assert.equal(aRes.rowId, "r-new");
  assert.equal(calls[2]?.body.params.name, "sheet.addRow");
});

test("sequenceSnapshotToScheduleModel & matchSpacesToSequenceSnapshot power PDF export and 4D overlay", async () => {
  const snap = normalizeSequenceSnapshot(
    {
      title: "Hospital Wing",
      columns: [
        { id: "c1", name: "Task Name", system: "taskName" },
        { id: "c2", name: "Start", system: "start" },
        { id: "c3", name: "Finish", system: "finish" },
        { id: "c4", name: "Duration", system: "duration" },
        { id: "c5", name: "% Complete", system: "percentCompleteDuration" },
      ],
      rows: [
        { id: "r1", cells: { c1: "OR Suite 1", c2: "2026-01-01", c3: "2026-01-10", c4: "8d", c5: "100" } },
        { id: "r2", cells: { c1: "Corridor North", c2: "2026-01-05", c3: "2026-01-12", c4: "5d", c5: "20" } },
        { id: "r3", cells: { c1: "Lobby", c2: "2026-02-01", c3: "2026-02-15", c4: "10d", c5: "0" } },
      ],
    },
    "rm1",
    "sh1",
  );

  const model = sequenceSnapshotToScheduleModel(snap);
  const pdf = await renderSequenceToPdf(model);
  assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);

  const fixedNow = Date.parse("2026-01-20T00:00:00Z");
  const matches = matchSpacesToSequenceSnapshot(
    [
      { id: "sp-1", name: "OR Suite 1" },
      { id: "sp-2", name: "Corridor North" },
      { id: "sp-3", name: "Lobby" },
    ],
    snap,
    fixedNow,
  );
  assert.equal(matches.length, 3);
  assert.equal(matches[0]?.status, "complete");
  assert.equal(SPACE_STATUS_COLORS[matches[0]!.status], "#10b981");
  assert.equal(matches[1]?.status, "delayed");
  assert.equal(matches[2]?.status, "not-started");
});

test("attachSequenceMedia and importRedlineMarkupsToSequence invoke 0.9.25 MCP tools and explain -32601", async () => {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const okFetch: typeof fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as { params: { name: string; arguments: Record<string, unknown> } };
    calls.push({ name: parsed.params.name, args: parsed.params.arguments });
    return new Response(
      JSON.stringify({ jsonrpc: "2.0", id: "1", result: { structuredContent: { ok: true, imported: 3, id: "med-1" } } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const mediaRes = await attachSequenceMedia(
    "https://seq.example.com",
    "tok",
    { rowId: "r1", src: "data:image/png;base64,AAA", page: 2, name: "A-101 p.2.png" },
    okFetch,
  );
  assert.equal(mediaRes.id, "med-1");
  assert.equal(calls[0]?.name, "media.attach");

  const impRes = await importRedlineMarkupsToSequence(
    "https://seq.example.com",
    "tok",
    { payload: "{\"schema\":\"amalgative.redline.pickups.v1\"}", target: "moodboard", sheetName: "Punch Board" },
    okFetch,
  );
  assert.equal(impRes.imported, 3);
  assert.equal(calls[1]?.name, "interop.importRedlineMarkups");
  assert.equal(calls[1]?.args.target, "moodboard");

  const missingFetch: typeof fetch = (async () =>
    new Response(
      JSON.stringify({ jsonrpc: "2.0", id: "2", error: { code: -32601, message: "Method not found" } }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )) as typeof fetch;
  await assert.rejects(
    attachSequenceMedia("https://seq.example.com", "tok", { src: "data:image/png;base64,AA" }, missingFetch),
    /Sequence desktop MCP session/,
  );
});
