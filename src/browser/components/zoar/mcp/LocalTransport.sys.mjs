/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Local IPC transport abstraction + Linux/POSIX Unix Domain Socket transport
 * using pinned Firefox ESR 153.9.0 nsIServerSocket.initWithFilename (SEC-B3 / SEC-B4).
 *
 * Security & lifecycle invariants:
 * - Zero TCP/IP network listener — Unix domain socket only (0o600 socket inside
 *   an exclusively created 0o700 non-symlink directory, guaranteed sun_path <= 96 bytes).
 * - Producer validates owner UID, restrictive mode, non-symlink ancestors, and
 *   refuses to chmod/chown foreign files or follow symlinks.
 * - Non-secret endpoint descriptor (<profile>/zoar-mcp/endpoint.json, 0o600)
 *   written via exclusive temp file + atomic move; contains ONLY transport metadata
 *   (protocolVersion, transport, socketPath, instanceId, profileHash, pid) — NEVER secrets.
 * - Pre-allocation bounded frame decoding via IpcFrameDecoder (MAX 64 KiB).
 * - Startup stale cleanup (`cleanupStaleRuntimeFiles`) validates ownership, confinement,
 *   and socket liveness via nsISocketTransportService before unlinking dead crash artifacts.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import {
  IpcFrameDecoder,
  IpcFrameError,
  IPC_PROTOCOL_VERSION,
  MAX_IPC_FRAME_BYTES,
  encodeIpcFrame,
} from "moz-src:///browser/components/zoar/mcp/IpcFraming.sys.mjs";
import { randomHex } from "moz-src:///browser/components/zoar/mcp/CredentialService.sys.mjs";
import {
  MANAGED_SOCKET_BASENAME,
  MAX_UNIX_SOCKET_PATH_BYTES,
  getPosixPlatformSupport,
  getSafeRuntimeRoots,
  posixLstat,
  validateConfinedSocketPath,
  verifyNoSymlinkAncestors,
  verifyOwnedNonSymlink,
} from "moz-src:///browser/components/zoar/mcp/PosixPathSafety.sys.mjs";

const MAX_READ_CHUNK_BYTES = 16_384;
const MAX_STALE_DESCRIPTOR_BYTES = 4096;
const LIVENESS_PROBE_TIMEOUT_MS = 250;
const utf8Encoder = new TextEncoder();

function makeLocalFile(pathStr) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(pathStr);
  return file;
}

/**
 * Safely unlinks a single non-symlink managed file or empty managed directory
 * (NEVER recursive, NEVER follows symlinks, NEVER touches foreign UID).
 */
function safeUnlinkOwnedLeafSync(pathStr, expectedType) {
  if (!pathStr) {
    return false;
  }
  try {
    const check = verifyOwnedNonSymlink(pathStr, {
      expectedType,
      requireRestrictiveMode: false,
    });
    if (!check.ok) {
      return false;
    }
    const f = makeLocalFile(pathStr);
    if (f.exists() && !f.isSymlink()) {
      f.remove(false);
      return true;
    }
  } catch {
    // Ignore races during teardown or non-empty dir rmdir.
  }
  return false;
}

/**
 * Ensures <profileDir>/zoar-mcp exists as a private 0o700 non-symlink directory
 * owned by the current UID. Never auto-chmods or follows symlinks.
 */
async function ensureOwnedEndpointDir(profileDir) {
  const normProfile = PathUtils.normalize(profileDir);
  const profCheck = verifyOwnedNonSymlink(normProfile, {
    expectedType: "dir",
    requireRestrictiveMode: false,
  });
  if (!profCheck.ok || !verifyNoSymlinkAncestors(normProfile, "/").ok) {
    throw new Error(`Unsafe profile directory: ${profCheck.reason || "ancestor_symlink"}`);
  }

  const endpointDir = PathUtils.join(normProfile, "zoar-mcp");
  const st = posixLstat(endpointDir);
  if (!st.exists) {
    await IOUtils.makeDirectory(endpointDir, {
      createAncestors: false,
      permissions: 0o700,
    });
  }
  const dirCheck = verifyOwnedNonSymlink(endpointDir, {
    expectedType: "dir",
    requireRestrictiveMode: true,
  });
  if (!dirCheck.ok) {
    throw new Error(
      `Refusing unsafe endpoint directory (${dirCheck.reason}): ${endpointDir}`
    );
  }
  return endpointDir;
}

