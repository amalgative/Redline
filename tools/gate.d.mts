export interface GateStepDef {
  job: "ts" | "rust";
  id: string;
  kind: "command" | "tests";
  argv?: string[];
  cargo?: string[];
  needsCargo?: boolean;
  env?: Record<string, string>;
  /** The `run:` line in `.github/workflows/gate.yml` this step stands for. */
  yaml: string;
}
export const GATE_STEPS: GateStepDef[];
