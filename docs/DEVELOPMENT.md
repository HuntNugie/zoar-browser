# Zoar Browser — Developer Setup & Build Guide

- **Canonical Repository:** `https://github.com/HuntNugie/zoar-browser`
- **Historical M0–M5 Full-Fork Archive:** `https://github.com/HuntNugie/zoar-browser-esr153-fork-archive`

## Prerequisites (Linux x86-64 Artifact Build)

- Git `>= 2.35`
- Python `>= 3.10` (tested on Python 3.14.4)
- Node.js `>= 20.19.0` & npm (tested on Node v24.19.0 / npm 11.17.0) for `mcp-server/`
- Existing Firefox Linux build/runtime libraries and `.mozbuild` artifact state directory (reusable via `MOZBUILD_STATE_PATH`)
- ~7 GiB free disk space for the reconstructed engine tree (`~4.8 GiB`) + artifact build objdir (`~1.4 GiB`)

## 1. Reconstruct the Engine Tree

```bash
python3 scripts/bootstrap.py \
  --work-dir ../zoar-reconstructed
```

Optional flags:
- `--upstream-url <url-or-local-mirror>` — Override upstream clone source (commit SHA `ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1` is still strictly verified).
- `--jobs <N>` — Parallel make jobs written into generated `mozconfig` (default `2`).
- `--reapply` — Reset an existing reconstructed engine tree back to `ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1` and re-overlay/re-patch cleanly without re-cloning.

## 2. Build Zoar Browser (Artifact Build)

```bash
./scripts/build.sh \
  --work-dir ../zoar-reconstructed \
  --mozbuild-state "${MOZBUILD_STATE_PATH:-$HOME/.mozbuild}"
```

## 3. Launch Zoar Browser on an Isolated Test Profile

```bash
./scripts/run.sh \
  --work-dir ../zoar-reconstructed \
  --profile /tmp/zoar-dev-profile
```

Always use an isolated profile and `--purgecaches` when testing chrome changes. Never point test runs at a personal Firefox profile.

## 4. Run Automated Tests

```bash
cd ../zoar-reconstructed/engine
export MOZCONFIG=../mozconfig
export MOZBUILD_STATE_PATH="${MOZBUILD_STATE_PATH:-$HOME/.mozbuild}"

# Zoar xpcshell unit tests (15 tests)
./mach xpcshell-test browser/components/zoar/test/xpcshell

# Zoar browser-chrome + accessibility tests
./mach mochitest --headless --enable-a11y-checks browser/components/zoar/test/browser/

# MCP sidecar unit + stdio integration tests (from canonical product repo)
cd ../../zoar-browser/mcp-server
npm ci && npm test
```
