/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Bounded length-prefixed binary framing & strict request schema validation
 * for Zoar Browser local IPC v1.
 *
 * Frame wire format:
 *   [4-byte uint32 big-endian payloadLength][UTF-8 JSON payload]
 *
 * Security invariant:
 *   `payloadLength` is validated against MAX_IPC_FRAME_BYTES (64 KiB) BEFORE
 *   allocating or buffering the payload bytes, preventing oversized frame
 *   memory exhaustion attacks.
 */

export const IPC_PROTOCOL_VERSION = 1;
export const MAX_IPC_FRAME_BYTES = 65_536; // 64 KiB strict upper bound
export const FRAME_HEADER_BYTES = 4;

const MAX_ID_LENGTH = 128;
const MAX_CURSOR_LENGTH = 64;
const MAX_LABEL_LENGTH = 64;
const MAX_VERSION_LENGTH = 32;
const MAX_CREDENTIAL_LENGTH = 128;
const MAX_NONCE_LENGTH = 64;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export const ALLOWED_IPC_OPS = Object.freeze(
  new Set([
    "pair.request",
    "connection.status",
    "connection.ping",
    "connection.disconnect",
    "permission.request",
    "metadata.workspace_list",
    "metadata.folder_list",
    "metadata.tab_list",
    "metadata.tab_get",
    "research.web_search",
    "research.tab_open",
    "research.tab_switch",
    "research.tab_close",
    "research.page_read",
    "research.page_search",
    "research.page_links",
    "research.page_screenshot",
    "research.page_extract",
    "research.page_scroll",
    "research.page_wait",
  ])
);

export const FORBIDDEN_MUTATION_OR_LEGACY_OPS = Object.freeze(
  new Set([
    "workspace_list",
    "folder_list",
    "tab_list",
    "tab_get",
    "workspace.list",
    "folder.list",
    "tab.list",
    "tab.get",
    "tab.open",
    "tab.close",
    "tab.select",
    "tab.move",
    "tab.pin",
    "tab.unload",
    "folder.create",
    "folder.rename",
    "folder.move",
    "folder.delete",
    "page.navigate",
    "page.snapshot",
    "page.screenshot",
    "page.eval",
  ])
);

export class IpcFrameError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "IpcFrameError";
    this.code = code;
  }
}

export function encodeIpcFrame(payloadObj) {
  const json = JSON.stringify(payloadObj);
  const body = encoder.encode(json);
  if (body.byteLength === 0 || body.byteLength > MAX_IPC_FRAME_BYTES) {
    throw new IpcFrameError(
      "INVALID_INPUT",
      `Outgoing IPC frame size (${body.byteLength}) exceeds limit (${MAX_IPC_FRAME_BYTES}).`
    );
  }
  const frame = new Uint8Array(FRAME_HEADER_BYTES + body.byteLength);
  const view = new DataView(frame.buffer, frame.byteOffset, FRAME_HEADER_BYTES);
  view.setUint32(0, body.byteLength, false);
  frame.set(body, FRAME_HEADER_BYTES);
  return frame;
}

/**
 * Incremental length-prefixed frame decoder with pre-allocation size checks.
 */
export class IpcFrameDecoder {
  #maxBytes;
  #headerBuf = new Uint8Array(FRAME_HEADER_BYTES);
  #headerFilled = 0;
  #expectedBodyLen = -1;
  #bodyBuf = null;
  #bodyFilled = 0;

  constructor(maxBytes = MAX_IPC_FRAME_BYTES) {
    this.#maxBytes = maxBytes;
  }

  get hasPartialFrame() {
    return this.#headerFilled > 0 || this.#expectedBodyLen >= 0;
  }

  reset() {
    this.#headerFilled = 0;
    this.#expectedBodyLen = -1;
    this.#bodyBuf = null;
    this.#bodyFilled = 0;
  }

