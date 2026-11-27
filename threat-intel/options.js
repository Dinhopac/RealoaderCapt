import { ExtensionTTLCache } from "./cache.js";
import { loadSettings, saveSettings } from "./ip_utils.js";

const KEY_FIELDS = [
  "vtApiKey",
  "abuseipdbApiKey",
  "otxApiKey",
  "greynoiseApiKey",
  "xforceApiKey",
  "xforceApiPassword",
  "iplocationApiKey"
];

const saveBtn = document.getElementById("saveBtn");
const saveStatus = document.getElementById("saveStatus");
const clearCacheBtn = document.getElementById("clearCacheBtn");
const cacheStatsEl = document.getElementById("cacheStats");
const openConsoleBtn = document.getElementById("openConsoleBtn");
const maxBatchSizeInput = document.getElementById("maxBatchSize");
const cacheTtlHoursInput = document.getElementById("cacheTtlHours");
const cacheStaleDaysInput = document.getElementById("cacheStaleDays");

const cache = new ExtensionTTLCache();

function setStatus(msg, isErr = false) {
  saveStatus.textContent = msg;
  saveStatus.className = `status ${isErr ? "err" : "ok"}`;
}

async function refreshCacheStats() {
  const stats = await cache.stats();
  cacheStatsEl.textContent = `Cache local: ${stats.valid_entries} válido(s), ${stats.stale_entries} em fallback (${stats.total_entries} total).`;
}

document.querySelectorAll("[data-toggle]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const id = btn.getAttribute("data-toggle");
    const input = document.getElementById(id);
    if (!input) return;
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    btn.textContent = showing ? "Mostrar" : "Ocultar";
  });
});

saveBtn.addEventListener("click", async () => {
  try {
    const payload = {
      maxBatchSize: Math.max(1, Math.min(50, Number(maxBatchSizeInput.value) || 25)),
      cacheTtlHours: Math.max(1, Math.min(168, Number(cacheTtlHoursInput.value) || 6)),
      cacheStaleDays: Math.max(1, Math.min(30, Number(cacheStaleDaysInput.value) || 7))
    };
    for (const id of KEY_FIELDS) {
      payload[id] = document.getElementById(id).value.trim();
    }
    await saveSettings(payload);
    setStatus("Configurações salvas com sucesso no armazenamento local.");
  } catch (err) {
    setStatus(`Erro ao salvar: ${err.message}`, true);
  }
});

clearCacheBtn.addEventListener("click", async () => {
  const removed = await cache.clearAll();
  await refreshCacheStats();
  setStatus(`Cache limpo (${removed} registro(s) removidos).`);
});

openConsoleBtn.addEventListener("click", () => {
  const url = chrome.runtime.getURL("threat-intel/console.html");
  chrome.tabs.create({ url });
});

(async function init() {
  const settings = await loadSettings();
  for (const id of KEY_FIELDS) {
    const el = document.getElementById(id);
    if (el) el.value = settings[id] || "";
  }
  maxBatchSizeInput.value = String(settings.maxBatchSize || 25);
  cacheTtlHoursInput.value = String(settings.cacheTtlHours || 6);
  cacheStaleDaysInput.value = String(settings.cacheStaleDays || 7);
  await refreshCacheStats();
})();
