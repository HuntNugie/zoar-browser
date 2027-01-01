/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Native Windows named-pipe local IPC transport adapter (M6-02).
 *
 * Architecture & security invariants:
 * - Spawns the bundled native `zoar-mcp-pipe.exe serve` companion via Gecko
 *   `Subprocess.call` over private inherited stdin/stdout pipes.
 * - `zoar-mcp-pipe.exe` enforces a protected DACL (current interactive logon
 *   SID only, zero FILE_CREATE_PIPE_INSTANCE / WRITE_DAC / WRITE_OWNER),
 *   PIPE_REJECT_REMOTE_CLIENTS, FILE_FLAG_FIRST_PIPE_INSTANCE, and per-client
 *   ImpersonateNamedPipeClient token/session/elevation verification.
 * - Lifetime is strictly bound to the Zoar parent process: closing stdin or
 *   calling `stop()` / Emergency Stop immediately shuts down all pipes and
 *   terminates the helper cleanly with zero orphan listeners.
 * - Writes non-secret `<profile>\zoar-mcp\endpoint.json` atomically containing
 *   only transport metadata (pipeName, pipePid, pipeCreatedHigh/Low,
 *   instanceId, profileHash, pid) — NEVER secrets or credentials.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import {
  IpcFrameDecoder,
  IPC_PROTOCOL_VERSION,
  MAX_IPC_FRAME_BYTES,
  encodeIpcFrame,
} from "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs";
import {
  installedWindowsPipeHelperPath,
  isWindowsPlatform,
  verifyWindowsNonSymlinkPath,
} from "moz-src:///browser/components/zoar/mcp/WindowsPathSafety.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
});

const HELPER_START_TIMEOUT_MS = 10_000;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function makeLocalFile(pathStr) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(pathStr);
  return file;
}

function safeUnlinkWindowsLeafSync(pathStr) {
  if (!pathStr) {
    return false;
  }
  try {
    const f = makeLocalFile(pathStr);
    if (f.exists() && !f.isSymlink() && f.isFile()) {
      f.remove(false);
      return true;
    }
  } catch {
    // Ignore races during cleanup.
  }
  return false;
}

/**
 * Startup stale cleanup for Windows `<profile>\zoar-mcp` descriptor files.
 * Never enables the bridge or recovers credentials.
 */
export async function cleanupStaleWindowsRuntimeFiles(profileDir) {
  const report = {
    checked: false,
    cleanedEndpoint: false,
    cleanedChallenge: false,
    skippedReason: null,
  };
  if (!isWindowsPlatform()) {
    report.skippedReason = "not_windows";
    return report;
  }
  const profCheck = verifyWindowsNonSymlinkPath(profileDir, {
    expectedType: "dir",
  });
  if (!profCheck.ok) {
    report.skippedReason = `unsafe_profile_dir:${profCheck.reason}`;
    return report;
  }
  const endpointDir = PathUtils.join(profCheck.path, "zoar-mcp");
  const dirCheck = verifyWindowsNonSymlinkPath(endpointDir, {
    expectedType: "dir",
  });
  if (!dirCheck.ok) {
    report.skippedReason = `no_or_unsafe_endpoint_dir:${dirCheck.reason}`;
    return report;
  }
  report.checked = true;
  report.cleanedEndpoint = safeUnlinkWindowsLeafSync(
    PathUtils.join(endpointDir, "endpoint.json")
  );
  report.cleanedChallenge = safeUnlinkWindowsLeafSync(
    PathUtils.join(endpointDir, "pairing-challenge.json")
  );
  try {
    const children = await IOUtils.getChildren(endpointDir);
    for (const child of children) {
      const name = PathUtils.filename(child);
      if (name.startsWith("endpoint.tmp") || name.startsWith("challenge.tmp")) {
        safeUnlinkWindowsLeafSync(child);
      }
    }
  } catch {
    // Ignore enumeration races.
  }
  return report;
}

class PipeMultiplexConnection {
  #connectionId;
  #sendToHelper;
  #closeInHelper;
  #closed = false;

