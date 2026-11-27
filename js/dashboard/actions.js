(function (globalScope) {
  "use strict";

  function toggleMonitor(id, onFeedback) {
    chrome.storage.local.get(["monitors"], (data) => {
      const monitors = data.monitors || [];
      const monitor = monitors.find((item) => String(item.id) === String(id));
      if (!monitor) return;

      const currentlyActive = ReloaderCapt.isMonitorActive(monitor);
      const nextStatus = currentlyActive ? "paused" : "running";
      const interval = ReloaderCapt.safeNumber(monitor.intervalSec, 25);

      monitor.status = nextStatus;
      monitor.vigiaActive = nextStatus === "running";
      monitor.keywordMonitorPaused = nextStatus === "paused";
      monitor.cooldownLevel = 0;
      monitor.cooldownUntil = null;
      if (nextStatus === "paused") {
        monitor.alertTriggered = false;
        monitor.alertSlides = [];
      }
      monitor.nextReloadAt =
        nextStatus === "running" ? Date.now() + interval * 1000 : null;
      monitor.lastResult =
        nextStatus === "running"
          ? "🟢 Iniciado pelo Dashboard"
          : "⏸ Pausado pelo Dashboard";

      chrome.storage.local.set({ monitors }, () => {
        chrome.runtime
          .sendMessage({
            action: "sync-monitor-state",
            tabId: monitor.tabId,
            clearHighlights: nextStatus === "paused",
            runImmediateInspect: nextStatus === "running",
            monitor
          })
          .catch(() => {});
        onFeedback?.(
          nextStatus === "running"
            ? `▶ "${monitor.name}" iniciado`
            : `⏸ "${monitor.name}" pausado`,
          nextStatus === "running" ? "#34d399" : "#f87171"
        );
      });
    });
  }

  function deleteMonitor(id, onFeedback) {
    chrome.storage.local.get(["monitors"], (data) => {
      const monitors = (data.monitors || []).filter(
        (item) => String(item.id) !== String(id)
      );
      chrome.storage.local.set({ monitors }, () => {
        onFeedback?.("🗑️ Monitoramento removido", "#f87171");
      });
    });
  }

  function setAll(status, onFeedback) {
    chrome.storage.local.get(["monitors"], (data) => {
      const monitors = data.monitors || [];
      if (!monitors.length) {
        onFeedback?.("⚠️ Nenhum monitoramento encontrado", "#fde047");
        return;
      }
      const now = Date.now();
      const updated = monitors.map((monitor) => {
        const interval = ReloaderCapt.safeNumber(monitor.intervalSec, 25);
        return {
          ...monitor,
          status,
          vigiaActive: status === "running",
          keywordMonitorPaused: status === "paused",
          alertTriggered: status === "paused" ? false : monitor.alertTriggered,
          alertSlides: status === "paused" ? [] : monitor.alertSlides,
          cooldownLevel: 0,
          cooldownUntil: null,
          nextReloadAt: status === "running" ? now + interval * 1000 : null,
          lastResult: status === "running" ? "🟢 Iniciado em lote" : "⏹ Parado em lote"
        };
      });
      chrome.storage.local.set({ monitors: updated }, () => {
        chrome.runtime
          .sendMessage({ action: "sync-monitor-state" })
          .catch(() => {});
        onFeedback?.(
          status === "running"
            ? `▶ ${updated.length} monitoramentos iniciados`
            : `⏹ ${updated.length} monitoramentos pausados`,
          status === "running" ? "#34d399" : "#f87171"
        );
      });
    });
  }

  function bind(onFeedback) {
    document.addEventListener("click", (event) => {
      const button = event.target.closest("[data-action]");
      if (!button) return;
      const action = button.dataset.action;
      if (action === "open" && button.dataset.url) {
        const safeUrl = ReloaderCapt.normalizeHttpUrl(button.dataset.url);
        if (safeUrl) chrome.tabs.create({ url: safeUrl });
      } else if (action === "delete") {
        deleteMonitor(button.dataset.id, onFeedback);
      } else if (action === "toggle") {
        toggleMonitor(button.dataset.id, onFeedback);
      }
    });
  }

  globalScope.ReloaderCaptDashboardActions = Object.freeze({
    toggleMonitor,
    deleteMonitor,
    setAll,
    bind
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
