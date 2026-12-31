/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Parent-side JSWindowActor for Zoar MCP Research & Page Understanding (M6-02A).
 *
 * Security invariants:
 * - Registered strictly for http and https top-level frames only
 *   (allFrames: false). Cannot instantiate on about:, chrome:, resource:, file:,
 *   moz-extension:, data:, or javascript: documents.
 * - Exposes only bounded, auditable read/scroll/wait queries; zero arbitrary JS
 *   evaluation, zero DOM mutation, zero cookie/storage access.
 */

export class ZoarMcpPageActorParent extends JSWindowActorParent {}
