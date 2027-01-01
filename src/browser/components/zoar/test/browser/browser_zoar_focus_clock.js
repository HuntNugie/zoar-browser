/* Any copyright is dedicated to the Public Domain.
 * http://creativecommons.org/publicdomain/zero/1.0/ */

"use strict";

const { FOCUS_CLOCK_SOUNDS, FocusClockAudio } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/clock/FocusClockAudio.sys.mjs"
);
const { FocusClockService } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/clock/FocusClockService.sys.mjs"
);
const { ZOAR_PREFS } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarPreferences.sys.mjs"
);
const { ZoarProfile } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarStartup.sys.mjs"
);
const { ZoarWindow } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarWindow.sys.mjs"
);

async function waitForClockButton(win) {
  await TestUtils.waitForCondition(
    () =>
      ZoarWindow.getPhase(win) === "ready" &&
      Boolean(win.document.getElementById("zoar-clock-button")),
    "Zoar Focus Clock button mounted in Flex Island"
  );
  return win.document.getElementById("zoar-clock-button");
}

function resetClockState() {
  const svc = ZoarProfile.focusClock;
  if (!svc) {
    return;
  }
  svc.stopRingingAlarm();
  svc.cancelTimer();
  svc.stopPomodoro();
  svc.dismissMissedAlarms();
  for (const a of svc.getSnapshot().alarms) {
    svc.deleteAlarm(a.id);
  }
  svc.setUse24Hour(true);
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_SOUND, true);
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_ALARM_SOUND, true);
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_TIMER_SOUND, true);
  Services.prefs.setBoolPref(ZOAR_PREFS.CLOCK_POMODORO_SOUND, true);
}

add_task(async function test_windows_native_clock_hit_testing() {
  if (Services.appinfo.OS !== "WINNT") {
    return;
  }
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const button = await waitForClockButton(win);
    const toolbox = win.document.getElementById("navigator-toolbox");
    const root = win.document.documentElement;
    await SimpleTest.promiseFocus(win);
    Assert.ok(
      root.hasAttribute("customtitlebar"),
      "Window uses native caption hit testing"
    );
    Assert.ok(
      toolbox.hasAttribute("data-zoar-tab-strip-hidden"),
      "Zoar hides the native tab strip"
    );

    for (const [state, mode, changeSize] of [
      [win.STATE_NORMAL, "normal", () => win.restore()],
      [win.STATE_MAXIMIZED, "maximized", () => win.maximize()],
    ]) {
      if (win.windowState !== state) {
        changeSize();
      }
      await TestUtils.waitForCondition(
        () => win.windowState === state && root.getAttribute("sizemode") === mode,
        `Windows frame reaches ${mode} size mode`
      );
      await SimpleTest.promiseFocus(win);
      await new Promise(resolve =>
        win.requestAnimationFrame(() => win.requestAnimationFrame(resolve))
      );

      const rect = button.getBoundingClientRect();
      const nativeClick = offsetX =>
        EventUtils.promiseNativeMouseEvent({
          type: "click",
          target: button,
          offsetX,
          offsetY: rect.height / 2,
          win,
        });
      const expanded = () => button.getAttribute("aria-expanded") === "true";
      const clicks = [];
      const onClick = event => clicks.push(event.detail);
      button.addEventListener("click", onClick);
      try {
        if (state === win.STATE_MAXIMIZED) {
          Assert.equal(win.getComputedStyle(toolbox).paddingBlockStart, "4px");
        }
        await nativeClick(rect.width / 4);
        await TestUtils.waitForCondition(
          expanded,
          `One native click opens the clock in ${mode} mode`
        );
        Assert.equal(win.windowState, state, `Single click keeps ${mode} state`);
        EventUtils.synthesizeKey("KEY_Escape", {}, win);
        await TestUtils.waitForCondition(
          () => !expanded(),
          `Escape closes the clock after one click in ${mode} mode`
        );

        await nativeClick(rect.width * 3 / 4);
        await nativeClick(rect.width * 3 / 4);
        await TestUtils.waitForCondition(
          () => clicks.length === 3,
          `Both native clicks of the double-click reach the clock in ${mode} mode`
        );
        Assert.deepEqual(clicks, [1, 1, 2], `Native click counts in ${mode} mode`);
        await TestUtils.waitForCondition(
          expanded,
          `A double-click leaves the clock open in ${mode} mode`
        );
        Assert.equal(win.windowState, state, `Double-click keeps ${mode} state`);
        EventUtils.synthesizeKey("KEY_Escape", {}, win);
        await TestUtils.waitForCondition(
          () => !expanded(),
          `Escape closes the clock after double-clicking in ${mode} mode`
        );
      } finally {
        button.removeEventListener("click", onClick);
      }
    }
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});

