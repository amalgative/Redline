import assert from "node:assert/strict";
import { test } from "node:test";
import type { MarkupOp } from "./collabProtocol";
import { createCollabSync, type FrameScheduler, type SceneBridge } from "./collabSync";

test("applyOps records winning remote op in LostEdit.theirs when local queued op loses LWW", () => {
  let markups: { id: string; type: string; page: number; comments?: string }[] = [];
  let layers: { id: string; name: string; visible: boolean }[] = [];
  const bridge: SceneBridge = {
    read: () => ({ markups: markups as never, layers: layers as never }),
    setMarkups: (_d, m) => { markups = m as never; },
    setLayers: (_d, l) => { layers = l as never; },
    subscribe: () => () => {},
  };
  const frames: FrameScheduler = {
    schedule: () => {},
  };

  const sync = createCollabSync(
    { docId: "doc-1", clientId: "me", author: "Alice" },
    bridge,
    frames,
    () => false,
  );

  const localOp: MarkupOp = {
    kind: "put",
    docId: "doc-1",
    ts: 2,
    author: "Alice",
    markup: { id: "m1", type: "note", page: 0, comments: "Local note" } as never,
  };
  sync.hydrateQueue([localOp], 2);

  const remoteOp: MarkupOp = {
    kind: "put",
    docId: "doc-1",
    ts: 5,
    author: "Bob",
    markup: { id: "m1", type: "note", page: 0, comments: "Remote note" } as never,
  };
  const report = sync.applyOps({ t: "op", seq: 10, ops: [remoteOp] } as never);
  assert.equal(report.lost.length, 1);
  assert.equal(report.lost[0]!.key, "m1");
  assert.equal(report.lost[0]!.by, "Bob");
  assert.deepEqual(report.lost[0]!.theirs, remoteOp);
  assert.equal(report.lost[0]!.mine.kind, "put");
});
