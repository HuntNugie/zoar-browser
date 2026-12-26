/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { KeyboardLockUtils } from "resource://gre/modules/KeyboardLockUtils.sys.mjs";
import { ShortcutUtils } from "resource://gre/modules/ShortcutUtils.sys.mjs";
import { hasNativeOverlay } from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";
import {
  ZOAR_PREFS,
  clearUserPrefSafe,
  isPrefLocked,
  readStringPref,
  setStringPrefSafe,
} from "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs";

export const ZOAR_KEYSET_ID = "zoar-keyset";

export const ZOAR_SHORTCUT_ACTIONS = Object.freeze({
  atlas: Object.freeze({
    id: "atlas",
    pref: ZOAR_PREFS.SHORTCUT_ATLAS,
    defaultSpec: "Alt+Shift+A",
    hasMouseFallback: true,
  }),
  commandCenter: Object.freeze({
    id: "commandCenter",
    pref: ZOAR_PREFS.SHORTCUT_COMMAND_CENTER,
    defaultSpec: "Accel+Shift+Space",
    hasMouseFallback: true,
  }),
  dock: Object.freeze({
    id: "dock",
    pref: ZOAR_PREFS.SHORTCUT_DOCK,
    defaultSpec: "Alt+Shift+D",
    hasMouseFallback: true,
  }),
  radial: Object.freeze({
    id: "radial",
    pref: ZOAR_PREFS.SHORTCUT_RADIAL,
    defaultSpec: "Alt+Shift+R",
    hasMouseFallback: true,
  }),
});

export const ZOAR_SHORTCUT_ACTION_IDS = Object.freeze([
  "atlas",
  "commandCenter",
  "dock",
  "radial",
]);

const MODIFIER_ORDER = Object.freeze(["Accel", "Ctrl", "Alt", "Shift"]);

const ALLOWED_SPECIAL_KEYS = Object.freeze(
  new Set([
    "Space",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Comma",
    "Period",
    "Up",
    "Down",
    "Left",
    "Right",
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
    "F10",
    "F11",
    "F12",
  ])
);

const KEY_ALIASES = Object.freeze({
  " ": "Space",
  space: "Space",
  spacebar: "Space",
  arrowup: "Up",
  up: "Up",
  arrowdown: "Down",
  down: "Down",
  arrowleft: "Left",
  left: "Left",
  arrowright: "Right",
  right: "Right",
  ",": "Comma",
  comma: "Comma",
  ".": "Period",
  period: "Period",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
});

/**
 * Reserved native Firefox & OS shortcuts audited from
 * browser/base/content/browser-sets.inc.xhtml + native tab switching + OS conventions.
 * Native keybindings remain authoritative and cannot be silently overridden.
 */
export const RESERVED_NATIVE_SHORTCUTS = Object.freeze(
  new Set([
    // Native Firefox tab switching & numeric tab selection
    "Ctrl+Tab",
    "Ctrl+Shift+Tab",
    "Accel+Tab",
    "Accel+Shift+Tab",
    "Accel+1",
    "Accel+2",
    "Accel+3",
    "Accel+4",
    "Accel+5",
    "Accel+6",
    "Accel+7",
    "Accel+8",
    "Accel+9",
    "Alt+1",
    "Alt+2",
    "Alt+3",
    "Alt+4",
    "Alt+5",
    "Alt+6",
    "Alt+7",
    "Alt+8",
    "Alt+9",
    // Native address bar, search, tabs, windows, quit, file, print, editing
    "Accel+L",
    "Alt+D",
    "Accel+K",
    "Accel+E",
    "Accel+J",
    "Accel+T",
    "Accel+W",
    "Accel+N",
    "Accel+Q",
    "Accel+O",
    "Accel+S",
    "Accel+P",
    "Accel+R",
    "Accel+F",
    "Accel+G",
    "Accel+H",
    "Accel+B",
    "Accel+D",
    "Accel+I",
    "Accel+U",
    "Accel+C",
    "Accel+V",
    "Accel+X",
    "Accel+A",
    "Accel+Z",
    "Accel+Y",
    "Accel+M",
    "Ctrl+M",
    "Accel+0",
    // Native Accel+Shift commands (reopen tab/window, private, devtools, bookmarks, history, reload, quit)
    "Accel+Shift+T",
    "Accel+Shift+N",
    "Accel+Shift+P",
    "Accel+Shift+W",
    "Accel+Shift+B",
    "Accel+Shift+H",
    "Accel+Shift+O",
    "Accel+Shift+A",
    "Accel+Shift+Y",
    "Accel+Shift+R",
    "Accel+Shift+G",
    "Accel+Shift+Z",
    "Accel+Shift+S",
    "Accel+Shift+D",
    "Accel+Shift+I",
    "Accel+Shift+J",
    "Accel+Shift+K",
    "Accel+Shift+C",
    "Accel+Shift+M",
    "Accel+Shift+E",
    "Accel+Shift+X",
    "Accel+Shift+Q",
    "Accel+Shift+V",
    "Accel+Shift+U",
    // Native navigation & sidebars & reader mode
    "Alt+Left",
    "Alt+Right",
    "Alt+Home",
    "Accel+Left",
    "Accel+Right",
    "Accel+Alt+R",
    "Accel+Alt+X",
    "Accel+Alt+Z",
    "Accel+Alt+E",
    "Accel+Alt+I",
    "Accel+Alt+F",
    "Ctrl+Alt+Z",
    // Native OS / window-manager reserved shortcuts
    "Alt+F4",
    "Alt+Tab",
    "Alt+Shift+Tab",
    "Alt+Space",
    "Accel+F4",
    "Accel+F5",
  ])
);

