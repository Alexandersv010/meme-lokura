/*
 * Meme lokura — lógica pura del juego v0.10.0 en desarrollo (sin DOM ni almacenamiento).
 *
 * Incremental «simulador de tarea física»: recoger memes en campos,
 * llevarlos en la mochila a La Redacción y publicarlos por risas;
 * herramientas con radio creciente, bots ayudantes, zonas que se
 * desbloquean con llaves virales y bonus permanentes al limpiarlas.
 *
 * Guardado v2 con migración suave desde la partida v1 (clicker):
 * sanitizeState() acepta ambos formatos — lo usan el guardado local,
 * el código exportable y la sincronización con Supabase, así que una
 * partida antigua (local o en la nube) se convierte sin perder el login.
 *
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

  const SAVE_VERSION = 2;
  const STAR_BONUS = 0.10; // +10 % de valor por estrella viral (temporadas)

  function nowDefault() { return Date.now(); }

  function emptyTaken(count) { return '0'.repeat(count); }

  function createInitialState(now) {
    const ts = typeof now === 'number' ? now : nowDefault();
    const zones = {};
    DATA.ZONES.forEach((z, i) => {
      zones[z.id] = {
        unlocked: i === 0, // el Foro perdido empieza abierto
        taken: emptyTaken(z.count), // bitset '0'/'1' por meme del campo
        cleared: false,
        keyAwarded: false
      };
    });
    const upgrades = {};
    DATA.UPGRADES.forEach((u) => { upgrades[u.id] = 0; });
    const bots = {};
    DATA.BOTS.forEach((b) => { bots[b.id] = 0; });
    return {
      version: SAVE_VERSION,
      risas: 0,
      totalLifetime: 0,
      toolLevel: 0,
      upgrades,
      bots,
      zones,
      keys: 0,
      stars: 0, // estrellas virales de temporadas anteriores
      seasons: 0,
      backpack: { count: 0, value: 0 },
      player: { x: 0, y: 90 },
      phrases: ['inicio'],
      memeCards: [], // tarjetas de memes reales desbloqueadas (v0.4.0)
      jumpUnlocked: false, // zapatillas con muelles (v0.6.0)
      terracesClaimed: {}, // cofres de terraza cobrados esta temporada
      secretsFound: {}, // rincones ocultos descubiertos (permanente)
      secretsClaimed: {}, // cofres de rincones cobrados esta temporada
      achievements: [],
      tutorialSeen: false,
      stats: {
        playSeconds: 0,
        collected: 0,
        published: 0,
        trips: 0,
        goldenMemes: 0,
        explosiveMemes: 0,
        startedAt: ts,
        lastSavedAt: ts
      },
      // Metadatos para sincronización entre plataformas (ver save-adapter.js).
      sync: {
        revision: 0,
        updatedAt: ts,
        lastSyncedAt: 0,
        deviceId: null
      }
    };
  }

  function finiteNonNegative(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : (fallback || 0);
  }
  function clampInt(value, min, max) {
    return Math.min(max, Math.max(min, Math.floor(finiteNonNegative(value))));
  }

  /**
   * Conversión de la partida v1 (clicker) a v2: las risas y el
   * prestigio se transforman en un empujón inicial razonable (sin
   * romper la economía nueva), y se conservan frases/logros que sigan
   * existiendo, el histórico de risas y los metadatos de sincronización.
   */
  function migrateV1(raw, now) {
    const state = createInitialState(now);
    const risas = finiteNonNegative(raw.risas);
    const lifetime = finiteNonNegative(raw.totalLifetime);
    const prestige = Math.floor(finiteNonNegative(raw.prestigePoints));
    const bonus = Math.min(50000,
      Math.floor(risas * 0.01) + prestige * 1000 + Math.floor(Math.sqrt(lifetime)));
    state.risas = bonus;
    state.totalLifetime = Math.max(lifetime, bonus);
    state.stars = prestige;
    state.seasons = Math.floor(finiteNonNegative(raw.prestigeCount));
    const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
    state.stats.playSeconds = finiteNonNegative(stats.playSeconds);
    state.stats.goldenMemes = Math.floor(finiteNonNegative(stats.goldenMemes));
    state.stats.startedAt = finiteNonNegative(stats.startedAt, state.stats.startedAt);
    state.stats.lastSavedAt = finiteNonNegative(stats.lastSavedAt, state.stats.lastSavedAt);
    state.tutorialSeen = false; // el juego es nuevo: tutorial otra vez
    return state;
  }

  /** Fusiona una partida guardada (v1 o v2) con los valores por defecto. */
  function sanitizeState(raw, now) {
    if (!raw || typeof raw !== 'object') return createInitialState(now);
    const isV2 = raw.version >= 2 || (raw.zones && typeof raw.zones === 'object');
    const state = isV2 ? createInitialState(now) : migrateV1(raw, now);

    if (isV2) {
      state.risas = finiteNonNegative(raw.risas);
      state.totalLifetime = Math.max(finiteNonNegative(raw.totalLifetime), state.risas);
      state.toolLevel = clampInt(raw.toolLevel, 0, DATA.TOOLS.length - 1);
      DATA.UPGRADES.forEach((u) => {
        state.upgrades[u.id] = clampInt(raw.upgrades && raw.upgrades[u.id], 0, u.maxLevel);
      });
      let botTotal = 0;
      DATA.BOTS.forEach((b) => {
        const n = clampInt(raw.bots && raw.bots[b.id], 0, DATA.MAX_BOTS);
        state.bots[b.id] = Math.min(n, DATA.MAX_BOTS - botTotal);
        botTotal += state.bots[b.id];
      });
      DATA.ZONES.forEach((z) => {
        const saved = (raw.zones && raw.zones[z.id]) || {};
        const zone = state.zones[z.id];
        zone.unlocked = Boolean(saved.unlocked) || zone.unlocked;
        if (typeof saved.taken === 'string') {
          // Solo '0'/'1' y exactamente un carácter por meme del campo.
          const clean = saved.taken.replace(/[^01]/g, '0');
          zone.taken = (clean + emptyTaken(z.count)).slice(0, z.count);
        }
        zone.cleared = Boolean(saved.cleared) || zone.taken.indexOf('0') === -1;
        if (zone.cleared) zone.taken = '1'.repeat(z.count);
        zone.keyAwarded = Boolean(saved.keyAwarded) || zone.cleared;
      });
      state.keys = clampInt(raw.keys, 0, DATA.ZONES.length);
      state.stars = clampInt(raw.stars, 0, 100000);
      state.seasons = clampInt(raw.seasons, 0, 100000);
      const bp = raw.backpack && typeof raw.backpack === 'object' ? raw.backpack : {};
      state.backpack.count = clampInt(bp.count, 0, 100000);
      state.backpack.value = finiteNonNegative(bp.value);
      if (state.backpack.count === 0) state.backpack.value = 0;
      const p = raw.player && typeof raw.player === 'object' ? raw.player : {};
      const px = Number(p.x); const py = Number(p.y);
      if (Number.isFinite(px) && Number.isFinite(py)) {
        state.player.x = Math.min(DATA.WORLD.maxX, Math.max(DATA.WORLD.minX, px));
        state.player.y = Math.min(DATA.WORLD.maxY, Math.max(DATA.WORLD.minY, py));
      }
      state.tutorialSeen = Boolean(raw.tutorialSeen);
      // v0.6.0: partidas viejas sin estos campos = sin salto ni cofres.
      state.jumpUnlocked = Boolean(raw.jumpUnlocked);
      const claimed = raw.terracesClaimed && typeof raw.terracesClaimed === 'object'
        ? raw.terracesClaimed : {};
      DATA.ZONES.forEach((z) => {
        if (claimed[z.id]) state.terracesClaimed[z.id] = true;
      });
      // Mapa grande v0.10.0: partidas viejas sin secretos = ninguno
      // descubierto ni cobrado; la quinta zona entra bloqueada por
      // el bucle de zonas de arriba sin tocar las demás.
      const found = raw.secretsFound && typeof raw.secretsFound === 'object'
        ? raw.secretsFound : {};
      const secretClaimed = raw.secretsClaimed &&
        typeof raw.secretsClaimed === 'object' ? raw.secretsClaimed : {};
      (DATA.SECRETS || []).forEach((secret) => {
        if (found[secret.id]) state.secretsFound[secret.id] = true;
        if (secretClaimed[secret.id]) {
          state.secretsClaimed[secret.id] = true;
          state.secretsFound[secret.id] = true; // cobrado ⇒ descubierto
        }
      });
      const stats = raw.stats && typeof raw.stats === 'object' ? raw.stats : {};
      state.stats.playSeconds = finiteNonNegative(stats.playSeconds);
      state.stats.collected = Math.floor(finiteNonNegative(stats.collected));
      state.stats.published = Math.floor(finiteNonNegative(stats.published));
      state.stats.trips = Math.floor(finiteNonNegative(stats.trips));
      state.stats.goldenMemes = Math.floor(finiteNonNegative(stats.goldenMemes));
      state.stats.explosiveMemes = Math.floor(finiteNonNegative(stats.explosiveMemes));
      state.stats.startedAt = finiteNonNegative(stats.startedAt, state.stats.startedAt);
      state.stats.lastSavedAt = finiteNonNegative(stats.lastSavedAt, state.stats.lastSavedAt);
    }

    const validIds = (list, defs) => Array.isArray(list)
      ? list.filter((id) => defs.some((d) => d.id === id))
      : [];
    state.achievements = validIds(raw.achievements, DATA.ACHIEVEMENTS);
    state.phrases = Array.from(new Set(['inicio'].concat(validIds(raw.phrases, DATA.PHRASES))));
    state.memeCards = Array.from(new Set(validIds(raw.memeCards, DATA.MEME_CARDS || [])));

    const sync = raw.sync && typeof raw.sync === 'object' ? raw.sync : {};
    state.sync.revision = Math.floor(finiteNonNegative(sync.revision));
    state.sync.updatedAt = finiteNonNegative(sync.updatedAt, state.sync.updatedAt);
    state.sync.lastSyncedAt = finiteNonNegative(sync.lastSyncedAt);
    state.sync.deviceId = typeof sync.deviceId === 'string' ? sync.deviceId.slice(0, 64) : null;
    state.version = SAVE_VERSION;
    return state;
  }

  // ---------- Zonas ----------
  function zoneDef(zoneId) { return DATA.ZONES.find((z) => z.id === zoneId) || null; }

  function zoneCollected(state, zoneId) {
    const zone = state.zones[zoneId];
    if (!zone) return 0;
    let n = 0;
    for (let i = 0; i < zone.taken.length; i += 1) if (zone.taken[i] === '1') n += 1;
    return n;
  }
  function zoneRemaining(state, zoneId) {
    const def = zoneDef(zoneId);
    return def ? def.count - zoneCollected(state, zoneId) : 0;
  }
  function zoneProgress(state, zoneId) {
    const def = zoneDef(zoneId);
    if (!def) return 0;
    return zoneCollected(state, zoneId) / def.count;
  }
  function zonesCleared(state) {
    return DATA.ZONES.filter((z) => state.zones[z.id].cleared).length;
  }
  function allZonesCleared(state) { return zonesCleared(state) === DATA.ZONES.length; }

  /** Tipo de meme según su índice en el campo: normal | golden | explosive. */
  function memeType(index) {
    const s = DATA.SPECIALS;
    if (index % s.goldenEvery === s.goldenOffset) return 'golden';
    if (index % s.explosiveEvery === s.explosiveOffset) return 'explosive';
    return 'normal';
  }

  // ---------- Bonus derivados ----------
  function clearedBonus(state, type) {
    return DATA.ZONES.reduce((sum, z) =>
      sum + (state.zones[z.id].cleared && z.bonus.type === type ? z.bonus.amount : 0), 0);
  }
  function valueMultiplier(state) {
    return (1 + clearedBonus(state, 'value')) *
      Math.pow(1.2, state.upgrades.value || 0) *
      (1 + state.stars * STAR_BONUS);
  }
  function backpackCapacity(state) {
    return DATA.BASE.backpackCapacity +
      (state.upgrades.backpack || 0) * 10 +
      clearedBonus(state, 'backpack');
  }
  function playerSpeed(state) {
    return DATA.BASE.playerSpeed *
      Math.pow(1.12, state.upgrades.speed || 0) *
      (1 + clearedBonus(state, 'speed')) *
      currentTool(state).speedMult;
  }
  function memeValue(state, zoneId, type) {
    const def = zoneDef(zoneId);
    if (!def) return 0;
    const base = def.value * valueMultiplier(state);
    return type === 'golden' ? base * DATA.SPECIALS.goldenMultiplier : base;
  }

  // ---------- Herramientas y mejoras ----------
  function currentTool(state) { return DATA.TOOLS[state.toolLevel] || DATA.TOOLS[0]; }
  function nextTool(state) { return DATA.TOOLS[state.toolLevel + 1] || null; }
  function buyTool(state) {
    const next = nextTool(state);
    if (!next) return { ok: false, reason: 'max' };
    if (state.risas < next.cost) return { ok: false, cost: next.cost };
    state.risas -= next.cost;
    state.toolLevel += 1;
    return { ok: true, cost: next.cost, tool: next };
  }

  function upgradeCost(state, upgradeId) {
    const def = DATA.UPGRADES.find((u) => u.id === upgradeId);
    if (!def) return Infinity;
    const level = state.upgrades[upgradeId] || 0;
    if (level >= def.maxLevel) return Infinity;
    return Math.ceil(def.baseCost * Math.pow(def.growth, level));
  }
  function buyUpgrade(state, upgradeId) {
    const def = DATA.UPGRADES.find((u) => u.id === upgradeId);
    if (!def) return { ok: false };
    const cost = upgradeCost(state, upgradeId);
    if (!Number.isFinite(cost)) return { ok: false, reason: 'max' };
    if (state.risas < cost) return { ok: false, cost };
    state.risas -= cost;
    state.upgrades[upgradeId] = (state.upgrades[upgradeId] || 0) + 1;
    return { ok: true, cost, level: state.upgrades[upgradeId] };
  }

  // ---------- Bots ----------
  function botsTotal(state) {
    return DATA.BOTS.reduce((sum, b) => sum + (state.bots[b.id] || 0), 0);
  }
  function botCost(state, botId) {
    const def = DATA.BOTS.find((b) => b.id === botId);
    if (!def) return Infinity;
    return Math.ceil(def.baseCost * Math.pow(def.growth, state.bots[botId] || 0));
  }
  function buyBot(state, botId) {
    const def = DATA.BOTS.find((b) => b.id === botId);
    if (!def) return { ok: false };
    if (botsTotal(state) >= DATA.MAX_BOTS) return { ok: false, reason: 'max' };
    const cost = botCost(state, botId);
    if (state.risas < cost) return { ok: false, cost };
    state.risas -= cost;
    state.bots[botId] = (state.bots[botId] || 0) + 1;
    return { ok: true, cost, count: state.bots[botId] };
  }
  function botStats(state, botId) {
    const def = DATA.BOTS.find((b) => b.id === botId);
    if (!def) return null;
    return {
      speed: def.speed * Math.pow(1.15, state.upgrades.botSpeed || 0) *
        (1 + clearedBonus(state, 'speed')),
      capacity: def.capacity + (state.upgrades.botCapacity || 0) * 4,
      radius: def.radius
    };
  }

  // ---------- Salto y terrazas elevadas (v0.6.0) ----------
  function buyJump(state) {
    if (state.jumpUnlocked) return { ok: false, reason: 'owned' };
    const cost = DATA.JUMP_ABILITY.cost;
    if (state.risas < cost) return { ok: false, cost };
    state.risas -= cost;
    state.jumpUnlocked = true;
    return { ok: true, cost };
  }
  function terraceReward(state, zoneId) {
    const def = zoneDef(zoneId);
    if (!def) return 0;
    return Math.round(def.value * DATA.TERRACE_REWARD_MULT * valueMultiplier(state));
  }
  /** Cobra el cofre de una terraza (una vez por temporada). */
  function claimTerrace(state, zoneId) {
    if (!zoneDef(zoneId) || !state.zones[zoneId].unlocked) return { ok: false };
    if (!state.terracesClaimed) state.terracesClaimed = {};
    if (state.terracesClaimed[zoneId]) return { ok: false, reason: 'claimed' };
    const gained = terraceReward(state, zoneId);
    state.terracesClaimed[zoneId] = true;
    addRisas(state, gained);
    return { ok: true, gained };
  }

  // ---------- Rincones ocultos (mapa grande v0.10.0) ----------
  function secretDef(secretId) {
    return (DATA.SECRETS || []).find((secret) => secret.id === secretId) || null;
  }
  function secretsFoundCount(state) {
    return (DATA.SECRETS || []).filter((secret) =>
      state.secretsFound && state.secretsFound[secret.id]).length;
  }
  /** Solo se dibuja en el minimapa lo ya descubierto explorando. */
  function secretVisibleOnMinimap(state, secretId) {
    return Boolean(state.secretsFound && state.secretsFound[secretId]);
  }
  function discoverSecret(state, secretId) {
    const def = secretDef(secretId);
    if (!def) return { ok: false };
    if (!state.secretsFound) state.secretsFound = {};
    if (state.secretsFound[secretId]) return { ok: false, reason: 'found', secret: def };
    state.secretsFound[secretId] = true;
    return { ok: true, secret: def };
  }
  function secretReward(state, secretId) {
    const def = secretDef(secretId);
    if (!def) return 0;
    const open = DATA.ZONES.filter((z) => state.zones[z.id].unlocked);
    const best = open.length
      ? Math.max.apply(null, open.map((z) => z.value)) : 1;
    return Math.round(def.rewardFactor * best * valueMultiplier(state));
  }
  /** Cobra el cofre del rincón (una vez por temporada). */
  function claimSecret(state, secretId) {
    const def = secretDef(secretId);
    if (!def || !state.secretsFound || !state.secretsFound[secretId]) {
      return { ok: false, reason: 'not-found' };
    }
    if (!state.secretsClaimed) state.secretsClaimed = {};
    if (state.secretsClaimed[secretId]) return { ok: false, reason: 'claimed' };
    const gained = secretReward(state, secretId);
    state.secretsClaimed[secretId] = true;
    addRisas(state, gained);
    return { ok: true, gained, secret: def };
  }

  // ---------- Recoger, publicar, desbloquear ----------
  function addRisas(state, amount) {
    const value = finiteNonNegative(amount);
    state.risas += value;
    state.totalLifetime += value;
    return value;
  }

  /**
   * Marca un meme como recogido. Con `intoBackpack` lo mete en la
   * mochila del jugador (si cabe); sin él, lo recoge un bot y el
   * llamador suma el valor a su carga.
   * Devuelve { ok, value, type, clearedNow, keyEarned } o { ok:false }.
   */
  function collectMemeInternal(state, zoneId, index, intoBackpack) {
    const def = zoneDef(zoneId);
    const zone = state.zones[zoneId];
    if (!def || !zone || !zone.unlocked) return { ok: false };
    if (index < 0 || index >= def.count || zone.taken[index] === '1') return { ok: false };
    if (intoBackpack && state.backpack.count >= backpackCapacity(state)) {
      return { ok: false, reason: 'full' };
    }
    zone.taken = zone.taken.slice(0, index) + '1' + zone.taken.slice(index + 1);
    const type = memeType(index);
    const value = memeValue(state, zoneId, type);
    if (intoBackpack) {
      state.backpack.count += 1;
      state.backpack.value += value;
    }
    state.stats.collected += 1;
    if (type === 'golden') state.stats.goldenMemes += 1;
    if (type === 'explosive') state.stats.explosiveMemes += 1;
    let clearedNow = false;
    let keyEarned = false;
    if (!zone.cleared && zone.taken.indexOf('0') === -1) {
      zone.cleared = true;
      clearedNow = true;
      if (!zone.keyAwarded) {
        zone.keyAwarded = true;
        state.keys += 1;
        keyEarned = true;
      }
    }
    return { ok: true, value, type, clearedNow, keyEarned };
  }
  function collectMeme(state, zoneId, index) {
    return collectMemeInternal(state, zoneId, index, true);
  }

  // ---------- Recogida manual inicial (v0.8.0) ----------
  // Con las manos (nivel 0) no hay recogida automática: un clic o
  // toque recoge exactamente un meme a alcance de la mano. Desde la
  // red (nivel ≥ 1) la recogida vuelve a ser automática por radio.
  function manualCollectActive(state) {
    return Boolean(currentTool(state).manual);
  }
  function autoCollectActive(state) { return !manualCollectActive(state); }

  /**
   * Elige el meme manual bajo la mira: candidatos {x, y, taken,
   * flying, claimedBy, unlocked} en coordenadas lógicas, origen del
   * jugador y dirección de mirada (no hace falta normalizar).
   * Solo cuentan los que están a alcance y dentro del cono de mira
   * (opts.maxAngle en radianes, por defecto ~32°); gana el mejor
   * compromiso entre estar centrado y estar cerca. Sin clic no hay
   * recogida: esta función solo selecciona, no recoge nada.
   */
  function selectManualTarget(candidates, origin, forward, opts) {
    const options = opts || {};
    const reach = Number.isFinite(options.reach)
      ? options.reach : DATA.MANUAL_COLLECT.reach;
    const maxAngle = Number.isFinite(options.maxAngle)
      ? options.maxAngle : 0.56;
    const flen = Math.hypot(forward.x, forward.y);
    if (!flen || !Array.isArray(candidates)) return null;
    const fx = forward.x / flen;
    const fy = forward.y / flen;
    let best = null;
    let bestScore = Infinity;
    for (const meme of candidates) {
      if (!meme || meme.taken || meme.flying || meme.claimedBy) continue;
      if (meme.unlocked === false) continue;
      const dx = meme.x - origin.x;
      const dy = meme.y - origin.y;
      const distance = Math.hypot(dx, dy);
      if (distance > reach) continue;
      // Encima del jugador (distancia ~0) cuenta como centrado.
      const cos = distance < 1 ? 1 : (dx * fx + dy * fy) / distance;
      const angle = Math.acos(Math.max(-1, Math.min(1, cos)));
      if (angle > maxAngle) continue;
      const score = angle + distance / reach * 0.18;
      if (score < bestScore) {
        bestScore = score;
        best = { meme, distance, angle };
      }
    }
    return best;
  }

  /**
   * Recoge UN meme a mano tras un clic/toque. Valida herramienta
   * manual, alcance y hueco en la mochila contando también los que
   * ya vuelan hacia ella (opts.flyingCount). Fuera de alcance, con
   * la mochila llena o ya con la red, no recoge nada.
   */
  function collectMemeManual(state, zoneId, index, opts) {
    const options = opts || {};
    if (!manualCollectActive(state)) return { ok: false, reason: 'not-manual' };
    const distance = Number(options.distance);
    if (!Number.isFinite(distance) || distance > DATA.MANUAL_COLLECT.reach) {
      return { ok: false, reason: 'out-of-reach' };
    }
    const flyingCount = Math.max(0, Math.floor(options.flyingCount || 0));
    if (state.backpack.count + flyingCount >= backpackCapacity(state)) {
      return { ok: false, reason: 'full' };
    }
    return collectMemeInternal(state, zoneId, index, true);
  }
  function collectMemeForBot(state, zoneId, index) {
    return collectMemeInternal(state, zoneId, index, false);
  }

  /** Publica la mochila en La Redacción: convierte memes en risas. */
  function publishBackpack(state) {
    if (state.backpack.count <= 0) return { ok: false, gained: 0, count: 0 };
    const gained = state.backpack.value;
    const count = state.backpack.count;
    addRisas(state, gained);
    state.stats.published += count;
    state.stats.trips += 1;
    state.backpack.count = 0;
    state.backpack.value = 0;
    return { ok: true, gained, count };
  }

  /** Un bot publica su carga (no cuenta como viaje del jugador). */
  function publishBotCargo(state, count, value) {
    if (count <= 0) return 0;
    addRisas(state, value);
    state.stats.published += count;
    return value;
  }

  function unlockZone(state, zoneId) {
    const zone = state.zones[zoneId];
    if (!zone || zone.unlocked) return { ok: false };
    if (state.keys < 1) return { ok: false, reason: 'no-key' };
    state.keys -= 1;
    zone.unlocked = true;
    return { ok: true, zone: zoneDef(zoneId) };
  }

  /**
   * Nueva temporada: los campos se vuelven a llenar y las zonas se
   * cierran (salvo la primera), a cambio de una estrella viral
   * permanente. Conserva herramienta, mejoras, bots, frases y logros.
   */
  function newSeason(state) {
    if (!allZonesCleared(state)) return { ok: false };
    state.stars += 1;
    state.seasons += 1;
    state.keys = 0;
    state.terracesClaimed = {}; // los cofres se reponen cada temporada
    state.secretsClaimed = {}; // idem rincones ocultos (descubiertos se quedan)
    state.backpack.count = 0;
    state.backpack.value = 0;
    DATA.ZONES.forEach((z, i) => {
      state.zones[z.id] = {
        unlocked: i === 0,
        taken: emptyTaken(z.count),
        cleared: false,
        keyAwarded: false
      };
    });
    return { ok: true, stars: state.stars };
  }

  // ---------- Ganancias offline de los bots ----------
  /**
   * Estima cuántos memes publicarían los bots sin conexión y los
   * retira de verdad de los campos desbloqueados (sin duplicar),
   * al 50 % de eficiencia y con tope de 8 h.
   */
  function applyOfflineEarnings(state, now) {
    const ts = typeof now === 'number' ? now : nowDefault();
    const lastSaved = typeof state.stats.lastSavedAt === 'number'
      ? state.stats.lastSavedAt : ts;
    const secondsAway = Math.max(0, (ts - lastSaved) / 1000);
    const cappedSeconds = Math.min(secondsAway, DATA.BASE.offlineCapHours * 3600);
    state.stats.lastSavedAt = ts;
    const empty = { gained: 0, memes: 0, secondsAway, cappedSeconds };
    if (cappedSeconds < 60 || botsTotal(state) === 0) return empty;

    const openZones = DATA.ZONES.filter((z) => state.zones[z.id].unlocked &&
      zoneRemaining(state, z.id) > 0);
    if (!openZones.length) return empty;
    const avgValue = openZones.reduce((s, z) => s + memeValue(state, z.id, 'normal'), 0) /
      openZones.length;
    const avgDistance = 1150; // hub ↔ centro de un campo (mapa grande), aprox.
    let memesPerSecond = 0;
    DATA.BOTS.forEach((b) => {
      const n = state.bots[b.id] || 0;
      if (!n) return;
      const stats = botStats(state, b.id);
      const tripSeconds = (2 * avgDistance) / stats.speed + stats.capacity * 0.6;
      memesPerSecond += n * stats.capacity / tripSeconds;
    });
    let budget = Math.floor(memesPerSecond * cappedSeconds * DATA.BASE.offlineEfficiency);
    if (budget <= 0) return empty;

    // Retira memes reales de los campos (los de menor valor primero,
    // como harían los bots empezando por lo más cercano).
    let memes = 0;
    let gained = 0;
    const sorted = openZones.slice().sort((a, b) => a.value - b.value);
    for (const def of sorted) {
      if (budget <= 0) break;
      const zone = state.zones[def.id];
      const taken = zone.taken.split('');
      for (let i = 0; i < taken.length && budget > 0; i += 1) {
        if (taken[i] === '0') {
          taken[i] = '1';
          budget -= 1;
          memes += 1;
          gained += memeValue(state, def.id, memeType(i));
          if (memeType(i) === 'golden') state.stats.goldenMemes += 1;
        }
      }
      zone.taken = taken.join('');
      if (!zone.cleared && zone.taken.indexOf('0') === -1) {
        zone.cleared = true;
        if (!zone.keyAwarded) { zone.keyAwarded = true; state.keys += 1; }
      }
    }
    if (memes > 0) {
      addRisas(state, gained);
      state.stats.collected += memes;
      state.stats.published += memes;
    }
    return { gained, memes, secondsAway, cappedSeconds, avgValue };
  }

  // ---------- Logros y frases ----------
  function metricValue(state, metric) {
    switch (metric) {
      case 'collected': return state.stats.collected;
      case 'published': return state.stats.published;
      case 'totalLifetime': return state.totalLifetime;
      case 'zonesCleared': return zonesCleared(state);
      case 'goldenMemes': return state.stats.goldenMemes;
      case 'explosiveMemes': return state.stats.explosiveMemes;
      case 'botsTotal': return botsTotal(state);
      case 'seasons': return state.seasons;
      case 'secrets': return secretsFoundCount(state);
      default: return 0;
    }
  }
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
    if (!Array.isArray(state.memeCards)) state.memeCards = [];
    const newCards = [];
    (DATA.MEME_CARDS || []).forEach((c) => {
      if (state.memeCards.indexOf(c.id) === -1 && metricValue(state, c.metric) >= c.threshold) {
        state.memeCards.push(c.id);
        newCards.push(c);
      }
    });
    return { achievements: newAchievements, phrases: newPhrases, cards: newCards };
  }


  // ---------- Pantallas sin recorte (v0.10.0) ----------
  /**
   * Ajuste «contain»: rectángulo destino centrado que muestra la
   * fuente ENTERA dentro de la caja, sin recortar ni estirar.
   * Lo usan vallas/postes, pantalla de vídeo y tarjetas.
   */
  function fitContain(srcW, srcH, boxW, boxH) {
    const sw = Math.max(1, Number(srcW) || 1);
    const sh = Math.max(1, Number(srcH) || 1);
    const bw = Math.max(1, Number(boxW) || 1);
    const bh = Math.max(1, Number(boxH) || 1);
    const scale = Math.min(bw / sw, bh / sh);
    const w = sw * scale;
    const h = sh * scale;
    return { x: (bw - w) / 2, y: (bh - h) / 2, w, h, scale };
  }

  // ---------- Radio Meme lokura (v0.10.0) ----------
  function songUnlocked(state, song) {
    if (!song) return false;
    if (!song.unlock) return true;
    return metricValue(state, song.unlock.metric) >= song.unlock.threshold;
  }
  function unlockedSongs(state, songs) {
    return (songs || []).filter((song) => songUnlocked(state, song));
  }
  /** Duración total de una canción en beats (melodía o letra). */
  function songBeats(song) {
    let end = 0;
    (song.melody || []).forEach((n) => {
      end = Math.max(end, (n.beat || 0) + (n.dur || 0));
    });
    (song.lyrics || []).forEach((l) => { end = Math.max(end, l.beat || 0); });
    return Math.ceil(end / 4) * 4; // redondea a compases completos
  }

  // ---------- Eventos graciosos (v0.10.0) ----------
  /**
   * Premio de un evento aleatorio: un puñado de risas escalado con
   * tu herramienta/zona más valiosa desbloqueada, sin romper la
   * economía (equivale a media mochila aprox. de la mejor zona).
   */
  function funnyEventReward(state) {
    const open = DATA.ZONES.filter((z) => state.zones[z.id].unlocked);
    const best = open.length
      ? Math.max.apply(null, open.map((z) => memeValue(state, z.id, 'normal')))
      : 1;
    return Math.max(5, Math.round(best * 6));
  }
  function applyFunnyEvent(state) {
    const gained = funnyEventReward(state);
    addRisas(state, gained);
    return { ok: true, gained };
  }

  // ---------- Formato ----------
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

  // ---------- Colisión con el edificio de La Redacción ----------
  // Círculo (jugador/bot) contra el rectángulo del zócalo visible:
  // empuja fuera por el punto más cercano, así se desliza por las
  // paredes y rodea las esquinas sin quedarse pegado ni atravesar.
  // Es 2D siempre (también saltando): no se entra ni se sube al
  // tejado. Devuelve la posición corregida {x, y}.
  function resolveBuildingCollision(x, y, radius) {
    const b = DATA.BUILDING;
    const cx = Math.max(b.minX, Math.min(b.maxX, x));
    const cy = Math.max(b.minY, Math.min(b.maxY, y));
    const dx = x - cx;
    const dy = y - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 >= radius * radius) return { x, y };
    if (d2 > 0) {
      const d = Math.sqrt(d2);
      return { x: cx + dx / d * radius, y: cy + dy / d * radius };
    }
    // Centro dentro del rectángulo (partida guardada dentro, etc.):
    // salir por la cara más cercana.
    const exits = [
      { d: x - b.minX, x: b.minX - radius, y },
      { d: b.maxX - x, x: b.maxX + radius, y },
      { d: y - b.minY, x, y: b.minY - radius },
      { d: b.maxY - y, x, y: b.maxY + radius }
    ].sort((a, c) => a.d - c.d);
    return { x: exits[0].x, y: exits[0].y };
  }
  function insideBuilding(x, y, radius) {
    const b = DATA.BUILDING;
    const cx = Math.max(b.minX, Math.min(b.maxX, x));
    const cy = Math.max(b.minY, Math.min(b.maxY, y));
    const dx = x - cx;
    const dy = y - cy;
    return dx * dx + dy * dy < radius * radius;
  }

  return {
    SAVE_VERSION,
    resolveBuildingCollision,
    insideBuilding,
    STAR_BONUS,
    createInitialState,
    sanitizeState,
    zoneDef,
    zoneCollected,
    zoneRemaining,
    zoneProgress,
    zonesCleared,
    allZonesCleared,
    memeType,
    valueMultiplier,
    backpackCapacity,
    playerSpeed,
    memeValue,
    currentTool,
    nextTool,
    buyTool,
    upgradeCost,
    buyUpgrade,
    botsTotal,
    botCost,
    buyBot,
    botStats,
    buyJump,
    terraceReward,
    claimTerrace,
    secretDef,
    secretsFoundCount,
    secretVisibleOnMinimap,
    discoverSecret,
    secretReward,
    claimSecret,
    addRisas,
    collectMeme,
    collectMemeForBot,
    manualCollectActive,
    autoCollectActive,
    selectManualTarget,
    collectMemeManual,
    publishBackpack,
    publishBotCargo,
    unlockZone,
    newSeason,
    applyOfflineEarnings,
    metricValue,
    checkUnlocks,
    fitContain,
    songUnlocked,
    unlockedSongs,
    songBeats,
    funnyEventReward,
    applyFunnyEvent,
    formatNumber,
    formatDuration
  };
});
