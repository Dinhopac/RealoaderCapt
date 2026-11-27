(function () {
  "use strict";

  let activeTab = null;
  let currentPopupMonitor = null;
  let uiClockInterval = null;
  let watchlistController = null;

  const TIMING_FIELDS = new Set([
    "intervalSec",
    "minSec",
    "maxSec",
    "antiBlockJitter"
  ]);

  document.addEventListener("DOMContentLoaded", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tab;

    ReloaderCaptPopupMain.init({
      onReady: () => {
        watchlistController = ReloaderCaptPopupWatchlist.init({
          getActiveTab: () => activeTab,
          onSynced: () => loadPopupData(false)
        });
        bindPlayerAndActionEvents();
        loadPopupData(true);
        startLivePopupClock();
      }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.monitors || changes.showFloatingWidget || changes.darkModeByUrl) {
        loadPopupData(false);
      }
    });
  });

  function renderTimerDigits(seconds) {
    ReloaderCaptPopupUI?.renderTimer(seconds);
  }

  function getExactRemainingSeconds(mon) {
    return (
      ReloaderCaptPopupState?.getRemainingSeconds(mon) ??
      (Number(document.getElementById("intervalSec")?.value) || 25)
    );
  }

  function playPopupSoundPreview(soundType = "chime") {
    ReloaderCaptPopupAudio?.preview(soundType);
  }

  function stopActiveAlertOnly() {
    chrome.storage.local.get(["monitors"], (data) => {
      const monitors = data.monitors || [];
      const idx = findCurrentMonitorIndex(monitors);
      if (idx > -1) {
        monitors[idx] = ReloaderCaptPopupControls.stopMonitorAlert(monitors[idx]);
      }
      chrome.storage.local.set({ monitors }, () => {
        if (activeTab?.id) {
          chrome.tabs
            .sendMessage(activeTab.id, { action: "stop-alert-only" })
            .catch(() => {});
        }
        loadPopupData(false);
      });
    });
  }

  function startLivePopupClock() {
    if (uiClockInterval) clearInterval(uiClockInterval);
    uiClockInterval = setInterval(() => {
      if (!currentPopupMonitor || currentPopupMonitor.status !== "running") return;
      renderTimerDigits(getExactRemainingSeconds(currentPopupMonitor));
    }, 1000);
  }

  async function triggerDirectPageCapture() {
    const [freshTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (freshTab) activeTab = freshTab;
    await ReloaderCaptPopupCapture.triggerDirectCapture(activeTab);
  }

  function addPhrasesFromKeywordInput() {
    const kwInput = document.getElementById("keyword");
    const selInput = document.getElementById("selector");
    const exInput = document.getElementById("excludeSelector");
    const condInput = document.getElementById("condition");
    const phrases = ReloaderCaptPopupCapture.parseKeywordLines(kwInput?.value || "");

    if (!phrases.length) {
      triggerDirectPageCapture();
      return;
    }

    const selector = selInput?.value.trim() || currentPopupMonitor?.selector || "";
    const excludeSelector = exInput?.value.trim() || currentPopupMonitor?.excludeSelector || "";
    const condition = condInput?.value || "found";

    addTargetsBatchToCurrentMonitor(
      phrases.map((phrase, idx) => ({
        id: `${Date.now()}-${idx}`,
        label: phrase,
        keyword: phrase,
        selector,
        excludeSelector,
        capturedColor: currentPopupMonitor?.capturedColor || "",
        capturedColorName: currentPopupMonitor?.capturedColorName || "",
        condition
      })),
      () => {
        if (kwInput) kwInput.value = "";
      }
    );
  }

  function autoSaveMonitorFields(changedFieldId = "") {
    if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)) return;
    const config = getFormConfig();
    chrome.storage.local.set({ defaultInterval: config.intervalSec });

    chrome.storage.local.get(["monitors"], (data) => {
      const monitors = data.monitors || [];
      const idx = findCurrentMonitorIndex(monitors);
      const existing = idx > -1 ? monitors[idx] : null;

      // Evita criar monitor fantasma na aba apenas por mudar intervalo antes de iniciar
      if (!existing && TIMING_FIELDS.has(changedFieldId)) {
        return;
      }

      const patch = {
        ...config,
        keywordMonitorPaused: !config.vigiaActive
      };

      if (TIMING_FIELDS.has(changedFieldId) || !existing?.nextReloadAt) {
        const nextSec = ReloaderCaptPopupState.computeInitialIntervalSeconds(config);
        patch.nextReloadAt =
          existing?.status === "running" ? Date.now() + nextSec * 1000 : null;
      }

      // Reset de baseline se usuário mudar seletor ou regra principal
      if (changedFieldId === "selector" || changedFieldId === "excludeSelector" || changedFieldId === "condition") {
        patch.baselineText = "";
        patch.baselineTable = null;
      }

      const updated = upsertMonitorInList(monitors, idx, patch);

      chrome.storage.local.set({ monitors }, () => {
        if (activeTab?.id) {
          chrome.runtime
            .sendMessage({
              action: "sync-monitor-state",
              tabId: activeTab.id,
              clearHighlights: !config.vigiaActive,
              runImmediateInspect: config.vigiaActive,
              monitor: updated
            })
            .catch(() => {});
        }
      });
    });
  }

  function togglePageDarkMode(forcedValue) {
    if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)) return;
    const pageKey = ReloaderCapt.getPageKey(activeTab.url);

    chrome.storage.local.get(["darkModeByUrl", "monitors"], (data) => {
      const darkMap = data.darkModeByUrl || {};
      const monitors = data.monitors || [];
      const idx = findCurrentMonitorIndex(monitors);

      const currentDark = Boolean(darkMap[pageKey] ?? (idx > -1 ? monitors[idx].darkMode : false));
      const nextDark = typeof forcedValue === "boolean" ? forcedValue : !currentDark;

      darkMap[pageKey] = nextDark;
      if (idx > -1) {
        monitors[idx].darkMode = nextDark;
      }

      chrome.storage.local.set({ darkModeByUrl: darkMap, monitors }, () => {
        ReloaderCaptPopupUI?.updateDarkMode(nextDark);
        if (activeTab?.id) {
          chrome.runtime
            .sendMessage({
              action: "set-tab-dark-mode",
              tabId: activeTab.id,
              enableDark: nextDark
            })
            .catch(() => {});
        }
      });
    });
  }

  function bindPlayerAndActionEvents() {
    // Presets rápidos de intervalo (Auto Refresh Plus)
    document.querySelectorAll("[data-preset-sec]").forEach((presetBtn) => {
      presetBtn.addEventListener("click", () => {
        const sec = Number(presetBtn.getAttribute("data-preset-sec")) || 25;
        const intervalInput = document.getElementById("intervalSec");
        const minInput = document.getElementById("minSec");
        const maxInput = document.getElementById("maxSec");
        if (intervalInput) intervalInput.value = String(sec);
        if (minInput) minInput.value = "";
        if (maxInput) maxInput.value = "";
        renderTimerDigits(sec);
        autoSaveMonitorFields("intervalSec");
      });
    });

    // 1. PLAY / STOP DO RELOADER
    document.getElementById("toggle-btn")?.addEventListener("click", () => {
      if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)) return;
      const config = getFormConfig();

      chrome.storage.local.get(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const idx = findCurrentMonitorIndex(monitors);
        const isCurrentlyRunning = idx > -1 && monitors[idx].status === "running";
        const nextStatus = ReloaderCaptPopupControls.getNextToggleStatus(
          isCurrentlyRunning ? "running" : "paused"
        );
        const firstIntervalSec = ReloaderCaptPopupState.computeInitialIntervalSeconds(config);

        const updatedMon = upsertMonitorInList(monitors, idx, {
          ...config,
          tabId: activeTab.id,
          nextReloadAt:
            nextStatus === "running" ? Date.now() + firstIntervalSec * 1000 : null,
          cooldownLevel: 0,
          cooldownUntil: null,
          status: nextStatus,
          lastResult:
            nextStatus === "running"
              ? `🟢 Rodando (${config.reloadMode})`
              : "⏸ Pausado pelo Player"
        });

        if (nextStatus === "paused" && !ReloaderCapt.isVigiaActive(updatedMon)) {
          updatedMon.alertTriggered = false;
          updatedMon.alertSlides = [];
        }

        currentPopupMonitor = updatedMon;

        chrome.storage.local.set({ monitors }, () => {
          chrome.runtime
            .sendMessage({
              action: "sync-monitor-state",
              tabId: activeTab.id,
              clearHighlights: nextStatus === "paused" && !ReloaderCapt.isVigiaActive(updatedMon),
              runImmediateInspect: nextStatus === "running",
              monitor: updatedMon
            })
            .catch(() => {});
          ReloaderCaptPopupUI?.updatePlayer(
            nextStatus,
            nextStatus === "running" ? firstIntervalSec : config.intervalSec,
            ReloaderCapt.isMonitorAlerting(updatedMon),
            false
          );
        });
      });
    });

    // 2. CONTROLE EXCLUSIVO DA VIGIA DE ALERTA (SEM PRECISAR DE F5)
    document.getElementById("vigia-toggle-btn")?.addEventListener("click", () => {
      if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)) return;
      const config = getFormConfig();

      chrome.storage.local.get(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const idx = findCurrentMonitorIndex(monitors);
        const mon = idx > -1 ? monitors[idx] : null;
        const nextVigiaState = ReloaderCaptPopupControls.getNextVigiaState(mon);

        const updatedMon = upsertMonitorInList(monitors, idx, {
          ...config,
          tabId: activeTab.id,
          vigiaActive: nextVigiaState,
          keywordMonitorPaused: !nextVigiaState,
          alertTriggered: nextVigiaState ? mon?.alertTriggered || false : false,
          alertSlides: nextVigiaState ? mon?.alertSlides || [] : [],
          lastResult: nextVigiaState
            ? "🟢 Vigia em tempo real ativa"
            : "⏸️ Vigia pausada pelo usuário"
        });

        currentPopupMonitor = updatedMon;

        chrome.storage.local.set({ monitors }, () => {
          ReloaderCaptPopupUI?.updateVigia(nextVigiaState);
          chrome.runtime
            .sendMessage({
              action: "sync-monitor-state",
              tabId: activeTab.id,
              clearHighlights: !nextVigiaState,
              runImmediateInspect: nextVigiaState,
              monitor: updatedMon
            })
            .catch(() => {});

          ReloaderCaptPopupUI?.updatePlayer(
            updatedMon.status,
            getExactRemainingSeconds(updatedMon),
            ReloaderCapt.isMonitorAlerting(updatedMon),
            Boolean(updatedMon.cooldownUntil && updatedMon.cooldownUntil > Date.now())
          );
        });
      });
    });

    document.getElementById("liveDomWatchEnabled")?.addEventListener("change", (e) => {
      saveOrUpdateCurrentTabMonitor({ liveDomWatchEnabled: e.target.checked }, (updated) => {
        if (activeTab?.id) {
          chrome.runtime
            .sendMessage({
              action: "sync-monitor-state",
              tabId: activeTab.id,
              monitor: updated
            })
            .catch(() => {});
        }
      });
    });

    document.getElementById("reload-now-btn")?.addEventListener("click", (e) => {
      if (!activeTab?.id) return;
      const bypassCache =
        Boolean(e.shiftKey) || document.getElementById("reloadMode")?.value === "aggressive";
      chrome.tabs.reload(activeTab.id, { bypassCache });
    });

    document.getElementById("dark-mode-btn")?.addEventListener("click", () => {
      togglePageDarkMode();
    });

    document.getElementById("pageDarkMode")?.addEventListener("change", (e) => {
      togglePageDarkMode(e.target.checked);
    });

    document.getElementById("showFloatingWidget")?.addEventListener("change", (e) => {
      chrome.storage.local.set({ showFloatingWidget: e.target.checked });
    });

    document.getElementById("open-dashboard")?.addEventListener("click", () => {
      chrome.tabs.create({ url: chrome.runtime.getURL("dashboard.html") });
    });

    [
      "intervalSec",
      "minSec",
      "maxSec",
      "maxChecks",
      "reloadMode",
      "matchMode",
      "antiBlockJitter",
      "pauseOnCaptcha",
      "pauseOnUserActivity",
      "stopOnTrigger",
      "focusTabOnAlert",
      "autoClickOnMatch",
      "notifyExternal",
      "selector",
      "excludeSelector",
      "keyword",
      "condition"
    ].forEach((id) => {
      document.getElementById(id)?.addEventListener("change", () => autoSaveMonitorFields(id));
    });

    document.getElementById("intervalSec")?.addEventListener("input", (e) => {
      const val = Number(e.target.value) || 1;
      renderTimerDigits(val);
    });

    document.getElementById("add-kw-preset-btn")?.addEventListener("click", (e) => {
      e.preventDefault();
      triggerDirectPageCapture();
    });

    document.getElementById("keyword")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        addPhrasesFromKeywordInput();
      }
    });

    document.getElementById("accumulated-chips")?.addEventListener("click", (e) => {
      if (!e.target.closest("[data-del-idx]")) {
        triggerDirectPageCapture();
      }
    });

    document.getElementById("soundType")?.addEventListener("change", (e) => {
      playPopupSoundPreview(e.target.value);
      autoSaveMonitorFields("soundType");
    });

    document.getElementById("test-sound-btn")?.addEventListener("click", () => {
      const currentSound = document.getElementById("soundType")?.value || "chime";
      playPopupSoundPreview(currentSound);
    });

    document.getElementById("stop-alert-btn")?.addEventListener("click", stopActiveAlertOnly);

    document.getElementById("del-kw-preset-btn")?.addEventListener("click", () => {
      const kwEl = document.getElementById("keyword");
      const selEl = document.getElementById("selector");
      const exEl = document.getElementById("excludeSelector");
      if (kwEl) kwEl.value = "";
      if (selEl) selEl.value = "";
      if (exEl) exEl.value = "";

      chrome.storage.local.get(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const idx = findCurrentMonitorIndex(monitors);
        if (idx > -1) {
          monitors[idx].targets = [];
          monitors[idx].alertSlides = [];
          monitors[idx].keyword = "";
          monitors[idx].selector = "";
          monitors[idx].excludeSelector = "";
          monitors[idx].xpath = "";
          monitors[idx].baselineText = "";
          monitors[idx].baselineTable = null;
          monitors[idx].alertTriggered = false;
          monitors[idx].lastResult = "🗑️ Toda a lista acumulada foi apagada";
        }

        chrome.storage.local.set(
          {
            monitors,
            keywordPresets: [],
            capturedPresetsMap: {}
          },
          () => {
            if (activeTab?.id) {
              chrome.tabs
                .sendMessage(activeTab.id, { action: "clear-highlights" })
                .catch(() => {});
            }
            loadPopupData(false);
          }
        );
      });
    });
  }

  function addTargetsBatchToCurrentMonitor(newTargets, callback) {
    if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url) || !newTargets.length) {
      if (callback) callback();
      return;
    }
    chrome.storage.local.get(["monitors", "keywordPresets"], (data) => {
      const monitors = data.monitors || [];
      const presets = Array.isArray(data.keywordPresets) ? data.keywordPresets : [];
      const idx = findCurrentMonitorIndex(monitors);
      const current = upsertMonitorInList(monitors, idx, {});
      const targets = Array.isArray(current.targets) ? current.targets : [];

      for (const target of newTargets) {
        if (target.label && !presets.includes(target.label)) {
          presets.unshift(target.label);
        }
        if (!targets.some((t) => t.label === target.label && t.selector === target.selector)) {
          targets.push(target);
        }
      }

      const last = newTargets[newTargets.length - 1];
      current.targets = targets;
      current.keyword = last.keyword || current.keyword;
      current.selector = last.selector || current.selector;

      chrome.storage.local.set({ monitors, keywordPresets: presets }, () => {
        if (activeTab?.id) {
          chrome.runtime
            .sendMessage({
              action: "sync-monitor-state",
              tabId: activeTab.id,
              runImmediateInspect: ReloaderCapt.isVigiaActive(current),
              monitor: current
            })
            .catch(() => {});
        }
        loadPopupData(false);
        if (callback) callback();
      });
    });
  }

  function renderAccumulatedChips(monitor) {
    ReloaderCaptPopupCapture.renderChips(monitor);
    const container = document.getElementById("accumulated-chips");
    if (!container) return;
    container.querySelectorAll("[data-del-idx]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const delIdx = Number(btn.getAttribute("data-del-idx"));
        chrome.storage.local.get(["monitors"], (data) => {
          const monitors = data.monitors || [];
          const mIdx = findCurrentMonitorIndex(monitors);
          if (mIdx > -1) {
            if (Array.isArray(monitors[mIdx].targets) && monitors[mIdx].targets.length > 0) {
              monitors[mIdx].targets.splice(delIdx, 1);
            } else {
              monitors[mIdx].selector = "";
              monitors[mIdx].keyword = "";
            }
            chrome.storage.local.set({ monitors });
          }
        });
      });
    });
  }

  function findCurrentMonitorIndex(monitors) {
    return ReloaderCaptPopupState.findMonitor(monitors, activeTab?.url);
  }

  function upsertMonitorInList(monitors, idx, patch) {
    return ReloaderCaptPopupState.upsertMonitor(monitors, idx, activeTab, patch);
  }

  function saveOrUpdateCurrentTabMonitor(patch, callback) {
    if (!activeTab?.url || !/^https?:\/\//i.test(activeTab.url)) return;
    chrome.storage.local.get(["monitors"], (data) => {
      const monitors = data.monitors || [];
      const idx = findCurrentMonitorIndex(monitors);
      const updated = upsertMonitorInList(monitors, idx, patch);
      chrome.storage.local.set({ monitors }, () => {
        if (callback) callback(updated);
      });
    });
  }

  function loadPopupData(fillInputs = false) {
    chrome.storage.local.get(
      ["monitors", "defaultInterval", "showFloatingWidget", "darkModeByUrl"],
      (data) => {
        const monitors = data.monitors || [];
        const fallbackSec = data.defaultInterval || 25;
        const darkMap = data.darkModeByUrl || {};

        const widgetChk = document.getElementById("showFloatingWidget");
        if (widgetChk) widgetChk.checked = data.showFloatingWidget !== false;

        if (!activeTab?.url) {
          renderTimerDigits(fallbackSec);
          return;
        }

        const pageKey = ReloaderCapt.getPageKey(activeTab.url);
        const idx = findCurrentMonitorIndex(monitors);
        const current = idx > -1 ? monitors[idx] : null;
        currentPopupMonitor = current;

        const isTabDark = Boolean(darkMap[pageKey] ?? current?.darkMode);
        ReloaderCaptPopupUI?.updateDarkMode(isTabDark);

        if (current) {
          const isVigiaOn = ReloaderCapt.isVigiaActive(current);
          ReloaderCaptPopupUI?.updateVigia(isVigiaOn);

          const liveDomChk = document.getElementById("liveDomWatchEnabled");
          if (liveDomChk) liveDomChk.checked = current.liveDomWatchEnabled !== false;

          if (fillInputs) {
            document.getElementById("intervalSec").value = current.intervalSec || 25;
            document.getElementById("minSec").value = current.minSec || "";
            document.getElementById("maxSec").value = current.maxSec || "";
            document.getElementById("maxChecks").value = current.maxChecks || "";
            document.getElementById("reloadMode").value = ReloaderCapt.resolveReloadMode(current);
            document.getElementById("matchMode").value = current.matchMode || "exact";
            document.getElementById("keyword").value = current.keyword || "";
            document.getElementById("condition").value = current.condition || "any_change";
            document.getElementById("selector").value = current.selector || "";
            document.getElementById("excludeSelector").value = current.excludeSelector || "";
            document.getElementById("soundType").value = current.soundType || "chime";
            document.getElementById("antiBlockJitter").checked = Boolean(current.antiBlockJitter);
            document.getElementById("pauseOnCaptcha").checked = current.pauseOnCaptcha !== false;
            document.getElementById("pauseOnUserActivity").checked = Boolean(current.pauseOnUserActivity);
            document.getElementById("stopOnTrigger").checked = Boolean(current.stopOnTrigger);
            document.getElementById("focusTabOnAlert").checked = Boolean(current.focusTabOnAlert);
            document.getElementById("autoClickOnMatch").checked = Boolean(current.autoClickOnMatch);
            document.getElementById("notifyExternal").checked = current.notifyExternal !== false;
          }

          const soundSelect = document.getElementById("soundType");
          if (soundSelect && current.soundType) {
            soundSelect.value = current.soundType;
          }

          renderAccumulatedChips(current);
          watchlistController?.render(current);
          const countLabel = document.getElementById("reload-count-label");
          if (countLabel) {
            const limitText = current.maxChecks > 0 ? `/${current.maxChecks}` : "";
            countLabel.textContent = `• ${current.checks || 0}${limitText} ciclos`;
          }

          const displaySec = getExactRemainingSeconds(current);
          const hasRealAlert = ReloaderCapt.isMonitorAlerting(current);
          const inCooldown = Boolean(current.cooldownUntil && current.cooldownUntil > Date.now());

          ReloaderCaptPopupUI?.updatePlayer(
            current.status,
            displaySec,
            hasRealAlert,
            inCooldown
          );
        } else {
          ReloaderCaptPopupUI?.updateVigia(false);
          if (fillInputs) {
            document.getElementById("intervalSec").value = fallbackSec;
            document.getElementById("reloadMode").value = "normal";
            document.getElementById("matchMode").value = "exact";
            document.getElementById("antiBlockJitter").checked = false;
            document.getElementById("pauseOnUserActivity").checked = false;
            document.getElementById("stopOnTrigger").checked = false;
            document.getElementById("focusTabOnAlert").checked = false;
            document.getElementById("autoClickOnMatch").checked = false;
            document.getElementById("notifyExternal").checked = true;
          }
          renderAccumulatedChips(null);
          watchlistController?.render(null);
          ReloaderCaptPopupUI?.updatePlayer("paused", fallbackSec, false, false);
        }
      }
    );
  }

  function getFormConfig() {
    return ReloaderCaptPopupState.getFormConfig(document);
  }
})();
