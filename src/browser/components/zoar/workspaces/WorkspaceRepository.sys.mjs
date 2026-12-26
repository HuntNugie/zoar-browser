/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  createInboxGraph,
  WorkspaceGraphError,
} from "moz-src:///browser/components/zoar/workspaces/WorkspaceGraph.sys.mjs";
import { validateWorkspaceSchema } from "moz-src:///browser/components/zoar/workspaces/WorkspaceSchema.sys.mjs";

const FILE_NAME = "zoar-workspaces.json";
const MAX_FILE_BYTES = 8 * 1024 * 1024;

function generateId() {
  return Services.uuid.generateUUID().toString().slice(1, -1);
}

export class WorkspaceRepository {
  #directory;
  #path;
  #backupPath;
  #io;
  #shutdownClient;
  #snapshot = Object.freeze({
    revision: 0,
    health: "loading",
    reason: null,
    graph: null,
  });
  #ready;
  #tail;
  #closing = false;
  #closePromise;
  #subscribers = new Set();
  #view;

  constructor({
    directory,
    io = IOUtils,
    shutdownClient = IOUtils.profileBeforeChange,
  } = {}) {
    this.#directory = directory;
    this.#io = io;
    this.#shutdownClient = shutdownClient;
    shutdownClient.addBlocker(
      "Zoar WorkspaceRepository: finish accepted writes",
      this.#onShutdown,
      {
        fetchState: () => ({
          health: this.#snapshot.health,
          revision: this.#snapshot.revision,
        }),
      }
    );
    this.#ready = this.#load().catch(() => this.#readOnly("load-failed"));
    this.#tail = this.#ready;
  }

  get ready() {
    return this.#ready;
  }

  get view() {
    return (this.#view ??= Object.freeze({
      ready: this.#ready,
      getSnapshot: () => this.getSnapshot(),
      subscribe: listener => this.subscribe(listener),
    }));
  }

  getSnapshot() {
    return this.#snapshot;
  }

  subscribe(listener) {
    if (typeof listener !== "function") {
      throw new TypeError("Expected a workspace snapshot listener");
    }
    if (!this.#closing) {
      this.#subscribers.add(listener);
    }
    return () => this.#subscribers.delete(listener);
  }

  #publish(health, reason, graph = this.#snapshot.graph) {
    if (
      health === this.#snapshot.health &&
      reason === this.#snapshot.reason &&
      graph === this.#snapshot.graph
    ) {
      return this.#snapshot;
    }
    this.#snapshot = Object.freeze({
      revision:
        this.#snapshot.revision + Number(graph !== this.#snapshot.graph),
      graph,
      health,
      reason,
    });
    for (const listener of [...this.#subscribers]) {
      if (this.#subscribers.has(listener)) {
        try {
          listener(this.#snapshot);
        } catch {
          console.error("Zoar workspace snapshot listener failed");
        }
      }
    }
    return this.#snapshot;
  }

  #readOnly(reason, graph) {
    console.warn("Zoar workspace repository is read-only", reason);
    return this.#publish("read-only", reason, graph);
  }

  async #readGraph(path) {
    let bytes;
    try {
      bytes = await this.#io.read(path, { maxBytes: MAX_FILE_BYTES + 1 });
    } catch (error) {
      return {
        status: error.name === "NotFoundError" ? "missing" : "read-failed",
      };
    }
    if (bytes.length > MAX_FILE_BYTES) {
      return { status: "file-too-large" };
    }
    let value;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      );
    } catch {
      return { status: "invalid-json", bytes };
    }
    try {
      return { status: "valid", graph: validateWorkspaceSchema(value) };
    } catch (error) {
      return { status: error.code ?? "invalid-graph", bytes };
    }
  }

  async #writeGraph(path, graph, mode = "overwrite") {
    const tmpPath = path + ".tmp-" + generateId();
    try {
      // ESR's backupFile option moves the original before writing.
      await this.#io.writeJSON(path, graph, { tmpPath, mode, flush: true });
    } catch (error) {
      try {
        await this.#io.remove(tmpPath, { ignoreAbsent: true });
      } catch {
        console.warn("Zoar workspace temporary file cleanup failed");
      }
      throw error;
    }
  }

  async #load() {
    this.#directory ??= PathUtils.profileDir;
    this.#path = PathUtils.join(this.#directory, FILE_NAME);
    this.#backupPath = this.#path + ".bak";
    const primary = await this.#readGraph(this.#path);

    if (
      ["unsupported-schema", "read-failed", "file-too-large"].includes(
        primary.status
      )
    ) {
      return this.#readOnly(primary.status);
    }
    const backup = await this.#readGraph(this.#backupPath);
    if (primary.status === "valid") {
      return ["valid", "missing"].includes(backup.status)
        ? this.#publish("ready", null, primary.graph)
        : this.#readOnly("backup-" + backup.status, primary.graph);
    }
    if (backup.status === "valid") {
      try {
        if (primary.bytes) {
          const archive = await this.#io.createUniqueFile(
            this.#directory,
            FILE_NAME + ".corrupt",
            0o600
          );
          await this.#io.write(archive, primary.bytes, { flush: true });
        }
        await this.#writeGraph(
          this.#path,
          backup.graph,
          primary.status === "missing" ? "create" : "overwrite"
        );
      } catch {
        return this.#readOnly("recovery-write-failed", backup.graph);
      }
      return this.#publish("recovered", primary.status, backup.graph);
    }
    if (primary.status === "missing" && backup.status === "missing") {
      const graph = validateWorkspaceSchema(createInboxGraph(generateId()));
      try {
        await this.#writeGraph(this.#path, graph, "create");
      } catch {
        return this.#readOnly("initial-write-failed");
      }
      return this.#publish("ready", null, graph);
    }
    return this.#readOnly(
      primary.status === "missing" ? "backup-" + backup.status : primary.status
    );
  }

  update(transform, { expectedRevision } = {}) {
    if (this.#closing) {
      return Promise.resolve({ status: "closed", snapshot: this.#snapshot });
    }
    const operation = this.#tail.then(() =>
      this.#commit(transform, expectedRevision)
    );
    this.#tail = operation.catch(() => {});
    return operation;
  }

  async #commit(transform, expectedRevision) {
    const current = this.#snapshot;
    if (
      expectedRevision !== undefined &&
      expectedRevision !== current.revision
    ) {
      return { status: "stale-revision", snapshot: current };
    }
    if (current.health === "read-only") {
      return { status: "read-only", snapshot: current };
    }
    let candidate;
    try {
      // Each synchronous transform receives the latest committed graph.
      candidate = validateWorkspaceSchema(transform(current.graph));
      if (candidate.defaultWorkspaceId !== current.graph.defaultWorkspaceId) {
        throw new WorkspaceGraphError("default-workspace-changed");
      }
    } catch (error) {
      return {
        status: "invalid",
        reason:
          error instanceof WorkspaceGraphError
            ? error.code
            : "transform-failed",
        snapshot: current,
      };
    }
    if (JSON.stringify(candidate) === JSON.stringify(current.graph)) {
      return { status: "unchanged", snapshot: current };
    }
    try {
      await this.#writeGraph(this.#backupPath, current.graph);
      await this.#writeGraph(this.#path, candidate);
    } catch {
      console.warn("Zoar workspace repository write failed");
      return {
        status: "write-failed",
        snapshot: this.#publish("write-failed", "write-failed"),
      };
    }
    return {
      status: "committed",
      snapshot: this.#publish("ready", null, candidate),
    };
  }

  #onShutdown = () => this.shutdown();

  shutdown() {
    this.#closing = true;
    this.#closePromise ??= this.#tail.then(() => {
      this.#subscribers.clear();
      this.#shutdownClient.removeBlocker(this.#onShutdown);
    });
    return this.#closePromise;
  }
}
