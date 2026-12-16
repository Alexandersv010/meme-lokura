/*
 * Meme lokura — contenido humorístico extra (para v0.10.0).
 *
 * Todo el texto es original, en español y apto para todos los públicos.
 * Este archivo no depende del DOM, para poder probarse con Node, y sigue
 * el mismo formato UMD que js/data.js: en Node se exporta con
 * module.exports y en el navegador queda en root.MemeLokuraHumor.
 *
 * Métricas usadas (las mismas que en data.js):
 *   collected | published | totalLifetime | zonesCleared |
 *   goldenMemes | explosiveMemes | botsTotal | seasons
 */
(function (root, factory) {
  const humor = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = humor;
  root.MemeLokuraHumor = humor;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Frases coleccionables extra: se desbloquean por hitos, como PHRASES.
  const PHRASES_EXTRA = [
    { id: 'h-alarmas', text: 'Puse cinco alarmas y las cinco me han decepcionado.', metric: 'collected', threshold: 40 },
    { id: 'h-nevera', text: 'Abrí la nevera por cuarta vez: sigue sin aparecer un menú nuevo.', metric: 'published', threshold: 60 },
    { id: 'h-wifi', text: 'Se cayó el wifi y tuve que mirar a mi familia a los ojos.', metric: 'collected', threshold: 90 },
    { id: 'h-calcetin', text: 'La lavadora se quedó un calcetín como comisión.', metric: 'totalLifetime', threshold: 1500 },
    { id: 'h-reunion', text: 'Esa reunión pudo ser un meme de tres palabras.', metric: 'collected', threshold: 300 },
    { id: 'h-planta', text: 'Mi planta no está muerta, está en modo ahorro de energía.', metric: 'published', threshold: 350 },
    { id: 'h-bolsas', text: 'Tengo una bolsa llena de bolsas: soy mi propia tienda.', metric: 'collected', threshold: 750 },
    { id: 'h-tres-dorados', text: 'Tres dorados: ya puedo presumir en la cena familiar.', metric: 'goldenMemes', threshold: 3 },
    { id: 'h-cinco-explosiones', text: 'Cinco explosiones y sigo peinándome igual de mal.', metric: 'explosiveMemes', threshold: 5 },
    { id: 'h-cinco-bots', text: 'Cinco bots y ninguno me ha pedido vacaciones. Todavía.', metric: 'botsTotal', threshold: 5 },
    { id: 'h-contrasena', text: 'Mi contraseña es tan segura que ni yo puedo entrar.', metric: 'published', threshold: 900 },
    { id: 'h-lista', text: 'Hice una lista para no olvidar la lista. La perdí.', metric: 'collected', threshold: 1800 },
    { id: 'h-tres-zonas', text: 'Tres zonas limpias: internet empieza a oler a nuevo.', metric: 'zonesCleared', threshold: 3 },
    { id: 'h-doce-mil', text: 'Doce mil risas: mi vecino ya se ríe por contagio.', metric: 'totalLifetime', threshold: 12000 },
    { id: 'h-pulgar', text: 'Llevo tanto scroll que mi pulgar pide la jubilación.', metric: 'published', threshold: 2200 },
    { id: 'h-segunda-temporada', text: 'Segunda temporada y el guionista sigo siendo yo.', metric: 'seasons', threshold: 2 },
    { id: 'h-sesenta-mil', text: 'Sesenta mil risas: oficialmente soy ruido de fondo.', metric: 'totalLifetime', threshold: 60000 },
    { id: 'h-veinte-bots', text: 'Veinte bots: esto ya es una oficina con ruedas.', metric: 'botsTotal', threshold: 20 },
    { id: 'h-ocho-dorados', text: 'Ocho dorados: mi suerte tiene horario laboral.', metric: 'goldenMemes', threshold: 8 },
    { id: 'h-veinte-explosiones', text: 'Veinte explosiones: el flequillo ha presentado su dimisión.', metric: 'explosiveMemes', threshold: 20 },
    { id: 'h-cuatro-zonas', text: 'Cuatro zonas limpias: ni una mota de meme. Sospechoso.', metric: 'zonesCleared', threshold: 4 },
    { id: 'h-seis-mil-publicados', text: 'Seis mil publicados: el botón ya me saluda por mi nombre.', metric: 'published', threshold: 6000 },
    { id: 'h-seis-mil-recogidos', text: 'Seis mil memes: mi mochila tiene su propio código postal.', metric: 'collected', threshold: 6000 },
    { id: 'h-cuarto-de-millon', text: 'Un cuarto de millón de risas: silencio, por favor, que sigo.', metric: 'totalLifetime', threshold: 250000 }
  ];

  // Tarjetas de recreación extra: formatos genéricos dibujables por canvas
  // con emoji + texto (panels), sin copiar personajes ni obras protegidas.
  const RECREATIONS_EXTRA = [
    {
      id: 'recre-h-silla-ropa', name: 'Antes / después (de la silla)',
      description: 'La silla de la ropa gana siempre. Siempre.',
      metric: 'collected', threshold: 120, recreation: 'antes-despues',
      panels: [
        { emoji: '🪑', text: 'Antes: hoy ordeno todo' },
        { emoji: '👕', text: 'Después: la silla tiene armario' }
      ]
    },
    {
      id: 'recre-h-tarta', name: 'Expectativa / realidad',
      description: 'La foto prometía una tarta. La cocina opinó otra cosa.',
      metric: 'published', threshold: 150, recreation: 'expectativa-realidad',
      panels: [
        { emoji: '🎂', text: 'Expectativa: tarta de foto' },
        { emoji: '🥞', text: 'Realidad: tortita con velas' }
      ]
    },
    {
      id: 'recre-h-ultima-galleta', name: 'La última galleta',
      description: 'Diplomacia internacional en la cocina.',
      metric: 'goldenMemes', threshold: 2, recreation: 'ultima-galleta',
      panels: [
        { emoji: '🍪', text: 'Queda una galleta' },
        { emoji: '👀', text: 'Todos la han visto' },
        { emoji: '🤝', text: 'Tratado de paz: mitad y mitad' }
      ]
    },
    {
      id: 'recre-h-boton-rojo', name: 'El botón rojo',
      description: 'Pone «no tocar». Pues eso.',
      metric: 'explosiveMemes', threshold: 3, recreation: 'boton-rojo',
      panels: [
        { emoji: '🔴', text: 'Botón: no tocar' },
        { emoji: '👆', text: 'Yo: ¿seguro?' },
        { emoji: '💥', text: 'Era decorativo. Era.' }
      ]
    },
    {
      id: 'recre-h-escala-semana', name: 'Escala de la semana',
      description: 'Cuatro niveles de energía, cero explicaciones.',
      metric: 'collected', threshold: 900, recreation: 'escala-semana',
      panels: [
        { emoji: '😴', text: 'Lunes' },
        { emoji: '😐', text: 'Miércoles' },
        { emoji: '🙂', text: 'Jueves' },
        { emoji: '🥳', text: 'Viernes' }
      ]
    },
    {
      id: 'recre-h-mapa-tesoro', name: 'El mapa del tesoro',
      description: 'La X marca el meme. Más o menos. Casi.',
      metric: 'zonesCleared', threshold: 2, recreation: 'mapa-tesoro',
      panels: [
        { emoji: '🗺️', text: 'La X marca el meme' },
        { emoji: '🧭', text: 'La X se ha movido' },
        { emoji: '🎒', text: 'Estaba en mi mochila' }
      ]
    },
    {
      id: 'recre-h-gato-jefe', name: 'El gato jefe',
      description: 'Supervisión felina de la plantilla robótica.',
      metric: 'botsTotal', threshold: 3, recreation: 'gato-jefe',
      panels: [
        { emoji: '🐱', text: 'El gato aprueba el plan' },
        { emoji: '🤖', text: 'Los bots asienten' },
        { emoji: '💤', text: 'El gato se duerme: reunión acabada' }
      ]
    },
    {
      id: 'recre-h-ascensor', name: 'El ascensor de risas',
      description: 'Sube la risa, baja la prisa.',
      metric: 'published', threshold: 1200, recreation: 'ascensor-risas',
      panels: [
        { emoji: '🛗', text: 'Subiendo: risas' },
        { emoji: '🎒', text: 'Bajando: mochila vacía' },
        { emoji: '🚪', text: 'Planta: memes' }
      ]
    }
  ];

  // Comentarios cortos que salen durante el juego, por situación.
  const LINES = {
    publish: [
      '¡Publicado! La Redacción aplaude con las manos ocupadas.',
      'Otro meme al aire. El algoritmo parpadea.',
      'Titular listo: «Esto te hará reír (probablemente)».',
      'Publicado sin revisar. Valiente. Muy valiente.',
      'La impresora de risas está echando humo de alegría.',
      '¡A la portada! Que alguien traiga confeti.',
      'Meme publicado. La audiencia ficticia está encantada.',
      'Eso ha sonado a «clic» de los buenos.',
      'La Redacción lo ha leído y ha soltado un «je».',
      'Publicado. Ahora a fingir que no miramos las cifras.',
      'Otro más. La pared de memes famosos tiembla.',
      '¡Directo a la historia de internet (versión barrio)!'
    ],
    collectMilestone: [
      'Hito de recogida: la mochila hace ruiditos de orgullo.',
      'Memes recogidos: nivel «cosecha de otoño».',
      'La red está contenta. Se nota en el balanceo.',
      'Otro montón a la saca. Literalmente.',
      'Si esto fuera fruta, ya tendrías un puesto en el mercado.',
      'Recogida seria: hasta el suelo parece más limpio.',
      'El campo te mira con respeto. Y con menos memes.',
      'Hito alcanzado. La espalda pide un aplauso.',
      'Colección en aumento, dignidad intacta.',
      'Esto ya no es recoger: es dirigir una orquesta de memes.'
    ],
    golden: [
      '¡Dorado! Brilla más que mi futuro un lunes.',
      'Meme dorado capturado. Que suenen las trompetas pequeñas.',
      'Eso no era un meme, era una joya con patas.',
      '¡Oro viral! Guárdalo lejos de la lavadora.',
      'Dorado a la mochila. Hoy se cena como reyes.',
      'Ha brillado tanto que los bots han guiñado.',
      'Capturado el dorado. La suerte hoy trabaja contigo.',
      'Un dorado más y te ponen una placa en La Redacción.'
    ],
    explosive: [
      '¡Pum! Cadena de risas en marcha.',
      'Explosión controlada. El flequillo, no tanto.',
      'Eso ha despeinado a medio campo.',
      'Detonación perfecta: memes volando en formación.',
      '¡Boom de risas! El suelo ha aplaudido.',
      'Explosivo activado. Nadie ha salido serio.',
      'La onda expansiva trae memes y buen humor.',
      'Pum, y de regalo: recogida en cadena.'
    ],
    buy: [
      'Compra hecha. La cartera hace un ruidito, pero contenta.',
      '¡Nuevo juguete! A estrenarlo como se merece.',
      'Inversión aprobada por el departamento de «me lo merezco».',
      'Comprado. La Redacción finge no estar celosa.',
      'Eso va a rendir más que mi planta de la cocina.',
      'Adquisición oficial: ya eres un profesional del meme.',
      'Gastado con estilo. Y con recibo imaginario.',
      'Nueva mejora, misma cara de «yo controlo».',
      'Compra registrada en el libro gordo de las risas.',
      '¡A trabajar, cacharro nuevo! Con cariño, eso sí.'
    ],
    backpackFull: [
      'Mochila llena: ni un meme de papel de fumar.',
      'No cabe más. La cremallera está negociando.',
      'Mochila al límite: toca paseo a La Redacción.',
      'Llena hasta arriba. Como mi lista de «luego lo hago».',
      'Si metes otro, la mochila pide vacaciones.',
      'Capacidad completa. A publicar, que se enfrían.'
    ],
    zoneClean: [
      '¡Zona limpia! Se podría comer en este suelo virtual.',
      'Campo despejado: ni un meme rezagado.',
      'Limpieza total. El algoritmo se quita el sombrero.',
      'Zona al 100 %: brilla hasta el píxel del fondo.',
      'Ni rastro de memes. Trabajo de guante blanco.',
      '¡Despejado! Que pase el siguiente campo.',
      'Zona limpia y conciencia tranquila.',
      'Esto antes era caos; ahora es postal.'
    ],
    idle: [
      'Los memes esperan. Tienen paciencia, son de píxel.',
      'Silencio en el campo… demasiado silencio.',
      'Un bot ha bostezado. No sabía que podían.',
      'La mochila te mira. Tú miras la mochila.',
      'Pausa dramática aceptada por La Redacción.',
      'El viento mueve un meme. Emoción contenida.',
      'Aquí, esperando a que el scroll se mueva solo.',
      'Modo estatua activado. Muy convincente.',
      'Los memes hacen cola imaginaria. Qué educación.',
      'Descanso merecido. El campo no se va a ninguna parte.'
    ]
  };

  // Comentarios por zona (ids de ZONES en data.js, más el hub).
  const ZONE_LINES = {
    foro: [
      'Hilo de 2009: alguien sigue esperando respuesta.',
      'Aquí los memes tienen polvo y dignidad.',
      'Firma de foro detectada: tres líneas y un dragón.',
      'Este hilo se cerró… en 2011. Nadie avisó.',
      'Cuidado: zona de «usa el buscador» histórico.',
      'Un moderador legendario pasó por aquí una vez.'
    ],
    whatsapp: [
      '4.812 mensajes sin leer y subiendo.',
      'Alguien ha reenviado una cadena de la suerte.',
      'Audio de siete minutos: resumen, «vale».',
      'El grupo ha cambiado de nombre otra vez.',
      'Sticker nuevo desbloqueado en la conversación.',
      '«¿Quién ha cambiado la foto del grupo?» Misterio eterno.'
    ],
    parati: [
      'El algoritmo te ha traído justo esto. Qué casualidad.',
      'Scroll infinito, pulgar finito.',
      'Este vídeo dura 12 segundos y llevas 40 minutos.',
      'Para Ti, Para Ti… ¿y para mí qué hay?',
      'La siguiente publicación es la buena. Seguro.',
      'Has visto el mismo baile en 30 versiones distintas.'
    ],
    directo: [
      'El chat va tan rápido que parece lluvia.',
      'Lleva 19 días en directo y ni una siesta.',
      'Alguien ha escrito «hola» 400 veces. Constancia.',
      'La alerta de nuevo seguidor ya es música de fondo.',
      'El directo no termina: se hereda.',
      'Chat, portaros bien. El chat: jamás.'
    ],
    nocturno: [
      'Modo nocturno: el brillo al mínimo, el meme al máximo.',
      'Son las tres de la mañana en este campo. Siempre.',
      'Alguien ha dicho «un vídeo más» hace dos horas.',
      'Aquí los memes se leen con un ojo cerrado.',
      'La luna ha dejado el visto y se ha ido a dormir.',
      'Insomnio productivo: 900 memes lo avalan.'
    ],
    hub: [
      'La Redacción huele a café y a titulares.',
      'Aquí se publica, se ríe y se repite.',
      'La pizarra dice «memes» subrayado tres veces.',
      'Alguien ha dejado una nota: «más dorados, porfa».',
      'El reloj de pared va a ritmo de carcajada.',
      'Hogar, dulce redacción.'
    ]
  };

  // Eventos aleatorios: solo texto; el efecto lo pone la integración.
  const EVENTS = [
    { id: 'h-evento-abuela', icon: '👵', title: 'La abuela aprueba', text: 'Tu abuela ha visto un meme y ha dicho «qué majo». Subidón moral en La Redacción.' },
    { id: 'h-evento-gato-teclado', icon: '🐱', title: 'Gato sobre el teclado', text: 'Un gato se ha sentado en el teclado y ha publicado «asdfghjkl». Éxito inesperado.' },
    { id: 'h-evento-lluvia-memes', icon: '🌧️', title: 'Lluvia de memes', text: 'Ha empezado a llover memes. Nadie sabe de dónde salen, pero todos sacan la red.' },
    { id: 'h-evento-cadena-suerte', icon: '🍀', title: 'Cadena de la suerte', text: 'Reenvía este evento a diez amigos o… nada, no pasa nada. Pero qué bonito ha quedado.' },
    { id: 'h-evento-bot-baila', icon: '🤖', title: 'El bot baila', text: 'Un bot ha aprendido a bailar recogiendo. La productividad, sorprendentemente, sube.' },
    { id: 'h-evento-cafe-gratis', icon: '☕', title: 'Café gratis', text: 'La máquina de café de La Redacción hoy no cobra. Se respira optimismo.' },
    { id: 'h-evento-tendencia', icon: '📈', title: '¡Tendencia!', text: 'Un meme tuyo ha entrado en tendencias durante exactamente nueve minutos. Gloria eterna.' },
    { id: 'h-evento-silencio', icon: '🤫', title: 'Silencio sospechoso', text: 'El grupo de WhatsApp lleva una hora sin escribir. Algo se está cocinando.' },
    { id: 'h-evento-calcetin', icon: '🧦', title: 'Calcetín encontrado', text: 'Ha aparecido el calcetín perdido de la lavadora. Hoy todo es posible.' },
    { id: 'h-evento-eco', icon: '🔊', title: 'Eco de carcajada', text: 'Una carcajada ha rebotado entre zonas y ha vuelto multiplicada.' },
    { id: 'h-evento-inspector', icon: '🕵️', title: 'Inspector de memes', text: 'Un inspector muy serio ha revisado la mochila y ha soltado una risita. Aprobado.' },
    { id: 'h-evento-luna', icon: '🌕', title: 'Luna de memes', text: 'Esta noche la luna parece un meme redondo. Los campos brillan un poco más.' }
  ];

  // Frases para la tienda, por sección.
  const SHOP_QUIPS = {
    tools: [
      'Herramienta nueva, excusas viejas fuera.',
      'Esto recoge solo con mirarlo. Casi.',
      'Más radio, menos paseos. Matemáticas felices.',
      'La red de tus sueños, sin pescar de verdad.',
      'Potencia viral con garantía imaginaria de por vida.',
      'Si hace «fiuuu», es que funciona.'
    ],
    upgrades: [
      'Mejora hoy, presume mañana.',
      'Nivel extra: porque el anterior se quedó corto.',
      'Pequeño gasto, gran «¡anda, mira!».',
      'Esto no es capricho, es estrategia con brillos.',
      'Sube de nivel y baja el esfuerzo. Trato justo.',
      'La mochila lo aprueba. Las zapatillas también.'
    ],
    bots: [
      'Un bot más, un descanso más.',
      'Trabaja sin café. Increíble pero cierto.',
      'No se queja, no duerme, no pide wifi.',
      'Plantilla en crecimiento, jefe en modo hamaca.',
      'Este bot trae memes y buen ambiente.',
      'Contratado. Que firme con la ruedecita.'
    ]
  };

  // Logros extra: umbrales nuevos sobre las métricas existentes.
  const ACHIEVEMENTS_EXTRA = [
    { id: 'h-carrito-lleno', icon: '🛒', name: 'Carrito lleno', description: 'Recoge 2.500 memes.', metric: 'collected', threshold: 2500 },
    { id: 'h-altavoz-oficial', icon: '📣', name: 'Altavoz oficial', description: 'Publica 500 memes en La Redacción.', metric: 'published', threshold: 500 },
    { id: 'h-circo-ambulante', icon: '🎪', name: 'Circo ambulante', description: 'Consigue 50.000 risas en total.', metric: 'totalLifetime', threshold: 50000 },
    { id: 'h-media-internet', icon: '🗺️', name: 'Media internet', description: 'Limpia 2 zonas al 100 %.', metric: 'zonesCleared', threshold: 2 },
    { id: 'h-corona-dorada', icon: '👑', name: 'Corona dorada', description: 'Recoge 5 memes dorados.', metric: 'goldenMemes', threshold: 5 },
    { id: 'h-fuegos-bolsillo', icon: '🎆', name: 'Fuegos de bolsillo', description: 'Detona 10 memes explosivos.', metric: 'explosiveMemes', threshold: 10 },
    { id: 'h-fabrica-simpatica', icon: '🏭', name: 'Fábrica simpática', description: 'Ten 25 bots trabajando.', metric: 'botsTotal', threshold: 25 },
    { id: 'h-tercera-temporada', icon: '📺', name: 'Tercera temporada', description: 'Llega a la temporada 3.', metric: 'seasons', threshold: 3 }
  ];

  const HUMOR = {
    PHRASES_EXTRA,
    RECREATIONS_EXTRA,
    LINES,
    ZONE_LINES,
    EVENTS,
    SHOP_QUIPS,
    ACHIEVEMENTS_EXTRA
  };

  return HUMOR;
});
