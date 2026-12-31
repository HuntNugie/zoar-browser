#!/usr/bin/env python3
"""Live G5 extension for a packaged Linux instance and two external stdio clients."""

import argparse
import contextlib
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import sys
import tempfile

PRODUCT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PRODUCT / "src/browser/components/zoar/test/benchmarks"))
from lazy_restore import Marionette, common, port_number, wait_for

GATEWAY = common + """
const { ZoarMcpGateway: gateway } = ChromeUtils.importESModule(
  'moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs');
"""


class Client:
    def __init__(self, config, label, stack, log):
        env = {**os.environ, **config["env"], "ZOAR_MCP_CLIENT_LABEL": label}
        self.process = stack.enter_context(subprocess.Popen(
            [config["command"], *config["args"]], env=env, text=True,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log,
        ))
        stack.callback(self.close)
        self.serial = 0
        self.send("initialize", {
            "protocolVersion": "2025-11-25", "capabilities": {},
            "clientInfo": {"name": label, "version": "1.0.0"},
        })
        assert self.read()["serverInfo"]["name"]
        self.send("notifications/initialized", {}, notify=True)

    def send(self, method, params, notify=False):
        self.serial += 1
        request = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            request["id"] = self.serial
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()

    def read(self):
        if not select.select([self.process.stdout], [], [], 15)[0]:
            raise TimeoutError("External MCP response")
        reply = json.loads(self.process.stdout.readline())
        assert reply["id"] == self.serial
        return reply["result"]

    def tool(self, name):
        self.send("tools/call", {"name": name, "arguments": {}})

    def close(self):
        if self.process.poll() is None:
            self.process.stdin.close()
            try:
                self.process.wait(5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()


def click(browser, selector, *, chrome=False):
    target = "win.document" if chrome else "win.gBrowser.selectedBrowser.contentDocument"
    return browser.script(common + f"""
      const node = {target}?.querySelector(arguments[0]);
      if (!node || node.disabled || !node.getClientRects().length) return false;
      win.focus();
      node.scrollIntoView({{ block: 'nearest' }});
      const r = node.getBoundingClientRect();
      const view = node.ownerDocument.defaultView;
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const input = {{ identifier: view.windowUtils.DEFAULT_MOUSE_POINTER_ID, button: 0,
        clickCount: 1, inputSource: view.MouseEvent.MOZ_SOURCE_MOUSE }};
      view.synthesizeMouseEvent('mousedown', x, y, input, {{}});
      view.synthesizeMouseEvent('mouseup', x, y, input, {{}});
      return true;
    """, selector)


def control(browser, selector):
    return browser.script(common + """
      const node = win.gBrowser.selectedBrowser.contentDocument?.querySelector(arguments[0]);
      return Boolean(node && !node.disabled && node.getClientRects().length);
    """, selector)


def state(browser):
    # Deliberately omit credentials, descriptors and user content from test output.
    return browser.script(GATEWAY + """
      const s = gateway.getUiState(win);
      return { eligible: s.eligibility.eligible, kind: s.eligibility.profileKind,
        reason: s.eligibility.reason, enabled: s.enabled, open: s.pairingWindow?.open,
        agents: s.connectedAgents.map(a => [a.claimedLabel, a.status]),
        pending: s.pendingPairings.length,
        devPref: Services.prefs.getBoolPref('zoar.mcp.isolatedTestProfile', false) };
    """)


def run(launcher, output):
    port = port_number()
    with tempfile.TemporaryDirectory(prefix="zoar-g5-") as scratch, contextlib.ExitStack() as stack:
        root = Path(scratch)
        env = {**os.environ, "GDK_BACKEND": "x11", "MOZ_ENABLE_WAYLAND": "0"}
        env.pop("ZOAR_PROFILE_DIR", None)
        for name in ("DATA", "CONFIG", "CACHE", "STATE", "RUNTIME"):
            directory = root / name.lower()
            directory.mkdir(mode=0o700)
            env[f"XDG_{name}_HOME" if name != "RUNTIME" else "XDG_RUNTIME_DIR"] = str(directory)
        # Both the browser and external clients must resolve the same runtime root.
        os.environ["XDG_RUNTIME_DIR"] = env["XDG_RUNTIME_DIR"]
        profile = root / "data/zoar-browser/profiles/default"
        profile.mkdir(mode=0o700, parents=True)
        # Configure only the disposable harness's loopback port. The profile has
        # the same MCP preferences and eligibility as a normal installation.
        (profile / "user.js").write_text(f'user_pref("marionette.port", {port});\n')
        browser_log = stack.enter_context((output / "production-browser.log").open("w"))
        client_log = stack.enter_context((output / "production-client.log").open("w"))
        process = stack.enter_context(subprocess.Popen(
            [str(launcher), "--new-instance", "--marionette", "--remote-allow-system-access"],
            env=env, stdout=browser_log, stderr=subprocess.STDOUT,
        ))
        stack.callback(lambda: process.terminate() if process.poll() is None else None)
        browser = Marionette(port, process)
        browser.socket.settimeout(25)
        stack.callback(browser.close)
        info = wait_for(lambda: state(browser), "Zoar profile state")
        profile_modes = {p.name: oct(p.stat().st_mode & 0o777) for p in (profile, profile.parent, profile.parent.parent) if p.exists()}
        assert info["eligible"] and info["kind"] == "production", (info, profile_modes)
        endpoint = profile / "zoar-mcp/endpoint.json"
        assert not info["devPref"] and not info["enabled"] and not endpoint.exists()
        assert not (profile / "zoar-mcp-isolated.json").exists()
        browser.script(common + "win.openTrustedLinkIn('about:zoar-settings#ai-agents', 'current');")
        toggle = "#zoar-focus-mcp-enabled"
        wait_for(lambda: control(browser, toggle), "AI & Agents opt-in switch")
        browser.script(common + "win.gBrowser.selectedBrowser.contentDocument.querySelector(arguments[0]).click();", toggle)
        assert not state(browser)["enabled"]
        wait_for(lambda: browser.script(common + """
          const input = win.gBrowser.selectedBrowser.contentDocument?.querySelector(arguments[0]);
          return input && !input.checked;
        """, toggle), "Settings restores the unchecked toggle after untrusted input")
        assert click(browser, toggle)
        wait_for(lambda: state(browser)["enabled"] and endpoint.exists(), "trusted enable")
        print("PASS default-off and trusted Settings opt-in on an unprovisioned profile", flush=True)
        tickets = []

        def pair(label, test_denial=False):
            assert click(browser, "#zoar-focus-mcp-pair-btn")
            wait_for(lambda: state(browser)["open"], "pairing window")
            assert click(browser, "#zoar-focus-mcp-copy-config")
            config = json.loads(subprocess.check_output(
                ["xclip", "-selection", "clipboard", "-o"], text=True
            ))["mcpServers"]["zoar"]
            tickets.append(config["env"]["ZOAR_MCP_PAIRING_TICKET"])
            if test_denial:
                disconnected = Client({**config, "env": {**config["env"],
                    "ZOAR_MCP_PAIRING_TICKET": "0" * 32}}, "G5 wrong ticket", stack, client_log)
                disconnected.tool("zoar_status")
                assert disconnected.read()["isError"] and not state(browser)["pending"]
                disconnected.close()
            client = Client(config, label, stack, client_log)
            client.tool("zoar_status")
            wait_for(lambda: state(browser)["pending"] == 1, "trusted pairing dialog")
            assert click(browser, "#zoar-mcp-pairing-connect", chrome=True)
            assert not client.read().get("isError")
            assert not state(browser)["open"]
            return client

        first = pair("G5 Agent A", test_denial=True)
        first.tool("workspace_list")
        assert first.read()["isError"]
        assert click(browser, "[data-allow-context-agent]")
        assert click(browser, "#zoar-mcp-perm-allow", chrome=True)
        wait_for(lambda: state(browser)["agents"] == [["G5 Agent A", "metadata_active"]], "workspace grant")
        first.tool("workspace_list")
        assert not first.read().get("isError")
        second = pair("G5 Agent B")
        second.tool("workspace_list")
        assert second.read()["isError"]
        print("PASS external stdio clients, ticket rejection, separate consent and agent scopes", flush=True)
        if shutil.which("import"):
            subprocess.run(["import", "-window", "root", str(output / "connected-agents.png")], check=True)

        browser.script(common + "win.OpenBrowserWindow({private: true});")
        wait_for(lambda: (state(browser) or {}).get("reason") == "private_browsing", "Private Browsing window")
        browser.script(common + "win.close(); return true;")
        wait_for(lambda: (state(browser) or {}).get("kind") == "production", "normal window restored")
        first.close()
        wait_for(lambda: state(browser)["agents"] == [["G5 Agent B", "connection_only"]], "disconnect revokes A")
        second.tool("zoar_status")
        assert not second.read().get("isError")
        assert click(browser, "#zoar-agents-emergency-stop")
        wait_for(lambda: not state(browser)["enabled"] and not endpoint.exists(), "Emergency Stop")
        second.tool("zoar_status")
        assert second.read()["isError"]
        client_log.flush()
        diagnostics = (output / "production-client.log").read_text()
        assert not any(ticket in diagnostics for ticket in tickets)
        print("PASS private-window gating, disconnect revocation, Emergency Stop and ticket redaction", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("launcher", type=Path)
    parser.add_argument("output", type=Path)
    options = parser.parse_args()
    options.output.mkdir(parents=True, exist_ok=True)
    run(options.launcher.resolve(), options.output)
