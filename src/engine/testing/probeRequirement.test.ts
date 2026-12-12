import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HEADER_BYTES, parseRequirement } from "../../../tools/probeRequirement.mjs";

/**
 * **A probe's requirement is a DECLARATION, never a mention.**
 *
 * 2026-10-01, cutting 0.7.4: the Mac half of the split probe gate reported the two
 * collaboration probes NOT RUN — *"nothing on 127.0.0.1:8791"*. Neither needs that port; each
 * boots its own server. Their headers QUOTED a dropped tag in prose, and the runner's pattern
 * matched anywhere in the header. The Linux host had nothing on that port either, so the gate
 * was dark for both gates on both hosts, and had passed on 2026-09-25 only because an
 * unrelated server happened to be listening.
 *
 * ⚠ Read against the REAL probe files as well as synthetic headers, and the scan asserts its
 * own SIZE and a KNOWN-GOOD declaration first — a test of "nothing declares that port" would
 * pass over an empty directory, and would go vacuous the day the prose is reworded.
 */

const PROBES = fileURLToPath(new URL("../../../tools/canvas-drive/", import.meta.url));
const probeFiles = () => readdirSync(PROBES).filter((f) => /^probe-.*\.mjs$/.test(f));
const header = (lines: string[]) => ["/**", ...lines.map((l) => ` * ${l}`), " */", "import x from 'y';"].join("\n");

test("a tag on its own comment line is a declaration — all three forms", () => {
  const r = parseRequirement(
    header(["Something about the probe.", "@requires-tcp 127.0.0.1:8791", "@requires collab · a self-hosted collaboration server"]),
  );
  assert.deepEqual(r, { id: "collab", why: "a self-hosted collaboration server", host: "127.0.0.1", port: 8791, bin: null });

  const b = parseRequirement(header(["@requires-bin verapdf", "@requires verapdf · veraPDF, the PDF/A validator"]));
  assert.deepEqual(b, { id: "verapdf", why: "veraPDF, the PDF/A validator", host: null, port: null, bin: "verapdf" });

  // ⚠ A bare -tcp with no name is still a requirement: "unnamed", and it must be visible.
  assert.deepEqual(parseRequirement(header(["@requires-tcp localhost:9000"])), {
    id: "unnamed",
    why: "an undeclared dependency",
    host: "localhost",
    port: 9000,
    bin: null,
  });
});

test("⛔ a tag QUOTED or DISCUSSED in prose is not a requirement", () => {
  // The two sentences that hid the collaboration gates, verbatim in shape.
  assert.equal(parseRequirement(header(["⚠ DROPPED: `@requires-tcp 127.0.0.1:8791` and the fixed proxy port 8792 — the server is"])), null);
  assert.equal(parseRequirement(header(["⚠ DROPPED: `@requires-tcp 127.0.0.1:8791`. It needs no hand-started server any more:"])), null);
  assert.equal(parseRequirement(header(["It used to carry @requires-bin verapdf, and no longer does."])), null);
  assert.equal(parseRequirement(header(["The form is `@requires collab · a reason`, on its own line."])), null);
  // CONTROL, same words, declared: the difference is only where the tag sits.
  assert.notEqual(parseRequirement(header(["@requires-tcp 127.0.0.1:8791"])), null);
});

test("only the header is read — the first 4096 bytes", () => {
  // ⚠ The size is a LITERAL here, not the module's constant: a test that sized its filler
  // from the constant it is checking moved with it, and a mutation to 4096000 survived.
  assert.equal(HEADER_BYTES, 4096);
  const decl = " * @requires-tcp 127.0.0.1:8791\n";
  const far = "/** a header */\n" + "// filler\n".repeat(420) + decl;
  assert.ok(far.indexOf("@requires-tcp") > 4096, "the control tag must sit past the header");
  assert.equal(parseRequirement(far), null);
  // CONTROL: the same declaration INSIDE the header is read.
  assert.notEqual(parseRequirement("/** a header */\n" + decl + "// filler\n".repeat(420)), null);
});

test("the REAL probes: the collaboration gates are runnable, and a real declaration is still seen", () => {
  const files = probeFiles();
  // ⚠ SIZE first. A scan that found no files proves nothing about any of them.
  assert.ok(files.length > 100, `only ${files.length} probe files found under ${PROBES}`);

  const declared = new Map<string, NonNullable<ReturnType<typeof parseRequirement>>>();
  for (const f of files) {
    const r = parseRequirement(readFileSync(PROBES + f, "utf8"));
    if (r) declared.set(f, r);
  }

  // ⚠ KNOWN-GOOD: a real declaration must still be detected, or "no requirement" below
  // could be a parser that sees nothing at all.
  const pdfa = declared.get("probe-pdfa.mjs");
  assert.ok(pdfa, "probe-pdfa.mjs declares veraPDF and that declaration was not read");
  assert.equal(pdfa.bin, "verapdf");
  assert.equal(pdfa.id, "verapdf");

  // The two that went dark. They boot their own server (`huddleServer.mjs`).
  for (const f of ["probe-collab-reconnect.mjs", "probe-h127-tworoom.mjs"]) {
    assert.ok(files.includes(f), `${f} is gone — this test needs re-pointing, not deleting`);
    assert.equal(declared.get(f), undefined, `${f} is read as needing ${JSON.stringify(declared.get(f))} — it would be NOT RUN`);
  }

  // ⚠ Nothing may be "unnamed": a requirement with no id cannot be acknowledged by name, and
  // is how the two above surfaced. A new declaration names itself.
  const unnamed = [...declared].filter(([, r]) => r.id === "unnamed").map(([f]) => f);
  assert.deepEqual(unnamed, [], "these probes declare a requirement without an `@requires <id> · <reason>` line");
});

test("the runner uses this parser and keeps no pattern of its own", () => {
  const runner = readFileSync(PROBES + "run-all.mjs", "utf8");
  assert.match(runner, /import \{ parseRequirement \} from "\.\.\/probeRequirement\.mjs";/);
  assert.match(runner, /return parseRequirement\(readFileSync\(dir \+ file, "utf8"\)\);/);
  assert.ok(!/@requires-(tcp|bin)\\s/.test(runner), "run-all.mjs still carries its own requirement pattern");
});
