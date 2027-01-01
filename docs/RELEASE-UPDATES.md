# Zoar V1 release and update procedure

## Manual updates for V1

Keep the packaged `DisableAppUpdate` policy active and leave update URLs empty. Deliver a full, platform-appropriate installer through an approved Zoar download page. Publish security advisories and update instructions with each maintenance release. Delivery remains manual until the Product Owner approves a verified distribution channel and its operational ownership.

Use the Zoar release number for the user-facing version, the Mozilla ESR version and commit for engine provenance, and the UTC package BuildID for an individual package. Retain Gecko's compiled BuildID as a separate field. Give each revision an immutable artifact name or versioned path. Increment the Debian packaging revision with `scripts/package.py --debian-revision` when changing a package on the same ESR version so APT can order it. Reserve a monotonically increasing release sequence for signed distribution metadata.

For each approved release, publish the exact filename, OS, architecture, byte count, SHA-256 digest, package BuildID, product source SHA, Gecko pin, and corresponding-source link. Authenticate the download with a trusted Zoar signature. Verify Windows Authenticode signing and timestamp from the installed user's environment before offering a Windows download. For Linux use a signed APT repository or a detached signature over the release manifest for direct downloads, with independently verifiable key fingerprints. Signatures establish who authorized the release. SHA-256 verifies the bytes selected by that signed metadata. Recheck digests after signing and at the final delivery location.

## Profile preservation and rollback

Close Zoar cleanly before an upgrade. Back up the isolated Zoar profile while the browser is closed, including SessionStore, places, containers, workspaces, and preferences. Keep the backup private. Repeat the same install mode and preserve the existing install location and profile path. Restart using Zoar's own launcher and verify the package stamp, workspace, history, and recovered tabs. Uninstall should remove owned application and integration files and leave profiles intact.

During a failed install, restore the previous application files through the platform installer transaction. Once a newer browser has opened a profile, use a verified forward fix. If recovery requires an earlier browser, restore a matching pre-upgrade profile backup into a separate recovery location and preserve the current profile for recovery. An older release below the supported security floor must never be offered as an online update.

## Before approving automated updates

Use a maintained implementation of The Update Framework or the platform's established signed package manager. Test the chosen client in a staging channel with independently held offline signing keys, delegated targets, short-lived timestamp and snapshot metadata, key rotation, consistent snapshots, and persistent version checks. Verify the entire target by length and SHA-256 before handoff. Check platform, architecture, and channel before installation. The verifier must stop on a mismatched key, corrupted artifact, expired or replayed metadata, unsupported architecture, or a target below the security floor. [The Update Framework specification](https://theupdateframework.github.io/specification/latest/)

Rehearse an interrupted download, bad signature, stale metadata, rollback attempt, rejected platform mismatch, canceled installation, locked profile, failed launch, and key rotation in disposable installs. Record results and name the owners of security triage, signing, delivery, and incident response before requesting endpoint approval. A failed update should leave the installed browser and profile usable. Test the upgrade and rollback with prior-build fixtures before promoting each maintenance release.

## Corresponding source

Place a source link beside the binaries and in the accompanying notices. Identify both the exact product revision and the upstream Mozilla revision needed to reconstruct the distributed code. Provide the overlays and ordered integration patches, license notices, the build procedure, and a copy of the MPL text. Retain access to the corresponding source for each distributed revision. Verify that upstream Gecko notices are available in `about:license` and preserve the original dependency notices. [Mozilla Public License 2.0, section 3](https://www.mozilla.org/en-US/MPL/2.0/#distribution)
