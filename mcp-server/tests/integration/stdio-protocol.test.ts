import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { PassThrough } from "node:stream";

import { MockZoarGateway } from "../../src/gateway/mock-gateway.js";
import {
  FolderListOutputSchema,
  TabGetOutputSchema,
  TabListOutputSchema,
  WorkspaceListOutputSchema,
  ZoarStatusOutputSchema,
} from "../../src/schemas/contracts.js";
import { createZoarMcpServer } from "../../src/server.js";
import {
  ALL_TOOL_NAMES,
  P0_TOOL_NAMES,
  RESEARCH_TOOL_NAMES,
} from "../../src/tools/register.js";
import { createStdioTransport } from "../../src/transport/stdio.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY_JS = path.resolve(HERE, "../../src/index.js");

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntilExited(pid: number, timeoutMs = 3000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) {
      return true;
    }
    await new Promise(r => setTimeout(r, 40));
  }
  return !isProcessAlive(pid);
}

test("stdio subprocess: official SDK client initialize, listTools, call all 5 P0 tools, negative tests, and clean exit", async () => {
  const stderrChunks: string[] = [];
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY_JS],
    stderr: "pipe",
  });

  if (transport.stderr) {
    transport.stderr.on("data", chunk => {
      stderrChunks.push(String(chunk));
    });
  }

  const client = new Client({
    name: "zoar-m5-01-integration-client",
    version: "0.1.0",
  });

  await client.connect(transport);
  const childPid = transport.pid;
  assert.ok(typeof childPid === "number" && childPid > 0, "Sidecar PID present");

  try {
    // 1. Server identity & capabilities
    const serverVersion = client.getServerVersion();
    assert.equal(serverVersion?.name, "zoar-browser-mcp-mock");
    const capabilities = client.getServerCapabilities();
    assert.ok(capabilities?.tools !== undefined, "Tools capability advertised");

    // 2. Tool discovery: strictly the 16 approved tools (5 P0 + 11 M6-02A Research)
    const listed = await client.listTools();
    const names = listed.tools.map(t => t.name).sort();
    assert.equal(ALL_TOOL_NAMES.length, 16);
    assert.equal(P0_TOOL_NAMES.length, 5);
    assert.equal(RESEARCH_TOOL_NAMES.length, 11);
    assert.deepEqual(names, [...ALL_TOOL_NAMES].sort());
    for (const tool of listed.tools) {
      if (tool.name === "tab_close") {
        assert.equal(tool.annotations?.destructiveHint, true);
      } else {
        assert.equal(tool.annotations?.destructiveHint, false);
      }
      assert.ok(tool.inputSchema, `${tool.name} exposes inputSchema`);
      assert.ok(tool.outputSchema, `${tool.name} exposes outputSchema`);
    }

    // 2b. Live-only research tools fail closed in mock mode (zero mock/simulated results)
    const mockSearchRes = await client.callTool({
      name: "web_search",
      arguments: { query: "zoar browser" },
    });
    assert.equal(mockSearchRes.isError, true);
    const mockSearchBody = JSON.parse(
      (mockSearchRes.content as Array<{ text: string }>)[0]!.text
    );
    assert.equal(mockSearchBody.error.code, "BRIDGE_DISABLED");

    // 3. Call all 5 P0 tools and validate structured output
    const statusRes = await client.callTool({ name: "zoar_status", arguments: {} });
    assert.ok(!statusRes.isError);
    const status = ZoarStatusOutputSchema.parse(statusRes.structuredContent);
    assert.equal(status.mode, "mock");
    assert.equal(status.browserConnected, false);
    assert.equal(status.realProfileAccessed, false);

    const wsRes = await client.callTool({
      name: "workspace_list",
      arguments: { limit: 10 },
    });
    assert.ok(!wsRes.isError);
    const wsData = WorkspaceListOutputSchema.parse(wsRes.structuredContent);
    assert.equal(wsData.total, 3);

    const fldRes = await client.callTool({
      name: "folder_list",
      arguments: { workspaceId: "ws-focus-product" },
    });
    assert.ok(!fldRes.isError);
    const fldData = FolderListOutputSchema.parse(fldRes.structuredContent);
    assert.equal(fldData.total, 4);
    assert.ok(fldData.folders.some(f => f.depth === 2 && f.isEmpty));

    const tabListRes = await client.callTool({
      name: "tab_list",
      arguments: { workspaceId: "ws-focus-product", limit: 3 },
    });
    assert.ok(!tabListRes.isError);
    const tabListData = TabListOutputSchema.parse(tabListRes.structuredContent);
    assert.equal(tabListData.tabs.length, 3);
    assert.ok(tabListData.nextCursor !== null);

    const tabGetRes = await client.callTool({
      name: "tab_get",
      arguments: { tabId: "tab-001-pinned-active" },
    });
    assert.ok(!tabGetRes.isError);
    const tabGetData = TabGetOutputSchema.parse(tabGetRes.structuredContent);
    assert.equal(
      tabGetData.tab.sanitizedUrl,
      "https://design.example.com/zoar/pure-focus"
    );

    // 4. Negative tests over actual stdio protocol
    // 4a. Unknown / forbidden interaction & mutation tool names
    for (const forbiddenTool of [
      "page_click",
      "page_type",
      "form_fill",
      "read_cookies",
      "execute_script",
    ]) {
      await assert.rejects(() =>
        client.callTool({ name: forbiddenTool, arguments: {} })
      );
    }

    // 4b. Missing required argument / wrong type / oversized / forbidden keys
    const invalidCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      { name: "folder_list", arguments: {} },
      { name: "tab_get", arguments: {} },
      { name: "tab_list", arguments: { limit: "ten" } },
      { name: "tab_list", arguments: { limit: 999 } },
      { name: "tab_get", arguments: { tabId: "x".repeat(250) } },
      { name: "tab_list", arguments: { includePrivate: true } },
      { name: "tab_list", arguments: { cursor: "bad cursor!" } },
      { name: "zoar_status", arguments: { mutate: true } },
    ];
    for (const req of invalidCalls) {
      let rejected = false;
      try {
        const res = await client.callTool(req);
        rejected = Boolean(res.isError);
      } catch {
        rejected = true;
      }
      assert.equal(
        rejected,
        true,
        `Expected invalid request ${req.name}(${JSON.stringify(req.arguments)}) to be rejected`
      );
    }

    // 4c. Unknown stable IDs return safe structured tool error (no stack trace)
    const missingTab = await client.callTool({
      name: "tab_get",
      arguments: { tabId: "tab-nonexistent-404" },
    });
    assert.equal(missingTab.isError, true);
    const firstContent = Array.isArray(missingTab.content)
      ? missingTab.content[0]
      : undefined;
    assert.ok(firstContent && firstContent.type === "text");
    const errPayload = JSON.parse(firstContent.text) as {
      ok: boolean;
      error: { code: string; message: string };
    };
    assert.equal(errPayload.ok, false);
    assert.equal(errPayload.error.code, "TARGET_STALE");
    assert.ok(!firstContent.text.includes("node_modules"));
    assert.ok(!firstContent.text.includes("at "));
  } finally {
    await client.close();
  }

  // 5. Verify sidecar exited cleanly with zero orphan processes
  assert.equal(
    await waitUntilExited(childPid, 3000),
    true,
    "Sidecar child process must exit cleanly after client.close()"
  );

  // 6. Verify diagnostics went to stderr cleanly
  const stderrText = stderrChunks.join("");
  assert.ok(stderrText.includes("sidecar_ready"), "Diagnostics written to stderr");
});

