/**
 * Deterministic synthetic fixtures for M5-01 MockZoarGateway.
 *
 * Security guarantee:
 * - 100% synthetic placeholder data using RFC 2606 reserved domains (.example / .invalid).
 * - ZERO real user profile reads, ZERO browser state access, ZERO secrets.
 * - Includes raw query/fragment/userinfo examples specifically to prove that
 *   URL sanitization strips them before any DTO leaves the gateway.
 */

import type { TabResidency } from "../schemas/contracts.js";

export interface SyntheticWorkspaceRecord {
  readonly workspaceId: string;
  readonly name: string;
  readonly color: string;
  readonly order: number;
  readonly isDefault: boolean;
}

export interface SyntheticFolderRecord {
  readonly folderId: string;
  readonly workspaceId: string;
  readonly parentFolderId: string | null;
  readonly name: string;
  readonly order: number;
}

export interface SyntheticTabRecord {
  readonly tabId: string;
  readonly workspaceId: string;
  readonly folderId: string | null;
  readonly title: string;
  readonly rawUrl: string;
  readonly selected: boolean;
  readonly pinned: boolean;
  readonly residency: TabResidency;
  readonly lastAccessedAt: string;
}

export const SYNTHETIC_WORKSPACES: readonly SyntheticWorkspaceRecord[] =
  Object.freeze([
    Object.freeze({
      workspaceId: "ws-focus-product",
      name: "Product Focus",
      color: "#BFA7F7",
      order: 0,
      isDefault: true,
    }),
    Object.freeze({
      workspaceId: "ws-research-notes",
      name: "Architecture Research",
      color: "#7354B1",
      order: 1,
      isDefault: false,
    }),
    Object.freeze({
      workspaceId: "ws-empty-sandbox",
      name: "Reading Sandbox",
      color: "#DCCEFF",
      order: 2,
      isDefault: false,
    }),
  ]);

export const SYNTHETIC_FOLDERS: readonly SyntheticFolderRecord[] =
  Object.freeze([
    // Root folders in ws-focus-product
    Object.freeze({
      folderId: "fld-eng-root",
      workspaceId: "ws-focus-product",
      parentFolderId: null,
      name: "Engineering",
      order: 0,
    }),
    // Nested level 1 inside fld-eng-root
    Object.freeze({
      folderId: "fld-eng-mcp",
      workspaceId: "ws-focus-product",
      parentFolderId: "fld-eng-root",
      name: "MCP Protocol",
      order: 0,
    }),
    // Nested level 2 inside fld-eng-mcp (empty nested folder)
    Object.freeze({
      folderId: "fld-eng-mcp-archive",
      workspaceId: "ws-focus-product",
      parentFolderId: "fld-eng-mcp",
      name: "Archive (Empty)",
      order: 0,
    }),
    // Root empty folder in ws-focus-product
    Object.freeze({
      folderId: "fld-empty-inbox",
      workspaceId: "ws-focus-product",
      parentFolderId: null,
      name: "Inbox (Empty)",
      order: 1,
    }),
    // Root folder in ws-research-notes
    Object.freeze({
      folderId: "fld-res-specs",
      workspaceId: "ws-research-notes",
      parentFolderId: null,
      name: "Specifications",
      order: 0,
    }),
  ]);

export const SYNTHETIC_TABS: readonly SyntheticTabRecord[] = Object.freeze([
  Object.freeze({
    tabId: "tab-001-pinned-active",
    workspaceId: "ws-focus-product",
    folderId: null,
    title: "Zoar Design Overview (Synthetic)",
    rawUrl: "https://design.example.com/zoar/pure-focus?session=synthetic_tok_123#section-1",
    selected: true,
    pinned: true,
    residency: "active",
    lastAccessedAt: "2026-12-15T10:00:00.000Z",
  }),
  Object.freeze({
    tabId: "tab-002-pinned-loaded",
    workspaceId: "ws-focus-product",
    folderId: null,
    title: "Synthetic Mail Inbox",
    rawUrl: "https://user:syntheticpass@mail.example.com/inbox?auth=redactme#top",
    selected: false,
    pinned: true,
    residency: "loaded",
    lastAccessedAt: "2026-12-15T09:45:00.000Z",
  }),
  Object.freeze({
    tabId: "tab-003-loose-loaded",
    workspaceId: "ws-focus-product",
    folderId: null,
    title: "Release Checklist (Synthetic)",
    rawUrl: "https://docs.example.com/releases/m5-01",
    selected: false,
    pinned: false,
    residency: "loaded",
    lastAccessedAt: "2026-12-15T09:30:00.000Z",
  }),
  Object.freeze({
    tabId: "tab-004-eng-root-unloaded",
    workspaceId: "ws-focus-product",
    folderId: "fld-eng-root",
    title: "Gecko ESR Notes (Unloaded Synthetic)",
    rawUrl: "https://eng.example.org/gecko/esr-notes?ref=internal",
    selected: false,
    pinned: false,
    residency: "unloaded",
    lastAccessedAt: "2026-12-15T08:15:00.000Z",
  }),
  Object.freeze({
    tabId: "tab-005-nested-mcp-loaded",
    workspaceId: "ws-focus-product",
    folderId: "fld-eng-mcp",
    title: "MCP Stdio Specification (Synthetic)",
    rawUrl: "https://spec.example.org/mcp/transports/stdio#lifecycle",
    selected: false,
    pinned: false,
    residency: "loaded",
    lastAccessedAt: "2026-12-15T09:20:00.000Z",
  }),
  Object.freeze({
    tabId: "tab-006-nested-mcp-unloaded",
    workspaceId: "ws-focus-product",
    folderId: "fld-eng-mcp",
    title: "TypeScript SDK Reference (Unloaded Synthetic)",
    rawUrl: "https://sdk.example.org/mcp/v2/server?api_key=should_not_appear",
    selected: false,
    pinned: false,
    residency: "unloaded",
    lastAccessedAt: "2026-12-14T22:00:00.000Z",
  }),
  Object.freeze({
    tabId: "tab-007-research-spec",
    workspaceId: "ws-research-notes",
    folderId: "fld-res-specs",
    title: "Security Architecture Draft (Synthetic)",
    rawUrl: "https://research.example.net/td-06/threat-model#boundaries",
    selected: false,
    pinned: false,
    residency: "unloaded",
    lastAccessedAt: "2026-12-14T18:30:00.000Z",
  }),
  Object.freeze({
    tabId: "tab-008-research-loose",
    workspaceId: "ws-research-notes",
    folderId: null,
    title: "Internal Diagnostic Placeholder (Synthetic)",
    rawUrl: "about:zoar-settings#general",
    selected: false,
    pinned: false,
    residency: "loaded",
    lastAccessedAt: "2026-12-14T17:10:00.000Z",
  }),
]);
