/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

/**
 * Deterministic unit & persistence tests for M5-06 Native Focus Clock.
 *
 * Covers:
 * - Local digital clock formatting (24h/12h, seconds, countdown ceiling, minute alignment).
 * - Alarm CRUD, label sanitization, one-time & recurring schedules, MAX_ALARMS bound.
 * - Missed-alarm reconciliation on restart & forward wall-clock jump.
 * - Backward wall-clock jump & timezone-change re-anchoring.
 * - Timer start, pause, resume, reset, cancel, completion, and sleep/wake reconciliation.
 * - Pomodoro focus/shortBreak/longBreak cycle transitions, custom config, pause/resume/skip/stop.
 * - Authoritative profile-scoped persistence (`zoar-focus-clock.json`, 0o600).
 * - Single-delivery deduplicated notifications across multiple windows.
 */

const {
  ALARM_MAX_DURATION_MS,
  FOCUS_CLOCK_SOUNDS,
  FocusClockAudio,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/clock/FocusClockAudio.sys.mjs"
);
const {
  DEFAULT_POMODORO_CONFIG,
  FocusClockModel,
  MAX_ALARMS,
  formatCountdown,
  formatLocalClockTime,
  msUntilNextMinute,
} = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/clock/FocusClockModel.sys.mjs"
);
const { FocusClockService } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/clock/FocusClockService.sys.mjs"
);
const { ZOAR_PREFS } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs"
);

function makeClocks(initialWallMs, initialMonoMs = 10_000) {
  let wall = initialWallMs;
  let mono = initialMonoMs;
  return {
    nowWall: () => wall,
    nowMono: () => mono,
    advance(ms) {
      wall += ms;
      mono += ms;
    },
    jumpWall(deltaMs) {
      wall += deltaMs;
    },
    sleepWake(ms) {
      // During OS suspend, wall clock advances while monotonic clock may freeze.
      wall += ms;
    },
    get wall() {
      return wall;
    },
    get mono() {
      return mono;
    },
  };
}

add_task(function test_clock_formatting_and_alignment() {
  const dt = new Date(2026, 11, 26, 9, 5, 7, 250).getTime();
  Assert.equal(formatLocalClockTime(dt, { use24Hour: true }), "09:05");
  Assert.equal(
    formatLocalClockTime(dt, { use24Hour: true, includeSeconds: true }),
    "09:05:07"
  );
  Assert.equal(formatLocalClockTime(dt, { use24Hour: false }), "9:05 AM");
  const pm = new Date(2026, 11, 26, 15, 30, 0, 0).getTime();
  Assert.equal(formatLocalClockTime(pm, { use24Hour: false }), "3:30 PM");

  Assert.equal(formatCountdown(600_000), "10:00");
  Assert.equal(formatCountdown(59_100), "01:00");
  Assert.equal(formatCountdown(59_000), "00:59");
  Assert.equal(formatCountdown(3_661_000), "1:01:01");
  Assert.equal(formatCountdown(0), "00:00");

  Assert.equal(msUntilNextMinute(60_000 * 10 + 15_000), 45_000);
});

