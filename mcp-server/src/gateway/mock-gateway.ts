/**
 * Read-only MockZoarGateway backed strictly by deterministic synthetic fixtures.
 *
 * M5-01 invariant:
 * - Never accesses any real Firefox/Zoar profile, browser process, IPC socket,
 *   cookies, history, credentials, or private browsing state.
 * - Explicitly reports mode="mock", browserConnected=false, realProfileAccessed=false.
 */

import { ZoarMcpError } from "../errors/codes.js";
import {
  DEFAULT_FOLDER_LIMIT,
  DEFAULT_TAB_LIMIT,
  DEFAULT_WORKSPACE_LIMIT,
  type FolderDto,
  type FolderListInput,
  type FolderListOutput,
  type TabDto,
  type TabGetInput,
  type TabGetOutput,
  type TabListInput,
  type TabListOutput,
  type WorkspaceDto,
  type WorkspaceListInput,
  type WorkspaceListOutput,
  type ZoarStatusOutput,
} from "../schemas/contracts.js";
import { decodeCursor, encodeCursor, sanitizeUrl } from "../schemas/sanitize.js";
import {
  SYNTHETIC_FOLDERS,
  SYNTHETIC_TABS,
  SYNTHETIC_WORKSPACES,
  type SyntheticFolderRecord,
  type SyntheticTabRecord,
} from "./fixtures.js";
import type { GatewayRequestContext, ZoarGateway } from "./interface.js";

export const SIDECAR_VERSION = "0.1.0-m5-01";
export const PINNED_SDK_VERSION = "2.5.0";

export interface MockGatewayOptions {
  /**
   * Optional simulated latency in milliseconds (default 0).
   * Used only by automated tests verifying timeout and cancellation paths.
   */
  readonly simulatedDelayMs?: number;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new ZoarMcpError(
      "CANCELLED",
      "Request was cancelled before completion.",
      true
    );
  }
}

async function waitDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return;
  }
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new ZoarMcpError(
          "CANCELLED",
          "Request was cancelled before completion.",
          true
        )
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function paginate<T>(
  items: readonly T[],
  offset: number,
  limit: number
): { readonly slice: T[]; readonly nextCursor: string | null } {
  if (offset > items.length) {
    throw new ZoarMcpError(
      "INVALID_INPUT",
      "Pagination cursor exceeds available items."
    );
  }
  const slice = items.slice(offset, offset + limit);
  const nextOffset = offset + slice.length;
  const nextCursor = nextOffset < items.length ? encodeCursor(nextOffset) : null;
  return { slice, nextCursor };
}

export class MockZoarGateway implements ZoarGateway {
  readonly #simulatedDelayMs: number;
  readonly #workspaceIds: ReadonlySet<string>;
  readonly #folderById: ReadonlyMap<string, SyntheticFolderRecord>;
  readonly #tabById: ReadonlyMap<string, SyntheticTabRecord>;
  #closed = false;