/**
 * Atomically creates a fresh 0o700 `zm-*` runtime directory inside a verified
 * shared runtime root (/run/user/<uid> or sticky /tmp) with sun_path <= 96 bytes.
 */
async function createManagedRuntimeDir(shortId) {
  const roots = getSafeRuntimeRoots({ includeLegacyXdg: false });
  for (const rootDir of roots) {
    const sampleSock = PathUtils.join(
      rootDir,
      `zm-${shortId}-99`,
      MANAGED_SOCKET_BASENAME
    );
    if (utf8Encoder.encode(sampleSock).byteLength > MAX_UNIX_SOCKET_PATH_BYTES) {
      continue;
    }
    const createdDir = await IOUtils.createUniqueDirectory(
      rootDir,
      `zm-${shortId}`,
      0o700
    );
    const dirCheck = verifyOwnedNonSymlink(createdDir, {
      expectedType: "dir",
      requireRestrictiveMode: true,
    });
    const sockPath = PathUtils.join(createdDir, MANAGED_SOCKET_BASENAME);
    const confined = validateConfinedSocketPath(sockPath);
    if (!dirCheck.ok || !confined.ok) {
      safeUnlinkOwnedLeafSync(createdDir, "dir");
      throw new Error(
        `Created runtime directory failed safety validation (${dirCheck.reason || confined.reason}).`
      );
    }
    return { dirPath: createdDir, sockPath };
  }
  throw new Error(
    "Unable to allocate safe managed Unix socket directory within sun_path limit."
  );
}

/**
 * Probes whether a Unix domain socket is actively listening (owned by a live
 * process). Returns true if live, false if dead (ECONNREFUSED / ENOENT / closed).
 */
export async function probeUnixSocketAlive(socketPath) {
  const sts = Cc["@mozilla.org/network/socket-transport-service;1"].getService(
    Ci.nsISocketTransportService
  );
  const sockFile = makeLocalFile(socketPath);
  if (!sockFile.exists()) {
    return false;
  }
  return await new Promise(resolve => {
    let settled = false;
    let transport = null;
    let inStream = null;
    const finish = alive => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      try {
        inStream?.close();
      } catch {
        // Ignore.
      }
      try {
        transport?.close(Cr.NS_OK);
      } catch {
        // Ignore.
      }
      resolve(alive);
    };
    const timer = setTimeout(() => finish(false), LIVENESS_PROBE_TIMEOUT_MS);

    try {
      transport = sts.createUnixDomainTransport(sockFile);
      transport.setEventSink(
        {
          onTransportStatus(_t, status) {
            if (status === Ci.nsISocketTransport.STATUS_CONNECTED_TO) {
              finish(true);
            }
          },
        },
        Services.tm.currentThread
      );
      inStream = transport
        .openInputStream(0, 0, 0)
        .QueryInterface(Ci.nsIAsyncInputStream);
      inStream.asyncWait(
        {
          onInputStreamReady(stream) {
            try {
              stream.available();
              finish(true);
            } catch {
              finish(false);
            }
          },
        },
        0,
        0,
        Services.tm.currentThread
      );
    } catch {
      finish(false);
    }
  });
}

/**
 * Startup crash-recovery sweep (SEC-B4): safely removes stale `<profile>/zoar-mcp/endpoint.json`
 * and dead managed `zm-<id>/ipc.sock` left behind by an abrupt SIGKILL crash of THIS profile.
 *
 * Safety invariants:
 * - Never enables the bridge or recovers credentials.
 * - Validates ownership, non-symlink status, and strict path confinement BEFORE touching anything.
 * - Probes socket liveness; NEVER unlinks a socket owned by a still-running instance!
 * - Never follows symlinks or deletes arbitrary files outside managed paths.
 */
