# Zoar Browser MCP Sidecar (`@zoar/mcp-server`) — P0 Read-Only Metadata (M5-01–M5-05)

For ordinary Linux Zoar profiles, use the installed companion through
**Settings → AI & Agents**. See the [production pairing guide](../docs/M6-02-MCP.md).
The isolated-profile instructions below describe the development test route.

> **Status:** M5-05 Gate G5 Security Validation (**P0 read-only metadata only**; default-deny parent-process authorization; authentication and metadata authorization strictly separated; Emergency Stop & redacted session audit log; zero page-content access or browser mutations).
> **Modes:**
> - **Mock mode (default, `ZOAR_MCP_MODE=mock`):** M5-01 synthetic fixtures only (`browserConnected: false`, `realProfileAccessed: false`, `synthetic: true`).
> - **IPC mode (`ZOAR_MCP_MODE=ipc`):** Connects over a local Unix domain socket to an explicitly enabled, verified isolated Zoar Browser instance (`SEC-B1`–`SEC-B5`). Connection-only agents receive `PERMISSION_DENIED` on all metadata tools until the user explicitly approves a short-lived scoped grant via the native **"Allow browser context."** dialog (`synthetic: false`, origin-only URL projection).

## Purpose (M5-01–M5-05)

This package connects local MCP `stdio` clients to Zoar Browser using the official MCP TypeScript SDK (`@modelcontextprotocol/server`), strict TypeScript, Zod v4 schemas, and a pluggable `ZoarGateway` interface:

```text
External MCP Client
  -> Stdio Transport (src/transport/stdio.ts, 256 KiB pre-allocation cap)
  -> MCP Tool Registry (src/tools/register.ts, 5 P0 tools)
  -> Strict Zod Validation & URL Sanitization (src/schemas/)
  -> ZoarGateway Interface (src/gateway/interface.ts)
       ├─ [mock] MockZoarGateway -> Deterministic Synthetic Fixtures (M5-01)
       └─ [ipc]  IpcZoarGateway  -> ZoarIpcClient (Unix Domain Socket, 64 KiB cap)
                                 -> Zoar Parent-Process ZoarMcpGateway (M5-02)
```

For the full local IPC wire protocol, framing, authentication, and error contract, see [`IPC-CONTRACT.md`](./IPC-CONTRACT.md).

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

## Running in Mock Mode (Default)

```bash
node /absolute/path/to/zoar-browser/mcp-server/dist/src/index.js
```

Mock mode preserves all M5-01 contracts: deterministic synthetic fixtures for `zoar_status`, `workspace_list`, `folder_list`, `tab_list`, and `tab_get`, with zero browser or profile access.

## Running in Authenticated Local IPC Mode (M5-02 + SEC-B1–B5 Hardened)

1. Provision a **disposable isolated test profile** (ordinary/daily profiles are rejected fail-closed by `ProfileEligibility.sys.mjs`):
   - Set `zoar.enabled = true` and `zoar.mcp.isolatedTestProfile = true` in the disposable profile's `user.js`.
   - Create a `0o600` non-symlink `<profile>/zoar-mcp-isolated.json` bound to that exact canonical profile path (`{"version":1,"isolatedTestProfile":true,"profilePath":"<canonical-profile-dir>"}`).
2. Launch Zoar Browser on that isolated profile, open `about:zoar-settings#ai-agents` in a non-private window, and enable **Local AI Bridge (session only)**.
3. Locate the non-secret runtime descriptor `<profile>/zoar-mcp/endpoint.json` (`0o600`, inside `0o700` `zoar-mcp/`, containing `protocolVersion`, `transport`, `socketPath`, `instanceId`, `profileHash`, `pid` — **never** any credential).
4. Click **Pair an agent** in `about:zoar-settings#ai-agents` to open a bounded 60-second single-use pairing window bound to that exact non-private window (pairing stays closed by default; unsolicited `pair.request` calls are rejected silently with zero popups).
5. Start the sidecar with explicit IPC environment variables (never pass credentials via CLI arguments):

```bash
ZOAR_MCP_MODE=ipc \
ZOAR_MCP_ENDPOINT=/path/to/isolated-profile/zoar-mcp/endpoint.json \
ZOAR_MCP_CLIENT_LABEL="Local Test Client" \
node /absolute/path/to/zoar-browser/mcp-server/dist/src/index.js
```

6. When the client invokes `zoar_status` during the active 60-second pairing window, Zoar Browser opens a native trusted-chrome dialog (**"Connect an agent."**) where the user explicitly clicks **Connect** or **Cancel**. Settling (Connect, Cancel, timeout, window close, or Private Browsing foreground) immediately closes the pairing window.
7. On approval, the browser issues an ephemeral in-memory 256-bit credential over the local socket. On denial, timeout, disable, or browser shutdown, the sidecar fails closed and never silently falls back to mock fixtures.

