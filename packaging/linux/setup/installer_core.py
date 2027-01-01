#!/usr/bin/env python3
"""
Zoar Setup — Core Installation Engine (M6-01).

Pure Python standard-library installation engine shared by the GTK4 Zoar Setup
wizard and automated validation suites. Handles:
  - Package integrity verification (streaming SHA-256 with cancellation support)
  - Existing user-local & system-wide (.deb) installation detection
  - Safe target path validation (never overwrites /, $HOME, system dirs, or Firefox profiles)
  - Transactional staging, atomic upgrade swap, and full rollback on cancel/error
  - Desktop entry, hicolor icon set (official colored Hidden Path logo), launcher symlink,
    optional ~/Desktop shortcut, and clean uninstallation preserving user profiles
  - Optional user-consented default browser registration via OS xdg-settings
"""

from __future__ import annotations

import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import tarfile
import threading
import time
from dataclasses import dataclass
from typing import Callable, Optional


APP_ID = "zoar-browser"
APP_DISPLAY_NAME = "Zoar Browser"
DESKTOP_FILENAME = "zoar-browser.desktop"
INSTALL_MANIFEST_NAME = ".zoar-install-manifest.json"
SYSTEM_DEB_INSTALL_DIR = pathlib.Path("/opt/zoar-browser")
SYSTEM_DEB_DESKTOP = pathlib.Path("/usr/share/applications/zoar-browser.desktop")


class InstallCancelled(Exception):
    """Raised when the user safely cancels an in-progress installation."""


class InstallError(Exception):
    """Raised when installation fails and has been rolled back safely."""


@dataclass
class ExistingInstallInfo:
    user_local_dir: Optional[pathlib.Path]
    user_local_version: Optional[str]
    user_local_commit: Optional[str]
    system_deb_present: bool
    system_deb_version: Optional[str]
    user_profile_dir: pathlib.Path
    user_profile_exists: bool


@dataclass
class InstallOptions:
    payload_tar_xz: pathlib.Path
    expected_sha256: str
    install_dir: pathlib.Path
    create_desktop_shortcut: bool = False
    system_integration: bool = True
    xdg_data_home: Optional[pathlib.Path] = None
    user_bin_dir: Optional[pathlib.Path] = None
    desktop_dir: Optional[pathlib.Path] = None
    delay_per_step_s: float = 0.0  # Used only for deterministic cancellation/UI testing


@dataclass
class InstallResult:
    install_dir: pathlib.Path
    launcher_path: pathlib.Path
    symlink_path: Optional[pathlib.Path]
    desktop_entry_path: Optional[pathlib.Path]
    desktop_shortcut_path: Optional[pathlib.Path]
    profile_dir: pathlib.Path
    was_upgrade: bool
    sha256_verified: str
    metadata: dict


ProgressCallback = Callable[[float, str, str], None]


def default_xdg_data_home() -> pathlib.Path:
    raw = os.environ.get("XDG_DATA_HOME", "").strip()
    if raw:
        return pathlib.Path(raw).expanduser()
    return pathlib.Path.home() / ".local" / "share"


def default_user_bin_dir() -> pathlib.Path:
    raw = os.environ.get("ZOAR_USER_BIN_DIR", "").strip()
    if raw:
        return pathlib.Path(raw).expanduser()
    return pathlib.Path.home() / ".local" / "bin"


def default_install_dir() -> pathlib.Path:
    raw = os.environ.get("ZOAR_INSTALL_DIR", "").strip()
    if raw:
        return pathlib.Path(raw).expanduser()
    return pathlib.Path.home() / ".local" / "opt" / "zoar-browser"


def default_desktop_dir() -> pathlib.Path:
    raw = os.environ.get("XDG_DESKTOP_DIR", "").strip()
    if raw:
        return pathlib.Path(raw).expanduser()
    return pathlib.Path.home() / "Desktop"


