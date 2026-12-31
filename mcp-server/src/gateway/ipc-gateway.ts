/**
 * Authenticated local IPC ZoarGateway implementation (M5-02 / M5-03 / M6-02).
 *
 * Implements the exact ZoarGateway interface with strict parent-process
 * permission boundaries and zero-restart simplified connection lifecycle:
 * - Transport-agnostic over Linux Unix domain sockets and Windows named pipes.
 * - Supports internal short-lived pairing challenges (`pairing-challenge.json`)
 *   so users never copy/paste pairing tickets or restart sidecars when opening
 *   a new pairing window or after disconnect/revocation/Emergency Stop/restart.
 * - NEVER silently retries pairing in the background; pairing only happens on
 *   an explicit client tool call when a fresh user-initiated pairing window is
 *   open (or legacy single-attempt autoPairOnce in isolated test setups).
 * - NEVER silently falls back to mock fixture data on failure.
 */

import { setTimeout as delay } from "node:timers/promises";
import { ZoarMcpError } from "../errors/codes.js";
import {
  loadInternalPairingChallenge,
  loadIpcEndpointDescriptor,
  validateManagedSocketPath,
  type IpcEndpointDescriptor,
} from "../client/endpoint.js";
import {
  ZoarIpcClient,
  type MetadataPermissionGrantResult,
} from "../client/ipc-client.js";
import {
  createTransportAdapterFromDescriptor,
  UnixSocketIpcTransport,
} from "../client/ipc-transport.js";
import {
  FolderListOutputSchema,
  PageExtractOutputSchema,
  PageLinksOutputSchema,
  PageReadOutputSchema,
  PageScreenshotOutputSchema,
  PageScrollOutputSchema,
  PageSearchOutputSchema,
  PageWaitOutputSchema,
  TabCloseOutputSchema,
  TabGetOutputSchema,
  TabListOutputSchema,
  TabOpenOutputSchema,
  TabSwitchOutputSchema,
  WebSearchOutputSchema,
  WorkspaceListOutputSchema,
  type FolderListInput,
  type FolderListOutput,
  type PageExtractInput,
  type PageExtractOutput,
  type PageLinksInput,
  type PageLinksOutput,
  type PageReadInput,
  type PageReadOutput,
  type PageScreenshotInput,
  type PageScreenshotOutput,
  type PageScrollInput,
  type PageScrollOutput,
  type PageSearchInput,
  type PageSearchOutput,
  type PageWaitInput,
  type PageWaitOutput,
  type TabCloseInput,
  type TabCloseOutput,
  type TabGetInput,
  type TabGetOutput,
  type TabListInput,
  type TabListOutput,
  type TabOpenInput,
  type TabOpenOutput,
  type TabSwitchInput,
  type TabSwitchOutput,
  type WebSearchInput,
  type WebSearchOutput,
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
  readonly windowsPipeHelperPath?: string;
  /**
   * When true, an explicit tool call attempts pairing once when a user-opened
   * pairing window (or legacy isolated test pairing window) is active.
   * After a denial/revocation/Emergency Stop, the gateway does NOT silently
   * retry pairing until the user explicitly opens a fresh pairing window.
   */
  readonly autoPairOnce?: boolean;
}

function descriptorKey(desc: IpcEndpointDescriptor): string {
  if (desc.transport === "unix") {
    return `unix:${desc.instanceId}:${desc.socketPath}`;
  }
  return `win32:${desc.instanceId}:${desc.pipeName}:${desc.pipePid}:${desc.pipeCreatedHigh}:${desc.pipeCreatedLow}`;
}

const INLINE_PAIRING_WAIT_MS = 2_500;