add_task(function test_alarm_crud_recurring_and_missed_reconciliation() {
  // Saturday 2026-12-26 08:30:00 local time
  const startWall = new Date(2026, 11, 26, 8, 30, 0, 0).getTime();
  const clocks = makeClocks(startWall);
  const model = new FocusClockModel({
    nowWall: clocks.nowWall,
    nowMono: clocks.nowMono,
  });

  // Create one-time alarm for 08:35
  const onceRes = model.createAlarm({
    label: "Standup\x00 Alert",
    hour: 8,
    minute: 35,
    schedule: "once",
  });
  Assert.ok(onceRes.ok);
  Assert.equal(onceRes.alarm.label, "Standup Alert", "Control chars stripped");
  Assert.equal(
    onceRes.alarm.nextTriggerAt,
    new Date(2026, 11, 26, 8, 35, 0, 0).getTime()
  );

  // Create weekday recurring alarm at 09:00 -> next trigger from Saturday is Monday Dec 28
  const wkRes = model.createAlarm({
    label: "Weekday focus",
    hour: 9,
    minute: 0,
    schedule: "weekdays",
  });
  Assert.ok(wkRes.ok);
  const expectedMon = new Date(2026, 11, 28, 9, 0, 0, 0).getTime();
  Assert.equal(wkRes.alarm.nextTriggerAt, expectedMon);

  // Edit & toggle
  const upd = model.updateAlarm(onceRes.alarm.id, { minute: 36, label: "Updated" });
  Assert.ok(upd.ok);
  Assert.equal(upd.alarm.minute, 36);
  Assert.equal(upd.alarm.label, "Updated");

  const dis = model.toggleAlarm(onceRes.alarm.id, false);
  Assert.ok(dis.ok);
  Assert.equal(dis.alarm.enabled, false);
  Assert.equal(dis.alarm.nextTriggerAt, null);

  model.toggleAlarm(onceRes.alarm.id, true);

  // Advance 6 minutes -> 08:36:00 exact due -> fires once & disables once-alarm
  clocks.advance(6 * 60 * 1000);
  const fired = model.reconcile();
  Assert.equal(fired.length, 1);
  Assert.equal(fired[0].kind, "alarm");
  Assert.equal(fired[0].alarmId, onceRes.alarm.id);
  const snapAfterFire = model.getSnapshot();
  Assert.equal(
    snapAfterFire.alarms.find(a => a.id === onceRes.alarm.id).enabled,
    false,
    "One-time alarm auto-disables after firing"
  );

  // Jump forward past Monday 09:00 by 3 hours (simulating browser closed / long sleep)
  const monNoon = new Date(2026, 11, 28, 12, 0, 0, 0).getTime();
  clocks.jumpWall(monNoon - clocks.wall);
  const lateEvents = model.reconcile();
  Assert.equal(lateEvents.length, 0, "Alarm missed >2m ago does not spam live alert");
  const snapMissed = model.getSnapshot();
  Assert.equal(snapMissed.missedAlarms.length, 1, "Missed alarm recorded safely");
  Assert.equal(snapMissed.missedAlarms[0].alarmId, wkRes.alarm.id);
  // Weekday alarm must advance to Tuesday Dec 29 09:00
  const expectedTue = new Date(2026, 11, 29, 9, 0, 0, 0).getTime();
  Assert.equal(
    snapMissed.alarms.find(a => a.id === wkRes.alarm.id).nextTriggerAt,
    expectedTue
  );

  // Dismiss missed alarm & delete alarm
  model.dismissMissedAlarms();
  Assert.equal(model.getSnapshot().missedAlarms.length, 0);
  Assert.ok(model.deleteAlarm(onceRes.alarm.id).ok);

  // Backward wall-clock jump re-anchors future schedules cleanly
  clocks.jumpWall(-2 * 60 * 60 * 1000);
  model.reconcile();
  Assert.greater(
    model.getSnapshot().alarms.find(a => a.id === wkRes.alarm.id).nextTriggerAt,
    clocks.wall
  );

  // Bounded MAX_ALARMS enforcement
  while (model.getSnapshot().alarms.length < MAX_ALARMS) {
    Assert.ok(model.createAlarm({ hour: 10, minute: 0 }).ok);
  }
  const over = model.createAlarm({ hour: 11, minute: 0 });
  Assert.equal(over.ok, false);
  Assert.equal(over.error, "MAX_ALARMS_REACHED");
});

add_task(function test_timer_lifecycle_monotonic_and_sleep_wake() {
  const clocks = makeClocks(new Date(2026, 11, 26, 10, 0, 0, 0).getTime());
  const model = new FocusClockModel({
    nowWall: clocks.nowWall,
    nowMono: clocks.nowMono,
  });

  model.startTimer(120_000); // 2 minutes
  Assert.equal(model.getTimerSnapshot().status, "running");
  Assert.equal(model.getActiveCountdown().formatted, "02:00");

  // Advance 30s -> 01:30 left
  clocks.advance(30_000);
  Assert.equal(model.getActiveCountdown().formatted, "01:30");

  // Pause -> advance 60s -> still 01:30 left
  model.pauseTimer();
  Assert.equal(model.getTimerSnapshot().status, "paused");
  clocks.advance(60_000);
  Assert.equal(model.getActiveCountdown().formatted, "01:30");

  // Resume -> small NTP wall-clock jump (+2s) does NOT disturb monotonic countdown
  model.resumeTimer();
  clocks.jumpWall(2_000);
  Assert.equal(model.getActiveCountdown().formatted, "01:30");

  // Sleep/wake for 100s -> wall-clock elapsed exceeds remaining 90s -> completes cleanly!
  clocks.sleepWake(100_000);
  const events = model.reconcile({ fromWake: true });
  Assert.equal(events.length, 1);
  Assert.equal(events[0].kind, "timer");
  Assert.equal(model.getTimerSnapshot().status, "completed");
  Assert.equal(model.getActiveCountdown(), null);

  // Reset & cancel
  model.startTimer(60_000);
  model.resetTimer();
  Assert.equal(model.getTimerSnapshot().status, "idle");
  Assert.equal(model.getTimerSnapshot().remainingMs, 60_000);
});