export function defaultIsMac() {
  try {
    return Services.appinfo.OS === "Darwin";
  } catch {
    return false;
  }
}

function normalizeKeyToken(raw) {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (/^[a-zA-Z]$/.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  if (/^[0-9]$/.test(trimmed)) {
    return trimmed;
  }
  if (/^F(?:[1-9]|1[0-2])$/i.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  const alias = KEY_ALIASES[trimmed.toLowerCase()];
  if (alias) {
    return alias;
  }
  if (ALLOWED_SPECIAL_KEYS.has(trimmed)) {
    return trimmed;
  }
  return null;
}

function normalizeModifierToken(raw, isMac) {
  switch (raw.trim().toLowerCase()) {
    case "accel":
      return "Accel";
    case "cmd":
    case "command":
    case "meta":
      return isMac ? "Accel" : null;
    case "ctrl":
    case "control":
      return isMac ? "Ctrl" : "Accel";
    case "macctrl":
      return isMac ? "Ctrl" : null;
    case "alt":
    case "option":
    case "opt":
      return "Alt";
    case "shift":
      return "Shift";
    default:
      return null;
  }
}

export function parseShortcut(spec, isMac = defaultIsMac()) {
  if (typeof spec !== "string") {
    return null;
  }
  const trimmed = spec.trim();
  if (!trimmed) {
    return null;
  }
  const parts = trimmed
    .split("+")
    .map(p => p.trim())
    .filter(Boolean);
  if (parts.length < 2) {
    // At least one primary modifier + key is required.
    return null;
  }
  const rawKey = parts.pop();
  const key = normalizeKeyToken(rawKey);
  if (!key) {
    return null;
  }
  const modSet = new Set();
  for (const part of parts) {
    const mod = normalizeModifierToken(part, isMac);
    if (!mod || modSet.has(mod)) {
      return null;
    }
    modSet.add(mod);
  }
  // Require at least one primary modifier (Accel, Ctrl, or Alt); Shift-only is forbidden.
  if (!modSet.has("Accel") && !modSet.has("Ctrl") && !modSet.has("Alt")) {
    return null;
  }
  // Keep modifier combinations manageable (at most 3 modifiers).
  if (modSet.size > 3) {
    return null;
  }
  const modifiers = MODIFIER_ORDER.filter(mod => modSet.has(mod));
  const canonical = [...modifiers, key].join("+");
  const xulModifiers = modifiers
    .map(mod => {
      if (mod === "Accel") {
        return "accel";
      }
      if (mod === "Ctrl") {
        return "control";
      }
      if (mod === "Alt") {
        return "alt";
      }
      return "shift";
    })
    .sort()
    .join(",");
  const [xulKeyAttr, xulKeyValue] = ShortcutUtils.getKeyAttribute(key);

  return Object.freeze({
    canonical,
    modifiers: Object.freeze(modifiers),
    key,
    accel: modSet.has("Accel"),
    ctrl: modSet.has("Ctrl"),
    alt: modSet.has("Alt"),
    shift: modSet.has("Shift"),
    xulModifiers,
    xulKeyAttr,
    xulKeyValue,
  });
}

export function formatShortcutForDisplay(spec, isMac = defaultIsMac()) {
  if (!spec) {
    return "";
  }
  const parsed = parseShortcut(spec, isMac);
  if (!parsed) {
    return "";
  }
  const modLabels = parsed.modifiers.map(mod => {
    if (mod === "Accel") {
      return isMac ? "⌘" : "Ctrl";
    }
    if (mod === "Ctrl") {
      return isMac ? "⌃" : "Ctrl";
    }
    if (mod === "Alt") {
      return isMac ? "⌥" : "Alt";
    }
    return isMac ? "⇧" : "Shift";
  });
  const keyLabel =
    parsed.key === "Comma"
      ? ","
      : parsed.key === "Period"
        ? "."
        : parsed.key;
  return isMac
    ? `${modLabels.join("")}${keyLabel}`
    : `${modLabels.join("+")}+${keyLabel}`;
}

export function formatShortcutForAria(spec, isMac = defaultIsMac()) {
  if (!spec) {
    return "";
  }
  const parsed = parseShortcut(spec, isMac);
  if (!parsed) {
    return "";
  }
  const mods = parsed.modifiers.map(mod => {
    if (mod === "Accel") {
      return isMac ? "Meta" : "Control";
    }
    if (mod === "Ctrl") {
      return "Control";
    }
    return mod;
  });
  return [...mods, parsed.key].join("+");
}

function keyFromEventCodeOrKey(event) {
  const code = event.code || "";
  if (/^Key([A-Z])$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit([0-9])$/.test(code)) {
    return code.slice(5);
  }
  if (code === "Space" || event.key === " ") {
    return "Space";
  }
  if (code === "Comma") {
    return "Comma";
  }
  if (code === "Period") {
    return "Period";
  }
  if (/^F(?:[1-9]|1[0-2])$/.test(code)) {
    return code;
  }
  if (code === "ArrowUp" || event.key === "ArrowUp") {
    return "Up";
  }
  if (code === "ArrowDown" || event.key === "ArrowDown") {
    return "Down";
  }
  if (code === "ArrowLeft" || event.key === "ArrowLeft") {
    return "Left";
  }
  if (code === "ArrowRight" || event.key === "ArrowRight") {
    return "Right";
  }
  if (["Home", "End", "PageUp", "PageDown"].includes(code)) {
    return code;
  }
  return normalizeKeyToken(event.key);
}

/**
 * Extracts a candidate canonical shortcut from a live KeyboardEvent during
 * interactive shortcut capture. Returns:
 * - { kind: "modifier-only" } if only modifier keys are pressed
 * - { kind: "cancel" } on Escape
 * - { kind: "clear" } on unmodified Backspace/Delete
 * - { kind: "captured", spec } or { kind: "invalid", reason }
 */
export function captureShortcutFromEvent(event, isMac = defaultIsMac()) {
  if (event.isComposing || event.keyCode === 229) {
    return { kind: "ignore" };
  }
  if (
    ["Control", "Shift", "Alt", "Meta", "OS", "AltGraph"].includes(event.key)
  ) {
    return { kind: "modifier-only" };
  }
  if (
    event.key === "Escape" &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey
  ) {
    return { kind: "cancel" };
  }
  if (
    (event.key === "Backspace" || event.key === "Delete") &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey
  ) {
    return { kind: "clear" };
  }
  if (event.key === "Tab") {
    return { kind: "invalid", reason: "reserved-native" };
  }
  const key = keyFromEventCodeOrKey(event);
  if (!key) {
    return { kind: "invalid", reason: "unsupported-key" };
  }
  const mods = [];
  if (isMac) {
    if (event.metaKey) {
      mods.push("Accel");
    }
    if (event.ctrlKey) {
      mods.push("Ctrl");
    }
  } else {
    if (event.metaKey) {
      return { kind: "invalid", reason: "unsupported-modifier" };
    }
    if (event.ctrlKey) {
      mods.push("Accel");
    }
  }
  if (event.altKey) {
    mods.push("Alt");
  }
  if (event.shiftKey) {
    mods.push("Shift");
  }
  if (!mods.some(m => m === "Accel" || m === "Ctrl" || m === "Alt")) {
    return { kind: "invalid", reason: "modifier-required" };
  }
  const parsed = parseShortcut([...mods, key].join("+"), isMac);
  if (!parsed) {
    return { kind: "invalid", reason: "invalid-combination" };
  }
  return { kind: "captured", spec: parsed.canonical };
}

function normalizeXulModifiersAttr(raw) {
  if (!raw) {
    return "";
  }
  return raw
    .split(/[\s,]+/)
    .map(m => m.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join(",");
}

export function findNativeWindowKeyConflict(win, parsed) {
  if (!win?.document || !parsed) {
    return null;
  }
  const keys = win.document.querySelectorAll(
    `keyset:not(#${ZOAR_KEYSET_ID}) key`
  );
  for (const keyEl of keys) {
    if (keyEl.getAttribute("disabled") === "true") {
      continue;
    }
    const keyMods = normalizeXulModifiersAttr(keyEl.getAttribute("modifiers"));
    if (keyMods !== parsed.xulModifiers) {
      continue;
    }
    if (parsed.xulKeyAttr === "key") {
      const elKey = (keyEl.getAttribute("key") || "").toUpperCase();
      if (elKey && elKey === parsed.xulKeyValue) {
        return keyEl.id || keyEl.getAttribute("command") || "native-keyset";
      }
    } else {
      const elKeycode = (keyEl.getAttribute("keycode") || "").toUpperCase();
      if (elKeycode && elKeycode === parsed.xulKeyValue) {
        return keyEl.id || keyEl.getAttribute("command") || "native-keyset";
      }
    }
  }
  return null;
}

export function validateShortcutAssignment(
  actionId,
  rawSpec,
  currentBindings = {},
  options = {}
) {
  const { win = null, isMac = defaultIsMac(), prefs = null } = options;
  const action = ZOAR_SHORTCUT_ACTIONS[actionId];
  if (!action) {
    return { valid: false, reason: "unknown-action" };
  }
  if (prefs && isPrefLocked(action.pref, prefs)) {
    return { valid: false, reason: "locked" };
  }
  if (typeof rawSpec !== "string") {
    return { valid: false, reason: "invalid-combination" };
  }
  const trimmed = rawSpec.trim();
  if (!trimmed) {
    if (!action.hasMouseFallback) {
      return { valid: false, reason: "cannot-disable" };
    }
    return { valid: true, canonical: "", disabled: true };
  }

  const parsed = parseShortcut(trimmed, isMac);
  if (!parsed) {
    const parts = trimmed
      .split("+")
      .map(s => s.trim())
      .filter(Boolean);
    if (parts.length < 2) {
      return { valid: false, reason: "modifier-required" };
    }
    const mods = parts.slice(0, -1).map(m => normalizeModifierToken(m, isMac));
    if (mods.some(m => !m)) {
      return { valid: false, reason: "unsupported-modifier" };
    }
    if (!mods.some(m => m === "Accel" || m === "Ctrl" || m === "Alt")) {
      return { valid: false, reason: "modifier-required" };
    }
    if (parts[parts.length - 1]?.toLowerCase() === "tab") {
      return {
        valid: false,
        reason: "reserved-native",
        conflictWith: trimmed,
      };
    }
    return { valid: false, reason: "invalid-combination" };
  }

  if (RESERVED_NATIVE_SHORTCUTS.has(parsed.canonical)) {
    return {
      valid: false,
      reason: "reserved-native",
      conflictWith: parsed.canonical,
    };
  }

  const nativeConflict = findNativeWindowKeyConflict(win, parsed);
  if (nativeConflict) {
    return {
      valid: false,
      reason: "reserved-native",
      conflictWith: nativeConflict,
    };
  }

  for (const otherId of ZOAR_SHORTCUT_ACTION_IDS) {
    if (otherId === actionId) {
      continue;
    }
    const otherRaw = currentBindings[otherId];
    const otherParsed = otherRaw ? parseShortcut(otherRaw, isMac) : null;
    if (otherParsed && otherParsed.canonical === parsed.canonical) {
      return {
        valid: false,
        reason: "duplicate-zoar",
        conflictWith: otherId,
      };
    }
  }

  return { valid: true, canonical: parsed.canonical, disabled: false };
}

export function readConfiguredShortcuts(
  prefs = Services.prefs,
  isMac = defaultIsMac()
) {
  const result = {};
  const used = new Set();
  for (const id of ZOAR_SHORTCUT_ACTION_IDS) {
    const action = ZOAR_SHORTCUT_ACTIONS[id];
    const raw = readStringPref(action.pref, action.defaultSpec, prefs);
    if (raw === "") {
      result[id] = "";
      continue;
    }
    const parsed = parseShortcut(raw, isMac);
    if (
      parsed &&
      !RESERVED_NATIVE_SHORTCUTS.has(parsed.canonical) &&
      !used.has(parsed.canonical)
    ) {
      result[id] = parsed.canonical;
      used.add(parsed.canonical);
    } else {
      // Invalid, reserved, or corrupted stored pref safely falls back to default.
      result[id] = action.defaultSpec;
      used.add(action.defaultSpec);
    }
  }
  return Object.freeze(result);
}

export function saveShortcutAssignment(
  actionId,
  rawSpec,
  options = {}
) {
  const {
    prefs = Services.prefs,
    win = null,
    isMac = defaultIsMac(),
  } = options;
  const current = readConfiguredShortcuts(prefs, isMac);
  const check = validateShortcutAssignment(actionId, rawSpec, current, {
    win,
    isMac,
    prefs,
  });
  if (!check.valid) {
    return { ok: false, ...check };
  }
  const action = ZOAR_SHORTCUT_ACTIONS[actionId];
  const write = setStringPrefSafe(action.pref, check.canonical, prefs);
  if (!write.ok) {
    return { ok: false, reason: write.reason };
  }
  return {
    ok: true,
    canonical: check.canonical,
    disabled: check.disabled,
  };
}

export function resetSingleShortcut(actionId, prefs = Services.prefs) {
  const action = ZOAR_SHORTCUT_ACTIONS[actionId];
  if (!action) {
    return { ok: false, reason: "unknown-action" };
  }
  const res = clearUserPrefSafe(action.pref, prefs);
  return res.ok
    ? { ok: true, canonical: action.defaultSpec }
    : { ok: false, reason: res.reason };
}

export function isEditableElement(el) {
  if (!el) {
    return false;
  }
  if (el.isContentEditable) {
    return true;
  }
  if (el.matches?.("input, textarea, select, [contenteditable]")) {
    return true;
  }
  // Shadow-DOM custom inputs like moz-input-search in about:preferences
  if (el.localName === "moz-input-search" || el.dataset?.zoarShortcutCapture) {
    return true;
  }
  return false;
}

/**
 * Determines whether a Zoar chrome shortcut is safe to dispatch without
 * interfering with website inputs, IME, fullscreen, modals, or native security UI.
 */
export function canDispatchZoarShortcut(
  win,
  { allowActiveElement = null } = {}
) {
  if (!win || win.closed) {
    return false;
  }
  if (
    win.fullScreen ||
    win.PointerLock?.isActive ||
    hasNativeOverlay(win)
  ) {
    return false;
  }
  const doc = win.document;
  const active = doc.activeElement;
  if (allowActiveElement && active === allowActiveElement) {
    return true;
  }
  // Never hijack chrome popups or extension panels.
  if (active?.closest?.("panel, menupopup")) {
    return false;
  }
  // Allow Zoar navigation shortcuts (e.g. Alt+Shift+A) when #urlbar is merely
  // idle-focused (startup / Ctrl+T New Tab), while yielding whenever autocomplete
  // is open or the user is actively typing in the address bar.
  if (active?.closest?.("#urlbar")) {
    if (
      win.gURLBar?.hasAttribute("open") ||
      win.gURLBar?.hasAttribute("usertyping")
    ) {
      return false;
    }
    return true;
  }
  if (isEditableElement(active)) {
    return false;
  }
  const selectedBrowser = win.gBrowser?.selectedBrowser;
  if (selectedBrowser && active === selectedBrowser) {
    // 1. Parent-process pages (e.g. about:zoar-settings, about:preferences)
    const contentDoc = selectedBrowser.contentDocument;
    if (contentDoc) {
      const contentActive = contentDoc.activeElement;
      if (isEditableElement(contentActive)) {
        return false;
      }
      // Also check active element inside shadow root (e.g. moz-input-search)
      const shadowActive = contentActive?.shadowRoot?.activeElement;
      if (isEditableElement(shadowActive)) {
        return false;
      }
      return true;
    }
    // 2. Remote web content (e10s): only treat IMEStatus as an active remote
    //    text input when the content process actually owns the input context
    //    (INPUT_CONTEXT_ORIGIN_CONTENT). On GTK/Wayland, parent-origin IMEStatus
    //    can remain ENABLED on non-editable pages.
    try {
      const wu = win.windowUtils;
      const imeStatus = wu?.IMEStatus;
      const origin = wu?.inputContextOrigin;
      if (
        typeof imeStatus === "number" &&
        imeStatus !== Ci.nsIDOMWindowUtils.IME_STATUS_DISABLED &&
        origin === Ci.nsIDOMWindowUtils.INPUT_CONTEXT_ORIGIN_CONTENT
      ) {
        return false;
      }
    } catch {
      // Conservative fallback if IMEStatus is unavailable.
      return false;
    }
  }
  return true;
}

export function matchesParsedShortcut(event, parsed, isMac = defaultIsMac()) {
  if (!event || !parsed) {
    return false;
  }
  const wantCtrl = isMac ? parsed.ctrl : parsed.accel || parsed.ctrl;
  const wantMeta = isMac ? parsed.accel : false;
  if (
    Boolean(event.ctrlKey) !== wantCtrl ||
    Boolean(event.metaKey) !== wantMeta ||
    Boolean(event.altKey) !== parsed.alt ||
    Boolean(event.shiftKey) !== parsed.shift
  ) {
    return false;
  }
  return keyFromEventCodeOrKey(event) === parsed.key;
}

/**
 * Mounts a single native non-reserved XUL <keyset id="zoar-keyset"> in the
 * browser chrome window, paired with a system-group bubble keydown listener
 * so modifier shortcuts (such as Alt+Shift+A) fire reliably across Wayland,
 * X11, Caps Lock, and remote e10s pages while still respecting website
 * preventDefault(), Keyboard Lock, IME composition, and editable inputs.
 */
export function mountZoarKeyset(
  win,
  bindings,
  handlers,
  signal,
  isMac = defaultIsMac()
) {
  const doc = win.document;
  const existing = doc.getElementById(ZOAR_KEYSET_ID);
  if (existing) {
    existing.remove();
  }
  if (!bindings || signal?.aborted) {
    return null;
  }
  const keyset = doc.createXULElement("keyset");
  keyset.id = ZOAR_KEYSET_ID;
  const activeEntries = [];
  const dispatchedThisTick = new Set();
  const dispatchAction = (actionId, handler) => {
    if (dispatchedThisTick.has(actionId)) {
      return false;
    }
    const dispatched = handler() !== false;
    if (dispatched) {
      dispatchedThisTick.add(actionId);
      win.queueMicrotask(() => dispatchedThisTick.delete(actionId));
    }
    return dispatched;
  };

  for (const actionId of ZOAR_SHORTCUT_ACTION_IDS) {
    const spec = bindings[actionId];
    const handler = handlers[actionId];
    if (!spec || typeof handler !== "function") {
      continue;
    }
    const parsed = parseShortcut(spec, isMac);
    if (!parsed || RESERVED_NATIVE_SHORTCUTS.has(parsed.canonical)) {
      continue;
    }
    activeEntries.push({ actionId, parsed, handler });
    const keyEl = doc.createXULElement("key");
    keyEl.id = `zoar-key-${actionId}`;
    keyEl.setAttribute("modifiers", parsed.xulModifiers);
    keyEl.setAttribute(parsed.xulKeyAttr, parsed.xulKeyValue);
    keyEl.setAttribute("reserved", "false");
    if (parsed.xulKeyAttr === "keycode") {
      keyEl.setAttribute("event", "keydown");
    }
    keyEl.addEventListener(
      "command",
      () => {
        dispatchAction(actionId, handler);
      },
      { signal }
    );
    keyset.appendChild(keyEl);
  }

  doc.documentElement.appendChild(keyset);
  const sysGroup = { mozSystemGroup: true };
  const onKeyDown = event => {
    if (
      signal?.aborted ||
      win.closed ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      KeyboardLockUtils.mustWaitForKeyboardLockRequestedReply(event)
    ) {
      return;
    }
    for (const entry of activeEntries) {
      if (
        (event.repeat && entry.actionId !== "radial") ||
        !matchesParsedShortcut(event, entry.parsed, isMac)
      ) {
        continue;
      }
      if (dispatchAction(entry.actionId, entry.handler)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
  };
  win.addEventListener("keydown", onKeyDown, sysGroup);
  signal?.addEventListener(
    "abort",
    () => {
      win.removeEventListener("keydown", onKeyDown, sysGroup);
      keyset.remove();
    },
    { once: true }
  );
  return keyset;
}
