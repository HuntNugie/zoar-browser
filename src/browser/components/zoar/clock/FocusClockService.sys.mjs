/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Authoritative profile-scoped Native Focus Clock Service (M5-06).
 *
 * Architecture & performance invariants:
 * - ONE authoritative scheduler per eligible normal profile (attached to ZoarProfile).
 * - Zero per-tab or redundant per-window timer instances.
 * - Event-driven scheduling: schedules a single wakeup timer for the nearest due
 *   Alarm / Timer / Pomodoro event (clamped to <= 60s chunks for drift resilience).
 * - Idle clock displays refresh strictly on minute boundaries; active countdown
 *   visuals refresh at 1-second boundaries ONLY while a countdown is running (or
 *   a popup is open) AND at least one subscribed normal window is visible.
 * - Observes `wake_notification`, `default-timezone-changed`, and `profile-before-change`.
 * - Atomic bounded persistence to `<profileDir>/zoar-focus-clock.json` (`0o600`).
 * - Single-delivery deduplicated notifications across multiple windows via native
 *   `nsIAlertsService` (best-effort) + targeted in-chrome notification to ONLY the
 *   most recently active non-private Zoar window.
 * - Strictly isolated from Private Browsing windows (never subscribed, never notified).
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import {
  FocusClockAudio,
  ALARM_MAX_DURATION_MS,
} from "moz-src:///browser/components/zoar/clock/FocusClockAudio.sys.mjs";
import {
  FocusClockModel,
  formatAlarmTime,
  msUntilNextMinute,
  msUntilNextSecond,
} from "moz-src:///browser/components/zoar/clock/FocusClockModel.sys.mjs";
import {
  ZOAR_PREFS,
  setBoolPrefSafe,
} from "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const FOCUS_CLOCK_STORAGE_FILE = "zoar-focus-clock.json";
const MAX_EVENT_SLICE_MS = 60_000;
const SAVE_DEBOUNCE_MS = 250;
const MAX_DEDUP_KEYS = 128;

const OBSERVER_TOPICS = [
  "wake_notification",
  "default-timezone-changed",
];
const CLOCK_PREF_BRANCH = "zoar.clock.";

function safeDefaultStoragePath() {
  try {
    const dir = PathUtils.profileDir;
    return dir ? PathUtils.join(dir, FOCUS_CLOCK_STORAGE_FILE) : null;
  } catch {
    return null;
  }
}

export class FocusClockService {
  #model;
  #storagePath;
  #nowWall;
  #nowMono;
  #notifier;
  #observers;
  #prefs;
  #audio;
  #prefObserver = null;
  #subscribers = new Map(); // id -> { onState, onNotify, getWindow, isVisible, isPopupOpen }
  #subSeq = 0;
  #deliveredKeys = new Set();

  #eventTimer = null;
  #visualTimer = null;
  #saveTimer = null;
  #dirty = false;
  #initialized = false;
  #readyPromise = null;
  #shutdown = false;

  constructor({
    storagePath = undefined,
    nowWall = () => Date.now(),
    nowMono = () => ChromeUtils.now(),
    notifier = null,
    observers = Services.obs,
    prefs = Services.prefs,
    audioPlayer = null,
    alarmMaxDurationMs = ALARM_MAX_DURATION_MS,
  } = {}) {
    this.#nowWall = nowWall;
    this.#nowMono = nowMono;
    this.#storagePath =
      storagePath === undefined ? safeDefaultStoragePath() : storagePath;
    this.#notifier = notifier;
    this.#observers = observers;
    this.#prefs = prefs;
    this.#model = new FocusClockModel({ nowWall, nowMono });
    this.#audio =
      audioPlayer ??
      new FocusClockAudio({
        prefs,
        alarmMaxDurationMs,
        getHostWindow: () => this.#selectSingleNotificationTarget()?.getWindow() ?? null,
        onRingingChanged: () => {
          if (!this.#shutdown) {
            this.#emitState();
          }
        },
      });
  }

