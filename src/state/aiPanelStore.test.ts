import { test } from "node:test";
import { emitAiStream } from "../engine/ai/stream.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { conductor } from "../engine/conductor/conductor.ts";
import { registerConductorActions } from "../engine/conductor/actions.ts";
import type { DispatchResult } from "../engine/conductor/conductor.ts";
import {
  AI_QUICK_PROMPTS,
  ASK_MODE,
  CONTEXT_SCOPES,
  buildAttachedContext,
  entriesFromAsk,
  entriesFromTurn,
  formatTranscriptMarkdown,
  resetTranscriptIds,
  turnSummary,
  useAiPanelStore,
  type Dispatch,
} from "./aiPanelStore.ts";
import { useDocumentsStore } from "./documentsStore.ts";
import { useModel3DStore } from "./model3dStore.ts";
import { DEFAULT_SECTION_STATE } from "../engine/model3d/section.ts";

/**
 * The AI panel (§H1.5).
 *
 * ⚠ Everything testable is in the store rather than the component — this repo
 * has no jsdom and no React testing library, so logic inside a component can
 * only be checked by scanning its source. The source scans at the bottom are
 * the weaker half, and they are labelled as such.
 */

let registered = false;
const ensure = () => {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
};

const reset = () => {
  resetTranscriptIds();
  useAiPanelStore.setState({ entries: [], mode: ASK_MODE, draft: "", running: false });
};
const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const kinds = () => useAiPanelStore.getState().entries.map((e) => e.kind);

/**
 * Source with every comment removed.
 *
 * ⚠⚠ **A source-scanning guard that does not strip comments measures the
 * DOCUMENTATION.** The HANDOFF records one that passed while a mutant rebuilt
 * the verb inline, because the block's own comment named it — and the
 * "does not install its own approval handler" test below failed on first run
 * for exactly that reason: the panel's doc comment explains why the gate lives
 * in `App.tsx`, and naming it there is the opposite of doing it.
 *
 * ⚠ The strip is the new way to make these tests vacuous, so every caller
 * asserts a marker survived it.
 */
function code(rel: string): string {
  return src(rel)
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "") // JSX comments
    .replace(/\/\*[\s\S]*?\*\//g, "") // block + JSDoc
    .replace(/^\s*\/\/.*$/gm, ""); // whole-line //
}

/** Records what was dispatched, and answers with whatever the test supplies. */
function spy(answer: DispatchResult | (() => Promise<never>)): {
  dispatch: Dispatch;
  calls: { name: string; params: unknown }[];
} {
  const calls: { name: string; params: unknown }[] = [];
  const dispatch: Dispatch = async (name, params) => {
    calls.push({ name, params });
    if (typeof answer === "function") return await answer();
    return answer;
  };
  return { dispatch, calls };
}

// ── The mode → action mapping ────────────────────────────────────────────

test("ask mode dispatches ai.ask; a profile mode dispatches ai.runProfile", async () => {
  reset();
  const a = spy({ ok: true, result: { text: "hello", stopReason: "end_turn" } });
  useAiPanelStore.setState({ draft: "  what is a callout?  " });
  await useAiPanelStore.getState().send(a.dispatch);
  assert.deepEqual(a.calls, [{ name: "ai.ask", params: { prompt: "what is a callout?" } }]);

  reset();
  const b = spy({ ok: true, result: { events: [], steps: 1, mutations: 0, stopReason: "end_turn" } });
  useAiPanelStore.setState({ mode: "docExplainer", draft: "what is on page 1?" });
  await useAiPanelStore.getState().send(b.dispatch);
  assert.deepEqual(b.calls, [
    { name: "ai.runProfile", params: { profile: "docExplainer", prompt: "what is on page 1?" } },
  ]);
});

test("⚠ an unknown mode is passed through, NOT swapped for a default profile", async () => {
  // `runtime.ts`'s `profileById` refuses an unknown id by name rather than
  // falling back, because a fallback runs the Auto-Drafter for someone who asked
  // for the auditor — on a real drawing. That refusal has to be able to reach
  // the panel, so the panel must not "helpfully" correct the id first.
  reset();
  const s = spy({ ok: false, error: "Unknown agent profile: nope." });
  useAiPanelStore.setState({ mode: "nope", draft: "go" });
  await useAiPanelStore.getState().send(s.dispatch);
  assert.equal((s.calls[0].params as { profile: string }).profile, "nope");
});

test("⚠ the profile ids the panel offers are the ones ai.runProfile accepts", () => {
  // Two lists that must agree: `PROFILE_IDS` gates the action's zod enum, and
  // the panel builds its picker from `allProfiles()`. If they drift, the panel
  // offers a mode every dispatch rejects — and nothing type-checks that.
  ensure();
  const panel = code("../ui/panels/AiPanel.tsx");
  assert.match(panel, /allProfiles\(\)/, "the picker must be built from allProfiles(), not a hand-written list");
  assert.ok(conductor.has("ai.runProfile"), "the action must exist or this test is vacuous");
  assert.ok(conductor.has("ai.ask"), "ai.ask must exist — the panel's ask mode dispatches it");
});

// ── The transcript ───────────────────────────────────────────────────────

