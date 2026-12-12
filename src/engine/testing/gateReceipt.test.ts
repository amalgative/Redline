import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readReceiptFor, receiptPaths } from "../../../tools/gateReceipt.mjs";
import { stripComments } from "./stripComments.ts";

/** One receipt per commit, and the cut reads its own — `tools/gateReceipt.mjs` has why. */

const root = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const A = "a".repeat(40);
const B = "b".repeat(40);
const files = (m: Record<string, unknown>) => ({
  readFile: (p: string) => {
    if (!(p in m)) throw new Error("ENOENT");
    const v = m[p];
    return typeof v === "string" ? v : JSON.stringify(v);
  },
});

test("a receipt is kept PER COMMIT, beside the latest-run file", () => {
  assert.deepEqual(receiptPaths("/r", A), { byCommit: `/r/.gate/receipts/${A}.json`, latest: "/r/.gate/receipt.json" });
  assert.throws(() => receiptPaths("/r", "a457aac8"), /not a full commit id/, "an abbreviated id would let two commits share a file");
});

test("⛔⛔ the cut reads the receipt FOR ITS OWN COMMIT — gating another commit does not take it away", () => {
  const byA = `/r/.gate/receipts/${A}.json`;
  // The latest run was on B; A's own receipt is still there and is the one read.
  const r = readReceiptFor("/r", A, files({ [byA]: { commit: A, passed: true }, "/r/.gate/receipt.json": { commit: B } }));
  assert.deepEqual([r.receipt?.commit, r.path, r.other], [A, byA, null]);
});

test("the latest-run file still answers for its own commit (a receipt from before this change)", () => {
  const r = readReceiptFor("/r", A, files({ "/r/.gate/receipt.json": { commit: A } }));
  assert.deepEqual([r.receipt?.commit, r.path], [A, "/r/.gate/receipt.json"]);
});

test("⛔ a receipt about ANOTHER commit is not this one's — and says which commit it was about", () => {
  const r = readReceiptFor("/r", A, files({ "/r/.gate/receipt.json": { commit: B } }));
  assert.deepEqual(r, { receipt: null, path: null, other: { commit: B, path: "/r/.gate/receipt.json" } });
  // A per-commit file whose contents name another commit is not trusted either.
  const misfiled = readReceiptFor("/r", A, files({ [`/r/.gate/receipts/${A}.json`]: { commit: B } }));
  assert.equal(misfiled.receipt, null);
  // Absent and unreadable are both "no receipt".
  assert.deepEqual(readReceiptFor("/r", A, files({})), { receipt: null, path: null, other: null });
  assert.equal(readReceiptFor("/r", A, files({ [`/r/.gate/receipts/${A}.json`]: "{not json" })).receipt, null);
});

test("⛔⛔ the gate writes both and NAMES where; the cut reads only through the module", () => {
  const gate = stripComments(readFileSync(root("tools/gate.mjs"), "utf8"));
  assert.match(gate, /const paths = receiptPaths\(ROOT, commit\);/);
  assert.match(gate, /receipt\.writtenTo = \[paths\.byCommit, paths\.latest\];/, "the receipt no longer records where it was written");
  assert.match(gate, /writeFileSync\(paths\.byCommit, body\);\s*writeFileSync\(paths\.latest, body\);/);
  assert.match(gate, /gate: PASSED — every step, on \$\{commit\.slice\(0, 8\)\}\. Receipt: \$\{paths\.byCommit\}/, "the gate's last line no longer names the per-commit receipt");
  assert.match(gate, /if \(!verdict\.passed\) process\.stdout\.write\(`gate: receipt written to \$\{paths\.byCommit\}/);
  const release = stripComments(readFileSync(root("tools/release.mjs"), "utf8"));
  assert.match(release, /const found = readReceiptFor\(process\.cwd\(\), head\);/);
  assert.doesNotMatch(release, /readFileSync\("\.gate\/receipt\.json"/, "the cut reads the latest-run file directly again — it would take another commit's receipt for this one");
});
