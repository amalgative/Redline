import { conductor } from "../conductor/conductor";
import { AI_NAMESPACE_PREFIX, NEVER_AUTO, isAgentAction, policyFor, type GatePolicy } from "./gate";

/**
 * Agent profiles (spec_hard §H1.4, `Feature_list.md:193`).
 *
 * ⚠ **"The allow-list is the profile's real definition."** The system prompt
 * describes intent; the allow-list is what the agent can actually do, and it is
 * the only part that constrains it. A profile whose prompt says "report, do not
 * fix" while its allow-list contains `markup.delete` is a profile that deletes.
 *
 * ⚠ Every name here must be a REGISTERED action. A typo in an allow-list does
 * not error — it silently removes a capability, or (worse, on a deny-list
 * reading) silently grants nothing. Guarded by a test, like `NEVER_AUTO`.
 */

export interface AgentProfile {
  id: string;
  name: string;
  /** Shown in the picker. */
  summary: string;
  systemPrompt: string;
  /** The real definition — exactly what this profile may dispatch. */
  allowed: ReadonlySet<string>;
  /**
   * Names this profile may run WITHOUT a per-call confirmation.
   *
   * ⚠ `NEVER_AUTO` still wins: `policyFor` checks it first, so a profile cannot
   * pre-approve deleting content or overwriting a file. That is the point of
   * the two lists being separate.
   */
  preApproved: ReadonlySet<string>;
}

/**
 * Every registered `read` — safe by construction, since a read changes nothing.
 *
 * ⚠⚠ **Except the agent's own namespace.** §H1.5 registers `ai.ask` as a `read`
 * so Action Wizard and the MCP bridge can invoke the assistant; that also puts
 * it in `conductor.list()`, where this function would sweep it into every
 * profile and `read → auto` would let a model call a model unattended, with the
 * nested turn inheriting the same allow-list. See {@link AI_NAMESPACE_PREFIX}.
 */
function allReads(): string[] {
  return conductor
    .list()
    .filter((a) => a.kind === "read" && !isAgentAction(a.name))
    .map((a) => a.name);
}

/**
 * ⚠ §H1.4 lists Doc Explainer's actions individually (`doc.*`, `page.getText`,
 * `markup.list`, `measure.list`, `scene.get`, `view.navigate`) — a list written
 * when the registry held 44 actions. It now holds far more, including
 * `search.text`, which is the single most useful thing a document assistant can
 * do. Rather than freeze the spec's enumeration, the profile is defined as
 * **every `read` plus `view.navigate`**: a superset that still cannot damage
 * anything, because that is what `read` MEANS. Generalising the rule beats
 * maintaining a list that silently falls behind the registry.
 */
export function docExplainer(): AgentProfile {
  const allowed = new Set([...allReads(), "view.navigate"]);
  return {
    id: "docExplainer",
    name: "Doc Explainer",
    summary: "Answers questions about the open document. Cannot change anything.",
    // ⚠ §H1.4's warning, in the prompt rather than the docs: page.getText is
    // only as good as the page. On a CAD-exported or scanned sheet much of the
    // text is in Form XObjects or subset-encoded and comes back empty, and a
    // confident summary of an empty string is the failure to design against.
    systemPrompt: [
      "You answer questions about the PDF the user has open. You can read the document but cannot change it.",
      "Before answering from page text, check you actually got text: on scanned or CAD-exported sheets",
      "page.getText returns little or nothing. If it does, SAY the page has no readable text layer rather",
      "than summarising an empty string — and offer search.visual, which matches by shape instead.",
      "When you name something on a sheet, call view.navigate so the user is looking at it.",
    ].join(" "),
    allowed,
    // Reads are `auto` by default anyway; view.navigate is an `effect` (it
    // changes the viewport, which the undo stack does not track) and is
    // pre-approved here because moving the user's view is the profile's job.
    preApproved: new Set(["view.navigate"]),
  };
}

export function markupAuditor(): AgentProfile {
  const allowed = new Set([...allReads(), "view.navigate", "selection.set"]);
  return {
    id: "markupAuditor",
    name: "Markup Auditor",
    summary: "Reviews the markups on a document and reports findings. Does not fix them.",
    // ⚠ "An auditor that edits is not auditable" (§H1.4). The prompt says it and
    // the allow-list enforces it — the allow-list is what actually holds.
    systemPrompt: [
      "You review the markups on the open document and REPORT what you find. You do not fix anything:",
      "your output is a findings list the user decides to act on. You may select markups so the user can",
      "see what you mean, and navigate to them, but you cannot create, change or delete any.",
      "Check measure.getScale before commenting on any measured quantity.",
    ].join(" "),
    allowed,
    preApproved: new Set(["view.navigate", "selection.set"]),
  };
}

