/**
 * Safe read-only loader & validator for Zoar's non-secret IPC endpoint descriptor
 * (<profile>/zoar-mcp/endpoint.json), managed transport address, and optional
 * single-use internal pairing challenge (<profile>/zoar-mcp/pairing-challenge.json).
 *
 * Supports:
 * - Linux x86-64: Unix domain socket (`transport: "unix"`)
 * - Windows x86-64: Native named pipe (`transport: "win32-named-pipe"`)
 *
 * Security invariants:
 * - Strictly read-only on endpoint.json; never modifies permissions/ownership
 *   of foreign files or reads Firefox profile databases/prefs.
 * - On POSIX: validates owner UID (matching process.getuid()), restrictive mode
 *   bits (mode & 0o077 === 0), exact file type, non-symlink leaf + ancestors,
 *   and strict path confinement under a verified per-user runtime root or /tmp.
 * - On Windows: rejects UNC/device paths, traversal, symlinks/reparse points,
 *   and validates strict `\\.\pipe\zoar-mcp-<32hex>` format + server PID/Filetime.
 * - Rejects unexpected/secret fields in endpoint.json.
 * - Internal pairing challenge is short-lived, single-use, owner-only, and
 *   never logged or exposed to MCP tool responses.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { ZoarMcpError } from "../errors/codes.js";
import { IPC_PROTOCOL_VERSION } from "./framing.js";

const MAX_DESCRIPTOR_BYTES = 4096;
const MAX_CHALLENGE_BYTES = 1024;
const MAX_UNIX_SOCKET_PATH_BYTES = 96;
const MANAGED_RUNTIME_DIR_RE = /^zm-[0-9a-f]{6}-[0-9a-f]{8}(?:-\d+)?$/;
const MANAGED_SOCKET_BASENAME = "ipc.sock";
const WIN32_PIPE_RE = /^\\\\\.\\pipe\\zoar-mcp-[0-9a-f]{32}$/;
const PAIRING_TICKET_RE = /^[0-9a-f]{32}$/;

const UnixEndpointDescriptorSchema = z.strictObject({
  protocolVersion: z.literal(IPC_PROTOCOL_VERSION),
  transport: z.literal("unix"),
  socketPath: z.string().min(1).max(MAX_UNIX_SOCKET_PATH_BYTES),
  instanceId: z.string().min(1).max(128),
  profileHash: z.string().min(1).max(128),
  pid: z.number().int().positive().optional(),
});

const Win32PipeEndpointDescriptorSchema = z.strictObject({
  protocolVersion: z.literal(IPC_PROTOCOL_VERSION),
  transport: z.literal("win32-named-pipe"),
  pipeName: z.string().regex(WIN32_PIPE_RE),
  pipePid: z.number().int().positive(),
  pipeCreatedHigh: z.number().int().nonnegative(),
  pipeCreatedLow: z.number().int().nonnegative(),
  instanceId: z.string().min(1).max(128),
  profileHash: z.string().min(1).max(128),
  pid: z.number().int().positive().optional(),
});

const EndpointDescriptorSchema = z.discriminatedUnion("transport", [
  UnixEndpointDescriptorSchema,
  Win32PipeEndpointDescriptorSchema,
]);

const PairingChallengeSchema = z.strictObject({
  version: z.literal(1),
  challengeId: z.string().min(1).max(64),
  pairingTicket: z.string().regex(PAIRING_TICKET_RE),
  instanceId: z.string().min(1).max(128),
  expiresAt: z.number().int().positive(),
});

export type UnixEndpointDescriptor = z.infer<typeof UnixEndpointDescriptorSchema>;
export type Win32PipeEndpointDescriptor = z.infer<
  typeof Win32PipeEndpointDescriptorSchema
>;
export type IpcEndpointDescriptor = z.infer<typeof EndpointDescriptorSchema>;
export type InternalPairingChallenge = z.infer<typeof PairingChallengeSchema>;

function currentUid(): number | null {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

function isWin32Path(p: string): boolean {
  return process.platform === "win32" || /^[A-Za-z]:[\\/]/.test(p);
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
  const pathImpl = isWin32Path(targetPath) ? path.win32 : path.posix;
  let cur = pathImpl.normalize(targetPath);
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
    const parent = pathImpl.dirname(cur);
    if (parent === cur || cur === "/" || /^[A-Za-z]:\\?$/.test(cur)) {
      break;
    }
    cur = parent;
  }
}

function getAllowedRuntimeRoots(): string[] {
  const roots = new Set<string>();
  const uid = currentUid();
  for (const root of [
    uid === null ? undefined : `/run/user/${uid}`,
    process.env.XDG_RUNTIME_DIR,
  ]) {
    if (!root?.startsWith("/") || root.includes("\0") ||
        root.split("/").some(part => part === ".." || part === ".")) {
      continue;
    }
    const normalized = path.posix.normalize(root).replace(/\/$/, "") || "/";
    try {
      assertNoSymlinkAncestors(normalized);
      assertOwnedNonSymlink(normalized, "dir", true, "BRIDGE_DISABLED");
      roots.add(normalized);
    } catch {
      // Ignore unavailable or unsafe runtime roots.
    }
  }
  try {
    const tmpStat = fs.lstatSync("/tmp");
    const isSticky = (tmpStat.mode & 0o1000) !== 0;
    if (
      !tmpStat.isSymbolicLink() &&
      tmpStat.isDirectory() &&
      (isSticky || (uid !== null && tmpStat.uid === uid && !(tmpStat.mode & 0o022)))
    ) {
      roots.add("/tmp");
    }
  } catch {
    // Ignore if /tmp unavailable.
  }
  return [...roots];
}

/**
 * Resolves the canonical default Zoar Browser profile endpoint path for the
 * current platform so MCP clients do not require profile-specific guesswork.
 */
