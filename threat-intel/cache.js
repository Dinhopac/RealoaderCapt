const CACHE_STORAGE_KEY = "ti_reputation_cache_v1";
const MAX_CACHE_ENTRIES = 600;

function formatUtcTimestamp(ms) {
  if (!ms || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

export class ExtensionTTLCache {
  constructor({ defaultTtlMs = 6 * 3600 * 1000, staleMaxAgeMs = 7 * 24 * 3600 * 1000, storageAdapter = null } = {}) {
    this.defaultTtlMs = Math.max(60_000, defaultTtlMs);
    this.staleMaxAgeMs = Math.max(this.defaultTtlMs, staleMaxAgeMs);
    this._memoryStore = {};
    this._loaded = false;
    this._storage = storageAdapter || (
      typeof chrome !== "undefined" && chrome.storage?.local ? chrome.storage.local : null
    );
  }

  async _ensureLoaded() {
    if (this._loaded) return;
    if (this._storage) {
      try {
        const res = await this._storage.get({ [CACHE_STORAGE_KEY]: {} });
        const raw = res[CACHE_STORAGE_KEY];
        if (raw && typeof raw === "object") {
          this._memoryStore = raw;
        }
      } catch {
        this._memoryStore = {};
      }
    }
    this._loaded = true;
  }

  async _persist() {
    if (!this._storage) return;
    try {
      await this._storage.set({ [CACHE_STORAGE_KEY]: this._memoryStore });
    } catch {
      // Se exceder cota de storage, faz poda agressiva e tenta novamente
      this._prune(Math.floor(MAX_CACHE_ENTRIES / 2));
      try {
        await this._storage.set({ [CACHE_STORAGE_KEY]: this._memoryStore });
      } catch {}
    }
  }

  _key(provider, ip) {
    return `${provider}::${ip}`;
  }

  _prune(limit = MAX_CACHE_ENTRIES) {
    const now = Date.now();
    const entries = Object.entries(this._memoryStore);
    // Remove entradas além da janela stale primeiro
    for (const [k, entry] of entries) {
      const refTs = entry.cachedAt || entry.expiresAt || 0;
      if (now - refTs > this.staleMaxAgeMs) {
        delete this._memoryStore[k];
      }
    }
    const remaining = Object.entries(this._memoryStore);
    if (remaining.length > limit) {
      remaining.sort((a, b) => (a[1].cachedAt || 0) - (b[1].cachedAt || 0));
      const toRemove = remaining.length - limit;
      for (let i = 0; i < toRemove; i++) {
        delete this._memoryStore[remaining[i][0]];
      }
    }
  }

  async get(provider, ip) {
    await this._ensureLoaded();
    const entry = this._memoryStore[this._key(provider, ip)];
    if (!entry) return null;
    if (Date.now() >= entry.expiresAt) return null;
    return {
      ...entry.payload,
      cached: true,
      stale: false,
      cached_at: formatUtcTimestamp(entry.cachedAt)
    };
  }

  async getStale(provider, ip) {
    await this._ensureLoaded();
    const entry = this._memoryStore[this._key(provider, ip)];
    if (!entry) return null;
    const refTs = entry.cachedAt || entry.expiresAt || 0;
    if (Date.now() - refTs > this.staleMaxAgeMs) return null;
    return {
      ...entry.payload,
      cached: true,
      stale: true,
      cached_at: formatUtcTimestamp(entry.cachedAt)
    };
  }

  async set(provider, ip, data, ttlMs = null) {
    await this._ensureLoaded();
    const ttl = ttlMs == null ? this.defaultTtlMs : Math.max(1000, ttlMs);
    const now = Date.now();
    const clean = { ...data };
    delete clean.cached;
    delete clean.stale;
    delete clean.stale_reason;
    delete clean.cached_at;

    this._memoryStore[this._key(provider, ip)] = {
      payload: clean,
      cachedAt: now,
      expiresAt: now + ttl
    };
    this._prune();
    await this._persist();
  }

  async clearAll() {
    await this._ensureLoaded();
    const count = Object.keys(this._memoryStore).length;
    this._memoryStore = {};
    await this._persist();
    return count;
  }

  async stats() {
    await this._ensureLoaded();
    const now = Date.now();
    let total = 0;
    let valid = 0;
    for (const entry of Object.values(this._memoryStore)) {
      total += 1;
      if (entry.expiresAt > now) valid += 1;
    }
    return {
      total_entries: total,
      valid_entries: valid,
      stale_entries: Math.max(0, total - valid)
    };
  }
}
