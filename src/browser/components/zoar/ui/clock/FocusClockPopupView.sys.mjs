/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Lazily-initialized Pure Focus anchored popup view for Native Focus Clock (M5-06).
 *
 * Security & accessibility invariants:
 * - Zero `innerHTML` usage; strictly DOM creation + `textContent`.
 * - Anchored below Flex Island `#zoar-clock-button`, clamped inside viewport bounds.
 * - Full keyboard navigation (Tab, Shift+Tab, ArrowLeft/ArrowRight on mode tabs, Escape).
 * - Clean focus restoration back to `#zoar-clock-button` on close.
 * - Closing popup never interrupts active Timer, Pomodoro, or Alarm schedules.
 * - Private Browsing mode renders strictly read-only local time + privacy notice.
 */

import {
  formatAlarmTime,
  formatCountdown,
} from "moz-src:///browser/components/zoar/clock/FocusClockModel.sys.mjs";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const DAY_SHORT = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MODES = [
  { id: "alarm", label: "Alarm" },
  { id: "timer", label: "Timer" },
  { id: "pomodoro", label: "Pomodoro" },
];

function el(doc, tag, className = "", attrs = null) {
  const node = doc.createElementNS(HTML_NS, tag);
  if (className) {
    node.className = className;
  }
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== null && v !== undefined) {
        node.setAttribute(k, String(v));
      }
    }
  }
  return node;
}

function scheduleSummary(alarm) {
  if (alarm.schedule === "daily") {
    return "Every day";
  }
  if (alarm.schedule === "weekdays") {
    return "Weekdays";
  }
  if (alarm.schedule === "weekends") {
    return "Weekends";
  }
  if (alarm.schedule === "custom" && alarm.days?.length) {
    return alarm.days.map(d => DAY_SHORT[d] ?? "").filter(Boolean).join(", ");
  }
  return "Once";
}

function phaseDisplayName(phase) {
  if (phase === "shortBreak") {
    return "Short break";
  }
  if (phase === "longBreak") {
    return "Long break";
  }
  return "Focus";
}

export class FocusClockPopupView {
  #window;
  #doc;
  #service;
  #isPrivate;
  #onClose;
  #hasOwnedPopupOpen;
  #root = null;
  #lifetime = null;
  #activeMode = "timer";
  #editingAlarmId = null; // null = hidden, "__new__" = creating, else alarm id
  #alarmFormVisible = false;
  #lastSnapshot = null;
  #lastRingingKey = "";
  #lastMissedKey = "";
  #lastAlarmListKey = "";
  #lastTimerDurationMs = null;
  #timerInputsDirty = false;
  #lastPomoConfigKey = "";
  #pomoConfigDirty = false;

  // Header refs
  #timeEl = null;
  #dateEl = null;
  #soundBtn = null;
  #formatBtn = null;
  #ringingBanner = null;
  #tabButtons = new Map();
  #panels = new Map();

  // Alarm refs
  #missedBox = null;
  #alarmList = null;
  #alarmEmpty = null;
  #alarmForm = null;
  #alarmHourInput = null;
  #alarmMinInput = null;
  #alarmLabelInput = null;
  #alarmSchedSelect = null;
  #alarmDaysRow = null;
  #alarmDayBtns = [];
  #alarmFormHeading = null;
  #alarmAddBtn = null;
  #alarmErrEl = null;

  // Timer refs
  #timerDisplay = null;
  #timerStatus = null;
  #timerCustomRow = null;
  #timerHrsInput = null;
  #timerMinInput = null;
  #timerSecInput = null;
  #timerPrimaryBtn = null;
  #timerResetBtn = null;
  #timerCancelBtn = null;

  // Pomodoro refs
  #pomoPhaseBadge = null;
  #pomoCyclesEl = null;
  #pomoDisplay = null;
  #pomoStatus = null;
  #pomoPrimaryBtn = null;
  #pomoSkipBtn = null;
  #pomoStopBtn = null;
  #pomoFocusInput = null;
  #pomoShortInput = null;
  #pomoLongInput = null;
  #pomoCyclesInput = null;

  constructor(
    window,
    service,
    { isPrivate = false, onClose, hasOwnedPopupOpen = () => false }
  ) {
    this.#window = window;
    this.#doc = window.document;
    this.#service = service;
    this.#isPrivate = isPrivate;
    this.#onClose = onClose;
    this.#hasOwnedPopupOpen = hasOwnedPopupOpen;
  }

  get element() {
    return this.#root;
  }

  get activeMode() {
    return this.#activeMode;
  }

