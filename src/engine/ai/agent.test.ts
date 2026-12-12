import { test } from "node:test";
import assert from "node:assert/strict";
import { conductor } from "../conductor/conductor.ts";
import { history } from "../commands/history.ts";
import { docExplainer, markupAuditor, autoDrafter } from "./profiles.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import { MAX_STEPS, runAgentTurn, type AgentDeps } from "./agent.ts";
import type { ChatRequest, ChatResponse, ToolUseBlock } from "./gateway.ts";

/**
 * The agent loop, against `spec_hard.md` §H1.2/§H1.3/§H1.6.
 *
 * ⚠ No `Array.prototype.at` anywhere below: `npm run typecheck` accepts it and
 * `npm test`'s `tsc -p tsconfig.test.json` does NOT — it uses a different lib
 * target. Neither typecheck subsumes the other (HANDOFF), and this is the
 * fourth time that has bitten in one session.
 *
 * ⚠ The provider is a STUB that returns scripted responses, which is what makes
 * §H1.6's gates 3 and 4 — "one ⌘Z reverses an entire multi-tool agent turn" and
 * "the gate blocks `markup.delete` and the transcript shows the blocked call" —
 * verifiable with no key and no network. The other three gates need a live
 * model and a calibrated sheet; they are not claimed here.
 */

let registered = false;
const ensure = () => {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
};

const tool = (name: string, input: Record<string, unknown> = {}, id = name): ToolUseBlock => ({
  type: "tool_use",
  id,
  name,
  input,
});

const say = (text: string): ChatResponse => ({ stopReason: "end_turn", text, toolCalls: [] });
const call = (...calls: ToolUseBlock[]): ChatResponse => ({
  stopReason: "tool_use",
  text: "",
  toolCalls: calls,
});

/** A provider that replays a script, one response per round-trip. */
function scripted(...responses: ChatResponse[]) {
  const seen: ChatRequest[] = [];
  let i = 0;
  return {
    seen,
    send: async (req: ChatRequest) => {
      seen.push(req);
      return responses[Math.min(i++, responses.length - 1)];
    },
  };
}

const baseReq = (): Parameters<typeof runAgentTurn>[1] => {
  ensure();
  return {
    model: "claude-opus-5",
    system: [{ type: "text", text: "You audit drawings.", cache: true }],
    messages: [{ role: "user", content: [{ type: "text", text: "What is on this sheet?" }] }],
    tools: conductor.manifest(),
    maxTokens: 8000,
  };
};

const deps = (over: Partial<AgentDeps> = {}): AgentDeps => ({
  send: async () => say("done"),
  confirm: async () => true,
  ...over,
});

// ── The loop ─────────────────────────────────────────────────────────────

test("a turn with no tool calls ends after one step", async () => {
  const p = scripted(say("Twelve clouds and four dimensions."));
  const t = await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send }));
  assert.equal(t.steps, 1);
  assert.equal(t.stopReason, "end_turn");
  assert.equal(t.text, "Twelve clouds and four dimensions.");
});

test("⚠ tool results are fed BACK — the model sees them on the next round-trip", async () => {
  const p = scripted(call(tool("doc.list")), say("One document is open."));
  const t = await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send }));
  assert.equal(t.steps, 2);
  // Round 2 must carry the assistant's own turn AND the tool result.
  const second = p.seen[1];
  const roles = second.messages.map((m) => m.role);
  assert.deepEqual(roles.slice(-2), ["assistant", "user"]);
  const result = second.messages[second.messages.length - 1].content[0];
  assert.equal(result.type, "tool_result");
});

test("⚠ a FAILED action is data the model can react to, not an exception", async () => {
  // `dispatch` never throws; a failure must come back as a tool_result so the
  // model can try something else rather than the turn dying.
  const p = scripted(call(tool("doc.getOutline", { docId: "nope" })), say("That document is not open."));
  const t = await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send }));
  assert.equal(t.steps, 2);
  const ev = t.events.find((e) => e.kind === "tool");
  assert.ok(ev && ev.kind === "tool" && ev.ok === false, "the failure is recorded in the transcript");
  const last = p.seen[1].messages[p.seen[1].messages.length - 1].content[0];
  assert.ok(last.type === "tool_result" && last.isError === true);
});

