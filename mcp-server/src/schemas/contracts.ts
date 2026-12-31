/**
 * Strict Zod v4 input & output DTO contracts for all 16 Zoar Browser MCP tools
 * (5 P0 read-only metadata tools + 11 M6-02A Research & Page Understanding tools).
 *
 * Every input schema uses z.strictObject() to reject unexpected keys, forbidden
 * data-access requests (cookies/history/private/arbitrary JS eval), and unsafe
 * URL schemes.
 */

import { z } from "zod";

export const MAX_ID_LENGTH = 128;
export const MAX_CURSOR_LENGTH = 64;
export const DEFAULT_WORKSPACE_LIMIT = 20;
export const MAX_WORKSPACE_LIMIT = 50;
export const DEFAULT_FOLDER_LIMIT = 50;
export const MAX_FOLDER_LIMIT = 100;
export const DEFAULT_TAB_LIMIT = 20;
export const MAX_TAB_LIMIT = 50;

export const StableIdSchema = z
  .string()
  .min(1, "ID must not be empty.")
  .max(MAX_ID_LENGTH, `ID must be at most ${MAX_ID_LENGTH} characters.`)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/,
    "ID contains unsupported characters."
  );

export const CursorSchema = z
  .string()
  .min(1)
  .max(MAX_CURSOR_LENGTH)
  .regex(/^[A-Za-z0-9_-]+$/, "Cursor must be base64url encoded.");

export const TabResidencySchema = z.enum(["active", "loaded", "unloaded"]);
export type TabResidency = z.infer<typeof TabResidencySchema>;

export const SafeHttpUrlSchema = z
  .string()
  .trim()
  .min(8, "URL must be a valid http or https URL.")
  .max(2048, "URL exceeds maximum length.")
  .refine(raw => {
    try {
      const parsed = new URL(raw);
      const proto = parsed.protocol.toLowerCase();
      return (
        (proto === "http:" || proto === "https:") &&
        parsed.username.length === 0 &&
        parsed.password.length === 0
      );
    } catch {
      return false;
    }
  }, "Only http/https URLs without embedded credentials are permitted.");

// ---------------------------------------------------------------------------
// 1. zoar_status
// ---------------------------------------------------------------------------

export const ZoarStatusInputSchema = z.strictObject({});
export type ZoarStatusInput = z.infer<typeof ZoarStatusInputSchema>;

export const ZoarStatusOutputSchema = z.object({
  ok: z.literal(true),
  mode: z.enum(["mock", "ipc"]),
  browserConnected: z.boolean(),
  realProfileAccessed: z.literal(false),
  transport: z.enum(["stdio", "stdio+unix-ipc", "stdio+win32-pipe"]),
  sidecarVersion: z.string(),
  sdkVersion: z.string(),
  readOnly: z.boolean(),
  supportedCapabilities: z.array(z.string()),
  notice: z.string(),
  authenticated: z.boolean().optional(),
  metadataToolsEnabled: z.boolean().optional(),
  researchToolsEnabled: z.boolean().optional(),
  accessLevel: z
    .enum(["connection-only", "read-only-metadata", "research"])
    .optional(),
  authorizedCapabilities: z.array(z.string()).optional(),
  metadataGrantExpiresAt: z.number().nullable().optional(),
  agentId: z.string().optional(),
  claimedLabel: z.string().optional(),
  instanceId: z.string().optional(),
  expiresAt: z.number().optional(),
  revocationEpoch: z.number().int().positive().optional(),
});
export type ZoarStatusOutput = z.infer<typeof ZoarStatusOutputSchema>;

// ---------------------------------------------------------------------------
// 2. workspace_list
// ---------------------------------------------------------------------------

export const WorkspaceDtoSchema = z.object({
  workspaceId: StableIdSchema,
  name: z.string(),
  color: z.string(),
  order: z.number().int().nonnegative(),
  folderCount: z.number().int().nonnegative(),
  tabCount: z.number().int().nonnegative(),
  isDefault: z.boolean(),
  synthetic: z.boolean(),
});
export type WorkspaceDto = z.infer<typeof WorkspaceDtoSchema>;

export const WorkspaceListInputSchema = z.strictObject({
  limit: z.number().int().min(1).max(MAX_WORKSPACE_LIMIT).optional(),
  cursor: CursorSchema.optional(),
});
export type WorkspaceListInput = z.infer<typeof WorkspaceListInputSchema>;

