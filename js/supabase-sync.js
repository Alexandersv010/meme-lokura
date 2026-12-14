/*
 * Meme lokura — sincronización con Supabase Auth (Google) + Postgres.
 *
 * Sin dependencias: usa directamente las APIs REST de Supabase
 * (GoTrue para autenticación con flujo OAuth + PKCE, PostgREST para la
 * tabla de partidas). La tabla está protegida con Row Level Security,
 * así que cada jugador solo puede leer/escribir su propia partida
 * (ver supabase/schema.sql).
 *
 * Si no hay configuración en js/config.js, isConfigured() devuelve
 * false y el juego funciona solo en local, sin errores.
 */
(function (root, factory) {
  const deps = typeof module !== 'undefined' && module.exports
    ? { Logic: require('./game-logic.js'), Save: require('./save-adapter.js') }
    : { Logic: root.MemeLokuraLogic, Save: root.MemeLokuraSave };
  const api = factory(deps.Logic, deps.Save);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MemeLokuraSupabase = api;
})(typeof self !== 'undefined' ? self : this, function (Logic, Save) {
  'use strict';

  const SESSION_KEY = 'meme-lokura-supabase-session';
  const VERIFIER_KEY = 'meme-lokura-pkce-verifier';

  function base64Url(bytes) {
    let raw = '';
    bytes.forEach((b) => { raw += String.fromCharCode(b); });
    return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function randomVerifier() {
    const bytes = new Uint8Array(48);
    crypto.getRandomValues(bytes);
    return base64Url(bytes);
  }

  async function pkceChallenge(verifier) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return base64Url(new Uint8Array(digest));
  }

  function platform() {
    if (typeof window === 'undefined') return 'web';
    if (window.Capacitor && window.Capacitor.isNativePlatform &&
        window.Capacitor.isNativePlatform()) return 'android';
    if (window.__TAURI__ || window.__TAURI_INTERNALS__) return 'windows';
    return 'web';
  }

  function SupabaseSyncAdapter(config, storage) {
    this.config = (config && config.supabase) || {};
    this.storage = storage ||
      (typeof localStorage !== 'undefined' ? localStorage : null);
    this.session = this.readSession();
  }

  SupabaseSyncAdapter.prototype.isConfigured = function () {
    return Boolean(this.config.enabled && this.config.url && this.config.anonKey);
  };

  SupabaseSyncAdapter.prototype.readSession = function () {
    try {
      const raw = this.storage && this.storage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (err) { return null; }
  };

  SupabaseSyncAdapter.prototype.storeSession = function (session) {
    this.session = session;
    try {
      if (session) this.storage.setItem(SESSION_KEY, JSON.stringify(session));
      else this.storage.removeItem(SESSION_KEY);
    } catch (err) { /* almacenamiento no disponible: sesión solo en memoria */ }
  };

  SupabaseSyncAdapter.prototype.currentUser = function () {
    return this.session && this.session.user ? this.session.user : null;
  };

  SupabaseSyncAdapter.prototype.redirectUrl = function () {
    const redirects = this.config.redirects || {};
    const kind = platform();
    if (kind === 'android') return redirects.android;
    if (kind === 'windows') return redirects.windows;
    return redirects.web ||
      (window.location.origin + window.location.pathname);
  };

  /**
   * Inicia sesión con Google. En web redirige la pestaña; en Android
   * (Capacitor) abre el navegador del sistema y vuelve por deep link
   * app.memelokura://auth-callback; en Windows (Tauri) igual con
   * memelokura://auth-callback. El retorno lo procesa handleAuthCallback().
   */
  SupabaseSyncAdapter.prototype.signInWithGoogle = async function () {
    if (!this.isConfigured()) throw new Error('Supabase no está configurado todavía.');
    const verifier = randomVerifier();
    try { this.storage.setItem(VERIFIER_KEY, verifier); } catch (err) { /* noop */ }
    const challenge = await pkceChallenge(verifier);
    const params = new URLSearchParams({
      provider: 'google',
      redirect_to: this.redirectUrl(),
      code_challenge: challenge,
      code_challenge_method: 's256'
    });
    const url = this.config.url + '/auth/v1/authorize?' + params.toString();
    const kind = platform();
    if (kind === 'android' && window.Capacitor && window.Capacitor.Plugins &&
        window.Capacitor.Plugins.Browser) {
      await window.Capacitor.Plugins.Browser.open({ url });
    } else if (kind === 'windows' && window.__TAURI__ &&
               window.__TAURI__.opener && window.__TAURI__.opener.openUrl) {
      await window.__TAURI__.opener.openUrl(url);
    } else {
      window.location.assign(url);
    }
  };

  /**
   * Procesa la URL de retorno de OAuth (?code=… de PKCE o, como
   * respaldo, #access_token=…). Devuelve true si había sesión que crear.
   */
  SupabaseSyncAdapter.prototype.handleAuthCallback = async function (urlString) {
    if (!this.isConfigured()) return false;
    let url;
    try { url = new URL(urlString || window.location.href); } catch (err) { return false; }
    const code = url.searchParams.get('code');
    const hash = new URLSearchParams((url.hash || '').replace(/^#/, ''));
    if (code) {
      let verifier = null;
      try { verifier = this.storage.getItem(VERIFIER_KEY); } catch (err) { /* noop */ }
      const res = await fetch(this.config.url + '/auth/v1/token?grant_type=pkce', {
        method: 'POST',
        headers: { apikey: this.config.anonKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ auth_code: code, code_verifier: verifier })
      });
      if (!res.ok) throw new Error('No se pudo completar el inicio de sesión con Google.');
      this.storeSession(normalizeSession(await res.json()));
      try { this.storage.removeItem(VERIFIER_KEY); } catch (err) { /* noop */ }
      return true;
    }
    if (hash.get('access_token')) {
      this.storeSession(normalizeSession({
        access_token: hash.get('access_token'),
        refresh_token: hash.get('refresh_token'),
        expires_in: Number(hash.get('expires_in') || 3600)
      }));
      await this.fetchUser();
      return true;
    }
    return false;
  };

  function normalizeSession(data) {
    return {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + (Number(data.expires_in || 3600) * 1000),
      user: data.user || null
    };
  }

  SupabaseSyncAdapter.prototype.fetchUser = async function () {
    const res = await fetch(this.config.url + '/auth/v1/user', {
      headers: {
        apikey: this.config.anonKey,
        Authorization: 'Bearer ' + this.session.access_token
      }
    });
    if (res.ok) {
      this.session.user = await res.json();
      this.storeSession(this.session);
    }
    return this.currentUser();
  };

  SupabaseSyncAdapter.prototype.ensureSession = async function () {
    if (!this.session) return null;
    if (!this.session.user) await this.fetchUser();
    if (Date.now() < this.session.expires_at - 60000) return this.session;
    if (!this.session.refresh_token) { this.storeSession(null); return null; }
    const res = await fetch(this.config.url + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { apikey: this.config.anonKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: this.session.refresh_token })
    });
    if (!res.ok) { this.storeSession(null); return null; }
    const data = await res.json();
    const user = this.session.user;
    this.storeSession(normalizeSession(data));
    if (!this.session.user) this.session.user = user || data.user || null;
    this.storeSession(this.session);
    return this.session;
  };

  SupabaseSyncAdapter.prototype.signOut = async function () {
    if (this.session && this.isConfigured()) {
      try {
        await fetch(this.config.url + '/auth/v1/logout', {
          method: 'POST',
          headers: {
            apikey: this.config.anonKey,
            Authorization: 'Bearer ' + this.session.access_token
          }
        });
      } catch (err) { /* cerrar en local aunque falle la red */ }
    }
    this.storeSession(null);
  };

  SupabaseSyncAdapter.prototype.restHeaders = function () {
    return {
      apikey: this.config.anonKey,
      Authorization: 'Bearer ' + this.session.access_token,
      'Content-Type': 'application/json'
    };
  };

  /** Descarga la partida remota del jugador o null si aún no tiene. */
  SupabaseSyncAdapter.prototype.pullSave = async function () {
    const session = await this.ensureSession();
    if (!session || !session.user) throw new Error('Inicia sesión para sincronizar.');
    const table = this.config.table || 'game_saves';
    const url = this.config.url + '/rest/v1/' + table +
      '?select=save_data,revision,client_updated_at&user_id=eq.' +
      encodeURIComponent(session.user.id);
    const res = await fetch(url, { headers: this.restHeaders() });
    if (!res.ok) throw new Error('No se pudo descargar tu partida de la nube.');
    const rows = await res.json();
    if (!rows.length) return null;
    return Logic.sanitizeState(rows[0].save_data);
  };

  /** Sube (upsert) la partida local como la del jugador. */
  SupabaseSyncAdapter.prototype.pushSave = async function (state) {
    const session = await this.ensureSession();
    if (!session || !session.user) throw new Error('Inicia sesión para sincronizar.');
    const table = this.config.table || 'game_saves';
    const body = {
      user_id: session.user.id,
      save_data: state,
      save_version: state.version || Logic.SAVE_VERSION,
      revision: (state.sync && state.sync.revision) || 0,
      client_updated_at: new Date((state.sync && state.sync.updatedAt) || Date.now()).toISOString(),
      device_id: (state.sync && state.sync.deviceId) || null
    };
    const res = await fetch(this.config.url + '/rest/v1/' + table, {
      method: 'POST',
      headers: Object.assign(this.restHeaders(), {
        Prefer: 'resolution=merge-duplicates,return=minimal'
      }),
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('No se pudo subir tu partida a la nube.');
    return true;
  };

  /**
   * Sincroniza en ambos sentidos según decideSync().
   * Devuelve { action: 'push'|'pull'|'none'|'conflict', remote? }.
   * En 'conflict' no toca nada: la interfaz pregunta al jugador y luego
   * llama a pushSave() o adopta `remote` según su elección.
   */
  SupabaseSyncAdapter.prototype.sync = async function (localState) {
    const remote = await this.pullSave();
    const action = Save.decideSync(localState, remote);
    if (action === 'push') {
      await this.pushSave(localState);
      localState.sync.lastSyncedAt = localState.sync.updatedAt;
    } else if (action === 'pull' && remote) {
      remote.sync.lastSyncedAt = remote.sync.updatedAt;
    } else if (action === 'none') {
      localState.sync.lastSyncedAt = localState.sync.updatedAt;
    }
    return { action, remote };
  };

  /**
   * Escucha deep links de retorno de OAuth en apps nativas.
   * Android/Capacitor: evento appUrlOpen del plugin App.
   * Windows/Tauri: evento del plugin deep-link.
   * `onUrl(url)` debe llamar a handleAuthCallback(url).
   */
  function attachDeepLinkHandler(onUrl) {
    if (typeof window === 'undefined') return;
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App) {
      window.Capacitor.Plugins.App.addListener('appUrlOpen', (event) => {
        if (event && event.url) onUrl(event.url);
      });
    }
    if (window.__TAURI__ && window.__TAURI__.event && window.__TAURI__.event.listen) {
      window.__TAURI__.event.listen('deep-link://new-url', (event) => {
        const urls = event && event.payload;
        if (Array.isArray(urls)) urls.forEach(onUrl);
        else if (typeof urls === 'string') onUrl(urls);
      });
    }
  }

  return { SupabaseSyncAdapter, attachDeepLinkHandler, platform };
});
