/*
 * Pruebas de la lógica pura v0.2.0 (campos, mochila, herramientas,
 * bots, zonas/llaves, migración v1) y del código de partida.
 * Ejecutar con:  node tests/game-logic.test.js   (o: npm test)
 */
'use strict';

const assert = require('node:assert');
const Logic = require('../js/game-logic.js');
const Save = require('../js/save-adapter.js');
const DATA = require('../js/data.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log('  ✓ ' + name);
}

console.log('Meme lokura v0.4.0 — pruebas de lógica');

test('hay 4 zonas con cientos de memes y solo la primera abierta', () => {
  assert.strictEqual(DATA.ZONES.length, 4);
  const state = Logic.createInitialState(0);
  assert.strictEqual(state.version, 2);
  DATA.ZONES.forEach((z, i) => {
    assert.ok(z.count >= 300, z.id + ' debe tener cientos de memes');
    assert.strictEqual(state.zones[z.id].unlocked, i === 0);
    assert.strictEqual(state.zones[z.id].taken.length, z.count);
    assert.strictEqual(Logic.zoneRemaining(state, z.id), z.count);
  });
});

test('recoger llena la mochila y publicar convierte en risas', () => {
  const state = Logic.createInitialState(0);
  const cap = Logic.backpackCapacity(state);
  assert.strictEqual(cap, DATA.BASE.backpackCapacity);
  let collected = 0;
  for (let index = 0; collected < cap; index += 1) {
    if (Logic.memeType(index) !== 'normal') continue;
    assert.strictEqual(Logic.collectMeme(state, 'foro', index).ok, true);
    collected += 1;
  }
  assert.strictEqual(state.backpack.count, cap);
  assert.strictEqual(Logic.collectMeme(state, 'foro', 200).ok, false);
  const result = Logic.publishBackpack(state);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, cap);
  assert.strictEqual(state.risas, cap * 1);
  assert.strictEqual(state.backpack.count, 0);
  assert.strictEqual(state.stats.trips, 1);
});

test('no se puede recoger en zonas bloqueadas ni dos veces el mismo meme', () => {
  const state = Logic.createInitialState(0);
  assert.strictEqual(Logic.collectMeme(state, 'whatsapp', 0).ok, false);
  assert.strictEqual(Logic.collectMeme(state, 'foro', 5).ok, true);
  assert.strictEqual(Logic.collectMeme(state, 'foro', 5).ok, false);
});

test('meme dorado vale ×50 y el explosivo se registra', () => {
  const state = Logic.createInitialState(0);
  const goldenIndex = DATA.SPECIALS.goldenOffset;
  assert.strictEqual(Logic.memeType(goldenIndex), 'golden');
  const golden = Logic.collectMeme(state, 'foro', goldenIndex);
  assert.strictEqual(golden.value, 50);
  assert.strictEqual(state.stats.goldenMemes, 1);
  const explosiveIndex = DATA.SPECIALS.explosiveOffset;
  assert.strictEqual(Logic.memeType(explosiveIndex), 'explosive');
  assert.strictEqual(Logic.collectMeme(state, 'foro', explosiveIndex).ok, true);
  assert.strictEqual(state.stats.explosiveMemes, 1);
});

test('herramientas: se compran en orden y crece el radio', () => {
  const state = Logic.createInitialState(0);
  assert.strictEqual(Logic.currentTool(state).id, 'manos');
  assert.strictEqual(Logic.buyTool(state).ok, false);
  Logic.addRisas(state, 100000);
  let lastRadius = Logic.currentTool(state).radius;
  while (Logic.nextTool(state)) {
    const result = Logic.buyTool(state);
    assert.strictEqual(result.ok, true);
    assert.ok(result.tool.radius > lastRadius);
    lastRadius = result.tool.radius;
  }
  assert.strictEqual(Logic.buyTool(state).ok, false);
});

