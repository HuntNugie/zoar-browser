# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

import argparse
import collections
import contextlib
import http.server
import json
import os
import pathlib
import shutil
import socket
import statistics
import subprocess
import threading
import time
import uuid

class Marionette:
    def __init__(self, port, process, *, socket_timeout=None):
        self.socket = wait_for(lambda: try_connect(port, process), "Marionette")
        if socket_timeout is not None:
            self.socket.settimeout(socket_timeout)
        self.reader = self.socket.makefile("rb")
        self.serial = 0
        hello = self.receive()
        assert hello["marionetteProtocol"] == 3, hello
        self.call("WebDriver:NewSession", {"capabilities": {"alwaysMatch": {}}})
        self.call("Marionette:SetContext", {"value": "chrome"})

    def receive(self):
        length = bytearray()
        while True:
            char = self.reader.read(1)
            if not char:
                raise EOFError("Marionette closed its connection")
            if char == b":":
                break
            length.extend(char)
        return json.loads(self.reader.read(int(length)))

    def call(self, name, params=None):
        self.serial += 1
        packet = json.dumps([0, self.serial, name, params or {}]).encode()
        self.socket.sendall(str(len(packet)).encode() + b":" + packet)
        kind, request, error, result = self.receive()
        if kind != 1 or request != self.serial or error:
            raise RuntimeError((kind, request, error))
        return result

    def script(self, code, *args):
        return self.call(
            "WebDriver:ExecuteScript",
            {"script": code, "args": list(args), "newSandbox": True},
        )["value"]

    def close(self):
        self.reader.close()
        self.socket.close()


def wait_for(check, label, timeout=30):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = check()
        if value:
            return value
        time.sleep(0.15)
    raise TimeoutError(label)


def try_connect(port, process):
    if process.poll() is not None:
        raise RuntimeError(f"Firefox exited before startup: {process.returncode}")
    try:
        return socket.create_connection(("127.0.0.1", port), timeout=3)
    except ConnectionRefusedError:
        return None



class Fixture(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.record(self.path)
        body = (
            b"<!doctype html><meta charset=utf-8><title>Zoar lazy fixture</title>"
            b'<link rel="icon" href="data:,"><p>Controlled local document</p>'
        )
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_args):
        pass


class FixtureServer(http.server.ThreadingHTTPServer):
    def __init__(self):
        super().__init__(("127.0.0.1", 0), Fixture)
        self.lock = threading.Lock()
        self.requests = collections.Counter()
        self.accepted = 0

    def get_request(self):
        connection, address = super().get_request()
        with self.lock:
            self.accepted += 1
        return connection, address

    def record(self, path):
        with self.lock:
            self.requests[path] += 1

    def counts(self, prefix):
        with self.lock:
            return {
                "documents": {path: count for path, count in self.requests.items() if path.startswith(prefix)},
                "otherHttpRequests": sum(count for path, count in self.requests.items() if not path.startswith(prefix)),
                "acceptedTcp": self.accepted,
            }


def port_number():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def resources(output):
    wanted = {"MemTotal", "MemAvailable", "SwapTotal", "SwapFree"}
    values = {}
    for line in pathlib.Path("/proc/meminfo").read_text().splitlines():
        name, number = line.split(":", 1)
        if name in wanted:
            values[name + "KiB"] = int(number.strip().split()[0])
    values["diskFreeBytes"] = shutil.disk_usage(output).free
    return values


def process_tree(root):
    seen = set()
    remaining = [root]
    while remaining:
        pid = remaining.pop()
        if pid in seen:
            continue
        seen.add(pid)
        # Gecko launches children from threads other than the process leader.
        for task in pathlib.Path(f"/proc/{pid}/task").glob("*/children"):
            try:
                remaining.extend(int(child) for child in task.read_text().split())
            except OSError:
                pass
    return seen


def read_processes(root):
    rows = {}
    for pid in process_tree(root):
        try:
            stat = pathlib.Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
            status_lines = pathlib.Path(f"/proc/{pid}/status").read_text().splitlines()
            rss = next(int(line.split()[1]) for line in status_lines if line.startswith("VmRSS:"))
        except (OSError, ValueError, StopIteration, IndexError):
            continue
        try:
            lines = pathlib.Path(f"/proc/{pid}/smaps_rollup").read_text().splitlines()
            pss = next(int(line.split()[1]) for line in lines if line.startswith("Pss:"))
        except (OSError, ValueError, StopIteration):
            pss = None
        rows[pid] = (int(stat[11]) + int(stat[12]), rss, pss, stat[19])
    return rows


