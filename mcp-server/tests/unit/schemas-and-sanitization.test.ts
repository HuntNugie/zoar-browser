import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ZoarMcpError,
  normalizeError,
  toToolErrorResult,
} from "../../src/errors/codes.js";
import { redactDiagnosticText } from "../../src/logging.js";
import {
  FolderListInputSchema,
  TabGetInputSchema,
  TabListInputSchema,
  WorkspaceListInputSchema,
  ZoarStatusInputSchema,
} from "../../src/schemas/contracts.js";
import {
  decodeCursor,
  encodeCursor,
  sanitizeUrl,
} from "../../src/schemas/sanitize.js";

test("sanitizeUrl strips credentials, query strings, and fragments on HTTP(S)", () => {
  const res = sanitizeUrl(
    "https://alice:supersecret@docs.example.com/path/page?token=abc123&k=v#access_token=xyz"
  );
  assert.equal(res.sanitizedUrl, "https://docs.example.com/path/page");
  assert.equal(res.origin, "https://docs.example.com");
  assert.equal(res.redacted, true);
  assert.ok(!res.sanitizedUrl.includes("alice"));
  assert.ok(!res.sanitizedUrl.includes("supersecret"));
  assert.ok(!res.sanitizedUrl.includes("token"));
  assert.ok(!res.sanitizedUrl.includes("access_token"));
});

test("sanitizeUrl redacts internal and unsafe schemes", () => {
  for (const url of [
    "about:zoar-settings#general",
    "chrome://browser/content/browser.xhtml",
    "resource://gre/modules/AppConstants.sys.mjs",
    "moz-extension://1234/popup.html",
  ]) {
    const res = sanitizeUrl(url);
    assert.equal(res.sanitizedUrl, "redacted:internal");
    assert.equal(res.origin, "redacted:internal");
    assert.equal(res.redacted, true);
  }

  for (const url of [
    "file:///home/user/.mozilla/firefox/cookies.sqlite",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "blob:https://example.com/uuid",
  ]) {
    const res = sanitizeUrl(url);
    assert.equal(res.sanitizedUrl, "redacted:unsupported");
    assert.equal(res.redacted, true);
  }

  assert.equal(sanitizeUrl("").sanitizedUrl, "redacted:empty");
  assert.equal(
    sanitizeUrl(`https://example.com/${"a".repeat(3000)}`).sanitizedUrl,
    "redacted:oversized"
  );
  assert.equal(sanitizeUrl("not a url").sanitizedUrl, "redacted:invalid");
});

test("cursor encode/decode enforces strict bounds and rejects malformed cursors", () => {
  const encoded = encodeCursor(40);
  assert.equal(decodeCursor(encoded), 40);
  assert.equal(decodeCursor(undefined), 0);

  for (const bad of [
    "",
    "!!!invalid!!!",
    "a".repeat(100),
    Buffer.from("v2:10").toString("base64url"),
    Buffer.from("v1:-1").toString("base64url"),
    Buffer.from("v1:999999").toString("base64url"),
  ]) {
    assert.throws(() => decodeCursor(bad), ZoarMcpError);
  }
});

test("P0 input schemas reject missing args, wrong types, oversized inputs, and forbidden/mutation keys", () => {
  // Missing required arguments
  assert.equal(FolderListInputSchema.safeParse({}).success, false);
  assert.equal(TabGetInputSchema.safeParse({}).success, false);

  // Wrong types
  assert.equal(WorkspaceListInputSchema.safeParse({ limit: "10" }).success, false);
  assert.equal(TabListInputSchema.safeParse({ pinned: "true" }).success, false);
  assert.equal(TabListInputSchema.safeParse({ residency: "hidden" }).success, false);
  assert.equal(FolderListInputSchema.safeParse({ workspaceId: 42 }).success, false);

  // Oversized inputs and out-of-range limits
  assert.equal(
    TabGetInputSchema.safeParse({ tabId: "t".repeat(200) }).success,
    false
  );
  assert.equal(
    FolderListInputSchema.safeParse({ workspaceId: "w".repeat(200) }).success,
    false
  );
  assert.equal(TabListInputSchema.safeParse({ limit: 0 }).success, false);
  assert.equal(TabListInputSchema.safeParse({ limit: 51 }).success, false);
  assert.equal(WorkspaceListInputSchema.safeParse({ limit: 51 }).success, false);
  assert.equal(
    FolderListInputSchema.safeParse({ workspaceId: "ws-focus-product", limit: 101 })
      .success,
    false
  );

  // Forbidden / mutation keys rejected by strictObject
  assert.equal(
    ZoarStatusInputSchema.safeParse({ readProfile: true }).success,
    false
  );
  assert.equal(
    TabListInputSchema.safeParse({ includePrivate: true }).success,
    false
  );
  assert.equal(
    TabListInputSchema.safeParse({ readCookies: true }).success,
    false
  );
  assert.equal(
    TabListInputSchema.safeParse({ readHistory: true }).success,
    false
  );
  assert.equal(
    TabGetInputSchema.safeParse({
      tabId: "tab-001-pinned-active",
      executeScript: "document.cookie",
    }).success,
    false
  );
  assert.equal(
    TabGetInputSchema.safeParse({
      tabId: "tab-001-pinned-active",
      close: true,
    }).success,
    false
  );
});

