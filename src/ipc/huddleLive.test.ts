/**
 * ⚠⚠ `huddleClient.ts` against the REAL self-hosted server — the second instrument.
 *
 * `huddleClient.test.ts` scripts the replies, so it cannot see a route path spelled wrong,
 * a header the server does not read (`If-None-Match`), a content type it refuses, or a
 * reply shape the scripted one got wrong. `huddleDrift.test.ts` checks SHAPES, not routes.
 * This boots the sibling servers checkout's own `startSelfHostedServer` on a free port
 * and drives one whole Huddle through the client: create, host join, upload, fetch (and
 * the unchanged-file skip), a second attendee, finish, an artifact, complete, a download
 * link, reopen, and Round 1's final snapshot.
 *
 * ⚠ It runs the sibling's WORKING COPY — a server has to be executed, and `origin/main`
 * cannot be run without its own dependencies. The drift test reads `origin/main`; this
 * one says which tree it ran in its skip message and never pretends otherwise.
 * ⚠ Skips when there is no sibling, when that checkout has no Huddle code, or when its
 * `node_modules` lacks what the server imports (`nodemailer` since servers `823c443`).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { HuddleSession, createHuddle, joinHuddle, sha256Hex, type JoinOutcome, type Result } from "./huddleClient.ts";
import type { JoinHuddleResponse } from "./huddleProtocol.ts";
import { devDir, siblingRepo } from "../engine/testing/devDir.ts";
import { schemaMismatch } from "../../tools/serverUnderTest.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const SERVER_NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"] as const;
/* ⚠ `AMED_SERVERS` points it at a specific servers checkout (a worktree on a branch, say);
   otherwise the sibling `devDir` finds — the MAIN checkouts, even from a worktree. */
const SIBLING = process.env.AMED_SERVERS || siblingRepo(devDir(resolve(ROOT, "..")), SERVER_NAMES);

function why(): string | null {
  if (!SIBLING) return "no servers checkout beside this repo (set AMED_SERVERS to point at one)";
  if (!existsSync(join(SIBLING, "apps/self-hosted/src/huddles.ts"))) return `the servers checkout at ${SIBLING} has no Huddle code (its working copy predates it)`;
  if (!existsSync(join(SIBLING, "node_modules/nodemailer/package.json"))) return `the servers checkout at ${SIBLING} has no node_modules/nodemailer — run npm ci there`;
  return null;
}
const SKIP = why();

/* ⚠⚠ A STALE sibling is not an ABSENT one. Until 2026-10-01 this file booted whatever working
   copy `devDir` found and passed against it — for eight days that was a server one schema
   version BEHIND this client, recorded as a pass against the current one. The version is
   read from the tree that will be booted; a difference FAILS, it never skips. It runs
   whenever the checkout has the code at all — with or without `node_modules`. */
const HAS_CODE = !!SIBLING && existsSync(join(SIBLING, "apps/self-hosted/src/huddles.ts"));
test("⚠⚠ the server this file BOOTS speaks the schema version this client mirrors", { skip: HAS_CODE ? false : (SKIP ?? "no servers checkout to check") }, () => {
  assert.equal(schemaMismatch(SIBLING!, ROOT, "huddle"), null);
});

const ADMIN = "admin-token-for-redline-live-test";
const PDF = new TextEncoder().encode("%PDF-1.4\n% a drawing for the live test\n%%EOF\n");

async function boot(): Promise<{ base: string; stop: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), "redline-huddle-live-"));
  const script = join(dir, "boot.mjs");
  writeFileSync(script, `
import { startSelfHostedServer } from ${JSON.stringify(pathToFileURL(join(SIBLING!, "apps/self-hosted/src/server.ts")).href)};
const s = await startSelfHostedServer({
  host: "127.0.0.1", port: 0, dataDir: ${JSON.stringify(join(dir, "data"))}, licenseKey: undefined, licensePubKey: undefined,
  dev: true, joinCode: "", adminToken: ${JSON.stringify(ADMIN)}, maxRooms: 0, maxMembersPerRoom: 50,
  tlsCertPath: undefined, tlsKeyPath: undefined, allowlistOnly: false, workspaceId: "wsp_live", hostCode: "",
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

/** The ticket-carrying half of a join — a `codeSent` here is a failure of the test. */
function joinedOf(o: JoinOutcome): JoinHuddleResponse {
  assert.equal(o.kind, "joined", "the join asked for a verification code");
  return (o as Extract<JoinOutcome, { kind: "joined" }>).join;
}

function must<T>(r: Result<T>, what: string): T {
  assert.ok(r.ok, `${what}: ${r.ok ? "" : `${r.status} ${r.reason} — ${r.message}`}`);
  return (r as { ok: true; value: T }).value;
}

test("⚠⚠⚠ the client drives a whole Huddle on the REAL server — every route, header and reply it relies on", { skip: SKIP ?? false, timeout: 60_000 }, async () => {
  const server = await boot();
  try {
    const created = must(await createHuddle(server.base, { title: "Live review", identity: "ann@firm.example", mode: "open", openRole: "markup" }, { adminToken: ADMIN }), "create");
    const hostJoin = must(await joinHuddle(server.base, { code: created.code, identity: "ann@firm.example", hostKey: created.hostKey }), "host join");
    assert.equal(hostJoin.kind, "joined");
    const host = new HuddleSession(server.base, { code: created.code, identity: "ann@firm.example", hostKey: created.hostKey }, joinedOf(hostJoin));
    assert.equal(host.lastJoin.role, "host", "the host key did not make this a host join");

    must(await host.uploadDocument("A-101", "A-101 plan.pdf", PDF, () => {}), "upload");
    const hash = await sha256Hex(PDF);
    const got = must(await host.fetchDocument("A-101"), "fetch");
    assert.ok(got.status === "downloaded" && got.sha256 === hash, "the server's ETag is not the sha256 the client checks against");
    const again = must(await host.fetchDocument("A-101", hash), "fetch again");
    assert.equal(again.status, "unchanged", "⚠ the server ignored If-None-Match — every open re-downloads the drawing");

    const boJoin = must(await joinHuddle(server.base, { code: created.code, identity: "bo@firm.example" }), "attendee join");
    const bo = new HuddleSession(server.base, { code: created.code, identity: "bo@firm.example" }, joinedOf(boJoin));
    assert.equal(bo.lastJoin.role, "markup");
    assert.deepEqual(bo.lastJoin.documents.map((d) => d.docId), ["A-101"]);
    const denied = await bo.finish();
    assert.ok(!denied.ok && denied.status === 403, "an attendee could finish the Huddle");

    must(await host.finish(), "finish");
    const report = new TextEncoder().encode("id,author\n");
    must(await host.putArtifact(1, "report.csv", report), "artifact");
    must(await host.complete({ artifacts: [{ name: "report.csv", kind: "report", sha256: await sha256Hex(report), bytes: report.length }] }), "complete");

    const links = must(await host.mintLinks({ recipients: ["bo@firm.example"] }), "mint links");
    assert.equal(links.links.length, 1);
    const dl = await fetch(`${server.base}${links.links[0]!.path}`);
    assert.equal(dl.status, 200, "the download link the client was given does not download");
    assert.deepEqual(new Uint8Array(await dl.arrayBuffer()), report);

    must(await host.reopen(), "reopen");
    const final = must(await host.finalSnapshot("A-101", 1), "round 1 final snapshot");
    assert.equal((final as { room?: string }).room, "doc:" + host.huddleId + "/A-101", "the final snapshot is not the document room's");
  } finally {
    await server.stop();
  }
});
