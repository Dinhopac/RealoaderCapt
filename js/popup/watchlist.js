(function (globalScope) {
  "use strict";

  const MODE_DESCRIPTIONS = Object.freeze({
    found: "Seja notificado quando a sua palavra-chave aparecer na página.",
    lost: "Seja notificado quando a sua palavra-chave desaparecer da página.",
    custom: "Suporta texto, /regex/i, //XPath, css:seletor ou !palavra (se sumir)."
  });

  const BUILTIN_TEMPLATES = Object.freeze([
    {
      id: "queue",
      name: "🎧 Fila / Atendimento",
      mode: "found",
      items: ["Disponível", "Novo chamado", "Em espera", "Urgente"]
    },
    {
      id: "stock",
      name: "🛒 Estoque / Compra",
      mode: "found",
      items: ["Comprar agora", "Em estoque", "Adicionar ao carrinho", "Disponível"]
    },
    {
      id: "errors",
      name: "🚨 Incidentes / Erros",
      mode: "found",
      items: ["Erro 500", "Indisponível", "Fora do ar", "/timeout|falha/i"]
    },
    {
      id: "slots",
      name: "📅 Vagas / Agendamento",
      mode: "found",
      items: ["Horário disponível", "Agendar", "Vaga aberta"]
    }
  ]);

  const DEFAULT_KEYWORDS_FALLBACK = ["Disponível", "Em estoque", "Urgente", "Online"];

  function typeBadgeLabel(type) {
    if (type === "regex") return "REGEX";
    if (type === "xpath") return "XPATH";
    if (type === "css") return "CSS";
    if (type === "not_found") return "!SUMIR";
    return "TXT";
  }

  function init({ getActiveTab, onSynced }) {
    const modeButtons = Array.from(document.querySelectorAll("[data-wl-mode]"));
    const modeDescEl = document.getElementById("wl-mode-desc");
    const inputEl = document.getElementById("wl-input");
    const addBtn = document.getElementById("wl-add-btn");
    const itemsBox = document.getElementById("wl-items-box");
    const useDefaultsBtn = document.getElementById("wl-use-defaults-btn");
    const clearBtn = document.getElementById("wl-clear-btn");
    const templatesBtn = document.getElementById("wl-templates-btn");
    const templatesDrawer = document.getElementById("wl-templates-drawer");
    const autoClickChk = document.getElementById("wl-auto-click");
    const newTabChk = document.getElementById("wl-new-tab");
    const newTabWrap = document.getElementById("wl-new-tab-wrap");

    if (!inputEl || !addBtn || !itemsBox) return { render: () => {} };

    let currentMode = "found";

    function updateModeUI(mode) {
      currentMode = ReloaderCapt.ALLOWED_WATCHLIST_MODES.includes(mode) ? mode : "found";
      modeButtons.forEach((btn) => {
        btn.classList.toggle("active", btn.getAttribute("data-wl-mode") === currentMode);
      });
      if (modeDescEl) {
        modeDescEl.textContent = MODE_DESCRIPTIONS[currentMode];
      }
    }

    function updateAutoClickUI(autoClick, newTab) {
      const enabled = Boolean(autoClick);
      if (autoClickChk) autoClickChk.checked = enabled;
      if (newTabChk) {
        newTabChk.checked = enabled && Boolean(newTab);
        newTabChk.disabled = !enabled;
      }
      newTabWrap?.classList.toggle("wl-disabled", !enabled);

      // Mantém sincronizado com o checkbox da aba 2 se existir
      const tab2AutoClick = document.getElementById("autoClickOnMatch");
      if (tab2AutoClick) tab2AutoClick.checked = enabled;
    }

    function mutateCurrentMonitor(mutator) {
      const activeTab = getActiveTab?.();
      if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)) {
        itemsBox.innerHTML = `<div class="wl-empty wl-error">⚠️ Abra uma página http/https para monitorar palavras-chave.</div>`;
        return;
      }

      chrome.storage.local.get(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const idx = ReloaderCaptPopupState.findMonitor(monitors, activeTab.url);
        const mon = ReloaderCaptPopupState.upsertMonitor(monitors, idx, activeTab, {});
        if (!Array.isArray(mon.watchlistItems)) mon.watchlistItems = [];

        mutator(mon);

        chrome.storage.local.set({ monitors }, () => {
          render(mon);
          if (activeTab?.id) {
            chrome.runtime
              .sendMessage({
                action: "sync-monitor-state",
                tabId: activeTab.id,
                clearHighlights: !ReloaderCapt.isMonitorActive(mon),
                runImmediateInspect: ReloaderCapt.isMonitorActive(mon),
                monitor: mon
              })
              .catch(() => {});
          }
          onSynced?.(mon);
        });
      });
    }

    function addRawEntries(rawText) {
      const lines = String(rawText || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      if (!lines.length) return;

      mutateCurrentMonitor((mon) => {
        const mode = mon.watchlistMode || currentMode;
        mon.watchlistMode = mode;

        for (const line of lines) {
          const item = ReloaderCapt.sanitizeWatchlistItem(line, mode);
          if (!item) continue;
          const exists = mon.watchlistItems.some(
            (existing) => existing.value.toLowerCase() === item.value.toLowerCase()
          );
          if (!exists && mon.watchlistItems.length < ReloaderCapt.MAX_WATCHLIST_ITEMS) {
            mon.watchlistItems.push(item);
          }
        }

        // Ativa automaticamente a Vigia em tempo real ao adicionar palavras-chave
        mon.vigiaActive = true;
        mon.keywordMonitorPaused = false;
        mon.lastResult = `📋 Lista ativa (${mon.watchlistItems.length} item[ns] em modo ${mode})`;
      });
      inputEl.value = "";
      inputEl.focus();
    }

    function render(monitor) {
      const mode = monitor?.watchlistMode || currentMode || "found";
      updateModeUI(mode);
      updateAutoClickUI(monitor?.autoClickOnMatch, monitor?.autoClickNewTab);

      const items = Array.isArray(monitor?.watchlistItems) ? monitor.watchlistItems : [];
      if (clearBtn) clearBtn.disabled = items.length === 0;

      if (!items.length) {
        itemsBox.innerHTML =
          `<div class="wl-empty">Ainda sem palavras-chave — adicione pelo menos uma para iniciar a monitorização.</div>`;
        return;
      }

      itemsBox.innerHTML = `<div class="wl-chips">${items
        .map((item, idx) => {
          const type = item.type || ReloaderCapt.detectWatchlistItemType(item.value, mode);
          const badge = typeBadgeLabel(type);
          const safeVal = ReloaderCapt.escapeHtml(item.value);
          return `
            <span class="wl-chip wl-chip-${ReloaderCapt.escapeHtml(type)}">
              <span class="wl-chip-type">${badge}</span>
              <span class="wl-chip-text" title="${safeVal}">${safeVal}</span>
              <button type="button" class="wl-chip-rm" data-wl-rm="${idx}" title="Remover">×</button>
            </span>`;
        })
        .join("")}</div>`;

      itemsBox.querySelectorAll("[data-wl-rm]").forEach((rmBtn) => {
        rmBtn.addEventListener("click", () => {
          const rmIdx = Number(rmBtn.getAttribute("data-wl-rm"));
          mutateCurrentMonitor((mon) => {
            mon.watchlistItems.splice(rmIdx, 1);
            if (!mon.watchlistItems.length && !mon.targets?.length && !mon.selector && !mon.keyword) {
              mon.alertTriggered = false;
              mon.alertSlides = [];
            }
          });
        });
      });
    }

    function renderTemplatesDrawer() {
      if (!templatesDrawer) return;
      templatesDrawer.innerHTML =
        BUILTIN_TEMPLATES.map(
          (tpl) => `
          <button type="button" class="wl-tpl-item" data-wl-tpl="${tpl.id}">
            <span>${ReloaderCapt.escapeHtml(tpl.name)}</span>
            <small>${tpl.items.length} itens</small>
          </button>`
        ).join("") +
        `<button type="button" class="wl-tpl-item wl-tpl-save" id="wl-save-default-btn">
          <span>💾 Salvar lista atual como Padrão</span>
        </button>`;

      templatesDrawer.querySelectorAll("[data-wl-tpl]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const tpl = BUILTIN_TEMPLATES.find((t) => t.id === btn.getAttribute("data-wl-tpl"));
          if (!tpl) return;
          mutateCurrentMonitor((mon) => {
            mon.watchlistMode = tpl.mode;
            for (const word of tpl.items) {
              const item = ReloaderCapt.sanitizeWatchlistItem(word, tpl.mode);
              if (
                item &&
                !mon.watchlistItems.some((e) => e.value.toLowerCase() === item.value.toLowerCase())
              ) {
                mon.watchlistItems.push(item);
              }
            }
            mon.vigiaActive = true;
            mon.keywordMonitorPaused = false;
            mon.lastResult = `🪄 Modelo "${tpl.name}" aplicado (${mon.watchlistItems.length} itens)`;
          });
          templatesDrawer.classList.add("hidden");
        });
      });

      document.getElementById("wl-save-default-btn")?.addEventListener("click", () => {
        const activeTab = getActiveTab?.();
        chrome.storage.local.get(["monitors"], (data) => {
          const monitors = data.monitors || [];
          const idx = ReloaderCaptPopupState.findMonitor(monitors, activeTab?.url);
          const list = idx > -1 ? (monitors[idx].watchlistItems || []).map((i) => i.value) : [];
          if (list.length > 0) {
            chrome.storage.local.set({ defaultWatchlistKeywords: list });
          }
          templatesDrawer.classList.add("hidden");
        });
      });
    }

    modeButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.getAttribute("data-wl-mode") || "found";
        updateModeUI(nextMode);
        mutateCurrentMonitor((mon) => {
          mon.watchlistMode = nextMode;
          mon.watchlistItems = (mon.watchlistItems || []).map((item) => ({
            ...item,
            type: ReloaderCapt.detectWatchlistItemType(item.value, nextMode)
          }));
        });
      });
    });

    addBtn.addEventListener("click", () => addRawEntries(inputEl.value));

    inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addRawEntries(inputEl.value);
      }
    });

    // Colar lista multi-linha adiciona todos os itens de uma vez
    inputEl.addEventListener("paste", (e) => {
      const pasted = e.clipboardData?.getData("text") || "";
      if (pasted.includes("\n")) {
        e.preventDefault();
        addRawEntries(pasted);
      }
    });

    useDefaultsBtn?.addEventListener("click", () => {
      chrome.storage.local.get(["defaultWatchlistKeywords"], (data) => {
        const defaults =
          Array.isArray(data.defaultWatchlistKeywords) && data.defaultWatchlistKeywords.length > 0
            ? data.defaultWatchlistKeywords
            : DEFAULT_KEYWORDS_FALLBACK;
        addRawEntries(defaults.join("\n"));
      });
    });

    clearBtn?.addEventListener("click", () => {
      mutateCurrentMonitor((mon) => {
        mon.watchlistItems = [];
        mon.alertTriggered = false;
        mon.alertSlides = [];
        mon.lastResult = "🗑️ Lista de palavras-chave limpa";
      });
    });

    templatesBtn?.addEventListener("click", () => {
      if (!templatesDrawer) return;
      const willOpen = templatesDrawer.classList.contains("hidden");
      if (willOpen) renderTemplatesDrawer();
      templatesDrawer.classList.toggle("hidden");
    });

    autoClickChk?.addEventListener("change", (e) => {
      const enabled = e.target.checked;
      updateAutoClickUI(enabled, enabled && newTabChk?.checked);
      mutateCurrentMonitor((mon) => {
        mon.autoClickOnMatch = enabled;
        if (!enabled) mon.autoClickNewTab = false;
      });
    });

    newTabChk?.addEventListener("change", (e) => {
      const newTab = e.target.checked;
      mutateCurrentMonitor((mon) => {
        mon.autoClickNewTab = Boolean(mon.autoClickOnMatch && newTab);
      });
    });

    return { render };
  }

  globalScope.ReloaderCaptPopupWatchlist = Object.freeze({ init });
})(typeof globalThis !== "undefined" ? globalThis : window);