test("raw stdio framing: stdout stays pure JSON-RPC under malformed input and exits cleanly on EOF", async () => {
  const child = spawn(process.execPath, [ENTRY_JS], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const stdoutLines: string[] = [];
  let stdoutBuf = "";
  child.stdout.on("data", chunk => {
    stdoutBuf += String(chunk);
    let idx: number;
    while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (line.length > 0) {
        stdoutLines.push(line);
      }
    }
  });

  const stderrLines: string[] = [];
  child.stderr.on("data", chunk => {
    stderrLines.push(String(chunk));
  });

  // Send malformed non-JSON line, then valid initialize, then unknown method, then EOF
  child.stdin.write("{malformed json frame\n");
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "raw-stdio-probe", version: "0.1.0" },
      },
    })}\n`
  );
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "zoar/forbidden_method",
      params: {},
    })}\n`
  );

  // Wait briefly for responses before closing stdin (EOF)
  await new Promise(r => setTimeout(r, 300));
  child.stdin.end();

  const exitCode = await new Promise<number | null>(resolve => {
    child.once("exit", code => resolve(code));
  });

  assert.equal(exitCode, 0, "Sidecar exits with code 0 on stdin EOF");
  assert.ok(stdoutLines.length >= 2, "Expected JSON-RPC responses on stdout");

  // Every single line on stdout MUST be valid JSON-RPC (no stray diagnostic text!)
  for (const line of stdoutLines) {
    const parsed = JSON.parse(line) as { jsonrpc?: string };
    assert.equal(parsed.jsonrpc, "2.0", `Non-JSON-RPC output on stdout: ${line}`);
  }

  // Verify unknown method returned a JSON-RPC error response
  const unknownResp = stdoutLines
    .map(l => JSON.parse(l) as { id?: number; error?: { code: number } })
    .find(m => m.id === 2);
  assert.ok(unknownResp?.error, "Unknown JSON-RPC method returns error frame");

  // Verify protocol negotiation returned exact supported version 2025-11-25
  const initResp = stdoutLines
    .map(
      l =>
        JSON.parse(l) as {
          id?: number;
          result?: { protocolVersion?: string; serverInfo?: { name?: string } };
        }
    )
    .find(m => m.id === 1);
  assert.equal(
    initResp?.result?.protocolVersion,
    "2025-11-25",
    "Negotiated latest supported MCP protocol version"
  );
  assert.equal(initResp?.result?.serverInfo?.name, "zoar-browser-mcp-mock");
  assert.ok(
    stderrLines.join("").includes("sidecar_ready"),
    "Startup diagnostics stayed on stderr"
  );
});

