# M6-02 Cross-platform Validation

Official roadmap progress is **30/32 (93.75%)**. Linux x86-64 is the accepted primary platform. The Product Owner accepted the Windows installer, Flex Island, and Focus Clock from commit `80ddc4df2b475b87cb93431923d79352efd9ce7f`, BuildID `20261231073531`. [Accepted Windows QA run](https://github.com/HuntNugie/zoar-browser/actions/runs/52923438351)

## Final polish review matrix

| Platform | Accepted baseline | Browser polish | MCP production | Installation and lifecycle |
| --- | --- | --- | --- | --- |
| Ubuntu x86-64 | **PASS** | Branding, cached favicons and persisted folder icons exercised on GNOME Wayland. Review logs record the Linux regression results. | Existing Linux bridge remains the supported implementation. | Accepted Linux installer baseline **PASS**. |
| Windows x86-64 | **PASS** for the accepted installer, Flex Island, and Focus Clock | **NOT TESTED** on Windows for this browser polish. The Windows QA job adds Identity and Tab Atlas with accessibility checks enabled. | **BLOCKED**. Review-only native pipe source cross-compiles. Parent integration, packaged sidecar/client integration, native cross-account and logon-session testing, and two-client Windows G5 evidence are pending. Activation remains disabled. | Accepted baseline **PASS** for installation, basic launch, per-user profile, and profile-preserving lifecycle. This candidate awaits an approved Windows build and native review. |
| macOS Apple Silicon | **NOT TESTED** | **NOT TESTED** | **BLOCKED** on an unsupported transport | **BLOCKED** without a native host |
| macOS Intel | **NOT TESTED** | **NOT TESTED** | **BLOCKED** on an unsupported transport | **BLOCKED** without a native host |

The Settings changes are covered in the [branding review](M6-02-BRANDING.md). See [Tab Atlas icons](M6-02-TAB-ATLAS.md) and the [Windows MCP threat model and validation requirements](M6-02-MCP.md#native-transport-review). A new Windows build requires explicit Product Owner approval for the exact draft PR revision.

## Accepted M6-01 baseline

| Item | Verified value |
| --- | --- |
| Accepted motion-smoothing source | `f26e6d7a9a29a53b4c43c50d5e2d2f691ecbcd9c` |
| Accepted Git tree | `12de2e4e0ab940e5964ffef51f8980e0f4e8943a` |
| Original artifact manifest product commit | `97a0a0b0f11a3f279dcf61370ddb64fa8477c2a3` |
| Linux package BuildID | `20261230182836` |
| Compiled Gecko BuildID reported by the running browser | `20261202012535` |
| Firefox ESR and artifact pin | `153.9.0` at `ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1` |
| Validation branch | `feature/m6-02-cross-platform-validation` |

The accepted artifacts were produced while the motion changes were in the working tree. The installer’s Python sources, all artwork, and its embedded browser payload matched the accepted files byte-for-byte. The motion changes were committed separately, leaving a clean tree before branching for M6-02. The original manifest and artifact bytes were retained. All six integration patch digests and all 236 tracked overlay files matched the pinned product reconstruction.

The package BuildID is stamped in the packaged INI files and package metadata. The launcher updated the profile runtime stamp during the upgrade, and the running browser reported the pinned binary's compiled Gecko BuildID. The executable and browser resources match the accepted Linux package.

## Initial platform and packaging audit

| Platform | Environment and build dependencies | Build | Native install and lifecycle | Security and accessibility |
| --- | --- | --- | --- | --- |
| Ubuntu 26.04 LTS x86-64 | Linux 7.0.0-48, glibc 2.43, GNOME Shell 50.1 and Wayland, GTK 4.22.4 and PyGObject for Setup, GTK3 for Gecko, PipeWire for audio, Python 3.14.4, Node 24.19.0 for MCP | **PASS** for the pinned Mozilla artifact build and three accepted distributions | **PASS** for graphical setup and user-local lifecycle. Portable runtime launched. Debian archive and package metadata verified. New system package-manager transaction **NOT TESTED** | Scoped live MCP G5 and browser-chrome accessibility **PASS**. |
| Windows x86-64 | Windows 11 x86-64 is the proposed test host. The pinned build needs MozillaBuild and Mozilla's Windows toolchain bootstrap. Package assembly needs a native installer toolchain. QEMU is present locally, and no approved Windows guest or test host was available. | **BLOCKED** | **BLOCKED** | **NOT TESTED**. The approved Linux MCP bridge fails closed on unsupported platforms. |
| macOS Apple Silicon | An arm64 Mac with an OS and Xcode SDK that meet the pinned engine's host requirements. Mozilla's setup uses Xcode command-line tools, Homebrew, and supported Python. A native disk image needs macOS packaging tools. | **BLOCKED** | **BLOCKED** | **NOT TESTED**. Unsigned development bundles and downloaded packages have different launch constraints under Gatekeeper. |
| macOS Intel | An x86-64 Mac that supports a compatible macOS and Xcode combination. The build and native runtime need independent x86-64 verification. | **BLOCKED** | **BLOCKED** | **NOT TESTED**. Availability and suitability of Intel hardware remain open. |

Official setup references are [Mozilla's Windows build guide](https://source.firefox.dev/docs/setup/windows_build.html), [Mozilla's macOS build guide](https://source.firefox.dev/docs/setup/macos_build.html), [Microsoft's Windows Installer contexts](https://learn.microsoft.com/en-us/windows/desktop/Msi/installation-context), and [Apple's distribution guide](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution).

The Windows template records the proposed Zoar identity. The pinned upstream NSIS installer still contains Firefox registry names and Mozilla service and installer integrations. A Windows package needs Zoar-specific installed-app identity, shortcuts and icons, profile location, updater defaults, and uninstall scope. A side-by-side installation with Firefox must establish that neither product changes the other's registration or profile.

The macOS template records the intended bundle and profile identity. Native packaging needs to retain the Gecko-generated bundle metadata and helper applications and supply a Zoar icon and asset catalog. A native app and disk image should preserve the existing profiles under Application Support during upgrade and removal.

The accepted GTK wizard carries the full Liquid Aurora experience on Linux. Windows and macOS native packages should use their own install and accessibility conventions with branded artwork sourced from the approved design. First Launch Onboarding, profile isolation, Mozilla/Gecko attribution, and update policies are part of the native package acceptance checks. The existing MCP IPC implementation restricts eligibility to Linux x86-64 with the supported glibc ABI. Any non-Linux package must preserve that default-off, fail-closed behavior.

## Linux native lifecycle

The accepted graphical installer opened on a private GNOME Wayland display. The review recording shows all installer stages and a completed test install. The lifecycle test installed the previous Linux package into a disposable user-local location, launched First Launch Onboarding, created a workspace, and restarted. It then verified checksum rejection and cancellation rollback, upgraded from package BuildID `20261230175946` to `20261230182836`, relaunched, and uninstalled. Onboarding state, the workspace, and the user profile were preserved. The new package stamp replaced the previous one.

The `.deb` and portable archive contain 53 identical runtime files. Their policy and AutoConfig files disable app updates. The portable browser's packaged `browser/omni.ja` matched the pinned Mach package. The graphical archive's embedded portable payload matched its manifest and sidecar checksum. See the [installation guide](PACKAGING.md#installing-running--uninstalling-ubuntu-linux-x86-64) for rootless graphical or portable installation and the system Debian package procedure.

## Linux regression gates

| Gate | Result | Evidence file |
| --- | --- | --- |
| G3 persistence | **PASS** · 11 cases after seeding | `g3-final/persistence.json` |
| G4 native compatibility | **PASS** · 880 expected results, zero unexpected | `g4-confirmed.log` |
| Scoped live G5 | **PASS** · all nine scoped areas, 5A–5H and 5J | `m505-security-matrix.json` |
| Baseline xpcshell | **PASS** · 17 tests, including both Places checks | `xpcshell-baseline.log` |
| Browser-chrome with accessibility checks | **PASS** · 28 tests and 1,485 expected results, zero unexpected | `browser-chrome-a11y-final.log` |
| Setup unit and integration | **PASS** · six tests | `installer-tests.log` |
| MCP sidecar | **PASS** · 20 tests | `mcp-sidecar-final.log` |

The initial accessibility run lacked an XDG Documents directory. A subsequent run overlapped another harness using the Marionette port. The final G4 and accessibility runs used isolated user directories and ran sequentially with the same browser sources.

## Feature compatibility

The table below records the initial Linux validation. Windows results for the later accepted installer and browser fixes appear in the final polish review matrix above.

| Feature | Linux x86-64 | Evidence |
| --- | --- | --- |
| Zero Tab Interface and Flex Island | **PASS** | Live Wayland with the tab and empty bookmarks strips collapsed, zero horizontal island offset, and zero vertical Focus Clock offset. |
| Tab Atlas workspace editing and pointer movement | **PASS** | Live Wayland workspace creation, restart, and a WebDriver pointer sweep that preserved the open form and draft. Browser tests exercised tooltips and intentional dismissal. |
| Persistent Workspaces | **PASS** | G3 persistence matrix and the live upgrade preserving the created workspace. |
| Radial Switcher and keyboard shortcuts | **PASS** | Live Wayland Alt+Shift+A and Ctrl+Tab open, close, and commit checks. |
| Focus Clock, alarm audio, timer, and Pomodoro | **PASS** | A live alarm, timer completion, and Pomodoro cue each produced an active PipeWire stream. Stop and mute checks cleared or suppressed playback. Restart restored alarm and settings. |
| Soft Aurora Wave | **PASS** | Browser-chrome tests for the loading indicator, including theme and reduced-motion behavior. |
| Lazy Loading | **PASS** | 1, 50, and 200 pending tabs in each feature-flag state, 260 tabs with Zoar enabled, and the native eager preference. Metadata operations in the 260-tab case made zero page requests. Explicit selection caused one insertion and one fixture request. |
| Private Browsing isolation | **PASS** | G3 privacy cases and the scoped live G5 profile eligibility checks. |
| Session restoration and crash recovery | **PASS** | G3 clean restart, process termination at persistence boundaries, and corrupt-graph recovery. |
| Native window controls | **PASS** | Browser-chrome native fallback and window-scoped checks. The live Wayland browser maximized and restored, and the 200% window retained its visible Close control. |
| Scaling, light and dark themes, and reduced motion | **PASS** | Native Wayland 2.0 device pixel ratio and screenshot, both GTK installer themes, and static reduced-motion poster. |
| First Launch Onboarding | **PASS** | Live first launch, completion, restart, and upgrade with the onboarding preference preserved. |
| MCP V1 default-off and safeguards | **PASS** | Scoped live G5 and 20 sidecar tests on the accepted Linux configuration. Ordinary installations leave the bridge disabled. |

## Accepted Linux artifacts

| Artifact filename | Size in bytes | SHA-256 |
| --- | ---: | --- |
| `zoar-browser-153.9.0-linux-x86_64-setup.run` | 132805133 | `6f17aa100e8288dcc62e975cff26be17500204d3f13e20d87e261c239d39af91` |
| `zoar-browser_153.9.0-1_amd64.deb` | 94255420 | `5ff103e94043c86b04b2a6631789387b610abacbc99da9889a9ba2d3d1bb6c0b` |
| `zoar-browser-153.9.0-linux-x86_64.tar.xz` | 88411292 | `891c9c4da0a0cc53e3e1da57ed1bdf9cfbddec97eba1deae9110e355300fd2ee` |

The graphical installer is 126.65 MiB. Peak installer-process RSS was 139.25 and 340.24 MiB in two dark-theme runs, 141.23 MiB in light theme, and 136.19 MiB with reduced motion. These whole-process measurements exclude the compositor and dedicated GPU memory. The installer retained a window of at most 11 cached samples plus the poster. The accepted 60 Hz measurements included occasional presentation stalls, with worst intervals of 292.0 ms in dark theme and 78.6 ms in light theme.

The graphical launcher left its private extraction directories in the disposable test area after exit. Each held about 127 MiB. The shell uses `exec` to hand off to the wizard, which leaves the shell's cleanup trap unavailable on normal GUI exit. The install transaction and profile-preserving uninstall passed independently.

The local evidence is under `logs/m6-02-cross-platform-validation/` beside the product repository. The browser recording and screenshots show the test session, including the WebDriver indicator in the address bar. The accepted distribution, frame pacing data, and original installer Wayland recording are under `logs/m6-01-motion-smoothing/`. The handoff manifest records filenames, sizes, SHA-256 checksums, and exact Git provenance.
