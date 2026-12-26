/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Authoritative profile-scoped audio engine for Zoar Native Focus Clock (M5-06).
 *
 * Design & architecture invariants:
 * - ONE instance per eligible normal profile (owned by `FocusClockService`).
 * - Zero multi-window duplicate playback, zero extra tabs, zero network requests,
 *   zero external daemons or CLI binaries.
 * - Uses bundled local Ogg Vorbis assets (`chrome://browser/content/zoar/sounds/*.ogg`)
 *   played natively through Gecko's privileged `HTMLAudioElement` → Cubeb audio
 *   backend (PipeWire/PulseAudio on Linux, CoreAudio on macOS, WASAPI on Windows),
 *   automatically honoring OS audio sink, volume, and mute settings.
 * - Strictly isolated from Private Browsing windows (never borrows a private window).
 * - Alarm playback repeats cleanly with a bounded maximum duration (`ALARM_MAX_DURATION_MS`)
 *   and stops immediately upon user dismissal, pref mute, or browser shutdown.
 */

import { setTimeout, clearTimeout } from "resource://gre/modules/Timer.sys.mjs";
import {
  ZOAR_PREFS,
  readBoolPref,
} from "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

export const FOCUS_CLOCK_SOUNDS = Object.freeze({
  alarm: "chrome://browser/content/zoar/sounds/alarm.ogg",
  timer: "chrome://browser/content/zoar/sounds/timer-complete.ogg",
  pomodoro: "chrome://browser/content/zoar/sounds/pomodoro-transition.ogg",
});

export const ALARM_MAX_DURATION_MS = 60_000;
const CUE_SAFETY_CLEANUP_MS = 5_000;

function isSafeNonPrivateAudioHost(win) {
  if (!win || win.closed || typeof win.Audio !== "function") {
    return false;
  }
  try {
    if (win.docShell && lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      return false;
    }
  } catch {
    return false;
  }
  return true;
}

export class FocusClockAudio {
  #prefs;
  #getHostWindow;
  #createAudio;
  #alarmMaxDurationMs;
  #onRingingChanged;

  #alarmAudio = null;
  #alarmStopTimer = null;
  #ringingAlarm = null;

  #cueAudio = null;
  #cueCleanupTimer = null;

  #lastPlayRecord = null;
  #playCount = 0;
  #shutdown = false;

  constructor({
    prefs = Services.prefs,
    getHostWindow = () => null,
    createAudio = null,
    alarmMaxDurationMs = ALARM_MAX_DURATION_MS,
    onRingingChanged = null,
  } = {}) {
    this.#prefs = prefs;
    this.#getHostWindow = getHostWindow;
    this.#createAudio = createAudio;
    this.#alarmMaxDurationMs = Math.max(1_000, Number(alarmMaxDurationMs) || ALARM_MAX_DURATION_MS);
    this.#onRingingChanged = onRingingChanged;
  }

  get ringingAlarm() {
    return this.#ringingAlarm;
  }

