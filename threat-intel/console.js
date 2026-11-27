import { ExtensionTTLCache } from "./cache.js";
import { StandaloneThreatIntelEngine } from "./engine.js";
import { expandIpInputs, loadSettings } from "./ip_utils.js";

const PROVIDER_LABELS = {
  virustotal: "VirusTotal v3",
  alienvault_otx: "AlienVault OTX",
  abuseipdb: "AbuseIPDB v2",
  greynoise: "GreyNoise",
  ibm_xforce: "IBM X-Force",
  shodan_internetdb: "Shodan InternetDB",
  stopforumspam: "StopForumSpam",
  geolocation: "Geolocalização & Rede",
  rdap: "RDAP"
};

const PORT_NAMES = {
  21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS",
  80: "HTTP", 110: "POP3", 143: "IMAP", 443: "HTTPS", 445: "SMB",
  993: "IMAPS", 995: "POP3S", 1433: "MSSQL", 3306: "MySQL", 3389: "RDP",
  5432: "PostgreSQL", 6379: "Redis", 8080: "HTTP-Alt", 8443: "HTTPS-Alt", 27017: "MongoDB"
};

const RISK_TIER_LABELS = {
  critical: "Crítico",
  high: "Alto",
  medium: "Médio",
  low: "Baixo",
  clean: "Limpo"
};

let settings = null;
let cache = null;
let engine = null;
let allResults = [];
let activeFilter = "all";
let searchQuery = "";
let expandedIps = new Set();
let maxBatchSize = 25;
let activeAbortController = null;

const ipInput = document.getElementById("ip-input");
const ipCounter = document.getElementById("ip-counter");
const bypassCacheChk = document.getElementById("bypass-cache");
const hideInactiveChk = document.getElementById("hide-inactive");
const scanBtn = document.getElementById("scan-btn");
const cancelBtn = document.getElementById("cancel-btn");
const clearBtn = document.getElementById("clear-btn");
const sampleBtn = document.getElementById("sample-btn");
const printBtn = document.getElementById("print-btn");
const exportJsonBtn = document.getElementById("export-json-btn");
const exportCsvBtn = document.getElementById("export-csv-btn");
const expandAllBtn = document.getElementById("expand-all-btn");
const toggleJsonBtn = document.getElementById("toggle-json-btn");
const clearCacheBtn = document.getElementById("clear-cache-btn");
const openOptionsBtn = document.getElementById("open-options-btn");
const statusBanner = document.getElementById("status-banner");
const providersStrip = document.getElementById("providers-strip");
const cacheMeta = document.getElementById("cache-meta");
const resultsTbody = document.getElementById("results-tbody");
const searchInput = document.getElementById("search-input");
const progressWrap = document.getElementById("progress-wrap");
const progressFill = document.getElementById("progress-fill");
const progressLabel = document.getElementById("progress-label");
const jsonPanel = document.getElementById("json-panel");
const jsonOutput = document.getElementById("json-output");
const copyJsonBtn = document.getElementById("copy-json-btn");
const closeJsonBtn = document.getElementById("close-json-btn");

function openOptionsPage() {
  if (typeof chrome !== "undefined" && chrome.runtime?.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  } else {
    window.open("options.html", "_blank");
  }
}

function setStatus(message, isError = false) {
  statusBanner.textContent = message;
  statusBanner.classList.toggle("error", Boolean(isError));
}

function updateProgress(done, total, visible = true) {
  progressWrap.classList.toggle("hidden", !visible);
  if (!visible) return;
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  progressFill.style.width = `${pct}%`;
  progressLabel.textContent = `${done} / ${total}`;
}

function updateIpCounter() {
  const expanded = expandIpInputs(ipInput.value, maxBatchSize);
  const count = expanded.totalDetected;
  const suffix = expanded.truncated ? ` (limitado a ${maxBatchSize})` : "";
  ipCounter.textContent = `${count} / ${maxBatchSize} IPs${suffix}`;
  ipCounter.classList.toggle("over-limit", expanded.truncated);
}

