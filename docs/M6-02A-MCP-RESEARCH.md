# Zoar Browser — M6-02A: MCP Research & Page Understanding

## 1. Overview & Architecture

M6-02A expands Zoar Browser's authenticated local MCP bridge from 5 read-only metadata tools to **16 functional real-browser tools** supporting real multi-source web research and page understanding across Linux x86-64 and Windows x86-64.

All tools operate strictly through the transport-independent local MCP core (`TransportAdapter` -> `IpcFraming` -> `ExecutionPolicy` -> `ZoarPermissionGateway` -> `ResearchService` + `ZoarMcpPage` JSWindowActor).

- **Local-first, remote-ready:** Only local transports (`unix` on Linux, `win32-named-pipe` on Windows) are enabled in V1. `streamable-http` remains explicitly disabled in `ExecutionPolicy.sys.mjs`.
- **Zero mock or simulated results:** All 11 new research and page-understanding tools execute real browser operations in Gecko. Calling them against the M5-01 mock sidecar fails closed with `BRIDGE_DISABLED`.
- **No Browser Interaction / Automation scope:** Clicking, typing, form filling, DOM mutation, arbitrary JavaScript execution (`eval`), cookie/storage extraction, and Private Browsing access remain strictly excluded and forbidden.

---

## 2. Controlled Internal QA Windows MCP Activation

- **Public / raw build default:** `src/browser/components/zoar/zoar.js` keeps `pref("zoar.mcp.windows.enabled", false);`. Public builds remain fail-closed (`windows_mcp_disabled_pending_validation`) until full native Windows UAT sign-off.
- **Controlled internal QA Windows builds:** The Windows QA workflow passes `--windows-mcp-qa` to `scripts/package_native.py`, which bundles the companion and sets the Windows MCP preference default to `true`. The resulting manifest has `classification: "qa"`. The separate release candidate packaging path locks that preference to `false` and omits the companion from its payload.
- **Default-off at startup:** Even in QA Windows builds, the MCP bridge remains **disabled by default at startup** (`enabled = false`, zero named-pipe listener, zero `endpoint.json`) until the user explicitly clicks **Enable** or **Connect** in `about:zoar-settings#ai-agents`.

---

## 3. Complete 16-Tool MCP Contract Reference

All input schemas enforce `z.strictObject()` (unexpected keys and unsafe schemes fail closed). Every content-returning tool tags output with `untrustedContent: true` and source provenance (`url`, `origin`, `capturedAt`/`fetchedAt`).

### A. Existing P0 Read-Only Metadata Tools (5)

| # | Tool | Required Capability | Input Schema | Output Summary |
|---|---|---|---|---|
| 1 | `zoar_status` | `connection` (paired) | `{}` | Bridge connection status, `accessLevel` (`connection-only` \| `read-only-metadata` \| `research`), `authorizedCapabilities`, `supportedCapabilities` |
| 2 | `workspace_list` | `metadata.workspaces.read` | `{ limit?: 1..50, cursor? }` | Authorized workspaces, scoped counts, `nextCursor` |
| 3 | `folder_list` | `metadata.folders.read` | `{ workspaceId, parentFolderId?, includeEmpty?, limit?: 1..100, cursor? }` | Authorized root, nested, and empty folders |
| 4 | `tab_list` | `metadata.tabs.read` | `{ workspaceId?, folderId?, pinned?, residency?, limit?: 1..50, cursor? }` | Authorized tabs with origin-only sanitized URLs (zero lazy wakeups) |
| 5 | `tab_get` | `metadata.tabs.read` | `{ tabId }` | Single authorized tab metadata (non-oracle `NOT_FOUND` outside scope) |

### B. Research & Navigation Tools (4)

| # | Tool | Required Capability | Input Schema | Output Summary |
|---|---|---|---|---|
| 6 | `web_search` | `research.web_search` | `{ query: 1..300, limit?: 1..10, safeSearch?: "strict"\|"moderate" }` | Credential-free parent-process search via approved provider (`html.duckduckgo.com` default); ranked `{ rank, title, url, origin, snippet }`, `untrustedContent: true` |
| 7 | `tab_open` | `research.tabs.manage` | `{ url: http/https, workspaceId?, active?, waitForLoad? }` | Opens a real `NullPrincipal` tab in an authorized workspace (max 10 agent-opened tabs/grant), re-validates post-redirect URL, binds into grant scope |
| 8 | `tab_switch` | `research.tabs.manage` | `{ tabId }` | Switches workspace and activates an authorized tab |
| 9 | `tab_close` | `research.tabs.manage` | `{ tabId }` | Closes an authorized non-pinned tab (refuses private, unauthorized, pinned, or last remaining browser tab) |

