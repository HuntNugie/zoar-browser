import assert from "node:assert/strict";
import test from "node:test";

import { ZoarMcpError } from "../../src/errors/codes.js";
import type { GatewayRequestContext } from "../../src/gateway/interface.js";
import { MockZoarGateway } from "../../src/gateway/mock-gateway.js";
import {
  FolderListOutputSchema,
  TabGetOutputSchema,
  TabListOutputSchema,
  WorkspaceListOutputSchema,
  ZoarStatusOutputSchema,
} from "../../src/schemas/contracts.js";

function makeCtx(signal?: AbortSignal): GatewayRequestContext {
  return {
    requestId: "unit-req-1",
    signal: signal ?? new AbortController().signal,
  };
}

test("MockZoarGateway.getStatus explicitly reports mock mode and browserConnected=false", async () => {
  const gw = new MockZoarGateway();
  const status = await gw.getStatus(makeCtx());
  const parsed = ZoarStatusOutputSchema.parse(status);

  assert.equal(parsed.ok, true);
  assert.equal(parsed.mode, "mock");
  assert.equal(parsed.browserConnected, false);
  assert.equal(parsed.realProfileAccessed, false);
  assert.equal(parsed.readOnly, true);
  assert.equal(parsed.transport, "stdio");
  assert.deepEqual(parsed.supportedCapabilities, [
    "zoar_status",
    "workspace_list",
    "folder_list",
    "tab_list",
    "tab_get",
  ]);
  await gw.close();
});

test("MockZoarGateway.listWorkspaces supports stable IDs and deterministic cursor pagination", async () => {
  const gw = new MockZoarGateway();
  const page1 = WorkspaceListOutputSchema.parse(
    await gw.listWorkspaces({ limit: 2 }, makeCtx())
  );
  assert.equal(page1.total, 3);
  assert.equal(page1.workspaces.length, 2);
  assert.ok(page1.nextCursor !== null);
  assert.equal(page1.workspaces[0]!.workspaceId, "ws-focus-product");
  assert.equal(page1.workspaces[0]!.synthetic, true);

  const page2 = WorkspaceListOutputSchema.parse(
    await gw.listWorkspaces({ limit: 2, cursor: page1.nextCursor! }, makeCtx())
  );
  assert.equal(page2.workspaces.length, 1);
  assert.equal(page2.nextCursor, null);
  assert.equal(page2.workspaces[0]!.workspaceId, "ws-empty-sandbox");
  await gw.close();
});

test("MockZoarGateway.listFolders supports root, multi-level nested, and empty folders", async () => {
  const gw = new MockZoarGateway();

  // All folders in ws-focus-product (root + 2 nested levels + empty)
  const all = FolderListOutputSchema.parse(
    await gw.listFolders({ workspaceId: "ws-focus-product" }, makeCtx())
  );
  assert.equal(all.total, 4);
  const byId = new Map(all.folders.map(f => [f.folderId, f]));
  assert.equal(byId.get("fld-eng-root")?.depth, 0);
  assert.equal(byId.get("fld-eng-root")?.childFolderCount, 1);
  assert.equal(byId.get("fld-eng-mcp")?.depth, 1);
  assert.equal(byId.get("fld-eng-mcp")?.parentFolderId, "fld-eng-root");
  assert.equal(byId.get("fld-eng-mcp-archive")?.depth, 2);
  assert.equal(byId.get("fld-eng-mcp-archive")?.isEmpty, true);
  assert.equal(byId.get("fld-empty-inbox")?.isEmpty, true);

  // Filter strictly root folders
  const roots = await gw.listFolders(
    { workspaceId: "ws-focus-product", parentFolderId: null },
    makeCtx()
  );
  assert.deepEqual(
    roots.folders.map(f => f.folderId),
    ["fld-eng-root", "fld-empty-inbox"]
  );

  // Filter excluding empty folders
  const nonEmpty = await gw.listFolders(
    { workspaceId: "ws-focus-product", includeEmpty: false },
    makeCtx()
  );
  assert.ok(nonEmpty.folders.every(f => !f.isEmpty));

  // Unknown workspaceId or parentFolderId -> TARGET_STALE
  await assert.rejects(
    () => gw.listFolders({ workspaceId: "ws-does-not-exist" }, makeCtx()),
    (err: unknown) => err instanceof ZoarMcpError && err.code === "TARGET_STALE"
  );
  await assert.rejects(
    () =>
      gw.listFolders(
        {
          workspaceId: "ws-focus-product",
          parentFolderId: "fld-does-not-exist",
        },
        makeCtx()
      ),
    (err: unknown) => err instanceof ZoarMcpError && err.code === "TARGET_STALE"
  );
  await gw.close();
});

