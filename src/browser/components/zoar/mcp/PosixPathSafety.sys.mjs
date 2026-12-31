/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Producer-side POSIX ownership, mode, symlink, and path-confinement checks
 * for Zoar local MCP IPC (SEC-B3 / SEC-B4).
 *
 * Security invariants:
 * - Uses Linux x86-64 glibc lstat(2) + getuid(2) via ctypes.sys.mjs so symlinks
 *   are NEVER followed and owner UID + restrictive mode bits are verified.
 * - Never auto-chmods or auto-chowns pre-existing foreign files/directories.
 * - Confines managed sockets to verified per-user runtime directories or sticky
 *   /tmp, inside a private `zm-*` leaf directory containing `ipc.sock`.
 * - Residual limitation documented explicitly: user-space lstat + open/unlink
 *   always retains a narrow POSIX TOCTOU window against a malicious same-UID process.
 */

import { AppConstants } from "resource://gre/modules/AppConstants.sys.mjs";
import { ctypes } from "resource://gre/modules/ctypes.sys.mjs";

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;
const S_IFSOCK = 0o140000;
const S_ISVTX = 0o1000;

const MANAGED_RUNTIME_DIR_RE = /^zm-[0-9a-f]{6}-[0-9a-f]{8}(?:-\d+)?$/;
const MANAGED_SOCKET_BASENAME = "ipc.sock";
const MAX_UNIX_SOCKET_PATH_BYTES = 96;
const GLIBC_VERSION_RE = /^\d+\.\d+(?:\.\d+)?$/;
const utf8Encoder = new TextEncoder();

let libcState = null;
let platformTestOverride = null;

/**
 * Test-only hook to deterministically verify fail-closed unsupported-platform
 * behavior in xpcshell without modifying real runtime globals.
 */
export function _setPosixPlatformOverrideForTests(override) {
  platformTestOverride = override ?? null;
  libcState = null;
}

function readU32LE(buf, offset) {
  return (
    (buf[offset] |
      (buf[offset + 1] << 8) |
      (buf[offset + 2] << 16) |
      (buf[offset + 3] << 24)) >>>
    0
  );
}