  mount(anchorBtn, initialSnapshot) {
    if (this.#root) {
      return;
    }
    this.#lastSnapshot = initialSnapshot;
    if (!this.#isPrivate && initialSnapshot) {
      if (initialSnapshot.ringingAlarm) {
        this.#activeMode = "alarm";
      } else if (initialSnapshot.pomodoro?.status === "running") {
        this.#activeMode = "pomodoro";
      } else if (initialSnapshot.timer?.status === "running") {
        this.#activeMode = "timer";
      } else if (initialSnapshot.missedAlarms?.length) {
        this.#activeMode = "alarm";
      }
    }

    const doc = this.#doc;
    this.#lifetime = new this.#window.AbortController();
    const { signal } = this.#lifetime;

    const root = el(doc, "section", "zoar-clock-popup", {
      id: "zoar-clock-popup",
      "data-zoar-clock-popup": "",
      role: "dialog",
      "aria-modal": "false",
      "aria-labelledby": "zoar-clock-popup-title",
      tabindex: "-1",
    });
    this.#root = root;

    // Header
    const header = el(doc, "header", "zoar-clock-popup-header");
    const titleBlock = el(doc, "div", "zoar-clock-popup-heading");
    const title = el(doc, "h2", "zoar-clock-popup-time", {
      id: "zoar-clock-popup-title",
    });
    const dateLine = el(doc, "p", "zoar-clock-popup-date");
    this.#timeEl = title;
    this.#dateEl = dateLine;
    titleBlock.append(title, dateLine);

    const headerActions = el(doc, "div", "zoar-clock-popup-header-actions");
    if (!this.#isPrivate) {
      const soundBtn = el(doc, "button", "zoar-clock-icon-btn zoar-clock-sound-btn", {
        id: "zoar-clock-sound-toggle",
        type: "button",
        "aria-pressed": "true",
        "aria-label": "Toggle Focus Clock notification sounds",
      });
      soundBtn.addEventListener(
        "click",
        () => {
          const cur = this.#service.isSoundEnabled();
          this.#service.setSoundEnabled(!cur);
        },
        { signal }
      );
      this.#soundBtn = soundBtn;
      headerActions.append(soundBtn);

      const fmtBtn = el(doc, "button", "zoar-clock-icon-btn zoar-clock-fmt-btn", {
        id: "zoar-clock-format-toggle",
        type: "button",
        "aria-label": "Toggle 12-hour or 24-hour clock format",
      });
      fmtBtn.addEventListener(
        "click",
        () => {
          const cur = this.#service.getSnapshot().use24Hour;
          this.#service.setUse24Hour(!cur);
        },
        { signal }
      );
      this.#formatBtn = fmtBtn;
      headerActions.append(fmtBtn);
    }

    const closeBtn = el(doc, "button", "zoar-clock-icon-btn", {
      id: "zoar-clock-popup-close",
      type: "button",
      "aria-label": "Close Focus Clock",
      title: "Close Focus Clock",
    });
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => this.#onClose({ restoreFocus: true }), {
      signal,
    });
    headerActions.append(closeBtn);
    header.append(titleBlock, headerActions);
    root.append(header);

    if (this.#isPrivate) {
      const notice = el(doc, "p", "zoar-clock-private-notice", {
        id: "zoar-clock-private-notice",
      });
      notice.textContent =
        "Alarms, timers, and Pomodoro sessions are unavailable in Private Browsing to keep your normal profile isolated.";
      root.append(notice);
    } else {
      this.#ringingBanner = el(doc, "div", "zoar-clock-ringing-banner", {
        id: "zoar-clock-ringing-banner",
        role: "alert",
        hidden: "",
      });
      root.append(this.#ringingBanner);
      this.#buildModeTabs(root, signal);
      this.#buildAlarmPanel(root, signal);
      this.#buildTimerPanel(root, signal);
      this.#buildPomodoroPanel(root, signal);
      this.setMode(this.#activeMode);
    }

    // Keyboard dismissal (Escape) — yield when a native select/picker dropdown
    // belonging to this popup is open so Escape only closes that dropdown first.
    const dismissOnEscape = event => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        this.#hasOwnedPopupOpen()
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      this.#onClose({ restoreFocus: true });
    };
    root.addEventListener("keydown", dismissOnEscape, { signal });
    // A second native click can return keyboard focus to the trigger.
    anchorBtn.addEventListener("keydown", dismissOnEscape, { signal });

    // Mount into #browser host so it sits cleanly above web content & below Flex Island
    const host = doc.getElementById("browser") || doc.documentElement;
    host.append(root);
    this.position(anchorBtn);
    this.render(initialSnapshot);

    // Move initial keyboard focus into the popup cleanly
    const initialFocusTarget = this.#isPrivate
      ? closeBtn
      : this.#tabButtons.get(this.#activeMode) ?? closeBtn;
    initialFocusTarget.focus({ preventScroll: true });
  }

  #buildModeTabs(root, signal) {
    const doc = this.#doc;
    const tablist = el(doc, "div", "zoar-clock-tabs", {
      role: "tablist",
      "aria-label": "Focus Clock modes",
    });
    for (const mode of MODES) {
      const btn = el(doc, "button", "zoar-clock-tab", {
        id: `zoar-clock-tab-${mode.id}`,
        type: "button",
        role: "tab",
        "aria-selected": "false",
        "aria-controls": `zoar-clock-panel-${mode.id}`,
        "data-mode": mode.id,
      });
      btn.textContent = mode.label;
      btn.addEventListener("click", () => this.setMode(mode.id), { signal });
      btn.addEventListener(
        "keydown",
        event => {
          const idx = MODES.findIndex(m => m.id === mode.id);
          if (event.key === "ArrowRight") {
            event.preventDefault();
            const next = MODES[(idx + 1) % MODES.length];
            this.setMode(next.id);
            this.#tabButtons.get(next.id)?.focus({ preventScroll: true });
          } else if (event.key === "ArrowLeft") {
            event.preventDefault();
            const prev = MODES[(idx - 1 + MODES.length) % MODES.length];
            this.setMode(prev.id);
            this.#tabButtons.get(prev.id)?.focus({ preventScroll: true });
          }
        },
        { signal }
      );
      this.#tabButtons.set(mode.id, btn);
      tablist.append(btn);
    }
    root.append(tablist);
  }

  #buildAlarmPanel(root, signal) {
    const doc = this.#doc;
    const panel = el(doc, "div", "zoar-clock-panel", {
      id: "zoar-clock-panel-alarm",
      role: "tabpanel",
      "aria-labelledby": "zoar-clock-tab-alarm",
      hidden: "",
    });
    this.#panels.set("alarm", panel);

    // Missed alarms reconciliation banner
    this.#missedBox = el(doc, "div", "zoar-clock-missed-banner", {
      id: "zoar-clock-missed-banner",
      role: "status",
      hidden: "",
    });
    panel.append(this.#missedBox);

    // Toolbar row
    const topRow = el(doc, "div", "zoar-clock-section-row");
    const subLabel = el(doc, "span", "zoar-clock-subtle-label");
    subLabel.textContent = "Local alarms (active while Zoar is open)";
    this.#alarmAddBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-primary zoar-clock-btn-sm", {
      id: "zoar-clock-alarm-add",
      type: "button",
    });
    this.#alarmAddBtn.textContent = "+ New alarm";
    this.#alarmAddBtn.addEventListener("click", () => this.#openAlarmForm(null), {
      signal,
    });
    topRow.append(subLabel, this.#alarmAddBtn);
    panel.append(topRow);

    // Inline create/edit form
    const form = el(doc, "form", "zoar-clock-alarm-form", {
      id: "zoar-clock-alarm-form",
      hidden: "",
    });
    this.#alarmForm = form;
    this.#alarmFormHeading = el(doc, "div", "zoar-clock-form-title");
    this.#alarmFormHeading.textContent = "New alarm";

    const timeRow = el(doc, "div", "zoar-clock-form-row");
    const hrWrap = el(doc, "label", "zoar-clock-field");
    const hrSpan = el(doc, "span", "zoar-clock-field-label");
    hrSpan.textContent = "Hour";
    this.#alarmHourInput = el(doc, "input", "zoar-clock-input zoar-clock-num", {
      id: "zoar-clock-alarm-hour",
      type: "number",
      min: "0",
      max: "23",
      value: "9",
    });
    hrWrap.append(hrSpan, this.#alarmHourInput);

    const minWrap = el(doc, "label", "zoar-clock-field");
    const minSpan = el(doc, "span", "zoar-clock-field-label");
    minSpan.textContent = "Minute";
    this.#alarmMinInput = el(doc, "input", "zoar-clock-input zoar-clock-num", {
      id: "zoar-clock-alarm-minute",
      type: "number",
      min: "0",
      max: "59",
      value: "0",
    });
    minWrap.append(minSpan, this.#alarmMinInput);

    const schedWrap = el(doc, "label", "zoar-clock-field zoar-clock-field-grow");
    const schedSpan = el(doc, "span", "zoar-clock-field-label");
    schedSpan.textContent = "Repeat";
    this.#alarmSchedSelect = el(doc, "select", "zoar-clock-input", {
      id: "zoar-clock-alarm-schedule",
    });
    for (const [val, txt] of [
      ["once", "Once"],
      ["daily", "Every day"],
      ["weekdays", "Weekdays"],
      ["weekends", "Weekends"],
      ["custom", "Custom days"],
    ]) {
      const opt = el(doc, "option", "", { value: val });
      opt.textContent = txt;
      this.#alarmSchedSelect.append(opt);
    }
    const syncCustomDaysRow = () => {
      this.#alarmDaysRow.hidden = this.#alarmSchedSelect.value !== "custom";
    };
    this.#alarmSchedSelect.addEventListener("input", syncCustomDaysRow, { signal });
    this.#alarmSchedSelect.addEventListener("change", syncCustomDaysRow, { signal });
    schedWrap.append(schedSpan, this.#alarmSchedSelect);
    timeRow.append(hrWrap, minWrap, schedWrap);

    // Custom weekday toggle buttons
    this.#alarmDaysRow = el(doc, "div", "zoar-clock-days-row", { hidden: "" });
    this.#alarmDayBtns = DAY_SHORT.map((txt, idx) => {
      const b = el(doc, "button", "zoar-clock-day-btn", {
        type: "button",
        "data-day": String(idx),
        "aria-pressed": idx >= 1 && idx <= 5 ? "true" : "false",
      });
      b.textContent = txt;
      b.addEventListener(
        "click",
        () => {
          const pressed = b.getAttribute("aria-pressed") === "true";
          b.setAttribute("aria-pressed", pressed ? "false" : "true");
        },
        { signal }
      );
      this.#alarmDaysRow.append(b);
      return b;
    });

    const labelWrap = el(doc, "label", "zoar-clock-field");
    const labelSpan = el(doc, "span", "zoar-clock-field-label");
    labelSpan.textContent = "Label (optional)";
    this.#alarmLabelInput = el(doc, "input", "zoar-clock-input", {
      id: "zoar-clock-alarm-label",
      type: "text",
      maxlength: "60",
      placeholder: "Standup, Stretch, Break…",
    });
    labelWrap.append(labelSpan, this.#alarmLabelInput);

    this.#alarmErrEl = el(doc, "p", "zoar-clock-error", {
      role: "alert",
      hidden: "",
    });

    const formActions = el(doc, "div", "zoar-clock-actions-row");
    const cancelBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-ghost", {
      id: "zoar-clock-alarm-cancel",
      type: "button",
    });
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => this.#closeAlarmForm(), { signal });

    const saveBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-primary", {
      id: "zoar-clock-alarm-save",
      type: "submit",
    });
    saveBtn.textContent = "Save alarm";
    formActions.append(cancelBtn, saveBtn);

    form.append(
      this.#alarmFormHeading,
      timeRow,
      this.#alarmDaysRow,
      labelWrap,
      this.#alarmErrEl,
      formActions
    );
    form.addEventListener(
      "submit",
      event => {
        event.preventDefault();
        this.#submitAlarmForm();
      },
      { signal }
    );
    panel.append(form);

    // Alarm list
    this.#alarmList = el(doc, "ul", "zoar-clock-alarm-list", {
      id: "zoar-clock-alarm-list",
    });
    this.#alarmEmpty = el(doc, "p", "zoar-clock-empty");
    this.#alarmEmpty.textContent = "No alarms set.";
    panel.append(this.#alarmList, this.#alarmEmpty);

    root.append(panel);
  }

  #openAlarmForm(alarm = null) {
    this.#alarmFormVisible = true;
    this.#alarmErrEl.hidden = true;
    this.#alarmForm.hidden = false;
    if (alarm) {
      this.#editingAlarmId = alarm.id;
      this.#alarmFormHeading.textContent = "Edit alarm";
      this.#alarmHourInput.value = String(alarm.hour);
      this.#alarmMinInput.value = String(alarm.minute);
      this.#alarmLabelInput.value = alarm.label || "";
      this.#alarmSchedSelect.value = alarm.schedule || "once";
      const daySet = new Set(alarm.days || []);
      for (const b of this.#alarmDayBtns) {
        const d = Number(b.dataset.day);
        b.setAttribute("aria-pressed", daySet.has(d) ? "true" : "false");
      }
      this.#alarmDaysRow.hidden = alarm.schedule !== "custom";
    } else {
      this.#editingAlarmId = "__new__";
      this.#alarmFormHeading.textContent = "New alarm";
      const now = new Date();
      now.setMinutes(now.getMinutes() + 5);
      this.#alarmHourInput.value = String(now.getHours());
      this.#alarmMinInput.value = String(now.getMinutes());
      this.#alarmLabelInput.value = "";
      this.#alarmSchedSelect.value = "once";
      this.#alarmDaysRow.hidden = true;
    }
    this.#alarmHourInput.focus({ preventScroll: true });
  }

  #closeAlarmForm() {
    this.#alarmFormVisible = false;
    this.#editingAlarmId = null;
    this.#alarmForm.hidden = true;
    this.#alarmErrEl.hidden = true;
  }

  #submitAlarmForm() {
    const hour = Number(this.#alarmHourInput.value);
    const minute = Number(this.#alarmMinInput.value);
    if (
      !Number.isInteger(hour) ||
      hour < 0 ||
      hour > 23 ||
      !Number.isInteger(minute) ||
      minute < 0 ||
      minute > 59
    ) {
      this.#alarmErrEl.textContent = "Enter a valid time (00:00–23:59).";
      this.#alarmErrEl.hidden = false;
      return;
    }
    const schedule = this.#alarmSchedSelect.value;
    const days =
      schedule === "custom"
        ? this.#alarmDayBtns
            .filter(b => b.getAttribute("aria-pressed") === "true")
            .map(b => Number(b.dataset.day))
        : null;
    const payload = {
      hour,
      minute,
      label: this.#alarmLabelInput.value,
      schedule,
      days,
      enabled: true,
    };
    const res =
      this.#editingAlarmId && this.#editingAlarmId !== "__new__"
        ? this.#service.updateAlarm(this.#editingAlarmId, payload)
        : this.#service.createAlarm(payload);
    if (!res.ok) {
      this.#alarmErrEl.textContent =
        res.error === "MAX_ALARMS_REACHED"
          ? "Maximum number of alarms reached (32)."
          : "Could not save alarm.";
      this.#alarmErrEl.hidden = false;
      return;
    }
    this.#closeAlarmForm();
  }

  #buildTimerPanel(root, signal) {
    const doc = this.#doc;
    const panel = el(doc, "div", "zoar-clock-panel", {
      id: "zoar-clock-panel-timer",
      role: "tabpanel",
      "aria-labelledby": "zoar-clock-tab-timer",
      hidden: "",
    });
    this.#panels.set("timer", panel);

    const readoutBox = el(doc, "div", "zoar-clock-readout-box");
    this.#timerDisplay = el(doc, "div", "zoar-clock-countdown-large", {
      id: "zoar-clock-timer-display",
      "aria-live": "off",
    });
    this.#timerStatus = el(doc, "div", "zoar-clock-status-caption", {
      id: "zoar-clock-timer-status",
    });
    readoutBox.append(this.#timerDisplay, this.#timerStatus);
    panel.append(readoutBox);

    // Quick presets
    const presets = el(doc, "div", "zoar-clock-presets");
    for (const [label, mins] of [
      ["5m", 5],
      ["10m", 10],
      ["15m", 15],
      ["30m", 30],
    ]) {
      const b = el(doc, "button", "zoar-clock-chip", {
        type: "button",
        "data-preset-min": String(mins),
      });
      b.textContent = label;
      b.addEventListener(
        "click",
        () => {
          this.#timerInputsDirty = false;
          this.#service.setTimerDuration(mins * 60 * 1000);
          this.#syncTimerInputsFromMs(mins * 60 * 1000);
        },
        { signal }
      );
      presets.append(b);
    }
    panel.append(presets);

    // Custom H / M / S inputs (shown when idle/completed)
    this.#timerCustomRow = el(doc, "div", "zoar-clock-form-row zoar-clock-timer-inputs");
    const makeNum = (id, labelTxt, max, defVal) => {
      const wrap = el(doc, "label", "zoar-clock-field");
      const sp = el(doc, "span", "zoar-clock-field-label");
      sp.textContent = labelTxt;
      const inp = el(doc, "input", "zoar-clock-input zoar-clock-num", {
        id,
        type: "number",
        min: "0",
        max: String(max),
        value: String(defVal),
      });
      inp.addEventListener(
        "input",
        () => {
          this.#timerInputsDirty = true;
        },
        { signal }
      );
      inp.addEventListener("change", () => this.#applyTimerInputs(), { signal });
      wrap.append(sp, inp);
      return { wrap, inp };
    };
    const h = makeNum("zoar-clock-timer-h", "Hours", 23, 0);
    const m = makeNum("zoar-clock-timer-m", "Minutes", 59, 10);
    const s = makeNum("zoar-clock-timer-s", "Seconds", 59, 0);
    this.#timerHrsInput = h.inp;
    this.#timerMinInput = m.inp;
    this.#timerSecInput = s.inp;
    this.#timerCustomRow.append(h.wrap, m.wrap, s.wrap);
    panel.append(this.#timerCustomRow);

    // Actions
    const actions = el(doc, "div", "zoar-clock-actions-row");
    this.#timerPrimaryBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-primary", {
      id: "zoar-clock-timer-primary",
      type: "button",
    });
    this.#timerPrimaryBtn.addEventListener(
      "click",
      () => {
        const st = this.#service.getSnapshot().timer.status;
        if (st === "running") {
          this.#service.pauseTimer();
        } else if (st === "paused") {
          this.#service.resumeTimer();
        } else {
          this.#timerInputsDirty = false;
          const ms = this.#readTimerInputsMs();
          this.#service.startTimer(ms);
        }
      },
      { signal }
    );

    this.#timerResetBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-ghost", {
      id: "zoar-clock-timer-reset",
      type: "button",
    });
    this.#timerResetBtn.textContent = "Reset";
    this.#timerResetBtn.addEventListener("click", () => this.#service.resetTimer(), {
      signal,
    });

    this.#timerCancelBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-ghost", {
      id: "zoar-clock-timer-cancel",
      type: "button",
    });
    this.#timerCancelBtn.textContent = "Cancel";
    this.#timerCancelBtn.addEventListener("click", () => this.#service.cancelTimer(), {
      signal,
    });

    actions.append(this.#timerPrimaryBtn, this.#timerResetBtn, this.#timerCancelBtn);
    panel.append(actions);

    root.append(panel);
  }

  #readTimerInputsMs() {
    const h = Math.max(0, Math.min(23, Math.floor(Number(this.#timerHrsInput.value) || 0)));
    const m = Math.max(0, Math.min(59, Math.floor(Number(this.#timerMinInput.value) || 0)));
    const s = Math.max(0, Math.min(59, Math.floor(Number(this.#timerSecInput.value) || 0)));
    const total = (h * 3600 + m * 60 + s) * 1000;
    return Math.max(10_000, total);
  }

  #applyTimerInputs() {
    this.#timerInputsDirty = false;
    const ms = this.#readTimerInputsMs();
    this.#service.setTimerDuration(ms);
  }

  #syncTimerInputsFromMs(ms) {
    const secTotal = Math.max(0, Math.round(ms / 1000));
    this.#timerHrsInput.value = String(Math.floor(secTotal / 3600));
    this.#timerMinInput.value = String(Math.floor((secTotal % 3600) / 60));
    this.#timerSecInput.value = String(secTotal % 60);
  }

  #buildPomodoroPanel(root, signal) {
    const doc = this.#doc;
    const panel = el(doc, "div", "zoar-clock-panel", {
      id: "zoar-clock-panel-pomodoro",
      role: "tabpanel",
      "aria-labelledby": "zoar-clock-tab-pomodoro",
      hidden: "",
    });
    this.#panels.set("pomodoro", panel);

    const metaRow = el(doc, "div", "zoar-clock-pomo-meta");
    this.#pomoPhaseBadge = el(doc, "span", "zoar-clock-phase-badge", {
      id: "zoar-clock-pomo-phase",
    });
    this.#pomoCyclesEl = el(doc, "span", "zoar-clock-cycles", {
      id: "zoar-clock-pomo-cycles",
    });
    metaRow.append(this.#pomoPhaseBadge, this.#pomoCyclesEl);
    panel.append(metaRow);

    const readoutBox = el(doc, "div", "zoar-clock-readout-box");
    this.#pomoDisplay = el(doc, "div", "zoar-clock-countdown-large", {
      id: "zoar-clock-pomo-display",
      "aria-live": "off",
    });
    this.#pomoStatus = el(doc, "div", "zoar-clock-status-caption", {
      id: "zoar-clock-pomo-status",
    });
    readoutBox.append(this.#pomoDisplay, this.#pomoStatus);
    panel.append(readoutBox);

    const actions = el(doc, "div", "zoar-clock-actions-row");
    this.#pomoPrimaryBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-primary", {
      id: "zoar-clock-pomo-primary",
      type: "button",
    });
    this.#pomoPrimaryBtn.addEventListener(
      "click",
      () => {
        const st = this.#service.getSnapshot().pomodoro.status;
        if (st === "running") {
          this.#service.pausePomodoro();
        } else if (st === "paused") {
          this.#service.resumePomodoro();
        } else {
          this.#service.startPomodoro();
        }
      },
      { signal }
    );

    this.#pomoSkipBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-ghost", {
      id: "zoar-clock-pomo-skip",
      type: "button",
    });
    this.#pomoSkipBtn.textContent = "Skip";
    this.#pomoSkipBtn.addEventListener(
      "click",
      () => this.#service.skipPomodoroPhase(),
      { signal }
    );

    this.#pomoStopBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-ghost", {
      id: "zoar-clock-pomo-stop",
      type: "button",
    });
    this.#pomoStopBtn.textContent = "Stop";
    this.#pomoStopBtn.addEventListener(
      "click",
      () => this.#service.stopPomodoro(),
      { signal }
    );

    actions.append(this.#pomoPrimaryBtn, this.#pomoSkipBtn, this.#pomoStopBtn);
    panel.append(actions);

    // Collapsible Pomodoro settings
    const details = el(doc, "details", "zoar-clock-details", {
      id: "zoar-clock-pomo-settings",
    });
    const summary = el(doc, "summary", "zoar-clock-details-summary");
    summary.textContent = "Session lengths & cycles";
    details.append(summary);

    const grid = el(doc, "div", "zoar-clock-pomo-grid");
    const makeCfg = (id, labelTxt, min, max) => {
      const wrap = el(doc, "label", "zoar-clock-field");
      const sp = el(doc, "span", "zoar-clock-field-label");
      sp.textContent = labelTxt;
      const inp = el(doc, "input", "zoar-clock-input zoar-clock-num", {
        id,
        type: "number",
        min: String(min),
        max: String(max),
      });
      inp.addEventListener(
        "input",
        () => {
          this.#pomoConfigDirty = true;
        },
        { signal }
      );
      wrap.append(sp, inp);
      return { wrap, inp };
    };
    const f = makeCfg("zoar-clock-pomo-focus-min", "Focus (min)", 1, 120);
    const sb = makeCfg("zoar-clock-pomo-short-min", "Short break", 1, 60);
    const lb = makeCfg("zoar-clock-pomo-long-min", "Long break", 1, 90);
    const cy = makeCfg("zoar-clock-pomo-cycles-count", "Cycles", 1, 12);
    this.#pomoFocusInput = f.inp;
    this.#pomoShortInput = sb.inp;
    this.#pomoLongInput = lb.inp;
    this.#pomoCyclesInput = cy.inp;
    grid.append(f.wrap, sb.wrap, lb.wrap, cy.wrap);

    const applyBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-ghost zoar-clock-btn-sm", {
      id: "zoar-clock-pomo-apply",
      type: "button",
    });
    applyBtn.textContent = "Save lengths";
    applyBtn.addEventListener(
      "click",
      () => {
        this.#pomoConfigDirty = false;
        this.#service.configurePomodoro({
          focusMin: Number(this.#pomoFocusInput.value),
          shortBreakMin: Number(this.#pomoShortInput.value),
          longBreakMin: Number(this.#pomoLongInput.value),
          cyclesBeforeLongBreak: Number(this.#pomoCyclesInput.value),
        });
      },
      { signal }
    );

    details.append(grid, applyBtn);
    panel.append(details);
    root.append(panel);
  }

  setMode(modeId) {
    if (this.#isPrivate || !this.#panels.has(modeId)) {
      return;
    }
    this.#activeMode = modeId;
    for (const [id, btn] of this.#tabButtons.entries()) {
      const selected = id === modeId;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.tabIndex = selected ? 0 : -1;
    }
    for (const [id, panel] of this.#panels.entries()) {
      panel.hidden = id !== modeId;
    }
  }

  position(anchorBtn) {
    if (!this.#root || !anchorBtn?.isConnected) {
      return;
    }
    const win = this.#window;
    const rect = anchorBtn.getBoundingClientRect();
    const vw = win.innerWidth || 1280;
    const width = Math.min(340, Math.max(268, vw - 24));
    const preferredLeft = rect.left + rect.width / 2 - width / 2;
    const clampedLeft = Math.max(12, Math.min(vw - width - 12, preferredLeft));
    const top = Math.max(48, Math.round(rect.bottom + 8));

    this.#root.style.setProperty("--zoar-clock-popup-width", `${width}px`);
    this.#root.style.setProperty("--zoar-clock-popup-left", `${Math.round(clampedLeft)}px`);
    this.#root.style.setProperty("--zoar-clock-popup-top", `${top}px`);
  }

  render(snapshot) {
    if (!this.#root || !snapshot) {
      return;
    }
    this.#lastSnapshot = snapshot;
    this.#timeEl.textContent = snapshot.clockSecondsText || snapshot.clockText;
    this.#dateEl.textContent = snapshot.dateText || "";

    if (this.#isPrivate) {
      return;
    }

    if (this.#soundBtn) {
      const enabled = snapshot.soundEnabled !== false;
      this.#soundBtn.textContent = enabled ? "Sound" : "Muted";
      this.#soundBtn.setAttribute("aria-pressed", enabled ? "true" : "false");
      this.#soundBtn.setAttribute(
        "aria-label",
        enabled
          ? "Focus Clock sounds on — click to mute"
          : "Focus Clock sounds muted — click to unmute"
      );
      this.#soundBtn.title = enabled
        ? "Focus Clock sounds on"
        : "Focus Clock sounds muted";
    }
    if (this.#formatBtn) {
      this.#formatBtn.textContent = snapshot.use24Hour ? "24h" : "12h";
    }

    this.#renderRingingBanner(snapshot);
    this.#renderAlarms(snapshot);
    this.#renderTimer(snapshot);
    this.#renderPomodoro(snapshot);
  }

  #renderRingingBanner(snapshot) {
    if (!this.#ringingBanner) {
      return;
    }
    const ringing = snapshot.ringingAlarm ?? null;
    const nextKey = ringing
      ? `${ringing.eventKey}|${ringing.title}|${ringing.body}`
      : "";
    if (nextKey === this.#lastRingingKey) {
      return;
    }
    this.#lastRingingKey = nextKey;
    if (!ringing) {
      this.#ringingBanner.hidden = true;
      this.#ringingBanner.replaceChildren();
      return;
    }
    const doc = this.#doc;
    this.#ringingBanner.hidden = false;
    this.#ringingBanner.replaceChildren();

    const copy = el(doc, "div", "zoar-clock-ringing-copy");
    const title = el(doc, "strong", "zoar-clock-ringing-title");
    title.textContent = ringing.title || "Alarm ringing";
    const meta = el(doc, "span", "zoar-clock-ringing-meta");
    meta.textContent = ringing.body || "Ringing now";
    copy.append(title, meta);

    const stopBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-primary zoar-clock-btn-sm", {
      id: "zoar-clock-alarm-stop",
      type: "button",
    });
    stopBtn.textContent = "Stop alarm";
    stopBtn.addEventListener("click", () => {
      this.#service.stopRingingAlarm(ringing.eventKey);
    });

    this.#ringingBanner.append(copy, stopBtn);
  }

  #renderAlarms(snapshot) {
    const doc = this.#doc;
    // Missed alarms banner (only rebuild when missed alarm data or 24h format changes)
    const missedKey = snapshot.missedAlarms.length
      ? `${snapshot.use24Hour}|${snapshot.missedAlarms.length}|${snapshot.missedAlarms[0].alarmId}|${snapshot.missedAlarms[0].scheduledAt}`
      : "";
    if (missedKey !== this.#lastMissedKey) {
      this.#lastMissedKey = missedKey;
      if (snapshot.missedAlarms.length) {
        this.#missedBox.hidden = false;
        this.#missedBox.replaceChildren();
        const text = el(doc, "span", "zoar-clock-missed-text");
        const first = snapshot.missedAlarms[0];
        const tStr = formatAlarmTime(first.hour, first.minute, {
          use24Hour: snapshot.use24Hour,
        });
        text.textContent =
          snapshot.missedAlarms.length === 1
            ? `Missed alarm: ${first.label || tStr} (${tStr})`
            : `Missed ${snapshot.missedAlarms.length} alarms (latest ${tStr})`;
        const dismissBtn = el(doc, "button", "zoar-clock-btn zoar-clock-btn-ghost zoar-clock-btn-sm", {
          id: "zoar-clock-missed-dismiss",
          type: "button",
        });
        dismissBtn.textContent = "Dismiss";
        dismissBtn.addEventListener("click", () => this.#service.dismissMissedAlarms());
        this.#missedBox.append(text, dismissBtn);
      } else {
        this.#missedBox.hidden = true;
        this.#missedBox.replaceChildren();
      }
    }

    // Alarm list (only rebuild when alarm list or 24h format changes — never tear down
    // buttons/switches during 1-second clock ticks so focus and clicks stay stable!)
    const alarmListKey =
      `${snapshot.use24Hour}|` +
      snapshot.alarms
        .map(
          a =>
            `${a.id}:${a.hour}:${a.minute}:${a.enabled ? 1 : 0}:${a.schedule}:${(a.days || []).join(",")}:${a.label}`
        )
        .join(";");
    if (alarmListKey === this.#lastAlarmListKey) {
      return;
    }
    this.#lastAlarmListKey = alarmListKey;

    this.#alarmList.replaceChildren();
    this.#alarmEmpty.hidden = snapshot.alarms.length > 0;
    for (const alarm of snapshot.alarms) {
      const li = el(doc, "li", "zoar-clock-alarm-item", {
        "data-alarm-id": alarm.id,
      });
      if (!alarm.enabled) {
        li.classList.add("is-disabled");
      }

      const info = el(doc, "div", "zoar-clock-alarm-info");
      const timeStr = el(doc, "span", "zoar-clock-alarm-time");
      timeStr.textContent = formatAlarmTime(alarm.hour, alarm.minute, {
        use24Hour: snapshot.use24Hour,
      });
      const meta = el(doc, "span", "zoar-clock-alarm-meta");
      meta.textContent = alarm.label
        ? `${alarm.label} · ${scheduleSummary(alarm)}`
        : scheduleSummary(alarm);
      info.append(timeStr, meta);

      const controls = el(doc, "div", "zoar-clock-alarm-controls");
      const toggle = el(doc, "input", "zoar-clock-switch", {
        type: "checkbox",
        "aria-label": `Enable alarm ${alarm.label || timeStr.textContent}`,
      });
      toggle.checked = alarm.enabled;
      toggle.addEventListener("change", () =>
        this.#service.toggleAlarm(alarm.id, toggle.checked)
      );

      const editBtn = el(doc, "button", "zoar-clock-mini-btn", {
        type: "button",
        "aria-label": `Edit alarm ${alarm.label || timeStr.textContent}`,
      });
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => this.#openAlarmForm(alarm));

      const delBtn = el(doc, "button", "zoar-clock-mini-btn zoar-clock-mini-danger", {
        type: "button",
        "aria-label": `Delete alarm ${alarm.label || timeStr.textContent}`,
      });
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", () => {
        if (this.#editingAlarmId === alarm.id) {
          this.#closeAlarmForm();
        }
        this.#service.deleteAlarm(alarm.id);
      });

      controls.append(toggle, editBtn, delBtn);
      li.append(info, controls);
      this.#alarmList.append(li);
    }
  }

  #renderTimer(snapshot) {
    const t = snapshot.timer;
    this.#timerDisplay.textContent = formatCountdown(t.remainingMs);
    const active = t.status === "running" || t.status === "paused";
    this.#timerCustomRow.hidden = active;
    if (
      !active &&
      !this.#timerInputsDirty &&
      !this.#timerCustomRow.contains(this.#doc.activeElement) &&
      t.durationMs !== this.#lastTimerDurationMs
    ) {
      this.#lastTimerDurationMs = t.durationMs;
      this.#syncTimerInputsFromMs(t.durationMs);
    }
    this.#timerStatus.textContent =
      t.status === "running"
        ? "Running — continues if you close this popup"
        : t.status === "paused"
          ? "Paused"
          : t.status === "completed"
            ? "Completed"
            : "Ready";
    this.#timerPrimaryBtn.textContent =
      t.status === "running" ? "Pause" : t.status === "paused" ? "Resume" : "Start";
    this.#timerResetBtn.disabled = t.status === "idle";
    this.#timerCancelBtn.disabled = !active;
  }

  #renderPomodoro(snapshot) {
    const p = snapshot.pomodoro;
    this.#pomoPhaseBadge.textContent = phaseDisplayName(p.phase);
    this.#pomoPhaseBadge.dataset.phase = p.phase;
    const totalCycles = p.config.cyclesBeforeLongBreak;
    const currentCycle = (p.completedFocusCycles % totalCycles) + (p.phase === "focus" ? 1 : 0);
    this.#pomoCyclesEl.textContent = `Cycle ${Math.min(totalCycles, Math.max(1, currentCycle))} / ${totalCycles} · ${p.completedFocusCycles} done`;
    this.#pomoDisplay.textContent = formatCountdown(p.remainingMs);
    this.#pomoStatus.textContent =
      p.status === "running"
        ? "In progress"
        : p.status === "paused"
          ? "Paused"
          : "Ready to focus";
    this.#pomoPrimaryBtn.textContent =
      p.status === "running" ? "Pause" : p.status === "paused" ? "Resume" : "Start";
    this.#pomoStopBtn.disabled = p.status === "idle" && p.completedFocusCycles === 0 && p.phase === "focus";

    // Sync config inputs ONLY when persisted config changed and user has no unsaved edits
    const pomoConfigKey = `${p.config.focusMin}|${p.config.shortBreakMin}|${p.config.longBreakMin}|${p.config.cyclesBeforeLongBreak}`;
    const cfgContainer = this.#doc.getElementById("zoar-clock-pomo-settings");
    if (
      pomoConfigKey !== this.#lastPomoConfigKey &&
      !this.#pomoConfigDirty &&
      !cfgContainer?.contains(this.#doc.activeElement)
    ) {
      this.#lastPomoConfigKey = pomoConfigKey;
      this.#pomoFocusInput.value = String(p.config.focusMin);
      this.#pomoShortInput.value = String(p.config.shortBreakMin);
      this.#pomoLongInput.value = String(p.config.longBreakMin);
      this.#pomoCyclesInput.value = String(p.config.cyclesBeforeLongBreak);
    }
  }

  destroy() {
    this.#lifetime?.abort();
    this.#lifetime = null;
    this.#root?.remove();
    this.#root = null;
    this.#tabButtons.clear();
    this.#panels.clear();
    this.#alarmFormVisible = false;
    this.#editingAlarmId = null;
  }
}
