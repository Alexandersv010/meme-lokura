/*
 * Meme lokura v0.4.0 — mundo 3D en primera persona (Three.js).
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
  crosshair: $('crosshair'), floaters: $('floaters'),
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
        claimedBy: null,
        mesh: null, instanceId: -1, hidden3d: false
      };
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
  return DATA.ZONES.find((z) =>
    x >= z.x && x <= z.x + z.w && y >= z.y && y <= z.y + z.h) || null;
}
function inLockedZone(x, y) {
  const zone = zoneAt(x, y);
  return Boolean(zone && !state.zones[zone.id].unlocked);
}
const nearHub = (x, y, radius) =>
  dist2(x, y, DATA.HUB.x, DATA.HUB.y) <= radius * radius;

// ---------- Jugador y mirada en primera persona ----------
const player = { x: state.player.x, y: state.player.y, vx: 0, vy: 0, moving: false };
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
  if (k === 'e') togglePanel('shop');
  if (k === 'm' || k === 'tab') { event.preventDefault(); togglePanel('zones'); }
});
window.addEventListener('keyup', (event) => keysDown.delete(event.key.toLowerCase()));
window.addEventListener('blur', () => keysDown.clear());

// Entrada táctil/ratón sin peleas:
// - Ratón: clic en el mundo = pointer lock para mirar; arrastrar
//   también mira (respaldo si el navegador no da pointer lock).
// - Táctil: mitad izquierda = joystick de movimiento; mitad
//   derecha = arrastrar para mirar. Cada dedo, su puntero.
let joyPointerId = null;
let joyOrigin = null;
let joyVector = { x: 0, y: 0 };
let lookPointerId = null;
let lookLast = null;
let mouseDownAt = null;
let mouseDragged = false;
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
    els.joystick.hidden = false;
    els.joystick.style.left = event.clientX + 'px';
    els.joystick.style.top = event.clientY + 'px';
    els.joystickKnob.style.transform = 'translate(-50%, -50%)';
  } else if (lookPointerId === null) {
    lookPointerId = event.pointerId;
    lookLast = { x: event.clientX, y: event.clientY };
  } else {
    return;
  }
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', (event) => {
  if (event.pointerId === joyPointerId && joyOrigin) {
    let dx = event.clientX - joyOrigin.x;
    let dy = event.clientY - joyOrigin.y;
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
    applyLook(dx, dy, event.pointerType === 'mouse' ? 1.15 : 1.7);
  }
});
function endPointer(event) {
  if (event.pointerId === joyPointerId) {
    joyPointerId = null; joyOrigin = null; joyVector = { x: 0, y: 0 };
    els.joystick.hidden = true;
  }
  if (event.pointerId === lookPointerId) {
    const wasMouseClick = event.pointerType === 'mouse' && !mouseDragged &&
      event.type === 'pointerup';
    lookPointerId = null; lookLast = null; mouseDownAt = null;
    if (wasMouseClick && !panelOpen && !memePopupOpen && els.tutorial.hidden && !isLocked() &&
        canvas.requestPointerLock) {
      try {
        const promise = canvas.requestPointerLock();
        if (promise && promise.catch) promise.catch(() => { /* arrastrar también mira */ });
      } catch (err) { /* arrastrar también mira */ }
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
function drawRecreation(g, w, h, kind) {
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
  if (kind === 'drake') {
    g.fillStyle = '#e8b64c'; g.fillRect(0, 0, w, h / 2);
    g.fillStyle = '#f7d774'; g.fillRect(0, h / 2, w, h / 2);
    person(w * 0.28, h * 0.22, 1, '#3a6ea5', '🙄');
    person(w * 0.28, h * 0.72, 1, '#3a6ea5', '😏');
    label('✋ Lo de siempre', w * 0.68, h * 0.25, 34, '#5a3a00');
    label('👉 ¡Lo nuevo!', w * 0.68, h * 0.75, 38, '#5a3a00');
  } else if (kind === 'esto-bien') {
    g.fillStyle = '#7a2d12'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i += 1) {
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
function recreationCanvas(kind, w, h) {
  const c = document.createElement('canvas');
  c.width = w || 512; c.height = h || 384;
  drawRecreation(c.getContext('2d'), c.width, c.height, kind);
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
    const c = recreationCanvas(card.recreation, 512, 384);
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
  refreshZoneVisuals();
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
          setTimeout(maybeGoldenVideoPopup, 900);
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
  const input = (panelOpen || memePopupOpen || !els.tutorial.hidden) ? { x: 0, y: 0 } : inputVector();
  const speed = Logic.playerSpeed(state);
  player.vx = input.x * speed;
  player.vy = input.y * speed;
  player.moving = input.x !== 0 || input.y !== 0;
  const margin = 20;
  // El edificio de La Redacción es sólido (11×8 m en el centro-norte).
  const inBuilding = (x, y) => x > -235 && x < 235 && y > -145 && y < 45;
  const nextX = clamp(player.x + player.vx * dt, DATA.WORLD.minX, DATA.WORLD.maxX);
  if (!inLockedZone(nextX + Math.sign(player.vx) * margin, player.y) &&
      !inBuilding(nextX, player.y)) player.x = nextX;
  const nextY = clamp(player.y + player.vy * dt, DATA.WORLD.minY, DATA.WORLD.maxY);
  if (!inLockedZone(player.x, nextY + Math.sign(player.vy) * margin) &&
      !inBuilding(player.x, nextY)) player.y = nextY;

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

function canvasTexture(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
// Textura de orbe: fondo blanco (se tiñe con el color de instancia)
// y la cara emoji en dos lados de la esfera.
function faceTexture(face) {
  return canvasTexture(256, 128, (g) => {
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, 256, 128);
    g.font = '74px system-ui, "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(face, 64, 68);
    g.fillText(face, 192, 68);
  });
}
function signTexture(lines, bg, fg) {
  return canvasTexture(512, 256, (g, w, h) => {
    g.fillStyle = bg;
    g.beginPath();
    g.roundRect(6, 6, w - 12, h - 12, 36);
    g.fill();
    g.lineWidth = 10; g.strokeStyle = fg; g.stroke();
    g.fillStyle = fg;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    lines.forEach((line, i) => {
      g.font = (i === 0 ? '800 64px' : '600 40px') + ' system-ui, sans-serif';
      g.fillText(line, w / 2, h / 2 + (i - (lines.length - 1) / 2) * 72);
    });
  });
}

const mat = (color, opts) => new THREE.MeshStandardMaterial(
  Object.assign({ color, roughness: 0.85, metalness: 0.02 }, opts || {}));
function box(w, h, d, color, x, y, z, opts) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, opts));
  mesh.position.set(x || 0, y || 0, z || 0);
  mesh.castShadow = true; mesh.receiveShadow = true;
  return mesh;
}
function cyl(rt, rb, h, color, x, y, z, seg) {
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(rt, rb, h, seg || 14), mat(color));
  mesh.position.set(x || 0, y || 0, z || 0);
  mesh.castShadow = true; mesh.receiveShadow = true;
  return mesh;
}
function ball(r, color, x, y, z, opts) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 18, 14), mat(color, opts));
  mesh.position.set(x || 0, y || 0, z || 0);
  mesh.castShadow = true;
  return mesh;
}