function initPosixLibc() {
  if (libcState !== null) {
    return libcState;
  }

  const platform = platformTestOverride?.platform ?? AppConstants.platform;
  const abi =
    platformTestOverride?.abi ??
    (() => {
      try {
        return Services.appinfo?.XPCOMABI || "";
      } catch {
        return "";
      }
    })();
  const pointerSize =
    platformTestOverride?.pointerSize ?? ctypes.voidptr_t.size;

  if (platform !== "linux") {
    libcState = Object.freeze({
      supported: false,
      platform,
      abi,
      pointerSize,
      glibcVersion: null,
      statLayoutVerified: false,
      reason: "unsupported_os",
    });
    return libcState;
  }

  if (pointerSize !== 8 || !abi.startsWith("x86_64-")) {
    libcState = Object.freeze({
      supported: false,
      platform,
      abi,
      pointerSize,
      glibcVersion: null,
      statLayoutVerified: false,
      reason: "unsupported_arch_abi",
    });
    return libcState;
  }

  if (platformTestOverride?.forceLibcFailure) {
    libcState = Object.freeze({
      supported: false,
      platform,
      abi,
      pointerSize,
      glibcVersion: null,
      statLayoutVerified: false,
      reason: platformTestOverride.forceLibcFailure,
    });
    return libcState;
  }

  try {
    const lib = ctypes.open("libc.so.6");
    // Verify genuine GNU libc (glibc) before trusting Linux x86-64 glibc struct stat offsets.
    const gnuGetLibcVersion = lib.declare(
      "gnu_get_libc_version",
      ctypes.default_abi,
      ctypes.char.ptr
    );
    const verPtr = gnuGetLibcVersion();
    const glibcVersion = verPtr && !verPtr.isNull() ? verPtr.readString() : "";
    if (!GLIBC_VERSION_RE.test(glibcVersion)) {
      libcState = Object.freeze({
        supported: false,
        platform,
        abi,
        pointerSize,
        glibcVersion: null,
        statLayoutVerified: false,
        reason: "unsupported_libc",
      });
      return libcState;
    }

    const getuid = lib.declare("getuid", ctypes.default_abi, ctypes.uint32_t);
    let lstatDirect = null;
    let lxstat = null;
    try {
      lstatDirect = lib.declare(
        "lstat",
        ctypes.default_abi,
        ctypes.int,
        ctypes.char.ptr,
        ctypes.uint8_t.ptr
      );
    } catch {
      lxstat = lib.declare(
        "__lxstat",
        ctypes.default_abi,
        ctypes.int,
        ctypes.int,
        ctypes.char.ptr,
        ctypes.uint8_t.ptr
      );
    }

    const StatBuf = ctypes.uint8_t.array(256);
    // Runtime ABI self-check on "/proc/<pid>" (real dir, never symlink): verify Linux x86-64
    // glibc struct stat offsets (st_mode uint32 LE @ 24 == S_IFDIR, st_uid uint32 LE @ 28 == getuid()).
    // Works both on bare metal AND inside Linux user namespaces (bwrap/Flatpak)
    // where "/" may appear as overflowuid (65534).
    const selfUid = getuid();
    const pid = (() => {
      try {
        return Services.appinfo?.processID || 0;
      } catch {
        return 0;
      }
    })();
    const probeBuf = new StatBuf();
    let layoutOk = false;
    if (pid > 0) {
      const procPidPath = `/proc/${pid}`;
      const probeRc = lstatDirect
        ? lstatDirect(procPidPath, probeBuf)
        : lxstat(1, procPidPath, probeBuf);
      const probeMode = probeRc === 0 ? readU32LE(probeBuf, 24) : 0;
      const probeUid = probeRc === 0 ? readU32LE(probeBuf, 28) : 0xffffffff;
      layoutOk =
        probeRc === 0 && (probeMode & S_IFMT) === S_IFDIR && probeUid === selfUid;
    }
    if (!layoutOk) {
      // Fallback check when /proc is not mounted: verify "/" is S_IFDIR and uid is root or overflowuid.
      const probeRc = lstatDirect
        ? lstatDirect("/", probeBuf)
        : lxstat(1, "/", probeBuf);
      const probeMode = probeRc === 0 ? readU32LE(probeBuf, 24) : 0;
      const probeUid = probeRc === 0 ? readU32LE(probeBuf, 28) : 0xffffffff;
      layoutOk =
        probeRc === 0 &&
        (probeMode & S_IFMT) === S_IFDIR &&
        (probeUid === 0 || probeUid === 65534);
    }
    if (!layoutOk) {
      libcState = Object.freeze({
        supported: false,
        platform,
        abi,
        pointerSize,
        glibcVersion,
        statLayoutVerified: false,
        reason: "stat_abi_mismatch",
      });
      return libcState;
    }

    libcState = Object.freeze({
      supported: true,
      platform,
      abi,
      pointerSize,
      glibcVersion,
      statLayoutVerified: true,
      reason: "verified_linux_x86_64_glibc",
      lib,
      getuid,
      lstatDirect,
      lxstat,
      StatBuf,
    });
  } catch (err) {
    libcState = Object.freeze({
      supported: false,
      platform,
      abi,
      pointerSize,
      glibcVersion: null,
      statLayoutVerified: false,
      reason: "libc_load_failed",
      error: String(err),
    });
  }
  return libcState;
}

/**
 * Returns non-secret platform/ABI verification summary for fail-closed gating.
 */
export function getPosixPlatformSupport() {
  const s = initPosixLibc();
  return Object.freeze({
    supported: s.supported,
    platform: s.platform,
    abi: s.abi,
    pointerSize: s.pointerSize,
    glibcVersion: s.glibcVersion,
    statLayoutVerified: s.statLayoutVerified,
    reason: s.reason,
  });
}

export function getCurrentUid() {
  const posix = initPosixLibc();
  if (!posix.supported) {
    return null;
  }
  return posix.getuid();
}