test("⚠⚠ a BLOCKED call reaches the transcript as its own kind (§H1.6 gate 4)", () => {
  // "The gate blocks markup.delete and the transcript shows the blocked call."
  // Folding this into `stopped`, or dropping it, makes a refused agent and a
  // well-behaved one look identical — and the refused one is the one worth
  // seeing.
  resetTranscriptIds();
  const out = entriesFromTurn({
    events: [
      { kind: "blocked", name: "markup.delete", input: { ids: ["a", "b"] }, reason: "not allowed" },
    ],
    steps: 1,
    mutations: 0,
    stopReason: "end_turn",
  });
  const blocked = out.find((e) => e.kind === "blocked");
  assert.ok(blocked, "the blocked event did not reach the transcript");
  assert.equal(blocked.name, "markup.delete");
  assert.deepEqual(blocked.input, { ids: ["a", "b"] });
  assert.equal(blocked.reason, "not allowed");
});

test("all four TurnEvent kinds map, in order", () => {
  resetTranscriptIds();
  const out = entriesFromTurn({
    events: [
      { kind: "text", text: "looking" },
      { kind: "tool", name: "markup.list", input: {}, ok: true, result: [] },
      { kind: "blocked", name: "markup.delete", input: {}, reason: "no" },
      { kind: "stopped", reason: "done" },
    ],
    steps: 2,
    mutations: 0,
    stopReason: "end_turn",
  });
  assert.deepEqual(
    out.map((e) => e.kind),
    ["text", "tool", "blocked", "stopped", "summary"],
  );
});

test("⚠ an event kind the panel does not understand is SHOWN, not dropped", () => {
  // The HANDOFF records a switch sweep that ignored `default:` and reported a
  // confident clean result. A `default` that drops is how a new event kind
  // ships invisibly — the panel would render a turn that is missing a step and
  // look complete.
  resetTranscriptIds();
  const out = entriesFromTurn({ events: [{ kind: "somethingNew", detail: 42 }], steps: 1, stopReason: "end_turn" });
  assert.deepEqual(
    out.map((e) => e.kind),
    ["error", "summary"],
  );
  assert.match((out[0] as { text: string }).text, /somethingNew/);
});

test("⚠ a malformed result degrades to a visible line, never a throw", () => {
  // `DispatchResult.result` is `unknown` on purpose — it is the boundary an MCP
  // client also crosses. A shape change upstream must not become a TypeError
  // inside a React render, which takes the panel down with it.
  resetTranscriptIds();
  for (const bad of [undefined, null, 42, "text", {}, { events: "not an array" }]) {
    const out = entriesFromTurn(bad);
    assert.equal(out.length, 1, `${JSON.stringify(bad)} produced ${out.length} entries`);
    assert.equal(out[0].kind, "summary");
  }
});

test("⚠ the summary states the CHANGE COUNT and names the undo", () => {
  // §H1.3 makes undo the backstop and gate 3 requires one ⌘Z to reverse the
  // turn. A user who cannot tell whether the drawing changed cannot know
  // whether to press it.
  assert.match(turnSummary({ steps: 3, mutations: 2, stopReason: "end_turn" }), /2 changes/);
  assert.match(turnSummary({ steps: 3, mutations: 2, stopReason: "end_turn" }), /one Undo reverses/i);
  assert.match(turnSummary({ steps: 1, mutations: 0, stopReason: "end_turn" }), /no changes/);
  assert.match(turnSummary({ steps: 1, mutations: 1, stopReason: "end_turn" }), /1 change\b/);
});

test("⚠ max_steps and max_tokens do not read as success", () => {
  // Both end a turn without an error AND without finishing. "stopped:
  // max_steps" alongside a plausible answer is exactly the case where a user
  // acts on a half-done result.
  assert.match(turnSummary({ steps: 12, mutations: 0, stopReason: "max_steps" }), /still going/);
  assert.match(turnSummary({ steps: 1, mutations: 0, stopReason: "max_tokens" }), /cut short/);
  assert.match(turnSummary({ steps: 1, mutations: 0, stopReason: "end_turn" }), /finished/);
});

test("⚠ an ai.ask refusal shows its MESSAGE, not a blank reply (§H1.2a rule 5)", () => {
  // A refusal arrives as a normal 200 with empty or partial content, carried in
  // `message`. Rendering only `text` shows an empty assistant turn for a model
  // that stated a reason.
  resetTranscriptIds();
  const out = entriesFromAsk({ text: "", stopReason: "refusal", message: "I cannot help with that." });
  assert.deepEqual(out.map((e) => e.kind), ["stopped"]);
  assert.match((out[0] as { reason: string }).reason, /cannot help/);

  resetTranscriptIds();
  const both = entriesFromAsk({ text: "partial", stopReason: "refusal", message: "stopped early" });
  assert.deepEqual(both.map((e) => e.kind), ["text", "stopped"]);
});

test("⚠ an ask that returns nothing at all says so", () => {
  resetTranscriptIds();
  const out = entriesFromAsk({ text: "", stopReason: "end_turn" });
  assert.deepEqual(out.map((e) => e.kind), ["stopped"]);
  assert.match((out[0] as { reason: string }).reason, /no text/i);
});

// ── The run lifecycle ────────────────────────────────────────────────────

test("the prompt is echoed and the draft cleared BEFORE the request resolves", async () => {
  // A turn can run for minutes (§H1.2a rule 4). A composer that still holds the
  // text with nothing on screen reads as a button that did nothing.
  reset();
  let seen: { entries: number; draft: string; running: boolean } | undefined;
  const dispatch: Dispatch = async () => {
    const s = useAiPanelStore.getState();
    seen = { entries: s.entries.length, draft: s.draft, running: s.running };
    return { ok: true, result: { text: "hi", stopReason: "end_turn" } };
  };
  useAiPanelStore.setState({ draft: "hello" });
  await useAiPanelStore.getState().send(dispatch);
  assert.deepEqual(seen, { entries: 1, draft: "", running: true });
  assert.equal(useAiPanelStore.getState().entries[0].kind, "prompt");
});

