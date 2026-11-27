(function () {
  "use strict";

  let lastSignature = "";
  let latestMonitors = [];

  function showFeedback(text, color = "#34d399") {
    const element = document.getElementById("status-feedback");
    if (!element) return;
    element.textContent = text;
    element.style.color = color;
    clearTimeout(window._dashboardFeedbackTimer);
    window._dashboardFeedbackTimer = setTimeout(() => {
      element.textContent = "Alertas, histórico diff, capturas e ciclos em tempo real";
      element.style.color = "";
    }, 3500);
  }

  function buildSignature(monitors) {
    return monitors
      .map((monitor) =>
        [
          monitor.id,
          monitor.status,
          Boolean(monitor.vigiaActive),
          Boolean(monitor.alertTriggered),
          Boolean(monitor.keywordMonitorPaused),
          monitor.reloadMode || "normal",
          monitor.cooldownUntil || 0,
          monitor.checks || 0,
          monitor.lastResult || "",
          monitor.selector || "",
          monitor.keyword || "",
          monitor.condition || "",
          monitor.watchlistMode || "found",
          Array.isArray(monitor.watchlistItems) ? monitor.watchlistItems.length : 0,
          Array.isArray(monitor.changeHistory) ? monitor.changeHistory.length : 0
        ].join(":")
      )
      .join("|");
  }

  function renderDashboard() {
    chrome.storage.local.get(["monitors"], (data) => {
      latestMonitors = data.monitors || [];
      lastSignature = buildSignature(latestMonitors);
      ReloaderCaptDashboardRender.render(latestMonitors);
    });
  }

  function bindViews() {
    const columnButton = document.getElementById("view-columns-btn");
    const tableButton = document.getElementById("view-table-btn");
    const columns = document.getElementById("columns-view");
    const table = document.getElementById("table-view");

    columnButton?.addEventListener("click", () => {
      columnButton.classList.add("active");
      tableButton?.classList.remove("active");
      columns?.classList.remove("hidden");
      if (columns) columns.style.display = "grid";
      table?.classList.add("hidden");
      if (table) table.style.display = "none";
    });

    tableButton?.addEventListener("click", () => {
      tableButton.classList.add("active");
      columnButton?.classList.remove("active");
      table?.classList.remove("hidden");
      if (table) table.style.display = "block";
      columns?.classList.add("hidden");
      if (columns) columns.style.display = "none";
    });
  }

  function addMonitor() {
    let url = document.getElementById("m-url")?.value.trim() || "";
    if (!url) {
      showFeedback("⚠️ Informe a URL da página", "#f87171");
      document.getElementById("m-url")?.focus();
      return;
    }
    url = ReloaderCapt.normalizeHttpUrl(url);
    if (!url) {
      showFeedback("⚠️ URL inválida", "#f87171");
      document.getElementById("m-url")?.focus();
      return;
    }

    const intervalSec = ReloaderCapt.safeNumber(
      document.getElementById("m-interval")?.value,
      25
    );
    const reloadMode = document.getElementById("m-reload-mode")?.value || "normal";

    const monitor = {
      id: Date.now().toString(),
      tabId: null,
      name: document.getElementById("m-name")?.value.trim() || url,
      url,
      matchMode: "exact",
      selector: document.getElementById("m-selector")?.value.trim() || "",
      excludeSelector: document.getElementById("m-exclude")?.value.trim() || "",
      condition: document.getElementById("m-condition")?.value || "any_change",
      keyword: document.getElementById("m-keyword")?.value.trim() || "",
      intervalSec,
      maxChecks: 0,
      nextReloadAt: Date.now() + intervalSec * 1000,
      antiBlockJitter: false,
      reloadMode,
      stealthMode: reloadMode === "stealth",
      pauseOnCaptcha: true,
      pauseOnUserActivity: false,
      liveDomWatchEnabled: true,
      stopOnTrigger: false,
      focusTabOnAlert: false,
      autoClickOnMatch: false,
      notifyExternal: true,
      vigiaActive: true,
      keywordMonitorPaused: false,
      alertTriggered: false,
      cooldownLevel: 0,
      cooldownUntil: null,
      changeHistory: [],
      status: "running",
      checks: 0,
      lastResult: "Adicionado pelo Dashboard"
    };

    chrome.storage.local.get(["monitors"], (data) => {
      const monitors = data.monitors || [];
      monitors.push(monitor);
      chrome.storage.local.set({ monitors }, () => {
        chrome.runtime
          .sendMessage({
            action: "open-monitor-tab",
            url: monitor.url
          })
          .then((response) => {
            if (!response?.tabId) return;
            chrome.storage.local.get(["monitors"], (fresh) => {
              const list = fresh.monitors || [];
              const target = list.find((item) => item.id === monitor.id);
              if (target) {
                target.tabId = response.tabId;
                chrome.storage.local.set({ monitors: list });
              }
            });
          })
          .catch(() => {});

        ["m-name", "m-url", "m-selector", "m-exclude", "m-keyword"].forEach((id) => {
          const element = document.getElementById(id);
          if (element) element.value = "";
        });
        showFeedback(`✅ "${monitor.name}" adicionado`);
      });
    });
  }

  function loadDemoMonitors() {
    const now = Date.now();
    const demos = [
      {
        id: `demo-books-${now}`,
        tabId: null,
        name: "Catálogo de Livros (Diff + Preço)",
        url: "https://books.toscrape.com/",
        matchMode: "exact",
        selector: "article.product_pod",
        condition: "any_change",
        keyword: "In stock",
        intervalSec: 20,
        reloadMode: "stealth",
        stealthMode: true,
        status: "paused",
        vigiaActive: false,
        keywordMonitorPaused: true,
        liveDomWatchEnabled: true,
        pauseOnCaptcha: true,
        checks: 0,
        changeHistory: [],
        lastResult: "Pronto para testar (Modo Stealth Diff)",
        capturedTag: "article",
        cardsCount: 20,
        capturedColor: "rgb(16, 185, 129)",
        capturedColorName: "Verde",
        nextReloadAt: null
      },
      {
        id: `demo-status-${now + 1}`,
        tabId: null,
        name: "Status do GitHub",
        url: "https://www.githubstatus.com/",
        matchMode: "exact",
        selector: ".page-status",
        condition: "color_or_word",
        keyword: "Incident",
        intervalSec: 25,
        reloadMode: "normal",
        stealthMode: false,
        status: "paused",
        vigiaActive: false,
        keywordMonitorPaused: true,
        liveDomWatchEnabled: true,
        pauseOnCaptcha: true,
        checks: 0,
        changeHistory: [],
        lastResult: "Aguardando mudança de status",
        capturedTag: "div",
        cardsCount: 1,
        capturedColor: "rgb(40, 167, 69)",
        capturedColorName: "Verde",
        nextReloadAt: null
      }
    ];
    chrome.storage.local.get(["monitors"], (data) => {
      chrome.storage.local.set(
        {
          monitors: [...(data.monitors || []), ...demos]
        },
        () => showFeedback("🧪 Exemplos adicionados")
      );
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    bindViews();
    ReloaderCaptDashboardBackup.bind(showFeedback);
    ReloaderCaptDashboardChannels.bind(showFeedback);
    ReloaderCaptDashboardActions.bind(showFeedback);

    document.getElementById("add-monitor-btn")?.addEventListener("click", addMonitor);
    document.getElementById("start-all-btn")?.addEventListener("click", () =>
      ReloaderCaptDashboardActions.setAll("running", showFeedback)
    );
    document.getElementById("stop-all-btn")?.addEventListener("click", () =>
      ReloaderCaptDashboardActions.setAll("paused", showFeedback)
    );
    document.getElementById("load-demo-btn")?.addEventListener("click", loadDemoMonitors);

    renderDashboard();

    setInterval(() => {
      if (latestMonitors.some((m) => m.status === "running")) {
        ReloaderCaptDashboardRender.updateTimers(latestMonitors);
      }
    }, 1000);

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes.monitors) return;
      const monitors = changes.monitors.newValue || [];
      latestMonitors = monitors;
      const signature = buildSignature(monitors);
      if (signature === lastSignature) {
        ReloaderCaptDashboardRender.updateTimers(monitors);
      } else {
        renderDashboard();
      }
    });
  });
})();
