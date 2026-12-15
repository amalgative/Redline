import { useState } from "react";
import { Select } from "../common/Select";
import {
  PAPER_UNITS,
  SCALE_GROUPS,
  SCALE_PRESETS,
  scaleFromDefinition,
} from "../../engine/measure/scalePresets";
import type { RealUnit } from "../../engine/measure/units";
import { useSettingsStore } from "../../state/settingsStore";

/** Real-world units for the custom-scale entry's right-hand side. */
const REAL_UNIT_OPTS: { value: RealUnit; label: string }[] = [
  { value: "inch", label: "in" },
  { value: "foot", label: "ft" },
  { value: "yard", label: "yd" },
  { value: "mile", label: "mi" },
  { value: "millimeter", label: "mm" },
  { value: "centimeter", label: "cm" },
  { value: "meter", label: "m" },
  { value: "kilometer", label: "km" },
];

export function ScalesSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  // "Add scale" form (Defaults ▸ Scales): a (paper) = (real) definition + name.
  const [scaleForm, setScaleForm] = useState({
    name: "",
    paperVal: "1",
    paperUnit: "inch",
    realVal: "1",
    realUnit: "foot" as RealUnit,
  });

  // Scale presets (Defaults ▸ Scales): hide/show built-ins, add/remove custom.
  const sp = settings.scalePresets;
  const canAddScale =
    scaleFromDefinition(
      Number(scaleForm.paperVal),
      scaleForm.paperUnit,
      Number(scaleForm.realVal),
      scaleForm.realUnit,
    ) !== null;
  const toggleHiddenPreset = (id: string) =>
    update((s) => {
      const hidden = s.scalePresets.hidden.includes(id)
        ? s.scalePresets.hidden.filter((x) => x !== id)
        : [...s.scalePresets.hidden, id];
      return { ...s, scalePresets: { ...s.scalePresets, hidden } };
    });
  const removeCustomScale = (id: string) =>
    update((s) => ({
      ...s,
      scalePresets: { ...s.scalePresets, custom: s.scalePresets.custom.filter((c) => c.id !== id) },
    }));
  const addCustomScale = () => {
    const cal = scaleFromDefinition(
      Number(scaleForm.paperVal),
      scaleForm.paperUnit,
      Number(scaleForm.realVal),
      scaleForm.realUnit,
    );
    if (!cal) return;
    const name = scaleForm.name.trim() || `${scaleForm.paperVal} ${scaleForm.paperUnit} = ${scaleForm.realVal} ${scaleForm.realUnit}`;
    update((s) => ({
      ...s,
      scalePresets: {
        ...s.scalePresets,
        custom: [
          ...s.scalePresets.custom,
          { id: crypto.randomUUID(), name, scaleX: cal.scaleX, scaleY: cal.scaleY, unit: cal.unit, isAnisotropic: cal.isAnisotropic },
        ],
      },
    }));
    setScaleForm((f) => ({ ...f, name: "" }));
  };

  return (
    <section>
      <h4>Scale presets</h4>
      <p className="hint">
        Scales shown in the Measurements panel Preset dropdown. Hide unused presets or add your own.
      </p>
      <h4>Add a scale</h4>
      <label className="frow">
        <span>Name (optional)</span>
        <input
          type="text"
          placeholder='e.g. 1" = 30 mi'
          value={scaleForm.name}
          onChange={(e) => setScaleForm((f) => ({ ...f, name: e.target.value }))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canAddScale) addCustomScale();
          }}
        />
      </label>
      <label className="frow">
        <span>Scale (paper = real)</span>
        <span className="scale-def">
          <input
            type="number"
            min={0}
            step="any"
            value={scaleForm.paperVal}
            aria-label="Paper amount"
            onChange={(e) => setScaleForm((f) => ({ ...f, paperVal: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canAddScale) addCustomScale();
            }}
          />
          <Select<string>
            value={scaleForm.paperUnit}
            ariaLabel="Paper unit"
            onChange={(v) => setScaleForm((f) => ({ ...f, paperUnit: v }))}
            options={PAPER_UNITS.map((u) => ({ value: u.value, label: u.label }))}
          />
          <span className="scale-eq">=</span>
          <input
            type="number"
            min={0}
            step="any"
            value={scaleForm.realVal}
            aria-label="Real amount"
            onChange={(e) => setScaleForm((f) => ({ ...f, realVal: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && canAddScale) addCustomScale();
            }}
          />
          <Select<RealUnit>
            value={scaleForm.realUnit}
            ariaLabel="Real unit"
            onChange={(v) => setScaleForm((f) => ({ ...f, realUnit: v }))}
            options={REAL_UNIT_OPTS}
          />
        </span>
      </label>
      <button
        type="button"
        className="tool"
        disabled={!canAddScale}
        title={!canAddScale ? "Enter positive paper and real values" : undefined}
        onClick={addCustomScale}
      >
        ＋ Add scale
      </button>

      {sp.custom.length > 0 && (
        <>
          <h4>My scales</h4>
          {sp.custom.map((c) => (
            <label className="frow" key={c.id}>
              <span>{c.name}</span>
              <button className="tool danger" onClick={() => removeCustomScale(c.id)}>Remove</button>
            </label>
          ))}
        </>
      )}

      <h4>Built-in scales</h4>
      <p className="hint">Uncheck a scale to hide it from the Preset dropdown.</p>
      {SCALE_GROUPS.map((grp) => (
        <div key={grp}>
          <div className="scale-grouphdr">{grp}</div>
          {SCALE_PRESETS.filter((p) => p.group === grp).map((p) => (
            <label className="frow" key={p.id}>
              <span>{p.label}</span>
              <input
                type="checkbox"
                checked={!sp.hidden.includes(p.id)}
                onChange={() => toggleHiddenPreset(p.id)}
              />
            </label>
          ))}
        </div>
      ))}
    </section>
  );
}
