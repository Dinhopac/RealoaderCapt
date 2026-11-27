(function (globalScope) {
  "use strict";

  function renderTimer(seconds) {
    const element = document.getElementById("scheduled-timer");
    if (element) element.textContent = ReloaderCapt.formatTimeMMSS(seconds);
  }

  function updateDarkMode(isDark) {
    document.getElementById("dark-mode-btn")?.classList.toggle("dark-active", Boolean(isDark));
    const checkbox = document.getElementById("pageDarkMode");
    if (checkbox) checkbox.checked = Boolean(isDark);
  }

  function updateVigia(isActive) {
    const button = document.getElementById("vigia-toggle-btn");
    const badge = document.getElementById("vigia-status-badge");
    if (!button || !badge) return;

    const active = Boolean(isActive);
    button.textContent = active ? "⏹" : "▶";
    button.title = active ? "Parar Vigia de Alertas" : "Iniciar Vigia Sem F5";
    button.dataset.vigiaActive = String(active);
    button.classList.add("btn-mini-action", "btn-mini-play");
    button.classList.toggle("active", active);

    badge.textContent = active ? "ATIVA" : "INATIVO";
    badge.classList.toggle("active", active);
  }

  function updatePlayer(status, seconds, alertActive, inCooldown = false) {
    const toggle = document.getElementById("toggle-btn");
    const icon = document.getElementById("play-icon");
    const badge = document.getElementById("status-badge");
    const timer = document.getElementById("scheduled-timer");
    renderTimer(seconds);

    if (status === "running") {
      toggle?.classList.add("running");
      if (icon) icon.innerHTML = `<path d="M6 6h12v12H6z"/>`;
      timer?.classList.add("running");
      if (badge) {
        if (alertActive) {
          badge.textContent = "🚨 ALERTA ATIVO";
          badge.className = "status-pill";
        } else if (inCooldown) {
          badge.textContent = "🛑 COOLDOWN";
          badge.className = "status-pill";
        } else {
          badge.textContent = "🟢 ATIVO";
          badge.className = "status-pill active";
        }
      }
    } else {
      toggle?.classList.remove("running");
      if (icon) icon.innerHTML = `<path d="M8 5v14l11-7z"/>`;
      timer?.classList.remove("running");
      if (badge) {
        badge.textContent = alertActive ? "🚨 ALERTA ATIVO" : "INATIVO";
        badge.className = "status-pill";
      }
    }
  }

  globalScope.ReloaderCaptPopupUI = Object.freeze({
    renderTimer,
    updateDarkMode,
    updateVigia,
    updatePlayer
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
