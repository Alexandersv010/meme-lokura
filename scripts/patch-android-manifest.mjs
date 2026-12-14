#!/usr/bin/env node
/*
 * Añade el intent-filter de deep link (app.memelokura://auth-callback)
 * al AndroidManifest.xml generado por Capacitor, para que el retorno
 * del login con Google abra la app. Idempotente.
 * Uso (tras `npx cap add android`): node scripts/patch-android-manifest.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(
  root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'
);

if (!existsSync(manifestPath)) {
  console.error('No se encuentra ' + manifestPath + ' (ejecuta antes: npx cap add android)');
  process.exit(1);
}

let manifest = readFileSync(manifestPath, 'utf8');
if (manifest.includes('app.memelokura')) {
  console.log('El deep link ya estaba en AndroidManifest.xml');
  process.exit(0);
}

const intentFilter = [
  '            <!-- Retorno del login con Google (Supabase Auth) -->',
  '            <intent-filter>',
  '                <action android:name="android.intent.action.VIEW" />',
  '                <category android:name="android.intent.category.DEFAULT" />',
  '                <category android:name="android.intent.category.BROWSABLE" />',
  '                <data android:scheme="app.memelokura" android:host="auth-callback" />',
  '            </intent-filter>',
  ''
].join('\n');

// Insertar justo antes del cierre de la actividad principal.
const marker = '</activity>';
const index = manifest.indexOf(marker);
if (index === -1) {
  console.error('No se encontró </activity> en AndroidManifest.xml');
  process.exit(1);
}
manifest = manifest.slice(0, index) + intentFilter + '        ' + manifest.slice(index);
writeFileSync(manifestPath, manifest);
console.log('Deep link app.memelokura://auth-callback añadido a AndroidManifest.xml');
