#!/usr/bin/env node
/**
 * **What is behind, and by how much** — installed versions against the registry.
 *
 * ## ⚠⚠ WHY THIS IS A TOOL AND NOT A TEST
 *
 * It talks to the network. A test that does would fail offline, fail on a slow
 * registry, and fail on a machine behind a proxy — *and a gate that fails for
 * reasons unrelated to the code is one people learn to ignore.* The gate's job
 * is to answer questions about this repository. Asking npm what exists in the
 * world is a different question, on a different cadence.
 *
 * ⚠ Its companion `deps-checked.json` + `depsFreshness.test.ts` guard the RITUAL
 * (has anyone looked lately); this answers the FACT (what is behind now).
 *
 * ## ⚠⚠⚠ A NEWER VERSION IS NOT ALWAYS INSTALLABLE
 *
 * Measured 2026-09-05: pdfjs-dist 5 and 6 both call `Promise.try`, which Node
 * v22.23.1 does not have — **including their `legacy` builds** — while their
 * `engines` field claims `>=22.13.0`. `npm install` succeeded and 88 tests died
 * at runtime. So this prints what is behind; it does **not** claim any of it can
 * be adopted. See `docs/PDFJS_VERSION.md`.
 *
 *     node tools/dep-check.mjs              # everything behind
 *     node tools/dep-check.mjs --major      # only major-version gaps
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const MAJOR_ONLY = process.argv.includes("--major");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };

const installed = (name) => {
  try {
    return JSON.parse(readFileSync(`node_modules/${name}/package.json`, "utf8")).version;
  } catch {
    return null;
  }
};

/** ⚠ One `npm view` per package, sequential. Slower than a batch and far easier
 *  to read when one of them fails — which is the failure worth seeing. */
const latest = (name) => {
  try {
    return execFileSync("npm", ["view", name, "version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 20_000,
    }).trim();
  } catch {
    return null;
  }
};

const major = (v) => Number(String(v).split(".")[0]);
const rows = [];
for (const name of Object.keys(deps).sort()) {
  const have = installed(name);
  const want = latest(name);
  if (!have || !want || have === want) continue;
  const gap = major(want) - major(have);
  if (MAJOR_ONLY && gap < 1) continue;
  rows.push({ name, have, want, gap, range: deps[name] });
}

if (!rows.length) {
  console.log("dep-check: everything installed is the latest published version.");
} else {
  console.log(`dep-check: ${rows.length} package(s) behind\n`);
  for (const r of rows) {
    const flag = r.gap >= 1 ? `  ⚠ ${r.gap} MAJOR behind` : "";
    console.log(`  ${r.name.padEnd(24)} ${r.have.padEnd(12)} → ${r.want.padEnd(12)} range ${r.range}${flag}`);
  }
  /*
   * ⚠ The range matters as much as the number. A caret pins the MAJOR, so a
   * package one major behind can never be reached by `npm update` — which is
   * exactly how `pdfjs-dist` sat on `^4` from the first commit while 5 and 6
   * shipped. A gap that `npm update` cannot close needs a person.
   */
  const capped = rows.filter((r) => r.gap >= 1 && /^\^/.test(r.range));
  if (capped.length) {
    console.log(
      `\n⚠ ${capped.length} of these are behind by a MAJOR and pinned with a caret, so\n` +
        "  `npm update` will never reach them: " +
        capped.map((r) => r.name).join(", "),
    );
  }
  console.log(
    "\n⚠ Behind is not the same as adoptable. Check the runtime it needs before\n" +
      "  planning an upgrade — see docs/PDFJS_VERSION.md for one that is blocked\n" +
      "  by Node despite an engines field that says otherwise.",
  );
}
