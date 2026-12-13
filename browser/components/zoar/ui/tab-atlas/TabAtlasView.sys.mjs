/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const CARD_BATCH_SIZE = 240;
const TAB_STATES = [
  "selected",
  "pending",
  "unloaded",
  "pinned",
  "favorite",
  "busy",
];
const HTML_NS = "http://www.w3.org/1999/xhtml";

export function element(doc, tag, className, label) {
  const node = doc.createElementNS(HTML_NS, tag);
  if (className) {
    node.className = className;
  }
  if (label) {
    doc.l10n.setAttributes(node, label);
  }
  return node;
}

export function button(doc, className, label) {
  const node = element(doc, "button", className, label);
  node.type = "button";
  return node;
}

function setText(node, value) {
  if (node.textContent !== value) {
    node.textContent = value;
  }
}

function compareOrder(a, b) {
  return a.order - b.order || (a.id < b.id ? -1 : a.id !== b.id ? 1 : 0);
}

function displayLocation(url) {
  try {
    const address = new URL(url);
    return address.host || (address.protocol === "about:" ? address.href : "");
  } catch {
    return "";
  }
}

function project(snapshot, folderId) {
  const workspace = snapshot.graph.workspaces.find(
    item => item.id === snapshot.selectedWorkspaceId
  );
  const folders = snapshot.graph.folders.filter(
    folder => folder.workspaceId === workspace.id
  );
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const trail = [];
  for (
    let folder = byId.get(folderId);
    folder;
    folder = byId.get(folder.parentId)
  ) {
    trail.push(folder);
  }
  folderId = trail[0]?.id ?? null;
  const tabs = [];
  const unassigned = [];
  for (const tab of snapshot.tabs) {
    if (!tab.membership) {
      if (!folderId) {
        unassigned.push(tab);
      }
    } else if (
      tab.membership.workspaceId === workspace.id &&
      tab.membership.folderId === folderId
    ) {
      tabs.push(tab);
    }
  }
  tabs.sort((a, b) => a.membership.order - b.membership.order);
  return {
    workspace,
    folderId,
    trail: [workspace, ...trail.reverse()],
    folders: folders
      .filter(folder => folder.parentId === folderId)
      .sort(compareOrder),
    tabs,
    unassigned,
  };
}

function reconcileChildren(container, items, key, create, update) {
  const entries = new Map(
    Array.from(container.children, node => [node.dataset.key, node])
  );
  const keys = new Set(items.map(key));
  for (const [id, node] of entries) {
    if (!keys.has(id)) {
      node.remove();
    }
  }
  let position = 0;
  let cursor = container.firstElementChild;
  return limit => {
    for (let count = 0; count < limit && position < items.length; count++) {
      const item = items[position];
      const id = key(item);
      const node = entries.get(id) ?? create(item);
      node.dataset.key = id;
      update(node, item, position === items.length - 1);
      if (node !== cursor) {
        container.insertBefore(node, cursor);
      }
      cursor = node.nextElementSibling;
      position++;
    }
    return position < items.length;
  };
}

export class TabAtlasView {
  #window;
  #document;
  #frame;
  #workspace;
  #trail;
  #folders;
  #tabs;
  #unassigned;
  #empty;
  #error;
  #scroll;

