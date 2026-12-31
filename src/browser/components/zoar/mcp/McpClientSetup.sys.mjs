/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Local MCP client detection and user-consented non-destructive configuration
 * helper (M6-02).
 *
 * Priorities & safety invariants:
 * - Prioritizes Antigravity (`~/.gemini/config/mcp_config.json` on Linux,
 *   `%USERPROFILE%\.gemini\config\mcp_config.json` on Windows), followed by
 *   Claude Desktop, Cursor, and Codex, plus a static Generic stdio snippet.
 * - Generates strictly STATIC, SECRET-FREE `mcpServers.zoar` entries (no
 *   pairing tickets or credentials ever written to client config files).
 * - Preserves 100% of existing client configurations and other MCP servers
 *   when merging or removing `mcpServers.zoar`.
 * - Refuses symlinks and malformed JSON files; uses atomic temp-file + rename.
 * - Reports truthful client reload/restart instructions rather than claiming
 *   unsupported live hot-reload.
 */

import { isWindowsPlatform } from "moz-src:///browser/components/zoar/mcp/WindowsPathSafety.sys.mjs";
import { verifyOwnedNonSymlink } from "moz-src:///browser/components/zoar/mcp/PosixPathSafety.sys.mjs";

const MAX_CONFIG_BYTES = 1_048_576; // 1 MiB safety cap

function makeLocalFile(pathStr) {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(pathStr);
  return file;
}

function getDefaultEnvPaths(os) {
  let homeDir = "";
  try {
    homeDir = Services.dirsvc.get("Home", Ci.nsIFile).path;
  } catch {
    homeDir = Services.env.get("HOME") || Services.env.get("USERPROFILE") || "";
  }
  const xdgConfigHome =
    Services.env.get("XDG_CONFIG_HOME") ||
    (homeDir ? PathUtils.join(homeDir, ".config") : "");
  const appDataDir = Services.env.get("APPDATA") || "";
  return { os, homeDir, xdgConfigHome, appDataDir };
}

function isSymlinkPath(pathStr) {
  if (!pathStr) {
    return true;
  }
  try {
    const f = makeLocalFile(pathStr);
    if (!f.exists()) {
      return false;
    }
    return f.isSymlink();
  } catch {
    return true;
  }
}

function hasSymlinkInChain(pathStr) {
  if (!pathStr) {
    return true;
  }
  try {
    let cur = makeLocalFile(pathStr);
    let guard = 0;
    while (cur && guard < 64) {
      guard += 1;
      if (cur.exists() && cur.isSymlink()) {
        return true;
      }
      const next = cur.parent;
      if (!next || next.path === cur.path) {
        break;
      }
      cur = next;
    }
    return false;
  } catch {
    return true;
  }
}

function pathExistsDir(pathStr) {
  if (!pathStr) {
    return false;
  }
  try {
    const f = makeLocalFile(pathStr);
    return f.exists() && !f.isSymlink() && f.isDirectory();
  } catch {
    return false;
  }
}

function pathExistsFile(pathStr) {
  if (!pathStr) {
    return false;
  }
  try {
    const f = makeLocalFile(pathStr);
    return f.exists() && !f.isSymlink() && f.isFile();
  } catch {
    return false;
  }
}

/**
 * Builds the static, secret-free MCP server entry. The endpoint descriptor
 * resolves the socket at runtime, independently of the client's XDG settings.
 */
export function buildStaticZoarServerEntry({ sidecarPath, endpointPath }) {
  if (!sidecarPath || typeof sidecarPath !== "string") {
    return null;
  }
  const env = {
    ZOAR_MCP_MODE: "ipc",
  };
  if (endpointPath && typeof endpointPath === "string") {
    env.ZOAR_MCP_ENDPOINT = endpointPath;
  }
  return {
    command: "node",
    args: [sidecarPath],
    env,
  };
}

/**
 * Builds the static, secret-free generic stdio MCP JSON configuration snippet.
 */
export function buildGenericStdioConfigJson({ sidecarPath, endpointPath }) {
  const entry = buildStaticZoarServerEntry({ sidecarPath, endpointPath });
  if (!entry) {
    return null;
  }
  return JSON.stringify({ mcpServers: { zoar: entry } }, null, 2);
}

