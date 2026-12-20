import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The rules the public repository's workflows must keep:
 * - pull-request workflows read no secrets and never use pull_request_target;
 * - only GitHub-owned actions (`actions/*`) are used;
 * - no legacy hosting, dl.amalgative.com, SSH deploy keys, or private accounts appear;
 * - default token is read-only; write permissions sit only on publish / deploy jobs;
 * - jobs run unasked only on https://github.com/amalgative/Redline.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const DIR = resolve(HERE, "../.github/workflows");
const FILES = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).sort();
const text = (f: string) => readFileSync(join(DIR, f), "utf8");
const PUBLIC_REPO = "amalgative/Redline"; // self-repo-name-ok

type Y = string | number | boolean | null | Y[] | { [k: string]: Y };
interface Line {
  indent: number;
  text: string;
}

function scalar(s: string): Y {
  const t = s.trim();
  if (t.startsWith("[") && t.endsWith("]")) {
    const inner = t.slice(1, -1).trim();
    return inner ? inner.split(",").map((x) => scalar(x)) : [];
  }
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
  if (t === "true" || t === "false") return t === "true";
  if (t === "" || t === "~" || t === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}

function parse(src: string): Y {
  const ls: Line[] = src
    .split("\n")
    .map((raw) => ({ indent: raw.length - raw.trimStart().length, text: raw.trim() }))
    .filter((l) => l.text && !l.text.startsWith("#"));
  let i = 0;
  const block = (indent: number): Y => (ls[i]!.text.startsWith("-") ? seq(indent) : map(indent));
  const value = (rest: string | undefined, indent: number): Y => {
    if (rest === undefined || rest === "") return i < ls.length && ls[i]!.indent > indent ? block(ls[i]!.indent) : null;
    if (/^[|>][-+]?$/.test(rest)) {
      const body: string[] = [];
      while (i < ls.length && ls[i]!.indent > indent) body.push(ls[i++]!.text);
      return body.join(rest.startsWith(">") ? " " : "\n");
    }
    return scalar(rest);
  };
  function map(indent: number): Y {
    const o: { [k: string]: Y } = {};
    while (i < ls.length && ls[i]!.indent === indent && !ls[i]!.text.startsWith("- ") && ls[i]!.text !== "-") {
      const m = /^([^:]+?):(?:\s+(.*))?$/.exec(ls[i]!.text);
      if (!m) throw new Error(`cannot read line: ${ls[i]!.text}`);
      i++;
      o[m[1]!.replace(/^["']|["']$/g, "")] = value(m[2], indent);
    }
    return o;
  }
  function seq(indent: number): Y {
    const a: Y[] = [];
    while (i < ls.length && ls[i]!.indent === indent && (ls[i]!.text.startsWith("- ") || ls[i]!.text === "-")) {
      const rest = ls[i]!.text.slice(1).trim();
      if (rest === "") {
        i++;
        a.push(block(ls[i]!.indent));
      } else if (/^[A-Za-z_][\w-]*:(\s|$)/.test(rest)) {
        ls[i] = { indent: indent + 2, text: rest };
        a.push(map(indent + 2));
      } else {
        i++;
        a.push(scalar(rest));
      }
    }
    return a;
  }
  return block(0);
}

type Step = { uses?: string; run?: string; name?: string; with?: Record<string, Y>; env?: Record<string, Y>; if?: string };
type Job = { if?: string; needs?: string | string[]; permissions?: Record<string, string>; steps?: Step[]; [k: string]: Y | undefined };
type Workflow = { name: string; on: Record<string, Y>; permissions?: Record<string, string>; jobs: Record<string, Job> };

const WF: Record<string, Workflow> = Object.fromEntries(FILES.map((f) => [f, parse(text(f)) as unknown as Workflow]));
const jobsOf = (f: string) => Object.entries(WF[f]!.jobs);
const stepsOf = (f: string) => jobsOf(f).flatMap(([, j]) => j.steps ?? []);
const code = (f: string) =>
  text(f)
    .split("\n")
    .filter((l) => !/^\s*#/.test(l))
    .join("\n");

const PR_TRIGGERS = ["pull_request", "pull_request_target"];
const runsOnPullRequest = (f: string) => PR_TRIGGERS.some((t) => t in (WF[f]!.on ?? {}));

test("⚠ the instrument reads every workflow whole", () => {
  assert.deepEqual(FILES, ["gate.yml", "linux.yml", "macos.yml", "verapdf.yml", "web-deploy.yml", "windows.yml"]);
  for (const f of FILES) {
    assert.ok(Object.keys(WF[f]!.on ?? {}).length > 0, `${f}: no triggers read`);
    assert.ok(jobsOf(f).length > 0, `${f}: no jobs read`);
    for (const [name, job] of jobsOf(f)) {
      assert.ok((job.steps ?? []).length > 0, `${f} ${name}: no steps read`);
    }
  }
});

test("⛔ triggers match the public CI/release pattern", () => {
  assert.deepEqual(WF["gate.yml"]!.on, { push: { branches: ["main"] }, pull_request: null, workflow_dispatch: null });
  for (const f of ["linux.yml", "macos.yml", "windows.yml"]) {
    const on = WF[f]!.on;
    assert.deepEqual(Object.keys(on).sort(), ["push", "workflow_dispatch"], f);
    assert.deepEqual(on.push, { tags: ["v*"] }, f);
  }
  assert.deepEqual(WF["web-deploy.yml"]!.on, {
    workflow_run: { workflows: ["gate"], types: ["completed"], branches: ["main"] },
    workflow_dispatch: null,
  });
});

test("⛔⛔ secrets: PR workflows read none, no pull_request_target, only updater signing secrets", () => {
  const pr = FILES.filter(runsOnPullRequest);
  assert.deepEqual(pr, ["gate.yml", "verapdf.yml"]);
  for (const f of pr) assert.deepEqual(code(f).match(/secrets\.[A-Za-z_]+/g) ?? [], [], f);
  for (const f of FILES) assert.ok(!("pull_request_target" in WF[f]!.on), f);
  const read = new Set(FILES.flatMap((f) => [...code(f).matchAll(/secrets\.([A-Za-z_]+)/g)].map((m) => m[1]!)));
  assert.deepEqual([...read].sort(), ["TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"]);
});

test("⛔ nothing private-only is published in workflows", () => {
  for (const f of FILES) {
    const t = text(f);
    const forbiddenWords = [
      /KERNEL_DEPLOY_KEY/,
      new RegExp("dream" + "host", "i"),
      new RegExp("dream" + "\\.io", "i"),
      /dl\.amalgative\.com/,
      /ssh-keyscan/,
      /insteadOf/,
      /rsync/,
      /\.ssh\//,
    ];
    for (const word of forbiddenWords) {
      assert.doesNotMatch(t, word, `${f} holds ${word}`);
    }
  }
});

test("⛔ least privilege, repo guards, and GitHub-owned actions only", () => {
  for (const f of FILES) assert.deepEqual(WF[f]!.permissions, { contents: "read" }, f);

  const writers: string[] = [];
  for (const f of FILES) {
    for (const [name, job] of jobsOf(f)) {
      const p = job.permissions ?? {};
      if (Object.values(p).includes("write")) writers.push(`${f}:${name} ${JSON.stringify(p)}`);
    }
  }
  assert.deepEqual(writers.sort(), [
    'linux.yml:publish {"contents":"write","actions":"read"}',
    'macos.yml:publish {"contents":"write","actions":"read"}',
    'web-deploy.yml:deploy {"pages":"write","id-token":"write"}',
    'windows.yml:publish {"contents":"write","actions":"read"}',
  ]);

  const checkouts = FILES.flatMap((f) => stepsOf(f).filter((s) => String(s.uses ?? "").startsWith("actions/checkout@")).map((s) => [f, s] as const));
  assert.ok(checkouts.length >= 6);
  for (const [f, s] of checkouts) assert.equal(s.with?.["persist-credentials"], false, f);

  for (const f of FILES) {
    const jobs = WF[f]!.jobs;
    const guarded = (name: string): boolean => {
      const j = jobs[name]!;
      if (String(j.if ?? "").includes(`github.repository == '${PUBLIC_REPO}'`)) return true;
      const needs = j.needs === undefined ? [] : Array.isArray(j.needs) ? j.needs : [j.needs];
      return needs.length > 0 && needs.every((n) => guarded(String(n)));
    };
    for (const name of Object.keys(jobs)) assert.equal(guarded(name), true, `${f}: ${name}`);
  }

  const uses = FILES.flatMap((f) => stepsOf(f).map((s) => s.uses).filter(Boolean) as string[]);
  assert.ok(uses.length >= 10);
  for (const u of uses) assert.match(u, /^actions\/[a-z-]+@v\d+$/, u);
});

test("⛔ release publish jobs check gate-passed, download artifacts, and never run npm ci; linux stages package licences", () => {
  const linuxRuns = (WF["linux.yml"]!.jobs.build!.steps ?? []).map((s) => String(s.run ?? ""));
  const sidecarIdx = linuxRuns.findIndex((r) => r.includes("npm run ocr:sidecar"));
  const licIdx = linuxRuns.findIndex((r) => r.includes("npm run licences:packages"));
  const buildIdx = linuxRuns.findIndex((r) => r.includes("npm run tauri build"));
  assert.ok(sidecarIdx >= 0 && licIdx > sidecarIdx && buildIdx > licIdx, "linux.yml must run ocr:sidecar then licences:packages before tauri build");

  for (const f of ["linux.yml", "macos.yml", "windows.yml"]) {
    const pub = WF[f]!.jobs.publish!;
    assert.equal(pub.needs, "build", f);
    assert.equal(pub.if, `github.repository == '${PUBLIC_REPO}' && github.ref_type == 'tag' && !inputs.ref`, f);
    const runs = (pub.steps ?? []).map((s) => String(s.run ?? ""));
    const gate = runs.findIndex((r) => r.includes('tools/ciChecks.mjs gate-passed "$GITHUB_SHA"'));
    const publish = runs.findIndex((r) => r === "node tools/publish.mjs");
    assert.ok(gate >= 0, f);
    assert.ok(publish > gate, f);
    assert.deepEqual(runs.filter((r) => /\bnpm (ci|install)\b/.test(r)), [], f);
  }

  const webBuild = WF["web-deploy.yml"]!.jobs.build!;
  assert.match(String(webBuild.steps?.find((s) => String(s.run ?? "").includes("pdf.worker"))?.run ?? ""), /pdf\\\.worker\\\.min-/);
});