test("⚠ the loop STOPS at the step cap rather than spinning", async () => {
  // A provider that always asks for another tool call.
  const p = scripted(call(tool("doc.list")));
  const t = await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send, maxSteps: 3 }));
  assert.equal(t.steps, 3);
  assert.equal(t.stopReason, "max_steps");
  const stop = t.events[t.events.length - 1];
  assert.ok(stop?.kind === "stopped" && /Nothing further was run/.test(stop.reason));
});

test("MAX_STEPS is a real cap, and the default", async () => {
  assert.ok(MAX_STEPS > 1 && MAX_STEPS <= 25, `MAX_STEPS is ${MAX_STEPS}`);
});

test("⚠ cancellation ends the turn and says so", async () => {
  const signal = { aborted: false };
  const p = scripted(call(tool("doc.list")));
  const t = await runAgentTurn(
    docExplainer(),
    baseReq(),
    deps({ send: async (r) => { signal.aborted = true; return p.send(r); }, signal, maxSteps: 5 }),
  );
  assert.equal(t.stopReason, "cancelled");
  assert.ok(t.events.some((e) => e.kind === "stopped" && /Cancelled/.test(e.reason)));
});

// ── §H1.2a rule 5 at the loop level ──────────────────────────────────────

test("⚠⚠ a REFUSAL ends the turn with something to show, never an exception", async () => {
  const p = scripted({
    stopReason: "refusal",
    text: "",
    toolCalls: [],
    message: "The model declined. Nothing was run.",
  });
  const t = await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send }));
  assert.equal(t.stopReason, "refusal");
  const stop = t.events[t.events.length - 1];
  assert.ok(stop?.kind === "stopped" && /Nothing was run/.test(stop.reason));
});

test("a provider error likewise ends the turn with its message", async () => {
  const p = scripted({ stopReason: "error", text: "", toolCalls: [], message: "overloaded_error" });
  const t = await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send }));
  assert.equal(t.stopReason, "error");
  assert.ok(t.events.some((e) => e.kind === "stopped" && e.reason === "overloaded_error"));
});

// ── §H1.6 gate 4: the gate blocks, and the transcript SHOWS it ───────────

test("⚠⚠ §H1.6 gate 4 — markup.delete is BLOCKED and the transcript shows the call", async () => {
  // Doc Explainer is reads-only, so this is out of profile entirely.
  const p = scripted(call(tool("markup.delete", { ids: ["a", "b"] })), say("I cannot do that."));
  const t = await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send }));
  const blocked = t.events.find((e) => e.kind === "blocked");
  assert.ok(blocked && blocked.kind === "blocked", "the blocked call must appear in the transcript");
  assert.equal(blocked.name, "markup.delete");
  // ⚠ The PARAMS are recorded, not the model's prose — §H1.3's whole point.
  assert.deepEqual(blocked.input, { ids: ["a", "b"] });
  assert.match(blocked.reason, /not available to the/);
  assert.ok(!t.events.some((e) => e.kind === "tool" && e.name === "markup.delete"), "it must not have run");
});

test("⚠ the MODEL is told it was refused, so it does not retry the same call", async () => {
  const p = scripted(call(tool("markup.delete", { ids: ["a"] })), say("Understood."));
  await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send }));
  const fed = p.seen[1].messages[p.seen[1].messages.length - 1].content[0];
  assert.ok(fed.type === "tool_result" && fed.isError === true);
  assert.match(fed.content, /"blocked":true/);
});

test("⚠⚠ NO shipped profile allows a NEVER_AUTO action at all", async () => {
  // Measured while writing the test below: markup.delete is not in ANY
  // profile's allow-list, so the allow-list alone already stops it. Pinned,
  // because it is a stronger property than the gate and easy to erode.
  const { NEVER_AUTO } = await import("./gate.ts");
  for (const profile of [docExplainer(), markupAuditor(), autoDrafter()]) {
    for (const n of NEVER_AUTO) {
      assert.ok(!profile.allowed.has(n), `${profile.name} allows the NEVER_AUTO action ${n}`);
    }
  }
});

