# Upstream Firefox ESR Maintenance & Update Workflow

## Routine Zoar Feature Development

1. Edit Zoar-owned modules/styles/tests inside `src/browser/components/zoar/`, `branding/unofficial/`, or `mcp-server/`.
2. Re-sync overlays and patches into your local reconstructed engine tree:
   ```bash
   python3 scripts/bootstrap.py --work-dir ../zoar-reconstructed --reapply
   ./scripts/build.sh --work-dir ../zoar-reconstructed
   ```
3. If an upstream Firefox file needs a modification:
   - Make the minimal edit inside `<work-dir>/engine`.
   - Run `python3 scripts/extract-patches.py --engine-dir ../zoar-reconstructed/engine` to regenerate the ordered patches in `patches/` and update their SHA-256 digests in `engine/manifest.json`.
   - Verify with `python3 scripts/bootstrap.py --work-dir ../zoar-reconstructed --reapply`.

## Updating to a New Firefox ESR Release

1. Identify the new upstream Mozilla ESR release tag and exact commit SHA (and verify artifact availability for that revision).
2. Update `engine/manifest.json` (`version`, `upstreamTag`, `upstreamCommit`, `artifactRevision`) on a dedicated upgrade branch.
3. Reconstruct against the new upstream tag in a fresh `--work-dir`:
   - If all 6 patches apply cleanly via `git apply --check`, build and run the full regression gate (xpcshell, browser-chrome + a11y, G3, G4, scoped Live G5, first-paint, lazy-loading 1/50/200/260).
   - If a patch conflicts, apply with `git apply --3way` inside `<work-dir>/engine`, resolve cleanly, regenerate the affected patch with `scripts/extract-patches.py`, and re-test from a clean `--reapply`.
4. Never vendor unchanged Firefox source files into the product repository during updates.
