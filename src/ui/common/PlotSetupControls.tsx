import type { PlotText } from "./plotHost";
import { useState } from "react";
import { Select } from "./Select";
import { Fieldset } from "./Fieldset";
import { describeSetup, setupNameRefusal, type PlotSetup } from "./plotDialogModel";

/**
 * Named PAGE SETUPS — apply one, save this one, forget one. PORTABLE.
 *
 * ⚠⚠ **The setups arrive and depart as DATA; where they live is the host's**
 * (decided 2026-08-12). Draft keeps them in the `.amdr` because that is what
 * "saved in the drawing" means there; the Editor has no drawing and will keep
 * them somewhere else. Nothing here knows which.
 *
 * ⚠ **The naming rules come from the model, not from this component.** A blank
 * name and a name already taken are refused in one place, so a host that grows
 * a second way to save a setup cannot grow a second opinion about what a legal
 * name is.
 */
export function PlotSetupControls({
  id,
  setups,
  appliedName,
  onApply,
  onSave,
  onDelete,
  onSetDefault,
  command,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  setups: readonly PlotSetup[];
  /** The setup in force, if the sheet is issuing under one. */
  appliedName?: string;
  onApply: (name: string) => void;
  /** ⚠ Called with a NAME only — the host reads the dialog's current answers. */
  onSave: (name: string) => void;
  onDelete: (name: string) => void;
  /**
   * Make the applied setup the host's DEFAULT (added 2026-10-06). ⚠ Optional:
   * a host with no default to keep omits it, and no button is drawn. Which
   * row IS the default is read off the rows' own `default` flag.
   */
  onSetDefault?: (name: string) => void;
  command?: string;  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  const refusal = naming === null ? null : setupNameRefusal(setups, naming, text);
  const applied = setups.find((s) => s.name === appliedName);

  return (
    <Fieldset {...(id ? { id } : {})} title={text.pageSetupTitle} {...(command ? { command } : {})}>
      {setups.length > 0 ? (
        <Select
          ariaLabel={text.pageSetup}
          value={appliedName ?? ""}
          options={[
            { value: "", label: text.none },
            ...setups.map((s) => ({
              value: s.name,
              label: s.default ? text.defaultMarked(s.name) : s.name,
            })),
          ]}
          onChange={(name: string) => onApply(name)}
        />
      ) : (
        <p className="hint">{text.noPageSetups}</p>
      )}

      {/*
        ⚠⚠ **What the applied setup DOES, under the control that applied it.**
        A setup that re-sizes the sheet and one that plots a check onto smaller
        paper are two different acts wearing one name in a list; `describeSetup`
        says which this is, and says it before the drafter presses Plot.
      */}
      {applied && <p className="hint">{describeSetup(applied, text.theSheet, text)}</p>}

      {naming === null ? (
        <button className="btn" onClick={() => setNaming(appliedName ?? "")}>
          {text.add}
        </button>
      ) : (
        <div style={{ marginTop: 6 }}>
          <input
            aria-label={text.pageSetupName}
            autoFocus
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setNaming(null);
              // ⚠ Enter saves only when the name is legal. A dialog that closed
              // on Enter and quietly did nothing is the shape of a drafter
              // believing they saved something they did not.
              if (e.key === "Enter" && !refusal) {
                onSave(naming.trim());
                setNaming(null);
              }
            }}
          />
          {refusal && (
            <p className="hint" style={{ color: "var(--error, #d67a8c)" }}>
              {refusal}
            </p>
          )}
          <button
            className="btn"
            disabled={!!refusal}
            onClick={() => {
              onSave(naming.trim());
              setNaming(null);
            }}
          >
            {text.save}
          </button>
          <button className="btn" onClick={() => setNaming(null)}>
            {text.cancel}
          </button>
        </div>
      )}

      {applied && naming === null && onSetDefault && (
        applied.default ? (
          <p className="hint">{text.isTheDefault}</p>
        ) : (
          <button className="btn" onClick={() => onSetDefault(applied.name)}>
            {text.setAsDefault}
          </button>
        )
      )}

      {applied && naming === null && (
        <button className="btn" onClick={() => onDelete(applied.name)}>
          {text.forgetNamed(applied.name)}
        </button>
      )}
    </Fieldset>
  );
}
