/**
 * `downloadRun.ts` against a fake session and a fake renderer: a document's form gathers
 * ONLY that document; the report gathers them all; only a finished Huddle downloads; and a
 * failure is named, never an empty file.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { produceDownload } from "./downloadRun.ts";
import type { HuddleStateFrame } from "../../ipc/huddleProtocol.ts";
import type { ArchiveOptions, ArchiveDocument } from "../../engine/huddle/archive.ts";

const HID = "h-abcdefghijklmnop";
const frame = (state = "finished"): HuddleStateFrame => ({
  t: "huddleState", huddleId: HID, title: "L3", state, round: 2, role: "markup", mode: "invite",
  documents: [
    { docId: "A-101", name: "A-101.pdf", status: "open", position: 0 },
    { docId: "A-102", name: "A-102.pdf", status: "locked", position: 1 },
    { docId: "A-103", name: "A-103.pdf", status: "removed", position: 2 },
  ], attendees: [],
}) as HuddleStateFrame;

function world(failFetch?: string) {
  const fetched: string[] = [];
  const rounds: number[] = [];
  const session = {
    fetchDocument: async (docId: string) => { fetched.push(docId); return docId === failFetch ? { ok: false as const, status: 404, reason: "x", message: "gone" } : { ok: true as const, value: { status: "downloaded" as const, pdf: new Uint8Array([1]), sha256: "s" } }; },
    finalSnapshot: async (docId: string, round: number) => { rounds.push(round); return { ok: true as const, value: { room: `doc:${HID}/${docId}`, markups: { [docId]: [] }, layers: {}, clock: 1 } as unknown }; },
  } as never;
  const seen: { docs: string[]; opts: ArchiveOptions }[] = [];
  const produce = async (docs: readonly ArchiveDocument[], opts: ArchiveOptions) => {
    seen.push({ docs: docs.map((d) => d.docId), opts });
    const only = opts.only ? new Set(opts.only) : null;
    const artifacts = docs.filter((d) => !only || only.has(d.docId)).flatMap((d) => [
      { name: `${d.docId}.pdf`, kind: "annotated" as const, bytes: new Uint8Array([2]), docId: d.docId },
      ...(opts.flattened ? [{ name: `${d.docId} (flattened).pdf`, kind: "flattened" as const, bytes: new Uint8Array([3]), docId: d.docId }] : []),
    ]);
    if (opts.report !== false) artifacts.push({ name: "Markup report.csv", kind: "report" as never, bytes: new Uint8Array([4]), docId: null as never });
    return { artifacts, failures: [], degraded: [], documents: [], cancelled: false };
  };
  return { session, produce, fetched, rounds, seen };
}
const opts = { units: {} as never, generated: "23 September 2026" };

test("⚠ a document's FLATTENED form gathers only that document, from the round's frozen snapshot", async () => {
  const w = world();
  const out = await produceDownload(w.session, frame(), { kind: "document", docId: "A-102", form: "flattened" }, opts, w.produce);
  assert.deepEqual(out, { ok: true, name: "A-102 (flattened).pdf", bytes: new Uint8Array([3]), mime: "application/pdf" });
  assert.deepEqual(w.fetched, ["A-102"], "a single download fetched other documents");
  assert.deepEqual(w.rounds, [2], "not the CURRENT round's frozen snapshot");
  assert.equal(w.seen[0]!.opts.report, false, "a single document rendered the whole report too");
});

test("the annotated form is the annotated artifact, not the flattened one", async () => {
  const w = world();
  const out = await produceDownload(w.session, frame(), { kind: "document", docId: "A-101", form: "annotated" }, opts, w.produce);
  assert.ok(out.ok && out.name === "A-101.pdf");
  assert.equal(w.seen[0]!.opts.flattened, false);
});

test("⚠ the report spans every document still in the Huddle — and renders none of their PDFs", async () => {
  const w = world();
  const out = await produceDownload(w.session, frame(), { kind: "report", format: "csv" }, opts, w.produce);
  assert.ok(out.ok && out.name === "Markup report.csv" && out.mime === "text/csv");
  assert.deepEqual(w.seen[0]!.docs, ["A-101", "A-102"], "a REMOVED document is in the report");
  assert.deepEqual(w.seen[0]!.opts.only, [], "the report run also rendered every PDF");
});

test("only a FINISHED Huddle downloads; a fetch failure is named, never an empty file", async () => {
  const w = world();
  assert.equal((await produceDownload(w.session, frame("open"), { kind: "report", format: "pdf" }, opts, w.produce)).ok, false);
  assert.deepEqual(w.fetched, []);
  const bad = await produceDownload(world("A-101").session, frame(), { kind: "document", docId: "A-101", form: "annotated" }, opts, w.produce);
  assert.ok(!bad.ok && /A-101\.pdf/.test(bad.message));
});
