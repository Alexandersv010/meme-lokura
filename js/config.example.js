/*
 * Ejemplo de configuración con Supabase activado.
 * Copia estos valores a js/config.js sustituyendo los marcadores por
 * los de tu proyecto (Supabase → Project Settings → API).
 * La anon/publishable key es pública; la service_role key NO debe
 * aparecer nunca en el cliente ni en el repositorio.
 */
(function (root) {
  'use strict';
  root.MemeLokuraConfig = {
    supabase: {
      enabled: true,
      url: 'https://TU-PROYECTO.supabase.co',
      anonKey: 'TU_CLAVE_PUBLICA_ANON_O_PUBLISHABLE',
      table: 'game_saves',
      redirects: {
        web: null,
        android: 'app.memelokura://auth-callback',
        windows: 'memelokura://auth-callback'
      }
    },
    saveKey: 'meme-lokura-save-v1'
  };
})(typeof self !== 'undefined' ? self : this);
