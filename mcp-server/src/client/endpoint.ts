/**
 * Safe read-only loader & validator for Zoar's non-secret IPC endpoint descriptor
 * (<isolated-profile>/zoar-mcp/endpoint.json) and managed Unix domain socket (SEC-B3).
 *
 * Security invariants:
 * - Strictly read-only; never modifies permissions/ownership of foreign files or
 *   reads Firefox profile databases/prefs.
 * - Validates owner UID (matching process.getuid()), restrictive POSIX mode bits
 *   (mode & 0o077 === 0), exact file type, non-symlink status across leaf and
 *   relevant ancestors, and strict path confinement under $XDG_RUNTIME_DIR or /tmp
 *   (`zm-*` / `ipc.sock`).
 * - Rejects unexpected/secret fields in endpoint.json.
 * - Residual limitation documented explicitly: user-space lstat + read/connect
 *   retains an inherent POSIX TOCTOU window against a malicious same-UID process.
 */

import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ZoarMcpError } from "../errors/codes.js";
import { IPC_PROTOCOL_VERSION } from "./framing.js";

const MAX_DESCRIPTOR_BYTES = 4096;
const MAX_UNIX_SOCKET_PATH_BYTES = 96;
const MANAGED_RUNTIME_DIR_RE = /^zm-[0-9a-f]{6}-[0-9a-f]{8}(?:-\d+)?$/;
const MANAGED_SOCKET_BASENAME = "ipc.sock";

const EndpointDescriptorSchema = z.strictObject({
  protocolVersion: z.literal(IPC_PROTOCOL_VERSION),
  transport: z.literal("unix"),
  socketPath: z.string().min(1).max(MAX_UNIX_SOCKET_PATH_BYTES),
  instanceId: z.string().min(1).max(128),
  profileHash: z.string().min(1).max(128),
  pid: z.number().int().positive().optional(),
});

export type IpcEndpointDescriptor = z.infer<typeof EndpointDescriptorSchema>;

function currentUid(): number | null {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

function assertOwnedNonSymlink(
  targetPath: string,
  expectedType: "file" | "dir" | "socket",
  requireRestrictiveMode: boolean,
  missingCode: "BRIDGE_DISABLED" | "PERMISSION_DENIED"
): fs.Stats {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(targetPath);
  } catch {
    throw new ZoarMcpError(
      missingCode,
      expectedType === "socket"
        ? "Local MCP IPC socket is not active."
        : "Local MCP IPC endpoint descriptor not found (bridge disabled)."
    );
  }

  if (st.isSymbolicLink()) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Refusing symlink in local MCP IPC path."
    );
  }
  if (expectedType === "dir" && !st.isDirectory()) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Expected directory in local MCP IPC path."
    );
  }
  if (expectedType === "file" && !st.isFile()) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Refusing non-regular file for local MCP IPC endpoint descriptor."
    );
  }
  if (expectedType === "socket" && !st.isSocket()) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Target IPC path is not a valid local Unix domain socket."
    );
  }

  if (process.platform !== "win32") {
    const uid = currentUid();
    if (uid !== null && st.uid !== uid) {
      throw new ZoarMcpError(
        "PERMISSION_DENIED",
        "Local MCP IPC path is not owned by the current OS user."
      );
    }
    if (requireRestrictiveMode && (st.mode & 0o077) !== 0) {
      throw new ZoarMcpError(
        "PERMISSION_DENIED",
        "Local MCP IPC path permissions are overly permissive."
      );
    }
  }

  return st;
}

function assertNoSymlinkAncestors(targetPath: string): void {
  let cur = path.posix.normalize(targetPath);
  let guard = 0;
  while (cur && guard < 64) {
    guard += 1;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch {
      break;
    }
    if (st.isSymbolicLink()) {
      throw new ZoarMcpError(
        "PERMISSION_DENIED",
        "Refusing symlinked ancestor directory in local MCP IPC path."
      );
    }
    const parent = path.posix.dirname(cur);
    if (parent === cur || cur === "/") {
      break;
    }
    cur = parent;
  }
}

