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
zoar-command-workspace-failed = Firefox could not save the workspace selection. Try again.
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

zoar-atlas-title = Tab Atlas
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
zoar-atlas-confirm-folder = Delete “{ $name }”? Its folders and tabs will move to the parent. Firefox tabs stay open.
zoar-atlas-confirm-workspace = Delete “{ $name }”? Its folders and tabs will move to Inbox. Firefox tabs stay open.
zoar-atlas-action-workspace-create = Create workspace
zoar-atlas-action-workspace-rename = Rename workspace
zoar-atlas-action-workspace-delete = Delete workspace
zoar-atlas-action-folder-create = Create folder
zoar-atlas-action-folder-rename = Rename folder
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
zoar-atlas-feedback-native-save = Changes applied. Firefox will save the session details at its next checkpoint.
zoar-atlas-feedback-unchanged = No changes were needed.
zoar-atlas-feedback-partial = Some session details could not be applied. Check the current arrangement before trying again.
zoar-atlas-feedback-graph-partial = The workspace change was saved. Some session details could not be updated yet.
zoar-atlas-feedback-cancelled = Action canceled.
zoar-atlas-feedback-stale = Atlas changed while you were editing. Open the action again to use the latest arrangement.
zoar-atlas-feedback-cycle = A folder cannot be moved into itself or one of its descendants.
zoar-atlas-feedback-inbox = Inbox cannot be deleted.
zoar-atlas-feedback-pending = Firefox is still updating tab details. Try again after they settle.
zoar-atlas-feedback-target = The tab or destination is no longer available for this action.
zoar-atlas-feedback-destination = That destination is outside the allowed workspace.
zoar-atlas-feedback-name = Enter a valid name.
zoar-atlas-feedback-position = Enter a valid row and column within the Atlas bounds.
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
    .label = Show Firefox tab strip
zoar-enable-atlas-navigation =
    .label = Use Tab Atlas for tab navigation
zoar-open-download-panel =
    .label = Show Downloads Panel
zoar-reopen-tab =
    .label = Reopen Closed Tab
zoar-manage-profiles =
    .label = Manage Firefox Profiles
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
zoar-radial-show-all = All open tabs ({ $count })
zoar-radial-hide-all = Hide list ({ $count })
zoar-radial-empty = No open tabs available to switch.
zoar-radial-stale = That tab is no longer open in this window.

zoar-settings-category-title = Zoar
zoar-settings-heading = Zoar Browser
zoar-settings-lead = Configure Zoar navigation surfaces, keyboard shortcuts, appearance, session restoration, and native Firefox recovery.

zoar-settings-general-heading = General
zoar-settings-general-desc = Control the core Zoar browser experience. Native Firefox settings remain available in the sidebar.
zoar-settings-enable-label = Enable Zoar Browser experience
zoar-settings-enable-desc = Activates the Workspace Engine, Flex Island, Tab Atlas, and spatial navigation surfaces. Changes to this master switch take effect after restarting the browser.
zoar-settings-runtime-active = Currently active in this session
zoar-settings-runtime-inactive = Currently inactive in this session (native Firefox mode)
zoar-settings-restart-required = Restart the browser for your Zoar enable/disable change to take effect.
zoar-settings-private-notice = You are viewing Zoar Settings from a private window. Saved preferences apply to the browser profile, while private windows continue to keep tab and session data isolated.

zoar-settings-appearance-heading = Appearance & Accessibility
zoar-settings-appearance-desc = Switch between Firefox’s native System, Light, and Dark browser themes without overriding website color schemes.
zoar-settings-theme-system = System
zoar-settings-theme-light = Light
zoar-settings-theme-dark = Dark
zoar-settings-theme-applied = Browser theme updated.
zoar-settings-theme-err = Could not switch the browser theme.
zoar-settings-theme-custom-note = A custom browser theme is currently active. Zoar chrome surfaces stay in native Firefox compatibility mode until you choose System, Light, or Dark.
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
zoar-settings-navigation-desc = Turn individual Zoar navigation surfaces on or off immediately. If alternate tab navigation is turned off, the native Firefox tab strip automatically returns.
zoar-settings-nav-flex-island = Black Flex Island
zoar-settings-nav-flex-island-desc = Single-surface #0B0B0D address capsule with permanent Extensions and Tab Atlas icons.
zoar-settings-nav-zero-tab = Zero Tab Interface
zoar-settings-nav-zero-tab-desc = Hide the top Firefox tab strip while Tab Atlas and Flex Island are active.
zoar-settings-nav-atlas = Tab Atlas
zoar-settings-nav-atlas-desc = Floating Liquid Glass spatial workspace, folder, and tab organizer.
zoar-settings-nav-command-center = Command Center
zoar-settings-nav-command-center-desc = Local-only quick search across open tabs, folders, workspaces, and browser commands.
zoar-settings-nav-dock = Dynamic Dock
zoar-settings-nav-dock-desc = Compact bottom icon dock for native pinned tabs with Manage Pinned Tabs.
zoar-settings-nav-radial = Radial Tab Switcher
zoar-settings-nav-radial-desc = MRU open-tab switcher with keyboard cycling and overflow list fallback.
zoar-settings-dep-zero-tab = Native tab strip stays visible until both Black Flex Island and Tab Atlas are enabled.
zoar-settings-dep-command-center = Command Center requires Black Flex Island to anchor to the address bar.

