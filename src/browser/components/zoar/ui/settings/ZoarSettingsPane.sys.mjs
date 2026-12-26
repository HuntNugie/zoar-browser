/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { PrivateBrowsingUtils } from "resource://gre/modules/PrivateBrowsingUtils.sys.mjs";
import { openZoarFocusSettings } from "moz-src:///browser/components/zoar/ZoarAboutSettings.sys.mjs";
import {
  ZOAR_PREFS,
  enableZoarNavigationDefaults,
  getMasterZoarState,
  getSessionRestoreState,
  isPrefLocked,
  observeZoarPreferences,
  resetShortcutDefaults,
  resolveNavigationState,
  restoreNativeNavigation,
  setBoolPrefSafe,
  setRestoreOnDemand,
  setRestorePinnedTabsOnDemand,
  setRestorePreviousSession,
} from "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs";
import {
  ZOAR_SHORTCUT_ACTIONS,
  ZOAR_SHORTCUT_ACTION_IDS,
  captureShortcutFromEvent,
  formatShortcutForDisplay,
  readConfiguredShortcuts,
  resetSingleShortcut,
  saveShortcutAssignment,
} from "moz-src:///browser/components/zoar/ZoarShortcuts.sys.mjs";
import {
  applyThemeMode,
  getAccessibilityStatus,
  getThemeState,
  observeThemeChanges,
  resetAppearanceDefaults,
} from "moz-src:///browser/components/zoar/ZoarTheme.sys.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";

const NAV_ITEMS = Object.freeze([
  {
    key: "flexIsland",
    pref: ZOAR_PREFS.FLEX_ISLAND,
    labelId: "zoar-settings-nav-flex-island",
    descId: "zoar-settings-nav-flex-island-desc",
  },
  {
    key: "zeroTab",
    pref: ZOAR_PREFS.ZERO_TAB,
    labelId: "zoar-settings-nav-zero-tab",
    descId: "zoar-settings-nav-zero-tab-desc",
  },
  {
    key: "atlas",
    pref: ZOAR_PREFS.ATLAS,
    labelId: "zoar-settings-nav-atlas",
    descId: "zoar-settings-nav-atlas-desc",
  },
  {
    key: "commandCenter",
    pref: ZOAR_PREFS.COMMAND_CENTER,
    labelId: "zoar-settings-nav-command-center",
    descId: "zoar-settings-nav-command-center-desc",
  },
  {
    key: "dock",
    pref: ZOAR_PREFS.DOCK,
    labelId: "zoar-settings-nav-dock",
    descId: "zoar-settings-nav-dock-desc",
  },
  {
    key: "radial",
    pref: ZOAR_PREFS.RADIAL,
    labelId: "zoar-settings-nav-radial",
    descId: "zoar-settings-nav-radial-desc",
  },
]);

const SHORTCUT_ERROR_L10N = Object.freeze({
  "modifier-required": "zoar-settings-shortcut-err-modifier",
  "unsupported-modifier": "zoar-settings-shortcut-err-modifier",
  "unsupported-key": "zoar-settings-shortcut-err-key",
  "invalid-combination": "zoar-settings-shortcut-err-invalid",
  "reserved-native": "zoar-settings-shortcut-err-native",
  "duplicate-zoar": "zoar-settings-shortcut-err-duplicate",
  locked: "zoar-settings-err-locked",
});

function el(doc, tag, className, l10nId, l10nArgs) {
  const node = doc.createElementNS(HTML_NS, tag);
  if (className) {
    node.className = className;
  }
  if (l10nId) {
    doc.l10n.setAttributes(node, l10nId, l10nArgs);
  }
  return node;
}

export class ZoarSettingsPaneController {
  #window;
  #document;
  #container;
  #lifetime;
  #captureLifetime = null;
  #capturingAction = null;
  #refs = {};

  constructor(window, container) {
    this.#window = window;
    this.#document = window.document;
    this.#container = container;
  }