  /**
   * Feeds a raw byte chunk and returns an array of decoded JSON values.
   * Throws IpcFrameError immediately if header declares 0 or > maxBytes,
   * BEFORE allocating a payload buffer.
   */
  push(chunk) {
    const bytes =
      chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
    const messages = [];
    let offset = 0;

    while (offset < bytes.byteLength) {
      if (this.#expectedBodyLen < 0) {
        const need = FRAME_HEADER_BYTES - this.#headerFilled;
        const take = Math.min(need, bytes.byteLength - offset);
        this.#headerBuf.set(bytes.subarray(offset, offset + take), this.#headerFilled);
        this.#headerFilled += take;
        offset += take;

        if (this.#headerFilled === FRAME_HEADER_BYTES) {
          const view = new DataView(
            this.#headerBuf.buffer,
            this.#headerBuf.byteOffset,
            FRAME_HEADER_BYTES
          );
          const declaredLen = view.getUint32(0, false);
          this.#headerFilled = 0;

          if (declaredLen === 0 || declaredLen > this.#maxBytes) {
            this.reset();
            throw new IpcFrameError(
              "INVALID_INPUT",
              `IPC frame length ${declaredLen} outside allowed range 1..${this.#maxBytes}.`
            );
          }
          // Safe to allocate only AFTER declaredLen <= maxBytes is verified.
          this.#expectedBodyLen = declaredLen;
          this.#bodyBuf = new Uint8Array(declaredLen);
          this.#bodyFilled = 0;
        }
      } else {
        const need = this.#expectedBodyLen - this.#bodyFilled;
        const take = Math.min(need, bytes.byteLength - offset);
        this.#bodyBuf.set(bytes.subarray(offset, offset + take), this.#bodyFilled);
        this.#bodyFilled += take;
        offset += take;

        if (this.#bodyFilled === this.#expectedBodyLen) {
          const completed = this.#bodyBuf;
          this.reset();
          let text;
          try {
            text = decoder.decode(completed);
          } catch {
            throw new IpcFrameError(
              "INVALID_INPUT",
              "IPC frame payload is not valid UTF-8."
            );
          }
          let parsed;
          try {
            parsed = JSON.parse(text);
          } catch {
            throw new IpcFrameError(
              "INVALID_INPUT",
              "IPC frame payload is malformed JSON."
            );
          }
          messages.push(parsed);
        }
      }
    }

    return messages;
  }
}

function isNonEmptyBoundedString(val, maxLen, pattern = null) {
  if (typeof val !== "string") {
    return false;
  }
  if (val.length === 0 || val.length > maxLen) {
    return false;
  }
  if (pattern && !pattern.test(val)) {
    return false;
  }
  return true;
}

export function sanitizeClaimedLabel(raw) {
  if (typeof raw !== "string") {
    return "";
  }
  // Strip control characters and collapse whitespace cleanly.
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LABEL_LENGTH);
}

const ID_RE = /^[a-zA-Z0-9._:-]+$/;
const HEX_TOKEN_RE = /^[a-fA-F0-9]+$/;

/**
 * Validates an incoming IPC v1 message strictly against allowed operations.
 * Returns { ok: true, request } or { ok: false, code, message, id }.
 */