def sample_processes(root, output, count=3):
    frequency = os.sysconf("SC_CLK_TCK")
    samples = []
    for _ in range(count):
        first = read_processes(root)
        start = time.monotonic()
        time.sleep(0.6)
        last = read_processes(root)
        seconds = time.monotonic() - start
        assert root in last and len(last) > 1, "Sample includes Firefox and its child process tree"
        stable = set(first) == set(last) and all(first[pid][3] == last[pid][3] for pid in last)
        measured_pss = [row[2] for row in last.values() if row[2] is not None]
        samples.append({
            "processes": len(last),
            "rssKiB": sum(row[1] for row in last.values()),
            "pssKiB": sum(measured_pss) if len(measured_pss) == len(last) else None,
            "pssCoverage": len(measured_pss),
            "cpuPctOneCore": round(100 * sum(last[pid][0] - first[pid][0] for pid in last)
                                  / frequency / seconds, 2) if stable else None,
            "sampleSeconds": round(seconds, 3),
            "resources": resources(output),
        })
    return samples


common = """
const win = Services.wm.getMostRecentWindow("navigator:browser");
if (!win?.gBrowserInit?.delayedStartupFinished) {
  return null;
}
const { SessionStore } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStore.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);
const domain = ZoarWindow.getCommands(win);
const registry = ZoarWindow.getTabRegistry(win);
const browser = win.gBrowser;
const getURL = tab => tab.linkedPanel ?
  tab.linkedBrowser.currentURI?.spec : SessionStore.getLazyTabValue(tab, "url");
const find = prefix => browser.openTabs.filter(tab => getURL(tab)?.startsWith(prefix));
"""

startup_state = common + """
return {
  version: Services.appinfo.version,
  enabled: Services.prefs.getBoolPref("zoar.enabled"),
  onDemand: Services.prefs.getBoolPref("browser.sessionstore.restore_on_demand"),
  lazy: Services.prefs.getBoolPref("browser.sessionstore.restore_tabs_lazily"),
  pinnedOnDemand: Services.prefs.getBoolPref("browser.sessionstore.restore_pinned_tabs_on_demand"),
  restoreHidden: Services.prefs.getBoolPref("browser.sessionstore.restore_hidden_tabs"),
  domainReady: domain?.getSnapshot()?.health === "ready",
  registryPresent: Boolean(registry),
};
"""

seed = common + """
const [prefix, count] = arguments;
for (let i = 0; i < count; i++) {
  browser.addWebTab(prefix + i, {
    createLazyBrowser: true,
    lazyTabTitle: "Pending fixture " + i,
  });
}
const tabs = find(prefix);
return { count: tabs.length, inserted: tabs.filter(tab => tab.linkedPanel).length };
"""

read_fixture = common + """
const [prefix] = arguments;
const tabs = find(prefix);
return {
  fixture: tabs.length,
  inserted: tabs.filter(tab => tab.linkedPanel).length,
  pending: tabs.filter(tab => !tab.linkedPanel && tab.hasAttribute("pending")).length,
  selectedFixture: getURL(browser.selectedTab)?.startsWith(prefix) ?? false,
};
"""

