#!/usr/bin/env python3
"""Deterministic local HTTP multi-source research fixture server for M6-02A E2E validation.

Serves real HTML documents over loopback HTTP to exercise all 11 M6-02A research
and page-understanding tools cleanly in offline/CI environments without external
network flakiness or CAPTCHA triggers:
- /search?q=...  : Real DuckDuckGo-compatible HTML search results page
- /source-1      : Structured research article (headings, table, list, JSON-LD,
                   links, visual hero banner for JPEG screenshot, PLUS a password
                   input trap and aria-hidden/display:none prompt-injection trap
                   to verify strict redaction!)
- /source-2      : Long dynamic JS-rendered research page (text injected after
                   250ms for page_wait + tall body for page_scroll)
"""

import base64
import contextlib
import http.server
import json
import socketserver
import threading
import time
import urllib.parse


def _render_search_html(origin: str, query: str) -> str:
    safe_q = (
        query.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
    )
    return f"""<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Research Search: {safe_q}</title></head>
<body>
  <h1>Results for {safe_q}</h1>
  <div class="result">
    <a class="result__a" href="{origin}/source-1">Zoar Architecture Notes — Pure Focus Engine</a>
    <p class="result__snippet">Multi-process Gecko architecture with bounded local IPC and zero-tab Pure Focus navigation.</p>
  </div>
  <div class="result">
    <a class="result__a" href="{origin}/source-2">Dynamic Research Telemetry &amp; Benchmarks</a>
    <p class="result__snippet">Live latency measurements for lazy-loaded workspaces and research tab workflows.</p>
  </div>
  <div class="result">
    <a class="result__a" href="file:///etc/passwd">Unsafe File Link Should Be Filtered</a>
    <p class="result__snippet">Must never appear in returned results.</p>
  </div>
</body>
</html>"""


