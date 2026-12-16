import { test } from "node:test";
import assert from "node:assert/strict";
import { colorForClient, describeState } from "./useCollabSession.ts";
import type { CollabState } from "../ipc/collabClient.ts";

/**
 * §H12 — the two pure things the session hook decides.
 *
 * ⚠ The hook itself is glue over four modules that are each tested with no
 * socket, no store and no clock; what is worth pinning here is the **sentence**
 * and the **colour**, because `tsc` cannot check a sentence and a probe reads
 * what is on screen rather than whether it is right.
 */

const S = (s: CollabState): CollabState => s;

/**
 * ⚠⚠⚠ **EVERY PHASE SAYS WHAT IS HAPPENING, INCLUDING THE ONES THAT LOOK LIKE
 * NOTHING.** `dialling` and `retrying` are indistinguishable from a hung app
 * unless they are named — and `retrying` must carry the WAIT, because a user who
 * cannot see a countdown assumes it has given up and closes the panel.
 */
test("⚠⚠⚠ every connection phase is described, and none is silent", () => {
  const said = [
    describeState(S({ phase: "idle" })),
    describeState(S({ phase: "dialling", attempt: 1 })),
    describeState(S({ phase: "dialling", attempt: 4 })),
    describeState(S({ phase: "handshaking" })),
    describeState(S({ phase: "joined", clock: 7 })),
    describeState(S({ phase: "retrying", inMs: 8000, attempt: 3 })),
    describeState(S({ phase: "refused", code: "schema_mismatch", message: "server schema 2.0.0" })),
  ];
  for (const s of said) assert.ok(s.length > 6, `a phase said almost nothing: ${JSON.stringify(s)}`);

  /* ⚠ THE CONTROL: seven phases, seven DIFFERENT sentences. A describer that
     returned one string would satisfy every assertion above. */
  assert.equal(new Set(said).size, 7, "two phases describe identically");
});

/**
 * ⚠⚠ **`retrying` CARRIES THE WAIT.** Without a number, "trying again" and
 * "hung" are the same screen. The backoff runs to 15 s, which is long enough
 * that a user will close the panel if nothing says why.
 */
test("⚠⚠ retrying says how long, and dialling says which attempt", () => {
  assert.match(describeState(S({ phase: "retrying", inMs: 8000, attempt: 3 })), /\b8s\b/);
  assert.match(describeState(S({ phase: "retrying", inMs: 15000, attempt: 9 })), /\b15s\b/);
  /* ⚠ `attempt` on a retry is the tries already MADE; the sentence names the next one —
     and never "attempt 0", which every dropped established connection used to show. */
  assert.match(describeState(S({ phase: "retrying", inMs: 8000, attempt: 3 })), /attempt 4/);
  assert.doesNotMatch(describeState(S({ phase: "retrying", inMs: 1000, attempt: 0 })), /attempt/);

  /* ⚠ The FIRST attempt does not say "attempt 1" — a counter on a first try
     reads as a retry and makes an ordinary connection look troubled. */
  assert.doesNotMatch(describeState(S({ phase: "dialling", attempt: 1 })), /attempt/);
  assert.match(describeState(S({ phase: "dialling", attempt: 4 })), /attempt 4/);

  /* Server v0.2.4 graceful drain (1001 server_shutdown) surfaces restart wording. */
  assert.equal(
    describeState(S({ phase: "retrying", inMs: 1000, attempt: 0, reason: "server_shutdown" })),
    "Server is restarting. Reconnecting in 1s.",
  );
});

/**
 * ⚠⚠⚠ **A REFUSAL IS AN ANSWER, NOT AN OUTAGE**, and the client STOPS on it.
 * So the panel must show the server's own words — a user told "connection
 * failed" retries for ever against a server that has already explained itself.
 */
test("⚠⚠⚠ a refusal shows the server's own message, not a code", () => {
  const withMsg = describeState(S({ phase: "refused", code: "schema_mismatch", message: "server schema 2.0.0" }));
  assert.match(withMsg, /server schema 2\.0\.0/, "the server's words");
  assert.match(withMsg, /refused/, "…and that it is a refusal, not a dropped connection");

  /* ⚠ A refusal with no message falls back to the code rather than to nothing —
     `ErrorSchema` makes `message` optional on our side deliberately. */
  assert.match(describeState(S({ phase: "refused", code: "seat_limit" })), /seat_limit/);
});

/**
 * ⚠⚠ **DERIVED, NOT STORED.** A colour saved in settings would be identical on
 * two machines that both took the default, and two peers sharing a colour is the
 * one thing a presence colour exists to prevent.
 */
test("⚠⚠ a peer colour is derived from the client id, and is stable", () => {
  assert.equal(colorForClient("abc"), colorForClient("abc"), "the same id gives the same colour");
  assert.notEqual(colorForClient("abc"), colorForClient("abd"), "…and a different id does not");

  /* ⚠⚠ Fixed saturation and lightness: a random hex is routinely invisible on
     one of the two themes, and a presence dot nobody can see is not one. */
  for (const id of ["a", "bb", "client-42", "redline-9f3a1c2d"]) {
    assert.match(colorForClient(id), /^hsl\(\d+ 70% 45%\)$/, id);
  }

  /* ⚠ The control on the spread: ids that differ by one character must not all
     land on one hue, or the derivation is not doing its job. */
  const hues = new Set(["c1", "c2", "c3", "c4", "c5", "c6"].map((i) => colorForClient(i)));
  assert.ok(hues.size >= 5, `six ids produced only ${hues.size} colours`);
});