export class IpcZoarGateway implements ZoarGateway {
  readonly #options: IpcGatewayOptions;
  readonly #clientLabel: string;
  readonly #clientVersion: string;
  readonly #autoPairOnce: boolean;
  #pairingTicket: string | undefined;
  #client: ZoarIpcClient | null = null;
  #clientDescriptorKey: string | null = null;
  #attemptedAutoPairForInstance = new Set<string>();
  #consumedChallengeIds = new Set<string>();
  #pendingPairing: { client: ZoarIpcClient; result: Promise<boolean> } | null = null;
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
    if (this.#options.endpointPath) {
      // When already paired & connected, reuse the active client without extra disk I/O.
      if (this.#client && this.#client.isPaired && this.#client.isConnected) {
        return this.#client;
      }
      const desc = loadIpcEndpointDescriptor(this.#options.endpointPath);
      const key = descriptorKey(desc);
      if (this.#client && this.#clientDescriptorKey === key) {
        return this.#client;
      }
      // Endpoint changed (bridge disabled/re-enabled or browser restarted): swap cleanly.
      const prev = this.#client;
      if (prev) {
        void prev.close();
      }
      const transportAdapter = createTransportAdapterFromDescriptor(desc, {
        ...(this.#options.windowsPipeHelperPath
          ? { windowsPipeHelperPath: this.#options.windowsPipeHelperPath }
          : {}),
      });
      this.#client = new ZoarIpcClient({
        transportAdapter,
        expectedInstanceId: desc.instanceId,
      });
      this.#clientDescriptorKey = key;
      return this.#client;
    }

