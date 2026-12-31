/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Minimal Pure Focus native trusted-chrome metadata permission dialog (M5-03).
 *
 * Design & security invariants:
 * - Title: "Allow browser context."
 * - Displays actual authenticated agent, requested read-only capabilities,
 *   real selectable workspaces & tabs from the active normal browser window,
 *   short-lived duration selector (default 5 minutes), and read-only explanation.
 * - Initial focus ALWAYS on "Deny"; Escape, backdrop click, or window unload
 *   always fail closed with Deny and restore previous focus cleanly.
 * - Anchored below Flex Island (inset: 52px 0 0 0); never obscures native
 *   security/trust indicators or permission prompts.
 * - Never overwrites an already-open confirmation dialog.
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

const CAPABILITY_LABELS = Object.freeze([
  { id: CAP_WORKSPACES_READ, l10nId: "zoar-mcp-perm-cap-workspaces" },
  { id: CAP_FOLDERS_READ, l10nId: "zoar-mcp-perm-cap-folders" },
  { id: CAP_TABS_READ, l10nId: "zoar-mcp-perm-cap-tabs" },
]);

const RESEARCH_CAPABILITY_LABELS = Object.freeze([
  { id: CAP_WEB_SEARCH, l10nId: "zoar-mcp-perm-cap-web-search" },
  { id: CAP_TABS_MANAGE, l10nId: "zoar-mcp-perm-cap-tabs-manage" },
  { id: CAP_PAGE_READ, l10nId: "zoar-mcp-perm-cap-page-read" },
  { id: CAP_PAGE_SCREENSHOT, l10nId: "zoar-mcp-perm-cap-page-screenshot" },
]);

const DURATION_OPTIONS = Object.freeze([
  { ms: 60 * 1000, l10nId: "zoar-mcp-perm-dur-1m" },
  { ms: 5 * 60 * 1000, l10nId: "zoar-mcp-perm-dur-5m" },
  { ms: 15 * 60 * 1000, l10nId: "zoar-mcp-perm-dur-15m" },
]);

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

