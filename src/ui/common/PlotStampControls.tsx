import type { PlotText } from "./plotHost";
import { Select } from "./Select";
import { Toggle } from "./Toggle";
import { Fieldset } from "./Fieldset";
import {
  stampText,
  type PlotStamp,
  type PlotStampValues,
  type StampCorner,
} from "./plotStamp";

/**
 * The **Plot stamp** group, as other CAD programs name it — PORTABLE.
 *
 * ⚠⚠ **The whole control is a PREVIEW OF A STRING.** A stamp is one line of
 * text a drafter will read off paper weeks later, and every other way of
 * offering it — six ticks and a corner — asks them to imagine the result. The
 * line below the ticks is the same `stampText` the file uses, so what is shown
 * here is what will be printed, character for character.
 *
 * ⚠ **TOGGLES, not checkboxes** (the project's standing rule, and by `Toggle`'s
 * own argument): each field is a MODE the stamp is in, not an item being added
 * to a list. There is no `<input type="checkbox">` anywhere in this dialog.
 *
 * ⚠ **The VALUES come from the host** and are only displayed. What a drawing is
 * called, who is logged in and how a date should read are three things this
 * component must never decide — see `PlotStampValues`.
 */
export function PlotStampControls({
  id,
  stamp,
  values,
  onStamp,
  command,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  stamp: PlotStamp;
  /** Already formatted by the host; shown, never computed. */
  values: PlotStampValues;
  onStamp: (next: PlotStamp) => void;
  command?: string;  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  const on = !!stamp.enabled;
  const set = (patch: Partial<PlotStamp>) => onStamp({ ...stamp, ...patch });
  const preview = stampText(stamp, values);

  /**
   * ⚠ A field with nothing behind it is offered but says what it would print.
   * Hiding it would make the stamp's contents depend on facts a drafter cannot
   * see — "why is there no login on this one" is a worse question than a row
   * that plainly reads that there is none.
   */
  const FIELDS: { key: keyof PlotStamp; label: string; value?: string }[] = [
    // ⚠ The KEY is identity — `PlotStamp`'s own field name, which the model
    // enumerates. The label is what a drafter reads, and the host names it.
    { key: "drawingName", label: text.stampField("drawingName"), value: values.drawingName },
    { key: "layoutName", label: text.stampField("layoutName"), value: values.layoutName },
    { key: "paperSize", label: text.stampField("paperSize"), value: values.paperSize },
    { key: "plotScale", label: text.stampField("plotScale"), value: values.plotScale },
    { key: "date", label: text.stampField("date"), value: values.date },
    { key: "login", label: text.stampField("login"), value: values.login },
  ];

  return (
    <Fieldset {...(id ? { id } : {})} title={text.plotStampTitle} {...(command ? { command } : {})}>
      <Toggle
        label={text.stampThisPlot}
        checked={on}
        onChange={(next: boolean) => set({ enabled: next })}
      />
      {on && (
        <>
          {FIELDS.map((f) => (
            <Toggle
              key={String(f.key)}
              label={f.value?.trim() ? text.stampFieldRow(f.label, f.value) : text.stampFieldEmpty(f.label)}
              checked={!!stamp[f.key]}
              onChange={(next: boolean) => set({ [f.key]: next } as Partial<PlotStamp>)}
            />
          ))}
          <Select
            ariaLabel={text.plotStampCorner}
            value={stamp.corner ?? "bottom-left"}
            options={[
              { value: "bottom-left", label: text.stampCorner("bottom-left") },
              { value: "bottom-right", label: text.stampCorner("bottom-right") },
              { value: "top-left", label: text.stampCorner("top-left") },
              { value: "top-right", label: text.stampCorner("top-right") },
            ]}
            onChange={(corner: string) => set({ corner: corner as StampCorner })}
          />
        </>
      )}
      {/*
        ⚠⚠ **The exact string, or the reason there is none.** "Switched on with
        every field unticked" prints nothing at all, and that is the one state
        where the toggle above and the paper disagree — so it is said here
        rather than discovered on the print.
      */}
      <p className="hint">
        {!on
          ? text.nothingAddedToPaper
          : preview
            ? text.stampPrints(preview)
            : text.nothingTicked}
      </p>
    </Fieldset>
  );
}
