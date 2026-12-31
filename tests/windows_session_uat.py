"""Native browser startup and session UAT for two exact Zoar Windows QA packages."""

import argparse
import base64
import contextlib
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading


BASELINE = "dd8d8ea2bd54abb434b0ab9022553f6620a7544c"
CANDIDATE = "f3e35ca82df7a03af6dfc5211de7fc16cb5af9dd"
CANDIDATE_BUILD = "20261231171643"
CANDIDATE_SHA256 = "c35d2f80ef9f2cbf819cf191aa3c299a11c63003b29e4b71dd7c346ee269e19c"

LAYOUT = """
const { SessionStartup } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStartup.sys.mjs"
);
return {
  crashed: SessionStartup.willRestoreAsCrashed(),
  windows: normal.map(win => {
    const doc = win.document;
    const toolbar = doc.getElementById("TabsToolbar");
    const bounds = id => {
      const rect = doc.getElementById(id)?.getBoundingClientRect();
      return rect ? [rect.left, rect.top, rect.width, rect.height] : null;
    };
    return {
      width: win.innerWidth,
      phase: ZoarWindow.getPhase(win),
      toolbarHidden: doc.getElementById("navigator-toolbox")
        ?.hasAttribute("data-zoar-tab-strip-hidden"),
      atlas: bounds("zoar-atlas-button"),
      menu: bounds("PanelUI-menu-button"),
      content: bounds("browser"),
      highContrast: win.matchMedia("(forced-colors: active)").matches,
      verticalTabs: Services.prefs.getBoolPref("sidebar.verticalTabs", false),
      collapsed: toolbar.collapsed,
      height: toolbar.getBoundingClientRect().height,
      selected: win.gBrowser.currentURI.spec,
      legacy: win.gBrowser.openTabs.some(tab =>
        ["about:sessionrestore", "about:welcomeback"].includes(urlOf(tab))
      ),
      pendingFixtures: win.gBrowser.openTabs.filter(tab =>
        urlOf(tab)?.startsWith(base) && tab.hasAttribute("pending")
      ).length,
    };
  }),
};
"""

OPEN_ATLAS = """
const win = normal.find(win => win.gBrowser.openTabs.some(tab => native(tab)?.id === params[0]));
const button = win?.document.getElementById("zoar-atlas-button");
if (!button || !button.getBoundingClientRect().width) {
  return false;
}
if (!win.document.querySelector("#zoar-tab-atlas")) {
  button.click();
}
return true;
"""

OPEN_FOLDER = """
const win = normal.find(win => win.gBrowser.openTabs.some(tab => native(tab)?.id === params[0]));
const folder = win?.document.querySelector('.zoar-atlas-card[data-atlas-folder="' + params[1] + '"]');
if (!folder) {
  return false;
}
folder.click();
return true;
"""

CHOOSE_TAB = """
const win = normal.find(win => win.gBrowser.openTabs.some(tab => native(tab)?.id === params[0]));
const card = win?.document.querySelector('[data-atlas-tab="' + params[0] + '"]');
if (!card || card.disabled) {
  return false;
}
card.click();
return true;
"""


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def verified_installer(bundle, revision):
    metadata = json.loads((bundle / "package-manifest.json").read_text(encoding="utf-8"))
    assert metadata["productCommit"] == revision, metadata
    assert metadata["architecture"] == "windows-x86_64", metadata
    artifact, = metadata["artifacts"]
    filename = artifact["file"]
    assert filename == Path(filename).name and filename.endswith(".exe"), filename
    path = bundle / filename
    assert path.stat().st_size == artifact["bytes"] and sha256(path) == artifact["sha256"], path
    if revision == CANDIDATE:
        assert metadata["buildId"] == CANDIDATE_BUILD, metadata
        assert artifact["sha256"] == CANDIDATE_SHA256, artifact
    return path, metadata