export async function cleanupStaleRuntimeFiles(profileDir) {
  const report = {
    checked: false,
    cleanedEndpoint: false,
    cleanedSocket: false,
    cleanedSocketDir: false,
    skippedReason: null,
  };
  const platformSupport = getPosixPlatformSupport();
  if (!platformSupport.supported) {
    report.skippedReason = `unsupported_platform_abi:${platformSupport.reason}`;
    return report;
  }
  if (!profileDir || typeof profileDir !== "string" || !profileDir.startsWith("/")) {
    report.skippedReason = "invalid_profile_dir";
    return report;
  }

  const normProfile = PathUtils.normalize(profileDir);
  if (!verifyNoSymlinkAncestors(normProfile, "/").ok) {
    report.skippedReason = "unsafe_profile_ancestors";
    return report;
  }

  const endpointDir = PathUtils.join(normProfile, "zoar-mcp");
  const epDirStat = posixLstat(endpointDir);
  if (!epDirStat.exists) {
    report.skippedReason = "no_endpoint_dir";
    return report;
  }
  const epDirCheck = verifyOwnedNonSymlink(endpointDir, {
    expectedType: "dir",
    requireRestrictiveMode: true,
  });
  if (!epDirCheck.ok) {
    report.skippedReason = `unsafe_endpoint_dir:${epDirCheck.reason}`;
    return report;
  }

  report.checked = true;

  // Sweep any leftover non-symlink owned temp files or stale pairing challenge inside zoar-mcp/.
  try {
    const children = await IOUtils.getChildren(endpointDir);
    for (const child of children) {
      const name = PathUtils.filename(child);
      if (
        name.startsWith("endpoint.tmp") ||
        name === "endpoint.json.tmp" ||
        name === "pairing-challenge.json" ||
        name.startsWith("challenge.tmp")
      ) {
        safeUnlinkOwnedLeafSync(child, "file");
      }
    }
  } catch {
    // Ignore enumeration races.
  }

  const endpointFile = PathUtils.join(endpointDir, "endpoint.json");
  const epCheck = verifyOwnedNonSymlink(endpointFile, {
    expectedType: "file",
    requireRestrictiveMode: true,
  });
  if (!epCheck.ok) {
    report.skippedReason = `endpoint_skipped:${epCheck.reason}`;
    return report;
  }

  // Read & parse stale descriptor safely (bounded size).
  let parsed = null;
  try {
    const info = await IOUtils.stat(endpointFile);
    if (info.size <= 0 || info.size > MAX_STALE_DESCRIPTOR_BYTES) {
      report.skippedReason = "invalid_descriptor_size";
      return report;
    }
    const raw = await IOUtils.readUTF8(endpointFile);
    parsed = JSON.parse(raw);
  } catch {
    // Malformed owned non-symlink descriptor inside our managed dir: remove descriptor only.
    report.cleanedEndpoint = safeUnlinkOwnedLeafSync(endpointFile, "file");
    report.skippedReason = "malformed_descriptor_cleaned";
    return report;
  }

  const sockPath = typeof parsed?.socketPath === "string" ? parsed.socketPath : null;
  if (!sockPath) {
    report.cleanedEndpoint = safeUnlinkOwnedLeafSync(endpointFile, "file");
    report.skippedReason = "missing_socket_path_cleaned";
    return report;
  }

  const confined = validateConfinedSocketPath(sockPath);
  if (!confined.ok) {
    // Refuse to touch arbitrary unconfined paths, and do not blindly follow them.
    report.skippedReason = `unconfined_socket_path:${confined.reason}`;
    return report;
  }

  const sockDirCheck = verifyOwnedNonSymlink(confined.socketDir, {
    expectedType: "dir",
    requireRestrictiveMode: true,
  });
  const sockStat = posixLstat(confined.socketPath);

  if (sockStat.exists) {
    const sockCheck = verifyOwnedNonSymlink(confined.socketPath, {
      expectedType: "socket",
      requireRestrictiveMode: true,
    });
    if (!sockDirCheck.ok || !sockCheck.ok) {
      report.skippedReason = `unsafe_socket_target:${!sockDirCheck.ok ? sockDirCheck.reason : sockCheck.reason}`;
      return report;
    }
    // CRITICAL: verify socket is NOT owned by a still-running live instance!
    const alive = await probeUnixSocketAlive(confined.socketPath);
    if (alive) {
      report.skippedReason = "live_instance_detected";
      return report;
    }
    report.cleanedSocket = safeUnlinkOwnedLeafSync(confined.socketPath, "socket");
  }

  if (sockDirCheck.ok) {
    report.cleanedSocketDir = safeUnlinkOwnedLeafSync(confined.socketDir, "dir");
  }
  report.cleanedEndpoint = safeUnlinkOwnedLeafSync(endpointFile, "file");
  return report;
}

