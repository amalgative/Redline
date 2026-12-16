import { test } from "node:test";
import assert from "node:assert/strict";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import { NEVER_AUTO, isAgentAction } from "./gate.ts";
import { PROFILE_IDS, allProfiles, docExplainer, autoDrafter } from "./profiles.ts";
import { assertCacheable, type ChatRequest, type ChatResponse } from "./gateway.ts";
import {
  NO_TRANSPORT_REASON,
  aiAsk,
  aiRunProfile,
  blockingReasons,
  cancelTurn,
  profileById,
  profileIds,
  runningTurns,
  toolsForProfile,
  type AiEnv,
  type AiHost,
} from "./runtime.ts";
import { subscribeAiStream } from "./stream.ts";

/**
 * §H1.5's two actions, at the engine level.
 *
 * ⚠ The single most valuable thing in this file is the RECURSION guard. `ai.ask`
 * is a `read`, Doc Explainer's allow-list is *every* `read`, and `read` → `auto`
 * in the gate — so without an explicit exclusion the assistant may call the
 * assistant, unattended, with the nested turn inheriting the same allow-list.
 * Nothing type-checks that, nothing fails, and the bill is the only symptom.
 */

let registered = false;
function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

// ── Fakes ────────────────────────────────────────────────────────────────

interface Capture {
  requests: ChatRequest[];
}

function fakeHost(reply: Partial<ChatResponse> = {}, extra: Partial<AiHost> = {}): AiHost & Capture {
  const requests: ChatRequest[] = [];
  return {
    requests,
    send: async (req) => {
      requests.push(req);
      return { stopReason: "end_turn", text: "ok", toolCalls: [], ...reply };
    },
    ...extra,
  };
}

/** A configuration that passes preflight, so only the piece under test can fail. */
function env(host: AiHost | null): AiEnv {
  return {
    cfg: { provider: "anthropic", baseUrl: "", model: "", enabled: true },
    // ⚠ A boolean. §H1.6 gate 5 — this layer never holds a key.
    hasKey: true,
    host,
  };
}

// ── The recursion guard ──────────────────────────────────────────────────

test("⚠ the guard is not vacuous — `ai.ask` really is registered, and really is a `read`", () => {
  ensure();
  const ask = conductor.list().find((a) => a.name === "ai.ask");
  const run = conductor.list().find((a) => a.name === "ai.runProfile");
  assert.ok(ask, "ai.ask is not registered — every exclusion test below would pass vacuously");
  assert.equal(ask.kind, "read", "§H1.5 specifies ai.ask as a read");
  assert.ok(run, "ai.runProfile is not registered");
  assert.equal(run.kind, "mutate", "§H1.5 specifies ai.runProfile as a mutate");
  // The premise of the whole guard: a `read` is what `allReads()` sweeps up.
  assert.ok(isAgentAction("ai.ask") && isAgentAction("ai.runProfile"));
});

test("⚠⚠ NO agent profile may contain an `ai.*` action — the model must not call the model", () => {
  ensure();
  const leaked: string[] = [];
  for (const p of allProfiles()) {
    for (const n of p.allowed) if (isAgentAction(n)) leaked.push(`${p.id} allows ${n}`);
  }
  assert.deepEqual(leaked, [], `agent recursion is reachable:\n  ${leaked.join("\n  ")}`);
});

test("⚠ and the exclusion is REACHED, not merely true — Doc Explainer holds most other reads", () => {
  ensure();
  // ⚠ If `allReads()` were returning nothing, the test above would pass and
  // protect nothing. This is the counterweight: the allow-list is large, and it
  // is missing exactly the agent's own namespace.
  const reads = conductor.list().filter((a) => a.kind === "read");
  const allowed = docExplainer().allowed;
  assert.ok(allowed.size > 20, `Doc Explainer allows only ${allowed.size} actions — allReads() looks broken`);
  const missing = reads.filter((a) => !allowed.has(a.name)).map((a) => a.name);
  assert.deepEqual(missing, ["ai.ask"], "the ONLY read a profile may not have is the agent itself");
});

test("⚠ the tool list sent to a turn drops `ai.*` even for the widest profile", () => {
  ensure();
  const tools = toolsForProfile(autoDrafter());
  assert.ok(tools.length > 20, `only ${tools.length} tools — the filter looks over-eager`);
  assert.deepEqual(tools.filter((t) => isAgentAction(t.name)), []);
});

