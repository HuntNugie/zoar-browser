# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

zoar-command-open =
    .aria-label = Open Command Center
    .title = Open Command Center
zoar-command-input =
    .placeholder = Search locally
    .aria-label = Command Center local search
zoar-command-close =
    .aria-label = Close Command Center
    .title = Close Command Center
zoar-command-results =
    .aria-label = Local search results
zoar-command-group-tab = Tabs
zoar-command-group-folder = Folders
zoar-command-group-workspace = Workspaces
zoar-command-group-command = Browser commands
zoar-command-empty = No local results. Try a different search.
zoar-command-stale = This result changed. Choose a current result to continue.
zoar-command-workspace-failed = Zoar could not save the workspace selection. Try again.
zoar-command-action-new-tab = New tab
zoar-command-action-atlas = Open Tab Atlas
zoar-command-action-dock = Open Dynamic Dock
zoar-command-action-radial = Open Radial Tab Switcher
zoar-command-action-settings = Open Settings
zoar-command-action-zoar-settings = Open Zoar Settings
zoar-command-action-downloads = Open Downloads

zoar-atlas-toggle =
    .label = Tab Atlas
    .tooltiptext = Toggle Tab Atlas
zoar-atlas-toggle-with-shortcut =
    .label = Tab Atlas
    .tooltiptext = Toggle Tab Atlas ({ $shortcut })

zoar-atlas-title = Tab Atlas
zoar-atlas-private-title = Private tabs
zoar-atlas-workspace =
    .aria-label = Switch workspace, current workspace is { $name }
zoar-atlas-workspace-menu =
    .aria-label = Workspaces and workspace actions
zoar-atlas-action-menu =
    .aria-label = Actions
zoar-atlas-close =
    .aria-label = Close Tab Atlas
    .title = Close Tab Atlas
zoar-atlas-breadcrumbs =
    .aria-label = Folder path

zoar-atlas-pinned = Pinned
zoar-atlas-folders = Folders
zoar-atlas-tabs = Tabs
zoar-atlas-unassigned = Unassigned tabs in this window
zoar-atlas-empty-workspace = No folders or tabs here yet.
zoar-atlas-empty-folder = This folder is empty in this window.
zoar-atlas-untitled = Untitled tab

zoar-atlas-state-selected = Active
    .title = Active tab
zoar-atlas-state-loaded = Loaded
    .title = Loaded in background
zoar-atlas-state-pending = Pending restore
    .title = Pending restore — click to load
zoar-atlas-state-unloaded = Unloaded
    .title = Unloaded — click to load
zoar-atlas-state-pinned = Pinned
    .title = Pinned
zoar-atlas-state-favorite = Favorite
    .title = Favorite
zoar-atlas-state-busy = Loading
    .title = Loading
zoar-atlas-state-unavailable = Use the tab strip
zoar-atlas-state-metadata-pending = Saving tab details
zoar-atlas-folder-empty = Empty
zoar-atlas-folder-count =
    { $count ->
        [one] { $count } tab
       *[other] { $count } tabs
    }
zoar-atlas-folder-subfolders-only =
    { $folders ->
        [one] { $folders } folder
       *[other] { $folders } folders
    }
zoar-atlas-folder-count-with-subfolders =
    { $folders ->
        [one] { $folders } folder · { $tabs ->
            [one] { $tabs } tab
           *[other] { $tabs } tabs
        }
       *[other] { $folders } folders · { $tabs ->
            [one] { $tabs } tab
           *[other] { $tabs } tabs
        }
    }

zoar-atlas-tab-error = Could not select this tab. It may have closed or moved to another window.
zoar-atlas-workspace-error = Could not switch workspaces. Choose a workspace to try again.

zoar-atlas-new-folder =
    .aria-label = New folder
    .title = New folder
zoar-atlas-card-actions =
    .aria-label = Actions for { $name }
    .title = Actions for { $name }
zoar-atlas-card-actions-generic =
    .aria-label = Tab actions
    .title = Tab actions
