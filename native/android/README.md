# Android (Capacitor)

El proyecto nativo `android/` no se guarda en el repositorio: se genera
con `npx cap add android` (el workflow de GitHub Actions lo hace solo).

Tras generarlo, hay que añadir el deep link de retorno del login con
Google a `android/app/src/main/AndroidManifest.xml`, dentro de la
actividad principal. El script lo hace automáticamente:

```bash
node scripts/patch-android-manifest.mjs
```

Equivale a insertar este bloque:

```xml
<!-- Retorno del login con Google (Supabase Auth) -->
<intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="app.memelokura" android:host="auth-callback" />
</intent-filter>
```

Y registrar `app.memelokura://auth-callback` en Supabase →
Authentication → URL Configuration → Redirect URLs.