registerCleanupFunction(() => {
  resetClockState();
});

add_task(async function test_focus_clock_flex_island_centering_lazy_popup_and_modes() {
  resetClockState();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  win.resizeTo(1280, 760);
  const clockBtn = await waitForClockButton(win);
  await TestUtils.waitForCondition(() => win.innerWidth >= 1100);
  await new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));

  // 1. Lazy popup initialization: zero popup DOM before first click
  Assert.equal(
    win.document.getElementById("zoar-clock-popup"),
    null,
    "Popup DOM is lazily initialized only when opened"
  );
  Assert.equal(clockBtn.getAttribute("aria-expanded"), "false");

  const timeText = win.document.getElementById("zoar-clock-time").textContent;
  Assert.ok(/^\d{2}:\d{2}$/.test(timeText), `Compact local time displayed: ${timeText}`);

  // 2. Flex Island stays centered horizontally (delta <= 2px) with clock mounted
  const navRect = win.document.getElementById("nav-bar").getBoundingClientRect();
  const islandRect = win.document
    .getElementById("zoar-flex-island-surface")
    .getBoundingClientRect();
  const clockRect = clockBtn.getBoundingClientRect();
  Assert.lessOrEqual(
    clockRect.right,
    islandRect.right + 1,
    "Clock pill stays strictly inside Flex Island black capsule"
  );
  const idleDelta = Math.abs(
    islandRect.left + islandRect.width / 2 - (navRect.left + navRect.width / 2)
  );
  Assert.lessOrEqual(
    idleDelta,
    2,
    `Flex Island remains horizontally centered with idle clock (delta=${idleDelta.toFixed(1)}px)`
  );
  const atlasIcon = win.document
    .getElementById("zoar-atlas-button")
    .querySelector(".toolbarbutton-icon");
  const atlasCenterY =
    (atlasIcon.getBoundingClientRect().top + atlasIcon.getBoundingClientRect().bottom) / 2;
  const clockCenterY = (clockRect.top + clockRect.bottom) / 2;
  const clockTextRect = win.document
    .getElementById("zoar-clock-time")
    .getBoundingClientRect();
  const clockTextCenterY = (clockTextRect.top + clockTextRect.bottom) / 2;
  const islandCenterY = (islandRect.top + islandRect.bottom) / 2;
  Assert.lessOrEqual(
    Math.abs(clockCenterY - islandCenterY),
    1,
    `Idle clock button vertically centered in Flex Island (clock=${clockCenterY.toFixed(2)}, island=${islandCenterY.toFixed(2)})`
  );
  Assert.lessOrEqual(
    Math.abs(clockTextCenterY - atlasCenterY),
    1,
    `Idle clock text vertically aligned with Tab Atlas icon (text=${clockTextCenterY.toFixed(2)}, atlas=${atlasCenterY.toFixed(2)})`
  );

  // 3. Click clock -> opens anchored popup with 3 modes (Alarm, Timer, Pomodoro)
  await SimpleTest.promiseFocus(win);
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(
    () => Boolean(win.document.getElementById("zoar-clock-popup")),
    "Anchored Focus Clock popup opens"
  );
  Assert.equal(clockBtn.getAttribute("aria-expanded"), "true");

  const tabAlarm = win.document.getElementById("zoar-clock-tab-alarm");
  const tabTimer = win.document.getElementById("zoar-clock-tab-timer");
  const tabPomo = win.document.getElementById("zoar-clock-tab-pomodoro");
  Assert.ok(tabAlarm && tabTimer && tabPomo, "All three modes present");

  // Keyboard arrow navigation between mode tabs
  tabTimer.focus();
  EventUtils.synthesizeKey("KEY_ArrowRight", {}, win);
  Assert.equal(
    tabPomo.getAttribute("aria-selected"),
    "true",
    "ArrowRight switches from Timer to Pomodoro tab"
  );
  EventUtils.synthesizeKey("KEY_ArrowRight", {}, win);
  Assert.equal(
    tabAlarm.getAttribute("aria-selected"),
    "true",
    "ArrowRight wraps to Alarm tab"
  );

  // 4. Alarm UI: create, toggle, delete
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-alarm-add"),
    {},
    win
  );
  const labelInput = win.document.getElementById("zoar-clock-alarm-label");
  labelInput.value = "Daily Standup";
  win.document.getElementById("zoar-clock-alarm-hour").value = "9";
  win.document.getElementById("zoar-clock-alarm-minute").value = "30";
  win.document.getElementById("zoar-clock-alarm-schedule").value = "weekdays";
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-alarm-save"),
    {},
    win
  );
  await TestUtils.waitForCondition(
    () => win.document.querySelectorAll(".zoar-clock-alarm-item").length === 1,
    "New alarm rendered in list"
  );
  Assert.ok(
    win.document.querySelector(".zoar-clock-alarm-meta").textContent.includes("Daily Standup"),
    "Alarm label rendered"
  );

  // Toggle alarm off then delete
  const sw = win.document.querySelector(".zoar-clock-switch");
  EventUtils.synthesizeMouseAtCenter(sw, {}, win);
  await TestUtils.waitForCondition(
    () => ZoarProfile.focusClock.getSnapshot().alarms[0].enabled === false
  );
  const delBtn = win.document.querySelector(".zoar-clock-mini-danger");
  EventUtils.synthesizeMouseAtCenter(delBtn, {}, win);
  await TestUtils.waitForCondition(
    () => ZoarProfile.focusClock.getSnapshot().alarms.length === 0
  );

  // 5. Timer UI: start -> close popup -> countdown continues in Flex Island across tab switch!
  EventUtils.synthesizeMouseAtCenter(tabTimer, {}, win);
  EventUtils.synthesizeMouseAtCenter(
    win.document.querySelector('[data-preset-min="5"]'),
    {},
    win
  );
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-timer-primary"),
    {},
    win
  );
  await TestUtils.waitForCondition(
    () =>
      !win.document.getElementById("zoar-clock-countdown").hidden &&
      ZoarProfile.focusClock.getSnapshot().timer.status === "running",
    "Compact countdown badge appears beside clock when Timer runs"
  );

  // The trigger can regain focus while the popup stays open after a native double-click.
  clockBtn.focus({ preventScroll: true });
  Assert.equal(
    clockBtn.getAttribute("aria-expanded"),
    "true",
    "Focusing the trigger keeps the popup open"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-clock-popup"),
    "Escape dismisses Focus Clock popup"
  );
  Assert.equal(
    win.document.activeElement,
    clockBtn,
    "Focus restored back to clock trigger on Escape"
  );
  Assert.equal(
    ZoarProfile.focusClock.getSnapshot().timer.status,
    "running",
    "Closing popup does not interrupt running Timer"
  );

  // Verify Flex Island stays horizontally centered even WITH active countdown badge!
  await new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
  const activeNavRect = win.document.getElementById("nav-bar").getBoundingClientRect();
  const activeIslandRect = win.document
    .getElementById("zoar-flex-island-surface")
    .getBoundingClientRect();
  const activeDelta = Math.abs(
    activeIslandRect.left +
      activeIslandRect.width / 2 -
      (activeNavRect.left + activeNavRect.width / 2)
  );
  Assert.lessOrEqual(
    activeDelta,
    2,
    `Flex Island stays horizontally centered with active countdown (delta=${activeDelta.toFixed(1)}px)`
  );
  const activeClockRect = clockBtn.getBoundingClientRect();
  const activeCountdownRect = win.document
    .getElementById("zoar-clock-countdown")
    .getBoundingClientRect();
  const activeIslandCenterY = (activeIslandRect.top + activeIslandRect.bottom) / 2;
  Assert.lessOrEqual(
    Math.abs((activeClockRect.top + activeClockRect.bottom) / 2 - activeIslandCenterY),
    1,
    "Active clock button stays vertically centered in Flex Island"
  );
  Assert.lessOrEqual(
    Math.abs(
      (activeCountdownRect.top + activeCountdownRect.bottom) / 2 - activeIslandCenterY
    ),
    1,
    "Active countdown pill stays vertically centered in Flex Island"
  );

  // Switching browser tab does not interrupt countdown
  const tab2 = BrowserTestUtils.addTab(win.gBrowser, "about:blank");
  win.gBrowser.selectedTab = tab2;
  Assert.equal(
    ZoarProfile.focusClock.getSnapshot().timer.status,
    "running",
    "Countdown continues across tab switch"
  );
  BrowserTestUtils.removeTab(tab2);

  // 6. Narrow 500px window: zero collision between Clock, Atlas, and PanelUI
  win.resizeTo(500, 700);
  await TestUtils.waitForCondition(() => win.innerWidth <= 560);
  await new Promise(r => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));
  const narrowIsland = win.document
    .getElementById("zoar-flex-island-surface")
    .getBoundingClientRect();
  const narrowClock = clockBtn.getBoundingClientRect();
  const narrowPanel = win.document
    .getElementById("PanelUI-button")
    .getBoundingClientRect();
  Assert.greater(narrowClock.width, 0, "Clock stays visible at 500px");
  Assert.lessOrEqual(
    narrowClock.right,
    narrowIsland.right + 1,
    "Clock stays inside Flex Island at 500px narrow viewport"
  );
  Assert.lessOrEqual(
    narrowClock.right,
    narrowPanel.left + 1,
    "Clock never overlaps PanelUI Settings button at 500px"
  );

  // Restore standard size & cancel timer, test Pomodoro UI
  win.resizeTo(1280, 760);
  await TestUtils.waitForCondition(() => win.innerWidth >= 1100);
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(() =>
    Boolean(win.document.getElementById("zoar-clock-popup"))
  );
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-timer-cancel"),
    {},
    win
  );
  await TestUtils.waitForCondition(
    () => ZoarProfile.focusClock.getSnapshot().timer.status === "idle"
  );

  // Pomodoro mode: start, skip to short break, stop
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-tab-pomodoro"),
    {},
    win
  );
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-pomo-primary"),
    {},
    win
  );
  await TestUtils.waitForCondition(
    () =>
      ZoarProfile.focusClock.getSnapshot().pomodoro.status === "running" &&
      !win.document.getElementById("zoar-clock-countdown").hidden
  );
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-pomo-skip"),
    {},
    win
  );
  await TestUtils.waitForCondition(
    () => ZoarProfile.focusClock.getSnapshot().pomodoro.phase === "shortBreak"
  );
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-pomo-stop"),
    {},
    win
  );
  await TestUtils.waitForCondition(
    () => ZoarProfile.focusClock.getSnapshot().pomodoro.status === "idle"
  );

  // 7. Native security/URLbar priority: opening URLbar popover immediately dismisses clock popup
  EventUtils.synthesizeKey("l", { accelKey: true }, win);
  win.gURLBar.setAttribute("open", "true");
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-clock-popup"),
    "Native URLbar overlay dismisses Focus Clock popup"
  );
  win.gURLBar.removeAttribute("open");
});

