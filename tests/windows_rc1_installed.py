"""Verify the exact, unsigned release-mode installer on a disposable Windows runner."""

import argparse
import base64
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import winreg
from zipfile import ZipFile


PRODUCT_SHA = 'd9b89559cb563c0b74fa1d0a93e46953362c0fef'
GECKO_SHA = 'ddb95fa1bb32e33d7ed8c6b615d83b0fb18eadd1'
QA_SHA = '1758ed14572e0c68471b5dc22772ebf7cab63d1f'
QA_SHA256 = '46db40bdc081bd71f81798c5b51c0c361929ea059f0e91a96099324388df1864'
GATE = 'zoar.mcp.windows.enabled'
UI = Path(__file__).resolve().parents[1] / 'scripts/validate-windows-rc1-ui.ps1'
PROFILE_FILES = ('prefs.js', 'places.sqlite', 'sessionstore.jsonlz4', 'zoar-workspaces.json')
SETUP_ARGS = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART']


def digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


def snapshot(paths):
    return {path: digest(path) for path in paths}


def manifest(bundle, revision, classification):
    data = json.loads((bundle / 'package-manifest.json').read_text(encoding='utf-8-sig'))
    assert (data['productCommit'], data['upstreamCommit'], data['architecture'], data['classification']) == (
        revision, GECKO_SHA, 'windows-x86_64', classification
    ), data
    artifact, = data['artifacts']
    assert Path(artifact['file']).name == artifact['file'] and artifact['file'].endswith('.exe')
    installer = bundle / artifact['file']
    assert installer.stat().st_size == artifact['bytes'] and digest(installer) == artifact['sha256']
    assert data['mcpDefaultOff'] and not data['appUpdateEnabled'], data
    return installer, data


def installer_run(executable, *arguments):
    subprocess.run([str(executable), *SETUP_ARGS, *arguments], timeout=240, check=True)


def ui(mode, product, output, installer=None):
    args = ['powershell.exe', '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'RemoteSigned',
            '-File', str(UI), '-Mode', mode, '-Output', str(output), '-Product', str(product)]
    if installer:
        args.extend(('-Installer', str(installer)))
    # Strip pwsh's inherited PSModulePath so Windows PowerShell 5.1 resolves built-in modules cleanly.
    env = {k: v for k, v in os.environ.items() if k.upper() != 'PSMODULEPATH'}
    subprocess.run(args, env=env, timeout=360, check=True)


def application_identity(runtime, expected):
    data = json.loads((runtime / 'zoar-package-metadata.json').read_text(encoding='utf-8-sig'))
    for key in ('productCommit', 'upstreamCommit', 'buildId'):
        assert data[key] == expected[key], (key, data[key], expected[key])


def release_payload(runtime, product, previous_qa=False):
    config = (runtime / 'zoar.cfg').read_text(encoding='utf-8-sig')
    assert f'lockPref("{GATE}", false);' in config
    assert f'defaultPref("{GATE}", true);' not in config
    assert json.loads((runtime / 'distribution/policies.json').read_text())['policies']['DisableAppUpdate']
    for name in ('updater.exe', 'maintenanceservice.exe', 'maintenanceservice_installer.exe', 'default-browser-agent.exe'):
        assert not (runtime / name).exists(), name
    with ZipFile(runtime / 'omni.ja') as omni:
        assert 'modules/UpdateServiceStub.sys.mjs' in omni.namelist()
        text = omni.read('chrome/toolkit/content/global/license.html')
        assert b'Mozilla Public License 2.0' in text
    licenses = runtime.parent / 'licenses'
    for name in ('LICENSE', 'NOTICE', 'LICENSE-Go', 'LICENSE-feather', 'LICENSE-lucide', 'AUDIO-PROVENANCE.md'):
        assert (licenses / name).stat().st_size > 0, name
    installed_notice = digest(licenses / 'THIRD_PARTY_LICENSES.md')
    approved_notice = digest(product / 'THIRD_PARTY_LICENSES.md')
    assert installed_notice == approved_notice, (installed_notice, approved_notice)
    remnants = [name for name in ('zoar-mcp-pipe.exe', 'zoar-mcp-sidecar') if (runtime / name).exists()]
    if not previous_qa:
        assert not remnants, remnants
    return remnants


def screenshot(client, output, name):
    content = client.call('WebDriver:TakeScreenshot', {'full': False})['value']
    (output / f'{name}.png').write_bytes(base64.b64decode(content, validate=True))


