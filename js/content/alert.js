(function (globalScope) {
  "use strict";

  let interval = null;

  function stop() {
    if (interval) {
      globalScope.clearInterval(interval);
      interval = null;
    }
  }

  function isRunning() {
    return Boolean(interval);
  }

  function tone(soundType = "chime") {
    return ReloaderCapt.playTone(soundType, 1);
  }

  function start(soundType = "chime", isAllowed = () => true) {
    if (interval || soundType === "mute") return;
    if (!isAllowed()) return;
    tone(soundType);
    interval = globalScope.setInterval(() => {
      if (!isAllowed()) {
        stop();
        return;
      }
      tone(soundType);
    }, 1500);
  }

  globalScope.ReloaderCaptAlert = Object.freeze({ start, stop, tone, isRunning });
})(typeof globalThis !== "undefined" ? globalThis : window);
