import { test } from "node:test";
import assert from "node:assert/strict";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import {
  ADAPTER_FOR,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  KEYLESS_PROVIDERS,
  assertCacheable,
  baseUrlFor,
  missingKeyReason,
  modelFor,
  preflight,
  toolsFromManifest,
  type ProviderId,
} from "./gateway.ts";

/**
 * The provider-agnostic seam (`spec_hard.md` §H1.2b).
 *
 * §H1.2b is candid that six providers is "roughly 3× the gateway work" and
 * says how to keep the cost linear: three adapters, one seam, one conformance
 * suite. These tests are the seam's half of that — the shape every adapter
 * must satisfy, tested without a key, which is exactly the part that CAN be
 * tested without one.
 */

let registered = false;
const ensure = () => {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
};

const ALL: ProviderId[] = ["anthropic", "openai", "gemini", "ollama", "lmstudio", "custom"];

// ── §H1.2b: three adapters cover six providers ───────────────────────────

test("⚠ six providers map onto THREE adapters — lmstudio and custom are OpenAI-shaped", () => {
  // §H1.2b: "custom is an OpenAI-compatible endpoint, not a sixth hand-written
  // adapter — it's openai.ts pointed at baseUrl. Likewise lmstudio speaks the
  // OpenAI wire format." Six hand-written adapters is the compounding version.
  assert.equal(ADAPTER_FOR.lmstudio, "openai");
  assert.equal(ADAPTER_FOR.custom, "openai");
  assert.equal(ADAPTER_FOR.ollama, "openai");
  assert.equal(new Set(Object.values(ADAPTER_FOR)).size, 3, "there must be exactly three adapters");
});

test("every provider in the settings schema has an adapter, a default URL and a default model", () => {
  for (const p of ALL) {
    assert.ok(ADAPTER_FOR[p], `${p} has no adapter`);
    assert.ok(p in DEFAULT_BASE_URL, `${p} has no default base URL`);
    assert.ok(p in DEFAULT_MODEL, `${p} has no default model`);
  }
});

test("§H1.2 — Claude is the default provider's default model", () => {
  assert.equal(DEFAULT_MODEL.anthropic, "claude-opus-5");
});

test("⚠ the two LOCAL providers need no key, and point at localhost", () => {
  // §H1.2: "a local-first AEC tool that phones home by default is the wrong
  // product". Ollama and LM Studio must work with no key at all.
  assert.deepEqual([...KEYLESS_PROVIDERS].sort(), ["lmstudio", "ollama"]);
  assert.match(DEFAULT_BASE_URL.ollama, /^http:\/\/localhost:11434$/);
  assert.match(DEFAULT_BASE_URL.lmstudio, /^http:\/\/localhost:1234$/);
});

// ── §H1.2a rule 1: the tool list IS the manifest ─────────────────────────

test("⚠⚠ rule 1 — the tool list is conductor.manifest() verbatim, with strict:true", () => {
  ensure();
  const manifest = conductor.manifest();
  const tools = toolsFromManifest(manifest);
  assert.equal(tools.length, manifest.length, "every action must reach the model");
  for (let i = 0; i < tools.length; i++) {
    assert.equal(tools[i].name, manifest[i].name);
    assert.equal(tools[i].description, manifest[i].description);
    // ⚠ The SAME object, not a rebuilt one: a mapping here would be a second
    // source of truth for what the model can call, and §0.3's whole point is
    // that there is exactly one.
    assert.equal(tools[i].input_schema, manifest[i].inputSchema);
    assert.equal(tools[i].strict, true, "rule 1 — params validate BEFORE dispatch");
  }
});

test("⚠ every conductor action reaches the wire — 103 today, and no filtering", () => {
  ensure();
  const tools = toolsFromManifest(conductor.manifest());
  assert.ok(tools.length >= 100, `only ${tools.length} tools — something is filtering the manifest`);
  // Spot-check that the §H2 and §H7 work is visible to a model.
  const names = tools.map((t) => t.name);
  for (const n of ["version.commit", "version.checkout", "security.get", "markup.draw"]) {
    assert.ok(names.includes(n), `${n} is missing from the tool list`);
  }
});

test("the wire tool serializes — it is sent as JSON", () => {
  ensure();
  const json = JSON.stringify(toolsFromManifest(conductor.manifest()));
  assert.ok(json.length > 1000);
  assert.match(json, /"input_schema"/);
  assert.match(json, /"strict":true/);
});

// ── §H1.2a rule 3: the cache prefix must be byte-identical ───────────────