metadata_trial = common + """
const [prefix, enabled] = arguments;
const tabs = find(prefix);
const identifiers = new Map(tabs.map(tab => [tab, getURL(tab)]));
const state = { insertions: [], zoarRowsMs: [], nativeSnapshotMs: [], reconciliationMs: [],
  registryUpdateMs: [], registryUpdates: 0, domainUpdates: 0 };
win.__zoarBench = state;
browser.tabContainer.addEventListener("TabBrowserInserted", event => {
  if (identifiers.has(event.target)) {
    state.insertions.push(identifiers.get(event.target));
  }
});
const { reconcileTabSnapshot } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/tabs/TabSnapshot.sys.mjs"
);
const now = () => win.performance.now();
const baselineSnapshot = () => {
  const start = now();
  reconcileTabSnapshot(null, browser.openTabs.map((tab, i) => ({
    id: i, persistentId: null, url: getURL(tab), title: tab.getAttribute("label"),
    selected: tab === browser.selectedTab, pinned: tab.pinned, hidden: tab.hidden,
    pending: tab.hasAttribute("pending"), busy: tab.hasAttribute("busy"),
    residency: tab.linkedPanel ? "inserted" : "unloaded",
  })));
  return now() - start;
};
(async () => {
  const { FirefoxTabAdapter } = ChromeUtils.importESModule(
    "moz-src:///browser/components/zoar/adapters/firefox/FirefoxTabAdapter.sys.mjs"
  );
  const original = FirefoxTabAdapter.prototype.readTabs;
  if (enabled) {
    FirefoxTabAdapter.prototype.readTabs = function() {
      const start = now();
      const rows = original.call(this);
      state.zoarRowsMs.push(now() - start);
      return rows;
    };
  }
  let movedAt = null;
  const stopRegistry = registry?.subscribe(() => {
    state.registryUpdates++;
    if (movedAt !== null) {
      state.registryUpdateMs.push(now() - movedAt);
      movedAt = null;
    }
  });
  const stopDomain = domain?.subscribe(() => state.domainUpdates++);
  try {
    baselineSnapshot();
    const sample = tabs.at(-1);
    for (let i = 0; i < 7; i++) {
      state.nativeSnapshotMs.push(baselineSnapshot());
      movedAt = now();
      browser.moveTabTo(sample, { tabIndex: i % 2 ? Infinity : 0 });
      await new Promise(resolve => win.setTimeout(resolve, 0));
      movedAt = null;
      if (enabled) {
        const start = now();
        await domain.reconcile();
        state.reconciliationMs.push(now() - start);
      }
    }
    if (enabled) {
      const run = async (type, args, expected) => {
        const result = await domain.execute({ type, expectedRevision: domain.getSnapshot().graphRevision, ...args });
        if (result.status !== expected) {
          throw new Error(type + " " + JSON.stringify(result));
        }
        return result;
      };
      const { id: workspaceId } = await run("workspace.create", { name: "Fixture workspace", color: "#BFA7F7", order: 1 }, "committed");
      const { id: folderId } = await run("folder.create", { workspaceId, parentId: null, name: "Fixture folder",
        position: { x: 3, y: 7 }, order: 1 }, "committed");
      await run("workspace.select", { workspaceId }, "applied");
      for (const tab of new Set([tabs[0], tabs.at(-1)])) {
        const raw = SessionStore.getCustomTabValue(tab, "zoar.tab.v1");
        const { id: tabId } = JSON.parse(raw);
        await run("tab.move", { tabId, workspaceId, folderId }, "applied");
        await run("tab.setFavorite", { tabId, favorite: true }, "applied");
      }
      const projection = domain.getSnapshot().tabs.filter(tab => tab.url?.startsWith(prefix));
      if (projection.length !== tabs.length ||
          projection.filter(row => row.membership?.folderId === folderId).length !== Math.min(2, tabs.length)) {
        throw new Error("Domain projection did not expose the committed metadata");
      }
    }
    state.done = true;
  } finally {
    stopRegistry?.();
    stopDomain?.();
    FirefoxTabAdapter.prototype.readTabs = original;
  }
})().catch(error => { state.error = String(error); state.done = true; });
return true;
"""

select_fixture = common + """
const [url] = arguments;
const target = find(url).find(tab => getURL(tab) === url);
if (!target || target.linkedPanel) {
  throw new Error("An explicitly selected fixture must start unloaded");
}
const state = win.__zoarBench;
const start = win.performance.now();
target.addEventListener("SSTabRestored", () => {
  state.selectedRestoreMs = win.performance.now() - start;
}, { once: true });
browser.selectedTab = target;
return true;
"""

read_trial = common + """
const state = win.__zoarBench;
return state?.done ? state : null;
"""


def prefs_file(profile, port, enabled, on_demand=True):
    prefs = {
        "browser.startup.page": 3,
        "browser.shell.checkDefaultBrowser": False,
        "browser.aboutwelcome.enabled": False,
        "browser.startup.homepage_override.mstone": "ignore",
        "browser.sessionstore.restore_on_demand": on_demand,
        "browser.sessionstore.restore_tabs_lazily": True,
        "browser.sessionstore.restore_pinned_tabs_on_demand": True,
        "browser.sessionstore.restore_hidden_tabs": False,
        "zoar.enabled": enabled,
        "marionette.port": port,
    }
    (profile / "user.js").write_text(
        "".join(f"user_pref({json.dumps(name)}, {json.dumps(value)});\n" for name, value in prefs.items())
    )