function buildSkyAndLights() {
  const skyTex = canvasTexture(16, 256, (g, w, h) => {
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, '#2b1a6e');
    grad.addColorStop(0.45, '#6a4fd0');
    grad.addColorStop(0.75, '#e08bd0');
    grad.addColorStop(1, '#ffd9a0');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
  });
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(420, 24, 16),
    new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false }));
  scene.add(sky);
  // Sol y nubes low-poly decorativas.
  const sunBall = new THREE.Mesh(new THREE.SphereGeometry(14, 20, 16),
    new THREE.MeshBasicMaterial({ color: 0xffe9a8, fog: false }));
  sunBall.position.set(-190, 130, -260);
  scene.add(sunBall);
  const cloudMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, roughness: 1, transparent: true, opacity: 0.88, fog: false });
  const rng = mulberry32(99);
  for (let i = 0; i < 16; i += 1) {
    const cloud = new THREE.Group();
    const puffs = 3 + Math.floor(rng() * 3);
    for (let p = 0; p < puffs; p += 1) {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(4 + rng() * 5, 12, 10), cloudMat);
      puff.position.set(p * 5 - puffs * 2.5, rng() * 2, rng() * 3);
      puff.scale.y = 0.55;
      cloud.add(puff);
    }
    const angle = rng() * Math.PI * 2;
    cloud.position.set(Math.cos(angle) * 260, 55 + rng() * 45, Math.sin(angle) * 260);
    scene.add(cloud);
  }
  scene.fog = new THREE.Fog(0xc9a8e8, 90, 340);
  scene.add(new THREE.HemisphereLight(0xd8ccff, 0x4a3577, 0.95));
  sunLight = new THREE.DirectionalLight(0xfff1d6, 2.1);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.left = -55;
  sunLight.shadow.camera.right = 55;
  sunLight.shadow.camera.top = 55;
  sunLight.shadow.camera.bottom = -55;
  sunLight.shadow.camera.near = 1;
  sunLight.shadow.camera.far = 260;
  sunLight.shadow.bias = -0.0006;
  scene.add(sunLight);
  scene.add(sunLight.target);
}

function groundPlane(w, d, color, x, z, y) {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat(color, { roughness: 1 }));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, y || 0, z);
  mesh.receiveShadow = true;
  scene.add(mesh);
  return mesh;
}

