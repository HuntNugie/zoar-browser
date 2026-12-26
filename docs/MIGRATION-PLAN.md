# Repository Migration Record & Rollback Plan (Option A)

> **Status:** Executed under Product Owner Option A approval (2026-12-26).

## Repositories

- **Archived Historical M0–M5 Full Fork (Read-Only):** `https://github.com/HuntNugie/zoar-browser-esr153-fork-archive`
  - Preserves all M0–M5 milestone branches and commits through accepted baseline `feature/post-m5-06-soft-aurora-wave` (`3425aae93da16b70aadfe00ee9bb53f532d40c2c`).
- **Canonical Clean Product Repository:** `https://github.com/HuntNugie/zoar-browser`
  - Default branch: `main` (clean patch-based product source, `< 6 MiB`).

## Verification Pre-Conditions (Passed)
- Corrective fix for `browser_zoar_chrome.js` (`test_window_isolation_and_partial_failure`) verified on reconstructed build (`72/72` PASS; `27/27` Zoar browser-chrome + accessibility files with `0` unexpected failures).
- Clean-room engine reconstruction verified from pinned official upstream `FIREFOX_153_9_0esr_RELEASE` (`ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1`).
- Source parity verified (`469,325/469,326` unrelated tracked files bit-for-bit identical to `3425aae93da16b70aadfe00ee9bb53f532d40c2c`, with only `browser_zoar_chrome.js` as the documented corrective delta; `16/16` binary assets and `12/12` manifests/licenses exact match).
- Full regression gate passed: Artifact build (`0` warnings), xpcshell (`17/17`), MCP sidecar (`20/20`), G4 (`880/880`), G3 (`11/11`), Scoped Live G5 (`5A–5J`), Live Wayland GUI/shortcuts/Focus Clock/PipeWire audio/overlays, pending-tab benchmarks (`1/50/200/260` + eager), and 3× interleaved paired 1-tab memory comparison.

## Rollback Plan

Because the full reference fork and every M0–M5 milestone branch remain permanently preserved both locally and in `HuntNugie/zoar-browser-esr153-fork-archive` (plus verified local Git bundle):

1. **Local Immediate Rollback:** Resume building directly in the preserved local full fork at `feature/post-m5-06-soft-aurora-wave` (`3425aae93da16b70aadfe00ee9bb53f532d40c2c`).
2. **Remote GitHub Rollback (if ever required):**
   - Un-archive `HuntNugie/zoar-browser-esr153-fork-archive`.
   - Rename `HuntNugie/zoar-browser` to a temporary name (e.g. `zoar-browser-product-hold`) without deleting it.
   - Rename `HuntNugie/zoar-browser-esr153-fork-archive` back to `HuntNugie/zoar-browser`.
   - Zero commits, tags, or branches are lost at any step.
