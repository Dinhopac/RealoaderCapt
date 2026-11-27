(function (globalScope) {
  "use strict";

  function isOwnExtensionNode(node) {
    if (!node) return false;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest("#arp-floating-btn") ||
        el.closest("#arp-floating-menu") ||
        el.closest("#arp-picker-banner") ||
        el.closest("#arp-distill-overlay-layer")
    );
  }

  /**
   * MutationObserver com debounce, filtro anti-loop e suporte a múltiplos roots
   * (incluindo ShadowRoots de apps como ServiceNow Next Experience).
   */
  function createMutationObserver(callback, delay = 400) {
    let timer = null;
    const observedRoots = new Set();

    const observer = new MutationObserver((mutations) => {
      let hasExternalMutation = false;

      for (const mutation of mutations) {
        if (isOwnExtensionNode(mutation.target)) continue;

        if (mutation.type === "attributes") {
          const attr = mutation.attributeName;
          if (attr === "data-arp-highlighted" || attr === "style") {
            continue;
          }
        }

        hasExternalMutation = true;
        break;
      }

      if (!hasExternalMutation) return;

      if (timer) globalScope.clearTimeout(timer);
      timer = globalScope.setTimeout(callback, delay);
    });

    function observeRoot(root) {
      if (!root || observedRoots.has(root)) return;
      observedRoots.add(root);
      try {
        observer.observe(root, {
          childList: true,
          subtree: true,
          characterData: true
        });
      } catch {
        observedRoots.delete(root);
      }
    }

    return {
      observe(element) {
        observeRoot(element);
      },
      observeElementRoots(elements) {
        for (const el of elements || []) {
          const root = el?.getRootNode?.();
          if (root && root !== document && root.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
            observeRoot(root);
          }
        }
      },
      disconnect() {
        if (timer) {
          globalScope.clearTimeout(timer);
          timer = null;
        }
        observedRoots.clear();
        observer.disconnect();
      }
    };
  }

  function createUserActivityTracker(idleMs = 6000) {
    let lastInteractionAt = 0;

    function isEditableTarget(el) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
      const tag = el.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
      return Boolean(el.isContentEditable);
    }

    function markActivity(event) {
      const target =
        globalScope.ReloaderCaptCapture?.getDeepTargetFromEvent?.(event) || event.target;
      if (isOwnExtensionNode(target)) return;
      if (event.type === "keydown" || event.type === "input" || event.type === "compositionstart") {
        lastInteractionAt = Date.now();
      } else if (isEditableTarget(target)) {
        lastInteractionAt = Date.now();
      }
    }

    document.addEventListener("keydown", markActivity, true);
    document.addEventListener("input", markActivity, true);
    document.addEventListener("compositionstart", markActivity, true);
    document.addEventListener("pointerdown", markActivity, true);

    return {
      isBusy() {
        const active = document.activeElement;
        if (isEditableTarget(active) && !isOwnExtensionNode(active)) {
          if (Date.now() - lastInteractionAt < idleMs * 2) return true;
        }
        return Date.now() - lastInteractionAt < idleMs;
      },
      destroy() {
        document.removeEventListener("keydown", markActivity, true);
        document.removeEventListener("input", markActivity, true);
        document.removeEventListener("compositionstart", markActivity, true);
        document.removeEventListener("pointerdown", markActivity, true);
      }
    };
  }

  globalScope.ReloaderCaptObserver = Object.freeze({
    isOwnExtensionNode,
    createMutationObserver,
    createUserActivityTracker
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