test("⚠⚠ rule 3 — a timestamp in a CACHED block is refused before the request goes out", () => {
  // "The prefix must be byte-identical between calls — no timestamp, no cursor
  // position, no Date.now() in the system prompt, or it silently never caches."
  // Silently is the problem: same answers, same latency, ~10× the input cost.
  assert.throws(
    () => assertCacheable([{ type: "text", text: "Sheet A-101, exported 2026-07-28T11:04", cache: true }]),
    /ISO timestamp/,
  );
  assert.throws(
    () => assertCacheable([{ type: "text", text: "Generated at 14:22:07 today", cache: true }]),
    /clock time/,
  );
  assert.throws(
    () => assertCacheable([{ type: "text", text: "run 1753700000000", cache: true }]),
    /epoch-milliseconds/,
  );
});

test("⚠ an UNCACHED block may contain anything — only the stable prefix is constrained", () => {
  assert.doesNotThrow(() =>
    assertCacheable([
      { type: "text", text: "Sheet index and scale…", cache: true },
      { type: "text", text: "The time is 14:22:07 and the cursor is at page 3 of 86, cursor 12" },
    ]),
  );
});

test("a genuinely stable prefix passes", () => {
  assert.doesNotThrow(() =>
    assertCacheable([
      { type: "text", text: "Document: A-101. Scale 1/4\" = 1'-0\". 412 markups.", cache: true },
    ]),
  );
});

// ── §H1.2b: an unconfigured adapter must SAY so ──────────────────────────

test("⚠⚠ §H1.2b — a provider with no key reports exactly that", () => {
  // "A provider that returns nothing looks identical to a model that had
  // nothing to say — and with six providers that failure mode is five times
  // more likely to be hit."
  for (const p of ["anthropic", "openai", "gemini", "custom"] as ProviderId[]) {
    const r = missingKeyReason(p, false);
    assert.ok(r, `${p} with no key must report a reason`);
    assert.match(r, /No API key is configured/);
    // ⚠ It must also say the app never shipped one, and name the way out.
    assert.match(r, /ships with no key/);
    assert.match(r, /Ollama or LM Studio/);
  }
});

test("⚠ a LOCAL provider is never told to configure a key — that is wrong advice", () => {
  assert.equal(missingKeyReason("ollama", false), undefined);
  assert.equal(missingKeyReason("lmstudio", false), undefined);
});

test("⚠ presence is a BOOLEAN here — this layer never sees the key (§H1.6 gate 5)", () => {
  // ⚠ This used to take the key string and decide `key.trim()` was configured.
  // It cannot any more, and that is the point: TypeScript does not hold one.
  // "Is this a real key or whitespace?" is now answered where the value lives —
  // `present_providers` in `src-tauri/src/commands/mod.rs`, which treats a blank
  // entry as absent and is tested there.
  assert.equal(missingKeyReason("anthropic", true), undefined);
  assert.ok(missingKeyReason("anthropic", false));
});

// ── Resolution ───────────────────────────────────────────────────────────

test("baseUrlFor prefers a configured override, and strips a trailing slash", () => {
  assert.equal(baseUrlFor({ provider: "anthropic", baseUrl: "" }), DEFAULT_BASE_URL.anthropic);
  assert.equal(baseUrlFor({ provider: "anthropic", baseUrl: "https://proxy.test/" }), "https://proxy.test");
  assert.equal(baseUrlFor({ provider: "ollama", baseUrl: "  " }), DEFAULT_BASE_URL.ollama);
});

test("modelFor prefers a configured model, else the provider default", () => {
  assert.equal(modelFor({ provider: "anthropic", model: "" }), "claude-opus-5");
  assert.equal(modelFor({ provider: "anthropic", model: "claude-sonnet-5" }), "claude-sonnet-5");
});

// ── preflight: reasons, not silence ──────────────────────────────────────

test("⚠ preflight REPORTS every reason rather than throwing on the first", () => {
  const r = preflight({ provider: "custom", baseUrl: "", model: "", enabled: false }, false);
  assert.equal(r.ok, false);
  // Off, no key, no base URL, no model — all four, so the panel can show them.
  assert.equal(r.reasons.length, 4, `expected four reasons, got: ${r.reasons.join(" | ")}`);
  assert.ok(r.reasons.some((x) => /turned off/.test(x)));
  assert.ok(r.reasons.some((x) => /No API key/.test(x)));
  assert.ok(r.reasons.some((x) => /needs a base URL/.test(x)));
  assert.ok(r.reasons.some((x) => /No model is set/.test(x)));
});

test("⚠ a local provider passes preflight with no key at all", () => {
  const r = preflight({ provider: "ollama", baseUrl: "", model: "", enabled: true }, false);
  assert.deepEqual(r.reasons, []);
  assert.equal(r.ok, true);
});

test("a fully configured Anthropic setup passes", () => {
  const r = preflight({ provider: "anthropic", baseUrl: "", model: "", enabled: true }, true);
  assert.equal(r.ok, true, r.reasons.join(" | "));
});

test("⚠ `custom` without a base URL cannot run — it is an endpoint of the user's choosing", () => {
  const r = preflight({ provider: "custom", baseUrl: "", model: "m", enabled: true }, true);
  assert.ok(r.reasons.some((x) => /needs a base URL/.test(x)));
});
