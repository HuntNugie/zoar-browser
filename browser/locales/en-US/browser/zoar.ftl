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
