/*
 * Meme lokura — datos del juego (v0.10.0 en desarrollo, sin publicar).
 *
 * Incremental «simulador de tarea física»: un mundo cenital con un hub
 * central («La Redacción») y campos llenos de memes que hay que recoger
 * a mano (o con bots), llevar en la mochila y publicar en el hub a
 * cambio de risas. Todo el contenido es original y este archivo no
 * depende del DOM, para poder probarse con Node.
 */
(function (root, factory) {
  const humor = typeof module !== 'undefined' && module.exports
    ? require('./humor.js')
    : root.MemeLokuraHumor;
  const data = factory(humor);
  if (typeof module !== 'undefined' && module.exports) module.exports = data;
  root.MemeLokuraData = data;
})(typeof self !== 'undefined' ? self : this, function (HUMOR) {
  'use strict';

  // Mundo en coordenadas de juego (píxeles lógicos). El hub está en el
  // origen y las zonas ocupan los cuatro cuadrantes, unidas por pasillos
  // en cruz. `count` = memes del campo; `value` = risas base por meme.
  // v0.10.0: fichas compactas y DOBLE densidad (600/840/1080/1360 =
  // 3.880 memes frente a 1.940) en el mismo espacio, más la
  // quinta zona del mapa grande (900 memes a 32 risas en la
  // península este: 4.780 memes en total). El valor por meme
  // baja en las zonas caras para no inflar la economía: el total por
  // campo sube solo ~15-25 % (Foro 600, WhatsApp 2.100, Para Ti 7.560,
  // Directo 27.200 risas base) y el inicio manual sigue igual (la red
  // cuesta 50 clics en el Foro a 1 risa).
  const HUB = { name: 'La Redacción', x: 0, y: 0, radius: 230, publishRadius: 250 };
  // Huella sólida del edificio de La Redacción en píxeles lógicos
  // (20 px = 1 m). Medida sobre la geometría visible de buildHub():
  // paredes 11×8 m centradas en z=-2,5 m y zócalo 11,4×8,4 m, que es
  // lo que más sobresale a ras de suelo: x ±5,7 m, y de -6,7 a 1,7 m.
  // La puerta queda a ras del zócalo (1,72 m) y las jardineras
  // llegan a 2,0 m pero van a 1,6 m de altura. Antes la colisión era
  // x ±235, y -145..45: sobraban ~121 px (6 m) de pared invisible a
  // cada lado. playerRadius/botRadius = radio del cuerpo que se
  // suma a la pared al resolver (círculo contra rectángulo).
  const BUILDING = {
    minX: -114, maxX: 114, minY: -134, maxY: 34,
    playerRadius: 8, botRadius: 10,
    publishPoint: { x: 0, y: 95 } // frente sur, dentro del anillo
  };
  // v0.10.0 mapa grande: isla con penínsulas (este con la 5ª zona,
// noroeste/suroeste con rincones ocultos y playa sureste).
  const WORLD = { minX: -2620, maxX: 2820, minY: -2020, maxY: 2020 };

  const ZONES = [
    {
      id: 'foro', icon: '🕸️', name: 'Foro perdido',
      description: 'Hilos de 2009 que nadie cerró. Memes fosilizados, pero valen.',
      x: -1520, y: -1140, w: 1120, h: 800, count: 600, value: 1, seed: 1337,
      hue: 265, bonus: { type: 'value', amount: 0.25, text: '+25 % de valor por meme' }
    },
    {
      id: 'whatsapp', icon: '💬', name: 'Grupo de WhatsApp',
      description: '4.812 mensajes sin leer y tu tía reenviando cadenas.',
      x: 400, y: -1140, w: 1120, h: 800, count: 840, value: 2.5, seed: 4242,
      hue: 145, bonus: { type: 'backpack', amount: 20, text: '+20 de capacidad de mochila' }
    },
    {
      id: 'parati', icon: '📱', name: 'Para Ti',
      description: 'El algoritmo te conoce mejor que tu madre. Scroll infinito.',
      x: -1520, y: 340, w: 1120, h: 800, count: 1080, value: 7, seed: 777,
      hue: 330, bonus: { type: 'speed', amount: 0.15, text: '+15 % de velocidad (tú y tus bots)' }
    },
    {
      id: 'directo', icon: '🔴', name: 'Directo infinito',
      description: 'Lleva 19 días en directo. El chat es puro meme concentrado.',
      x: 400, y: 340, w: 1120, h: 800, count: 1360, value: 20, seed: 9001,
      hue: 15, bonus: { type: 'value', amount: 0.5, text: '+50 % de valor por meme' }
    },
    {
      // Quinta zona visible en la península este del mapa grande.
      // Se abre con una llave viral como las demás: limpiar las 4
      // zonas clásicas da 4 llaves y abrir las 3 cerradas gasta 3,
      // así que siempre queda la llave para esta. Partidas viejas:
      // entra bloqueada y sin tocar el progreso de las demás.
      id: 'nocturno', icon: '🌙', name: 'Modo nocturno',
      description: 'Memes que solo salen de madrugada. El brillo al mínimo y la vergüenza también.',
      x: 1770, y: -370, w: 760, h: 980, count: 900, value: 32, seed: 5150,
      hue: 222, lobe: { halfW: 520, halfH: 620, radius: 380 },
      bonus: { type: 'backpack', amount: 30, text: '+30 de capacidad de mochila' }
    }
  ];

  // Rincones ocultos del mapa grande (v0.10.0): no salen en el
  // minimapa hasta descubrirlos explorando fuera de los senderos.
  // Descubrimiento permanente; cofre una vez por temporada (como las
  // terrazas). Recompensa = rewardFactor × valor base de tu mejor
  // zona desbloqueada × multiplicador, para que merezca la pena sin
  // romper la economía si se encuentra pronto. Al menos dos se
  // alcanzan sin salto; el mirador exige las zapatillas con muelles.
  const SECRETS = [
    {
      id: 'claro-bosque', icon: '🌲', name: 'Claro de los memes perdidos',
      description: 'Un claro tras el bosque denso del noroeste. Alguien dejó un cofre y cero explicaciones.',
      x: -1980, y: -1380, r: 300, discoverR: 320, claimR: 170,
      rewardFactor: 240, requiresJump: false,
      foundLine: '🌲 ¡Un claro secreto! Los memes perdidos tenían hasta hamaca.',
      hint: 'Un sendero de hierba pisada se pierde hacia el noroeste…'
    },
    {
      id: 'cueva-cascada', icon: '💦', name: 'Cueva tras la cascada',
      description: 'Tras la cascada del suroeste hay una cueva fresquita y un cofre que no se moja ni queriendo.',
      x: -1880, y: 1380, r: 300, discoverR: 340, claimR: 180,
      rewardFactor: 650, requiresJump: false,
      foundLine: '💦 ¡Cueva secreta tras la cascada! El cofre lleva paraguas incorporado.',
      hint: 'Se oye agua cayendo hacia el suroeste, lejos del sendero…'
    },
    {
      id: 'mirador-dorado', icon: '🌅', name: 'Mirador del meme dorado',
      description: 'Una mesa alta al noreste con telescopio, bandera y el mejor atardecer de la isla.',
      x: 1720, y: -1320, r: 240, discoverR: 360, claimR: 150,
      rewardFactor: 1100, requiresJump: true, mesaHeight: 2.35,
      foundLine: '🌅 ¡Mirador secreto! Desde aquí hasta el algoritmo parece majo.',
      hint: 'Algo brilla en lo alto del noreste. Habrá que saltar…'
    }
  ];

  // Recogida manual inicial (v0.8.0): con las manos no hay imán ni
  // recogida por proximidad; cada meme se recoge de uno en uno con
  // un clic/toque a alcance de la mano. reach en píxeles lógicos
  // (44 px × 0,05 m/px = 2,2 m). La red (50 risas) automatiza.
  const MANUAL_COLLECT = { reach: 44, reachMeters: 2.2 };

  // Herramientas de recogida: se compran en orden en La Redacción.
  // radius = radio de atracción/recogida automática (desde la red);
  // en manos es solo el alcance manual. magnet = velocidad a la que
  // los memes vuelan hacia ti; speedMult = penalización/bonus al moverte.
  const TOOLS = [
    { id: 'manos', icon: '👐', name: 'Manos desnudas', manual: true, description: 'Recogida manual: clic o toque, meme a meme, como en 2007. Sin imán: el inicio es tedioso a propósito.', cost: 0, radius: 44, magnet: 420, speedMult: 1 },
    { id: 'red', icon: '🥅', name: 'Red cazamemes', description: 'Recogida automática por radio: barres el suelo y caen varios de golpe. Se acabó el clic a clic.', cost: 50, radius: 86, magnet: 520, speedMult: 1 },
    { id: 'aspiradora', icon: '🌀', name: 'Aspiradora de memes', description: 'Succiona todo lo que huela a viral.', cost: 320, radius: 128, magnet: 680, speedMult: 0.97 },
    { id: 'iman', icon: '🧲', name: 'Imán viral', description: 'Los memes vienen a ti. Ellos solos. Casi.', cost: 1600, radius: 182, magnet: 860, speedMult: 1 },
    { id: 'onda', icon: '💥', name: 'Lanzamemes de onda expansiva', description: 'Cada paso es una pequeña explosión de risas.', cost: 6500, radius: 252, magnet: 1100, speedMult: 1.03 },
    { id: 'agujero', icon: '🕳️', name: 'Agujero negro viral', description: 'Nada escapa. Ni el meme de tu primo.', cost: 22000, radius: 340, magnet: 1400, speedMult: 1.06 }
  ];

  // Mejoras por niveles (comprables muchas veces en La Redacción).
  const UPGRADES = [
    { id: 'backpack', icon: '🎒', name: 'Mochila más grande', description: '+10 memes de capacidad por nivel.', baseCost: 40, growth: 1.62, maxLevel: 30 },
    { id: 'speed', icon: '👟', name: 'Zapatillas turbo', description: '+12 % de velocidad al moverte por nivel.', baseCost: 60, growth: 1.85, maxLevel: 10 },
    { id: 'value', icon: '📈', name: 'Titulares clickbait', description: '+20 % de risas por meme publicado, por nivel.', baseCost: 70, growth: 1.78, maxLevel: 20 },
    { id: 'botSpeed', icon: '⚙️', name: 'Motores de bot', description: '+15 % de velocidad de tus bots por nivel.', baseCost: 250, growth: 1.9, maxLevel: 10 },
    { id: 'botCapacity', icon: '📦', name: 'Cajas reforzadas', description: '+4 de capacidad para cada bot, por nivel.', baseCost: 250, growth: 1.9, maxLevel: 15 }
  ];

  // Bots ayudantes: recogen memes en las zonas desbloqueadas y los
  // llevan a La Redacción automáticamente.
  const BOTS = [
    {
      id: 'recogedor', icon: '🤖', name: 'Bot recogedor',
      description: 'Rueda, recoge, vuelve. Sin quejarse (casi).',
      baseCost: 300, growth: 1.38, speed: 165, capacity: 8, radius: 46
    },
    {
      id: 'dron', icon: '🛸', name: 'Dron viral',
      description: 'Vuela sobre el caos y se lleva los mejores memes.',
      baseCost: 2800, growth: 1.42, speed: 285, capacity: 22, radius: 76
    }
  ];
  const MAX_BOTS = 40;

  // Habilidad de salto (v0.6.0): compra única en la tienda. 200 risas
  // ≈ mitad del Foro perdido en base (300 memes × 1) o unos pocos
  // viajes al Grupo de WhatsApp; abre las terrazas elevadas con cofre.
  const JUMP_ABILITY = {
    id: 'salto', icon: '👟', name: 'Zapatillas con muelles',
    description: 'Desbloquea el salto (Espacio / botón ⬆️) para subir a las terrazas elevadas con cofre.',
    cost: 200
  };
  // Cofre de terraza: risas = valor base de la zona × este factor
  // (× multiplicador de valor), una vez por temporada y terraza.
  const TERRACE_REWARD_MULT = 240; // v0.10.0: compensa el menor valor/meme (cofres ≈240/600/4.800)

  const BASE = {
    backpackCapacity: 12,
    playerSpeed: 245, // px/s
    offlineEfficiency: 0.5,
    offlineCapHours: 8
  };

  // Memes especiales deterministas dentro de cada campo.
  const SPECIALS = {
    // Con el doble de memes, los dorados salen cada ~347 (mismo número
    // aprox. por campo que antes) y los explosivos cada ~127: cadenas
    // más densas y satisfactorias sin convertirlo en fuegos artificiales.
    goldenEvery: 347, goldenOffset: 42, goldenMultiplier: 50,
    explosiveEvery: 127, explosiveOffset: 13, explosiveRadius: 190
  };
  // Ficha-meme compacta v0.10.0 (metros): moneda vertical con cara,
  // borde y sombra; antes orbe de 0,92 m de diámetro flotando.
  const COLLECTIBLE = {
    radius: 0.34, thickness: 0.1, hover: 0.62,
    goldenScale: 1.5, explosiveScale: 1.25
  };

  // metric: collected | published | totalLifetime | zonesCleared |
  //         goldenMemes | explosiveMemes | botsTotal | seasons
  const ACHIEVEMENTS_BASE = [
    { id: 'primer-meme', icon: '😂', name: 'Primer meme', description: 'Recoge 1 meme.', metric: 'collected', threshold: 1 },
    { id: 'cien-memes', icon: '🧺', name: 'Cosecha seria', description: 'Recoge 100 memes.', metric: 'collected', threshold: 100 },
    { id: 'mil-memes', icon: '🚜', name: 'Segadora de memes', description: 'Recoge 1.000 memes.', metric: 'collected', threshold: 1000 },
    { id: 'primera-publicacion', icon: '📰', name: '¡Publicado!', description: 'Publica memes en La Redacción por primera vez.', metric: 'published', threshold: 1 },
    { id: 'mil-risas', icon: '🤣', name: 'Mil risas', description: 'Consigue 1.000 risas en total.', metric: 'totalLifetime', threshold: 1000 },
    { id: 'cien-mil-risas', icon: '🌆', name: 'Ciudad en carcajada', description: 'Consigue 100.000 risas en total.', metric: 'totalLifetime', threshold: 100000 },
    { id: 'primera-zona', icon: '🧹', name: 'Campo limpio', description: 'Limpia una zona al 100 %.', metric: 'zonesCleared', threshold: 1 },
    { id: 'internet-limpio', icon: '✨', name: 'Internet impoluto', description: 'Limpia las 5 zonas al 100 %.', metric: 'zonesCleared', threshold: 5 },
    { id: 'primer-secreto', icon: '🧭', name: 'Explorador de memes', description: 'Descubre 1 rincón oculto de la isla.', metric: 'secrets', threshold: 1 },
    { id: 'todos-secretos', icon: '🗺️', name: 'Cartógrafo lokura', description: 'Descubre los 3 rincones ocultos de la isla.', metric: 'secrets', threshold: 3 },
    { id: 'dorado', icon: '🌟', name: '¡Era dorado!', description: 'Recoge 1 meme dorado.', metric: 'goldenMemes', threshold: 1 },
    { id: 'explosivo', icon: '🧨', name: 'Cadena de risas', description: 'Detona 1 meme explosivo.', metric: 'explosiveMemes', threshold: 1 },
    { id: 'primer-bot', icon: '🤖', name: 'Ya no estás solo', description: 'Compra tu primer bot ayudante.', metric: 'botsTotal', threshold: 1 },
    { id: 'ejercito-bot', icon: '🛸', name: 'Ejército simpático', description: 'Ten 10 bots trabajando.', metric: 'botsTotal', threshold: 10 },
    { id: 'nueva-temporada', icon: '🔁', name: 'Nueva temporada', description: 'Reinicia los campos ganando una estrella viral.', metric: 'seasons', threshold: 1 }
  ];

  // Frases coleccionables: aparecen al recoger/publicar/limpiar hitos.
// Cada entrada puede llevar en el futuro un campo opcional
// `media: { type: 'image'|'video', src, alt, credit, creditUrl }`
// (memes virales con atribución); el panel Colección ya lo renderiza
// y el guardado no se ve afectado (solo guarda los ids desbloqueados).
  const PHRASES_BASE = [
    { id: 'inicio', text: '«Empiezo el lunes» — yo, desde 2019.', metric: 'collected', threshold: 0 },
    { id: 'cafe', text: 'Mi personalidad antes del café está en modo avión.', metric: 'collected', threshold: 25 },
    { id: 'grupo', text: 'Salí del grupo… mentalmente. Sigo dentro por los memes.', metric: 'collected', threshold: 150 },
    { id: 'siesta', text: 'Dormir es mi cardio favorito.', metric: 'published', threshold: 200 },
    { id: 'bateria', text: 'Con 1 % de batería y 100 % de confianza.', metric: 'collected', threshold: 600 },
    { id: 'plan', text: 'Tengo un plan. No es bueno, pero es un plan.', metric: 'totalLifetime', threshold: 5000 },
    { id: 'adulting', text: 'Ser adulto es decir «qué caro está todo» en sitios distintos.', metric: 'collected', threshold: 1200 },
    { id: 'viral', text: 'No soy famoso, soy viral en un grupo de 12 personas.', metric: 'zonesCleared', threshold: 1 },
    { id: 'leyenda', text: 'Mi meme sobrevivió a tres cambios de algoritmo.', metric: 'zonesCleared', threshold: 2 },
    { id: 'dorado', text: 'Atrapé el meme dorado y no pienso soltarlo.', metric: 'goldenMemes', threshold: 1 },
    { id: 'explosivo', text: 'Exploté de risa. Literalmente. Hay testigos.', metric: 'explosiveMemes', threshold: 1 },
    { id: 'temporada', text: 'Nueva temporada, mismo protagonista, peores decisiones.', metric: 'seasons', threshold: 1 },
    { id: 'secreto', text: 'El minimapa no lo sabía. Yo sí. Bueno, ahora sí.', metric: 'secrets', threshold: 1 },
    { id: 'secretos-todos', text: 'Tres rincones ocultos y ni uno con wifi decente.', metric: 'secrets', threshold: 3 }
  ];

  // Tarjetas de memes reales (v0.4.0): imágenes y vídeos virales con
  // licencia libre (Wikimedia Commons, atribución en cada tarjeta) y
  // recreaciones originales de formatos famosos (dibujadas por canvas
  // en app.js, sin copiar la obra original). Se desbloquean por hitos
  // como las frases; el guardado solo guarda los ids (state.memeCards).
  // media.src es relativo a la raíz del juego (assets/memes/...).
  const MEME_CARDS_BASE = [
    { id: 'gata-portatil', name: 'Gata ante el portátil', description: 'Mirada fija. El portátil sabe lo que hizo.', metric: 'collected', threshold: 10,
      media: { type: 'image', src: 'assets/memes/gata-portatil.jpg', alt: 'Gata mirando fijamente un portátil', credit: 'Dreysacz, dominio público, vía Wikimedia Commons', creditUrl: 'https://commons.wikimedia.org/wiki/File:Dreysaczens_Antivir.jpg' } },
    { id: 'recre-drake', name: 'No / Sí (recreación)', description: 'Formato de dos paneles recreado con personaje propio.', metric: 'collected', threshold: 30, recreation: 'drake' },
    { id: 'lolcat-wiki', name: 'Lolcat clásico', description: 'IM IN UR WIKI RVRTING UR EDITS. Historia de internet.', metric: 'collected', threshold: 50,
      media: { type: 'image', src: 'assets/memes/lolcat-wiki.jpg', alt: 'Lolcat clásico: IM IN UR WIKI RVRTING UR EDITS', credit: 'jerry7171/Jerry Fisher y pfctdayelise, CC BY-SA 2.0, vía Wikimedia Commons', creditUrl: 'https://beta.wikiversity.org/wiki/File:IM_IN_UR_WIKI_RVRTING_UR_EDITS_lolcat.jpg' } },
    { id: 'gatito-bostezo', name: 'Gatito bostezando (vídeo)', description: 'Siete segundos de pura pereza viral.', metric: 'collected', threshold: 75,
      media: { type: 'video', src: 'assets/memes/gatito-bostezo.webm', alt: 'Gatito bostezando', credit: 'Andrew Krizhanovsky, dominio público, vía Wikimedia Commons (sin audio)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Yawning_kitten.ogv' } },
    { id: 'fail-montparnasse', name: 'FAIL histórico 1895', description: 'El descarrilamiento de Montparnasse: el primer gran FAIL.', metric: 'collected', threshold: 100,
      media: { type: 'image', src: 'assets/memes/fail-montparnasse.jpg', alt: 'Locomotora colgando de la estación de Montparnasse, 1895', credit: 'Levy & fils, dominio público, vía Wikimedia Commons', creditUrl: 'https://commons.wikimedia.org/wiki/File:Train_wreck_at_Montparnasse_1895.jpg' } },
    { id: 'bodega-cat', name: 'Gato de bodega', description: 'El empleado del mes de Nueva York, siempre.', metric: 'published', threshold: 100,
      media: { type: 'image', src: 'assets/memes/bodega-cat.jpg', alt: 'Gato de bodega en Nueva York', credit: 'Billie G. Ward, CC BY 4.0, vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Bodega_Cat,_NYC_(28993276713).jpg' } },
    { id: 'recre-esto-bien', name: 'Todo bien (recreación)', description: 'Café en mano mientras todo arde. Arte original.', metric: 'explosiveMemes', threshold: 1, recreation: 'esto-bien' },
    { id: 'kabosu-doge', name: 'Kabosu, la perra de Doge', description: 'Foto de 2023 de Kabosu (no la foto original del meme). Such wow.', metric: 'goldenMemes', threshold: 1,
      media: { type: 'image', src: 'assets/memes/kabosu-doge.jpg', alt: 'Kabosu, la perra del meme Doge, en 2023', credit: 'Asanagi, CC0 1.0, vía Wikimedia Commons (imagen recortada y redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Kabosu_and_Atsuko_Sato_2023-11-02_(1).jpg' } },
    { id: 'gato-ordenador', name: 'Gato usando un ordenador', description: 'Trabajando en remoto desde 2009.', metric: 'collected', threshold: 250,
      media: { type: 'image', src: 'assets/memes/gato-ordenador.jpg', alt: 'Gato usando un ordenador', credit: 'Jeanne boleyn, dominio público, vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Cat_using_computer.jpg' } },
    { id: 'gata-bastoncillo', name: 'Gata y bastoncillo (vídeo)', description: 'Duelo épico: gata contra bastoncillo de algodón.', metric: 'published', threshold: 250,
      media: { type: 'video', src: 'assets/memes/gata-bastoncillo.webm', alt: 'Gata jugando con un bastoncillo de algodón', credit: 'Tet, CC0 1.0, vía Wikimedia Commons (sin audio)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Moomin1.webm' } },
    { id: 'recre-botones', name: 'Dos botones (recreación)', description: 'El dilema eterno, dibujado de cero.', metric: 'collected', threshold: 400, recreation: 'botones' },
    { id: 'citation-needed', name: 'CITATION NEEDED!', description: 'El cartel que todo foro necesita.', metric: 'collected', threshold: 500,
      media: { type: 'image', src: 'assets/memes/citation-needed.jpg', alt: 'Cartel que dice CITATION NEEDED!', credit: 'DarTar, CC0 1.0, vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Citation_needed_-_March_for_Science_(cropped).jpg' } },
    { id: 'retrato-gato', name: 'Retrato de gato', description: 'Material de caption de primera calidad.', metric: 'published', threshold: 500,
      media: { type: 'image', src: 'assets/memes/retrato-gato.jpg', alt: 'Retrato de gato mirando a cámara', credit: 'Roy Tanck, CC0 1.0, vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Cat_portrait_(17236370444).jpg' } },
    { id: 'directed-by', name: 'Directed by Robert B. Weide', description: 'Créditos finales para tus peores decisiones.', metric: 'zonesCleared', threshold: 1,
      media: { type: 'image', src: 'assets/memes/directed-by.jpg', alt: 'Tarjeta de créditos: Directed by Robert B. Weide', credit: 'Dominio público (texto), vía Wikimedia Commons', creditUrl: 'https://commons.wikimedia.org/wiki/File:Directed_by_Robert_B._Weide.jpg' } },
    { id: 'recre-cartel', name: 'Cámbiame la opinión (recreación)', description: 'Mesa, cartel y convicción absoluta. Arte original.', metric: 'zonesCleared', threshold: 1, recreation: 'cartel' },
    { id: 'mona-lisa', name: 'Mona Lisa', description: 'La base de mil memes de arte desde 1503.', metric: 'totalLifetime', threshold: 5000,
      media: { type: 'image', src: 'assets/memes/mona-lisa.jpg', alt: 'La Mona Lisa de Leonardo da Vinci', credit: 'Leonardo da Vinci, dominio público, vía Wikimedia Commons', creditUrl: 'https://commons.wikimedia.org/wiki/File:Mona_Lisa,_by_Leonardo_da_Vinci,_from_C2RMF.jpg' } },
    { id: 'gatito-tokio', name: 'Gatito en Tokio (vídeo)', description: 'Turismo gatuno en alta definición emocional.', metric: 'collected', threshold: 800,
      media: { type: 'video', src: 'assets/memes/gatito-tokio.webm', alt: 'Gatito jugando en Tokio', credit: 'Nesnad, CC BY 4.0, vía Wikimedia Commons', creditUrl: 'https://commons.wikimedia.org/wiki/File:Kitten_playing_-_Tokyo_-_Jan_7_2020.webm' } },
    { id: 'astronauta-luna', name: 'Astronauta en la Luna', description: 'Base libre para tu propio «siempre lo ha sido».', metric: 'collected', threshold: 1000,
      media: { type: 'image', src: 'assets/memes/astronauta-luna.jpg', alt: 'Buzz Aldrin caminando sobre la Luna', credit: 'Neil A. Armstrong/NASA, dominio público en EE. UU., vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Aldrin_Apollo_11.jpg' } },
    { id: 'recre-cerebro', name: 'Cerebro expandido (recreación)', description: 'Cuatro niveles de genialidad, arte original.', metric: 'totalLifetime', threshold: 10000, recreation: 'cerebro' },
    { id: 'gato-wikipedia-ia', name: 'Gato editando Wikipedia', description: 'El editor más dedicado de la enciclopedia libre.', metric: 'botsTotal', threshold: 1,
      media: { type: 'image', src: 'assets/memes/gato-wikipedia-ia.jpg', alt: 'Gato en un escritorio editando Wikipedia', credit: 'CC0 1.0, vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:A_cat_sitting_at_a_desk_actively_contributing_to_Wikip%C3%A9dia,_by_ChatGPT_4.0_%26_Dall-E_3.0_(2024).png' } },
    { id: 'perro-girando', name: 'Perro girando (vídeo)', description: 'Rotación perruna de competición.', metric: 'botsTotal', threshold: 3,
      media: { type: 'video', src: 'assets/memes/perro-girando.webm', alt: 'Perro girando sobre sí mismo', credit: 'guuseeg32, CC BY 3.0, vía Wikimedia Commons (sin audio)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Dog_-_Spinning_1.webm' } },
    { id: 'perro-pogo', name: 'Pogo, perro de caption', description: 'Esa cara pide un texto encima.', metric: 'collected', threshold: 1500,
      media: { type: 'image', src: 'assets/memes/perro-pogo.jpg', alt: 'Perro mestizo mirando a cámara', credit: 'Anita Jankowska, CC0 1.0, vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Pies_%22Pogo%22.jpg' } },
    { id: 'moona-lisa', name: 'Moona Lisa', description: 'La Mona Lisa hecha con imágenes de la Luna.', metric: 'zonesCleared', threshold: 2,
      media: { type: 'image', src: 'assets/memes/moona-lisa.jpg', alt: 'Moona Lisa, mosaico de imágenes lunares', credit: 'Ruotailfoglio, CC0 1.0, vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Moona_lisa_opart.jpg' } },
    { id: 'recre-distraido', name: 'El distraído (recreación)', description: 'Tres personajes originales y una mirada traicionera.', metric: 'published', threshold: 1000, recreation: 'distraido' },
    { id: 'keyboard-cat-creator', name: 'Creador de Keyboard Cat', description: 'Charlie Schmidt, el humano tras el gato pianista.', metric: 'totalLifetime', threshold: 20000,
      media: { type: 'image', src: 'assets/memes/keyboard-cat-creator.jpg', alt: 'Charlie Schmidt, creador de Keyboard Cat', credit: 'Matt DiGirolamo, CC BY 2.0, vía Wikimedia Commons (imagen redimensionada)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Charlie_Schmidt_(Keyboard_Cat).jpg' } },
    { id: 'wikipe-tan', name: 'Wikipe-tan', description: 'La mascota meme de Wikipedia.', metric: 'zonesCleared', threshold: 3,
      media: { type: 'image', src: 'assets/memes/wikipe-tan.png', alt: 'Wikipe-tan, mascota de Wikipedia', credit: 'Kasuga y Editor at Large, CC BY-SA 3.0, vía Wikimedia Commons (rasterizada desde SVG)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Wikipe-tan_full_length.svg' } },
    { id: 'big-buck-bunny-cangrejo', name: 'Cangrejo de Big Buck Bunny (vídeo)', description: 'Cultura abierta en estado puro.', metric: 'totalLifetime', threshold: 50000,
      media: { type: 'video', src: 'assets/memes/big-buck-bunny-cangrejo.webm', alt: 'Clip del cangrejo de Big Buck Bunny', credit: '(c) copyright Blender Foundation | www.bigbuckbunny.org, CC BY 3.0 (sin audio)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Big_buck_bunny_crab.ogv' } },
    { id: 'gato-rueda', name: 'Gato en rueda (vídeo)', description: 'Cardio gatuno nivel temporada completa.', metric: 'seasons', threshold: 1,
      media: { type: 'video', src: 'assets/memes/gato-rueda.webm', alt: 'Gato corriendo en una rueda de ejercicio', credit: 'Oldperson, CC0 1.0, vía Wikimedia Commons (clip recortado, sin audio)', creditUrl: 'https://commons.wikimedia.org/wiki/File:Ocicat_on_Cat_Wheel.webm' } }
  ];

  // Caras de los memes del campo (sprites dibujados en canvas).
  const MEME_FACES = ['😂', '🤣', '😆', '🤪', '😹', '🙃', '😜', '🥴', '😏', '🤯', '😎', '🤠', '🥳', '😺'];

  // Humor v0.10.0 (js/humor.js, contenido original de agentes):
  // más frases, logros y recreaciones; líneas/eventos para el juego.
  const humor = HUMOR || {};
  const ACHIEVEMENTS = ACHIEVEMENTS_BASE.concat(humor.ACHIEVEMENTS_EXTRA || []);
  const PHRASES = PHRASES_BASE.concat(humor.PHRASES_EXTRA || []);
  const MEME_CARDS = MEME_CARDS_BASE.concat(
    (humor.RECREATIONS_EXTRA || []).map((r) => Object.assign({}, r)));
  return {
    HUB, WORLD, ZONES, SECRETS, TOOLS, UPGRADES, BOTS, MAX_BOTS, BASE, SPECIALS,
    ACHIEVEMENTS, PHRASES, MEME_CARDS, MEME_FACES, JUMP_ABILITY, TERRACE_REWARD_MULT,
    MANUAL_COLLECT, BUILDING, COLLECTIBLE, HUMOR: humor
  };
});
