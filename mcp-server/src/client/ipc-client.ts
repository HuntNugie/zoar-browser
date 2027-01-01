/**
 * Transport-agnostic Local IPC client for Zoar Browser (M5-02 / M6-02).
 *
 * Security invariants:
 * - Connects strictly through a validated LocalIpcTransportAdapter (Unix domain
 *   socket on Linux or native named pipe on Windows — zero TCP/HTTP/LAN).
 * - Holds ephemeral credentials strictly in memory (never written to disk,
 *   CLI args, env vars, logs, or MCP tool responses).
 * - Generates a fresh CSPRNG nonce and request ID for every authenticated call.
 * - Enforces pre-allocation 64 KiB frame cap, request timeouts, and AbortSignal.
 * - Clears credentials immediately on disconnect/revocation/Emergency Stop while
 *   allowing an already-running sidecar to cleanly re-pair after a fresh user
 *   Connect action (without restarting the sidecar process).
 */

import crypto from "node:crypto";
import { ZoarMcpError, type ZoarErrorCode, ZOAR_ERROR_CODES } from "../errors/codes.js";
import { logDiagnostic } from "../logging.js";
import {
  IPC_PROTOCOL_VERSION,
  IpcFrameDecoder,
  MAX_IPC_FRAME_BYTES,
  encodeIpcFrame,
} from "./framing.js";
import {
  UnixSocketIpcTransport,
  type IpcConnectionHandle,
  type LocalIpcTransportAdapter,
  type LocalTransportLabel,
} from "./ipc-transport.js";

const DEFAULT_IPC_TIMEOUT_MS = 5_000;
const DEFAULT_RESEARCH_TIMEOUT_MS = 22_000;
const DEFAULT_PERMISSION_TIMEOUT_MS = 65_000;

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
  readonly expiresAt?: number; // Pairing with a pre-session-permissions browser.
  readonly revocationEpoch: number;
}

export interface BrowserConnectionStatus {
  readonly ok: true;
  readonly mode: "ipc";
  readonly browserConnected: true;
  readonly authenticated: true;
  readonly realProfileAccessed: false;
  readonly metadataToolsEnabled: boolean;
  readonly researchToolsEnabled?: boolean;
  readonly accessLevel: "connection-only" | "read-only-metadata" | "research";
  readonly agentId: string;
  readonly claimedLabel: string;
  readonly instanceId: string;
  readonly capabilities: readonly string[];
  readonly authorizedCapabilities?: readonly string[];
  readonly supportedCapabilities?: readonly string[];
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
  readonly revocationEpoch: number;
}

interface PendingRpc {
  readonly resolve: (value: Record<string, unknown>) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout | undefined;
  readonly cleanupAbort: () => void;
}

export class ZoarIpcClient {
  readonly #transport: LocalIpcTransportAdapter;
  readonly #expectedInstanceId: string | null;
  #conn: IpcConnectionHandle | null = null;
  #decoder = new IpcFrameDecoder(MAX_IPC_FRAME_BYTES);
  #pending = new Map<string, PendingRpc>();
  #grant: EphemeralGrantState | null = null;
  #closed = false;
  #rotationIntervalMs = 0;
  #rotationDueAt = Infinity;
  #rotation: Promise<void> | null = null;

  constructor(options: {
    readonly socketPath?: string;
    readonly transportAdapter?: LocalIpcTransportAdapter;
    readonly expectedInstanceId?: string | null;
  }) {
    if (options.transportAdapter) {
      this.#transport = options.transportAdapter;
    } else if (options.socketPath) {
      this.#transport = new UnixSocketIpcTransport(options.socketPath);
    } else {
      throw new ZoarMcpError(
        "INVALID_INPUT",
        "ZoarIpcClient requires either transportAdapter or socketPath."
      );
    }
    this.#expectedInstanceId = options.expectedInstanceId ?? null;
  }

  get transportLabel(): LocalTransportLabel {
    return this.#transport.transportLabel;
  }

  get expectedInstanceId(): string | null {
    return this.#expectedInstanceId;
  }

  get isConnected(): boolean {
    return this.#conn !== null && !this.#conn.destroyed;
  }

  get isPaired(): boolean {
    return (
      this.isConnected &&
      this.#grant !== null &&
      (this.#grant.expiresAt === undefined || Date.now() < this.#grant.expiresAt)
    );
  }

  get grantInfo(): Omit<EphemeralGrantState, "credential"> | null {
    if (!this.#grant) {
      return null;
    }
    const { credential: _redacted, ...safe } = this.#grant;
    return safe;
  }

  async #ensureConnected(signal: AbortSignal): Promise<IpcConnectionHandle> {
    if (this.#closed) {
      throw new ZoarMcpError("BRIDGE_DISABLED", "IPC client is closed.");
    }
    if (signal.aborted) {
      throw new ZoarMcpError("CANCELLED", "Request cancelled before connect.", true);
    }
    if (this.#conn && !this.#conn.destroyed) {
      return this.#conn;
    }
    if (this.#grant) {
      // Transport dropped while paired: clear credential cleanly so caller
      // must explicitly re-pair rather than silently reusing a stale grant.
      this.#grant = null;
      throw new ZoarMcpError(
        "NOT_PAIRED",
        "Connection to Zoar Browser ended. Click Connect in Zoar AI & Agents settings to pair again."
      );
    }

    const handle = await this.#transport.connect(signal);
    this.#conn = handle;
    this.#attachConnectionHandlers(handle);
    return handle;
  }

