(function (globalScope) {
  "use strict";

  const ALLOWED_CONDITIONS = Object.freeze([
    "any_change",
    "found",
    "lost",
    "not_equals",
    "greater_than",
    "less_than",
    "regex_match",
    "color_change",
    "color_or_word",
    "color_and_word",
    "cards_change",
    "table_change",
    "tag_attr_change",
    "widget_signal"
  ]);

  const ALLOWED_SOUNDS = Object.freeze([
    "chime",
    "siren",
    "radar",
    "arcade",
    "urgent",
    "mute"
  ]);

  const ALLOWED_RELOAD_MODES = Object.freeze([
    "normal",
    "aggressive",
    "stealth"
  ]);

  const ALLOWED_MATCH_MODES = Object.freeze([
    "exact",
    "ignore_query",
    "wildcard"
  ]);

  const ALLOWED_WATCHLIST_MODES = Object.freeze([
    "found",
    "lost",
    "custom"
  ]);

  const MAX_THUMBNAILS = 40;
  const MAX_HISTORY_PER_MONITOR = 25;
  const MAX_WATCHLIST_ITEMS = 100;

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function sanitizeCssColor(value, fallback = "#64748b") {
    const raw = String(value ?? "").trim();
    if (!raw) return fallback;
    if (/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(raw)) {
      return raw;
    }
    if (
      /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(\s*,\s*(0|1|0?\.\d+))?\s*\)$/i.test(
        raw
      )
    ) {
      return raw;
    }
    if (
      /^hsla?\(\s*\d{1,3}\s*,\s*\d{1,3}%\s*,\s*\d{1,3}%(\s*,\s*(0|1|0?\.\d+))?\s*\)$/i.test(
        raw
      )
    ) {
      return raw;
    }
    return fallback;
  }

  function sanitizeImageDataUrl(value) {
    const raw = String(value ?? "").trim();
    if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(raw)) {
      return raw;
    }
    return "";
  }

  function getPageKey(urlString) {
    try {
      const url = new URL(urlString);
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      return `${url.origin}${pathname}`;
    } catch {
      return String(urlString || "").split("#")[0].split("?")[0].replace(/\/+$/, "");
    }
  }

  function getExactUrlKey(urlString) {
    try {
      const url = new URL(urlString);
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      // Remove parâmetros puramente de rastreamento para estabilidade
      const params = new URLSearchParams(url.search);
      const cleanParams = new URLSearchParams();
      const sortedKeys = Array.from(params.keys()).sort();
      for (const key of sortedKeys) {
        if (/^(utm_|fbclid|gclid|_ga|_gl)/i.test(key)) continue;
        for (const val of params.getAll(key)) {
          cleanParams.append(key, val);
        }
      }
      const queryStr = cleanParams.toString();
      return `${url.origin}${pathname}${queryStr ? `?${queryStr}` : ""}`;
    } catch {
      return String(urlString || "").split("#")[0].replace(/\/+$/, "");
    }
  }

  function isSamePage(urlA, urlB, matchMode = "exact") {
    if (!urlA || !urlB) return false;
    const cleanA = String(urlA).split("#")[0].trim();
    const cleanB = String(urlB).split("#")[0].trim();
    if (!cleanA || !cleanB) return false;

    if (cleanB.includes("*") || matchMode === "wildcard") {
      const regexText =
        "^" +
        cleanB
          .split("*")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*") +
        "$";
      try {
        if (new RegExp(regexText, "i").test(cleanA)) return true;
      } catch {
        return false;
      }
    }

    if (matchMode === "ignore_query") {
      return getPageKey(cleanA) === getPageKey(cleanB);
    }

    // Modo exact (padrão): diferencia ?id=1 de ?id=2, mas ignora #hash e utm_*
    return cleanA === cleanB || getExactUrlKey(cleanA) === getExactUrlKey(cleanB);
  }

  function formatTimeMMSS(totalSeconds) {
    const seconds = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  }

  function normalizeHttpUrl(value) {
    const trimmed = String(value || "").trim();
    if (!trimmed) return "";
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

    try {
      const url = new URL(candidate);
      if (!["http:", "https:"].includes(url.protocol)) return "";
      if (!url.hostname || (!url.hostname.includes(".") && url.hostname !== "localhost")) {
        return "";
      }
      return url.href;
    } catch {
      return "";
    }
  }

  /**
   * Valida URL estritamente HTTPS (OWASP) para envio de alertas/webhooks externos.
   */
  function normalizeHttpsUrl(value) {
    const trimmed = String(value || "").trim();
    if (!trimmed) return "";
    if (/^http:\/\//i.test(trimmed)) return "";
    const candidate = /^https:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

    try {
      const url = new URL(candidate);
      if (url.protocol !== "https:") return "";
      if (!url.hostname || !url.hostname.includes(".")) return "";
      return url.href;
    } catch {
      return "";
    }
  }

  function safeNumber(value, fallback, minimum = 1) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(minimum, Math.round(number));
  }

  /**
   * Faz parse inteligente de números (formatos PT-BR "R$ 1.250,90", US "$1,250.90",
   * negativos, percentuais) e horários/cronômetros ("03:15", "01:05:30").
   */
  function parseComparableNumberOrTime(rawStr) {
    const str = String(rawStr ?? "").trim();
    if (!str) return null;

    // 1. Tempo HH:MM:SS ou MM:SS
    const timeMatch = str.match(/\b(\d{1,3}):(\d{2})(?::(\d{2}))?\b/);
    if (timeMatch) {
      if (timeMatch[3] !== undefined) {
        return (
          Number(timeMatch[1]) * 3600 +
          Number(timeMatch[2]) * 60 +
          Number(timeMatch[3])
        );
      }
      return Number(timeMatch[1]) * 60 + Number(timeMatch[2]);
    }

    // 2. Extrai o primeiro token numérico com possíveis separadores de milhar/decimal
    const numTokenMatch = str.match(/-?\d[\d.,\s]*\d|-?\d/);
    if (!numTokenMatch) return null;
    let token = numTokenMatch[0].replace(/\s+/g, "");

    const hasComma = token.includes(",");
    const hasDot = token.includes(".");

    if (hasComma && hasDot) {
      // Decide qual é o separador decimal pelo último que aparece
      if (token.lastIndexOf(",") > token.lastIndexOf(".")) {
        // PT-BR: 1.250,90 -> 1250.90
        token = token.replace(/\./g, "").replace(",", ".");
      } else {
        // US: 1,250.90 -> 1250.90
        token = token.replace(/,/g, "");
      }
    } else if (hasComma) {
      const parts = token.split(",");
      if (parts.length === 2 && parts[1].length !== 3) {
        // Decimal com vírgula: 12,50 ou 12,5
        token = `${parts[0]}.${parts[1]}`;
      } else if (parts.length > 2 || (parts.length === 2 && parts[1].length === 3 && parts[0].replace("-", "").length <= 3)) {
        // Ambiguidade ex: "1,000" (milhar US) vs "1,250" — se só 3 dígitos após vírgula e sem moeda BR, trata como decimal se <=2 ou milhar se padrão 1,000
        if (/R\$|€/.test(str)) {
          token = `${parts[0]}.${parts[1]}`;
        } else {
          token = token.replace(/,/g, "");
        }
      } else {
        token = token.replace(",", ".");
      }
    } else if (hasDot) {
      const parts = token.split(".");
      if (parts.length > 2) {
        // Múltiplos pontos são separadores de milhar: 1.250.000
        token = token.replace(/\./g, "");
      } else if (parts.length === 2 && parts[1].length === 3 && /R\$/.test(str)) {
        // Ex: R$ 1.250
        token = token.replace(/\./g, "");
      }
    }

    const parsed = Number.parseFloat(token);
    return Number.isFinite(parsed) ? parsed : null;
  }

  /**
   * Calcula um diff compacto estilo Distill entre dois textos normalizados.
   */
  function computeTextDiff(beforeText, afterText) {
    const before = String(beforeText ?? "").replace(/\s+/g, " ").trim();
    const after = String(afterText ?? "").replace(/\s+/g, " ").trim();
    if (before === after) {
      return { changed: false, before, after, added: [], removed: [], summary: "" };
    }

    const beforeTokens = before ? before.split(" ") : [];
    const afterTokens = after ? after.split(" ") : [];

    // Prefixo e sufixo comuns para destacar exatamente o trecho alterado
    let prefix = 0;
    while (
      prefix < beforeTokens.length &&
      prefix < afterTokens.length &&
      beforeTokens[prefix] === afterTokens[prefix]
    ) {
      prefix += 1;
    }

    let suffix = 0;
    while (
      suffix < beforeTokens.length - prefix &&
      suffix < afterTokens.length - prefix &&
      beforeTokens[beforeTokens.length - 1 - suffix] ===
        afterTokens[afterTokens.length - 1 - suffix]
    ) {
      suffix += 1;
    }

    const removed = beforeTokens.slice(prefix, beforeTokens.length - suffix);
    const added = afterTokens.slice(prefix, afterTokens.length - suffix);

    const removedText = removed.join(" ").slice(0, 120);
    const addedText = added.join(" ").slice(0, 120);

    let summary = "";
    if (removedText && addedText) {
      summary = `"${removedText}" → "${addedText}"`;
    } else if (addedText) {
      summary = `+ "${addedText}"`;
    } else if (removedText) {
      summary = `- "${removedText}"`;
    } else {
      summary = `"${before.slice(0, 60)}" → "${after.slice(0, 60)}"`;
    }

    return {
      changed: true,
      before: before.slice(0, 300),
      after: after.slice(0, 300),
      added,
      removed,
      summary
    };
  }

  function resolveReloadMode(monitor) {
    if (!monitor) return "normal";
    if (ALLOWED_RELOAD_MODES.includes(monitor.reloadMode)) {
      return monitor.reloadMode;
    }
    return monitor.stealthMode ? "stealth" : "normal";
  }

  function isVigiaActive(monitor) {
    if (!monitor) return false;
    return Boolean(
      monitor.vigiaActive ?? (!monitor.keywordMonitorPaused && monitor.status === "running")
    );
  }

  function isMonitorActive(monitor) {
    if (!monitor) return false;
    return monitor.status === "running" || isVigiaActive(monitor);
  }

  function isMonitorAlerting(monitor) {
    if (!monitor) return false;
    return Boolean(monitor.alertTriggered && isMonitorActive(monitor));
  }

  function sanitizeHistoryEntry(entry) {
    if (!entry || typeof entry !== "object") return null;
    return {
      at: String(entry.at || new Date().toLocaleTimeString()).slice(0, 32),
      timestamp: Number(entry.timestamp) || Date.now(),
      summary: String(entry.summary || "").slice(0, 300),
      before: String(entry.before || "").slice(0, 240),
      after: String(entry.after || "").slice(0, 240),
      condition: String(entry.condition || "").slice(0, 40)
    };
  }

  function sanitizeTarget(rawTarget) {
    if (!rawTarget || typeof rawTarget !== "object") return null;
    const selector = String(rawTarget.selector || "").trim().slice(0, 500);
    const excludeSelector = String(rawTarget.excludeSelector || "").trim().slice(0, 500);
    const keyword = String(rawTarget.keyword || "").trim().slice(0, 300);
    const label = String(rawTarget.label || keyword || selector || "Alvo").trim().slice(0, 120);
    const condition = ALLOWED_CONDITIONS.includes(rawTarget.condition)
      ? rawTarget.condition
      : "not_equals";
    const linkedColumns = Array.isArray(rawTarget.linkedColumns)
      ? rawTarget.linkedColumns
          .filter((c) => c && Number.isFinite(Number(c.colIndex)))
          .slice(0, 10)
          .map((c) => ({
            colIndex: safeNumber(c.colIndex, 1, 1),
            colHeader: String(c.colHeader || "").trim().slice(0, 40)
          }))
      : [];

    return {
      id: String(rawTarget.id || `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
      label,
      keyword,
      selector,
      excludeSelector,
      xpath: String(rawTarget.xpath || "").trim().slice(0, 500),
      href: String(rawTarget.href || "").trim().slice(0, 500),
      capturedTag: String(rawTarget.capturedTag || "").trim().slice(0, 32),
      capturedColor: rawTarget.capturedColor
        ? sanitizeCssColor(rawTarget.capturedColor, "")
        : "",
      capturedColorName: String(rawTarget.capturedColorName || "").trim().slice(0, 40),
      tagSignature: String(rawTarget.tagSignature || "").slice(0, 500),
      widgetSignature: String(rawTarget.widgetSignature || "").slice(0, 500),
      baselineText: String(rawTarget.baselineText || "").slice(0, 4000),
      baselineTable:
        rawTarget.baselineTable && typeof rawTarget.baselineTable === "object"
          ? rawTarget.baselineTable
          : null,
      cardsCount: safeNumber(rawTarget.cardsCount, 0, 0),
      cardsSignature: String(rawTarget.cardsSignature || "").slice(0, 2000),
      isMultiMatch: Boolean(rawTarget.isMultiMatch),
      linkedColumns,
      snapshotKey: String(rawTarget.snapshotKey || "").slice(0, 120),
      capturedAt: String(rawTarget.capturedAt || "").slice(0, 32),
      condition
    };
  }

  function detectWatchlistItemType(rawValue, mode = "found") {
    const val = String(rawValue || "").trim();
    if (!val) return "text";
    if (/^\/.+\/[gimsuy]*$/.test(val) && val.length > 2) return "regex";
    if (val.startsWith("//") || val.startsWith("/html") || val.startsWith("xpath:")) return "xpath";
    if (mode === "custom" && val.startsWith("css:")) return "css";
    if (mode === "custom" && val.startsWith("!") && val.length > 1) return "not_found";
    return "text";
  }

  function sanitizeWatchlistItem(rawItem, mode = "found") {
    if (typeof rawItem === "string") {
      const value = rawItem.trim().slice(0, 300);
      if (!value) return null;
      return {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        value,
        type: detectWatchlistItemType(value, mode)
      };
    }
    if (!rawItem || typeof rawItem !== "object") return null;
    const value = String(rawItem.value || "").trim().slice(0, 300);
    if (!value) return null;
    return {
      id: String(rawItem.id || `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
      value,
      type: detectWatchlistItemType(value, mode)
    };
  }

  function sanitizeMonitor(raw) {
    if (!raw || typeof raw !== "object") return null;
    const url = normalizeHttpUrl(raw.url);
    if (!url) return null;

    const intervalSec = safeNumber(raw.intervalSec, 25, 1);
    const minSec = raw.minSec ? safeNumber(raw.minSec, 0, 0) : 0;
    const maxSec = raw.maxSec ? safeNumber(raw.maxSec, 0, 0) : 0;
    const condition = ALLOWED_CONDITIONS.includes(raw.condition) ? raw.condition : "found";
    const soundType = ALLOWED_SOUNDS.includes(raw.soundType) ? raw.soundType : "chime";
    const reloadMode = resolveReloadMode(raw);
    const matchMode = ALLOWED_MATCH_MODES.includes(raw.matchMode) ? raw.matchMode : "exact";
    const watchlistMode = ALLOWED_WATCHLIST_MODES.includes(raw.watchlistMode)
      ? raw.watchlistMode
      : "found";
    const targets = Array.isArray(raw.targets)
      ? raw.targets.map(sanitizeTarget).filter(Boolean).slice(0, 50)
      : [];
    const watchlistItems = Array.isArray(raw.watchlistItems)
      ? raw.watchlistItems
          .map((item) => sanitizeWatchlistItem(item, watchlistMode))
          .filter(Boolean)
          .slice(0, MAX_WATCHLIST_ITEMS)
      : [];
    const changeHistory = Array.isArray(raw.changeHistory)
      ? raw.changeHistory.map(sanitizeHistoryEntry).filter(Boolean).slice(0, MAX_HISTORY_PER_MONITOR)
      : [];

    return {
      id: String(raw.id || `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
      tabId: null,
      name: String(raw.name || url).trim().slice(0, 140),
      url,
      matchMode,
      selector: String(raw.selector || "").trim().slice(0, 500),
      excludeSelector: String(raw.excludeSelector || "").trim().slice(0, 500),
      xpath: String(raw.xpath || "").trim().slice(0, 500),
      keyword: String(raw.keyword || "").trim().slice(0, 300),
      condition,
      soundType,
      intervalSec,
      minSec,
      maxSec,
      maxChecks: raw.maxChecks ? safeNumber(raw.maxChecks, 0, 0) : 0,
      randomInterval: Boolean(minSec > 0 && maxSec > minSec),
      antiBlockJitter: Boolean(raw.antiBlockJitter),
      reloadMode,
      stealthMode: reloadMode === "stealth",
      pauseOnCaptcha: raw.pauseOnCaptcha !== false,
      pauseOnUserActivity: Boolean(raw.pauseOnUserActivity),
      liveDomWatchEnabled: raw.liveDomWatchEnabled !== false,
      stopOnTrigger: Boolean(raw.stopOnTrigger),
      focusTabOnAlert: Boolean(raw.focusTabOnAlert),
      autoClickOnMatch: Boolean(raw.autoClickOnMatch),
      autoClickNewTab: Boolean(raw.autoClickNewTab),
      notifyExternal: raw.notifyExternal !== false,
      darkMode: Boolean(raw.darkMode),
      capturedTag: String(raw.capturedTag || "").trim().slice(0, 32),
      capturedColor: raw.capturedColor ? sanitizeCssColor(raw.capturedColor, "") : "",
      capturedColorName: String(raw.capturedColorName || "").trim().slice(0, 40),
      baselineText: String(raw.baselineText || "").slice(0, 4000),
      baselineTable:
        raw.baselineTable && typeof raw.baselineTable === "object"
          ? raw.baselineTable
          : null,
      cardsCount: safeNumber(raw.cardsCount, 0, 0),
      cardsSignature: String(raw.cardsSignature || "").slice(0, 2000),
      targets,
      watchlistMode,
      watchlistItems,
      changeHistory,
      alertSlides: [],
      status: "paused",
      vigiaActive: false,
      keywordMonitorPaused: true,
      alertTriggered: false,
      cooldownLevel: 0,
      cooldownUntil: null,
      checks: safeNumber(raw.checks, 0, 0),
      nextReloadAt: null,
      lastResult: "Importado do backup JSON (pausado)"
    };
  }

  /**
   * Sintetizador Web Audio compartilhado entre Popup e Content Script (zero duplicação).
   * Respeita a política de Autoplay do Chromium em páginas web para não gerar avisos no console.
   */
  let sharedAudioContext = null;

  function canStartAudioInCurrentContext() {
    // Em páginas da extensão (popup/dashboard) o usuário acabou de clicar no ícone/botão
    const protocol = globalScope.location?.protocol || "";
    if (protocol === "chrome-extension:" || protocol === "extension:") {
      return true;
    }
    const ua = globalScope.navigator?.userActivation;
    if (ua && !ua.hasBeenActive) {
      return false;
    }
    return true;
  }

  function getAudioContext() {
    const AudioCtx = globalScope.AudioContext || globalScope.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!canStartAudioInCurrentContext()) {
      return null;
    }
    if (!sharedAudioContext || sharedAudioContext.state === "closed") {
      sharedAudioContext = new AudioCtx();
    }
    if (sharedAudioContext.state === "suspended") {
      sharedAudioContext.resume().catch(() => {});
    }
    return sharedAudioContext;
  }

  function playTone(soundType = "chime", volumeScale = 1) {
    if (soundType === "mute") return false;
    try {
      const ctx = getAudioContext();
      if (!ctx) return false;
      const now = ctx.currentTime;
      const vol = Math.max(0.05, Math.min(1.5, Number(volumeScale) || 1));

      if (soundType === "siren") {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(620, now);
        osc.frequency.linearRampToValueAtTime(980, now + 0.25);
        osc.frequency.linearRampToValueAtTime(620, now + 0.5);
        osc.frequency.linearRampToValueAtTime(980, now + 0.72);
        gain.gain.setValueAtTime(0.18 * vol, now);
        gain.gain.exponentialRampToValueAtTime(0.01, now + 0.82);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.85);
        return true;
      }

      if (soundType === "radar") {
        [0, 0.18, 0.36].forEach((offset) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(1480, now + offset);
          gain.gain.setValueAtTime(0.22 * vol, now + offset);
          gain.gain.exponentialRampToValueAtTime(0.008, now + offset + 0.14);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + offset);
          osc.stop(now + offset + 0.15);
        });
        return true;
      }

      if (soundType === "arcade") {
        [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "square";
          osc.frequency.setValueAtTime(freq, now + idx * 0.08);
          gain.gain.setValueAtTime(0.14 * vol, now + idx * 0.08);
          gain.gain.exponentialRampToValueAtTime(0.01, now + (idx + 1) * 0.08);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + idx * 0.08);
          osc.stop(now + (idx + 1) * 0.08);
        });
        return true;
      }

      if (soundType === "urgent") {
        [0, 0.12, 0.24].forEach((offset) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "triangle";
          osc.frequency.setValueAtTime(1020, now + offset);
          gain.gain.setValueAtTime(0.24 * vol, now + offset);
          gain.gain.setValueAtTime(0.01, now + offset + 0.08);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + offset);
          osc.stop(now + offset + 0.09);
        });
        return true;
      }

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(880, now);
      osc.frequency.setValueAtTime(1174.66, now + 0.15);
      gain.gain.setValueAtTime(0.22 * vol, now);
      gain.gain.exponentialRampToValueAtTime(0.01, now + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.48);
      return true;
    } catch {
      return false;
    }
  }

  function isExtensionContextValid() {
    try {
      return Boolean(globalThis.chrome?.runtime?.id);
    } catch {
      return false;
    }
  }

  function safeSendMessage(payload) {
    if (!isExtensionContextValid() || !globalThis.chrome?.runtime?.sendMessage) {
      return Promise.resolve(null);
    }
    try {
      return Promise.resolve(globalThis.chrome.runtime.sendMessage(payload)).catch(() => null);
    } catch {
      return Promise.resolve(null);
    }
  }

  function safeStorageGet(keys, callback) {
    if (!isExtensionContextValid() || !globalThis.chrome?.storage?.local) {
      callback?.({});
      return false;
    }
    try {
      globalThis.chrome.storage.local.get(keys, (data) => {
        if (!isExtensionContextValid() || globalThis.chrome.runtime?.lastError) {
          callback?.({});
          return;
        }
        callback?.(data || {});
      });
      return true;
    } catch {
      callback?.({});
      return false;
    }
  }

  function safeStorageSet(values, callback) {
    setStorage(values).then((ok) => {
      callback?.(ok);
    });
  }

  async function getStorage(keys) {
    if (!isExtensionContextValid() || !globalThis.chrome?.storage?.local) return {};
    return new Promise((resolve) => {
      try {
        globalThis.chrome.storage.local.get(keys, (data) => {
          if (!isExtensionContextValid() || globalThis.chrome.runtime?.lastError) {
            resolve({});
            return;
          }
          resolve(data || {});
        });
      } catch {
        resolve({});
      }
    });
  }

  async function setStorage(values, allowQuotaRecovery = true) {
    if (!isExtensionContextValid() || !globalThis.chrome?.storage?.local) return false;
    const result = await new Promise((resolve) => {
      try {
        globalThis.chrome.storage.local.set(values, () => {
          const err = globalThis.chrome.runtime?.lastError;
          resolve({ ok: !err, message: err?.message || "" });
        });
      } catch (error) {
        resolve({ ok: false, message: error?.message || "" });
      }
    });

    if (result.ok) return true;

    // Recuperação automática em caso de QUOTA_BYTES excedido: purga thumbnails antigas e tenta salvar novamente
    if (allowQuotaRecovery && /quota/i.test(result.message)) {
      const thumbData = await getStorage(["monitorThumbnails"]);
      const map = thumbData.monitorThumbnails;
      if (map && typeof map === "object") {
        const keys = Object.keys(map);
        const keepFrom = Math.ceil(keys.length / 2);
        const pruned = {};
        for (let i = keepFrom; i < keys.length; i += 1) {
          pruned[keys[i]] = map[keys[i]];
        }
        await setStorage({ monitorThumbnails: keys.length > 4 ? pruned : {} }, false);
        return setStorage(values, false);
      }
    }

    return false;
  }

  async function saveThumbnailsBatch(entries) {
    const validEntries = (entries || [])
      .map(([key, dataUrl]) => [String(key || ""), sanitizeImageDataUrl(dataUrl)])
      .filter(([key, dataUrl]) => key && dataUrl);
    if (!validEntries.length) return;

    const data = await getStorage(["monitorThumbnails"]);
    const map =
      data.monitorThumbnails && typeof data.monitorThumbnails === "object"
        ? { ...data.monitorThumbnails }
        : {};

    for (const [key, dataUrl] of validEntries) {
      delete map[key];
      map[key] = dataUrl;
    }

    const keys = Object.keys(map);
    if (keys.length > MAX_THUMBNAILS) {
      const excess = keys.length - MAX_THUMBNAILS;
      for (let i = 0; i < excess; i += 1) {
        delete map[keys[i]];
      }
    }

    await setStorage({ monitorThumbnails: map });
  }

  async function saveThumbnail(key, dataUrl) {
    await saveThumbnailsBatch([[key, dataUrl]]);
  }

  async function getThumbnailsMap() {
    const data = await getStorage(["monitorThumbnails"]);
    return data.monitorThumbnails && typeof data.monitorThumbnails === "object"
      ? data.monitorThumbnails
      : {};
  }

  globalScope.ReloaderCapt = Object.freeze({
    ALLOWED_CONDITIONS,
    ALLOWED_SOUNDS,
    ALLOWED_RELOAD_MODES,
    ALLOWED_MATCH_MODES,
    ALLOWED_WATCHLIST_MODES,
    MAX_HISTORY_PER_MONITOR,
    MAX_WATCHLIST_ITEMS,
    detectWatchlistItemType,
    sanitizeWatchlistItem,
    escapeHtml,
    sanitizeCssColor,
    sanitizeImageDataUrl,
    getPageKey,
    getExactUrlKey,
    isSamePage,
    formatTimeMMSS,
    normalizeHttpUrl,
    normalizeHttpsUrl,
    safeNumber,
    parseComparableNumberOrTime,
    computeTextDiff,
    resolveReloadMode,
    isVigiaActive,
    isMonitorActive,
    isMonitorAlerting,
    sanitizeTarget,
    sanitizeMonitor,
    sanitizeHistoryEntry,
    playTone,
    isExtensionContextValid,
    safeSendMessage,
    safeStorageGet,
    safeStorageSet,
    getStorage,
    setStorage,
    saveThumbnail,
    saveThumbnailsBatch,
    getThumbnailsMap
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
