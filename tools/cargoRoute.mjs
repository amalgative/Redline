/**
 * **How `cargo` is reached on this machine** — one answer for every tool that needs it.
 *
 * On the Mac `cargo` is on PATH. On the Linux host it lives in a distrobox (`editor-build` —
 * NOT `amdr-build`, which is Draft's; another box with `AMED_BUILD_BOX=<name>`). So a tool
 * that needs cargo runs THAT ONE STEP inside the box and everything else on the host.
 *
 * ⚠⚠ WHY "THAT ONE STEP", AND NOT THE WHOLE TOOL IN THE BOX — measured on the Linux host
 * 2026-10-18, the first `release.mjs --dry-run` there: run inside the box, as its own refusal
 * message then advised, EVERY sibling fetch failed (no credential helper in the box: `gh: No
 * such file or directory`, `could not read Username`, exit 128). The cut then compared
 * against stale copies of Draft and the others and said so in a warning that read as benign
 * — the 2026-10-06 stale-Draft failure with its one instrument removed. The same repository
 * fetched with exit 0 on the host. `gate.mjs` had always routed only its cargo steps into the
 * box, which is why the gate never had the problem. Owner, asked how to close it: run only cargo in the container — so the rule lives HERE now, and the gate and the cut both read it.
 * ⚠ It was a private function in `gate.mjs` until then; a second copy in `release.mjs` would
 * have been the "copies" trap the working rules warn about.
 *
 * @param {string} root the repository root, which the box sees at the same path
 * @param {{ has?: (bin: string) => boolean, env?: Record<string, string | undefined> }} [io]
 *   injected for tests; defaults to the real PATH and environment
 * @returns {{ via: string | null, cargo: ((args: string[]) => string[]) | null, shell: ((argv: string[]) => string[]) | null }}
 *   `via` says how (or null: no cargo and no box); `cargo(args)` is the argv for a cargo
 *   command; `shell(argv)` is the argv for ANY command that needs cargo underneath it (an npm
 *   script that shells out to `cargo metadata`) — itself on PATH, or the box around it.
 */
import { spawnSync } from "node:child_process";

const onPath = (bin) => spawnSync("sh", ["-c", `command -v ${bin}`], { stdio: "ignore" }).status === 0;
/** A POSIX single-quoted word: the box's `bash -lc` sees exactly these characters. */
export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function cargoRoute(root, { has = onPath, env = process.env } = {}) {
  if (has("cargo")) return { via: "cargo on PATH", cargo: (args) => ["cargo", ...args], shell: (argv) => argv };
  if (has("distrobox")) {
    const box = env.AMED_BUILD_BOX || "editor-build";
    const inBox = (line) => ["distrobox", "enter", box, "--", "bash", "-lc", `cd ${shq(root)} && ${line}`];
    return {
      via: `distrobox ${box}`,
      cargo: (args) => inBox(`cargo ${args.map(shq).join(" ")}`),
      shell: (argv) => inBox(argv.map(shq).join(" ")),
    };
  }
  return { via: null, cargo: null, shell: null };
}