  constructor({ connectionId, sendToHelper, closeInHelper }) {
    this.#connectionId = connectionId;
    this.#sendToHelper = sendToHelper;
    this.#closeInHelper = closeInHelper;
  }

  get connectionId() {
    return this.#connectionId;
  }

  get closed() {
    return this.#closed;
  }

  send(payload) {
    if (this.#closed) {
      return false;
    }
    try {
      this.#sendToHelper({
        type: "conn.send",
        connectionId: this.#connectionId,
        payload,
      });
      return true;
    } catch {
      return false;
    }
  }

  markClosedFromHelper() {
    this.#closed = true;
  }

  close() {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    try {
      this.#closeInHelper(this.#connectionId);
    } catch {
      // Ignore close races.
    }
  }
}

/**
 * Windows native named-pipe transport adapter backed by `zoar-mcp-pipe.exe serve`.
 */
export class WindowsPipeTransport {
  #instanceId;
  #profileHash;
  #profileDir;
  #helperPath;
  #onAccept;
  #onMessage;
  #onDisconnect;
  #proc = null;
  #running = false;
  #pipeDescriptor = null;
  #endpointFilePath = null;
  #connections = new Map();
  #decoder = new IpcFrameDecoder(MAX_IPC_FRAME_BYTES);
  #writeChain = Promise.resolve();

  constructor({
    instanceId,
    profileHash,
    profileDir = PathUtils.profileDir,
    helperPath = null,
    onAccept,
    onMessage,
    onDisconnect,
  }) {
    this.#instanceId = instanceId;
    this.#profileHash = profileHash;
    this.#profileDir = profileDir;
    this.#helperPath = helperPath;
    this.#onAccept = onAccept;
    this.#onMessage = onMessage;
    this.#onDisconnect = onDisconnect;
  }

  get running() {
    return this.#running;
  }

  getDescriptor() {
    if (!this.#running || !this.#pipeDescriptor) {
      return null;
    }
    return Object.freeze({
      protocolVersion: IPC_PROTOCOL_VERSION,
      transport: "win32-named-pipe",
      pipeName: this.#pipeDescriptor.pipeName,
      pipePid: this.#pipeDescriptor.pipePid,
      pipeCreatedHigh: this.#pipeDescriptor.pipeCreatedHigh,
      pipeCreatedLow: this.#pipeDescriptor.pipeCreatedLow,
      endpointPath: this.#endpointFilePath,
      instanceId: this.#instanceId,
      profileHash: this.#profileHash,
      pid: Services.appinfo.processID,
    });
  }

