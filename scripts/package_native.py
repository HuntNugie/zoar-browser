#!/usr/bin/env python3
"""Package a Zoar Mach artifact build on Windows or macOS for QA."""

import argparse
import ctypes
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
    # Copy the pre-verified multi-size Zoar Hidden Path ICO (32-bit BGRA DIB for
    # 16..128 px and PNG for 256 px) so executable resources, chrome window
    # icons, shortcuts, and Zoar Setup share identical byte-exact artwork.
    shutil.copyfile(BRANDING / "firefox.ico", path)


def parse_windows_ico(ico_bytes: bytes) -> list[tuple[bytes, bytes]]:
    if len(ico_bytes) < 6:
        raise ValueError("Invalid ICO header")
    reserved, icon_type, count = struct.unpack_from("<HHH", ico_bytes, 0)
    if reserved != 0 or icon_type != 1 or count < 1:
        raise ValueError(f"Unsupported ICO header: reserved={reserved}, type={icon_type}, count={count}")
    frames: list[tuple[bytes, bytes]] = []
    for index in range(count):
        entry_offset = 6 + index * 16
        entry_prefix = ico_bytes[entry_offset : entry_offset + 12]
        size, data_offset = struct.unpack_from("<II", ico_bytes, entry_offset + 8)
        payload = ico_bytes[data_offset : data_offset + size]
        if len(payload) != size:
            raise ValueError(f"Truncated ICO frame {index}")
        frames.append((entry_prefix, payload))
    return frames