test("⚠ a failed dispatch shows the WHOLE error string", async () => {
  // `blockingReasons` concatenates every reason a run cannot start, and
  // `runtime.ts` says why both halves matter: reporting only the first sends
  // the user to turn the feature on, after which they discover there is no
  // transport either. Two round trips to learn one thing.
  reset();
  const reason =
    "The AI Command Center is turned off in Settings. No AI transport is installed, so nothing can reach a model.";
  const s = spy({ ok: false, error: reason });
  useAiPanelStore.setState({ draft: "go" });
  await useAiPanelStore.getState().send(s.dispatch);
  const err = useAiPanelStore.getState().entries.find((e) => e.kind === "error");
  assert.ok(err, "no error line reached the transcript");
  assert.equal(err.text, reason, "the error was summarised instead of shown");
});

test("⚠ a THROWN dispatch is caught, shown, and clears running", async () => {
  // `dispatch` is documented never to throw, so this cannot fire today. It is
  // not decoration: without it a future throw leaves the panel spinning for
  // ever with no way back, which is worse than any message.
  reset();
  const s = spy(async () => {
    throw new Error("boom");
  });
  useAiPanelStore.setState({ draft: "go" });
  await useAiPanelStore.getState().send(s.dispatch);
  assert.equal(useAiPanelStore.getState().running, false, "running stayed true after a throw");
  const err = useAiPanelStore.getState().entries.find((e) => e.kind === "error");
  assert.ok(err);
  assert.match(err.text, /boom/);
});

test("running clears on the success path too", async () => {
  reset();
  const s = spy({ ok: true, result: { text: "hi", stopReason: "end_turn" } });
  useAiPanelStore.setState({ draft: "go" });
  await useAiPanelStore.getState().send(s.dispatch);
  assert.equal(useAiPanelStore.getState().running, false);
});

test("⚠⚠ a second send while one is running is refused — two turns would race the approval queue", async () => {
  // `ApprovalDialog` renders `queue[0]` only, deliberately: a stacked dialog
  // lets one click answer the wrong request. Two overlapping turns are what put
  // two requests in that queue.
  //
  // ⚠ The second `send` is deliberately NOT awaited before the assertion. Under
  // a mutant with the guard removed it parks on the same gate and never
  // resolves, so awaiting it turns a failing test into a HANGING one — which in
  // CI names nothing and reads as an infrastructure problem. The spy records
  // synchronously (`send` invokes `dispatch` before its first `await`), so the
  // count is already correct the moment the call returns.
  reset();
  let release: (() => void) | undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const calls: string[] = [];
  const dispatch: Dispatch = async (name) => {
    calls.push(name);
    await gate;
    return { ok: true, result: { text: "hi", stopReason: "end_turn" } };
  };
  useAiPanelStore.setState({ draft: "first" });
  const first = useAiPanelStore.getState().send(dispatch);
  useAiPanelStore.setState({ draft: "second" });
  const second = useAiPanelStore.getState().send(dispatch);
  assert.deepEqual(calls, ["ai.ask"], "a second turn started while the first was in flight");
  release?.();
  await Promise.all([first, second]);
});

test("⚠ an empty or whitespace-only prompt never dispatches", async () => {
  // `ai.ask`'s schema is `min(1)`; dispatching one renders as an error the user
  // caused by pressing a button they should not have been offered.
  reset();
  const s = spy({ ok: true, result: { text: "", stopReason: "end_turn" } });
  useAiPanelStore.setState({ draft: "   \n  " });
  await useAiPanelStore.getState().send(s.dispatch);
  assert.deepEqual(s.calls, []);
  assert.deepEqual(kinds(), []);
});

test("clear() empties the transcript and nothing else", async () => {
  reset();
  const s = spy({ ok: true, result: { text: "hi", stopReason: "end_turn" } });
  useAiPanelStore.setState({ mode: "docExplainer", draft: "go" });
  await useAiPanelStore.getState().send(s.dispatch);
  assert.ok(useAiPanelStore.getState().entries.length > 0);
  useAiPanelStore.getState().clear();
  assert.deepEqual(useAiPanelStore.getState().entries, []);
  assert.equal(useAiPanelStore.getState().mode, "docExplainer", "clearing the transcript reset the mode");
});

// ── The component: source scans, the weaker half ─────────────────────────

test("⚠⚠ every class the AI panel uses EXISTS in the stylesheet", () => {
  // Nothing type-checks a className: an invented one renders as an unstyled box
  // and passes all five gates. `tokens.css` is shared byte-for-byte with
  // `amalgative_draft`, so adding a rule would mean a second commit in a second
  // repo — the panel reuses existing classes instead.
  // ⚠ Comments stripped first — the `Params` doc comment names `pnl-pre`, the
  // class `ApprovalDialog` shipped and reverted, precisely to warn against it.
  const body = code("../ui/panels/AiPanel.tsx");
  const css = src("../theme/tokens.css");
  const used = new Set<string>();
  for (const m of body.matchAll(/className="([^"]*)"/g)) {
    for (const c of m[1].split(/\s+/)) if (c) used.add(c);
  }
  assert.ok(used.size >= 8, `only ${used.size} classes parsed — the scan is vacuous`);
  const missing = [...used].filter((c) => !css.includes(`.${c}`));
  assert.deepEqual(missing, [], `classes that do not exist: ${missing.join(", ")}`);
});