async function refreshStatusHeader() {
  settings = await loadSettings();
  maxBatchSize = Math.max(1, Math.min(50, Number(settings.maxBatchSize || 25)));
  cache = new ExtensionTTLCache({
    defaultTtlMs: (settings.cacheTtlHours || 6) * 3600 * 1000,
    staleMaxAgeMs: (settings.cacheStaleDays || 7) * 24 * 3600 * 1000
  });
  engine = new StandaloneThreatIntelEngine(settings, { cache });

  const stats = await cache.stats();
  cacheMeta.textContent = stats.stale_entries > 0
    ? `Cache local: ${stats.valid_entries} válido(s) · ${stats.stale_entries} fallback`
    : `Cache local: ${stats.valid_entries} registro(s)`;

  const label = document.createElement("span");
  label.className = "providers-label";
  label.textContent = "Fontes:";
  const nodes = [label];

  const modes = engine.getProviderModes();
  Object.entries(PROVIDER_LABELS).forEach(([key, name]) => {
    const mode = modes[key] || "off";
    const pill = document.createElement("span");
    const cls = mode === "api" ? " active" : mode === "public" ? " public" : " clickable";
    pill.className = `provider-pill${cls}`;

    if (mode === "api") {
      pill.title = `${name}: API oficial configurada`;
    } else if (mode === "public") {
      pill.title = `${name}: API pública gratuita ativa (sem chave necessária)`;
    } else {
      pill.title = `${name}: opcional — clique para adicionar sua chave gratuita nas Opções`;
      pill.addEventListener("click", openOptionsPage);
    }

    const dot = document.createElement("span");
    dot.className = "provider-dot";
    const text = document.createElement("span");
    text.textContent = mode === "off" ? `${name} (+ chave)` : name;
    pill.append(dot, text);
    nodes.push(pill);
  });

  providersStrip.replaceChildren(...nodes);
  updateIpCounter();
}

function classifyRow(item) {
  if (item.status !== "success") return "error";
  if (item.verdict_level === "malicious" || item.is_malicious) return "malicious";
  if (item.verdict_level === "suspicious") return "suspicious";
  return "clean";
}

function updateSummary() {
  const total = allResults.length;
  const malicious = allResults.filter((r) => classifyRow(r) === "malicious").length;
  const suspicious = allResults.filter((r) => classifyRow(r) === "suspicious").length;
  const clean = allResults.filter((r) => classifyRow(r) === "clean").length;
  const errors = allResults.filter((r) => classifyRow(r) === "error").length;

  document.getElementById("stat-total").textContent = String(total);
  document.getElementById("stat-malicious").textContent = String(malicious);
  document.getElementById("stat-suspicious").textContent = String(suspicious);
  document.getElementById("stat-clean").textContent = String(clean);
  document.getElementById("stat-errors").textContent = String(errors);

  const hasResults = total > 0;
  exportJsonBtn.disabled = !hasResults;
  exportCsvBtn.disabled = !hasResults;
  printBtn.disabled = !hasResults;
  expandAllBtn.disabled = !hasResults;
  toggleJsonBtn.disabled = !hasResults;
  updateExpandAllLabel();

  if (!jsonPanel.classList.contains("hidden")) {
    jsonOutput.textContent = JSON.stringify({ exported_at: new Date().toISOString(), results: allResults }, null, 2);
  }
}

function updateExpandAllLabel() {
  const allExpanded = allResults.length > 0 && allResults.every((r) => expandedIps.has(r.ip));
  expandAllBtn.textContent = allExpanded ? "Recolher todos" : "Expandir todos";
}

function createBadge(text, variant, title = "") {
  const el = document.createElement("span");
  el.className = `badge badge-${variant}`;
  el.textContent = text;
  if (title) el.title = title;
  return el;
}

function addKvLine(container, label, value) {
  if (value === undefined || value === null || value === "" || value === "N/A") return;
  const line = document.createElement("div");
  line.className = "provider-kv";
  const strong = document.createElement("strong");
  strong.textContent = `${label}: `;
  line.append(strong, document.createTextNode(String(value)));
  container.append(line);
}

function addLinkKvLine(container, label, href, linkText) {
  if (!href || href === "N/A") return;
  const line = document.createElement("div");
  line.className = "provider-kv";
  const strong = document.createElement("strong");
  strong.textContent = `${label}: `;
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = linkText || href;
  line.append(strong, a);
  container.append(line);
}

function addTagChips(container, label, items, variant = "", linkBuilder = null) {
  if (!Array.isArray(items) || items.length === 0) return;
  if (label) {
    const lbl = document.createElement("div");
    lbl.className = "provider-kv";
    const strong = document.createElement("strong");
    strong.textContent = `${label}:`;
    lbl.append(strong);
    container.append(lbl);
  }
  const wrap = document.createElement("div");
  wrap.className = "tag-list";
  items.slice(0, 14).forEach((item) => {
    const text = String(item);
    const chip = linkBuilder ? document.createElement("a") : document.createElement("span");
    chip.className = `tag-chip${variant ? ` ${variant}` : ""}`;
    chip.textContent = text;
    if (linkBuilder) {
      chip.href = linkBuilder(text);
      chip.target = "_blank";
      chip.rel = "noopener noreferrer";
    }
    wrap.append(chip);
  });
  container.append(wrap);
}