@contextlib.contextmanager
def browser_run(binary, output, label, profile, port, enabled):
    command = [str(binary), "--new-instance", "--profile", str(profile), "--marionette", "--remote-allow-system-access"]
    print(f"{label} {command}", flush=True)
    start = time.monotonic()
    with (output / f"bench-{label}-firefox.log").open("w") as log:
        proc = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT)
        client = None
        try:
            client = Marionette(port, proc)
            def ready():
                state = client.script(startup_state)
                if state and (not enabled or state["domainReady"]):
                    return state
                return None
            state = wait_for(ready, "native window and enabled domain readiness")
            startup_ms = round(1000 * (time.monotonic() - start), 2)
            assert state["version"] == "153.9.0" and state["enabled"] is enabled, state
            assert state["registryPresent"] is enabled, state
            yield client, proc.pid, startup_ms, state
            with contextlib.suppress(EOFError, ConnectionResetError, BrokenPipeError):
                client.call("Marionette:Quit", {"flags": ["eAttemptQuit"]})
            exit_code = proc.wait(timeout=35)
            print(f"{label} clean_exit={exit_code}", flush=True)
            assert exit_code == 0
        finally:
            if client:
                client.close()
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


def stage(client, prefix, count, pending):
    def inspect():
        state = client.script(read_fixture, prefix)
        if state and state["fixture"] == count and state["pending"] == pending:
            return state
        return None
    return wait_for(inspect, f"native fixture {count} tabs with {pending} pending", 40)


def bench_case(server, binary, output, count, enabled):
    key = f"{'on' if enabled else 'off'}-{count}"
    nonce = uuid.uuid4().hex[:8]
    label = f"{key}-{nonce}"
    profile = output / ("bench-profile-" + label)
    profile.mkdir()
    port = port_number()
    prefs_file(profile, port, enabled)
    route = f"/{label}/document/"
    prefix = f"http://127.0.0.1:{server.server_port}{route}"
    target = prefix + "0"
    samples = {"key": key, "count": count, "enabled": enabled, "profile": str(profile), "resourcesBefore": resources(output)}

    with browser_run(binary, output, label + "-seed", profile, port, enabled) as (client, _pid, startup, _state):
        initial = client.script(seed, prefix, count)
        assert initial == {"count": count, "inserted": 0}, initial
        samples["seedStartupMs"] = startup
        assert not server.counts(route)["documents"]

    with browser_run(binary, output, label + "-relaunch", profile, port, enabled) as (client, pid, startup, preferences):
        samples["startupMs"] = startup
        samples["preferences"] = preferences
        assert preferences["onDemand"] and preferences["lazy"]
        samples["restoredBeforeOperations"] = stage(client, prefix, count, count)
        samples["beforeOperationsNetwork"] = server.counts(route)
        assert samples["beforeOperationsNetwork"]["documents"] == {}
        assert client.script(metadata_trial, prefix, enabled)
        sample = wait_for(lambda: client.script(read_trial), "metadata trial", 60)
        assert "error" not in sample, sample
        assert not sample["insertions"], sample
        samples["metadata"] = sample
        samples["afterOperations"] = stage(client, prefix, count, count)
        samples["pendingResources"] = sample_processes(pid, output)
        samples["afterOperationsNetwork"] = server.counts(route)
        assert samples["afterOperationsNetwork"]["documents"] == {}, samples["afterOperationsNetwork"]
        if enabled:
            assert sample["zoarRowsMs"] and sample["reconciliationMs"] and sample["registryUpdateMs"]
            assert sample["registryUpdates"] and sample["domainUpdates"], sample

        assert client.script(select_fixture, target)
        selected = stage(client, prefix, count, count - 1)
        def after_restore():
            state = client.script(read_trial)
            return state if state and "selectedRestoreMs" in state else None
        final = wait_for(after_restore, "SSTabRestored")
        samples["selectedRestoreMs"] = final["selectedRestoreMs"]
        samples["selectedResources"] = sample_processes(pid, output)
        samples["finalNetwork"] = server.counts(route)
        assert final["insertions"] == [target], final
        assert selected["inserted"] == 1 and selected["selectedFixture"], selected
        assert samples["finalNetwork"]["documents"] == {route + "0": 1}, samples["finalNetwork"]
        samples["afterSelection"] = selected
        samples["networkDeltas"] = {
            "metadataAcceptedTcp": samples["afterOperationsNetwork"]["acceptedTcp"] -
                                   samples["beforeOperationsNetwork"]["acceptedTcp"],
            "selectionAcceptedTcp": samples["finalNetwork"]["acceptedTcp"] -
                                    samples["afterOperationsNetwork"]["acceptedTcp"],
        }
        samples["totalInsertedEvents"] = len(final["insertions"])
    samples["resourcesAfter"] = resources(output)
    return samples