### C. Page Understanding Tools (5)

| # | Tool | Required Capability | Input Schema | Output Summary |
|---|---|---|---|---|
| 10 | `page_read` | `research.page.read` | `{ tabId, maxChars?: 200..24000, includeHeadings? }` | Bounded visible page text, excerpt, language, headings, provenance (`untrustedContent: true`); excludes form values & hidden elements |
| 11 | `page_search` | `research.page.read` | `{ tabId, query: 1..200, caseSensitive?, maxMatches?: 1..25 }` | Bounded visible-text match indices & context snippets |
| 12 | `page_links` | `research.page.read` | `{ tabId, filter?: 0..120, sameOriginOnly?, limit?: 1..50 }` | Sanitized visible `http:`/`https:` links (strips credentials/fragments; drops `javascript:`/`file:`/private hosts) |
| 13 | `page_screenshot` | `research.page.screenshot` | `{ tabId, quality?: 30..85, maxWidth?: 320..1280 }` | Real Gecko `WindowGlobalParent.drawSnapshot()` JPEG viewport screenshot (adaptive compression <= 54 KiB base64 inside 64 KiB IPC frame); returned as MCP `image` content block + JSON provenance |
| 14 | `page_extract` | `research.page.read` | `{ tabId, mode?: "all"\|"meta"\|"headings"\|"tables"\|"lists"\|"jsonld", maxItems?: 1..30 }` | Bounded page metadata, headings, tables, lists, and JSON-LD summaries |

### D. Dynamic Content Tools (2)

| # | Tool | Required Capability | Input Schema | Output Summary |
|---|---|---|---|---|
| 15 | `page_scroll` | `research.page.read` | `{ tabId, direction?: "down"\|"up"\|"top"\|"bottom", amountPx?: 50..4000 }` | Scrolls authorized viewport without mutating DOM; returns scroll coordinates & bounds |
| 16 | `page_wait` | `research.page.read` | `{ tabId, condition?: "load"\|"text"\|"idle", text?, timeoutMs?: 200..15000 }` | Waits bounded time for document load, visible text appearance, or DOM settle |

---

## 4. Permission, Privacy & Security Guarantees

1. **Zero-friction Research Scope:** Both the unified Pairing Dialog (`#zoar-mcp-pairing-research-toggle`) and Permission Dialog (`#zoar-mcp-perm-research-toggle`) provide a single **Research mode** toggle alongside granular checkboxes (`Web search`, `Research tabs`, `Page reading`, `Screenshots`). Selected permissions last for the connection. Newly requested capabilities require explicit approval.
2. **Process-Boundary Content Isolation:** `ZoarMcpPage` JSWindowActor registers strictly with `allFrames: false, matches: ["http://*/*", "https://*/*"]`. Gecko prevents it from instantiating on `about:`, `chrome:`, `resource:`, `file:`, `moz-extension:`, `data:`, `javascript:`, or cross-origin iframes.
3. **Sensitive Data & Prompt-Injection Hygiene:**
   - `<input>`, `<textarea>`, `<select>`, `[contenteditable]`, `autocomplete="cc-*"`, and password fields are completely skipped by `ZoarMcpPageActorChild`.
   - Invisible/hidden elements (`hidden`, `aria-hidden="true"`, `display:none`, `visibility:hidden`, `opacity:0`, `font-size:0`, `1x1` clipped traps) are excluded.
   - `web_search` uses `credentials: "omit"` and `referrerPolicy: "no-referrer"` and never attempts to bypass anti-bot/CAPTCHA challenges.
   - Loopback and RFC1918/link-local hosts (`127.0.0.1`, `localhost`, `169.254.169.254`, `10.0.0.0/8`, `192.168.0.0/16`, `[::1]`) fail closed on ordinary profiles.
4. **Redacted Audit Log & Instant Emergency Stop:** Local Activity Log records only tool names (`tool.web_search`, `tool.page_read`, etc.) and outcomes (`allowed`/`denied`/`revoked`/`stopped`) — never search queries, URLs, page text, or screenshots. Emergency Stop immediately cancels in-flight fetches/waits, revokes all grants & credentials, closes IPC listeners, and prevents silent reconnect.

---

## 5. Remaining Windows Security & Actual GUI Client UAT Scenarios

The following scenarios cannot be fully exercised on a headless GitHub-hosted Windows runner and must be verified on a real desktop Windows 10/11 machine during final manual UAT:

