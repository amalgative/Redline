#!/usr/bin/env node
/**
 * Live desktop raw-IPC smoke check against the real Tauri v2 WebKitGTK binary.
 *
 * Serves `tools/tauri-ipc-smoke.html` through Vite on 127.0.0.1:1421, proxies
 * it on 127.0.0.1:1420 (matching `src-tauri/tauri.conf.json`'s `devUrl`), runs
 * `./src-tauri/target/debug/amalgative-redline` under headless `xvfb-run`, and
 * verifies all 10 native Rust compute commands over live raw binary IPC.
 */
import http from "node:http";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const BIN = resolve("src-tauri/target/debug/amalgative-redline");
const VITE_PORT = 1421;
const PROXY_PORT = 1420;
const TIMEOUT_MS = 60_000;

if (!existsSync(BIN)) {
  console.error(`Missing Tauri debug binary: ${BIN}`);
  process.exit(1);
}

function killProc(proc) {
  if (!proc || proc.pid == null) return;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    try { proc.kill("SIGTERM"); } catch { /* ignore */ }
  }
  setTimeout(() => {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
    }
  }, 500).unref();
}

async function waitForVite(timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${VITE_PORT}/tools/tauri-ipc-smoke.html`);
      if (res.ok) return;
    } catch {
      /* not ready yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Vite did not become ready on port ${VITE_PORT}`);
}

let viteProc = null;
let tauriProc = null;
let proxy = null;
let tauriStdout = "";
let tauriStderr = "";

try {
  viteProc = spawn(
    process.platform === "win32" ? "npx.cmd" : "npx",
    ["vite", "--host", "127.0.0.1", "--port", String(VITE_PORT), "--strictPort"],
    { stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  viteProc.stderr.on("data", (d) => {
    const s = d.toString();
    if (s.toLowerCase().includes("error")) process.stderr.write(`[vite] ${s}`);
  });

  await waitForVite();

  let resolveReport;
  const reportPromise = new Promise((res) => { resolveReport = res; });

  proxy = http.createServer((req, res) => {
    const rawUrl = req.url || "/";
    if (req.method === "POST" && rawUrl.startsWith("/__smoke_report")) {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
        try {
          resolveReport(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch (err) {
          resolveReport({ ok: false, results: [], error: `Invalid report JSON: ${err}` });
        }
      });
      return;
    }

    const qIdx = rawUrl.indexOf("?");
    const pathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
    const search = qIdx >= 0 ? rawUrl.slice(qIdx) : "";
    const targetPath = pathname === "/" ? `/tools/tauri-ipc-smoke.html${search}` : rawUrl;

    const proxyReq = http.request(
      {
        hostname: "127.0.0.1",
        port: VITE_PORT,
        path: targetPath,
        method: req.method,
        headers: { ...req.headers, host: `127.0.0.1:${VITE_PORT}` },
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res, { end: true });
      },
    );
    proxyReq.on("error", (err) => {
      if (!res.headersSent) res.writeHead(502);
      res.end(String(err));
    });
    req.pipe(proxyReq, { end: true });
  });

  await new Promise((res, rej) => {
    proxy.once("error", rej);
    proxy.listen(PROXY_PORT, "127.0.0.1", res);
  });

  tauriProc = spawn(
    "xvfb-run",
    ["-a", "env", "WEBKIT_DISABLE_DMABUF_RENDERER=1", "WEBKIT_DISABLE_COMPOSITING_MODE=1", BIN],
    { stdio: ["ignore", "pipe", "pipe"], detached: true },
  );
  tauriProc.stdout.on("data", (d) => { tauriStdout += d.toString(); });
  tauriProc.stderr.on("data", (d) => { tauriStderr += d.toString(); });

  const timeoutPromise = new Promise((_, rej) => {
    setTimeout(() => rej(new Error(`Timed out after ${TIMEOUT_MS}ms waiting for /__smoke_report`)), TIMEOUT_MS).unref();
  });

  const report = await Promise.race([reportPromise, timeoutPromise]);

  console.log("\n=== Live Tauri Raw-IPC Smoke Results ===");
  for (const r of report.results || []) {
    console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name.padEnd(28)} ${r.detail}`);
  }
  if (report.error) {
    console.error(`\nERROR: ${report.error}`);
  }
  const allPass = report.ok === true && Array.isArray(report.results) && report.results.length >= 11 && report.results.every((r) => r.pass);
  if (!allPass) {
    if (tauriStdout.trim()) console.error("\n--- Tauri stdout ---\n" + tauriStdout.trim());
    if (tauriStderr.trim()) console.error("\n--- Tauri stderr ---\n" + tauriStderr.trim());
    process.exitCode = 1;
  } else {
    console.log(`\nALL ${report.results.length}/${report.results.length} LIVE DESKTOP RAW-IPC CHECKS PASSED`);
  }
} catch (err) {
  console.error("Smoke check failed:", err);
  if (tauriStdout.trim()) console.error("\n--- Tauri stdout ---\n" + tauriStdout.trim());
  if (tauriStderr.trim()) console.error("\n--- Tauri stderr ---\n" + tauriStderr.trim());
  process.exitCode = 1;
} finally {
  killProc(tauriProc);
  killProc(viteProc);
  if (proxy) {
    try { proxy.closeAllConnections?.(); } catch { /* ignore */ }
    try { proxy.close(); } catch { /* ignore */ }
  }
}
process.exit(process.exitCode ?? 0);