/**
 * Per-connection async reader/writer wrapping a single accepted nsISocketTransport.
 */
class SocketConnection {
  #connectionId;
  #transport;
  #rawInput;
  #binInput;
  #rawOutput;
  #binOutput;
  #decoder;
  #onMessage;
  #onClose;
  #writeQueue = [];
  #writing = false;
  #closed = false;

  constructor({ connectionId, transport, onMessage, onClose }) {
    this.#connectionId = connectionId;
    this.#transport = transport;
    this.#onMessage = onMessage;
    this.#onClose = onClose;
    this.#decoder = new IpcFrameDecoder(MAX_IPC_FRAME_BYTES);

    this.#rawInput = transport
      .openInputStream(0, 0, 0)
      .QueryInterface(Ci.nsIAsyncInputStream);
    this.#binInput = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
      Ci.nsIBinaryInputStream
    );
    this.#binInput.setInputStream(this.#rawInput);

    this.#rawOutput = transport
      .openOutputStream(0, 0, 0)
      .QueryInterface(Ci.nsIAsyncOutputStream);
    this.#binOutput = Cc["@mozilla.org/binaryoutputstream;1"].createInstance(
      Ci.nsIBinaryOutputStream
    );
    this.#binOutput.setOutputStream(this.#rawOutput);

    this.#armRead();
  }

  get connectionId() {
    return this.#connectionId;
  }

  get closed() {
    return this.#closed;
  }

  #armRead() {
    if (this.#closed) {
      return;
    }
    try {
      this.#rawInput.asyncWait(
        {
          onInputStreamReady: () => this.#onReadable(),
        },
        0,
        0,
        Services.tm.currentThread
      );
    } catch {
      this.close();
    }
  }

  #onReadable() {
    if (this.#closed) {
      return;
    }
    let avail = 0;
    try {
      avail = this.#rawInput.available();
    } catch {
      this.close();
      return;
    }
    if (avail <= 0) {
      this.close();
      return;
    }

    const toRead = Math.min(avail, MAX_READ_CHUNK_BYTES);
    const bytes = new Uint8Array(toRead);
    try {
      this.#binInput.readArrayBuffer(toRead, bytes.buffer);
    } catch {
      this.close();
      return;
    }

    let messages;
    try {
      messages = this.#decoder.push(bytes);
    } catch (err) {
      if (err instanceof IpcFrameError) {
        this.send({
          v: IPC_PROTOCOL_VERSION,
          id: null,
          ok: false,
          error: {
            code: err.code,
            message: err.message,
          },
        });
      }
      this.close();
      return;
    }

    for (const msg of messages) {
      if (this.#closed) {
        return;
      }
      try {
        this.#onMessage(this, msg);
      } catch {
        // Handler errors are converted into structured IPC errors inside gateway.
      }
    }

    if (!this.#closed) {
      this.#armRead();
    }
  }

  send(payload) {
    if (this.#closed) {
      return false;
    }
    let frame;
    try {
      frame = encodeIpcFrame(payload);
    } catch {
      return false;
    }
    this.#writeQueue.push({ bytes: frame, offset: 0 });
    if (!this.#writing) {
      this.#flushWrites();
    }
    return true;
  }

  #flushWrites() {
    if (this.#closed || !this.#writeQueue.length) {
      this.#writing = false;
      return;
    }
    this.#writing = true;
    while (this.#writeQueue.length && !this.#closed) {
      const head = this.#writeQueue[0];
      const remaining = head.bytes.subarray(head.offset);
      try {
        this.#binOutput.writeByteArray(remaining);
        this.#writeQueue.shift();
      } catch (err) {
        if (err?.result === Cr.NS_BASE_STREAM_WOULD_BLOCK) {
          this.#rawOutput.asyncWait(
            {
              onOutputStreamReady: () => this.#flushWrites(),
            },
            0,
            0,
            Services.tm.currentThread
          );
          return;
        }
        this.close();
        return;
      }
    }
    this.#writing = false;
  }

  close() {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#writeQueue = [];
    this.#decoder.reset();
    try {
      this.#binInput.close();
    } catch {
      // Ignore close errors.
    }
    try {
      this.#rawInput.close();
    } catch {
      // Ignore close errors.
    }
    try {
      this.#binOutput.close();
    } catch {
      // Ignore close errors.
    }
    try {
      this.#rawOutput.close();
    } catch {
      // Ignore close errors.
    }
    try {
      this.#transport.close(Cr.NS_OK);
    } catch {
      // Ignore close errors.
    }
    this.#onClose(this.#connectionId);
  }
}