test("error normalization and diagnostic redaction never leak stack traces or secrets", () => {
  const err = new Error("Bearer secret_tok_999 failed at /home/user/file.ts:12");
  const normalized = normalizeError(err);
  assert.equal(normalized.ok, false);
  assert.equal(normalized.error.code, "INTERNAL_ERROR");
  assert.ok(!normalized.error.message.includes("secret_tok_999"));
  assert.ok(!normalized.error.message.includes("/home/user"));

  const toolErr = toToolErrorResult(
    new ZoarMcpError("INVALID_INPUT", "Bad query ?token=mysecretvalue")
  );
  assert.equal(toolErr.isError, true);
  assert.ok(!toolErr.content[0]!.text.includes("mysecretvalue"));
  assert.ok(!toolErr.content[0]!.text.includes("at "));

  const redacted = redactDiagnosticText(
    "https://admin:pw123@example.com/a?api_key=xyz987 Bearer tok_abc"
  );
  assert.ok(!redacted.includes("pw123"));
  assert.ok(!redacted.includes("xyz987"));
  assert.ok(!redacted.includes("tok_abc"));
});

test("static security boundary: sidecar src/ has zero profile/network/shell/stdout-log primitives", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // Compiled test runs from dist/tests/unit -> source is at ../../../src
  const srcRoot = path.resolve(here, "../../../src");

  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".ts")) {
        files.push(full);
      }
    }
  };
  walk(srcRoot);
  assert.ok(files.length >= 8, "Expected TypeScript source files in src/");

  const forbiddenPatterns: ReadonlyArray<
    readonly [string, RegExp, readonly string[]]
  > = [
    ["filesystem access", /from\s+["'](?:node:)?fs(?:\/promises)?["']/, ["client/endpoint.ts"]],
    ["filesystem writes", /\b(?:writeFile|appendFile|rmSync|unlinkSync)\b/, []],
    ["TCP/IPC socket", /from\s+["'](?:node:)?net["']/, ["client/ipc-transport.ts"]],
    ["listening socket", /\.(?:listen|createServer)\s*\(/, []],
    ["HTTP server/client", /from\s+["'](?:node:)?https?["']/, []],
    ["UDP socket", /from\s+["'](?:node:)?dgram["']/, []],
    ["child_process helper", /from\s+["'](?:node:)?child_process["']/, ["client/ipc-transport.ts"]],
    ["shell execution", /(?:^|[^\w.])(?:exec|execSync|execFile|execFileSync)\s*\(|shell\s*:\s*true/, []],
    ["console.log to stdout", /\bconsole\.log\s*\(/, []],
    ["direct stdout.write", /\bprocess\.stdout\.write\s*\(/, []],
    ["dynamic eval", /\beval\s*\(/, []],
    ["Function constructor", /\bnew\s+Function\s*\(/, []],
  ];

  for (const file of files) {
    const rel = path.relative(srcRoot, file).replaceAll("\\", "/");
    const content = fs.readFileSync(file, "utf8");
    for (const [label, regex, allowlist] of forbiddenPatterns) {
      if (allowlist.includes(rel)) {
        continue;
      }
      assert.equal(
        regex.test(content),
        false,
        `Security boundary violation (${label}) detected in ${rel}`
      );
    }
  }
});
