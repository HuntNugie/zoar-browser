/**
 * MCP Tool Registry for Zoar Browser M5-01 (exactly 5 read-only P0 tools).
 *
 * Security & lifecycle invariants:
 * - No mutation tools, no page automation, no profile access.
 * - Strict input schema validation via Zod v4 + SDK outputSchema advertising.
 * - Per-request timeout + AbortSignal cancellation propagated to ZoarGateway.
 * - Safe structured error results with zero stack trace or secret exposure.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { ZoarMcpError, toToolErrorResult } from "../errors/codes.js";
import type { GatewayRequestContext, ZoarGateway } from "../gateway/interface.js";
import { logDiagnostic } from "../logging.js";
import {
  FolderListInputSchema,
  FolderListOutputSchema,
  TabGetInputSchema,
  TabGetOutputSchema,
  TabListInputSchema,
  TabListOutputSchema,
  WorkspaceListInputSchema,
  WorkspaceListOutputSchema,
  ZoarStatusInputSchema,
  ZoarStatusOutputSchema,
} from "../schemas/contracts.js";

export const DEFAULT_REQUEST_TIMEOUT_MS = 5000;

export const P0_TOOL_NAMES = [
  "zoar_status",
  "workspace_list",
  "folder_list",
  "tab_list",
  "tab_get",
] as const;

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export interface ToolRegistrationOptions {
  readonly requestTimeoutMs?: number;
}

async function runWithTimeout<T>(
  toolName: string,
  requestId: string,
  upstreamSignal: AbortSignal,
  timeoutMs: number,
  work: (ctx: GatewayRequestContext) => Promise<T>
): Promise<T> {
  if (upstreamSignal.aborted) {
    throw new ZoarMcpError(
      "CANCELLED",
      `Request cancelled before ${toolName} started.`,
      true
    );
  }

  const controller = new AbortController();
  let timedOut = false;

  const onUpstreamAbort = () => {
    controller.abort(upstreamSignal.reason);
  };
  upstreamSignal.addEventListener("abort", onUpstreamAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("timeout"));
  }, timeoutMs);

  try {
    const result = await work({ requestId, signal: controller.signal });
    if (timedOut) {
      throw new ZoarMcpError(
        "TIMEOUT",
        `Tool ${toolName} exceeded ${timeoutMs}ms timeout.`,
        true
      );
    }
    return result;
  } catch (err) {
    if (timedOut) {
      throw new ZoarMcpError(
        "TIMEOUT",
        `Tool ${toolName} exceeded ${timeoutMs}ms timeout.`,
        true
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    upstreamSignal.removeEventListener("abort", onUpstreamAbort);
  }
}

function toStructuredSuccess<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function registerZoarTools(
  server: McpServer,
  gateway: ZoarGateway,
  options: ToolRegistrationOptions = {}
): void {
  const timeoutMs = Math.max(
    10,
    options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  );

  // 1. zoar_status
  server.registerTool(
    "zoar_status",
    {
      title: "Zoar Sidecar Status",
      description:
        "Returns Zoar MCP sidecar connection and authorized capability status (mock mode or authenticated local IPC).",
      inputSchema: ZoarStatusInputSchema,
      outputSchema: ZoarStatusOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (_args, ctx) => {
      try {
        const res = await runWithTimeout(
          "zoar_status",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          timeoutMs,
          gctx => gateway.getStatus(gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "zoar_status",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 2. workspace_list
  server.registerTool(
    "workspace_list",
    {
      title: "List Authorized Zoar Workspaces",
      description:
        "Lists authorized Zoar workspaces (synthetic in mock mode, or explicitly user-granted read-only workspaces in IPC mode).",
      inputSchema: WorkspaceListInputSchema,
      outputSchema: WorkspaceListOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "workspace_list",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          timeoutMs,
          gctx => gateway.listWorkspaces(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "workspace_list",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 3. folder_list
  server.registerTool(
    "folder_list",
    {
      title: "List Authorized Workspace Folders",
      description:
        "Lists authorized root, nested, and empty folders within an authorized workspaceId. Read-only.",
      inputSchema: FolderListInputSchema,
      outputSchema: FolderListOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "folder_list",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          timeoutMs,
          gctx => gateway.listFolders(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "folder_list",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 4. tab_list
  server.registerTool(
    "tab_list",
    {
      title: "List Authorized Tabs",
      description:
        "Lists authorized tabs with bounded pagination and sanitized URLs/origins. Read-only, zero passive pending-tab wakeups.",
      inputSchema: TabListInputSchema,
      outputSchema: TabListOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "tab_list",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          timeoutMs,
          gctx => gateway.listTabs(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "tab_list",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 5. tab_get
  server.registerTool(
    "tab_get",
    {
      title: "Get Authorized Tab Metadata",
      description:
        "Returns sanitized read-only metadata for a single authorized tab by stable tabId.",
      inputSchema: TabGetInputSchema,
      outputSchema: TabGetOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "tab_get",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          timeoutMs,
          gctx => gateway.getTab(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "tab_get",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );
}
