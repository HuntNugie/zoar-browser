/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  button,
  element,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";

export class CommandCenterView {
  #document;
  #list;
  #status;
  #rows = new Map();
  #active;

  constructor(document) {
    this.#document = document;
    this.field = element(document, "div", "zoar-command-field");
    this.field.id = "zoar-command-field";
    const icon = element(document, "span", "zoar-command-icon");
    icon.dataset.icon = "search";
    icon.setAttribute("aria-hidden", "true");
    this.input = element(document, "input", null, "zoar-command-input");
    this.input.id = "zoar-command-input";
    this.input.type = "text";
    this.input.maxLength = 160;
    this.input.autocomplete = "off";
    this.input.spellcheck = false;
    this.input.setAttribute("role", "combobox");
    this.input.setAttribute("aria-autocomplete", "list");
    this.input.setAttribute("aria-controls", "zoar-command-list");
    this.input.setAttribute("aria-expanded", "true");
    this.closeButton = button(
      document,
      "zoar-command-close",
      "zoar-command-close"
    );
    const closeIcon = element(document, "span", "zoar-command-icon");
    closeIcon.dataset.icon = "close";
    closeIcon.setAttribute("aria-hidden", "true");
    this.closeButton.append(closeIcon);
    this.field.append(icon, this.input, this.closeButton);

    this.panel = element(document, "section");
    this.panel.id = "zoar-command-center";
    this.panel.dataset.zoarCommandResults = "";
    this.#list = element(
      document,
      "div",
      "zoar-command-list",
      "zoar-command-results"
    );
    this.#list.id = "zoar-command-list";
    this.#list.setAttribute("role", "listbox");
    this.#status = element(document, "p", "zoar-command-status");
    this.#status.setAttribute("role", "status");
    this.#status.hidden = true;
    this.panel.append(this.#list, this.#status);
  }

  render(groups, preferred) {
    const doc = this.#document;
    this.#rows.clear();
    this.#active = null;
    const fragment = doc.createDocumentFragment();
    for (const { kind, choices } of groups) {
      const group = element(doc, "div", "zoar-command-group");
      group.setAttribute("role", "group");
      const heading = element(
        doc,
        "div",
        "zoar-command-heading",
        `zoar-command-group-${kind}`
      );
      heading.id = `zoar-command-group-${kind}`;
      group.setAttribute("aria-labelledby", heading.id);
      group.append(heading);
      for (const choice of choices) {
        const option = this.#createOption(choice, this.#rows.size);
        this.#rows.set(choice.key, { choice, option });
        group.append(option);
      }
      fragment.append(group);
    }
    this.#list.replaceChildren(fragment);
    this.#list.hidden = !this.#rows.size;
    this.setBusy(false);
    this.showStatus(this.#rows.size ? null : "zoar-command-empty");
    this.setActive(
      this.#rows.has(preferred) ? preferred : this.#rows.keys().next().value
    );
  }

  setBusy(busy) {
    this.#list.setAttribute("aria-busy", String(busy));
  }

  #createOption(choice, index) {
    const doc = this.#document;
    const row = element(doc, "div", "zoar-command-option");
    row.id = `zoar-command-option-${index}`;
    row.dataset.commandChoice = choice.key;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    const icon = element(doc, "span", "zoar-command-icon");
    icon.dataset.icon = choice.icon;
    icon.setAttribute("aria-hidden", "true");
    const words = element(doc, "div", "zoar-command-text");
    const title = element(doc, "bdi", "zoar-command-title");
    if (choice.title) {
      title.textContent = choice.title;
    } else {
      doc.l10n.setAttributes(title, "zoar-atlas-untitled");
    }
    words.append(title);
    if (choice.details.length) {
      const details = element(doc, "bdi", "zoar-command-detail");
      details.textContent = choice.details.join(" › ");
      words.title = `${choice.title}\n${details.textContent}`;
      words.append(details);
    }
    row.append(icon, words);
    if (choice.states?.length) {
      const states = element(doc, "span", "zoar-command-states");
      for (const state of choice.states) {
        states.append(element(doc, "span", null, `zoar-atlas-state-${state}`));
      }
      row.append(states);
    }
    return row;
  }

  showStatus(id) {
    this.#status.hidden = !id;
    if (id) {
      this.#document.l10n.setAttributes(this.#status, id);
    } else {
      this.#status.removeAttribute("data-l10n-id");
      this.#status.textContent = "";
    }
  }

  get activeKey() {
    return this.#active;
  }

  getChoice(key) {
    return this.#rows.get(key)?.choice;
  }

  move(step) {
    const keys = [...this.#rows.keys()];
    if (keys.length) {
      const index = keys.indexOf(this.#active);
      this.setActive(keys[(index + step + keys.length) % keys.length], true);
    }
  }

  setActive(key, scroll = false) {
    this.#rows.get(this.#active)?.option.setAttribute("aria-selected", "false");
    this.#active = key;
    const row = this.#rows.get(key)?.option;
    if (row) {
      row.setAttribute("aria-selected", "true");
      this.input.setAttribute("aria-activedescendant", row.id);
      if (scroll) {
        row.scrollIntoView({ block: "nearest" });
      }
    } else {
      this.input.removeAttribute("aria-activedescendant");
    }
  }

  destroy() {
    this.input.value = "";
    this.field.remove();
    this.panel.remove();
    this.#list.replaceChildren();
    this.#rows.clear();
  }
}
