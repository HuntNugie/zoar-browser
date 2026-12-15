/**
 * Zoar MCP Server factory wiring McpServer + ZoarGateway + P0 read-only tools.
 */

import { McpServer } from "@modelcontextprotocol/server";
import type { ZoarGateway } from "./gateway/interface.js";
import { MockZoarGateway, SIDECAR_VERSION } from "./gateway/mock-gateway.js";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  registerZoarTools,
} from "./tools/register.js";

export interface ZoarMcpServerOptions {
  readonly gateway?: ZoarGateway;
  readonly requestTimeoutMs?: number;
}

export interface ZoarMcpServerInstance {
  readonly server: McpServer;
  readonly gateway: ZoarGateway;
  close(): Promise<void>;
}

export function createZoarMcpServer(
  options: ZoarMcpServerOptions = {}
): ZoarMcpServerInstance {
  const gateway = options.gateway ?? new MockZoarGateway();
  const server = new McpServer(
    {
      name: "zoar-browser-mcp-mock",
      version: SIDECAR_VERSION,
    },
    {
      capabilities: {
        tools: {},
      },
      instructions:
        "Zoar Browser M5-01 mock MCP sidecar (read-only synthetic fixtures). No real browser profile or IPC connection is attached.",
    }
  );

  registerZoarTools(server, gateway, {
    requestTimeoutMs: options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
  });

  let closed = false;
  return {
    server,
    gateway,
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      try {
        await server.close();
      } finally {
        await gateway.close();
      }
    },
  };
}
