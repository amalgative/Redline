import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSER_PROVIDERS,
  browserUnsupportedReason,
  corsHint,
  drainSse,
  foldFrame,
  joinUrl,
  makeSend,
  unrecoveredTail,
} from "./browserHost.ts";
import { KEYLESS_PROVIDERS } from "./gateway.ts";
import { blockingReasons, NO_TRANSPORT_REASON, type AiEnv } from "./runtime.ts";

/* ── drainSse: the Rust vectors, verbatim ────────────────────────────────── */

/**
 * ⚠⚠ These cases are ported from `drain_sse`'s own tests in
 * `src-tauri/src/ai/mod.rs`. Two implementations of one wire format is a real
 * cost — taken because Rust cannot run in a page — and replaying its vectors is
 * what stops them drifting apart silently. If a case here is changed, check the
 * Rust still agrees; if the Rust changes, these must be re-ported.
 */

test("⚠⚠ drainSse: a frame split mid-JSON is carried over, not emitted", () => {
  // The failure this prevents: `input_json_delta` fragments TOOL ARGUMENTS
  // across events, so a half-frame parsed as an event produces plausible
  // arguments built from two different calls — on the user's document.
  let buf = 'data: {"type":"content_block_de';
  let out = drainSse(buf);
  assert.deepEqual(out.frames, [], "an incomplete frame must not be emitted");
  assert.equal(out.rest, buf, "the incomplete tail must be kept intact");

  buf = out.rest + 'lta","i":0}\n\ndata: {"type":"done"}\n\n';
  out = drainSse(buf);
  assert.deepEqual(out.frames, ['{"type":"content_block_delta","i":0}', '{"type":"done"}']);
  assert.equal(out.rest, "");
});

test("⚠ drainSse: an incomplete tail survives a drain that emitted", () => {
  const out = drainSse('data: {"a":1}\n\ndata: {"b":');
  assert.deepEqual(out.frames, ['{"a":1}']);
  assert.equal(out.rest, 'data: {"b":', "the incomplete tail must be kept intact");
});

test("⚠ drainSse: \\r\\n\\r\\n terminates, without a stray \\r on the payload", () => {
  const out = drainSse('data: {"a":1}\r\n\r\n');
  assert.deepEqual(out.frames, ['{"a":1}']);
});

test("⚠⚠ drainSse: OpenAI's [DONE] sentinel is not forwarded as data", () => {
  // Passing it on makes the adapter parse "[DONE]" as JSON and fail at the very
  // last frame — after a complete answer had already arrived.
  const out = drainSse('data: {"a":1}\n\ndata: [DONE]\n\n');
  assert.deepEqual(out.frames, ['{"a":1}'], "[DONE] must be dropped");
});

test("⚠ drainSse: event: lines and : keep-alive comments are ignored", () => {
  const out = drainSse(': keep-alive\n\nevent: ping\ndata: {"a":1}\n\n');
  assert.deepEqual(out.frames, ['{"a":1}']);
});

test("⚠ drainSse: a chunk with no terminator emits nothing and keeps everything", () => {
  const out = drainSse("data: {}");
  assert.deepEqual(out.frames, []);
  assert.equal(out.rest, "data: {}");
});

/* ── Which providers a page can serve ────────────────────────────────────── */

test("⚠⚠ the supported set IS the keyless set — not a second hand-written list", () => {
  // The rule is "no credential is involved". A hand-written list would be a
  // second answer to that question, and it would drift the day a provider is
  // added to KEYLESS_PROVIDERS.
  assert.deepEqual([...BROWSER_PROVIDERS].sort(), [...KEYLESS_PROVIDERS].sort());
});

test("⚠ keyless providers are served; key-bearing ones are refused with a reason", () => {
  for (const p of KEYLESS_PROVIDERS) {
    assert.equal(browserUnsupportedReason(p), null, `${p} needs no key and must be served`);
  }
  for (const p of ["anthropic", "openai", "gemini"] as const) {
    const reason = browserUnsupportedReason(p);
    assert.ok(reason, `${p} needs a key and must be refused in a browser`);
    assert.match(reason, /desktop app/, "the reason must name the build that does work");
  }
});

test("⚠⚠ the refusal does not send the user to Settings to type a key", () => {
  // §H1.6 gate 5 is why this cannot work, so a key is precisely the wrong thing
  // to go and add. A message implying otherwise costs a user the round trip.
  const reason = browserUnsupportedReason("anthropic");
  assert.match(reason ?? "", /will not change this/, "the reason must close off the key as a fix");
});