  constructor(window, onFailure) {
    this.#window = window;
    this.onFailure = onFailure;
    const doc = (this.#document = window.document);
    this.panel = element(doc, "section");
    this.panel.id = "zoar-tab-atlas";
    this.panel.dataset.zoarAtlas = "";
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-labelledby", "zoar-atlas-title");

    const header = element(doc, "header", "zoar-atlas-header");
    const title = element(doc, "h1", null, "zoar-atlas-title");
    title.id = "zoar-atlas-title";
    this.#workspace = element(
      doc,
      "select",
      "zoar-atlas-workspace",
      "zoar-atlas-workspace"
    );
    const close = button(doc, "zoar-atlas-close", "zoar-atlas-close");
    close.dataset.atlasClose = "";
    header.append(title, this.#workspace, close);

    this.#scroll = element(doc, "div", "zoar-atlas-scroll");
    this.#trail = element(
      doc,
      "nav",
      "zoar-atlas-breadcrumbs",
      "zoar-atlas-breadcrumbs"
    );
    const tools = element(doc, "div", "zoar-atlas-tools");
    const newFolder = button(doc, "", "zoar-atlas-new-folder");
    const workspaceActions = button(doc, "", "zoar-atlas-manage-workspace");
    newFolder.dataset.atlasEdit = "new-folder";
    workspaceActions.dataset.atlasEdit = "workspace";
    tools.append(newFolder, workspaceActions);
    this.editorHost = element(doc, "div", "zoar-atlas-editor-host");
    this.#folders = this.#addGroup("zoar-atlas-folders");
    this.#tabs = this.#addGroup("zoar-atlas-tabs");
    this.#unassigned = this.#addGroup("zoar-atlas-unassigned");
    this.#empty = element(
      doc,
      "p",
      "zoar-atlas-empty",
      "zoar-atlas-empty-workspace"
    );
    this.#error = element(doc, "p", "zoar-atlas-error");
    this.#error.setAttribute("role", "status");
    this.#scroll.prepend(this.#trail, tools, this.editorHost);
    this.#scroll.append(this.#empty);
    this.panel.append(header, this.#error, this.#scroll);
  }

