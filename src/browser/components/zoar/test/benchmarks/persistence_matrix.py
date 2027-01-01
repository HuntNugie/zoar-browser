# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import argparse
import contextlib
import json
import os
import pathlib
import shutil
import signal
import subprocess
import threading

from lazy_restore import FixtureServer, Marionette, port_number, process_tree, wait_for

CHROME = """
const { SessionStore: SS } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStore.sys.mjs");
const { ZoarWindow } = ChromeUtils.importESModule("moz-src:///browser/components/zoar/ZoarWindow.sys.mjs");
const { PrivateBrowsingUtils } = ChromeUtils.importESModule("resource://gre/modules/PrivateBrowsingUtils.sys.mjs");
const { SessionSaver } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionSaver.sys.mjs");
const { TabStateFlusher } = ChromeUtils.importESModule("resource:///modules/sessionstore/TabStateFlusher.sys.mjs");
const windows = Array.from(Services.wm.getEnumerator("navigator:browser"));
const normal = windows.filter(w => !PrivateBrowsingUtils.isWindowPrivate(w));
const urlOf = tab => tab.linkedPanel ?
  tab.linkedBrowser.currentURI.spec : SS.getLazyTabValue(tab, "url");
const [base, ...params] = arguments;
const tabKey = "zoar.tab.v1";
const native = tab => JSON.parse(SS.getCustomTabValue(tab, tabKey) || "null");
const begin = async () => {
  const win = normal[0];
  if (!win) {
    return;
  }
  win.__m206 = { pending: true };
  win.setTimeout(async () => {
    try {
      win.__m206 = { value: await task() };
    } catch (error) {
      win.__m206 = { error: String(error) + "\\n" + error.stack };
    }
  }, 100);
};
const run = async (win, type, args, expected) => {
  const facade = ZoarWindow.getCommands(win);
  const result = await facade.execute({ type, expectedRevision: facade.getSnapshot().graphRevision, ...args });
  if (result.status !== expected) {
    throw new Error(type + ": " + JSON.stringify(result));
  }
  return result;
};
const navigate = (win, tab, url) => new Promise((resolve, reject) => {
  const browser = tab.linkedBrowser;
  const timer = win.setTimeout(() => {
    win.gBrowser.removeTabsProgressListener(listener);
    reject(new Error("Could not navigate: " + url));
  }, 10000);
  // Firefox's chrome listener sees remote top-level document load via browser progress.
  const listener = {
    onStateChange(_browser, progress, _request, flags) {
      const { STATE_STOP, STATE_IS_NETWORK } = Ci.nsIWebProgressListener;
      if (_browser === browser && progress.isTopLevel &&
          flags & STATE_STOP && flags & STATE_IS_NETWORK && urlOf(tab) === url) {
        win.gBrowser.removeTabsProgressListener(listener);
        win.clearTimeout(timer);
        resolve();
      }
    },
  };
  win.gBrowser.addTabsProgressListener(listener);
  browser.loadURI(Services.io.newURI(url), { triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}) });
});
const checkpoint = async () => {
  await Promise.all(normal.map(w => TabStateFlusher.flushWindow(w)));
  let observer;
  const complete = new Promise(resolve => {
    observer = () => resolve();
    Services.obs.addObserver(observer, "sessionstore-state-write-complete");
  });
  try {
    await SessionSaver.run();
    await complete;
  } finally {
    Services.obs.removeObserver(observer, "sessionstore-state-write-complete");
  }
};
"""

