export interface TestSummary {
  tests: number;
  pass: number;
  fail: number;
  cancelled: number;
  skipped: number;
}
export interface GateStep {
  id: string;
  kind: "command" | "tests";
  ran: boolean;
  notRunBecause?: string;
  exit: number | null;
  summary?: TestSummary | null;
}
export function parseTestSummary(log: string): TestSummary | null;
export function failingTests(log: string): string[];
export function skipReasons(log: string): string[];
export function judgeStep(step: GateStep): { ok: boolean; why: string };
export function gateVerdict(
  steps: GateStep[],
  leftOut?: string[],
): { ok: boolean; complete: boolean; passed: boolean; judged: { id: string; ok: boolean; why: string }[]; leftOut: string[] };
export interface SiblingRecheck {
  files: number;
  tests: number;
  fail: number;
  cancelled: number;
  exit: number | null;
  failing: string[];
}
export function siblingDiff(
  then: unknown,
  now: { name: string; originMain: string | null }[],
): { moved: string[]; appeared: string[]; vanished: string[] };
export function receiptRefusal(
  receipt: unknown,
  here: { commit: string; host: string; siblings?: { name: string; originMain: string | null }[]; recheck?: SiblingRecheck | null },
): string | null;
