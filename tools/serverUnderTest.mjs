/**
 * **Does the server a test is about to BOOT speak the schema version this client mirrors?**
 *
 * `huddleLive.test.ts`, `planroomLive.test.ts` and `tools/canvas-drive/huddleServer.mjs` each
 * execute a servers checkout's WORKING COPY — a server has to be run, and `origin/main` cannot
 * be run without its own dependencies. The drift tests read `origin/main` by REF. So the two
 * instruments can disagree about which server they are talking about, silently.
 *
 * ⛔⛔ **THEY DID, FOR EIGHT DAYS, AND IT WAS REPORTED AS A PASS.** On 2026-09-25 a servers
 * WORKTREE was moved to servers `main` and the live tests were recorded as passing "against"
 * it. They never ran against it: `devDir` resolves to the MAIN checkouts' sibling "even from
 * a worktree", and that clone had not moved since 2026-09-23 — Huddle schema `1.0.0`, under a
 * client mirroring `1.1.0`. 0.7.3's gate and every collaboration probe on the Mac booted that
 * older server. Found 2026-10-01 by the Linux session reading two of this session's own
 * messages against each other. Re-run that day with `AMED_SERVERS` set explicitly: 2/2 pass
 * against `1.1.0` — the claim was true, and had not been measured.
 * ▶ The fourth state a gate can be in: RUNS AND PASSES AGAINST THE WRONG THING. To anyone
 * counting passes it reads the same as the gate being fine.
 *
 * ▶ So the version is READ from the tree that will be booted and compared with the client's
 * mirror, and a difference is a FAILURE naming both paths and both versions. Never a skip:
 * a stale sibling is not an absent one.
 *
 * ⚠ Plain `.mjs`, text-matching the two source files, because `huddleServer.mjs` runs under
 * bare `node` and cannot import either `.ts`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Which constant, where the SERVER declares it, and where this client mirrors it. */
export const SCHEMAS = {
  huddle: { name: "HUDDLE_SCHEMA_VERSION", server: "packages/protocol/src/huddle.ts", client: "src/ipc/huddleProtocol.ts" },
  planroom: { name: "PLANROOM_SCHEMA_VERSION", server: "packages/protocol/src/planroom.ts", client: "src/ipc/planroomProtocol.ts" },
};

/** The value of `export const <name> = "<value>"` in a source text, or null. */
export function schemaVersionIn(source, name) {
  const m = new RegExp(String.raw`^export const ${name}\s*=\s*"([^"]+)"`, "m").exec(source);
  return m ? m[1] : null;
}

function versionAt(file, name) {
  if (!existsSync(file)) return null;
  return schemaVersionIn(readFileSync(file, "utf8"), name);
}

/**
 * Null when the servers tree at `serversDir` declares the same schema version this client
 * (at `clientRoot`) mirrors; otherwise the sentence to FAIL with.
 * @param {string} serversDir the checkout that will be booted
 * @param {string} clientRoot this repository's root
 * @param {"huddle" | "planroom"} which
 */
export function schemaMismatch(serversDir, clientRoot, which) {
  const s = SCHEMAS[which];
  const serverFile = join(serversDir, s.server);
  const clientFile = join(clientRoot, s.client);
  const server = versionAt(serverFile, s.name);
  const client = versionAt(clientFile, s.name);
  if (client === null) return `cannot read ${s.name} from this client's ${clientFile} — the mirror moved or was renamed`;
  if (server === null) return `the servers checkout at ${serversDir} declares no ${s.name} (${s.server}) — its working copy predates it; pull it and run npm ci there, or set AMED_SERVERS`;
  if (server !== client) {
    return (
      `the servers checkout that would be BOOTED is at ${s.name} ${server}, and this client mirrors ${client}.\n` +
      `  booted: ${serversDir}\n` +
      `  A pass against it would say nothing about the server this client ships with.\n` +
      `  Pull that checkout to the servers repo's main and run npm ci there, or point AMED_SERVERS at one that is current.`
    );
  }
  return null;
}
