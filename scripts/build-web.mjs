#!/usr/bin/env node
/*
 * Copia el núcleo web a dist/ para Capacitor (webDir) y Tauri
 * (frontendDist). Sin dependencias: solo Node >= 18.
 * Uso: node scripts/build-web.mjs
 */
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

for (const entry of ['index.html', 'manifest.webmanifest', 'sw.js', 'css', 'js', 'icons', 'assets']) {
  cpSync(join(root, entry), join(dist, entry), { recursive: true });
}
// El ejemplo de configuración no debe viajar en la app.
rmSync(join(dist, 'js', 'config.example.js'), { force: true });

console.log('Web copiada a dist/');
