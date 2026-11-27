(function (globalScope) {
  "use strict";

  function formatCompactCountdown(nextReloadAt, now) {
    if (!nextReloadAt) return "ON";
    const sec = Math.max(0, Math.ceil((nextReloadAt - now) / 1000));
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m`;
    return `${Math.floor(min / 60)}h`;
  }

  async function update(monitors) {
    if (!chrome.action?.setBadgeText) return;
    chrome.action.setBadgeText({ text: "" });

    let tabs = [];
    try {
      tabs = await chrome.tabs.query({});
    } catch {
      return;
    }

    const list = Array.isArray(monitors) ? monitors : [];
    const now = Date.now();

    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      const monitor = list.find(
        (item) =>
          (item.tabId === tab.id &&
            ReloaderCapt.isSamePage(tab.url, item.url, item.matchMode)) ||
          ReloaderCapt.isSamePage(tab.url, item.url, item.matchMode)
      );

      if (!monitor || !ReloaderCapt.isMonitorActive(monitor)) {
        chrome.action.setBadgeText({ tabId: tab.id, text: "" }).catch(() => {});
        continue;
      }

      const mode = ReloaderCapt.resolveReloadMode(monitor);

      if (ReloaderCapt.isMonitorAlerting(monitor)) {
        chrome.action.setBadgeText({ tabId: tab.id, text: "!" }).catch(() => {});
        chrome.action
          .setBadgeBackgroundColor({ tabId: tab.id, color: "#ef4444" })
          .catch(() => {});
      } else if (monitor.cooldownUntil && monitor.cooldownUntil > now) {
        chrome.action.setBadgeText({ tabId: tab.id, text: "CD" }).catch(() => {});
        chrome.action
          .setBadgeBackgroundColor({ tabId: tab.id, color: "#f59e0b" })
          .catch(() => {});
      } else if (monitor.status === "running") {
        const badgeText = formatCompactCountdown(monitor.nextReloadAt, now);
        const color =
          mode === "aggressive"
            ? "#ea580c"
            : mode === "stealth"
              ? "#6366f1"
              : "#10b981";
        chrome.action.setBadgeText({ tabId: tab.id, text: badgeText }).catch(() => {});
        chrome.action
          .setBadgeBackgroundColor({ tabId: tab.id, color })
          .catch(() => {});
      } else if (ReloaderCapt.isVigiaActive(monitor)) {
        chrome.action.setBadgeText({ tabId: tab.id, text: "VIG" }).catch(() => {});
        chrome.action
          .setBadgeBackgroundColor({ tabId: tab.id, color: "#0284c7" })
          .catch(() => {});
      } else {
        chrome.action.setBadgeText({ tabId: tab.id, text: "" }).catch(() => {});
      }
    }
  }

  globalScope.ReloaderCaptBackgroundBadge = Object.freeze({ update });
})(typeof globalThis !== "undefined" ? globalThis : self);