def check_browser(qa, client, base, *, onboarding=False):
    qa.ready(client, base)
    values = qa.script(client, base, '''
const win = normal[0];
const toolbar = win.document.getElementById("TabsToolbar");
const { ZoarMcpGateway } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);
const mcp = ZoarMcpGateway.getUiState(win);
return {
  normalWindows: normal.length,
  nativeStrip: toolbar.getBoundingClientRect().height,
  collapsed: toolbar.collapsed,
  legacyRestore: normal.some(w => w.gBrowser.tabs.some(tab =>
    ["about:sessionrestore", "about:welcomeback"].includes(urlOf(tab)))),
  updatePolicyDisabled: !Services.policies.isAllowed("appUpdate"),
  updateManual: Services.prefs.getStringPref("app.update.url.manual", ""),
  updateDetails: Services.prefs.getStringPref("app.update.url.details", ""),
  compiledBuildId: Services.appinfo.appBuildID,
  mcpLocked: Services.prefs.prefIsLocked("zoar.mcp.windows.enabled"),
  mcpPref: Services.prefs.getBoolPref("zoar.mcp.windows.enabled", true),
  mcpEnabled: mcp.enabled,
  mcpReason: mcp.eligibility.reason,
  endpoint: mcp.endpointPath,
};
''')
    assert values['nativeStrip'] == 0 and values['collapsed'] and not values['legacyRestore'], values
    assert values['compiledBuildId'] == '20261202012535', values
    assert values['updatePolicyDisabled'] and not values['updateManual'] and not values['updateDetails'], values
    assert values['mcpLocked'] and not values['mcpPref'] and not values['mcpEnabled'] and not values['endpoint'], values
    assert values['mcpReason'] == 'windows_mcp_disabled_pending_validation', values
    if onboarding:
        qa.wait_for(lambda: qa.script(client, base, 'return normal[0].gBrowser.currentURI.spec === "about:zoar-welcome";'), 'First Launch Onboarding')
    print(f'PASS installed browser layout, disabled upstream updates and locked MCP gate {json.dumps(values)}', flush=True)
    return values


