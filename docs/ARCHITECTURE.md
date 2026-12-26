# Zoar Browser — Clean Product Repository Architecture

- **Canonical Product Repository (M5+ / M6+):** `https://github.com/HuntNugie/zoar-browser` (`main`)
- **Archived Historical Full Fork (M0–M5):** `https://github.com/HuntNugie/zoar-browser-esr153-fork-archive` (read-only archive through `3425aae93da16b70aadfe00ee9bb53f532d40c2c`)

## Design Goals

1. **Product-First Source Tree:** Keep Zoar's tracked repository focused exclusively on Zoar code, assets, patches, MCP sidecar, scripts, tests, and documentation (`< 3 MiB`, ~275 files) instead of vendoring `469,065` unchanged upstream Firefox files (`5.9 GiB`).
2. **Engine Preservation:** Keep Mozilla Firefox ESR 153.9.0 / Gecko (`ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1`) as the exact browser engine with native security, lazy tab restoration, SessionStore, and WebRender intact.
3. **Deterministic Reproducibility:** Reconstruct the exact engine build tree locally into an untracked working directory outside the product repo using pinned commits, SHA-256 verified patches, and ordered overlays.
4. **License & Provenance Integrity:** Preserve all MPL-2.0 headers, Mozilla trademark disclaimers, Lucide (ISC) and Feather (MIT) icon licenses, and original Focus Clock audio provenance (`PROVENANCE.md`).

## File Classification

| Category | Location | Storage Boundary |
| --- | --- | --- |
| **Unchanged Upstream Source (469,065 files)** | Fetched at bootstrap from `https://github.com/mozilla-firefox/firefox.git` (`FIREFOX_153_9_0esr_RELEASE` / `ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1`) | Generated locally outside product repo (`<work-dir>/engine`) |
| **Zoar Product Source (178 files)** | `src/browser/components/zoar/**`, `src/browser/locales/en-US/browser/zoar.ftl` | Tracked in product repo; overlaid into `<engine>/` |
| **Zoar Branding Overlays (24 files)** | `branding/unofficial/**` (Hidden Path SVGs, PNG icons, `configure.sh`, `jar.mn`, `brand.ftl`, `brand.properties`) | Tracked in product repo; overlaid into `<engine>/browser/branding/unofficial/` |
| **MCP Stdio Sidecar (28 tracked files)** | `mcp-server/**` (excluding `node_modules/` and `dist/`) | Tracked in product repo; copied into `<engine>/mcp-server/` for full tree parity |
| **Upstream Integration Patches (6 patches / 31 files)** | `patches/0001..0006` + `patches/series` | Tracked in product repo; verified by SHA-256 and applied via `git apply` |
| **Build-Generated Files** | `<work-dir>/obj-zoar-artifact/` | Untracked, isolated outside product repo |
| **Local Caches & Profiles** | `MOZBUILD_STATE_PATH` (`.mozbuild/`), isolated test profiles, logs | Untracked, outside product repo |

## Patch Ordering (`patches/series`)

1. `0001-build-and-packaging.patch` — Registers `browser/components/zoar` in `moz.build` and `ZoarComponents.manifest` in `package-manifest.in`.
2. `0002-browser-core-integration.patch` — Minimal native hooks in `SessionStore.sys.mjs`, `tabbrowser.js`, `browser-fullScreenAndPointerLock.js`, and `browser-pageActions.js`.
3. `0003-preferences-integration.patch` — Native `about:preferences` integration hooks for Zoar Settings.
4. `0004-locales-and-product-strings.patch` — Product naming strings across browser/toolkit Fluent locales.
5. `0005-visual-identity-themes-and-illustrations.patch` — Visual identity styling and illustrations for New Tab, Private Browsing, content area, and info pages.
6. `0006-places-default-bookmark-tests.patch` — Upstream Places default-bookmark unit test expectation alignment.