function buildTerrain() {
  const W = DATA.WORLD;
  groundPlane((W.maxX - W.minX) * S + 90, (W.maxY - W.minY) * S + 90,
    0x241448, 0, 0, -0.08);
  // Pasillos en cruz.
  groundPlane((W.maxX - W.minX) * S, 600 * S, 0x3a2680, 0, 0, -0.02);
  groundPlane(720 * S, (W.maxY - W.minY) * S, 0x3a2680, 0, 0, -0.01);
  // Baldosas decorativas del pasillo (instanciadas).
  const tileGeo = new THREE.BoxGeometry(2.2, 0.06, 2.2);
  const tiles = [];
  for (let x = W.minX + 90; x < W.maxX; x += 180) tiles.push([x, 0]);
  for (let y = W.minY + 90; y < W.maxY; y += 180) if (Math.abs(y) > 200) tiles.push([0, y]);
  const tileMesh = new THREE.InstancedMesh(tileGeo, mat(0x4a33a0), tiles.length);
  tiles.forEach(([x, y], i) => {
    dummy.position.copy(to3(x, y, 0.02));
    dummy.rotation.set(0, (i % 2) * Math.PI / 4, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    tileMesh.setMatrixAt(i, dummy.matrix);
  });
  tileMesh.receiveShadow = true;
  scene.add(tileMesh);

  DATA.ZONES.forEach((zone) => {
    const cx = (zone.x + zone.w / 2) * S;
    const cz = (zone.y + zone.h / 2) * S;
    const ground = groundPlane(zone.w * S, zone.h * S, 0x555555, cx, cz, 0);
    // Marco de la zona.
    const frameMat = mat(hslColor(zone.hue, 0.65, 0.55), { emissive: hslColor(zone.hue, 0.7, 0.18) });
    const fw = zone.w * S; const fd = zone.h * S;
    [[fw, 0.35, 0, -fd / 2], [fw, 0.35, 0, fd / 2],
     [0.35, fd, -fw / 2, 0], [0.35, fd, fw / 2, 0]].forEach(([w, d, ox, oz]) => {
      const edge = new THREE.Mesh(new THREE.BoxGeometry(w, 0.35, d), frameMat);
      edge.position.set(cx + ox, 0.17, cz + oz);
      edge.receiveShadow = true;
      scene.add(edge);
    });
    // Barrera translúcida + cartel de candado (solo si bloqueada).
    const barrier = new THREE.Group();
    const wallMat = new THREE.MeshStandardMaterial({
      color: 0x8f7bd8, transparent: true, opacity: 0.22,
      roughness: 0.3, side: THREE.DoubleSide, depthWrite: false });
    [[fw, 0, -fd / 2, 0], [fw, 0, fd / 2, 0],
     [fd, -fw / 2, 0, Math.PI / 2], [fd, fw / 2, 0, Math.PI / 2]]
      .forEach(([len, ox, oz, rot]) => {
        const wall = new THREE.Mesh(new THREE.PlaneGeometry(len, 4.6), wallMat);
        wall.position.set(cx + ox, 2.3, cz + oz);
        wall.rotation.y = rot;
        barrier.add(wall);
      });
    const lockSign = new THREE.Sprite(new THREE.SpriteMaterial({
      map: signTexture(['🔒 ' + zone.name, 'Necesitas una 🔑 llave viral'],
        'rgba(27,16,53,0.92)', '#ffd166'),
      transparent: true, depthWrite: false }));
    lockSign.scale.set(13, 6.5, 1);
    // Hacia el hub desde el centro de la zona.
    lockSign.position.set(cx * 0.82, 6.4, cz * 0.82);
    barrier.add(lockSign);
    scene.add(barrier);
    // Cartel con el nombre en la esquina cercana al hub.
    const signX = (zone.x + (zone.x < 0 ? zone.w - 130 : 130)) * S;
    const signZ = (zone.y + (zone.y < 0 ? zone.h - 60 : 60)) * S;
    const sign = new THREE.Group();
    sign.add(cyl(0.09, 0.09, 3.4, 0x5a4632, -1.6, 1.7, 0));
    sign.add(cyl(0.09, 0.09, 3.4, 0x5a4632, 1.6, 1.7, 0));
    const board = new THREE.Mesh(new THREE.BoxGeometry(5.6, 2.2, 0.18),
      new THREE.MeshStandardMaterial({
        map: signTexture([zone.icon + ' ' + zone.name], '#2b1a52', '#ffffff'),
        roughness: 0.8 }));
    board.position.y = 3.6;
    board.castShadow = true;
    sign.add(board);
    sign.position.set(signX, 0, signZ);
    sign.lookAt(0, 0, 0);
    scene.add(sign);
    zoneVisuals[zone.id] = {
      ground, barrier, frameMat,
      baseColor: hslColor(zone.hue, 0.5, 0.34)
    };
    buildZoneDecor(zone);
  });
  buildFencesAndTrees();
}

function buildZoneDecor(zone) {
  const rng = mulberry32(zone.seed * 7 + 5);
  const group = new THREE.Group();
  const accent = hslColor(zone.hue, 0.65, 0.55);
  const n = 26;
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
      // Tablón de anuncios con papeles.
      prop.add(cyl(0.08, 0.08, 2.2, 0x5a4632, 0, 1.1, 0));
      prop.add(box(1.7, 1.15, 0.12, 0x8a6a42, 0, 2.0, 0));
      prop.add(box(0.5, 0.65, 0.05, 0xfff6dd, -0.4, 2.05, 0.09));
      prop.add(box(0.5, 0.65, 0.05, 0xd8ecff, 0.42, 1.95, 0.09));
    } else if (zone.id === 'whatsapp') {
      // Burbuja de chat verde con cola.
      const bubble = ball(0.85, 0x2fbf71, 0, 1.5, 0);
      bubble.scale.set(1.25, 0.85, 0.55);
      prop.add(bubble);
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.32, 0.7, 10), mat(0x2fbf71));
      tail.position.set(-0.7, 0.85, 0);
      tail.rotation.z = 0.7;
      tail.castShadow = true;
      prop.add(tail);
      prop.add(cyl(0.07, 0.07, 0.9, 0x3c5a44, 0, 0.45, 0));
    } else if (zone.id === 'parati') {
      // Pantalla vertical de móvil con brillo.
      prop.add(box(1.15, 2.3, 0.16, 0x1c1c26, 0, 1.5, 0));
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 2.05),
        new THREE.MeshStandardMaterial({
          color: accent, emissive: accent, emissiveIntensity: 0.75, roughness: 0.4 }));
      screen.position.set(0, 1.5, 0.1);
      prop.add(screen);
      prop.add(cyl(0.07, 0.07, 0.5, 0x333344, 0, 0.25, 0));
    } else {
      // Foco de directo sobre trípode.
      prop.add(cyl(0.06, 0.06, 2.4, 0x2c2c38, 0, 1.2, 0));
      prop.add(box(0.85, 0.6, 0.9, 0x22222e, 0, 2.6, 0));
      const lens = cyl(0.22, 0.26, 0.35, 0xff4757, 0, 2.6, 0.6);
      lens.rotation.x = Math.PI / 2;
      prop.add(lens);
      const lamp = ball(0.16, 0xffe9a8, 0.55, 3.05, 0,
        { emissive: 0xffc94d, emissiveIntensity: 1.6 });
      prop.add(lamp);
    }
    prop.position.copy(to3(px, py, 0));
    prop.rotation.y = rng() * Math.PI * 2;
    const scale = 0.85 + rng() * 0.5;
    prop.scale.setScalar(scale);
    group.add(prop);
  }
  scene.add(group);
}

