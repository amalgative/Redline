/**
 * Coupling (12) — `planroomProtocol.ts` against the servers' `packages/protocol/src/planroom.ts`,
 * read at `origin/main` exactly as `huddleDrift.test.ts` reads coupling (11) (and
 * `collabProtocolDrift.test.ts` the envelope — read that file's header for why the working
 * copy is the wrong thing to compare against).
 *
 * ⚠⚠ **FIELD SETS, LISTS AND RULES, not only the version stamp** — bumping a stamp is a hand
 * discipline, and drift is exactly the failure of that discipline:
 * - every enumeration is IDENTICAL, order included (LOCK_MODES' order IS the tighten rule);
 * - the action table is identical — it decides what the panel offers each role;
 * - the two lock rules (`mayWriteMarkups`, `lockModeAllowed`) have the server's bodies —
 *   a panel that believes a whole-document lock is writable offers tools the server refuses;
 * - every field this client SENDS is one the server declares (its requests are `.strict()`);
 * - every field this client READS is one the server sends.
 *
 * ⚠ The servers repo owns the shapes (PLANROOM.md §5.3), so a failure here is a job in THIS
 * repo — after the change there has been merged and pushed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ZodObject, ZodRawShape } from "zod";
import * as P from "./planroomProtocol.ts";
import { devDir, siblingRepo } from "../engine/testing/devDir.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const MIRROR_PATH = "packages/protocol/src/planroom.ts";
/* The spellings `collabProtocolDrift.test.ts` searches (and asserts its copies agree on). */
const SERVER_NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"] as const;
const SIBLING_ROOT = siblingRepo(devDir(resolve(ROOT, "..")), SERVER_NAMES);
const SIBLING = SIBLING_ROOT !== null && existsSync(join(SIBLING_ROOT, "packages/protocol/src/messages.ts")) ? SIBLING_ROOT : undefined;

function serversPlanroom(): { text: string; from: string } | null {
  if (!SIBLING) return null;
  try {
    const text = execFileSync("git", ["-C", SIBLING, "show", `origin/main:${MIRROR_PATH}`], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024,
    });
    if (text.trim()) return { text, from: "origin/main" };
  } catch {
    /* Not on origin/main (or not fetched) — fall through to the working copy, and SAY so. */
  }
  const onDisk = join(SIBLING, MIRROR_PATH);
  return existsSync(onDisk) ? { text: readFileSync(onDisk, "utf8"), from: "the WORKING COPY (origin/main had no planroom.ts)" } : null;
}

const SOURCE = serversPlanroom();
const ABSENT = SOURCE === null;
/** Source with `//` and block comments removed — a comment must never count as a field. */
const CODE = SOURCE ? SOURCE.text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1") : "";

/** The string literals of `export const NAME = [ … ] as const;`, in order. */
function list(name: string): string[] {
  const m = new RegExp(`export const ${name} = \\[([\\s\\S]*?)\\] as const;`).exec(CODE);
  assert.ok(m, `the servers' ${name} was not found (${SOURCE!.from}) — renamed, or the pattern has gone blind`);
  return [...m![1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
}

/** The body of `export const NAME = z …` up to its first `.strict();` / `.passthrough();`. */
function body(name: string): string {
  const start = CODE.indexOf(`export const ${name} = z`);
  assert.ok(start >= 0, `the servers' ${name} was not found (${SOURCE!.from})`);
  const end = CODE.slice(start).search(/\.(strict|passthrough)\(\);/);
  assert.ok(end > 0, `could not find the end of the servers' ${name}`);
  return CODE.slice(start, start + end);
}

/**
 * A boolean function's statements, whitespace removed — `function NAME(…): boolean { BODY }`.
 * ⚠ Anchored on `): boolean {`, not the first `{`: a parameter TYPE can hold braces.
 */
function fnBody(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `function ${name} was not found`);
  const sig = src.indexOf("): boolean {", start);
  assert.ok(sig > start, `function ${name} is not declared \`): boolean {\``);
  const open = sig + "): boolean ".length;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open + 1, i).replace(/\s+/g, "");
  }
  assert.fail(`function ${name} never closes`);
}

const declares = (text: string, field: string): boolean => new RegExp(`(^|[\\s{(,])${field}:`, "m").test(text);
const keysOf = (s: ZodObject<ZodRawShape>): string[] => Object.keys(s.shape);
const OURS = readFileSync(join(HERE, "planroomProtocol.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("⚠ the mirror is compared against something real — a scan of nothing passes everything", { skip: ABSENT }, () => {
  assert.ok(SOURCE!.text.length > 5000, `read only ${SOURCE!.text.length} chars from ${SOURCE!.from}`);
  assert.match(SOURCE!.text, /export const PLANROOM_SCHEMA_VERSION/);
  assert.equal(declares(body("JoinPlanroomRequestSchema"), "zzznotafield"), false, "the field matcher matches a name that is not there");
  /* The function-body reader must return something, or two empty strings compare equal. */
  assert.ok(fnBody(CODE, "mayWriteMarkups").length > 40, "the servers' mayWriteMarkups read as (nearly) empty");
});

