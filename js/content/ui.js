(function (globalScope) {
  "use strict";

  let lastDarkApplied = null;
  const trackedHighlights = new Set();

  function applyWidgetVisibility(show, button, menu) {
    if (!button) return;
    if (!show) {
      button.style.setProperty("display", "none", "important");
      if (menu) menu.style.setProperty("display", "none", "important");
    } else {
      button.style.setProperty("display", "flex", "important");
    }
  }

  function setDarkPageMode(enabled) {
    const next = Boolean(enabled);
    if (lastDarkApplied === next && document.documentElement.classList.contains("arp-dark-page-mode") === next) {
      return;
    }
    lastDarkApplied = next;
    document.documentElement.classList.toggle("arp-dark-page-mode", next);
  }

  function setFloatingState(button, state) {
    if (!button) return;
    button.classList.toggle("arp-active", state === "active");
    button.classList.toggle("arp-triggered", state === "triggered");
  }

  function markHighlighted(element, outlineCss = "3px solid #eab308") {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return;
    element.style.outline = outlineCss;
    element.setAttribute("data-arp-highlighted", "true");
    trackedHighlights.add(element);
  }

  function clearHighlights(root = document) {
    for (const element of trackedHighlights) {
      try {
        element.classList?.remove("arp-hover-highlight");
        element.style.outline = "";
        element.style.backgroundColor = "";
        element.removeAttribute?.("data-arp-highlighted");
      } catch {
        // Elemento já descartado
      }
    }
    trackedHighlights.clear();

    root
      .querySelectorAll(".arp-hover-highlight, [data-arp-highlighted='true']")
      .forEach((element) => {
        element.classList.remove("arp-hover-highlight");
        element.style.outline = "";
        element.style.backgroundColor = "";
        element.removeAttribute("data-arp-highlighted");
      });
  }

  function renderAlertBadgeCanvas(el, textLabel, rowAgentName, colorRaw) {
    try {
      const isLive = el && el.ownerDocument === document && document.contains(el);
      const badgeEl =
        isLive
          ? el.querySelector?.("span.tag, [class*='tag'], [class*='badge']") || el
          : null;
      const st = badgeEl ? window.getComputedStyle(badgeEl) : null;
      const bgCol =
        st && !ReloaderCaptRules.isTransparent(st.backgroundColor)
          ? st.backgroundColor
          : colorRaw || "#64748b";
      const txtCol = st?.color || "#ffffff";

      const canvas = document.createElement("canvas");
      canvas.width = 290;
      canvas.height = 125;
      const ctx = canvas.getContext("2d");

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      if (rowAgentName) {
        ctx.fillStyle = "#1e293b";
        ctx.font = "bold 11.5px 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(rowAgentName.slice(0, 38), canvas.width / 2, 26);
      }

      const bw = 156;
      const bh = 38;
      const bx = (canvas.width - bw) / 2;
      const by = rowAgentName ? 46 : 42;

      ctx.fillStyle = bgCol;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(bx, by, bw, bh, 7);
      } else {
        ctx.rect(bx, by, bw, bh);
      }
      ctx.fill();

      ctx.fillStyle = txtCol;
      ctx.font = "bold 15px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText((textLabel || "ALERTA").slice(0, 18), canvas.width / 2, by + bh / 2);

      return canvas.toDataURL("image/jpeg", 0.84);
    } catch {
      return null;
    }
  }

  function captureElementThumbnail(el, callback) {
    try {
      const textLabel = ReloaderCaptCapture.readNodeTextFast(el);
      const rowAgent = ReloaderCaptCapture.getRowContextInfo(el, null);
      const colRaw = ReloaderCaptRules.extractVisualColor(el).raw;
      const dataUrl = renderAlertBadgeCanvas(el, textLabel, rowAgent, colRaw);
      if (!dataUrl) {
        callback(null);
        return;
      }
      const key = `thumb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      ReloaderCapt.saveThumbnail(key, dataUrl).then(() => callback(key));
    } catch {
      callback(null);
    }
  }

  function captureMultipleAlertSlides(matchesList, callback) {
    const nowTime = new Date().toLocaleTimeString();
    const thumbEntries = [];
    const slides = matchesList.slice(0, 12).map((m, idx) => {
      const dataUrl = renderAlertBadgeCanvas(
        m.el,
        m.cellText,
        m.rowAgent,
        m.colorInfo?.raw
      );
      const snapshotKey = dataUrl ? `alert-${Date.now()}-${idx}` : "";
      if (snapshotKey && dataUrl) {
        thumbEntries.push([snapshotKey, dataUrl]);
      }
      return {
        label: m.slideTitle,
        detail: m.msg,
        selector: m.selector,
        capturedColor: ReloaderCapt.sanitizeCssColor(m.colorInfo?.raw, "#ef4444"),
        capturedColorName: m.colorInfo?.name || "Alerta",
        snapshotKey,
        capturedAt: nowTime,
        isAlertSlide: true
      };
    });

    ReloaderCapt.saveThumbnailsBatch(thumbEntries).then(() => callback(slides));
  }

  globalScope.ReloaderCaptUI = Object.freeze({
    applyWidgetVisibility,
    setDarkPageMode,
    setFloatingState,
    markHighlighted,
    clearHighlights,
    renderAlertBadgeCanvas,
    captureElementThumbnail,
    captureMultipleAlertSlides
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
