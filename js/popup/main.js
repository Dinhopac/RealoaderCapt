(function (globalScope) {
  "use strict";

  function bindBrandIconFallback() {
    const icon = document.getElementById("brand-icon");
    if (!icon) return;
    icon.addEventListener("error", () => {
      icon.style.display = "none";
    });
  }

  function bindTabs() {
    const tabs = [
      ["tab-btn-reloader", "tab-reloader"],
      ["tab-btn-monitor", "tab-monitor"],
      ["tab-btn-watchlist", "tab-watchlist"],
      ["tab-btn-threat-intel", "tab-threat-intel"]
    ].map(([buttonId, paneId]) => ({
      button: document.getElementById(buttonId),
      pane: document.getElementById(paneId)
    }));

    tabs.forEach(({ button, pane }) => {
      button?.addEventListener("click", () => {
        const alreadyOpen = pane?.classList.contains("active");
        tabs.forEach((item) => {
          item.button?.classList.remove("active");
          item.pane?.classList.remove("active");
        });
        if (!alreadyOpen) {
          button.classList.add("active");
          pane?.classList.add("active");
        }
      });
    });
  }

  function init({ onReady }) {
    bindBrandIconFallback();
    bindTabs();
    if (typeof onReady === "function") onReady();
  }

  globalScope.ReloaderCaptPopupMain = Object.freeze({ init, bindTabs });
})(typeof globalThis !== "undefined" ? globalThis : window);
