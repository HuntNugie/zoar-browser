/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Pure deterministic domain model & state machine for Zoar Native Focus Clock (M5-06).
 *
 * Design invariants:
 * - Zero DOM, XPCOM, network, or browsing-history dependencies (100% deterministic
 *   under injected wall-clock and monotonic-clock providers).
 * - Local-calendar DST-safe alarm scheduling (`new Date(y, m, d, hour, minute, 0, 0)`).
 * - Safe missed-alarm reconciliation on restart, sleep/wake, or forward wall-clock jump.
 * - Hybrid monotonic + wall-clock countdowns for Timer and Pomodoro.
 * - Strictly bounded collections (MAX_ALARMS = 32, MAX_MISSED_ALARMS = 10).
 */

export const FOCUS_CLOCK_SCHEMA_VERSION = 1;
export const MAX_ALARMS = 32;
export const MAX_MISSED_ALARMS = 10;
export const MAX_LABEL_LENGTH = 60;
export const MISSED_ALARM_GRACE_MS = 2 * 60 * 1000; // <= 2 min late fires normally; > 2 min reconciled as missed
export const WALL_CLOCK_JUMP_THRESHOLD_MS = 5_000;

export const MIN_TIMER_MS = 10 * 1000; // 10 seconds
export const MAX_TIMER_MS = 24 * 60 * 60 * 1000; // 24 hours
export const DEFAULT_TIMER_MS = 10 * 60 * 1000; // 10 minutes

export const DEFAULT_POMODORO_CONFIG = Object.freeze({
  focusMin: 25,
  shortBreakMin: 5,
  longBreakMin: 15,
  cyclesBeforeLongBreak: 4,
});

export const ALARM_SCHEDULES = Object.freeze([
  "once",
  "daily",
  "weekdays",
  "weekends",
  "custom",
]);

const WEEKDAYS = Object.freeze([1, 2, 3, 4, 5]);
const WEEKENDS = Object.freeze([0, 6]);
const ALL_DAYS = Object.freeze([0, 1, 2, 3, 4, 5, 6]);

function clampInt(val, min, max, fallback) {
  const n = Math.floor(Number(val));
  if (!Number.isFinite(n)) {
    return fallback;
  }
  return Math.max(min, Math.min(max, n));
}

export function sanitizeLabel(raw, fallback = "") {
  if (typeof raw !== "string") {
    return fallback;
  }
  // Strip control characters and clamp length.
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .trim()
    .slice(0, MAX_LABEL_LENGTH);
  return cleaned || fallback;
}

export function normalizeSchedule(schedule, rawDays = null) {
  const s = ALARM_SCHEDULES.includes(schedule) ? schedule : "once";
  if (s === "daily") {
    return { schedule: s, days: [...ALL_DAYS] };
  }
  if (s === "weekdays") {
    return { schedule: s, days: [...WEEKDAYS] };
  }
  if (s === "weekends") {
    return { schedule: s, days: [...WEEKENDS] };
  }
  if (s === "custom") {
    const valid = Array.isArray(rawDays)
      ? [
          ...new Set(
            rawDays
              .map(d => Math.floor(Number(d)))
              .filter(d => Number.isInteger(d) && d >= 0 && d <= 6)
          ),
        ].sort((a, b) => a - b)
      : [];
    if (valid.length === 0) {
      return { schedule: "once", days: [] };
    }
    return { schedule: "custom", days: valid };
  }
  return { schedule: "once", days: [] };
}

/**
 * Computes the next local-calendar timestamp strictly > afterWallMs for an alarm.
 * Uses local calendar arithmetic `new Date(y, m, d, hour, minute, 0, 0)` so
 * DST spring-forward/fall-back and timezone changes stay aligned to local wall time.
 */
export function computeNextAlarmTrigger(alarm, afterWallMs) {
  if (!alarm || !alarm.enabled) {
    return null;
  }
  const hour = clampInt(alarm.hour, 0, 23, 0);
  const minute = clampInt(alarm.minute, 0, 59, 0);
  const base = new Date(afterWallMs);
  const { schedule, days } = normalizeSchedule(alarm.schedule, alarm.days);
  const daySet = schedule === "once" ? null : new Set(days);

  for (let offset = 0; offset <= 8; offset += 1) {
    const candidate = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() + offset,
      hour,
      minute,
      0,
      0
    );
    const ts = candidate.getTime();
    if (ts <= afterWallMs) {
      continue;
    }
    if (daySet && !daySet.has(candidate.getDay())) {
      continue;
    }
    return ts;
  }
  return null;
}

