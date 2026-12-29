/**
 * The shared harness for driving canvas tools with REAL mouse events.
 *
 * See README.md for why this exists (HANDOFF trap 10 is a fact about a harness,
 * not about the app) and for the traps that produced false findings first.
 *
 * Every probe in this directory is the same four moves:
 *
 *   const d = await open();                       // browser + sample.pdf
 *   await d.arm("Dynamic Fill");                  // Tools ▸ Measure ▸ …
 *   await d.clickCanonical(159, 198);             // a real mouse event
 *   d.check(cond, "what should be true");         // …then report()
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * public/sample.pdf page 1 — 612 × 792, and the shapes its content stream draws.
 *
 * ⚠⚠ THE PAGES ARE NOT ALL THIS SIZE. Page 2 is 792 × 612 (landscape) and page 3
 * is 1728 × 2592. Mapping a canonical point through the wrong nominal size still
 * lands *somewhere on the sheet*, so clicks appear to work — what it corrupts is
 * the SCALE, and therefore any length the click describes. It cost this
 * directory an hour: a matchline drawn on page 2 came out a different length
 * from its partner on page 1, `solveStitch` refused the pairing as a
 * `length-mismatch`, and the panel reported the sheet as unplaceable. Pass
 * `{ size: PAGE_2 }` to every click on a page that is not page 1.
 */
export const PAGE = { w: 612, h: 792 };
/** public/sample.pdf page 2 — landscape, and drawn in BLUE rather than red. */
export const PAGE_2 = { w: 792, h: 612 };
/** `1 0 0 1 73.44 142.56 cm`, a 171.36 × 110.88 path, stroked `2 w`. */
export const RECT = { x: 73.44, y: 142.56, w: 171.36, h: 110.88, stroke: 2 };
/** The circle: centre (440.64, 237.6), r 36.72, stroked `2 w`. */
export const CIRCLE = { cx: 440.64, cy: 237.6, r: 36.72, stroke: 2 };

/**
 * ⚠ `~/.cache/ms-playwright` is searched too, and BOTH browser layouts are
 * tried. The default `/opt/pw-browsers` does not exist on this machine, the
 * browser playwright had already downloaded lives under `~/.cache/ms-playwright`,
 * and newer downloads unpack to `chrome-linux64/` rather than `chrome-linux/`.
 * Missing either meant `findChrome` returned undefined, playwright fell back to
 * its own missing default, and all seven probes failed with a "browser is not
 * installed" banner that reads like the harness is broken rather than the path
 * being wrong. Cost ten minutes and one wrong conclusion.
 */
function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    "/opt/pw-browsers",
    process.env.HOME ? `${process.env.HOME}/.cache/ms-playwright` : undefined,
  ].filter((r) => r && existsSync(r));
  for (const root of roots) {
    for (const d of readdirSync(root).filter((x) => x.startsWith("chromium-"))) {
      for (const leaf of ["chrome-linux/chrome", "chrome-linux64/chrome"]) {
        const p = `${root}/${d}/${leaf}`;
        if (existsSync(p)) return p;
      }
    }
  }
  return undefined;
}

/**
 * ⚠ `NODE_PATH` does NOT work here: Node ignores it for ESM `import`. An
 * out-of-tree install has to go through `createRequire`, which is why
 * `PW_MODULES` exists rather than the NODE_PATH the rest of the world documents.
 * ⚠ playwright's entry is CJS, so a dynamic import puts the exports on
 * `.default` — destructuring `chromium` off the namespace yields undefined and
 * fails a line later at `.launch()`, not at the import.
 */
async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    try {
      const req = createRequire(import.meta.url);
      const entry = req.resolve("playwright", { paths: [process.env.PW_MODULES || ""] });
      const mod = await import(pathToFileURL(entry).href);
      return mod.chromium ? mod : mod.default;
    } catch {
      console.error("playwright is not resolvable. It is deliberately NOT a project");
      console.error("dependency — install it anywhere and point PW_MODULES at it:");
      // ⚠ NOT /tmp/pw. `/tmp` here is a shared tmpfs that gets cleaned, so the
      // install vanishes between sessions and this very message prints again.
      // `~/.cache/pw` is on /var and survives — README.md says the same.
      console.error("  npm i playwright --prefix ~/.cache/pw");
      console.error("  PW_MODULES=~/.cache/pw/node_modules node tools/canvas-drive/<probe>.mjs");
      process.exit(2);
    }
  }
}

/**
 * This repo's root, derived from THIS FILE's own location — never a constant.
 *
 * ⚠ `new URL(…, import.meta.url)` is safe HERE and not inside `open()`, which
 * declares `const URL` for the dev-server address and shadows the global.
 */
const REPO_ROOT = (() => {
  const p = fileURLToPath(new URL("../../", import.meta.url));
  try {
    return realpathSync(p);
  } catch {
    return p.replace(/\/$/, "");
  }
})();

/**
 * Every process this user can see listening on `port`, with its cwd and argv.
 *
 * ⚠ Matched on the PORT, not the address: vite binds `[::1]` only, so a filter
 * that expects `127.0.0.1` finds nothing and the guard would report "no server"
 * against one that is plainly running — the same mistake the `localhost` note
 * below was written for.
 */
/**
 * ⚠⚠⚠ **macOS HAS NO `/proc` AND NO `ss`, SO THE IDENTITY GUARD COULD NEVER
 * ANSWER HERE — every probe on a Mac refused (exit 2) or ran UNVERIFIED.**
 *
 * That is not a theoretical gap. On 2026-09-09 the preview tool served
 * `amalgative-editor@0.1.0` — the 879-commit-stale sibling checkout — on this
 * repo's own port, which is the exact collision this guard exists for, and the
 * guard could not say so because `ss` is not on the machine. **A guard that
 * cannot run on the host you are on is indistinguishable from no guard**, and
 * `AMED_DRIVE_UNVERIFIED_SERVER=1` was the only way forward: every Mac probe
 * result would have carried the stamp saying it is not evidence.
 *
 * `lsof` answers the SAME question — the cwd of the process listening on the
 * port — so the signal is unchanged and only the instrument differs. Two calls,
 * because `lsof -i` reports the socket and not the cwd:
 *   `lsof -nP -iTCP:<port> -sTCP:LISTEN -Fpn`  → the pids
 *   `lsof -a -p <pid> -d cwd -Fn`              → that pid's cwd
 *
 * ⚠ Every caveat on the Linux path still applies verbatim, including the
 * false-pass hole: this answers *same TREE*, never *same CODE* or *same vite
 * root*.
 */
function listenersOnDarwin(port) {
  let out;
  try {
    out = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fpn"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    // ⚠ lsof exits non-zero when NOTHING matches, which is not the same as lsof
    // being missing — both land here, and the message says so rather than
    // asserting which.
    return { error: `\`lsof\` found no listener on port ${port} (or is not installed)` };
  }
  const pids = new Set();
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pids.add(Number(line.slice(1)));
  }
  if (!pids.size) {
    return { error: `\`lsof\` shows no pid listening on port ${port} that this user can see` };
  }
  const found = [];
  for (const pid of pids) {
    let cwd = null;
    let cmd = "";
    try {
      const raw = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      // ⚠ The `n` line, not the last line: `-Fn` still emits the `p` and `f`
      // records, so a naive tail reads `fcwd` as a path and every comparison
      // fails for a reason that looks like a foreign repo.
      const n = out2n(raw);
      if (n) cwd = realpathSync(n);
    } catch {
      /* another user's process, or one that exited between the two calls */
    }
    try {
      cmd = execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
    } catch {
      /* same */
    }
    found.push({ pid, cwd, cmd });
  }
  if (!found.some((f) => f.cwd)) {
    return { error: `lsof could not read the cwd of pid(s) ${found.map((f) => f.pid).join(", ")}`, found };
  }
  return { found };
}

