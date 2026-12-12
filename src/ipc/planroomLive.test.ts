/**
 * ⚠⚠ `planroomClient.ts` against the REAL self-hosted server — the second instrument.
 *
 * `planroomClient.test.ts` scripts the replies, so it cannot see a route spelled wrong, a
 * query parameter the server does not read, a header it ignores (`If-None-Match`, the
 * exposed `X-Planroom-Version`), or a reply shape the script got wrong. `planroomDrift.test.ts`
 * checks SHAPES, not routes. This boots the sibling servers checkout's own
 * `startSelfHostedServer` on a free port and drives one whole Plan Room through the client:
 * create, host join, a member, add a file, fetch (and the unchanged-file skip), check-out
 * (the holder named on refusal), check-in (a version; identical bytes make none), history,
 * a break in two steps, a share link that serves and then does not, and a Huddle started
 * from a version whose finished round comes back as a markup set — NOT a new version.
 *
 * ⚠ It runs the sibling's WORKING COPY — a server has to be executed. `huddleLive.test.ts`'s
 * rule, for its reason; the skip message says which tree it looked in.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PlanroomSession, createPlanroom, joinPlanroom, shareUrl } from "./planroomClient.ts";
import { HuddleSession, joinHuddle, sha256Hex, type Result } from "./huddleClient.ts";
import { devDir, siblingRepo } from "../engine/testing/devDir.ts";
import { schemaMismatch } from "../../tools/serverUnderTest.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const SERVER_NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"] as const;
/* ⚠ `AMED_SERVERS` points it at a specific servers checkout; otherwise the sibling `devDir` finds. */
const SIBLING = process.env.AMED_SERVERS || siblingRepo(devDir(resolve(ROOT, "..")), SERVER_NAMES);

function why(): string | null {
  if (!SIBLING) return "no servers checkout beside this repo (set AMED_SERVERS to point at one)";
  if (!existsSync(join(SIBLING, "apps/self-hosted/src/planrooms.ts"))) return `the servers checkout at ${SIBLING} has no Plan Room code (its working copy predates it)`;
  if (!existsSync(join(SIBLING, "node_modules/nodemailer/package.json"))) return `the servers checkout at ${SIBLING} has no node_modules/nodemailer — run npm ci there`;
  return null;
}
const SKIP = why();

/* ⚠⚠ A STALE sibling is not an ABSENT one. Until 2026-10-01 this file booted whatever working
   copy `devDir` found and passed against it — for eight days that was a server one schema
   version BEHIND this client, recorded as a pass against the current one. The version is
   read from the tree that will be booted; a difference FAILS, it never skips. It runs
   whenever the checkout has the code at all — with or without `node_modules`. */
const HAS_CODE = !!SIBLING && existsSync(join(SIBLING, "apps/self-hosted/src/planrooms.ts"));
test("⚠⚠ the server this file BOOTS speaks the schema version this client mirrors", { skip: HAS_CODE ? false : (SKIP ?? "no servers checkout to check") }, () => {
  assert.equal(schemaMismatch(SIBLING!, ROOT, "planroom"), null);
});

const ADMIN = "admin-token-for-redline-planroom-live";
const HOST_CODE = "host-code-for-redline-planroom-live";
const V1 = new TextEncoder().encode("%PDF-1.4\n% A-101 as first issued\n%%EOF\n");
const V2 = new TextEncoder().encode("%PDF-1.4\n% A-101 revised: the stair moved\n%%EOF\n");