test("⚠⚠ (12) every enumeration is identical, ORDER included", { skip: ABSENT }, () => {
  const pairs: [string, readonly string[]][] = [
    ["PLANROOM_STATES", P.PLANROOM_STATES],
    ["PLANROOM_INVITE_ROLES", P.PLANROOM_INVITE_ROLES],
    ["PLANROOM_ROLES", P.PLANROOM_ROLES],
    ["PLANROOM_MODES", P.PLANROOM_MODES],
    ["LOCK_MODES", P.LOCK_MODES],
    ["PLANROOM_JOIN_REFUSALS", P.PLANROOM_JOIN_REFUSALS],
  ];
  for (const [name, ours] of pairs) {
    assert.deepEqual([...ours], list(name), `${name} has drifted from the servers' (${SOURCE!.from}) — the change belongs THERE first`);
  }
});

test("⚠⚠ (12) the action table is identical — it decides what the panel offers each role", { skip: ABSENT }, () => {
  const m = /export const PLANROOM_ACTIONS = \{([\s\S]*?)\} as const/.exec(CODE);
  assert.ok(m, "the servers' PLANROOM_ACTIONS was not found");
  const theirs = Object.fromEntries([...m![1]!.matchAll(/(\w+):\s*"(\w+)"/g)].map((x) => [x[1]!, x[2]!]));
  assert.ok(Object.keys(theirs).length >= 15, `only ${Object.keys(theirs).length} actions parsed — the pattern has gone blind`);
  assert.deepEqual({ ...P.PLANROOM_ACTIONS }, theirs);
});

test("⚠⚠ (12) the lock rules are the server's, statement for statement", { skip: ABSENT }, () => {
  /* ⚠ A panel that believes a whole-document lock leaves the host writable offers tools the
     server refuses; one that believes a check-out may LOOSEN the setting offers a mode the
     server answers 409. Bodies compared with whitespace removed. */
  for (const fn of ["mayWriteMarkups", "lockModeAllowed"]) {
    assert.equal(fnBody(OURS, fn), fnBody(CODE, fn), `${fn} differs from the servers' (${SOURCE!.from})`);
  }
});

test("(12) the version stamp, the id patterns and the limits agree", { skip: ABSENT }, () => {
  assert.match(CODE, new RegExp(`export const PLANROOM_SCHEMA_VERSION = "${P.PLANROOM_SCHEMA_VERSION.replace(/\./g, "\\.")}";`));
  assert.ok(CODE.includes(`export const PLANROOM_ID_RE = ${P.PLANROOM_ID_RE.toString()};`), "the Plan Room id pattern differs");
  assert.ok(CODE.includes(`export const FILE_ID_RE = ${P.FILE_ID_RE.toString()};`), "the file id pattern differs");
  assert.ok(CODE.includes(`regex(${P.MARKUP_SET_ID_RE.toString()}`), "the markup set id pattern differs");
  for (const [name, value] of [["MAX_FOLDER_DEPTH", P.MAX_FOLDER_DEPTH], ["DEFAULT_STALE_DAYS", P.DEFAULT_STALE_DAYS], ["MAX_PLANROOM_RETENTION_DAYS", P.MAX_PLANROOM_RETENTION_DAYS]] as const) {
    assert.match(CODE, new RegExp(`export const ${name} = ${value};`), `${name} differs`);
  }
  /* The name rule a dialog applies before sending — the server's own segment pattern. */
  const seg = /const SEGMENT_RE = (\/.+\/);/.exec(CODE);
  assert.ok(seg, "the servers' SEGMENT_RE was not found");
  assert.ok(OURS.includes(`const SEGMENT_RE = ${seg![1]};`), "the folder/file name segment rule differs");
});

test("⚠⚠⚠ (12) every field this client SENDS is one the server declares — its requests are strict", { skip: ABSENT }, () => {
  const sent: [string, ZodObject<ZodRawShape>][] = [
    ["CreatePlanroomRequestSchema", P.CreatePlanroomRequestSchema],
    ["JoinPlanroomRequestSchema", P.JoinPlanroomRequestSchema],
    ["CreateFolderRequestSchema", P.CreateFolderRequestSchema],
    ["MoveFolderRequestSchema", P.MoveFolderRequestSchema],
    ["DeleteFolderRequestSchema", P.DeleteFolderRequestSchema],
    ["FilePatchRequestSchema", P.FilePatchRequestSchema],
    ["CheckoutRequestSchema", P.CheckoutRequestSchema],
    ["BreakCheckoutRequestSchema", P.BreakCheckoutRequestSchema],
    ["PlanroomInviteRequestSchema", P.PlanroomInviteRequestSchema],
    ["PlanroomInviteRemoveSchema", P.PlanroomInviteRemoveSchema],
    ["PlanroomModeRequestSchema", P.PlanroomModeRequestSchema],
    ["PlanroomSettingsRequestSchema", P.PlanroomSettingsRequestSchema],
    ["CreateShareRequestSchema", P.CreateShareRequestSchema],
    ["RevokeShareRequestSchema", P.RevokeShareRequestSchema],
    ["StartHuddleRequestSchema", P.StartHuddleRequestSchema],
  ];
  for (const [name, schema] of sent) {
    const missing = keysOf(schema).filter((k) => !declares(body(name), k));
    assert.deepEqual(missing, [], `we send ${name} fields the server does not declare — every such request is REFUSED`);
  }
});

