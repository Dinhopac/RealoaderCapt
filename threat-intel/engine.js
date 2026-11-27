import { ExtensionTTLCache } from "./cache.js";
import { DEFAULT_SETTINGS, expandIpv6Groups, getCountryName, parseIpAddress } from "./ip_utils.js";

const ABUSEIPDB_CATEGORIES = {
  1: "DNS Compromise", 2: "DNS Poisoning", 3: "Fraud Orders", 4: "DDoS Attack",
  5: "FTP Brute-Force", 6: "Ping of Death", 7: "Phishing", 8: "Fraud VoIP",
  9: "Open Proxy", 10: "Web Spam", 11: "Email Spam", 12: "Blog Spam",
  13: "VPN IP", 14: "Port Scan", 15: "Hacking", 16: "SQL Injection",
  17: "Spoofing", 18: "Brute-Force", 19: "Bad Web Bot", 20: "Exploited Host",
  21: "Web App Attack", 22: "SSH", 23: "IoT Targeted"
};

const RETRYABLE_HTTP = new Set([408, 429, 500, 502, 503, 504]);

function unixToIso(ts) {
  const val = Number(ts);
  if (!Number.isFinite(val) || val <= 0) return "";
  const d = new Date(val * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

function safeInt(val, fallback = 0) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === "boolean") return val ? 1 : 0;
  const cleaned = String(val).trim().replace(/%$/, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

function handleHttpError(providerLabel, ip, status, retryAfterHeader = "") {
  if (status === 401 || status === 403) {
    return {
      status: "error",
      ip,
      http_status: status,
      message: `Credenciais inválidas ou sem permissão em ${providerLabel} (HTTP ${status}).`,
      source: providerLabel
    };
  }
  if (status === 429) {
    const hint = retryAfterHeader ? ` Tente novamente após ${retryAfterHeader}s.` : "";
    return {
      status: "rate_limited",
      ip,
      http_status: 429,
      message: `Limite de requisições atingido em ${providerLabel} (HTTP 429).${hint}`,
      source: providerLabel
    };
  }
  return {
    status: "error",
    ip,
    http_status: status,
    message: `${providerLabel} respondeu HTTP ${status}.`,
    source: providerLabel
  };
}

function extractVcardFields(vcard) {
  const info = {};
  if (!Array.isArray(vcard) || vcard.length < 2 || !Array.isArray(vcard[1])) return info;
  for (const prop of vcard[1]) {
    if (!Array.isArray(prop) || prop.length < 4) continue;
    const key = String(prop[0] || "").toLowerCase();
    const val = prop[3];
    if (key === "fn" && typeof val === "string" && val.trim() && !info.fn) {
      info.fn = val.trim();
    } else if (key === "email" && typeof val === "string" && val.trim() && !info.email) {
      info.email = val.trim();
    } else if (key === "adr" && Array.isArray(val)) {
      const candidate = String(val[val.length - 1] || "").trim();
      if (candidate && !info.country) info.country = candidate;
    }
  }
  return info;
}

function collectRdapEntities(entities) {
  let orgName = "";
  let abuseEmail = "";
  let countryHint = "";

  function walk(items) {
    if (!Array.isArray(items)) return;
    for (const entity of items) {
      if (!entity || typeof entity !== "object") continue;
      const roles = (entity.roles || []).map((r) => String(r).toLowerCase());
      const vcard = extractVcardFields(entity.vcardArray);
      if (vcard.fn && !orgName && (roles.includes("registrant") || roles.includes("administrative") || roles.length === 0)) {
        orgName = vcard.fn;
      }
      if (roles.includes("abuse") && vcard.email && !abuseEmail) {
        abuseEmail = vcard.email;
      }
      if (!abuseEmail && vcard.email && vcard.email.toLowerCase().includes("abuse")) {
        abuseEmail = vcard.email;
      }
      if (vcard.country && !countryHint) {
        countryHint = vcard.country;
      }
      if (entity.entities) walk(entity.entities);
    }
  }

  walk(entities);
  return { orgName, abuseEmail, countryHint };
}

function buildReverseDnsName(parsed) {
  if (parsed.address_format === "IPv4") {
    return `${parsed.ip.split(".").reverse().join(".")}.in-addr.arpa`;
  }
  const groups = expandIpv6Groups(parsed.ip);
  if (!groups) return "";
  const nibbles = groups.join("").split("").reverse().join(".");
  return `${nibbles}.ip6.arpa`;
}

export class StandaloneThreatIntelEngine {
  constructor(settings = {}, { cache = null, fetchImpl = null } = {}) {
    this.settings = { ...DEFAULT_SETTINGS, ...settings };
    this.cache = cache || new ExtensionTTLCache({
      defaultTtlMs: (this.settings.cacheTtlHours || 6) * 3600 * 1000,
      staleMaxAgeMs: (this.settings.cacheStaleDays || 7) * 24 * 3600 * 1000
    });
    this._fetch = fetchImpl || globalThis.fetch.bind(globalThis);
  }

  getProviderModes() {
    const s = this.settings;
    return {
      virustotal: s.vtApiKey ? "api" : "off",
      alienvault_otx: s.otxApiKey ? "api" : "public",
      abuseipdb: s.abuseipdbApiKey ? "api" : "off",
      greynoise: s.greynoiseApiKey ? "api" : "public",
      ibm_xforce: s.xforceApiKey && s.xforceApiPassword ? "api" : "off",
      shodan_internetdb: "public",
      stopforumspam: "public",
      geolocation: s.iplocationApiKey ? "api" : "public",
      rdap: "public"
    };
  }

  async fetchWithRetry(url, { method = "GET", headers = {}, body = undefined, timeoutMs = null, retries = null, signal = null } = {}) {
    const maxRetries = retries == null ? (this.settings.httpRetries ?? 2) : Math.max(0, retries);
    const reqTimeout = timeoutMs || this.settings.httpTimeoutMs || 14000;
    let lastError = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const ctrl = new AbortController();
      const onParentAbort = () => ctrl.abort();
      signal?.addEventListener("abort", onParentAbort, { once: true });
      const timer = setTimeout(() => ctrl.abort(), reqTimeout);

      try {
        const resp = await this._fetch(url, { method, headers, body, signal: ctrl.signal });
        clearTimeout(timer);
        signal?.removeEventListener("abort", onParentAbort);

        if (RETRYABLE_HTTP.has(resp.status) && attempt < maxRetries) {
          let delayMs = Math.min(2500, 400 * Math.pow(2, attempt) + Math.floor(Math.random() * 200));
          if (resp.status === 429) {
            const ra = (resp.headers?.get?.("Retry-After") || "").trim();
            if (/^\d+$/.test(ra) && Number(ra) <= 3) {
              delayMs = Number(ra) * 1000;
            } else {
              return resp;
            }
          }
          await sleep(delayMs, signal);
          continue;
        }
        return resp;
      } catch (err) {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onParentAbort);
        if (signal?.aborted) throw err;
        lastError = err;
        if (attempt < maxRetries) {
          const delayMs = Math.min(2000, 350 * Math.pow(2, attempt) + Math.floor(Math.random() * 180));
          await sleep(delayMs, signal);
          continue;
        }
        throw err;
      }
    }

    throw lastError || new Error(`Falha ao consultar ${url}`);
  }

  async safeRun(promise, providerLabel, ip) {
    try {
      return await promise;
    } catch (err) {
      if (err?.name === "AbortError") {
        return { status: "error", ip, message: `Tempo limite excedido em ${providerLabel}.`, source: providerLabel };
      }
      return {
        status: "error",
        ip,
        message: `Erro em ${providerLabel}: ${err?.message || String(err)}`,
        source: providerLabel
      };
    }
  }

  async cachedCall(providerKey, ip, bypassCache, fetcher) {
    if (!bypassCache) {
      const hit = await this.cache.get(providerKey, ip);
      if (hit) return hit;
    }

    const result = await fetcher();
    if (result.status === "success") {
      await this.cache.set(providerKey, ip, result);
      return { ...result, cached: false, stale: false };
    }

    if (result.status === "error" || result.status === "rate_limited") {
      const stale = await this.cache.getStale(providerKey, ip);
      if (stale) {
        return {
          ...stale,
          stale: true,
          stale_reason: result.message || "Falha temporária na API"
        };
      }
    }

    return result;
  }

  // DNS Reverso (PTR) via Cloudflare DoH
  async lookupReverseDns(parsed, signal = null) {
    const arpa = buildReverseDnsName(parsed);
    if (!arpa) return "";
    try {
      const resp = await this.fetchWithRetry(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(arpa)}&type=PTR`,
        { headers: { Accept: "application/dns-json" }, timeoutMs: 3000, retries: 0, signal }
      );
      if (resp.status !== 200) return "";
      const data = await resp.json();
      const ptr = (data.Answer || []).find((a) => a.type === 12 && a.data);
      return ptr ? String(ptr.data).replace(/\.$/, "") : "";
    } catch {
      return "";
    }
  }

  // 1. VirusTotal v3
  async queryVirusTotal(parsed, bypassCache = false, signal = null) {
    return this.cachedCall("virustotal", parsed.ip, bypassCache, async () => {
      if (!this.settings.vtApiKey) {
        return {
          status: "unconfigured",
          ip: parsed.ip,
          message: "Adicione sua chave gratuita VirusTotal nas Opções da extensão.",
          source: "VirusTotal API v3"
        };
      }
      try {
        const resp = await this.fetchWithRetry(
          `https://www.virustotal.com/api/v3/ip_addresses/${encodeURIComponent(parsed.ip)}`,
          { headers: { "x-apikey": this.settings.vtApiKey, Accept: "application/json" }, signal }
        );
        if (resp.status !== 200) {
          return handleHttpError("VirusTotal API v3", parsed.ip, resp.status, resp.headers?.get?.("Retry-After") || "");
        }
        const payload = await resp.json();
        const attrs = payload?.data?.attributes || {};
        const stats = attrs.last_analysis_stats || {};
        const malicious = safeInt(stats.malicious, 0);
        const suspicious = safeInt(stats.suspicious, 0);
        const harmless = safeInt(stats.harmless, 0);
        const undetected = safeInt(stats.undetected, 0);
        const timeout = safeInt(stats.timeout, 0);
        const total = malicious + suspicious + harmless + undetected + timeout;
        const positives = malicious + suspicious;

        const flaggedVendors = [];
        for (const [engine, detail] of Object.entries(attrs.last_analysis_results || {})) {
          if (!detail || typeof detail !== "object") continue;
          const cat = String(detail.category || "").toLowerCase();
          if (cat === "malicious" || cat === "suspicious") {
            flaggedVendors.push({ engine, category: cat, result: String(detail.result || cat) });
          }
        }
        flaggedVendors.sort((a, b) => (a.category === b.category ? a.engine.localeCompare(b.engine) : a.category === "malicious" ? -1 : 1));

        const countryCode = String(attrs.country || "N/A").toUpperCase();
        const asnNum = attrs.asn;
        const asOwner = String(attrs.as_owner || "Não Identificado");
        const votes = attrs.total_votes || {};
        const cert = attrs.last_https_certificate || {};

        return {
          status: "success",
          ip: parsed.ip,
          detections: `${positives}/${total}`,
          malicious_count: malicious,
          suspicious_count: suspicious,
          harmless_count: harmless,
          undetected_count: undetected,
          timeout_count: timeout,
          total_engines: total,
          flagged_vendors: flaggedVendors.slice(0, 20),
          reputation_score: safeInt(attrs.reputation, 0),
          total_votes: { harmless: safeInt(votes.harmless, 0), malicious: safeInt(votes.malicious, 0) },
          network: String(attrs.network || "N/A"),
          rir: String(attrs.regional_internet_registry || "N/A"),
          last_analysis_date: unixToIso(attrs.last_analysis_date),
          jarm: String(attrs.jarm || ""),
          ssl_cert_subject: String(cert.subject?.CN || ""),
          ssl_cert_issuer: String(cert.issuer?.O || cert.issuer?.CN || ""),
          tags: (attrs.tags || []).slice(0, 12).map(String),
          is_malicious: malicious >= 3 || (malicious >= 2 && suspicious >= 1),
          verdict_message: positives === 0
            ? "Nenhum fornecedor marcou este IP como malicioso"
            : `${malicious} malicioso(s) e ${suspicious} suspeito(s) de ${total} fornecedores`,
          country_code: countryCode,
          country_name: getCountryName(countryCode),
          asn_code: asnNum ? `AS ${asnNum}` : "N/A",
          asn_owner: asOwner,
          asn_full: asnNum ? `AS ${asnNum} (${asOwner})` : asOwner,
          source: "VirusTotal API v3"
        };
      } catch (err) {
        return { status: "error", ip: parsed.ip, message: `Falha VirusTotal: ${err.message}`, source: "VirusTotal API v3" };
      }
    });
  }

  // 2. AlienVault OTX (Chave ou Modo Público)
  async queryAlienVaultOtx(parsed, bypassCache = false, signal = null) {
    return this.cachedCall("alienvault_otx", parsed.ip, bypassCache, async () => {
      const indicatorType = parsed.address_format === "IPv6" ? "IPv6" : "IPv4";
      const url = `https://otx.alienvault.com/api/v1/indicators/${indicatorType}/${encodeURIComponent(parsed.ip)}/general`;
      const headers = { Accept: "application/json" };
      const sourceLabel = this.settings.otxApiKey ? "AlienVault OTX API" : "AlienVault OTX (Pública)";
      if (this.settings.otxApiKey) headers["X-OTX-API-KEY"] = this.settings.otxApiKey;

      try {
        const resp = await this.fetchWithRetry(url, { headers, signal });
        if (resp.status !== 200) {
          return handleHttpError(sourceLabel, parsed.ip, resp.status, resp.headers?.get?.("Retry-After") || "");
        }
        const data = await resp.json();
        const pulseInfo = data.pulse_info || {};
        const pulseCount = safeInt(pulseInfo.count, 0);
        const rawPulses = pulseInfo.pulses || [];

        const pulseNames = [];
        const pulseDetails = [];
        const tagsSeen = [];
        const malwareFamilies = [];
        const attackIds = [];
        const adversaries = [];

        for (const p of rawPulses.slice(0, 15)) {
          if (!p || typeof p !== "object") continue;
          const name = String(p.name || "").trim();
          if (name && pulseNames.length < 6) {
            pulseNames.push(name);
            pulseDetails.push({
              name,
              created: String(p.created || "").slice(0, 10),
              tlp: String(p.TLP || p.tlp || "").toUpperCase(),
              adversary: String(p.adversary || "").trim()
            });
          }
          const adv = String(p.adversary || "").trim();
          if (adv && !adversaries.includes(adv)) adversaries.push(adv);
          for (const mf of p.malware_families || []) {
            const mfName = typeof mf === "object" ? String(mf.display_name || mf.id || "").trim() : String(mf).trim();
            if (mfName && !malwareFamilies.includes(mfName)) malwareFamilies.push(mfName);
          }
          for (const aid of p.attack_ids || []) {
            const aidStr = typeof aid === "object" ? String(aid.id || aid.display_name || "").trim() : String(aid).trim();
            if (aidStr && !attackIds.includes(aidStr)) attackIds.push(aidStr);
          }
          for (const tag of p.tags || []) {
            const cleanTag = String(tag).trim();
            if (cleanTag && !tagsSeen.includes(cleanTag) && tagsSeen.length < 12) tagsSeen.push(cleanTag);
          }
        }

        const isWhitelisted = (data.validation || []).some(
          (v) => v && String(v.source || "").toLowerCase() === "whitelist"
        );
        const reputation = safeInt(data.reputation, 0);
        const countryCode = String(data.country_code || "N/A").toUpperCase();
        const rawAsn = String(data.asn || "").trim();
        let asnCode = "N/A";
        let asnOwner = "Não Identificado";
        if (rawAsn) {
          const [first, ...rest] = rawAsn.split(" ");
          if (first.toUpperCase().startsWith("AS")) {
            asnCode = `AS ${first.slice(2)}`;
            asnOwner = rest.join(" ").trim() || "Não Identificado";
          } else {
            asnOwner = rawAsn;
          }
        }

        return {
          status: "success",
          ip: parsed.ip,
          pulse_count: pulseCount,
          pulses: pulseNames,
          pulse_details: pulseDetails,
          tags: tagsSeen,
          malware_families: malwareFamilies.slice(0, 10),
          attack_ids: attackIds.slice(0, 12),
          adversaries: adversaries.slice(0, 6),
          reputation,
          is_whitelisted: isWhitelisted,
          city: String(data.city || ""),
          region: String(data.region || ""),
          latitude: data.latitude ?? null,
          longitude: data.longitude ?? null,
          is_malicious: !isWhitelisted && (pulseCount > 0 || reputation > 0),
          verdict_message: isWhitelisted
            ? "IP na whitelist (infraestrutura conhecida)"
            : pulseCount > 0
              ? `Presente em ${pulseCount} pulse(s) de ameaça no OTX`
              : "Nenhum pulse de ameaça registrado no OTX",
          country_code: countryCode,
          country_name: data.country_name || getCountryName(countryCode),
          asn_code: asnCode,
          asn_owner: asnOwner,
          source: sourceLabel
        };
      } catch (err) {
        return { status: "error", ip: parsed.ip, message: `Falha AlienVault OTX: ${err.message}`, source: sourceLabel };
      }
    });
  }

  // 3. AbuseIPDB v2
  async queryAbuseIpdb(parsed, bypassCache = false, signal = null) {
    return this.cachedCall("abuseipdb", parsed.ip, bypassCache, async () => {
      if (!this.settings.abuseipdbApiKey) {
        return {
          status: "unconfigured",
          ip: parsed.ip,
          message: "Adicione sua chave gratuita AbuseIPDB nas Opções da extensão.",
          source: "AbuseIPDB API v2"
        };
      }
      try {
        const url = `https://api.abuseipdb.com/api/v2/check?ipAddress=${encodeURIComponent(parsed.ip)}&maxAgeInDays=90&verbose=`;
        const resp = await this.fetchWithRetry(url, {
          headers: { Key: this.settings.abuseipdbApiKey, Accept: "application/json" },
          signal
        });
        if (resp.status !== 200) {
          return handleHttpError("AbuseIPDB API v2", parsed.ip, resp.status, resp.headers?.get?.("Retry-After") || "");
        }
        const payload = await resp.json();
        const data = payload.data || {};
        const confidence = safeInt(data.abuseConfidenceScore, 0);
        const totalReports = safeInt(data.totalReports, 0);
        const distinctUsers = safeInt(data.numDistinctUsers, 0);
        const countryCode = String(data.countryCode || "N/A").toUpperCase();

        const catCounts = {};
        const recentComments = [];
        for (const rep of (data.reports || []).slice(0, 50)) {
          if (!rep || typeof rep !== "object") continue;
          for (const catId of rep.categories || []) {
            const catName = ABUSEIPDB_CATEGORIES[safeInt(catId, -1)] || `Cat #${catId}`;
            catCounts[catName] = (catCounts[catName] || 0) + 1;
          }
          const comment = String(rep.comment || "").trim().replace(/\s+/g, " ");
          if (comment && recentComments.length < 4) recentComments.push(comment.slice(0, 160));
        }

        const topCategories = Object.entries(catCounts)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([name, count]) => `${name} (${count})`);

        return {
          status: "success",
          ip: parsed.ip,
          abuse_confidence_score: confidence,
          total_reports: totalReports,
          num_distinct_users: distinctUsers,
          last_reported_at: String(data.lastReportedAt || "").slice(0, 19).replace("T", " "),
          is_whitelisted: Boolean(data.isWhitelisted),
          is_tor: Boolean(data.isTor),
          domain: String(data.domain || ""),
          hostnames: (data.hostnames || []).slice(0, 6).map(String),
          isp: data.isp || "Não Identificado",
          usage_type: data.usageType || "N/A",
          top_categories: topCategories,
          recent_comments: recentComments,
          is_malicious: confidence >= 25,
          country_code: countryCode,
          country_name: data.countryName || getCountryName(countryCode),
          source: "AbuseIPDB API v2"
        };
      } catch (err) {
        return { status: "error", ip: parsed.ip, message: `Falha AbuseIPDB: ${err.message}`, source: "AbuseIPDB API v2" };
      }
    });
  }

  // 4. GreyNoise Community API v3
  async queryGreyNoise(parsed, bypassCache = false, signal = null) {
    if (parsed.address_format !== "IPv4") {
      return { status: "skipped", ip: parsed.ip, message: "GreyNoise aceita apenas endereços IPv4.", source: "GreyNoise Community API" };
    }
    return this.cachedCall("greynoise", parsed.ip, bypassCache, async () => {
      const headers = { Accept: "application/json" };
      if (this.settings.greynoiseApiKey) headers.key = this.settings.greynoiseApiKey;

      try {
        const resp = await this.fetchWithRetry(
          `https://api.greynoise.io/v3/community/${encodeURIComponent(parsed.ip)}`,
          { headers, signal }
        );
        if (resp.status === 200) {
          const data = await resp.json();
          let classification = String(data.classification || "unknown").toLowerCase();
          const riot = Boolean(data.riot);
          const noise = Boolean(data.noise);
          if (riot && classification === "unknown") classification = "benign";

          return {
            status: "success",
            ip: parsed.ip,
            noise,
            riot,
            classification,
            name: String(data.name || ""),
            last_seen: String(data.last_seen || ""),
            tags: [],
            link: String(data.link || `https://viz.greynoise.io/ip/${parsed.ip}`),
            is_malicious: classification === "malicious",
            message: String(data.message || classification),
            source: this.settings.greynoiseApiKey ? "GreyNoise Community API" : "GreyNoise Community (Pública)"
          };
        }
        if (resp.status === 404) {
          return {
            status: "success",
            ip: parsed.ip,
            noise: false,
            riot: false,
            classification: "unknown",
            name: "",
            last_seen: "",
            tags: [],
            link: `https://viz.greynoise.io/ip/${parsed.ip}`,
            is_malicious: false,
            message: "IP não observado nos sensores da GreyNoise.",
            source: "GreyNoise Community API"
          };
        }
        if (!this.settings.greynoiseApiKey && (resp.status === 401 || resp.status === 429)) {
          return {
            status: "unconfigured",
            ip: parsed.ip,
            message: "Cota pública atingida. Adicione sua chave gratuita GreyNoise nas Opções.",
            source: "GreyNoise Community API"
          };
        }
        return handleHttpError("GreyNoise Community API", parsed.ip, resp.status, resp.headers?.get?.("Retry-After") || "");
      } catch (err) {
        return { status: "error", ip: parsed.ip, message: `Falha GreyNoise: ${err.message}`, source: "GreyNoise Community API" };
      }
    });
  }

  // 5. IBM X-Force
  async queryXForce(parsed, bypassCache = false, signal = null) {
    return this.cachedCall("ibm_xforce", parsed.ip, bypassCache, async () => {
      if (!this.settings.xforceApiKey || !this.settings.xforceApiPassword) {
        return {
          status: "unconfigured",
          ip: parsed.ip,
          message: "Configure API Key e Password IBM X-Force nas Opções da extensão.",
          source: "IBM X-Force Exchange API"
        };
      }
      try {
        const auth = btoa(`${this.settings.xforceApiKey}:${this.settings.xforceApiPassword}`);
        const resp = await this.fetchWithRetry(
          `https://api.xforce.ibmcloud.com/api/ipr/${encodeURIComponent(parsed.ip)}`,
          { headers: { Authorization: `Basic ${auth}`, Accept: "application/json" }, signal }
        );
        if (resp.status !== 200) {
          return handleHttpError("IBM X-Force Exchange API", parsed.ip, resp.status, resp.headers?.get?.("Retry-After") || "");
        }
        const data = await resp.json();
        const score = Number(data.score || 0);
        const categories = Object.entries(data.cats || {}).map(([cat, perc]) => `${cat} (${perc}%)`);
        const geo = data.geo || {};
        const cc = String(geo.countrycode || "N/A").toUpperCase();

        return {
          status: "success",
          ip: parsed.ip,
          risk_score: score,
          is_malicious: score >= 5.0,
          categories: categories.length ? categories : ["Sem categorias registradas"],
          country_code: cc,
          country_name: geo.country || getCountryName(cc),
          reason: String(data.reason || ""),
          source: "IBM X-Force Exchange API"
        };
      } catch (err) {
        return { status: "error", ip: parsed.ip, message: `Falha IBM X-Force: ${err.message}`, source: "IBM X-Force Exchange API" };
      }
    });
  }

  // 6. Shodan InternetDB (Pública HTTPS)
  async queryShodanInternetDb(parsed, bypassCache = false, signal = null) {
    if (parsed.address_format !== "IPv4") {
      return { status: "skipped", ip: parsed.ip, message: "Shodan InternetDB suporta apenas IPv4.", source: "Shodan InternetDB" };
    }
    return this.cachedCall("shodan_internetdb", parsed.ip, bypassCache, async () => {
      try {
        const resp = await this.fetchWithRetry(
          `https://internetdb.shodan.io/${encodeURIComponent(parsed.ip)}`,
          { headers: { Accept: "application/json" }, signal }
        );
        if (resp.status === 200) {
          const data = await resp.json();
          const vulns = data.vulns || [];
          const tags = data.tags || [];
          const riskyTags = new Set(["compromised", "malware", "doublepulsar", "tor"]);
          const hasRisky = tags.some((t) => riskyTags.has(String(t).toLowerCase()));
          return {
            status: "success",
            ip: parsed.ip,
            ports: data.ports || [],
            vulns,
            cpes: (data.cpes || []).slice(0, 12),
            tags,
            hostnames: (data.hostnames || []).slice(0, 8),
            is_malicious: vulns.length > 0 || hasRisky,
            source: "Shodan InternetDB"
          };
        }
        if (resp.status === 404) {
          return {
            status: "success",
            ip: parsed.ip,
            ports: [],
            vulns: [],
            cpes: [],
            tags: [],
            hostnames: [],
            is_malicious: false,
            message: "Nenhuma porta aberta ou CVE indexada no Shodan InternetDB.",
            source: "Shodan InternetDB"
          };
        }
        return handleHttpError("Shodan InternetDB", parsed.ip, resp.status);
      } catch (err) {
        return { status: "error", ip: parsed.ip, message: `Falha Shodan: ${err.message}`, source: "Shodan InternetDB" };
      }
    });
  }

  // 7. RDAP Oficial (Pública HTTPS)
  async queryRdap(parsed, bypassCache = false, signal = null) {
    return this.cachedCall("rdap", parsed.ip, bypassCache, async () => {
      try {
        const resp = await this.fetchWithRetry(
          `https://rdap.org/ip/${encodeURIComponent(parsed.ip)}`,
          { headers: { Accept: "application/rdap+json, application/json" }, signal }
        );
        if (resp.status !== 200) {
          return handleHttpError("RDAP", parsed.ip, resp.status);
        }
        const data = await resp.json();
        const { orgName, abuseEmail, countryHint } = collectRdapEntities(data.entities);
        const finalOrg = orgName || data.name || "Não Identificado";
        let cc = String(data.country || "").trim().toUpperCase();
        if (!cc && countryHint.length === 2) cc = countryHint.toUpperCase();
        cc = cc || "N/A";

        const cidrs = [];
        for (const entry of data.cidr0_cidrs || []) {
          const prefix = entry?.v4prefix || entry?.v6prefix;
          if (prefix && entry.length !== undefined) cidrs.push(`${prefix}/${entry.length}`);
        }

        let regDate = "";
        let changedDate = "";
        for (const ev of data.events || []) {
          const action = String(ev?.eventAction || "").toLowerCase();
          const dateStr = String(ev?.eventDate || "").slice(0, 10);
          if (action === "registration" && dateStr) regDate = dateStr;
          else if (action === "last changed" && dateStr) changedDate = dateStr;
        }

        return {
          status: "success",
          ip: parsed.ip,
          network_name: String(data.name || "N/A"),
          handle: String(data.handle || "N/A"),
          cidr: cidrs.length ? cidrs.join(", ") : String(data.handle || "N/A"),
          start_address: String(data.startAddress || ""),
          end_address: String(data.endAddress || ""),
          network_type: String(data.type || ""),
          status_flags: (data.status || []).slice(0, 5).map(String),
          registration_date: regDate,
          last_changed_date: changedDate,
          abuse_email: abuseEmail,
          country_code: cc,
          country_name: cc !== "N/A" ? getCountryName(cc) : (countryHint || "N/A"),
          asn_owner: finalOrg,
          source: "RDAP"
        };
      } catch (err) {
        return { status: "error", ip: parsed.ip, message: `Falha RDAP: ${err.message}`, source: "RDAP" };
      }
    });
  }

  // 8. Geolocalização & Rede (Cascata HTTPS 4 Níveis)
  async queryGeolocation(parsed, bypassCache = false, signal = null) {
    return this.cachedCall("geolocation", parsed.ip, bypassCache, async () => {
      // Nível 1: IPLocation.net v2 (se chave configurada)
      if (this.settings.iplocationApiKey) {
        try {
          const resp = await this.fetchWithRetry("https://api.iplocation.net/v2/ip-location", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${this.settings.iplocationApiKey}`,
              "Content-Type": "application/json",
              Accept: "application/json"
            },
            body: JSON.stringify({ ip: parsed.ip }),
            timeoutMs: 6000,
            retries: 1,
            signal
          });
          if (resp.status === 200) {
            const data = await resp.json();
            const cc = String(data.country_code || "").trim().toUpperCase();
            if (cc && cc !== "N/A" && cc !== "-") {
              const hasCoords = data.latitude != null && data.longitude != null && data.latitude !== "-";
              return {
                status: "success",
                ip: parsed.ip,
                country_code: cc,
                country_name: getCountryName(cc),
                region: String(data.region_name || data.region || "").replace(/^-$/, ""),
                city: String(data.city_name || data.city || "").replace(/^-$/, ""),
                latitude: hasCoords ? data.latitude : null,
                longitude: hasCoords ? data.longitude : null,
                maps_link: hasCoords ? `https://www.google.com/maps?q=${data.latitude},${data.longitude}` : "",
                isp: String(data.isp || "Não Identificado"),
                asn_code: data.asn ? `AS ${data.asn}` : "N/A",
                asn_owner: String(data.as || data.isp || "Não Identificado"),
                domain: String(data.domain || ""),
                timezone: String(data.time_zone || ""),
                is_proxy: Boolean(data.is_proxy),
                is_hosting: false,
                is_mobile: false,
                is_malicious: false,
                source: "IPLocation.net API v2"
              };
            }
          }
        } catch {}
      }

      // Nível 2: ipwho.is (HTTPS gratuito IPv4/IPv6 com ASN/ISP/Org)
      try {
        const resp = await this.fetchWithRetry(`https://ipwho.is/${encodeURIComponent(parsed.ip)}`, {
          headers: { Accept: "application/json" },
          timeoutMs: 6000,
          retries: 1,
          signal
        });
        if (resp.status === 200) {
          const data = await resp.json();
          if (data.success) {
            const cc = String(data.country_code || "N/A").toUpperCase();
            const conn = data.connection || {};
            const tz = data.timezone || {};
            const hasCoords = data.latitude != null && data.longitude != null;
            return {
              status: "success",
              ip: parsed.ip,
              country_code: cc,
              country_name: data.country || getCountryName(cc),
              region: String(data.region || ""),
              city: String(data.city || ""),
              latitude: hasCoords ? data.latitude : null,
              longitude: hasCoords ? data.longitude : null,
              maps_link: hasCoords ? `https://www.google.com/maps?q=${data.latitude},${data.longitude}` : "",
              isp: String(conn.isp || conn.org || "Não Identificado"),
              asn_code: conn.asn ? `AS ${conn.asn}` : "N/A",
              asn_owner: String(conn.org || conn.isp || "Não Identificado"),
              domain: String(conn.domain || ""),
              timezone: String(tz.id || ""),
              is_proxy: false,
              is_hosting: false,
              is_mobile: false,
              is_malicious: false,
              source: "ipwho.is (Geolocalização)"
            };
          }
        }
      } catch {}

      // Nível 3: freeipapi.com (HTTPS com detecção de Proxy)
      try {
        const resp = await this.fetchWithRetry(`https://freeipapi.com/api/json/${encodeURIComponent(parsed.ip)}`, {
          headers: { Accept: "application/json" },
          timeoutMs: 6000,
          retries: 0,
          signal
        });
        if (resp.status === 200) {
          const data = await resp.json();
          const cc = String(data.countryCode || "").trim().toUpperCase();
          if (cc && cc !== "N/A" && cc !== "-") {
            const hasCoords = data.latitude != null && data.longitude != null;
            return {
              status: "success",
              ip: parsed.ip,
              country_code: cc,
              country_name: data.countryName || getCountryName(cc),
              region: String(data.regionName || ""),
              city: String(data.cityName || ""),
              latitude: hasCoords ? data.latitude : null,
              longitude: hasCoords ? data.longitude : null,
              maps_link: hasCoords ? `https://www.google.com/maps?q=${data.latitude},${data.longitude}` : "",
              isp: "Não Identificado",
              asn_code: "N/A",
              asn_owner: "Não Identificado",
              domain: "",
              timezone: String(data.timeZone || ""),
              is_proxy: Boolean(data.isProxy),
              is_hosting: false,
              is_mobile: false,
              is_malicious: false,
              source: "FreeIPAPI (Geolocalização)"
            };
          }
        }
      } catch {}

      // Nível 4: ipapi.co (HTTPS fallback extra)
      try {
        const resp = await this.fetchWithRetry(`https://ipapi.co/${encodeURIComponent(parsed.ip)}/json/`, {
          headers: { Accept: "application/json" },
          timeoutMs: 5000,
          retries: 0,
          signal
        });
        if (resp.status === 200) {
          const data = await resp.json();
          const cc = String(data.country_code || "").trim().toUpperCase();
          if (cc && !data.error) {
            const hasCoords = data.latitude != null && data.longitude != null;
            return {
              status: "success",
              ip: parsed.ip,
              country_code: cc,
              country_name: data.country_name || getCountryName(cc),
              region: String(data.region || ""),
              city: String(data.city || ""),
              latitude: hasCoords ? data.latitude : null,
              longitude: hasCoords ? data.longitude : null,
              maps_link: hasCoords ? `https://www.google.com/maps?q=${data.latitude},${data.longitude}` : "",
              isp: String(data.org || "Não Identificado"),
              asn_code: data.asn ? `AS ${String(data.asn).replace(/^AS/i, "")}` : "N/A",
              asn_owner: String(data.org || "Não Identificado"),
              domain: "",
              timezone: String(data.timezone || ""),
              is_proxy: false,
              is_hosting: false,
              is_mobile: false,
              is_malicious: false,
              source: "ipapi.co (Geolocalização)"
            };
          }
        }
      } catch {}

      return {
        status: "error",
        ip: parsed.ip,
        message: "Todos os provedores de geolocalização falharam.",
        source: "Geolocalização"
      };
    });
  }

  // 9. StopForumSpam (Pública HTTPS)
  async queryStopForumSpam(parsed, bypassCache = false, signal = null) {
    return this.cachedCall("stopforumspam", parsed.ip, bypassCache, async () => {
      try {
        const resp = await this.fetchWithRetry(
          `https://api.stopforumspam.org/api?ip=${encodeURIComponent(parsed.ip)}&json`,
          { headers: { Accept: "application/json" }, timeoutMs: 6000, retries: 1, signal }
        );
        if (resp.status !== 200) {
          return handleHttpError("StopForumSpam API", parsed.ip, resp.status);
        }
        const data = await resp.json();
        if (data.success) {
          const info = data.ip || {};
          const appears = Boolean(info.appears);
          const frequency = safeInt(info.frequency, 0);
          const confidence = Number(info.confidence || 0);
          const blacklisted = Boolean(info.blacklisted);
          return {
            status: "success",
            ip: parsed.ip,
            appears,
            frequency,
            confidence: Math.round(confidence * 10) / 10,
            last_seen: String(info.lastseen || ""),
            blacklisted,
            is_malicious: blacklisted || (appears && (confidence >= 50 || frequency >= 5)),
            message: appears
              ? `Listado com ${frequency} ocorrência(s) (confiança ${confidence.toFixed(1)}%)`
              : "Nenhuma ocorrência de spam/bot registrada.",
            source: "StopForumSpam API"
          };
        }
        return { status: "error", ip: parsed.ip, message: "Resposta inesperada do StopForumSpam.", source: "StopForumSpam API" };
      } catch (err) {
        return { status: "error", ip: parsed.ip, message: `Falha StopForumSpam: ${err.message}`, source: "StopForumSpam API" };
      }
    });
  }

  computeWeightedRisk(providers) {
    let score = 0;
    const reasons = [];
    const flaggedBy = [];
    const whitelistedBy = [];

    const vt = providers.virustotal || {};
    const otx = providers.alienvault_otx || {};
    const abuse = providers.abuseipdb || {};
    const gn = providers.greynoise || {};
    const xf = providers.ibm_xforce || {};
    const shodan = providers.shodan_internetdb || {};
    const geo = providers.geolocation || {};
    const sfs = providers.stopforumspam || {};

    let strongMalicious = false;

    if (vt.status === "success") {
      const mal = safeInt(vt.malicious_count, 0);
      const susp = safeInt(vt.suspicious_count, 0);
      if (mal >= 5) {
        score += 65; strongMalicious = true; flaggedBy.push("virustotal");
        reasons.push(`VirusTotal: alta detecção (${mal} motores maliciosos)`);
      } else if (mal >= 3) {
        score += 50; strongMalicious = true; flaggedBy.push("virustotal");
        reasons.push(`VirusTotal: ${mal} motores maliciosos`);
      } else if (mal >= 1) {
        score += 22; flaggedBy.push("virustotal");
        reasons.push(`VirusTotal: detecção isolada (${mal} motor[es])`);
      } else if (susp >= 2) {
        score += 15; flaggedBy.push("virustotal");
        reasons.push(`VirusTotal: ${susp} motores suspeitos`);
      }
    }

    if (abuse.status === "success") {
      const conf = safeInt(abuse.abuse_confidence_score, 0);
      if (conf >= 75) {
        score += 55; strongMalicious = true; flaggedBy.push("abuseipdb");
        reasons.push(`AbuseIPDB: confiança alta de abuso (${conf}%)`);
      } else if (conf >= 25) {
        score += 30; flaggedBy.push("abuseipdb");
        reasons.push(`AbuseIPDB: confiança moderada (${conf}%)`);
      } else if (conf >= 10) {
        score += 10;
        reasons.push(`AbuseIPDB: relatos recentes (${conf}%)`);
      }
      if (abuse.is_tor) {
        score += 15;
        reasons.push("AbuseIPDB: nó de saída Tor");
      }
      if (abuse.is_whitelisted) whitelistedBy.push("AbuseIPDB");
    }

    if (otx.status === "success") {
      if (otx.is_whitelisted) {
        whitelistedBy.push("AlienVault OTX");
      } else {
        const pulses = safeInt(otx.pulse_count, 0);
        if (pulses >= 5) {
          score += 40; flaggedBy.push("alienvault_otx");
          reasons.push(`AlienVault OTX: presente em ${pulses} pulses`);
        } else if (pulses >= 1) {
          score += 22; flaggedBy.push("alienvault_otx");
          reasons.push(`AlienVault OTX: presente em ${pulses} pulse(s)`);
        }
      }
    }

    if (gn.status === "success") {
      const cls = String(gn.classification || "").toLowerCase();
      if (gn.riot) whitelistedBy.push("GreyNoise RIOT");
      if (cls === "malicious") {
        score += 50; strongMalicious = true; flaggedBy.push("greynoise");
        reasons.push("GreyNoise: classificado como malicioso");
      } else if (gn.noise && cls !== "benign") {
        score += 15;
        reasons.push("GreyNoise: scanner ativo na internet (noise)");
      }
    }

    if (xf.status === "success") {
      const xscore = Number(xf.risk_score || 0);
      if (xscore >= 7.0) {
        score += 55; strongMalicious = true; flaggedBy.push("ibm_xforce");
        reasons.push(`IBM X-Force: score alto (${xscore})`);
      } else if (xscore >= 5.0) {
        score += 35; flaggedBy.push("ibm_xforce");
        reasons.push(`IBM X-Force: score elevado (${xscore})`);
      }
    }

    if (shodan.status === "success") {
      const vulns = shodan.vulns || [];
      const tags = new Set((shodan.tags || []).map((t) => String(t).toLowerCase()));
      if (vulns.length >= 3) {
        score += 30; flaggedBy.push("shodan_internetdb");
        reasons.push(`Shodan: ${vulns.length} CVEs expostas`);
      } else if (vulns.length >= 1) {
        score += 15; flaggedBy.push("shodan_internetdb");
        reasons.push(`Shodan: ${vulns.length} CVE(s) exposta(s)`);
      }
      if (tags.has("compromised") || tags.has("malware") || tags.has("doublepulsar")) {
        score += 35;
        if (!flaggedBy.includes("shodan_internetdb")) flaggedBy.push("shodan_internetdb");
        reasons.push("Shodan: tag crítica detectada");
      }
    }

    if (sfs.status === "success" && sfs.appears) {
      const sfsConf = Number(sfs.confidence || 0);
      const sfsFreq = safeInt(sfs.frequency, 0);
      if (sfs.blacklisted || sfsConf >= 70 || sfsFreq >= 20) {
        score += 28; flaggedBy.push("stopforumspam");
        reasons.push(`StopForumSpam: abuso recorrente (${sfsFreq}x, ${sfsConf.toFixed(0)}%)`);
      } else if (sfsConf >= 25 || sfsFreq >= 2) {
        score += 14; flaggedBy.push("stopforumspam");
        reasons.push(`StopForumSpam: ${sfsFreq} relato(s) de spam/bot`);
      }
    }

    if (geo.status === "success" && geo.is_proxy) {
      score += 10;
      reasons.push("Geolocalização: identificado como Proxy/VPN");
    }

    if (whitelistedBy.length > 0 && !strongMalicious) {
      const mitigation = 25 * whitelistedBy.length;
      if (score > 0) {
        reasons.push(`Mitigação de falso positivo: whitelist em ${whitelistedBy.join(", ")}`);
      }
      score = Math.max(0, score - mitigation);
    }

    score = Math.max(0, Math.min(100, score));

    let riskTier = "clean";
    let verdictLevel = "clean";
    if (score >= 75) { riskTier = "critical"; verdictLevel = "malicious"; }
    else if (score >= 50) { riskTier = "high"; verdictLevel = "malicious"; }
    else if (score >= 20) { riskTier = "medium"; verdictLevel = "suspicious"; }
    else if (score >= 1) { riskTier = "low"; verdictLevel = "clean"; }

    if (reasons.length === 0) {
      reasons.push("Nenhum indicador de ameaça relevante nas fontes consultadas");
    }

    return { score, verdictLevel, riskTier, reasons, flaggedBy, whitelistedBy };
  }

  async analyzeIp(rawIp, { bypassCache = false, signal = null } = {}) {
    let parsed;
    try {
      parsed = parseIpAddress(rawIp);
    } catch (err) {
      return {
        status: "error",
        ip: String(rawIp || ""),
        address_format: "Inválido",
        ip_parts: [],
        verdict_level: "error",
        risk_tier: "error",
        risk_score: 0,
        message: err.message,
        providers: {}
      };
    }

    if (!parsed.is_global) {
      return {
        status: "error",
        ip: parsed.ip,
        address_format: parsed.address_format,
        ip_parts: parsed.ip_parts,
        is_malicious: false,
        verdict_level: "error",
        risk_tier: "error",
        risk_score: 0,
        message: `IP não roteável publicamente (${parsed.scope_note}); consulta externa ignorada.`,
        providers: {}
      };
    }

    const [vt, otx, abuse, greynoise, xforce, shodan, rdap, geolocation, stopforumspam, rdnsRaw] = await Promise.all([
      this.safeRun(this.queryVirusTotal(parsed, bypassCache, signal), "VirusTotal", parsed.ip),
      this.safeRun(this.queryAlienVaultOtx(parsed, bypassCache, signal), "AlienVault OTX", parsed.ip),
      this.safeRun(this.queryAbuseIpdb(parsed, bypassCache, signal), "AbuseIPDB", parsed.ip),
      this.safeRun(this.queryGreyNoise(parsed, bypassCache, signal), "GreyNoise", parsed.ip),
      this.safeRun(this.queryXForce(parsed, bypassCache, signal), "IBM X-Force", parsed.ip),
      this.safeRun(this.queryShodanInternetDb(parsed, bypassCache, signal), "Shodan InternetDB", parsed.ip),
      this.safeRun(this.queryRdap(parsed, bypassCache, signal), "RDAP", parsed.ip),
      this.safeRun(this.queryGeolocation(parsed, bypassCache, signal), "Geolocalização", parsed.ip),
      this.safeRun(this.queryStopForumSpam(parsed, bypassCache, signal), "StopForumSpam", parsed.ip),
      this.lookupReverseDns(parsed, signal)
    ]);

    const providers = {
      virustotal: vt,
      alienvault_otx: otx,
      abuseipdb: abuse,
      greynoise,
      ibm_xforce: xforce,
      shodan_internetdb: shodan,
      stopforumspam,
      geolocation,
      rdap
    };

    const successfulSources = Object.entries(providers)
      .filter(([, r]) => r.status === "success")
      .map(([k]) => k);
    const staleSources = Object.entries(providers)
      .filter(([, r]) => r.status === "success" && r.stale)
      .map(([k]) => k);
    const attemptedSources = Object.entries(providers)
      .filter(([, r]) => r.status !== "unconfigured" && r.status !== "skipped")
      .map(([k]) => k);

    if (successfulSources.length === 0) {
      const errs = Object.entries(providers)
        .filter(([, r]) => r.status === "error" || r.status === "rate_limited")
        .map(([k, r]) => `${k}: ${r.message}`);
      return {
        status: "error",
        ip: parsed.ip,
        address_format: parsed.address_format,
        ip_parts: parsed.ip_parts,
        verdict_level: "error",
        risk_tier: "error",
        risk_score: 0,
        sources_succeeded: 0,
        sources_attempted: attemptedSources.length,
        message: "Nenhuma fonte respondeu com sucesso. " + errs.join(" | "),
        providers
      };
    }

    const { score, verdictLevel, riskTier, reasons, flaggedBy, whitelistedBy } = this.computeWeightedRisk(providers);

    let reverseDns = rdnsRaw;
    if (!reverseDns && shodan.status === "success" && shodan.hostnames?.length) {
      reverseDns = shodan.hostnames[0];
    }

    const pickField = (list, fn) => {
      for (const res of list) {
        if (res.status === "success") {
          const val = fn(res);
          if (val && val !== "N/A" && val !== "Não Identificado") return val;
        }
      }
      return null;
    };

    const countryCode = pickField([geolocation, vt, otx, abuse, xforce, rdap], (r) => r.country_code) || "N/A";
    const countryName = getCountryName(countryCode);
    const asnCode = pickField([vt, otx, geolocation], (r) => r.asn_code) || "N/A";
    const asnOwner = pickField([vt, otx, abuse, geolocation, rdap], (r) => r.asn_owner || r.isp) || "Não Identificado";

    const locParts = [];
    const city = (geolocation.status === "success" && geolocation.city) || (otx.status === "success" && otx.city) || "";
    const region = (geolocation.status === "success" && geolocation.region) || (otx.status === "success" && otx.region) || "";
    if (city) locParts.push(city);
    if (region && region !== city) locParts.push(region);
    if (countryName && countryName !== "N/A") locParts.push(`${countryName} (${countryCode})`);
    const locationSummary = locParts.length ? locParts.join(", ") : "N/A";

    const abuseContact = rdap.status === "success" ? (rdap.abuse_email || "") : "";

    const verdictParts = [];
    let detections = "N/A";
    if (vt.status === "success") {
      detections = vt.detections || "N/A";
      verdictParts.push(`VT ${detections}`);
    }
    if (abuse.status === "success") {
      verdictParts.push(`AbuseIPDB ${abuse.abuse_confidence_score}% (${abuse.total_reports} rel.)`);
      if (detections === "N/A") detections = `${abuse.abuse_confidence_score}% (${abuse.total_reports} rel.)`;
    }
    if (otx.status === "success") {
      verdictParts.push(`OTX ${otx.pulse_count} pulse(s)${otx.is_whitelisted ? " (whitelist)" : ""}`);
      if (detections === "N/A") detections = `${otx.pulse_count} pulse(s)`;
    }
    if (greynoise.status === "success") {
      verdictParts.push(`GreyNoise: ${greynoise.riot ? "RIOT" : greynoise.classification}`);
    }
    if (xforce.status === "success") {
      verdictParts.push(`X-Force ${xforce.risk_score}`);
    }
    if (shodan.status === "success") {
      verdictParts.push(`Shodan: ${(shodan.ports || []).length} porta(s), ${(shodan.vulns || []).length} CVE(s)`);
      if (detections === "N/A") detections = `${(shodan.vulns || []).length} CVE(s)`;
    }
    if (stopforumspam.status === "success" && stopforumspam.appears) {
      verdictParts.push(`SFS: ${stopforumspam.frequency}x (${stopforumspam.confidence}%)`);
    }

    return {
      status: "success",
      ip: parsed.ip,
      address_format: parsed.address_format,
      ip_parts: parsed.ip_parts,
      reverse_dns: reverseDns,
      detections,
      risk_score: score,
      risk_tier: riskTier,
      verdict_level: verdictLevel,
      is_malicious: verdictLevel === "malicious",
      flagged_by: flaggedBy,
      whitelisted_by: whitelistedBy,
      risk_reasons: reasons,
      verdict_message: verdictParts.length ? verdictParts.join(" | ") : "Consultado via RDAP/Geolocalização",
      country_code: countryCode,
      country_name: countryName,
      location_summary: locationSummary,
      asn_code: asnCode,
      asn_owner: asnOwner,
      abuse_contact: abuseContact,
      sources_succeeded: successfulSources.length,
      sources_attempted: attemptedSources.length,
      stale_sources: staleSources,
      source: `Standalone OSINT (${successfulSources.length}/${attemptedSources.length} fontes)`,
      providers
    };
  }
}