test("⚠⚠ NEVER_AUTO cannot be pre-approved away — not by a profile, not by the session", async () => {
  // ⚠ Built on a CUSTOM profile that allows markup.delete AND pre-approves it,
  // because no shipped profile does (see above). This tests the gate itself:
  // even with both pre-approval sets naming it, a NEVER_AUTO action must still
  // reach the user.
  let asked = 0;
  const permissive = {
    ...autoDrafter(),
    allowed: new Set([...autoDrafter().allowed, "markup.delete"]),
    preApproved: new Set([...autoDrafter().preApproved, "markup.delete"]),
  };
  const p = scripted(call(tool("markup.delete", { ids: ["x"] })), say("ok"));
  const t = await runAgentTurn(
    permissive,
    baseReq(),
    deps({
      send: p.send,
      preApproved: new Set(["markup.delete"]),
      confirm: async () => { asked++; return false; },
    }),
  );
  assert.equal(asked, 1, "a NEVER_AUTO action must still be confirmed");
  assert.ok(t.events.some((e) => e.kind === "blocked" && /You declined/.test(e.reason)));
});

test("⚠ the confirm callback receives the RESOLVED PARAMS, never the model's prose", async () => {
  const seen: unknown[] = [];
  const p = scripted(
    { stopReason: "tool_use", text: "I'll tidy up a few strays.", toolCalls: [tool("markup.delete", { ids: Array(400).fill("m") })] },
    say("done"),
  );
  const permissive = { ...autoDrafter(), allowed: new Set([...autoDrafter().allowed, "markup.delete"]) };
  await runAgentTurn(
    permissive,
    baseReq(),
    deps({ send: p.send, confirm: async (c) => { seen.push(c); return false; } }),
  );
  assert.equal(seen.length, 1);
  const c = seen[0] as { name: string; input: { ids: string[] } };
  assert.equal(c.name, "markup.delete");
  assert.equal(c.input.ids.length, 400, "the params must be shown — 400 ids, not 'a few strays'");
  assert.ok(!JSON.stringify(c).includes("tidy up"), "the model's prose must not reach the dialog");
});

test("⚠ an out-of-profile call never reaches the confirm dialog", async () => {
  // The user must not be asked to approve something the profile forbids.
  let asked = 0;
  const p = scripted(call(tool("markup.draw", { type: "rectangle" })), say("ok"));
  await runAgentTurn(
    markupAuditor(),
    baseReq(),
    deps({ send: p.send, confirm: async () => { asked++; return true; } }),
  );
  assert.equal(asked, 0, "markupAuditor forbids drawing — no dialog should appear");
});

test("⚠ §H1.4 — the Markup Auditor cannot edit, whatever its prompt says", async () => {
  const auditor = markupAuditor();
  for (const n of ["markup.draw", "markup.modify", "markup.delete", "layer.delete"]) {
    assert.ok(!auditor.allowed.has(n), `${n} must not be in the auditor's allow-list`);
  }
});

test("a read inside the profile runs with NO confirmation", async () => {
  let asked = 0;
  const p = scripted(call(tool("doc.list")), say("done"));
  const t = await runAgentTurn(
    docExplainer(),
    baseReq(),
    deps({ send: p.send, confirm: async () => { asked++; return true; } }),
  );
  assert.equal(asked, 0, "reads are auto — that is the whole point of Doc Explainer");
  assert.ok(t.events.some((e) => e.kind === "tool" && e.name === "doc.list" && e.ok));
});

// ── §H1.6 gate 3: ONE ⌘Z reverses the whole turn ────────────────────────

test("⚠⚠ §H1.6 gate 3 — a multi-tool turn is ONE undo entry", async () => {
  ensure();
  history.clear();
  const { useDocumentsStore } = await import("../../state/documentsStore.ts");
  const { useSceneStore } = await import("../../state/sceneStore.ts");
  const ID = "agent-doc";
  useDocumentsStore.setState({
    documents: [{ id: ID, path: null, amedPath: null, name: "d.pdf", pageCount: 1, currentPage: 0, schemaVersion: 1 }],
    activeDocId: ID,
  });
  useSceneStore.getState().createScene(ID);
  useSceneStore.getState().setMarkups(ID, []);

  const draw = (x: number) => tool("markup.draw", { docId: ID, type: "rectangle", x, y: 0, width: 10, height: 10 }, `d${x}`);
  const p = scripted(call(draw(0), draw(20), draw(40)), say("Drew three."));
  const t = await runAgentTurn(autoDrafter(), baseReq(), deps({ send: p.send, confirm: async () => true }));

  const drawn = useSceneStore.getState().scenes[ID].markups.length;
  assert.equal(drawn, 3, `expected three markups, got ${drawn}`);
  assert.equal(t.mutations, 3, "three commands ran");

  // ⚠ …but ONE entry on the undo stack.
  assert.equal(history.entries().length, 1, "the whole turn must collapse to one undo entry");
  assert.match(history.entries()[0].label, /^AI: /);

  // And one ⌘Z reverses all three.
  history.undo();
  assert.equal(useSceneStore.getState().scenes[ID].markups.length, 0, "one undo must reverse the whole turn");
  history.redo();
  assert.equal(useSceneStore.getState().scenes[ID].markups.length, 3, "and redo restores it");
  history.clear();
});

