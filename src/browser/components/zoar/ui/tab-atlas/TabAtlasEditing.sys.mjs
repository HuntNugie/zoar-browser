/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  button,
  element,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";
import {
  clampSpatialPosition,
  getSpatialConfig,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasSpatial.sys.mjs";
import {
  chooseFolderImage,
  normalizeFolderImage,
  showFolderIcon,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/FolderIcon.sys.mjs";
import { readFolderIcon } from "moz-src:///browser/components/zoar/workspaces/WorkspaceSchema.sys.mjs";

const EDIT_ACTIONS = {
  "new-folder": ["folder.create"],
  folder: [
    "folder.rename",
    "folder.setIcon",
    "folder.move",
    "folder.setPosition",
    "folder.reorder",
    "folder.delete",
  ],
  tab: [
    "tab.move",
    "tab.reorder",
    "tab.setPosition",
    "tab.pin",
    "tab.unpin",
    "tab.favorite",
    "tab.unfavorite",
    "tab.close",
  ],
  workspace: ["workspace.create", "workspace.rename", "workspace.delete"],
};

function actionLabel(type) {
  return "zoar-atlas-action-" + type.replace(".", "-");
}

function ordered(records) {
  return [...records].sort((first, second) => first.order - second.order);
}

function nextOrder(records) {
  const last = Math.max(-1, ...records.map(record => record.order));
  return Math.min(last + 1, Number.MAX_SAFE_INTEGER);
}

function folderOptions(graph, workspaceId, excluded) {
  const children = new Map();
  for (const folder of ordered(graph.folders)) {
    if (folder.workspaceId === workspaceId) {
      const siblings = children.get(folder.parentId) ?? [];
      siblings.push(folder);
      children.set(folder.parentId, siblings);
    }
  }
  const options = [{ value: "", label: "zoar-atlas-workspace-root" }];
  const next = (children.get(null) ?? [])
    .toReversed()
    .map(folder => [folder, []]);
  while (next.length) {
    const [folder, parents] = next.pop();
    if (folder.id !== excluded) {
      const path = [...parents, folder.name];
      options.push({ value: folder.id, text: path.join(" / ") });
      for (const child of (children.get(folder.id) ?? []).toReversed()) {
        next.push([child, path.slice(-2)]);
      }
    }
  }
  return options;
}

function field(doc, target, node, label, args) {
  const wrapper = element(doc, "label", "zoar-atlas-edit-field");
  const title = element(doc, "span", "");
  if (label) {
    doc.l10n.setAttributes(title, label, args);
  }
  wrapper.append(title, node);
  target.append(wrapper);
  return node;
}

function addOptions(doc, select, options) {
  select.replaceChildren(
    ...options.map(({ value, text, label }) => {
      const option = element(doc, "option", "", label);
      option.value = value;
      if (text) {
        option.textContent = text;
      }
      return option;
    })
  );
}

function picker(doc, target, name, label, options) {
  const select = element(doc, "select");
  select.name = name;
  addOptions(doc, select, options);
  return field(doc, target, select, label);
}

function iconFields(view, doc, target, submit, initial, onFilePicker, signal) {
  const mode = picker(doc, target, "iconType", "zoar-atlas-folder-icon-type", [
    { value: "default", label: "zoar-atlas-folder-icon-default" },
    { value: "emoji", label: "zoar-atlas-folder-icon-emoji" },
    { value: "image", label: "zoar-atlas-folder-icon-image" },
  ]);
  mode.value = initial?.startsWith("emoji:") ? "emoji" : initial ? "image" : "default";
  let pixels = mode.value === "image" ? initial : null;
  let busy = false;
  const emoji = element(doc, "input");
  emoji.name = "emoji";
  emoji.type = "text";
  emoji.dir = "auto";
  emoji.value = mode.value === "emoji" ? initial.slice(6) : "";
  emoji.maxLength = 48;
  emoji.placeholder = "🌿";
  emoji.spellcheck = false;
  field(doc, target, emoji, "zoar-atlas-folder-icon-emoji");
  const choose = button(doc, "zoar-atlas-file-button", "zoar-atlas-folder-icon-file");
  target.append(choose);
  const preview = element(doc, "div", "zoar-atlas-icon-preview");
  const tile = element(doc, "span", "zoar-atlas-folder-icon");
  tile.setAttribute("aria-hidden", "true");
  preview.append(tile, element(doc, "span", null, "zoar-atlas-folder-icon-preview"));
  target.append(preview);

  const readIcon = () => {
    if (mode.value === "emoji") {
      return readFolderIcon("emoji:" + emoji.value.trim());
    }
    if (mode.value === "image") {
      if (!pixels) {
        throw new Error("Missing folder image");
      }
      return pixels;
    }
    return null;
  };
  const update = () => {
    emoji.parentElement.hidden = mode.value !== "emoji";
    choose.hidden = mode.value !== "image";
    choose.disabled = busy;
    let icon = null;
    try {
      icon = readIcon();
    } catch {
      // The Save action validates a nonempty, supported choice.
    }
    showFolderIcon(tile, icon);
    submit.disabled = busy;
  };
  mode.addEventListener("change", update, { signal });
  emoji.addEventListener("input", update, { signal });
  choose.addEventListener("click", async event => {
    if (!event.isTrusted || busy) {
      return;
    }
    busy = true;
    update();
    view.clearError();
    try {
      const file = await onFilePicker(() => chooseFolderImage(doc));
      if (file && !signal.aborted) {
        const normalized = await normalizeFolderImage(file, doc);
        if (!signal.aborted) {
          pixels = normalized;
        }
      }
    } catch {
      if (!signal.aborted) {
        view.showError("zoar-atlas-feedback-folder-image");
      }
    } finally {
      if (!signal.aborted) {
        busy = false;
        update();
        if (!choose.hidden && (!doc.activeElement || doc.activeElement === doc.body || !target.contains(doc.activeElement))) {
          choose.focus({ preventScroll: true });
        }
      }
    }
  }, { signal });
  update();
  return readIcon;
}

export function sameGroup(first, second) {
  return (
    first.workspaceId === second.workspaceId &&
    first.folderId === second.folderId
  );
}

export function openAtlasEditor(
  view,
  opener,
  snapshot,
  folderId,
  onSubmit,
  onCancel,
  signal,
  onTransition,
  onFilePicker
) {
  const { atlasEdit: kind, atlasEditId: id } = opener.dataset;
  const { graph, graphRevision, selectedWorkspaceId: workspaceId } = snapshot;
  const workspace = graph.workspaces.find(row => row.id === workspaceId);
  const folder = graph.folders.find(row => row.id === id);
  const tab = snapshot.tabs.find(row => row.persistentId === id);
  if (
    (kind === "folder" && folder?.workspaceId !== workspaceId) ||
    (kind === "tab" && !tab?.membership)
  ) {
    return null;
  }
  const peers = tab
    ? snapshot.tabs.filter(
        row =>
          row !== tab &&
          row.persistentId &&
          row.membership &&
          row.pinned === tab.pinned &&
          sameGroup(row.membership, tab.membership)
      )
    : [];
  const folderPeers = folder
    ? ordered(
        graph.folders.filter(
          row =>
            row !== folder &&
            row.workspaceId === folder.workspaceId &&
            row.parentId === folder.parentId
        )
      )
    : [];
  const actions = EDIT_ACTIONS[kind].filter(
    type =>
      (type !== "workspace.delete" ||
        workspaceId !== graph.defaultWorkspaceId) &&
      (type !== "folder.reorder" || folderPeers.length) &&
      (type !== "tab.reorder" || peers.length) &&
      (type !== "tab.setPosition" || !tab?.pinned) &&
      (type !== "tab.pin" || !tab?.pinned) &&
      (type !== "tab.unpin" || tab?.pinned) &&
      (type !== "tab.favorite" || !tab?.membership?.favorite) &&
      (type !== "tab.unfavorite" || Boolean(tab?.membership?.favorite))
  );
  const doc = opener.ownerDocument;
  const local = new doc.defaultView.AbortController();
  const close = restore => {
    signal.removeEventListener("abort", close);
    local.abort();
    view.editorHost.replaceChildren();
    opener.setAttribute("aria-expanded", "false");
    opener.removeAttribute("aria-controls");
    if (restore === true) {
      if (opener.isConnected) {
        opener.focus({ preventScroll: true });
      } else {
        view.focusWorkspace();
      }
    }
  };
  signal.addEventListener("abort", close, { once: true });
  const listen = { signal: local.signal };
  const popover = element(doc, "div", "zoar-atlas-popover");
  popover.id = "zoar-atlas-popover";
  opener.setAttribute("aria-expanded", "true");
  opener.setAttribute("aria-controls", popover.id);
  view.editorHost.append(popover);
  view.anchorEditor(opener, local.signal);

  const form = element(doc, "form", "zoar-atlas-editor");
  form.noValidate = true;
  const heading = element(doc, "h2", "zoar-atlas-edit-heading");
  heading.id = "zoar-atlas-edit-heading";
  form.setAttribute("aria-labelledby", heading.id);
  const controls = element(doc, "div", "zoar-atlas-edit-fields");
  const buttons = element(doc, "div", "zoar-atlas-edit-buttons");
  const cancel = button(doc, "", "zoar-atlas-cancel");
  cancel.dataset.atlasCancel = "";
  const submit = button(doc, "", "zoar-atlas-apply");
  submit.dataset.atlasApply = "";
  buttons.append(cancel, submit);
  form.append(heading, controls, buttons);

  let type;
  let readIcon;
  const renderFields = action => {
    type = action;
    const destructive = type.endsWith(".delete");
    form.dataset.atlasOperation = type;
    doc.l10n.setAttributes(heading, actionLabel(type));
    controls.replaceChildren();
    submit.type = destructive ? "button" : "submit";
    submit.toggleAttribute("data-atlas-destructive", destructive);
    doc.l10n.setAttributes(
      submit,
      destructive
        ? "zoar-atlas-confirm-delete"
        : type.endsWith(".rename") || type === "folder.setIcon"
          ? "zoar-atlas-save-name"
          : actionLabel(type)
    );
    if (type.endsWith(".rename") || type.endsWith(".create")) {
      const input = element(doc, "input");
      input.type = "text";
      input.name = "name";
      input.required = true;
      input.setAttribute("aria-required", "true");
      input.maxLength = 100;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.dir = "auto";
      if (type.endsWith(".rename")) {
        input.value = (folder ?? workspace).name;
      }
      field(doc, controls, input, "zoar-atlas-name");
    } else if (type === "folder.setIcon") {
      readIcon = iconFields(view, doc, controls, submit, folder.icon, onFilePicker, local.signal);
    } else if (destructive) {
      const warning = element(doc, "p", "zoar-atlas-confirmation");
      doc.l10n.setAttributes(
        warning,
        "zoar-atlas-confirm-" + (kind === "folder" ? "folder" : "workspace"),
        {
          name: (folder ?? workspace).name,
        }
      );
      controls.append(warning);
    } else if (type === "folder.move") {
      const destination = picker(
        doc,
        controls,
        "destination",
        "zoar-atlas-destination-folder",
        folderOptions(graph, workspaceId, id)
      );
      destination.value = folder.parentId ?? "";
    } else if (type === "tab.move") {
      const workspaces = picker(
        doc,
        controls,
        "workspace",
        "zoar-atlas-destination-workspace",
        ordered(graph.workspaces).map(row => ({
          value: row.id,
          text: row.name,
        }))
      );
      workspaces.value = tab.membership.workspaceId;
      const destination = picker(
        doc,
        controls,
        "destination",
        "zoar-atlas-destination-folder",
        folderOptions(graph, workspaces.value)
      );
      destination.value = tab.membership.folderId ?? "";
      workspaces.addEventListener(
        "change",
        () =>
          addOptions(doc, destination, folderOptions(graph, workspaces.value)),
        listen
      );
    } else if (type === "folder.setPosition" || type === "tab.setPosition") {
      const targetKind = type === "folder.setPosition" ? "folder" : "tab";
      const layout = view.getSpatialLayout(targetKind);
      const { cols, maxRows } = getSpatialConfig(targetKind);
      const maxRow = layout?.dropRows ?? Math.min(maxRows, 2);
      const current = layout?.positions.get(id) ?? { x: 1, y: 1 };
      const column = element(doc, "input");
      column.type = "number";
      column.name = "column";
      column.min = "1";
      column.max = String(cols);
      column.step = "1";
      column.required = true;
      column.value = String(current.x);
      field(doc, controls, column, "zoar-atlas-spatial-column", { max: cols });
      const rowInput = element(doc, "input");
      rowInput.type = "number";
      rowInput.name = "row";
      rowInput.min = "1";
      rowInput.max = String(maxRow);
      rowInput.step = "1";
      rowInput.required = true;
      rowInput.value = String(current.y);
      field(doc, controls, rowInput, "zoar-atlas-spatial-row", { max: maxRow });
    } else if (type === "folder.reorder") {
      picker(doc, controls, "direction", "zoar-atlas-order-folder-position", [
        { value: "before", label: "zoar-atlas-before" },
        { value: "after", label: "zoar-atlas-after" },
      ]);
      picker(
        doc,
        controls,
        "anchor",
        "zoar-atlas-order-folder",
        folderPeers.map(row => ({
          value: row.id,
          text: row.name,
        }))
      );
    } else {
      picker(doc, controls, "direction", "zoar-atlas-order-position", [
        { value: "before", label: "zoar-atlas-before" },
        { value: "after", label: "zoar-atlas-after" },
      ]);
      picker(
        doc,
        controls,
        "anchor",
        "zoar-atlas-order-tab",
        peers.map(row => ({
          value: row.persistentId,
          text: row.title,
          label: row.title ? "" : "zoar-atlas-untitled",
        }))
      );
    }
    const applyTransition = () => {
      popover.replaceChildren(form);
      const focusField = controls.querySelector("input, select");
      (focusField ?? cancel).focus({ preventScroll: true });
      if (type.endsWith(".rename") && focusField?.select) {
        focusField.select();
      }
    };
    if (typeof onTransition === "function") {
      onTransition(applyTransition);
    } else {
      applyTransition();
    }
  };

  // Contain Tab focus inside the active editor popover and prevent ordinary
  // text-editing keys from propagating to browser chrome accelerators while
  // preserving Escape cancellation, Enter submit, and standard edit shortcuts.
  popover.addEventListener(
    "keydown",
    event => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const focusables = [
          ...popover.querySelectorAll(
            'input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), button:not([disabled]):not([hidden])'
          ),
        ].filter(node => !node.closest("[hidden]"));
        if (focusables.length) {
          const idx = focusables.indexOf(doc.activeElement);
          const next = event.shiftKey
            ? (idx <= 0 ? focusables.length - 1 : idx - 1)
            : (idx < 0 || idx >= focusables.length - 1 ? 0 : idx + 1);
          event.preventDefault();
          event.stopPropagation();
          focusables[next].focus({ preventScroll: true });
        }
        return;
      }
      const inTextInput = Boolean(
        event.target?.matches?.("input, textarea") && popover.contains(event.target)
      );
      if (!inTextInput || event.key === "Escape") {
        return;
      }
      if (!event.altKey && !event.metaKey && !event.ctrlKey) {
        event.stopPropagation();
        return;
      }
      // Keep standard text-editing shortcuts (Select All, Copy, Cut, Paste, Undo,
      // Redo, word movement/deletion) scoped to the input without leaking to chrome.
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        /^(?:a|c|v|x|z|y|ArrowLeft|ArrowRight|Home|End|Backspace|Delete)$/i.test(
          event.key
        )
      ) {
        event.stopPropagation();
      }
    },
    listen
  );

  cancel.addEventListener("click", onCancel, listen);
  const commit = () => {
    const read = name => form.elements.namedItem(name).value;
    let fields;
    switch (type) {
      case "workspace.create": {
        const trimmed = read("name").trim();
        if (!trimmed) {
          view.showError("zoar-atlas-feedback-name");
          form.elements.namedItem("name")?.focus({ preventScroll: true });
          return;
        }
        fields = {
          name: trimmed,
          color: "#bfa7f7",
          order: nextOrder(graph.workspaces),
        };
        break;
      }
      case "workspace.rename": {
        const trimmed = read("name").trim();
        if (!trimmed) {
          view.showError("zoar-atlas-feedback-name");
          form.elements.namedItem("name")?.focus({ preventScroll: true });
          return;
        }
        fields = { workspaceId, name: trimmed };
        break;
      }
      case "workspace.delete":
        fields = { workspaceId, confirmed: true, rehome: "inbox" };
        break;
      case "folder.create": {
        const trimmed = read("name").trim();
        if (!trimmed) {
          view.showError("zoar-atlas-feedback-name");
          form.elements.namedItem("name")?.focus({ preventScroll: true });
          return;
        }
        fields = {
          workspaceId,
          parentId: folderId,
          name: trimmed,
          position: { x: 0, y: 0 },
          order: nextOrder(
            graph.folders.filter(
              row =>
                row.workspaceId === workspaceId && row.parentId === folderId
            )
          ),
        };
        break;
      }
      case "folder.rename": {
        const trimmed = read("name").trim();
        if (!trimmed) {
          view.showError("zoar-atlas-feedback-name");
          form.elements.namedItem("name")?.focus({ preventScroll: true });
          return;
        }
        fields = { folderId: id, name: trimmed };
        break;
      }
      case "folder.setIcon":
        if (submit.disabled) {
          return;
        }
        try {
          fields = { folderId: id, icon: readIcon() };
        } catch {
          view.showError("zoar-atlas-feedback-folder-icon");
          return;
        }
        break;
      case "folder.delete":
        fields = { folderId: id, confirmed: true, rehome: "parent" };
        break;
      case "folder.move":
        fields = {
          folderId: id,
          workspaceId,
          parentId: read("destination") || null,
        };
        break;
      case "folder.reorder":
        fields = {
          folderId: id,
          anchorId: read("anchor"),
          before: read("direction") === "before",
        };
        break;
      case "folder.setPosition":
      case "tab.setPosition": {
        const targetKind = type === "folder.setPosition" ? "folder" : "tab";
        const layout = view.getSpatialLayout(targetKind);
        const maxRow =
          layout?.dropRows ?? getSpatialConfig(targetKind).maxRows;
        const parsed = clampSpatialPosition(
          {
            x: Number(read("column")),
            y: Number(read("row")),
          },
          targetKind,
          maxRow
        );
        if (!parsed) {
          view.showError("zoar-atlas-feedback-position");
          return;
        }
        fields =
          targetKind === "folder"
            ? { folderId: id, position: parsed }
            : { tabId: id, position: parsed };
        break;
      }
      case "tab.move":
        fields = {
          tabId: id,
          workspaceId: read("workspace"),
          folderId: read("destination") || null,
        };
        break;
      case "tab.reorder":
        fields = {
          tabId: id,
          anchorId: read("anchor"),
          before: read("direction") === "before",
        };
        break;
    }
    onSubmit({ type, ...fields }, graphRevision);
  };
  form.addEventListener(
    "submit",
    event => {
      event.preventDefault();
      if (!type.endsWith(".delete")) {
        commit();
      }
    },
    listen
  );
  submit.addEventListener(
    "click",
    () => {
      if (type.endsWith(".delete")) {
        commit();
      }
    },
    listen
  );

  if (kind === "new-folder") {
    renderFields(actions[0]);
  } else {
    const menu = element(
      doc,
      "div",
      "zoar-atlas-menu",
      kind === "workspace"
        ? "zoar-atlas-workspace-menu"
        : "zoar-atlas-action-menu"
    );
    menu.setAttribute("role", "group");
    if (kind === "workspace") {
      for (const row of ordered(graph.workspaces)) {
        const item = button(doc, "zoar-atlas-workspace-option");
        item.dataset.atlasWorkspaceChoice = row.id;
        item.style.setProperty("--atlas-workspace-color", row.color);
        item.setAttribute("aria-pressed", String(row.id === workspaceId));
        const name = element(doc, "bdi");
        name.textContent = row.name;
        item.append(name);
        item.addEventListener(
          "click",
          () =>
            onSubmit(
              { type: "workspace.select", workspaceId: row.id },
              graphRevision
            ),
          listen
        );
        menu.append(item);
      }
      menu.append(element(doc, "hr"));
    }
    for (const action of actions) {
      const item = button(doc, "", actionLabel(action));
      item.dataset.atlasOperation = action;
      item.toggleAttribute(
        "data-atlas-destructive",
        action.endsWith(".delete")
      );
      item.addEventListener(
        "click",
        event => {
          event.stopPropagation();
          if (action === "tab.close") {
            onSubmit({ type: action, tabId: id }, graphRevision);
          } else if (action === "tab.pin" || action === "tab.unpin") {
            onSubmit(
              { type: "tab.pin", tabId: id, pinned: action === "tab.pin" },
              graphRevision
            );
          } else if (action === "tab.favorite" || action === "tab.unfavorite") {
            onSubmit(
              {
                type: "tab.setFavorite",
                tabId: id,
                favorite: action === "tab.favorite",
              },
              graphRevision
            );
          } else {
            renderFields(action);
          }
        },
        listen
      );
      menu.append(item);
    }
    menu.addEventListener(
      "keydown",
      event => {
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
          return;
        }
        const items = [...menu.querySelectorAll("button")];
        const current = items.indexOf(doc.activeElement);
        const offset = event.key === "ArrowUp" ? -1 : 1;
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : (current + offset + items.length) % items.length;
        event.preventDefault();
        items[next]?.focus();
      },
      listen
    );
    popover.append(menu);
    (
      menu.querySelector('[aria-pressed="true"]') ?? menu.firstElementChild
    ).focus();
  }
  return close;
}
