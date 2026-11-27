(function (globalScope) {
  "use strict";

  function getNextToggleStatus(currentStatus) {
    return currentStatus === "running" ? "paused" : "running";
  }

  function getNextVigiaState(monitor) {
    return !ReloaderCapt.isVigiaActive(monitor);
  }

  function stopMonitorAlert(monitor) {
    if (!monitor) return null;
    return {
      ...monitor,
      alertTriggered: false,
      alertSlides: [],
      lastResult: "🔕 Alerta parado manualmente no botão"
    };
  }

  globalScope.ReloaderCaptPopupControls = Object.freeze({
    getNextToggleStatus,
    getNextVigiaState,
    stopMonitorAlert
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
