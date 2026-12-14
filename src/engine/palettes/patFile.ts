/**
 * **`.pat` hatch-pattern import — `Feature_list.md` §796.**
 *
 * > *"Additionally AutoCAD patterns (.pat files) may be imported into app."*
 *
 * ## ⚠⚠⚠ THIS PARSER REFUSES. IT DOES NOT GUESS, AND IT DOES NOT PART-IMPORT.
 *
 * The governing rule in this codebase is `precisionInput.ts`'s — ***"a mis-parse
 * is silent and it draws"***. A hatch reaches a drawing somebody builds from and
 * prices from, and a pattern that renders subtly wrong is exactly that failure
 * with a longer fuse: nothing throws, nothing is red, and the wrong fill is
 * indistinguishable from the right one unless you already know what the file
 * said.
 *
 * So, in order of how easy each was to get wrong:
 *
 * 1. **`parseFloat` is never used.** It reads `"1abc"` as `1`, `"1,5"` as `1`
 *    and `".5.5"` as `0.5` — a silent partial parse of the one thing in the file
 *    that is geometry. {@link patNumber} matches the WHOLE field or refuses it.
 * 2. **A pattern with one bad line is refused ENTIRE.** Not repaired, not
 *    imported-without-that-family. Crosshatch is two families; keep one and you
 *    have single diagonals — *a different pattern that still looks like a
 *    pattern*, which nobody reads as damage. `hatchSets.ts`'s
 *    `normalizePattern` states the same rule from the storage end.
 * 3. **Every refusal is REPORTED with its line number and its reason**, and the
 *    caller is expected to show them. A refusal nobody sees is a silent drop,
 *    which is the thing being avoided. `§H`'s rule for this repo is
 *    detect · retain · report, and a count of what did not come in is the report.
 * 4. **Nothing is unbounded.** Size, pattern count, family count and dash length
 *    all have a cap that refuses. These bytes came from somewhere else.
 *
 * ## ⚠ WHAT IT DOES NOT DO, SAID RATHER THAN IMPLIED
 *
 * - **No unit conversion.** `.pat` numbers are drawing units; they are kept
 *   verbatim, as `render/dash.ts` keeps a foreign dash array verbatim and for
 *   its stated reason (*"we must not eat what we can model"*). Scaling is
 *   applied via `MarkupStyle.hatchScale` at render and export time — see `hatchSets.ts`.
 * - **No `%UNITS` / `%TYPE` handling.** Those appear as `;`-comments in every
 *   file measured and are read as comments. A bare `%` line is refused rather
 *   than skipped, because skipping a directive we do not understand is deciding
 *   it does not matter.
 * - **Duplicate names are kept, both of them.** A name is not an identity here;
 *   `addImportedPatterns` mints ids against the destination set.
 */

import { MAX_FAMILIES, MAX_PAT_DASH, MIN_SPACING, normalizeFamily, type CustomHatchPattern, type HatchFamily } from "./hatchSets";
import { strictNumber } from "./setRules";

/** ⚠ A whole file larger than this is refused unread. */
export const MAX_PAT_BYTES = 1_000_000;
/** ⚠ Refused past this rather than truncated — see {@link PatParse}. */
export const MAX_PAT_PATTERNS = 256;

/** One thing that did not come in, and why. ⚠ `line` is 1-based, as an editor counts. */
export interface PatRefusal {
  line: number;
  name: string | null;
  reason: string;
}

export interface PatParse {
  patterns: CustomHatchPattern[];
  refused: PatRefusal[];
  /** Set when the file as a whole could not be read. ⚠ `patterns` is then empty. */
  fileRefusal: string | null;
}

/**
 * A `.pat` numeric field, or `null`.
 *
 * ⚠⚠ **`sets.ts`'s {@link strictNumber} under the name this format uses — NOT a
 * second regex.** The rule (match the WHOLE field; `parseFloat` is a silent
 * prefix parse) is argued once, where it is written. Re-spelling it here is the
 * duplicated-rule shape CLAUDE.md records three same-day instances of, and the
 * copies there were each found only when the last one broke something.
 *
 * ⚠ Kept as its own export, and not collapsed to a re-export, because the tests
 * that hold this parser's refusals name it — and because a format's field
 * grammar is a fact about the format, which is free to diverge later.
 */
export const patNumber = (field: string): number | null => strictNumber(field);

/** ⚠ `;` to end of line is the format's comment. Stripped on every line,
 *  including data lines — that is reading the convention, not guessing at it. */
const strip = (raw: string): string => {
  const i = raw.indexOf(";");
  return (i === -1 ? raw : raw.slice(0, i)).trim();
};

/**
 * Parse a `.pat` file.
 *
 * ⚠ Never throws. A parser that throws on hostile input hands the caller a
 * crash where it owes them a reason, and the caller is a panel.
 */
