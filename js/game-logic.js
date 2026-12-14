/*
 * Meme lokura — lógica pura del juego (sin DOM ni almacenamiento).
 * Se puede cargar en el navegador (window.MemeLokuraLogic) y en Node
 * (module.exports) para las pruebas de tests/game-logic.test.js.
 */
(function (root, factory) {
  const data = typeof module !== 'undefined' && module.exports
    ? require('./data.js')
    : root.MemeLokuraData;
  const logic = factory(data);
  if (typeof module !== 'undefined' && module.exports) module.exports = logic;
  root.MemeLokuraLogic = logic;
})(typeof self !== 'undefined' ? self : this, function (DATA) {
  'use strict';

  const SAVE_VERSION = 1;
  const COST_GROWTH = 1.15;
  const PRESTIGE_DIVISOR = 250000; // risas de la partida para la 1.ª estrella viral
  const PRESTIGE_BONUS_PER_POINT = 0.10; // +10 % por estrella viral
  const BASE_OFFLINE = { efficiency: 0.5, capHours: 8 };
  const CRIT_MULTIPLIER = 7;

  function nowDefault() { return Date.now(); }

  function createInitialState(now) {
    const ts = typeof now === 'number' ? now : nowDefault();
    const generators = {};
    DATA.GENERATORS.forEach((g) => { generators[g.id] = 0; });
    return {
      version: SAVE_VERSION,
      risas: 0,
      totalRun: 0,
      totalLifetime: 0,
      clicks: 0,
      generators,
      upgrades: [],
      achievements: [],
      phrases: ['inicio'],
      prestigePoints: 0,
      prestigeCount: 0,
      stats: {
        playSeconds: 0,
        goldenMemes: 0,
        maxCombo: 0,
        startedAt: ts,
        lastSavedAt: ts
      },
      // Metadatos para sincronización entre plataformas (ver save-adapter.js).
      sync: {
        revision: 0, // sube con cada guardado local con cambios
        updatedAt: ts, // marca temporal del último cambio local (ms)
        lastSyncedAt: 0, // última sincronización correcta con la nube (ms)
        deviceId: null
      }
    };
  }

  function finiteNonNegative(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : (fallback || 0);
  }

  /** Fusiona una partida guardada con los valores por defecto y sanea tipos. */
  function sanitizeState(raw, now) {
    const base = createInitialState(now);
    if (!raw || typeof raw !== 'object') return base;
    const state = base;
    state.risas = finiteNonNegative(raw.risas);
    state.totalRun = finiteNonNegative(raw.totalRun);
    state.totalLifetime = Math.max(finiteNonNegative(raw.totalLifetime), state.totalRun);
    state.clicks = Math.floor(finiteNonNegative(raw.clicks));
    DATA.GENERATORS.forEach((g) => {
      state.generators[g.id] = Math.floor(finiteNonNegative(raw.generators && raw.generators[g.id]));
    });
    const validIds = (list, defs) => Array.isArray(list)
      ? list.filter((id) => defs.some((d) => d.id === id))
      : [];
    state.upgrades = validIds(raw.upgrades, DATA.UPGRADES);
    state.achievements = validIds(raw.achievements, DATA.ACHIEVEMENTS);
    state.phrases = Array.from(new Set(['inicio'].concat(validIds(raw.phrases, DATA.PHRASES))));
    state.prestigePoints = Math.floor(finiteNonNegative(raw.prestigePoints));
    state.prestigeCount = Math.floor(finiteNonNegative(raw.prestigeCount));
    const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
    state.stats.playSeconds = finiteNonNegative(stats.playSeconds);
    state.stats.goldenMemes = Math.floor(finiteNonNegative(stats.goldenMemes));
    state.stats.maxCombo = Math.floor(finiteNonNegative(stats.maxCombo));
    state.stats.startedAt = finiteNonNegative(stats.startedAt, state.stats.startedAt);
    state.stats.lastSavedAt = finiteNonNegative(stats.lastSavedAt, state.stats.lastSavedAt);
    const sync = raw.sync && typeof raw.sync === 'object' ? raw.sync : {};
    state.sync.revision = Math.floor(finiteNonNegative(sync.revision));
    state.sync.updatedAt = finiteNonNegative(sync.updatedAt, state.sync.updatedAt);
    state.sync.lastSyncedAt = finiteNonNegative(sync.lastSyncedAt);
    state.sync.deviceId = typeof sync.deviceId === 'string' ? sync.deviceId.slice(0, 64) : null;
    return state;
  }

  function ownedUpgrades(state) {
    return DATA.UPGRADES.filter((u) => state.upgrades.indexOf(u.id) !== -1);
  }

  function prestigeMultiplier(state) {
    return 1 + state.prestigePoints * PRESTIGE_BONUS_PER_POINT;
  }

  function globalMultiplier(state) {
    let mult = prestigeMultiplier(state);
    ownedUpgrades(state).forEach((u) => {
      if (u.type === 'global') mult *= u.multiplier;
    });
    return mult;
  }

  function generatorMultiplier(state, generatorId) {
    let mult = 1;
    ownedUpgrades(state).forEach((u) => {
      if (u.type === 'generator' && u.target === generatorId) mult *= u.multiplier;
    });
    return mult;
  }

  function generatorCost(state, generatorId, amount) {
    const def = DATA.GENERATORS.find((g) => g.id === generatorId);
    if (!def) return Infinity;
    const owned = state.generators[generatorId] || 0;
    const qty = Math.max(1, Math.floor(amount || 1));
    // Suma de la serie geométrica de costes crecientes.
    const first = def.baseCost * Math.pow(COST_GROWTH, owned);
    return Math.ceil(first * (Math.pow(COST_GROWTH, qty) - 1) / (COST_GROWTH - 1));
  }

  function maxAffordable(state, generatorId) {
    let qty = 0;
    while (qty < 1000 && generatorCost(state, generatorId, qty + 1) <= state.risas) qty += 1;
    return qty;
  }

  function productionPerSecond(state) {
    const global = globalMultiplier(state);
    return DATA.GENERATORS.reduce((sum, def) => {
      const count = state.generators[def.id] || 0;
      return sum + count * def.baseProduction * generatorMultiplier(state, def.id) * global;
    }, 0);
  }

  function generatorProduction(state, generatorId) {
    const def = DATA.GENERATORS.find((g) => g.id === generatorId);
    if (!def) return 0;
    const count = state.generators[generatorId] || 0;
    return count * def.baseProduction * generatorMultiplier(state, generatorId) * globalMultiplier(state);
  }

  function clickValue(state) {
    let value = 1;
    ownedUpgrades(state).forEach((u) => {
      if (u.type === 'click') value *= u.multiplier;
    });
    return value * globalMultiplier(state);
  }

  function critChance(state) {
    let chance = 0;
    ownedUpgrades(state).forEach((u) => {
      if (u.type === 'crit') chance += u.value;
    });
    return Math.min(0.5, chance);
  }

  function offlineSettings(state) {
    let settings = { efficiency: BASE_OFFLINE.efficiency, capHours: BASE_OFFLINE.capHours };
    ownedUpgrades(state).forEach((u) => {
      if (u.type === 'offline') {
        settings = {
          efficiency: Math.max(settings.efficiency, u.value.efficiency),
          capHours: Math.max(settings.capHours, u.value.capHours)
        };
      }
    });
    return settings;
  }

  function addRisas(state, amount) {
    const value = finiteNonNegative(amount);
    state.risas += value;
    state.totalRun += value;
    state.totalLifetime += value;
    return value;
  }

  function applyTick(state, seconds, frenzyMultiplier) {
    const secs = finiteNonNegative(seconds);
    const mult = finiteNonNegative(frenzyMultiplier, 1) || 1;
    return addRisas(state, productionPerSecond(state) * secs * mult);
  }

  /**
   * Ganancias sin conexión desde stats.lastSavedAt, con eficiencia y tope.
   * Devuelve { gained, secondsAway, cappedSeconds } y actualiza lastSavedAt.
   */
  function applyOfflineEarnings(state, now) {
    const ts = typeof now === 'number' ? now : nowDefault();
    const lastSaved = typeof state.stats.lastSavedAt === 'number'
      ? state.stats.lastSavedAt : ts;
    const awayMs = Math.max(0, ts - lastSaved);
    const secondsAway = awayMs / 1000;
    const settings = offlineSettings(state);
    const cappedSeconds = Math.min(secondsAway, settings.capHours * 3600);
    const gained = productionPerSecond(state) * cappedSeconds * settings.efficiency;
    if (gained > 0) addRisas(state, gained);
    state.stats.lastSavedAt = ts;
    return { gained, secondsAway, cappedSeconds, capHours: settings.capHours, efficiency: settings.efficiency };
  }

  function buyGenerator(state, generatorId, amount) {
    const qty = Math.max(1, Math.floor(amount || 1));
    const cost = generatorCost(state, generatorId, qty);
    if (!Number.isFinite(cost) || state.risas < cost) return { ok: false, cost };
    state.risas -= cost;
    state.generators[generatorId] = (state.generators[generatorId] || 0) + qty;
    return { ok: true, cost, quantity: qty };
  }

  function requirementMet(state, req) {
    if (!req) return true;
    switch (req.type) {
      case 'clicks': return state.clicks >= req.count;
      case 'generator': return (state.generators[req.id] || 0) >= req.count;
      case 'totalLifetime': return state.totalLifetime >= req.count;
      case 'prestigeCount': return state.prestigeCount >= req.count;
      default: return false;
    }
  }

  function availableUpgrades(state) {
    return DATA.UPGRADES.filter((u) =>
      state.upgrades.indexOf(u.id) === -1 && requirementMet(state, u.req));
  }

  function buyUpgrade(state, upgradeId) {
    const def = DATA.UPGRADES.find((u) => u.id === upgradeId);
    if (!def || state.upgrades.indexOf(upgradeId) !== -1) return { ok: false };
    if (!requirementMet(state, def.req) || state.risas < def.cost) return { ok: false, cost: def.cost };
    state.risas -= def.cost;
    state.upgrades.push(upgradeId);
    return { ok: true, cost: def.cost };
  }

  function metricValue(state, metric) {
    switch (metric) {
      case 'clicks': return state.clicks;
      case 'totalLifetime': return state.totalLifetime;
      case 'risas': return state.risas;
      case 'prestigeCount': return state.prestigeCount;
      case 'goldenMemes': return state.stats.goldenMemes;
      case 'maxCombo': return state.stats.maxCombo;
      case 'generatorsTotal':
        return DATA.GENERATORS.reduce((sum, g) => sum + (state.generators[g.id] || 0), 0);
      default: return 0;
    }
  }

  /** Desbloquea logros y frases nuevos. Devuelve { achievements, phrases } recién desbloqueados. */
  function checkUnlocks(state) {
    const newAchievements = [];
    DATA.ACHIEVEMENTS.forEach((a) => {
      if (state.achievements.indexOf(a.id) === -1 && metricValue(state, a.metric) >= a.threshold) {
        state.achievements.push(a.id);
        newAchievements.push(a);
      }
    });
    const newPhrases = [];
    DATA.PHRASES.forEach((p) => {
      if (state.phrases.indexOf(p.id) === -1 && metricValue(state, p.metric) >= p.threshold) {
        state.phrases.push(p.id);
        newPhrases.push(p);
      }
    });
    return { achievements: newAchievements, phrases: newPhrases };
  }

  function prestigeGain(state) {
    return Math.floor(Math.sqrt(state.totalRun / PRESTIGE_DIVISOR));
  }

  function nextPrestigeAt(state) {
    const gain = prestigeGain(state);
    return Math.pow(gain + 1, 2) * PRESTIGE_DIVISOR;
  }

  /**
   * Prestigio: reinicia risas, generadores y mejoras de la partida;
   * conserva logros, frases, estadísticas y estrellas virales.
   */
  function doPrestige(state, now) {
    const gain = prestigeGain(state);
    if (gain < 1) return { ok: false, gain: 0 };
    state.prestigePoints += gain;
    state.prestigeCount += 1;
    state.risas = 0;
    state.totalRun = 0;
    DATA.GENERATORS.forEach((g) => { state.generators[g.id] = 0; });
    state.upgrades = [];
    state.stats.lastSavedAt = typeof now === 'number' ? now : nowDefault();
    return { ok: true, gain };
  }

  const SUFFIXES = ['', ' mil', ' M', ' mil M', ' B', ' mil B', ' T', ' mil T', ' Qa', ' Qi'];

  function formatNumber(value) {
    const n = Number(value) || 0;
    if (!Number.isFinite(n)) return '∞';
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    if (abs < 1000) {
      const rounded = abs < 10 && abs % 1 !== 0 ? abs.toFixed(1) : String(Math.floor(abs));
      return sign + rounded.replace('.', ',');
    }
    let tier = Math.floor(Math.log10(abs) / 3);
    if (tier >= SUFFIXES.length) tier = SUFFIXES.length - 1;
    const scaled = abs / Math.pow(10, tier * 3);
    const text = scaled >= 100 ? scaled.toFixed(0) : scaled >= 10 ? scaled.toFixed(1) : scaled.toFixed(2);
    return sign + text.replace('.', ',') + SUFFIXES[tier];
  }

  function formatDuration(totalSeconds) {
    const secs = Math.max(0, Math.floor(totalSeconds || 0));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    if (h > 0) return h + ' h ' + m + ' min';
    if (m > 0) return m + ' min ' + s + ' s';
    return s + ' s';
  }

  return {
    SAVE_VERSION,
    COST_GROWTH,
    PRESTIGE_DIVISOR,
    PRESTIGE_BONUS_PER_POINT,
    CRIT_MULTIPLIER,
    createInitialState,
    sanitizeState,
    generatorCost,
    maxAffordable,
    productionPerSecond,
    generatorProduction,
    clickValue,
    critChance,
    offlineSettings,
    addRisas,
    applyTick,
    applyOfflineEarnings,
    buyGenerator,
    requirementMet,
    availableUpgrades,
    buyUpgrade,
    metricValue,
    checkUnlocks,
    prestigeGain,
    nextPrestigeAt,
    prestigeMultiplier,
    doPrestige,
    formatNumber,
    formatDuration
  };
});