zoar-atlas-name = Name
zoar-atlas-cancel = Cancel
zoar-atlas-apply = Apply
zoar-atlas-save-name = Save
zoar-atlas-confirm-delete = Delete
zoar-atlas-confirm-folder = Delete “{ $name }”? Its folders and tabs will move to the parent. Open tabs stay open.
zoar-atlas-confirm-workspace = Delete “{ $name }”? Its folders and tabs will move to Inbox. Open tabs stay open.
zoar-atlas-action-workspace-create = Create workspace
zoar-atlas-action-workspace-rename = Rename workspace
zoar-atlas-action-workspace-delete = Delete workspace
zoar-atlas-action-folder-create = Create folder
zoar-atlas-action-folder-rename = Rename folder
zoar-atlas-action-folder-setIcon = Customize icon
zoar-atlas-action-folder-move = Move folder
zoar-atlas-action-folder-setPosition = Arrange position
zoar-atlas-action-folder-reorder = Reorder folder
zoar-atlas-action-folder-delete = Delete folder
zoar-atlas-action-tab-move = Move tab
zoar-atlas-action-tab-reorder = Reorder tab
zoar-atlas-action-tab-setPosition = Arrange position
zoar-atlas-workspace-root = Workspace root
zoar-atlas-destination-workspace = Destination workspace
zoar-atlas-destination-folder = Destination folder
zoar-atlas-order-position = Place tab
zoar-atlas-order-folder-position = Place folder
zoar-atlas-order-tab = Relative to tab
zoar-atlas-order-folder = Relative to folder
zoar-atlas-spatial-column = Column (1–{ $max })
zoar-atlas-spatial-row = Row (1–{ $max })
zoar-atlas-grip =
    .aria-label = Arrange position for { $name }
    .title = Drag to arrange or press Enter to move with arrow keys
zoar-atlas-grip-generic =
    .aria-label = Arrange card position
    .title = Drag to arrange or press Enter to move with arrow keys
zoar-atlas-before = Before
zoar-atlas-after = After

zoar-atlas-feedback-saved = Changes saved.
zoar-atlas-feedback-native-save = Changes applied. Zoar will save the session details at its next checkpoint.
zoar-atlas-feedback-unchanged = No changes were needed.
zoar-atlas-feedback-partial = Some session details could not be applied. Check the current arrangement before trying again.
zoar-atlas-feedback-graph-partial = The workspace change was saved. Some session details could not be updated yet.
zoar-atlas-feedback-cancelled = Action canceled.
zoar-atlas-feedback-stale = Atlas changed while you were editing. Open the action again to use the latest arrangement.
zoar-atlas-feedback-cycle = A folder cannot be moved into itself or one of its descendants.
zoar-atlas-feedback-inbox = Inbox cannot be deleted.
zoar-atlas-feedback-pending = Zoar is still updating tab details. Try again after they settle.
zoar-atlas-feedback-target = The tab or destination is no longer available for this action.
zoar-atlas-feedback-destination = That destination is outside the allowed workspace.
zoar-atlas-feedback-name = Enter a valid name.
zoar-atlas-feedback-position = Enter a valid row and column within the Atlas bounds.
zoar-atlas-feedback-folder-icon = Enter one emoji, choose an image, or select the default icon.
zoar-atlas-feedback-folder-image = Choose a PNG or JPEG up to 512 × 512 pixels and 1 MB.
zoar-atlas-feedback-folder-icon-limit = Folder icon storage is full. Reset an existing image icon to free space.
zoar-atlas-folder-icon-type = Folder icon
zoar-atlas-folder-icon-default = Default folder icon
zoar-atlas-folder-icon-emoji = Emoji
zoar-atlas-folder-icon-image = Local image
zoar-atlas-folder-icon-file = Choose image…
zoar-atlas-folder-icon-filter = PNG or JPEG images
zoar-atlas-folder-icon-preview = Icon preview
zoar-atlas-feedback-bounds = Drop inside the bounded section to arrange this card.
zoar-atlas-feedback-arrange = Arranging: Row { $row }, Column { $col }. Use arrow keys to move, Enter to save, Escape to cancel.
zoar-atlas-feedback-drop = This item cannot be dropped here. Use the card actions to choose an available destination.
zoar-atlas-feedback-failed = The change could not be applied.

zoar-atlas-new-tab =
    .aria-label = New Tab
    .title = New Tab
zoar-atlas-action-tab-pin = Pin Tab
zoar-atlas-action-tab-unpin = Unpin Tab
zoar-atlas-action-tab-favorite = Add to Favorites
zoar-atlas-action-tab-unfavorite = Remove from Favorites
zoar-atlas-action-tab-close = Close Tab
zoar-atlas-feedback-tab-pinned = Tab pinned.
zoar-atlas-feedback-tab-unpinned = Tab unpinned.
zoar-atlas-feedback-tab-favorited = Tab added to favorites.
zoar-atlas-feedback-tab-unfavorited = Tab removed from favorites.
zoar-atlas-feedback-tab-closed = Tab closed.
zoar-show-native-tabs =
    .label = Show classic tab strip
