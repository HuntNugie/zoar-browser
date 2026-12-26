/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { parseTabMetadata, serializeTabMetadata } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/session/TabMetadata.sys.mjs"
);
const { reconcileTabSnapshot } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/tabs/TabSnapshot.sys.mjs"
);

add_task(function test_tab_metadata_schema() {
  const id = "36ac39ec-a63f-410d-8895-8a19b1801264";
  Assert.deepEqual(parseTabMetadata(""), { status: "missing" });
  for (const raw of [
    "{",
    "null",
    "[]",
    '{"schemaVersion":"1"}',
    '{"schemaVersion":0}',
  ]) {
    Assert.equal(parseTabMetadata(raw).status, "malformed");
  }
  Assert.equal(
    parseTabMetadata('{"schemaVersion":7,"id":false}').status,
    "unsupported"
  );
  const malformed = parseTabMetadata(
    '{"schemaVersion":1,"id":"invalid","future":true}'
  );
  Assert.equal(malformed.status, "malformed");
  const repaired = parseTabMetadata(serializeTabMetadata(id, malformed.value));
  Assert.equal(repaired.id, id);
  Assert.deepEqual(repaired.value, { schemaVersion: 1, id, future: true });
  Assert.equal(parseTabMetadata(serializeTabMetadata(id.toUpperCase())).id, id);
});

add_task(function test_snapshot_schema_changes_are_observable() {
  const initial = reconcileTabSnapshot(null, [{ id: "tab-1", keep: true }]);
  const removed = reconcileTabSnapshot(initial, [{ id: "tab-1" }]);
  Assert.equal(removed.revision, initial.revision + 1);
  const added = reconcileTabSnapshot(removed, [
    { id: "tab-1", persistentId: null },
  ]);
  Assert.equal(added.revision, removed.revision + 1);
  Assert.strictEqual(
    reconcileTabSnapshot(added, [{ persistentId: null, id: "tab-1" }]),
    added
  );
});