function formatPort(port) {
  const label = PORT_NAMES[Number(port)];
  return label ? `${port} (${label})` : String(port);
}

function buildProviderCard(providerKey, data) {
  const card = document.createElement("div");
  const st = data?.status || "error";
  card.className = `provider-card${st !== "success" ? " dimmed" : ""}`;

  const head = document.createElement("div");
  head.className = "provider-card-head";

  const title = document.createElement("span");
  title.className = "provider-card-title";
  title.textContent = PROVIDER_LABELS[providerKey] || providerKey;

  const cacheSuffix = data?.stale ? " · fallback" : data?.cached ? " · cache" : "";
  const staleTitle = data?.stale
    ? `Dado recuperado do cache persistente (${data.cached_at || "anterior"}). Motivo: ${data.stale_reason || "API indisponível"}`
    : "";

  let statusBadge;
  if (st === "success") {
    if (providerKey === "virustotal") {
      const mal = Number(data.malicious_count || 0);
      const susp = Number(data.suspicious_count || 0);
      if (mal >= 3) statusBadge = createBadge(`Malicioso (${mal})${cacheSuffix}`, "malicious", staleTitle);
      else if (mal >= 1 || susp >= 1) statusBadge = createBadge(`Atenção (${mal + susp})${cacheSuffix}`, "suspicious", staleTitle);
      else statusBadge = createBadge(`Limpo${cacheSuffix}`, "clean", staleTitle);
    } else if (providerKey === "greynoise" && data.riot) {
      statusBadge = createBadge(`RIOT · Confiável${cacheSuffix}`, "info", staleTitle);
    } else if (data.is_whitelisted) {
      statusBadge = createBadge(`Whitelist${cacheSuffix}`, "info", staleTitle);
    } else if (data.is_malicious) {
      statusBadge = createBadge(`Sinalizado${cacheSuffix}`, "malicious", staleTitle);
    } else if (data.stale) {
      statusBadge = createBadge("OK · fallback", "info", staleTitle);
    } else {
      statusBadge = createBadge(data.cached ? "OK · cache" : "OK", "clean");
    }
  } else if (st === "unconfigured" || st === "skipped") {
    statusBadge = createBadge(st === "unconfigured" ? "Sem chave" : "N/A", "muted");
  } else if (st === "rate_limited") {
    statusBadge = createBadge("Limite 429", "error");
  } else {
    statusBadge = createBadge(`Erro${data?.http_status ? ` ${data.http_status}` : ""}`, "error");
  }

  head.append(title, statusBadge);
  card.append(head);

  if (st !== "success") {
    addKvLine(card, "Detalhe", data?.message || "Indisponível");
    return card;
  }

  if (data.stale && data.cached_at) {
    addKvLine(card, "Origem", `Cache persistente (${data.cached_at})`);
  } else if (data.source) {
    addKvLine(card, "Fonte", data.source);
  }

  if (providerKey === "virustotal") {
    addKvLine(card, "Motores", `${data.detections} (Mal: ${data.malicious_count ?? 0} | Susp: ${data.suspicious_count ?? 0} | Limpo: ${data.harmless_count ?? 0})`);
    addKvLine(card, "Reputação / Votos", `${data.reputation_score ?? 0} (+${data.total_votes?.harmless ?? 0} / -${data.total_votes?.malicious ?? 0})`);
    addKvLine(card, "ASN", data.asn_full || data.asn_code);
    addKvLine(card, "Rede / RIR", `${data.network || "N/A"} · ${data.rir || "N/A"}`);
    addKvLine(card, "Última análise", data.last_analysis_date);
    if (data.ssl_cert_subject) addKvLine(card, "Certificado TLS", `${data.ssl_cert_subject}${data.ssl_cert_issuer ? ` (${data.ssl_cert_issuer})` : ""}`);
    if (data.jarm) addKvLine(card, "JARM", data.jarm.slice(0, 28) + "…");
    if (Array.isArray(data.flagged_vendors) && data.flagged_vendors.length > 0) {
      addTagChips(card, "Fornecedores que sinalizaram", data.flagged_vendors.map((v) => `${v.engine}: ${v.result}`), "danger");
    }
    addTagChips(card, "Tags", data.tags);
  } else if (providerKey === "alienvault_otx") {
    addKvLine(card, "Pulses", data.pulse_count);
    addKvLine(card, "Status", data.verdict_message);
    if (data.city || data.region) {
      const coords = data.latitude != null && data.longitude != null ? ` (${Number(data.latitude).toFixed(2)}, ${Number(data.longitude).toFixed(2)})` : "";
      addKvLine(card, "Localização", `${[data.city, data.region, data.country_code].filter(Boolean).join(", ")}${coords}`);
    }
    if (data.asn_code && data.asn_code !== "N/A") addKvLine(card, "ASN", `${data.asn_code} (${data.asn_owner})`);
    addTagChips(card, "Adversários", data.adversaries, "danger");
    addTagChips(card, "Malware", data.malware_families, "danger");
    if (Array.isArray(data.attack_ids) && data.attack_ids.length > 0) {
      addTagChips(card, "MITRE ATT&CK", data.attack_ids, "warn", (id) => `https://attack.mitre.org/techniques/${encodeURIComponent(id.replace(".", "/"))}/`);
    }
    if (Array.isArray(data.pulse_details) && data.pulse_details.length > 0) {
      const list = document.createElement("ul");
      list.className = "comment-list";
      data.pulse_details.slice(0, 4).forEach((p) => {
        const li = document.createElement("li");
        li.textContent = `${p.name}${p.created ? ` (${p.created})` : ""}${p.tlp ? ` [TLP:${p.tlp}]` : ""}`;
        list.append(li);
      });
      card.append(list);
    }
    addTagChips(card, "Tags", data.tags);
  } else if (providerKey === "abuseipdb") {
    addKvLine(card, "Confiança de abuso", `${data.abuse_confidence_score}%`);
    addKvLine(card, "Relatos (90d)", `${data.total_reports} relato(s) · ${data.num_distinct_users ?? 0} usuário(s)`);
    addKvLine(card, "ISP / Tipo", `${data.isp || "N/A"} · ${data.usage_type || "N/A"}`);
    addKvLine(card, "Domínio", data.domain);
    addKvLine(card, "Nó Tor / Whitelist", `${data.is_tor ? "Sim (Tor)" : "Não"} / ${data.is_whitelisted ? "Sim" : "Não"}`);
    addKvLine(card, "Último relato", data.last_reported_at);
    addTagChips(card, "Hostnames", data.hostnames);
    addTagChips(card, "Top categorias de abuso", data.top_categories, "warn");
    if (Array.isArray(data.recent_comments) && data.recent_comments.length > 0) {
      const ul = document.createElement("ul");
      ul.className = "comment-list";
      data.recent_comments.forEach((c) => {
        const li = document.createElement("li");
        li.textContent = c;
        ul.append(li);
      });
      card.append(ul);
    }
  } else if (providerKey === "greynoise") {
    addKvLine(card, "Classificação", data.classification);
    addKvLine(card, "Noise / RIOT", `${data.noise ? "Sim (scanner)" : "Não"} / ${data.riot ? "Sim (confiável)" : "Não"}`);
    addKvLine(card, "Organização", data.name);
    addKvLine(card, "Última observação", data.last_seen);
    addKvLine(card, "Observação", data.message);
    addLinkKvLine(card, "Visualizer", data.link, "Abrir no GreyNoise ↗");
  } else if (providerKey === "ibm_xforce") {
    addKvLine(card, "Risk Score", data.risk_score);
    addKvLine(card, "Categorias", (data.categories || []).join(", "));
    addKvLine(card, "Motivo", data.reason);
  } else if (providerKey === "shodan_internetdb") {
    addTagChips(card, `Portas expostas (${(data.ports || []).length})`, (data.ports || []).map(formatPort), "info");
    if (!data.ports?.length) addKvLine(card, "Portas", "Nenhuma indexada");
    addTagChips(card, `CVEs (${(data.vulns || []).length})`, data.vulns || [], "danger", (cve) => `https://nvd.nist.gov/vuln/detail/${encodeURIComponent(cve)}`);
    if (!data.vulns?.length) addKvLine(card, "CVEs", "Nenhuma vulnerabilidade indexada");
    addTagChips(card, "Hostnames", data.hostnames);
    addTagChips(card, "Softwares / CPEs", data.cpes);
    addTagChips(card, "Tags", data.tags, "warn");
  } else if (providerKey === "stopforumspam") {
    addKvLine(card, "Listado", data.appears ? "Sim" : "Não");
    addKvLine(card, "Ocorrências / Confiança", `${data.frequency ?? 0}x · ${data.confidence ?? 0}%`);
    addKvLine(card, "Última atividade", data.last_seen);
    addKvLine(card, "Resumo", data.message);
  } else if (providerKey === "geolocation") {
    const loc = [data.city, data.region, data.country_name ? `${data.country_name} (${data.country_code})` : ""].filter(Boolean).join(", ");
    addKvLine(card, "Localização", loc);
    addKvLine(card, "ISP / Organização", data.isp || data.asn_owner);
    addKvLine(card, "ASN", data.asn_code);
    addKvLine(card, "Fuso horário", data.timezone);
    const flags = [];
    if (data.is_proxy) flags.push("Proxy / VPN");
    if (data.is_hosting) flags.push("Hosting / Datacenter");
    if (data.is_mobile) flags.push("Rede Móvel");
    if (flags.length > 0) addTagChips(card, "Características de Rede", flags, data.is_proxy ? "warn" : "info");
    addLinkKvLine(card, "Mapa", data.maps_link, "Abrir no Google Maps ↗");
  } else if (providerKey === "rdap") {
    addKvLine(card, "Organização", data.asn_owner);
    addKvLine(card, "Rede / CIDR", `${data.network_name || "N/A"} (${data.cidr || "N/A"})`);
    if (data.start_address && data.end_address) addKvLine(card, "Faixa IP", `${data.start_address} – ${data.end_address}`);
    addKvLine(card, "Tipo de alocação", data.network_type);
    addKvLine(card, "Contato de Abuse", data.abuse_email);
    if (data.registration_date || data.last_changed_date) {
      addKvLine(card, "Registro / Atualização", `${data.registration_date || "N/A"} / ${data.last_changed_date || "N/A"}`);
    }
    addKvLine(card, "País", `${data.country_name || "N/A"} (${data.country_code || "N/A"})`);
    addTagChips(card, "Status", data.status_flags);
  }

  return card;
}

