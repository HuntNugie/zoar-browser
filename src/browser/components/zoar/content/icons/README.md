# Zoar chrome icons

The images are static assets from [Lucide 0.456.0](https://github.com/lucide-icons/lucide/tree/0.456.0/icons). Each glyph preserves its source path geometry, 24 × 24 viewBox, stroke weight and rounded ends. The root stroke uses Gecko `context-fill` for adaptive toolbar and mask rendering. See [Lucide ISC license](LICENSE-lucide) and [Feather MIT license](LICENSE-feather).

| Icon | Packaged SVG | Lucide source | Usage | States |
| --- | --- | --- | --- | --- |
| Back | [back.svg](back.svg) | `chevron-left.svg` | Native Back button | Default, hover, pressed, disabled, mirrored in RTL |
| Forward | [forward.svg](forward.svg) | `chevron-right.svg` | Native Forward button | Default, hover, pressed, disabled, mirrored in RTL |
| Reload | [reload.svg](reload.svg) | `refresh-cw.svg` | Native Reload control | Default, hover, pressed, disabled |
| Stop | [stop.svg](stop.svg) | `square.svg` | Native Stop control | Loading, hover, pressed |
| Atlas | [atlas.svg](atlas.svg) | `layout-grid.svg` | Tab Atlas trigger | Default, hover, pressed, selected when open |
| Workspace | [workspace.svg](workspace.svg) | `layers.svg` | Atlas workspace selector and create action | Default, workspace color, open |
| Folder | [folder.svg](folder.svg) | `folder.svg` | Atlas folder card artwork | Default, card hover and focus |
| Nested folder | [folder-nested.svg](folder-nested.svg) | `folders.svg` | Atlas child folder artwork | Default, card hover and focus |
| New folder | [folder-new.svg](folder-new.svg) | `folder-plus.svg` | Atlas header | Default, hover, focus, pressed |
| New tab | [new-tab.svg](new-tab.svg) | `plus.svg` | Atlas header and native More menu | Default, hover, focus, pressed |
| Close | [close.svg](close.svg) | `x.svg` | Atlas dismiss and Close Tab command | Default, hover, focus, pressed |
| More | [controls.svg](controls.svg) | `ellipsis.svg` | Atlas contextual actions | Default, hover, pressed, open |
| Pin | [pin.svg](pin.svg) | `pin.svg` | Pin Tab action and native pinned badge | Default, action hover, pinned state |
| Unpin | [unpin.svg](unpin.svg) | `pin-off.svg` | Unpin Tab action | Default, hover, focus, pressed |
| Favorite | [favorite.svg](favorite.svg) | `heart.svg` | Atlas favorite badge | Active on favorite tabs |
| Move | [move.svg](move.svg) | `folder-input.svg` | Atlas Move and Reorder actions | Default, hover, focus, pressed |
| Rename | [rename.svg](rename.svg) | `pencil.svg` | Atlas folder and workspace actions | Default, hover, focus, pressed |
| Delete | [delete.svg](delete.svg) | `trash-2.svg` | Atlas destructive actions | Default, hover, focus, pressed |
| Unload | [unload.svg](unload.svg) | `moon.svg` | Atlas unloaded tab state | Active on unloaded tabs |
| Restore | [restore.svg](restore.svg) | `rotate-ccw.svg` | Reopen Closed Tab in More | Default, hover, focus, pressed |
| Extensions | [extensions.svg](extensions.svg) | `puzzle.svg` | Native Extensions button and add-on menu | Default, hover, pressed, open and native badge overlay |
| Downloads | [downloads.svg](downloads.svg) | `download.svg` | Native toolbar download indicator and More | Paired with native progress, completion and warning states |
| Settings | [settings.svg](settings.svg) | `settings-2.svg` | Settings entry, Manage Pinned Tabs, and native Settings menu | Default, hover, focus, pressed |
| Globe | [globe.svg](globe.svg) | `globe.svg` | Dynamic Dock default website favicon fallback | Default, unloaded, active |
| History | [history.svg](history.svg) | `history.svg` | Native History in More | Default, hover, focus, pressed |
| Bookmarks | [bookmarks.svg](bookmarks.svg) | `bookmark.svg` | Native Bookmarks in More | Default, hover, focus, pressed |
| Profile | [profile.svg](profile.svg) | `user-round.svg` | Native profile entry or Manage Firefox Profiles in More | Default, hover, focus, pressed |
| Copy link | [copy-link.svg](copy-link.svg) | `link.svg` | Available for a future contextual copy-link action | Default asset |
| Search | [search.svg](search.svg) | `search.svg` | Generic search action and editing affordance | Default and hover where applicable |
| Dropdown | [dropdown.svg](dropdown.svg) | `chevron-down.svg` | Atlas workspace selector | Default and hover where applicable |

The bookmark data and editable native bookmark panel remain available through Firefox commands and menus. Trust, origin, permissions, sharing, remote automation, signed-in profile avatars, and extension brand artwork keep their Firefox assets. OS controls keep the platform assets. Firefox retains the progress ring, blocked-download badges and animation sprites, overflow marks, and the animated Stop/Reload transition so those state changes continue to reflect native behavior.

Register new SVGs in [jar.mn](../../jar.mn) and reference them through [icons.css](../icons.css). Pair interactive icons with an existing localized label or tooltip. Keep shape, animation, and disabled behavior subordinate to the native control state.