test("⚠⚠ the panel does not install its own approval handler", () => {
  // §H1.3: the gate is installed from `App.tsx` and `ApprovalDialog` is mounted
  // unconditionally, because a dispatch can arrive from the MCP bridge or an
  // Action Wizard macro with no panel open. An approval UI that exists only
  // while a panel is mounted is not a gate — and a SECOND one would answer
  // requests the real dialog is showing.
  const panel = code("../ui/panels/AiPanel.tsx");
  assert.match(panel, /useAiPanelStore/, "the comment strip ate the file — this scan is vacuous");
  for (const forbidden of ["setAiHost", "installTauriAiHost", "ApprovalDialog", "aiApprovalStore"]) {
    assert.ok(!panel.includes(forbidden), `the panel references ${forbidden} — the gate belongs to App.tsx`);
  }
});

test("⚠ the panel goes through the conductor, not aiRunProfile directly", () => {
  // §0.3: the conductor is the one schema-validated seam. Calling `aiRunProfile`
  // straight would give the panel a path MCP and the Action Wizard do not have,
  // and the profile id would stop being validated against PROFILE_IDS.
  const panel = code("../ui/panels/AiPanel.tsx");
  const store = code("./aiPanelStore.ts");
  assert.match(panel, /useAiPanelStore/, "the comment strip ate the file — this scan is vacuous");
  assert.ok(!panel.includes("aiRunProfile"), "the panel calls aiRunProfile directly");
  assert.ok(!panel.includes("aiAsk("), "the panel calls aiAsk directly");
  assert.match(store, /conductor\.dispatch/, "the store does not dispatch through the conductor");
});

test("⚠⚠ a tool card and a refused call both show the RESOLVED PARAMS, verbatim", () => {
  // §H1.3's discipline, in the transcript rather than the dialog: "the model
  // saying 'I'll tidy up a few strays' while dispatching markup.delete with 400
  // ids is exactly the failure to design against." The dialog is what stops it
  // happening; the transcript is the only record of what DID happen, so a card
  // showing the action name alone leaves no way to find out afterwards.
  //
  // ⚠ Added because a mutant deleting the params block from the tool card
  // survived every other test here.
  const panel = code("../ui/panels/AiPanel.tsx");
  const uses = [...panel.matchAll(/<Params value=\{entry\.input\} \/>/g)].length;
  assert.equal(uses, 2, `the params block appears ${uses} times — the tool card AND the refused call need it`);
  assert.match(
    panel,
    /JSON\.stringify\(value, null, 2\)/,
    "the params are summarised rather than rendered verbatim",
  );
});

test("⚠ the panel reports the blocking reasons rather than a dead Send button", () => {
  // `preflight`'s own comment: "Returns reasons rather than throwing: the panel
  // shows them." A greyed button with no explanation is the Folder-panel bug
  // the owner already reported once.
  const panel = code("../ui/panels/AiPanel.tsx");
  assert.match(panel, /blockingReasons/, "the panel does not consult blockingReasons");
});

/* ── the live stream, and whose text the panel is allowed to show ─────────── */

test("⚠⚠ the panel adopts ONE run and ignores another that overlaps it", () => {
  /**
   * `stream.ts` is a global channel: an MCP client's turn can genuinely run at
   * the same time as the panel's. Painting whatever arrived last would put
   * someone else's prose in this panel. The rule is that the panel adopts the
   * first `start` that arrives while IT is running, and ignores every other run
   * until that one ends.
   */
  const st = useAiPanelStore;
  st.setState({ running: true, streaming: "" });
  emitAiStream({ kind: "start", runId: "mine" });
  emitAiStream({ kind: "start", runId: "someone-else" });
  emitAiStream({ kind: "text", runId: "someone-else", text: "not ours" });
  assert.equal(st.getState().streaming, "", "a foreign run's text reached the panel");
  emitAiStream({ kind: "text", runId: "mine", text: "ours" });
  assert.equal(st.getState().streaming, "ours");
  emitAiStream({ kind: "end", runId: "mine" });
  assert.equal(st.getState().streaming, "", "the preview outlived its turn");
});

test("⚠ a run that starts while the panel is IDLE is not adopted at all", () => {
  // The MCP bridge can run a turn with no panel involvement. Its prose must not
  // appear in the composer area of a panel that asked nothing.
  const st = useAiPanelStore;
  st.setState({ running: false, streaming: "" });
  emitAiStream({ kind: "start", runId: "mcp" });
  emitAiStream({ kind: "text", runId: "mcp", text: "background work" });
  assert.equal(st.getState().streaming, "");
});

test("⚠ Stop dispatches ai.cancelRun for the ADOPTED run, and does nothing without one", async () => {
  // ⚠ The guard matters: before the first `start` event the panel has no id,
  // and dispatching `ai.cancelRun` with no runId means "stop EVERY turn in
  // flight" — including an MCP client's, which this panel never started.
  const calls: { name: string; params: unknown }[] = [];
  const dispatch = async (name: string, params: unknown) => {
    calls.push({ name, params });
    return { ok: true as const, result: {} };
  };
  const st = useAiPanelStore;

  st.setState({ running: true, runId: null });
  await st.getState().cancel(dispatch as never);
  assert.deepEqual(calls, [], "Stop fired with no adopted run");

  st.setState({ running: true, runId: "run-7" });
  await st.getState().cancel(dispatch as never);
  assert.deepEqual(calls, [{ name: "ai.cancelRun", params: { runId: "run-7" } }]);
});

