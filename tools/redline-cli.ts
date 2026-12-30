#!/usr/bin/env -S node --import tsx
/**
 * Amalgative Redline — Headless VDC Automation CLI (Track 6).
 *
 * Usage:
 *   npm run cli -- qa <file.pdf> [--json <out.json>] [--md <out.md>] [--fail-on-critical]
 *   npm run cli -- sov <file.pdf> [--out <sov.csv>] [--scope <scope.md>] [--regional-factor <n>]
 *   npm run cli -- slip-sheet <base.pdf> <addendum.pdf> --out <updated.pdf> [--delta-csv <delta.csv>]
 *   npm run cli -- pipeline <base.pdf> [--addendum <add.pdf>] --out-dir <dir> [--fail-on-critical]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { vdcHeadless } from "../src/engine/batch/vdcPipeline";
const { auditPdfForVdc, exportHeadlessSov, slipSheetHeadless } = vdcHeadless;

function getFlag(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

function hasFlag(args: string[], flag: string): boolean {
  return args.includes(flag);
}

function usage(): void {
  console.log(
    [
      "Amalgative Redline Headless VDC CLI",
      "  qa <pdf> [--json <out.json>] [--md <out.md>] [--fail-on-critical]",
      "  sov <pdf> [--out <sov.csv>] [--xlsx <sov.xlsx>] [--scope <scope.md>] [--regional-factor <n>]",
      "  slip-sheet <base.pdf> <addendum.pdf> --out <updated.pdf> [--delta-csv <delta.csv>]",
      "  pipeline <base.pdf> [--addendum <add.pdf>] --out-dir <dir> [--fail-on-critical]",
    ].join("\n"),
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (!cmd || cmd === "-h" || cmd === "--help") {
    usage();
    return;
  }

  if (cmd === "qa") {
    const pdfPath = args[1];
    if (!pdfPath) throw new Error("qa requires <pdf> path");
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const res = await auditPdfForVdc(bytes, basename(pdfPath));
    const jsonOut = getFlag(args, "--json");
    const mdOut = getFlag(args, "--md");
    if (jsonOut) writeFileSync(jsonOut, JSON.stringify(res, null, 2), "utf8");
    if (mdOut) writeFileSync(mdOut, res.markdown, "utf8");
    console.log(
      `[redline-cli] qa ${res.documentName}: ${res.pageCount} pages, ${res.markupCount} markups, ${res.criticalCount} critical, ${res.warningCount} warnings`,
    );
    if (hasFlag(args, "--fail-on-critical") && res.criticalCount > 0) {
      process.exitCode = 2;
    }
    return;
  }

  if (cmd === "sov") {
    const pdfPath = args[1];
    if (!pdfPath) throw new Error("sov requires <pdf> path");
    const bytes = new Uint8Array(readFileSync(pdfPath));
    const rfRaw = getFlag(args, "--regional-factor");
    const regionalFactor = rfRaw ? Number(rfRaw) : undefined;
    const res = await exportHeadlessSov(bytes, basename(pdfPath), {
      ...(regionalFactor && Number.isFinite(regionalFactor) ? { regionalFactor } : {}),
    });
    const outPath = getFlag(args, "--out");
    const xlsxPath = getFlag(args, "--xlsx");
    const scopePath = getFlag(args, "--scope");
    if (outPath) writeFileSync(outPath, res.sovCsv, "utf8");
    if (xlsxPath) {
      const { buildAiaG702G703Xlsx } = await import("../src/engine/measure/bidWorkbook5d");
      writeFileSync(xlsxPath, buildAiaG702G703Xlsx(res.schedule));
    }
    if (scopePath) writeFileSync(scopePath, res.scopeMarkdown, "utf8");
    console.log(
      `[redline-cli] sov ${res.documentName}: ${res.schedule.rows.length} CSI lines, total $${res.grandTotal.toFixed(2)}`,
    );
    return;
  }

  if (cmd === "slip-sheet") {
    const basePath = args[1];
    const addPath = args[2];
    const outPath = getFlag(args, "--out");
    if (!basePath || !addPath || !outPath) {
      throw new Error("slip-sheet requires <base.pdf> <addendum.pdf> --out <updated.pdf>");
    }
    const res = await slipSheetHeadless({
      documentName: basename(basePath),
      baseBytes: new Uint8Array(readFileSync(basePath)),
      addendumName: basename(addPath),
      addendumBytes: new Uint8Array(readFileSync(addPath)),
    });
    writeFileSync(outPath, res.bytes);
    const deltaCsv = getFlag(args, "--delta-csv");
    if (deltaCsv) writeFileSync(deltaCsv, res.changeOrderCsv, "utf8");
    console.log(
      `[redline-cli] slip-sheet ${basename(basePath)}: replaced ${res.replacedCount}, clouds ${res.cloudsAdded}, impacted ${res.impact.impactedMarkups.length}`,
    );
    return;
  }

  if (cmd === "pipeline") {
    const basePath = args[1];
    const outDir = getFlag(args, "--out-dir");
    if (!basePath || !outDir) throw new Error("pipeline requires <base.pdf> --out-dir <dir>");
    mkdirSync(outDir, { recursive: true });
    let workingBytes = new Uint8Array(readFileSync(basePath));
    const addPath = getFlag(args, "--addendum");
    if (addPath) {
      const slip = await slipSheetHeadless({
        documentName: basename(basePath),
        baseBytes: workingBytes,
        addendumName: basename(addPath),
        addendumBytes: new Uint8Array(readFileSync(addPath)),
      });
      workingBytes = new Uint8Array(slip.bytes);
      writeFileSync(join(outDir, "updated.pdf"), workingBytes);
      writeFileSync(join(outDir, "addendum-delta.csv"), slip.changeOrderCsv, "utf8");
      writeFileSync(join(outDir, "addendum-summary.md"), slip.summaryMarkdown, "utf8");
    }
    const qa = await auditPdfForVdc(workingBytes, basename(basePath));
    const sov = await exportHeadlessSov(workingBytes, basename(basePath));
    writeFileSync(join(outDir, "vdc-qa.json"), JSON.stringify(qa, null, 2), "utf8");
    writeFileSync(join(outDir, "vdc-qa.md"), qa.markdown, "utf8");
    writeFileSync(join(outDir, "aia-g703-sov.csv"), sov.sovCsv, "utf8");
    writeFileSync(join(outDir, "scope-clarifications.md"), sov.scopeMarkdown, "utf8");
    console.log(
      `[redline-cli] pipeline ${basename(basePath)} -> ${outDir}: ${qa.criticalCount} critical, ${qa.warningCount} warnings, SOV $${sov.grandTotal.toFixed(2)}`,
    );
    if (hasFlag(args, "--fail-on-critical") && qa.criticalCount > 0) {
      process.exitCode = 2;
    }
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(`[redline-cli] error: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
