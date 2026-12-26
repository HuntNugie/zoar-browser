/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  button,
  element,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";

const VIEWPORT_MARGIN_PX = 12;
const TOOLTIP_GAP_PX = 10;

function makeSiteIcon(doc, item, wrapClass, imgClass) {
  const wrap = element(doc, "span", wrapClass);
  wrap.setAttribute("aria-hidden", "true");
  if (item.icon) {
    const img = element(doc, "img", imgClass);
    img.alt = "";
    img.src = item.icon;
    img.decoding = "async";
    img.loading = "eager";
    img.addEventListener(
      "error",
      () => {
        img.remove();
        wrap.dataset.dockGlyph = "globe";
      },
      { once: true }
    );
    wrap.append(img);
    return wrap;
  }
  wrap.dataset.dockGlyph = "globe";
  return wrap;
}

function statusLabel(state) {
  if (state === "active") {
    return "Active";
  }
  if (state === "unloaded") {
    return "Unloaded";
  }
  if (state === "loading") {
    return "Loading";
  }
  return "Loaded";
}

function accessibleTabLabel(item) {
  const primary = item.title || item.domain || "Untitled tab";
  const parts = [primary];
  if (item.domain && item.domain !== primary) {
    parts.push(item.domain);
  }
  parts.push("Pinned", statusLabel(item.state));
  return parts.join(", ");
}

export class DynamicDockView {
  #window;
  #document;
  #bar;
  #strip;
  #empty;
  #status;
  #tooltip;
  #tooltipTitle;
  #tooltipSubtitle;
  #manager;
  #manageCount = null;
  #manageSearch = null;
  #manageList = null;
  #manageEmpty = null;
  #managerOpen = false;
  #itemsById = new Map();
  #manageItemsById = new Map();
  #tooltipTargetId = null;

