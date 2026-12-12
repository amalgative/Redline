#!/usr/bin/env node
/**
 * Amalgative Redline — MCP server.
 *
 * Bridges an AI client to a running Amalgative Redline. It is BOTH:
 *   1. an MCP server over stdio (the AI client connects here), and
 *   2. a WebSocket server (the Editor connects OUT to here — a webview can't host
 *      a server, but it can dial one).
 *
 * The Editor publishes its conductor tool manifest on connect; this process
 * relays those as MCP tools, and forwards each `tools/call` to the Editor's
 * conductor (the same schema-validated actions the GUI uses), returning the
 * result. See ../src/engine/conductor/ for the app side.
 *
 * Run:  cd mcp-server && npm install && node server.mjs
 * Env:  AMED_MCP_PORT (default 8787) — must match settings.ai.mcpBridge.url.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { WebSocketServer } from "ws";
import { randomUUID } from "node:crypto";

const PORT = Number(process.env.AMED_MCP_PORT || 8787);

// ── App connection (WebSocket) ──────────────────────────────────────────────
let appSocket = null;
let tools = []; // latest manifest from the Editor: { name, title, description, inputSchema }
const pending = new Map(); // dispatch id -> { resolve, timer }

const wss = new WebSocketServer({ host: "127.0.0.1", port: PORT });
wss.on("connection", (ws) => {
  appSocket = ws;
  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.t === "manifest" && Array.isArray(msg.tools)) {
      tools = msg.tools;
      console.error(`[amed-mcp] editor connected — ${tools.length} tools`);
    } else if (msg.t === "result" && pending.has(msg.id)) {
      const { resolve, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      resolve(msg);
    }
  });
  ws.on("close", () => {
    if (appSocket === ws) appSocket = null;
    console.error("[amed-mcp] editor disconnected");
  });
});
console.error(`[amed-mcp] waiting for the Editor on ws://127.0.0.1:${PORT}`);

/** Send an action to the Editor's conductor and await its result. */
function dispatch(name, params) {
  return new Promise((resolve) => {
    if (!appSocket || appSocket.readyState !== appSocket.OPEN) {
      resolve({ ok: false, error: "Editor is not connected to the MCP bridge." });
      return;
    }
    const id = randomUUID();
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ ok: false, error: "Editor dispatch timed out." });
    }, 15000);
    pending.set(id, { resolve, timer });
    appSocket.send(JSON.stringify({ t: "dispatch", id, name, params }));
  });
}

// ── MCP server (stdio) ──────────────────────────────────────────────────────
const server = new Server(
  { name: "amalgative-redline", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

// MCP requires each tool's inputSchema to be an object schema; degrade any
// non-object (or missing) schema to a permissive object so tools/list never
// fails validation.
const asObjectSchema = (s) =>
  s && typeof s === "object" && s.type === "object" ? s : { type: "object" };

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: tools.map((t) => ({
    name: t.name.replace(/\./g, "_"), // MCP tool names avoid dots
    description: `${t.title} — ${t.description}`,
    inputSchema: asObjectSchema(t.inputSchema),
  })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = String(req.params.name).replace(/_/g, "."); // back to conductor id
  const result = await dispatch(name, req.params.arguments ?? {});
  return {
    content: [{ type: "text", text: JSON.stringify(result.ok ? result.result : { error: result.error }) }],
    isError: !result.ok,
  };
});

await server.connect(new StdioServerTransport());
console.error("[amed-mcp] MCP stdio server ready");
