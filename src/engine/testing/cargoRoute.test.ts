import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cargoRoute, shq } from "../../../tools/cargoRoute.mjs";
import { stripComments } from "./stripComments.ts";

/**
 * How `cargo` is reached — `tools/cargoRoute.mjs` has the account. The point of the module is
 * that ONLY the cargo step goes into the build box: run whole inside it, `release.mjs` could
 * not fetch a single sibling repository (Linux host, 2026-10-18).
 */

const root = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
const only = (...bins: string[]) => ({ has: (b: string) => bins.includes(b), env: {} });

test("⛔ cargo on PATH: commands run as they are, on the host", () => {
  const r = cargoRoute("/repo", only("cargo", "distrobox"));
  assert.equal(r.via, "cargo on PATH");
  assert.deepEqual(r.cargo!(["test", "--locked"]), ["cargo", "test", "--locked"]);
  assert.deepEqual(r.shell!(["node", "tools/notices.mjs", "--check"]), ["node", "tools/notices.mjs", "--check"]);
});

test("⛔⛔ cargo only in the box: the ONE command goes in, at the same path, each word quoted", () => {
  const r = cargoRoute("/home/x/Dev/Some App", only("distrobox"));
  assert.equal(r.via, "distrobox editor-build");
  assert.deepEqual(r.shell!(["node", "tools/notices.mjs", "--check"]), [
    "distrobox", "enter", "editor-build", "--", "bash", "-lc",
    "cd '/home/x/Dev/Some App' && 'node' 'tools/notices.mjs' '--check'",
  ]);
  const check = r.cargo!(["check"]);
  assert.equal(check[check.length - 1], "cd '/home/x/Dev/Some App' && cargo 'check'");
  assert.equal(cargoRoute("/r", { has: (b) => b === "distrobox", env: { AMED_BUILD_BOX: "other-box" } }).via, "distrobox other-box");
  // A quote in a path cannot end the word early.
  assert.equal(shq("it's"), `'it'\\''s'`);
});

test("neither: nothing, said plainly — the callers refuse rather than run something else", () => {
  assert.deepEqual(cargoRoute("/r", only()), { via: null, cargo: null, shell: null });
});

test("⛔⛔ ONE copy of the rule: the gate and the cut both read the module, and the cut no longer sends you into the box", () => {
  const gate = stripComments(readFileSync(root("tools/gate.mjs"), "utf8"));
  const release = stripComments(readFileSync(root("tools/release.mjs"), "utf8"));
  for (const [name, src] of [["gate.mjs", gate], ["release.mjs", release]] as const) {
    assert.match(src, /import \{ cargoRoute \} from "\.\/cargoRoute\.mjs";/, `${name} no longer reads tools/cargoRoute.mjs`);
    assert.doesNotMatch(src, /\["distrobox", "enter"/, `${name} builds its own distrobox command again — a second copy of the rule`);
  }
  assert.match(gate, /if \(usesCargo && !cargo\.via\)/, "the gate's no-toolchain check no longer asks the route");
  assert.match(release, /needsCargo \? cargo\.shell\(\["node", \.\.\.cmd\]\)/, "the cut's notices check no longer goes through the route");
  assert.doesNotMatch(readFileSync(root("tools/release.mjs"), "utf8"), /cut releases from inside it/, "the cut tells you to run it inside the box again");
});