export const WorkspaceListOutputSchema = z.object({
  mode: z.enum(["mock", "ipc"]),
  browserConnected: z.boolean(),
  workspaces: z.array(WorkspaceDtoSchema),
  total: z.number().int().nonnegative(),
  nextCursor: z.string().nullable(),
});
export type WorkspaceListOutput = z.infer<typeof WorkspaceListOutputSchema>;

// ---------------------------------------------------------------------------
// 3. folder_list
// ---------------------------------------------------------------------------

export const FolderDtoSchema = z.object({
  folderId: StableIdSchema,
  workspaceId: StableIdSchema,
  parentFolderId: StableIdSchema.nullable(),
  name: z.string(),
  depth: z.number().int().nonnegative(),
  order: z.number().int().nonnegative(),
  childFolderCount: z.number().int().nonnegative(),
  tabCount: z.number().int().nonnegative(),
  isEmpty: z.boolean(),
  synthetic: z.boolean(),
});
export type FolderDto = z.infer<typeof FolderDtoSchema>;

export const FolderListInputSchema = z.strictObject({
  workspaceId: StableIdSchema,
  parentFolderId: StableIdSchema.nullable().optional(),
  includeEmpty: z.boolean().optional(),
  limit: z.number().int().min(1).max(MAX_FOLDER_LIMIT).optional(),
  cursor: CursorSchema.optional(),
});
export type FolderListInput = z.infer<typeof FolderListInputSchema>;

export const FolderListOutputSchema = z.object({
  mode: z.enum(["mock", "ipc"]),
  browserConnected: z.boolean(),
  workspaceId: StableIdSchema,
  parentFolderId: StableIdSchema.nullable(),
  folders: z.array(FolderDtoSchema),
  total: z.number().int().nonnegative(),
  nextCursor: z.string().nullable(),
});
export type FolderListOutput = z.infer<typeof FolderListOutputSchema>;

// ---------------------------------------------------------------------------
// 4. tab_list
// ---------------------------------------------------------------------------

export const TabDtoSchema = z.object({
  tabId: StableIdSchema,
  workspaceId: StableIdSchema,
  folderId: StableIdSchema.nullable(),
  title: z.string(),
  sanitizedUrl: z.string(),
  origin: z.string(),
  selected: z.boolean(),
  pinned: z.boolean(),
  residency: TabResidencySchema,
  lastAccessedAt: z.string(),
  synthetic: z.boolean(),
});
export type TabDto = z.infer<typeof TabDtoSchema>;

export const TabListInputSchema = z.strictObject({
  workspaceId: StableIdSchema.optional(),
  folderId: StableIdSchema.nullable().optional(),
  pinned: z.boolean().optional(),
  residency: TabResidencySchema.optional(),
  limit: z.number().int().min(1).max(MAX_TAB_LIMIT).optional(),
  cursor: CursorSchema.optional(),
});
export type TabListInput = z.infer<typeof TabListInputSchema>;

export const TabListOutputSchema = z.object({
  mode: z.enum(["mock", "ipc"]),
  browserConnected: z.boolean(),
  tabs: z.array(TabDtoSchema),
  total: z.number().int().nonnegative(),
  nextCursor: z.string().nullable(),
});
export type TabListOutput = z.infer<typeof TabListOutputSchema>;

// ---------------------------------------------------------------------------
// 5. tab_get
// ---------------------------------------------------------------------------

export const TabGetInputSchema = z.strictObject({
  tabId: StableIdSchema,
});
export type TabGetInput = z.infer<typeof TabGetInputSchema>;

export const TabGetOutputSchema = z.object({
  mode: z.enum(["mock", "ipc"]),
  browserConnected: z.boolean(),
  tab: TabDtoSchema,
});
export type TabGetOutput = z.infer<typeof TabGetOutputSchema>;

// ---------------------------------------------------------------------------
// 6. web_search
// ---------------------------------------------------------------------------

export const WebSearchInputSchema = z.strictObject({
  query: z.string().trim().min(1, "Query must not be empty.").max(300),
  limit: z.number().int().min(1).max(10).optional(),
  safeSearch: z.enum(["strict", "moderate"]).optional(),
});
export type WebSearchInput = z.infer<typeof WebSearchInputSchema>;

export const WebSearchResultItemSchema = z.object({
  rank: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  origin: z.string(),
  snippet: z.string(),
});

