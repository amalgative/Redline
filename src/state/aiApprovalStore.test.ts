import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { conductor } from "../engine/conductor/conductor.ts";
import { registerConductorActions } from "../engine/conductor/actions.ts";
import { sessionPreApproved, useAiApprovalStore } from "./aiApprovalStore.ts";

/**
 * The approval gate (§H1.3).
 *
 * ⚠ Everything testable lives in the store rather than the component, because
 * this repo has no jsdom and no React testing library — logic inside a
 * component can only be checked by scanning its source. The component tests at
 * the bottom are source scans, and they are the weaker half on purpose.
 */

let registered = false;
const ensure = () => {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
};

const reset = () => useAiApprovalStore.setState({ queue: [], sessionApproved: [] });
const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("a request queues, and approving resolves it true", async () => {
  reset();
  const s = useAiApprovalStore.getState();
  const answer = s.request({ name: "markup.draw", input: { type: "rectangle" } });
  const pending = useAiApprovalStore.getState().queue;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].name, "markup.draw");
  assert.deepEqual(pending[0].input, { type: "rectangle" });
  useAiApprovalStore.getState().approve(pending[0].id);
  assert.equal(await answer, true);
  assert.equal(useAiApprovalStore.getState().queue.length, 0, "an answered request must leave the queue");
});

test("⚠ declining resolves with a REASON, not a bare false", async () => {
  reset();
  const answer = useAiApprovalStore.getState().request({ name: "markup.draw", input: {} });
  const id = useAiApprovalStore.getState().queue[0].id;
  useAiApprovalStore.getState().decline(id);
  const result = await answer;
  // `ConfirmFn` accepts a string refusal so the transcript says what happened.
  assert.equal(typeof result, "string");
  assert.match(result as string, /declined markup\.draw/);
});

test("⚠⚠ the pending request carries the RESOLVED PARAMS and nothing else (§H1.3)", () => {
  reset();
  // "The model saying 'I'll tidy up a few strays' while dispatching
  // markup.delete with 400 ids is exactly the failure to design against."
  // There is no field for prose here, so none can be rendered by accident.
  void useAiApprovalStore.getState().request({ name: "markup.delete", input: { ids: ["a", "b"] } });
  const p = useAiApprovalStore.getState().queue[0];
  assert.deepEqual(Object.keys(p).sort(), ["id", "input", "name", "neverAuto", "resolve"].sort());
});

test("⚠ approving for the session stops the NEXT identical call from queueing", async () => {
  reset();
  const first = useAiApprovalStore.getState().request({ name: "markup.draw", input: {} });
  useAiApprovalStore.getState().approveForSession(useAiApprovalStore.getState().queue[0].id);
  assert.equal(await first, true);
  assert.deepEqual(useAiApprovalStore.getState().sessionApproved, ["markup.draw"]);

  const second = useAiApprovalStore.getState().request({ name: "markup.draw", input: { x: 1 } });
  // ⚠ Not queued at all — resolved immediately. `agent.ts` snapshots
  // `preApproved` when the host is installed, so an approval granted mid-turn
  // would otherwise not take effect until the next turn.
  assert.equal(useAiApprovalStore.getState().queue.length, 0, "it queued again despite the approval");
  assert.equal(await second, true);
});

test("⚠⚠ a NEVER_AUTO action CANNOT be approved for the session", async () => {
  ensure();
  reset();
  // §H1.3: destructive names are never auto, ever — a session pre-approval must
  // not downgrade one. Recording it silently would be worse than refusing: the
  // list would claim a standing approval the gate will never honour.
  const answer = useAiApprovalStore.getState().request({ name: "markup.delete", input: { ids: ["x"] } });
  const p = useAiApprovalStore.getState().queue[0];
  assert.equal(p.neverAuto, true, "markup.delete must be flagged");
  useAiApprovalStore.getState().approveForSession(p.id);
  // It ran this once — the click is honoured — but nothing was remembered.
  assert.equal(await answer, true);
  assert.deepEqual(useAiApprovalStore.getState().sessionApproved, [], "a destructive action was remembered");

  // And it queues again next time.
  void useAiApprovalStore.getState().request({ name: "markup.delete", input: {} });
  assert.equal(useAiApprovalStore.getState().queue.length, 1, "it did not ask again");
});

test("⚠ sessionPreApproved never leaks a NEVER_AUTO name", () => {
  ensure();
  reset();
  useAiApprovalStore.setState({ sessionApproved: ["markup.draw", "markup.delete"] });
  const set = sessionPreApproved();
  assert.ok(set.has("markup.draw"));
  assert.ok(!set.has("markup.delete"), "a destructive name reached the pre-approved set");
});

test("⚠⚠ cancelAll RESOLVES everything outstanding — an unanswered promise hangs the agent loop", async () => {
  reset();
  const a = useAiApprovalStore.getState().request({ name: "markup.draw", input: {} });
  const b = useAiApprovalStore.getState().request({ name: "markup.modify", input: {} });
  assert.equal(useAiApprovalStore.getState().queue.length, 2);
  useAiApprovalStore.getState().cancelAll();
  assert.equal(useAiApprovalStore.getState().queue.length, 0);
  // ⚠ Both must settle. A pending approval is an unresolved promise INSIDE the
  // agent loop, holding an open history batch; nothing times it out, because a
  // person may legitimately take minutes to decide.
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(typeof ra, "string");
  assert.equal(typeof rb, "string");
  assert.match(ra as string, /not run|closed/i);
});