  init() {
    if (this.#lifetime) {
      return;
    }
    const win = this.#window;
    const doc = this.#document;
    this.#lifetime = new win.AbortController();
    const { signal } = this.#lifetime;

    this.#container.setAttribute("data-zoar-settings", "");
    this.#container.textContent = "";

    const header = el(doc, "header", "zoar-settings-header");
    const openFocusBtn = el(
      doc,
      "button",
      "zoar-settings-btn",
      "zoar-focus-open-dedicated"
    );
    openFocusBtn.type = "button";
    openFocusBtn.id = "zoar-open-focus-settings";
    openFocusBtn.addEventListener(
      "click",
      () => openZoarFocusSettings(this.#topChromeWindow()),
      { signal }
    );
    header.append(
      el(doc, "h1", null, "zoar-settings-heading"),
      el(doc, "p", "zoar-settings-lead", "zoar-settings-lead"),
      openFocusBtn
    );
    this.#container.append(
      header,
      this.#buildGeneralSection(),
      this.#buildAppearanceSection(),
      this.#buildNavigationSection(),
      this.#buildShortcutsSection(),
      this.#buildSessionSection(),
      this.#buildRecoverySection()
    );

    const stopPrefObs = observeZoarPreferences(() => this.sync());
    const stopThemeObs = observeThemeChanges(() => this.sync());
    const mediaQueries = [
      "(prefers-reduced-motion: reduce)",
      "(prefers-reduced-transparency: reduce)",
      "(prefers-contrast: more)",
      "(forced-colors: active)",
    ].map(q => win.matchMedia(q));
    const onMedia = () => this.#syncAccessibilityChips();
    for (const mq of mediaQueries) {
      mq.addEventListener("change", onMedia, { signal });
    }
    signal.addEventListener(
      "abort",
      () => {
        stopPrefObs();
        stopThemeObs();
        this.#stopCapture();
      },
      { once: true }
    );
    win.addEventListener("unload", () => this.destroy(), { once: true });

    this.sync();
  }

  destroy() {
    this.#lifetime?.abort();
    this.#lifetime = null;
  }

