#!/usr/bin/env python3
"""Native Windows G5 security & simplified-connection validation for packaged Zoar Browser."""

import argparse
import contextlib
import json
import os
from pathlib import Path
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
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


class WindowsStdioMcpClient:
    def __init__(self, config, label, stack, log):
        env = {**os.environ, **config.get("env", {}), "ZOAR_MCP_CLIENT_LABEL": label}
        self.process = stack.enter_context(subprocess.Popen(
            [config["command"], *config["args"]],
            env=env,
            text=True,
            encoding="utf-8",
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=log,
        ))
        stack.callback(self.close)
        self._lines = queue.Queue()
        self._reader = threading.Thread(target=self._pump, daemon=True)
        self._reader.start()
        self.serial = 0
        self.send("initialize", {
            "protocolVersion": "2025-11-25",
            "capabilities": {},
            "clientInfo": {"name": label, "version": "1.0.0"},
        })
        init_res = self.read()
        assert init_res["serverInfo"]["name"]
        self.send("notifications/initialized", {}, notify=True)

    def _pump(self):
        try:
            for line in self.process.stdout:
                self._lines.put(line)
        except Exception:
            pass
        finally:
            self._lines.put(None)

    def send(self, method, params, notify=False):
        self.serial += 1
        request = {"jsonrpc": "2.0", "method": method, "params": params}
        if not notify:
            request["id"] = self.serial
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()

    def read(self, timeout=20):
        line = self._lines.get(timeout=timeout)
        if line is None:
            raise RuntimeError("Sidecar stdout closed unexpectedly")
        reply = json.loads(line)
        assert reply["id"] == self.serial, reply
        return reply["result"]

    def tool(self, name, arguments=None):
        self.send("tools/call", {"name": name, "arguments": arguments or {}})

    def close(self):
        if self.process.poll() is None:
            try:
                self.process.stdin.close()
            except Exception:
                pass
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
    return browser.script(GATEWAY + """
      const s = gateway.getUiState(win);
      return {
        eligible: s.eligibility.eligible,
        kind: s.eligibility.profileKind,
        reason: s.eligibility.reason,
        enabled: s.enabled,
        transport: s.transport,
        open: s.pairingWindow?.open,
        agents: s.connectedAgents.map(a => [a.claimedLabel, a.status]),
        pending: s.pendingPairings.length,
        winPref: Services.prefs.getBoolPref('zoar.mcp.windows.enabled', false),
        devPref: Services.prefs.getBoolPref('zoar.mcp.isolatedTestProfile', false),
      };
    """)


