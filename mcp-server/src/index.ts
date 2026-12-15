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

import { logDiagnostic } from "./logging.js";
import { createZoarMcpServer } from "./server.js";
import { createStdioTransport } from "./transport/stdio.js";

async function main(): Promise<void> {
  const instance = createZoarMcpServer();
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
    mode: "mock",
    transport: "stdio",
    browserConnected: false,
  });
}

main().catch(err => {
  logDiagnostic("error", "sidecar_fatal", {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exitCode = 1;
});
