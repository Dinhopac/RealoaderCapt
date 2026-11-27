(function () {
  "use strict";

  if (typeof window._arpTeardown === "function") {
    window._arpTeardown();
  }

  document.getElementById("auto-btn")?.remove();
  document.getElementById("arp-floating-btn")?.remove();
  document.getElementById("arp-floating-menu")?.remove();
  document.getElementById("arp-picker-banner")?.remove();
  document.getElementById("arp-distill-overlay-layer")?.remove();
  if (window._arpLiveWatcher) clearInterval(window._arpLiveWatcher);
  if (window._arpDomObserver) {
    window._arpDomObserver.disconnect();
    window._arpDomObserver = null;
  }

  const DEFAULT_KEYWORDS = [
    "Disponível",
    "Online",
    "Atendimento",
    "03:00",
    "05:00",
    "Vermelho",
    "Verde"
  ];

  let currentMonitor = null;
  let savedKeywords = [...DEFAULT_KEYWORDS];
  let showFloatingWidget = true;
  let pageDarkMode = false;
  let soundSilencedByButton = false;
  let lastAlertSignature = "";
  let lastAutoClickAt = 0;
  let lastHeartbeatAt = 0;
  let tickCounter = 0;
  let carouselIndex = 0;

  const userActivity = ReloaderCaptObserver.createUserActivityTracker(6000);
  const debouncedStorageSync = ReloaderCaptMain.debounce(() => syncUIWithStorage(), 120);

  const btn = document.createElement("div");
  btn.id = "arp-floating-btn";
  btn.innerHTML = `<span class="arp-dot"></span> <span id="arp-timer">OFF</span>`;
  document.body.appendChild(btn);
  btn.addEventListener("click", () => toggleFloatingMenu());

  function findMonitorForCurrentPage(monitors) {
    if (!Array.isArray(monitors)) return null;
    return (
      monitors.find((m) => ReloaderCapt.isSamePage(location.href, m.url, m.matchMode)) || null
    );
  }

  function isMonitoringActive(mon) {
    return ReloaderCapt.isVigiaActive(mon);
  }

  function loadKeywordPresets(cb) {
    const pageKey = ReloaderCapt.getPageKey(location.href);
    ReloaderCapt.safeStorageGet(
      ["keywordPresets", "showFloatingWidget", "darkModeByUrl", "monitors"],
      (data) => {
        if (Array.isArray(data.keywordPresets) && data.keywordPresets.length > 0) {
          savedKeywords = data.keywordPresets;
        } else {
          ReloaderCapt.safeStorageSet({ keywordPresets: DEFAULT_KEYWORDS });
        }

        showFloatingWidget = data.showFloatingWidget !== false;
        const darkMap = data.darkModeByUrl || {};
        const mon = findMonitorForCurrentPage(data.monitors);
        pageDarkMode = Boolean(darkMap[pageKey] ?? mon?.darkMode);

        ReloaderCaptUI.applyWidgetVisibility(showFloatingWidget, btn, null);
        ReloaderCaptUI.setDarkPageMode(pageDarkMode);
        if (cb) cb(savedKeywords);
      }
    );
  }

  function setTabDarkMode(enableDark, cb) {
    pageDarkMode = Boolean(enableDark);
    ReloaderCaptUI.setDarkPageMode(pageDarkMode);
    const pageKey = ReloaderCapt.getPageKey(location.href);

    ReloaderCapt.safeStorageGet(["darkModeByUrl", "monitors"], (data) => {
      const darkMap = data.darkModeByUrl || {};
      darkMap[pageKey] = pageDarkMode;

      const monitors = data.monitors || [];
      const idx = monitors.findIndex((m) =>
        ReloaderCapt.isSamePage(location.href, m.url, m.matchMode)
      );
      if (idx > -1) {
        monitors[idx].darkMode = pageDarkMode;
      }

      ReloaderCapt.safeStorageSet({ darkModeByUrl: darkMap, monitors }, () => {
        if (cb) cb();
      });
    });
  }

  function manualStopActiveAlert(
    lastResult = "🔕 Alerta parado manualmente no botão",
    onStopped,
    monitor = currentMonitor
  ) {
    soundSilencedByButton = true;
    ReloaderCaptAlert.stop();
    ReloaderCaptUI.clearHighlights(document);
    btn.classList.remove("arp-triggered");
    if (monitor?.status === "running") {
      btn.classList.add("arp-active");
    }

    if (monitor?.id) {
      updateMonitorStatus(
        monitor.id,
        {
          alertTriggered: false,
          alertSlides: [],
          lastResult
        },
        onStopped
      );
    }
  }

  function accumulateTargetItem(targetObj, replaceSingleCellsOfSameColumn = false, onDone) {
    ReloaderCapt.safeStorageGet(["monitors", "keywordPresets", "capturedPresetsMap"], (data) => {
      const monitors = data.monitors || [];
      const presets = Array.isArray(data.keywordPresets)
        ? data.keywordPresets
        : [...DEFAULT_KEYWORDS];
      const presetsMap = data.capturedPresetsMap || {};

      if (targetObj.label) {
        const cleanIdx = presets.indexOf(targetObj.label);
        if (cleanIdx > -1) presets.splice(cleanIdx, 1);
        presets.unshift(targetObj.label);
        presetsMap[targetObj.label] = {
          selector: targetObj.selector,
          xpath: targetObj.xpath,
          keyword: targetObj.keyword || targetObj.label,
          capturedColor: targetObj.capturedColor,
          capturedColorName: targetObj.capturedColorName,
          condition: targetObj.condition || "not_equals"
        };
        savedKeywords = presets;
      }

      const idx = monitors.findIndex((m) =>
        ReloaderCapt.isSamePage(location.href, m.url, m.matchMode)
      );
      let mon = idx > -1 ? monitors[idx] : null;
      if (!mon) {
        mon = {
          id: Date.now().toString(),
          name: document.title || location.hostname,
          url: location.href,
          matchMode: "exact",
          intervalSec: 25,
          nextReloadAt: Date.now() + 25000,
          antiBlockJitter: false,
          reloadMode: "normal",
          stealthMode: false,
          pauseOnCaptcha: true,
          pauseOnUserActivity: false,
          liveDomWatchEnabled: true,
          stopOnTrigger: false,
          focusTabOnAlert: false,
          autoClickOnMatch: false,
          notifyExternal: true,
          darkMode: pageDarkMode,
          condition: targetObj.condition || "any_change",
          soundType: "chime",
          targets: [],
          changeHistory: [],
          alertSlides: [],
          status: "running",
          vigiaActive: true,
          keywordMonitorPaused: false,
          cooldownLevel: 0,
          cooldownUntil: null,
          checks: 0
        };
        monitors.push(mon);
      }
      if (!Array.isArray(mon.targets)) mon.targets = [];

      if (replaceSingleCellsOfSameColumn && targetObj.keyword) {
        mon.targets = mon.targets.filter(
          (t) => t.isMultiMatch || !String(t.label || "").startsWith(`${targetObj.keyword} (`)
        );
      }

      const existingIdx = mon.targets.findIndex(
        (t) => t.selector === targetObj.selector && t.label === targetObj.label
      );
      if (existingIdx > -1) {
        mon.targets[existingIdx] = { ...mon.targets[existingIdx], ...targetObj };
        carouselIndex = existingIdx;
      } else {
        mon.targets.push(targetObj);
        carouselIndex = mon.targets.length - 1;
      }

      Object.assign(mon, {
        url: location.href,
        selector: targetObj.selector || mon.selector,
        xpath: targetObj.xpath || mon.xpath,
        capturedHref: targetObj.href || mon.capturedHref,
        capturedTag: targetObj.capturedTag || mon.capturedTag,
        capturedColor: targetObj.capturedColor || mon.capturedColor,
        capturedColorName: targetObj.capturedColorName || mon.capturedColorName,
        cardsCount: targetObj.cardsCount ?? mon.cardsCount,
        cardsSignature: targetObj.cardsSignature || mon.cardsSignature,
        keyword: targetObj.keyword || targetObj.label || mon.keyword,
        condition: targetObj.condition || mon.condition,
        keywordMonitorPaused: false,
        vigiaActive: true,
        lastResult: `📸 Captura #${mon.targets.length}: ${String(targetObj.label || "").slice(0, 32)}`
      });
      currentMonitor = mon;

      ReloaderCapt.safeStorageSet(
        { monitors, keywordPresets: presets, capturedPresetsMap: presetsMap },
        () => {
          onDone?.();
          syncUIWithStorage();
          if (ReloaderCapt.isMonitorActive(mon)) {
            inspectDocument(document, mon);
          }
        }
      );
    });
  }

  function addExcludeSelectorToCurrentMonitor(selectorStr, onDone) {
    if (!selectorStr) {
      onDone?.();
      return;
    }
    ReloaderCapt.safeStorageGet(["monitors"], (data) => {
      const monitors = data.monitors || [];
      const mon = findMonitorForCurrentPage(monitors);
      if (!mon) {
        onDone?.();
        return;
      }
      const existing = String(mon.excludeSelector || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (!existing.includes(selectorStr)) {
        existing.push(selectorStr);
      }
      mon.excludeSelector = existing.join(", ").slice(0, 500);
      mon.lastResult = `🚫 Seletor ignorado (anti-ruído): ${selectorStr.slice(0, 40)}`;
      ReloaderCapt.safeStorageSet({ monitors }, () => {
        onDone?.();
        syncUIWithStorage();
      });
    });
  }

  const picker = ReloaderCaptPicker.createPickerController({
    getCurrentCondition: () => currentMonitor?.condition || "any_change",
    onAccumulateTarget: accumulateTargetItem,
    onAddExcludeSelector: addExcludeSelectorToCurrentMonitor,
    onTargetsChanged: (mon) => {
      syncUIWithStorage();
      if (ReloaderCapt.isMonitorActive(mon)) {
        inspectDocument(document, mon);
      }
    },
    onClosed: () => toggleFloatingMenu(true)
  });

  window._arpStartPicker = picker.start;

  function toggleFloatingMenu(forceOpen = false) {
    const existing = document.getElementById("arp-floating-menu");
    if (existing) {
      existing.remove();
      if (!forceOpen) return;
    }

    loadKeywordPresets(() => {
      ReloaderCapt.safeStorageGet(["monitors", "monitorThumbnails"], (data) => {
        const monitors = data.monitors || [];
        const thumbnails =
          data.monitorThumbnails && typeof data.monitorThumbnails === "object"
            ? data.monitorThumbnails
            : {};
        const mon = findMonitorForCurrentPage(monitors) || currentMonitor;

        const checksCount = mon?.checks || 0;
        const isAlerting = ReloaderCapt.isMonitorAlerting(mon);
        const alertSlides = Array.isArray(mon?.alertSlides) ? mon.alertSlides : [];
        const targets = Array.isArray(mon?.targets) ? mon.targets : [];
        const activeList = alertSlides.length > 0 ? alertSlides : targets;

        if (carouselIndex >= activeList.length) carouselIndex = 0;
        if (carouselIndex < 0) carouselIndex = Math.max(0, activeList.length - 1);

        const activeSlide = activeList[carouselIndex] || null;
        const safeSelectorVal = ReloaderCapt.escapeHtml(
          activeSlide?.selector || mon?.selector || "Página inteira (body)"
        );
        const soundVal = mon?.soundType || "chime";
        const safeLastResultVal = ReloaderCapt.escapeHtml(
          activeSlide?.detail || mon?.lastResult || "Clique em ➕ para capturar alvos..."
        );

        const headerLabel =
          alertSlides.length > 0
            ? `<span style="color:#f87171;">🚨 Alerta Detectado (${alertSlides.length})</span>`
            : `<span>📸 Mini-Preview da Captura</span>`;

        const slideCountText =
          activeList.length > 0 ? `${carouselIndex + 1} / ${activeList.length}` : "0 / 0";
        const navButtonsHtml = `
          <div class="arp-carousel-nav">
            ${
              activeList.length > 1
                ? `<button id="arp-prev-slide" class="arp-carousel-btn" type="button" title="Slide anterior">◀</button>`
                : ""
            }
            <span style="color:#fde047; font-size:10.5px; font-weight:700;">${slideCountText}</span>
            ${
              activeList.length > 1
                ? `<button id="arp-next-slide" class="arp-carousel-btn" type="button" title="Próximo slide">▶</button>`
                : ""
            }
            ${
              alertSlides.length > 0
                ? `<button id="arp-clear-alerts-btn" class="arp-carousel-btn" type="button" title="Apagar todos os alertas" style="background:#7f1d1d !important; color:#fca5a5 !important; border-color:#dc2626 !important;">🗑️</button>`
                : ""
            }
          </div>`;

        const rawThumb =
          (activeSlide?.snapshotKey && thumbnails[activeSlide.snapshotKey]) ||
          activeSlide?.snapshotImg ||
          "";
        const safeImgUrl = ReloaderCapt.sanitizeImageDataUrl(rawThumb);
        const safeSlideColor = ReloaderCapt.sanitizeCssColor(
          activeSlide?.capturedColor,
          "#ef4444"
        );
        const safeSlideLabel = ReloaderCapt.escapeHtml(
          activeSlide?.label || activeSlide?.keyword || "Alerta"
        );
        const safeSlideTime = ReloaderCapt.escapeHtml(activeSlide?.capturedAt || "");

        const previewFrameHtml = safeImgUrl
          ? `<img src="${safeImgUrl}" class="arp-carousel-img" alt="Print do Alerta" />
             <div class="arp-carousel-caption">
               <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:210px; color:${activeSlide.isAlertSlide ? "#fde047" : "#f8fafc"};">
                 <i style="width:8px;height:8px;border-radius:50%;background:${safeSlideColor};display:inline-block;border:1px solid #fff;margin-right:4px;"></i>
                 ${safeSlideLabel}
               </span>
               <small style="color:#94a3b8;">${safeSlideTime}</small>
             </div>`
          : `<div style="text-align:center; padding:14px; color:#64748b; font-size:11.5px;">
               📸 Clique em <b>➕</b> para capturar colunas, preços ou tags na página.
             </div>`;

        const menu = document.createElement("div");
        menu.id = "arp-floating-menu";
        menu.innerHTML = `
          <div class="arp-menu-header">
            <span class="arp-menu-title">🛡️ ReloaderCapt Pro</span>
            <div class="arp-header-right">
              <span id="arp-live-checks-badge" class="arp-badge-count">${checksCount} ciclos</span>
              <button id="arp-demo-plus-pick" type="button" title="Capturar novo alvo (➕)" style="background:#334155 !important; color:#fff !important; border:1px solid #64748b !important;">➕</button>
              <button id="arp-dark-page-btn" type="button" title="Modo Dark nesta aba" style="background:${pageDarkMode ? "rgba(250,204,21,0.22)" : "#27303f"} !important; color:#fde047 !important; border:1px solid ${pageDarkMode ? "#eab308" : "#334155"} !important;">🌙</button>
              <button id="arp-hide-widget-btn" type="button" title="Ocultar widget" style="background:#27303f !important; color:#94a3b8 !important; border:1px solid #334155 !important;">👁️</button>
              <button id="arp-close-menu" type="button" title="Fechar">✕</button>
            </div>
          </div>

          <div class="arp-demo-item" style="border-color:${alertSlides.length > 0 ? "#ef4444" : "#2e3a4d"} !important;">
            <div class="arp-demo-label">${headerLabel}${navButtonsHtml}</div>
            <div class="arp-carousel-frame">${previewFrameHtml}</div>
          </div>

          <div class="arp-demo-item">
            <span class="arp-demo-label">Seletor CSS / XPath Monitorado</span>
            <div class="arp-demo-value" style="font-family:Consolas,monospace; font-size:11px; color:#60a5fa; word-break:break-all;">${safeSelectorVal}</div>
          </div>

          <div class="arp-demo-item">
            <span class="arp-demo-label">🔊 Áudio Contínuo (Para no botão 🔕 Parar)</span>
            <div style="display:flex; gap:5px; margin-top:2px; align-items:center;">
              <select id="arp-demo-sound-select" style="flex:1; color:#fde047 !important;">
                <option value="chime" ${soundVal === "chime" ? "selected" : ""}>🔔 Sino Cristalino</option>
                <option value="siren" ${soundVal === "siren" ? "selected" : ""}>🚨 Sirene de Emergência</option>
                <option value="radar" ${soundVal === "radar" ? "selected" : ""}>📡 Sonar Militar</option>
                <option value="arcade" ${soundVal === "arcade" ? "selected" : ""}>👾 8-Bit Retrô</option>
                <option value="urgent" ${soundVal === "urgent" ? "selected" : ""}>⚠️ Bip Triplo</option>
                <option value="mute" ${soundVal === "mute" ? "selected" : ""}>🔇 Silencioso</option>
              </select>
              <button id="arp-test-sound-btn" type="button" title="Testar som" style="background:#27303f !important; color:#fde047 !important; border:1px solid #475569 !important; width:28px !important; height:28px !important; border-radius:6px !important; cursor:pointer !important;">🔊</button>
              <button id="arp-stop-alert-btn" type="button" title="Parar alerta" style="background:linear-gradient(135deg,#ef4444,#b91c1c) !important; color:#fff !important; border:1px solid #f87171 !important; height:28px !important; border-radius:6px !important; cursor:pointer !important; font-size:11.5px !important; font-weight:700 !important; padding:0 9px !important;">🔕 Parar</button>
            </div>
          </div>

          <div class="arp-demo-item">
            <span class="arp-demo-label">Última Leitura / Diff</span>
            <div id="arp-live-last-result" class="arp-demo-value ${isAlerting || alertSlides.length > 0 ? "alert-text" : ""}">${safeLastResultVal}</div>
          </div>
        `;
        document.body.appendChild(menu);

        document.getElementById("arp-prev-slide")?.addEventListener("click", (e) => {
          e.stopPropagation();
          carouselIndex = (carouselIndex - 1 + activeList.length) % activeList.length;
          toggleFloatingMenu(true);
        });
        document.getElementById("arp-next-slide")?.addEventListener("click", (e) => {
          e.stopPropagation();
          carouselIndex = (carouselIndex + 1) % activeList.length;
          toggleFloatingMenu(true);
        });
        document.getElementById("arp-clear-alerts-btn")?.addEventListener("click", (e) => {
          e.stopPropagation();
          manualStopActiveAlert("🧹 Todos os alertas foram limpos", () => toggleFloatingMenu(true), mon);
        });
        document.getElementById("arp-close-menu")?.addEventListener("click", (e) => {
          e.stopPropagation();
          menu.remove();
        });
        document.getElementById("arp-demo-plus-pick")?.addEventListener("click", (e) => {
          e.stopPropagation();
          picker.start();
        });
        document.getElementById("arp-dark-page-btn")?.addEventListener("click", (e) => {
          e.stopPropagation();
          setTabDarkMode(!pageDarkMode, () => toggleFloatingMenu(true));
        });
        document.getElementById("arp-hide-widget-btn")?.addEventListener("click", (e) => {
          e.stopPropagation();
          showFloatingWidget = false;
          ReloaderCapt.safeStorageSet({ showFloatingWidget: false });
          ReloaderCaptUI.applyWidgetVisibility(false, btn, menu);
          menu.remove();
        });

        const soundSelect = document.getElementById("arp-demo-sound-select");
        soundSelect?.addEventListener("change", (e) => {
          const chosen = e.target.value;
          ReloaderCaptAlert.tone(chosen);
          if (mon) updateMonitorStatus(mon.id, { soundType: chosen });
        });
        document.getElementById("arp-test-sound-btn")?.addEventListener("click", (e) => {
          e.stopPropagation();
          ReloaderCaptAlert.tone(soundSelect?.value || "chime");
        });
        document.getElementById("arp-stop-alert-btn")?.addEventListener("click", (e) => {
          e.stopPropagation();
          manualStopActiveAlert();
        });
      });
    });
  }

  function buildAlertSignature(allMatches) {
    return allMatches
      .map((m) => `${m.selector}|${m.cellText}|${m.colorInfo?.raw || ""}`)
      .sort()
      .join("||");
  }

  function startPersistentAlertSound(soundType = "chime") {
    if (soundType === "mute" || soundSilencedByButton) return;
    ReloaderCaptAlert.start(soundType, () =>
      !soundSilencedByButton &&
      Boolean(currentMonitor) &&
      isMonitoringActive(currentMonitor) &&
      Boolean(currentMonitor.alertTriggered)
    );
  }

  function persistBaselines(monitor, baselineUpdates) {
    if (!baselineUpdates.length || !monitor?.id || !ReloaderCapt.isExtensionContextValid()) return;
    if (currentMonitor && String(currentMonitor.id) === String(monitor.id)) {
      for (const { targetIndex, patch } of baselineUpdates) {
        if (targetIndex === -1) {
          Object.assign(currentMonitor, patch);
        } else if (Array.isArray(currentMonitor.targets) && currentMonitor.targets[targetIndex]) {
          Object.assign(currentMonitor.targets[targetIndex], patch);
        }
      }
    }
    // Envia para a fila serializada no Service Worker (zero race condition)
    ReloaderCapt.safeSendMessage({
      action: "patch-baselines",
      monitorId: monitor.id,
      updates: baselineUpdates
    });
  }

  function inspectDocument(docRoot, monitor, httpStatus = null) {
    if (!monitor) return false;

    if (monitor.pauseOnCaptcha !== false) {
      const blockReason = ReloaderCaptRules.detectCaptchaOrBlock(docRoot, httpStatus);
      if (blockReason) {
        chrome.runtime
          .sendMessage({
            action: "captcha-cooldown",
            monitorId: monitor.id,
            reason: blockReason
          })
          .catch(() => {});
        return false;
      }
      if (monitor.cooldownLevel > 0) {
        chrome.runtime
          .sendMessage({
            action: "captcha-clear",
            monitorId: monitor.id
          })
          .catch(() => {});
      }
    }

    if (!isMonitoringActive(monitor)) {
      lastAlertSignature = "";
      ReloaderCaptAlert.stop();
      ReloaderCaptUI.clearHighlights(document);
      return false;
    }

    const hasTargets = Array.isArray(monitor.targets) && monitor.targets.length > 0;
    const hasWatchlist =
      Array.isArray(monitor.watchlistItems) && monitor.watchlistItems.length > 0;
    const hasPrimaryRule = Boolean(
      monitor.selector ||
        monitor.keyword ||
        monitor.condition === "any_change" ||
        monitor.condition === "table_change"
    );
    const rulesToCheck = hasTargets ? monitor.targets : hasPrimaryRule || !hasWatchlist ? [monitor] : [];
    const allMatches = [];
    const baselineUpdates = [];
    const colorCache = new Map();

    rulesToCheck.forEach((rule, index) => {
      const { matches, baselinePatch } = ReloaderCaptRules.inspectSingleRule(
        docRoot,
        rule,
        monitor.condition,
        savedKeywords,
        monitor.excludeSelector || "",
        colorCache
      );
      if (baselinePatch) {
        baselineUpdates.push({
          targetIndex: hasTargets ? index : -1,
          patch: baselinePatch
        });
      }
      if (matches.length > 0) {
        allMatches.push(...matches);
      }
    });

    if (hasWatchlist) {
      const watchlistMatches = ReloaderCaptRules.inspectWatchlistItems(
        docRoot,
        monitor,
        colorCache
      );
      if (watchlistMatches.length > 0) {
        allMatches.push(...watchlistMatches);
      }
    }

    if (baselineUpdates.length > 0) {
      persistBaselines(monitor, baselineUpdates);
    }

    if (allMatches.length > 0) {
      triggerContinuousMultiAlert(monitor, allMatches);
      return true;
    }

    lastAlertSignature = "";
    soundSilencedByButton = false;

    if (monitor.alertTriggered) {
      ReloaderCaptAlert.stop();
      ReloaderCaptUI.clearHighlights(document);
      const totalRules = rulesToCheck.length + (hasWatchlist ? monitor.watchlistItems.length : 0);
      updateMonitorStatus(monitor.id, {
        alertTriggered: false,
        alertSlides: [],
        lastResult: `✅ Todos os itens OK (${totalRules} regra[s]) às ${new Date().toLocaleTimeString()}`
      });
    }

    return false;
  }

  function triggerContinuousMultiAlert(monitor, allMatches) {
    if (!isMonitoringActive(monitor)) return;

    const signature = buildAlertSignature(allMatches);
    const isSameOngoingAlert =
      signature === lastAlertSignature && Boolean(monitor.alertTriggered);

    if (isSameOngoingAlert) {
      if (!soundSilencedByButton) {
        startPersistentAlertSound(monitor.soundType || "chime");
      }
      return;
    }

    lastAlertSignature = signature;
    soundSilencedByButton = false;
    startPersistentAlertSound(monitor.soundType || "chime");

    btn.classList.remove("arp-active");
    btn.classList.add("arp-triggered");

    ReloaderCaptUI.clearHighlights(document);

    const summaryText =
      allMatches.length === 1
        ? allMatches[0].msg
        : `🚨 ${allMatches.length} alertas detectados: ${allMatches.map((m) => m.slideTitle).join(" | ")}`;
    const primaryDiff = allMatches[0]?.diff || null;

    // Auto-Click opcional (Auto Refresh Plus) + suporte a Novo Separador com proteção anti-loop (8s)
    if (monitor.autoClickOnMatch && Date.now() - lastAutoClickAt > 8000) {
      const clickable = allMatches.find(
        (m) => m.el && m.el !== document.body && m.el.isConnected
      )?.el;
      if (clickable) {
        lastAutoClickAt = Date.now();
        const anchor =
          clickable.closest?.("a[href]") || clickable.querySelector?.("a[href]") || null;
        if (monitor.autoClickNewTab && anchor?.href && /^https?:\/\//i.test(anchor.href)) {
          chrome.runtime
            .sendMessage({
              action: "open-monitor-tab",
              url: anchor.href,
              active: true
            })
            .catch(() => {});
        } else {
          const targetClick = clickable.closest?.("a, button") || clickable;
          try {
            if (monitor.autoClickNewTab) {
              targetClick.dispatchEvent(
                new MouseEvent("click", {
                  bubbles: true,
                  cancelable: true,
                  ctrlKey: true,
                  metaKey: true
                })
              );
            } else {
              targetClick.click();
            }
          } catch {
            // Ignorado se o clique for bloqueado
          }
        }
      }
    }

    ReloaderCaptUI.captureMultipleAlertSlides(allMatches, (capturedAlertSlides) => {
      allMatches.forEach((m, idx) => {
        if (m.el && m.el !== document.body && m.el.isConnected) {
          ReloaderCaptUI.markHighlighted(m.el, "3px solid #eab308");
          if (idx === 0) {
            m.el.scrollIntoView({ behavior: "smooth", block: "center" });
          }
        }
      });

      carouselIndex = 0;

      const historyEntry = ReloaderCapt.sanitizeHistoryEntry({
        at: new Date().toLocaleTimeString(),
        timestamp: Date.now(),
        summary: summaryText,
        before: primaryDiff?.before || "",
        after: primaryDiff?.after || allMatches[0]?.cellText || "",
        condition: monitor.condition || ""
      });

      const prevHistory = Array.isArray(monitor.changeHistory) ? monitor.changeHistory : [];
      const nextHistory = [historyEntry, ...prevHistory].slice(
        0,
        ReloaderCapt.MAX_HISTORY_PER_MONITOR
      );

      updateMonitorStatus(monitor.id, {
        alertTriggered: true,
        alertSlides: capturedAlertSlides,
        changeHistory: nextHistory,
        lastResult: summaryText
      });

      if (document.getElementById("arp-floating-menu")) {
        toggleFloatingMenu(true);
      }

      chrome.runtime
        .sendMessage({
          action: "keyword-triggered",
          monitor,
          detail: summaryText,
          diff: primaryDiff
        })
        .catch(() => {});
    });
  }

  async function performStealthDomCheck(monitor) {
    if (monitor.status !== "running") return;
    try {
      const response = await fetch(location.href, {
        method: "GET",
        credentials: "include",
        cache: "no-store"
      });
      if ((response.status === 429 || response.status === 503) && monitor.pauseOnCaptcha !== false) {
        chrome.runtime
          .sendMessage({
            action: "captcha-cooldown",
            monitorId: monitor.id,
            reason: `HTTP ${response.status}`
          })
          .catch(() => {});
        return;
      }
      const html = await response.text();
      const freshDoc = new DOMParser().parseFromString(html, "text/html");
      inspectDocument(freshDoc, monitor, response.status);
    } catch {
      window.location.reload();
    }
  }

  function updateFloatingPillDisplay(mon) {
    const timerSpan = document.getElementById("arp-timer");
    if (!timerSpan) return;

    if (!mon) {
      btn.classList.remove("arp-active", "arp-triggered");
      timerSpan.textContent = "OFF";
      return;
    }

    const rem = mon.nextReloadAt
      ? Math.max(0, Math.ceil((mon.nextReloadAt - Date.now()) / 1000))
      : ReloaderCapt.safeNumber(mon.intervalSec, 25);
    const checks = mon.checks || 0;
    const isAlerting = ReloaderCapt.isMonitorAlerting(mon);
    const inCooldown = Boolean(mon.cooldownUntil && mon.cooldownUntil > Date.now());
    const mode = ReloaderCapt.resolveReloadMode(mon);
    const modePrefix = mode === "aggressive" ? "⚡ " : mode === "stealth" ? "🕵️ " : "";

    let nextText = "OFF";
    if (mon.status === "running") {
      if (isAlerting) {
        btn.classList.remove("arp-active");
        btn.classList.add("arp-triggered");
        nextText = `🚨 ALERTA! • ${rem}s (#${checks})`;
      } else if (inCooldown) {
        btn.classList.remove("arp-triggered");
        btn.classList.add("arp-active");
        nextText = `🛑 CD ${rem}s (#${checks})`;
      } else {
        btn.classList.remove("arp-triggered");
        btn.classList.add("arp-active");
        nextText = `${modePrefix}${rem}s (#${checks})`;
      }
    } else if (isAlerting) {
      btn.classList.remove("arp-active");
      btn.classList.add("arp-triggered");
      nextText = "🚨 ALERTA!";
    } else if (isMonitoringActive(mon)) {
      btn.classList.remove("arp-triggered");
      btn.classList.add("arp-active");
      nextText = "👁 VIGIA";
    } else {
      btn.classList.remove("arp-active", "arp-triggered");
      nextText = "OFF";
    }

    if (timerSpan.textContent !== nextText) {
      timerSpan.textContent = nextText;
    }
  }

  function syncDomObserver(monitor) {
    const shouldWatchDom = Boolean(
      monitor && isMonitoringActive(monitor) && monitor.liveDomWatchEnabled !== false
    );

    if (!shouldWatchDom) {
      if (window._arpDomObserver) {
        window._arpDomObserver.disconnect();
        window._arpDomObserver = null;
      }
      return;
    }

    if (!window._arpDomObserver && document.body) {
      const observer = ReloaderCaptObserver.createMutationObserver(() => {
        if (
          currentMonitor &&
          isMonitoringActive(currentMonitor) &&
          currentMonitor.liveDomWatchEnabled !== false
        ) {
          inspectDocument(document, currentMonitor);
        }
      }, 400);
      observer.observe(document.body);
      window._arpDomObserver = observer;
    }

    // Também observa ShadowRoots dos alvos monitorados (ex: tabelas do ServiceNow Next Experience)
    if (window._arpDomObserver && monitor) {
      const targetSelectors = [
        ...(Array.isArray(monitor.targets) ? monitor.targets.map((t) => t.selector) : []),
        monitor.selector
      ].filter(Boolean);
      const matchedEls = [];
      for (const sel of targetSelectors) {
        matchedEls.push(...ReloaderCaptRules.resolveTargetElementsList(document, sel).slice(0, 6));
      }
      if (matchedEls.length) {
        window._arpDomObserver.observeElementRoots(matchedEls);
      }
    }
  }

  /**
   * Ticker leve de 1 segundo:
   * - Atualiza apenas o relógio da pílula flutuante (sem reflow!)
   * - Envia heartbeat se um reload rápido (<30s) vencer enquanto o SW dormia
   * - Faz inspeção de segurança leve apenas a cada 5 segundos (o MutationObserver cobre mudanças instantâneas!)
   */
  window._arpLiveWatcher = setInterval(() => {
    // Auto-desconexão limpa caso a extensão seja atualizada/recarregada sem F5 na aba
    if (!ReloaderCapt.isExtensionContextValid()) {
      window._arpTeardown?.();
      return;
    }
    if (!currentMonitor) return;
    tickCounter += 1;

    updateFloatingPillDisplay(currentMonitor);

    // Heartbeat de precisão para reloads agressivos/rápidos no MV3
    if (
      currentMonitor.status === "running" &&
      currentMonitor.nextReloadAt &&
      Date.now() >= currentMonitor.nextReloadAt + 400 &&
      Date.now() - lastHeartbeatAt > 2500
    ) {
      lastHeartbeatAt = Date.now();
      ReloaderCapt.safeSendMessage({
        action: "heartbeat-check",
        monitorId: currentMonitor.id
      });
    }

    if (tickCounter % 5 === 0) {
      if (isMonitoringActive(currentMonitor)) {
        if (currentMonitor.liveDomWatchEnabled !== false) {
          inspectDocument(document, currentMonitor);
        }
      } else {
        ReloaderCaptAlert.stop();
        ReloaderCaptUI.clearHighlights(document);
      }
    }
  }, 1000);

  function syncUIWithStorage() {
    if (!ReloaderCapt.isExtensionContextValid()) {
      window._arpTeardown?.();
      return;
    }
    const pageKey = ReloaderCapt.getPageKey(location.href);
    ReloaderCapt.safeStorageGet(["monitors", "showFloatingWidget", "darkModeByUrl"], (data) => {
      showFloatingWidget = data.showFloatingWidget !== false;
      const darkMap = data.darkModeByUrl || {};
      const monitors = data.monitors || [];
      const found = findMonitorForCurrentPage(monitors);

      pageDarkMode = Boolean(darkMap[pageKey] ?? found?.darkMode);
      ReloaderCaptUI.applyWidgetVisibility(showFloatingWidget, btn, null);
      ReloaderCaptUI.setDarkPageMode(pageDarkMode);

      currentMonitor = found;
      syncDomObserver(found);
      updateFloatingPillDisplay(found);

      if (!found) {
        lastAlertSignature = "";
        ReloaderCaptAlert.stop();
        ReloaderCaptUI.clearHighlights(document);
        return;
      }

      const isVigiaOn = isMonitoringActive(found);
      const isAlerting = ReloaderCapt.isMonitorAlerting(found);

      if (!isVigiaOn) {
        lastAlertSignature = "";
        ReloaderCaptAlert.stop();
        ReloaderCaptUI.clearHighlights(document);
      } else if (isAlerting && !soundSilencedByButton) {
        startPersistentAlertSound(found.soundType || "chime");
      } else if (!isAlerting) {
        ReloaderCaptAlert.stop();
      }

      const badgeEl = document.getElementById("arp-live-checks-badge");
      if (badgeEl) badgeEl.textContent = `${found.checks || 0} ciclos`;

      const lastResEl = document.getElementById("arp-live-last-result");
      if (lastResEl && found.lastResult) {
        lastResEl.textContent = found.lastResult;
      }
    });
  }

  function updateMonitorStatus(id, patch, onUpdated) {
    if (!ReloaderCapt.isExtensionContextValid()) {
      onUpdated?.();
      return;
    }
    if (currentMonitor && String(currentMonitor.id) === String(id)) {
      Object.assign(currentMonitor, patch);
    }
    // Mutação serializada no Service Worker evita lost updates com o relógio
    ReloaderCapt.safeSendMessage({
      action: "patch-monitor",
      monitorId: id,
      patch
    }).then(() => {
      onUpdated?.();
    });
  }

  function onStorageChanged(changes, area) {
    if (
      area === "local" &&
      (changes.monitors || changes.showFloatingWidget || changes.darkModeByUrl)
    ) {
      debouncedStorageSync();
    }
    if (area === "local" && changes.keywordPresets) {
      savedKeywords = changes.keywordPresets.newValue || DEFAULT_KEYWORDS;
    }
  }

  function onRuntimeMessage(msg, _sender, sendResponse) {
    if (msg.action === "ping") {
      sendResponse({ alive: true });
      return;
    }
    if (msg.action === "check-user-activity") {
      sendResponse({ busy: userActivity.isBusy() });
      return;
    }
    if (msg.action === "force-page-reload") {
      sendResponse({ ok: true });
      window.location.reload();
      return;
    }
    if (msg.action === "set-tab-dark-mode") {
      setTabDarkMode(msg.enableDark, () => sendResponse({ ok: true }));
      return true;
    }
    if (msg.action === "sync-ui") {
      syncUIWithStorage();
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === "start-element-picker") {
      picker.start();
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === "run-stealth-check") {
      performStealthDomCheck(msg.monitor);
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === "inspect-now") {
      inspectDocument(document, msg.monitor || currentMonitor);
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === "stop-alert-only") {
      manualStopActiveAlert();
      sendResponse({ ok: true });
      return;
    }
    if (msg.action === "clear-highlights") {
      soundSilencedByButton = true;
      ReloaderCaptAlert.stop();
      ReloaderCaptUI.clearHighlights(document);
      sendResponse({ ok: true });
    }
  }

  const removeStorageListener = ReloaderCaptMain.onStorageChanged(onStorageChanged);
  const removeMessageListener = ReloaderCaptMain.onRuntimeMessage(onRuntimeMessage);

  window._arpTeardown = () => {
    picker.stop();
    ReloaderCaptAlert.stop();
    userActivity.destroy();
    if (window._arpLiveWatcher) clearInterval(window._arpLiveWatcher);
    if (window._arpDomObserver) {
      window._arpDomObserver.disconnect();
      window._arpDomObserver = null;
    }
    removeStorageListener();
    removeMessageListener();
  };

  loadKeywordPresets(() => {
    ReloaderCapt.safeStorageGet(["monitors"], (data) => {
      const found = findMonitorForCurrentPage(data.monitors);
      currentMonitor = found;
      syncDomObserver(found);
      if (found && isMonitoringActive(found)) {
        [350, 1600].forEach((delayMs) => {
          setTimeout(() => {
            if (currentMonitor && isMonitoringActive(currentMonitor)) {
              inspectDocument(document, currentMonitor);
            }
          }, delayMs);
        });
      }
      syncUIWithStorage();
    });
  });
})();
