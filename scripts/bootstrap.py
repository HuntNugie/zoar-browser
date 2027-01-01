#!/usr/bin/env python3
"""
Zoar Browser — Deterministic Engine Reconstruction & Bootstrap Script.

Reconstructs the pinned Firefox ESR engine tree outside the product repository:
  1. Clones or resets the exact pinned upstream Firefox ESR commit.
  2. Strictly verifies HEAD matches `engine/manifest.json` (`upstreamCommit`).
  3. Verifies SHA-256 digests of every patch in `patches/series`.
  4. Copies Zoar overlays (`src/`, `branding/unofficial/`, `mcp-server/`) with preserved modes.
  5. Validates (`git apply --check`) and applies all ordered patches deterministically.
  6. Generates an isolated `mozconfig` pointing `MOZ_OBJDIR` outside the product repository.
"""

import argparse
import hashlib
import json
import os
import pathlib
import shlex
import shutil
import subprocess
import sys
from datetime import datetime, timezone

PRODUCT_ROOT = pathlib.Path(__file__).resolve().parent.parent


def run(cmd, cwd=None, capture=False):
    res = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        check=True,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.PIPE if capture else None,
        text=True,
    )
    return res.stdout.strip() if capture else ""


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest() -> dict:
    manifest_path = PRODUCT_ROOT / "engine" / "manifest.json"
    return json.loads(manifest_path.read_text(encoding="utf-8"))


def verify_patches(manifest: dict) -> list[pathlib.Path]:
    patches_cfg = manifest["patches"]
    patches_dir = PRODUCT_ROOT / patches_cfg["directory"]
    series_path = PRODUCT_ROOT / patches_cfg["seriesFile"]
    series = [
        line.strip()
        for line in series_path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    ]
    manifest_map = {e["file"]: e["sha256"] for e in patches_cfg["entries"]}

    if series != [e["file"] for e in patches_cfg["entries"]]:
        raise SystemExit(
            f"ERROR: patches/series order does not match engine/manifest.json: {series}"
        )

    verified = []
    for name in series:
        p = patches_dir / name
        if not p.is_file():
            raise SystemExit(f"ERROR: missing patch file: {p}")
        actual = sha256_file(p)
        expected = manifest_map[name]
        if actual != expected:
            raise SystemExit(
                f"ERROR: SHA-256 mismatch for {name}: expected {expected}, got {actual}"
            )
        verified.append(p)
    return verified


def prepare_upstream(engine_dir: pathlib.Path, upstream_url: str, tag: str, commit: str, reapply: bool):
    if engine_dir.exists():
        if not reapply:
            raise SystemExit(
                f"ERROR: engine directory already exists: {engine_dir}\n"
                "Pass --reapply to reset it to the pinned upstream commit and re-apply overlays/patches, "
                "or choose a fresh --work-dir."
            )
        print(f"[bootstrap] Resetting existing engine tree to pinned commit {commit}...")
        run(["git", "reset", "--hard", commit], cwd=engine_dir)
        run(["git", "clean", "-fdx"], cwd=engine_dir)
    else:
        engine_dir.parent.mkdir(parents=True, exist_ok=True)
        print(f"[bootstrap] Cloning pinned upstream {tag} ({commit[:12]}) from {upstream_url}...")
        run([
            "git",
            "clone",
            "--depth",
            "1",
            "--branch",
            tag,
            "--single-branch",
            "--config",
            "core.longpaths=true",
            "--config",
            "core.autocrlf=false",
            upstream_url,
            str(engine_dir),
        ])

    actual_head = run(["git", "rev-parse", "HEAD"], cwd=engine_dir, capture=True)
    if actual_head != commit:
        raise SystemExit(
            f"ERROR: upstream commit mismatch! Expected {commit}, got {actual_head}"
        )
    dirty = run(["git", "status", "--porcelain"], cwd=engine_dir, capture=True)
    if dirty:
        raise SystemExit(f"ERROR: upstream working tree is not clean:\n{dirty[:500]}")
    print(f"[bootstrap] Verified exact pinned upstream HEAD: {actual_head}")