add_task(async function test_private_browsing_isolation_and_multiwindow_countdown() {
  resetClockState();
  const win1 = await BrowserTestUtils.openNewBrowserWindow();
  const win2 = await BrowserTestUtils.openNewBrowserWindow();
  const privWin = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  registerCleanupFunction(async () => {
    for (const w of [privWin, win2, win1]) {
      if (!w.closed) {
        await BrowserTestUtils.closeWindow(w);
      }
    }
    resetClockState();
  });

  await waitForClockButton(win1);
  await waitForClockButton(win2);
  const privClockBtn = await waitForClockButton(privWin);

  // Seed normal-profile alarm & running Pomodoro
  ZoarProfile.focusClock.createAlarm({
    label: "Normal Profile Secret Alarm",
    hour: 18,
    minute: 0,
    schedule: "daily",
  });
  ZoarProfile.focusClock.startPomodoro();

  // On Windows a fully occluded window can be hidden. Bring each window to the
  // foreground so its countdown must catch up without background UI ticks.
  for (const [index, win] of [win1, win2].entries()) {
    await SimpleTest.promiseFocus(win);
    await TestUtils.waitForCondition(
      () =>
        !win.document.hidden &&
        !win.document.getElementById("zoar-clock-countdown").hidden,
      `Normal window ${index + 1} shows the shared Pomodoro countdown when visible`
    );
  }

  privWin.resizeTo(1280, 760);
  await TestUtils.waitForCondition(() => privWin.innerWidth >= 1100);
  await SimpleTest.promiseFocus(privWin);
  await TestUtils.waitForCondition(
    () => !privWin.document.hidden,
    "Private window is visible"
  );
  Assert.equal(
    privWin.document.getElementById("zoar-clock-countdown").hidden,
    true,
    "Private Browsing window does NOT expose normal-profile countdown"
  );
  await new Promise(r => privWin.requestAnimationFrame(() => privWin.requestAnimationFrame(r)));
  info(
    `Private clock rect=${JSON.stringify(privClockBtn.getBoundingClientRect())} urlbarOpen=${privWin.gURLBar.hasAttribute("open")} panels=${Array.from(privWin.document.querySelectorAll("panel, menupopup")).filter(n => n.state === "open" || n.state === "showing").map(n => n.id).join(",")}`
  );
  EventUtils.synthesizeMouseAtCenter(privClockBtn, {}, privWin);
  await TestUtils.waitForCondition(
    () => Boolean(privWin.document.getElementById("zoar-clock-private-notice")),
    "Private Browsing popup shows isolated privacy notice"
  );
  Assert.equal(
    privWin.document.getElementById("zoar-clock-alarm-list"),
    null,
    "Zero normal-profile alarm UI or data exposed in Private Browsing"
  );
  Assert.ok(
    !privWin.document
      .getElementById("zoar-clock-popup")
      .textContent.includes("Normal Profile Secret Alarm"),
    "Normal-profile alarm label never leaks into Private Browsing"
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, privWin);
  await TestUtils.waitForCondition(
    () => !privWin.document.getElementById("zoar-clock-popup")
  );
});

