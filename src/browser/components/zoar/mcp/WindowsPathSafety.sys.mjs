/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Windows path, companion binary, and profile-confinement checks for local
 * MCP named-pipe IPC (M6-02).
 *
 * Security invariants:
 * - Refuses UNC paths (`\\server\share`), device paths (`\\.\...`), traversal
 *   (`..`), and symlinks / reparse points along the profile or endpoint path.
 * - Resolves the bundled `zoar-mcp-pipe.exe` and `zoar-mcp-sidecar` strictly
 *   from GreD (installed runtime directory) without following symlinks.
 * - Restricts ordinary Windows profiles to `%APPDATA%\Zoar Browser\Profiles\*`
 *   (never ordinary Firefox profiles).
 */

const WIN_DRIVE_PATH_RE = /^[A-Za-z]:\\/;

function makeLocalFile(pathStr) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(pathStr);
  return file;
}

export function isWindowsPlatform(os = Services.appinfo?.OS || "") {
  return os === "WINNT";
}

/**
 * Verifies a canonical local Windows path (no UNC, no traversal, no symlinks
 * along leaf or ancestors).
 */
export function verifyWindowsNonSymlinkPath(
  pathStr,
  { expectedType = null } = {}
) {
  if (
    !pathStr ||
    typeof pathStr !== "string" ||
    pathStr.includes("\0") ||
    pathStr.includes("..") ||
    pathStr.startsWith("\\\\") ||
    !WIN_DRIVE_PATH_RE.test(pathStr)
  ) {
    return { ok: false, reason: "invalid_windows_path" };
  }

  let file;
  try {
    file = makeLocalFile(pathStr);
  } catch {
    return { ok: false, reason: "invalid_windows_path" };
  }

  try {
    if (!file.exists()) {
      return { ok: false, reason: "missing" };
    }
    if (file.isSymlink()) {
      return { ok: false, reason: "symlink_forbidden" };
    }
    if (expectedType === "dir" && !file.isDirectory()) {
      return { ok: false, reason: "not_directory" };
    }
    if (expectedType === "file" && !file.isFile()) {
      return { ok: false, reason: "not_regular_file" };
    }

    // Walk ancestors up to drive root and reject any symlink / junction.
    let cur = file.parent;
    let guard = 0;
    while (cur && guard < 64) {
      guard += 1;
      if (cur.isSymlink()) {
        return { ok: false, reason: "ancestor_symlink_forbidden" };
      }
      const next = cur.parent;
      if (!next || next.path === cur.path) {
        break;
      }
      cur = next;
    }
  } catch {
    return { ok: false, reason: "stat_failed" };
  }

  return { ok: true, path: file.path };
}

/**
 * Returns true if normalizedProfileDir is a direct child of
 * `%APPDATA%\Zoar Browser\Profiles`.
 */
export function isWindowsZoarManagedProfile(profileDir) {
  try {
    const appData = Services.env.get("APPDATA");
    if (!appData || !WIN_DRIVE_PATH_RE.test(appData)) {
      return false;
    }
    const profilesRoot = PathUtils.normalize(
      PathUtils.join(appData, "Zoar Browser", "Profiles")
    );
    const normProfile = PathUtils.normalize(profileDir);
    const parent = PathUtils.parent(normProfile);
    return (
      typeof parent === "string" &&
      parent.toLowerCase() === profilesRoot.toLowerCase()
    );
  } catch {
    return false;
  }
}

/**
 * Resolves the bundled `zoar-mcp-pipe.exe` companion binary inside GreD.
 */
export function installedWindowsPipeHelperPath() {
  try {
    const file = Services.dirsvc.get("GreD", Ci.nsIFile);
    file.append("zoar-mcp-pipe.exe");
    const check = verifyWindowsNonSymlinkPath(file.path, {
      expectedType: "file",
    });
    return check.ok ? check.path : null;
  } catch {
    return null;
  }
}

/**
 * Resolves the bundled Node.js MCP sidecar entry script on Windows.
 */
export function installedWindowsSidecarPath() {
  try {
    const file = Services.dirsvc.get("GreD", Ci.nsIFile);
    for (const part of ["zoar-mcp-sidecar", "dist", "src", "index.js"]) {
      file.append(part);
    }
    const check = verifyWindowsNonSymlinkPath(file.path, {
      expectedType: "file",
    });
    return check.ok ? check.path : null;
  } catch {
    return null;
  }
}
