/**
 * Generates a real official MCP SDK client transcript and performance/lifecycle
 * benchmark against the compiled stdio sidecar subprocess (dist/src/index.js).
 *
 * Run via:
 *   node dist/tests/integration/transcript-and-perf.js <transcriptPath> <perfPath>
 */

import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY_JS = path.resolve(HERE, "../../src/index.js");

function readProcessRssKiB(pid: number): number | null {
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    return m && m[1] ? Number.parseInt(m[1], 10) : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const transcriptPath = process.argv[2];
  const perfPath = process.argv[3];
  if (!transcriptPath || !perfPath) {
    throw new Error("Usage: transcript-and-perf.js <transcriptPath> <perfPath>");
  }

  const transcript: string[] = [];
  const log = (title: string, data: unknown) => {
    transcript.push(`=== ${title} ===`);
    transcript.push(JSON.stringify(data, null, 2));
    transcript.push("");
  };

  const t0 = performance.now();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY_JS],
    stderr: "pipe",
  });
  const stderrLines: string[] = [];
  if (transport.stderr) {
    transport.stderr.on("data", chunk => stderrLines.push(String(chunk)));
  }

  const client = new Client({
    name: "zoar-official-sdk-inspector-harness",
    version: "0.1.0",
  });

  await client.connect(transport);
  const tConnected = performance.now();
  const pid = transport.pid!;

  log("INITIALIZE_SERVER_INFO", {
    serverVersion: client.getServerVersion(),
    serverCapabilities: client.getServerCapabilities(),
    serverInstructions: client.getInstructions(),
  });

  const tListStart = performance.now();
  const tools = await client.listTools();
  const tListEnd = performance.now();
  log("TOOLS_LIST", tools);

  const latencies: Record<string, number[]> = {};
  const recordCall = async (
    label: string,
    name: string,
    args: Record<string, unknown>
  ) => {
    const start = performance.now();
    const res = await client.callTool({ name, arguments: args });
    const elapsed = performance.now() - start;
    (latencies[name] ??= []).push(elapsed);
    log(label, { request: { name, arguments: args }, response: res });
    return res;
  };

  await recordCall("CALL_ZOAR_STATUS", "zoar_status", {});
  await recordCall("CALL_WORKSPACE_LIST", "workspace_list", { limit: 10 });
  await recordCall("CALL_FOLDER_LIST_ALL", "folder_list", {
    workspaceId: "ws-focus-product",
  });
  await recordCall("CALL_FOLDER_LIST_NESTED", "folder_list", {
    workspaceId: "ws-focus-product",
    parentFolderId: "fld-eng-mcp",
  });
  const tabPage1 = await recordCall("CALL_TAB_LIST_PAGE_1", "tab_list", {
    workspaceId: "ws-focus-product",
    limit: 3,
  });
  const nextCursor = (
    tabPage1.structuredContent as { nextCursor?: string | null } | undefined
  )?.nextCursor;
  if (nextCursor) {
    await recordCall("CALL_TAB_LIST_PAGE_2", "tab_list", {
      workspaceId: "ws-focus-product",
      limit: 3,
      cursor: nextCursor,
    });
  }
  await recordCall("CALL_TAB_GET", "tab_get", {
    tabId: "tab-002-pinned-loaded",
  });
  await recordCall("CALL_NEGATIVE_UNKNOWN_TAB", "tab_get", {
    tabId: "tab-missing-404",
  });

  // Extra iterations for stable p50/max tool invocation latency
  for (let i = 0; i < 10; i++) {
    for (const [name, args] of [
      ["zoar_status", {}],
      ["workspace_list", { limit: 10 }],
      ["folder_list", { workspaceId: "ws-focus-product" }],
      ["tab_list", { workspaceId: "ws-focus-product", limit: 20 }],
      ["tab_get", { tabId: "tab-001-pinned-active" }],
    ] as const) {
      const s = performance.now();
      await client.callTool({ name, arguments: { ...args } });
      (latencies[name] ??= []).push(performance.now() - s);
    }
  }

  const rssKiB = readProcessRssKiB(pid);

  const tCloseStart = performance.now();
  await client.close();
  let exitedCleanly = false;
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
      await new Promise(r => setTimeout(r, 20));
    } catch {
      exitedCleanly = true;
      break;
    }
  }
  const tCloseEnd = performance.now();

  log("STDERR_DIAGNOSTICS", stderrLines.join("").trim().split("\n"));

  const stats = Object.fromEntries(
    Object.entries(latencies).map(([tool, samples]) => {
      const sorted = [...samples].sort((a, b) => a - b);
      const avg = sorted.reduce((a, b) => a + b, 0) / sorted.length;
      return [
        tool,
        {
          count: sorted.length,
          minMs: Number(sorted[0]!.toFixed(3)),
          medianMs: Number(sorted[Math.floor(sorted.length / 2)]!.toFixed(3)),
          avgMs: Number(avg.toFixed(3)),
          maxMs: Number(sorted[sorted.length - 1]!.toFixed(3)),
        },
      ];
    })
  );

  const perfReport = {
    nodeVersion: process.version,
    platform: `${process.platform}/${process.arch}`,
    startupToInitializedMs: Number((tConnected - t0).toFixed(2)),
    timeToToolDiscoveryMs: Number((tListEnd - tListStart).toFixed(2)),
    totalBootToDiscoveryMs: Number((tListEnd - t0).toFixed(2)),
    sidecarRssKiB: rssKiB,
    sidecarRssMiB: rssKiB !== null ? Number((rssKiB / 1024).toFixed(2)) : null,
    gracefulShutdownMs: Number((tCloseEnd - tCloseStart).toFixed(2)),
    exitedCleanly,
    toolInvocationLatencyMs: stats,
  };

  fs.writeFileSync(transcriptPath, transcript.join("\n"), "utf8");
  fs.writeFileSync(perfPath, `${JSON.stringify(perfReport, null, 2)}\n`, "utf8");
  console.log("TRANSCRIPT_AND_PERF_OK", JSON.stringify(perfReport));
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
