/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export const COMMAND_GROUPS = ["tab", "folder", "workspace", "command"];
const RESULTS_PER_GROUP = 10;
const SUGGESTIONS_PER_GROUP = 5;

function fold(value) {
  return value.normalize("NFKC").toLowerCase();
}

function displayDomain(url) {
  try {
    const address = new URL(url);
    if (address.protocol === "https:" || address.protocol === "http:") {
      return address.hostname;
    }
  } catch {
    // Restored tabs may have unavailable URLs.
  }
  return "";
}

function sameContext(previous, current) {
  return (
    previous.workspaceId === current.workspaceId &&
    previous.folderId === current.folderId
  );
}

export function resolveCommandTarget(snapshot, result) {
  if (!snapshot || !["ready", "recovered"].includes(snapshot.health)) {
    return null;
  }
  const { graph, graphRevision } = snapshot;
  switch (result.kind) {
    case "tab": {
      const row = snapshot.tabs.find(tab => tab.persistentId === result.id);
      if (
        row &&
        !row.hidden &&
        row.membership &&
        sameContext(result, row.membership)
      ) {
        return {
          type: "tab.select",
          tabId: result.id,
          expectedRevision: graphRevision,
        };
      }
      break;
    }
    case "folder": {
      const folder = graph.folders.find(entry => entry.id === result.id);
      if (
        !folder ||
        folder.workspaceId !== result.workspaceId ||
        folder.parentId !== result.parentId
      ) {
        break;
      }
      return {
        type: "workspace.select",
        workspaceId: result.workspaceId,
        expectedRevision: graphRevision,
      };
    }
    case "workspace":
      if (graph.workspaces.some(workspace => workspace.id === result.id)) {
        return {
          type: "workspace.select",
          workspaceId: result.id,
          expectedRevision: graphRevision,
        };
      }
      break;
  }
  return null;
}

export function buildCommandChoices(snapshot, commands) {
  const { graph, tabs } = snapshot;
  const workspaces = new Map(graph.workspaces.map(row => [row.id, row]));
  const folders = new Map(graph.folders.map(row => [row.id, row]));
  const paths = new Map();
  const path = folderId => {
    if (!folderId) {
      return [];
    }
    if (!paths.has(folderId)) {
      const trail = [];
      for (
        let folder = folders.get(folderId);
        folder;
        folder = folders.get(folder.parentId)
      ) {
        if (paths.has(folder.id)) {
          trail.push(...paths.get(folder.id).slice().reverse());
          break;
        }
        trail.push(folder.name);
      }
      paths.set(folderId, trail.reverse());
    }
    return paths.get(folderId);
  };

  const choices = [];
  const add = (kind, id, title, details = [], attributes = {}) => {
    choices.push({
      ...attributes,
      kind,
      id,
      key: `${kind}:${id}`,
      title,
      details,
      text: fold(title),
      context: fold(details.join(" ")),
    });
  };

  for (const row of tabs) {
    if (!row.persistentId || !row.membership || row.hidden) {
      continue;
    }
    const { workspaceId, folderId } = row.membership;
    const hostname = displayDomain(row.url);
    const title = row.title === row.url ? hostname : row.title || hostname;
    add(
      "tab",
      row.persistentId,
      title,
      [hostname, workspaces.get(workspaceId)?.name, ...path(folderId)].filter(
        Boolean
      ),
      {
        workspaceId,
        folderId,
        icon: "tab",
        states: [
          row.selected && "selected",
          row.pending ? "pending" : row.residency === "unloaded" && "unloaded",
          row.busy && "busy",
          row.pinned && "pinned",
        ].filter(Boolean),
      }
    );
  }
  for (const folder of graph.folders) {
    add(
      "folder",
      folder.id,
      folder.name,
      [
        workspaces.get(folder.workspaceId)?.name,
        ...path(folder.parentId),
      ].filter(Boolean),
      {
        workspaceId: folder.workspaceId,
        parentId: folder.parentId,
        icon: "folder",
      }
    );
  }
  for (const workspace of graph.workspaces) {
    add("workspace", workspace.id, workspace.name, [], { icon: "workspace" });
  }
  for (const command of commands) {
    add("command", command.id, command.title, [], { icon: command.icon });
  }
  return choices;
}

function matchScore(text, term) {
  if (text === term) {
    return 0;
  }
  if (text.startsWith(term)) {
    return 1;
  }
  const index = text.indexOf(term);
  if (index === -1) {
    return Infinity;
  }
  return /[\p{L}\p{N}]/u.test(text[index - 1]) ? 3 : 2;
}

export function searchCommandChoices(choices, query) {
  const terms = fold(query).trim().split(/\s+/u).filter(Boolean);
  const groups = new Map(COMMAND_GROUPS.map(kind => [kind, []]));
  for (const choice of choices) {
    const score = terms.reduce(
      (sum, term) =>
        sum +
        Math.min(
          matchScore(choice.text, term),
          4 + matchScore(choice.context, term)
        ),
      0
    );
    if (Number.isFinite(score)) {
      groups.get(choice.kind).push({ choice, score });
    }
  }
  const compare = (a, b) => (a < b ? -1 : Number(a !== b));
  return Array.from(groups, ([kind, entries]) => ({
    kind,
    choices: entries
      .sort(
        (a, b) =>
          a.score - b.score ||
          compare(a.choice.text, b.choice.text) ||
          compare(a.choice.id, b.choice.id)
      )
      .slice(0, terms.length ? RESULTS_PER_GROUP : SUGGESTIONS_PER_GROUP)
      .map(({ choice }) => choice),
  })).filter(group => group.choices.length);
}
