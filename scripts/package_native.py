#!/usr/bin/env python3
"""Package a Zoar Mach artifact build on Windows or macOS for QA."""

import argparse
import json
import os
import pathlib
import platform
import plistlib
import re
import shutil
import struct
import tarfile
import tempfile
import zipfile

from package import (
    PRODUCT_ROOT,
    copy_docs,
    find_mach_tarball,
    inject_runtime_overlays,
    package_metadata,
    run,
    sha256_file,
)

BRANDING = PRODUCT_ROOT / "branding/unofficial"
SETUP_ASSETS = PRODUCT_ROOT / "packaging/linux/setup/assets"


def write_windows_icon(path: pathlib.Path) -> None:
    # Preserve the approved artwork at each size. Modern Windows supports PNG
    # resources inside ICO, including the 256 pixel frame.
    sizes = (16, 24, 32, 48, 64, 128, 256)
    images = [(BRANDING / f"default{size}.png").read_bytes() for size in sizes]
    header = struct.pack("<HHH", 0, 1, len(sizes))
    directory = bytearray()
    offset = len(header) + 16 * len(sizes)
    for size, png in zip(sizes, images):
        dimension = size % 256
        directory.extend(struct.pack("<BBBBHHII", dimension, dimension, 0, 0, 1, 32, len(png), offset))
        offset += len(png)
    path.write_bytes(header + directory + b"".join(images))


def write_mac_icon(path: pathlib.Path) -> None:
    chunks = bytearray()
    for kind, size in ((b"icp4", 16), (b"icp5", 32), (b"icp6", 64), (b"ic07", 128), (b"ic08", 256)):
        png = (BRANDING / f"default{size}.png").read_bytes()
        chunks.extend(struct.pack(">4sI", kind, 8 + len(png)) + png)
    path.write_bytes(struct.pack(">4sI", b"icns", 8 + len(chunks)) + chunks)


def windows_machine(path: pathlib.Path) -> int:
    with path.open("rb") as binary:
        dos = binary.read(64)
        if len(dos) == 64 and dos.startswith(b"MZ"):
            binary.seek(struct.unpack_from("<I", dos, 60)[0])
            pe = binary.read(6)
            if len(pe) == 6 and pe[:4] == b"PE\x00\x00":
                return struct.unpack_from("<H", pe, 4)[0]
    raise ValueError(f"Expected a Windows PE executable at {path}")


def build_windows_setup(source, stage, icon, install_engine, artifact):
    compiler = pathlib.Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    framework = pathlib.Path(os.environ["ProgramFiles(x86)"]) / (
        "Reference Assemblies/Microsoft/Framework/.NETFramework/v4.8"
    )
    references = (
        "mscorlib", "System", "System.Core", "System.IO.Compression", "System.Xaml",
        "WindowsBase", "PresentationCore", "PresentationFramework", "UIAutomationTypes",
    )
    rotation = stage / "logo-motion.zip"
    with zipfile.ZipFile(rotation, "w") as archive:
        for frame in sorted(SETUP_ASSETS.glob("logo3d-*.png")):
            archive.write(frame, frame.name)
    resources = {
        "zoar-install-engine.exe": install_engine,
        "aurora-dark.zip": SETUP_ASSETS / "aurora-dark.zip",
        "aurora-light.zip": SETUP_ASSETS / "aurora-light.zip",
        "hidden-path.png": BRANDING / "default256.png",
        "logo-motion.zip": rotation,
    }
    run([
        str(compiler), "/nologo", "/noconfig", "/nostdlib+", "/target:winexe", "/platform:x64",
        "/optimize+", f"/out:{artifact}", f"/win32icon:{icon}", f"/win32manifest:{source / 'setup.manifest'}",
        *(f"/reference:{framework / (name + '.dll')}" for name in references),
        *(f"/resource:{path},{name},private" for name, path in resources.items()),
        str(source / "ZoarSetup.cs"), str(source / "SetupArt.cs"),
    ])
    if windows_machine(artifact) != 0x8664:
        raise ValueError("Zoar Setup is not an x86-64 executable")


