/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const TAB_METADATA_KEY = "zoar.tab.v1";
const SCHEMA_VERSION = 1;
const UUID_PATTERN =
  /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

export function parseTabMetadata(raw) {
  if (!raw) {
    return { status: "missing" };
  }
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return { status: "malformed" };
  }
  if (
    Number.isInteger(value?.schemaVersion) &&
    value.schemaVersion > SCHEMA_VERSION
  ) {
    return { status: "unsupported" };
  }
  if (value?.schemaVersion !== SCHEMA_VERSION) {
    return { status: "malformed" };
  }
  if (typeof value.id !== "string" || !UUID_PATTERN.test(value.id)) {
    return { status: "malformed", value };
  }
  return { status: "valid", value, id: value.id.toLowerCase() };
}

export function serializeTabMetadata(id, value) {
  return JSON.stringify({ ...value, schemaVersion: SCHEMA_VERSION, id });
}