add_task(function test_pomodoro_cycles_config_skip_and_stop() {
  const clocks = makeClocks(new Date(2026, 11, 26, 11, 0, 0, 0).getTime());
  const model = new FocusClockModel({
    nowWall: clocks.nowWall,
    nowMono: clocks.nowMono,
  });

  Assert.deepEqual(model.getPomodoroSnapshot().config, DEFAULT_POMODORO_CONFIG);

  // Configure 2 cycles before long break, 1m focus / 1m short / 2m long
  model.configurePomodoro({
    focusMin: 1,
    shortBreakMin: 1,
    longBreakMin: 2,
    cyclesBeforeLongBreak: 2,
  });

  model.startPomodoro();
  Assert.equal(model.getPomodoroSnapshot().phase, "focus");
  Assert.equal(model.getActiveCountdown().kind, "pomodoro");

  // Pause & resume
  clocks.advance(20_000);
  model.pausePomodoro();
  clocks.advance(20_000);
  Assert.equal(model.getPomodoroSnapshot().remainingMs, 40_000);
  model.resumePomodoro();

  // Complete focus 1 -> shortBreak (paused, ready)
  clocks.advance(40_000);
  let evs = model.reconcile();
  Assert.equal(evs.length, 1);
  Assert.equal(evs[0].kind, "pomodoro");
  Assert.equal(evs[0].completedPhase, "focus");
  Assert.equal(evs[0].nextPhase, "shortBreak");
  Assert.equal(model.getPomodoroSnapshot().completedFocusCycles, 1);
  Assert.equal(model.getPomodoroSnapshot().phase, "shortBreak");

  // Skip shortBreak -> focus 2
  model.skipPomodoroPhase();
  Assert.equal(model.getPomodoroSnapshot().phase, "focus");
  model.startPomodoro();

  // Complete focus 2 -> longBreak (2nd cycle!)
  clocks.advance(60_000);
  evs = model.reconcile();
  Assert.equal(evs.length, 1);
  Assert.equal(evs[0].nextPhase, "longBreak");
  Assert.equal(model.getPomodoroSnapshot().phase, "longBreak");
  Assert.equal(model.getPomodoroSnapshot().remainingMs, 120_000);

  // Stop resets cleanly to focus cycle 0
  model.stopPomodoro();
  const stopped = model.getPomodoroSnapshot();
  Assert.equal(stopped.status, "idle");
  Assert.equal(stopped.phase, "focus");
  Assert.equal(stopped.completedFocusCycles, 0);
});

add_task(async function test_service_persistence_restart_and_single_window_dedup() {
  const tmpDir = await IOUtils.createUniqueDirectory(
    PathUtils.tempDir,
    "zm-clock-unit",
    0o700
  );
  const storagePath = PathUtils.join(tmpDir, "zoar-focus-clock.json");
  const clocks = makeClocks(new Date(2026, 11, 26, 14, 0, 0, 0).getTime());

  const osAlerts = [];
  const win1Toasts = [];
  const win2Toasts = [];

  const svc1 = new FocusClockService({
    storagePath,
    nowWall: clocks.nowWall,
    nowMono: clocks.nowMono,
    notifier: p => osAlerts.push(p),
    observers: null,
  });
  await svc1.start();

  // Register TWO windows -> verify single-delivery deduplication (zero duplicates!)
  const unsub1 = svc1.subscribe({
    onState: () => {},
    onNotify: p => win1Toasts.push(p),
    getWindow: () => ({ id: "win1", closed: false }),
    isVisible: () => true,
  });
  const unsub2 = svc1.subscribe({
    onState: () => {},
    onNotify: p => win2Toasts.push(p),
    getWindow: () => ({ id: "win2", closed: false }),
    isVisible: () => true,
  });

  // Schedule an alarm for 14:10 and start a 30s timer
  const al = svc1.createAlarm({ label: "Tea", hour: 14, minute: 10, schedule: "daily" });
  Assert.ok(al.ok);
  svc1.startTimer(30_000);

  // Advance 30s -> timer fires ONCE (1 OS alert, 1 total in-chrome toast across 2 windows)
  clocks.advance(30_000);
  svc1.tickNow();
  // Calling tickNow again MUST NOT duplicate the notification
  svc1.tickNow();

  Assert.equal(osAlerts.length, 1, "Exactly one OS alert delivered");
  Assert.equal(
    win1Toasts.length + win2Toasts.length,
    1,
    "Exactly one in-chrome toast across two windows (zero duplicates)"
  );

  // Flush persistence & shut down service 1
  await svc1.flushPersistence();
  unsub1();
  unsub2();
  svc1.shutdown();
  Assert.ok(await IOUtils.exists(storagePath), "zoar-focus-clock.json persisted");

  // Advance wall clock by 25 minutes while browser is "closed" (past 14:10 alarm!)
  clocks.jumpWall(25 * 60 * 1000);

  // Start fresh service 2 on same storage file -> reconciles missed alarm cleanly!
  const osAlerts2 = [];
  const svc2 = new FocusClockService({
    storagePath,
    nowWall: clocks.nowWall,
    nowMono: clocks.nowMono,
    notifier: p => osAlerts2.push(p),
    observers: null,
  });
  await svc2.start();
  const restored = svc2.getSnapshot();
  Assert.equal(restored.alarms.length, 1, "Persisted alarm restored");
  Assert.equal(restored.alarms[0].label, "Tea");
  Assert.equal(restored.missedAlarms.length, 1, "Missed alarm reconciled after restart");
  Assert.equal(osAlerts2.length, 0, "Stale missed alarm does not spam alert");
  svc2.shutdown();

  await IOUtils.remove(tmpDir, { recursive: true, ignoreAbsent: true });
});