def patch_windows_pe_icons(exe_path: pathlib.Path, ico_path: pathlib.Path) -> None:
    """Replace inherited Firefox Win32 PE icon resources in an artifact runtime."""
    # Verify unsigned PE before modifying resources (artifact builds are unsigned).
    with exe_path.open("rb") as binary:
        dos = binary.read(64)
        pe_offset = struct.unpack_from("<I", dos, 60)[0]
        binary.seek(pe_offset + 24)
        opt_magic = struct.unpack("<H", binary.read(2))[0]
        # DataDirectory[4] is the Authenticode Security directory.
        sec_offset = pe_offset + 24 + (112 if opt_magic == 0x20B else 96) + 4 * 8
        binary.seek(sec_offset)
        sec_rva, sec_size = struct.unpack("<II", binary.read(8))
        if sec_rva != 0 or sec_size != 0:
            raise ValueError(f"Refusing to patch Authenticode-signed binary: {exe_path}")

    frames = parse_windows_ico(ico_path.read_bytes())
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    LOAD_LIBRARY_AS_DATAFILE = 0x00000002
    LOAD_LIBRARY_AS_IMAGE_RESOURCE = 0x00000020
    RT_ICON = ctypes.c_void_p(3)
    RT_GROUP_ICON = ctypes.c_void_p(14)
    PRESERVED_GROUPS = {6}  # IDI_DOCUMENT_PDF is a neutral PDF icon.
    REQUIRED_GROUPS = (1, 2, 3, 4, 5, 32512)  # IDI_APPICON..IDI_PBMODE + IDI_APPLICATION

    kernel32.LoadLibraryExW.restype = ctypes.c_void_p
    kernel32.LoadLibraryExW.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_uint32]
    kernel32.FreeLibrary.restype = ctypes.c_int
    kernel32.FreeLibrary.argtypes = [ctypes.c_void_p]
    kernel32.FindResourceExW.restype = ctypes.c_void_p
    kernel32.FindResourceExW.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint16]
    kernel32.LoadResource.restype = ctypes.c_void_p
    kernel32.LoadResource.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    kernel32.LockResource.restype = ctypes.c_void_p
    kernel32.LockResource.argtypes = [ctypes.c_void_p]
    kernel32.SizeofResource.restype = ctypes.c_uint32
    kernel32.SizeofResource.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
    kernel32.BeginUpdateResourceW.restype = ctypes.c_void_p
    kernel32.BeginUpdateResourceW.argtypes = [ctypes.c_wchar_p, ctypes.c_int]
    kernel32.UpdateResourceW.restype = ctypes.c_int
    kernel32.UpdateResourceW.argtypes = [
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint16, ctypes.c_void_p, ctypes.c_uint32,
    ]
    kernel32.EndUpdateResourceW.restype = ctypes.c_int
    kernel32.EndUpdateResourceW.argtypes = [ctypes.c_void_p, ctypes.c_int]

    ENUMRESNAMEPROC = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)
    ENUMRESLANGPROC = ctypes.WINFUNCTYPE(
        ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint16, ctypes.c_void_p
    )
    kernel32.EnumResourceNamesW.restype = ctypes.c_int
    kernel32.EnumResourceNamesW.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ENUMRESNAMEPROC, ctypes.c_void_p]
    kernel32.EnumResourceLanguagesW.restype = ctypes.c_int
    kernel32.EnumResourceLanguagesW.argtypes = [
        ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ENUMRESLANGPROC, ctypes.c_void_p
    ]

    def decode_res_id(raw_name: int):
        return raw_name if (raw_name >> 16) == 0 else ctypes.wstring_at(raw_name)

    def to_res_arg(res_id):
        if isinstance(res_id, int):
            return ctypes.c_void_p(res_id), None
        buf = ctypes.create_unicode_buffer(res_id)
        return ctypes.cast(buf, ctypes.c_void_p), buf

    def read_res_bytes(module: int, rtype: ctypes.c_void_p, res_id, lang: int) -> bytes:
        res_ptr, _keepalive = to_res_arg(res_id)
        hres = kernel32.FindResourceExW(module, rtype, res_ptr, lang)
        if not hres:
            raise ctypes.WinError(ctypes.get_last_error())
        size = kernel32.SizeofResource(module, hres)
        hmem = kernel32.LoadResource(module, hres)
        ptr = kernel32.LockResource(hmem)
        return ctypes.string_at(ptr, size)

    existing_groups: list[tuple[int | str, int]] = []
    existing_icons: list[tuple[int | str, int]] = []
    preserved_icon_ids: set[int] = set()

    module = kernel32.LoadLibraryExW(str(exe_path), None, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE)
    if not module:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        def collect(rtype: ctypes.c_void_p, dest: list[tuple[int | str, int]]) -> None:
            names: list[int | str] = []

            @ENUMRESNAMEPROC
            def on_name(_mod, _typ, name, _param):
                names.append(decode_res_id(name))
                return 1

            kernel32.EnumResourceNamesW(module, rtype, on_name, None)
            for name in names:
                @ENUMRESLANGPROC
                def on_lang(_mod, _typ, _name, lang, _param):
                    dest.append((name, int(lang)))
                    return 1

                res_ptr, _keepalive = to_res_arg(name)
                kernel32.EnumResourceLanguagesW(module, rtype, res_ptr, on_lang, None)

        collect(RT_GROUP_ICON, existing_groups)
        collect(RT_ICON, existing_icons)

        for name, lang in existing_groups:
            if name in PRESERVED_GROUPS:
                blob = read_res_bytes(module, RT_GROUP_ICON, name, lang)
                if len(blob) >= 6:
                    _, _, cnt = struct.unpack_from("<HHH", blob, 0)
                    for i in range(cnt):
                        if 6 + (i + 1) * 14 <= len(blob):
                            icon_id = struct.unpack_from("<H", blob, 6 + i * 14 + 12)[0]
                            preserved_icon_ids.add(icon_id)
    finally:
        kernel32.FreeLibrary(module)

    target_langs = sorted({lang for name, lang in existing_groups if name not in PRESERVED_GROUPS}) or [1033]
    primary_lang = target_langs[0]
    first_icon_id = max(preserved_icon_ids, default=0) + 1

    group_entries = bytearray(struct.pack("<HHH", 0, 1, len(frames)))
    for idx, (entry_prefix, _payload) in enumerate(frames):
        group_entries.extend(entry_prefix + struct.pack("<H", first_icon_id + idx))
    group_blob = bytes(group_entries)

    target_groups: list[tuple[int | str, int]] = []
    seen_group_keys: set[tuple[int | str, int]] = set()
    for name, lang in existing_groups:
        if name in PRESERVED_GROUPS:
            continue
        key = (name, lang)
        if key not in seen_group_keys:
            seen_group_keys.add(key)
            target_groups.append(key)
    for req_id in REQUIRED_GROUPS:
        if not any(name == req_id for name, _ in target_groups):
            target_groups.append((req_id, primary_lang))

    update_handle = kernel32.BeginUpdateResourceW(str(exe_path), False)
    if not update_handle:
        raise ctypes.WinError(ctypes.get_last_error())
    committed = False
    try:
        for name, lang in existing_icons:
            if isinstance(name, int) and name in preserved_icon_ids:
                continue
            res_ptr, _keepalive = to_res_arg(name)
            if not kernel32.UpdateResourceW(update_handle, RT_ICON, res_ptr, lang, None, 0):
                raise ctypes.WinError(ctypes.get_last_error())
        for name, lang in existing_groups:
            if name in PRESERVED_GROUPS:
                continue
            res_ptr, _keepalive = to_res_arg(name)
            if not kernel32.UpdateResourceW(update_handle, RT_GROUP_ICON, res_ptr, lang, None, 0):
                raise ctypes.WinError(ctypes.get_last_error())

        icon_langs = sorted({lang for _, lang in target_groups})
        for lang in icon_langs:
            for idx, (_entry_prefix, payload) in enumerate(frames):
                buf = ctypes.create_string_buffer(payload, len(payload))
                if not kernel32.UpdateResourceW(
                    update_handle, RT_ICON, ctypes.c_void_p(first_icon_id + idx), lang, buf, len(payload)
                ):
                    raise ctypes.WinError(ctypes.get_last_error())

        gbuf = ctypes.create_string_buffer(group_blob, len(group_blob))
        for name, lang in target_groups:
            res_ptr, _keepalive = to_res_arg(name)
            if not kernel32.UpdateResourceW(
                update_handle, RT_GROUP_ICON, res_ptr, lang, gbuf, len(group_blob)
            ):
                raise ctypes.WinError(ctypes.get_last_error())

        if not kernel32.EndUpdateResourceW(update_handle, False):
            raise ctypes.WinError(ctypes.get_last_error())
        committed = True
    finally:
        if not committed:
            kernel32.EndUpdateResourceW(update_handle, True)

    # Verify the patched executable immediately so no Firefox icon can survive.
    verify_mod = kernel32.LoadLibraryExW(str(exe_path), None, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE)
    if not verify_mod:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        for req_id in (1, 5, 32512):
            matching_langs = [lang for name, lang in target_groups if name == req_id]
            if not matching_langs:
                raise ValueError(f"Missing required icon group {req_id} in {exe_path}")
            lang = matching_langs[0]
            actual_group = read_res_bytes(verify_mod, RT_GROUP_ICON, req_id, lang)
            if actual_group != group_blob:
                raise ValueError(f"Icon group {req_id} mismatch in {exe_path}")
            for idx, (_prefix, expected_payload) in enumerate(frames):
                actual_frame = read_res_bytes(verify_mod, RT_ICON, first_icon_id + idx, lang)
                if actual_frame != expected_payload:
                    raise ValueError(f"Icon frame {first_icon_id + idx} mismatch in {exe_path}")
    finally:
        kernel32.FreeLibrary(verify_mod)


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


