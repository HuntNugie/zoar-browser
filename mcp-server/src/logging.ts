/**
 * Stderr-only diagnostic logger for Zoar MCP sidecar.
 *
 * Protocol invariant: stdout is strictly reserved for MCP JSON-RPC frames.
 * Diagnostic logs MUST ONLY go to stderr and MUST redact sensitive tokens.
 */

export type LogLevel = "info" | "warn" | "error";

const SECRET_PATTERNS: readonly RegExp[] = [
  /(bearer\s+)[a-z0-9._~+/=-]+/gi,
  /([?&](?:token|key|secret|auth|session|password|passwd|apikey|api_key|credential)=)[^&\s#]+/gi,
  /("?(?:credential|token|secret|password)"?\s*[:=]\s*"?)[^"\s,}]+/gi,
  /([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]+):([^@/\s]+)@/gi,
  /\b([a-f0-9]{32,})\b/gi,
];

export function redactDiagnosticText(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match, prefix?: string) =>
      prefix && prefix !== match ? `${prefix}[REDACTED]` : "[REDACTED]"
    );
  }
  return out.replace(/[\r\n]+/g, " ").slice(0, 512);
}

export function logDiagnostic(
  level: LogLevel,
  event: string,
  meta?: Record<string, string | number | boolean | null | undefined>
): void {
  const payload: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    component: "zoar-mcp-sidecar",
    event: redactDiagnosticText(event),
  };
  if (meta) {
    for (const [key, value] of Object.entries(meta)) {
      if (value !== undefined) {
        payload[key] =
          typeof value === "string" ? redactDiagnosticText(value) : value;
      }
    }
  }
  process.stderr.write(`${JSON.stringify(payload)}\n`);
}