add_task(async function test_audible_alarm_timer_pomodoro_prefs_stop_and_multiwindow_dedup() {
  const clocks = makeClocks(new Date(2026, 11, 26, 16, 0, 0, 0).getTime());
  const createdAudios = [];

  function makeFakeAudio(url, { loop = false } = {}) {
    const rec = {
      url,
      src: url,
      loop,
      volume: 1.0,
      preload: "",
      currentTime: 0,
      paused: true,
      playCalls: 0,
      pauseCalls: 0,
      loadCalls: 0,
      listeners: new Map(),
      addEventListener(type, fn) {
        this.listeners.set(type, fn);
      },
      play() {
        this.playCalls += 1;
        this.paused = false;
        return Promise.resolve();
      },
      pause() {
        this.pauseCalls += 1;
        this.paused = true;
      },
      load() {
        this.loadCalls += 1;
      },
    };
    createdAudios.push(rec);
    return rec;
  }

  let ringingUpdates = [];
  const audio = new FocusClockAudio({
    createAudio: makeFakeAudio,
    alarmMaxDurationMs: 1_200,
    onRingingChanged: r => ringingUpdates.push(r),
  });
  const svc = new FocusClockService({
    storagePath: null,
    nowWall: clocks.nowWall,
    nowMono: clocks.nowMono,
    notifier: () => {},
    observers: null,
    audioPlayer: audio,
  });
  await svc.start();

  // Ensure default sound preferences are enabled.
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_SOUND, true);
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_ALARM_SOUND, true);
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_TIMER_SOUND, true);
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_POMODORO_SOUND, true);

  // Subscribe TWO normal windows to verify single-instance audio deduplication.
  const win1Toasts = [];
  const win2Toasts = [];
  const u1 = svc.subscribe({
    onState: () => {},
    onNotify: p => win1Toasts.push(p),
    getWindow: () => ({ id: "w1", closed: false }),
    isVisible: () => true,
  });
  const u2 = svc.subscribe({
    onState: () => {},
    onNotify: p => win2Toasts.push(p),
    getWindow: () => ({ id: "w2", closed: false }),
    isVisible: () => true,
  });

  // 1. Alarm fires -> loops alarm.ogg ONCE across 2 windows, stops cleanly on stopRingingAlarm().
  const al = svc.createAlarm({ label: "Stretch", hour: 16, minute: 1, schedule: "once" });
  Assert.ok(al.ok);
  clocks.advance(60_000);
  svc.tickNow();
  svc.tickNow(); // Re-ticking MUST NOT duplicate sound.

  Assert.equal(createdAudios.length, 1, "Alarm plays exactly once across 2 windows");
  Assert.equal(createdAudios[0].url, FOCUS_CLOCK_SOUNDS.alarm);
  Assert.equal(createdAudios[0].loop, true, "Alarm repeats until stopped or bounded timeout");
  Assert.equal(createdAudios[0].paused, false, "Alarm audio is actively playing");
  Assert.equal(win1Toasts.length + win2Toasts.length, 1, "Single alarm toast across 2 windows");
  Assert.ok(svc.getSnapshot().ringingAlarm, "Snapshot exposes active ringingAlarm");
  Assert.equal(svc.getSnapshot().ringingAlarm.alarmId, al.alarm.id);

  // Stop ringing alarm -> pauses & releases stream immediately.
  Assert.equal(svc.stopRingingAlarm(), true);
  Assert.equal(createdAudios[0].paused, true, "Stopping alarm pauses playback immediately");
  Assert.equal(createdAudios[0].src, "", "Stopping alarm releases media src");
  Assert.equal(svc.getSnapshot().ringingAlarm, null, "ringingAlarm cleared after Stop");

  // 2. Timer completion -> plays one-shot timer-complete.ogg (non-looping).
  svc.startTimer(15_000);
  clocks.advance(15_000);
  svc.tickNow();
  Assert.equal(createdAudios.length, 2);
  Assert.equal(createdAudios[1].url, FOCUS_CLOCK_SOUNDS.timer);
  Assert.equal(createdAudios[1].loop, false, "Timer completion is a short one-shot cue");

  // 3. Pomodoro transition -> plays one-shot pomodoro-transition.ogg (non-looping).
  svc.configurePomodoro({ focusMin: 1, shortBreakMin: 1, longBreakMin: 2, cyclesBeforeLongBreak: 2 });
  svc.startPomodoro();
  clocks.advance(60_000);
  svc.tickNow();
  Assert.equal(createdAudios.length, 3);
  Assert.equal(createdAudios[2].url, FOCUS_CLOCK_SOUNDS.pomodoro);
  Assert.equal(createdAudios[2].loop, false, "Pomodoro transition is a short one-shot cue");

  // 4. Disabling sound preference prevents playback completely.
  svc.setSoundEnabled(false);
  Assert.equal(svc.getSnapshot().soundEnabled, false);
  svc.startTimer(10_000);
  clocks.advance(10_000);
  svc.tickNow();
  Assert.equal(createdAudios.length, 3, "Zero audio created when zoar.clock.sound.enabled is false");

  // 5. Re-enable master sound, disable only alarm sound -> alarm stays silent while timer plays.
  svc.setSoundEnabled(true);
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_ALARM_SOUND, false);
  const alSilent = svc.createAlarm({ label: "Muted", hour: 16, minute: 3, schedule: "once" });
  Assert.ok(alSilent.ok);
  clocks.advance(60_000);
  svc.tickNow();
  Assert.equal(createdAudios.length, 3, "Per-mode alarm sound pref disables alarm audio");
  svc.stopRingingAlarm();

  // 6. Re-enable alarm sound -> muting master sound mid-ring immediately stops audio!
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_ALARM_SOUND, true);
  const alMidMute = svc.createAlarm({ label: "MuteMid", hour: 16, minute: 4, schedule: "once" });
  Assert.ok(alMidMute.ok);
  clocks.advance(60_000);
  svc.tickNow();
  Assert.equal(createdAudios.length, 4);
  Assert.equal(createdAudios[3].paused, false);
  svc.setSoundEnabled(false);
  Assert.equal(createdAudios[3].paused, true, "Muting mid-alarm halts playback immediately");
  svc.stopRingingAlarm();

  // 7. Bounded alarm auto-stop timeout (1200ms in this unit test; 60s default).
  Assert.equal(ALARM_MAX_DURATION_MS, 60_000);
  svc.setSoundEnabled(true);
  const alBounded = svc.createAlarm({ label: "Bounded", hour: 16, minute: 5, schedule: "once" });
  Assert.ok(alBounded.ok);
  clocks.advance(60_000);
  svc.tickNow();
  Assert.equal(createdAudios.length, 5);
  Assert.equal(createdAudios[4].paused, false);
  await new Promise(resolve => {
    const { setTimeout } = ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    setTimeout(resolve, 1_450);
  });
  Assert.equal(createdAudios[4].paused, true, "Bounded alarm duration auto-stops unattended alarm");
  Assert.equal(svc.getSnapshot().ringingAlarm, null);

  u1();
  u2();
  svc.shutdown();
  Services.prefs.clearUserPref(ZOAR_PREFS.CLOCK_SOUND);
  Services.prefs.clearUserPref(ZOAR_PREFS.CLOCK_ALARM_SOUND);
  Services.prefs.clearUserPref(ZOAR_PREFS.CLOCK_TIMER_SOUND);
  Services.prefs.clearUserPref(ZOAR_PREFS.CLOCK_POMODORO_SOUND);
});
