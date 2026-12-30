# Zoar Browser — Native Packaging & Zoar Setup Guide (M6-01)

## Supported Target (Validated in M6-01)

- **Ubuntu Linux x86-64 (GNOME Wayland / X11)**
  - **Graphical Installer (Zoar Setup):** `zoar-browser-153.9.0-linux-x86_64-setup.run` (+ `.sha256`)
  - **Native Debian / Ubuntu Package:** `zoar-browser_153.9.0-1_amd64.deb` (+ `.sha256`)
  - **Portable Distributable Archive:** `zoar-browser-153.9.0-linux-x86_64.tar.xz` (+ `.sha256`)

All three formats are generated deterministically from a clean-room reconstructed artifact build via `scripts/package.py`:

```bash
# 1. Reconstruct and build Zoar Browser outside the repository
python3 scripts/bootstrap.py --work-dir ../zoar-work
./scripts/build.sh --work-dir ../zoar-work --mozbuild-state "${MOZBUILD_STATE_PATH:-$HOME/.mozbuild}"

# 2. Build portable .tar.xz, native .deb, and graphical Zoar Setup .run artifacts
python3 scripts/package.py \
  --work-dir ../zoar-work \
  --out-dir ../zoar-dist \
  --mozbuild-state "${MOZBUILD_STATE_PATH:-$HOME/.mozbuild}"
```

## Zoar Setup Architecture & Toolkit Choice

Zoar Setup is a self-contained graphical installation wizard (`packaging/linux/setup/zoar_setup.py`, `installer_core.py`, `setup-stub.sh`) bundled with the portable payload into a single executable `.run` file.

- **Selected Toolkit:** **GTK4 (`Gtk 4.0`) + GSK4 (`Gsk 4.0`) via Python 3 PyGObject** — pre-installed on Ubuntu GNOME Wayland with zero third-party downloads and zero `python3-gi-cairo` dependency, crisp native HiDPI vector rendering of the official colored Hidden Path logo (`#403858` & `#A99CD0`), an ~15-second GPU-accelerated GSK4 atmospheric motion-art intro (*The Hidden Path*: layered parallax clouds, soft volumetric light diffusion, silk-like aurora waves converging into two organic paths, untouched logo reveal, automatically skipped under reduced motion and skippable immediately via click or keyboard), custom GSK4 **Soft Aurora Wave** progress animation respecting GNOME reduced-motion settings (`gtk-enable-animations`), and native light/dark theme alignment.
- **Rootless by Default:** Refuses execution as `root` (`EUID 0`) and installs user-locally into `~/.local/opt/zoar-browser` without `sudo`.
- **Transactional & Rollback-Safe:** Streams SHA-256 package integrity verification before extraction, stages into an isolated sibling directory, validates archive path/symlink confinement, swaps atomically, and rolls back cleanly on cancellation or error.
- **Existing Install & Running Session Detection:** Detects both existing user-local installations and system `.deb` installs (`/opt/zoar-browser`) without deleting user data. Also detects if an older Zoar Browser session is still running in memory during upgrade and offers a user-consented **Restart Zoar Browser** action (graceful `SIGTERM` + `-purgecaches`) so single-instance remoting never silently launches an older in-memory build.
- **First Launch Onboarding (`about:zoar-welcome`):** Opens automatically on a fresh profile to introduce Zero Tab Interface, Flex Island, Tab Atlas, Workspaces, Radial Switcher, Focus Clock, Soft Aurora Wave, and V1 MCP capabilities (**Disabled by default**). Fully skippable (`Skip` or `Escape`) and never reopens once dismissed or on restored sessions.

## Branding, Security & Isolation Guarantees

- **Official Primary Logo:** `branding/unofficial/content/zoar-hidden-path-color.svg` (Deep Purple `#403858`, Lavender `#A99CD0`) registered across `16×16` through `256×256` PNGs and `scalable` SVG in `hicolor`.
- **Desktop Integration:** `zoar-browser.desktop` validated with `desktop-file-validate`, `StartupWMClass=zoar-browser`, launcher sets `MOZ_APP_REMOTINGNAME=zoar-browser` and `--name zoar-browser --class zoar-browser`.
- **Upgrade Cache Safety:** Each packaged artifact stamps a unique UTC `BuildID` and launcher runtime stamp so in-place upgrades invalidate stale `startupCache` automatically without modifying user profiles.
- **Strict Profile Isolation:** Default profile lives under `${XDG_DATA_HOME:-$HOME/.local/share}/zoar-browser/profiles/default` (`0700`). Mozilla Firefox profiles (`~/.mozilla/firefox`) are never read, modified, or removed.
- **No Unapproved Update Endpoints:** Auto-update disabled via `distribution/policies.json` (`DisableAppUpdate: true`) and AutoConfig (`defaults/pref/autoconfig.js` → `zoar.cfg`); manual update URLs cleared.
- **MCP Default-Off:** `zoar.mcp.isolatedTestProfile` stays `false` by default.
- **Zero Profile Deletion on Uninstall:** `uninstall-zoar.sh` (Zoar Setup), `postrm` (`.deb`), and `uninstall-user.sh` (portable archive) all preserve user profiles untouched.

## Installing, Running & Uninstalling (Ubuntu Linux x86-64)

### Option 1 — Graphical Zoar Setup (`.run`, Recommended, Rootless)

```bash
# Verify checksum
sha256sum -c zoar-browser-153.9.0-linux-x86_64-setup.run.sha256

# Optional: verify embedded payload digest without launching the wizard
chmod +x zoar-browser-153.9.0-linux-x86_64-setup.run
./zoar-browser-153.9.0-linux-x86_64-setup.run --verify-only

# Launch graphical Zoar Setup (as your regular user — never with sudo)
./zoar-browser-153.9.0-linux-x86_64-setup.run

# Uninstall later (removes app, launcher, desktop entry, and icons; preserves profiles)
~/.local/opt/zoar-browser/uninstall-zoar.sh
```

### Option 2 — Native Debian Package (`.deb`)

```bash
# Verify checksum
sha256sum -c zoar-browser_153.9.0-1_amd64.deb.sha256

# Install or upgrade
sudo apt install ./zoar-browser_153.9.0-1_amd64.deb

# Launch (or open "Zoar Browser" from GNOME Applications menu)
zoar-browser

# Uninstall (user profiles under ~/.local/share/zoar-browser/ are preserved)
sudo apt remove zoar-browser
```

### Option 3 — Portable Archive (`.tar.xz`, Rootless)

```bash
# Verify checksum
sha256sum -c zoar-browser-153.9.0-linux-x86_64.tar.xz.sha256

# Extract and run directly
tar -xJf zoar-browser-153.9.0-linux-x86_64.tar.xz
./zoar-browser/zoar-browser

# Optional: register GNOME desktop launcher & Hidden Path icons for current user
./zoar-browser/install-user.sh

# Optional: remove desktop launcher & icons (user profiles preserved)
./zoar-browser/uninstall-user.sh
```

## Cross-Platform Packaging Templates (Prepared for M6-02)

Configuration templates for Windows (`packaging/windows/installer-config.json`) and macOS (`packaging/macos/Info.plist.in`) are included to keep identifiers, colored Hidden Path logo sourcing, profile isolation paths, and disabled update policies aligned across platforms. Full Windows and macOS builds, `.ico`/`.icns` generation, signing, and runtime validation are explicitly scoped to **M6-02** and are **not** claimed validated in M6-01.
