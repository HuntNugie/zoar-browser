/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import {
  TabAtlasController,
  canShowAtlas,
} from "moz-src:///browser/components/zoar/ui/tab-atlas/TabAtlasController.sys.mjs";

import { OverlayCoordinator } from "moz-src:///browser/components/zoar/ui/chrome/NativeOverlay.sys.mjs";
import { ZoarTabStrip } from "moz-src:///browser/components/zoar/ui/chrome/ZoarTabStrip.sys.mjs";
import { CommandCenterController } from "moz-src:///browser/components/zoar/ui/command-center/CommandCenterController.sys.mjs";
import { DynamicDockController } from "moz-src:///browser/components/zoar/ui/navigation/DynamicDockController.sys.mjs";
import { RadialSwitcherController } from "moz-src:///browser/components/zoar/ui/navigation/RadialSwitcherController.sys.mjs";

const MARKER = "data-zoar-chrome";
const THEME_PREF = "extensions.activeThemeID";
const DEFAULT_THEME = "default-theme@mozilla.org";
const SUPPORTED_THEMES = new Set([
  DEFAULT_THEME,
  "firefox-compact-light@mozilla.org",
  "firefox-compact-dark@mozilla.org",
]);
const STYLESHEETS = [
  "chrome://browser/content/zoar/tokens.css",
  "chrome://browser/content/zoar/chrome.css",
  "chrome://browser/content/zoar/icons.css",
  "chrome://browser/content/zoar/flex-island.css",
  "chrome://browser/content/zoar/tab-atlas.css",
  "chrome://browser/content/zoar/command-center.css",
  "chrome://browser/content/zoar/dynamic-dock.css",
  "chrome://browser/content/zoar/radial-switcher.css",
];
const SUSPEND_ATTRIBUTES = [
  "customizing",
  "inFullscreen",
  "inDOMFullscreen",
  "taskbartab",
  "theme-image-in-toolbox",
];

export class ZoarChromeController {
  #window;
  #root;
  #toolbox;
  #navBar;
  #islandSurface;
  #islandLifetime;
  #repository;
  #commands;
  #overlays;
  #atlas;
  #commandCenter;
  #dock;
  #radial;
  #tabStrip;
  #signal;
  #accessibilityColors;
  #running = false;
  #customizing = false;
  #marked = false;
  #sheets = [];
  #cleanup = [];

