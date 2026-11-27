export const DEFAULT_SETTINGS = {
  vtApiKey: "",
  otxApiKey: "",
  abuseipdbApiKey: "",
  greynoiseApiKey: "",
  xforceApiKey: "",
  xforceApiPassword: "",
  iplocationApiKey: "",
  cacheTtlHours: 6,
  cacheStaleDays: 7,
  maxBatchSize: 25,
  httpTimeoutMs: 14000,
  httpRetries: 2
};

export const COUNTRY_NAMES = {
  AF: "Afghanistan", AL: "Albania", DZ: "Algeria", AD: "Andorra", AO: "Angola",
  AR: "Argentina", AM: "Armenia", AU: "Australia", AT: "Austria", AZ: "Azerbaijan",
  BS: "Bahamas", BH: "Bahrain", BD: "Bangladesh", BY: "Belarus", BE: "Belgium",
  BO: "Bolivia", BA: "Bosnia and Herzegovina", BR: "Brazil", BG: "Bulgaria", CA: "Canada",
  CL: "Chile", CN: "China", CO: "Colombia", CR: "Costa Rica", HR: "Croatia",
  CU: "Cuba", CY: "Cyprus", CZ: "Czech Republic", DK: "Denmark", DO: "Dominican Republic",
  EC: "Ecuador", EG: "Egypt", SV: "El Salvador", EE: "Estonia", FI: "Finland",
  FR: "France", GE: "Georgia", DE: "Germany", GH: "Ghana", GR: "Greece",
  GT: "Guatemala", HN: "Honduras", HK: "Hong Kong", HU: "Hungary", IS: "Iceland",
  IN: "India", ID: "Indonesia", IR: "Iran", IQ: "Iraq", IE: "Ireland",
  IL: "Israel", IT: "Italy", JM: "Jamaica", JP: "Japan", JO: "Jordan",
  KZ: "Kazakhstan", KE: "Kenya", KR: "South Korea", KW: "Kuwait", LV: "Latvia",
  LB: "Lebanon", LT: "Lithuania", LU: "Luxembourg", MY: "Malaysia", MX: "Mexico",
  MD: "Moldova", MC: "Monaco", MA: "Morocco", NL: "Netherlands", NZ: "New Zealand",
  NI: "Nicaragua", NG: "Nigeria", NO: "Norway", OM: "Oman", PK: "Pakistan",
  PA: "Panama", PY: "Paraguay", PE: "Peru", PH: "Philippines", PL: "Poland",
  PT: "Portugal", QA: "Qatar", RO: "Romania", RU: "Russia", SA: "Saudi Arabia",
  RS: "Serbia", SG: "Singapore", SK: "Slovakia", SI: "Slovenia", ZA: "South Africa",
  ES: "Spain", SE: "Sweden", CH: "Switzerland", TW: "Taiwan", TH: "Thailand",
  TR: "Turkey", UA: "Ukraine", AE: "United Arab Emirates", GB: "United Kingdom",
  US: "United States", UY: "Uruguay", VE: "Venezuela", VN: "Vietnam"
};

export function getCountryName(code) {
  if (!code || code === "N/A") return "N/A";
  const upper = String(code).trim().toUpperCase();
  return COUNTRY_NAMES[upper] || upper;
}

const IPV4_PART = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4_STR = `${IPV4_PART}\\.${IPV4_PART}\\.${IPV4_PART}\\.${IPV4_PART}`;
const IPV4_EXACT_RE = new RegExp(`^${IPV4_STR}$`);
const IPV4_DASH_FULL_RE = new RegExp(`^(${IPV4_STR})[-–](${IPV4_STR})$`);
const IPV4_DASH_SHORT_RE = new RegExp(`^(${IPV4_PART}\\.${IPV4_PART}\\.${IPV4_PART})\\.(${IPV4_PART})[-–](${IPV4_PART})$`);
const IPV4_CIDR_RE = new RegExp(`^(${IPV4_STR})\\/(\\d{1,2})$`);

const TARGET_REGEX = new RegExp(
  `\\b${IPV4_STR}\\s*[-–]\\s*${IPV4_STR}\\b|` +
  `\\b${IPV4_STR}\\s*[-–]\\s*${IPV4_PART}\\b|` +
  `\\b${IPV4_STR}\\/(?:3[0-2]|[12]?\\d)\\b|` +
  `\\b${IPV4_STR}\\b|` +
  `(?<![0-9a-fA-F:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?![0-9a-fA-F:])`,
  "g"
);

export function ipv4ToInt(ip) {
  const parts = ip.split(".").map(Number);
  return ((((parts[0] * 256 + parts[1]) * 256 + parts[2]) * 256) + parts[3]) >>> 0;
}