zoar-enable-atlas-navigation =
    .label = Use Tab Atlas for tab navigation
zoar-open-download-panel =
    .label = Show Downloads Panel
zoar-reopen-tab =
    .label = Reopen Closed Tab
zoar-manage-profiles =
    .label = Manage Browser Profiles
zoar-open-settings =
    .label = Zoar Settings

zoar-dock-open =
    .aria-label = Open Dynamic Dock
    .title = Open Dynamic Dock (Alt+Shift+D)
zoar-dock-title = Dynamic Dock
zoar-dock-toolbar =
    .aria-label = Pinned tabs
zoar-dock-empty = No pinned tabs yet
zoar-dock-manage =
    .aria-label = Manage Pinned Tabs
    .title = Manage Pinned Tabs
zoar-dock-manage-title = Manage Pinned Tabs
zoar-dock-manage-count =
    { $count ->
        [one] { $count } pinned
       *[other] { $count } pinned
    }
zoar-dock-manage-search =
    .placeholder = Search open tabs
    .aria-label = Search open tabs to pin or unpin
zoar-dock-manage-list =
    .aria-label = Open tabs in this window
zoar-dock-manage-empty = No open tabs match your search.
zoar-dock-manage-none = No open tabs available in this window.
zoar-dock-manage-close =
    .aria-label = Close Manage Pinned Tabs
    .title = Close Manage Pinned Tabs
zoar-dock-stale = That tab is no longer available in this window.
zoar-dock-pin-failed = Could not update the pinned state for this tab.

zoar-radial-open =
    .aria-label = Open Radial Tab Switcher
    .title = Open Radial Tab Switcher (Alt+Shift+R)
zoar-radial-title = Radial Tab Switcher
zoar-radial-ring-label =
    .aria-label = Recent open tabs
zoar-radial-list-label =
    .aria-label = All open tabs in this window
zoar-radial-hint = Enter to switch · Esc to cancel
zoar-radial-hint-ctrltab = Release Ctrl to switch · Esc to cancel
zoar-radial-show-all = All open tabs ({ $count })
zoar-radial-hide-all = Hide list ({ $count })
zoar-radial-empty = No open tabs available to switch.
zoar-radial-stale = That tab is no longer open in this window.

zoar-settings-category-title = Zoar
zoar-settings-heading = Zoar Browser
zoar-settings-lead = Configure Zoar navigation surfaces, keyboard shortcuts, appearance, session restoration, and classic navigation recovery.

zoar-settings-general-heading = General
zoar-settings-general-desc = Control the core Zoar browser experience. Advanced engine settings remain available in the sidebar.
zoar-settings-enable-label = Enable Zoar Browser experience
zoar-settings-enable-desc = Activates the Workspace Engine, Flex Island, Tab Atlas, and spatial navigation surfaces. Changes to this master switch take effect after restarting the browser.
zoar-settings-runtime-active = Currently active in this session
zoar-settings-runtime-inactive = Currently inactive in this session (classic browser mode)
zoar-settings-restart-required = Restart the browser for your Zoar enable/disable change to take effect.
zoar-settings-private-notice = You are viewing Zoar Settings from a private window. Saved preferences apply to the browser profile, while private windows continue to keep tab and session data isolated.

zoar-settings-appearance-heading = Appearance & Accessibility
zoar-settings-appearance-desc = Switch between the built-in System, Light, and Dark browser themes without overriding website color schemes.
zoar-settings-theme-system = System
zoar-settings-theme-light = Light
zoar-settings-theme-dark = Dark
zoar-settings-theme-applied = Browser theme updated.
zoar-settings-theme-err = Could not switch the browser theme.
zoar-settings-theme-custom-note = A custom browser theme is currently active. Zoar chrome surfaces stay in compatibility mode until you choose System, Light, or Dark.
zoar-settings-a11y-status-desc = Active operating system and browser accessibility preferences (read-only):
zoar-settings-a11y-motion-reduced = Reduced motion: Active
zoar-settings-a11y-motion-standard = Motion: Standard
zoar-settings-a11y-transparency-solid = Solid surface fallback: Active
zoar-settings-a11y-transparency-glass = Liquid Glass: Enabled
zoar-settings-a11y-contrast-high = High contrast: Active
zoar-settings-a11y-contrast-standard = Contrast: Standard
zoar-settings-a11y-forced-active = Forced colors: Active
zoar-settings-a11y-forced-none = Forced colors: Off
zoar-settings-a11y-dir-rtl = Direction: RTL
zoar-settings-a11y-dir-ltr = Direction: LTR