test("MockZoarGateway.listTabs and getTab enforce sanitization, filters, pagination, and unknown-ID errors", async () => {
  const gw = new MockZoarGateway();

  // Walk all pages with limit=3
  const collected: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 10; i++) {
    const page = TabListOutputSchema.parse(
      await gw.listTabs(
        cursor ? { limit: 3, cursor } : { limit: 3 },
        makeCtx()
      )
    );
    for (const tab of page.tabs) {
      collected.push(tab.tabId);
      assert.ok(!tab.sanitizedUrl.includes("?"), "Query string must be stripped");
      assert.ok(!tab.sanitizedUrl.includes("#"), "Fragment must be stripped");
      assert.ok(!tab.sanitizedUrl.includes("@"), "Credentials must be stripped");
      assert.equal(tab.synthetic, true);
    }
    if (!page.nextCursor) {
      break;
    }
    cursor = page.nextCursor;
  }
  assert.equal(collected.length, 8);
  assert.equal(new Set(collected).size, 8);

  // Filter pinned & unloaded
  const pinned = await gw.listTabs({ pinned: true }, makeCtx());
  assert.equal(pinned.total, 2);
  assert.ok(pinned.tabs.every(t => t.pinned));

  const unloaded = await gw.listTabs({ residency: "unloaded" }, makeCtx());
  assert.equal(unloaded.total, 3);
  assert.ok(unloaded.tabs.every(t => t.residency === "unloaded"));

  // Single tab lookup + internal URL redaction verification
  const single = TabGetOutputSchema.parse(
    await gw.getTab({ tabId: "tab-002-pinned-loaded" }, makeCtx())
  );
  assert.equal(single.tab.sanitizedUrl, "https://mail.example.com/inbox");
  assert.equal(single.tab.origin, "https://mail.example.com");

  const internal = TabGetOutputSchema.parse(
    await gw.getTab({ tabId: "tab-008-research-loose" }, makeCtx())
  );
  assert.equal(internal.tab.sanitizedUrl, "redacted:internal");

  // Unknown IDs -> TARGET_STALE
  await assert.rejects(
    () => gw.getTab({ tabId: "tab-missing-999" }, makeCtx()),
    (err: unknown) => err instanceof ZoarMcpError && err.code === "TARGET_STALE"
  );
  await assert.rejects(
    () => gw.listTabs({ folderId: "fld-missing-999" }, makeCtx()),
    (err: unknown) => err instanceof ZoarMcpError && err.code === "TARGET_STALE"
  );

  await gw.close();
});

test("MockZoarGateway respects AbortSignal cancellation and closed state", async () => {
  const gw = new MockZoarGateway({ simulatedDelayMs: 250 });
  const ac = new AbortController();
  const promise = gw.getStatus(makeCtx(ac.signal));
  setTimeout(() => ac.abort(), 30);

  await assert.rejects(
    () => promise,
    (err: unknown) => err instanceof ZoarMcpError && err.code === "CANCELLED"
  );

  await gw.close();
  await assert.rejects(
    () => gw.getStatus(makeCtx()),
    (err: unknown) =>
      err instanceof ZoarMcpError && err.code === "BRIDGE_DISABLED"
  );
});
