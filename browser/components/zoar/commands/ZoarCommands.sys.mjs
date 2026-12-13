/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";
import {
  applyGraphCommand,
  checkDestination,
  indexGraph,
  parseWorkspaceCommand,
} from "moz-src:///browser/components/zoar/commands/WorkspaceCommands.sys.mjs";
import {
  membershipMatches,
  readWorkspaceSelection,
  reconcileMembership,
  serializeWorkspaceSelection,
} from "moz-src:///browser/components/zoar/session/SessionReconciler.sys.mjs";
import { serializeTabMetadata } from "moz-src:///browser/components/zoar/session/TabMetadata.sys.mjs";
import { WorkspaceGraphError } from "moz-src:///browser/components/zoar/workspaces/WorkspaceGraph.sys.mjs";

function authoritative(snapshot) {
  return snapshot.health === "ready" || snapshot.health === "recovered";
}

function outcome(status, details) {
  return Object.freeze({ status, ...details });
}

const METADATA_RETRY_LIMIT = 3;
const METADATA_RETRY_WINDOW_MS = 30_000;

export class ZoarCommands {
  #repository;
  #scopes = new Set();
  #pendingTabs = new Map();
  #failedTabs = new WeakMap();
  #scheduled = false;
  #closed = false;
  #tail = Promise.resolve();
  #unsubscribeRepository;

  constructor(repository) {
    this.#repository = repository;
    this.#unsubscribeRepository = repository.subscribe(this.#schedule);
  }