export function showPermissionDialog(
  win,
  request,
  context,
  { onAllow, onDeny }
) {
  if (!win || win.closed || !context || !context.workspaces?.length) {
    onDeny();
    return () => {};
  }

  ensureStylesheet(win);
  const doc = win.document;
  const host = doc.getElementById("browser") || doc.documentElement;
  const previouslyFocused = doc.activeElement;

  if (
    doc.getElementById("zoar-mcp-perm-backdrop") ||
    doc.getElementById("zoar-mcp-pairing-backdrop")
  ) {
    onDeny();
    return () => {};
  }

  const lifetime = new win.AbortController();
  const { signal } = lifetime;
  let settled = false;

  const backdrop = el(doc, "div", "zoar-mcp-pairing-backdrop");
  backdrop.id = "zoar-mcp-perm-backdrop";
  backdrop.dataset.requestId = request.requestId || "";

  const dialog = el(doc, "div", "zoar-mcp-pairing-dialog zoar-mcp-perm-dialog");
  dialog.id = "zoar-mcp-perm-dialog";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "zoar-mcp-perm-title");
  dialog.setAttribute("aria-describedby", "zoar-mcp-perm-explain");

  const title = el(doc, "h2", "zoar-mcp-pairing-title", "zoar-mcp-perm-title");
  title.id = "zoar-mcp-perm-title";

  // Agent identity metadata
  const meta = el(doc, "dl", "zoar-mcp-pairing-meta");
  const agentRow = el(doc, "div", "zoar-mcp-pairing-row");
  const agentDt = el(doc, "dt", "zoar-mcp-pairing-dt", "zoar-mcp-perm-agent-label");
  const agentDd = el(doc, "dd", "zoar-mcp-pairing-dd");
  agentDd.id = "zoar-mcp-perm-agent-value";
  agentDd.textContent = `${request.claimedLabel || "Local Agent"} (${request.agentId})`;
  agentRow.append(agentDt, agentDd);
  meta.append(agentRow);

  // Requested read-only capabilities checklist
  const capSection = el(doc, "fieldset", "zoar-mcp-perm-section");
  const capLegend = el(doc, "legend", "zoar-mcp-perm-legend", "zoar-mcp-perm-caps-label");
  capSection.append(capLegend);

  const requestedSet = new Set(request.requestedCapabilities || []);
  const capInputs = [];
  const capInputById = new Map();
  for (const cap of CAPABILITY_LABELS) {
    const label = el(doc, "label", "zoar-mcp-perm-check");
    const input = el(doc, "input");
    input.type = "checkbox";
    input.value = cap.id;
    input.dataset.capability = cap.id;
    input.checked = requestedSet.has(cap.id);
    const text = el(doc, "span", null, cap.l10nId);
    label.append(input, text);
    capSection.append(label);
    capInputs.push(input);
    capInputById.set(cap.id, input);
  }

  // Optional Research & Page Understanding capability bundle
  const researchSection = el(doc, "fieldset", "zoar-mcp-perm-section");
  const researchLegend = el(
    doc,
    "legend",
    "zoar-mcp-perm-legend",
    "zoar-mcp-perm-research-label"
  );
  researchSection.append(researchLegend);

  const researchPresetLabel = el(doc, "label", "zoar-mcp-perm-check");
  const researchPresetInput = el(doc, "input");
  researchPresetInput.type = "checkbox";
  researchPresetInput.id = "zoar-mcp-perm-research-toggle";
  researchPresetInput.checked = ALL_RESEARCH_CAPABILITIES.every(c =>
    requestedSet.has(c)
  );
  const researchPresetText = el(doc, "span", null, "zoar-mcp-perm-research-preset");
  researchPresetLabel.append(researchPresetInput, researchPresetText);
  researchSection.append(researchPresetLabel);

  for (const cap of RESEARCH_CAPABILITY_LABELS) {
    const label = el(doc, "label", "zoar-mcp-perm-check");
    const input = el(doc, "input");
    input.type = "checkbox";
    input.value = cap.id;
    input.dataset.capability = cap.id;
    input.checked = requestedSet.has(cap.id);
    const text = el(doc, "span", null, cap.l10nId);
    label.append(input, text);
    researchSection.append(label);
    capInputs.push(input);
    capInputById.set(cap.id, input);
  }

  // Real selectable workspace scope checklist
  const wsSection = el(doc, "fieldset", "zoar-mcp-perm-section");
  const wsLegend = el(doc, "legend", "zoar-mcp-perm-legend", "zoar-mcp-perm-scope-label");
  wsSection.append(wsLegend);

  const wsList = el(doc, "div", "zoar-mcp-perm-list");
  const wsInputs = [];
  context.workspaces.forEach((ws, idx) => {
    const label = el(doc, "label", "zoar-mcp-perm-check");
    const input = el(doc, "input");
    input.type = "checkbox";
    input.value = ws.workspaceId;
    input.dataset.workspaceId = ws.workspaceId;
    // Conservative default: select only the first/default workspace; user explicitly checks others.
    input.checked = idx === 0;
    const text = el(doc, "span", "zoar-mcp-perm-item-text");
    text.textContent = `${ws.name} (${ws.folderCount} folders, ${ws.tabCount} tabs)`;
    label.append(input, text);
    wsList.append(label);
    wsInputs.push(input);
  });
  wsSection.append(wsList);

  // Optional granular tab-level scope picker (progressive disclosure)
  const tabDetails = el(doc, "details", "zoar-mcp-perm-tabs-details");
  const tabSummary = el(doc, "summary", "zoar-mcp-perm-tabs-summary", "zoar-mcp-perm-tabs-limit");
  tabDetails.append(tabSummary);
  const tabList = el(doc, "div", "zoar-mcp-perm-list zoar-mcp-perm-tab-list");
  const tabInputs = [];
  for (const t of context.tabs ?? []) {
    const label = el(doc, "label", "zoar-mcp-perm-check");
    const input = el(doc, "input");
    input.type = "checkbox";
    input.value = t.tabId;
    input.dataset.tabId = t.tabId;
    input.dataset.workspaceId = t.workspaceId;
    input.checked = false;
    const text = el(doc, "span", "zoar-mcp-perm-item-text");
    text.textContent = `${t.title} — ${t.origin}`;
    label.append(input, text);
    tabList.append(label);
    tabInputs.push(input);
  }
  tabDetails.append(tabList);

  // Short-lived duration selector (default 5 minutes)
  const durRow = el(doc, "div", "zoar-mcp-perm-dur-row");
  const durLabel = el(doc, "label", "zoar-mcp-perm-dur-label", "zoar-mcp-perm-duration-label");
  durLabel.htmlFor = "zoar-mcp-perm-duration";
  const durSelect = el(doc, "select", "zoar-mcp-perm-select");
  durSelect.id = "zoar-mcp-perm-duration";
  for (const optDef of DURATION_OPTIONS) {
    const opt = el(doc, "option", null, optDef.l10nId);
    opt.value = String(optDef.ms);
    if (optDef.ms === 5 * 60 * 1000) {
      opt.selected = true;
    }
    durSelect.append(opt);
  }
  durRow.append(durLabel, durSelect);

  const explain = el(doc, "p", "zoar-mcp-pairing-explain", "zoar-mcp-perm-explain");
  explain.id = "zoar-mcp-perm-explain";

  const actions = el(doc, "div", "zoar-mcp-pairing-actions");
  const denyBtn = el(
    doc,
    "button",
    "zoar-mcp-pairing-btn zoar-mcp-pairing-cancel",
    "zoar-mcp-perm-deny"
  );
  denyBtn.type = "button";
  denyBtn.id = "zoar-mcp-perm-deny";

  const allowBtn = el(
    doc,
    "button",
    "zoar-mcp-pairing-btn zoar-mcp-pairing-connect",
    "zoar-mcp-perm-allow"
  );
  allowBtn.type = "button";
  allowBtn.id = "zoar-mcp-perm-allow";

  const syncAllowEnabled = () => {
    const anyCap = capInputs.some(c => c.checked);
    const anyWs = wsInputs.some(w => w.checked);
    const anyTab = tabInputs.some(t => t.checked);
    allowBtn.disabled = !(anyCap && (anyWs || anyTab));
  };
  researchPresetInput.addEventListener(
    "change",
    () => {
      const enabled = researchPresetInput.checked;
      if (enabled) {
        for (const capId of ALL_METADATA_CAPABILITIES) {
          const inp = capInputById.get(capId);
          if (inp) {
            inp.checked = true;
          }
        }
      }
      for (const capId of ALL_RESEARCH_CAPABILITIES) {
        const inp = capInputById.get(capId);
        if (inp) {
          inp.checked = enabled;
        }
      }
      syncAllowEnabled();
    },
    { signal }
  );
  for (const inp of [...capInputs, ...wsInputs, ...tabInputs]) {
    inp.addEventListener("change", syncAllowEnabled, { signal });
  }
  syncAllowEnabled();

  actions.append(denyBtn, allowBtn);
  dialog.append(
    title,
    meta,
    capSection,
    researchSection,
    wsSection,
    tabInputs.length ? tabDetails : el(doc, "span"),
    durRow,
    explain,
    actions
  );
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

  const settle = approved => {
    if (settled) {
      return;
    }
    settled = true;
    const selectedCapabilities = capInputs
      .filter(c => c.checked)
      .map(c => c.value);
    const selectedWorkspaceIds = wsInputs
      .filter(w => w.checked)
      .map(w => w.value);
    const checkedTabs = tabInputs.filter(t => t.checked).map(t => t.value);
    const ttlMs = Number(durSelect.value) || 5 * 60 * 1000;
    cleanup();
    if (approved) {
      onAllow({
        capabilities: selectedCapabilities,
        selectedWorkspaceIds,
        selectedTabIds: checkedTabs.length ? checkedTabs : null,
        ttlMs,
      });
    } else {
      onDeny();
    }
  };

  denyBtn.addEventListener("click", () => settle(false), { signal });
  allowBtn.addEventListener("click", () => settle(true), { signal });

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
          ...dialog.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), summary'
          ),
        ];
        if (!focusables.length) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && doc.activeElement === first) {
          event.preventDefault();
          last.focus({ preventScroll: true });
        } else if (!event.shiftKey && doc.activeElement === last) {
          event.preventDefault();
          first.focus({ preventScroll: true });
        }
      }
    },
    { signal, capture: true }
  );

  win.addEventListener("unload", () => settle(false), { signal, once: true });

  // Safe default keyboard posture: initial focus ALWAYS on Deny.
  denyBtn.focus({ preventScroll: true });

  return () => {
    if (!settled) {
      settled = true;
      cleanup();
    }
  };
}