test("⚠ answering an id twice, or an unknown id, is a no-op rather than a throw", async () => {
  reset();
  const answer = useAiApprovalStore.getState().request({ name: "markup.draw", input: {} });
  const id = useAiApprovalStore.getState().queue[0].id;
  useAiApprovalStore.getState().approve(id);
  // A double-click, or a click landing after cancelAll, must not take the app
  // down from an event handler.
  assert.doesNotThrow(() => useAiApprovalStore.getState().approve(id));
  assert.doesNotThrow(() => useAiApprovalStore.getState().decline(99999));
  assert.equal(await answer, true);
});

test("⚠ ids are unique across requests, so a stale click cannot answer the wrong one", async () => {
  reset();
  const a = useAiApprovalStore.getState().request({ name: "markup.draw", input: { n: 1 } });
  const b = useAiApprovalStore.getState().request({ name: "markup.draw", input: { n: 2 } });
  const [p1, p2] = useAiApprovalStore.getState().queue;
  assert.notEqual(p1.id, p2.id);
  useAiApprovalStore.getState().decline(p1.id);
  useAiApprovalStore.getState().approve(p2.id);
  assert.equal(typeof (await a), "string");
  assert.equal(await b, true);
});

test("⚠ every NEVER_AUTO flag matches the real gate, not a copy of the list", () => {
  ensure();
  reset();
  for (const name of ["markup.delete", "export.pdf", "flatten.apply"]) {
    void useAiApprovalStore.getState().request({ name, input: {} });
  }
  const flags = useAiApprovalStore.getState().queue.map((q) => q.neverAuto);
  assert.deepEqual(flags, [true, true, true]);
  useAiApprovalStore.getState().cancelAll();
});

// ── The component: source scans, the weaker half ─────────────────────────

test("⚠⚠ every class the approval dialog uses EXISTS in the stylesheet", () => {
  // Nothing type-checks a className: an invented one renders as an unstyled box
  // and passes all five gates. This caught `pnl-pre` before it shipped.
  const dialog = src("../ui/ai/ApprovalDialog.tsx");
  const css = src("../theme/tokens.css");
  const used = new Set<string>();
  // ⚠ Comments stripped first — the comment explaining this test names the
  // class it exists to catch, and would fail it.
  const body = dialog.replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
  for (const m of body.matchAll(/className="([^"]*)"/g)) {
    for (const c of m[1].split(/\s+/)) if (c) used.add(c);
  }
  assert.ok(used.size >= 4, `only ${used.size} classes parsed — the scan is vacuous`);
  const missing = [...used].filter((c) => !css.includes(`.${c}`));
  assert.deepEqual(missing, [], `classes that do not exist: ${missing.join(", ")}`);
});

test("⚠⚠ the dialog cannot render the model's prose — it holds no logic and no text field", () => {
  const dialog = src("../ui/ai/ApprovalDialog.tsx");
  // §H1.3's whole point. The pending request has `{name, input}`; anything
  // reaching for an assistant message here would be the regression.
  for (const forbidden of ["assistantText", "\\.text", "message"]) {
    assert.ok(
      !new RegExp(`pending${forbidden}`).test(dialog),
      `the dialog reads pending${forbidden} — it must show only the resolved params`,
    );
  }
  assert.match(dialog, /JSON\.stringify\(pending\.input/, "the resolved params must be rendered");
});

test("⚠ the dialog is mounted unconditionally, not only with a panel open", () => {
  // A dispatch can arrive from the MCP bridge or an Action Wizard macro with no
  // panel open. An approval UI that exists only while a panel is mounted is not
  // a gate — the call would be refused with "no approval UI attached" instead.
  const app = src("../ui/App.tsx");
  assert.match(app, /<ApprovalDialog \/>/, "the dialog is not rendered by App");
  // ⚠⚠ EVERY host, not just the desktop one. This used to literal-match
  // `installTauriAiHost({ confirm: request` — which passed for exactly as long
  // as there was one host. `browserHost.ts` added a second, and a regex naming
  // the first would have gone on passing while the browser build installed a
  // transport with no approval UI at all: every mutating call refused with
  // "no approval UI attached", on the build where that is hardest to notice.
  const installs = [...app.matchAll(/install(?:Tauri|Browser)AiHost\((\w+)\)/g)].map((m) => m[1]);
  assert.ok(installs.length >= 2, `every AI host must be installed here — found ${installs.length}`);
  for (const arg of installs) {
    assert.match(
      app,
      new RegExp(`const ${arg} = \\{ confirm: request`),
      `${arg} is installed as a host without a confirm — approvals would be refused, not shown`,
    );
  }
  assert.match(app, /cancelAll\(/, "teardown does not resolve outstanding approvals");
});

test("⚠ the store is registered against the REAL action registry", () => {
  ensure();
  assert.ok(conductor.has("markup.delete"), "the fixture actions must exist or these tests are vacuous");
});