def eager_probe(server, binary, output):
    enabled = True
    label = "eager-" + uuid.uuid4().hex[:8]
    profile = output / ("bench-profile-" + label)
    profile.mkdir()
    port = port_number()
    route = f"/{label}/document/"
    prefix = f"http://127.0.0.1:{server.server_port}{route}"
    prefs_file(profile, port, enabled)
    with browser_run(binary, output, label + "-seed", profile, port, enabled) as (client, _pid, _startup, _state):
        assert client.script(seed, prefix, 1) == {"count": 1, "inserted": 0}
    prefs_file(profile, port, enabled, on_demand=False)
    with browser_run(binary, output, label + "-relaunch", profile, port, enabled) as (client, _pid, startup, preferences):
        assert not preferences["onDemand"], preferences
        result = stage(client, prefix, 1, 0)
        wait_for(lambda: server.counts(route)["documents"].get(route + "0"), "automatic fixture load")
        assert result["inserted"] == 1 and not result["selectedFixture"], result
        return {"profile": str(profile), "preferences": preferences, "startupMs": startup, "state": result, "network": server.counts(route)}


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument("--firefox", required=True, type=pathlib.Path, help="Artifact Build Firefox executable")
    parser.add_argument("--output", required=True, type=pathlib.Path, help="Directory for disposable profiles and evidence")
    parser.add_argument("--quick", action="store_true", help="Run the enabled 1-tab smoke case only")
    args = parser.parse_args()
    binary = args.firefox.resolve(strict=True)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    target = output / ("benchmark-quick.json" if args.quick else "benchmark.json")
    result = {"resourcesBefore": resources(output), "matrix": []}
    with FixtureServer() as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        matrix = [(1, True)] if args.quick else [(n, m) for n in (1, 50, 200) for m in (False, True)]
        try:
            for count, enabled in matrix:
                sample = bench_case(server, binary, output, count, enabled)
                result["matrix"].append(sample)
                print("PASS " + sample["key"] + " " + json.dumps({
                    "initialPending": sample["restoredBeforeOperations"]["pending"],
                    "metadataInsertions": len(sample["metadata"]["insertions"]),
                    "metadataRequests": sample["afterOperationsNetwork"]["documents"],
                    "explicitInsertions": sample["totalInsertedEvents"],
                    "explicitRequests": sample["finalNetwork"]["documents"],
                    "startupMs": sample["startupMs"],
                    "selectedRestoreMs": sample["selectedRestoreMs"],
                    "nativeMedianMs": statistics.median(sample["metadata"]["nativeSnapshotMs"]),
                    "zoarRowsMedianMs": statistics.median(sample["metadata"]["zoarRowsMs"]) if enabled else None,
                    "registryUpdateMedianMs": statistics.median(sample["metadata"]["registryUpdateMs"]) if enabled else None,
                    "reconciliationMedianMs": statistics.median(sample["metadata"]["reconciliationMs"]) if enabled else None,
                    "pendingResources": sample["pendingResources"],
                }, sort_keys=True), flush=True)
                target.write_text(json.dumps(result, indent=2))
            if not args.quick:
                result["eagerPreference"] = eager_probe(server, binary, output)
                print("PASS native eager restore preference " + json.dumps(result["eagerPreference"], sort_keys=True), flush=True)
        finally:
            result["resourcesAfter"] = resources(output)
            target.write_text(json.dumps(result, indent=2) + "\n")
            server.shutdown()


if __name__ == "__main__":
    run()
