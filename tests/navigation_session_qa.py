# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.

"""Exercise navigation on a packaged browser through a restart and a forced exit."""

import argparse
import base64
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading

BENCHMARKS = Path(__file__).resolve().parents[1] / "src/browser/components/zoar/test/benchmarks"
sys.path.insert(0, str(BENCHMARKS))
import persistence_matrix as qa
from lazy_restore import Fixture, FixtureServer


class NavigationFixture(Fixture):
    titles = {
        "/navigation/active": "Release notes",
        "/navigation/live": "Project plan",
        "/navigation/pending": "Saved reference",
        "/navigation/closed": "Closed research",
    }

    def do_GET(self):
        self.server.record(self.path)
        title = self.titles.get(self.path, "Navigation fixture")
        body = f"<!doctype html><meta charset=utf-8><title>{title}</title><p>{title}</p>".encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


SEED = """
const task = async () => {
  const win = normal[0];
  const browser = win.gBrowser;
  const original = browser.selectedTab;
  const open = async name => {
    const tab = browser.addWebTab("about:blank");
    browser.selectedTab = tab;
    await navigate(win, tab, base + "/navigation/" + name);
    return tab;
  };
  const active = await open("active");
  browser.removeTab(original);
  const live = await open("live");
  const closed = await open("closed");
  browser.selectedTab = active;
  browser.removeTab(closed);
  const pending = browser.addWebTab(base + "/navigation/pending", {
    createLazyBrowser: true,
    lazyTabTitle: "Saved reference",
  });
  const { id: workspaceId } = await run(win, "workspace.create", {
    name: "Release workspace", color: "#6750aa", order: 10,
  }, "committed");
  const folder = (parentId, name) => run(win, "folder.create", {
    workspaceId, parentId, name, order: 0, position: { x: 0, y: 0 },
  }, "committed");
  const { id: parent } = await folder(null, "Product");
  const { id: child } = await folder(parent, "Navigation");
  const { id: folderId } = await folder(child, "Release review");
  for (const tab of [active, live, pending]) {
    await run(win, "tab.move", { tabId: native(tab).id, workspaceId, folderId }, "applied");
  }
  await checkpoint();
  return { active: native(active).id, live: native(live).id, pending: native(pending).id,
    workspaceId, trail: ["", parent, child, folderId] };
};
begin();
return true;
"""

ATLAS = """
const win = normal[0];
const doc = win.document;
const overlay = doc.getElementById("zoar-tab-atlas");
if (!overlay) {
  return null;
}
return {
  trail: [...overlay.querySelectorAll(".zoar-atlas-crumb")].map(crumb => crumb.dataset.atlasFolder),
  current: overlay.querySelector('[data-atlas-tab][aria-current="true"]')?.dataset.atlasTab,
  cards: [...overlay.querySelectorAll("[data-atlas-tab]")].map(card => card.dataset.atlasTab),
};
"""

RADIAL = """
const overlay = normal[0].document.getElementById("zoar-radial-switcher");
return overlay && [...overlay.querySelectorAll("[data-radial-tab]")].map(node => node.dataset.radialTab);
"""


def screenshot(client, base, output, name, selector):
    qa.wait_for(lambda: qa.script(client, base, """
const overlay = normal[0]?.document.querySelector(params[0]);
return Boolean(overlay && overlay.getAnimations().every(
  animation => animation.playState !== "running"
));
""", selector), "navigation overlay entrance finished")
    result = client.call("WebDriver:TakeScreenshot", {"full": False})["value"]
    (output / f"{name}.png").write_bytes(base64.b64decode(result))


def click(client, base, selector):
    assert qa.script(
        client, base, """
const button = normal[0]?.document.querySelector(params[0]);
if (!button || button.disabled) {
  return false;
}
button.click();
return true;
""", selector,
    ), selector


def verify_overlays(client, base, seeded, output, label, live_background=False):
    click(client, base, "#zoar-atlas-button")
    atlas = qa.wait_for(lambda: qa.script(client, base, ATLAS), "active tab in Atlas")
    assert atlas["trail"] == seeded["trail"] and atlas["current"] == seeded["active"], atlas
    assert seeded["pending"] in atlas["cards"], atlas
    screenshot(client, base, output, f"navigation-atlas-{label}", "#zoar-tab-atlas")
    click(client, base, "[data-atlas-radial]")
    radial = qa.wait_for(lambda: qa.script(client, base, RADIAL), "live tab in Radial")
    assert radial[0] == seeded["active"] and seeded["pending"] not in radial, radial
    if live_background:
        assert seeded["live"] in radial, radial
    screenshot(client, base, output, f"navigation-radial-{label}", "#zoar-radial-switcher")
    click(client, base, "[data-radial-cancel]")


