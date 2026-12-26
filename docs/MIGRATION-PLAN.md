# Proposed Final Repository Migration & Rollback Plan

> **PROPOSAL ONLY — DO NOT EXECUTE WITHOUT EXPLICIT PRODUCT OWNER APPROVAL.**

## 1. Pre-Conditions (Completed in Cleanup Checkpoint)
- Clean product repository (`zoar-product-spike`) created and committed locally.
- Clean-room engine reconstruction verified from pinned official upstream `FIREFOX_153_9_0esr_RELEASE` (`ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1`).
- 100% file-for-file source parity verified against accepted reference fork commit `3425aae93da16b70aadfe00ee9bb53f532d40c2c`.
- Full artifact build and regression matrix (xpcshell, browser-chrome + a11y, G3, G4, scoped Live G5, MCP sidecar, Wayland GUI/shortcuts/Focus Clock/Aurora Wave, first-paint, lazy-loading 1/50/200/260) passed on the reconstructed build.

## 2. Recommended Safe Migration Strategy (Zero History Loss)

1. **Preserve the Full Fork Permanently as an Archive:**
   - Do NOT force-push, rewrite, or delete the existing full Firefox fork history (`HuntNugie/zoar-browser`).
   - Either:
     - **Option A (Safest / Recommended):** Keep `HuntNugie/zoar-browser` archived/renamed (e.g., `zoar-browser-esr153-fork-archive`) with all M0–M5 milestone branches intact, and publish the clean product repo as the canonical `HuntNugie/zoar-browser` (or create a fresh canonical product repo `HuntNugie/zoar` while keeping `zoar-browser` as the historical fork archive).
     - **Option B (Same Repo, Preserved Archive Branch):** Tag the accepted fork HEAD (`archive/m0-m5-full-fork-3425aae93d`) and keep all `feature/m*` branches intact while introducing a new orphan `main` branch containing the clean product repository (note: GitHub repository disk size remains ~1.1 GiB while legacy objects stay reachable via archive branches/tags, whereas Option A makes the active GitHub clone `< 3 MiB` immediately).
2. **Final Security & License Audit Before Push:**
   - Audit every commit in the new product repo for zero secrets, profiles, logs, or vendored upstream blobs.
   - Confirm `LICENSE`, `NOTICE`, `THIRD_PARTY_LICENSES.md`, `LICENSE-lucide`, `LICENSE-feather`, and `PROVENANCE.md` are present.
3. **Enter M6-01 Only After Approval:**
   - Once the Product Owner approves Option A or Option B and completes the switch, start M6-01 branding/packaging work directly on the clean product repository.

## 3. Rollback Plan

- Because the full reference fork (`zoar-browser` at `3425aae93da16b70aadfe00ee9bb53f532d40c2c`) and every milestone branch (`M0`–`M5`) remain completely untouched locally and on archive refs:
  - Rolling back requires **zero history recovery** — simply resume building directly in `~/Documents/Zoar/zoar-browser` on branch `feature/post-m5-06-soft-aurora-wave` (`3425aae93da16b70aadfe00ee9bb53f532d40c2c`).
  - Under Option A, switching the canonical repository pointer back or un-archiving the full fork restores the pre-migration state in minutes with zero data loss.