function buildFencesAndTrees() {
  const W = DATA.WORLD;
  // Valla perimetral: postes instanciados + raíles.
  const posts = [];
  for (let x = W.minX; x <= W.maxX; x += 160) { posts.push([x, W.minY]); posts.push([x, W.maxY]); }
  for (let y = W.minY + 160; y < W.maxY; y += 160) { posts.push([W.minX, y]); posts.push([W.maxX, y]); }
  const postMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.28, 2.4, 0.28), mat(0x7a5c3e), posts.length);
  posts.forEach(([x, y], i) => {
    dummy.position.copy(to3(x, y, 1.2));
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    postMesh.setMatrixAt(i, dummy.matrix);
  });
  postMesh.castShadow = true;
  scene.add(postMesh);
  const railMat = mat(0x96754e);
  [[(W.maxX - W.minX) * S, 0.18, 0, W.minY * S], [(W.maxX - W.minX) * S, 0.18, 0, W.maxY * S],
   [0.18, (W.maxY - W.minY) * S, W.minX * S, 0], [0.18, (W.maxY - W.minY) * S, W.maxX * S, 0]]
    .forEach(([w, d, x, z]) => {
      [0.9, 1.8].forEach((h) => {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(w, 0.16, d), railMat);
        rail.position.set(x, h, z);
        scene.add(rail);
      });
    });
  // Árboles low-poly en pasillos y esquinas (instanciados).
  const rng = mulberry32(424242);
  const trees = [];
  for (let i = 0; i < 90; i += 1) {
    const x = W.minX + rng() * (W.maxX - W.minX);
    const y = W.minY + rng() * (W.maxY - W.minY);
    if (zoneAt(x, y)) continue;
    if (Math.hypot(x, y) < 380) continue;
    if (Math.abs(x) < 90 || Math.abs(y) < 90) continue;
    trees.push([x, y, 0.8 + rng() * 0.9]);
  }
  const trunkMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.22, 0.32, 1.8, 8), mat(0x6e4f30), trees.length);
  const crownMesh = new THREE.InstancedMesh(
    new THREE.ConeGeometry(1.7, 4.2, 9), mat(0x2e9e63), trees.length);
  trees.forEach(([x, y, scale], i) => {
    dummy.rotation.set(0, rng() * Math.PI, 0);
    dummy.scale.setScalar(scale);
    dummy.position.copy(to3(x, y, 0.9 * scale));
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(i, dummy.matrix);
    dummy.position.copy(to3(x, y, (1.8 + 2.1) * scale));
    dummy.updateMatrix();
    crownMesh.setMatrixAt(i, dummy.matrix);
    crownMesh.setColorAt(i, hslColor(130 + rng() * 50, 0.55, 0.32 + rng() * 0.14));
  });
  trunkMesh.castShadow = true;
  crownMesh.castShadow = true;
  scene.add(trunkMesh);
  scene.add(crownMesh);
}