function buildDossierItem(label, value) {
  const box = document.createElement("div");
  box.className = "dossier-item";
  const lbl = document.createElement("span");
  lbl.className = "dossier-label";
  lbl.textContent = label;
  const val = document.createElement("span");
  val.className = "dossier-value";
  val.textContent = value || "—";
  box.append(lbl, val);
  return box;
}

function buildDetailRow(item) {
  const tr = document.createElement("tr");
  tr.className = "detail-row";
  const td = document.createElement("td");
  td.colSpan = 8;

  const header = document.createElement("div");
  header.className = "detail-header";
  const title = document.createElement("strong");
  title.className = "mono";
  title.textContent = `Dossiê técnico consolidado — ${item.ip}`;

  const links = document.createElement("div");
  links.className = "external-links";
  const encodedIp = encodeURIComponent(item.ip);
  [
    ["VirusTotal", `https://www.virustotal.com/gui/ip-address/${encodedIp}`],
    ["AlienVault OTX", `https://otx.alienvault.com/indicator/ip/${encodedIp}`],
    ["AbuseIPDB", `https://www.abuseipdb.com/check/${encodedIp}`],
    ["GreyNoise", `https://viz.greynoise.io/ip/${encodedIp}`],
    ["Shodan", `https://www.shodan.io/host/${encodedIp}`],
    ["Talos", `https://talosintelligence.com/reputation_center/lookup?search=${encodedIp}`]
  ].forEach(([label, href]) => {
    const a = document.createElement("a");
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = `${label} ↗`;
    links.append(a);
  });

  header.append(title, links);
  td.append(header);

  if (item.status === "success") {
    const coverage = item.sources_attempted
      ? `${item.sources_succeeded ?? 0}/${item.sources_attempted} fontes` +
        (item.stale_sources?.length ? ` (${item.stale_sources.length} fallback)` : "")
      : "—";

    const dossier = document.createElement("div");
    dossier.className = "dossier-summary";
    dossier.append(
      buildDossierItem("Reverse DNS (PTR)", item.reverse_dns || "Sem PTR"),
      buildDossierItem("Localização", item.location_summary || item.country_name || "N/A"),
      buildDossierItem("ASN / Organização", [item.asn_code !== "N/A" ? item.asn_code : "", item.asn_owner].filter(Boolean).join(" · ")),
      buildDossierItem("Contato de Abuse (RDAP)", item.abuse_contact || "Não informado"),
      buildDossierItem("Cobertura de Fontes", coverage),
      buildDossierItem("Whitelist / RIOT", item.whitelisted_by?.length ? item.whitelisted_by.join(", ") : "Não listado")
    );
    td.append(dossier);

    if (Array.isArray(item.risk_reasons) && item.risk_reasons.length > 0) {
      const reasonsBar = document.createElement("div");
      reasonsBar.className = "reasons-bar";
      item.risk_reasons.forEach((reason) => {
        const pill = document.createElement("span");
        pill.className = "reason-pill";
        pill.textContent = reason;
        reasonsBar.append(pill);
      });
      td.append(reasonsBar);
    }
  }

  const providers = item.providers || {};
  const hideInactive = hideInactiveChk.checked;
  const providerEntries = Object.entries(providers).filter(([, data]) => {
    if (!hideInactive) return true;
    const st = data?.status;
    if (st === "unconfigured" || st === "skipped") return false;
    if (st === "error" && (data?.http_status === 401 || data?.http_status === 403)) return false;
    return true;
  });

  if (providerEntries.length === 0) {
    const msg = document.createElement("div");
    msg.className = "provider-kv";
    msg.textContent = item.message || "Sem detalhes adicionais de provedores.";
    td.append(msg);
  } else {
    const grid = document.createElement("div");
    grid.className = "provider-grid";
    providerEntries.forEach(([key, data]) => {
      grid.append(buildProviderCard(key, data));
    });
    td.append(grid);
  }

  tr.append(td);
  return tr;
}

