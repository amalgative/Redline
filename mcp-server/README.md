# Amalgative Editor — MCP server

Exposes the editor's **conductor** (see `../src/engine/conductor/`) as MCP tools,
so an AI client can inspect and drive a running Amalgative Editor through the
same schema-validated actions the GUI uses.

## Architecture

```
AI client  ──stdio(MCP)──►  mcp-server (this)  ◄──WebSocket──  Amalgative Editor
                             tools/list ← manifest published by the app
                             tools/call → dispatched to the app's conductor
```

The editor's webview can't host a server, so it **connects out** to this process
as a WebSocket client, publishes its tool manifest, and answers dispatch
requests. This process is both a WebSocket server (for the app) and an MCP stdio
server (for the AI client).

## Run

```sh
cd mcp-server
npm install
node server.mjs        # listens on ws://127.0.0.1:8787 (AMED_MCP_PORT to change)
```

Then in the editor: **Settings ▸ AI ▸ MCP bridge** → enable, URL
`ws://127.0.0.1:8787`. The server logs `editor connected — N tools` once it's up.

Point your MCP client at this server as a stdio MCP server, e.g.:

```json
{
  "mcpServers": {
    "amalgative": { "command": "node", "args": ["/abs/path/to/mcp-server/server.mjs"] }
  }
}
```

## Tools

Tool names are the conductor action ids with dots → underscores (e.g.
`markup_draw`, `view_navigate`, `scene_get`). Their input schemas come straight
from the conductor's Zod schemas. `markup_draw` etc. mutate through the command
bus, so everything the AI does is **undoable** in the app.

## Status

The **app-side bridge** (`src/engine/conductor/mcpBridge.ts`) is verified:
connect → publish manifest → answer dispatch → return result. The **stdio ↔ MCP
client** half of this server is standard `@modelcontextprotocol/sdk` boilerplate
and needs a real MCP client to exercise end-to-end (not run in CI yet).
