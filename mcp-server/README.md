# Zoar Browser MCP Sidecar (`@zoar/mcp-server`) — Metadata & Research (16 Tools)

For ordinary Zoar profiles, configure your MCP client from **Settings → AI & Agents** (one-click **Configure** for Antigravity, Claude Desktop, and Cursor, or static **Copy generic stdio config**). See [`docs/M6-02-MCP.md`](../docs/M6-02-MCP.md) and [`docs/M6-02A-MCP-RESEARCH.md`](../docs/M6-02A-MCP-RESEARCH.md).

> **Scope (16 tools):**
> - **P0 Read-Only Metadata (5):** `zoar_status`, `workspace_list`, `folder_list`, `tab_list`, `tab_get`.
> - **M6-02A Research & Page Understanding (11, live IPC only):** `web_search`, `tab_open`, `tab_switch`, `tab_close`, `page_read`, `page_search`, `page_links`, `page_screenshot`, `page_extract`, `page_scroll`, `page_wait`.
> - Default-off at browser startup, explicit user consent, short-lived scoped grants, Private Browsing exclusion, sensitive form & hidden-content redaction, redacted session audit log, and instant Emergency Stop. Zero arbitrary JS eval, cookie extraction, or form automation.
> **Modes:**
> - **Mock mode (default, `ZOAR_MCP_MODE=mock`):** Synthetic fixtures only (`browserConnected: false`, `realProfileAccessed: false`, `synthetic: true`).
> - **IPC mode (`ZOAR_MCP_MODE=ipc`):** Authenticated local IPC over Unix domain socket (`stdio+unix-ipc` on Linux) or native hardened named pipe (`stdio+win32-pipe` on Windows via bundled `zoar-mcp-pipe.exe`).

## Local-First, Remote-Ready Architecture

```text
External MCP Client (Antigravity / Claude Desktop / Cursor / Codex / Generic stdio)
  -> Stdio Transport (src/transport/stdio.ts, 256 KiB pre-allocation cap)
  -> MCP Tool Registry (src/tools/register.ts, 16 tools: 5 P0 metadata + 11 M6-02A research)
  -> Strict Zod Validation & URL Sanitization (src/schemas/)
  -> ZoarGateway Interface (src/gateway/interface.ts)
       ├─ [mock] MockZoarGateway -> Deterministic Synthetic Fixtures
       └─ [ipc]  IpcZoarGateway  -> ZoarIpcClient (64 KiB pre-allocation cap)
                                 -> LocalIpcTransportAdapter (src/client/ipc-transport.ts)
                                      ├─ UnixSocketIpcTransport (Linux x86-64)
                                      ├─ WindowsNamedPipeIpcTransport (Windows x86-64)
                                      └─ StreamableHttpTransportContract (disabled stub in V1)
                                 -> Zoar Parent-Process ZoarMcpGateway
```

For the wire protocol, descriptor schemas, internal pairing challenge lifecycle, and security boundaries, see [`IPC-CONTRACT.md`](./IPC-CONTRACT.md).

## Runtime & Pinned Dependencies

- **Node.js:** `>=20.19.0`
- **`@modelcontextprotocol/server`:** `2.5.0` (exact pin)
- **`zod`:** `4.6.7` (exact pin)
- **Dev dependencies:** `@modelcontextprotocol/client@2.5.0`, `typescript@5.9.3`, `@types/node@24.19.5`
- All versions are locked in `package-lock.json`; no runtime downloads occur.

## Install, Build & Test

```bash
cd mcp-server
npm ci
npm run typecheck
npm run build
npm test
```

## Static, Secret-Free Local IPC Client Configuration

Client configurations never store pairing tickets or credentials. Example generic stdio entry (or auto-configured via Zoar **Settings → AI & Agents**):

```json
{
  "mcpServers": {
    "zoar": {
      "command": "node",
      "args": ["/path/to/zoar/runtime/zoar-mcp-sidecar/dist/src/index.js"],
      "env": {
        "ZOAR_MCP_MODE": "ipc",
        "ZOAR_MCP_ENDPOINT": "/path/to/zoar-profile/zoar-mcp/endpoint.json"
      }
    }
  }
}
```

When `ZOAR_MCP_ENDPOINT` is omitted in `ipc` mode, the sidecar resolves Zoar's default profile endpoint path for the current platform automatically.

### Zero-Restart Repeated Pairing

- While no pairing window is open, the sidecar fails closed with `NOT_PAIRED` or `BRIDGE_DISABLED` and never triggers unsolicited popups or background retry loops.
- When the user clicks **Connect** in Zoar Settings, Zoar waits for one client and rotates short-lived, owner-only challenges in `pairing-challenge.json`. It deletes the challenge when used or when you cancel or stop the bridge.
- On the next explicit MCP tool call, an already-running sidecar picks up the fresh challenge, opens Zoar's unified approval dialog (**Connect & Allow** / **Connect only** / **Cancel**), and keeps the local request pending until you decide. If the tool returns an approval-pending message, check connection status again after approving.

## Tool Behavior: Mock Mode vs IPC Mode

| Tool | Mock Mode (`ZOAR_MCP_MODE=mock`) | IPC Mode — Connection-Only | IPC Mode — Scoped Read-Only Grant |
|---|---|---|---|
| `zoar_status` | Synthetic status (`browserConnected: false`) | Authenticated status (`accessLevel: "connection-only"`) | Authenticated status (`accessLevel: "read-only-metadata"`, exact authorized capabilities) |
| `workspace_list` | Synthetic workspaces (`synthetic: true`) | `PERMISSION_DENIED` (zero mock fallback) | Authorized workspaces only (`synthetic: false`) |
| `folder_list` | Synthetic folders (`synthetic: true`) | `PERMISSION_DENIED` (zero mock fallback) | Authorized folders only (`synthetic: false`, uniform deny non-oracle) |
| `tab_list` | Synthetic tabs (`synthetic: true`) | `PERMISSION_DENIED` (zero mock fallback) | Authorized non-private tabs (`synthetic: false`, origin-only URLs, zero passive wakeups) |
| `tab_get` | Synthetic tab DTO (`synthetic: true`) | `PERMISSION_DENIED` (zero mock fallback) | Single authorized tab DTO (`synthetic: false`, uniform `NOT_FOUND` non-oracle) |

## Security Boundaries

- **Default-off:** Zero listener, zero `endpoint.json`, zero credentials, zero auto-launched sidecar at startup.
- **Windows gate:** Native Windows named-pipe transport is gated off (`zoar.mcp.windows.enabled = false`) until Windows CI native G5 security validation passes and Product Owner approves enabling it.
- **Remote transport boundary:** `StreamableHttpTransportContract` exists solely as an interface boundary for future releases and fails closed (`PERMISSION_DENIED`) in V1.
- **Redacted diagnostics:** `stdout` carries exclusively MCP JSON-RPC; `stderr` carries redacted structured diagnostics with zero credentials, tickets, or stack traces.
