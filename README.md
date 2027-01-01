# Zoar Browser — Pure Focus

> **Canonical Product Repository:** `https://github.com/HuntNugie/zoar-browser`
> **Historical M0–M5 Fork Archive (read-only):** `https://github.com/HuntNugie/zoar-browser-esr153-fork-archive`
> **Pinned Browser Engine:** Firefox ESR 153.9.0 / Gecko (`ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1`)

Zoar Browser is a calm, distraction-free browser designed around four principles:
**Minimalist. Focus. No Distraction. Navigation When You Need.**

This canonical repository contains **only Zoar product source code, branding assets, ordered upstream Firefox ESR integration patches, MCP stdio sidecar, reproducible scripts, tests, and documentation** — rather than vendoring the 469,000+ unchanged upstream Firefox files.

All historical M0–M5 milestone branches and commits on the full Firefox ESR fork (through commit `3425aae93da16b70aadfe00ee9bb53f532d40c2c`) are preserved intact in [`HuntNugie/zoar-browser-esr153-fork-archive`](https://github.com/HuntNugie/zoar-browser-esr153-fork-archive).

## Quick Start

```bash
# 1. Clone the canonical product repository
git clone https://github.com/HuntNugie/zoar-browser.git
cd zoar-browser

# 2. Reconstruct the pinned Firefox ESR 153.9.0 engine + Zoar overlays + patches
python3 scripts/bootstrap.py --work-dir ../zoar-work

# 3. Build Zoar (artifact build, isolated objdir) and MCP sidecar
./scripts/build.sh --work-dir ../zoar-work --with-mcp

# 4. Launch Zoar on an isolated test profile
./scripts/run.sh --work-dir ../zoar-work

# 5. Build distributable Linux x86-64 packages (.tar.xz, .deb, and graphical Zoar Setup .run)
python3 scripts/package.py --work-dir ../zoar-work --out-dir ../zoar-dist
```

## Directory Layout

- `engine/manifest.json` — Pinned Firefox ESR version, commit SHA, artifact revision, overlay map, and SHA-256 patch manifest.
- `src/` — Zoar native browser component (`browser/components/zoar/`) and Fluent locale (`browser/locales/en-US/browser/zoar.ftl`).
- `branding/unofficial/` — Hidden Path primary colored SVG/PNG branding assets (`#403858`, `#A99CD0`), contrast fallbacks, chrome manifest, branding prefs, and brand strings.
- `patches/` — Deterministic ordered upstream Firefox integration patches (`0001`–`0006` + `series`).
- `packaging/` — Reproducible Linux `.tar.xz` / `.deb` / graphical Zoar Setup `.run` packaging assets, desktop entry, profile-isolated launcher, policies, and M6-02 Windows/macOS templates.
- `mcp-server/` — TypeScript MCP stdio sidecar (P0 read-only metadata, default-off).
- `config/` — Artifact build `mozconfig` template.
- `scripts/` — Reproducible `bootstrap.py`, `build.sh`, `package.py`, `run.sh`, `verify-parity.py`, and `extract-patches.py`.
- `tests/` — Test suite guide and entrypoint index (native xpcshell/browser-chrome tests live inside `src/browser/components/zoar/test/` so `./mach test` resolves them natively).
- `docs/` — Architecture, development guide, packaging guide, upstream update workflow, and migration record.

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md), [docs/PACKAGING.md](docs/PACKAGING.md), and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for complete details.