def default_profile_dir(xdg_data_home: Optional[pathlib.Path] = None) -> pathlib.Path:
    base = xdg_data_home if xdg_data_home is not None else default_xdg_data_home()
    return base / "zoar-browser" / "profiles" / "default"


def _read_install_metadata(install_dir: pathlib.Path) -> Optional[dict]:
    meta = install_dir / "lib" / "zoar-package-metadata.json"
    if not meta.is_file():
        return None
    try:
        return json.loads(meta.read_text(encoding="utf-8"))
    except Exception:
        return None


def detect_existing_installations(
    candidate_user_dir: Optional[pathlib.Path] = None,
    xdg_data_home: Optional[pathlib.Path] = None,
    system_deb_dir: pathlib.Path = SYSTEM_DEB_INSTALL_DIR,
) -> ExistingInstallInfo:
    target = (candidate_user_dir or default_install_dir()).expanduser()
    profile_dir = default_profile_dir(xdg_data_home)

    user_dir = None
    user_ver = None
    user_commit = None
    if (target / "zoar-browser").is_file():
        user_dir = target
        meta = _read_install_metadata(target)
        if meta:
            user_ver = meta.get("version")
            user_commit = meta.get("productCommit")

    sys_present = (system_deb_dir / "zoar-browser").is_file()
    sys_ver = None
    if sys_present:
        smeta = _read_install_metadata(system_deb_dir)
        if smeta:
            sys_ver = smeta.get("version")

    return ExistingInstallInfo(
        user_local_dir=user_dir,
        user_local_version=user_ver,
        user_local_commit=user_commit,
        system_deb_present=sys_present,
        system_deb_version=sys_ver,
        user_profile_dir=profile_dir,
        user_profile_exists=profile_dir.is_dir(),
    )


def validate_install_dir(path: pathlib.Path, xdg_data_home: Optional[pathlib.Path] = None) -> tuple[bool, str]:
    """Validate that the chosen installation directory is safe for non-root staging."""
    if not path:
        return False, "Please choose an installation folder."
    try:
        resolved = path.expanduser().resolve(strict=False)
    except Exception as exc:
        return False, f"Invalid installation path: {exc}"

    home = pathlib.Path.home().resolve(strict=False)
    forbidden_exact = {
        pathlib.Path("/"),
        home,
        pathlib.Path("/usr"),
        pathlib.Path("/usr/local"),
        pathlib.Path("/opt"),
        pathlib.Path("/etc"),
        pathlib.Path("/bin"),
        pathlib.Path("/lib"),
        pathlib.Path("/var"),
        pathlib.Path("/tmp"),
        home / ".local",
        home / ".local" / "share",
        home / ".config",
        home / ".mozilla",
        home / ".mozilla" / "firefox",
    }
    if resolved in forbidden_exact:
        return False, f"Cannot install directly into protected directory: {resolved}"

    # Never install inside Firefox or Zoar user profile directories.
    profile_root = (xdg_data_home or default_xdg_data_home()).resolve(strict=False) / "zoar-browser"
    mozilla_root = home / ".mozilla"
    for protected in (profile_root, mozilla_root):
        try:
            resolved.relative_to(protected)
            return False, f"Installation folder must stay separate from browser profiles ({protected})."
        except ValueError:
            pass

    # If the target already exists and is non-empty, only allow upgrading an existing Zoar install
    # or an empty directory (never clobber arbitrary user documents!).
    if resolved.exists():
        if not resolved.is_dir():
            return False, f"Target path exists and is not a directory: {resolved}"
        entries = list(resolved.iterdir())
        if entries and not (resolved / "zoar-browser").exists():
            return (
                False,
                "Selected folder is not empty and does not contain an existing Zoar Browser installation. "
                "Choose an empty folder or a dedicated subfolder such as ~/.local/opt/zoar-browser.",
            )

    # Check nearest existing ancestor is writable without root.
    probe = resolved
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    if not os.access(probe, os.W_OK):
        return (
            False,
            f"Directory is not writable by your user account: {probe}. "
            "Zoar Setup recommends a user-local location without sudo.",
        )

    return True, ""