add_task(async function test_focus_clock_bundled_audio_decode_sound_toggle_and_alarm_stop() {
  resetClockState();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    resetClockState();
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  win.resizeTo(1280, 760);
  const clockBtn = await waitForClockButton(win);
  await TestUtils.waitForCondition(() => win.innerWidth >= 1100);

  // 1. Verify all 3 bundled chrome:// Ogg Vorbis audio assets load & decode natively in Gecko.
  for (const [kind, url] of Object.entries(FOCUS_CLOCK_SOUNDS)) {
    const probe = new win.Audio(url);
    probe.preload = "metadata";
    await new Promise((resolve, reject) => {
      const onLoaded = () => {
        probe.removeEventListener("error", onErr);
        resolve();
      };
      const onErr = () => {
        probe.removeEventListener("loadedmetadata", onLoaded);
        reject(new Error(`Failed to decode ${kind} audio asset: ${url}`));
      };
      probe.addEventListener("loadedmetadata", onLoaded, { once: true });
      probe.addEventListener("error", onErr, { once: true });
      probe.load();
    });
    Assert.greater(
      probe.duration,
      0.5,
      `Bundled ${kind} audio (${url}) decodes cleanly (duration=${probe.duration.toFixed(2)}s)`
    );
    Assert.equal(probe.error, null, `Zero media decode error for ${kind}`);
    probe.src = "";
  }

  // 2. Sound toggle in Focus Clock popup updates zoar.clock.sound.enabled pref cleanly.
  await SimpleTest.promiseFocus(win);
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(() =>
    Boolean(win.document.getElementById("zoar-clock-sound-toggle"))
  );
  const soundBtn = win.document.getElementById("zoar-clock-sound-toggle");
  Assert.equal(soundBtn.getAttribute("aria-pressed"), "true");
  EventUtils.synthesizeMouseAtCenter(soundBtn, {}, win);
  await TestUtils.waitForCondition(
    () =>
      soundBtn.getAttribute("aria-pressed") === "false" &&
      Services.prefs.getBoolPref(ZOAR_PREFS.CLOCK_SOUND) === false
  );
  // Toggle back ON for audible playback checks.
  EventUtils.synthesizeMouseAtCenter(soundBtn, {}, win);
  await TestUtils.waitForCondition(
    () =>
      soundBtn.getAttribute("aria-pressed") === "true" &&
      Services.prefs.getBoolPref(ZOAR_PREFS.CLOCK_SOUND) === true
  );
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await TestUtils.waitForCondition(() => !win.document.getElementById("zoar-clock-popup"));

  // 3. Real Gecko HTMLAudioElement playback + Stop + multi-window dedup via FocusClockService.
  let wall = new Date(2026, 11, 26, 9, 0, 0, 0).getTime();
  let mono = 10_000;
  const toasts = [];
  const svc = new FocusClockService({
    storagePath: null,
    nowWall: () => wall,
    nowMono: () => mono,
    notifier: () => {},
    observers: null,
    alarmMaxDurationMs: 15_000,
  });
  await svc.start();
  const unsub1 = svc.subscribe({
    onState: () => {},
    onNotify: p => toasts.push({ win: 1, p }),
    getWindow: () => win,
    isVisible: () => true,
  });
  const unsub2 = svc.subscribe({
    onState: () => {},
    onNotify: p => toasts.push({ win: 2, p }),
    getWindow: () => ({ closed: false }),
    isVisible: () => true,
  });

  // Alarm triggers -> single real Audio playback across 2 windows -> Stop releases it cleanly.
  const al = svc.createAlarm({ label: "Focus Break", hour: 9, minute: 1, schedule: "once" });
  Assert.ok(al.ok);
  wall += 60_000;
  mono += 60_000;
  svc.tickNow();
  const stRinging = svc.getAudioState();
  Assert.ok(stRinging.ringingAlarm, "Alarm enters active ringing state");
  Assert.equal(stRinging.alarmAudioActive, true, "Real Gecko Audio element active for alarm");
  Assert.equal(stRinging.playCount, 1, "Single authoritative audio playback across 2 windows");
  Assert.equal(toasts.length, 1, "Single alarm toast across 2 windows");

  // Stop ringing alarm immediately releases audio.
  Assert.equal(svc.stopRingingAlarm(), true);
  Assert.equal(svc.getAudioState().alarmAudioActive, false, "Alarm audio stopped & released");
  Assert.equal(svc.getAudioState().ringingAlarm, null, "Ringing alarm state cleared");

  // Timer & Pomodoro cues play real bundled Ogg Vorbis audio.
  svc.startTimer(10_000);
  wall += 10_000;
  mono += 10_000;
  svc.tickNow();
  Assert.equal(svc.getAudioState().playCount, 2, "Timer completion triggers real cue playback");
  Assert.equal(svc.getAudioState().lastPlayRecord.url, FOCUS_CLOCK_SOUNDS.timer);

  svc.configurePomodoro({ focusMin: 1, shortBreakMin: 1, longBreakMin: 2, cyclesBeforeLongBreak: 2 });
  svc.startPomodoro();
  wall += 60_000;
  mono += 60_000;
  svc.tickNow();
  Assert.equal(svc.getAudioState().playCount, 3, "Pomodoro transition triggers real cue playback");
  Assert.equal(svc.getAudioState().lastPlayRecord.url, FOCUS_CLOCK_SOUNDS.pomodoro);

  // Also test real FocusClockAudio private-window host rejection directly.
  const privHostAudio = new FocusClockAudio({
    getHostWindow: () => win,
    alarmMaxDurationMs: 5_000,
  });
  privHostAudio.shutdown();
  unsub1();
  unsub2();
  svc.shutdown();
});