  #attachConnectionHandlers(conn: IpcConnectionHandle): void {
    this.#decoder.reset();

    conn.onData((chunk: Buffer) => {
      if (this.#conn !== conn) {
        return;
      }
      let messages: unknown[];
      try {
        messages = this.#decoder.push(chunk);
      } catch (err) {
        logDiagnostic("warn", "ipc_frame_decode_error", {
          error: err instanceof Error ? err.message : String(err),
        });
        this.#dropConnection(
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

    conn.onClose(() => {
      if (this.#conn !== conn) {
        return;
      }
      this.#dropConnection(
        new ZoarMcpError(
          "BRIDGE_DISABLED",
          "Local IPC connection was closed by Zoar Browser."
        )
      );
    });

    conn.onError(() => {
      if (this.#conn !== conn) {
        return;
      }
      this.#dropConnection(
        new ZoarMcpError(
          "BRIDGE_DISABLED",
          "Local IPC transport error."
        )
      );
    });
  }

  #dropConnection(reasonErr: Error): void {
    this.#grant = null;
    this.#rotation = null;
    this.#rotationDueAt = Infinity;
    if (this.#conn) {
      const c = this.#conn;
      this.#conn = null;
      if (!c.destroyed) {
        c.destroy();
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

  async #sendRawRequest(
    payload: Record<string, unknown>,
    options: { readonly signal: AbortSignal; readonly timeoutMs?: number | null }
  ): Promise<Record<string, unknown>> {
    const conn = await this.#ensureConnected(options.signal);
    return this.#sendOnConnection(conn, payload, options);
  }

  #sendOnConnection(
    conn: IpcConnectionHandle,
    payload: Record<string, unknown>,
    options: { readonly signal: AbortSignal; readonly timeoutMs?: number | null }
  ): Promise<Record<string, unknown>> {
    const id =
      typeof payload.id === "string"
        ? payload.id
        : `req-${crypto.randomBytes(8).toString("hex")}`;
    const frame = encodeIpcFrame({ ...payload, v: IPC_PROTOCOL_VERSION, id });
    const timeoutMs = options.timeoutMs === undefined ? DEFAULT_IPC_TIMEOUT_MS : options.timeoutMs;

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      if (options.signal.aborted) {
        reject(new ZoarMcpError("CANCELLED", "Request cancelled.", true));
        return;
      }

      const onAbort = () => {
        const entry = this.#pending.get(id);
        if (entry) {
          this.#pending.delete(id);
          clearTimeout(entry.timer);
          entry.cleanupAbort();
          reject(new ZoarMcpError("CANCELLED", "IPC request cancelled.", true));
        }
      };
      options.signal.addEventListener("abort", onAbort, { once: true });

      const timer = timeoutMs === null ? undefined : setTimeout(() => {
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

      conn.write(frame, err => {
        if (err) {
          const entry = this.#pending.get(id);
          if (entry) {
            this.#pending.delete(id);
            clearTimeout(entry.timer);
            entry.cleanupAbort();
            reject(
              new ZoarMcpError(
                "BRIDGE_DISABLED",
                "Failed to write frame to local IPC transport."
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
      this.#dropConnection(new ZoarMcpError(code, message));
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

    let resp;
    try {
      resp = await this.#sendRawRequest(req, {
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? null,
      });
    } catch (err) {
      if (options.signal.aborted || (err instanceof ZoarMcpError && err.code === "TIMEOUT")) {
        this.#dropConnection(new ZoarMcpError("CANCELLED", "Pairing was cancelled."));
      }
      throw err;
    }
    const result = this.#unwrapResponse(resp);

    const rotationMs = result.credentialRotationMs;
    const sessionCredential = typeof rotationMs === "number" &&
      Number.isSafeInteger(rotationMs) && rotationMs > 0;
    const legacyExpiry = result.expiresAt;
    if (
      result.paired !== true ||
      typeof result.agentId !== "string" ||
      typeof result.credential !== "string" ||
      typeof result.instanceId !== "string" ||
      (!sessionCredential &&
        (typeof legacyExpiry !== "number" || !Number.isFinite(legacyExpiry))) ||
      (this.#expectedInstanceId && result.instanceId !== this.#expectedInstanceId) ||
      !this.isConnected
    ) {
      const error = new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed pairing approval payload from browser."
      );
      this.#dropConnection(error);
      throw error;
    }

    this.#rotationIntervalMs = sessionCredential ? rotationMs : 0;
    this.#rotationDueAt = sessionCredential ? performance.now() + rotationMs : Infinity;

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
      ...(!sessionCredential && typeof legacyExpiry === "number" ? { expiresAt: legacyExpiry } : {}),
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

  async #rotateCredential(conn: IpcConnectionHandle): Promise<void> {
    try {
      // A single rotation services concurrent requests on this connection.
      const resp = await this.#sendOnConnection(conn, {
        op: "connection.rotateCredential",
        auth: this.#buildAuthBlock(),
      }, { signal: new AbortController().signal });
      const result = this.#unwrapResponse(resp);
      if (
        this.#conn !== conn ||
        !this.#grant ||
        typeof result.credential !== "string" ||
        !/^[0-9a-f]{64}$/.test(result.credential)
      ) {
        throw new ZoarMcpError("NOT_PAIRED", "Could not renew the local session credential.");
      }
      this.#grant = { ...this.#grant, credential: result.credential };
      this.#rotationDueAt = performance.now() + this.#rotationIntervalMs;
    } catch (error) {
      if (this.#conn === conn && error instanceof ZoarMcpError && error.code === "BUSY") {
        // The browser rejected rotation before authenticating it. The current
        // credential is still valid, and a later request can attempt rotation.
        this.#rotationDueAt = performance.now() + Math.min(1000, this.#rotationIntervalMs);
        return;
      }
      if (this.#conn === conn) {
        this.#dropConnection(new ZoarMcpError("NOT_PAIRED", "Local session credential renewal failed."));
      }
      throw error;
    } finally {
      if (this.#conn === conn) {
        this.#rotation = null;
      }
    }
  }

  async #sendAuthenticated(
    payload: Record<string, unknown>,
    options: { readonly signal: AbortSignal; readonly timeoutMs?: number }
  ): Promise<Record<string, unknown>> {
    const conn = this.#conn;
    if (!conn || !this.isPaired) {
      throw new ZoarMcpError("NOT_PAIRED", "Sidecar is not paired with Zoar Browser.");
    }

    if (
      !this.#rotation &&
      payload.op !== "connection.disconnect" &&
      !options.signal.aborted &&
      performance.now() >= this.#rotationDueAt
    ) {
      this.#rotation = this.#rotateCredential(conn);
    }
    if (this.#rotation) {
      await this.#rotation;
    }
    if (this.#conn !== conn || !this.isPaired) {
      throw new ZoarMcpError("NOT_PAIRED", "Connection to Zoar Browser ended.");
    }

    return this.#sendOnConnection(conn, {
      ...payload,
      auth: this.#buildAuthBlock(),
    }, options);
  }

  async getConnectionStatus(
    signal: AbortSignal
  ): Promise<BrowserConnectionStatus> {
    const resp = await this.#sendAuthenticated(
      {
        op: "connection.status",
      },
      { signal }
    );
    const result = this.#unwrapResponse(resp, { clearGrantOnAuthFailure: true });
    return result as unknown as BrowserConnectionStatus;
  }

