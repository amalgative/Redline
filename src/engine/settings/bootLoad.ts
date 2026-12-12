import type { ReplacedField } from "./schema";

/**
 * Boot-time load of a persisted preferences file, classified so that the
 * caller can tell **"there is nothing on disk"** from **"there is something on
 * disk and we could not read it"**.
 *
 * ## ⚠⚠⚠ THE DEFECT THIS EXISTS FOR
 *
 * `App.tsx`'s settings boot loader carried `.catch(() => {})` after its
 * `.then()`. `parseSettings` degrades rather than throwing, so the September fix
 * (`settingsDegradedRef`) was written INSIDE that `.then()` — and a **rejected**
 * `settingsLoad()` skips the whole body. The ref stayed `false`, the autosave
 * suppression never fired, and **800 ms after the next preference change the
 * default template was written over the user's settings file.**
 *
 * ⚠ The rejection is not hypothetical and it is not the empty case.
 * `src-tauri/src/commands/mod.rs` `settings_load` returns `Ok(None)` when the
 * file is ABSENT and `Err(e)` when `read_to_string` FAILS — a permissions
 * change, a bad mount, a filesystem error. `src/ipc/commands.ts` adds no
 * `.catch`, so that rejection arrives here intact. **The case the catch
 * swallowed is precisely the case worth protecting: the file exists and holds
 * the user's work.**
 *
 * ▶ This is the same shape as `documents/registry.ts` and
 * `export/exportContext.ts` (fixed 2026-09-07): a failure converted into a
 * plausible empty answer the caller cannot distinguish from a real one. The
 * difference is that here the empty answer is WRITTEN BACK.
 *
 * ⚠ Why a module and not three lines moved into the `.catch`: moving them fixes
 * the bug and leaves no guard. `App()` is not rendered by any test in this tree,
 * so a decision made inside it cannot be mutated and watched. Every decision
 * lives here; `App.tsx` keeps only the wiring.
 */
export type BootOutcome<T> =
  /** Nothing on disk yet (or a zero-byte file). A first run. Safe to write. */
  | { kind: "absent" }
  /** Read and parsed. `replaced` is non-empty when the schema substituted defaults. */
  | { kind: "loaded"; value: T; replaced: ReplacedField[] }
  /** The read itself failed. The file exists and its contents are unknown. */
  | { kind: "unreadable"; error: unknown }
  /** Read, but the bytes did not parse. The file exists and holds something. */
  | { kind: "unparseable"; error: unknown };

/**
 * Read and classify. **Never rejects** — the classification IS the error
 * channel, so a caller cannot accidentally reintroduce the swallow it replaces.
 *
 * ⚠ An empty string counts as `absent`, matching the `if (!raw) return` this
 * replaced. Overwriting a zero-byte file destroys nothing, so the safe reading
 * and the historical one agree; it is pinned by a test so a later tightening is
 * a deliberate change rather than a drift.
 *
 * @param read  the IPC loader, e.g. `settingsLoad`. May reject.
 * @param parse total parse for the file's own shape. **May throw** — that is how
 *              it reports a file it will not vouch for, and a throw here means
 *              `unparseable`, which refuses the write-back.
 */
export async function bootLoad<T>(
  read: () => Promise<string | null>,
  parse: (raw: string) => { value: T; replaced?: ReplacedField[] },
): Promise<BootOutcome<T>> {
  let raw: string | null;
  try {
    raw = await read();
  } catch (error) {
    return { kind: "unreadable", error };
  }
  if (!raw) return { kind: "absent" };
  try {
    const parsed = parse(raw);
    return { kind: "loaded", value: parsed.value, replaced: parsed.replaced ?? [] };
  } catch (error) {
    return { kind: "unparseable", error };
  }
}

/**
 * May the app persist its in-memory state back over this file?
 *
 * ⚠⚠ **The `default` arm fails CLOSED, and that is the whole point of writing
 * this as a switch rather than a negated list.** A `kind` added later and not
 * handled here refuses the overwrite until somebody decides otherwise. The
 * opposite default would make a new state silently destructive, which is how
 * the original defect read: everything not explicitly degraded was writable.
 *
 * ⚠ `loaded` with replacements is NOT writable. The store then holds defaults
 * where the user had values, and saving that back is what made one malformed key
 * permanent. The cost — preferences stop persisting for the rest of the session
 * — is stated in `App.tsx` rather than hidden.
 */
export function mayOverwrite(outcome: BootOutcome<unknown>): boolean {
  switch (outcome.kind) {
    case "absent":
      return true;
    case "loaded":
      return outcome.replaced.length === 0;
    default:
      return false;
  }
}

/**
 * The one-line banner for a boot outcome, or `null` when there is nothing to
 * say. `subject` is the file's name to a user — `"Settings"`, `"Profiles"`.
 *
 * ⚠⚠ **`setError`, not `setNotice` — the colour IS the message**, as
 * `MenuBar.tsx` puts it. A file the app could not read and will not overwrite is
 * not housekeeping; presenting it in notice colours tells the user their
 * preferences reset themselves and everything is fine.
 *
 * ⚠ Kept SHORT deliberately: `probe-savebanner.mjs` asserts the banner is
 * readable at 1600/1280/1024/**800** by geometry rather than by `innerText`, so
 * a long sentence fails a real guard instead of silently truncating. One field
 * is named; `bootWarnings` carries the rest to the console.
 */
export function bootMessage(outcome: BootOutcome<unknown>, subject: string): string | null {
  switch (outcome.kind) {
    case "absent":
      return null;
    case "loaded": {
      if (!outcome.replaced.length) return null;
      const first = outcome.replaced[0]!.path;
      return outcome.replaced.length === 1
        ? `${subject}: "${first}" could not be read. Your file was not overwritten.`
        : `${subject}: ${outcome.replaced.length} values could not be read (${first}, …). ` +
            `Your file was not overwritten.`;
    }
    default:
      return `${subject} file could not be read. Your file was not overwritten.`;
  }
}

/**
 * Console lines for a boot outcome, one per thing that went wrong.
 *
 * ⚠ `console.warn`, subsystem-prefixed, is not a new channel — it is the one
 * `App.tsx` already used for a replaced settings field, and `CATCH_SITE_AUDIT.md`
 * is explicit that inventing a fourth logging channel to quiet a sweep would be
 * the worse outcome. This moves the existing channel, it does not add one.
 *
 * ⚠ The banner auto-dismisses after 6 s; these do not. On the `unreadable` path
 * the OS error from Rust (`Permission denied`, `Input/output error`) is the only
 * thing that tells a user WHY, and it is far too long for the banner.
 */
export function bootWarnings(outcome: BootOutcome<unknown>, subject: string): string[] {
  const tag = subject.toLowerCase();
  switch (outcome.kind) {
    case "absent":
      return [];
    case "loaded":
      return outcome.replaced.map(
        (r) =>
          `${tag}: "${r.path}" could not be read and was replaced by the default ` +
          `(was ${JSON.stringify(r.was)?.slice(0, 120)}). The ${tag} file has NOT been ` +
          `overwritten; fix or remove that key to recover the rest.`,
      );
    default:
      return [
        `${tag}: the file exists but could not be ${outcome.kind === "unreadable" ? "read" : "parsed"} ` +
          `(${String(outcome.error)}). It has NOT been overwritten, and ${tag} changes will ` +
          `not persist for the rest of this session.`,
      ];
  }
}
