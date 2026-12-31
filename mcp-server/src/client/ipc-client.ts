/**
 * Local Unix Domain Socket IPC client for Zoar Browser M5-02.
 *
 * Security invariants:
 * - Connects strictly to a local Unix domain socket path (no TCP/HTTP/LAN).
 * - Holds ephemeral connection-only credentials strictly in memory (never
 *   written to disk, CLI args, env vars, logs, or MCP tool responses).
 * - Generates a fresh CSPRNG nonce and request ID for every authenticated call.
 * - Enforces pre-allocation 64 KiB frame cap, request timeouts, and AbortSignal.
 */

import crypto from "node:crypto";
import net from "node:net";
import { ZoarMcpError, type ZoarErrorCode, ZOAR_ERROR_CODES } from "../errors/codes.js";
import { logDiagnostic } from "../logging.js";
import {
  IPC_PROTOCOL_VERSION,
  IpcFrameDecoder,
  MAX_IPC_FRAME_BYTES,
  encodeIpcFrame,
} from "./framing.js";

const DEFAULT_IPC_TIMEOUT_MS = 5_000;
const DEFAULT_PAIRING_TIMEOUT_MS = 65_000;

const KNOWN_ERROR_SET = new Set<string>(ZOAR_ERROR_CODES);

function coerceErrorCode(code: unknown): ZoarErrorCode {
  if (typeof code === "string" && KNOWN_ERROR_SET.has(code)) {
    return code as ZoarErrorCode;
  }
  return "INTERNAL_ERROR";
}

export interface EphemeralGrantState {
  readonly agentId: string;
  readonly claimedLabel: string;
  readonly instanceId: string;
  readonly credential: string;
  readonly capabilities: readonly string[];
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly revocationEpoch: number;
}

export interface BrowserConnectionStatus {
  readonly ok: true;
  readonly mode: "ipc";
  readonly browserConnected: true;
  readonly authenticated: true;
  readonly realProfileAccessed: false;
  readonly metadataToolsEnabled: boolean;
  readonly accessLevel: "connection-only" | "read-only-metadata";
  readonly agentId: string;
  readonly claimedLabel: string;
  readonly instanceId: string;
  readonly capabilities: readonly string[];
  readonly authorizedCapabilities?: readonly string[];
  readonly supportedCapabilities?: readonly string[];
  readonly metadataGrantExpiresAt?: number | null;
  readonly expiresAt: number;
  readonly revocationEpoch: number;
  readonly notice: string;
}

export interface MetadataPermissionGrantResult {
  readonly granted: true;
  readonly grantId: string;
  readonly agentId: string;
  readonly capabilities: readonly string[];
  readonly workspaceCount: number;
  readonly tabCount: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly revocationEpoch: number;
}

interface PendingRpc {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
  readonly cleanupAbort: () => void;
}

export class ZoarIpcClient {
  readonly #socketPath: string;
  readonly #expectedInstanceId: string | null;
  #socket: net.Socket | null = null;
  #decoder = new IpcFrameDecoder(MAX_IPC_FRAME_BYTES);
  #pending = new Map<string, PendingRpc>();
  #grant: EphemeralGrantState | null = null;
  #closed = false;

  constructor(options: {
    readonly socketPath: string;
    readonly expectedInstanceId?: string | null;
  }) {
    this.#socketPath = options.socketPath;
    this.#expectedInstanceId = options.expectedInstanceId ?? null;
  }

  get isPaired(): boolean {
    return this.#grant !== null && Date.now() < this.#grant.expiresAt;
  }

  get grantInfo(): Omit<EphemeralGrantState, "credential"> | null {
    if (!this.#grant) {
      return null;
    }
    const { credential: _redacted, ...safe } = this.#grant;
    return safe;
  }

  clearGrant(): void {
    this.#grant = null;
  }

  async #ensureConnected(signal: AbortSignal): Promise<net.Socket> {
    if (this.#closed) {
      throw new ZoarMcpError("BRIDGE_DISABLED", "IPC client is closed.");
    }
    if (signal.aborted) {
      throw new ZoarMcpError("CANCELLED", "Request cancelled before connect.", true);
    }
    if (this.#socket && !this.#socket.destroyed) {
      return this.#socket;
    }
    if (this.#grant) {
      this.#closed = true;
      this.#grant = null;
      throw new ZoarMcpError("BRIDGE_DISABLED", "Start a new pairing after disconnect.");
    }

