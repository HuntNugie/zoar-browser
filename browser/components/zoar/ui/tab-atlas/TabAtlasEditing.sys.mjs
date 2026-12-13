/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  button,
  element,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasView.sys.mjs";

const EDIT_ACTIONS = {
  "new-folder": ["folder.create"],
  folder: ["folder.rename", "folder.move", "folder.delete"],
  tab: ["tab.move", "tab.reorder"],
  workspace: ["workspace.create", "workspace.rename", "workspace.delete"],
};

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

function field(doc, target, node, label) {
  const wrapper = element(doc, "label", "zoar-atlas-edit-field");
  wrapper.append(element(doc, "span", "", label), node);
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
  signal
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
          sameGroup(row.membership, tab.membership)
      )
    : [];
  const actions = EDIT_ACTIONS[kind].filter(
    type =>
      (type !== "workspace.delete" ||
        workspaceId !== graph.defaultWorkspaceId) &&
      (type !== "tab.reorder" || peers.length)
  );
  const doc = opener.ownerDocument;
  const form = element(doc, "form", "zoar-atlas-editor");
  form.setAttribute("aria-label", "");
  doc.l10n.setAttributes(form, "zoar-atlas-editor");
  const controls = element(doc, "div", "zoar-atlas-edit-fields");
  const buttons = element(doc, "div", "zoar-atlas-edit-buttons");
  const cancel = button(doc, "", "zoar-atlas-cancel");
  cancel.dataset.atlasCancel = "";
  const submit = button(doc, "", "zoar-atlas-apply");
  submit.dataset.atlasApply = "";
  const choice = picker(
    doc,
    form,
    "operation",
    "zoar-atlas-operation",
    actions.map(type => ({
      value: type,
      label: "zoar-atlas-action-" + type.replace(".", "-"),
    }))
  );
  choice.parentElement.hidden = actions.length === 1;
  buttons.append(cancel, submit);
  form.append(controls, buttons);

  const renderFields = () => {
    const type = choice.value;
    const destructive = type.endsWith(".delete");
    controls.replaceChildren();
    submit.type = destructive ? "button" : "submit";
    submit.toggleAttribute("data-atlas-destructive", destructive);
    doc.l10n.setAttributes(
      submit,
      destructive ? "zoar-atlas-confirm-delete" : "zoar-atlas-apply"
    );
    if (type.endsWith(".rename") || type.endsWith(".create")) {
      const input = element(doc, "input");
      input.name = "name";
      input.required = true;
      input.maxLength = 100;
      input.autocomplete = "off";
      input.dir = "auto";
      if (type.endsWith(".rename")) {
        input.value = (folder ?? workspace).name;
      }
      field(doc, controls, input, "zoar-atlas-name");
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
      workspaces.addEventListener("change", () =>
        addOptions(doc, destination, folderOptions(graph, workspaces.value))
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
  };

  choice.addEventListener("change", renderFields, { signal });
  cancel.addEventListener("click", onCancel, { signal });
  const commit = () => {
    const type = choice.value;
    const read = name => form.elements.namedItem(name).value;
    let fields;
    switch (type) {
      case "workspace.create":
        fields = {
          name: read("name").trim(),
          color: "#bfa7f7",
          order: nextOrder(graph.workspaces),
        };
        break;
      case "workspace.rename":
        fields = { workspaceId, name: read("name").trim() };
        break;
      case "workspace.delete":
        fields = { workspaceId, confirmed: true, rehome: "inbox" };
        break;
      case "folder.create":
        fields = {
          workspaceId,
          parentId: folderId,
          name: read("name").trim(),
          position: { x: 0, y: 0 },
          order: nextOrder(
            graph.folders.filter(
              row =>
                row.workspaceId === workspaceId && row.parentId === folderId
            )
          ),
        };
        break;
      case "folder.rename":
        fields = { folderId: id, name: read("name").trim() };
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
      if (!choice.value.endsWith(".delete")) {
        commit();
      }
    },
    { signal }
  );
  submit.addEventListener(
    "click",
    () => {
      if (choice.value.endsWith(".delete")) {
        commit();
      }
    },
    { signal }
  );
  renderFields();
  view.editorHost.append(form);
  (choice.parentElement.hidden
    ? controls.querySelector("input, select")
    : choice
  )?.focus();
  return restore => {
    form.remove();
    if (restore) {
      if (opener.isConnected) {
        opener.focus({ preventScroll: true });
      } else {
        view.focusWorkspace();
      }
    }
  };
}
