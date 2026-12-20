import test from "node:test";
import assert from "node:assert/strict";
import {
  computeLocalRetryDelayMs,
  isRetryableLocalError,
  parseLmStudioModelsResponse,
  parseOllamaTagsResponse,
  probeLocalModels,
  trimContextForLocalModel,
} from "./localModelHealth";

test("localModelHealth trims context, computes backoff, parses tags, and probes providers", async () => {
  const trimmed = trimContextForLocalModel("A".repeat(200), 80);
  assert.ok(trimmed.includes("[trimmed for local model context]"));
  assert.ok(trimmed.length <= 120);

  assert.equal(isRetryableLocalError(503, "loading"), true);
  assert.equal(isRetryableLocalError(401, "unauthorized"), false);
  assert.equal(computeLocalRetryDelayMs(0), 600);
  assert.equal(computeLocalRetryDelayMs(2), 2400);

  assert.deepEqual(
    parseOllamaTagsResponse({ models: [{ name: "llama3.2:8b" }, { model: "qwen2.5:14b" }] }),
    ["llama3.2:8b", "qwen2.5:14b"],
  );
  assert.deepEqual(
    parseLmStudioModelsResponse({ data: [{ id: "mistral-7b-instruct" }] }),
    ["mistral-7b-instruct"],
  );

  const ok = await probeLocalModels(
    "ollama",
    "http://localhost:11434/",
    (async () => new Response(JSON.stringify({ models: [{ name: "llama3:latest" }] }), { status: 200 })) as typeof fetch,
  );
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.models, ["llama3:latest"]);
});
