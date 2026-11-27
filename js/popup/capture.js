(function (globalScope) {
  "use strict";

  function parseKeywordLines(rawInput) {
    if (!rawInput) return [];
    return String(rawInput)
      .split(/\r?\n/)
      .map((phrase) => phrase.trim())
      .filter((phrase) => phrase.length > 0);
  }

  async function triggerDirectCapture(activeTab) {
    if (!activeTab?.id || !/^https?:\/\//i.test(activeTab.url || "")) {
      const chips = document.getElementById("accumulated-chips");
      if (chips) {
        chips.innerHTML = `<span style="font-size:11px;color:#f87171;">⚠️ Abra uma página http/https para usar o botão <b>➕</b>.</span>`;
      }
      return false;
    }
    try {
      await chrome.runtime.sendMessage({
        action: "activate-picker-on-tab",
        tabId: activeTab.id
      });
    } catch {
      return false;
    }
    window.close();
    return true;
  }

  function renderChips(monitor) {
    const container = document.getElementById("accumulated-chips");
    if (!container) return;
    const targets = Array.isArray(monitor?.targets) ? [...monitor.targets] : [];
    if (!targets.length && (monitor?.selector || monitor?.keyword)) {
      targets.push({
        label: monitor.keyword || monitor.selector,
        selector: monitor.selector || "",
        capturedColor: monitor.capturedColor || "",
        capturedColorName: monitor.capturedColorName || ""
      });
    }
    if (!targets.length) {
      container.innerHTML = `<span style="font-size:11px; color:#94a3b8;">Nenhum alvo cadastrado. Cole sua lista (Ctrl+Enter) ou clique em ➕.</span>`;
      return;
    }
    container.innerHTML = targets
      .map((target, index) => {
        const safeColor = target.capturedColor
          ? ReloaderCapt.sanitizeCssColor(target.capturedColor, "")
          : "";
        return `
      <span class="target-chip">
        ${safeColor ? `<span class="color-dot" style="background:${safeColor};"></span>` : `<b>🎯</b>`}
        <span>${ReloaderCapt.escapeHtml((target.label || target.keyword || target.selector || "Item").slice(0, 28))}</span>
        <span class="chip-del" data-del-idx="${index}" title="Remover alvo">×</span>
      </span>`;
      })
      .join("");
  }

  globalScope.ReloaderCaptPopupCapture = Object.freeze({
    parseKeywordLines,
    triggerDirectCapture,
    renderChips
  });
})(typeof globalThis !== "undefined" ? globalThis : window);