test("⚠ Stop does NOT clear `running` — the turn ends on its own terms", async () => {
  // Clearing the spinner here would tell the user it had stopped while it was
  // still finishing the provider round-trip in flight.
  const st = useAiPanelStore;
  st.setState({ running: true, runId: "run-9" });
  await st.getState().cancel((async () => ({ ok: true as const, result: {} })) as never);
  assert.equal(st.getState().running, true);
});

/* ── conversation: what the panel sends as history ────────────────────────── */

test("⚠⚠ history is the transcript's SPEECH — not its tool calls or its errors", async () => {
  /**
   * A `tool` line is what the assistant DID, and the params carry text only.
   * Feeding one in as assistant prose would tell the model it had said
   * "markup.draw", which it did not. `error` and `stopped` lines are the app
   * talking ABOUT the turn, not either party in it.
   */
  const calls: { name: string; params: Record<string, unknown> }[] = [];
  const dispatch = async (name: string, params: Record<string, unknown>) => {
    calls.push({ name, params });
    return { ok: true as const, result: { events: [], stopReason: "end_turn" } };
  };
  const st = useAiPanelStore;
  st.setState({
    entries: [
      { id: 1, kind: "prompt", text: "count the doors", mode: "docExplainer" },
      { id: 2, kind: "tool", name: "markup.list", input: {}, ok: true, result: {} },
      { id: 3, kind: "text", text: "Fourteen." },
      { id: 4, kind: "stopped", reason: "Done." },
    ],
    mode: "docExplainer",
    draft: "and the windows?",
    running: false,
  });

  await st.getState().send(dispatch as never);

  const sent = calls.find((c) => c.name === "ai.runProfile");
  assert.ok(sent, "no ai.runProfile dispatch");
  assert.deepEqual(sent.params.history, [
    { role: "user", text: "count the doors" },
    { role: "assistant", text: "[tools: markup.list->ok]\nFourteen." },
  ]);
  // ⚠ And the new question is the PROMPT, not part of the history: sending it
  // twice makes a model answer the first copy.
  assert.equal(sent.params.prompt, "and the windows?");
});

test("⚠ a first question sends NO history key at all", async () => {
  // Additive: an empty conversation must produce the request the
  // single-prompt version built, not one with an empty array bolted on.
  const calls: { name: string; params: Record<string, unknown> }[] = [];
  const dispatch = async (name: string, params: Record<string, unknown>) => {
    calls.push({ name, params });
    return { ok: true as const, result: { events: [], stopReason: "end_turn" } };
  };
  const st = useAiPanelStore;
  st.setState({ entries: [], mode: "docExplainer", draft: "hello", running: false });
  await st.getState().send(dispatch as never);
  const sent = calls.find((c) => c.name === "ai.runProfile");
  assert.ok(sent);
  assert.equal("history" in sent.params, false);
});

