# Zoar Browser — Pure Focus

> **Status:** Experimental clean product-source repository spike (`zoar-product-spike`).
> Built on Firefox ESR 153.9.0 / Gecko (`ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1`).

Zoar Browser is a calm, distraction-free browser designed around four principles:
**Minimalist. Focus. No Distraction. Navigation When You Need.**

This repository contains **only Zoar product source code, branding assets, ordered upstream Firefox ESR integration patches, MCP stdio sidecar, reproducible scripts, tests, and documentation** — rather than vendoring the 469,000+ unchanged upstream Firefox files.

## Quick Start

```bash
# 1. Reconstruct the pinned Firefox ESR 153.9.0 engine + Zoar overlays + patches
python3 scripts/bootstrap.py --work-dir ../zoar-reconstructed

# 2. Build Zoar (artifact build, isolated objdir)
./scripts/build.sh --work-dir ../zoar-reconstructed

# 3. Launch Zoar on an isolated test profile
./scripts/run.sh --work-dir ../zoar-reconstructed
```

## Directory Layout

- `engine/manifest.json` — Pinned Firefox ESR version, commit SHA, artifact revision, overlay map, and SHA-256 patch manifest.
- `src/` — Zoar native browser component (`browser/components/zoar/`) and Fluent locale (`browser/locales/en-US/browser/zoar.ftl`).
- `branding/unofficial/` — Hidden Path SVG/PNG branding assets, chrome manifest, and brand strings.
- `patches/` — Deterministic ordered upstream Firefox integration patches (`0001`–`0006` + `series`).
- `mcp-server/` — TypeScript MCP stdio sidecar (P0 read-only metadata, default-off).
- `config/` — Artifact build `mozconfig` template.
- `scripts/` — Reproducible `bootstrap.py`, `build.sh`, `run.sh`, `verify-parity.py`, and `extract-patches.py`.
- `tests/` — Test suite guide and entrypoint index (native xpcshell/browser-chrome tests live inside `src/browser/components/zoar/test/` so `./mach test` resolves them natively).
- `docs/` — Architecture, development guide, upstream update workflow, and proposed migration plan.

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for complete details.