def prepare_windows_runtime(runtime: pathlib.Path) -> None:
    with zipfile.ZipFile(runtime / "omni.ja") as modules:
        if "modules/UpdateServiceStub.sys.mjs" not in modules.namelist():
            raise ValueError("The Windows runtime is missing the startup module required by xul.dll")

    # Keep the XPCOM startup modules required by the pinned artifact while the
    # installed package retains its disabled-update policy and has no updater.
    (runtime / "updater.exe").unlink(missing_ok=True)
    for filename in ("maintenanceservice.exe", "maintenanceservice_installer.exe", "default-browser-agent.exe"):
        if (runtime / filename).exists():
            raise ValueError(f"Unexpected agent or service in the Zoar Windows runtime: {filename}")


def package_windows(objdir: pathlib.Path, stage: pathlib.Path, out_dir: pathlib.Path, engine: dict):
    source = PRODUCT_ROOT / "packaging/windows"
    config = json.loads((source / "installer-config.json").read_text(encoding="utf-8"))
    dist = objdir / "dist"
    candidates = sorted(dist.glob(f"firefox-{engine['version']}.en-US.win64.zip"))
    if len(candidates) != 1:
        raise ValueError(f"Expected exactly one Windows x64 Mach browser ZIP in {dist}")

    unpacked = stage / "unpacked"
    with zipfile.ZipFile(candidates[0]) as archive:
        for entry in archive.infolist():
            relative = pathlib.PurePosixPath(entry.filename)
            if (
                not relative.parts
                or relative.is_absolute()
                or relative.parts[0] != "firefox"
                or ".." in relative.parts
                or "\\" in entry.filename
            ):
                raise ValueError(f"Unexpected path in Windows browser ZIP: {entry.filename}")
        archive.extractall(unpacked)
    runtime = unpacked / "firefox"
    if windows_machine(runtime / "firefox.exe") != 0x8664:
        raise ValueError("The packaged Gecko runtime is not x86-64")
    prepare_windows_runtime(runtime)

    payload = stage / "payload"
    payload.mkdir()
    runtime = runtime.rename(payload / "runtime")
    metadata = package_metadata(engine, config["isolatedProfileDir"])
    inject_runtime_overlays(runtime, metadata)
    copy_docs(payload / "licenses")

    launcher_dir = stage / "launcher"
    launcher_dir.mkdir()
    shutil.copyfile(source / "launcher.go", launcher_dir / "main.go")
    icon = launcher_dir / "zoar.ico"
    write_windows_icon(icon)
    poster = stage / "aurora.png"
    source_poster = stage / "aurora.jpg"
    with zipfile.ZipFile(SETUP_ASSETS / "aurora-dark.zip") as aurora:
        source_poster.write_bytes(aurora.read("0000.jpg"))
    run([os.environ.get("ZOAR_MAGICK", "magick"), str(source_poster), "-resize", "328x628^",
         "-gravity", "center", "-extent", "328x628", str(poster)])
    (launcher_dir / "launcher.rc").write_text('1 ICON "zoar.ico"\n', encoding="ascii")
    run([os.environ.get("ZOAR_WINDRES", "windres"), "-F", "pe-x86-64", "launcher.rc", "launcher.syso"], cwd=launcher_dir)
    go_env = {**os.environ, "GO111MODULE": "off", "GOOS": "windows", "GOARCH": "amd64", "CGO_ENABLED": "0"}
    launcher = payload / config["executableName"]
    run([os.environ.get("ZOAR_GO", "go"), "build", "-trimpath", "-buildvcs=false",
         "-ldflags=-H=windowsgui", "-o", str(launcher), "."], cwd=launcher_dir, env=go_env)
    if windows_machine(launcher) != 0x8664:
        raise ValueError("The installed launcher is not x86-64")

    run([os.environ.get("ZOAR_ISCC", "ISCC.exe"), f"/DZoarVersion={engine['version']}",
         f"/DStageDir={payload}", f"/DOutputDir={stage}", f"/DAppIcon={icon}",
         f"/DWizardPoster={poster}", f"/DWizardLogo={BRANDING / 'default64.png'}",
         str(source / "zoar-setup.iss")])
    artifact = out_dir / f"zoar-browser-{engine['version']}-windows-x86_64-setup.exe"
    build_windows_setup(source, stage, icon, stage / "zoar-install-engine.exe", artifact)
    return artifact, metadata