  constructor(window) {
    this.#window = window;
    const doc = (this.#document = window.document);

    this.panel = element(doc, "section");
    this.panel.id = "zoar-dynamic-dock";
    this.panel.dataset.zoarDock = "";
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-labelledby", "zoar-dock-title");

    const title = element(doc, "h2", "zoar-dock-sr-title", "zoar-dock-title");
    title.id = "zoar-dock-title";

    // Floating hover/focus tooltip placed outside the horizontal scroll strip
    // so overflow scrolling never clips it.
    this.#tooltip = element(doc, "div", "zoar-dock-tooltip");
    this.#tooltip.id = "zoar-dock-tooltip";
    this.#tooltip.setAttribute("role", "tooltip");
    this.#tooltip.hidden = true;
    this.#tooltipTitle = element(doc, "bdi", "zoar-dock-tooltip-title");
    this.#tooltipSubtitle = element(doc, "span", "zoar-dock-tooltip-domain");
    this.#tooltipSubtitle.hidden = true;
    this.#tooltip.append(this.#tooltipTitle, this.#tooltipSubtitle);

    // Compact anchored Manage Pinned Tabs container (populated on-demand only).
    this.#manager = element(doc, "section", "zoar-dock-manager");
    this.#manager.id = "zoar-dock-manager";
    this.#manager.setAttribute("role", "dialog");
    this.#manager.setAttribute("aria-labelledby", "zoar-dock-manage-title");
    this.#manager.hidden = true;

    this.#status = element(doc, "p", "zoar-dock-status");
    this.#status.setAttribute("role", "status");
    this.#status.hidden = true;

    // Main floating application-style dock bar:
    // [ Horizontally scrolling pinned icons | Empty state ] | [ Manage Pinned Tabs Settings ]
    this.#bar = element(doc, "div", "zoar-dock-bar");
    this.#strip = element(doc, "div", "zoar-dock-strip");
    this.#strip.setAttribute("role", "toolbar");
    doc.l10n.setAttributes(this.#strip, "zoar-dock-toolbar");

    this.#empty = element(doc, "p", "zoar-dock-empty", "zoar-dock-empty");
    this.#empty.hidden = true;

    const actions = element(doc, "div", "zoar-dock-actions");
    this.manageButton = button(doc, "zoar-dock-manage", "zoar-dock-manage");
    this.manageButton.dataset.dockManage = "";
    this.manageButton.setAttribute("aria-haspopup", "dialog");
    this.manageButton.setAttribute("aria-expanded", "false");
    this.manageButton.setAttribute("aria-controls", "zoar-dock-manager");
    actions.append(this.manageButton);

    this.#bar.append(this.#strip, this.#empty, actions);
    this.panel.append(
      title,
      this.#tooltip,
      this.#manager,
      this.#status,
      this.#bar
    );
  }

  get strip() {
    return this.#strip;
  }

  get manager() {
    return this.#manager;
  }

  get manageSearch() {
    return this.#manageSearch;
  }

  get isManagerOpen() {
    return this.#managerOpen;
  }

  getItem(tabId) {
    return this.#itemsById.get(tabId) ?? null;
  }

  getManageItem(tabId) {
    return this.#manageItemsById.get(tabId) ?? null;
  }

  get tooltipTargetId() {
    return this.#tooltipTargetId;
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
      this.manageButton;
    first?.focus({ preventScroll: true });
  }

  moveFocus(direction) {
    const buttons = [
      ...this.#strip.querySelectorAll("button:not([hidden])"),
      this.manageButton,
    ];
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
    const target = buttons[next];
    if (!target) {
      return;
    }
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
    target.focus({ preventScroll: true });
  }

  showTooltip(item, anchor) {
    if (!item || !anchor?.isConnected || this.#managerOpen) {
      this.hideTooltip();
      return;
    }
    const primary = item.title || item.domain || "Untitled tab";
    this.#tooltipTargetId = item.id;
    this.#tooltipTitle.textContent = primary;

    const subtitleParts = [];
    if (item.domain && item.domain !== primary) {
      subtitleParts.push(item.domain);
    }
    if (item.state === "unloaded") {
      subtitleParts.push("Unloaded");
    } else if (item.state === "loading") {
      subtitleParts.push("Loading");
    }
    if (subtitleParts.length) {
      this.#tooltipSubtitle.textContent = subtitleParts.join(" · ");
      this.#tooltipSubtitle.hidden = false;
    } else {
      this.#tooltipSubtitle.textContent = "";
      this.#tooltipSubtitle.hidden = true;
    }

    this.#tooltip.hidden = false;
    this.#positionTooltip(anchor);
  }

  repositionTooltip() {
    if (!this.#tooltipTargetId || this.#tooltip.hidden) {
      return;
    }
    const anchor = this.#strip.querySelector(
      `[data-dock-tab="${this.#window.CSS.escape(this.#tooltipTargetId)}"]`
    );
    if (!anchor) {
      this.hideTooltip();
      return;
    }
    this.#positionTooltip(anchor);
  }

  #positionTooltip(anchor) {
    const win = this.#window;
    const anchorRect = anchor.getBoundingClientRect();
    const barRect = this.#bar.getBoundingClientRect();
    const stripRect = this.#strip.getBoundingClientRect();
    if (
      anchorRect.width <= 0 ||
      anchorRect.right < stripRect.left + 4 ||
      anchorRect.left > stripRect.right - 4
    ) {
      this.hideTooltip();
      return;
    }
    this.#tooltip.style.insetInlineStart = "0px";
    this.#tooltip.style.insetBlockStart = "0px";
    const panelRect = this.panel.getBoundingClientRect();
    const tipRect = this.#tooltip.getBoundingClientRect();
    const center = anchorRect.left + anchorRect.width / 2;
    const minLeft = VIEWPORT_MARGIN_PX;
    const maxLeft = Math.max(
      minLeft,
      win.innerWidth - tipRect.width - VIEWPORT_MARGIN_PX
    );
    const viewportLeft = Math.round(
      Math.max(minLeft, Math.min(maxLeft, center - tipRect.width / 2))
    );
    const viewportTop = Math.max(
      VIEWPORT_MARGIN_PX,
      Math.round(barRect.top - tipRect.height - TOOLTIP_GAP_PX)
    );
    this.#tooltip.style.insetInlineStart = `${Math.round(viewportLeft - panelRect.left)}px`;
    this.#tooltip.style.insetBlockStart = `${Math.round(viewportTop - panelRect.top)}px`;
  }

  hideTooltip() {
    this.#tooltipTargetId = null;
    this.#tooltip.hidden = true;
    this.#tooltipTitle.textContent = "";
    this.#tooltipSubtitle.textContent = "";
    this.#tooltipSubtitle.hidden = true;
  }

