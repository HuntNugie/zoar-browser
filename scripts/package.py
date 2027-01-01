#!/usr/bin/env python3
"""
Zoar Browser — Reproducible Native Linux Packaging Pipeline (M6-01).

Produces three Linux x86-64 distributable artifacts from a built reconstructed engine:
  1. Portable archive: zoar-browser-<version>-linux-x86_64.tar.xz (+ .sha256)
  2. Native Debian/Ubuntu package: zoar-browser_<version>-1_amd64.deb (+ .sha256)
  3. Graphical Zoar Setup installer: zoar-browser-<version>-linux-x86_64-setup.run (+ .sha256)

Key guarantees:
  - Uses official colored Hidden Path logo (zoar-hidden-path-color.svg, #403858 & #A99CD0)
    across all freedesktop hicolor icon sizes (16..256 PNG + scalable SVG).
  - Isolates Zoar profiles under ~/.local/share/zoar-browser/profiles/default
    (never reads, modifies, or deletes ~/.mozilla/firefox).
  - Disables unapproved Mozilla auto-update endpoints (policies.json + zoar-distribution.js).
  - Keeps MCP strictly default-off (zoar.mcp.isolatedTestProfile = false).
  - Preserves LICENSE, NOTICE, THIRD_PARTY_LICENSES.md, and Focus Clock PROVENANCE.md.
  - Validates .desktop files with desktop-file-validate and writes package-manifest.json.
"""

import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import tarfile
import tempfile
from datetime import datetime, timezone

PRODUCT_ROOT = pathlib.Path(__file__).resolve().parent.parent

ICON_MAP = [
    ("16x16", "default16.png"),
    ("22x22", "default22.png"),
    ("24x24", "default24.png"),
    ("32x32", "default32.png"),
    ("48x48", "default48.png"),
    ("64x64", "default64.png"),
    ("128x128", "default128.png"),
    ("256x256", "default256.png"),
]


