/**
 * Transport-agnostic local IPC transport adapters + future Streamable HTTP
 * contract boundary for Zoar Browser MCP sidecar (M6-02).
 *
 * Local-first V1 transports:
 * - UnixSocketIpcTransport (Linux x86-64): connects to owner-only Unix socket.
 * - WindowsNamedPipeIpcTransport (Windows x86-64): invokes bundled
 *   `zoar-mcp-pipe.exe dial` which enforces protected DACL + server PID +
 *   process creation time + interactive logon token + executable path checks.
 *
 * Remote-ready contract:
 * - StreamableHttpTransportContract is defined as an architectural boundary
 *   only and strictly fails closed in V1 (zero HTTP sockets or cloud calls).
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import net from "node:net";
import { ZoarMcpError } from "../errors/codes.js";
import {
  resolveWindowsPipeHelperPath,
  type IpcEndpointDescriptor,
  type Win32PipeEndpointDescriptor,
} from "./endpoint.js";

export type LocalTransportLabel = "stdio+unix-ipc" | "stdio+win32-pipe";

export interface IpcConnectionHandle {
  write(frame: Buffer, callback: (err?: Error | null) => void): void;
  onData(listener: (chunk: Buffer) => void): void;
  onClose(listener: () => void): void;
  onError(listener: (err: Error) => void): void;
  destroy(): void;
  readonly destroyed: boolean;
}

export interface LocalIpcTransportAdapter {
  readonly transportLabel: LocalTransportLabel;
  connect(signal: AbortSignal): Promise<IpcConnectionHandle>;
}

/**
 * Architectural boundary for a future authenticated Streamable HTTP transport.
 * Intentionally NOT implemented or enabled in V1.
 */
export interface StreamableHttpTransportContract {
  readonly kind: "streamable-http";
  readonly enabledInV1: false;
  connect(signal: AbortSignal): Promise<never>;
}

export function createDisabledStreamableHttpTransport(): StreamableHttpTransportContract {
  return {
    kind: "streamable-http",
    enabledInV1: false,
    async connect(): Promise<never> {
      throw new ZoarMcpError(
        "PERMISSION_DENIED",
        "Remote Streamable HTTP transport is not enabled in Zoar Browser V1. Use local stdio IPC."
      );
    },
  };
}

/**
 * Linux/POSIX Unix domain socket adapter.
 */
export class UnixSocketIpcTransport implements LocalIpcTransportAdapter {
  readonly transportLabel: LocalTransportLabel = "stdio+unix-ipc";
  readonly #socketPath: string;

  constructor(socketPath: string) {
    this.#socketPath = socketPath;
  }

  async connect(signal: AbortSignal): Promise<IpcConnectionHandle> {
    if (signal.aborted) {
      throw new ZoarMcpError("CANCELLED", "Request cancelled before connect.", true);
    }
    return await new Promise<IpcConnectionHandle>((resolve, reject) => {
      const sock = net.createConnection({ path: this.#socketPath });
      let settled = false;

      const onAbort = () => {
        if (!settled) {
          settled = true;
          sock.destroy();
          reject(new ZoarMcpError("CANCELLED", "IPC connect cancelled.", true));
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });

      const onConnect = () => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        sock.removeListener("error", onInitError);
        resolve({
          write(frame, cb) {
            sock.write(frame, cb);
          },
          onData(listener) {
            sock.on("data", listener);
          },
          onClose(listener) {
            sock.on("close", listener);
          },
          onError(listener) {
            sock.on("error", listener);
          },
          destroy() {
            if (!sock.destroyed) {
              sock.destroy();
            }
          },
          get destroyed() {
            return sock.destroyed;
          },
        });
      };

      const onInitError = () => {
        if (settled) {
          return;
        }
        settled = true;
        signal.removeEventListener("abort", onAbort);
        sock.destroy();
        reject(
          new ZoarMcpError(
            "BRIDGE_DISABLED",
            "Unable to connect to Zoar Browser local IPC socket."
          )
        );
      };

      sock.once("connect", onConnect);
      sock.once("error", onInitError);
    });
  }
}

export { resolveWindowsPipeHelperPath };

/**
 * Windows native named-pipe adapter backed by `zoar-mcp-pipe.exe dial`.
 *
 * The native helper performs protected DACL validation, GetNamedPipeServerProcessId,
 * GetProcessTimes creation-time binding, interactive-logon token verification, and
 * executable image-path verification before forwarding bounded 64 KiB frames over
 * private inherited stdio pipes.
 */
export class WindowsNamedPipeIpcTransport implements LocalIpcTransportAdapter {
  readonly transportLabel: LocalTransportLabel = "stdio+win32-pipe";
  readonly #descriptor: Win32PipeEndpointDescriptor;
  readonly #helperPath: string | undefined;