def install(installer, metadata, runtime):
    subprocess.run([str(installer), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"],
                   check=True, timeout=240)
    actual = json.loads((runtime / "zoar-package-metadata.json").read_text(encoding="utf-8"))
    for key in ("productCommit", "buildId", "upstreamCommit"):
        assert actual[key] == metadata[key], (key, actual[key], metadata[key])


def stop_fixture(process, binary, profile, scratch, disposable_default):
    assert process.poll() is None
    assert Path(process.args[0]).resolve() == binary.resolve()
    assert str(profile) in process.args and "--new-instance" in process.args
    assert profile == disposable_default or profile.is_relative_to(scratch)
    taskkill = Path(os.environ["SystemRoot"]) / "System32" / "taskkill.exe"
    subprocess.run([str(taskkill), "/PID", str(process.pid), "/T", "/F"],
                   check=True, timeout=30)
    assert process.wait(timeout=30) != 0, "Expected a forced browser exit"
    print(f"PASS Windows taskkill forced the fixture process tree to exit ({process.pid})", flush=True)


def screenshot(client, output, name):
    value = client.call("WebDriver:TakeScreenshot", {"full": False})["value"]
    (output / f"{name}.png").write_bytes(base64.b64decode(value))


def assert_zero_tabs(layout):
    assert layout["windows"], layout
    for win in layout["windows"]:
        assert win["collapsed"] and win["height"] == 0 and not win["legacy"], layout


def sample_startup(qa, client, base, output, name):
    first = qa.script(client, base, LAYOUT)
    assert not any(win["legacy"] for win in first["windows"]), first
    final = first

    def settled():
        nonlocal final
        final = qa.script(client, base, LAYOUT)
        assert not any(win["legacy"] for win in final["windows"]), final
        return final["windows"] and all(win["collapsed"] and win["height"] == 0 for win in final["windows"])

    try:
        qa.wait_for(settled, "Zoar chrome and native window layout", timeout=8)
    except TimeoutError:
        screenshot(client, output, f"{name}-layout-failure")
        raise AssertionError({"first": first, "final": final}) from None
    if first != final:
        print(f"{name} initial layout: {json.dumps(first)}", flush=True)
    print(f"{name} settled layout: {json.dumps(final)}", flush=True)
    final["firstSample"] = first["windows"]
    return final


def compare_recovered(qa, client, base, seeded, server, requests, output, label):
    restored = qa.state(client, base)
    assert restored["graph"] == seeded["graph"], restored
    assert server.counts("/w")["documents"] == requests, "Recovered content loaded without selection"
    layout = sample_startup(qa, client, base, output, label)
    assert_zero_tabs(layout)
    for before, after, win in zip(seeded["windows"], restored["windows"], layout["windows"], strict=True):
        assert win["selected"] == "about:blank" and win["pendingFixtures"] == 2, layout
        assert before["selectedWorkspaceId"] == after["selectedWorkspaceId"], after
        for original, tab in zip(before["tabs"], after["tabs"], strict=True):
            assert tab == {**original, "selected": False, "lazy": tab["lazy"]}, tab
    screenshot(client, output, label)
    parent_by_folder = {folder["id"]: folder["parentId"] for folder in restored["graph"]["folders"]}
    reopened = []
    for window_index, win in enumerate(restored["windows"], 1):
        for tab_index, tab in enumerate(win["tabs"], 1):
            tab_id = tab["metadata"]["id"]
            qa.wait_for(lambda: qa.script(client, base, OPEN_ATLAS, tab_id), "Open recovered Atlas")
            folder = None if tab["pinned"] else tab["metadata"]["folderId"]
            chain = []
            while folder:
                chain.append(folder)
                folder = parent_by_folder[folder]
            for folder_id in reversed(chain):
                qa.wait_for(lambda: qa.script(client, base, OPEN_FOLDER, tab_id, folder_id),
                            "Open a restored folder through Atlas")
            screenshot(client, output, f"{label}-atlas-{window_index}-{tab_index}")
            qa.wait_for(lambda: qa.script(client, base, CHOOSE_TAB, tab_id), "Select recovered Atlas card")
            qa.wait_for(lambda: qa.script(client, base, """
return normal.some(win => win.gBrowser.currentURI.spec === params[0] &&
  !win.gBrowser.selectedTab.hasAttribute("pending"));
""", tab["url"]), "Recovered tab finished loading")
            reopened.append(tab)
    assert_zero_tabs(qa.script(client, base, LAYOUT))
    layout["reopenedTabs"] = reopened
    print(f"PASS {label}: each recovered tab reopened through Atlas", flush=True)
    return layout


def run(qa, old, candidate, scratch, output, server):
    base = f"http://127.0.0.1:{server.server_port}"
    app = Path(os.environ["LOCALAPPDATA"]) / "Programs" / "Zoar Browser"
    default_profile = Path(os.environ["APPDATA"]) / "Zoar Browser" / "Profiles" / "default"
    if app.exists() or default_profile.parent.parent.exists():
        raise RuntimeError("Use a disposable Windows account with no existing Zoar installation or profiles")
    runtime = app / "runtime"
    binary = runtime / "firefox.exe"
    # Mirror the installed launcher's environment and cache invalidation.
    # Add Marionette on the runtime process solely to inspect the fixture.
    os.environ["MOZ_APP_LAUNCHER"] = str(app / "zoar-browser.exe")
    os.environ["MOZ_APP_REMOTINGNAME"] = "zoar-browser"
    os.environ["MOZ_PURGE_CACHES"] = "1"
    for name in ("XUL_APP_FILE", "XRE_PROFILE_PATH", "XRE_PROFILE_LOCAL_PATH"):
        os.environ.pop(name, None)
    display = os.environ.get("ZOAR_UAT_DISPLAY", "headless")
    if display == "headless":
        os.environ["MOZ_HEADLESS"] = "1"
    else:
        os.environ.pop("MOZ_HEADLESS", None)
    profile = default_profile
    fixture_prefs = {"zoar.onboarding.enabled": False}
    eager = {**fixture_prefs, "browser.startup.page": 1, "browser.sessionstore.max_resumed_crashes": 0,
             "browser.sessionstore.restore_on_demand": False,
             "browser.sessionstore.restore_pinned_tabs_on_demand": False,
             "browser.sessionstore.resume_session_once": False}
    report = {"baseline": old[1]["productCommit"], "candidate": candidate[1]["productCommit"],
              "buildId": candidate[1]["buildId"], "display": display}

    install(*old, runtime)
    profile.mkdir(parents=True, exist_ok=True)
    with qa.browser(binary, output, profile, "baseline-seed", **fixture_prefs) as (client, _):
        qa.ready(client, base)
        qa.script(client, base, qa.SEED)
        qa.result(client, base)
        seeded = qa.state(client, base)
        assert all(tab["container"] > 0 for win in seeded["windows"] for tab in win["tabs"]), seeded
        report["baselineLayout"] = qa.script(client, base, LAYOUT)
        assert any(win["height"] > 0 for win in report["baselineLayout"]["windows"])
        screenshot(client, output, "baseline-native-strip")

    legacy = scratch / "legacy"
    qa.copy_profile(profile, legacy)
    with qa.browser(binary, output, legacy, "baseline-encode-legacy", **fixture_prefs) as (client, _):
        qa.state(client, base)
        qa.script(client, base, """
const task = async () => {
  await checkpoint();
  const original = JSON.parse(SS.getBrowserState());
  const url = "about:sessionrestore";
  const { E10SUtils } = ChromeUtils.importESModule("resource://gre/modules/E10SUtils.sys.mjs");
  const entry = { url, triggeringPrincipal_base64: E10SUtils.SERIALIZED_SYSTEMPRINCIPAL };
  const formdata = { url, id: { sessionData: JSON.stringify(original) } };
  const wrapped = {
    version: original.version,
    windows: [{ tabs: [{ entries: [entry], index: 1, formdata }], selected: 1 }],
    selectedWindow: 1,
    session: original.session,
  };
  await IOUtils.writeJSON(PathUtils.join(PathUtils.profileDir, "uat-legacy.jsonlz4"),
                          wrapped, { compress: true });
  return true;
};
begin();
return true;
""")
        assert qa.result(client, base)
    (legacy / "uat-legacy.jsonlz4").replace(legacy / "sessionstore.jsonlz4")
    baseline_replay = scratch / "baseline-legacy-replay"
    qa.copy_profile(legacy, baseline_replay)
    with qa.browser(binary, output, baseline_replay, "baseline-replay-legacy", **fixture_prefs) as (client, _):
        qa.ready(client, base)
        layout = qa.script(client, base, LAYOUT)
        assert any(win["legacy"] for win in layout["windows"]), layout
        screenshot(client, output, "baseline-restore-session")

    kept = ("prefs.js", "places.sqlite", "sessionstore.jsonlz4", "zoar-workspaces.json")
    protected = {p / name: sha256(p / name) for p in (profile, legacy) for name in kept}
    install(*candidate, runtime)
    assert all(sha256(path) == value for path, value in protected.items()), "Upgrade touched fixture profile files"
    report["upgradePreserved"] = sorted(kept)
    report["seededSession"] = seeded
    print("PASS prior-build installer upgrade preserved the profile files byte for byte", flush=True)

    fresh = scratch / "fresh"
    fresh.mkdir()
    with qa.browser(binary, output, fresh, "candidate-fresh") as (client, _):
        qa.ready(client, base)
        report["fresh"] = sample_startup(qa, client, base, output, "fresh")
        assert_zero_tabs(report["fresh"])
    for label in ("upgrade", "clean-restart-1", "clean-restart-2"):
        with qa.browser(binary, output, profile, label, **fixture_prefs) as (client, _):
            assert qa.state(client, base) == seeded, f"{label} changed the session fixture"
            report[label] = sample_startup(qa, client, base, output, label)
            assert_zero_tabs(report[label])
            if label == "upgrade":
                screenshot(client, output, "candidate-no-tab-strip")
        print(f"PASS {label}: container tabs, tab history, and workspace data restored with zero tab strip height", flush=True)

    outstanding = server.counts("/w")["documents"]
    with qa.browser(binary, output, legacy, "candidate-migrate-legacy", **eager) as (client, _):
        report["legacyMigration"] = compare_recovered(
            qa, client, base, seeded, server, outstanding, output, "candidate-legacy-recovery"
        )

    with qa.browser(binary, output, profile, "candidate-checkpoint", **fixture_prefs) as (client, process):
        qa.state(client, base)
        qa.script(client, base, "const task = checkpoint; begin(); return true;")
        qa.result(client, base)
        stop_fixture(process, binary, profile, scratch, default_profile)
    outstanding = server.counts("/w")["documents"]
    with qa.browser(binary, output, profile, "candidate-watchdog", **eager) as (client, _):
        report["crashWatchdog"] = compare_recovered(
            qa, client, base, seeded, server, outstanding, output, "candidate-crash-recovery"
        )
        assert report["crashWatchdog"]["crashed"], "Gecko did not detect this forced exit"
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--product", required=True, type=Path)
    parser.add_argument("--baseline", required=True, type=Path)
    parser.add_argument("--candidate", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("This UAT requires a native Windows test environment")
    sys.path.insert(0, str(args.product / "src/browser/components/zoar/test/benchmarks"))
    import persistence_matrix as qa
    import lazy_restore
    original_connect = lazy_restore.try_connect

    def connect(port, process):
        connection = original_connect(port, process)
        if connection:
            connection.settimeout(30)
        return connection

    lazy_restore.try_connect = connect
    args.output.mkdir(parents=True, exist_ok=True)
    old = verified_installer(args.baseline.resolve(), BASELINE)
    candidate = verified_installer(args.candidate.resolve(), CANDIDATE)
    with tempfile.TemporaryDirectory(prefix="zoar-uat-") as tmp, qa.FixtureServer() as server:
        scratch = Path(tmp).resolve()
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            report = run(qa, old, candidate, scratch, args.output, server)
        finally:
            server.shutdown()
            thread.join()
    (args.output / "windows-session-uat.json").write_text(json.dumps(report, indent=2) + "\n")
    print("PASS native Windows startup, prior-version upgrade, crash recovery, and Atlas selection")


if __name__ == "__main__":
    main()
