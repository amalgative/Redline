/**
 * Coupling (11) — `huddleProtocol.ts` against the servers' `packages/protocol/src/huddle.ts`,
 * read at `origin/main` exactly as `collabProtocolDrift.test.ts` reads the envelope (read
 * that file's header for why the working copy is the wrong thing to compare against).
 *
 * ⚠⚠ **FIELD SETS AND LISTS, not only the version stamp.** The servers' own
 * `vendorDrift.test.ts` records a coupling that drifted while both sides read the same
 * version: bumping a stamp is a hand discipline, and drift is exactly the failure of that
 * discipline. So the stamp is checked, but the gate is:
 * - every enumeration is IDENTICAL, order included — an unknown state or role is not
 *   something this UI can render;
 * - the action table is identical — it decides what the UI offers each role;
 * - every field this client SENDS is one the server declares (its request schemas are
 *   `.strict()`: an undeclared field is a refused request, not an ignored one);
 * - every field this client READS is one the server sends.
 *
 * The servers repo owns the shapes, so a failure here is a job in THIS repo — after the
 * change there has been merged and pushed.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ZodObject, ZodRawShape } from "zod";
import * as H from "./huddleProtocol.ts";
import { devDir, siblingRepo } from "../engine/testing/devDir.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const MIRROR_PATH = "packages/protocol/src/huddle.ts";
/* The spellings `collabProtocolDrift.test.ts` searches — ⚠ the repo was renamed on GitHub
   to `amalgative_servers` (2026-09-23); the Mac's checkout keeps its directory name. */
const SERVER_NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"] as const;
const SIBLING_ROOT = siblingRepo(devDir(resolve(ROOT, "..")), SERVER_NAMES);
const SIBLING = SIBLING_ROOT !== null && existsSync(join(SIBLING_ROOT, "packages/protocol/src/messages.ts")) ? SIBLING_ROOT : undefined;

function serversHuddle(): { text: string; from: string } | null {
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
  return existsSync(onDisk) ? { text: readFileSync(onDisk, "utf8"), from: "the WORKING COPY (origin/main had no huddle.ts)" } : null;
}

const SOURCE = serversHuddle();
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

const declares = (text: string, field: string): boolean => new RegExp(`(^|[\\s{(,])${field}:`, "m").test(text);
const keysOf = (s: ZodObject<ZodRawShape>): string[] => Object.keys(s.shape);

test("⚠ the mirror is compared against something real — a scan of nothing passes everything", { skip: ABSENT }, () => {
  assert.ok(SOURCE!.text.length > 5000, `read only ${SOURCE!.text.length} chars from ${SOURCE!.from}`);
  assert.match(SOURCE!.text, /export const HUDDLE_SCHEMA_VERSION/);
  /* The field matcher must not match everything. */
  assert.equal(declares(body("JoinHuddleRequestSchema"), "zzznotafield"), false, "the field matcher matches a name that is not there");
});

test("⚠⚠ (11) every enumeration is identical, ORDER included", { skip: ABSENT }, () => {
  const pairs: [string, readonly string[]][] = [
    ["HUDDLE_STATES", H.HUDDLE_STATES],
    ["HUDDLE_INVITE_ROLES", H.HUDDLE_INVITE_ROLES],
    ["HUDDLE_ROLES", H.HUDDLE_ROLES],
    ["DOCUMENT_STATUSES", H.DOCUMENT_STATUSES],
    ["HUDDLE_MODES", H.HUDDLE_MODES],
    ["JOIN_REFUSALS", H.JOIN_REFUSALS],
    ["HUDDLE_ARTIFACT_KINDS", H.HUDDLE_ARTIFACT_KINDS],
    ["ROOM_READONLY_REASONS", H.ROOM_READONLY_REASONS],
    ["HUDDLE_ERROR_CODES", H.HUDDLE_ERROR_CODES],
  ];
  for (const [name, ours] of pairs) {
    assert.deepEqual([...ours], list(name), `${name} has drifted from the servers' (${SOURCE!.from}) — the change belongs THERE first`);
  }
});