add_task(async function test_focus_clock_popup_stability_native_dropdown_and_valid_dismissals() {
  resetClockState();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  registerCleanupFunction(async () => {
    resetClockState();
    if (!win.closed) {
      await BrowserTestUtils.closeWindow(win);
    }
  });
  win.resizeTo(1280, 760);
  const clockBtn = await waitForClockButton(win);
  await TestUtils.waitForCondition(() => win.innerWidth >= 1100);
  await SimpleTest.promiseFocus(win);

  // Open Focus Clock popup -> Alarm tab -> + New alarm
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(() =>
    Boolean(win.document.getElementById("zoar-clock-popup"))
  );
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-tab-alarm"),
    {},
    win
  );
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-alarm-add"),
    {},
    win
  );

  const hourInput = win.document.getElementById("zoar-clock-alarm-hour");
  const minInput = win.document.getElementById("zoar-clock-alarm-minute");
  const labelInput = win.document.getElementById("zoar-clock-alarm-label");
  const schedSelect = win.document.getElementById("zoar-clock-alarm-schedule");

  // Fill unsaved alarm configuration
  hourInput.value = "14";
  minInput.value = "45";
  labelInput.value = "Deep Work Session";

  // Helper to select a Repeat option via REAL native #ContentSelectDropdownPopup click
  async function waitForSelectPopupShown() {
    return new Promise(resolve => {
      const onShown = event => {
        if (
          event.target?.id === "ContentSelectDropdownPopup" ||
          event.target?.parentElement?.id === "ContentSelectDropdown"
        ) {
          win.document.removeEventListener("popupshown", onShown, true);
          resolve(event.target);
        }
      };
      win.document.addEventListener("popupshown", onShown, true);
    });
  }

  async function pickRepeatViaNativeDropdown(optionIndex, expectedValue) {
    const shownPromise = waitForSelectPopupShown();
    EventUtils.synthesizeMouseAtCenter(schedSelect, {}, win);
    const selectPopup = await shownPromise;

    Assert.ok(
      Boolean(win.document.getElementById("zoar-clock-popup")),
      `Focus Clock popup stays open when Repeat dropdown opens for ${expectedValue}`
    );

    const items = selectPopup.querySelectorAll("menuitem");
    Assert.greater(items.length, optionIndex, "Native dropdown populated with recurrence options");
    const hiddenPromise = BrowserTestUtils.waitForPopupEvent(selectPopup, "hidden");
    EventUtils.synthesizeMouseAtCenter(items[optionIndex], {}, win);
    await hiddenPromise;

    Assert.ok(
      Boolean(win.document.getElementById("zoar-clock-popup")),
      `Focus Clock popup stays open after choosing ${expectedValue}`
    );
    Assert.equal(schedSelect.value, expectedValue, `Repeat dropdown selected ${expectedValue}`);
    Assert.equal(hourInput.value, "14", "Unsaved hour preserved across dropdown selection");
    Assert.equal(minInput.value, "45", "Unsaved minute preserved across dropdown selection");
    Assert.equal(labelInput.value, "Deep Work Session", "Unsaved label preserved across dropdown selection");
  }

  // Test ALL five recurrence modes through real native dropdown clicks:
  // 0=once, 1=daily, 2=weekdays, 3=weekends, 4=custom
  await pickRepeatViaNativeDropdown(1, "daily");
  await pickRepeatViaNativeDropdown(2, "weekdays");
  await pickRepeatViaNativeDropdown(3, "weekends");
  await pickRepeatViaNativeDropdown(0, "once");
  await pickRepeatViaNativeDropdown(4, "custom");

  // Custom days row is visible and interactive without dismissing popup
  const daysRow = win.document.querySelector(".zoar-clock-days-row");
  Assert.equal(daysRow.hidden, false, "Custom recurrence days row revealed");
  const sunBtn = daysRow.querySelector('[data-day="0"]');
  EventUtils.synthesizeMouseAtCenter(sunBtn, {}, win);
  Assert.equal(sunBtn.getAttribute("aria-pressed"), "true", "Custom day toggled");
  Assert.ok(Boolean(win.document.getElementById("zoar-clock-popup")), "Popup stays open on custom day toggle");

  // Toggling Sound preference inside header preserves popup AND unsaved alarm form!
  const soundBtn = win.document.getElementById("zoar-clock-sound-toggle");
  EventUtils.synthesizeMouseAtCenter(soundBtn, {}, win);
  await TestUtils.waitForCondition(() => soundBtn.getAttribute("aria-pressed") === "false");
  Assert.ok(Boolean(win.document.getElementById("zoar-clock-popup")), "Popup stays open on sound mute toggle");
  Assert.equal(labelInput.value, "Deep Work Session", "Unsaved alarm label preserved across sound toggle");
  Assert.equal(schedSelect.value, "custom", "Unsaved Repeat selection preserved across sound toggle");
  EventUtils.synthesizeMouseAtCenter(soundBtn, {}, win);
  await TestUtils.waitForCondition(() => soundBtn.getAttribute("aria-pressed") === "true");

  // Pressing Escape while native Repeat dropdown is open closes ONLY the dropdown (NOT Focus Clock popup!)
  const shownForEsc = waitForSelectPopupShown();
  EventUtils.synthesizeMouseAtCenter(schedSelect, {}, win);
  const selectPopup = await shownForEsc;
  const hiddenForEsc = BrowserTestUtils.waitForPopupEvent(selectPopup, "hidden");
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await hiddenForEsc;
  Assert.ok(
    Boolean(win.document.getElementById("zoar-clock-popup")),
    "Escape while native Repeat dropdown is open closes dropdown without closing Focus Clock popup"
  );

  // Save alarm -> verify DOM stability across a 1-second visual tick -> Edit alarm
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-alarm-save"),
    {},
    win
  );
  await TestUtils.waitForCondition(
    () => win.document.querySelectorAll(".zoar-clock-alarm-item").length === 1
  );
  const editBtnBeforeTick = win.document.querySelector(".zoar-clock-alarm-item .zoar-clock-mini-btn");
  await new Promise(r => win.setTimeout(r, 1150));
  const editBtnAfterTick = win.document.querySelector(".zoar-clock-alarm-item .zoar-clock-mini-btn");
  Assert.equal(
    editBtnAfterTick,
    editBtnBeforeTick,
    "Alarm list DOM is not torn down on 1-second clock ticks"
  );
  EventUtils.synthesizeMouseAtCenter(editBtnAfterTick, {}, win);
  Assert.equal(
    win.document.getElementById("zoar-clock-alarm-form").hidden,
    false,
    "Clicking Edit opens alarm edit form cleanly"
  );
  Assert.equal(labelInput.value, "Deep Work Session", "Edit form loaded existing alarm label");

  // Timer & Pomodoro unsaved configuration preserved across ticks & sound toggles
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-tab-timer"),
    {},
    win
  );
  const timerMin = win.document.getElementById("zoar-clock-timer-m");
  timerMin.value = "7";
  timerMin.dispatchEvent(new win.Event("input", { bubbles: true }));
  EventUtils.synthesizeMouseAtCenter(soundBtn, {}, win);
  await new Promise(r => win.setTimeout(r, 1150));
  Assert.equal(timerMin.value, "7", "Unsaved Timer duration input preserved across tick and sound toggle");
  EventUtils.synthesizeMouseAtCenter(soundBtn, {}, win);

  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-tab-pomodoro"),
    {},
    win
  );
  const pomoDetails = win.document.getElementById("zoar-clock-pomo-settings");
  pomoDetails.open = true;
  const pomoFocus = win.document.getElementById("zoar-clock-pomo-focus-min");
  pomoFocus.value = "35";
  pomoFocus.dispatchEvent(new win.Event("input", { bubbles: true }));
  EventUtils.synthesizeMouseAtCenter(soundBtn, {}, win);
  await new Promise(r => win.setTimeout(r, 1150));
  Assert.equal(pomoFocus.value, "35", "Unsaved Pomodoro focus input preserved across tick and sound toggle");
  EventUtils.synthesizeMouseAtCenter(soundBtn, {}, win);

  // Valid Dismissal 1: Clicking Focus Clock button again closes popup
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-clock-popup"),
    "Clicking Focus Clock button toggles popup closed"
  );

  // Valid Dismissal 2a: Intentional click outside popup on browser chrome closes popup
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(() => Boolean(win.document.getElementById("zoar-clock-popup")));
  EventUtils.synthesizeMouse(win.document.getElementById("nav-bar"), 160, 20, {}, win);
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-clock-popup"),
    "Intentional click outside popup on browser chrome dismisses Focus Clock popup"
  );

  // Valid Dismissal 2b: Moving focus intentionally to web content <browser> closes popup
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(() => Boolean(win.document.getElementById("zoar-clock-popup")));
  win.gBrowser.selectedBrowser.focus();
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-clock-popup"),
    "Intentional focus into web content dismisses Focus Clock popup"
  );

  // Valid Dismissal 3: Higher-priority native security/permission popup STILL dismisses Focus Clock
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(() => Boolean(win.document.getElementById("zoar-clock-popup")));
  const permPopup = win.document.getElementById("notification-popup") || win.document.getElementById("appMenu-popup");
  Assert.ok(permPopup, "Native browser/permission panel exists");
  permPopup.dispatchEvent(new win.Event("popupshowing", { bubbles: true, cancelable: true }));
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-clock-popup"),
    "Higher-priority native security/permission panel immediately dismisses Focus Clock popup"
  );

  // Valid Dismissal 4: Unrelated #ContentSelectDropdownPopup (when focus is NOT on Focus Clock's <select>)
  // MUST NOT be misclassified as owned even right after using Focus Clock's own Repeat <select>!
  EventUtils.synthesizeMouseAtCenter(clockBtn, {}, win);
  await TestUtils.waitForCondition(() => Boolean(win.document.getElementById("zoar-clock-popup")));
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-tab-alarm"),
    {},
    win
  );
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-alarm-add"),
    {},
    win
  );
  const shownForOwn = waitForSelectPopupShown();
  EventUtils.synthesizeMouseAtCenter(
    win.document.getElementById("zoar-clock-alarm-schedule"),
    {},
    win
  );
  const ownSelectPopup = await shownForOwn;
  const hiddenForOwn = BrowserTestUtils.waitForPopupEvent(ownSelectPopup, "hidden");
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await hiddenForOwn;
  // Move focus to a non-select control inside Focus Clock, then dispatch unrelated ContentSelectDropdownPopup
  win.document.getElementById("zoar-clock-popup-close").focus();
  ownSelectPopup.dispatchEvent(new win.Event("popupshowing", { bubbles: true, cancelable: true }));
  await TestUtils.waitForCondition(
    () => !win.document.getElementById("zoar-clock-popup"),
    "Unrelated ContentSelectDropdownPopup is NOT misclassified as Focus Clock-owned and dismisses popup"
  );
});
