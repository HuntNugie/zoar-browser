/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Unified Pure Focus native trusted-chrome connection & permission dialog
 * (M5-02 + M6-02 Connect -> Approve -> Connected).
 *
 * Design & security invariants:
 * - Rendered inside trusted browser chrome (never inside untrusted web content).
 * - Never obscures native Flex Island security/trust indicators (anchored below
 *   nav-bar inside #browser).
 * - Explicit user choice:
 *     1. Cancel (default focus, Escape / outside click / unload fail closed)
 *     2. Connect only (`#zoar-mcp-pairing-connect` — zero metadata access)
 *     3. Connect & Allow (`#zoar-mcp-pairing-connect-allow` — when selectable
 *        workspace context is available, grants connection + user-selected
 *        scoped read-only metadata in ONE understandable step)
 * - Restores previous focus cleanly on close.
 * - Never displays credentials or secret values.
 */

import {
  ALL_METADATA_CAPABILITIES,
  ALL_RESEARCH_CAPABILITIES,
  CAP_FOLDERS_READ,
  CAP_PAGE_READ,
  CAP_PAGE_SCREENSHOT,
  CAP_TABS_MANAGE,
  CAP_TABS_READ,
  CAP_WEB_SEARCH,
  CAP_WORKSPACES_READ,
} from "moz-src:///browser/components/zoar/mcp/CapabilityPolicy.sys.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const PAIRING_SHEET_URI = "chrome://browser/content/zoar/mcp-pairing.css";
const mountedSheets = new WeakSet();

const DURATION_OPTIONS = Object.freeze([
  { ms: 60_000, l10nId: "zoar-mcp-perm-dur-1m" },
  { ms: 5 * 60_000, l10nId: "zoar-mcp-perm-dur-5m" },
  { ms: 15 * 60_000, l10nId: "zoar-mcp-perm-dur-15m" },
]);

const CAPABILITY_LABELS = Object.freeze({
  [CAP_WORKSPACES_READ]: "zoar-mcp-perm-cap-workspaces",
  [CAP_FOLDERS_READ]: "zoar-mcp-perm-cap-folders",
  [CAP_TABS_READ]: "zoar-mcp-perm-cap-tabs",
  [CAP_WEB_SEARCH]: "zoar-mcp-perm-cap-web-search",
  [CAP_TABS_MANAGE]: "zoar-mcp-perm-cap-tabs-manage",
  [CAP_PAGE_READ]: "zoar-mcp-perm-cap-page-read",
  [CAP_PAGE_SCREENSHOT]: "zoar-mcp-perm-cap-page-screenshot",
});

function ensureStylesheet(win) {
  if (mountedSheets.has(win)) {
    return;
  }
  try {
    const uri = Services.io.newURI(PAIRING_SHEET_URI);
    win.windowUtils.loadSheet(uri, win.windowUtils.AUTHOR_SHEET);
    mountedSheets.add(win);
  } catch {
    // Ignore if sheet already loaded.
  }
}

function el(doc, tag, className, l10nId) {
  const node = doc.createElementNS(HTML_NS, tag);
  if (className) {
    node.className = className;
  }
  if (l10nId) {
    doc.l10n.setAttributes(node, l10nId);
  }
  return node;
}

export function showPairingDialog(
  win,
  pairing,
  { onApprove, onCancel, selectableContext = null }
) {
  if (!win || win.closed) {
    onCancel();
    return () => {};
  }

  ensureStylesheet(win);
  const doc = win.document;
  const host = doc.getElementById("browser") || doc.documentElement;
  const previouslyFocused = doc.activeElement;

  const existing = doc.getElementById("zoar-mcp-pairing-backdrop");
  if (existing) {
    // SEC-B2: Never overwrite an active confirmation dialog; fail closed.
    onCancel();
    return () => {};
  }

  const hasScope = Boolean(
    selectableContext &&
      Array.isArray(selectableContext.workspaces) &&
      selectableContext.workspaces.length > 0
  );

  const lifetime = new win.AbortController();
  const { signal } = lifetime;
  let settled = false;

  const backdrop = el(doc, "div", "zoar-mcp-pairing-backdrop");
  backdrop.id = "zoar-mcp-pairing-backdrop";
  backdrop.dataset.pairingId = pairing.pairingId;

  const dialog = el(
    doc,
    "div",
    hasScope
      ? "zoar-mcp-pairing-dialog zoar-mcp-perm-dialog"
      : "zoar-mcp-pairing-dialog"
  );
  dialog.id = "zoar-mcp-pairing-dialog";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "zoar-mcp-pairing-title");
  dialog.setAttribute("aria-describedby", "zoar-mcp-pairing-explain");

  const title = el(
    doc,
    "h2",
    "zoar-mcp-pairing-title",
    "zoar-mcp-pairing-title"
  );
  title.id = "zoar-mcp-pairing-title";

  const details = el(doc, "dl", "zoar-mcp-pairing-meta");
  const addRow = (
    labelL10nId,
    valueText,
    valueL10nId = null,
    valueId = null
  ) => {
    const row = el(doc, "div", "zoar-mcp-pairing-row");
    const dt = el(doc, "dt", "zoar-mcp-pairing-dt", labelL10nId);
    const dd = el(doc, "dd", "zoar-mcp-pairing-dd", valueL10nId);
    if (valueText !== null) {
      dd.textContent = valueText;
    }
    if (valueId) {
      dd.id = valueId;
    }
    row.append(dt, dd);
    details.append(row);
  };

  addRow(
    "zoar-mcp-pairing-client-label",
    pairing.claimedLabel,
    null,
    "zoar-mcp-pairing-client-value"
  );
  if (!hasScope) {
    addRow(
      "zoar-mcp-pairing-access-label",
      null,
      "zoar-mcp-pairing-access-value"
    );
  }
  if (pairing.environmentLabel) {
    addRow(
      "zoar-mcp-pairing-env-label",
      pairing.environmentLabel,
      null,
      "zoar-mcp-pairing-env-value"
    );
  } else {
    addRow(
      "zoar-mcp-pairing-env-label",
      null,
      "zoar-mcp-pairing-env-value",
      "zoar-mcp-pairing-env-value"
    );
  }

  // Optional unified read-only metadata scope controls (Connect & Allow in one step)
  const capInputs = new Map();
  const wsInputs = new Map();
  let durSelect = null;
  let scopeContainer = null;

  if (hasScope) {
    scopeContainer = el(doc, "div", "zoar-mcp-unified-scope");

    // 1. Capabilities (Metadata + optional Research mode bundle)
    const capFieldset = el(doc, "fieldset", "zoar-mcp-perm-section");
    const capLegend = el(
      doc,
      "legend",
      "zoar-mcp-perm-legend",
      "zoar-mcp-perm-caps-label"
    );
    capFieldset.append(capLegend);
    for (const cap of ALL_METADATA_CAPABILITIES) {
      const lbl = el(doc, "label", "zoar-mcp-perm-check");
      const input = doc.createElementNS(HTML_NS, "input");
      input.type = "checkbox";
      input.value = cap;
      input.dataset.capability = cap;
      input.checked = true;
      const span = el(doc, "span", null, CAPABILITY_LABELS[cap]);
      lbl.append(input, span);
      capFieldset.append(lbl);
      capInputs.set(cap, input);
    }

    // 1b. One-click Research scope toggle + granular research capabilities
    const researchFieldset = el(doc, "fieldset", "zoar-mcp-perm-section");
    const researchLegend = el(
      doc,
      "legend",
      "zoar-mcp-perm-legend",
      "zoar-mcp-perm-research-label"
    );
    researchFieldset.append(researchLegend);

    const researchPresetLbl = el(doc, "label", "zoar-mcp-perm-check");
    const researchPresetInput = doc.createElementNS(HTML_NS, "input");
    researchPresetInput.type = "checkbox";
    researchPresetInput.id = "zoar-mcp-pairing-research-toggle";
    researchPresetInput.checked = false;
    const researchPresetSpan = el(
      doc,
      "span",
      null,
      "zoar-mcp-perm-research-preset"
    );
    researchPresetLbl.append(researchPresetInput, researchPresetSpan);
    researchFieldset.append(researchPresetLbl);

    for (const cap of ALL_RESEARCH_CAPABILITIES) {
      const lbl = el(doc, "label", "zoar-mcp-perm-check");
      const input = doc.createElementNS(HTML_NS, "input");
      input.type = "checkbox";
      input.value = cap;
      input.dataset.capability = cap;
      input.checked = false;
      const span = el(doc, "span", null, CAPABILITY_LABELS[cap]);
      lbl.append(input, span);
      researchFieldset.append(lbl);
      capInputs.set(cap, input);
    }

    researchPresetInput.addEventListener(
      "change",
      () => {
        const enableResearch = researchPresetInput.checked;
        if (enableResearch) {
          for (const cap of ALL_METADATA_CAPABILITIES) {
            const inp = capInputs.get(cap);
            if (inp) {
              inp.checked = true;
            }
          }
        }
        for (const cap of ALL_RESEARCH_CAPABILITIES) {
          const inp = capInputs.get(cap);
          if (inp) {
            inp.checked = enableResearch;
          }
        }
        syncAllowState();
      },
      { signal }
    );

    // 2. Workspaces in this window
    const wsFieldset = el(doc, "fieldset", "zoar-mcp-perm-section");
    const wsLegend = el(
      doc,
      "legend",
      "zoar-mcp-perm-legend",
      "zoar-mcp-perm-scope-label"
    );
    wsFieldset.append(wsLegend);
    const wsList = el(doc, "div", "zoar-mcp-perm-list");
    for (const ws of selectableContext.workspaces) {
      const lbl = el(doc, "label", "zoar-mcp-perm-check");
      const input = doc.createElementNS(HTML_NS, "input");
      input.type = "checkbox";
      input.value = ws.workspaceId;
      input.checked = true;
      const span = el(doc, "span", "zoar-mcp-perm-item-text");
      span.textContent = `${ws.name} (${ws.tabCount})`;
      lbl.append(input, span);
      wsList.append(lbl);
      wsInputs.set(ws.workspaceId, input);
    }
    wsFieldset.append(wsList);

    // 3. Duration
    const durRow = el(doc, "div", "zoar-mcp-perm-dur-row");
    const durLabel = el(
      doc,
      "label",
      "zoar-mcp-perm-dur-label",
      "zoar-mcp-perm-duration-label"
    );
    durLabel.setAttribute("for", "zoar-mcp-pairing-duration");
    durSelect = el(doc, "select", "zoar-mcp-perm-select");
    durSelect.id = "zoar-mcp-pairing-duration";
    for (const opt of DURATION_OPTIONS) {
      const o = el(doc, "option", null, opt.l10nId);
      o.value = String(opt.ms);
      if (opt.ms === 5 * 60_000) {
        o.selected = true;
      }
      durSelect.append(o);
    }
    durRow.append(durLabel, durSelect);
    scopeContainer.append(capFieldset, researchFieldset, wsFieldset, durRow);
  }

  const explain = el(
    doc,
    "p",
    "zoar-mcp-pairing-explain",
    hasScope ? "zoar-mcp-pairing-unified-explain" : "zoar-mcp-pairing-explain"
  );
  explain.id = "zoar-mcp-pairing-explain";

  const actions = el(doc, "div", "zoar-mcp-pairing-actions");
  const cancelBtn = el(
    doc,
    "button",
    "zoar-mcp-pairing-btn zoar-mcp-pairing-cancel",
    "zoar-mcp-pairing-cancel"
  );
  cancelBtn.type = "button";
  cancelBtn.id = "zoar-mcp-pairing-cancel";

  const connectBtn = el(
    doc,
    "button",
    hasScope
      ? "zoar-mcp-pairing-btn zoar-mcp-pairing-secondary"
      : "zoar-mcp-pairing-btn zoar-mcp-pairing-connect",
    hasScope ? "zoar-mcp-pairing-connect-only" : "zoar-mcp-pairing-connect"
  );
  connectBtn.type = "button";
  connectBtn.id = "zoar-mcp-pairing-connect";

  let connectAllowBtn = null;
  if (hasScope) {
    connectAllowBtn = el(
      doc,
      "button",
      "zoar-mcp-pairing-btn zoar-mcp-pairing-connect",
      "zoar-mcp-pairing-connect-allow"
    );
    connectAllowBtn.type = "button";
    connectAllowBtn.id = "zoar-mcp-pairing-connect-allow";
  }

  const syncAllowState = () => {
    if (!connectAllowBtn) {
      return;
    }
    const anyCap = [...capInputs.values()].some(i => i.checked);
    const anyWs = [...wsInputs.values()].some(i => i.checked);
    connectAllowBtn.disabled = !anyCap || !anyWs;
  };
  if (hasScope) {
    for (const input of [...capInputs.values(), ...wsInputs.values()]) {
      input.addEventListener("change", syncAllowState, { signal });
    }
    syncAllowState();
  }

  if (connectAllowBtn) {
    actions.append(cancelBtn, connectBtn, connectAllowBtn);
  } else {
    actions.append(cancelBtn, connectBtn);
  }

  if (scopeContainer) {
    dialog.append(title, details, scopeContainer, explain, actions);
  } else {
    dialog.append(title, details, explain, actions);
  }
  backdrop.append(dialog);
  host.append(backdrop);

  const cleanup = () => {
    lifetime.abort();
    backdrop.remove();
    if (previouslyFocused && previouslyFocused.isConnected) {
      try {
        previouslyFocused.focus({ preventScroll: true });
      } catch {
        // Ignore unfocusable previous target.
      }
    }
  };

  const settle = (approved, metadataSelection = null) => {
    if (settled) {
      return;
    }
    settled = true;
    cleanup();
    if (approved) {
      onApprove(metadataSelection);
    } else {
      onCancel();
    }
  };

  cancelBtn.addEventListener("click", () => settle(false), { signal });
  connectBtn.addEventListener("click", () => settle(true, null), { signal });
  if (connectAllowBtn) {
    connectAllowBtn.addEventListener(
      "click",
      () => {
        const capabilities = [...capInputs.entries()]
          .filter(([, i]) => i.checked)
          .map(([c]) => c);
        const selectedWorkspaceIds = [...wsInputs.entries()]
          .filter(([, i]) => i.checked)
          .map(([id]) => id);
        if (!capabilities.length || !selectedWorkspaceIds.length) {
          return;
        }
        const ttlMs = Number(durSelect?.value) || 5 * 60_000;
        settle(true, {
          capabilities,
          selectedWorkspaceIds,
          selectedTabIds: [],
          ttlMs,
        });
      },
      { signal }
    );
  }

  backdrop.addEventListener(
    "pointerdown",
    event => {
      if (event.target === backdrop) {
        settle(false);
      }
    },
    { signal }
  );

  win.addEventListener(
    "keydown",
    event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        settle(false);
      } else if (event.key === "Tab") {
        const focusables = [
          ...dialog.querySelectorAll("input, select, button:not([disabled])"),
        ];
        if (!focusables.length) {
          return;
        }
        const idx = focusables.indexOf(doc.activeElement);
        event.preventDefault();
        const nextIdx = event.shiftKey
          ? idx <= 0
            ? focusables.length - 1
            : idx - 1
          : idx < 0 || idx >= focusables.length - 1
            ? 0
            : idx + 1;
        focusables[nextIdx].focus({ preventScroll: true });
      }
    },
    { signal, capture: true }
  );

  win.addEventListener(
    "unload",
    () => {
      settle(false);
    },
    { signal, once: true }
  );

  // Focus Cancel by default (safe fail-closed keyboard posture).
  cancelBtn.focus({ preventScroll: true });

  return () => {
    if (!settled) {
      settled = true;
      cleanup();
    }
  };
}