zoar-settings-navigation-heading = Navigation
zoar-settings-navigation-desc = Turn individual Zoar navigation surfaces on or off immediately. If alternate tab navigation is turned off, the classic tab strip automatically returns.
zoar-settings-nav-flex-island = Black Flex Island
zoar-settings-nav-flex-island-desc = Single-surface #0B0B0D address capsule with permanent Extensions and Tab Atlas icons.
zoar-settings-nav-zero-tab = Zero Tab Interface
zoar-settings-nav-zero-tab-desc = Hide the top tab strip while Tab Atlas and Flex Island are active.
zoar-settings-nav-atlas = Tab Atlas
zoar-settings-nav-atlas-desc = Floating Liquid Glass spatial workspace, folder, and tab organizer.
zoar-settings-nav-command-center = Command Center
zoar-settings-nav-command-center-desc = Local-only quick search across open tabs, folders, workspaces, and browser commands.
zoar-settings-nav-dock = Dynamic Dock
zoar-settings-nav-dock-desc = Compact bottom icon dock for native pinned tabs with Manage Pinned Tabs.
zoar-settings-nav-radial = Radial Tab Switcher
zoar-settings-nav-radial-desc = Default Ctrl+Tab MRU open-tab switcher with release-to-switch and overflow list fallback. Turn off to restore classic Ctrl+Tab.
zoar-settings-dep-zero-tab = Native tab strip stays visible until both Black Flex Island and Tab Atlas are enabled.
zoar-settings-dep-command-center = Command Center requires Black Flex Island to anchor to the address bar.

zoar-settings-shortcuts-heading = Keyboard Shortcuts
zoar-settings-shortcuts-desc = Customize Zoar navigation shortcuts. Ctrl+Tab opens Radial Tab Switcher while active, and standard browser shortcuts (Ctrl+L, Ctrl+K, Ctrl+T, Ctrl+W) are always preserved.
zoar-settings-shortcuts-reset-all = Reset all defaults
zoar-settings-shortcuts-reset-done = Zoar keyboard shortcuts restored to defaults.
zoar-settings-shortcut-atlas = Tab Atlas
zoar-settings-shortcut-atlas-desc = Open or close Tab Atlas while browsing.
zoar-settings-shortcut-commandCenter = Command Center
zoar-settings-shortcut-commandCenter-desc = Open or close local Command Center search.
zoar-settings-shortcut-dock = Dynamic Dock
zoar-settings-shortcut-dock-desc = Open or close the pinned-tab Dynamic Dock.
zoar-settings-shortcut-radial = Radial Tab Switcher
zoar-settings-shortcut-radial-desc = Open Radial Tab Switcher or cycle to the next recent tab.
zoar-settings-shortcut-change = Change
zoar-settings-shortcut-listening = Press keys…
zoar-settings-shortcut-disable = Disable
zoar-settings-shortcut-reset = Reset
zoar-settings-shortcut-disabled = Disabled
zoar-settings-shortcut-prompt = Press a modifier and key combination to assign. Press Escape to cancel or Backspace to disable.
zoar-settings-shortcut-saved = Shortcut updated.
zoar-settings-shortcut-disabled-done = Shortcut disabled. Mouse access remains available.
zoar-settings-shortcut-cancelled = Shortcut capture canceled.
zoar-settings-shortcut-err-modifier = Include Ctrl/Cmd or Alt with a supported key. Bare keys and Shift-only keys are not allowed.
zoar-settings-shortcut-err-key = That key is not supported for Zoar shortcuts. Choose a letter, digit, Space, navigation key, or F1–F12 with a modifier.
zoar-settings-shortcut-err-invalid = That key combination is not valid. Try a different shortcut.
zoar-settings-shortcut-err-native = That shortcut is reserved by the browser or the operating system and cannot be overridden.
zoar-settings-shortcut-err-duplicate = That shortcut is already assigned to another Zoar navigation action.
zoar-settings-shortcuts-limitations = Note: Zoar validates against known browser and OS shortcuts plus open window keysets. Desktop-environment hotkeys and third-party extension shortcuts may not be automatically detectable.

