# M6-02 Local MCP Bridge — Production Readiness & Simplified Connection

## Simplified Connection Flow (`Connect → Approve → Connected`)

Zoar Browser keeps the MCP bridge **off by default**. A client can discover all 16 tools after setup. The scopes you approve determine which tools it can use.

### One-Time Client Setup (No Manual JSON Editing or Ticket Copying)

1. Open **Settings → AI & Agents** in a normal (non-private) Zoar window.
2. Under **MCP Clients**, Zoar detects installed local MCP clients (prioritizing **Antigravity** at `~/.gemini/config/mcp_config.json` on Linux and `%USERPROFILE%\.gemini\config\mcp_config.json` on Windows, followed by **Claude Desktop**, **Cursor**, and **Codex CLI**).
3. Click **Configure** for your client (or **Copy generic stdio config** for any generic local stdio MCP client).
   - Zoar non-destructively merges only `mcpServers.zoar`, preserving all other existing MCP servers and client settings.
   - The written configuration is **static and secret-free** (it never contains pairing tickets or credentials).
   - Reload guidance is truthful per client:
     - **Antigravity:** Click **Refresh** in MCP Servers (or start a new session) if Antigravity was already open.
     - **Claude Desktop / Cursor:** Restart or reload MCP servers if the client is already running.
     - **Codex CLI:** Run the copied `codex mcp add zoar ...` command once.

### Connecting & Reconnecting Without Sidecar Restarts

1. In **Settings → AI & Agents**, click **Connect**. Keep that settings page open while Zoar waits for the client. **Cancel** ends the wait.
2. In the client, ask it to **check Zoar Browser’s connection status**. This calls `zoar_status` and opens an approval dialog in Zoar.
3. Approve the request in Zoar's unified trusted-chrome dialog:
   - **Connect & Allow:** Connects the agent and grants the selected capabilities and workspace scope for the active connection.
   - **Connect only:** Connects with zero metadata access (can be granted or revoked later per agent).
   - **Cancel** (default focus, Escape, outside click): Fails closed immediately.
4. If the client reports that approval is pending, finish approving in Zoar and ask it to check the connection again. The same running client continues the connection.
5. Access stays active while the approved connection is open. In **AI & Agents**, choose **Revoke access** to remove the agent’s capabilities, **Disconnect** to end that connection, or **Emergency Stop** to close all connections. Browser exit also ends access. To pair again after the connection ends, click **Connect** and approve the new request.

## Local-First, Remote-Ready Architecture

Transport code is strictly separated from the MCP core across both the browser parent process and the Node.js sidecar:

| Boundary | Browser Parent Process (`src/browser/components/zoar/mcp/`) | MCP Sidecar (`mcp-server/src/`) |
|---|---|---|
| **Transport adapters** | `TransportAdapter.sys.mjs`, `LocalTransport.sys.mjs` (Linux Unix socket), `WindowsPipeTransport.sys.mjs` (Windows named pipe) | `client/ipc-transport.ts` (`UnixSocketIpcTransport`, `WindowsNamedPipeIpcTransport`) |
| **Remote-ready boundary (disabled in V1)** | `StreamableHttpTransportBoundary` (fails closed with `PERMISSION_DENIED`) | `StreamableHttpTransportContract` / `createDisabledStreamableHttpTransport()` |
| **Connection management** | `ConnectionRegistry.sys.mjs` | `client/ipc-client.ts`, `gateway/ipc-gateway.ts` |
| **Session & identity** | `CredentialService.sys.mjs`, `PairingService.sys.mjs` | In-memory `EphemeralGrantState` (never persisted/logged) |
| **Permission gateway & execution policy** | `ZoarPermissionGateway.sys.mjs`, `CapabilityPolicy.sys.mjs`, `ExecutionPolicy.sys.mjs`, `MetadataGrantService.sys.mjs` | `gateway/interface.ts`, `tools/register.ts` |
| **Tool registry & schemas** | `IpcFraming.sys.mjs`, `MetadataProjection.sys.mjs` | `tools/register.ts`, `schemas/contracts.ts`, `schemas/sanitize.ts` |
| **Client setup** | `McpClientSetup.sys.mjs` | `client/endpoint.ts` |
| **Activity logging & Emergency Stop** | `McpAuditLog.sys.mjs`, `ZoarMcpGateway.sys.mjs` | `logging.ts` (redacted stderr diagnostics) |

