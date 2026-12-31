/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Local-first, remote-ready MCP transport adapter boundary (M6-02).
 *
 * Separates concrete OS IPC transport implementations from the MCP gateway
 * core (session management, pairing, permission gateway, audit log, and
 * Emergency Stop).
 *
 * Supported V1 local transports:
 * - Linux x86-64: Unix domain socket (`UnixSocketTransport`)
 * - Windows x86-64: Native named pipe helper (`WindowsPipeTransport`)
 *
 * Remote-ready boundary:
 * - `StreamableHttpTransportBoundary` defines the interface contract for a
 *   future authenticated Streamable HTTP transport, but is intentionally
 *   DISABLED in V1 (zero HTTP listeners, zero public/remote exposure).
 */

import {
  UnixSocketTransport,
  cleanupStaleRuntimeFiles as cleanupPosixStaleRuntimeFiles,
} from "moz-src:///browser/components/zoar/mcp/LocalTransport.sys.mjs";
import {
  WindowsPipeTransport,
  cleanupStaleWindowsRuntimeFiles,
} from "moz-src:///browser/components/zoar/mcp/WindowsPipeTransport.sys.mjs";

export const TRANSPORT_KINDS = Object.freeze({
  UNIX: "unix",
  WIN32_NAMED_PIPE: "win32-named-pipe",
  STREAMABLE_HTTP: "streamable-http",
});

export function getHostPlatformTransportKind(os = Services.appinfo?.OS || "") {
  if (os === "WINNT") {
    return TRANSPORT_KINDS.WIN32_NAMED_PIPE;
  }
  return TRANSPORT_KINDS.UNIX;
}

/**
 * Future remote transport contract stub — strictly disabled in V1.
 * No socket, HTTP server, or network listener is created.
 */
export class StreamableHttpTransportBoundary {
  get kind() {
    return TRANSPORT_KINDS.STREAMABLE_HTTP;
  }

  get enabledInV1() {
    return false;
  }

  get running() {
    return false;
  }

  getDescriptor() {
    return null;
  }

  async start() {
    const err = new Error(
      "Authenticated Streamable HTTP transport is not enabled in Zoar Browser V1."
    );
    err.code = "PERMISSION_DENIED";
    throw err;
  }

  stop() {}
}

/**
 * Creates the platform-appropriate local IPC transport adapter.
 * Never instantiates a remote/public network transport in V1.
 */
export function createLocalTransportAdapter(options, { os = Services.appinfo?.OS || "" } = {}) {
  const kind = getHostPlatformTransportKind(os);
  if (kind === TRANSPORT_KINDS.WIN32_NAMED_PIPE) {
    return new WindowsPipeTransport(options);
  }
  return new UnixSocketTransport(options);
}

/**
 * Runs platform-appropriate startup crash-artifact cleanup without enabling
 * the bridge or recovering credentials.
 */
export async function cleanupStaleTransportFiles(
  profileDir,
  { os = Services.appinfo?.OS || "" } = {}
) {
  if (os === "WINNT") {
    return await cleanupStaleWindowsRuntimeFiles(profileDir);
  }
  return await cleanupPosixStaleRuntimeFiles(profileDir);
}
