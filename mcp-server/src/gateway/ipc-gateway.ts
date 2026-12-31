/**
 * Authenticated local IPC ZoarGateway implementation (M5-02 + M5-03).
 *
 * Implements the exact ZoarGateway interface from M5-01 with strict parent-process
 * permission boundaries:
 * - Authentication (`pair.request`) and authorization (explicit metadata grant)
 *   are strictly separated.
 * - Connection-only agents receive PERMISSION_DENIED from the browser parent
 *   process on all metadata tools (`workspace_list`, `folder_list`, `tab_list`,
 *   `tab_get`) until the user explicitly grants scoped read-only access.
 * - NEVER silently falls back to mock fixture data on failure.
 */

import { ZoarMcpError } from "../errors/codes.js";
import {
  loadIpcEndpointDescriptor,
  validateManagedSocketPath,
} from "../client/endpoint.js";
import {
  ZoarIpcClient,
  type MetadataPermissionGrantResult,
} from "../client/ipc-client.js";
import {
  FolderListOutputSchema,
  TabGetOutputSchema,
  TabListOutputSchema,
  WorkspaceListOutputSchema,
  type FolderListInput,
  type FolderListOutput,
  type TabGetInput,
  type TabGetOutput,
  type TabListInput,
  type TabListOutput,
  type WorkspaceListInput,
  type WorkspaceListOutput,
  type ZoarStatusOutput,
} from "../schemas/contracts.js";
import type { GatewayRequestContext, ZoarGateway } from "./interface.js";
import { PINNED_SDK_VERSION, SIDECAR_VERSION } from "./mock-gateway.js";

export interface IpcGatewayOptions {
  readonly endpointPath?: string;
  readonly socketPath?: string;
  readonly instanceId?: string | null;
  readonly clientLabel?: string;
  readonly clientVersion?: string;
  readonly pairingTicket?: string;
  /**
   * When true, the first `getStatus` call triggers a single explicit
   * `pair.request` (which requires user Connect approval in browser chrome).
   * After a denial/revocation, the gateway does NOT silently retry pairing.
   */
  readonly autoPairOnce?: boolean;
}

export class IpcZoarGateway implements ZoarGateway {
  readonly #options: IpcGatewayOptions;
  readonly #clientLabel: string;
  readonly #clientVersion: string;
  readonly #autoPairOnce: boolean;
  #pairingTicket: string | undefined;
  #client: ZoarIpcClient | null = null;
  #attemptedAutoPair = false;
  #closed = false;

  constructor(options: IpcGatewayOptions) {
    if (!options.endpointPath && !options.socketPath) {
      throw new ZoarMcpError(
        "INVALID_INPUT",
        "IpcZoarGateway requires either endpointPath or socketPath."
      );
    }
    const { pairingTicket, ...clientOptions } = options;
    this.#options = clientOptions;
    this.#pairingTicket = pairingTicket;
    this.#clientLabel = options.clientLabel || "Zoar MCP Local Client";
    this.#clientVersion = options.clientVersion || SIDECAR_VERSION;
    this.#autoPairOnce = options.autoPairOnce ?? false;
  }