export const WebSearchOutputSchema = z.object({
  mode: z.literal("ipc"),
  provider: z.string(),
  query: z.string(),
  results: z.array(WebSearchResultItemSchema),
  total: z.number().int().nonnegative(),
  fetchedAt: z.string(),
  untrustedContent: z.literal(true),
});
export type WebSearchOutput = z.infer<typeof WebSearchOutputSchema>;

// ---------------------------------------------------------------------------
// 7. tab_open
// ---------------------------------------------------------------------------

export const TabOpenInputSchema = z.strictObject({
  url: SafeHttpUrlSchema,
  workspaceId: StableIdSchema.optional(),
  active: z.boolean().optional(),
  waitForLoad: z.boolean().optional(),
});
export type TabOpenInput = z.infer<typeof TabOpenInputSchema>;

export const TabOpenOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  workspaceId: StableIdSchema,
  url: z.string(),
  origin: z.string(),
  title: z.string(),
  active: z.boolean(),
  agentOpened: z.literal(true),
});
export type TabOpenOutput = z.infer<typeof TabOpenOutputSchema>;

// ---------------------------------------------------------------------------
// 8. tab_switch
// ---------------------------------------------------------------------------

export const TabSwitchInputSchema = z.strictObject({
  tabId: StableIdSchema,
});
export type TabSwitchInput = z.infer<typeof TabSwitchInputSchema>;

export const TabSwitchOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  workspaceId: StableIdSchema,
  title: z.string(),
  origin: z.string(),
  selected: z.literal(true),
});
export type TabSwitchOutput = z.infer<typeof TabSwitchOutputSchema>;

// ---------------------------------------------------------------------------
// 9. tab_close
// ---------------------------------------------------------------------------

export const TabCloseInputSchema = z.strictObject({
  tabId: StableIdSchema,
});
export type TabCloseInput = z.infer<typeof TabCloseInputSchema>;

export const TabCloseOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  closed: z.literal(true),
});
export type TabCloseOutput = z.infer<typeof TabCloseOutputSchema>;

// ---------------------------------------------------------------------------
// 10. page_read
// ---------------------------------------------------------------------------

export const PageHeadingSchema = z.object({
  level: z.number().int().min(1).max(6),
  text: z.string(),
});

export const PageReadInputSchema = z.strictObject({
  tabId: StableIdSchema,
  maxChars: z.number().int().min(200).max(24_000).optional(),
  includeHeadings: z.boolean().optional(),
});
export type PageReadInput = z.infer<typeof PageReadInputSchema>;

export const PageReadOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  url: z.string(),
  origin: z.string(),
  title: z.string(),
  language: z.string(),
  excerpt: z.string(),
  text: z.string(),
  truncated: z.boolean(),
  charCount: z.number().int().nonnegative(),
  headings: z.array(PageHeadingSchema).optional(),
  capturedAt: z.string(),
  untrustedContent: z.literal(true),
});
export type PageReadOutput = z.infer<typeof PageReadOutputSchema>;

// ---------------------------------------------------------------------------
// 11. page_search
// ---------------------------------------------------------------------------

export const PageSearchInputSchema = z.strictObject({
  tabId: StableIdSchema,
  query: z.string().trim().min(1).max(200),
  caseSensitive: z.boolean().optional(),
  maxMatches: z.number().int().min(1).max(25).optional(),
});
export type PageSearchInput = z.infer<typeof PageSearchInputSchema>;

export const PageSearchOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  url: z.string(),
  origin: z.string(),
  query: z.string(),
  matches: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      snippet: z.string(),
    })
  ),
  totalMatches: z.number().int().nonnegative(),
  truncated: z.boolean(),
  untrustedContent: z.literal(true),
});
export type PageSearchOutput = z.infer<typeof PageSearchOutputSchema>;

// ---------------------------------------------------------------------------
// 12. page_links
// ---------------------------------------------------------------------------

export const PageLinksInputSchema = z.strictObject({
  tabId: StableIdSchema,
  filter: z.string().max(120).optional(),
  sameOriginOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
export type PageLinksInput = z.infer<typeof PageLinksInputSchema>;

export const PageLinksOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  url: z.string(),
  origin: z.string(),
  links: z.array(
    z.object({
      text: z.string(),
      url: z.string(),
      origin: z.string(),
      isExternal: z.boolean(),
    })
  ),
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
  untrustedContent: z.literal(true),
});
export type PageLinksOutput = z.infer<typeof PageLinksOutputSchema>;

