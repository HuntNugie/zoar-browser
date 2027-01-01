# Zoar Browser Local IPC Contract (v1 — M5-02 through M6-02)

> **Scope:** P0 Read-Only Metadata over Authenticated Local IPC (Linux Unix domain socket + Windows native named pipe).
> Authentication never grants metadata access automatically unless the user explicitly selects **Connect & Allow** with specific scopes in the unified trusted-chrome dialog. Page content access, Private Browsing, and browser mutations remain **strictly denied**.

## 1. Platform-Appropriate Local Transports

### Linux x86-64 (`transport: "unix"`)
- **Transport:** Unix Domain Socket (`nsIServerSocket.initWithFilename` on Firefox ESR 153.9.0; `UnixSocketIpcTransport` in Node.js sidecar).
- **Filesystem Protection (`SEC-B3`):** Socket created with mode `0o600` inside an exclusively created private `0o700` non-symlink `zm-*` runtime directory under verified `$XDG_RUNTIME_DIR` or sticky `/tmp` (`<= 96` bytes). Both producer (`PosixPathSafety.sys.mjs`) and consumer (`src/client/endpoint.ts`) validate owner UID, restrictive mode (`mode & 0o077 === 0`), non-symlink leaf + ancestors, and strict path confinement.
- **Discovery Descriptor (`<profile>/zoar-mcp/endpoint.json`, `0o600`):**
  ```json
  {
    "protocolVersion": 1,
    "transport": "unix",
    "socketPath": "/run/user/1000/zm-<hash>/ipc.sock",
    "instanceId": "zoar-inst-<random>",
    "profileHash": "<sha256-prefix>",
    "pid": 12345
  }
  ```

### Windows x86-64 (`transport: "win32-named-pipe"`)
- **Feature Gate:** Disabled by default (`zoar.mcp.windows.enabled = false`) until native Windows G5 CI security validation passes and Product Owner approves activation.
- **Transport:** Packaged native Go companion (`zoar-mcp-pipe.exe`) implementing:
  - `serve` mode spawned by `WindowsPipeTransport.sys.mjs` over private inherited stdin/stdout handles (parent EOF shuts down all pipes immediately).
  - `dial` mode spawned by `WindowsNamedPipeIpcTransport` (`shell: false`, `windowsHide: true`).
  - `check-profile` mode verifying canonical local drive path, zero reparse points along leaf and ancestors, and current-user owner SID.
- **Pipe Hardening:** Single-instance (`nMaxInstances = 1`, `FILE_FLAG_FIRST_PIPE_INSTANCE`, `PIPE_REJECT_REMOTE_CLIENTS`) accept pipe with per-client handoff to a dedicated single-instance session pipe. Both pipes enforce protected DACL `D:P(A;;0x<clientAccess>;;;%s)(A;;RC;;;OW)` (interactive logon SID only; omits `FILE_CREATE_PIPE_INSTANCE`, `WRITE_DAC`, `WRITE_OWNER`), `ImpersonateNamedPipeClient` (`SecurityIdentification`, non-elevated, session != 0), and client-side `verifyServer` (PID + `GetProcessTimes` creation time + token identity + exact `zoar-mcp-pipe.exe` executable image path).
- **Discovery Descriptor (`<profile>\zoar-mcp\endpoint.json`):**
  ```json
  {
    "protocolVersion": 1,
    "transport": "win32-named-pipe",
    "pipeName": "\\\\.\\pipe\\zoar-mcp-<32hex>",
    "pipePid": 12345,
    "pipeCreatedHigh": 31000000,
    "pipeCreatedLow": 123456789,
    "instanceId": "zoar-inst-<random>",
    "profileHash": "<sha256-prefix>",
    "pid": 12300
  }
  ```

### Future Streamable HTTP Boundary (Disabled in V1)
- `StreamableHttpTransportBoundary` (browser) and `StreamableHttpTransportContract` (sidecar) define the future remote transport interface and strictly fail closed (`PERMISSION_DENIED`) in V1 with zero HTTP listeners or cloud calls.

## 2. Internal Single-Use Pairing Challenge (M6-02)

To eliminate manual pairing-ticket copying and repeated sidecar restarts:
- Client configurations (`mcpServers.zoar`) are **static and secret-free**.
- While an explicit Connect request is waiting for a client, Zoar atomically rotates `<profile>/zoar-mcp/pairing-challenge.json` (`0o600` on POSIX, non-symlink verified):
  ```json
  {
    "version": 1,
    "challengeId": "ch-<16hex>",
    "pairingTicket": "<32hex>",
    "instanceId": "zoar-inst-<random>",
    "expiresAt": 1797340060000
  }
  ```
- Each ticket is valid for 30 seconds. Zoar rotates it every 15 seconds, retaining unexpired tickets briefly so a request already in transit can arrive. Accepting any ticket consumes all tickets for that Connect request.
- Deleted synchronously upon first `pair.request` consumption, pairing window cancellation, window close, Private Browsing foreground, bridge disable, Emergency Stop, browser shutdown, and startup crash-recovery sweep.
- If an explicit `ZOAR_MCP_PAIRING_TICKET` is supplied, it always takes precedence over `pairing-challenge.json` so invalid explicit credentials are never masked.

## 3. Wire Framing (Pre-Allocation Bounded)

Every frame uses a 4-byte unsigned big-endian length prefix followed by UTF-8 JSON (`1 <= payloadLength <= 65,536`, validated before payload allocation):

```text
+-----------------------------------+--------------------------------------+
| uint32 BE payloadLength (4 bytes) | UTF-8 JSON payload (1..65,536 bytes) |
+-----------------------------------+--------------------------------------+
```

## 4. Operations (Strict P0 Allowlist)

- `pair.request`: Requires a closed-by-default user-initiated pairing window, `MAX_PENDING_PAIRINGS = 1`, rate limit (`10/min`), non-private window binding, and constant-time SHA-256 ticket verification on production profiles. Unified trusted-chrome dialog supports **Connect & Allow** (connection + user-selected session grant in one step), **Connect only** (zero metadata access), or **Cancel** (default focus, fail closed). The pending local request survives the MCP tool response and ends on approval, cancellation, disconnect, or bridge shutdown.
- `connection.status`, `connection.ping`, `connection.rotateCredential`, and `connection.disconnect` require a valid ephemeral 256-bit credential on the original paired transport, a matching `instanceId`, a valid `revocationEpoch`, clock skew within `±60 s`, and unique `(nonce, id)` replay protection. The sidecar renews the credential before its next authenticated request when rotation is due. Renewal retains the agent identity and permission grant.
- `permission.request` returns existing permission when it covers the request. New capabilities require approval in trusted chrome and apply to the existing browser scope. The prompt has a single pending slot and a five-per-minute rate limit. Approved access lasts for the active connection and ends on revocation, disconnect, Emergency Stop, or browser shutdown.
- `metadata.workspace_list`, `metadata.folder_list`, `metadata.tab_list`, `metadata.tab_get`: Enforced by parent-process `ExecutionPolicy.sys.mjs` + `ZoarPermissionGateway.sys.mjs` with anti-drift origin/workspace pinning, opaque scoped cursors, conservative origin-only URL sanitization, zero passive pending-tab loads, uniform non-oracle denials (`PERMISSION_DENIED` / `NOT_FOUND`), and pre-release revalidation.
- All mutation/content ops (`tab.open`, `tab.close`, `page.snapshot`, `page.eval`, etc.) fail closed with `PERMISSION_DENIED`.