export function resolveDefaultEndpointPath(): string | undefined {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA?.trim();
    if (!appData || !/^[A-Za-z]:[\\/]/.test(appData)) {
      return undefined;
    }
    return path.win32.join(
      appData,
      "Zoar Browser",
      "Profiles",
      "default",
      "zoar-mcp",
      "endpoint.json"
    );
  }
  const dataHome =
    process.env.XDG_DATA_HOME?.trim() ||
    path.posix.join(os.homedir(), ".local", "share");
  if (!dataHome.startsWith("/")) {
    return undefined;
  }
  return path.posix.join(
    dataHome,
    "zoar-browser",
    "profiles",
    "default",
    "zoar-mcp",
    "endpoint.json"
  );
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

export function validateManagedWindowsPipeName(pipeName: string): string {
  if (!pipeName || pipeName.includes("\0") || !WIN32_PIPE_RE.test(pipeName)) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Local MCP Windows named-pipe descriptor failed validation."
    );
  }
  return pipeName;
}

function validateManagedEndpointDirAndPath(endpointFilePath: string): {
  normPath: string;
  parentDir: string;
} {
  if (
    !endpointFilePath ||
    endpointFilePath.includes("\0") ||
    endpointFilePath.includes("..")
  ) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Invalid local MCP IPC endpoint descriptor path."
    );
  }

  const win32 = isWin32Path(endpointFilePath);
  if (win32) {
    // Reject UNC paths (\\server\share) and device paths (\\.\...)
    if (
      endpointFilePath.startsWith("\\\\") ||
      !/^[A-Za-z]:[\\/]/.test(endpointFilePath)
    ) {
      throw new ZoarMcpError(
        "PERMISSION_DENIED",
        "Invalid Windows local MCP IPC endpoint descriptor path."
      );
    }
  } else if (!endpointFilePath.startsWith("/")) {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Invalid local MCP IPC endpoint descriptor path."
    );
  }

  const pathImpl = win32 ? path.win32 : path.posix;
  const normPath = pathImpl.normalize(endpointFilePath);
  if (pathImpl.basename(normPath) !== "endpoint.json") {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Refusing arbitrary non-endpoint descriptor filename."
    );
  }
  const parentDir = pathImpl.dirname(normPath);
  if (pathImpl.basename(parentDir) !== "zoar-mcp") {
    throw new ZoarMcpError(
      "PERMISSION_DENIED",
      "Endpoint descriptor must reside inside a managed zoar-mcp directory."
    );
  }

  assertNoSymlinkAncestors(parentDir);
  assertOwnedNonSymlink(parentDir, "dir", true, "BRIDGE_DISABLED");

  return { normPath, parentDir };
}

