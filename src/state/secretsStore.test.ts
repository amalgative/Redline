import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { useSecretsStore } from "./secretsStore.ts";
import { SECRETS_UNAVAILABLE_IN_BROWSER } from "../ipc/commands.ts";

/**
 * §H1.6 gate 5 — *"the key string never appears in a webview-reachable object."*
 *
 * ⚠ This gate was measured FALSE on 2026-07-28 and these tests are what stop it
 * regressing. The store held `provider → key`, and in the browser fallback the
 * same map was written to `localStorage` under `amalgative-secrets`, where a
 * canary read straight back.
 *
 * ⚠ The tests that matter here are the SOURCE-LEVEL ones. A store that has
 * simply been renamed still passes a behavioural test that never puts a key in
 * it — the failure is a field existing at all, and that is a property of the
 * source, not of a run.
 */

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("⚠⚠ the store exposes NO field that could hold a key value", () => {
  const s = useSecretsStore.getState();
  // Names only.
  assert.ok(Array.isArray(s.present));
  assert.equal(typeof s.loaded, "boolean");
  // The two removed members are the whole finding: `apiKeys` held every key and
  // `setAll` re-seeded it from disk on every launch.
  const keys = Object.keys(s);
  assert.ok(!keys.includes("apiKeys"), "the key map is back");
  assert.ok(!keys.includes("setAll"), "the bulk key seeder is back");
});

test("⚠⚠ NOTHING in the store's source can read a key back — there is no load path", () => {
  const text = src("./secretsStore.ts");
  // `secretSet` writes; `secretProviders` returns names. A `secretsLoad`-shaped
  // import is the regression to catch, and it is invisible at runtime because a
  // store that loads keys behaves identically until you look inside it.
  assert.ok(!/secretsLoad/.test(text), "a key-returning load path is back in the store");
  assert.match(text, /secretProviders/, "presence must still be read, or the panel goes blind");
});

test("⚠⚠ the IPC layer offers no command that RETURNS a key", () => {
  const text = src("../ipc/commands.ts");
  // ⚠ Both halves. `secretsLoad` handed the map to the webview; `secretsSave`
  // required the webview to hold the map in order to send it back. Either one
  // alone re-opens the gate.
  assert.ok(!/export async function secretsLoad/.test(text), "secretsLoad is back");
  assert.ok(!/export async function secretsSave/.test(text), "secretsSave is back");
  assert.match(text, /export async function secretSet/);
  assert.match(text, /export async function secretProviders/);
});

test("⚠⚠ no key is ever written to localStorage — that was the worst version of this", () => {
  const text = src("../ipc/commands.ts");
  // The old fallback put every key in `localStorage` under this name, readable
  // by anything running in the page. Measured, with a canary.
  assert.ok(!/amalgative-secrets/.test(text), "the localStorage secrets key is back");
});

test("⚠ Rust registers no command that returns a key either", () => {
  const text = src("../../src-tauri/src/lib.rs");
  assert.ok(!/secrets_load/.test(text), "secrets_load is registered again");
  assert.ok(!/secrets_save/.test(text), "secrets_save is registered again");
  for (const c of ["secret_set", "secret_clear", "secret_providers"]) {
    assert.ok(text.includes(c), `${c} is not registered — the write path is broken`);
  }
});

test("⚠ a browser REFUSES to store a key rather than putting it somewhere unsafe", async () => {
  // The alternative is the localStorage fallback this replaced.
  //
  // ⚠⚠ This comment used to add "there is no transport in a browser either
  // (§H1.2), so nothing is lost". That justification DIED when `browserHost.ts`
  // shipped — a page now reaches the keyless local runtimes — and the refusal
  // survives it: keys still have nowhere safe to live in a browser, which is
  // reason enough on its own. A comment restating a dead premise is how the
  // user-facing message below stayed wrong.
  await assert.rejects(() => useSecretsStore.getState().setKey("anthropic", "sk-x"), (e: Error) => {
    assert.equal(e.message, SECRETS_UNAVAILABLE_IN_BROWSER);
    return true;
  });
  assert.match(SECRETS_UNAVAILABLE_IN_BROWSER, /desktop app/);
  /**
   * ⚠⚠ **The message must not claim a browser cannot reach a provider.** It said
   * exactly that, in a settings hint, for as long as it took anyone to notice —
   * `browserHost.ts` serves the keyless local runtimes from a page.
   *
   * ⚠ This pins the FACT, not the phrasing: any wording is fine as long as it
   * does not deny reachability. A test that pinned the sentence would be the
   * same trap one layer up — an assertion outliving the reason for it.
   */
  assert.ok(!/no way to reach|no transport|cannot reach a provider/i.test(SECRETS_UNAVAILABLE_IN_BROWSER),
    "the browser hint denies reachability, which browserHost.ts made false");
});