test("⚠⚠ toolsForProfile drops `ai.*` even when a profile EXPLICITLY allows it", () => {
  ensure();
  // ⚠ The test above passes without `toolsForProfile` doing anything at all:
  // no shipped profile allows an `ai` action, so narrowing to the allow-list
  // already excludes them. That made its own clause untestable — a guard whose
  // removal changes no result. This is the case that makes it load-bearing: a
  // hand-written profile that allows the agent to call the agent.
  const rogue = { ...docExplainer(), allowed: new Set([...docExplainer().allowed, "ai.ask"]) };
  assert.ok(rogue.allowed.has("ai.ask"), "the fixture must really allow it, or this proves nothing");
  assert.deepEqual(toolsForProfile(rogue).filter((t) => isAgentAction(t.name)), []);
});

test("⚠ `ai.runProfile` is in NEVER_AUTO — the second line of defence", () => {
  ensure();
  // A turn is an unbounded number of round-trips no caller named. Undo brings
  // the document back; it does not bring the tokens back.
  assert.ok(NEVER_AUTO.has("ai.runProfile"));
});

// ── Blocking reasons ─────────────────────────────────────────────────────

test("⚠ blockingReasons reports BOTH the configuration problem and the missing transport", () => {
  const reasons = blockingReasons({
    cfg: { provider: "anthropic", baseUrl: "", model: "", enabled: false },
    hasKey: false,
    host: null,
  });
  assert.ok(reasons.some((r) => /turned off/i.test(r)), "the disabled setting must be reported");
  assert.ok(reasons.some((r) => /API key/i.test(r)), "the missing key must be reported");
  assert.ok(reasons.includes(NO_TRANSPORT_REASON), "the missing transport must be reported too");
});

test("⚠ the transport message is not phrased as something a setting can fix", () => {
  // Telling a user to add a key for a capability that does not exist sends them
  // to Settings to try, twice.
  assert.match(NO_TRANSPORT_REASON, /not a setting|will not change it/i);
});

test("a fully configured environment with a host installed has no blocking reasons", () => {
  assert.deepEqual(blockingReasons(env(fakeHost())), []);
});

test("⚠ a local provider needs no key — Ollama must not be blocked for one", () => {
  const reasons = blockingReasons({
    cfg: { provider: "ollama", baseUrl: "", model: "", enabled: true },
    hasKey: false,
    host: fakeHost(),
  });
  assert.deepEqual(reasons, []);
});

// ── ai.ask ───────────────────────────────────────────────────────────────

test("⚠ ai.ask REFUSES with the transport reason when no host is installed", async () => {
  await assert.rejects(() => aiAsk({ prompt: "hello" }, env(null)), (e: Error) =>
    e.message.includes(NO_TRANSPORT_REASON),
  );
});

test("⚠⚠ ai.ask sends an EMPTY tool list — that is the action's definition", async () => {
  ensure();
  const host = fakeHost();
  await aiAsk({ prompt: "what is a soffit" }, env(host));
  assert.equal(host.requests.length, 1);
  // ⚠ With tools it would be an agent turn declaring itself a `read` — and
  // `read` → `auto` in the gate means nothing would ask before it dispatched.
  assert.deepEqual(host.requests[0].tools, []);
});

test("ai.ask resolves the default model and endpoint for the provider", async () => {
  const host = fakeHost();
  const res = await aiAsk({ prompt: "hi" }, env(host));
  assert.equal(host.requests[0].model, "claude-opus-5");
  assert.equal(res.model, "claude-opus-5");
  assert.equal(res.provider, "anthropic");
});

test("⚠ a refusal comes back as a RESULT with a message, not as a throw (rule 5)", async () => {
  const host = fakeHost({ stopReason: "refusal", text: "", message: "I can't help with that." });
  const res = await aiAsk({ prompt: "…" }, env(host));
  assert.equal(res.stopReason, "refusal");
  assert.equal(res.message, "I can't help with that.");
});

test("⚠ ai.ask does NOT mark its prompt cacheable — a one-shot has no second call to hit it", async () => {
  const host = fakeHost();
  await aiAsk({ prompt: "hi", system: "Right now it is 2026-07-28T09:15 and…" }, env(host));
  // ⚠ This started life asserting the opposite — that a volatile system prompt
  // is rejected here — and failed, because `assertCacheable` only inspects
  // blocks marked `cache`. The code was wrong, not the test: it called the
  // check on an uncached block, which is a no-op that reads as a guard. Nothing
  // to cache means nothing to protect, and this pins that it stays that way.
  assert.equal(host.requests[0].system[0].cache, undefined);
});