  constructor(options: MockGatewayOptions = {}) {
    this.#simulatedDelayMs = Math.max(0, options.simulatedDelayMs ?? 0);
    this.#workspaceIds = new Set(SYNTHETIC_WORKSPACES.map(w => w.workspaceId));
    this.#folderById = new Map(SYNTHETIC_FOLDERS.map(f => [f.folderId, f]));
    this.#tabById = new Map(SYNTHETIC_TABS.map(t => [t.tabId, t]));
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new ZoarMcpError(
        "BRIDGE_DISABLED",
        "Mock gateway has been closed."
      );
    }
  }

  #computeFolderDepth(folder: SyntheticFolderRecord): number {
    let depth = 0;
    let currentParentId = folder.parentFolderId;
    const seen = new Set<string>([folder.folderId]);
    while (currentParentId !== null) {
      if (seen.has(currentParentId)) {
        break;
      }
      seen.add(currentParentId);
      const parent = this.#folderById.get(currentParentId);
      if (!parent) {
        break;
      }
      depth += 1;
      currentParentId = parent.parentFolderId;
    }
    return depth;
  }

  #toFolderDto(folder: SyntheticFolderRecord): FolderDto {
    const childFolderCount = SYNTHETIC_FOLDERS.filter(
      f =>
        f.workspaceId === folder.workspaceId &&
        f.parentFolderId === folder.folderId
    ).length;
    const tabCount = SYNTHETIC_TABS.filter(
      t =>
        t.workspaceId === folder.workspaceId &&
        t.folderId === folder.folderId &&
        !t.pinned
    ).length;
    return {
      folderId: folder.folderId,
      workspaceId: folder.workspaceId,
      parentFolderId: folder.parentFolderId,
      name: folder.name,
      depth: this.#computeFolderDepth(folder),
      order: folder.order,
      childFolderCount,
      tabCount,
      isEmpty: childFolderCount === 0 && tabCount === 0,
      synthetic: true,
    };
  }

  #toTabDto(tab: SyntheticTabRecord): TabDto {
    const clean = sanitizeUrl(tab.rawUrl);
    return {
      tabId: tab.tabId,
      workspaceId: tab.workspaceId,
      folderId: tab.folderId,
      title: tab.title,
      sanitizedUrl: clean.sanitizedUrl,
      origin: clean.origin,
      selected: tab.selected,
      pinned: tab.pinned,
      residency: tab.residency,
      lastAccessedAt: tab.lastAccessedAt,
      synthetic: true,
    };
  }

  async getStatus(ctx: GatewayRequestContext): Promise<ZoarStatusOutput> {
    this.#assertOpen();
    throwIfAborted(ctx.signal);
    await waitDelay(this.#simulatedDelayMs, ctx.signal);
    return {
      ok: true,
      mode: "mock",
      browserConnected: false,
      realProfileAccessed: false,
      transport: "stdio",
      sidecarVersion: SIDECAR_VERSION,
      sdkVersion: PINNED_SDK_VERSION,
      readOnly: true,
      supportedCapabilities: [
        "zoar_status",
        "workspace_list",
        "folder_list",
        "tab_list",
        "tab_get",
      ],
      notice:
        "Mock gateway active (M5-01). No real Zoar Browser process, profile, or IPC connection is attached.",
    };
  }

  async listWorkspaces(
    input: WorkspaceListInput,
    ctx: GatewayRequestContext
  ): Promise<WorkspaceListOutput> {
    this.#assertOpen();
    throwIfAborted(ctx.signal);
    await waitDelay(this.#simulatedDelayMs, ctx.signal);

    const offset = decodeCursor(input.cursor);
    const limit = input.limit ?? DEFAULT_WORKSPACE_LIMIT;

    const allDtos: WorkspaceDto[] = [...SYNTHETIC_WORKSPACES]
      .sort((a, b) => a.order - b.order)
      .map(ws => ({
        workspaceId: ws.workspaceId,
        name: ws.name,
        color: ws.color,
        order: ws.order,
        folderCount: SYNTHETIC_FOLDERS.filter(
          f => f.workspaceId === ws.workspaceId
        ).length,
        tabCount: SYNTHETIC_TABS.filter(t => t.workspaceId === ws.workspaceId)
          .length,
        isDefault: ws.isDefault,
        synthetic: true,
      }));

    const { slice, nextCursor } = paginate(allDtos, offset, limit);
    return {
      mode: "mock",
      browserConnected: false,
      workspaces: slice,
      total: allDtos.length,
      nextCursor,
    };
  }

  async listFolders(
    input: FolderListInput,
    ctx: GatewayRequestContext
  ): Promise<FolderListOutput> {
    this.#assertOpen();
    throwIfAborted(ctx.signal);
    await waitDelay(this.#simulatedDelayMs, ctx.signal);

    if (!this.#workspaceIds.has(input.workspaceId)) {
      throw new ZoarMcpError(
        "TARGET_STALE",
        `Unknown workspaceId: ${input.workspaceId}`
      );
    }

    if (
      input.parentFolderId !== undefined &&
      input.parentFolderId !== null
    ) {
      const parent = this.#folderById.get(input.parentFolderId);
      if (!parent || parent.workspaceId !== input.workspaceId) {
        throw new ZoarMcpError(
          "TARGET_STALE",
          `Unknown parentFolderId in workspace: ${input.parentFolderId}`
        );
      }
    }

    const offset = decodeCursor(input.cursor);
    const limit = input.limit ?? DEFAULT_FOLDER_LIMIT;
    const includeEmpty = input.includeEmpty ?? true;

    let matching = SYNTHETIC_FOLDERS.filter(
      f => f.workspaceId === input.workspaceId
    );
    if (input.parentFolderId !== undefined) {
      matching = matching.filter(
        f => f.parentFolderId === input.parentFolderId
      );
    }

    let dtos = matching
      .map(f => this.#toFolderDto(f))
      .sort((a, b) => a.depth - b.depth || a.order - b.order);

    if (!includeEmpty) {
      dtos = dtos.filter(f => !f.isEmpty);
    }

    const { slice, nextCursor } = paginate(dtos, offset, limit);
    return {
      mode: "mock",
      browserConnected: false,
      workspaceId: input.workspaceId,
      parentFolderId: input.parentFolderId ?? null,
      folders: slice,
      total: dtos.length,
      nextCursor,
    };
  }

  async listTabs(
    input: TabListInput,
    ctx: GatewayRequestContext
  ): Promise<TabListOutput> {
    this.#assertOpen();
    throwIfAborted(ctx.signal);
    await waitDelay(this.#simulatedDelayMs, ctx.signal);

    if (
      input.workspaceId !== undefined &&
      !this.#workspaceIds.has(input.workspaceId)
    ) {
      throw new ZoarMcpError(
        "TARGET_STALE",
        `Unknown workspaceId: ${input.workspaceId}`
      );
    }

    if (input.folderId !== undefined && input.folderId !== null) {
      const folder = this.#folderById.get(input.folderId);
      if (
        !folder ||
        (input.workspaceId !== undefined &&
          folder.workspaceId !== input.workspaceId)
      ) {
        throw new ZoarMcpError(
          "TARGET_STALE",
          `Unknown folderId: ${input.folderId}`
        );
      }
    }

    const offset = decodeCursor(input.cursor);
    const limit = input.limit ?? DEFAULT_TAB_LIMIT;

    let matching = [...SYNTHETIC_TABS];
    if (input.workspaceId !== undefined) {
      matching = matching.filter(t => t.workspaceId === input.workspaceId);
    }
    if (input.folderId !== undefined) {
      matching = matching.filter(t => t.folderId === input.folderId);
    }
    if (input.pinned !== undefined) {
      matching = matching.filter(t => t.pinned === input.pinned);
    }
    if (input.residency !== undefined) {
      matching = matching.filter(t => t.residency === input.residency);
    }

    const dtos = matching.map(t => this.#toTabDto(t));
    const { slice, nextCursor } = paginate(dtos, offset, limit);
    return {
      mode: "mock",
      browserConnected: false,
      tabs: slice,
      total: dtos.length,
      nextCursor,
    };
  }

  async getTab(
    input: TabGetInput,
    ctx: GatewayRequestContext
  ): Promise<TabGetOutput> {
    this.#assertOpen();
    throwIfAborted(ctx.signal);
    await waitDelay(this.#simulatedDelayMs, ctx.signal);

    const tab = this.#tabById.get(input.tabId);
    if (!tab) {
      throw new ZoarMcpError("TARGET_STALE", `Unknown tabId: ${input.tabId}`);
    }
    return {
      mode: "mock",
      browserConnected: false,
      tab: this.#toTabDto(tab),
    };
  }

  #rejectLiveOnlyResearchTool(toolName: string): never {
    throw new ZoarMcpError(
      "BRIDGE_DISABLED",
      `${toolName} requires a live authenticated Zoar Browser IPC connection; mock or simulated research results are not supported.`
    );
  }

  async webSearch() {
    return this.#rejectLiveOnlyResearchTool("web_search");
  }
  async openTab() {
    return this.#rejectLiveOnlyResearchTool("tab_open");
  }
  async switchTab() {
    return this.#rejectLiveOnlyResearchTool("tab_switch");
  }
  async closeTab() {
    return this.#rejectLiveOnlyResearchTool("tab_close");
  }
  async readPage() {
    return this.#rejectLiveOnlyResearchTool("page_read");
  }
  async searchPage() {
    return this.#rejectLiveOnlyResearchTool("page_search");
  }
  async listPageLinks() {
    return this.#rejectLiveOnlyResearchTool("page_links");
  }
  async screenshotPage() {
    return this.#rejectLiveOnlyResearchTool("page_screenshot");
  }
  async extractPage() {
    return this.#rejectLiveOnlyResearchTool("page_extract");
  }
  async scrollPage() {
    return this.#rejectLiveOnlyResearchTool("page_scroll");
  }
  async waitPage() {
    return this.#rejectLiveOnlyResearchTool("page_wait");
  }

  async close(): Promise<void> {
    this.#closed = true;
  }
}