export function parsePatFile(text: unknown): PatParse {
  const out: PatParse = { patterns: [], refused: [], fileRefusal: null };
  if (typeof text !== "string" || text.length === 0) {
    out.fileRefusal = "not a text file, or empty";
    return out;
  }
  if (text.length > MAX_PAT_BYTES) {
    out.fileRefusal = `larger than ${Math.round(MAX_PAT_BYTES / 1000)} kB — refused unread`;
    return out;
  }
  // ⚠ A NUL byte means this is a binary file with a .pat extension. Reading on
  // would produce refusals line by line and bury the one fact that matters.
  if (text.includes("\0")) {
    out.fileRefusal = "binary content — this is not a text .pat file";
    return out;
  }

  const lines = text.split(/\r\n|\r|\n/);
  let starSeen = false;

  /**
   * The pattern being accumulated, plus where its header was and whether it has
   * already been refused (in which case its later lines are not re-reported).
   *
   * ⚠ `dead` is a whole {@link PatRefusal} and not a string, so the refusal
   * carries the line that BROKE it rather than the line its header sat on. The
   * first version stored a sentence beginning `"line 4: …"` and `patSummary`
   * prefixed the header's own number, which printed **"line 3: line 4: …"** on
   * screen. Caught by reading the panel, not by a test.
   */
  let cur: { name: string; at: number; families: HatchFamily[]; dead: PatRefusal | null } | null = null;

  const finish = () => {
    if (!cur) return;
    if (cur.dead) {
      out.refused.push(cur.dead);
    } else if (cur.families.length === 0) {
      out.refused.push({ line: cur.at, name: cur.name, reason: "names a pattern and defines no lines" });
    } else if (out.patterns.length >= MAX_PAT_PATTERNS) {
      out.refused.push({ line: cur.at, name: cur.name, reason: `more than ${MAX_PAT_PATTERNS} patterns in one file` });
    } else {
      out.patterns.push({ id: `pat-${out.patterns.length + 1}`, name: cur.name, families: cur.families });
    }
    cur = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = strip(lines[i]);
    const at = i + 1;
    if (!line.length) continue;

    if (line.startsWith("*")) {
      finish();
      starSeen = true;
      // `*NAME, free text, with commas` — the name is up to the first comma.
      const body = line.slice(1);
      const comma = body.indexOf(",");
      const name = (comma === -1 ? body : body.slice(0, comma)).trim();
      if (!name.length) {
        out.refused.push({ line: at, name: null, reason: "a pattern header with no name" });
        // ⚠ `cur` stays null, so this pattern's definition lines below are
        // reported as orphans — which is what they are, and naming them `null`
        // is more honest than attributing them to a name that was not there.
        continue;
      }
      cur = { name: name.slice(0, 60), at, families: [], dead: null };
      continue;
    }

    if (!cur) {
      out.refused.push({
        line: at,
        name: null,
        reason: starSeen ? "a definition line after a refused header" : "a definition line before any *pattern header",
      });
      continue;
    }
    if (cur.dead) continue;

    const fields = line.split(",").map((f) => f.trim());
    if (fields.length < 5) {
      cur.dead = { line: at, name: cur.name, reason: `${fields.length} field(s); a definition needs angle, x, y, delta-x, delta-y` };
      continue;
    }
    if (fields.length - 5 > MAX_PAT_DASH) {
      cur.dead = { line: at, name: cur.name, reason: `more than ${MAX_PAT_DASH} dash lengths` };
      continue;
    }
    const nums: number[] = [];
    let bad = -1;
    for (let f = 0; f < fields.length; f++) {
      const n = patNumber(fields[f]);
      if (n === null) {
        bad = f;
        break;
      }
      nums.push(n);
    }
    if (bad !== -1) {
      cur.dead = { line: at, name: cur.name, reason: `field ${bad + 1} is not a number — ${JSON.stringify(fields[bad].slice(0, 20))}` };
      continue;
    }
    if (Math.abs(nums[4]) < MIN_SPACING) {
      cur.dead = { line: at, name: cur.name, reason: `line spacing is zero — every line of the family lands on the same place` };
      continue;
    }
    const family = normalizeFamily({
      angle: nums[0],
      origin: [nums[1], nums[2]],
      delta: [nums[3], nums[4]],
      dash: nums.slice(5),
    });
    if (!family) {
      // ⚠ The numbers parsed and the storage model still refused them — a dash
      // that never advances, a value outside what the renderer can draw. Said as
      // its own reason rather than folded into "not a number", because the two
      // send the reader to different parts of the file.
      cur.dead = { line: at, name: cur.name, reason: `the numbers parse but do not describe a drawable family` };
      continue;
    }
    if (cur.families.length >= MAX_FAMILIES) {
      cur.dead = { line: at, name: cur.name, reason: `more than ${MAX_FAMILIES} line families in one pattern` };
      continue;
    }
    cur.families.push(family);
  }
  finish();

  if (!starSeen && out.patterns.length === 0) {
    out.fileRefusal = "no *pattern header anywhere — this is not a .pat file";
    out.refused = [];
  }
  return out;
}

/**
 * A one-line summary for the panel.
 *
 * ⚠ It names the REFUSED count first: an import that reports only what came in
 * is how a half-read file looks fine.
 * ⚠ Each refusal prints its pattern's NAME as well as the line, because a line
 * number alone sends the reader to a file and a name tells them what they lost.
 */
export function patSummary(p: PatParse): string {
  if (p.fileRefusal) return `Refused: ${p.fileRefusal}`;
  const kept = p.patterns.length;
  const lost = p.refused.length;
  if (lost === 0) return `${kept} pattern${kept === 1 ? "" : "s"} read, none refused`;
  const each = p.refused.map((r) => `${r.name ? `“${r.name}” ` : ""}line ${r.line}: ${r.reason}`);
  return `${kept} read, ${lost} REFUSED — ${each.join("; ")}`;
}