test("⚠⚠ (12) every field this client READS is one the server sends", { skip: ABSENT }, () => {
  const read: [string, ZodObject<ZodRawShape>][] = [
    ["CreatePlanroomResponseSchema", P.CreatePlanroomResponseSchema],
    ["StoredAtSchema", P.StoredAtSchema],
    ["JoinPlanroomResponseSchema", P.JoinPlanroomResponseSchema],
    ["CheckoutSummarySchema", P.CheckoutSummarySchema],
    ["PlanroomFileSummarySchema", P.PlanroomFileSummarySchema],
    ["PlanroomSummarySchema", P.PlanroomSummarySchema],
    ["PlanroomVersionSummarySchema", P.PlanroomVersionSummarySchema],
    ["MarkupSetSummarySchema", P.MarkupSetSummarySchema],
  ];
  for (const [name, schema] of read) {
    const missing = keysOf(schema).filter((k) => !declares(body(name), k));
    assert.deepEqual(missing, [], `we read ${name} fields the server never sends`);
  }
});

/* ── this file's own logic — runs without the sibling ─────────────────────── */

test("the panel's gate: Manage does all but the four host actions; Markup may check out and in", () => {
  const hostOnly = ["grantManage", "settings", "breakCheckOut", "delete"];
  for (const a of Object.keys(P.PLANROOM_ACTIONS) as P.PlanroomAction[]) {
    assert.equal(P.mayTakePlanroom("manage", a), !hostOnly.includes(a), a);
    assert.equal(P.mayTakePlanroom("host", a), true, a);
  }
  assert.equal(P.mayTakePlanroom("markup", "checkOut"), true);
  assert.equal(P.mayTakePlanroom("markup", "addFile"), false);
  assert.equal(P.mayTakePlanroom("view", "checkOut"), false);
});

test("⚠⚠ a whole-document lock refuses even the host; a drawing lock refuses nobody with Markup", () => {
  const doc = { holder: "sam@x", mode: "document" as const };
  assert.equal(P.mayWriteMarkups("host", "ann@x", doc), false, "the host writes around a whole-document lock");
  assert.equal(P.mayWriteMarkups("markup", "sam@x", doc), true, "the holder is locked out of their own file");
  assert.equal(P.mayWriteMarkups("markup", "bo@x", { holder: "sam@x", mode: "drawing" }), true);
  assert.equal(P.mayWriteMarkups("view", "bo@x", null), false);
  assert.equal(P.lockModeAllowed("document", "drawing"), false, "a check-out loosened the Plan Room's setting");
  assert.equal(P.lockModeAllowed("drawing", "document"), true);
});

test("folder paths are refused, never normalised — two spellings of one folder is two folders", () => {
  for (const ok of ["/", "/A", "/Architectural/Level 2"]) assert.equal(P.isFolderPath(ok), true, ok);
  for (const bad of ["", "A", "/A/", "//A", "/A/../B", "/A\\B", "/ A", "/A/."]) assert.equal(P.isFolderPath(bad), false, bad);
  assert.equal(P.isWithinFolder("/AB", "/A"), false, "a bare startsWith");
  assert.equal(P.isWithinFolder("/A/B", "/A"), true);
  assert.equal(P.parentFolder("/A/B"), "/A");
  assert.equal(P.parentFolder("/A"), "/");
  assert.equal(P.parentFolder("/"), null);
});

test("what this client sends is strict; what it reads is lenient", () => {
  assert.equal(P.JoinPlanroomRequestSchema.safeParse({ code: "c", identity: "a", surprise: 1 }).success, false);
  assert.equal(P.CreatePlanroomRequestSchema.safeParse({ title: "t", identity: "a", openRole: "manage" }).success, false,
    "open mode must never hand out Manage");
  const file = { fileId: "f-abcdefghijkl", folder: "/", name: "A-101.pdf", position: 0, currentVersion: 3, pdfHash: "a".repeat(64), bytes: 10, checkout: null, later: 1 };
  assert.equal(P.PlanroomFileSummarySchema.safeParse(file).success, true);
  /* But an unknown LOCK MODE is not something this UI can describe — it is refused. */
  assert.equal(P.PlanroomFileSummarySchema.safeParse({ ...file, checkout: { holder: "s", since: 1, mode: "page", stale: false } }).success, false);
});
