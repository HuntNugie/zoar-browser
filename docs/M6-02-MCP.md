# M6-02 Local MCP Bridge

## Supported profiles and client setup

On Linux x86-64 with the supported glibc ABI, the packaged browser can pair local MCP clients from an ordinary profile inside Zoar's own profile directory. The installer bundles the MCP stdio companion and its pinned production dependencies. The client needs Node.js 20.19 or newer on its executable search path.

1. Open **Settings → AI & Agents**, then enable **Local MCP Bridge (session only)**.
2. Select **Pair an agent**, then **Copy agent configuration**. Add the `zoar` server to your compatible MCP client's local stdio configuration. Start the client and call `zoar_status` while the 60-second pairing window is open.
3. Approve the expected client in Zoar's **Connect an agent** dialog. The client name is self-reported. The connection alone grants access to connection status.
4. Use **Grant read-only access** in Zoar to approve specific capabilities, workspaces, or tabs for a limited time. The existing five P0 metadata tools are the full scope.
5. Review connected agents and the Activity Log in **AI & Agents**. Revoke a metadata grant, disconnect its agent, or use **Emergency Stop** to close all connections and turn off the bridge.

The copied configuration contains a single-use pairing ticket. Paste it only into the local client's configuration. The ticket expires with the pairing window and cannot reconnect an agent. Open a fresh pairing window and replace the ticket for a later connection. No credentials should be included in screenshots, reports, or logs.

Run the live Linux G5 extension from the product repository against the extracted portable package. It uses Xvfb, `xclip`, Node.js, and a disposable normal profile. The dev-only MCP provisioning preference and marker are absent.

```bash
xvfb-run -a python3 tests/mcp_production_linux.py /path/to/zoar-browser/zoar-browser /path/to/test-logs
```

## Security design

- Startup leaves the listener and pairing closed. Production activation requires a trusted Settings action in a normal browser window. Zoar verifies the active profile namespace, owner, permissions and non-symlink path, and refuses the registered default Firefox profile. Development provisioning stays guarded by the existing test marker and is outside the production namespace.
- Linux retains the random per-session Unix socket in an owner-only directory and a separate non-secret endpoint descriptor. The gateway requires the current one-time pairing ticket before prompting, then requires an explicit confirmation. It binds the authenticated agent to the paired socket and revokes its credential and grants on disconnect. Closing pairing, disabling the bridge, and Emergency Stop invalidate any outstanding ticket.
- The parent process applies the existing scoped projection, anti-drift checks, expiration, and release-time authorization. Private Browsing, page content, actions, and passive loading of pending tabs remain excluded. Grants and credentials stay in process memory. The audit log omits ticket and credential values.
- Another process under the same OS account can access material the user deliberately pasted into its configuration and may access that account's files. The browser cannot treat a self-reported client name as a verified software identity. The local OS account, explicit connection approval, and narrowly scoped grants define the trust boundary.

## Windows compatibility gate

The pinned Gecko `nsIServerSocket` supports filesystem sockets only on Unix. Its Windows named-pipe service does not expose a named-pipe server API to browser chrome. A Windows production bridge needs a native, packaged named-pipe host with a current-user DACL, remote client rejection, bounded framed I/O, and lifetime ownership by the browser parent. The normal permission gateway can sit behind that transport. Before enabling it, validate native ACL enforcement, cross-user and remote rejection, incomplete pipe startup, disconnect and browser exit cleanup, and the same G5 assertions as Linux. Windows remains fail-closed pending that transport and validation.

### Native transport review

The `packaging/windows/mcp-pipe` module is a review candidate. Its per-pairing pipe uses a protected DACL for the interactive logon SID and `PIPE_REJECT_REMOTE_CLIENTS`. Individual data and attribute rights omit instance creation, ownership changes, and DACL changes. The owner-rights entry suppresses implicit DACL writes. The native server checks the client token's user SID, logon SID, session ID, and impersonation level after a non-secret hello. The client checks the server's PID, creation time, token, and executable against its own installed helper identity before sending application bytes. Per-operation timeouts and the existing 64 KiB limit bound the data path.

The transport candidate is excluded from installation and Settings activation. The next integration must bind the native helper and browser parent through inherited handles, validate the actual launcher-managed profile with Windows known-folder, reparse-point, and file identity checks, and bind every pipe to a one-time pairing generation. The parent must revoke permission before draining the transport. The Windows client adapter must retain the Node companion's existing five P0 tools and pass one-time tickets through private process channels. The Linux transport continues to use the documented client flow above.

The threat model includes other Windows accounts, another logon session under the same account, remote pipe access, a mismatched server process, stalled connections, and untrusted frames. A process under the same active Windows logon may compete for a pairing endpoint or access configuration the user explicitly shares. Zoar must still require the current one-time ticket, explicit connection approval, and a separate metadata grant. An administrator or a process that can replace the user's installed executable is outside the local transport boundary. Audit output and native evidence must omit ticket and credential values, profile paths, and agent configuration secrets.

Windows acceptance requires an unelevated native host with an ordinary disposable Zoar profile, a second Windows account, a separate logon session, and two actual compatible external MCP clients. Run the native module tests with `go test -v` inside `packaging/windows/mcp-pipe`, then run a packaged G5 session covering explicit pairing and grants, ticket replay, profile and Private Browsing isolation, disconnect, revoke and Emergency Stop. Also verify remote/account/session denial, loss of the parent or helper, expiry and restart, with zero listeners and credentials after shutdown. Keep activation closed until that evidence is complete.