  get readyPromise() {
    return this.#readyPromise ?? Promise.resolve();
  }

  get isShutdown() {
    return this.#shutdown;
  }

  get subscriberCount() {
    return this.#subscribers.size;
  }

  start() {
    if (this.#initialized || this.#shutdown) {
      return this.readyPromise;
    }
    this.#initialized = true;
    for (const topic of OBSERVER_TOPICS) {
      try {
        this.#observers?.addObserver(this, topic);
      } catch {
        // Ignore in minimal test harnesses.
      }
    }
    try {
      this.#prefObserver = {
        observe: () => {
          if (this.#shutdown) {
            return;
          }
          this.#audio.syncSoundPreferences?.();
          this.#emitState();
        },
      };
      this.#prefs?.addObserver(CLOCK_PREF_BRANCH, this.#prefObserver);
    } catch {
      this.#prefObserver = null;
    }
    this.#readyPromise = this.#loadFromDisk().finally(() => {
      if (!this.#shutdown) {
        this.#reschedule();
        this.#emitState();
      }
    });
    return this.#readyPromise;
  }

  async #loadFromDisk() {
    if (!this.#storagePath) {
      return;
    }
    try {
      const exists = await IOUtils.exists(this.#storagePath);
      if (!exists) {
        return;
      }
      const data = await IOUtils.readJSON(this.#storagePath);
      if (this.#shutdown) {
        return;
      }
      const events = this.#model.loadJSON(data);
      if (events.length) {
        this.#deliverEvents(events);
        this.#markDirty();
      } else if (this.#model.getSnapshot().missedAlarms.length) {
        this.#markDirty();
      }
    } catch (err) {
      console.warn("Zoar Focus Clock could not load persisted state", err);
    }
  }

  #markDirty() {
    if (this.#shutdown || !this.#storagePath) {
      return;
    }
    this.#dirty = true;
    if (this.#saveTimer !== null) {
      clearTimeout(this.#saveTimer);
    }
    this.#saveTimer = setTimeout(() => {
      this.#saveTimer = null;
      void this.flushPersistence();
    }, SAVE_DEBOUNCE_MS);
  }

  async flushPersistence() {
    if (!this.#dirty || !this.#storagePath) {
      return;
    }
    this.#dirty = false;
    if (this.#saveTimer !== null) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
    try {
      await IOUtils.writeJSON(this.#storagePath, this.#model.toJSON(), {
        tmpPath: `${this.#storagePath}.tmp`,
      });
      try {
        await IOUtils.setPermissions(this.#storagePath, 0o600);
      } catch {
        // Ignore on platforms where POSIX chmod is unsupported.
      }
    } catch (err) {
      console.warn("Zoar Focus Clock could not save state", err);
    }
  }

  // -------------------------------------------------------------------------
  // Window Subscription (Normal Non-Private Windows Only)
  // -------------------------------------------------------------------------

  subscribe({
    onState,
    onNotify = null,
    getWindow = () => null,
    isVisible = () => true,
    isPopupOpen = () => false,
  }) {
    if (this.#shutdown) {
      return () => {};
    }
    const win = getWindow();
    if (win?.docShell && lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      throw new Error("FocusClockService MUST NOT subscribe Private Browsing windows.");
    }
    if (!this.#initialized) {
      this.start();
    }
    const id = ++this.#subSeq;
    this.#subscribers.set(id, {
      onState,
      onNotify,
      getWindow,
      isVisible,
      isPopupOpen,
    });
    this.#rescheduleVisualTick();
    try {
      onState(this.getSnapshot());
    } catch {
      // Ignore subscriber render errors.
    }
    return () => {
      this.#subscribers.delete(id);
      this.#rescheduleVisualTick();
    };
  }

  notifyVisibilityChanged() {
    if (!this.#shutdown) {
      this.#rescheduleVisualTick();
      if (this.#hasVisibleSubscriber()) {
        this.#emitState();
      }
    }
  }

  #hasVisibleSubscriber() {
    for (const sub of this.#subscribers.values()) {
      try {
        if (sub.isVisible()) {
          return true;
        }
      } catch {
        // Ignore.
      }
    }
    return false;
  }

  #hasOpenPopup() {
    for (const sub of this.#subscribers.values()) {
      try {
        if (sub.isVisible() && sub.isPopupOpen()) {
          return true;
        }
      } catch {
        // Ignore.
      }
    }
    return false;
  }

  #emitState() {
    if (this.#shutdown || !this.#subscribers.size) {
      return;
    }
    const snap = this.getSnapshot();
    for (const sub of [...this.#subscribers.values()]) {
      try {
        if (sub.isVisible()) {
          sub.onState(snap);
        }
      } catch {
        // Isolate individual subscriber failures.
      }
    }
  }

  // -------------------------------------------------------------------------
  // Event-Driven Scheduler (Single Profile Timer + Visibility-Aware Visual Tick)
  // -------------------------------------------------------------------------

  #reschedule() {
    this.#rescheduleEventTimer();
    this.#rescheduleVisualTick();
  }

  #rescheduleEventTimer() {
    if (this.#eventTimer !== null) {
      clearTimeout(this.#eventTimer);
      this.#eventTimer = null;
    }
    if (this.#shutdown) {
      return;
    }
    const delay = this.#model.getNextEventDelayMs();
    if (delay === null) {
      return;
    }
    // Clamp wakeups to <= 60s so wall-clock jumps are detected promptly without polling.
    const waitMs = Math.min(delay, MAX_EVENT_SLICE_MS);
    this.#eventTimer = setTimeout(() => {
      this.#eventTimer = null;
      this.tickNow();
    }, waitMs);
  }

  #rescheduleVisualTick() {
    if (this.#visualTimer !== null) {
      clearTimeout(this.#visualTimer);
      this.#visualTimer = null;
    }
    if (this.#shutdown || !this.#subscribers.size || !this.#hasVisibleSubscriber()) {
      return;
    }
    const nowWall = this.#nowWall();
    const needsSecondPrecision =
      this.#model.hasRunningCountdown() || this.#hasOpenPopup();
    const waitMs = needsSecondPrecision
      ? msUntilNextSecond(nowWall)
      : msUntilNextMinute(nowWall);
    this.#visualTimer = setTimeout(() => {
      this.#visualTimer = null;
      this.tickNow();
    }, waitMs);
  }

  tickNow(opts = {}) {
    if (this.#shutdown) {
      return [];
    }
    const events = this.#model.reconcile(opts);
    if (events.length) {
      this.#deliverEvents(events);
      this.#markDirty();
    }
    this.#reschedule();
    this.#emitState();
    return events;
  }

  observe(_subject, topic) {
    if (this.#shutdown) {
      return;
    }
    if (topic === "wake_notification") {
      this.tickNow({ fromWake: true });
    } else if (topic === "default-timezone-changed") {
      this.tickNow({ fromTimezoneChange: true });
    }
  }

  // -------------------------------------------------------------------------
  // Single-Delivery Deduplicated Notifications (Zero Multi-Window Duplicates)
  // -------------------------------------------------------------------------

  #deliverEvents(events) {
    for (const ev of events) {
      if (this.#deliveredKeys.has(ev.eventKey)) {
        continue;
      }
      this.#deliveredKeys.add(ev.eventKey);
      if (this.#deliveredKeys.size > MAX_DEDUP_KEYS) {
        const oldest = this.#deliveredKeys.values().next().value;
        this.#deliveredKeys.delete(oldest);
      }

      const payload = this.#formatNotification(ev);

      // 0. Authoritative single-instance audio playback (zero multi-window duplicates).
      if (ev.kind === "alarm") {
        this.#audio.playAlarm(payload);
      } else if (ev.kind === "timer") {
        this.#audio.playCue("timer", payload.eventKey);
      } else if (ev.kind === "pomodoro") {
        this.#audio.playCue("pomodoro", payload.eventKey);
      }

      // 1. Custom test hook or native OS AlertsService (deduplicated by alert name).
      if (this.#notifier) {
        try {
          this.#notifier(payload);
        } catch {
          // Ignore.
        }
      } else {
        try {
          const alerts = Cc["@mozilla.org/alerts-service;1"]?.getService(
            Ci.nsIAlertsService
          );
          const isAlarm = ev.kind === "alarm";
          const alertObserver = isAlarm
            ? {
                observe: (_subject, topic) => {
                  if (
                    topic === "alertclickcallback" ||
                    topic === "alertfinished"
                  ) {
                    this.stopRingingAlarm(payload.eventKey);
                  }
                },
              }
            : null;
          alerts?.showAlertNotification(
            "chrome://branding/content/zoar-hidden-path-color.svg",
            payload.title,
            payload.body,
            isAlarm,
            "",
            alertObserver,
            `zoar-focus-clock-${payload.eventKey}`
          );
        } catch {
          // Headless / D-Bus-absent hosts fall back gracefully to in-chrome toast.
        }
      }

      // 2. Deliver in-chrome non-blocking toast to ONLY ONE active non-private window.
      const targetSub = this.#selectSingleNotificationTarget();
      if (targetSub?.onNotify) {
        try {
          targetSub.onNotify(payload);
        } catch {
          // Ignore.
        }
      }
    }
  }

  #selectSingleNotificationTarget() {
    const subs = [...this.#subscribers.values()].filter(s => typeof s.onNotify === "function");
    if (!subs.length) {
      return null;
    }
    try {
      const topWin = Services.wm.getMostRecentBrowserWindow();
      if (
        topWin &&
        !topWin.closed &&
        !(topWin.docShell && lazy.PrivateBrowsingUtils.isWindowPrivate(topWin))
      ) {
        const match = subs.find(s => s.getWindow() === topWin);
        if (match) {
          return match;
        }
      }
    } catch {
      // Services.wm may be unavailable in xpcshell.
    }
    const visible = subs.find(s => {
      try {
        return s.isVisible();
      } catch {
        return false;
      }
    });
    return visible ?? subs[0];
  }

  #formatNotification(ev) {
    if (ev.kind === "alarm") {
      const timeStr = formatAlarmTime(ev.hour, ev.minute, {
        use24Hour: this.#model.use24Hour,
      });
      return Object.freeze({
        ...ev,
        title: ev.label ? `Alarm — ${ev.label}` : "Alarm",
        body: `${timeStr} · Zoar Focus Clock`,
      });
    }
    if (ev.kind === "timer") {
      return Object.freeze({
        ...ev,
        title: "Timer complete",
        body: "Your Focus Clock countdown has finished.",
      });
    }
    const phaseLabel =
      ev.completedPhase === "focus"
        ? "Focus session complete"
        : ev.completedPhase === "longBreak"
          ? "Long break complete"
          : "Short break complete";
    const nextHint =
      ev.nextPhase === "focus"
        ? "Ready for your next focus session."
        : ev.nextPhase === "longBreak"
          ? "Time for a long break."
          : "Time for a short break.";
    return Object.freeze({
      ...ev,
      title: phaseLabel,
      body: nextHint,
    });
  }

  // -------------------------------------------------------------------------
  // Public Commands
  // -------------------------------------------------------------------------

  getSnapshot() {
    const base = this.#model.getSnapshot();
    const audioState = this.#audio.getState?.() ?? {
      soundEnabled: true,
      ringingAlarm: null,
    };
    return Object.freeze({
      ...base,
      soundEnabled: Boolean(audioState.soundEnabled),
      ringingAlarm: audioState.ringingAlarm ?? null,
    });
  }

  isSoundEnabled(kind = null) {
    return this.#audio.isSoundEnabled?.(kind) ?? true;
  }

  setSoundEnabled(enabled) {
    const res = setBoolPrefSafe(
      ZOAR_PREFS.CLOCK_SOUND,
      Boolean(enabled),
      this.#prefs
    );
    this.#audio.syncSoundPreferences?.();
    this.#emitState();
    return res;
  }

  stopRingingAlarm(eventKey = null) {
    const stopped = this.#audio.stopAlarm?.(eventKey) ?? false;
    if (stopped) {
      this.#emitState();
    }
    return stopped;
  }

  getAudioState() {
    return this.#audio.getState?.() ?? null;
  }

  setUse24Hour(flag) {
    this.#model.setUse24Hour(flag);
    this.#markDirty();
    this.#emitState();
    return this.getSnapshot();
  }

  createAlarm(opts) {
    const res = this.#model.createAlarm(opts);
    if (res.ok) {
      this.#markDirty();
      this.#reschedule();
      this.#emitState();
    }
    return res;
  }

  updateAlarm(id, patch) {
    const res = this.#model.updateAlarm(id, patch);
    if (res.ok) {
      this.#markDirty();
      this.#reschedule();
      this.#emitState();
    }
    return res;
  }

  toggleAlarm(id, enabled) {
    const res = this.#model.toggleAlarm(id, enabled);
    if (res.ok) {
      if (
        !res.alarm.enabled &&
        this.#audio.ringingAlarm?.alarmId === id
      ) {
        this.#audio.stopAlarm();
      }
      this.#markDirty();
      this.#reschedule();
      this.#emitState();
    }
    return res;
  }

  deleteAlarm(id) {
    const res = this.#model.deleteAlarm(id);
    if (res.ok) {
      if (this.#audio.ringingAlarm?.alarmId === id) {
        this.#audio.stopAlarm();
      }
      this.#markDirty();
      this.#reschedule();
      this.#emitState();
    }
    return res;
  }

  dismissMissedAlarms(alarmId = null) {
    this.#model.dismissMissedAlarms(alarmId);
    this.#markDirty();
    this.#emitState();
  }

  setTimerDuration(durationMs) {
    const res = this.#model.setTimerDuration(durationMs);
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  startTimer(durationMs = undefined) {
    const res = this.#model.startTimer(durationMs);
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  pauseTimer() {
    const res = this.#model.pauseTimer();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  resumeTimer() {
    const res = this.#model.resumeTimer();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  resetTimer() {
    const res = this.#model.resetTimer();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  cancelTimer() {
    const res = this.#model.cancelTimer();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  configurePomodoro(partial) {
    const res = this.#model.configurePomodoro(partial);
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  startPomodoro() {
    const res = this.#model.startPomodoro();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  pausePomodoro() {
    const res = this.#model.pausePomodoro();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  resumePomodoro() {
    const res = this.#model.resumePomodoro();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  skipPomodoroPhase() {
    const res = this.#model.skipPomodoroPhase();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  stopPomodoro() {
    const res = this.#model.stopPomodoro();
    this.#markDirty();
    this.#reschedule();
    this.#emitState();
    return res;
  }

  shutdown() {
    if (this.#shutdown) {
      return;
    }
    this.#shutdown = true;
    if (this.#eventTimer !== null) {
      clearTimeout(this.#eventTimer);
      this.#eventTimer = null;
    }
    if (this.#visualTimer !== null) {
      clearTimeout(this.#visualTimer);
      this.#visualTimer = null;
    }
    if (this.#saveTimer !== null) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = null;
    }
    for (const topic of OBSERVER_TOPICS) {
      try {
        this.#observers?.removeObserver(this, topic);
      } catch {
        // Ignore.
      }
    }
    if (this.#prefObserver) {
      try {
        this.#prefs?.removeObserver(CLOCK_PREF_BRANCH, this.#prefObserver);
      } catch {
        // Ignore.
      }
      this.#prefObserver = null;
    }
    this.#audio.shutdown?.();
    this.#subscribers.clear();
    void this.flushPersistence();
  }
}