function buildHub() {
  const hub = new THREE.Group();
  const platform = cyl(DATA.HUB.radius * S, DATA.HUB.radius * S + 0.6, 0.5,
    0x4a33a0, 0, 0.25, 0, 36);
  hub.add(platform);
  // Edificio de La Redacción.
  const building = new THREE.Group();
  building.add(box(11, 5.6, 8, 0xf4efff, 0, 3.3, 0));
  const roof = new THREE.Mesh(new THREE.ConeGeometry(8.6, 3.4, 4), mat(0xff8c42));
  roof.position.y = 7.8;
  roof.rotation.y = Math.PI / 4;
  roof.scale.set(1, 1, 0.74);
  roof.castShadow = true;
  building.add(roof);
  const signBoard = new THREE.Mesh(new THREE.BoxGeometry(9.6, 2.1, 0.25),
    new THREE.MeshStandardMaterial({
      map: signTexture(['📰 La Redacción'], '#ffb020', '#2b1a00'), roughness: 0.7 }));
  signBoard.position.set(0, 6.6, 4.15);
  building.add(signBoard);
  // Puerta y ventanas luminosas (cara sur, hacia el spawn).
  building.add(box(2.2, 3.4, 0.2, 0x5a3a1a, 0, 2.2, 4.05));
  [-3.6, 3.6].forEach((x) => {
    const win = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 1.9),
      new THREE.MeshStandardMaterial({
        color: 0xbfe8ff, emissive: 0x7fc4e8, emissiveIntensity: 0.8 }));
    win.position.set(x, 3.6, 4.06);
    building.add(win);
  });
  // Antena con parabólica giratoria.
  building.add(cyl(0.09, 0.13, 5.2, 0x9aa3b2, 3.8, 10.6, -1.5));
  const dish = new THREE.Mesh(
    new THREE.SphereGeometry(1.7, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2.6),
    mat(0xe8ecf4, { side: THREE.DoubleSide }));
  dish.position.set(3.8, 12.6, -1.5);
  dish.rotation.x = Math.PI / 2.6;
  dish.castShadow = true;
  dish.name = 'dish';
  building.add(dish);
  const beacon = ball(0.24, 0xff4757, 3.8, 13.4, -1.5,
    { emissive: 0xff2233, emissiveIntensity: 2 });
  beacon.name = 'beacon';
  building.add(beacon);
  building.position.z = -2.5;
  hub.add(building);
  // Anillo de publicación luminoso.
  publishRing = new THREE.Mesh(
    new THREE.TorusGeometry(DATA.HUB.publishRadius * S, 0.16, 10, 72),
    new THREE.MeshStandardMaterial({
      color: 0x7ee787, emissive: 0x2fae4e, emissiveIntensity: 1.4, roughness: 0.4 }));
  publishRing.rotation.x = Math.PI / 2;
  publishRing.position.y = 0.22;
  hub.add(publishRing);
  // Farolas alrededor de la plaza.
  for (let i = 0; i < 8; i += 1) {
    const angle = i / 8 * Math.PI * 2;
    const x = Math.cos(angle) * DATA.HUB.radius * S * 0.92;
    const z = Math.sin(angle) * DATA.HUB.radius * S * 0.92;
    hub.add(cyl(0.08, 0.1, 3.6, 0x3c3c50, x, 1.8, z));
    hub.add(ball(0.34, 0xffe9a8, x, 3.8, z,
      { emissive: 0xffc94d, emissiveIntensity: 1.8 }));
  }
  // Cajas de memes esperando publicación.
  const rng = mulberry32(7);
  for (let i = 0; i < 10; i += 1) {
    const angle = rng() * Math.PI * 2;
    const dist = 7.5 + rng() * 3;
    const crate = box(1.1, 1.1, 1.1, i % 2 ? 0xc98d4e : 0xa9743a,
      Math.cos(angle) * dist, 0.55 + (i > 7 ? 1.1 : 0), Math.sin(angle) * dist);
    crate.rotation.y = rng() * Math.PI;
    hub.add(crate);
  }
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
  g.fillStyle = '#1b1035'; g.fillRect(0, 0, w, h);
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
    if (card.recreation) {
      drawRecreation(g, w, h - 64, card.recreation);
    } else {
      const img = memeImage(card.media.src);
      if (img.complete && img.naturalWidth) {
        const scale = Math.max(w / img.naturalWidth, (h - 64) / img.naturalHeight);
        const dw = img.naturalWidth * scale; const dh = img.naturalHeight * scale;
        g.drawImage(img, (w - dw) / 2, ((h - 64) - dh) / 2, dw, dh);
      } else {
        g.font = '90px system-ui, sans-serif';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText('🖼️', w / 2, (h - 64) / 2);
      }
    }
    g.fillStyle = 'rgba(27,16,53,.94)'; g.fillRect(0, h - 64, w, 64);
    g.fillStyle = '#ffd166';
    g.font = '800 34px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('🃏 ' + card.name, w / 2, h - 32);
  }
  bb.texture.needsUpdate = true;
}
function buildBillboard(x, y, faceX, faceY, offset, big) {
  const group = new THREE.Group();
  const width = big ? 7.2 : 5.6;
  const height = width * 0.75;
  group.add(cyl(0.12, 0.12, 2.6, 0x3c3c50, -width / 2 + 0.5, 1.3, -0.15));
  group.add(cyl(0.12, 0.12, 2.6, 0x3c3c50, width / 2 - 0.5, 1.3, -0.15));
  group.add(box(width + 0.35, height + 0.35, 0.22, 0x241448, 0, 2.4 + height / 2, -0.08));
  const canvasEl = document.createElement('canvas');
  canvasEl.width = 512; canvasEl.height = 384;
  const texture = new THREE.CanvasTexture(canvasEl);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: texture, toneMapped: false }));
  screen.position.set(0, 2.4 + height / 2, 0.05);
  group.add(screen);
  group.position.copy(to3(x, y, 0));
  group.lookAt(faceX * S, 0, faceY * S);
  scene.add(group);
  const bb = { canvas: canvasEl, texture, offset };
  memeBillboards.push(bb);
  drawBillboard(bb);
  return bb;
}
function buildHubVideoScreen() {
  const group = new THREE.Group();
  const width = 6.4; const height = 4.8;
  group.add(cyl(0.12, 0.12, 2.6, 0x3c3c50, -width / 2 + 0.5, 1.3, -0.15));
  group.add(cyl(0.12, 0.12, 2.6, 0x3c3c50, width / 2 - 0.5, 1.3, -0.15));
  group.add(box(width + 0.35, height + 0.35, 0.22, 0x241448, 0, 2.4 + height / 2, -0.08));
  const placeholder = canvasTexture(512, 384, (g, w, h) => {
    g.fillStyle = '#1b1035'; g.fillRect(0, 0, w, h);
    g.font = '110px system-ui, "Segoe UI Emoji", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('🎬', w / 2, h * 0.38);
    g.fillStyle = '#cdbffb';
    g.font = '800 40px system-ui, sans-serif';
    g.fillText('Cine de memes', w / 2, h * 0.68);
    g.font = '600 30px system-ui, sans-serif';
    g.fillText('Desbloquea un vídeo para verlo aquí', w / 2, h * 0.8);
  });
  const video = document.createElement('video');
  video.muted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'metadata';
  const videoTexture = new THREE.VideoTexture(video);
  videoTexture.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: placeholder, toneMapped: false }));
  screen.position.set(0, 2.4 + height / 2, 0.05);
  group.add(screen);
  group.position.copy(to3(-185, 185, 0));
  group.lookAt(0, 0, 620 * S);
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

