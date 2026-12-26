#!/usr/bin/env python3
"""
Zoar Browser — Patch Maintenance Helper.

Regenerates ordered upstream patches in `patches/` from a modified reconstructed
engine directory (whose HEAD is the pinned upstream commit) and updates patch
SHA-256 digests in `engine/manifest.json`.
"""

import argparse
import hashlib
import json
import pathlib
import subprocess

PRODUCT_ROOT = pathlib.Path(__file__).resolve().parent.parent


def main():
    parser = argparse.ArgumentParser(description="Regenerate Zoar upstream patches from a reconstructed engine tree")
    parser.add_argument("--engine-dir", required=True, help="Path to reconstructed engine directory")
    args = parser.parse_args()

    engine_dir = pathlib.Path(args.engine_dir).resolve()
    manifest_path = PRODUCT_ROOT / "engine" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    upstream = manifest["engine"]["upstreamCommit"]

    actual_head = subprocess.check_output(
        ["git", "-C", str(engine_dir), "rev-parse", "HEAD"], text=True
    ).strip()
    if actual_head != upstream:
        raise SystemExit(f"ERROR: engine HEAD {actual_head} != pinned upstream {upstream}")

    patches_dir = PRODUCT_ROOT / manifest["patches"]["directory"]
    for entry in manifest["patches"]["entries"]:
        patch_file = patches_dir / entry["file"]
        # Read target file list from existing patch headers
        targets = []
        for line in patch_file.read_text(encoding="utf-8").splitlines():
            if line.startswith("diff --git a/"):
                targets.append(line.split(" b/", 1)[1])
        diff_bytes = subprocess.check_output(
            ["git", "-C", str(engine_dir), "diff", "--binary", upstream, "--", *targets]
        )
        if not diff_bytes:
            raise SystemExit(f"ERROR: regenerated patch {entry['file']} is empty!")
        patch_file.write_bytes(diff_bytes)
        entry["sha256"] = hashlib.sha256(diff_bytes).hexdigest()
        print(f"[extract-patches] Updated {entry['file']} ({len(diff_bytes)} bytes, sha256={entry['sha256'][:12]}...)")

    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"[extract-patches] Updated {manifest_path}")


if __name__ == "__main__":
    main()