test("contextScope attaches page text and effort overrides pass cleanly, then resets cleanly", async () => {
  const calls: { name: string; params: Record<string, unknown> }[] = [];
  const dispatch = async (name: string, params: Record<string, unknown>) => {
    calls.push({ name, params });
    if (name === "view.get") return { ok: true as const, result: { currentPage: 1 } };
    if (name === "page.getText") return { ok: true as const, result: { text: "SHEET A-101 NOTES" } };
    return { ok: true as const, result: { events: [], stopReason: "end_turn" } };
  };
  const st = useAiPanelStore;
  try {
    st.setState({
      entries: [],
      mode: "docExplainer",
      contextScope: "page",
      effort: "low",
      draft: "What sheet is this?",
      running: false,
    });
    await st.getState().send(dispatch as never);
    const sent = calls.find((c) => c.name === "ai.runProfile");
    assert.ok(sent);
    assert.match(String(sent.params.prompt), /\[Active Page 2 Text\]/);
    assert.match(String(sent.params.prompt), /SHEET A-101 NOTES/);
    assert.equal(sent.params.effort, "low");

    await st.getState().placeAsNote("Check footing depth.", dispatch as never);
    const drawCall = calls.find((c) => c.name === "markup.draw");
    assert.ok(drawCall);
    assert.equal(drawCall.params.type, "callout");
    assert.equal(drawCall.params.content, "Check footing depth.");

    const md = formatTranscriptMarkdown([
      { id: 1, kind: "prompt", text: "Hi", mode: "ask" },
      { id: 2, kind: "text", text: "Hello!" },
    ]);
    assert.match(md, /# AI Assistant Transcript/);
    assert.match(md, /## You \(ask\)/);
    assert.match(md, /Hello!/);
  } finally {
    st.setState({ contextScope: "none", effort: "high", entries: [], draft: "", running: false });
  }
});

test("bim & schedules scopes and AEC quick prompts build grounded context", async () => {
  const scopeIds = CONTEXT_SCOPES.map((s) => s.value);
  assert.ok(scopeIds.includes("bim"));
  assert.ok(scopeIds.includes("schedules"));
  const promptIds = AI_QUICK_PROMPTS.map((p) => p.id);
  assert.ok(promptIds.includes("draft-rfi-bim"));
  assert.ok(promptIds.includes("group-punch-trade"));
  assert.ok(promptIds.includes("normalize-schedule"));

  const prevDocs = useDocumentsStore.getState();
  const prevModel = useModel3DStore.getState().byDoc;
  try {
    useDocumentsStore.setState({ activeDocId: "doc-ai-bim" });
    useModel3DStore.getState().setModelEntry("doc-ai-bim", "clinic.ambd", {
      viewpoints: [],
      section: DEFAULT_SECTION_STATE,
      projection: "perspective",
      pins: [
        {
          id: "pin-9",
          title: "Clash: Duct x Joist",
          status: "open",
          pos: [1, 2, 3],
          elementName: "Supply Duct",
          createdAt: 1,
        },
      ],
    });
    const fakeDispatch: Dispatch = async (name) => {
      if (name === "scene.get") return { ok: true, result: { selection: ["m1"], markups: [{ id: "m1", type: "callout", page: 0, subject: "RFI" }] } };
      if (name === "page.getText") return { ok: true, result: { text: "DOOR SCHEDULE\n101  3'-0\"  HM" } };
      return { ok: true, result: {} };
    };
    const bimCtx = await buildAttachedContext("bim", fakeDispatch);
    assert.ok(bimCtx);
    assert.match(bimCtx, /\[3D BIM Context\]/);
    assert.match(bimCtx, /Clash: Duct x Joist/);
    assert.match(bimCtx, /clinic\.ambd/);

    const schedCtx = await buildAttachedContext("schedules", fakeDispatch);
    assert.ok(schedCtx);
    assert.match(schedCtx, /\[Extracted Page Schedules/);
    assert.match(schedCtx, /DOOR SCHEDULE/);
  } finally {
    useDocumentsStore.setState({ activeDocId: prevDocs.activeDocId });
    useModel3DStore.setState({ byDoc: prevModel });
  }
});

test("status receipts, activeTab, lastReconcileMd/lastBidMd, and applyDetectedScale behave cleanly", async () => {
  const prevDocs = useDocumentsStore.getState();
  const prevSt = useAiPanelStore.getState();
  const prevSettings = (await import("./settingsStore.ts")).useSettingsStore.getState().settings;
  try {
    reset();
    useDocumentsStore.setState({
      documents: [{ id: "doc-scale-1", path: null, amedPath: null, name: "plan.pdf", pageCount: 2, currentPage: 1, schemaVersion: null }],
      activeDocId: "doc-scale-1",
    });
    useAiPanelStore.setState({
      activeTab: "takeoff",
      scaleSanity: {
        status: "uncalibrated",
        declared: [{ raw: `1/4" = 1'-0"`, kind: "arch_imperial", unitsPerPt: 1 / 18, unit: "foot" }],
        expectedUnitsPerPt: 1 / 18,
        message: `Sheet declares 1/4" = 1'-0", but no calibration is set.`,
      },
      legendProposals: [
        { symbolName: "Test Outlet", code: "E-1", description: "", discipline: "Electrical", measureType: "count", unit: "ea", confidence: 0.9 },
      ],
    });
    const calls: { name: string; params: Record<string, unknown> }[] = [];
    const fakeDispatch: Dispatch = async (name, params) => {
      calls.push({ name, params: params as Record<string, unknown> });
      return { ok: true, result: {} };
    };

    const ok = await useAiPanelStore.getState().applyDetectedScale(fakeDispatch);
    assert.equal(ok, true);
    const setCall = calls.find((c) => c.name === "measure.setScale");
    assert.ok(setCall);
    assert.equal(setCall.params.docId, "doc-scale-1");
    assert.equal(setCall.params.page, 1);
    assert.equal(setCall.params.pointsDistance, 72);
    assert.equal(setCall.params.realDistance, 4);
    assert.equal(setCall.params.unit, "foot");
    assert.equal(setCall.params.name, `1/4" = 1'-0"`);
    assert.equal(useAiPanelStore.getState().entries.slice(-1)[0]?.kind, "status");

    const applied = useAiPanelStore.getState().applyLegendProposalsToMyTools([0]);
    assert.equal(applied.added, 1);
    assert.equal(useAiPanelStore.getState().entries.slice(-1)[0]?.kind, "status");

    const md = formatTranscriptMarkdown(useAiPanelStore.getState().entries);
    assert.match(md, /- \*Applied detected scale 1\/4" = 1'-0" to page 2\.\*/);

    // Confirm status entries are excluded from model history sent on next profile turn
    const histCalls: { name: string; params: Record<string, unknown> }[] = [];
    useAiPanelStore.setState({ mode: "docExplainer", draft: "Next question" });
    await useAiPanelStore.getState().send(async (name, params) => {
      histCalls.push({ name, params: params as Record<string, unknown> });
      return { ok: true, result: { events: [], stopReason: "end_turn" } };
    });
    const sent = histCalls.find((c) => c.name === "ai.runProfile");
    assert.ok(sent);
    assert.equal("history" in sent.params, false);

    useAiPanelStore.setState({ lastReconcileMd: "| a | b |", lastBidMd: "| c | d |" });
    useAiPanelStore.getState().clear();
    assert.equal(useAiPanelStore.getState().lastReconcileMd, null);
    assert.equal(useAiPanelStore.getState().lastBidMd, null);
    assert.equal(useAiPanelStore.getState().activeTab, "takeoff");
  } finally {
    useDocumentsStore.setState({ documents: prevDocs.documents, activeDocId: prevDocs.activeDocId });
    useAiPanelStore.setState({
      activeTab: prevSt.activeTab,
      lastReconcileMd: prevSt.lastReconcileMd,
      lastBidMd: prevSt.lastBidMd,
      scaleSanity: prevSt.scaleSanity,
      legendProposals: prevSt.legendProposals,
      entries: [],
      mode: ASK_MODE,
      draft: "",
      running: false,
    });
    (await import("./settingsStore.ts")).useSettingsStore.setState({ settings: prevSettings });
  }
});

test("Wave 5 store actions: applyScaleAuditRows, saveAssemblyProposalsToLibrary, autoAssignAssembliesToMarkups, runPreBidQa", async () => {
  const prevDocs = useDocumentsStore.getState();
  const prevSt = useAiPanelStore.getState();
  const { useSettingsStore } = await import("./settingsStore.ts");
  const { useSceneStore } = await import("./sceneStore.ts");
  const prevSettings = useSettingsStore.getState().settings;
  const prevScenes = useSceneStore.getState().scenes;
  try {
    reset();
    useDocumentsStore.setState({
      documents: [{ id: "doc-w5", path: null, amedPath: null, name: "set.pdf", pageCount: 2, currentPage: 0, schemaVersion: null }],
      activeDocId: "doc-w5",
    });
    useSceneStore.setState({
      scenes: {
        ...prevScenes,
        "doc-w5": {
          layers: [],
          activeLayerId: null,
          selection: [],
          markups: [
            {
              id: "mk-w1",
              layerId: null,
              author: "test",
              createdAt: 1,
              page: 0,
              type: "length",
              subject: "W1 Partition",
              x1: 0,
              y1: 0,
              x2: 100,
              y2: 0,
              strokeWidth: 2,
              strokeOpacity: 1,
              fillOpacity: 1,
              lineStyle: "solid",
              strokeColor: "#1e88e5",
              fillColor: "#1e88e5",
            } as never,
          ],
        },
      },
    });
    useAiPanelStore.setState({
      scaleAudit: {
        rows: [
          {
            docId: "doc-w5",
            page: 0,
            sheetLabel: "A-101",
            result: { status: "uncalibrated", declared: [{ raw: `1/4" = 1'-0"`, kind: "arch_imperial", unitsPerPt: 1 / 18, unit: "foot" }], message: "uncalibrated" },
            applicableScale: { raw: `1/4" = 1'-0"`, kind: "arch_imperial", unitsPerPt: 1 / 18, unit: "foot" },
          },
          {
            docId: "doc-w5",
            page: 1,
            sheetLabel: "A-102",
            result: { status: "nts", declared: [{ raw: "N.T.S.", kind: "nts" }], message: "nts" },
            applicableScale: null,
          },
        ],
        okCount: 0,
        actionableCount: 1,
        uncalibratedNoScaleCount: 0,
        ntsCount: 1,
        multiScaleCount: 0,
      },
      assemblyProposals: [
        {
          id: "wall-type-w1",
          name: "Wall Type W1 Partition",
          description: "Test partition",
          discipline: "Finishes",
          matchKeywords: ["w1", "partition"],
          confidence: 0.9,
          components: [{ id: "studs", name: "Studs", unit: "ea", formula: "CEIL(Length / 1.3333)" }],
        },
      ],
    });

    const scaleCalls: { name: string; params: Record<string, unknown> }[] = [];
    const scaleRes = await useAiPanelStore.getState().applyScaleAuditRows(undefined, async (name, params) => {
      scaleCalls.push({ name, params: params as Record<string, unknown> });
      return { ok: true, result: {} };
    });
    assert.deepEqual(scaleRes, { applied: 1, failed: 0 });
    assert.equal(scaleCalls[0]!.name, "measure.setScale");
    assert.equal(scaleCalls[0]!.params.page, 0);
    assert.equal(useAiPanelStore.getState().entries.slice(-1)[0]?.kind, "status");

    const saved = useAiPanelStore.getState().saveAssemblyProposalsToLibrary([0]);
    assert.deepEqual(saved, { saved: 1, updated: 0 });
    assert.ok(useSettingsStore.getState().settings.takeoffAssemblies.some((a) => a.id === "wall-type-w1"));

    const assignCalls: { name: string; params: Record<string, unknown> }[] = [];
    const assignRes = await useAiPanelStore.getState().autoAssignAssembliesToMarkups(async (name, params) => {
      assignCalls.push({ name, params: params as Record<string, unknown> });
      return { ok: true, result: {} };
    });
    assert.equal(assignRes.assigned, 1);
    assert.equal(assignCalls[0]!.name, "markup.modify");
    assert.equal((assignCalls[0]!.params.patch as { assemblyId: string }).assemblyId, "wall-type-w1");

    const qa = await useAiPanelStore.getState().runPreBidQa();
    assert.ok(qa && qa.counts.critical >= 1);
    assert.match(useAiPanelStore.getState().preBidQaMd ?? "", /#markup:mk-w1/);
  } finally {
    useDocumentsStore.setState({ documents: prevDocs.documents, activeDocId: prevDocs.activeDocId });
    useSettingsStore.setState({ settings: prevSettings });
    useSceneStore.setState({ scenes: prevScenes });
    useAiPanelStore.setState({
      scaleAudit: prevSt.scaleAudit,
      assemblyProposals: prevSt.assemblyProposals,
      preBidQa: prevSt.preBidQa,
      preBidQaMd: prevSt.preBidQaMd,
      entries: [],
      mode: ASK_MODE,
      draft: "",
      running: false,
    });
  }
});

test("Wave 6 store actions: revision baseline/impact/CO draft, select/bulk-tag, and legend auto-count placement", async () => {
  const prevDocs = useDocumentsStore.getState();
  const prevSt = useAiPanelStore.getState();
  const { useSceneStore } = await import("./sceneStore.ts");
  const { useQuantityAuditStore } = await import("./quantityAuditStore.ts");
  const prevScenes = useSceneStore.getState().scenes;
  const prevQty = useQuantityAuditStore.getState().byDoc;
  try {
    reset();
    useDocumentsStore.setState({
      documents: [{ id: "doc-w6", path: null, amedPath: null, name: "rev2.pdf", pageCount: 2, currentPage: 0, schemaVersion: null }],
      activeDocId: "doc-w6",
    });
    const baseMk = {
      layerId: null,
      author: "test",
      createdAt: 1,
      strokeWidth: 2,
      strokeOpacity: 1,
      fillOpacity: 1,
      strokeColor: "#1e88e5",
      fillColor: "#1e88e5",
    };
    useSceneStore.setState({
      scenes: {
        ...prevScenes,
        "doc-w6": {
          layers: [],
          activeLayerId: null,
          selection: [],
          markups: [
            { ...baseMk, id: "mk-a", page: 0, type: "count", subject: "Duplex Outlet", x: 100, y: 100, count: 1, lineStyle: "solid" } as never,
          ],
        },
      },
    });
    assert.equal(useAiPanelStore.getState().captureRevisionBaseline("Rev 1"), true);
    assert.equal(useQuantityAuditStore.getState().ofDoc("doc-w6").length, 1);

    // Add a revision cloud intersecting mk-a and a second outlet
    useSceneStore.getState().addMarkup("doc-w6", {
      ...baseMk,
      id: "cld-asi1",
      page: 0,
      type: "rectangle",
      subject: "Addendum 1",
      x: 80,
      y: 80,
      width: 60,
      height: 60,
      lineStyle: "cloud",
    } as never);
    useSceneStore.getState().addMarkup("doc-w6", {
      ...baseMk,
      id: "mk-b",
      page: 0,
      type: "count",
      subject: "Duplex Outlet",
      x: 110,
      y: 110,
      count: 1,
      lineStyle: "solid",
    } as never);

    const report = useAiPanelStore.getState().runRevisionImpactAudit();
    assert.ok(report && report.impactedMarkups.length === 2);
    assert.equal(useAiPanelStore.getState().selectImpactedRevisionMarkups(), 2);
    assert.deepEqual(useSceneStore.getState().scenes["doc-w6"]?.selection, ["mk-a", "mk-b"]);

    useAiPanelStore.getState().draftChangeOrderInChat();
    assert.equal(useAiPanelStore.getState().activeTab, "chat");
    assert.match(useAiPanelStore.getState().draft, /Change-Order \/ Addendum Scope Impact Summary/);

    const dispatched: { name: string; params: Record<string, unknown> }[] = [];
    const tagRes = await useAiPanelStore.getState().bulkTagMarkups(
      { ids: ["mk-a", "mk-b"], assemblyId: "wall-interior-metal", status: "Approved", layerName: "Electrical" },
      async (name, params) => {
        dispatched.push({ name, params: params as Record<string, unknown> });
        if (name === "layer.create") return { ok: true, result: { id: "lay-elec" } };
        return { ok: true, result: {} };
      },
    );
    assert.equal(tagRes.updated, 2);
    assert.ok(dispatched.some((c) => c.name === "layer.create"));
    assert.ok(dispatched.some((c) => c.name === "layer.assign" && c.params.layerId === "lay-elec"));
    assert.equal(dispatched.filter((c) => c.name === "markup.modify").length, 2);

    // Legend Auto-Count hit filtering & placement
    useAiPanelStore.setState({
      legendCountQueue: [
        { key: "duplex outlet", symbolName: "Duplex Outlet", code: "E-1", discipline: "Electrical", color: "#f59e0b", sampled: true, templateSymbolId: "sym-e1" },
      ],
      legendCountHits: [
        { id: "h1", docId: "doc-w6", page: 0, score: 0.91, rotation: 0, symbolId: "sym-e1", thumbnail: null, bounds: { minX: 10, minY: 10, maxX: 20, maxY: 20 } },
        { id: "h2", docId: "doc-w6", page: 0, score: 0.72, rotation: 0, symbolId: "sym-e1", thumbnail: null, bounds: { minX: 30, minY: 30, maxX: 40, maxY: 40 } },
      ],
      legendVisionDecisions: { h2: false },
    });
    assert.equal(useAiPanelStore.getState().placeLegendAutoCountHits(), 1);
    assert.equal(useAiPanelStore.getState().legendCountHits.length, 0);
  } finally {
    useDocumentsStore.setState({ documents: prevDocs.documents, activeDocId: prevDocs.activeDocId });
    useSceneStore.setState({ scenes: prevScenes });
    useQuantityAuditStore.setState({ byDoc: prevQty });
    useAiPanelStore.setState({
      revisionImpact: prevSt.revisionImpact,
      revisionImpactMd: prevSt.revisionImpactMd,
      legendCountQueue: prevSt.legendCountQueue,
      legendCountHits: prevSt.legendCountHits,
      legendVisionDecisions: prevSt.legendVisionDecisions,
      entries: [],
      mode: ASK_MODE,
      draft: "",
      running: false,
      activeTab: prevSt.activeTab,
    });
  }
});
