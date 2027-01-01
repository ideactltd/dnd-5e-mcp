#!/usr/bin/env node
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loadConfig } from "./config.js";
import { DndDb } from "./db.js";
import { createMcpServer } from "./mcp.js";
import { syncDatabase } from "./sync.js";

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return undefined;
  return JSON.parse(raw);
}

async function ensureDbReady() {
  const config = loadConfig();
  if (!existsSync(config.dbPath)) {
    if (!config.syncOnStart) {
      throw new Error(
        `Database not found at ${config.dbPath}. Run "npm run sync" first or set SYNC_ON_START=true.`,
      );
    }
    console.error(`[dnd-5e-mcp] No database at ${config.dbPath}; running initial sync...`);
    await syncDatabase(config);
  }
  return { config, db: new DndDb(config.dbPath, true) };
}

async function runStdio() {
  const { db } = await ensureDbReady();
  const server = createMcpServer(db);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[dnd-5e-mcp] Running on stdio transport");
}

async function runHttp() {
  const { config, db } = await ensureDbReady();

  const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    if (url.pathname === "/healthz" && req.method === "GET") {
      const meta = db.getMeta();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          synced_at: meta["synced_at"] ?? null,
          zh_count: Number(meta["zh_count"] ?? 0),
          en_count: Number(meta["en_count"] ?? 0),
        }),
      );
      return;
    }

    if (url.pathname === "/mcp") {
      if (req.method !== "POST") {
        res.writeHead(405, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Method not allowed; use POST /mcp" }));
        return;
      }
      try {
        const body = await readJsonBody(req);
        const server = createMcpServer(db);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined, // stateless: resilient across restarts & scales cleanly
        });
        res.on("close", () => {
          transport.close().catch(() => {});
          server.close().catch(() => {});
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
              id: null,
            }),
          );
        }
      }
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found. MCP endpoint is POST /mcp" }));
  });

  httpServer.listen(config.port, config.host, () => {
    console.error(
      `[dnd-5e-mcp] Streamable HTTP listening on http://${config.host}:${config.port}/mcp`,
    );
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("sync")) {
    const config = loadConfig();
    await syncDatabase(config);
    return;
  }
  if (args.includes("--stdio")) {
    await runStdio();
    return;
  }
  await runHttp();
}

main().catch((err) => {
  console.error("[dnd-5e-mcp] Fatal error:", err);
  process.exit(1);
});
