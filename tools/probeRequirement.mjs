/**
 * **What a probe DECLARES it needs — read from its header, and only from a declaration.**
 *
 * `tools/canvas-drive/run-all.mjs` decides from this whether a probe can run on this host. The
 * three forms, each ON ITS OWN COMMENT LINE:
 *
 *   ` * @requires-tcp <host>:<port>`     a socket the runner opens to decide
 *   ` * @requires-bin <program>`         a program the runner starts to decide
 *   ` * @requires <id> · <reason>`       what to say, and the name to acknowledge it by
 *
 * ⛔⛔ **A MENTION IS NOT A DECLARATION, and until 2026-10-01 this could not tell them apart.**
 * The patterns matched anywhere in the first 4096 bytes, and two probes' headers said, in
 * prose, that a requirement had been DROPPED (the collaboration probes, which boot their own
 * server now) — quoting the old tag in backticks. The runner read the quotation as a live
 * requirement, found nothing on that port, and reported both NOT RUN: **the two
 * collaboration gates went dark on every host with nothing listening there.** The Linux
 * host was the same. They had "run" on 2026-09-25 only because an unrelated server happened
 * to be on that port — which is what that day's "no NOT RUN" measured without knowing it.
 * ⚠ CLAUDE.md's *"a guard can be defeated by prose"* is about a check SATISFIED by a
 * sentence. This is its opposite sign: a requirement INVENTED by one. Same root — match a
 * declaration, not a mention.
 *
 * ▶ So a tag counts only when it STARTS its comment line (after the ` * ` gutter). Prose that
 * discusses a tag puts something in front of it, and is ignored.
 *
 * ⚠ The header only — the first 4096 bytes — as before: a probe that mentions `@requires`
 * further down is talking about something else.
 */

/** How much of a probe file is its header. */
export const HEADER_BYTES = 4096;

const START = String.raw`^[ \t]*(?:\*[ \t]*)?`;
const TCP = new RegExp(START + String.raw`@requires-tcp[ \t]+([^\s:]+):(\d+)[ \t]*$`, "m");
const BIN = new RegExp(START + String.raw`@requires-bin[ \t]+([A-Za-z0-9_.-]+)[ \t]*$`, "m");
const WHAT = new RegExp(START + String.raw`@requires[ \t]+([A-Za-z0-9_-]+)[ \t]*·[ \t]*(.+)$`, "m");

/**
 * The requirement a probe's source declares, or null.
 * @param {string} source the probe file's text (only its header is read)
 */
export function parseRequirement(source) {
  const head = source.slice(0, HEADER_BYTES);
  const tcp = TCP.exec(head);
  const bin = BIN.exec(head);
  const what = WHAT.exec(head);
  if (!tcp && !bin && !what) return null;
  return {
    id: what?.[1] ?? "unnamed",
    why: (what?.[2] ?? "an undeclared dependency").trim(),
    host: tcp?.[1] ?? null,
    port: tcp ? Number(tcp[2]) : null,
    bin: bin?.[1] ?? null,
  };
}
