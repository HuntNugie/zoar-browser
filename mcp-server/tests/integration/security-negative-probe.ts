/**
 * Live adversarial security-negative probe against an actual Zoar Browser
 * local Unix Domain Socket IPC listener.
 *
 * Zero raw credentials are passed on CLI, written to disk, or printed to stdout/stderr.
 * Credentials are obtained via genuine `pair.request` flows directly over the Unix socket
 * and held strictly in-memory inside this probe process.
 */

import crypto from "node:crypto";
import net from "node:net";
import readline from "node:readline";
import { loadIpcEndpointDescriptor } from "../../src/client/endpoint.js";
import {
  IPC_PROTOCOL_VERSION,
  IpcFrameDecoder,
  MAX_IPC_FRAME_BYTES,
  encodeIpcFrame,
} from "../../src/client/framing.js";

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function sendOneRawFrame(
  socketPath: string,
  frame: Buffer,
  timeoutMs = 15000
): Promise<{ closed: boolean; response: Record<string, unknown> | null }> {
  return await new Promise(resolve => {
    const sock = net.createConnection({ path: socketPath });
    const dec = new IpcFrameDecoder(MAX_IPC_FRAME_BYTES);
    let done = false;
    let resp: Record<string, unknown> | null = null;

    const finish = (closed: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!sock.destroyed) sock.destroy();
      resolve({ closed, response: resp });
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.on("connect", () => {
      sock.write(frame);
    });
    sock.on("data", (chunk: Buffer) => {
      try {
        const msgs = dec.push(chunk);
        if (msgs.length > 0) {
          resp = msgs[0] as Record<string, unknown>;
          finish(false);
        }
      } catch {
        finish(true);
      }
    });
    sock.on("close", () => finish(true));
    sock.on("error", () => finish(true));
  });
}

async function sendRpc(
  socketPath: string,
  payload: Record<string, unknown>,
  timeoutMs = 15000
): Promise<Record<string, unknown> | null> {
  const res = await sendOneRawFrame(socketPath, encodeIpcFrame(payload), timeoutMs);
  return res.response;
}

function codeOf(r: Record<string, unknown> | null): string {
  if (r && r.ok === false && r.error && typeof r.error === "object") {
    return (r.error as { code?: string }).code ?? "UNKNOWN";
  }
  if (r?.ok === true) {
    return "UNEXPECTED_OK";
  }
  return "CLOSED";
}

async function pairInMemory(
  socketPath: string,
  clientLabel: string
): Promise<{ agentId: string; credential: string; instanceId: string }> {
  const res = await sendRpc(
    socketPath,
    {
      v: IPC_PROTOCOL_VERSION,
      id: `pair-${crypto.randomBytes(6).toString("hex")}`,
      op: "pair.request",
      clientLabel,
      requestedCapabilities: ["connection"],
    },
    20000
  );
  if (!res || res.ok !== true || !res.result || typeof res.result !== "object") {
    throw new Error(`Pairing failed for ${clientLabel}: ${codeOf(res)}`);
  }
  const r = res.result as Record<string, unknown>;
  return {
    agentId: String(r.agentId),
    credential: String(r.credential),
    instanceId: String(r.instanceId),
  };
}