def build_windows_mcp_companion(stage: pathlib.Path, runtime: pathlib.Path, source: pathlib.Path) -> None:
    """Build and bundle the hardened Windows named-pipe helper and Node MCP sidecar."""
    go_exe = os.environ.get("ZOAR_GO", "go")
    pipe_src = source / "mcp-pipe"
    pipe_out = runtime / "zoar-mcp-pipe.exe"
    go_env = {**os.environ, "GOOS": "windows", "GOARCH": "amd64", "CGO_ENABLED": "0"}
    run([go_exe, "build", "-trimpath", "-buildvcs=false", "-o", str(pipe_out), "./cmd/zoar-mcp-pipe"],
        cwd=pipe_src, env=go_env)
    if windows_machine(pipe_out) != 0x8664:
        raise ValueError("zoar-mcp-pipe.exe is not an x86-64 executable")

    npm_cmd = shutil.which("npm.cmd") or shutil.which("npm") or "npm"
    mcp_src = PRODUCT_ROOT / "mcp-server"
    workspace = stage / "mcp-build-win"
    shutil.copytree(mcp_src, workspace, ignore=shutil.ignore_patterns("node_modules", "dist"))
    run([npm_cmd, "ci", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=workspace)
    run([npm_cmd, "run", "build"], cwd=workspace)
    run([npm_cmd, "prune", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], cwd=workspace)
    dest = runtime / "zoar-mcp-sidecar"
    shutil.copytree(workspace / "dist" / "src", dest / "dist" / "src")
    shutil.copytree(workspace / "node_modules", dest / "node_modules", ignore=shutil.ignore_patterns(".bin"))
    for name in ("package.json", "package-lock.json", "README.md", "IPC-CONTRACT.md"):
        shutil.copy2(workspace / name, dest / name)


def configure_windows_mcp(
    stage: pathlib.Path, runtime: pathlib.Path, source: pathlib.Path, qa_enabled: bool
) -> None:
    if qa_enabled:
        build_windows_mcp_companion(stage, runtime, source)
        settings = ('\n// Internal Windows MCP QA. Connection still requires opt-in.\n'
                    'defaultPref("zoar.mcp.windows.enabled", true);\n')
    else:
        # A prior QA profile can retain a user preference for this gate.
        settings = '\nlockPref("zoar.mcp.windows.enabled", false);\n'
    with (runtime / "zoar.cfg").open("a", encoding="utf-8") as config:
        config.write(settings)


def copy_windows_go_notices(doc_dir: pathlib.Path, source: pathlib.Path, mcp_qa: bool) -> None:
    go = os.environ.get("ZOAR_GO", "go")
    goroot = pathlib.Path(run([go, "env", "GOROOT"], capture=True))
    shutil.copyfile(goroot / "LICENSE", doc_dir / "LICENSE-Go")
    if mcp_qa:
        module = pathlib.Path(run([go, "list", "-m", "-f", "{{.Dir}}", "golang.org/x/sys"],
                                  cwd=source / "mcp-pipe", capture=True))
        shutil.copyfile(module / "LICENSE", doc_dir / "LICENSE-Go-x-sys")


def package_windows(
    objdir: pathlib.Path, stage: pathlib.Path, out_dir: pathlib.Path, engine: dict, *, mcp_qa: bool
):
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
    metadata["windowsMcpQaAvailable"] = mcp_qa
    inject_runtime_overlays(runtime, metadata)
    configure_windows_mcp(stage, runtime, source, mcp_qa)
    copy_docs(payload / "licenses")
    copy_windows_go_notices(payload / "licenses", source, mcp_qa)

    launcher_dir = stage / "launcher"
    launcher_dir.mkdir()
    shutil.copyfile(source / "launcher.go", launcher_dir / "main.go")
    icon = launcher_dir / "zoar.ico"
    write_windows_icon(icon)

    # Replace inherited Firefox PE icon resources in the prebuilt artifact
    # firefox.exe and install chrome window icons + standalone zoar-browser.ico.
    patch_windows_pe_icons(runtime / "firefox.exe", icon)
    shutil.copyfile(icon, payload / "zoar-browser.ico")
    chrome_icons_dir = runtime / "browser" / "chrome" / "icons" / "default"
    chrome_icons_dir.mkdir(parents=True, exist_ok=True)
    for icon_name in ("main-window.ico", "default.ico", "privatebrowsing.ico"):
        shutil.copyfile(icon, chrome_icons_dir / icon_name)

    poster = stage / "aurora.png"
    source_poster = stage / "aurora.jpg"
    with zipfile.ZipFile(SETUP_ASSETS / "aurora-dark.zip") as aurora:
        source_poster.write_bytes(aurora.read("0000.jpg"))
    run([os.environ.get("ZOAR_MAGICK", "magick"), str(source_poster), "-resize", "328x628^",
         "-gravity", "center", "-extent", "328x628", str(poster)])
    ver_parts = [int(part) for part in engine["version"].split(".")] + [0]
    ver_comma = ",".join(str(part) for part in ver_parts)
    (launcher_dir / "launcher.rc").write_text(
        '1 ICON "zoar.ico"\n'
        "1 VERSIONINFO\n"
        f"FILEVERSION {ver_comma}\n"
        f"PRODUCTVERSION {ver_comma}\n"
        "FILEOS 0x40004\n"
        "FILETYPE 0x1\n"
        "BEGIN\n"
        '  BLOCK "StringFileInfo"\n'
        "  BEGIN\n"
        '    BLOCK "040904B0"\n'
        "    BEGIN\n"
        '      VALUE "CompanyName", "Zoar Browser Project"\n'
        '      VALUE "FileDescription", "Zoar Browser"\n'
        f'      VALUE "FileVersion", "{engine["version"]}"\n'
        '      VALUE "InternalName", "zoar-browser"\n'
        '      VALUE "OriginalFilename", "zoar-browser.exe"\n'
        '      VALUE "ProductName", "Zoar Browser"\n'
        f'      VALUE "ProductVersion", "{engine["version"]}"\n'
        "    END\n"
        "  END\n"
        '  BLOCK "VarFileInfo"\n'
        "  BEGIN\n"
        '    VALUE "Translation", 0x0409, 1200\n'
        "  END\n"
        "END\n",
        encoding="ascii",
    )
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
    channel = "" if mcp_qa else "-rc"
    artifact = out_dir / f"zoar-browser-{engine['version']}-windows-x86_64-setup{channel}.exe"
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
    parser.add_argument("--windows-mcp-qa", action="store_true", help="Include the Windows MCP companion for internal QA")
    args = parser.parse_args()
    if args.windows_mcp_qa and platform.system() != "Windows":
        parser.error("--windows-mcp-qa requires Windows")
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
    classification = "qa"
    with tempfile.TemporaryDirectory(prefix="zoar-native-", dir=work_dir) as tmp:
        stage = pathlib.Path(tmp)
        if platform.system() == "Windows" and machine in ("amd64", "x86_64"):
            artifact, metadata = package_windows(objdir, stage, out_dir, engine, mcp_qa=args.windows_mcp_qa)
            target = "windows-x86_64"
            classification = "qa" if args.windows_mcp_qa else "release-candidate"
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
        "classification": classification,
        "artifacts": [{"file": artifact.name, "bytes": artifact.stat().st_size, "sha256": sha}],
    }
    (out_dir / "package-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