test("⚠⚠ a host that cannot serve the provider reports it BEFORE the run", () => {
  // The failure this prevents: the limit surfacing only as a thrown error after
  // the user pressed Run. `blockingReasons` is the thing the panel consults.
  const env: AiEnv = {
    cfg: { provider: "anthropic", baseUrl: "", model: "", enabled: true },
    hasKey: true,
    host: {
      send: async () => {
        throw new Error("must not be reached");
      },
      unsupportedReason: browserUnsupportedReason,
    },
  };
  const reasons = blockingReasons(env);
  assert.ok(
    reasons.some((r) => /desktop app/.test(r)),
    `the transport limit must be a blocking reason, got: ${JSON.stringify(reasons)}`,
  );
});

test("⚠ a host with no unsupportedReason blocks nothing — the seam is optional", () => {
  const env: AiEnv = {
    cfg: { provider: "anthropic", baseUrl: "", model: "", enabled: true },
    hasKey: true,
    host: { send: async () => ({ text: "", stopReason: "end" }) as never },
  };
  assert.deepEqual(blockingReasons(env), []);
});

test("⚠ no host at all still reports the missing transport", () => {
  const env: AiEnv = {
    cfg: { provider: "ollama", baseUrl: "", model: "", enabled: true },
    hasKey: true,
    host: null,
  };
  assert.ok(blockingReasons(env).includes(NO_TRANSPORT_REASON));
});

/* ── joinUrl ─────────────────────────────────────────────────────────────── */

test("⚠ joinUrl neither doubles nor drops the separator", () => {
  assert.equal(joinUrl("http://localhost:11434/", "/v1/chat"), "http://localhost:11434/v1/chat");
  assert.equal(joinUrl("http://localhost:11434", "v1/chat"), "http://localhost:11434/v1/chat");
  // Gemini puts a query string in the path; it must survive untouched.
  assert.equal(joinUrl("http://h", "/v1/m:stream?alt=sse"), "http://h/v1/m:stream?alt=sse");
});

/* ── The transport ───────────────────────────────────────────────────────── */

/** A `Response`-alike streaming these chunks as UTF-8 bytes. */
function streaming(chunks: string[], init: { ok?: boolean; status?: number } = {}) {
  const enc = new TextEncoder();
  let i = 0;
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    text: async () => chunks.join(""),
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length
            ? { done: false, value: enc.encode(chunks[i++]) }
            : { done: true, value: undefined },
        releaseLock: () => {},
      }),
    },
  } as unknown as Response;
}

const OLLAMA = { provider: "ollama" as const, baseUrl: "http://localhost:11434" };