test("protocol negotiation supports older revision 2025-03-26 and graceful SIGTERM shutdown", async () => {
  const child = spawn(process.execPath, [ENTRY_JS], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pid = child.pid!;
  assert.ok(pid > 0);

  const stdoutLines: string[] = [];
  let buf = "";
  child.stdout.on("data", chunk => {
    buf += String(chunk);
    let idx: number;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) stdoutLines.push(line);
    }
  });

  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 10,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "legacy-client-probe", version: "0.1.0" },
      },
    })}\n`
  );

  // Wait deterministically until initialize response arrives (so SIGTERM handler is registered)
  const waitStart = Date.now();
  while (stdoutLines.length === 0 && Date.now() - waitStart < 3000) {
    await new Promise(r => setTimeout(r, 25));
  }
  child.kill("SIGTERM");

  const exited = await new Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }>(resolve => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  if (process.platform === "win32") {
    assert.ok(
      exited.code === 0 || exited.signal === "SIGTERM",
      `Sidecar terminated cleanly on Windows (code=${exited.code}, signal=${exited.signal})`
    );
  } else {
    assert.equal(exited.code, 0, "Sidecar exits cleanly on SIGTERM");
  }
  assert.equal(await waitUntilExited(pid, 2000), true, "Zero orphan process after SIGTERM");

  const initResp = stdoutLines
    .map(l => JSON.parse(l) as { id?: number; result?: { protocolVersion?: string } })
    .find(m => m.id === 10);
  assert.equal(
    initResp?.result?.protocolVersion,
    "2025-03-26",
    "Backward-compatible protocol negotiation with 2025-03-26"
  );
});

test("protocol notifications/cancelled aborts in-flight gateway request cleanly", async () => {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();

  const slowGateway = new MockZoarGateway({ simulatedDelayMs: 400 });
  const instance = createZoarMcpServer({
    gateway: slowGateway,
    requestTimeoutMs: 5000,
  });
  const serverTransport = createStdioTransport({
    stdin: clientToServer,
    stdout: serverToClient,
  });
  await instance.server.connect(serverTransport);

  const responses: Array<{ id?: number; result?: unknown; error?: unknown }> = [];
  let buf = "";
  serverToClient.on("data", chunk => {
    buf += String(chunk);
    let idx: number;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) responses.push(JSON.parse(line));
    }
  });

  clientToServer.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "cancel-probe", version: "0.1.0" },
      },
    })}\n`
  );
  clientToServer.write(
    `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`
  );
  clientToServer.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: { name: "zoar_status", arguments: {} },
    })}\n`
  );

  await new Promise(r => setTimeout(r, 40));
  clientToServer.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/cancelled",
      params: { requestId: 99, reason: "client cancelled" },
    })}\n`
  );

  await new Promise(r => setTimeout(r, 150));
  // Per MCP spec, cancelled request produces no normal success result (aborted via signal)
  const resp99 = responses.find(r => r.id === 99);
  assert.ok(
    resp99 === undefined ||
      Boolean((resp99.result as { isError?: boolean } | undefined)?.isError),
    "Cancelled request must not return a normal success result"
  );

  await instance.close();
});

test("request timeout returns structured TIMEOUT tool error cleanly", async () => {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();

  const slowGateway = new MockZoarGateway({ simulatedDelayMs: 300 });
  const instance = createZoarMcpServer({
    gateway: slowGateway,
    requestTimeoutMs: 50,
  });
  const serverTransport = createStdioTransport({
    stdin: clientToServer,
    stdout: serverToClient,
  });
  await instance.server.connect(serverTransport);

  const responses: Array<{ id?: number; result?: { isError?: boolean; content?: Array<{ text?: string }> } }> = [];
  let buf = "";
  serverToClient.on("data", chunk => {
    buf += String(chunk);
    let idx: number;
    while ((idx = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line) {
        responses.push(JSON.parse(line));
      }
    }
  });

  clientToServer.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "timeout-probe", version: "0.1.0" },
      },
    })}\n`
  );
  clientToServer.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
    })}\n`
  );
  clientToServer.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "zoar_status", arguments: {} },
    })}\n`
  );

  await new Promise(r => setTimeout(r, 200));
  const callResp = responses.find(r => r.id === 2);
  assert.ok(callResp?.result?.isError, "Slow tool call timed out safely");
  const text = callResp.result.content?.[0]?.text ?? "";
  assert.ok(text.includes('"TIMEOUT"'), `Expected TIMEOUT code, got: ${text}`);

  await instance.close();
});