def apply_overlays(engine_dir: pathlib.Path, manifest: dict) -> int:
    total_files = 0
    for overlay in manifest["overlays"]:
        src_root = PRODUCT_ROOT / overlay["source"]
        dst_root = engine_dir / overlay["destination"]
        excludes = set(overlay.get("exclude", []))
        if not src_root.is_dir():
            raise SystemExit(f"ERROR: missing overlay source directory: {src_root}")

        overlay_count = 0
        for root, dirs, files in os.walk(src_root):
            dirs[:] = sorted(d for d in dirs if d not in excludes)
            rel_dir = pathlib.Path(root).relative_to(src_root)
            for fname in sorted(files):
                if fname in excludes:
                    continue
                src_file = pathlib.Path(root) / fname
                dst_file = dst_root / rel_dir / fname
                dst_file.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_file, dst_file)
                overlay_count += 1
        print(f"[bootstrap] Overlaid {overlay_count:3d} files: {overlay['source']} -> {overlay['destination']}")
        total_files += overlay_count
    return total_files


def apply_patches(engine_dir: pathlib.Path, patch_files: list[pathlib.Path]):
    for patch in patch_files:
        print(f"[bootstrap] Applying {patch.name}...")
        run(["git", "apply", "--check", str(patch)], cwd=engine_dir)
        run(["git", "apply", str(patch)], cwd=engine_dir)


def write_mozconfig(work_dir: pathlib.Path, objdir: pathlib.Path, jobs: int) -> pathlib.Path:
    tpl = (PRODUCT_ROOT / "config" / "mozconfig.artifact").read_text(encoding="utf-8")
    rendered = (
        tpl.replace("@ZOAR_OBJDIR@", shlex.quote(objdir.resolve().as_posix()))
        .replace("@ZOAR_JOBS@", str(jobs))
    )
    out_path = work_dir / "mozconfig"
    out_path.write_text(rendered, encoding="utf-8")
    return out_path


def main():
    parser = argparse.ArgumentParser(description="Reconstruct Zoar Browser engine from pinned upstream + product repo")
    parser.add_argument("--work-dir", required=True, help="Directory outside product repo where engine/ and obj-zoar-artifact/ will be created")
    parser.add_argument("--upstream-url", default=None, help="Optional override URL/mirror for Firefox ESR upstream (commit SHA is still strictly verified)")
    parser.add_argument("--jobs", type=int, default=2, help="Parallel make jobs for mozconfig (default: 2)")
    parser.add_argument("--reapply", action="store_true", help="Reset an existing engine directory back to pinned upstream and reapply overlays/patches")
    args = parser.parse_args()

    work_dir = pathlib.Path(args.work_dir).resolve()
    try:
        work_dir.relative_to(PRODUCT_ROOT.resolve())
        raise SystemExit(
            f"ERROR: --work-dir ({work_dir}) must reside OUTSIDE the tracked product repository ({PRODUCT_ROOT})."
        )
    except ValueError:
        pass

    manifest = load_manifest()
    engine_cfg = manifest["engine"]
    upstream_url = args.upstream_url or engine_cfg["upstreamRepo"]
    patch_files = verify_patches(manifest)

    work_dir.mkdir(parents=True, exist_ok=True)
    engine_dir = work_dir / "engine"
    objdir = work_dir / "obj-zoar-artifact"

    prepare_upstream(
        engine_dir=engine_dir,
        upstream_url=upstream_url,
        tag=engine_cfg["upstreamTag"],
        commit=engine_cfg["upstreamCommit"],
        reapply=args.reapply,
    )
    overlay_count = apply_overlays(engine_dir, manifest)
    apply_patches(engine_dir, patch_files)
    mozconfig_path = write_mozconfig(work_dir, objdir, args.jobs)

    product_commit = "uncommitted"
    try:
        product_commit = run(["git", "rev-parse", "HEAD"], cwd=PRODUCT_ROOT, capture=True)
    except Exception:
        pass

    provenance = {
        "reconstructedAtUtc": datetime.now(timezone.utc).isoformat(),
        "productRepo": str(PRODUCT_ROOT),
        "productCommit": product_commit,
        "upstreamUrl": upstream_url,
        "upstreamTag": engine_cfg["upstreamTag"],
        "upstreamCommit": engine_cfg["upstreamCommit"],
        "artifactRevision": engine_cfg["artifactRevision"],
        "engineDir": str(engine_dir),
        "objDir": str(objdir),
        "mozconfig": str(mozconfig_path),
        "overlaidFiles": overlay_count,
        "appliedPatches": [p.name for p in patch_files],
    }
    prov_path = work_dir / "reconstruction-provenance.json"
    prov_path.write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")

    print(f"[bootstrap] Reconstruction complete! Provenance: {prov_path}")
    print(f"[bootstrap] Next step: ./scripts/build.sh --work-dir {work_dir}")


if __name__ == "__main__":
    main()
