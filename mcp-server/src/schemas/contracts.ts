/**
 * Strict Zod v4 input & output DTO contracts for Zoar Browser M5-01 P0 tools.
 *
 * Every input schema uses z.strictObject() to reject unexpected keys, forbidden
 * data-access requests (cookies/history/private/DOM), and mutation parameters.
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
  readOnly: z.literal(true),
  supportedCapabilities: z.array(z.string()),
  notice: z.string(),
  authenticated: z.boolean().optional(),
  metadataToolsEnabled: z.boolean().optional(),
  accessLevel: z.enum(["connection-only", "read-only-metadata"]).optional(),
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
