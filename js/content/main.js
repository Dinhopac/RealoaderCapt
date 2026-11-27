(function (globalScope) {
  "use strict";

  const storageListeners = new Set();
  const messageListeners = new Set();

  function onStorageChanged(listener) {
    storageListeners.add(listener);
    globalScope.chrome?.storage?.onChanged.addListener(listener);
    return () => {
      storageListeners.delete(listener);
      globalScope.chrome?.storage?.onChanged.removeListener(listener);
    };
  }

  function onRuntimeMessage(listener) {
    messageListeners.add(listener);
    globalScope.chrome?.runtime?.onMessage.addListener(listener);
    return () => {
      messageListeners.delete(listener);
      globalScope.chrome?.runtime?.onMessage.removeListener(listener);
    };
  }

  function debounce(callback, delay = 250) {
    let timer = null;
    return (...args) => {
      if (timer) globalScope.clearTimeout(timer);
      timer = globalScope.setTimeout(() => callback(...args), delay);
    };
  }

  globalScope.ReloaderCaptMain = Object.freeze({
    onStorageChanged,
    onRuntimeMessage,
    debounce
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
