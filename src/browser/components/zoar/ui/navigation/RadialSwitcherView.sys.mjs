/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  button,
  element,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";

const RING_RADIUS_PX = 152;
export const RADIAL_MIN_WIDTH = 600;
export const RADIAL_MIN_HEIGHT = 460;

function makeIcon(doc, item, className) {
  const wrap = element(doc, "span", className);
  wrap.setAttribute("aria-hidden", "true");
  if (item.icon) {
    const img = element(doc, "img", "zoar-radial-favicon");
    img.alt = "";
    img.src = item.icon;
    img.decoding = "async";
    wrap.append(img);
    return wrap;
  }
  wrap.dataset.radialGlyph = "tab";
  return wrap;
}

function stateL10n(state) {
  switch (state) {
    case "active":
      return "zoar-atlas-state-selected";
    case "loading":
      return "zoar-atlas-state-busy";
    case "unloaded":
      return "zoar-atlas-state-unloaded";
    default:
      return "zoar-atlas-state-loaded";
  }
}

export class RadialSwitcherView {
  #document;
  #stage;
  #ring;
  #center;
  #centerIcon;
  #centerTitle;
  #centerMeta;
  #centerState;
  #centerCounter;
  #hint;
  #overflowToggle;
  #list;
  #status;
  #empty;
  #layout = "ring";
  #overflowOpen = false;

