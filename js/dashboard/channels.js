(function (globalScope) {
  "use strict";

  const STORAGE_KEY = "notificationChannels";

  function readForm() {
    return {
      desktopEnabled: document.getElementById("ch-desktop-enabled")?.checked !== false,
      minIntervalSec: ReloaderCapt.safeNumber(
        document.getElementById("ch-min-interval")?.value,
        15,
        5
      ),
      webhookEnabled: document.getElementById("ch-webhook-enabled")?.checked === true,
      webhookUrl: ReloaderCapt.normalizeHttpsUrl(
        document.getElementById("ch-webhook-url")?.value || ""
      ),
      telegramEnabled: document.getElementById("ch-telegram-enabled")?.checked === true,
      telegramBotToken: document.getElementById("ch-telegram-token")?.value.trim() || "",
      telegramChatId: document.getElementById("ch-telegram-chatid")?.value.trim() || "",
      emailWebhookEnabled: document.getElementById("ch-email-enabled")?.checked === true,
      emailWebhookUrl: ReloaderCapt.normalizeHttpsUrl(
        document.getElementById("ch-email-url")?.value || ""
      ),
      emailTo: document.getElementById("ch-email-to")?.value.trim() || "",
      twilioEnabled: document.getElementById("ch-twilio-enabled")?.checked === true,
      twilioAccountSid: document.getElementById("ch-twilio-sid")?.value.trim() || "",
      twilioAuthToken: document.getElementById("ch-twilio-token")?.value.trim() || "",
      twilioFrom: document.getElementById("ch-twilio-from")?.value.trim() || "",
      twilioTo: document.getElementById("ch-twilio-to")?.value.trim() || ""
    };
  }

  function populateForm(config) {
    if (!config || typeof config !== "object") return;
    const setChecked = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.checked = Boolean(val);
    };
    const setValue = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val ?? "";
    };

    setChecked("ch-desktop-enabled", config.desktopEnabled !== false);
    setValue("ch-min-interval", config.minIntervalSec || 15);
    setChecked("ch-webhook-enabled", config.webhookEnabled);
    setValue("ch-webhook-url", config.webhookUrl || "");
    setChecked("ch-telegram-enabled", config.telegramEnabled);
    setValue("ch-telegram-token", config.telegramBotToken || "");
    setValue("ch-telegram-chatid", config.telegramChatId || "");
    setChecked("ch-email-enabled", config.emailWebhookEnabled);
    setValue("ch-email-url", config.emailWebhookUrl || "");
    setValue("ch-email-to", config.emailTo || "");
    setChecked("ch-twilio-enabled", config.twilioEnabled);
    setValue("ch-twilio-sid", config.twilioAccountSid || "");
    setValue("ch-twilio-token", config.twilioAuthToken || "");
    setValue("ch-twilio-from", config.twilioFrom || "");
    setValue("ch-twilio-to", config.twilioTo || "");
  }

  function bind(onFeedback) {
    const panel = document.getElementById("channels-panel");
    const toggleBtn = document.getElementById("toggle-channels-btn");

    toggleBtn?.addEventListener("click", () => {
      panel?.classList.toggle("hidden");
      toggleBtn.classList.toggle("active", !panel?.classList.contains("hidden"));
    });

    chrome.storage.local.get([STORAGE_KEY], (data) => {
      if (data[STORAGE_KEY]) populateForm(data[STORAGE_KEY]);
    });

    document.getElementById("save-channels-btn")?.addEventListener("click", () => {
      const config = readForm();
      chrome.storage.local.set({ [STORAGE_KEY]: config }, () => {
        onFeedback?.("💾 Canais de alerta salvos com segurança!");
      });
    });

    document.querySelectorAll("[data-test-channel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const channel = btn.getAttribute("data-test-channel");
        const config = readForm();
        btn.disabled = true;
        btn.textContent = "Enviando...";

        chrome.runtime
          .sendMessage({
            action: "test-notification-channel",
            channel,
            config
          })
          .then((res) => {
            if (res?.ok) {
              onFeedback?.(`✅ Teste enviado com sucesso via ${channel.toUpperCase()}!`);
            } else {
              onFeedback?.(
                `⚠️ Falha no teste (${channel}): ${res?.error || "verifique as credenciais"}`,
                "#f87171"
              );
            }
          })
          .catch(() => {
            onFeedback?.("⚠️ Erro ao comunicar com o Service Worker.", "#f87171");
          })
          .finally(() => {
            btn.disabled = false;
            btn.textContent = "Testar";
          });
      });
    });
  }

  globalScope.ReloaderCaptDashboardChannels = Object.freeze({ bind });
})(typeof globalThis !== "undefined" ? globalThis : window);
