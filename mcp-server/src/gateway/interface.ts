/**
 * Transport-agnostic Zoar Gateway interface.
 *
 * M5-01 implements this interface with MockZoarGateway over deterministic
 * synthetic fixtures. M5-02/M5-03 will replace the implementation with an
 * authenticated local IPC gateway connected to the Zoar parent process without
 * changing tool contracts or MCP registration logic.
 */

import type {
  FolderListInput,
  FolderListOutput,
  TabGetInput,
  TabGetOutput,
  TabListInput,
  TabListOutput,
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
  close(): Promise<void>;
}
