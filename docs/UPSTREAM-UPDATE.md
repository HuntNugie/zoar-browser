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

1. Compare Mozilla's current ESR version and security advisories with the product pin. Record applicable advisories, release date, official tag, and the resolved commit. For an annotated tag, verify the peeled commit. Confirm Mozilla build and test artifacts for that revision and each proposed platform. [Mozilla release details](https://product-details.mozilla.org/1.0/firefox_versions.json) · [Firefox ESR advisories](https://www.mozilla.org/en-US/security/known-vulnerabilities/firefox-esr/)
2. Update `version`, `upstreamTag`, `upstreamCommit`, and `artifactRevision` together in `engine/manifest.json` on a dedicated branch. Review the upstream changes affected by Zoar patches, including packaging, SessionStore, update-service startup, and browser chrome. Keep the engine tree outside the product repository.
3. Run the following from a clean product checkout with a fresh sibling work directory. Bootstrap checks every patch digest and checks each patch against the tree produced by the preceding patches. If a patch conflicts, resolve it in the disposable engine checkout, regenerate its digest and patch with `scripts/extract-patches.py`, and repeat the fresh reconstruction.

   ```bash
   work=../zoar-esr-review
   python3 scripts/bootstrap.py --work-dir "$work"
   export MOZ_ARTIFACT_REVISION
   MOZ_ARTIFACT_REVISION=$(python3 -c 'import json; print(json.load(open("engine/manifest.json"))["engine"]["artifactRevision"])')
   ./scripts/build.sh --work-dir "$work"
   ```

4. Check the build log and record the Mozilla task IDs, artifact names, digests, and compiled Gecko BuildID. Require an exact artifact revision. Record the product SHA and tree, reconstruction provenance, toolchain, package BuildID, sizes, and SHA-256 digests. A time-stamped package can have a new digest even when the engine binary and product inputs match.
5. Run xpcshell, the full browser-chrome accessibility suite, G3 persistence, G4 native compatibility, scoped live G5, first paint, and lazy-loading cases at 1, 50, 200, and 260 tabs. On Linux use the window-managed CI fixture for browser tests and verify the installed package on Wayland. For each supported target run native install, prior-build upgrade, normal restart, crash recovery, and uninstall on disposable profiles. Verify that update policy, profile isolation, and MCP defaults match the intended channel.
6. Review the resulting distribution against the [release and update procedure](RELEASE-UPDATES.md). Recheck Mozilla advisories immediately before promotion.