function getClientCatalog(envPaths) {
  const { os, homeDir, xdgConfigHome, appDataDir } = envPaths;
  const win = isWindowsPlatform(os);
  const clients = [];

  if (homeDir) {
    const agyConfigDir = PathUtils.join(homeDir, ".gemini", "config");
    const agyRootDir = PathUtils.join(homeDir, ".gemini");
    clients.push({
      id: "antigravity",
      name: "Antigravity",
      priority: 1,
      format: "json-mcpServers",
      autoConfigureSupported: true,
      configPath: PathUtils.join(agyConfigDir, "mcp_config.json"),
      detectDirs: [agyConfigDir, agyRootDir],
      reloadGuidanceId: "zoar-mcp-client-reload-antigravity",
      reloadGuidance:
        "If Antigravity is already open, click Refresh in MCP Servers (or start a new chat).",
    });
  }

  const claudeDir = win
    ? appDataDir
      ? PathUtils.join(appDataDir, "Claude")
      : ""
    : xdgConfigHome
      ? PathUtils.join(xdgConfigHome, "Claude")
      : "";
  if (claudeDir) {
    clients.push({
      id: "claude-desktop",
      name: "Claude Desktop",
      priority: 2,
      format: "json-mcpServers",
      autoConfigureSupported: true,
      configPath: PathUtils.join(claudeDir, "claude_desktop_config.json"),
      detectDirs: [claudeDir],
      reloadGuidanceId: "zoar-mcp-client-reload-claude",
      reloadGuidance:
        "Restart Claude Desktop if it is currently running so it loads Zoar.",
    });
  }

  if (homeDir) {
    const cursorDir = PathUtils.join(homeDir, ".cursor");
    clients.push({
      id: "cursor",
      name: "Cursor",
      priority: 3,
      format: "json-mcpServers",
      autoConfigureSupported: true,
      configPath: PathUtils.join(cursorDir, "mcp.json"),
      detectDirs: [cursorDir],
      reloadGuidanceId: "zoar-mcp-client-reload-cursor",
      reloadGuidance:
        "Reload MCP servers in Cursor Settings or restart Cursor if it is running.",
    });

    const codexDir = PathUtils.join(homeDir, ".codex");
    clients.push({
      id: "codex",
      name: "Codex CLI",
      priority: 4,
      format: "cli-copy",
      autoConfigureSupported: false,
      configPath: PathUtils.join(codexDir, "config.toml"),
      detectDirs: [codexDir],
      reloadGuidanceId: "zoar-mcp-client-reload-codex",
      reloadGuidance:
        "Run the copied command once in your terminal, then start a Codex session.",
    });
  }

  return clients;
}

function entriesMatch(existing, expected) {
  if (!existing || typeof existing !== "object" || !expected) {
    return false;
  }
  if (existing.command !== expected.command) {
    return false;
  }
  if (
    !Array.isArray(existing.args) ||
    existing.args.length !== expected.args.length ||
    !existing.args.every((v, idx) => v === expected.args[idx])
  ) {
    return false;
  }
  const exEnv =
    existing.env && typeof existing.env === "object" ? existing.env : {};
  const expEnv = expected.env || {};
  if (exEnv.ZOAR_MCP_MODE !== expEnv.ZOAR_MCP_MODE) {
    return false;
  }
  if ((exEnv.ZOAR_MCP_ENDPOINT || "") !== (expEnv.ZOAR_MCP_ENDPOINT || "")) {
    return false;
  }
  // Never treat legacy ticket-bearing configs as up-to-date.
  if ("ZOAR_MCP_PAIRING_TICKET" in exEnv) {
    return false;
  }
  return true;
}

async function readClientJsonSafe(configPath) {
  if (!pathExistsFile(configPath)) {
    return { exists: false, ok: true, data: {} };
  }
  if (hasSymlinkInChain(configPath)) {
    return { exists: true, ok: false, reason: "symlink_forbidden" };
  }
  try {
    const info = await IOUtils.stat(configPath);
    if (info.size > MAX_CONFIG_BYTES) {
      return { exists: true, ok: false, reason: "file_too_large" };
    }
    const text = await IOUtils.readUTF8(configPath);
    if (!text.trim()) {
      return { exists: true, ok: true, data: {} };
    }
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { exists: true, ok: false, reason: "invalid_json_root" };
    }
    return { exists: true, ok: true, data: parsed };
  } catch {
    return { exists: true, ok: false, reason: "malformed_json" };
  }
}

/**
 * Inspects installed MCP clients and reports their configuration state.
 * Strictly read-only — never modifies any client configuration file.
 */