export function intToIpv4(num) {
  const u = num >>> 0;
  return `${(u >>> 24) & 255}.${(u >>> 16) & 255}.${(u >>> 8) & 255}.${u & 255}`;
}

export function isValidIpv4(value) {
  return IPV4_EXACT_RE.test(String(value || "").trim());
}

export function expandIpv6Groups(raw) {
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

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const right = parsePart(halves[1]);
  if (right === null) return null;

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;

  return [...left, ...Array(missing).fill("0000"), ...right];
}

export function stripIpWrapper(rawValue) {
  const raw = String(rawValue || "").trim();
  const mV6Port = raw.match(/^\[([0-9a-fA-F:]+)\]:\d+$/);
  if (mV6Port) return mV6Port[1];

  const cleaned = raw.replace(/^[\[\](){}<>"'`.,;]+|[\[\](){}<>"'`.,;]+$/g, "");
  if (cleaned.includes(".") && !cleaned.includes("/") && (cleaned.match(/:/g) || []).length === 1) {
    const [host, port] = cleaned.split(":");
    if (/^\d+$/.test(port)) return host;
  }
  return cleaned;
}

export function parseIpAddress(rawValue) {
  const cleaned = stripIpWrapper(rawValue);
  if (!cleaned || cleaned.includes("/") || cleaned.includes("%")) {
    throw new Error(`Endereço IP individual inválido: '${rawValue}'.`);
  }

  if (isValidIpv4(cleaned)) {
    const parts = cleaned.split(".").map(Number);
    const [a, b, c] = parts;
    let isGlobal = true;
    let scopeNote = "Público";

    if (a === 127) {
      isGlobal = false; scopeNote = "Loopback (local)";
    } else if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      isGlobal = false; scopeNote = "Rede privada (RFC1918)";
    } else if (a === 169 && b === 254) {
      isGlobal = false; scopeNote = "Link-local";
    } else if (a === 100 && b >= 64 && b <= 127) {
      isGlobal = false; scopeNote = "CGNAT (RFC6598)";
    } else if (a >= 224 && a <= 239) {
      isGlobal = false; scopeNote = "Multicast";
    } else if (a === 0 || a >= 240 || (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) {
      isGlobal = false; scopeNote = "Reservado";
    }

    return {
      ip: parts.join("."),
      address_format: "IPv4",
      ip_parts: parts.map(String),
      is_global: isGlobal,
      scope_note: scopeNote
    };
  }

  const v6Groups = expandIpv6Groups(cleaned);
  if (v6Groups) {
    const joined = v6Groups.join(":");
    const firstWord = parseInt(v6Groups[0], 16);
    let isGlobal = true;
    let scopeNote = "Público";

    if (joined === "0000:0000:0000:0000:0000:0000:0000:0001") {
      isGlobal = false; scopeNote = "Loopback (local)";
    } else if (joined === "0000:0000:0000:0000:0000:0000:0000:0000") {
      isGlobal = false; scopeNote = "Não especificado";
    } else if ((firstWord & 0xfe00) === 0xfc00) {
      isGlobal = false; scopeNote = "Rede privada (ULA)";
    } else if ((firstWord & 0xffc0) === 0xfe80) {
      isGlobal = false; scopeNote = "Link-local";
    } else if ((firstWord & 0xff00) === 0xff00) {
      isGlobal = false; scopeNote = "Multicast";
    } else if (v6Groups[0] === "2001" && v6Groups[1] === "0db8") {
      isGlobal = false; scopeNote = "Documentação (RFC3849)";
    }

    return {
      ip: cleaned.toLowerCase(),
      address_format: "IPv6",
      ip_parts: v6Groups,
      is_global: isGlobal,
      scope_note: scopeNote
    };
  }

  throw new Error(`Endereço IP inválido: '${cleaned}'.`);
}

function expandSingleToken(token, remainingSlots) {
  const cleaned = String(token || "").trim().replace(/^[\[\](){}<>"'`,;]+|[\[\](){}<>"'`,;]+$/g, "");
  if (!cleaned) return { ips: [], truncated: false, total: 0 };

  // 1. Intervalo curto: 185.220.101.1-10
  const mShort = cleaned.match(IPV4_DASH_SHORT_RE);
  if (mShort) {
    const [, prefix, sStart, sEnd] = mShort;
    const start = Number(sStart);
    const end = Number(sEnd);
    if (start <= end && end <= 255) {
      const total = end - start + 1;
      const take = Math.min(total, Math.max(0, remainingSlots));
      const ips = [];
      for (let i = 0; i < take; i++) ips.push(`${prefix}.${start + i}`);
      return { ips, truncated: total > take, total };
    }
    throw new Error(`Intervalo invertido: '${cleaned}'.`);
  }

  // 2. Intervalo completo: 185.220.101.1-185.220.101.10
  const mFull = cleaned.match(IPV4_DASH_FULL_RE);
  if (mFull) {
    const startNum = ipv4ToInt(mFull[1]);
    const endNum = ipv4ToInt(mFull[2]);
    if (startNum <= endNum) {
      const total = endNum - startNum + 1;
      const take = Math.min(total, Math.max(0, remainingSlots));
      const ips = [];
      for (let i = 0; i < take; i++) ips.push(intToIpv4(startNum + i));
      return { ips, truncated: total > take, total };
    }
    throw new Error(`Intervalo invertido: '${cleaned}'.`);
  }

  // 3. CIDR IPv4: 185.220.101.0/29
  const mCidr = cleaned.match(IPV4_CIDR_RE);
  if (mCidr) {
    const prefix = Number(mCidr[2]);
    if (prefix < 0 || prefix > 32) {
      throw new Error(`Prefixo CIDR inválido: '${cleaned}'.`);
    }
    const baseNum = ipv4ToInt(mCidr[1]);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    const network = (baseNum & mask) >>> 0;
    const size = Math.pow(2, 32 - prefix);
    const startOffset = prefix < 31 ? 1 : 0;
    const total = prefix < 31 ? Math.max(0, size - 2) : size;
    const take = Math.min(total, Math.max(0, remainingSlots));
    const ips = [];
    for (let i = 0; i < take; i++) {
      ips.push(intToIpv4(network + startOffset + i));
    }
    return { ips, truncated: total > take, total };
  }

  // 4. IP individual (IPv4 ou IPv6)
  const parsed = parseIpAddress(cleaned);
  if (remainingSlots <= 0) return { ips: [], truncated: true, total: 1 };
  return { ips: [parsed.ip], truncated: false, total: 1 };
}

export function expandIpInputs(rawItems, maxIps = 25) {
  const cap = Math.max(1, Number(maxIps) || 25);
  const items = Array.isArray(rawItems) ? rawItems : [String(rawItems || "")];
  const tokens = [];

  for (const item of items) {
    const normalized = String(item || "").trim().replace(/\s*([-–])\s*/g, "$1");
    for (const part of normalized.split(/[\n\r,;\t ]+/)) {
      const t = part.trim();
      if (t) tokens.push(t);
    }
  }

  const seen = new Set();
  const ips = [];
  const invalidTokens = [];
  let truncated = false;
  let totalDetected = 0;

  for (const token of tokens) {
    const remaining = cap - ips.length;
    try {
      const res = expandSingleToken(token, remaining);
      totalDetected += res.total;
      if (res.truncated) truncated = true;
      for (const ip of res.ips) {
        if (!seen.has(ip)) {
          if (ips.length < cap) {
            seen.add(ip);
            ips.push(ip);
          } else {
            truncated = true;
          }
        }
      }
    } catch {
      invalidTokens.push(token);
    }
  }

  return { ips, invalidTokens, truncated, totalDetected };
}

export function isPrivateOrLocalTarget(target) {
  const base = String(target || "").split(/[\/\-–]/)[0].trim();
  try {
    return !parseIpAddress(base).is_global;
  } catch {
    return false;
  }
}

export function extractTargets(rawText) {
  const cleaned = String(rawText || "");
  const matches = cleaned.match(TARGET_REGEX) || [];
  const seen = new Set();
  const allTargets = [];
  const publicTargets = [];
  const privateTargets = [];

  for (const raw of matches) {
    const normalized = raw.replace(/\s*([-–])\s*/g, "-").trim();
    if (!normalized || seen.has(normalized)) continue;
    if (normalized.includes(":") && !expandIpv6Groups(normalized)) continue;

    seen.add(normalized);
    allTargets.push(normalized);
    if (isPrivateOrLocalTarget(normalized)) {
      privateTargets.push(normalized);
    } else {
      publicTargets.push(normalized);
    }
  }

  return { allTargets, publicTargets, privateTargets };
}

export async function loadSettings() {
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      const data = await chrome.storage.local.get({ ti_settings: {} });
      return { ...DEFAULT_SETTINGS, ...(data.ti_settings || {}) };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }
  return { ...DEFAULT_SETTINGS };
}

export async function saveSettings(partial) {
  const current = await loadSettings();
  const merged = { ...current, ...partial };
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    await chrome.storage.local.set({ ti_settings: merged });
  }
  return merged;
}
