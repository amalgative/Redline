/** Types for `ciChecks.mjs`. */

export declare const EXIT: { YES: 0; NO: 1; UNKNOWN: 2 };
export declare function gateVerdictOf(runs: Array<{ event?: string; created_at?: string; status?: string; conclusion?: string } | null> | null | undefined): "passed" | "failed" | "pending" | "none";
export declare function main(argv: string[]): [number, string];
