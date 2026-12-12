import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  LOGIN_HASHES,
  MANIFEST_PATH,
  OUT_MARKER,
  PERSONAL_NAME_HASHES,
  PRIVATE_ACCOUNTS,
  classifyTopLevel,
  globToRegExp,
  homePathsIn,
  manifestProblems,
  outRefusal,
  patternMatches,
  scanTree,
} from "../tools/publicSnapshot.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("globToRegExp & patternMatches handle exact, folder prefix, * and ** globs", () => {
  assert.equal(patternMatches("docs", "docs/README.md"), true);
  assert.equal(patternMatches("docs/", "docs/a/b.md"), true);
  assert.equal(patternMatches("docs", "docs2/a.md"), false);
  assert.equal(patternMatches("HANDOFF*.md", "HANDOFF-2026-08.md"), true);
  assert.equal(patternMatches("HANDOFF*.md", "sub/HANDOFF.md"), false);
  assert.equal(patternMatches("fixtures/chain-test*", "fixtures/chain-test-root.pem"), true);
  assert.equal(globToRegExp("a/**/b").test("a/x/y/b"), true);
});

test("classifyTopLevel refuses unclassified, double-classified, and stale published entries", () => {
  const manifest = {
    published: { src: "source", tools: "build tools", ghost: "removed file" },
    excluded: [
      { path: "docs", reason: "internal documentation" },
      { path: "tools", reason: "conflicting top-level exclusion" },
    ],
  };
  const cls = classifyTopLevel(["src", "tools", "docs", "unlisted.md"], manifest);
  assert.deepEqual(cls.unclassified, ["unlisted.md"]);
  assert.deepEqual(cls.both, ['tools (published, and excluded by "tools")']);
  assert.deepEqual(cls.stale, ["ghost"]);
});

test("outRefusal refuses root, home, in-repo paths, non-snapshot dirs, and dirs holding .git", () => {
  const tmp = mkdtempSync(join(tmpdir(), "pub-snap-out-"));
  try {
    assert.ok(outRefusal("relative/out", REPO));
    assert.ok(outRefusal("/", REPO));
    assert.ok(outRefusal(REPO, REPO));
    assert.ok(outRefusal(join(REPO, "out"), REPO));

    const foreign = join(tmp, "foreign");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "keep.txt"), "data");
    assert.match(outRefusal(foreign, REPO) ?? "", /not empty/);

    const withGit = join(tmp, "with-git");
    mkdirSync(join(withGit, ".git"), { recursive: true });
    writeFileSync(join(withGit, OUT_MARKER), "ok");
    assert.match(outRefusal(withGit, REPO) ?? "", /\.git/);

    const clean = join(tmp, "clean-out");
    assert.equal(outRefusal(clean, REPO), null);
    mkdirSync(clean);
    writeFileSync(join(clean, OUT_MARKER), "ok");
    assert.equal(outRefusal(clean, REPO), null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("homePathsIn allows invented placeholders and refuses & masks private logins", () => {
  const placeholders = new Set(["me", "dev", "x"]);
  const ownHome = "/" + "home/" + "ali" + "ce";
  assert.deepEqual(homePathsIn("/home/me/project and /Users/dev/docs", placeholders, [ownHome]), []);
  const samplePaths = `${"/" + "home/" + "ali" + "ce/work"} and ${"C:\\Users\\" + "bo" + "b\\Desktop"}`;
  const hits = homePathsIn(samplePaths, placeholders, [ownHome]);
  assert.ok(hits.some((h) => h.includes("a…(5)")), hits.join(", "));
  assert.ok(hits.some((h) => h.includes("b…(3)")), hits.join(", "));
});

test("scanTree enforces hashed personal/account, legacy-host, home-path, and secret guards with exact exemptions", () => {
  const tmp = mkdtempSync(join(tmpdir(), "pub-snap-scan-"));
  try {
    mkdirSync(join(tmp, "fixtures"), { recursive: true });
    mkdirSync(join(tmp, "src/generated"), { recursive: true });

    const synthNameHash = createHash("sha256").update("plinthname").digest("hex");
    const synthLoginHash = createHash("sha256").update("plinthlogin").digest("hex");

    // 1. Clean + exempt CA fixture + allowed dictionary name + real hash sets non-empty
    assert.ok(PERSONAL_NAME_HASHES.size >= 2);
    assert.ok(LOGIN_HASHES.size >= 1);
    assert.ok(PRIVATE_ACCOUNTS.size >= 1);
    writeFileSync(join(tmp, "fixtures/chain-test-root.pem"), "-----BEGIN RSA PRIVATE KEY-----\n" + "A".repeat(48) + "\n");
    writeFileSync(join(tmp, "src/generated/wordlist.ts"), 'export const w = "plinthname";\n');
    writeFileSync(join(tmp, "ok.ts"), "export const x = '/home/me/app';\n");

    const ctx = {
      forbidden: new Set([synthNameHash, synthLoginHash]),
      loginHashes: new Set([synthLoginHash]),
      privateAccounts: PRIVATE_ACCOUNTS,
      personalNameAllowFiles: new Set(["src/generated/wordlist.ts"]),
      secretAllowPatterns: ["fixtures/chain-test*"],
      placeholders: new Set(["me"]),
      ownHomes: [],
    };
    const clean = scanTree(tmp, ["fixtures/chain-test-root.pem", "src/generated/wordlist.ts", "ok.ts"], ctx);
    assert.deepEqual(clean.refusals, []);

    // 2. Traps: wordlist STILL refuses strict login hash, normal files refuse legacy hosting, secrets, home paths, and forbidden words
    writeFileSync(join(tmp, "src/generated/wordlist.ts"), 'export const bad = "plinthlogin";\n');
    writeFileSync(join(tmp, "bad-name.ts"), 'export const n = "plinthname";\n');
    writeFileSync(join(tmp, "bad-host.ts"), `export const h = '${"d" + "h_secret123"}';\n`);
    writeFileSync(join(tmp, "bad-home.ts"), `export const p = '${"/" + "Users/" + "secret" + "person/docs"}';\n`);
    writeFileSync(join(tmp, "bad.pem"), "dummy");
    const dirty = scanTree(
      tmp,
      ["src/generated/wordlist.ts", "bad-name.ts", "bad-host.ts", "bad-home.ts", "bad.pem"],
      ctx,
    );
    const rules = new Set(dirty.refusals.map((r) => r.rule));
    assert.ok(rules.has("personal-word"), "expected wordlist login/name guard to fire");
    assert.ok(rules.has("legacy-host"), "expected legacy-host guard to fire");
    assert.ok(rules.has("home-path"), "expected home-path guard to fire");
    assert.ok(rules.has("secret"), "expected secret file guard to fire");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("tools/publicSnapshot.json classifies every tracked or snapshot top-level entry cleanly", () => {
  const manifest = JSON.parse(readFileSync(join(REPO, MANIFEST_PATH), "utf8"));
  assert.deepEqual(manifestProblems(manifest), []);

  const top = existsSync(join(REPO, ".git"))
    ? execFileSync("git", ["-C", REPO, "ls-tree", "--name-only", "-z", "HEAD"], { encoding: "utf8" })
        .split("\0")
        .filter(Boolean)
    : readdirSync(REPO).filter((n) => !["node_modules", "dist", ".gate", "target"].includes(n));
  const cls = classifyTopLevel(top, manifest);
  assert.deepEqual(cls.unclassified, []);
  assert.deepEqual(cls.both, []);
  assert.deepEqual(cls.stale, []);
  assert.equal(createHash("sha256").update("amalgative").digest("hex").length, 64);
});
