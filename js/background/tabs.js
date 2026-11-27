(function (globalScope) {
  "use strict";

  const CONTENT_CSS_FILES = [
    "css/button-dark.css",
    "css/button-widget.css",
    "css/button-capture.css"
  ];

  const CONTENT_JS_FILES = [
    "js/shared/shared.js",
    "js/content/capture.js",
    "js/content/observer.js",
    "js/content/rules.js",
    "js/content/alert.js",
    "js/content/ui.js",
    "js/content/picker.js",
    "js/content/main.js",
    "js/content/content.js"
  ];

  async function ensureContentScriptInjected(tabId) {
    if (!tabId) return false;
    try {
      const response = await chrome.tabs.sendMessage(tabId, { action: "ping" });
      if (response?.alive) return true;
    } catch {
      // Será injetado abaixo caso ainda não esteja ativo.
    }

    try {
      await chrome.scripting.insertCSS({
        target: { tabId },
        files: CONTENT_CSS_FILES
      });
      await chrome.scripting.executeScript({
        target: { tabId },
        files: CONTENT_JS_FILES
      });
      return true;
    } catch {
      return false;
    }
  }

  async function findTargetTab(monitor) {
    if (!monitor?.url) return null;
    const tabs = await chrome.tabs.query({});
    const matchMode = monitor.matchMode || "exact";

    let target = tabs.find(
      (tab) =>
        tab.id === monitor.tabId &&
        tab.url &&
        ReloaderCapt.isSamePage(tab.url, monitor.url, matchMode)
    );

    if (!target) {
      target = tabs.find(
        (tab) => tab.url && ReloaderCapt.isSamePage(tab.url, monitor.url, matchMode)
      );
    }

    return target?.id ? target : null;
  }

  async function isTabUserBusy(tabId) {
    try {
      const response = await chrome.tabs.sendMessage(tabId, { action: "check-user-activity" });
      return Boolean(response?.busy);
    } catch {
      return false;
    }
  }

  async function reloadMonitorTabNow(monitor) {
    const target = await findTargetTab(monitor);
    if (!target) return;

    const mode = ReloaderCapt.resolveReloadMode(monitor);

    // Pausar temporariamente se usuário estiver digitando / interagindo (Auto Refresh Plus)
    if (monitor.pauseOnUserActivity && mode !== "stealth") {
      const busy = await isTabUserBusy(target.id);
      if (busy) {
        await ReloaderCaptBackgroundClock.deferMonitorReload(
          monitor.id,
          10,
          "⌨️ Reload adiado (+10s): usuário digitando/interagindo"
        );
        return;
      }
    }

    if (mode === "stealth") {
      const injected = await ensureContentScriptInjected(target.id);
      if (injected) {
        chrome.tabs
          .sendMessage(target.id, {
            action: "run-stealth-check",
            monitor
          })
          .catch(() => {});
      }
      return;
    }

    const bypassCache = mode === "aggressive";

    try {
      await chrome.tabs.reload(target.id, { bypassCache });
    } catch {
      chrome.scripting
        .executeScript({
          target: { tabId: target.id },
          func: () => window.location.reload()
        })
        .catch(() => {});
    }
  }

  async function onTabUpdated(tabId, changeInfo, tab) {
    if (!tab?.url || !/^https?:\/\//i.test(tab.url)) return;

    if (changeInfo.status === "loading") {
      const data = await ReloaderCapt.getStorage(["darkModeByUrl", "monitors"]);
      const pageKey = ReloaderCapt.getPageKey(tab.url);
      const darkMap = data.darkModeByUrl || {};
      const monitors = data.monitors || [];
      const monitor = monitors.find((item) =>
        ReloaderCapt.isSamePage(tab.url, item.url, item.matchMode)
      );
      const shouldDark = Boolean(darkMap[pageKey] ?? monitor?.darkMode);
      if (shouldDark) {
        chrome.scripting
          .insertCSS({ target: { tabId }, files: ["css/button-dark.css"] })
          .catch(() => {});
      }
      return;
    }

    if (changeInfo.status !== "complete") return;

    const data = await ReloaderCapt.getStorage(["monitors", "darkModeByUrl"]);
    const monitors = data.monitors || [];
    const darkMap = data.darkModeByUrl || {};
    const pageKey = ReloaderCapt.getPageKey(tab.url);
    const monitor = monitors.find(
      (item) =>
        (item.tabId === tabId &&
          ReloaderCapt.isSamePage(tab.url, item.url, item.matchMode)) ||
        ReloaderCapt.isSamePage(tab.url, item.url, item.matchMode)
    );
    const hasDark = Boolean(darkMap[pageKey] ?? monitor?.darkMode);

    if (!monitor && !hasDark) return;

    const injected = await ensureContentScriptInjected(tabId);
    if (!injected) return;

    if (monitor && ReloaderCapt.isMonitorActive(monitor)) {
      chrome.tabs
        .sendMessage(tabId, { action: "inspect-now", monitor })
        .catch(() => {});
    } else {
      chrome.tabs
        .sendMessage(tabId, { action: "sync-ui" })
        .catch(() => {});
    }

    ReloaderCaptBackgroundBadge.update(monitors);
  }

  async function onTabRemoved(tabId) {
    const { monitors } = await ReloaderCaptBackgroundClock.enqueueMonitorMutation((list) => {
      let changed = false;
      for (const monitor of list) {
        if (monitor.tabId === tabId) {
          monitor.tabId = null;
          changed = true;
        }
      }
      return { changed };
    });
    await ReloaderCaptBackgroundBadge.update(monitors);
  }

  async function focusTabAndWindow(tabId) {
    if (!tabId) return;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.id) {
        await chrome.tabs.update(tab.id, { active: true });
        if (tab.windowId) {
          await chrome.windows.update(tab.windowId, { focused: true });
        }
      }
    } catch {
      // Aba não existe mais
    }
  }

  function handleRuntimeMessage(msg, sender, sendResponse) {
    if (!msg || typeof msg !== "object") return false;

    if (msg.action === "activate-picker-on-tab") {
      ensureContentScriptInjected(msg.tabId).then((ok) => {
        if (ok) {
          chrome.tabs
            .sendMessage(msg.tabId, { action: "start-element-picker" })
            .catch(() => {});
        }
        sendResponse({ ok });
      });
      return true;
    }

    if (msg.action === "set-tab-dark-mode") {
      const tabId = msg.tabId || sender.tab?.id;
      if (!tabId) {
        sendResponse({ ok: false });
        return true;
      }
      ensureContentScriptInjected(tabId).then((ok) => {
        if (ok) {
          chrome.tabs
            .sendMessage(tabId, {
              action: "set-tab-dark-mode",
              enableDark: Boolean(msg.enableDark)
            })
            .catch(() => {});
        }
        sendResponse({ ok });
      });
      return true;
    }

    if (msg.action === "capture-tab-screenshot") {
      const windowId = sender.tab?.windowId ?? null;
      chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 82 }, (dataUrl) => {
        sendResponse({
          dataUrl: chrome.runtime.lastError || !dataUrl ? null : dataUrl
        });
      });
      return true;
    }

    if (msg.action === "sync-monitor-state") {
      const tabId = msg.tabId || sender.tab?.id;
      ReloaderCapt.getStorage(["monitors"]).then((data) => {
        const monitors = data.monitors || [];
        ReloaderCaptBackgroundBadge.update(monitors);
        ReloaderCaptBackgroundClock.syncAlarms(monitors);
      });
      if (tabId) {
        ensureContentScriptInjected(tabId).then((ok) => {
          if (!ok) return;
          chrome.tabs.sendMessage(tabId, { action: "sync-ui" }).catch(() => {});
          if (msg.clearHighlights) {
            chrome.tabs.sendMessage(tabId, { action: "clear-highlights" }).catch(() => {});
          }
          if (msg.runImmediateInspect && msg.monitor) {
            chrome.tabs
              .sendMessage(tabId, {
                action: "inspect-now",
                monitor: msg.monitor
              })
              .catch(() => {});
          }
        });
      }
      sendResponse({ ok: true });
      return true;
    }

    if (msg.action === "reload-tab") {
      const tabId = msg.tabId || sender.tab?.id;
      if (tabId) {
        chrome.tabs
          .reload(tabId, { bypassCache: Boolean(msg.bypassCache) })
          .catch(() => {});
      }
      sendResponse({ ok: true });
      return true;
    }

    if (msg.action === "heartbeat-check") {
      // Mantém precisão em reloads agressivos < 30s quando SW MV3 poderia adormecer
      ReloaderCaptBackgroundClock.processDueMonitors(msg.monitorId || null).then(() => {
        sendResponse({ ok: true });
      });
      return true;
    }

    if (msg.action === "patch-monitor") {
      ReloaderCaptBackgroundClock.enqueueMonitorMutation(
        (list) => {
          const item = list.find((m) => String(m.id) === String(msg.monitorId));
          if (!item || !msg.patch || typeof msg.patch !== "object") {
            return { changed: false, item: null };
          }
          Object.assign(item, msg.patch);
          return { changed: true, item };
        },
        { silentInternal: false }
      ).then(({ monitors, result }) => {
        if (result?.changed) {
          ReloaderCaptBackgroundBadge.update(monitors);
        }
        sendResponse({ ok: Boolean(result?.changed), monitor: result?.item || null });
      });
      return true;
    }

    if (msg.action === "patch-baselines") {
      ReloaderCaptBackgroundClock.enqueueMonitorMutation(
        (list) => {
          const item = list.find((m) => String(m.id) === String(msg.monitorId));
          const updates = Array.isArray(msg.updates) ? msg.updates : [];
          if (!item || !updates.length) return { changed: false };
          for (const { targetIndex, patch } of updates) {
            if (!patch || typeof patch !== "object") continue;
            if (targetIndex === -1) {
              Object.assign(item, patch);
            } else if (Array.isArray(item.targets) && item.targets[targetIndex]) {
              Object.assign(item.targets[targetIndex], patch);
            }
          }
          return { changed: true };
        },
        { silentInternal: true }
      ).then(() => sendResponse({ ok: true }));
      return true;
    }

    if (msg.action === "keyword-triggered") {
      const senderTabId = sender.tab?.id || msg.monitor?.tabId || null;

      (async () => {
        const { monitors, result } = await ReloaderCaptBackgroundClock.enqueueMonitorMutation(
          (list) => {
            const targetMon = list.find(
              (m) => String(m.id) === String(msg.monitor?.id)
            );
            if (targetMon && targetMon.stopOnTrigger && targetMon.status === "running") {
              targetMon.status = "paused";
              targetMon.nextReloadAt = null;
              return { changed: true, targetMon };
            }
            return { changed: false, targetMon };
          }
        );

        if (result?.changed) {
          await ReloaderCaptBackgroundClock.syncAlarms(monitors);
        }
        await ReloaderCaptBackgroundBadge.update(monitors);

        if (msg.monitor?.focusTabOnAlert && senderTabId) {
          await focusTabAndWindow(senderTabId);
        }

        await ReloaderCaptBackgroundNotifier.dispatchAlert({
          monitor: result?.targetMon || msg.monitor,
          detail: msg.detail,
          diff: msg.diff || null,
          tabId: senderTabId
        });
      })().finally(() => {
        sendResponse({ ok: true });
      });
      return true;
    }

    if (msg.action === "test-notification-channel") {
      ReloaderCaptBackgroundNotifier.testChannel(msg.channel, msg.config).then((result) => {
        sendResponse(result);
      });
      return true;
    }

    if (msg.action === "captcha-cooldown") {
      ReloaderCaptBackgroundClock.applyCaptchaCooldown(msg.monitorId, msg.reason).then(
        (monitor) => {
          sendResponse({ ok: Boolean(monitor), monitor });
        }
      );
      return true;
    }

    if (msg.action === "captcha-clear") {
      ReloaderCaptBackgroundClock.clearCaptchaCooldown(msg.monitorId).then(() => {
        sendResponse({ ok: true });
      });
      return true;
    }

    if (msg.action === "open-monitor-tab") {
      const safeUrl = ReloaderCapt.normalizeHttpUrl(msg.url);
      if (!safeUrl) {
        sendResponse({ tabId: null });
        return true;
      }
      chrome.tabs.create({ url: safeUrl, active: Boolean(msg.active) }, (tab) => {
        sendResponse({ tabId: tab?.id ?? null });
      });
      return true;
    }

    return false;
  }

  globalScope.ReloaderCaptBackgroundTabs = Object.freeze({
    ensureContentScriptInjected,
    findTargetTab,
    reloadMonitorTabNow,
    onTabUpdated,
    onTabRemoved,
    handleRuntimeMessage
  });
})(typeof globalThis !== "undefined" ? globalThis : self);