/**
 * Linux/POSIX Unix Domain Socket local IPC transport.
 */
export class UnixSocketTransport {
  #instanceId;
  #profileHash;
  #profileDir;
  #onAccept;
  #onMessage;
  #onDisconnect;
  #serverSocket = null;
  #socketDirPath = null;
  #socketPath = null;
  #endpointDirPath = null;
  #endpointFilePath = null;
  #running = false;
  #connections = new Map();

  constructor({
    instanceId,
    profileHash,
    profileDir = PathUtils.profileDir,
    onAccept,
    onMessage,
    onDisconnect,
  }) {
    this.#instanceId = instanceId;
    this.#profileHash = profileHash;
    this.#profileDir = profileDir;
    this.#onAccept = onAccept;
    this.#onMessage = onMessage;
    this.#onDisconnect = onDisconnect;
  }

  get running() {
    return this.#running;
  }

  getDescriptor() {
    if (!this.#running || !this.#socketPath) {
      return null;
    }
    return Object.freeze({
      protocolVersion: IPC_PROTOCOL_VERSION,
      transport: "unix",
      socketPath: this.#socketPath,
      endpointPath: this.#endpointFilePath,
      instanceId: this.#instanceId,
      profileHash: this.#profileHash,
      pid: Services.appinfo.processID,
    });
  }

