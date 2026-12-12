import { test } from "node:test";
import assert from "node:assert/strict";
import { launchExternal } from "./launchExternal.ts";

/**
 * A failed launch must be REPORTED, not swallowed.
 *
 * ## ⚠⚠ THE SHAPE THIS PINS
 *
 * The vendored `HelpDialogs` helpers are `void host.openMail(…)` — a discarded
 * promise. Against a rejecting host each returns `undefined` and produces an
 * **unhandled rejection**, while `MenuBar`'s bare `item.action()` says nothing:
 * the user clicks *Report an Issue…*, no window opens, and nothing tells them.
 *
 * ⚠ Found by the Amalgative Draft session running its 298 commands headless.
 * Draft's command line claimed *"Opening…"* — a false success; ours was silent.
 *
 * ## ⚠⚠ THE UNHANDLED-REJECTION CHECK IS THE ONE THAT MATTERS
 *
 * Asserting "notify was called" would pass for an implementation that *also*
 * leaves the rejection unhandled — `p.then(undefined, notify)` and a stray
 * `void p` beside it look identical from the notification's side. So the test
 * installs a process-level listener and asserts **nothing reached it**.
 */

async function withRejectionWatch<T>(body: () => Promise<T>): Promise<{ result: T; unhandled: unknown[] }> {
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const result = await body();
    // ⚠ Two turns of the microtask queue AND a macrotask: node reports an
    // unhandled rejection only once the tick in which it could still be handled
    // has passed. Asserting too early is how this test would pass over the bug.
    await new Promise((r) => setTimeout(r, 50));
    return { result, unhandled };
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

test("⚠⚠ a rejected launch REPORTS, and leaves no unhandled rejection", async () => {
  const said: string[] = [];
  const { unhandled } = await withRejectionWatch(async () => {
    launchExternal("your mail client", () => Promise.reject(new Error("no mail client configured")), (m) =>
      said.push(m),
    );
  });
  assert.equal(said.length, 1, `the failure was not reported (${said.length} messages)`);
  assert.match(said[0], /Could not open your mail client/, `unhelpful message: ${said[0]}`);
  assert.match(said[0], /no mail client configured/, `the REASON was dropped: ${said[0]}`);
  assert.equal(
    unhandled.length,
    0,
    `the rejection escaped as unhandled — the swallow is still there (${unhandled.length})`,
  );
});

test("⚠ THE CONTROL — a launch that succeeds says nothing at all", async () => {
  // Without this, an implementation that reported on every launch would pass
  // the test above while nagging the user each time a browser opened correctly.
  const said: string[] = [];
  const { unhandled } = await withRejectionWatch(async () => {
    launchExternal("the documentation", () => Promise.resolve(), (m) => said.push(m));
  });
  assert.deepEqual(said, [], `a successful launch reported: ${said.join(" | ")}`);
  assert.equal(unhandled.length, 0, "a resolved promise produced an unhandled rejection");
});

test("⚠ a non-Error rejection is still reported — hosts throw strings too", async () => {
  const said: string[] = [];
  await withRejectionWatch(async () => {
    launchExternal("the support page", () => Promise.reject("EPERM"), (m) => said.push(m));
  });
  assert.equal(said.length, 1, "a string rejection was swallowed");
  assert.match(said[0], /EPERM/, `the reason was lost for a non-Error: ${said[0]}`);
});