  attachWindow(registry, session, signal) {
    const scope = {
      registry,
      session,
      signal,
      snapshot: null,
      listeners: new Set(),
    };
    const ref = new WeakRef(scope);
    this.#scopes.add(ref);
    const stopRegistry = registry.subscribe(this.#schedule);
    const stopSession = session.observeSession(this.#schedule);
    signal.addEventListener(
      "abort",
      () => {
        stopRegistry();
        stopSession();
        this.#scopes.delete(ref);
        scope.snapshot = null;
        scope.pendingSelection = null;
        scope.listeners.clear();
        this.#schedule();
      },
      { once: true }
    );

    this.#schedule();
    return Object.freeze({
      getSnapshot: () => scope.snapshot,
      execute: (command, signal) => this.#execute(scope, command, signal),
      reconcile: () =>
        this.#enqueue(() =>
          signal.aborted ? outcome("closed") : this.#refresh()
        ),
      subscribe: listener => {
        if (typeof listener !== "function") {
          throw new TypeError("Expected a Zoar snapshot listener");
        }
        if (!this.#closed && !signal.aborted) {
          scope.listeners.add(listener);
        }
        return () => scope.listeners.delete(listener);
      },
    });
  }

  shutdown() {
    this.#closed = true;
    this.#unsubscribeRepository();
    for (const id of this.#pendingTabs.keys()) {
      this.#finishPending(id, "profile-shutdown");
    }
    for (const ref of this.#scopes) {
      const scope = ref.deref();
      if (scope) {
        scope.listeners.clear();
        scope.snapshot = null;
      }
    }
    this.#scopes.clear();
  }

  #enqueue(task) {
    const operation = this.#tail
      .then(() => (this.#closed ? outcome("closed") : task()))
      .catch(error => {
        if (error instanceof WorkspaceGraphError) {
          return outcome("invalid", { reason: error.code });
        }
        console.error("Zoar domain operation failed");
        return outcome("failed");
      });
    this.#tail = operation;
    return operation;
  }

  #schedule = () => {
    if (this.#scheduled || this.#closed) {
      return;
    }
    this.#scheduled = true;
    this.#enqueue(() => {
      this.#scheduled = false;
      this.#refresh();
    });
  };

  #execute(scope, input, signal) {
    let command;
    try {
      command = parseWorkspaceCommand(input);
    } catch (error) {
      return Promise.resolve(
        outcome("invalid", { reason: error.code ?? "invalid-fields" })
      );
    }
    const operation = this.#enqueue(() => {
      if (scope.signal.aborted || signal?.aborted) {
        return outcome("closed");
      }
      const snapshot = this.#repository.getSnapshot();
      if (!snapshot.graph) {
        return outcome(snapshot.health);
      }
      if (snapshot.revision !== command.expectedRevision) {
        return outcome("stale-revision", { revision: snapshot.revision });
      }
      if (command.type === "tab.select") {
        if (!authoritative(snapshot)) {
          return outcome(snapshot.health);
        }
        const row = scope.registry
          .getSnapshot()
          .tabs.find(tab => tab.persistentId === command.tabId);
        if (!row || !scope.session.readOwned(row.id, command.tabId)) {
          return outcome("invalid-target", { reason: "tab-unavailable" });
        }
        return outcome(scope.registry.selectTab(row.id).status);
      }
      if (command.type === "tab.unload") {
        const row = scope.registry
          .getSnapshot()
          .tabs.find(tab => tab.persistentId === command.tabId);
        if (!row) {
          return outcome("invalid", { reason: "tab-unavailable" });
        }
        // The native flush must not hold the profile's graph/metadata queue.
        return {
          completion: scope.session.unloadTab(
            row.id,
            command.tabId,
            scope.signal
          ),
        };
      }
      if (
        command.type.startsWith("tab.") ||
        command.type === "workspace.select"
      ) {
        if (!authoritative(snapshot)) {
          return outcome(snapshot.health);
        }
        const index = indexGraph(snapshot.graph);
        return command.type === "workspace.select"
          ? this.#selectWorkspace(scope, command, index)
          : this.#applyTabCommand(scope, command, index);
      }
      return this.#applyGraphCommand(scope, command);
    });
    return operation.then(result => result.completion ?? result);
  }

  async #applyGraphCommand(scope, command) {
    let change;
    const result = await this.#repository.update(
      graph => {
        if (scope.signal.aborted) {
          throw new WorkspaceGraphError("closed-window");
        }
        change = applyGraphCommand(graph, command, () =>
          Services.uuid.generateUUID().toString().slice(1, -1)
        );
        return change.graph;
      },
      { expectedRevision: command.expectedRevision }
    );
    if (result.status !== "committed") {
      return outcome(result.status, {
        reason: result.reason,
        revision: result.snapshot.revision,
      });
    }

    const report = this.#refresh(change.rehome);
    const deleting = command.type.endsWith(".delete");
    const failed = deleting ? report.failed : 0;
    return outcome(failed ? "partial" : "committed", {
      id: change.id,
      revision: result.snapshot.revision,
      graphCommitted: true,
      failedMetadata: failed,
      metadataApplied: deleting ? report.applied : 0,
      metadataDurability:
        deleting && report.applied ? "pending-native-save" : undefined,
    });
  }

  #applyTabCommand(scope, command, index) {
    const row = scope.registry
      .getSnapshot()
      .tabs.find(tab => tab.persistentId === command.tabId);
    const stored = row && scope.session.readOwned(row.id, command.tabId);
    if (!stored) {
      return outcome("invalid", { reason: "tab-unavailable" });
    }
    const membership = reconcileMembership(stored.value, index);
    switch (command.type) {
      case "tab.move":
        checkDestination(index, command.workspaceId, command.folderId);
        membership.workspaceId = command.workspaceId;
        membership.folderId = command.folderId;
        break;
      case "tab.reorder":
        membership.order = command.order;
        break;
      case "tab.setPosition":
        membership.position = command.position;
        break;
      case "tab.setFavorite":
        membership.favorite = command.favorite;
        break;
    }
    const raw = serializeTabMetadata(command.tabId, {
      ...stored.value,
      ...membership,
    });
    this.#failedTabs.delete(stored.lifetime);
    const pending = this.#pendingTabs.get(command.tabId);
    if (!pending && membershipMatches(stored.value, membership)) {
      return outcome("unchanged");
    }
    this.#finishPending(command.tabId, pending && "superseded");
    const result = membershipMatches(stored.value, membership)
      ? outcome("unchanged")
      : this.#writeTab(scope, row, stored, raw);
    this.#refresh(undefined, false);
    return result;
  }

  #finishPending(id, reason) {
    const pending = this.#pendingTabs.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      this.#pendingTabs.delete(id);
      if (reason) {
        console.warn("Zoar abandoned a pending tab metadata write", reason);
      }
    }
  }

  #abandonRetry(id, pending, reason) {
    this.#failedTabs.set(pending.lifetime, pending.before);
    this.#finishPending(id, reason);
  }

  #writeTab(scope, row, stored, raw) {
    if (this.#closed || scope.signal.aborted) {
      return outcome("closed");
    }
    try {
      if (
        !scope.session.writeOwned(row.id, row.persistentId, stored.raw, raw)
      ) {
        return outcome("invalid", { reason: "tab-unavailable" });
      }
    } catch {
      const id = row.persistentId;
      let pending = this.#pendingTabs.get(id);
      if (!pending) {
        pending = {
          before: stored.raw,
          raw,
          lifetime: stored.lifetime,
          attempts: 0,
          timer: setTimeout(() => {
            this.#abandonRetry(id, pending, "retry-window-elapsed");
            this.#schedule();
          }, METADATA_RETRY_WINDOW_MS),
        };
        this.#pendingTabs.set(id, pending);
      }
      pending.raw = raw;
      if (++pending.attempts === METADATA_RETRY_LIMIT) {
        this.#abandonRetry(id, pending, "retry-limit");
      }
      return outcome("partial", { reason: "metadata-write-failed" });
    }
    this.#finishPending(row.persistentId);
    return outcome("applied", { metadataDurability: "pending-native-save" });
  }

  #selectWorkspace(scope, command, index) {
    checkDestination(index, command.workspaceId, null);
    const raw = scope.session.readWindow();
    if (raw === null) {
      return outcome("invalid", { reason: "window-unavailable" });
    }
    const selection = readWorkspaceSelection(raw, index);
    if (selection.unsupported) {
      return outcome("invalid", { reason: "unsupported-schema" });
    }
    if (
      !scope.pendingSelection &&
      !selection.needsRepair &&
      selection.selectedWorkspaceId === command.workspaceId
    ) {
      return outcome("unchanged");
    }
    const result = this.#writeSelection(
      scope,
      raw,
      serializeWorkspaceSelection(selection.value, command.workspaceId)
    );
    this.#refresh(undefined, false);
    return result;
  }

  #writeSelection(scope, before, raw) {
    if (this.#closed || scope.signal.aborted) {
      return outcome("closed");
    }
    try {
      if (!scope.session.writeWindow(before, raw)) {
        return outcome("invalid", { reason: "window-unavailable" });
      }
    } catch {
      scope.pendingSelection = { before, raw };
      return outcome("partial", { reason: "metadata-write-failed" });
    }
    scope.pendingSelection = null;
    return outcome("applied", { metadataDurability: "pending-native-save" });
  }

  #refresh(rehome, retry = true) {
    const report = { applied: 0, failed: 0 };
    if (this.#closed) {
      return Object.freeze(report);
    }
    const graphSnapshot = this.#repository.getSnapshot();
    const index = authoritative(graphSnapshot)
      ? indexGraph(graphSnapshot.graph)
      : null;
    for (const [id, pending] of this.#pendingTabs) {
      if (pending.lifetime.closed) {
        this.#finishPending(id, "tab-closed");
      }
    }
    for (const ref of this.#scopes) {
      const scope = ref.deref();
      if (!scope || scope.signal.aborted) {
        this.#scopes.delete(ref);
        continue;
      }
      try {
        this.#refreshWindow(scope, graphSnapshot, index, rehome, retry, report);
      } catch {
        console.error("Zoar workspace projection could not be refreshed");
        report.failed++;
      }
    }
    return Object.freeze(report);
  }

  #refreshWindow(scope, graphSnapshot, index, rehome, retry, report) {
    const native = scope.registry.getSnapshot();
    const tabs = native.tabs.map(row => {
      const membership =
        index && row.persistentId
          ? this.#refreshTab(scope, row, index, rehome, retry, report)
          : null;
      return Object.freeze({
        ...row,
        membership,
        metadataPending: this.#pendingTabs.has(row.persistentId),
      });
    });
    const selectedWorkspaceId = index
      ? this.#refreshSelection(scope, index, retry, report)
      : null;
    const key = JSON.stringify([
      native.revision,
      graphSnapshot.revision,
      graphSnapshot.health,
      graphSnapshot.reason,
      selectedWorkspaceId,
      Boolean(scope.pendingSelection),
      tabs.map(row => [row.membership, row.metadataPending]),
    ]);
    if (key === scope.key) {
      return;
    }
    scope.key = key;
    scope.snapshot = Object.freeze({
      revision: (scope.snapshot?.revision ?? 0) + 1,
      graphRevision: graphSnapshot.revision,
      health: graphSnapshot.health,
      healthReason: graphSnapshot.reason,
      graph: graphSnapshot.graph,
      selectedWorkspaceId,
      selectionPending: Boolean(scope.pendingSelection),
      tabs: Object.freeze(tabs),
    });
    for (const listener of [...scope.listeners]) {
      if (scope.listeners.has(listener)) {
        try {
          listener(scope.snapshot);
        } catch {
          console.error("Zoar domain snapshot listener failed");
        }
      }
    }
  }

  #refreshTab(scope, row, index, rehome, retry, report) {
    const stored = scope.session.readOwned(row.id, row.persistentId);
    if (!stored) {
      return null;
    }
    let pending = this.#pendingTabs.get(row.persistentId);
    if (pending && pending.lifetime !== stored.lifetime) {
      this.#finishPending(row.persistentId, "tab-owner-replaced");
      pending = null;
    } else if (pending?.raw === stored.raw) {
      this.#finishPending(row.persistentId);
      pending = null;
    } else if (pending && pending.before !== stored.raw) {
      this.#finishPending(row.persistentId, "newer-metadata");
      pending = null;
    }
    const membership = reconcileMembership(stored.value, index, rehome);
    const failed = this.#failedTabs.get(stored.lifetime) === stored.raw;
    if (!failed || rehome) {
      this.#failedTabs.delete(stored.lifetime);
    }
    if (retry && failed && !rehome) {
      report.failed++;
    } else if (
      retry &&
      (pending || !membershipMatches(stored.value, membership))
    ) {
      const desired = pending
        ? reconcileMembership(JSON.parse(pending.raw), index, rehome)
        : membership;
      const raw = serializeTabMetadata(row.persistentId, {
        ...stored.value,
        ...desired,
      });
      const result = this.#writeTab(scope, row, stored, raw);
      if (result.status === "applied") {
        report.applied++;
        return Object.freeze({
          ...desired,
          position: Object.freeze(desired.position),
        });
      }
      report.failed++;
    }
    return Object.freeze({
      ...membership,
      position: Object.freeze(membership.position),
    });
  }

  #refreshSelection(scope, index, retry, report) {
    const raw = scope.session.readWindow();
    const selection = readWorkspaceSelection(raw, index);
    let pending = scope.pendingSelection;
    if (
      raw !== null &&
      pending &&
      pending.before !== raw &&
      pending.raw !== raw
    ) {
      scope.pendingSelection = null;
      pending = null;
    }
    if (
      retry &&
      raw !== null &&
      !selection.unsupported &&
      (pending || selection.needsRepair)
    ) {
      const desired = pending
        ? readWorkspaceSelection(pending.raw, index)
        : selection;
      const result = this.#writeSelection(
        scope,
        raw,
        serializeWorkspaceSelection(
          selection.value,
          desired.selectedWorkspaceId
        )
      );
      if (result.status === "applied") {
        report.applied++;
        return desired.selectedWorkspaceId;
      }
      report.failed++;
    }
    return selection.selectedWorkspaceId;
  }
}