async function boot(): Promise<{ base: string; stop: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), "redline-planroom-live-"));
  const script = join(dir, "boot.mjs");
  writeFileSync(script, `
import { startSelfHostedServer } from ${JSON.stringify(pathToFileURL(join(SIBLING!, "apps/self-hosted/src/server.ts")).href)};
const s = await startSelfHostedServer({
  host: "127.0.0.1", port: 0, dataDir: ${JSON.stringify(join(dir, "data"))}, licenseKey: undefined, licensePubKey: undefined,
  dev: true, joinCode: "", adminToken: ${JSON.stringify(ADMIN)}, maxRooms: 0, maxMembersPerRoom: 50,
  tlsCertPath: undefined, tlsKeyPath: undefined, allowlistOnly: false, workspaceId: "wsp_live", hostCode: ${JSON.stringify(HOST_CODE)},
});
process.stdout.write("URL " + s.url + "\\n");
process.stdin.on("end", async () => { await s.close(); process.exit(0); });
process.stdin.resume();
`);
  const child: ChildProcess = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { cwd: SIBLING!, stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  child.stderr!.on("data", (d) => { err += String(d); });
  const url = await new Promise<string>((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`the server did not start in 20 s: ${err.slice(-400)}`)), 20_000);
    child.stdout!.on("data", (d) => {
      const m = /URL (\S+)/.exec(String(d));
      if (m) { clearTimeout(timer); res(m[1]!); }
    });
    child.on("exit", (c) => { clearTimeout(timer); rej(new Error(`the server exited (${c}): ${err.slice(-400)}`)); });
  });
  return {
    base: url.replace(/^ws/, "http"),
    stop: async () => {
      child.stdin!.end();
      await new Promise<void>((r) => { const t = setTimeout(() => { child.kill("SIGKILL"); r(); }, 5000); child.on("exit", () => { clearTimeout(t); r(); }); });
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function must<T>(r: Result<T>, what: string): T {
  assert.ok(r.ok, `${what}: ${r.ok ? "" : `${r.status} ${r.reason} — ${r.message}`}`);
  return (r as { ok: true; value: T }).value;
}

test("⚠⚠⚠ the client drives a whole Plan Room on the REAL server — every route, header and reply it relies on", { skip: SKIP ?? false, timeout: 90_000 }, async () => {
  const server = await boot();
  try {
    const made = must(await createPlanroom(server.base, { title: "Tower", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { adminToken: ADMIN }), "create");
    const hostCreds = { code: made.code, identity: "ann@firm.example", hostKey: made.hostKey };
    const host = new PlanroomSession(server.base, hostCreds, must(await joinPlanroom(server.base, hostCreds), "host join"));
    assert.equal(host.lastJoin.role, "host", "the host key did not make this a host join");
    assert.equal(host.lastJoin.verified, false, "⚠ a self-hosted name reads as verified");
    assert.equal(host.lastJoin.storedAt.kind, "self-hosted");

    must(await host.createFolder("/Architectural"), "folder");
    const added = must(await host.addFile("/Architectural", "A-101.pdf", V1, { note: "first issue" }), "add file");
    const fileId = added.fileId;
    const tree = must(await host.summary(), "summary");
    assert.deepEqual(tree.folders.includes("/Architectural"), true);
    assert.equal(tree.files.find((f) => f.fileId === fileId)?.pdfHash, await sha256Hex(V1), "the tree's hash is not the bytes' sha256");

    const got = must(await host.fetchPdf(fileId), "fetch");
    assert.ok(got.status === "downloaded" && got.sha256 === (await sha256Hex(V1)) && got.version === 1, "the ETag or X-Planroom-Version did not reach the client");
    const again = must(await host.fetchPdf(fileId, { haveHash: got.status === "downloaded" ? got.sha256 : "" }), "fetch again");
    assert.equal(again.status, "unchanged", "⚠ the server ignored If-None-Match — every open re-downloads the drawing");

    const boCreds = { code: made.code, identity: "bo@firm.example" };
    const bo = new PlanroomSession(server.base, boCreds, must(await joinPlanroom(server.base, boCreds), "member join"));
    assert.equal(bo.lastJoin.role, "markup");

    /* ── check-out: the holder is NAMED on every refusal ── */
    must(await bo.checkout(fileId, { mode: "document", note: "moving the stair" }), "check out");
    const taken = await host.checkout(fileId);
    assert.ok(!taken.ok && taken.status === 409 && /Checked out by bo@firm\.example since \d{4}-\d\d-\d\d \(whole-document lock\)/.test(taken.message),
      `the refusal did not name the holder: ${taken.ok ? "" : taken.message}`);
    const notMine = await host.checkin(fileId, V2);
    assert.ok(!notMine.ok && /only they can check it in/.test(notMine.message));

    /* ── check-in: a version; identical bytes make none ── */
    const v2 = must(await bo.checkin(fileId, V2, { note: "stair moved" }), "check in");
    assert.equal(v2.version, 2);
    must(await bo.checkout(fileId), "check out again");
    const same = must(await bo.checkin(fileId, V2), "check in the same bytes");
    assert.equal(same.unchanged, true, "identical bytes made a version");
    assert.equal(same.version, null);

    const hist = must(await bo.history(fileId), "history");
    assert.deepEqual(hist.versions.map((v) => [v.version, v.current]), [[2, true], [1, false]], "history is not newest-first with the current one marked");
    assert.equal(hist.versions[1]!.note, "first issue");

    /* ── break: the warning first, and the confirm must name the holder ── */
    must(await bo.checkout(fileId), "check out to be broken");
    const denied = await bo.breakPreview(fileId);
    assert.ok(!denied.ok && denied.status === 403, "a Markup member could break a lock");
    const preview = must(await host.breakPreview(fileId), "break preview");
    assert.equal(preview.checkout.holder, "bo@firm.example");
    assert.match(preview.warning, /unpublished work/);
    const wrong = await host.breakCheckout(fileId, "cy@firm.example");
    assert.ok(!wrong.ok && wrong.status === 409, "a confirm naming the wrong holder broke the lock");
    must(await host.breakCheckout(fileId, "bo@firm.example"), "break");
    const late = await bo.checkin(fileId, V1);
    assert.ok(!late.ok && /not checked out/.test(late.message), "a broken holder's check-in was accepted");

    /* ── a share link serves the version it names, then is revoked ── */
    const share = must(await host.createShare({ fileId, version: 1, noDownload: true }), "share");
    assert.equal(share.version, 1);
    const opened = await fetch(shareUrl(server.base, share));
    assert.equal(opened.status, 200, "the share link the client was given does not open");
    assert.deepEqual(new Uint8Array(await opened.arrayBuffer()), V1, "a v1 link served other bytes");
    assert.match(opened.headers.get("content-disposition") ?? "", /^inline/, "no-download was not honoured as inline");
    const listed = must(await host.listShares(), "list shares");
    assert.equal(listed.shares.find((s) => s.id === share.id)?.accessCount, 1, "the open was not counted");
    must(await host.revokeShare(share.id), "revoke");
    assert.notEqual((await fetch(shareUrl(server.base, share))).status, 200, "a revoked link still serves");

    /* ── a Huddle from a version; its finished round comes back as a markup set, NOT a version ── */
    const noCode = await host.startHuddle({ title: "Review", files: [{ fileId, version: 2 }] });
    assert.ok(!noCode.ok && noCode.status === 403, "a Huddle started without a host code");
    const h = must(await host.startHuddle({ title: "Stair review", hostCode: HOST_CODE, files: [{ fileId, version: 2 }] }), "start a Huddle");
    assert.equal(h.documents.length, 1);
    const hj = must(await joinHuddle(server.base, { code: h.code, identity: "ann@firm.example", hostKey: h.hostKey }), "join the Huddle");
    assert.equal(hj.kind, "joined");
    const hs = new HuddleSession(server.base, { code: h.code, identity: "ann@firm.example", hostKey: h.hostKey }, (hj as Extract<typeof hj, { kind: "joined" }>).join);
    must(await hs.finish(), "finish");
    must(await hs.complete({ artifacts: [] }), "complete");
    const after = must(await host.history(fileId), "history after the review");
    assert.equal(after.currentVersion, 2, "⚠⚠ a finished review MADE A VERSION");
    const set = after.markupSets.find((m) => m.huddleId === h.huddleId);
    assert.ok(set, "the finished round did not come back as a markup set");
    assert.equal(set!.version, 2, "the markup set is not on the version that was reviewed");
    assert.match(set!.name, /^Huddle: Stair review, Round 1 — 0 markups$/);
    must(await host.markupSet(set!.id), "read the markup set");
  } finally {
    await server.stop();
  }
});
