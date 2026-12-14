/*
 * Pruebas sencillas de la lógica pura y del código de partida.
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

console.log('Meme lokura — pruebas de lógica');

test('hay al menos 8 generadores con costes crecientes', () => {
  assert.ok(DATA.GENERATORS.length >= 8);
  for (let i = 1; i < DATA.GENERATORS.length; i += 1) {
    assert.ok(DATA.GENERATORS[i].baseCost > DATA.GENERATORS[i - 1].baseCost);
    assert.ok(DATA.GENERATORS[i].baseProduction > DATA.GENERATORS[i - 1].baseProduction);
  }
});

test('comprar un generador descuenta risas y produce por segundo', () => {
  const state = Logic.createInitialState(0);
  Logic.addRisas(state, 100);
  const result = Logic.buyGenerator(state, 'amigo', 1);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(state.risas, 85);
  assert.ok(Math.abs(Logic.productionPerSecond(state) - 0.1) < 1e-9);
  Logic.applyTick(state, 10);
  assert.ok(Math.abs(state.risas - 86) < 1e-9);
});

test('el coste crece con cada unidad y la compra múltiple suma la serie', () => {
  const state = Logic.createInitialState(0);
  const one = Logic.generatorCost(state, 'grupo', 1);
  const ten = Logic.generatorCost(state, 'grupo', 10);
  assert.ok(ten > one * 10);
  state.generators.grupo = 5;
  assert.ok(Logic.generatorCost(state, 'grupo', 1) > one);
});

test('no se puede comprar sin risas suficientes', () => {
  const state = Logic.createInitialState(0);
  assert.strictEqual(Logic.buyGenerator(state, 'fabrica', 1).ok, false);
  assert.strictEqual(state.generators.fabrica, 0);
});

test('las mejoras multiplican clics y generadores', () => {
  const state = Logic.createInitialState(0);
  state.clicks = 25;
  Logic.addRisas(state, 100000);
  assert.strictEqual(Logic.clickValue(state), 1);
  assert.strictEqual(Logic.buyUpgrade(state, 'dedo-rapido').ok, true);
  assert.strictEqual(Logic.clickValue(state), 2);
  state.generators.amigo = 10;
  const before = Logic.productionPerSecond(state);
  assert.strictEqual(Logic.buyUpgrade(state, 'amigos-fiesta').ok, true);
  assert.ok(Math.abs(Logic.productionPerSecond(state) - before * 2) < 1e-9);
});

test('ganancias offline con eficiencia y tope de horas', () => {
  const state = Logic.createInitialState(0);
  state.generators.pagina = 10; // 80 risas/s
  const oneHour = Logic.applyOfflineEarnings(state, 3600 * 1000);
  assert.ok(Math.abs(oneHour.gained - 80 * 3600 * 0.5) < 1e-6);
  const state2 = Logic.createInitialState(0);
  state2.generators.pagina = 10;
  const capped = Logic.applyOfflineEarnings(state2, 100 * 3600 * 1000);
  assert.strictEqual(capped.cappedSeconds, 8 * 3600);
});

test('prestigio: gana estrellas, reinicia la partida y conserva logros', () => {
  const state = Logic.createInitialState(0);
  Logic.addRisas(state, 1000000); // sqrt(1e6 / 250000) = 2 estrellas
  state.generators.amigo = 20;
  state.achievements.push('primer-clic');
  assert.strictEqual(Logic.prestigeGain(state), 2);
  const result = Logic.doPrestige(state, 123);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(state.prestigePoints, 2);
  assert.strictEqual(state.risas, 0);
  assert.strictEqual(state.generators.amigo, 0);
  assert.deepStrictEqual(state.achievements, ['primer-clic']);
  assert.ok(Math.abs(Logic.prestigeMultiplier(state) - 1.2) < 1e-9);
});

test('logros y frases se desbloquean una sola vez', () => {
  const state = Logic.createInitialState(0);
  state.clicks = 100;
  const first = Logic.checkUnlocks(state);
  assert.ok(first.achievements.some((a) => a.id === 'cien-clics'));
  const second = Logic.checkUnlocks(state);
  assert.strictEqual(second.achievements.length, 0);
});

test('exportar e importar el código conserva la partida', () => {
  const state = Logic.createInitialState(42);
  Logic.addRisas(state, 12345.5);
  state.generators.grupo = 7;
  state.prestigePoints = 3;
  const code = Save.exportCode(state);
  assert.ok(code.startsWith('ML1.'));
  const restored = Save.importCode(code);
  assert.strictEqual(restored.risas, 12345.5);
  assert.strictEqual(restored.generators.grupo, 7);
  assert.strictEqual(restored.prestigePoints, 3);
});

test('un código dañado o ajeno se rechaza con error claro', () => {
  assert.throws(() => Save.importCode('hola'), /ML1/);
  const code = Save.exportCode(Logic.createInitialState(0));
  assert.throws(() => Save.importCode(code.slice(0, -3) + 'xxx'), /dañado|incompleto/);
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
  // Ambos cambiaron desde la última sincronización casi a la vez.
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

console.log('\n' + passed + ' pruebas superadas.');
