/**
 * Run every probe in this directory, in sequence, and summarise.
 *
 * Sequentially on purpose: each probe drives a browser against the one dev
 * server, and two of them open a second document. Running them concurrently
 * would interleave documents and tabs in the same app instance.
 *
 *   PW_MODULES=~/.cache/pw/node_modules node tools/canvas-drive/run-all.mjs
 *
 * ⚠ This line said `/tmp/pw/node_modules` until 2026-08-26. `/tmp` does not
 * survive a reboot, so that path was empty and every probe exited 2 —
 * SKIP (setup). The runner is right to exit 1 on a skip; the RUNBOOK was wrong,
 * and a runbook that sends you to an empty directory reads as "the probes are
 * broken". Measured location: `~/.cache/pw/node_modules`, browser in
 * `~/.cache/ms-playwright/chromium-1228`.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { fileURLToPath } from "node:url";
import { parseRequirement } from "../probeRequirement.mjs";

const dir = fileURLToPath(new URL(".", import.meta.url));
/**
 * ⚠ `--only <substring>` runs the matching probes and nothing else. Added
 * 2026-09-10 so the requirement logic below could be EXERCISED without a
 * 40-minute suite — a guard nobody can afford to run is a guard nobody runs.
 * ⚠⚠ It prints what it filtered to. A run that silently covered three probes
 * and reported "3/3 passed" is the shape this whole file exists to prevent.
 */
const onlyAt = process.argv.indexOf("--only");
const only = onlyAt > -1 ? process.argv[onlyAt + 1] : null;
const all = readdirSync(dir)
  .filter((f) => f.startsWith("probe-") && f.endsWith(".mjs"))
  .sort();
const probes = only ? all.filter((f) => f.includes(only)) : all;
if (only) console.log(`--only ${only}: ${probes.length} of ${all.length} probe(s) — THIS RUN IS NOT THE SUITE.`);
if (probes.length === 0) {
  console.log("no probes matched; nothing was checked");
  process.exit(1);
}

/**
 * ## ⚠⚠⚠ A PROBE THIS RUNNER CANNOT RUN MUST STILL BE VISIBLE HERE
 *
 * `probe-h127-tworoom.mjs` needs a self-hosted collaboration server, which is
 * another repo's product and not part of this harness. Before 2026-09-10 the
 * answer was "run it by hand" — and CLAUDE.md is explicit about what that
 * produces: **a dark gate cannot be triaged as low-risk, because the
 * correlation between WHY a gate is dark and WHAT it would have caught is
 * zero.** That one was dark for a day and caught §H12.7 in it.
 *
 * ⚠⚠ So a requirement is DECLARED in the probe and TESTED here, never trusted:
 *
 *   @requires-tcp <host:port>   a socket this runner opens to decide
 *   @requires-bin <program>     a program this runner starts (`<program> --version`) to decide
 *   @requires <id> · <reason>   what to say, and the name to acknowledge it by
 *
 * ⚠ `@requires-bin` was added 2026-09-17 for `probe-pdfa.mjs`, which validates the
 * file it saved with veraPDF and FAILS rather than pass unvalidated. Without a
 * declared requirement a host lacking veraPDF would show that as a product
 * failure (the Linux session's point); with one it is NOT RUN, named, and still
 * fails the run unless acknowledged. ⚠ A `@requires` with neither `-tcp` nor
 * `-bin` is never satisfied, so it is always NOT RUN — declare how to check.
 *
 * ▶ On a host where the socket answers, the probe runs in the suite like any
 * other — which is the point. Only a genuinely absent dependency reports NOT
 * RUN, and **that still fails the run** unless somebody names it:
 *
 *   AMED_PROBES_WITHOUT=collab node tools/canvas-drive/run-all.mjs
 *
 * ⚠ Naming it is the whole design. `AMED_PROBES_WITHOUT=1` would let one
 * acknowledgement cover a requirement added later that nobody has considered —
 * the same failure as a blanket exemption, which `sourceHygiene` refuses for
 * the same reason. ⚠ Precedent: `drive.mjs`'s `AMED_DRIVE_UNVERIFIED_SERVER`,
 * for a guard that cannot answer on a given host.
 */
const acknowledged = new Set(
  (process.env.AMED_PROBES_WITHOUT ?? "")
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean),
);