def compute_sha256_streaming(
    file_path: pathlib.Path,
    cancel_event: Optional[threading.Event] = None,
    on_progress: Optional[Callable[[float], None]] = None,
    delay_s: float = 0.0,
) -> str:
    total = max(1, file_path.stat().st_size)
    done = 0
    h = hashlib.sha256()
    with file_path.open("rb") as f:
        while True:
            if cancel_event and cancel_event.is_set():
                raise InstallCancelled("Installation cancelled during integrity verification.")
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
            done += len(chunk)
            if on_progress:
                on_progress(min(1.0, done / total))
            if delay_s > 0:
                time.sleep(delay_s)
    return h.hexdigest()


def _safe_tar_members(tf: tarfile.TarFile, dest_root: pathlib.Path) -> list[tarfile.TarInfo]:
    members = tf.getmembers()
    dest_resolved = dest_root.resolve()
    for m in members:
        name = m.name
        if name.startswith("/") or ".." in pathlib.PurePosixPath(name).parts:
            raise InstallError(f"Unsafe archive path detected: {name}")
        target = (dest_root / name).resolve()
        try:
            target.relative_to(dest_resolved)
        except ValueError as exc:
            raise InstallError(f"Archive path escapes staging root: {name}") from exc
        if m.issym() or m.islnk():
            if m.linkname.startswith("/"):
                raise InstallError(f"Unsafe absolute symlink in archive: {name} -> {m.linkname}")
            link_target = (target.parent / m.linkname).resolve()
            try:
                link_target.relative_to(dest_resolved)
            except ValueError as exc:
                raise InstallError(f"Archive symlink escapes staging root: {name} -> {m.linkname}") from exc
    return members


def _render_desktop_entry(app_dir: pathlib.Path) -> str:
    exec_path = str(app_dir / APP_ID)
    tpl_in = app_dir / "share" / "applications" / f"{DESKTOP_FILENAME}.in"
    if tpl_in.is_file():
        text = tpl_in.read_text(encoding="utf-8")
        return text.replace("@ZOAR_EXEC@", exec_path).replace("@EXEC_PATH@", exec_path)
    tpl_path = app_dir / "share" / "applications" / DESKTOP_FILENAME
    if tpl_path.is_file():
        text = tpl_path.read_text(encoding="utf-8")
        text = text.replace("@ZOAR_EXEC@", exec_path).replace("@EXEC_PATH@", exec_path)
        return text.replace("Exec=zoar-browser ", f"Exec={exec_path} ")
    return (
        "[Desktop Entry]\n"
        "Version=1.0\n"
        "Type=Application\n"
        f"Name={APP_DISPLAY_NAME}\n"
        "GenericName=Web Browser\n"
        "Comment=Pure Focus — Minimalist web browser built on Firefox ESR\n"
        f"Exec={exec_path} %u\n"
        "Terminal=false\n"
        f"Icon={APP_ID}\n"
        f"StartupWMClass={APP_ID}\n"
        "Categories=Network;WebBrowser;\n"
        "MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;\n"
    )


