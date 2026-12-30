/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const { markOnboardingCompleted } = ChromeUtils.importESModule(
  "moz-src:///browser/components/zoar/ZoarAboutWelcome.sys.mjs"
);
const { ZOAR_SETTINGS_URL, ensureZoarAboutSettingsRegistered } =
  ChromeUtils.importESModule(
    "moz-src:///browser/components/zoar/ZoarAboutSettings.sys.mjs"
  );

const STEP_LABELS = [
  "Step 1 of 4: Welcome, Zero Tab Interface, and Flex Island",
  "Step 2 of 4: Tab Atlas, Workspaces, and Radial Switcher",
  "Step 3 of 4: Focus Clock and Soft Aurora Wave",
  "Step 4 of 4: Local MCP Bridge (Disabled by default)",
];

function initWelcome() {
  const steps = Array.from(document.querySelectorAll(".zw-step"));
  const dots = Array.from(document.querySelectorAll(".zw-dot"));
  const backBtn = document.getElementById("zoar-welcome-back");
  const nextBtn = document.getElementById("zoar-welcome-next");
  const skipBtn = document.getElementById("zoar-welcome-skip");
  const settingsBtn = document.getElementById("zoar-welcome-settings");
  const counterEl = document.getElementById("zoar-welcome-counter");
  const liveEl = document.getElementById("zoar-welcome-live");
  const mcpBadge = document.getElementById("zoar-welcome-mcp-status");

  if (!steps.length || !nextBtn || !skipBtn) {
    return;
  }

  let currentStep = 0;

  // Reflect actual runtime MCP state honestly (always Disabled by default).
  if (mcpBadge) {
    let isolatedOptIn = false;
    try {
      isolatedOptIn = Services.prefs.getBoolPref(
        "zoar.mcp.isolatedTestProfile",
        false
      );
    } catch {
      isolatedOptIn = false;
    }
    mcpBadge.textContent = isolatedOptIn
      ? "Disabled (Isolated opt-in profile)"
      : "Disabled by default";
  }

  function render(index, announce = false) {
    const clamped = Math.max(0, Math.min(steps.length - 1, index));
    currentStep = clamped;

    steps.forEach((sec, idx) => {
      if (idx === clamped) {
        sec.removeAttribute("hidden");
      } else {
        sec.setAttribute("hidden", "hidden");
      }
    });

    dots.forEach((dot, idx) => {
      dot.setAttribute("aria-selected", idx === clamped ? "true" : "false");
      if (idx < clamped) {
        dot.setAttribute("data-completed", "true");
      } else {
        dot.removeAttribute("data-completed");
      }
    });

    if (backBtn) {
      if (clamped > 0) {
        backBtn.removeAttribute("hidden");
      } else {
        backBtn.setAttribute("hidden", "hidden");
      }
    }

    const isLast = clamped === steps.length - 1;
    nextBtn.textContent = isLast ? "Start Browsing" : "Continue";
    if (settingsBtn) {
      if (isLast) {
        settingsBtn.removeAttribute("hidden");
      } else {
        settingsBtn.setAttribute("hidden", "hidden");
      }
    }

    if (counterEl) {
      counterEl.textContent = `Step ${clamped + 1} of ${steps.length}`;
    }
    if (announce && liveEl) {
      liveEl.textContent = STEP_LABELS[clamped] || "";
    }
  }

  function completeAndNavigate(targetUrl) {
    try {
      markOnboardingCompleted();
    } catch (error) {
      console.warn("Could not persist onboarding completion state", error);
    }
    window.location.replace(targetUrl);
  }

  nextBtn.addEventListener("click", () => {
    if (currentStep < steps.length - 1) {
      render(currentStep + 1, true);
    } else {
      completeAndNavigate("about:newtab");
    }
  });

  backBtn?.addEventListener("click", () => {
    if (currentStep > 0) {
      render(currentStep - 1, true);
    }
  });

  skipBtn.addEventListener("click", () => {
    completeAndNavigate("about:newtab");
  });

  settingsBtn?.addEventListener("click", () => {
    ensureZoarAboutSettingsRegistered();
    completeAndNavigate(`${ZOAR_SETTINGS_URL}#ai-agents`);
  });

  dots.forEach(dot => {
    dot.addEventListener("click", () => {
      const target = Number.parseInt(
        dot.getAttribute("data-step-target") || "0",
        10
      );
      if (Number.isInteger(target)) {
        render(target, true);
      }
    });
  });

  window.addEventListener("keydown", event => {
    if (event.defaultPrevented) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      completeAndNavigate("about:newtab");
    } else if (
      event.key === "ArrowRight" &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      if (currentStep < steps.length - 1) {
        event.preventDefault();
        render(currentStep + 1, true);
      }
    } else if (
      event.key === "ArrowLeft" &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      if (currentStep > 0) {
        event.preventDefault();
        render(currentStep - 1, true);
      }
    }
  });

  // Support deep linking to a specific step for verification (about:zoar-welcome#step-4)
  const hashMatch = /^#step-([1-4])$/.exec(window.location.hash || "");
  if (hashMatch) {
    render(Number.parseInt(hashMatch[1], 10) - 1, false);
  } else {
    render(0, false);
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initWelcome, { once: true });
} else {
  initWelcome();
}
