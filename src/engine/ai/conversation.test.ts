import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_HISTORY_TURNS, aiRunProfile, type AiEnv, type AiHost } from "./runtime.ts";
import type { ChatRequest, ChatResponse } from "./gateway.ts";

/**
 * Multi-turn conversation (§H1.5).
 *
 * ⚠ Every send used to be an independent turn: `RunProfileParams` took a single
 * `prompt`, so the assistant answered each question having been told nothing
 * about the last one. `history` is that gap closed.
 *
 * ⚠ The history is TEXT, not the provider's block shape — see `HistoryTurn`.
 * The assistant sees what it SAID, not what it DID.
 */

/**
 * Capture the request the runtime builds, and answer immediately.
 *
 * ⚠ The env is INJECTED rather than installed globally. `aiRunProfile` takes it
 * as an argument precisely so a test does not have to turn the feature on in
 * settings and pretend a key exists — `blockingReasons` would otherwise refuse
 * the run before any request was built, which is what it is for.
 */
function captureHost(): { seen: ChatRequest[]; env: AiEnv } {
  const seen: ChatRequest[] = [];
  const host: AiHost = {
    send: async (req): Promise<ChatResponse> => {
      seen.push(req);
      return { text: "ok", toolCalls: [], stopReason: "end_turn" };
    },
    confirm: async () => true,
  };
  return {
    seen,
    env: {
      cfg: { provider: "anthropic", baseUrl: "", model: "m", enabled: true },
      hasKey: true,
      host,
    },
  };
}

test("⚠⚠ history precedes the prompt, in order — the whole meaning of a conversation", async () => {
  // A provider given them the other way round answers the OLDEST question with
  // the newest context.
  const { seen, env } = captureHost();
  await aiRunProfile(
    {
      profile: "docExplainer",
      prompt: "and the second floor?",
      history: [
        { role: "user", text: "how many doors on level 1?" },
        { role: "assistant", text: "Fourteen." },
      ],
    },
    env,
  );
  const msgs = seen[0].messages;
  assert.equal(msgs.length, 3);
  assert.deepEqual(
    msgs.map((m) => [m.role, (m.content[0] as { text: string }).text]),
    [
      ["user", "how many doors on level 1?"],
      ["assistant", "Fourteen."],
      ["user", "and the second floor?"],
    ],
  );
});

test("⚠ no history is EXACTLY what it was before — one user message", async () => {
  // The change has to be additive: a caller that passes nothing must get the
  // same request the single-prompt version built.
  const { seen, env } = captureHost();
  await aiRunProfile({ profile: "docExplainer", prompt: "hello" }, env);
  assert.equal(seen[0].messages.length, 1);
  assert.equal(seen[0].messages[0].role, "user");
});

test("⚠ an EMPTY assistant turn is dropped, not sent as a blank message", async () => {
  // A turn that only ran tools, or was cancelled before it spoke, leaves an
  // empty string. Some providers reject an empty content block outright, and
  // none of them gain anything from one.
  const { seen, env } = captureHost();
  await aiRunProfile(
    {
      profile: "docExplainer",
      prompt: "next",
      history: [
        { role: "user", text: "draw it" },
        { role: "assistant", text: "   " },
      ],
    },
    env,
  );
  assert.equal(seen[0].messages.length, 2, "the blank assistant turn was sent");
});

test("⚠ the cap is a real number the panel and the action agree on", () => {
  // The action REFUSES more than this rather than truncating — silently
  // dropping the oldest turns would make a long conversation lose its beginning
  // with nothing on screen to say why. The panel trims to the same constant.
  assert.ok(MAX_HISTORY_TURNS >= 2 && Number.isInteger(MAX_HISTORY_TURNS));
});