/** The first `n` record out of `lsof -F` output. `null` when there is none. */
function out2n(raw) {
  for (const line of raw.split("\n")) {
    if (line.startsWith("n")) return line.slice(1);
  }
  return null;
}

function listenersOn(port) {
  // ⚠ Dispatch on the PLATFORM, not on whether `ss` happens to exist: a Mac
  // with `ss` installed from coreutils-alikes would take the Linux path and
  // then fail on /proc, reporting "unreadable cwd" for a machine that simply
  // has no /proc at all.
  if (process.platform === "darwin") return listenersOnDarwin(port);
  let out;
  try {
    out = execFileSync("ss", ["-ltnpH"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return { error: "`ss` did not run, so the listening process cannot be identified" };
  }
  const pids = new Set();
  for (const line of out.split("\n")) {
    // LISTEN 0 511 [::1]:1420 [::]:* users:(("node",pid=2153055,fd=31))
    const local = line.trim().split(/\s+/)[3];
    if (!local || !local.endsWith(`:${port}`)) continue;
    for (const m of line.matchAll(/pid=(\d+)/g)) pids.add(Number(m[1]));
  }
  if (!pids.size) {
    return { error: `\`ss -ltnpH\` shows no pid listening on port ${port} that this user can see` };
  }
  const found = [];
  for (const pid of pids) {
    let cwd = null;
    let cmd = "";
    try {
      const raw = readlinkSync(`/proc/${pid}/cwd`);
      cwd = realpathSync(raw);
    } catch {
      /* another user's process, or one that exited between the two calls */
    }
    try {
      cmd = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim();
    } catch {
      /* same */
    }
    found.push({ pid, cwd, cmd });
  }
  if (!found.some((f) => f.cwd)) {
    return { error: `/proc/<pid>/cwd is unreadable for pid(s) ${found.map((f) => f.pid).join(", ")}`, found };
  }
  return { found };
}

/**
 * ⚠⚠⚠ **WHICH APPLICATION IS ANSWERING ON THAT PORT — REFUSE IF IT IS NOT THIS ONE.**
 *
 * Three sibling products share this machine and all three pin their dev server
 * to 1420, so the collision is STRUCTURAL rather than a mistake somebody made.
 * ✅ Measured, not inherited from the README — grepping `"devUrl"` across every
 * sibling's `src-tauri/tauri.conf.json` on 2026-09-07 gives
 * `http://localhost:1420` for Redline, Amalgative Draft AND Amalgative Sequence
 * alike.
 *
 * ⚠⚠⚠ **THE LINE ABOVE USED TO SPELL THAT GREP OUT, AND THE GLOB'S STAR-SLASH
 * CLOSED THIS COMMENT — SO `drive.mjs` HAS NOT PARSED SINCE 2026-09-07.** Every
 * probe in the directory imports this file, so EVERY PROBE FAILED TO LOAD, from
 * the moment the dev-server identity guard landed. The guard that exists to stop
 * probes lying silently is what stopped them running at all.
 * ⚠ `HANDOFF.md` records the identical mistake, in the identical form, from the
 * day before: *"the comment quoted a grep pattern containing a star followed by
 * a slash, which ended the comment. A comment is code enough to break a build."*
 * It was written down and then made again, in a different file, by the next
 * commit. `src/engine/testing/probeParse.test.ts` is the instrument that would have said so.
 * Until this guard existed every probe result in this
 * repo's history rested on nobody having had two servers up at once — and that
 * assumption was FALSE at the moment the guard was written: measured 2026-09-07,
 * `localhost:1420` was `/var/home/dev/Dev/Amalgative Draft` (pid 2153055) and
 * `:1430` — this repo's own `web-verify` port in `.claude/launch.json` — was
 * Draft's too. The default in `open()` pointed at a different product.
 *
 * ⚠⚠ A STATUS CODE CANNOT ANSWER THIS and neither can a fetch of a path: the dev
 * server falls back to `index.html` for every unknown route, so `GET
 * /src/anything.ts` is 200 `text/html` from any of them (README, measured
 * 2026-08-27). The near-clone problem is worse than it looks — `src/ui/common/`
 * is kept BYTE-IDENTICAL across Redline, Draft and Sequence on purpose, so a
 * body check against a file from there would pass on all three.
 *
 * **THE SIGNAL: `/proc/<pid>/cwd` of the process listening on the URL's port,
 * compared for exact equality against `REPO_ROOT`, which is derived from this
 * file's own location.** It answers *"is that server MY TREE"* rather than
 * *"does that page look like mine"* — a page can be made to look like anything,
 * and a title or a `<meta>` would also pass against a stale `dist/` served by
 * something else entirely.
 *
 * ⚠ **NOT a `basename` comparison.** `selfRepoName.test.ts` keys off
 * `basename(ROOT)` and a worktree named `wt-redact` defeated it, passing a red
 * `main` through every gate (CLAUDE.md). Full paths, both realpath'd.
 *
 * ⚠⚠ **WHAT DEFEATS IT — say it plainly, because a guard nobody knows the edge
 * of gets trusted past its evidence:**
 *  1. **cwd is not the same question as vite's `root`.** `vite --root ../other`,
 *     or a `vite.config.ts` naming a different root, serves a FOREIGN tree from
 *     a process whose cwd is this one — and this guard PASSES it. That is the
 *     one false-pass hole left open, and it is not hypothetical for anyone who
 *     scripts a server.
 *  2. **A server that is not a local process in this PID namespace**: a reverse
 *     proxy, a container, a remote host, a different netns. There is no `/proc`
 *     entry to read (or the entry is the proxy's), so the guard cannot answer.
 *     ⚠ It REFUSES in that case rather than shrugging — an unanswerable identity
 *     is not a clean one — and `AMED_DRIVE_UNVERIFIED_SERVER=1` is the way past
 *     it. That variable STAMPS THE OUTPUT, so a run made with it is
 *     self-labelling and can never be quoted as evidence about which app ran.
 *  3. **The listener owned by another user**, where `ss` hides the pid and
 *     `/proc/<pid>/cwd` is EACCES. Also refuses.
 *  4. **Linux only.** `/proc` and `ss` are both assumed.
 *  5. It answers *same TREE*, never *same CODE* — a stale or half-edited server
 *     on this very tree passes here. `assertNotHmrStale()` is the instrument for
 *     that, and it is a different question.
 *
 * ⚠ The legitimate `URL=` override is untouched: the guard reads the port OUT of
 * whatever URL is in play, so `URL=http://localhost:1441/` is checked on 1441.
 *
 * ▶ Exit 2, matching "the harness could not start" — because that is what this
 * is. Exiting 1 would file it as a FAILING FEATURE, which is a different and
 * wrong claim about the product. `run-all.mjs` prints exit 2 as `SKIP (setup)`
 * and still exits 1 overall, so a foreign server cannot read as a pass.
 */
function assertServerIsThisRepo(urlStr) {
  const refuse = (why, extra = []) => {
    console.error(`\n⛔ REFUSING TO DRIVE ${urlStr} — ${why}\n`);
    for (const line of extra) console.error(`  ${line}`);
    console.error(`\n  Expected the serving process's cwd to be exactly:`);
    console.error(`    ${REPO_ROOT}`);
    console.error(`\n  Start THIS repo's server and aim at it:`);
    console.error(`    cd ${JSON.stringify(REPO_ROOT)} && PORT=1441 npm run dev`);
    console.error(`    URL=http://localhost:1441/ node tools/canvas-drive/<probe>.mjs`);
    console.error(
      `\n  (Set AMED_DRIVE_UNVERIFIED_SERVER=1 to drive it anyway. The run is then\n` +
        `   stamped UNVERIFIED and is not evidence about which application ran.)`,
    );
    process.exit(2);
  };

  if (process.env.AMED_DRIVE_UNVERIFIED_SERVER) {
    console.error(
      `\n⚠⚠ IDENTITY GUARD DISABLED (AMED_DRIVE_UNVERIFIED_SERVER is set).\n` +
        `   Nothing has checked that ${urlStr} is this repo. Whatever this run reports,\n` +
        `   it is NOT evidence about which application was driven.\n`,
    );
    return;
  }

  let u;
  try {
    u = new URL(urlStr);
  } catch {
    refuse("that is not a URL this guard can parse");
    return;
  }
  const port = u.port || (u.protocol === "https:" ? "443" : "80");
  const host = u.hostname;
  const isLocal =
    host === "localhost" || host === "::1" || host === "" || host === "::" || /^127\./.test(host) || host === "0.0.0.0";
  if (!isLocal) {
    refuse(`its host is ${host}, which is not a local process — /proc cannot answer for it`, [
      `This guard identifies a server by the cwd of the process listening on the port.`,
      `A remote, proxied or containerised server has no readable /proc entry here.`,
    ]);
    return;
  }

  const res = listenersOn(port);
  if (res.error) {
    refuse(`its identity cannot be established — ${res.error}`, [
      ...(res.found ?? []).map((f) => `pid ${f.pid}: ${f.cmd || "(cmdline unreadable)"}`),
      `An unanswerable identity is not a clean one, so this stops rather than guesses.`,
    ]);
    return;
  }

  const foreign = res.found.filter((f) => f.cwd && f.cwd !== REPO_ROOT);
  if (foreign.length) {
    refuse(`it is served by a DIFFERENT REPOSITORY`, [
      ...foreign.map((f) => `pid ${f.pid} cwd: ${f.cwd}`),
      ...foreign.map((f) => `pid ${f.pid} cmd: ${f.cmd || "(cmdline unreadable)"}`),
      ``,
      `Sibling products pin the same dev-server port, so this is the expected`,
      `collision, not a broken machine. A probe run against that server would`,
      `have reported PASS or FAIL about the WRONG APPLICATION.`,
    ]);
    return;
  }

  // ⚠ Printed on the PASS too, and that is the point: the identity claim has to
  // appear in the run's own output, otherwise a reader has to take it on trust
  // that the guard was even reached.
  const me = res.found.find((f) => f.cwd === REPO_ROOT);
  console.error(`✓ ${urlStr} is this repo — pid ${me.pid}, cwd ${me.cwd}`);
}

/** Launch a browser, open the bundled sample, and return the driver. */
/**
 * Is this MENU-BAR row disabled? — ⚠⚠⚠ never `locator.isDisabled()` for one.
 *
 * `MenuBar.tsx`'s row is `<button className={"menu-item" + (disabled ? " disabled" : "")}>`
 * and never sets the `disabled` property or `aria-disabled`, so Playwright's
 * `isDisabled()` is **false for every row in the menu bar** — including rows the
 * app correctly refuses to run (`run()` checks `item.disabled` and returns).
 *
 * ## ⚠⚠ WHY THIS LIVES HERE — THE TRAP WAS FOUND, DOCUMENTED, AND REPEATED TWICE
 *
 * `probe-erasecontent.mjs` measured it first and wrote a local `rowDisabled`
 * helper with a full explanation. `probe-collabpanel.mjs`, written later, still
 * asserted `!(await row.isDisabled())` as *"no longer a greyed-out stub"* — a
 * check true of every row there is, so it could never fail. And on 2026-09-13
 * `probe-panelchannel.mjs` made the mistake a third time and was caught only
 * because its disabled rows then FAILED to read as disabled.
 * ▶ **A fix that lives as a local helper in one probe is not a fix for the next
 * probe.** One helper, here, imported by all three. CLAUDE.md's copies rule.
 *
 * ⚠ A class is what a user SEES; a click is what they GET. Where it matters,
 * pair this with a behavioural check, as `probe-erasecontent` does.
 */
export async function menuRowDisabled(row) {
  return ((await row.getAttribute("class")) ?? "").split(/\s+/).includes("disabled");
}

async function resolveSelectTrigger(locator) {
  const inner = locator.locator("button.uisel");
  if ((await inner.count()) > 0) return inner.first();
  return locator.first();
}

/**
 * Pick an option from a themeable `<Select>` (`src/ui/common/Select.tsx`) — accepts either
 * a wrapper locator (`<span data-testid="…"><Select /></span>`) or the `button.uisel`
 * combobox directly. `match` may be a string (exact label first, then substring), a RegExp,
 * a 0-based numeric index, or `{ index }` / `{ label }`.
 */
export async function pickSelect(page, locator, match) {
  const trigger = await resolveSelectTrigger(locator);
  await trigger.scrollIntoViewIfNeeded().catch(() => {});
  await trigger.click();
  const popup = page.locator(".uisel-popup").last();
  await popup.waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(40);
  const opts = popup.locator('[role="option"]');
  let target;
  if (typeof match === "number") {
    target = opts.nth(match);
  } else if (match && typeof match === "object" && "index" in match) {
    target = opts.nth(match.index);
  } else {
    const want = match && typeof match === "object" && "label" in match ? match.label : match;
    if (want instanceof RegExp) {
      target = opts.filter({ hasText: want }).first();
    } else {
      const wantStr = String(want);
      const texts = (await opts.allInnerTexts()).map((t) => t.trim());
      const exactIdx = texts.findIndex((t) => t === wantStr);
      target = exactIdx >= 0 ? opts.nth(exactIdx) : opts.filter({ hasText: wantStr }).first();
    }
  }
  await target.dispatchEvent("mousedown");
  await popup.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
}

/** Open a `<Select>`, read all option labels (trimmed), and dismiss with Escape. */
export async function readSelectOptions(page, locator) {
  const trigger = await resolveSelectTrigger(locator);
  await trigger.scrollIntoViewIfNeeded().catch(() => {});
  await trigger.click();
  const popup = page.locator(".uisel-popup").last();
  await popup.waitFor({ state: "visible", timeout: 5000 });
  await page.waitForTimeout(40);
  const texts = (await popup.locator('[role="option"]').allInnerTexts()).map((t) => t.trim());
  await page.keyboard.press("Escape");
  await popup.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(100);
  return texts;
}

/**
 * Pick a colour on a themeable `<ColorField>` (`src/ui/common/ColorField.tsx`).
 * Accepts either a wrapper containing `button.colorfield` or the button directly.
 */
export async function pickColor(page, locator, hex) {
  const inner = locator.locator("button.colorfield");
  const trigger = (await inner.count()) > 0 ? inner.first() : locator.first();
  await trigger.scrollIntoViewIfNeeded().catch(() => {});
  await trigger.click();
  const popup = page.locator(".colorfield-pop").last();
  await popup.waitFor({ state: "visible", timeout: 5000 });
  const norm = hex.toLowerCase();
  const preset = popup.locator(`button.colorfield-sw[aria-label="${norm}"]`).first();
  if ((await preset.count()) > 0) {
    await preset.click();
  } else {
    const inp = popup.locator('input[type="color"]').first();
    await inp.evaluate((el, val) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(el, val);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, norm);
    // Dismiss popup by clicking outside on body corner.
    await page.mouse.click(2, 2);
  }
  await popup.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
}

export async function open({ measurementColumn = false, sample = "sample.pdf", fakeCamera = false, expectSheet = true, expandMarkups = true } = {}) {
  const { chromium } = await loadPlaywright();
  /**
   * ⚠ `localhost`, not `127.0.0.1`. Vite binds `[::1]` only, so a probe aimed at
   * the IPv4 loopback exits 2 with "No dev server" while one is plainly running
   * — a setup failure that reads as a missing dev server. `localhost` lets the
   * browser try both families.
   */
  const URL = process.env.URL || "http://localhost:1420/";

  /**
   * ⚠⚠ BEFORE the browser launches, not after `page.goto` — a probe that has
   * already loaded a foreign app and then complains has burned ~10s of chromium
   * startup to say something it could have said for free. See the guard above
   * for the signal, and for what defeats it.
   */
  assertServerIsThisRepo(URL);

  /**
   * ⚠⚠ **`fakeCamera` is OPT-IN, and that is the whole design of it.** These two
   * flags make Chromium auto-grant camera permission and serve a synthetic
   * rolling pattern instead of hardware — which is what lets §H5's capture
   * dialog be driven at all. **They are NOT added to every probe**: 74 other
   * probes would inherit a changed browser configuration to serve one, and a
   * suite where every run differs from the run before it is not a control.
   *
   * ⚠ `--use-fake-ui-for-media-stream` is what suppresses the permission
   * prompt; without it `getUserMedia` hangs in headless and the probe times out
   * looking like a broken dialog.
   */
  const browser = await chromium.launch({
    executablePath: findChrome(),
    args: [
      "--no-sandbox",
      "--disable-gpu",
      ...(fakeCamera ? ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] : []),
    ],
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });

  /**
   * ⚠ OFF unless `COVERAGE` names a directory, so an ordinary probe run is
   * byte-for-byte the run it always was. See `coverage-report.mjs`.
   *
   * ⚠⚠ `resetOnNavigation: false` is load-bearing: `page.goto` happens BELOW
   * this line, so the default would discard every byte executed during the
   * app's own startup — which is where most wiring runs, and precisely the
   * code this measurement is about.
   */
  if (process.env.COVERAGE) {
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
  }

  /**
   * ⚠ HANDOFF trap 11. pdf.js drives `page.render()` off requestAnimationFrame,
   * which does not fire while nothing is painting — a parked raster looks exactly
   * like a broken feature, and it is what made several rasterizing features look
   * unverifiable. Headless Chromium does paint, but drive rendering off timers
   * anyway so no probe here can ever report trap 11 as a product defect.
   */
  await page.addInitScript(() => {
    window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
  });

  /**
   * ⚠⚠⚠ THE NATIVE FILE PICKERS ARE HIDDEN FROM EVERY PROBE — and this is not optional.
   *
   * Since 2026-09-14 a browser that has `showOpenFilePicker` / `showSaveFilePicker`
   * opens and saves through them (`src/ipc/browserFiles.ts`, owner's call: the web
   * preview is browser-native where it can be). **Playwright's Chromium has them**,
   * and the OS picker they open never raises Playwright's `filechooser` event — so
   * the File ▸ Open below timed out after 60 s, and so would every probe in the
   * suite, all of which open a document this way. Measured on probe-nativefiles'
   * first run, before anything else noticed.
   * ▶ Deleted here, so every probe drives the file-INPUT path — which is exactly what
   * a Firefox or Safari user gets, and keeps that path covered. The native path is
   * `probe-nativefiles.mjs`'s job; it installs fakes in a LATER init script, and init
   * scripts run in the order they were added, so its fakes win.
   */
  await page.addInitScript(() => {
    delete window.showOpenFilePicker;
    delete window.showSaveFilePicker;
  });

  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(e.message));

  try {
    await page.goto(URL, { waitUntil: "domcontentloaded" });
  } catch {
    console.error(`No dev server at ${URL} — start one with \`PORT=1420 npm run dev\`.`);
    await browser.close();
    process.exit(2);
  }
  await page.waitForTimeout(2500);

  /**
   * ⚠⚠ **The licence gate, which stands in front of every probe.**
   *
   * B3/B4 landed the consent gate in all three applications on 2026-08-18, and
   * nothing here was told. The probes then failed at `waitForEvent("filechooser")`
   * with a 30-second timeout — which reads as "the app never opened a picker",
   * when in fact the app never saw the click: the agreement was on top of it.
   *
   * ⚠ Driven, not seeded. Writing an acceptance record into localStorage would
   * be a second implementation of the gate's own format, and when that format
   * changes the seed keeps working while every probe drives a stale build. The
   * gate is also the documented gesture, and this harness exists to take the
   * route a person takes.
   *
   * ⚠ A no-op once accepted — acceptance persists to localStorage in a browser
   * build, but each probe launches a fresh context, so in practice it runs every
   * time.
   * ⛔ AND A NO-OP FOR REDLINE FROM 0.7.5: open source (owner, 2026-10-20), so the
   * licensing module draws no gate and `.eula-scroll` is never there. Kept because
   * it costs nothing when absent and the beta path is still the module's code;
   * `probe-licence.mjs` asserts the absence.
   */
  async function passLicenceGate() {
    const scroller = page.locator(".eula-scroll");
    if (!(await scroller.count())) return;
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    const tick = page.locator("input[type=checkbox]").first();
    await tick.waitFor({ state: "visible", timeout: 5000 });
    // ⚠ Asserted, not assumed: if the scroll did not register the box is still
    // disabled, clicking silently does nothing, and the failure surfaces later
    // somewhere far less informative.
    if (await tick.isDisabled()) {
      throw new Error("the licence gate did not unlock after scrolling to the end");
    }
    await tick.check();
    await page.getByRole("button", { name: /agree and continue/i }).click();
    await scroller.waitFor({ state: "detached", timeout: 10_000 });
    await page.waitForTimeout(500);
  }

  await passLicenceGate();

  /** File ▸ Open, answering the browser file input with the bundled sample. */
  async function openSample() {
    /**
     * File ▸ Open, answering the browser file input with the bundled sample.
     *
     * ⚠⚠ **This replaced "File ▸ Open Test (sample)", which no longer exists.**
     * That item was marked TEMPORARY in the source — "remove once the real Open
     * flow is the only entry point" — and once every picker became the app's own
     * chooser it did nothing a user could not do from Open, so it went. Every
     * probe here loaded its document through it, so all seven would have died
     * together on a menu item nobody was testing.
     *
     * ⚠ Better fidelity, not merely a replacement: the probes now enter through
     * the SAME route a person uses. In the web build that route is a browser file
     * input, which Playwright answers with `filechooser` + `setFiles`.
     */
    const chooser = page.waitForEvent("filechooser", { timeout: 60_000 });
    await page.getByRole("button", { name: "File", exact: true }).click();
    /**
     * ⚠ By its own TEXT, not its accessible name: the row renders its shortcut
     * (Ctrl+O) into the name, so `{ name: /^Open…$/ }` matches nothing and the
     * filechooser event never arrives — a 30s timeout that reads like the app
     * never opened a picker.
     *
     * ⚠⚠⚠ **CLICKED THROUGH A LOCATOR, NOT WITH A RAW DOM `.click()`, AND A
     * `waitForTimeout(300)` IS NOT A SUBSTITUTE.** Measured 2026-09-02:
     * `probe-closeguard.mjs` failed **twice in three full-suite runs**, both
     * times at load average ≥ 34, always here — `filechooser` never arrived —
     * and it passes alone every time. The state itself is fine: driven to zero
     * documents and instrumented, there is exactly ONE enabled `Open…` button of
     * 200×28 and the picker opens on the first attempt.
     *
     * A raw `element.click()` succeeds against a button React has rendered but
     * not yet wired, so under load the click lands on nothing and the only
     * symptom is a wait that never ends. A Playwright locator waits for the
     * element to be actionable before clicking, which is the difference.
     * ⚠ **The event timeout is 60 s rather than 30 for the same measurement, and
     * that is a WAIT, not a retry** — a retry here would paper over a product
     * that genuinely failed to open a picker, which is the thing worth catching.
     */
    const openRow = page.locator("button").filter({ hasText: /^Open…/ }).first();
    try {
      await openRow.waitFor({ state: "visible", timeout: 15_000 });
    } catch {
      throw new Error("File ▸ Open… not found");
    }
    await openRow.click();
    // ⚠ NOT `new URL(..., import.meta.url)`: this module declares `const URL` for
    // the dev-server address, which shadows the global and fails with "URL is not
    // a constructor" — from a line that never mentions the dev server.
    //
    // ⚠⚠ **`fixtures/`, not `public/` — and this was BROKEN from 2026-08-18.**
    // `dc3e8fa` moved every fixture out of `public/` because Vite embeds that
    // directory into the bundle, and 158 MB of client drawings were shipping in
    // every build. The move was right; this line was not updated with it, so all
    // seven probes have been failing on a missing file ever since.
    //
    // ⚠ Nothing caught it, and the reason is worth keeping: this repo had no CI
    // at all until 2026-08-18, so the probes only ever ran when somebody ran
    // them. The same commit broke `amalgative-support`'s screenshot capture the
    // same way, in a repo where the coupling is invisible.
    //
    // ⚠ Honours `AMED_FIXTURES`, like `src/engine/testing/fixtures.ts` — one
    // answer to "where are the fixtures", not two that can disagree.
    const fixtures =
      process.env.AMED_FIXTURES ||
      fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/drive\.mjs$/, "fixtures");
    /**
     * ⚠ `sample` names WHICH committed fixture to drive. It defaults to
     * `sample.pdf`, so every probe written before this keeps its document.
     *
     * ⚠⚠ `multipage.pdf` is the other one, and it exists for a specific reason:
     * `sample.pdf` has two pages, and a two-page column cannot hold an
     * UN-RASTERED visible sheet — page 1's bitmap is cached from single mode
     * before the column exists and page 2's lands before any gesture reaches
     * it. Three probes for the placeholder passed with the feature mutated away
     * because of it (rule 30). Reach for `multipage.pdf` whenever a check needs
     * depth, not just a second page.
     */
    const SAMPLE = `${fixtures}/${sample}`;
    if (!existsSync(SAMPLE)) {
      throw new Error(
        `the fixture is missing: ${SAMPLE}\n` +
          `  Fixtures live in fixtures/ (not public/ — Vite bundles that).\n` +
          `  Point AMED_FIXTURES at them if they are kept elsewhere.`,
      );
    }
    await (await chooser).setFiles(SAMPLE);
    await page.waitForSelector("canvas", { timeout: 30_000 });
    await page.waitForTimeout(6000);
    await assertNotHmrStale();
  }

  /**
   * ⚠⚠⚠ **A DEV SERVER THAT HAS SERVED HMR UPDATES MAKES PROBES LIE SILENTLY.**
   *
   * Vite re-serves an updated module with a cache-busting query —
   * `/src/engine/documents/registry.ts?t=1788562790671`. The app then runs that
   * instance, while a probe's `await import("/src/engine/documents/registry.ts")`
   * (no query) instantiates a **SECOND, EMPTY COPY**.
   *
   * ⚠⚠ The probe does not crash. It reads the fresh copy and reports the app's
   * state as ABSENT — *a silently wrong answer, which is the worst kind.*
   * Measured 2026-09-04: `probe-permsfail` reported `renderers patched 0` and
   * failed for hours; on a restarted server, `patched 1`, 7/7. `probe-redactapply`
   * went from an uncaught exception to 39/39. **Neither probe nor product had
   * changed** — a `git stash` bisect of nine source files reproduced it exactly,
   * which is how long it took to stop blaming the code.
   *
   * ⚠ **5 probes and 20 call sites** use `await import("/src/…")`, so any of them
   * can report a false failure — or a false PASS — against a stale server.
   *
   * ▶ Hard failure, not a warning: this repo has twice been burned by an
   * instruction where a mechanism was needed (the owner, 2026-09-04). A run that
   * cannot be trusted must stop, loudly, naming the fix.
   */
  async function assertNotHmrStale() {
    const stamped = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .filter((u) => /\/src\/.*[?&]t=\d+/.test(u))
        .slice(0, 3)
        .map((u) => u.replace(location.origin, "")),
    );
    if (!stamped.length) return;
    throw new Error(
      "the dev server has served HMR UPDATES, so this run cannot be trusted.\n" +
        "  Vite re-serves edited modules with a ?t= query; the app runs those, while a\n" +
        "  probe's `await import(\"/src/…\")` gets a SECOND, EMPTY instance and reports\n" +
        "  the app's state as absent — a silently wrong answer, not a crash.\n" +
        `  Stamped modules seen: ${stamped.join(", ")}\n` +
        "  RESTART THE DEV SERVER and run again.",
    );
  }

  /*
   * ⚠⚠⚠ **REGISTERED BEFORE `openSample()`, AND IT WAS NOT UNTIL 2026-09-03.**
   * The handler used to sit AFTER this line — so the two failures it exists for,
   * both load-related and both in STARTUP, printed node's raw `TimeoutError`
   * with no checks at all. `probe-optimize` died at
   * `getByRole("button", { name: "File" })` under load average 26 and reported
   * nothing; `probe-closeguard` did the same in `openSample` a day earlier.
   * **A crash handler installed after the code that crashes is not a handler.**
   */
  const ok = [];
  const bad = [];

  /**
   * ⚠⚠⚠ **A PROBE THAT THROWS MUST STILL REPORT WHAT IT ALREADY KNEW.**
   * Measured over 2026-09-02/03, FOUR separate failures reached a human as a
   * bare `TimeoutError` with **no checks printed at all** — a mutant that
   * blanked a page, a mutant that removed a menu row, a mutant that broke the
   * export, and a real defect in `openSample`. Every one of them exited 1, so
   * `run-all.mjs` was right to call them FAIL — but the output was
   * indistinguishable from a harness that could not start, and twice it was read
   * that way. *A guard whose failure mode is a crash cannot be told from a
   * timeout.*
   *
   * ✅ The accumulated checks are printed first now, then the error. The verdict
   * is unchanged — a probe that died has FAILED — but the reader is told which
   * assertions had already passed and which one it fell over on.
   * ⚠ Guarded against re-entry: `report()` may itself be mid-flight when the
   * throw happens, and printing twice is its own confusion.
   */
  let crashed = false;
  const onCrash = (kind) => (err) => {
    if (crashed) return;
    crashed = true;
    console.log(`\n${"FAILED"} — the probe did not finish (${kind})\n`);
    for (const o of ok) console.log("  ✓", o);
    for (const b of bad) console.log("  ✗", b);
    console.log(`\n  ⛔ threw after ${ok.length + bad.length} check(s): ${err?.message ?? err}`);
    if (pageErrors.length) console.log("\nPage errors:\n" + pageErrors.join("\n"));
    process.exit(1);
  };
  process.on("uncaughtException", onCrash("uncaught exception"));
  process.on("unhandledRejection", onCrash("unhandled rejection"));

  await openSample();


  const d = {
    page,
    browser,
    pageErrors,
    check: (cond, msg) => (cond ? ok : bad).push(msg),

    /**
     * ⚠ Not a plain row count. The empty Markups List renders its "No markups
     * yet" message as a `<tr>` of its own, so a bare count starts at 1 and the
     * first markup reads as "grew 1 → 1" — a real pass reported as a failure.
     */
    countRows: () =>
      page
        .locator("tbody tr")
        .evaluateAll((rows) => rows.filter((r) => !/No markups yet/i.test(r.innerText)).length),

    /** The measured quantity on row `i` of the Markups List, or null. */
    async measurementOf(i = 0) {
      const t = await page.locator("tbody tr").nth(i).innerText().catch(() => "");
      const m = t.match(/([\d,]+(?:\.\d+)?)\s*(?:pt²|pt|sq)/);
      return m ? Number(m[1].replace(/,/g, "")) : null;
    },

    async setMarkupsOpen(want = true) {
      const btn = page.locator('button[aria-label="Markups list"]').first();
      if (!(await btn.count())) return false;
      const pressed = (await btn.getAttribute("aria-pressed")) === "true";
      if (pressed !== Boolean(want)) {
        await btn.click();
        await page.waitForTimeout(350);
        const fit = page.locator('button[aria-label="Fit page"]').first();
        if (await fit.count()) {
          await fit.click().catch(() => {});
          await page.waitForTimeout(450);
        }
      }
      return true;
    },

    /**
     * Arm a tool from the Tools menu. Returns whether the menu path resolved —
     * ⚠ `getTool(id)` falls back to Select SILENTLY (HANDOFF trap 12), so a probe
     * that does not confirm the arm cannot tell "the tool did nothing" from "no
     * tool was ever armed". Every probe here asserts on the return value.
     */
    async arm(label, { group = /^Measure/ } = {}) {
      await page.getByRole("button", { name: "Tools", exact: true }).click();
      await page.locator(".menu-dropdown").waitFor({ state: "visible", timeout: 5000 });
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const g = page.locator(".menu-dropdown .menu-parent").filter({
        has: page.locator(".menu-label", { hasText: group }),
      }).first();
      if (await g.count()) {
        await g.hover();
        await page.waitForTimeout(250);
      }
      /**
       * Match against `.menu-label` text rather than the full button accessible
       * name, because items with keyboard shortcuts include the shortcut badge
       * (e.g. `Rectangle R`), which broke `exact: true` and fell through to
       * matching `Rectangle Redact` in an earlier submenu.
       */
      const menuItems = page.locator(".menu-dropdown .menu-item:not(.menu-parent), .menu-submenu .menu-item:not(.menu-parent)");
      const pickExact = async () => {
        const exact = menuItems.filter({
          has: page.locator(".menu-label", { hasText: new RegExp(`^${esc(label)}$`) }),
        });
        return (await exact.count()) ? exact.first() : null;
      };
      const pickRegex = async () => {
        const rx = menuItems.filter({
          has: page.locator(".menu-label", { hasText: new RegExp(label) }),
        });
        return (await rx.count()) ? rx.first() : null;
      };
      let item = await pickExact();
      if (!item) {
        const parents = page.locator(".menu-dropdown .menu-parent");
        const count = await parents.count();
        for (let i = 0; i < count; i++) {
          await parents.nth(i).hover();
          await page.waitForTimeout(220);
          item = await pickExact();
          if (item) break;
        }
      }
      if (!item) {
        if (await g.count()) {
          await g.hover();
          await page.waitForTimeout(220);
        }
        item = await pickRegex();
      }
      if (!item) {
        await page.keyboard.press("Escape");
        return false;
      }
      await item.click();
      await page.waitForTimeout(600);
      return true;
    },

    /**
     * ⚠⚠⚠ **THE PLATFORM'S ACCELERATOR KEY — `Meta` ON macOS, `Control`
     * ELSEWHERE — AND GETTING IT WRONG REPORTS THE PRODUCT BROKEN.**
     *
     * Measured 2026-09-09: two probes written with a literal `Control` failed on
     * a Mac while the product was right. `probe-pageselect` held Control and
     * clicked, which on macOS is the SECONDARY CLICK — it opened a context menu
     * instead of extending the selection, and the panel reads
     * `e.ctrlKey || e.metaKey` and accepts both. `probe-textmarkup` pressed
     * `Control+f` for Find and got nothing.
     *
     * ▶ Use this rather than a literal, so the next probe does not rediscover
     * it: `await page.keyboard.press(`${d.accel}+f`)`.
     */
    accel: process.platform === "darwin" ? "Meta" : "Control",

    /** Whichever tool is armed, per the quick-properties bar's own label. */
    async armedTool() {
      return await page.evaluate(() => {
        const el = [...document.querySelectorAll("*")].find((e) =>
          [...e.childNodes].some((c) => c.nodeType === 3 && /\btool$/i.test(c.nodeValue?.trim() ?? "")),
        );
        return el ? el.innerText.split("\n")[0].trim() : "";
      });
    },

    /**
     * Where the SHEET actually is on screen, in client coordinates — found by
     * reading the raster canvas and taking the bounding box of its white paper
     * against the dark surround.
     *
     * ⚠⚠ THIS REPLACED A MODEL, AND THE MODEL WAS WRONG BY ~2.8% LINEARLY.
     * The first version computed the page box as "fitted and centred":
     * `scale = min(canvasW/612, canvasH/792)`, origin centred. Clicks landed
     * inside big shapes, so it looked right — a fill seeded near a room's middle
     * does not care about a few points. It is DRAWN geometry that exposes it: the
     * cutout probe placed voids at canonical corners and every void came out
     * ~5.6% too big in area, which is a 2.8% linear error squared. Attributing
     * that to the app would have been a false finding against `cutouts.ts`.
     *
     * ⚠ It also makes the mapping survive a layout change, which the model did
     * not: the viewport keeps its world offset across a resize rather than
     * re-centring, so a modelled mapping silently aims at the grey surround once
     * a panel opens — where nothing happens and nothing is reported, which reads
     * exactly like a broken tool. Measuring the paper answers that for free.
     */
    async pageBox() {
      return await page.evaluate(() => {
        /**
         * ⚠ NOT `querySelector("canvas")`. Panels have canvases of their own —
         * the Stitching preview is one — and a panel docked to the left comes
         * FIRST in the DOM, so the bare selector measures the wrong element the
         * moment that panel is open. Take the largest canvas that actually has
         * paper in it: the viewport dwarfs any panel, and "has paper" rejects an
         * empty or schematic one outright.
         */
        const boxOf = (c) => {
          const r = c.getBoundingClientRect();
          if (!r.width || !r.height || !c.width || !c.height) return null;
          const ctx = c.getContext("2d", { willReadFrequently: true });
          if (!ctx) return null;
          const { width: W, height: H } = c;
          const img = ctx.getImageData(0, 0, W, H).data;
          // The sheet is paper-white; the surround is the app's dark canvas colour.
          const isPaper = (i) => img[i] > 200 && img[i + 1] > 200 && img[i + 2] > 200;
          let minX = W, minY = H, maxX = -1, maxY = -1, n = 0;
          // Every 2nd pixel: 4× cheaper, and the box is wanted to the pixel, not
          // the sub-pixel. A missed edge column costs 1px of 500 — 0.2%.
          for (let y = 0; y < H; y += 2) {
            for (let x = 0; x < W; x += 2) {
              if (!isPaper((y * W + x) * 4)) continue;
              n++;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
          // A handful of light pixels is a panel's chrome, not a sheet.
          if (maxX < 0 || n < 500) return null;
          // Canvas pixels → CSS px (they differ under a device pixel ratio ≠ 1).
          const sx = r.width / W;
          const sy = r.height / H;
          return {
            left: r.left + minX * sx,
            top: r.top + minY * sy,
            w: (maxX - minX + 1) * sx,
            h: (maxY - minY + 1) * sy,
          };
        };

        const canvases = [...document.querySelectorAll("canvas")].sort(
          (a, b) =>
            b.getBoundingClientRect().width * b.getBoundingClientRect().height -
            a.getBoundingClientRect().width * a.getBoundingClientRect().height,
        );
        for (const c of canvases) {
          const box = boxOf(c);
          if (box) return box;
        }
        return null;
      });
    },

    /**
     * Wait — BOUNDED — until a sheet has painted, and return its box (or null).
     *
     * ⚠⚠ **A WAIT, NOT A RETRY, AND IT IS NEVER SILENT.** 2026-10-06, preparing 0.7.5:
     * `probe-cutoutdisabled` failed once in a 148-probe run with *"no page found on the
     * canvas"* at its first click, before any product check — and then passed 47 times across
     * two hosts and four conditions (alone, in sequence on one server, under load on each
     * machine). `open()` waited a FIXED six seconds after the canvas appeared and never
     * looked to see whether a sheet had painted.
     * ⚠ Measured on the Linux host the same night: the first paint lands 12–62 ms after the
     * canvas appears, at loads up to 64. So six seconds is not too SHORT — a hundred times
     * over — and what failed was not a slow paint but a sheet that was ABSENT. That is why
     * this does not simply wait longer: it waits, then SAYS what was on screen
     * (`sheetDiagnostics`), so the next occurrence is a named failure with evidence instead
     * of a click landing on nothing.
     * ⚠ When the sheet was not there at the first look and arrived later, that is printed —
     * a harness that quietly absorbs a late paint has hidden the very thing being hunted.
     */
    async waitForSheet(timeoutMs = 20_000, what = "the sheet") {
      const t0 = Date.now();
      let looks = 0;
      for (;;) {
        const box = await d.pageBox();
        looks++;
        if (box) {
          const waited = Date.now() - t0;
          if (looks > 1) console.log(`  ⚠ ${what} was NOT painted at the first look — it appeared after ${waited} ms (${looks} looks)`);
          return box;
        }
        if (Date.now() - t0 >= timeoutMs) return null;
        await page.waitForTimeout(100);
      }
    },

    /** What is on screen when no sheet is — for the failure message, never for a check. */
    async sheetDiagnostics() {
      return await page
        .evaluate(() => {
          const a = window.__amed;
          const docs = a?.documents?.getState?.();
          const text = (sel) => (document.querySelector(sel)?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
          return {
            documents: docs?.documents?.length ?? null,
            activeDocId: docs?.activeDocId ?? null,
            currentPage: docs?.documents?.find?.((x) => x.id === docs.activeDocId)?.currentPage ?? null,
            pageCount: docs?.documents?.find?.((x) => x.id === docs.activeDocId)?.pageCount ?? null,
            pageViewMode: a?.settings?.getState?.().settings?.behavior?.pageViewMode ?? null,
            canvases: [...document.querySelectorAll("canvas")].map((c) => {
              const r = c.getBoundingClientRect();
              return `${c.width}x${c.height}@${Math.round(r.width)}x${Math.round(r.height)}`;
            }),
            errorBanner: text(".menubar-error"),
            notice: text(".menubar-notice"),
            startScreen: !!document.querySelector(".start-screen"),
          };
        })
        .catch((e) => ({ unreadable: String(e).slice(0, 120) }));
    },

    /**
     * Canonical (Y-up, from the page box) → client, off the MEASURED sheet.
     *
     * `size` is the page's own dimensions and defaults to page 1's. It is not
     * cosmetic — see the PAGE_2 note above: the wrong size still puts the click
     * on the sheet, and silently scales every distance the click describes.
     */
    async toClient(x, y, size = PAGE) {
      // ⚠ One bounded wait before giving up, and it REPORTS itself if it was needed — see
      // `waitForSheet`. The message keeps its opening words (other notes quote them) and now
      // carries what was on screen instead of asking a question nobody is there to answer.
      const box = (await d.pageBox()) ?? (await d.waitForSheet(5_000, "the sheet (at a click)"));
      if (!box) throw new Error(`no page found on the canvas — is a document open? ${JSON.stringify(await d.sheetDiagnostics())}`);
      const sx = box.w / size.w;
      const sy = box.h / size.h;
      return { x: box.left + x * sx, y: box.top + box.h - y * sy, scale: (sx + sy) / 2 };
    },

    async clickCanonical(x, y, { delay = 60, size = PAGE } = {}) {
      const p = await d.toClient(x, y, size);
      await page.mouse.move(p.x, p.y);
      await page.mouse.down();
      await page.waitForTimeout(delay);
      await page.mouse.up();
      return p;
    },

    async doubleClickCanonical(x, y, { size = PAGE } = {}) {
      const p = await d.toClient(x, y, size);
      await page.mouse.move(p.x, p.y);
      await page.mouse.dblclick(p.x, p.y);
      return p;
    },

    /** Press at a, drag to b, release — the gesture every RegionPickTool wants. */
    async dragCanonical(ax, ay, bx, by, { size = PAGE } = {}) {
      const a = await d.toClient(ax, ay, size);
      const b = await d.toClient(bx, by, size);
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      // ⚠ Intermediate moves are not optional: a down→up with one jump reads as
      // a click, and a drag tool sees no movement at all.
      for (let i = 1; i <= 8; i++) {
        await page.mouse.move(a.x + ((b.x - a.x) * i) / 8, a.y + ((b.y - a.y) * i) / 8);
        await page.waitForTimeout(20);
      }
      await page.mouse.up();
      return { a, b };
    },

    /**
     * The menu-bar error banner's text, or "" when there is none.
     *
     * ⚠⚠ **THIS IS `innerText`, SO IT IS BLIND TO TRUNCATION.** `.menubar-error`
     * is `text-overflow: ellipsis`, a PAINT effect — every character stays in
     * the DOM while the user reads a fraction of them. Measured 2026-08-29: at
     * the app's default 1280px window this returned all 134 characters of a
     * save-failure banner that showed 55. Use it to ask WHETHER a message
     * arrived and WHAT it says; never to ask whether the user can READ it.
     * `probe-savebanner.mjs` measures Range rects against the content box for
     * that, and its CONTROL asserts these two still DISAGREE.
     *
     * ⚠⚠ **THE 2026-08-29 EXAMPLE IS HISTORY, AND THE WARNING IS NOT.** The
     * banner moved to its own row on 2026-08-30 (`.menubar-msgrow`), so at
     * 1280px it now shows all 136 characters and `innerText` happens to agree.
     * **That is a coincidence of this one message at this one width** — at the
     * app's 800px minWidth the same banner shows 124 of 136 and this helper
     * still reports 136. A helper that is right by luck is the more dangerous
     * kind: do not promote it to a legibility check because an example stopped
     * disagreeing.
     */
    error: () => page.evaluate(() => document.querySelector(".menubar-error")?.innerText ?? ""),
    dismissError: async () => {
      await page.locator(".menubar-error").first().click().catch(() => {});
      await page.waitForTimeout(300);
    },

    /** Open an activity-bar panel. ⚠ Do this AFTER every click — it moves the page. */
    async openPanel(name) {
      const aliases = {
        AI: "AI Assistant",
        Huddles: "Collaboration",
        Toolbox: "Takeoff Hanger",
      };
      const names = aliases[name] ? [name, aliases[name]] : [name];
      for (const candidate of names) {
        const b = page.getByRole("button", { name: new RegExp(`^${candidate}$`) }).first();
        if (await b.count()) {
          await b.click();
          await page.waitForTimeout(1500);
          return true;
        }
      }
      return false;
    },

    /** Open the bundled sample again — a second tab, for probes that need two. */
    openSample,

    pickSelect: (locator, match) => pickSelect(page, locator, match),
    readSelectOptions: (locator) => readSelectOptions(page, locator),
    pickColor: (locator, hex) => pickColor(page, locator, hex),

    text: () => page.evaluate(() => document.body.innerText),

    /**
     * Reduce the raster (page) and markup (vector) canvases to a small result,
     * so a probe can measure what a markup DREW against what the page drew
     * under it.
     *
     * ⚠⚠ **A MARKUP IS NOT ON THE CANVAS THE PAGE IS ON.** `CanvasStack` stacks
     * three same-sized canvases in one container — raster z1, markup z2,
     * interaction z3 — so `pageBox`'s "largest canvas" resolves to the RASTER,
     * and a probe that reads it sees no markup at all. That cost real time: an
     * undo/redo pixel diff against it reported *"the markup changed no pixels"*
     * while nine underlines were plainly on screen, which reads exactly like a
     * feature that does not render.
     *
     * ⚠ Reading them apart is better than compositing anyway. The markup layer
     * is transparent except where a markup is drawn, so a markup's own geometry
     * needs no colour threshold — `alpha > 0` IS the mark — and the glyph
     * geometry comes off the raster uncontaminated by the thing being measured.
     * Colour thresholding the composite does not work: strokes are drawn at the
     * markup's `strokeOpacity`, so a black rule over white paper lands somewhere
     * between the two and a "darker than the text" test matched one pixel.
     *
     * ⚠ `reducer` runs IN THE PAGE and must be self-contained — no closure over
     * anything in this file. It is handed `{ w, h, raster, markup }` as raw
     * RGBA and must return something small. That is not a style preference:
     * returning the buffers instead costs ~3.5 MB per layer per call, serialized
     * to JSON over CDP, and it took this probe from ~1 minute to ~5.
     */
    async onLayers(reducer) {
      return await page.evaluate((src) => {
        const byParent = new Map();
        for (const c of document.querySelectorAll("canvas")) {
          if (!byParent.has(c.parentElement)) byParent.set(c.parentElement, []);
          byParent.get(c.parentElement).push(c);
        }
        let stack = null;
        for (const [, cs] of byParent) {
          if (cs.length < 3) continue;
          const z = cs.slice().sort((a, b) => Number(a.style.zIndex || 0) - Number(b.style.zIndex || 0));
          if (!stack || z[0].width * z[0].height > stack[0].width * stack[0].height) stack = z;
        }
        if (!stack) return null;
        const read = (c) =>
          c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
        /**
         * ⚠ By ROLE, not by index. The stack grew a fourth canvas — the
         * highlight `wash` — between raster and markup, so `stack[1]` silently
         * became the wash and every markup measurement would have read an empty
         * layer. The wash is the one carrying a CSS blend mode; the markup layer
         * is what is left above the raster.
         */
        const raster = stack[0];
        const wash = stack.find((c) => c.style.mixBlendMode === "multiply") ?? null;
        const markup = stack.filter((c) => c !== raster && c !== wash)[0];
        return (0, eval)(`(${src})`)({
          w: raster.width,
          h: raster.height,
          raster: read(raster),
          wash: wash ? read(wash) : null,
          markup: read(markup),
        });
      }, reducer.toString());
    },

    async report(title) {
      d.check(pageErrors.length === 0, `the page threw nothing (${pageErrors.length} errors)`);
      if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
      console.log(`\n${bad.length ? "FAILED" : "PASSED"} — ${title}\n`);
      for (const o of ok) console.log("  ✓", o);
      for (const b of bad) console.log("  ✗", b);
      if (pageErrors.length) console.log("\nPage errors:\n" + pageErrors.join("\n"));
      /*
       * ⚠ Dumped BEFORE `browser.close()` — stopping coverage on a closed page
       * throws, and a probe that reports PASSED and then dies in its own
       * teardown is the worst possible shape for a harness.
       * ⚠ `length` is carried per module: `coverage-report.mjs` refuses any
       * module whose served size no longer matches, because every offset it
       * holds would silently point at different code.
       */
      if (process.env.COVERAGE) {
        try {
          const cov = await page.coverage.stopJSCoverage();
          const keep = cov
            .filter((e) => e.url.includes("/src/"))
            .map((e) => ({ url: e.url, length: (e.source ?? "").length, functions: e.functions }));
          mkdirSync(process.env.COVERAGE, { recursive: true });
          const name = (process.argv[1] || "probe").split("/").pop().replace(/\.mjs$/, "");
          writeFileSync(join(process.env.COVERAGE, `${name}.json`), JSON.stringify(keep));
        } catch (e) {
          console.log(`  [coverage] NOT written: ${e.message}`);
        }
      }
      await browser.close();
      /**
       * ⚠⚠ 0 or 1 — NEVER `bad.length`. Every probe here does
       * `process.exit(await d.report(...))`, and this returned the failure
       * COUNT, so a probe with exactly TWO failing checks exited 2 — which
       * `run-all.mjs` prints as "SKIP (setup)" and README documents as "the
       * harness could not start". A real, reproducible failure was reported as
       * a probe that never ran, and the summary line counted it as not-failed.
       *
       * Found by mutation: reverting `DESCENT_RATIO` to its pre-fix value fails
       * exactly the two placement checks, and the run exited 2.
       */
      return bad.length ? 1 : 0;
    },
  };

  /**
   * ⚠⚠ **A PROBE IS HANDED A DOCUMENT THAT HAS PAINTED, OR `open()` FAILS HERE AND SAYS WHY.**
   * Not after the first click, in whichever probe happened to click first. `expectSheet:
   * false` is for a probe that opens something with no paper-white sheet on purpose.
   */
  if (expectSheet) {
    const painted = await d.waitForSheet(20_000, "the sheet (after open)");
    if (!painted) {
      throw new Error(`the document did not PAINT within 20 s of opening (after the usual 6 s settle) — ${JSON.stringify(await d.sheetDiagnostics())}`);
    }
  }

  if (expandMarkups) {
    await d.setMarkupsOpen(true);
  }

  if (measurementColumn) {
    // The measured quantity is drawn on the CANVAS, so it is unreadable from the
    // DOM until the Markups List's takeoff column exists. Without it a probe can
    // assert that something landed, but not that it measured anything right.
    await page.getByRole("button", { name: "Choose columns" }).first().click();
    await page.waitForTimeout(400);
    const col = page.getByRole("checkbox", { name: "Measurement" }).first();
    if (await col.count()) await col.check().catch(() => {});
    else {
      const lbl = page.getByText("Measurement", { exact: true }).first();
      if (await lbl.count()) await lbl.click().catch(() => {});
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }

  return d;
}