  constructor(window, repository, signal, commands) {
    this.#window = window;
    this.#repository = repository;
    this.#signal = signal;
    this.#commands = commands;
    this.#tabStrip = new ZoarTabStrip(window, commands, error =>
      this.#fallback(error)
    );
  }

  start() {
    const win = this.#window;
    if (
      this.#running ||
      this.#signal.aborted ||
      win.closed ||
      !win.toolbar?.visible ||
      !win.gBrowserInit?.delayedStartupFinished
    ) {
      return;
    }

    const document = win.document;
    this.#root = document.documentElement;
    this.#toolbox = document.getElementById("navigator-toolbox");
    this.#navBar = document.getElementById("nav-bar");
    if (
      document.documentURI !== "chrome://browser/content/browser.xhtml" ||
      this.#root.hasAttribute("taskbartab") ||
      this.#toolbox?.hasAttribute(MARKER) ||
      this.#navBar?.parentElement !== this.#toolbox ||
      !document.getElementById("TabsToolbar") ||
      !win.gURLBar ||
      win.gURLBar !== document.getElementById("urlbar")
    ) {
      return;
    }

    this.#running = true;
    try {
      this.#listen(this.#signal, "abort", this.#stop);
      this.#listen(this.#toolbox, "beforecustomization", () => {
        this.#customizing = true;
        this.#update();
      });
      this.#listen(this.#toolbox, "aftercustomization", () => {
        this.#customizing = false;
        this.#update();
      });
      this.#listen(win, "fullscreen", this.#update);
      this.#listen(win, "MozPointerLockExited", this.#update);
      Services.obs.addObserver(this.#update, "pointer-lock-entered");
      this.#cleanup.push(() =>
        Services.obs.removeObserver(this.#update, "pointer-lock-entered")
      );
      this.#accessibilityColors = win.matchMedia(
        "(forced-colors: active), (prefers-contrast)"
      );
      this.#listen(this.#accessibilityColors, "change", this.#update);

      const observer = new win.MutationObserver(this.#update);
      observer.observe(this.#root, { attributeFilter: SUSPEND_ATTRIBUTES });
      this.#cleanup.push(() => observer.disconnect());

      Services.prefs.addObserver(THEME_PREF, this.#update);
      this.#cleanup.push(() =>
        Services.prefs.removeObserver(THEME_PREF, this.#update)
      );
      this.#cleanup.push(this.#repository.subscribe(this.#update));
      if (this.#commands) {
        this.#cleanup.push(this.#commands.subscribe(this.#updateAtlas));
      }
      this.#update();
    } catch (error) {
      this.#fallback(error);
    }
  }

  #listen(target, type, listener) {
    target.addEventListener(type, listener);
    this.#cleanup.push(() => target.removeEventListener(type, listener));
  }

  #update = () => {
    if (!this.#running || this.#signal.aborted || this.#window.closed) {
      return;
    }
    try {
      const { health } = this.#repository.getSnapshot();
      const canPresent =
        (health === "ready" || health === "recovered") &&
        !this.#customizing &&
        !this.#window.fullScreen &&
        !this.#window.PointerLock?.isActive &&
        !this.#accessibilityColors.matches &&
        !SUSPEND_ATTRIBUTES.some(attr => this.#root.hasAttribute(attr)) &&
        SUPPORTED_THEMES.has(
          Services.prefs.getStringPref(THEME_PREF, DEFAULT_THEME)
        );

      if (!canPresent) {
        this.#unmount();
      } else if (!this.#marked) {
        this.#mount();
      }
    } catch (error) {
      this.#fallback(error);
    }
  };

  loadStyleSheet(uri) {
    this.#window.windowUtils.loadSheetUsingURIString(
      uri,
      Ci.nsIDOMWindowUtils.AUTHOR_SHEET
    );
  }

  #mount() {
    if (this.#toolbox.hasAttribute(MARKER)) {
      throw new Error("Zoar chrome marker is already in use");
    }
    for (const uri of STYLESHEETS) {
      this.#sheets.push(uri);
      this.loadStyleSheet(uri);
    }
    this.#toolbox.setAttribute(MARKER, "");
    this.#marked = true;

    const style = this.#window.getComputedStyle(this.#navBar);
    const urlBarStyle = this.#window.getComputedStyle(this.#window.gURLBar);
    if (
      style.getPropertyValue("--zoar-space-unit").trim() !== "4px" ||
      style.getPropertyValue("--zoar-chrome-stylesheet").trim() !== "mounted" ||
      urlBarStyle.getPropertyValue("--zoar-flex-island-stylesheet").trim() !==
        "mounted"
    ) {
      throw new Error("Zoar chrome styles could not be applied");
    }
    this.#islandSurface = this.#window.document.createXULElement("box");
    this.#islandSurface.id = "zoar-flex-island-surface";
    this.#islandSurface.setAttribute("aria-hidden", "true");
    this.#islandSurface.setAttribute("skipintoolbarset", "true");
    this.#navBar.append(this.#islandSurface);

    const win = this.#window;
    const urlbar = win.gURLBar;
    const { inputField } = urlbar;
    this.#islandLifetime = new win.AbortController();
    const { signal } = this.#islandLifetime;
    const enterSearch = () => this.#navBar.setAttribute("data-zoar-search", "");
    const exitSearch = () => this.#navBar.removeAttribute("data-zoar-search");
    inputField.addEventListener("input", enterSearch, { signal });
    inputField.addEventListener(
      "pointerdown",
      event => {
        if (event.button === 0) {
          enterSearch();
        }
      },
      { signal }
    );
    inputField.addEventListener("blur", exitSearch, { signal });
    win.document.addEventListener(
      "command",
      event => {
        if (event.target.id === "Browser:OpenLocation") {
          enterSearch();
        }
      },
      { signal, capture: true }
    );
    urlbar.addEventListener("SetURI", exitSearch, { signal });
    let resultsWereOpen = urlbar.hasAttribute("open");
    const resultsObserver = new win.MutationObserver(() => {
      const resultsOpen = urlbar.hasAttribute("open");
      if (resultsWereOpen && !resultsOpen) {
        exitSearch();
      }
      resultsWereOpen = resultsOpen;
    });
    resultsObserver.observe(urlbar, { attributeFilter: ["open"] });
    signal.addEventListener("abort", () => resultsObserver.disconnect(), {
      once: true,
    });
    urlbar.addEventListener(
      "keydown",
      event => {
        if (event.key === "Escape" && !event.isComposing) {
          win.queueMicrotask(() => {
            if (!signal.aborted && !urlbar.view.isOpen) {
              exitSearch();
            }
          });
        }
      },
      { signal, capture: true }
    );
    this.#updateAtlas();
  }

  #updateAtlas = () => {
    if (!this.#marked || !this.#commands) {
      return;
    }
    try {
      if (!canShowAtlas(this.#commands.getSnapshot())) {
        this.#unmountNavigation();
      } else if (!this.#atlas) {
        this.#overlays = new OverlayCoordinator();
        this.#atlas = new TabAtlasController(
          this.#window,
          this.#navBar,
          this.#commands,
          error => this.#fallback(error),
          () => this.#commandCenter?.open(),
          this.#overlays,
          () => this.#dock?.open(),
          () => this.#radial?.open()
        );
        this.#atlas.mount();
        this.#tabStrip.mount();
        this.#dock = new DynamicDockController(
          this.#window,
          this.#commands,
          this.#overlays,
          folderId => this.#atlas?.open(folderId),
          () => this.#radial?.open(),
          error => this.#fallback(error)
        );
        this.#dock.mount();
        this.#radial = new RadialSwitcherController(
          this.#window,
          this.#commands,
          this.#overlays,
          error => this.#fallback(error)
        );
        this.#radial.mount();
        this.#commandCenter = new CommandCenterController(
          this.#window,
          this.#navBar,
          this.#commands,
          this.#atlas,
          error => this.#fallback(error),
          this.#overlays,
          () => this.#dock?.open(),
          () => this.#radial?.open()
        );
        this.#commandCenter.mount();
      }
      this.#tabStrip.refresh();
    } catch (error) {
      this.#fallback(error);
    }
  };

  #unmountNavigation() {
    this.#tabStrip.unmount();
    this.#radial?.destroy();
    this.#radial = null;
    this.#dock?.destroy();
    this.#dock = null;
    this.#commandCenter?.destroy();
    this.#commandCenter = null;
    if (this.#atlas) {
      try {
        this.#atlas.destroy();
      } catch (error) {
        console.warn("Zoar could not release the Tab Atlas", error);
      }
      this.#atlas = null;
    }
    this.#overlays?.closeAll();
    this.#overlays = null;
  }

  #unmount() {
    this.#unmountNavigation();
    this.#islandLifetime?.abort();
    this.#islandLifetime = null;
    this.#navBar?.removeAttribute("data-zoar-search");
    this.#islandSurface?.remove();
    this.#islandSurface = null;
    if (this.#marked) {
      this.#toolbox.removeAttribute(MARKER);
      this.#marked = false;
    }
    for (const uri of this.#sheets.splice(0).reverse()) {
      try {
        this.#window.windowUtils.removeSheetUsingURIString(
          uri,
          Ci.nsIDOMWindowUtils.AUTHOR_SHEET
        );
      } catch {
        // A failed load or a destroyed document may have no associated sheet.
      }
    }
  }

  #stop = () => {
    this.#running = false;
    this.#unmount();
    for (const dispose of this.#cleanup.splice(0).reverse()) {
      try {
        dispose();
      } catch (error) {
        console.warn(
          "Zoar chrome could not release a presentation listener",
          error
        );
      }
    }
  };

  #fallback(error) {
    this.#stop();
    console.warn("Zoar chrome fell back to native presentation", error);
  }
}
