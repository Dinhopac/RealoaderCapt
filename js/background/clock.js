(function (globalScope) {
  "use strict";

  const ALARM_PREFIX = "rc-reload:";
  const WATCHDOG_ALARM = "rc-watchdog";

  let nextWakeTimer = null;
  let processingDue = false;
  let pendingDueCheck = false;
  let internalStorageWrite = false;
  let mutationQueue = Promise.resolve();

  /**
   * Serializa todas as mutações sobre `monitors` no Service Worker para evitar race conditions
   * (lost updates entre ciclos do relógio, alertas do content script e ações do usuário).
   */
  function enqueueMonitorMutation(mutatorFn, options = {}) {
    const { silentInternal = true } = options;
    const job = mutationQueue.then(async () => {
      const data = await ReloaderCapt.getStorage(["monitors"]);
      const monitors = Array.isArray(data.monitors) ? data.monitors : [];
      const result = await mutatorFn(monitors);
      if (result && result.changed) {
        if (silentInternal) {
          await saveMonitorsInternal(monitors);
        } else {
          await ReloaderCapt.setStorage({ monitors });
        }
      }
      return { monitors, result };
    });
    mutationQueue = job.then(
      () => {},
      () => {}
    );
    return job;
  }

  function computeNextInterval(monitor) {
    let baseSec;
    if (monitor.randomInterval && monitor.minSec && monitor.maxSec) {
      const min = Math.ceil(Number(monitor.minSec));
      const max = Math.floor(Number(monitor.maxSec));
      if (max >= min && min >= 1) {
        baseSec = Math.floor(Math.random() * (max - min + 1)) + min;
      }
    }

    if (!baseSec) {
      const base = ReloaderCapt.safeNumber(monitor.intervalSec, 25, 1);
      if (monitor.antiBlockJitter === true) {
        const variation = Math.max(1, Math.round(base * 0.25));
        const min = Math.max(2, base - variation);
        const max = base + variation;
        baseSec = Math.floor(Math.random() * (max - min + 1)) + min;
      } else {
        baseSec = base;
      }
    }

    const cooldownLevel = ReloaderCapt.safeNumber(monitor.cooldownLevel, 0, 0);
    if (cooldownLevel > 0) {
      const multiplier = Math.min(16, Math.pow(2, cooldownLevel));
      return Math.min(600, Math.max(60, baseSec * multiplier));
    }

    return Math.max(1, baseSec);
  }

  function setupWatchdogAlarm() {
    if (!chrome.alarms) return;
    try {
      chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });
    } catch {
      try {
        // Fallback compatível com Chrome 102–119 (mínimo 1 minuto)
        chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 });
      } catch {
        // Ignorado durante reinicialização do Service Worker
      }
    }
  }

  function schedulePrecisionWake(monitors) {
    if (nextWakeTimer) {
      globalScope.clearTimeout(nextWakeTimer);
      nextWakeTimer = null;
    }

    const now = Date.now();
    let soonest = Infinity;

    for (const monitor of monitors) {
      if (monitor.status !== "running") continue;
      if (monitor.nextReloadAt && monitor.nextReloadAt < soonest) {
        soonest = monitor.nextReloadAt;
      }
    }

    if (!Number.isFinite(soonest)) return;

    const delayMs = Math.max(200, Math.min(30000, soonest - now + 40));
    nextWakeTimer = globalScope.setTimeout(() => {
      nextWakeTimer = null;
      processDueMonitors();
    }, delayMs);
  }

  function isInternalWrite() {
    return internalStorageWrite;
  }

  async function saveMonitorsInternal(monitors) {
    internalStorageWrite = true;
    try {
      await ReloaderCapt.setStorage({ monitors });
    } finally {
      // Pequeno atraso para absorver o evento assíncrono de storage.onChanged
      globalScope.setTimeout(() => {
        internalStorageWrite = false;
      }, 60);
    }
  }

  async function syncAlarms(monitorsInput) {
    const monitors = Array.isArray(monitorsInput)
      ? monitorsInput
      : (await ReloaderCapt.getStorage(["monitors"])).monitors || [];

    const now = Date.now();
    let changed = false;
    const desiredAlarmNames = new Set([WATCHDOG_ALARM]);

    for (const monitor of monitors) {
      if (monitor.status !== "running") continue;

      if (!monitor.nextReloadAt) {
        const seconds = computeNextInterval(monitor);
        monitor.nextReloadAt = now + seconds * 1000;
        changed = true;
      }

      const alarmName = `${ALARM_PREFIX}${monitor.id}`;
      desiredAlarmNames.add(alarmName);

      if (chrome.alarms) {
        try {
          chrome.alarms.create(alarmName, {
            when: Math.max(now + 1000, monitor.nextReloadAt)
          });
        } catch {
          // Ignorado se o alarme falhar
        }
      }
    }

    if (chrome.alarms) {
      try {
        const existing = await chrome.alarms.getAll();
        for (const alarm of existing) {
          if (
            alarm.name.startsWith(ALARM_PREFIX) &&
            !desiredAlarmNames.has(alarm.name)
          ) {
            await chrome.alarms.clear(alarm.name);
          }
        }
      } catch {
        // Ignorado
      }
    }

    if (changed) {
      await saveMonitorsInternal(monitors);
    }

    schedulePrecisionWake(monitors);
  }

  async function processDueMonitors(specificMonitorId = null) {
    if (processingDue) {
      pendingDueCheck = true;
      return;
    }
    processingDue = true;

    try {
      const { monitors, result } = await enqueueMonitorMutation((list) => {
        const now = Date.now();
        let changed = false;
        const due = [];

        for (const monitor of list) {
          if (monitor.status !== "running") continue;
          if (specificMonitorId && String(monitor.id) !== String(specificMonitorId)) {
            continue;
          }

          if (!monitor.nextReloadAt) {
            const seconds = computeNextInterval(monitor);
            monitor.nextReloadAt = now + seconds * 1000;
            changed = true;
            continue;
          }

          if (now >= monitor.nextReloadAt - 200) {
            const maxChecks = ReloaderCapt.safeNumber(monitor.maxChecks, 0, 0);
            const nextChecks = (Number(monitor.checks) || 0) + 1;

            if (maxChecks > 0 && nextChecks > maxChecks) {
              monitor.status = "paused";
              monitor.nextReloadAt = null;
              monitor.lastResult = `⏹ Limite de ${maxChecks} ciclos atingido`;
              changed = true;
              continue;
            }

            const seconds = computeNextInterval(monitor);
            monitor.checks = nextChecks;
            monitor.lastChecked = new Date().toLocaleTimeString();
            monitor.nextReloadAt = now + seconds * 1000;
            if (monitor.cooldownUntil && now >= monitor.cooldownUntil) {
              monitor.cooldownUntil = null;
            }
            changed = true;
            due.push({ ...monitor });
          }
        }

        return { changed, due };
      });

      await syncAlarms(monitors);
      await ReloaderCaptBackgroundBadge.update(monitors);

      for (const monitor of result?.due || []) {
        await ReloaderCaptBackgroundTabs.reloadMonitorTabNow(monitor);
      }
    } finally {
      processingDue = false;
      if (pendingDueCheck) {
        pendingDueCheck = false;
        processDueMonitors();
      }
    }
  }

  async function deferMonitorReload(monitorId, extraSeconds = 10, reason = "") {
    const { monitors, result } = await enqueueMonitorMutation((list) => {
      const monitor = list.find((m) => String(m.id) === String(monitorId));
      if (!monitor || monitor.status !== "running") return { changed: false };
      const now = Date.now();
      monitor.nextReloadAt = Math.max(monitor.nextReloadAt || now, now + extraSeconds * 1000);
      if (reason) monitor.lastResult = reason;
      return { changed: true };
    });
    if (result?.changed) {
      await syncAlarms(monitors);
    }
  }

  async function applyCaptchaCooldown(monitorId, reason) {
    const { monitors, result } = await enqueueMonitorMutation((list) => {
      const monitor = list.find((m) => String(m.id) === String(monitorId));
      if (!monitor || monitor.pauseOnCaptcha === false) return { changed: false, monitor: null };

      const now = Date.now();
      if (monitor.cooldownUntil && monitor.cooldownUntil > now + 5000) {
        return { changed: false, monitor };
      }

      const nextLevel = Math.min(4, (Number(monitor.cooldownLevel) || 0) + 1);
      monitor.cooldownLevel = nextLevel;
      const cooldownSec = computeNextInterval(monitor);
      monitor.cooldownUntil = now + cooldownSec * 1000;
      monitor.nextReloadAt = monitor.cooldownUntil;
      monitor.lastResult = `🛑 Cooldown anti-bloqueio (${reason || "Captcha/429"}): aguardando ${cooldownSec}s`;
      return { changed: true, monitor };
    });

    if (result?.changed) {
      await syncAlarms(monitors);
      await ReloaderCaptBackgroundBadge.update(monitors);
    }
    return result?.monitor || null;
  }

  async function clearCaptchaCooldown(monitorId) {
    const { monitors, result } = await enqueueMonitorMutation((list) => {
      const monitor = list.find((m) => String(m.id) === String(monitorId));
      if (!monitor || (!monitor.cooldownLevel && !monitor.cooldownUntil)) {
        return { changed: false };
      }
      monitor.cooldownLevel = 0;
      monitor.cooldownUntil = null;
      return { changed: true };
    });
    if (result?.changed) {
      await ReloaderCaptBackgroundBadge.update(monitors);
    }
  }

  function handleAlarm(alarm) {
    if (!alarm?.name) return;
    if (alarm.name === WATCHDOG_ALARM) {
      processDueMonitors();
      return;
    }
    if (alarm.name.startsWith(ALARM_PREFIX)) {
      const monitorId = alarm.name.slice(ALARM_PREFIX.length);
      processDueMonitors(monitorId);
    }
  }

  globalScope.ReloaderCaptBackgroundClock = Object.freeze({
    setupWatchdogAlarm,
    computeNextInterval,
    enqueueMonitorMutation,
    syncAlarms,
    processDueMonitors,
    deferMonitorReload,
    applyCaptchaCooldown,
    clearCaptchaCooldown,
    isInternalWrite,
    handleAlarm
  });
})(typeof globalThis !== "undefined" ? globalThis : self);