SEED = """
const task = async () => {
  const first = normal[0];
  const second = first.OpenBrowserWindow();
  const until = async check => {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (check()) {
        return;
      }
      await new Promise(resolve => first.setTimeout(resolve, 50));
    }
    throw new Error("Seed readiness");
  };
  await until(() => ZoarWindow.getCommands(second)?.getSnapshot());
  const result = {};
  for (const [index, win] of [first, second].entries()) {
    const foreground = win.gBrowser.addWebTab("about:blank", { userContextId: 2 + index });
    const anchor = win.gBrowser.selectedTab;
    win.gBrowser.selectedTab = foreground;
    win.gBrowser.removeTab(anchor);
    await navigate(win, foreground, base + "/w" + index + "/history");
    await navigate(win, foreground, base + "/w" + index + "/selected");
    win.gBrowser.pinTab(foreground);
    const lazy = win.gBrowser.addWebTab(base + "/w" + index + "/lazy", {
      createLazyBrowser: true,
      lazyTabTitle: "Dormant fixture",
      userContextId: 3 + index,
    });
    await until(() => native(foreground)?.workspaceId && native(lazy)?.workspaceId);
    const { id: workspaceId } = await run(win, "workspace.create",
      { name: "Fixture " + index, color: "#BFA7F7", order: index + 1 }, "committed");
    const folder = async (parentId, name) => (await run(win, "folder.create", {
      workspaceId, parentId, name, order: 8, position: { x: 3, y: 7 },
    }, "committed")).id;
    const root = await folder(null, "Root");
    const child = await folder(root, "Nested");
    const empty = await folder(root, "Empty");
    await run(win, "workspace.select", { workspaceId }, "applied");
    await run(win, "tab.move", { tabId: native(foreground).id, workspaceId, folderId: root }, "applied");
    const tabId = native(lazy).id;
    await run(win, "tab.move", { tabId, workspaceId, folderId: child }, "applied");
    await run(win, "tab.setPosition", { tabId, position: { x: 19, y: -7 } }, "applied");
    await run(win, "tab.reorder", { tabId, order: 17 }, "applied");
    await run(win, "tab.setFavorite", { tabId, favorite: true }, "applied");
    result[index] = { workspaceId, root, child, empty };
  }
  await Promise.all([first, second].map(w => TabStateFlusher.flushWindow(w)));
  return result;
};
begin();
return true;
"""

READ = """
const health = normal[0] && ZoarWindow.getCommands(normal[0])?.getSnapshot();
if (!health || !normal.every(w => ZoarWindow.getCommands(w)?.getSnapshot())) {
  return null;
}
return {
  health: health.health,
  graph: health.graph,
  windows: normal.map(win => {
    const snapshot = ZoarWindow.getCommands(win).getSnapshot();
    return {
      selectedWorkspaceId: snapshot.selectedWorkspaceId,
      tabs: win.gBrowser.openTabs.filter(tab => urlOf(tab)?.startsWith(base)).map(tab => ({
        url: urlOf(tab),
        pinned: tab.pinned,
        container: tab.userContextId,
        selected: tab === win.gBrowser.selectedTab,
        lazy: !tab.linkedPanel && tab.hasAttribute("pending"),
        metadata: native(tab),
        history: JSON.parse(SS.getTabState(tab)).entries.map(entry => entry.url),
      })).sort((a, b) => a.url.localeCompare(b.url)),
    };
  }).filter(win => win.tabs.length).sort((a, b) => a.tabs[0].url.localeCompare(b.tabs[0].url)),
};
"""

CRASH = """
const [phase, ids] = params;
const task = async () => {
  await checkpoint();
  const win = normal.find(w => w.gBrowser.openTabs.some(tab => urlOf(tab) === base + "/w0/lazy"));
  const tab = win.gBrowser.openTabs.find(t => urlOf(t) === base + "/w0/lazy");
  const tabId = native(tab).id;
  if (phase === "graph-write") {
    const { WorkspaceRepository } = ChromeUtils.importESModule("moz-src:///browser/components/zoar/workspaces/WorkspaceRepository.sys.mjs");
    const io = Cu.getGlobalForObject(WorkspaceRepository).IOUtils;
    const realWrite = io.writeJSON;
    io.writeJSON = async function (path, graph, options) {
      if (path.endsWith("/zoar-workspaces.json")) {
        await realWrite.call(this, options.tmpPath, graph, { flush: true, mode: "create" });
        return new Promise(() => {});
      }
      return realWrite.call(this, path, graph, options);
    };
    return run(win, "workspace.rename", { workspaceId: ids.workspaceId, name: "Staged only" }, "committed");
  }
  if (phase === "reconcile") {
    const { FirefoxSessionAdapter } = ChromeUtils.importESModule("moz-src:///browser/components/zoar/adapters/firefox/FirefoxSessionAdapter.sys.mjs");
    const write = FirefoxSessionAdapter.prototype.write;
    FirefoxSessionAdapter.prototype.write = function (target, raw) {
      if (target === tab) {
        const marker = PathUtils.join(PathUtils.profileDir, "qa-reconciling");
        let written = false;
        let error;
        IOUtils.writeUTF8(marker, "before native setter", { flush: true })
          .catch(reason => { error = reason; })
          .finally(() => { written = true; });
        Services.tm.spinEventLoopUntil("Zoar QA checkpoint marker", () => written);
        if (error) {
          throw error;
        }
        let expired = false;
        win.setTimeout(() => { expired = true; }, 12000);
        Services.tm.spinEventLoopUntil("Zoar QA waiting for test process termination", () => expired);
        throw new Error("QA process was not terminated at the checkpoint");
      }
      return write.call(this, target, raw);
    };
    return run(win, "folder.delete", { folderId: ids.child, confirmed: true, rehome: "parent" }, "committed");
  }
  if (phase === "graph-only") {
    return run(win, "workspace.rename", { workspaceId: ids.workspaceId, name: "Graph committed" }, "committed");
  }
  await run(win, "tab.setFavorite", { tabId, favorite: false }, "applied");
  if (phase === "after-save") {
    await checkpoint();
  }
  return native(tab);
};
begin();
return true;
"""

