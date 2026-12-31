import { useEffect, useMemo, useRef, useState } from "react";
import { useAiPanelStore } from "../state/aiPanelStore";
import { useDocumentsStore } from "../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../state/sceneStore";
import { useSpacesStore } from "../state/spacesStore";
import { useCalibrationStore } from "../state/calibrationStore";
import { useSettingsStore } from "../state/settingsStore";
import { resolveAssemblies, rollupAssemblies } from "../engine/measure/assemblies";
import { computeBidAlternatesAndRoomPivot } from "../engine/measure/bidAlternatesAndRoomPivot";
import { computeEmbodiedCarbon6dReport } from "../engine/measure/embodiedCarbon6d";
import { solveGoalSeekBidMargin } from "../engine/measure/goalSeekBidSolver";
import { pickSaveAnyFile, writeFileBytes } from "../ipc/commands";
import { useModalEscape } from "./useModalEscape";
import { Select } from "./common/Select";

interface Props {
  open: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}

type BenchTab = "leveling" | "sov" | "pivot";
const EMPTY_SPACES: never[] = [];

const fmtUsd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

async function saveOrDownloadXlsx(bytes: Uint8Array, filename: string, onDone: (msg: string) => void) {
  const dest = await pickSaveAnyFile(filename);
  if (dest) {
    await writeFileBytes(dest, bytes);
    onDone(`Exported ${filename}.`);
    return;
  }
  if (typeof document !== "undefined") {
    const blob = new Blob([bytes.buffer as ArrayBuffer], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    onDone(`Downloaded ${filename}.`);
  }
}

export function EstimatingBenchDialog({ open, onClose, onDone, onError }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const benchTab = useAiPanelStore((s) => s.estimatingBenchTab);
  const setBenchTab = useAiPanelStore((s) => s.setEstimatingBenchTab);
  const bidLeveling = useAiPanelStore((s) => s.bidLeveling);
  const exportBidLevelingXlsxBytes = useAiPanelStore((s) => s.exportBidLevelingXlsxBytes);
  const syncBidLevelingToSequence = useAiPanelStore((s) => s.syncBidLevelingToSequence);
  const exportAiaSovXlsxBytes = useAiPanelStore((s) => s.exportAiaSovXlsxBytes);
  const syncSovToSequence = useAiPanelStore((s) => s.syncSovToSequence);

  const activeDoc = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId) ?? null);
  const setCurrentPage = useDocumentsStore((s) => s.setCurrentPage);
  const scene = useSceneStore((s) => (activeDoc ? s.scenes[activeDoc.id] ?? EMPTY_SCENE : EMPTY_SCENE));
  const spaces = useSpacesStore((s) => (activeDoc ? s.byDoc[activeDoc.id]?.spaces ?? EMPTY_SPACES : EMPTY_SPACES));
  const cal = useCalibrationStore((s) => (activeDoc ? s.byDoc[activeDoc.id] ?? null : null));
  const rawAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);

  const [ohPct, setOhPct] = useState(10);
  const [contingencyPct, setContingencyPct] = useState(5);
  const [retainagePct, setRetainagePct] = useState(10);
  const [enabledAlts, setEnabledAlts] = useState<Record<string, boolean>>({});
  const [selectedWinners, setSelectedWinners] = useState<Record<string, string>>({});
  const [promotedBuyoutTotal, setPromotedBuyoutTotal] = useState<number | null>(null);
  const [goalSeekTarget, setGoalSeekTarget] = useState("");
  const [goalSeekNote, setGoalSeekNote] = useState<string | null>(null);
  const [pivotQuery, setPivotQuery] = useState("");
  const [busy, setBusy] = useState(false);

  useModalEscape(open && !busy, onClose);

  useEffect(() => {
    if (open) dialogRef.current?.focus();
  }, [open]);

  const assemblies = useMemo(() => resolveAssemblies(rawAssemblies), [rawAssemblies]);

  const bomRows = useMemo(
    () => rollupAssemblies(scene.markups, assemblies, cal),
    [scene.markups, assemblies, cal],
  );

  const updateComponentRate = (assemblyId: string, componentId: string, nextCost: number) => {
    if (!Number.isFinite(nextCost) || nextCost < 0) return;
    const base = assemblies.find((a) => a.id === assemblyId);
    if (!base) return;
    const updated = {
      ...base,
      components: base.components.map((c) =>
        c.id === componentId ? { ...c, unitCost: nextCost } : c,
      ),
    };
    const cur = useSettingsStore.getState().settings.takeoffAssemblies ?? [];
    const next = [...cur.filter((a) => a.id !== assemblyId), updated];
    useSettingsStore.getState().update((s) => ({ ...s, takeoffAssemblies: next }));
  };

  const resetCustomRates = () => {
    useSettingsStore.getState().update((s) => ({ ...s, takeoffAssemblies: [] }));
    onDone("Reset takeoff assembly rates to defaults.");
  };

  const exportPivotCsv = () => {
    const header = "Room,Page,Area_SF,Markups,Direct_Cost,Cost_Per_SF";
    const lines = filteredRooms.map(
      (r) =>
        `"${r.spaceName.replace(/"/g, '""')}",${r.page + 1},${r.areaSqFt.toFixed(1)},${r.markupCount},${r.directCost.toFixed(2)},${r.costPerSqFt.toFixed(2)}`,
    );
    const csv = [header, ...lines].join("\n") + "\n";
    if (typeof document !== "undefined") {
      const blob = new Blob([csv], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "room-carbon-pivot.csv";
      a.click();
      URL.revokeObjectURL(url);
      onDone("Downloaded room-carbon-pivot.csv.");
    }
  };

  const sovPivot = useMemo(() => {
    return computeBidAlternatesAndRoomPivot({
      markups: scene.markups,
      spaces,
      assemblies,
      calibration: cal,
      overheadPct: ohPct,
      profitPct: contingencyPct,
      taxPct: 0,
    });
  }, [scene.markups, spaces, assemblies, cal, ohPct, contingencyPct]);

  const carbonReport = useMemo(() => {
    const bom = rollupAssemblies(scene.markups, assemblies, cal);
    return computeEmbodiedCarbon6dReport({
      projectTitle: activeDoc?.name ?? "Project",
      bom,
      markups: scene.markups,
    });
  }, [activeDoc?.name, scene.markups, assemblies, cal]);

  const totalAdjusted = useMemo(() => {
    let total = sovPivot.baseBidGrandTotal;
    for (const alt of sovPivot.alternates) {
      const active = enabledAlts[alt.name] ?? true;
      if (!active) continue;
      total += alt.kind === "deduct" ? -Math.abs(alt.grandTotal) : alt.grandTotal;
    }
    return Math.round(total * 100) / 100;
  }, [sovPivot, enabledAlts]);

  const retainageHoldback = Math.round(totalAdjusted * (retainagePct / 100) * 100) / 100;

  const leveledWinnerTotal = useMemo(() => {
    if (!bidLeveling) return 0;
    let sum = 0;
    for (const row of bidLeveling.rows) {
      const chosenBidderId = selectedWinners[row.csiCode];
      const cell = chosenBidderId
        ? row.cells.find((c) => c.bidderId === chosenBidderId)
        : row.cells.reduce<typeof row.cells[number] | null>(
            (best, c) => (!best || c.pluggedAmount < best.pluggedAmount ? c : best),
            null,
          );
      sum += cell ? cell.pluggedAmount : row.baselineAmount;
    }
    return Math.round(sum * 100) / 100;
  }, [bidLeveling, selectedWinners]);

  const filteredRooms = useMemo(() => {
    const q = pivotQuery.trim().toLowerCase();
    if (!q) return sovPivot.rooms;
    return sovPivot.rooms.filter(
      (r) => r.spaceName.toLowerCase().includes(q) || `p.${r.page + 1}`.includes(q),
    );
  }, [sovPivot.rooms, pivotQuery]);

  if (!open) return null;

  const tabButton = (id: BenchTab, label: string) => (
    <button
      key={id}
      type="button"
      role="tab"
      aria-selected={benchTab === id}
      data-testid={`est-bench-tab-${id}`}
      className={`${benchTab === id ? "pnl-btn pnl-btn--sm" : "pnl-btn2 pnl-btn2--sm"}`}
      onClick={() => setBenchTab(id)}
    >
      {label}
    </button>
  );

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Estimating & Bid-Leveling Bench"
        data-testid="estimating-bench-dialog"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "min(1120px, 94vw)",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          background: "var(--bg-panel)",
          border: "1px solid var(--border)",
          boxShadow: "0 12px 40px rgba(0, 0, 0, 0.5)",
          color: "var(--text)",
        }}
      >
        <header className="modal-head">
          <strong>Estimating &amp; Bid-Leveling Bench</strong>
          <span className="hint">{activeDoc ? activeDoc.name : "No active drawing"}</span>
          <button
            type="button"
            className="pnl-head-btn"
            aria-label="Close Estimating Bench"
            onClick={onClose}
            style={{ marginLeft: "auto" }}
          >
            ×
          </button>
        </header>

        <div
          style={{
            display: "flex",
            gap: 6,
            padding: "8px 16px",
            borderBottom: "1px solid var(--border)",
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <div role="tablist" style={{ display: "flex", gap: 4 }}>
            {tabButton("leveling", "Bid Leveling")}
            {tabButton("sov", "5D SOV & Margin")}
            {tabButton("pivot", "Room & Carbon Pivot")}
          </div>
          <span style={{ marginLeft: "auto", fontSize: "0.85em", color: "var(--text-dim)" }}>
            Base: <strong>{fmtUsd(sovPivot.baseBidGrandTotal)}</strong> · Adjusted:{" "}
            <strong>{fmtUsd(totalAdjusted)}</strong> · Carbon:{" "}
            <strong>{carbonReport.totalTCo2e.toFixed(2)} tCO2e</strong>
          </span>
        </div>

        <div className="modal-body" style={{ paddingTop: 12 }}>
          {benchTab === "leveling" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {!bidLeveling || bidLeveling.rows.length === 0 ? (
                <div style={{ padding: 24, textAlign: "center", color: "var(--text-dim)" }}>
                  Import 1–5 subcontractor CSV quotes in the AI Takeoff panel to compare bids against your Redline 5D baseline here.
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", gap: 12, flexWrap: "wrap", fontSize: "0.88em" }}>
                    <span>Baseline: <strong>{fmtUsd(bidLeveling.baselineTotal)}</strong></span>
                    <span>Selected Winner Total: <strong>{fmtUsd(leveledWinnerTotal)}</strong></span>
                    <span>
                      Delta vs. Baseline:{" "}
                      <strong>
                        {leveledWinnerTotal - bidLeveling.baselineTotal >= 0 ? "+" : ""}
                        {fmtUsd(leveledWinnerTotal - bidLeveling.baselineTotal)}
                      </strong>
                    </span>
                    {bidLeveling.apparentLowBidder && (
                      <span>Apparent Low: <strong>{bidLeveling.apparentLowBidder}</strong></span>
                    )}
                    <button
                      type="button"
                      className="pnl-btn2 pnl-btn2--sm"
                      data-testid="est-bench-promote-winners"
                      onClick={() => {
                        setPromotedBuyoutTotal(leveledWinnerTotal);
                        setBenchTab("sov");
                        onDone(`Promoted selected winning bidders (${fmtUsd(leveledWinnerTotal)}) to 5D SOV comparison.`);
                      }}
                    >
                      Promote Winners to SOV
                    </button>
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table className="pnl-table" style={{ minWidth: "max-content" }}>
                      <thead>
                        <tr>
                          <th>CSI / Item</th>
                          <th className="num">Baseline</th>
                          {bidLeveling.bidders.map((b) => (
                            <th key={b.bidderId} className="num">
                              {b.bidderName}
                              {b.isApparentLow ? " ★" : ""}
                            </th>
                          ))}
                          <th>Winner</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bidLeveling.rows.map((row) => {
                          const lowCell = row.cells.reduce<typeof row.cells[number] | null>(
                            (best, c) => (!best || c.pluggedAmount < best.pluggedAmount ? c : best),
                            null,
                          );
                          const currentWinner = selectedWinners[row.csiCode] ?? lowCell?.bidderId ?? "";
                          return (
                            <tr key={row.itemNo + row.csiCode}>
                              <td>
                                <strong>{row.csiCode}</strong> — {row.description}
                              </td>
                              <td className="num">{fmtUsd(row.baselineAmount)}</td>
                              {row.cells.map((c) => {
                                const bg =
                                  c.status === "scope-gap"
                                    ? "rgba(234, 179, 8, 0.16)"
                                    : c.status === "outlier-high"
                                      ? "rgba(239, 68, 68, 0.18)"
                                      : c.status === "outlier-low"
                                        ? "rgba(59, 130, 246, 0.16)"
                                        : undefined;
                                const tag =
                                  c.status === "scope-gap"
                                    ? " (PLUG)"
                                    : c.status === "outlier-high" || c.status === "outlier-low"
                                      ? ` (${c.variancePct > 0 ? "+" : ""}${Math.round(c.variancePct)}%)`
                                      : "";
                                return (
                                  <td key={c.bidderId} className="num" style={bg ? { background: bg } : undefined}>
                                    {fmtUsd(c.pluggedAmount)}
                                    <span style={{ fontSize: "0.8em", color: "var(--text-dim)" }}>{tag}</span>
                                  </td>
                                );
                              })}
                              <td>
                                <Select
                                  ariaLabel={`Winning bidder for ${row.csiCode}`}
                                  value={currentWinner}
                                  onChange={(val) =>
                                    setSelectedWinners((prev) => ({ ...prev, [row.csiCode]: val }))
                                  }
                                  options={row.cells.map((c) => ({
                                    value: c.bidderId,
                                    label: c.bidderName,
                                  }))}
                                />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {benchTab === "sov" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.85em" }}>
                  <span>Overhead &amp; Profit: <strong>{ohPct}%</strong></span>
                  <input
                    type="range"
                    min={0}
                    max={30}
                    step={0.5}
                    value={ohPct}
                    onChange={(e) => setOhPct(Number(e.target.value))}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.85em" }}>
                  <span>Contingency / Profit: <strong>{contingencyPct}%</strong></span>
                  <input
                    type="range"
                    min={0}
                    max={25}
                    step={0.5}
                    value={contingencyPct}
                    onChange={(e) => setContingencyPct(Number(e.target.value))}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: "0.85em" }}>
                  <span>Retainage: <strong>{retainagePct}%</strong> ({fmtUsd(retainageHoldback)})</span>
                  <input
                    type="range"
                    min={0}
                    max={15}
                    step={1}
                    value={retainagePct}
                    onChange={(e) => setRetainagePct(Number(e.target.value))}
                  />
                </label>
              </div>

              {sovPivot.alternates.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <strong style={{ fontSize: "0.88em" }}>Add / Deduct Alternates</strong>
                  <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
                    {sovPivot.alternates.map((alt) => {
                      const checked = enabledAlts[alt.name] ?? true;
                      return (
                        <label
                          key={alt.name}
                          style={{ display: "flex", alignItems: "center", gap: 6, fontSize: "0.85em", cursor: "pointer" }}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setEnabledAlts((prev) => ({ ...prev, [alt.name]: e.target.checked }))
                            }
                          />
                          <span>
                            {alt.name} ({alt.kind === "deduct" ? "−" : "+"}
                            {fmtUsd(Math.abs(alt.grandTotal))})
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: "0.9em", padding: "8px 10px", border: "1px solid var(--border)" }}>
                <span>Base Direct: <strong>{fmtUsd(sovPivot.baseBidDirect)}</strong></span>
                <span>Base Grand Total: <strong>{fmtUsd(sovPivot.baseBidGrandTotal)}</strong></span>
                <span>Adjusted Total: <strong>{fmtUsd(totalAdjusted)}</strong></span>
                <span>Net Less Retainage: <strong>{fmtUsd(totalAdjusted - retainageHoldback)}</strong></span>
                {promotedBuyoutTotal !== null && (
                  <span>Leveled Buyout: <strong>{fmtUsd(promotedBuyoutTotal)}</strong></span>
                )}
              </div>

              <div
                data-testid="est-bench-goalseek"
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                  flexWrap: "wrap",
                  padding: "6px 10px",
                  border: "1px solid var(--border)",
                  background: "var(--bg-elev)",
                  fontSize: "0.84em",
                }}
              >
                <strong>Goal-Seek Target Bid:</strong>
                <input
                  type="number"
                  className="pnl-input"
                  data-testid="est-bench-goalseek-input"
                  placeholder="Target Grand Total ($)"
                  value={goalSeekTarget}
                  onChange={(e) => setGoalSeekTarget(e.target.value)}
                  style={{ maxWidth: 150 }}
                />
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="est-bench-goalseek-solve"
                  onClick={() => {
                    const target = Number(goalSeekTarget);
                    if (!Number.isFinite(target) || target <= 0) return;
                    const altNet = sovPivot.alternates.reduce((s, a) => {
                      if (!(enabledAlts[a.name] ?? true)) return s;
                      return s + (a.kind === "deduct" ? -Math.abs(a.directCost) : a.directCost);
                    }, 0);
                    const solved = solveGoalSeekBidMargin({
                      baseDirectCost: sovPivot.baseBidDirect,
                      alternatesNetDirectCost: altNet,
                      targetGrandTotal: target,
                      currentProfitPct: contingencyPct,
                    });
                    if (solved.feasible) setOhPct(solved.solvedOverheadPct);
                    setGoalSeekNote(solved.summary);
                  }}
                >
                  Solve OH&amp;P %
                </button>
                {goalSeekNote && <span style={{ color: "var(--text-dim)" }}>{goalSeekNote}</span>}
              </div>

              {bomRows.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <strong style={{ fontSize: "0.88em", flex: "1 1 auto" }}>
                      Inline Unit Rates ({bomRows.length} active components)
                    </strong>
                    <button type="button" className="pnl-head-btn" onClick={resetCustomRates}>
                      Reset Default Rates
                    </button>
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table className="pnl-table" style={{ minWidth: "max-content" }}>
                      <thead>
                        <tr>
                          <th>Assembly</th>
                          <th>Component</th>
                          <th className="num">Qty</th>
                          <th>Unit</th>
                          <th className="num">Unit Rate ($)</th>
                          <th className="num">Line Total</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bomRows.slice(0, 16).map((row) => {
                          const asm = assemblies.find((a) => a.id === row.assemblyId);
                          const comp = asm?.components.find((c) => c.id === row.componentId);
                          const unitCost = comp?.unitCost ?? 0;
                          return (
                            <tr key={`${row.assemblyId}::${row.componentId}`}>
                              <td>{row.assemblyName}</td>
                              <td>{row.componentName}</td>
                              <td className="num">{row.quantity.toFixed(1)}</td>
                              <td>{row.unit}</td>
                              <td className="num">
                                <input
                                  type="number"
                                  step="0.05"
                                  min="0"
                                  aria-label={`Unit cost for ${row.componentName}`}
                                  className="pnl-input"
                                  value={unitCost}
                                  onChange={(e) =>
                                    updateComponentRate(row.assemblyId, row.componentId, Number(e.target.value))
                                  }
                                  style={{ maxWidth: 82, textAlign: "right" }}
                                />
                              </td>
                              <td className="num"><strong>{fmtUsd(row.totalCost)}</strong></td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div style={{ overflowX: "auto" }}>
                <table className="pnl-table" style={{ minWidth: "max-content" }}>
                  <thead>
                    <tr>
                      <th>Scope Group</th>
                      <th className="num">Markups</th>
                      <th className="num">Direct Cost</th>
                      <th className="num">With OH&amp;P / Contingency</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td><strong>Base Bid</strong></td>
                      <td className="num">{scene.markups.length}</td>
                      <td className="num">{fmtUsd(sovPivot.baseBidDirect)}</td>
                      <td className="num">{fmtUsd(sovPivot.baseBidGrandTotal)}</td>
                    </tr>
                    {sovPivot.alternates.map((alt) => (
                      <tr key={alt.name}>
                        <td>{alt.name} ({alt.kind})</td>
                        <td className="num">{alt.markupCount}</td>
                        <td className="num">{fmtUsd(alt.directCost)}</td>
                        <td className="num">
                          {(enabledAlts[alt.name] ?? true) ? (alt.kind === "deduct" ? "−" : "+") : "Excluded · "}
                          {fmtUsd(Math.abs(alt.grandTotal))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {benchTab === "pivot" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  type="search"
                  className="pnl-input"
                  placeholder="Filter rooms or sheet (e.g. Classroom, p.40)…"
                  value={pivotQuery}
                  onChange={(e) => setPivotQuery(e.target.value)}
                  style={{ maxWidth: 320 }}
                />
                <span className="hint" style={{ flex: "1 1 auto" }}>
                  {filteredRooms.length} room(s) · 6D Total: {carbonReport.totalTCo2e.toFixed(2)} tCO2e
                </span>
                <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={exportPivotCsv}>
                  Export Pivot CSV
                </button>
              </div>
              <div style={{ overflowX: "auto" }}>
                <table className="pnl-table" style={{ minWidth: "max-content" }}>
                  <thead>
                    <tr>
                      <th>Room / Space</th>
                      <th className="num">Page</th>
                      <th className="num">Area (SF)</th>
                      <th className="num">Markups</th>
                      <th className="num">Direct Cost</th>
                      <th className="num">$/SF</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRooms.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: "center", color: "var(--text-dim)", padding: 16 }}>
                          No rooms match. Run Auto-Room Segmentation on a floor plan to populate the Room Pivot.
                        </td>
                      </tr>
                    ) : (
                      filteredRooms.map((r) => (
                        <tr key={r.spaceId}>
                          <td><strong>{r.spaceName}</strong></td>
                          <td className="num">p.{r.page + 1}</td>
                          <td className="num">{r.areaSqFt.toFixed(1)}</td>
                          <td className="num">{r.markupCount}</td>
                          <td className="num">{fmtUsd(r.directCost)}</td>
                          <td className="num">{fmtUsd(r.costPerSqFt)}</td>
                          <td>
                            <button
                              type="button"
                              className="pnl-head-btn"
                              onClick={() => {
                                if (activeDoc) {
                                  setCurrentPage(activeDoc.id, r.page);
                                  onClose();
                                }
                              }}
                            >
                              Jump
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <footer className="modal-foot" style={{ flexWrap: "wrap" }}>
          <button
            type="button"
            className="pnl-btn2"
            disabled={busy || !activeDoc}
            onClick={() => {
              setBusy(true);
              void exportAiaSovXlsxBytes({ retainagePct })
                .then((bytes) => (bytes ? saveOrDownloadXlsx(bytes, "aia-g702-g703-5d.xlsx", onDone) : undefined))
                .catch((e) => onError(e instanceof Error ? e.message : String(e)))
                .finally(() => setBusy(false));
            }}
          >
            Export AIA G702/G703 .xlsx
          </button>
          <button
            type="button"
            className="pnl-btn2"
            disabled={busy || !activeDoc || !bidLeveling}
            onClick={() => {
              setBusy(true);
              void exportBidLevelingXlsxBytes()
                .then((bytes) => (bytes ? saveOrDownloadXlsx(bytes, "bid-leveling-matrix.xlsx", onDone) : undefined))
                .catch((e) => onError(e instanceof Error ? e.message : String(e)))
                .finally(() => setBusy(false));
            }}
          >
            Export Bid Leveling .xlsx
          </button>
          <button
            type="button"
            className="pnl-btn2"
            disabled={busy || !activeDoc}
            onClick={() => {
              setBusy(true);
              const fn = benchTab === "leveling" && bidLeveling ? syncBidLevelingToSequence : syncSovToSequence;
              void fn()
                .then((r) => (r.ok ? onDone(r.message) : onError(r.message)))
                .catch((e) => onError(e instanceof Error ? e.message : String(e)))
                .finally(() => setBusy(false));
            }}
          >
            Sync to Sequence
          </button>
          <button type="button" className="pnl-btn" onClick={onClose} style={{ marginLeft: "auto" }}>
            Close
          </button>
        </footer>
      </div>
    </div>
  );
}