1. **Real UAC-enabled Standard User Session (`EnableLUA=1`):** Verify `zoar-mcp-pipe.exe` accepts an ordinary desktop user session and rejects an explicitly UAC-elevated ("Run as Administrator") terminal running a sidecar against the same user's named pipe.
2. **Multi-Session / Fast User Switching Isolation:** Verify a second interactive Windows user account (distinct SID and Logon Session) receives `ERROR_ACCESS_DENIED` when attempting to open the named pipe.
3. **Real GUI External MCP Clients:** Validate live end-to-end onboarding and multi-source research with actual desktop GUI clients (Antigravity, Claude Desktop, Cursor, Codex CLI) on both Ubuntu GNOME Wayland and Windows 11.
4. **Live Public DuckDuckGo Search & CAPTCHA Honesty:** Verify live `web_search` over public internet returns real ranked results (and if rate-limited/challenged, surfaces a clean `BUSY` error without stalling or bypassing).

---

## 6. Known Limitations

- **IPC Frame Cap (64 KiB):** `page_screenshot` uses adaptive JPEG compression to stay safely inside the strict 64 KiB pre-allocation DoS frame bound. Ultra-detailed full-page captures are intentionally out of scope; screenshots cover the visible viewport at up to 1280px width.
- **Top-Level Frame Only:** `ZoarMcpPage` runs with `allFrames: false`; cross-origin iframes are intentionally excluded to respect site isolation.
- **Unloaded Tabs:** Reading an unloaded/pending tab returns `TARGET_STALE` rather than silently waking it up; the agent must explicitly call `tab_switch` if loading is intended.
- **Public Windows Release Gate:** `zoar.mcp.windows.enabled` remains `false` in `zoar.js` for non-QA builds until final Product Owner sign-off after manual Windows UAT.

---

## 7. Final Consolidated Product Owner UAT Checklist (M6-01 through M6-02A)

### A. Branding, Packaging & Visual Polish (Linux & Windows)
- [ ] Official colored Hidden Path logo (`#403858` / `#A99CD0`) appears consistently in installer, desktop/Start Menu shortcut, taskbar/dock, window icons, `about:zoar-settings`, New Tab, and Private Browsing (zero inherited Firefox taskbar icon or fox/shield artwork).
- [ ] Fresh install and in-place upgrade preserve user profiles, workspaces, folders, and preferences without error.
- [ ] Zero Tab Interface, centered Flex Island, Soft Aurora Wave loading glow, Focus Clock alignment + audible alarms + popup stability, Tab Atlas (`Alt+Shift+A` + workspace input stability + mouse movement stability), and Radial Tab Switcher (`Ctrl+Tab`) all work smoothly in light and dark themes.
- [ ] Zoar Setup Liquid Aurora intro & installer work smoothly in normal motion and reduced motion.

### B. Simplified MCP Onboarding & Local Security (Linux & Windows QA Build)
- [ ] Fresh launch has MCP bridge **OFF by default** (zero listeners, zero `endpoint.json`).
- [ ] On Windows QA installer, `about:zoar-settings#ai-agents` shows MCP available **without editing `about:config`**, while remaining OFF until explicit click.
- [ ] Clicking **Configure** on Antigravity merges `zoar` into `mcp_config.json` non-destructively (existing servers intact, zero pairing tickets/secrets in JSON).
- [ ] Click **Connect** and leave the settings page open. After more than a minute, ask the client to check Zoar status and wait for the unified approval dialog. Choose **Connect & Allow** with **Enable Research mode** selected to grant the chosen Research scope. Verify **Cancel** also ends a pending request.
- [ ] Disconnecting an agent from Settings revokes access immediately; re-connecting the same already-running client works without restarting the sidecar.
- [ ] Opening a Private Browsing window blocks MCP dialogs and never exposes private tabs.
- [ ] Clicking **Emergency Stop** immediately terminates active grants, credentials, and IPC listeners with zero silent reconnect.

### C. 16-Tool Real Multi-Source Research & Page Understanding
- [ ] External MCP client discovers all **16** tools (`zoar_status`, `workspace_list`, `folder_list`, `tab_list`, `tab_get`, `web_search`, `tab_open`, `tab_switch`, `tab_close`, `page_read`, `page_search`, `page_links`, `page_screenshot`, `page_extract`, `page_scroll`, `page_wait`).
- [ ] Agent performs a real multi-source research task: `web_search` -> opens 2+ sources via `tab_open` -> waits for dynamic content via `page_wait` -> reads & searches text via `page_read` / `page_search` -> extracts links & tables via `page_links` / `page_extract` -> scrolls via `page_scroll` -> captures real viewport screenshot via `page_screenshot` -> switches & closes research tabs via `tab_switch` / `tab_close`.
- [ ] Sensitive form fields (passwords, credit cards) and hidden elements are never returned in page text; `about:`, `chrome:`, `file://`, and loopback/LAN URLs are blocked.
- [ ] Local Activity Log records tool calls with zero leaked queries, URLs, page content, or credentials.
