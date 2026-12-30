import { useMemo, useRef, useState } from "react";
import {
  BUILTIN_TAKEOFF_ASSEMBLIES,
  CSI_MASTERFORMAT_PACKS,
  exportCostCatalogCsv,
  importCostCatalogCsv,
  mergeCsiPackAssemblies,
  parseAssembliesJson,
  resolveAssemblies,
  serializeAssembliesJson,
  validateAssemblyFormula,
  type AssemblyComponent,
  type CsiPackId,
  type TakeoffAssembly,
} from "../../engine/measure/assemblies";
import {
  BUILTIN_UNIT_RATE_PRESETS,
  applyUnitRatesToAssemblies,
  exportUnitRatesCsv,
  exportUnitRatesJson,
  parseUnitRatesCsv,
  parseUnitRatesJson,
} from "../../engine/measure/unitRates";
import { pickSaveAnyFile, writeFileBytes } from "../../ipc/commands";
import { useSettingsStore } from "../../state/settingsStore";
import { Select } from "../common/Select";
import { useT } from "../useT";

const BUILTIN_IDS = new Set(BUILTIN_TAKEOFF_ASSEMBLIES.map((a) => a.id));

function slugifyId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `asm-${Date.now().toString(36)}`;
}

/**
 * Settings ▸ Tools ▸ Assemblies: manage custom & overridden Parametric Takeoff
 * Assemblies, component formulas, and CSV/JSON unit-cost libraries.
 */