  async start() {
    if (this.#running) {
      return this.getDescriptor();
    }

    // Validate managed endpoint directory BEFORE binding any socket.
    let endpointDir = null;
    let endpointFile = null;
    if (this.#profileDir) {
      endpointDir = await ensureOwnedEndpointDir(this.#profileDir);
      endpointFile = PathUtils.join(endpointDir, "endpoint.json");
      const existingEp = posixLstat(endpointFile);
      if (existingEp.exists) {
        const epCheck = verifyOwnedNonSymlink(endpointFile, {
          expectedType: "file",
          requireRestrictiveMode: true,
        });
        if (!epCheck.ok) {
          throw new Error(
            `Refusing to overwrite unsafe pre-existing endpoint.json (${epCheck.reason}).`
          );
        }
      }
      const existingLegacyTmp = posixLstat(`${endpointFile}.tmp`);
      if (existingLegacyTmp.exists && existingLegacyTmp.isSymlink) {
        throw new Error("Refusing to operate with symlinked endpoint.json.tmp.");
      }
    }

    const shortId = `${this.#profileHash.slice(0, 6)}-${randomHex(4)}`;
    const { dirPath, sockPath } = await createManagedRuntimeDir(shortId);

    const sockFile = makeLocalFile(sockPath);
    const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(
      Ci.nsIServerSocket
    );
    try {
      server.initWithFilename(sockFile, 0o600, 16);
      const sockCheck = verifyOwnedNonSymlink(sockPath, {
        expectedType: "socket",
        requireRestrictiveMode: true,
      });
      if (!sockCheck.ok) {
        throw new Error(
          `Bound Unix socket failed ownership/mode verification (${sockCheck.reason}).`
        );
      }
    } catch (err) {
      try {
        server.close();
      } catch {
        // Ignore.
      }
      safeUnlinkOwnedLeafSync(sockPath, "socket");
      safeUnlinkOwnedLeafSync(dirPath, "dir");
      throw err;
    }

    this.#socketDirPath = dirPath;
    this.#socketPath = sockPath;
    this.#serverSocket = server;
    this.#running = true;

    const listener = {
      onSocketAccepted: (_serv, transport) => {
        if (!this.#running) {
          try {
            transport.close(Cr.NS_OK);
          } catch {
            // Ignore.
          }
          return;
        }
        const connectionId = `conn-${randomHex(8)}`;
        const conn = new SocketConnection({
          connectionId,
          transport,
          onMessage: (c, msg) => this.#onMessage(c, msg),
          onClose: id => {
            this.#connections.delete(id);
            this.#onDisconnect(id);
          },
        });
        this.#connections.set(connectionId, conn);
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
      },
      onStopListening: () => {
        // Handled cleanly via stop().
      },
    };
    server.asyncListen(listener);

    // Write non-secret discovery descriptor via exclusive temp file + atomic move.
    if (endpointDir && endpointFile) {
      let tmpPath = null;
      try {
        tmpPath = await IOUtils.createUniqueFile(
          endpointDir,
          "endpoint.tmp",
          0o600
        );
        const tmpCheck = verifyOwnedNonSymlink(tmpPath, {
          expectedType: "file",
          requireRestrictiveMode: true,
        });
        if (!tmpCheck.ok) {
          throw new Error(
            `Temporary endpoint descriptor failed safety check (${tmpCheck.reason}).`
          );
        }
        const descriptor = {
          protocolVersion: IPC_PROTOCOL_VERSION,
          transport: "unix",
          socketPath: this.#socketPath,
          instanceId: this.#instanceId,
          profileHash: this.#profileHash,
          pid: Services.appinfo.processID,
        };
        await IOUtils.writeUTF8(tmpPath, JSON.stringify(descriptor, null, 2) + "\n");
        await IOUtils.setPermissions(tmpPath, 0o600);
        // Re-verify target endpoint.json did not become a symlink right before move.
        const preMoveTarget = posixLstat(endpointFile);
        if (preMoveTarget.exists && preMoveTarget.isSymlink) {
          throw new Error("Refusing atomic rename over symlinked endpoint.json.");
        }
        await IOUtils.move(tmpPath, endpointFile);
        tmpPath = null;
        this.#endpointDirPath = endpointDir;
        this.#endpointFilePath = endpointFile;
      } catch (err) {
        if (tmpPath) {
          safeUnlinkOwnedLeafSync(tmpPath, "file");
        }
        this.stop();
        throw err;
      }
    }

    return this.getDescriptor();
  }

  stop() {
    if (!this.#running && !this.#serverSocket) {
      return;
    }
    this.#running = false;
    for (const conn of [...this.#connections.values()]) {
      conn.close();
    }
    this.#connections.clear();
    if (this.#serverSocket) {
      try {
        this.#serverSocket.close();
      } catch {
        // Ignore close errors.
      }
      this.#serverSocket = null;
    }
    // Non-recursive leaf cleanup strictly inside managed paths.
    safeUnlinkOwnedLeafSync(this.#socketPath, "socket");
    safeUnlinkOwnedLeafSync(this.#socketDirPath, "dir");
    safeUnlinkOwnedLeafSync(this.#endpointFilePath, "file");
    this.#socketPath = null;
    this.#socketDirPath = null;
    this.#endpointFilePath = null;
    this.#endpointDirPath = null;
  }
}