function buildScoreCell(item) {
  const td = document.createElement("td");
  if (item.status !== "success") {
    td.className = "mono";
    td.textContent = "—";
    return td;
  }
  const score = Number(item.risk_score ?? 0);
  const kind = classifyRow(item);
  const wrap = document.createElement("div");
  wrap.className = "score-wrap";
  const bar = document.createElement("div");
  bar.className = "score-bar";
  const fill = document.createElement("div");
  fill.className = `score-fill ${kind}`;
  fill.style.width = `${Math.max(4, Math.min(100, score))}%`;
  bar.append(fill);
  const num = document.createElement("span");
  num.className = "score-num";
  num.textContent = String(score);
  wrap.append(bar, num);
  td.append(wrap);
  return td;
}

function renderTable() {
  const filtered = allResults.filter((item) => {
    const kind = classifyRow(item);
    if (activeFilter !== "all" && kind !== activeFilter) return false;
    if (searchQuery) {
      const haystack = [
        item.ip, item.reverse_dns, item.location_summary, item.country_name,
        item.country_code, item.asn_code, item.asn_owner, item.verdict_message, item.message
      ].filter(Boolean).join(" ").toLowerCase();
      if (!haystack.includes(searchQuery)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 8;
    td.className = "empty-state";
    td.textContent = allResults.length === 0
      ? "Cole um ou mais IPs, blocos CIDR ou intervalos acima e clique em Analisar IPs."
      : "Nenhum resultado corresponde ao filtro selecionado.";
    tr.append(td);
    resultsTbody.replaceChildren(tr);
    return;
  }

  const fragment = document.createDocumentFragment();
  filtered.forEach((item) => {
    const kind = classifyRow(item);
    const isExpanded = expandedIps.has(item.ip);

    const tr = document.createElement("tr");
    tr.className = "result-row";
    tr.addEventListener("click", () => {
      if (expandedIps.has(item.ip)) expandedIps.delete(item.ip);
      else expandedIps.add(item.ip);
      updateExpandAllLabel();
      renderTable();
    });

    const tdIp = document.createElement("td");
    const ipWrap = document.createElement("span");
    ipWrap.className = "ip-cell";
    ipWrap.textContent = item.ip || "Inválido";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "copy-mini";
    copyBtn.title = "Copiar IP";
    copyBtn.textContent = "Copiar";
    copyBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      navigator.clipboard?.writeText(item.ip || "").then(() => {
        copyBtn.textContent = "Copiado";
        setTimeout(() => { copyBtn.textContent = "Copiar"; }, 1200);
      });
    });
    ipWrap.append(copyBtn);
    tdIp.append(ipWrap);
    if (item.reverse_dns) {
      const ptr = document.createElement("span");
      ptr.className = "rdns-sub";
      ptr.textContent = item.reverse_dns;
      tdIp.append(ptr);
    }

    const tdVerdict = document.createElement("td");
    const tierLabel = RISK_TIER_LABELS[item.risk_tier] || "";
    if (kind === "malicious") {
      tdVerdict.append(createBadge(tierLabel ? `Malicioso · ${tierLabel}` : "Malicioso", "malicious"));
    } else if (kind === "suspicious") {
      tdVerdict.append(createBadge("Suspeito · Médio", "suspicious"));
    } else if (kind === "clean") {
      const txt = item.whitelisted_by?.length ? "Limpo · Whitelist" : item.risk_tier === "low" ? "Baixo risco" : "Limpo";
      tdVerdict.append(createBadge(txt, "clean"));
    } else {
      tdVerdict.append(createBadge("Erro", "error"));
    }

    const tdScore = buildScoreCell(item);

    const tdDetections = document.createElement("td");
    tdDetections.className = "mono";
    tdDetections.textContent = item.detections || "—";

    const tdCountry = document.createElement("td");
    tdCountry.textContent = item.location_summary && item.location_summary !== "N/A" ? item.location_summary : (item.country_code || "—");

    const tdAsn = document.createElement("td");
    const asnText = [
      item.asn_code && item.asn_code !== "N/A" ? item.asn_code : "",
      item.asn_owner && item.asn_owner !== "Não Identificado" ? item.asn_owner : ""
    ].filter(Boolean).join(" · ");
    tdAsn.textContent = asnText || "—";

    const tdSummary = document.createElement("td");
    tdSummary.className = "verdict-text";
    tdSummary.textContent = item.status === "success" ? (item.verdict_message || "Consultado") : (item.message || "Falha na consulta");

    const tdExpand = document.createElement("td");
    const expandBtn = document.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "copy-mini";
    expandBtn.textContent = isExpanded ? "Ocultar ▲" : "Detalhes ▼";
    tdExpand.append(expandBtn);

    tr.append(tdIp, tdVerdict, tdScore, tdDetections, tdCountry, tdAsn, tdSummary, tdExpand);
    fragment.append(tr);

    if (isExpanded) fragment.append(buildDetailRow(item));
  });

  resultsTbody.replaceChildren(fragment);
}

async function runScan({ showJson = false } = {}) {
  await refreshStatusHeader();
  const expanded = expandIpInputs(ipInput.value, maxBatchSize);

  const invalidResults = expanded.invalidTokens.map((tok) => ({
    status: "error",
    ip: tok,
    address_format: "Inválido",
    ip_parts: [],
    verdict_level: "error",
    risk_tier: "error",
    risk_score: 0,
    message: `Endereço ou range inválido: '${tok}'.`,
    providers: {}
  }));

  const totalTargets = expanded.ips.length + invalidResults.length;
  if (totalTargets === 0) {
    setStatus("Informe pelo menos um endereço IPv4, IPv6, bloco CIDR ou intervalo.", true);
    return;
  }

  if (activeAbortController) activeAbortController.abort();
  activeAbortController = new AbortController();
  const signal = activeAbortController.signal;

  scanBtn.disabled = true;
  cancelBtn.classList.remove("hidden");
  allResults = [...invalidResults];
  expandedIps.clear();
  updateSummary();
  renderTable();
  updateProgress(allResults.length, totalTargets, true);
  setStatus(
    `Consultando ${expanded.ips.length} endereço(s) diretamente nas fontes OSINT...` +
    (expanded.truncated ? ` (Limitado a ${maxBatchSize} IPs)` : "")
  );

  // Pool de concorrência controlada (4 IPs em paralelo) para evitar HTTP 429
  const queue = [...expanded.ips];
  const workerCount = Math.min(4, queue.length);
  const bypassCache = bypassCacheChk.checked;

  const worker = async () => {
    while (queue.length > 0) {
      if (signal.aborted) return;
      const ip = queue.shift();
      if (!ip) return;
      const result = await engine.analyzeIp(ip, { bypassCache, signal });
      if (signal.aborted) return;
      allResults.push(result);
      allResults.sort((a, b) => Number(b.risk_score ?? -1) - Number(a.risk_score ?? -1));
      if (totalTargets <= 2 && result.ip) expandedIps.add(result.ip);
      updateProgress(allResults.length, totalTargets, true);
      updateSummary();
      renderTable();
    }
  };

  try {
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    const stats = await cache.stats();
    cacheMeta.textContent = stats.stale_entries > 0
      ? `Cache local: ${stats.valid_entries} válido(s) · ${stats.stale_entries} fallback`
      : `Cache local: ${stats.valid_entries} registro(s)`;

    if (showJson) {
      jsonPanel.classList.remove("hidden");
      jsonOutput.textContent = JSON.stringify({ exported_at: new Date().toISOString(), results: allResults }, null, 2);
    }

    if (signal.aborted) {
      setStatus(`Consulta cancelada (${allResults.length} resultado(s) parciais mantidos).`);
    } else {
      setStatus(
        `Coleta concluída para ${allResults.length} endereço(s).` +
        (expanded.truncated ? ` (Lote truncado em ${maxBatchSize} IPs)` : "") +
        ` Clique em uma linha para abrir o dossiê completo.`
      );
    }
  } finally {
    scanBtn.disabled = false;
    cancelBtn.classList.add("hidden");
    activeAbortController = null;
    setTimeout(() => updateProgress(0, 0, false), 1500);
  }
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function csvEscape(val) {
  return `"${String(val ?? "").replace(/"/g, '""')}"`;
}

function exportJson() {
  const dateTag = new Date().toISOString().slice(0, 10);
  downloadFile(
    `threat-intel-${dateTag}.json`,
    JSON.stringify({ exported_at: new Date().toISOString(), results: allResults }, null, 2),
    "application/json"
  );
}

function exportCsv() {
  const headers = [
    "ip", "reverse_dns", "status", "risk_tier", "verdict_level", "risk_score",
    "is_malicious", "detections", "location", "asn_code", "asn_owner",
    "abuse_contact", "sources_succeeded", "whitelisted_by", "flagged_by",
    "risk_reasons", "verdict_message"
  ];
  const rows = allResults.map((r) => [
    r.ip, r.reverse_dns ?? "", r.status, r.risk_tier ?? "", r.verdict_level ?? "",
    r.risk_score ?? "", r.is_malicious ?? "", r.detections ?? "",
    r.location_summary ?? r.country_name ?? "", r.asn_code ?? "",
    r.asn_owner ?? "", r.abuse_contact ?? "", r.sources_succeeded ?? "",
    Array.isArray(r.whitelisted_by) ? r.whitelisted_by.join(";") : "",
    Array.isArray(r.flagged_by) ? r.flagged_by.join(";") : "",
    Array.isArray(r.risk_reasons) ? r.risk_reasons.join(" | ") : "",
    r.status === "success" ? r.verdict_message : r.message
  ].map(csvEscape).join(","));

  const dateTag = new Date().toISOString().slice(0, 10);
  downloadFile(`threat-intel-${dateTag}.csv`, [headers.join(","), ...rows].join("\n"), "text/csv;charset=utf-8");
}

// Event listeners
ipInput.addEventListener("input", updateIpCounter);
ipInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
    ev.preventDefault();
    runScan();
  }
});

