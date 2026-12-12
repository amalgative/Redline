import { invoke } from "@tauri-apps/api/core";
import { desktopOnly, hasTauri } from "../../ipc/commands";
import type { PrintJob } from "./job";

/**
 * The thin TypeScript side of §H3's spooler.
 *
 * ⚠⚠ **The whole point of this file is the DEGRADE, not the happy path.**
 * §H3.1: *"If enumeration fails, the dialog offers 'Save print-ready PDF…'
 * rather than an empty printer list — the composed artifact is useful on its
 * own, and a dialog that can only fail is worse than one that degrades."* So
 * `listPrinters` returns a RESULT carrying the reason rather than throwing, and
 * every caller can still reach the composed bytes.
 */

export interface PrinterInfo {
  id: string;
  name: string;
  isDefault: boolean;
  media: string[];
}

/**
 * What enumeration produced.
 *
 * ⚠ `printers: []` with an `error` is a real, expected state — no CUPS, a
 * headless box, a browser dev build — and it means "offer Save print-ready
 * PDF", never "printing is broken".
 */
export interface PrinterList {
  printers: PrinterInfo[];
  /** Why the list is empty, in the platform's own words. Absent on success. */
  error?: string;
}

/** Options only a driver can honour — see `compose.ts` for why these are not
 *  composed into the bytes. */
export interface SpoolOptions {
  copies: number;
  collate: boolean;
  duplex: "none" | "long" | "short";
  grayscale: boolean;
  /** ⚠ "none" is the 1:1 promise; see `spoolScalingFor`. */
  scaling: "none" | "fit";
  jobName?: string;
  /**
   * The queue's own name for an input tray, or absent for its default.
   *
   * ⚠⚠ **Absent is a CHOICE, not a gap.** Rust's `input_slot` is
   * `#[serde(default)]`, so absent means "whatever the queue does normally" —
   * which is the right behaviour and the reason this field can never be
   * required. ⚠ The value must be a name the queue itself printed
   * (`listInputSlots`), never one composed here: CUPS ignores an option name it
   * does not recognise, so an invented tray prints from the DEFAULT one with no
   * error anywhere. `print/mod.rs`'s own comment on `input_slot` says the same.
   */
  inputSlot?: string;
}

/**
 * Whether the driver may rescale the job.
 *
 * ⚠⚠ **This is the line that keeps a scaled drawing to scale, and it is easy to
 * get backwards.** CUPS scales to the destination media by default. At
 * `mode: "actual"` the composed sheet IS the drawing's own size and must reach
 * the paper untouched, so the driver is told `none` — otherwise §H3.3's ruler
 * gate fails with every byte in the file correct. At `fit` the composer has
 * already put the drawing on the media, so `fit` is harmless and matches intent.
 *
 * ⚠ `tile` is `none` too, and for the same reason as `scaleFor`: keeping the
 * scale is the whole reason to tile. A driver "helpfully" fitting each tile to
 * the sheet would undo the tiling.
 */
export function spoolScalingFor(job: PrintJob): SpoolOptions["scaling"] {
  return job.scaling.mode === "fit" ? "fit" : "none";
}

/** The driver options a job implies. */
export function spoolOptionsFor(job: PrintJob, jobName?: string): SpoolOptions {
  return {
    copies: Math.max(1, Math.floor(job.copies)),
    collate: job.collate,
    duplex: job.duplex,
    grayscale: job.grayscale,
    scaling: spoolScalingFor(job),
    jobName,
    /**
     * ⚠⚠ Emitted ALWAYS, `undefined` included, and that is deliberate — an
     * optional field that is only sometimes a key is a field `spool()` can
     * drop without anything noticing. `invokeStructFields.test.ts` reads this
     * literal for exactly that reason ("site 1").
     */
    inputSlot: "printer" in job.target ? job.target.inputSlot : undefined,
  };
}

/**
 * Printers this machine offers.
 *
 * ⚠ Never throws. See `PrinterList` — an empty list with a reason is a state the
 * dialog is built to handle.
 */