zoar-settings-session-heading = Tabs & Session
zoar-settings-session-desc = Native SessionStore controls how tabs and pinned tabs restore after browser restart.
zoar-settings-session-restore-prev = Open previous windows and tabs
zoar-settings-session-restore-prev-desc = Restores your previous session, workspaces, and folders on startup (browser.startup.page).
zoar-settings-session-on-demand = Don’t load restored tabs until selected
zoar-settings-session-on-demand-desc = Keeps restored ordinary tabs unloaded until you explicitly select them (browser.sessionstore.restore_on_demand).
zoar-settings-session-pinned-on-demand = Restore pinned tabs on demand
zoar-settings-session-pinned-on-demand-desc = Defers loading restored pinned tabs on browser restart until you explicitly select them (browser.sessionstore.restore_pinned_tabs_on_demand). By default pinned tabs restore at startup; pinned identity and workspace membership are always preserved.
zoar-settings-session-restart-note = Pinned tab on-demand restoration preference updated. It takes effect on the next browser restart.

zoar-settings-recovery-heading = Recovery & Classic Fallback
zoar-settings-recovery-desc = Safely recover the classic tab strip or reset Zoar preferences without deleting any open tabs, workspaces, folders, favorites, history, or cookies.
zoar-settings-recovery-native = Restore classic tab strip
zoar-settings-recovery-native-done = Classic tab strip and toolbar restored. All tabs, workspaces, folders, and favorites were preserved.
zoar-settings-recovery-defaults = Re-enable Zoar navigation defaults
zoar-settings-recovery-defaults-done = Zoar navigation defaults restored.
zoar-settings-recovery-shortcuts = Reset Zoar shortcuts
zoar-settings-recovery-theme = Reset appearance to System theme
zoar-settings-recovery-theme-done = Browser appearance reset to System theme.

zoar-settings-err-locked = This preference is locked by policy and cannot be changed.

# M4-04-R1 — Zoar Focus Settings (Pure Focus)
zoar-focus-page-title = Settings — Zoar Browser
zoar-focus-open-dedicated = Open Zoar Focus Settings
zoar-focus-overview-title = Settings.
zoar-focus-overview-tagline = Pure Focus
zoar-focus-search-input =
    .placeholder = Find a setting...
    .aria-label = Find a setting
zoar-focus-search-clear =
    .aria-label = Clear search
    .title = Clear search
zoar-focus-search-empty = No matching settings found. Try another term.
zoar-focus-categories-nav =
    .aria-label = Settings categories
zoar-focus-detail-nav =
    .aria-label = Settings navigation
zoar-focus-back-settings = Settings
zoar-focus-advanced-firefox = Advanced browser settings

zoar-focus-cat-general = General
zoar-focus-cat-general-desc = Core browser experience
zoar-focus-cat-appearance = Appearance
zoar-focus-cat-appearance-desc = Theme and accessibility
zoar-focus-cat-navigation = Navigation
zoar-focus-cat-navigation-desc = Browser navigation experience
zoar-focus-cat-shortcuts = Shortcuts
zoar-focus-cat-shortcuts-desc = Keyboard customization
zoar-focus-cat-tabs-session = Tabs & Session
zoar-focus-cat-tabs-session-desc = Tab restoration and session behavior
zoar-focus-cat-recovery = Recovery
zoar-focus-cat-recovery-desc = Classic navigation fallback

zoar-focus-appearance-theme-title = Browser theme
zoar-focus-appearance-a11y-title = System accessibility
zoar-focus-a11y-label-motion = Motion
zoar-focus-a11y-label-transparency = Transparency
zoar-focus-a11y-label-contrast = Contrast
zoar-focus-a11y-label-forced = Forced colors
zoar-focus-a11y-label-direction = Layout direction
zoar-focus-a11y-val-reduced = Reduced
zoar-focus-a11y-val-standard = Standard
zoar-focus-a11y-val-solid = Solid fallback
zoar-focus-a11y-val-glass = Liquid Glass
zoar-focus-a11y-val-active = Active
zoar-focus-a11y-val-off = Off
zoar-focus-a11y-val-rtl = RTL
zoar-focus-a11y-val-ltr = LTR
zoar-focus-appearance-details-summary = How appearance & accessibility work
zoar-focus-appearance-details-body = Zoar switches the built-in System, Light, and Dark browser themes without overriding website color schemes. Reduced motion, reduced transparency, high contrast, and forced colors are managed by your operating system and reflected here read-only.

zoar-focus-shortcut-edit = Edit
zoar-focus-shortcut-done = Done
zoar-focus-shortcut-search-atlas = Tab Atlas shortcut
zoar-focus-shortcut-search-commandCenter = Command Center shortcut
zoar-focus-shortcut-search-dock = Dynamic Dock shortcut
zoar-focus-shortcut-search-radial = Radial Tab Switcher shortcut
zoar-focus-shortcuts-details-summary = Preserved browser shortcuts & conflict detection limits

