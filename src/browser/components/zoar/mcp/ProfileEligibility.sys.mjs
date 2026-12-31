/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-process fail-closed profile eligibility enforcement for local MCP IPC (SEC-B1).
 *
 * Security invariants:
 * - Production IPC is limited to owner-only profiles in Zoar's installed Linux
 *   profile namespace. The Settings controller obtains fresh session consent.
 * - The isolated development route keeps its original provisioning checks.
 * - Both routes require:
 *   1. Latched `ZoarFeatureFlags.enabled === true`.
 *   2. Non-private window context (when window is supplied).
 *   3. Valid, non-symlink, owner-UID profile directory that is NOT the registered
 *      default Firefox profile (`nsIToolkitProfileService.defaultProfile`).
 * - Neither profile route is an OS isolation boundary against another process
 *   executing as the same OS user.
 */

import { ZoarFeatureFlags } from "moz-src:///browser/components/zoar/ZoarFeatureFlags.sys.mjs";
import {
  getPosixPlatformSupport,
  verifyNoSymlinkAncestors,
  verifyOwnedNonSymlink,
} from "moz-src:///browser/components/zoar/mcp/PosixPathSafety.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const ISOLATED_PROFILE_PREF = "zoar.mcp.isolatedTestProfile";
export const ISOLATED_PROFILE_MARKER_NAME = "zoar-mcp-isolated.json";
const MAX_MARKER_BYTES = 2048;
const ALLOWED_TEST_ORIGIN_RE = /^http:\/\/(?:127\.0\.0\.1|localhost):\d{2,5}$/;
const MAX_ALLOWED_TEST_ORIGINS = 8;

export function installedSidecarPath() {
  try {
    const file = Services.dirsvc.get("GreD", Ci.nsIFile);
    for (const part of ["zoar-mcp-sidecar", "dist", "src", "index.js"]) {
      file.append(part);
    }
    return file.isFile() && verifyNoSymlinkAncestors(file.path, "/").ok
      ? file.path : null;
  } catch {
    return null;
  }
}

function isZoarManagedProfile(profileDir) {
  try {
    const dataDir = Services.env.get("XDG_DATA_HOME") || PathUtils.join(
      Services.dirsvc.get("Home", Ci.nsIFile).path, ".local", "share"
    );
    if (!dataDir.startsWith("/")) {
      return false;
    }
    const root = PathUtils.normalize(PathUtils.join(dataDir, "zoar-browser", "profiles"));
    return PathUtils.parent(profileDir) === root;
  } catch {
    return false;
  }
}

function isRegisteredDefaultProfile(normalizedProfileDir) {
  try {
    const profileService = Cc[
      "@mozilla.org/toolkit/profile-service;1"
    ]?.getService(Ci.nsIToolkitProfileService);
    const defaultProfile = profileService?.defaultProfile;
    const defaultRoot = defaultProfile?.rootDir?.path;
    if (defaultRoot && PathUtils.normalize(defaultRoot) === normalizedProfileDir) {
      return true;
    }
  } catch {
    // Profile service may be unavailable in xpcshell.
  }
  return false;
}

function readLocalFileUtf8Sync(filePath, maxBytes) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(filePath);
  if (!file.exists() || file.isSymlink() || !file.isFile()) {
    return { ok: false, reason: "marker_missing_or_invalid_type" };
  }
  const size = file.fileSize;
  if (size <= 0 || size > maxBytes) {
    return { ok: false, reason: "marker_size_invalid" };
  }
  const fis = Cc["@mozilla.org/network/file-input-stream;1"].createInstance(
    Ci.nsIFileInputStream
  );
  const bis = Cc["@mozilla.org/binaryinputstream;1"].createInstance(
    Ci.nsIBinaryInputStream
  );
  try {
    fis.init(file, 0x01 /* PR_RDONLY */, 0, 0);
    bis.setInputStream(fis);
    const bytes = new Uint8Array(size);
    bis.readArrayBuffer(size, bytes.buffer);
    return {
      ok: true,
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    };
  } catch {
    return { ok: false, reason: "marker_read_failed" };
  } finally {
    try {
      bis.close();
    } catch {
      // Ignore.
    }
    try {
      fis.close();
    } catch {
      // Ignore.
    }
  }
}

/**
 * Evaluates whether the running Zoar browser profile is eligible to enable
 * local MCP IPC. Always fails closed with PERMISSION_DENIED on any unmet check.
 */