    if (this.#client) {
      return this.#client;
    }
    const verifiedSocket = validateManagedSocketPath(this.#options.socketPath!);
    this.#client = new ZoarIpcClient({
      transportAdapter: new UnixSocketIpcTransport(verifiedSocket),
      expectedInstanceId: this.#options.instanceId ?? null,
    });
    this.#clientDescriptorKey = `socket:${verifiedSocket}`;
    return this.#client;
  }

  #resolveInternalChallenge(expectedInstanceId: string | null) {
    if (!this.#options.endpointPath) {
      return null;
    }
    const challenge = loadInternalPairingChallenge(
      this.#options.endpointPath,
      expectedInstanceId
    );
    if (!challenge) {
      return null;
    }
    if (this.#consumedChallengeIds.has(challenge.challengeId)) {
      return null;
    }
    return challenge;
  }

  async #waitForPairing(result: Promise<boolean>, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) {
      throw new ZoarMcpError("CANCELLED", "Tool request cancelled.", true);
    }
    const wait = new AbortController();
    const cancelWait = () => wait.abort();
    signal.addEventListener("abort", cancelWait, { once: true });
    try {
      return await Promise.race([
        result,
        delay(INLINE_PAIRING_WAIT_MS, undefined, { signal: wait.signal }).then(
          () => {
            throw new ZoarMcpError(
              "APPROVAL_REQUIRED",
              "Connection is waiting for approval in Zoar. Approve it there, then check Zoar connection status.",
              true
            );
          }
        ),
      ]);
    } finally {
      signal.removeEventListener("abort", cancelWait);
      wait.abort();
    }
  }

  async #tryAutoPairIfAllowed(
    client: ZoarIpcClient,
    signal: AbortSignal,
    { allowLegacyAutoPair }: { allowLegacyAutoPair: boolean }
  ): Promise<boolean> {
    if (!this.#autoPairOnce || client.isPaired) {
      return false;
    }
    if (this.#pendingPairing?.client === client) {
      return this.#waitForPairing(this.#pendingPairing.result, signal);
    }

    // 1. Explicit pairingTicket always takes precedence over internal challenge
    //    (prevents silently masking invalid explicit credentials).
    if (this.#pairingTicket !== undefined) {
      const explicitTicket = this.#pairingTicket;
      this.#pairingTicket = undefined;
      const instanceKey =
        client.expectedInstanceId ?? this.#clientDescriptorKey ?? "default";
      this.#attemptedAutoPairForInstance.add(instanceKey);
      await client.pair({
        clientLabel: this.#clientLabel,
        clientVersion: this.#clientVersion,
        pairingTicket: explicitTicket,
        signal,
      });
      return true;
    }

    // 2. Fresh user-initiated internal pairing challenge (zero-restart simplified flow).
    const challenge = this.#resolveInternalChallenge(client.expectedInstanceId);
    if (challenge) {
      this.#consumedChallengeIds.add(challenge.challengeId);
      // Bound memory for long-running sidecar sessions.
      if (this.#consumedChallengeIds.size > 64) {
        const oldest = this.#consumedChallengeIds.values().next().value;
        if (oldest) {
          this.#consumedChallengeIds.delete(oldest);
        }
      }
      // Keep one local pairing request alive independently of the external
      // tool deadline. Closing the sidecar, bridge, or dialog still settles it.
      const result = client.pair({
        clientLabel: this.#clientLabel,
        clientVersion: this.#clientVersion,
        pairingTicket: challenge.pairingTicket,
        signal: new AbortController().signal,
      }).then(() => true);
      this.#pendingPairing = { client, result };
      const clear = () => {
        if (this.#pendingPairing?.result === result) {
          this.#pendingPairing = null;
        }
      };
      void result.then(clear, clear);
      return this.#waitForPairing(result, signal);
    }

    // 3. Legacy isolated-test-profile single attempt per instance.
    if (!allowLegacyAutoPair) {
      return false;
    }
    const instanceKey =
      client.expectedInstanceId ?? this.#clientDescriptorKey ?? "default";
    if (this.#attemptedAutoPairForInstance.has(instanceKey)) {
      return false;
    }
    this.#attemptedAutoPairForInstance.add(instanceKey);
    await this.pair(signal);
    return true;
  }

  async #requirePairedClient(signal: AbortSignal): Promise<ZoarIpcClient> {
    const client = this.#resolveClient();
    if (!client.isPaired) {
      // If the user explicitly opened a fresh pairing window (internal challenge),
      // allow the first metadata tool call to drive Connect -> Approve -> Connected
      // seamlessly in one interaction without forcing a separate status call first.
      await this.#tryAutoPairIfAllowed(client, signal, {
        allowLegacyAutoPair: false,
      });
    }
    if (!client.isPaired) {
      throw new ZoarMcpError(
        "NOT_PAIRED",
        "Not paired with Zoar Browser. Click Connect in Zoar AI & Agents settings to approve this client."
      );
    }
    return client;
  }

  async pair(signal: AbortSignal = new AbortController().signal) {
    const client = this.#resolveClient();
    let pairingTicket = this.#pairingTicket;
    this.#pairingTicket = undefined;
    if (pairingTicket === undefined) {
      const challenge = this.#resolveInternalChallenge(
        client.expectedInstanceId
      );
      if (challenge) {
        this.#consumedChallengeIds.add(challenge.challengeId);
        pairingTicket = challenge.pairingTicket;
      }
    }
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
    const signal = options.signal ?? new AbortController().signal;
    const client = await this.#requirePairedClient(signal);
    return await client.requestMetadataPermission({
      requestedCapabilities: options.requestedCapabilities,
      signal,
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
      const paired = await this.#tryAutoPairIfAllowed(client, ctx.signal, {
        allowLegacyAutoPair: true,
      });
      if (!paired && !client.isPaired) {
        throw new ZoarMcpError(
          "NOT_PAIRED",
          "Not paired with Zoar Browser. Click Connect in Zoar AI & Agents settings to approve this client."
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
      researchToolsEnabled: Boolean(remote.researchToolsEnabled),
      accessLevel:
        remote.accessLevel === "research"
          ? "research"
          : remote.accessLevel === "read-only-metadata"
            ? "read-only-metadata"
            : "connection-only",
      authorizedCapabilities: Array.isArray(remote.authorizedCapabilities)
        ? [...remote.authorizedCapabilities]
        : [],
      metadataGrantExpiresAt:
        typeof remote.metadataGrantExpiresAt === "number"
          ? remote.metadataGrantExpiresAt
          : null,
      transport: client.transportLabel,
      sidecarVersion: SIDECAR_VERSION,
      sdkVersion: PINNED_SDK_VERSION,
      readOnly: !remote.researchToolsEnabled,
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
    const client = await this.#requirePairedClient(ctx.signal);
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
    const client = await this.#requirePairedClient(ctx.signal);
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
    const client = await this.#requirePairedClient(ctx.signal);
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
    const client = await this.#requirePairedClient(ctx.signal);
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

  async webSearch(
    input: WebSearchInput,
    ctx: GatewayRequestContext
  ): Promise<WebSearchOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.web_search",
      { query: input.query, limit: input.limit, safeSearch: input.safeSearch },
      ctx.signal
    );
    const parsed = WebSearchOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed web_search payload from browser."
      );
    }
    return parsed.data;
  }

  async openTab(
    input: TabOpenInput,
    ctx: GatewayRequestContext
  ): Promise<TabOpenOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.tab_open",
      {
        url: input.url,
        workspaceId: input.workspaceId,
        active: input.active,
        waitForLoad: input.waitForLoad,
      },
      ctx.signal
    );
    const parsed = TabOpenOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed tab_open payload from browser."
      );
    }
    return parsed.data;
  }

  async switchTab(
    input: TabSwitchInput,
    ctx: GatewayRequestContext
  ): Promise<TabSwitchOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.tab_switch",
      { tabId: input.tabId },
      ctx.signal
    );
    const parsed = TabSwitchOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed tab_switch payload from browser."
      );
    }
    return parsed.data;
  }

  async closeTab(
    input: TabCloseInput,
    ctx: GatewayRequestContext
  ): Promise<TabCloseOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.tab_close",
      { tabId: input.tabId },
      ctx.signal
    );
    const parsed = TabCloseOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed tab_close payload from browser."
      );
    }
    return parsed.data;
  }

  async readPage(
    input: PageReadInput,
    ctx: GatewayRequestContext
  ): Promise<PageReadOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.page_read",
      {
        tabId: input.tabId,
        maxChars: input.maxChars,
        includeHeadings: input.includeHeadings,
      },
      ctx.signal
    );
    const parsed = PageReadOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed page_read payload from browser."
      );
    }
    return parsed.data;
  }

  async searchPage(
    input: PageSearchInput,
    ctx: GatewayRequestContext
  ): Promise<PageSearchOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.page_search",
      {
        tabId: input.tabId,
        query: input.query,
        caseSensitive: input.caseSensitive,
        maxMatches: input.maxMatches,
      },
      ctx.signal
    );
    const parsed = PageSearchOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed page_search payload from browser."
      );
    }
    return parsed.data;
  }

  async listPageLinks(
    input: PageLinksInput,
    ctx: GatewayRequestContext
  ): Promise<PageLinksOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.page_links",
      {
        tabId: input.tabId,
        filter: input.filter,
        sameOriginOnly: input.sameOriginOnly,
        limit: input.limit,
      },
      ctx.signal
    );
    const parsed = PageLinksOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed page_links payload from browser."
      );
    }
    return parsed.data;
  }

  async screenshotPage(
    input: PageScreenshotInput,
    ctx: GatewayRequestContext
  ): Promise<PageScreenshotOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.page_screenshot",
      {
        tabId: input.tabId,
        quality: input.quality,
        maxWidth: input.maxWidth,
      },
      ctx.signal
    );
    const parsed = PageScreenshotOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed page_screenshot payload from browser."
      );
    }
    return parsed.data;
  }

  async extractPage(
    input: PageExtractInput,
    ctx: GatewayRequestContext
  ): Promise<PageExtractOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.page_extract",
      {
        tabId: input.tabId,
        mode: input.mode,
        maxItems: input.maxItems,
      },
      ctx.signal
    );
    const parsed = PageExtractOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed page_extract payload from browser."
      );
    }
    return parsed.data;
  }

  async scrollPage(
    input: PageScrollInput,
    ctx: GatewayRequestContext
  ): Promise<PageScrollOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.page_scroll",
      {
        tabId: input.tabId,
        direction: input.direction,
        amountPx: input.amountPx,
      },
      ctx.signal
    );
    const parsed = PageScrollOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed page_scroll payload from browser."
      );
    }
    return parsed.data;
  }

  async waitPage(
    input: PageWaitInput,
    ctx: GatewayRequestContext
  ): Promise<PageWaitOutput> {
    const client = await this.#requirePairedClient(ctx.signal);
    const raw = await client.callResearchOp(
      "research.page_wait",
      {
        tabId: input.tabId,
        condition: input.condition,
        text: input.text,
        timeoutMs: input.timeoutMs,
      },
      ctx.signal
    );
    const parsed = PageWaitOutputSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ZoarMcpError(
        "INTERNAL_ERROR",
        "Malformed page_wait payload from browser."
      );
    }
    return parsed.data;
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#client) {
      await this.#client.close();
      this.#client = null;
      this.#clientDescriptorKey = null;
    }
  }
}
