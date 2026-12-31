export interface GoalSeekBidInput {
  baseDirectCost: number;
  alternatesNetDirectCost?: number;
  targetGrandTotal: number;
  currentProfitPct: number;
}

export interface GoalSeekBidResult {
  feasible: boolean;
  solvedOverheadPct: number;
  solvedGrandTotal: number;
  requiredVeSavings: number;
  summary: string;
}

/**
 * Solve the required Overhead % to hit `targetGrandTotal` given `baseDirectCost`
 * (+ optional net alternates direct cost) and `currentProfitPct`.
 *
 * Formula matches `computeBidRollup`:
 *   grandTotal = direct * (1 + oh/100) * (1 + profit/100)
 */
export function solveGoalSeekBidMargin(input: GoalSeekBidInput): GoalSeekBidResult {
  const direct = Math.max(0, input.baseDirectCost + (input.alternatesNetDirectCost ?? 0));
  const target = Math.max(0, input.targetGrandTotal);
  const profitMult = 1 + Math.max(0, input.currentProfitPct) / 100;

  if (direct <= 0) {
    return {
      feasible: false,
      solvedOverheadPct: 0,
      solvedGrandTotal: 0,
      requiredVeSavings: 0,
      summary: "No priced takeoff direct cost yet — assign assemblies or run Auto-Takeoff first.",
    };
  }

  const minTotalAtZeroOh = Math.round(direct * profitMult * 100) / 100;
  if (target < minTotalAtZeroOh) {
    const requiredDirect = target / profitMult;
    const veSavings = Math.round((direct - requiredDirect) * 100) / 100;
    return {
      feasible: false,
      solvedOverheadPct: 0,
      solvedGrandTotal: minTotalAtZeroOh,
      requiredVeSavings: veSavings,
      summary: `Target is below 0% OH floor ($${minTotalAtZeroOh.toLocaleString("en-US", { maximumFractionDigits: 2 })}) — needs $${veSavings.toLocaleString("en-US", { maximumFractionDigits: 2 })} direct VE reduction.`,
    };
  }

  const rawOhPct = ((target / (direct * profitMult)) - 1) * 100;
  const solvedOverheadPct = Math.round(Math.max(0, rawOhPct) * 100) / 100;
  const solvedGrandTotal = Math.round(direct * (1 + solvedOverheadPct / 100) * profitMult * 100) / 100;

  return {
    feasible: true,
    solvedOverheadPct,
    solvedGrandTotal,
    requiredVeSavings: 0,
    summary: `Solved OH = ${solvedOverheadPct.toFixed(2)}% → $${solvedGrandTotal.toLocaleString("en-US", { maximumFractionDigits: 2 })}`,
  };
}
