# Tab Atlas icons

Tab Atlas displays the website icon Gecko already holds for each tab, including entries restored with cached icons. When the browser has no drawable icon, Atlas uses its themed tab glyph. Browsing a workspace or opening Atlas leaves sleeping tabs pending. Private Atlas reads only the current private window's native tab metadata.

In a normal window, open **Tab Atlas**, open a folder card’s action menu, and choose **Customize icon**. Select **Emoji** and enter one emoji, **Local image** and choose a PNG or JPEG, or **Default folder icon** to reset. The preview updates before you choose **Save**. **Cancel** or Escape leaves the saved icon in place.

Local images are limited to 512 × 512 pixels and 1 MiB. Zoar stores 24 × 24 pixel artwork in the workspace graph, with a 1 MiB profile-wide icon budget. It keeps the folder ID, name, contents, and workspace relationships when saving. The workspace file stores no source paths or image URLs. Folder icon data is outside the MCP metadata projection.