zoar-focus-session-details-summary = About eager vs. on-demand restoration
zoar-focus-session-details-body = With on-demand restoration enabled, tabs remain unloaded in memory after restart until you explicitly select them. Pinned tabs restore eagerly by default unless you enable “Restore pinned tabs on demand”. Pinned identity, workspaces, and folders are always preserved.

zoar-focus-recovery-native-desc = Return immediately to the classic tab strip and toolbar. All open tabs, pinned tabs, workspaces, folders, favorites, history, and cookies stay intact.
zoar-focus-recovery-native-btn = Restore classic
zoar-focus-recovery-defaults-desc = Re-enable default Zoar navigation surfaces (Flex Island, Zero Tab Interface, Tab Atlas, Command Center, Dynamic Dock, and Radial Tab Switcher).
zoar-focus-recovery-defaults-btn = Re-enable defaults
zoar-focus-recovery-shortcuts-desc = Restore Tab Atlas, Command Center, Dynamic Dock, and Radial Tab Switcher shortcuts to defaults.
zoar-focus-recovery-theme-desc = Switch browser appearance back to the default System theme.

# M5-02 Minimal Native Pairing Dialog & Local MCP Bridge (Connection Only)
zoar-mcp-pairing-title = Connect an agent.
zoar-mcp-pairing-client-label = Requested client (claimed)
zoar-mcp-pairing-access-label = Access
zoar-mcp-pairing-access-value = Connection only
zoar-mcp-pairing-env-label = Environment
zoar-mcp-pairing-env-value = Verified isolated test profile
zoar-mcp-pairing-explain = This agent cannot access your tabs, website content, or browsing history.
zoar-mcp-pairing-unified-explain = Choose “Connect & Allow” to connect and share only the selected read-only workspace metadata, or “Connect only” with zero tab access. Page content, cookies, history, and Private Browsing are never shared.
zoar-mcp-pairing-cancel = Cancel
zoar-mcp-pairing-connect = Connect
zoar-mcp-pairing-connect-only = Connect only
zoar-mcp-pairing-connect-allow = Connect & Allow

zoar-mcp-bridge-heading = Local MCP Bridge
zoar-mcp-bridge-enable-label = Enable local MCP Bridge (session only)
zoar-mcp-bridge-enable-desc = Starts a local connection in this browser session. Each agent needs your approval to connect and a separate grant to read selected metadata.
zoar-mcp-bridge-status-disabled = Disabled — no local IPC listener active.
zoar-mcp-bridge-status-listening = Listening locally (pairing window closed).
zoar-mcp-bridge-status-pairing-open = Pairing window open (60s) — waiting for one local client.
zoar-mcp-bridge-status-pending = Awaiting pairing confirmation in browser chrome.
zoar-mcp-bridge-status-connected = Connected ({ $count ->
    [one] 1 agent
   *[other] { $count } agents
} — Connection only).
zoar-mcp-bridge-status-connected-metadata = Connected ({ $count ->
    [one] 1 agent
   *[other] { $count } agents
} — Read-only metadata active).
zoar-mcp-bridge-status-connected-research = Connected ({ $count ->
    [one] 1 agent
   *[other] { $count } agents
} — Research & page reading active).
zoar-mcp-bridge-private-blocked = Unavailable in Private Browsing windows.
zoar-mcp-bridge-master-disabled = Unavailable while Zoar Browser experience is inactive in this session.
zoar-mcp-bridge-ineligible-profile = The local MCP Bridge requires a supported Zoar installation and profile.
zoar-mcp-bridge-windows-pending = Windows local MCP Bridge is currently disabled pending native Windows security validation.
zoar-mcp-bridge-unsupported-platform = The local MCP Bridge is unavailable on this platform.
zoar-mcp-bridge-pair-label = Connect an agent
zoar-mcp-bridge-pair-desc = Opens a 60-second single-use pairing window in this window only. Pairing credentials are managed internally — no ticket copying or client restarts needed.
zoar-mcp-bridge-pair-btn = Connect
zoar-mcp-bridge-copy-config = Copy generic stdio config
zoar-mcp-bridge-config-copied = Static MCP configuration copied (no secrets included). Add it once to your local stdio MCP client, then click Connect.
zoar-mcp-bridge-cancel-pair-btn = Cancel
zoar-mcp-bridge-retry-btn = Retry