def run(cmd, cwd=None, env=None, capture=False):
    res = subprocess.run(
        cmd,
        cwd=str(cwd) if cwd else None,
        env=env,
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


def dir_size_kb(path: pathlib.Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for fname in files:
            p = pathlib.Path(root) / fname
            if not p.is_symlink():
                total += p.stat().st_size
    return max(1, (total + 1023) // 1024)


def copy_icons(icons_hicolor_root: pathlib.Path):
    branding_root = PRODUCT_ROOT / "branding" / "unofficial"
    for size_dir, filename in ICON_MAP:
        dst = icons_hicolor_root / size_dir / "apps" / "zoar-browser.png"
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(branding_root / filename, dst)
        os.chmod(dst, 0o644)

    svg_dst = icons_hicolor_root / "scalable" / "apps" / "zoar-browser.svg"
    svg_dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(branding_root / "content" / "zoar-hidden-path-color.svg", svg_dst)
    os.chmod(svg_dst, 0o644)


def copy_docs(doc_dir: pathlib.Path):
    doc_dir.mkdir(parents=True, exist_ok=True)
    doc_sources = [
        (PRODUCT_ROOT / "LICENSE", "LICENSE"),
        (PRODUCT_ROOT / "NOTICE", "NOTICE"),
        (PRODUCT_ROOT / "THIRD_PARTY_LICENSES.md", "THIRD_PARTY_LICENSES.md"),
        (
            PRODUCT_ROOT / "src/browser/components/zoar/content/sounds/PROVENANCE.md",
            "AUDIO-PROVENANCE.md",
        ),
        (
            PRODUCT_ROOT / "src/browser/components/zoar/content/icons/LICENSE-lucide",
            "LICENSE-lucide",
        ),
        (
            PRODUCT_ROOT / "src/browser/components/zoar/content/icons/LICENSE-feather",
            "LICENSE-feather",
        ),
    ]
    for src, dst_name in doc_sources:
        dst = doc_dir / dst_name
        shutil.copy2(src, dst)
        os.chmod(dst, 0o644)


def build_linux_mcp_companion(stage: pathlib.Path, runtime_dir: pathlib.Path):
    source = PRODUCT_ROOT / "mcp-server"
    workspace = stage / "mcp-build"
    shutil.copytree(source, workspace, ignore=shutil.ignore_patterns("node_modules", "dist"))
    run(["npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=workspace)
    run(["npm", "run", "build"], cwd=workspace)
    run(["npm", "prune", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=workspace)
    dest = runtime_dir / "zoar-mcp-sidecar"
    shutil.copytree(workspace / "dist" / "src", dest / "dist" / "src")
    shutil.copytree(workspace / "node_modules", dest / "node_modules", ignore=shutil.ignore_patterns(".bin"))
    for name in ("package.json", "package-lock.json", "README.md", "IPC-CONTRACT.md"):
        shutil.copy2(workspace / name, dest / name)


def inject_runtime_overlays(runtime_dir: pathlib.Path, metadata: dict):
    pkg_linux = PRODUCT_ROOT / "packaging" / "linux"

    # Enterprise policy disabling unapproved Mozilla updates & promos
    dist_dir = runtime_dir / "distribution"
    dist_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(pkg_linux / "distribution" / "policies.json", dist_dir / "policies.json")
    os.chmod(dist_dir / "policies.json", 0o644)

    # AutoConfig distribution defaults (loaded after omni.ja and before first paint)
    pref_dir = runtime_dir / "defaults" / "pref"
    pref_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(
        pkg_linux / "defaults" / "pref" / "autoconfig.js",
        pref_dir / "autoconfig.js",
    )
    os.chmod(pref_dir / "autoconfig.js", 0o644)
    shutil.copy2(pkg_linux / "zoar.cfg", runtime_dir / "zoar.cfg")
    os.chmod(runtime_dir / "zoar.cfg", 0o644)

    # Stamp a unique package BuildID into application.ini / platform.ini so
    # in-place package upgrades always invalidate Firefox's startupCache without
    # modifying user profiles or browsing data.
    build_id = metadata.get("buildId")
    if build_id:
        for ini_name in ("application.ini", "platform.ini"):
            ini_path = runtime_dir / ini_name
            if ini_path.is_file():
                text = ini_path.read_text(encoding="utf-8")
                updated = re.sub(
                    r"(?m)^BuildID=.*$",
                    f"BuildID={build_id}",
                    text,
                )
                if updated != text:
                    ini_path.write_text(updated, encoding="utf-8")

    # Write package provenance metadata
    meta_path = runtime_dir / "zoar-package-metadata.json"
    meta_path.write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    os.chmod(meta_path, 0o644)


def find_mach_tarball(objdir: pathlib.Path) -> pathlib.Path:
    dist_dir = objdir / "dist"
    candidates = sorted(
        p
        for p in dist_dir.glob("*.tar.*")
        if not any(
            skip in p.name
            for skip in (".tests.", ".crashreporter.", ".sdk.", ".common.", "jsshell", "mozharness")
        )
    )
    if not candidates:
        raise SystemExit(f"ERROR: no packaged runtime tarball found in {dist_dir} after ./mach package")
    return candidates[-1]


def package_metadata(engine: dict, profile_isolation_dir: str) -> dict:
    product_commit = "uncommitted"
    try:
        product_commit = run(["git", "rev-parse", "HEAD"], cwd=PRODUCT_ROOT, capture=True)
    except (OSError, subprocess.CalledProcessError):
        pass

    now_utc = datetime.now(timezone.utc)
    return {
        "product": "Zoar Browser",
        "tagline": "Pure Focus",
        "version": engine["version"],
        "engine": "Firefox ESR",
        "engineVersion": engine["version"],
        "upstreamCommit": engine["upstreamCommit"],
        "productCommit": product_commit,
        "buildId": now_utc.strftime("%Y%m%d%H%M%S"),
        "primaryLogo": "branding/unofficial/content/zoar-hidden-path-color.svg",
        "profileIsolationDir": profile_isolation_dir,
        "mcpDefaultOff": True,
        "appUpdateEnabled": False,
        "packagedAtUtc": now_utc.isoformat(),
    }


def build_packages(
    work_dir: pathlib.Path, out_dir: pathlib.Path, mozbuild_state: pathlib.Path,
    skip_mach_package: bool, debian_revision: int = 1,
):
    manifest = json.loads((PRODUCT_ROOT / "engine" / "manifest.json").read_text(encoding="utf-8"))
    version = manifest["engine"]["version"]
    engine_dir = work_dir / "engine"
    objdir = work_dir / "obj-zoar-artifact"
    mozconfig = work_dir / "mozconfig"

    if not engine_dir.is_dir() or not objdir.is_dir():
        raise SystemExit(f"ERROR: built engine/objdir not found in {work_dir}. Run bootstrap.py and build.sh first.")

    if not skip_mach_package:
        print("[package] Running ./mach package to assemble clean optimized Zoar runtime...")
        env = os.environ.copy()
        env["MOZCONFIG"] = str(mozconfig)
        env["MOZBUILD_STATE_PATH"] = str(mozbuild_state)
        run(["./mach", "package"], cwd=engine_dir, env=env)

    mach_tarball = find_mach_tarball(objdir)
    print(f"[package] Using packaged runtime payload: {mach_tarball}")

    metadata = package_metadata(
        manifest["engine"], "${XDG_DATA_HOME:-$HOME/.local/share}/zoar-browser/profiles/default"
    )
    product_commit = metadata["productCommit"]

    out_dir.mkdir(parents=True, exist_ok=True)
    pkg_linux = PRODUCT_ROOT / "packaging" / "linux"
    desktop_tpl = (pkg_linux / "zoar-browser.desktop.in").read_text(encoding="utf-8")

    with tempfile.TemporaryDirectory(prefix="zoar-pkg-stage-") as tmp:
        stage = pathlib.Path(tmp)
        extracted = stage / "extracted"
        extracted.mkdir()
        run(["tar", "-xf", str(mach_tarball), "-C", str(extracted)])

        # mach package extracts into a single top-level directory (e.g. firefox/)
        subdirs = [p for p in extracted.iterdir() if p.is_dir()]
        if len(subdirs) != 1:
            raise SystemExit(f"ERROR: unexpected archive layout in {mach_tarball}: {subdirs}")
        base_runtime = subdirs[0]
        build_linux_mcp_companion(stage, base_runtime)

        # ------------------------------------------------------------------
        # 1. Portable Distributable Archive (.tar.xz)
        # ------------------------------------------------------------------
        portable_root = stage / "portable" / "zoar-browser"
        portable_lib = portable_root / "lib"
        portable_root.mkdir(parents=True)
        shutil.copytree(base_runtime, portable_lib, symlinks=True)
        inject_runtime_overlays(portable_lib, metadata)

        launcher_dst = portable_root / "zoar-browser"
        shutil.copy2(pkg_linux / "zoar-browser-launcher.sh", launcher_dst)
        os.chmod(launcher_dst, 0o755)

        for script_name in ("install-user.sh", "uninstall-user.sh"):
            s_dst = portable_root / script_name
            shutil.copy2(pkg_linux / script_name, s_dst)
            os.chmod(s_dst, 0o755)

        (portable_root / "share" / "applications").mkdir(parents=True)
        shutil.copy2(
            pkg_linux / "zoar-browser.desktop.in",
            portable_root / "share" / "applications" / "zoar-browser.desktop.in",
        )
        portable_desktop = portable_root / "share" / "applications" / "zoar-browser.desktop"
        portable_desktop.write_text(
            desktop_tpl.replace("@ZOAR_EXEC@", "zoar-browser"), encoding="utf-8"
        )
        os.chmod(portable_desktop, 0o644)
        run(["desktop-file-validate", str(portable_desktop)])

        copy_icons(portable_root / "share" / "icons" / "hicolor")
        copy_docs(portable_root / "licenses")
        shutil.copy2(PRODUCT_ROOT / "LICENSE", portable_root / "LICENSE")
        shutil.copy2(PRODUCT_ROOT / "NOTICE", portable_root / "NOTICE")

        (portable_root / "README-PORTABLE.txt").write_text(
            "Zoar Browser — Pure Focus (Portable Linux x86-64)\n"
            "===================================================\n\n"
            "Run directly:\n"
            "  ./zoar-browser\n\n"
            "Register desktop launcher & icons for current user (rootless):\n"
            "  ./install-user.sh\n\n"
            "Remove desktop launcher & icons (preserves user profiles):\n"
            "  ./uninstall-user.sh\n\n"
            "Profiles are isolated from Mozilla Firefox under:\n"
            "  ~/.local/share/zoar-browser/profiles/default\n",
            encoding="utf-8",
        )

        tar_name = f"zoar-browser-{version}-linux-x86_64.tar.xz"
        tar_path = out_dir / tar_name
        print(f"[package] Building portable archive: {tar_path}...")
        run(
            [
                "tar",
                "--sort=name",
                "--owner=0",
                "--group=0",
                "--numeric-owner",
                "-cJf",
                str(tar_path),
                "-C",
                str(stage / "portable"),
                "zoar-browser",
            ]
        )
        tar_sha = sha256_file(tar_path)
        (out_dir / f"{tar_name}.sha256").write_text(f"{tar_sha}  {tar_name}\n", encoding="utf-8")

        # ------------------------------------------------------------------
        # 2. Native Debian / Ubuntu Package (.deb)
        # ------------------------------------------------------------------
        deb_root = stage / "deb-root"
        opt_root = deb_root / "opt" / "zoar-browser"
        opt_lib = opt_root / "lib"
        opt_root.mkdir(parents=True)
        shutil.copytree(base_runtime, opt_lib, symlinks=True)
        inject_runtime_overlays(opt_lib, metadata)

        deb_launcher = opt_root / "zoar-browser"
        shutil.copy2(pkg_linux / "zoar-browser-launcher.sh", deb_launcher)
        os.chmod(deb_launcher, 0o755)

        usr_bin = deb_root / "usr" / "bin"
        usr_bin.mkdir(parents=True)
        os.symlink("/opt/zoar-browser/zoar-browser", usr_bin / "zoar-browser")

        usr_apps = deb_root / "usr" / "share" / "applications"
        usr_apps.mkdir(parents=True)
        deb_desktop = usr_apps / "zoar-browser.desktop"
        deb_desktop.write_text(
            desktop_tpl.replace("@ZOAR_EXEC@", "/usr/bin/zoar-browser"), encoding="utf-8"
        )
        os.chmod(deb_desktop, 0o644)
        run(["desktop-file-validate", str(deb_desktop)])

        copy_icons(deb_root / "usr" / "share" / "icons" / "hicolor")
        deb_doc = deb_root / "usr" / "share" / "doc" / "zoar-browser"
        copy_docs(deb_doc)
        shutil.copy2(pkg_linux / "debian" / "copyright", deb_doc / "copyright")
        os.chmod(deb_doc / "copyright", 0o644)

        installed_kb = dir_size_kb(deb_root)
        debian_dir = deb_root / "DEBIAN"
        debian_dir.mkdir(parents=True)
        control_tpl = (pkg_linux / "debian" / "control.in").read_text(encoding="utf-8")
        (debian_dir / "control").write_text(
            control_tpl.replace("@VERSION@", version)
            .replace("@DEBIAN_REVISION@", str(debian_revision))
            .replace("@INSTALLED_SIZE_KB@", str(installed_kb)),
            encoding="utf-8",
        )
        os.chmod(debian_dir / "control", 0o644)
        for maint_script in ("postinst", "postrm"):
            dst = debian_dir / maint_script
            shutil.copy2(pkg_linux / "debian" / maint_script, dst)
            os.chmod(dst, 0o755)

        deb_name = f"zoar-browser_{version}-{debian_revision}_amd64.deb"
        deb_path = out_dir / deb_name
        print(f"[package] Building native Debian package: {deb_path}...")
        run(["dpkg-deb", "--root-owner-group", "--build", str(deb_root), str(deb_path)])
        deb_sha = sha256_file(deb_path)
        (out_dir / f"{deb_name}.sha256").write_text(f"{deb_sha}  {deb_name}\n", encoding="utf-8")

        # ------------------------------------------------------------------
        # 3. Graphical Zoar Setup Installer (.run)
        # ------------------------------------------------------------------
        setup_src = pkg_linux / "setup"
        setup_bundle_dir = stage / "setup-bundle"
        setup_bundle_dir.mkdir(parents=True)
        shutil.copy2(setup_src / "zoar_setup.py", setup_bundle_dir / "zoar_setup.py")
        shutil.copy2(setup_src / "installer_core.py", setup_bundle_dir / "installer_core.py")
        os.chmod(setup_bundle_dir / "zoar_setup.py", 0o755)
        os.chmod(setup_bundle_dir / "installer_core.py", 0o644)
        shutil.copy2(
            PRODUCT_ROOT / "branding" / "unofficial" / "content" / "zoar-hidden-path-color.svg",
            setup_bundle_dir / "zoar-hidden-path-color.svg",
        )
        setup_assets_src = setup_src / "assets"
        bundle_members = [
            "zoar_setup.py",
            "installer_core.py",
            "zoar-hidden-path-color.svg",
            "NOTICE",
        ]
        if setup_assets_src.is_dir():
            shutil.copytree(setup_assets_src, setup_bundle_dir / "assets")
            for asset_file in (setup_bundle_dir / "assets").rglob("*"):
                if asset_file.is_file():
                    os.chmod(asset_file, 0o644)
            bundle_members.append("assets")
        shutil.copy2(PRODUCT_ROOT / "NOTICE", setup_bundle_dir / "NOTICE")
        shutil.copy2(tar_path, setup_bundle_dir / tar_name)
        bundle_members.append(tar_name)

        setup_inner_tar = stage / "setup-bundle.tar"
        run(
            [
                "tar",
                "--sort=name",
                "--owner=0",
                "--group=0",
                "--numeric-owner",
                "-cf",
                str(setup_inner_tar),
                "-C",
                str(setup_bundle_dir),
                *bundle_members,
            ]
        )

        stub_tpl = (setup_src / "setup-stub.sh").read_text(encoding="utf-8")
        stub_rendered = (
            stub_tpl.replace("@ZOAR_VERSION@", version)
            .replace("@PAYLOAD_SHA256@", tar_sha)
            .replace("@PAYLOAD_FILENAME@", tar_name)
        )
        if not stub_rendered.endswith("\n"):
            stub_rendered += "\n"

        setup_name = f"zoar-browser-{version}-linux-x86_64-setup.run"
        setup_path = out_dir / setup_name
        print(f"[package] Building graphical Zoar Setup installer: {setup_path}...")
        with setup_path.open("wb") as out_f:
            out_f.write(stub_rendered.encode("utf-8"))
            with setup_inner_tar.open("rb") as in_f:
                shutil.copyfileobj(in_f, out_f, length=1024 * 1024)
        os.chmod(setup_path, 0o755)

        # Self-verify the assembled .run installer immediately
        run([str(setup_path), "--verify-only"])
        setup_sha = sha256_file(setup_path)
        (out_dir / f"{setup_name}.sha256").write_text(f"{setup_sha}  {setup_name}\n", encoding="utf-8")

    pkg_manifest = {
        "product": "Zoar Browser",
        "version": version,
        "architecture": "linux-x86_64",
        "upstreamCommit": manifest["engine"]["upstreamCommit"],
        "productCommit": product_commit,
        "buildId": metadata["buildId"],
        "desktopFileValidated": True,
        "primaryLogo": "branding/unofficial/content/zoar-hidden-path-color.svg",
        "artifacts": [
            {
                "format": "portable-tar-xz",
                "file": tar_name,
                "path": str(tar_path.resolve()),
                "bytes": tar_path.stat().st_size,
                "sha256": tar_sha,
            },
            {
                "format": "debian-deb",
                "file": deb_name,
                "path": str(deb_path.resolve()),
                "bytes": deb_path.stat().st_size,
                "sha256": deb_sha,
                "installedSizeKiB": installed_kb,
            },
            {
                "format": "graphical-setup-run",
                "file": setup_name,
                "path": str(setup_path.resolve()),
                "bytes": setup_path.stat().st_size,
                "sha256": setup_sha,
                "embeddedPayloadSha256": tar_sha,
                "toolkit": "GTK4 + GSK4 (PyGObject)",
            },
        ],
    }
    manifest_out = out_dir / "package-manifest.json"
    manifest_out.write_text(json.dumps(pkg_manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(pkg_manifest, indent=2))


def main():
    parser = argparse.ArgumentParser(description="Build reproducible Linux x86-64 Zoar Browser packages")
    parser.add_argument("--work-dir", required=True, help="Reconstructed & built Zoar work directory")
    parser.add_argument("--out-dir", required=True, help="Output directory for distributable artifacts (outside repo)")
    parser.add_argument("--debian-revision", type=int, default=1, help="Package revision for APT upgrade ordering")
    parser.add_argument(
        "--mozbuild-state",
        default=os.environ.get("MOZBUILD_STATE_PATH", str(pathlib.Path.home() / ".mozbuild")),
        help="Path to .mozbuild state directory",
    )
    parser.add_argument(
        "--skip-mach-package",
        action="store_true",
        help="Reuse existing ./mach package tarball in objdir/dist/",
    )
    args = parser.parse_args()
    if args.debian_revision < 1:
        parser.error("--debian-revision must be a positive integer")

    out_dir = pathlib.Path(args.out_dir).resolve()
    try:
        out_dir.relative_to(PRODUCT_ROOT.resolve())
        raise SystemExit(f"ERROR: --out-dir ({out_dir}) must reside OUTSIDE the product repository ({PRODUCT_ROOT}).")
    except ValueError:
        pass

    build_packages(
        work_dir=pathlib.Path(args.work_dir).resolve(),
        out_dir=out_dir,
        mozbuild_state=pathlib.Path(args.mozbuild_state).resolve(),
        skip_mach_package=args.skip_mach_package,
        debian_revision=args.debian_revision,
    )


if __name__ == "__main__":
    main()
