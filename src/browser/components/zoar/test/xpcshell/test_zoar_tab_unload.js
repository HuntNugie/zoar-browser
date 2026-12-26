/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { waitForPreparation } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/adapters/firefox/FirefoxTabUnload.sys.mjs"
);
const { parseWorkspaceCommand } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/commands/WorkspaceCommands.sys.mjs"
);

add_task(async function test_wait_does_not_cancel_shared_native_flush() {
  const delayed = Promise.withResolvers();
  const lifetime = new AbortController();
  const attempt = {};
  const result = waitForPreparation(delayed.promise, lifetime.signal, attempt);
  lifetime.abort();
  Assert.equal(await result, "closed");
  Assert.ok(
    attempt.pending,
    "The native flush is still tracked after cancellation"
  );
  const outstanding = attempt.pending;
  delayed.resolve();
  Assert.equal(await outstanding, "prepared");
  Assert.equal(attempt.pending, null);

  const lateFailure = Promise.withResolvers();
  Assert.equal(
    await waitForPreparation(
      lateFailure.promise,
      new AbortController().signal,
      attempt,
      10
    ),
    "prepare-timeout"
  );
  const timedOut = attempt.pending;
  lateFailure.reject(new Error("Controlled late error"));
  Assert.equal(await timedOut, "prepare-failed");
  Assert.equal(attempt.pending, null);
});

add_task(function test_unload_command_is_scoped_and_cannot_request_force() {
  const tabId = "18dc9269-9fdb-4e74-8bd1-000000000001";
  const command = { type: "tab.unload", expectedRevision: 2, tabId };
  Assert.deepEqual(parseWorkspaceCommand(command), command);
  Assert.throws(
    () => parseWorkspaceCommand({ ...command, force: true }),
    /invalid-fields/
  );
  Assert.throws(
    () => parseWorkspaceCommand({ ...command, tabId: "tab-1" }),
    /invalid-id/
  );
});