async function main(): Promise<void> {
  const endpointPath = process.argv[2] || "";
  const shortTtlEndpointPath = process.argv[3] || "";
  if (!endpointPath) {
    throw new Error("Usage: security-negative-probe.js <endpointPath> [shortTtlEndpointPath]");
  }

  const rl = readline.createInterface({ input: process.stdin });
  const waitStdinLine = (): Promise<string> =>
    new Promise(resolve => {
      rl.once("line", line => resolve(line.trim()));
    });

  const desc = loadIpcEndpointDescriptor(endpointPath);
  if (desc.transport !== "unix") {
    throw new Error(`Expected unix transport for security-negative-probe, got ${desc.transport}`);
  }
  const sockPath = desc.socketPath;
  const results: Record<string, unknown> = {};

  // Pair #1: valid agent (approved by live browser dialog)
  const valid = await pairInMemory(sockPath, "SecProbe-Valid");

  // Pair #2: soon-to-be-revoked agent (approved by live browser dialog)
  const toRevoke = await pairInMemory(sockPath, "SecProbe-Revoked");
  // Tell harness (on stderr, zero credential!) which non-secret agentId to revoke, then wait for ack on stdin
  process.stderr.write(
    JSON.stringify({ event: "ready_to_revoke", agentId: toRevoke.agentId }) + "\n"
  );
  await waitStdinLine();

  // Pair #3 (optional): short-TTL browser gateway for genuine live expiration over Unix socket
  if (shortTtlEndpointPath) {
    const shortDesc = loadIpcEndpointDescriptor(shortTtlEndpointPath);
    if (shortDesc.transport !== "unix") {
      throw new Error(`Expected unix transport for short-TTL probe, got ${shortDesc.transport}`);
    }
    const shortGrant = await pairInMemory(shortDesc.socketPath, "SecProbe-ShortTTL");
    await sleep(120);
    results.expiredCredential = codeOf(
      await sendRpc(shortDesc.socketPath, {
        v: IPC_PROTOCOL_VERSION,
        id: "neg-expired-1",
        op: "connection.status",
        auth: {
          agentId: shortGrant.agentId,
          credential: shortGrant.credential,
          instanceId: shortGrant.instanceId,
          nonce: crypto.randomBytes(16).toString("hex"),
          timestamp: Date.now(),
        },
      })
    );
  }

  // 1. Missing credential
  results.missingCredential = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-1",
      op: "connection.status",
    })
  );

  // 2. Wrong credential
  results.wrongCredential = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-2",
      op: "connection.status",
      auth: {
        agentId: valid.agentId,
        credential: "f".repeat(64),
        instanceId: valid.instanceId,
        nonce: crypto.randomBytes(16).toString("hex"),
        timestamp: Date.now(),
      },
    })
  );

  // 3. Wrong browser instanceId
  results.wrongInstance = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-3",
      op: "connection.status",
      auth: {
        agentId: valid.agentId,
        credential: valid.credential,
        instanceId: "zoar-inst-wrong999",
        nonce: crypto.randomBytes(16).toString("hex"),
        timestamp: Date.now(),
      },
    })
  );

  // 4. Wrong agent identity
  results.wrongAgentId = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-4",
      op: "connection.status",
      auth: {
        agentId: "agent-forged-0000",
        credential: valid.credential,
        instanceId: valid.instanceId,
        nonce: crypto.randomBytes(16).toString("hex"),
        timestamp: Date.now(),
      },
    })
  );

  // 5. Revoked credential
  results.revokedCredential = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-5",
      op: "connection.status",
      auth: {
        agentId: toRevoke.agentId,
        credential: toRevoke.credential,
        instanceId: toRevoke.instanceId,
        nonce: crypto.randomBytes(16).toString("hex"),
        timestamp: Date.now(),
      },
    })
  );

  // 6 & 7. Replay authenticated request (nonce replay & requestId replay)
  const sharedNonce = crypto.randomBytes(16).toString("hex");
  const validFirst = await sendRpc(sockPath, {
    v: IPC_PROTOCOL_VERSION,
    id: "neg-6-first",
    op: "connection.ping",
    auth: {
      agentId: valid.agentId,
      credential: valid.credential,
      instanceId: valid.instanceId,
      nonce: sharedNonce,
      timestamp: Date.now(),
    },
  });
  results.validBeforeReplayOk = Boolean(validFirst?.ok === true);

  results.replayNonce = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-6-second",
      op: "connection.ping",
      auth: {
        agentId: valid.agentId,
        credential: valid.credential,
        instanceId: valid.instanceId,
        nonce: sharedNonce,
        timestamp: Date.now(),
      },
    })
  );

  results.replayRequestId = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-6-first",
      op: "connection.ping",
      auth: {
        agentId: valid.agentId,
        credential: valid.credential,
        instanceId: valid.instanceId,
        nonce: crypto.randomBytes(16).toString("hex"),
        timestamp: Date.now(),
      },
    })
  );

  // 8. Unknown operation
  results.unknownOp = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-8",
      op: "exec.arbitrary_shell",
    })
  );

  // 9. Unauthorized browsing metadata op directly on IPC
  results.unauthorizedMetadataOp = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-9",
      op: "tab_list",
    })
  );

  // 10. Malformed JSON frame
  const badJson = Buffer.from("{not-valid-json", "utf8");
  const badFrame = Buffer.alloc(4 + badJson.length);
  badFrame.writeUInt32BE(badJson.length, 0);
  badJson.copy(badFrame, 4);
  results.malformedJson = codeOf(
    (await sendOneRawFrame(sockPath, badFrame)).response
  );

  // 11. Oversized 4-byte frame header (> 64 KiB) rejected BEFORE payload bytes
  const oversizedHeader = Buffer.alloc(4);
  oversizedHeader.writeUInt32BE(MAX_IPC_FRAME_BYTES + 4096, 0);
  const overRes = await sendOneRawFrame(sockPath, oversizedHeader);
  results.oversizedHeader = codeOf(overRes.response);

  // 12. Partial 2-byte frame followed by abrupt disconnect -> browser stays alive
  await new Promise<void>(resolve => {
    const s = net.createConnection({ path: sockPath });
    s.on("connect", () => {
      s.write(Buffer.from([0x00, 0x00]));
      setTimeout(() => {
        s.destroy();
        resolve();
      }, 40);
    });
    s.on("error", () => resolve());
  });
  const afterPartial = await sendRpc(sockPath, {
    v: IPC_PROTOCOL_VERSION,
    id: "neg-12-health",
    op: "connection.ping",
    auth: {
      agentId: valid.agentId,
      credential: valid.credential,
      instanceId: valid.instanceId,
      nonce: crypto.randomBytes(16).toString("hex"),
      timestamp: Date.now(),
    },
  });
  results.healthyAfterPartialDisconnect = Boolean(afterPartial?.ok === true);

  // 13. Capability escalation in pair.request
  results.pairCapabilityEscalation = codeOf(
    await sendRpc(sockPath, {
      v: IPC_PROTOCOL_VERSION,
      id: "neg-13",
      op: "pair.request",
      clientLabel: "Escalation Probe",
      requestedCapabilities: ["tab_list"],
    })
  );

  // 14. Unsupported IPC protocol version
  results.unsupportedProtocolVersion = codeOf(
    await sendRpc(sockPath, {
      v: 99,
      id: "neg-14",
      op: "connection.status",
    })
  );

  rl.close();
  console.log(JSON.stringify(results, null, 2));
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
