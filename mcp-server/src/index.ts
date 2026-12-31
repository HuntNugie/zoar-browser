#!/usr/bin/env node
/**
 * Zoar Browser MCP Sidecar CLI entry point (M5-01 — stdio mock).
 *
 * Protocol guarantees:
 * - stdout carries strictly MCP JSON-RPC messages via StdioServerTransport.
 * - stderr carries optional structured diagnostics (redacted).
 * - Clean graceful shutdown on stdin EOF, SIGINT, and SIGTERM with zero
 *   leaked listeners or orphan handles.
 */

import { resolveDefaultEndpointPath } from "./client/endpoint.js";
import { IpcZoarGateway } from "./gateway/ipc-gateway.js";
import { logDiagnostic } from "./logging.js";
import { createZoarMcpServer } from "./server.js";
import { createStdioTransport } from "./transport/stdio.js";

function resolveServerConfig() {
  const rawMode = (process.env.ZOAR_MCP_MODE || "mock").trim().toLowerCase();
  if (rawMode === "ipc") {
    const explicitEndpoint = process.env.ZOAR_MCP_ENDPOINT?.trim() || undefined;
    const socketPath = process.env.ZOAR_MCP_SOCKET?.trim() || undefined;
    const endpointPath =
      explicitEndpoint ?? (socketPath ? undefined : resolveDefaultEndpointPath());
    const clientLabel =
      process.env.ZOAR_MCP_CLIENT_LABEL?.trim() || "Zoar MCP Local Client";
    const autoPairOnce = process.env.ZOAR_MCP_AUTO_PAIR !== "0";
    const pairingTicket = process.env.ZOAR_MCP_PAIRING_TICKET;
    delete process.env.ZOAR_MCP_PAIRING_TICKET;
    const ipcOpts: {
      endpointPath?: string;
      socketPath?: string;
      clientLabel: string;
      autoPairOnce: boolean;
      pairingTicket?: string;
    } = { clientLabel, autoPairOnce };
    if (endpointPath) {
      ipcOpts.endpointPath = endpointPath;
    }
    if (socketPath) {
      ipcOpts.socketPath = socketPath;
    }
    if (pairingTicket !== undefined) {
      if (!/^[a-f0-9]{32}$/.test(pairingTicket)) {
        throw new Error("Invalid Zoar pairing configuration.");
      }
      ipcOpts.pairingTicket = pairingTicket;
    }
    return {
      mode: "ipc" as const,
      gateway: new IpcZoarGateway(ipcOpts),
      requestTimeoutMs: 65_000,
    };
  }
  return {
    mode: "mock" as const,
    gateway: undefined,
    requestTimeoutMs: 5_000,
  };
}

async function main(): Promise<void> {
  const cfg = resolveServerConfig();
  const serverOpts: {
    mode: "mock" | "ipc";
    requestTimeoutMs: number;
    gateway?: IpcZoarGateway;
  } = {
    mode: cfg.mode,
    requestTimeoutMs: cfg.requestTimeoutMs,
  };
  if (cfg.gateway) {
    serverOpts.gateway = cfg.gateway;
  }
  const instance = createZoarMcpServer(serverOpts);
  const transport = createStdioTransport();

  let shuttingDown = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logDiagnostic("info", "sidecar_shutdown", { reason });
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    process.stdin.off("end", onStdinEnd);
    process.stdin.off("close", onStdinClose);
    try {
      await instance.close();
    } catch (err) {
      logDiagnostic("error", "sidecar_shutdown_error", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const onSigInt = (): void => {
    void shutdown("SIGINT");
  };
  const onSigTerm = (): void => {
    void shutdown("SIGTERM");
  };
  const onStdinEnd = (): void => {
    void shutdown("stdin_eof");
  };
  const onStdinClose = (): void => {
    void shutdown("stdin_close");
  };

  transport.onerror = (err: Error) => {
    logDiagnostic("warn", "transport_error", {
      error: err.message,
    });
  };
  transport.onclose = () => {
    void shutdown("transport_close");
  };

  process.once("SIGINT", onSigInt);
  process.once("SIGTERM", onSigTerm);
  process.stdin.once("end", onStdinEnd);
  process.stdin.once("close", onStdinClose);

  await instance.server.connect(transport);
  logDiagnostic("info", "sidecar_ready", {
    mode: cfg.mode,
    transport:
      cfg.mode === "ipc"
        ? process.platform === "win32"
          ? "stdio+win32-pipe"
          : "stdio+unix-ipc"
        : "stdio",
    browserConnected: false,
  });
}

main().catch(err => {
  logDiagnostic("error", "sidecar_fatal", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exitCode = 1;
});
