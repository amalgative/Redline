/**
 * `finishRun.ts` against a fake session and a fake renderer — the ORDER of §63.7's steps,
 * and the one rule that matters most: a run that cannot archive every document STOPS with
 * the Huddle frozen, and never completes a manifest with a hole in it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runFinish, type FinishDeps, type FinishEvent } from "./finishRun.ts";
import type { HuddleStateFrame } from "../../ipc/huddleProtocol.ts";

const HID = "h-abcdefghijklmnop";
const frame = (state: "open" | "finishing", docs = [
  { docId: "A-101", name: "A-101.pdf", status: "open" as const, position: 0 },
  { docId: "A-102", name: "A-102.pdf", status: "removed" as const, position: 1 },
  { docId: "A-103", name: "A-103.pdf", status: "locked" as const, position: 2 },
]): HuddleStateFrame => ({ t: "huddleState", huddleId: HID, title: "L3", state, round: 1, role: "host", mode: "invite", documents: docs, attendees: [] }) as HuddleStateFrame;

const snap = (docId: string) => ({ room: `doc:${HID}/${docId}`, markups: { [docId]: [{ id: `m-${docId}` }] }, layers: {}, clock: 3 });

function fakeSession(opts: { failUpload?: string; failFetch?: string } = {}) {
  const calls: string[] = [];
  const ok = <T>(value: T) => ({ ok: true as const, value });
  const no = (message: string) => ({ ok: false as const, status: 500, reason: "x", message });
  return {
    calls,
    session: {
      setRetention: async (d: number | null) => { calls.push(`retention:${d}`); return ok({ retentionDays: d }); },
      finish: async () => { calls.push("finish"); return ok({ state: "finishing", round: 1 }); },
      fetchDocument: async (docId: string) => { calls.push(`fetch:${docId}`); return docId === opts.failFetch ? no("gone") : ok({ status: "downloaded" as const, pdf: new Uint8Array([1]), sha256: "x" }); },
      finalSnapshot: async (docId: string) => { calls.push(`final:${docId}`); return ok(snap(docId) as unknown); },
      putArtifact: async (_r: number, name: string) => { calls.push(`put:${name}`); return name === opts.failUpload ? no("refused") : ok({ name, sha256: "s", bytes: 1 }); },
      complete: async () => { calls.push("complete"); return ok({ state: "finished", round: 1, purgeAt: 1_900_000_000_000 }); },
      listInvites: async () => { calls.push("invites"); return ok({ mode: "invite", openRole: "markup", invites: [{ email: "bo@x.example", role: "markup", invitedAt: 1, verified: false }] }); },
      mintLinks: async (req: { recipients: string[]; send?: boolean }) => { calls.push(`links:${req.recipients.join(",")}:${req.send}`); return ok({ round: 1, links: [], mail: [{ to: "bo@x.example", sent: true }] }); },
    } as never,
  };
}

function fakeDeps(failDoc?: string): FinishDeps & { rendered: string[][] } {
  const rendered: string[][] = [];
  return {
    rendered,
    produce: async (docs) => {
      rendered.push(docs.map((d) => `${d.docId}:${d.markups.map((m) => m.id).join("+")}`));
      const failures = failDoc ? [{ docId: failDoc, name: `${failDoc}.pdf`, artifactName: `${failDoc}.pdf`, step: "annotated" as const, error: "boom" }] : [];
      return { artifacts: docs.filter((d) => d.docId !== failDoc).map((d) => ({ name: `${d.docId}.pdf`, kind: "annotated" as const, bytes: new Uint8Array([2]), docId: d.docId })), failures, degraded: [], documents: [], cancelled: false };
    },
    manifestOf: async (a) => ({ artifacts: a.map((x) => ({ name: x.name, kind: x.kind, sha256: "0".repeat(64), bytes: x.bytes.length })) }),
  };
}

const choices = { flattened: false, retentionDays: 14, email: false, units: {} as never, generated: "23 September 2026" };

test("⚠⚠ a whole finish, in §63.7's order: retention, freeze, gather, render, upload, complete", async () => {
  const s = fakeSession();
  const deps = fakeDeps();
  const events: FinishEvent[] = [];
  const out = await runFinish(s.session, frame("open"), choices, deps, (e) => events.push(e));
  assert.equal(out.kind, "finished");
  assert.deepEqual(s.calls, ["retention:14", "finish", "fetch:A-101", "final:A-101", "fetch:A-103", "final:A-103", "put:A-101.pdf", "put:A-103.pdf", "complete"]);
  assert.deepEqual(deps.rendered, [["A-101:m-A-101", "A-103:m-A-103"]], "the archive is built from each document's FROZEN snapshot");
  assert.ok(!s.calls.some((c) => c.includes("A-102")), "⚠ a REMOVED document was archived");
  assert.equal(out.kind === "finished" ? out.purgeAt : 0, 1_900_000_000_000);
});

test("⚠⚠ resuming a FINISHING Huddle does not freeze it again", async () => {
  const s = fakeSession();
  await runFinish(s.session, frame("finishing"), choices, fakeDeps());
  assert.ok(!s.calls.includes("finish"), "⚠ a resumed finish called finish() again — the server refuses a finishing Huddle");
  assert.ok(s.calls.includes("complete"));
});

test("⚠⚠⚠ a document that will not RENDER stops the run — frozen, and NOTHING completed", async () => {
  const s = fakeSession();
  const out = await runFinish(s.session, frame("open"), choices, fakeDeps("A-103"));
  assert.equal(out.kind, "stopped");
  assert.ok(out.kind === "stopped" && out.step === "render" && out.failed.includes("A-103.pdf"));
  assert.ok(!s.calls.includes("complete"), "⚠⚠⚠ a manifest with a hole in it completed the Huddle");
  assert.ok(!s.calls.some((c) => c.startsWith("put:")), "artifacts were uploaded for a run that cannot complete");
});

test("⚠⚠ an artifact that will not UPLOAD stops the run — and names it", async () => {
  const s = fakeSession({ failUpload: "A-103.pdf" });
  const out = await runFinish(s.session, frame("open"), choices, fakeDeps());
  assert.ok(out.kind === "stopped" && out.step === "upload" && out.failed.includes("A-103.pdf"));
  assert.ok(!s.calls.includes("complete"));
});

test("a document that cannot be FETCHED stops before anything is rendered", async () => {
  const s = fakeSession({ failFetch: "A-101" });
  const deps = fakeDeps();
  const out = await runFinish(s.session, frame("open"), choices, deps);
  assert.ok(out.kind === "stopped" && out.step === "gather" && out.failed.includes("A-101.pdf"));
  assert.deepEqual(deps.rendered, []);
});

test("mail goes out only when asked — to the invitees, each with their own links", async () => {
  const quiet = fakeSession();
  await runFinish(quiet.session, frame("open"), choices, fakeDeps());
  assert.ok(!quiet.calls.some((c) => c.startsWith("links")), "mailed without being asked");
  const s = fakeSession();
  const out = await runFinish(s.session, frame("open"), { ...choices, email: true }, fakeDeps());
  assert.ok(s.calls.includes("links:bo@x.example:true"));
  assert.deepEqual(out.kind === "finished" ? out.mail : [], [{ to: "bo@x.example", sent: true }]);
});