@contextmanager
def exclusive_file(path):
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    handle = create(str(path), 0x80000000, 0, None, 3, 0x80, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        yield
    finally:
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel.CloseHandle(handle)


def rollback_probe(installer, runtime, protected):
    witness = runtime.parent / 'licenses/THIRD_PARTY_LICENSES.md'
    before = digest(witness)
    application = snapshot([witness, runtime / 'zoar.cfg', runtime / 'zoar-package-metadata.json',
                            runtime / 'omni.ja', runtime.parent / 'zoar-browser.exe'])
    observed_write = False
    locked = runtime / 'zoar-package-metadata.json'
    with exclusive_file(locked):
        process = subprocess.Popen([str(installer), *SETUP_ARGS])
        deadline = time.monotonic() + 150
        while process.poll() is None and time.monotonic() < deadline:
            try:
                observed_write |= digest(witness) != before
            except (PermissionError, FileNotFoundError):
                pass
            time.sleep(.075)
        if process.poll() is None:
            subprocess.run(['taskkill.exe', '/PID', str(process.pid), '/T', '/F'], check=True, timeout=30)
            raise RuntimeError('The blocked install did not return within 150 seconds')
        assert process.returncode != 0, 'The deliberately blocked upgrade unexpectedly succeeded'
    assert snapshot(protected) == protected, 'Failed upgrade touched the previous profile'
    after_app = snapshot(list(application))
    unrestored = sorted(
        str(path.relative_to(runtime.parent))
        for path, old_digest in application.items()
        if after_app[path] != old_digest
    )
    restored = not unrestored
    if restored:
        message = 'in-progress application writes followed by rollback' if observed_write else 'failed install preserved application files and profile (write was too brief or absent)'
        print(f'PASS native setup rejection, exit {process.returncode}, {message}', flush=True)
    else:
        print(
            f'FAIL native setup mid-upgrade abort (exit {process.returncode}) left overwritten application files unrestored: {unrestored} (closed profile bytes preserved)',
            flush=True,
        )
    return {
        'exitCode': process.returncode,
        'observedCandidateFileBeforeRollback': observed_write,
        'profilePreserved': True,
        'applicationRestored': restored,
        'unrestoredFiles': unrestored,
    }


def uninstall(app, profile, firefox_sentinel):
    before = snapshot([profile / name for name in PROFILE_FILES if (profile / name).is_file()] + [firefox_sentinel])
    installer_run(app / 'unins000.exe')
    assert snapshot(before) == before
    assert not (app / 'zoar-browser.exe').exists() and not (app / 'runtime/firefox.exe').exists()
    assert not (app / 'runtime/zoar-mcp-pipe.exe').exists()
    assert not (app / 'runtime/zoar-mcp-sidecar/dist/src/index.js').exists()
    for path in (Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Zoar Browser/Zoar Browser.lnk',
                 Path(os.environ['USERPROFILE']) / 'Desktop/Zoar Browser.lnk'):
        assert not path.exists(), path
    reg_path = r'Software\Mozilla\Firefox\TaskBarIDs'
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
            try:
                value = winreg.QueryValueEx(key, str(app / 'runtime'))
            except FileNotFoundError:
                pass
            else:
                raise AssertionError(f'Uninstall left TaskBarIDs value {value!r}')
    except FileNotFoundError:
        pass
    print('PASS per-user uninstall removes runtime, shortcuts and taskbar registration and preserves Zoar and Firefox fixtures', flush=True)
    return len(before)


def installed(qa, options, scratch, server):
    old, old_data = manifest(options.baseline, QA_SHA, 'qa')
    final, candidate = manifest(options.candidate, PRODUCT_SHA, 'release-candidate')
    assert digest(old) == QA_SHA256 and old_data['buildId'] == '20270101144602'
    assert not candidate['windowsMcpQaAvailable'] and final.name.endswith('-setup-rc.exe')
    app = Path(os.environ['LOCALAPPDATA']) / 'Programs/Zoar Browser'
    profile_root = Path(os.environ['APPDATA']) / 'Zoar Browser'
    profile = profile_root / 'Profiles/default'
    runtime = app / 'runtime'
    binary = runtime / 'firefox.exe'
    assert not app.exists() and not profile_root.exists(), 'The runner account must be disposable'
    os.environ.update(MOZ_APP_LAUNCHER=str(app / 'zoar-browser.exe'), MOZ_APP_REMOTINGNAME='zoar-browser', MOZ_PURGE_CACHES='1')
    for var in ('XUL_APP_FILE', 'XRE_PROFILE_PATH', 'XRE_PROFILE_LOCAL_PATH', 'MOZ_HEADLESS'):
        os.environ.pop(var, None)
    base = f'http://127.0.0.1:{server.server_port}'
    firefox_sentinel = Path(os.environ['APPDATA']) / 'Mozilla/Firefox/Profiles' / f'{scratch.name}-unrelated-fixture' / 'user.js'
    firefox_sentinel.parent.mkdir(parents=True)
    firefox_sentinel.write_text('// Firefox isolation fixture\n')
    preexisting_temp = set(Path(os.environ['LOCALAPPDATA']).glob('ZoarSetup-*'))

    ui('install', options.product, options.output, final)
    assert set(Path(os.environ['LOCALAPPDATA']).glob('ZoarSetup-*')) == preexisting_temp
    application_identity(runtime, candidate)
    release_payload(runtime, options.product)
    ui('inspect', options.product, options.output)
    fresh = scratch / 'onboarding'
    fresh.mkdir()
    with qa.browser(binary, options.output, fresh, 'fresh-rc1', socket_timeout=30, **{'zoar.onboarding.enabled': True}) as (client, _):
        first = check_browser(qa, client, base, onboarding=True)
        screenshot(client, options.output, 'rc1-fresh-onboarding')
    ui('launch', options.product, options.output)
    uninstall(app, profile, firefox_sentinel)
    profile_root.rename(Path(os.environ['APPDATA']) / f'{scratch.name}-fresh-profile-preserved')

    installer_run(old, '/TASKS=desktopicon')
    application_identity(runtime, old_data)
    assert (runtime / 'zoar-mcp-pipe.exe').is_file()
    profile.mkdir(parents=True)
    prefs = {'zoar.onboarding.enabled': False, 'socket_timeout': 30}
    with qa.browser(binary, options.output, profile, 'qa-seed', **prefs) as (client, _):
        qa.ready(client, base)
        assert qa.script(client, base, """
Services.prefs.getDefaultBranch("").setBoolPref("zoar.mcp.windows.enabled", false);
Services.prefs.setBoolPref("zoar.mcp.windows.enabled", true);
Services.prefs.savePrefFile(null);
return true;
""")
        qa.script(client, base, qa.SEED)
        qa.result(client, base)
        seed = qa.state(client, base)
        assert all(tab['container'] > 0 for win in seed['windows'] for tab in win['tabs']), seed
    assert f'user_pref("{GATE}", true);' in (profile / 'prefs.js').read_text()
    protected = snapshot([profile / name for name in PROFILE_FILES] + [firefox_sentinel])
    rollback = rollback_probe(final, runtime, protected)
    assert set(Path(os.environ['LOCALAPPDATA']).glob('ZoarSetup-*')) == preexisting_temp
    if rollback['applicationRestored']:
        application_identity(runtime, old_data)
        rollback['reinstallRecoveryTested'] = False
    else:
        # Verify clean recovery by re-running the prior installer before testing clean QA -> RC1 upgrade.
        installer_run(old, '/TASKS=desktopicon')
        application_identity(runtime, old_data)
        assert snapshot(protected) == protected, 'Recovery reinstall touched the closed profiles'
        rollback['reinstallRecoveryTested'] = True
        rollback['reinstallRecoveryPassed'] = True
        print('PASS re-running prior installer cleanly recovered application directory with profile intact', flush=True)

    installer_run(final)
    application_identity(runtime, candidate)
    assert snapshot(protected) == protected, 'Successful upgrade changed the closed profiles'
    remnants = release_payload(runtime, options.product, previous_qa=True)
    ui('inspect', options.product, options.output)
    print(f'PASS exact QA to RC1 upgrade preserved profile bytes. Prior QA files still present: {remnants}', flush=True)
    with qa.browser(binary, options.output, profile, 'upgraded-rc1', **prefs) as (client, _):
        assert qa.state(client, base) == seed, 'Upgrade changed tabs, containers, history, or workspaces'
        upgraded = check_browser(qa, client, base)
        assert qa.script(client, base, '''
const { ZoarMcpGateway } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs"
);
const task = () => ZoarMcpGateway.enable({ window: normal[0], userConsent: true });
begin();
return true;
''')
        denied = qa.result(client, base)
        assert denied['ok'] is False, denied
        assert check_browser(qa, client, base)['endpoint'] is None
        print('PASS explicit enable request cannot start release-mode Windows MCP on an upgraded QA profile', flush=True)
        assert not (profile / 'zoar-mcp/endpoint.json').exists()
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r'Software\Mozilla\Firefox\TaskBarIDs'):
            pass
        screenshot(client, options.output, 'rc1-upgraded-browser')
    with qa.browser(binary, options.output, profile, 'restarted-rc1', **prefs) as (client, _):
        assert qa.state(client, base) == seed
        check_browser(qa, client, base)
    subprocess.run([sys.executable, '-u', str(options.product / 'tests/navigation_session_qa.py'), str(binary), str(options.output)],
                   check=True, timeout=600)
    kept = uninstall(app, profile, firefox_sentinel)
    report = {'source': PRODUCT_SHA, 'engine': GECKO_SHA, 'buildId': candidate['buildId'],
              'baselineBuildId': old_data['buildId'], 'fresh': first, 'rollback': rollback,
              'upgrade': upgraded, 'preservedFiles': kept, 'priorQaFilesAfterUpgrade': remnants}
    (options.output / 'windows-rc1-validation.json').write_text(json.dumps(report, indent=2) + '\n')
    if not rollback['applicationRestored']:
        raise AssertionError(
            f"Windows RC1 mid-upgrade abort did not restore overwritten application files: {rollback['unrestoredFiles']}"
        )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('product', 'baseline', 'candidate', 'output'):
        parser.add_argument(f'--{name}', type=Path, required=True)
    options = parser.parse_args()
    if os.name != 'nt' or os.environ.get('GITHUB_ACTIONS') != 'true':
        parser.error('This fixture requires a disposable native Windows Actions account')
    for name in ('product', 'baseline', 'candidate', 'output'):
        setattr(options, name, getattr(options, name).resolve())
    options.output.mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(options.product / 'src/browser/components/zoar/test/benchmarks'))
    import persistence_matrix as qa
    with tempfile.TemporaryDirectory(prefix='zoar-rc1-windows-') as tmp, qa.FixtureServer() as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            installed(qa, options, Path(tmp).resolve(), server)
        finally:
            server.shutdown()
            thread.join()


if __name__ == '__main__':
    main()
