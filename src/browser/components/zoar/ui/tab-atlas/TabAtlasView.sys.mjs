/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { resolveSpatialLayout } from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasSpatial.sys.mjs";
import { safeIcon } from "moz-src:///browser/components/zoar/ui/navigation/NavigationProjection.sys.mjs";
import { showFolderIcon } from "moz-src:///browser/components/zoar/ui/tab-atlas/FolderIcon.sys.mjs";

const CARD_BATCH_SIZE = 240;
const TAB_STATES = [
  "selected",
  "loaded",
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

function setAtlasIconImage(icon, source) {
  let image = icon.querySelector("img");
  if (!source && !image) {
    return;
  }
  if (!image) {
    image = element(icon.ownerDocument, "img");
    image.alt = "";
    image.draggable = false;
    image.addEventListener("load", () => {
      image.hidden = false;
      icon.setAttribute("data-atlas-icon-image", "");
    });
    image.addEventListener("error", () => {
      image.hidden = true;
      icon.removeAttribute("data-atlas-icon-image");
    });
    icon.append(image);
  }
  if ((image.getAttribute("src") ?? "") !== source) {
    image.hidden = true;
    icon.removeAttribute("data-atlas-icon-image");
    if (source) {
      image.setAttribute("src", source);
    } else {
      image.removeAttribute("src");
    }
  }
}

export function removeClosingAtlasPanel(panel) {
  if (!panel?.isConnected) {
    return;
  }
  panel.style.animation = "none";
  panel.hidden = true;
  // Tear down the closing animation's frame before detaching the subtree.
  panel.getBoundingClientRect();
  panel.remove();
}

export class PrivateTabAtlasView {
  #grid;
  #cards = new Map();
  #tabs = new WeakMap();

  constructor(doc) {
    this.panel = element(doc, "section");
    this.panel.id = "zoar-tab-atlas";
    this.panel.dataset.zoarAtlas = "";
    this.panel.dataset.atlasPrivate = "";
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-labelledby", "zoar-atlas-title");
    const header = element(doc, "header", "zoar-atlas-header");
    const title = element(doc, "h1", null, "zoar-atlas-private-title");
    title.id = "zoar-atlas-title";
    const tools = element(doc, "div", "zoar-atlas-tools");
    this.newTab = button(doc, "zoar-atlas-new-tab", "zoar-atlas-new-tab");
    this.close = button(doc, "zoar-atlas-close", "zoar-atlas-close");
    tools.append(this.newTab, this.close);
    header.append(title, tools);
    const scroll = element(doc, "div", "zoar-atlas-scroll");
    this.#grid = element(doc, "div", "zoar-atlas-grid");
    scroll.append(this.#grid);
    this.panel.append(header, scroll);
  }

  tabFor(button) {
    return this.#tabs.get(button);
  }

  render(tabs, selected) {
    const doc = this.panel.ownerDocument;
    const live = new Set(tabs);
    const recoverFocus =
      !live.has(this.tabFor(doc.activeElement)) &&
      this.#grid.contains(doc.activeElement);
    for (const [tab, card] of this.#cards) {
      if (!live.has(tab)) {
        this.#cards.delete(tab);
        card.remove();
      }
    }
    let cursor = this.#grid.firstElementChild;
    for (const tab of tabs) {
      let card = this.#cards.get(tab);
      if (!card) {
        card = button(doc, "zoar-atlas-card");
        const icon = element(doc, "span", "zoar-atlas-tab-icon");
        icon.setAttribute("aria-hidden", "true");
        const content = element(doc, "span", "zoar-atlas-card-content");
        const title = element(doc, "bdi", "zoar-atlas-card-title");
        const badges = element(doc, "span", "zoar-atlas-badges");
        badges.append(element(doc, "span", null, "zoar-atlas-state-pinned"));
        content.append(title, badges);
        card.append(icon, content);
        this.#cards.set(tab, card);
        this.#tabs.set(card, tab);
      }
      const [title, badges] = card.lastElementChild.children;
      // Private Atlas only reads the current window's native tab metadata.
      setAtlasIconImage(card.firstElementChild, safeIcon(tab.getAttribute("image")));
      if (tab.label) {
        title.removeAttribute("data-l10n-id");
        setText(title, tab.label);
      } else if (!title.hasAttribute("data-l10n-id")) {
        doc.l10n.setAttributes(title, "zoar-atlas-untitled");
      }
      badges.hidden = !tab.pinned;
      if (tab === selected) {
        card.setAttribute("aria-current", "true");
      } else {
        card.removeAttribute("aria-current");
      }
      if (card !== cursor) {
        this.#grid.insertBefore(card, cursor);
      }
      cursor = card.nextElementSibling;
    }
    if (recoverFocus) {
      this.focus(selected);
    }
  }

  focus(selected, { reveal = false } = {}) {
    (this.#cards.get(selected) ?? this.newTab).focus({ preventScroll: !reveal });
  }

  destroy() {
    this.panel.remove();
    this.#cards.clear();
  }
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
  const children = new Map();
  for (const folder of folders) {
    const siblings = children.get(folder.parentId) ?? [];
    siblings.push(folder);
    children.set(folder.parentId, siblings);
  }
  const trail = [];
  for (
    let folder = byId.get(folderId);
    folder;
    folder = byId.get(folder.parentId)
  ) {
    trail.push(folder);
  }
  folderId = trail[0]?.id ?? null;
  const pinned = [];
  const tabs = [];
  const unassigned = [];
  const counts = new Map();
  for (const tab of snapshot.tabs) {
    const membership = tab.membership;
    if (tab.pinned) {
      // Native pinned tabs are presented in the window-level Pinned section
      // rather than inside folder tab lists, so exclude them from folder counts.
      pinned.push(tab);
      continue;
    }
    if (!membership && !folderId) {
      unassigned.push(tab);
    } else if (membership?.workspaceId === workspace.id) {
      if (membership.folderId === folderId) {
        tabs.push(tab);
      }
      const id = membership.folderId;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  tabs.sort((a, b) => a.membership.order - b.membership.order);
  pinned.sort(
    (a, b) => (a.membership?.order ?? 0) - (b.membership?.order ?? 0)
  );
  const visibleFolders = (children.get(folderId) ?? []).sort(compareOrder);
  return {
    workspace,
    folderId,
    trail: [workspace, ...trail.reverse()],
    folders: visibleFolders.map(folder => {
      let tabCount = 0;
      const subfolderCount = (children.get(folder.id) ?? []).length;
      const descendants = [folder];
      while (descendants.length) {
        const { id } = descendants.pop();
        tabCount += counts.get(id) ?? 0;
        descendants.push(...(children.get(id) ?? []));
      }
      return { ...folder, tabCount, subfolderCount };
    }),
    pinned,
    tabs,
    unassigned,
  };
}

function reconcileChildren(container, items, key, create, update) {
  const entries = new Map();
  for (const node of container.children) {
    if (!node.hasAttribute("data-atlas-guide")) {
      entries.set(node.dataset.key, node);
    }
  }
  const keys = new Set(items.map(key));
  for (const [id, node] of entries) {
    if (!keys.has(id)) {
      node.remove();
    }
  }
  const nextManaged = node => {
    while (node?.hasAttribute("data-atlas-guide")) {
      node = node.nextElementSibling;
    }
    return node;
  };
  let position = 0;
  let cursor = nextManaged(container.firstElementChild);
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
      cursor = nextManaged(node.nextElementSibling);
      position++;
    }
    return position < items.length;
  };
}

export class TabAtlasView {
  #window;
  #document;
  #frame;
  #revealActiveTab = false;
  #workspace;
  #trail;
  #pinned;
  #folders;
  #tabs;
  #unassigned;
  #empty;
  #error;
  #scroll;
  #layouts = new Map();
  #guide = null;
  #guideContainer = null;

  constructor(
    window,
    onFailure,
    showCommandCenter,
    showDock = false,
    showRadial = false,
    shortcuts = null
  ) {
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
    this.#workspace = button(doc, "zoar-atlas-workspace");
    this.#workspace.dataset.atlasEdit = "workspace";
    this.#workspace.setAttribute("aria-expanded", "false");
    const workspaceInner = element(doc, "span", "zoar-atlas-workspace-inner");
    const workspaceIcon = element(doc, "span", "zoar-atlas-workspace-icon");
    workspaceIcon.setAttribute("aria-hidden", "true");
    const workspaceCaret = element(doc, "span", "zoar-atlas-workspace-caret");
    workspaceCaret.setAttribute("aria-hidden", "true");
    workspaceInner.append(workspaceIcon, element(doc, "bdi"), workspaceCaret);
    this.#workspace.append(workspaceInner);
    const newFolder = button(doc, "zoar-atlas-add", "zoar-atlas-new-folder");
    newFolder.dataset.atlasEdit = "new-folder";
    newFolder.setAttribute("aria-expanded", "false");
    const newTab = button(doc, "zoar-atlas-new-tab", "zoar-atlas-new-tab");
    newTab.dataset.atlasNewTab = "";
    const close = button(doc, "zoar-atlas-close", "zoar-atlas-close");
    close.dataset.atlasClose = "";
    const tools = element(doc, "div", "zoar-atlas-tools");
    if (showCommandCenter) {
      const search = button(
        doc,
        "zoar-atlas-command-center",
        "zoar-command-open"
      );
      search.dataset.atlasCommandCenter = "";
      search.setAttribute("aria-haspopup", "listbox");
      const cmdKey =
        shortcuts?.commandCenter ??
        (Services.appinfo.OS === "Darwin"
          ? "Meta+Shift+Space"
          : "Control+Shift+Space");
      if (cmdKey) {
        search.setAttribute("aria-keyshortcuts", cmdKey);
      }
      tools.append(search);
    }
    if (showDock) {
      const dock = button(doc, "zoar-atlas-dock", "zoar-dock-open");
      dock.dataset.atlasDock = "";
      const dockKey = shortcuts?.dock ?? "Alt+Shift+D";
      if (dockKey) {
        dock.setAttribute("aria-keyshortcuts", dockKey);
      }
      tools.append(dock);
    }
    if (showRadial) {
      const radial = button(doc, "zoar-atlas-radial", "zoar-radial-open");
      radial.dataset.atlasRadial = "";
      const radialKey = shortcuts?.radial ?? "Alt+Shift+R";
      if (radialKey) {
        radial.setAttribute("aria-keyshortcuts", radialKey);
      }
      tools.append(radial);
    }
    tools.append(newTab, newFolder, close);
    header.append(title, this.#workspace, tools);

    this.#scroll = element(doc, "div", "zoar-atlas-scroll");
    this.#trail = element(
      doc,
      "nav",
      "zoar-atlas-breadcrumbs",
      "zoar-atlas-breadcrumbs"
    );
    this.editorHost = element(doc, "div", "zoar-atlas-editor-host");
    this.#pinned = this.#addGroup("zoar-atlas-pinned");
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
    this.#scroll.prepend(this.#trail);
    this.#scroll.append(this.#empty);
    this.panel.append(header, this.#scroll, this.#error, this.editorHost);
  }

  #addGroup(label) {
    const doc = this.#document;
    const section = element(doc, "section", "zoar-atlas-group");
    const heading = element(doc, "h2", null, label);
    const list = element(doc, "div", "zoar-atlas-grid");
    list.dataset.atlasGroup = label;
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

  showStatus(label, error = false, args = undefined) {
    this.#error.toggleAttribute("data-atlas-error", error);
    if (args) {
      this.#document.l10n.setAttributes(this.#error, label, args);
    } else {
      this.#document.l10n.setAttributes(this.#error, label);
    }
  }

  clearError() {
    this.#error.removeAttribute("data-l10n-id");
    this.#error.textContent = "";
  }

  getSpatialLayout(kind) {
    return this.#layouts.get(kind) ?? null;
  }

  getSpatialGrid(kind) {
    return kind === "folder" ? this.#folders : kind === "tab" ? this.#tabs : null;
  }

  showSpatialSlots(container, cols, rows, activeSlot, invalid = false) {
    if (!container?.isConnected) {
      return;
    }
    const doc = this.#document;
    if (this.#guideContainer && this.#guideContainer !== container) {
      this.clearSpatialSlots();
    }
    this.#guideContainer = container;
    container.dataset.atlasSpatialActive = "true";
    container.style.setProperty("--atlas-spatial-drop-rows", String(rows));
    const total = cols * rows;
    const sparse = total > 64;
    if (
      !this.#guide ||
      this.#guide.parentNode !== container ||
      this.#guide.dataset.atlasGuideSparse !== String(sparse) ||
      (!sparse && this.#guide.children.length !== total)
    ) {
      this.#guide?.remove();
      const guide = element(doc, "div", "zoar-atlas-spatial-guide");
      guide.dataset.atlasGuide = "";
      guide.dataset.atlasGuideSparse = String(sparse);
      guide.setAttribute("aria-hidden", "true");
      if (sparse) {
        const activeCell = element(doc, "span", "zoar-atlas-spatial-slot");
        activeCell.dataset.slotActive = "";
        guide.append(activeCell);
      } else {
        for (let row = 1; row <= rows; row++) {
          for (let col = 1; col <= cols; col++) {
            const cell = element(doc, "span", "zoar-atlas-spatial-slot");
            cell.dataset.slotCol = String(col);
            cell.dataset.slotRow = String(row);
            guide.append(cell);
          }
        }
      }
      container.prepend(guide);
      this.#guide = guide;
    }
    this.#guide.toggleAttribute("data-slot-invalid", invalid);
    if (sparse) {
      const cell = this.#guide.firstElementChild;
      cell.hidden = !activeSlot;
      if (activeSlot) {
        cell.style.gridColumn = String(activeSlot.x);
        cell.style.gridRow = String(activeSlot.y);
      }
      return;
    }
    const activeIndex = activeSlot
      ? (activeSlot.y - 1) * cols + (activeSlot.x - 1)
      : -1;
    const cells = this.#guide.children;
    for (let index = 0; index < cells.length; index++) {
      cells[index].toggleAttribute("data-slot-active", index === activeIndex);
    }
  }

  clearSpatialSlots() {
    if (this.#guideContainer) {
      delete this.#guideContainer.dataset.atlasSpatialActive;
      this.#guideContainer.style.removeProperty("--atlas-spatial-drop-rows");
      this.#guideContainer = null;
    }
    if (this.#guide) {
      this.#guide.remove();
      this.#guide = null;
    }
  }

  anchorEditor(opener, signal) {
    const panel = this.panel;
    const host = this.editorHost;
    const win = this.#window;
    const place = () => {
      const bounds = panel.getBoundingClientRect();
      const anchor = opener.isConnected ? opener : this.#workspace;
      const target = anchor.getBoundingClientRect();
      const gap = 8;
      const width = host.offsetWidth;
      const height = host.offsetHeight;
      const left = Math.max(
        gap,
        Math.min(bounds.width - width - gap, target.right - bounds.left - width)
      );
      const top = Math.max(
        gap,
        Math.min(target.bottom + 4, win.innerHeight - height - gap) - bounds.top
      );
      host.style.left = left + "px";
      host.style.top = top + "px";
    };
    const observer = new win.ResizeObserver(place);
    observer.observe(panel);
    observer.observe(host);
    panel.addEventListener("scroll", place, { capture: true, signal });
    signal.addEventListener("abort", () => observer.disconnect(), {
      once: true,
    });
    place();
  }

  destroy(animate = false) {
    this.#window.cancelAnimationFrame(this.#frame);
    this.clearSpatialSlots();
    this.#layouts.clear();
    if (
      !animate ||
      this.#window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      this.panel.remove();
      return;
    }
    const { panel } = this;
    panel.removeAttribute("id");
    panel.setAttribute("aria-hidden", "true");
    panel.inert = true;
    panel.dataset.atlasClosing = "";
    Promise.allSettled(
      panel.getAnimations().map(animation => animation.finished)
    ).then(() => removeClosingAtlasPanel(panel));
  }

  render(snapshot, folderId, { revealLocation, revealActiveTab, activity }) {
    this.#window.cancelAnimationFrame(this.#frame);
    if (revealLocation || revealActiveTab !== undefined) {
      this.#revealActiveTab = !revealLocation && revealActiveTab;
    }
    const doc = this.#document;
    const focused = doc.activeElement;
    const keepFocus = this.panel.contains(focused);
    const projected = project(snapshot, folderId);
    const { workspace, folders, pinned, tabs, unassigned, trail } = projected;
    setText(this.#workspace.querySelector("bdi"), workspace.name);
    this.#workspace.title = workspace.name;
    doc.l10n.setAttributes(this.#workspace, "zoar-atlas-workspace", {
      name: workspace.name,
    });
    this.#workspace.style.setProperty(
      "--atlas-workspace-color",
      workspace.color
    );
    this.#trail.hidden = trail.length === 1;
    reconcileChildren(
      this.#trail,
      trail,
      item => item.id,
      () => {
        const crumb = button(doc, "zoar-atlas-crumb");
        crumb.append(element(doc, "bdi"));
        return crumb;
      },
      (node, item, current) => {
        node.dataset.atlasFolder = item === workspace ? "" : item.id;
        node.title = item.name;
        setText(node.firstElementChild, item.name);
        if (current) {
          node.setAttribute("aria-current", "location");
        } else {
          node.removeAttribute("aria-current");
        }
      }
    )(Infinity);

    const lists = [
      this.#reconcileCards(this.#pinned, pinned, false, false, activity),
      this.#reconcileCards(this.#folders, folders, true, true),
      this.#reconcileCards(this.#tabs, tabs, false, true, activity),
      this.#reconcileCards(this.#unassigned, unassigned, false, false, activity),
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
        } else if (this.#revealActiveTab) {
          this.#revealActiveTab = false;
          this.#scrollActiveTabIntoView();
        }
      } catch (error) {
        this.onFailure(error);
      }
    };
    batch();
    if (revealLocation) {
      this.#scroll.scrollTop = 0;
      if (this.#trail.hidden) {
        this.focusWorkspace();
      } else {
        this.#trail.lastElementChild.focus({ preventScroll: true });
      }
      this.#scroll.getAnimations().forEach(animation => animation.cancel());
      if (
        !this.#window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ) {
        this.#scroll.animate([{ opacity: 0.66 }, { opacity: 1 }], {
          duration: 120,
        });
      }
    } else if (keepFocus && doc.activeElement !== focused) {
      // A native pin or spatial reorder can move the focused card.
      const item = focused.closest(".zoar-atlas-item");
      const tabId = item?.firstElementChild.dataset.atlasTab;
      const folderKey = item?.firstElementChild.dataset.atlasFolder;
      const card = tabId
        ? this.panel.querySelector(
            `[data-atlas-tab="${this.#window.CSS.escape(tabId)}"]`
          )
        : folderKey
          ? this.panel.querySelector(
              `.zoar-atlas-card[data-atlas-folder="${this.#window.CSS.escape(folderKey)}"]`
            )
          : null;
      const replacement = focused.dataset.atlasGrip
        ? card?.parentElement?.querySelector(".zoar-atlas-card-grip")
        : focused.dataset.atlasEdit === "tab" ||
            focused.dataset.atlasEdit === "folder"
          ? card?.nextElementSibling
          : card;
      (focused.isConnected ? focused : (replacement ?? this.#workspace)).focus({
        preventScroll: true,
      });
    }
    return projected.folderId;
  }

  #scrollActiveTabIntoView() {
    const card = this.#scroll.querySelector('[data-atlas-tab][aria-current="true"]');
    if (!card) {
      return;
    }
    const { top, bottom } = card.getBoundingClientRect();
    const viewport = this.#scroll.getBoundingClientRect();
    // The panel can still be scaled by its entrance animation.
    const scale = viewport.height / this.#scroll.offsetHeight || 1;
    const scrollTop = viewport.top + this.#scroll.clientTop * scale;
    const scrollBottom = scrollTop + this.#scroll.clientHeight * scale;
    if (top < scrollTop) {
      this.#scroll.scrollTop += (top - scrollTop) / scale;
    } else if (bottom > scrollBottom) {
      this.#scroll.scrollTop += (bottom - scrollBottom) / scale;
    }
  }

  #reconcileCards(container, items, isFolder, allowSpatial, activity) {
    container.parentElement.hidden = !items.length;
    const kind = isFolder ? "folder" : "tab";
    let layout = null;
    if (allowSpatial && items.length) {
      layout = resolveSpatialLayout(
        items,
        kind,
        row => row.persistentId ?? row.id,
        row => (isFolder ? row.position : row.membership?.position)
      );
      this.#layouts.set(kind, layout);
      container.dataset.atlasSpatial = kind;
      container.dataset.atlasCols = String(layout.cols);
      container.dataset.atlasRows = String(layout.maxRow);
      container.dataset.atlasDropRows = String(layout.dropRows);
      container.style.setProperty("--atlas-spatial-cols", String(layout.cols));
      container.style.setProperty("--atlas-spatial-rows", String(layout.maxRow));
    } else {
      if (allowSpatial) {
        this.#layouts.delete(kind);
      }
      delete container.dataset.atlasSpatial;
      delete container.dataset.atlasCols;
      delete container.dataset.atlasRows;
      delete container.dataset.atlasDropRows;
      container.style.removeProperty("--atlas-spatial-cols");
      container.style.removeProperty("--atlas-spatial-rows");
    }
    const ordered = layout ? layout.orderedItems : items;
    return reconcileChildren(
      container,
      ordered,
      row => row.persistentId ?? row.id,
      () => this.#createCard(isFolder),
      (item, row) => {
        const [node, action, grip] = item.children;
        const content = node.lastElementChild;
        const title = content.firstElementChild;
        const rowId = row.persistentId ?? row.id;
        const slot = layout?.positions.get(rowId);
        if (slot) {
          item.dataset.spatialCol = String(slot.x);
          item.dataset.spatialRow = String(slot.y);
          item.style.setProperty("--spatial-col", String(slot.x));
          item.style.setProperty("--spatial-row", String(slot.y));
        } else {
          delete item.dataset.spatialCol;
          delete item.dataset.spatialRow;
          item.style.removeProperty("--spatial-col");
          item.style.removeProperty("--spatial-row");
        }
        if (isFolder) {
          const hasSubfolders = row.subfolderCount > 0;
          const isEmpty = row.tabCount === 0 && !hasSubfolders;
          node.dataset.atlasFolder = row.id;
          node.title = row.name;
          node.toggleAttribute("data-has-subfolders", hasSubfolders);
          node.toggleAttribute("data-empty-folder", isEmpty);
          const folderIcon = node.firstElementChild;
          folderIcon.toggleAttribute("data-nested", hasSubfolders);
          showFolderIcon(folderIcon, row.icon);
          action.dataset.atlasEditId = row.id;
          this.#document.l10n.setAttributes(action, "zoar-atlas-card-actions", {
            name: row.name,
          });
          grip.hidden = !allowSpatial;
          grip.dataset.atlasGripId = row.id;
          this.#document.l10n.setAttributes(grip, "zoar-atlas-grip", {
            name: row.name,
          });
          setText(title, row.name);
          const meta = title.nextElementSibling;
          if (isEmpty) {
            this.#document.l10n.setAttributes(meta, "zoar-atlas-folder-empty");
          } else if (hasSubfolders && row.tabCount > 0) {
            this.#document.l10n.setAttributes(
              meta,
              "zoar-atlas-folder-count-with-subfolders",
              { folders: row.subfolderCount, tabs: row.tabCount }
            );
          } else if (hasSubfolders) {
            this.#document.l10n.setAttributes(
              meta,
              "zoar-atlas-folder-subfolders-only",
              { folders: row.subfolderCount }
            );
          } else {
            this.#document.l10n.setAttributes(meta, "zoar-atlas-folder-count", {
              count: row.tabCount,
            });
          }
          return;
        }
        node.dataset.atlasTab = row.persistentId ?? "";
        setAtlasIconImage(node.firstElementChild, activity?.get(row.id)?.icon ?? "");
        node.disabled = !row.persistentId || !row.membership;
        node.draggable = !node.disabled;
        action.hidden = node.disabled;
        action.dataset.atlasEditId = row.persistentId ?? "";
        grip.hidden = !allowSpatial || node.disabled;
        grip.dataset.atlasGripId = row.persistentId ?? "";
        if (row.selected) {
          node.setAttribute("aria-current", "true");
        } else {
          node.removeAttribute("aria-current");
        }
        const isUnloaded = row.residency === "unloaded";
        const isLoadedBackground =
          !row.selected && !row.busy && row.residency === "inserted";
        node.dataset.atlasResidency = row.busy
          ? "loading"
          : row.selected
            ? "active"
            : isUnloaded
              ? "unloaded"
              : "loaded";
        const location = displayLocation(row.url);
        node.title = row.title || location || "";
        if (row.title || location) {
          this.#document.l10n.setAttributes(action, "zoar-atlas-card-actions", {
            name: row.title || location,
          });
          this.#document.l10n.setAttributes(grip, "zoar-atlas-grip", {
            name: row.title || location,
          });
        } else {
          this.#document.l10n.setAttributes(
            action,
            "zoar-atlas-card-actions-generic"
          );
          this.#document.l10n.setAttributes(grip, "zoar-atlas-grip-generic");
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
          isLoadedBackground,
          row.pending,
          isUnloaded,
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
    if (isFolder) {
      content.append(element(doc, "span", "zoar-atlas-card-location"));
    } else {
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
    action.setAttribute("aria-expanded", "false");
    const grip = button(doc, "zoar-atlas-card-grip");
    grip.dataset.atlasGrip = isFolder ? "folder" : "tab";
    grip.setAttribute("aria-pressed", "false");
    item.append(card, action, grip);
    return item;
  }
}