    return await new Promise<net.Socket>((resolve, reject) => {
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
        this.#attachSocketHandlers(sock);
        this.#socket = sock;
        resolve(sock);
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

  #attachSocketHandlers(sock: net.Socket): void {
    this.#decoder.reset();

    sock.on("data", (chunk: Buffer) => {
      let messages: unknown[];
      try {
        messages = this.#decoder.push(chunk);
      } catch (err) {
        logDiagnostic("warn", "ipc_frame_decode_error", {
          error: err instanceof Error ? err.message : String(err),
        });
        this.#dropSocket(
          new ZoarMcpError("INVALID_INPUT", "Malformed IPC response frame.")
        );
        return;
      }

      for (const raw of messages) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          continue;
        }
        const msg = raw as Record<string, unknown>;
        const id = typeof msg.id === "string" ? msg.id : null;
        if (!id) {
          continue;
        }
        const pending = this.#pending.get(id);
        if (!pending) {
          continue;
        }
        this.#pending.delete(id);
        clearTimeout(pending.timer);
        pending.cleanupAbort();
        pending.resolve(msg);
      }
    });

    sock.on("close", () => {
      this.#dropSocket(
        new ZoarMcpError(
          "BRIDGE_DISABLED",
          "Local IPC connection was closed by Zoar Browser."
        )
      );
    });

    sock.on("error", () => {
      this.#dropSocket(
        new ZoarMcpError(
          "BRIDGE_DISABLED",
          "Local IPC transport error."
        )
      );
    });
  }

  #dropSocket(reasonErr: Error): void {
    if (this.#grant) {
      this.#closed = true;
      this.#grant = null;
    }
    if (this.#socket) {
      const s = this.#socket;
      this.#socket = null;
      if (!s.destroyed) {
        s.destroy();
      }
    }
    this.#decoder.reset();
    for (const [id, pending] of this.#pending.entries()) {
      this.#pending.delete(id);
      clearTimeout(pending.timer);
      pending.cleanupAbort();
      pending.reject(reasonErr);
    }
  }

  async sendRawRequest(
    payload: Record<string, unknown>,
    options: { readonly signal: AbortSignal; readonly timeoutMs?: number }
  ): Promise<Record<string, unknown>> {
    const sock = await this.#ensureConnected(options.signal);
    const id =
      typeof payload.id === "string"
        ? payload.id
        : `req-${crypto.randomBytes(8).toString("hex")}`;
    const frame = encodeIpcFrame({ ...payload, v: IPC_PROTOCOL_VERSION, id });
    const timeoutMs = options.timeoutMs ?? DEFAULT_IPC_TIMEOUT_MS;

    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      if (options.signal.aborted) {
        reject(new ZoarMcpError("CANCELLED", "Request cancelled.", true));
        return;
      }

      const onAbort = () => {
        const entry = this.#pending.get(id);
        if (entry) {
          this.#pending.delete(id);
          clearTimeout(entry.timer);
          reject(new ZoarMcpError("CANCELLED", "IPC request cancelled.", true));
        }
      };
      options.signal.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        const entry = this.#pending.get(id);
        if (entry) {
          this.#pending.delete(id);
          options.signal.removeEventListener("abort", onAbort);
          reject(
            new ZoarMcpError(
              "TIMEOUT",
              `IPC request timed out after ${timeoutMs}ms.`,
              true
            )
          );
        }
      }, timeoutMs);

      this.#pending.set(id, {
        resolve,
        reject,
        timer,
        cleanupAbort: () => options.signal.removeEventListener("abort", onAbort),
      });

      sock.write(frame, err => {
        if (err) {
          const entry = this.#pending.get(id);
          if (entry) {
            this.#pending.delete(id);
            clearTimeout(entry.timer);
            entry.cleanupAbort();
            reject(
              new ZoarMcpError(
                "BRIDGE_DISABLED",
                "Failed to write frame to local IPC socket."
              )
            );
          }
        }
      });
    });
  }

  #unwrapResponse(
    resp: Record<string, unknown>,
    { clearGrantOnAuthFailure = false }: { clearGrantOnAuthFailure?: boolean } = {}
  ): Record<string, unknown> {
    if (resp.ok === true && resp.result && typeof resp.result === "object") {
      return resp.result as Record<string, unknown>;
    }
    const errObj =
      resp.error && typeof resp.error === "object"
        ? (resp.error as Record<string, unknown>)
        : null;
    const code = coerceErrorCode(errObj?.code);
    const message =
      typeof errObj?.message === "string"
        ? errObj.message
        : "IPC request rejected by Zoar Browser.";
    if (
      code === "BRIDGE_DISABLED" ||
      code === "EMERGENCY_STOP" ||
      code === "NOT_PAIRED" ||
      (clearGrantOnAuthFailure &&
        (code === "PERMISSION_DENIED" || code === "APPROVAL_EXPIRED"))
    ) {
      this.#grant = null;
    }
    throw new ZoarMcpError(code, message);
  }

  async pair(options: {
    readonly clientLabel: string;
    readonly clientVersion: string;
    readonly pairingTicket?: string;
    readonly signal: AbortSignal;
    readonly timeoutMs?: number;
  }): Promise<Omit<EphemeralGrantState, "credential">> {
    const req: Record<string, unknown> = {
      op: "pair.request",
      clientLabel: options.clientLabel,
      clientVersion: options.clientVersion,
      requestedCapabilities: ["connection"],
    };
    if (this.#expectedInstanceId) {
      req.instanceId = this.#expectedInstanceId;
    }
    if (options.pairingTicket !== undefined) {
      req.pairingTicket = options.pairingTicket;
    }

    const resp = await this.sendRawRequest(req, {
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS,
    });
    const result = this.#unwrapResponse(resp);

    if (
      result.paired !== true ||
      typeof result.agentId !== "string" ||
      typeof result.credential !== "string" ||
      typeof result.instanceId !== "string" ||
      typeof result.expiresAt !== "number"
    ) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed pairing approval payload from browser."
      );
    }

    this.#grant = {
      agentId: result.agentId,
      claimedLabel:
        typeof result.claimedLabel === "string"
          ? result.claimedLabel
          : options.clientLabel,
      instanceId: result.instanceId,
      credential: result.credential,
      capabilities: Array.isArray(result.capabilities)
        ? (result.capabilities as string[])
        : ["connection"],
      issuedAt:
        typeof result.issuedAt === "number" ? result.issuedAt : Date.now(),
      expiresAt: result.expiresAt,
      revocationEpoch:
        typeof result.revocationEpoch === "number" ? result.revocationEpoch : 1,
    };

    const { credential: _redacted, ...safe } = this.#grant;
    return safe;
  }

  #buildAuthBlock(): Record<string, unknown> {
    if (!this.#grant) {
      throw new ZoarMcpError(
        "NOT_PAIRED",
        "Sidecar is not paired with Zoar Browser."
      );
    }
    return {
      agentId: this.#grant.agentId,
      credential: this.#grant.credential,
      instanceId: this.#grant.instanceId,
      nonce: crypto.randomBytes(16).toString("hex"),
      timestamp: Date.now(),
    };
  }

  async getConnectionStatus(
    signal: AbortSignal
  ): Promise<BrowserConnectionStatus> {
    const resp = await this.sendRawRequest(
      {
        op: "connection.status",
        auth: this.#buildAuthBlock(),
      },
      { signal }
    );
    const result = this.#unwrapResponse(resp, { clearGrantOnAuthFailure: true });
    return result as unknown as BrowserConnectionStatus;
  }

  async ping(signal: AbortSignal): Promise<Record<string, unknown>> {
    const resp = await this.sendRawRequest(
      {
        op: "connection.ping",
        auth: this.#buildAuthBlock(),
      },
      { signal }
    );
    return this.#unwrapResponse(resp, { clearGrantOnAuthFailure: true });
  }

  async requestMetadataPermission(options: {
    readonly requestedCapabilities: readonly string[];
    readonly requestedDurationMs?: number;
    readonly signal: AbortSignal;
    readonly timeoutMs?: number;
  }): Promise<MetadataPermissionGrantResult> {
    const params: Record<string, unknown> = {
      requestedCapabilities: [...options.requestedCapabilities],
    };
    if (options.requestedDurationMs !== undefined) {
      params.requestedDurationMs = options.requestedDurationMs;
    }
    const resp = await this.sendRawRequest(
      {
        op: "permission.request",
        auth: this.#buildAuthBlock(),
        params,
      },
      {
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? DEFAULT_PAIRING_TIMEOUT_MS,
      }
    );
    const result = this.#unwrapResponse(resp, { clearGrantOnAuthFailure: false });
    return result as unknown as MetadataPermissionGrantResult;
  }

  async callMetadataOp(
    op:
      | "metadata.workspace_list"
      | "metadata.folder_list"
      | "metadata.tab_list"
      | "metadata.tab_get",
    params: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<Record<string, unknown>> {
    const cleanParams: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) {
        cleanParams[k] = v;
      }
    }
    const resp = await this.sendRawRequest(
      {
        op,
        auth: this.#buildAuthBlock(),
        params: cleanParams,
      },
      { signal }
    );
    return this.#unwrapResponse(resp, { clearGrantOnAuthFailure: false });
  }

  async disconnect(signal: AbortSignal): Promise<void> {
    if (!this.#grant) {
      return;
    }
    try {
      await this.sendRawRequest(
        {
          op: "connection.disconnect",
          auth: this.#buildAuthBlock(),
        },
        { signal, timeoutMs: 2_000 }
      );
    } catch {
      // Best-effort remote disconnect; always clear local state.
    } finally {
      this.#grant = null;
      this.#dropSocket(
        new ZoarMcpError("BRIDGE_DISABLED", "Disconnected from Zoar Browser.")
      );
    }
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    const ac = new AbortController();
    await this.disconnect(ac.signal);
    this.#dropSocket(new ZoarMcpError("BRIDGE_DISABLED", "IPC client closed."));
  }
}
