(function (globalScope) {
  "use strict";

  function exportBackup(onFeedback) {
    chrome.storage.local.get(
      ["monitors", "keywordPresets", "capturedPresetsMap"],
      (data) => {
        const cleanMonitors = (data.monitors || []).map((m) => ({
          ...m,
          tabId: null,
          alertSlides: []
        }));
        const payload = {
          schemaVersion: 3,
          exportedAt: new Date().toISOString(),
          monitors: cleanMonitors,
          keywordPresets: Array.isArray(data.keywordPresets) ? data.keywordPresets : [],
          capturedPresetsMap:
            data.capturedPresetsMap && typeof data.capturedPresetsMap === "object"
              ? data.capturedPresetsMap
              : {}
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], {
          type: "application/json"
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `reloadercapt-backup-${new Date().toISOString().slice(0, 10)}.json`;
        link.click();
        URL.revokeObjectURL(url);
        onFeedback?.("📥 Backup JSON exportado com sucesso!");
      }
    );
  }

  function sanitizePresetsMap(rawMap) {
    if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return {};
    const clean = {};
    for (const [key, item] of Object.entries(rawMap).slice(0, 200)) {
      if (!item || typeof item !== "object") continue;
      const safeKey = String(key).trim().slice(0, 120);
      if (!safeKey) continue;
      clean[safeKey] = {
        selector: String(item.selector || "").trim().slice(0, 500),
        xpath: String(item.xpath || "").trim().slice(0, 500),
        keyword: String(item.keyword || safeKey).trim().slice(0, 300),
        capturedColor: item.capturedColor
          ? ReloaderCapt.sanitizeCssColor(item.capturedColor, "")
          : "",
        capturedColorName: String(item.capturedColorName || "").trim().slice(0, 40),
        condition: ReloaderCapt.ALLOWED_CONDITIONS.includes(item.condition)
          ? item.condition
          : "not_equals"
      };
    }
    return clean;
  }

  function bind(onFeedback) {
    document.getElementById("export-json-btn")?.addEventListener("click", () => {
      exportBackup(onFeedback);
    });
    document.getElementById("import-json-btn")?.addEventListener("click", () => {
      document.getElementById("import-file-input")?.click();
    });
    document.getElementById("import-file-input")?.addEventListener("change", (event) => {
      const input = event.target;
      const file = input.files?.[0];
      if (!file) return;

      file
        .text()
        .then((text) => {
          try {
            const payload = JSON.parse(text);
            if (!payload || !Array.isArray(payload.monitors)) {
              throw new TypeError("Formato inválido");
            }

            const sanitizedMonitors = payload.monitors
              .map((item) => ReloaderCapt.sanitizeMonitor(item))
              .filter(Boolean);

            const discarded = payload.monitors.length - sanitizedMonitors.length;
            const sanitizedKeywords = Array.isArray(payload.keywordPresets)
              ? payload.keywordPresets
                  .map((k) => String(k || "").trim().slice(0, 120))
                  .filter(Boolean)
                  .slice(0, 200)
              : [];
            const sanitizedMap = sanitizePresetsMap(payload.capturedPresetsMap);

            chrome.storage.local.set(
              {
                monitors: sanitizedMonitors,
                keywordPresets: sanitizedKeywords,
                capturedPresetsMap: sanitizedMap
              },
              () => {
                chrome.runtime
                  .sendMessage({ action: "sync-monitor-state" })
                  .catch(() => {});
                const extra =
                  discarded > 0 ? ` (${discarded} inválido[s] descartado[s])` : "";
                onFeedback?.(
                  `📤 ${sanitizedMonitors.length} monitoramento(s) importado(s)${extra}!`
                );
              }
            );
          } catch {
            onFeedback?.("⚠️ Arquivo JSON inválido!", "#f87171");
          }
        })
        .catch(() => {
          onFeedback?.("⚠️ Não foi possível ler o arquivo!", "#f87171");
        })
        .finally(() => {
          // Permite reimportar o mesmo arquivo posteriormente
          input.value = "";
        });
    });
  }

  globalScope.ReloaderCaptDashboardBackup = Object.freeze({ exportBackup, bind });
})(typeof globalThis !== "undefined" ? globalThis : window);
