#!/usr/bin/env node
/*
 * Inyecta la configuración pública de Supabase en dist/js/config.js
 * a partir de variables de entorno (CI o local):
 *   SUPABASE_URL, SUPABASE_ANON_KEY
 * Si no están definidas, no toca nada y la app funciona en local.
 * La clave anon/publishable es pública (RLS protege los datos);
 * nunca inyectes la service_role key.
 * Uso: node scripts/build-web.mjs && node scripts/inject-config.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'dist', 'js', 'config.js');
const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;

if (!url || !anonKey) {
  console.log('SUPABASE_URL/SUPABASE_ANON_KEY no definidos: app en modo local.');
  process.exit(0);
}
if (!existsSync(target)) {
  console.error('No existe dist/js/config.js. Ejecuta antes scripts/build-web.mjs');
  process.exit(1);
}

let config = readFileSync(target, 'utf8');
config = config
  .replace('enabled: false', 'enabled: true')
  .replace('url: null', 'url: ' + JSON.stringify(url))
  .replace('anonKey: null', 'anonKey: ' + JSON.stringify(anonKey));
writeFileSync(target, config);
console.log('Configuración de Supabase inyectada en dist/js/config.js');