hideInactiveChk.addEventListener("change", renderTable);
openOptionsBtn.addEventListener("click", openOptionsPage);

expandAllBtn.addEventListener("click", () => {
  const allExpanded = allResults.length > 0 && allResults.every((r) => expandedIps.has(r.ip));
  if (allExpanded) expandedIps.clear();
  else allResults.forEach((r) => expandedIps.add(r.ip));
  updateExpandAllLabel();
  renderTable();
});

toggleJsonBtn.addEventListener("click", () => {
  const willShow = jsonPanel.classList.contains("hidden");
  jsonPanel.classList.toggle("hidden", !willShow);
  if (willShow) {
    jsonOutput.textContent = JSON.stringify({ exported_at: new Date().toISOString(), results: allResults }, null, 2);
  }
});

closeJsonBtn.addEventListener("click", () => jsonPanel.classList.add("hidden"));
copyJsonBtn.addEventListener("click", () => {
  navigator.clipboard?.writeText(jsonOutput.textContent || "").then(() => {
    copyJsonBtn.textContent = "Copiado!";
    setTimeout(() => { copyJsonBtn.textContent = "Copiar JSON"; }, 1200);
  });
});

printBtn.addEventListener("click", () => {
  allResults.forEach((r) => expandedIps.add(r.ip));
  updateExpandAllLabel();
  renderTable();
  window.print();
});

