(function (globalScope) {
  "use strict";

  const MENU_ID = "investigate-ip-threat-intel";
  const IPV4_PART = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
  const IPV4_STR = `${IPV4_PART}\\.${IPV4_PART}\\.${IPV4_PART}\\.${IPV4_PART}`;
  const IPV4_EXACT_RE = new RegExp(`^${IPV4_STR}$`);
  const TARGET_REGEX = new RegExp(
    `\\b${IPV4_STR}\\s*[-–]\\s*${IPV4_STR}\\b|` +
      `\\b${IPV4_STR}\\s*[-–]\\s*${IPV4_PART}\\b|` +
      `\\b${IPV4_STR}\\/(?:3[0-2]|[12]?\\d)\\b|` +
      `\\b${IPV4_STR}\\b|` +
      `(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?![0-9a-fA-F:])`,
    "g"
  );

  function expandIpv6Groups(raw) {
    const cleaned = String(raw || "").trim().toLowerCase();
    if (!cleaned || !cleaned.includes(":") || cleaned.includes(":::")) return null;
    const halves = cleaned.split("::");
    if (halves.length > 2) return null;

    const parsePart = (part) => {
      if (!part) return [];
      const segs = part.split(":");
      for (const s of segs) {
        if (!/^[0-9a-f]{1,4}$/.test(s)) return null;
      }
      return segs.map((s) => s.padStart(4, "0"));
    };

    const left = parsePart(halves[0]);
    if (left === null) return null;
    if (halves.length === 1) return left.length === 8 ? left : null;

    const right = parsePart(halves[1]);
    if (right === null) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...Array(missing).fill("0000"), ...right];
  }

  function isPrivateOrLocalTarget(target) {
    const base = String(target || "").split(/[\/\-–]/)[0].trim();
    if (IPV4_EXACT_RE.test(base)) {
      const [a, b, c] = base.split(".").map(Number);
      if (a === 127) return true;
      if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return true;
      if (a === 169 && b === 254) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
      if (a >= 224 && a <= 239) return true;
      if (
        a === 0 ||
        a >= 240 ||
        (a === 192 && b === 0 && c === 2) ||
        (a === 198 && b === 51 && c === 100) ||
        (a === 203 && b === 0 && c === 113)
      ) {
        return true;
      }
      return false;
    }

    const v6 = expandIpv6Groups(base);
    if (v6) {
      const joined = v6.join(":");
      const firstWord = parseInt(v6[0], 16);
      if (joined === "0000:0000:0000:0000:0000:0000:0000:0001") return true;
      if (joined === "0000:0000:0000:0000:0000:0000:0000:0000") return true;
      if ((firstWord & 0xfe00) === 0xfc00) return true;
      if ((firstWord & 0xffc0) === 0xfe80) return true;
      if ((firstWord & 0xff00) === 0xff00) return true;
      if (v6[0] === "2001" && v6[1] === "0db8") return true;
      return false;
    }

    return false;
  }

  function extractTargets(rawText) {
    const matches = String(rawText || "").match(TARGET_REGEX) || [];
    const seen = new Set();
    const allTargets = [];
    const publicTargets = [];

    for (const raw of matches) {
      const normalized = raw.replace(/\s*([-–])\s*/g, "-").trim();
      if (!normalized || seen.has(normalized)) continue;
      if (normalized.includes(":") && !expandIpv6Groups(normalized)) continue;
      seen.add(normalized);
      allTargets.push(normalized);
      if (!isPrivateOrLocalTarget(normalized)) {
        publicTargets.push(normalized);
      }
    }

    return { allTargets, publicTargets };
  }

  function notifyUser(title, message) {
    try {
      chrome.notifications.create({
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon-128.png"),
        title,
        message
      });
    } catch {
      // Ignorado se notificações não estiverem disponíveis
    }
  }

  function registerContextMenu() {
    if (!chrome.contextMenus) return;
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create(
        {
          id: MENU_ID,
          title: "🛡️ Investigar IP(s) / Range no Threat Intel Console",
          contexts: ["selection"]
        },
        () => {
          void chrome.runtime.lastError;
        }
      );
    });
  }

  function handleContextMenuClick(info) {
    if (info.menuItemId !== MENU_ID || !info.selectionText) return;

    const { allTargets, publicTargets } = extractTargets(info.selectionText);

    if (allTargets.length === 0) {
      notifyUser(
        "Nenhum IP encontrado",
        "O texto selecionado não contém endereços IPv4, IPv6, CIDR ou intervalos válidos."
      );
      return;
    }

    if (publicTargets.length === 0) {
      notifyUser(
        "Apenas IPs privados/locais",
        `Os endereços selecionados [${allTargets.slice(0, 4).join(", ")}] pertencem a redes privadas/locais.`
      );
      return;
    }

    const consoleUrl = chrome.runtime.getURL(
      `threat-intel/console.html?ips=${encodeURIComponent(publicTargets.join(","))}`
    );
    chrome.tabs.create({ url: consoleUrl });
  }

  globalScope.ReloaderCaptBackgroundThreatIntel = Object.freeze({
    registerContextMenu,
    handleContextMenuClick
  });
})(typeof globalThis !== "undefined" ? globalThis : self);
