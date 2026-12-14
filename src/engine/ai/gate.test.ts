import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import { NEVER_AUTO, alwaysConfirms, gateTable, policyFor } from "./gate.ts";

/**
 * The approval gate (spec_hard §H1.3), and the two ways it fails silently.
 *
 *  1. A `NEVER_AUTO` entry naming an action that does not exist protects
 *     NOTHING — and reads as protection.
 *  2. A destructive action MISSING from the list is auto-approved.
 *
 * Neither shows up at runtime, which puts this in the same family as
 * `markupPatch`, `TIER_A` and the conductor registry itself. §H1.8 rule 3 says
 * destructive names go in as they are registered; forty-six went in before this
 * file existed, so the second test derives the list from the SOURCE rather than
 * trusting anyone to remember.
 */

let registered = false;
function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

const actionsSrc = () => {
  const dir = fileURLToPath(new URL("../conductor/actions", import.meta.url));
  return [
    readFileSync(fileURLToPath(new URL("../conductor/actions.ts", import.meta.url)), "utf8"),
    ...readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => readFileSync(`${dir}/${f}`, "utf8")),
  ].join("\n");
};

/** Each `conductor.register({...})` literal, brace-matched. */
function registerBlocks(): { name: string; body: string }[] {
  const src = actionsSrc();
  const out: { name: string; body: string }[] = [];
  const opener = /conductor\.register\(\{/g;
  let m: RegExpExecArray | null;
  while ((m = opener.exec(src))) {
    const start = m.index + m[0].length - 1;
    let depth = 0;
    let end = start;
    for (let i = start; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    const body = src.slice(start, end + 1);
    const name = /name:\s*"([^"]+)"/.exec(body)?.[1];
    if (name) out.push({ name, body });
  }
  return out;
}

test("⚠ every NEVER_AUTO entry names a REGISTERED action — a stale one protects nothing", () => {
  ensure();
  const names = new Set(conductor.list().map((a) => a.name));
  const stale = [...NEVER_AUTO].filter((n) => !names.has(n));
  assert.deepEqual(stale, [], `NEVER_AUTO names actions that do not exist: ${stale.join(", ")}`);
});

test("⚠ every action that WRITES A FILE TO A PATH is in NEVER_AUTO", () => {
  ensure();
  // Derived from the source, not from memory: an action whose handler writes to
  // a caller-supplied path can overwrite an existing file, and no undo reaches
  // it. A new one added later is caught here rather than at a customer.
  // ⚠ Follows ONE level of indirection. The per-entry `batch.*` actions call a
  // shared `runBatchAction` helper rather than writing themselves, so a body
  // scan alone missed every one of them — the first version of this test went
  // green while `batch.rotate` was ungated, and only a COUNT assertion
  // elsewhere noticed. Suspect the probe.
  // ⚠⚠ `runPrintJob(` and `spoolComposedFiles(` were added on 2026-07-31, and
  // their absence had already cost something: `print.job` and `print.batch`
  // shipped writing a temp file and SPOOLING PAPER while this test stayed
  // green, because their handlers reach the write one call deeper than the
  // names above. That is the second time this probe has been too narrow — the
  // note above records the first. **Suspect the probe.**
  const WRITES = /writeFileBytes\(|writeTextFile\(|writeBatchOutputs\(|runBatchAction\(|runPrintJob\(|spoolComposedFiles\(/;
  const missing = registerBlocks()
    .filter((b) => WRITES.test(b.body))
    .map((b) => b.name)
    .filter((n) => !NEVER_AUTO.has(n));
  assert.deepEqual(
    missing,
    [],
    `these write files to a path and would run unattended: ${missing.join(", ")}`,
  );
});

test("⚠ every action that REMOVES user content is in NEVER_AUTO", () => {
  ensure();
  const removers = conductor
    .list()
    .map((a) => a.name)
    .filter((n) => /\.(delete|replace|reorder)$/.test(n));
  assert.ok(removers.length >= 5, `only found ${removers.length} removers — the pattern has drifted`);
  const missing = removers.filter((n) => !NEVER_AUTO.has(n));
  assert.deepEqual(missing, [], `content removers not gated: ${missing.join(", ")}`);
});

test("⚠ every action that REPLACES the open document's bytes is in NEVER_AUTO", () => {
  ensure();
  // The tell is the reload sequence: `rt.pdfBytes = …` followed by a renderer
  // reload. That is off the undo stack entirely.
  const missing = registerBlocks()
    .filter((b) => /rt\.pdfBytes\s*=/.test(b.body))
    .map((b) => b.name)
    .filter((n) => !NEVER_AUTO.has(n));
  assert.deepEqual(missing, [], `these swap document bytes unattended: ${missing.join(", ")}`);
});

test("⚠ the source scan is not vacuous — it must have parsed every action", () => {
  ensure();
  // Suspect the probe: a regex that matched nothing would make all three
  // derivations above pass by finding no candidates at all.
  const parsed = registerBlocks();
  assert.equal(parsed.length, conductor.list().length, "parser missed registrations");
  assert.ok(
    parsed.some((b) => /writeFileBytes\(|writeBatchOutputs\(/.test(b.body)),
    "no direct file-writing action was found — the detection pattern has gone stale",
  );
  // ⚠ And the indirect ones, which are the majority of the file writers.
  const viaHelper = parsed.filter((b) => /runBatchAction\(/.test(b.body)).map((b) => b.name);
  assert.ok(viaHelper.length >= 5, `only ${viaHelper.length} actions write via runBatchAction`);
  for (const n of viaHelper) assert.ok(NEVER_AUTO.has(n), `${n} writes files via the helper and is ungated`);
});

test("reads are auto; writes confirm; an unknown name is DENIED, not confirmed", () => {
  ensure();
  assert.equal(policyFor("doc.list"), "auto");
  assert.equal(policyFor("markup.draw"), "confirm");
  // ⚠ deny, not confirm: a typo or a stale allow-list entry must not become a
  // prompt the user waves through.
  assert.equal(policyFor("markup.destroyEverything"), "deny");
  assert.equal(policyFor(""), "deny");
});

test("⚠ a session pre-approval CANNOT downgrade a NEVER_AUTO action", () => {
  ensure();
  const pre = new Set(["markup.draw", "markup.delete", "batch.rotate"]);
  assert.equal(policyFor("markup.draw", pre), "auto", "an ordinary mutate may be pre-approved");
  assert.equal(policyFor("markup.delete", pre), "confirm", "deleting content may not");
  assert.equal(policyFor("batch.rotate", pre), "confirm", "nor may overwriting files");
  assert.ok(alwaysConfirms("markup.delete"));
  assert.ok(!alwaysConfirms("markup.draw"));
});

test("⚠ NEVER_AUTO does not swallow harmless actions — the gate must stay usable", () => {
  ensure();
  // A gate that prompts for everything gets clicked through, which is the same
  // as no gate. These are the cheap, reversible ones and must stay automatic
  // or confirmable-once.
  for (const n of ["view.navigate", "selection.set", "tool.setActive", "markup.draw", "search.text"]) {
    assert.ok(!NEVER_AUTO.has(n), `${n} should not require confirmation every time`);
  }
  assert.equal(policyFor("search.text"), "auto", "reads never prompt");
});

test("gateTable covers every registered action exactly once", () => {
  ensure();
  const table = gateTable();
  assert.equal(table.length, conductor.list().length);
  assert.equal(new Set(table.map((r) => r.name)).size, table.length);
  for (const r of table) {
    assert.ok(["auto", "confirm", "deny"].includes(r.policy), `${r.name}: ${r.policy}`);
    assert.equal(r.policy === "auto", r.kind === "read", `${r.name} auto iff read (default policy)`);
  }
});

test("⚠ the gate covers a MAJORITY of the writing surface — not a token list", () => {
  ensure();
  const writing = conductor.list().filter((a) => a.kind !== "read");
  const gated = writing.filter((a) => NEVER_AUTO.has(a.name));
  assert.ok(
    gated.length >= 20,
    `only ${gated.length} of ${writing.length} writing actions are gated — the list looks token`,
  );
});
