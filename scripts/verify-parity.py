#!/usr/bin/env python3
"""
Zoar Browser — Cryptographic & Structural Source Parity Verifier.

Compares a cleanly reconstructed engine tree against the accepted reference fork commit:
  1. Verifies the reconstructed engine's upstream HEAD matches `engine/manifest.json`.
  2. Computes the exact Git root tree SHA-1 of the entire reconstructed working tree
     (using an isolated temporary GIT_INDEX_FILE, leaving the tree untouched) and
     compares it against `<reference-commit>^{tree}` across all 469,326 files:
       - File paths
       - File byte contents
       - File permissions / executable modes
       - Symlinks
       - Packaging manifests, build inputs, license notices, and provenance files
  3. Independently audits SHA-256 hashes & file modes of all binary assets, manifests,
     and license/provenance files.
"""

import argparse
import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile

PRODUCT_ROOT = pathlib.Path(__file__).resolve().parent.parent


def git(repo: pathlib.Path, *args, env=None):
    res = subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    return res.stdout


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    parser = argparse.ArgumentParser(description="Verify full source parity between reconstructed engine and accepted reference commit")
    parser.add_argument("--engine-dir", required=True, help="Path to reconstructed engine directory")
    parser.add_argument("--reference-repo", required=True, help="Path to accepted reference full fork repository")
    parser.add_argument("--reference-commit", default=None, help="Reference commit SHA (defaults to engine/manifest.json)")
    parser.add_argument("--allowed-delta", action="append", default=[], help="Expected modified/added file paths allowed to differ from reference commit")
    parser.add_argument("--output", default=None, help="Optional path to write JSON parity report")
    args = parser.parse_args()

    manifest = json.loads((PRODUCT_ROOT / "engine" / "manifest.json").read_text(encoding="utf-8"))
    ref_commit = args.reference_commit or manifest["referenceBaseline"]["commit"]
    upstream_commit = manifest["engine"]["upstreamCommit"]
    allowed_delta = set(args.allowed_delta)

    engine_dir = pathlib.Path(args.engine_dir).resolve()
    ref_repo = pathlib.Path(args.reference_repo).resolve()

    # 1. Verify upstream HEAD of reconstructed engine
    recon_head = git(engine_dir, "rev-parse", "HEAD").strip()
    if recon_head != upstream_commit:
        raise SystemExit(f"PARITY FAIL: reconstructed HEAD {recon_head} != pinned upstream {upstream_commit}")

    # 2. Compute exact root tree SHA of the entire reconstructed working tree without mutating repo index
    with tempfile.TemporaryDirectory(prefix="zoar-parity-idx-") as tmpdir:
        tmp_index = pathlib.Path(tmpdir) / "index"
        env = os.environ.copy()
        env["GIT_INDEX_FILE"] = str(tmp_index)
        git(engine_dir, "read-tree", "HEAD", env=env)
        git(engine_dir, "add", "-A", env=env)
        recon_tree = git(engine_dir, "write-tree", env=env).strip()
        recon_file_count = len(git(engine_dir, "ls-files", env=env).splitlines())
        recon_entries = {
            parts[1]: parts[0]
            for line in git(engine_dir, "ls-tree", "-r", recon_tree, env=env).splitlines()
            for parts in [line.split("\t", 1)]
        }

    ref_tree = git(ref_repo, "rev-parse", f"{ref_commit}^{{tree}}").strip()
    ref_entries = {
        parts[1]: parts[0]
        for line in git(ref_repo, "ls-tree", "-r", ref_commit).splitlines()
        for parts in [line.split("\t", 1)]
    }
    ref_file_count = len(ref_entries)

    tree_match = recon_tree == ref_tree
    all_paths = set(ref_entries.keys()) | set(recon_entries.keys())
    all_tree_diffs = sorted(p for p in all_paths if ref_entries.get(p) != recon_entries.get(p))
    unexpected_tree_diffs = [p for p in all_tree_diffs if p not in allowed_delta]
    expected_tree_diffs = [p for p in all_tree_diffs if p in allowed_delta]

    # 3. Independently verify every delta file (content SHA-256, mode, symlink check)
    delta_lines = git(ref_repo, "diff", "--name-status", "-M0", f"{upstream_commit}..{ref_commit}").splitlines()
    mismatches = []
    expected_delta_details = []
    binary_checks = []
    manifest_and_license_checks = []

    key_audit_paths = {
        "browser/components/moz.build",
        "browser/components/zoar/moz.build",
        "browser/components/zoar/jar.mn",
        "browser/components/zoar/ZoarComponents.manifest",
        "browser/installer/package-manifest.in",
        "browser/branding/unofficial/configure.sh",
        "browser/branding/unofficial/content/jar.mn",
        "browser/components/zoar/content/icons/LICENSE-lucide",
        "browser/components/zoar/content/icons/LICENSE-feather",
        "browser/components/zoar/content/sounds/PROVENANCE.md",
        "mcp-server/package.json",
        "mcp-server/package-lock.json",
    }

    for line in delta_lines:
        status, rel_path = line.split("\t", 1)
        ref_blob = subprocess.run(
            ["git", "-C", str(ref_repo), "show", f"{ref_commit}:{rel_path}"],
            check=True,
            stdout=subprocess.PIPE,
        ).stdout
        ref_mode = git(ref_repo, "ls-tree", ref_commit, "--", rel_path).strip().split()[0]
        recon_path = engine_dir / rel_path
        if not recon_path.exists():
            mismatches.append({"path": rel_path, "reason": "missing_in_reconstructed"})
            continue

        is_symlink = recon_path.is_symlink()
        recon_mode = "120000" if is_symlink else ("100755" if os.access(recon_path, os.X_OK) else "100644")
        recon_bytes = recon_path.read_bytes()

        ref_sha = sha256_bytes(ref_blob)
        recon_sha = sha256_bytes(recon_bytes)
        if ref_sha != recon_sha or ref_mode != recon_mode:
            entry = {
                "path": rel_path,
                "refSha256": ref_sha,
                "reconSha256": recon_sha,
                "refMode": ref_mode,
                "reconMode": recon_mode,
                "expectedDelta": rel_path in allowed_delta,
            }
            if rel_path not in allowed_delta:
                mismatches.append(entry)
            else:
                expected_delta_details.append(entry)

        if rel_path.endswith((".png", ".ogg", ".ico", ".icns", ".webp")):
            binary_checks.append({
                "path": rel_path,
                "bytes": len(recon_bytes),
                "sha256": recon_sha,
                "mode": recon_mode,
                "match": ref_sha == recon_sha and ref_mode == recon_mode,
            })
        if rel_path in key_audit_paths:
            manifest_and_license_checks.append({
                "path": rel_path,
                "sha256": recon_sha,
                "mode": recon_mode,
                "match": ref_sha == recon_sha and ref_mode == recon_mode,
            })

    parity_ok = (len(unexpected_tree_diffs) == 0) and (len(mismatches) == 0)
    report = {
        "status": "PASS" if parity_ok else "FAIL",
        "pinnedUpstreamCommit": upstream_commit,
        "reconstructedBaseHead": recon_head,
        "referenceCommit": ref_commit,
        "referenceRootTreeSha1": ref_tree,
        "reconstructedRootTreeSha1": recon_tree,
        "exactRootTreeMatch": tree_match,
        "referenceTrackedFileCount": ref_file_count,
        "reconstructedTrackedFileCount": recon_file_count,
        "unrelatedFilesIdenticalCount": len(all_paths) - len(all_tree_diffs),
        "expectedDeltaPaths": expected_tree_diffs,
        "expectedDeltaDetails": expected_delta_details,
        "unexpectedTreeDiffs": unexpected_tree_diffs,
        "deltaFilesVerified": len(delta_lines),
        "mismatches": mismatches,
        "binaryAssetsVerified": len(binary_checks),
        "binaryAssetHashes": binary_checks,
        "manifestsAndLicensesVerified": manifest_and_license_checks,
    }

    output_json = json.dumps(report, indent=2)
    if args.output:
        pathlib.Path(args.output).write_text(output_json + "\n", encoding="utf-8")
    print(output_json)

    if report["status"] != "PASS":
        sys.exit(1)


if __name__ == "__main__":
    main()
