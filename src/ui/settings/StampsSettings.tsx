import { type UserSettings } from "../../engine/settings/schema";
import { alphaLabel } from "../../engine/symbols/stampVars";
import { useSettingsStore } from "../../state/settingsStore";

/** Dynamic stamp revision value, Bates numbering, and auto-increment counters. */
export function StampsSettings() {
  const settings = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const setBates = (p: Partial<UserSettings["bates"]>) =>
    update((s) => ({ ...s, bates: { ...s.bates, ...p } }));
  const setCounters = (p: Partial<UserSettings["counters"]>) =>
    update((s) => ({ ...s, counters: { ...s.counters, ...p } }));

  return (
    <section>
      <h4>Dynamic stamps</h4>
      <p className="hint">
        Dynamic stamps live in the Stamp Collection panel under “Dynamic Stamps”. When placed,
        their tokens resolve to text you can still edit: <code>{"{date}"}</code>,{" "}
        <code>{"{time}"}</code>, <code>{"{datetime}"}</code>, <code>{"{user}"}</code>,{" "}
        <code>{"{title}"}</code>, <code>{"{initials}"}</code>, <code>{"{file}"}</code>,{" "}
        <code>{"{filestem}"}</code>, <code>{"{page}"}</code>, <code>{"{pages}"}</code>,{" "}
        <code>{"{sheet}"}</code>, <code>{"{rev}"}</code>, <code>{"{bates}"}</code>,{" "}
        <code>{"{count}"}</code>, and <code>{"{alpha}"}</code>. The
        same tokens work in a composite stamp's text — so a saved detail callout can
        auto-number itself.
      </p>

      <h4>Revision</h4>
      <p className="hint">
        The value <code>{"{rev}"}</code> resolves to — typed once per issue, then stamped
        across the set. <code>{"{sheet}"}</code> needs no setting: it reads the sheet's own
        label (an override from the Pages panel, else the PDF's page label, else the page
        number).
      </p>
      <label className="frow"><span>Revision <code>{"{rev}"}</code></span>
        <input type="text" value={settings.stampVars.rev} placeholder="e.g. 3 or B"
          onChange={(e) => update((s) => ({ ...s, stampVars: { ...s.stampVars, rev: e.target.value } }))} /></label>

      <h4>Bates numbering</h4>
      <p className="hint">
        Sequential legal index for the <code>{"{bates}"}</code> stamp. Each stamp placed advances
        the number.
      </p>
      <label className="frow"><span>Prefix</span>
        <input type="text" value={settings.bates.prefix} placeholder="e.g. ABC-"
          onChange={(e) => setBates({ prefix: e.target.value })} /></label>
      <label className="frow"><span>Suffix</span>
        <input type="text" value={settings.bates.suffix}
          onChange={(e) => setBates({ suffix: e.target.value })} /></label>
      <label className="frow"><span>Next number</span>
        <input type="number" min={0} value={settings.bates.next}
          onChange={(e) => setBates({ next: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></label>
      <label className="frow"><span>Digits (zero-pad)</span>
        <input type="number" min={1} max={12} value={settings.bates.digits}
          onChange={(e) => setBates({ digits: Math.max(1, Math.min(12, Math.floor(Number(e.target.value) || 6))) })} /></label>
      <label className="frow"><span>Preview</span>
        <span className="hint">
          {`${settings.bates.prefix}${String(settings.bates.next).padStart(settings.bates.digits, "0")}${settings.bates.suffix}`}
        </span></label>
      <button className="btn" onClick={() => setBates({ next: 1 })}>Reset counter to 1</button>

      <h4>Auto-increment counters</h4>
      <p className="hint">
        A stamp (or composite-stamp text) whose text embeds <code>{"{count}"}</code> or{" "}
        <code>{"{alpha}"}</code> advances the matching counter each time it's placed.
      </p>
      <label className="frow"><span>Next number <code>{"{count}"}</code></span>
        <input type="number" min={0} value={settings.counters.count}
          onChange={(e) => setCounters({ count: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /></label>
      <label className="frow"><span>Next letter <code>{"{alpha}"}</code></span>
        <span className="hint">{alphaLabel(settings.counters.alpha)}</span></label>
      <div className="frow">
        <button className="btn" onClick={() => setCounters({ count: 1 })}>Reset number</button>
        <button className="btn" onClick={() => setCounters({ alpha: 0 })}>Reset letter to A</button>
      </div>
    </section>
  );
}