  #resolveClient(): ZoarIpcClient {
    if (this.#closed) {
      throw new ZoarMcpError("BRIDGE_DISABLED", "IPC gateway is closed.");
    }
    if (this.#client) {
      return this.#client;
    }
    if (this.#options.endpointPath) {
      const desc = loadIpcEndpointDescriptor(this.#options.endpointPath);
      this.#client = new ZoarIpcClient({
        socketPath: desc.socketPath,
        expectedInstanceId: desc.instanceId,
      });
      return this.#client;
    }
    const verifiedSocket = validateManagedSocketPath(this.#options.socketPath!);
    this.#client = new ZoarIpcClient({
      socketPath: verifiedSocket,
      expectedInstanceId: this.#options.instanceId ?? null,
    });
    return this.#client;
  }

  #requirePairedClient(): ZoarIpcClient {
    const client = this.#resolveClient();
    if (!client.isPaired) {
      throw new ZoarMcpError(
        "NOT_PAIRED",
        "Not paired with Zoar Browser. Explicit user pairing approval is required."
      );
    }
    return client;
  }

  async pair(signal: AbortSignal = new AbortController().signal) {
    const client = this.#resolveClient();
    const pairingTicket = this.#pairingTicket;
    this.#pairingTicket = undefined;
    return await client.pair({
      clientLabel: this.#clientLabel,
      clientVersion: this.#clientVersion,
      ...(pairingTicket === undefined ? {} : { pairingTicket }),
      signal,
    });
  }

  async requestMetadataPermission(options: {
    readonly requestedCapabilities: readonly string[];
    readonly requestedDurationMs?: number;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
  }): Promise<MetadataPermissionGrantResult> {
    const client = this.#requirePairedClient();
    return await client.requestMetadataPermission({
      requestedCapabilities: options.requestedCapabilities,
      signal: options.signal ?? new AbortController().signal,
      ...(options.requestedDurationMs !== undefined
        ? { requestedDurationMs: options.requestedDurationMs }
        : {}),
      ...(options.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : {}),
    });
  }

  async getStatus(ctx: GatewayRequestContext): Promise<ZoarStatusOutput> {
    const client = this.#resolveClient();

    if (!client.isPaired) {
      if (this.#autoPairOnce && !this.#attemptedAutoPair) {
        this.#attemptedAutoPair = true;
        await this.pair(ctx.signal);
      } else {
        throw new ZoarMcpError(
          "NOT_PAIRED",
          "Not paired with Zoar Browser. Explicit user pairing approval is required."
        );
      }
    }

    const remote = await client.getConnectionStatus(ctx.signal);
    return {
      ok: true,
      mode: "ipc",
      browserConnected: true,
      authenticated: true,
      realProfileAccessed: false,
      metadataToolsEnabled: Boolean(remote.metadataToolsEnabled),
      accessLevel:
        remote.accessLevel === "read-only-metadata"
          ? "read-only-metadata"
          : "connection-only",
      authorizedCapabilities: Array.isArray(remote.authorizedCapabilities)
        ? [...remote.authorizedCapabilities]
        : [],
      metadataGrantExpiresAt:
        typeof remote.metadataGrantExpiresAt === "number"
          ? remote.metadataGrantExpiresAt
          : null,
      transport: "stdio+unix-ipc",
      sidecarVersion: SIDECAR_VERSION,
      sdkVersion: PINNED_SDK_VERSION,
      readOnly: true,
      agentId: remote.agentId,
      claimedLabel: remote.claimedLabel,
      instanceId: remote.instanceId,
      expiresAt: remote.expiresAt,
      revocationEpoch: remote.revocationEpoch,
      supportedCapabilities: Array.isArray(remote.supportedCapabilities)
        ? [...remote.supportedCapabilities]
        : ["zoar_status"],
      notice: remote.notice,
    };
  }

  async listWorkspaces(
    input: WorkspaceListInput,
    ctx: GatewayRequestContext
  ): Promise<WorkspaceListOutput> {
    const client = this.#requirePairedClient();
    const raw = await client.callMetadataOp(
      "metadata.workspace_list",
      { limit: input.limit, cursor: input.cursor },
      ctx.signal
    );
    const parsed = WorkspaceListOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed workspace_list payload from browser."
      );
    }
    return parsed.data;
  }

  async listFolders(
    input: FolderListInput,
    ctx: GatewayRequestContext
  ): Promise<FolderListOutput> {
    const client = this.#requirePairedClient();
    const raw = await client.callMetadataOp(
      "metadata.folder_list",
      {
        workspaceId: input.workspaceId,
        parentFolderId: input.parentFolderId,
        includeEmpty: input.includeEmpty,
        limit: input.limit,
        cursor: input.cursor,
      },
      ctx.signal
    );
    const parsed = FolderListOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed folder_list payload from browser."
      );
    }
    return parsed.data;
  }

  async listTabs(
    input: TabListInput,
    ctx: GatewayRequestContext
  ): Promise<TabListOutput> {
    const client = this.#requirePairedClient();
    const raw = await client.callMetadataOp(
      "metadata.tab_list",
      {
        workspaceId: input.workspaceId,
        folderId: input.folderId,
        pinned: input.pinned,
        residency: input.residency,
        limit: input.limit,
        cursor: input.cursor,
      },
      ctx.signal
    );
    const parsed = TabListOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed tab_list payload from browser."
      );
    }
    return parsed.data;
  }

  async getTab(
    input: TabGetInput,
    ctx: GatewayRequestContext
  ): Promise<TabGetOutput> {
    const client = this.#requirePairedClient();
    const raw = await client.callMetadataOp(
      "metadata.tab_get",
      { tabId: input.tabId },
      ctx.signal
    );
    const parsed = TabGetOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed tab_get payload from browser."
      );
    }
    return parsed.data;
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#client) {
      await this.#client.close();
      this.#client = null;
    }
  }
}