test("⚠⚠ (11) the action table is identical — it decides what the UI offers each role", { skip: ABSENT }, () => {
  const m = /export const HUDDLE_ACTIONS = \{([\s\S]*?)\} as const/.exec(CODE);
  assert.ok(m, "the servers' HUDDLE_ACTIONS was not found");
  const theirs = Object.fromEntries([...m![1]!.matchAll(/(\w+):\s*"(\w+)"/g)].map((x) => [x[1]!, x[2]!]));
  assert.ok(Object.keys(theirs).length >= 10, `only ${Object.keys(theirs).length} actions parsed — the pattern has gone blind`);
  assert.deepEqual({ ...H.HUDDLE_ACTIONS }, theirs);
});

test("(11) the version stamp and the id pattern agree", { skip: ABSENT }, () => {
  assert.match(CODE, new RegExp(`export const HUDDLE_SCHEMA_VERSION = "${H.HUDDLE_SCHEMA_VERSION.replace(/\./g, "\\.")}";`));
  assert.ok(CODE.includes(`export const HUDDLE_ID_RE = ${H.HUDDLE_ID_RE.toString()};`), "the Huddle id pattern differs");
});

test("⚠⚠ (11) the artifact-name rule is the server's — one bad name refuses the whole manifest", { skip: ABSENT }, () => {
  const decl = /export const HuddleArtifactNameSchema = z\.string\(\)\.regex\((\/.+?\/)\)(.*);/.exec(CODE);
  assert.ok(decl, `the servers' HuddleArtifactNameSchema was not found (${SOURCE!.from}) — renamed, or the pattern has gone blind`);
  assert.equal(decl![1], H.HUDDLE_ARTIFACT_NAME_RE.toString(), "the artifact-name pattern differs");
  /* The `..` refinement is the half a regex copy would miss. */
  assert.match(decl![2]!, /!n\.includes\("\.\."\)/, "the server's `..` refinement is gone or reworded");
  assert.equal(H.isHuddleArtifactName("a..pdf"), false);
});

test("⚠⚠⚠ (11) every field this client SENDS is one the server declares — its requests are strict", { skip: ABSENT }, () => {
  const sent: [string, ZodObject<ZodRawShape>][] = [
    ["CreateHuddleRequestSchema", H.CreateHuddleRequestSchema],
    ["JoinHuddleRequestSchema", H.JoinHuddleRequestSchema],
    ["HuddleInviteRequestSchema", H.HuddleInviteRequestSchema],
    ["HuddleModeRequestSchema", H.HuddleModeRequestSchema],
    ["HuddleArtifactManifestSchema", H.HuddleArtifactManifestSchema],
    ["MintHuddleLinksRequestSchema", H.MintHuddleLinksRequestSchema],
    ["ReopenHuddleRequestSchema", H.ReopenHuddleRequestSchema],
  ];
  for (const [name, schema] of sent) {
    const theirs = body(name);
    const missing = keysOf(schema).filter((k) => !declares(theirs, k));
    assert.deepEqual(missing, [], `we send ${name} fields the server does not declare — every such request is REFUSED`);
  }
  /* The manifest's entries, one level down. */
  const entry = (H.HuddleArtifactManifestSchema.shape.artifacts.element as ZodObject<ZodRawShape>);
  const missing = keysOf(entry).filter((k) => !declares(body("HuddleArtifactManifestSchema"), k));
  assert.deepEqual(missing, [], "a manifest ENTRY field the server does not declare");
});

