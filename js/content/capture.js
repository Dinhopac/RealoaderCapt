(function (globalScope) {
  "use strict";

  function isCleanSemanticId(id) {
    if (typeof id !== "string" || !id || id.length > 40) return false;
    if (!/^[A-Za-z][\w:-]*$/.test(id)) return false;
    if (/^(undefined|null|arp-|test|temp|ember\d+|react-|mui-)/i.test(id)) return false;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}/i.test(id)) return false;
    if (/[0-9a-f]{10,}/i.test(id)) return false;
    if (/\d{6,}/.test(id)) return false;
    return true;
  }

  function isStableClassName(name) {
    if (!name || name.startsWith("arp-")) return false;
    if (name.length > 44) return false;
    if (/^(css|sc|jss|makeStyles|Mui[A-Z]\w+-root)-[a-z0-9]{4,}$/i.test(name)) return false;
    if (/[0-9a-f]{8,}/i.test(name)) return false;
    return true;
  }

  function safeQueryLength(root, selector) {
    if (!root || typeof root.querySelectorAll !== "function") return 0;
    try {
      return root.querySelectorAll(selector).length;
    } catch {
      return 0;
    }
  }

  /**
   * Obtém o elemento real sob o cursor/clique mesmo através de múltiplos Shadow DOMs
   * (ex: ServiceNow Next Experience, Salesforce Lightning, Web Components).
   */
  function getDeepTargetFromEvent(event) {
    if (!event) return null;
    if (typeof event.composedPath === "function") {
      const path = event.composedPath();
      for (const node of path) {
        if (node && node.nodeType === Node.ELEMENT_NODE) {
          return node;
        }
      }
    }
    return event.target && event.target.nodeType === Node.ELEMENT_NODE ? event.target : null;
  }

  /**
   * Retorna o elemento pai lógico atravessando limites de ShadowRoot quando necessário.
   */
  function getParentCrossingShadow(element) {
    if (!element) return null;
    if (element.parentElement) return element.parentElement;
    const root = element.getRootNode?.();
    if (root && root.host && root.host.nodeType === Node.ELEMENT_NODE) {
      return root.host;
    }
    return null;
  }

  /**
   * Retorna etiqueta curta estilo Distill (ex: "td.row-cell.state", "a.person-cell-link").
   */
  function getShortElementLabel(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return "";
    const tag = String(element.nodeName || element.tagName || "").toLowerCase();
    if (!tag) return "";

    if (isCleanSemanticId(element.id)) {
      return `${tag}#${element.id}`;
    }

    const classes = Array.from(element.classList || [])
      .filter(isStableClassName)
      .slice(0, 3);
    if (classes.length) {
      return `${tag}.${classes.join(".")}`;
    }

    const role = element.getAttribute?.("role");
    if (role) return `${tag}[role="${role}"]`;
    return tag;
  }

  /**
   * Gera seletor CSS relativo ao root atual (Document ou ShadowRoot).
   */
  function generateLocalCssSelector(element, rootNode) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return "";
    const scopeRoot = rootNode || element.getRootNode?.() || element.ownerDocument || document;
    const stopAt = scopeRoot.body || scopeRoot;

    if (isCleanSemanticId(element.id) && !["TABLE", "TBODY", "TR"].includes(element.tagName)) {
      const idSelector = `#${CSS.escape(element.id)}`;
      if (safeQueryLength(scopeRoot, idSelector) === 1) return idSelector;
    }

    for (const attr of ["data-testid", "data-test", "data-cy", "data-column-name", "name"]) {
      const val = element.getAttribute?.(attr);
      if (val && val.length <= 60) {
        const attrSel = `${String(element.nodeName || element.tagName || "").toLowerCase()}[${attr}="${CSS.escape(val)}"]`;
        if (safeQueryLength(scopeRoot, attrSel) === 1) return attrSel;
      }
    }

    if (element.tagName === "A") {
      const href = element.getAttribute("href") || "";
      const match = href.match(/\.(xlsx?|csv|pdf|zip)(\?.*)?$/i);
      if (match) return `a[href*=".${match[1]}"]`;
    }

    const path = [];
    let current = element;
    let depth = 0;

    while (
      current &&
      current.nodeType === Node.ELEMENT_NODE &&
      current !== stopAt &&
      depth < 10
    ) {
      depth += 1;
      let selector = String(current.nodeName || current.tagName || "").toLowerCase();
      if (!selector) break;

      if (isCleanSemanticId(current.id)) {
        const idSelector = `#${CSS.escape(current.id)}`;
        if (safeQueryLength(scopeRoot, idSelector) === 1) {
          path.unshift(idSelector);
          break;
        }
      }

      const classes = Array.from(current.classList || [])
        .filter(isStableClassName)
        .slice(0, 2);
      if (classes.length) {
        selector += "." + classes.map((name) => CSS.escape(name)).join(".");
      }

      const parent = current.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter(
          (sibling) => sibling.nodeName === current.nodeName
        );
        if (siblings.length > 1) {
          selector += `:nth-of-type(${siblings.indexOf(current) + 1})`;
        }
      }

      path.unshift(selector);
      const candidate = path.join(" > ");
      if (safeQueryLength(scopeRoot, candidate) === 1) return candidate;
      current = parent;
    }

    return path.join(" > ");
  }

  /**
   * Gera seletor CSS completo com suporte automático a Shadow DOM aninhado usando ` >>> `.
   * Em páginas sem Shadow DOM, retorna um seletor CSS 100% padrão.
   */
  function generateCssSelector(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return "";
    const segments = [];
    let current = element;
    let guard = 0;

    while (current && current.nodeType === Node.ELEMENT_NODE && guard < 12) {
      guard += 1;
      const root = current.getRootNode?.() || current.ownerDocument || document;
      const localSel = generateLocalCssSelector(current, root);
      if (localSel) {
        segments.unshift(localSel);
      }
      if (root && root.host && root.host.nodeType === Node.ELEMENT_NODE) {
        current = root.host;
      } else {
        break;
      }
    }

    return segments.join(" >>> ");
  }

  /**
   * Resolve seletores CSS normais E seletores profundos com ` >>> ` (Shadow DOM).
   */
  function querySelectorAllDeep(rootNode, selector) {
    if (!rootNode || !selector) return [];
    const trimmed = String(selector).trim();
    if (!trimmed) return [];

    // Suporte a lista separada por vírgula onde partes podem conter >>>
    if (trimmed.includes(">>>")) {
      const parts = trimmed
        .split(">>>")
        .map((p) => p.trim())
        .filter(Boolean);
      let currentRoots = [rootNode];

      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        const nextMatches = [];
        for (const scope of currentRoots) {
          if (!scope || typeof scope.querySelectorAll !== "function") continue;
          try {
            const found = Array.from(scope.querySelectorAll(part));
            if (i < parts.length - 1) {
              for (const host of found) {
                if (host.shadowRoot) nextMatches.push(host.shadowRoot);
              }
            } else {
              nextMatches.push(...found);
            }
          } catch {
            // Seletor parcial inválido
          }
        }
        currentRoots = nextMatches;
        if (!currentRoots.length) break;
      }
      return currentRoots;
    }

    try {
      return Array.from(rootNode.querySelectorAll(trimmed));
    } catch {
      return [];
    }
  }

  function generateXPath(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return "";
    if (isCleanSemanticId(element.id)) return `//*[@id="${element.id}"]`;
    const parts = [];
    let current = element;
    while (current && current.nodeType === Node.ELEMENT_NODE) {
      let index = 1;
      let sibling = current.previousElementSibling;
      while (sibling) {
        if (sibling.nodeName === current.nodeName) index += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(`${String(current.nodeName || current.tagName || "").toLowerCase()}[${index}]`);
      current = current.parentElement;
    }
    return "/" + parts.join("/");
  }

  function readNodeTextFast(node) {
    if (!node) return "";
    return String(node.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function extractCardsSnapshot(container) {
    if (!container || container.nodeType !== Node.ELEMENT_NODE) {
      return { count: 0, signature: "", cards: [] };
    }
    const isAttached = Boolean(container.isConnected);
    let nodes = Array.from(
      container.querySelectorAll(
        ":scope > tr, :scope > tbody > tr, :scope > [role='row'], :scope > .card, :scope > [class*='card'], :scope > [class*='slide'], :scope > [class*='item'], :scope > ytd-rich-item-renderer, :scope > article, :scope > li"
      )
    );
    if (!nodes.length) {
      nodes = Array.from(container.children).filter(
        (node) => !["SCRIPT", "STYLE", "BR"].includes(node.tagName)
      );
    }
    if (!nodes.length) nodes = [container];

    const cards = nodes.slice(0, 60).map((node, index) => {
      const text = (
        readNodeTextFast(node) ||
        node.getAttribute("aria-label") ||
        node.getAttribute("title") ||
        ""
      ).slice(0, 120);

      let rawColor = "#64748b";
      if (isAttached && typeof window !== "undefined") {
        const style = window.getComputedStyle(node);
        if (
          style.backgroundColor &&
          style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
          style.backgroundColor !== "transparent"
        ) {
          rawColor = style.backgroundColor;
        }
      }

      return {
        index: index + 1,
        text,
        color: rawColor,
        hash: `${text}|${rawColor}`
      };
    });

    return {
      count: cards.length,
      signature: cards.map((card) => card.hash).join("||"),
      cards
    };
  }

  function extractTableSnapshot(elementsOrTable) {
    const list = Array.isArray(elementsOrTable)
      ? elementsOrTable
      : elementsOrTable
        ? [elementsOrTable]
        : [];
    if (!list.length) {
      return { rowCount: 0, rows: [], signature: "" };
    }

    const rows = [];
    const first = list[0];

    if (
      list.length === 1 &&
      (first.tagName === "TABLE" ||
        first.tagName === "TBODY" ||
        ["table", "grid"].includes(first.getAttribute?.("role")))
    ) {
      const rowNodes = Array.from(
        first.querySelectorAll("tbody tr, tr, [role='row']")
      ).filter((r) => !r.closest("thead"));

      rowNodes.slice(0, 100).forEach((rowNode, rowIdx) => {
        const cells = Array.from(rowNode.children)
          .filter(
            (c) =>
              ["TD", "TH"].includes(c.tagName) ||
              ["cell", "gridcell"].includes(c.getAttribute?.("role"))
          )
          .map((c) => readNodeTextFast(c).slice(0, 80));

        if (!cells.length) return;
        const key = `${rowIdx + 1}:${cells[0] || `L${rowIdx + 1}`}`;
        rows.push({ key, rowIndex: rowIdx + 1, cells, joined: cells.join(" | ") });
      });
    } else {
      list.slice(0, 120).forEach((cell, idx) => {
        const val = readNodeTextFast(cell).slice(0, 100);
        const context = getRowContextInfo(cell, null);
        const key = context ? `${idx + 1}:${context}` : `item-${idx + 1}`;
        rows.push({
          key,
          rowIndex: idx + 1,
          cells: [val],
          context,
          joined: context ? `${context}: ${val}` : val
        });
      });
    }

    return {
      rowCount: rows.length,
      rows,
      signature: rows.map((r) => `${r.key}=${r.joined}`).join("||").slice(0, 4000)
    };
  }

  function getRowContextInfo(el, rule) {
    const row = el?.closest?.("tr, [role='row']");
    if (!row) return "";

    const rowCells = Array.from(row.children).filter(
      (c) =>
        ["TD", "TH"].includes(c.tagName) ||
        ["cell", "gridcell"].includes(c.getAttribute?.("role"))
    );

    if (Array.isArray(rule?.linkedColumns) && rule.linkedColumns.length > 0) {
      const linkedValues = rule.linkedColumns
        .map((lc) => {
          const cellNode = rowCells[lc.colIndex - 1];
          return readNodeTextFast(cellNode);
        })
        .filter(Boolean);

      if (linkedValues.length > 0) {
        return linkedValues.join(" | ").slice(0, 52);
      }
    }

    const tableEl = row.closest("table, [role='table'], [role='grid']");
    if (tableEl) {
      const headerRow = tableEl.querySelector("thead tr, tr:first-child, [role='row']:first-child");
      if (headerRow) {
        const headers = Array.from(headerRow.children).map((h) =>
          readNodeTextFast(h).toLowerCase()
        );
        const nameColIdx = headers.findIndex(
          (h) =>
            h === "número" ||
            h === "numero" ||
            h === "nome" ||
            h.includes("atendente") ||
            h.includes("atribuição") ||
            h.includes("atribuicao") ||
            h.includes("usuário") ||
            h.includes("usuario") ||
            h.includes("agente") ||
            h.includes("cliente") ||
            h.includes("item") ||
            h.includes("produto")
        );
        if (nameColIdx > -1 && rowCells[nameColIdx]) {
          const agentName = readNodeTextFast(rowCells[nameColIdx]);
          if (agentName) return agentName.slice(0, 36);
        }
      }
    }

    const validTexts = rowCells
      .filter((c) => c !== el && !c.contains(el))
      .map((c) => readNodeTextFast(c))
      .filter(
        (t) =>
          t.length >= 3 &&
          /[a-zA-ZÀ-ÿ0-9]{3,}/.test(t) &&
          !/^\d+$/.test(t) &&
          !/^\d{2}:\d{2}$/.test(t) &&
          t.toLowerCase() !== "disponível"
      );

    if (validTexts.length >= 2) {
      return validTexts[0].slice(0, 34);
    }
    return validTexts[0] ? validTexts[0].slice(0, 34) : "";
  }

  function extractTableMetadata(el, extractVisualColorFn) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;

    const cellEl = el.closest("td, th, [role='cell'], [role='gridcell'], [role='columnheader']");
    const rowEl = el.closest("tr, [role='row']");
    const tableEl = el.closest("table, [role='table'], [role='grid'], .rt-table, .ag-root");

    if (!tableEl) return null;

    const tableSel = generateCssSelector(tableEl);
    const isAriaGrid = tableEl.tagName !== "TABLE";

    let colIndex = 1;
    let rowIndex = 1;
    let colHeader = "";
    let allHeaders = [];

    const headerRow =
      tableEl.querySelector("thead tr, tr:first-child, [role='row']:first-child") || rowEl;
    if (headerRow) {
      const headerCells = Array.from(headerRow.children).filter(
        (c) =>
          ["TD", "TH"].includes(c.tagName) ||
          ["cell", "gridcell", "columnheader"].includes(c.getAttribute?.("role"))
      );
      allHeaders = headerCells.map((h, i) => ({
        colIndex: i + 1,
        colHeader: readNodeTextFast(h).slice(0, 22) || `Col #${i + 1}`
      }));

      if (cellEl && rowEl) {
        const siblingCells = Array.from(rowEl.children).filter(
          (c) =>
            ["TD", "TH"].includes(c.tagName) ||
            ["cell", "gridcell", "columnheader"].includes(c.getAttribute?.("role"))
        );
        const foundColIdx = siblingCells.indexOf(cellEl);
        if (foundColIdx > -1) colIndex = foundColIdx + 1;
        if (allHeaders[colIndex - 1]) {
          colHeader = allHeaders[colIndex - 1].colHeader;
        }
      }
    }

    if (rowEl && rowEl.parentElement) {
      const siblingRows = Array.from(rowEl.parentElement.children).filter(
        (r) => r.tagName === "TR" || r.getAttribute?.("role") === "row"
      );
      const foundRowIdx = siblingRows.indexOf(rowEl);
      if (foundRowIdx > -1) rowIndex = foundRowIdx + 1;
    }

    const isHeaderCell = Boolean(
      cellEl?.closest("thead") ||
        cellEl?.getAttribute?.("role") === "columnheader" ||
        (!tableEl.querySelector("thead") && rowIndex === 1 && !cellEl?.querySelector("span.tag"))
    );

    const hasTbody = Boolean(tableEl.querySelector("tbody"));
    let columnSelector = "";
    if (isAriaGrid) {
      columnSelector = `${tableSel} [role="row"] > *:nth-child(${colIndex})`;
    } else if (hasTbody) {
      columnSelector = `${tableSel} tbody tr > *:nth-child(${colIndex})`;
    } else {
      columnSelector = `${tableSel} tr:not(:first-child) > *:nth-child(${colIndex})`;
    }

    const sampleDataCells = querySelectorAllDeep(document, columnSelector).filter(
      (c) => !c.closest?.("thead")
    );
    const firstDataCell = sampleDataCells[0] || cellEl || el;
    const sampleCellValue = readNodeTextFast(firstDataCell).slice(0, 30);
    const sampleCellColor =
      typeof extractVisualColorFn === "function"
        ? extractVisualColorFn(firstDataCell)
        : { raw: "#64748b", name: "Padrão" };

    const rowSelector = rowEl
      ? generateCssSelector(rowEl)
      : `${tableSel} tr:nth-of-type(${rowIndex})`;
    const cellSelector = generateCssSelector(el);

    return {
      isTable: true,
      isHeaderCell,
      tableSelector: tableSel,
      columnSelector,
      rowSelector,
      cellSelector,
      colIndex,
      rowIndex,
      colHeader: colHeader || `Coluna #${colIndex}`,
      allHeaders,
      totalRows: sampleDataCells.length || tableEl.querySelectorAll("tr").length,
      sampleCellValue,
      sampleCellColor
    };
  }

  globalScope.ReloaderCaptCapture = Object.freeze({
    isCleanSemanticId,
    isStableClassName,
    getDeepTargetFromEvent,
    getParentCrossingShadow,
    getShortElementLabel,
    generateCssSelector,
    querySelectorAllDeep,
    generateXPath,
    readNodeTextFast,
    extractCardsSnapshot,
    extractTableSnapshot,
    extractTableMetadata,
    getRowContextInfo
  });
})(typeof globalThis !== "undefined" ? globalThis : window);
