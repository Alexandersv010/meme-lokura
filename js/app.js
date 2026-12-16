/*
 * Meme lokura v0.10.0 (en desarrollo, sin publicar) — mundo 3D en primera persona (Three.js).
 *
 * Recoges memes en campos temáticos, los llevas en la mochila a
 * La Redacción (hub central) y los publicas por risas. Herramientas
 * con radio creciente, bots ayudantes, zonas desbloqueables con
 * llaves virales y bonus permanentes al limpiar cada campo.
 *
 * La economía/progresión vive en game-logic.js (pura y probada);
 * el guardado en save-adapter.js y la nube en supabase-sync.js.
 * Este archivo simula el mundo, modela la escena 3D (todo
 * procedural + tarjetas de memes reales con licencia libre en
 * assets/memes/ con atribución) y escucha controles.
 * Three.js está vendorizado en js/vendor/ (MIT, sin CDN).
 */
import * as THREE from './vendor/three.module.js';

const DATA = window.MemeLokuraData;
const Logic = window.MemeLokuraLogic;
const Save = window.MemeLokuraSave;
const Terrain = window.MemeLokuraTerrain;
const HUMOR = DATA.HUMOR || {};
const SONGS = (window.MemeLokuraSongs && window.MemeLokuraSongs.SONGS) || [];
const config = window.MemeLokuraConfig || {};
const fmt = Logic.formatNumber;
const $ = (id) => document.getElementById(id);

// Escala mundo lógico (px de la v0.2.0) -> metros 3D. La lógica y el
// guardado siguen en coordenadas lógicas; solo cambia la vista.
const S = 0.05;
const EYE = 1.62; // altura de los ojos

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
  modalConfirm: $('modal-confirm'), modalCancel: $('modal-cancel'),
  minimap: $('minimap'), hubArrow: $('hub-arrow'), lookHint: $('look-hint'),
  jumpBtn: $('jump-btn'),
  crosshair: $('crosshair'), floaters: $('floaters'),
  manualHint: $('manual-hint'),
  humorTicker: $('humor-ticker'),
  radioBar: $('radio-bar'), radioTitle: $('radio-title'),
  radioLyric: $('radio-lyric'), radioPlay: $('radio-play'),
  radioNext: $('radio-next'), radioMute: $('radio-mute'),
  webglError: $('webgl-error'),
  memePopup: $('meme-popup'), memePopupTitle: $('meme-popup-title'),
  memePopupName: $('meme-popup-name'), memePopupDesc: $('meme-popup-desc'),
  memePopupMedia: $('meme-popup-media'), memePopupCredit: $('meme-popup-credit'),
  memePopupClose: $('meme-popup-close')
};

// Ajustes gráficos locales (fuera de la partida sincronizada).
const gfx = { quality: 'auto', invertY: false, sensitivity: 1 };
try {
  const saved = JSON.parse(window.localStorage.getItem('meme-lokura-gfx') || '{}');
  if (['auto', 'high', 'low'].includes(saved.quality)) gfx.quality = saved.quality;
  gfx.invertY = Boolean(saved.invertY);
  if (Number.isFinite(saved.sensitivity)) {
    gfx.sensitivity = Math.min(2, Math.max(0.4, saved.sensitivity));
  }
} catch (err) { /* ajustes por defecto */ }
function saveGfx() {
  try { window.localStorage.setItem('meme-lokura-gfx', JSON.stringify(gfx)); }
  catch (err) { /* sin almacenamiento */ }
}

// ---------- Utilidades ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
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

// ---------- Humor en directo (v0.10.0) ----------
// Comentarios graciosos durante el juego en una cinta discreta
// (no tapa la mira ni se encola como los toasts): al publicar, en
// hitos, por zona, en reposo y con eventos aleatorios con premio.
const lastFunnyLine = {};
function funnyLine(kind, zoneId) {
  const pool = zoneId && HUMOR.ZONE_LINES && HUMOR.ZONE_LINES[zoneId]
    ? HUMOR.ZONE_LINES[zoneId]
    : (HUMOR.LINES && HUMOR.LINES[kind]) || [];
  if (!pool.length) return null;
  let line = pool[Math.floor(Math.random() * pool.length)];
  if (pool.length > 1 && line === lastFunnyLine[kind + zoneId]) {
    line = pool[(pool.indexOf(line) + 1) % pool.length];
  }
  lastFunnyLine[kind + zoneId] = line;
  return line;
}
let tickerTimer = null;
function showTicker(text, ms) {
  if (!text || !els.humorTicker) return;
  els.humorTicker.textContent = text;
  els.humorTicker.hidden = false;
  els.humorTicker.classList.remove('show');
  void els.humorTicker.offsetWidth; // reinicia la animación
  els.humorTicker.classList.add('show');
  if (tickerTimer) clearTimeout(tickerTimer);
  tickerTimer = setTimeout(() => { els.humorTicker.hidden = true; }, ms || 4600);
}
function funnyTicker(kind, zoneId, chance) {
  if (chance !== undefined && Math.random() > chance) return;
  showTicker(funnyLine(kind, zoneId));
}
let lastZoneLineId = null;
let idleLineTimer = 38;
let funnyEventTimer = 70 + Math.random() * 50;
let lastCollectedMilestone = 0;
function updateHumor(dt) {
  if (panelOpen || memePopupOpen || !els.tutorial.hidden) return;
  const zone = zoneAt(player.x, player.y);
  const zoneId = zone ? zone.id
    : nearHub(player.x, player.y, DATA.HUB.radius + 80) ? 'hub' : null;
  if (zoneId && zoneId !== lastZoneLineId) {
    lastZoneLineId = zoneId;
    funnyTicker(null, zoneId, 0.85);
    idleLineTimer = Math.max(idleLineTimer, 30);
  }
  const milestone = Math.floor(state.stats.collected / 100);
  if (milestone > lastCollectedMilestone) {
    lastCollectedMilestone = milestone;
    if (milestone > 0) funnyTicker('collectMilestone');
  }
  idleLineTimer -= dt;
  if (idleLineTimer <= 0) {
    idleLineTimer = 45 + Math.random() * 35;
    funnyTicker('idle', null, 0.8);
  }
  funnyEventTimer -= dt;
  if (funnyEventTimer <= 0) {
    funnyEventTimer = 85 + Math.random() * 70;
    const events = HUMOR.EVENTS || [];
    if (events.length) {
      const event = events[Math.floor(Math.random() * events.length)];
      const result = Logic.applyFunnyEvent(state);
      showTicker(event.icon + ' ' + event.title + ': ' + event.text +
        ' (+' + fmt(result.gained) + ' 😂)', 6500);
      floater(player.x, player.y - 70, event.icon + ' +' + fmt(result.gained),
        '#ffd166');
      burst(player.x, player.y, '#ffd166', 18);
      checkUnlocks();
      save();
      updateHud();
    }
  }
}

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
        groundH: 0, // se rellena abajo con la altura del terreno
        flying: false,
        claimedBy: null,
        mesh: null, instanceId: -1, hidden3d: false
      };
      meme.groundH = Terrain.heightAt(meme.x, meme.y);
      memes.push(meme);
      const key = cellKey(meme.x, meme.y);
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(meme);
    }
  });
  refreshMemeInstances();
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
  // Lóbulo orgánico de la zona (v0.6.0), no el rectángulo lógico:
  // la barrera visual y la colisión de zona bloqueada coinciden.
  return Terrain.zoneAt(x, y);
}
function inLockedZone(x, y) {
  const zone = zoneAt(x, y);
  return Boolean(zone && !state.zones[zone.id].unlocked);
}
const nearHub = (x, y, radius) =>
  dist2(x, y, DATA.HUB.x, DATA.HUB.y) <= radius * radius;

// ---------- Jugador y mirada en primera persona ----------
const player = {
  x: state.player.x, y: state.player.y, vx: 0, vy: 0, moving: false,
  h: 0, // altura de los pies (metros sobre el nivel del agua)
  vH: 0, grounded: true, camH: 0 // camH = altura suavizada de cámara
};
player.h = Terrain.heightAt(player.x, player.y);
player.camH = player.h;
let jumpHintShown = false;
const JUMP_VELOCITY = 10.3; // ápice ≈ 2,95 m con gravedad 18: supera
const GRAVITY = 18;        // las terrazas de 2,35 m sin escalar paredes
function tryJump() {
  if (panelOpen || memePopupOpen || !els.tutorial.hidden) return;
  if (!state.jumpUnlocked) {
    if (!jumpHintShown) {
      jumpHintShown = true;
      toast('👟 Aún no puedes saltar: compra las Zapatillas con muelles ' +
        'en la tienda de La Redacción (😂 ' + fmt(DATA.JUMP_ABILITY.cost) + ').');
    }
    return;
  }
  if (!player.grounded) return; // sin doble salto
  player.grounded = false;
  player.vH = JUMP_VELOCITY;
}
// yaw=0 mira al norte (-y, hacia La Redacción desde el spawn);
// girar a la derecha aumenta yaw. pitch>0 mira hacia arriba.
let yaw = 0;
let pitch = -0.06;
let fov = 72;
const lookForward = () => ({ x: Math.sin(yaw), y: -Math.cos(yaw) });
const lookRight = () => ({ x: Math.cos(yaw), y: Math.sin(yaw) });

function applyLook(dx, dy, scale) {
  const sens = 0.0026 * gfx.sensitivity * (scale || 1);
  yaw += dx * sens;
  pitch += (gfx.invertY ? dy : -dy) * sens;
  pitch = clamp(pitch, -1.25, 1.25);
}

const keysDown = new Set();
window.addEventListener('keydown', (event) => {
  const k = event.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) {
    event.preventDefault();
  }
  keysDown.add(k);
  if (k === 'escape') { if (memePopupOpen) closeMemePopup(); else closePanel(); }
  if (k === ' ' && !event.repeat) tryJump();
  if (k === 'e') togglePanel('shop');
  if (k === 'm' || k === 'tab') { event.preventDefault(); togglePanel('zones'); }
});
window.addEventListener('keyup', (event) => keysDown.delete(event.key.toLowerCase()));
if (els.jumpBtn) {
  els.jumpBtn.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    tryJump();
  });
}
function refreshJumpButton() {
  if (els.jumpBtn) els.jumpBtn.hidden = !state.jumpUnlocked;
}
window.addEventListener('blur', () => keysDown.clear());

// Entrada táctil/ratón sin peleas:
// - Ratón: primer clic en el mundo = pointer lock para mirar (ese
//   clic NO recoge); con el ratón capturado, clic izquierdo recoge
//   el meme bajo la mira si llevas las manos (v0.8.0). Arrastrar
//   también mira (respaldo sin pointer lock) y un arrastre nunca
//   recoge al soltar.
// - Táctil: mitad izquierda = joystick de movimiento; mitad
//   derecha = arrastrar para mirar. Toque corto sin desplazamiento
//   = recoger el meme tocado (con las manos); arrastre = mirar o
//   mover el joystick. Cada dedo, su puntero.
let joyPointerId = null;
let joyOrigin = null;
let joyVector = { x: 0, y: 0 };
let joyDownAt = 0;
let joyMoved = false;
let lookPointerId = null;
let lookLast = null;
let lookDownAt = null;
let lookMoved = false;
let mouseDownAt = null;
let mouseDragged = false;
let pointerLockFailed = false; // si el navegador no captura, clic = recoger
const isLocked = () => document.pointerLockElement === canvas;

function exitPointerLock() {
  if (isLocked() && document.exitPointerLock) document.exitPointerLock();
}
document.addEventListener('pointerlockchange', updateLookHint);
document.addEventListener('mousemove', (event) => {
  if (isLocked() && !panelOpen && !memePopupOpen && els.tutorial.hidden) {
    applyLook(event.movementX || 0, event.movementY || 0);
  }
});
canvas.addEventListener('wheel', (event) => {
  event.preventDefault();
  fov = clamp(fov + Math.sign(event.deltaY) * 4, 52, 88);
}, { passive: false });

canvas.addEventListener('pointerdown', (event) => {
  if (panelOpen || memePopupOpen || !els.tutorial.hidden) return;
  if (event.pointerType === 'mouse') {
    if (isLocked()) {
      // Ratón ya capturado: el clic izquierdo es para recoger a
      // mano (con herramienta automática no hace nada).
      if (event.button === 0) tryManualCollect();
      return;
    }
    mouseDownAt = { x: event.clientX, y: event.clientY };
    mouseDragged = false;
    lookPointerId = event.pointerId;
    lookLast = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
    return;
  }
  if (event.clientX < window.innerWidth * 0.45 && joyPointerId === null) {
    joyPointerId = event.pointerId;
    joyOrigin = { x: event.clientX, y: event.clientY };
    joyVector = { x: 0, y: 0 };
    joyDownAt = performance.now();
    joyMoved = false;
    els.joystick.hidden = false;
    els.joystick.style.left = event.clientX + 'px';
    els.joystick.style.top = event.clientY + 'px';
    els.joystickKnob.style.transform = 'translate(-50%, -50%)';
  } else if (lookPointerId === null) {
    lookPointerId = event.pointerId;
    lookLast = { x: event.clientX, y: event.clientY };
    lookDownAt = { x: event.clientX, y: event.clientY, t: performance.now() };
    lookMoved = false;
  } else {
    return;
  }
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', (event) => {
  if (event.pointerId === joyPointerId && joyOrigin) {
    let dx = event.clientX - joyOrigin.x;
    let dy = event.clientY - joyOrigin.y;
    if (Math.hypot(dx, dy) > 12) joyMoved = true;
    const len = Math.hypot(dx, dy);
    const max = 52;
    if (len > max) { dx = dx / len * max; dy = dy / len * max; }
    joyVector = { x: dx / max, y: dy / max };
    els.joystickKnob.style.transform =
      'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
  } else if (event.pointerId === lookPointerId && lookLast && !isLocked()) {
    const dx = event.clientX - lookLast.x;
    const dy = event.clientY - lookLast.y;
    lookLast = { x: event.clientX, y: event.clientY };
    if (mouseDownAt &&
        Math.hypot(event.clientX - mouseDownAt.x, event.clientY - mouseDownAt.y) > 6) {
      mouseDragged = true;
    }
    if (lookDownAt &&
        Math.hypot(event.clientX - lookDownAt.x, event.clientY - lookDownAt.y) > 12) {
      lookMoved = true;
    }
    applyLook(dx, dy, event.pointerType === 'mouse' ? 1.15 : 1.7);
  }
});
function endPointer(event) {
  const canAct = !panelOpen && !memePopupOpen && els.tutorial.hidden &&
    event.type === 'pointerup';
  if (event.pointerId === joyPointerId) {
    // Toque corto a la izquierda sin mover el joystick: recoger el
    // meme tocado. Si hubo arrastre, era movimiento y no recoge.
    const wasTap = canAct && !joyMoved &&
      performance.now() - joyDownAt < 350;
    joyPointerId = null; joyOrigin = null; joyVector = { x: 0, y: 0 };
    els.joystick.hidden = true;
    if (wasTap) tryManualCollect({ x: event.clientX, y: event.clientY });
  }
  if (event.pointerId === lookPointerId) {
    const wasMouseClick = event.pointerType === 'mouse' && !mouseDragged &&
      event.type === 'pointerup';
    const wasTap = event.pointerType !== 'mouse' && canAct && !lookMoved &&
      lookDownAt && performance.now() - lookDownAt.t < 350;
    lookPointerId = null; lookLast = null; mouseDownAt = null; lookDownAt = null;
    if (wasTap) {
      // Toque corto a la derecha: recoger, no mirar.
      tryManualCollect({ x: event.clientX, y: event.clientY });
    } else if (wasMouseClick && canAct && !isLocked()) {
      if (pointerLockFailed) {
        // Sin pointer lock disponible, el clic recoge bajo la mira.
        tryManualCollect();
      } else if (canvas.requestPointerLock) {
        // Primer clic: solo captura el ratón, no recoge.
        try {
          const promise = canvas.requestPointerLock();
          if (promise && promise.catch) {
            promise.catch(() => { pointerLockFailed = true; });
          }
        } catch (err) { pointerLockFailed = true; }
      }
    }
  }
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

function updateLookHint() {
  const fine = window.matchMedia && window.matchMedia('(pointer: fine)').matches;
  els.lookHint.hidden = !(fine && !isLocked() && !panelOpen && !memePopupOpen && els.tutorial.hidden);
  els.crosshair.hidden = Boolean(panelOpen) || memePopupOpen || !els.tutorial.hidden;
}

function inputVector() {
  let fwd = 0; let strafe = 0;
  if (keysDown.has('w') || keysDown.has('arrowup')) fwd += 1;
  if (keysDown.has('s') || keysDown.has('arrowdown')) fwd -= 1;
  if (keysDown.has('d') || keysDown.has('arrowright')) strafe += 1;
  if (keysDown.has('a') || keysDown.has('arrowleft')) strafe -= 1;
  if (fwd === 0 && strafe === 0) { fwd = -joyVector.y; strafe = joyVector.x; }
  const len = Math.hypot(fwd, strafe);
  if (len < 0.12) return { x: 0, y: 0 };
  if (len > 1) { fwd /= len; strafe /= len; }
  const f = lookForward();
  const r = lookRight();
  return { x: f.x * fwd + r.x * strafe, y: f.y * fwd + r.y * strafe };
}

// ---------- Efectos (datos; el render 3D los consume) ----------
let floaters = []; // {x, y, text, color, born, node}
let rings = []; // {x, y, born, maxR, color}
let flying = []; // {meme, x, y}
let shake = 0;

function floater(x, y, text, color) {
  const node = document.createElement('div');
  node.className = 'floater';
  node.textContent = text;
  node.style.color = color || '#fff';
  els.floaters.appendChild(node);
  floaters.push({ x, y, text, color: color || '#fff', born: performance.now(), node });
  if (floaters.length > 24) {
    const old = floaters.shift();
    old.node.remove();
  }
}
// burst() y la animación de partículas viven en la sección 3D.


// ---------- Tarjetas de memes reales (v0.4.0) ----------
let memePopupOpen = false;
let memePopupQueue = [];
let lastGoldenPopupAt = 0;
const unlockedCards = () => (DATA.MEME_CARDS || [])
  .filter((c) => (state.memeCards || []).includes(c.id));
const METRIC_HINTS = {
  collected: (n) => 'Recoge ' + fmt(n) + ' memes',
  published: (n) => 'Publica ' + fmt(n) + ' memes',
  totalLifetime: (n) => 'Consigue ' + fmt(n) + ' risas históricas',
  zonesCleared: (n) => 'Limpia ' + n + (n === 1 ? ' zona' : ' zonas') + ' al 100 %',
  goldenMemes: (n) => 'Recoge ' + n + (n === 1 ? ' meme dorado' : ' memes dorados'),
  explosiveMemes: (n) => 'Detona ' + n + (n === 1 ? ' meme explosivo' : ' memes explosivos'),
  botsTotal: (n) => 'Ten ' + n + (n === 1 ? ' bot ayudante' : ' bots ayudantes'),
  seasons: (n) => 'Completa ' + n + (n === 1 ? ' temporada' : ' temporadas')
};
const cardHint = (card) => (METRIC_HINTS[card.metric] || (() => 'Sigue jugando'))(card.threshold);

// Recreaciones originales de formatos virales: dibujo propio en canvas,
// sin copiar la foto/personaje original. Solo la idea del formato.
function drawRecreation(g, w, h, kind, card) {
  const person = (x, y, s, shirt, face) => {
    g.fillStyle = shirt;
    g.beginPath(); g.roundRect(x - 34 * s, y + 28 * s, 68 * s, 92 * s, 24 * s); g.fill();
    g.fillStyle = '#f2c79b';
    g.beginPath(); g.arc(x, y, 36 * s, 0, Math.PI * 2); g.fill();
    g.font = Math.round(52 * s) + 'px system-ui, "Segoe UI Emoji", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(face, x, y + 4 * s);
  };
  const label = (text, x, y, size, color) => {
    g.fillStyle = color || '#ffffff';
    g.font = '800 ' + size + 'px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, x, y);
  };
  g.clearRect(0, 0, w, h);
  if (card && Array.isArray(card.panels) && card.panels.length) {
    // Recreación por paneles emoji+texto: todo dentro del lienzo.
    const panels = card.panels;
    const cols = panels.length > 2 ? 2 : panels.length;
    const rows = Math.ceil(panels.length / cols);
    const bg = ['#ffe3ec', '#d8f3dc', '#fff3b0', '#dbeafe'];
    panels.forEach((panel, i) => {
      const px = (i % cols) * w / cols;
      const py = Math.floor(i / cols) * h / rows;
      const pw = w / cols; const ph = h / rows;
      g.fillStyle = bg[i % bg.length];
      g.fillRect(px, py, pw, ph);
      g.strokeStyle = 'rgba(43,26,82,.35)'; g.lineWidth = 4;
      g.strokeRect(px + 3, py + 3, pw - 6, ph - 6);
      g.font = Math.round(Math.min(pw, ph) * 0.42) +
        'px system-ui, "Segoe UI Emoji", sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(panel.emoji || '😂', px + pw / 2, py + ph * 0.38);
      const words = String(panel.text || '').split(' ');
      const lines = [];
      let line = '';
      words.forEach((word) => {
        if ((line + ' ' + word).trim().length > 22 && line) {
          lines.push(line); line = word;
        } else line = (line + ' ' + word).trim();
      });
      if (line) lines.push(line);
      lines.slice(0, 3).forEach((text, li) => {
        label(text, px + pw / 2, py + ph * (0.72 + li * 0.13),
          Math.max(17, Math.min(30, pw * 0.09)), '#2b1a52');
      });
    });
    return;
  }
  if (kind === 'drake') {
    g.fillStyle = '#e8b64c'; g.fillRect(0, 0, w, h / 2);
    g.fillStyle = '#f7d774'; g.fillRect(0, h / 2, w, h / 2);
    person(w * 0.28, h * 0.22, 1, '#3a6ea5', '🙄');
    person(w * 0.28, h * 0.72, 1, '#3a6ea5', '😏');
    label('✋ Lo de siempre', w * 0.68, h * 0.25, 34, '#5a3a00');
    label('👉 ¡Lo nuevo!', w * 0.68, h * 0.75, 38, '#5a3a00');
  } else if (kind === 'esto-bien') {
    g.fillStyle = '#7a2d12'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < detailCount(w, 44); i += 1) {
      const x = (i * 67) % w; const y = h - ((i * 41) % 150);
      g.fillStyle = i % 2 ? '#ff8c42' : '#ffd166';
      g.beginPath();
      g.moveTo(x, y); g.quadraticCurveTo(x + 22, y - 90, x + 44, y);
      g.closePath(); g.fill();
    }
    g.fillStyle = '#5a4632'; g.fillRect(w * 0.32, h * 0.68, w * 0.42, 18);
    person(w * 0.5, h * 0.42, 1.15, '#2e9e63', '🙂');
    g.font = '54px system-ui, sans-serif'; g.textAlign = 'center';
    g.fillText('☕', w * 0.66, h * 0.62);
    label('TODO BIEN', w / 2, 42, 44, '#ffffff');
  } else if (kind === 'botones') {
    g.fillStyle = '#dfe9f5'; g.fillRect(0, 0, w, h);
    [['Dormir', w * 0.28], ['Seguir\nrecogiendo', w * 0.72]].forEach(([text, x]) => {
      g.fillStyle = '#c0392b';
      g.beginPath(); g.ellipse(x, h * 0.42, 105, 78, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#e74c3c';
      g.beginPath(); g.ellipse(x, h * 0.38, 105, 78, 0, 0, Math.PI * 2); g.fill();
      text.split('\n').forEach((line, i) =>
        label(line, x, h * 0.38 + (i - (text.split('\n').length - 1) / 2) * 36, 30));
    });
    person(w / 2, h * 0.82, 0.95, '#7a4fd0', '😰');
    label('💦', w * 0.38, h * 0.72, 44);
    label('💦', w * 0.62, h * 0.72, 44);
  } else if (kind === 'cartel') {
    g.fillStyle = '#bfe3ff'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#7ee787'; g.fillRect(0, h * 0.78, w, h * 0.22);
    person(w * 0.3, h * 0.42, 1.1, '#c0392b', '😌');
    g.fillStyle = '#8a6a42'; g.fillRect(w * 0.12, h * 0.62, w * 0.76, 22);
    g.fillStyle = '#ffffff';
    g.beginPath(); g.roundRect(w * 0.42, h * 0.3, w * 0.52, h * 0.3, 14); g.fill();
    g.strokeStyle = '#333'; g.lineWidth = 5; g.stroke();
    label('CÁMBIAME', w * 0.68, h * 0.4, 40, '#222');
    label('LA OPINIÓN', w * 0.68, h * 0.52, 40, '#222');
  } else if (kind === 'cerebro') {
    const bg = ['#3a3a4a', '#4a3a6e', '#6a2d8f', '#b8860b'];
    for (let i = 0; i < 4; i += 1) {
      const y = i * h / 4;
      g.fillStyle = bg[i]; g.fillRect(0, y, w, h / 4);
      const s = 0.55 + i * 0.35;
      g.save();
      g.shadowColor = '#ffd166'; g.shadowBlur = i * 22;
      g.font = Math.round(74 * s) + 'px system-ui, "Segoe UI Emoji", sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('🧠', w * 0.3, y + h / 8);
      g.restore();
      label(['Recoger a mano', 'Usar la red', 'Bots ayudantes', 'Agujero negro viral'][i],
        w * 0.68, y + h / 8, 30);
    }
  } else { // distraido
    g.fillStyle = '#ffe3ec'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#cdb4db'; g.fillRect(0, h * 0.8, w, h * 0.2);
    person(w * 0.18, h * 0.45, 1, '#e75480', '😠');
    person(w * 0.5, h * 0.45, 1.05, '#3a6ea5', '👀');
    person(w * 0.84, h * 0.45, 1, '#ffb020', '😴');
    label('Mis planes', w * 0.18, h * 0.88, 28, '#5a2440');
    label('Yo', w * 0.5, h * 0.88, 30, '#24365a');
    label('La siesta', w * 0.84, h * 0.88, 28, '#6e4a00');
  }
}
function recreationCanvas(kind, w, h, card) {
  const c = document.createElement('canvas');
  c.width = w || 512; c.height = h || 384;
  drawRecreation(c.getContext('2d'), c.width, c.height, kind, card);
  return c;
}
function creditNode(card) {
  const credit = el('div', 'phrase-credit');
  if (card.recreation) {
    credit.textContent = 'Recreación original de Meme lokura (formato viral, arte propio).';
    return credit;
  }
  if (card.media && card.media.creditUrl) {
    const link = document.createElement('a');
    link.href = card.media.creditUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = card.media.credit;
    credit.appendChild(link);
  } else if (card.media) {
    credit.textContent = card.media.credit || '';
  }
  return credit;
}
function cardMediaNode(card, autoplay) {
  if (card.recreation) {
    const c = recreationCanvas(card.recreation, 512, 384, card);
    c.className = 'meme-card-media';
    c.setAttribute('role', 'img');
    c.setAttribute('aria-label', card.description);
    return c;
  }
  let node;
  if (card.media.type === 'video') {
    node = document.createElement('video');
    node.controls = true;
    node.playsInline = true;
    node.muted = true;
    node.loop = true;
    node.preload = autoplay ? 'auto' : 'metadata';
    if (autoplay) node.autoplay = true;
  } else {
    node = document.createElement('img');
    node.alt = card.media.alt || card.name;
    node.loading = 'lazy';
  }
  node.src = card.media.src;
  node.className = 'meme-card-media';
  return node;
}

// Popup de tarjeta desbloqueada / vídeo de meme dorado. Sale del
// pointer lock para poder cerrarlo; el juego se pausa en movimiento.
function showMemePopup(card, heading) {
  memePopupQueue.push({ card, heading });
  if (!memePopupOpen) nextMemePopup();
}
function nextMemePopup() {
  const item = memePopupQueue.shift();
  if (!item) { closeMemePopup(); return; }
  memePopupOpen = true;
  exitPointerLock();
  els.memePopupTitle.textContent = item.heading || '🃏 ¡Nueva tarjeta de meme!';
  els.memePopupName.textContent = item.card.name;
  els.memePopupDesc.textContent = item.card.description;
  els.memePopupMedia.innerHTML = '';
  els.memePopupMedia.appendChild(cardMediaNode(item.card, true));
  els.memePopupCredit.innerHTML = '';
  els.memePopupCredit.appendChild(creditNode(item.card));
  els.memePopup.hidden = false;
  updateLookHint();
}
function closeMemePopup() {
  memePopupOpen = false;
  els.memePopup.hidden = true;
  els.memePopupMedia.innerHTML = '';
  updateLookHint();
  if (memePopupQueue.length) nextMemePopup();
}
function maybeGoldenVideoPopup() {
  const now = Date.now();
  if (now - lastGoldenPopupAt < 60000 || memePopupOpen || panelOpen) return;
  const videos = unlockedCards().filter((c) => c.media && c.media.type === 'video');
  if (!videos.length) return;
  lastGoldenPopupAt = now;
  showMemePopup(videos[Math.floor(Math.random() * videos.length)],
    '🌟 ¡Meme dorado! Vídeo de celebración');
}

function announceUnlocks(unlocks) {
  unlocks.achievements.forEach((a) => toast('🏆 Logro: ' + a.name));
  unlocks.phrases.forEach((p) => toast('💬 Frase coleccionada: ' + p.text));
  (unlocks.cards || []).forEach((card) => {
    toast('🃏 ¡Tarjeta de meme desbloqueada: ' + card.name + '!');
    showMemePopup(card);
  });
  if ((unlocks.cards || []).length) refreshMemeScreens();
}
function checkUnlocks() {
  announceUnlocks(Logic.checkUnlocks(state));
  checkSongUnlocks();
}

function onZoneCleared(zoneId, keyEarned) {
  const def = Logic.zoneDef(zoneId);
  toast('🧹 ¡' + def.name + ' limpio al 100 %! Bonus permanente: ' + def.bonus.text);
  if (keyEarned && !Logic.allZonesCleared(state)) {
    toast('🔑 Has ganado una llave viral: abre otra zona en 🗺️ Zonas.');
  }
  if (Logic.allZonesCleared(state)) {
    toast('✨ ¡Internet impoluto! En 🗺️ Zonas puedes empezar una nueva temporada (★).');
  }
  funnyTicker('zoneClean');
  burst(player.x, player.y, '#7ee787', 40);
  refreshZoneVisuals();
  save();
}

// ---------- Recogida del jugador ----------
// Con las manos (v0.8.0) la recogida es manual: un clic/toque, un
// meme, a alcance de la mano y sin imán. Desde la red vuelve el
// radio automático con cadena explosiva como hasta ahora.
let manualTarget = null; // meme resaltado bajo la mira (solo manos)
let handReachPulse = 0; // animación de la mano al recoger a mano
let manualHintAt = 0; // última pista de mochila llena / sin alcance
function backpackFree() {
  // Los vuelos visuales manuales ya cuentan en backpack.count.
  const inFlight = flying.filter((f) => !f.visualOnly).length;
  return Logic.backpackCapacity(state) - state.backpack.count - inFlight;
}
const manualActive = () => Logic.manualCollectActive(state);

// Meme alcanzable bajo la mira central (o null). Solo con las manos.
function findManualTarget() {
  if (!manualActive() || pitch > 0.35) return null;
  const candidates = [];
  memesNear(player.x, player.y, DATA.MANUAL_COLLECT.reach, (meme) => {
    candidates.push({
      meme, x: meme.x, y: meme.y, taken: meme.taken,
      flying: meme.flying, claimedBy: meme.claimedBy,
      unlocked: state.zones[meme.zoneId].unlocked
    });
  });
  const picked = Logic.selectManualTarget(
    candidates, player, lookForward());
  return picked ? picked.meme.meme : null;
}
// Meme tocado en pantalla (móvil): el alcanzable cuya proyección
// quede más cerca del toque. Sin cámara 3D, cae a la mira central.
function findManualTargetAtScreen(point) {
  if (!manualActive()) return null;
  if (!camera3d || !point) return findManualTarget();
  let best = null;
  let bestPx = 76; // tolerancia de toque en píxeles de pantalla
  memesNear(player.x, player.y, DATA.MANUAL_COLLECT.reach, (meme) => {
    if (meme.taken || meme.flying || meme.claimedBy) return;
    if (!state.zones[meme.zoneId].unlocked) return;
    tmpVec.set(meme.x * S, meme.groundH + DATA.COLLECTIBLE.hover, meme.y * S)
      .project(camera3d);
    if (tmpVec.z > 1) return;
    const sx = (tmpVec.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-tmpVec.y * 0.5 + 0.5) * window.innerHeight;
    const d = Math.hypot(sx - point.x, sy - point.y);
    if (d < bestPx) { bestPx = d; best = meme; }
  });
  return best;
}
// Un clic/toque con las manos: recoge exactamente un meme si está
// a alcance y cabe en la mochila; si no, la mano se estira en vacío.
function tryManualCollect(screenPoint) {
  if (!manualActive() || panelOpen || memePopupOpen ||
      !els.tutorial.hidden) return false;
  handReachPulse = 1;
  const meme = screenPoint
    ? findManualTargetAtScreen(screenPoint) : findManualTarget();
  if (!meme) return false;
  const distance = Math.hypot(meme.x - player.x, meme.y - player.y);
  const result = Logic.collectMemeManual(state, meme.zoneId, meme.index, {
    distance,
    flyingCount: flying.filter((f) => !f.visualOnly).length
  });
  if (!result.ok) {
    if (result.reason === 'full' &&
        performance.now() - manualHintAt > 2500) {
      manualHintAt = performance.now();
      toast('🎒 Mochila llena: vuelve a 📰 La Redacción a publicar.');
      funnyTicker('backpackFull', null, 0.7);
    }
    return false;
  }
  meme.taken = true;
  // Vuelo visual a la mochila; el meme ya cuenta en la mochila y
  // los efectos (dorado/explosivo/limpieza) saltan al llegar.
  flying.push({ meme, x: meme.x, y: meme.y, visualOnly: true, result });
  if (manualTarget === meme) manualTarget = null;
  save();
  updateHud();
  return true;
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
  // A mano no hay cadena: sería recoger muchos sin clic, y el
  // inicio es tedioso a propósito. La cadena vuelve con la red.
  if (manualActive()) return;
  memesNear(x, y, DATA.SPECIALS.explosiveRadius, (meme) => {
    if (state.zones[meme.zoneId].unlocked) startFlying(meme);
  });
}
function updatePlayerCollect(dt) {
  const tool = Logic.currentTool(state);
  // Con las manos NO se recoge por proximidad: solo con clic/toque
  // (tryManualCollect). El radio automático empieza con la red.
  if (!manualActive() && backpackFree() > 0) {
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
      // Manual: ya se recogió al clicar (f.result); automático:
      // se recoge ahora al llegar a la mochila.
      const result = f.result ||
        Logic.collectMeme(state, f.meme.zoneId, f.meme.index);
      if (result.ok) {
        f.meme.taken = true;
        if (result.type === 'golden') {
          floater(player.x, player.y - 46, '🌟 +' + fmt(result.value), '#ffd166');
          burst(player.x, player.y, '#ffd166', 22);
          funnyTicker('golden', null, 0.85);
          setTimeout(maybeGoldenVideoPopup, 900);
        } else if (result.type === 'explosive') {
          floater(player.x, player.y - 46,
            manualActive() ? '🧨 ¡Boom! (a mano no hay cadena)' : '🧨 ¡Cadena!',
            '#ff9d76');
          funnyTicker('explosive', null, 0.7);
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

// Colisionadores circulares de la plaza (farolas y cajas de
// cartón): se rellenan al construir el hub en buildHub(). Sin
// esto se atravesaban a la vista. Radio en píxeles lógicos.
const hubColliders = [];
function resolveHubColliders(x, y, radius) {
  let px = x;
  let py = y;
  for (const c of hubColliders) {
    const dx = px - c.x;
    const dy = py - c.y;
    const rr = radius + c.r;
    const d2 = dx * dx + dy * dy;
    if (d2 < rr * rr && d2 > 0) {
      const d = Math.sqrt(d2);
      px = c.x + dx / d * rr;
      py = c.y + dy / d * rr;
    } else if (d2 === 0) {
      py = c.y + rr;
    }
  }
  return { x: px, y: py };
}
function resolveSolid(x, y, radius) {
  const a = Logic.resolveBuildingCollision(x, y, radius);
  return resolveHubColliders(a.x, a.y, radius);
}

function updatePlayer(dt) {
  const input = (panelOpen || memePopupOpen || !els.tutorial.hidden) ? { x: 0, y: 0 } : inputVector();
  const speed = Logic.playerSpeed(state);
  player.vx = input.x * speed;
  player.vy = input.y * speed;
  player.moving = input.x !== 0 || input.y !== 0;
  const margin = 20;
  // Un paso es válido si sigue en la isla, no entra en zona bloqueada
  // (ni saltando: la barrera manda en 2D) y el escalón no supera lo
  // pisable con los pies a la altura actual (así las terrazas no se
  // suben caminando, solo aterrizando). El edificio de La Redacción
  // se resuelve después empujando el círculo del jugador fuera del
  // rectángulo del zócalo visible (DATA.BUILDING): la pared queda a
  // 0,4 m del centro y se desliza por caras y esquinas. Antes era
  // una caja x ±235 que dejaba ~6 m de pared invisible a cada lado.
  const canMoveTo = (x, y, probeX, probeY) =>
    Terrain.insideIsland(x, y) &&
    !inLockedZone(probeX, probeY) &&
    Terrain.canStepTo(x, y, player.h);
  const nextX = player.x + player.vx * dt;
  if (canMoveTo(nextX, player.y,
    nextX + Math.sign(player.vx) * margin, player.y)) player.x = nextX;
  const nextY = player.y + player.vy * dt;
  if (canMoveTo(player.x, nextY,
    player.x, nextY + Math.sign(player.vy) * margin)) player.y = nextY;
  const solid = resolveSolid(player.x, player.y, DATA.BUILDING.playerRadius);
  player.x = solid.x;
  player.y = solid.y;
  // Vertical: gravedad y aterrizaje sobre el terreno/terraza.
  const groundH = Terrain.heightAt(player.x, player.y);
  if (!player.grounded) {
    player.vH -= GRAVITY * dt;
    player.h += player.vH * dt;
    // Solo se aterriza cayendo: subiendo junto a un acantilado, la
    // ladera no debe «atrapar» los pies y cancelar el salto.
    if (player.vH <= 0 && player.h <= groundH) {
      player.h = groundH;
      player.vH = 0;
      player.grounded = true;
      collectPulse = Math.max(collectPulse, 0.55); // rebote al aterrizar
    }
  } else if (groundH < player.h - 0.65) {
    // Al salir por un borde alto (terraza) se cae, no se teletransporta.
    player.grounded = false;
    player.vH = 0;
  } else {
    player.h = groundH;
  }
  // Cofre de terraza: al pisar arriba se cobra (una vez/temporada).
  if (player.grounded) {
    const terrace = Terrain.terraceAt(player.x, player.y);
    if (terrace && player.h > terrace.baseH + 1.5 &&
        Math.hypot(player.x - terrace.x, player.y - terrace.y) < terrace.r * 0.62) {
      const result = Logic.claimTerrace(state, terrace.zoneId);
      if (result.ok) {
        const zone = Logic.zoneDef(terrace.zoneId);
        floater(terrace.x, terrace.y - 60,
          '🧰 +' + fmt(result.gained) + ' risas', '#ffd166');
        burst(terrace.x, terrace.y, '#ffd166', 34);
        toast('🧰 ¡Cofre de la terraza de ' + zone.name + '! +' +
          fmt(result.gained) + ' risas. Vuelve la próxima temporada.');
        refreshTerraces();
        checkUnlocks();
        save();
      }
    }
  }

  // Rincones ocultos: descubrir explorando (permanente, aparece en
  // el minimapa) y cobrar su cofre al llegar al centro (una vez por
  // temporada; el mirador exige estar arriba de su mesa de salto).
  if (player.grounded) {
    (DATA.SECRETS || []).forEach((secret) => {
      const d = Math.hypot(player.x - secret.x, player.y - secret.y);
      if (d < secret.discoverR && !state.secretsFound[secret.id]) {
        const found = Logic.discoverSecret(state, secret.id);
        if (found.ok) {
          toast(secret.icon + ' ¡Rincón oculto descubierto: ' +
            secret.name + '!');
          showTicker(secret.foundLine, 6200);
          burst(secret.x, secret.y, '#ffd166', 30);
          refreshSecrets();
          checkUnlocks();
          save();
        }
      }
      if (d < secret.claimR && state.secretsFound[secret.id]) {
        const feature = Terrain.secretFeature(secret.id);
        const onTop = !secret.mesaHeight ||
          player.h > feature.baseH + 1.5;
        if (onTop) {
          const result = Logic.claimSecret(state, secret.id);
          if (result.ok) {
            floater(secret.x, secret.y - 60,
              '🧰 +' + fmt(result.gained) + ' risas', '#ffd166');
            burst(secret.x, secret.y, '#ffd166', 38);
            toast('🧰 ¡Cofre de ' + secret.name + '! +' +
              fmt(result.gained) +
              ' risas. Vuelve la próxima temporada.');
            refreshSecrets();
            checkUnlocks();
            save();
          }
        }
      }
    });
  }

  updatePlayerCollect(dt);

  // Publicar al llegar a La Redacción.
  if (state.backpack.count > 0 && nearHub(player.x, player.y, DATA.HUB.publishRadius)) {
    const result = Logic.publishBackpack(state);
    if (result.ok) {
      floater(DATA.HUB.x, DATA.HUB.y - 90,
        '📰 +' + fmt(result.gained) + ' risas', '#7ee787');
      burst(DATA.HUB.x, DATA.HUB.y - 40, '#7ee787', 24);
      funnyTicker('publish', null, 0.55);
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
      // Frente sur de La Redacción: el radio 120 de antes podía
      // dejarlos dentro del edificio.
      x: DATA.BUILDING.publishPoint.x + Math.cos(angle) * 45,
      y: DATA.BUILDING.publishPoint.y + Math.abs(Math.sin(angle)) * 45,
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
  let mx = dx / d;
  let my = dy / d;
  // Los bots de suelo rodean las terrazas elevadas (no saltan ni se
  // quedan empujando el acantilado); los drones vuelan por encima.
  if (bot.type !== 'dron') {
    Terrain.TERRACES.concat(
      Terrain.SECRET_FEATURES.filter((f) => f.mesaHeight)).forEach((t) => {
      const ox = bot.x - t.x;
      const oy = bot.y - t.y;
      const od = Math.hypot(ox, oy);
      const avoid = t.r + 85;
      if (od < avoid && od > 1) {
        const push = (1 - od / avoid) * 2.4;
        mx += ox / od * push;
        my += oy / od * push;
      }
    });
    const len = Math.hypot(mx, my) || 1;
    mx /= len; my /= len;
  }
  const step = Math.min(d, speed * dt);
  const next = Terrain.clampToIsland(bot.x + mx * step, bot.y + my * step, 30);
  // Ni bots ni drones atraviesan La Redacción (el dron vuela a
  // 2,3 m y el edificio mide más de 6 m): empujón fuera del
  // rectángulo, deslizando por la pared hasta rodear la esquina.
  const solid = resolveSolid(next.x, next.y, DATA.BUILDING.botRadius);
  bot.x = solid.x;
  bot.y = solid.y;
  return Math.hypot(tx - bot.x, ty - bot.y) < 6;
}
function updateBot(bot, dt) {
  const stats = Logic.botStats(state, bot.type);
  const full = bot.cargoCount >= stats.capacity;
  if (full || (!bot.target && bot.cargoCount > 0 && !botFindTarget(bot))) {
    if (bot.target) { bot.target.claimedBy = null; bot.target = null; }
    if (botMoveToward(bot, DATA.BUILDING.publishPoint.x, DATA.BUILDING.publishPoint.y, stats.speed, dt) ||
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
      botMoveToward(bot, DATA.HUB.x + Math.cos(bot.phase) * 185,
        DATA.HUB.y + Math.sin(bot.phase) * 185, stats.speed * 0.6, dt);
      return;
    }
  }
  if (bot.viaHub) {
    if (botMoveToward(bot, DATA.BUILDING.publishPoint.x,
      DATA.BUILDING.publishPoint.y, stats.speed, dt)) bot.viaHub = false;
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

// ---------- Escena 3D (Three.js, todo procedural) ----------
let renderer = null;
let scene = null;
let camera3d = null;
let sunLight = null;
let memeMeshes = []; // InstancedMesh por cara/tipo
let flyingPool = [];
let botModels = [];
let toolModels = {};
let viewmodel = null;
let radiusRing = null;
let manualRing = null; // contorno del meme alcanzable a mano
let blobShadow = null;
let publishRing = null;
let zoneVisuals = {}; // id -> {ground, barrier, lockSign, baseColor}
let particleSystem = null;
let ringPool = [];
let webglFailed = false;
const dummy = new THREE.Object3D();
const tmpColor = new THREE.Color();
const tmpVec = new THREE.Vector3();

const to3 = (x, y, h) => new THREE.Vector3(x * S, h || 0, y * S);
const hslColor = (h, s, l) => new THREE.Color().setHSL(h / 360, s, l);

// ---------- Texturas procedurales (v0.5.0) ----------
// Todo se genera con canvas 2D al arrancar: sin assets externos ni
// binarios nuevos, sigue offline y ligero. Las texturas se cachean y
// se reutilizan entre objetos; el tamaño depende de la calidad
// efectiva al construir la escena (Baja 256, Alta 512 y 1024 en
// suelos/edificio/cielo). Los patrones repetidos se pintan con
// envoltura (wrap) para que no se vean costuras al repetir.
const textureRegistry = new Set();
const textureCache = new Map();
const materialCache = new Map();
let builtQuality = null; // calidad con la que se generaron las texturas

function texDim(scale) {
  const high = (builtQuality || effectiveQuality()) === 'high';
  return Math.round((high ? 512 : 256) * (scale || 1));
}
function registerTexture(tex) {
  const high = (builtQuality || effectiveQuality()) === 'high';
  tex.anisotropy = high ? 12 : 2;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  textureRegistry.add(tex);
  return tex;
}
function canvasTexture(w, h, draw, opts) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (opts && opts.repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  return registerTexture(tex);
}
// Textura cacheada por clave; opts: {scale, aspect (h = w*aspect), repeat}
function cachedTexture(key, draw, opts) {
  if (!textureCache.has(key)) {
    const o = opts || {};
    const w = texDim(o.scale || 1);
    const h = Math.max(16, Math.round(w * (o.aspect || 1)));
    textureCache.set(key, canvasTexture(w, h, draw, { repeat: o.repeat !== false }));
  }
  return textureCache.get(key);
}
// Clon con otra repetición (comparte la imagen, no duplica memoria).
function repeatTexture(tex, rx, ry, ox, oy) {
  const clone = tex.clone();
  clone.wrapS = THREE.RepeatWrapping;
  clone.wrapT = THREE.RepeatWrapping;
  clone.repeat.set(rx, ry);
  if (ox || oy) clone.offset.set(ox || 0, oy || 0);
  clone.needsUpdate = true;
  return registerTexture(clone);
}
// Mapa de relieve a partir de la misma imagen (sin espacio sRGB).
function bumpTexture(tex) {
  const clone = tex.clone();
  clone.colorSpace = THREE.NoColorSpace;
  clone.needsUpdate = true;
  return registerTexture(clone);
}

// --- Utilidades de pintura ---
function seedFrom(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
function shade(hex, factor, alpha) {
  const n = parseInt(hex.slice(1), 16);
  const r = clamp(Math.round((n >> 16 & 255) * factor), 0, 255);
  const g = clamp(Math.round((n >> 8 & 255) * factor), 0, 255);
  const b = clamp(Math.round((n & 255) * factor), 0, 255);
  return alpha === undefined
    ? 'rgb(' + r + ',' + g + ',' + b + ')'
    : 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
}
// Dibuja un motivo envuelto solo si está cerca de un borde (margin =
// radio aprox. del motivo): patrón sin costuras sin pintar 9 veces.
function wrapped(g, w, h, x, y, draw, margin) {
  const m = margin === undefined ? w * 0.06 : margin;
  const xs = [0];
  const ys = [0];
  if (x < m) xs.push(w);
  if (x > w - m) xs.push(-w);
  if (y < m) ys.push(h);
  if (y > h - m) ys.push(-h);
  xs.forEach((dx) => ys.forEach((dy) => draw(x + dx, y + dy)));
}
// Densidad de detalle según resolución: en Alta (1024) el mismo
// pintor genera ~2x motivos finos; en Baja (256) la mitad, para
// que arranque y memoria se mantengan ligeros en móvil.
function detailCount(w, count) {
  return Math.max(1, Math.round(count * clamp(w / 512, 0.45, 2.2)));
}
function speckle(g, w, h, rng, count, colors, rMin, rMax, alpha) {
  count = detailCount(w, count);
  for (let i = 0; i < count; i += 1) {
    const x = rng() * w; const y = rng() * h;
    const r = rMin + rng() * (rMax - rMin);
    g.fillStyle = colors[Math.floor(rng() * colors.length)];
    g.globalAlpha = alpha * (0.5 + rng() * 0.5);
    wrapped(g, w, h, x, y, (px, py) => {
      g.beginPath(); g.arc(px, py, r, 0, Math.PI * 2); g.fill();
    }, rMax + 2);
  }
  g.globalAlpha = 1;
}
function blotches(g, w, h, rng, count, colors, rMin, rMax, alpha) {
  count = detailCount(w, Math.round(count * 1.5));
  for (let i = 0; i < count; i += 1) {
    const x = rng() * w; const y = rng() * h;
    const rx = rMin + rng() * (rMax - rMin);
    const ry = rx * (0.45 + rng() * 0.5);
    const rot = rng() * Math.PI;
    g.fillStyle = colors[Math.floor(rng() * colors.length)];
    g.globalAlpha = alpha * (0.5 + rng() * 0.5);
    wrapped(g, w, h, x, y, (px, py) => {
      g.beginPath(); g.ellipse(px, py, rx, ry, rot, 0, Math.PI * 2); g.fill();
    }, rMax + 2);
  }
  g.globalAlpha = 1;
}
function scratches(g, w, h, rng, count, color, alpha) {
  count = detailCount(w, Math.round(count * 1.6));
  g.strokeStyle = color;
  g.lineWidth = Math.max(1, w / 512);
  for (let i = 0; i < count; i += 1) {
    const x = rng() * w; const y = rng() * h;
    const len = w * (0.02 + rng() * 0.09);
    const ang = rng() * Math.PI * 2;
    g.globalAlpha = alpha * (0.4 + rng() * 0.6);
    wrapped(g, w, h, x, y, (px, py) => {
      g.beginPath();
      g.moveTo(px, py);
      g.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len);
      g.stroke();
    }, len + 2);
  }
  g.globalAlpha = 1;
}
function rivets(g, w, h, color) {
  const m = w * 0.055;
  [[m, m], [w - m, m], [m, h - m], [w - m, h - m]].forEach(([x, y]) => {
    g.fillStyle = shade(color, 0.55);
    g.beginPath(); g.arc(x, y, w * 0.022, 0, Math.PI * 2); g.fill();
    g.fillStyle = shade(color, 1.5);
    g.beginPath(); g.arc(x - w * 0.007, y - w * 0.007, w * 0.011, 0, Math.PI * 2); g.fill();
  });
}

// Capas extra de detalle (v0.7.0): variación macro que rompe la
// repetición, grano fino y suciedad/desgaste sutil. Todo envuelto
// (sin costuras) salvo el viñeteado, que solo va en superficies
// no repetidas (opts.vignette) como AO pintada en bordes.
function detailLayers(g, w, h, rng, base, opts) {
  const o = opts || {};
  blotches(g, w, h, rng, o.macro === undefined ? 16 : o.macro,
    [shade(base, 0.82), shade(base, 1.16), shade(base, 0.92)],
    w * 0.08, w * 0.3, o.macroAlpha === undefined ? 0.16 : o.macroAlpha);
  speckle(g, w, h, rng, o.grain === undefined ? 900 : o.grain,
    [shade(base, 0.72), shade(base, 1.28), shade(base, 0.88)],
    0.5, 1.7, 0.32);
  if (o.grime) {
    blotches(g, w, h, rng, 10, ['#3a2c1c', shade(base, 0.55)],
      w * 0.03, w * 0.11, 0.14);
    // Chorretones verticales de suciedad.
    for (let i = 0; i < detailCount(w, 14); i += 1) {
      const x = rng() * w; const y = rng() * h * 0.6;
      const len = h * (0.1 + rng() * 0.3);
      const grad = g.createLinearGradient(0, y, 0, y + len);
      grad.addColorStop(0, 'rgba(40,30,20,0.20)');
      grad.addColorStop(1, 'rgba(40,30,20,0)');
      g.fillStyle = grad;
      wrapped(g, w, h, x, y, (px, py) => {
        g.fillRect(px, py, Math.max(2, w * 0.012), len);
      });
    }
  }
  if (o.vignette) {
    const vg = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.32,
      w / 2, h / 2, Math.max(w, h) * 0.72);
    vg.addColorStop(0, 'rgba(20,12,30,0)');
    vg.addColorStop(1, 'rgba(20,12,30,' + o.vignette + ')');
    g.fillStyle = vg; g.fillRect(0, 0, w, h);
    const baseGrad = g.createLinearGradient(0, h * 0.72, 0, h);
    baseGrad.addColorStop(0, 'rgba(20,12,30,0)');
    baseGrad.addColorStop(1, 'rgba(20,12,30,' + (o.vignette * 0.9) + ')');
    g.fillStyle = baseGrad; g.fillRect(0, h * 0.72, w, h * 0.28);
  }
}
// Mapa de rugosidad procedural compartido (una sola textura gris
// con manchas): los brillos varían por la superficie en vez de
// ser uniformes. Se clona con el repeat de cada material.
function roughnessTexture(map) {
  const base = cachedTexture('rough-noise', (g, w, h) => {
    const rng = mulberry32(seedFrom('rough-noise'));
    g.fillStyle = '#b8b8b8'; g.fillRect(0, 0, w, h);
    blotches(g, w, h, rng, 42, ['#8a8a8a', '#dcdcdc', '#a4a4a4', '#767676'],
      w * 0.04, w * 0.2, 0.55);
    speckle(g, w, h, rng, 1400, ['#909090', '#e4e4e4'], 0.6, 2.2, 0.4);
    scratches(g, w, h, rng, 30, '#6e6e6e', 0.35);
  }, { repeat: true });
  const clone = base.clone();
  clone.colorSpace = THREE.NoColorSpace;
  clone.wrapS = THREE.RepeatWrapping;
  clone.wrapT = THREE.RepeatWrapping;
  if (map && map.repeat) clone.repeat.copy(map.repeat);
  if (map && map.offset) clone.offset.copy(map.offset);
  clone.needsUpdate = true;
  return registerTexture(clone);
}

// --- Pintores de superficie reutilizables ---
function paintWood(base, vertical) {
  return (g, w, h) => {
    const rng = mulberry32(seedFrom('wood' + base + vertical));
    g.fillStyle = base; g.fillRect(0, 0, w, h);
    const planks = 4;
    for (let p = 0; p < planks; p += 1) {
      const tone = 0.88 + rng() * 0.24;
      g.fillStyle = shade(base, tone, 0.55);
      if (vertical) g.fillRect(p * w / planks, 0, w / planks, h);
      else g.fillRect(0, p * h / planks, w, h / planks);
    }
    // Vetas onduladas a lo largo de cada tabla.
    for (let i = 0; i < detailCount(w, 170); i += 1) {
      const pos = rng() * (vertical ? w : h);
      const amp = 1 + rng() * 3;
      const phase = rng() * Math.PI * 2;
      g.strokeStyle = shade(base, rng() < 0.6 ? 0.62 : 1.3, 0.35);
      g.lineWidth = Math.max(1, w / 340);
      g.beginPath();
      for (let s = 0; s <= 16; s += 1) {
        const t = s / 16;
        const off = Math.sin(phase + t * Math.PI * 3) * amp;
        const x = vertical ? pos + off : t * w;
        const y = vertical ? t * h : pos + off;
        if (s === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
    }
    // Nudos y juntas entre tablas.
    for (let i = 0; i < 9; i += 1) {
      const x = rng() * w; const y = rng() * h;
      wrapped(g, w, h, x, y, (px, py) => {
        for (let r = 4; r >= 1; r -= 1) {
          g.fillStyle = shade(base, 0.55 + r * 0.09, 0.8);
          g.beginPath();
          g.ellipse(px, py, r * w * 0.012, r * w * 0.008, 0.4, 0, Math.PI * 2);
          g.fill();
        }
      });
    }
    g.fillStyle = shade(base, 0.45, 0.85);
    for (let p = 0; p <= planks; p += 1) {
      if (vertical) g.fillRect(p * w / planks - 1, 0, 2, h);
      else g.fillRect(0, p * h / planks - 1, w, 2);
    }
    // Grietas cortas, clavos en las juntas y desgaste de bordes.
    scratches(g, w, h, rng, 26, shade(base, 0.42), 0.4);
    for (let p = 0; p < planks; p += 1) {
      [0.06, 0.94].forEach((f) => {
        const x = vertical ? (p + 0.5) * w / planks : w * f;
        const y = vertical ? h * f : (p + 0.5) * h / planks;
        g.fillStyle = 'rgba(35,25,18,0.85)';
        g.beginPath(); g.arc(x, y, Math.max(1.6, w * 0.008), 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,240,210,0.5)';
        g.beginPath();
        g.arc(x - w * 0.003, y - w * 0.003, Math.max(0.8, w * 0.0035), 0, Math.PI * 2);
        g.fill();
      });
    }
    detailLayers(g, w, h, rng, base, { grain: 700, grime: true });
  };
}
function paintBark(g, w, h) {
  const rng = mulberry32(seedFrom('bark'));
  g.fillStyle = '#6e4f30'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < detailCount(w, 120); i += 1) {
    const x = rng() * w;
    const width = w * (0.02 + rng() * 0.05);
    g.fillStyle = shade('#6e4f30', 0.55 + rng() * 0.8, 0.75);
    wrapped(g, w, h, x, 0, (px) => {
      g.beginPath();
      g.moveTo(px, -4);
      for (let s = 0; s <= 8; s += 1) {
        g.lineTo(px + Math.sin(s * 1.7 + i) * width * 0.5, s * h / 8);
      }
      for (let s = 8; s >= 0; s -= 1) {
        g.lineTo(px + width + Math.sin(s * 1.7 + i) * width * 0.5, s * h / 8);
      }
      g.closePath(); g.fill();
    });
  }
  speckle(g, w, h, rng, 700, ['#4c3520', '#8a6a42', '#5d7a3a', '#a8845c'], 0.8, 3, 0.45);
  scratches(g, w, h, rng, 40, '#3c2814', 0.5);
  detailLayers(g, w, h, rng, '#6e4f30', { grain: 500, grime: true });
}
function paintLeaves(g, w, h) {
  // Base clara: el color de instancia de cada árbol tiñe la copa.
  const rng = mulberry32(seedFrom('leaves'));
  g.fillStyle = '#cfe0bd'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < detailCount(w, 1300); i += 1) {
    const x = rng() * w; const y = rng() * h;
    const r = w * (0.016 + rng() * 0.03);
    const rot = rng() * Math.PI;
    g.fillStyle = ['#9dbb82', '#b7d09c', '#87a96e', '#d8e8c4'][Math.floor(rng() * 4)];
    g.globalAlpha = 0.75;
    wrapped(g, w, h, x, y, (px, py) => {
      g.beginPath();
      g.ellipse(px, py, r, r * 0.45, rot, 0, Math.PI * 2);
      g.fill();
    });
  }
  g.globalAlpha = 1;
  blotches(g, w, h, rng, 40, ['#7d9c62', '#e4f0d2', '#5d7c48'], w * 0.05, w * 0.15, 0.34);
  // Puntas de luz y sombras profundas entre hojas.
  speckle(g, w, h, rng, 500, ['#f4ffd8', '#4c6a38'], 0.8, 2.6, 0.5);
}
function paintMetalPaint(base, accent) {
  return (g, w, h) => {
    const rng = mulberry32(seedFrom('metal' + base));
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, shade(base, 1.14));
    grad.addColorStop(0.5, base);
    grad.addColorStop(1, shade(base, 0.82));
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    // Paneles con junta y franja de acento.
    g.strokeStyle = shade(base, 0.5, 0.8);
    g.lineWidth = Math.max(2, w / 170);
    g.strokeRect(w * 0.045, h * 0.045, w * 0.91, h * 0.91);
    g.beginPath();
    g.moveTo(w * 0.045, h * 0.52); g.lineTo(w * 0.955, h * 0.52);
    g.stroke();
    if (accent) {
      g.fillStyle = accent;
      g.fillRect(0, h * 0.78, w, h * 0.09);
      g.fillStyle = shade(accent, 0.65);
      g.fillRect(0, h * 0.87, w, h * 0.025);
    }
    // Juntas verticales de panel, rejilla de ventilación y placa.
    g.strokeStyle = shade(base, 0.55, 0.55);
    g.lineWidth = Math.max(1.5, w / 260);
    [0.3, 0.7].forEach((fx) => {
      g.beginPath(); g.moveTo(w * fx, h * 0.045); g.lineTo(w * fx, h * 0.955); g.stroke();
    });
    g.fillStyle = shade(base, 0.42, 0.8);
    for (let i = 0; i < 5; i += 1) {
      g.beginPath();
      g.roundRect(w * 0.1, h * (0.1 + i * 0.045), w * 0.16, h * 0.022, h * 0.011);
      g.fill();
    }
    g.fillStyle = 'rgba(255,255,255,0.82)';
    g.beginPath(); g.roundRect(w * 0.72, h * 0.1, w * 0.19, h * 0.13, w * 0.015); g.fill();
    g.fillStyle = shade(base, 0.6, 0.9);
    g.fillRect(w * 0.745, h * 0.135, w * 0.14, h * 0.02);
    g.fillRect(w * 0.745, h * 0.17, w * 0.1, h * 0.02);
    rivets(g, w, h, base);
    scratches(g, w, h, rng, 60, '#ffffff', 0.26);
    scratches(g, w, h, rng, 40, shade(base, 0.35), 0.36);
    // Óxido sutil y desconchones en bordes.
    blotches(g, w, h, rng, 14, ['#9a5a30', '#7a4426'], w * 0.015, w * 0.06, 0.3);
    speckle(g, w, h, rng, 500, [shade(base, 0.65), shade(base, 1.35), '#c8ccd4'], 0.6, 2.2, 0.38);
    detailLayers(g, w, h, rng, base, { grain: 450, grime: true, vignette: 0.16 });
  };
}
function paintBrushedMetal(base) {
  return (g, w, h) => {
    const rng = mulberry32(seedFrom('brushed' + base));
    g.fillStyle = base; g.fillRect(0, 0, w, h);
    for (let i = 0; i < detailCount(w, 900); i += 1) {
      const y = rng() * h;
      g.strokeStyle = shade(base, rng() < 0.5 ? 0.72 : 1.35, 0.28);
      g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, y); g.lineTo(w, y + (rng() - 0.5) * 3); g.stroke();
    }
    blotches(g, w, h, rng, 18, [shade(base, 0.7), shade(base, 1.28)], w * 0.05, w * 0.16, 0.24);
    scratches(g, w, h, rng, 26, '#ffffff', 0.2);
    detailLayers(g, w, h, rng, base, { grain: 350, macroAlpha: 0.1 });
  };
}
function paintPlastic(base) {
  return (g, w, h) => {
    const rng = mulberry32(seedFrom('plastic' + base));
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, shade(base, 1.16));
    grad.addColorStop(1, shade(base, 0.84));
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    // Nervios moldeados tenues y banda de brillo.
    for (let i = 0; i < 6; i += 1) {
      g.fillStyle = shade(base, i % 2 ? 1.1 : 0.9, 0.28);
      g.fillRect(0, h * (0.08 + i * 0.16), w, h * 0.045);
    }
    const shine = g.createLinearGradient(0, 0, w, 0);
    shine.addColorStop(0, 'rgba(255,255,255,0)');
    shine.addColorStop(0.3, 'rgba(255,255,255,0.20)');
    shine.addColorStop(0.5, 'rgba(255,255,255,0)');
    g.fillStyle = shine; g.fillRect(0, 0, w, h);
    speckle(g, w, h, rng, 1600, [shade(base, 0.84), shade(base, 1.2)], 0.5, 1.6, 0.4);
    scratches(g, w, h, rng, 34, '#ffffff', 0.2);
    detailLayers(g, w, h, rng, base, { grain: 400, macroAlpha: 0.12, vignette: 0.12 });
  };
}
function paintFabric(base, stitch) {
  return (g, w, h) => {
    const rng = mulberry32(seedFrom('fabric' + base));
    g.fillStyle = base; g.fillRect(0, 0, w, h);
    const step = Math.max(3, Math.round(w / 128));
    for (let y = 0; y < h; y += step) {
      g.fillStyle = shade(base, (y / step) % 2 ? 0.9 : 1.1, 0.5);
      g.fillRect(0, y, w, step / 2);
    }
    for (let x = 0; x < w; x += step) {
      g.fillStyle = shade(base, (x / step) % 2 ? 1.08 : 0.92, 0.35);
      g.fillRect(x, 0, step / 2, h);
    }
    blotches(g, w, h, rng, 22, [shade(base, 0.72), shade(base, 1.24)], w * 0.05, w * 0.17, 0.26);
    // Pliegues diagonales suaves y pelusa.
    for (let i = 0; i < 7; i += 1) {
      const x = (i / 7) * w * 1.4 - w * 0.2;
      const fold = g.createLinearGradient(x, 0, x + w * 0.16, 0);
      fold.addColorStop(0, 'rgba(0,0,0,0)');
      fold.addColorStop(0.5, 'rgba(0,0,0,0.16)');
      fold.addColorStop(0.72, 'rgba(255,255,255,0.13)');
      fold.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = fold;
      g.save(); g.translate(w / 2, h / 2); g.rotate(0.35);
      g.fillRect(x - w / 2, -h, w * 0.16, h * 2); g.restore();
    }
    speckle(g, w, h, rng, 1100, [shade(base, 0.8), shade(base, 1.3)], 0.5, 1.5, 0.35);
    if (stitch) {
      g.strokeStyle = stitch;
      g.lineWidth = Math.max(2, w / 180);
      g.setLineDash([w * 0.03, w * 0.02]);
      g.strokeRect(w * 0.07, h * 0.07, w * 0.86, h * 0.86);
      g.setLineDash([]);
    }
  };
}
function paintCardboard(g, w, h) {
  const rng = mulberry32(seedFrom('cardboard'));
  g.fillStyle = '#c08b4e'; g.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y += Math.max(3, h / 90)) {
    g.fillStyle = shade('#c08b4e', (y % 2 ? 0.94 : 1.06), 0.35);
    g.fillRect(0, y, w, 1.5);
  }
  speckle(g, w, h, rng, 700, ['#a9743a', '#d8a868', '#8f5f30'], 0.5, 2, 0.35);
  blotches(g, w, h, rng, 10, ['#9c6a36'], w * 0.05, w * 0.14, 0.18);
  // Cinta adhesiva central y etiqueta de envío con «memes».
  g.fillStyle = 'rgba(232,220,190,0.85)';
  g.fillRect(w * 0.42, 0, w * 0.16, h);
  g.fillStyle = 'rgba(180,160,120,0.5)';
  g.fillRect(w * 0.42, 0, w * 0.015, h);
  g.fillRect(w * 0.565, 0, w * 0.015, h);
  g.fillStyle = '#fff8ea';
  g.beginPath(); g.roundRect(w * 0.1, h * 0.14, w * 0.34, h * 0.3, w * 0.02); g.fill();
  g.strokeStyle = '#b09a72'; g.lineWidth = Math.max(1.5, w / 300); g.stroke();
  g.fillStyle = '#5a4632';
  g.font = '800 ' + Math.round(w * 0.062) + 'px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText('😂 MEMES', w * 0.27, h * 0.27);
  g.fillStyle = '#8a7658';
  for (let i = 0; i < 3; i += 1) {
    g.fillRect(w * 0.15, h * (0.32 + i * 0.045), w * (0.24 - i * 0.04), h * 0.018);
  }
  g.strokeStyle = 'rgba(90,70,50,0.55)';
  g.lineWidth = Math.max(2, w / 220);
  g.strokeRect(w * 0.03, h * 0.03, w * 0.94, h * 0.94);
  // Sello «frágil», flechas y rozaduras de almacén.
  g.save();
  g.translate(w * 0.78, h * 0.72); g.rotate(-0.18);
  g.strokeStyle = 'rgba(178,52,40,0.75)';
  g.lineWidth = Math.max(2, w * 0.008);
  g.strokeRect(-w * 0.13, -h * 0.07, w * 0.26, h * 0.14);
  g.fillStyle = 'rgba(178,52,40,0.8)';
  g.font = '800 ' + Math.round(w * 0.045) + 'px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('FRÁGIL 😂', 0, 0);
  g.restore();
  scratches(g, w, h, rng, 30, '#8f6534', 0.35);
  detailLayers(g, w, h, rng, '#c08b4e', { grain: 600, grime: true, vignette: 0.18 });
}
function paintBrick(g, w, h) {
  const rng = mulberry32(seedFrom('brick'));
  g.fillStyle = '#e8dcc8'; g.fillRect(0, 0, w, h); // mortero / estuco
  const rows = 9; const cols = 4;
  const bh = h / rows; const bw = w / cols;
  const tones = ['#c96f4a', '#d97e52', '#bd6240', '#e08a5c', '#c4653f'];
  for (let r = 0; r < rows; r += 1) {
    const offset = (r % 2) * bw / 2;
    for (let c = -1; c < cols + 1; c += 1) {
      const x = c * bw + offset;
      const tone = tones[Math.floor(rng() * tones.length)];
      g.fillStyle = tone;
      g.beginPath();
      g.roundRect(x + bw * 0.045, r * bh + bh * 0.09, bw * 0.91, bh * 0.82, bh * 0.12);
      g.fill();
      g.fillStyle = shade(tone, 1.18, 0.55);
      g.fillRect(x + bw * 0.08, r * bh + bh * 0.14, bw * 0.84, bh * 0.16);
      g.fillStyle = shade(tone, 0.72, 0.5);
      g.fillRect(x + bw * 0.08, r * bh + bh * 0.72, bw * 0.84, bh * 0.14);
      // Variación interna de cada ladrillo (cocido irregular).
      g.fillStyle = shade(tone, 0.82 + rng() * 0.4, 0.35);
      g.beginPath();
      g.ellipse(x + bw * (0.25 + rng() * 0.5), r * bh + bh * 0.5,
        bw * 0.22, bh * 0.24, 0, 0, Math.PI * 2);
      g.fill();
      if (rng() < 0.16) { // ladrillo quemado ocasional
        g.fillStyle = 'rgba(70,36,26,0.4)';
        g.beginPath();
        g.roundRect(x + bw * 0.045, r * bh + bh * 0.09, bw * 0.91, bh * 0.82, bh * 0.12);
        g.fill();
      }
    }
  }
  speckle(g, w, h, rng, 2200, ['#a85434', '#e8a878', '#f0e2cc', '#8a4630'], 0.6, 2.4, 0.42);
  blotches(g, w, h, rng, 20, ['#b8a888', '#9a8a72'], w * 0.05, w * 0.16, 0.2);
  // Musgo y salitre en juntas.
  speckle(g, w, h, rng, 260, ['#7d9c62', '#ffffff'], 0.7, 2.2, 0.4);
  detailLayers(g, w, h, rng, '#c96f4a', { grain: 500, grime: true, macroAlpha: 0.12 });
}
function paintRoofTiles(g, w, h) {
  const rng = mulberry32(seedFrom('roof'));
  g.fillStyle = '#b85a2e'; g.fillRect(0, 0, w, h);
  const rows = 7; const cols = 8;
  const th = h / rows; const tw = w / cols;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const tone = ['#d96f36', '#c9612e', '#e57f42', '#bf5527'][Math.floor(rng() * 4)];
      const x = c * tw + (r % 2) * tw / 2 - tw / 2;
      const grad = g.createLinearGradient(x, 0, x + tw, 0);
      grad.addColorStop(0, shade(tone, 0.62));
      grad.addColorStop(0.45, shade(tone, 1.22));
      grad.addColorStop(1, shade(tone, 0.58));
      g.fillStyle = grad;
      g.beginPath();
      g.roundRect(x + 1, r * th, tw - 2, th * 1.12, tw * 0.32);
      g.fill();
      g.fillStyle = 'rgba(60,24,8,0.55)';
      g.fillRect(x, (r + 1) * th - th * 0.16, tw, th * 0.16);
      // Borde inferior de la teja con luz y sombra propia.
      g.fillStyle = shade(tone, 1.3, 0.6);
      g.fillRect(x + tw * 0.08, (r + 1) * th - th * 0.2, tw * 0.84, th * 0.045);
      if (rng() < 0.2) { // teja musgosa o agrietada
        g.fillStyle = 'rgba(110,140,80,0.35)';
        g.beginPath();
        g.ellipse(x + tw * (0.3 + rng() * 0.4), r * th + th * 0.6,
          tw * 0.2, th * 0.22, 0, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
  speckle(g, w, h, rng, 1300, ['#8f3f1c', '#f0a060', '#7d9c62'], 0.6, 2.2, 0.38);
  scratches(g, w, h, rng, 22, '#6e3012', 0.4);
  detailLayers(g, w, h, rng, '#c9612e', { grain: 500, grime: true, macroAlpha: 0.14 });
}
function paintTire(g, w, h) {
  const rng = mulberry32(seedFrom('tire'));
  g.fillStyle = '#26262e'; g.fillRect(0, 0, w, h);
  const blocks = 14;
  for (let i = 0; i < blocks; i += 1) {
    const x = i * w / blocks;
    g.fillStyle = i % 2 ? '#33333e' : '#2c2c36';
    g.save();
    g.translate(x + w / blocks / 2, h / 2);
    g.rotate(i % 2 ? 0.5 : -0.5);
    g.fillRect(-w / blocks * 0.32, -h * 0.42, w / blocks * 0.64, h * 0.84);
    g.restore();
  }
  g.fillStyle = 'rgba(0,0,0,0.55)';
  g.fillRect(0, h * 0.06, w, h * 0.07);
  g.fillRect(0, h * 0.87, w, h * 0.07);
  speckle(g, w, h, rng, 1100, ['#454552', '#17171e', '#5d5648'], 0.6, 2, 0.45);
  scratches(g, w, h, rng, 24, '#55555f', 0.35);
}
function paintSkin(g, w, h) {
  // Piel rica: tono cálido con variación, poros, red fina de líneas,
  // pliegues, pecas y venas tenues (v0.10: manos creíbles).
  const rng = mulberry32(seedFrom('skin-rich'));
  const grad = g.createRadialGradient(w * 0.38, h * 0.32, w * 0.08,
    w * 0.52, h * 0.52, w * 0.78);
  grad.addColorStop(0, '#f8cda3');
  grad.addColorStop(0.55, '#f0b98a');
  grad.addColorStop(1, '#df9c6c');
  g.fillStyle = grad; g.fillRect(0, 0, w, h);
  blotches(g, w, h, rng, 20, ['#f4c294', '#e5a173', '#eeb9a0'],
    w * 0.05, w * 0.2, 0.3);
  // Zonas rosadas (nudillos/mejillas de la mano).
  blotches(g, w, h, rng, 10, ['#e89a7e', '#d98a6e'], w * 0.03, w * 0.09, 0.22);
  // Poros densos.
  speckle(g, w, h, rng, 5200, ['#d18a5c', '#ffd9b4', '#c67c52'],
    0.4, 1.3, 0.4);
  // Red fina de líneas de piel (rombos irregulares).
  g.strokeStyle = 'rgba(166,102,64,0.28)';
  g.lineWidth = Math.max(0.7, w / 640);
  const cell = w / 26;
  for (let i = 0; i < detailCount(w, 260); i += 1) {
    const x = rng() * w; const y = rng() * h;
    const a = rng() * Math.PI;
    const len = cell * (0.5 + rng() * 0.8);
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.stroke();
  }
  // Pliegues curvos más marcados.
  g.strokeStyle = 'rgba(150,88,52,0.42)';
  for (let i = 0; i < detailCount(w, 26); i += 1) {
    const y = rng() * h; const x = rng() * w;
    g.lineWidth = Math.max(1, w / 420);
    g.beginPath(); g.moveTo(x, y);
    g.quadraticCurveTo(x + w * 0.07, y + (rng() - 0.5) * h * 0.05,
      x + w * 0.16, y + (rng() - 0.5) * h * 0.03);
    g.stroke();
  }
  // Venas tenues azuladas y pecas.
  g.strokeStyle = 'rgba(110,130,170,0.20)';
  g.lineWidth = Math.max(1.2, w / 300);
  for (let i = 0; i < 7; i += 1) {
    const x = rng() * w; const y = rng() * h;
    g.beginPath(); g.moveTo(x, y);
    g.bezierCurveTo(x + w * 0.1, y + h * 0.08, x + w * 0.05, y + h * 0.2,
      x + w * 0.14, y + h * 0.3);
    g.stroke();
  }
  speckle(g, w, h, rng, 130, ['#b87448', '#a5663e'], 0.6, 1.7, 0.5);
}
function paintDenim(g, w, h) {
  // Vaquero de verdad: sarga diagonal, urdimbre/trama, desgaste y
  // costuras naranjas dobles en los bordes (envuelven sin costura).
  const rng = mulberry32(seedFrom('denim'));
  g.fillStyle = '#35548f'; g.fillRect(0, 0, w, h);
  // Urdimbre vertical clara/oscura.
  const step = Math.max(2, Math.round(w / 170));
  for (let x = 0; x < w; x += step) {
    g.fillStyle = (x / step) % 2 ? 'rgba(140,175,230,0.20)'
      : 'rgba(18,34,72,0.24)';
    g.fillRect(x, 0, step / 2, h);
  }
  // Sarga diagonal (líneas a 45°).
  g.strokeStyle = 'rgba(170,200,245,0.16)';
  g.lineWidth = Math.max(1, w / 380);
  const diag = w / 60;
  for (let i = -60; i < 120; i += 1) {
    g.beginPath();
    g.moveTo(i * diag, 0);
    g.lineTo(i * diag + h, h);
    g.stroke();
  }
  g.strokeStyle = 'rgba(14,28,64,0.20)';
  for (let i = -60; i < 120; i += 2) {
    g.beginPath();
    g.moveTo(i * diag + diag / 2, 0);
    g.lineTo(i * diag + diag / 2 + h, h);
    g.stroke();
  }
  // Desgaste y bigotes (whiskers) claros.
  blotches(g, w, h, rng, 18, ['#6d8fc4', '#2c4678', '#87a8d8'],
    w * 0.05, w * 0.18, 0.3);
  g.strokeStyle = 'rgba(190,214,248,0.30)';
  g.lineWidth = Math.max(1.4, w / 260);
  for (let i = 0; i < detailCount(w, 22); i += 1) {
    const x = rng() * w; const y = rng() * h;
    g.beginPath(); g.moveTo(x, y);
    g.quadraticCurveTo(x + w * 0.08, y + h * 0.015, x + w * 0.17, y);
    g.stroke();
  }
  speckle(g, w, h, rng, 2600, ['#8fb0e0', '#22386a', '#c8dcf8'],
    0.4, 1.4, 0.4);
  // Costuras naranjas dobles junto a ambos bordes (se unen al envolver).
  g.strokeStyle = '#e8912d';
  g.lineWidth = Math.max(2, w / 220);
  g.setLineDash([w * 0.022, w * 0.014]);
  [0.035, 0.075, 0.925, 0.965].forEach((fx) => {
    g.beginPath(); g.moveTo(w * fx, 0); g.lineTo(w * fx, h); g.stroke();
  });
  g.setLineDash([]);
}
function paintHoodie(g, w, h) {
  // Sudadera de felpa: bucles de tejido, filas de punto, pliegues.
  const rng = mulberry32(seedFrom('hoodie-fleece'));
  const base = '#6a4fd0';
  g.fillStyle = base; g.fillRect(0, 0, w, h);
  const row = Math.max(3, Math.round(h / 110));
  for (let y = 0; y < h; y += row) {
    g.fillStyle = (y / row) % 2 ? 'rgba(255,255,255,0.07)'
      : 'rgba(20,10,60,0.10)';
    g.fillRect(0, y, w, row / 2);
  }
  // Bucles/pelusa: arcos cortos densos.
  g.lineWidth = Math.max(0.8, w / 560);
  for (let i = 0; i < detailCount(w, 1500); i += 1) {
    const x = rng() * w; const y = rng() * h; const r = w * 0.006 + rng() * w * 0.008;
    g.strokeStyle = rng() < 0.5 ? 'rgba(196,178,255,0.35)'
      : 'rgba(52,34,120,0.35)';
    g.beginPath(); g.arc(x, y, r, rng() * 3, rng() * 3 + 2.4); g.stroke();
  }
  blotches(g, w, h, rng, 16, ['#7d63e0', '#553da8'], w * 0.06, w * 0.2, 0.28);
  // Pliegues suaves diagonales.
  for (let i = 0; i < 8; i += 1) {
    const x = (i / 8) * w * 1.4 - w * 0.2;
    const fold = g.createLinearGradient(x, 0, x + w * 0.15, 0);
    fold.addColorStop(0, 'rgba(0,0,0,0)');
    fold.addColorStop(0.5, 'rgba(24,12,70,0.20)');
    fold.addColorStop(0.74, 'rgba(255,255,255,0.12)');
    fold.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = fold;
    g.save(); g.translate(w / 2, h / 2); g.rotate(0.32);
    g.fillRect(x - w / 2, -h, w * 0.15, h * 2); g.restore();
  }
  speckle(g, w, h, rng, 900, ['#8a74e8', '#46309a'], 0.5, 1.5, 0.35);
}
function paintShoeUpper(g, w, h) {
  // Zapatilla rosa de malla/punto con banda lateral y costuras.
  const rng = mulberry32(seedFrom('shoe-upper'));
  g.fillStyle = '#f2579b'; g.fillRect(0, 0, w, h);
  // Malla de puntos.
  const step = Math.max(4, Math.round(w / 64));
  for (let y = step / 2; y < h; y += step) {
    for (let x = step / 2; x < w; x += step) {
      g.fillStyle = ((x + y) / step) % 2 ? 'rgba(255,190,220,0.5)'
        : 'rgba(170,40,100,0.45)';
      g.beginPath(); g.arc(x, y, step * 0.2, 0, Math.PI * 2); g.fill();
    }
  }
  blotches(g, w, h, rng, 12, ['#ff7eb2', '#d63d84'], w * 0.06, w * 0.18, 0.3);
  // Banda lateral blanca curva.
  g.fillStyle = 'rgba(255,255,255,0.94)';
  g.beginPath();
  g.moveTo(0, h * 0.8);
  g.quadraticCurveTo(w * 0.45, h * 0.5, w, h * 0.66);
  g.lineTo(w, h * 0.82);
  g.quadraticCurveTo(w * 0.45, h * 0.68, 0, h * 0.94);
  g.closePath(); g.fill();
  g.strokeStyle = 'rgba(255,255,255,0.85)';
  g.lineWidth = Math.max(2, w / 200);
  g.setLineDash([w * 0.025, w * 0.016]);
  g.strokeRect(w * 0.05, h * 0.06, w * 0.9, h * 0.88);
  g.setLineDash([]);
  speckle(g, w, h, rng, 700, ['#ffb9d8', '#c22e74'], 0.5, 1.5, 0.35);
}

// Material con textura procedural cacheado por clave.
// opts: roughness, metalness, bump (escala), clearcoat, color, emissive…
function surfaceMaterial(key, draw, opts) {
  if (!materialCache.has(key)) {
    const o = opts || {};
    let map = cachedTexture(o.textureKey || key, draw, o);
    if (o.repeatXY) {
      map = repeatTexture(map, o.repeatXY[0], o.repeatXY[1]);
      if (o.offsetXY) map.offset.set(o.offsetXY[0], o.offsetXY[1]);
    }
    const params = {
      map,
      color: o.color === undefined ? 0xffffff : o.color,
      roughness: o.roughness === undefined ? 0.85 : o.roughness,
      metalness: o.metalness === undefined ? 0.02 : o.metalness
    };
    if (o.bump !== 0) {
      params.bumpMap = bumpTexture(map);
      params.bumpScale = (o.bump === undefined ? 0.6 : o.bump) * 0.68;
    }
    // Rugosidad variable: brillos irregulares en metal/plástico/
    // cristal y desgaste mate en el resto (v0.7.0).
    if (o.roughVar !== false &&
        (params.metalness > 0.2 || o.clearcoat || o.roughVar)) {
      params.roughnessMap = roughnessTexture(map);
      params.roughness = Math.min(1, params.roughness * 1.35 + 0.12);
    }
    params.envMapIntensity = o.env === undefined
      ? (params.metalness > 0.4 ? 1.2 : 0.55) : o.env;
    if (o.emissive !== undefined) {
      params.emissive = o.emissive;
      params.emissiveIntensity = o.emissiveIntensity || 1;
      if (o.emissiveMap) params.emissiveMap = map;
    }
    if (o.transparent) { params.transparent = true; params.opacity = o.opacity; }
    if (o.side) params.side = o.side;
    if (o.alphaTest) params.alphaTest = o.alphaTest;
    const material = o.clearcoat && (builtQuality || effectiveQuality()) === 'high'
      ? new THREE.MeshPhysicalMaterial(Object.assign(params, {
        clearcoat: o.clearcoat, clearcoatRoughness: 0.35 }))
      : new THREE.MeshStandardMaterial(params);
    materialCache.set(key, material);
  }
  return materialCache.get(key);
}
// Material con la textura repetida según el tamaño real de la cara
// (clona la textura cacheada: no pisa el repeat de otros meshes).
function tiledMaterial(key, draw, rx, ry, opts) {
  return surfaceMaterial(key, draw,
    Object.assign({}, opts || {}, { repeatXY: [rx, ry] }));
}
// Material de suelo con repetición según tamaño real (metros por baldosa).
function groundMaterial(kind, widthM, depthM, tileM, extra) {
  const painter = GROUND_PAINTERS[kind];
  const base = cachedTexture('ground-' + kind, painter,
    { scale: 2, repeat: true });
  // Sin redondear: baldosas cuadradas exactas aunque el borde del
  // lóbulo corte una baldosa (no hay costura que disimular).
  const map = repeatTexture(base, widthM / tileM, depthM / tileM);
  const params = Object.assign({
    map, roughness: 0.96, metalness: 0.0,
    bumpMap: bumpTexture(map), bumpScale: 0.6,
    roughnessMap: roughnessTexture(map), envMapIntensity: 0.4
  }, extra || {});
  return new THREE.MeshStandardMaterial(params);
}

// Suelos temáticos: base luminosa para que el tinte de zona (gris →
// color según % limpio) siga funcionando sobre la textura.
const GROUND_PAINTERS = {
  foro: (g, w, h) => { // hierba y tierra del foro perdido
    const rng = mulberry32(seedFrom('ground-foro'));
    g.fillStyle = '#c9d4b4'; g.fillRect(0, 0, w, h);
    blotches(g, w, h, rng, 52, ['#a8b48c', '#dbe4c4', '#b39a72', '#93a878', '#c2a87e'], w * 0.04, w * 0.2, 0.46);
    for (let i = 0; i < detailCount(w, 5200); i += 1) {
      const x = rng() * w; const y = rng() * h;
      const len = h * (0.012 + rng() * 0.025);
      g.strokeStyle = ['#7d9c62', '#93b274', '#c2d4a4', '#6d8c54'][Math.floor(rng() * 4)];
      g.globalAlpha = 0.75;
      g.lineWidth = Math.max(1, w / 420);
      wrapped(g, w, h, x, y, (px, py) => {
        g.beginPath();
        g.moveTo(px, py);
        g.quadraticCurveTo(px + (rng() - 0.5) * 4, py - len * 0.6,
          px + (rng() - 0.5) * 7, py - len);
        g.stroke();
      });
    }
    g.globalAlpha = 1;
    speckle(g, w, h, rng, 260, ['#ffffff', '#f4e6a0', '#e8b4d8', '#ffb8a0'], 1, 3.2, 0.85);
    speckle(g, w, h, rng, 1200, ['#8a7a58', '#6d8c54', '#5d7c48'], 0.6, 2.4, 0.45);
    // Piedrecillas y hojas caídas.
    speckle(g, w, h, rng, 180, ['#b8b0a0', '#d8a860', '#a86848'], 1.2, 3.4, 0.7);
    detailLayers(g, w, h, rng, '#a8b48c', { grain: 700, macro: 20, macroAlpha: 0.18 });
  },
  whatsapp: (g, w, h) => { // baldosas de chat
    const rng = mulberry32(seedFrom('ground-whatsapp'));
    g.fillStyle = '#dfe8dc'; g.fillRect(0, 0, w, h);
    const tiles = 4; const t = w / tiles;
    for (let r = 0; r < tiles; r += 1) {
      for (let c = 0; c < tiles; c += 1) {
        g.fillStyle = (r + c) % 2 ? '#d2e0d0' : '#e6efe2';
        g.fillRect(c * t, r * t, t, t);
        // Bisel de baldosa: luz arriba/izquierda, sombra abajo.
        g.fillStyle = 'rgba(255,255,255,0.5)';
        g.fillRect(c * t, r * t, t, t * 0.035);
        g.fillRect(c * t, r * t, t * 0.035, t);
        g.fillStyle = 'rgba(70,100,80,0.35)';
        g.fillRect(c * t, (r + 1) * t - t * 0.045, t, t * 0.045);
        g.fillRect((c + 1) * t - t * 0.045, r * t, t * 0.045, t);
        if ((r * tiles + c) % 5 === 2) { // baldosa con ✓✓ leído
          g.strokeStyle = 'rgba(52,152,219,0.75)';
          g.lineWidth = Math.max(2, t * 0.03);
          [0, 0.09].forEach((off) => {
            g.beginPath();
            g.moveTo(c * t + t * (0.62 + off), r * t + t * 0.78);
            g.lineTo(c * t + t * (0.7 + off), r * t + t * 0.86);
            g.lineTo(c * t + t * (0.84 + off), r * t + t * 0.66);
            g.stroke();
          });
        }
        // Burbuja de chat tenue en algunas baldosas.
        if ((r * tiles + c) % 3 === 0) {
          g.fillStyle = 'rgba(120,170,130,0.28)';
          g.beginPath();
          g.roundRect(c * t + t * 0.18, r * t + t * 0.24, t * 0.64, t * 0.4, t * 0.14);
          g.fill();
          g.beginPath();
          g.moveTo(c * t + t * 0.3, r * t + t * 0.62);
          g.lineTo(c * t + t * 0.24, r * t + t * 0.8);
          g.lineTo(c * t + t * 0.48, r * t + t * 0.64);
          g.closePath(); g.fill();
          g.fillStyle = 'rgba(90,130,100,0.4)';
          g.fillRect(c * t + t * 0.28, r * t + t * 0.36, t * 0.44, t * 0.055);
          g.fillRect(c * t + t * 0.28, r * t + t * 0.48, t * 0.32, t * 0.055);
        }
      }
    }
    g.strokeStyle = 'rgba(110,140,115,0.85)';
    g.lineWidth = Math.max(2, w / 220);
    for (let i = 0; i <= tiles; i += 1) {
      g.beginPath(); g.moveTo(i * t, 0); g.lineTo(i * t, h); g.stroke();
      g.beginPath(); g.moveTo(0, i * t); g.lineTo(w, i * t); g.stroke();
    }
    speckle(g, w, h, rng, 1500, ['#b8ccb4', '#ffffff', '#9ab89c'], 0.6, 2, 0.36);
    scratches(g, w, h, rng, 18, '#8aa890', 0.25);
    detailLayers(g, w, h, rng, '#d2e0d0', { grain: 500, macroAlpha: 0.12 });
  },
  parati: (g, w, h) => { // suelo oscuro con rejilla neón (tinte rosa)
    const rng = mulberry32(seedFrom('ground-parati'));
    g.fillStyle = '#9a94a8'; g.fillRect(0, 0, w, h);
    blotches(g, w, h, rng, 36, ['#7e7890', '#b0a8c0', '#6a6480'], w * 0.05, w * 0.2, 0.46);
    // Paneles con tornillos y símbolos de feed tenues.
    for (let r = 0; r < 4; r += 1) for (let c = 0; c < 4; c += 1) {
      const t0 = w / 4;
      g.fillStyle = 'rgba(255,255,255,0.35)';
      [[0.08, 0.08], [0.92, 0.08], [0.08, 0.92], [0.92, 0.92]].forEach(([fx, fy]) => {
        g.beginPath();
        g.arc(c * t0 + t0 * fx, r * t0 + t0 * fy, Math.max(1.6, w * 0.005), 0, Math.PI * 2);
        g.fill();
      });
      if ((r + c) % 3 === 0) {
        g.fillStyle = 'rgba(255,255,255,0.20)';
        g.beginPath();
        g.moveTo(c * t0 + t0 * 0.42, r * t0 + t0 * 0.38);
        g.lineTo(c * t0 + t0 * 0.42, r * t0 + t0 * 0.62);
        g.lineTo(c * t0 + t0 * 0.62, r * t0 + t0 * 0.5);
        g.closePath(); g.fill();
      }
    }
    const cells = 4; const t = w / cells;
    g.strokeStyle = '#ffffff';
    g.lineWidth = Math.max(2.5, w / 150);
    g.shadowColor = '#ffffff'; g.shadowBlur = w * 0.02;
    for (let i = 0; i <= cells; i += 1) {
      g.beginPath(); g.moveTo(i * t, 0); g.lineTo(i * t, h); g.stroke();
      g.beginPath(); g.moveTo(0, i * t); g.lineTo(w, i * t); g.stroke();
    }
    g.shadowBlur = 0;
    g.fillStyle = '#ffffff';
    for (let r = 0; r < cells; r += 1) {
      for (let c = 0; c < cells; c += 1) {
        g.beginPath();
        g.arc(c * t + t / 2, r * t + t / 2, w * 0.012, 0, Math.PI * 2);
        g.fill();
      }
    }
    speckle(g, w, h, rng, 1200, ['#6e6882', '#c8c2da', '#ffffff'], 0.6, 2, 0.42);
    detailLayers(g, w, h, rng, '#9a94a8', { grain: 500, macroAlpha: 0.14 });
  },
  directo: (g, w, h) => { // tarima de escenario
    const rng = mulberry32(seedFrom('ground-directo'));
    g.fillStyle = '#d8c2ac'; g.fillRect(0, 0, w, h);
    const planks = 6; const ph = h / planks;
    for (let p = 0; p < planks; p += 1) {
      g.fillStyle = shade('#d8c2ac', 0.9 + rng() * 0.2, 0.8);
      g.fillRect(0, p * ph, w, ph);
      for (let i = 0; i < 26; i += 1) {
        const y = p * ph + rng() * ph;
        g.strokeStyle = shade('#a8845e', 0.8 + rng() * 0.5, 0.4);
        g.lineWidth = Math.max(1, w / 420);
        g.beginPath();
        g.moveTo(0, y);
        g.bezierCurveTo(w * 0.3, y + (rng() - 0.5) * 5,
          w * 0.7, y + (rng() - 0.5) * 5, w, y);
        g.stroke();
      }
      g.fillStyle = 'rgba(90,60,36,0.9)';
      g.fillRect(0, p * ph - 1.5, w, 3);
      // Clavos y junta de testa.
      const joint = rng() * w;
      g.fillRect(joint, p * ph, 3, ph);
      g.fillStyle = '#6e5638';
      [0.06, 0.94].forEach((fx) => {
        g.beginPath();
        g.arc(w * fx, p * ph + ph / 2, Math.max(2, w * 0.006), 0, Math.PI * 2);
        g.fill();
      });
    }
    // Marcas de cinta de escenario y rozaduras de directo.
    g.save();
    g.translate(w * 0.72, h * 0.3); g.rotate(0.7);
    g.fillStyle = 'rgba(255,209,102,0.75)';
    g.fillRect(-w * 0.07, -h * 0.012, w * 0.14, h * 0.024);
    g.rotate(-1.4);
    g.fillRect(-w * 0.07, -h * 0.012, w * 0.14, h * 0.024);
    g.restore();
    scratches(g, w, h, rng, 36, '#8a6a48', 0.35);
    speckle(g, w, h, rng, 1000, ['#b89a76', '#ecdcc4', '#9a7a58'], 0.6, 2.2, 0.38);
    detailLayers(g, w, h, rng, '#d8c2ac', { grain: 550, grime: true, macroAlpha: 0.13 });
  },
  nocturno: (g, w, h) => { // alfombra azul noche con lunas y estrellas
    const rng = mulberry32(seedFrom('ground-nocturno'));
    g.fillStyle = '#aeb8d8'; g.fillRect(0, 0, w, h);
    blotches(g, w, h, rng, 40, ['#98a4c8', '#c2cbe4', '#8a96bc'],
      w * 0.05, w * 0.2, 0.46);
    // Estrellas y lunas crecientes tenues (el tinte pone el azul).
    for (let i = 0; i < detailCount(w, 260); i += 1) {
      const x = rng() * w; const y = rng() * h;
      const r = w * (0.004 + rng() * 0.008);
      g.fillStyle = 'rgba(255,255,255,0.85)';
      g.beginPath();
      g.moveTo(x, y - r * 2); g.lineTo(x + r * 0.55, y - r * 0.55);
      g.lineTo(x + r * 2, y); g.lineTo(x + r * 0.55, y + r * 0.55);
      g.lineTo(x, y + r * 2); g.lineTo(x - r * 0.55, y + r * 0.55);
      g.lineTo(x - r * 2, y); g.lineTo(x - r * 0.55, y - r * 0.55);
      g.closePath(); g.fill();
    }
    for (let i = 0; i < 7; i += 1) {
      const x = rng() * w; const y = rng() * h; const r = w * 0.035;
      g.fillStyle = 'rgba(255,240,190,0.9)';
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#aeb8d8';
      g.beginPath(); g.arc(x + r * 0.45, y - r * 0.25, r * 0.82, 0, Math.PI * 2);
      g.fill();
    }
    speckle(g, w, h, rng, 900, ['#8a96bc', '#ffffff', '#c2cbe4'], 0.6, 2, 0.4);
    detailLayers(g, w, h, rng, '#98a4c8', { grain: 500, macroAlpha: 0.14 });
  },
  path: (g, w, h) => { // adoquín/asfalto de pasillos y plaza
    const rng = mulberry32(seedFrom('ground-path'));
    g.fillStyle = '#5a4a96'; g.fillRect(0, 0, w, h);
    const rows = 6; const cols = 4;
    const rh = h / rows; const cw = w / cols;
    for (let r = 0; r < rows; r += 1) {
      const offset = (r % 2) * cw / 2;
      for (let c = -1; c < cols + 1; c += 1) {
        const tone = ['#6a58a8', '#63509e', '#7262b2', '#5d4c9c'][Math.floor(rng() * 4)];
        g.fillStyle = tone;
        g.beginPath();
        g.roundRect(c * cw + offset + cw * 0.05, r * rh + rh * 0.08,
          cw * 0.9, rh * 0.84, rh * 0.22);
        g.fill();
        g.fillStyle = shade(tone, 1.22, 0.5);
        g.fillRect(c * cw + offset + cw * 0.12, r * rh + rh * 0.14, cw * 0.76, rh * 0.16);
        g.fillStyle = shade(tone, 0.68, 0.55);
        g.fillRect(c * cw + offset + cw * 0.12, r * rh + rh * 0.74, cw * 0.76, rh * 0.14);
        if (rng() < 0.3) {
          g.fillStyle = shade(tone, 0.85 + rng() * 0.35, 0.4);
          g.beginPath();
          g.ellipse(c * cw + offset + cw * (0.3 + rng() * 0.4), r * rh + rh * 0.5,
            cw * 0.18, rh * 0.2, 0, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
    speckle(g, w, h, rng, 2400, ['#483a7e', '#8a7ac2', '#cfc4ee'], 0.6, 2.4, 0.45);
    blotches(g, w, h, rng, 22, ['#483a7e', '#7d9c62'], w * 0.04, w * 0.15, 0.26);
    detailLayers(g, w, h, rng, '#63509e', { grain: 600, grime: true, macroAlpha: 0.15 });
  },
  outer: (g, w, h) => { // vacío exterior oscuro con ruido
    const rng = mulberry32(seedFrom('ground-outer'));
    g.fillStyle = '#2c1c58'; g.fillRect(0, 0, w, h);
    blotches(g, w, h, rng, 40, ['#241448', '#38246a', '#2f1e5e'], w * 0.06, w * 0.2, 0.5);
    speckle(g, w, h, rng, 2000, ['#1c103e', '#463078', '#5a4496'], 0.6, 2.6, 0.5);
  },
  stone: (g, w, h) => { // losas de piedra (plaza y baldosas decorativas)
    const rng = mulberry32(seedFrom('ground-stone'));
    g.fillStyle = '#7a6ab0'; g.fillRect(0, 0, w, h);
    const tiles = 3; const t = w / tiles;
    for (let r = 0; r < tiles; r += 1) {
      for (let c = 0; c < tiles; c += 1) {
        const tone = ['#8674bc', '#7a68ae', '#9080c4'][Math.floor(rng() * 3)];
        g.fillStyle = tone;
        g.beginPath();
        g.roundRect(c * t + t * 0.04, r * t + t * 0.04, t * 0.92, t * 0.92, t * 0.08);
        g.fill();
        g.strokeStyle = shade(tone, 1.3, 0.7);
        g.lineWidth = Math.max(2, w / 260);
        g.stroke();
        g.fillStyle = shade(tone, 0.7, 0.45);
        g.fillRect(c * t + t * 0.08, (r + 1) * t - t * 0.13, t * 0.84, t * 0.07);
        if (rng() < 0.5) { // grieta fina en la losa
          g.strokeStyle = shade(tone, 0.55, 0.6);
          g.lineWidth = Math.max(1, w / 420);
          g.beginPath();
          let px = c * t + t * (0.15 + rng() * 0.3);
          let py = r * t + t * 0.12;
          g.moveTo(px, py);
          for (let seg = 0; seg < 4; seg += 1) {
            px += (rng() - 0.3) * t * 0.22; py += t * 0.2;
            g.lineTo(px, py);
          }
          g.stroke();
        }
      }
    }
    speckle(g, w, h, rng, 2200, ['#5d4c94', '#a894d4', '#cfc4ee'], 0.6, 2.4, 0.45);
    scratches(g, w, h, rng, 36, '#cfc4ee', 0.22);
    detailLayers(g, w, h, rng, '#7a68ae', { grain: 600, grime: true, macroAlpha: 0.15 });
  }
};

// Textura de ficha-meme (v0.10.0): moneda vertical compacta con
// medallón, borde y cara grande legible en ambas caras del disco.
// Dorada = oro con destellos; explosiva = borde rojo y banda TNT.
function faceTexture(face, kind) {
  const w = texDim(1);
  return canvasTexture(w, w, (g, width, height) => {
    const rng = mulberry32(seedFrom('token' + face + kind));
    const cx = width / 2; const cy = height / 2;
    const R = width * 0.49;
    // Fondo transparente fuera de la moneda (el disco recorta en círculo).
    g.clearRect(0, 0, width, height);
    const rim = g.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.1, cx, cy, R);
    if (kind === 'golden') {
      rim.addColorStop(0, '#fff3b0'); rim.addColorStop(0.55, '#f4b41e');
      rim.addColorStop(1, '#b97a06');
    } else if (kind === 'explosive') {
      rim.addColorStop(0, '#ff9d76'); rim.addColorStop(0.55, '#d8402e');
      rim.addColorStop(1, '#8a1c08');
    } else {
      rim.addColorStop(0, '#ffffff'); rim.addColorStop(0.6, '#e9e2ff');
      rim.addColorStop(1, '#b7a6e8');
    }
    g.fillStyle = rim;
    g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.fill();
    // Muescas del borde de moneda.
    g.strokeStyle = kind === 'golden' ? 'rgba(146,92,4,.65)'
      : kind === 'explosive' ? 'rgba(90,16,4,.65)' : 'rgba(106,79,208,.5)';
    g.lineWidth = width * 0.012;
    for (let i = 0; i < 36; i += 1) {
      const a = i / 36 * Math.PI * 2;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * R * 0.93, cy + Math.sin(a) * R * 0.93);
      g.lineTo(cx + Math.cos(a) * R * 0.995, cy + Math.sin(a) * R * 0.995);
      g.stroke();
    }
    // Medallón interior con sombra y brillo.
    g.fillStyle = 'rgba(43,26,82,.22)';
    g.beginPath(); g.arc(cx, cy + R * 0.045, R * 0.8, 0, Math.PI * 2); g.fill();
    const inner = g.createRadialGradient(cx - R * 0.3, cy - R * 0.35, R * 0.1, cx, cy, R * 0.82);
    inner.addColorStop(0, '#ffffff');
    inner.addColorStop(0.75, kind === 'golden' ? '#fff6cf' : '#f6f2ff');
    inner.addColorStop(1, kind === 'golden' ? '#ffe08a' : '#ddd2f7');
    g.fillStyle = inner;
    g.beginPath(); g.arc(cx, cy, R * 0.8, 0, Math.PI * 2); g.fill();
    g.lineWidth = width * 0.016;
    g.strokeStyle = kind === 'golden' ? '#c8860a'
      : kind === 'explosive' ? '#a82818' : 'rgba(106,79,208,.65)';
    g.stroke();
    // Anillo de puntos decorativo.
    g.fillStyle = kind === 'golden' ? 'rgba(160,96,8,.85)' : 'rgba(106,79,208,.55)';
    for (let d = 0; d < 20; d += 1) {
      const a = d / 20 * Math.PI * 2;
      g.beginPath();
      g.arc(cx + Math.cos(a) * R * 0.88, cy + Math.sin(a) * R * 0.88,
        width * 0.011, 0, Math.PI * 2);
      g.fill();
    }
    if (kind === 'golden') {
      g.fillStyle = '#ffffff';
      for (let i = 0; i < 18; i += 1) {
        const x = cx + (rng() - 0.5) * R * 1.5;
        const y = cy + (rng() - 0.5) * R * 1.5;
        const r = R * (0.03 + rng() * 0.06);
        g.globalAlpha = 0.5 + rng() * 0.5;
        g.beginPath();
        g.moveTo(x, y - r); g.lineTo(x + r * 0.22, y - r * 0.22);
        g.lineTo(x + r, y); g.lineTo(x + r * 0.22, y + r * 0.22);
        g.lineTo(x, y + r); g.lineTo(x - r * 0.22, y + r * 0.22);
        g.lineTo(x - r, y); g.lineTo(x - r * 0.22, y - r * 0.22);
        g.closePath(); g.fill();
      }
      g.globalAlpha = 1;
    }
    // Cara grande y legible.
    g.font = Math.round(R * 1.12) +
      'px system-ui, "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(face, cx, cy + R * 0.04);
    if (kind === 'explosive') {
      g.fillStyle = '#2c2c38';
      g.beginPath(); g.roundRect(cx - R * 0.52, cy + R * 0.52, R * 1.04, R * 0.3, R * 0.12); g.fill();
      g.fillStyle = '#ffd166';
      g.font = '800 ' + Math.round(R * 0.24) + 'px system-ui, sans-serif';
      g.fillText('💥 TNT', cx, cy + R * 0.68);
    }
    // Brillo especular pintado.
    const shine = g.createRadialGradient(
      cx - R * 0.38, cy - R * 0.45, 2, cx - R * 0.38, cy - R * 0.45, R * 0.62);
    shine.addColorStop(0, 'rgba(255,255,255,.8)');
    shine.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = shine;
    g.beginPath(); g.arc(cx, cy, R * 0.8, 0, Math.PI * 2); g.fill();
  });
}
function signTexture(lines, bg, fg, aspect) {
  const w = texDim(1);
  return canvasTexture(w, Math.max(48, Math.round(w / (aspect || 2))),
    (g, width, height) => {
    const rng = mulberry32(seedFrom('sign' + lines.join('|')));
    const grad = g.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, bg);
    grad.addColorStop(1, bg);
    g.fillStyle = 'rgba(20,12,44,0.35)';
    g.beginPath();
    g.roundRect(width * 0.02, height * 0.05, width * 0.96, height * 0.92, width * 0.07);
    g.fill();
    g.fillStyle = grad;
    g.beginPath();
    g.roundRect(width * 0.012, height * 0.025, width * 0.976, height * 0.92, width * 0.07);
    g.fill();
    // Brillo superior y grano sutil de cartel pintado.
    const gloss = g.createLinearGradient(0, 0, 0, height * 0.55);
    gloss.addColorStop(0, 'rgba(255,255,255,0.22)');
    gloss.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gloss;
    g.beginPath();
    g.roundRect(width * 0.012, height * 0.025, width * 0.976, height * 0.5, width * 0.07);
    g.fill();
    speckle(g, width, height, rng, 420, ['#ffffff', '#000000'], 0.6, 1.8, 0.13);
    const diag = g.createLinearGradient(0, 0, width, height);
    diag.addColorStop(0, 'rgba(255,255,255,0.14)');
    diag.addColorStop(0.45, 'rgba(255,255,255,0)');
    diag.addColorStop(1, 'rgba(20,12,44,0.20)');
    g.fillStyle = diag;
    g.beginPath();
    g.roundRect(width * 0.012, height * 0.025, width * 0.976, height * 0.92, width * 0.07);
    g.fill();
    g.lineWidth = Math.max(4, width * 0.018);
    g.strokeStyle = fg;
    g.beginPath();
    g.roundRect(width * 0.035, height * 0.07, width * 0.93, height * 0.83, width * 0.055);
    g.stroke();
    g.lineWidth = Math.max(1.5, width * 0.005);
    g.globalAlpha = 0.55;
    g.beginPath();
    g.roundRect(width * 0.055, height * 0.11, width * 0.89, height * 0.75, width * 0.045);
    g.stroke();
    g.globalAlpha = 1;
    // Tornillos en las esquinas.
    [[0.07, 0.16], [0.93, 0.16], [0.07, 0.82], [0.93, 0.82]].forEach(([fx, fy]) => {
      g.fillStyle = 'rgba(30,22,52,0.75)';
      g.beginPath(); g.arc(width * fx, height * fy, width * 0.014, 0, Math.PI * 2); g.fill();
      g.fillStyle = 'rgba(255,255,255,0.8)';
      g.beginPath();
      g.arc(width * fx - width * 0.004, height * fy - width * 0.004,
        width * 0.006, 0, Math.PI * 2);
      g.fill();
    });
    g.textAlign = 'center'; g.textBaseline = 'middle';
    lines.forEach((line, i) => {
      let size = height * (i === 0 ? 0.3 : 0.185);
      g.font = (i === 0 ? '800 ' : '650 ') + Math.round(size) +
        'px system-ui, "Segoe UI Emoji", sans-serif';
      while (g.measureText(line).width > width * 0.84 && size > 12) {
        size *= 0.92;
        g.font = (i === 0 ? '800 ' : '650 ') + Math.round(size) +
          'px system-ui, "Segoe UI Emoji", sans-serif';
      }
      const y = height * 0.485 + (i - (lines.length - 1) / 2) * height * 0.34;
      g.fillStyle = 'rgba(20,12,44,0.45)';
      g.fillText(line, width / 2, y + height * 0.018);
      g.fillStyle = fg;
      g.fillText(line, width / 2, y);
    });
  });
}

const mat = (color, opts) => {
  const clean = Object.assign({}, opts || {});
  delete clean.material; delete clean.radius;
  delete clean.segments; delete clean.sharp; delete clean.clearcoat;
  return new THREE.MeshStandardMaterial(
    Object.assign({ color, roughness: 0.85, metalness: 0.02 }, clean));
};
// ---------- Formas redondeadas (v0.9.0) ----------
// Caja con esquinas redondeadas de verdad: se proyecta cada vértice
// de una caja segmentada sobre la superficie de una caja redondeada
// (clamp al núcleo interior + radio). Conserva las dimensiones
// exteriores en el centro de cada cara y las UV/materiales por cara
// de BoxGeometry, así que texturas y hitbox no se mueven; solo se
// pierde el filo cuadrado. Geometrías cacheadas por tamaño/radio.
const roundedBoxCache = new Map();
function roundedBoxGeometry(w, h, d, radius, segments) {
  const r = Math.min(radius || 0, Math.min(w, h, d) / 2 - 0.001);
  if (!(r > 0.004)) return new THREE.BoxGeometry(w, h, d);
  const seg = segments || ((builtQuality || effectiveQuality()) === 'high' ? 4 : 3);
  const key = [w, h, d, r, seg].map((v) => v.toFixed(3)).join('|');
  if (roundedBoxCache.has(key)) return roundedBoxCache.get(key);
  const geo = new THREE.BoxGeometry(w, h, d, seg, seg, seg);
  const pos = geo.attributes.position;
  const hx = w / 2 - r; const hy = h / 2 - r; const hz = d / 2 - r;
  for (let i = 0; i < pos.count; i += 1) {
    const px = pos.getX(i); const py = pos.getY(i); const pz = pos.getZ(i);
    const qx = clamp(px, -hx, hx);
    const qy = clamp(py, -hy, hy);
    const qz = clamp(pz, -hz, hz);
    const dx = px - qx; const dy = py - qy; const dz = pz - qz;
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-6) {
      pos.setXYZ(i, qx + dx / len * r, qy + dy / len * r, qz + dz / len * r);
    }
  }
  geo.computeVertexNormals();
  roundedBoxCache.set(key, geo);
  return geo;
}
function box(w, h, d, color, x, y, z, opts) {
  const o = opts || {};
  const material = o.material ? o.material : mat(color, o);
  const radius = o.sharp ? 0
    : (o.radius !== undefined ? o.radius
      : Math.min(0.09, Math.min(w, h, d) * 0.3));
  const mesh = new THREE.Mesh(
    roundedBoxGeometry(w, h, d, radius, o.segments), material);
  mesh.position.set(x || 0, y || 0, z || 0);
  mesh.castShadow = true; mesh.receiveShadow = true;
  return mesh;
}
// Caja bien redondeada (muebles, edificio, pantallas, cofre…).
function rbox(w, h, d, color, x, y, z, opts) {
  const o = Object.assign({}, opts || {});
  if (o.radius === undefined) {
    o.radius = Math.min(0.24, Math.min(w, h, d) * 0.42);
  }
  return box(w, h, d, color, x, y, z, o);
}
// Tubo entre dos puntos (ramas, brazos de micrófono, patas, cables).
function tubeBetween(a, b, radius, color, opts) {
  const o = opts || {};
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(0.001, dir.length());
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * (o.taper || 0.82), radius, len,
      o.segments || 10),
    o.material ? o.material : mat(color, o));
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(
    new THREE.Vector3(0, 1, 0), dir.normalize());
  mesh.castShadow = true; mesh.receiveShadow = true;
  return mesh;
}
// Deforma una geometría con ruido determinista por posición (rocas,
// copas, arbustos): los vértices duplicados en la misma posición se
// mueven igual, así que no se abren costuras.
function deformGeometry(geo, amount, seed) {
  const pos = geo.attributes.position;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 1) {
    v.fromBufferAttribute(pos, i);
    const n = Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719 +
      (seed || 0) * 17.31) * 43758.5453;
    const frac = n - Math.floor(n);
    const bump = Math.sin(v.x * 3.1 + (seed || 0)) *
      Math.cos(v.y * 2.7 + v.z * 3.4) * 0.5;
    v.multiplyScalar(1 + amount * ((frac - 0.5) * 1.4 + bump));
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}
// Mata de hierba: 7 briznas triangulares inclinadas en abanico con
// normales hacia arriba (luz suave, sin aspecto de pincho/cono).
function grassTuftGeometry() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const rng = mulberry32(20261215);
  for (let i = 0; i < 7; i += 1) {
    const angle = i / 7 * Math.PI * 2 + rng() * 0.5;
    const lean = 0.1 + rng() * 0.22;
    const height = 0.42 + rng() * 0.3;
    const width = 0.045 + rng() * 0.03;
    const bx = Math.cos(angle) * 0.05;
    const bz = Math.sin(angle) * 0.05;
    const px = -Math.sin(angle) * width;
    const pz = Math.cos(angle) * width;
    const tipX = bx + Math.cos(angle) * lean;
    const tipZ = bz + Math.sin(angle) * lean;
    positions.push(bx - px, 0, bz - pz, bx + px, 0, bz + pz, tipX, height, tipZ);
    for (let k = 0; k < 3; k += 1) normals.push(0, 1, 0);
    uvs.push(0, 0, 1, 0, 0.5, 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',
    new THREE.BufferAttribute(new Float32Array(positions), 3));
  geo.setAttribute('normal',
    new THREE.BufferAttribute(new Float32Array(normals), 3));
  geo.setAttribute('uv',
    new THREE.BufferAttribute(new Float32Array(uvs), 2));
  return geo;
}
// Sombra de contacto pintada (AO falsa) bajo props: ancla los
// objetos al suelo también en Baja, donde no hay sombras dinámicas.
let contactShadowTex = null;
const contactShadowMats = new Map();
const contactShadowGeo = new THREE.PlaneGeometry(2, 2);
function addContactShadow(parent, x, y, z, rx, rz, opacity) {
  if (!contactShadowTex) {
    contactShadowTex = canvasTexture(128, 128, (g, w, h) => {
      const grad = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
      grad.addColorStop(0, 'rgba(18,10,38,0.85)');
      grad.addColorStop(0.62, 'rgba(18,10,38,0.42)');
      grad.addColorStop(1, 'rgba(18,10,38,0)');
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
    });
  }
  const op = opacity === undefined ? 0.5 : opacity;
  if (!contactShadowMats.has(op)) {
    contactShadowMats.set(op, new THREE.MeshBasicMaterial({
      map: contactShadowTex, transparent: true,
      opacity: op, depthWrite: false }));
  }
  const mesh = new THREE.Mesh(contactShadowGeo, contactShadowMats.get(op));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y, z);
  mesh.scale.set(rx, rz, 1);
  mesh.renderOrder = 1;
  parent.add(mesh);
  return mesh;
}
// Animaciones ambientales baratas (humo, mariposas, neón, hierba…):
// cada constructor registra su tick; render3d las llama con (t, dt).
const ambientAnims = [];
function onAmbient(fn) { ambientAnims.push(fn); }
const isHigh = () => (builtQuality || effectiveQuality()) === 'high';
function cyl(rt, rb, h, color, x, y, z, seg, opts) {
  const material = opts && opts.material ? opts.material : mat(color, opts);
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(rt, rb, h, seg || 14), material);
  mesh.position.set(x || 0, y || 0, z || 0);
  mesh.castShadow = true; mesh.receiveShadow = true;
  return mesh;
}
function ball(r, color, x, y, z, opts) {
  const material = opts && opts.material ? opts.material : mat(color, opts);
  const seg = isHigh() ? [18, 13] : [13, 10];
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, seg[0], seg[1]), material);
  mesh.position.set(x || 0, y || 0, z || 0);
  mesh.castShadow = true;
  return mesh;
}
// Materiales compartidos más usados (se crean una sola vez).
const MAT = {
  woodDark: () => surfaceMaterial('wood-dark', paintWood('#7a5c3e', true),
    { roughness: 0.9, bump: 0.8 }),
  woodLight: () => surfaceMaterial('wood-light', paintWood('#a9743a', true),
    { roughness: 0.88, bump: 0.7 }),
  bark: () => surfaceMaterial('bark', paintBark, { roughness: 1, bump: 1.4 }),
  leaves: () => surfaceMaterial('leaves', paintLeaves, { roughness: 0.95, bump: 1.1 }),
  cardboard: () => surfaceMaterial('cardboard', paintCardboard,
    { roughness: 0.94, bump: 0.35 }),
  metalDark: () => surfaceMaterial('metal-dark', paintBrushedMetal('#3c3c50'),
    { roughness: 0.45, metalness: 0.75, bump: 0.25 }),
  metalLight: () => surfaceMaterial('metal-light', paintBrushedMetal('#9aa3b2'),
    { roughness: 0.35, metalness: 0.85, bump: 0.2 }),
  skin: () => surfaceMaterial('skin', paintSkin,
    { roughness: 0.58, bump: 0.42, clearcoat: 0.3, roughVar: true }),
  sleeve: () => surfaceMaterial('sleeve', paintHoodie,
    { roughness: 0.94, bump: 0.85 }),
  glove: () => surfaceMaterial('glove', paintFabric('#2c2c38', '#ffb020'),
    { roughness: 0.9, bump: 0.7 }),
  // Caja: etiqueta/cinta en los laterales y cinta alineada en la tapa
  // (antes la etiqueta salía también en tapa y fondo).
  cardboardBox: () => {
    const side = MAT.cardboard();
    const top = surfaceMaterial('cardboard-top', (g, w, h) => {
      const rng = mulberry32(seedFrom('cardboard-top'));
      g.fillStyle = '#c08b4e'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, rng, 700, ['#a9743a', '#d8a868', '#8f5f30'], 0.5, 2, 0.35);
      g.fillStyle = 'rgba(232,220,190,0.85)';
      g.fillRect(w * 0.42, 0, w * 0.16, h);
      g.fillStyle = 'rgba(180,160,120,0.5)';
      g.fillRect(w * 0.42, 0, w * 0.015, h);
      g.fillRect(w * 0.565, 0, w * 0.015, h);
      g.strokeStyle = 'rgba(90,70,50,0.55)';
      g.lineWidth = Math.max(2, w / 220);
      g.strokeRect(w * 0.03, h * 0.03, w * 0.94, h * 0.94);
    }, { roughness: 0.94, bump: 0.35 });
    const bottom = surfaceMaterial('cardboard-bottom', (g, w, h) => {
      const rng = mulberry32(seedFrom('cardboard-bottom'));
      g.fillStyle = '#a87a42'; g.fillRect(0, 0, w, h);
      speckle(g, w, h, rng, 600, ['#8f6534', '#c09a5e'], 0.5, 2, 0.35);
    }, { roughness: 0.96, bump: 0.3 });
    return [side, side, top, bottom, side, side];
  }
};

function buildSkyAndLights() {
  // Cielo con degradado, estrellas en lo alto y resplandor del horizonte.
  const skyW = texDim(2);
  const skyTex = canvasTexture(skyW, skyW / 2, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    // El ecuador de la esfera (horizonte) está en y = h/2: el
    // resplandor cálido va ahí, no en el polo inferior.
    grad.addColorStop(0, '#1d1150');
    grad.addColorStop(0.2, '#4a34a8');
    grad.addColorStop(0.34, '#8a5fd0');
    grad.addColorStop(0.44, '#e08bd0');
    grad.addColorStop(0.5, '#ffc98a');
    grad.addColorStop(0.54, '#c98bb8');
    grad.addColorStop(0.72, '#5a4496');
    grad.addColorStop(1, '#2c1c58');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    const rng = mulberry32(2026);
    for (let i = 0; i < detailCount(w, 800); i += 1) {
      const y = Math.pow(rng(), 1.8) * h * 0.52;
      const r = 0.6 + rng() * 1.7;
      g.fillStyle = '#ffffff';
      g.globalAlpha = (1 - y / (h * 0.55)) * (0.35 + rng() * 0.65);
      g.beginPath(); g.arc(rng() * w, y, r, 0, Math.PI * 2); g.fill();
    }
    g.globalAlpha = 1;
    // Bandas suaves de nubes altas cerca del horizonte.
    for (let i = 0; i < 52; i += 1) {
      const y = h * (0.3 + rng() * 0.18);
      const x = rng() * w;
      const rx = w * (0.06 + rng() * 0.16);
      g.fillStyle = rng() < 0.5 ? 'rgba(255,214,232,0.20)' : 'rgba(255,240,214,0.17)';
      wrapped(g, w, h, x, y, (px, py) => {
        // Nube en capas: base rosada en sombra y lomo luminoso.
        g.beginPath();
        g.ellipse(px, py + rx * 0.05, rx, rx * 0.15, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(255,252,248,0.20)';
        g.beginPath();
        g.ellipse(px - rx * 0.12, py - rx * 0.05, rx * 0.72, rx * 0.11, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = rng() < 0.5 ? 'rgba(255,214,232,0.20)' : 'rgba(255,240,214,0.17)';
      });
    }
  }, { repeat: true });
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(420, 32, 20),
    new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false }));
  scene.add(sky);
  // Entorno de reflejos generado del mismo degradado: da brillo
  // creíble a metales, dorados y plásticos sin cargar ningún HDR.
  try {
    const envTex = canvasTexture(512, 256, (g, w, h) => {
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#3a2680');
      grad.addColorStop(0.38, '#c9a8e8');
      grad.addColorStop(0.5, '#ffd9a0');
      grad.addColorStop(0.56, '#8a6ab8');
      grad.addColorStop(1, '#4a3577');
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      const sun = g.createRadialGradient(w * 0.72, h * 0.34, 2, w * 0.72, h * 0.34, w * 0.16);
      sun.addColorStop(0, 'rgba(255,246,214,1)');
      sun.addColorStop(0.25, 'rgba(255,224,160,0.85)');
      sun.addColorStop(1, 'rgba(255,224,160,0)');
      g.fillStyle = sun; g.fillRect(0, 0, w, h);
    });
    envTex.mapping = THREE.EquirectangularReflectionMapping;
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(envTex).texture;
    if ('environmentIntensity' in scene) scene.environmentIntensity = 0.68;
    pmrem.dispose();
    envTex.dispose();
  } catch (err) { /* sin reflejos de entorno: las luces bastan */ }
  // Sol con halo y nubes con textura suave y base plana.
  const sunBall = new THREE.Mesh(new THREE.SphereGeometry(13, 24, 18),
    new THREE.MeshBasicMaterial({ color: 0xfff3c4, fog: false }));
  sunBall.position.set(-190, 128, -260);
  scene.add(sunBall);
  const glowTex = canvasTexture(256, 256, (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    grad.addColorStop(0, 'rgba(255,240,196,0.95)');
    grad.addColorStop(0.35, 'rgba(255,214,150,0.42)');
    grad.addColorStop(1, 'rgba(255,214,150,0)');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
  });
  const sunGlow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: glowTex, transparent: true, depthWrite: false, fog: false }));
  sunGlow.scale.set(150, 150, 1);
  sunGlow.position.copy(sunBall.position);
  scene.add(sunGlow);
  const cloudMat = surfaceMaterial('cloud', (g, w, h) => {
    const rng = mulberry32(seedFrom('cloud'));
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    blotches(g, w, h, rng, 130, ['#e8e2f4', '#ffffff', '#d8cff0', '#fff4e2'],
      w * 0.04, w * 0.17, 0.55);
    speckle(g, w, h, rng, 500, ['#ffffff', '#cfc2ea'], 0.8, 2.6, 0.4);
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(1, 'rgba(150,130,196,0.68)');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
  }, { roughness: 1, bump: 0.5, transparent: true, opacity: 0.92 });
  cloudMat.fog = false;
  cloudMat.depthWrite = false;
  const rng = mulberry32(99);
  const cloudCount = (builtQuality || effectiveQuality()) === 'low' ? 10 : 18;
  // Nubes con volumen: lomos deformados, base plana en sombra rosada
  // y deriva lenta; en Alta más pompones por nube.
  const cloudShadeMat = cloudMat.clone();
  cloudShadeMat.color = new THREE.Color(0xcdb4e8);
  cloudShadeMat.opacity = 0.82;
  const clouds = [];
  for (let i = 0; i < cloudCount; i += 1) {
    const cloud = new THREE.Group();
    const puffs = (isHigh() ? 6 : 4) + Math.floor(rng() * 4);
    for (let p = 0; p < puffs; p += 1) {
      const r = 3.6 + rng() * 5.6;
      const puff = new THREE.Mesh(
        deformGeometry(new THREE.SphereGeometry(r, 14, 11), 0.07, i * 7 + p),
        cloudMat);
      puff.position.set(p * 4.4 - puffs * 2.2 + (rng() - 0.5) * 2,
        Math.sin(p / Math.max(1, puffs - 1) * Math.PI) * 2.6 + rng() * 1.4,
        (rng() - 0.5) * 6);
      puff.scale.y = 0.5 + rng() * 0.14;
      cloud.add(puff);
      const shade = new THREE.Mesh(
        new THREE.SphereGeometry(r * 0.92, 12, 9), cloudShadeMat);
      shade.position.set(puff.position.x + r * 0.18,
        puff.position.y - r * 0.34, puff.position.z);
      shade.scale.y = 0.34;
      cloud.add(shade);
    }
    const angle = rng() * Math.PI * 2;
    cloud.position.set(Math.cos(angle) * 265, 58 + rng() * 46, Math.sin(angle) * 265);
    cloud.rotation.y = rng() * Math.PI;
    cloud.userData = { angle, radius: 250 + rng() * 40,
      speed: 0.004 + rng() * 0.005, baseY: cloud.position.y };
    scene.add(cloud);
    clouds.push(cloud);
  }
  onAmbient((t) => {
    clouds.forEach((cloud, i) => {
      const a = cloud.userData.angle + t * cloud.userData.speed;
      cloud.position.x = Math.cos(a) * cloud.userData.radius;
      cloud.position.z = Math.sin(a) * cloud.userData.radius;
      cloud.position.y = cloud.userData.baseY + Math.sin(t * 0.12 + i * 1.7) * 1.6;
    });
  });
  // Pájaros lejanos: dos alas triangulares que baten, en órbita lenta.
  const birdMat = new THREE.MeshBasicMaterial({
    color: 0x2b1a52, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
  const birds = [];
  const birdCount = isHigh() ? 9 : 5;
  for (let i = 0; i < birdCount; i += 1) {
    const bird = new THREE.Group();
    [-1, 1].forEach((side) => {
      const wingGeo = new THREE.BufferGeometry();
      wingGeo.setAttribute('position', new THREE.BufferAttribute(
        new Float32Array([0, 0, 0.32, side * 1.15, 0, -0.12, 0, 0, -0.34]), 3));
      wingGeo.computeVertexNormals();
      const wing = new THREE.Mesh(wingGeo, birdMat);
      wing.userData.side = side;
      bird.add(wing);
    });
    bird.userData = { phase: rng() * Math.PI * 2,
      radius: 95 + rng() * 85, height: 34 + rng() * 22,
      speed: 0.03 + rng() * 0.025 };
    scene.add(bird);
    birds.push(bird);
  }
  onAmbient((t) => {
    birds.forEach((bird) => {
      const u = bird.userData;
      const a = u.phase + t * u.speed;
      bird.position.set(Math.cos(a) * u.radius,
        u.height + Math.sin(t * 0.7 + u.phase) * 2.4, Math.sin(a) * u.radius);
      bird.rotation.y = -a;
      const flap = Math.sin(t * 7 + u.phase * 5) * 0.65;
      bird.children.forEach((wing) => {
        wing.rotation.z = wing.userData.side * flap;
      });
    });
  });
  scene.fog = new THREE.Fog(0xc79fdd, 120, 395);
  // Luz cálida de tarde: cielo lavanda, suelo verdoso cálido.
  scene.add(new THREE.HemisphereLight(0xe6d8ff, 0x5a5a3a, 0.78));
  sunLight = new THREE.DirectionalLight(0xfff0d2, 2.7);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -55;
  sunLight.shadow.camera.right = 55;
  sunLight.shadow.camera.top = 55;
  sunLight.shadow.camera.bottom = -55;
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 260;
  sunLight.shadow.bias = -0.0006;
  sunLight.shadow.normalBias = 0.03;
  scene.add(sunLight);
  scene.add(sunLight.target);
}

function groundPlane(w, d, color, x, z, y, material) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d),
    material || mat(color, { roughness: 1 }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y || 0, z);
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}


// ---------- Mapa orgánico con relieve (v0.6.0) ----------
// Isla de contorno irregular con acantilado al agua, zonas-lóbulo,
// senderos curvos, terrazas de salto y capas de profundidad
// (hierba/rocas cerca, árboles en medio, montañas al fondo).
// La forma y la altura viven en terrain.js (puro y probado).
let waterMesh = null;
let terraceVisuals = {}; // zoneId -> {lid, glow, arrow}
const groundY = (x, y) => Terrain.heightAt(x, y);

// Malla en rejilla sobre un rectángulo lógico, drapada sobre el
// terreno; `keep(x,y)` decide qué triángulos existen (lóbulos).
function drapedGrid(minX, maxX, minY, maxY, step, yOff, keep, colorFn) {
  const cols = Math.floor((maxX - minX) / step) + 1;
  const rows = Math.floor((maxY - minY) / step) + 1;
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const colors = colorFn ? new Float32Array(cols * rows * 3) : null;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const x = minX + c * step;
      const y = minY + r * step;
      const i = r * cols + c;
      positions[i * 3] = x * S;
      positions[i * 3 + 1] = Terrain.heightAt(x, y) + yOff;
      positions[i * 3 + 2] = y * S;
      uvs[i * 2] = (x - minX) / (maxX - minX);
      uvs[i * 2 + 1] = (y - minY) / (maxY - minY);
      if (colors) {
        const col = colorFn(x, y, positions[i * 3 + 1] - yOff);
        colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
      }
    }
  }
  const indices = [];
  for (let r = 0; r < rows - 1; r += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      const cx = minX + (c + 0.5) * step;
      const cy = minY + (r + 0.5) * step;
      if (keep && !keep(cx, cy)) continue;
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (colors) geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

// Cinta vertical/horizontal siguiendo un contorno (barrera, marco).
// UV por longitud de arco real: u avanza 1 cada `uTileM` metros y
// v recorre `vRepeat`; así las celdas de la barrera salen cuadradas
// y el marco no se estira. La primera columna se duplica al final
// para que la costura no interpole la textura al revés.
function contourRibbon(points, center, innerOff, outerOff, yBottom, yTop,
  uTileM, vRepeat) {
  const n = points.length;
  const positions = new Float32Array((n + 1) * 2 * 3);
  const uvs = new Float32Array((n + 1) * 2 * 2);
  let arc = 0;
  for (let i = 0; i <= n; i += 1) {
    const pt = points[i % n];
    if (i > 0) {
      const prev = points[(i - 1) % n];
      arc += Math.hypot(pt.x - prev.x, pt.y - prev.y) * S;
    }
    const dx = pt.x - center.x;
    const dy = pt.y - center.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len; const uy = dy / len;
    const ix = pt.x + ux * innerOff;
    const iy = pt.y + uy * innerOff;
    const ox = pt.x + ux * outerOff;
    const oy = pt.y + uy * outerOff;
    positions[i * 6] = ix * S;
    positions[i * 6 + 1] = Terrain.heightAt(ix, iy) + yBottom;
    positions[i * 6 + 2] = iy * S;
    positions[i * 6 + 3] = ox * S;
    positions[i * 6 + 4] = Terrain.heightAt(ox, oy) + yTop;
    positions[i * 6 + 5] = oy * S;
    const u = arc / (uTileM || 3);
    uvs[i * 4] = u; uvs[i * 4 + 1] = 0;
    uvs[i * 4 + 2] = u; uvs[i * 4 + 3] = vRepeat || 1;
  }
  const indices = [];
  for (let i = 0; i < n; i += 1) {
    const a = i * 2;
    const b = (i + 1) * 2;
    indices.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildIsland() {
  const high = (builtQuality || effectiveQuality()) === 'high';
  const detailTex = repeatTexture(cachedTexture('terrain-detail', (g, w, h) => {
    const rng = mulberry32(seedFrom('terrain-detail'));
    g.fillStyle = '#e9e9e9'; g.fillRect(0, 0, w, h);
    blotches(g, w, h, rng, 60, ['#d2d2d2', '#f6f6f6', '#c2c2c2', '#ded8c8'],
      w * 0.035, w * 0.19, 0.52);
    // Briznas en escala de grises (el color lo pone el vértice).
    for (let i = 0; i < detailCount(w, 4200); i += 1) {
      const x = rng() * w; const y = rng() * h;
      const len = h * (0.01 + rng() * 0.022);
      g.strokeStyle = ['#b8b8b8', '#ffffff', '#a8a8a8', '#d8d8d8'][Math.floor(rng() * 4)];
      g.globalAlpha = 0.8;
      g.lineWidth = Math.max(1, w / 460);
      wrapped(g, w, h, x, y, (px, py) => {
        g.beginPath(); g.moveTo(px, py);
        g.quadraticCurveTo(px + (rng() - 0.5) * 4, py - len * 0.6,
          px + (rng() - 0.5) * 7, py - len);
        g.stroke();
      });
    }
    g.globalAlpha = 1;
    speckle(g, w, h, rng, 4200, ['#c0c0c0', '#ffffff', '#aeaeae'],
      0.6, 2.4, 0.45);
  }, { scale: 2, repeat: true }), 84, 68);
  const meadow = new THREE.Color(0x86b364);
  const meadowDry = new THREE.Color(0xb5bd7e);
  const pathCol = new THREE.Color(0x9a86cc);
  const rockCol = new THREE.Color(0x77688c);
  const sandCol = new THREE.Color(0xd9c49a);
  const tmp = new THREE.Color();
  const geo = drapedGrid(-2680, 2820, -2020, 2020, high ? 24 : 40, 0, null,
    (x, y, h) => {
      const n = 0.5 + 0.5 * Math.sin(x * 0.004 + Math.sin(y * 0.003) * 2.2);
      tmp.copy(meadow).lerp(meadowDry, n * 0.65);
      DATA.ZONES.forEach((zone) => {
        const f = Terrain.smoothstep(90, -180, Terrain.zoneSDF(zone, x, y));
        if (f > 0) tmp.lerp(hslColor(zone.hue, 0.42, 0.44), f * 0.75);
      });
      const pd = Terrain.pathDistance(x, y);
      if (pd < 110) tmp.lerp(pathCol, Terrain.smoothstep(110, 42, pd) * 0.9);
      // Hierba pisada hacia los rincones ocultos: pista sutil que
      // se pierde antes de llegar (no sale en el minimapa).
      const hd = Terrain.hintPathDistance(x, y);
      if (hd < 74) tmp.lerp(sandCol, Terrain.smoothstep(74, 26, hd) * 0.34);
      const sdf = Terrain.islandSDF(x, y);
      if (sdf > -130) tmp.lerp(sandCol, Terrain.smoothstep(-130, -30, sdf) * 0.55);
      if (sdf > -50) tmp.lerp(rockCol, Terrain.smoothstep(-50, 90, sdf));
      const shadeF = 0.9 + Math.min(0.22, Math.max(0, h) * 0.035);
      return { r: tmp.r * shadeF, g: tmp.g * shadeF, b: tmp.b * shadeF };
    });
  const island = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
    map: detailTex, bumpMap: bumpTexture(detailTex), bumpScale: 0.42,
    roughnessMap: roughnessTexture(detailTex), envMapIntensity: 0.35,
    vertexColors: true, roughness: 0.97, metalness: 0 }));
  island.receiveShadow = true;
  scene.add(island);
  // Agua alrededor de la isla, con oleaje suave en la textura.
  const waterTex = repeatTexture(cachedTexture('water', (g, w, h) => {
    const rng = mulberry32(seedFrom('water'));
    // Base uniforme + manchas envueltas: un degradado diagonal se
    // repetía en damero visible sobre el agua.
    g.fillStyle = '#3f66c4'; g.fillRect(0, 0, w, h);
    blotches(g, w, h, rng, 52, ['#4a7fd8', '#3555b0', '#5a4fb8', '#6a9fe8'],
      w * 0.05, w * 0.22, 0.42);
    g.strokeStyle = 'rgba(255,255,255,0.5)';
    for (let i = 0; i < detailCount(w, 190); i += 1) {
      const y = rng() * h;
      const x = rng() * w;
      const len = w * (0.05 + rng() * 0.16);
      g.lineWidth = 1 + rng() * 2.4;
      g.globalAlpha = 0.16 + rng() * 0.4;
      wrapped(g, w, h, x, y, (px, py) => {
        g.beginPath();
        g.moveTo(px, py);
        g.quadraticCurveTo(px + len / 2, py - h * 0.012, px + len, py);
        g.stroke();
      });
    }
    g.globalAlpha = 1;
    // Destellos de sol sobre las olas.
    speckle(g, w, h, rng, 420, ['#ffffff', '#ffe9b8', '#bcd8ff'], 0.7, 2.4, 0.75);
  }, { scale: 2, repeat: true }), 26, 26);
  waterMesh = new THREE.Mesh(new THREE.CircleGeometry(360, 48),
    new THREE.MeshStandardMaterial({
      map: waterTex, transparent: true, opacity: 0.92,
      bumpMap: bumpTexture(waterTex), bumpScale: 0.5,
      roughnessMap: roughnessTexture(waterTex),
      roughness: 0.22, metalness: 0.12, envMapIntensity: 1.25,
      emissive: 0x1c2f6e, emissiveIntensity: 0.28 }));
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.y = Terrain.WATER_Y;
  scene.add(waterMesh);
  // Espuma en la orilla: cinta siguiendo el contorno de la isla a
  // ras del agua, con alfa que se desvanece hacia fuera y deriva
  // lenta; una segunda línea interior marca el oleaje que llega.
  const foamTex = cachedTexture('shore-foam', (g, w, h) => {
    const r2 = mulberry32(seedFrom('foam'));
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < detailCount(w, 260); i += 1) {
      const x = r2() * w;
      const y = h * (0.12 + r2() * 0.76);
      const fade = 1 - Math.abs(y / h - 0.42) * 1.7;
      g.fillStyle = 'rgba(255,255,255,' + Math.max(0, fade * 0.75) + ')';
      g.beginPath();
      g.ellipse(x, y, w * (0.015 + r2() * 0.05), h * (0.03 + r2() * 0.07),
        0, 0, Math.PI * 2);
      g.fill();
    }
  }, { repeat: true });
  const foamContour = Terrain.contourPoints(
    (x, y) => Terrain.islandSDF(x, y) - 128, 0, 0, high ? 240 : 170, 3400);
  const foamStrip = (inner, outer, opacity) => {
    const n = foamContour.length;
    const positions = new Float32Array((n + 1) * 2 * 3);
    const uvs = new Float32Array((n + 1) * 2 * 2);
    let arc = 0;
    for (let i = 0; i <= n; i += 1) {
      const pt = foamContour[i % n];
      if (i > 0) {
        const prev = foamContour[(i - 1) % n];
        arc += Math.hypot(pt.x - prev.x, pt.y - prev.y) * S;
      }
      const len = Math.hypot(pt.x, pt.y) || 1;
      const ux = pt.x / len; const uy = pt.y / len;
      positions[i * 6] = (pt.x + ux * inner) * S;
      positions[i * 6 + 1] = Terrain.WATER_Y + 0.1;
      positions[i * 6 + 2] = (pt.y + uy * inner) * S;
      positions[i * 6 + 3] = (pt.x + ux * outer) * S;
      positions[i * 6 + 4] = Terrain.WATER_Y + 0.1;
      positions[i * 6 + 5] = (pt.y + uy * outer) * S;
      uvs[i * 4] = arc / 7; uvs[i * 4 + 1] = 0;
      uvs[i * 4 + 2] = arc / 7; uvs[i * 4 + 3] = 1;
    }
    const indices = [];
    for (let i = 0; i < n; i += 1) {
      const a = i * 2; const b = (i + 1) * 2;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      map: foamTex, transparent: true, opacity,
      depthWrite: false, side: THREE.DoubleSide }));
    mesh.renderOrder = 2;
    scene.add(mesh);
    return mesh;
  };
  const foamOuter = foamStrip(-38, 78, 0.85);
  const foamInner = foamStrip(-86, -30, 0.55);
  // Camino de brillo del sol sobre el agua, hacia el sol del cielo.
  const glitterTex = cachedTexture('sun-glitter', (g, w, h) => {
    const r2 = mulberry32(seedFrom('glitter'));
    g.clearRect(0, 0, w, h);
    for (let i = 0; i < detailCount(w, 420); i += 1) {
      const x = w / 2 + (r2() + r2() - 1) * w * 0.42;
      const y = r2() * h;
      const fade = (1 - Math.abs(x - w / 2) / (w / 2)) * (0.35 + r2() * 0.65);
      g.fillStyle = 'rgba(255,232,170,' + fade * 0.8 + ')';
      g.beginPath();
      g.ellipse(x, y, w * (0.02 + r2() * 0.07), h * 0.006, 0, 0, Math.PI * 2);
      g.fill();
    }
  }, { repeat: true });
  const glitter = new THREE.Mesh(new THREE.PlaneGeometry(76, 230),
    new THREE.MeshBasicMaterial({
      map: glitterTex, transparent: true, opacity: 0.5,
      blending: THREE.AdditiveBlending, depthWrite: false }));
  glitter.rotation.x = -Math.PI / 2;
  glitter.rotation.z = Math.atan2(190, -260); // eje largo hacia el sol
  glitter.position.set(-112, Terrain.WATER_Y + 0.16, -154);
  glitter.renderOrder = 2;
  scene.add(glitter);
  onAmbient((t) => {
    foamTex.offset.set(t * 0.014, Math.sin(t * 0.5) * 0.03);
    foamOuter.material.opacity = 0.78 + Math.sin(t * 0.9) * 0.14;
    foamInner.material.opacity = 0.48 + Math.sin(t * 0.9 + 1.6) * 0.16;
    glitterTex.offset.y = -t * 0.03;
    glitter.material.opacity = 0.42 + Math.sin(t * 1.7) * 0.1;
  });
  // Montañas lejanas en anillo (fondo con profundidad, entre niebla):
  // cono deformado, nieve rosada en la cima y una segunda fila de
  // colinas más bajas y verdes delante para capas de profundidad.
  const rng = mulberry32(777001);
  const peaks = high ? 30 : 18;
  const peakGeo = deformGeometry(new THREE.ConeGeometry(1, 1, 9), 0.13, 5);
  const peakMesh = new THREE.InstancedMesh(peakGeo,
    new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true }), peaks);
  const snowMesh = new THREE.InstancedMesh(peakGeo,
    new THREE.MeshStandardMaterial({
      roughness: 0.85, flatShading: true,
      emissive: 0xffd9e8, emissiveIntensity: 0.22 }), peaks);
  for (let i = 0; i < peaks; i += 1) {
    const angle = i / peaks * Math.PI * 2 + rng() * 0.16;
    const dist = 238 + rng() * 95;
    const height = 34 + rng() * 52;
    const sx = 30 + rng() * 34;
    const sz = 30 + rng() * 34;
    const rot = rng() * Math.PI;
    dummy.position.set(Math.cos(angle) * dist, height / 2 - 6,
      Math.sin(angle) * dist);
    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(sx, height, sz);
    dummy.updateMatrix();
    peakMesh.setMatrixAt(i, dummy.matrix);
    peakMesh.setColorAt(i, hslColor(258 + rng() * 36, 0.42, 0.3 + rng() * 0.16));
    dummy.position.y += height * 0.315;
    dummy.scale.set(sx * 0.37, height * 0.37, sz * 0.37);
    dummy.updateMatrix();
    snowMesh.setMatrixAt(i, dummy.matrix);
    snowMesh.setColorAt(i, hslColor(330 + rng() * 30, 0.35, 0.88 + rng() * 0.08));
  }
  scene.add(peakMesh);
  scene.add(snowMesh);
  const hills = high ? 22 : 13;
  const hillMesh = new THREE.InstancedMesh(
    deformGeometry(new THREE.SphereGeometry(1, 12, 9), 0.16, 9),
    new THREE.MeshStandardMaterial({ roughness: 1, flatShading: true }), hills);
  for (let i = 0; i < hills; i += 1) {
    const angle = i / hills * Math.PI * 2 + 0.14 + rng() * 0.14;
    const dist = 196 + rng() * 42;
    dummy.position.set(Math.cos(angle) * dist, -7 + rng() * 3,
      Math.sin(angle) * dist);
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.set(34 + rng() * 30, 15 + rng() * 13, 30 + rng() * 26);
    dummy.updateMatrix();
    hillMesh.setMatrixAt(i, dummy.matrix);
    hillMesh.setColorAt(i, hslColor(150 + rng() * 90, 0.38, 0.3 + rng() * 0.12));
  }
  scene.add(hillMesh);
}

function buildGroundDetail() {
  const high = (builtQuality || effectiveQuality()) === 'high';
  const rng = mulberry32(31337);
  const scatter = (count, accept) => {
    const pts = [];
    let guard = count * 30;
    while (pts.length < count && guard > 0) {
      guard -= 1;
      const x = -2520 + rng() * 5300;
      const y = -1920 + rng() * 3840;
      if (!Terrain.insideIsland(x, y, 55)) continue;
      if (Math.hypot(x, y) < 285) continue;
      if (accept && !accept(x, y)) continue;
      pts.push([x, y]);
    }
    return pts;
  };
  const notPath = (x, y) => Terrain.pathDistance(x, y) > 62;
  // Hierba instanciada (más en Foro/WhatsApp, menos en neón/tarima).
  const grassPts = scatter(high ? 1900 : 380, (x, y) => {
    if (!notPath(x, y)) return false;
    const zone = Terrain.zoneAt(x, y);
    if (zone && (zone.id === 'parati' || zone.id === 'directo')) {
      return rng() < 0.16;
    }
    return true;
  });
  // Matas de hierba (briznas), no conos: en Alta se mecen con un
  // shader barato por instancia; en Baja quedan estáticas.
  const grassMat = new THREE.MeshStandardMaterial({
    roughness: 0.95, side: THREE.DoubleSide });
  if (high) {
    const grassTime = { value: 0 };
    grassMat.onBeforeCompile = (shader) => {
      shader.uniforms.uGrassTime = grassTime;
      shader.vertexShader = 'uniform float uGrassTime;\n' +
        shader.vertexShader.replace('#include <begin_vertex>',
          `#include <begin_vertex>
          #ifdef USE_INSTANCING
            float swayAmt = pow(clamp(position.y / 0.72, 0.0, 1.0), 2.0);
            float swayPhase = instanceMatrix[3][0] * 0.45 +
              instanceMatrix[3][2] * 0.31;
            transformed.x += sin(uGrassTime * 1.8 + swayPhase) * 0.085 * swayAmt;
            transformed.z += cos(uGrassTime * 1.45 + swayPhase * 1.3) * 0.06 * swayAmt;
          #endif`);
    };
    grassMat.customProgramCacheKey = () => 'grass-sway';
    onAmbient((t) => { grassTime.value = t; });
  }
  const grass = new THREE.InstancedMesh(
    grassTuftGeometry(), grassMat, grassPts.length);
  grassPts.forEach(([x, y], i) => {
    const sc = 0.85 + rng() * 1.05;
    dummy.position.set(x * S, groundY(x, y) + 0.02, y * S);
    dummy.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI, (rng() - 0.5) * 0.16);
    dummy.scale.set(sc, sc * (0.85 + rng() * 0.65), sc);
    dummy.updateMatrix();
    grass.setMatrixAt(i, dummy.matrix);
    grass.setColorAt(i, hslColor(100 + rng() * 52, 0.6, 0.3 + rng() * 0.22));
  });
  scene.add(grass);
  // Flores con tallo, pétalos aplanados y centro amarillo.
  const flowerPts = scatter(high ? 520 : 120, notPath);
  const stems = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.016, 0.024, 0.42, 6),
    new THREE.MeshStandardMaterial({ color: 0x2e7a44, roughness: 0.95 }),
    flowerPts.length);
  const flowers = new THREE.InstancedMesh(
    deformGeometry(new THREE.SphereGeometry(0.13, 10, 7), 0.16, 3),
    new THREE.MeshStandardMaterial({ roughness: 0.65, emissive: 0x221111 }),
    flowerPts.length);
  const flowerCenters = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.055, 8, 6),
    new THREE.MeshStandardMaterial({
      color: 0xffd166, roughness: 0.7,
      emissive: 0xcc8800, emissiveIntensity: 0.35 }),
    flowerPts.length);
  flowerPts.forEach(([x, y], i) => {
    const gy = groundY(x, y);
    const sc = 0.8 + rng() * 0.85;
    const tilt = (rng() - 0.5) * 0.35;
    dummy.position.set(x * S, gy + 0.21 * sc, y * S);
    dummy.rotation.set(tilt, 0, (rng() - 0.5) * 0.35);
    dummy.scale.setScalar(sc);
    dummy.updateMatrix();
    stems.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x * S + tilt * 0.3, gy + 0.45 * sc, y * S);
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.set(sc, sc * 0.55, sc);
    dummy.updateMatrix();
    flowers.setMatrixAt(i, dummy.matrix);
    flowers.setColorAt(i, hslColor(rng() * 360, 0.8, 0.68));
    dummy.position.y += 0.045 * sc;
    dummy.scale.setScalar(sc);
    dummy.updateMatrix();
    flowerCenters.setMatrixAt(i, dummy.matrix);
  });
  scene.add(stems);
  scene.add(flowers);
  scene.add(flowerCenters);
  // Arbustos redondeados.
  const awayFromSecrets = (x, y) => (DATA.SECRETS || []).every((secret) =>
    Math.hypot(x - secret.x, y - secret.y) > 200);
  const bushPts = scatter(high ? 240 : 80, (x, y) =>
    notPath(x, y) && !Terrain.terraceAt(x, y) && awayFromSecrets(x, y));
  // Arbustos con volumen: dos masas deformadas solapadas por mata.
  const bushes = new THREE.InstancedMesh(
    deformGeometry(new THREE.IcosahedronGeometry(0.72, high ? 2 : 1), 0.17, 11),
    MAT.leaves(), bushPts.length * 2);
  bushPts.forEach(([x, y], i) => {
    const sc = 0.7 + rng() * 1.15;
    const gy = groundY(x, y);
    dummy.position.set(x * S, gy + 0.42 * sc, y * S);
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.set(sc, sc * 0.74, sc * (0.85 + rng() * 0.3));
    dummy.updateMatrix();
    bushes.setMatrixAt(i * 2, dummy.matrix);
    bushes.setColorAt(i * 2, hslColor(120 + rng() * 55, 0.52, 0.3 + rng() * 0.16));
    dummy.position.set(x * S + (rng() - 0.5) * 0.85 * sc,
      gy + 0.62 * sc, y * S + (rng() - 0.5) * 0.85 * sc);
    dummy.rotation.set(rng() * 0.6, rng() * Math.PI, 0);
    dummy.scale.setScalar(sc * 0.62);
    dummy.updateMatrix();
    bushes.setMatrixAt(i * 2 + 1, dummy.matrix);
    bushes.setColorAt(i * 2 + 1,
      hslColor(115 + rng() * 60, 0.55, 0.36 + rng() * 0.16));
  });
  bushes.castShadow = true;
  scene.add(bushes);
  // Rocas: cerca del borde, terrazas y laderas (sin colisión).
  const rockPts = scatter(high ? 290 : 100, (x, y) => {
    if (!notPath(x, y) || !awayFromSecrets(x, y)) return false;
    const nearEdge = Terrain.islandSDF(x, y) > -330;
    const nearTerrace = Terrain.TERRACES.some((t) =>
      Math.hypot(x - t.x, y - t.y) < t.r + 130);
    return nearEdge || nearTerrace || rng() < 0.22;
  });
  const rocks = new THREE.InstancedMesh(
    deformGeometry(new THREE.IcosahedronGeometry(0.62, 1), 0.24, 23),
    surfaceMaterial('rock', (g, w, h) => {
      const r2 = mulberry32(seedFrom('rock'));
      g.fillStyle = '#8d84a0'; g.fillRect(0, 0, w, h);
      blotches(g, w, h, r2, 30, ['#766c8c', '#a298b4', '#655a7c'],
        w * 0.05, w * 0.18, 0.5);
      speckle(g, w, h, r2, 900, ['#5d5272', '#c0b6d4'], 0.6, 2.4, 0.4);
      scratches(g, w, h, r2, 16, '#4c4262', 0.35);
    }, { roughness: 0.98, bump: 1.2 }), rockPts.length);
  rockPts.forEach(([x, y], i) => {
    const sc = 0.45 + rng() * 1.5;
    dummy.position.set(x * S, groundY(x, y) + 0.24 * sc, y * S);
    dummy.rotation.set(rng() * 3, rng() * 3, rng() * 3);
    dummy.scale.set(sc, sc * (0.65 + rng() * 0.5), sc);
    dummy.updateMatrix();
    rocks.setMatrixAt(i, dummy.matrix);
    rocks.setColorAt(i, hslColor(262, 0.12, 0.52 + rng() * 0.2));
  });
  rocks.castShadow = true;
  rocks.receiveShadow = true;
  scene.add(rocks);
  // Baldosas de piedra siguiendo los senderos curvos.
  const tiles = [];
  Terrain.PATHS.forEach((path) => {
    Terrain.pathSamples(path, 7).forEach((pt, i) => {
      if (i % 2 === 0 && Math.hypot(pt.x, pt.y) > 300) tiles.push(pt);
    });
  });
  const tileMesh = new THREE.InstancedMesh(
    roundedBoxGeometry(2.1, 0.1, 2.1, 0.24, 2),
    surfaceMaterial('stone-tile', GROUND_PAINTERS.stone,
      { roughness: 0.9, bump: 0.9 }), tiles.length);
  tiles.forEach((pt, i) => {
    dummy.position.set(pt.x * S, groundY(pt.x, pt.y) + 0.05, pt.y * S);
    dummy.rotation.set((rng() - 0.5) * 0.05,
      (i % 2) * Math.PI / 4 + i * 0.13 + (rng() - 0.5) * 0.22,
      (rng() - 0.5) * 0.05);
    dummy.scale.set(0.88 + rng() * 0.3, 1, 0.88 + rng() * 0.3);
    dummy.updateMatrix();
    tileMesh.setMatrixAt(i, dummy.matrix);
    tileMesh.setColorAt(i, hslColor(262, 0.14, 0.82 + rng() * 0.18));
  });
  tileMesh.receiveShadow = true;
  scene.add(tileMesh);
  // Bordes de piedras y matas entre losas siguiendo los senderos.
  const edgePts = [];
  Terrain.PATHS.forEach((path) => {
    const samples = Terrain.pathSamples(path, 7);
    samples.forEach((pt, i) => {
      if (i % 2 !== 0 || Math.hypot(pt.x, pt.y) < 300) return;
      const next = samples[Math.min(samples.length - 1, i + 1)];
      const dx = next.x - pt.x; const dy = next.y - pt.y;
      const len = Math.hypot(dx, dy) || 1;
      [-1, 1].forEach((side) => {
        if (rng() < 0.24) return;
        edgePts.push([
          pt.x + (-dy / len) * side * (52 + rng() * 16) + (rng() - 0.5) * 14,
          pt.y + (dx / len) * side * (52 + rng() * 16) + (rng() - 0.5) * 14
        ]);
      });
    });
  });
  const edgeStones = new THREE.InstancedMesh(
    deformGeometry(new THREE.IcosahedronGeometry(0.3, 1), 0.26, 31),
    surfaceMaterial('rock', (g, w, h) => {
      g.fillStyle = '#8d84a0'; g.fillRect(0, 0, w, h);
    }, { roughness: 0.98, bump: 1 }), edgePts.length);
  edgePts.forEach(([x, y], i) => {
    const sc = 0.55 + rng() * 1.05;
    dummy.position.set(x * S, groundY(x, y) + 0.1 * sc, y * S);
    dummy.rotation.set(rng() * 3, rng() * 3, rng() * 3);
    dummy.scale.set(sc, sc * 0.62, sc);
    dummy.updateMatrix();
    edgeStones.setMatrixAt(i, dummy.matrix);
    edgeStones.setColorAt(i, hslColor(262, 0.13, 0.5 + rng() * 0.24));
  });
  edgeStones.castShadow = true;
  edgeStones.receiveShadow = true;
  scene.add(edgeStones);
  // Mariposas sobre las flores: dos alas que baten en trayectorias
  // onduladas (pocas y baratas también en Baja).
  const butterflies = [];
  const butterflyCount = high ? 14 : 7;
  for (let i = 0; i < butterflyCount; i += 1) {
    const home = flowerPts[Math.floor(rng() * flowerPts.length)] || [0, 0];
    const group = new THREE.Group();
    const wingMat = new THREE.MeshBasicMaterial({
      color: hslColor(rng() * 360, 0.82, 0.68),
      side: THREE.DoubleSide, transparent: true, opacity: 0.92 });
    [-1, 1].forEach((side) => {
      const wing = new THREE.Mesh(new THREE.CircleGeometry(0.16, 10), wingMat);
      wing.rotation.x = -Math.PI / 2; // alas horizontales
      wing.scale.set(1.25, 0.78, 1);
      wing.position.x = side * 0.15;
      const pivot = new THREE.Group();
      pivot.add(wing);
      pivot.userData.side = side;
      group.add(pivot);
    });
    const body = ball(0.035, 0x2b1a52, 0, 0, 0);
    body.scale.set(0.8, 0.8, 2.6);
    group.add(body);
    group.userData = {
      x: home[0], y: home[1], phase: rng() * Math.PI * 2,
      radius: 55 + rng() * 95, speed: 0.16 + rng() * 0.14
    };
    scene.add(group);
    butterflies.push(group);
  }
  onAmbient((t) => {
    butterflies.forEach((bf) => {
      const u = bf.userData;
      const a = u.phase + t * u.speed;
      const x = u.x + Math.cos(a) * u.radius;
      const y = u.y + Math.sin(a * 1.37) * u.radius * 0.72;
      bf.position.set(x * S,
        groundY(x, y) + 1.15 + Math.sin(t * 2.3 + u.phase * 4) * 0.34, y * S);
      bf.rotation.y = -a + Math.PI / 2;
      const flap = 0.25 + Math.abs(Math.sin(t * 13 + u.phase * 7)) * 1.05;
      bf.children.forEach((pivot) => {
        if (pivot.userData.side) pivot.rotation.z = pivot.userData.side * flap;
      });
    });
  });
}

function buildTerraces() {
  Terrain.TERRACES.forEach((terrace) => {
    const zone = Logic.zoneDef(terrace.zoneId);
    const topY = groundY(terrace.x, terrace.y);
    const group = new THREE.Group();
    // Anillo de piedras en el borde superior y banderines.
    const rng = mulberry32(terrace.x * 3 + terrace.y);
    for (let i = 0; i < 18; i += 1) {
      const angle = i / 18 * Math.PI * 2;
      const rx = terrace.x + Math.cos(angle) * (terrace.r - 16);
      const ry = terrace.y + Math.sin(angle) * (terrace.r - 16);
      const rock = new THREE.Mesh(deformGeometry(new THREE.IcosahedronGeometry(0.5, 1), 0.24, terrace.x + i),
        MAT.woodDark());
      rock.material = surfaceMaterial('rock', (g, w, h) => {
        g.fillStyle = '#8d84a0'; g.fillRect(0, 0, w, h);
      }, { roughness: 0.98, bump: 1 });
      rock.position.set(rx * S, groundY(rx, ry) + 0.18, ry * S);
      rock.rotation.set(rng() * 3, rng() * 3, 0);
      rock.scale.setScalar(0.7 + rng() * 0.8);
      rock.castShadow = true;
      group.add(rock);
    }
    // Cofre de memes: base, tapa con bisagra, herrajes dorados y gema.
    const chest = new THREE.Group();
    chest.position.set(terrace.x * S, topY, terrace.y * S);
    chest.lookAt(0, topY, 0);
    const chestWood = surfaceMaterial('chest-wood', paintWood('#8a5a30', true),
      { roughness: 0.85, bump: 0.8 });
    const goldMat = surfaceMaterial('chest-gold',
      paintBrushedMetal('#e8b84b'), { roughness: 0.3, metalness: 0.9, bump: 0.15 });
    chest.add(rbox(1.7, 0.95, 1.15, 0x8a5a30, 0, 0.48, 0, { material: chestWood, radius: 0.14 }));
    addContactShadow(chest, 0, 0.04, 0, 1.25, 0.95, 0.55);
    const lid = new THREE.Group();
    lid.position.set(0, 0.95, -0.57);
    const lidMesh = rbox(1.78, 0.42, 1.22, 0x9c6a38, 0, 0.2, 0.57,
      { material: chestWood });
    lid.add(lidMesh);
    lid.add(box(1.84, 0.14, 0.2, 0xe8b84b, 0, 0.34, 1.08, { material: goldMat }));
    chest.add(lid);
    [-0.62, 0.62].forEach((x) => {
      chest.add(box(0.18, 1.0, 1.2, 0xe8b84b, x, 0.5, 0, { material: goldMat }));
    });
    chest.add(box(0.34, 0.44, 0.12, 0xe8b84b, 0, 0.78, 0.62, { material: goldMat }));
    const gem = ball(0.17, 0xff5fa2, 0, 0.8, 0.72,
      { emissive: 0xff2a7a, emissiveIntensity: 1.9 });
    chest.add(gem);
    group.add(chest);
    // Flecha flotante que señala el cofre desde lejos.
    const arrow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: signTexture(['⬆️ 🧰'], 'rgba(27,16,53,0.88)', '#ffd166'),
      transparent: true, depthWrite: false }));
    arrow.scale.set(3.4, 1.7, 1);
    arrow.position.set(terrace.x * S, topY + 3.1, terrace.y * S);
    group.add(arrow);
    // Cartel al pie, mirando hacia el hub: qué hay y qué falta.
    const toHub = Math.atan2(-terrace.y, -terrace.x);
    const signX = terrace.x + Math.cos(toHub) * (terrace.r + 62);
    const signY = terrace.y + Math.sin(toHub) * (terrace.r + 62);
    const sign = new THREE.Group();
    sign.add(cyl(0.09, 0.11, 3.2, 0x5a4632, -1.5, 1.6, 0, 10,
      { material: MAT.woodDark() }));
    sign.add(cyl(0.09, 0.11, 3.2, 0x5a4632, 1.5, 1.6, 0, 10,
      { material: MAT.woodDark() }));
    const signFace = new THREE.MeshStandardMaterial({
      map: signTexture(['⬆️ Terraza ' + zone.icon,
        '🧰 Cofre · necesitas saltar 👟'], '#2b1a52', '#ffd166', 6.4 / 2.5),
      roughness: 0.62, metalness: 0.08 });
    const board = new THREE.Mesh(roundedBoxGeometry(6.4, 2.5, 0.18, 0.09, 3),
      [MAT.woodDark(), MAT.woodDark(), MAT.woodDark(), MAT.woodDark(),
       signFace, MAT.woodDark()]);
    board.position.y = 3.5;
    board.castShadow = true;
    sign.add(board);
    sign.position.set(signX * S, groundY(signX, signY), signY * S);
    sign.lookAt(0, groundY(signX, signY), 0);
    group.add(sign);
    scene.add(group);
    terraceVisuals[terrace.zoneId] = { lid, gem, arrow, topY };
  });
  refreshTerraces();
}
function refreshTerraces() {
  Terrain.TERRACES.forEach((terrace) => {
    const visual = terraceVisuals[terrace.zoneId];
    if (!visual) return;
    const claimed = Boolean(state.terracesClaimed &&
      state.terracesClaimed[terrace.zoneId]);
    visual.lid.rotation.x = claimed ? -1.85 : 0;
    visual.gem.visible = !claimed;
    visual.arrow.visible = !claimed;
  });
}

// ---------- Rincones ocultos (mapa grande v0.10.0) ----------
// Claro tras el bosque (noroeste), cueva tras la cascada (suroeste)
// y mirador en mesa alta (noreste, solo saltando). No salen en el
// minimapa hasta descubrirlos; el marcador ✨ solo aparece tras el
// descubrimiento y mientras el cofre de la temporada siga cerrado.
let secretVisuals = {}; // id -> {lid, gem, marker}
function buildSecretChest(secret, topY) {
  const chest = new THREE.Group();
  chest.position.set(secret.x * S, topY, secret.y * S);
  chest.lookAt(0, topY, 0);
  const chestWood = surfaceMaterial('chest-wood', paintWood('#8a5a30', true),
    { roughness: 0.85, bump: 0.8 });
  const goldMat = surfaceMaterial('chest-gold',
    paintBrushedMetal('#e8b84b'), { roughness: 0.3, metalness: 0.9, bump: 0.15 });
  chest.add(rbox(1.9, 1.05, 1.3, 0x8a5a30, 0, 0.53, 0,
    { material: chestWood, radius: 0.15 }));
  addContactShadow(chest, 0, 0.04, 0, 1.4, 1.05, 0.55);
  const lid = new THREE.Group();
  lid.position.set(0, 1.05, -0.65);
  lid.add(rbox(1.98, 0.46, 1.38, 0x9c6a38, 0, 0.22, 0.65,
    { material: chestWood }));
  lid.add(box(2.04, 0.15, 0.22, 0xe8b84b, 0, 0.38, 1.22, { material: goldMat }));
  chest.add(lid);
  [-0.7, 0.7].forEach((x) => {
    chest.add(box(0.2, 1.1, 1.36, 0xe8b84b, x, 0.55, 0, { material: goldMat }));
  });
  chest.add(box(0.38, 0.48, 0.13, 0xe8b84b, 0, 0.86, 0.7, { material: goldMat }));
  const gem = ball(0.19, 0x7ee7ff, 0, 0.88, 0.82,
    { emissive: 0x22b8e8, emissiveIntensity: 2.0 });
  chest.add(gem);
  const marker = new THREE.Sprite(new THREE.SpriteMaterial({
    map: signTexture(['✨ 🧰'], 'rgba(27,16,53,0.88)', '#ffd166'),
    transparent: true, depthWrite: false }));
  marker.scale.set(3.2, 1.6, 1);
  marker.position.set(secret.x * S, topY + 3.4, secret.y * S);
  marker.visible = false;
  scene.add(marker);
  secretVisuals[secret.id] = { lid, gem, marker };
  return chest;
}
function buildBrokenSign(x, y, lines, tilt) {
  const sign = new THREE.Group();
  sign.add(cyl(0.08, 0.1, 2.4, 0x5a4632, 0, 1.2, 0, 10,
    { material: MAT.woodDark() }));
  const face = new THREE.MeshStandardMaterial({
    map: signTexture(lines, '#4a3620', '#ffe9b8', 3.6 / 1.5),
    roughness: 0.85 });
  const board = new THREE.Mesh(roundedBoxGeometry(3.6, 1.5, 0.14, 0.07, 2),
    [MAT.woodDark(), MAT.woodDark(), MAT.woodDark(), MAT.woodDark(),
     face, MAT.woodDark()]);
  board.position.y = 2.35;
  board.rotation.z = tilt || 0;
  board.castShadow = true;
  sign.add(board);
  sign.position.set(x * S, groundY(x, y), y * S);
  sign.lookAt(0, groundY(x, y), 0);
  scene.add(sign);
  return sign;
}
function buildSecrets() {
  const high = isHigh();
  (DATA.SECRETS || []).forEach((secret) => {
    const feature = Terrain.secretFeature(secret.id);
    const topY = groundY(secret.x, secret.y);
    const group = new THREE.Group();
    const rng = mulberry32(secret.x * 5 - secret.y * 3);
    group.add(buildSecretChest(secret, topY));
    if (secret.id === 'claro-bosque') {
      // Anillo denso de árboles con una abertura hacia el sureste
      // (por donde llega la hierba pisada) y círculo de piedras.
      const trees = high ? 18 : 13;
      for (let i = 0; i < trees; i += 1) {
        const angle = i / trees * Math.PI * 2;
        const open = Math.atan2(0.72, 0.72); // hueco SE
        let diff = Math.abs(angle - open) % (Math.PI * 2);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        if (diff < 0.34) continue;
        const rr = secret.r * (0.92 + rng() * 0.22);
        const tx = secret.x + Math.cos(angle) * rr;
        const ty = secret.y + Math.sin(angle) * rr;
        const scale = 1.15 + rng() * 0.8;
        const trunk = cyl(0.2, 0.42, 2.6, 0x6e4f30, tx * S,
          groundY(tx, ty) + 1.3 * scale, ty * S, 9,
          { material: MAT.bark() });
        trunk.scale.setScalar(scale);
        group.add(trunk);
        for (let b = 0; b < 3; b += 1) {
          const crown = new THREE.Mesh(
            deformGeometry(new THREE.IcosahedronGeometry(1.7, high ? 2 : 1),
              0.16, secret.x + i * 3 + b), MAT.leaves());
          crown.position.set(tx * S + (rng() - 0.5) * 1.6 * scale,
            groundY(tx, ty) + (3.6 + b * 0.55) * scale,
            ty * S + (rng() - 0.5) * 1.6 * scale);
          crown.scale.setScalar(scale * (1.05 - b * 0.18));
          crown.castShadow = true;
          group.add(crown);
        }
      }
      for (let i = 0; i < 12; i += 1) {
        const angle = i / 12 * Math.PI * 2;
        const sx = secret.x + Math.cos(angle) * 120;
        const sy = secret.y + Math.sin(angle) * 120;
        const stone = ball(0.42, 0x9a92b4, sx * S, groundY(sx, sy) + 0.22,
          sy * S, { roughness: 0.95 });
        stone.scale.set(1, 0.62, 1);
        group.add(stone);
      }
      buildBrokenSign(secret.x + 330, secret.y + 300,
        ['🌲 ¿…?', 'no hay nada'], 0.14);
    } else if (secret.id === 'cueva-cascada') {
      // Pared de rocas al oeste con cascada delante del cofre y poza.
      const rockMat = surfaceMaterial('rock', (g, w, h) => {
        g.fillStyle = '#8d84a0'; g.fillRect(0, 0, w, h);
      }, { roughness: 0.98, bump: 1 });
      for (let i = 0; i < (high ? 16 : 11); i += 1) {
        const angle = Math.PI * (0.62 + i / 15 * 0.85); // arco oeste
        const rr = secret.r * (0.78 + rng() * 0.2);
        const rx = secret.x + Math.cos(angle) * rr;
        const ry = secret.y + Math.sin(angle) * rr;
        const rock = new THREE.Mesh(
          deformGeometry(new THREE.IcosahedronGeometry(1.5, 1), 0.26,
            secret.y + i * 7), rockMat);
        const scale = 1.5 + rng() * 1.9;
        rock.position.set(rx * S, groundY(rx, ry) + scale * 0.75, ry * S);
        rock.rotation.set(rng() * 3, rng() * 3, rng() * 3);
        rock.scale.set(scale, scale * (1.15 + rng() * 0.7), scale);
        rock.castShadow = true;
        rock.receiveShadow = true;
        group.add(rock);
      }
      const fallTex = cachedTexture('waterfall', (g, w, h) => {
        const r2 = mulberry32(seedFrom('waterfall'));
        g.clearRect(0, 0, w, h);
        for (let i = 0; i < detailCount(w, 220); i += 1) {
          const x = r2() * w;
          g.strokeStyle = 'rgba(190,230,255,' + (0.25 + r2() * 0.6) + ')';
          g.lineWidth = 1 + r2() * 3;
          g.beginPath();
          g.moveTo(x, r2() * h * 0.3);
          g.lineTo(x + (r2() - 0.5) * 8, h * (0.55 + r2() * 0.45));
          g.stroke();
        }
      }, { repeat: true });
      const fall = new THREE.Mesh(new THREE.PlaneGeometry(7.5, 9.5),
        new THREE.MeshBasicMaterial({
          map: fallTex, transparent: true, opacity: 0.82,
          depthWrite: false, side: THREE.DoubleSide }));
      fall.position.set((secret.x - 150) * S, topY + 4.4, secret.y * S);
      fall.rotation.y = Math.PI / 2;
      fall.renderOrder = 3;
      group.add(fall);
      const pond = new THREE.Mesh(new THREE.CircleGeometry(6.4, 30),
        new THREE.MeshStandardMaterial({
          color: 0x3f8fd8, transparent: true, opacity: 0.82,
          roughness: 0.18, metalness: 0.1, envMapIntensity: 1.2,
          emissive: 0x143a6e, emissiveIntensity: 0.35 }));
      pond.rotation.x = -Math.PI / 2;
      pond.position.set((secret.x - 60) * S, topY + 0.09, secret.y * S);
      pond.receiveShadow = true;
      group.add(pond);
      onAmbient((t) => { fallTex.offset.y = -t * 0.55; });
      buildBrokenSign(secret.x + 360, secret.y - 260,
        ['💦 ¿agua?', 'por aquí no'], -0.12);
    } else if (secret.id === 'mirador-dorado') {
      // Mesa alta: piedras en el borde, telescopio y bandera.
      for (let i = 0; i < 16; i += 1) {
        const angle = i / 16 * Math.PI * 2;
        const rx = secret.x + Math.cos(angle) * (secret.r - 18);
        const ry = secret.y + Math.sin(angle) * (secret.r - 18);
        const stone = ball(0.5, 0xa89cc0, rx * S, groundY(rx, ry) + 0.2,
          ry * S, { roughness: 0.95 });
        stone.scale.set(1, 0.6, 1);
        group.add(stone);
      }
      const scope = new THREE.Group();
      scope.position.set((secret.x + 90) * S, topY, (secret.y - 70) * S);
      [-0.4, 0, 0.4].forEach((lx) => {
        const leg = cyl(0.05, 0.07, 1.9, 0x3c3c50, lx * 0.7, 0.85, 0, 8,
          { material: MAT.metalDark() });
        leg.rotation.z = lx * 0.8;
        scope.add(leg);
      });
      const tube = cyl(0.24, 0.32, 2.3, 0xe8b84b, 0, 1.95, 0, 16,
        { material: surfaceMaterial('chest-gold',
          paintBrushedMetal('#e8b84b'),
          { roughness: 0.3, metalness: 0.9, bump: 0.15 }) });
      tube.rotation.z = 1.05;
      scope.add(tube);
      scope.lookAt((secret.x + 900) * S, topY, (secret.y - 700) * S);
      group.add(scope);
      const pole = cyl(0.06, 0.08, 4.6, 0x5a4632,
        (secret.x - 110) * S, topY + 2.3, (secret.y + 60) * S, 10,
        { material: MAT.woodDark() });
      group.add(pole);
      const flag = box(1.9, 1.05, 0.07, 0xff5fa2,
        (secret.x - 110) * S + 1.0, topY + 4.05, (secret.y + 60) * S,
        { emissive: 0x8a1c4e, emissiveIntensity: 0.5 });
      group.add(flag);
      onAmbient((t) => {
        flag.rotation.y = Math.sin(t * 2.2) * 0.24;
        flag.scale.x = 1 + Math.sin(t * 3.1) * 0.05;
      });
      buildBrokenSign(secret.x - 40, secret.y + secret.r + 130,
        ['🌅 ↑ ¿?', 'salta si puedes'], 0.1);
    }
    scene.add(group);
  });
  refreshSecrets();
}
function refreshSecrets() {
  (DATA.SECRETS || []).forEach((secret) => {
    const visual = secretVisuals[secret.id];
    if (!visual) return;
    const claimed = Boolean(state.secretsClaimed &&
      state.secretsClaimed[secret.id]);
    visual.lid.rotation.x = claimed ? -1.85 : 0;
    visual.gem.visible = !claimed;
    visual.marker.visible = !claimed &&
      Logic.secretVisibleOnMinimap(state, secret.id);
  });
}

function buildTerrain() {
  buildIsland();
  const high = (builtQuality || effectiveQuality()) === 'high';
  DATA.ZONES.forEach((zone) => {
    const center = Terrain.zoneCenter(zone);
    // Suelo temático drapado sobre el lóbulo orgánico de la zona;
    // el tinte sigue el % limpio como antes.
    const lobeDims = Terrain.ZONE_LOBE;
    const groundMat = groundMaterial(zone.id,
      (lobeDims.halfW * 2 + 60) * S, (lobeDims.halfH * 2 + 60) * S,
      zone.id === 'foro' ? 11 : 9);
    groundMat.polygonOffset = true;
    groundMat.polygonOffsetFactor = -2;
    if (zone.id === 'parati') {
      groundMat.emissive = hslColor(zone.hue, 0.85, 0.5);
      groundMat.emissiveMap = groundMat.map;
      groundMat.emissiveIntensity = 0.22;
    }
    const lobe = Terrain.ZONE_LOBE;
    const ground = new THREE.Mesh(
      drapedGrid(center.x - lobe.halfW - 30, center.x + lobe.halfW + 30,
        center.y - lobe.halfH - 30, center.y + lobe.halfH + 30,
        high ? 27 : 38, 0.045,
        (x, y) => Terrain.zoneSDF(zone, x, y) <= 8),
      groundMat);
    ground.receiveShadow = true;
    scene.add(ground);
    // Marco metálico siguiendo el contorno del lóbulo.
    const frameTex = cachedTexture('frame-metal',
      paintBrushedMetal('#e8e4f4'), { repeat: true });
    // Borde pintado a ras de suelo (no una pared): en zonas
    // desbloqueadas es lo único que marca el límite.
    const frameMat = new THREE.MeshStandardMaterial({
      map: frameTex, bumpMap: bumpTexture(frameTex), bumpScale: 0.22,
      color: hslColor(zone.hue, 0.65, 0.55),
      emissive: hslColor(zone.hue, 0.7, 0.12),
      roughness: 0.78, metalness: 0.12, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1 });
    const contour = Terrain.contourPoints(
      (x, y) => Terrain.zoneSDF(zone, x, y), center.x, center.y, 110, 1100);
    const frame = new THREE.Mesh(
      contourRibbon(contour, center, -7, 7, 0.07, 0.07, 1.4, 1), frameMat);
    frame.receiveShadow = true;
    scene.add(frame);
    // Barrera translúcida siguiendo el lóbulo (solo si bloqueada).
    const barrier = new THREE.Group();
    const gridTex = cachedTexture('barrier-grid', (g, w, h) => {
      g.fillStyle = '#000000'; g.fillRect(0, 0, w, h);
      g.strokeStyle = '#ffffff';
      g.lineWidth = Math.max(2, w / 90);
      const cells = 6; const t = w / cells;
      for (let i = 0; i <= cells; i += 1) {
        g.beginPath(); g.moveTo(i * t, 0); g.lineTo(i * t, h); g.stroke();
        g.beginPath(); g.moveTo(0, i * t); g.lineTo(w, i * t); g.stroke();
      }
      g.fillStyle = '#ffffff';
      for (let r = 0; r < cells; r += 1) {
        for (let c = 0; c < cells; c += 1) {
          g.beginPath();
          g.arc(c * t + t / 2, r * t + t / 2, w * 0.012, 0, Math.PI * 2);
          g.fill();
        }
      }
    }, { repeat: true });
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x9a86e0, alphaMap: gridTex,
      transparent: true, opacity: 0.5,
      emissive: 0x4a34a8, emissiveIntensity: 0.55,
      roughness: 0.3, side: THREE.DoubleSide, depthWrite: false });
    const wall = new THREE.Mesh(
      contourRibbon(contour, center, 0, 0, -0.3, 4.6, 4.9, 1), wallMat);
    barrier.add(wall);
    const lockSign = new THREE.Sprite(new THREE.SpriteMaterial({
      map: signTexture(['🔒 ' + zone.name, 'Necesitas una 🔑 llave viral'],
        'rgba(27,16,53,0.92)', '#ffd166'),
      transparent: true, depthWrite: false }));
    lockSign.scale.set(13, 6.5, 1);
    lockSign.position.set(center.x * 0.82 * S,
      groundY(center.x * 0.82, center.y * 0.82) + 6.4, center.y * 0.82 * S);
    barrier.add(lockSign);
    // Solo las zonas bloqueadas tienen pared: la inicial ya viene
    // desbloqueada y no debe mostrarla ni al cargar.
    barrier.visible = !state.zones[zone.id].unlocked;
    scene.add(barrier);
    // Cartel con el nombre en la esquina cercana al hub, sobre el suelo.
    const signLX = zone.x + (zone.x < 0 ? zone.w - 130 : 130);
    const signLY = zone.y + (zone.y < 0 ? zone.h - 60 : 60);
    const sign = new THREE.Group();
    sign.add(cyl(0.09, 0.11, 3.4, 0x5a4632, -1.6, 1.7, 0, 10,
      { material: MAT.woodDark() }));
    sign.add(cyl(0.09, 0.11, 3.4, 0x5a4632, 1.6, 1.7, 0, 10,
      { material: MAT.woodDark() }));
    const signFace = new THREE.MeshStandardMaterial({
      map: signTexture([zone.icon + ' ' + zone.name], '#2b1a52', '#ffffff', 5.6 / 2.2),
      roughness: 0.62, metalness: 0.08 });
    const board = new THREE.Mesh(roundedBoxGeometry(5.6, 2.2, 0.18, 0.09, 3),
      [MAT.woodDark(), MAT.woodDark(), MAT.woodDark(), MAT.woodDark(),
       signFace, MAT.woodDark()]);
    board.position.y = 3.6;
    board.castShadow = true;
    sign.add(board);
    sign.position.set(signLX * S, groundY(signLX, signLY), signLY * S);
    sign.lookAt(0, groundY(signLX, signLY), 0);
    scene.add(sign);
    zoneVisuals[zone.id] = {
      ground, groundMat, barrier, frameMat,
      baseColor: hslColor(zone.hue, 0.5, 0.34)
    };
    buildZoneDecor(zone);
    buildZoneSetPiece(zone);
  });
  buildGroundDetail();
  buildTerraces();
  buildSecrets();
  buildFencesAndTrees();
}

// Pieza grande de atrezo por zona (v0.9.0), en el borde interior
// mirando al hub: formas redondeadas y detalle temático. Sin
// colisión nueva: está en el margen del lóbulo y no debe bloquear
// memes ni bots (como el resto de la decoración de zona).
function buildZoneSetPiece(zone) {
  const group = new THREE.Group();
  const accent = hslColor(zone.hue, 0.68, 0.56);
  const accentMat = surfaceMaterial('setpiece-' + zone.id,
    paintPlastic('#' + accent.getHexString()),
    { roughness: 0.42, bump: 0.3, clearcoat: 0.5 });
  const darkMat = MAT.metalDark();
  addContactShadow(group, 0, 0.04, 0, 3.4, 2.6, 0.5);
  if (zone.id === 'foro') {
    // Tienda de campaña: prisma triangular con puerta y piquetas.
    const tentMat = surfaceMaterial('tent-canvas', (g, w, h) => {
      paintFabric('#e8763a', '#fff1dd')(g, w, h);
      g.fillStyle = 'rgba(120,52,16,0.55)';
      for (let i = 0; i < 5; i += 1) g.fillRect(0, i * h / 5, w, h * 0.035);
    }, { roughness: 0.92, bump: 0.6 });
    const tentGeo = new THREE.CylinderGeometry(1.65, 1.65, 3.4, 3, 1);
    const tent = new THREE.Mesh(tentGeo, tentMat);
    tent.rotation.z = Math.PI / 2;
    tent.rotation.x = Math.PI / 6; // vértice del prisma hacia arriba
    tent.scale.set(1, 1, 0.82);
    tent.position.set(-1.7, 1.18, -0.7);
    tent.castShadow = true; tent.receiveShadow = true;
    group.add(tent);
    const door = new THREE.Mesh(new THREE.CircleGeometry(0.72, 3),
      mat(0x5a2c12, { roughness: 0.95, side: THREE.DoubleSide }));
    door.position.set(0.02, 0.78, -0.7);
    door.rotation.y = Math.PI / 2;
    door.rotation.z = Math.PI / 2;
    group.add(door);
    group.add(tubeBetween(new THREE.Vector3(0.05, 2.25, -0.7),
      new THREE.Vector3(0.75, 0.02, -1.75), 0.022, 0xfff1dd));
    group.add(tubeBetween(new THREE.Vector3(0.05, 2.25, -0.7),
      new THREE.Vector3(0.75, 0.02, 0.35), 0.022, 0xfff1dd));
    // Fogata con troncos, piedras, llamas animadas y brasas.
    const fire = new THREE.Group();
    fire.position.set(1.85, 0, 0.75);
    for (let i = 0; i < 9; i += 1) {
      const a = i / 9 * Math.PI * 2;
      const stone = new THREE.Mesh(
        deformGeometry(new THREE.IcosahedronGeometry(0.21, 1), 0.22, i * 3),
        mat(0x8d84a0, { roughness: 0.98 }));
      stone.position.set(Math.cos(a) * 0.78, 0.13, Math.sin(a) * 0.78);
      stone.scale.y = 0.65;
      stone.castShadow = true;
      fire.add(stone);
    }
    for (let i = 0; i < 5; i += 1) {
      const a = i / 5 * Math.PI * 2;
      fire.add(tubeBetween(
        new THREE.Vector3(Math.cos(a) * 0.55, 0.1, Math.sin(a) * 0.55),
        new THREE.Vector3(Math.cos(a) * 0.08, 0.34, Math.sin(a) * 0.08),
        0.085, 0x6e4526, { material: MAT.woodDark() }));
    }
    const flames = [];
    [[0.34, 0.95, 0xff7b00, 0.82], [0.24, 0.72, 0xffb020, 0.9],
     [0.15, 0.5, 0xffe9a8, 0.95]].forEach(([r, h, color, opacity], i) => {
      const flame = new THREE.Mesh(new THREE.ConeGeometry(r, h, 12),
        new THREE.MeshBasicMaterial({
          color, transparent: true, opacity, depthWrite: false }));
      flame.position.y = 0.32 + h / 2;
      flame.renderOrder = 3;
      fire.add(flame);
      flames.push(flame);
      void i;
    });
    const embers = [];
    for (let i = 0; i < (isHigh() ? 12 : 6); i += 1) {
      const ember = ball(0.032, 0xffb020, 0, 0.6, 0,
        { emissive: 0xff7b00, emissiveIntensity: 2.4 });
      ember.castShadow = false;
      fire.add(ember);
      embers.push({ mesh: ember, phase: i * 0.618 });
    }
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({
      map: canvasTexture(128, 128, (g, w, h) => {
        const grad = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
        grad.addColorStop(0, 'rgba(255,190,90,0.85)');
        grad.addColorStop(1, 'rgba(255,140,40,0)');
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
      }),
      transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending }));
    glow.scale.set(3.4, 3.4, 1);
    glow.position.y = 0.85;
    fire.add(glow);
    group.add(fire);
    onAmbient((t) => {
      flames.forEach((flame, i) => {
        const f = 1 + Math.sin(t * (7 + i * 2.3) + i * 2.1) * 0.16;
        flame.scale.set(2 - f > 0 ? 1 / Math.sqrt(f) : 1, f, 1 / Math.sqrt(f));
        flame.rotation.y = t * (1.4 + i * 0.5);
        flame.position.x = Math.sin(t * 5 + i) * 0.035;
      });
      glow.material.opacity = 0.62 + Math.sin(t * 9.3) * 0.14;
      embers.forEach(({ mesh, phase }) => {
        const cycle = (t * 0.32 + phase) % 1;
        mesh.position.set(Math.sin((phase + cycle) * 19) * 0.24 * cycle,
          0.55 + cycle * 1.7, Math.cos((phase + cycle) * 23) * 0.24 * cycle);
        mesh.scale.setScalar(1 - cycle * 0.7);
      });
    });
    // Troncos para sentarse y setas.
    [[0.65, 1.85, 0.5], [3.0, -0.25, 1.25]].forEach(([x, z, rot]) => {
      const log = cyl(0.3, 0.34, 2.1, 0x7a5c3e, x, 0.32, z, 14,
        { material: MAT.bark() });
      log.rotation.z = Math.PI / 2;
      log.rotation.y = rot;
      group.add(log);
    });
    for (let i = 0; i < 6; i += 1) {
      const mx = -3.1 + (i % 3) * 0.55;
      const mz = 1.25 + Math.floor(i / 3) * 0.6;
      group.add(cyl(0.07, 0.1, 0.34, 0xfff1dd, mx, 0.17, mz, 10));
      const cap = ball(0.24, i % 2 ? 0xe8382f : 0xff8c42, mx, 0.4, mz);
      cap.scale.y = 0.55;
      group.add(cap);
      group.add(ball(0.045, 0xffffff, mx + 0.08, 0.5, mz + 0.1));
    }
  } else if (zone.id === 'whatsapp') {
    // Salón del grupo: alfombra, sofá redondeado, lámpara y tazas.
    const rug = cyl(2.9, 2.9, 0.07, 0x1e7a4a, 0, 0.05, 0.4, 36, {
      material: surfaceMaterial('chat-rug', (g, w, h) => {
        paintFabric('#1e7a4a', '#bfe8ff')(g, w, h);
        g.strokeStyle = 'rgba(255,255,255,0.5)';
        g.lineWidth = Math.max(3, w * 0.02);
        g.beginPath(); g.arc(w / 2, h / 2, w * 0.36, 0, Math.PI * 2); g.stroke();
        g.beginPath(); g.arc(w / 2, h / 2, w * 0.24, 0, Math.PI * 2); g.stroke();
      }, { roughness: 0.96, bump: 0.6 }) });
    rug.scale.z = 0.72;
    group.add(rug);
    const sofaMat = surfaceMaterial('sofa-fabric',
      paintFabric('#2fbf71', '#d8ffe8'), { roughness: 0.94, bump: 0.7 });
    const cushionMat = surfaceMaterial('sofa-cushion',
      paintFabric('#25a35f', '#ffffff'), { roughness: 0.94, bump: 0.7 });
    group.add(rbox(4.3, 0.85, 1.65, 0x2fbf71, 0, 0.62, -0.55,
      { material: sofaMat, radius: 0.3 }));
    const back = rbox(4.3, 1.55, 0.55, 0x2fbf71, 0, 1.55, -1.28,
      { material: sofaMat, radius: 0.26 });
    back.rotation.x = -0.1;
    group.add(back);
    [-2.05, 2.05].forEach((x) => {
      const arm = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.34, 1.05, 6, 14), sofaMat);
      arm.position.set(x, 1.18, -0.55);
      arm.rotation.x = Math.PI / 2;
      arm.castShadow = true; arm.receiveShadow = true;
      group.add(arm);
    });
    [-1.05, 0, 1.05].forEach((x, i) => {
      const cushion = rbox(1.18, 0.34, 1.35, 0x25a35f, x, 1.12, -0.48,
        { material: cushionMat, radius: 0.16 });
      cushion.rotation.y = (i - 1) * 0.05;
      group.add(cushion);
      const pillow = rbox(0.72, 0.72, 0.24,
        [0xffd166, 0xff5fa2, 0x7ee7ff][i], x * 1.25, 1.62, -0.95,
        { radius: 0.18 });
      pillow.rotation.set(-0.22, (i - 1) * 0.24, (i - 1) * 0.14);
      group.add(pillow);
    });
    // Lámpara de pie con pantalla cálida.
    group.add(cyl(0.34, 0.42, 0.12, 0x3c3c50, -3.05, 0.08, -0.9, 18,
      { material: darkMat }));
    group.add(cyl(0.05, 0.05, 2.7, 0x3c3c50, -3.05, 1.45, -0.9, 10,
      { material: darkMat }));
    const shade = new THREE.Mesh(
      new THREE.CylinderGeometry(0.48, 0.68, 0.85, 20, 1, true),
      new THREE.MeshStandardMaterial({
        color: 0xffe0a0, emissive: 0xffb84d, emissiveIntensity: 0.95,
        roughness: 0.8, side: THREE.DoubleSide }));
    shade.position.set(-3.05, 2.95, -0.9);
    shade.castShadow = true;
    group.add(shade);
    group.add(ball(0.17, 0xfff3c4, -3.05, 2.82, -0.9,
      { emissive: 0xffc94d, emissiveIntensity: 2.2 }));
    // Mesita con tazas y móvil cargando.
    group.add(cyl(0.85, 0.85, 0.1, 0xa9743a, 1.15, 0.78, 1.15, 24,
      { material: MAT.woodLight() }));
    group.add(cyl(0.09, 0.13, 0.74, 0x7a5c3e, 1.15, 0.39, 1.15, 12,
      { material: MAT.woodDark() }));
    [[0.82, 1.0, 0xff5fa2], [1.42, 1.32, 0x7ee7ff]].forEach(([x, z, color]) => {
      group.add(cyl(0.14, 0.11, 0.24, color, x, 0.95, z, 16,
        { roughness: 0.35, clearcoat: 0.6 }));
      const handle = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.025, 8, 18),
        mat(color, { roughness: 0.4 }));
      handle.position.set(x + 0.16, 0.95, z);
      group.add(handle);
    });
    const phone = rbox(0.34, 0.06, 0.68, 0x1c1c26, 1.2, 0.87, 0.82,
      { radius: 0.03, roughness: 0.3, metalness: 0.5 });
    phone.rotation.y = 0.5;
    group.add(phone);
    // Planta en maceta.
    group.add(cyl(0.34, 0.26, 0.55, 0xc9612e, 3.0, 0.3, -1.0, 16));
    for (let i = 0; i < 7; i += 1) {
      const a = i / 7 * Math.PI * 2;
      const leaf = ball(0.3, 0x2e9e63,
        3.0 + Math.cos(a) * 0.3, 0.95 + (i % 3) * 0.22, -1.0 + Math.sin(a) * 0.3,
        { material: MAT.leaves() });
      leaf.scale.set(0.55, 1.25, 0.55);
      leaf.rotation.set(Math.sin(a) * 0.5, 0, Math.cos(a) * 0.5);
      group.add(leaf);
    }
  } else if (zone.id === 'parati') {
    // Anillo de neón pulsante, altavoces y focos con haces (Alta).
    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xff5fa2, emissive: 0xff2a7a, emissiveIntensity: 2.1,
      roughness: 0.3 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.85, 0.09, 14, 56),
      ringMat);
    ring.position.set(0, 2.55, -0.8);
    ring.castShadow = true;
    group.add(ring);
    const ringInner = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.045, 10, 48),
      new THREE.MeshStandardMaterial({
        color: 0x7ee7ff, emissive: 0x22b8e8, emissiveIntensity: 1.9,
        roughness: 0.3 }));
    ringInner.position.copy(ring.position);
    group.add(ringInner);
    [-1.15, 1.15].forEach((x) => {
      group.add(tubeBetween(new THREE.Vector3(x, 0, -0.8),
        new THREE.Vector3(x * 0.72, 1.25, -0.8), 0.055, 0x2c2c38,
        { material: darkMat }));
    });
    const heart = ball(0.42, 0xff5fa2, 0, 2.55, -0.72,
      { emissive: 0xff2a7a, emissiveIntensity: 1.5, roughness: 0.3 });
    heart.scale.set(1, 1.12, 0.55);
    group.add(heart);
    onAmbient((t) => {
      const pulse = 1 + Math.sin(t * 3.2) * 0.035;
      ring.scale.setScalar(pulse);
      ringInner.scale.setScalar(2 - pulse);
      ringMat.emissiveIntensity = 1.9 + Math.sin(t * 3.2) * 0.65;
      heart.scale.set(pulse, 1.12 * pulse, 0.55);
    });
    [-2.85, 2.85].forEach((x) => {
      const speaker = rbox(1.05, 2.15, 0.95, 0x23232f, x, 1.12, -0.45,
        { material: surfaceMaterial('speaker-body',
          paintMetalPaint('#23232f', '#ff5fa2'),
          { roughness: 0.42, metalness: 0.45, bump: 0.3 }), radius: 0.14 });
      group.add(speaker);
      [[0.62, 1.55], [0.4, 0.72]].forEach(([r, y]) => {
        const cone = cyl(r, r * 0.55, 0.16, 0x14141e, x, y, 0.08, 24,
          { roughness: 0.55 });
        cone.rotation.x = Math.PI / 2;
        group.add(cone);
        const rim = new THREE.Mesh(new THREE.TorusGeometry(r, 0.045, 10, 32),
          accentMat);
        rim.position.set(x, y, 0.15);
        group.add(rim);
        group.add(ball(r * 0.34, 0xffd166, x, y, 0.18,
          { emissive: 0xffaa00, emissiveIntensity: 0.7, roughness: 0.35 }));
      });
    });
    // Focos laterales; el haz translúcido solo en Alta.
    const beams = [];
    [-3.6, 3.6].forEach((x, i) => {
      group.add(cyl(0.05, 0.07, 2.5, 0x2c2c38, x, 1.25, 1.15, 10,
        { material: darkMat }));
      const head = cyl(0.3, 0.38, 0.55, 0x2c2c38, x, 2.72, 1.15, 18,
        { material: darkMat });
      head.rotation.x = 1.05;
      head.rotation.z = x > 0 ? 0.5 : -0.5;
      group.add(head);
      group.add(ball(0.2, i ? 0x7ee7ff : 0xff5fa2, x * 0.96, 2.62, 0.88,
        { emissive: i ? 0x22b8e8 : 0xff2a7a, emissiveIntensity: 2.2 }));
      if (isHigh()) {
        const beam = new THREE.Mesh(
          new THREE.ConeGeometry(1.45, 5.6, 24, 1, true),
          new THREE.MeshBasicMaterial({
            color: i ? 0x7ee7ff : 0xff5fa2, transparent: true, opacity: 0.13,
            blending: THREE.AdditiveBlending, depthWrite: false,
            side: THREE.DoubleSide }));
        beam.position.set(x * 0.55, 1.55, 0.35);
        beam.rotation.z = x > 0 ? -0.72 : 0.72;
        beam.rotation.x = -0.28;
        beam.renderOrder = 4;
        group.add(beam);
        beams.push(beam);
      }
    });
    if (beams.length) {
      onAmbient((t) => {
        beams.forEach((beam, i) => {
          beam.material.opacity = 0.1 + Math.abs(Math.sin(t * 2.1 + i * 2.4)) * 0.09;
          beam.rotation.y = Math.sin(t * 0.9 + i * 3.1) * 0.22;
        });
      });
    }
    // Tiras de luz en el suelo.
    [-1.6, 0, 1.6].forEach((x, i) => {
      group.add(box(0.14, 0.06, 3.4, [0xff5fa2, 0x7ee7ff, 0xffd166][i],
        x, 0.06, 1.15, {
          emissive: [0xff2a7a, 0x22b8e8, 0xffaa00][i],
          emissiveIntensity: 1.7, sharp: true }));
    });
  } else if (zone.id === 'nocturno') {
    // Luna creciente gigante con estrella colgando y cama de memes.
    const moonMat = new THREE.MeshStandardMaterial({
      color: 0xffe9a8, emissive: 0xcc9420, emissiveIntensity: 0.85,
      roughness: 0.5 });
    const moon = new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.52, 14, 40, 4.1),
      moonMat);
    moon.position.set(-0.6, 2.9, -0.6);
    moon.rotation.z = 2.25;
    moon.castShadow = true;
    group.add(moon);
    group.add(tubeBetween(new THREE.Vector3(0.9, 4.5, -0.6),
      new THREE.Vector3(0.9, 3.1, -0.6), 0.025, 0xfff1dd));
    const star = ball(0.34, 0xffd166, 0.9, 2.85, -0.6,
      { emissive: 0xcc8800, emissiveIntensity: 1.8 });
    star.scale.set(1, 1, 0.45);
    group.add(star);
    const bedMat = surfaceMaterial('night-bed',
      paintFabric('#3a4a8a', '#ffe9a8'), { roughness: 0.94, bump: 0.7 });
    group.add(rbox(3.4, 0.55, 1.9, 0x3a4a8a, 0.4, 0.42, 0.9,
      { material: bedMat, radius: 0.16 }));
    group.add(rbox(1.0, 0.34, 1.3, 0xfff6dd, -0.95, 0.82, 0.9,
      { radius: 0.14 }));
    group.add(rbox(0.22, 1.5, 1.9, 0x5a4632, -1.45, 0.85, 0.9,
      { material: MAT.woodDark(), radius: 0.08 }));
    const lamp = ball(0.3, 0xffe9a8, 2.35, 1.55, 0.4,
      { emissive: 0xffc94d, emissiveIntensity: 2.0 });
    group.add(lamp);
    group.add(cyl(0.06, 0.09, 1.35, 0x2c2c38, 2.35, 0.68, 0.4, 10,
      { material: darkMat }));
    onAmbient((t) => {
      moonMat.emissiveIntensity = 0.75 + Math.sin(t * 1.3) * 0.18;
      star.position.y = 2.85 + Math.sin(t * 1.7) * 0.09;
    });
  } else {
    // Estudio de directo: paneles acústicos, silla gaming, micrófono
    // con brazo, focos y cartel ON AIR.
    const panelColors = [0x3a2a6e, 0x4a34a8, 0x2c1c58, 0x5a3a9e];
    for (let row = 0; row < 3; row += 1) {
      for (let col = 0; col < 6; col += 1) {
        const panel = rbox(0.78, 0.78, 0.14,
          panelColors[(row + col) % panelColors.length],
          -2.15 + col * 0.86, 1.05 + row * 0.86, -1.55,
          { radius: 0.07, roughness: 0.96 });
        panel.rotation.z = (row + col) % 2 ? 0.035 : -0.035;
        group.add(panel);
      }
    }
    const onAir = new THREE.Mesh(roundedBoxGeometry(2.5, 0.72, 0.16, 0.08, 3),
      [darkMat, darkMat, darkMat, darkMat,
       new THREE.MeshStandardMaterial({
         map: signTexture(['🔴 ON AIR'], '#2b0a12', '#ff6b7a', 2.5 / 0.72),
         emissive: 0xff2233, emissiveIntensity: 0.85, roughness: 0.4 }),
       darkMat]);
    onAir.position.set(0, 3.95, -1.45);
    onAir.castShadow = true;
    group.add(onAir);
    onAmbient((t) => {
      onAir.material[4].emissiveIntensity =
        0.75 + (Math.sin(t * 4.2) > 0.55 ? 0.75 : 0);
    });
    // Silla gaming simplificada.
    const chairMat = surfaceMaterial('gaming-chair',
      paintFabric('#23232f', '#ff4757'), { roughness: 0.72, bump: 0.45 });
    const chairAccent = surfaceMaterial('gaming-chair-accent',
      paintFabric('#ff4757', '#ffffff'), { roughness: 0.72, bump: 0.45 });
    group.add(cyl(0.07, 0.07, 0.72, 0x9aa3b2, -0.55, 0.48, 0.15, 12,
      { material: MAT.metalLight() }));
    for (let i = 0; i < 5; i += 1) {
      const a = i / 5 * Math.PI * 2;
      group.add(tubeBetween(new THREE.Vector3(-0.55, 0.16, 0.15),
        new THREE.Vector3(-0.55 + Math.cos(a) * 0.62, 0.1,
          0.15 + Math.sin(a) * 0.62), 0.045, 0x2c2c38, { material: darkMat }));
      group.add(ball(0.09, 0x14141e,
        -0.55 + Math.cos(a) * 0.66, 0.09, 0.15 + Math.sin(a) * 0.66));
    }
    group.add(rbox(1.25, 0.3, 1.2, 0x23232f, -0.55, 0.98, 0.15,
      { material: chairMat, radius: 0.14 }));
    const chairBack = rbox(1.2, 1.95, 0.32, 0x23232f, -0.55, 2.05, -0.42,
      { material: chairMat, radius: 0.16 });
    chairBack.rotation.x = -0.12;
    group.add(chairBack);
    [-0.32, 0.32].forEach((off) => {
      const stripe = rbox(0.24, 1.7, 0.1, 0xff4757, -0.55 + off, 2.05, -0.22,
        { material: chairAccent, radius: 0.05 });
      stripe.rotation.x = -0.12;
      group.add(stripe);
    });
    group.add(rbox(0.72, 0.42, 0.3, 0xff4757, -0.55, 3.12, -0.55,
      { material: chairAccent, radius: 0.14 }));
    [-1.32, 0.22].forEach((x) => {
      group.add(cyl(0.05, 0.05, 0.62, 0x2c2c38, x, 1.28, 0.1, 10,
        { material: darkMat }));
      group.add(rbox(0.24, 0.12, 0.85, 0x23232f, x, 1.64, 0.15,
        { material: chairMat, radius: 0.06 }));
    });
    // Escritorio con monitor, teclado y micrófono con brazo.
    group.add(rbox(3.1, 0.16, 1.15, 0x3a2a4e, 1.15, 1.28, -0.55,
      { radius: 0.06, roughness: 0.6 }));
    [-0.25, 2.55].forEach((x) => {
      group.add(box(0.14, 1.22, 0.95, 0x2c2c38, x, 0.62, -0.55,
        { material: darkMat }));
    });
    const monitor = rbox(1.85, 1.12, 0.1, 0x14141e, 1.15, 2.15, -0.82,
      { radius: 0.05, roughness: 0.35, metalness: 0.4 });
    group.add(monitor);
    const chatScreen = new THREE.Mesh(new THREE.PlaneGeometry(1.68, 0.96),
      surfaceMaterial('stream-chat', (g, w, h) => {
        g.fillStyle = '#17102e'; g.fillRect(0, 0, w, h);
        const r2 = mulberry32(seedFrom('stream-chat'));
        const colors = ['#ff5fa2', '#7ee7ff', '#ffd166', '#7ee787', '#cdbffb'];
        for (let i = 0; i < 9; i += 1) {
          g.fillStyle = colors[i % colors.length];
          g.beginPath();
          g.roundRect(w * 0.06, h * (0.07 + i * 0.1), w * 0.2, h * 0.055, h * 0.025);
          g.fill();
          g.fillStyle = 'rgba(255,255,255,0.88)';
          g.beginPath();
          g.roundRect(w * 0.3, h * (0.07 + i * 0.1),
            w * (0.34 + r2() * 0.3), h * 0.055, h * 0.025);
          g.fill();
        }
        g.font = Math.round(w * 0.16) + 'px system-ui, "Segoe UI Emoji", sans-serif';
        g.textAlign = 'right';
        g.fillText('😂', w * 0.96, h * 0.3);
      }, { aspect: 0.58, roughness: 0.25, bump: 0,
           emissive: 0xffffff, emissiveIntensity: 0.75, emissiveMap: true }));
    chatScreen.position.set(1.15, 2.15, -0.76);
    group.add(chatScreen);
    group.add(cyl(0.06, 0.08, 0.5, 0x2c2c38, 1.15, 1.55, -0.82, 10,
      { material: darkMat }));
    const keyboard = rbox(1.35, 0.09, 0.48, 0x23232f, 1.0, 1.4, -0.18,
      { radius: 0.04, roughness: 0.5 });
    keyboard.rotation.y = -0.08;
    group.add(keyboard);
    for (let i = 0; i < 8; i += 1) {
      group.add(box(0.11, 0.035, 0.09,
        [0xff5fa2, 0x7ee7ff, 0xffd166, 0x7ee787][i % 4],
        0.48 + i * 0.15, 1.47, -0.18,
        { emissive: 0x333333, emissiveIntensity: 0.4, sharp: true }));
    }
    group.add(tubeBetween(new THREE.Vector3(2.45, 1.35, -0.75),
      new THREE.Vector3(2.45, 2.75, -0.75), 0.045, 0x2c2c38,
      { material: darkMat }));
    group.add(tubeBetween(new THREE.Vector3(2.45, 2.75, -0.75),
      new THREE.Vector3(1.55, 2.45, -0.25), 0.045, 0x2c2c38,
      { material: darkMat }));
    group.add(ball(0.1, 0x9aa3b2, 2.45, 2.75, -0.75,
      { material: MAT.metalLight() }));
    const mic = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.34, 6, 14),
      surfaceMaterial('mic-body', paintMetalPaint('#2c2c38', '#ff4757'),
        { roughness: 0.45, metalness: 0.55, bump: 0.5 }));
    mic.position.set(1.42, 2.32, -0.18);
    mic.rotation.z = 0.65;
    mic.castShadow = true;
    group.add(mic);
    const popFilter = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.03, 10, 28),
      darkMat);
    popFilter.position.set(1.12, 2.22, -0.05);
    popFilter.rotation.y = 0.65;
    group.add(popFilter);
    // Focos de estudio a los lados (haz solo en Alta).
    const beams = [];
    [-3.35, 3.35].forEach((x) => {
      group.add(cyl(0.05, 0.07, 2.9, 0x2c2c38, x, 1.45, 0.85, 10,
        { material: darkMat }));
      const head = rbox(0.78, 0.95, 0.34, 0x23232f, x, 3.15, 0.85,
        { material: darkMat, radius: 0.1 });
      head.rotation.y = x > 0 ? -0.45 : 0.45;
      head.rotation.x = 0.28;
      group.add(head);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.78),
        new THREE.MeshBasicMaterial({ color: 0xfff3d8 }));
      face.position.set(x * 0.965, 3.12, 1.04);
      face.rotation.y = x > 0 ? -0.45 : 0.45;
      face.rotation.x = 0.28;
      group.add(face);
      if (isHigh()) {
        const beam = new THREE.Mesh(
          new THREE.ConeGeometry(1.7, 5.2, 24, 1, true),
          new THREE.MeshBasicMaterial({
            color: 0xffe9b8, transparent: true, opacity: 0.09,
            blending: THREE.AdditiveBlending, depthWrite: false,
            side: THREE.DoubleSide }));
        beam.position.set(x * 0.58, 1.8, 0.45);
        beam.rotation.z = x > 0 ? -0.78 : 0.78;
        beam.rotation.x = -0.2;
        beam.renderOrder = 4;
        group.add(beam);
        beams.push(beam);
      }
    });
    if (beams.length) {
      onAmbient((t) => {
        beams.forEach((beam, i) => {
          beam.material.opacity = 0.075 + Math.sin(t * 1.6 + i * 2.8) * 0.025;
        });
      });
    }
  }
  const px = zone.x + (zone.x < 0 ? zone.w - 55 : 55);
  const py = zone.y + zone.h / 2;
  group.position.copy(to3(px, py, groundY(px, py)));
  group.lookAt(0, groundY(px, py), 0);
  scene.add(group);
}

function buildZoneDecor(zone) {
  const rng = mulberry32(zone.seed * 7 + 5);
  const group = new THREE.Group();
  const accent = hslColor(zone.hue, 0.65, 0.55);
  const n = (builtQuality || effectiveQuality()) === 'low' ? 14 : 26;
  for (let i = 0; i < n; i += 1) {
    // Decoración sobre todo en los bordes para no estorbar la recogida.
    const edge = rng();
    const px = zone.x + (edge < 0.5 ? rng() * zone.w
      : (rng() < 0.5 ? 30 + rng() * 60 : zone.w - 90 + rng() * 60));
    const py = zone.y + (edge < 0.5
      ? (rng() < 0.5 ? 30 + rng() * 60 : zone.h - 90 + rng() * 60)
      : rng() * zone.h);
    const prop = new THREE.Group();
    if (zone.id === 'foro') {
      // Tablón de anuncios de corcho con papeles escritos y chinchetas.
      prop.add(cyl(0.08, 0.1, 2.2, 0x5a4632, 0, 1.1, 0, 10,
        { material: MAT.woodDark() }));
      const cork = surfaceMaterial('corkboard', (g, w, h) => {
        const r2 = mulberry32(seedFrom('cork'));
        g.fillStyle = '#b8895a'; g.fillRect(0, 0, w, h);
        speckle(g, w, h, r2, 2400, ['#9c7040', '#d0a06a', '#8a5f34', '#e0b47e'],
          1, 3.4, 0.65);
        g.strokeStyle = '#6e4f30';
        g.lineWidth = w * 0.045;
        g.strokeRect(w * 0.022, h * 0.022, w * 0.956, h * 0.956);
      }, { roughness: 0.96, bump: 1.1 });
      prop.add(box(1.7, 1.15, 0.12, 0x8a6a42, 0, 2.0, 0, { material: cork }));
      const paper = (key, bg, ink) => surfaceMaterial(key, (g, w, h) => {
        const r2 = mulberry32(seedFrom(key));
        g.fillStyle = bg; g.fillRect(0, 0, w, h);
        g.fillStyle = ink;
        g.font = '800 ' + Math.round(w * 0.16) + 'px system-ui, sans-serif';
        g.textAlign = 'center';
        g.fillText('😂', w / 2, h * 0.24);
        g.globalAlpha = 0.75;
        for (let i = 0; i < 6; i += 1) {
          g.fillRect(w * 0.14, h * (0.38 + i * 0.09),
            w * (0.72 - r2() * 0.3), h * 0.032);
        }
        g.globalAlpha = 1;
        g.fillStyle = '#e8382f';
        g.beginPath(); g.arc(w / 2, h * 0.07, w * 0.045, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.beginPath(); g.arc(w / 2 - w * 0.015, h * 0.055, w * 0.016, 0, Math.PI * 2); g.fill();
      }, { roughness: 0.92, bump: 0.2 });
      const note1 = box(0.5, 0.65, 0.04, 0xfff6dd, -0.4, 2.05, 0.1,
        { material: paper('note-cream', '#fff6dd', '#7a5c3e') });
      note1.rotation.z = -0.06;
      prop.add(note1);
      const note2 = box(0.5, 0.65, 0.04, 0xd8ecff, 0.42, 1.95, 0.1,
        { material: paper('note-blue', '#d8ecff', '#3a5a8a') });
      note2.rotation.z = 0.08;
      prop.add(note2);
    } else if (zone.id === 'whatsapp') {
      // Burbuja de chat verde brillante con texto y ticks.
      const bubbleMat = surfaceMaterial('chat-bubble', (g, w, h) => {
        const grad = g.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, '#4ade80');
        grad.addColorStop(1, '#22a85e');
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(255,255,255,0.92)';
        [0.3, 0.46, 0.62].forEach((fy, i) => {
          g.beginPath();
          g.roundRect(w * 0.16, h * fy, w * (0.62 - i * 0.14), h * 0.075, h * 0.04);
          g.fill();
        });
        g.strokeStyle = '#bfe8ff';
        g.lineWidth = Math.max(3, w * 0.014);
        g.lineCap = 'round';
        [[0.72, 0.8], [0.8, 0.8]].forEach(([fx, fy]) => {
          g.beginPath();
          g.moveTo(w * fx, h * fy);
          g.lineTo(w * (fx + 0.045), h * (fy + 0.05));
          g.lineTo(w * (fx + 0.12), h * (fy - 0.07));
          g.stroke();
        });
      }, { roughness: 0.32, bump: 0.2, clearcoat: 0.7 });
      const bubble = ball(0.85, 0x2fbf71, 0, 1.5, 0, { material: bubbleMat });
      bubble.scale.set(1.25, 0.85, 0.55);
      prop.add(bubble);
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.7, 12),
        surfaceMaterial('chat-tail', paintPlastic('#2fbf71'),
          { roughness: 0.35, clearcoat: 0.6 }));
      tail.position.set(-0.7, 0.85, 0);
      tail.rotation.z = 0.7;
      tail.castShadow = true;
      prop.add(tail);
      prop.add(cyl(0.07, 0.09, 0.9, 0x3c5a44, 0, 0.45, 0, 10,
        { material: MAT.metalDark() }));
    } else if (zone.id === 'parati') {
      // Móvil gigante con feed de vídeos en pantalla.
      prop.add(box(1.15, 2.3, 0.16, 0x1c1c26, 0, 1.5, 0,
        { material: surfaceMaterial('phone-body',
          paintMetalPaint('#23232f', '#ff5fa2'),
          { roughness: 0.38, metalness: 0.6, bump: 0.3 }) }));
      const feed = surfaceMaterial('phone-feed', (g, w, h) => {
        const r2 = mulberry32(seedFrom('feed'));
        const grad = g.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, '#3a1450');
        grad.addColorStop(0.55, '#a02a6e');
        grad.addColorStop(1, '#ff7b54');
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
        g.font = Math.round(w * 0.42) + 'px system-ui, "Segoe UI Emoji", sans-serif';
        g.textAlign = 'center';
        g.fillText('😂', w * 0.46, h * 0.44);
        g.fillStyle = 'rgba(255,255,255,0.92)';
        g.beginPath();
        g.roundRect(w * 0.08, h * 0.78, w * 0.56, h * 0.045, h * 0.02); g.fill();
        g.beginPath();
        g.roundRect(w * 0.08, h * 0.845, w * 0.4, h * 0.045, h * 0.02); g.fill();
        g.font = Math.round(w * 0.13) + 'px system-ui, "Segoe UI Emoji", sans-serif';
        ['❤️', '💬', '↗️'].forEach((icon, i) => {
          g.fillText(icon, w * 0.88, h * (0.56 + i * 0.14));
        });
        g.fillStyle = 'rgba(255,255,255,0.85)';
        g.fillRect(w * 0.08, h * 0.035, w * 0.3, h * 0.02);
        g.fillRect(w * 0.78, h * 0.035, w * 0.14, h * 0.02);
        speckle(g, w, h, r2, 120, ['#ffffff'], 0.6, 2, 0.5);
      }, { aspect: 2, roughness: 0.25, bump: 0,
           emissive: 0xffffff, emissiveIntensity: 0.85, emissiveMap: true });
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 1.9), feed);
      screen.position.set(0, 1.5, 0.1);
      prop.add(screen);
      prop.add(cyl(0.07, 0.09, 0.5, 0x333344, 0, 0.25, 0, 10,
        { material: MAT.metalDark() }));
    } else if (zone.id === 'nocturno') {
      // Farolillo-luna sobre poste con estrella.
      prop.add(cyl(0.07, 0.09, 2.3, 0x2c2c38, 0, 1.15, 0, 10,
        { material: MAT.metalDark() }));
      const lantern = ball(0.52, 0xffe9a8, 0, 2.65, 0,
        { emissive: 0xcc9420, emissiveIntensity: 1.5 });
      lantern.scale.set(1, 1, 0.55);
      prop.add(lantern);
      const cut = ball(0.44, 0x2b3a6e, 0.3, 2.82, 0.12);
      cut.scale.set(1, 1, 0.4);
      prop.add(cut);
      prop.add(ball(0.13, 0xffd166, 0.62, 2.05, 0,
        { emissive: 0xcc8800, emissiveIntensity: 1.8 }));
    } else {
      // Foco/cámara de directo sobre trípode con lente y piloto REC.
      [-0.42, 0, 0.42].forEach((lx) => {
        const leg = cyl(0.045, 0.045, 2.5, 0x2c2c38, lx * 0.55, 1.15, 0, 8,
          { material: MAT.metalDark() });
        leg.rotation.z = lx * 0.55;
        prop.add(leg);
      });
      prop.add(box(0.85, 0.6, 0.9, 0x22222e, 0, 2.6, 0,
        { material: surfaceMaterial('camera-body',
          paintMetalPaint('#2c2c3a', '#ff4757'),
          { roughness: 0.42, metalness: 0.55, bump: 0.3 }) }));
      const lensMat = surfaceMaterial('camera-lens', (g, w, h) => {
        const grad = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
        grad.addColorStop(0, '#bfe8ff');
        grad.addColorStop(0.35, '#2a4a8a');
        grad.addColorStop(0.7, '#101828');
        grad.addColorStop(1, '#05080f');
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(255,255,255,0.9)';
        g.beginPath();
        g.ellipse(w * 0.36, h * 0.3, w * 0.09, h * 0.05, -0.6, 0, Math.PI * 2);
        g.fill();
      }, { roughness: 0.12, metalness: 0.4, bump: 0, clearcoat: 1,
           emissive: 0x224466, emissiveIntensity: 0.7, emissiveMap: true });
      const lens = cyl(0.22, 0.27, 0.38, 0xff4757, 0, 2.6, 0.6, 18,
        { material: MAT.metalDark() });
      lens.rotation.x = Math.PI / 2;
      prop.add(lens);
      const glass = new THREE.Mesh(new THREE.CircleGeometry(0.2, 20), lensMat);
      glass.position.set(0, 2.6, 0.8);
      prop.add(glass);
      const lamp = ball(0.16, 0xffe9a8, 0.55, 3.05, 0,
        { emissive: 0xffc94d, emissiveIntensity: 1.6 });
      prop.add(lamp);
      prop.add(ball(0.07, 0xff2233, -0.3, 2.98, 0.3,
        { emissive: 0xff2233, emissiveIntensity: 2.2 }));
    }
    addContactShadow(prop, 0, 0.04, 0, 1.15, 0.95, 0.42);
    prop.position.copy(to3(px, py, groundY(px, py)));
    prop.rotation.y = rng() * Math.PI * 2;
    const scale = 0.85 + rng() * 0.5;
    prop.scale.setScalar(scale);
    group.add(prop);
  }
  scene.add(group);
}

function buildFencesAndTrees() {
  // Valla de madera siguiendo el contorno orgánico de la isla.
  const contour = Terrain.contourPoints(
    (x, y) => Terrain.islandSDF(x, y) + 30, 0, 0, 196, 3400);
  const fenceRng = mulberry32(60606);
  const postMesh = new THREE.InstancedMesh(
    roundedBoxGeometry(0.3, 2.4, 0.3, 0.1, 2), MAT.woodDark(), contour.length);
  const postCapMesh = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.21, 10, 8), MAT.woodLight(), contour.length);
  contour.forEach((pt, i) => {
    const heightScale = 0.94 + fenceRng() * 0.14;
    dummy.position.set(pt.x * S, groundY(pt.x, pt.y) + 1.15 * heightScale,
      pt.y * S);
    dummy.rotation.set((fenceRng() - 0.5) * 0.045, -pt.angle,
      (fenceRng() - 0.5) * 0.045);
    dummy.scale.set(1, heightScale, 1);
    dummy.updateMatrix();
    postMesh.setMatrixAt(i, dummy.matrix);
    postMesh.setColorAt(i, hslColor(28, 0.32, 0.78 + fenceRng() * 0.3));
    dummy.position.y = groundY(pt.x, pt.y) + 2.38 * heightScale;
    dummy.scale.set(1, 0.72, 1);
    dummy.updateMatrix();
    postCapMesh.setMatrixAt(i, dummy.matrix);
  });
  postMesh.castShadow = true;
  postCapMesh.castShadow = true;
  scene.add(postMesh);
  scene.add(postCapMesh);
  // Una sola banda de tabla a lo largo del travesaño (antes salían
  // 4 tablillas apiladas en 16 cm, repetidas 6 veces).
  const railTex = repeatTexture(
    cachedTexture('wood-rail', paintWood('#96754e', false), { repeat: true }),
    2, 0.25, 0, 0.375);
  const railMat = new THREE.MeshStandardMaterial({
    map: railTex, bumpMap: bumpTexture(railTex), bumpScale: 0.25,
    roughness: 0.9 });
  const railMesh = new THREE.InstancedMesh(
    roundedBoxGeometry(1, 1, 1, 0.32, 2), railMat, contour.length * 2);
  const from = new THREE.Vector3();
  const to = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const xAxis = new THREE.Vector3(1, 0, 0);
  contour.forEach((pt, i) => {
    const next = contour[(i + 1) % contour.length];
    [0.85, 1.75].forEach((h, level) => {
      from.set(pt.x * S, groundY(pt.x, pt.y) + h, pt.y * S);
      to.set(next.x * S, groundY(next.x, next.y) + h, next.y * S);
      dir.copy(to).sub(from);
      dummy.position.copy(from).add(to).multiplyScalar(0.5);
      dummy.quaternion.setFromUnitVectors(xAxis, dir.clone().normalize());
      dummy.scale.set(dir.length(), 0.16, 0.18);
      dummy.updateMatrix();
      railMesh.setMatrixAt(i * 2 + level, dummy.matrix);
    });
  });
  dummy.quaternion.identity();
  dummy.scale.setScalar(1);
  scene.add(railMesh);
  // Árboles low-poly instanciados sobre el relieve: bosque en la
  // colina del Foro y salpicados por pasillos y bordes.
  const rng = mulberry32(424242);
  const trees = [];
  let guard = 7000;
  while (trees.length < 155 && guard > 0) {
    guard -= 1;
    const inForo = trees.length < 42;
    const x = inForo ? -1520 + rng() * 1120
      : -2520 + rng() * 5300;
    const y = inForo ? -1140 + rng() * 800
      : -1920 + rng() * 3840;
    if (!Terrain.insideIsland(x, y, 70)) continue;
    if (Math.hypot(x, y) < 400) continue;
    if (Terrain.pathDistance(x, y) < 105) continue;
    if (Terrain.terraceAt(x, y)) continue;
    // El centro de cada rincón oculto queda despejado para su cofre
    // (el bosque denso del claro lo pone buildSecrets en anillo).
    if ((DATA.SECRETS || []).some((secret) =>
      Math.hypot(x - secret.x, y - secret.y) < 210)) continue;
    const zone = Terrain.zoneAt(x, y);
    if (zone && zone.id !== 'foro' && rng() < 0.82) continue;
    if (zone && zone.id === 'foro' && rng() < 0.35) continue;
    trees.push([x, y, 0.8 + rng() * 0.95]);
  }
  // Troncos cónicos con raíces, ramas instanciadas y copas de tres
  // masas deformadas (ya no conos de pino iguales).
  const trunkMesh = new THREE.InstancedMesh(
    deformGeometry(new THREE.CylinderGeometry(0.17, 0.42, 2.3, 10, 3), 0.05, 7),
    MAT.bark(), trees.length);
  const branchMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.05, 0.11, 1.5, 8), MAT.bark(),
    trees.length * 2);
  const crownMesh = new THREE.InstancedMesh(
    deformGeometry(new THREE.IcosahedronGeometry(1.55, isHigh() ? 2 : 1), 0.16, 13),
    tiledMaterial('leaves-crown', paintLeaves, 4, 2,
      { textureKey: 'leaves', roughness: 0.95, bump: 1.1 }), trees.length * 3);
  const branchFrom = new THREE.Vector3();
  const branchTo = new THREE.Vector3();
  trees.forEach(([x, y, scale], i) => {
    const gy = groundY(x, y);
    const lean = (rng() - 0.5) * 0.07;
    dummy.rotation.set(lean, rng() * Math.PI, (rng() - 0.5) * 0.07);
    dummy.scale.set(scale, scale * (0.95 + rng() * 0.35), scale);
    dummy.position.set(x * S, gy + 1.12 * dummy.scale.y, y * S);
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(i, dummy.matrix);
    trunkMesh.setColorAt(i, hslColor(26, 0.3, 0.82 + rng() * 0.3));
    for (let b = 0; b < 2; b += 1) {
      const a = rng() * Math.PI * 2;
      branchFrom.set(x * S, gy + (1.75 + rng() * 0.5) * scale, y * S);
      branchTo.set(x * S + Math.cos(a) * 1.05 * scale,
        gy + (2.75 + rng() * 0.7) * scale,
        y * S + Math.sin(a) * 1.05 * scale);
      const dir = branchTo.clone().sub(branchFrom);
      dummy.position.copy(branchFrom).add(branchTo).multiplyScalar(0.5);
      dummy.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0), dir.clone().normalize());
      dummy.scale.set(scale, dir.length() / 1.5, scale);
      dummy.updateMatrix();
      branchMesh.setMatrixAt(i * 2 + b, dummy.matrix);
    }
    dummy.quaternion.identity();
    const crownBase = gy + 3.55 * scale;
    const blobs = [
      [0, 0.55, 0, 1.12], [-0.95, -0.05, 0.3, 0.78], [0.9, 0.02, -0.35, 0.84]
    ];
    blobs.forEach(([ox, oy, oz, os], b) => {
      dummy.position.set(x * S + ox * scale, crownBase + oy * scale,
        y * S + oz * scale);
      dummy.rotation.set(rng() * 0.7, rng() * Math.PI, rng() * 0.7);
      dummy.scale.set(scale * os * (0.9 + rng() * 0.25),
        scale * os * (0.82 + rng() * 0.3), scale * os * (0.9 + rng() * 0.25));
      dummy.updateMatrix();
      crownMesh.setMatrixAt(i * 3 + b, dummy.matrix);
      crownMesh.setColorAt(i * 3 + b,
        hslColor(118 + rng() * 62, 0.55, 0.3 + rng() * 0.18));
    });
  });
  dummy.quaternion.identity();
  dummy.scale.setScalar(1);
  trunkMesh.castShadow = true;
  branchMesh.castShadow = true;
  crownMesh.castShadow = true;
  scene.add(trunkMesh);
  scene.add(branchMesh);
  scene.add(crownMesh);
}

function buildHub() {
  const hub = new THREE.Group();
  // Plaza de losas de piedra con borde metálico.
  const stoneTop = tiledMaterial('plaza-top', GROUND_PAINTERS.stone, 7, 7,
    { textureKey: 'ground-stone', scale: 2, roughness: 0.88, bump: 0.75 });
  const stoneSide = tiledMaterial('plaza-side', GROUND_PAINTERS.stone, 24, 0.5,
    { textureKey: 'ground-stone', scale: 2, roughness: 0.92, bump: 0.75,
      offsetXY: [0, 0.25] });
  const platform = cyl(DATA.HUB.radius * S, DATA.HUB.radius * S + 0.6, 0.5,
    0x4a33a0, 0, 0.25, 0, 40, { material: [stoneSide, stoneTop, stoneSide] });
  hub.add(platform);
  const foundationSide = tiledMaterial('foundation-side',
    GROUND_PAINTERS.stone, 26, 1,
    { textureKey: 'ground-stone', scale: 2, roughness: 0.95, bump: 0.9 });
  const foundation = cyl(DATA.HUB.radius * S + 0.7, DATA.HUB.radius * S + 1.6,
    1.6, 0x6b5a8c, 0, -0.55, 0, 40,
    { material: [foundationSide, stoneTop, foundationSide] });
  hub.add(foundation);
  // Edificio de La Redacción: ladrillo visto con estuco.
  const building = new THREE.Group();
  // Ladrillo a escala real por cara: repeticiones enteras para que
  // no se corte un ladrillo en las esquinas (antes 2,4×1,3 en todas
  // las caras: ladrillos de 1,15 m y distinta escala en los lados).
  const brickFront = tiledMaterial('brick-front', paintBrick, 6, 3,
    { textureKey: 'brick', scale: 2, roughness: 0.92, bump: 1 });
  const brickSide = tiledMaterial('brick-side', paintBrick, 4, 3,
    { textureKey: 'brick', scale: 2, roughness: 0.92, bump: 1 });
  const stuccoMat = surfaceMaterial('stucco', (g, w, h) => {
    const rng = mulberry32(seedFrom('stucco'));
    g.fillStyle = '#f0e4d0'; g.fillRect(0, 0, w, h);
    speckle(g, w, h, rng, 3200, ['#e0d0b4', '#fff4e0', '#d0bc98'], 0.6, 2.4, 0.45);
    blotches(g, w, h, rng, 26, ['#e4d4b8', '#d8c4a4'], w * 0.05, w * 0.17, 0.3);
    detailLayers(g, w, h, rng, '#f0e4d0', { grain: 600, grime: true, macroAlpha: 0.12 });
  }, { roughness: 0.95, bump: 0.7 });
  const walls = new THREE.Mesh(roundedBoxGeometry(11, 5.6, 8, 0.3, 4),
    [brickSide, brickSide, stuccoMat, stuccoMat, brickFront, brickFront]);
  walls.position.y = 3.3;
  walls.castShadow = true; walls.receiveShadow = true;
  building.add(walls);
  // Zócalo y cornisa de piedra.
  const zocaloFront = tiledMaterial('zocalo-front', GROUND_PAINTERS.stone,
    7, 1, { textureKey: 'ground-stone', scale: 2, roughness: 0.9, bump: 0.8 });
  const zocaloSide = tiledMaterial('zocalo-side', GROUND_PAINTERS.stone,
    5, 1, { textureKey: 'ground-stone', scale: 2, roughness: 0.9, bump: 0.8 });
  building.add(rbox(11.4, 0.7, 8.4, 0x8a7aa8, 0, 0.85, 0,
    { material: [zocaloSide, zocaloSide, zocaloFront, zocaloFront,
      zocaloFront, zocaloFront] }));
  // (la textura 'stucco' ya existe: el pintor no se vuelve a llamar)
  const corniceFront = tiledMaterial('cornice-front', null, 10, 1,
    { textureKey: 'stucco', roughness: 0.95, bump: 0.7 });
  const corniceSide = tiledMaterial('cornice-side', null, 7, 1,
    { textureKey: 'stucco', roughness: 0.95, bump: 0.7 });
  building.add(rbox(11.5, 0.45, 8.5, 0xf0e4d0, 0, 6.25, 0,
    { material: [corniceSide, corniceSide, corniceFront, corniceFront,
      corniceFront, corniceFront] }));
  // Tejado a dos aguas con UV planas por faldón: las tejas corren
  // pendiente abajo, alineadas en cumbrera y aleros, a escala real
  // (teja ≈ 0,39 m). Antes era un cono-pirámide con repeat 6×2:
  // 1,5 repeticiones por cara, tejas convergentes en el ápice y
  // estiradas por la escala z.
  const roofTex = repeatTexture(
    cachedTexture('roof-tiles', paintRoofTiles, { scale: 2, repeat: true }), 4, 2);
  const roofMat = new THREE.MeshStandardMaterial({
    map: roofTex, bumpMap: bumpTexture(roofTex), bumpScale: 0.75,
    roughnessMap: roughnessTexture(roofTex), envMapIntensity: 0.5,
    roughness: 0.9, side: THREE.DoubleSide });
  const ridgeY = 9.35; const eaveY = 6.45;
  const roofHalfW = 6.15; const roofHalfD = 4.6;
  const roofGeo = new THREE.BufferGeometry();
  roofGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
    -roofHalfW, ridgeY, 0, roofHalfW, ridgeY, 0,
    roofHalfW, eaveY, roofHalfD, -roofHalfW, eaveY, roofHalfD,
    roofHalfW, ridgeY, 0, -roofHalfW, ridgeY, 0,
    -roofHalfW, eaveY, -roofHalfD, roofHalfW, eaveY, -roofHalfD
  ]), 3));
  roofGeo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([
    0, 1, 1, 1, 1, 0, 0, 0,
    0, 1, 1, 1, 1, 0, 0, 0
  ]), 2));
  roofGeo.setIndex([0, 3, 2, 0, 2, 1, 4, 7, 6, 4, 6, 5]);
  roofGeo.computeVertexNormals();
  const roof = new THREE.Mesh(roofGeo, roofMat);
  roof.castShadow = true; roof.receiveShadow = true;
  building.add(roof);
  // Hastiales de ladrillo cerrando los extremos bajo cada faldón.
  const gableMat = tiledMaterial('brick-gable', paintBrick, 5, 1.2,
    { textureKey: 'brick', scale: 2, roughness: 0.92, bump: 1,
      side: THREE.DoubleSide });
  [-5.5, 5.5].forEach((gx) => {
    const gableGeo = new THREE.BufferGeometry();
    gableGeo.setAttribute('position', new THREE.BufferAttribute(
      new Float32Array([gx, eaveY, -roofHalfD, gx, eaveY, roofHalfD,
        gx, ridgeY, 0]), 3));
    gableGeo.setAttribute('uv', new THREE.BufferAttribute(
      new Float32Array([0, 0, 1, 0, 0.5, 1]), 2));
    gableGeo.setIndex(gx > 0 ? [0, 1, 2] : [0, 2, 1]);
    gableGeo.computeVertexNormals();
    const gable = new THREE.Mesh(gableGeo, gableMat);
    gable.castShadow = true; gable.receiveShadow = true;
    building.add(gable);
  });
  // Cumbrera de teja curva sobre la arista.
  const ridgeCap = cyl(0.17, 0.17, roofHalfW * 2 + 0.1, 0xc9612e, 0, ridgeY + 0.03, 0, 12,
    { material: surfaceMaterial('ridge-cap', paintPlastic('#c9612e'),
      { roughness: 0.8, bump: 0.4 }) });
  ridgeCap.rotation.z = Math.PI / 2;
  building.add(ridgeCap);
  if ((builtQuality || effectiveQuality()) === 'high') {
    // Tejas de cumbrera segmentadas con volumen (solo Alta).
    const capMat = surfaceMaterial('ridge-tiles', paintRoofTiles,
      { textureKey: 'roof-tiles', scale: 2, roughness: 0.85, bump: 0.6 });
    for (let i = 0; i < 20; i += 1) {
      const seg = cyl(0.21, 0.21, 0.56, 0xc9612e,
        -roofHalfW + 0.35 + i * (roofHalfW * 2 - 0.7) / 19,
        ridgeY + 0.05, 0, 10, { material: capMat });
      seg.rotation.z = Math.PI / 2;
      building.add(seg);
    }
  }
  // AO falsa: sombra de contacto en la base y franja bajo aleros.
  const aoTex = canvasTexture(256, 256, (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, w * 0.18, w / 2, h / 2, w * 0.5);
    grad.addColorStop(0, 'rgba(24,14,44,0.5)');
    grad.addColorStop(0.75, 'rgba(24,14,44,0.28)');
    grad.addColorStop(1, 'rgba(24,14,44,0)');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
  });
  const aoDisc = new THREE.Mesh(new THREE.PlaneGeometry(15.5, 12),
    new THREE.MeshBasicMaterial({ map: aoTex, transparent: true,
      depthWrite: false }));
  aoDisc.rotation.x = -Math.PI / 2;
  aoDisc.position.y = 0.54;
  aoDisc.renderOrder = 1;
  building.add(aoDisc);
  [-4.32, 4.32].forEach((z) => {
    const eaveShade = new THREE.Mesh(new THREE.PlaneGeometry(11.6, 0.85),
      new THREE.MeshBasicMaterial({ color: 0x241448, transparent: true,
        opacity: 0.22, depthWrite: false }));
    eaveShade.position.set(0, 6.05, z);
    if (z < 0) eaveShade.rotation.y = Math.PI;
    eaveShade.renderOrder = 1;
    building.add(eaveShade);
  });
  const signFace = new THREE.MeshStandardMaterial({
    map: signTexture(['📰 La Redacción'], '#ffb020', '#2b1a00', 9.6 / 2.1),
    roughness: 0.55, metalness: 0.1,
    emissive: 0xcc7a00, emissiveIntensity: 0.18 });
  const signBoard = new THREE.Mesh(roundedBoxGeometry(9.6, 2.1, 0.25, 0.12, 3),
    [MAT.woodDark(), MAT.woodDark(), MAT.woodDark(), MAT.woodDark(),
     signFace, MAT.woodDark()]);
  signBoard.position.set(0, 6.75, 4.72);
  signBoard.castShadow = true;
  building.add(signBoard);
  // Puerta de madera con marco, mirilla y pomo (cara sur, hacia el spawn).
  building.add(rbox(2.7, 3.9, 0.24, 0xf0e4d0, 0, 2.45, 4.02,
    { material: tiledMaterial('stucco-doorframe', null, 1, 1.5,
      { textureKey: 'stucco', roughness: 0.95, bump: 0.7 }) }));
  const doorMat = surfaceMaterial('door-wood', (g, w, h) => {
    paintWood('#6e4526', true)(g, w, h);
    g.strokeStyle = 'rgba(40,22,8,0.8)';
    g.lineWidth = Math.max(3, w * 0.02);
    g.strokeRect(w * 0.14, h * 0.08, w * 0.72, h * 0.36);
    g.strokeRect(w * 0.14, h * 0.56, w * 0.72, h * 0.36);
    g.strokeStyle = 'rgba(255,220,170,0.35)';
    g.lineWidth = Math.max(1.5, w * 0.008);
    g.strokeRect(w * 0.17, h * 0.11, w * 0.66, h * 0.3);
    g.strokeRect(w * 0.17, h * 0.59, w * 0.66, h * 0.3);
  }, { aspect: 1.6, roughness: 0.82, bump: 0.8 });
  building.add(rbox(2.2, 3.4, 0.2, 0x5a3a1a, 0, 2.2, 4.12,
    { material: doorMat }));
  building.add(ball(0.11, 0xd8b25a, 0.82, 2.15, 4.28,
    { material: surfaceMaterial('brass', paintBrushedMetal('#d8b25a'),
      { roughness: 0.3, metalness: 0.9, bump: 0.1 }) }));
  // Ventanas con marco, parteluces y cristal que refleja el cielo.
  const glassMat = surfaceMaterial('window-glass', (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#d8f2ff');
    grad.addColorStop(0.45, '#8fc8e8');
    grad.addColorStop(0.72, '#c9a8e8');
    grad.addColorStop(1, '#ffd9a0');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(255,255,255,0.55)';
    g.beginPath();
    g.moveTo(w * 0.08, h);
    g.lineTo(w * 0.42, 0);
    g.lineTo(w * 0.62, 0);
    g.lineTo(w * 0.3, h);
    g.closePath(); g.fill();
    g.fillStyle = 'rgba(255,255,255,0.3)';
    g.beginPath();
    g.moveTo(w * 0.52, h);
    g.lineTo(w * 0.8, 0);
    g.lineTo(w * 0.92, 0);
    g.lineTo(w * 0.66, h);
    g.closePath(); g.fill();
    // Silueta cálida del interior (lámpara y estantería de memes).
    g.fillStyle = 'rgba(90,52,20,0.35)';
    g.fillRect(w * 0.06, h * 0.72, w * 0.88, h * 0.05);
    g.fillRect(w * 0.12, h * 0.56, w * 0.1, h * 0.16);
    g.fillRect(w * 0.26, h * 0.52, w * 0.09, h * 0.2);
    g.fillRect(w * 0.72, h * 0.58, w * 0.12, h * 0.14);
    // Cortina, marco interior y reflejo de nubes.
    g.fillStyle = 'rgba(255,244,224,0.5)';
    g.fillRect(0, 0, w * 0.14, h);
    g.fillRect(w * 0.86, 0, w * 0.14, h);
    g.fillStyle = 'rgba(255,255,255,0.35)';
    const crng = mulberry32(seedFrom('glass-clouds'));
    blotches(g, w, h, crng, 12, ['#ffffff'], w * 0.06, w * 0.16, 0.35);
  }, { roughness: 0.1, metalness: 0.35, bump: 0, clearcoat: 1,
       emissive: 0x9fd0e8, emissiveIntensity: 0.45, emissiveMap: true });
  [-3.6, 3.6].forEach((x) => {
    building.add(rbox(2.6, 2.3, 0.22, 0xf0e4d0, x, 3.6, 4.02,
      { material: stuccoMat }));
    const win = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.9), glassMat);
    win.position.set(x, 3.6, 4.15);
    building.add(win);
    building.add(box(0.1, 1.9, 0.06, 0xf0e4d0, x, 3.6, 4.18,
      { material: stuccoMat }));
    building.add(box(2.2, 0.1, 0.06, 0xf0e4d0, x, 3.6, 4.18,
      { material: stuccoMat }));
    // Jardinera con flores bajo la ventana.
    building.add(rbox(2.4, 0.34, 0.5, 0x7a5c3e, x, 2.28, 4.25,
      { material: MAT.woodDark() }));
    const flowerRng = mulberry32(seedFrom('flowers' + x));
    for (let i = 0; i < 7; i += 1) {
      const fx = x - 0.95 + i * 0.32;
      building.add(ball(0.17, 0x2e9e63, fx, 2.52, 4.25,
        { material: MAT.leaves() }));
      building.add(ball(0.09,
        [0xff5fa2, 0xffd166, 0xff7b54][Math.floor(flowerRng() * 3)],
        fx + (flowerRng() - 0.5) * 0.12, 2.66, 4.38));
    }
  });
  // Porche sobre la puerta: marquesina inclinada, postes redondos
  // (con colisión pequeña, están en el paso) y escalón de piedra.
  const porchRoof = rbox(5.4, 0.18, 2.15, 0xc9612e, 0, 4.92, 4.98, {
    material: surfaceMaterial('porch-roof', paintRoofTiles,
      { textureKey: 'roof-tiles', scale: 2, roughness: 0.88, bump: 0.6 }),
    radius: 0.08 });
  porchRoof.rotation.x = 0.16;
  building.add(porchRoof);
  [-2.35, 2.35].forEach((x) => {
    building.add(cyl(0.11, 0.14, 4.25, 0x7a5c3e, x, 2.62, 5.72, 12,
      { material: MAT.woodDark() }));
    building.add(ball(0.17, 0xa9743a, x, 4.78, 5.72,
      { material: MAT.woodLight() }));
    building.add(cyl(0.24, 0.3, 0.24, 0x8a7aa8, x, 0.58, 5.72, 14,
      { material: zocaloFront }));
    // Poste en coordenadas lógicas: x en metros, z local 5,72 menos
    // el desplazamiento del edificio (-2,5) = 3,22 m al sur.
    hubColliders.push({ x: x / S, y: 3.22 / S, r: 5 });
  });
  building.add(rbox(3.1, 0.24, 1.05, 0x9a8ab8, 0, 0.6, 4.72,
    { material: zocaloFront, radius: 0.1 }));
  // Farol cálido junto a la puerta (única luz puntual del juego).
  building.add(tubeBetween(new THREE.Vector3(1.85, 3.85, 4.1),
    new THREE.Vector3(1.85, 3.85, 4.62), 0.04, 0x2c2c38,
    { material: MAT.metalDark() }));
  building.add(cyl(0.03, 0.03, 0.34, 0x2c2c38, 1.85, 3.68, 4.62, 8,
    { material: MAT.metalDark() }));
  const doorLamp = ball(0.21, 0xffe9a8, 1.85, 3.38, 4.62,
    { emissive: 0xffc94d, emissiveIntensity: 2.3, roughness: 0.25 });
  building.add(doorLamp);
  const lampCap = new THREE.Mesh(new THREE.ConeGeometry(0.34, 0.26, 14),
    MAT.metalDark());
  lampCap.position.set(1.85, 3.66, 4.62);
  lampCap.castShadow = true;
  building.add(lampCap);
  const doorLight = new THREE.PointLight(0xffc27a, 16, 14, 2);
  doorLight.position.set(1.85, 3.35, 5.1);
  building.add(doorLight);
  onAmbient((t) => {
    doorLight.intensity = 15 + Math.sin(t * 7.3) * 1.1 + Math.sin(t * 17.7) * 0.5;
    glassMat.emissiveIntensity = 0.42 + Math.sin(t * 0.8) * 0.1;
  });
  // Canalón en ambos aleros y bajantes en las esquinas traseras.
  [-4.68, 4.68].forEach((z) => {
    const gutter = cyl(0.13, 0.13, 12.35, 0x6b5a8c, 0, 6.38, z, 12,
      { material: MAT.metalDark() });
    gutter.rotation.z = Math.PI / 2;
    building.add(gutter);
  });
  [-5.72, 5.72].forEach((x) => {
    building.add(cyl(0.085, 0.085, 5.7, 0x6b5a8c, x, 3.45, -4.55, 10,
      { material: MAT.metalDark() }));
    const elbow = new THREE.Mesh(
      new THREE.TorusGeometry(0.24, 0.085, 10, 14, Math.PI / 2),
      MAT.metalDark());
    elbow.position.set(x, 6.3, -4.55);
    elbow.rotation.y = Math.PI / 2;
    building.add(elbow);
    building.add(cyl(0.13, 0.16, 0.3, 0x6b5a8c, x, 0.62, -4.55, 10,
      { material: MAT.metalDark() }));
  });
  // Chimenea de ladrillo con sombrerete y humo suave animado.
  building.add(rbox(0.95, 2.5, 0.95, 0xb85a42, -3.7, 8.85, -0.9,
    { material: brickSide, radius: 0.1 }));
  building.add(rbox(1.25, 0.22, 1.25, 0xf0e4d0, -3.7, 10.18, -0.9,
    { material: stuccoMat, radius: 0.08 }));
  building.add(cyl(0.3, 0.36, 0.55, 0xc9612e, -3.7, 10.55, -0.9, 14));
  const smokeTex = canvasTexture(128, 128, (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    grad.addColorStop(0, 'rgba(245,240,255,0.75)');
    grad.addColorStop(0.55, 'rgba(230,222,248,0.34)');
    grad.addColorStop(1, 'rgba(230,222,248,0)');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
  });
  const smokePuffs = [];
  for (let i = 0; i < (isHigh() ? 11 : 7); i += 1) {
    const puff = new THREE.Sprite(new THREE.SpriteMaterial({
      map: smokeTex, transparent: true, opacity: 0.4, depthWrite: false }));
    building.add(puff);
    smokePuffs.push({ sprite: puff, phase: i / (isHigh() ? 11 : 7) });
  }
  onAmbient((t) => {
    smokePuffs.forEach(({ sprite, phase }) => {
      const cycle = (t * 0.09 + phase) % 1;
      sprite.position.set(
        -3.7 + cycle * cycle * 2.6 + Math.sin(t * 0.9 + phase * 9) * 0.22,
        10.95 + cycle * 3.6,
        -0.9 + cycle * 0.8);
      const sc = 0.75 + cycle * 2.5;
      sprite.scale.set(sc, sc * 0.82, 1);
      sprite.material.opacity = Math.sin(cycle * Math.PI) * 0.42;
      sprite.material.rotation = phase * 6 + t * 0.08;
    });
  });
  // Enredadera trepando por la esquina sureste.
  const ivyRng = mulberry32(8181);
  building.add(tubeBetween(new THREE.Vector3(5.42, 0.55, 4.18),
    new THREE.Vector3(5.58, 5.9, 3.4), 0.045, 0x3d5a2c,
    { material: MAT.bark() }));
  const ivyCount = isHigh() ? 34 : 18;
  for (let i = 0; i < ivyCount; i += 1) {
    const f = i / ivyCount;
    const leaf = ball(0.24 + ivyRng() * 0.2,
      hslColor(118 + ivyRng() * 45, 0.55, 0.3 + ivyRng() * 0.16).getHex(),
      5.45 + (ivyRng() - 0.5) * 0.75 - f * 0.35,
      0.85 + f * 5.1 + (ivyRng() - 0.5) * 0.4,
      4.16 - f * 0.75 + (ivyRng() - 0.5) * 0.5,
      { material: MAT.leaves() });
    leaf.scale.set(0.75, 0.9, 0.45);
    leaf.rotation.y = ivyRng() * Math.PI;
    building.add(leaf);
  }
  // Macetas con flores flanqueando la puerta.
  [-1.95, 1.95].forEach((x, side) => {
    building.add(cyl(0.42, 0.3, 0.62, 0xc9612e, x, 0.82, 4.75, 16));
    building.add(cyl(0.47, 0.47, 0.14, 0xb85a42, x, 1.16, 4.75, 16));
    for (let i = 0; i < 6; i += 1) {
      const a = i / 6 * Math.PI * 2 + side;
      const bushBall = ball(0.27, 0x2e9e63,
        x + Math.cos(a) * 0.24, 1.42 + (i % 2) * 0.16, 4.75 + Math.sin(a) * 0.24,
        { material: MAT.leaves() });
      bushBall.scale.y = 0.8;
      building.add(bushBall);
      building.add(ball(0.085,
        [0xff5fa2, 0xffd166, 0xff7b54][i % 3],
        x + Math.cos(a) * 0.38, 1.62 + (i % 2) * 0.16,
        4.75 + Math.sin(a) * 0.38));
    }
  });
  // Antena con parabólica giratoria y baliza.
  building.add(cyl(0.09, 0.13, 5.2, 0x9aa3b2, 3.8, 10.9, -1.5, 10,
    { material: MAT.metalLight() }));
  const dishMat = surfaceMaterial('dish-panels', (g, w, h) => {
    const rng = mulberry32(seedFrom('dish'));
    g.fillStyle = '#e8ecf4'; g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(120,132,155,0.8)';
    g.lineWidth = Math.max(2, w / 220);
    for (let i = 0; i <= 8; i += 1) {
      g.beginPath(); g.moveTo(i * w / 8, 0); g.lineTo(i * w / 8, h); g.stroke();
      g.beginPath(); g.moveTo(0, i * h / 8); g.lineTo(w, i * h / 8); g.stroke();
    }
    // Anillo de acento cerca del polo (centro de la parabólica):
    // una banda horizontal del lienzo es un paralelo en la esfera.
    g.fillStyle = '#ffb020';
    g.fillRect(0, h * 0.1, w, h * 0.045);
    speckle(g, w, h, rng, 300, ['#c8d0de', '#ffffff'], 0.6, 2, 0.35);
  }, { roughness: 0.38, metalness: 0.55, bump: 0.4, side: THREE.DoubleSide });
  const dish = new THREE.Mesh(
    new THREE.SphereGeometry(1.7, 22, 12, 0, Math.PI * 2, 0, Math.PI / 2.6),
    dishMat);
  dish.position.set(3.8, 12.9, -1.5);
  dish.rotation.x = Math.PI / 2.6;
  dish.castShadow = true;
  dish.name = 'dish';
  building.add(dish);
  const beacon = ball(0.24, 0xff4757, 3.8, 13.7, -1.5,
    { emissive: 0xff2233, emissiveIntensity: 2 });
  beacon.name = 'beacon';
  building.add(beacon);
  // Crucetas de la antena, brazo del alimentador y cable de bajada.
  [11.6, 12.5].forEach((y, i) => {
    building.add(tubeBetween(
      new THREE.Vector3(3.8 - 0.85 + i * 0.18, y, -1.5),
      new THREE.Vector3(3.8 + 0.85 - i * 0.18, y, -1.5),
      0.035, 0x9aa3b2, { material: MAT.metalLight() }));
  });
  building.add(tubeBetween(new THREE.Vector3(3.8, 12.55, -1.5),
    new THREE.Vector3(3.8, 13.35, -0.55), 0.04, 0x9aa3b2,
    { material: MAT.metalLight() }));
  building.add(ball(0.13, 0xffb020, 3.8, 13.42, -0.48,
    { emissive: 0xff9500, emissiveIntensity: 0.9 }));
  building.add(tubeBetween(new THREE.Vector3(3.86, 12.4, -1.56),
    new THREE.Vector3(4.35, 6.6, -2.6), 0.022, 0x2c2c38));
  building.position.z = -2.5;
  hub.add(building);
  // Anillo de publicación luminoso.
  publishRing = new THREE.Mesh(
    new THREE.TorusGeometry(DATA.HUB.publishRadius * S, 0.16, 12, 80),
    new THREE.MeshStandardMaterial({
      color: 0x7ee787, emissive: 0x2fae4e, emissiveIntensity: 1.4,
      roughness: 0.35, metalness: 0.2 }));
  publishRing.rotation.x = Math.PI / 2;
  publishRing.position.y = 0.6;
  hub.add(publishRing);
  // Farolas de metal con globo de cristal alrededor de la plaza.
  const lampGlass = surfaceMaterial('lamp-glass', (g, w, h) => {
    const grad = g.createRadialGradient(w * 0.42, h * 0.36, 2, w / 2, h / 2, w * 0.62);
    grad.addColorStop(0, '#fff8dc');
    grad.addColorStop(0.6, '#ffe0a0');
    grad.addColorStop(1, '#f4b95e');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
  }, { roughness: 0.25, bump: 0, emissive: 0xffc94d,
       emissiveIntensity: 1.5, emissiveMap: true });
  for (let i = 0; i < 8; i += 1) {
    const angle = i / 8 * Math.PI * 2;
    const x = Math.cos(angle) * DATA.HUB.radius * S * 0.92;
    const z = Math.sin(angle) * DATA.HUB.radius * S * 0.92;
    hub.add(cyl(0.16, 0.22, 0.4, 0x3c3c50, x, 0.7, z, 12,
      { material: MAT.metalDark() }));
    hub.add(cyl(0.07, 0.1, 3.6, 0x3c3c50, x, 2.3, z, 10,
      { material: MAT.metalDark() }));
    hub.add(ball(0.34, 0xffe9a8, x, 4.35, z, { material: lampGlass }));
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.48, 0.34, 14),
      MAT.metalDark());
    cap.position.set(x, 4.78, z);
    cap.castShadow = true;
    hub.add(cap);
    addContactShadow(hub, x, 0.54, z, 0.62, 0.62, 0.5);
    hubColliders.push({ x: x / S, y: z / S, r: 5 }); // base de la farola
  }
  // Cajas de cartón con memes esperando publicación.
  const rng = mulberry32(7);
  for (let i = 0; i < 10; i += 1) {
    const angle = rng() * Math.PI * 2;
    const dist = 7.5 + rng() * 3;
    const crate = box(1.1, 1.1, 1.1, 0xc98d4e,
      Math.cos(angle) * dist, 1.05 + (i > 7 ? 1.1 : 0), Math.sin(angle) * dist,
      { material: MAT.cardboardBox() });
    crate.rotation.y = rng() * Math.PI;
    hub.add(crate);
    if (i <= 7) {
      addContactShadow(hub, crate.position.x, 0.54, crate.position.z,
        0.95, 0.95, 0.5);
    }
    hubColliders.push({
      x: Math.cos(angle) * dist / S, y: Math.sin(angle) * dist / S, r: 12
    });
  }
  // La plaza se asienta en la meseta del hub (cimientos incluidos).
  hub.position.y = Terrain.HUB_ELEVATION - 0.5;
  scene.add(hub);
  return hub;
}
let hubGroup = null;


// ---------- Pantallas de memes reales en el mundo 3D (v0.4.0) ----------
// Vallas en cada zona + pantalla en La Redacción que rotan las
// tarjetas desbloqueadas (placeholder 🔒 si aún no hay ninguna), y
// una pantalla de vídeo en el hub con los vídeos desbloqueados.
let memeBillboards = [];
let hubVideoScreen = null;
let memeScreenTimer = 0;
let memeScreenIndex = 0;
const memeImageCache = new Map();
function memeImage(src) {
  if (!memeImageCache.has(src)) {
    const img = new Image();
    img.onload = () => memeBillboards.forEach(drawBillboard);
    img.src = src;
    memeImageCache.set(src, img);
  }
  return memeImageCache.get(src);
}
function drawBillboard(bb) {
  const g = bb.canvas.getContext('2d');
  const w = bb.canvas.width; const h = bb.canvas.height;
  const cards = unlockedCards().filter((c) => c.recreation ||
    (c.media && c.media.type === 'image'));
  // Fondo que rellena el hueco del contain: degradado + confeti.
  const bg = g.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, '#2b1a52'); bg.addColorStop(0.55, '#1b1035');
  bg.addColorStop(1, '#3a1c5e');
  g.fillStyle = bg; g.fillRect(0, 0, w, h);
  const rng = mulberry32(seedFrom('billboard-bg'));
  for (let i = 0; i < 70; i += 1) {
    g.fillStyle = ['rgba(255,209,102,.35)', 'rgba(126,231,135,.3)',
      'rgba(255,95,162,.3)', 'rgba(159,216,255,.3)'][i % 4];
    g.beginPath();
    g.arc(rng() * w, rng() * (h - 64), 2 + rng() * 4, 0, Math.PI * 2);
    g.fill();
  }
  if (!cards.length) {
    g.font = '110px system-ui, "Segoe UI Emoji", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('🔒', w / 2, h * 0.38);
    g.fillStyle = '#cdbffb';
    g.font = '800 40px system-ui, sans-serif';
    g.fillText('Memes reales', w / 2, h * 0.68);
    g.font = '600 30px system-ui, sans-serif';
    g.fillText('Desbloquea tarjetas jugando', w / 2, h * 0.8);
  } else {
    const card = cards[(memeScreenIndex + bb.offset) % cards.length];
    const areaH = h - 64;
    if (card.recreation) {
      drawRecreation(g, w, areaH, card.recreation, card);
    } else {
      const img = memeImage(card.media.src);
      if (img.complete && img.naturalWidth) {
        // CONTAIN (v0.10.0): el meme entra COMPLETO, sin recorte;
        // el fondo de confeti rellena las bandas que sobren.
        const fit = Logic.fitContain(img.naturalWidth, img.naturalHeight, w, areaH);
        g.save();
        g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 18;
        g.drawImage(img, fit.x, fit.y, fit.w, fit.h);
        g.restore();
        g.strokeStyle = 'rgba(255,209,102,.85)'; g.lineWidth = 4;
        g.strokeRect(fit.x + 2, fit.y + 2, fit.w - 4, fit.h - 4);
      } else {
        g.font = '90px system-ui, sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('🖼️', w / 2, areaH / 2);
      }
    }
    g.fillStyle = 'rgba(27,16,53,.94)'; g.fillRect(0, h - 64, w, 64);
    g.fillStyle = '#ffd166';
    let size = 34;
    g.font = '800 ' + size + 'px system-ui, sans-serif';
    while (g.measureText('🃏 ' + card.name).width > w - 24 && size > 16) {
      size -= 2;
      g.font = '800 ' + size + 'px system-ui, sans-serif';
    }
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('🃏 ' + card.name, w / 2, h - 32);
  }
  bb.texture.needsUpdate = true;
}
function buildBillboard(x, y, faceX, faceY, offset, big) {
  const group = new THREE.Group();
  const width = big ? 7.2 : 5.6;
  const height = width * 0.75;
  group.add(cyl(0.12, 0.14, 2.6, 0x3c3c50, -width / 2 + 0.5, 1.3, -0.15, 12,
    { material: MAT.metalDark() }));
  group.add(cyl(0.12, 0.14, 2.6, 0x3c3c50, width / 2 - 0.5, 1.3, -0.15, 12,
    { material: MAT.metalDark() }));
  group.add(rbox(width + 0.35, height + 0.35, 0.22, 0x241448, 0, 2.4 + height / 2, -0.08,
    { material: tiledMaterial('billboard-frame-wide',
      paintMetalPaint('#2b1a52', '#ffb020'), 3, 1,
      { textureKey: 'billboard-frame', roughness: 0.45, metalness: 0.55,
        bump: 0.3 }) }));
  group.add(box(width + 0.1, 0.09, 0.06, 0xffd166, 0, 2.32, 0.06,
    { emissive: 0xffaa00, emissiveIntensity: 1.5 }));
  const canvasEl = document.createElement('canvas');
  canvasEl.width = 512; canvasEl.height = 384;
  const texture = new THREE.CanvasTexture(canvasEl);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
  screen.position.set(0, 2.4 + height / 2, 0.05);
  group.add(screen);
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([sx, sy]) => {
    const screw = cyl(0.055, 0.055, 0.05, 0xd8d8e0,
      sx * (width / 2 + 0.05), 2.4 + height / 2 + sy * (height / 2 + 0.05),
      0.05, 10, { material: MAT.metalLight() });
    screw.rotation.x = Math.PI / 2;
    group.add(screw);
  });
  addContactShadow(group, 0, 0.04, 0, width * 0.58, 1.15, 0.45);
  group.position.copy(to3(x, y, groundY(x, y)));
  group.lookAt(faceX * S, groundY(x, y), faceY * S);
  scene.add(group);
  const bb = { canvas: canvasEl, texture, offset };
  memeBillboards.push(bb);
  drawBillboard(bb);
  return bb;
}
function buildHubVideoScreen() {
  const group = new THREE.Group();
  const width = 6.4; const height = 4.8;
  group.add(cyl(0.12, 0.14, 2.6, 0x3c3c50, -width / 2 + 0.5, 1.3, -0.15, 12,
    { material: MAT.metalDark() }));
  group.add(cyl(0.12, 0.14, 2.6, 0x3c3c50, width / 2 - 0.5, 1.3, -0.15, 12,
    { material: MAT.metalDark() }));
  group.add(rbox(width + 0.35, height + 0.35, 0.22, 0x241448, 0, 2.4 + height / 2, -0.08,
    { material: tiledMaterial('billboard-frame-wide',
      paintMetalPaint('#2b1a52', '#ffb020'), 3, 1,
      { textureKey: 'billboard-frame', roughness: 0.45, metalness: 0.55,
        bump: 0.3 }) }));
  group.add(box(width + 0.1, 0.09, 0.06, 0xff5fa2, 0, 2.32, 0.06,
    { emissive: 0xff2a7a, emissiveIntensity: 1.5 }));
  const placeholder = canvasTexture(texDim(1), texDim(1) * 0.75, (g, w, h) => {
    const k = w / 512; // fuentes proporcionales también en calidad baja
    g.fillStyle = '#1b1035'; g.fillRect(0, 0, w, h);
    g.font = Math.round(110 * k) + 'px system-ui, "Segoe UI Emoji", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('🎬', w / 2, h * 0.38);
    g.fillStyle = '#cdbffb';
    g.font = '800 ' + Math.round(40 * k) + 'px system-ui, sans-serif';
    g.fillText('Cine de memes', w / 2, h * 0.68);
    g.font = '600 ' + Math.round(30 * k) + 'px system-ui, sans-serif';
    g.fillText('Desbloquea un vídeo para verlo entero aquí', w / 2, h * 0.8);
  });
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'metadata';
  const videoTexture = new THREE.VideoTexture(video);
  videoTexture.colorSpace = THREE.SRGBColorSpace;
  // CONTAIN (v0.10.0): el plano se escala al aspecto real del vídeo
  // dentro del marco; el vídeo se ve COMPLETO, sin recorte, y el
  // fondo oscuro con confeti rellena las bandas.
  const backdropTex = canvasTexture(texDim(1), texDim(1) * 0.75, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#2b1a52'); grad.addColorStop(1, '#170b33');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    const rng = mulberry32(seedFrom('video-backdrop'));
    for (let i = 0; i < 90; i += 1) {
      g.fillStyle = ['rgba(255,209,102,.4)', 'rgba(255,95,162,.35)',
        'rgba(126,231,135,.3)'][i % 3];
      g.beginPath(); g.arc(rng() * w, rng() * h, 2 + rng() * 5, 0, Math.PI * 2); g.fill();
    }
  });
  const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: backdropTex, toneMapped: false }));
  backdrop.position.set(0, 2.4 + height / 2, 0.03);
  group.add(backdrop);
  video.addEventListener('loadedmetadata', () => {
    const fit = Logic.fitContain(video.videoWidth, video.videoHeight, width, height);
    screen.scale.set(fit.w / width, fit.h / height, 1);
  });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: placeholder, toneMapped: false }));
  screen.position.set(0, 2.4 + height / 2, 0.05);
  group.add(screen);
  addContactShadow(group, 0, 0.04, 0, width * 0.58, 1.15, 0.45);
  group.position.copy(to3(-185, 185, groundY(-185, 185)));
  group.lookAt(0, groundY(-185, 185), 620 * S);
  scene.add(group);
  hubVideoScreen = { video, videoTexture, placeholder, screen, currentSrc: null };
  refreshHubVideo();
}
function refreshHubVideo() {
  if (!hubVideoScreen) return;
  const videos = unlockedCards().filter((c) => c.media && c.media.type === 'video');
  if (!videos.length) {
    hubVideoScreen.screen.material.map = hubVideoScreen.placeholder;
    hubVideoScreen.screen.material.needsUpdate = true;
    hubVideoScreen.video.pause();
    hubVideoScreen.currentSrc = null;
    return;
  }
  const card = videos[memeScreenIndex % videos.length];
  if (hubVideoScreen.currentSrc !== card.media.src) {
    hubVideoScreen.currentSrc = card.media.src;
    hubVideoScreen.video.src = card.media.src;
  }
  hubVideoScreen.screen.material.map = hubVideoScreen.videoTexture;
  hubVideoScreen.screen.material.needsUpdate = true;
  const promise = hubVideoScreen.video.play();
  if (promise && promise.catch) promise.catch(() => { /* autoplay bloqueado: se verá al interactuar */ });
}
function buildMemeScreens() {
  buildBillboard(185, 185, 0, 620, 0, true); // La Redacción
  DATA.ZONES.forEach((zone, i) => {
    const x = zone.x + (zone.x < 0 ? zone.w - 270 : 270);
    const y = zone.y + (zone.y < 0 ? zone.h - 270 : 270);
    buildBillboard(x, y, 0, 0, i + 1, false);
  });
  buildHubVideoScreen();
}
function refreshMemeScreens() {
  memeBillboards.forEach(drawBillboard);
  refreshHubVideo();
}
function updateMemeScreens(dt) {
  memeScreenTimer += dt;
  if (memeScreenTimer < 6) return;
  memeScreenTimer = 0;
  memeScreenIndex += 1;
  refreshMemeScreens();
}

// Fichas-meme (v0.10.0): por cara/tipo, un InstancedMesh de discos
// con la cara (doble cara) y otro de bordes cilíndricos teñidos por
// zona. Compactas (0,68 m) frente al orbe de 0,92 m: cabe el doble
// de memes en el mismo campo sin disparar triángulos.
function memeOrbMaterial(key) {
  const face = key === 'golden' ? '🌟' : key === 'explosive' ? '🧨' : key;
  const map = faceTexture(face, key);
  const high = (builtQuality || effectiveQuality()) === 'high';
  const params = {
    map,
    transparent: false,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: key === 'golden' ? 0.28 : 0.38,
    metalness: key === 'golden' ? 0.55 : 0.08,
    emissive: key === 'golden' ? 0xcc8800
      : key === 'explosive' ? 0x8a1c08 : 0x14102a,
    emissiveMap: map,
    emissiveIntensity: key === 'golden' ? 0.45
      : key === 'explosive' ? 0.4 : 0.22,
    envMapIntensity: key === 'golden' ? 1.3 : 0.8
  };
  return high
    ? new THREE.MeshPhysicalMaterial(Object.assign(params, {
      clearcoat: key === 'golden' ? 0.9 : 0.6, clearcoatRoughness: 0.3 }))
    : new THREE.MeshStandardMaterial(params);
}
function buildMemeMeshes() {
  const seg = isHigh() ? 22 : 16;
  const discGeo = new THREE.CircleGeometry(DATA.COLLECTIBLE.radius, seg);
  const rimGeo = new THREE.CylinderGeometry(
    DATA.COLLECTIBLE.radius, DATA.COLLECTIBLE.radius,
    DATA.COLLECTIBLE.thickness, seg, 1, true);
  rimGeo.rotateX(Math.PI / 2); // eje del cilindro hacia el espectador
  const groups = new Map();
  DATA.MEME_FACES.forEach((face) => groups.set(face, []));
  groups.set('golden', []);
  groups.set('explosive', []);
  memes.forEach((meme) => {
    const key = meme.type === 'normal' ? meme.face : meme.type;
    groups.get(key).push(meme);
  });
  groups.forEach((list, key) => {
    if (!list.length) return;
    const disc = new THREE.InstancedMesh(discGeo, memeOrbMaterial(key), list.length);
    const rimMat = new THREE.MeshStandardMaterial({
      roughness: key === 'golden' ? 0.3 : 0.45,
      metalness: key === 'golden' ? 0.7 : 0.25,
      emissive: key === 'golden' ? 0x8a5a00 : key === 'explosive' ? 0x6e1406 : 0x100c24,
      emissiveIntensity: 0.5
    });
    const rim = new THREE.InstancedMesh(rimGeo, rimMat, list.length);
    [disc, rim].forEach((mesh) => {
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.frustumCulled = false;
      scene.add(mesh);
      memeMeshes.push(mesh);
    });
    list.forEach((meme, i) => {
      meme.mesh = disc;
      meme.rimMesh = rim;
      meme.instanceId = i;
      meme.hidden3d = false;
      meme.matrixSet = false;
    });
  });
  refreshMemeColors();
}
function memeInstanceColor(meme) {
  const zone = Logic.zoneDef(meme.zoneId);
  if (!state.zones[meme.zoneId].unlocked) return tmpColor.setHSL(0, 0, 0.42);
  if (meme.type === 'golden') return tmpColor.setHSL(0.12, 1, 0.62);
  if (meme.type === 'explosive') return tmpColor.setHSL(0.02, 0.85, 0.6);
  return tmpColor.setHSL(zone.hue / 360, 0.55, 0.78);
}
function refreshMemeColors() {
  memes.forEach((meme) => {
    if (meme.mesh) {
      const locked = !state.zones[meme.zoneId].unlocked;
      meme.mesh.setColorAt(meme.instanceId,
        locked ? tmpColor.setHSL(0, 0, 0.45) : tmpColor.setHSL(0, 0, 1));
    }
    if (meme.rimMesh) {
      meme.rimMesh.setColorAt(meme.instanceId, memeInstanceColor(meme));
    }
  });
  memeMeshes.forEach((mesh) => {
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });
}
function refreshMemeInstances() {
  if (!scene) return;
  memeMeshes.forEach((mesh) => {
    scene.remove(mesh);
    mesh.dispose();
  });
  memeMeshes = [];
  buildMemeMeshes();
  refreshZoneVisuals();
}
function refreshZoneVisuals() {
  if (!scene) return;
  DATA.ZONES.forEach((zone) => {
    const visual = zoneVisuals[zone.id];
    if (!visual) return;
    const zs = state.zones[zone.id];
    const progress = Logic.zoneProgress(state, zone.id);
    // De gris/apagado a color/luz según % limpio, como en 2D.
    const sat = zs.unlocked ? 0.2 + progress * 0.45 : 0.06;
    const light = zs.unlocked ? 0.3 + progress * 0.22 : 0.22;
    visual.ground.material.color.copy(hslColor(zone.hue, sat, light));
    if (visual.groundMat && visual.groundMat.emissiveMap) {
      visual.groundMat.emissiveIntensity =
        zs.unlocked ? 0.14 + progress * 0.5 : 0.05;
    }
    visual.barrier.visible = !zs.unlocked;
    visual.frameMat.emissive.copy(
      zs.cleared ? new THREE.Color(0x1e7a3c) : hslColor(zone.hue, 0.7, 0.12));
  });
  refreshMemeColors();
}

function buildFlyingPool() {
  const geo = new THREE.CylinderGeometry(0.34, 0.34, 0.1, isHigh() ? 20 : 14);
  geo.rotateX(Math.PI / 2);
  for (let i = 0; i < 70; i += 1) {
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      roughness: 0.5, emissive: 0x332200, emissiveIntensity: 0.4 }));
    mesh.visible = false;
    mesh.castShadow = true;
    scene.add(mesh);
    flyingPool.push(mesh);
  }
}
const flyingMaterials = {};
function flyingMaterial(meme) {
  const key = meme.type === 'normal' ? meme.face : meme.type;
  if (!flyingMaterials[key]) flyingMaterials[key] = memeOrbMaterial(key);
  return flyingMaterials[key];
}

// Bots y drones modelados con metal pintado, paneles y luces.
function buildBotModel(type) {
  const group = new THREE.Group();
  let cargo;
  let spinners = [];
  let beacon = null;
  if (type === 'dron') {
    const bodyMat = surfaceMaterial('drone-body',
      paintMetalPaint('#8f7bd8', '#ffd166'),
      { roughness: 0.38, metalness: 0.5, bump: 0.35, clearcoat: 0.5 });
    const body = ball(0.55, 0x8f7bd8, 0, 0, 0, { material: bodyMat });
    body.scale.set(1.25, 0.55, 1);
    group.add(body);
    // Ojo/cámara con lente de cristal y anillo luminoso.
    group.add(ball(0.21, 0x2b1a52, 0, 0.16, 0.42,
      { material: surfaceMaterial('drone-eye', (g, w, h) => {
        const grad = g.createRadialGradient(w * 0.42, h * 0.38, 2, w / 2, h / 2, w * 0.55);
        grad.addColorStop(0, '#c8f2ff');
        grad.addColorStop(0.4, '#2a6ab8');
        grad.addColorStop(1, '#0a1428');
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(255,255,255,0.95)';
        g.beginPath();
        g.ellipse(w * 0.36, h * 0.3, w * 0.08, h * 0.045, -0.6, 0, Math.PI * 2);
        g.fill();
      }, { roughness: 0.12, metalness: 0.3, bump: 0, clearcoat: 1,
           emissive: 0x1c4a7a, emissiveIntensity: 0.8, emissiveMap: true }) }));
    const eyeRing = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.035, 10, 28),
      new THREE.MeshStandardMaterial({
        color: 0x7ee7ff, emissive: 0x22b8e8, emissiveIntensity: 1.6,
        roughness: 0.35 }));
    eyeRing.position.set(0, 0.16, 0.5);
    group.add(eyeRing);
    // Luces de navegación (roja/verde) y baliza superior.
    group.add(ball(0.07, 0xff4757, -0.62, 0.05, 0.18,
      { emissive: 0xff2233, emissiveIntensity: 2 }));
    group.add(ball(0.07, 0x2fe87a, 0.62, 0.05, 0.18,
      { emissive: 0x12c85e, emissiveIntensity: 2 }));
    beacon = ball(0.08, 0xffd166, 0, 0.36, -0.1,
      { emissive: 0xffaa00, emissiveIntensity: 1.8 });
    group.add(beacon);
    const carbonMat = surfaceMaterial('carbon', (g, w, h) => {
      g.fillStyle = '#2c2c38'; g.fillRect(0, 0, w, h);
      const cell = Math.max(6, w / 32);
      for (let y = 0; y < h / cell; y += 1) {
        for (let x = 0; x < w / cell; x += 1) {
          g.fillStyle = (x + y) % 2 ? '#3a3a48' : '#22222c';
          g.fillRect(x * cell, y * cell, cell, cell);
        }
      }
    }, { roughness: 0.42, metalness: 0.45, bump: 0.5 });
    const bladeMat = new THREE.MeshStandardMaterial({
      map: cachedTexture('rotor-blades', (g, w, h) => {
        g.clearRect(0, 0, w, h);
        g.translate(w / 2, h / 2);
        for (let i = 0; i < 3; i += 1) {
          g.save();
          g.rotate(i * Math.PI * 2 / 3);
          const grad = g.createLinearGradient(0, 0, w / 2, 0);
          grad.addColorStop(0, 'rgba(220,228,255,0.95)');
          grad.addColorStop(1, 'rgba(180,196,240,0.25)');
          g.fillStyle = grad;
          g.beginPath();
          g.ellipse(w * 0.27, 0, w * 0.23, w * 0.055, 0.18, 0, Math.PI * 2);
          g.fill();
          g.restore();
        }
        g.fillStyle = '#3c3c50';
        g.beginPath(); g.arc(0, 0, w * 0.055, 0, Math.PI * 2); g.fill();
      }, { repeat: false }),
      transparent: true, opacity: 0.85, side: THREE.DoubleSide,
      depthWrite: false, roughness: 0.4 });
    [[-0.85, -0.6], [0.85, -0.6], [-0.85, 0.6], [0.85, 0.6]].forEach(([x, z]) => {
      const arm = box(0.72, 0.09, 0.16, 0x4a3a80, x * 0.68, 0.1, z * 0.68,
        { material: carbonMat });
      arm.rotation.y = Math.atan2(z, x) * 0.55;
      group.add(arm);
      group.add(cyl(0.11, 0.13, 0.16, 0x3c3c50, x, 0.18, z, 12,
        { material: MAT.metalDark() }));
      const spinner = new THREE.Group();
      const rotor = new THREE.Mesh(new THREE.CircleGeometry(0.44, 26), bladeMat);
      rotor.rotation.x = -Math.PI / 2;
      spinner.add(rotor);
      // Disco translúcido de barrido para leer el giro a distancia.
      const blur = new THREE.Mesh(new THREE.CircleGeometry(0.44, 26),
        new THREE.MeshBasicMaterial({
          color: 0xcfd8ff, transparent: true, opacity: 0.16,
          side: THREE.DoubleSide, depthWrite: false }));
      blur.rotation.x = -Math.PI / 2;
      blur.position.y = -0.012;
      spinner.add(blur);
      spinner.position.set(x, 0.3, z);
      group.add(spinner);
      spinners.push(spinner);
    });
    cargo = rbox(0.85, 0.85, 0.85, 0xc98d4e, 0, -1.0, 0,
      { material: MAT.cardboardBox(), radius: 0.09 });
    group.add(cargo);
    group.add(cyl(0.04, 0.04, 0.6, 0x666677, 0, -0.45, 0, 8,
      { material: MAT.metalLight() }));
    // Patas con patines y pinzas que sujetan la caja.
    [-0.42, 0.42].forEach((x) => {
      group.add(tubeBetween(new THREE.Vector3(x, -0.18, -0.42),
        new THREE.Vector3(x, -0.72, -0.42), 0.04, 0x3c3c50,
        { material: MAT.metalDark() }));
      group.add(tubeBetween(new THREE.Vector3(x, -0.18, 0.42),
        new THREE.Vector3(x, -0.72, 0.42), 0.04, 0x3c3c50,
        { material: MAT.metalDark() }));
      const skid = cyl(0.045, 0.045, 1.15, 0x3c3c50, x, -0.74, 0, 10,
        { material: MAT.metalDark() });
      skid.rotation.x = Math.PI / 2;
      group.add(skid);
      group.add(ball(0.07, 0xffd166, x, -0.58, 0,
        { material: MAT.metalLight() }));
    });
  } else {
    const bodyMat = surfaceMaterial('bot-body',
      paintMetalPaint('#4db8e8', '#ffd166'),
      { roughness: 0.4, metalness: 0.45, bump: 0.35, clearcoat: 0.5 });
    const chestMat = surfaceMaterial('bot-chest', (g, w, h) => {
      paintMetalPaint('#4db8e8', '#ffd166')(g, w, h);
      // Pantalla con carita y medidor de carga.
      g.fillStyle = '#10203a';
      g.beginPath();
      g.roundRect(w * 0.2, h * 0.14, w * 0.6, h * 0.42, w * 0.06);
      g.fill();
      g.strokeStyle = '#7ee7ff';
      g.lineWidth = Math.max(2, w * 0.012);
      g.stroke();
      g.font = Math.round(w * 0.3) + 'px system-ui, "Segoe UI Emoji", sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('🤖', w / 2, h * 0.37);
      g.fillStyle = 'rgba(16,32,58,0.85)';
      g.beginPath();
      g.roundRect(w * 0.2, h * 0.64, w * 0.6, h * 0.09, h * 0.04);
      g.fill();
      g.fillStyle = '#7ee787';
      g.beginPath();
      g.roundRect(w * 0.215, h * 0.655, w * 0.42, h * 0.06, h * 0.03);
      g.fill();
    }, { roughness: 0.38, metalness: 0.4, bump: 0.3, clearcoat: 0.5,
         emissive: 0x2a5a7a, emissiveIntensity: 0.35, emissiveMap: true });
    const body = new THREE.Mesh(roundedBoxGeometry(1.15, 0.95, 1.45, 0.2, 4),
      [bodyMat, bodyMat, bodyMat, bodyMat, chestMat, bodyMat]);
    body.position.y = 0.85;
    body.castShadow = true; body.receiveShadow = true;
    group.add(body);
    const dome = ball(0.48, 0xd8f4ff, 0, 1.55, 0.1, {
      material: surfaceMaterial('bot-dome', (g, w, h) => {
        const grad = g.createLinearGradient(0, 0, 0, h);
        grad.addColorStop(0, '#e8fbff');
        grad.addColorStop(0.6, '#a8dcf4');
        grad.addColorStop(1, '#6ab8dc');
        g.fillStyle = grad; g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(255,255,255,0.65)';
        g.beginPath();
        g.ellipse(w * 0.32, h * 0.3, w * 0.14, h * 0.07, -0.5, 0, Math.PI * 2);
        g.fill();
      }, { roughness: 0.14, metalness: 0.2, bump: 0, clearcoat: 1,
           transparent: true, opacity: 0.92 }) });
    dome.scale.y = 0.8;
    group.add(dome);
    const eyeMat = surfaceMaterial('bot-eye', (g, w, h) => {
      const grad = g.createRadialGradient(w * 0.42, h * 0.38, 2, w / 2, h / 2, w * 0.55);
      grad.addColorStop(0, '#bfe8ff');
      grad.addColorStop(0.45, '#1c3a6e');
      grad.addColorStop(1, '#050a18');
      g.fillStyle = grad; g.fillRect(0, 0, w, h);
      g.fillStyle = '#ffffff';
      g.beginPath(); g.arc(w * 0.38, h * 0.32, w * 0.07, 0, Math.PI * 2); g.fill();
    }, { roughness: 0.12, bump: 0, clearcoat: 1,
         emissive: 0x1c4a7a, emissiveIntensity: 0.7, emissiveMap: true });
    group.add(ball(0.15, 0x1b1035, -0.2, 1.6, 0.5, { material: eyeMat }));
    group.add(ball(0.15, 0x1b1035, 0.2, 1.6, 0.5, { material: eyeMat }));
    group.add(cyl(0.05, 0.05, 0.7, 0x9aa3b2, 0, 2.15, -0.2, 8,
      { material: MAT.metalLight() }));
    beacon = ball(0.13, 0xffd166, 0, 2.55, -0.2,
      { emissive: 0xffaa00, emissiveIntensity: 1.4 });
    group.add(beacon);
    // Tornillos del pecho y parachoques delantero redondeado.
    [[-0.48, 1.22], [0.48, 1.22], [-0.48, 0.48], [0.48, 0.48]].forEach(([x, y]) => {
      const screw = cyl(0.045, 0.045, 0.05, 0xd8d8e0, x, y, 0.74, 10,
        { material: MAT.metalLight() });
      screw.rotation.x = Math.PI / 2;
      group.add(screw);
    });
    const bumper = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.09, 10, 24, Math.PI),
      surfaceMaterial('bot-bumper', paintPlastic('#ffd166'),
        { roughness: 0.45, bump: 0.3 }));
    bumper.position.set(0, 0.42, 0.72);
    bumper.rotation.z = Math.PI;
    bumper.castShadow = true;
    group.add(bumper);
    const tireMat = surfaceMaterial('tire', paintTire,
      { roughness: 0.94, bump: 1.2 });
    const hubMat = surfaceMaterial('wheel-hub',
      paintMetalPaint('#ffd166', null),
      { roughness: 0.35, metalness: 0.7, bump: 0.3 });
    [[-0.68, 0.45], [0.68, 0.45], [-0.68, -0.45], [0.68, -0.45]].forEach(([x, z]) => {
      const wheel = cyl(0.34, 0.34, 0.24, 0x2c2c38, x, 0.34, z, 20,
        { material: tireMat });
      wheel.rotation.z = Math.PI / 2;
      const hubcap = cyl(0.16, 0.16, 0.27, 0xffd166, 0, 0, 0, 14,
        { material: hubMat });
      wheel.add(hubcap);
      group.add(wheel);
      spinners.push(wheel);
    });
    // Brazos recogedores articulados con pinza.
    [-0.75, 0.75].forEach((x) => {
      group.add(ball(0.17, 0x2f7fb8, x, 0.92, 0.55,
        { material: MAT.metalLight() }));
      const arm = box(0.18, 0.18, 0.95, 0x2f7fb8, x, 0.75, 0.95,
        { material: surfaceMaterial('bot-arm',
          paintMetalPaint('#2f7fb8', '#ffd166'),
          { roughness: 0.42, metalness: 0.55, bump: 0.3 }) });
      arm.rotation.x = 0.35;
      group.add(arm);
      group.add(ball(0.13, 0xffd166, x, 0.62, 1.32,
        { material: MAT.metalLight() }));
      [-0.09, 0.09].forEach((off) => {
        const claw = box(0.07, 0.07, 0.34, 0x9aa3b2, x + off, 0.58, 1.48,
          { material: MAT.metalLight() });
        claw.rotation.y = off > 0 ? -0.35 : 0.35;
        group.add(claw);
      });
    });
    cargo = rbox(0.95, 0.8, 0.8, 0xc98d4e, 0, 1.05, -0.95,
      { material: MAT.cardboardBox(), radius: 0.09 });
    group.add(cargo);
  }
  group.userData = { cargo, spinners, beacon, lastX: 0, lastY: 0, heading: 0 };
  group.visible = false;
  scene.add(group);
  return group;
}
function ensureBotModels() {
  while (botModels.length < bots.length) {
    botModels.push(buildBotModel(bots[botModels.length].type));
  }
  botModels.forEach((model, i) => {
    if (i < bots.length && model.userData.type !== bots[i].type) {
      scene.remove(model);
      botModels[i] = buildBotModel(bots[i].type);
    }
    if (i < bots.length) botModels[i].userData.type = bots[i].type;
  });
}

// Herramienta en primera persona (viewmodel) según nivel, con brazos
// con manga de sudadera y manos articuladas agarrando cada herramienta.
// Mano creíble (v0.10): palma con volumen y eminencias, dedos con
// tres falanges y nudillos, uñas, pulgar opuesto y poses por agarre.
const handRigs = [];
function nailMaterial() {
  return surfaceMaterial('nail', (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#f6d9c8');
    grad.addColorStop(0.75, '#eec3ac');
    grad.addColorStop(1, '#ffffff');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
    const rng = mulberry32(seedFrom('nail'));
    speckle(g, w, h, rng, 160, ['#e8b498', '#fff2e8'], 0.5, 1.4, 0.35);
  }, { roughness: 0.32, bump: 0.12, clearcoat: 0.8 });
}
function skinShadowMaterial() {
  return surfaceMaterial('skin-shadow', (g, w, h) => {
    g.fillStyle = '#d99668'; g.fillRect(0, 0, w, h);
    const rng = mulberry32(seedFrom('skin-shadow'));
    speckle(g, w, h, rng, 2400, ['#c07c4e', '#eab088'], 0.4, 1.3, 0.4);
    blotches(g, w, h, rng, 12, ['#cd8a5c', '#e2a276'], w * 0.05, w * 0.16, 0.3);
  }, { roughness: 0.66, bump: 0.4 });
}
// Segmento de dedo: cápsula a lo largo de -z desde la articulación.
function fingerSegment(len, radius, material) {
  const seg = isHigh() ? 12 : 9;
  const mesh = new THREE.Mesh(
    new THREE.CapsuleGeometry(radius, Math.max(0.008, len - radius * 1.1),
      4, seg), material || MAT.skin());
  mesh.position.z = -len / 2;
  mesh.rotation.x = Math.PI / 2;
  mesh.scale.y = 1;
  return mesh;
}
function buildFinger(length, radius, curls, spread) {
  // Tres falanges encadenadas; curls = flexión de cada articulación.
  const root = new THREE.Group();
  root.rotation.y = spread || 0;
  const joints = [];
  let parent = root;
  const fractions = [0.42, 0.33, 0.25];
  fractions.forEach((frac, i) => {
    const joint = new THREE.Group();
    if (i > 0) joint.position.z = -length * fractions[i - 1];
    joint.rotation.x = -curls[i];
    joint.userData.baseCurl = -curls[i];
    joint.userData.curlWeight = [0.55, 0.85, 0.6][i];
    const r = radius * (1 - i * 0.14);
    const len = length * frac;
    joint.add(fingerSegment(len, r));
    // Nudillo con volumen y pliegue.
    const knuckle = ball(r * 1.12, 0xf2b98a, 0, r * 0.18, -len * 0.08,
      { material: MAT.skin() });
    knuckle.scale.set(1.05, 0.82, 1.15);
    joint.add(knuckle);
    if (i < 2) {
      const crease = new THREE.Mesh(
        new THREE.TorusGeometry(r * 0.96, r * 0.16, 6, 14),
        skinShadowMaterial());
      crease.position.z = -len * 0.94;
      joint.add(crease);
    }
    if (i === 2) {
      // Yema redondeada + uña con borde libre.
      const tip = ball(r * 0.98, 0xf2b98a, 0, -r * 0.1, -len * 0.92,
        { material: MAT.skin() });
      tip.scale.set(0.95, 0.9, 1.1);
      joint.add(tip);
      const nail = ball(r * 0.82, 0xf6d9c8, 0, r * 0.78, -len * 0.78,
        { material: nailMaterial() });
      nail.scale.set(0.92, 0.34, 1.25);
      nail.rotation.x = -0.28;
      joint.add(nail);
    }
    parent.add(joint);
    joints.push(joint);
    parent = joint;
  });
  root.userData.joints = joints;
  return root;
}
const HAND_POSES = {
  // Agarre cerrado sobre empuñadura.
  grip: { curls: [1.18, 1.32, 0.95], thumb: [0.75, 0.85], spread: 0.03 },
  // Mano abierta alcanzando (recogida manual): dedos extendidos.
  open: { curls: [0.16, 0.24, 0.18], thumb: [0.3, 0.35], spread: 0.11 },
  // Apoyo bajo el cañón/depósito: dedos curvados hacia arriba.
  support: { curls: [0.72, 0.85, 0.6], thumb: [0.55, 0.6], spread: 0.06 }
};
function buildHand(side, poseName) {
  const pose = HAND_POSES[poseName || 'grip'];
  const hand = new THREE.Group();
  hand.name = 'hand-rig';
  const skin = MAT.skin();
  // Palma con volumen: dorso domado, palma y eminencias tenar/hipotenar.
  const palm = ball(0.084, 0xf2b98a, 0, 0, 0.008, { material: skin });
  palm.scale.set(0.94, 0.58, 1.22);
  hand.add(palm);
  const back = ball(0.078, 0xf2b98a, 0, 0.026, -0.01, { material: skin });
  back.scale.set(0.9, 0.5, 1.12);
  hand.add(back);
  const thenar = ball(0.052, 0xf2b98a, side * 0.045, -0.02, 0.028,
    { material: skin });
  thenar.scale.set(0.85, 0.72, 1.35);
  thenar.rotation.y = side * -0.4;
  hand.add(thenar);
  const hypo = ball(0.046, 0xf2b98a, side * -0.05, -0.022, 0.01,
    { material: skin });
  hypo.scale.set(0.8, 0.68, 1.3);
  hand.add(hypo);
  // Muñeca que entra en el puño de la sudadera.
  const wrist = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.042, 0.07, 4, isHigh() ? 12 : 9), skin);
  wrist.position.set(0, -0.004, 0.115);
  wrist.rotation.x = Math.PI / 2.25;
  wrist.scale.set(1.12, 1, 0.82);
  hand.add(wrist);
  // Cuatro dedos con longitudes reales (medio el más largo).
  const fingers = [
    { len: 0.108, r: 0.0185 }, // índice
    { len: 0.122, r: 0.019 },  // medio
    { len: 0.112, r: 0.018 },  // anular
    { len: 0.088, r: 0.0155 }  // meñique
  ];
  const joints = [];
  fingers.forEach((f, i) => {
    const fromThumb = side > 0 ? i : 3 - i;
    const x = (fromThumb - 1.5) * 0.037 * (side > 0 ? 1 : 1);
    const finger = buildFinger(f.len, f.r,
      pose.curls.map((c) => c * (1 + (i - 1.5) * 0.05)),
      (fromThumb - 1.5) * pose.spread);
    finger.position.set(side > 0 ? x : -x, -0.012 - Math.abs(i - 1.5) * 0.004,
      -0.088);
    hand.add(finger);
    joints.push(...finger.userData.joints);
  });
  // Pulgar opuesto: dos falanges cruzando el frente del agarre.
  const thumbRoot = new THREE.Group();
  thumbRoot.position.set(side * 0.068, -0.026, -0.018);
  thumbRoot.rotation.set(-0.35, side * 0.95, side * -0.55);
  const thumbJoints = [];
  let thumbParent = thumbRoot;
  [0.058, 0.048].forEach((len, i) => {
    const joint = new THREE.Group();
    if (i > 0) joint.position.z = -0.058;
    joint.rotation.x = -pose.thumb[i];
    joint.userData.baseCurl = -pose.thumb[i];
    joint.userData.curlWeight = 0.5;
    const r = 0.021 - i * 0.003;
    joint.add(fingerSegment(len, r));
    const knuckle = ball(r * 1.1, 0xf2b98a, 0, r * 0.15, -len * 0.1,
      { material: skin });
    knuckle.scale.set(1.05, 0.85, 1.1);
    joint.add(knuckle);
    if (i === 1) {
      const tip = ball(r * 0.98, 0xf2b98a, 0, -r * 0.08, -len * 0.92,
        { material: skin });
      joint.add(tip);
      const nail = ball(r * 0.85, 0xf6d9c8, 0, r * 0.8, -len * 0.76,
        { material: nailMaterial() });
      nail.scale.set(0.95, 0.34, 1.2);
      nail.rotation.x = -0.3;
      joint.add(nail);
    }
    thumbParent.add(joint);
    thumbJoints.push(joint);
    thumbParent = joint;
  });
  hand.add(thumbRoot);
  joints.push(...thumbJoints);
  hand.userData.joints = joints;
  hand.userData.pose = poseName || 'grip';
  hand.userData.phase = Math.random() * Math.PI * 2;
  handRigs.push(hand);
  return hand;
}
function addArm(group, grip, side, poseName) {
  // Antebrazo con manga de sudadera (perfil con volumen, no cilindro
  // pelado): felpa, costura lateral y pliegues cerca del puño.
  const elbow = new THREE.Vector3(
    grip.x + side * 0.36, grip.y - 0.66, grip.z + 0.5);
  const wrist = new THREE.Vector3(grip.x, grip.y + 0.015, grip.z + 0.13);
  const dir = wrist.clone().sub(elbow);
  const len = dir.length();
  const dirN = dir.clone().normalize();
  const profile = [
    [0.001, -0.5], [0.1, -0.5], [0.128, -0.34], [0.118, -0.1],
    [0.104, 0.18], [0.094, 0.38], [0.088, 0.5], [0.001, 0.5]
  ].map(([r, y]) => new THREE.Vector2(r, y * len));
  const sleeve = new THREE.Mesh(
    new THREE.LatheGeometry(profile, isHigh() ? 20 : 14), MAT.sleeve());
  sleeve.position.copy(elbow).add(wrist).multiplyScalar(0.5);
  sleeve.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dirN);
  group.add(sleeve);
  // Costura lateral de la manga (hilo amarillo) siguiendo el brazo.
  const seamOffset = new THREE.Vector3(side * 0.1, 0.045, 0);
  const seam = tubeBetween(
    elbow.clone().add(seamOffset).addScaledVector(dirN, len * 0.08),
    wrist.clone().add(seamOffset.clone().multiplyScalar(0.82))
      .addScaledVector(dirN, -len * 0.16),
    0.006, 0xffd166, { material: surfaceMaterial('sleeve-stitch',
      paintFabric('#ffd166', null), { roughness: 0.9, bump: 0.5 }),
      segments: 6, taper: 1 });
  group.add(seam);
  // Pliegues de tela cerca del puño (anillos torcidos suaves).
  [0.16, 0.23].forEach((back, i) => {
    const fold = new THREE.Mesh(
      new THREE.TorusGeometry(0.096 - i * 0.004, 0.014, 8,
        isHigh() ? 22 : 15), MAT.sleeve());
    fold.position.copy(wrist).addScaledVector(dirN, -back);
    fold.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dirN);
    fold.scale.set(1, 0.92, 1);
    group.add(fold);
  });
  // Puño elástico acanalado con franja, y sombra de contacto en la piel.
  const cuffProfile = [
    [0.001, -0.065], [0.092, -0.065], [0.1, -0.03], [0.098, 0.02],
    [0.09, 0.055], [0.001, 0.055]
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const cuff = new THREE.Mesh(
    new THREE.LatheGeometry(cuffProfile, isHigh() ? 20 : 14),
    surfaceMaterial('cuff', (g, w, h) => {
      paintHoodie(g, w, h);
      g.fillStyle = 'rgba(30,16,80,0.55)';
      g.fillRect(0, 0, w, h * 0.16);
      // Canalé vertical del puño elástico.
      const step = Math.max(3, Math.round(w / 72));
      for (let x = 0; x < w; x += step) {
        g.fillStyle = (x / step) % 2 ? 'rgba(255,255,255,0.13)'
          : 'rgba(20,10,60,0.22)';
        g.fillRect(x, 0, step / 2, h);
      }
      g.fillStyle = '#ffd166';
      g.fillRect(0, h * 0.8, w, h * 0.07);
    }, { roughness: 0.94, bump: 0.9 }));
  cuff.position.copy(wrist).addScaledVector(dirN, -0.045);
  cuff.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dirN);
  group.add(cuff);
  const hand = buildHand(side, poseName);
  hand.position.copy(grip);
  hand.rotation.set(0.32, side * -0.22, side * 0.14);
  hand.userData.baseRotation = hand.rotation.clone();
  group.add(hand);
  return hand;
}
function buildToolModels() {
  const builders = {
    manos: () => {
      const g = new THREE.Group();
      const left = addArm(g, new THREE.Vector3(-0.3, -0.08, -0.18), -1, 'open');
      const right = addArm(g, new THREE.Vector3(0.08, -0.14, -0.26), 1, 'open');
      left.rotation.x = -0.5;
      right.rotation.x = -0.65;
      return g;
    },
    red: () => {
      const g = new THREE.Group();
      const handle = cyl(0.026, 0.032, 0.66, 0x8a6a42, 0, -0.1, 0.1, 12,
        { material: MAT.woodLight() });
      handle.rotation.x = 0.9;
      g.add(handle);
      // Empuñadura de goma con estrías.
      const grip = cyl(0.037, 0.04, 0.2, 0x2c2c38, 0, -0.27, 0.24, 12, {
        material: surfaceMaterial('rubber-grip', (gg, w, h) => {
          gg.fillStyle = '#2c2c38'; gg.fillRect(0, 0, w, h);
          for (let i = 0; i < 9; i += 1) {
            gg.fillStyle = i % 2 ? '#3d3d4c' : '#23232e';
            gg.fillRect(0, i * h / 9, w, h / 18);
          }
        }, { roughness: 0.95, bump: 1.1 }) });
      grip.rotation.x = 0.9;
      g.add(grip);
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.03, 12, 32),
        surfaceMaterial('hoop-paint', paintMetalPaint('#ff8c42', '#ffffff'),
          { roughness: 0.4, metalness: 0.5, bump: 0.3 }));
      hoop.position.set(0, 0.16, -0.18);
      g.add(hoop);
      // Malla de red con alfa recortada (rombos) en vez de wireframe.
      const netTex = cachedTexture('net-mesh', (gg, w, h) => {
        gg.clearRect(0, 0, w, h);
        gg.strokeStyle = 'rgba(255,255,255,0.95)';
        gg.lineWidth = Math.max(2, w / 110);
        const step = w / 9;
        for (let i = -9; i < 18; i += 1) {
          gg.beginPath();
          gg.moveTo(i * step, 0); gg.lineTo(i * step + h, h); gg.stroke();
          gg.beginPath();
          gg.moveTo(i * step, 0); gg.lineTo(i * step - h, h); gg.stroke();
        }
      }, { repeat: true });
      const net = new THREE.Mesh(new THREE.ConeGeometry(0.235, 0.36, 20, 4, true),
        new THREE.MeshStandardMaterial({
          map: repeatTexture(netTex, 3, 1), alphaTest: 0.12,
          side: THREE.DoubleSide, roughness: 0.8, color: 0xffffff }));
      net.position.set(0, 0.16, -0.01);
      net.rotation.x = -Math.PI / 2;
      g.add(net);
      g.add(ball(0.052, 0xff8c42, 0, -0.06, -0.02,
        { material: MAT.metalLight() }));
      const tag = box(0.11, 0.07, 0.012, 0xffd166, 0.09, -0.2, 0.2,
        { emissive: 0xcc8800, emissiveIntensity: 0.35 });
      tag.rotation.set(0.4, -0.4, 0.25);
      g.add(tag);
      addArm(g, new THREE.Vector3(0, -0.27, 0.24), 1);
      addArm(g, new THREE.Vector3(-0.05, -0.12, 0.12), -1);
      return g;
    },
    aspiradora: () => {
      const g = new THREE.Group();
      const bodyMat = surfaceMaterial('vacuum-body', (gg, w, h) => {
        paintPlastic('#4db8e8')(gg, w, h);
        // Rejilla de ventilación y botones.
        gg.fillStyle = 'rgba(16,52,84,0.85)';
        for (let i = 0; i < 6; i += 1) {
          gg.beginPath();
          gg.roundRect(w * 0.12, h * (0.16 + i * 0.09), w * 0.34, h * 0.04, h * 0.02);
          gg.fill();
        }
        gg.fillStyle = '#ffd166';
        gg.beginPath(); gg.arc(w * 0.72, h * 0.3, w * 0.07, 0, Math.PI * 2); gg.fill();
        gg.fillStyle = '#ff5fa2';
        gg.beginPath(); gg.arc(w * 0.72, h * 0.52, w * 0.055, 0, Math.PI * 2); gg.fill();
        gg.fillStyle = 'rgba(255,255,255,0.9)';
        gg.font = '800 ' + Math.round(w * 0.052) + 'px system-ui, sans-serif';
        gg.textAlign = 'center';
        gg.fillText('🌀 MEME-VAC', w / 2, h * 0.86);
      }, { roughness: 0.34, bump: 0.35, clearcoat: 0.7 });
      const body = cyl(0.13, 0.16, 0.44, 0x4db8e8, 0, 0, 0.05, 20,
        { material: bodyMat });
      body.rotation.x = Math.PI / 2.4;
      g.add(body);
      // Depósito translúcido con memes dentro.
      const cup = cyl(0.105, 0.13, 0.2, 0xd8f4ff, 0, 0.07, -0.16, 18, {
        material: surfaceMaterial('vacuum-cup', (gg, w, h) => {
          const grad = gg.createLinearGradient(0, 0, 0, h);
          grad.addColorStop(0, 'rgba(216,244,255,0.95)');
          grad.addColorStop(1, 'rgba(150,210,240,0.95)');
          gg.fillStyle = grad; gg.fillRect(0, 0, w, h);
          gg.font = Math.round(w * 0.13) + 'px system-ui, "Segoe UI Emoji", sans-serif';
          gg.textAlign = 'center';
          gg.fillText('😂 🤣 😹', w / 2, h * 0.62);
        }, { roughness: 0.15, bump: 0, clearcoat: 1,
             transparent: true, opacity: 0.88 }) });
      cup.rotation.x = Math.PI / 2.4;
      g.add(cup);
      const nozzle = cyl(0.21, 0.11, 0.26, 0x2f7fb8, 0, 0.13, -0.34, 20, {
        material: surfaceMaterial('vacuum-nozzle',
          paintMetalPaint('#2f7fb8', '#ffd166'),
          { roughness: 0.42, metalness: 0.45, bump: 0.3 }) });
      nozzle.rotation.x = Math.PI / 2.4;
      g.add(nozzle);
      const rim = new THREE.Mesh(new THREE.TorusGeometry(0.205, 0.028, 10, 28),
        MAT.glove());
      rim.position.set(0, 0.2, -0.45);
      rim.rotation.x = Math.PI / 2.4 - Math.PI / 2;
      g.add(rim);
      const hose = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.047, 10, 22, Math.PI),
        surfaceMaterial('hose', (gg, w, h) => {
          gg.fillStyle = '#2c2c38'; gg.fillRect(0, 0, w, h);
          for (let i = 0; i < 16; i += 1) {
            gg.fillStyle = i % 2 ? '#44445a' : '#20202c';
            gg.fillRect(i * w / 16, 0, w / 32, h);
          }
        }, { roughness: 0.9, bump: 1.2 }));
      hose.position.set(0.13, -0.16, 0.14);
      hose.rotation.z = Math.PI / 2;
      g.add(hose);
      g.add(ball(0.07, 0xffd166, 0, 0.17, -0.02,
        { emissive: 0xffaa00, emissiveIntensity: 1.2 }));
      const vacHandle = new THREE.Mesh(
        new THREE.TorusGeometry(0.11, 0.026, 10, 22, Math.PI), MAT.glove());
      vacHandle.position.set(0, 0.16, 0.14);
      vacHandle.rotation.y = Math.PI / 2;
      g.add(vacHandle);
      const gauge = cyl(0.045, 0.045, 0.03, 0xfff6dd, 0.13, 0.1, -0.08, 16,
        { emissive: 0xffd166, emissiveIntensity: 0.55, roughness: 0.3 });
      gauge.rotation.z = Math.PI / 2;
      g.add(gauge);
      [-0.09, 0.09].forEach((x) => {
        const screw = cyl(0.018, 0.018, 0.02, 0xd8d8e0, x, -0.14, -0.12, 8,
          { material: MAT.metalLight() });
        screw.rotation.x = Math.PI / 2;
        g.add(screw);
      });
      addArm(g, new THREE.Vector3(0.02, -0.2, 0.16), 1);
      addArm(g, new THREE.Vector3(-0.14, -0.1, -0.05), -1, 'support');
      return g;
    },
    iman: () => {
      const g = new THREE.Group();
      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(0.19, 0.078, 14, 28, Math.PI),
        surfaceMaterial('magnet-paint', (gg, w, h) => {
          paintMetalPaint('#e8382f', '#ffffff')(gg, w, h);
          // Desconchones que dejan ver el metal.
          const rng = mulberry32(seedFrom('magnet-chips'));
          speckle(gg, w, h, rng, 90, ['#c8ccd4', '#8a8f9a'], 1.5, 5, 0.9);
        }, { roughness: 0.38, metalness: 0.55, bump: 0.4, clearcoat: 0.4 }));
      arc.position.y = 0.05;
      g.add(arc);
      const pole = (label) => surfaceMaterial('magnet-pole-' + label, (gg, w, h) => {
        paintBrushedMetal('#e8ecf4')(gg, w, h);
        gg.fillStyle = '#c8281e';
        gg.font = '900 ' + Math.round(w * 0.52) + 'px system-ui, sans-serif';
        gg.textAlign = 'center'; gg.textBaseline = 'middle';
        gg.fillText(label, w / 2, h / 2);
      }, { roughness: 0.3, metalness: 0.8, bump: 0.2 });
      g.add(box(0.15, 0.21, 0.15, 0xf4f4f4, -0.19, -0.12, 0,
        { material: pole('N') }));
      g.add(box(0.15, 0.21, 0.15, 0xf4f4f4, 0.19, -0.12, 0,
        { material: pole('S') }));
      // Chispas de atracción entre los polos.
      [-0.1, 0, 0.1].forEach((x, i) => {
        g.add(ball(0.028, 0x7ee7ff, x, -0.24 - (i % 2) * 0.05, -0.04,
          { emissive: 0x22b8e8, emissiveIntensity: 2 }));
      });
      g.add(cyl(0.035, 0.045, 0.32, 0x5a4632, 0, -0.32, 0.05, 12,
        { material: MAT.woodDark() }));
      [-0.2, -0.42].forEach((y) => {
        const collar = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.014, 8, 20),
          MAT.metalLight());
        collar.position.set(0, y, 0.05);
        collar.rotation.x = Math.PI / 2;
        g.add(collar);
      });
      addArm(g, new THREE.Vector3(0, -0.36, 0.06), 1);
      return g;
    },
    onda: () => {
      const g = new THREE.Group();
      const barrel = cyl(0.14, 0.17, 0.56, 0x6a4fd0, 0, 0.02, -0.1, 20, {
        material: surfaceMaterial('wave-barrel',
          paintMetalPaint('#6a4fd0', '#ffd166'),
          { roughness: 0.36, metalness: 0.6, bump: 0.35, clearcoat: 0.5 }) });
      barrel.rotation.x = Math.PI / 2;
      g.add(barrel);
      // Anillos de energía a lo largo del cañón.
      [-0.3, -0.14, 0.02].forEach((z, i) => {
        const ring = new THREE.Mesh(
          new THREE.TorusGeometry(0.155 - i * 0.008, 0.022, 10, 28),
          new THREE.MeshStandardMaterial({
            color: 0xffb020, emissive: 0xff7b00,
            emissiveIntensity: 1.7, roughness: 0.4 }));
        ring.position.set(0, 0.02, z);
        g.add(ring);
      });
      const muzzle = cyl(0.21, 0.15, 0.17, 0xff8c42, 0, 0.02, -0.44, 20, {
        material: surfaceMaterial('wave-muzzle',
          paintMetalPaint('#ff8c42', '#2b1a52'),
          { roughness: 0.4, metalness: 0.55, bump: 0.3 }) });
      muzzle.rotation.x = Math.PI / 2;
      g.add(muzzle);
      g.add(ball(0.11, 0xffd166, 0, 0.02, -0.58,
        { emissive: 0xff9500, emissiveIntensity: 2.2 }));
      // Mira y empuñadura con gatillo.
      g.add(box(0.05, 0.12, 0.2, 0x2c2c38, 0, 0.22, -0.12,
        { material: MAT.metalDark() }));
      g.add(ball(0.035, 0xff4757, 0, 0.3, -0.2,
        { emissive: 0xff2233, emissiveIntensity: 1.8 }));
      const cell = cyl(0.055, 0.055, 0.2, 0x7ee7ff, 0.16, -0.05, -0.05, 14,
        { emissive: 0x22b8e8, emissiveIntensity: 1.6, roughness: 0.25 });
      cell.rotation.x = Math.PI / 2;
      g.add(cell);
      [-0.32, -0.05, 0.22].forEach((z) => {
        const screw = cyl(0.02, 0.02, 0.025, 0xd8d8e0, -0.155, 0.08, z, 8,
          { material: MAT.metalLight() });
        screw.rotation.z = Math.PI / 2;
        g.add(screw);
      });
      const grip = box(0.12, 0.32, 0.17, 0x2c2c38, 0, -0.24, 0.1,
        { material: MAT.glove() });
      grip.rotation.x = 0.22;
      g.add(grip);
      addArm(g, new THREE.Vector3(0, -0.28, 0.12), 1);
      addArm(g, new THREE.Vector3(-0.1, -0.12, -0.22), -1, 'support');
      return g;
    },
    agujero: () => {
      const g = new THREE.Group();
      g.add(ball(0.17, 0x05050d, 0, 0.08, -0.15, {
        material: surfaceMaterial('black-hole', (gg, w, h) => {
          const grad = gg.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w * 0.62);
          grad.addColorStop(0, '#000000');
          grad.addColorStop(0.72, '#0a0618');
          grad.addColorStop(1, '#3a1c6e');
          gg.fillStyle = grad; gg.fillRect(0, 0, w, h);
          const rng = mulberry32(seedFrom('hole-stars'));
          speckle(gg, w, h, rng, 160, ['#cdbffb', '#ffffff'], 0.6, 2, 0.8);
        }, { roughness: 0.18, bump: 0, clearcoat: 1,
             emissive: 0x331166, emissiveIntensity: 0.55, emissiveMap: true }) }));
      // Disco de acreción con textura en espiral y escombros orbitando.
      const discGroup = new THREE.Group();
      discGroup.position.set(0, 0.08, -0.15);
      discGroup.rotation.x = Math.PI / 2.6;
      discGroup.name = 'accretion';
      const disc = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.055, 12, 44),
        surfaceMaterial('accretion-disc', (gg, w, h) => {
          const grad = gg.createLinearGradient(0, 0, w, 0);
          for (let i = 0; i <= 10; i += 1) {
            grad.addColorStop(i / 10,
              i % 2 ? '#ff7b00' : '#ffd166');
          }
          gg.fillStyle = grad; gg.fillRect(0, 0, w, h);
          const rng = mulberry32(seedFrom('accretion'));
          speckle(gg, w, h, rng, 500, ['#ffffff', '#ff5fa2', '#ffb020'],
            0.7, 2.6, 0.8);
        }, { roughness: 0.35, bump: 0.5, emissive: 0xff7b00,
             emissiveIntensity: 1.15, emissiveMap: true }));
      discGroup.add(disc);
      for (let i = 0; i < 7; i += 1) {
        const angle = i / 7 * Math.PI * 2;
        discGroup.add(ball(0.022 + (i % 3) * 0.01, 0xffd166,
          Math.cos(angle) * 0.42, Math.sin(angle) * 0.42, 0,
          { emissive: 0xff9500, emissiveIntensity: 1.6 }));
      }
      g.add(discGroup);
      g.add(cyl(0.035, 0.045, 0.34, 0x3a2a6e, 0, -0.28, 0, 12, {
        material: surfaceMaterial('hole-handle',
          paintMetalPaint('#3a2a6e', '#ff5fa2'),
          { roughness: 0.4, metalness: 0.6, bump: 0.3 }) }));
      [-0.18, -0.42].forEach((y) => {
        const collar = new THREE.Mesh(new THREE.TorusGeometry(0.052, 0.016, 8, 20),
          new THREE.MeshStandardMaterial({
            color: 0xff5fa2, emissive: 0xff2a7a, emissiveIntensity: 1.5,
            roughness: 0.35 }));
        collar.position.set(0, y, 0);
        collar.rotation.x = Math.PI / 2;
        g.add(collar);
      });
      g.add(ball(0.032, 0x7ee7ff, 0, -0.3, -0.055,
        { emissive: 0x22b8e8, emissiveIntensity: 2 }));
      addArm(g, new THREE.Vector3(0, -0.34, 0.02), 1);
      return g;
    }
  };
  Object.entries(builders).forEach(([id, build]) => {
    const model = build();
    model.traverse((node) => {
      if (node.isMesh) {
        node.castShadow = false;
        node.receiveShadow = false;
        node.renderOrder = 999;
        if (node.material) {
          const clone = (m) => {
            const c = m.clone();
            c.depthTest = false;
            return c;
          };
          node.material = Array.isArray(node.material)
            ? node.material.map(clone) : clone(node.material);
        }
      }
    });
    model.visible = false;
    toolModels[id] = model;
    viewmodel.add(model);
  });
  // Mochila de tela asomando abajo a la izquierda; crece con el llenado.
  const pack = new THREE.Group();
  const packFront = surfaceMaterial('backpack-front', (g, w, h) => {
    paintFabric('#2fbf71', '#ffd166')(g, w, h);
    // Cremallera central con tirador.
    g.fillStyle = '#1e7a4a';
    g.fillRect(w * 0.465, h * 0.06, w * 0.07, h * 0.88);
    g.fillStyle = '#d8d8e0';
    for (let i = 0; i < 22; i += 1) {
      g.fillRect(w * 0.475, h * (0.08 + i * 0.04), w * 0.05, h * 0.016);
    }
    g.strokeStyle = '#ffd166';
    g.lineWidth = Math.max(3, w * 0.016);
    g.beginPath(); g.arc(w * 0.5, h * 0.2, w * 0.045, 0, Math.PI * 2); g.stroke();
    // Parche de meme cosido.
    g.fillStyle = '#ffb020';
    g.beginPath();
    g.roundRect(w * 0.12, h * 0.14, w * 0.3, h * 0.24, w * 0.04);
    g.fill();
    g.setLineDash([w * 0.025, w * 0.018]);
    g.strokeStyle = '#ffffff';
    g.lineWidth = Math.max(2, w * 0.01);
    g.stroke();
    g.setLineDash([]);
    g.font = Math.round(w * 0.19) + 'px system-ui, "Segoe UI Emoji", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('😂', w * 0.27, h * 0.27);
  }, { aspect: 1.27, roughness: 0.92, bump: 0.7 });
  const packSide = surfaceMaterial('backpack-side',
    paintFabric('#27a35f', '#ffd166'), { roughness: 0.92, bump: 0.7 });
  const packBody = new THREE.Mesh(roundedBoxGeometry(0.3, 0.38, 0.2, 0.09, 4),
    [packSide, packSide, packSide, packSide, packFront, packSide]);
  pack.add(packBody);
  const pocket = rbox(0.22, 0.2, 0.08, 0x27a35f, 0, -0.06, 0.14,
    { material: surfaceMaterial('backpack-pocket',
      paintFabric('#27a35f', '#ffffff'), { roughness: 0.92, bump: 0.7 }) });
  pack.add(pocket);
  // Correas con hebillas y asa superior.
  [-0.09, 0.09].forEach((x) => {
    pack.add(box(0.055, 0.4, 0.03, 0x1e7a4a, x, 0, 0.115,
      { material: MAT.glove() }));
    pack.add(box(0.075, 0.06, 0.04, 0xd8b25a, x, -0.02, 0.125,
      { material: MAT.metalLight() }));
  });
  const packHandle = new THREE.Mesh(
    new THREE.TorusGeometry(0.09, 0.022, 8, 20, Math.PI), MAT.glove());
  packHandle.position.y = 0.2;
  pack.add(packHandle);
  // Un meme asomando por arriba.
  const peek = ball(0.09, 0xffd166, 0.05, 0.25, 0, {
    material: memeOrbMaterial('😂') });
  pack.add(peek);
  pack.position.set(-0.52, -0.52, -0.85);
  pack.rotation.set(0.25, 0.35, 0);
  pack.traverse((node) => {
    if (node.isMesh) {
      node.castShadow = false;
      node.renderOrder = 998;
      if (node.material) {
        const clone = (m) => {
          const c = m.clone();
          c.depthTest = false;
          return c;
        };
        node.material = Array.isArray(node.material)
          ? node.material.map(clone) : clone(node.material);
      }
    }
  });
  pack.name = 'backpack-view';
  viewmodel.add(pack);
}

// Cuerpo visible al mirar abajo (v0.10, feedback de Alex): torso de
// sudadera con bolsillo canguro, cintura vaquera con cinturón, botón,
// bragueta y bolsillos, piernas con forma (muslo/rodilla/pantorrilla)
// y zapatillas con suela, lengüeta y cordones. Se desvanece si la
// mirada no apunta al suelo para no tapar la vista.
let playerBody = null;
let playerLegs = [];
let playerBodyMaterials = [];
function latheLimb(profile, material, segments) {
  const points = profile.map(([r, y]) => new THREE.Vector2(r, y));
  const mesh = new THREE.Mesh(
    new THREE.LatheGeometry(points, segments || (isHigh() ? 20 : 14)),
    material);
  mesh.castShadow = true;
  return mesh;
}
function buildPlayerBody() {
  const group = new THREE.Group();
  const fade = (material) => {
    const clone = material.clone();
    clone.transparent = true;
    clone.opacity = 0;
    playerBodyMaterials.push(clone);
    return clone;
  };
  const jeans = fade(surfaceMaterial('jeans', paintDenim,
    { roughness: 0.94, bump: 0.85 }));
  const jeansDark = fade(surfaceMaterial('jeans-dark', (g, w, h) => {
    paintDenim(g, w, h);
    g.fillStyle = 'rgba(16,30,66,0.42)';
    g.fillRect(0, 0, w, h);
  }, { roughness: 0.94, bump: 0.85 }));
  const hoodie = fade(MAT.sleeve());
  const hoodieDark = fade(surfaceMaterial('hoodie-dark', (g, w, h) => {
    paintHoodie(g, w, h);
    g.fillStyle = 'rgba(28,16,80,0.4)';
    g.fillRect(0, 0, w, h);
  }, { roughness: 0.95, bump: 0.85 }));
  const shoeMat = fade(surfaceMaterial('shoe', paintShoeUpper,
    { roughness: 0.82, bump: 0.6 }));
  const soleMat = fade(surfaceMaterial('shoe-sole', (g, w, h) => {
    g.fillStyle = '#f6f1e7'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#ffb020';
    g.fillRect(0, h * 0.52, w, h * 0.2);
    g.fillStyle = 'rgba(120,100,80,0.5)';
    const step = Math.max(6, Math.round(w / 36));
    for (let x = 0; x < w; x += step) {
      g.fillRect(x, h * 0.78, step * 0.55, h * 0.2);
    }
    const rng = mulberry32(seedFrom('sole'));
    speckle(g, w, h, rng, 320, ['#d8d0c0', '#ffffff'], 0.6, 2, 0.4);
  }, { roughness: 0.9, bump: 0.6 }));
  const laceMat = fade(surfaceMaterial('laces',
    paintFabric('#ffffff', '#ffb9d8'), { roughness: 0.9, bump: 0.6 }));
  const sockMat = fade(surfaceMaterial('sock',
    paintFabric('#f2f2f6', '#ff5fa2'), { roughness: 0.95, bump: 0.7 }));
  const beltMat = fade(surfaceMaterial('belt', (g, w, h) => {
    g.fillStyle = '#4a3220'; g.fillRect(0, 0, w, h);
    const rng = mulberry32(seedFrom('belt'));
    speckle(g, w, h, rng, 900, ['#5f422a', '#38240f'], 0.5, 1.6, 0.45);
    g.strokeStyle = '#e8c890';
    g.lineWidth = Math.max(2, h / 16);
    g.setLineDash([w * 0.03, w * 0.02]);
    g.beginPath(); g.moveTo(0, h * 0.18); g.lineTo(w, h * 0.18); g.stroke();
    g.beginPath(); g.moveTo(0, h * 0.82); g.lineTo(w, h * 0.82); g.stroke();
    g.setLineDash([]);
  }, { roughness: 0.72, bump: 0.5 }));
  const metalMat = fade(MAT.metalLight());

  // --- Torso: bajo de sudadera con forma, canalé y bolsillo canguro.
  const torso = latheLimb([
    [0.001, 0.34], [0.24, 0.34], [0.285, 0.24], [0.3, 0.08],
    [0.305, -0.08], [0.295, -0.2], [0.001, -0.2]
  ], hoodie);
  torso.position.y = 1.12;
  torso.scale.z = 0.76;
  group.add(torso);
  const hemBand = latheLimb([
    [0.001, 0.055], [0.298, 0.055], [0.308, 0.0], [0.3, -0.055],
    [0.001, -0.055]
  ], hoodieDark);
  hemBand.position.y = 0.945;
  hemBand.scale.z = 0.76;
  group.add(hemBand);
  // Bolsillo canguro frontal con aberturas laterales.
  const pocket = rbox(0.34, 0.2, 0.07, 0x6a4fd0, 0, 1.06, 0.2,
    { material: hoodie, radius: 0.05 });
  pocket.rotation.x = -0.1;
  group.add(pocket);
  [-0.16, 0.16].forEach((x) => {
    const opening = box(0.035, 0.15, 0.075, 0x46309a, x, 1.07, 0.2,
      { material: hoodieDark });
    opening.rotation.z = x > 0 ? -0.5 : 0.5;
    group.add(opening);
  });
  // Cordones de la capucha colgando sobre el pecho/bajo.
  [-0.055, 0.055].forEach((x) => {
    const cord = tubeBetween(
      new THREE.Vector3(x, 1.34, 0.19),
      new THREE.Vector3(x * 1.5, 1.16, 0.245), 0.011, 0xffd166,
      { material: laceMat, segments: 7, taper: 0.9 });
    group.add(cord);
    group.add(ball(0.018, 0xffd166, x * 1.5, 1.15, 0.25,
      { material: laceMat }));
  });

  // --- Cintura vaquera: cinturón, trabillas, botón, bragueta, bolsillos.
  const waist = latheLimb([
    [0.001, 0.1], [0.265, 0.1], [0.29, 0.03], [0.295, -0.06],
    [0.28, -0.13], [0.001, -0.13]
  ], jeans);
  waist.position.y = 0.9;
  waist.scale.z = 0.78;
  group.add(waist);
  const belt = latheLimb([
    [0.001, 0.042], [0.282, 0.042], [0.292, 0.0], [0.284, -0.042],
    [0.001, -0.042]
  ], beltMat);
  belt.position.y = 0.955;
  belt.scale.z = 0.78;
  group.add(belt);
  // Hebilla metálica frontal.
  const buckle = box(0.11, 0.07, 0.025, 0xd8d8e0, 0, 0.955, 0.232,
    { material: metalMat, radius: 0.012 });
  group.add(buckle);
  const buckleHole = box(0.07, 0.035, 0.028, 0x4a3220, 0, 0.955, 0.234,
    { material: beltMat, radius: 0.01 });
  group.add(buckleHole);
  // Trabillas del cinturón.
  [-0.19, -0.075, 0.075, 0.19].forEach((x) => {
    const loop = box(0.04, 0.11, 0.03, 0x35548f, x, 0.95,
      0.225 - Math.abs(x) * 0.28, { material: jeansDark, radius: 0.01 });
    loop.rotation.y = -x * 1.6;
    group.add(loop);
  });
  // Panel frontal pintado: bolsillos con costura naranja, bragueta y botón.
  const frontTex = surfaceMaterial('jeans-front', (g, w, h) => {
    paintDenim(g, w, h);
    g.strokeStyle = '#e8912d';
    g.lineWidth = Math.max(2.5, w / 170);
    g.setLineDash([w * 0.02, w * 0.013]);
    // Bolsillos delanteros curvos.
    [-1, 1].forEach((side) => {
      g.beginPath();
      g.moveTo(w * (0.5 + side * 0.47), h * 0.06);
      g.quadraticCurveTo(w * (0.5 + side * 0.3), h * 0.3,
        w * (0.5 + side * 0.16), h * 0.34);
      g.stroke();
      g.beginPath();
      g.moveTo(w * (0.5 + side * 0.47), h * 0.14);
      g.quadraticCurveTo(w * (0.5 + side * 0.31), h * 0.37,
        w * (0.5 + side * 0.16), h * 0.41);
      g.stroke();
    });
    // Bragueta central.
    g.beginPath(); g.moveTo(w * 0.5, h * 0.1); g.lineTo(w * 0.5, h * 0.62);
    g.stroke();
    g.beginPath();
    g.moveTo(w * 0.5, h * 0.62);
    g.quadraticCurveTo(w * 0.56, h * 0.72, w * 0.62, h * 0.78);
    g.stroke();
    g.setLineDash([]);
    // Remaches de bolsillo.
    g.fillStyle = '#d8b25a';
    [[0.17, 0.35], [0.83, 0.35], [0.05, 0.08], [0.95, 0.08]].forEach(([fx, fy]) => {
      g.beginPath(); g.arc(w * fx, h * fy, w * 0.016, 0, Math.PI * 2); g.fill();
    });
  }, { roughness: 0.94, bump: 0.8 });
  const frontPanel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.298, 0.29, 0.3, 24, 1, true,
      Math.PI * 0.72, Math.PI * 0.56), fade(frontTex));
  frontPanel.position.y = 0.84;
  frontPanel.scale.z = 0.78;
  frontPanel.rotation.y = Math.PI;
  group.add(frontPanel);
  // Botón metálico sobre la bragueta.
  const button = cyl(0.026, 0.026, 0.016, 0xd8b25a, 0, 0.9, 0.238, 14,
    { material: metalMat });
  button.rotation.x = Math.PI / 2;
  group.add(button);
  // Cadera con volumen (no caja).
  const hips = ball(0.27, 0x35548f, 0, 0.82, -0.01, { material: jeans });
  hips.scale.set(1.08, 0.72, 0.8);
  group.add(hips);

  // --- Piernas con forma y zapatillas detalladas.
  playerLegs = [-0.145, 0.145].map((x) => {
    const leg = new THREE.Group();
    leg.position.set(x, 0.925, 0);
    // Muslo: grueso arriba, estrecha hacia la rodilla, con pliegue
    // de cadera pintado por la textura y forma ovalada.
    const thigh = latheLimb([
      [0.001, 0.06], [0.125, 0.05], [0.138, -0.08], [0.128, -0.22],
      [0.108, -0.36], [0.094, -0.44], [0.001, -0.45]
    ], jeans);
    thigh.scale.z = 0.88;
    leg.add(thigh);
    // Rodilla con volumen y pliegues.
    const knee = ball(0.096, 0x35548f, 0, -0.45, 0.028, { material: jeans });
    knee.scale.set(0.98, 0.9, 0.92);
    leg.add(knee);
    [-0.035, 0.005].forEach((dy) => {
      const crease = new THREE.Mesh(
        new THREE.TorusGeometry(0.088, 0.011, 7, isHigh() ? 20 : 14),
        jeansDark);
      crease.position.set(0, -0.45 + dy, 0.012);
      crease.rotation.x = Math.PI / 2.15;
      crease.scale.set(1, 0.9, 1);
      leg.add(crease);
    });
    const shin = new THREE.Group();
    shin.position.y = -0.45;
    // Pantorrilla con gemelo y tobillo estrecho.
    const calf = latheLimb([
      [0.001, 0.03], [0.092, 0.02], [0.1, -0.1], [0.088, -0.2],
      [0.07, -0.31], [0.062, -0.38], [0.001, -0.39]
    ], jeans);
    calf.scale.z = 0.9;
    calf.position.z = -0.008;
    shin.add(calf);
    // Dobladillo del vaquero (vuelta clara) y calcetín.
    const cuffLeg = latheLimb([
      [0.001, 0.035], [0.07, 0.035], [0.074, 0.0], [0.068, -0.035],
      [0.001, -0.035]
    ], jeansDark);
    cuffLeg.position.y = -0.375;
    shin.add(cuffLeg);
    const sock = cyl(0.052, 0.048, 0.07, 0xf2f2f6, 0, -0.425, 0, 12,
      { material: sockMat });
    shin.add(sock);
    // Zapatilla: suela con banda, upper con puntera, talón, lengüeta
    // y cordones cruzados con ojales.
    const shoe = new THREE.Group();
    shoe.position.set(0, -0.475, 0.045);
    const sole = rbox(0.165, 0.052, 0.42, 0xf6f1e7, 0, 0.026, 0.03,
      { material: soleMat, radius: 0.024 });
    shoe.add(sole);
    const upper = rbox(0.15, 0.105, 0.36, 0xf2579b, 0, 0.1, 0.015,
      { material: shoeMat, radius: 0.05 });
    upper.rotation.x = 0.06;
    shoe.add(upper);
    const toe = ball(0.082, 0xf2579b, 0, 0.075, 0.19, { material: shoeMat });
    toe.scale.set(0.92, 0.68, 1.15);
    shoe.add(toe);
    const toeCap = ball(0.08, 0xffffff, 0, 0.062, 0.205, { material: laceMat });
    toeCap.scale.set(0.94, 0.55, 0.9);
    shoe.add(toeCap);
    const heel = rbox(0.145, 0.13, 0.1, 0xd63d84, 0, 0.11, -0.145,
      { material: shoeMat, radius: 0.04 });
    shoe.add(heel);
    // Cuello acolchado y lengüeta.
    const collar = new THREE.Mesh(
      new THREE.TorusGeometry(0.062, 0.026, 9, isHigh() ? 20 : 14), shoeMat);
    collar.position.set(0, 0.165, -0.055);
    collar.rotation.x = Math.PI / 2.25;
    collar.scale.set(1, 1.25, 1);
    shoe.add(collar);
    const tongue = rbox(0.095, 0.035, 0.19, 0xff7eb2, 0, 0.15, 0.045,
      { material: shoeMat, radius: 0.016 });
    tongue.rotation.x = -0.42;
    shoe.add(tongue);
    const tongueLabel = box(0.055, 0.012, 0.06, 0xffd166, 0, 0.185, -0.005,
      { material: laceMat, radius: 0.005 });
    tongueLabel.rotation.x = -0.42;
    shoe.add(tongueLabel);
    // Cordones cruzados (4 cruces) con ojales metálicos.
    for (let i = 0; i < 4; i += 1) {
      const z0 = -0.01 + i * 0.045;
      const y0 = 0.168 - i * 0.013;
      [-1, 1].forEach((side) => {
        const lace = tubeBetween(
          new THREE.Vector3(side * 0.052, y0, z0),
          new THREE.Vector3(-side * 0.052, y0 - 0.013, z0 + 0.045),
          0.0095, 0xffffff, { material: laceMat, segments: 6, taper: 1 });
        shoe.add(lace);
        const eyelet = ball(0.011, 0xd8d8e0, side * 0.06, y0 - 0.004, z0,
          { material: metalMat });
        eyelet.scale.y = 0.55;
        shoe.add(eyelet);
      });
    }
    // Lazo del cordón.
    [-1, 1].forEach((side) => {
      const bow = new THREE.Mesh(
        new THREE.TorusGeometry(0.032, 0.0085, 7, 16), laceMat);
      bow.position.set(side * 0.045, 0.19, -0.03);
      bow.rotation.set(0.5, side * 0.7, side * 0.5);
      bow.scale.set(1.25, 0.75, 1);
      shoe.add(bow);
    });
    shin.add(shoe);
    leg.add(shin);
    leg.userData.shin = shin;
    leg.userData.shoe = shoe;
    group.add(leg);
    return leg;
  });
  group.visible = false;
  scene.add(group);
  playerBody = group;
  return group;
}

// Partículas (Points con pool) y anillos de explosión.
const MAX_PARTICLES = 700;
let particleData = [];
function buildParticles() {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',
    new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3));
  geo.setAttribute('color',
    new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3));
  const material = new THREE.PointsMaterial({
    size: 0.22, vertexColors: true, transparent: true, opacity: 0.95,
    depthWrite: false, sizeAttenuation: true });
  particleSystem = new THREE.Points(geo, material);
  particleSystem.frustumCulled = false;
  scene.add(particleSystem);
  for (let i = 0; i < 14; i += 1) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.09, 8, 48),
      new THREE.MeshBasicMaterial({
        color: 0xff7b54, transparent: true, opacity: 0, depthWrite: false }));
    ring.rotation.x = Math.PI / 2;
    ring.visible = false;
    scene.add(ring);
    ringPool.push(ring);
  }
}
function burst(x, y, color, n) {
  if (!particleSystem) return;
  const count = n || 14;
  for (let i = 0; i < count; i += 1) {
    if (particleData.length >= MAX_PARTICLES) particleData.shift();
    const angle = Math.random() * Math.PI * 2;
    const speed = (60 + Math.random() * 220) * S;
    particleData.push({
      x: x * S, y: groundY(x, y) + 1 + Math.random() * 0.8, z: y * S,
      vx: Math.cos(angle) * speed,
      vy: 2.2 + Math.random() * 3.2,
      vz: Math.sin(angle) * speed,
      born: performance.now(), life: 550 + Math.random() * 500,
      color: new THREE.Color(color)
    });
  }
}

function effectiveQuality() {
  if (gfx.quality !== 'auto') return gfx.quality;
  const coarse = window.matchMedia &&
    window.matchMedia('(pointer: coarse)').matches;
  return (coarse || Math.min(window.innerWidth, window.innerHeight) < 560)
    ? 'low' : 'high';
}
let dynamicDprScale = 1;
function applyQuality() {
  if (!renderer) return;
  const quality = effectiveQuality();
  const baseDpr = quality === 'high' ? 2 : 1.5;
  renderer.setPixelRatio(
    Math.min(baseDpr, window.devicePixelRatio || 1) * dynamicDprScale);
  const shadowsChanged = renderer.shadowMap.enabled !== (quality === 'high');
  renderer.shadowMap.enabled = quality === 'high';
  if (sunLight) {
    sunLight.castShadow = quality === 'high';
    const size = quality === 'high' ? 2048 : 1024;
    if (sunLight.shadow.mapSize.x !== size) {
      sunLight.shadow.mapSize.set(size, size);
      if (sunLight.shadow.map) {
        sunLight.shadow.map.dispose();
        sunLight.shadow.map = null;
      }
    }
  }
  if (sunLight) sunLight.shadow.radius = quality === 'high' ? 4 : 1;
  // Anisotropía de todas las texturas procedurales según calidad.
  const maxAniso = renderer.capabilities.getMaxAnisotropy
    ? renderer.capabilities.getMaxAnisotropy() : 4;
  const aniso = quality === 'high' ? Math.min(12, maxAniso) : Math.min(2, maxAniso);
  textureRegistry.forEach((tex) => {
    if (tex.anisotropy !== aniso) {
      tex.anisotropy = aniso;
      tex.needsUpdate = true;
    }
  });
  if (shadowsChanged) {
    scene.traverse((node) => {
      if (node.isMesh && node.material) node.material.needsUpdate = true;
    });
  }
  resize3d();
}
function resize3d() {
  if (!renderer) return;
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera3d.aspect = window.innerWidth / window.innerHeight;
  camera3d.updateProjectionMatrix();
}
window.addEventListener('resize', resize3d);

function init3d() {
  try {
    renderer = new THREE.WebGLRenderer({
      canvas, antialias: effectiveQuality() === 'high', powerPreference: 'high-performance' });
  } catch (err) {
    webglFailed = true;
    els.webglError.hidden = false;
    return false;
  }
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  builtQuality = effectiveQuality();
  scene = new THREE.Scene();
  camera3d = new THREE.PerspectiveCamera(fov, 1, 0.05, 900);
  scene.add(camera3d);
  viewmodel = new THREE.Group();
  viewmodel.position.set(0.42, -0.4, -0.85);
  camera3d.add(viewmodel);
  buildSkyAndLights();
  buildTerrain();
  hubGroup = buildHub();
  buildMemeScreens();
  buildMemeMeshes();
  refreshZoneVisuals();
  buildFlyingPool();
  buildParticles();
  buildToolModels();
  buildPlayerBody();
  // Anillo de radio de recogida + sombra blanda del jugador.
  radiusRing = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 64),
    new THREE.MeshBasicMaterial({
      color: 0xffb020, transparent: true, opacity: 0.55, depthWrite: false }));
  radiusRing.rotation.x = Math.PI / 2;
  radiusRing.position.y = 0.12;
  scene.add(radiusRing);
  // Contorno pulsante del meme que recogerías con un clic (manos).
  manualRing = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.045, 8, 40),
    new THREE.MeshBasicMaterial({
      color: 0x7ee787, transparent: true, opacity: 0.95, depthWrite: false }));
  manualRing.visible = false;
  scene.add(manualRing);
  const blobTex = canvasTexture(256, 256, (g, w, h) => {
    const grad = g.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    grad.addColorStop(0, 'rgba(10,6,26,0.62)');
    grad.addColorStop(0.55, 'rgba(10,6,26,0.34)');
    grad.addColorStop(1, 'rgba(10,6,26,0)');
    g.fillStyle = grad; g.fillRect(0, 0, w, h);
  });
  blobShadow = new THREE.Mesh(new THREE.CircleGeometry(0.72, 28),
    new THREE.MeshBasicMaterial({
      map: blobTex, transparent: true, opacity: 0.85, depthWrite: false }));
  blobShadow.rotation.x = -Math.PI / 2;
  blobShadow.position.y = 0.06;
  scene.add(blobShadow);
  applyQuality();
  resize3d();
  window.__ml3dStarted = true;
  return true;
}

let walkCycle = 0;
let collectPulse = 0;
let lastBackpackCount = -1;
let swayX = 0;
let swayY = 0;
let prevYaw = 0;
let prevPitch = -0.06;
let frameTimeAvg = 16;
let qualityCheckTimer = 0;
function render3d(now, dt) {
  if (!renderer) return;
  const t = now / 1000;
  // Cámara en los ojos, con balanceo al andar y shake de explosiones.
  if (player.moving) walkCycle += dt * 9;
  const bobY = player.moving ? Math.abs(Math.sin(walkCycle)) * 0.055 : 0;
  const bobX = player.moving ? Math.sin(walkCycle) * 0.03 : 0;
  const right = lookRight();
  const shakeX = shake > 0 ? (Math.random() - 0.5) * shake * 0.012 : 0;
  const shakeY = shake > 0 ? (Math.random() - 0.5) * shake * 0.012 : 0;
  // Cámara sobre el relieve: suaviza la altura al subir/bajar y
  // sigue los pies en el salto sin temblor.
  const camTarget = player.h;
  player.camH += (camTarget - player.camH) *
    Math.min(1, dt * (player.grounded ? 10 : 22));
  if (Math.abs(camTarget - player.camH) < 0.002) player.camH = camTarget;
  camera3d.position.set(
    player.x * S + right.x * bobX + shakeX,
    player.camH + EYE + bobY + shakeY,
    player.y * S + right.y * bobX);
  const fwd = lookForward();
  tmpVec.set(
    camera3d.position.x + fwd.x * Math.cos(pitch),
    camera3d.position.y + Math.sin(pitch),
    camera3d.position.z + fwd.y * Math.cos(pitch));
  camera3d.lookAt(tmpVec);
  if (camera3d.fov !== fov) {
    camera3d.fov = fov;
    camera3d.updateProjectionMatrix();
  }
  // Viewmodel: herramienta actual con balanceo; mochila según llenado.
  const tool = Logic.currentTool(state);
  Object.entries(toolModels).forEach(([id, model]) => {
    model.visible = id === tool.id;
  });
  // Inercia suave: la herramienta se retrasa un poco al girar la vista.
  const yawDelta = clamp(yaw - prevYaw, -0.3, 0.3);
  const pitchDelta = clamp(pitch - prevPitch, -0.3, 0.3);
  prevYaw = yaw;
  prevPitch = pitch;
  swayX += (clamp(-yawDelta * 1.6, -0.09, 0.09) - swayX) * Math.min(1, dt * 9);
  swayY += (clamp(pitchDelta * 1.3, -0.07, 0.07) - swayY) * Math.min(1, dt * 9);
  // Pulso al recoger: la herramienta baja y se recupera.
  if (lastBackpackCount >= 0 && state.backpack.count > lastBackpackCount) {
    collectPulse = 1;
  }
  lastBackpackCount = state.backpack.count;
  collectPulse = Math.max(0, collectPulse - dt * 4.2);
  const pulse = Math.sin(collectPulse * Math.PI);
  handReachPulse = Math.max(0, handReachPulse - dt * 3.4);
  const reachAnim = Math.sin(handReachPulse * Math.PI);
  viewmodel.position.set(
    0.42 + (player.moving ? Math.sin(walkCycle) * 0.025 : 0) + swayX
      - reachAnim * 0.14,
    -0.4 + (player.moving ? Math.abs(Math.cos(walkCycle)) * 0.035
      : Math.sin(t * 1.8) * 0.008) + swayY - pulse * 0.045
      + reachAnim * 0.1,
    -0.85 + pulse * 0.05 - reachAnim * 0.3);
  viewmodel.rotation.z =
    (player.moving ? Math.sin(walkCycle) * 0.05 : 0) + swayX * 1.1;
  viewmodel.rotation.x = -pulse * 0.16 + swayY * 0.8 - reachAnim * 0.35;
  const accretion = toolModels.agujero &&
    toolModels.agujero.getObjectByName('accretion');
  if (accretion) accretion.rotation.z = t * 3.2;
  // Manos vivas: los dedos se cierran al recoger (a mano o con
  // herramienta) y hay micro-movimiento de respiración/pulso.
  const gripTighten = pulse * 0.32 + reachAnim * 0.85;
  handRigs.forEach((hand) => {
    if (!hand.parent || !hand.parent.visible) return;
    hand.userData.joints.forEach((joint) => {
      joint.rotation.x = joint.userData.baseCurl -
        gripTighten * joint.userData.curlWeight *
        (hand.userData.pose === 'open' ? 1 : 0.45);
    });
    const base = hand.userData.baseRotation;
    if (base) {
      hand.rotation.z = base.z +
        Math.sin(t * 1.7 + hand.userData.phase) * 0.018 +
        (player.moving ? Math.sin(walkCycle + hand.userData.phase) * 0.02 : 0);
      hand.rotation.x = base.x +
        Math.sin(t * 2.3 + hand.userData.phase) * 0.012 - reachAnim * 0.18;
    }
  });
  // Cuerpo visible al mirar abajo, con zancada al andar.
  if (playerBody) {
    const bodyOpacity = clamp((-pitch - 0.3) / 0.3, 0, 1);
    playerBody.visible = bodyOpacity > 0.02;
    if (playerBody.visible) {
      playerBodyMaterials.forEach((m) => { m.opacity = bodyOpacity; });
      // Ligeramente adelantado respecto a los ojos: se ve el frente
      // del pantalón sin que el torso tape la cámara.
      playerBody.position.set(
        player.x * S + fwd.x * 0.055, player.h + bobY * 0.5,
        player.y * S + fwd.y * 0.055);
      playerBody.rotation.y = Math.atan2(fwd.x, fwd.y);
      playerBody.rotation.z = player.moving
        ? Math.sin(walkCycle) * 0.035 : Math.sin(t * 1.4) * 0.006;
      playerLegs.forEach((leg, i) => {
        const phase = walkCycle + i * Math.PI;
        if (!player.grounded) {
          // En el salto: piernas recogidas y pies en punta.
          leg.rotation.x = i ? 0.34 : 0.52;
          leg.userData.shin.rotation.x = i ? 0.72 : 0.95;
          leg.userData.shoe.rotation.x = 0.55;
        } else if (player.moving) {
          leg.rotation.x = Math.sin(phase) * 0.6;
          leg.userData.shin.rotation.x =
            Math.max(0, -Math.sin(phase - 0.7)) * 0.9 + 0.05;
          // El pie se apoya plano y despega de puntera.
          leg.userData.shoe.rotation.x =
            -leg.rotation.x * 0.55 - leg.userData.shin.rotation.x * 0.35 +
            Math.max(0, Math.cos(phase)) * 0.28;
        } else {
          leg.rotation.x = i ? 0.055 : -0.055;
          leg.userData.shin.rotation.x = 0.045;
          leg.userData.shoe.rotation.x = 0;
        }
      });
    }
  }
  const packView = viewmodel.getObjectByName('backpack-view');
  if (packView) {
    const fill = clamp(state.backpack.count /
      Math.max(1, Logic.backpackCapacity(state)), 0, 1);
    packView.scale.setScalar(0.75 + fill * 0.55);
    packView.visible = state.backpack.count > 0;
  }
  // Anillo de recogida y sombra del jugador.
  radiusRing.position.x = player.x * S;
  radiusRing.position.y = groundY(player.x, player.y) + 0.14;
  radiusRing.position.z = player.y * S;
  if (radiusRing.userData.radius !== tool.radius) {
    radiusRing.userData.radius = tool.radius;
    radiusRing.geometry.dispose();
    radiusRing.geometry = new THREE.TorusGeometry(tool.radius * S, 0.05, 8, 72);
  }
  radiusRing.material.opacity = manualActive()
    ? 0.22 + Math.sin(t * 4) * 0.08
    : 0.4 + Math.sin(t * 4) * 0.16;
  radiusRing.material.color.set(manualActive() ? 0xffffff : 0xffb020);
  // Objetivo manual bajo la mira: contorno, mira y pista.
  manualTarget = manualActive() && !panelOpen && !memePopupOpen &&
    els.tutorial.hidden ? findManualTarget() : null;
  if (manualRing) {
    manualRing.visible = Boolean(manualTarget);
    if (manualTarget) {
      manualRing.position.set(manualTarget.x * S,
        manualTarget.groundH + DATA.COLLECTIBLE.hover +
          Math.sin(t * 2.4 + manualTarget.index * 1.7) * 0.07,
        manualTarget.y * S);
      manualRing.rotation.y = t * 2.2;
      const ringScale = (manualTarget.type === 'golden' ? 1.45 : 1) *
        (1 + Math.sin(t * 6) * 0.09);
      manualRing.scale.setScalar(ringScale);
      manualRing.material.color.set(
        backpackFree() > 0 ? 0x7ee787 : 0xff6b5e);
    }
  }
  els.crosshair.classList.toggle('target', Boolean(manualTarget));
  els.crosshair.classList.toggle('full',
    Boolean(manualTarget) && backpackFree() <= 0);
  if (els.manualHint) {
    const showHint = Boolean(manualTarget);
    els.manualHint.hidden = !showHint;
    if (showHint) {
      const coarse = window.matchMedia &&
        window.matchMedia('(pointer: coarse)').matches;
      els.manualHint.textContent = backpackFree() <= 0
        ? '🎒 Mochila llena: vuelve a 📰 La Redacción'
        : coarse ? '👆 Toca el meme para recogerlo'
          : '👆 Haz clic para recoger';
    }
  }
  blobShadow.position.x = player.x * S;
  blobShadow.position.y = groundY(player.x, player.y) + 0.07;
  blobShadow.position.z = player.y * S;
  const blobScale = 1 - bobY * 1.1;
  blobShadow.scale.set(blobScale, blobScale, 1);
  blobShadow.material.opacity = 0.85 - bobY * 2.2;
  // Sol siguiendo al jugador para sombras nítidas cerca.
  if (sunLight) {
    sunLight.position.set(player.x * S - 60, player.h + 85, player.y * S - 45);
    sunLight.target.position.set(player.x * S, player.h, player.y * S);
  }
  if (publishRing) {
    const pulse = 1 + Math.sin(t * 2.6) * 0.012;
    publishRing.scale.set(pulse, pulse, 1);
    publishRing.material.emissiveIntensity = 1.25 + Math.sin(t * 2.6) * 0.45;
  }
  if (hubGroup) {
    const dish = hubGroup.getObjectByName('dish');
    if (dish) dish.rotation.y = Math.sin(t * 0.35) * 0.9;
    const beacon = hubGroup.getObjectByName('beacon');
    if (beacon) beacon.material.emissiveIntensity = 1.2 + Math.sin(t * 5) * 1.1;
  }
  // Fichas-meme instanciadas: verticales, balanceo suave, giro
  // fijo por ficha con vaivén y ocultación al recoger. Las lejanas
  // no se actualizan cada frame (con 4.780 fichas se nota).
  for (const meme of memes) {
    if (!meme.mesh) continue;
    const gone = meme.taken || meme.flying;
    if (gone && meme.hidden3d) continue;
    if (!gone && meme.matrixSet && meme !== manualTarget &&
        dist2(player.x, player.y, meme.x, meme.y) > 1500 * 1500) continue;
    if (gone) {
      dummy.position.set(0, -50, 0);
      dummy.scale.setScalar(0.001);
      dummy.rotation.set(0, 0, 0);
      meme.hidden3d = true;
    } else {
      meme.hidden3d = false;
      const big = meme.type === 'golden' ? DATA.COLLECTIBLE.goldenScale
        : meme.type === 'explosive' ? DATA.COLLECTIBLE.explosiveScale : 1;
      dummy.position.set(
        meme.x * S,
        meme.groundH + DATA.COLLECTIBLE.hover * big +
          Math.sin(t * 2.4 + meme.index * 1.7) * 0.07,
        meme.y * S);
      dummy.rotation.set(
        Math.sin(t * 1.7 + meme.index * 2.3) * 0.1,
        meme.index * 2.399 + Math.sin(t * 1.3 + meme.index) * 0.35,
        Math.sin(t * 2.1 + meme.index * 1.3) * 0.06);
      dummy.scale.setScalar(big * (meme.type === 'golden'
        ? 1 + Math.sin(t * 5 + meme.index) * 0.08 : 1) *
        (meme === manualTarget ? 1.3 + Math.sin(t * 6) * 0.07 : 1));
    }
    dummy.updateMatrix();
    meme.mesh.setMatrixAt(meme.instanceId, dummy.matrix);
    if (meme.rimMesh) meme.rimMesh.setMatrixAt(meme.instanceId, dummy.matrix);
    meme.matrixSet = true;
  }
  memeMeshes.forEach((mesh) => { mesh.instanceMatrix.needsUpdate = true; });
  // Memes volando hacia el jugador (a la altura de la mochila).
  flyingPool.forEach((mesh, i) => {
    const f = flying[i];
    if (!f) { mesh.visible = false; return; }
    mesh.visible = true;
    mesh.material = flyingMaterial(f.meme);
    mesh.position.set(f.x * S,
      Math.max(groundY(f.x, f.y), player.h) + 1.05 + Math.sin(t * 9 + i) * 0.08,
      f.y * S);
    mesh.rotation.y = t * 7 + i;
    mesh.scale.setScalar(f.meme.type === 'golden' ? 1.4 : 1);
  });
  // Bots.
  ensureBotModels();
  botModels.forEach((model, i) => {
    const bot = bots[i];
    if (!bot) { model.visible = false; return; }
    model.visible = true;
    const isDrone = bot.type === 'dron';
    const hover = isDrone ? 2.3 + Math.sin(t * 3 + bot.phase) * 0.18 : 0;
    model.position.set(bot.x * S, groundY(bot.x, bot.y) + hover, bot.y * S);
    const dx = bot.x - model.userData.lastX;
    const dy = bot.y - model.userData.lastY;
    if (Math.hypot(dx, dy) > 0.4) {
      model.userData.heading = Math.atan2(dx, dy);
    }
    model.userData.lastX = bot.x;
    model.userData.lastY = bot.y;
    model.rotation.y = model.userData.heading;
    model.userData.spinners.forEach((spinner) => {
      if (isDrone) spinner.rotation.y += dt * 42;
      else spinner.rotation.x += dt * 6;
    });
    const cargoScale = bot.cargoCount > 0
      ? 0.55 + Math.min(1, bot.cargoCount / 16) * 0.75 : 0.001;
    if (model.userData.beacon) {
      model.userData.beacon.material.emissiveIntensity =
        1.1 + (Math.sin(t * 5.2 + bot.phase * 3) > 0.45 ? 1.7 : 0);
    }
    model.userData.cargo.scale.setScalar(cargoScale);
    model.userData.cargo.visible = bot.cargoCount > 0;
  });
  // Partículas.
  if (particleSystem) {
    const pos = particleSystem.geometry.attributes.position;
    const col = particleSystem.geometry.attributes.color;
    particleData = particleData.filter((p) => now - p.born < p.life);
    particleData.forEach((p, i) => {
      const age = (now - p.born) / 1000;
      pos.setXYZ(i, p.x + p.vx * age,
        Math.max(-1.5, p.y + p.vy * age - 4.4 * age * age),
        p.z + p.vz * age);
      col.setXYZ(i, p.color.r, p.color.g, p.color.b);
    });
    particleSystem.geometry.setDrawRange(0, particleData.length);
    pos.needsUpdate = true;
    col.needsUpdate = true;
  }
  // Anillos de explosión.
  rings = rings.filter((ring) => now - ring.born < 480);
  ringPool.forEach((mesh, i) => {
    const ring = rings[i];
    if (!ring) { mesh.visible = false; return; }
    const progress = (now - ring.born) / 480;
    mesh.visible = true;
    mesh.position.set(ring.x * S, groundY(ring.x, ring.y) + 0.7, ring.y * S);
    const scale = Math.max(0.1, ring.maxR * S * progress);
    mesh.scale.set(scale, scale, 1);
    mesh.material.color.set(ring.color);
    mesh.material.opacity = 0.85 * (1 - progress);
  });
  // Textos flotantes HTML proyectados.
  floaters = floaters.filter((f) => {
    if (now - f.born >= 1500) { f.node.remove(); return false; }
    return true;
  });
  floaters.forEach((f) => {
    const age = (now - f.born) / 1500;
    tmpVec.set(f.x * S, groundY(f.x, f.y) + 2.6 + age * 1.6, f.y * S).project(camera3d);
    const behind = tmpVec.z > 1;
    f.node.style.display = behind ? 'none' : 'block';
    if (!behind) {
      f.node.style.left = (tmpVec.x * 0.5 + 0.5) * window.innerWidth + 'px';
      f.node.style.top = (-tmpVec.y * 0.5 + 0.5) * window.innerHeight + 'px';
      f.node.style.opacity = String(1 - age);
    }
  });
  if (waterMesh) {
    waterMesh.material.map.offset.set(t * 0.008, t * 0.005);
    waterMesh.position.y = Terrain.WATER_Y + Math.sin(t * 0.7) * 0.07;
  }
  Object.values(terraceVisuals).forEach((visual, i) => {
    if (visual.arrow.visible) {
      visual.arrow.position.y = visual.topY + 3.1 + Math.sin(t * 2.4 + i * 2) * 0.28;
    }
  });
  updateMemeScreens(dt);
  // Ambiente vivo: humo, fogata, neón, mariposas, nubes, pájaros…
  for (let i = 0; i < ambientAnims.length; i += 1) ambientAnims[i](t, dt);
  drawMinimap();
  updateHubArrow();
  renderer.render(scene, camera3d);
  // Calidad automática: baja la resolución si el frame va justo.
  if (gfx.quality === 'auto' && dt > 0) {
    frameTimeAvg = frameTimeAvg * 0.95 + dt * 1000 * 0.05;
    qualityCheckTimer += dt;
    if (qualityCheckTimer > 2.5) {
      qualityCheckTimer = 0;
      if (frameTimeAvg > 26 && dynamicDprScale > 0.6) {
        dynamicDprScale = Math.max(0.6, dynamicDprScale - 0.15);
        applyQuality();
      } else if (frameTimeAvg < 13 && dynamicDprScale < 1) {
        dynamicDprScale = Math.min(1, dynamicDprScale + 0.15);
        applyQuality();
      }
    }
  }
}

// Minimapa 2D (canvas HTML) y flecha al hub en el HUD.
let minimapCache = null; // contornos/senderos: se calculan una vez
function drawMinimap() {
  const c = els.minimap;
  if (!c) return;
  if (!minimapCache) {
    minimapCache = {
      island: Terrain.contourPoints(
        (x, y) => Terrain.islandSDF(x, y), 0, 0, 96, 3400),
      zones: DATA.ZONES.map((zone) => {
        const center = Terrain.zoneCenter(zone);
        return Terrain.contourPoints(
          (x, y) => Terrain.zoneSDF(zone, x, y), center.x, center.y, 56, 1100);
      }),
      paths: Terrain.PATHS.map((path) => Terrain.pathSamples(path, 10))
    };
  }
  const g = c.getContext('2d');
  const w = c.width; const h = c.height;
  const minX = -2680; const maxX = 2820;
  const minY = -2020; const maxY = 2020;
  const sx = (x) => (x - minX) / (maxX - minX) * w;
  const sy = (y) => (y - minY) / (maxY - minY) * h;
  g.clearRect(0, 0, w, h);
  g.fillStyle = 'rgba(28,42,96,.82)'; // agua
  g.beginPath(); g.roundRect(0, 0, w, h, 12); g.fill();
  const trace = (points) => {
    g.beginPath();
    points.forEach((pt, i) => {
      if (i === 0) g.moveTo(sx(pt.x), sy(pt.y));
      else g.lineTo(sx(pt.x), sy(pt.y));
    });
    g.closePath();
  };
  // Isla orgánica.
  trace(minimapCache.island);
  g.fillStyle = '#5d8a52';
  g.fill();
  g.strokeStyle = 'rgba(255,240,200,.75)';
  g.lineWidth = 1.4;
  g.stroke();
  // Senderos curvos.
  g.strokeStyle = 'rgba(196,178,240,.85)';
  g.lineWidth = 2.4;
  minimapCache.paths.forEach((samples) => {
    g.beginPath();
    samples.forEach((pt, i) => {
      if (i === 0) g.moveTo(sx(pt.x), sy(pt.y));
      else g.lineTo(sx(pt.x), sy(pt.y));
    });
    g.stroke();
  });
  // Zonas-lóbulo con su color/estado.
  DATA.ZONES.forEach((zone, zoneIndex) => {
    const zs = state.zones[zone.id];
    const center = Terrain.zoneCenter(zone);
    trace(minimapCache.zones[zoneIndex]);
    g.fillStyle = zs.cleared ? 'rgba(126,231,135,.92)'
      : zs.unlocked ? 'hsla(' + zone.hue + ', 65%, 55%, .92)' : 'rgba(74,67,96,.94)';
    g.fill();
    g.strokeStyle = 'rgba(20,12,44,.55)';
    g.lineWidth = 1;
    g.stroke();
    g.font = '11px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(zs.unlocked ? zone.icon : '🔒', sx(center.x), sy(center.y));
  });
  // Terrazas con cofre sin cobrar.
  Terrain.TERRACES.forEach((terrace) => {
    const claimed = state.terracesClaimed &&
      state.terracesClaimed[terrace.zoneId];
    g.beginPath();
    g.arc(sx(terrace.x), sy(terrace.y),
      Math.max(4, sx(terrace.x + terrace.r) - sx(terrace.x)), 0, Math.PI * 2);
    g.fillStyle = claimed ? 'rgba(150,140,170,.55)' : 'rgba(255,209,102,.9)';
    g.fill();
    g.strokeStyle = '#8a5a00';
    g.lineWidth = 1.2;
    g.stroke();
    if (!claimed) {
      g.font = '10px system-ui, sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('🧰', sx(terrace.x), sy(terrace.y));
    }
  });
  // Rincones ocultos: solo los ya descubiertos explorando. Los
  // demás no dejan ni un «?» en el minimapa.
  (DATA.SECRETS || []).forEach((secret) => {
    if (!Logic.secretVisibleOnMinimap(state, secret.id)) return;
    const claimed = state.secretsClaimed && state.secretsClaimed[secret.id];
    g.beginPath();
    g.arc(sx(secret.x), sy(secret.y), 6, 0, Math.PI * 2);
    g.fillStyle = claimed ? 'rgba(150,140,170,.75)' : 'rgba(255,209,102,.95)';
    g.fill();
    g.strokeStyle = '#8a5a00'; g.lineWidth = 1.2; g.stroke();
    g.font = '9px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(secret.icon, sx(secret.x), sy(secret.y));
  });
  // Hub, bots y jugador con cono de visión.
  g.fillStyle = '#ffb020';
  g.strokeStyle = '#2b1a00'; g.lineWidth = 1.4;
  g.beginPath(); g.arc(sx(0), sy(0), 5, 0, Math.PI * 2); g.fill(); g.stroke();
  g.fillStyle = '#9fd8ff';
  bots.forEach((bot) => {
    g.beginPath(); g.arc(sx(bot.x), sy(bot.y), 2, 0, Math.PI * 2); g.fill();
  });
  const fwd = lookForward();
  g.fillStyle = 'rgba(255,255,255,.35)';
  g.beginPath();
  g.moveTo(sx(player.x), sy(player.y));
  g.arc(sx(player.x), sy(player.y), 16,
    Math.atan2(fwd.y, fwd.x) - 0.5, Math.atan2(fwd.y, fwd.x) + 0.5);
  g.closePath(); g.fill();
  g.fillStyle = '#fff';
  g.strokeStyle = '#ffb020'; g.lineWidth = 2;
  g.beginPath(); g.arc(sx(player.x), sy(player.y), 4.5, 0, Math.PI * 2);
  g.fill(); g.stroke();
}
function updateHubArrow() {
  const full = state.backpack.count >= Logic.backpackCapacity(state);
  els.hubArrow.hidden = !full;
  if (!full) return;
  const bearing = Math.atan2(DATA.HUB.x - player.x, -(DATA.HUB.y - player.y));
  let relative = bearing - yaw;
  while (relative > Math.PI) relative -= Math.PI * 2;
  while (relative < -Math.PI) relative += Math.PI * 2;
  els.hubArrow.style.transform =
    'translateX(-50%) rotate(' + relative + 'rad)';
}

// ---------- Radio Meme lokura (v0.10.0) ----------
// Canciones originales absurdas (js/songs.js, letras de agentes)
// cantadas con voz en assets/audio; el motor WebAudio procedural
// queda como respaldo si una canción no llevara audio.
// No suena hasta la primera interacción del jugador (autoplay) y
// se puede pausar, silenciar, saltar y apagar en Ajustes.
const radioPrefs = { enabled: true, volume: 0.55, muted: false, songId: null };
try {
  const saved = JSON.parse(window.localStorage.getItem('meme-lokura-radio') || '{}');
  if (typeof saved.enabled === 'boolean') radioPrefs.enabled = saved.enabled;
  if (Number.isFinite(saved.volume)) {
    radioPrefs.volume = Math.min(1, Math.max(0, saved.volume));
  }
  radioPrefs.muted = Boolean(saved.muted);
  if (typeof saved.songId === 'string') radioPrefs.songId = saved.songId;
} catch (err) { /* preferencias por defecto */ }
function saveRadioPrefs() {
  try { window.localStorage.setItem('meme-lokura-radio', JSON.stringify(radioPrefs)); }
  catch (err) { /* sin almacenamiento */ }
}
const radio = {
  ctx: null, master: null, noise: null, playing: false, started: false,
  song: null, events: [], eventIdx: 0, startAt: 0, beatDur: 0.5, audioEl: null,
  totalBeats: 0, timer: null, knownUnlocked: null
};
const midiFreq = (midi) => 440 * Math.pow(2, (midi - 69) / 12);
const SCALE_STEPS = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10]
};
function chordForBar(song, bar) {
  const prog = song.progression && song.progression.length
    ? song.progression : [1, 5, 6, 4];
  const degree = prog[bar % prog.length];
  const steps = SCALE_STEPS[song.mode] || SCALE_STEPS.major;
  const root = song.rootMidi - 12 + steps[(degree - 1) % 7] +
    (degree > 7 ? 12 : 0);
  const minorChord = song.mode === 'minor'
    ? [1, 4, 5].includes(degree) : [2, 3, 6].includes(degree);
  return { root, third: root + (minorChord ? 3 : 4), fifth: root + 7 };
}
function buildSongEvents(song) {
  const events = [];
  const totalBeats = Logic.songBeats(song);
  const bars = Math.ceil(totalBeats / 4);
  const style = song.style || {};
  (song.melody || []).forEach((note) => {
    events.push({ beat: note.beat, type: 'melody', midi: note.midi, dur: note.dur || 0.5 });
  });
  for (let bar = 0; bar < bars; bar += 1) {
    const chord = chordForBar(song, bar);
    const barBeat = bar * 4;
    events.push({ beat: barBeat, type: 'pad', midis: [chord.root + 12, chord.third + 12, chord.fifth + 12], dur: 4 });
    // Bajo según estilo.
    if (style.bassStyle === 'caminante') {
      [chord.root, chord.third, chord.fifth, chord.third + 12].forEach((midi, i) => {
        events.push({ beat: barBeat + i, type: 'bass', midi, dur: 0.9 });
      });
    } else if (style.bassStyle === 'sincopado') {
      [[0, chord.root], [0.75, chord.root], [1.5, chord.fifth],
       [2, chord.root], [2.75, chord.root + 12], [3.5, chord.fifth]
      ].forEach(([off, midi]) => {
        events.push({ beat: barBeat + off, type: 'bass', midi, dur: 0.42 });
      });
    } else { // octavas
      for (let i = 0; i < 8; i += 1) {
        events.push({ beat: barBeat + i * 0.5, type: 'bass',
          midi: chord.root + (i % 2 ? 12 : 0), dur: 0.42 });
      }
    }
    // Batería procedural por estilo (pasos de semicorchea).
    const drums = {
      pop: { kick: [0, 8], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
      chiptune: { kick: [0, 6, 8], snare: [4, 12], hat: [2, 6, 10, 14] },
      cumbia: { kick: [0, 6, 8, 14], snare: [4, 12], hat: [0, 3, 6, 8, 11, 14] },
      rock: { kick: [0, 8, 10], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
      'regueton-suave': { kick: [0, 6, 8, 14], snare: [3, 6, 11, 14], hat: [0, 2, 4, 6, 8, 10, 12, 14] },
      vals: { kick: [0], snare: [4, 8], hat: [0, 4, 8] }
    }[style.drums] || { kick: [0, 8], snare: [4, 12], hat: [0, 2, 4, 6, 8, 10, 12, 14] };
    Object.entries(drums).forEach(([kind, steps]) => {
      steps.forEach((step) => {
        events.push({ beat: barBeat + step * 0.25, type: kind });
      });
    });
  }
  events.sort((a, b) => a.beat - b.beat);
  return { events, totalBeats };
}
function radioEnsureContext() {
  if (radio.ctx) return true;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return false;
  radio.ctx = new AudioCtor();
  radio.master = radio.ctx.createGain();
  radioApplyVolume();
  const comp = radio.ctx.createDynamicsCompressor();
  radio.master.connect(comp);
  comp.connect(radio.ctx.destination);
  const len = radio.ctx.sampleRate * 0.5;
  radio.noise = radio.ctx.createBuffer(1, len, radio.ctx.sampleRate);
  const data = radio.noise.getChannelData(0);
  for (let i = 0; i < len; i += 1) data[i] = Math.random() * 2 - 1;
  return true;
}
function radioTone(time, midi, durSec, wave, peak, opts) {
  const ctx = radio.ctx;
  const osc = ctx.createOscillator();
  osc.type = wave || 'triangle';
  osc.frequency.value = midiFreq(midi);
  const gain = ctx.createGain();
  const attack = (opts && opts.attack) || 0.012;
  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(peak, time + attack);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.001, peak * 0.25),
    time + Math.max(attack + 0.03, durSec * 0.75));
  gain.gain.exponentialRampToValueAtTime(0.0008, time + durSec);
  let node = osc;
  if (opts && opts.lowpass) {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = opts.lowpass;
    osc.connect(filter);
    node = filter;
  }
  node.connect(gain);
  gain.connect(radio.master);
  if (opts && opts.vibrato) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.6;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 7; // cents: «voz» de blip con vibrato
    lfo.connect(lfoGain);
    lfoGain.connect(osc.detune);
    lfo.start(time);
    lfo.stop(time + durSec + 0.05);
  }
  osc.start(time);
  osc.stop(time + durSec + 0.05);
}
function radioNoiseHit(time, durSec, peak, filterType, freq) {
  const ctx = radio.ctx;
  const src = ctx.createBufferSource();
  src.buffer = radio.noise;
  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.value = freq;
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(peak, time);
  gain.gain.exponentialRampToValueAtTime(0.0008, time + durSec);
  src.connect(filter);
  filter.connect(gain);
  gain.connect(radio.master);
  src.start(time);
  src.stop(time + durSec + 0.02);
}
function radioScheduleEvent(event, time) {
  const song = radio.song;
  const style = song.style || {};
  if (event.type === 'melody') {
    const dur = Math.max(0.12, event.dur * radio.beatDur * 0.94);
    radioTone(time, event.midi, dur, style.wave || 'square', 0.16,
      { lowpass: 2600, vibrato: true });
    radioTone(time, event.midi + 12, dur, 'sine', 0.035, {});
  } else if (event.type === 'bass') {
    radioTone(time, event.midi, event.dur * radio.beatDur, 'triangle', 0.2,
      { lowpass: 700 });
  } else if (event.type === 'pad') {
    event.midis.forEach((midi) => {
      radioTone(time, midi, event.dur * radio.beatDur * 0.98, 'triangle', 0.028,
        { attack: 0.25, lowpass: 1800 });
    });
  } else if (event.type === 'kick') {
    const ctx = radio.ctx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(45, time + 0.12);
    gain.gain.setValueAtTime(0.32, time);
    gain.gain.exponentialRampToValueAtTime(0.0008, time + 0.16);
    osc.connect(gain);
    gain.connect(radio.master);
    osc.start(time);
    osc.stop(time + 0.2);
  } else if (event.type === 'snare') {
    radioNoiseHit(time, 0.14, 0.13, 'bandpass', 1800);
  } else if (event.type === 'hat') {
    radioNoiseHit(time, 0.05, 0.045, 'highpass', 7000);
  }
}
function radioCurrentBeat() {
  if (!radio.song) return 0;
  if (radio.audioEl) return radio.audioEl.currentTime / radio.beatDur;
  if (!radio.ctx) return 0;
  return (radio.ctx.currentTime - radio.startAt) / radio.beatDur;
}
function radioApplyVolume() {
  if (radio.master) {
    radio.master.gain.value = radioPrefs.muted ? 0 : radioPrefs.volume * 0.5;
  }
  if (radio.audioEl) {
    radio.audioEl.muted = radioPrefs.muted;
    radio.audioEl.volume = Math.min(1, radioPrefs.volume * 1.4);
  }
}
function radioUpdateBar() {
  if (!els.radioBar) return;
  els.radioBar.hidden = !SONGS.length;
  if (radio.song) {
    els.radioTitle.textContent = '📻 ' + radio.song.title +
      (radio.song.artist ? ' · ' + radio.song.artist : '');
  }
  els.radioPlay.textContent = radio.playing ? '⏸️' : '▶️';
  els.radioMute.textContent = radioPrefs.muted ? '🔇' : '🔊';
}
function radioUpdateLyric() {
  if (!radio.song || !els.radioLyric) return;
  const beat = radioCurrentBeat();
  let current = '';
  (radio.song.lyrics || []).forEach((line) => {
    if (line.beat <= beat) current = line.text;
  });
  if (els.radioLyric.textContent !== current) {
    els.radioLyric.textContent = current ? '🎤 ' + current : '';
  }
}
function radioScheduler() {
  if (!radio.playing) return;
  if (radio.audioEl) { // canción cantada: solo karaoke y rotación
    radioUpdateLyric();
    if (radio.audioEl.ended) radioNext(true);
    return;
  }
  if (!radio.ctx) return;
  const horizon = radio.ctx.currentTime + 0.32;
  while (radio.eventIdx < radio.events.length) {
    const event = radio.events[radio.eventIdx];
    const time = radio.startAt + event.beat * radio.beatDur;
    if (time > horizon) break;
    if (time >= radio.ctx.currentTime - 0.05) radioScheduleEvent(event, time);
    radio.eventIdx += 1;
  }
  radioUpdateLyric();
  if (radioCurrentBeat() >= radio.totalBeats + 0.5) {
    radioNext(true); // rotación de radio entre desbloqueadas
  }
}
function radioPlaySong(song) {
  if (!song || !radioEnsureContext()) return false;
  if (radio.ctx.state === 'suspended') radio.ctx.resume();
  if (radio.audioEl) { radio.audioEl.pause(); radio.audioEl = null; }
  const built = song.audio
    ? { events: [], totalBeats: Logic.songBeats(song) }
    : buildSongEvents(song);
  radio.song = song;
  radio.events = built.events;
  radio.totalBeats = built.totalBeats;
  radio.eventIdx = 0;
  radio.beatDur = 60 / (song.bpm || 120);
  radio.startAt = radio.ctx.currentTime + 0.08;
  radio.playing = true;
  radio.started = true;
  if (song.audio) { // versión cantada con voz (assets/audio)
    radio.audioEl = new Audio(song.audio);
    radio.audioEl.preload = 'auto';
    radioApplyVolume();
    radio.audioEl.play().catch(() => { /* se reintenta al interactuar */ });
  }
  radioPrefs.songId = song.id;
  saveRadioPrefs();
  if (radio.timer) clearInterval(radio.timer);
  radio.timer = setInterval(radioScheduler, 90);
  radioScheduler();
  radioUpdateBar();
  if (els.radioLyric) els.radioLyric.textContent = '';
  return true;
}
function radioUnlockedList() { return Logic.unlockedSongs(state, SONGS); }
function radioNext(auto) {
  const list = radioUnlockedList();
  if (!list.length) return;
  const idx = radio.song ? list.findIndex((s) => s.id === radio.song.id) : -1;
  const next = list[(idx + 1) % list.length];
  radioPlaySong(next);
  if (!auto) showTicker('📻 Ahora suena: «' + next.title + '»');
}
function radioStart() {
  if (!radioPrefs.enabled || radio.playing) return;
  const list = radioUnlockedList();
  if (!list.length) return;
  const preferred = list.find((s) => s.id === radioPrefs.songId) || list[0];
  if (radioPlaySong(preferred)) {
    showTicker('📻 Radio Meme lokura: «' + preferred.title + '»');
  }
}
function radioPauseToggle() {
  if (!radio.ctx || !radio.started) { radioStart(); return; }
  if (radio.playing) {
    radio.playing = false;
    if (radio.audioEl) radio.audioEl.pause();
    else radio.ctx.suspend();
  } else {
    radio.playing = true;
    if (radio.audioEl) radio.audioEl.play().catch(() => {});
    else radio.ctx.resume();
  }
  radioUpdateBar();
}
function radioSetMuted(muted) {
  radioPrefs.muted = muted;
  saveRadioPrefs();
  radioApplyVolume();
  radioUpdateBar();
}
function radioSetEnabled(enabled) {
  radioPrefs.enabled = enabled;
  saveRadioPrefs();
  if (!enabled && radio.ctx) {
    radio.playing = false;
    if (radio.audioEl) radio.audioEl.pause();
    else radio.ctx.suspend();
    radioUpdateBar();
  } else if (enabled) {
    radioStart();
  }
}
function checkSongUnlocks() {
  const unlocked = radioUnlockedList().map((s) => s.id);
  if (radio.knownUnlocked === null) {
    radio.knownUnlocked = unlocked;
    return;
  }
  unlocked.forEach((id) => {
    if (!radio.knownUnlocked.includes(id)) {
      const song = SONGS.find((s) => s.id === id);
      if (song) {
        toast('📻 ¡Nueva canción en la radio: «' + song.title + '»!');
        showTicker('🎵 Desbloqueada: «' + song.title + '» — dale al ⏭️');
      }
    }
  });
  radio.knownUnlocked = unlocked;
}
if (els.radioPlay) {
  els.radioPlay.addEventListener('click', () => {
    if (!radioPrefs.enabled) radioSetEnabled(true);
    else radioPauseToggle();
  });
  els.radioNext.addEventListener('click', () => {
    if (!radio.started) radioStart();
    else radioNext(false);
  });
  els.radioMute.addEventListener('click', () => radioSetMuted(!radioPrefs.muted));
  radioUpdateBar();
}
// Autoplay: la radio arranca tras la primera interacción real.
['pointerdown', 'keydown', 'touchstart'].forEach((type) => {
  window.addEventListener(type, () => radioStart(), { once: true, passive: true });
});

// ---------- HUD y objetivo ----------
function currentZoneInfo() {
  const secret = (DATA.SECRETS || []).find((entry) =>
    Logic.secretVisibleOnMinimap(state, entry.id) &&
    Math.hypot(player.x - entry.x, player.y - entry.y) < entry.r);
  if (secret) {
    return {
      title: secret.icon + ' ' + secret.name,
      detail: state.secretsClaimed[secret.id]
        ? 'cofre cobrado · vuelve la próxima temporada'
        : '🧰 cofre sin cobrar',
      progress: null
    };
  }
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
  const nearTerrace = Terrain.TERRACES.find((t) =>
    Math.hypot(player.x - t.x, player.y - t.y) < t.r + 260 &&
    !(state.terracesClaimed && state.terracesClaimed[t.zoneId]));
  if (nearTerrace && player.h < nearTerrace.baseH + 1.5) {
    return state.jumpUnlocked
      ? '⬆️ ¡Salta a la terraza y abre el cofre 🧰!'
      : '⬆️ Terraza con cofre 🧰: necesitas las 👟 Zapatillas con muelles (tienda)';
  }
  const nearSecret = (DATA.SECRETS || []).find((secret) =>
    !Logic.secretVisibleOnMinimap(state, secret.id) &&
    Math.hypot(player.x - secret.x, player.y - secret.y) < 620);
  if (nearSecret) {
    return '🧭 Hay algo curioso cerca… explora fuera del sendero';
  }
  if (!state.jumpUnlocked && state.risas >= DATA.JUMP_ABILITY.cost &&
      nearHub(player.x, player.y, DATA.HUB.publishRadius + 90)) {
    return '👟 Ya puedes comprar el salto en la tienda (😂 ' +
      fmt(DATA.JUMP_ABILITY.cost) + ')';
  }
  if (nearHub(player.x, player.y, DATA.HUB.publishRadius)) {
    const next = Logic.nextTool(state);
    if (next && state.risas >= next.cost) {
      return manualActive()
        ? '🛒 Compra la 🥅 Red cazamemes y se acabó el clic a clic'
        : '🛒 Puedes comprar: ' + next.icon + ' ' + next.name;
    }
    return manualActive()
      ? '👆 Sal a un campo y recoge memes 1 a 1 a mano (clic/toque)'
      : '🚶 Sal a un campo y recoge memes (WASD + ratón, o joystick + arrastrar)';
  }
  if (manualActive()) {
    const falta = Math.max(0,
      DATA.TOOLS[1].cost - state.risas - state.backpack.value);
    return '👆 A mano, 1 a 1: clic/toque en cada meme' +
      (falta > 0 ? ' · te faltan 😂 ' + fmt(falta) + ' para la 🥅 red'
        : ' · ya te da para la 🥅 red en La Redacción');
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

  const shopQuip = (kind) => {
    const pool = (HUMOR.SHOP_QUIPS && HUMOR.SHOP_QUIPS[kind]) || [];
    return pool.length ? pool[Math.floor(Math.random() * pool.length)] : '';
  };
  body.appendChild(el('h3', null, '🧰 Herramienta de recogida'));
  if (shopQuip('tools')) body.appendChild(el('p', 'hint', '💬 ' + shopQuip('tools')));
  const toolList = el('ul', 'shop-list');
  const tool = Logic.currentTool(state);
  const next = Logic.nextTool(state);
  if (next) {
    toolList.appendChild(shopButton(next.icon, next.name,
      next.description + (manualActive()
        ? ' Alcance a mano ' + DATA.MANUAL_COLLECT.reachMeters +
          ' m → radio automático ' + (next.radius * S).toFixed(1) + ' m.'
        : ' Radio ' + tool.radius + ' → ' + next.radius + '.'),
      costHtml(next.cost),
      !atHub || state.risas < next.cost,
      () => {
        const wasManual = manualActive();
        const result = Logic.buyTool(state);
        if (result.ok) {
          toast(wasManual
            ? '🥅 ¡Red cazamemes! Recogida automática: se acabó el clic a clic.'
            : '🧰 Nueva herramienta: ' + result.tool.icon + ' ' + result.tool.name);
          funnyTicker('buy', null, 0.8);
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
    (manualActive()
      ? ' (recogida manual 1 a 1, alcance ' +
        DATA.MANUAL_COLLECT.reachMeters + ' m, sin imán).'
      : ' (recogida automática, radio ' + tool.radius + ').')));

  body.appendChild(el('h3', null, '🦘 Habilidad'));
  const jumpList = el('ul', 'shop-list');
  const jumpDef = DATA.JUMP_ABILITY;
  if (state.jumpUnlocked) {
    jumpList.appendChild(shopButton(jumpDef.icon, jumpDef.name + ' (desbloqueado)',
      'Salta con Espacio (o el botón ⬆️ en móvil) y sube a las terrazas ' +
      'elevadas con cofre 🧰 que hay junto a tres zonas.',
      '<span class="shop-owned">✅</span>', true, () => {}));
  } else {
    jumpList.appendChild(shopButton(jumpDef.icon, jumpDef.name,
      jumpDef.description,
      costHtml(jumpDef.cost),
      !atHub || state.risas < jumpDef.cost,
      () => {
        const result = Logic.buyJump(state);
        if (result.ok) {
          toast('👟 ¡Salto desbloqueado! Pulsa Espacio (o el botón ⬆️) ' +
            'y busca las terrazas con cofre 🧰.');
          burst(player.x, player.y, '#7ee7ff', 30);
          refreshJumpButton();
          save(); renderShop(); updateHud();
        }
      }));
  }
  body.appendChild(jumpList);

  body.appendChild(el('h3', null, '⬆️ Mejoras'));
  if (shopQuip('upgrades')) body.appendChild(el('p', 'hint', '💬 ' + shopQuip('upgrades')));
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
          funnyTicker('buy', null, 0.6);
          save(); renderShop(); updateHud();
        }
      }));
  });
  body.appendChild(upgradeList);

  body.appendChild(el('h3', null, '🤖 Bots ayudantes (' + Logic.botsTotal(state) +
    '/' + DATA.MAX_BOTS + ')'));
  if (shopQuip('bots')) body.appendChild(el('p', 'hint', '💬 ' + shopQuip('bots')));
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
          funnyTicker('buy', null, 0.8);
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
        : fmt(zone.count) + ' memes · ' + fmt(zone.value) + ' risas/meme base'));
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
          refreshZoneVisuals();
          save(); renderZones(); updateHud();
        }
      });
      card.appendChild(btn);
    }
    body.appendChild(card);
  });

  body.appendChild(el('h3', null,
    '🧭 Rincones ocultos (' + Logic.secretsFoundCount(state) + '/' +
    (DATA.SECRETS || []).length + ' descubiertos)'));
  body.appendChild(el('p', 'hint',
    'La isla es más grande de lo que dice el minimapa: hay rincones ' +
    'que solo aparecen cuando los descubres explorando fuera de los ' +
    'senderos. Cada uno guarda un cofre por temporada.'));
  (DATA.SECRETS || []).forEach((secret) => {
    const found = Logic.secretVisibleOnMinimap(state, secret.id);
    const card = el('div', 'zone-card' + (found ? '' : ' locked'));
    card.appendChild(el('div', 'shop-name', found
      ? secret.icon + ' ' + secret.name
      : '❓ Rincón sin descubrir'));
    card.appendChild(el('div', 'shop-desc', found
      ? secret.description + (state.secretsClaimed[secret.id]
        ? ' Cofre cobrado esta temporada ✅'
        : ' 🧰 Cofre sin cobrar.')
      : secret.hint));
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

  body.appendChild(el('h3', null, '🃏 Tarjetas de memes reales (' +
    (state.memeCards || []).length + '/' + (DATA.MEME_CARDS || []).length + ')'));
  body.appendChild(el('p', 'hint',
    'Memes virales con licencia libre y recreaciones originales de ' +
    'formatos famosos. Las desbloqueadas aparecen en las pantallas ' +
    'de La Redacción y de cada zona.'));
  const cardGrid = el('div', 'meme-grid');
  (DATA.MEME_CARDS || []).forEach((card) => {
    const got = (state.memeCards || []).includes(card.id);
    const item = el('article', 'meme-card' + (got ? '' : ' locked'));
    if (got) {
      item.appendChild(cardMediaNode(card, false));
    } else {
      const placeholder = el('div', 'meme-card-placeholder', '🔒');
      item.appendChild(placeholder);
    }
    item.appendChild(el('div', 'badge-name', got ? card.name : 'Tarjeta por desbloquear'));
    item.appendChild(el('div', 'badge-desc',
      got ? card.description : '🔓 ' + cardHint(card) + '.'));
    if (got) item.appendChild(creditNode(card));
    cardGrid.appendChild(item);
  });
  body.appendChild(cardGrid);

  body.appendChild(el('h3', null, '💬 Frases coleccionables (' +
    state.phrases.length + '/' + DATA.PHRASES.length + ')'));
  const phraseList = el('ul', 'phrase-list');
  DATA.PHRASES.forEach((def) => {
    const got = state.phrases.includes(def.id);
    const item = el('li', 'phrase-item' + (got ? '' : ' locked'));
    item.appendChild(el('div', null,
      got ? def.text : 'Frase por desbloquear… sigue limpiando internet.'));
    // Media opcional (fase posterior: memes virales con atribución).
    if (got && def.media && def.media.src) {
      let mediaNode = null;
      if (def.media.type === 'video') {
        mediaNode = document.createElement('video');
        mediaNode.controls = true;
        mediaNode.playsInline = true;
        mediaNode.preload = 'metadata';
      } else if (def.media.type === 'image') {
        mediaNode = document.createElement('img');
        mediaNode.alt = def.media.alt || def.text;
        mediaNode.loading = 'lazy';
      }
      if (mediaNode) {
        mediaNode.src = def.media.src;
        mediaNode.className = 'phrase-media';
        item.appendChild(mediaNode);
      }
      if (def.media.credit) {
        const credit = el('div', 'phrase-credit');
        if (def.media.creditUrl) {
          const link = document.createElement('a');
          link.href = def.media.creditUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = def.media.credit;
          credit.appendChild(link);
        } else {
          credit.textContent = def.media.credit;
        }
        item.appendChild(credit);
      }
    }
    phraseList.appendChild(item);
  });
  body.appendChild(phraseList);

  renderRadioSettings(body);

  body.appendChild(el('h3', null, '📜 Créditos de memes'));
  body.appendChild(el('p', 'hint',
    'Imágenes y vídeos de Wikimedia Commons con licencia libre ' +
    '(dominio público, CC0, CC BY o CC BY-SA). Las tarjetas marcadas ' +
    'como recreación son arte original de Meme lokura inspirado en ' +
    'formatos virales, sin copiar la obra original.'));
  const creditList = el('ul', 'credit-list');
  (DATA.MEME_CARDS || []).forEach((card) => {
    const li = el('li', 'credit-item');
    li.appendChild(el('strong', null, card.name + ': '));
    li.appendChild(creditNode(card));
    creditList.appendChild(li);
  });
  body.appendChild(creditList);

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
    ['Tarjetas de memes', (state.memeCards || []).length + '/' + (DATA.MEME_CARDS || []).length],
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


function renderRadioSettings(body) {
  body.appendChild(el('h3', null, '📻 Radio Meme lokura'));
  body.appendChild(el('p', 'hint',
    'Canciones originales absurdas sintetizadas en tu dispositivo ' +
    '(sin archivos de audio). Se desbloquean jugando, suenan en ' +
    'rotación y la letra sale tipo karaoke en la barra de la radio.'));
  const actions = el('div', 'actions');
  const enabledLabel = el('label', 'gfx-label');
  const enabledCheck = document.createElement('input');
  enabledCheck.type = 'checkbox';
  enabledCheck.checked = radioPrefs.enabled;
  enabledCheck.addEventListener('change', () => {
    radioSetEnabled(enabledCheck.checked);
    renderSettings();
  });
  enabledLabel.appendChild(enabledCheck);
  enabledLabel.appendChild(document.createTextNode(' Radio activada'));
  actions.appendChild(enabledLabel);
  const volLabel = el('label', 'gfx-label', 'Volumen ');
  const volRange = document.createElement('input');
  volRange.type = 'range';
  volRange.min = '0'; volRange.max = '1'; volRange.step = '0.05';
  volRange.value = String(radioPrefs.volume);
  volRange.addEventListener('input', () => {
    radioPrefs.volume = Number(volRange.value);
    saveRadioPrefs();
    radioApplyVolume();
  });
  volLabel.appendChild(volRange);
  actions.appendChild(volLabel);
  const muteBtn = el('button', 'btn', radioPrefs.muted ? '🔇 Silenciada' : '🔊 Silenciar');
  muteBtn.type = 'button';
  muteBtn.addEventListener('click', () => {
    radioSetMuted(!radioPrefs.muted);
    renderSettings();
  });
  actions.appendChild(muteBtn);
  const nextBtn = el('button', 'btn', '⏭️ Siguiente canción');
  nextBtn.type = 'button';
  nextBtn.addEventListener('click', () => {
    if (!radioPrefs.enabled) radioSetEnabled(true);
    else if (!radio.started) radioStart();
    else radioNext(false);
  });
  actions.appendChild(nextBtn);
  body.appendChild(actions);

  const list = el('ul', 'song-list');
  SONGS.forEach((song) => {
    const unlocked = Logic.songUnlocked(state, song);
    const li = el('li', 'song-item' + (unlocked ? '' : ' locked'));
    li.appendChild(el('div', 'badge-name',
      (unlocked ? '🎵 ' : '🔒 ') + song.title +
      (song.artist ? ' · ' + song.artist : '')));
    li.appendChild(el('div', 'badge-desc', unlocked
      ? (song.description || '')
      : '🔓 ' + cardHint(song.unlock) + '.'));
    if (unlocked) {
      const playBtn = el('button', 'btn', '▶️ Ponerla ahora');
      playBtn.type = 'button';
      playBtn.style.marginTop = '.4rem';
      playBtn.addEventListener('click', () => {
        radioPrefs.enabled = true;
        saveRadioPrefs();
        radioPlaySong(song);
        showTicker('📻 Ahora suena: «' + song.title + '»');
      });
      li.appendChild(playBtn);
      const details = document.createElement('details');
      const summary = document.createElement('summary');
      summary.textContent = '🎤 Letra completa';
      details.appendChild(summary);
      (song.lyrics || []).forEach((line) => {
        details.appendChild(el('div', null, line.text));
      });
      li.appendChild(details);
    }
    list.appendChild(li);
  });
  body.appendChild(list);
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

  body.appendChild(el('h3', null, '🖥️ Gráficos y cámara'));
  body.appendChild(el('p', 'hint',
    'Primera persona: haz clic en el mundo para capturar el ratón y ' +
    'mirar (Esc lo suelta); en móvil, joystick a la izquierda y ' +
    'arrastra a la derecha para mirar. La rueda del ratón ajusta el zoom. ' +
    (manualActive()
      ? 'Con las 👐 manos recoges 1 a 1: clic (ratón capturado) o ' +
        'toque corto sobre cada meme a alcance; la 🥅 red automatiza. '
      : '') +
    (state.jumpUnlocked
      ? 'Salto: Espacio o botón ⬆️ en móvil.'
      : 'El salto se desbloquea en la tienda con las 👟 Zapatillas con muelles.')));
  const gfxActions = el('div', 'actions');
  const qualityLabel = el('label', 'gfx-label', 'Calidad gráfica ');
  const qualitySelect = document.createElement('select');
  qualitySelect.className = 'gfx-select';
  [['auto', 'Automática'], ['high', 'Alta (sombras)'], ['low', 'Baja (fluido)']]
    .forEach(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      option.selected = gfx.quality === value;
      qualitySelect.appendChild(option);
    });
  qualitySelect.addEventListener('change', () => {
    gfx.quality = qualitySelect.value;
    dynamicDprScale = 1;
    saveGfx();
    applyQuality();
    toast('🖥️ Calidad gráfica: ' +
      qualitySelect.options[qualitySelect.selectedIndex].textContent +
      (builtQuality && effectiveQuality() !== builtQuality
        ? ' · las texturas se regeneran al recargar' : ''));
  });
  qualityLabel.appendChild(qualitySelect);
  gfxActions.appendChild(qualityLabel);
  const invertLabel = el('label', 'gfx-label');
  const invertCheck = document.createElement('input');
  invertCheck.type = 'checkbox';
  invertCheck.checked = gfx.invertY;
  invertCheck.addEventListener('change', () => {
    gfx.invertY = invertCheck.checked;
    saveGfx();
  });
  invertLabel.appendChild(invertCheck);
  invertLabel.appendChild(document.createTextNode(' Invertir eje Y'));
  gfxActions.appendChild(invertLabel);
  const sensLabel = el('label', 'gfx-label', 'Sensibilidad ');
  const sensRange = document.createElement('input');
  sensRange.type = 'range';
  sensRange.min = '0.4';
  sensRange.max = '2';
  sensRange.step = '0.1';
  sensRange.value = String(gfx.sensitivity);
  sensRange.addEventListener('input', () => {
    gfx.sensitivity = Number(sensRange.value);
    saveGfx();
  });
  sensLabel.appendChild(sensRange);
  gfxActions.appendChild(sensLabel);
  body.appendChild(gfxActions);

  body.appendChild(el('h3', null, '📜 Créditos de memes'));
  body.appendChild(el('p', 'hint',
    'Las tarjetas usan imágenes y vídeos con licencia libre de ' +
    'Wikimedia Commons (atribución en cada tarjeta) y recreaciones ' +
    'originales de formatos virales. Lista completa en Colección.'));
  const creditsActions = el('div', 'actions');
  const creditsBtn = el('button', 'btn', 'Ver tarjetas y créditos');
  creditsBtn.type = 'button';
  creditsBtn.addEventListener('click', () => openPanel('collection'));
  creditsActions.appendChild(creditsBtn);
  body.appendChild(creditsActions);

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
  privacy.innerHTML = 'Meme lokura v0.10.0 (en desarrollo) · <a href="privacy.html">Política de privacidad</a>';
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
  exitPointerLock();
  panelOpen = name;
  els.panelTitle.textContent = PANELS[name].title;
  els.panel.hidden = false;
  PANELS[name].render();
  updateLookHint();
}
function closePanel() {
  panelOpen = null;
  els.panel.hidden = true;
  updateLookHint();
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
els.memePopupClose.addEventListener('click', closeMemePopup);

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
  const clamped = Terrain.clampToIsland(player.x, player.y);
  player.x = clamped.x;
  player.y = clamped.y;
  player.h = Terrain.heightAt(player.x, player.y);
  player.camH = player.h;
  player.vH = 0;
  player.grounded = true;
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
  refreshMemeScreens();
  refreshTerraces();
  refreshSecrets();
  refreshJumpButton();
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
}
{
  const clamped = Terrain.clampToIsland(player.x, player.y);
  player.x = clamped.x;
  player.y = clamped.y;
  player.h = Terrain.heightAt(player.x, player.y);
  player.camH = player.h;
}
refreshJumpButton();
buildWorld();
syncBotFleet();
init3d();
updateLookHint();
const offline = Logic.applyOfflineEarnings(state, Date.now());
if (offline.gained >= 1 && offline.secondsAway >= 60) {
  buildWorld(); // los bots retiraron memes de los campos
  setTimeout(() => toast('🤖 Mientras no estabas, tus bots publicaron ' +
    fmt(offline.memes) + ' memes: +' + fmt(offline.gained) + ' risas.'), 700);
}
try {
  if (state.tutorialSeen && !window.localStorage.getItem('meme-lokura-v030-seen')) {
    window.localStorage.setItem('meme-lokura-v030-seen', '1');
    setTimeout(() => toast('👀 ¡Meme lokura ahora es 3D en primera persona! ' +
      'WASD + ratón para mirar (clic en el mundo); en móvil, joystick + arrastrar.'), 600);
  }
} catch (err) { /* sin almacenamiento */ }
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
  updateLookHint();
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
    updateHumor(dt);
  }
  shake = Math.max(0, shake - dt * 26);
  render3d(now, dt);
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