/**
 * Performs non-following lstat(2) on verified Linux x86-64 glibc.
 * Fails closed (`unsupported: true`) on any unsupported platform/ABI/libc.
 * Returns { exists: false } if ENOENT, or
 * { exists: true, mode, perms, uid, uidVerified, isSymlink, isDir, isFile, isSocket, isSticky }.
 */
export function posixLstat(filePath) {
  const posix = initPosixLibc();
  if (!posix.supported) {
    return {
      exists: false,
      unsupported: true,
      reason: `unsupported_platform_abi:${posix.reason}`,
    };
  }

  const buf = new posix.StatBuf();
  const rc = posix.lstatDirect
    ? posix.lstatDirect(filePath, buf)
    : posix.lxstat(1, filePath, buf);
  if (rc !== 0) {
    return { exists: false };
  }

  // Verified Linux x86-64 glibc struct stat: st_mode @ 24, st_uid @ 28.
  const mode = readU32LE(buf, 24);
  const uid = readU32LE(buf, 28);
  const ftype = mode & S_IFMT;
  return {
    exists: true,
    mode,
    perms: mode & 0o777,
    uid,
    uidVerified: true,
    isSymlink: ftype === S_IFLNK,
    isDir: ftype === S_IFDIR,
    isFile: ftype === S_IFREG,
    isSocket: ftype === S_IFSOCK,
    isSticky: (mode & S_ISVTX) !== 0,
  };
}

/**
 * Verifies that an existing path is NOT a symlink, has the expected file type,
 * is owned by the current OS user UID, and (when required) has no group/other
 * permission bits set (mode & 0o077 === 0). Never modifies foreign files.
 * Strictly fails closed on unsupported platform/ABI.
 */
export function verifyOwnedNonSymlink(
  filePath,
  { expectedType, requireRestrictiveMode = true }
) {
  const posix = initPosixLibc();
  if (!posix.supported) {
    return {
      ok: false,
      reason: `unsupported_platform_abi:${posix.reason}`,
    };
  }
  if (!filePath || typeof filePath !== "string") {
    return { ok: false, reason: "invalid_path" };
  }
  const st = posixLstat(filePath);
  if (st.unsupported) {
    return { ok: false, reason: st.reason };
  }
  if (!st.exists) {
    return { ok: false, reason: "not_found" };
  }
  if (st.isSymlink) {
    return { ok: false, reason: "symlink_forbidden" };
  }
  if (expectedType === "dir" && !st.isDir) {
    return { ok: false, reason: "not_directory" };
  }
  if (expectedType === "file" && !st.isFile) {
    return { ok: false, reason: "not_regular_file" };
  }
  if (expectedType === "socket" && !st.isSocket) {
    return { ok: false, reason: "not_socket" };
  }
  const expectedUid = getCurrentUid();
  if (expectedUid === null || !st.uidVerified || st.uid !== expectedUid) {
    return { ok: false, reason: "wrong_owner_uid" };
  }
  if (requireRestrictiveMode && (st.perms & 0o077) !== 0) {
    return { ok: false, reason: "overly_permissive_mode" };
  }
  return { ok: true, stat: st };
}

/**
 * Pure lexical POSIX path canonicalization (NEVER resolves symlinks via realpath).
 * Rejects non-absolute paths, NUL bytes, and `.` / `..` traversal segments.
 */
export function canonicalizePosixPath(rawPath) {
  if (
    typeof rawPath !== "string" ||
    !rawPath.startsWith("/") ||
    rawPath.includes("\0")
  ) {
    return null;
  }
  const parts = rawPath.split("/").filter(seg => seg.length > 0);
  for (const seg of parts) {
    if (seg === "." || seg === "..") {
      return null;
    }
  }
  return "/" + parts.join("/");
}

/**
 * Verifies every path segment from leafPath up to (and including) stopAtDir
 * is non-symlink (prevents symlinked intermediate ancestor directories).
 */