  get isAlarmAudioPlaying() {
    return Boolean(this.#alarmAudio && !this.#alarmAudio.paused);
  }

  get isCueAudioPlaying() {
    return Boolean(this.#cueAudio && !this.#cueAudio.paused);
  }

  isSoundEnabled(kind = null) {
    if (!readBoolPref(ZOAR_PREFS.CLOCK_SOUND, true, this.#prefs)) {
      return false;
    }
    if (kind === "alarm") {
      return readBoolPref(ZOAR_PREFS.CLOCK_ALARM_SOUND, true, this.#prefs);
    }
    if (kind === "timer") {
      return readBoolPref(ZOAR_PREFS.CLOCK_TIMER_SOUND, true, this.#prefs);
    }
    if (kind === "pomodoro") {
      return readBoolPref(ZOAR_PREFS.CLOCK_POMODORO_SOUND, true, this.#prefs);
    }
    return true;
  }

  #resolveAudioHost() {
    // Prefer the process-lifetime privileged hiddenDOMWindow so closing a single
    // browser window does not cut off an active alarm while another window remains open.
    try {
      const hiddenWin = Services.appShell?.hiddenDOMWindow;
      if (isSafeNonPrivateAudioHost(hiddenWin)) {
        return hiddenWin;
      }
    } catch {
      // hiddenDOMWindow may be unavailable in xpcshell or late shutdown.
    }
    // Fallback to an active subscribed normal (non-private) browser window.
    try {
      const candidate = this.#getHostWindow?.();
      if (isSafeNonPrivateAudioHost(candidate)) {
        return candidate;
      }
    } catch {
      // Ignore.
    }
    return null;
  }

  #instantiateAudio(url, { loop = false } = {}) {
    let audio = null;
    if (typeof this.#createAudio === "function") {
      audio = this.#createAudio(url, { loop });
    } else {
      const host = this.#resolveAudioHost();
      if (!host) {
        return null;
      }
      audio = new host.Audio(url);
    }
    if (!audio) {
      return null;
    }
    audio.loop = Boolean(loop);
    audio.volume = 1.0;
    audio.preload = "auto";
    return audio;
  }

  #releaseAudioElement(audio) {
    if (!audio) {
      return;
    }
    try {
      audio.pause();
    } catch {
      // Ignore.
    }
    try {
      audio.loop = false;
      audio.currentTime = 0;
      audio.removeAttribute?.("src");
      audio.src = "";
      audio.load?.();
    } catch {
      // Ignore release errors on minimal mock Audio objects.
    }
  }

  #emitRingingChanged() {
    try {
      this.#onRingingChanged?.(this.#ringingAlarm);
    } catch {
      // Ignore callback errors.
    }
  }

  /**
   * Starts bounded repeating audible playback for a triggered alarm.
   * Always stops any prior alarm audio first (zero overlapping alarms).
   */
  playAlarm(payload) {
    if (this.#shutdown || !payload) {
      return { ok: false, reason: "shutdown" };
    }
    this.#stopAlarmInternal({ notify: false });

    const startedAt = Date.now();
    this.#ringingAlarm = Object.freeze({
      eventKey: payload.eventKey,
      alarmId: payload.alarmId,
      label: payload.label || "",
      hour: payload.hour,
      minute: payload.minute,
      title: payload.title || "Alarm",
      body: payload.body || "",
      startedAt,
      expiresAt: startedAt + this.#alarmMaxDurationMs,
    });

    // Enforce bounded alarm duration even if the user never clicks Stop.
    this.#alarmStopTimer = setTimeout(() => {
      this.#alarmStopTimer = null;
      this.stopAlarm();
    }, this.#alarmMaxDurationMs);

