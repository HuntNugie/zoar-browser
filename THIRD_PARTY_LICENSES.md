# Third-Party Licenses & Asset Provenance

Zoar Browser preserves all required upstream and third-party license notices:

| Component / Asset | Location | License | Notes |
| --- | --- | --- | --- |
| **Mozilla Firefox ESR 153.9.0 / Gecko** | Reconstructed from `https://github.com/mozilla-firefox/firefox.git` (`ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1`) | MPL-2.0 (and component licenses in `toolkit/content/license.html`) | Unchanged upstream source is fetched cleanly via `scripts/bootstrap.py`; Mozilla trademarks are not claimed. |
| **Lucide Icons (0.456.0)** | `src/browser/components/zoar/content/icons/` | ISC (`LICENSE-lucide`) | Preserved verbatim in `src/browser/components/zoar/content/icons/LICENSE-lucide`. |
| **Feather Icons** | `src/browser/components/zoar/content/icons/` | MIT (`LICENSE-feather`) | Preserved verbatim in `src/browser/components/zoar/content/icons/LICENSE-feather`. |
| **Native Focus Clock Audio Assets** | `src/browser/components/zoar/content/sounds/*.ogg` | MPL-2.0 (Original Zoar works) | Deterministic synthesis provenance & SHA-256 hashes documented in `src/browser/components/zoar/content/sounds/PROVENANCE.md`. |
| **MCP Sidecar Dependencies** | `mcp-server/package.json` & `mcp-server/package-lock.json` | `@modelcontextprotocol/server` (MIT), `zod` (MIT), `typescript` (Apache-2.0) | Pinned via `package-lock.json`; `node_modules/` is never committed. |
