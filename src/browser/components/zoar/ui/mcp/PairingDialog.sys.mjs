/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Minimal Pure Focus native trusted-chrome pairing confirmation dialog (M5-02).
 *
 * Design & security invariants:
 * - Rendered inside trusted browser chrome (never inside untrusted web content).
 * - Never obscures native Flex Island security/trust indicators (anchored below
 *   nav-bar inside #browser).
 * - Explicit user choice: Cancel (default on Escape/close) or Connect.
 * - Restores previous focus cleanly on close.
 * - Never displays credentials or secret values.
 */

const HTML_NS = "http://www.w3.org/1999/xhtml";
const PAIRING_SHEET_URI = "chrome://browser/content/zoar/mcp-pairing.css";
const mountedSheets = new WeakSet();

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

export function showPairingDialog(win, pairing, { onApprove, onCancel }) {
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

  const lifetime = new win.AbortController();
  const { signal } = lifetime;
  let settled = false;

  const backdrop = el(doc, "div", "zoar-mcp-pairing-backdrop");
  backdrop.id = "zoar-mcp-pairing-backdrop";
  backdrop.dataset.pairingId = pairing.pairingId;

  const dialog = el(doc, "div", "zoar-mcp-pairing-dialog");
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
  const addRow = (labelL10nId, valueText, valueL10nId = null, valueId = null) => {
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
  addRow("zoar-mcp-pairing-access-label", null, "zoar-mcp-pairing-access-value");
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

  const explain = el(
    doc,
    "p",
    "zoar-mcp-pairing-explain",
    "zoar-mcp-pairing-explain"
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
    "zoar-mcp-pairing-btn zoar-mcp-pairing-connect",
    "zoar-mcp-pairing-connect"
  );
  connectBtn.type = "button";
  connectBtn.id = "zoar-mcp-pairing-connect";

  actions.append(cancelBtn, connectBtn);
  dialog.append(title, details, explain, actions);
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
    cleanup();
    if (approved) {
      onApprove();
    } else {
      onCancel();
    }
  };

  cancelBtn.addEventListener("click", () => settle(false), { signal });
  connectBtn.addEventListener("click", () => settle(true), { signal });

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
        // Keep Tab trapped cleanly between Cancel and Connect.
        event.preventDefault();
        const next =
          doc.activeElement === cancelBtn ? connectBtn : cancelBtn;
        next.focus({ preventScroll: true });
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