    const soundAllowed = this.isSoundEnabled("alarm");
    let startedAudio = false;
    if (soundAllowed) {
      const url = FOCUS_CLOCK_SOUNDS.alarm;
      const audio = this.#instantiateAudio(url, { loop: true });
      if (audio) {
        this.#alarmAudio = audio;
        this.#playCount += 1;
        this.#lastPlayRecord = Object.freeze({
          kind: "alarm",
          url,
          eventKey: payload.eventKey,
          startedAt,
          loop: true,
        });
        startedAudio = true;
        try {
          const promise = audio.play();
          if (promise && typeof promise.catch === "function") {
            promise.catch(err => {
              console.warn("Zoar Focus Clock alarm audio playback rejected", err);
            });
          }
        } catch (err) {
          console.warn("Zoar Focus Clock alarm audio playback failed", err);
        }
      }
    }

    this.#emitRingingChanged();
    return {
      ok: true,
      audible: startedAudio,
      mutedByPref: !soundAllowed,
      url: FOCUS_CLOCK_SOUNDS.alarm,
    };
  }

  /**
   * Plays a short one-shot sound cue for Timer completion or Pomodoro transition.
   */
  playCue(kind, eventKey = "") {
    if (this.#shutdown) {
      return { ok: false, reason: "shutdown" };
    }
    const url = FOCUS_CLOCK_SOUNDS[kind];
    if (!url || kind === "alarm") {
      return { ok: false, reason: "invalid-kind" };
    }
    if (!this.isSoundEnabled(kind)) {
      return { ok: true, audible: false, mutedByPref: true, url };
    }

    this.#stopCueInternal();

    const audio = this.#instantiateAudio(url, { loop: false });
    if (!audio) {
      return { ok: false, reason: "no-audio-host", url };
    }

    this.#cueAudio = audio;
    this.#playCount += 1;
    this.#lastPlayRecord = Object.freeze({
      kind,
      url,
      eventKey,
      startedAt: Date.now(),
      loop: false,
    });

    const cleanup = () => {
      if (this.#cueAudio === audio) {
        this.#stopCueInternal();
      }
    };
    try {
      audio.addEventListener?.("ended", cleanup, { once: true });
      audio.addEventListener?.("error", cleanup, { once: true });
    } catch {
      // Ignore on minimal mocks.
    }

    this.#cueCleanupTimer = setTimeout(cleanup, CUE_SAFETY_CLEANUP_MS);

    try {
      const promise = audio.play();
      if (promise && typeof promise.catch === "function") {
        promise.catch(err => {
          console.warn(`Zoar Focus Clock ${kind} audio playback rejected`, err);
          cleanup();
        });
      }
    } catch (err) {
      console.warn(`Zoar Focus Clock ${kind} audio playback failed`, err);
      cleanup();
      return { ok: false, reason: "play-failed", url };
    }

    return { ok: true, audible: true, mutedByPref: false, url };
  }

  /**
   * Immediately halts any ringing alarm sound and clears ringing state.
   * If `eventKey` is provided, only stops if it matches the currently ringing alarm.
   */
  stopAlarm(eventKey = null) {
    if (
      eventKey &&
      this.#ringingAlarm &&
      this.#ringingAlarm.eventKey !== eventKey
    ) {
      return false;
    }
    const wasActive = Boolean(this.#ringingAlarm || this.#alarmAudio);
    this.#stopAlarmInternal({ notify: wasActive });
    return wasActive;
  }

  /**
   * Called when sound preferences change: immediately silences active playback
   * if the user disables sound globally or for alarms.
   */
  syncSoundPreferences() {
    if (!this.isSoundEnabled("alarm") && this.#alarmAudio) {
      this.#releaseAudioElement(this.#alarmAudio);
      this.#alarmAudio = null;
    }
    if (!this.isSoundEnabled() && this.#cueAudio) {
      this.#stopCueInternal();
    }
  }

  #stopAlarmInternal({ notify = true } = {}) {
    if (this.#alarmStopTimer !== null) {
      clearTimeout(this.#alarmStopTimer);
      this.#alarmStopTimer = null;
    }
    if (this.#alarmAudio) {
      this.#releaseAudioElement(this.#alarmAudio);
      this.#alarmAudio = null;
    }
    const hadRinging = this.#ringingAlarm !== null;
    this.#ringingAlarm = null;
    if (notify && hadRinging) {
      this.#emitRingingChanged();
    }
  }

  #stopCueInternal() {
    if (this.#cueCleanupTimer !== null) {
      clearTimeout(this.#cueCleanupTimer);
      this.#cueCleanupTimer = null;
    }
    if (this.#cueAudio) {
      this.#releaseAudioElement(this.#cueAudio);
      this.#cueAudio = null;
    }
  }

  getState() {
    return Object.freeze({
      soundEnabled: this.isSoundEnabled(),
      alarmSoundEnabled: this.isSoundEnabled("alarm"),
      timerSoundEnabled: this.isSoundEnabled("timer"),
      pomodoroSoundEnabled: this.isSoundEnabled("pomodoro"),
      ringingAlarm: this.#ringingAlarm,
      alarmAudioActive: Boolean(this.#alarmAudio),
      cueAudioActive: Boolean(this.#cueAudio),
      playCount: this.#playCount,
      lastPlayRecord: this.#lastPlayRecord,
    });
  }

  shutdown() {
    if (this.#shutdown) {
      return;
    }
    this.#shutdown = true;
    this.#stopAlarmInternal({ notify: false });
    this.#stopCueInternal();
  }
}