PRIVATE = """
const [openMixed] = params;
if (openMixed && !windows.some(w => PrivateBrowsingUtils.isWindowPrivate(w))) {
  normal[0].OpenBrowserWindow({ private: true });
  return null;
}
const win = windows.find(w => PrivateBrowsingUtils.isWindowPrivate(w));
if (!win?.gBrowserInit?.delayedStartupFinished) {
  return null;
}
if (!win.gBrowser.openTabs.some(tab => urlOf(tab) === base + "/private")) {
  const tab = win.gBrowser.addWebTab(base + "/private");
  win.gBrowser.selectedTab = tab;
  return null;
}
return {
  normal: normal.length,
  privateId: SS.getCustomTabValue(win.gBrowser.selectedTab, tabKey),
  privateWindow: SS.getCustomWindowValue(win, "zoar.window.v1"),
  privateFacade: Boolean(ZoarWindow.getCommands(win)),
};
"""

PURGE = """
const [domainOnly] = params;
const task = async () => {
  const win = normal[0];
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  const uri = Services.io.newURI(base + "/closed");
  const tab = win.gBrowser.addWebTab("about:blank");
  const anchor = win.gBrowser.selectedTab;
  const anchorUrl = urlOf(anchor);
  win.gBrowser.selectedTab = tab;
  await navigate(win, tab, base + "/closed");
  const identity = SS.getCustomTabValue(tab, tabKey);
  const visited = await PlacesUtils.history.hasVisits(uri);
  await TabStateFlusher.flush(tab.linkedBrowser);
  win.gBrowser.removeTab(tab);
  const read = () => JSON.stringify(SS.getClosedTabDataForWindow(win));
  const before = read();
  const { CLEAR_HISTORY } = Ci.nsIClearDataService;
  const errors = await new Promise(resolve => {
    if (domainOnly) {
      Services.clearData.deleteDataFromHost("127.0.0.1", true, CLEAR_HISTORY, resolve);
    } else {
      Services.clearData.deleteData(CLEAR_HISTORY, resolve);
    }
  });
  await checkpoint();
  const anchorPreserved = anchor.isConnected && !anchor.closing && urlOf(anchor) === anchorUrl;
  return { before, after: read(), errors, visited, visitRemains: await PlacesUtils.history.hasVisits(uri), anchorPreserved, identity };
};
begin();
return true;
"""


def require(condition, label, details=None):
    if not condition:
        raise AssertionError((label, details))


def crash_browser(proc, binary, profile):
    require(proc.poll() is None, "The launched parent must still be alive")
    args = pathlib.Path(f"/proc/{proc.pid}/cmdline").read_bytes().split(b"\0")
    require(os.fsencode(profile) in args and b"--new-instance" in args, "Disposable command line")
    exe = pathlib.Path(f"/proc/{proc.pid}/exe").resolve(strict=True)
    require(exe == (binary.parent / "firefox-bin").resolve(strict=True), "Expected artifact executable", exe)
    pids = sorted(process_tree(proc.pid))
    require(proc.pid in pids and len(pids) > 1, "Isolated browser parent and children", pids)
    with contextlib.ExitStack() as stack:
        handles = {}
        for pid in pids:
            try:
                handle = os.pidfd_open(pid)
            except ProcessLookupError:
                continue
            stack.callback(os.close, handle)
            try:
                require(os.getsid(pid) == proc.pid, "PID belongs to this browser session", pid)
            except ProcessLookupError:
                continue
            handles[pid] = handle
        require(proc.pid in handles, "Launch PID still verified")
        print("SIGKILL verified browser process tree", proc.pid, sorted(handles), flush=True)
        for pid in [proc.pid, *(pid for pid in handles if pid != proc.pid)]:
            with contextlib.suppress(ProcessLookupError):
                signal.pidfd_send_signal(handles[pid], signal.SIGKILL)
    require(proc.wait(timeout=20) == -signal.SIGKILL, "Actual abrupt process exit")


