/**
 * Bounded stdio transport wrapper for Zoar MCP sidecar.
 *
 * Uses official @modelcontextprotocol/server/stdio StdioServerTransport with a
 * tight maxBufferSize (256 KiB) to prevent unbounded memory consumption from
 * oversized JSON-RPC frames.
 */

import type { Readable, Writable } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

export const MAX_STDIO_BUFFER_BYTES = 256 * 1024;

export interface StdioTransportOptions {
  readonly stdin?: Readable;
  readonly stdout?: Writable;
  readonly maxBufferSize?: number;
}

export function createStdioTransport(
  options: StdioTransportOptions = {}
): StdioServerTransport {
  return new StdioServerTransport(
    options.stdin ?? process.stdin,
    options.stdout ?? process.stdout,
    {
      maxBufferSize: options.maxBufferSize ?? MAX_STDIO_BUFFER_BYTES,
    }
  );
}
