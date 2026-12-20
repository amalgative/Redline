/**
 * Batch Preflight Compliance Dashboard engine (`Track G3`).
 * Runs a `PreflightProfile` across multiple PDFs and summarizes pass/warn/fail
 * counts, top failing rules, CSV, and `.xlsx` reports.
 */

import { buildTablesXlsx } from "../export/exportXlsx";
import { runPreflightProfile, type PreflightProfile } from "../preflight/profiles";

export interface BatchPreflightFileResult {
  name: string;
  pageCount: number;
  failCount: number;
  warnCount: number;
  status: "pass" | "warn" | "fail" | "error";
  topIssue: string;
  error?: string;
}

export interface BatchPreflightRuleTally {
  rule: string;
  count: number;
  severity: "fail" | "warn";
}

export interface BatchPreflightDashboard {
  profileId: string;
  profileName: string;
  totalFiles: number;
  passFiles: number;
  warnFiles: number;
  failFiles: number;
  errorFiles: number;
  results: BatchPreflightFileResult[];
  topRules: BatchPreflightRuleTally[];
}

function csvCell(s: string): string {
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function runBatchPreflight(
  files: readonly { name: string; bytes: Uint8Array }[],
  profile: PreflightProfile,
  opts: {
    onProgress?: (done: number, total: number, currentName: string) => void;
    signal?: AbortSignal;
  } = {},
): Promise<BatchPreflightDashboard> {
  const results: BatchPreflightFileResult[] = [];
  const tally = new Map<string, { count: number; severity: "fail" | "warn" }>();

  for (let i = 0; i < files.length; i++) {
    if (opts.signal?.aborted) break;
    const f = files[i]!;
    opts.onProgress?.(i, files.length, f.name);
    try {
      const rep = await runPreflightProfile(f.bytes, profile, { signal: opts.signal });
      for (const finding of rep.findings) {
        const prev = tally.get(finding.rule);
        if (prev) {
          prev.count += 1;
          if (finding.severity === "fail") prev.severity = "fail";
        } else {
          tally.set(finding.rule, { count: 1, severity: finding.severity });
        }
      }
      const firstFail = rep.findings.find((x) => x.severity === "fail");
      const firstWarn = rep.findings.find((x) => x.severity === "warn");
      const status: BatchPreflightFileResult["status"] =
        rep.failCount > 0 ? "fail" : rep.warnCount > 0 ? "warn" : "pass";
      results.push({
        name: f.name,
        pageCount: rep.pageCount ?? 0,
        failCount: rep.failCount,
        warnCount: rep.warnCount,
        status,
        topIssue: (firstFail ?? firstWarn)?.label ?? "—",
      });
    } catch (e) {
      results.push({
        name: f.name,
        pageCount: 0,
        failCount: 0,
        warnCount: 0,
        status: "error",
        topIssue: e instanceof Error ? e.message : String(e),
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }
  opts.onProgress?.(files.length, files.length, "");

  const topRules: BatchPreflightRuleTally[] = [...tally.entries()]
    .map(([rule, v]) => ({ rule, count: v.count, severity: v.severity }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 12);

  return {
    profileId: profile.id,
    profileName: profile.name,
    totalFiles: results.length,
    passFiles: results.filter((r) => r.status === "pass").length,
    warnFiles: results.filter((r) => r.status === "warn").length,
    failFiles: results.filter((r) => r.status === "fail").length,
    errorFiles: results.filter((r) => r.status === "error").length,
    results,
    topRules,
  };
}

export function exportBatchPreflightCsv(dash: BatchPreflightDashboard): string {
  const header = ["file", "status", "pages", "fails", "warns", "top_issue"].join(",");
  const rows = dash.results.map((r) =>
    [
      csvCell(r.name),
      csvCell(r.status.toUpperCase()),
      String(r.pageCount),
      String(r.failCount),
      String(r.warnCount),
      csvCell(r.topIssue),
    ].join(","),
  );
  return [header, ...rows].join("\n");
}

export function exportBatchPreflightXlsx(dash: BatchPreflightDashboard): Uint8Array {
  return buildTablesXlsx([
    {
      name: "Files",
      headers: ["File", "Status", "Pages", "Fails", "Warnings", "Top Issue"],
      rows: dash.results.map((r) => [
        r.name,
        r.status.toUpperCase(),
        String(r.pageCount),
        String(r.failCount),
        String(r.warnCount),
        r.topIssue,
      ]),
    },
    {
      name: "Top Rules",
      headers: ["Rule", "Severity", "Occurrences"],
      rows: dash.topRules.map((t) => [t.rule, t.severity.toUpperCase(), String(t.count)]),
    },
  ]);
}