export function loadIpcEndpointDescriptor(
  endpointFilePath: string
): IpcEndpointDescriptor {
  const { normPath } = validateManagedEndpointDirAndPath(endpointFilePath);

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

  if (parsed.data.transport === "unix") {
    validateManagedSocketPath(parsed.data.socketPath);
  } else {
    validateManagedWindowsPipeName(parsed.data.pipeName);
  }

  return parsed.data;
}

/**
 * Reads an active short-lived internal pairing challenge written by Zoar
 * Browser when the user explicitly opens a bounded 60-second pairing window.
 *
 * Returns null cleanly if no pairing window is open or if the challenge is
 * expired. Refuses symlinks, non-owner files, or overly permissive files.
 */
export function loadInternalPairingChallenge(
  endpointFilePath: string,
  expectedInstanceId?: string | null
): InternalPairingChallenge | null {
  let parentDir: string;
  try {
    ({ parentDir } = validateManagedEndpointDirAndPath(endpointFilePath));
  } catch {
    return null;
  }

  const pathImpl = isWin32Path(endpointFilePath) ? path.win32 : path.posix;
  const challengePath = pathImpl.join(parentDir, "pairing-challenge.json");

  let stat: fs.Stats;
  try {
    stat = assertOwnedNonSymlink(
      challengePath,
      "file",
      true,
      "BRIDGE_DISABLED"
    );
  } catch {
    return null;
  }

  if (stat.size <= 0 || stat.size > MAX_CHALLENGE_BYTES) {
    return null;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(fs.readFileSync(challengePath, "utf8"));
  } catch {
    return null;
  }

  const parsed = PairingChallengeSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return null;
  }
  if (Date.now() >= parsed.data.expiresAt) {
    return null;
  }
  if (expectedInstanceId && parsed.data.instanceId !== expectedInstanceId) {
    return null;
  }
  return parsed.data;
}

/**
 * Resolves the bundled Windows native named-pipe helper executable
 * (`zoar-mcp-pipe.exe`) located adjacent to the installed sidecar/runtime.
 * Strictly refuses symlinks and verifies regular file status.
 */
export function resolveWindowsPipeHelperPath(overridePath?: string): string {
  const candidates: string[] = [];
  if (overridePath) {
    candidates.push(overridePath);
  }
  const envOverride = process.env.ZOAR_MCP_PIPE_HELPER?.trim();
  if (envOverride) {
    candidates.push(envOverride);
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Installed layout: <runtime>/zoar-mcp-sidecar/dist/src/client/endpoint.js
  // Companion binary: <runtime>/zoar-mcp-pipe.exe or <runtime>/zoar-mcp-sidecar/zoar-mcp-pipe.exe
  candidates.push(path.resolve(here, "../../../../zoar-mcp-pipe.exe"));
  candidates.push(path.resolve(here, "../../../zoar-mcp-pipe.exe"));

  for (const candidate of candidates) {
    try {
      const st = fs.lstatSync(candidate);
      if (st.isFile() && !st.isSymbolicLink()) {
        return candidate;
      }
    } catch {
      // Try next candidate.
    }
  }
  throw new ZoarMcpError(
    "BRIDGE_DISABLED",
    "Zoar Windows named-pipe transport helper is not available."
  );
}
