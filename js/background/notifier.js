(function (globalScope) {
  "use strict";

  const STORAGE_KEY = "notificationChannels";
  const FETCH_TIMEOUT_MS = 10000;
  const DEFAULT_COOLDOWN_MS = 15000;

  const notificationTabMap = new Map();
  const lastDispatchByMonitor = new Map();

  function getDefaultConfig() {
    return {
      desktopEnabled: true,
      webhookEnabled: false,
      webhookUrl: "",
      telegramEnabled: false,
      telegramBotToken: "",
      telegramChatId: "",
      emailWebhookEnabled: false,
      emailWebhookUrl: "",
      emailTo: "",
      twilioEnabled: false,
      twilioAccountSid: "",
      twilioAuthToken: "",
      twilioFrom: "",
      twilioTo: "",
      minIntervalSec: 15
    };
  }

  async function loadConfig() {
    const data = await ReloaderCapt.getStorage([STORAGE_KEY]);
    const saved = data[STORAGE_KEY] && typeof data[STORAGE_KEY] === "object"
      ? data[STORAGE_KEY]
      : {};
    return { ...getDefaultConfig(), ...saved };
  }

  function sanitizeConfig(raw) {
    const base = getDefaultConfig();
    if (!raw || typeof raw !== "object") return base;
    return {
      desktopEnabled: raw.desktopEnabled !== false,
      webhookEnabled: Boolean(raw.webhookEnabled),
      webhookUrl: ReloaderCapt.normalizeHttpsUrl(raw.webhookUrl || ""),
      telegramEnabled: Boolean(raw.telegramEnabled),
      telegramBotToken: String(raw.telegramBotToken || "").trim().slice(0, 120),
      telegramChatId: String(raw.telegramChatId || "").trim().slice(0, 80),
      emailWebhookEnabled: Boolean(raw.emailWebhookEnabled),
      emailWebhookUrl: ReloaderCapt.normalizeHttpsUrl(raw.emailWebhookUrl || ""),
      emailTo: String(raw.emailTo || "").trim().slice(0, 180),
      twilioEnabled: Boolean(raw.twilioEnabled),
      twilioAccountSid: String(raw.twilioAccountSid || "").trim().slice(0, 80),
      twilioAuthToken: String(raw.twilioAuthToken || "").trim().slice(0, 80),
      twilioFrom: String(raw.twilioFrom || "").trim().slice(0, 32),
      twilioTo: String(raw.twilioTo || "").trim().slice(0, 32),
      minIntervalSec: ReloaderCapt.safeNumber(raw.minIntervalSec, 15, 5)
    };
  }

  async function postWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      return response;
    } finally {
      clearTimeout(timer);
    }
  }

  function buildWebhookPayload(webhookUrl, payload) {
    const lower = webhookUrl.toLowerCase();
    const headline = `🚨 ReloaderCapt Pro — ${payload.title}`;
    const bodyText = `${payload.detail}\nURL: ${payload.url}\nHorário: ${payload.timestamp}`;

    if (lower.includes("discord.com/api/webhooks") || lower.includes("discordapp.com/api/webhooks")) {
      return {
        username: "ReloaderCapt Pro",
        content: headline,
        embeds: [
          {
            title: payload.title,
            description: payload.detail.slice(0, 1800),
            url: payload.url,
            color: 15158332,
            footer: { text: `ReloaderCapt Pro • ${payload.timestamp}` }
          }
        ]
      };
    }

    if (lower.includes("hooks.slack.com")) {
      return {
        text: `${headline}\n${bodyText}`
      };
    }

    return {
      source: "ReloaderCapt Pro",
      event: "monitor_alert",
      title: payload.title,
      message: payload.detail,
      text: `${headline}\n${bodyText}`,
      url: payload.url,
      condition: payload.condition,
      diff: payload.diff || null,
      timestamp: payload.timestamp
    };
  }

  async function sendWebhook(config, payload) {
    if (!config.webhookEnabled || !config.webhookUrl) return { skipped: true };
    const body = buildWebhookPayload(config.webhookUrl, payload);
    await postWithTimeout(config.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    return { ok: true, channel: "webhook" };
  }

  async function sendTelegram(config, payload) {
    if (!config.telegramEnabled || !config.telegramBotToken || !config.telegramChatId) {
      return { skipped: true };
    }
    const url = `https://api.telegram.org/bot${encodeURIComponent(config.telegramBotToken)}/sendMessage`;
    const text = [
      `🚨 *ReloaderCapt Pro*`,
      `*Monitor:* ${payload.title}`,
      `*Detalhe:* ${payload.detail}`,
      `*Link:* ${payload.url}`,
      `*Hora:* ${payload.timestamp}`
    ].join("\n");

    await postWithTimeout(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: config.telegramChatId,
        text,
        disable_web_page_preview: true
      })
    });
    return { ok: true, channel: "telegram" };
  }

  async function sendEmailWebhook(config, payload) {
    if (!config.emailWebhookEnabled || !config.emailWebhookUrl) {
      return { skipped: true };
    }
    await postWithTimeout(config.emailWebhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to: config.emailTo || undefined,
        subject: `[ReloaderCapt Pro] Alerta em ${payload.title}`,
        message: payload.detail,
        url: payload.url,
        condition: payload.condition,
        diff: payload.diff || null,
        timestamp: payload.timestamp
      })
    });
    return { ok: true, channel: "email" };
  }

  async function sendTwilioSms(config, payload) {
    if (
      !config.twilioEnabled ||
      !config.twilioAccountSid ||
      !config.twilioAuthToken ||
      !config.twilioFrom ||
      !config.twilioTo
    ) {
      return { skipped: true };
    }

    const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
      config.twilioAccountSid
    )}/Messages.json`;
    const credentials = btoa(`${config.twilioAccountSid}:${config.twilioAuthToken}`);
    const smsBody = `ReloaderCapt Alerta (${payload.title}): ${payload.detail}`.slice(0, 300);

    const form = new URLSearchParams({
      From: config.twilioFrom,
      To: config.twilioTo,
      Body: smsBody
    });

    await postWithTimeout(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: form.toString()
    });
    return { ok: true, channel: "sms" };
  }

  function buildNotificationId(monitor, tabId) {
    const safeMonId = encodeURIComponent(String(monitor?.id || "none"));
    const safeTabId = Number(tabId || monitor?.tabId) || 0;
    return `rc-alert::${safeMonId}::${safeTabId}::${Date.now()}`;
  }

  function parseNotificationId(notificationId) {
    const parts = String(notificationId || "").split("::");
    if (parts.length < 4 || parts[0] !== "rc-alert") return null;
    try {
      const monitorId = decodeURIComponent(parts[1]);
      const tabId = Number(parts[2]) || null;
      return {
        monitorId: monitorId === "none" ? "" : monitorId,
        tabId
      };
    } catch {
      return null;
    }
  }

  function showDesktopNotification(monitor, detail, tabId) {
    if (!chrome.notifications?.create) return;
    const notifId = buildNotificationId(monitor, tabId);
    if (tabId || monitor?.url || monitor?.id) {
      notificationTabMap.set(notifId, {
        monitorId: String(monitor?.id || ""),
        tabId: tabId || monitor?.tabId || null,
        url: monitor?.url || ""
      });
      if (notificationTabMap.size > 50) {
        const oldestKey = notificationTabMap.keys().next().value;
        notificationTabMap.delete(oldestKey);
      }
    }

    chrome.notifications.create(notifId, {
      type: "basic",
      iconUrl: "icons/icon-128.png",
      title: `🚨 ${monitor?.name || "Alerta Detectado!"}`,
      message: String(detail || `Alteração detectada em ${monitor?.url || "página monitorada"}`).slice(0, 260),
      priority: 2
    });
  }

  async function focusTabById(tabId) {
    if (!tabId) return false;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab?.id) {
        await chrome.tabs.update(tab.id, { active: true });
        if (tab.windowId) {
          await chrome.windows.update(tab.windowId, { focused: true });
        }
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  async function handleNotificationClick(notificationId) {
    const cached = notificationTabMap.get(notificationId);
    notificationTabMap.delete(notificationId);
    chrome.notifications.clear(notificationId).catch?.(() => {});

    // Recuperação MV3 após hibernação do Service Worker decodificando o notificationId
    const decoded = cached || parseNotificationId(notificationId);
    if (!decoded) return;

    if (decoded.tabId && (await focusTabById(decoded.tabId))) {
      return;
    }

    let urlToOpen = decoded.url || "";
    if (decoded.monitorId) {
      const data = await ReloaderCapt.getStorage(["monitors"]);
      const monitor = (data.monitors || []).find(
        (m) => String(m.id) === String(decoded.monitorId)
      );
      if (monitor) {
        urlToOpen = monitor.url || urlToOpen;
        if (globalScope.ReloaderCaptBackgroundTabs?.findTargetTab) {
          const targetTab = await globalScope.ReloaderCaptBackgroundTabs.findTargetTab(monitor);
          if (targetTab?.id && (await focusTabById(targetTab.id))) {
            return;
          }
        }
      }
    }

    const safeUrl = ReloaderCapt.normalizeHttpUrl(urlToOpen);
    if (safeUrl) {
      chrome.tabs.create({ url: safeUrl, active: true }).catch(() => {});
    }
  }

  async function dispatchAlert({ monitor, detail, diff = null, tabId = null, force = false }) {
    const config = await loadConfig();
    const monitorKey = String(monitor?.id || monitor?.url || "global");
    const now = Date.now();
    const minCooldownMs = Math.max(
      5000,
      (Number(config.minIntervalSec) || 15) * 1000 || DEFAULT_COOLDOWN_MS
    );

    if (config.desktopEnabled) {
      showDesktopNotification(monitor, detail, tabId);
    }

    if (monitor?.notifyExternal === false && !force) {
      return { ok: true, externalSkipped: true };
    }

    const lastSent = lastDispatchByMonitor.get(monitorKey) || 0;
    if (!force && now - lastSent < minCooldownMs) {
      return { ok: true, rateLimited: true };
    }
    lastDispatchByMonitor.set(monitorKey, now);

    const payload = {
      title: String(monitor?.name || monitor?.url || "Página Monitorada").slice(0, 120),
      detail: String(detail || "Alteração detectada").slice(0, 500),
      url: String(monitor?.url || ""),
      condition: String(monitor?.condition || ""),
      diff,
      timestamp: new Date().toLocaleString()
    };

    const settled = await Promise.allSettled([
      sendWebhook(config, payload),
      sendTelegram(config, payload),
      sendEmailWebhook(config, payload),
      sendTwilioSms(config, payload)
    ]);

    const results = settled.map((item) =>
      item.status === "fulfilled"
        ? item.value
        : { ok: false, error: item.reason?.message || "Falha no envio" }
    );

    return { ok: true, results };
  }

  async function testChannel(channelName, candidateConfig) {
    const config = sanitizeConfig(candidateConfig || (await loadConfig()));
    const payload = {
      title: "Teste de Conexão — ReloaderCapt Pro",
      detail: "✅ Seu canal de alerta externo está configurado corretamente e pronto para receber notificações!",
      url: "https://reloadercapt.local/test",
      condition: "test",
      diff: { before: "Status Anterior", after: "Novo Status Detectado" },
      timestamp: new Date().toLocaleString()
    };

    try {
      if (channelName === "webhook") {
        if (!config.webhookUrl) {
          throw new Error("Informe uma URL HTTPS válida (https://...) para o Webhook.");
        }
        await sendWebhook({ ...config, webhookEnabled: true }, payload);
      } else if (channelName === "telegram") {
        if (!config.telegramBotToken || !config.telegramChatId) {
          throw new Error("Informe o Bot Token e o Chat ID do Telegram.");
        }
        await sendTelegram({ ...config, telegramEnabled: true }, payload);
      } else if (channelName === "email") {
        if (!config.emailWebhookUrl) {
          throw new Error("Informe uma URL HTTPS válida (https://...) do endpoint de E-mail.");
        }
        await sendEmailWebhook({ ...config, emailWebhookEnabled: true }, payload);
      } else if (channelName === "sms") {
        if (!config.twilioAccountSid || !config.twilioAuthToken || !config.twilioFrom || !config.twilioTo) {
          throw new Error("Preencha SID, Auth Token, número de origem e destino do Twilio.");
        }
        await sendTwilioSms({ ...config, twilioEnabled: true }, payload);
      } else {
        showDesktopNotification({ name: payload.title, url: "" }, payload.detail, null);
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Erro ao testar canal."
      };
    }
  }

  globalScope.ReloaderCaptBackgroundNotifier = Object.freeze({
    STORAGE_KEY,
    getDefaultConfig,
    loadConfig,
    sanitizeConfig,
    buildNotificationId,
    parseNotificationId,
    dispatchAlert,
    testChannel,
    handleNotificationClick
  });
})(typeof globalThis !== "undefined" ? globalThis : self);
