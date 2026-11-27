import { extractTargets, loadSettings } from "../../threat-intel/ip_utils.js";

const ipInput = document.getElementById("ti-ip-input");
const investigateBtn = document.getElementById("ti-investigate-btn");
const jsonBtn = document.getElementById("ti-json-btn");
const feedback = document.getElementById("ti-feedback");
const sourcesCount = document.getElementById("ti-sources-count");
const keysInfo = document.getElementById("ti-keys-info");
const optionsLink = document.getElementById("ti-options-link");
const openConsoleLink = document.getElementById("ti-open-console-link");

function setFeedback(text, isError = false) {
  if (!feedback) return;
  feedback.textContent = text;
  feedback.className = `ti-feedback${isError ? " error" : ""}`;
}

function getValidatedPublicTargets() {
  const rawText = (ipInput?.value || "").trim();
  const { allTargets, publicTargets } = extractTargets(rawText);

  if (allTargets.length === 0) {
    setFeedback("Informe ao menos um IP, CIDR (/29) ou intervalo válido.", true);
    return null;
  }
  if (publicTargets.length === 0) {
    setFeedback("Os endereços informados pertencem a redes privadas/locais.", true);
    return null;
  }
  return publicTargets;
}

function openConsole(targets, viewJson = false) {
  const params = new URLSearchParams();
  if (targets && targets.length > 0) params.set("ips", targets.join(","));
  if (viewJson) params.set("view", "json");
  const qs = params.toString();
  const url = chrome.runtime.getURL(`threat-intel/console.html${qs ? `?${qs}` : ""}`);
  chrome.tabs.create({ url });
}

investigateBtn?.addEventListener("click", () => {
  const targets = getValidatedPublicTargets();
  if (!targets) return;
  openConsole(targets, false);
});

jsonBtn?.addEventListener("click", () => {
  const targets = getValidatedPublicTargets();
  if (!targets) return;
  openConsole(targets, true);
});

ipInput?.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault();
    investigateBtn?.click();
  }
});

optionsLink?.addEventListener("click", (ev) => {
  ev.preventDefault();
  chrome.runtime.openOptionsPage();
});

openConsoleLink?.addEventListener("click", (ev) => {
  ev.preventDefault();
  openConsole([], false);
});

(async function initThreatIntelTab() {
  if (!sourcesCount || !keysInfo) return;
  const settings = await loadSettings();
  let extraKeys = 0;
  if (settings.vtApiKey) extraKeys += 1;
  if (settings.abuseipdbApiKey) extraKeys += 1;
  if (settings.otxApiKey) extraKeys += 1;
  if (settings.greynoiseApiKey) extraKeys += 1;
  if (settings.xforceApiKey && settings.xforceApiPassword) extraKeys += 1;

  const totalActive =
    5 +
    (settings.vtApiKey ? 1 : 0) +
    (settings.abuseipdbApiKey ? 1 : 0) +
    (settings.xforceApiKey && settings.xforceApiPassword ? 1 : 0) +
    1;
  sourcesCount.textContent = `${totalActive} fontes ativas`;
  keysInfo.textContent =
    extraKeys > 0 ? `${extraKeys} chave(s) API configurada(s)` : "5+ fontes públicas ativas";
})();
