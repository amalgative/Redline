/**
 * Expand a Hunspell `.dic` + `.aff` pair into a PLAIN word list.
 *
 * Run:  node tools/build-wordlist.mjs <dic> <aff> <out>
 *
 * ## Why a build script and not a runtime dependency
 *
 * F3's decision (2026-08-26) was a plain word list plus a Set lookup, with no
 * hunspell engine: no runtime dependency, no second licence to verify, and a
 * bundled asset a human can read and diff. The affix format is only used HERE,
 * at build time, and the output is ordinary text.
 *
 * ## ⚠ Licence — two notices, and only one of them is about the words
 *
 * The word list comes from SCOWL and carries Kevin Atkinson's permissive
 * notice, which grants the right to "use, copy, modify, distribute, and sell"
 * provided the notice is retained. **The affix file is separate** — a heavily
 * modified `english.aff` under Geoff Kuenning's BSD licence. Neither is assumed
 * from the other.
 *
 * ⚠⚠ **BOTH TEXTS LIVE IN `tools/vendored.json`, AND THIS HEADER IS NOT WHAT
 * DISCHARGES THEM.** They used to be written here and nowhere else, on the
 * belief that a header in the generated module was the notice. **Vite's
 * minifier strips comments, so neither reached `dist/`** — measured 2026-08-27
 * and absent from every shipped file. The obligation is discharged by
 * `src/generated/notices.ts`, which the Acknowledgements screen renders and a
 * user can actually read; `noticesShip.test.ts` fails if either drops out.
 * This header is a courtesy to whoever opens the source file, and it is
 * composed from the same declaration so the two cannot disagree.
 *
 * ⚠⚠ The Fedora RPM tags the whole source package `LGPL-2.1-or-later AND
 * LGPL-2.1-only AND BSD-3-Clause-Modification`, which is an AGGREGATE across
 * the en_US / en_CA / en_GB / en_AU dictionaries it builds. Reading the
 * dictionary's own README instead: *"The English dictionaries come directly
 * from SCOWL and is thus under the same copyright terms as SCOWL."* A package
 * tag is a claim about a package, not about the file you are taking.
 */
import { readFileSync, writeFileSync } from "node:fs";

/**
 * The module these notices ship inside — used to pick this asset's entries out
 * of `tools/vendored.json`, which also covers anything else vendored later.
 */
const WORDLIST_MODULE = "src/generated/wordlist.ts";
const VENDORED = JSON.parse(readFileSync("tools/vendored.json", "utf8")).vendored.filter(
  (v) => v.shipsIn === WORDLIST_MODULE,
);
if (VENDORED.length === 0) {
  console.error("build-wordlist: tools/vendored.json declares no notice for " + WORDLIST_MODULE);
  process.exit(1);
}

const [, , DIC, AFF, OUT] = process.argv;
if (!DIC || !AFF || !OUT) {
  console.error("usage: build-wordlist.mjs <en_US.dic> <en_US.aff> <out.txt>");
  process.exit(2);
}

/** Parse the affix table: flag → { type, rules[] }. */
function parseAff(text) {
  const table = new Map();
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^(SFX|PFX)\s+(\S+)\s+([YN])\s+(\d+)/.exec(lines[i]);
    if (!m) continue;
    /**
     * ⚠⚠ **THE THIRD CAPTURE IS THE CROSS-PRODUCT FIELD, AND IT USED TO BE
     * DISCARDED BY AN EMPTY SLOT IN THIS DESTRUCTURING** — `const [, type, flag,
     * , countStr] = m`. The regex read it, the destructuring dropped it, and the
     * expansion below then applied every flag to the BASE independently.
     *
     * ▶ **A parsed-then-discarded capability and a missing one look identical in
     * the output and are very different in the source.** A reader of this
     * function would swear the format was handled — it matches `[YN]` right
     * there — which is why the defect survived: the code appears to understand
     * the thing it is throwing away.
     *
     * What it cost: the list could not spell `revised`, `revises`, `revision`,
     * `reproduced`, `rearranged` or `disconnects`, in a construction markup
     * tool, while `vised`/`vises` (suffix alone) and `revise` (prefix alone)
     * were all present. `REVISION` is in every title block in the industry.
     */
    const [, type, flag, cross, countStr] = m;
    const rules = [];
    for (let j = 1; j <= Number(countStr); j++) {
      // SFX flag strip add [condition]
      const r = /^(?:SFX|PFX)\s+\S+\s+(\S+)\s+(\S+)(?:\s+(\S+))?/.exec(lines[i + j] ?? "");
      if (!r) continue;
      const [, strip, addRaw, cond] = r;
      // ⚠ `add` may carry its own continuation flags after a slash ("ed/X").
      // Those chain onto the derived form; we ignore the chain but must NOT
      // paste the flags into the word, which would emit "walked/X" as a word.
      const add = addRaw.split("/")[0];
      rules.push({
        strip: strip === "0" ? "" : strip,
        add: add === "0" ? "" : add,
        cond: !cond || cond === "." ? null : new RegExp(type === "SFX" ? `${cond}$` : `^${cond}`),
      });
    }
    table.set(flag, { type, cross: cross === "Y", rules });
  }
  return table;
}