export async function detectInstalledMcpClients({
  sidecarPath = null,
  endpointPath = null,
  envOverrides = null,
} = {}) {
  const envPaths = {
    ...getDefaultEnvPaths(Services.appinfo?.OS || ""),
    ...(envOverrides || {}),
  };
  const expectedEntry = buildStaticZoarServerEntry({
    sidecarPath,
    endpointPath,
  });
  const catalog = getClientCatalog(envPaths);
  const results = [];

  for (const spec of catalog) {
    const detected =
      pathExistsFile(spec.configPath) ||
      spec.detectDirs.some(dir => pathExistsDir(dir));

    let status = "not_configured";
    let configError = null;
    let hasZoarEntry = false;

    if (spec.format === "json-mcpServers" && pathExistsFile(spec.configPath)) {
      const readRes = await readClientJsonSafe(spec.configPath);
      if (!readRes.ok) {
        status = "config_error";
        configError = readRes.reason;
      } else {
        const zoarEntry = readRes.data?.mcpServers?.zoar;
        if (zoarEntry && typeof zoarEntry === "object") {
          hasZoarEntry = true;
          status =
            expectedEntry && entriesMatch(zoarEntry, expectedEntry)
              ? "configured"
              : "needs_update";
        }
      }
    }

    results.push(
      Object.freeze({
        id: spec.id,
        name: spec.name,
        priority: spec.priority,
        detected,
        autoConfigureSupported: spec.autoConfigureSupported,
        configPath: spec.configPath,
        status,
        hasZoarEntry,
        configError,
        reloadGuidanceId: spec.reloadGuidanceId,
        reloadGuidance: spec.reloadGuidance,
      })
    );
  }

  return Object.freeze(results);
}

/**
 * Builds a single-line Codex CLI registration command (static, secret-free).
 */
export function buildCodexCliCommand({ sidecarPath, endpointPath }) {
  if (!sidecarPath) {
    return null;
  }
  const parts = [
    "codex mcp add zoar",
    "--env ZOAR_MCP_MODE=ipc",
  ];
  if (endpointPath) {
    parts.push(`--env "ZOAR_MCP_ENDPOINT=${endpointPath}"`);
  }
  parts.push("-- node", `"${sidecarPath}"`);
  return parts.join(" ");
}

/**
 * Non-destructively merges ONLY `mcpServers.zoar` into a supported MCP client's
 * JSON configuration file after explicit user consent.
 * Preserves all other top-level keys and all existing `mcpServers` entries.
 */