def write_prefs(profile, port, **extra):
    prefs = {
        "zoar.enabled": True,
        "browser.startup.page": 3,
        "browser.shell.checkDefaultBrowser": False,
        "browser.aboutwelcome.enabled": False,
        "browser.startup.homepage_override.mstone": "ignore",
        "browser.sessionstore.restore_on_demand": True,
        "browser.sessionstore.restore_tabs_lazily": True,
        "browser.sessionstore.restore_pinned_tabs_on_demand": True,
        "browser.sessionstore.interval": 600_000,
        "browser.sessionstore.resume_from_crash": True,
        "browser.sessionstore.max_resumed_crashes": -1,
        "privacy.userContext.enabled": True,
        "marionette.port": port,
        **extra,
    }
    (profile / "user.js").write_text(
        "".join(f"user_pref({json.dumps(name)}, {json.dumps(value)});\n" for name, value in prefs.items())
    )


@contextlib.contextmanager
def browser(binary, output, profile, label, private=False, *, socket_timeout=None, **prefs):
    port = port_number()
    write_prefs(profile, port, **prefs)
    command = [str(binary), "--new-instance", "--profile", str(profile), "--marionette", "--remote-allow-system-access"]
    if private:
        command += ["--private-window", "about:blank"]
    print(label, command, flush=True)
    with (output / (label + ".firefox.log")).open("w") as log:
        proc = subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True
        )
        client = None
        try:
            client = Marionette(port, proc, socket_timeout=socket_timeout)
            yield client, proc
            if proc.poll() is None:
                with contextlib.suppress(EOFError, BrokenPipeError, ConnectionResetError):
                    client.call("Marionette:Quit", {"flags": ["eAttemptQuit"]})
                require(proc.wait(timeout=35) == 0, "Clean browser exit")
        finally:
            if client:
                client.close()
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=15)


def script(client, base, js, *arguments):
    return client.script(CHROME + js, base, *arguments)


def ready(client, base):
    wait_for(lambda: script(client, base, """
return normal[0]?.gBrowserInit?.delayedStartupFinished &&
  Boolean(ZoarWindow.getCommands(normal[0])?.getSnapshot()?.graph);
"""), "ready")


def result(client, base):
    def completed():
        answer = script(client, base, "return normal[0]?.__m206;")
        return answer if answer and not answer.get("pending") else None
    answer = wait_for(completed, "async testing command")
    require("error" not in answer, "Chrome async task", answer)
    return answer["value"]


def state(client, base, length=2):
    def read():
        answer = script(client, base, READ)
        if answer and len(answer["windows"]) == length and all(
            len(window["tabs"]) == 2 and
            all(tab["metadata"] for tab in window["tabs"]) for window in answer["windows"]
        ):
            return answer
        return None
    return wait_for(read, "restored windows and native metadata")


def find(state, suffix):
    return next(tab for window in state["windows"] for tab in window["tabs"] if tab["url"].endswith(suffix))


def graph_path(profile):
    return profile / "zoar-workspaces.json"

def copy_profile(source, target):
    shutil.copytree(source, target, ignore=shutil.ignore_patterns("lock", ".parentlock", "parent.lock"))


