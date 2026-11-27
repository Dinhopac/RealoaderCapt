(function (globalScope) {
  "use strict";

  function createPickerController(hooks) {
    let isPickingElement = false;
    let isExcludeMode = false;
    let hoveredElement = null;
    let navChildStack = [];
    let lastClickedMeta = null;
    let overlayLayer = null;
    let hoverBox = null;
    let selectedBoxesContainer = null;
    let rafRepositionId = 0;

    // Lista de seleções ativas visuais (espelha targets e excludeSelector da página atual)
    let activeVisualItems = [];

    function isExtensionElement(el) {
      return ReloaderCaptObserver.isOwnExtensionNode(el);
    }

    function ensureOverlayLayer() {
      if (overlayLayer && document.contains(overlayLayer)) return overlayLayer;
      document.getElementById("arp-distill-overlay-layer")?.remove();

      overlayLayer = document.createElement("div");
      overlayLayer.id = "arp-distill-overlay-layer";

      selectedBoxesContainer = document.createElement("div");
      selectedBoxesContainer.id = "arp-distill-selected-container";

      hoverBox = document.createElement("div");
      hoverBox.className = "arp-distill-box arp-distill-hover";
      hoverBox.style.display = "none";
      hoverBox.innerHTML = `
        <div class="arp-distill-controls">
          <button type="button" class="arp-distill-ctrl-btn" data-hover-action="parent" title="Expandir para o elemento pai (Seta ↑)">&gt;</button>
          <button type="button" class="arp-distill-ctrl-btn" data-hover-action="child" title="Voltar ao elemento filho (Seta ↓)">&lt;</button>
        </div>
        <div class="arp-distill-tag"></div>
      `;

      hoverBox.querySelector("[data-hover-action='parent']")?.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        stepHoverToParent();
      });
      hoverBox.querySelector("[data-hover-action='child']")?.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        stepHoverToChild();
      });

      overlayLayer.appendChild(selectedBoxesContainer);
      overlayLayer.appendChild(hoverBox);
      document.documentElement.appendChild(overlayLayer);
      return overlayLayer;
    }

    function positionBoxOnElement(boxEl, targetEl) {
      if (!boxEl || !targetEl || !targetEl.isConnected) {
        if (boxEl) boxEl.style.display = "none";
        return false;
      }
      const rect = targetEl.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        boxEl.style.display = "none";
        return false;
      }
      // Oculta se totalmente fora da viewport
      if (
        rect.bottom < 0 ||
        rect.right < 0 ||
        rect.top > window.innerHeight ||
        rect.left > window.innerWidth
      ) {
        boxEl.style.display = "none";
        return false;
      }

      boxEl.style.display = "block";
      boxEl.style.left = `${Math.round(rect.left)}px`;
      boxEl.style.top = `${Math.round(rect.top)}px`;
      boxEl.style.width = `${Math.round(rect.width)}px`;
      boxEl.style.height = `${Math.round(rect.height)}px`;

      // Se a caixa estiver muito perto do topo, joga o botão ">" para dentro no topo
      const controls = boxEl.querySelector(".arp-distill-controls");
      if (controls) {
        controls.style.top = rect.top < 24 ? "0px" : "-19px";
      }
      // Se estiver muito perto da base, coloca a etiqueta tag dentro da base
      const tag = boxEl.querySelector(".arp-distill-tag");
      if (tag) {
        tag.style.bottom = window.innerHeight - rect.bottom < 22 ? "0px" : "-19px";
      }
      return true;
    }

    function updateHoverBoxVisual() {
      if (!isPickingElement || !hoveredElement || !hoverBox) {
        if (hoverBox) hoverBox.style.display = "none";
        return;
      }
      hoverBox.classList.toggle("arp-distill-exclude", isExcludeMode);
      const tagEl = hoverBox.querySelector(".arp-distill-tag");
      if (tagEl) {
        const shortLabel = ReloaderCaptCapture.getShortElementLabel(hoveredElement);
        tagEl.textContent = isExcludeMode ? `🚫 ${shortLabel}` : shortLabel;
      }
      positionBoxOnElement(hoverBox, hoveredElement);
    }

    function renderSelectedBoxes() {
      if (!selectedBoxesContainer || !isPickingElement) return;
      selectedBoxesContainer.innerHTML = "";

      for (const item of activeVisualItems) {
        const nodes = ReloaderCaptRules.resolveTargetElementsList(document, item.selector).slice(
          0,
          18
        );
        nodes.forEach((node, nodeIdx) => {
          const box = document.createElement("div");
          box.className = `arp-distill-box ${
            item.kind === "exclude" ? "arp-distill-excluded" : "arp-distill-selected"
          }`;
          const shortLabel = ReloaderCaptCapture.getShortElementLabel(node) || item.shortLabel;
          const safeLabel = ReloaderCapt.escapeHtml(shortLabel);

          box.innerHTML = `
            ${
              nodeIdx === 0
                ? `<div class="arp-distill-controls">
                     ${
                       item.kind === "include"
                         ? `<button type="button" class="arp-distill-ctrl-btn" data-sel-expand="1" title="Expandir seleção para o elemento pai">&gt;</button>`
                         : ""
                     }
                     <button type="button" class="arp-distill-ctrl-btn arp-ctrl-rm" data-sel-rm="1" title="Remover esta seleção">×</button>
                   </div>`
                : ""
            }
            <div class="arp-distill-tag">${safeLabel}</div>
          `;

          box._arpTargetEl = node;

          box.querySelector("[data-sel-expand]")?.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            expandSavedSelectionToParent(item, node);
          });

          box.querySelector("[data-sel-rm]")?.addEventListener("click", (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            removeSavedSelection(item);
          });

          selectedBoxesContainer.appendChild(box);
          positionBoxOnElement(box, node);
        });
      }
    }

    function repositionAllOverlays() {
      rafRepositionId = 0;
      if (!isPickingElement) return;
      updateHoverBoxVisual();
      if (selectedBoxesContainer) {
        Array.from(selectedBoxesContainer.children).forEach((box) => {
          if (box._arpTargetEl) {
            positionBoxOnElement(box, box._arpTargetEl);
          }
        });
      }
    }

    function scheduleReposition() {
      if (rafRepositionId) return;
      rafRepositionId = window.requestAnimationFrame(repositionAllOverlays);
    }

    function syncOverlaysFromStorage() {
      if (!isPickingElement) return;
      ReloaderCapt.safeStorageGet(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const mon = monitors.find((m) =>
          ReloaderCapt.isSamePage(location.href, m.url, m.matchMode)
        );
        const items = [];

        if (Array.isArray(mon?.targets)) {
          mon.targets.forEach((t, idx) => {
            if (t.selector) {
              items.push({
                kind: "include",
                index: idx,
                selector: t.selector,
                shortLabel: t.label || t.selector
              });
            }
          });
        }

        if (mon?.excludeSelector) {
          mon.excludeSelector
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .forEach((sel, idx) => {
              items.push({
                kind: "exclude",
                index: idx,
                selector: sel,
                shortLabel: sel
              });
            });
        }

        activeVisualItems = items;
        renderSelectedBoxes();
      });
    }

    function expandSavedSelectionToParent(item, currentNode) {
      const parent = ReloaderCaptCapture.getParentCrossingShadow(currentNode);
      if (!parent || parent === document.body || parent === document.documentElement) return;

      const meta = extractElementMetadata(parent);
      ReloaderCapt.safeStorageGet(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const mon = monitors.find((m) =>
          ReloaderCapt.isSamePage(location.href, m.url, m.matchMode)
        );
        if (!mon || !Array.isArray(mon.targets) || !mon.targets[item.index]) return;

        Object.assign(mon.targets[item.index], {
          selector: meta.cssSelector,
          xpath: meta.xpath,
          label: buildRichMonitorDescription(meta),
          keyword: meta.text || mon.targets[item.index].keyword,
          baselineText: meta.baselineText,
          tagSignature: meta.tagSignature
        });
        mon.selector = meta.cssSelector;
        mon.lastResult = `🔼 Seleção expandida para ${ReloaderCaptCapture.getShortElementLabel(parent)}`;

        ReloaderCapt.safeStorageSet({ monitors }, () => {
          renderBannerAccumulatedChips();
          syncOverlaysFromStorage();
          hooks.onTargetsChanged?.(mon);
        });
      });
    }

    function removeSavedSelection(item) {
      ReloaderCapt.safeStorageGet(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const mon = monitors.find((m) =>
          ReloaderCapt.isSamePage(location.href, m.url, m.matchMode)
        );
        if (!mon) return;

        if (item.kind === "include" && Array.isArray(mon.targets)) {
          mon.targets.splice(item.index, 1);
        } else if (item.kind === "exclude" && mon.excludeSelector) {
          const parts = mon.excludeSelector
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          parts.splice(item.index, 1);
          mon.excludeSelector = parts.join(", ");
        }

        ReloaderCapt.safeStorageSet({ monitors }, () => {
          renderBannerAccumulatedChips();
          syncOverlaysFromStorage();
          hooks.onTargetsChanged?.(mon);
        });
      });
    }

    function stepHoverToParent() {
      if (!hoveredElement) return;
      const parent = ReloaderCaptCapture.getParentCrossingShadow(hoveredElement);
      if (!parent || parent === document.body || parent === document.documentElement) return;
      navChildStack.push(hoveredElement);
      hoveredElement = parent;
      updateHoverPreviewAndBox(hoveredElement, false);
    }

    function stepHoverToChild() {
      if (!navChildStack.length) return;
      hoveredElement = navChildStack.pop();
      updateHoverPreviewAndBox(hoveredElement, false);
    }

    function buildRichMonitorDescription(meta) {
      if (meta.tableInfo?.isTable && meta.tableInfo.isHeaderCell) {
        return `[Coluna ${meta.tableInfo.colHeader}] != ${meta.tableInfo.sampleCellValue || "Disponível"}`;
      }
      if (meta.tableInfo?.isTable && meta.text) {
        return `${meta.text.slice(0, 22)} (${meta.tableInfo.colHeader}) • ${meta.capturedColorName}`;
      }
      if (meta.text) {
        return `${meta.text.slice(0, 26)} • ${meta.capturedColorName}`;
      }
      const parts = [];
      if (meta.widgetInfo?.widgetName) parts.push(`🎛️ ${meta.widgetInfo.widgetName}`);
      if (meta.widgetInfo?.neighborText) parts.push(`(${meta.widgetInfo.neighborText})`);
      parts.push(`Sinal: ${meta.capturedColorName}`);
      return parts.join(" • ");
    }

    function extractElementMetadata(el) {
      const cardContainer = el.closest?.(
        "ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer, ytd-grid-video-renderer"
      );
      // Em células de tabela (como ServiceNow), preserva o elemento exato sob o cursor (a, div, td)
      const inTableCell = Boolean(
        el.closest?.("td, th, [role='cell'], [role='gridcell'], [role='columnheader']")
      );
      const anchorEl = el.tagName === "A" ? el : !inTableCell ? el.closest?.("a") : null;
      const target = cardContainer || anchorEl || el;
      const tagName = String(target.tagName || target.nodeName || "").toLowerCase();
      const href = anchorEl ? anchorEl.getAttribute("href") || anchorEl.href || "" : "";
      const cssSelector = ReloaderCaptCapture.generateCssSelector(target);
      const xpath = ReloaderCaptCapture.generateXPath(target);
      const shortLabel = ReloaderCaptCapture.getShortElementLabel(target);
      const rawText =
        ReloaderCaptCapture.readNodeTextFast(el) ||
        ReloaderCaptCapture.readNodeTextFast(target) ||
        el.getAttribute?.("title") ||
        el.getAttribute?.("aria-label") ||
        el.getAttribute?.("alt") ||
        "";
      const fullSentence = rawText.split("\n")[0].slice(0, 120);
      const text = fullSentence.slice(0, 42);
      const fileMatch = href.match(/\.(xlsx?|csv|pdf|zip|docx?|xml)(\?.*)?$/i);
      const fileExt = fileMatch ? `.${fileMatch[1].toLowerCase()}` : "";
      const colorInfo = ReloaderCaptRules.extractVisualColor(target);
      const cardsSnap = ReloaderCaptCapture.extractCardsSnapshot(target);
      const tableInfo = ReloaderCaptCapture.extractTableMetadata(
        el,
        ReloaderCaptRules.extractVisualColor
      );
      const widgetInfo = ReloaderCaptRules.extractWidgetSignalInfo(target);
      const tagSignature = ReloaderCaptRules.extractTagAttributesSignature(target);

      return {
        tagName,
        shortLabel,
        href,
        cssSelector,
        xpath,
        text,
        fullSentence,
        fileExt,
        capturedColor: colorInfo.raw,
        capturedColorName: colorInfo.name,
        cardsCount: cardsSnap.count,
        cardsSignature: cardsSnap.signature,
        tableInfo,
        widgetInfo,
        tagSignature,
        baselineText: ReloaderCaptRules.extractElementText(target).slice(0, 4000)
      };
    }

    function updateHoverPreviewAndBox(target, ctrlKey) {
      updateHoverBoxVisual();
      const previewEl = document.getElementById("arp-picker-preview");
      if (!previewEl || !target) return;

      const shortLabel = ReloaderCaptCapture.getShortElementLabel(target);
      const textSample = ReloaderCaptCapture.readNodeTextFast(target).slice(0, 36);
      const tableInfo = ReloaderCaptCapture.extractTableMetadata(target);

      if (isExcludeMode) {
        previewEl.textContent = `🚫 EXCLUIR: ${shortLabel}${textSample ? ` — "${textSample}"` : ""}`;
      } else if (ctrlKey && tableInfo?.isTable) {
        previewEl.textContent = `🔗 CTRL+Clique p/ CONCATENAR "${tableInfo.colHeader}" ao alerta!`;
      } else if (tableInfo?.isHeaderCell) {
        previewEl.textContent = `📊 COLUNA "${tableInfo.colHeader}" (${shortLabel}) — Clique p/ vigiar`;
      } else {
        previewEl.textContent = `${shortLabel}${textSample ? ` • "${textSample}"` : ""}`;
      }
    }

    function renderBannerAccumulatedChips() {
      const tray = document.getElementById("arp-banner-chips");
      if (!tray) return;
      ReloaderCapt.safeStorageGet(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const mon = monitors.find((m) =>
          ReloaderCapt.isSamePage(location.href, m.url, m.matchMode)
        );
        const targets = Array.isArray(mon?.targets) ? mon.targets : [];
        const excludeParts = String(mon?.excludeSelector || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);

        const excludeBadges = excludeParts
          .map(
            (sel, idx) =>
              `<span style="display:inline-flex;align-items:center;gap:4px;background:#7f1d1d;color:#fecaca;border:1px solid #ef4444;border-radius:999px;padding:2px 8px;font-size:10.5px;">🚫 ${ReloaderCapt.escapeHtml(sel.slice(0, 26))}<b data-rm-exclude="${idx}" style="cursor:pointer;color:#fff;font-size:12px;">×</b></span>`
          )
          .join("");

        if (targets.length === 0 && excludeParts.length === 0) {
          tray.innerHTML = `<span style="font-size:11px; color:#94a3b8;">Passe o mouse sobre células/colunas e clique para marcar (<b>↑/↓</b> sobe/desce pai | <b>🚫 Excluir</b> marca em vermelho)</span>`;
          return;
        }

        tray.innerHTML =
          `<span style="font-size:11px; color:#34d399; font-weight:700;">Seleções (${targets.length}):</span>` +
          targets
            .map((t, idx) => {
              const safeColor = t.capturedColor
                ? ReloaderCapt.sanitizeCssColor(t.capturedColor, "")
                : "";
              const dot = safeColor
                ? `<i style="width:8px; height:8px; border-radius:50%; background:${safeColor}; display:inline-block; border:1px solid #fff;"></i>`
                : `🎯`;
              const safeText = ReloaderCapt.escapeHtml(
                String(t.label || t.keyword || t.selector || "Item").slice(0, 40)
              );
              return `<span style="display:inline-flex; align-items:center; gap:5px; background:#1e293b; color:#f8fafc; border:1px solid #475569; border-radius:999px; padding:2px 9px; font-size:11px;">${dot}<span>${safeText}</span><b data-rm-chip="${idx}" style="cursor:pointer; color:#f87171; font-size:13px;">×</b></span>`;
            })
            .join("") +
          excludeBadges;

        tray.querySelectorAll("[data-rm-chip]").forEach((rmBtn) => {
          rmBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            removeSavedSelection({
              kind: "include",
              index: Number(rmBtn.getAttribute("data-rm-chip"))
            });
          });
        });

        tray.querySelectorAll("[data-rm-exclude]").forEach((rmExBtn) => {
          rmExBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            removeSavedSelection({
              kind: "exclude",
              index: Number(rmExBtn.getAttribute("data-rm-exclude"))
            });
          });
        });
      });
    }

    function linkColumnToLatestTableTarget(tableInfo, colIndexToLink, colHeaderToLink) {
      ReloaderCapt.safeStorageGet(["monitors"], (data) => {
        const monitors = data.monitors || [];
        const mon = monitors.find((m) =>
          ReloaderCapt.isSamePage(location.href, m.url, m.matchMode)
        );
        if (!mon || !Array.isArray(mon.targets) || mon.targets.length === 0) return;

        const activeTarget = mon.targets[mon.targets.length - 1];
        if (!Array.isArray(activeTarget.linkedColumns)) {
          activeTarget.linkedColumns = [];
        }

        if (!activeTarget.linkedColumns.some((c) => c.colIndex === colIndexToLink)) {
          activeTarget.linkedColumns.push({
            colIndex: colIndexToLink,
            colHeader: colHeaderToLink
          });
        }

        const baseLabel = String(activeTarget.label || "").split(" 🔗 ")[0];
        const linkedNames = activeTarget.linkedColumns.map((c) => c.colHeader).join(" + ");
        activeTarget.label = `${baseLabel} 🔗 + ${linkedNames}`;
        mon.lastResult = `🔗 Coluna "${colHeaderToLink}" concatenada como identificador do alerta!`;

        ReloaderCapt.safeStorageSet({ monitors }, () => {
          renderBannerAccumulatedChips();
          syncOverlaysFromStorage();
          hooks.onTargetsChanged?.(mon);
        });
      });
    }

    function renderBannerTableScopeOptions(meta) {
      const scopeRow = document.getElementById("arp-banner-table-scope");
      if (!scopeRow) return;

      if (!meta?.tableInfo?.isTable) {
        scopeRow.style.display = "none";
        return;
      }

      const tInfo = meta.tableInfo;
      const expectedValue = tInfo.sampleCellValue || meta.text || "Disponível";
      const safeColHeader = ReloaderCapt.escapeHtml(tInfo.colHeader);
      const safeExpectedValue = ReloaderCapt.escapeHtml(expectedValue);

      const otherColumnsHtml = (tInfo.allHeaders || [])
        .filter((h) => h.colIndex !== tInfo.colIndex && h.colHeader.length > 1)
        .slice(0, 6)
        .map((h) => {
          const safeHeader = ReloaderCapt.escapeHtml(h.colHeader);
          return `<button type="button" data-link-col="${Number(h.colIndex)}" data-link-name="${safeHeader}" style="background:#172033; color:#38bdf8; border:1px solid #3b82f6; border-radius:6px; padding:2px 7px; font-size:10.5px; cursor:pointer; font-weight:600;" title="Concatenar coluna '${safeHeader}' ao alerta">🔗 + ${safeHeader}</button>`;
        })
        .join("");

      scopeRow.style.display = "flex";
      scopeRow.innerHTML = `
        <span style="font-size:11px; color:#fde047; font-weight:700;">📊 Tabela:</span>
        <button type="button" data-tbl-scope="column_not_equals" style="background:#065f46; color:#34d399; border:1px solid #10b981; border-radius:6px; padding:2px 8px; font-size:11px; cursor:pointer; font-weight:700;">
          ↕️ Vigiar COLUNA "${safeColHeader}" (!= ${safeExpectedValue})
        </button>
        <button type="button" data-tbl-scope="column_diff" style="background:#1e3a8a; color:#93c5fd; border:1px solid #3b82f6; border-radius:6px; padding:2px 8px; font-size:11px; cursor:pointer; font-weight:700;">
          ✨ Diff na Tabela
        </button>
        ${otherColumnsHtml}
      `;

      scopeRow.querySelectorAll("[data-tbl-scope]").forEach((btnEl) => {
        btnEl.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const mode = btnEl.getAttribute("data-tbl-scope");
          const isDiff = mode === "column_diff";
          const targetSelector = isDiff ? tInfo.tableSelector : tInfo.columnSelector;
          const matchedNodes = ReloaderCaptRules.resolveTargetElementsList(
            document,
            targetSelector
          );

          const tableSnap = isDiff
            ? ReloaderCaptCapture.extractTableSnapshot(matchedNodes)
            : null;

          hooks.onAccumulateTarget(
            {
              id: Date.now().toString(),
              label: isDiff
                ? `[Tabela Diff] ${tInfo.colHeader}`
                : `[Coluna ${tInfo.colHeader}] != ${expectedValue}`,
              keyword: isDiff ? "" : expectedValue,
              selector: targetSelector,
              isMultiMatch: true,
              capturedColor: tInfo.sampleCellColor?.raw || meta.capturedColor,
              capturedColorName: tInfo.sampleCellColor?.name || meta.capturedColorName,
              tagSignature: meta.tagSignature,
              baselineTable: tableSnap,
              snapshotKey: meta.snapshotKey || "",
              capturedAt: new Date().toLocaleTimeString(),
              condition: isDiff ? "table_change" : "not_equals"
            },
            !isDiff,
            () => {
              renderBannerAccumulatedChips();
              syncOverlaysFromStorage();
            }
          );
        });
      });

      scopeRow.querySelectorAll("[data-link-col]").forEach((linkBtn) => {
        linkBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const cIdx = Number(linkBtn.getAttribute("data-link-col"));
          const cName = linkBtn.getAttribute("data-link-name");
          linkBtn.style.background = "#065f46";
          linkBtn.style.color = "#34d399";
          linkColumnToLatestTableTarget(tInfo, cIdx, cName);
        });
      });
    }

    function updateModeButtonsUI() {
      const incBtn = document.getElementById("arp-picker-include-btn");
      const exBtn = document.getElementById("arp-picker-exclude-btn");
      if (incBtn) {
        incBtn.style.background = !isExcludeMode ? "#065f46" : "#1e293b";
        incBtn.style.borderColor = !isExcludeMode ? "#10b981" : "#475569";
      }
      if (exBtn) {
        exBtn.style.background = isExcludeMode ? "#991b1b" : "#1e293b";
        exBtn.style.borderColor = isExcludeMode ? "#ef4444" : "#475569";
      }
      updateHoverBoxVisual();
    }

    function onPickerBlockEvent(e) {
      const deepTarget = ReloaderCaptCapture.getDeepTargetFromEvent(e);
      if (!isPickingElement || isExtensionElement(deepTarget)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }

    function onPickerMouseMove(e) {
      if (!isPickingElement) return;
      const target = ReloaderCaptCapture.getDeepTargetFromEvent(e);
      if (
        !target ||
        isExtensionElement(target) ||
        target === document.body ||
        target === document.documentElement
      ) {
        return;
      }
      if (hoveredElement === target) return;
      hoveredElement = target;
      navChildStack = [];
      updateHoverPreviewAndBox(hoveredElement, e.ctrlKey);
    }

    function onPickerClick(e) {
      const deepTarget = ReloaderCaptCapture.getDeepTargetFromEvent(e);
      if (!isPickingElement || isExtensionElement(deepTarget)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const rawTarget = hoveredElement || deepTarget;
      const selectedText = (window.getSelection?.().toString() || "").trim();
      const meta = extractElementMetadata(rawTarget);

      if (isExcludeMode) {
        hooks.onAddExcludeSelector?.(meta.cssSelector, () => {
          renderBannerAccumulatedChips();
          syncOverlaysFromStorage();
        });
        return;
      }

      if ((e.ctrlKey || e.metaKey) && meta.tableInfo?.isTable) {
        linkColumnToLatestTableTarget(
          meta.tableInfo,
          meta.tableInfo.colIndex,
          meta.tableInfo.colHeader
        );
        return;
      }

      lastClickedMeta = meta;
      renderBannerTableScopeOptions(meta);

      if (meta.tableInfo?.isTable && meta.tableInfo.isHeaderCell) {
        const tInfo = meta.tableInfo;
        const expectedVal = tInfo.sampleCellValue || "Disponível";
        const sampleColor = tInfo.sampleCellColor || {
          raw: meta.capturedColor,
          name: meta.capturedColorName
        };

        const colCells = ReloaderCaptRules.resolveTargetElementsList(
          document,
          tInfo.columnSelector
        );
        const thumbTarget = colCells[0] || rawTarget;
        ReloaderCaptUI.captureElementThumbnail(thumbTarget, (snapshotKey) => {
          meta.snapshotKey = snapshotKey || "";
          hooks.onAccumulateTarget(
            {
              id: Date.now().toString() + Math.random().toString(36).slice(2, 5),
              label: `[Coluna ${tInfo.colHeader}] != ${expectedVal}`,
              keyword: expectedVal,
              selector: tInfo.columnSelector,
              isMultiMatch: true,
              capturedColor: sampleColor.raw,
              capturedColorName: sampleColor.name,
              tagSignature: meta.tagSignature,
              snapshotKey: snapshotKey || "",
              capturedAt: new Date().toLocaleTimeString(),
              condition: "not_equals"
            },
            true,
            () => {
              renderBannerAccumulatedChips();
              syncOverlaysFromStorage();
            }
          );
        });
        return;
      }

      const richLabel = selectedText
        ? `${selectedText.slice(0, 28)} • ${meta.capturedColorName}`
        : buildRichMonitorDescription(meta);

      const chosenKeyword =
        selectedText || meta.fileExt || meta.text || meta.widgetInfo?.neighborText || "";

      ReloaderCaptUI.captureElementThumbnail(rawTarget, (snapshotKey) => {
        meta.snapshotKey = snapshotKey || "";
        hooks.onAccumulateTarget(
          {
            id: Date.now().toString() + Math.random().toString(36).slice(2, 5),
            label: richLabel,
            keyword: chosenKeyword,
            selector: meta.cssSelector,
            xpath: meta.xpath,
            href: meta.href,
            capturedTag: meta.tagName,
            capturedColor: meta.capturedColor,
            capturedColorName: meta.capturedColorName,
            tagSignature: meta.tagSignature,
            widgetSignature: meta.widgetInfo?.signalSignature || "",
            baselineText: meta.baselineText,
            cardsCount: meta.cardsCount,
            cardsSignature: meta.cardsSignature,
            snapshotKey: snapshotKey || "",
            capturedAt: new Date().toLocaleTimeString(),
            condition: hooks.getCurrentCondition?.() || "any_change"
          },
          false,
          () => {
            renderBannerAccumulatedChips();
            syncOverlaysFromStorage();
          }
        );
      });
    }

    function onPickerKeyDown(e) {
      if (!isPickingElement) return;
      const activeTag = document.activeElement?.tagName;
      if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;

      if (e.key === "Escape") {
        e.preventDefault();
        stop();
        hooks.onClosed?.();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        stepHoverToParent();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        stepHoverToChild();
      } else if (e.key === "e" || e.key === "E") {
        e.preventDefault();
        isExcludeMode = !isExcludeMode;
        updateModeButtonsUI();
      }
    }

    function start() {
      stop();
      isPickingElement = true;
      isExcludeMode = false;
      navChildStack = [];
      document.getElementById("arp-floating-menu")?.remove();

      ensureOverlayLayer();

      const banner = document.createElement("div");
      banner.id = "arp-picker-banner";
      banner.style.cssText =
        "position:fixed !important; top:12px !important; left:50% !important; transform:translateX(-50%) !important; background:#0f172a !important; color:#f8fafc !important; padding:10px 14px !important; border-radius:14px !important; border:2px solid #38bdf8 !important; box-shadow:0 12px 32px rgba(0,0,0,0.78) !important; z-index:2147483647 !important; font-family:'Segoe UI',system-ui,sans-serif !important; font-size:12px !important; display:flex !important; flex-direction:column !important; gap:7px !important; min-width:620px !important; max-width:96vw !important;";

      banner.innerHTML = `
        <div style="display:flex; align-items:center; gap:6px; justify-content:space-between;">
          <button id="arp-picker-include-btn" type="button" title="Modo Incluir: clique nas células que deseja monitorar" style="background:#065f46 !important; color:#ecfdf5 !important; border:1px solid #10b981 !important; padding:4px 8px !important; border-radius:6px !important; cursor:pointer !important; font-weight:700 !important; white-space:nowrap !important;">✅ Incluir</button>
          <button id="arp-picker-exclude-btn" type="button" title="Modo Excluir (Tecla E): clique em sub-elementos/links para ignorar (vermelho)" style="background:#1e293b !important; color:#fecaca !important; border:1px solid #475569 !important; padding:4px 8px !important; border-radius:6px !important; cursor:pointer !important; font-weight:700 !important; white-space:nowrap !important;">🚫 Excluir</button>
          <code id="arp-picker-preview" style="flex:1; background:#1e293b !important; color:#38bdf8 !important; padding:4px 8px !important; border-radius:6px !important; font-size:11.5px !important; overflow:hidden !important; text-overflow:ellipsis !important; white-space:nowrap !important;">Passe o mouse sobre uma célula ou coluna...</code>
          <input id="arp-picker-manual-input" type="text" placeholder="Valor / 03:00..." style="width:110px; background:#090d16; color:#fff; border:1px solid #475569; border-radius:6px; padding:4px 7px; font-size:11.5px; outline:none;" />
          <button id="arp-picker-plus-btn" type="button" title="Acrescentar valor manual" style="background:linear-gradient(145deg,#475569,#334155) !important; color:#fff !important; border:1px solid #94a3b8 !important; padding:4px 9px !important; border-radius:6px !important; cursor:pointer !important; font-weight:700 !important;">➕</button>
          <button id="arp-picker-cancel" type="button" title="Concluir captura (ESC)" style="background:#10b981 !important; color:#fff !important; border:none !important; padding:4px 10px !important; border-radius:6px !important; cursor:pointer !important; font-weight:700 !important; white-space:nowrap !important;">✓ Concluir</button>
        </div>
        <div id="arp-banner-table-scope" style="display:none; flex-wrap:wrap; gap:5px; align-items:center; padding-top:4px; border-top:1px solid #1e293b;"></div>
        <div id="arp-banner-chips" style="display:flex; flex-wrap:wrap; gap:5px; align-items:center; min-height:22px; padding-top:4px; border-top:1px solid #1e293b;"></div>
      `;
      document.documentElement.appendChild(banner);
      renderBannerAccumulatedChips();
      syncOverlaysFromStorage();

      document.getElementById("arp-picker-include-btn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        isExcludeMode = false;
        updateModeButtonsUI();
      });

      document.getElementById("arp-picker-exclude-btn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        isExcludeMode = true;
        updateModeButtonsUI();
      });

      document.getElementById("arp-picker-plus-btn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        const inputEl = document.getElementById("arp-picker-manual-input");
        const val = inputEl?.value.trim();
        if (val) {
          hooks.onAccumulateTarget(
            {
              id: Date.now().toString(),
              label: val,
              keyword: val,
              selector: lastClickedMeta?.cssSelector || "",
              capturedColor: lastClickedMeta?.capturedColor || "",
              capturedColorName: lastClickedMeta?.capturedColorName || "",
              tagSignature: lastClickedMeta?.tagSignature || "",
              widgetSignature: lastClickedMeta?.widgetInfo?.signalSignature || "",
              baselineText: lastClickedMeta?.baselineText || "",
              snapshotKey: lastClickedMeta?.snapshotKey || "",
              capturedAt: new Date().toLocaleTimeString(),
              condition: hooks.getCurrentCondition?.() || "not_equals"
            },
            false,
            () => {
              renderBannerAccumulatedChips();
              syncOverlaysFromStorage();
            }
          );
          if (inputEl) inputEl.value = "";
        }
      });

      document.getElementById("arp-picker-manual-input")?.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          document.getElementById("arp-picker-plus-btn")?.click();
        }
      });

      document.getElementById("arp-picker-cancel")?.addEventListener("click", (e) => {
        e.stopPropagation();
        stop();
        hooks.onClosed?.();
      });

      window.addEventListener("mousemove", onPickerMouseMove, true);
      window.addEventListener("pointerdown", onPickerBlockEvent, true);
      window.addEventListener("mousedown", onPickerBlockEvent, true);
      window.addEventListener("click", onPickerClick, true);
      window.addEventListener("keydown", onPickerKeyDown, true);
      window.addEventListener("scroll", scheduleReposition, true);
      window.addEventListener("resize", scheduleReposition, true);
    }

    function stop() {
      isPickingElement = false;
      isExcludeMode = false;
      hoveredElement = null;
      navChildStack = [];
      activeVisualItems = [];
      if (rafRepositionId) {
        window.cancelAnimationFrame(rafRepositionId);
        rafRepositionId = 0;
      }
      document.getElementById("arp-picker-banner")?.remove();
      document.getElementById("arp-distill-overlay-layer")?.remove();
      overlayLayer = null;
      hoverBox = null;
      selectedBoxesContainer = null;

      window.removeEventListener("mousemove", onPickerMouseMove, true);
      window.removeEventListener("pointerdown", onPickerBlockEvent, true);
      window.removeEventListener("mousedown", onPickerBlockEvent, true);
      window.removeEventListener("click", onPickerClick, true);
      window.removeEventListener("keydown", onPickerKeyDown, true);
      window.removeEventListener("scroll", scheduleReposition, true);
      window.removeEventListener("resize", scheduleReposition, true);
    }

    return Object.freeze({
      start,
      stop,
      renderBannerAccumulatedChips,
      syncOverlaysFromStorage
    });
  }

  globalScope.ReloaderCaptPicker = Object.freeze({ createPickerController });
})(typeof globalThis !== "undefined" ? globalThis : window);