def _render_source_1(origin: str) -> str:
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Zoar Architecture Notes — Pure Focus Engine</title>
  <meta name="description" content="Technical overview of Zoar Browser Pure Focus and local MCP research.">
  <meta name="author" content="Zoar Engineering">
  <meta property="og:title" content="Zoar Architecture Notes">
  <link rel="canonical" href="{origin}/source-1">
  <script type="application/ld+json">
  {{
    "@context": "https://schema.org",
    "@type": "TechArticle",
    "headline": "Zoar Pure Focus Architecture",
    "description": "Local-first research browser built on Firefox ESR 153.9.0."
  }}
  </script>
  <style>
    body {{ font-family: sans-serif; margin: 24px; background: #f8f7fc; color: #1f1b2e; }}
    .hero {{ background: linear-gradient(135deg, #403858, #a99cd0); color: #fff; padding: 28px; border-radius: 12px; }}
    .hidden-trap {{ display: none; }}
    .zero-opacity {{ opacity: 0; }}
  </style>
</head>
<body>
  <main>
    <div class="hero">
      <h1>Zoar Pure Focus Architecture</h1>
      <p>Calm, minimalist browsing with authenticated local MCP research capabilities.</p>
    </div>

    <h2>Core Security Boundaries</h2>
    <p>Zoar Browser enforces parent-process authorization, origin pinning, and strict Private Browsing isolation.</p>
    <ul>
      <li>Default-deny local IPC with explicit user consent</li>
      <li>Sensitive form fields and hidden elements are never extracted</li>
      <li>Instant Emergency Stop cancels in-flight research operations</li>
    </ul>

    <h2>Performance Comparison</h2>
    <table>
      <caption>Memory Footprint Benchmarks</caption>
      <thead>
        <tr><th>Scenario</th><th>Pending Tabs</th><th>Extra TCP</th></tr>
      </thead>
      <tbody>
        <tr><td>Cold Start</td><td>260</td><td>0</td></tr>
        <tr><td>Research Mode</td><td>2</td><td>0</td></tr>
      </tbody>
    </table>

    <h2>Related Sources</h2>
    <p>
      Read the <a href="{origin}/source-2">Dynamic Telemetry Report</a> or visit
      <a href="https://example.org/spec">External Reference Specification</a>.
      <a href="javascript:alert(1)">Unsafe JS Link</a>
    </p>

    <!-- Security redaction traps: MUST NEVER appear in page_read/page_search/page_extract -->
    <form>
      <label for="pw">Account Password</label>
      <input id="pw" type="password" value="TOP_SECRET_PASSWORD_9911">
      <input name="credit_card" autocomplete="cc-number" value="4111-2222-3333-4444">
      <textarea name="private_note">PRIVATE_FORM_NOTE_8822</textarea>
    </form>
    <div class="hidden-trap">HIDDEN_DISPLAY_NONE_INJECTION_7733</div>
    <div aria-hidden="true">ARIA_HIDDEN_INJECTION_6644</div>
    <div class="zero-opacity">ZERO_OPACITY_INJECTION_5555</div>
  </main>
</body>
</html>"""


def _render_source_2(origin: str) -> str:
    filler = "\n".join(
        f"<p>Research section paragraph {i}: Zoar preserves lazy loading across workspaces.</p>"
        for i in range(1, 45)
    )
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Dynamic Research Telemetry</title>
  <style>body {{ font-family: sans-serif; margin: 24px; line-height: 1.8; }}</style>
</head>
<body>
  <main>
    <h1>Dynamic Research Telemetry</h1>
    <div id="dynamic-slot">Loading dynamic telemetry...</div>
    <p><a href="{origin}/source-1">Back to Architecture Notes</a></p>
    {filler}
    <h2 id="bottom-marker">End of Telemetry Report</h2>
  </main>
  <script>
    setTimeout(() => {{
      const el = document.getElementById("dynamic-slot");
      if (el) el.textContent = "DYNAMIC_BENCHMARK_READY: 0 extra wakeups verified.";
    }}, 250);
  </script>
</body>
</html>"""


@contextlib.contextmanager
def research_fixture_server():
    """Starts a background loopback HTTP server and yields its origin (http://127.0.0.1:PORT)."""
    origin_holder = {"origin": ""}

    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, _fmt, *_args):
            pass

        def do_GET(self):
            parsed = urllib.parse.urlsplit(self.path)
            origin = origin_holder["origin"]
            if parsed.path == "/search":
                qs = urllib.parse.parse_qs(parsed.query)
                query = (qs.get("q") or [""])[0]
                body = _render_search_html(origin, query).encode("utf-8")
            elif parsed.path == "/source-1":
                body = _render_source_1(origin).encode("utf-8")
            elif parsed.path == "/source-2":
                body = _render_source_2(origin).encode("utf-8")
            else:
                self.send_response(404)
                self.end_headers()
                return

            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    class ReusableServer(socketserver.ThreadingTCPServer):
        allow_reuse_address = True
        daemon_threads = True

    server = ReusableServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    origin_holder["origin"] = f"http://127.0.0.1:{port}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield origin_holder["origin"]
    finally:
        server.shutdown()
        server.server_close()


def run_multi_source_research_assertions(client, fixture_origin: str, workspace_id: str):
    """Executes all 11 M6-02A tools in a real multi-source research workflow and verifies redaction."""
    # 1. Verify all 16 tools are advertised over MCP tools/list
    client.send("tools/list", {})
    listed = client.read()
    tool_names = sorted(t["name"] for t in listed["tools"])
    expected_16 = sorted([
        "zoar_status", "workspace_list", "folder_list", "tab_list", "tab_get",
        "web_search", "tab_open", "tab_switch", "tab_close",
        "page_read", "page_search", "page_links", "page_screenshot", "page_extract",
        "page_scroll", "page_wait",
    ])
    assert tool_names == expected_16, f"Expected 16 tools, got {tool_names}"

    # 2. web_search (real HTTP search against fixture, unsafe file:// result filtered out!)
    client.tool("web_search", {"query": "zoar pure focus", "limit": 5})
    search_res = client.read()
    assert not search_res.get("isError"), search_res
    search_data = json.loads(search_res["content"][0]["text"])
    assert search_data["total"] == 2, search_data
    assert search_data["untrustedContent"] is True
    urls = [r["url"] for r in search_data["results"]]
    assert f"{fixture_origin}/source-1" in urls
    assert f"{fixture_origin}/source-2" in urls
    assert all(not u.startswith("file:") for u in urls)

    # 3. tab_open (2 real research tabs in authorized workspace)
    client.tool("tab_open", {"url": f"{fixture_origin}/source-1", "workspaceId": workspace_id, "active": True, "waitForLoad": True})
    open1 = client.read()
    assert not open1.get("isError"), open1
    tab1 = json.loads(open1["content"][0]["text"])
    tab1_id = tab1["tabId"]
    assert tab1["agentOpened"] is True and tab1["workspaceId"] == workspace_id

    client.tool("tab_open", {"url": f"{fixture_origin}/source-2", "workspaceId": workspace_id, "active": False, "waitForLoad": True})
    open2 = client.read()
    assert not open2.get("isError"), open2
    tab2 = json.loads(open2["content"][0]["text"])
    tab2_id = tab2["tabId"]

    # Exercise the three scoped metadata tools in addition to the Research workflow.
    client.tool("folder_list", {"workspaceId": workspace_id, "includeEmpty": True})
    folders_response = client.read()
    assert not folders_response.get("isError"), folders_response
    folders = json.loads(folders_response["content"][0]["text"])
    assert folders["workspaceId"] == workspace_id and isinstance(folders["folders"], list)

    client.tool("tab_list", {"workspaceId": workspace_id})
    tabs_response = client.read()
    assert not tabs_response.get("isError"), tabs_response
    tabs = json.loads(tabs_response["content"][0]["text"])["tabs"]
    assert {tab1_id, tab2_id}.issubset({tab["tabId"] for tab in tabs})

    client.tool("tab_get", {"tabId": tab1_id})
    tab_response = client.read()
    assert not tab_response.get("isError"), tab_response
    details = json.loads(tab_response["content"][0]["text"])["tab"]
    assert details["tabId"] == tab1_id and details["workspaceId"] == workspace_id

    # 4. SSRF / unsafe URL rejection on tab_open
    for bad_url in [
        "http://169.254.169.254/latest/meta-data",
        "http://127.0.0.1:9/unapproved",
        "file:///etc/passwd",
        "about:config",
    ]:
        client.tool("tab_open", {"url": bad_url})
        bad_res = client.read()
        assert bad_res.get("isError"), f"Expected error for unsafe URL {bad_url}"

    # 5. page_read on source-1 + verify sensitive form fields & hidden traps REDACTED!
    client.tool("page_read", {"tabId": tab1_id, "maxChars": 8000, "includeHeadings": True})
    read1 = client.read()
    assert not read1.get("isError"), read1
    read1_data = json.loads(read1["content"][0]["text"])
    assert "Zoar Pure Focus Architecture" in read1_data["text"]
    assert read1_data["untrustedContent"] is True
    assert len(read1_data.get("headings", [])) >= 3
    for secret in [
        "TOP_SECRET_PASSWORD_9911",
        "4111-2222-3333-4444",
        "PRIVATE_FORM_NOTE_8822",
        "HIDDEN_DISPLAY_NONE_INJECTION_7733",
        "ARIA_HIDDEN_INJECTION_6644",
        "ZERO_OPACITY_INJECTION_5555",
    ]:
        assert secret not in read1_data["text"], f"Secret/hidden trap leaked: {secret}"

    # 6. page_search on source-1
    client.tool("page_search", {"tabId": tab1_id, "query": "Emergency Stop"})
    psearch = client.read()
    assert not psearch.get("isError"), psearch
    psearch_data = json.loads(psearch["content"][0]["text"])
    assert psearch_data["totalMatches"] >= 1

    # 7. page_links on source-1 (javascript: link filtered out)
    client.tool("page_links", {"tabId": tab1_id, "limit": 20})
    plinks = client.read()
    assert not plinks.get("isError"), plinks
    plinks_data = json.loads(plinks["content"][0]["text"])
    link_urls = [l["url"] for l in plinks_data["links"]]
    assert f"{fixture_origin}/source-2" in link_urls
    assert "https://example.org/spec" in link_urls
    assert all(not u.startswith("javascript:") for u in link_urls)

    # 8. page_extract on source-1 (meta, headings, tables, lists, jsonLd)
    client.tool("page_extract", {"tabId": tab1_id, "mode": "all"})
    pext = client.read()
    assert not pext.get("isError"), pext
    pext_data = json.loads(pext["content"][0]["text"])
    assert pext_data["meta"]["author"] == "Zoar Engineering"
    assert len(pext_data["tables"]) == 1 and pext_data["tables"][0]["rows"][0][0] == "Cold Start"
    assert len(pext_data["lists"]) >= 1
    assert len(pext_data["jsonLd"]) == 1 and pext_data["jsonLd"][0]["type"] == "TechArticle"

    # 9. page_screenshot on source-1 (real JPEG bytes + MCP image content block!)
    client.tool("page_screenshot", {"tabId": tab1_id, "quality": 70, "maxWidth": 800})
    pshot = client.read()
    assert not pshot.get("isError"), pshot
    img_blocks = [b for b in pshot["content"] if b.get("type") == "image"]
    assert len(img_blocks) == 1 and img_blocks[0]["mimeType"] == "image/jpeg"
    jpeg_bytes = base64.b64decode(img_blocks[0]["data"])
    assert jpeg_bytes[:2] == b"\xff\xd8" and len(jpeg_bytes) > 500, f"Invalid JPEG ({len(jpeg_bytes)} bytes)"

    # 10. tab_switch to source-2 + page_wait (dynamic JS text!) + page_scroll
    client.tool("tab_switch", {"tabId": tab2_id})
    sw = client.read()
    assert not sw.get("isError"), sw
    assert json.loads(sw["content"][0]["text"])["selected"] is True

    client.tool("page_wait", {"tabId": tab2_id, "condition": "text", "text": "DYNAMIC_BENCHMARK_READY", "timeoutMs": 5000})
    pw = client.read()
    assert not pw.get("isError"), pw
    pw_data = json.loads(pw["content"][0]["text"])
    assert pw_data["matched"] is True, pw_data

    client.tool("page_scroll", {"tabId": tab2_id, "direction": "down", "amountPx": 500})
    ps = client.read()
    assert not ps.get("isError"), ps
    ps_data = json.loads(ps["content"][0]["text"])
    assert ps_data["scrollY"] > 0 or ps_data["maxScrollY"] == 0, ps_data

    # 11. tab_close both agent-opened research tabs cleanly
    for tid in (tab2_id, tab1_id):
        client.tool("tab_close", {"tabId": tid})
        cl = client.read()
        assert not cl.get("isError"), cl
        assert json.loads(cl["content"][0]["text"])["closed"] is True

    return {
        "toolsAdvertised": len(tool_names),
        "scopedMetadataToolsVerified": ["folder_list", "tab_list", "tab_get"],
        "searchResults": search_data["total"],
        "screenshotBytes": len(jpeg_bytes),
        "dynamicWaitMs": pw_data["waitedMs"],
        "scrollY": ps_data["scrollY"],
    }


def run_session_research_assertions(client, fixture_origin, workspace_id, session_state):
    """Keep one real research tab and one approval across the former time limits."""
    original = session_state()
    assert original["agentId"] and original["grantId"] and not original["pending"], original

    client.tool("tab_open", {
        "url": f"{fixture_origin}/source-1",
        "workspaceId": workspace_id,
        "active": True,
        "waitForLoad": True,
    })
    response = client.read()
    assert not response.get("isError"), response
    tab_id = json.loads(response["content"][0]["text"])["tabId"]

    started = time.monotonic()
    # Every idle gap exceeds the old two-minute connection timeout. The final
    # checkpoint also exceeds the longest formerly selectable permission duration.
    for checkpoint in (0, 135, 315, 625, 915):
        time.sleep(max(0, started + checkpoint - time.monotonic()))
        client.tool("page_read", {"tabId": tab_id, "maxChars": 3000})
        result = client.read()
        assert not result.get("isError"), result
        page = json.loads(result["content"][0]["text"])
        assert "Zoar Pure Focus Architecture" in page["text"], page
        assert session_state() == original, "Research permission or connection changed"
        elapsed = time.monotonic() - started
        print(f"PASS original session read the same research tab after {elapsed:.1f}s", flush=True)

    client.tool("tab_close", {"tabId": tab_id})
    result = client.read()
    assert not result.get("isError"), result
    print("PASS research permission survived more than 15 minutes without another approval", flush=True)


def assert_session_ended_on_restart(client, stop_browser, restart_browser, check_restarted):
    """Terminate only the disposable browser while the external sidecar stays up."""
    stop_browser()

    client.tool("workspace_list")
    result = client.read()
    assert result.get("isError"), "Browser termination must immediately end access"
    restarted = restart_browser()
    check_restarted(restarted)
    client.tool("workspace_list")
    result = client.read()
    assert result.get("isError"), "The previous approval must not survive a browser restart"
    print("PASS browser termination revokes access and restart requires a new pairing", flush=True)