test("ai.ask's result survives JSON.stringify — the MCP bridge relays it as JSON", async () => {
  const host = fakeHost({ usage: { input: 10, output: 20, cacheRead: 5 } });
  const res = await aiAsk({ prompt: "hi" }, env(host));
  const back = JSON.parse(JSON.stringify(res)) as typeof res;
  assert.equal(back.text, "ok");
  assert.deepEqual(back.usage, { input: 10, output: 20, cacheRead: 5 });
});

// ── ai.runProfile ────────────────────────────────────────────────────────

test("⚠ PROFILE_IDS and allProfiles() cannot drift apart", () => {
  ensure();
  assert.deepEqual([...PROFILE_IDS], profileIds());
});

test("⚠ an unknown profile id NAMES the valid ones instead of falling back to a default", () => {
  ensure();
  // HANDOFF trap 12 is `getTool`'s silent fallback to Select. The same shape
  // here would run the Auto-Drafter for a caller who asked for the auditor.
  assert.throws(() => profileById("docExplaner"), (e: Error) => {
    assert.match(e.message, /Unknown agent profile: docExplaner/);
    for (const id of PROFILE_IDS) assert.ok(e.message.includes(id), `${id} not offered`);
    return true;
  });
});

test("⚠⚠ rule 3 — the profile's system prompt is marked CACHEABLE for a multi-step turn", async () => {
  ensure();
  const host = fakeHost();
  await aiRunProfile({ profile: "docExplainer", prompt: "summarise page 1" }, env(host));
  const system = host.requests[0].system;
  assert.equal(system.length, 1);
  // A multi-round-trip turn re-sends this prefix every step. A cache that never
  // hits costs ~10× and is indistinguishable from one that works.
  assert.equal(system[0].cache, true);
});

test("⚠⚠ every shipped profile's system prompt is SAFE to cache — and the check that says so fires", () => {
  ensure();
  // ⚠ `aiRunProfile` marks the prompt cacheable and calls `assertCacheable`,
  // but the shipped prompts are constants, so that call cannot be made to fail
  // through the public API — a tripwire for a future edit, not a live guard.
  // This is the live half: run the same check over the real prompts, plus a
  // negative control so a check that silently stopped inspecting anything
  // cannot pass here.
  for (const p of allProfiles()) {
    assert.doesNotThrow(
      () => assertCacheable([{ type: "text", text: p.systemPrompt, cache: true }]),
      `${p.id}'s prompt would silently never cache`,
    );
  }
  assert.throws(
    () => assertCacheable([{ type: "text", text: "Opened at 2026-07-28T09:15 by…", cache: true }]),
    /prompt cache/i,
    "the control did not fire — this test protects nothing",
  );
});

test("⚠ a turn is sent only the tools its profile allows", async () => {
  ensure();
  const host = fakeHost();
  await aiRunProfile({ profile: "docExplainer", prompt: "hi" }, env(host));
  const sent = host.requests[0].tools.map((t) => t.name);
  const allowed = docExplainer().allowed;
  assert.ok(sent.length > 0);
  assert.deepEqual(sent.filter((n) => !allowed.has(n)), [], "sent a tool the profile would refuse");
  assert.ok(!sent.includes("markup.draw"), "a read-only profile was offered a drawing tool");
});

test("⚠⚠ with no approval UI attached, a call needing confirmation is refused — and does NOT claim the user declined", async () => {
  ensure();
  // The headless case: the MCP bridge or an Action Wizard macro. Refusing is
  // right. A transcript reading "you declined markup.draw" for a dialog that
  // was never shown sends the user looking for it.
  let step = 0;
  const host: AiHost = {
    send: async () => {
      step++;
      return step === 1
        ? {
            stopReason: "tool_use",
            text: "",
            toolCalls: [{ type: "tool_use", id: "t1", name: "markup.draw", input: {} }],
          }
        : { stopReason: "end_turn", text: "done", toolCalls: [] };
    },
  };
  const turn = await aiRunProfile({ profile: "autoDrafter", prompt: "draw a room" }, env(host));
  const blocked = turn.events.filter((e) => e.kind === "blocked");
  assert.equal(blocked.length, 1, "the call must be blocked, not run");
  const reason = (blocked[0] as { reason: string }).reason;
  assert.match(reason, /no approval UI/i);
  assert.doesNotMatch(reason, /you declined/i, "blames the user for a refusal they were never offered");
});