# M6-02 Simplified Connect -> Approve -> Connected Onboarding & Client Setup
zoar-mcp-flow-step-1 = 1. Connect
zoar-mcp-flow-step-2 = 2. Approve
zoar-mcp-flow-step-3 = 3. Connected
zoar-mcp-clients-heading = MCP Clients
zoar-mcp-clients-desc = Configure your local MCP client once without manual JSON editing. Existing client servers are preserved.
zoar-mcp-client-status-configured = Configured
zoar-mcp-client-status-update = Update available
zoar-mcp-client-status-not-configured = Not configured
zoar-mcp-client-status-manual = Manual setup
zoar-mcp-client-status-error = Invalid config
zoar-mcp-client-btn-configure = Configure
zoar-mcp-client-btn-update = Update
zoar-mcp-client-btn-remove = Remove
zoar-mcp-client-btn-copy-cmd = Copy command
zoar-mcp-client-generic-name = Generic local stdio client
zoar-mcp-client-generic-desc = Static, secret-free JSON config for any MCP stdio client.
zoar-mcp-client-configured-done = Configured { $client }. { $guidance }
zoar-mcp-client-removed-done = Removed Zoar from { $client }. Other MCP servers were preserved.
zoar-mcp-client-cmd-copied = Command copied. { $guidance }
zoar-mcp-client-config-failed = Could not update { $client }: { $reason }
zoar-mcp-client-reload-antigravity = If Antigravity is already open, click Refresh in MCP Servers (or start a new session).
zoar-mcp-client-reload-claude = Restart Claude Desktop if it is currently running so it loads Zoar.
zoar-mcp-client-reload-cursor = Reload MCP servers in Cursor Settings or restart Cursor if it is running.
zoar-mcp-client-reload-codex = Run the copied command once in your terminal, then start a Codex session.
zoar-mcp-bridge-disconnect = Disconnect
zoar-mcp-bridge-revoke-all = Revoke all
zoar-mcp-bridge-agent-scope = Connection only

# M5-03 Minimal Native Metadata Permission Dialog & Grant Controls
zoar-mcp-perm-title = Allow browser context.
zoar-mcp-perm-agent-label = Authenticated agent
zoar-mcp-perm-caps-label = Read-only capabilities
zoar-mcp-perm-cap-workspaces = Read authorized workspace metadata
zoar-mcp-perm-cap-folders = Read authorized folder metadata
zoar-mcp-perm-cap-tabs = Read authorized tab metadata (sanitized origin & title)
zoar-mcp-perm-research-label = Research & Page Understanding (optional)
zoar-mcp-perm-research-preset = Enable Research mode (search, research tabs, page reading & screenshots)
zoar-mcp-perm-cap-web-search = Search the web via approved search provider
zoar-mcp-perm-cap-tabs-manage = Open, switch, and close authorized research tabs
zoar-mcp-perm-cap-page-read = Read visible text, search, extract links/data, scroll & wait on authorized pages
zoar-mcp-perm-cap-page-screenshot = Capture visible viewport screenshots of authorized pages
zoar-mcp-perm-scope-label = Workspaces in this window
zoar-mcp-perm-tabs-limit = Limit to specific tabs (optional)
zoar-mcp-perm-duration-label = Permission duration
zoar-mcp-perm-dur-1m = 1 minute
zoar-mcp-perm-dur-5m = 5 minutes (Recommended)
zoar-mcp-perm-dur-15m = 15 minutes
zoar-mcp-perm-explain = Read-only metadata only. This agent cannot read page content, cookies, history, Private Browsing, or change tabs. New tabs and origin changes are excluded automatically.
zoar-mcp-perm-deny = Deny
zoar-mcp-perm-allow = Allow access
zoar-mcp-bridge-allow-context = Allow context
zoar-mcp-bridge-revoke-metadata = Revoke access
zoar-mcp-bridge-agent-metadata-active = Read-only metadata ({ $workspaces ->
    [one] 1 workspace
   *[other] { $workspaces } workspaces
}, { $tabs ->
    [one] 1 tab
   *[other] { $tabs } tabs
})
zoar-mcp-bridge-agent-research-active = Research & page understanding ({ $workspaces ->
    [one] 1 workspace
   *[other] { $workspaces } workspaces
}, { $tabs ->
    [one] 1 tab
   *[other] { $tabs } tabs
})

# M5-04 Dedicated AI & Agents Focus Settings, Activity Audit & Emergency Stop
zoar-focus-cat-ai-agents = AI & Agents
zoar-focus-cat-ai-agents-desc = Local MCP bridge, permissions, activity, and emergency stop