export function verifyNoSymlinkAncestors(leafPath, stopAtDir = "/") {
  const posix = initPosixLibc();
  if (!posix.supported) {
    return {
      ok: false,
      reason: `unsupported_platform_abi:${posix.reason}`,
    };
  }
  const normLeaf = canonicalizePosixPath(leafPath);
  const normStop = canonicalizePosixPath(stopAtDir);
  if (!normLeaf || !normStop) {
    return { ok: false, reason: "invalid_path" };
  }
  let cur = normLeaf;
  let guard = 0;
  while (cur && guard < 64) {
    guard += 1;
    const st = posixLstat(cur);
    if (st.unsupported) {
      return { ok: false, reason: st.reason };
    }
    if (st.exists && st.isSymlink) {
      return { ok: false, reason: "ancestor_symlink_forbidden", path: cur };
    }
    if (cur === normStop || cur === "/") {
      break;
    }
    const parent = PathUtils.parent(cur);
    if (!parent || parent === cur) {
      break;
    }
    cur = parent;
  }
  return { ok: true };
}

/**
 * Returns verified candidate runtime roots where Zoar may allocate a private
 * 0o700 `zm-*` socket directory:
 * New sockets use only roots derived independently of the launch environment.
 * The optional XDG root permits validation and cleanup of older sockets.
 */
export function getSafeRuntimeRoots({ includeLegacyXdg = true } = {}) {
  if (!initPosixLibc().supported) {
    return [];
  }
  const curUid = getCurrentUid();
  const roots = [];
  const addPrivateRoot = root => {
    const canonical = canonicalizePosixPath(root);
    if (
      canonical &&
      verifyOwnedNonSymlink(canonical, {
        expectedType: "dir",
        requireRestrictiveMode: true,
      }).ok &&
      verifyNoSymlinkAncestors(canonical, "/").ok &&
      !roots.includes(canonical)
    ) {
      roots.push(canonical);
    }
  };
  if (curUid !== null) {
    addPrivateRoot(`/run/user/${curUid}`);
  }
  const tmpStat = posixLstat("/tmp");
  if (
    tmpStat.exists &&
    !tmpStat.isSymlink &&
    tmpStat.isDir &&
    (tmpStat.isSticky ||
      (curUid !== null && tmpStat.uid === curUid && !(tmpStat.perms & 0o022)))
  ) {
    roots.push("/tmp");
  }
  if (includeLegacyXdg) {
    addPrivateRoot(Services.env.get("XDG_RUNTIME_DIR"));
  }
  return roots;
}

/**
 * Validates that a candidate socketPath is strictly confined inside a managed
 * `zm-*` directory under one of the safe runtime roots with basename `ipc.sock`
 * and length <= 96 UTF-8 bytes (safely under Linux sun_path 108-byte limit).
 */
export function validateConfinedSocketPath(socketPath) {
  if (
    typeof socketPath !== "string" ||
    !socketPath.startsWith("/") ||
    socketPath.includes("\0") ||
    socketPath.includes("..")
  ) {
    return { ok: false, reason: "invalid_socket_path" };
  }
  if (utf8Encoder.encode(socketPath).byteLength > MAX_UNIX_SOCKET_PATH_BYTES) {
    return { ok: false, reason: "socket_path_too_long" };
  }
  const norm = canonicalizePosixPath(socketPath);
  if (!norm || norm !== socketPath) {
    return { ok: false, reason: "non_canonical_socket_path" };
  }
  if (PathUtils.filename(norm) !== MANAGED_SOCKET_BASENAME) {
    return { ok: false, reason: "unexpected_socket_basename" };
  }
  const socketDir = PathUtils.parent(norm);
  if (!socketDir) {
    return { ok: false, reason: "missing_socket_dir" };
  }
  const dirName = PathUtils.filename(socketDir);
  if (!MANAGED_RUNTIME_DIR_RE.test(dirName)) {
    return { ok: false, reason: "unmanaged_socket_dir_name" };
  }
  const runtimeRoot = PathUtils.parent(socketDir);
  const allowedRoots = getSafeRuntimeRoots();
  if (!runtimeRoot || !allowedRoots.includes(runtimeRoot)) {
    return { ok: false, reason: "unconfined_runtime_root" };
  }
  return {
    ok: true,
    socketPath: norm,
    socketDir,
    runtimeRoot,
  };
}

export { MAX_UNIX_SOCKET_PATH_BYTES, MANAGED_SOCKET_BASENAME };
