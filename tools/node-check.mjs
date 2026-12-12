/**
 * Refuse to run on a Node that **cannot load pdf.js**, and say so in one line.
 *
 * ## ⚠⚠ WHY THIS IS A GUARD AND NOT A LINE IN THE README
 *
 * Nothing in this repo pinned Node — no `engines`, no `.nvmrc`, no
 * `packageManager`. Whatever was on `PATH` won, and on this machine that is
 * **v22.23.1**, in the shell AND inside the `editor-build` distrobox.
 *
 * On Node 22, pdf.js 6 dies at import with `TypeError: Promise.try is not a
 * function` — **88 failures**, none of which names Node. On Node 24 it gets
 * further and dies with `n.toHex is not a function` — **58 sites**, in font
 * code, which reads as a font bug. Each gate was invisible until the one before
 * it was cleared, and "Node 24 is the requirement" was measured, written down,
 * and wrong by one release.
 *
 * ▶ So the requirement is checked by the FEATURES, not by a version number: a
 * future Node that has them will pass whatever it calls itself, and a backport
 * cannot make this lie.
 */
const NEEDS = [
  ["Promise.try", () => typeof Promise.try === "function",
    "pdf.js 5+ calls it in MessageHandler; without it the import throws and takes ~88 tests with it"],
  ["Uint8Array.prototype.toHex", () => typeof Uint8Array.prototype.toHex === "function",
    "pdf.js 6 calls it in font handling; without it ~58 sites throw AFTER the import succeeds"],
];

const missing = NEEDS.filter(([, has]) => !has());
if (missing.length) {
  const lines = missing.map(([name, , why]) => `    ${name.padEnd(30)} — ${why}`);
  process.stderr.write(
    `\n⛔ This Node cannot run pdf.js 6.\n\n` +
      `  running: ${process.version}   (V8 ${process.versions.v8})\n` +
      `  missing:\n${lines.join("\n")}\n\n` +
      `  ⚠ Measured 2026-09-06: Node 22 fails at IMPORT, Node 24 fails later in FONT\n` +
      `    code, and neither failure mentions Node. 26.8.1 runs the suite 4082/4082.\n\n` +
      `  Fix:  nvm use            (this repo carries a .nvmrc)\n` +
      `  or:   PATH="$HOME/.nvm/versions/node/v26.8.1/bin:$PATH" npm test\n\n` +
      `  ⚠⚠ The 'editor-build' distrobox ALSO has Node 22 — 'cargo test' there is\n` +
      `     unaffected, but 'npm test' inside it is not.\n\n`,
  );
  process.exit(1);
}

if (process.argv.includes("--verbose")) {
  process.stdout.write(`node-check: ${process.version} has everything pdf.js 6 needs\n`);
}