  async ping(signal: AbortSignal): Promise<Record<string, unknown>> {
    const resp = await this.#sendAuthenticated(
      {
        op: "connection.ping",
      },
      { signal }
    );
    return this.#unwrapResponse(resp, { clearGrantOnAuthFailure: true });
  }

  async requestMetadataPermission(options: {
    readonly requestedCapabilities: readonly string[];
    readonly signal: AbortSignal;
    readonly timeoutMs?: number;
  }): Promise<MetadataPermissionGrantResult> {
    const params: Record<string, unknown> = {
      requestedCapabilities: [...options.requestedCapabilities],
    };
    const resp = await this.#sendAuthenticated(
      {
        op: "permission.request",
        params,
      },
      {
        signal: options.signal,
        timeoutMs: options.timeoutMs ?? DEFAULT_PERMISSION_TIMEOUT_MS,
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
    const resp = await this.#sendAuthenticated(
      {
        op,
        params: cleanParams,
      },
      { signal }
    );
    return this.#unwrapResponse(resp, { clearGrantOnAuthFailure: false });
  }

  async callResearchOp(
    op:
      | "research.web_search"
      | "research.tab_open"
      | "research.tab_switch"
      | "research.tab_close"
      | "research.page_read"
      | "research.page_search"
      | "research.page_links"
      | "research.page_screenshot"
      | "research.page_extract"
      | "research.page_scroll"
      | "research.page_wait",
    params: Record<string, unknown>,
    signal: AbortSignal,
    timeoutMs: number = DEFAULT_RESEARCH_TIMEOUT_MS
  ): Promise<Record<string, unknown>> {
    const cleanParams: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) {
        cleanParams[k] = v;
      }
    }
    const resp = await this.#sendAuthenticated(
      {
        op,
        params: cleanParams,
      },
      { signal, timeoutMs }
    );
    return this.#unwrapResponse(resp, { clearGrantOnAuthFailure: false });
  }

  async disconnect(signal: AbortSignal): Promise<void> {
    if (!this.#grant) {
      return;
    }
    try {
      await this.#sendAuthenticated(
        {
          op: "connection.disconnect",
        },
        { signal, timeoutMs: 2_000 }
      );
    } catch {
      // Best-effort remote disconnect; always clear local state.
    } finally {
      this.#grant = null;
      this.#dropConnection(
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
    this.#dropConnection(new ZoarMcpError("BRIDGE_DISABLED", "IPC client closed."));
  }
}
