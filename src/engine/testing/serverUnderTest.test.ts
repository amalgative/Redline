import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMAS, schemaMismatch, schemaVersionIn } from "../../../tools/serverUnderTest.mjs";

/**
 * **A test that BOOTS a server must know which server it booted.**
 *
 * 2026-10-01: the live Huddle and Plan Room tests, and both collaboration probes, had been
 * booting a servers working copy one schema version behind this client since 2026-09-23 —
 * and a run on 2026-09-25 was recorded as passing against the current one, because a
 * DIFFERENT working copy had been moved. `tools/serverUnderTest.mjs` has the account.
 *
 * ⚠ These build their own tiny trees, so they run on a host with no servers checkout at all.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function tree(files: Record<string, string>): string {
  const d = mkdtempSync(join(tmpdir(), "amed-sut-"));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(d, rel)), { recursive: true });
    writeFileSync(join(d, rel), text);
  }
  return d;
}
const decl = (name: string, v: string) => `// header\nexport const ${name} = "${v}";\n`;

test("the version is read from a declaration, and only from one", () => {
  assert.equal(schemaVersionIn(decl("HUDDLE_SCHEMA_VERSION", "1.1.0"), "HUDDLE_SCHEMA_VERSION"), "1.1.0");
  assert.equal(schemaVersionIn(decl("HUDDLE_SCHEMA_VERSION", "1.1.0"), "PLANROOM_SCHEMA_VERSION"), null);
  // ⚠ A mention in a comment is not the declaration.
  assert.equal(schemaVersionIn(`// was: export const HUDDLE_SCHEMA_VERSION = "9.9.9"\n`, "HUDDLE_SCHEMA_VERSION"), null);
});

test("⚠⚠ a server at a DIFFERENT schema version is a failure that names both — in both directions", () => {
  const client = tree({ [SCHEMAS.huddle.client]: decl("HUDDLE_SCHEMA_VERSION", "1.1.0") });
  const behind = tree({ [SCHEMAS.huddle.server]: decl("HUDDLE_SCHEMA_VERSION", "1.0.0") });
  const ahead = tree({ [SCHEMAS.huddle.server]: decl("HUDDLE_SCHEMA_VERSION", "1.2.0") });
  const same = tree({ [SCHEMAS.huddle.server]: decl("HUDDLE_SCHEMA_VERSION", "1.1.0") });
  try {
    const why = schemaMismatch(behind, client, "huddle");
    assert.ok(why, "a server one version behind was accepted — the eight-day defect");
    assert.match(why, /1\.0\.0/);
    assert.match(why, /1\.1\.0/);
    assert.ok(why.includes(behind), "the message must name the tree that would be booted");
    assert.ok(schemaMismatch(ahead, client, "huddle"), "a server AHEAD of the client was accepted");
    // CONTROL: the same trees, agreeing, are fine.
    assert.equal(schemaMismatch(same, client, "huddle"), null);
  } finally {
    for (const d of [client, behind, ahead, same]) rmSync(d, { recursive: true, force: true });
  }
});

test("a tree that does not declare the version is a failure, never a pass", () => {
  const client = tree({ [SCHEMAS.planroom.client]: decl("PLANROOM_SCHEMA_VERSION", "1.0.0") });
  const empty = tree({ "README.md": "no protocol here" });
  const noMirror = tree({ "README.md": "no mirror here" });
  const server = tree({ [SCHEMAS.planroom.server]: decl("PLANROOM_SCHEMA_VERSION", "1.0.0") });
  try {
    assert.match(schemaMismatch(empty, client, "planroom") ?? "", /declares no PLANROOM_SCHEMA_VERSION/);
    assert.match(schemaMismatch(server, noMirror, "planroom") ?? "", /cannot read PLANROOM_SCHEMA_VERSION/);
    assert.equal(schemaMismatch(server, client, "planroom"), null);
  } finally {
    for (const d of [client, empty, noMirror, server]) rmSync(d, { recursive: true, force: true });
  }
});

test("THIS client's mirrors are where SCHEMAS says, so the check cannot pass by reading nothing", () => {
  for (const which of ["huddle", "planroom"] as const) {
    const s = SCHEMAS[which];
    const v = schemaVersionIn(readFileSync(join(ROOT, s.client), "utf8"), s.name);
    assert.match(v ?? "", /^\d+\.\d+\.\d+$/, `${s.client} declares no ${s.name}`);
  }
});

test("every caller that BOOTS a server asks first", () => {
  const live = (f: string, which: string) => {
    const src = readFileSync(join(ROOT, f), "utf8");
    assert.match(src, /import \{ schemaMismatch \} from "\.\.\/\.\.\/tools\/serverUnderTest\.mjs";/, f);
    assert.ok(src.includes(`assert.equal(schemaMismatch(SIBLING!, ROOT, "${which}"), null);`), `${f} does not assert its own server's version`);
  };
  live("src/ipc/huddleLive.test.ts", "huddle");
  live("src/ipc/planroomLive.test.ts", "planroom");

  const launcher = readFileSync(join(ROOT, "tools/canvas-drive/huddleServer.mjs"), "utf8");
  const ask = launcher.indexOf('const stale = schemaMismatch(servers, ROOT, "huddle");');
  const refuse = launcher.indexOf("if (stale) throw new Error(stale);");
  const spawnAt = launcher.indexOf("spawn(");
  assert.ok(ask > 0 && refuse > ask, "huddleServer.mjs does not check the tree it boots");
  assert.ok(spawnAt > refuse, "the check must come BEFORE the server is spawned");
});