  constructor(descriptor: Win32PipeEndpointDescriptor, helperPath?: string) {
    this.#descriptor = descriptor;
    this.#helperPath = helperPath;
  }

  async connect(signal: AbortSignal): Promise<IpcConnectionHandle> {
    if (signal.aborted) {
      throw new ZoarMcpError("CANCELLED", "Request cancelled before connect.", true);
    }
    const helperExe = resolveWindowsPipeHelperPath(this.#helperPath);

    return await new Promise<IpcConnectionHandle>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(
          helperExe,
          [
            "dial",
            "--pipe",
            this.#descriptor.pipeName,
            "--pid",
            String(this.#descriptor.pipePid),
            "--created-high",
            String(this.#descriptor.pipeCreatedHigh),
            "--created-low",
            String(this.#descriptor.pipeCreatedLow),
          ],
          {
            stdio: ["pipe", "pipe", "pipe"],
            shell: false,
            windowsHide: true,
          }
        );
      } catch {
        reject(
          new ZoarMcpError(
            "BRIDGE_DISABLED",
            "Unable to start Windows named-pipe transport helper."
          )
        );
        return;
      }

      let settled = false;
      let destroyed = false;
      const dataListeners: Array<(chunk: Buffer) => void> = [];
      const closeListeners: Array<() => void> = [];
      const errorListeners: Array<(err: Error) => void> = [];
      let readyBuf = Buffer.alloc(0);

      const cleanupChild = () => {
        if (destroyed) {
          return;
        }
        destroyed = true;
        try {
          child.stdin.end();
        } catch {
          // Ignore.
        }
        try {
          if (child.exitCode === null && !child.killed) {
            child.kill();
          }
        } catch {
          // Ignore.
        }
      };

      const onAbort = () => {
        if (!settled) {
          settled = true;
          cleanupChild();
          reject(new ZoarMcpError("CANCELLED", "IPC connect cancelled.", true));
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });

      const readyMarker = Buffer.from("READY\n", "ascii");

      const handle: IpcConnectionHandle = {
        write(frame, cb) {
          if (destroyed || child.stdin.destroyed) {
            cb(new Error("Pipe transport is closed."));
            return;
          }
          child.stdin.write(frame, cb);
        },
        onData(listener) {
          dataListeners.push(listener);
        },
        onClose(listener) {
          closeListeners.push(listener);
        },
        onError(listener) {
          errorListeners.push(listener);
        },
        destroy: cleanupChild,
        get destroyed() {
          return destroyed || child.killed || child.exitCode !== null;
        },
      };

      // The native helper writes a single ASCII "READY\n" line on stderr after
      // completing VerifyServer + handshake; stdout carries pure length-prefixed frames.
      child.stderr.on("data", (chunk: Buffer) => {
        if (settled) {
          return;
        }
        readyBuf = Buffer.concat([readyBuf, chunk]);
        if (readyBuf.includes(readyMarker)) {
          settled = true;
          signal.removeEventListener("abort", onAbort);
          resolve(handle);
        }
      });

      child.stdout.on("data", (chunk: Buffer) => {
        for (const fn of dataListeners) {
          fn(chunk);
        }
      });

      child.once("error", err => {
        if (!settled) {
          settled = true;
          signal.removeEventListener("abort", onAbort);
          cleanupChild();
          reject(
            new ZoarMcpError(
              "BRIDGE_DISABLED",
              "Windows named-pipe transport helper failed to start."
            )
          );
          return;
        }
        for (const fn of errorListeners) {
          fn(err);
        }
      });

      child.once("close", () => {
        destroyed = true;
        if (!settled) {
          settled = true;
          signal.removeEventListener("abort", onAbort);
          reject(
            new ZoarMcpError(
              "BRIDGE_DISABLED",
              "Unable to connect to Zoar Browser Windows named-pipe bridge."
            )
          );
          return;
        }
        for (const fn of closeListeners) {
          fn();
        }
      });
    });
  }
}

export function createTransportAdapterFromDescriptor(
  descriptor: IpcEndpointDescriptor,
  options: { readonly windowsPipeHelperPath?: string } = {}
): LocalIpcTransportAdapter {
  if (descriptor.transport === "win32-named-pipe") {
    return new WindowsNamedPipeIpcTransport(
      descriptor,
      options.windowsPipeHelperPath
    );
  }
  return new UnixSocketIpcTransport(descriptor.socketPath);
}