zoar-settings-shortcuts-heading = Keyboard Shortcuts
zoar-settings-shortcuts-desc = Customize Zoar navigation shortcuts. Native Firefox shortcuts (Ctrl+L, Ctrl+K, Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+Shift+Tab) are always preserved.
zoar-settings-shortcuts-reset-all = Reset all defaults
zoar-settings-shortcuts-reset-done = Zoar keyboard shortcuts restored to defaults.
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
zoar-settings-shortcut-err-native = That shortcut is reserved by Firefox or the operating system and cannot be overridden.
zoar-settings-shortcut-err-duplicate = That shortcut is already assigned to another Zoar navigation action.
zoar-settings-shortcuts-limitations = Note: Zoar validates against known Firefox and OS shortcuts plus open window keysets. Desktop-environment hotkeys and third-party extension shortcuts may not be automatically detectable.

zoar-settings-session-heading = Tabs & Session
zoar-settings-session-desc = Native Firefox SessionStore controls how tabs and pinned tabs restore after browser restart.
zoar-settings-session-restore-prev = Open previous windows and tabs
zoar-settings-session-restore-prev-desc = Restores your previous Firefox session, workspaces, and folders on startup (browser.startup.page).
zoar-settings-session-on-demand = Don’t load restored tabs until selected
zoar-settings-session-on-demand-desc = Keeps restored ordinary tabs unloaded until you explicitly select them (browser.sessionstore.restore_on_demand).
zoar-settings-session-pinned-on-demand = Restore pinned tabs on demand
zoar-settings-session-pinned-on-demand-desc = Defers loading restored pinned tabs on browser restart until you explicitly select them (browser.sessionstore.restore_pinned_tabs_on_demand). Firefox’s default restores pinned tabs at startup; pinned identity and workspace membership are always preserved.
zoar-settings-session-restart-note = Pinned tab on-demand restoration preference updated. It takes effect on the next browser restart.

zoar-settings-recovery-heading = Recovery & Native Fallback
zoar-settings-recovery-desc = Safely recover native Firefox navigation or reset Zoar preferences without deleting any open tabs, workspaces, folders, favorites, history, or cookies.
zoar-settings-recovery-native = Restore native Firefox navigation
zoar-settings-recovery-native-done = Native Firefox tab strip and toolbar restored. All tabs, workspaces, folders, and favorites were preserved.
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
zoar-focus-advanced-firefox = Advanced Firefox settings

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
zoar-focus-cat-recovery-desc = Native browser fallback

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
zoar-focus-appearance-details-body = Zoar switches Firefox’s built-in System, Light, and Dark browser themes without overriding website color schemes. Reduced motion, reduced transparency, high contrast, and forced colors are managed by your operating system and reflected here read-only.

zoar-focus-shortcut-edit = Edit
zoar-focus-shortcut-done = Done
zoar-focus-shortcut-search-commandCenter = Command Center shortcut
zoar-focus-shortcut-search-dock = Dynamic Dock shortcut
zoar-focus-shortcut-search-radial = Radial Tab Switcher shortcut
zoar-focus-shortcuts-details-summary = Preserved Firefox shortcuts & conflict detection limits

zoar-focus-session-details-summary = About eager vs. on-demand restoration
zoar-focus-session-details-body = With on-demand restoration enabled, tabs remain unloaded in memory after restart until you explicitly select them. Firefox restores pinned tabs eagerly by default unless you enable “Restore pinned tabs on demand”. Pinned identity, workspaces, and folders are always preserved.

zoar-focus-recovery-native-desc = Return immediately to the native Firefox tab strip and toolbar. All open tabs, pinned tabs, workspaces, folders, favorites, history, and cookies stay intact.
zoar-focus-recovery-native-btn = Restore native
zoar-focus-recovery-defaults-desc = Re-enable default Zoar navigation surfaces (Flex Island, Zero Tab Interface, Tab Atlas, Command Center, Dynamic Dock, and Radial Tab Switcher).
zoar-focus-recovery-defaults-btn = Re-enable defaults
zoar-focus-recovery-shortcuts-desc = Restore Command Center, Dynamic Dock, and Radial Tab Switcher shortcuts to defaults.
zoar-focus-recovery-theme-desc = Switch browser appearance back to Firefox’s default System theme.
