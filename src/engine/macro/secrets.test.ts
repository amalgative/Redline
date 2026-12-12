import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import { MacroRecorder, replayMacro, type Macro } from "./macro.ts";
import { REDACTED, anyRedactionIn, redactParams, secretsNeeded } from "./secrets.ts";

/**
 * ⚠⚠⚠ **THE DEFECT: a recorded macro is JSON on disk, and it had passwords in
 * it.** `security.set` takes an `ownerPassword`; the Action Wizard records
 * `(name, params)` pairs and `macro.finishRecording` serialises them; a user who
 * recorded "protect this drawing" got a shareable text file containing the
 * document's password in the clear, with nothing on screen saying so.
 *
 * The chosen answer is **redact on record, prompt on replay**. Both halves are
 * asserted here, and so is the property that makes them safe rather than
 * decorative: **the sentinel is never dispatched.**
 */

/* ── Fixtures ────────────────────────────────────────────────────────────── */

/** What each fixture handler actually RECEIVED. The point of most of the file. */
const seen: unknown[] = [];
let installed = false;

function ensure(): void {
  if (installed) return;
  installed = true;
  registerConductorActions();

  conductor.register({
    name: "test.secretAction",
    title: "secret fixture",
    description: "test fixture",
    kind: "effect",
    secrets: ["password", "nested.inner"],
    params: z.object({
      label: z.string(),
      password: z.string().min(1),
      optional: z.string().optional(),
      nested: z.object({ inner: z.string() }).optional(),
    }),
    handler: (p) => {
      seen.push(p);
      return { ok: true };
    },
  });

  conductor.register({
    name: "test.plainAction",
    title: "plain fixture",
    description: "test fixture",
    kind: "effect",
    params: z.object({ label: z.string() }),
    handler: (p) => {
      seen.push(p);
      return { ok: true };
    },
  });
}

function macroOf(steps: Macro["steps"]): Macro {
  return { version: 1, name: "fixture", steps };
}

/* ── Record ──────────────────────────────────────────────────────────────── */

test("⚠⚠ the recorder does NOT write a declared secret into the macro", async () => {
  ensure();
  seen.length = 0;
  const rec = new MacroRecorder();
  rec.start();
  await conductor.dispatch("test.secretAction", { label: "a", password: "hunter2" });
  const macro = rec.finish("m");

  const json = JSON.stringify(macro);
  assert.ok(!json.includes("hunter2"), `the password is in the macro: ${json}`);
  assert.equal((macro.steps[0].params as { password: string }).password, REDACTED);
  // ⚠ The step, the field and the other params all SURVIVE. A macro that
  // dropped the field would not replay, and one that dropped the step would be
  // silently shorter than what the user watched happen.
  assert.equal((macro.steps[0].params as { label: string }).label, "a");
  assert.equal(macro.steps.length, 1);
});

test("the handler still got the REAL value — redaction copies, it does not mutate", async () => {
  ensure();
  seen.length = 0;
  const rec = new MacroRecorder();
  rec.start();
  await conductor.dispatch("test.secretAction", { label: "a", password: "hunter2" });
  rec.finish("m");
  // ⚠ `rec.params` is the conductor's own parsed object, shared with the handler
  // and every other observer. Redacting in place would blank a password inside
  // a call still in flight — and the handler runs BEFORE the announce, so this
  // asserts the object was not scrubbed after the fact either.
  assert.equal((seen[0] as { password: string }).password, "hunter2");
});

test("an ABSENT optional secret stays absent — it does not gain a sentinel", async () => {
  ensure();
  const rec = new MacroRecorder();
  rec.start();
  await conductor.dispatch("test.secretAction", { label: "a", password: "p" });
  const macro = rec.finish("m");
  // ⚠ `userPassword` on the real action is optional, and omitting it means
  // "opens with no prompt". A sentinel there would turn a file that opens
  // freely into one nobody can open, and replay would ask for a password the
  // user never set.
  assert.ok(!("optional" in (macro.steps[0].params as object)));
  assert.deepEqual(secretsNeeded(0, macro.steps[0]).map((s) => s.field), ["password"]);
});

test("a nested secret path is redacted, and its siblings are not", () => {
  ensure();
  const out = redactParams("test.secretAction", {
    label: "a",
    password: "p",
    nested: { inner: "secret", outer: "kept" },
  }) as { nested: { inner: string; outer: string } };
  assert.equal(out.nested.inner, REDACTED);
  assert.equal(out.nested.outer, "kept");
});

test("an action that declares nothing is untouched", () => {
  ensure();
  const params = { label: "a" };
  assert.equal(redactParams("test.plainAction", params), params);
});

