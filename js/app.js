/*
 * Meme lokura — interfaz del juego.
 * La lógica vive en game-logic.js y el guardado en save-adapter.js;
 * este archivo solo pinta, escucha clics y coordina el bucle principal.
 */
(function () {
  'use strict';

  const DATA = window.MemeLokuraData;
  const Logic = window.MemeLokuraLogic;
  const Save = window.MemeLokuraSave;
  const config = window.MemeLokuraConfig || {};

  const saveManager = new Save.SaveManager(config);
  const cloud = new window.MemeLokuraSupabase.SupabaseSyncAdapter(config);
  let state = saveManager.load() || Logic.createInitialState();
  let syncInProgress = false;
  let cloudSyncTimer = null;

  // Estado efímero de la sesión (no se guarda).
  let buyAmount = 1; // 1 | 10 | 100 | 'max'
  let combo = 0;
  let lastClickAt = 0;
  let frenzyUntil = 0;
  let goldenTimer = null;
  let phraseIndex = 0;
  const FACES = ['🤣', '😂', '😆', '🤪', '😹', '🙃', '😜', '🥴'];

  const $ = (id) => document.getElementById(id);
  const els = {
    risas: $('risas-count'), pps: $('pps'), clickPower: $('click-power'),
    combo: $('combo'), comboCount: $('combo-count'), comboBonus: $('combo-bonus'),
    memeButton: $('meme-button'), memeFace: $('meme-face'), floaters: $('floaters'),
    golden: $('golden-meme'), phrase: $('phrase'), event: $('event-message'),
    prestigeBadge: $('prestige-badge'), prestigePoints: $('prestige-points'),
    frenzyBadge: $('frenzy-badge'), frenzySeconds: $('frenzy-seconds'),
    generatorList: $('generator-list'), upgradeList: $('upgrade-list'),
    upgradesEmpty: $('upgrades-empty'), upgradesDot: $('upgrades-dot'),
    achievementList: $('achievement-list'), achievementsSummary: $('achievements-summary'),
    phraseList: $('phrase-list'), phrasesSummary: $('phrases-summary'),
    statsList: $('stats-list'), prestigeInfo: $('prestige-info'),
    prestigeButton: $('prestige-button'), syncStatus: $('sync-status'),
    accountStatus: $('account-status'), loginButton: $('login-button'),
    syncButton: $('sync-button'), logoutButton: $('logout-button'),
    saveCode: $('save-code'), toast: $('toast'),
    modal: $('modal'), modalTitle: $('modal-title'), modalText: $('modal-text'),
    modalConfirm: $('modal-confirm'), modalCancel: $('modal-cancel')
  };

  const fmt = Logic.formatNumber;
  let toastTimer = null;

  function toast(message) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 4200);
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

  function frenzyMultiplier() {
    return Date.now() < frenzyUntil ? 3 : 1;
  }

  function comboBonus() {
    return Math.min(0.5, combo * 0.01); // +1 % por combo, máximo +50 %
  }

  function currentPhrase() {
    const unlocked = DATA.PHRASES.filter((p) => state.phrases.indexOf(p.id) !== -1);
    return unlocked[phraseIndex % unlocked.length] || DATA.PHRASES[0];
  }

  function save() {
    state.stats.lastSavedAt = Date.now();
    saveManager.save(state);
    scheduleCloudSync();
  }

  // Sube la partida a la nube unos segundos después del último cambio,
  // solo si Supabase está configurado y hay sesión iniciada.
  function scheduleCloudSync() {
    if (!cloud.isConfigured() || !cloud.currentUser()) return;
    if (cloudSyncTimer) return; // ya hay una subida programada
    cloudSyncTimer = setTimeout(() => {
      cloudSyncTimer = null;
      syncNow(false);
    }, 20000);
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
        saveManager.save(state, { keepTimestamp: true });
        toast('☁️ Partida descargada de tu cuenta.' +
          (offline.gained >= 1 ? ' +' + fmt(offline.gained) + ' risas sin conexión.' : ''));
        afterChange();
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
          saveManager.save(state, { keepTimestamp: true });
          toast('☁️ Partida de tu cuenta restaurada.');
          afterChange();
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
      renderStats();
    }
  }

  function announceUnlocks(unlocks) {
    unlocks.achievements.forEach((a) => toast('🏆 Logro desbloqueado: ' + a.name));
    unlocks.phrases.forEach((p) => toast('💬 Frase desbloqueada: ' + p.text));
  }

  function afterChange() {
    announceUnlocks(Logic.checkUnlocks(state));
    render();
  }

  // ---------- Render ----------
  function renderCounters() {
    els.risas.textContent = fmt(state.risas);
    els.pps.textContent = fmt(Logic.productionPerSecond(state) * frenzyMultiplier()) + ' risas/s';
    els.clickPower.textContent = '+' + fmt(Logic.clickValue(state) * frenzyMultiplier()) + ' por clic';
    els.prestigeBadge.hidden = state.prestigePoints <= 0;
    els.prestigePoints.textContent = fmt(state.prestigePoints);
    const frenzyLeft = Math.ceil((frenzyUntil - Date.now()) / 1000);
    els.frenzyBadge.hidden = frenzyLeft <= 0;
    if (frenzyLeft > 0) els.frenzySeconds.textContent = frenzyLeft;
    els.combo.hidden = combo < 5;
    els.comboCount.textContent = combo;
    els.comboBonus.textContent = '+' + Math.round(comboBonus() * 100) + ' %';
    els.phrase.textContent = currentPhrase().text;
  }

  function renderGenerators() {
    els.generatorList.innerHTML = '';
    DATA.GENERATORS.forEach((def) => {
      const owned = state.generators[def.id] || 0;
      const qty = buyAmount === 'max'
        ? Math.max(1, Logic.maxAffordable(state, def.id))
        : buyAmount;
      const cost = Logic.generatorCost(state, def.id, qty);
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'shop-item';
      btn.disabled = state.risas < cost;
      btn.setAttribute('aria-label',
        'Comprar ' + qty + ' × ' + def.name + ' por ' + fmt(cost) + ' risas');
      btn.innerHTML =
        '<span class="shop-icon" aria-hidden="true">' + def.icon + '</span>' +
        '<span class="shop-main"><span class="shop-name"></span>' +
        '<span class="shop-desc"></span></span>' +
        '<span class="shop-meta"><span class="shop-owned">' + owned + '</span><br>' +
        '<span class="shop-cost">😂 ' + fmt(cost) + (qty > 1 ? ' (×' + qty + ')' : '') + '</span><br>' +
        '<span class="shop-prod">' + fmt(Logic.generatorProduction(state, def.id)) + '/s</span></span>';
      btn.querySelector('.shop-name').textContent = def.name;
      btn.querySelector('.shop-desc').textContent = def.description;
      btn.addEventListener('click', () => {
        const result = Logic.buyGenerator(state, def.id, qty);
        if (result.ok) { save(); afterChange(); }
      });
      li.appendChild(btn);
      els.generatorList.appendChild(li);
    });
  }

  function renderUpgrades() {
    const available = Logic.availableUpgrades(state);
    els.upgradeList.innerHTML = '';
    els.upgradesEmpty.hidden = available.length > 0;
    els.upgradesDot.hidden = !available.some((u) => state.risas >= u.cost);
    available.forEach((def) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'shop-item';
      btn.disabled = state.risas < def.cost;
      btn.innerHTML =
        '<span class="shop-icon" aria-hidden="true">' + def.icon + '</span>' +
        '<span class="shop-main"><span class="shop-name"></span>' +
        '<span class="shop-desc"></span></span>' +
        '<span class="shop-meta"><span class="shop-cost">😂 ' + fmt(def.cost) + '</span></span>';
      btn.querySelector('.shop-name').textContent = def.name;
      btn.querySelector('.shop-desc').textContent = def.description;
      btn.addEventListener('click', () => {
        const result = Logic.buyUpgrade(state, def.id);
        if (result.ok) {
          toast('⬆️ Mejora comprada: ' + def.name);
          save(); afterChange();
        }
      });
      li.appendChild(btn);
      els.upgradeList.appendChild(li);
    });
  }

  function renderAchievements() {
    const unlocked = state.achievements.length;
    els.achievementsSummary.textContent =
      'Has desbloqueado ' + unlocked + ' de ' + DATA.ACHIEVEMENTS.length + ' logros.';
    els.achievementList.innerHTML = '';
    DATA.ACHIEVEMENTS.forEach((def) => {
      const got = state.achievements.indexOf(def.id) !== -1;
      const li = document.createElement('li');
      li.className = 'badge-item' + (got ? '' : ' locked');
      li.innerHTML = '<span class="shop-icon" aria-hidden="true">' +
        (got ? def.icon : '🔒') + '</span><div class="badge-name"></div>' +
        '<div class="badge-desc"></div>';
      li.querySelector('.badge-name').textContent = def.name;
      li.querySelector('.badge-desc').textContent = def.description;
      els.achievementList.appendChild(li);
    });
  }

  function renderPhrases() {
    els.phrasesSummary.textContent =
      'Colección de frases: ' + state.phrases.length + ' de ' + DATA.PHRASES.length + '. ' +
      'Las desbloqueadas aparecen bajo el botón principal.';
    els.phraseList.innerHTML = '';
    DATA.PHRASES.forEach((def) => {
      const got = state.phrases.indexOf(def.id) !== -1;
      const li = document.createElement('li');
      li.className = 'phrase-item' + (got ? '' : ' locked');
      li.textContent = got ? def.text : 'Frase por desbloquear… sigue acumulando risas.';
      els.phraseList.appendChild(li);
    });
  }

  function renderStats() {
    const rows = [
      ['Risas actuales', fmt(state.risas)],
      ['Producción', fmt(Logic.productionPerSecond(state)) + ' risas/s'],
      ['Valor por clic', fmt(Logic.clickValue(state)) + ' risas'],
      ['Probabilidad de crítico', Math.round(Logic.critChance(state) * 100) + ' % (×' + Logic.CRIT_MULTIPLIER + ')'],
      ['Risas en esta partida', fmt(state.totalRun)],
      ['Risas en total (histórico)', fmt(state.totalLifetime)],
      ['Clics totales', fmt(state.clicks)],
      ['Generadores', fmt(Logic.metricValue(state, 'generatorsTotal'))],
      ['Mejor combo', fmt(state.stats.maxCombo)],
      ['Memes dorados atrapados', fmt(state.stats.goldenMemes)],
      ['Estrellas virales', fmt(state.prestigePoints) +
        ' (×' + Logic.prestigeMultiplier(state).toFixed(2).replace('.', ',') + ')'],
      ['Prestigios realizados', fmt(state.prestigeCount)],
      ['Tiempo jugado', Logic.formatDuration(state.stats.playSeconds)],
      ['Partida creada', new Date(state.stats.startedAt).toLocaleDateString('es-ES')]
    ];
    els.statsList.innerHTML = '';
    rows.forEach(([label, value]) => {
      const dt = document.createElement('dt'); dt.textContent = label;
      const dd = document.createElement('dd'); dd.textContent = value;
      els.statsList.appendChild(dt); els.statsList.appendChild(dd);
    });

    const gain = Logic.prestigeGain(state);
    els.prestigeInfo.textContent = gain >= 1
      ? 'Ahora mismo ganarías ' + gain + ' estrella(s) viral(es).'
      : 'Necesitas ' + fmt(Logic.nextPrestigeAt(state)) +
        ' risas en esta partida para tu primera estrella viral (llevas ' +
        fmt(state.totalRun) + ').';
    els.prestigeButton.disabled = gain < 1;
    els.prestigeButton.textContent = gain >= 1
      ? 'Hacer prestigio (+' + gain + ' ★)'
      : 'Hacer prestigio';

    const user = cloud.currentUser();
    if (!cloud.isConfigured()) {
      els.accountStatus.textContent =
        'La sincronización con cuenta de Google aún no está configurada en ' +
        'esta copia del juego. Tu progreso se guarda en este dispositivo y ' +
        'puedes moverlo con el código de partida.';
      els.loginButton.hidden = true;
      els.syncButton.hidden = true;
      els.logoutButton.hidden = true;
    } else if (user) {
      els.accountStatus.textContent =
        'Sesión iniciada como ' + (user.email || 'tu cuenta de Google') +
        '. Tu progreso se sincroniza entre Windows y Android automáticamente.';
      els.loginButton.hidden = true;
      els.syncButton.hidden = false;
      els.logoutButton.hidden = false;
    } else {
      els.accountStatus.textContent =
        'Inicia sesión con Google para compartir tu progreso entre ' +
        'Windows y Android. Sin sesión, la partida se guarda solo aquí.';
      els.loginButton.hidden = false;
      els.syncButton.hidden = true;
      els.logoutButton.hidden = true;
    }
    els.syncStatus.textContent =
      'La partida se guarda automáticamente en este dispositivo. El código ' +
      'de partida sirve como respaldo manual entre plataformas.';
  }

  function render() {
    renderCounters();
    renderGenerators();
    renderUpgrades();
    renderAchievements();
    renderPhrases();
    renderStats();
  }

  // ---------- Clic principal ----------
  function spawnFloater(text, crit, x, y) {
    const el = document.createElement('span');
    el.className = 'floater' + (crit ? ' crit' : '');
    el.textContent = text;
    el.style.left = (x + (Math.random() * 60 - 30)) + 'px';
    el.style.top = (y - 10) + 'px';
    els.floaters.appendChild(el);
    setTimeout(() => el.remove(), 950);
  }

  els.memeButton.addEventListener('click', (event) => {
    const now = Date.now();
    combo = now - lastClickAt < 1500 ? combo + 1 : 1;
    lastClickAt = now;
    if (combo > state.stats.maxCombo) state.stats.maxCombo = combo;

    const crit = Math.random() < Logic.critChance(state);
    let value = Logic.clickValue(state) * frenzyMultiplier() * (1 + comboBonus());
    if (crit) value *= Logic.CRIT_MULTIPLIER;
    Logic.addRisas(state, value);
    state.clicks += 1;

    els.memeFace.textContent = FACES[Math.floor(Math.random() * FACES.length)];
    els.memeButton.classList.remove('pop');
    void els.memeButton.offsetWidth; // reinicia la animación
    els.memeButton.classList.add('pop');

    const rect = els.memeButton.getBoundingClientRect();
    const wrapRect = els.floaters.getBoundingClientRect();
    const x = (event.clientX || rect.left + rect.width / 2) - wrapRect.left;
    const y = (event.clientY || rect.top + rect.height / 2) - wrapRect.top;
    spawnFloater('+' + fmt(value) + (crit ? ' ¡CRÍTICO!' : ''), crit, x, y);

    if (state.clicks % 7 === 0) {
      els.event.textContent =
        DATA.CLICK_PHRASES[Math.floor(Math.random() * DATA.CLICK_PHRASES.length)];
    }
    if (state.clicks % 15 === 0) phraseIndex += 1;
    afterChange();
  });

  // ---------- Meme dorado (evento) ----------
  function scheduleGolden() {
    clearTimeout(goldenTimer);
    const delay = 45000 + Math.random() * 60000; // entre 45 y 105 s
    goldenTimer = setTimeout(showGolden, delay);
  }
  function showGolden() {
    const wrap = $('meme-wrap');
    els.golden.style.left = (Math.random() * 75) + '%';
    els.golden.style.top = (Math.random() * 65) + '%';
    els.golden.hidden = false;
    setTimeout(() => {
      if (!els.golden.hidden) { els.golden.hidden = true; scheduleGolden(); }
    }, 12000);
    void wrap;
  }
  els.golden.addEventListener('click', () => {
    els.golden.hidden = true;
    state.stats.goldenMemes += 1;
    if (Math.random() < 0.5) {
      frenzyUntil = Date.now() + 20000;
      els.event.textContent = '🌟 ¡Meme dorado! Frenesí ×3 durante 20 segundos.';
      toast('🔥 ¡Frenesí viral ×3!');
    } else {
      const bonus = Math.max(
        Logic.clickValue(state) * 50,
        Logic.productionPerSecond(state) * 120
      );
      Logic.addRisas(state, bonus);
      els.event.textContent = '🌟 ¡Meme dorado! +' + fmt(bonus) + ' risas al instante.';
      toast('🌟 +' + fmt(bonus) + ' risas');
    }
    save();
    afterChange();
    scheduleGolden();
  });

  // ---------- Pestañas y cantidad de compra ----------
  document.querySelectorAll('[data-tab]').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('[data-tab]').forEach((t) =>
        t.setAttribute('aria-selected', String(t === tab)));
      ['generators', 'upgrades', 'achievements', 'phrases', 'stats'].forEach((name) => {
        $('tab-' + name).hidden = name !== tab.dataset.tab;
      });
      render();
    });
  });
  document.querySelectorAll('[data-amount]').forEach((btn) => {
    btn.addEventListener('click', () => {
      buyAmount = btn.dataset.amount === 'max' ? 'max' : Number(btn.dataset.amount);
      document.querySelectorAll('[data-amount]').forEach((b) =>
        b.setAttribute('aria-pressed', String(b === btn)));
      renderGenerators();
    });
  });

  // ---------- Prestigio, exportar/importar, reinicio ----------
  els.prestigeButton.addEventListener('click', async () => {
    const gain = Logic.prestigeGain(state);
    if (gain < 1) return;
    const ok = await confirmModal(
      '¿Hacer prestigio?',
      'Perderás tus risas, generadores y mejoras actuales, y ganarás ' + gain +
      ' estrella(s) viral(es) (+10 % permanente cada una). Logros, frases y ' +
      'estadísticas se conservan.',
      'Sí, nueva temporada'
    );
    if (!ok) return;
    const result = Logic.doPrestige(state);
    if (result.ok) {
      combo = 0;
      frenzyUntil = 0;
      toast('🔁 ¡Nueva temporada! +' + result.gain + ' ★');
      save();
      afterChange();
    }
  });

  $('export-button').addEventListener('click', async () => {
    save();
    const code = saveManager.exportCode(state);
    els.saveCode.value = code;
    els.saveCode.select();
    try {
      await navigator.clipboard.writeText(code);
      toast('📋 Código copiado. Pégalo en el otro dispositivo para importar tu partida.');
    } catch (err) {
      toast('Código generado: cópialo del cuadro de texto.');
    }
  });

  $('import-button').addEventListener('click', async () => {
    const code = els.saveCode.value.trim();
    if (!code) { toast('Pega primero un código de partida en el cuadro.'); return; }
    let imported;
    try {
      imported = saveManager.importCode(code);
    } catch (err) {
      toast('⚠️ ' + err.message);
      return;
    }
    const ok = await confirmModal(
      '¿Importar esta partida?',
      'Sustituirá tu partida actual en este dispositivo por la del código (' +
      fmt(imported.totalLifetime) + ' risas históricas, ' +
      fmt(imported.prestigePoints) + ' ★). Esta acción no se puede deshacer.',
      'Sí, importar'
    );
    if (!ok) return;
    state = imported;
    combo = 0;
    frenzyUntil = 0;
    const offline = Logic.applyOfflineEarnings(state, Date.now());
    save();
    toast('✅ Partida importada.' +
      (offline.gained > 0 ? ' Ganancias sin conexión: +' + fmt(offline.gained) + ' risas.' : ''));
    afterChange();
  });

  $('reset-button').addEventListener('click', async () => {
    const first = await confirmModal(
      '¿Borrar la partida por completo?',
      'Se perderán risas, generadores, mejoras, logros, frases y estrellas ' +
      'virales de este dispositivo. Si quieres conservarla, exporta antes el código.',
      'Continuar'
    );
    if (!first) return;
    const second = await confirmModal(
      'Última confirmación',
      '¿Seguro? No hay papelera de reciclaje para memes.',
      'Sí, borrar todo'
    );
    if (!second) return;
    saveManager.clear();
    state = Logic.createInitialState();
    combo = 0;
    frenzyUntil = 0;
    phraseIndex = 0;
    els.saveCode.value = '';
    save();
    toast('🗑️ Partida borrada. ¡A crear memes desde cero!');
    afterChange();
  });

  // ---------- Cuenta de Google y sincronización ----------
  els.loginButton.addEventListener('click', async () => {
    try {
      await cloud.signInWithGoogle();
    } catch (err) {
      toast('⚠️ ' + err.message);
    }
  });
  els.syncButton.addEventListener('click', () => syncNow(true));
  els.logoutButton.addEventListener('click', async () => {
    await cloud.signOut();
    toast('Sesión cerrada. Tu partida sigue guardada en este dispositivo.');
    renderStats();
  });

  async function handleAuthReturn(url) {
    try {
      const loggedIn = await cloud.handleAuthCallback(url);
      if (loggedIn) {
        toast('✅ Sesión iniciada con Google. Sincronizando tu progreso…');
        renderStats();
        await syncNow(true);
      }
    } catch (err) {
      toast('⚠️ ' + err.message);
    }
  }
  // Retorno OAuth en web (?code=…) y deep links en apps nativas.
  if (/[?&]code=|#access_token=/.test(window.location.href)) {
    handleAuthReturn(window.location.href).then(() => {
      window.history.replaceState(null, '', window.location.pathname);
    });
  }
  window.MemeLokuraSupabase.attachDeepLinkHandler(handleAuthReturn);

  // ---------- Arranque: ganancias offline + bucle principal ----------
  const offline = Logic.applyOfflineEarnings(state, Date.now());
  if (offline.gained >= 1 && offline.secondsAway >= 60) {
    setTimeout(() => {
      toast('🌙 Mientras no estabas: +' + fmt(offline.gained) + ' risas (' +
        Logic.formatDuration(offline.cappedSeconds) + ' al ' +
        Math.round(offline.efficiency * 100) + ' %).');
    }, 600);
  }
  announceUnlocks(Logic.checkUnlocks(state));
  render();
  save();
  scheduleGolden();
  if (cloud.isConfigured() && cloud.currentUser()) {
    setTimeout(() => syncNow(false), 1200);
  }

  let lastTick = Date.now();
  let sinceSave = 0;
  setInterval(() => {
    const now = Date.now();
    const seconds = Math.min(5, (now - lastTick) / 1000);
    lastTick = now;
    if (combo > 0 && now - lastClickAt > 2500) combo = 0;
    Logic.applyTick(state, seconds, frenzyMultiplier());
    state.stats.playSeconds += seconds;
    sinceSave += seconds;
    if (sinceSave >= 5) { sinceSave = 0; save(); }
    announceUnlocks(Logic.checkUnlocks(state));
    renderCounters();
    // Actualiza precios/disponibilidad sin reconstruir en cada tick si
    // el jugador está interactuando con la lista: basta 2 veces por segundo.
    renderGenerators();
    renderUpgrades();
  }, 500);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      save();
      syncNow(false);
    } else {
      lastTick = Date.now();
      syncNow(false);
    }
  });
  window.addEventListener('beforeunload', save);

  // PWA: el service worker solo funciona en https o localhost.
  if ('serviceWorker' in navigator && /^https?:$/.test(window.location.protocol)) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* sin PWA, el juego sigue */ });
  }
})();