def run(launcher: Path, output: Path, *, unhurried=False, session_soak=False):
    port = port_number()
    with tempfile.TemporaryDirectory(prefix="zoar-win-g5-") as scratch, contextlib.ExitStack() as stack:
        root = Path(scratch)
        appdata = root / "AppData" / "Roaming"
        localappdata = root / "AppData" / "Local"
        for d in (appdata, localappdata):
            d.mkdir(parents=True, exist_ok=True)
        # Pre-seed an Antigravity config in the real Windows user profile to prove
        # non-destructive auto-configuration (and clean up in stack callback).
        real_userprofile = Path(os.environ["USERPROFILE"])
        agy_cfg_dir = real_userprofile / ".gemini" / "config"
        agy_cfg_dir.mkdir(parents=True, exist_ok=True)
        agy_cfg_file = agy_cfg_dir / "mcp_config.json"
        had_prev_agy = agy_cfg_file.exists()
        prev_agy_bytes = agy_cfg_file.read_bytes() if had_prev_agy else None
        def restore_agy():
            if had_prev_agy:
                agy_cfg_file.write_bytes(prev_agy_bytes)
            else:
                agy_cfg_file.unlink(missing_ok=True)
        stack.callback(restore_agy)
        agy_cfg_file.write_text(json.dumps({
            "mcpServers": {
                "existing-win-tool": {"command": "echo", "args": ["preserve-me"]}
            }
        }, indent=2) + "\n", encoding="utf-8")

        profile = appdata / "Zoar Browser" / "Profiles" / "default"
        profile.mkdir(parents=True, exist_ok=True)
        # Step 1: Verify Windows MCP is disabled by default before harness opt-in.
        (profile / "user.js").write_text(f'user_pref("marionette.port", {port});\n', encoding="utf-8")

        runtime_dir = launcher.parent / "runtime"
        browser_exe = runtime_dir / "firefox.exe"
        env = {
            **os.environ,
            "APPDATA": str(appdata),
            "LOCALAPPDATA": str(localappdata),
            "MOZ_APP_REMOTINGNAME": "zoar-browser",
            "MOZ_APP_LAUNCHER": str(launcher),
            "MOZ_HEADLESS": "1",
        }
        browser_log = stack.enter_context((output / "windows-g5-browser.log").open("w", encoding="utf-8"))
        client_log = stack.enter_context((output / "windows-g5-client.log").open("w", encoding="utf-8"))

        # Launch the installed runtime directly with the exact ordinary Zoar profile
        # path used by zoar-browser.exe plus Marionette harness flags.
        def start_browser():
            process = stack.enter_context(subprocess.Popen(
                [
                    str(browser_exe),
                    "-profile",
                    str(profile),
                    "-purgecaches",
                    "--new-instance",
                    "--marionette",
                    "--remote-allow-system-access",
                ],
                cwd=str(runtime_dir),
                env=env,
                stdout=browser_log,
                stderr=subprocess.STDOUT,
            ))
            stack.callback(lambda: process.terminate() if process.poll() is None else None)
            browser = Marionette(port, process, socket_timeout=25)
            stack.callback(browser.close)
            return browser, process

        browser, process = start_browser()

        initial = wait_for(lambda: state(browser), "QA Windows profile state")
        # M6-02A controlled QA build enables Windows MCP availability without editing
        # about:config while keeping the MCP bridge DISABLED by default at startup!
        assert initial["winPref"] is True, initial
        assert initial["devPref"] is False, initial
        assert initial["eligible"] is True and initial["kind"] == "production", initial
        assert initial["enabled"] is False, initial
        endpoint = profile / "zoar-mcp" / "endpoint.json"
        assert not endpoint.exists()
        print("PASS QA Windows build exposes Windows MCP without about:config while staying disabled by default", flush=True)

        # Verify public-release default posture (zoar.mcp.windows.enabled=false) still fails closed.
        browser.script("Services.prefs.setBoolPref('zoar.mcp.windows.enabled', false); return true;")
        gated = wait_for(lambda: state(browser), "disabled Windows MCP gate state")
        assert gated["eligible"] is False, gated
        assert gated["reason"] == "windows_mcp_disabled_pending_validation", gated
        print("PASS public Windows MCP gate fails closed when zoar.mcp.windows.enabled=false", flush=True)

        # Restore QA default gate for live G5 + M6-02A validation.
        browser.script("Services.prefs.clearUserPref('zoar.mcp.windows.enabled'); return true;")
        info = wait_for(lambda: state(browser), "restored QA Windows profile state")
        assert info["eligible"] and info["kind"] == "production", info
        assert info["enabled"] is False and not endpoint.exists()

        browser.script(common + "win.openTrustedLinkIn('about:zoar-settings#ai-agents', 'current');")
        toggle = "#zoar-focus-mcp-enabled"
        wait_for(lambda: control(browser, toggle), "AI & Agents opt-in switch")
        # Untrusted DOM click must fail closed.
        browser.script(common + "win.gBrowser.selectedBrowser.contentDocument.querySelector(arguments[0]).click();", toggle)
        assert not state(browser)["enabled"]
        assert click(browser, toggle)
        wait_for(lambda: state(browser)["enabled"] and endpoint.exists(), "trusted Windows named-pipe enable")
        ep_data = json.loads(endpoint.read_text(encoding="utf-8"))
        assert ep_data["transport"] == "win32-named-pipe", ep_data
        assert ep_data["pipeName"].startswith(r"\\.\pipe\zoar-mcp-"), ep_data
        print("PASS Windows named-pipe listener started on ordinary Zoar profile", flush=True)

        # Step 3: Antigravity non-destructive auto-configuration on Windows (static, secret-free JSON!)
        agy_btn = "[data-configure-client='antigravity']"
        wait_for(lambda: control(browser, agy_btn), "Antigravity Configure button")
        assert click(browser, agy_btn)
        wait_for(
            lambda: "zoar" in json.loads(agy_cfg_file.read_text(encoding="utf-8")).get("mcpServers", {}),
            "Windows Antigravity mcp_config.json updated",
        )
        merged_agy = json.loads(agy_cfg_file.read_text(encoding="utf-8"))
        assert merged_agy["mcpServers"]["existing-win-tool"] == {"command": "echo", "args": ["preserve-me"]}
        static_cfg = merged_agy["mcpServers"]["zoar"]
        assert "ZOAR_MCP_PAIRING_TICKET" not in static_cfg.get("env", {}), static_cfg
        assert static_cfg["env"]["ZOAR_MCP_MODE"] == "ipc"
        print("PASS Windows Antigravity non-destructive auto-configuration (zero secrets/tickets)", flush=True)

        # Start ONE long-lived external stdio client BEFORE opening any pairing window.
        client_a = WindowsStdioMcpClient(static_cfg, "Win G5 Antigravity", stack, client_log)
        # Unsolicited request with closed pairing window must fail closed with ZERO dialog.
        client_a.tool("zoar_status")
        unsolicited = client_a.read()
        assert unsolicited["isError"] and state(browser)["pending"] == 0

        # Invalid explicit ticket must be rejected with ZERO dialog even when window is open.
        assert click(browser, "#zoar-focus-mcp-pair-btn")
        wait_for(lambda: state(browser)["open"], "pairing window open")
        if unhurried:
            challenge = profile / "zoar-mcp" / "pairing-challenge.json"
            previous_id = json.loads(challenge.read_text(encoding="utf-8"))["challengeId"]
            time.sleep(65)
            assert state(browser)["open"] and state(browser)["pending"] == 0
            assert json.loads(challenge.read_text(encoding="utf-8"))["challengeId"] != previous_id
        bad_client = WindowsStdioMcpClient(
            {**static_cfg, "env": {**static_cfg["env"], "ZOAR_MCP_PAIRING_TICKET": "0" * 32}},
            "Win G5 Wrong Ticket",
            stack,
            client_log,
        )
        bad_client.tool("zoar_status")
        assert bad_client.read()["isError"] and state(browser)["pending"] == 0
        bad_client.close()

        # Connect -> Approve (Research mode + Connect & Allow in ONE dialog) -> Connected!
        client_a.tool("zoar_status")
        wait_for(lambda: state(browser)["pending"] == 1, "unified trusted approval dialog")
        if unhurried:
            waiting = json.loads(client_a.read()["content"][0]["text"])
            assert waiting["error"]["code"] == "APPROVAL_REQUIRED"
            time.sleep(65)
            assert state(browser)["pending"] == 1 and not state(browser)["agents"]
        assert click(browser, "#zoar-mcp-pairing-research-toggle", chrome=True)
        assert click(browser, "#zoar-mcp-pairing-connect-allow", chrome=True)
        if unhurried:
            wait_for(lambda: bool(state(browser)["agents"]), "approval after the previous deadline")
            client_a.tool("zoar_status")
            print("PASS Windows approval after 60 seconds on the original running sidecar", flush=True)
        status_res = client_a.read()
        assert not status_res.get("isError"), status_res
        status_payload = json.loads(status_res["content"][0]["text"])
        assert status_payload["transport"] == "stdio+win32-pipe", status_payload
        assert status_payload["accessLevel"] == "research", status_payload
        assert status_payload["researchToolsEnabled"] is True, status_payload

        # Metadata tool works immediately after unified approval.
        client_a.tool("workspace_list")
        ws_res = client_a.read()
        assert not ws_res.get("isError"), ws_res
        ws_payload = json.loads(ws_res["content"][0]["text"])
        primary_ws_id = ws_payload["workspaces"][0]["workspaceId"]

        # Verify SSRF protection blocks loopback by default, then run full 16-tool real multi-source research workflow!
        client_a.tool("tab_open", {"url": "http://127.0.0.1:9/ssrf-blocked"})
        assert client_a.read()["isError"], "Loopback SSRF must fail closed on ordinary Windows profile"

        with research_fixture_server() as fixture_origin:
            browser.script(GATEWAY + """
              Services.prefs.setStringPref('zoar.mcp.search.endpoint', arguments[0] + '/search');
              const s = gateway.getUiState(win);
              const agentId = s.connectedAgents[0].agentId;
              const grant = gateway.permissionGateway.grantService.getGrantForAgent(agentId);
              grant.allowedLocalOrigins.add(arguments[0]);
              return true;
            """, fixture_origin)
            research_summary = run_multi_source_research_assertions(client_a, fixture_origin, primary_ws_id)
            if session_soak:
                def session_state():
                    return browser.script(GATEWAY + """
                      const s = gateway.getUiState(win);
                      const agentId = s.connectedAgents[0]?.agentId;
                      const grant = gateway.permissionGateway.grantService.getGrantForAgent(agentId);
                      return { agentId, grantId: grant?.grantId ?? null,
                        pending: s.pendingPermissions.length + s.pendingPairings.length };
                    """)

                run_session_research_assertions(client_a, fixture_origin, primary_ws_id, session_state)
            browser.script("Services.prefs.clearUserPref('zoar.mcp.search.endpoint'); return true;")
            print(f"PASS M6-02A 16-tool multi-source research workflow on Windows: {json.dumps(research_summary)}", flush=True)

        # Second concurrent client (Agent B) connects connection-only.
        assert click(browser, "#zoar-focus-mcp-pair-btn")
        wait_for(lambda: state(browser)["open"], "second pairing window")
        client_b = WindowsStdioMcpClient(static_cfg, "Win G5 Agent B", stack, client_log)
        client_b.tool("zoar_status")
        wait_for(lambda: state(browser)["pending"] == 1, "second agent dialog")
        assert click(browser, "#zoar-mcp-pairing-connect", chrome=True)
        assert not client_b.read().get("isError")
        client_b.tool("workspace_list")
        assert client_b.read()["isError"], "Connection-only Agent B must be denied workspace_list"
        print("PASS Windows named-pipe unified Connect->Approve->Connected and multi-agent isolation", flush=True)

        assert click(browser, "[data-revoke-metadata-agent]")
        wait_for(lambda: state(browser)["agents"][0][1] == "connection_only", "Agent A permission revoked")
        client_a.tool("workspace_list")
        assert client_a.read().get("isError"), "Explicit revocation must remove workspace access"
        client_a.tool("zoar_status")
        assert not client_a.read().get("isError"), "Revocation keeps the agent transport connected"
        print("PASS explicit revocation removes access while preserving the connection", flush=True)

        # Disconnect Agent A from Settings, then RE-PAIR THE SAME ALREADY-RUNNING SIDECAR without restart!
        assert click(browser, "[data-disconnect-agent]")
        wait_for(lambda: len(state(browser)["agents"]) == 1, "Agent A disconnected")
        client_a.tool("zoar_status")
        assert client_a.read()["isError"], "Disconnected Agent A must fail closed"

        assert click(browser, "#zoar-focus-mcp-pair-btn")
        wait_for(lambda: state(browser)["open"], "re-pair window")
        client_a.tool("zoar_status")
        wait_for(lambda: state(browser)["pending"] == 1, "re-pair dialog on already-running sidecar")
        assert click(browser, "#zoar-mcp-pairing-connect", chrome=True)
        assert not client_a.read().get("isError")
        print("PASS repeated pairing on already-running Windows sidecar (zero sidecar restart)", flush=True)

        # Emergency Stop invalidates everything and removes endpoint descriptor.
        assert click(browser, "#zoar-agents-emergency-stop")
        wait_for(lambda: not state(browser)["enabled"] and not endpoint.exists(), "Emergency Stop")
        client_a.tool("zoar_status")
        assert client_a.read()["isError"]
        client_b.tool("zoar_status")
        assert client_b.read()["isError"]
        print("PASS Windows Emergency Stop, named-pipe teardown, and zero silent reconnect", flush=True)


        # Approve again, then keep the same sidecar running across a browser restart.
        browser.script(common + "win.openTrustedLinkIn('about:zoar-settings#ai-agents', 'current');")
        wait_for(lambda: control(browser, toggle), "bridge toggle after Emergency Stop")
        assert click(browser, toggle)
        wait_for(lambda: state(browser)["enabled"] and endpoint.exists(), "bridge re-enabled")
        assert click(browser, "#zoar-focus-mcp-pair-btn")
        wait_for(lambda: state(browser)["open"], "pair before browser termination")
        client_a.tool("workspace_list")
        wait_for(lambda: state(browser)["pending"] == 1, "approval before browser termination")
        assert click(browser, "#zoar-mcp-pairing-connect-allow", chrome=True)
        assert not client_a.read().get("isError")

        def check_restarted(restarted):
            initial = wait_for(lambda: state(restarted), "restarted browser")
            assert initial["eligible"] and not initial["enabled"] and not initial["agents"], initial
            restarted.script(common + "win.openTrustedLinkIn('about:zoar-settings#ai-agents', 'current');")
            wait_for(lambda: control(restarted, toggle), "bridge toggle after restart")
            assert click(restarted, toggle)
            wait_for(lambda: state(restarted)["enabled"] and endpoint.exists(), "bridge enabled after restart")
            assert not state(restarted)["agents"] and not state(restarted)["open"]

        def stop_browser():
            # Firefox can put the browser behind a waiting Windows launcher process.
            # Quit the actual browser through its disposable Marionette session.
            try:
                browser.call("Marionette:Quit", {"flags": ["eForceQuit"]})
            except EOFError:
                pass
            process.wait(timeout=30)

        assert_session_ended_on_restart(client_a, stop_browser, lambda: start_browser()[0], check_restarted)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("launcher", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--unhurried", action="store_true")
    parser.add_argument("--session-soak", action="store_true")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    run(args.launcher.resolve(), args.output, unhurried=args.unhurried, session_soak=args.session_soak)