export function autoDrafter(): AgentProfile {
  const allowed = new Set([
    ...allReads(),
    "view.navigate",
    "selection.set",
    "selection.all",
    "markup.draw",
    "markup.modify",
    "layer.create",
    "layer.update",
    "layer.assign",
    "measure.draw",
  ]);
  return {
    id: "autoDrafter",
    name: "Auto-Drafter",
    summary: "Draws and edits markups on your behalf. Confirms every change.",
    // ⚠ §H1.4: "Needs the calibration context (measure.getScale) in the prompt
    // or 'draw a 15×20 room' is meaningless."
    systemPrompt: [
      "You draw and edit markups on the open document. Coordinates are canonical PDF points, Y-up, with the",
      "origin at the CropBox — not screen pixels. ALWAYS call measure.getScale before drawing anything the",
      "user describes in real-world units: without a calibration, '15 by 20 feet' has no meaning on the page,",
      "and you must say so rather than guessing. Every change you make is confirmed by the user first.",
    ].join(" "),
    allowed,
    // ⚠ Nothing that changes the document is pre-approved. §H1.4: "confirm on
    // every mutate." Only the view/selection helpers run unattended.
    preApproved: new Set(["view.navigate", "selection.set", "selection.all"]),
  };
}

export function takeoffAssistant(): AgentProfile {
  const allowed = new Set([
    ...allReads(),
    "view.navigate",
    "selection.set",
    "selection.all",
    "measure.setScale",
    "measure.setRegionScale",
    "measure.draw",
    "space.create",
    "markup.draw",
    "markup.modify",
    "layer.create",
    "layer.assign",
    "takeoff.autoRooms",
    "takeoff.autoTrace",
    "takeoff.detectMepFittings",
    "takeoff.analyzeEarthworkSlope",
    "takeoff.analyzeStructural",
  ]);
  return {
    id: "takeoffAssistant",
    name: "Takeoff Assistant",
    summary: "Assists with calibrated takeoffs, visual counts, and spaces. Confirms every change.",
    systemPrompt: [
      "You assist estimators with construction takeoffs on the open PDF.",
      "ALWAYS call measure.getScale before proposing or drawing quantities in real-world units;",
      "if the sheet is uncalibrated or conflicts with its title-block scale, STOP and warn the user instead of guessing.",
      "Prefer deterministic tools (search.visual, measure.list, space.list, takeoff.autoTrace, takeoff.detectMepFittings, takeoff.analyzeEarthworkSlope, takeoff.analyzeStructural, takeoff.embodiedCarbon) over visual estimation,",
      "and report every quantity with its sheet, scale, and unit. Every document change is confirmed by the user first.",
    ].join(" "),
    allowed,
    // Strictly read + view/selection helpers only; every measure/space/markup mutation confirms.
    preApproved: new Set(["view.navigate", "selection.set", "selection.all"]),
  };
}

export function allProfiles(): AgentProfile[] {
  return [docExplainer(), markupAuditor(), autoDrafter(), takeoffAssistant()];
}

/**
 * The profile ids, as a literal tuple.
 *
 * ⚠ Exists so `ai.runProfile` can declare `z.enum(PROFILE_IDS)` and put the
 * real choices in the JSON Schema the model reads (§H1.8 rule 4: the schema and
 * description are its only documentation). Deriving the enum from
 * `allProfiles()` at registration time would build three profiles — and so read
 * the action registry — in the middle of populating it. A test asserts this
 * tuple and `allProfiles()` cannot drift apart.
 */
export const PROFILE_IDS = ["docExplainer", "markupAuditor", "autoDrafter", "takeoffAssistant"] as const;

/** The policy a profile applies to an action: `deny` when it is not allowed. */
export function profilePolicy(profile: AgentProfile, name: string): GatePolicy {
  if (!profile.allowed.has(name)) return "deny";
  return policyFor(name, profile.preApproved);
}

/**
 * Actions a profile can run with no confirmation at all — the honest answer to
 * "what can this thing do while I am not watching".
 */
export function unattendedActions(profile: AgentProfile): string[] {
  return [...profile.allowed].filter((n) => profilePolicy(profile, n) === "auto").sort();
}

/** True when nothing this profile can do alters the document. */
export function isReadOnly(profile: AgentProfile): boolean {
  const kinds = new Map(conductor.list().map((a) => [a.name, a.kind]));
  return [...profile.allowed].every((n) => {
    const k = kinds.get(n);
    if (k === "read") return true;
    // ⚠ These `effect`s change the VIEW, not the document — the one category
    // that is safe to allow a read-only profile. Anything else disqualifies it.
    return n === "view.navigate" || n === "selection.set" || n === "selection.all";
  });
}

/** Names in a profile that are not registered actions — must always be empty. */
export function unknownActions(profile: AgentProfile): string[] {
  const names = new Set(conductor.list().map((a) => a.name));
  return [...profile.allowed].filter((n) => !names.has(n));
}

export { AI_NAMESPACE_PREFIX, NEVER_AUTO };
