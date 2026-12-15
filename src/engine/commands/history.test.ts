import { test } from "node:test";
import assert from "node:assert/strict";
import { History, type Command } from "./history.ts";

function cmd(label: string, log: string[], detail?: string): Command {
  return {
    label,
    detail,
    do: () => log.push(`do:${label}`),
    undo: () => log.push(`undo:${label}`),
  };
}

test("History tracks redoEntries nearest-first and redoTo replays N steps", () => {
  const log: string[] = [];
  const h = new History();
  h.execute(cmd("A", log, "first"));
  h.execute(cmd("B", log));
  h.execute(cmd("C", log));
  assert.deepEqual(h.entries().map((e) => e.label), ["A", "B", "C"]);
  assert.deepEqual(h.redoEntries(), []);

  h.undoTo(1); // undoes C then B
  assert.deepEqual(h.entries().map((e) => e.label), ["A"]);
  assert.deepEqual(h.redoEntries().map((e) => e.label), ["B", "C"]);

  h.redoTo(2); // redoes B then C
  assert.deepEqual(h.entries().map((e) => e.label), ["A", "B", "C"]);
  assert.deepEqual(h.redoEntries(), []);
  assert.deepEqual(log, [
    "do:A", "do:B", "do:C",
    "undo:C", "undo:B",
    "do:B", "do:C",
  ]);
});

test("executing a new command clears redoEntries", () => {
  const log: string[] = [];
  const h = new History();
  h.execute(cmd("A", log));
  h.execute(cmd("B", log));
  h.undo();
  assert.deepEqual(h.redoEntries().map((e) => e.label), ["B"]);

  h.execute(cmd("D", log));
  assert.deepEqual(h.redoEntries(), []);
  assert.deepEqual(h.entries().map((e) => e.label), ["A", "D"]);
});