scanBtn.addEventListener("click", () => runScan());
cancelBtn.addEventListener("click", () => {
  if (activeAbortController) activeAbortController.abort();
});

clearCacheBtn.addEventListener("click", async () => {
  const removed = await cache.clearAll();
  await refreshStatusHeader();
  setStatus(`Cache local limpo (${removed} entrada(s) removidas).`);
});

clearBtn.addEventListener("click", () => {
  ipInput.value = "";
  allResults = [];
  expandedIps.clear();
  jsonPanel.classList.add("hidden");
  updateIpCounter();
  updateSummary();
  renderTable();
  setStatus("Pronto para nova consulta.");
});

sampleBtn.addEventListener("click", () => {
  ipInput.value = "8.8.8.8\n1.1.1.1\n185.220.101.1-3";
  updateIpCounter();
});

exportJsonBtn.addEventListener("click", exportJson);
exportCsvBtn.addEventListener("click", exportCsv);

document.querySelectorAll("[data-filter]").forEach((btn) => {
  btn.addEventListener("click", () => {
    activeFilter = btn.getAttribute("data-filter") || "all";
    document.querySelectorAll("[data-filter]").forEach((b) => b.classList.toggle("active", b === btn));
    renderTable();
  });
});

searchInput.addEventListener("input", () => {
  searchQuery = searchInput.value.trim().toLowerCase();
  renderTable();
});

// Recarrega chaves caso o usuário salve na aba de Opções
if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.ti_settings) {
      refreshStatusHeader();
    }
  });
}

// Inicialização e leitura de ?ips=...&view=json
(async function init() {
  await refreshStatusHeader();
  const params = new URLSearchParams(window.location.search);
  const urlIps = params.get("ips") || params.get("ip");
  const showJson = params.get("view") === "json";

  if (urlIps) {
    ipInput.value = urlIps;
    updateIpCounter();
    await runScan({ showJson });
  } else {
    updateSummary();
    renderTable();
  }
})();
