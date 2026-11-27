(function (globalScope) {
  "use strict";

  const CONDITION_LABELS = Object.freeze({
    any_change: "✨ Qualquer Alteração (Diff)",
    table_change: "📊 Mudança em Tabela (Diff)",
    not_equals: "🔄 Diferente de (!=)",
    greater_than: "📈 Maior que (>)",
    less_than: "📉 Menor que (<)",
    regex_match: "🧩 Expressão Regular (Regex)",
    tag_attr_change: "🧬 Alteração de atributos",
    widget_signal: "🎛️ Alteração de sinal",
    color_or_word: "🎨+🔍 Cor Mudar OU Palavra",
    color_and_word: "🎨+🔍 Cor Mudar E Palavra",
    color_change: "🎨 Apenas Mudança de Cor",
    found: "🔍 Palavra / Valor encontrado",
    lost: "🚫 Palavra / Valor sumiu",
    cards_change: "🗂️ Alteração de Card"
  });

  function normalizeCondition(condition) {
    return CONDITION_LABELS[condition] ? condition : "not_equals";
  }

  function formatConditionLabel(condition) {
    return CONDITION_LABELS[normalizeCondition(condition)];
  }

  function normalizeText(value) {
    return String(value ?? "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isTransparent(c) {
    return (
      !c ||
      c === "transparent" ||
      c === "rgba(0, 0, 0, 0)" ||
      c === "rgb(0, 0, 0, 0)"
    );
  }

  function classifyRgbColorName(rgbStr) {
    const m = String(rgbStr || "").match(/(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
    if (!m) return rgbStr || "Padrão";
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (r > 180 && g < 100 && b < 100) return "Vermelho";
    if (g > 130 && r < 130 && b < 145) return "Verde";
    if (r > 185 && g > 125 && b < 95) return "Amarelo/Laranja";
    if (b > 155 && r < 120) return "Azul";
    if (r > 210 && g > 210 && b > 210) return "Branco";
    if (r < 48 && g < 48 && b < 58) return "Preto/Escuro";
    return "Cinza/Neutro";
  }

  function isVibrantSignalColor(colorName) {
    return ["Verde", "Vermelho", "Amarelo/Laranja", "Azul"].includes(colorName);
  }

  function isDetachedDocument(docRoot) {
    if (typeof document === "undefined") return true;
    return !docRoot || docRoot !== document;
  }

  /**
   * Extrai a cor visual de um elemento de forma segura.
   * Corrige o bug crítico do Modo Stealth (DOMParser), onde getComputedStyle
   * em nós desconectados retorna strings vazias.
   */
  function extractVisualColor(el, colorCache = null) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return { raw: "rgb(0,0,0)", name: "N/A", reliable: false };
    }
    if (colorCache?.has(el)) {
      return colorCache.get(el);
    }

    const isLive =
      typeof document !== "undefined" &&
      (el.isConnected === true || (el.ownerDocument === document && document.contains(el)));
    if (!isLive) {
      // Em documentos desconectados (Stealth fetch), lê cor inline se houver, mas marca reliable=false
      const inlineBg = el.style?.backgroundColor || el.style?.color || "";
      const result = inlineBg
        ? { raw: inlineBg, name: classifyRgbColorName(inlineBg), reliable: false }
        : { raw: "rgb(148,163,184)", name: "Indisponível (Stealth)", reliable: false };
      colorCache?.set(el, result);
      return result;
    }

    const signalCandidates = [
      el,
      ...Array.from(
        el.querySelectorAll?.(
          "span.tag, [class*='tag'], [class*='dot'], [class*='badge'], [class*='signal'], [class*='status'], circle, path, svg, span, i"
        ) || []
      ).slice(0, 6)
    ];

    for (const node of signalCandidates) {
      const st = window.getComputedStyle(node);
      const afterSt = window.getComputedStyle(node, "::after");
      const beforeSt = window.getComputedStyle(node, "::before");

      const candidateColors = [
        st.backgroundColor,
        st.fill,
        st.stroke,
        st.color,
        st.borderTopColor,
        afterSt?.backgroundColor,
        beforeSt?.backgroundColor
      ];

      for (const c of candidateColors) {
        if (!isTransparent(c) && c && c.startsWith("rgb")) {
          const cName = classifyRgbColorName(c);
          if (isVibrantSignalColor(cName)) {
            const found = { raw: c, name: cName, reliable: true };
            colorCache?.set(el, found);
            return found;
          }
        }
      }
    }

    const badgeNode = el.querySelector?.(
      "span.tag, [class*='tag'], [class*='badge'], [class*='label']"
    );
    if (badgeNode) {
      const bStyle = window.getComputedStyle(badgeNode);
      if (!isTransparent(bStyle.backgroundColor)) {
        const found = {
          raw: bStyle.backgroundColor,
          name: classifyRgbColorName(bStyle.backgroundColor),
          reliable: true
        };
        colorCache?.set(el, found);
        return found;
      }
    }

    let cur = el;
    let bg = "";
    for (
      let i = 0;
      i < 3 && cur && cur !== document.body && cur.tagName !== "TABLE" && cur.tagName !== "TR";
      i += 1
    ) {
      const st = window.getComputedStyle(cur);
      if (!isTransparent(st.backgroundColor)) {
        bg = st.backgroundColor;
        break;
      }
      cur = cur.parentElement;
    }

    const own = window.getComputedStyle(el);
    const raw =
      bg ||
      (!isTransparent(own.borderTopColor) ? own.borderTopColor : "") ||
      own.color ||
      "rgb(148,163,184)";
    const result = { raw, name: classifyRgbColorName(raw), reliable: true };
    colorCache?.set(el, result);
    return result;
  }

  /**
   * Extrai texto de um elemento respeitando seletores de exclusão estilo Distill
   * (sem modificar o DOM original e sem forçar reflow com innerText).
   */
  function extractElementText(el, excludeSelector = "") {
    if (!el) return "";
    const trimmedExclude = String(excludeSelector || "").trim();

    if (!trimmedExclude) {
      return String(el.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
    }

    try {
      const clone = el.cloneNode(true);
      const excludeParts = trimmedExclude
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const part of excludeParts) {
        const localSelector = part.includes(">>>")
          ? part.split(">>>").pop().trim()
          : part;
        if (!localSelector) continue;
        try {
          clone.querySelectorAll?.(localSelector).forEach((node) => node.remove());
        } catch {
          // Ignora seletor parcial inválido
        }
      }
      clone
        .querySelectorAll?.("#arp-floating-btn, #arp-floating-menu, #arp-picker-banner, #arp-distill-overlay-layer, script, style, noscript")
        .forEach((node) => node.remove());
      return String(clone.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
    } catch {
      return String(el.textContent || "")
        .replace(/\s+/g, " ")
        .trim();
    }
  }

  function extractTagAttributesSignature(el, colorCache = null) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return "";
    const attrs = Array.from(el.attributes || [])
      .filter((a) => !a.name.startsWith("data-arp") && a.name !== "style")
      .map((a) => `${a.name}="${a.value}"`)
      .sort()
      .join("|");
    const color = extractVisualColor(el, colorCache);
    const text = extractElementText(el).slice(0, 200);
    return `${el.tagName}|${attrs}|${color.reliable ? color.raw : ""}|${text}`;
  }

  function extractWidgetSignalInfo(el, colorCache = null) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) {
      return { widgetName: "", neighborText: "", signalSignature: "", hasSignalBadge: false };
    }

    const widgetRoot =
      el.closest?.("button, a, [class*='fab'], [class*='badge'], [class*='status-']") || el;

    const candidateId = ReloaderCaptCapture.isCleanSemanticId(widgetRoot.id)
      ? widgetRoot.id
      : ReloaderCaptCapture.isCleanSemanticId(el.id)
        ? el.id
        : "";

    const ariaOrTitle =
      widgetRoot.getAttribute?.("aria-label") ||
      widgetRoot.getAttribute?.("title") ||
      el.getAttribute?.("aria-label") ||
      el.getAttribute?.("title") ||
      "";

    let neighborText = extractElementText(widgetRoot);
    if (
      !neighborText &&
      widgetRoot.parentElement &&
      !["TR", "TBODY", "TABLE"].includes(widgetRoot.parentElement.tagName)
    ) {
      neighborText = extractElementText(widgetRoot.parentElement).slice(0, 30);
    }

    const isLive =
      typeof document !== "undefined" &&
      (widgetRoot.isConnected === true ||
        (widgetRoot.ownerDocument === document && document.contains(widgetRoot)));
    const afterSt = isLive ? window.getComputedStyle(widgetRoot, "::after") : null;
    const beforeSt = isLive ? window.getComputedStyle(widgetRoot, "::before") : null;
    const hasPseudoSignal = Boolean(
      (afterSt && afterSt.content !== "none" && afterSt.content !== '""') ||
        (beforeSt && beforeSt.content !== "none" && beforeSt.content !== '""')
    );

    const badgeChildren = widgetRoot.querySelectorAll?.(
      "[class*='badge'], [class*='dot'], [class*='signal'], circle, sup"
    ) || [];
    const hasSignalBadge = hasPseudoSignal || badgeChildren.length > 0;

    const colorInfo = extractVisualColor(widgetRoot, colorCache);
    const childCount = widgetRoot.querySelectorAll?.("*").length || 0;
    const classesStr = Array.from(widgetRoot.classList || [])
      .filter((c) => !c.startsWith("arp-"))
      .join(".");

    const signalSignature = [
      colorInfo.reliable ? colorInfo.raw : "",
      childCount,
      badgeChildren.length,
      classesStr,
      neighborText.slice(0, 26),
      afterSt?.backgroundColor || "",
      extractTagAttributesSignature(widgetRoot, colorCache)
    ].join("|");

    let widgetName = "";
    if (candidateId) widgetName = `#${candidateId}`;
    else if (ariaOrTitle) widgetName = ariaOrTitle.slice(0, 24);
    else if (classesStr) widgetName = `.${classesStr.split(".")[0]}`;
    else widgetName = `<${widgetRoot.tagName.toLowerCase()}>`;

    return {
      widgetName,
      neighborText: neighborText.slice(0, 26),
      signalSignature,
      hasSignalBadge
    };
  }

  /**
   * Detecta bloqueios WAF / Captcha / 429 / 503 sem forçar layout reflow com innerText.
   */
  function detectCaptchaOrBlock(docRoot, httpStatus = null) {
    if (httpStatus === 429) return "HTTP 429 (Too Many Requests)";
    if (httpStatus === 503) return "HTTP 503 (Serviço temporariamente indisponível)";

    if (!docRoot) return null;
    const challengeSelectors = [
      "#challenge-running",
      "#cf-challenge-running",
      "#challenge-form",
      ".cf-turnstile",
      "iframe[src*='challenges.cloudflare.com']",
      "iframe[src*='recaptcha/api2/anchor']",
      "iframe[src*='hcaptcha.com']"
    ];
    for (const sel of challengeSelectors) {
      try {
        if (docRoot.querySelector?.(sel)) {
          return "Desafio Captcha / Anti-bot";
        }
      } catch {
        // Ignorado
      }
    }

    const title = String(docRoot.title || "").toLowerCase();
    if (
      title.includes("just a moment") ||
      title.includes("attention required") ||
      title.includes("too many requests") ||
      title.includes("429")
    ) {
      return `Bloqueio detectado (${docRoot.title.slice(0, 40)})`;
    }

    // Usa textContent (sem layout reflow) limitado aos primeiros 1500 caracteres
    const bodySnippet = String(docRoot.body?.textContent || "")
      .slice(0, 1500)
      .toLowerCase();
    if (
      bodySnippet.includes("too many requests") ||
      bodySnippet.includes("error 429") ||
      bodySnippet.includes("verify you are human") ||
      bodySnippet.includes("checking your browser before accessing")
    ) {
      return "Captcha / Rate limit (429)";
    }

    return null;
  }

  function resolveTargetElementsList(docRoot, selectorOrXpath) {
    if (!docRoot) return [];
    if (!selectorOrXpath) return [docRoot.body].filter(Boolean);
    const trimmed = selectorOrXpath.trim();
    if (trimmed.startsWith("/")) {
      try {
        const node = docRoot.evaluate(
          trimmed,
          docRoot,
          null,
          XPathResult.FIRST_ORDERED_NODE_TYPE,
          null
        ).singleNodeValue;
        return node ? [node] : [];
      } catch {
        return [];
      }
    }
    try {
      return ReloaderCaptCapture.querySelectorAllDeep(docRoot, trimmed).filter(
        (el) => !el.closest?.("thead")
      );
    } catch {
      return [];
    }
  }

  function isCardChange(rule, liveSnapshot) {
    return Boolean(rule?.cardsSignature && liveSnapshot.signature !== rule.cardsSignature);
  }

  /**
   * Compara snapshot anterior e atual de uma tabela/coluna para gerar diffs reais por linha/célula.
   */
  function diffTableSnapshots(previousSnap, currentSnap) {
    const changes = [];
    const prevRows = Array.isArray(previousSnap?.rows) ? previousSnap.rows : [];
    const currRows = Array.isArray(currentSnap?.rows) ? currentSnap.rows : [];

    const prevMap = new Map(prevRows.map((r) => [r.key, r.joined]));
    const currMap = new Map(currRows.map((r) => [r.key, r.joined]));

    for (const row of currRows) {
      if (!prevMap.has(row.key)) {
        changes.push({
          type: "added",
          rowIndex: row.rowIndex,
          before: "",
          after: row.joined,
          summary: `+ Nova linha #${row.rowIndex}: "${row.joined.slice(0, 80)}"`
        });
      } else {
        const oldVal = prevMap.get(row.key);
        if (oldVal !== row.joined) {
          const textDiff = ReloaderCapt.computeTextDiff(oldVal, row.joined);
          changes.push({
            type: "changed",
            rowIndex: row.rowIndex,
            before: oldVal,
            after: row.joined,
            summary: `Linha #${row.rowIndex}: ${textDiff.summary}`
          });
        }
      }
    }

    for (const row of prevRows) {
      if (!currMap.has(row.key)) {
        changes.push({
          type: "removed",
          rowIndex: row.rowIndex,
          before: row.joined,
          after: "",
          summary: `- Linha #${row.rowIndex} removida: "${row.joined.slice(0, 80)}"`
        });
      }
    }

    return changes;
  }

  /**
   * Avalia uma única regra contra o documento (live ou Stealth DOMParser).
   * Retorna { matches: Array, baselinePatch: Object|null }
   */
  function inspectSingleRule(
    docRoot,
    rule,
    globalCondition,
    savedKeywords = [],
    fallbackExcludeSelector = "",
    colorCache = new Map()
  ) {
    const cond = rule.condition || globalCondition || "not_equals";
    const excludeSelector = rule.excludeSelector || fallbackExcludeSelector || "";
    const elementsList = resolveTargetElementsList(docRoot, rule.selector);
    const matches = [];
    let baselinePatch = null;

    if (elementsList.length === 0) {
      if (cond === "lost") {
        matches.push({
          el: docRoot.body,
          cellText: "Sumiu",
          rowAgent: "",
          colorInfo: { raw: "#ef4444", name: "Vermelho", reliable: true },
          selector: rule.selector,
          slideTitle: `🚫 Sumiu: ${rule.label || rule.selector}`,
          msg: `Alvo "${rule.label || rule.selector}" sumiu da página!`
        });
      }
      return { matches, baselinePatch };
    }

    const rawKeyword = String(rule.keyword || "").trim();
    const baseColor = rule.capturedColor || "";
    const baseName = rule.capturedColorName || "Original";
    const detached = isDetachedDocument(docRoot);

    // 1. QUALQUER ALTERAÇÃO COM DIFF (Estilo Distill Web Monitor)
    if (cond === "any_change") {
      const combinedCurrentText = elementsList
        .map((el) => extractElementText(el, excludeSelector))
        .filter(Boolean)
        .join(" | ")
        .slice(0, 4000);

      if (!rule.baselineText) {
        baselinePatch = { baselineText: combinedCurrentText };
        return { matches, baselinePatch };
      }

      const diff = ReloaderCapt.computeTextDiff(rule.baselineText, combinedCurrentText);
      if (diff.changed) {
        const primaryEl = elementsList[0];
        const cellColor = extractVisualColor(primaryEl, colorCache);
        const rowAgent = ReloaderCaptCapture.getRowContextInfo(primaryEl, rule);
        const agentLabel = rowAgent ? ` — ${rowAgent}` : "";

        baselinePatch = { baselineText: combinedCurrentText };
        matches.push({
          el: primaryEl,
          cellText: diff.after.slice(0, 80) || "Alterado",
          rowAgent,
          colorInfo: cellColor,
          selector: rule.selector || ReloaderCaptCapture.generateCssSelector(primaryEl),
          diff,
          slideTitle: `✨ Alterado${agentLabel}: ${diff.summary.slice(0, 46)}`,
          msg: `✨ Alteração detectada${agentLabel}: ${diff.summary}`
        });
      }
      return { matches, baselinePatch };
    }

    // 2. MUDANÇA REAL EM TABELA (Snapshot estruturado + Diff célula-a-célula)
    if (cond === "table_change") {
      const liveSnap = ReloaderCaptCapture.extractTableSnapshot(elementsList);
      if (!rule.baselineTable || !Array.isArray(rule.baselineTable.rows)) {
        baselinePatch = {
          baselineTable: {
            rowCount: liveSnap.rowCount,
            rows: liveSnap.rows.slice(0, 80),
            signature: liveSnap.signature
          }
        };
        return { matches, baselinePatch };
      }

      const tableDiffs = diffTableSnapshots(rule.baselineTable, liveSnap);
      if (tableDiffs.length > 0) {
        baselinePatch = {
          baselineTable: {
            rowCount: liveSnap.rowCount,
            rows: liveSnap.rows.slice(0, 80),
            signature: liveSnap.signature
          }
        };

        tableDiffs.slice(0, 12).forEach((entry) => {
          const targetEl = elementsList[entry.rowIndex - 1] || elementsList[0];
          const cellColor = extractVisualColor(targetEl, colorCache);
          const rowAgent = ReloaderCaptCapture.getRowContextInfo(targetEl, rule);
          matches.push({
            el: targetEl,
            cellText: entry.after.slice(0, 60) || "Linha alterada",
            rowAgent,
            colorInfo: cellColor,
            selector: ReloaderCaptCapture.generateCssSelector(targetEl),
            diff: { before: entry.before, after: entry.after, summary: entry.summary },
            slideTitle: `📊 ${entry.summary.slice(0, 52)}`,
            msg: `📊 Tabela alterada — ${entry.summary}`
          });
        });
      }
      return { matches, baselinePatch };
    }

    // 3. EXPRESSÃO REGULAR (Regex com proteção ReDoS)
    if (cond === "regex_match") {
      if (!rawKeyword) return { matches, baselinePatch };
      const regex = compileSafeRegex(rawKeyword, "i");
      if (!regex) return { matches, baselinePatch };

      for (const el of elementsList) {
        const cellText = extractElementText(el, excludeSelector).slice(0, MAX_REGEX_INPUT_LEN);
        const match = cellText.match(regex);
        if (match) {
          const cellColor = extractVisualColor(el, colorCache);
          const rowAgent = ReloaderCaptCapture.getRowContextInfo(el, rule);
          const agentLabel = rowAgent ? ` — ${rowAgent}` : "";
          matches.push({
            el,
            cellText: match[0].slice(0, 60),
            rowAgent,
            colorInfo: cellColor,
            selector: ReloaderCaptCapture.generateCssSelector(el),
            slideTitle: `🧩 Regex "${match[0].slice(0, 32)}"${agentLabel}`,
            msg: `🧩 Padrão /${rawKeyword}/ encontrou "${match[0].slice(0, 60)}"${agentLabel}!`
          });
        }
      }
      return { matches, baselinePatch };
    }

    // 4. DIFERENTE DE (!=)
    if (cond === "not_equals") {
      const targetLower = normalizeText(rawKeyword);
      for (const el of elementsList) {
        const cellText = extractElementText(el, excludeSelector);
        const normalizedCellText = normalizeText(cellText);
        const cellColor = extractVisualColor(el, colorCache);
        if (!normalizedCellText && !baseColor) continue;

        const isDifferentText =
          Boolean(targetLower) &&
          Boolean(normalizedCellText) &&
          !normalizedCellText.includes(targetLower);
        const isDifferentColor =
          !targetLower &&
          !detached &&
          cellColor.reliable &&
          Boolean(baseColor) &&
          cellColor.raw !== baseColor;

        if (isDifferentText || isDifferentColor) {
          const rowAgent = ReloaderCaptCapture.getRowContextInfo(el, rule);
          const agentLabel = rowAgent ? ` — ${rowAgent}` : "";
          matches.push({
            el,
            cellText: cellText || cellColor.name,
            rowAgent,
            colorInfo: cellColor,
            selector: ReloaderCaptCapture.generateCssSelector(el),
            diff: {
              before: rawKeyword || baseName,
              after: cellText || cellColor.name,
              summary: `"${rawKeyword || baseName}" → "${cellText || cellColor.name}"`
            },
            slideTitle: `🚨 ${cellText || cellColor.name}${agentLabel}`,
            msg: `🔄 Status diferente de "${rawKeyword || baseName}": "${cellText || cellColor.name}"${agentLabel}!`
          });
        }
      }
      return { matches, baselinePatch };
    }

    // 5. MAIOR QUE (>) / MENOR QUE (<) — com parser PT-BR / US / Tempo corrigido
    if (cond === "greater_than" || cond === "less_than") {
      const limitVal = ReloaderCapt.parseComparableNumberOrTime(rawKeyword);
      if (limitVal === null) return { matches, baselinePatch };

      for (const el of elementsList) {
        const cellText = extractElementText(el, excludeSelector);
        const currentVal = ReloaderCapt.parseComparableNumberOrTime(cellText);
        if (currentVal === null) continue;

        const isGreater = cond === "greater_than" && currentVal > limitVal;
        const isLess = cond === "less_than" && currentVal < limitVal;

        if (isGreater || isLess) {
          const opSymbol = cond === "greater_than" ? ">" : "<";
          const rowAgent = ReloaderCaptCapture.getRowContextInfo(el, rule);
          const agentLabel = rowAgent ? ` — ${rowAgent}` : "";
          const cellColor = extractVisualColor(el, colorCache);
          matches.push({
            el,
            cellText,
            rowAgent,
            colorInfo: cellColor,
            selector: ReloaderCaptCapture.generateCssSelector(el),
            diff: {
              before: `${opSymbol} ${rawKeyword}`,
              after: cellText,
              summary: `${cellText} (${opSymbol} ${rawKeyword})`
            },
            slideTitle: `📊 ${cellText} (${opSymbol} ${rawKeyword})${agentLabel}`,
            msg: `📊 Valor "${cellText}" é ${opSymbol} "${rawKeyword}"${agentLabel}!`
          });
        }
      }
      return { matches, baselinePatch };
    }

    // 6. ALTERAÇÃO DE ATRIBUTOS DA TAG (com auto-baseline)
    if (cond === "tag_attr_change") {
      const primaryEl = elementsList[0];
      if (!rule.tagSignature && primaryEl) {
        baselinePatch = { tagSignature: extractTagAttributesSignature(primaryEl, colorCache) };
        return { matches, baselinePatch };
      }

      for (const el of elementsList) {
        const liveSig = extractTagAttributesSignature(el, colorCache);
        if (rule.tagSignature && liveSig !== rule.tagSignature) {
          const liveColor = extractVisualColor(el, colorCache);
          const liveText = extractElementText(el, excludeSelector).slice(0, 40);
          const rowAgent = ReloaderCaptCapture.getRowContextInfo(el, rule);
          const agentLabel = rowAgent ? ` — ${rowAgent}` : "";
          matches.push({
            el,
            cellText: liveText || liveColor.name,
            rowAgent,
            colorInfo: liveColor,
            selector: ReloaderCaptCapture.generateCssSelector(el),
            slideTitle: `🧬 ${liveText || liveColor.name}${agentLabel}`,
            msg: `🧬 Parâmetros da tag alterados: "${liveText || liveColor.name}"${agentLabel}!`
          });
        }
      }
      return { matches, baselinePatch };
    }

    // 7. ALTERAÇÃO DE CARDS (com auto-baseline)
    if (cond === "cards_change") {
      const primaryEl = elementsList[0];
      if (!rule.cardsSignature && primaryEl) {
        const snap = ReloaderCaptCapture.extractCardsSnapshot(primaryEl);
        baselinePatch = { cardsSignature: snap.signature, cardsCount: snap.count };
        return { matches, baselinePatch };
      }

      for (const el of elementsList) {
        const liveCards = ReloaderCaptCapture.extractCardsSnapshot(el);
        if (isCardChange(rule, liveCards)) {
          const liveColor = extractVisualColor(el, colorCache);
          const liveText = extractElementText(el, excludeSelector).slice(0, 40);
          const rowAgent = ReloaderCaptCapture.getRowContextInfo(el, rule);
          const agentLabel = rowAgent ? ` — ${rowAgent}` : "";
          matches.push({
            el,
            cellText: liveText || liveColor.name,
            rowAgent,
            colorInfo: liveColor,
            selector: ReloaderCaptCapture.generateCssSelector(el),
            slideTitle: `🗂️ Cards alterados (${liveCards.count})${agentLabel}`,
            msg: `🗂️ Conteúdo ou quantidade dos cards alterou para ${liveCards.count}${agentLabel}!`
          });
        }
      }
      return { matches, baselinePatch };
    }

    // 8. PALAVRAS, CORES, WIDGETS (found, lost, color_change, color_or_word, color_and_word, widget_signal)
    const words =
      rawKeyword === "@TODAS"
        ? savedKeywords
        : rawKeyword
            .split(/\r?\n|,/)
            .map((w) => w.trim())
            .filter(Boolean);

    // Para `lost`: valida se existe palavra configurada e checa no escopo inteiro antes de disparar
    if (cond === "lost") {
      if (words.length === 0) return { matches, baselinePatch };

      let foundAnywhere = false;
      for (const el of elementsList) {
        const cellText = extractElementText(el, excludeSelector);
        const textLower = normalizeText(cellText);
        const elColor = extractVisualColor(el, colorCache);
        const hasMatch = words.some((w) => {
          const lw = normalizeText(w);
          return lw && (textLower.includes(lw) || (elColor.reliable && normalizeText(elColor.name) === lw));
        });
        if (hasMatch) {
          foundAnywhere = true;
          break;
        }
      }

      if (!foundAnywhere) {
        const primaryEl = elementsList[0];
        const cellColor = extractVisualColor(primaryEl, colorCache);
        matches.push({
          el: primaryEl,
          cellText: `Sumiu: ${rawKeyword.slice(0, 30)}`,
          rowAgent: "",
          colorInfo: cellColor,
          selector: rule.selector || ReloaderCaptCapture.generateCssSelector(primaryEl),
          diff: {
            before: rawKeyword,
            after: "(não encontrado)",
            summary: `- "${rawKeyword}" sumiu do alvo`
          },
          slideTitle: `🚫 Sumiu: ${rawKeyword.slice(0, 36)}`,
          msg: `🚫 Palavra/valor "${rawKeyword}" sumiu da área monitorada!`
        });
      }
      return { matches, baselinePatch };
    }

    const isWholeBody = !rule.selector;

    for (const el of elementsList) {
      const cellText = extractElementText(el, excludeSelector);
      const textLower = normalizeText(cellText);
      // Evita normalizar megabytes de outerHTML do document.body inteiro!
      let htmlLower = "";
      if (!isWholeBody && words.length > 0 && el.outerHTML && el.outerHTML.length <= 24000) {
        htmlLower = normalizeText(el.outerHTML);
      }

      const elColor = extractVisualColor(el, colorCache);
      const hasColorChanged = Boolean(
        !detached && elColor.reliable && baseColor && elColor.raw !== baseColor
      );
      const rowAgent = ReloaderCaptCapture.getRowContextInfo(el, rule);
      const agentLabel = rowAgent ? ` — ${rowAgent}` : "";

      const matchedWord = words.find((w) => {
        const lw = normalizeText(w);
        return (
          lw &&
          (textLower.includes(lw) ||
            (htmlLower && htmlLower.includes(lw)) ||
            (elColor.reliable && normalizeText(elColor.name) === lw))
        );
      });
      const wordFound = Boolean(matchedWord);

      if (cond === "color_change" && hasColorChanged) {
        matches.push({
          el,
          cellText: cellText || elColor.name,
          rowAgent,
          colorInfo: elColor,
          selector: ReloaderCaptCapture.generateCssSelector(el),
          diff: {
            before: baseName,
            after: elColor.name,
            summary: `Cor: ${baseName} → ${elColor.name}`
          },
          slideTitle: `🎨 ${cellText || elColor.name}${agentLabel}`,
          msg: `🎨 Cor mudou (${baseName} → ${elColor.name}): "${cellText}"${agentLabel}!`
        });
      } else if (cond === "widget_signal") {
        const liveWidget = extractWidgetSignalInfo(el, colorCache);
        if (!rule.widgetSignature) {
          baselinePatch = { widgetSignature: liveWidget.signalSignature };
        } else if (
          hasColorChanged ||
          liveWidget.signalSignature !== rule.widgetSignature
        ) {
          matches.push({
            el,
            cellText: cellText || liveWidget.neighborText || elColor.name,
            rowAgent,
            colorInfo: elColor,
            selector: ReloaderCaptCapture.generateCssSelector(el),
            slideTitle: `🎛️ ${cellText || liveWidget.widgetName} (${elColor.name})`,
            msg: `🎛️ Sinal alterado em ${liveWidget.widgetName} (${cellText || elColor.name})!`
          });
        }
      } else if (
        (cond === "color_or_word" && (hasColorChanged || wordFound)) ||
        (cond === "color_and_word" && hasColorChanged && wordFound) ||
        (cond === "found" && wordFound)
      ) {
        matches.push({
          el,
          cellText: cellText || matchedWord || elColor.name,
          rowAgent,
          colorInfo: elColor,
          selector: ReloaderCaptCapture.generateCssSelector(el),
          diff: {
            before: rawKeyword || baseName,
            after: cellText || matchedWord || elColor.name,
            summary: `Detectado "${matchedWord || elColor.name}"`
          },
          slideTitle: `🚨 ${cellText || matchedWord || elColor.name}${agentLabel}`,
          msg: `Detectado "${cellText || matchedWord}"${agentLabel} (Cor: ${elColor.name})!`
        });
      }
    }

    return { matches, baselinePatch };
  }

  const MAX_REGEX_PATTERN_LEN = 160;
  const MAX_REGEX_INPUT_LEN = 60000;

  /**
   * Compila RegExp com proteção anti-ReDoS (OWASP):
   * limita comprimento e rejeita quantificadores aninhados catastróficos (ex: (a+)+, (.*)*).
   */
  function isUnsafeRegexPattern(pattern) {
    if (!pattern || pattern.length > MAX_REGEX_PATTERN_LEN) return true;
    // Detecta quantificador dentro de grupo seguido de outro quantificador: (...+)+, (...*)*, (...{2,})+
    if (/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d+,)/.test(pattern)) {
      return true;
    }
    // Detecta alternância sobreposta repetida: (a|aa)+
    if (/\((?:[^()|]+)\|(?:[^()|]+)\)\s*[+*]/.test(pattern)) {
      return true;
    }
    return false;
  }

  function compileSafeRegex(pattern, flags = "i") {
    const cleanPattern = String(pattern || "").trim();
    if (isUnsafeRegexPattern(cleanPattern)) return null;
    try {
      return new RegExp(cleanPattern, flags);
    } catch {
      return null;
    }
  }

  function parseUserRegex(rawStr) {
    const trimmed = String(rawStr || "").trim();
    const slashMatch = trimmed.match(/^\/(.+)\/([gimsuy]*)$/);
    if (slashMatch) {
      const flags = slashMatch[2].replace(/g/g, "") || "i";
      return compileSafeRegex(slashMatch[1], flags);
    }
    return compileSafeRegex(trimmed, "i");
  }

  function findMatchingDomElementByText(docRoot, matcherFn, excludeSelector = "") {
    if (!docRoot?.body || typeof docRoot.createTreeWalker !== "function") {
      return docRoot?.body || null;
    }

    const walker = docRoot.createTreeWalker(
      docRoot.body,
      typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4
    );

    let currentNode;
    let inspected = 0;
    while ((currentNode = walker.nextNode()) && inspected < 4000) {
      inspected += 1;
      const parent = currentNode.parentElement;
      if (!parent) continue;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") {
        continue;
      }
      if (
        parent.closest?.("#arp-floating-btn, #arp-floating-menu, #arp-picker-banner")
      ) {
        continue;
      }
      if (excludeSelector) {
        try {
          if (parent.closest?.(excludeSelector)) continue;
        } catch {
          // Seletor de exclusão inválido ignorado
        }
      }
      const rawText = String(currentNode.nodeValue || "").trim();
      if (!rawText) continue;
      if (matcherFn(rawText)) {
        return parent;
      }
    }
    return docRoot.body;
  }

  /**
   * Avalia a lista de palavras-chave / regex / XPath / CSS da aba "Monitor de Lista".
   */
  function inspectWatchlistItems(docRoot, monitor, colorCache = new Map()) {
    const items = Array.isArray(monitor?.watchlistItems) ? monitor.watchlistItems : [];
    if (!items.length || !docRoot?.body) return [];

    const mode = ReloaderCapt.ALLOWED_WATCHLIST_MODES.includes(monitor.watchlistMode)
      ? monitor.watchlistMode
      : "found";
    const excludeSelector = monitor.excludeSelector || "";
    const pageRawText = extractElementText(docRoot.body, excludeSelector);
    const pageNormalizedText = normalizeText(pageRawText);
    const matches = [];

    for (const rawItem of items) {
      const item =
        typeof rawItem === "string"
          ? ReloaderCapt.sanitizeWatchlistItem(rawItem, mode)
          : rawItem;
      if (!item?.value) continue;

      const value = String(item.value).trim();
      const itemType = item.type || ReloaderCapt.detectWatchlistItemType(value, mode);

      // Negação em modo personalizado (!palavra) -> dispara se sumir
      const isNegatedCustom = mode === "custom" && itemType === "not_found";
      const effectiveMode = isNegatedCustom ? "lost" : mode;
      const effectiveValue = isNegatedCustom ? value.slice(1).trim() : value;
      if (!effectiveValue) continue;

      // 1. XPath
      if (itemType === "xpath") {
        const xpathExpr = effectiveValue.startsWith("xpath:")
          ? effectiveValue.slice(6).trim()
          : effectiveValue;
        const nodes = resolveTargetElementsList(docRoot, xpathExpr);
        const found = nodes.length > 0;
        if (effectiveMode === "lost" && !found) {
          matches.push({
            el: docRoot.body,
            cellText: `Sumiu: ${xpathExpr.slice(0, 32)}`,
            rowAgent: "",
            colorInfo: { raw: "#ef4444", name: "Vermelho", reliable: true },
            selector: xpathExpr,
            diff: { before: xpathExpr, after: "(ausente)", summary: `XPath sumiu: ${xpathExpr}` },
            slideTitle: `🔕 XPath sumiu: ${xpathExpr.slice(0, 34)}`,
            msg: `🔕 XPath "${xpathExpr}" não encontrado na página!`
          });
        } else if (effectiveMode !== "lost" && found) {
          const el = nodes[0];
          const text = extractElementText(el, excludeSelector).slice(0, 60) || xpathExpr;
          const colorInfo = extractVisualColor(el, colorCache);
          matches.push({
            el,
            cellText: text,
            rowAgent: ReloaderCaptCapture.getRowContextInfo(el, null),
            colorInfo,
            selector: xpathExpr,
            diff: { before: "", after: text, summary: `XPath encontrado: "${text}"` },
            slideTitle: `🔔 XPath: ${text.slice(0, 38)}`,
            msg: `🔔 XPath encontrado na página: "${text}"!`
          });
        }
        continue;
      }

      // 2. CSS em modo personalizado (css:.classe)
      if (itemType === "css") {
        const cssExpr = effectiveValue.slice(4).trim();
        const nodes = resolveTargetElementsList(docRoot, cssExpr);
        const found = nodes.length > 0;
        if (found) {
          const el = nodes[0];
          const text = extractElementText(el, excludeSelector).slice(0, 60) || cssExpr;
          const colorInfo = extractVisualColor(el, colorCache);
          matches.push({
            el,
            cellText: text,
            rowAgent: ReloaderCaptCapture.getRowContextInfo(el, null),
            colorInfo,
            selector: cssExpr,
            diff: { before: "", after: text, summary: `CSS encontrado: "${text}"` },
            slideTitle: `✨ CSS: ${text.slice(0, 38)}`,
            msg: `✨ Seletor "${cssExpr}" encontrado: "${text}"!`
          });
        }
        continue;
      }

      // 3. Regex (/padrao/i) com limite anti-ReDoS
      if (itemType === "regex") {
        const regex = parseUserRegex(effectiveValue);
        if (!regex) continue;
        const m = pageRawText.slice(0, MAX_REGEX_INPUT_LEN).match(regex);
        const found = Boolean(m);
        if (effectiveMode === "lost" && !found) {
          matches.push({
            el: docRoot.body,
            cellText: `Sumiu: ${effectiveValue}`,
            rowAgent: "",
            colorInfo: { raw: "#ef4444", name: "Vermelho", reliable: true },
            selector: "body",
            diff: { before: effectiveValue, after: "(ausente)", summary: `Regex sumiu: ${effectiveValue}` },
            slideTitle: `🔕 Regex sumiu: ${effectiveValue.slice(0, 34)}`,
            msg: `🔕 Padrão ${effectiveValue} sumiu da página!`
          });
        } else if (effectiveMode !== "lost" && found) {
          const matchedEl = findMatchingDomElementByText(
            docRoot,
            (txt) => regex.test(txt),
            excludeSelector
          );
          const colorInfo = extractVisualColor(matchedEl, colorCache);
          matches.push({
            el: matchedEl,
            cellText: m[0].slice(0, 60),
            rowAgent: ReloaderCaptCapture.getRowContextInfo(matchedEl, null),
            colorInfo,
            selector: ReloaderCaptCapture.generateCssSelector(matchedEl),
            diff: { before: effectiveValue, after: m[0], summary: `Regex encontrou "${m[0].slice(0, 60)}"` },
            slideTitle: `🧩 Regex: ${m[0].slice(0, 36)}`,
            msg: `🧩 Padrão ${effectiveValue} encontrado: "${m[0].slice(0, 60)}"!`
          });
        }
        continue;
      }

      // 4. Palavra-chave / frase textual
      const needle = normalizeText(effectiveValue);
      if (!needle) continue;
      const found = pageNormalizedText.includes(needle);

      if (effectiveMode === "lost" && !found) {
        matches.push({
          el: docRoot.body,
          cellText: `Sumiu: ${effectiveValue}`,
          rowAgent: "",
          colorInfo: { raw: "#ef4444", name: "Vermelho", reliable: true },
          selector: "body",
          diff: { before: effectiveValue, after: "(não encontrado)", summary: `- "${effectiveValue}" sumiu` },
          slideTitle: `🔕 Perdido: ${effectiveValue.slice(0, 36)}`,
          msg: `🔕 Palavra-chave "${effectiveValue}" sumiu da página!`
        });
      } else if (effectiveMode !== "lost" && found) {
        const matchedEl = findMatchingDomElementByText(
          docRoot,
          (txt) => normalizeText(txt).includes(needle),
          excludeSelector
        );
        const colorInfo = extractVisualColor(matchedEl, colorCache);
        const rowAgent = ReloaderCaptCapture.getRowContextInfo(matchedEl, null);
        const agentLabel = rowAgent ? ` — ${rowAgent}` : "";
        matches.push({
          el: matchedEl,
          cellText: effectiveValue,
          rowAgent,
          colorInfo,
          selector: ReloaderCaptCapture.generateCssSelector(matchedEl),
          diff: { before: "", after: effectiveValue, summary: `+ "${effectiveValue}" apareceu na página` },
          slideTitle: `🔔 Encontrado: ${effectiveValue.slice(0, 34)}${agentLabel}`,
          msg: `🔔 Palavra-chave "${effectiveValue}" apareceu na página${agentLabel}!`
        });
      }
    }

    return matches;
  }

  globalScope.ReloaderCaptRules = Object.freeze({
    CONDITION_LABELS,
    normalizeCondition,
    formatConditionLabel,
    normalizeText,
    isTransparent,
    classifyRgbColorName,
    extractVisualColor,
    extractElementText,
    extractTagAttributesSignature,
    extractWidgetSignalInfo,
    detectCaptchaOrBlock,
    resolveTargetElementsList,
    isCardChange,
    diffTableSnapshots,
    compileSafeRegex,
    inspectSingleRule,
    inspectWatchlistItems
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
