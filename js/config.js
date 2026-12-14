/*
 * Meme lokura — configuración de sincronización entre plataformas.
 *
 * ESTADO ACTUAL: sin configurar. El juego funciona 100 % en local
 * (guardado en el dispositivo + exportar/importar código) hasta que
 * rellenes los datos de tu proyecto de Supabase.
 *
 * Para activar el progreso compartido con cuenta de Google:
 *   1. Crea el proyecto y la tabla siguiendo supabase/README o el README
 *      principal (SQL en supabase/schema.sql).
 *   2. Rellena `url` y `anonKey` con los valores PÚBLICOS de tu proyecto
 *      (Project Settings → API). La anon/publishable key es segura en el
 *      cliente porque la tabla está protegida con Row Level Security.
 *      NUNCA pongas aquí la service_role key ni ningún secreto.
 *   3. Pon `enabled: true`.
 *
 * En CI (GitHub Actions) estos valores se pueden inyectar en tiempo de
 * compilación con variables SUPABASE_URL / SUPABASE_ANON_KEY mediante
 * scripts/inject-config.mjs, sin tocar este archivo.
 */
(function (root) {
  'use strict';
  root.MemeLokuraConfig = {
    supabase: {
      enabled: false, // ← true cuando url y anonKey estén rellenos
      url: null, // ← p. ej. 'https://tu-proyecto.supabase.co'
      anonKey: null, // ← clave pública anon/publishable (no secreta)
      table: 'game_saves',
      // URLs de retorno tras iniciar sesión con Google. Deben estar
      // registradas en Supabase → Authentication → URL Configuration.
      redirects: {
        web: null, // null = la propia página actual
        android: 'app.memelokura://auth-callback',
        windows: 'memelokura://auth-callback'
      }
    },
    saveKey: 'meme-lokura-save-v1'
  };
})(typeof self !== 'undefined' ? self : this);