export function validateIpcRequest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      id: null,
      code: "INVALID_INPUT",
      message: "IPC request must be a JSON object.",
    };
  }

  const id = isNonEmptyBoundedString(raw.id, MAX_ID_LENGTH, ID_RE)
    ? raw.id
    : null;
  if (!id) {
    return {
      ok: false,
      id: null,
      code: "INVALID_INPUT",
      message: "Missing or invalid request id.",
    };
  }

  if (raw.v !== IPC_PROTOCOL_VERSION) {
    return {
      ok: false,
      id,
      code: "INVALID_INPUT",
      message: `Unsupported IPC protocol version (expected ${IPC_PROTOCOL_VERSION}).`,
    };
  }

  if (typeof raw.op !== "string" || raw.op.length === 0 || raw.op.length > 64) {
    return {
      ok: false,
      id,
      code: "INVALID_INPUT",
      message: "Missing or invalid IPC operation.",
    };
  }

  if (FORBIDDEN_MUTATION_OR_LEGACY_OPS.has(raw.op)) {
    return {
      ok: false,
      id,
      code: "PERMISSION_DENIED",
      message: `Operation '${raw.op}' is not permitted in Zoar P0 read-only metadata IPC.`,
    };
  }

  if (!ALLOWED_IPC_OPS.has(raw.op)) {
    return {
      ok: false,
      id,
      code: "INVALID_INPUT",
      message: `Unsupported IPC operation: ${raw.op}`,
    };
  }

  if (raw.op === "pair.request") {
    const allowedKeys = new Set([
      "v",
      "id",
      "op",
      "clientLabel",
      "clientVersion",
      "requestedCapabilities",
      "instanceId",
      "pairingTicket",
    ]);
    for (const k of Object.keys(raw)) {
      if (!allowedKeys.has(k)) {
        return {
          ok: false,
          id,
          code: "INVALID_INPUT",
          message: `Unexpected field in pair.request: ${k}`,
        };
      }
    }
    const clientLabel = sanitizeClaimedLabel(raw.clientLabel);
    if (!clientLabel) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "pair.request requires a non-empty claimed clientLabel.",
      };
    }
    const clientVersion =
      raw.clientVersion === undefined
        ? "unknown"
        : isNonEmptyBoundedString(raw.clientVersion, MAX_VERSION_LENGTH)
          ? sanitizeClaimedLabel(raw.clientVersion)
          : null;
    if (!clientVersion) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "Invalid clientVersion.",
      };
    }
    if (
      !Array.isArray(raw.requestedCapabilities) ||
      raw.requestedCapabilities.length === 0 ||
      raw.requestedCapabilities.length > 4 ||
      !raw.requestedCapabilities.every(
        c => typeof c === "string" && c.length > 0 && c.length <= 32
      )
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "pair.request requires bounded requestedCapabilities array.",
      };
    }
    if (
      raw.instanceId !== undefined &&
      !isNonEmptyBoundedString(raw.instanceId, MAX_ID_LENGTH, ID_RE)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "Invalid instanceId format.",
      };
    }
    if (raw.pairingTicket !== undefined &&
        !isNonEmptyBoundedString(raw.pairingTicket, 32, /^[a-f0-9]{32}$/)) {
      return { ok: false, id, code: "INVALID_INPUT", message: "Invalid pairing ticket." };
    }
    return {
      ok: true,
      request: Object.freeze({
        v: IPC_PROTOCOL_VERSION,
        id,
        op: "pair.request",
        clientLabel,
        clientVersion,
        requestedCapabilities: Object.freeze([...raw.requestedCapabilities]),
        instanceId: raw.instanceId ?? null,
        pairingTicket: raw.pairingTicket ?? null,
      }),
    };
  }

  // Authenticated operations: connection.*, permission.request, metadata.*, research.*
  const isParamOp =
    raw.op === "permission.request" ||
    raw.op.startsWith("metadata.") ||
    raw.op.startsWith("research.");
  const allowedKeys = isParamOp
    ? new Set(["v", "id", "op", "auth", "params"])
    : new Set(["v", "id", "op", "auth"]);
  for (const k of Object.keys(raw)) {
    if (!allowedKeys.has(k)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: `Unexpected field in ${raw.op}: ${k}`,
      };
    }
  }
  const auth = raw.auth;
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) {
    return {
      ok: false,
      id,
      code: "NOT_PAIRED",
      message: "Missing authentication block.",
    };
  }
  const allowedAuthKeys = new Set([
    "agentId",
    "credential",
    "instanceId",
    "nonce",
    "timestamp",
  ]);
  for (const k of Object.keys(auth)) {
    if (!allowedAuthKeys.has(k)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: `Unexpected auth field: ${k}`,
      };
    }
  }
  if (
    !isNonEmptyBoundedString(auth.agentId, MAX_ID_LENGTH, ID_RE) ||
    !isNonEmptyBoundedString(auth.credential, MAX_CREDENTIAL_LENGTH, HEX_TOKEN_RE) ||
    !isNonEmptyBoundedString(auth.instanceId, MAX_ID_LENGTH, ID_RE) ||
    !isNonEmptyBoundedString(auth.nonce, MAX_NONCE_LENGTH, ID_RE)
  ) {
    return {
      ok: false,
      id,
      code: "PERMISSION_DENIED",
      message: "Invalid or incomplete authentication credentials.",
    };
  }
  const timestamp =
    auth.timestamp === undefined
      ? null
      : typeof auth.timestamp === "number" && Number.isFinite(auth.timestamp)
        ? auth.timestamp
        : NaN;
  if (Number.isNaN(timestamp)) {
    return {
      ok: false,
      id,
      code: "INVALID_INPUT",
      message: "Invalid auth timestamp.",
    };
  }

  let validatedParams = null;
  if (isParamOp) {
    const paramsResult = validateOpParams(raw.op, raw.params, id);
    if (!paramsResult.ok) {
      return paramsResult;
    }
    validatedParams = paramsResult.params;
  }

  return {
    ok: true,
    request: Object.freeze({
      v: IPC_PROTOCOL_VERSION,
      id,
      op: raw.op,
      auth: Object.freeze({
        agentId: auth.agentId,
        credential: auth.credential,
        instanceId: auth.instanceId,
        nonce: auth.nonce,
        timestamp,
      }),
      ...(validatedParams !== null ? { params: validatedParams } : {}),
    }),
  };
}