test('mejoras por niveles: coste creciente, efectos y tope', () => {
  const state = Logic.createInitialState(0);
  Logic.addRisas(state, 10000000);
  const firstCost = Logic.upgradeCost(state, 'backpack');
  assert.strictEqual(Logic.buyUpgrade(state, 'backpack').ok, true);
  assert.strictEqual(Logic.backpackCapacity(state), DATA.BASE.backpackCapacity + 10);
  assert.ok(Logic.upgradeCost(state, 'backpack') > firstCost);
  const speedBefore = Logic.playerSpeed(state);
  Logic.buyUpgrade(state, 'speed');
  assert.ok(Logic.playerSpeed(state) > speedBefore);
  const valueBefore = Logic.memeValue(state, 'foro', 'normal');
  Logic.buyUpgrade(state, 'value');
  assert.ok(Math.abs(Logic.memeValue(state, 'foro', 'normal') - valueBefore * 1.2) < 1e-9);
  const def = DATA.UPGRADES.find((u) => u.id === 'speed');
  state.upgrades.speed = def.maxLevel;
  assert.strictEqual(Logic.upgradeCost(state, 'speed'), Infinity);
  assert.strictEqual(Logic.buyUpgrade(state, 'speed').ok, false);
});

test('bots: coste creciente, estadísticas mejorables y tope total', () => {
  const state = Logic.createInitialState(0);
  Logic.addRisas(state, 10000000);
  const firstCost = Logic.botCost(state, 'recogedor');
  assert.strictEqual(Logic.buyBot(state, 'recogedor').ok, true);
  assert.ok(Logic.botCost(state, 'recogedor') > firstCost);
  const before = Logic.botStats(state, 'recogedor');
  Logic.buyUpgrade(state, 'botSpeed');
  Logic.buyUpgrade(state, 'botCapacity');
  const after = Logic.botStats(state, 'recogedor');
  assert.ok(after.speed > before.speed);
  assert.strictEqual(after.capacity, before.capacity + 4);
  const collected = Logic.collectMemeForBot(state, 'foro', 7);
  assert.strictEqual(collected.ok, true);
  assert.strictEqual(state.backpack.count, 0);
  const gained = Logic.publishBotCargo(state, 1, collected.value);
  assert.strictEqual(gained, collected.value);
  state.bots.recogedor = DATA.MAX_BOTS;
  state.bots.dron = 0;
  assert.strictEqual(Logic.buyBot(state, 'dron').ok, false);
});

test('limpiar una zona da llave, bonus permanente y permite abrir otra a elección', () => {
  const state = Logic.createInitialState(0);
  const def = DATA.ZONES[0];
  state.zones.foro.taken = '1'.repeat(def.count - 1) + '0';
  const result = Logic.collectMeme(state, 'foro', def.count - 1);
  assert.strictEqual(result.clearedNow, true);
  assert.strictEqual(result.keyEarned, true);
  assert.strictEqual(state.keys, 1);
  assert.strictEqual(Logic.zoneProgress(state, 'foro'), 1);
  assert.ok(Math.abs(Logic.valueMultiplier(state) - 1.25) < 1e-9);
  assert.strictEqual(Logic.unlockZone(state, 'directo').ok, true);
  assert.strictEqual(state.keys, 0);
  assert.strictEqual(state.zones.directo.unlocked, true);
  assert.strictEqual(Logic.unlockZone(state, 'parati').ok, false);
});

test('nueva temporada: exige limpiar todo y da estrella permanente', () => {
  const state = Logic.createInitialState(0);
  assert.strictEqual(Logic.newSeason(state).ok, false);
  DATA.ZONES.forEach((z) => {
    state.zones[z.id].unlocked = true;
    state.zones[z.id].taken = '1'.repeat(z.count);
    state.zones[z.id].cleared = true;
    state.zones[z.id].keyAwarded = true;
  });
  state.toolLevel = 2;
  state.bots.recogedor = 3;
  const result = Logic.newSeason(state);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(state.stars, 1);
  assert.strictEqual(state.seasons, 1);
  assert.strictEqual(state.zones.foro.unlocked, true);
  assert.strictEqual(state.zones.whatsapp.unlocked, false);
  assert.strictEqual(Logic.zoneRemaining(state, 'foro'), DATA.ZONES[0].count);
  assert.strictEqual(state.toolLevel, 2);
  assert.strictEqual(state.bots.recogedor, 3);
  assert.ok(Math.abs(Logic.valueMultiplier(state) - 1.1) < 1e-9);
});

