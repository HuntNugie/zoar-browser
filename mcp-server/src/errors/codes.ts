/**
 * Safe error codes and structured tool-error formatting aligned with TD-06.
 * Never exposes internal stack traces, file paths, or secret material.
 */

import { redactDiagnosticText } from "../logging.js";

export const ZOAR_ERROR_CODES = [
  "BRIDGE_DISABLED",
  "EMERGENCY_STOP",
  "NOT_PAIRED",
  "NOT_FOUND",
  "PERMISSION_DENIED",
  "APPROVAL_REQUIRED",
  "USER_DENIED",
  "APPROVAL_EXPIRED",
  "RATE_LIMITED",
  "TARGET_STALE",
  "TAB_UNLOADED",
  "BUSY",
  "CANCELLED",
  "TIMEOUT",
  "INVALID_INPUT",
  "INTERNAL_ERROR",
] as const;

export type ZoarErrorCode = (typeof ZOAR_ERROR_CODES)[number];

export class ZoarMcpError extends Error {
  readonly code: ZoarErrorCode;
  readonly retryable: boolean;

  constructor(code: ZoarErrorCode, message: string, retryable = false) {
    super(redactDiagnosticText(message));
    this.name = "ZoarMcpError";
    this.code = code;
    this.retryable = retryable;
  }
}

export interface SafeErrorPayload {
  readonly ok: false;
  readonly error: {
    readonly code: ZoarErrorCode;
    readonly message: string;
    readonly retryable: boolean;
  };
}

export function normalizeError(err: unknown): SafeErrorPayload {
  if (err instanceof ZoarMcpError) {
    return {
      ok: false,
      error: {
        code: err.code,
        message: redactDiagnosticText(err.message),
        retryable: err.retryable,
      },
    };
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name: unknown }).name === "AbortError"
  ) {
    return {
      ok: false,
      error: {
        code: "CANCELLED",
        message: "Request was cancelled before completion.",
        retryable: true,
      },
    };
  }
  return {
    ok: false,
    error: {
      code: "INTERNAL_ERROR",
      message: "An unexpected sidecar error occurred.",
      retryable: false,
    },
  };
}

export function toToolErrorResult(err: unknown): {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
} {
  const payload = normalizeError(err);
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload) }],
  };
}
