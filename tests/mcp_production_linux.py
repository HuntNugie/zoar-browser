#!/usr/bin/env python3
"""Live G5 + M6-02 simplified connection test for packaged Linux Zoar and external stdio MCP clients."""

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
import time

PRODUCT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PRODUCT / "src/browser/components/zoar/test/benchmarks"))
from lazy_restore import Marionette, common, port_number, wait_for
from mcp_research_fixture import (
    assert_session_ended_on_restart,
    research_fixture_server,
    run_multi_source_research_assertions,
    run_session_research_assertions,
)

GATEWAY = common + """
const { ZoarMcpGateway: gateway } = ChromeUtils.importESModule(
  'moz-src:///browser/components/zoar/mcp/ZoarMcpGateway.sys.mjs');
"""


class Client:
    def __init__(self, config, label, stack, log, *, runtime_dir=None):
        env = {**os.environ, **config.get("env", {}), "ZOAR_MCP_CLIENT_LABEL": label}
        if runtime_dir == "":
            env.pop("XDG_RUNTIME_DIR", None)
        elif runtime_dir is not None:
            env["XDG_RUNTIME_DIR"] = str(runtime_dir)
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

    def tool(self, name, arguments=None):
        self.send("tools/call", {"name": name, "arguments": arguments or {}})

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


