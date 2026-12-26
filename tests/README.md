# Zoar Browser — Test Suites Index

All Zoar-specific automated tests are tracked inside this repository and run directly inside the reconstructed engine tree (or inside `mcp-server/`):

| Suite | Tracked Location | How to Run (from reconstructed engine) |
| --- | --- | --- |
| **Zoar xpcshell Unit Suite (15 tests)** | `src/browser/components/zoar/test/xpcshell/` | `./mach xpcshell-test browser/components/zoar/test/xpcshell` |
| **Zoar Browser-Chrome + Accessibility Suite** | `src/browser/components/zoar/test/browser/` | `./mach mochitest --headless --enable-a11y-checks browser/components/zoar/test/browser/` |
| **Lazy-Loading & Pending-Tab Benchmarks (1/50/200/260 + eager)** | `src/browser/components/zoar/test/benchmarks/lazy_restore.py` | `python3 browser/components/zoar/test/benchmarks/lazy_restore.py --firefox <objdir>/dist/bin/firefox --output <out>` |
| **MCP Sidecar Unit & Stdio Integration Tests** | `mcp-server/tests/` | `cd mcp-server && npm ci && npm test` |
| **Upstream Places Branding Alignment Tests** | `patches/0006-places-default-bookmark-tests.patch` | `./mach xpcshell-test browser/components/places/tests/unit/test_browserGlue_prefs.js` |

See `docs/DEVELOPMENT.md` for full environment variables (`MOZCONFIG`, `MOZBUILD_STATE_PATH`) and isolated profile conventions.
