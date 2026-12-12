import { test } from "node:test";
import assert from "node:assert/strict";
import { conductor } from "./conductor.ts";
import { registerConductorActions } from "./actions.ts";
import { NEVER_AUTO, alwaysConfirms } from "../ai/gate.ts";

/**
 * The `id.*` action surface — `spec_hard.md` §H6.3 Phase 2.
 *
 * ## ⚠⚠⚠ WHAT THIS FILE IS ACTUALLY GUARDING
 *
 * Not "the four actions exist". The interesting property is the **absence** of
 * two others: `id_import` and `id_generate` are real, working Tauri commands
 * reachable from the Signatures panel, and they are deliberately NOT conductor
 * actions, because both take a passphrase and an action's params do not stay in
 * the call — they are announced on the conductor's event, cross the MCP bridge
 * as tool arguments, and `macro.finishRecording` writes them into a JSON macro
 * that lands on disk.
 *
 * ⚠⚠ **An absence is invisible.** Nothing goes red when somebody registers
 * `id.import` next year "for completeness"; the manifest simply gets one entry
 * longer. That is the same silent-whitelist shape as `NEVER_AUTO` itself, so it
 * is asserted rather than left in a comment.
 */

let registered = false;
function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

const names = () => conductor.list().map((a) => a.name);

test("the secret-free id actions are registered", () => {
  ensure();
  const all = names();
  for (const n of ["id.list", "id.export", "id.trust", "id.untrust", "id.delete"]) {
    assert.ok(all.includes(n), `${n} missing from ${all.length} actions`);
  }
});

/**
 * ⚠⚠ **EVERY VERB THAT CHANGES TRUST HAS A COUNTERPART.** `id.trust` shipped
 * without `id.untrust` and the store was one-way: a certificate accepted by
 * mistake could only be removed by deleting a folder by hand. A security
 * decision you cannot reverse is worse than one you cannot make.
 *
 * ⚠ Asserted as a PAIR rather than as one more name in the list above, so the
 * next verb that widens trust has an obvious place to be asked the question.
 */
test("⚠⚠ trust and untrust exist as a PAIR, and both always confirm", () => {
  ensure();
  const all = names();
  for (const n of ["id.trust", "id.untrust"]) {
    assert.ok(all.includes(n), `${n} is missing`);
    assert.ok(NEVER_AUTO.has(n), `${n} must be in NEVER_AUTO — it answers a security question`);
    assert.ok(alwaysConfirms(n), `${n} must always confirm`);
  }
});

test("⚠⚠ id.import and id.generate are NOT actions — a passphrase must not enter the params", () => {
  ensure();
  const all = names();
  for (const n of ["id.import", "id.generate"]) {
    assert.ok(
      !all.includes(n),
      `${n} was registered. Its passphrase would be announced on the conductor's event, ` +
        `sent across the MCP bridge as a tool argument, and written verbatim into any macro ` +
        `recorded while it ran. If this action is genuinely wanted, the passphrase has to stop ` +
        `being a param first — see ids/mod.rs §0.2.`,
    );
  }
});

test("⚠ id.list and id.export are `read` — a certificate is public by definition", () => {
  ensure();
  for (const n of ["id.list", "id.export"]) {
    assert.equal(conductor.list().find((a) => a.name === n)?.kind, "read", n);
  }
});

test("⚠ id.trust and id.delete are `effect` — they write the store, and ⌘Z does not reach it", () => {
  ensure();
  for (const n of ["id.trust", "id.delete"]) {
    assert.equal(conductor.list().find((a) => a.name === n)?.kind, "effect", n);
  }
});

/**
 * ⚠⚠ `effect` already defaults to `confirm`, so this is not about the default —
 * it is the CEILING. Without a `NEVER_AUTO` entry, one "don't ask again" makes
 * an action automatic for the rest of the session.
 */
test("⚠⚠ deleting a key and trusting a certificate can never be auto-approved", () => {
  ensure();
  for (const n of ["id.delete", "id.trust", "id.untrust"]) {
    assert.ok(NEVER_AUTO.has(n), `${n} must be in NEVER_AUTO`);
    assert.ok(alwaysConfirms(n), `${n} must always confirm`);
  }
});

/**
 * ⚠⚠ **THIS TEST INVERTED ON 2026-09-08 (rule 17), and the inversion is the
 * record.** It used to assert that `id.list` said *"signing is not built"* —
 * true, and the right thing to tell a planning client that would otherwise
 * plan "list an ID, then sign with it" and find the second step missing.
 *
 * Signing shipped, so that sentence became a lie and this test failed by
 * design. What replaces it is the SAME job for the new situation: signing
 * exists, is NOT reachable as an action, and a client must be told where it
 * lives instead of discovering the gap.
 */
test("⚠⚠ no id action offers to sign, and id.list says where signing actually lives", () => {
  ensure();
  const ids = conductor.list().filter((a) => a.name.startsWith("id."));
  assert.ok(ids.length >= 4, "the sweep found nothing");
  for (const a of ids) {
    // ⚠ No action may present ITSELF as the way to sign — signing needs a
    // passphrase, which is why it is not an action at all.
    assert.ok(
      !/\bsigns the\b|\bwill sign\b|\buse this to sign\b/i.test(a.description),
      `${a.name}'s description offers to sign, and no action can`,
    );
  }
  const list = ids.find((a) => a.name === "id.list");
  assert.ok(
    /signatures panel/i.test(list?.description ?? "") && /not an action/i.test(list?.description ?? ""),
    "id.list must say signing is done from the Signatures panel and is deliberately not an action",
  );
});