  #topChromeWindow() {
    return (
      this.#window.browsingContext?.topChromeWindow ??
      this.#window.windowRoot?.ownerGlobal ??
      null
    );
  }

  #section(id, headingId, descId) {
    const doc = this.#document;
    const sec = el(doc, "section", "zoar-settings-section");
    sec.id = `zoar-settings-section-${id}`;
    sec.setAttribute("data-subcategory", id);
    const head = el(doc, "div", "zoar-settings-section-head");
    head.append(el(doc, "h2", null, headingId));
    sec.append(head);
    if (descId) {
      sec.append(el(doc, "p", "zoar-settings-section-desc", descId));
    }
    return { sec, head };
  }

  #checkboxRow(id, labelId, descId, onChange) {
    const doc = this.#document;
    const row = el(doc, "div", "zoar-settings-row");
    const label = el(doc, "label", "zoar-settings-toggle-label");
    label.htmlFor = id;
    const input = el(doc, "input");
    input.type = "checkbox";
    input.id = id;
    input.addEventListener("change", () => onChange(input.checked), {
      signal: this.#lifetime.signal,
    });
    const copy = el(doc, "span", "zoar-settings-copy");
    copy.append(
      el(doc, "span", "zoar-settings-name", labelId),
      el(doc, "span", "zoar-settings-desc", descId)
    );
    const meta = el(doc, "span", "zoar-settings-meta");
    meta.hidden = true;
    copy.append(meta);
    label.append(input, copy);
    row.append(label);
    return { row, input, meta };
  }

  #buildGeneralSection() {
    const doc = this.#document;
    const { sec } = this.#section(
      "general",
      "zoar-settings-general-heading",
      "zoar-settings-general-desc"
    );
    const master = this.#checkboxRow(
      "zoar-pref-enabled",
      "zoar-settings-enable-label",
      "zoar-settings-enable-desc",
      checked => {
        const res = setBoolPrefSafe(ZOAR_PREFS.ENABLED, checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.generalNotice,
            "zoar-settings-err-locked",
            "error"
          );
        }
        this.sync();
      }
    );
    this.#refs.enabledInput = master.input;
    this.#refs.enabledMeta = master.meta;

    const restartNotice = el(
      doc,
      "p",
      "zoar-settings-notice",
      "zoar-settings-restart-required"
    );
    restartNotice.id = "zoar-settings-restart-notice";
    restartNotice.setAttribute("role", "status");
    restartNotice.hidden = true;
    this.#refs.restartNotice = restartNotice;

    const generalNotice = el(doc, "p", "zoar-settings-notice");
    generalNotice.setAttribute("role", "status");
    generalNotice.hidden = true;
    this.#refs.generalNotice = generalNotice;

    sec.append(master.row, restartNotice, generalNotice);

    const topWin = this.#topChromeWindow();
    if (topWin && PrivateBrowsingUtils.isWindowPrivate(topWin)) {
      const pbmNotice = el(
        doc,
        "p",
        "zoar-settings-notice",
        "zoar-settings-private-notice"
      );
      pbmNotice.id = "zoar-settings-private-notice";
      sec.append(pbmNotice);
    }
    return sec;
  }

  #buildAppearanceSection() {
    const doc = this.#document;
    const { sec } = this.#section(
      "appearance",
      "zoar-settings-appearance-heading",
      "zoar-settings-appearance-desc"
    );

    const fieldset = el(doc, "fieldset", "zoar-settings-theme-group");
    fieldset.setAttribute("aria-label", "Theme");
    this.#refs.themeRadios = {};
    for (const mode of ["system", "light", "dark"]) {
      const opt = el(doc, "label", "zoar-settings-theme-option");
      const radio = el(doc, "input");
      radio.type = "radio";
      radio.name = "zoar-theme-mode";
      radio.value = mode;
      radio.id = `zoar-theme-${mode}`;
      radio.addEventListener(
        "change",
        async () => {
          if (!radio.checked) {
            return;
          }
          const res = await applyThemeMode(mode);
          if (!res.ok) {
            this.#showNotice(
              this.#refs.appearanceNotice,
              res.reason === "locked"
                ? "zoar-settings-err-locked"
                : "zoar-settings-theme-err",
              "error"
            );
          } else {
            this.#showNotice(
              this.#refs.appearanceNotice,
              "zoar-settings-theme-applied",
              "ok"
            );
          }
          this.sync();
        },
        { signal: this.#lifetime.signal }
      );
      opt.append(
        radio,
        el(doc, "span", null, `zoar-settings-theme-${mode}`)
      );
      fieldset.append(opt);
      this.#refs.themeRadios[mode] = radio;
    }

    const customNotice = el(
      doc,
      "p",
      "zoar-settings-notice",
      "zoar-settings-theme-custom-note"
    );
    customNotice.hidden = true;
    this.#refs.customThemeNotice = customNotice;

    const appearanceNotice = el(doc, "p", "zoar-settings-notice");
    appearanceNotice.setAttribute("role", "status");
    appearanceNotice.hidden = true;
    this.#refs.appearanceNotice = appearanceNotice;

    const a11yLabel = el(
      doc,
      "p",
      "zoar-settings-section-desc",
      "zoar-settings-a11y-status-desc"
    );
    const chips = el(doc, "div", "zoar-settings-chips");
    chips.id = "zoar-settings-a11y-chips";
    this.#refs.a11yChips = {};
    for (const key of [
      "reducedMotion",
      "reducedTransparency",
      "highContrast",
      "forcedColors",
      "rtl",
    ]) {
      const chip = el(doc, "span", "zoar-settings-chip");
      chip.dataset.a11yChip = key;
      chips.append(chip);
      this.#refs.a11yChips[key] = chip;
    }

    sec.append(fieldset, customNotice, appearanceNotice, a11yLabel, chips);
    return sec;
  }

  #buildNavigationSection() {
    const doc = this.#document;
    const { sec } = this.#section(
      "navigation",
      "zoar-settings-navigation-heading",
      "zoar-settings-navigation-desc"
    );
    this.#refs.navInputs = {};
    this.#refs.navMetas = {};
    for (const item of NAV_ITEMS) {
      const row = this.#checkboxRow(
        `zoar-pref-nav-${item.key}`,
        item.labelId,
        item.descId,
        checked => {
          const res = setBoolPrefSafe(item.pref, checked);
          if (!res.ok) {
            this.#showNotice(
              this.#refs.navNotice,
              "zoar-settings-err-locked",
              "error"
            );
          } else {
            this.#hideNotice(this.#refs.navNotice);
          }
          this.sync();
        }
      );
      this.#refs.navInputs[item.key] = row.input;
      this.#refs.navMetas[item.key] = row.meta;
      sec.append(row.row);
    }
    const navNotice = el(doc, "p", "zoar-settings-notice");
    navNotice.setAttribute("role", "status");
    navNotice.hidden = true;
    this.#refs.navNotice = navNotice;
    sec.append(navNotice);
    return sec;
  }

  #buildShortcutsSection() {
    const doc = this.#document;
    const { sec, head } = this.#section(
      "shortcuts",
      "zoar-settings-shortcuts-heading",
      "zoar-settings-shortcuts-desc"
    );
    const resetAllBtn = el(
      doc,
      "button",
      "zoar-settings-btn",
      "zoar-settings-shortcuts-reset-all"
    );
    resetAllBtn.type = "button";
    resetAllBtn.id = "zoar-shortcuts-reset-all";
    resetAllBtn.addEventListener(
      "click",
      () => {
        this.#stopCapture();
        const res = resetShortcutDefaults();
        this.#showNotice(
          this.#refs.shortcutNotice,
          res.ok
            ? "zoar-settings-shortcuts-reset-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
        this.sync();
      },
      { signal: this.#lifetime.signal }
    );
    head.append(resetAllBtn);

    this.#refs.shortcutRows = {};
    for (const actionId of ZOAR_SHORTCUT_ACTION_IDS) {
      const row = el(doc, "div", "zoar-settings-shortcut-row");
      row.dataset.shortcutAction = actionId;
      const copy = el(doc, "div", "zoar-settings-copy");
      copy.append(
        el(doc, "span", "zoar-settings-name", `zoar-settings-shortcut-${actionId}`),
        el(
          doc,
          "span",
          "zoar-settings-desc",
          `zoar-settings-shortcut-${actionId}-desc`
        )
      );

      const controls = el(doc, "div", "zoar-settings-shortcut-controls");
      const kbd = el(doc, "kbd", "zoar-settings-kbd");
      kbd.id = `zoar-shortcut-value-${actionId}`;

      const changeBtn = el(
        doc,
        "button",
        "zoar-settings-btn",
        "zoar-settings-shortcut-change"
      );
      changeBtn.type = "button";
      changeBtn.id = `zoar-shortcut-change-${actionId}`;
      changeBtn.addEventListener(
        "click",
        () => {
          if (this.#capturingAction === actionId) {
            this.#stopCapture();
            this.#showNotice(
              this.#refs.shortcutNotice,
              "zoar-settings-shortcut-cancelled",
              "info"
            );
          } else {
            this.#startCapture(actionId);
          }
        },
        { signal: this.#lifetime.signal }
      );

      const disableBtn = el(
        doc,
        "button",
        "zoar-settings-btn",
        "zoar-settings-shortcut-disable"
      );
      disableBtn.type = "button";
      disableBtn.id = `zoar-shortcut-disable-${actionId}`;
      disableBtn.addEventListener(
        "click",
        () => {
          this.#stopCapture();
          const res = saveShortcutAssignment(actionId, "", {
            win: this.#topChromeWindow(),
          });
          this.#showNotice(
            this.#refs.shortcutNotice,
            res.ok
              ? "zoar-settings-shortcut-disabled-done"
              : SHORTCUT_ERROR_L10N[res.reason] ||
                  "zoar-settings-shortcut-err-invalid",
            res.ok ? "ok" : "error"
          );
          this.sync();
        },
        { signal: this.#lifetime.signal }
      );

      const resetBtn = el(
        doc,
        "button",
        "zoar-settings-btn",
        "zoar-settings-shortcut-reset"
      );
      resetBtn.type = "button";
      resetBtn.id = `zoar-shortcut-reset-${actionId}`;
      resetBtn.addEventListener(
        "click",
        () => {
          this.#stopCapture();
          const res = resetSingleShortcut(actionId);
          this.#showNotice(
            this.#refs.shortcutNotice,
            res.ok
              ? "zoar-settings-shortcut-saved"
              : "zoar-settings-err-locked",
            res.ok ? "ok" : "error"
          );
          this.sync();
        },
        { signal: this.#lifetime.signal }
      );

      controls.append(kbd, changeBtn, disableBtn, resetBtn);
      row.append(copy, controls);
      sec.append(row);
      this.#refs.shortcutRows[actionId] = {
        kbd,
        changeBtn,
        disableBtn,
        resetBtn,
      };
    }

    const shortcutNotice = el(doc, "p", "zoar-settings-notice");
    shortcutNotice.id = "zoar-settings-shortcut-status";
    shortcutNotice.setAttribute("role", "status");
    shortcutNotice.setAttribute("aria-live", "polite");
    shortcutNotice.hidden = true;
    this.#refs.shortcutNotice = shortcutNotice;

    const policyNote = el(
      doc,
      "p",
      "zoar-settings-section-desc",
      "zoar-settings-shortcuts-limitations"
    );

    sec.append(shortcutNotice, policyNote);
    return sec;
  }

  #buildSessionSection() {
    const doc = this.#document;
    const { sec } = this.#section(
      "session",
      "zoar-settings-session-heading",
      "zoar-settings-session-desc"
    );
    const restorePrev = this.#checkboxRow(
      "zoar-pref-restore-session",
      "zoar-settings-session-restore-prev",
      "zoar-settings-session-restore-prev-desc",
      checked => {
        const res = setRestorePreviousSession(checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.sessionNotice,
            "zoar-settings-err-locked",
            "error"
          );
        } else {
          this.#hideNotice(this.#refs.sessionNotice);
        }
        this.sync();
      }
    );
    const onDemand = this.#checkboxRow(
      "zoar-pref-restore-on-demand",
      "zoar-settings-session-on-demand",
      "zoar-settings-session-on-demand-desc",
      checked => {
        const res = setRestoreOnDemand(checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.sessionNotice,
            "zoar-settings-err-locked",
            "error"
          );
        } else {
          this.#hideNotice(this.#refs.sessionNotice);
        }
        this.sync();
      }
    );
    const pinnedOnDemand = this.#checkboxRow(
      "zoar-pref-restore-pinned-on-demand",
      "zoar-settings-session-pinned-on-demand",
      "zoar-settings-session-pinned-on-demand-desc",
      checked => {
        const res = setRestorePinnedTabsOnDemand(checked);
        if (!res.ok) {
          this.#showNotice(
            this.#refs.sessionNotice,
            "zoar-settings-err-locked",
            "error"
          );
        } else {
          this.#showNotice(
            this.#refs.sessionNotice,
            "zoar-settings-session-restart-note",
            "ok"
          );
        }
        this.sync();
      }
    );
    this.#refs.sessionInputs = {
      restorePreviousSession: restorePrev.input,
      restoreOnDemand: onDemand.input,
      restorePinnedTabsOnDemand: pinnedOnDemand.input,
    };
    const sessionNotice = el(doc, "p", "zoar-settings-notice");
    sessionNotice.id = "zoar-settings-session-status";
    sessionNotice.setAttribute("role", "status");
    sessionNotice.hidden = true;
    this.#refs.sessionNotice = sessionNotice;

    sec.append(restorePrev.row, onDemand.row, pinnedOnDemand.row, sessionNotice);
    return sec;
  }

  #buildRecoverySection() {
    const doc = this.#document;
    const { sec } = this.#section(
      "recovery",
      "zoar-settings-recovery-heading",
      "zoar-settings-recovery-desc"
    );
    const actions = el(doc, "div", "zoar-settings-recovery-actions");

    const nativeBtn = el(
      doc,
      "button",
      "zoar-settings-btn",
      "zoar-settings-recovery-native"
    );
    nativeBtn.type = "button";
    nativeBtn.id = "zoar-recovery-native-nav";
    nativeBtn.dataset.primary = "true";
    nativeBtn.addEventListener(
      "click",
      () => {
        const res = restoreNativeNavigation();
        this.#showNotice(
          this.#refs.recoveryNotice,
          res.ok
            ? "zoar-settings-recovery-native-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
        this.sync();
      },
      { signal: this.#lifetime.signal }
    );

    const defaultsBtn = el(
      doc,
      "button",
      "zoar-settings-btn",
      "zoar-settings-recovery-defaults"
    );
    defaultsBtn.type = "button";
    defaultsBtn.id = "zoar-recovery-zoar-defaults";
    defaultsBtn.addEventListener(
      "click",
      () => {
        const res = enableZoarNavigationDefaults();
        this.#showNotice(
          this.#refs.recoveryNotice,
          res.ok
            ? "zoar-settings-recovery-defaults-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
        this.sync();
      },
      { signal: this.#lifetime.signal }
    );

    const resetShortcutsBtn = el(
      doc,
      "button",
      "zoar-settings-btn",
      "zoar-settings-recovery-shortcuts"
    );
    resetShortcutsBtn.type = "button";
    resetShortcutsBtn.id = "zoar-recovery-shortcuts";
    resetShortcutsBtn.addEventListener(
      "click",
      () => {
        const res = resetShortcutDefaults();
        this.#showNotice(
          this.#refs.recoveryNotice,
          res.ok
            ? "zoar-settings-shortcuts-reset-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
        this.sync();
      },
      { signal: this.#lifetime.signal }
    );

    const resetThemeBtn = el(
      doc,
      "button",
      "zoar-settings-btn",
      "zoar-settings-recovery-theme"
    );
    resetThemeBtn.type = "button";
    resetThemeBtn.id = "zoar-recovery-theme";
    resetThemeBtn.addEventListener(
      "click",
      async () => {
        const res = await resetAppearanceDefaults();
        this.#showNotice(
          this.#refs.recoveryNotice,
          res.ok
            ? "zoar-settings-recovery-theme-done"
            : "zoar-settings-theme-err",
          res.ok ? "ok" : "error"
        );
        this.sync();
      },
      { signal: this.#lifetime.signal }
    );

    const recoveryNotice = el(doc, "p", "zoar-settings-notice");
    recoveryNotice.id = "zoar-settings-recovery-status";
    recoveryNotice.setAttribute("role", "status");
    recoveryNotice.hidden = true;
    this.#refs.recoveryNotice = recoveryNotice;

    actions.append(nativeBtn, defaultsBtn, resetShortcutsBtn, resetThemeBtn);
    sec.append(actions, recoveryNotice);
    return sec;
  }

  #startCapture(actionId) {
    this.#stopCapture();
    const row = this.#refs.shortcutRows[actionId];
    if (!row) {
      return;
    }
    this.#capturingAction = actionId;
    this.#captureLifetime = new this.#window.AbortController();
    const { signal } = this.#captureLifetime;
    row.changeBtn.dataset.capturing = "true";
    row.changeBtn.dataset.zoarShortcutCapture = "true";
    this.#document.l10n.setAttributes(
      row.changeBtn,
      "zoar-settings-shortcut-listening"
    );
    this.#showNotice(
      this.#refs.shortcutNotice,
      "zoar-settings-shortcut-prompt",
      "info"
    );
    row.changeBtn.focus({ preventScroll: true });

    const onKeyDown = event => {
      const captured = captureShortcutFromEvent(event);
      if (captured.kind === "ignore" || captured.kind === "modifier-only") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (captured.kind === "cancel") {
        this.#stopCapture();
        this.#showNotice(
          this.#refs.shortcutNotice,
          "zoar-settings-shortcut-cancelled",
          "info"
        );
        return;
      }
      if (captured.kind === "clear") {
        this.#stopCapture();
        const res = saveShortcutAssignment(actionId, "", {
          win: this.#topChromeWindow(),
        });
        this.#showNotice(
          this.#refs.shortcutNotice,
          res.ok
            ? "zoar-settings-shortcut-disabled-done"
            : "zoar-settings-err-locked",
          res.ok ? "ok" : "error"
        );
        this.sync();
        return;
      }
      if (captured.kind === "invalid") {
        this.#showNotice(
          this.#refs.shortcutNotice,
          SHORTCUT_ERROR_L10N[captured.reason] ||
            "zoar-settings-shortcut-err-invalid",
          "error"
        );
        return;
      }
      const res = saveShortcutAssignment(actionId, captured.spec, {
        win: this.#topChromeWindow(),
      });
      if (!res.ok) {
        this.#showNotice(
          this.#refs.shortcutNotice,
          SHORTCUT_ERROR_L10N[res.reason] ||
            "zoar-settings-shortcut-err-invalid",
          "error"
        );
        return;
      }
      this.#stopCapture();
      this.#showNotice(
        this.#refs.shortcutNotice,
        "zoar-settings-shortcut-saved",
        "ok"
      );
      this.sync();
    };

    row.changeBtn.addEventListener("keydown", onKeyDown, { signal });
    row.changeBtn.addEventListener("blur", () => this.#stopCapture(), {
      signal,
    });
  }

  #stopCapture() {
    if (!this.#capturingAction) {
      return;
    }
    const actionId = this.#capturingAction;
    this.#capturingAction = null;
    this.#captureLifetime?.abort();
    this.#captureLifetime = null;
    const row = this.#refs.shortcutRows[actionId];
    if (row) {
      delete row.changeBtn.dataset.capturing;
      delete row.changeBtn.dataset.zoarShortcutCapture;
      this.#document.l10n.setAttributes(
        row.changeBtn,
        "zoar-settings-shortcut-change"
      );
    }
  }

  #showNotice(node, l10nId, tone = "info") {
    if (!node) {
      return;
    }
    node.dataset.tone = tone;
    this.#document.l10n.setAttributes(node, l10nId);
    node.hidden = false;
  }

  #hideNotice(node) {
    if (node) {
      node.hidden = true;
    }
  }

  #syncAccessibilityChips() {
    const status = getAccessibilityStatus(this.#window);
    const map = {
      reducedMotion: status.reducedMotion
        ? "zoar-settings-a11y-motion-reduced"
        : "zoar-settings-a11y-motion-standard",
      reducedTransparency: status.reducedTransparency
        ? "zoar-settings-a11y-transparency-solid"
        : "zoar-settings-a11y-transparency-glass",
      highContrast: status.highContrast
        ? "zoar-settings-a11y-contrast-high"
        : "zoar-settings-a11y-contrast-standard",
      forcedColors: status.forcedColors
        ? "zoar-settings-a11y-forced-active"
        : "zoar-settings-a11y-forced-none",
      rtl: status.rtl
        ? "zoar-settings-a11y-dir-rtl"
        : "zoar-settings-a11y-dir-ltr",
    };
    for (const [key, l10nId] of Object.entries(map)) {
      const chip = this.#refs.a11yChips?.[key];
      if (chip) {
        chip.dataset.active = String(Boolean(status[key]));
        this.#document.l10n.setAttributes(chip, l10nId);
      }
    }
  }

  sync() {
    if (!this.#lifetime || this.#window.closed) {
      return;
    }
    const doc = this.#document;

    // 1. General (latched zoar.enabled)
    const master = getMasterZoarState();
    this.#refs.enabledInput.checked = master.saved;
    this.#refs.enabledInput.disabled = master.locked;
    this.#refs.enabledMeta.hidden = false;
    doc.l10n.setAttributes(
      this.#refs.enabledMeta,
      master.active
        ? "zoar-settings-runtime-active"
        : "zoar-settings-runtime-inactive"
    );
    this.#refs.restartNotice.hidden = !master.restartRequired;

    // 2. Appearance
    const theme = getThemeState();
    for (const [mode, radio] of Object.entries(this.#refs.themeRadios)) {
      radio.checked = theme.mode === mode;
      radio.disabled = theme.locked;
    }
    this.#refs.customThemeNotice.hidden = theme.isSupported;
    this.#syncAccessibilityChips();

    // 3. Navigation flags & dependency hints
    const nav = resolveNavigationState();
    for (const item of NAV_ITEMS) {
      const input = this.#refs.navInputs[item.key];
      const meta = this.#refs.navMetas[item.key];
      input.checked = nav.raw[item.key];
      input.disabled = nav.locked[item.key];
      if (item.key === "zeroTab" && nav.dependencies.zeroTabBlocked) {
        doc.l10n.setAttributes(meta, "zoar-settings-dep-zero-tab");
        meta.hidden = false;
      } else if (
        item.key === "commandCenter" &&
        nav.dependencies.commandCenterBlocked
      ) {
        doc.l10n.setAttributes(meta, "zoar-settings-dep-command-center");
        meta.hidden = false;
      } else {
        meta.hidden = true;
      }
    }

    // 4. Shortcuts
    const configured = readConfiguredShortcuts();
    for (const actionId of ZOAR_SHORTCUT_ACTION_IDS) {
      const row = this.#refs.shortcutRows[actionId];
      const action = ZOAR_SHORTCUT_ACTIONS[actionId];
      const spec = configured[actionId];
      const locked = isPrefLocked(action.pref);
      if (spec) {
        row.kbd.removeAttribute("data-l10n-id");
        row.kbd.textContent = formatShortcutForDisplay(spec);
        row.kbd.dataset.disabled = "false";
      } else {
        doc.l10n.setAttributes(row.kbd, "zoar-settings-shortcut-disabled");
        row.kbd.dataset.disabled = "true";
      }
      row.changeBtn.disabled = locked;
      row.disableBtn.disabled = locked || !spec;
      row.resetBtn.disabled = locked || spec === action.defaultSpec;
    }

    // 5. Tabs & Session
    const session = getSessionRestoreState();
    this.#refs.sessionInputs.restorePreviousSession.checked =
      session.restorePreviousSession;
    this.#refs.sessionInputs.restorePreviousSession.disabled =
      session.locked.restorePreviousSession;
    this.#refs.sessionInputs.restoreOnDemand.checked = session.restoreOnDemand;
    this.#refs.sessionInputs.restoreOnDemand.disabled =
      session.locked.restoreOnDemand;
    this.#refs.sessionInputs.restorePinnedTabsOnDemand.checked =
      session.restorePinnedTabsOnDemand;
    this.#refs.sessionInputs.restorePinnedTabsOnDemand.disabled =
      session.locked.restorePinnedTabsOnDemand;
  }
}

export function mountZoarSettingsPane(window, container) {
  const controller = new ZoarSettingsPaneController(window, container);
  controller.init();
  return controller;
}