/**
 * Read a probe's declared requirement out of its own header.
 * ⚠ The parsing lives in `tools/probeRequirement.mjs` so it can be TESTED: it accepts a tag
 * only as a declaration on its own comment line, never a mention in prose (2026-10-01 —
 * two collaboration probes were NOT RUN because their headers QUOTED a dropped tag).
 */
function requirementOf(file) {
  return parseRequirement(readFileSync(dir + file, "utf8"));
}

/** Does something answer on host:port? ⚠ A connect, not a ping — the question
 *  is whether the PRODUCT is listening, and nothing else can answer that. */
const reachable = (host, port) =>
  new Promise((resolve) => {
    const sock = createConnection({ host, port });
    const done = (v) => {
      sock.destroy();
      resolve(v);
    };
    sock.setTimeout(1500);
    sock.on("connect", () => done(true));
    sock.on("timeout", () => done(false));
    sock.on("error", () => done(false));
  });

/** Does a program start? The same places a probe looks — PATH, then Homebrew's two prefixes. */
const runnable = (name) =>
  [name, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`].some(
    (bin) => spawnSync(bin, ["--version"], { encoding: "utf8" }).status === 0,
  );

const results = [];
for (const p of probes) {
  const req = requirementOf(p);
  if (req) {
    const up = req.host ? await reachable(req.host, req.port) : req.bin ? runnable(req.bin) : false;
    if (!up) {
      console.log(`\n⚠ NOT RUN  ${p}\n   needs ${req.why}${req.host ? ` (nothing on ${req.host}:${req.port})` : req.bin ? ` (${req.bin} does not start here)` : ""}`);
      results.push({ p, code: 3, req });
      continue;
    }
    console.log(`\n▶ ${p} — ${req.why} is up; running it`);
  }
  /**
   * ⚠ `--import tsx` for every probe. `probe-occlusion.mjs` imports the app's own
   * `toolList.ts` rather than scraping it with a regex — a scrape got the count
   * wrong in the flattering direction — and a plain `node` cannot load a `.ts`.
   * Harmless for the probes that do not need it.
   */
  const r = spawnSync(process.execPath, ["--import", "tsx", dir + p], {
    stdio: "inherit",
    env: process.env,
  });
  // 2 means the harness could not start (no dev server, no playwright) — that is
  // a setup problem, not a failing feature, and it must not read as a pass.
  results.push({ p, code: r.status ?? 1 });
}

console.log("\n────────────────────────────────────────");
for (const { p, code, req } of results) {
  const label =
    code === 0 ? "PASS"
    : code === 2 ? "SKIP (setup)"
    : code === 3 ? `NOT RUN (needs ${req.id})`
    : "FAIL";
  console.log(`  ${label}  ${p}`);
}
const failed = results.filter((r) => r.code === 1).length;
const skipped = results.filter((r) => r.code === 2).length;
const notRun = results.filter((r) => r.code === 3);
const unacked = notRun.filter((r) => !acknowledged.has(r.req.id));
console.log(
  `\n${results.length - failed - skipped - notRun.length}/${results.length} probes passed` +
    `${skipped ? `, ${skipped} could not start` : ""}` +
    `${notRun.length ? `, ${notRun.length} not run` : ""}.`,
);

/**
 * ⚠⚠ AN UNACKNOWLEDGED NOT-RUN FAILS THE RUN, and the message says how to
 * acknowledge it AND what that costs. A runner that exited 0 here would turn
 * "this gate needs a server" into "this gate does not exist", which is the
 * whole failure mode.
 */
if (unacked.length > 0) {
  console.log(`\n⛔ ${unacked.length} probe(s) were NOT RUN and nobody said so:`);
  for (const r of unacked) console.log(`   ${r.p} — needs ${r.req.why}`);
  console.log(
    `\n   Start it, or acknowledge it by NAME — which records that this run is\n` +
      `   not evidence about that gate:\n\n` +
      `     AMED_PROBES_WITHOUT=${[...new Set(unacked.map((r) => r.req.id))].join(",")} \\\n` +
      `       node tools/canvas-drive/run-all.mjs\n`,
  );
}
if (notRun.length > 0 && unacked.length === 0) {
  console.log(
    `\n⚠ ${notRun.length} probe(s) acknowledged as not run (${[...new Set(notRun.map((r) => r.req.id))].join(", ")}).\n` +
      `  This run is NOT evidence about ${notRun.length === 1 ? "that gate" : "those gates"}.`,
  );
}
process.exit(failed || skipped || unacked.length ? 1 : 0);