// Memes: un InstancedMesh por cara (10) + dorados + explosivos.
function buildMemeMeshes() {
  const geo = new THREE.SphereGeometry(0.46, 16, 12);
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
    const face = key === 'golden' ? '🌟' : key === 'explosive' ? '🧨' : key;
    const material = new THREE.MeshStandardMaterial({
      map: faceTexture(face), roughness: 0.55,
      emissive: key === 'golden' ? 0xcc8800 : key === 'explosive' ? 0x661108 : 0x000000,
      emissiveIntensity: key === 'normal' ? 0 : 0.55
    });
    const mesh = new THREE.InstancedMesh(geo, material, list.length);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    list.forEach((meme, i) => {
      meme.mesh = mesh;
      meme.instanceId = i;
      meme.hidden3d = false;
    });
    scene.add(mesh);
    memeMeshes.push(mesh);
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
    if (meme.mesh) meme.mesh.setColorAt(meme.instanceId, memeInstanceColor(meme));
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
    const sat = zs.unlocked ? 0.16 + progress * 0.42 : 0.05;
    const light = zs.unlocked ? 0.2 + progress * 0.17 : 0.16;
    visual.ground.material.color.copy(hslColor(zone.hue, sat, light));
    visual.barrier.visible = !zs.unlocked;
    visual.frameMat.emissive.copy(
      zs.cleared ? new THREE.Color(0x2fae4e) : hslColor(zone.hue, 0.7, 0.18));
  });
  refreshMemeColors();
}

function buildFlyingPool() {
  const geo = new THREE.SphereGeometry(0.4, 14, 10);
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
  if (!flyingMaterials[key]) {
    const face = key === 'golden' ? '🌟' : key === 'explosive' ? '🧨' : key;
    flyingMaterials[key] = new THREE.MeshStandardMaterial({
      map: faceTexture(face), roughness: 0.5 });
  }
  return flyingMaterials[key];
}

// Bots y drones modelados.
function buildBotModel(type) {
  const group = new THREE.Group();
  let cargo;
  let spinners = [];
  if (type === 'dron') {
    const body = ball(0.55, 0x8f7bd8, 0, 0, 0);
    body.scale.set(1.25, 0.55, 1);
    group.add(body);
    group.add(ball(0.2, 0x2b1a52, 0, 0.18, 0.42)); // ojo/cámara
    [[-0.85, -0.6], [0.85, -0.6], [-0.85, 0.6], [0.85, 0.6]].forEach(([x, z]) => {
      group.add(box(0.7, 0.09, 0.16, 0x4a3a80, x * 0.7, 0.12, z * 0.7));
      const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.05, 18),
        new THREE.MeshStandardMaterial({
          color: 0xcfd8ff, transparent: true, opacity: 0.55, roughness: 0.4 }));
      rotor.position.set(x, 0.28, z);
      group.add(rotor);
      spinners.push(rotor);
    });
    cargo = box(0.85, 0.85, 0.85, 0xc98d4e, 0, -1.0, 0);
    group.add(cargo);
    group.add(cyl(0.04, 0.04, 0.6, 0x666677, 0, -0.45, 0));
  } else {
    const body = box(1.15, 0.95, 1.45, 0x4db8e8, 0, 0.85, 0);
    group.add(body);
    const dome = ball(0.48, 0xd8f4ff, 0, 1.55, 0.1);
    dome.scale.y = 0.8;
    group.add(dome);
    group.add(ball(0.15, 0x1b1035, -0.2, 1.6, 0.5));
    group.add(ball(0.15, 0x1b1035, 0.2, 1.6, 0.5));
    group.add(cyl(0.05, 0.05, 0.7, 0x9aa3b2, 0, 2.15, -0.2));
    group.add(ball(0.13, 0xffd166, 0, 2.55, -0.2,
      { emissive: 0xffaa00, emissiveIntensity: 1.4 }));
    [[-0.68, 0.45], [0.68, 0.45], [-0.68, -0.45], [0.68, -0.45]].forEach(([x, z]) => {
      const wheel = cyl(0.34, 0.34, 0.24, 0x2c2c38, x, 0.34, z);
      wheel.rotation.z = Math.PI / 2;
      group.add(wheel);
      spinners.push(wheel);
    });
    // Brazos recogedores.
    [-0.75, 0.75].forEach((x) => {
      const arm = box(0.18, 0.18, 0.95, 0x2f7fb8, x, 0.75, 0.85);
      arm.rotation.x = 0.35;
      group.add(arm);
    });
    cargo = box(0.95, 0.8, 0.8, 0xc98d4e, 0, 1.05, -0.95);
    group.add(cargo);
  }
  group.userData = { cargo, spinners, lastX: 0, lastY: 0, heading: 0 };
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

