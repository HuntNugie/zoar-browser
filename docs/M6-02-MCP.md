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
