# Zoar Browser Local IPC Contract (v1 — M5-02–M5-05)

> **Scope:** P0 Read-Only Metadata over Authenticated Local Unix Domain Socket IPC (M5-02 pairing + SEC-B1–B5 hardening + M5-03 Permission Gateway + M5-04 AI & Agents Settings, Activity Log & Emergency Stop + M5-05 Gate G5 Security Validation).
> Authentication never grants metadata access automatically; explicit short-lived user grants are required. Page content access and browser mutations remain **strictly denied**.

## 1. Selected Transport (Linux PoC)

- **Transport:** Unix Domain Socket (`nsIServerSocket.initWithFilename` on Firefox ESR 153.9.0; `node:net.createConnection({ path })` on Node.js sidecar).
- **Filesystem Protection (`SEC-B3`):** Socket created with mode `0o600` inside an exclusively created (`IOUtils.createUniqueDirectory`) private `0o700` non-symlink `zm-*` runtime directory under verified `$XDG_RUNTIME_DIR` or sticky `/tmp` (path guaranteed `<= 96` bytes below Linux's 108-byte `sun_path` limit). Both producer (`PosixPathSafety.sys.mjs`) and consumer (`src/client/endpoint.ts`) verify owner UID, restrictive mode (`mode & 0o077 === 0`), non-symlink status across leaf and relevant ancestors, and strict path confinement without auto-chmodding foreign files.
- **Profile Isolation Gate (`SEC-B1`):** The parent process requires the latched Zoar master switch, a non-private context, and a safe non-Firefox profile. Production Linux packages require trusted session opt-in and an owner-only profile inside Zoar's data directory. The development harness continues to require `zoar.mcp.isolatedTestProfile` and its profile-bound `0o600` marker.
- **Production pairing:** `pair.request` carries a single-use `pairingTicket` from the temporary client configuration. It is consumed when the matching confirmation request is created. Production grants are bound to that socket and revoked on disconnect. Credentials and tickets are excluded from endpoint metadata and diagnostic output.
- **Startup Stale Cleanup (`SEC-B4`):** On startup, dead `SIGKILL` crash artifacts inside managed paths are safely removed after verifying ownership, confinement, and socket liveness via `nsISocketTransportService` (never unlinking a live instance's socket or arbitrary/symlink targets), while always remaining default-off.
- **Zero Network Exposure:** No TCP/UDP port, no HTTP server, no LAN exposure, no remote debugging / Marionette.
- **Discovery Descriptor:** Non-secret `<isolated-profile>/zoar-mcp/endpoint.json` (`0o600`, written via exclusive temp file + atomic move, deleted synchronously on disable/shutdown):
  ```json
  {
    "protocolVersion": 1,
    "transport": "unix",
    "socketPath": "/tmp/zm-<hash>/ipc.sock",
    "instanceId": "zoar-inst-<random>",
    "profileHash": "<sha256-prefix>",
    "pid": 12345
  }
  ```
  **Never contains credentials or secrets.**

## 2. Wire Framing (Pre-Allocation Bounded)

Every message on the Unix socket uses a 4-byte unsigned big-endian length prefix followed by UTF-8 JSON:

```text
+-----------------------------------+--------------------------------------+
| uint32 BE payloadLength (4 bytes) | UTF-8 JSON payload (1..65,536 bytes) |
+-----------------------------------+--------------------------------------+
```

- `MAX_IPC_FRAME_BYTES = 65,536` (64 KiB).
- Both browser (`IpcFraming.sys.mjs`) and sidecar (`src/client/framing.ts`) validate `1 <= payloadLength <= 65,536` **before** allocating payload memory or invoking `JSON.parse`.

## 3. Operations (Strict Allowlist)

### `pair.request`
Request:
```json
{
  "v": 1,
  "id": "req-...",
  "op": "pair.request",
  "clientLabel": "Claimed Client Name",
  "clientVersion": "0.1.0-m5-01",
  "requestedCapabilities": ["connection"],
  "instanceId": "zoar-inst-..."
}
```
- **User-Initiated Bounded Pairing Window (`SEC-B2` / `SEC-B5`):** Pairing window defaults to **CLOSED** even when IPC is enabled. Unsolicited `pair.request` calls fail closed silently with `PERMISSION_DENIED` and zero modal popups.
- Only when the user explicitly clicks **Pair an agent** in `about:zoar-settings#ai-agents` inside a trusted non-private window does a 60-second single-use pairing window open, bound to that exact originating window and monotonic `generation`.
- Strict `MAX_PENDING_PAIRINGS = 1`: a second concurrent `pair.request` receives `BUSY` without replacing or disturbing the active confirmation dialog.
- Rate-limited (`10/min`), rejected in Private Browsing; if the originating window closes or a Private Browsing window takes foreground, the pairing window closes immediately with zero fallback to background windows.
- Approval returns ephemeral 256-bit CSPRNG `credential` strictly over the local Unix socket (held in memory only by the sidecar; never persisted or logged) and immediately closes the pairing window.
- Cancel / Escape / window close / private foreground / timeout / disable fails closed and settles the pending request exactly once.

### `connection.status` · `connection.ping` · `connection.disconnect`
Request:
```json
{
  "v": 1,
  "id": "req-...",
  "op": "connection.status",
  "auth": {
    "agentId": "agent-...",
    "credential": "<64-hex-chars>",
    "instanceId": "zoar-inst-...",
    "nonce": "<unique-32-hex-chars>",
    "timestamp": 1797340000000
  }
}
```
Browser parent process validates: schema, `v === 1`, bridge enabled, `instanceId`, `agentId`, constant-time SHA-256 credential match, expiration, `revocationEpoch`, capability `"connection"`, clock skew (`±60 s`), and per-grant replay protection (`nonce` and `id` uniqueness), and revalidates before sending the response.

### Deferred Operations
`workspace_list`, `folder_list`, `tab_list`, `tab_get` return `{ "v": 1, "id": "...", "ok": false, "error": { "code": "PERMISSION_DENIED", "message": "..." } }`.

## 4. Threat Model Note
Unix domain sockets (`0o700`/`0o600`) block cross-user and network/web-origin attacks, but cannot defend against a malicious process already running with the **same OS user privileges**.


---

## M5-03 Extension — Permission Gateway & Scoped Read-Only Metadata IPC

M5-03 preserves M5-02 framing, transport, pairing, credential lifecycle, and `SEC-B1`–`SEC-B5` hardening while adding **strictly separated, default-deny parent-process metadata authorization**.

### New Authenticated Operations (Require Valid Connection Credential)

1. **`permission.request`**
   - Params: `{ requestedCapabilities: ("metadata.workspaces.read" | "metadata.folders.read" | "metadata.tabs.read")[], requestedDurationMs?: number }`
   - Bounded by `MAX_PENDING_PERMISSION_REQUESTS = 1`, per-agent rate limit `5 / 60s`, 60s prompt timeout, and strict non-private foreground window check (`SEC-B5`).
   - Opens trusted-chrome **"Allow browser context."** dialog with real selectable workspaces/tabs, short-lived duration selector (default `5 min`, clamped `1..15 min`), initial focus on **Deny**, Escape/dismiss = fail closed.
2. **`metadata.workspace_list`** (`metadata.workspaces.read`)
   - Params: `{ limit?: 1..50, cursor?: string }`
   - Returns `{ mode: "ipc", browserConnected: true, workspaces: WorkspaceDto[], total, nextCursor }` with `synthetic: false`. Counts strictly reflect authorized items only.
3. **`metadata.folder_list`** (`metadata.folders.read`)
   - Params: `{ workspaceId, parentFolderId?: string | null, includeEmpty?: boolean, limit?: 1..100, cursor?: string }`
   - Uniform `PERMISSION_DENIED` on unknown or unauthorized `workspaceId` / `parentFolderId` (zero existence oracle).
4. **`metadata.tab_list`** (`metadata.tabs.read`)
   - Params: `{ workspaceId?, folderId?, pinned?, residency?, limit?: 1..50, cursor?: string }`
   - Conservative origin-only URL projection by default (strips credentials, path, query, fragment; redacts internal/unsupported schemes and unapproved local/private-network origins). Zero passive pending-tab wakeups.
5. **`metadata.tab_get`** (`metadata.tabs.read`)
   - Params: `{ tabId }`
   - Uniform `NOT_FOUND` for unknown, stale, closed, unauthorized, moved-out, origin-drifted, or private tab IDs (zero existence oracle).

### Explicit Scope & Cursor Guarantees

- **No auto-expansion:** Tabs opened after grant, tabs moved in from another workspace, tabs moved out of their granted workspace, and tabs navigating to a different origin after approval are excluded automatically.
- **Opaque scoped cursors:** Cursors (`cur_<24hex>`) are bound server-side to `(agentId, grantId, revocationEpoch, op, scopeKey, snapshotRevision)` with 60s TTL and cleared on revoke/disable.
- **Forbidden mutations:** All mutation/automation/content ops (`tab.open`, `tab.close`, `tab.select`, `folder.create`, `page.navigate`, `page.snapshot`, `page.eval`, etc.) fail closed with `PERMISSION_DENIED`.