**Stdout/Stderr Contract:** `stdout` emits strictly MCP JSON-RPC frames. Redacted diagnostic logs (never containing credentials) are emitted strictly to `stderr`.

## Tool Behavior: Mock Mode vs IPC Mode (M5-03)

| Tool | Mock Mode (`ZOAR_MCP_MODE=mock`) | IPC Mode — Connection-Only (No Grant) | IPC Mode — Explicit Scoped Grant (M5-03) |
|---|---|---|---|
| `zoar_status` | Synthetic status (`mode: "mock"`, `browserConnected: false`) | Authenticated status (`accessLevel: "connection-only"`, `metadataToolsEnabled: false`, zero global counts) | Authenticated status (`accessLevel: "read-only-metadata"`, `metadataToolsEnabled: true`, exact authorized capabilities) |
| `workspace_list` | Synthetic workspaces (`synthetic: true`) | `PERMISSION_DENIED` (zero mock fallback) | Authorized workspaces only (`synthetic: false`, filtered counts) |
| `folder_list` | Synthetic folders (`synthetic: true`) | `PERMISSION_DENIED` (zero mock fallback) | Authorized root/nested/empty folders in authorized workspace (`synthetic: false`, zero oracle) |
| `tab_list` | Synthetic tabs (`synthetic: true`) | `PERMISSION_DENIED` (zero mock fallback) | Authorized non-private tabs (`synthetic: false`, origin-only URLs, zero passive wakeups) |
| `tab_get` | Synthetic tab DTO (`synthetic: true`) | `PERMISSION_DENIED` (zero mock fallback) | Single authorized tab DTO (`synthetic: false`, uniform `NOT_FOUND` non-oracle) |

## Security Boundaries & Residual Risks (M5-01–M5-05)

- **Default-off:** Zoar Browser starts with the local IPC bridge disabled (zero socket listener, zero `endpoint.json`, zero active credentials, zero auto-launched sidecar).
- **Unix Domain Socket only (Linux x86-64 glibc PoC):** Socket lives in an exclusively created `0o700` non-symlink directory with `0o600` file permissions. Zero TCP/UDP/HTTP listeners, zero LAN exposure, zero remote debugging or Marionette. Unsupported OS/arch/libc fail closed for MCP IPC without affecting ordinary browsing.
- **Explicit single-use user pairing:** Pairing requests expire in 60 seconds, are rate-limited (`10/60s`), cannot be auto-approved by agents, fail closed on cancel/close/timeout/disconnect, and are refused in Private Browsing windows.
- **Ephemeral memory-only credentials & grants:** 256-bit CSPRNG credentials and short-lived read-only metadata grants (`1–15 min`, default `5 min`) are stored only in process memory and cleared on revoke, Emergency Stop, or restart. Never persisted to `prefs.js`, `sessionstore`, `endpoint.json`, CLI args, URLs, logs, or MCP tool responses.
- **Pre-allocation bounded framing:** Both stdio (`256 KiB`) and IPC (`64 KiB`) enforce size limits before payload allocation and JSON parsing.
- **Strict P0 read-only metadata scope:** Explicitly approved workspaces, folders, and tabs only. Private Browsing, page DOM/content, cookies, history, passwords, screenshots, clicks, typing, and browser mutations are outside the scope.
- **OS threat-model honesty:** Local Unix domain sockets (`0o700`/`0o600`) protect against remote/LAN/web-origin and cross-OS-user attackers, but cannot isolate against a malicious process already executing with the **same OS UID**, and Firefox JS/XPCOM retains a narrow residual POSIX check-to-use window around bind/rename.

## Milestone Scope (M5-01–M5-05)

- **M5-01 (Accepted):** TypeScript `stdio` sidecar, pinned official MCP SDK, strict P0 tool schemas, `ZoarGateway` interface, and `MockZoarGateway`.
- **M5-02 + SEC-B1–B5 (Accepted):** Authenticated local Unix-socket IPC, fail-closed profile isolation, user-initiated pairing window, POSIX path safety, crash recovery, and Private Browsing isolation.
- **M5-03 (Accepted):** Parent-process Zoar Permission Gateway wiring live scoped read-only P0 metadata DTOs with anti-drift pinning, scoped cursors, and zero passive pending-tab loads.
- **M5-04 (Accepted):** Pure Focus `about:zoar-settings#ai-agents`, live multi-agent monitoring, per-agent revocation/disconnect, redacted session-only activity log, and Global Emergency Stop.
- **M5-05 (Current — Gate G5):** End-to-end P0 MCP security regression, adversarial testing, and Gate G5 readiness validation (isolated test profiles only; personal profiles and P1/P2 remain out of scope).
