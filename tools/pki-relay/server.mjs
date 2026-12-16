#!/usr/bin/env node
/**
 * Zero-dependency Node HTTP server for self-hosting the stateless Amalgative
 * Redline Web PKI CORS relay (`PORT=8787 ALLOWED_ORIGIN=* node tools/pki-relay/server.mjs`).
 */
import http from "node:http";
import { Readable } from "node:stream";
import worker from "./worker.mjs";

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "127.0.0.1";
const env = { ALLOWED_ORIGIN: process.env.ALLOWED_ORIGIN || "*" };

const server = http.createServer(async (req, res) => {
  try {
    const fullUrl = `http://${req.headers.host || `${host}:${port}`}${req.url || "/"}`;
    const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
    const request = new Request(fullUrl, {
      method: req.method || "GET",
      headers: req.headers,
      body: hasBody ? Readable.toWeb(req) : undefined,
      duplex: hasBody ? "half" : undefined,
    });
    const response = await worker.fetch(request, env);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    const buf = Buffer.from(await response.arrayBuffer());
    res.end(buf);
  } catch (err) {
    res.statusCode = 500;
    res.end(err instanceof Error ? err.message : "Internal relay error");
  }
});

server.listen(port, host, () => {
  console.log(`Amalgative Redline PKI CORS relay listening on http://${host}:${port}`);
});