/**
 * Formats compact digital local clock time (e.g. "09:42" or "9:42 AM").
 */
export function formatLocalClockTime(wallMs, { use24Hour = true, includeSeconds = false } = {}) {
  const date = new Date(wallMs);
  if (use24Hour) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    if (!includeSeconds) {
      return `${hh}:${mm}`;
    }
    const ss = String(date.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  const h24 = date.getHours();
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (!includeSeconds) {
    return `${h12}:${mm} ${period}`;
  }
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${h12}:${mm}:${ss} ${period}`;
}

export function formatLocalDateLine(wallMs) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(new Date(wallMs));
  } catch {
    return new Date(wallMs).toDateString();
  }
}

/**
 * Formats a countdown duration in milliseconds cleanly using ceiling seconds
 * so a 10:00 timer displays "10:00" and drops to "00:00" only at completion.
 */
export function formatCountdown(remainingMs) {
  const clamped = Math.max(0, Math.ceil(remainingMs / 1000));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatAlarmTime(hour, minute, { use24Hour = true } = {}) {
  const h = clampInt(hour, 0, 23, 0);
  const m = clampInt(minute, 0, 59, 0);
  if (use24Hour) {
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
  }
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

export function msUntilNextMinute(wallMs) {
  const rem = wallMs % 60_000;
  return Math.max(50, 60_000 - rem);
}

export function msUntilNextSecond(wallMs) {
  const rem = wallMs % 1_000;
  return Math.max(50, 1_000 - rem);
}

function normalizePomodoroConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    focusMin: clampInt(src.focusMin, 1, 120, DEFAULT_POMODORO_CONFIG.focusMin),
    shortBreakMin: clampInt(
      src.shortBreakMin,
      1,
      60,
      DEFAULT_POMODORO_CONFIG.shortBreakMin
    ),
    longBreakMin: clampInt(
      src.longBreakMin,
      1,
      90,
      DEFAULT_POMODORO_CONFIG.longBreakMin
    ),
    cyclesBeforeLongBreak: clampInt(
      src.cyclesBeforeLongBreak,
      1,
      12,
      DEFAULT_POMODORO_CONFIG.cyclesBeforeLongBreak
    ),
  };
}

function phaseDurationMs(config, phase) {
  if (phase === "shortBreak") {
    return config.shortBreakMin * 60 * 1000;
  }
  if (phase === "longBreak") {
    return config.longBreakMin * 60 * 1000;
  }
  return config.focusMin * 60 * 1000;
}

export class FocusClockModel {
  #nowWall;
  #nowMono;
  #idCounter = 0;
  #lastObservedWall;
  #lastObservedMono;
  #lastTimezoneOffset;

  #use24Hour = true;
  #alarms = [];
  #missedAlarms = [];
  #timer;
  #pomodoro;

  constructor({
    nowWall = () => Date.now(),
    nowMono = () => ChromeUtils.now(),
  } = {}) {
    this.#nowWall = nowWall;
    this.#nowMono = nowMono;
    this.#lastObservedWall = this.#nowWall();
    this.#lastObservedMono = this.#nowMono();
    this.#lastTimezoneOffset = new Date(this.#lastObservedWall).getTimezoneOffset();

    this.#timer = {
      status: "idle",
      durationMs: DEFAULT_TIMER_MS,
      remainingMs: DEFAULT_TIMER_MS,
      endsAtMonoMs: null,
      endsAtWallMs: null,
    };

    const config = { ...DEFAULT_POMODORO_CONFIG };
    this.#pomodoro = {
      config,
      status: "idle",
      phase: "focus",
      completedFocusCycles: 0,
      remainingMs: phaseDurationMs(config, "focus"),
      endsAtMonoMs: null,
      endsAtWallMs: null,
    };
  }

  #nextId(prefix) {
    this.#idCounter += 1;
    return `${prefix}-${this.#nowWall().toString(36)}-${this.#idCounter.toString(36)}`;
  }

  get use24Hour() {
    return this.#use24Hour;
  }

  setUse24Hour(flag) {
    this.#use24Hour = Boolean(flag);
  }

  // -------------------------------------------------------------------------
  // Alarms
  // -------------------------------------------------------------------------

  createAlarm({
    label = "",
    hour = 9,
    minute = 0,
    enabled = true,
    schedule = "once",
    days = null,
  } = {}) {
    if (this.#alarms.length >= MAX_ALARMS) {
      return { ok: false, error: "MAX_ALARMS_REACHED" };
    }
    const now = this.#nowWall();
    const norm = normalizeSchedule(schedule, days);
    const alarm = {
      id: this.#nextId("alarm"),
      label: sanitizeLabel(label, ""),
      hour: clampInt(hour, 0, 23, 9),
      minute: clampInt(minute, 0, 59, 0),
      enabled: Boolean(enabled),
      schedule: norm.schedule,
      days: norm.days,
      nextTriggerAt: null,
      lastTriggeredAt: null,
      createdAt: now,
    };
    if (alarm.enabled) {
      alarm.nextTriggerAt = computeNextAlarmTrigger(alarm, now);
    }
    this.#alarms.push(alarm);
    this.#sortAlarms();
    return { ok: true, alarm: this.#cloneAlarm(alarm) };
  }

  updateAlarm(id, patch = {}) {
    const alarm = this.#alarms.find(a => a.id === id);
    if (!alarm) {
      return { ok: false, error: "NOT_FOUND" };
    }
    if (patch.label !== undefined) {
      alarm.label = sanitizeLabel(patch.label, "");
    }
    if (patch.hour !== undefined) {
      alarm.hour = clampInt(patch.hour, 0, 23, alarm.hour);
    }
    if (patch.minute !== undefined) {
      alarm.minute = clampInt(patch.minute, 0, 59, alarm.minute);
    }
    if (patch.schedule !== undefined || patch.days !== undefined) {
      const norm = normalizeSchedule(
        patch.schedule ?? alarm.schedule,
        patch.days !== undefined ? patch.days : alarm.days
      );
      alarm.schedule = norm.schedule;
      alarm.days = norm.days;
    }
    if (patch.enabled !== undefined) {
      alarm.enabled = Boolean(patch.enabled);
    }
    alarm.nextTriggerAt = alarm.enabled
      ? computeNextAlarmTrigger(alarm, this.#nowWall())
      : null;
    this.#sortAlarms();
    return { ok: true, alarm: this.#cloneAlarm(alarm) };
  }

  toggleAlarm(id, enabled = undefined) {
    const alarm = this.#alarms.find(a => a.id === id);
    if (!alarm) {
      return { ok: false, error: "NOT_FOUND" };
    }
    const nextEnabled = enabled === undefined ? !alarm.enabled : Boolean(enabled);
    return this.updateAlarm(id, { enabled: nextEnabled });
  }

  deleteAlarm(id) {
    const idx = this.#alarms.findIndex(a => a.id === id);
    if (idx === -1) {
      return { ok: false, error: "NOT_FOUND" };
    }
    this.#alarms.splice(idx, 1);
    this.#missedAlarms = this.#missedAlarms.filter(m => m.alarmId !== id);
    return { ok: true };
  }

  dismissMissedAlarms(alarmId = null) {
    if (alarmId) {
      this.#missedAlarms = this.#missedAlarms.filter(m => m.alarmId !== alarmId);
    } else {
      this.#missedAlarms = [];
    }
  }

  #sortAlarms() {
    this.#alarms.sort(
      (a, b) => a.hour * 60 + a.minute - (b.hour * 60 + b.minute) || a.createdAt - b.createdAt
    );
  }

  #cloneAlarm(a) {
    return Object.freeze({
      id: a.id,
      label: a.label,
      hour: a.hour,
      minute: a.minute,
      enabled: a.enabled,
      schedule: a.schedule,
      days: Object.freeze([...a.days]),
      nextTriggerAt: a.nextTriggerAt,
      lastTriggeredAt: a.lastTriggeredAt,
      createdAt: a.createdAt,
    });
  }

  // -------------------------------------------------------------------------
  // Timer
  // -------------------------------------------------------------------------

  setTimerDuration(durationMs) {
    const clamped = clampInt(durationMs, MIN_TIMER_MS, MAX_TIMER_MS, DEFAULT_TIMER_MS);
    this.#timer.durationMs = clamped;
    if (this.#timer.status !== "running") {
      this.#timer.status = "idle";
      this.#timer.remainingMs = clamped;
      this.#timer.endsAtMonoMs = null;
      this.#timer.endsAtWallMs = null;
    }
    return this.getTimerSnapshot();
  }

  startTimer(durationMs = undefined) {
    if (durationMs !== undefined) {
      this.#timer.durationMs = clampInt(
        durationMs,
        MIN_TIMER_MS,
        MAX_TIMER_MS,
        this.#timer.durationMs
      );
    }
    const nowMono = this.#nowMono();
    const nowWall = this.#nowWall();
    const dur = this.#timer.durationMs;
    this.#timer.status = "running";
    this.#timer.remainingMs = dur;
    this.#timer.endsAtMonoMs = nowMono + dur;
    this.#timer.endsAtWallMs = nowWall + dur;
    return this.getTimerSnapshot();
  }

  pauseTimer() {
    if (this.#timer.status !== "running") {
      return this.getTimerSnapshot();
    }
    const rem = Math.max(0, (this.#timer.endsAtMonoMs ?? 0) - this.#nowMono());
    this.#timer.status = "paused";
    this.#timer.remainingMs = rem;
    this.#timer.endsAtMonoMs = null;
    this.#timer.endsAtWallMs = null;
    return this.getTimerSnapshot();
  }

  resumeTimer() {
    if (this.#timer.status !== "paused") {
      return this.getTimerSnapshot();
    }
    const rem = Math.max(1000, this.#timer.remainingMs);
    const nowMono = this.#nowMono();
    const nowWall = this.#nowWall();
    this.#timer.status = "running";
    this.#timer.remainingMs = rem;
    this.#timer.endsAtMonoMs = nowMono + rem;
    this.#timer.endsAtWallMs = nowWall + rem;
    return this.getTimerSnapshot();
  }

  resetTimer() {
    this.#timer.status = "idle";
    this.#timer.remainingMs = this.#timer.durationMs;
    this.#timer.endsAtMonoMs = null;
    this.#timer.endsAtWallMs = null;
    return this.getTimerSnapshot();
  }

  cancelTimer() {
    return this.resetTimer();
  }

  getTimerSnapshot() {
    const remainingMs =
      this.#timer.status === "running"
        ? Math.max(0, (this.#timer.endsAtMonoMs ?? 0) - this.#nowMono())
        : this.#timer.remainingMs;
    return Object.freeze({
      status: this.#timer.status,
      durationMs: this.#timer.durationMs,
      remainingMs,
      endsAtWallMs: this.#timer.endsAtWallMs,
    });
  }

  // -------------------------------------------------------------------------
  // Pomodoro
  // -------------------------------------------------------------------------

  configurePomodoro(partial = {}) {
    const nextConfig = normalizePomodoroConfig({
      ...this.#pomodoro.config,
      ...partial,
    });
    this.#pomodoro.config = nextConfig;
    if (this.#pomodoro.status === "idle") {
      this.#pomodoro.remainingMs = phaseDurationMs(nextConfig, this.#pomodoro.phase);
    }
    return this.getPomodoroSnapshot();
  }

  startPomodoro() {
    if (this.#pomodoro.status === "running") {
      return this.getPomodoroSnapshot();
    }
    const nowMono = this.#nowMono();
    const nowWall = this.#nowWall();
    const dur =
      this.#pomodoro.status === "paused" && this.#pomodoro.remainingMs > 0
        ? this.#pomodoro.remainingMs
        : phaseDurationMs(this.#pomodoro.config, this.#pomodoro.phase);
    this.#pomodoro.status = "running";
    this.#pomodoro.remainingMs = dur;
    this.#pomodoro.endsAtMonoMs = nowMono + dur;
    this.#pomodoro.endsAtWallMs = nowWall + dur;
    return this.getPomodoroSnapshot();
  }

  pausePomodoro() {
    if (this.#pomodoro.status !== "running") {
      return this.getPomodoroSnapshot();
    }
    const rem = Math.max(0, (this.#pomodoro.endsAtMonoMs ?? 0) - this.#nowMono());
    this.#pomodoro.status = "paused";
    this.#pomodoro.remainingMs = rem;
    this.#pomodoro.endsAtMonoMs = null;
    this.#pomodoro.endsAtWallMs = null;
    return this.getPomodoroSnapshot();
  }

  resumePomodoro() {
    if (this.#pomodoro.status !== "paused") {
      return this.getPomodoroSnapshot();
    }
    return this.startPomodoro();
  }

  #advancePomodoroPhase({ keepRunning = false } = {}) {
    const prevPhase = this.#pomodoro.phase;
    let nextPhase = "focus";
    if (prevPhase === "focus") {
      this.#pomodoro.completedFocusCycles += 1;
      if (
        this.#pomodoro.completedFocusCycles %
          this.#pomodoro.config.cyclesBeforeLongBreak ===
        0
      ) {
        nextPhase = "longBreak";
      } else {
        nextPhase = "shortBreak";
      }
    } else {
      nextPhase = "focus";
    }
    this.#pomodoro.phase = nextPhase;
    const nextDur = phaseDurationMs(this.#pomodoro.config, nextPhase);
    this.#pomodoro.remainingMs = nextDur;
    if (keepRunning) {
      const nowMono = this.#nowMono();
      const nowWall = this.#nowWall();
      this.#pomodoro.status = "running";
      this.#pomodoro.endsAtMonoMs = nowMono + nextDur;
      this.#pomodoro.endsAtWallMs = nowWall + nextDur;
    } else {
      this.#pomodoro.status = "paused";
      this.#pomodoro.endsAtMonoMs = null;
      this.#pomodoro.endsAtWallMs = null;
    }
    return { prevPhase, nextPhase };
  }

  skipPomodoroPhase() {
    const wasRunning = this.#pomodoro.status === "running";
    this.#advancePomodoroPhase({ keepRunning: wasRunning });
    return this.getPomodoroSnapshot();
  }

  stopPomodoro() {
    this.#pomodoro.status = "idle";
    this.#pomodoro.phase = "focus";
    this.#pomodoro.completedFocusCycles = 0;
    this.#pomodoro.remainingMs = phaseDurationMs(this.#pomodoro.config, "focus");
    this.#pomodoro.endsAtMonoMs = null;
    this.#pomodoro.endsAtWallMs = null;
    return this.getPomodoroSnapshot();
  }

  getPomodoroSnapshot() {
    const remainingMs =
      this.#pomodoro.status === "running"
        ? Math.max(0, (this.#pomodoro.endsAtMonoMs ?? 0) - this.#nowMono())
        : this.#pomodoro.remainingMs;
    return Object.freeze({
      config: Object.freeze({ ...this.#pomodoro.config }),
      status: this.#pomodoro.status,
      phase: this.#pomodoro.phase,
      completedFocusCycles: this.#pomodoro.completedFocusCycles,
      remainingMs,
      endsAtWallMs: this.#pomodoro.endsAtWallMs,
    });
  }

  // -------------------------------------------------------------------------
  // Authoritative Tick / Wake / Timezone / Wall-Clock Reconciliation
  // -------------------------------------------------------------------------

  /**
   * Evaluates due alarms, timer completion, Pomodoro completion, sleep/wake
   * elapsed wall-time, and timezone/wall-clock jumps.
   * Returns an array of structured notification events to deliver once.
   */
  reconcile({ fromWake = false, fromTimezoneChange = false, fromRestore = false } = {}) {
    const nowWall = this.#nowWall();
    const nowMono = this.#nowMono();
    const deltaWall = nowWall - this.#lastObservedWall;
    const deltaMono = nowMono - this.#lastObservedMono;
    const wallDrift = Math.abs(deltaWall - deltaMono);
    const currentTzOffset = new Date(nowWall).getTimezoneOffset();
    const tzChanged =
      fromTimezoneChange || currentTzOffset !== this.#lastTimezoneOffset;
    const clockJumped = wallDrift > WALL_CLOCK_JUMP_THRESHOLD_MS;

    this.#lastObservedWall = nowWall;
    this.#lastObservedMono = nowMono;
    this.#lastTimezoneOffset = currentTzOffset;

    const events = [];

    // 1. Reconcile running Timer & Pomodoro across sleep/wake or restore using wall clock
    if (fromWake || fromRestore) {
      if (this.#timer.status === "running" && this.#timer.endsAtWallMs !== null) {
        const wallRem = this.#timer.endsAtWallMs - nowWall;
        this.#timer.endsAtMonoMs = nowMono + wallRem;
      }
      if (this.#pomodoro.status === "running" && this.#pomodoro.endsAtWallMs !== null) {
        const wallRem = this.#pomodoro.endsAtWallMs - nowWall;
        this.#pomodoro.endsAtMonoMs = nowMono + wallRem;
      }
    }

    // 2. If timezone changed or wall clock jumped backwards, re-anchor future alarm schedules
    if (tzChanged || (clockJumped && deltaWall < 0)) {
      for (const alarm of this.#alarms) {
        if (alarm.enabled) {
          alarm.nextTriggerAt = computeNextAlarmTrigger(alarm, nowWall);
        }
      }
    }

    // 3. Check due / missed alarms
    for (const alarm of this.#alarms) {
      if (!alarm.enabled || alarm.nextTriggerAt === null) {
        continue;
      }
      if (alarm.nextTriggerAt <= nowWall) {
        const scheduledAt = alarm.nextTriggerAt;
        const latenessMs = nowWall - scheduledAt;
        if (latenessMs <= MISSED_ALARM_GRACE_MS) {
          alarm.lastTriggeredAt = scheduledAt;
          events.push({
            eventKey: `alarm:${alarm.id}:${scheduledAt}`,
            kind: "alarm",
            alarmId: alarm.id,
            label: alarm.label,
            hour: alarm.hour,
            minute: alarm.minute,
            scheduledAt,
          });
        } else {
          // Missed while closed, sleeping, or after a large forward wall-clock jump.
          this.#recordMissedAlarm({
            alarmId: alarm.id,
            label: alarm.label,
            hour: alarm.hour,
            minute: alarm.minute,
            scheduledAt,
            reconciledAt: nowWall,
          });
        }

        if (alarm.schedule === "once") {
          alarm.enabled = false;
          alarm.nextTriggerAt = null;
        } else {
          alarm.nextTriggerAt = computeNextAlarmTrigger(alarm, nowWall);
        }
      }
    }

    // 4. Check Timer completion
    if (this.#timer.status === "running") {
      const rem = (this.#timer.endsAtMonoMs ?? 0) - nowMono;
      if (rem <= 0) {
        const completedAt = this.#timer.endsAtWallMs ?? nowWall;
        this.#timer.status = "completed";
        this.#timer.remainingMs = 0;
        this.#timer.endsAtMonoMs = null;
        this.#timer.endsAtWallMs = null;
        events.push({
          eventKey: `timer:${completedAt}`,
          kind: "timer",
          durationMs: this.#timer.durationMs,
          completedAt,
        });
      }
    }

    // 5. Check Pomodoro phase completion
    if (this.#pomodoro.status === "running") {
      const rem = (this.#pomodoro.endsAtMonoMs ?? 0) - nowMono;
      if (rem <= 0) {
        const completedAt = this.#pomodoro.endsAtWallMs ?? nowWall;
        const { prevPhase, nextPhase } = this.#advancePomodoroPhase({
          keepRunning: false,
        });
        events.push({
          eventKey: `pomodoro:${prevPhase}:${completedAt}`,
          kind: "pomodoro",
          completedPhase: prevPhase,
          nextPhase,
          completedFocusCycles: this.#pomodoro.completedFocusCycles,
          completedAt,
        });
      }
    }

    return events;
  }

  #recordMissedAlarm(entry) {
    // Avoid duplicating the same missed alarm occurrence.
    if (
      this.#missedAlarms.some(
        m => m.alarmId === entry.alarmId && m.scheduledAt === entry.scheduledAt
      )
    ) {
      return;
    }
    this.#missedAlarms.unshift(Object.freeze(entry));
    if (this.#missedAlarms.length > MAX_MISSED_ALARMS) {
      this.#missedAlarms.length = MAX_MISSED_ALARMS;
    }
  }

  /**
   * Computes milliseconds until the next authoritative event (alarm, timer, or Pomodoro),
   * or null if no scheduled events exist.
   */
  getNextEventDelayMs() {
    const nowWall = this.#nowWall();
    const nowMono = this.#nowMono();
    let minDelay = null;

    const consider = delay => {
      const clamped = Math.max(0, Math.ceil(delay));
      if (minDelay === null || clamped < minDelay) {
        minDelay = clamped;
      }
    };

    for (const alarm of this.#alarms) {
      if (alarm.enabled && alarm.nextTriggerAt !== null) {
        consider(alarm.nextTriggerAt - nowWall);
      }
    }
    if (this.#timer.status === "running" && this.#timer.endsAtMonoMs !== null) {
      consider(this.#timer.endsAtMonoMs - nowMono);
    }
    if (
      this.#pomodoro.status === "running" &&
      this.#pomodoro.endsAtMonoMs !== null
    ) {
      consider(this.#pomodoro.endsAtMonoMs - nowMono);
    }
    return minDelay;
  }

  /**
   * Returns active Flex Island countdown summary (null when neither Timer nor Pomodoro
   * is active). When both are active, prioritizes whichever is actively running (or
   * nearer completion).
   */
  getActiveCountdown() {
    const t = this.getTimerSnapshot();
    const p = this.getPomodoroSnapshot();
    const tActive = t.status === "running" || t.status === "paused";
    const pActive = p.status === "running" || p.status === "paused";
    if (!tActive && !pActive) {
      return null;
    }
    let choice;
    if (t.status === "running" && p.status !== "running") {
      choice = { kind: "timer", status: t.status, remainingMs: t.remainingMs, phase: null };
    } else if (p.status === "running" && t.status !== "running") {
      choice = { kind: "pomodoro", status: p.status, remainingMs: p.remainingMs, phase: p.phase };
    } else if (tActive && pActive) {
      choice =
        t.remainingMs <= p.remainingMs
          ? { kind: "timer", status: t.status, remainingMs: t.remainingMs, phase: null }
          : { kind: "pomodoro", status: p.status, remainingMs: p.remainingMs, phase: p.phase };
    } else if (tActive) {
      choice = { kind: "timer", status: t.status, remainingMs: t.remainingMs, phase: null };
    } else {
      choice = { kind: "pomodoro", status: p.status, remainingMs: p.remainingMs, phase: p.phase };
    }
    return Object.freeze({
      ...choice,
      formatted: formatCountdown(choice.remainingMs),
    });
  }

  hasRunningCountdown() {
    return (
      this.#timer.status === "running" || this.#pomodoro.status === "running"
    );
  }

  getSnapshot() {
    const nowWall = this.#nowWall();
    return Object.freeze({
      nowWall,
      use24Hour: this.#use24Hour,
      clockText: formatLocalClockTime(nowWall, { use24Hour: this.#use24Hour }),
      clockSecondsText: formatLocalClockTime(nowWall, {
        use24Hour: this.#use24Hour,
        includeSeconds: true,
      }),
      dateText: formatLocalDateLine(nowWall),
      alarms: Object.freeze(this.#alarms.map(a => this.#cloneAlarm(a))),
      missedAlarms: Object.freeze([...this.#missedAlarms]),
      timer: this.getTimerSnapshot(),
      pomodoro: this.getPomodoroSnapshot(),
      activeCountdown: this.getActiveCountdown(),
    });
  }

  // -------------------------------------------------------------------------
  // Bounded Local Persistence Serialization
  // -------------------------------------------------------------------------

  toJSON() {
    const timerSnap = this.getTimerSnapshot();
    const pomoSnap = this.getPomodoroSnapshot();
    return {
      schemaVersion: FOCUS_CLOCK_SCHEMA_VERSION,
      use24Hour: this.#use24Hour,
      alarms: this.#alarms.slice(0, MAX_ALARMS).map(a => ({
        id: a.id,
        label: a.label,
        hour: a.hour,
        minute: a.minute,
        enabled: a.enabled,
        schedule: a.schedule,
        days: [...a.days],
        nextTriggerAt: a.nextTriggerAt,
        lastTriggeredAt: a.lastTriggeredAt,
        createdAt: a.createdAt,
      })),
      missedAlarms: this.#missedAlarms.slice(0, MAX_MISSED_ALARMS),
      timer: {
        status: timerSnap.status === "completed" ? "idle" : timerSnap.status,
        durationMs: timerSnap.durationMs,
        remainingMs:
          timerSnap.status === "completed"
            ? timerSnap.durationMs
            : timerSnap.remainingMs,
        endsAtWallMs: timerSnap.status === "running" ? timerSnap.endsAtWallMs : null,
      },
      pomodoro: {
        config: { ...pomoSnap.config },
        status: pomoSnap.status,
        phase: pomoSnap.phase,
        completedFocusCycles: pomoSnap.completedFocusCycles,
        remainingMs: pomoSnap.remainingMs,
        endsAtWallMs: pomoSnap.status === "running" ? pomoSnap.endsAtWallMs : null,
      },
    };
  }

  /**
   * Safely hydrates persisted JSON and immediately reconciles missed alarms &
   * elapsed timer/Pomodoro sessions. Malformed data degrades cleanly to defaults.
   */
  loadJSON(raw) {
    if (!raw || typeof raw !== "object" || raw.schemaVersion !== FOCUS_CLOCK_SCHEMA_VERSION) {
      return [];
    }
    const nowWall = this.#nowWall();
    const nowMono = this.#nowMono();

    if (typeof raw.use24Hour === "boolean") {
      this.#use24Hour = raw.use24Hour;
    }

    // Hydrate alarms (strictly bounded)
    this.#alarms = [];
    if (Array.isArray(raw.alarms)) {
      const seen = new Set();
      for (const item of raw.alarms.slice(0, MAX_ALARMS)) {
        if (!item || typeof item !== "object" || typeof item.id !== "string" || seen.has(item.id)) {
          continue;
        }
        seen.add(item.id);
        const norm = normalizeSchedule(item.schedule, item.days);
        const enabled = Boolean(item.enabled);
        const hour = clampInt(item.hour, 0, 23, 9);
        const minute = clampInt(item.minute, 0, 59, 0);
        const nextTriggerAt =
          enabled && typeof item.nextTriggerAt === "number" && Number.isFinite(item.nextTriggerAt)
            ? item.nextTriggerAt
            : enabled
              ? computeNextAlarmTrigger({ enabled, hour, minute, schedule: norm.schedule, days: norm.days }, nowWall)
              : null;
        this.#alarms.push({
          id: item.id.slice(0, 64),
          label: sanitizeLabel(item.label, ""),
          hour,
          minute,
          enabled,
          schedule: norm.schedule,
          days: norm.days,
          nextTriggerAt,
          lastTriggeredAt:
            typeof item.lastTriggeredAt === "number" ? item.lastTriggeredAt : null,
          createdAt:
            typeof item.createdAt === "number" ? item.createdAt : nowWall,
        });
      }
      this.#sortAlarms();
    }

    // Hydrate missed alarms
    this.#missedAlarms = [];
    if (Array.isArray(raw.missedAlarms)) {
      for (const m of raw.missedAlarms.slice(0, MAX_MISSED_ALARMS)) {
        if (
          m &&
          typeof m === "object" &&
          typeof m.alarmId === "string" &&
          typeof m.scheduledAt === "number"
        ) {
          this.#missedAlarms.push(
            Object.freeze({
              alarmId: m.alarmId.slice(0, 64),
              label: sanitizeLabel(m.label, ""),
              hour: clampInt(m.hour, 0, 23, 0),
              minute: clampInt(m.minute, 0, 59, 0),
              scheduledAt: m.scheduledAt,
              reconciledAt:
                typeof m.reconciledAt === "number" ? m.reconciledAt : nowWall,
            })
          );
        }
      }
    }

    // Hydrate timer
    if (raw.timer && typeof raw.timer === "object") {
      const dur = clampInt(raw.timer.durationMs, MIN_TIMER_MS, MAX_TIMER_MS, DEFAULT_TIMER_MS);
      const st = ["idle", "running", "paused"].includes(raw.timer.status)
        ? raw.timer.status
        : "idle";
      if (st === "running" && typeof raw.timer.endsAtWallMs === "number") {
        const rem = raw.timer.endsAtWallMs - nowWall;
        this.#timer = {
          status: "running",
          durationMs: dur,
          remainingMs: Math.max(0, rem),
          endsAtMonoMs: nowMono + rem,
          endsAtWallMs: raw.timer.endsAtWallMs,
        };
      } else if (st === "paused") {
        const rem = clampInt(raw.timer.remainingMs, 1000, dur, dur);
        this.#timer = {
          status: "paused",
          durationMs: dur,
          remainingMs: rem,
          endsAtMonoMs: null,
          endsAtWallMs: null,
        };
      } else {
        this.#timer = {
          status: "idle",
          durationMs: dur,
          remainingMs: dur,
          endsAtMonoMs: null,
          endsAtWallMs: null,
        };
      }
    }

    // Hydrate Pomodoro
    if (raw.pomodoro && typeof raw.pomodoro === "object") {
      const config = normalizePomodoroConfig(raw.pomodoro.config);
      const phase = ["focus", "shortBreak", "longBreak"].includes(raw.pomodoro.phase)
        ? raw.pomodoro.phase
        : "focus";
      const st = ["idle", "running", "paused"].includes(raw.pomodoro.status)
        ? raw.pomodoro.status
        : "idle";
      const completedFocusCycles = clampInt(
        raw.pomodoro.completedFocusCycles,
        0,
        9999,
        0
      );
      const maxDur = phaseDurationMs(config, phase);
      if (st === "running" && typeof raw.pomodoro.endsAtWallMs === "number") {
        const rem = raw.pomodoro.endsAtWallMs - nowWall;
        this.#pomodoro = {
          config,
          status: "running",
          phase,
          completedFocusCycles,
          remainingMs: Math.max(0, rem),
          endsAtMonoMs: nowMono + rem,
          endsAtWallMs: raw.pomodoro.endsAtWallMs,
        };
      } else if (st === "paused") {
        const rem = clampInt(raw.pomodoro.remainingMs, 1000, maxDur, maxDur);
        this.#pomodoro = {
          config,
          status: "paused",
          phase,
          completedFocusCycles,
          remainingMs: rem,
          endsAtMonoMs: null,
          endsAtWallMs: null,
        };
      } else {
        this.#pomodoro = {
          config,
          status: "idle",
          phase: "focus",
          completedFocusCycles: 0,
          remainingMs: phaseDurationMs(config, "focus"),
          endsAtMonoMs: null,
          endsAtWallMs: null,
        };
      }
    }

    return this.reconcile({ fromRestore: true });
  }
}
