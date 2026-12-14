/*
 * Meme lokura — datos del juego.
 * Todo el contenido (nombres, frases y descripciones) es original.
 * Este archivo no depende del DOM para poder probarse con Node.
 */
(function (root, factory) {
  const data = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = data;
  root.MemeLokuraData = data;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GENERATORS = [
    { id: 'amigo', icon: '😄', name: 'Amigo gracioso', description: 'Siempre tiene una respuesta absurda preparada.', baseCost: 15, baseProduction: 0.1 },
    { id: 'grupo', icon: '💬', name: 'Grupo de chat', description: 'Veinte personas, cero contexto, risas constantes.', baseCost: 100, baseProduction: 1 },
    { id: 'pagina', icon: '🖼️', name: 'Página de memes', description: 'Publica antes de que amanezca y aun así llega tarde al trend.', baseCost: 1100, baseProduction: 8 },
    { id: 'streamer', icon: '🎙️', name: 'Streamer nocturno', description: 'Su chat convierte cualquier silencio en un meme.', baseCost: 12000, baseProduction: 47 },
    { id: 'agencia', icon: '🚀', name: 'Agencia viral', description: 'Profesionales del «esto va a explotar, confía».', baseCost: 130000, baseProduction: 260 },
    { id: 'algoritmo', icon: '🧲', name: 'Algoritmo aliado', description: 'Empuja tus frases justo a quien necesitaba reírse.', baseCost: 1400000, baseProduction: 1400 },
    { id: 'granja', icon: '🤖', name: 'Granja de bots simpáticos', description: 'Comparten memes y también dan los buenos días.', baseCost: 20000000, baseProduction: 7800 },
    { id: 'multiverso', icon: '🌌', name: 'Multiverso meme', description: 'En algún universo, tu frase ya es un clásico.', baseCost: 330000000, baseProduction: 44000 },
    { id: 'ia', icon: '🧠', name: 'IA caótica', description: 'Entiende el humor humano… más o menos.', baseCost: 5100000000, baseProduction: 260000 },
    { id: 'fabrica', icon: '🏭', name: 'Fábrica de tendencias', description: 'Produce modas antes de que existan.', baseCost: 75000000000, baseProduction: 1600000 }
  ];

  // type: click | generator | global | crit | offline
  // req.type: clicks | generator | totalLifetime | prestigeCount
  const UPGRADES = [
    { id: 'dedo-rapido', icon: '👆', name: 'Dedo rápido', description: 'Tus clics valen el doble.', cost: 100, type: 'click', multiplier: 2, req: { type: 'clicks', count: 25 } },
    { id: 'remate', icon: '🎤', name: 'Remate perfecto', description: 'Tus clics valen el doble otra vez.', cost: 2500, type: 'click', multiplier: 2, req: { type: 'clicks', count: 150 } },
    { id: 'carcajada', icon: '🤣', name: 'Carcajada contagiosa', description: 'Tus clics valen el triple.', cost: 75000, type: 'click', multiplier: 3, req: { type: 'clicks', count: 600 } },
    { id: 'amigos-fiesta', icon: '🎉', name: 'Fiesta de amigos', description: 'Los amigos graciosos producen el doble.', cost: 1000, type: 'generator', target: 'amigo', multiplier: 2, req: { type: 'generator', id: 'amigo', count: 10 } },
    { id: 'grupo-activo', icon: '🔥', name: 'Grupo en llamas', description: 'Los grupos de chat producen el doble.', cost: 8000, type: 'generator', target: 'grupo', multiplier: 2, req: { type: 'generator', id: 'grupo', count: 10 } },
    { id: 'portada', icon: '📌', name: 'Siempre en portada', description: 'Las páginas de memes producen el doble.', cost: 60000, type: 'generator', target: 'pagina', multiplier: 2, req: { type: 'generator', id: 'pagina', count: 10 } },
    { id: 'clip-viral', icon: '✂️', name: 'Clip viral', description: 'Los streamers nocturnos producen el doble.', cost: 600000, type: 'generator', target: 'streamer', multiplier: 2, req: { type: 'generator', id: 'streamer', count: 10 } },
    { id: 'campana', icon: '📣', name: 'Campaña imposible', description: 'Las agencias virales producen el doble.', cost: 6000000, type: 'generator', target: 'agencia', multiplier: 2, req: { type: 'generator', id: 'agencia', count: 10 } },
    { id: 'recomendado', icon: '⭐', name: 'Recomendado para ti', description: 'Los algoritmos aliados producen el doble.', cost: 70000000, type: 'generator', target: 'algoritmo', multiplier: 2, req: { type: 'generator', id: 'algoritmo', count: 10 } },
    { id: 'suerte', icon: '🍀', name: 'Golpe de suerte', description: '+5 % de probabilidad de clic crítico (×7).', cost: 20000, type: 'crit', value: 0.05, req: { type: 'totalLifetime', count: 50000 } },
    { id: 'suerte-maxima', icon: '🌈', name: 'Suerte máxima', description: '+7 % más de probabilidad de clic crítico (×7).', cost: 5000000, type: 'crit', value: 0.07, req: { type: 'totalLifetime', count: 10000000 } },
    { id: 'mientras-duermes', icon: '🌙', name: 'Mientras duermes', description: 'Ganancias sin conexión al 75 % y hasta 12 horas.', cost: 50000, type: 'offline', value: { efficiency: 0.75, capHours: 12 }, req: { type: 'totalLifetime', count: 100000 } },
    { id: 'nunca-duerme', icon: '🦉', name: 'Internet nunca duerme', description: 'Ganancias sin conexión al 100 % y hasta 24 horas.', cost: 25000000, type: 'offline', value: { efficiency: 1, capHours: 24 }, req: { type: 'totalLifetime', count: 50000000 } },
    { id: 'fenomeno', icon: '🌍', name: 'Fenómeno global', description: 'Toda la producción aumenta un 50 %.', cost: 1000000, type: 'global', multiplier: 1.5, req: { type: 'totalLifetime', count: 2000000 } },
    { id: 'leyenda', icon: '👑', name: 'Leyenda de internet', description: 'Toda la producción se duplica.', cost: 500000000, type: 'global', multiplier: 2, req: { type: 'totalLifetime', count: 1000000000 } },
    { id: 'segunda-temporada', icon: '🔁', name: 'Segunda temporada', description: 'Toda la producción aumenta un 50 % tras prestigiar.', cost: 100000, type: 'global', multiplier: 1.5, req: { type: 'prestigeCount', count: 1 } }
  ];

  // metric: clicks | totalLifetime | generatorsTotal | prestigeCount | goldenMemes | maxCombo | risas
  const ACHIEVEMENTS = [
    { id: 'primer-clic', icon: '👆', name: 'Primer clic', description: 'Haz clic 1 vez.', metric: 'clicks', threshold: 1 },
    { id: 'cien-clics', icon: '💯', name: 'Dedo entrenado', description: 'Haz clic 100 veces.', metric: 'clicks', threshold: 100 },
    { id: 'mil-clics', icon: '🏋️', name: 'Atleta del clic', description: 'Haz clic 1.000 veces.', metric: 'clicks', threshold: 1000 },
    { id: 'mil-risas', icon: '😂', name: 'Mil risas', description: 'Consigue 1.000 risas en total.', metric: 'totalLifetime', threshold: 1000 },
    { id: 'cien-mil-risas', icon: '🤣', name: 'Barrio entero riendo', description: 'Consigue 100.000 risas en total.', metric: 'totalLifetime', threshold: 100000 },
    { id: 'diez-millones', icon: '🌆', name: 'Ciudad en carcajada', description: 'Consigue 10 millones de risas en total.', metric: 'totalLifetime', threshold: 10000000 },
    { id: 'mil-millones', icon: '🌍', name: 'Planeta meme', description: 'Consigue 1.000 millones de risas en total.', metric: 'totalLifetime', threshold: 1000000000 },
    { id: 'equipo', icon: '🧑‍🤝‍🧑', name: 'Equipo formado', description: 'Ten 10 generadores en total.', metric: 'generatorsTotal', threshold: 10 },
    { id: 'imperio', icon: '🏰', name: 'Imperio del humor', description: 'Ten 100 generadores en total.', metric: 'generatorsTotal', threshold: 100 },
    { id: 'combo', icon: '⚡', name: 'Combo loko', description: 'Alcanza un combo de 25 clics.', metric: 'maxCombo', threshold: 25 },
    { id: 'dorado', icon: '🌟', name: '¡Era dorado!', description: 'Atrapa 1 meme dorado.', metric: 'goldenMemes', threshold: 1 },
    { id: 'cazador', icon: '🎯', name: 'Cazador de dorados', description: 'Atrapa 10 memes dorados.', metric: 'goldenMemes', threshold: 10 },
    { id: 'prestigio', icon: '🔁', name: 'Nueva temporada', description: 'Haz prestigio 1 vez.', metric: 'prestigeCount', threshold: 1 },
    { id: 'rico', icon: '💰', name: 'Ahorrador de risas', description: 'Ten 1 millón de risas sin gastar.', metric: 'risas', threshold: 1000000 }
  ];

  // Frases desbloqueables: se coleccionan y pueden aparecer en el botón principal.
  const PHRASES = [
    { id: 'inicio', text: '«Empiezo el lunes» — yo, desde 2019.', metric: 'clicks', threshold: 0 },
    { id: 'cafe', text: 'Mi personalidad antes del café está en modo avión.', metric: 'clicks', threshold: 10 },
    { id: 'grupo', text: 'Salí del grupo… mentalmente. Sigo dentro por los memes.', metric: 'totalLifetime', threshold: 500 },
    { id: 'siesta', text: 'Dormir es mi cardio favorito.', metric: 'totalLifetime', threshold: 5000 },
    { id: 'bateria', text: 'Con 1 % de batería y 100 % de confianza.', metric: 'totalLifetime', threshold: 50000 },
    { id: 'plan', text: 'Tengo un plan. No es bueno, pero es un plan.', metric: 'totalLifetime', threshold: 500000 },
    { id: 'adulting', text: 'Ser adulto es decir «qué caro está todo» en sitios distintos.', metric: 'totalLifetime', threshold: 5000000 },
    { id: 'viral', text: 'No soy famoso, soy viral en un grupo de 12 personas.', metric: 'totalLifetime', threshold: 50000000 },
    { id: 'leyenda', text: 'Mi meme sobrevivió a tres cambios de algoritmo.', metric: 'totalLifetime', threshold: 500000000 },
    { id: 'prestigio', text: 'Nueva temporada, mismo protagonista, peores decisiones.', metric: 'prestigeCount', threshold: 1 },
    { id: 'dorado', text: 'Atrapé el meme dorado y no pienso soltarlo.', metric: 'goldenMemes', threshold: 1 },
    { id: 'combo', text: 'Combo loko activado: nadie puede detenerme (salvo el sueño).', metric: 'maxCombo', threshold: 25 }
  ];

  // Frases cortas que aparecen al hacer clic (contenido original).
  const CLICK_PHRASES = [
    '¡Ja!', 'Eso ha dolido de risa', 'Captura de pantalla hecha', 'Compartido sin pensar',
    'El grupo está llorando', 'Nuevo sticker desbloqueado', 'Esto va directo a favoritos',
    'Risa nivel: vecino que golpea la pared', 'El algoritmo sonríe', 'Frase para camiseta',
    'Guardado en «cosas que me representan»', 'Mi abuela también se ha reído'
  ];

  return { GENERATORS, UPGRADES, ACHIEVEMENTS, PHRASES, CLICK_PHRASES };
});
