# Zoar chrome icons

The original SVGs in this directory share a 24 × 24 viewBox, 1.7-unit strokes, and rounded caps and joins. The visible glyph sits inside the viewBox with space around it for consistent alignment. Firefox supplies the color through SVG `context-fill`. The stylesheet sets the presentation color without replacing native commands.

| Icon | SVG source | Usage | States |
| --- | --- | --- | --- |
| Back | [back.svg](back.svg) | Native Back button | Default, hover, pressed, disabled, mirrored in RTL |
| Forward | [forward.svg](forward.svg) | Native Forward button | Default, hover, pressed, disabled, mirrored in RTL |
| Reload | [reload.svg](reload.svg) | Native Reload control | Default, hover, pressed, disabled |
| Stop | [stop.svg](stop.svg) | Native Stop control | Loading, hover, pressed |
| Atlas | [atlas.svg](atlas.svg) | Tab Atlas trigger | Default, hover, pressed, selected when open |
| Workspace | [workspace.svg](workspace.svg) | Atlas workspace selector and create action | Default, workspace color, open |
| Folder | [folder.svg](folder.svg) | Atlas folder card artwork | Default, card hover and focus |
| Nested folder | [folder-nested.svg](folder-nested.svg) | Atlas child folder artwork | Default, card hover and focus |
| New folder | [folder-new.svg](folder-new.svg) | Atlas header | Default, hover, focus, pressed |
| New tab | [new-tab.svg](new-tab.svg) | Atlas header and native More menu | Default, hover, focus, pressed |
| Close | [close.svg](close.svg) | Atlas dismiss and Close Tab command | Default, hover, focus, pressed |
| More | [controls.svg](controls.svg) | Native application menu trigger and Atlas card actions | Default, hover, pressed, open |
| Pin | [pin.svg](pin.svg) | Pin Tab action and native pinned badge | Default, action hover, pinned state |
| Unpin | [unpin.svg](unpin.svg) | Unpin Tab action | Default, hover, focus, pressed |
| Favorite | [favorite.svg](favorite.svg) | Atlas favorite badge | Active on favorite tabs |
| Move | [move.svg](move.svg) | Atlas Move and Reorder actions | Default, hover, focus, pressed |
| Rename | [rename.svg](rename.svg) | Atlas folder and workspace actions | Default, hover, focus, pressed |
| Delete | [delete.svg](delete.svg) | Atlas destructive actions | Default, hover, focus, pressed |
| Unload | [unload.svg](unload.svg) | Atlas unloaded tab state | Active on unloaded tabs |
| Restore | [restore.svg](restore.svg) | Reopen Closed Tab in More | Default, hover, focus, pressed |
| Extensions | [extensions.svg](extensions.svg) | Native Extensions button and add-on menu | Default, hover, pressed, open and native badge overlay |
| Downloads | [downloads.svg](downloads.svg) | Native toolbar download indicator and More | Paired with native progress, completion and warning states |
| Settings | [settings.svg](settings.svg) | Native Settings in More | Default, hover, focus, pressed |
| History | [history.svg](history.svg) | Native History in More | Default, hover, focus, pressed |
| Bookmarks | [bookmarks.svg](bookmarks.svg) | Native Bookmarks in More | Default, hover, focus, pressed |
| Profile | [profile.svg](profile.svg) | Native profile entry or Manage Firefox Profiles in More | Default, hover, focus, pressed |
| Copy link | [copy-link.svg](copy-link.svg) | Available for a future contextual copy-link action | Default asset |

The native URL bookmark star keeps its saved and unsaved marks. Trust, origin, permissions, sharing, remote automation, signed-in profile avatars, and extension brand artwork keep their Firefox assets. OS controls keep the platform assets. Firefox retains the progress ring, blocked-download badges and animation sprites, overflow marks, and the animated Stop/Reload transition so those state changes continue to reflect native behavior.

Register new SVGs in [jar.mn](../../jar.mn) and reference them through [icons.css](../icons.css). Pair interactive icons with an existing localized label or tooltip. Keep shape, animation, and disabled behavior subordinate to the native control state.
