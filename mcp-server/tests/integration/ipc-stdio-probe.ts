/**
 * Real stdio subprocess + official MCP SDK client probe for M5-02 IPC mode.
 * Invoked by the live Zoar Browser integration harness:
 *   node dist/tests/integration/ipc-stdio-probe.js <mode> <endpointPath> [clientLabel]
 *
 * Modes:
 *   - disabled-check: verifies zoar_status fails closed when bridge is disabled
 *   - pair-and-verify: connects, triggers pairing (user clicks Connect/Cancel in browser),
 *     verifies authenticated zoar_status, verifies metadata tools are denied, measures latency & RSS.
 */

import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENTRY_JS = path.resolve(HERE, "../../src/index.js");

function readRssKiB(pid: number): number | null {
  try {
    const txt = fs.readFileSync(`/proc/${pid}/status`, "utf8");
    const m = /^VmRSS:\s+(\d+)\s+kB/m.exec(txt);
    return m && m[1] ? Number.parseInt(m[1], 10) : null;
  } catch {
    return null;
  }
}

function extractText(res: { content?: unknown }): string {
  if (Array.isArray(res.content) && res.content[0] && typeof res.content[0] === "object") {
    const first = res.content[0] as { text?: unknown };
    if (typeof first.text === "string") {
      return first.text;
    }
  }
  return "";
}

async function main(): Promise<void> {
  const mode = process.argv[2] || "pair-and-verify";
  const endpointPath = process.argv[3] || "";
  const clientLabel = process.argv[4] || "Zoar MCP Local Client";

  const stderrLines: string[] = [];
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [ENTRY_JS],
    env: {
      ...process.env,
      ZOAR_MCP_MODE: "ipc",
      ZOAR_MCP_ENDPOINT: endpointPath,
      ZOAR_MCP_CLIENT_LABEL: clientLabel,
      ZOAR_MCP_AUTO_PAIR: "1",
    },
    stderr: "pipe",
  });
  if (transport.stderr) {
    transport.stderr.on("data", chunk => stderrLines.push(String(chunk)));
  }

  const client = new Client({
    name: "zoar-m5-02-real-browser-client",
    version: "0.1.0",
  });

  await client.connect(transport);
  const pid = transport.pid!;

  try {
    if (mode === "disabled-check") {
      const statusRes = await client.callTool({ name: "zoar_status", arguments: {} });
      const out = {
        mode,
        isError: Boolean(statusRes.isError),
        errorBody: extractText(statusRes),
        stderrCount: stderrLines.length,
      };
      console.log(JSON.stringify(out));
      return;
    }

    const tPairStart = performance.now();
    const statusRes = await client.callTool({ name: "zoar_status", arguments: {} });
    const pairingAndFirstStatusMs = Number(
      (performance.now() - tPairStart).toFixed(2)
    );

    if (statusRes.isError) {
      const out = {
        mode,
        paired: false,
        isError: true,
        errorBody: extractText(statusRes),
        pairingAndFirstStatusMs,
      };
      console.log(JSON.stringify(out));
      return;
    }

    // Verify all 4 browsing metadata tools are explicitly denied in M5-02 IPC mode
    const metadataDenials: Record<string, { isError: boolean; text: string }> = {};
    for (const [tool, args] of [
      ["workspace_list", {}],
      ["folder_list", { workspaceId: "ws-focus-product" }],
      ["tab_list", {}],
      ["tab_get", { tabId: "tab-001-pinned-active" }],
    ] as const) {
      const r = await client.callTool({ name: tool, arguments: { ...args } });
      metadataDenials[tool] = {
        isError: Boolean(r.isError),
        text: extractText(r),
      };
    }

    // Measure 20 authenticated IPC round-trips over real stdio + Unix socket
    const rttSamples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const s = performance.now();
      const r = await client.callTool({ name: "zoar_status", arguments: {} });
      const elapsed = performance.now() - s;
      if (r.isError) {
        throw new Error(`Authenticated status failed on iteration ${i}: ${extractText(r)}`);
      }
      rttSamples.push(elapsed);
    }
    rttSamples.sort((a, b) => a - b);
    const rssKiB = readRssKiB(pid);

    // Ensure zero raw credential material appears in status output or stderr
    const statusJson = JSON.stringify(statusRes.structuredContent ?? {});
    const stderrJoined = stderrLines.join("");
    const leakedCredentialKey =
      statusJson.includes('"credential"') || stderrJoined.includes('"credential"');

    const out = {
      mode,
      paired: true,
      status: statusRes.structuredContent,
      metadataDenials,
      pairingAndFirstStatusMs,
      authenticatedRttMs: {
        count: rttSamples.length,
        minMs: Number(rttSamples[0]!.toFixed(3)),
        medianMs: Number(rttSamples[Math.floor(rttSamples.length / 2)]!.toFixed(3)),
        maxMs: Number(rttSamples[rttSamples.length - 1]!.toFixed(3)),
      },
      sidecarRssKiB: rssKiB,
      sidecarRssMiB: rssKiB !== null ? Number((rssKiB / 1024).toFixed(2)) : null,
      leakedCredentialKey,
    };
    console.log(JSON.stringify(out));
  } finally {
    await client.close();
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
