(function (globalScope) {
  "use strict";

  function isAlerting(monitor) {
    return ReloaderCapt.isMonitorAlerting(monitor);
  }

  function calculate(monitors) {
    const list = Array.isArray(monitors) ? monitors : [];
    return {
      total: list.length,
      running: list.filter(
        (item) => ReloaderCapt.isMonitorActive(item) && !isAlerting(item)
      ).length,
      alerts: list.filter((item) => isAlerting(item)).length,
      checks: list.reduce((sum, item) => sum + (Number(item.checks) || 0), 0)
    };
  }

  function render(monitors) {
    const stats = calculate(monitors);
    const elements = {
      "kpi-total": stats.total,
      "kpi-running": stats.running,
      "kpi-alerts": stats.alerts,
      "kpi-checks": stats.checks,
      "count-running": stats.running,
      "count-triggered": stats.alerts
    };
    Object.entries(elements).forEach(([id, value]) => {
      const element = document.getElementById(id);
      if (element) element.textContent = String(value);
    });

    const status = document.getElementById("alerts-center-status");
    const dot = document.getElementById("alerts-center-dot");
    if (status) {
      if (stats.alerts === 0) {
        status.textContent = "Nenhum alerta ativo";
      } else {
        const suffix = stats.alerts === 1 ? "" : "s";
        status.textContent = `${stats.alerts} alerta${suffix} ativo${suffix}`;
      }
    }
    dot?.classList.toggle("active", stats.alerts > 0);
  }

  globalScope.ReloaderCaptDashboardKPIs = Object.freeze({
    isAlerting,
    calculate,
    render
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
