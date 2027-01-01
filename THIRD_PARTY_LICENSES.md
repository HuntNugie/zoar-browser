# Third-Party Licenses & Asset Provenance

Zoar Browser preserves all required upstream and third-party license notices:

| Component / Asset | Location | License | Notes |
| --- | --- | --- | --- |
| **Mozilla Firefox ESR 153.9.0 / Gecko** | Reconstructed from `https://github.com/mozilla-firefox/firefox.git` (`ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1`) | MPL-2.0 (and component licenses in `toolkit/content/license.html`) | Unchanged upstream source is fetched cleanly via `scripts/bootstrap.py`; Mozilla trademarks are not claimed. |
| **Lucide Icons (0.456.0)** | `src/browser/components/zoar/content/icons/` | ISC (`LICENSE-lucide`) | Preserved verbatim in `src/browser/components/zoar/content/icons/LICENSE-lucide`. |
| **Feather Icons** | `src/browser/components/zoar/content/icons/` | MIT (`LICENSE-feather`) | Preserved verbatim in `src/browser/components/zoar/content/icons/LICENSE-feather`. |
| **Native Focus Clock Audio Assets** | `src/browser/components/zoar/content/sounds/*.ogg` | MPL-2.0 (Original Zoar works) | Deterministic synthesis provenance & SHA-256 hashes documented in `src/browser/components/zoar/content/sounds/PROVENANCE.md`. |
| **MCP sidecar runtime dependencies** | `mcp-server/package-lock.json` and the packaged sidecar `node_modules/` | `@modelcontextprotocol/core`, `@modelcontextprotocol/server`, `@opentelemetry/api` (Apache-2.0), `zod` (MIT) | Each distributed package carries its original license. The TypeScript compiler (Apache-2.0) is a build dependency. |
| **Go runtime and standard library** | Windows launcher and Windows QA pipe helper | BSD-3-Clause | The Windows packager copies the toolchain notice as `licenses/LICENSE-Go`. |
| **Go `golang.org/x/sys`** | Windows QA pipe helper (`packaging/windows/mcp-pipe/go.mod`) | BSD-3-Clause | The Windows QA packager copies the pinned module notice as `licenses/LICENSE-Go-x-sys`. |