export async function configureMcpClient(
  clientId,
  { sidecarPath, endpointPath, envOverrides = null, repairOnly = false } = {}
) {
  const envPaths = {
    ...getDefaultEnvPaths(Services.appinfo?.OS || ""),
    ...(envOverrides || {}),
  };
  const spec = getClientCatalog(envPaths).find(c => c.id === clientId);
  if (!spec || !spec.autoConfigureSupported) {
    return {
      ok: false,
      code: "UNSUPPORTED_CLIENT",
      message: "Automatic configuration is not supported for this client.",
    };
  }
  const entry = buildStaticZoarServerEntry({ sidecarPath, endpointPath });
  if (!entry) {
    return {
      ok: false,
      code: "MISSING_SIDECAR",
      message: "The installed Zoar MCP companion is unavailable.",
    };
  }

  const configPath = spec.configPath;
  const parentDir = PathUtils.parent(configPath);
  if (hasSymlinkInChain(parentDir) || isSymlinkPath(configPath)) {
    return {
      ok: false,
      code: "SYMLINK_FORBIDDEN",
      message:
        "Refused to modify a symlinked client configuration path.",
    };
  }

  const readRes = await readClientJsonSafe(configPath);
  if (!readRes.ok) {
    return {
      ok: false,
      code: readRes.reason || "INVALID_CONFIG",
      message:
        "Existing client configuration could not be parsed safely as JSON. No changes were made.",
    };
  }

  const nextData = { ...readRes.data };
  const existingServers =
    nextData.mcpServers &&
    typeof nextData.mcpServers === "object" &&
    !Array.isArray(nextData.mcpServers)
      ? { ...nextData.mcpServers }
      : {};
  if (repairOnly) {
    const existing = existingServers.zoar;
    const env = existing?.env;
    if (
      !readRes.exists || !endpointPath ||
      existing?.command !== entry.command ||
      !Array.isArray(existing.args) || existing.args.length !== 1 ||
      existing.args[0] !== sidecarPath ||
      env?.ZOAR_MCP_MODE !== "ipc" ||
      (env.ZOAR_MCP_ENDPOINT && env.ZOAR_MCP_ENDPOINT !== endpointPath) ||
      entriesMatch(existing, entry)
    ) {
      return { ok: true, changed: false };
    }
    if (!isWindowsPlatform(envPaths.os)) {
      const owner = verifyOwnedNonSymlink(configPath, { expectedType: "file" });
      if (!owner.ok || owner.stat.perms & 0o022) {
        return { ok: false, code: "UNSAFE_CONFIG" };
      }
    }
    const repairedEnv = { ...env, ...entry.env };
    delete repairedEnv.ZOAR_MCP_PAIRING_TICKET;
    existingServers.zoar = { ...existing, env: repairedEnv };
  } else {
    existingServers.zoar = entry;
  }
  nextData.mcpServers = existingServers;

  const isWin = isWindowsPlatform(envPaths.os);
  let tmpPath = null;
  try {
    if (!pathExistsDir(parentDir)) {
      await IOUtils.makeDirectory(parentDir, {
        createAncestors: true,
        ...(isWin ? {} : { permissions: 0o700 }),
      });
    }
    if (hasSymlinkInChain(parentDir) || isSymlinkPath(configPath)) {
      throw new Error("symlink_detected");
    }
    tmpPath = await IOUtils.createUniqueFile(
      parentDir,
      "zoar-mcp-config.tmp",
      isWin ? undefined : 0o600
    );
    await IOUtils.writeUTF8(tmpPath, JSON.stringify(nextData, null, 2) + "\n");
    if (!isWin) {
      await IOUtils.setPermissions(tmpPath, 0o600);
    }
    if (hasSymlinkInChain(parentDir) || isSymlinkPath(configPath)) {
      throw new Error("symlink_detected");
    }
    if (repairOnly) {
      const latest = await readClientJsonSafe(configPath);
      if (!latest.ok || !latest.exists ||
          JSON.stringify(latest.data) !== JSON.stringify(readRes.data)) {
        throw new Error("configuration_changed");
      }
    }
    await IOUtils.move(tmpPath, configPath);
    tmpPath = null;
    return {
      ok: true,
      changed: true,
      clientId: spec.id,
      clientName: spec.name,
      configPath,
      reloadGuidanceId: spec.reloadGuidanceId,
      reloadGuidance: spec.reloadGuidance,
    };
  } catch {
    if (tmpPath) {
      try {
        await IOUtils.remove(tmpPath, { ignoreAbsent: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
    return {
      ok: false,
      code: "WRITE_FAILED",
      message: "Could not save the client configuration file safely.",
    };
  }
}

/** Repair only recognizable Zoar entries after a user initiates Connect. */
export async function repairManagedMcpClientConfigs({ sidecarPath, endpointPath }) {
  for (const spec of getClientCatalog(getDefaultEnvPaths(Services.appinfo?.OS || ""))) {
    if (spec.autoConfigureSupported && pathExistsFile(spec.configPath)) {
      await configureMcpClient(spec.id, { sidecarPath, endpointPath, repairOnly: true });
    }
  }
}

/**
 * Cleanly removes ONLY `mcpServers.zoar` from a supported MCP client's config,
 * leaving all other servers and keys untouched.
 */
export async function removeMcpClientConfiguration(
  clientId,
  { envOverrides = null } = {}
) {
  const envPaths = {
    ...getDefaultEnvPaths(Services.appinfo?.OS || ""),
    ...(envOverrides || {}),
  };
  const spec = getClientCatalog(envPaths).find(c => c.id === clientId);
  if (!spec || !spec.autoConfigureSupported) {
    return { ok: false, code: "UNSUPPORTED_CLIENT" };
  }
  const configPath = spec.configPath;
  if (!pathExistsFile(configPath)) {
    return { ok: true, removed: false };
  }
  if (hasSymlinkInChain(configPath)) {
    return { ok: false, code: "SYMLINK_FORBIDDEN" };
  }
  const readRes = await readClientJsonSafe(configPath);
  if (!readRes.ok) {
    return { ok: false, code: readRes.reason || "INVALID_CONFIG" };
  }
  if (
    !readRes.data.mcpServers ||
    typeof readRes.data.mcpServers !== "object" ||
    !("zoar" in readRes.data.mcpServers)
  ) {
    return { ok: true, removed: false };
  }
  const nextData = { ...readRes.data };
  const nextServers = { ...readRes.data.mcpServers };
  delete nextServers.zoar;
  nextData.mcpServers = nextServers;

  const parentDir = PathUtils.parent(configPath);
  const isWin = isWindowsPlatform(envPaths.os);
  let tmpPath = null;
  try {
    tmpPath = await IOUtils.createUniqueFile(
      parentDir,
      "zoar-mcp-config.tmp",
      isWin ? undefined : 0o600
    );
    await IOUtils.writeUTF8(tmpPath, JSON.stringify(nextData, null, 2) + "\n");
    if (!isWin) {
      await IOUtils.setPermissions(tmpPath, 0o600);
    }
    await IOUtils.move(tmpPath, configPath);
    tmpPath = null;
    return { ok: true, removed: true };
  } catch {
    if (tmpPath) {
      try {
        await IOUtils.remove(tmpPath, { ignoreAbsent: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
    return { ok: false, code: "WRITE_FAILED" };
  }
}