def run(launcher, output, *, unhurried=False, session_soak=False, without_browser_runtime=False):
    port = port_number()
    with tempfile.TemporaryDirectory(prefix="zoar-g5-") as scratch, contextlib.ExitStack() as stack:
        root = Path(scratch)
        fake_home = root / "home"
        fake_home.mkdir(mode=0o700)
        agy_cfg_dir = fake_home / ".gemini" / "config"
        agy_cfg_dir.mkdir(mode=0o700, parents=True)
        agy_cfg_file = agy_cfg_dir / "mcp_config.json"
        # Pre-seed an existing Antigravity MCP server to prove non-destructive merge!
        agy_cfg_file.write_text(json.dumps({
            "mcpServers": {
                "existing-tool": {"command": "echo", "args": ["preserve-me"]}
            }
        }, indent=2) + "\n", encoding="utf-8")

        env = {**os.environ, "HOME": str(fake_home), "GDK_BACKEND": "x11", "MOZ_ENABLE_WAYLAND": "0"}
        env.pop("ZOAR_PROFILE_DIR", None)
        for name in ("DATA", "CONFIG", "CACHE", "STATE", "RUNTIME"):
            directory = root / name.lower()
            directory.mkdir(mode=0o700)
            env[f"XDG_{name}_HOME" if name != "RUNTIME" else "XDG_RUNTIME_DIR"] = str(directory)
        client_runtime = root / "client-runtime"
        client_runtime.mkdir(mode=0o700)
        browser_runtime = env.get("XDG_RUNTIME_DIR")
        if without_browser_runtime:
            env.pop("XDG_RUNTIME_DIR", None)
        profile = root / "data/zoar-browser/profiles/default"
        profile.mkdir(mode=0o700, parents=True)
        # Configure only the disposable harness's loopback port. The profile has
        # the same MCP preferences and eligibility as a normal installation.
        (profile / "user.js").write_text(f'user_pref("marionette.port", {port});\n')
        browser_log = stack.enter_context((output / "production-browser.log").open("w"))
        client_log = stack.enter_context((output / "production-client.log").open("w"))
        def start_browser():
            process = stack.enter_context(subprocess.Popen(
                [str(launcher), "--new-instance", "--marionette", "--remote-allow-system-access"],
                env=env, stdout=browser_log, stderr=subprocess.STDOUT,
            ))
            stack.callback(lambda: process.terminate() if process.poll() is None else None)
            browser = Marionette(port, process, socket_timeout=25)
            stack.callback(browser.close)
            return browser, process

        browser, process = start_browser()
        info = wait_for(lambda: state(browser), "Zoar profile state")
        profile_modes = {p.name: oct(p.stat().st_mode & 0o777) for p in (profile, profile.parent, profile.parent.parent) if p.exists()}
        assert info["eligible"] and info["kind"] == "production", (info, profile_modes)
        endpoint = profile / "zoar-mcp/endpoint.json"
        challenge = profile / "zoar-mcp/pairing-challenge.json"
        assert not info["devPref"] and not info["enabled"] and not endpoint.exists()
        assert not (profile / "zoar-mcp-isolated.json").exists()

        browser.script(common + "win.openTrustedLinkIn('about:zoar-settings#ai-agents', 'current');")
        toggle = "#zoar-focus-mcp-enabled"
        wait_for(lambda: control(browser, toggle), "AI & Agents opt-in switch")

        # 1. Antigravity one-click client auto-configuration (non-destructive, secret-free!)
        agy_btn = "[data-configure-client='antigravity']"
        wait_for(lambda: control(browser, agy_btn), "Antigravity Configure button")
        assert click(browser, agy_btn)
        wait_for(
            lambda: "zoar" in json.loads(agy_cfg_file.read_text(encoding="utf-8")).get("mcpServers", {}),
            "Antigravity mcp_config.json updated",
        )
        merged_agy = json.loads(agy_cfg_file.read_text(encoding="utf-8"))
        assert merged_agy["mcpServers"]["existing-tool"] == {"command": "echo", "args": ["preserve-me"]}
        static_config = merged_agy["mcpServers"]["zoar"]
        assert "ZOAR_MCP_PAIRING_TICKET" not in static_config.get("env", {}), static_config
        assert static_config["env"]["ZOAR_MCP_MODE"] == "ipc"
        print("PASS Antigravity non-destructive auto-configuration (zero secrets/tickets in JSON)", flush=True)

        # 2. Untrusted DOM click must still fail closed.
        browser.script(common + "win.gBrowser.selectedBrowser.contentDocument.querySelector(arguments[0]).click();", toggle)
        assert not state(browser)["enabled"]
        wait_for(lambda: browser.script(common + """
          const input = win.gBrowser.selectedBrowser.contentDocument?.querySelector(arguments[0]);
          return input && !input.checked;
        """, toggle), "Settings restores the unchecked toggle after untrusted input")

        # 3. Start ONE long-lived external stdio client BEFORE enabling/connecting (proves zero restarts!).
        agent_a = Client(static_config, "Antigravity Agent A", stack, client_log, runtime_dir="")
        agent_a.tool("zoar_status")
        assert agent_a.read()["isError"] and not state(browser)["enabled"]

        # 4. Simplified one-click Connect -> Approve (Connect & Allow) -> Connected!
        assert click(browser, "#zoar-focus-mcp-pair-btn")
        wait_for(lambda: state(browser)["enabled"] and state(browser)["open"] and endpoint.exists() and challenge.exists(), "one-click Connect opens bridge + pairing window")
        challenge_ticket = json.loads(challenge.read_text(encoding="utf-8"))["pairingTicket"]
        socket_root = Path(json.loads(endpoint.read_text())["socketPath"]).parent.parent
        assert socket_root in (Path(f"/run/user/{os.getuid()}"), Path("/tmp"))
        assert socket_root != Path(browser_runtime)
        if unhurried:
            time.sleep(65)
            assert state(browser)["open"] and state(browser)["pending"] == 0
            assert json.loads(challenge.read_text())["pairingTicket"] != challenge_ticket
            print("PASS waiting for a client beyond 60 seconds with rotated challenges", flush=True)

        # Invalid explicit ticket must be rejected with ZERO dialog.
        bad_client = Client(
            {**static_config, "env": {**static_config["env"],
             "ZOAR_MCP_PAIRING_TICKET": challenge_ticket if unhurried else "0" * 32}},
            "G5 wrong ticket",
            stack,
            client_log,
        )
        bad_client.tool("zoar_status")
        assert bad_client.read()["isError"] and state(browser)["pending"] == 0
        bad_client.close()

        # Already-running Agent A calls workspace_list directly -> triggers unified approval dialog -> enable Research mode + Connect & Allow -> succeeds immediately!
        agent_a.tool("workspace_list")
        wait_for(lambda: state(browser)["pending"] == 1, "unified trusted approval dialog")
        assert not challenge.exists(), "Internal challenge must be consumed immediately on pair.request"
        if unhurried:
            waiting = json.loads(agent_a.read()["content"][0]["text"])
            assert waiting["error"]["code"] == "APPROVAL_REQUIRED"
            time.sleep(65)
            assert state(browser)["pending"] == 1 and not state(browser)["agents"]
        assert click(browser, "#zoar-mcp-pairing-research-toggle", chrome=True)
        assert click(browser, "#zoar-mcp-pairing-connect-allow", chrome=True)
        if unhurried:
            wait_for(lambda: bool(state(browser)["agents"]), "approval after the previous deadline")
            agent_a.tool("workspace_list")
            print("PASS approval after 60 seconds on the original running sidecar", flush=True)
        ws_res = agent_a.read()
        assert not ws_res.get("isError"), ws_res
        ws_payload = json.loads(ws_res["content"][0]["text"])
        primary_ws_id = ws_payload["workspaces"][0]["workspaceId"]
        assert not state(browser)["open"]
        wait_for(lambda: state(browser)["agents"] == [["Antigravity Agent A", "metadata_active"]], "Agent A active")
        print("PASS simplified Connect -> Approve (unified Research mode) -> Connected with zero ticket copying", flush=True)

        # 4b. Verify SSRF protection blocks loopback by default, then run full 16-tool real multi-source research workflow!
        agent_a.tool("tab_open", {"url": "http://127.0.0.1:9/ssrf-blocked"})
        assert agent_a.read()["isError"], "Loopback SSRF must fail closed on ordinary profile"

        with research_fixture_server() as fixture_origin:
            browser.script(GATEWAY + """
              Services.prefs.setStringPref('zoar.mcp.search.endpoint', arguments[0] + '/search');
              const s = gateway.getUiState(win);
              const agentId = s.connectedAgents[0].agentId;
              const grant = gateway.permissionGateway.grantService.getGrantForAgent(agentId);
              grant.allowedLocalOrigins.add(arguments[0]);
              return true;
            """, fixture_origin)
            research_summary = run_multi_source_research_assertions(agent_a, fixture_origin, primary_ws_id)
            if session_soak:
                def session_state():
                    return browser.script(GATEWAY + """
                      const s = gateway.getUiState(win);
                      const agentId = s.connectedAgents[0]?.agentId;
                      const grant = gateway.permissionGateway.grantService.getGrantForAgent(agentId);
                      return { agentId, grantId: grant?.grantId ?? null,
                        pending: s.pendingPermissions.length + s.pendingPairings.length };
                    """)

                run_session_research_assertions(agent_a, fixture_origin, primary_ws_id, session_state)
            browser.script("Services.prefs.clearUserPref('zoar.mcp.search.endpoint'); return true;")
            print(f"PASS M6-02A 16-tool multi-source research workflow on Linux: {json.dumps(research_summary)}", flush=True)

        # 5. Second concurrent client (Agent B) uses Connect only -> denied metadata until granted.
        assert click(browser, "#zoar-focus-mcp-pair-btn")
        wait_for(lambda: state(browser)["open"] and challenge.exists(), "second pairing window")
        agent_b = Client(static_config, "G5 Agent B", stack, client_log, runtime_dir=client_runtime)
        agent_b.tool("zoar_status")
        wait_for(lambda: state(browser)["pending"] == 1, "second agent dialog")
        assert click(browser, "#zoar-mcp-pairing-connect", chrome=True)
        assert not agent_b.read().get("isError")
        agent_b.tool("workspace_list")
        assert agent_b.read()["isError"], "Connection-only Agent B must be denied workspace_list"
        print("PASS multi-agent scope isolation with XDG_RUNTIME_DIR missing for A and different for B", flush=True)

        if shutil.which("import"):
            subprocess.run(["import", "-window", "root", str(output / "connected-agents.png")], check=True)

        assert click(browser, "[data-revoke-metadata-agent]")
        wait_for(lambda: state(browser)["agents"][0][1] == "connection_only", "Agent A permission revoked")
        agent_a.tool("workspace_list")
        assert agent_a.read().get("isError"), "Explicit revocation must remove workspace access"
        agent_a.tool("zoar_status")
        assert not agent_a.read().get("isError"), "Revocation keeps the agent transport connected"
        print("PASS explicit revocation removes access while preserving the connection", flush=True)

        # 6. Disconnect Agent A from Settings, then RE-PAIR THE SAME RUNNING AGENT A without restarting sidecar!
        assert click(browser, "[data-disconnect-agent]")
        wait_for(lambda: state(browser)["agents"] == [["G5 Agent B", "connection_only"]], "disconnect revokes A")
        agent_a.tool("zoar_status")
        assert agent_a.read()["isError"], "Revoked Agent A must fail closed with zero silent reconnect"

        assert click(browser, "#zoar-focus-mcp-pair-btn")
        wait_for(lambda: state(browser)["open"] and challenge.exists(), "re-pair window for already-running sidecar")
        agent_a.tool("zoar_status")
        wait_for(lambda: state(browser)["pending"] == 1, "re-pair dialog for already-running Agent A")
        assert click(browser, "#zoar-mcp-pairing-connect", chrome=True)
        repaired_status = agent_a.read()
        assert not repaired_status.get("isError"), repaired_status
        print("PASS repeated pairing on already-running external sidecar with zero process restart", flush=True)

        # 7. Private Browsing isolation + Emergency Stop + zero ticket leakage in logs.
        browser.script(common + "win.OpenBrowserWindow({private: true});")
        wait_for(lambda: (state(browser) or {}).get("reason") == "private_browsing", "Private Browsing window")
        browser.script(common + "win.close(); return true;")
        wait_for(lambda: (state(browser) or {}).get("kind") == "production", "normal window restored")

        assert click(browser, "#zoar-agents-emergency-stop")
        wait_for(lambda: not state(browser)["enabled"] and not endpoint.exists() and not challenge.exists(), "Emergency Stop")
        agent_a.tool("zoar_status")
        assert agent_a.read()["isError"]
        agent_b.tool("zoar_status")
        assert agent_b.read()["isError"]
        client_log.flush()
        diagnostics = (output / "production-client.log").read_text()
        assert challenge_ticket not in diagnostics
        print("PASS private-window gating, Emergency Stop, and zero credential/ticket leakage", flush=True)


        # Approve again, then keep the same sidecar running across a browser restart.
        browser.script(common + "win.openTrustedLinkIn('about:zoar-settings#ai-agents', 'current');")
        wait_for(lambda: control(browser, toggle), "bridge toggle after Emergency Stop")
        assert click(browser, toggle)
        wait_for(lambda: state(browser)["enabled"] and endpoint.exists(), "bridge re-enabled")
        assert click(browser, "#zoar-focus-mcp-pair-btn")
        wait_for(lambda: state(browser)["open"], "pair before browser termination")
        agent_a.tool("workspace_list")
        wait_for(lambda: state(browser)["pending"] == 1, "approval before browser termination")
        assert click(browser, "#zoar-mcp-pairing-connect-allow", chrome=True)
        assert not agent_a.read().get("isError")

        def check_restarted(restarted):
            initial = wait_for(lambda: state(restarted), "restarted browser")
            assert initial["eligible"] and not initial["enabled"] and not initial["agents"], initial
            restarted.script(common + "win.openTrustedLinkIn('about:zoar-settings#ai-agents', 'current');")
            wait_for(lambda: control(restarted, toggle), "bridge toggle after restart")
            assert click(restarted, toggle)
            wait_for(lambda: state(restarted)["enabled"] and endpoint.exists(), "bridge enabled after restart")
            assert not state(restarted)["agents"] and not state(restarted)["open"]

        def stop_browser():
            process.terminate()
            process.wait(timeout=30)

        assert_session_ended_on_restart(agent_a, stop_browser, lambda: start_browser()[0], check_restarted)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("launcher", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--unhurried", action="store_true")
    parser.add_argument("--session-soak", action="store_true")
    parser.add_argument("--without-browser-runtime", action="store_true")
    options = parser.parse_args()
    options.output.mkdir(parents=True, exist_ok=True)
    run(options.launcher.resolve(), options.output, unhurried=options.unhurried,
        session_soak=options.session_soak, without_browser_runtime=options.without_browser_runtime)