test("⚠⚠ (11) every field this client READS is one the server sends", { skip: ABSENT }, () => {
  const read: [string, ZodObject<ZodRawShape>][] = [
    ["CreateHuddleResponseSchema", H.CreateHuddleResponseSchema],
    ["HuddleDocumentSummarySchema", H.HuddleDocumentSummarySchema],
    ["JoinHuddleResponseSchema", H.JoinHuddleResponseSchema],
    ["HuddleAttendeeSchema", H.HuddleAttendeeSchema],
    ["HuddleStateFrameSchema", H.HuddleStateFrameSchema],
    ["RoomStateFrameSchema", H.RoomStateFrameSchema],
  ];
  for (const [name, schema] of read) {
    const missing = keysOf(schema).filter((k) => !declares(body(name), k));
    assert.deepEqual(missing, [], `we read ${name} fields the server never sends`);
  }
  /* ⚠ One level down, where §63.5's counts live: a document entry's fields and an
     attendee's `looking`. `keysOf` above sees only the top level, so a nested field we
     read and the server never sends would otherwise pass. */
  const docEntry = H.HuddleStateFrameSchema.shape.documents.element as unknown as ZodObject<ZodRawShape>;
  const frame = body("HuddleStateFrameSchema");
  const docsBody = frame.slice(frame.indexOf("documents:"), frame.indexOf("attendees:"));
  assert.ok(docsBody.length > 50, "could not isolate the server's huddleState document entry — the pattern has gone blind");
  assert.deepEqual(keysOf(docEntry).filter((k) => !declares(docsBody, k)), [], "we read huddleState document fields the server never sends");
  const looking = (H.HuddleAttendeeSchema.shape.looking.unwrap() as unknown as ZodObject<ZodRawShape>);
  const attendee = body("HuddleAttendeeSchema");
  assert.deepEqual(keysOf(looking).filter((k) => !declares(attendee.slice(attendee.indexOf("looking:")), k)), [], "we read `looking` fields the server never sends");
  /* The refusal body carries `retryAt` beside the reason. */
  assert.ok(declares(CODE.slice(CODE.indexOf("export const JoinRefusalSchema")), "retryAt"));
});

/* ── this file's own logic — runs without the sibling ─────────────────────── */

test("the UI's gate mirrors the server's: Manage does everything but the six host actions", () => {
  const hostOnly = ["grantManage", "finish", "reopen", "setRetention", "delete", "requireVerification"];
  for (const a of Object.keys(H.HUDDLE_ACTIONS) as H.HuddleAction[]) {
    assert.equal(H.mayTake("manage", a), !hostOnly.includes(a), a);
    assert.equal(H.mayTake("host", a), true, a);
    assert.equal(H.mayTake("markup", a), false, a);
  }
  assert.equal(H.mayMarkUp("markup", "open", "open"), true);
  assert.equal(H.mayMarkUp("host", "open", "finishing"), false, "nobody writes while FINISHING");
  assert.equal(H.mayMarkUp("manage", "locked", "open"), false);
  assert.equal(H.mayMarkUp("view", "open", "open"), false);
});

test("a received frame with a field the server added LATER still parses — and is ours", () => {
  const frame = {
    t: "huddleState", huddleId: "h-abcdefghijklmnop", title: "L3", state: "open", round: 1, role: "markup", mode: "invite",
    documents: [{ docId: "a-101", name: "A-101.pdf", status: "open", position: 0, somethingNew: 1 }],
    attendees: [{ name: "bo@x", role: "view", verified: false }], somethingLater: "later-field",
  };
  assert.equal(H.HuddleStateFrameSchema.safeParse(frame).success, true);
  assert.equal(H.RoomStateFrameSchema.safeParse({ t: "roomState", readOnly: true, reason: "locked" }).success, true);
  /* But an unknown STATE is not something this UI can render — it is refused. */
  assert.equal(H.HuddleStateFrameSchema.safeParse({ ...frame, state: "archived" }).success, false);
});

test("what this client sends is strict: a stray field is caught HERE, before the server refuses it", () => {
  assert.equal(H.JoinHuddleRequestSchema.safeParse({ code: "c", identity: "a", surprise: 1 }).success, false);
  assert.equal(H.CreateHuddleRequestSchema.safeParse({ title: "t", identity: "a", openRole: "manage" }).success, false,
    "open mode must never hand out Manage");
});