test("⚠ a streamed OpenAI-wire answer is assembled and returned", async () => {
  const send = makeSend({
    fetch: async () =>
      streaming([
        'data: {"choices":[{"delta":{"content":"Sheet "},"index":0}]}\n\n',
        'data: {"choices":[{"delta":{"content":"A-101"},"index":0}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}]}\n\n',
        "data: [DONE]\n\n",
      ]),
  });
  const res = await send(
    { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
    OLLAMA,
  );
  assert.equal(res.text, "Sheet A-101");
});

test("⚠⚠ a frame split ACROSS network chunks is not lost", async () => {
  // The whole reason the buffer exists. Chunk boundaries fall wherever the
  // network puts them, including mid-JSON.
  const send = makeSend({
    fetch: async () =>
      streaming([
        'data: {"choices":[{"delta":{"content":"Sh',
        'eet A-101"},"index":0}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}]}\n\n',
      ]),
  });
  const res = await send(
    { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
    OLLAMA,
  );
  assert.equal(res.text, "Sheet A-101", "a frame split across chunks must survive");
});

test("⚠ onText is called with the WHOLE text so far, and not on keep-alives", async () => {
  const seen: string[] = [];
  const send = makeSend({
    fetch: async () =>
      streaming([
        ": keep-alive\n\n",
        'data: {"choices":[{"delta":{"content":"a"},"index":0}]}\n\n',
        'data: {"choices":[{"delta":{"content":"b"},"index":0}]}\n\n',
      ]),
  });
  await send(
    { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
    { ...OLLAMA, onText: (s) => seen.push(s) },
  );
  assert.deepEqual(seen, ["a", "ab"], "accumulated text, one call per applied frame");
});

test("⚠⚠ send REFUSES a key-bearing provider even when called headlessly", async () => {
  // A dispatch from the MCP bridge or an Action Wizard macro never runs the
  // panel's preflight, and the provider can change in Settings after install.
  const send = makeSend({
    fetch: async () => {
      throw new Error("the network must not be reached");
    },
  });
  await assert.rejects(
    () =>
      send(
        { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
        { provider: "anthropic", baseUrl: "https://api.anthropic.com" },
      ),
    /desktop app/,
  );
});

test("⚠ a non-2xx names the status and shows the body — 'model not found' is the useful part", async () => {
  const send = makeSend({
    fetch: async () => streaming(['{"error":"model \\"llama9\\" not found"}'], { ok: false, status: 404 }),
  });
  await assert.rejects(
    () =>
      send(
        { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
        OLLAMA,
      ),
    /HTTP 404.*not found/s,
  );
});

test("⚠ the request goes to the configured base URL, by POST, as JSON", async () => {
  let url = "";
  let init: RequestInit | undefined;
  const send = makeSend({
    fetch: async (u, i) => {
      url = String(u);
      init = i;
      return streaming(['data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}]}\n\n']);
    },
  });
  await send(
    { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
    { provider: "lmstudio", baseUrl: "http://localhost:1234" },
  );
  assert.match(url, /^http:\/\/localhost:1234\//, "the configured base URL must be honoured");
  assert.equal(init?.method, "POST");
  // ⚠ No authorization header: these providers take no credential, and one
  // built here would be a key in a webview-reachable object (§H1.6 gate 5).
  assert.deepEqual(init?.headers, { "content-type": "application/json" });
});

test("⚠⚠ no API key reaches this transport, by construction", async () => {
  // §H1.6 gate 5. `AiSendContext` carries no key field at all; this asserts the
  // request built from it carries no credential header either.
  let init: RequestInit | undefined;
  const send = makeSend({
    fetch: async (_u, i) => {
      init = i;
      return streaming(['data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}]}\n\n']);
    },
  });
  await send(
    { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
    OLLAMA,
  );
  const headers = JSON.stringify(init?.headers ?? {}).toLowerCase();
  for (const forbidden of ["authorization", "x-api-key", "bearer", "api-key"]) {
    assert.ok(!headers.includes(forbidden), `the browser transport sent a ${forbidden} header`);
  }
});

/* ── The failure this transport actually hits ────────────────────────────── */

test("⚠⚠ a blocked cross-origin request explains itself instead of 'Failed to fetch'", async () => {
  // Verified against LM Studio on 2026-08-19: it answers a POST but sends no
  // Access-Control-Allow-Origin and 400s the OPTIONS preflight — and a preflight
  // is compulsory, because `content-type: application/json` is not safelisted.
  // The browser surfaces that as a bare TypeError with no status and no body.
  const send = makeSend({
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  await assert.rejects(
    () =>
      send(
        { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
        { provider: "lmstudio", baseUrl: "http://localhost:1234" },
      ),
    (e: Error) => {
      assert.match(e.message, /CORS toggle/, "the LM Studio setting must be named");
      assert.match(e.message, /http:\/\/localhost:1234/, "the URL that failed must be named");
      assert.match(e.message, /carries no detail/, "the message must not imply the cause is known");
      return true;
    },
  );
});

test("⚠ the hint names the setting for the provider actually configured", () => {
  assert.match(corsHint("ollama"), /OLLAMA_ORIGINS/);
  assert.match(corsHint("lmstudio"), /CORS toggle/);
  // ⚠ Not a dead branch: a `custom` endpoint is OpenAI-compatible and may well
  // be local, so it reaches this path with no provider-specific setting to name.
  assert.doesNotMatch(corsHint("custom"), /OLLAMA_ORIGINS|CORS toggle/);
});

/**
 * ⚠⚠ THE BROWSER HALF OF THE SAME BOUNDARY — and rule 46 is why it gets its own
 * test rather than trusting the desktop one: a browser-only breakage is invisible
 * until something drives a browser, and three of them shipped here once.
 *
 * `JSON.parse` succeeds on `null`, `"str"`, `42` and `[…]`. Measured 2026-08-31:
 * every adapter throws a TypeError on the first property read of `null`. In the
 * desktop host that throw hangs the turn; here it escapes `foldFrame` into the
 * read loop. Neither is a thing a provider's frame should be able to do.
 */
test("⚠⚠ foldFrame drops a valid-JSON non-object frame instead of throwing", () => {
  const adapter = { applyStreamEvent: () => { throw new Error("an adapter must never be reached with a non-object"); } };
  for (const [name, payload] of [
    ["null", "null"],
    ["a bare string", '"hello"'],
    ["a bare number", "42"],
    ["an array", "[1,2,3]"],
  ] as const) {
    let out: boolean | undefined;
    try {
      out = foldFrame(adapter, {}, payload);
    } catch (e) {
      assert.fail(`${name}: foldFrame threw (${(e as Error).message}) instead of dropping the frame`);
    }
    assert.equal(out, false, `${name}: a non-object frame is not "applied"`);
  }
});

/** ⚠ THE CONTROL — without it the test above passes against a foldFrame that
 *  drops EVERYTHING, which would empty every browser turn while looking fixed. */
test("⚠ the control — foldFrame still applies a real object frame", () => {
  let seen = 0;
  const adapter = { applyStreamEvent: () => { seen++; } };
  assert.equal(foldFrame(adapter, {}, JSON.stringify({ type: "ping" })), true, "a real frame is applied");
  assert.equal(seen, 1, "and it actually reached the adapter");
});

/* ── A TRUNCATED STREAM MUST NOT REPORT AS FINISHED ──────────────────────── */

/**
 * ⚠⚠⚠ THE DEFECT THESE CLOSE: **A STREAM THAT DIES MID-FRAME SILENTLY SHORTENS
 * THE ANSWER AND SAYS `end_turn`.** The half-parsed payload fails `JSON.parse`,
 * `foldFrame` drops it like a keep-alive, and `finishStream` infers `end_turn`
 * from the absence of a stop reason. **A shortened answer presented as a
 * complete one** — and the only failure of its family a user cannot see, because
 * the others are loud or harmless.
 *
 * ⚠ `end_turn` was being INFERRED FROM AN ABSENCE. An adapter ends a stream with
 * a reason it was GIVEN; "the connection stopped and I never got one" is its own
 * stop reason. *(Named by Lamb Mail 24, who asked what our adapters do with a
 * stream that ends badly — a question nobody here had asked.)*
 *
 * ⚠⚠ These drive the REAL `makeSend` against the real OpenAI-wire adapter, and
 * they are the four rows of the table measured at the thirteenth session's
 * close. Two of them (`clean` and `no terminator`) are CONTROLS: they were
 * already correct and must stay correct, or this fix is a fix that breaks every
 * working turn.
 */

/** The four end-badly shapes, as bytes. */
const SAY = (t: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: t }, index: 0 }] })}`;
const STOP = `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop", index: 0 }] })}`;

async function drive(chunks: string[]) {
  const send = makeSend({ fetch: async () => streaming(chunks) });
  return await send(
    { model: "m", system: [], messages: [], tools: [], maxTokens: 16, effort: "low" },
    OLLAMA,
  );
}

test("⚠ CONTROL — a clean, terminated stream is still end_turn with the whole answer", async () => {
  const res = await drive([SAY("Hello"), "\n\n", SAY(" world"), "\n\n", STOP, "\n\n"]);
  assert.equal(res.text, "Hello world");
  assert.equal(res.stopReason, "end_turn", "an ordinary turn must not be called truncated");
  assert.equal(res.message, undefined);
});

test("⚠⚠ CONTROL — a final frame with NO terminator is recovered, not called truncated", async () => {
  // Already handled: the flush re-drains with a synthesised terminator, because
  // the last frame is the one carrying the stop reason. This asserts the fix
  // above did not turn that recovery into a false alarm.
  const res = await drive([SAY("Hello"), "\n\n", SAY(" world"), "\n\n", STOP]);
  assert.equal(res.text, "Hello world", "the unterminated final frame must still be recovered");
  assert.equal(res.stopReason, "end_turn");
  assert.equal(res.message, undefined, "a recovered frame is not a truncation");
});

test("⚠⚠⚠ a stream closed MID-FRAME reports error, not end_turn — and carries the bytes", async () => {
  const res = await drive([SAY("Hello"), "\n\n", 'data: {"choices":[{"delta":{"conte']);
  assert.equal(
    res.stopReason,
    "error",
    "a stream cut mid-frame reported end_turn: a shortened answer presented as a complete one",
  );
  assert.equal(res.text, "Hello", "the text that DID arrive must survive — the user keeps what was said");
  assert.match(res.message ?? "", /INCOMPLETE/, "the message must say the answer is short, not merely that something failed");
  assert.match(
    res.message ?? "",
    /\{\\"choices\\":\[\{\\"delta\\":\{\\"conte/,
    "the OFFENDING BYTES must be in the message — a count says something went wrong, the bytes say what",
  );
});

test("⚠⚠⚠ a stream closed mid-LINE (before `data:` completes) reports error too", async () => {
  const res = await drive([SAY("Hello"), "\n\n", "da"]);
  assert.equal(res.stopReason, "error", "two bytes of an unfinished `data:` line is still a lost frame");
  assert.equal(res.text, "Hello");
  assert.match(res.message ?? "", /"da"/, "the two bytes are the whole diagnosis and must be quoted");
});

test("⚠⚠ a truncated tool call is NOT dispatched — the arguments are half of one", async () => {
  // `input_json_delta` fragments tool arguments across events (§H1.2a rule 6),
  // so a call assembled from a truncated stream is a plausible-looking object
  // built from half its arguments — run against the user's document.
  const open = `data: ${JSON.stringify({
    choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "markup__draw", arguments: '{"type":"cl' } }] }, index: 0 }],
  })}`;
  const res = await drive([open, "\n\n", 'data: {"choices":[{"delta":{"tool_ca']);
  assert.equal(res.stopReason, "error");
  assert.deepEqual(res.toolCalls, [], "a tool call from a truncated stream must never reach the conductor");
});

/* ── unrecoveredTail: what counts as a lost frame, and what does not ─────── */

test("⚠ unrecoveredTail: nothing left, or only whitespace, is not a truncation", () => {
  assert.equal(unrecoveredTail(""), null);
  assert.equal(unrecoveredTail("\n"), null);
});

test("⚠ unrecoveredTail: a complete `data:` line lacking only its blank line is recoverable", () => {
  assert.equal(unrecoveredTail('data: {"a":1}'), null, "the flush recovers this one — it is not lost");
});

test("⚠⚠ unrecoveredTail: a `data:` payload cut mid-JSON IS a truncation", () => {
  assert.equal(unrecoveredTail('data: {"a":'), 'data: {"a":');
});

test("⚠⚠ unrecoveredTail: a line too short to be a field yet IS a truncation", () => {
  assert.equal(unrecoveredTail("da"), "da");
  assert.equal(unrecoveredTail("data"), "data", "`data` with no colon is a `data:` that never finished");
});

/**
 * ⚠⚠⚠ THE FALSE-POSITIVE CONTROLS, AND THEY ARE THE REASON THIS FUNCTION IS
 * NARROW. "The tail lacks a terminator" would match all of these, and every one
 * is a COMPLETE line a server may legitimately leave unterminated at a clean
 * close. A guard that fired on them would report every ordinary turn against
 * such a server as an incomplete answer — a pattern that matches too much, which
 * is indistinguishable from a true positive from inside the tool.
 */
test("⚠⚠ unrecoveredTail: [DONE], keep-alive comments and event: lines are NOT truncations", () => {
  assert.equal(unrecoveredTail("data: [DONE]"), null, "OpenAI's terminator is a complete line");
  assert.equal(unrecoveredTail(": keep-alive"), null, "a comment carries no content to lose");
  assert.equal(unrecoveredTail("event: ping"), null, "a field line with a separator is complete");
  assert.equal(unrecoveredTail("data:"), null, "an empty data line is a keep-alive");
});

test("⚠ unrecoveredTail: one broken line among sound ones still reports, and returns the WHOLE tail", () => {
  const tail = 'event: ping\ndata: {"a":1}\ndata: {"b"';
  assert.equal(unrecoveredTail(tail), tail, "the whole incomplete event is the diagnosis, not the last line");
});

test("⚠ unrecoveredTail: a \\r\\n tail is judged on the line, not on the stray \\r", () => {
  assert.equal(unrecoveredTail('data: {"a":1}\r'), null);
});

/**
 * ⚠⚠⚠ THE FALSE POSITIVE THAT MATTERS MOST, AND THE ONLY CONTROL THAT CATCHES
 * IT END TO END. A server that terminates with `data: [DONE]` and never sends a
 * `finish_reason` is well-behaved and complete — and it defeats BOTH halves of
 * the trigger at once: no finish reason arrived, and the tail lacks a
 * terminator. An over-matching `unrecoveredTail` reports every one of its turns
 * as an incomplete answer.
 *
 * ⚠ Found by mutation, not by reading: the "final frame, NO terminator" control
 * above survived a classifier that called EVERY unterminated tail a truncation,
 * because its last frame carries a stop reason and the adapter's conjunction
 * suppressed the alarm. A control is only as strong as what its fixture happens
 * to contain.
 */
test("⚠⚠ a stream ending at `data: [DONE]` with NO finish_reason is not called truncated", async () => {
  const res = await drive([SAY("Hello"), "\n\n", SAY(" world"), "\n\n", "data: [DONE]"]);
  assert.equal(res.text, "Hello world");
  assert.equal(
    res.stopReason,
    "end_turn",
    "a complete answer from a server that sends [DONE] and no finish_reason was reported as truncated",
  );
  assert.equal(res.message, undefined);
});