test('ganancias offline: los bots publican retirando memes reales', () => {
  const state = Logic.createInitialState(0);
  state.bots.recogedor = 2;
  const remainingBefore = Logic.zoneRemaining(state, 'foro');
  const result = Logic.applyOfflineEarnings(state, 3600 * 1000);
  assert.ok(result.memes > 0);
  assert.ok(result.gained > 0);
  assert.strictEqual(Logic.zoneRemaining(state, 'foro'), remainingBefore - result.memes);
  assert.ok(state.risas >= result.gained);
  const idle = Logic.createInitialState(0);
  assert.strictEqual(Logic.applyOfflineEarnings(idle, 3600 * 1000).gained, 0);
  const capped = Logic.createInitialState(0);
  capped.bots.dron = 5;
  const cappedResult = Logic.applyOfflineEarnings(capped, 100 * 3600 * 1000);
  assert.strictEqual(cappedResult.cappedSeconds, DATA.BASE.offlineCapHours * 3600);
});

test('migración v1 → v2: risas convertidas, prestigio a estrellas, sync intacto', () => {
  const v1 = {
    version: 1,
    risas: 200000,
    totalRun: 300000,
    totalLifetime: 1000000,
    clicks: 5000,
    generators: { amigo: 20, grupo: 10 },
    upgrades: ['dedo-rapido'],
    achievements: ['mil-risas', 'primer-clic'],
    phrases: ['inicio', 'cafe'],
    prestigePoints: 3,
    prestigeCount: 2,
    stats: { playSeconds: 3600, goldenMemes: 4, maxCombo: 30, startedAt: 111, lastSavedAt: 222 },
    sync: { revision: 9, updatedAt: 333, lastSyncedAt: 300, deviceId: 'dev-x' }
  };
  const state = Logic.sanitizeState(v1, 999);
  assert.strictEqual(state.version, 2);
  assert.strictEqual(state.risas, 6000);
  assert.strictEqual(state.stars, 3);
  assert.strictEqual(state.seasons, 2);
  assert.strictEqual(state.totalLifetime, 1000000);
  assert.deepStrictEqual(state.achievements, ['mil-risas']);
  assert.ok(state.phrases.includes('cafe'));
  assert.strictEqual(state.stats.goldenMemes, 4);
  assert.strictEqual(state.sync.revision, 9);
  assert.strictEqual(state.sync.deviceId, 'dev-x');
  assert.strictEqual(state.zones.foro.unlocked, true);
  assert.strictEqual(state.tutorialSeen, false);
});

test('sanitizeState sanea partidas v2 corruptas sin romper', () => {
  const state = Logic.sanitizeState({
    version: 2,
    risas: -50,
    toolLevel: 99,
    upgrades: { backpack: 999, inventada: 5 },
    bots: { recogedor: 999, dron: 999 },
    zones: { foro: { unlocked: true, taken: '01x01' }, whatsapp: { unlocked: true, taken: 42 } },
    keys: 'muchas',
    backpack: { count: 3, value: 'NaN' },
    player: { x: 999999, y: -999999 },
    sync: { revision: 'x' }
  }, 0);
  assert.strictEqual(state.risas, 0);
  assert.strictEqual(state.toolLevel, DATA.TOOLS.length - 1);
  assert.ok(Logic.botsTotal(state) <= DATA.MAX_BOTS);
  assert.strictEqual(state.zones.foro.taken.length, DATA.ZONES[0].count);
  assert.strictEqual(state.zones.whatsapp.taken.length, DATA.ZONES[1].count);
  assert.strictEqual(state.keys, 0);
  assert.ok(state.player.x <= DATA.WORLD.maxX && state.player.y >= DATA.WORLD.minY);
  assert.strictEqual(Logic.sanitizeState(null, 0).version, 2);
  assert.strictEqual(Logic.sanitizeState('basura', 0).version, 2);
});

test('exportar e importar el código conserva la partida v2 (y migra códigos v1)', () => {
  const state = Logic.createInitialState(42);
  Logic.addRisas(state, 12345.5);
  state.toolLevel = 2;
  state.bots.dron = 1;
  Logic.collectMeme(state, 'foro', 10);
  const code = Save.exportCode(state);
  assert.ok(code.startsWith('ML1.'));
  const restored = Save.importCode(code);
  assert.strictEqual(restored.version, 2);
  assert.strictEqual(restored.risas, 12345.5);
  assert.strictEqual(restored.toolLevel, 2);
  assert.strictEqual(restored.bots.dron, 1);
  assert.strictEqual(restored.zones.foro.taken[10], '1');
  assert.strictEqual(restored.backpack.count, 1);
  const v1Code = Save.exportCode({ version: 1, risas: 10000, totalLifetime: 40000, prestigePoints: 1 });
  const migrated = Save.importCode(v1Code);
  assert.strictEqual(migrated.version, 2);
  assert.strictEqual(migrated.stars, 1);
  assert.ok(migrated.risas > 0);
});