def package_macos(objdir: pathlib.Path, stage: pathlib.Path, out_dir: pathlib.Path, engine: dict, arch: str):
    source = PRODUCT_ROOT / "packaging/macos"
    with (source / "Info.plist.in").open("rb") as file:
        branding = plistlib.load(file)
    image_root = stage / "dmg"
    image_root.mkdir()
    with tarfile.open(find_mach_tarball(objdir)) as archive:
        archive.extractall(image_root, filter="data")
    bundles = list(image_root.glob("*.app"))
    if len(bundles) != 1:
        raise ValueError("Expected one generated .app in the Mach archive")
    bundle = bundles[0]
    if bundle.name != "Zoar Browser.app":
        bundle = bundle.rename(image_root / "Zoar Browser.app")
    contents = bundle / "Contents"
    resources = contents / "Resources"
    plist_path = contents / "Info.plist"
    with plist_path.open("rb") as file:
        plist = plistlib.load(file)
    if plist.get("CFBundleExecutable") != "firefox":
        raise ValueError("The Mach bundle does not contain the expected Gecko executable")
    mach_binary = contents / "MacOS/firefox"
    if run(["lipo", "-archs", str(mach_binary)], capture=True).split() != [arch]:
        raise ValueError(f"The Mach bundle does not match the requested {arch} architecture")
    metadata = package_metadata(engine, branding["ZoarProfileDirectory"])
    inject_runtime_overlays(resources, metadata)
    copy_docs(resources / "licenses")
    launcher = contents / "MacOS" / branding["CFBundleExecutable"]
    shutil.copyfile(source / "zoar-browser", launcher)
    launcher.chmod(0o755)
    write_mac_icon(resources / branding["CFBundleIconFile"])
    for key in ("CFBundleIdentifier", "CFBundleDisplayName", "CFBundleName",
                "CFBundleExecutable", "CFBundleIconFile"):
        plist[key] = branding[key]
    plist.pop("CFBundleIconName", None)
    with plist_path.open("wb") as file:
        plistlib.dump(plist, file)
    run(["plutil", "-lint", str(plist_path)])
    (image_root / "Applications").symlink_to("/Applications")
    artifact = out_dir / f"zoar-browser-{engine['version']}-macos-{arch}.dmg"
    run(["hdiutil", "create", "-quiet", "-format", "UDZO", "-srcfolder", str(image_root),
         "-volname", "Zoar Browser", str(artifact)])
    run(["hdiutil", "verify", str(artifact)])
    return artifact, metadata


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-dir", required=True, type=pathlib.Path)
    parser.add_argument("--out-dir", required=True, type=pathlib.Path)
    args = parser.parse_args()
    work_dir, out_dir = args.work_dir.resolve(), args.out_dir.resolve()
    if out_dir.is_relative_to(PRODUCT_ROOT):
        parser.error("--out-dir must be outside the product repository")
    engine = json.loads((PRODUCT_ROOT / "engine/manifest.json").read_text(encoding="utf-8"))["engine"]
    reconstruction = json.loads((work_dir / "reconstruction-provenance.json").read_text(encoding="utf-8"))
    if reconstruction["upstreamCommit"] != engine["upstreamCommit"]:
        parser.error("Mach workspace engine does not match the product pin")
    if reconstruction["productCommit"] != run(["git", "rev-parse", "HEAD"], cwd=PRODUCT_ROOT, capture=True):
        parser.error("Mach workspace was reconstructed from a different product commit")
    if not re.fullmatch(r"\d+\.\d+\.\d+", engine["version"]):
        parser.error("Expected a three-part engine version")
    objdir = work_dir / "obj-zoar-artifact"
    out_dir.mkdir(parents=True, exist_ok=True)
    machine = platform.machine().lower()
    with tempfile.TemporaryDirectory(prefix="zoar-native-", dir=work_dir) as tmp:
        stage = pathlib.Path(tmp)
        if platform.system() == "Windows" and machine in ("amd64", "x86_64"):
            artifact, metadata = package_windows(objdir, stage, out_dir, engine)
            target = "windows-x86_64"
        elif platform.system() == "Darwin" and machine in ("arm64", "x86_64"):
            artifact, metadata = package_macos(objdir, stage, out_dir, engine, machine)
            target = f"macos-{machine}"
        else:
            parser.error("Run on Windows x86-64 or a supported native macOS runner")
    sha = sha256_file(artifact)
    (out_dir / f"{artifact.name}.sha256").write_text(f"{sha}  {artifact.name}\n", encoding="utf-8")
    manifest = {
        **metadata,
        "architecture": target,
        "classification": "qa",
        "artifacts": [{"file": artifact.name, "bytes": artifact.stat().st_size, "sha256": sha}],
    }
    (out_dir / "package-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