test("⚠ a turn that changed NOTHING pushes no undo entry", async () => {
  // An empty "AI turn" row invites a ⌘Z that silently reverses the user's own
  // previous edit instead.
  ensure();
  history.clear();
  const p = scripted(call(tool("doc.list")), say("Nothing to change."));
  await runAgentTurn(docExplainer(), baseReq(), deps({ send: p.send }));
  assert.equal(history.entries().length, 0);
});

test("⚠ a turn with ONE mutation keeps that command's own label, not a wrapper", async () => {
  ensure();
  history.clear();
  const { useDocumentsStore } = await import("../../state/documentsStore.ts");
  const { useSceneStore } = await import("../../state/sceneStore.ts");
  const ID = "agent-doc-2";
  useDocumentsStore.setState({
    documents: [{ id: ID, path: null, amedPath: null, name: "d.pdf", pageCount: 1, currentPage: 0, schemaVersion: 1 }],
    activeDocId: ID,
  });
  useSceneStore.getState().createScene(ID);
  const p = scripted(
    call(tool("markup.draw", { docId: ID, type: "rectangle", x: 0, y: 0, width: 5, height: 5 })),
    say("Drew one."),
  );
  await runAgentTurn(autoDrafter(), baseReq(), deps({ send: p.send }));
  assert.equal(history.entries().length, 1);
  assert.ok(!/^AI: /.test(history.entries()[0].label), "a single command keeps its own, more specific label");
  history.clear();
});

// ── A refusal can carry its own reason ───────────────────────────────────

test("⚠⚠ a refuser may supply its OWN reason, and it replaces \"you declined\"", async () => {
  ensure();
  // The default wording assumes a person was asked and said no. For a headless
  // run — the MCP bridge, an Action Wizard macro — nobody was asked, and a
  // transcript blaming the user sends them looking for a dialog that was never
  // shown. `runtime.ts`'s NO_APPROVAL_UI is the case this exists for.
  const p = scripted(call(tool("markup.draw", { type: "rectangle" })), say("stopped"));
  const turn = await runAgentTurn(
    autoDrafter(),
    baseReq(),
    deps({ send: p.send, confirm: async () => "There is no approval UI attached to this run." }),
  );
  const blocked = turn.events.filter((e) => e.kind === "blocked");
  assert.equal(blocked.length, 1);
  const reason = (blocked[0] as { reason: string }).reason;
  assert.equal(reason, "There is no approval UI attached to this run.");
  assert.doesNotMatch(reason, /declined/i);
});

test("⚠ `false` still gets the default wording — the widening must not break the ordinary case", async () => {
  ensure();
  const p = scripted(call(tool("markup.draw", { type: "rectangle" })), say("stopped"));
  const turn = await runAgentTurn(autoDrafter(), baseReq(), deps({ send: p.send, confirm: async () => false }));
  const blocked = turn.events.filter((e) => e.kind === "blocked");
  assert.equal(blocked.length, 1);
  assert.match((blocked[0] as { reason: string }).reason, /You declined markup\.draw/);
});

test("⚠ an EMPTY string is a refusal, not an approval — a falsy reason must not let the call through", async () => {
  ensure();
  // `if (answer)` would have run the action here. The check is `=== true`.
  const p = scripted(call(tool("markup.draw", { type: "rectangle" })), say("stopped"));
  const turn = await runAgentTurn(autoDrafter(), baseReq(), deps({ send: p.send, confirm: async () => "" }));
  assert.equal(turn.events.filter((e) => e.kind === "blocked").length, 1);
  assert.equal(turn.events.filter((e) => e.kind === "tool").length, 0);
});