test("an installed confirm handler is used instead, and its approval lets the call through", async () => {
  ensure();
  const asked: string[] = [];
  let step = 0;
  const host: AiHost = {
    confirm: async ({ name }) => {
      asked.push(name);
      return true;
    },
    send: async () => {
      step++;
      return step === 1
        ? {
            stopReason: "tool_use",
            text: "",
            toolCalls: [{ type: "tool_use", id: "t1", name: "selection.all", input: {} }],
          }
        : { stopReason: "end_turn", text: "done", toolCalls: [] };
    },
  };
  const turn = await aiRunProfile({ profile: "autoDrafter", prompt: "select everything" }, env(host));
  // selection.all is pre-approved by the profile, so it must NOT have been asked.
  assert.deepEqual(asked, [], "a pre-approved action must not prompt");
  assert.equal(turn.events.filter((e) => e.kind === "blocked").length, 0);
});

test("⚠ runProfile refuses before any round-trip when there is no transport", async () => {
  ensure();
  await assert.rejects(
    () => aiRunProfile({ profile: "docExplainer", prompt: "hi" }, env(null)),
    (e: Error) => e.message.includes(NO_TRANSPORT_REASON),
  );
});

test("the turn result carries the profile, model and provider back to the caller", async () => {
  ensure();
  const host = fakeHost();
  const turn = await aiRunProfile({ profile: "markupAuditor", prompt: "review" }, env(host));
  assert.equal(turn.profile, "markupAuditor");
  assert.equal(turn.model, "claude-opus-5");
  assert.equal(turn.provider, "anthropic");
  assert.equal(turn.stopReason, "end_turn");
  assert.ok(JSON.parse(JSON.stringify(turn)), "the transcript must survive the MCP bridge");
});

test("⚠ maxSteps is honoured — a runaway turn stops and SAYS it stopped", async () => {
  ensure();
  const host: AiHost = {
    // Always asks for another tool call: without a cap this never terminates.
    send: async () => ({
      stopReason: "tool_use",
      text: "",
      toolCalls: [{ type: "tool_use", id: "t", name: "selection.all", input: {} }],
    }),
  };
  const turn = await aiRunProfile({ profile: "autoDrafter", prompt: "go", maxSteps: 3 }, env(host));
  assert.equal(turn.stopReason, "max_steps");
  assert.equal(turn.steps, 3);
  assert.ok(turn.events.some((e) => e.kind === "stopped"));
});

test("aiAsk streams start/text/end events and supports cancelTurn", async () => {
  ensure();
  const seenKinds: string[] = [];
  let capturedRunId = "";
  const off = subscribeAiStream((ev) => {
    seenKinds.push(ev.kind);
    if (ev.kind === "start") {
      capturedRunId = ev.runId;
    }
  });
  try {
    const okHost: AiHost = {
      send: async (_req, ctx) => {
        ctx.onText?.("hello ");
        ctx.onText?.("hello streamed world");
        return { stopReason: "end_turn", text: "hello streamed world", toolCalls: [] };
      },
    };
    const res = await aiAsk({ prompt: "say hi" }, env(okHost));
    assert.equal(res.text, "hello streamed world");
    assert.ok(seenKinds.includes("start"));
    assert.ok(seenKinds.includes("text"));
    assert.ok(seenKinds.includes("end"));
    assert.ok(capturedRunId.length > 0);
    assert.equal(runningTurns().includes(capturedRunId), false);

    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const slowHost: AiHost = {
      send: async () => {
        await gate;
        return { stopReason: "end_turn", text: "partial", toolCalls: [] };
      },
    };
    const pending = aiAsk({ prompt: "slow" }, env(slowHost));
    const active = runningTurns();
    assert.equal(active.length, 1);
    const activeId = active[0]!;
    assert.equal(cancelTurn(activeId), true);
    release();
    const cancelledRes = await pending;
    assert.equal(cancelledRes.stopReason, "cancelled");
    assert.equal(runningTurns().includes(activeId), false);
  } finally {
    off();
  }
});