// ---------------------------------------------------------------------------
// 13. page_screenshot
// ---------------------------------------------------------------------------

export const PageScreenshotInputSchema = z.strictObject({
  tabId: StableIdSchema,
  quality: z.number().int().min(30).max(85).optional(),
  maxWidth: z.number().int().min(320).max(1280).optional(),
});
export type PageScreenshotInput = z.infer<typeof PageScreenshotInputSchema>;

export const PageScreenshotOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  url: z.string(),
  origin: z.string(),
  title: z.string(),
  mimeType: z.literal("image/jpeg"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  byteLength: z.number().int().positive(),
  dataBase64: z.string().min(16),
  capturedAt: z.string(),
  untrustedContent: z.literal(true),
});
export type PageScreenshotOutput = z.infer<typeof PageScreenshotOutputSchema>;

// ---------------------------------------------------------------------------
// 14. page_extract
// ---------------------------------------------------------------------------

export const PageExtractInputSchema = z.strictObject({
  tabId: StableIdSchema,
  mode: z
    .enum(["all", "meta", "headings", "tables", "lists", "jsonld"])
    .optional(),
  maxItems: z.number().int().min(1).max(30).optional(),
});
export type PageExtractInput = z.infer<typeof PageExtractInputSchema>;

export const PageExtractOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  url: z.string(),
  origin: z.string(),
  title: z.string(),
  meta: z
    .object({
      description: z.string().nullable(),
      canonicalUrl: z.string().nullable(),
      author: z.string().nullable(),
      publishedAt: z.string().nullable(),
      ogTitle: z.string().nullable(),
    })
    .nullable(),
  headings: z.array(PageHeadingSchema),
  tables: z.array(
    z.object({
      caption: z.string().optional(),
      headers: z.array(z.string()),
      rows: z.array(z.array(z.string())),
    })
  ),
  lists: z.array(
    z.object({
      ordered: z.boolean(),
      items: z.array(z.string()),
    })
  ),
  jsonLd: z.array(
    z.object({
      type: z.string(),
      name: z.string().optional(),
      description: z.string().optional(),
    })
  ),
  truncated: z.boolean(),
  capturedAt: z.string(),
  untrustedContent: z.literal(true),
});
export type PageExtractOutput = z.infer<typeof PageExtractOutputSchema>;

// ---------------------------------------------------------------------------
// 15. page_scroll
// ---------------------------------------------------------------------------

export const PageScrollInputSchema = z.strictObject({
  tabId: StableIdSchema,
  direction: z.enum(["down", "up", "top", "bottom"]).optional(),
  amountPx: z.number().int().min(50).max(4000).optional(),
});
export type PageScrollInput = z.infer<typeof PageScrollInputSchema>;

export const PageScrollOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  scrollX: z.number().int().nonnegative(),
  scrollY: z.number().int().nonnegative(),
  maxScrollX: z.number().int().nonnegative(),
  maxScrollY: z.number().int().nonnegative(),
  viewportWidth: z.number().int().nonnegative(),
  viewportHeight: z.number().int().nonnegative(),
  atTop: z.boolean(),
  atBottom: z.boolean(),
});
export type PageScrollOutput = z.infer<typeof PageScrollOutputSchema>;

// ---------------------------------------------------------------------------
// 16. page_wait
// ---------------------------------------------------------------------------

export const PageWaitInputSchema = z
  .strictObject({
    tabId: StableIdSchema,
    condition: z.enum(["load", "text", "idle"]).optional(),
    text: z.string().trim().min(1).max(200).optional(),
    timeoutMs: z.number().int().min(200).max(15_000).optional(),
  })
  .refine(
    data => data.condition !== "text" || Boolean(data.text),
    "text is required when condition is 'text'."
  );
export type PageWaitInput = z.infer<typeof PageWaitInputSchema>;

export const PageWaitOutputSchema = z.object({
  mode: z.literal("ipc"),
  tabId: StableIdSchema,
  url: z.string(),
  origin: z.string(),
  readyState: z.string(),
  matched: z.boolean(),
  waitedMs: z.number().int().nonnegative(),
});
export type PageWaitOutput = z.infer<typeof PageWaitOutputSchema>;
