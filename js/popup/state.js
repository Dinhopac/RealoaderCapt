(function (globalScope) {
  "use strict";

  function findMonitor(monitors, activeUrl) {
    if (!Array.isArray(monitors) || !activeUrl) return -1;
    return monitors.findIndex((monitor) =>
      ReloaderCapt.isSamePage(activeUrl, monitor.url, monitor.matchMode)
    );
  }

  function computeInitialIntervalSeconds(config) {
    if (config.randomInterval && config.minSec && config.maxSec) {
      const min = Math.ceil(Number(config.minSec));
      const max = Math.floor(Number(config.maxSec));
      if (max >= min && min >= 1) {
        return Math.floor(Math.random() * (max - min + 1)) + min;
      }
    }
    const base = ReloaderCapt.safeNumber(config.intervalSec, 25, 1);
    if (config.antiBlockJitter) {
      const variation = Math.max(1, Math.round(base * 0.25));
      const min = Math.max(2, base - variation);
      const max = base + variation;
      return Math.floor(Math.random() * (max - min + 1)) + min;
    }
    return base;
  }

  function upsertMonitor(monitors, index, activeTab, patch) {
    if (index > -1) {
      Object.assign(monitors[index], {
        ...patch,
        tabId: activeTab?.id ?? monitors[index].tabId,
        url: activeTab?.url || monitors[index].url
      });
      return monitors[index];
    }

    let fallbackName = "Página";
    if (activeTab?.url) {
      try {
        fallbackName = new URL(activeTab.url).hostname;
      } catch {
        fallbackName = "Página";
      }
    }

    const monitor = {
      id: Date.now().toString(),
      tabId: activeTab?.id ?? null,
      name: activeTab?.title || fallbackName,
      url: activeTab?.url || "",
      matchMode: "exact",
      intervalSec: 25,
      maxChecks: 0,
      reloadMode: "normal",
      stealthMode: false,
      condition: "any_change",
      soundType: "chime",
      excludeSelector: "",
      targets: [],
      watchlistMode: "found",
      watchlistItems: [],
      changeHistory: [],
      alertSlides: [],
      status: "paused",
      vigiaActive: false,
      keywordMonitorPaused: true,
      liveDomWatchEnabled: true,
      pauseOnCaptcha: true,
      pauseOnUserActivity: false,
      stopOnTrigger: false,
      focusTabOnAlert: false,
      autoClickOnMatch: false,
      autoClickNewTab: false,
      notifyExternal: true,
      cooldownLevel: 0,
      cooldownUntil: null,
      checks: 0,
      ...patch
    };
    monitors.push(monitor);
    return monitor;
  }

  function getRemainingSeconds(monitor) {
    if (!monitor) return 25;
    if (monitor.status === "running" && monitor.nextReloadAt) {
      return Math.max(0, Math.ceil((monitor.nextReloadAt - Date.now()) / 1000));
    }
    return ReloaderCapt.safeNumber(monitor.intervalSec, 25);
  }

  function getFormConfig(documentRef) {
    const minSec = ReloaderCapt.safeNumber(documentRef.getElementById("minSec")?.value, 0, 0);
    const maxSec = ReloaderCapt.safeNumber(documentRef.getElementById("maxSec")?.value, 0, 0);
    const reloadMode = documentRef.getElementById("reloadMode")?.value || "normal";
    const matchMode = documentRef.getElementById("matchMode")?.value || "exact";

    return {
      intervalSec: ReloaderCapt.safeNumber(documentRef.getElementById("intervalSec")?.value, 25),
      minSec,
      maxSec,
      maxChecks: ReloaderCapt.safeNumber(documentRef.getElementById("maxChecks")?.value, 0, 0),
      randomInterval: Boolean(minSec > 0 && maxSec > minSec),
      antiBlockJitter: documentRef.getElementById("antiBlockJitter")?.checked === true,
      reloadMode,
      stealthMode: reloadMode === "stealth",
      matchMode,
      pauseOnCaptcha: documentRef.getElementById("pauseOnCaptcha")?.checked !== false,
      pauseOnUserActivity: documentRef.getElementById("pauseOnUserActivity")?.checked === true,
      liveDomWatchEnabled: documentRef.getElementById("liveDomWatchEnabled")?.checked !== false,
      stopOnTrigger: documentRef.getElementById("stopOnTrigger")?.checked === true,
      focusTabOnAlert: documentRef.getElementById("focusTabOnAlert")?.checked === true,
      autoClickOnMatch: documentRef.getElementById("autoClickOnMatch")?.checked === true,
      autoClickNewTab: documentRef.getElementById("wl-new-tab")?.checked === true,
      notifyExternal: documentRef.getElementById("notifyExternal")?.checked !== false,
      vigiaActive:
        documentRef.getElementById("vigia-toggle-btn")?.dataset.vigiaActive === "true",
      keyword: documentRef.getElementById("keyword")?.value.trim() || "",
      selector: documentRef.getElementById("selector")?.value.trim() || "",
      excludeSelector: documentRef.getElementById("excludeSelector")?.value.trim() || "",
      condition: documentRef.getElementById("condition")?.value || "any_change",
      soundType: documentRef.getElementById("soundType")?.value || "chime"
    };
  }

  globalScope.ReloaderCaptPopupState = Object.freeze({
    findMonitor,
    computeInitialIntervalSeconds,
    upsertMonitor,
    getRemainingSeconds,
    getFormConfig
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