  #addGroup(label) {
    const doc = this.#document;
    const section = element(doc, "section", "zoar-atlas-group");
    const heading = element(doc, "h2", null, label);
    const list = element(doc, "div", "zoar-atlas-grid");
    section.append(heading, list);
    this.#scroll.append(section);
    return list;
  }

  focusWorkspace() {
    this.#workspace.focus({ preventScroll: true });
  }

  showError(label) {
    this.showStatus(label, true);
  }

  showStatus(label, error = false) {
    this.#error.toggleAttribute("data-atlas-error", error);
    this.#document.l10n.setAttributes(this.#error, label);
  }

  clearError() {
    this.#error.removeAttribute("data-l10n-id");
    this.#error.textContent = "";
  }

  destroy() {
    this.#window.cancelAnimationFrame(this.#frame);
    this.panel.remove();
  }

  render(snapshot, folderId, revealLocation) {
    this.#window.cancelAnimationFrame(this.#frame);
    const doc = this.#document;
    const focused = doc.activeElement;
    const keepFocus = this.panel.contains(focused);
    const projected = project(snapshot, folderId);
    const { workspace, folders, tabs, unassigned, trail } = projected;
    const workspaces = [...snapshot.graph.workspaces].sort(compareOrder);
    reconcileChildren(
      this.#workspace,
      workspaces,
      item => item.id,
      () => element(doc, "option"),
      (node, item) => {
        node.value = item.id;
        setText(node, item.name);
      }
    )(Infinity);
    this.#workspace.value = workspace.id;
    reconcileChildren(
      this.#trail,
      trail,
      item => item.id,
      () => button(doc, "zoar-atlas-crumb"),
      (node, item, current) => {
        node.dataset.atlasFolder = item === workspace ? "" : item.id;
        setText(node, item.name);
        if (current) {
          node.setAttribute("aria-current", "location");
        } else {
          node.removeAttribute("aria-current");
        }
      }
    )(Infinity);

    const lists = [
      this.#reconcileCards(this.#folders, folders, true),
      this.#reconcileCards(this.#tabs, tabs, false),
      this.#reconcileCards(this.#unassigned, unassigned, false),
    ];
    this.#empty.hidden = Boolean(
      folders.length || tabs.length || unassigned.length
    );
    doc.l10n.setAttributes(
      this.#empty,
      projected.folderId
        ? "zoar-atlas-empty-folder"
        : "zoar-atlas-empty-workspace"
    );
    const batch = () => {
      try {
        const more = lists.map(next => next(CARD_BATCH_SIZE));
        if (more.some(Boolean)) {
          this.#frame = this.#window.requestAnimationFrame(batch);
        }
      } catch (error) {
        this.onFailure(error);
      }
    };
    batch();
    if (revealLocation) {
      this.#scroll.scrollTop = 0;
      this.#trail.lastElementChild.focus({ preventScroll: true });
    } else if (keepFocus && doc.activeElement !== focused) {
      if (focused.isConnected) {
        focused.focus({ preventScroll: true });
      } else {
        this.focusWorkspace();
      }
    }
    return projected.folderId;
  }

  #reconcileCards(container, items, isFolder) {
    container.parentElement.hidden = !items.length;
    return reconcileChildren(
      container,
      items,
      row => row.persistentId ?? row.id,
      () => this.#createCard(isFolder),
      (item, row) => {
        const [node, action] = item.children;
        const content = node.lastElementChild;
        const title = content.firstElementChild;
        if (isFolder) {
          node.dataset.atlasFolder = row.id;
          action.dataset.atlasEditId = row.id;
          this.#document.l10n.setAttributes(action, "zoar-atlas-card-actions", {
            name: row.name,
          });
          setText(title, row.name);
          return;
        }
        node.dataset.atlasTab = row.persistentId ?? "";
        node.disabled = !row.persistentId || !row.membership;
        node.draggable = !node.disabled;
        action.hidden = node.disabled;
        action.dataset.atlasEditId = row.persistentId ?? "";
        if (row.selected) {
          node.setAttribute("aria-current", "true");
        } else {
          node.removeAttribute("aria-current");
        }
        const location = displayLocation(row.url);
        if (row.title || location) {
          this.#document.l10n.setAttributes(action, "zoar-atlas-card-actions", {
            name: row.title || location,
          });
        } else {
          this.#document.l10n.setAttributes(
            action,
            "zoar-atlas-card-actions-generic"
          );
        }
        if (row.title || location) {
          title.removeAttribute("data-l10n-id");
          setText(title, row.title || location);
        } else {
          this.#document.l10n.setAttributes(title, "zoar-atlas-untitled");
        }
        const subtitle = title.nextElementSibling;
        setText(subtitle, location);
        subtitle.hidden = !location || location === title.textContent;
        const badges = content.lastElementChild;
        const visible = [
          row.selected,
          row.pending,
          row.residency === "unloaded",
          row.pinned,
          row.membership?.favorite,
          row.busy,
          node.disabled,
          row.metadataPending,
        ];
        for (let index = 0; index < visible.length; index++) {
          badges.children[index].hidden = !visible[index];
        }
      }
    );
  }

  #createCard(isFolder) {
    const doc = this.#document;
    const card = button(doc, "zoar-atlas-card");
    card.draggable = true;
    const icon = element(
      doc,
      "span",
      isFolder ? "zoar-atlas-folder-icon" : "zoar-atlas-tab-icon"
    );
    icon.setAttribute("aria-hidden", "true");
    const content = element(doc, "span", "zoar-atlas-card-content");
    content.append(element(doc, "bdi", "zoar-atlas-card-title"));
    if (!isFolder) {
      const badges = element(doc, "span", "zoar-atlas-badges");
      for (const state of [...TAB_STATES, "unavailable", "metadata-pending"]) {
        const badge = element(doc, "span", null, "zoar-atlas-state-" + state);
        badge.dataset.atlasState = state;
        badges.append(badge);
      }
      content.append(element(doc, "bdi", "zoar-atlas-card-location"), badges);
    }
    card.append(icon, content);
    const item = element(doc, "div", "zoar-atlas-item");
    const action = button(doc, "zoar-atlas-card-action");
    action.dataset.atlasEdit = isFolder ? "folder" : "tab";
    item.append(card, action);
    return item;
  }
}
