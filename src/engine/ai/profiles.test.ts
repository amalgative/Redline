import { test } from "node:test";
import assert from "node:assert/strict";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import {
  allProfiles,
  autoDrafter,
  docExplainer,
  isReadOnly,
  markupAuditor,
  profilePolicy,
  takeoffAssistant,
  unattendedActions,
  unknownActions,
} from "./profiles.ts";

/**
 * Agent profiles (§H1.4). "The allow-list is the profile's real definition."
 *
 * ⚠ The prompt is a wish; the allow-list is the constraint. A profile whose
 * prompt says "report, do not fix" while its allow-list contains a mutation is
 * a profile that mutates — and the prompt makes that harder to notice, not
 * easier. Every safety claim in §H1.4 is asserted here against the LIST.
 */

let registered = false;
function ensure() {
  if (!registered) {
    registerConductorActions();
    registered = true;
  }
}

test("⚠ every allow-listed name is a REGISTERED action — a typo silently removes a capability", () => {
  ensure();
  for (const p of allProfiles()) {
    assert.deepEqual(unknownActions(p), [], `${p.id} allows actions that do not exist`);
  }
});

test("⚠ Doc Explainer CANNOT DAMAGE ANYTHING — §H1.4's whole claim for it", () => {
  ensure();
  const p = docExplainer();
  assert.ok(isReadOnly(p), "Doc Explainer must be read-only");
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  const writers = [...p.allowed].filter((n) => kinds.get(n) === "mutate");
  assert.deepEqual(writers, [], `Doc Explainer can mutate: ${writers.join(", ")}`);
});

test("⚠ Markup Auditor cannot CREATE, CHANGE or DELETE a markup — an auditor that edits is not auditable", () => {
  ensure();
  const p = markupAuditor();
  for (const n of ["markup.draw", "markup.modify", "markup.delete", "measure.draw", "flag.create"]) {
    assert.ok(!p.allowed.has(n), `Markup Auditor must not allow ${n}`);
    assert.equal(profilePolicy(p, n), "deny", `${n} must be denied outright, not merely unlisted`);
  }
  assert.ok(isReadOnly(p), "selecting and navigating is the most it may do");
});

test("Auto-Drafter can draw and edit, but still cannot delete or overwrite", () => {
  ensure();
  const p = autoDrafter();
  assert.ok(p.allowed.has("markup.draw"));
  assert.ok(p.allowed.has("markup.modify"));
  assert.ok(p.allowed.has("measure.draw"));
  // ⚠ §H1.4 grants it draw/modify/layer.*, NOT removal or anything that writes
  // a file. Widening it later should be a decision, not a slip.
  for (const n of ["markup.delete", "layer.delete", "page.delete", "export.pdf", "batch.rotate", "flatten.apply"]) {
    assert.equal(profilePolicy(p, n), "deny", `Auto-Drafter must not reach ${n}`);
  }
  assert.ok(!isReadOnly(p), "it is expected to change the document");
});

test("⚠ NO profile can reach a NEVER_AUTO action unattended", () => {
  ensure();
  // The two lists are separate precisely so a profile cannot pre-approve
  // something destructive. This asserts that they compose that way.
  for (const p of allProfiles()) {
    const unattended = unattendedActions(p);
    const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
    for (const n of unattended) {
      assert.notEqual(
        kinds.get(n),
        "mutate",
        `${p.id} would run ${n} unattended, and it changes the scene`,
      );
    }
  }
});

test("⚠ what each profile can do UNATTENDED is small and enumerable", () => {
  ensure();
  // If this list ever grows large, the gate has stopped being a gate. Reads are
  // auto by definition; the interesting part is which non-reads slipped in.
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  for (const p of allProfiles()) {
    const nonReads = unattendedActions(p).filter((n) => kinds.get(n) !== "read");
    assert.ok(
      nonReads.length <= 3,
      `${p.id} runs ${nonReads.length} non-read actions unattended: ${nonReads.join(", ")}`,
    );
    for (const n of nonReads) {
      assert.ok(
        ["view.navigate", "selection.set", "selection.all"].includes(n),
        `${p.id} unattended non-read ${n} is not a view/selection helper`,
      );
    }
  }
});

test("an action outside a profile is DENIED, not merely unconfirmed", () => {
  ensure();
  const p = docExplainer();
  assert.equal(profilePolicy(p, "markup.draw"), "deny");
  assert.equal(profilePolicy(p, "not.anAction"), "deny");
  assert.equal(profilePolicy(p, "doc.list"), "auto");
});

test("⚠ Doc Explainer's prompt warns that page text can be EMPTY on a real sheet", () => {
  ensure();
  // §H1.4: on FHES much of the text is in Form XObjects and subset-encoded, so
  // a scanned or CAD-exported sheet returns little or nothing. "The profile
  // must say so rather than confidently summarising an empty string."
  const p = docExplainer();
  assert.match(p.systemPrompt, /scanned|CAD/i);
  assert.match(p.systemPrompt, /empty|no readable text/i);
});

test("⚠ Auto-Drafter's prompt requires calibration before real-world units", () => {
  ensure();
  // §H1.4: without it, "draw a 15×20 room" is meaningless.
  const p = autoDrafter();
  assert.match(p.systemPrompt, /measure\.getScale/);
  assert.match(p.systemPrompt, /canonical PDF points/);
});

test("profiles cover the four names (including takeoffAssistant) and each has a real prompt", () => {
  ensure();
  const ids = allProfiles().map((p) => p.id);
  assert.deepEqual(ids, ["docExplainer", "markupAuditor", "autoDrafter", "takeoffAssistant"]);
  for (const p of allProfiles()) {
    assert.ok(p.systemPrompt.length > 150, `${p.id}'s prompt is too thin`);
    assert.ok(p.summary.length > 20, `${p.id} has no usable summary`);
    assert.ok(p.allowed.size > 10, `${p.id} allows only ${p.allowed.size} actions`);
  }
  const ta = takeoffAssistant();
  assert.ok(ta.allowed.has("measure.draw") && ta.allowed.has("measure.setScale") && ta.allowed.has("space.create"));
  assert.equal(profilePolicy(ta, "markup.delete"), "deny");
  assert.equal(profilePolicy(ta, "export.pdf"), "deny");
  assert.match(ta.systemPrompt, /measure\.getScale/);
});

test("⚠ the read set is derived, so a new read action reaches Doc Explainer automatically", () => {
  ensure();
  // §H1.4 enumerated Doc Explainer's actions when the registry held 44. A
  // frozen list falls behind silently; deriving it from `kind === "read"` keeps
  // the profile honest as the surface grows.
  //
  // ⚠ With EXACTLY ONE exception, added when §H1.5 registered the agent itself
  // as `ai.ask` — a `read`, which this derivation would otherwise sweep into
  // the profile, letting the model call the model unattended (`read` → `auto`)
  // with the nested turn inheriting the same allow-list. The exception is
  // asserted as an exact set rather than skipped, so a SECOND unexplained
  // absence fails here instead of passing quietly.
  const reads = conductor.list().filter((a) => a.kind === "read").map((a) => a.name);
  const p = docExplainer();
  const absent = reads.filter((n) => !p.allowed.has(n));
  assert.deepEqual(absent, ["ai.ask"], "a read went missing from Doc Explainer for no stated reason");
  assert.ok(p.allowed.has("search.text"), "search is the most useful thing it can do");
});