  #enqueueHelperControl(controlObj) {
    if (!this.#proc || !this.#running) {
      return;
    }
    const frame = encodeIpcFrame(controlObj);
    const proc = this.#proc;
    this.#writeChain = this.#writeChain
      .then(() => proc.stdin.write(frame.buffer.slice(frame.byteOffset, frame.byteOffset + frame.byteLength)))
      .catch(() => {
        // Broken pipe handled by read loop teardown.
      });
  }

  async #ensureWindowsEndpointDir(profileDir) {
    const profCheck = verifyWindowsNonSymlinkPath(profileDir, {
      expectedType: "dir",
    });
    if (!profCheck.ok) {
      throw new Error(`Unsafe Windows profile directory (${profCheck.reason}).`);
    }
    const endpointDir = PathUtils.join(profCheck.path, "zoar-mcp");
    if (!(await IOUtils.exists(endpointDir))) {
      await IOUtils.makeDirectory(endpointDir, { createAncestors: false });
    }
    const dirCheck = verifyWindowsNonSymlinkPath(endpointDir, {
      expectedType: "dir",
    });
    if (!dirCheck.ok) {
      throw new Error(`Unsafe Windows endpoint directory (${dirCheck.reason}).`);
    }
    return dirCheck.path;
  }

  async start() {
    if (this.#running) {
      return this.getDescriptor();
    }
    if (!isWindowsPlatform()) {
      throw new Error("WindowsPipeTransport requires Windows (WINNT).");
    }

    const helperExe = this.#helperPath || installedWindowsPipeHelperPath();
    if (!helperExe) {
      throw new Error("Bundled zoar-mcp-pipe.exe companion helper not found.");
    }
    const helperCheck = verifyWindowsNonSymlinkPath(helperExe, {
      expectedType: "file",
    });
    if (!helperCheck.ok) {
      throw new Error(`Refusing unsafe Windows pipe helper (${helperCheck.reason}).`);
    }

    // Run native Windows owner/reparse-point verification on the profile dir first.
    let endpointDir = null;
    let endpointFile = null;
    if (this.#profileDir) {
      const checkProc = await lazy.Subprocess.call({
        command: helperCheck.path,
        arguments: ["check-profile", "--path", this.#profileDir],
        stdout: "pipe",
        stderr: "pipe",
      });
      let outText = "";
      while (true) {
        const piece = await checkProc.stdout.readString();
        if (!piece) {
          break;
        }
        outText += piece;
        if (outText.length > 4096) {
          break;
        }
      }
      const { exitCode } = await checkProc.wait();
      let parsedCheck = null;
      try {
        parsedCheck = JSON.parse(outText.trim());
      } catch {
        parsedCheck = null;
      }
      if (exitCode !== 0 || !parsedCheck?.ok) {
        throw new Error(
          `Native Windows profile verification failed (${parsedCheck?.reason || "check_failed"}).`
        );
      }

      endpointDir = await this.#ensureWindowsEndpointDir(this.#profileDir);
      endpointFile = PathUtils.join(endpointDir, "endpoint.json");
      if (await IOUtils.exists(endpointFile)) {
        const epCheck = verifyWindowsNonSymlinkPath(endpointFile, {
          expectedType: "file",
        });
        if (!epCheck.ok) {
          throw new Error(
            `Refusing to overwrite unsafe Windows endpoint.json (${epCheck.reason}).`
          );
        }
      }
    }

    const proc = await lazy.Subprocess.call({
      command: helperCheck.path,
      arguments: ["serve"],
      stdout: "pipe",
      stderr: "pipe",
    });
    this.#proc = proc;
    this.#decoder.reset();

    // Wait for initial `ready` frame carrying the hardened pipe descriptor.
    let readyMsg = null;
    try {
      readyMsg = await this.#readFirstReadyMessage(proc);
    } catch (err) {
      this.stop();
      throw err;
    }

    this.#pipeDescriptor = {
      pipeName: readyMsg.pipeName,
      pipePid: readyMsg.pipePid,
      pipeCreatedHigh: readyMsg.pipeCreatedHigh,
      pipeCreatedLow: readyMsg.pipeCreatedLow,
    };
    this.#running = true;

    // Write non-secret discovery descriptor atomically.
    if (endpointDir && endpointFile) {
      let tmpPath = null;
      try {
        tmpPath = await IOUtils.createUniqueFile(endpointDir, "endpoint.tmp");
        const descriptor = {
          protocolVersion: IPC_PROTOCOL_VERSION,
          transport: "win32-named-pipe",
          pipeName: this.#pipeDescriptor.pipeName,
          pipePid: this.#pipeDescriptor.pipePid,
          pipeCreatedHigh: this.#pipeDescriptor.pipeCreatedHigh,
          pipeCreatedLow: this.#pipeDescriptor.pipeCreatedLow,
          instanceId: this.#instanceId,
          profileHash: this.#profileHash,
          pid: Services.appinfo.processID,
        };
        await IOUtils.writeUTF8(
          tmpPath,
          JSON.stringify(descriptor, null, 2) + "\n"
        );
        const preMove = makeLocalFile(endpointFile);
        if (preMove.exists() && preMove.isSymlink()) {
          throw new Error("Refusing atomic rename over symlinked endpoint.json.");
        }
        await IOUtils.move(tmpPath, endpointFile);
        tmpPath = null;
        this.#endpointFilePath = endpointFile;
      } catch (err) {
        if (tmpPath) {
          safeUnlinkWindowsLeafSync(tmpPath);
        }
        this.stop();
        throw err;
      }
    }

    void this.#pumpHelperStdout(proc);
    return this.getDescriptor();
  }

  async #readFirstReadyMessage(proc) {
    let timerId = null;
    const timeoutPromise = new Promise((_resolve, reject) => {
      timerId = setTimeout(
        () => reject(new Error("Timed out waiting for Windows named-pipe helper ready frame.")),
        HELPER_START_TIMEOUT_MS
      );
    });

    const readReady = (async () => {
      while (true) {
        const buf = await proc.stdout.read();
        if (!buf || buf.byteLength === 0) {
          throw new Error("Windows named-pipe helper exited before becoming ready.");
        }
        const messages = this.#decoder.push(new Uint8Array(buf));
        for (const msg of messages) {
          if (
            msg &&
            msg.type === "ready" &&
            typeof msg.pipeName === "string" &&
            typeof msg.pipePid === "number" &&
            typeof msg.pipeCreatedHigh === "number" &&
            typeof msg.pipeCreatedLow === "number"
          ) {
            return msg;
          }
        }
      }
    })();

    try {
      return await Promise.race([readReady, timeoutPromise]);
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }
  }

  async #pumpHelperStdout(proc) {
    try {
      while (this.#running && this.#proc === proc) {
        const buf = await proc.stdout.read();
        if (!buf || buf.byteLength === 0) {
          break;
        }
        const messages = this.#decoder.push(new Uint8Array(buf));
        for (const msg of messages) {
          if (!this.#running) {
            break;
          }
          this.#handleHelperControl(msg);
        }
      }
    } catch {
      // Helper exited or emitted invalid frame — fail closed and tear down.
    } finally {
      if (this.#proc === proc) {
        this.stop();
      }
    }
  }

  #handleHelperControl(msg) {
    if (!msg || typeof msg !== "object") {
      return;
    }
    const connId = typeof msg.connectionId === "string" ? msg.connectionId : "";
    if (!connId) {
      return;
    }

    if (msg.type === "conn.open") {
      const conn = new PipeMultiplexConnection({
        connectionId: connId,
        sendToHelper: ctrl => this.#enqueueHelperControl(ctrl),
        closeInHelper: id => {
          this.#connections.delete(id);
          this.#enqueueHelperControl({ type: "conn.close", connectionId: id });
          this.#onDisconnect(id);
        },
      });
      this.#connections.set(connId, conn);
      const accepted = this.#onAccept(conn);
      if (!accepted) {
        conn.send({
          v: IPC_PROTOCOL_VERSION,
          id: null,
          ok: false,
          error: {
            code: "BUSY",
            message: "Maximum concurrent IPC connections exceeded.",
          },
        });
        conn.close();
      }
      return;
    }

    if (msg.type === "conn.frame") {
      const conn = this.#connections.get(connId);
      if (!conn || conn.closed) {
        return;
      }
      let payload = msg.payload;
      if (typeof payload === "string") {
        try {
          payload = JSON.parse(payload);
        } catch {
          conn.close();
          return;
        }
      }
      try {
        this.#onMessage(conn, payload);
      } catch {
        // Structured errors are returned by gateway.
      }
      return;
    }

    if (msg.type === "conn.close") {
      const conn = this.#connections.get(connId);
      if (conn) {
        this.#connections.delete(connId);
        conn.markClosedFromHelper();
        this.#onDisconnect(connId);
      }
    }
  }

  stop() {
    if (!this.#running && !this.#proc) {
      return;
    }
    this.#running = false;
    const conns = [...this.#connections.values()];
    this.#connections.clear();
    for (const conn of conns) {
      conn.markClosedFromHelper();
      try {
        this.#onDisconnect(conn.connectionId);
      } catch {
        // Ignore teardown listener errors.
      }
    }
    const proc = this.#proc;
    this.#proc = null;
    this.#pipeDescriptor = null;
    this.#decoder.reset();
    if (proc) {
      try {
        void proc.stdin.close();
      } catch {
        // Ignore.
      }
      try {
        void proc.kill(500);
      } catch {
        // Ignore.
      }
    }
    safeUnlinkWindowsLeafSync(this.#endpointFilePath);
    this.#endpointFilePath = null;
    void utf8Decoder;
  }
}