def verify_restore(client, base, seeded, crashed):
    state = qa.wait_for(lambda: qa.script(client, base, """
const { SessionStartup } = ChromeUtils.importESModule(
  "resource:///modules/sessionstore/SessionStartup.sys.mjs"
);
const tabs = normal[0].gBrowser.openTabs;
const pending = tabs.find(tab => native(tab)?.id === params[0]);
return pending && {
  pending: pending.hasAttribute("pending") && !pending.linkedPanel,
  legacy: tabs.some(tab => ["about:sessionrestore", "about:welcomeback"].includes(urlOf(tab))),
  crashed: SessionStartup.willRestoreAsCrashed(),
};
""", seeded["pending"]), "restored saved tab")
    assert state == {"pending": True, "legacy": False, "crashed": crashed}, state
    assert qa.script(client, base, """
const win = normal[0];
const active = win.gBrowser.openTabs.find(tab => native(tab)?.id === params[0]);
if (active) {
  win.gBrowser.selectedTab = active;
}
return !!active;
""", seeded["active"])
    qa.wait_for(lambda: qa.script(client, base, """
const selected = normal[0].gBrowser.selectedTab;
return native(selected)?.id === params[0] && selected.linkedPanel &&
  !selected.hasAttribute("pending");
""", seeded["active"]), "recovered tab is live")


def run(binary, output):
    with tempfile.TemporaryDirectory(prefix="zoar-navigation-qa-") as temp, FixtureServer() as server:
        profile = Path(temp) / "profile"
        profile.mkdir()
        server.RequestHandlerClass = NavigationFixture
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{server.server_port}"
        prefs = {"zoar.onboarding.enabled": False, "socket_timeout": 25}
        try:
            with qa.browser(binary, output, profile, "navigation-seed", **prefs) as (client, _):
                qa.ready(client, base)
                assert qa.script(client, base, SEED)
                seeded = qa.result(client, base)
                verify_overlays(client, base, seeded, output, "live", live_background=True)
                print("PASS live MRU, nested Atlas reveal and suspended tab kept in Atlas", flush=True)

            with qa.browser(binary, output, profile, "navigation-restart", **prefs) as (client, process):
                qa.ready(client, base)
                verify_restore(client, base, seeded, crashed=False)
                verify_overlays(client, base, seeded, output, "restart")
                print("PASS clean restart restores membership and keeps saved tabs out of Radial", flush=True)
                qa.script(client, base, "const task = checkpoint; begin(); return true;")
                qa.result(client, base)
                if os.name == "nt":
                    subprocess.run(["taskkill.exe", "/PID", str(process.pid), "/T", "/F"],
                                   check=True, timeout=30)
                    assert process.wait(timeout=30) != 0
                else:
                    qa.crash_browser(process, binary, profile)

            crash_prefs = {
                **prefs,
                "browser.startup.page": 1,
                "browser.sessionstore.resume_session_once": False,
                "browser.sessionstore.max_resumed_crashes": 0,
            }
            with qa.browser(binary, output, profile, "navigation-crash", **crash_prefs) as (client, _):
                qa.ready(client, base)
                verify_restore(client, base, seeded, crashed=True)
                verify_overlays(client, base, seeded, output, "crash")
                print("PASS forced recovery preserves workspace, nested Atlas path and suspended tabs", flush=True)

            requests = server.counts("/navigation/")["documents"]
            assert requests.get("/navigation/pending", 0) == 0, requests
            print("PASS navigation never requested the suspended page", flush=True)
        finally:
            server.shutdown()
            thread.join()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("browser", type=Path, help="Packaged Gecko browser executable")
    parser.add_argument("output", type=Path)
    options = parser.parse_args()
    options.output.mkdir(parents=True, exist_ok=True)
    binary = options.browser.resolve(strict=True)
    if os.name == "nt":
        os.environ["MOZ_HEADLESS"] = "1"
        os.environ["MOZ_APP_LAUNCHER"] = str(binary.parent.parent / "zoar-browser.exe")
    run(binary, options.output)


if __name__ == "__main__":
    main()
