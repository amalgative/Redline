/**
 * The Plan Room panel's words and tree — every sentence a person reads, tested as a sentence.
 * `spec.md` §64.3 (the holder named), §64.4 (reviewed at vN; current is vM), §64.5 (superseded
 * unmistakable), §63.9 / §64.12 (honesty).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NO_DOWNLOAD_IS_A_REQUEST,
  SHARE_REACH,
  checkoutLine,
  deletePlanroomMessage,
  fastPdfPageCount,
  fileReadOnlyBanner,
  planroomInvitationText,
  planroomPeople,
  wouldLoseAccess,
  flattenTree,
  folderIsEmpty,
  forgetPlanroom,
  markupSetLine,
  rememberPlanroom,
  storedAtLine,
  supersededBanner,
  versionStatus,
} from "./planroomModel.ts";
import type { CollabConfig } from "../../engine/settings/schema.ts";
import type { PlanroomFileSummary } from "../../ipc/planroomProtocol.ts";

const SEP20 = Date.UTC(2026, 8, 20);

test("⚠⚠ a check-out NAMES the holder and the date, and says when it is breakable", () => {
  assert.equal(checkoutLine({ holder: "sam@firm", since: SEP20, mode: "drawing", stale: false }), "Checked out by sam@firm since 20 September 2026 (drawing lock)");
  assert.equal(checkoutLine({ holder: "Sam@Firm", since: SEP20, mode: "document", stale: true }, "sam@firm"),
    "Checked out by you since 20 September 2026 (whole-document lock) — stale, the host can break it");
});

test("⚠⚠ the read-only banner: a whole-document lock by someone else, the holder free, a drawing lock free, View always", () => {
  const doc = { holder: "sam@firm", since: SEP20, mode: "document" as const, stale: false };
  assert.match(fileReadOnlyBanner({ role: "host", me: "ann@firm", checkout: doc })!.message, /^Checked out by sam@firm since 20 September 2026 \(whole-document lock\) — you can look/);
  assert.equal(fileReadOnlyBanner({ role: "markup", me: "SAM@firm", checkout: doc }), null, "the holder is read-only on their own file");
  assert.equal(fileReadOnlyBanner({ role: "markup", me: "bo@firm", checkout: { ...doc, mode: "drawing" } }), null);
  assert.equal(fileReadOnlyBanner({ role: "view", me: "bo@firm", checkout: null })?.reason, "view");
  assert.equal(fileReadOnlyBanner({ role: "markup", me: "bo@firm", checkout: null, roomSaysLocked: true })?.reason, "locked");
});

test("⚠⚠ §64.5 / §64.4 — superseded is unmistakable; a markup set says which version it reviewed", () => {
  assert.equal(versionStatus({ current: true }), "current");
  assert.equal(versionStatus({ current: false }), "superseded");
  assert.equal(versionStatus({ current: false, removedAt: Date.UTC(2026, 2, 3) }), "removed by retention on 3 March 2026");
  assert.match(supersededBanner("A-101.pdf", 3, 5), /v3 of A-101\.pdf — SUPERSEDED by v5/);
  assert.equal(markupSetLine({ name: "Huddle: L2, Round 1 — 3 markups", version: 3 }, 5), "Huddle: L2, Round 1 — 3 markups · reviewed at v3; current is v5");
  assert.equal(markupSetLine({ name: "H", version: 5 }, 5), "H · reviewed at v5 (current)");
});

test("§64.14 — where the drawings are is said: the server, and the folder on it", () => {
  assert.equal(storedAtLine("http://10.0.0.5:8788", { kind: "self-hosted", folder: "/srv/amed" }), "Stored on 10.0.0.5:8788, in /srv/amed on that computer");
  assert.equal(storedAtLine("https://plans.firm", undefined), "Stored on plans.firm");
});

test("§63.9 — the share dialog's two sentences say the consequence, not the mechanism", () => {
  assert.match(NO_DOWNLOAD_IS_A_REQUEST, /is a request, not a lock/);
  assert.match(SHARE_REACH, /only for people who can reach this server/);
});

const file = (fileId: string, folder: string, name: string, position = 0): PlanroomFileSummary =>
  ({ fileId, folder, name, position, currentVersion: 1, pdfHash: "a".repeat(64), bytes: 1, checkout: null });

test("the tree: root first, depth-first and alphabetical, files by position — and an orphan folder still shows", () => {
  const t = flattenTree({
    folders: ["/Structural", "/Architectural", "/Architectural/Level 2", "/Lost/Child"],
    files: [file("f-bbbbbbbbbbbb", "/Architectural", "B.pdf", 1), file("f-aaaaaaaaaaaa", "/Architectural", "A.pdf", 0), file("f-cccccccccccc", "/", "Cover.pdf")],
  });
  assert.deepEqual(t.map((f) => `${f.depth}:${f.path}`), ["0:/", "1:/Architectural", "2:/Architectural/Level 2", "1:/Lost/Child", "1:/Structural"]);
  assert.deepEqual(t[1]!.files.map((f) => f.name), ["A.pdf", "B.pdf"]);
  assert.deepEqual(t[0]!.files.map((f) => f.name), ["Cover.pdf"]);
  assert.equal(folderIsEmpty({ folders: ["/A", "/A/B"], files: [] }, "/A"), false, "a folder with a subfolder is not empty");
  assert.equal(folderIsEmpty({ folders: ["/A", "/AB"], files: [file("f-dddddddddddd", "/AB", "x.pdf")] }, "/A"), true, "/AB's file counted against /A");
});

test("My Plan Rooms — newest first, one per Plan Room, and a host key is never forgotten by a later join", () => {
  const c: CollabConfig = { enabled: false, backgroundCheck: false, rooms: [], huddles: [], planrooms: [], pairedServers: [], lastRoomId: "" };
  const e = { planroomId: "pr-aaaaaaaaaaaaaaaa", server: "http://s", title: "T", code: "C", identity: "a", hostKey: "HK", role: "host", lastJoinedAt: 1 };
  const once = rememberPlanroom(c, e);
  const again = rememberPlanroom(once, { ...e, hostKey: "", role: "markup", lastJoinedAt: 2 });
  assert.equal(again.planrooms.length, 1);
  assert.equal(again.planrooms[0]!.hostKey, "HK", "a later join without the key forgot it");
  assert.equal(forgetPlanroom(again, e.planroomId).planrooms.length, 0);
});

test("⚠⚠ people: the invite list and the recorded joins, newest first; walk-ins are named when an open Plan Room closes", () => {
  const invites = [{ email: "bo@firm", role: "markup" }, { email: "never@firm", role: "view" }];
  const events = [
    { at: 1, who: "ann@firm", what: "join", detail: "host" },
    { at: 2, who: "cy@firm", what: "join", detail: "markup" },
    { at: 3, who: "bo@firm", what: "join", detail: "markup" },
    { at: 4, who: "cy@firm", what: "check-out", detail: "{}" },
  ];
  const people = planroomPeople(invites, events);
  assert.deepEqual(people.map((p) => `${p.name}:${p.role}:${p.invited ? "list" : "code"}`), ["bo@firm:markup:list", "cy@firm:markup:code", "ann@firm:host:code", "never@firm:view:list"]);
  assert.deepEqual(wouldLoseAccess(people), ["cy@firm"], "the host or an invitee was named as losing access — or the walk-in was not");
  assert.deepEqual(wouldLoseAccess(planroomPeople(invites, [])), [], "an invitee who never joined loses nothing");
});

test("the invitation carries the server and the code, never the password, and says not to forward it", () => {
  const t = planroomInvitationText({ title: "Tower", server: "http://10.0.0.5:8788", code: "ABCD-EFGH-JKMN", role: "markup", from: "ann@firm", hasPassword: true });
  assert.match(t, /as Markup/);
  assert.match(t, /Server: http:\/\/10\.0\.0\.5:8788/);
  assert.match(t, /Code: {3}ABCD-EFGH-JKMN/);
  assert.match(t, /Password: ask me for it/);
  assert.match(t, /do not forward it/);
  assert.match(deletePlanroomMessage("Tower"), /deleted for everyone, and cannot be brought back/);
});

test("fastPdfPageCount reads root /Pages /Count, falls back to /Page leaves, then 1", () => {
  const enc = new TextEncoder();
  const multi = enc.encode("%PDF-1.7\n1 0 obj << /Type /Pages /Kids [2 0 R 3 0 R] /Count 14 >> endobj\n2 0 obj << /Type /Pages /Count 4 >> endobj\n");
  assert.equal(fastPdfPageCount(multi), 14);
  const leavesOnly = enc.encode("%PDF-1.7\n1 0 obj << /Type /Page /Parent 9 0 R >> endobj\n2 0 obj << /Type /Page /Parent 9 0 R >> endobj\n3 0 obj << /Type /Pages >> endobj\n");
  assert.equal(fastPdfPageCount(leavesOnly), 2);
  const garbage = enc.encode("not a pdf at all");
  assert.equal(fastPdfPageCount(garbage), 1);
  assert.equal(fastPdfPageCount(new Uint8Array(4)), 1);
});