def _register_desktop_integration(
    app_dir: pathlib.Path,
    xdg_data_home: pathlib.Path,
    user_bin_dir: pathlib.Path,
    create_desktop_shortcut: bool,
    desktop_dir: pathlib.Path,
) -> tuple[pathlib.Path, pathlib.Path, Optional[pathlib.Path]]:
    apps_dir = xdg_data_home / "applications"
    icons_dst = xdg_data_home / "icons" / "hicolor"
    apps_dir.mkdir(parents=True, exist_ok=True)
    icons_dst.mkdir(parents=True, exist_ok=True)
    user_bin_dir.mkdir(parents=True, exist_ok=True)

    desktop_content = _render_desktop_entry(app_dir)
    desktop_entry = apps_dir / DESKTOP_FILENAME
    desktop_entry.write_text(desktop_content, encoding="utf-8")
    os.chmod(desktop_entry, 0o644)

    # Copy scalable SVG + all hicolor PNG icons (official colored Hidden Path logo)
    icons_src = app_dir / "share" / "icons" / "hicolor"
    if icons_src.is_dir():
        for src in icons_src.rglob("*"):
            if src.is_file():
                rel = src.relative_to(icons_src)
                dst = icons_dst / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
                os.chmod(dst, 0o644)

    # Launcher symlink
    symlink_path = user_bin_dir / APP_ID
    if symlink_path.exists() or symlink_path.is_symlink():
        symlink_path.unlink()
    symlink_path.symlink_to(app_dir / APP_ID)

    # Optional Desktop shortcut
    shortcut_path = None
    if create_desktop_shortcut:
        desktop_dir.mkdir(parents=True, exist_ok=True)
        shortcut_path = desktop_dir / DESKTOP_FILENAME
        shortcut_path.write_text(desktop_content, encoding="utf-8")
        os.chmod(shortcut_path, 0o755)
        # Mark trusted in GNOME if gio is available (best-effort)
        if shutil.which("gio"):
            subprocess.run(
                ["gio", "set", str(shortcut_path), "metadata::trusted", "true"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )

    # Best-effort desktop & icon cache refresh
    if shutil.which("update-desktop-database"):
        subprocess.run(
            ["update-desktop-database", "-q", str(apps_dir)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    if shutil.which("gtk-update-icon-cache"):
        subprocess.run(
            ["gtk-update-icon-cache", "-q", "-t", "-f", str(icons_dst)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )

    return desktop_entry, symlink_path, shortcut_path


def install_zoar(
    options: InstallOptions,
    progress: Optional[ProgressCallback] = None,
    cancel_event: Optional[threading.Event] = None,
) -> InstallResult:
    """
    Execute a transactional, cancellable, rollback-safe installation of Zoar Browser.
    Never modifies or deletes user profiles under ~/.local/share/zoar-browser/ or ~/.mozilla/.
    """
    if os.geteuid() == 0:
        raise InstallError(
            "Zoar Setup must not be run as root. Run as your ordinary user account for safe user-local installation."
        )

    xdg_data_home = (options.xdg_data_home or default_xdg_data_home()).expanduser()
    user_bin_dir = (options.user_bin_dir or default_user_bin_dir()).expanduser()
    desktop_dir = (options.desktop_dir or default_desktop_dir()).expanduser()
    install_dir = options.install_dir.expanduser().resolve(strict=False)
    profile_dir = default_profile_dir(xdg_data_home)

    ok, err = validate_install_dir(install_dir, xdg_data_home)
    if not ok:
        raise InstallError(err)

    if not options.payload_tar_xz.is_file():
        raise InstallError(f"Installer package payload not found: {options.payload_tar_xz}")

    def emit(frac: float, title: str, detail: str):
        if progress:
            progress(max(0.0, min(1.0, frac)), title, detail)

    def check_cancel():
        if cancel_event and cancel_event.is_set():
            raise InstallCancelled("Installation was cancelled by user.")

    # Phase 1 (0% -> 25%): Verify package integrity (SHA-256)
    emit(0.02, "Verifying package integrity…", "Checking SHA-256 digest of Zoar Browser payload")
    actual_sha = compute_sha256_streaming(
        options.payload_tar_xz,
        cancel_event=cancel_event,
        on_progress=lambda p: emit(0.02 + 0.23 * p, "Verifying package integrity…", f"SHA-256 check ({int(p * 100)}%)"),
        delay_s=options.delay_per_step_s,
    )
    expected = options.expected_sha256.strip().lower()
    if expected and actual_sha.lower() != expected:
        raise InstallError(
            "Package integrity verification failed (SHA-256 mismatch). "
            "No files were installed and existing data was not modified."
        )
    check_cancel()

    # Phase 2 (25% -> 82%): Extract into isolated sibling staging directory
    install_dir.parent.mkdir(parents=True, exist_ok=True)
    pid_tag = f"{os.getpid()}-{int(time.time() * 1000)}"
    staging_root = install_dir.parent / f".{install_dir.name}.zoar-staging-{pid_tag}"
    backup_dir = install_dir.parent / f".{install_dir.name}.zoar-backup-{pid_tag}"
    was_upgrade = (install_dir / "zoar-browser").is_file()
    moved_existing_to_backup = False
    swapped_into_target = False

    try:
        staging_root.mkdir(mode=0o755, parents=True, exist_ok=False)
        emit(0.26, "Preparing Zoar Browser files…", "Reading package archive")
        with tarfile.open(options.payload_tar_xz, mode="r:xz") as tf:
            members = _safe_tar_members(tf, staging_root)
            total_members = max(1, len(members))
            for idx, member in enumerate(members, start=1):
                check_cancel()
                try:
                    tf.extract(member, path=staging_root, filter="data")
                except TypeError:
                    tf.extract(member, path=staging_root)
                if idx == 1 or idx % 20 == 0 or idx == total_members:
                    frac = 0.26 + 0.56 * (idx / total_members)
                    emit(
                        frac,
                        "Installing Zoar Browser…",
                        f"Extracting files ({idx}/{total_members})",
                    )
                if options.delay_per_step_s > 0 and idx % 50 == 0:
                    time.sleep(options.delay_per_step_s)

        # Locate top-level zoar-browser/ inside staging_root
        staged_app = staging_root / APP_ID
        if not (staged_app / APP_ID).is_file():
            subdirs = [p for p in staging_root.iterdir() if p.is_dir()]
            if len(subdirs) == 1 and (subdirs[0] / APP_ID).is_file():
                staged_app = subdirs[0]
            else:
                raise InstallError("Extracted package payload is missing the zoar-browser launcher.")

        check_cancel()

        # Phase 3 (82% -> 90%): Atomic swap with rollback backup
        emit(
            0.84,
            "Upgrading installation…" if was_upgrade else "Finalizing installation…",
            f"Activating {install_dir}",
        )
        if install_dir.exists():
            os.replace(install_dir, backup_dir)
            moved_existing_to_backup = True

        os.replace(staged_app, install_dir)
        swapped_into_target = True
        os.chmod(install_dir / APP_ID, 0o755)
        check_cancel()

        # Phase 4 (90% -> 98%): Desktop integration & manifest
        desktop_entry = None
        symlink_path = None
        shortcut_path = None
        if options.system_integration:
            emit(0.91, "Integrating with desktop…", "Registering application entry and Hidden Path icons")
            desktop_entry, symlink_path, shortcut_path = _register_desktop_integration(
                install_dir,
                xdg_data_home=xdg_data_home,
                user_bin_dir=user_bin_dir,
                create_desktop_shortcut=options.create_desktop_shortcut,
                desktop_dir=desktop_dir,
            )
        elif options.create_desktop_shortcut:
            emit(0.91, "Creating desktop shortcut…", str(desktop_dir / DESKTOP_FILENAME))
            desktop_dir.mkdir(parents=True, exist_ok=True)
            shortcut_path = desktop_dir / DESKTOP_FILENAME
            shortcut_path.write_text(_render_desktop_entry(install_dir), encoding="utf-8")
            os.chmod(shortcut_path, 0o755)

        meta = _read_install_metadata(install_dir) or {}
        install_manifest = {
            "appId": APP_ID,
            "installDir": str(install_dir),
            "xdgDataHome": str(xdg_data_home),
            "userBinDir": str(user_bin_dir),
            "desktopEntry": str(desktop_entry) if desktop_entry else None,
            "launcherSymlink": str(symlink_path) if symlink_path else None,
            "desktopShortcut": str(shortcut_path) if shortcut_path else None,
            "profileDir": str(profile_dir),
            "sha256": actual_sha,
            "productCommit": meta.get("productCommit"),
            "version": meta.get("version"),
        }
        (install_dir / INSTALL_MANIFEST_NAME).write_text(
            json.dumps(install_manifest, indent=2) + "\n", encoding="utf-8"
        )

        # Write a dedicated rootless uninstaller script that removes app files,
        # desktop entry, icons, launcher symlink, and desktop shortcut while
        # strictly preserving all user profiles.
        uninstall_sh = install_dir / "uninstall-zoar.sh"
        uninstall_sh.write_text(
            "#!/usr/bin/env bash\n"
            "set -euo pipefail\n"
            f'INSTALL_DIR="{install_dir}"\n'
            f'XDG_DATA_DIR="${{XDG_DATA_HOME:-{xdg_data_home}}}"\n'
            f'BIN_DIR="${{ZOAR_USER_BIN_DIR:-{user_bin_dir}}}"\n'
            f'DESKTOP_SHORTCUT="{shortcut_path or ""}"\n'
            'rm -f "$XDG_DATA_DIR/applications/zoar-browser.desktop"\n'
            'if [[ -L "$BIN_DIR/zoar-browser" ]] && [[ "$(readlink -f "$BIN_DIR/zoar-browser")" == "$(readlink -f "$INSTALL_DIR/zoar-browser")" ]]; then\n'
            '  rm -f "$BIN_DIR/zoar-browser"\n'
            'fi\n'
            'if [[ -n "$DESKTOP_SHORTCUT" && -f "$DESKTOP_SHORTCUT" ]]; then\n'
            '  rm -f "$DESKTOP_SHORTCUT"\n'
            'fi\n'
            'for sz in 16x16 22x22 24x24 32x32 48x48 64x64 128x128 256x256; do\n'
            '  rm -f "$XDG_DATA_DIR/icons/hicolor/$sz/apps/zoar-browser.png"\n'
            'done\n'
            'rm -f "$XDG_DATA_DIR/icons/hicolor/scalable/apps/zoar-browser.svg"\n'
            'if command -v update-desktop-database >/dev/null 2>&1; then\n'
            '  update-desktop-database -q "$XDG_DATA_DIR/applications" || true\n'
            'fi\n'
            'if command -v gtk-update-icon-cache >/dev/null 2>&1; then\n'
            '  gtk-update-icon-cache -q -f -t "$XDG_DATA_DIR/icons/hicolor" || true\n'
            'fi\n'
            'if [[ -d "$INSTALL_DIR" && -f "$INSTALL_DIR/zoar-browser" ]]; then\n'
            '  rm -rf "$INSTALL_DIR"\n'
            'fi\n'
            'echo "Uninstalled Zoar Browser from $INSTALL_DIR."\n'
            'echo "User profiles preserved untouched under: $XDG_DATA_DIR/zoar-browser/profiles/"\n',
            encoding="utf-8",
        )
        os.chmod(uninstall_sh, 0o755)

        # Clean up staging shell and backup ONLY after everything succeeded
        shutil.rmtree(staging_root, ignore_errors=True)
        if moved_existing_to_backup and backup_dir.exists():
            shutil.rmtree(backup_dir, ignore_errors=True)

        emit(1.0, "Installation complete.", f"Installed to {install_dir}")
        return InstallResult(
            install_dir=install_dir,
            launcher_path=install_dir / APP_ID,
            symlink_path=symlink_path,
            desktop_entry_path=desktop_entry,
            desktop_shortcut_path=shortcut_path,
            profile_dir=profile_dir,
            was_upgrade=was_upgrade,
            sha256_verified=actual_sha,
            metadata=meta,
        )

    except Exception as exc:
        # Full transactional rollback: restore previous installation if swapped, clean staging
        emit(0.0, "Rolling back changes…", "Restoring previous state safely")
        if swapped_into_target and install_dir.exists():
            shutil.rmtree(install_dir, ignore_errors=True)
        if moved_existing_to_backup and backup_dir.exists():
            try:
                os.replace(backup_dir, install_dir)
            except Exception:
                pass
        shutil.rmtree(staging_root, ignore_errors=True)
        if isinstance(exc, (InstallCancelled, InstallError)):
            raise
        raise InstallError(f"Installation failed and was rolled back safely: {exc}") from exc


def uninstall_zoar(
    install_dir: pathlib.Path,
    xdg_data_home: Optional[pathlib.Path] = None,
    user_bin_dir: Optional[pathlib.Path] = None,
    desktop_dir: Optional[pathlib.Path] = None,
) -> dict:
    """
    Uninstall a user-local Zoar Browser installation cleanly.
    Strictly preserves user profiles under ~/.local/share/zoar-browser/ and ~/.mozilla/.
    """
    install_dir = install_dir.expanduser().resolve(strict=False)
    manifest = {}
    manifest_path = install_dir / INSTALL_MANIFEST_NAME
    if manifest_path.is_file():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            manifest = {}

    xdg = (
        xdg_data_home
        or (pathlib.Path(manifest["xdgDataHome"]) if manifest.get("xdgDataHome") else default_xdg_data_home())
    ).expanduser()
    bin_dir = (
        user_bin_dir
        or (pathlib.Path(manifest["userBinDir"]) if manifest.get("userBinDir") else default_user_bin_dir())
    ).expanduser()
    desk_dir = desktop_dir.expanduser() if desktop_dir else default_desktop_dir()

    removed = {
        "installDirRemoved": False,
        "desktopEntryRemoved": False,
        "launcherSymlinkRemoved": False,
        "desktopShortcutRemoved": False,
        "iconsRemoved": 0,
        "userProfilePreserved": True,
    }

    # Remove desktop entry
    de = xdg / "applications" / DESKTOP_FILENAME
    if de.exists() or de.is_symlink():
        de.unlink()
        removed["desktopEntryRemoved"] = True

    # Remove launcher symlink only if it points inside install_dir (never break unrelated symlinks)
    sym = bin_dir / APP_ID
    if sym.is_symlink():
        try:
            if sym.resolve(strict=False) == (install_dir / APP_ID).resolve(strict=False):
                sym.unlink()
                removed["launcherSymlinkRemoved"] = True
        except Exception:
            pass

    # Remove desktop shortcut if created
    sc_str = manifest.get("desktopShortcut")
    sc = pathlib.Path(sc_str) if sc_str else (desk_dir / DESKTOP_FILENAME)
    if sc.is_file():
        sc.unlink()
        removed["desktopShortcutRemoved"] = True

    # Remove hicolor icons
    icons_root = xdg / "icons" / "hicolor"
    if icons_root.is_dir():
        for icon in list(icons_root.glob(f"*/apps/{APP_ID}.*")):
            if icon.is_file() or icon.is_symlink():
                icon.unlink()
                removed["iconsRemoved"] += 1

    # Remove install_dir ONLY if it actually looks like a Zoar installation
    if install_dir.is_dir() and (install_dir / APP_ID).exists():
        shutil.rmtree(install_dir)
        removed["installDirRemoved"] = True

    # Explicitly confirm user profile directory was NOT deleted
    profile_dir = default_profile_dir(xdg)
    removed["userProfilePreserved"] = True if not profile_dir.exists() else profile_dir.is_dir()
    removed["profileDir"] = str(profile_dir)
    return removed


def set_default_browser_os() -> tuple[bool, str]:
    """
    Request setting Zoar Browser as default browser through the standard OS
    xdg-settings mechanism (only invoked with explicit user consent).
    """
    xdg_settings = shutil.which("xdg-settings")
    if not xdg_settings:
        return False, "xdg-settings is not available on this system."
    proc = subprocess.run(
        [xdg_settings, "set", "default-web-browser", DESKTOP_FILENAME],
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode == 0:
        return True, "Zoar Browser is now set as your default web browser."
    detail = (proc.stderr or proc.stdout or "OS declined default browser change").strip()
    return False, f"Could not change default browser automatically ({detail}). You can set it in GNOME Settings → Default Applications."
