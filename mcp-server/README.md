# Zoar Browser MCP Sidecar (`@zoar/mcp-server`) — M5-01

> **Status:** M5-01 Protocol Mock & Schema Compatibility (**read-only synthetic fixtures only**).
> **Important:** No real Zoar Browser process, user profile, or IPC connection is attached in M5-01. `zoar_status` explicitly returns `"mode": "mock"`, `"browserConnected": false`, and `"realProfileAccessed": false`.

## Purpose (M5-01)

This package proves local MCP client interoperability over `stdio` using the official MCP TypeScript SDK (`@modelcontextprotocol/server`), strict TypeScript, and Zod v4 input/output contracts before connecting to a live browser in M5-02/M5-03:

```text
External MCP Client
  -> Stdio Transport (src/transport/stdio.ts, 256 KiB frame cap)
  -> MCP Tool Registry (src/tools/register.ts, 5 read-only P0 tools)
  -> Strict Zod Validation & URL Sanitization (src/schemas/)
  -> ZoarGateway Interface (src/gateway/interface.ts)   <-- reused in M5-02
  -> MockZoarGateway (src/gateway/mock-gateway.ts)
  -> Deterministic Synthetic Fixtures (src/gateway/fixtures.ts)
```

## Runtime & Pinned Dependencies

- **Node.js:** `>=20.19.0` (verified on **Node.js v24.19.0 LTS**, `npm 11.17.0`)
- **`@modelcontextprotocol/server`:** `2.5.0` (exact pin; `LATEST_PROTOCOL_VERSION = 2025-11-25`, supports `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, `2024-10-07`)
- **`zod`:** `4.6.7` (exact pin)
- **Dev dependencies:** `@modelcontextprotocol/client@2.5.0`, `typescript@5.9.3`, `@types/node@24.19.5`
- All versions are locked in `package-lock.json`; no dynamic package downloads occur at runtime.

## Install, Build & Test

```bash
cd mcp-server
npm ci
npm run typecheck
npm run build
npm run test:unit
npm run test:integration
npm test
```

## Connecting MCP Inspector or a Compatible Local Stdio Client

After `npm run build`, point any local MCP `stdio` client at the compiled entrypoint:

- **Command:** `node`
- **Args:** `["/absolute/path/to/zoar-browser/mcp-server/dist/src/index.js"]`

Example MCP Inspector launch (optional external tool, if installed):

```bash
npx @modelcontextprotocol/inspector node ./dist/src/index.js
```

Example local Codex MCP configuration snippet (isolated test config only; do not modify personal config without review):

```toml
[mcp_servers.zoar_mock]
command = "node"
args = ["/absolute/path/to/zoar-browser/mcp-server/dist/src/index.js"]
```

**Stdout/Stderr Contract:** `stdout` emits strictly MCP JSON-RPC frames. Redacted diagnostic logs are emitted strictly to `stderr`.

## P0 Read-Only Tool Contracts

All 5 tools enforce strict input schemas (`z.strictObject`), advertise JSON `outputSchema`, return `structuredContent` + JSON text content, and mark `readOnlyHint: true`, `destructiveHint: false`.

| Tool | Input | Output Summary |
|---|---|---|
| `zoar_status` | `{}` | `{ ok: true, mode: "mock", browserConnected: false, realProfileAccessed: false, transport: "stdio", sidecarVersion, sdkVersion, readOnly: true, supportedCapabilities, notice }` |
| `workspace_list` | `{ limit?: 1..50, cursor? }` | Paginated list of synthetic workspaces (`workspaceId`, `name`, `color`, `order`, `folderCount`, `tabCount`, `isDefault`, `synthetic: true`) |
| `folder_list` | `{ workspaceId, parentFolderId?: string \| null, includeEmpty?: boolean, limit?: 1..100, cursor? }` | Paginated list of synthetic root, nested (`depth`, `parentFolderId`, `childFolderCount`), and empty (`isEmpty`) folders |
| `tab_list` | `{ workspaceId?, folderId?: string \| null, pinned?: boolean, residency?: "active" \| "loaded" \| "unloaded", limit?: 1..50, cursor? }` | Paginated list of synthetic tabs with sanitized URLs/origins (credentials, query strings, fragments stripped; internal/unsafe schemes redacted) |
| `tab_get` | `{ tabId }` | Single sanitized synthetic tab metadata DTO; returns structured `TARGET_STALE` error if unknown |

### Example `zoar_status` Response

```json
{
  "ok": true,
  "mode": "mock",
  "browserConnected": false,
  "realProfileAccessed": false,
  "transport": "stdio",
  "sidecarVersion": "0.1.0-m5-01",
  "sdkVersion": "2.5.0",
  "readOnly": true,
  "supportedCapabilities": [
    "zoar_status",
    "workspace_list",
    "folder_list",
    "tab_list",
    "tab_get"
  ],
  "notice": "Mock gateway active (M5-01). No real Zoar Browser process, profile, or IPC connection is attached."
}
```

## Security Boundaries (M5-01)

- **Zero real browser/profile access:** No filesystem reads of Firefox/Zoar profiles, no cookies, history, passwords, or private browsing state.
- **Zero listeners or network endpoints:** No IPC socket, HTTP server, Marionette, or remote debugging enabled.
- **Zero mutation or page automation:** No click, type, scroll, navigation, eval, or tab mutation tools exist.
- **Bounded inputs & redaction:** Strict ID/cursor/limit caps, 256 KiB stdio buffer cap, 5 s per-request timeout, `AbortSignal` cancellation, and safe error responses without stack traces or secrets.
- **Not auto-launched by Zoar:** Starting Zoar Browser does not spawn this sidecar.

## Scope Comparison: M5-01 vs M5-02 vs M5-03

- **M5-01 (This milestone):** TypeScript `stdio` sidecar, pinned official MCP SDK, strict P0 tool schemas, `ZoarGateway` interface, and `MockZoarGateway` with deterministic synthetic fixtures. No real browser connection.
- **M5-02 (HOLD — requires PO approval):** Authenticated local IPC transport and explicit chrome pairing between sidecar and isolated Zoar profile (disabled by default, zero listener when disabled, no credentials in CLI args/logs).
- **M5-03 (HOLD — requires PO approval):** Parent-process Zoar Permission Gateway wiring live scoped read-only P0 metadata DTOs (still denying private browsing, writes, and page content, preserving zero passive pending-tab loads).
