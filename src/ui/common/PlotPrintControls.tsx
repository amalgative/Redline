import type { PlotText } from "./plotHost";
import { Select } from "./Select";
import { Fieldset } from "./Fieldset";

/**
 * WHERE the plot goes — the host's printers, and how many. PORTABLE.
 *
 * ⚠⚠ **Printer discovery is NOT here, and that is a decision the plan file
 * makes at length.** `amalgative_editor` already parses `lpstat`, reads the
 * default queue and orders `lp`'s arguments so the printer follows `-d` and the
 * path comes last — ten Rust tests' worth. A second implementation of CUPS
 * argument order would be two copies of which only one is tested, and the
 * argument that would be wrong is `print-scaling`, which is the whole 1:1
 * promise. The queues arrive as a list; this offers them.
 *
 * ⚠⚠ **When there are no printers, this SAYS WHY and points at the PDF.** An
 * empty dropdown reads as "you have no printers"; the reason reads as what it
 * is — no CUPS, a browser preview, a queue that is not accepting. A dialog that
 * can still write a print-ready file is more use than one that only says no.
 */
export function PlotPrintControls({
  id,
  printers,
  unavailable,
  printerId,
  onPrinterId,
  copies,
  onCopies,
  trays = [],
  tray,
  onTray,
  command,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  /** The queues the host found, in the order it found them. */
  printers: readonly { id: string; label: string }[];
  /** Why there are none, when there are none. Shown, never parsed. */
  unavailable?: string;
  printerId?: string;
  onPrinterId: (id: string) => void;
  copies: number;
  onCopies: (n: number) => void;
  /**
   * The input trays this queue offers, by its OWN option values.
   *
   * ⚠ **Empty is ordinary and shows no picker at all** — plenty of queues have
   * one tray and no such option. A disabled control reading "<Default>" would
   * tell a drafter their printer had trays it could not reach.
   */
  trays?: readonly string[];
  /** ⚠ `undefined` is the queue's own default, which is what most jobs want. */
  tray?: string;
  onTray?: (tray: string | undefined) => void;
  command?: string;  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  return (
    <Fieldset {...(id ? { id } : {})} title={text.printerPlotter} {...(command ? { command } : {})}>
      <label className="frow">
        <span>{text.nameLabel}</span>
      </label>

      {printers.length === 0 ? (
        <p className="hint">{unavailable ?? text.noPrintersFound}</p>
      ) : (
        <>
          <Select
            ariaLabel={text.printer}
            value={printerId ?? ""}
            options={printers.map((p) => ({ value: p.id, label: p.label }))}
            onChange={onPrinterId}
          />
          {/*
            §13.1a's PAPER SOURCE (added 2026-08-14). ⚠ The values are the
            QUEUE'S OWN, read out of `lpoptions` and passed back verbatim —
            Draft never invents a tray name, because a name no driver has is
            silently ignored and the job prints from the default tray.
          */}
          {trays.length > 0 && onTray && (
            <>
              <label className="frow" style={{ marginTop: 6 }}>
                <span>{text.paperSourceLabel}</span>
              </label>
              <Select
                ariaLabel={text.paperSource}
                value={tray ?? ""}
                options={[
                  { value: "", label: text.printerDefault },
                  ...trays.map((t) => ({ value: t, label: t })),
                ]}
                onChange={(t: string) => onTray(t || undefined)}
              />
            </>
          )}
          <label className="frow" style={{ marginTop: 6 }}>
            <span>{text.numberOfCopies}</span>
            <input
              aria-label={text.copies}
              type="number"
              min={1}
              max={999}
              value={copies}
              /**
               * ⚠ **Clamped where it is READ, not only where it is typed.** A
               * drafter clearing the box to retype leaves it empty for a
               * keystroke, and `Number("")` is 0 — a job of zero copies that
               * some queues accept and print nothing for.
               */
              onChange={(e) => onCopies(Math.max(1, Math.min(999, Math.round(Number(e.target.value) || 1))))}
              style={{ width: 72 }}
            />
          </label>
        </>
      )}

      {/*
        ⚠ The 1:1 promise, stated where the print is set up rather than only in
        the code that keeps it. A drafter who knows Draft never lets the driver
        rescale can measure the print; one who does not has to take it on trust.
      */}
      <p className="hint">
        {text.sentAtScaleAbove}
      </p>
    </Fieldset>
  );
}
