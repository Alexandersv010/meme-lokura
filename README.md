# Meme lokura 🤣

Videojuego incremental **físico 3D en primera persona** en español
sobre memes y frases virales (v0.10.0): recorres una isla 3D estilizada
con relieve
lleno de memes, los recoges, los llevas en tu mochila a
**📰 La Redacción** y los publicas a cambio de **risas**. Compra
herramientas con radio creciente y bots ayudantes, limpia cada campo
de internet y desbloquea zonas nuevas con llaves virales.

Una sola base de código web (HTML/CSS/JavaScript, con
[Three.js](https://threejs.org) vendorizado en `js/vendor/` — sin CDN,
funciona sin conexión) se empaqueta como:

- 🌐 **Web / PWA** instalable en Windows y Android.
- 🤖 **App nativa Android** con [Capacitor](https://capacitorjs.com).
- 🪟 **App nativa Windows** con [Tauri 2](https://tauri.app).

El progreso se guarda en el dispositivo y, opcionalmente, se comparte
entre plataformas con **cuenta de Google** mediante
[Supabase](https://supabase.com) (Auth + Postgres con Row Level
Security). Sin configurar Supabase, el juego funciona 100 % en local y
la partida se puede mover con un código exportable.

> ⚠️ **Repositorio público**: este código no contiene secretos, claves
> privadas ni datos personales. La única clave que puede aparecer en la
> configuración es la clave **pública** `anon`/`publishable` de
> Supabase, segura en el cliente porque la tabla de partidas está
> protegida con RLS (cada jugador solo accede a su fila). La clave
> `service_role` y cualquier otro secreto **nunca** deben subirse al
> repositorio.

## Jugar en local (web)

Requisito: cualquier servidor estático. Por ejemplo, con Python:

```bash
python3 -m http.server 8000
# abre http://localhost:8000
```

O con Node (sin instalar nada del juego):

```bash
npx serve .
```

Hace falta servirlo por http(s): el juego usa módulos ES. La PWA
(instalación y modo sin conexión) necesita `https` o `localhost`, y
el mundo 3D necesita **WebGL**.

## Cómo se juega

**Controles (primera persona):** **WASD / flechas** para moverte
relativo a la mirada y **ratón** para mirar: haz clic en el mundo
para capturarlo (pointer lock; ese primer clic solo captura) y `Esc`
lo suelta; arrastrar también mira y la **rueda** ajusta el zoom. En
**móvil** (siempre en horizontal): joystick virtual a la izquierda
para moverte y arrastrar a la derecha para mirar. **Al principio
recoges a mano, meme a meme**: con las 👐 *Manos desnudas* no hay
imán ni recogida por proximidad; acércate a 2,2 m y haz **clic**
(ratón capturado, sobre el meme resaltado bajo la mira) o **toque
corto** sobre el meme en móvil. Un clic, un meme: el inicio es
tedioso a propósito hasta comprar la 🥅 *Red cazamemes* (😂 50),
que devuelve la recogida automática por radio. `E`
abre la tienda, `M` las zonas y `Esc` cierra los paneles. El
**salto** se desbloquea en la tienda con las 👟 *Zapatillas con
muelles* (😂 200): **Espacio** en escritorio o botón ⬆️ en móvil. En
**Ajustes** puedes cambiar la calidad gráfica (Automática/Alta/Baja),
invertir el eje Y y la sensibilidad. Hay minimapa y flecha al hub
cuando la mochila está llena.

- **El bucle:** sal de La Redacción (hub central) a un campo, recoge
  memes (al principio 1 a 1 a mano con clic/toque; con herramienta,
  automáticamente por radio al pasar cerca), llena la **mochila** y vuelve al hub
  para **publicarlos** y convertirlos en risas 😂. El HUD muestra
  risas, mochila, zona actual, memes restantes y % limpio.
- **5 zonas** temáticas con cientos de memes cada una: 🕸️ *Foro
  perdido*, 💬 *Grupo de WhatsApp*, 📱 *Para Ti*, 🔴 *Directo
  infinito* y 🌙 *Modo nocturno* (península este del mapa grande).
  Al limpiarse pasan de gris/caos a color y luz.
- **Herramientas** (en la tienda de La Redacción): 👐 manos
  (recogida manual 1 a 1 con clic/toque a 2,2 m, sin imán) → 🥅 red
  cazamemes (😂 50, recogida automática por radio) → 🌀 aspiradora
  de memes → 🧲 imán viral → 💥 lanzamemes de onda expansiva → 🕳️
  agujero negro viral, con radio de recogida creciente. Con la
  mochila inicial de 12 y el Foro a 1 risa/meme, la red llega tras
  unos 50 clics y 5 viajes a publicar: tedioso, pero alcanzable. Mejoras por niveles: mochila, velocidad, valor por meme
  y motores/cajas de bots.
- **Bots ayudantes:** 🤖 recogedores y 🛸 drones virales que recogen
  memes por los campos y los llevan a La Redacción solos (se ven
  moviéndose por el mundo). Sin conexión siguen publicando al 50 %
  hasta 8 h, retirando memes reales de los campos.
- **Llaves y bonus:** limpiar una zona al 100 % da una **🔑 llave
  viral** para abrir la zona que elijas y un **bonus permanente
  global** (+valor, +mochila, +velocidad…). Limpiar las 5 permite una
  **nueva temporada**: los campos se rellenan a cambio de una ★
  estrella viral (+10 % permanente), conservando equipo y bots.
- **Especiales:** 🌟 memes dorados (×50) y 🧨 memes explosivos que
  recogen en cadena todo lo que haya alrededor (la cadena solo
  funciona con herramienta automática; a mano el explosivo es un
  meme más, clic a clic).
- **23 logros**, **38 frases coleccionables** y **36 tarjetas de
  memes** desbloqueables por hitos: 16 imágenes y 6 vídeos
  virales con **licencia libre** de Wikimedia Commons (dominio
  público, CC0, CC BY, CC BY-SA; atribución en cada tarjeta y en
  «Créditos de memes» dentro de Colección) más 14 **recreaciones
  originales** de formatos dibujadas por código. Las
  tarjetas desbloqueadas rotan en las pantallas de La Redacción y
  de cada zona, hay una pantalla de vídeo en el hub y un popup al
  desbloquear (y vídeo de celebración con los memes dorados).
- **Isla con relieve y salto (v0.6.0):** el mapa ya no es un
  cuadrado: es una meseta de contorno irregular con acantilado y
  agua alrededor, zonas con forma de lóbulo orgánico, senderos
  curvos desde La Redacción y cota propia por zona (🕸️ Foro en
  colina, 💬 WhatsApp en bancal, 📱 Para Ti en hondonada neón y
  🔴 Directo en terraza alta). Subes y bajas con el terreno, con
  hierba/flores/arbustos/rocas instanciados, árboles y montañas
  lejanas entre niebla para dar profundidad. Junto a tres zonas hay
  **terrazas elevadas con cofre 🧰** (risas proporcionales a la
  zona, una vez por temporada) a las que caminando no se puede
  subir: hace falta el salto desbloqueable. Ningún meme normal ni
  la progresión principal exigen saltar, y la barrera de las zonas
  bloqueadas sigue impidiendo el paso aunque saltes.
- **Paquete grande v0.10.0:**
  - 🪙 **Fichas-meme compactas y doble densidad:** los orbes de
    0,92 m se remodelan como monedas verticales de 0,68 m con cara
    grande, borde teñido por zona y balanceo; caben **3.880 memes**
    (600/840/1.080/1.360 por zona) en el mismo espacio frente a
    1.940, más 900 en la quinta zona del mapa grande (4.780 en
    total). El valor por meme baja en zonas caras (1 / 2,5 / 7 / 20)
    para que el total por campo solo suba ~15-25 % y el inicio
    manual siga costando 50 clics hasta la red.
  - 🤣 **Humor constante:** 24 frases y 8 logros nuevos, 8
    recreaciones por paneles, comentarios al publicar/recoger
    dorados y explosivos/comprar/llenar la mochila, frases por
    zona, eventos aleatorios graciosos con premio de risas y
    chistes en la tienda. Todo original y apto para todos.
  - 🖼️ **Memes completos en postes y pantallas:** ajuste
    «contain» en vallas de zona, pantalla grande y pantalla de
    vídeo de La Redacción, y en tarjetas/popup: el meme entra
    entero, sin recorte ni estiramiento, con fondo de confeti
    rellenando las bandas.
  - 📻 **Radio Meme lokura:** 6 canciones originales absurdas
    creadas con agentes —«Me han pellizcado un huevo», «La
    croqueta que volvió», «Mi wifi se fue con otro», «El calcetín
    que nunca volvió», «Mi abuela tiene un grupo de memes» y
    «Vals del carrito cojo»—, todas cantadas con voz natural por
    frases y acompañamiento procedural por estilo (pop, cumbia,
    reguetón suave, chiptune, rock y vals) en audio ligero.
    Dos suenan desde el inicio y el resto se desbloquea jugando;
    rotación automática, letra karaoke en la barra de la radio,
    pausa/siguiente/silencio y controles completos en Ajustes.
    No suena hasta la primera interacción. Letras en
    [`LETRAS.md`](LETRAS.md).
  - 🧤 **Personaje rehecho:** manos articuladas con falanges, uñas
    y agarre según herramienta, piel/denim/felpa nuevos y cuerpo
    digno al mirar abajo (cinturón, bolsillos, zapatillas con
    cordones).
  - 🏝️ **Mapa más grande con zonas ocultas:** la isla crece ~68 %
    en superficie con penínsulas orgánicas (este, noroeste,
    suroeste, noreste y playa sureste), sendero este y valla/
    minimapa coherentes. Nueva quinta zona visible 🌙 *Modo
    nocturno* en la península este (900 memes a 32 risas, bonus
    +30 de mochila al limpiarla; se abre con la llave que sobra
    tras limpiar las 4 clásicas). Y **3 rincones ocultos** que no
    salen en el minimapa hasta descubrirlos explorando: 🌲 claro
    tras el bosque denso (noroeste, sin salto), 💦 cueva tras la
    cascada (suroeste, sin salto) y 🌅 mirador del meme dorado
    (noreste, mesa alta solo con salto). Pistas ambientales
    (hierba pisada que se pierde, carteles rotos que mienten),
    descubrimiento permanente, cofre por temporada escalado a tu
    mejor zona, logro/frase de explorador y sección de rincones
    en el panel de Zonas. Partidas viejas compatibles: la quinta
    zona entra bloqueada y los secretos sin descubrir.
- **Gráficos con más detalle (v0.9.0):** menos cuadrado y más
  realista sin perder el diseño animado. Cajas redondeadas/biseladas
  en edificio, muebles, pantallas, carteles, cofre, bots y
  herramientas; árboles con ramas y copas de varias masas, rocas y
  arbustos irregulares, valla con postes redondeados desalineados.
  La Redacción gana porche con farol cálido, canalón y bajantes,
  chimenea con humo animado, enredadera y macetas. Entorno vivo:
  hierba en matas que se mece en calidad Alta, flores con tallo,
  mariposas, pájaros, nubes con sombra y deriva, espuma en la
  orilla, brillo del sol en el agua y montañas con nieve por capas.
  Cada zona estrena atrezo grande: tienda y fogata en el Foro, sofá
  y lámpara en WhatsApp, anillo de neón y altavoces en Para Ti y
  estudio con silla gaming, micrófono y cartel ON AIR en Directo.
  Sombras de contacto pintadas y viñeta cálida; en Baja (móvil en
  Automática) se recortan haces de luz, mecido de hierba y densidad
  para seguir fluido.
- **Hitbox de La Redacción (v0.8.1):** la colisión del edificio
  sigue la pared visible (zócalo de 11,4×8,4 m) con solo el radio
  del jugador (0,4 m), deslizando por caras y esquinas. Antes la
  caja era mucho más ancha que el edificio y bloqueaba unos 6 m
  antes de llegar a cada lateral, como una pared invisible. Farolas
  y cajas de la plaza también son sólidas, y bots/drones rodean el
  edificio en vez de atravesarlo.
- **Inicio manual tedioso (v0.8.0):** con las manos cada meme se
  recoge de uno en uno haciendo clic (escritorio, con el ratón
  capturado y el meme resaltado bajo la mira) o tocándolo (móvil,
  toque corto sin arrastrar), solo a 2,2 m y si cabe en la mochila.
  Sin clic no se recoge nada al pasar por encima. Al comprar la
  🥅 red por 😂 50 vuelve la recogida automática por radio de
  siempre, y bots/drones no cambian. Las partidas con herramienta
  ya comprada no notan el cambio; las que estén con las manos
  pasan a manual.
- **Firma estable y horizontal (v0.7.1):** el APK de Android se
  firma siempre con la misma clave (guardada como secreto de
  GitHub Actions, nunca en el repo), así las nuevas versiones se
  instalan encima de la anterior sin desinstalar. Solo la primera
  vez con la nueva firma (al pasar de la v0.7.0 o anterior a la
  v0.7.1) hay que desinstalar la app una última vez antes de
  instalar; si iniciaste sesión con Google, tu partida se recupera
  al entrar. En móvil el juego va bloqueado en horizontal
  (`sensorLandscape`); en web/PWA en vertical se muestra un aviso
  para girar el móvil.
- **Texturas ricas (v0.7.0):** capas de detalle procedural en todas
  las superficies (variación macro que rompe la repetición, grano
  fino, desgaste, suciedad, musgo/óxido sutiles), relieve más
  marcado, rugosidad variable para brillos irregulares en metal,
  cristal, neón y agua, AO falsa en base/aleros de La Redacción,
  suelos temáticos con más elementos (✓✓ en WhatsApp, cinta de
  escenario en Directo, grietas en losas), cielo/nubes/agua con más
  volumen y luz con más profundidad. En calidad Alta las texturas
  de suelos/edificio/cielo van a 1024 y el resto a 512 con el doble
  de motivos finos; en Baja se mantiene ligero (256/512).
- **Correcciones (v0.6.1):** tejado de La Redacción a dos aguas con
  las tejas corriendo pendiente abajo y alineadas en cumbrera y
  aleros, auditoría de mapeado/escala de las texturas procedurales
  (ladrillo, suelos, vallas, carteles, pantallas, cajas, cielo…) y
  las zonas ya desbloqueadas sin pared de límite: solo queda un
  borde pintado a ras de suelo; la barrera con 🔒 es solo para las
  zonas bloqueadas y desaparece al abrirlas con la llave.
- **Texturas procedurales (v0.5.0):** todo el arte 3D se genera por
  código con canvas 2D al arrancar (sin assets externos): suelos
  temáticos por zona (hierba, baldosas de chat, rejilla neón, tarima),
  adoquín en pasillos, edificio de ladrillo con tejado de tejas,
  madera/corteza/hojas, metal pintado con desgaste, cartón con
  etiqueta, orbes brillantes (dorados metálicos, explosivos tipo
  dinamita), bots/drones con paneles y luces, y personaje en primera
  persona con brazos/manos, herramientas con materiales propios,
  mochila de tela y piernas visibles al mirar abajo. El personaje
  (v0.10) tiene manos articuladas con falanges, nudillos y uñas que
  se cierran al recoger, piel con poros/pliegues, sudadera de felpa
  con bolsillo canguro y, al mirar abajo, vaquero con sarga, costuras
  naranjas, cinturón/botón/bragueta/bolsillos, piernas con forma y
  zapatillas con cordones. Tamaño de
  textura según calidad (Baja 256, Alta 512/1024), con mipmaps,
  anisotropía y relieve (bump) reutilizando las mismas imágenes.
- **Guardado automático local** (formato v2, con migración suave
  desde la partida clicker v1), estadísticas y borrado de partida con
  doble confirmación.
- **Exportar/importar código** de partida como respaldo manual entre
  dispositivos (los códigos v1 también se importan y migran).

## Arquitectura

```text
index.html                  HUD, paneles y canvas a pantalla completa
css/styles.css              Estilos
js/config.js                Configuración pública de Supabase (sin secretos)
js/config.example.js        Ejemplo de configuración activada
js/data.js                  Zonas, herramientas, bots, mejoras, logros, frases y tarjetas
assets/memes/               Imágenes/vídeos de memes con licencia libre (atribución en el juego)
js/game-logic.js            Lógica pura del juego (probable con Node)
js/terrain.js               Isla orgánica, relieve, senderos y terrazas (puro)
js/save-adapter.js          Guardado local, código exportable y conflictos
js/supabase-sync.js         Supabase Auth (Google, PKCE) + tabla de partidas
js/app.js                   Mundo 3D (Three.js): escena, cámara FP, controles, bots
js/vendor/                  Three.js r180 vendorizado (MIT, sin CDN)
manifest.webmanifest, sw.js PWA (instalable, sin conexión)
icons/icon.svg              Icono vectorial (el resto del arte 3D es procedural)
capacitor.config.json       App Android (Capacitor)
src-tauri/                  App Windows (Tauri 2, Rust)
supabase/schema.sql         Tabla game_saves + políticas RLS
scripts/                    Build web, inyección de config, parche Android
.github/workflows/          CI: pruebas, APK Android, instaladores Windows
tests/game-logic.test.js    Pruebas con Node (sin dependencias)
```

La lógica (`game-logic.js`) no toca el DOM ni el almacenamiento, y el
guardado está detrás de un adaptador: local siempre, nube opcional.

## Progreso compartido con Google (Supabase)

Estado: el adaptador está implementado, pero **requiere que crees tu
proyecto de Supabase**; hasta entonces la app funciona en local y el
botón de inicio de sesión permanece oculto.

### Pasos para Alex

1. **Crear el proyecto** en [supabase.com](https://supabase.com)
   (plan gratuito suficiente) y anotar de *Project Settings → API*:
   la URL del proyecto y la clave pública `anon`/`publishable`.
2. **Crear la tabla**: en *SQL Editor*, pega y ejecuta
   [`supabase/schema.sql`](supabase/schema.sql). Crea `game_saves` con
   Row Level Security: cada usuario solo lee/escribe su propia fila.
3. **Google como proveedor**: en *Authentication → Providers → Google*,
   actívalo. Necesitas un cliente OAuth de Google:
   - En [Google Cloud Console](https://console.cloud.google.com) crea
     un proyecto, configura la pantalla de consentimiento OAuth y crea
     credenciales *OAuth 2.0 → Aplicación web*.
   - Como URI de redirección autorizado pon
     `https://TU-PROYECTO.supabase.co/auth/v1/callback`.
   - Copia el *Client ID* y el *Client Secret* en Supabase.
     El secreto de Google se queda en Supabase/Google: **no** va al repo.
4. **URLs de retorno**: en *Authentication → URL Configuration* añade
   a *Redirect URLs*:
   - La URL donde publiques la web (p. ej. GitHub Pages), si la usas.
   - `app.memelokura://auth-callback` (Android)
   - `memelokura://auth-callback` (Windows)
5. **Configurar la app**, una de estas dos vías:
   - Editar `js/config.js`: `enabled: true`, `url` y `anonKey`
     (clave pública; ver `js/config.example.js`). Al ser un repo
     público es aceptable porque RLS protege los datos, pero si
     prefieres no versionarla, usa la siguiente vía.
   - Variables de GitHub Actions: en el repo, *Settings → Secrets and
     variables → Actions → Variables*, crea `SUPABASE_URL` y
     `SUPABASE_ANON_KEY`. Los workflows las inyectan al compilar con
     `scripts/inject-config.mjs` sin tocar el código.
6. **Probar**: abre el juego, *⚙️ Ajustes → Iniciar sesión con Google*. Al volver, la partida se sincroniza; repite en el otro
   dispositivo con la misma cuenta.

### Cómo sincroniza

- Sesión de Supabase Auth con flujo OAuth + **PKCE** (sin librerías,
  llamadas REST directas). En Android/Windows el login se abre en el
  navegador del sistema y vuelve a la app por **deep link**
  (`app.memelokura://` / `memelokura://`).
- Una fila por jugador en `game_saves` con la partida en JSON, su
  revisión y la marca temporal del último cambio.
- Subida automática unos segundos después de jugar y al ocultar/cerrar
  la app; descarga al abrir y al volver a primer plano.
- **Conflictos**: gana la partida con marca temporal más reciente
  (tolerancia de 2 min por relojes); si ambas cambiaron desde la
  última sincronización casi a la vez, el juego pregunta qué partida
  conservar mostrando las risas históricas de cada una.
- Cerrar sesión no borra la partida local.

## App Android (Capacitor)

Requisitos locales: Node 20+, JDK 17 y Android Studio/SDK.

```bash
npm install
npm run build:web
npx cap add android          # solo la primera vez
node scripts/patch-android-manifest.mjs   # deep link de Google
npx cap sync android
cd android && ./gradlew assembleDebug
# APK en android/app/build/outputs/apk/debug/app-debug.apk
```

Instala el APK en el móvil (permite «instalar apps desconocidas» para
tu explorador de archivos). En GitHub, el workflow **Android (APK
debug)** hace todo esto y deja el APK como artefacto descargable
(*Actions → ejecución → Artifacts*).

**Firma**: el APK *debug* sirve para probar e instalar manualmente,
pero no para Google Play. Para publicar hará falta generar un
*keystore* de release (guardarlo fuera del repo, con su contraseña en
un gestor de secretos) y compilar `assembleRelease`/`bundleRelease`
firmado; si se pierde el keystore no se podrá actualizar la app en Play.

## App Windows (Tauri)

Requisitos locales: Node 20+, Rust estable y las
[dependencias de Tauri para Windows](https://tauri.app/start/prerequisites/)
(WebView2 y herramientas de compilación de Visual Studio).

```bash
npm install
npm install --no-save sharp
node -e "require('sharp')('icons/icon.svg').resize(1024,1024).png().toFile('icon-1024.png')"
npx tauri icon icon-1024.png   # genera src-tauri/icons (no se versionan)
npm run windows:dev            # ejecutar en desarrollo
npm run windows:build          # instaladores NSIS + MSI
# Instaladores en src-tauri/target/release/bundle/
```

En GitHub, el workflow **Windows (instaladores sin firmar)** genera
los iconos, compila y deja los instaladores como artefactos.

**Firma**: sin certificado de firma de código, los instaladores van
sin firmar y Windows SmartScreen mostrará «Windows protegió tu PC»
(hay que pulsar *Más información → Ejecutar de todas formas*). Para
distribuir en serio hará falta un certificado de firma de código
(OV/EV) o publicar en Microsoft Store, que firma por ti.

## Pruebas

```bash
node tests/game-logic.test.js   # o: npm test
for f in js/*.js sw.js scripts/*.mjs; do node --check "$f"; done
```

Cubren recogida/mochila/publicación, herramientas, mejoras, bots,
zonas/llaves/bonus, nueva temporada, ganancias offline de los bots,
migración de la partida v1 a v2, logros/frases, exportar/importar
código, resolución de conflictos de sincronización y formato.

## Seguridad y repo público

- Sin secretos en el código: solo configuración pública de ejemplo.
- La clave `anon`/`publishable` de Supabase es pública por diseño;
  la seguridad real la dan las políticas RLS de `supabase/schema.sql`.
- Nunca subas: `service_role` key, secreto OAuth de Google, keystore
  Android, certificados de firma ni archivos `.env` con valores reales
  (usa `.env.example` como plantilla).
- Los workflows no usan secretos; solo variables públicas opcionales.