/**
 * ## ⚠⚠⚠ THE GENERAL VERSION, AND IT ALREADY HAS ONE FAILURE PINNED
 *
 * The reasoning above is not specific to digital IDs: **no** action's params
 * should carry a secret, because every param takes the same three routes off
 * this machine. So the guard is written over the whole manifest.
 *
 * ⚠⚠ **`security.set` FAILS IT, and it is pinned rather than fixed** — rule 17.
 * It takes `ownerPassword` (required) and `userPassword`, and
 * `engine/macro/macro.ts` performs no redaction of any kind: record a macro
 * while protecting a drawing and the document password is written into the
 * macro JSON in the clear, ready to be saved, mailed or committed. That is a
 * real defect and it predates this file.
 *
 * ✅ **THE DIRECTION IS SETTLED (owner, 2026-09-08): redact on record, PROMPT
 * on replay.** It was a decision rather than a patch because a redacted macro
 * cannot replay, and the three ways out are not equivalent — refusing to record
 * the step loses batch protection entirely, and a secret REFERENCE adds a
 * concept users have to learn. Prompting keeps the macro useful and keeps the
 * file safe to mail.
 * ⚠ **Still unbuilt**: replay has no way to ask the user anything, which is the
 * actual work. So the pin STAYS until it does — and when it goes, this test
 * fails saying the pin is stale, which is how the pin is meant to end.
 *
 * ⚠ Pinned by NAME, not by count: the day `security.set` is fixed, this test
 * goes red saying the exception is stale, and the day a SECOND action takes a
 * passphrase it goes red naming that one.
 */
const PASSWORD_PARAM = /pass(word|phrase)|secret|privatekey|\bpin\b/i;
const PINNED_FAILURE = "security.set";

interface Param {
  name: string;
  /** The JSON-Schema `type`, when the field declares a single one. */
  type: string | undefined;
}

function paramNames(schema: unknown, out: Param[] = []): Param[] {
  if (!schema || typeof schema !== "object") return out;
  const s = schema as Record<string, unknown>;
  const props = s.properties;
  if (props && typeof props === "object") {
    for (const [k, v] of Object.entries(props as Record<string, unknown>)) {
      const t = (v as Record<string, unknown> | null)?.type;
      out.push({ name: k, type: typeof t === "string" ? t : undefined });
      paramNames(v, out);
    }
  }
  for (const key of ["items", "additionalProperties"]) paramNames(s[key], out);
  for (const key of ["anyOf", "oneOf", "allOf"]) {
    const arr = s[key];
    if (Array.isArray(arr)) for (const v of arr) paramNames(v, out);
  }
  return out;
}

/**
 * ⚠⚠ **The TYPE is part of the question, and the first run of this guard proved
 * it.** `form.setFieldProperties` was flagged for a param called `password` —
 * which is `z.boolean()`, the PDF text-field Password FLAG (Ff bit 14). It says
 * "mask this field's input", carries nothing, and excluding it by name would
 * have been an exception that also hid the next real one called `password`.
 *
 * ⚠ A secret is a STRING. A boolean or a number named after one is a setting.
 */
const carriesSecret = (p: Param) => PASSWORD_PARAM.test(p.name) && p.type === "string";

test("⚠ the param sweep actually reads schemas — a blind walker would pass this vacuously", () => {
  ensure();
  const set = conductor.manifest().find((t) => t.name === "security.set");
  assert.ok(set, "security.set is not registered — this pin needs revisiting");
  const found = paramNames(set.inputSchema);
  assert.ok(
    found.some((p) => p.name === "ownerPassword" && p.type === "string"),
    "the walker did not find a field it is known to contain, with its type",
  );
  // A nested object too, so the recursion is exercised rather than assumed.
  assert.ok(found.some((p) => p.name === "print"), "the walker did not descend into `allow`");
});

test("⚠⚠ the type test is not vacuous — a BOOLEAN named `password` must not count", () => {
  ensure();
  const form = conductor.manifest().find((t) => t.name === "form.setFieldProperties");
  assert.ok(form, "form.setFieldProperties is not registered — this check needs revisiting");
  const flag = paramNames(form.inputSchema).find((p) => p.name === "password");
  assert.ok(flag, "the PDF Password FLAG is gone; pick another boolean or delete this test");
  assert.equal(flag.type, "boolean", "it stopped being a flag — if it is now a secret, that is a defect");
  assert.equal(carriesSecret(flag), false);
});

test("⚠⚠ no action takes a secret as a param, except the one pinned failure", () => {
  ensure();
  const offenders = conductor
    .manifest()
    .filter((t) => paramNames(t.inputSchema).some(carriesSecret))
    .map((t) => t.name)
    .sort();

  assert.deepEqual(
    offenders,
    [PINNED_FAILURE],
    offenders.includes(PINNED_FAILURE)
      ? `a NEW action takes a secret as a param: ${offenders.filter((n) => n !== PINNED_FAILURE).join(", ")}. ` +
          `Params are announced, bridged to MCP, and written into recorded macros in the clear.`
      : `${PINNED_FAILURE} no longer takes a password — delete this pin and the paragraph above it.`,
  );
});
