# Zoar Browser — Native Packaging Guide (M6-01)

## Supported Target (Validated in M6-01)

- **Ubuntu Linux x86-64 (GNOME Wayland / X11)**
  - **Portable Distributable Archive:** `zoar-browser-153.9.0-linux-x86_64.tar.xz` (+ `.sha256`)
  - **Native Debian / Ubuntu Package:** `zoar-browser_153.9.0-1_amd64.deb` (+ `.sha256`)

Both formats are generated deterministically from a clean-room reconstructed artifact build via `scripts/package.py`:

```bash
# 1. Reconstruct and build Zoar Browser outside the repository
python3 scripts/bootstrap.py --work-dir ../zoar-work
./scripts/build.sh --work-dir ../zoar-work --mozbuild-state "${MOZBUILD_STATE_PATH:-$HOME/.mozbuild}"

# 2. Build both portable .tar.xz and native .deb artifacts
python3 scripts/package.py \
  --work-dir ../zoar-work \
  --out-dir ../zoar-dist \
  --mozbuild-state "${MOZBUILD_STATE_PATH:-$HOME/.mozbuild}"
```

## Branding, Security & Isolation Guarantees

- **Official Primary Logo:** `branding/unofficial/content/zoar-hidden-path-color.svg` (Deep Purple `#403858`, Lavender `#A99CD0`) registered across `16×16` through `256×256` PNGs and `scalable` SVG in `hicolor`.
- **Desktop Integration:** `zoar-browser.desktop` validated with `desktop-file-validate`, `StartupWMClass=zoar-browser`, launcher sets `MOZ_APP_REMOTINGNAME=zoar-browser` and `--name zoar-browser --class zoar-browser`.
- **Strict Profile Isolation:** Default profile lives under `${XDG_DATA_HOME:-$HOME/.local/share}/zoar-browser/profiles/default` (`0700`). Mozilla Firefox profiles (`~/.mozilla/firefox`) are never read, modified, or removed.
- **No Unapproved Update Endpoints:** Auto-update disabled via `distribution/policies.json` (`DisableAppUpdate: true`) and AutoConfig (`defaults/pref/autoconfig.js` → `zoar.cfg`); manual update URLs cleared.
- **MCP Default-Off:** `zoar.mcp.isolatedTestProfile` stays `false` by default.
- **Zero Profile Deletion on Uninstall:** Both `postrm` (`.deb`) and `uninstall-user.sh` (portable archive) preserve all user profiles untouched.

## Installing, Running & Uninstalling (Ubuntu Linux x86-64)

### Option 1 — Native Debian Package (`.deb`)

```bash
# Verify checksum
sha256sum -c zoar-browser_153.9.0-1_amd64.deb.sha256

# Install
sudo apt install ./zoar-browser_153.9.0-1_amd64.deb

# Launch (or open "Zoar Browser" from GNOME Applications menu)
zoar-browser

# Uninstall (user profiles under ~/.local/share/zoar-browser/ are preserved)
sudo apt remove zoar-browser
```

### Option 2 — Portable Archive (`.tar.xz`, Rootless)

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
