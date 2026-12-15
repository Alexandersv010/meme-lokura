/*
 * Meme lokura v0.2.0 — mundo cenital en canvas.
 *
 * Recoges memes en campos temáticos, los llevas en la mochila a
 * La Redacción (hub central) y los publicas por risas. Herramientas
 * con radio creciente, bots ayudantes, zonas desbloqueables con
 * llaves virales y bonus permanentes al limpiar cada campo.
 *
 * La economía/progresión vive en game-logic.js (pura y probada);
 * el guardado en save-adapter.js y la nube en supabase-sync.js.
 * Este archivo solo simula el mundo, dibuja y escucha controles.
 */
(function () {
  'use strict';

  const DATA = window.MemeLokuraData;
  const Logic = window.MemeLokuraLogic;
  const Save = window.MemeLokuraSave;
  const config = window.MemeLokuraConfig || {};
  const fmt = Logic.formatNumber;
  const $ = (id) => document.getElementById(id);

  const saveManager = new Save.SaveManager(config);
  const cloud = new window.MemeLokuraSupabase.SupabaseSyncAdapter(config);

  // ¿Venimos de la partida v1 (clicker)? Para avisar de la migración.
  let migratedFromV1 = false;
  try {
    const raw = window.localStorage.getItem(config.saveKey || 'meme-lokura-save-v1');
    if (raw) migratedFromV1 = (JSON.parse(raw).version || 1) < 2;
  } catch (err) { /* sin guardado previo */ }

  let state = saveManager.load() || Logic.createInitialState();
  let syncInProgress = false;
  let cloudSyncTimer = null;

  const canvas = $('game');
  const ctx = canvas.getContext('2d');
  const els = {
    risas: $('hud-risas'), backpack: $('hud-backpack'),
    backpackCount: $('hud-backpack-count'),
    keys: $('hud-keys'), keysCount: $('hud-keys-count'),
    stars: $('hud-stars'), starsCount: $('hud-stars-count'),
    zone: $('hud-zone'), objective: $('objective'), zonesDot: $('zones-dot'),
    panel: $('panel'), panelTitle: $('panel-title'), panelBody: $('panel-body'),
    tutorial: $('tutorial'), toast: $('toast'),
    joystick: $('joystick'), joystickKnob: $('joystick-knob'),
    modal: $('modal'), modalTitle: $('modal-title'), modalText: $('modal-text'),
    modalConfirm: $('modal-confirm'), modalCancel: $('modal-cancel')
  };

  // ---------- Utilidades ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const dist2 = (ax, ay, bx, by) => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);

  let toastQueue = [];
  let toastTimer = null;
  function toast(message) {
    toastQueue.push(message);
    if (!toastTimer) showNextToast();
  }
  function showNextToast() {
    const message = toastQueue.shift();
    if (!message) { els.toast.hidden = true; toastTimer = null; return; }
    els.toast.textContent = message;
    els.toast.hidden = false;
    toastTimer = setTimeout(showNextToast, 3400);
  }

  let modalResolve = null;
  function confirmModal(title, text, confirmLabel) {
    els.modalTitle.textContent = title;
    els.modalText.textContent = text;
    els.modalConfirm.textContent = confirmLabel || 'Aceptar';
    if (typeof els.modal.showModal === 'function') els.modal.showModal();
    else return Promise.resolve(window.confirm(title + '\n\n' + text));
    return new Promise((resolve) => { modalResolve = resolve; });
  }
  els.modalConfirm.addEventListener('click', () => {
    els.modal.close();
    if (modalResolve) modalResolve(true);
    modalResolve = null;
  });
  els.modalCancel.addEventListener('click', () => {
    els.modal.close();
    if (modalResolve) modalResolve(false);
    modalResolve = null;
  });

  // ---------- Mundo: memes deterministas + rejilla espacial ----------
  const CELL = 160;
  let memes = []; // {zoneId, index, x, y, type, face, taken, flying}
  let grid = new Map();
  const cellKey = (x, y) => Math.floor(x / CELL) + ',' + Math.floor(y / CELL);

  function buildWorld() {
    memes = [];
    grid = new Map();
    DATA.ZONES.forEach((zone) => {
      const rng = mulberry32(zone.seed);
      const margin = 42;
      const cols = Math.ceil(Math.sqrt(zone.count * zone.w / zone.h));
      const rows = Math.ceil(zone.count / cols);
      const cellW = (zone.w - margin * 2) / cols;
      const cellH = (zone.h - margin * 2) / rows;
      const taken = state.zones[zone.id].taken;
      for (let i = 0; i < zone.count; i += 1) {
        const cx = i % cols;
        const cy = Math.floor(i / cols);
        const meme = {
          zoneId: zone.id, index: i,
          x: zone.x + margin + (cx + 0.18 + rng() * 0.64) * cellW,
          y: zone.y + margin + (cy + 0.18 + rng() * 0.64) * cellH,
          type: Logic.memeType(i),
          face: DATA.MEME_FACES[Math.floor(rng() * DATA.MEME_FACES.length)],
          taken: taken[i] === '1',
          flying: false,
          claimedBy: null
        };
        memes.push(meme);
        const key = cellKey(meme.x, meme.y);
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(meme);
      }
    });
  }

  function memesNear(x, y, radius, callback) {
    const minCx = Math.floor((x - radius) / CELL);
    const maxCx = Math.floor((x + radius) / CELL);
    const minCy = Math.floor((y - radius) / CELL);
    const maxCy = Math.floor((y + radius) / CELL);
    const r2 = radius * radius;
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const bucket = grid.get(cx + ',' + cy);
        if (!bucket) continue;
        for (const meme of bucket) {
          if (dist2(x, y, meme.x, meme.y) <= r2) callback(meme);
        }
      }
    }
  }

  function zoneAt(x, y) {
    return DATA.ZONES.find((z) =>
      x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h) || null;
  }
  function inLockedZone(x, y) {
    const zone = zoneAt(x, y);
    return Boolean(zone && !state.zones[zone.id].unlocked);
  }
  const nearHub = (x, y, radius) =>
    dist2(x, y, DATA.HUB.x, DATA.HUB.y) <= radius * radius;

  // ---------- Sprites pre-renderizados (sin assets externos) ----------
  const spriteCache = new Map();
  function memeSprite(meme) {
    const zone = Logic.zoneDef(meme.zoneId);
    const key = meme.type + '|' + meme.face + '|' + zone.hue;
    if (spriteCache.has(key)) return spriteCache.get(key);
    const size = 72;
    const c = document.createElement('canvas');
    c.width = size; c.height = size;
    const g = c.getContext('2d');
    const cx = size / 2; const cy = size / 2; const r = size / 2 - 4;
    let fill;
    if (meme.type === 'golden') fill = 'hsl(45, 100%, 58%)';
    else if (meme.type === 'explosive') fill = 'hsl(8, 85%, 52%)';
    else fill = 'hsl(' + zone.hue + ', 62%, 72%)';
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2);
    g.fillStyle = fill; g.fill();
    g.lineWidth = meme.type === 'normal' ? 3 : 5;
    g.strokeStyle = meme.type === 'golden' ? '#fff3b0'
      : meme.type === 'explosive' ? '#5c0d08' : 'rgba(255,255,255,.75)';
    g.stroke();
    g.font = '36px system-ui, "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(meme.type === 'golden' ? '🌟' : meme.type === 'explosive' ? '🧨' : meme.face,
      cx, cy + 2);
    spriteCache.set(key, c);
    return c;
  }

  // ---------- Jugador, cámara, entrada ----------
  const player = { x: state.player.x, y: state.player.y, vx: 0, vy: 0, moving: false };
  const camera = { x: player.x, y: player.y };
  let viewW = 0; let viewH = 0; let zoom = 1;

  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    viewW = window.innerWidth; viewH = window.innerHeight;
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    canvas.dataset.dpr = String(dpr);
    zoom = clamp(Math.min(viewW, viewH) / 920, 0.48, 1.12);
  }
  window.addEventListener('resize', resize);
  resize();

  const keysDown = new Set();
  window.addEventListener('keydown', (event) => {
    const k = event.key.toLowerCase();
    if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) {
      event.preventDefault();
    }
    keysDown.add(k);
    if (k === 'escape') closePanel();
    if (k === 'e') togglePanel('shop');
    if (k === 'm' || k === 'tab') { event.preventDefault(); togglePanel('zones'); }
  });
  window.addEventListener('keyup', (event) => keysDown.delete(event.key.toLowerCase()));
  window.addEventListener('blur', () => keysDown.clear());

  // Joystick virtual: arrastrar en cualquier punto del canvas.
  let joyPointerId = null;
  let joyOrigin = null;
  let joyVector = { x: 0, y: 0 };
  canvas.addEventListener('pointerdown', (event) => {
    if (joyPointerId !== null) return;
    joyPointerId = event.pointerId;
    joyOrigin = { x: event.clientX, y: event.clientY };
    joyVector = { x: 0, y: 0 };
    els.joystick.hidden = false;
    els.joystick.style.left = event.clientX + 'px';
    els.joystick.style.top = event.clientY + 'px';
    els.joystickKnob.style.transform = 'translate(-50%, -50%)';
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', (event) => {
    if (event.pointerId !== joyPointerId || !joyOrigin) return;
    let dx = event.clientX - joyOrigin.x;
    let dy = event.clientY - joyOrigin.y;
    const len = Math.hypot(dx, dy);
    const max = 52;
    if (len > max) { dx = dx / len * max; dy = dy / len * max; }
    joyVector = { x: dx / max, y: dy / max };
    els.joystickKnob.style.transform =
      'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
  });
  function endJoystick(event) {
    if (event.pointerId !== joyPointerId) return;
    joyPointerId = null; joyOrigin = null; joyVector = { x: 0, y: 0 };
    els.joystick.hidden = true;
  }
  canvas.addEventListener('pointerup', endJoystick);
  canvas.addEventListener('pointercancel', endJoystick);

  function inputVector() {
    let x = 0; let y = 0;
    if (keysDown.has('a') || keysDown.has('arrowleft')) x -= 1;
    if (keysDown.has('d') || keysDown.has('arrowright')) x += 1;
    if (keysDown.has('w') || keysDown.has('arrowup')) y -= 1;
    if (keysDown.has('s') || keysDown.has('arrowdown')) y += 1;
    if (x === 0 && y === 0) { x = joyVector.x; y = joyVector.y; }
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    if (len < 0.12) return { x: 0, y: 0 };
    return { x, y };
  }

  // ---------- Efectos ----------
  let floaters = []; // {x, y, text, color, born}
  let particles = []; // {x, y, vx, vy, born, life, color, size}
  let rings = []; // {x, y, born, maxR, color}
  let flying = []; // {meme, x, y}
  let shake = 0;

  function floater(x, y, text, color) {
    floaters.push({ x, y, text, color: color || '#fff', born: performance.now() });
    if (floaters.length > 40) floaters.shift();
  }
  function burst(x, y, color, n) {
    for (let i = 0; i < (n || 14); i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 60 + Math.random() * 220;
      particles.push({
        x, y, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed - 60,
        born: performance.now(), life: 550 + Math.random() * 500,
        color, size: 3 + Math.random() * 5
      });
    }
    if (particles.length > 350) particles.splice(0, particles.length - 350);
  }

  function announceUnlocks(unlocks) {
    unlocks.achievements.forEach((a) => toast('🏆 Logro: ' + a.name));
    unlocks.phrases.forEach((p) => toast('💬 Frase coleccionada: ' + p.text));
  }
  function checkUnlocks() { announceUnlocks(Logic.checkUnlocks(state)); }

  function onZoneCleared(zoneId, keyEarned) {
    const def = Logic.zoneDef(zoneId);
    toast('🧹 ¡' + def.name + ' limpio al 100 %! Bonus permanente: ' + def.bonus.text);
    if (keyEarned && !Logic.allZonesCleared(state)) {
      toast('🔑 Has ganado una llave viral: abre otra zona en 🗺️ Zonas.');
    }
    if (Logic.allZonesCleared(state)) {
      toast('✨ ¡Internet impoluto! En 🗺️ Zonas puedes empezar una nueva temporada (★).');
    }
    burst(player.x, player.y, '#7ee787', 40);
    save();
  }

  // ---------- Recogida del jugador (imán + cadena explosiva) ----------
  function backpackFree() {
    return Logic.backpackCapacity(state) - state.backpack.count - flying.length;
  }
  function startFlying(meme) {
    if (meme.taken || meme.flying || backpackFree() <= 0) return false;
    meme.flying = true;
    flying.push({ meme, x: meme.x, y: meme.y });
    return true;
  }
  function chainExplode(x, y) {
    rings.push({ x, y, born: performance.now(), maxR: DATA.SPECIALS.explosiveRadius, color: '#ff7b54' });
    burst(x, y, '#ff7b54', 26);
    shake = Math.min(10, shake + 6);
    memesNear(x, y, DATA.SPECIALS.explosiveRadius, (meme) => {
      if (state.zones[meme.zoneId].unlocked) startFlying(meme);
    });
  }
  function updatePlayerCollect(dt) {
    const tool = Logic.currentTool(state);
    if (backpackFree() > 0) {
      memesNear(player.x, player.y, tool.radius, (meme) => {
        if (state.zones[meme.zoneId].unlocked) startFlying(meme);
      });
    }
    for (let i = flying.length - 1; i >= 0; i -= 1) {
      const f = flying[i];
      const dx = player.x - f.x;
      const dy = player.y - f.y;
      const d = Math.hypot(dx, dy);
      const step = tool.magnet * dt;
      if (d <= Math.max(26, step)) {
        flying.splice(i, 1);
        f.meme.flying = false;
        const result = Logic.collectMeme(state, f.meme.zoneId, f.meme.index);
        if (result.ok) {
          f.meme.taken = true;
          if (result.type === 'golden') {
            floater(player.x, player.y - 46, '🌟 +' + fmt(result.value), '#ffd166');
            burst(player.x, player.y, '#ffd166', 22);
          } else if (result.type === 'explosive') {
            floater(player.x, player.y - 46, '🧨 ¡Cadena!', '#ff9d76');
            chainExplode(f.meme.x, f.meme.y);
          }
          if (result.clearedNow) onZoneCleared(f.meme.zoneId, result.keyEarned);
          checkUnlocks();
        }
      } else {
        f.x += dx / d * step;
        f.y += dy / d * step;
      }
    }
  }

  function updatePlayer(dt) {
    const input = (panelOpen || !els.tutorial.hidden) ? { x: 0, y: 0 } : inputVector();
    const speed = Logic.playerSpeed(state);
    player.vx = input.x * speed;
    player.vy = input.y * speed;
    player.moving = input.x !== 0 || input.y !== 0;
    const margin = 20;
    const nextX = clamp(player.x + player.vx * dt, DATA.WORLD.minX, DATA.WORLD.maxX);
    if (!inLockedZone(nextX + Math.sign(player.vx) * margin, player.y)) player.x = nextX;
    const nextY = clamp(player.y + player.vy * dt, DATA.WORLD.minY, DATA.WORLD.maxY);
    if (!inLockedZone(player.x, nextY + Math.sign(player.vy) * margin)) player.y = nextY;

    updatePlayerCollect(dt);

    // Publicar al llegar a La Redacción.
    if (state.backpack.count > 0 && nearHub(player.x, player.y, DATA.HUB.publishRadius)) {
      const result = Logic.publishBackpack(state);
      if (result.ok) {
        floater(DATA.HUB.x, DATA.HUB.y - 90,
          '📰 +' + fmt(result.gained) + ' risas', '#7ee787');
        burst(DATA.HUB.x, DATA.HUB.y - 40, '#7ee787', 24);
        checkUnlocks();
        save();
      }
    }
    state.player.x = player.x;
    state.player.y = player.y;
  }

  // ---------- Bots ayudantes ----------
  let bots = []; // {type, x, y, cargoCount, cargoValue, target, viaHub, phase}
  function syncBotFleet() {
    const wanted = [];
    DATA.BOTS.forEach((def) => {
      for (let i = 0; i < (state.bots[def.id] || 0); i += 1) wanted.push(def.id);
    });
    while (bots.length < wanted.length) {
      const angle = Math.random() * Math.PI * 2;
      bots.push({
        type: wanted[bots.length],
        x: DATA.HUB.x + Math.cos(angle) * 120,
        y: DATA.HUB.y + Math.sin(angle) * 120,
        cargoCount: 0, cargoValue: 0, target: null, viaHub: false,
        phase: Math.random() * Math.PI * 2
      });
    }
    bots.length = wanted.length;
    bots.forEach((bot, i) => { bot.type = wanted[i]; });
  }

  function segmentCrossesLocked(x1, y1, x2, y2) {
    const steps = 14;
    for (let i = 1; i < steps; i += 1) {
      const t = i / steps;
      if (inLockedZone(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) return true;
    }
    return false;
  }
  function botFindTarget(bot) {
    let best = null;
    let bestD = Infinity;
    for (const meme of memes) {
      if (meme.taken || meme.flying || meme.claimedBy) continue;
      if (!state.zones[meme.zoneId].unlocked) continue;
      const d = dist2(bot.x, bot.y, meme.x, meme.y);
      if (d < bestD) { bestD = d; best = meme; }
    }
    if (best) best.claimedBy = bot;
    bot.target = best;
    bot.viaHub = Boolean(best && segmentCrossesLocked(bot.x, bot.y, best.x, best.y));
    return best;
  }
  function botMoveToward(bot, tx, ty, speed, dt) {
    const dx = tx - bot.x;
    const dy = ty - bot.y;
    const d = Math.hypot(dx, dy);
    if (d < 4) return true;
    const step = Math.min(d, speed * dt);
    bot.x += dx / d * step;
    bot.y += dy / d * step;
    return d - step < 6;
  }
  function updateBot(bot, dt) {
    const stats = Logic.botStats(state, bot.type);
    const full = bot.cargoCount >= stats.capacity;
    if (full || (!bot.target && bot.cargoCount > 0 && !botFindTarget(bot))) {
      if (bot.target) { bot.target.claimedBy = null; bot.target = null; }
      if (botMoveToward(bot, DATA.HUB.x, DATA.HUB.y, stats.speed, dt) ||
          nearHub(bot.x, bot.y, DATA.HUB.publishRadius)) {
        if (bot.cargoCount > 0) {
          const gained = Logic.publishBotCargo(state, bot.cargoCount, bot.cargoValue);
          floater(DATA.HUB.x + (Math.random() * 80 - 40), DATA.HUB.y - 70,
            '+' + fmt(gained), '#9fd8ff');
          bot.cargoCount = 0;
          bot.cargoValue = 0;
          checkUnlocks();
        }
      }
      return;
    }
    if (!bot.target || bot.target.taken || bot.target.flying) {
      if (bot.target && bot.target.claimedBy === bot) bot.target.claimedBy = null;
      bot.target = null;
      if (!botFindTarget(bot)) {
        // Nada que recoger: espera junto a La Redacción.
        botMoveToward(bot, DATA.HUB.x + Math.cos(bot.phase) * 150,
          DATA.HUB.y + Math.sin(bot.phase) * 150, stats.speed * 0.6, dt);
        return;
      }
    }
    if (bot.viaHub) {
      if (botMoveToward(bot, DATA.HUB.x, DATA.HUB.y, stats.speed, dt)) bot.viaHub = false;
      return;
    }
    const target = bot.target;
    botMoveToward(bot, target.x, target.y, stats.speed, dt);
    // Recoge todo lo que tenga cerca, hasta llenar su caja.
    memesNear(bot.x, bot.y, stats.radius, (meme) => {
      if (bot.cargoCount >= stats.capacity) return;
      if (meme.taken || meme.flying) return;
      if (meme.claimedBy && meme.claimedBy !== bot) return;
      if (!state.zones[meme.zoneId].unlocked) return;
      const result = Logic.collectMemeForBot(state, meme.zoneId, meme.index);
      if (result.ok) {
        meme.taken = true;
        meme.claimedBy = null;
        bot.cargoCount += 1;
        bot.cargoValue += result.value;
        if (result.type === 'explosive') {
          rings.push({ x: meme.x, y: meme.y, born: performance.now(),
            maxR: DATA.SPECIALS.explosiveRadius, color: '#ff7b54' });
          memesNear(meme.x, meme.y, DATA.SPECIALS.explosiveRadius, (near) => {
            if (bot.cargoCount >= stats.capacity || near.taken || near.flying) return;
            if (near.claimedBy && near.claimedBy !== bot) return;
            if (!state.zones[near.zoneId].unlocked) return;
            const chained = Logic.collectMemeForBot(state, near.zoneId, near.index);
            if (chained.ok) {
              near.taken = true;
              near.claimedBy = null;
              bot.cargoCount += 1;
              bot.cargoValue += chained.value;
              if (chained.clearedNow) onZoneCleared(near.zoneId, chained.keyEarned);
            }
          });
        }
        if (result.clearedNow) onZoneCleared(meme.zoneId, result.keyEarned);
        checkUnlocks();
      }
    });
    if (target.taken) bot.target = null;
  }

  // ---------- Dibujo ----------
  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  function draw(now) {
    const dpr = Number(canvas.dataset.dpr || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#150b2e';
    ctx.fillRect(0, 0, viewW, viewH);

    const shakeX = shake > 0 ? (Math.random() - 0.5) * shake : 0;
    const shakeY = shake > 0 ? (Math.random() - 0.5) * shake : 0;
    const camX = camera.x + shakeX;
    const camY = camera.y + shakeY;
    const toScreenX = (x) => (x - camX) * zoom + viewW / 2;
    const toScreenY = (y) => (y - camY) * zoom + viewH / 2;
    const view = {
      minX: camX - viewW / 2 / zoom - 80, maxX: camX + viewW / 2 / zoom + 80,
      minY: camY - viewH / 2 / zoom - 80, maxY: camY + viewH / 2 / zoom + 80
    };
    const visible = (x, y, r) =>
      x + r > view.minX && x - r < view.maxX && y + r > view.minY && y - r < view.maxY;

    ctx.save();
    ctx.translate(viewW / 2, viewH / 2);
    ctx.scale(zoom, zoom);
    ctx.translate(-camX, -camY);

    // Pasillos en cruz que unen las zonas con el hub.
    ctx.fillStyle = '#2a1a52';
    ctx.fillRect(DATA.WORLD.minX, -300, DATA.WORLD.maxX - DATA.WORLD.minX, 600);
    ctx.fillRect(-360, DATA.WORLD.minY, 720, DATA.WORLD.maxY - DATA.WORLD.minY);

    // Zonas: de gris/caos a color/luz según % limpio.
    DATA.ZONES.forEach((zone) => {
      if (!visible(zone.x + zone.w / 2, zone.y + zone.h / 2, zone.w)) return;
      const zs = state.zones[zone.id];
      const progress = Logic.zoneProgress(state, zone.id);
      const sat = zs.unlocked ? 18 + progress * 55 : 6;
      const light = zs.unlocked ? 17 + progress * 17 : 13;
      roundRect(ctx, zone.x, zone.y, zone.w, zone.h, 36);
      ctx.fillStyle = 'hsl(' + zone.hue + ', ' + sat + '%, ' + light + '%)';
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = zs.cleared ? '#7ee787'
        : 'hsla(' + zone.hue + ', 70%, 65%, .55)';
      ctx.stroke();
      // Puntos decorativos del campo.
      ctx.fillStyle = 'rgba(255,255,255,.07)';
      const step = 110;
      for (let gx = zone.x + 55; gx < zone.x + zone.w; gx += step) {
        for (let gy = zone.y + 55; gy < zone.y + zone.h; gy += step) {
          if (!visible(gx, gy, 10)) continue;
          ctx.beginPath(); ctx.arc(gx, gy, 5, 0, Math.PI * 2); ctx.fill();
        }
      }
      if (!zs.unlocked) {
        ctx.fillStyle = 'rgba(8,4,24,.45)';
        roundRect(ctx, zone.x, zone.y, zone.w, zone.h, 36);
        ctx.fill();
      }
      // Rótulo de la zona.
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.font = '700 34px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      const remaining = Logic.zoneRemaining(state, zone.id);
      const label = zone.icon + ' ' + zone.name +
        (zs.unlocked
          ? (zs.cleared ? ' ✨ ¡limpio!' : ' · quedan ' + fmt(remaining) +
             ' (' + Math.floor(progress * 100) + ' %)')
          : ' 🔒');
      ctx.fillText(label, zone.x + 26, zone.y + 20);
      if (!zs.unlocked) {
        ctx.font = '26px system-ui, sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,.8)';
        ctx.fillText('Necesitas una 🔑 llave viral (limpia otra zona)',
          zone.x + 26, zone.y + 66);
      }
    });

    // Memes del campo (solo los visibles).
    const memeSize = 38;
    for (const meme of memes) {
      if (meme.taken || meme.flying) continue;
      if (!visible(meme.x, meme.y, 40)) continue;
      const locked = !state.zones[meme.zoneId].unlocked;
      const bob = Math.sin(now / 420 + meme.index * 1.7) * 3;
      ctx.globalAlpha = locked ? 0.32 : 1;
      if (meme.type === 'golden' && !locked) {
        ctx.beginPath();
        ctx.arc(meme.x, meme.y + bob, 30 + Math.sin(now / 180) * 5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,209,102,.28)';
        ctx.fill();
      }
      ctx.drawImage(memeSprite(meme),
        meme.x - memeSize / 2, meme.y + bob - memeSize / 2, memeSize, memeSize);
      ctx.globalAlpha = 1;
    }
    // Memes volando hacia el jugador.
    for (const f of flying) {
      ctx.drawImage(memeSprite(f.meme), f.x - 17, f.y - 17, 34, 34);
    }

    // La Redacción (hub).
    const hub = DATA.HUB;
    ctx.beginPath(); ctx.arc(hub.x, hub.y, hub.radius, 0, Math.PI * 2);
    ctx.fillStyle = '#3a2480'; ctx.fill();
    ctx.lineWidth = 5; ctx.strokeStyle = '#ffb020'; ctx.stroke();
    ctx.beginPath();
    ctx.arc(hub.x, hub.y, hub.publishRadius + Math.sin(now / 500) * 6, 0, Math.PI * 2);
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(126,231,135,.5)';
    ctx.setLineDash([14, 12]); ctx.stroke(); ctx.setLineDash([]);
    roundRect(ctx, hub.x - 105, hub.y - 78, 210, 140, 18);
    ctx.fillStyle = '#f4efff'; ctx.fill();
    ctx.strokeStyle = '#ffb020'; ctx.lineWidth = 4; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '64px system-ui, sans-serif';
    ctx.fillText('📰', hub.x, hub.y - 22);
    ctx.font = '700 27px system-ui, sans-serif';
    ctx.fillStyle = '#2b1a52';
    ctx.fillText('La Redacción', hub.x, hub.y + 34);
    ctx.font = '21px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,.85)';
    ctx.fillText('Publica aquí tus memes 🛒 tienda', hub.x, hub.y + 112);

    // Anillos de explosión.
    rings = rings.filter((ring) => now - ring.born < 480);
    for (const ring of rings) {
      const t = (now - ring.born) / 480;
      ctx.beginPath(); ctx.arc(ring.x, ring.y, ring.maxR * t, 0, Math.PI * 2);
      ctx.lineWidth = 7 * (1 - t);
      ctx.strokeStyle = ring.color;
      ctx.globalAlpha = 1 - t;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Bots.
    for (const bot of bots) {
      if (!visible(bot.x, bot.y, 60)) continue;
      const def = DATA.BOTS.find((b) => b.id === bot.type);
      const bob = Math.sin(now / 300 + bot.phase) * 3;
      ctx.beginPath();
      ctx.ellipse(bot.x, bot.y + 20, 20, 7, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fill();
      ctx.font = '42px system-ui, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(def.icon, bot.x, bot.y + bob);
      if (bot.cargoCount > 0) {
        ctx.font = '700 19px system-ui, sans-serif';
        const label = '🎒' + bot.cargoCount;
        const w = ctx.measureText(label).width + 16;
        roundRect(ctx, bot.x - w / 2, bot.y - 52 + bob, w, 26, 13);
        ctx.fillStyle = 'rgba(27,16,53,.88)'; ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.fillText(label, bot.x, bot.y - 38 + bob);
      }
    }

    // Jugador + radio de la herramienta.
    const tool = Logic.currentTool(state);
    ctx.beginPath(); ctx.arc(player.x, player.y, tool.radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,176,32,.07)'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,176,32,.4)';
    ctx.setLineDash([8, 8]); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath();
    ctx.ellipse(player.x, player.y + 26, 24, 8, 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fill();
    const walkBob = player.moving ? Math.abs(Math.sin(now / 110)) * 5 : 0;
    ctx.beginPath(); ctx.arc(player.x, player.y - walkBob, 27, 0, Math.PI * 2);
    ctx.fillStyle = '#ffb020'; ctx.fill();
    ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.font = '36px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('😎', player.x, player.y - walkBob + 1);
    ctx.font = '24px system-ui, sans-serif';
    ctx.fillText(tool.icon, player.x + 30, player.y + 18 - walkBob);
    // Arco de mochila.
    const cap = Logic.backpackCapacity(state);
    if (cap > 0) {
      ctx.beginPath();
      ctx.arc(player.x, player.y - walkBob, 34, -Math.PI / 2,
        -Math.PI / 2 + Math.PI * 2 * clamp(state.backpack.count / cap, 0, 1));
      ctx.lineWidth = 6;
      ctx.strokeStyle = state.backpack.count >= cap ? '#ff6b5e' : '#7ee787';
      ctx.stroke();
    }

    // Partículas y textos flotantes.
    particles = particles.filter((p) => now - p.born < p.life);
    for (const p of particles) {
      const t = (now - p.born) / 1000;
      ctx.globalAlpha = 1 - (now - p.born) / p.life;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x + p.vx * t, p.y + p.vy * t + 160 * t * t, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    floaters = floaters.filter((f) => now - f.born < 1500);
    ctx.font = '800 27px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const f of floaters) {
      const t = (now - f.born) / 1500;
      ctx.globalAlpha = 1 - t;
      ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(20,10,45,.85)';
      ctx.strokeText(f.text, f.x, f.y - t * 64);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y - t * 64);
    }
    ctx.globalAlpha = 1;
    ctx.restore();

    drawMinimap();
    drawHubArrow(toScreenX, toScreenY);
  }

  function drawMinimap() {
    const w = viewW < 560 ? 104 : 148;
    const h = w * (DATA.WORLD.maxY - DATA.WORLD.minY) /
      (DATA.WORLD.maxX - DATA.WORLD.minX);
    const x0 = viewW - w - 10;
    const y0 = viewH - h - 96;
    const sx = (x) => x0 + (x - DATA.WORLD.minX) /
      (DATA.WORLD.maxX - DATA.WORLD.minX) * w;
    const sy = (y) => y0 + (y - DATA.WORLD.minY) /
      (DATA.WORLD.maxY - DATA.WORLD.minY) * h;
    roundRect(ctx, x0 - 4, y0 - 4, w + 8, h + 8, 12);
    ctx.fillStyle = 'rgba(21,11,46,.78)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.25)'; ctx.lineWidth = 1; ctx.stroke();
    DATA.ZONES.forEach((zone) => {
      const zs = state.zones[zone.id];
      ctx.fillStyle = zs.cleared ? '#7ee787'
        : zs.unlocked ? 'hsl(' + zone.hue + ', 65%, 55%)' : '#4a4360';
      ctx.fillRect(sx(zone.x), sy(zone.y),
        Math.max(3, sx(zone.x + zone.w) - sx(zone.x)),
        Math.max(3, sy(zone.y + zone.h) - sy(zone.y)));
    });
    ctx.fillStyle = '#ffb020';
    ctx.beginPath(); ctx.arc(sx(0), sy(0), 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#9fd8ff';
    bots.forEach((bot) => {
      ctx.beginPath(); ctx.arc(sx(bot.x), sy(bot.y), 2, 0, Math.PI * 2); ctx.fill();
    });
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#ffb020'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(sx(player.x), sy(player.y), 4.5, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }

  function drawHubArrow(toScreenX, toScreenY) {
    const full = state.backpack.count >= Logic.backpackCapacity(state);
    if (!full) return;
    const hx = toScreenX(DATA.HUB.x);
    const hy = toScreenY(DATA.HUB.y);
    if (hx > 40 && hx < viewW - 40 && hy > 40 && hy < viewH - 40) return;
    const angle = Math.atan2(hy - viewH / 2, hx - viewW / 2);
    const ax = viewW / 2 + Math.cos(angle) * Math.min(viewW, viewH) * 0.36;
    const ay = viewH / 2 + Math.sin(angle) * Math.min(viewW, viewH) * 0.36;
    ctx.save();
    ctx.translate(ax, ay);
    ctx.rotate(angle);
    ctx.fillStyle = '#7ee787';
    ctx.beginPath();
    ctx.moveTo(22, 0); ctx.lineTo(-12, -13); ctx.lineTo(-12, 13);
    ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.font = '700 15px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff';
    ctx.fillText('📰', ax, ay - 22);
  }

  // ---------- HUD y objetivo ----------
  function currentZoneInfo() {
    const zone = zoneAt(player.x, player.y);
    if (zone) {
      const zs = state.zones[zone.id];
      const progress = Logic.zoneProgress(state, zone.id);
      return {
        title: zone.icon + ' ' + zone.name,
        detail: zs.unlocked
          ? (zs.cleared ? '✨ ¡Limpio!' :
             'quedan ' + fmt(Logic.zoneRemaining(state, zone.id)) +
             ' · ' + Math.floor(progress * 100) + ' % limpio')
          : '🔒 bloqueada',
        progress
      };
    }
    if (nearHub(player.x, player.y, DATA.HUB.radius + 80)) {
      return { title: '📰 La Redacción', detail: 'publica y compra aquí', progress: null };
    }
    return { title: '🛣️ De camino…', detail: '', progress: null };
  }

  function objectiveText() {
    const cap = Logic.backpackCapacity(state);
    if (Logic.allZonesCleared(state)) {
      return '✨ ¡Internet limpio! Nueva temporada en 🗺️ Zonas (★)';
    }
    if (state.keys > 0 && DATA.ZONES.some((z) => !state.zones[z.id].unlocked)) {
      return '🔑 Tienes una llave viral: abre una zona en 🗺️ Zonas';
    }
    if (state.backpack.count >= cap) return '🎒 Mochila llena: vuelve a 📰 La Redacción';
    if (nearHub(player.x, player.y, DATA.HUB.publishRadius)) {
      const next = Logic.nextTool(state);
      if (next && state.risas >= next.cost) {
        return '🛒 Puedes comprar: ' + next.icon + ' ' + next.name;
      }
      return '🚶 Sal a un campo y recoge memes (WASD o arrastra)';
    }
    const zone = zoneAt(player.x, player.y);
    if (zone && state.zones[zone.id].unlocked && !state.zones[zone.id].cleared) {
      return '🧹 Limpia ' + zone.name + ': quedan ' +
        fmt(Logic.zoneRemaining(state, zone.id)) + ' memes';
    }
    return '🎒 Recoge memes y publícalos en 📰 La Redacción';
  }

  function updateHud() {
    els.risas.textContent = fmt(state.risas);
    const cap = Logic.backpackCapacity(state);
    els.backpackCount.textContent = state.backpack.count + '/' + cap;
    els.backpack.classList.toggle('full', state.backpack.count >= cap);
    els.keys.hidden = state.keys <= 0;
    els.keysCount.textContent = state.keys;
    els.stars.hidden = state.stars <= 0;
    els.starsCount.textContent = state.stars;
    els.zonesDot.hidden = !(state.keys > 0 &&
      DATA.ZONES.some((z) => !state.zones[z.id].unlocked));
    const info = currentZoneInfo();
    els.zone.innerHTML = '';
    const title = document.createElement('div');
    title.textContent = info.title;
    els.zone.appendChild(title);
    if (info.detail) {
      const detail = document.createElement('div');
      detail.textContent = info.detail;
      els.zone.appendChild(detail);
    }
    if (info.progress !== null) {
      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('div');
      fill.style.width = Math.round(info.progress * 100) + '%';
      bar.appendChild(fill);
      els.zone.appendChild(bar);
    }
    els.objective.textContent = objectiveText();
  }

  // ---------- Paneles ----------
  let panelOpen = null; // 'shop' | 'zones' | 'collection' | 'settings'
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function shopButton(icon, name, desc, metaHtml, disabled, onClick) {
    const li = el('li');
    const btn = el('button', 'shop-item');
    btn.type = 'button';
    btn.disabled = disabled;
    btn.appendChild(el('span', 'shop-icon', icon));
    const main = el('span', 'shop-main');
    main.appendChild(el('span', 'shop-name', name));
    main.appendChild(el('span', 'shop-desc', desc));
    btn.appendChild(main);
    const meta = el('span', 'shop-meta');
    meta.innerHTML = metaHtml;
    btn.appendChild(meta);
    btn.addEventListener('click', onClick);
    li.appendChild(btn);
    return li;
  }
  const costHtml = (cost) => '<span class="shop-cost">😂 ' + fmt(cost) + '</span>';

  function renderShop() {
    const body = els.panelBody;
    body.innerHTML = '';
    const atHub = nearHub(player.x, player.y, DATA.HUB.publishRadius + 90);
    body.appendChild(el('p', 'hint',
      'Tienes 😂 ' + fmt(state.risas) + ' risas.' +
      (atHub ? '' : ' ⚠️ La tienda está en 📰 La Redacción: vuelve al centro para comprar.')));

    body.appendChild(el('h3', null, '🧰 Herramienta de recogida'));
    const toolList = el('ul', 'shop-list');
    const tool = Logic.currentTool(state);
    const next = Logic.nextTool(state);
    if (next) {
      toolList.appendChild(shopButton(next.icon, next.name,
        next.description + ' Radio ' + tool.radius + ' → ' + next.radius + '.',
        costHtml(next.cost),
        !atHub || state.risas < next.cost,
        () => {
          const result = Logic.buyTool(state);
          if (result.ok) {
            toast('🧰 Nueva herramienta: ' + result.tool.icon + ' ' + result.tool.name);
            burst(player.x, player.y, '#ffb020', 24);
            save(); renderShop(); updateHud();
          }
        }));
    } else {
      toolList.appendChild(shopButton(tool.icon, tool.name + ' (máxima)',
        tool.description, '<span class="shop-owned">MAX</span>', true, () => {}));
    }
    body.appendChild(toolList);
    body.appendChild(el('p', 'hint', 'Ahora llevas: ' + tool.icon + ' ' + tool.name +
      ' (radio ' + tool.radius + ').'));

    body.appendChild(el('h3', null, '⬆️ Mejoras'));
    const upgradeList = el('ul', 'shop-list');
    DATA.UPGRADES.forEach((def) => {
      const level = state.upgrades[def.id] || 0;
      const cost = Logic.upgradeCost(state, def.id);
      const maxed = !Number.isFinite(cost);
      upgradeList.appendChild(shopButton(def.icon, def.name,
        def.description,
        '<span class="shop-owned">Nv. ' + level + '</span><br>' +
          (maxed ? 'MAX' : costHtml(cost)),
        !atHub || maxed || state.risas < cost,
        () => {
          const result = Logic.buyUpgrade(state, def.id);
          if (result.ok) {
            toast('⬆️ ' + def.name + ' → nivel ' + result.level);
            save(); renderShop(); updateHud();
          }
        }));
    });
    body.appendChild(upgradeList);

    body.appendChild(el('h3', null, '🤖 Bots ayudantes (' + Logic.botsTotal(state) +
      '/' + DATA.MAX_BOTS + ')'));
    const botList = el('ul', 'shop-list');
    DATA.BOTS.forEach((def) => {
      const owned = state.bots[def.id] || 0;
      const cost = Logic.botCost(state, def.id);
      const stats = Logic.botStats(state, def.id);
      botList.appendChild(shopButton(def.icon, def.name,
        def.description + ' Caja: ' + stats.capacity + ' memes.',
        '<span class="shop-owned">×' + owned + '</span><br>' + costHtml(cost),
        !atHub || state.risas < cost || Logic.botsTotal(state) >= DATA.MAX_BOTS,
        () => {
          const result = Logic.buyBot(state, def.id);
          if (result.ok) {
            toast(def.icon + ' ¡Bot en marcha! Ya tienes ' + result.count + '.');
            syncBotFleet();
            checkUnlocks();
            save(); renderShop(); updateHud();
          }
        }));
    });
    body.appendChild(botList);
  }

  function renderZones() {
    const body = els.panelBody;
    body.innerHTML = '';
    body.appendChild(el('p', 'hint',
      '🔑 Llaves virales: ' + state.keys +
      '. Limpiar un campo al 100 % da una llave para abrir la zona que elijas ' +
      'y un bonus permanente global.'));
    DATA.ZONES.forEach((zone) => {
      const zs = state.zones[zone.id];
      const progress = Logic.zoneProgress(state, zone.id);
      const card = el('div', 'zone-card' + (zs.unlocked ? '' : ' locked'));
      card.appendChild(el('div', 'shop-name',
        zone.icon + ' ' + zone.name + (zs.cleared ? ' ✨' : zs.unlocked ? '' : ' 🔒')));
      card.appendChild(el('div', 'shop-desc', zone.description));
      const bar = el('div', 'bar');
      const fill = el('div');
      fill.style.width = Math.round(progress * 100) + '%';
      bar.appendChild(fill);
      card.appendChild(bar);
      card.appendChild(el('div', 'shop-desc',
        zs.unlocked
          ? 'Quedan ' + fmt(Logic.zoneRemaining(state, zone.id)) + ' de ' +
            fmt(zone.count) + ' memes (' + Math.floor(progress * 100) +
            ' % limpio) · ' + fmt(Logic.memeValue(state, zone.id, 'normal')) +
            ' risas/meme'
          : zone.count + ' memes · ' + zone.value + ' risas/meme base'));
      card.appendChild(el('div', 'shop-desc',
        'Bonus al limpiar: ' + zone.bonus.text +
        (zs.cleared ? ' ✅ activo' : '')));
      if (!zs.unlocked) {
        const btn = el('button', 'btn btn-primary',
          state.keys > 0 ? '🔑 Abrir con una llave viral' : '🔒 Necesitas una llave viral');
        btn.type = 'button';
        btn.disabled = state.keys <= 0;
        btn.style.marginTop = '.5rem';
        btn.addEventListener('click', () => {
          const result = Logic.unlockZone(state, zone.id);
          if (result.ok) {
            toast('🔓 ¡Zona abierta: ' + zone.icon + ' ' + zone.name + '!');
            save(); renderZones(); updateHud();
          }
        });
        card.appendChild(btn);
      }
      body.appendChild(card);
    });

    if (Logic.allZonesCleared(state)) {
      body.appendChild(el('h3', null, '🔁 Nueva temporada'));
      body.appendChild(el('p', 'hint',
        'Internet está impoluto. Puedes reiniciar los campos a cambio de ' +
        'una ★ estrella viral (+10 % de valor permanente). Conservas ' +
        'herramienta, mejoras, bots, frases y logros. Estrellas: ' + state.stars + '.'));
      const btn = el('button', 'btn btn-primary', '🔁 Empezar nueva temporada (+1 ★)');
      btn.type = 'button';
      btn.addEventListener('click', async () => {
        const ok = await confirmModal('¿Nueva temporada?',
          'Los campos se volverán a llenar de memes y las zonas se cerrarán ' +
          '(salvo el Foro perdido). Ganarás 1 ★ estrella viral permanente.',
          'Sí, nueva temporada');
        if (!ok) return;
        const result = Logic.newSeason(state);
        if (result.ok) {
          afterStateReplaced();
          toast('🔁 ¡Nueva temporada! Estrellas virales: ' + result.stars + ' ★');
          checkUnlocks();
          save(); renderZones(); updateHud();
        }
      });
      body.appendChild(btn);
    }
  }

  function renderCollection() {
    const body = els.panelBody;
    body.innerHTML = '';
    body.appendChild(el('h3', null, '🏆 Logros (' + state.achievements.length +
      '/' + DATA.ACHIEVEMENTS.length + ')'));
    const achievementList = el('ul', 'badge-list');
    DATA.ACHIEVEMENTS.forEach((def) => {
      const got = state.achievements.includes(def.id);
      const li = el('li', 'badge-item' + (got ? '' : ' locked'));
      li.appendChild(el('div', 'badge-name', (got ? def.icon : '🔒') + ' ' + def.name));
      li.appendChild(el('div', 'badge-desc', def.description));
      achievementList.appendChild(li);
    });
    body.appendChild(achievementList);

    body.appendChild(el('h3', null, '💬 Frases coleccionables (' +
      state.phrases.length + '/' + DATA.PHRASES.length + ')'));
    const phraseList = el('ul', 'phrase-list');
    DATA.PHRASES.forEach((def) => {
      const got = state.phrases.includes(def.id);
      phraseList.appendChild(el('li', 'phrase-item' + (got ? '' : ' locked'),
        got ? def.text : 'Frase por desbloquear… sigue limpiando internet.'));
    });
    body.appendChild(phraseList);

    body.appendChild(el('h3', null, '📊 Estadísticas'));
    const dl = el('dl', 'stats-list');
    const rows = [
      ['Risas actuales', fmt(state.risas)],
      ['Risas en total (histórico)', fmt(state.totalLifetime)],
      ['Memes recogidos', fmt(state.stats.collected)],
      ['Memes publicados', fmt(state.stats.published)],
      ['Viajes a La Redacción', fmt(state.stats.trips)],
      ['Zonas limpias', Logic.zonesCleared(state) + '/' + DATA.ZONES.length],
      ['Bots trabajando', fmt(Logic.botsTotal(state))],
      ['Memes dorados', fmt(state.stats.goldenMemes)],
      ['Memes explosivos', fmt(state.stats.explosiveMemes)],
      ['Estrellas virales', fmt(state.stars) + ' ★'],
      ['Temporadas', fmt(state.seasons)],
      ['Tiempo jugado', Logic.formatDuration(state.stats.playSeconds)],
      ['Partida creada', new Date(state.stats.startedAt).toLocaleDateString('es-ES')]
    ];
    rows.forEach(([label, value]) => {
      dl.appendChild(el('dt', null, label));
      dl.appendChild(el('dd', null, value));
    });
    body.appendChild(dl);
  }

  function renderSettings() {
    const body = els.panelBody;
    body.innerHTML = '';

    body.appendChild(el('h3', null, '☁️ Cuenta y progreso compartido'));
    const user = cloud.currentUser();
    const status = el('p', 'hint');
    const actions = el('div', 'actions');
    if (!cloud.isConfigured()) {
      status.textContent = 'La sincronización con cuenta de Google aún no está ' +
        'configurada en esta copia del juego. Tu progreso se guarda en este ' +
        'dispositivo y puedes moverlo con el código de partida.';
    } else if (user) {
      status.textContent = 'Sesión iniciada como ' + (user.email || 'tu cuenta de Google') +
        '. Tu progreso se sincroniza entre Windows y Android automáticamente.';
      const syncBtn = el('button', 'btn', 'Sincronizar ahora');
      syncBtn.type = 'button';
      syncBtn.addEventListener('click', () => syncNow(true));
      const logoutBtn = el('button', 'btn', 'Cerrar sesión');
      logoutBtn.type = 'button';
      logoutBtn.addEventListener('click', async () => {
        await cloud.signOut();
        toast('Sesión cerrada. Tu partida sigue guardada en este dispositivo.');
        renderSettings();
      });
      actions.appendChild(syncBtn);
      actions.appendChild(logoutBtn);
    } else {
      status.textContent = 'Inicia sesión con Google para compartir tu progreso ' +
        'entre Windows y Android. Sin sesión, la partida se guarda solo aquí.';
      const loginBtn = el('button', 'btn btn-primary', 'Iniciar sesión con Google');
      loginBtn.type = 'button';
      loginBtn.addEventListener('click', async () => {
        try { await cloud.signInWithGoogle(); }
        catch (err) { toast('⚠️ ' + err.message); }
      });
      actions.appendChild(loginBtn);
    }
    body.appendChild(status);
    body.appendChild(actions);

    body.appendChild(el('h3', null, '💾 Guardar y mover tu partida'));
    body.appendChild(el('p', 'hint',
      'La partida se guarda automáticamente en este dispositivo. El código ' +
      'de partida sirve como respaldo manual entre plataformas.'));
    const codeActions = el('div', 'actions');
    const exportBtn = el('button', 'btn', 'Exportar código');
    exportBtn.type = 'button';
    const importBtn = el('button', 'btn', 'Importar código');
    importBtn.type = 'button';
    codeActions.appendChild(exportBtn);
    codeActions.appendChild(importBtn);
    body.appendChild(codeActions);
    const label = el('label', 'code-label',
      'Código de partida (cópialo para llevarlo a otro dispositivo):');
    label.htmlFor = 'save-code';
    body.appendChild(label);
    const textarea = document.createElement('textarea');
    textarea.id = 'save-code';
    textarea.rows = 4;
    textarea.spellcheck = false;
    textarea.placeholder = 'Aquí aparecerá tu código al exportar, o pega uno para importar.';
    body.appendChild(textarea);

    exportBtn.addEventListener('click', async () => {
      save();
      const code = saveManager.exportCode(state);
      textarea.value = code;
      textarea.select();
      try {
        await navigator.clipboard.writeText(code);
        toast('📋 Código copiado. Pégalo en el otro dispositivo para importar tu partida.');
      } catch (err) {
        toast('Código generado: cópialo del cuadro de texto.');
      }
    });
    importBtn.addEventListener('click', async () => {
      const code = textarea.value.trim();
      if (!code) { toast('Pega primero un código de partida en el cuadro.'); return; }
      let imported;
      try {
        imported = saveManager.importCode(code);
      } catch (err) {
        toast('⚠️ ' + err.message);
        return;
      }
      const ok = await confirmModal('¿Importar esta partida?',
        'Sustituirá tu partida actual en este dispositivo por la del código (' +
        fmt(imported.totalLifetime) + ' risas históricas). Esta acción no se puede deshacer.',
        'Sí, importar');
      if (!ok) return;
      state = imported;
      const offline = Logic.applyOfflineEarnings(state, Date.now());
      afterStateReplaced();
      save();
      toast('✅ Partida importada.' +
        (offline.gained > 0 ? ' Tus bots publicaron +' + fmt(offline.gained) +
          ' risas mientras tanto.' : ''));
      closePanel();
    });

    body.appendChild(el('h3', null, '🎮 Ayuda'));
    const helpActions = el('div', 'actions');
    const helpBtn = el('button', 'btn', 'Ver cómo se juega');
    helpBtn.type = 'button';
    helpBtn.addEventListener('click', () => {
      closePanel();
      els.tutorial.hidden = false;
    });
    helpActions.appendChild(helpBtn);
    body.appendChild(helpActions);
    const privacy = el('p', 'hint');
    privacy.innerHTML = 'Meme lokura v0.2.0 · <a href="privacy.html">Política de privacidad</a>';
    body.appendChild(privacy);

    body.appendChild(el('h3', null, '⚠️ Zona peligrosa'));
    const resetBtn = el('button', 'btn btn-danger', 'Borrar partida por completo');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', async () => {
      const first = await confirmModal('¿Borrar la partida por completo?',
        'Se perderán risas, zonas limpias, herramientas, bots, logros y frases ' +
        'de este dispositivo. Si quieres conservarla, exporta antes el código.',
        'Continuar');
      if (!first) return;
      const second = await confirmModal('Última confirmación',
        '¿Seguro? No hay papelera de reciclaje para memes.', 'Sí, borrar todo');
      if (!second) return;
      saveManager.clear();
      state = Logic.createInitialState();
      afterStateReplaced();
      save();
      toast('🗑️ Partida borrada. ¡A limpiar internet desde cero!');
      closePanel();
      els.tutorial.hidden = false;
    });
    body.appendChild(resetBtn);
  }

  const PANELS = {
    shop: { title: '🛒 Tienda de La Redacción', render: renderShop },
    zones: { title: '🗺️ Zonas de internet', render: renderZones },
    collection: { title: '🏆 Colección', render: renderCollection },
    settings: { title: '⚙️ Ajustes', render: renderSettings }
  };
  function openPanel(name) {
    panelOpen = name;
    els.panelTitle.textContent = PANELS[name].title;
    els.panel.hidden = false;
    PANELS[name].render();
  }
  function closePanel() {
    panelOpen = null;
    els.panel.hidden = true;
  }
  function togglePanel(name) {
    if (panelOpen === name) closePanel();
    else openPanel(name);
  }
  $('btn-shop').addEventListener('click', () => togglePanel('shop'));
  $('btn-zones').addEventListener('click', () => togglePanel('zones'));
  $('btn-collection').addEventListener('click', () => togglePanel('collection'));
  $('btn-settings').addEventListener('click', () => togglePanel('settings'));
  $('panel-close').addEventListener('click', closePanel);

  // ---------- Guardado y sincronización ----------
  function save() {
    state.stats.lastSavedAt = Date.now();
    saveManager.save(state);
    scheduleCloudSync();
  }
  function scheduleCloudSync() {
    if (!cloud.isConfigured() || !cloud.currentUser()) return;
    if (cloudSyncTimer) return;
    cloudSyncTimer = setTimeout(() => {
      cloudSyncTimer = null;
      syncNow(false);
    }, 20000);
  }
  function afterStateReplaced() {
    player.x = state.player.x;
    player.y = state.player.y;
    // Nunca dejar al jugador atrapado dentro de una zona bloqueada
    // (p. ej. tras una nueva temporada o al importar una partida).
    if (inLockedZone(player.x, player.y)) {
      player.x = DATA.HUB.x;
      player.y = DATA.HUB.y + 90;
      state.player.x = player.x;
      state.player.y = player.y;
    }
    camera.x = player.x;
    camera.y = player.y;
    flying = [];
    floaters = [];
    buildWorld();
    syncBotFleet();
    bots.forEach((bot) => {
      bot.target = null;
      bot.viaHub = false;
      bot.cargoCount = 0;
      bot.cargoValue = 0;
    });
    checkUnlocks();
    updateHud();
  }
  async function syncNow(manual) {
    if (!cloud.isConfigured() || syncInProgress) return;
    if (!cloud.currentUser()) {
      if (manual) toast('Inicia sesión con Google para sincronizar tu progreso.');
      return;
    }
    syncInProgress = true;
    try {
      const result = await cloud.sync(state);
      if (result.action === 'pull' && result.remote) {
        state = result.remote;
        const offline = Logic.applyOfflineEarnings(state, Date.now());
        afterStateReplaced();
        saveManager.save(state, { keepTimestamp: true });
        toast('☁️ Partida descargada de tu cuenta.' +
          (offline.gained >= 1 ? ' Tus bots publicaron +' + fmt(offline.gained) +
            ' risas sin conexión.' : ''));
      } else if (result.action === 'conflict' && result.remote) {
        const useRemote = await confirmModal(
          'Tu partida ha cambiado en dos dispositivos',
          'En este dispositivo: ' + fmt(state.totalLifetime) + ' risas históricas. ' +
          'En tu cuenta: ' + fmt(result.remote.totalLifetime) + ' risas históricas. ' +
          '¿Quieres quedarte con la de tu cuenta? Cancelar conserva la de este dispositivo y la sube.',
          'Usar la de mi cuenta'
        );
        if (useRemote) {
          state = result.remote;
          state.sync.lastSyncedAt = state.sync.updatedAt;
          afterStateReplaced();
          saveManager.save(state, { keepTimestamp: true });
          toast('☁️ Partida de tu cuenta restaurada.');
        } else {
          state.sync.updatedAt = Date.now();
          await cloud.pushSave(state);
          state.sync.lastSyncedAt = state.sync.updatedAt;
          saveManager.save(state, { keepTimestamp: true });
          toast('☁️ Partida de este dispositivo subida a tu cuenta.');
        }
      } else if (manual) {
        toast(result.action === 'push'
          ? '☁️ Partida subida a tu cuenta.'
          : '☁️ Tu progreso ya está sincronizado.');
      }
      if (result.action === 'push' || result.action === 'none') {
        saveManager.save(state, { keepTimestamp: true });
      }
    } catch (err) {
      if (manual) toast('⚠️ ' + err.message);
    } finally {
      syncInProgress = false;
    }
  }

  async function handleAuthReturn(url) {
    try {
      const loggedIn = await cloud.handleAuthCallback(url);
      if (loggedIn) {
        toast('✅ Sesión iniciada con Google. Sincronizando tu progreso…');
        await syncNow(true);
        if (panelOpen === 'settings') renderSettings();
      }
    } catch (err) {
      toast('⚠️ ' + err.message);
    }
  }
  if (/[?&]code=|#access_token=/.test(window.location.href)) {
    handleAuthReturn(window.location.href).then(() => {
      window.history.replaceState(null, '', window.location.pathname);
    });
  }
  window.MemeLokuraSupabase.attachDeepLinkHandler(handleAuthReturn);

  // ---------- Arranque y bucle principal ----------
  if (inLockedZone(player.x, player.y)) {
    player.x = DATA.HUB.x;
    player.y = DATA.HUB.y + 90;
    camera.x = player.x;
    camera.y = player.y;
  }
  buildWorld();
  syncBotFleet();
  const offline = Logic.applyOfflineEarnings(state, Date.now());
  if (offline.gained >= 1 && offline.secondsAway >= 60) {
    buildWorld(); // los bots retiraron memes de los campos
    setTimeout(() => toast('🤖 Mientras no estabas, tus bots publicaron ' +
      fmt(offline.memes) + ' memes: +' + fmt(offline.gained) + ' risas.'), 700);
  }
  if (migratedFromV1) {
    setTimeout(() => toast('🎉 ¡Meme lokura se ha reinventado! Tu partida anterior ' +
      'se ha convertido: empiezas con 😂 ' + fmt(state.risas) + ' risas.'), 400);
  }
  checkUnlocks();
  updateHud();
  save();
  if (!state.tutorialSeen) els.tutorial.hidden = false;
  $('tutorial-start').addEventListener('click', () => {
    els.tutorial.hidden = true;
    if (!state.tutorialSeen) {
      state.tutorialSeen = true;
      save();
    }
  });
  if (cloud.isConfigured() && cloud.currentUser()) {
    setTimeout(() => syncNow(false), 1200);
  }

  let lastFrame = performance.now();
  let hudTimer = 0;
  let saveTimer = 0;
  function frame(now) {
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    if (els.tutorial.hidden) {
      updatePlayer(dt);
      bots.forEach((bot) => updateBot(bot, dt));
      state.stats.playSeconds += dt;
    }
    // Cámara suave que sigue al jugador.
    const lerp = 1 - Math.pow(0.0015, dt);
    camera.x += (player.x - camera.x) * lerp;
    camera.y += (player.y - camera.y) * lerp;
    shake = Math.max(0, shake - dt * 26);
    draw(now);
    hudTimer += dt;
    if (hudTimer >= 0.12) { hudTimer = 0; updateHud(); }
    saveTimer += dt;
    if (saveTimer >= 5) { saveTimer = 0; save(); }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      save();
      syncNow(false);
    } else {
      lastFrame = performance.now();
      syncNow(false);
    }
  });
  window.addEventListener('beforeunload', save);

  // PWA: el service worker solo funciona en https o localhost.
  if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* sin PWA, el juego sigue */ });
  }
})();