/* ── Replay ──────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ THE SENTINEL IS NEVER DISPATCHED: with nothing to ask, the step FAILS", async () => {
  ensure();
  seen.length = 0;
  const report = await replayMacro(
    macroOf([{ name: "test.secretAction", params: { label: "a", password: REDACTED } }]),
  );
  // ⚠⚠ This is the assertion the whole design turns on. `z.string().min(1)`
  // accepts "__REDACTED__" — Zod cannot tell it from a password — so a step that
  // reached `dispatch` would have encrypted a PDF with the literal placeholder:
  // a file the user cannot open, protected by a password they never chose.
  assert.deepEqual(seen, [], "the handler ran with the placeholder as the value");
  assert.equal(report.ok, false);
  assert.match(report.outcomes[0].error ?? "", /needs the password/);
  assert.match(report.outcomes[0].error ?? "", /never stores passwords/);
});

test("with a provider, the step runs with the SUPPLIED value", async () => {
  ensure();
  seen.length = 0;
  const asked: string[] = [];
  const report = await replayMacro(
    macroOf([{ name: "test.secretAction", params: { label: "a", password: REDACTED } }]),
    {
      secret: async (req) => {
        asked.push(`${req.index}:${req.action}:${req.field}`);
        return "typed-at-replay";
      },
    },
  );
  assert.equal(report.ok, true);
  assert.deepEqual(asked, ["0:test.secretAction:password"]);
  assert.equal((seen[0] as { password: string }).password, "typed-at-replay");
});

test("⚠ the supplied value is NOT written back — running twice asks twice", async () => {
  ensure();
  seen.length = 0;
  let asks = 0;
  const macro = macroOf([{ name: "test.secretAction", params: { label: "a", password: REDACTED } }]);
  const provider = { secret: async () => (asks++, "v") };
  await replayMacro(macro, provider);
  await replayMacro(macro, provider);
  assert.equal(asks, 2);
  // ⚠ And the macro itself is unchanged: a run that filled the value in would
  // leave the password sitting in the object the panel still holds, ready to be
  // written back to disk by the next save.
  assert.equal((macro.steps[0].params as { password: string }).password, REDACTED);
});

test("a provider that refuses fails the step by name, and runs nothing", async () => {
  ensure();
  seen.length = 0;
  const report = await replayMacro(
    macroOf([{ name: "test.secretAction", params: { label: "a", password: REDACTED } }]),
    { secret: async () => null },
  );
  assert.deepEqual(seen, []);
  assert.equal(report.ok, false);
  assert.match(report.outcomes[0].error ?? "", /was not given the password/);
});

test("a refused secret STOPS the run, like any other failed step", async () => {
  ensure();
  seen.length = 0;
  const report = await replayMacro(
    macroOf([
      { name: "test.secretAction", params: { label: "a", password: REDACTED } },
      { name: "test.plainAction", params: { label: "later" } },
    ]),
  );
  // ⚠ Step 2 was recorded against the state step 1 would have produced. The
  // default is to stop, and a missing password must not be the one failure that
  // quietly carries on.
  assert.equal(report.stoppedAt, 0);
  assert.deepEqual(seen, []);
});

test("continueOnError still applies — the run goes on, the secret step does not", async () => {
  ensure();
  seen.length = 0;
  const report = await replayMacro(
    macroOf([
      { name: "test.secretAction", params: { label: "a", password: REDACTED } },
      { name: "test.plainAction", params: { label: "later" } },
    ]),
    { continueOnError: true },
  );
  assert.equal(report.ran, 2);
  assert.equal(report.outcomes[0].ok, false);
  assert.equal(report.outcomes[1].ok, true);
  assert.equal((seen[0] as { label: string }).label, "later");
});

test("⚠⚠ THE CATCH-ALL: a sentinel in a field nothing declares is refused, not sent", async () => {
  ensure();
  seen.length = 0;
  // ⚠ `label` is not a secret and never was. This is the shape of a macro
  // recorded by a build that declared a field this one does not, and of one
  // hand-edited by a user who redacted a value themselves. `secretsNeeded` sees
  // nothing to ask for; the whole-object sweep is what stops it.
  const report = await replayMacro(
    macroOf([{ name: "test.secretAction", params: { label: REDACTED, password: "real" } }]),
    { secret: async () => "v" },
  );
  assert.deepEqual(seen, []);
  assert.equal(report.ok, false);
  assert.match(report.outcomes[0].error ?? "", /still contains a redacted value/);
});

test("anyRedactionIn reaches into arrays and nested objects", () => {
  assert.equal(anyRedactionIn({ a: [1, { b: REDACTED }] }), true);
  assert.equal(anyRedactionIn({ a: [1, { b: "fine" }] }), false);
  assert.equal(anyRedactionIn(REDACTED), true);
  assert.equal(anyRedactionIn(null), false);
});

/* ── The recorder's own control actions ──────────────────────────────────── */

