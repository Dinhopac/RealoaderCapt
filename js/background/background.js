importScripts(
  "../shared/shared.js",
  "badge.js",
  "notifier.js",
  "tabs.js",
  "clock.js",
  "threat-intel.js"
);

let bootstrapped = false;

async function bootstrapBackground() {
  const data = await ReloaderCapt.getStorage(["monitors"]);
  const monitors = Array.isArray(data.monitors) ? data.monitors : [];
  if (!Array.isArray(data.monitors)) {
    await ReloaderCapt.setStorage({ monitors: [] });
  }
  ReloaderCaptBackgroundClock.setupWatchdogAlarm();
  await ReloaderCaptBackgroundClock.syncAlarms(monitors);
  await ReloaderCaptBackgroundBadge.update(monitors);
}

chrome.runtime.onInstalled.addListener(() => {
  bootstrapBackground();
  ReloaderCaptBackgroundThreatIntel.registerContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  bootstrapBackground();
  ReloaderCaptBackgroundThreatIntel.registerContextMenu();
});

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info) => {
    ReloaderCaptBackgroundThreatIntel.handleContextMenuClick(info);
  });
}

if (chrome.alarms) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    ReloaderCaptBackgroundClock.handleAlarm(alarm);
  });
}

if (chrome.notifications?.onClicked) {
  chrome.notifications.onClicked.addListener((notificationId) => {
    ReloaderCaptBackgroundNotifier.handleNotificationClick(notificationId);
  });
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  ReloaderCaptBackgroundTabs.onTabUpdated(tabId, changeInfo, tab);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  ReloaderCaptBackgroundTabs.onTabRemoved(tabId);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.monitors) return;
  if (ReloaderCaptBackgroundClock.isInternalWrite()) return;
  const monitors = Array.isArray(changes.monitors.newValue)
    ? changes.monitors.newValue
    : [];
  ReloaderCaptBackgroundClock.syncAlarms(monitors);
  ReloaderCaptBackgroundBadge.update(monitors);
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true
  });
  if (!tab?.id) return;

  if (command === "reload-now") {
    chrome.tabs.reload(tab.id).catch(() => {});
  }

  if (command === "toggle-auto-reload" && tab.url) {
    const data = await ReloaderCapt.getStorage(["monitors"]);
    const monitors = data.monitors || [];
    const index = monitors.findIndex(
      (monitor) =>
        (monitor.tabId === tab.id &&
          ReloaderCapt.isSamePage(tab.url, monitor.url, monitor.matchMode)) ||
        ReloaderCapt.isSamePage(tab.url, monitor.url, monitor.matchMode)
    );
    if (index < 0) return;

    const nextStatus =
      monitors[index].status === "running" ? "paused" : "running";
    monitors[index].status = nextStatus;
    monitors[index].tabId = tab.id;
    monitors[index].nextReloadAt =
      nextStatus === "running"
        ? Date.now() + ReloaderCaptBackgroundClock.computeNextInterval(monitors[index]) * 1000
        : null;

    await ReloaderCapt.setStorage({ monitors });
    await ReloaderCaptBackgroundBadge.update(monitors);
    await ReloaderCaptBackgroundClock.syncAlarms(monitors);
    chrome.tabs.sendMessage(tab.id, { action: "sync-ui" }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  return ReloaderCaptBackgroundTabs.handleRuntimeMessage(
    message,
    sender,
    sendResponse
  );
});

if (!bootstrapped) {
  bootstrapped = true;
  bootstrapBackground();
}
