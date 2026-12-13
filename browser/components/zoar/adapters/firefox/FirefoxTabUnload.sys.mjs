/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "resource:///modules/sessionstore/SessionStore.sys.mjs",
  webrtcUI: "resource:///modules/webrtcUI.sys.mjs",
});

const PREPARATION_TIMEOUT_MS = 10_000;
const TAB_PROTECTIONS = [
  ["pinned", "pinned"],
  ["multiselected", "multiselected"],
  ["undiscardable", "undiscardable"],
  ["pictureinpicture", "picture-in-picture"],
  ["sharing", "sharing"],
  ["soundplaying", "media"],
  ["activemedia-blocked", "media"],
  ["busy", "loading"],
  ["pending", "restoring"],
];

export function getUnloadBlocker(tabbrowser, tab) {
  const window = tab.ownerDocument.defaultView;
  if (window?.closed || !window) {
    return "window-unavailable";
  }
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(window)) {
    return "private";
  }
  if (tabbrowser.selectedTab === tab || tab.selected || tab.splitview) {
    return "selected";
  }
  for (const [attribute, reason] of TAB_PROTECTIONS) {
    if (tab.hasAttribute(attribute)) {
      return reason;
    }
  }
  if (
    !tab.linkedPanel ||
    !tab.isConnected ||
    tab.closing ||
    tab.hasAttribute("crashed")
  ) {
    return "browser-unavailable";
  }

  const browser = tab.linkedBrowser;
  const context = browser?.browsingContext;
  const document = context?.currentWindowGlobal;
  if (
    !browser?.isConnected ||
    !browser.isRemoteBrowser ||
    !document ||
    !browser.currentURI ||
    !browser.webProgress
  ) {
    return "browser-unavailable";
  }
  if (
    browser.webProgress.isLoadingDocument ||
    lazy.SessionStore.isTabRestoring(tab)
  ) {
    return "loading";
  }
  if (
    window.document.documentElement.hasAttribute("window-modal-open") ||
    browser.hasAttribute("tabDialogShowing") ||
    tab._pendingPermitUnload
  ) {
    return "dialog";
  }
  if (browser.hasBeforeUnload) {
    return "beforeunload";
  }
  const { camera, microphone, screen } = tabbrowser.getTabSharingState(tab);
  if (
    camera ||
    microphone ||
    screen ||
    lazy.webrtcUI.browserHasStreams(browser) ||
    document.hasActivePeerConnections()
  ) {
    return "sharing";
  }
  const media = context.mediaController;
  if (media?.isPlaying || media?.isAudible) {
    return "media";
  }
  return null;
}

export async function waitForPreparation(
  flush,
  signal,
  preparation,
  timeout = PREPARATION_TIMEOUT_MS
) {
  const complete = Promise.resolve(flush)
    .then(
      () => "prepared",
      () => "prepare-failed"
    )
    .finally(() => {
      preparation.pending = null;
    });
  preparation.pending = complete;

  const { promise: cancelled, resolve } = Promise.withResolvers();
  const abort = () => resolve("closed");
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) {
    abort();
  }
  const timer = setTimeout(() => resolve("prepare-timeout"), timeout);
  try {
    return await Promise.race([complete, cancelled]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