const CURSOR_RE = /^[A-Za-z0-9_-]+$/;
const RESIDENCY_SET = new Set(["active", "loaded", "unloaded"]);

function rejectUnexpectedKeys(obj, allowed, id, op) {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: `Unexpected parameter '${k}' in ${op}.`,
      };
    }
  }
  return null;
}

function validateOptionalLimit(val, max, id) {
  if (val === undefined) {
    return { ok: true, value: undefined };
  }
  if (!Number.isInteger(val) || val < 1 || val > max) {
    return {
      ok: false,
      id,
      code: "INVALID_INPUT",
      message: `limit must be an integer between 1 and ${max}.`,
    };
  }
  return { ok: true, value: val };
}

function validateOptionalCursor(val, id) {
  if (val === undefined) {
    return { ok: true, value: undefined };
  }
  if (!isNonEmptyBoundedString(val, MAX_CURSOR_LENGTH, CURSOR_RE)) {
    return {
      ok: false,
      id,
      code: "INVALID_INPUT",
      message: "Invalid pagination cursor format.",
    };
  }
  return { ok: true, value: val };
}

function validateOpParams(op, rawParams, id) {
  const p = rawParams === undefined ? {} : rawParams;
  if (!p || typeof p !== "object" || Array.isArray(p)) {
    return {
      ok: false,
      id,
      code: "INVALID_INPUT",
      message: `${op} params must be a JSON object.`,
    };
  }

  if (op === "permission.request") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["requestedCapabilities", "requestedDurationMs"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (
      !Array.isArray(p.requestedCapabilities) ||
      p.requestedCapabilities.length === 0 ||
      p.requestedCapabilities.length > 7 ||
      !p.requestedCapabilities.every(
        c => typeof c === "string" && c.length > 0 && c.length <= 48
      )
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "permission.request requires 1..7 requestedCapabilities.",
      };
    }
    if (
      p.requestedDurationMs !== undefined &&
      (typeof p.requestedDurationMs !== "number" ||
        !Number.isFinite(p.requestedDurationMs) ||
        p.requestedDurationMs <= 0)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "requestedDurationMs must be a positive number.",
      };
    }
    return {
      ok: true,
      params: Object.freeze({
        requestedCapabilities: Object.freeze([...p.requestedCapabilities]),
        ...(p.requestedDurationMs !== undefined
          ? { requestedDurationMs: p.requestedDurationMs }
          : {}),
      }),
    };
  }

  if (op === "metadata.workspace_list") {
    const err = rejectUnexpectedKeys(p, new Set(["limit", "cursor"]), id, op);
    if (err) {
      return err;
    }
    const lim = validateOptionalLimit(p.limit, 50, id);
    if (!lim.ok) {
      return lim;
    }
    const cur = validateOptionalCursor(p.cursor, id);
    if (!cur.ok) {
      return cur;
    }
    return {
      ok: true,
      params: Object.freeze({ limit: lim.value, cursor: cur.value }),
    };
  }

  if (op === "metadata.folder_list") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["workspaceId", "parentFolderId", "includeEmpty", "limit", "cursor"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.workspaceId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "folder_list requires a valid workspaceId.",
      };
    }
    if (
      p.parentFolderId !== undefined &&
      p.parentFolderId !== null &&
      !isNonEmptyBoundedString(p.parentFolderId, MAX_ID_LENGTH, ID_RE)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "Invalid parentFolderId.",
      };
    }
    if (p.includeEmpty !== undefined && typeof p.includeEmpty !== "boolean") {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "includeEmpty must be boolean.",
      };
    }
    const lim = validateOptionalLimit(p.limit, 100, id);
    if (!lim.ok) {
      return lim;
    }
    const cur = validateOptionalCursor(p.cursor, id);
    if (!cur.ok) {
      return cur;
    }
    return {
      ok: true,
      params: Object.freeze({
        workspaceId: p.workspaceId,
        parentFolderId: p.parentFolderId,
        includeEmpty: p.includeEmpty,
        limit: lim.value,
        cursor: cur.value,
      }),
    };
  }

  if (op === "metadata.tab_list") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["workspaceId", "folderId", "pinned", "residency", "limit", "cursor"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (
      p.workspaceId !== undefined &&
      !isNonEmptyBoundedString(p.workspaceId, MAX_ID_LENGTH, ID_RE)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "Invalid workspaceId.",
      };
    }
    if (
      p.folderId !== undefined &&
      p.folderId !== null &&
      !isNonEmptyBoundedString(p.folderId, MAX_ID_LENGTH, ID_RE)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "Invalid folderId.",
      };
    }
    if (p.pinned !== undefined && typeof p.pinned !== "boolean") {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "pinned must be boolean.",
      };
    }
    if (p.residency !== undefined && !RESIDENCY_SET.has(p.residency)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "Invalid residency filter.",
      };
    }
    const lim = validateOptionalLimit(p.limit, 50, id);
    if (!lim.ok) {
      return lim;
    }
    const cur = validateOptionalCursor(p.cursor, id);
    if (!cur.ok) {
      return cur;
    }
    return {
      ok: true,
      params: Object.freeze({
        workspaceId: p.workspaceId,
        folderId: p.folderId,
        pinned: p.pinned,
        residency: p.residency,
        limit: lim.value,
        cursor: cur.value,
      }),
    };
  }

  if (op === "metadata.tab_get") {
    const err = rejectUnexpectedKeys(p, new Set(["tabId"]), id, op);
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "tab_get requires a valid tabId.",
      };
    }
    return {
      ok: true,
      params: Object.freeze({ tabId: p.tabId }),
    };
  }

  if (op === "research.web_search") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["query", "limit", "safeSearch"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    const query =
      typeof p.query === "string" ? sanitizeClaimedLabel(p.query) : "";
    if (!query || p.query.trim().length > 300) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "web_search requires a non-empty query (max 300 chars).",
      };
    }
    const rawQuery = p.query.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim();
    const lim = validateOptionalLimit(p.limit, 10, id);
    if (!lim.ok) {
      return lim;
    }
    if (
      p.safeSearch !== undefined &&
      p.safeSearch !== "strict" &&
      p.safeSearch !== "moderate"
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "safeSearch must be 'strict' or 'moderate'.",
      };
    }
    return {
      ok: true,
      params: Object.freeze({
        query: rawQuery,
        limit: lim.value,
        safeSearch: p.safeSearch,
      }),
    };
  }

  if (op === "research.tab_open") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["url", "workspaceId", "active", "waitForLoad"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (
      typeof p.url !== "string" ||
      p.url.trim().length === 0 ||
      p.url.trim().length > 2048
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "tab_open requires a valid http/https url (max 2048 chars).",
      };
    }
    if (
      p.workspaceId !== undefined &&
      !isNonEmptyBoundedString(p.workspaceId, MAX_ID_LENGTH, ID_RE)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "Invalid workspaceId.",
      };
    }
    if (p.active !== undefined && typeof p.active !== "boolean") {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "active must be boolean.",
      };
    }
    if (p.waitForLoad !== undefined && typeof p.waitForLoad !== "boolean") {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "waitForLoad must be boolean.",
      };
    }
    return {
      ok: true,
      params: Object.freeze({
        url: p.url.trim(),
        workspaceId: p.workspaceId,
        active: p.active,
        waitForLoad: p.waitForLoad,
      }),
    };
  }

  if (op === "research.tab_switch" || op === "research.tab_close") {
    const err = rejectUnexpectedKeys(p, new Set(["tabId"]), id, op);
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: `${op} requires a valid tabId.`,
      };
    }
    return {
      ok: true,
      params: Object.freeze({ tabId: p.tabId }),
    };
  }

  if (op === "research.page_read") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["tabId", "maxChars", "includeHeadings"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_read requires a valid tabId.",
      };
    }
    if (
      p.maxChars !== undefined &&
      (!Number.isInteger(p.maxChars) || p.maxChars < 200 || p.maxChars > 24_000)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "maxChars must be an integer between 200 and 24000.",
      };
    }
    if (
      p.includeHeadings !== undefined &&
      typeof p.includeHeadings !== "boolean"
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "includeHeadings must be boolean.",
      };
    }
    return {
      ok: true,
      params: Object.freeze({
        tabId: p.tabId,
        maxChars: p.maxChars,
        includeHeadings: p.includeHeadings,
      }),
    };
  }

  if (op === "research.page_search") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["tabId", "query", "caseSensitive", "maxMatches"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_search requires a valid tabId.",
      };
    }
    if (
      typeof p.query !== "string" ||
      p.query.trim().length === 0 ||
      p.query.trim().length > 200
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_search requires a non-empty query (max 200 chars).",
      };
    }
    if (
      p.caseSensitive !== undefined &&
      typeof p.caseSensitive !== "boolean"
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "caseSensitive must be boolean.",
      };
    }
    const maxM = validateOptionalLimit(p.maxMatches, 25, id);
    if (!maxM.ok) {
      return maxM;
    }
    return {
      ok: true,
      params: Object.freeze({
        tabId: p.tabId,
        query: p.query.trim(),
        caseSensitive: p.caseSensitive,
        maxMatches: maxM.value,
      }),
    };
  }

  if (op === "research.page_links") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["tabId", "filter", "sameOriginOnly", "limit"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_links requires a valid tabId.",
      };
    }
    if (
      p.filter !== undefined &&
      (typeof p.filter !== "string" || p.filter.length > 120)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "filter must be a string up to 120 chars.",
      };
    }
    if (
      p.sameOriginOnly !== undefined &&
      typeof p.sameOriginOnly !== "boolean"
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "sameOriginOnly must be boolean.",
      };
    }
    const lim = validateOptionalLimit(p.limit, 50, id);
    if (!lim.ok) {
      return lim;
    }
    return {
      ok: true,
      params: Object.freeze({
        tabId: p.tabId,
        filter: p.filter,
        sameOriginOnly: p.sameOriginOnly,
        limit: lim.value,
      }),
    };
  }

  if (op === "research.page_screenshot") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["tabId", "quality", "maxWidth"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_screenshot requires a valid tabId.",
      };
    }
    if (
      p.quality !== undefined &&
      (!Number.isInteger(p.quality) || p.quality < 30 || p.quality > 85)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "quality must be an integer between 30 and 85.",
      };
    }
    if (
      p.maxWidth !== undefined &&
      (!Number.isInteger(p.maxWidth) || p.maxWidth < 320 || p.maxWidth > 1280)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "maxWidth must be an integer between 320 and 1280.",
      };
    }
    return {
      ok: true,
      params: Object.freeze({
        tabId: p.tabId,
        quality: p.quality,
        maxWidth: p.maxWidth,
      }),
    };
  }

  if (op === "research.page_extract") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["tabId", "mode", "maxItems"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_extract requires a valid tabId.",
      };
    }
    const validModes = new Set([
      "all",
      "meta",
      "headings",
      "tables",
      "lists",
      "jsonld",
    ]);
    if (p.mode !== undefined && !validModes.has(p.mode)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "Invalid extract mode.",
      };
    }
    const maxI = validateOptionalLimit(p.maxItems, 30, id);
    if (!maxI.ok) {
      return maxI;
    }
    return {
      ok: true,
      params: Object.freeze({
        tabId: p.tabId,
        mode: p.mode,
        maxItems: maxI.value,
      }),
    };
  }

  if (op === "research.page_scroll") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["tabId", "direction", "amountPx"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_scroll requires a valid tabId.",
      };
    }
    const validDirs = new Set(["down", "up", "top", "bottom"]);
    if (p.direction !== undefined && !validDirs.has(p.direction)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "direction must be one of down, up, top, bottom.",
      };
    }
    if (
      p.amountPx !== undefined &&
      (!Number.isInteger(p.amountPx) || p.amountPx < 50 || p.amountPx > 4000)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "amountPx must be an integer between 50 and 4000.",
      };
    }
    return {
      ok: true,
      params: Object.freeze({
        tabId: p.tabId,
        direction: p.direction,
        amountPx: p.amountPx,
      }),
    };
  }

  if (op === "research.page_wait") {
    const err = rejectUnexpectedKeys(
      p,
      new Set(["tabId", "condition", "text", "timeoutMs"]),
      id,
      op
    );
    if (err) {
      return err;
    }
    if (!isNonEmptyBoundedString(p.tabId, MAX_ID_LENGTH, ID_RE)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_wait requires a valid tabId.",
      };
    }
    const validConds = new Set(["load", "text", "idle"]);
    if (p.condition !== undefined && !validConds.has(p.condition)) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "condition must be one of load, text, idle.",
      };
    }
    if (
      p.text !== undefined &&
      (typeof p.text !== "string" ||
        p.text.trim().length === 0 ||
        p.text.trim().length > 200)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "text must be a non-empty string up to 200 chars.",
      };
    }
    if (p.condition === "text" && !p.text) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "page_wait with condition='text' requires a text parameter.",
      };
    }
    if (
      p.timeoutMs !== undefined &&
      (!Number.isInteger(p.timeoutMs) ||
        p.timeoutMs < 200 ||
        p.timeoutMs > 15_000)
    ) {
      return {
        ok: false,
        id,
        code: "INVALID_INPUT",
        message: "timeoutMs must be an integer between 200 and 15000.",
      };
    }
    return {
      ok: true,
      params: Object.freeze({
        tabId: p.tabId,
        condition: p.condition,
        text: p.text?.trim(),
        timeoutMs: p.timeoutMs,
      }),
    };
  }

  return {
    ok: false,
    id,
    code: "INVALID_INPUT",
    message: `Unsupported IPC operation: ${op}`,
  };
}
