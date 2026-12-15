/*
 * Meme lokura — datos del juego (v0.3.0).
 *
 * Incremental «simulador de tarea física»: un mundo cenital con un hub
 * central («La Redacción») y campos llenos de memes que hay que recoger
 * a mano (o con bots), llevar en la mochila y publicar en el hub a
 * cambio de risas. Todo el contenido es original y este archivo no
 * depende del DOM, para poder probarse con Node.
 */
(function (root, factory) {
  const data = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = data;
  root.MemeLokuraData = data;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Mundo en coordenadas de juego (píxeles lógicos). El hub está en el
  // origen y las zonas ocupan los cuatro cuadrantes, unidas por pasillos
  // en cruz. `count` = memes del campo; `value` = risas base por meme.
  const HUB = { name: 'La Redacción', x: 0, y: 0, radius: 230, publishRadius: 250 };
  const WORLD = { minX: -1620, maxX: 1620, minY: -1240, maxY: 1240 };

  const ZONES = [
    {
      id: 'foro', icon: '🕸️', name: 'Foro perdido',
      description: 'Hilos de 2009 que nadie cerró. Memes fosilizados, pero valen.',
      x: -1520, y: -1140, w: 1120, h: 800, count: 300, value: 1, seed: 1337,
      hue: 265, bonus: { type: 'value', amount: 0.25, text: '+25 % de valor por meme' }
    },
    {
      id: 'whatsapp', icon: '💬', name: 'Grupo de WhatsApp',
      description: '4.812 mensajes sin leer y tu tía reenviando cadenas.',
      x: 400, y: -1140, w: 1120, h: 800, count: 420, value: 4, seed: 4242,
      hue: 145, bonus: { type: 'backpack', amount: 20, text: '+20 de capacidad de mochila' }
    },
    {
      id: 'parati', icon: '📱', name: 'Para Ti',
      description: 'El algoritmo te conoce mejor que tu madre. Scroll infinito.',
      x: -1520, y: 340, w: 1120, h: 800, count: 540, value: 12, seed: 777,
      hue: 330, bonus: { type: 'speed', amount: 0.15, text: '+15 % de velocidad (tú y tus bots)' }
    },
    {
      id: 'directo', icon: '🔴', name: 'Directo infinito',
      description: 'Lleva 19 días en directo. El chat es puro meme concentrado.',
      x: 400, y: 340, w: 1120, h: 800, count: 680, value: 35, seed: 9001,
      hue: 15, bonus: { type: 'value', amount: 0.5, text: '+50 % de valor por meme' }
    }
  ];

  // Herramientas de recogida: se compran en orden en La Redacción.
  // radius = radio de atracción/recogida; magnet = velocidad a la que
  // los memes vuelan hacia ti; speedMult = penalización/bonus al moverte.
  const TOOLS = [
    { id: 'manos', icon: '👐', name: 'Manos desnudas', description: 'Uno a uno, como en 2007.', cost: 0, radius: 52, magnet: 420, speedMult: 1 },
    { id: 'red', icon: '🥅', name: 'Red cazamemes', description: 'Barres el suelo y caen varios de golpe.', cost: 50, radius: 86, magnet: 520, speedMult: 1 },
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

  const BASE = {
    backpackCapacity: 12,
    playerSpeed: 245, // px/s
    offlineEfficiency: 0.5,
    offlineCapHours: 8
  };

  // Memes especiales deterministas dentro de cada campo.
  const SPECIALS = {
    goldenEvery: 173, goldenOffset: 42, goldenMultiplier: 50,
    explosiveEvery: 67, explosiveOffset: 13, explosiveRadius: 190
  };

  // metric: collected | published | totalLifetime | zonesCleared |
  //         goldenMemes | explosiveMemes | botsTotal | seasons
  const ACHIEVEMENTS = [
    { id: 'primer-meme', icon: '😂', name: 'Primer meme', description: 'Recoge 1 meme.', metric: 'collected', threshold: 1 },
    { id: 'cien-memes', icon: '🧺', name: 'Cosecha seria', description: 'Recoge 100 memes.', metric: 'collected', threshold: 100 },
    { id: 'mil-memes', icon: '🚜', name: 'Segadora de memes', description: 'Recoge 1.000 memes.', metric: 'collected', threshold: 1000 },
    { id: 'primera-publicacion', icon: '📰', name: '¡Publicado!', description: 'Publica memes en La Redacción por primera vez.', metric: 'published', threshold: 1 },
    { id: 'mil-risas', icon: '🤣', name: 'Mil risas', description: 'Consigue 1.000 risas en total.', metric: 'totalLifetime', threshold: 1000 },
    { id: 'cien-mil-risas', icon: '🌆', name: 'Ciudad en carcajada', description: 'Consigue 100.000 risas en total.', metric: 'totalLifetime', threshold: 100000 },
    { id: 'primera-zona', icon: '🧹', name: 'Campo limpio', description: 'Limpia una zona al 100 %.', metric: 'zonesCleared', threshold: 1 },
    { id: 'internet-limpio', icon: '✨', name: 'Internet impoluto', description: 'Limpia las 4 zonas al 100 %.', metric: 'zonesCleared', threshold: 4 },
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
  const PHRASES = [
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
    { id: 'temporada', text: 'Nueva temporada, mismo protagonista, peores decisiones.', metric: 'seasons', threshold: 1 }
  ];

  // Caras de los memes del campo (sprites dibujados en canvas).
  const MEME_FACES = ['😂', '🤣', '😆', '🤪', '😹', '🙃', '😜', '🥴', '😏', '🤯'];

  return {
    HUB, WORLD, ZONES, TOOLS, UPGRADES, BOTS, MAX_BOTS, BASE, SPECIALS,
    ACHIEVEMENTS, PHRASES, MEME_FACES
  };
});
