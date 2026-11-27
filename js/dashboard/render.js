(function (globalScope) {
  "use strict";

  function conditionLabel(condition) {
    const labels = {
      any_change: "Qualquer alteração (Diff)",
      table_change: "Tabela dinâmica (Diff)",
      regex_match: "Expressão regular (Regex)",
      color_or_word: "Cor ou palavra",
      color_and_word: "Cor e palavra",
      color_change: "Mudança de cor",
      cards_change: "Alteração de cards",
      not_equals: "Diferente de (!=)",
      greater_than: "Maior que (>)",
      less_than: "Menor que (<)",
      tag_attr_change: "Atributos da tag",
      widget_signal: "Sinal do widget",
      found: "Palavra encontrada",
      lost: "Palavra sumiu"
    };
    return labels[condition] || "Qualquer alteração";
  }

  function reloadModeBadge(monitor) {
    const mode = ReloaderCapt.resolveReloadMode(monitor);
    if (mode === "aggressive") return "⚡ Agressivo";
    if (mode === "stealth") return "🕵️ Stealth";
    return "🔄 Padrão";
  }

  function remainingSeconds(monitor) {
    const now = Date.now();
    if (monitor.status === "running" && monitor.nextReloadAt) {
      return Math.max(0, Math.ceil((monitor.nextReloadAt - now) / 1000));
    }
    return ReloaderCapt.safeNumber(monitor.intervalSec, 25);
  }

  function formatTimerPill(monitor) {
    const checks = Number(monitor.checks) || 0;
    if (monitor.status === "running") {
      const prefix =
        monitor.cooldownUntil && monitor.cooldownUntil > Date.now() ? "🛑" : "⏱";
      return `${prefix} ${remainingSeconds(monitor)}s · ${checks}`;
    }
    if (ReloaderCapt.isVigiaActive(monitor)) {
      return `👁 Vigia · ${checks}`;
    }
    return `⏸ Parado · ${checks}`;
  }

  function renderHistoryHtml(monitor) {
    const history = Array.isArray(monitor.changeHistory) ? monitor.changeHistory : [];
    if (!history.length) return "";

    const items = history
      .slice(0, 5)
      .map((h) => {
        const at = ReloaderCapt.escapeHtml(h.at || "");
        const before = ReloaderCapt.escapeHtml((h.before || "").slice(0, 80));
        const after = ReloaderCapt.escapeHtml((h.after || "").slice(0, 80));
        const summary = ReloaderCapt.escapeHtml((h.summary || "").slice(0, 140));
        const diffLine =
          before && after && before !== after
            ? `<div class="diff-pair"><del>${before}</del><span>→</span><ins>${after}</ins></div>`
            : `<div class="diff-summary">${summary}</div>`;
        return `<li class="history-item"><span class="history-time">${at}</span>${diffLine}</li>`;
      })
      .join("");

    return `
      <details class="card-history">
        <summary>📜 Histórico de Alterações (${history.length})</summary>
        <ul class="history-list">${items}</ul>
      </details>`;
  }

  function cardHtml(monitor) {
    const alerting = ReloaderCaptDashboardKPIs.isAlerting(monitor);
    const active = ReloaderCapt.isMonitorActive(monitor);
    const name = ReloaderCapt.escapeHtml(monitor.name || monitor.url);
    const rawUrl = ReloaderCapt.normalizeHttpUrl(monitor.url);
    const url = ReloaderCapt.escapeHtml(rawUrl || "#");
    const selector = ReloaderCapt.escapeHtml(monitor.selector || "Página inteira");
    const watchlistCount = Array.isArray(monitor.watchlistItems) ? monitor.watchlistItems.length : 0;
    const rawKeywordDisplay =
      watchlistCount > 0
        ? `${monitor.watchlistItems
            .slice(0, 3)
            .map((i) => i.value)
            .join(", ")}${watchlistCount > 3 ? ` (+${watchlistCount - 3})` : ""}`
        : monitor.keyword || "Qualquer alteração";
    const keyword = ReloaderCapt.escapeHtml(rawKeywordDisplay);
    const color = ReloaderCapt.sanitizeCssColor(monitor.capturedColor, "#64748b");
    const colorName = ReloaderCapt.escapeHtml(monitor.capturedColorName || "Padrão");
    const id = ReloaderCapt.escapeHtml(monitor.id);
    const result = ReloaderCapt.escapeHtml(monitor.lastResult || "Aguardando leitura");
    const modeLabel = reloadModeBadge(monitor);

    let cardKicker = "Pausado";
    if (alerting) {
      cardKicker = "🚨 Alerta ativo";
    } else if (monitor.cooldownUntil && monitor.cooldownUntil > Date.now()) {
      cardKicker = "🛑 Cooldown anti-bloqueio";
    } else if (monitor.status === "running") {
      cardKicker = `Monitoramento ativo • ${modeLabel}`;
    } else if (ReloaderCapt.isVigiaActive(monitor)) {
      cardKicker = "Vigia em tempo real (Sem F5)";
    }

    return `
      <article class="monitor-card ${alerting ? "card-triggered" : ""}">
        <div class="card-top">
          <div>
            <span class="card-kicker">${cardKicker}</span>
            <h3 class="card-title">${name}</h3>
          </div>
          <span class="card-timer-pill" data-timer-id="${id}">
            ${formatTimerPill(monitor)}
          </span>
        </div>
        <a class="card-url" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>
        <div class="card-meta-box">
          <div class="meta-row"><span>Alvo</span><b>${keyword}</b></div>
          <div class="meta-row"><span>Seletor</span><code>${selector.slice(0, 60)}</code></div>
          <div class="meta-row"><span>Regra</span><b>${ReloaderCapt.escapeHtml(conditionLabel(monitor.condition))}</b></div>
          <div class="meta-row">
            <span>Estado visual</span>
            <b><i class="color-dot" style="background:${color};"></i>${colorName} · ${monitor.cardsCount || 0} itens</b>
          </div>
        </div>
        <div class="card-log ${alerting ? "alert" : ""}">${result}</div>
        ${renderHistoryHtml(monitor)}
        <div class="card-actions">
          <button type="button" class="${active ? "btn-danger" : "btn-success"}" data-action="toggle" data-id="${id}">
            ${active ? "⏹ Pausar" : "▶ Iniciar"}
          </button>
          <button type="button" class="btn-secondary" data-action="open" data-url="${url}">↗ Abrir</button>
          <button type="button" class="btn-danger btn-icon-only" data-action="delete" data-id="${id}" title="Excluir">×</button>
        </div>
      </article>`;
  }

  function alertCardHtml(monitor) {
    const name = ReloaderCapt.escapeHtml(monitor.name || monitor.url);
    const rawUrl = ReloaderCapt.normalizeHttpUrl(monitor.url);
    const url = ReloaderCapt.escapeHtml(rawUrl || "#");
    const keyword = ReloaderCapt.escapeHtml(monitor.keyword || "Qualquer alteração");
    const result = ReloaderCapt.escapeHtml(monitor.lastResult || "Alerta detectado");
    const id = ReloaderCapt.escapeHtml(monitor.id);
    const latestDiff = Array.isArray(monitor.changeHistory) ? monitor.changeHistory[0] : null;
    const diffHtml =
      latestDiff?.before && latestDiff?.after && latestDiff.before !== latestDiff.after
        ? `<div class="diff-pair"><del>${ReloaderCapt.escapeHtml(latestDiff.before.slice(0, 90))}</del><span>→</span><ins>${ReloaderCapt.escapeHtml(latestDiff.after.slice(0, 90))}</ins></div>`
        : "";

    return `
      <article class="alert-center-card">
        <div class="alert-center-card-icon">🚨</div>
        <div class="alert-center-card-body">
          <div class="alert-center-card-top">
            <strong>${name}</strong>
            <span>${ReloaderCapt.escapeHtml(conditionLabel(monitor.condition))}</span>
          </div>
          <p><b>Alvo:</b> ${keyword}</p>
          <p>${result}</p>
          ${diffHtml}
          <a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>
        </div>
        <div class="alert-center-card-actions">
          <button type="button" class="btn-secondary" data-action="open" data-url="${url}">Abrir página</button>
          <button type="button" class="btn-danger" data-action="toggle" data-id="${id}">Parar</button>
        </div>
      </article>`;
  }

  function renderTable(monitors) {
    const tbody = document.getElementById("watchlist-tbody");
    if (!tbody) return;
    tbody.innerHTML = monitors
      .map((monitor) => {
        const alerting = ReloaderCaptDashboardKPIs.isAlerting(monitor);
        const active = ReloaderCapt.isMonitorActive(monitor);
        const name = ReloaderCapt.escapeHtml(monitor.name || monitor.url);
        const rawUrl = ReloaderCapt.normalizeHttpUrl(monitor.url);
        const url = ReloaderCapt.escapeHtml(rawUrl || "#");
        const id = ReloaderCapt.escapeHtml(monitor.id);
        let status = "⏸ Pausado";
        if (alerting) {
          status = "🚨 Alerta";
        } else if (monitor.status === "running") {
          status = "🟢 Ativo";
        } else if (ReloaderCapt.isVigiaActive(monitor)) {
          status = "👁 Vigia";
        }
        return `
        <tr>
          <td><b>${status}</b><br><small data-table-timer-id="${id}">${remainingSeconds(monitor)}s · ${monitor.checks || 0} ciclos</small></td>
          <td><strong>${name}</strong><br><a class="card-url" href="${url}" target="_blank" rel="noopener noreferrer">${url}</a></td>
          <td><code>${ReloaderCapt.escapeHtml(monitor.selector || "body")}</code><br><small>${reloadModeBadge(monitor)}</small></td>
          <td>${ReloaderCapt.escapeHtml(monitor.capturedColorName || "Padrão")} · ${monitor.cardsCount || 0}</td>
          <td>${ReloaderCapt.escapeHtml(conditionLabel(monitor.condition))}<br><b>${ReloaderCapt.escapeHtml(monitor.keyword || "Qualquer")}</b></td>
          <td>${monitor.checks || 0}</td>
          <td>${ReloaderCapt.escapeHtml(monitor.lastResult || "-")}</td>
          <td>
            <button type="button" class="${active ? "btn-danger" : "btn-success"}" data-action="toggle" data-id="${id}">${active ? "⏹" : "▶"}</button>
            <button type="button" class="btn-danger" data-action="delete" data-id="${id}">×</button>
          </td>
        </tr>`;
      })
      .join("");
  }

  function render(monitors) {
    const list = Array.isArray(monitors) ? monitors : [];
    const alerting = list.filter((monitor) =>
      ReloaderCaptDashboardKPIs.isAlerting(monitor)
    );
    const running = list.filter(
      (monitor) =>
        ReloaderCapt.isMonitorActive(monitor) &&
        !ReloaderCaptDashboardKPIs.isAlerting(monitor)
    );
    const paused = list.filter((monitor) => !ReloaderCapt.isMonitorActive(monitor));

    const containers = {
      "list-triggered": alerting,
      "list-running": running,
      "list-paused": paused
    };

    Object.entries(containers).forEach(([id, items]) => {
      const container = document.getElementById(id);
      if (!container) return;
      if (items.length) {
        container.innerHTML = items.map(cardHtml).join("");
      } else {
        const isAlertColumn = id === "list-triggered";
        const emptyIcon = isAlertColumn ? "✓" : "—";
        const emptyText = isAlertColumn
          ? "Nenhum alerta ativo"
          : "Nenhum monitoramento nesta seção";
        container.innerHTML = `<div class="column-empty"><span>${emptyIcon}</span><p>${emptyText}</p></div>`;
      }
    });

    const alertList = document.getElementById("alerts-center-list");
    if (alertList) {
      alertList.innerHTML = alerting.length
        ? alerting.map(alertCardHtml).join("")
        : `<div class="alerts-empty"><span class="alerts-empty-icon">✓</span><div><strong>Nenhum alerta detectado</strong><p>Os alertas ativos aparecerão automaticamente neste painel.</p></div></div>`;
    }

    const countPaused = document.getElementById("count-paused");
    if (countPaused) countPaused.textContent = String(paused.length);
    ReloaderCaptDashboardKPIs.render(list);
    renderTable(list);
  }

  function updateTimers(monitors) {
    const list = Array.isArray(monitors) ? monitors : [];
    list.forEach((monitor) => {
      const id = String(monitor.id);
      document.querySelectorAll("[data-timer-id]").forEach((element) => {
        if (element.getAttribute("data-timer-id") !== id) return;
        element.textContent = formatTimerPill(monitor);
      });
      document.querySelectorAll("[data-table-timer-id]").forEach((element) => {
        if (element.getAttribute("data-table-timer-id") !== id) return;
        element.textContent = `${remainingSeconds(monitor)}s · ${monitor.checks || 0} ciclos`;
      });
    });
  }

  globalScope.ReloaderCaptDashboardRender = Object.freeze({
    render,
    updateTimers,
    conditionLabel
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