// Herramienta en primera persona (viewmodel) según nivel.
function buildToolModels() {
  const skin = 0xf2b98a;
  const builders = {
    manos: () => {
      const g = new THREE.Group();
      g.add(ball(0.09, skin, -0.07, 0, 0));
      g.add(ball(0.09, skin, 0.1, -0.03, -0.06));
      return g;
    },
    red: () => {
      const g = new THREE.Group();
      const handle = cyl(0.025, 0.03, 0.62, 0x8a6a42, 0, -0.1, 0.1);
      handle.rotation.x = 0.9;
      g.add(handle);
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.028, 10, 28),
        mat(0xff8c42));
      hoop.position.set(0, 0.16, -0.18);
      g.add(hoop);
      const net = new THREE.Mesh(new THREE.ConeGeometry(0.23, 0.34, 12, 4, true),
        new THREE.MeshBasicMaterial({
          color: 0xffffff, wireframe: true, transparent: true, opacity: 0.5 }));
      net.position.set(0, 0.16, -0.02);
      net.rotation.x = -Math.PI / 2;
      g.add(net);
      return g;
    },
    aspiradora: () => {
      const g = new THREE.Group();
      const body = cyl(0.13, 0.16, 0.42, 0x4db8e8, 0, 0, 0.05);
      body.rotation.x = Math.PI / 2.4;
      g.add(body);
      const nozzle = cyl(0.2, 0.1, 0.26, 0x2f7fb8, 0, 0.1, -0.3);
      nozzle.rotation.x = Math.PI / 2.4;
      g.add(nozzle);
      const hose = new THREE.Mesh(new THREE.TorusGeometry(0.2, 0.045, 8, 18, Math.PI),
        mat(0x2c2c38));
      hose.position.set(0.12, -0.16, 0.14);
      hose.rotation.z = Math.PI / 2;
      g.add(hose);
      g.add(ball(0.07, 0xffd166, 0, 0.16, -0.05,
        { emissive: 0xffaa00, emissiveIntensity: 1.2 }));
      return g;
    },
    iman: () => {
      const g = new THREE.Group();
      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(0.19, 0.075, 12, 24, Math.PI), mat(0xe8382f));
      arc.rotation.z = 0;
      arc.position.y = 0.05;
      g.add(arc);
      g.add(box(0.15, 0.2, 0.15, 0xf4f4f4, -0.19, -0.12, 0));
      g.add(box(0.15, 0.2, 0.15, 0xf4f4f4, 0.19, -0.12, 0));
      g.add(cyl(0.035, 0.04, 0.3, 0x5a4632, 0, -0.3, 0.05));
      return g;
    },
    onda: () => {
      const g = new THREE.Group();
      const barrel = cyl(0.14, 0.17, 0.55, 0x6a4fd0, 0, 0.02, -0.1);
      barrel.rotation.x = Math.PI / 2;
      g.add(barrel);
      const muzzle = cyl(0.2, 0.15, 0.16, 0xff8c42, 0, 0.02, -0.42);
      muzzle.rotation.x = Math.PI / 2;
      g.add(muzzle);
      g.add(ball(0.11, 0xffd166, 0, 0.02, -0.55,
        { emissive: 0xff9500, emissiveIntensity: 2.2 }));
      g.add(box(0.12, 0.3, 0.16, 0x2c2c38, 0, -0.22, 0.08));
      return g;
    },
    agujero: () => {
      const g = new THREE.Group();
      g.add(ball(0.17, 0x05050d, 0, 0.08, -0.15,
        { roughness: 0.2, emissive: 0x220044, emissiveIntensity: 0.7 }));
      const disc = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.05, 10, 36),
        new THREE.MeshStandardMaterial({
          color: 0xffb020, emissive: 0xff7b00, emissiveIntensity: 1.8,
          roughness: 0.4 }));
      disc.position.set(0, 0.08, -0.15);
      disc.rotation.x = Math.PI / 2.6;
      disc.name = 'accretion';
      g.add(disc);
      g.add(cyl(0.035, 0.045, 0.34, 0x3a2a6e, 0, -0.28, 0));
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
          node.material = node.material.clone();
          node.material.depthTest = false;
        }
      }
    });
    model.visible = false;
    toolModels[id] = model;
    viewmodel.add(model);
  });
  // Mochila asomando abajo a la izquierda; crece con el llenado.
  const pack = new THREE.Group();
  pack.add(box(0.3, 0.38, 0.2, 0x2fbf71, 0, 0, 0));
  pack.add(box(0.22, 0.2, 0.08, 0x27a35f, 0, -0.05, -0.13));
  pack.add(ball(0.09, 0xffd166, 0, 0.24, 0));
  pack.position.set(-0.52, -0.52, -0.85);
  pack.rotation.set(0.25, 0.35, 0);
  pack.traverse((node) => {
    if (node.isMesh) {
      node.castShadow = false;
      node.renderOrder = 998;
      node.material = node.material.clone();
      node.material.depthTest = false;
    }
  });
  pack.name = 'backpack-view';
  viewmodel.add(pack);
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
      x: x * S, y: 1 + Math.random() * 0.8, z: y * S,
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
  renderer.toneMappingExposure = 1.12;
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
  buildFlyingPool();
  buildParticles();
  buildToolModels();
  // Anillo de radio de recogida + sombra blanda del jugador.
  radiusRing = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 8, 64),
    new THREE.MeshBasicMaterial({
      color: 0xffb020, transparent: true, opacity: 0.55, depthWrite: false }));
  radiusRing.rotation.x = Math.PI / 2;
  radiusRing.position.y = 0.12;
  scene.add(radiusRing);
  blobShadow = new THREE.Mesh(new THREE.CircleGeometry(0.55, 24),
    new THREE.MeshBasicMaterial({
      color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false }));
  blobShadow.rotation.x = -Math.PI / 2;
  blobShadow.position.y = 0.06;
  scene.add(blobShadow);
  applyQuality();
  resize3d();
  window.__ml3dStarted = true;
  return true;
}