test("⚠ refresh degrades to 'no keys' rather than REJECTING — it gates UI on mount", async () => {
  // A panel that unmounts because a config file is missing is a worse failure
  // than one that says "no key configured". (HANDOFF: a hook that throws below
  // an early return has taken this app down twice.)
  //
  // ⚠ This test began as `assert.doesNotThrow(() => void refresh())` and a
  // mutant that rethrew SURVIVED it: `doesNotThrow` on an async function passes
  // whatever the promise goes on to do. The reader is injected so the failure
  // path can actually be reached.
  useSecretsStore.setState({ present: ["stale"], loaded: false });
  await assert.doesNotReject(() =>
    useSecretsStore.getState().refresh(async () => {
      throw new Error("config dir unreadable");
    }),
  );
  const s = useSecretsStore.getState();
  assert.deepEqual(s.present, [], "a failed read must not leave stale presence");
  // ⚠ `loaded` must become true even on failure, or `has()` stays optimistic
  // for ever and every dispatch claims a key that is not there.
  assert.equal(s.loaded, true, "a failed read must still count as answered");
});

test("a successful refresh takes the names it was given", async () => {
  useSecretsStore.setState({ present: [], loaded: false });
  await useSecretsStore.getState().refresh(async () => ["anthropic", "gemini"]);
  assert.deepEqual(useSecretsStore.getState().present, ["anthropic", "gemini"]);
  assert.equal(useSecretsStore.getState().loaded, true);
});

test("⚠⚠ `has` is OPTIMISTIC before presence is known — Rust is the enforcement", async () => {
  // Before the first refresh resolves, `present` is empty. Reading that as "no
  // key" would make a dispatch in the app's first milliseconds report a missing
  // key that is sitting on disk. A false yes costs one round trip, which Rust
  // then refuses with its own message; a false no costs a wrong answer.
  useSecretsStore.setState({ present: [], loaded: false });
  assert.equal(useSecretsStore.getState().has("anthropic"), true, "must be optimistic while unknown");

  useSecretsStore.setState({ present: [], loaded: true });
  assert.equal(useSecretsStore.getState().has("anthropic"), false, "must be honest once known");

  useSecretsStore.setState({ present: ["anthropic"], loaded: true });
  assert.equal(useSecretsStore.getState().has("anthropic"), true);
  assert.equal(useSecretsStore.getState().has("openai"), false);
});

test("⚠⚠ every class the API-key row uses EXISTS in the stylesheet", () => {
  // ⚠ Found by OPENING THE PAGE, which is the only way it can be found. The
  // first version of this row used `className="row gap"` — neither class is in
  // `tokens.css`, so it rendered the Save/Remove buttons colliding with the
  // status text, and it type-checked, built, and passed all five gates.
  // Nothing checks a className.
  //
  // ⚠ Inventing one is worse here than elsewhere: `tokens.css` is byte-shared
  // with `amalgative_draft` by copy-paste (CLAUDE.md), so a new class means a
  // second commit in a second repo or a silent divergence.
  const panel = src("../ui/SettingsPanel.tsx");
  const css = src("../theme/tokens.css");

  // The API-key row, bounded by two stable landmarks rather than a line count.
  const from = panel.indexOf("<span>API key</span>");
  // ⚠ The landmark was `{sub === "MCP"` until Settings search (2026-10-03) made every tab's
  // condition `is("MCP")` and put a `tabHeading` before it. It went red at once, which is
  // this assertion doing its job: a landmark that silently stopped matching would have let
  // the scan run to the end of the file.
  const to = panel.indexOf('{tabHeading("MCP")}', from);
  assert.ok(from > 0, "the API key row moved — this scan is looking at nothing");
  assert.ok(to > from, "the end landmark moved — the scan would run past the section");
  // ⚠ COMMENTS STRIPPED FIRST. Without this the scan failed on `row, gap` — the
  // class names quoted in the comment three lines above, describing the very
  // bug this test exists for. Suspect the probe first.
  const row = panel.slice(from, to).replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

  const used = new Set<string>();
  for (const m of row.matchAll(/className="([^"]*)"/g)) {
    for (const cls of m[1].split(/\s+/)) if (cls) used.add(cls);
  }
  assert.ok(used.size >= 3, `only ${used.size} classes parsed — the scan is vacuous`);
  const missing = [...used].filter((c) => !css.includes(`.${c}`));
  assert.deepEqual(missing, [], `classes used by the API-key row that do not exist: ${missing.join(", ")}`);
});