  constructor(window) {
    const doc = (this.#document = window.document);
    this.panel = element(doc, "section");
    this.panel.id = "zoar-radial-switcher";
    this.panel.dataset.zoarRadial = "";
    this.panel.dataset.radialLayout = "ring";
    this.panel.setAttribute("role", "dialog");
    this.panel.setAttribute("aria-labelledby", "zoar-radial-title");
    this.panel.tabIndex = -1;

    const title = element(doc, "h2", "zoar-radial-sr-title", "zoar-radial-title");
    title.id = "zoar-radial-title";

    this.#stage = element(doc, "div", "zoar-radial-stage");
    this.#ring = element(doc, "div", "zoar-radial-ring");
    this.#ring.setAttribute("role", "listbox");
    doc.l10n.setAttributes(this.#ring, "zoar-radial-ring-label");

    this.#center = element(doc, "div", "zoar-radial-center");
    this.#centerIcon = element(doc, "span", "zoar-radial-center-icon");
    this.#centerIcon.setAttribute("aria-hidden", "true");
    this.#centerTitle = element(doc, "bdi", "zoar-radial-center-title");
    this.#centerMeta = element(doc, "span", "zoar-radial-center-meta");
    this.#centerState = element(doc, "span", "zoar-radial-center-state");
    this.#centerCounter = element(doc, "span", "zoar-radial-center-counter");
    this.#hint = element(doc, "span", "zoar-radial-hint", "zoar-radial-hint");
    this.#center.append(
      this.#centerIcon,
      this.#centerTitle,
      this.#centerMeta,
      this.#centerState,
      this.#centerCounter,
      this.#hint
    );
    this.#stage.append(this.#ring, this.#center);

    const footer = element(doc, "div", "zoar-radial-controls");
    this.#overflowToggle = button(
      doc,
      "zoar-radial-overflow-toggle",
      "zoar-radial-show-all"
    );
    this.#overflowToggle.dataset.radialOverflowToggle = "";
    this.#overflowToggle.setAttribute("aria-expanded", "false");
    this.#overflowToggle.hidden = true;

    const cancelBtn = button(doc, "zoar-radial-cancel", "zoar-atlas-cancel");
    cancelBtn.dataset.radialCancel = "";
    footer.append(this.#overflowToggle, cancelBtn);

    this.#list = element(doc, "div", "zoar-radial-list");
    this.#list.setAttribute("role", "listbox");
    doc.l10n.setAttributes(this.#list, "zoar-radial-list-label");
    this.#list.hidden = true;

    this.#empty = element(doc, "p", "zoar-radial-empty", "zoar-radial-empty");
    this.#empty.hidden = true;

    this.#status = element(doc, "p", "zoar-radial-status");
    this.#status.setAttribute("role", "status");
    this.#status.hidden = true;

    this.panel.append(
      title,
      this.#stage,
      this.#empty,
      footer,
      this.#list,
      this.#status
    );
  }

  get layout() {
    return this.#layout;
  }

  setLayout(layout) {
    if (this.#layout === layout) {
      return;
    }
    this.#layout = layout;
    this.panel.dataset.radialLayout = layout;
  }

  setCtrlTabMode(active) {
    const isCtrlTab = Boolean(active);
    this.panel.toggleAttribute("data-radial-ctrltab", isCtrlTab);
    this.#document.l10n.setAttributes(
      this.#hint,
      isCtrlTab ? "zoar-radial-hint-ctrltab" : "zoar-radial-hint"
    );
  }

  toggleOverflow(force) {
    this.#overflowOpen =
      typeof force === "boolean" ? force : !this.#overflowOpen;
    this.#overflowToggle.setAttribute(
      "aria-expanded",
      String(this.#overflowOpen)
    );
  }

  showStatus(label, error = false) {
    this.#status.hidden = false;
    this.#status.toggleAttribute("data-radial-error", error);
    this.#document.l10n.setAttributes(this.#status, label);
  }

  clearStatus() {
    this.#status.hidden = true;
    this.#status.removeAttribute("data-l10n-id");
    this.#status.textContent = "";
  }

  focus() {
    this.panel.focus({ preventScroll: true });
  }

  render(session) {
    const doc = this.#document;
    const { candidates, ring, overflow, highlightIndex } = session;
    const isEmpty = !candidates.length;
    this.#empty.hidden = !isEmpty;
    this.#stage.hidden = isEmpty || this.#layout === "list";

    if (isEmpty) {
      this.#ring.replaceChildren();
      this.#list.replaceChildren();
      this.#list.hidden = true;
      this.#overflowToggle.hidden = true;
      this.panel.removeAttribute("aria-activedescendant");
      return;
    }

    // Automatically open overflow list if keyboard highlight moved past the ring.
    if (highlightIndex >= ring.length && overflow.length) {
      this.#overflowOpen = true;
      this.#overflowToggle.setAttribute("aria-expanded", "true");
    }

    const highlighted = candidates[highlightIndex] ?? candidates[0];
    this.#renderCenter(highlighted, highlightIndex, candidates.length);

    if (this.#layout === "ring") {
      const ringNodes = ring.map((item, index) => {
        const angle = -Math.PI / 2 + (index / ring.length) * Math.PI * 2;
        const x = Math.round(Math.cos(angle) * RING_RADIUS_PX);
        const y = Math.round(Math.sin(angle) * RING_RADIUS_PX);
        const node = button(doc, "zoar-radial-node");
        node.id = `zoar-radial-opt-${index}`;
        node.setAttribute("role", "option");
        node.dataset.radialIndex = String(index);
        node.dataset.radialTab = item.id;
        node.dataset.radialState = item.state;
        node.toggleAttribute("data-radial-active", item.selected);
        node.toggleAttribute(
          "data-radial-highlighted",
          index === highlightIndex
        );
        node.setAttribute("aria-selected", String(index === highlightIndex));
        if (item.selected) {
          node.setAttribute("aria-current", "true");
        }
        node.style.setProperty("--radial-x", `${x}px`);
        node.style.setProperty("--radial-y", `${y}px`);
        node.title = [
          item.title || item.domain || "Untitled tab",
          item.selected ? "Active" : item.state === "unloaded" ? "Unloaded" : "Loaded",
          item.workspaceName,
        ]
          .filter(Boolean)
          .join(" · ");

        const icon = makeIcon(doc, item, "zoar-radial-node-icon");
        const label = element(doc, "bdi", "zoar-radial-node-title");
        if (item.title) {
          label.textContent = item.title;
        } else {
          doc.l10n.setAttributes(label, "zoar-atlas-untitled");
        }
        const indicator = element(doc, "span", "zoar-radial-node-badge");
        indicator.setAttribute("aria-hidden", "true");
        if (item.selected) {
          indicator.dataset.radialBadge = "active";
        } else if (item.state === "unloaded") {
          indicator.dataset.radialBadge = "unloaded";
        } else if (item.state === "loading") {
          indicator.dataset.radialBadge = "loading";
        } else {
          indicator.hidden = true;
        }
        node.append(icon, label, indicator);
        return node;
      });
      this.#ring.replaceChildren(...ringNodes);

      const hasOverflow = overflow.length > 0;
      this.#overflowToggle.hidden = !hasOverflow;
      if (hasOverflow) {
        doc.l10n.setAttributes(
          this.#overflowToggle,
          this.#overflowOpen ? "zoar-radial-hide-all" : "zoar-radial-show-all",
          { count: candidates.length, more: overflow.length }
        );
      }
      this.#list.hidden = !hasOverflow || !this.#overflowOpen;
      if (!this.#list.hidden) {
        this.#renderListRows(candidates, highlightIndex, ring.length);
      } else {
        this.#list.replaceChildren();
      }
    } else {
      // Narrow / compact viewport: accessible vertical MRU list fallback for ALL open tabs.
      this.#ring.replaceChildren();
      this.#overflowToggle.hidden = true;
      this.#list.hidden = false;
      this.#renderListRows(candidates, highlightIndex, 0);
    }

    const activeOptId =
      this.#layout === "ring" && highlightIndex < ring.length
        ? `zoar-radial-opt-${highlightIndex}`
        : `zoar-radial-row-${highlightIndex}`;
    this.panel.setAttribute("aria-activedescendant", activeOptId);
    const activeRow = this.#list.querySelector(
      `[data-radial-index="${highlightIndex}"]`
    );
    activeRow?.scrollIntoView?.({ block: "nearest" });
  }