export async function listPrinters(): Promise<PrinterList> {
  if (!hasTauri()) {
    return { printers: [], error: desktopOnly("Printing").message };
  }
  try {
    const rows = await invoke<{ id: string; name: string; is_default: boolean; media: string[] }[]>(
      "printers_list",
    );
    return {
      printers: rows.map((r) => ({
        id: r.id, name: r.name, isDefault: r.is_default, media: r.media ?? [],
      })),
    };
  } catch (e) {
    return { printers: [], error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The input trays a queue offers, in the order the queue itself printed them.
 *
 * ⚠⚠ **Never throws, and an EMPTY list is the common case, not a failure.** A
 * queue whose options cannot be read still prints — from its default tray — so
 * the dialog must offer nothing to choose rather than refuse to print. Rust
 * answers `[]` for no CUPS, no such queue, and for Windows (whose `print` verb
 * takes no options at all); this side must not turn any of those into an error.
 * `print/mod.rs`: *"A tray picker that could take the whole plot surface down
 * would be a worse feature than no tray picker."*
 */
export async function listInputSlots(printer: string): Promise<string[]> {
  if (!hasTauri() || !printer) return [];
  try {
    return await invoke<string[]>("printer_input_slots", { printer });
  } catch {
    return [];
  }
}

/**
 * The tray this queue uses when nobody chooses one — the `*`-marked default.
 *
 * ⚠⚠ **This exists because "absent means the queue's default" was TRUE AND
 * INVISIBLE.** `print/mod.rs` records the cost in the sibling that shipped the
 * picker first: it listed every slot and pre-selected NONE, so a drafter had to
 * pick a tray they did not need in order to learn what would otherwise happen.
 *
 * ⚠ `undefined` is a real answer — a queue with one tray, or one that marks no
 * default, has no default to name. **A picker that cannot name the default must
 * still print.**
 */
export async function defaultInputSlot(printer: string): Promise<string | undefined> {
  if (!hasTauri() || !printer) return undefined;
  try {
    return (await invoke<string | null>("printer_default_input_slot", { printer })) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The three enumeration calls, behind one MUTABLE object.
 *
 * ⚠⚠ **THIS IS A PROBE SEAM, AND IT IS THE SANCTIONED ONE.** The probe harness
 * has no Tauri runtime — `hasTauri()` is `false` under the dev server — so
 * every function above degrades, and a probe driving this dialog can otherwise
 * only ever observe the EMPTY state. **A probe that can only see the degrade
 * would pass just as well if the tray picker had never been built**, which
 * under rule 81 is not a probe of the feature at all.
 *
 * ⚠ `probe-helpmenu` established the shape and the limit: *"Replace the HOST's
 * launcher, not the menu's handler — patching anything closer to the menu would
 * test the probe's own stub."* So the seam is here, at the IPC boundary, and
 * the dialog's own reaction to a list — populating, pre-selecting the default,
 * hiding itself when the list is empty, resetting when the printer changes — is
 * real code the probe cannot fake.
 *
 * ⚠ An ES module namespace is read-only, so `import * as spool` and assigning
 * does NOT work. That is why this is an object and not three loose exports.
 */
export const printHost = {
  listPrinters,
  listInputSlots,
  defaultInputSlot,
};

/**
 * Send a composed PDF at `path` to `printer`.
 *
 * ⚠ Throws on failure, carrying the SPOOLER's own message. `lp` names the queue
 * and the reason; a user told only "printing failed" has nothing to act on —
 * the same rule the export-degrade notice follows.
 */
export async function spool(path: string, printer: string, opts: SpoolOptions): Promise<string> {
  if (!hasTauri()) throw desktopOnly("Printing");
  return invoke<string>("print_spool", {
    path,
    printer,
    opts: {
      copies: opts.copies,
      collate: opts.collate,
      duplex: opts.duplex,
      grayscale: opts.grayscale,
      scaling: opts.scaling,
      job_name: opts.jobName ?? null,
      // ⚠ snake_case verbatim — `SpoolOptions` has no `rename_all`, which
      // `invokeStructFields.test.ts` allows by name and then checks key by key.
      input_slot: opts.inputSlot ?? null,
    },
  });
}

/**
 * What this platform will actually honour, for the dialog to say so up front.
 *
 * ⚠⚠ **Windows spools through the shell's `print` verb, which takes NO
 * options.** Copies, duplex and colour are the driver's defaults there. Saying
 * so before the job is sent is the difference between a known limitation and a
 * user who thinks they printed three collated double-sided copies and did not.
 * Stated rather than silently dropped.
 */
export function unsupportedSpoolOptions(job: PrintJob, platform = navigatorPlatform()): string[] {
  if (!/win/i.test(platform)) return [];
  const out: string[] = [];
  if (job.copies > 1) out.push(`${job.copies} copies`);
  if (job.duplex !== "none") out.push("double-sided");
  if (job.grayscale) out.push("greyscale");
  if (job.scaling.mode === "actual") out.push("exact 1:1 scaling");
  return out;
}

function navigatorPlatform(): string {
  return typeof navigator === "undefined" ? "" : navigator.platform || navigator.userAgent || "";
}
