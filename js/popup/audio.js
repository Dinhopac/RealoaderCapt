(function (globalScope) {
  "use strict";

  function preview(soundType = "chime") {
    ReloaderCapt.playTone(soundType, 0.9);
  }

  globalScope.ReloaderCaptPopupAudio = Object.freeze({ preview });
})(typeof globalThis !== "undefined" ? globalThis : window);