def matrix(binary, output, server, selected):
    base = f"http://127.0.0.1:{server.server_port}"
    original = output / "profile-template"
    original.mkdir()
    with browser(binary, output, original, "seed") as (client, _):
        ready(client, base)
        script(client, base, SEED)
        ids = result(client, base)
        seeded = state(client, base)
        first, second = seeded["windows"]
        require(first["selectedWorkspaceId"] != second["selectedWorkspaceId"], "Per-window selection")
        require(len(seeded["graph"]["folders"]) == 6, "Nested and empty graph folders")
        require(len({t["metadata"]["id"] for w in (first, second) for t in w["tabs"]}) == 4, "Unique UUIDs")
        for index in range(2):
            anchor = find(seeded, f"/w{index}/selected")
            dormant = find(seeded, f"/w{index}/lazy")
            require(anchor["pinned"] and anchor["container"] == 2 + index and anchor["selected"], "Native anchor")
            require(anchor["history"] == [base + f"/w{index}/history", anchor["url"]], "Two history entries", anchor)
            require(dormant["lazy"] and dormant["container"] == 3 + index, "Lazy container tab")
            require(dormant["metadata"]["folderId"] == ids[str(index)]["child"], "Nested membership")
    print("PASS seed native graph", flush=True)
    results = {"seed": seeded}
    if "clean" in selected:
        with browser(binary, output, original, "clean-relaunch") as (client, _):
            clean = state(client, base)
            require(clean == seeded, "Clean relaunch preserved both stores", clean)
            require(not any(key.endswith("/lazy") for key in server.counts("/")["documents"]), "No lazy document requests")
        results["clean"] = clean
        print("PASS clean restart", flush=True)
    for phase in selected:
        if phase not in {"graph-only", "before-save", "after-save", "graph-write", "reconcile"}:
            continue
        profile = output / ("profile-" + phase)
        copy_profile(original, profile)
        with browser(binary, output, profile, phase + "-launch") as (client, proc):
            state(client, base)
            script(client, base, CRASH, phase, ids["0"])
            graph = graph_path(profile)
            if phase == "graph-write":
                wait_for(lambda: list(profile.glob("zoar-workspaces.json.tmp-*")), "Staged graph replacement")
                require(json.loads(graph.read_text()) == seeded["graph"], "Primary remains previous graph")
            elif phase == "reconcile":
                wait_for(lambda: (profile / "qa-reconciling").exists(), "Reconciliation suspended before setter")
                require(ids["0"]["child"] not in {f["id"] for f in json.loads(graph.read_text())["folders"]}, "Deletion reached disk")
            else:
                result(client, base)
            crash_browser(proc, binary, profile)
        with browser(binary, output, profile, phase + "-relaunch") as (client, _):
            restored = state(client, base)
            dormant = find(restored, "/w0/lazy")
            old = find(seeded, "/w0/lazy")
            require(dormant["metadata"]["id"] == old["metadata"]["id"] and dormant["lazy"], "Crash kept native tab/UUID", dormant)
            require(find(restored, "/w0/selected") == find(seeded, "/w0/selected"), "Crash kept native history")
            if phase == "after-save":
                require(not dormant["metadata"]["favorite"], "Confirmed session save survived")
            elif phase == "reconcile":
                def repaired():
                    item = find(state(client, base), "/w0/lazy")
                    return item if item["metadata"]["folderId"] is None else None
                dormant = wait_for(repaired, "Orphan repair after crash")
                require(dormant["metadata"]["workspaceId"] == restored["graph"]["defaultWorkspaceId"], "Orphan became Inbox")
            else:
                require(dormant["metadata"] == old["metadata"], "Replayed previous committed native state")
            if phase == "graph-only":
                require(any(w["name"] == "Graph committed" for w in restored["graph"]["workspaces"]), "Committed rename survived")
            if phase == "graph-write":
                require(restored["graph"] == seeded["graph"], "Unreplaced primary won")
            results[phase] = restored
        print("PASS abrupt restart", phase, flush=True)

    if "watchdog" in selected:
        profile = output / "profile-watchdog"
        copy_profile(original, profile)
        with browser(binary, output, profile, "watchdog-launch") as (client, proc):
            state(client, base)
            script(client, base, "const task = checkpoint; begin(); return true;")
            result(client, base)
            crash_browser(proc, binary, profile)

        watchdog_prefs = {
            "browser.startup.page": 1,
            "browser.sessionstore.max_resumed_crashes": 0,
            "browser.sessionstore.restore_on_demand": False,
            "browser.sessionstore.restore_pinned_tabs_on_demand": False,
        }
        server_before = server.counts("/w")["documents"]
        with browser(binary, output, profile, "watchdog-relaunch", **watchdog_prefs) as (client, _):
            restored = state(client, base)
            geometry = script(client, base, """
const { SessionStartup } = ChromeUtils.importESModule("resource:///modules/sessionstore/SessionStartup.sys.mjs");
return {
  crashDetected: SessionStartup.willRestoreAsCrashed(),
  windows: normal.map(win => ({
    selected: win.gBrowser.currentURI.spec,
    stripHeight: win.document.getElementById("TabsToolbar").getBoundingClientRect().height,
    pending: win.gBrowser.openTabs.filter(tab => urlOf(tab)?.startsWith(base))
      .map(tab => tab.hasAttribute("pending")),
    legacy: win.gBrowser.openTabs.some(tab => urlOf(tab)?.startsWith("about:sessionrestore")),
  })),
};
""")
            require(geometry["crashDetected"], "Gecko detected the forced termination")
            for win in geometry["windows"]:
                require(win == {
                    "selected": "about:blank", "stripHeight": 0,
                    "pending": [True, True], "legacy": False,
                }, "Watchdog held restored tabs without opening a legacy page", win)
            require(server.counts("/w")["documents"] == server_before,
                    "No restored document loaded before being selected")
            require(restored["graph"] == seeded["graph"], "Watchdog kept the workspace graph")
            for before, after in zip(seeded["windows"], restored["windows"], strict=True):
                require(after["selectedWorkspaceId"] == before["selectedWorkspaceId"],
                        "Watchdog kept the selected workspace")
                for old, new in zip(before["tabs"], after["tabs"], strict=True):
                    require(new == {**old, "selected": False, "lazy": new["lazy"]},
                            "Watchdog kept history, membership, and native tab data", new)

            anchor = find(restored, "/w0/selected")
            script(client, base, """
const win = normal.find(w => w.gBrowser.openTabs.some(tab => native(tab)?.id === params[0]));
win.document.getElementById("zoar-atlas-button").click();
return true;
""", anchor["metadata"]["id"])
            wait_for(lambda: script(client, base, """
for (const win of normal) {
  const card = win.document.querySelector(`[data-atlas-tab="${params[0]}"]`);
  if (card) {
    card.click();
    return true;
  }
}
return false;
""", anchor["metadata"]["id"]), "Recovered tab card in Atlas")
            wait_for(lambda: script(client, base, """
return normal.some(win => win.gBrowser.currentURI.spec === params[0] &&
  !win.gBrowser.selectedTab.hasAttribute("pending"));
""", anchor["url"]), "Atlas selected and loaded the recovered tab")
            results["watchdog"] = {"session": restored, "startup": geometry}
        print("PASS watchdog suspended recovered tabs and Atlas reopened a tab", flush=True)

    if "recovery" in selected:
        profile = output / "profile-recovery"
        copy_profile(original, profile)
        graph = graph_path(profile)
        backup = json.loads(graph.with_suffix(".json.bak").read_text())
        broken = b"{broken synthetic primary"
        graph.write_bytes(broken)
        with browser(binary, output, profile, "recovery-relaunch") as (client, _):
            recovered = state(client, base)
            require(recovered["health"] == "recovered" and recovered["graph"] == backup, "Validated backup")
            require(any(p.read_bytes() == broken for p in profile.glob("zoar-workspaces.json.corrupt*")), "Archive original corruption")
            require(find(recovered, "/w1/lazy")["metadata"]["id"] == find(seeded, "/w1/lazy")["metadata"]["id"], "Recovery kept lazy UUID")
            results["recovery"] = recovered
        print("PASS corrupt graph recovery", flush=True)

    if "privacy" in selected:
        profile = output / "profile-private"
        profile.mkdir()
        with browser(binary, output, profile, "private-only", private=True) as (client, _):
            private = wait_for(lambda: script(client, base, PRIVATE, False), "Private-only window")
            require(private == {"normal": 0, "privateId": "", "privateWindow": "", "privateFacade": False}, "No Zoar private state", private)
        require(not graph_path(profile).exists(), "Private-only process wrote no graph")

        for enabled in (True, False):
            profile = output / ("profile-mixed-" + str(enabled))
            copy_profile(original, profile)
            if not enabled:
                graph_path(profile).unlink()
                graph_path(profile).with_suffix(".json.bak").unlink()
            with browser(binary, output, profile, "mixed-" + str(enabled), **{"zoar.enabled": enabled}) as (client, _):
                mixed = wait_for(lambda: script(client, base, PRIVATE, True), "Mixed session")
                require(mixed["normal"] > 0 and not mixed["privateFacade"] and not mixed["privateId"] and not mixed["privateWindow"], "Mixed private exclusion", mixed)
                require(script(client, base, """
return normal.some(w => w.gBrowserInit?.delayedStartupFinished) &&
  normal.some(w => Boolean(ZoarWindow.getCommands(w))) === params[0];
""", enabled), "Normal flag state")
                script(client, base, """
const task = async () => {
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  await checkpoint();
  return PlacesUtils.history.hasVisits(Services.io.newURI(base + "/private"));
};
begin();
return true;
""")
                require(result(client, base) is False, "Private page absent from Places before purge")
                for domain_only in (True, False):
                    script(client, base, PURGE, domain_only)
                    purged = result(client, base)
                    require(purged["errors"] == 0 and base + "/closed" in purged["before"] and base + "/closed" not in purged["after"], "Native clear removed closed history", purged)
                    require(purged["visited"] and not purged["visitRemains"], "Native Places history purged", purged)
                    require(purged["anchorPreserved"], "Open native tab preserved during purge", purged)
                    require(enabled or not purged["identity"], "Flag-off wrote no Zoar UUID for a new tab", purged)
                disk = script(client, base, """
normal[0].__m206 = { pending: true };
const task = async () => {
  const { PlacesUtils } = ChromeUtils.importESModule("resource://gre/modules/PlacesUtils.sys.mjs");
  await checkpoint();
  const root = PathUtils.join(PathUtils.profileDir, "sessionstore-backups");
  const inspected = [];
  for (const file of ["recovery.jsonlz4", "recovery.baklz4", "previous.jsonlz4"]) {
    const path = PathUtils.join(root, file);
    if (file === "recovery.jsonlz4" || await IOUtils.exists(path)) {
      const contents = await IOUtils.readJSON(path, { decompress: true });
      if (JSON.stringify(contents).includes(base + "/private")) {
        throw new Error("Found private URL in " + file);
      }
      inspected.push(file);
    }
  }
  const hasPrivateVisit = await PlacesUtils.history.hasVisits(Services.io.newURI(base + "/private"));
  return { inspected, hasPrivateVisit };
};
task().then(value => { normal[0].__m206 = { value }; },
  error => { normal[0].__m206 = { error: String(error) }; });
return true;
""")
                require(disk, "Scheduled persisted session inspection")
                private_disk = result(client, base)
                require(not private_disk["hasPrivateVisit"], "Private page absent from Places")
            require(graph_path(profile).exists() == enabled, "Default-off did not create a graph")
            if enabled:
                require(json.loads(graph_path(profile).read_text()) == seeded["graph"], "Native purge preserved workspace structure")
            results["privacy-" + str(enabled)] = {**mixed, **private_disk}
        print("PASS private-only, mixed, default-off, full and domain history purge", flush=True)

    if "prefs" in selected:
        for label, prefs in (
            ("eager", {"browser.sessionstore.restore_on_demand": False}),
            ("restore-off", {"browser.startup.page": 1}),
        ):
            profile = output / ("profile-" + label)
            copy_profile(original, profile)
            with browser(binary, output, profile, label, **prefs) as (client, _):
                ready(client, base)
                if label == "eager":
                    def eager():
                        value = state(client, base)
                        return value if all(not tab["lazy"] for w in value["windows"] for tab in w["tabs"]) else None
                    results[label] = wait_for(eager, "Native eager restore")
                else:
                    no_restore = script(client, base, READ)
                    require(
                        all(tab["pinned"] for window in no_restore["windows"] for tab in window["tabs"])
                        and no_restore["graph"] == seeded["graph"],
                        "Restore disabled with graph retained, respecting native pinned-tab exception",
                        no_restore,
                    )
                    results[label] = no_restore
            print("PASS native setting", label, flush=True)
    return results


def main():
    parser = argparse.ArgumentParser(description="Zoar persistence QA on a disposable Firefox Artifact profile")
    parser.add_argument("--firefox", required=True, type=pathlib.Path)
    parser.add_argument("--output", required=True, type=pathlib.Path)
    parser.add_argument("--cases", nargs="+", default=[
        "clean", "graph-only", "before-save", "after-save", "graph-write",
        "reconcile", "watchdog", "recovery", "privacy", "prefs",
    ])
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True)
    with FixtureServer() as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            results = matrix(args.firefox.resolve(strict=True), output, server, args.cases)
            (output / "persistence.json").write_text(json.dumps(results, indent=2) + "\n")
        finally:
            server.shutdown()


if __name__ == "__main__":
    main()
