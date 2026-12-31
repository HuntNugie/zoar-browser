/**
 * MCP Tool Registry for Zoar Browser (16 tools: 5 P0 metadata + 11 M6-02A Research & Page Understanding).
 *
 * Security & lifecycle invariants:
 * - Zero arbitrary JS execution, cookie extraction, form automation, or DOM mutation tools.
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
  PageExtractInputSchema,
  PageExtractOutputSchema,
  PageLinksInputSchema,
  PageLinksOutputSchema,
  PageReadInputSchema,
  PageReadOutputSchema,
  PageScreenshotInputSchema,
  PageScreenshotOutputSchema,
  PageScrollInputSchema,
  PageScrollOutputSchema,
  PageSearchInputSchema,
  PageSearchOutputSchema,
  PageWaitInputSchema,
  PageWaitOutputSchema,
  TabCloseInputSchema,
  TabCloseOutputSchema,
  TabGetInputSchema,
  TabGetOutputSchema,
  TabListInputSchema,
  TabListOutputSchema,
  TabOpenInputSchema,
  TabOpenOutputSchema,
  TabSwitchInputSchema,
  TabSwitchOutputSchema,
  WebSearchInputSchema,
  WebSearchOutputSchema,
  WorkspaceListInputSchema,
  WorkspaceListOutputSchema,
  ZoarStatusInputSchema,
  ZoarStatusOutputSchema,
} from "../schemas/contracts.js";

export const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
export const DEFAULT_RESEARCH_REQUEST_TIMEOUT_MS = 22_000;

export const P0_TOOL_NAMES = [
  "zoar_status",
  "workspace_list",
  "folder_list",
  "tab_list",
  "tab_get",
] as const;

export const RESEARCH_TOOL_NAMES = [
  "web_search",
  "tab_open",
  "tab_switch",
  "tab_close",
  "page_read",
  "page_search",
  "page_links",
  "page_screenshot",
  "page_extract",
  "page_scroll",
  "page_wait",
] as const;

export const ALL_TOOL_NAMES = [
  ...P0_TOOL_NAMES,
  ...RESEARCH_TOOL_NAMES,
] as const;

const READ_ONLY_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const READ_ONLY_WEB_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const TAB_NAV_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const TAB_CLOSE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const PAGE_SCROLL_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

export interface ToolRegistrationOptions {
  readonly requestTimeoutMs?: number;
  readonly researchTimeoutMs?: number;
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
  const researchTimeoutMs = Math.max(
    timeoutMs,
    options.researchTimeoutMs ?? DEFAULT_RESEARCH_REQUEST_TIMEOUT_MS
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

  // 6. web_search
  server.registerTool(
    "web_search",
    {
      title: "Search the Web",
      description:
        "Searches the web through Zoar's approved credential-free search provider and returns bounded ranked results with source URLs and snippets. Requires Research permission.",
      inputSchema: WebSearchInputSchema,
      outputSchema: WebSearchOutputSchema,
      annotations: READ_ONLY_WEB_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "web_search",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.webSearch(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "web_search",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 7. tab_open
  server.registerTool(
    "tab_open",
    {
      title: "Open Research Tab",
      description:
        "Opens a real http/https research tab inside an authorized Zoar workspace and scopes it to the current Research grant.",
      inputSchema: TabOpenInputSchema,
      outputSchema: TabOpenOutputSchema,
      annotations: TAB_NAV_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "tab_open",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.openTab(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "tab_open",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 8. tab_switch
  server.registerTool(
    "tab_switch",
    {
      title: "Switch to Authorized Tab",
      description:
        "Activates an authorized tab in its authorized Zoar workspace.",
      inputSchema: TabSwitchInputSchema,
      outputSchema: TabSwitchOutputSchema,
      annotations: TAB_NAV_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "tab_switch",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.switchTab(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "tab_switch",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 9. tab_close
  server.registerTool(
    "tab_close",
    {
      title: "Close Authorized Research Tab",
      description:
        "Closes an authorized non-pinned tab (never closes private, unauthorized, pinned, or the last remaining tab).",
      inputSchema: TabCloseInputSchema,
      outputSchema: TabCloseOutputSchema,
      annotations: TAB_CLOSE_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "tab_close",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.closeTab(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "tab_close",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 10. page_read
  server.registerTool(
    "page_read",
    {
      title: "Read Visible Page Content",
      description:
        "Reads bounded visible text and headings from an authorized loaded http/https tab while excluding hidden elements and sensitive form fields.",
      inputSchema: PageReadInputSchema,
      outputSchema: PageReadOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "page_read",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.readPage(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "page_read",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 11. page_search
  server.registerTool(
    "page_search",
    {
      title: "Search Within Authorized Page",
      description:
        "Finds matching snippets of visible text within an authorized loaded tab.",
      inputSchema: PageSearchInputSchema,
      outputSchema: PageSearchOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "page_search",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.searchPage(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "page_search",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 12. page_links
  server.registerTool(
    "page_links",
    {
      title: "List Authorized Page Links",
      description:
        "Extracts bounded, sanitized http/https hyperlinks from an authorized loaded tab.",
      inputSchema: PageLinksInputSchema,
      outputSchema: PageLinksOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "page_links",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.listPageLinks(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "page_links",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 13. page_screenshot
  server.registerTool(
    "page_screenshot",
    {
      title: "Capture Authorized Page Screenshot",
      description:
        "Captures a bounded visible viewport JPEG screenshot of an authorized loaded tab (never captures browser chrome or private windows).",
      inputSchema: PageScreenshotInputSchema,
      outputSchema: PageScreenshotOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "page_screenshot",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.screenshotPage(args, gctx)
        );
        const { dataBase64: _img, ...provenance } = res;
        return {
          content: [
            {
              type: "image" as const,
              data: res.dataBase64,
              mimeType: res.mimeType,
            },
            {
              type: "text" as const,
              text: JSON.stringify(provenance),
            },
          ],
          structuredContent: res,
        };
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "page_screenshot",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 14. page_extract
  server.registerTool(
    "page_extract",
    {
      title: "Extract Structured Page Data",
      description:
        "Extracts bounded structured metadata, headings, tables, lists, and JSON-LD summaries from an authorized loaded tab.",
      inputSchema: PageExtractInputSchema,
      outputSchema: PageExtractOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "page_extract",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.extractPage(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "page_extract",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 15. page_scroll
  server.registerTool(
    "page_scroll",
    {
      title: "Scroll Authorized Page Viewport",
      description:
        "Scrolls the visible viewport of an authorized loaded tab (up, down, top, or bottom) to inspect dynamic or long content without mutating the page DOM.",
      inputSchema: PageScrollInputSchema,
      outputSchema: PageScrollOutputSchema,
      annotations: PAGE_SCROLL_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "page_scroll",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.scrollPage(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "page_scroll",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );

  // 16. page_wait
  server.registerTool(
    "page_wait",
    {
      title: "Wait for Dynamic Page Condition",
      description:
        "Waits bounded time on an authorized loaded tab for document load, visible text appearance, or DOM settle.",
      inputSchema: PageWaitInputSchema,
      outputSchema: PageWaitOutputSchema,
      annotations: READ_ONLY_ANNOTATIONS,
    },
    async (args, ctx) => {
      try {
        const res = await runWithTimeout(
          "page_wait",
          String(ctx.mcpReq.id),
          ctx.mcpReq.signal,
          researchTimeoutMs,
          gctx => gateway.waitPage(args, gctx)
        );
        return toStructuredSuccess(res);
      } catch (err) {
        logDiagnostic("warn", "tool_error", {
          tool: "page_wait",
          requestId: String(ctx.mcpReq.id),
        });
        return toToolErrorResult(err);
      }
    }
  );
}
