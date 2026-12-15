#!/usr/bin/env node
/*
 * Parchea el proyecto Android generado por Capacitor (tras
 * `npx cap add android`). Idempotente; se puede ejecutar varias veces:
 *  1. Deep link app.memelokura://auth-callback (retorno del login
 *     con Google vía Supabase Auth) en la actividad principal.
 *  2. Horizontal bloqueado en móvil:
 *     android:screenOrientation="sensorLandscape" en la actividad
 *     principal (ambos sentidos horizontales, nunca vertical).
 *  3. Firma estable en android/app/build.gradle: signingConfig que
 *     lee la clave de variables de entorno (secretos de CI), para
 *     que cada release se firme con la MISMA clave y Android permita
 *     actualizar encima. Sin variables, firma debug por defecto.
 * Uso: node scripts/patch-android-manifest.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = join(
  root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml'
);
const gradlePath = join(root, 'android', 'app', 'build.gradle');

if (!existsSync(manifestPath)) {
  console.error('No se encuentra ' + manifestPath + ' (ejecuta antes: npx cap add android)');
  process.exit(1);
}

let manifest = readFileSync(manifestPath, 'utf8');
let changed = false;

// 1. Deep link de retorno del login.
if (!manifest.includes('app.memelokura')) {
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
  const marker = '</activity>';
  const index = manifest.indexOf(marker);
  if (index === -1) {
    console.error('No se encontró </activity> en AndroidManifest.xml');
    process.exit(1);
  }
  manifest = manifest.slice(0, index) + intentFilter + '        ' + manifest.slice(index);
  changed = true;
  console.log('Deep link app.memelokura://auth-callback añadido a AndroidManifest.xml');
} else {
  console.log('El deep link ya estaba en AndroidManifest.xml');
}

// 2. Horizontal bloqueado en la actividad principal (la primera).
const activityMatch = manifest.match(/<activity\b[^>]*>/);
if (!activityMatch) {
  console.error('No se encontró <activity ...> en AndroidManifest.xml');
  process.exit(1);
}
let activityTag = activityMatch[0];
if (/android:screenOrientation="[^"]*"/.test(activityTag)) {
  const replaced = activityTag.replace(
    /android:screenOrientation="[^"]*"/,
    'android:screenOrientation="sensorLandscape"'
  );
  if (replaced !== activityTag) {
    manifest = manifest.replace(activityTag, replaced);
    changed = true;
    console.log('screenOrientation fijado a sensorLandscape');
  } else {
    console.log('screenOrientation ya era sensorLandscape');
  }
} else {
  const withOrientation = activityTag.replace(
    /\s*>$/,
    '\n            android:screenOrientation="sensorLandscape">'
  );
  manifest = manifest.replace(activityTag, withOrientation);
  changed = true;
  console.log('screenOrientation="sensorLandscape" añadido a la actividad principal');
}

if (changed) writeFileSync(manifestPath, manifest);

// 3. Firma estable en build.gradle (bloque añadido al final; Gradle
//    fusiona los bloques android{} y buildTypes{}).
const SIGNING_MARKER = '// Meme lokura: firma estable (v0.7.1)';
if (!existsSync(gradlePath)) {
  console.error('No se encuentra ' + gradlePath + ' (ejecuta antes: npx cap add android)');
  process.exit(1);
}
const gradle = readFileSync(gradlePath, 'utf8');
if (gradle.includes(SIGNING_MARKER)) {
  console.log('La firma estable ya estaba en android/app/build.gradle');
} else {
  const signingBlock = `

${SIGNING_MARKER}
// La clave vive fuera del repo: en CI llega por secretos de GitHub
// (ANDROID_KEYSTORE_BASE64 se decodifica a un archivo temporal y su
// ruta va en ANDROID_KEYSTORE_PATH). Sin variables de entorno se
// usa la firma debug por defecto de Android, como hasta ahora.
def memeLokuraKeystorePath = System.getenv("ANDROID_KEYSTORE_PATH")
if (memeLokuraKeystorePath) {
    android {
        signingConfigs {
            memeLokura {
                storeFile file(memeLokuraKeystorePath)
                storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias System.getenv("ANDROID_KEY_ALIAS")
                keyPassword System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
        buildTypes {
            debug {
                signingConfig signingConfigs.memeLokura
            }
            release {
                signingConfig signingConfigs.memeLokura
            }
        }
    }
}
`;
  writeFileSync(gradlePath, gradle + signingBlock);
  console.log('Firma estable (signingConfig memeLokura) añadida a android/app/build.gradle');
}