let walkCycle = 0;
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
  camera3d.position.set(
    player.x * S + right.x * bobX + shakeX,
    EYE + bobY + shakeY,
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
  viewmodel.position.set(
    0.42 + (player.moving ? Math.sin(walkCycle) * 0.025 : 0),
    -0.4 + (player.moving ? Math.abs(Math.cos(walkCycle)) * 0.035
      : Math.sin(t * 1.8) * 0.008),
    -0.85);
  viewmodel.rotation.z = player.moving ? Math.sin(walkCycle) * 0.05 : 0;
  const accretion = toolModels.agujero &&
    toolModels.agujero.getObjectByName('accretion');
  if (accretion) accretion.rotation.z = t * 3.2;
  const packView = viewmodel.getObjectByName('backpack-view');
  if (packView) {
    const fill = clamp(state.backpack.count /
      Math.max(1, Logic.backpackCapacity(state)), 0, 1);
    packView.scale.setScalar(0.75 + fill * 0.55);
    packView.visible = state.backpack.count > 0;
  }
  // Anillo de recogida y sombra del jugador.
  radiusRing.position.x = player.x * S;
  radiusRing.position.z = player.y * S;
  if (radiusRing.userData.radius !== tool.radius) {
    radiusRing.userData.radius = tool.radius;
    radiusRing.geometry.dispose();
    radiusRing.geometry = new THREE.TorusGeometry(tool.radius * S, 0.05, 8, 72);
  }
  radiusRing.material.opacity = 0.4 + Math.sin(t * 4) * 0.16;
  blobShadow.position.x = player.x * S;
  blobShadow.position.z = player.y * S;
  // Sol siguiendo al jugador para sombras nítidas cerca.
  if (sunLight) {
    sunLight.position.set(player.x * S - 60, 85, player.y * S - 45);
    sunLight.target.position.set(player.x * S, 0, player.y * S);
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
  // Memes instanciados: balanceo, giro y ocultación al recoger.
  for (const meme of memes) {
    if (!meme.mesh) continue;
    const gone = meme.taken || meme.flying;
    if (gone && meme.hidden3d) continue;
    if (gone) {
      dummy.position.set(0, -50, 0);
      dummy.scale.setScalar(0.001);
      dummy.rotation.set(0, 0, 0);
      meme.hidden3d = true;
    } else {
      meme.hidden3d = false;
      const big = meme.type === 'golden' ? 1.45 : meme.type === 'explosive' ? 1.2 : 1;
      dummy.position.set(
        meme.x * S,
        0.85 + Math.sin(t * 2.4 + meme.index * 1.7) * 0.14,
        meme.y * S);
      dummy.rotation.set(0, t * 0.9 + meme.index, 0);
      dummy.scale.setScalar(big * (meme.type === 'golden'
        ? 1 + Math.sin(t * 5 + meme.index) * 0.08 : 1));
    }
    dummy.updateMatrix();
    meme.mesh.setMatrixAt(meme.instanceId, dummy.matrix);
  }
  memeMeshes.forEach((mesh) => { mesh.instanceMatrix.needsUpdate = true; });
  // Memes volando hacia el jugador (a la altura de la mochila).
  flyingPool.forEach((mesh, i) => {
    const f = flying[i];
    if (!f) { mesh.visible = false; return; }
    mesh.visible = true;
    mesh.material = flyingMaterial(f.meme);
    mesh.position.set(f.x * S, 1.05 + Math.sin(t * 9 + i) * 0.08, f.y * S);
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
    model.position.set(bot.x * S, hover, bot.y * S);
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
        Math.max(0.15, p.y + p.vy * age - 4.4 * age * age),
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
    mesh.position.set(ring.x * S, 0.7, ring.y * S);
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
    tmpVec.set(f.x * S, 2.6 + age * 1.6, f.y * S).project(camera3d);
    const behind = tmpVec.z > 1;
    f.node.style.display = behind ? 'none' : 'block';
    if (!behind) {
      f.node.style.left = (tmpVec.x * 0.5 + 0.5) * window.innerWidth + 'px';
      f.node.style.top = (-tmpVec.y * 0.5 + 0.5) * window.innerHeight + 'px';
      f.node.style.opacity = String(1 - age);
    }
  });
  updateMemeScreens(dt);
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
function drawMinimap() {
  const c = els.minimap;
  if (!c) return;
  const g = c.getContext('2d');
  const w = c.width; const h = c.height;
  const sx = (x) => (x - DATA.WORLD.minX) / (DATA.WORLD.maxX - DATA.WORLD.minX) * w;
  const sy = (y) => (y - DATA.WORLD.minY) / (DATA.WORLD.maxY - DATA.WORLD.minY) * h;
  g.clearRect(0, 0, w, h);
  g.fillStyle = 'rgba(21,11,46,.78)';
  g.beginPath(); g.roundRect(0, 0, w, h, 12); g.fill();
  DATA.ZONES.forEach((zone) => {
    const zs = state.zones[zone.id];
    g.fillStyle = zs.cleared ? '#7ee787'
      : zs.unlocked ? 'hsl(' + zone.hue + ', 65%, 55%)' : '#4a4360';
    g.fillRect(sx(zone.x), sy(zone.y),
      Math.max(3, sx(zone.x + zone.w) - sx(zone.x)),
      Math.max(3, sy(zone.y + zone.h) - sy(zone.y)));
  });
  g.fillStyle = '#ffb020';
  g.beginPath(); g.arc(sx(0), sy(0), 4, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#9fd8ff';
  bots.forEach((bot) => {
    g.beginPath(); g.arc(sx(bot.x), sy(bot.y), 2, 0, Math.PI * 2); g.fill();
  });
  // Jugador con cono de visión.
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
    return '🚶 Sal a un campo y recoge memes (WASD + ratón, o joystick + arrastrar)';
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
          refreshZoneVisuals();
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
    'arrastra a la derecha para mirar. La rueda del ratón ajusta el zoom.'));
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
      qualitySelect.options[qualitySelect.selectedIndex].textContent);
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
  privacy.innerHTML = 'Meme lokura v0.4.0 · <a href="privacy.html">Política de privacidad</a>';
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

