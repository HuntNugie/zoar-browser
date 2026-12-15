/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  button,
  element,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";

function makeIcon(doc, item) {
  const wrap = element(doc, "span", "zoar-dock-icon");
  wrap.setAttribute("aria-hidden", "true");
  if (item.kind === "folder") {
    wrap.dataset.dockGlyph = item.hasSubfolders ? "folder-nested" : "folder";
    return wrap;
  }
  if (item.icon) {
    const img = element(doc, "img", "zoar-dock-favicon");
    img.alt = "";
    img.src = item.icon;
    img.decoding = "async";
    wrap.append(img);
    return wrap;
  }
  wrap.dataset.dockGlyph = "tab";
  return wrap;
}

export class DynamicDockView {
  #document;
  #strip;
  #empty;
  #status;
  #itemsByKey = new Map();

  constructor(window) {
    const doc = (this.#document = window.document);
    this.panel = element(doc, "section");
    this.panel.id = "zoar-dynamic-dock";
    this.panel.dataset.zoarDock = "";
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-labelledby", "zoar-dock-title");

    const title = element(doc, "h2", "zoar-dock-sr-title", "zoar-dock-title");
    title.id = "zoar-dock-title";

    const bar = element(doc, "div", "zoar-dock-bar");
    this.#strip = element(doc, "div", "zoar-dock-strip");
    this.#strip.setAttribute("role", "toolbar");
    doc.l10n.setAttributes(this.#strip, "zoar-dock-toolbar");

    this.#empty = element(doc, "p", "zoar-dock-empty", "zoar-dock-empty");
    this.#empty.hidden = true;

    const actions = element(doc, "div", "zoar-dock-utilities");
    this.atlasButton = button(doc, "zoar-dock-utility", "zoar-dock-open-atlas");
    this.atlasButton.dataset.dockAtlas = "";
    this.radialButton = button(
      doc,
      "zoar-dock-utility",
      "zoar-dock-open-radial"
    );
    this.radialButton.dataset.dockRadial = "";
    this.closeButton = button(doc, "zoar-dock-utility", "zoar-dock-close");
    this.closeButton.dataset.dockClose = "";
    actions.append(this.atlasButton, this.radialButton, this.closeButton);

    bar.append(this.#strip, this.#empty, actions);

    this.#status = element(doc, "p", "zoar-dock-status");
    this.#status.setAttribute("role", "status");
    this.#status.hidden = true;

    this.panel.append(title, bar, this.#status);
  }

  getItem(key) {
    return this.#itemsByKey.get(key) ?? null;
  }

  showStatus(label, error = false) {
    this.#status.hidden = false;
    this.#status.toggleAttribute("data-dock-error", error);
    this.#document.l10n.setAttributes(this.#status, label);
  }

  clearStatus() {
    this.#status.hidden = true;
    this.#status.removeAttribute("data-l10n-id");
    this.#status.textContent = "";
  }

  focusInitial() {
    const first =
      this.#strip.querySelector('[aria-current="true"]') ??
      this.#strip.querySelector("button") ??
      this.atlasButton;
    first?.focus({ preventScroll: true });
  }

  moveFocus(direction) {
    const buttons = [...this.panel.querySelectorAll("button:not([hidden])")];
    if (!buttons.length) {
      return;
    }
    const index = buttons.indexOf(this.#document.activeElement);
    let next;
    if (direction === "home") {
      next = 0;
    } else if (direction === "end") {
      next = buttons.length - 1;
    } else {
      const current = index === -1 ? 0 : index;
      next = (current + direction + buttons.length) % buttons.length;
    }
    buttons[next]?.focus({ preventScroll: false });
  }

  render(projection) {
    const doc = this.#document;
    const focusedKey = doc.activeElement?.dataset?.dockKey;
    this.#itemsByKey.clear();
    const nodes = [];

    const addItem = item => {
      const key = `${item.kind}:${item.id}`;
      this.#itemsByKey.set(key, item);
      const node = button(doc, "zoar-dock-item");
      node.dataset.dockKey = key;
      node.dataset.dockKind = item.kind;
      node.dataset.dockGroup = item.dockGroup;
      if (item.kind === "tab") {
        node.dataset.dockState = item.state;
        if (item.selected) {
          node.setAttribute("aria-current", "true");
        }
      }
      const label = element(doc, "bdi", "zoar-dock-label");
      if (item.title) {
        label.textContent = item.title;
      } else {
        doc.l10n.setAttributes(label, "zoar-atlas-untitled");
      }
      const badge = element(doc, "span", "zoar-dock-badge");
      badge.setAttribute("aria-hidden", "true");
      if (item.kind === "tab") {
        if (item.pinned) {
          badge.dataset.dockBadge = "pinned";
        } else if (item.favorite) {
          badge.dataset.dockBadge = "favorite";
        } else if (item.state === "unloaded") {
          badge.dataset.dockBadge = "unloaded";
        } else if (item.state === "loading") {
          badge.dataset.dockBadge = "loading";
        } else {
          badge.hidden = true;
        }
        const statusHint =
          item.state === "active"
            ? "Active"
            : item.state === "unloaded"
              ? "Unloaded"
              : item.state === "loading"
                ? "Loading"
                : "Loaded";
        const parts = [
          item.title || item.domain || "Untitled tab",
          item.pinned ? "Pinned" : "",
          item.favorite ? "Favorite" : "",
          statusHint,
          item.workspaceName,
        ].filter(Boolean);
        node.title = parts.join(" · ");
        node.setAttribute("aria-label", parts.join(", "));
      } else {
        badge.hidden = true;
        const meta = item.hasSubfolders
          ? `${item.subfolderCount} folders, ${item.tabCount} tabs`
          : `${item.tabCount} tabs`;
        node.title = `${item.title} · ${meta}`;
        node.setAttribute("aria-label", `${item.title}, folder, ${meta}`);
      }
      node.append(makeIcon(doc, item), label, badge);
      nodes.push(node);
    };

    for (const tab of projection.tabs) {
      addItem(tab);
    }
    if (projection.tabs.length && projection.folders.length) {
      const divider = element(doc, "span", "zoar-dock-divider");
      divider.setAttribute("role", "separator");
      divider.setAttribute("aria-orientation", "vertical");
      nodes.push(divider);
    }
    for (const folder of projection.folders) {
      addItem(folder);
    }
    const totalOverflow =
      projection.overflowTabCount + projection.overflowFolderCount;
    if (totalOverflow > 0) {
      const more = button(doc, "zoar-dock-overflow");
      more.dataset.dockAtlas = "";
      doc.l10n.setAttributes(more, "zoar-dock-more", { count: totalOverflow });
      nodes.push(more);
    }

    this.#strip.replaceChildren(...nodes);
    const isEmpty = !projection.tabs.length && !projection.folders.length;
    this.#strip.hidden = isEmpty;
    this.#empty.hidden = !isEmpty;

    if (focusedKey) {
      const replacement = this.#strip.querySelector(
        `[data-dock-key="${doc.defaultView.CSS.escape(focusedKey)}"]`
      );
      if (replacement) {
        replacement.focus({ preventScroll: true });
      }
    }
  }

  destroy() {
    this.#itemsByKey.clear();
    this.panel.remove();
  }
}