export function AssembliesSettings() {
  const tr = useT();
  const customAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);
  const update = useSettingsStore((s) => s.update);
  const resolved = useMemo(() => resolveAssemblies(customAssemblies), [customAssemblies]);
  const customIds = useMemo(() => new Set(customAssemblies.map((a) => a.id)), [customAssemblies]);

  const [editing, setEditing] = useState<TakeoffAssembly | null>(null);
  const [csiPackId, setCsiPackId] = useState<CsiPackId>(CSI_MASTERFORMAT_PACKS[0]!.id);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const saveCustom = (nextList: TakeoffAssembly[]) => {
    update((s) => ({
      ...s,
      takeoffAssemblies: nextList.map((a) => ({
        ...a,
        components: a.components.map((c) => ({ ...c })),
      })),
    }));
  };

  const upsertAssembly = (asm: TakeoffAssembly) => {
    const exists = customAssemblies.some((x) => x.id === asm.id);
    saveCustom(
      exists
        ? customAssemblies.map((x) => (x.id === asm.id ? asm : x))
        : [...customAssemblies, asm],
    );
  };

  const removeCustom = (id: string) => {
    saveCustom(customAssemblies.filter((x) => x.id !== id));
    if (editing?.id === id) setEditing(null);
  };

  const startNew = () => {
    setErrMsg(null);
    setStatusMsg(null);
    const uid = `custom-asm-${Date.now().toString(36)}`;
    setEditing({
      id: uid,
      name: "New Takeoff Assembly",
      description: "",
      components: [
        { id: "comp-1", name: "Primary Material", unit: "ea", formula: "CEIL(Area / 32 * 1.05)", unitCost: 12.5 },
      ],
    });
  };

  const duplicateAssembly = (src: TakeoffAssembly) => {
    setErrMsg(null);
    setStatusMsg(null);
    const uid = `${slugifyId(src.id)}-copy-${Date.now().toString(36).slice(-4)}`;
    setEditing({
      id: uid,
      name: `${src.name} (Copy)`,
      description: src.description ?? "",
      components: src.components.map((c) => ({ ...c })),
    });
  };

  const saveDraft = () => {
    if (!editing) return;
    const cleanName = editing.name.trim();
    const cleanId = editing.id.trim() || slugifyId(cleanName);
    if (!cleanName) {
      setErrMsg("Assembly name cannot be empty.");
      return;
    }
    if (editing.components.length === 0) {
      setErrMsg("Add at least one component line to this assembly.");
      return;
    }
    const cleanComps: AssemblyComponent[] = [];
    for (let i = 0; i < editing.components.length; i++) {
      const c = editing.components[i]!;
      const cname = c.name.trim();
      const cid = c.id.trim() || slugifyId(cname) || `comp-${i + 1}`;
      const unit = c.unit.trim();
      const formula = c.formula.trim();
      if (!cname || !unit) {
        setErrMsg(`Component #${i + 1} needs both a name and a unit.`);
        return;
      }
      const fCheck = validateAssemblyFormula(formula);
      if (!fCheck.ok) {
        setErrMsg(`Component "${cname}": ${fCheck.error}`);
        return;
      }
      cleanComps.push({
        id: cid,
        name: cname,
        unit,
        formula,
        ...(c.unitCost !== undefined && Number.isFinite(c.unitCost) && c.unitCost >= 0
          ? { unitCost: c.unitCost }
          : {}),
      });
    }
    upsertAssembly({
      id: cleanId,
      name: cleanName,
      ...(editing.description?.trim() ? { description: editing.description.trim() } : {}),
      components: cleanComps,
    });
    setErrMsg(null);
    setStatusMsg(`Saved assembly "${cleanName}".`);
    setEditing(null);
  };

  const exportCsv = async () => {
    const csv = exportCostCatalogCsv(resolved);
    const target = await pickSaveAnyFile("takeoff-assemblies-catalog.csv");
    if (!target) return;
    await writeFileBytes(target, new TextEncoder().encode(csv), "text/csv;charset=utf-8");
    setErrMsg(null);
    setStatusMsg(`Exported ${resolved.length} assemblies to CSV.`);
  };

  const exportJson = async () => {
    const json = serializeAssembliesJson(resolved);
    const target = await pickSaveAnyFile("takeoff-assemblies.json");
    if (!target) return;
    await writeFileBytes(target, new TextEncoder().encode(json), "application/json");
    setErrMsg(null);
    setStatusMsg(`Exported ${resolved.length} assemblies to JSON.`);
  };

  const exportRates = async () => {
    const json = exportUnitRatesJson(resolved, { name: "Project Unit Rates", currency: "USD" });
    const target = await pickSaveAnyFile("project-unit-rates.amrates.json");
    if (!target) return;
    await writeFileBytes(target, new TextEncoder().encode(json), "application/json");
    setErrMsg(null);
    setStatusMsg(`Exported unit rates for ${resolved.length} assemblies.`);
  };

  const exportRatesCsv = async () => {
    const pack = parseUnitRatesJson(exportUnitRatesJson(resolved, { name: "Project Unit Rates", currency: "USD" }));
    if (!pack) return;
    const csv = exportUnitRatesCsv(pack);
    const target = await pickSaveAnyFile("project-unit-rates-5d.csv");
    if (!target) return;
    await writeFileBytes(target, new TextEncoder().encode(csv), "text/csv;charset=utf-8");
    setErrMsg(null);
    setStatusMsg(`Exported 5D CSV unit-rate book for ${resolved.length} assemblies.`);
  };

  const handleImportRatesFile = async (file: File) => {
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const text = await file.text();
      const isCsv = file.name.toLowerCase().endsWith(".csv") || !text.trimStart().startsWith("{");
      const pack = isCsv
        ? parseUnitRatesCsv(text, file.name.replace(/\.csv$/i, "") || "CSV Unit Rates")
        : parseUnitRatesJson(text);
      if (!pack) {
        setErrMsg("Invalid unit-rate library (.csv or .amrates.json).");
        return;
      }
      const applied = applyUnitRatesToAssemblies(resolved, pack);
      saveCustom(applied.assemblies);
      setEditing((cur) => {
        if (!cur) return cur;
        const updated = applied.assemblies.find((a) => a.id === cur.id);
        return updated ? { ...updated, components: updated.components.map((c) => ({ ...c })) } : cur;
      });
      setStatusMsg(`Applied "${pack.name}" (${applied.matchedCount} unit rates updated).`);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  };
  const ratesInputRef = useRef<HTMLInputElement>(null);

  const handleImportFile = async (file: File) => {
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith(".json") || text.trimStart().startsWith("[") || text.trimStart().startsWith("{")) {
        const res = parseAssembliesJson(text);
        if (res.assemblies.length === 0) {
          setErrMsg(res.errors[0] ?? "No valid assemblies found in JSON.");
          return;
        }
        const byId = new Map<string, TakeoffAssembly>(customAssemblies.map((a) => [a.id, a]));
        for (const a of res.assemblies) byId.set(a.id, a);
        saveCustom([...byId.values()]);
        setStatusMsg(
          `Imported ${res.assemblies.length} JSON assembl${res.assemblies.length === 1 ? "y" : "ies"}${res.errors.length ? ` (${res.errors.length} skipped)` : ""}.`,
        );
      } else {
        const res = importCostCatalogCsv(text, resolved);
        if (res.updatedCount === 0 && res.createdCount === 0) {
          setErrMsg(res.errors[0] ?? "No matching rows imported from CSV.");
          return;
        }
        const builtinById = new Map(BUILTIN_TAKEOFF_ASSEMBLIES.map((a) => [a.id, JSON.stringify(a)]));
        const nextCustom = res.assemblies.filter((a) => builtinById.get(a.id) !== JSON.stringify(a));
        saveCustom(nextCustom);
        setStatusMsg(
          `Imported CSV catalog: ${res.updatedCount} updated, ${res.createdCount} new${res.errors.length ? ` (${res.errors.length} row errors)` : ""}.`,
        );
      }
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <section>
      <h4>{tr("assemblies.title")}</h4>
      <p className="hint">
        Create custom parametric assemblies or customize built-in unit costs and formulas. Use variables{" "}
        <code>Length</code>, <code>Area</code>, <code>Volume</code>, <code>WallArea</code>, <code>Depth</code>,{" "}
        <code>Count</code>, and functions <code>ROUND</code>, <code>CEIL</code>, <code>IF</code>.
      </p>

      <div className="pnl-btnrow pnl-btnrow--wrap">
        <button type="button" className="tool active" data-testid="asm-new-btn" onClick={startNew}>
          {tr("assemblies.new")}
        </button>
        <button
          type="button"
          className="tool"
          data-testid="asm-import-btn"
          onClick={() => fileInputRef.current?.click()}
        >
          {tr("assemblies.import")}
        </button>
        <button type="button" className="tool" data-testid="asm-export-csv-btn" onClick={() => void exportCsv()}>
          {tr("assemblies.exportCsv")}
        </button>
        <button type="button" className="tool" data-testid="asm-export-json-btn" onClick={() => void exportJson()}>
          {tr("assemblies.exportJson")}
        </button>
        <button type="button" className="tool" data-testid="assemblies-rates-export" onClick={() => void exportRates()}>
          Export .amrates.json
        </button>
        <button type="button" className="tool" data-testid="assemblies-rates-csv-export" onClick={() => void exportRatesCsv()}>
          Export 5D Rates CSV
        </button>
        <button
          type="button"
          className="tool"
          data-testid="assemblies-rates-import"
          onClick={() => ratesInputRef.current?.click()}
        >
          Import Rates (.csv/.amrates)
        </button>
        <Select<string>
          value=""
          placeholder="Rate preset…"
          ariaLabel="Apply unit-rate preset"
          onChange={(presetName) => {
            const preset = BUILTIN_UNIT_RATE_PRESETS.find((p) => p.name === presetName);
            if (!preset) return;
            const applied = applyUnitRatesToAssemblies(resolved, preset);
            saveCustom(applied.assemblies);
            setEditing((cur) => {
              if (!cur) return cur;
              const updated = applied.assemblies.find((a) => a.id === cur.id);
              return updated ? { ...updated, components: updated.components.map((c) => ({ ...c })) } : cur;
            });
            setErrMsg(null);
            setStatusMsg(`Applied "${preset.name}" (${applied.matchedCount} unit rates updated).`);
          }}
          options={BUILTIN_UNIT_RATE_PRESETS.map((p) => ({ value: p.name, label: p.name }))}
        />
        <input
          ref={ratesInputRef}
          type="file"
          accept=".csv,.json,.amrates.json,text/csv,application/json"
          aria-label="Import unit rates library file"
          className="pnl-hidden-file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void handleImportRatesFile(f);
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.json,text/csv,application/json"
          aria-label="Import assembly library file"
          className="pnl-hidden-file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void handleImportFile(f);
          }}
        />
      </div>

      <div className="pnl-btnrow pnl-btnrow--wrap">
        <div className="dlg-grow" data-testid="asm-csi-pack-select">
          <Select<CsiPackId>
            className="asm-csi-select"
            value={csiPackId}
            ariaLabel="CSI MasterFormat assembly pack"
            onChange={(val) => setCsiPackId(val)}
            options={CSI_MASTERFORMAT_PACKS.map((p) => ({ value: p.id, label: p.label }))}
          />
        </div>
        <button
          type="button"
          className="tool"
          data-testid="asm-load-csi-btn"
          onClick={() => {
            const res = mergeCsiPackAssemblies(customAssemblies, csiPackId);
            saveCustom(res.assemblies);
            setErrMsg(null);
            setStatusMsg(
              `Loaded ${res.packLabel}: ${res.addedCount} added${res.updatedCount ? `, ${res.updatedCount} updated` : ""}.`,
            );
          }}
        >
          Load CSI Pack
        </button>
      </div>

      {errMsg && <p className="colcfg-err">{errMsg}</p>}
      {statusMsg && <p className="colcfg-hint">{statusMsg}</p>}

      {editing && (
        <div className="sigreq-card" data-testid="asm-editor">
          <div className="sigreq-row">
            <strong>{BUILTIN_IDS.has(editing.id) ? "Customize Built-In Assembly" : "Edit Custom Assembly"}</strong>
            <div className="pnl-btnrow">
              <button type="button" className="btn" data-testid="asm-save-btn" onClick={saveDraft}>
                {tr("assemblies.save")}
              </button>
              <button type="button" className="tool" onClick={() => { setEditing(null); setErrMsg(null); }}>
                Cancel
              </button>
            </div>
          </div>

          <label className="frow">
            <span>Name</span>
            <input
              type="text"
              data-testid="asm-edit-name"
              value={editing.name}
              onChange={(e) => setEditing({ ...editing, name: e.target.value })}
            />
          </label>
          <label className="frow">
            <span>Description</span>
            <input
              type="text"
              value={editing.description ?? ""}
              placeholder="Optional estimator notes"
              onChange={(e) => setEditing({ ...editing, description: e.target.value })}
            />
          </label>

          <div className="sigreq-row">
            <span className="hint">Components ({editing.components.length})</span>
            <button
              type="button"
              className="tool"
              data-testid="asm-add-comp-btn"
              onClick={() =>
                setEditing({
                  ...editing,
                  components: [
                    ...editing.components,
                    {
                      id: `comp-${editing.components.length + 1}`,
                      name: "Material Line",
                      unit: "ea",
                      formula: "CEIL(Area)",
                      unitCost: 1,
                    },
                  ],
                })
              }
            >
              {tr("assemblies.addComponent")}
            </button>
          </div>

          {editing.components.map((comp, ci) => {
            const fCheck = validateAssemblyFormula(comp.formula);
            return (
              <div key={`${comp.id}-${ci}`} className="sigreq-card">
                <div className="sigreq-row">
                  <input
                    className="profile-name asm-comp-name"
                    type="text"
                    aria-label={`Component ${ci + 1} name`}
                    placeholder="Component name"
                    value={comp.name}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        components: editing.components.map((x, j) => (j === ci ? { ...x, name: e.target.value } : x)),
                      })
                    }
                  />
                  <input
                    className="asm-comp-unit"
                    type="text"
                    aria-label={`Component ${ci + 1} unit`}
                    placeholder="Unit"
                    value={comp.unit}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        components: editing.components.map((x, j) => (j === ci ? { ...x, unit: e.target.value } : x)),
                      })
                    }
                  />
                  <input
                    className="asm-comp-cost"
                    type="number"
                    min={0}
                    step="0.01"
                    aria-label={`Component ${ci + 1} unit cost`}
                    placeholder="$/unit"
                    value={comp.unitCost ?? ""}
                    onChange={(e) => {
                      const val = e.target.value === "" ? undefined : Number(e.target.value);
                      setEditing({
                        ...editing,
                        components: editing.components.map((x, j) => (j === ci ? { ...x, unitCost: val } : x)),
                      });
                    }}
                  />
                  <button
                    type="button"
                    className="tool danger"
                    aria-label={`Remove component ${ci + 1}`}
                    disabled={editing.components.length <= 1}
                    onClick={() =>
                      setEditing({
                        ...editing,
                        components: editing.components.filter((_, j) => j !== ci),
                      })
                    }
                  >
                    ✕
                  </button>
                </div>
                <label className="frow">
                  <span>Formula</span>
                  <input
                    type="text"
                    aria-label={`Component ${ci + 1} formula`}
                    value={comp.formula}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        components: editing.components.map((x, j) => (j === ci ? { ...x, formula: e.target.value } : x)),
                      })
                    }
                  />
                </label>
                {!fCheck.ok && <span className="colcfg-err">{fCheck.error}</span>}
              </div>
            );
          })}
        </div>
      )}

      {resolved.map((asm) => {
        const isBuiltin = BUILTIN_IDS.has(asm.id);
        const isCustomized = isBuiltin && customIds.has(asm.id);
        return (
          <div key={asm.id} className="sigreq-card" data-testid={`asm-item-${asm.id}`}>
            <div className="sigreq-row">
              <div>
                <strong>{asm.name}</strong>{" "}
                <span className="hint">
                  {isCustomized ? "Built-in (customized)" : isBuiltin ? "Built-in" : "Custom"} ·{" "}
                  {asm.components.length} line{asm.components.length === 1 ? "" : "s"}
                </span>
              </div>
              <div className="pnl-btnrow pnl-btnrow--wrap">
                <button
                  type="button"
                  className="tool"
                  onClick={() => {
                    setErrMsg(null);
                    setEditing({
                      id: asm.id,
                      name: asm.name,
                      description: asm.description ?? "",
                      components: asm.components.map((c) => ({ ...c })),
                    });
                  }}
                >
                  Edit
                </button>
                <button type="button" className="tool" onClick={() => duplicateAssembly(asm)}>
                  Duplicate
                </button>
                {isCustomized && (
                  <button type="button" className="tool" onClick={() => removeCustom(asm.id)}>
                    Reset
                  </button>
                )}
                {!isBuiltin && (
                  <button type="button" className="tool danger" onClick={() => removeCustom(asm.id)}>
                    Delete
                  </button>
                )}
              </div>
            </div>
            {asm.description && <span className="hint">{asm.description}</span>}
          </div>
        );
      })}
    </section>
  );
}
