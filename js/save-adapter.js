/*
 * Meme lokura — adaptador de guardado / sincronización.
 *
 * La interfaz es deliberadamente pequeña para poder cambiar el destino
 * del guardado sin tocar el juego:
 *
 *   load()          -> partida guardada o null
 *   save(state)     -> persiste la partida
 *   clear()         -> borra la partida
 *   exportCode(state) / importCode(code) -> código de respaldo portable
 *
 * Hoy: LocalSaveAdapter (localStorage) + código exportable y, si se
 * configura en js/config.js, SupabaseSyncAdapter (js/supabase-sync.js)
 * con cuenta de Google. Sin configurar, todo sigue funcionando en local.
 */
(function (root, factory) {
  const logic = typeof module !== 'undefined' && module.exports
    ? require('./game-logic.js')
    : root.MemeLokuraLogic;
  const api = factory(logic);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MemeLokuraSave = api;
})(typeof self !== 'undefined' ? self : this, function (Logic) {
  'use strict';

  const CODE_PREFIX = 'ML1.';

  function checksum(text) {
    // FNV-1a de 32 bits: detecta códigos truncados o alterados al copiar.
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
  }

  function utf8ToBase64Url(text) {
    let binary;
    if (typeof Buffer !== 'undefined') {
      binary = Buffer.from(text, 'utf8').toString('base64');
    } else {
      const bytes = new TextEncoder().encode(text);
      let raw = '';
      bytes.forEach((b) => { raw += String.fromCharCode(b); });
      binary = btoa(raw);
    }
    return binary.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToUtf8(code) {
    const base64 = code.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(padded, 'base64').toString('utf8');
    }
    const raw = atob(padded);
    const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function exportCode(state) {
    const payload = JSON.stringify(state);
    const body = utf8ToBase64Url(payload);
    return CODE_PREFIX + body + '.' + checksum(body);
  }

  function importCode(code) {
    if (typeof code !== 'string') throw new Error('El código no es texto.');
    const trimmed = code.trim();
    if (trimmed.indexOf(CODE_PREFIX) !== 0) {
      throw new Error('Este código no parece de Meme lokura (debe empezar por «ML1.»).');
    }
    const rest = trimmed.slice(CODE_PREFIX.length);
    const dot = rest.lastIndexOf('.');
    if (dot <= 0) throw new Error('Código incompleto: falta la parte final de comprobación.');
    const body = rest.slice(0, dot);
    const expected = rest.slice(dot + 1);
    if (checksum(body) !== expected) {
      throw new Error('El código está dañado o incompleto. Cópialo entero y vuelve a intentarlo.');
    }
    let parsed;
    try {
      parsed = JSON.parse(base64UrlToUtf8(body));
    } catch (err) {
      throw new Error('No se ha podido leer la partida de ese código.');
    }
    return Logic.sanitizeState(parsed);
  }

  /** Guardado local en el dispositivo (Windows, Android o navegador). */
  function LocalSaveAdapter(storage, key) {
    this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    this.key = key || 'meme-lokura-save-v1';
  }
  LocalSaveAdapter.prototype.load = function () {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(this.key);
      return raw ? Logic.sanitizeState(JSON.parse(raw)) : null;
    } catch (err) {
      return null;
    }
  };
  LocalSaveAdapter.prototype.save = function (state) {
    if (!this.storage) return false;
    try {
      this.storage.setItem(this.key, JSON.stringify(state));
      return true;
    } catch (err) {
      return false;
    }
  };
  LocalSaveAdapter.prototype.clear = function () {
    if (this.storage) this.storage.removeItem(this.key);
  };

  function deviceId(storage) {
    const KEY = 'meme-lokura-device-id';
    try {
      let id = storage && storage.getItem(KEY);
      if (!id) {
        id = 'dev-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
        if (storage) storage.setItem(KEY, id);
      }
      return id;
    } catch (err) {
      return 'dev-unknown';
    }
  }

  /**
   * Resolución de conflictos entre la partida local y la de la nube.
   * Compara marca temporal de último cambio (sync.updatedAt) y revisión:
   *  - 'push'     : la local es más reciente → subir.
   *  - 'pull'     : la remota es más reciente → descargar.
   *  - 'conflict' : ambas cambiaron desde la última sincronización y
   *                 ninguna es claramente más nueva → preguntar al jugador.
   *  - 'none'     : ya están iguales.
   */
  function decideSync(local, remote) {
    if (!remote) return 'push';
    if (!local) return 'pull';
    const l = local.sync || {};
    const r = remote.sync || {};
    const localUpdated = l.updatedAt || 0;
    const remoteUpdated = r.updatedAt || 0;
    if (localUpdated === remoteUpdated && (l.revision || 0) === (r.revision || 0)) return 'none';
    const localChangedSinceSync = localUpdated > (l.lastSyncedAt || 0);
    const remoteChangedSinceSync = remoteUpdated > (l.lastSyncedAt || 0);
    const SKEW_MS = 2 * 60 * 1000; // tolerancia de relojes entre dispositivos
    if (localChangedSinceSync && remoteChangedSinceSync &&
        Math.abs(localUpdated - remoteUpdated) <= SKEW_MS) {
      return 'conflict';
    }
    if (remoteUpdated > localUpdated + SKEW_MS) return 'pull';
    if (localUpdated > remoteUpdated + SKEW_MS) return 'push';
    // Dentro de la tolerancia: gana la revisión mayor; si empatan, la
    // partida con más risas históricas (nunca se pierde progreso).
    if ((r.revision || 0) > (l.revision || 0)) return 'pull';
    if ((l.revision || 0) > (r.revision || 0)) return 'push';
    return (remote.totalLifetime || 0) > (local.totalLifetime || 0) ? 'pull' : 'push';
  }

  /**
   * Punto único que usa el juego para el guardado local. La nube la
   * gestiona SupabaseSyncAdapter (js/supabase-sync.js) usando este mismo
   * formato de partida y decideSync() para los conflictos.
   */
  function SaveManager(config, storage) {
    this.storage = storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    this.local = new LocalSaveAdapter(this.storage, config && config.saveKey);
    this.deviceId = deviceId(this.storage);
  }
  SaveManager.prototype.load = function () { return this.local.load(); };
  SaveManager.prototype.save = function (state, options) {
    const opts = options || {};
    state.sync = state.sync || { revision: 0, updatedAt: 0, lastSyncedAt: 0, deviceId: null };
    if (!opts.keepTimestamp) {
      state.sync.revision = (state.sync.revision || 0) + 1;
      state.sync.updatedAt = Date.now();
    }
    state.sync.deviceId = this.deviceId;
    return this.local.save(state);
  };
  SaveManager.prototype.clear = function () { this.local.clear(); };
  SaveManager.prototype.exportCode = exportCode;
  SaveManager.prototype.importCode = importCode;

  return { exportCode, importCode, LocalSaveAdapter, SaveManager, decideSync, CODE_PREFIX };
});
