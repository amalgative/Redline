/**
 * Boot a REAL self-hosted Huddle server for a probe — from the servers checkout beside
 * this repo, on a free port, with a throwaway data directory.
 *
 * ⚠⚠ Why a probe boots its own rather than declaring `@requires-tcp`: the Huddle probes
 * need a server that HAS Huddles, on a known admin token, empty — and a long-running one
 * started by hand is none of those reliably (it keeps state between runs, and it may be an
 * older build). `probe-h127-tworoom.mjs` records what a hand-started server costs.
 * ⚠ A missing servers checkout is a FAILURE here (exit 1 from the probe), not a skip: a
 * Huddle probe that did not run has proved nothing, and must not read as green.
 *
 * Finds the servers checkout at, in order: `AMED_SERVERS`; beside this tree
 * (`../amalgative_editor_servers` — a worktree layout); beside the MAIN checkout
 * (via git's common dir). ⚠ The directory NAME list is the same set the drift tests search.
 */

import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { schemaMismatch } from "../serverUnderTest.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"];
export const HUDDLE_ADMIN = "admin-token-for-huddle-probes";

function candidates() {
  const out = [];
  if (process.env.AMED_SERVERS) out.push(process.env.AMED_SERVERS);
  for (const n of NAMES) out.push(join(ROOT, "..", n));
  try {
    const common = execFileSync("git", ["-C", ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
    for (const n of NAMES) out.push(join(dirname(dirname(common)), n));
  } catch { /* not a git checkout */ }
  return out;
}

export function findServers() {
  return candidates().find((d) => existsSync(join(d, "apps/self-hosted/src/huddles.ts")) && existsSync(join(d, "node_modules/nodemailer/package.json"))) ?? null;
}

/**
 * @param {{ maxPdfMb?: number, hostCode?: string }} [opts]
 * @returns {Promise<{ http: string, ws: string, admin: string, servers: string, stop: () => Promise<void> }>}
 */
export async function bootHuddleServer(opts = {}) {
  const servers = findServers();
  if (!servers) {
    throw new Error(`no servers checkout with Huddle code and node_modules/nodemailer — looked in:\n  ${candidates().join("\n  ")}\n  (set AMED_SERVERS, or pull that checkout and npm ci there)`);
  }
  /* ⚠⚠ The tree about to be BOOTED must speak this client's Huddle schema version. A stale
     sibling made both collaboration probes pass against an older server for eight days
     (`tools/serverUnderTest.mjs`). A difference is a FAILURE, never a skip. */
  const stale = schemaMismatch(servers, ROOT, "huddle");
  if (stale) throw new Error(stale);
  const dir = mkdtempSync(join(tmpdir(), "huddle-probe-"));
  const script = join(dir, "boot.mjs");
  writeFileSync(script, `
import { startSelfHostedServer } from ${JSON.stringify(pathToFileURL(join(servers, "apps/self-hosted/src/server.ts")).href)};
const s = await startSelfHostedServer({
  host: "127.0.0.1", port: 0, dataDir: ${JSON.stringify(join(dir, "data"))}, licenseKey: undefined, licensePubKey: undefined,
  dev: true, joinCode: "", adminToken: ${JSON.stringify(HUDDLE_ADMIN)}, maxRooms: 0, maxMembersPerRoom: 50,
  tlsCertPath: undefined, tlsKeyPath: undefined, allowlistOnly: false, workspaceId: "wsp_probe",
  hostCode: ${JSON.stringify(opts.hostCode ?? "")}, ${opts.maxPdfMb !== undefined ? `maxPdfMb: ${opts.maxPdfMb},` : ""}
});
process.stdout.write("URL " + s.url + "\\n");
process.stdin.on("end", async () => { await s.close(); process.exit(0); });
process.stdin.resume();
`);
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { cwd: servers, stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d) => { err += String(d); });
  const url = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`the Huddle server did not start in 20 s: ${err.slice(-400)}`)), 20_000);
    child.stdout.on("data", (d) => { const m = /URL (\S+)/.exec(String(d)); if (m) { clearTimeout(t); res(m[1]); } });
    child.on("exit", (c) => { clearTimeout(t); rej(new Error(`the Huddle server exited (${c}): ${err.slice(-400)}`)); });
  });
  console.log(`   · Huddle server from ${servers} at ${url}`);
  return {
    http: url.replace(/^ws/, "http"),
    ws: url,
    admin: HUDDLE_ADMIN,
    servers,
    stop: async () => {
      child.stdin.end();
      await new Promise((r) => { const t = setTimeout(() => { child.kill("SIGKILL"); r(); }, 5000); child.on("exit", () => { clearTimeout(t); r(); }); });
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** A JSON POST to the probe server — for setting a Huddle up outside the UI under test. */
export async function post(url, body, headers = {}) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}

/** Open Window ▸ Panels ▸ Collaboration and select Huddles tab. */
export async function openCollabPanel(page) {
  await page.getByRole("button", { name: "Window", exact: true }).click();
  await page.waitForTimeout(400);
  await page.locator(".menu-parent").filter({ has: page.locator(".menu-label", { hasText: /^Panels$/ }) }).first().hover();
  await page.waitForTimeout(350);
  await page.locator(".menu-submenu .menu-item").filter({ has: page.locator(".menu-label", { hasText: /^Collaboration$/ }) }).first().click();
  await page.locator('[data-testid="collab-panel"]').first().waitFor({ state: "visible", timeout: 15000 });
  const tab = page.locator('[data-testid="collab-tab-huddles"]');
  if ((await tab.count()) > 0) await tab.click();
  await page.locator('[data-testid="huddles-panel"]').first().waitFor({ state: "visible", timeout: 15000 });
}

/**
 * Open Window ▸ Panels ▸ Collaboration and select Plan Room tab (`spec.md` §64).
 */
export async function openPlanroomPanel(page) {
  await page.getByRole("button", { name: "Window", exact: true }).click();
  await page.waitForTimeout(400);
  await page.locator(".menu-parent").filter({ has: page.locator(".menu-label", { hasText: /^Panels$/ }) }).first().hover();
  await page.waitForTimeout(350);
  await page.locator(".menu-submenu .menu-item").filter({ has: page.locator(".menu-label", { hasText: /^Collaboration$/ }) }).first().click();
  await page.locator('[data-testid="collab-panel"]').first().waitFor({ state: "visible", timeout: 15000 });
  const tab = page.locator('[data-testid="collab-tab-planroom"]');
  if ((await tab.count()) > 0) await tab.click();
  await page.locator('[data-testid="planroom-panel"]').first().waitFor({ state: "visible", timeout: 15000 });
}

/** Does this servers checkout carry the Plan Room (servers `docs/PLANROOM.md`)? */
export function hasPlanrooms(servers) {
  return existsSync(join(servers, "apps/self-hosted/src/planrooms.ts"));
}

/** sha256 hex of bytes — what a Plan Room upload must carry (`?sha256=`). */
export async function sha256Hex(bytes) {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Set a Plan Room up over HTTP, outside the UI under test: create it with the admin token,
 * join as the host, and add `files` ({ name, bytes, folder? }) as version 1 each.
 * @returns {Promise<{ planroomId: string, code: string, hostKey: string, hostTicket: string, files: { fileId: string, name: string }[] }>}
 */
export async function seedPlanroom(server, { title = "Probe Plan Room", identity = "ann@firm.example", mode = "open", openRole = "markup", lockMode = "drawing", files = [] } = {}) {
  const made = await post(`${server.http}/planrooms`, { title, identity, mode, openRole, lockMode }, { authorization: `Bearer ${server.admin}` });
  if (made.status !== 201) throw new Error(`could not create a Plan Room: ${made.status} ${JSON.stringify(made.body)}`);
  const j = await post(`${server.http}/planrooms/join`, { code: made.body.code, identity, hostKey: made.body.hostKey });
  if (j.status !== 200) throw new Error(`could not join the Plan Room as host: ${j.status} ${JSON.stringify(j.body)}`);
  const out = [];
  for (const f of files) {
    const q = new URLSearchParams({ folder: f.folder ?? "/", name: f.name, sha256: await sha256Hex(f.bytes) });
    const r = await fetch(`${server.http}/planrooms/${made.body.planroomId}/files?${q}`, { method: "PUT", headers: { authorization: `Bearer ${j.body.ticket}` }, body: f.bytes });
    const body = await r.json();
    if (r.status !== 201) throw new Error(`could not add ${f.name}: ${r.status} ${JSON.stringify(body)}`);
    out.push({ fileId: body.fileId, name: f.name });
  }
  return { planroomId: made.body.planroomId, code: made.body.code, hostKey: made.body.hostKey, hostTicket: j.body.ticket, files: out };
}
