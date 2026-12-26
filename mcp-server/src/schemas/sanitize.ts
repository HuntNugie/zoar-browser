/**
 * URL sanitization and bounded pagination cursor utilities.
 *
 * Security policy (TD-06 / M5-01):
 * - Only http: and https: URLs are surfaced.
 * - Embedded credentials (username/password), query strings, and fragments are
 *   always stripped so session tokens, OAuth codes, and secrets cannot leak.
 * - Internal or unsafe schemes (about:, chrome:, resource:, file:, javascript:,
 *   data:, blob:, moz-extension:) are redacted cleanly.
 */

import { ZoarMcpError } from "../errors/codes.js";

export interface SanitizedUrlResult {
  readonly sanitizedUrl: string;
  readonly origin: string;
  readonly redacted: boolean;
}

const INTERNAL_SCHEMES = new Set([
  "about:",
  "chrome:",
  "resource:",
  "moz-extension:",
  "view-source:",
]);

const MAX_URL_LENGTH = 2048;
const MAX_CURSOR_LENGTH = 64;
const MAX_OFFSET = 10_000;

export function sanitizeUrl(rawUrl: string): SanitizedUrlResult {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return {
      sanitizedUrl: "redacted:empty",
      origin: "redacted:empty",
      redacted: true,
    };
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    return {
      sanitizedUrl: "redacted:oversized",
      origin: "redacted:oversized",
      redacted: true,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      sanitizedUrl: "redacted:invalid",
      origin: "redacted:invalid",
      redacted: true,
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (INTERNAL_SCHEMES.has(protocol)) {
    return {
      sanitizedUrl: "redacted:internal",
      origin: "redacted:internal",
      redacted: true,
    };
  }

  if (protocol !== "http:" && protocol !== "https:") {
    return {
      sanitizedUrl: "redacted:unsupported",
      origin: "redacted:unsupported",
      redacted: true,
    };
  }

  const hadSensitiveParts =
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0;

  // Rebuild strictly from origin + pathname (dropping userinfo, query, fragment).
  const safePath = parsed.pathname || "/";
  return {
    sanitizedUrl: `${parsed.origin}${safePath}`,
    origin: parsed.origin,
    redacted: hadSensitiveParts,
  };
}

export function encodeCursor(offset: number): string {
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    throw new ZoarMcpError("INVALID_INPUT", "Invalid pagination offset.");
  }
  return Buffer.from(`v1:${offset}`, "utf8").toString("base64url");
}

export function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) {
    return 0;
  }
  if (cursor.length === 0 || cursor.length > MAX_CURSOR_LENGTH) {
    throw new ZoarMcpError("INVALID_INPUT", "Invalid pagination cursor.");
  }
  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new ZoarMcpError("INVALID_INPUT", "Malformed pagination cursor.");
  }
  const decoded = Buffer.from(cursor, "base64url").toString("utf8");
  const match = /^v1:(\d{1,5})$/.exec(decoded);
  if (!match || !match[1]) {
    throw new ZoarMcpError("INVALID_INPUT", "Malformed pagination cursor.");
  }
  const offset = Number.parseInt(match[1], 10);
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    throw new ZoarMcpError("INVALID_INPUT", "Pagination cursor out of bounds.");
  }
  return offset;
}
