import { test } from "node:test";
import assert from "node:assert/strict";
import { bus } from "../../ipc/bus.ts";
import { armFieldPlacement, armedFieldType, disarmFieldPlacement } from "./fieldPlacement.ts";

/**
 * Arming the sheet to place a form field.
 *
 * ⚠⚠ **The test that matters is the DOUBLE-WRITE one.** Two panels now offer
 * placement — the Forms panel (seven types) and the Signatures panel (§732) —
 * and while each subscribed to `forms:fieldPicked` itself, one drag with both
 * open wrote TWO fields, the second of them invisibly. Everything else here is
 * ordinary; that one is the reason this module exists.
 *
 * ⚠ No document is registered in these tests, so every placement ends in "that
 * document is no longer open". That is deliberate: it makes the OUTCOME event
 * observable without a renderer, and what is under test is which drags reach
 * the writer and how many times — not what the writer then does with the bytes.
 */

const RECT = { minX: 10, minY: 10, maxX: 110, maxY: 60 };

/** Collect every placement outcome emitted while `body` runs. */
async function outcomes(body: () => void): Promise<{ name?: string; error?: string; type: string }[]> {
  const seen: { name?: string; error?: string; type: string }[] = [];
  const off = bus.on("forms:fieldPlaced", (e) => seen.push(e));
  body();
  // The write is async; two macrotask turns is ample for a path that never
  // touches the disk.
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  off();
  return seen;
}

test("arming reports what a drag would place, and disarming clears it", () => {
  disarmFieldPlacement();
  assert.equal(armedFieldType(), null);
  armFieldPlacement("doc-a", "signature");
  assert.equal(armedFieldType(), "signature");
  disarmFieldPlacement();
  assert.equal(armedFieldType(), null);
});

test("a drag on the armed document places the armed type", async () => {
  const got = await outcomes(() => {
    armFieldPlacement("doc-a", "signature");
    bus.emit("forms:fieldPicked", { docId: "doc-a", page: 2, rect: RECT });
  });
  assert.equal(got.length, 1);
  assert.equal(got[0].type, "signature");
});

test("⚠⚠ arming TWICE places ONE field — two panels, one drag", async () => {
  // The regression this module exists for. With a subscription per panel, the
  // Forms panel and the Signatures panel both heard the same drag.
  //
  // ⚠ What this actually pins is the single `armed` slot and its clear-before-
  // write, NOT the teardown in `armFieldPlacement` — measured: a mutant that
  // deletes the teardown still passes here, because the surviving handler finds
  // the slot already empty. The teardown is labelled in the source as the leak
  // fix it is.
  const got = await outcomes(() => {
    armFieldPlacement("doc-a", "text");
    armFieldPlacement("doc-a", "signature");
    bus.emit("forms:fieldPicked", { docId: "doc-a", page: 0, rect: RECT });
  });
  assert.equal(got.length, 1, "one drag, one field");
  assert.equal(got[0].type, "signature", "the type armed LAST is the one placed");
});

test("⚠ the arm is CONSUMED — a second drag places nothing", async () => {
  const got = await outcomes(() => {
    armFieldPlacement("doc-a", "signature");
    bus.emit("forms:fieldPicked", { docId: "doc-a", page: 0, rect: RECT });
    bus.emit("forms:fieldPicked", { docId: "doc-a", page: 0, rect: RECT });
  });
  assert.equal(got.length, 1);
  assert.equal(armedFieldType(), null);
});

test("an unarmed drag places nothing — a stray formfield drag must not invent a field", async () => {
  disarmFieldPlacement();
  const got = await outcomes(() => {
    bus.emit("forms:fieldPicked", { docId: "doc-a", page: 0, rect: RECT });
  });
  assert.deepEqual(got, []);
});

test("⚠ a drag on ANOTHER document is ignored, and the arm SURVIVES it", async () => {
  // Switching tabs and dragging must still do what was asked, so this is not a
  // disarm — it is a miss.
  const got = await outcomes(() => {
    armFieldPlacement("doc-a", "signature");
    bus.emit("forms:fieldPicked", { docId: "doc-b", page: 0, rect: RECT });
  });
  assert.deepEqual(got, []);
  assert.equal(armedFieldType(), "signature", "still armed for doc-a");
  disarmFieldPlacement();
});

test("a zero-area drag is refused with a sentence, not written as an invisible field", async () => {
  const got = await outcomes(() => {
    armFieldPlacement("doc-a", "signature");
    bus.emit("forms:fieldPicked", { docId: "doc-a", page: 0, rect: { minX: 5, minY: 5, maxX: 5, maxY: 5 } });
  });
  assert.equal(got.length, 1);
  assert.match(String(got[0].error), /no area/);
});

test("⚠ a closed document reports it rather than failing silently", async () => {
  const got = await outcomes(() => {
    armFieldPlacement("not-open", "signature");
    bus.emit("forms:fieldPicked", { docId: "not-open", page: 0, rect: RECT });
  });
  assert.equal(got.length, 1);
  assert.match(String(got[0].error), /no longer open/);
});