  #renderCenter(item, index, total) {
    const doc = this.#document;
    this.#centerIcon.replaceChildren();
    if (item.icon) {
      const img = element(doc, "img", "zoar-radial-favicon");
      img.alt = "";
      img.src = item.icon;
      img.decoding = "async";
      this.#centerIcon.removeAttribute("data-radial-glyph");
      this.#centerIcon.append(img);
    } else {
      this.#centerIcon.dataset.radialGlyph = "tab";
    }
    if (item.title) {
      this.#centerTitle.removeAttribute("data-l10n-id");
      this.#centerTitle.textContent = item.title;
    } else {
      doc.l10n.setAttributes(this.#centerTitle, "zoar-atlas-untitled");
    }
    const metaParts = [item.domain, item.workspaceName].filter(Boolean);
    this.#centerMeta.textContent = metaParts.join(" · ");
    this.#centerState.dataset.radialState = item.state;
    doc.l10n.setAttributes(this.#centerState, stateL10n(item.state));
    this.#centerCounter.textContent = `${index + 1} / ${total}`;
  }

  #renderListRows(candidates, highlightIndex, startIndex) {
    const doc = this.#document;
    const rows = [];
    for (let index = startIndex; index < candidates.length; index++) {
      const item = candidates[index];
      const row = button(doc, "zoar-radial-row");
      row.id = `zoar-radial-row-${index}`;
      row.setAttribute("role", "option");
      row.dataset.radialIndex = String(index);
      row.dataset.radialTab = item.id;
      row.dataset.radialState = item.state;
      row.toggleAttribute("data-radial-active", item.selected);
      row.toggleAttribute("data-radial-highlighted", index === highlightIndex);
      row.setAttribute("aria-selected", String(index === highlightIndex));
      if (item.selected) {
        row.setAttribute("aria-current", "true");
      }

      const icon = makeIcon(doc, item, "zoar-radial-row-icon");
      const text = element(doc, "span", "zoar-radial-row-text");
      const title = element(doc, "bdi", "zoar-radial-row-title");
      if (item.title) {
        title.textContent = item.title;
      } else {
        doc.l10n.setAttributes(title, "zoar-atlas-untitled");
      }
      const detail = element(doc, "span", "zoar-radial-row-detail");
      detail.textContent = [item.domain, item.workspaceName]
        .filter(Boolean)
        .join(" · ");
      text.append(title, detail);

      const state = element(doc, "span", "zoar-radial-row-state");
      state.dataset.radialState = item.state;
      doc.l10n.setAttributes(state, stateL10n(item.state));

      row.append(icon, text, state);
      rows.push(row);
    }
    this.#list.replaceChildren(...rows);
  }

  destroy() {
    this.panel.remove();
  }
}