  openManager() {
    if (this.#managerOpen) {
      return;
    }
    const doc = this.#document;
    this.hideTooltip();
    this.#managerOpen = true;
    this.manageButton.setAttribute("aria-expanded", "true");
    this.manageButton.toggleAttribute("data-dock-manage-open", true);

    const header = element(doc, "header", "zoar-dock-manage-header");
    const headingGroup = element(doc, "div", "zoar-dock-manage-heading");
    const title = element(
      doc,
      "h3",
      "zoar-dock-manage-title",
      "zoar-dock-manage-title"
    );
    title.id = "zoar-dock-manage-title";
    this.#manageCount = element(doc, "span", "zoar-dock-manage-count");
    headingGroup.append(title, this.#manageCount);

    const closeBtn = button(
      doc,
      "zoar-dock-manage-close",
      "zoar-dock-manage-close"
    );
    closeBtn.dataset.dockManageClose = "";
    header.append(headingGroup, closeBtn);

    const searchWrap = element(doc, "div", "zoar-dock-manage-search-wrap");
    this.#manageSearch = element(doc, "input", "zoar-dock-manage-search");
    this.#manageSearch.type = "search";
    this.#manageSearch.id = "zoar-dock-manage-search";
    this.#manageSearch.autocomplete = "off";
    this.#manageSearch.spellcheck = false;
    doc.l10n.setAttributes(this.#manageSearch, "zoar-dock-manage-search");
    searchWrap.append(this.#manageSearch);

    this.#manageList = element(doc, "div", "zoar-dock-manage-list");
    this.#manageList.setAttribute("role", "list");
    doc.l10n.setAttributes(this.#manageList, "zoar-dock-manage-list");

    this.#manageEmpty = element(doc, "p", "zoar-dock-manage-empty");
    this.#manageEmpty.hidden = true;

    this.#manager.replaceChildren(
      header,
      searchWrap,
      this.#manageList,
      this.#manageEmpty
    );
    this.#manager.hidden = false;
  }

  closeManager() {
    if (!this.#managerOpen) {
      return;
    }
    this.#managerOpen = false;
    this.manageButton.setAttribute("aria-expanded", "false");
    this.manageButton.toggleAttribute("data-dock-manage-open", false);
    this.#manageItemsById.clear();
    this.#manageCount = null;
    this.#manageSearch = null;
    this.#manageList = null;
    this.#manageEmpty = null;
    this.#manager.hidden = true;
    this.#manager.replaceChildren();
  }

  renderManager(projection) {
    if (!this.#managerOpen || !this.#manageList) {
      return;
    }
    const doc = this.#document;
    const focusedManageId = doc.activeElement?.dataset?.dockManageTab ?? null;
    this.#manageItemsById.clear();

    if (this.#manageCount) {
      doc.l10n.setAttributes(this.#manageCount, "zoar-dock-manage-count", {
        count: projection.pinnedCount,
      });
    }

    const rows = [];
    for (const item of projection.items) {
      this.#manageItemsById.set(item.id, item);
      const wrap = element(doc, "div", "zoar-dock-manage-item");
      wrap.setAttribute("role", "listitem");

      const row = button(doc, "zoar-dock-manage-row");
      row.setAttribute("role", "checkbox");
      row.setAttribute("aria-checked", String(item.pinned));
      row.dataset.dockManageTab = item.id;
      row.dataset.dockManageState = item.state;
      row.toggleAttribute("data-dock-manage-pinned", item.pinned);

      const check = element(doc, "span", "zoar-dock-manage-check");
      check.setAttribute("aria-hidden", "true");

      const icon = makeSiteIcon(
        doc,
        item,
        "zoar-dock-manage-icon",
        "zoar-dock-manage-favicon"
      );

      const text = element(doc, "span", "zoar-dock-manage-text");
      const title = element(doc, "bdi", "zoar-dock-manage-row-title");
      if (item.title) {
        title.textContent = item.title;
      } else {
        doc.l10n.setAttributes(title, "zoar-atlas-untitled");
      }

      const metaParts = [];
      if (item.domain && item.domain !== item.title) {
        metaParts.push(item.domain);
      }
      if (item.workspaceName) {
        metaParts.push(item.workspaceName);
      }
      const meta = element(doc, "span", "zoar-dock-manage-row-meta");
      meta.textContent = metaParts.join(" · ");
      meta.hidden = !metaParts.length;
      text.append(title, meta);

      const state = element(doc, "span", "zoar-dock-manage-row-state");
      state.dataset.dockManageState = item.state;
      if (item.state === "unloaded") {
        state.textContent = "Unloaded";
      } else if (item.state === "active") {
        state.textContent = "Active";
      } else if (item.state === "loading") {
        state.textContent = "Loading";
      } else {
        state.hidden = true;
      }

      const labelParts = [
        item.title || item.domain || "Untitled tab",
        item.domain && item.domain !== item.title ? item.domain : "",
        item.workspaceName,
        statusLabel(item.state),
      ].filter(Boolean);
      row.setAttribute("aria-label", labelParts.join(", "));

      row.append(check, icon, text, state);
      wrap.append(row);
      rows.push(wrap);
    }

    this.#manageList.replaceChildren(...rows);
    const hasItems = rows.length > 0;
    this.#manageList.hidden = !hasItems;
    if (this.#manageEmpty) {
      this.#manageEmpty.hidden = hasItems;
      if (!hasItems) {
        doc.l10n.setAttributes(
          this.#manageEmpty,
          projection.query ? "zoar-dock-manage-empty" : "zoar-dock-manage-none"
        );
      }
    }

    if (focusedManageId) {
      const replacement = this.#manageList.querySelector(
        `[data-dock-manage-tab="${this.#window.CSS.escape(focusedManageId)}"]`
      );
      if (replacement) {
        replacement.focus({ preventScroll: true });
      }
    }
  }

  moveManagerFocus(direction) {
    if (!this.#managerOpen || !this.#manageList) {
      return;
    }
    const focusables = [
      ...(this.#manageSearch ? [this.#manageSearch] : []),
      ...this.#manageList.querySelectorAll("[data-dock-manage-tab]"),
    ];
    if (!focusables.length) {
      return;
    }
    const index = focusables.indexOf(this.#document.activeElement);
    const current = index === -1 ? 0 : index;
    const next = (current + direction + focusables.length) % focusables.length;
    const target = focusables[next];
    if (!target) {
      return;
    }
    target.scrollIntoView({ block: "nearest" });
    target.focus({ preventScroll: true });
  }

  render(projection) {
    const doc = this.#document;
    const focusedTabId = doc.activeElement?.dataset?.dockTab ?? null;
    const prevTooltipId = this.#tooltipTargetId;
    this.#itemsById.clear();
    const nodes = [];

    for (const tab of projection.tabs) {
      this.#itemsById.set(tab.id, tab);
      const node = button(doc, "zoar-dock-item");
      node.dataset.dockTab = tab.id;
      node.dataset.dockState = tab.state;
      node.setAttribute("aria-label", accessibleTabLabel(tab));
      if (tab.selected) {
        node.setAttribute("aria-current", "true");
      }

      const icon = makeSiteIcon(doc, tab, "zoar-dock-icon", "zoar-dock-favicon");
      node.append(icon);

      // Minimal lifecycle corner indicator only when unloaded or loading.
      if (tab.state === "unloaded" || tab.state === "loading") {
        const badge = element(doc, "span", "zoar-dock-state-dot");
        badge.setAttribute("aria-hidden", "true");
        badge.dataset.dockBadge = tab.state;
        node.append(badge);
      }

      nodes.push(node);
    }

    this.#strip.replaceChildren(...nodes);
    const isEmpty = nodes.length === 0;
    this.#strip.hidden = isEmpty;
    this.#empty.hidden = !isEmpty;

    if (focusedTabId) {
      const replacement = this.#strip.querySelector(
        `[data-dock-tab="${this.#window.CSS.escape(focusedTabId)}"]`
      );
      if (replacement) {
        replacement.focus({ preventScroll: true });
      } else if (!this.#managerOpen) {
        this.focusInitial();
      }
    }

    if (prevTooltipId && !this.#managerOpen) {
      const liveItem = this.#itemsById.get(prevTooltipId);
      const liveAnchor = this.#strip.querySelector(
        `[data-dock-tab="${this.#window.CSS.escape(prevTooltipId)}"]`
      );
      if (liveItem && liveAnchor) {
        this.showTooltip(liveItem, liveAnchor);
      } else {
        this.hideTooltip();
      }
    } else if (isEmpty) {
      this.hideTooltip();
    }
  }

  destroy() {
    this.hideTooltip();
    this.closeManager();
    this.#itemsById.clear();
    this.#manageItemsById.clear();
    this.panel.remove();
  }
}