/**
 * ⚠⚠⚠ **A DEFECT `probe-macrosecret.mjs` FOUND AND THE UNIT SUITE COULD NOT.**
 *
 * `macro.startRecording`'s handler subscribes the recorder, and `dispatch`
 * announces AFTER the handler returns — so the new subscriber received the
 * announce for the action that created it. **Every macro this app had ever
 * recorded began with `macro.startRecording`**, and replaying one left the app
 * silently in recording mode.
 *
 * ⚠ The existing macro tests call `recorder.start()` directly, so the announce
 * that causes it never happens in them. This test dispatches the ACTION, which
 * is the only way to see it — the difference between driving the seam and
 * calling the class.
 */
test("⚠⚠ a recording does not contain the action that STARTED it", async () => {
  ensure();
  const start = await conductor.dispatch("macro.startRecording", {});
  assert.equal(start.ok, true, `startRecording: ${(start as { error?: string }).error}`);
  await conductor.dispatch("test.plainAction", { label: "real work" });
  const fin = await conductor.dispatch("macro.finishRecording", { name: "m" });
  assert.equal(fin.ok, true);

  const macro = JSON.parse(((fin as { result: { macro: string } }).result).macro) as Macro;
  const names = macro.steps.map((s) => s.name);
  assert.deepEqual(
    names,
    ["test.plainAction"],
    "a macro that starts by turning recording on replays into a recording nobody asked for",
  );
});

test("⚠ nor the action that FINISHED it — which holds by an ordering, not a check", async () => {
  ensure();
  await conductor.dispatch("macro.startRecording", {});
  await conductor.dispatch("test.plainAction", { label: "x" });
  const fin = await conductor.dispatch("macro.finishRecording", { name: "m" });
  assert.equal(fin.ok, true);
  const macro = JSON.parse(((fin as { result: { macro: string } }).result).macro) as Macro;
  // ⚠ `finishRecording` unsubscribes inside its handler, so its own announce
  // lands with nobody listening. There is no guard for it — only that ordering
  // — which is exactly why it is pinned here rather than trusted.
  assert.ok(!macro.steps.some((s) => s.name.startsWith("macro.")), macro.steps.map((s) => s.name).join(", "));
});

/* ── The sweep ───────────────────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **THE GUARD THAT MATTERS MOST, because `secrets` is a manual whitelist.**
 *
 * Everything above tests the machinery. None of it fires if the NEXT action to
 * take a password simply forgets to declare one — which is exactly how this
 * defect shipped in the first place, and the same silent-whitelist shape as
 * `NEVER_AUTO`, `markupPatch` and `TIER_A` before it.
 *
 * So: sweep every registered action's JSON Schema for password-shaped field
 * names and fail on an undeclared one. ⚠ The list of shapes is deliberately
 * broad and the exemption list is empty — a false positive costs one line of
 * declaration, and the false negative costs a password in a file.
 */
test("⚠⚠⚠ SWEEP: every password-shaped param on every action is declared as a secret", () => {
  ensure();
  const SHAPES = /password|passphrase|secret|private_?key|api_?key|\btoken\b|credential/i;

  const undeclared: string[] = [];
  for (const tool of conductor.manifest()) {
    const props = (tool.inputSchema as { properties?: Record<string, { type?: unknown }> }).properties ?? {};
    const declared = new Set(conductor.secretsFor(tool.name));
    for (const [field, schema] of Object.entries(props)) {
      // ⚠⚠ **STRINGS ONLY, and this is not a convenience narrowing.** The sweep
      // found `form.setFieldProperties.password` on its first run — which is a
      // BOOLEAN, the PDF field flag that masks typing with bullets. Declaring
      // that as a secret would replace `true` with the sentinel and make every
      // recorded form-field edit refuse to replay. A secret is a value someone
      // typed; the flag saying a box hides its typing is not one.
      // ⚠ It also disposes of `maxTokens`, where "token" means an LLM token.
      if (schema?.type !== "string") continue;
      if (!SHAPES.test(field)) continue;
      if (declared.has(field)) continue;
      undeclared.push(`${tool.name}.${field}`);
    }
  }

  assert.deepEqual(
    undeclared,
    [],
    `these params look like secrets and are not declared, so the macro recorder ` +
      `would write them to disk in the clear — add them to the action's \`secrets\`: ` +
      `${undeclared.join(", ")}`,
  );
});

test("the sweep can SEE — security.set's two passwords are what it is checking", () => {
  ensure();
  // ⚠ Verified by the sweep's own subject rather than trusting it passed: an
  // empty sweep (a broken manifest, a regex that matches nothing) also reports
  // zero undeclared fields, and would go green for ever.
  const props = Object.keys(
    (conductor.manifest().find((t) => t.name === "security.set")?.inputSchema as {
      properties?: Record<string, unknown>;
    }).properties ?? {},
  );
  assert.ok(props.includes("ownerPassword") && props.includes("userPassword"));
  assert.deepEqual([...conductor.secretsFor("security.set")], ["ownerPassword", "userPassword"]);
});