function getAllowedRuntimeRoots(): string[] {
  const roots: string[] = [];
  const xdg = process.env.XDG_RUNTIME_DIR?.trim();
  if (xdg && xdg.startsWith("/")) {
    const normXdg = path.posix.normalize(xdg);
    try {
      const st = fs.lstatSync(normXdg);
      const uid = currentUid();
      if (
        !st.isSymbolicLink() &&
        st.isDirectory() &&
        (uid === null || st.uid === uid) &&
        (process.platform === "win32" || (st.mode & 0o077) === 0)
      ) {
        roots.push(normXdg);
      }
    } catch {
      // Ignore unavailable XDG_RUNTIME_DIR.
    }
  }
  try {
    const tmpStat = fs.lstatSync("/tmp");
    const uid = currentUid();
    const isSticky = (tmpStat.mode & 0o1000) !== 0;
    if (
      !tmpStat.isSymbolicLink() &&
      tmpStat.isDirectory() &&
      (isSticky || (uid !== null && tmpStat.uid === uid))
    ) {
      roots.push("/tmp");
    }
  } catch {
    // Ignore if /tmp unavailable.
  }
  return roots;
}

/**
 * Validates that a local Unix domain socket path is strictly confined inside a
 * verified managed `zm-*` runtime directory (`0o700`, owner UID, non-symlink)
 * under $XDG_RUNTIME_DIR or sticky /tmp, with basename `ipc.sock` (`0o600`, owner UID).
 */
export function validateManagedSocketPath(socketPath: string): string {
  if (
    !socketPath ||
    !socketPath.startsWith("/") ||
    socketPath.includes("\0") ||
    socketPath.includes("..")
  ) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Local MCP IPC socket path failed confinement validation."
    );
  }
  if (Buffer.byteLength(socketPath, "utf8") > MAX_UNIX_SOCKET_PATH_BYTES) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Local MCP IPC socket path exceeds safe sun_path limit."
    );
  }
  const normalized = path.posix.normalize(socketPath);
  if (normalized !== socketPath) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Local MCP IPC socket path must be canonical."
    );
  }
  if (path.posix.basename(normalized) !== MANAGED_SOCKET_BASENAME) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Unexpected local MCP IPC socket filename."
    );
  }

  const socketDir = path.posix.dirname(normalized);
  const socketDirName = path.posix.basename(socketDir);
  if (!MANAGED_RUNTIME_DIR_RE.test(socketDirName)) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Local MCP IPC socket directory is not a managed Zoar runtime directory."
    );
  }

  const runtimeRoot = path.posix.dirname(socketDir);
  const allowedRoots = getAllowedRuntimeRoots();
  if (!allowedRoots.includes(runtimeRoot)) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Local MCP IPC socket is outside allowed runtime directories."
    );
  }

  assertNoSymlinkAncestors(socketDir);
  assertOwnedNonSymlink(socketDir, "dir", true, "BRIDGE_DISABLED");
  assertOwnedNonSymlink(normalized, "socket", true, "BRIDGE_DISABLED");
  return normalized;
}

export function loadIpcEndpointDescriptor(
  endpointFilePath: string
): IpcEndpointDescriptor {
  if (
    !endpointFilePath ||
    !endpointFilePath.startsWith("/") ||
    endpointFilePath.includes("\0") ||
    endpointFilePath.includes("..")
  ) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Invalid local MCP IPC endpoint descriptor path."
    );
  }

  const normPath = path.posix.normalize(endpointFilePath);
  if (path.posix.basename(normPath) !== "endpoint.json") {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Refusing arbitrary non-endpoint descriptor filename."
    );
  }
  const parentDir = path.posix.dirname(normPath);
  if (path.posix.basename(parentDir) !== "zoar-mcp") {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Endpoint descriptor must reside inside a managed zoar-mcp directory."
    );
  }

  // Validate parent directory (zoar-mcp/) and ancestors before reading endpoint.json.
  assertNoSymlinkAncestors(parentDir);
  assertOwnedNonSymlink(parentDir, "dir", true, "BRIDGE_DISABLED");

  const stat = assertOwnedNonSymlink(normPath, "file", true, "BRIDGE_DISABLED");
  if (stat.size <= 0 || stat.size > MAX_DESCRIPTOR_BYTES) {
    throw new ZoarMcpError(
      "INVALID_INPUT",
      "IPC endpoint descriptor size is invalid."
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(fs.readFileSync(normPath, "utf8"));
  } catch {
    throw new ZoarMcpError(
      "INVALID_INPUT",
      "IPC endpoint descriptor contains malformed JSON."
    );
  }

  const parsed = EndpointDescriptorSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new ZoarMcpError(
      "INVALID_INPUT",
      "IPC endpoint descriptor failed schema validation."
    );
  }

  // Validate managed Unix domain socket confinement, ownership, mode, and type.
  validateManagedSocketPath(parsed.data.socketPath);

  return parsed.data;
}
