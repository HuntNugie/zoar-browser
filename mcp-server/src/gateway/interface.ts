/**
 * Transport-agnostic Zoar Gateway interface (16 tools: M5-01–M6-02A).
 */

import type {
  FolderListInput,
  FolderListOutput,
  PageExtractInput,
  PageExtractOutput,
  PageLinksInput,
  PageLinksOutput,
  PageReadInput,
  PageReadOutput,
  PageScreenshotInput,
  PageScreenshotOutput,
  PageScrollInput,
  PageScrollOutput,
  PageSearchInput,
  PageSearchOutput,
  PageWaitInput,
  PageWaitOutput,
  TabCloseInput,
  TabCloseOutput,
  TabGetInput,
  TabGetOutput,
  TabListInput,
  TabListOutput,
  TabOpenInput,
  TabOpenOutput,
  TabSwitchInput,
  TabSwitchOutput,
  WebSearchInput,
  WebSearchOutput,
  WorkspaceListInput,
  WorkspaceListOutput,
  ZoarStatusOutput,
} from "../schemas/contracts.js";

export interface GatewayRequestContext {
  readonly requestId: string;
  readonly signal: AbortSignal;
}

export interface ZoarGateway {
  getStatus(ctx: GatewayRequestContext): Promise<ZoarStatusOutput>;
  listWorkspaces(
    input: WorkspaceListInput,
    ctx: GatewayRequestContext
  ): Promise<WorkspaceListOutput>;
  listFolders(
    input: FolderListInput,
    ctx: GatewayRequestContext
  ): Promise<FolderListOutput>;
  listTabs(
    input: TabListInput,
    ctx: GatewayRequestContext
  ): Promise<TabListOutput>;
  getTab(
    input: TabGetInput,
    ctx: GatewayRequestContext
  ): Promise<TabGetOutput>;

  // M6-02A Research & Page Understanding (real browser IPC operations only)
  webSearch(
    input: WebSearchInput,
    ctx: GatewayRequestContext
  ): Promise<WebSearchOutput>;
  openTab(
    input: TabOpenInput,
    ctx: GatewayRequestContext
  ): Promise<TabOpenOutput>;
  switchTab(
    input: TabSwitchInput,
    ctx: GatewayRequestContext
  ): Promise<TabSwitchOutput>;
  closeTab(
    input: TabCloseInput,
    ctx: GatewayRequestContext
  ): Promise<TabCloseOutput>;
  readPage(
    input: PageReadInput,
    ctx: GatewayRequestContext
  ): Promise<PageReadOutput>;
  searchPage(
    input: PageSearchInput,
    ctx: GatewayRequestContext
  ): Promise<PageSearchOutput>;
  listPageLinks(
    input: PageLinksInput,
    ctx: GatewayRequestContext
  ): Promise<PageLinksOutput>;
  screenshotPage(
    input: PageScreenshotInput,
    ctx: GatewayRequestContext
  ): Promise<PageScreenshotOutput>;
  extractPage(
    input: PageExtractInput,
    ctx: GatewayRequestContext
  ): Promise<PageExtractOutput>;
  scrollPage(
    input: PageScrollInput,
    ctx: GatewayRequestContext
  ): Promise<PageScrollOutput>;
  waitPage(
    input: PageWaitInput,
    ctx: GatewayRequestContext
  ): Promise<PageWaitOutput>;

  close(): Promise<void>;
}