Remote/public Streamable HTTP is **intentionally disabled in V1** (zero HTTP sockets, zero cloud dependencies).

## Linux Production Validation

Run the live packaged Linux G5 + simplified-connection suite against the extracted portable package:

```bash
xvfb-run -a python3 tests/mcp_production_linux.py /path/to/zoar-browser/zoar-browser /path/to/test-logs --unhurried
```

This automated suite uses external test clients. Add `--session-soak` to verify the same approval and research tab after more than 15 minutes. With `--unhurried`, it waits more than a minute both before the first tool call and before approval. It also verifies missing and different client runtime environment values, non-destructive Antigravity configuration generation, zero secrets in JSON, untrusted click rejection, unified `Connect → Approve → Connected`, invalid ticket rejection, multi-agent scope isolation, repeated pairing on an already-running external sidecar without restart, Private Browsing gating, Emergency Stop, and zero credential/ticket leakage in diagnostics.

## Windows Native Named-Pipe Implementation & Feature Gate

Windows MCP uses a packaged native Go helper (`packaging/windows/mcp-pipe`, built as `runtime/zoar-mcp-pipe.exe`) alongside the bundled Node.js sidecar (`runtime/zoar-mcp-sidecar`):

- **Hardened named pipes:** Every accept pipe and per-client handoff session pipe uses `FILE_FLAG_FIRST_PIPE_INSTANCE`, `nMaxInstances = 1`, `PIPE_REJECT_REMOTE_CLIENTS`, and a protected DACL (`D:P(A;;0x<clientAccess>;;;%s)(A;;RC;;;OW)`) granting only the current interactive logon SID data/attribute access (omitting `FILE_CREATE_PIPE_INSTANCE`, `WRITE_DAC`, and `WRITE_OWNER`).
- **Mutual peer verification:** Server verifies client token user SID, interactive logon SID, non-zero session ID, non-elevated status, and `SecurityIdentification` impersonation level via `ImpersonateNamedPipeClient`. Client verifies server PID, `GetProcessTimes` creation time, token identity, and exact `zoar-mcp-pipe.exe` executable image path (`QueryFullProcessImageName` + `os.SameFile`) before exchanging frames.
- **Parent lifetime ownership:** `WindowsPipeTransport.sys.mjs` launches `zoar-mcp-pipe.exe serve` via Gecko `Subprocess.call` over private inherited stdin/stdout pipes; browser disable, Emergency Stop, shutdown, or parent crash closes stdin and tears down all pipes immediately.
- **Profile safety:** `zoar-mcp-pipe.exe check-profile` and `WindowsPathSafety.sys.mjs` reject UNC paths, traversal, reparse points/junctions along leaf or ancestors, non-owner directories, and the default Firefox profile, supporting ordinary Zoar profiles under `%APPDATA%\Zoar Browser\Profiles\*`.

### Windows Activation Gate (`zoar.mcp.windows.enabled`)

Windows MCP remains **disabled by default** (`zoar.mcp.windows.enabled = false` in `zoar.js`) until full native Windows G5 security validation passes on Windows CI and Product Owner approves enabling it.

Windows CI (`scripts/ci-windows.ps1`) executes:
1. `go test -v ./...` in `packaging/windows/mcp-pipe` (protected DACL assertions, PID/creation-time mismatch rejection, remote/malformed pipe rejection, 64 KiB frame cap, concurrent session multiplexing, and reparse/UNC profile checks).
2. `npm test` in `mcp-server` on native Windows.
3. `python tests/mcp_production_windows.py --session-soak` against the installed Windows package (verifying default-disabled fail-closed behavior first, then enabling the test gate on a disposable ordinary Windows Zoar profile to validate live named-pipe pairing, unified approval, multi-agent isolation, repeated zero-restart pairing, and Emergency Stop).

## Threat Model & Residual Limitations

- Local IPC (`0o700`/`0o600` Unix sockets on Linux; protected interactive-logon DACL named pipes on Windows) isolates against remote/LAN, web-origin, and cross-OS-user attackers, but cannot isolate against a malicious process already executing inside the **same interactive OS user logon session**.
- Self-reported client names (`clientLabel`) are not cryptographically attested software identities; Zoar therefore enforces explicit per-connection approval, connection-scoped grants, Private Browsing exclusion, and instant Emergency Stop.
- Data already delivered to an external MCP client before revocation cannot be remotely retracted.