function applyTo(word, flag, table) {
  const entry = table.get(flag);
  if (!entry) return [];
  const out = [];
  for (const r of entry.rules) {
    if (r.cond && !r.cond.test(word)) continue;
    if (entry.type === "SFX") {
      if (r.strip && !word.endsWith(r.strip)) continue;
      out.push(word.slice(0, word.length - r.strip.length) + r.add);
    } else {
      if (r.strip && !word.startsWith(r.strip)) continue;
      out.push(r.add + word.slice(r.strip.length));
    }
  }
  return out;
}

const affText = readFileSync(AFF, "utf8");
const table = parseAff(affText);
const dic = readFileSync(DIC, "utf8").split("\n");
const words = new Set();

// ⚠ Line 0 is a COUNT, not a word. Emitting it would put "47553" in the
// dictionary, where it would silently make one number spell-correct.
for (let i = 1; i < dic.length; i++) {
  const line = dic[i].trim();
  if (!line) continue;
  // A morphological field can follow a tab; the flags follow a slash.
  const [entry] = line.split("\t");
  const slash = entry.lastIndexOf("/");
  const base = slash === -1 ? entry : entry.slice(0, slash);
  const flags = slash === -1 ? "" : entry.slice(slash + 1);
  if (!base) continue;
  words.add(base);
  // Each affix on its own.
  for (const f of flags) for (const w of applyTo(base, f, table)) words.add(w);
  /**
   * ⚠⚠ **THE CROSS PRODUCT — prefix THEN suffix.** Hunspell's `Y` field says an
   * affix may combine with another; `revise` + `-d` is `vise/ANXSDG` crossing
   * `PFX A` with `SFX D`, and it is a different word from either alone.
   *
   * ⚠ **Gated on BOTH sides declaring `Y`, not applied unconditionally.** Three
   * suffixes in `en_US.aff` declare `N` — `V` (-ive), `H` (ordinal -th/-ieth)
   * and `T` (superlative -est) — against 20 that declare `Y`. Crossing them
   * anyway would invent words the dictionary deliberately excludes, which is the
   * same class of defect in the opposite direction: a speller that accepts
   * everything reports nothing.
   *
   * ⚠ The suffix condition is tested against the PREFIXED form, not the base —
   * `applyTo(prefixed, s, …)` — because a prefix can change what a suffix's
   * condition matches.
   */
  const pfx = [...flags].filter((f) => table.get(f)?.type === "PFX" && table.get(f).cross);
  const sfx = [...flags].filter((f) => table.get(f)?.type === "SFX" && table.get(f).cross);
  for (const p of pfx) {
    for (const prefixed of applyTo(base, p, table)) {
      for (const s of sfx) for (const w of applyTo(prefixed, s, table)) words.add(w);
    }
  }
}

const sorted = [...words].sort();
const EXT = OUT.endsWith(".ts");
const header = [
  "# English word list for Amalgative Redline's spell checker (Feature_list.md §358).",
  "# GENERATED by tools/build-wordlist.mjs — do not edit by hand.",
  "#",
  "# ⚠ These notices are reproduced for the reader of this file. What DISCHARGES",
  "#   them is src/generated/notices.ts — comments do not survive minification.",
  ...VENDORED.flatMap((v) => [
    "#",
    `# ${v.name} — ${v.license}`,
    ...v.text.split("\n").map((l) => (l ? `#   ${l}` : "#")),
  ]),
  "#",
  `# ${sorted.length} words, expanded from ${DIC.split("/").pop()}.`,
  "",
].join("\n");
/**
 * ⚠ Emitted as a TS module holding ONE newline-joined string, mirroring
 * `src/generated/notices.ts`: an array literal of 107k strings costs far more
 * to parse, and the consumer wants a `Set` either way. ⚠⚠ **Import it
 * DYNAMICALLY** — it is ~1 MB and belongs in its own chunk, exactly as the
 * notices module's own header says of itself.
 */
const body = EXT
  ? header.split("\n").map((l) => (l.startsWith("#") ? `//${l.slice(1)}` : l)).join("\n") +
    "\n/* eslint-disable */\nexport const WORDS: string = " +
    JSON.stringify(sorted.join("\n")) +
    ";\n"
  : header + sorted.join("\n") + "\n";
writeFileSync(OUT, body, "utf8");
console.log(`${sorted.length} words → ${OUT}`);