zoar-agents-emergency-stop-label = Emergency Stop
zoar-agents-emergency-stop-desc = Immediately invalidates all credentials and metadata grants, cancels pending prompts and in-flight requests, closes the local IPC listener, and disables automatic reconnect.
zoar-agents-emergency-stop-btn = Emergency Stop
zoar-agents-emergency-stop-done = Emergency Stop executed. All agent grants and credentials were invalidated, active IPC connections were closed, and the bridge is disabled. Data already delivered before revocation cannot be remotely retracted.
zoar-agents-revoke-honesty-note = Revoking or stopping immediately blocks future and in-flight requests. Data already delivered to an external client before revocation cannot be remotely retracted.

zoar-agents-section-bridge = Local MCP Bridge
zoar-agents-section-connected = Connected Agents & Permissions
zoar-agents-empty = No agents are currently connected in this session.
zoar-agents-claimed-badge = Client-claimed
zoar-agents-expires-in = Session expires in { $time }
zoar-agents-meta-expires-in = Metadata access expires in { $time }
zoar-agents-cap-workspaces = Workspaces
zoar-agents-cap-folders = Folders
zoar-agents-cap-tabs = Tabs
zoar-agents-cap-web-search = Web Search
zoar-agents-cap-tabs-manage = Research Tabs
zoar-agents-cap-page-read = Page Read
zoar-agents-cap-page-screenshot = Screenshots
zoar-agents-pair-countdown = Pairing window open ({ $seconds }s remaining) — waiting for one local client.
zoar-agents-status-stopped = Stopped by Emergency Stop — bridge disabled, no automatic reconnect.

zoar-agents-activity-heading = Local Activity Log
zoar-agents-activity-privacy = Session-only in memory (max { $max } entries). Redacted by design: never stores credentials, raw tool payloads, URLs, tab titles, workspace names, or page content.
zoar-agents-activity-count = { $count } / { $max } entries
zoar-agents-activity-clear = Clear log
zoar-agents-activity-empty = No agent activity recorded in this session yet.

zoar-agents-outcome-allowed = Allowed
zoar-agents-outcome-denied = Denied
zoar-agents-outcome-expired = Expired
zoar-agents-outcome-revoked = Revoked
zoar-agents-outcome-stopped = Stopped

zoar-agents-action-bridge-enabled = Bridge enabled
zoar-agents-action-bridge-disabled = Bridge disabled
zoar-agents-action-bridge-emergency-stop = Emergency Stop
zoar-agents-action-pairing-window-opened = Pairing window opened
zoar-agents-action-pairing-window-closed = Pairing window closed
zoar-agents-action-pairing-approved = Agent paired
zoar-agents-action-pairing-denied = Pairing denied
zoar-agents-action-pairing-expired = Pairing expired
zoar-agents-action-pairing-stopped = Pairing stopped
zoar-agents-action-permission-granted = Metadata access granted
zoar-agents-action-permission-denied = Metadata access denied
zoar-agents-action-permission-expired = Metadata access expired
zoar-agents-action-permission-revoked = Metadata access revoked
zoar-agents-action-agent-disconnected = Agent disconnected
zoar-agents-action-agent-revoked-all = All agents revoked
zoar-agents-action-tool-zoar-status = Tool: zoar_status
zoar-agents-action-tool-workspace-list = Tool: workspace_list
zoar-agents-action-tool-folder-list = Tool: folder_list
zoar-agents-action-tool-tab-list = Tool: tab_list
zoar-agents-action-tool-tab-get = Tool: tab_get
zoar-agents-action-tool-web-search = Tool: web_search
zoar-agents-action-tool-tab-open = Tool: tab_open
zoar-agents-action-tool-tab-switch = Tool: tab_switch
zoar-agents-action-tool-tab-close = Tool: tab_close
zoar-agents-action-tool-page-read = Tool: page_read
zoar-agents-action-tool-page-search = Tool: page_search
zoar-agents-action-tool-page-links = Tool: page_links
zoar-agents-action-tool-page-screenshot = Tool: page_screenshot
zoar-agents-action-tool-page-extract = Tool: page_extract
zoar-agents-action-tool-page-scroll = Tool: page_scroll
zoar-agents-action-tool-page-wait = Tool: page_wait
zoar-agents-action-ipc-rejected = Request rejected

zoar-settings-clock-sound-label = Focus Clock sounds
zoar-settings-clock-sound-desc = Play calm local audio cues for alarms, completed timers, and Pomodoro transitions while honoring system audio settings.