test('un código dañado o ajeno se rechaza con error claro', () => {
  assert.throws(() => Save.importCode('hola'), /ML1/);
  const code = Save.exportCode(Logic.createInitialState(0));
  assert.throws(() => Save.importCode(code.slice(0, -3) + 'xxx'), /dañado|incompleto/);
});

test('logros y frases se desbloquean una sola vez', () => {
  const state = Logic.createInitialState(0);
  state.stats.collected = 150;
  const first = Logic.checkUnlocks(state);
  assert.ok(first.achievements.some((a) => a.id === 'cien-memes'));
  assert.ok(first.phrases.some((p) => p.id === 'grupo'));
  const second = Logic.checkUnlocks(state);
  assert.strictEqual(second.achievements.length, 0);
  assert.strictEqual(second.phrases.length, 0);
});

test('Supabase sin configurar: el juego sigue en local', () => {
  const { SupabaseSyncAdapter } = require('../js/supabase-sync.js');
  const cloud = new SupabaseSyncAdapter(
    { supabase: { enabled: false, url: null, anonKey: null } },
    { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  );
  assert.strictEqual(cloud.isConfigured(), false);
  assert.strictEqual(cloud.currentUser(), null);
});

test('decideSync: marca temporal, revisión y conflictos', () => {
  const base = Logic.createInitialState(0);
  const local = Logic.sanitizeState(JSON.parse(JSON.stringify(base)));
  const remote = Logic.sanitizeState(JSON.parse(JSON.stringify(base)));
  assert.strictEqual(Save.decideSync(local, null), 'push');
  assert.strictEqual(Save.decideSync(local, remote), 'none');
  remote.sync.updatedAt = local.sync.updatedAt + 10 * 60 * 1000;
  assert.strictEqual(Save.decideSync(local, remote), 'pull');
  local.sync.updatedAt = remote.sync.updatedAt + 10 * 60 * 1000;
  assert.strictEqual(Save.decideSync(local, remote), 'push');
  local.sync.lastSyncedAt = 1000;
  local.sync.updatedAt = 5000;
  remote.sync.updatedAt = 6000;
  assert.strictEqual(Save.decideSync(local, remote), 'conflict');
});

test('formatNumber usa sufijos en español', () => {
  assert.strictEqual(Logic.formatNumber(999), '999');
  assert.strictEqual(Logic.formatNumber(1500), '1,50 mil');
  assert.strictEqual(Logic.formatNumber(2500000), '2,50 M');
});

test('tarjetas de memes reales: desbloqueo por hitos y guardado compatible', () => {
  assert.ok(DATA.MEME_CARDS.length >= 28);
  assert.strictEqual(DATA.MEME_CARDS.filter((c) => c.media && c.media.type === 'video').length, 6);
  assert.ok(DATA.MEME_CARDS.filter((c) => c.recreation).length >= 4);
  DATA.MEME_CARDS.forEach((c) => {
    if (c.media) {
      assert.ok(c.media.src.startsWith('assets/memes/'), c.id);
      assert.ok(c.media.credit && c.media.creditUrl, c.id + ' necesita atribución');
    }
  });
  const state = Logic.createInitialState(0);
  assert.deepStrictEqual(state.memeCards, []);
  state.stats.collected = 60;
  const first = Logic.checkUnlocks(state);
  assert.ok(first.cards.some((c) => c.id === 'lolcat-wiki'));
  assert.ok(state.memeCards.includes('gata-portatil'));
  const second = Logic.checkUnlocks(state);
  assert.strictEqual(second.cards.length, 0);
  // Partida antigua sin memeCards y con ids inválidos: sanea sin romper.
  const old = JSON.parse(JSON.stringify(state));
  delete old.memeCards;
  assert.deepStrictEqual(Logic.sanitizeState(old).memeCards, []);
  old.memeCards = ['lolcat-wiki', 'inventada', 'lolcat-wiki'];
  assert.deepStrictEqual(Logic.sanitizeState(old).memeCards, ['lolcat-wiki']);
});

console.log('\n' + passed + ' pruebas superadas.');