export function evaluateMcpProfileEligibility({
  profileDir = "",
  featureFlags = ZoarFeatureFlags,
  prefs = Services.prefs,
  window = null,
} = {}) {
  // 1. Latched Zoar master switch MUST be active.
  if (!featureFlags || featureFlags.enabled !== true) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: "zoar_master_disabled",
      message:
        "Local MCP IPC requires Zoar Browser experience (zoar.enabled) to be active in this session.",
    });
  }

  // 2. Private Browsing window context is strictly forbidden.
  if (window && lazy.PrivateBrowsingUtils.isWindowPrivate(window)) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: "private_browsing",
      message:
        "Local MCP IPC is unavailable in Private Browsing windows.",
    });
  }

  // 2b. Verified Linux x86-64 glibc ABI guard (fail closed on unsupported OS/arch/libc
  // without interfering with normal browsing).
  const platformSupport = getPosixPlatformSupport();
  if (!platformSupport.supported) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: `unsupported_platform_abi:${platformSupport.reason}`,
      message:
        "The local MCP Bridge is available on supported Linux x86-64 installations.",
    });
  }

  // 3. Valid, non-symlink, owner-UID profile directory.
  if (!profileDir || typeof profileDir !== "string" || !profileDir.startsWith("/")) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: "invalid_profile_dir",
      message:
        "Local MCP IPC requires a valid local profile directory.",
    });
  }
  const normalizedProfileDir = PathUtils.normalize(profileDir);
  const profileDirCheck = verifyOwnedNonSymlink(normalizedProfileDir, {
    expectedType: "dir",
    requireRestrictiveMode: false,
  });
  if (
    !profileDirCheck.ok ||
    !verifyNoSymlinkAncestors(normalizedProfileDir, "/").ok
  ) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: "unsafe_profile_dir",
      message:
        "Local MCP IPC refused an unsafe or symlinked profile directory.",
    });
  }

  // 4. Never allow the registered default daily Firefox profile.
  if (isRegisteredDefaultProfile(normalizedProfileDir)) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: "default_profile_forbidden",
      message:
        "Local MCP IPC cannot be enabled on the default browser profile.",
    });
  }

  if (isZoarManagedProfile(normalizedProfileDir)) {
    const sidecarPath = installedSidecarPath();
    const profiles = PathUtils.parent(normalizedProfileDir);
    const profileRoot = verifyOwnedNonSymlink(profiles, {
      expectedType: "dir", requireRestrictiveMode: false,
    });
    // Older launchers created the intermediate profiles directory with the
    // user's umask. Its enclosing Zoar data directory must fence all access.
    const dataRoot = verifyOwnedNonSymlink(PathUtils.parent(profiles), { expectedType: "dir" });
    const safe = dataRoot.ok && profileRoot.ok &&
      (profileDirCheck.stat.perms & 0o077) === 0;
    return Object.freeze(sidecarPath && safe ? {
      eligible: true,
      profileKind: "production",
      reason: "zoar_managed_profile",
      message: "Local Zoar profile, current browser session only",
      sidecarPath,
      allowedTestOrigins: Object.freeze([]),
    } : {
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: safe ? "missing_installed_sidecar" : "unsafe_profile_dir",
      message: safe ? "The installed Zoar MCP companion is unavailable." :
        "The local MCP Bridge requires a private, user-owned Zoar profile.",
    });
  }

  // 5. Explicit opt-in preference (default false; never auto-set by Zoar).
  let optInPref = false;
  try {
    optInPref = prefs.getBoolPref(ISOLATED_PROFILE_PREF, false) === true;
  } catch {
    optInPref = false;
  }
  if (!optInPref) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: "profile_not_provisioned",
      message:
        "Local MCP IPC requires an explicitly provisioned isolated test profile.",
    });
  }

  // 6. Explicit, non-symlink, owner-only (0o600) provisioning marker bound to this exact profile path.
  const markerPath = PathUtils.join(
    normalizedProfileDir,
    ISOLATED_PROFILE_MARKER_NAME
  );
  const markerStat = verifyOwnedNonSymlink(markerPath, {
    expectedType: "file",
    requireRestrictiveMode: true,
  });
  if (!markerStat.ok) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: `invalid_isolation_marker:${markerStat.reason}`,
      message:
        "Isolated test profile provisioning marker is missing, overly permissive, or invalid.",
    });
  }

  const readRes = readLocalFileUtf8Sync(markerPath, MAX_MARKER_BYTES);
  if (!readRes.ok) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: readRes.reason,
      message:
        "Isolated test profile provisioning marker could not be read safely.",
    });
  }

  let parsed;
  try {
    parsed = JSON.parse(readRes.text);
  } catch {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: "malformed_isolation_marker",
      message:
        "Isolated test profile provisioning marker contains malformed JSON.",
    });
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.version !== 1 ||
    parsed.isolatedTestProfile !== true ||
    typeof parsed.profilePath !== "string" ||
    PathUtils.normalize(parsed.profilePath) !== normalizedProfileDir
  ) {
    return Object.freeze({
      eligible: false,
      code: "PERMISSION_DENIED",
      reason: "copied_or_mismatched_marker",
      message:
        "Isolated test profile marker is invalid or bound to a different profile directory.",
    });
  }

  const allowedKeys = new Set([
    "version",
    "isolatedTestProfile",
    "profilePath",
    "allowedTestOrigins",
  ]);
  for (const key of Object.keys(parsed)) {
    if (!allowedKeys.has(key)) {
      return Object.freeze({
        eligible: false,
        code: "PERMISSION_DENIED",
        reason: "unexpected_marker_fields",
        message:
          "Isolated test profile provisioning marker contains unexpected fields.",
      });
    }
  }

  const allowedTestOrigins = [];
  if (parsed.allowedTestOrigins !== undefined) {
    if (
      !Array.isArray(parsed.allowedTestOrigins) ||
      parsed.allowedTestOrigins.length > MAX_ALLOWED_TEST_ORIGINS
    ) {
      return Object.freeze({
        eligible: false,
        code: "PERMISSION_DENIED",
        reason: "invalid_allowed_test_origins",
        message:
          "Isolated test profile marker has invalid allowedTestOrigins.",
      });
    }
    for (const origin of parsed.allowedTestOrigins) {
      if (typeof origin !== "string" || !ALLOWED_TEST_ORIGIN_RE.test(origin)) {
        return Object.freeze({
          eligible: false,
          code: "PERMISSION_DENIED",
          reason: "invalid_allowed_test_origins",
          message:
            "Isolated test profile marker contains a disallowed test origin.",
        });
      }
      allowedTestOrigins.push(origin);
    }
  }

  return Object.freeze({
    eligible: true,
    code: null,
    reason: "verified_isolated_test_profile",
    profileDir: normalizedProfileDir,
    allowedTestOrigins: Object.freeze(allowedTestOrigins),
    message: "Verified isolated test profile",
  });
}
