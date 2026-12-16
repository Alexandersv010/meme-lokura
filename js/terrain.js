/*
 * Meme lokura — relieve y forma orgánica del mapa (v0.6.0,
 * ampliado en el paquete v0.10.0: isla más grande con penínsulas,
 * quinta zona al este y rincones ocultos).
 *
 * Módulo puro (sin DOM ni Three.js): define la isla de contorno
 * irregular, las zonas como lóbulos redondeados, la altura del
 * terreno en metros para cualquier punto lógico (px de la v0.2.0),
 * los senderos curvos y las terrazas elevadas que solo se alcanzan
 * saltando. Lo usan app.js (render, colisión, minimapa) y las
 * pruebas con Node. Las posiciones lógicas de zonas y memes no
 * cambian: la isla y los lóbulos contienen todos los memes.
 */
(function (root, factory) {
  const data = typeof module !== 'undefined' && module.exports
    ? require('./data.js')
    : root.MemeLokuraData;
  const terrain = factory(data);
  if (typeof module !== 'undefined' && module.exports) module.exports = terrain;
  root.MemeLokuraTerrain = terrain;
})(typeof self !== 'undefined' ? self : this, function (DATA) {
  'use strict';

  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  // smoothstep con bordes en cualquier orden (edge0 > edge1 = inverso).
  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }
  // SDF de rectángulo redondeado centrado en el origen.
  function roundedRectSDF(x, y, halfW, halfH, radius) {
    const qx = Math.abs(x) - (halfW - radius);
    const qy = Math.abs(y) - (halfH - radius);
    const ax = Math.max(qx, 0);
    const ay = Math.max(qy, 0);
    return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - radius;
  }
  // Ondulación determinista del contorno según el ángulo: rompe la
  // simetría perfecta sin llegar a recortar memes (amplitud acotada).
  function wobble(x, y, a1, f1, p1, a2, f2, p2) {
    const angle = Math.atan2(y, x);
    return a1 * Math.sin(angle * f1 + p1) + a2 * Math.sin(angle * f2 + p2);
  }

  // ---------- Isla ----------
  // Mapa grande v0.10.0: meseta principal más ancha que la v0.6.0
  // (1720×1340 → 1900×1500 de semiejes) unida a cuatro penínsulas
  // orgánicas: este (quinta zona 🌙 Modo nocturno), noroeste (claro
  // oculto tras el bosque), suroeste (cueva tras la cascada),
  // noreste (mirador oculto en mesa alta) y sureste (playa). La unión de SDF mantiene un
  // solo contorno con acantilado al agua; las 4 zonas clásicas y
  // sus memes no se mueven ni un píxel.
  const ISLAND = { halfW: 1900, halfH: 1500, radius: 700, margin: 18 };
  const PENINSULAS = [
    { id: 'este', x: 2080, y: 120, halfW: 640, halfH: 780, radius: 540 },
    { id: 'noroeste', x: -1880, y: -1280, r: 640 },
    { id: 'suroeste', x: -1820, y: 1280, r: 620 },
    { id: 'sureste', x: 1750, y: 1280, r: 520 },
    { id: 'noreste', x: 1680, y: -1240, r: 560 }
  ];
  const WATER_Y = -2.6; // cota del agua decorativa (metros)

  function islandSDF(x, y) {
    let sdf = roundedRectSDF(x, y, ISLAND.halfW, ISLAND.halfH, ISLAND.radius) +
      wobble(x, y, 19, 3, 1.3, 11, 7, 0.4);
    PENINSULAS.forEach((pen, i) => {
      const dx = x - pen.x;
      const dy = y - pen.y;
      const shape = pen.r
        ? Math.hypot(dx, dy) - pen.r
        : roundedRectSDF(dx, dy, pen.halfW, pen.halfH, pen.radius);
      sdf = Math.min(sdf,
        shape + wobble(dx, dy, 15, 3, 0.9 + i * 1.7, 9, 6, 0.4 + i));
    });
    return sdf;
  }
  const insideIsland = (x, y, margin) =>
    islandSDF(x, y) <= -(margin === undefined ? ISLAND.margin : margin);

  // Empuja un punto hacia dentro si se sale del borde jugable
  // (descenso por el gradiente numérico del SDF).
  function clampToIsland(x, y, margin) {
    const m = margin === undefined ? ISLAND.margin : margin;
    let px = x; let py = y;
    for (let i = 0; i < 8; i += 1) {
      const d = islandSDF(px, py) + m;
      if (d <= 0) break;
      const e = 2;
      const gx = islandSDF(px + e, py) - islandSDF(px - e, py);
      const gy = islandSDF(px, py + e) - islandSDF(px, py - e);
      const len = Math.hypot(gx, gy) || 1;
      px -= gx / len * (d + 1);
      py -= gy / len * (d + 1);
    }
    return { x: px, y: py };
  }

  // ---------- Zonas como lóbulos orgánicos ----------
  // Cada zona lógica (rectángulo con memes) se envuelve en un lóbulo
  // redondeado más grande: contiene todos sus memes, deja pasillos
  // entre zonas y no se solapa con los demás lóbulos ni con el hub.
  const ZONE_LOBE = { halfW: 655, halfH: 495, radius: 330 };
  const ZONE_ELEVATION = { foro: 2.3, whatsapp: 1.25, parati: -1.5, directo: 3.1, nocturno: 1.9 };
  const HUB_ELEVATION = 0.85;

  function zoneCenter(zone) {
    return { x: zone.x + zone.w / 2, y: zone.y + zone.h / 2 };
  }
  function zoneSDF(zone, x, y) {
    const c = zoneCenter(zone);
    const dx = x - c.x;
    const dy = y - c.y;
    const phase = zone.seed % 7;
    // La quinta zona trae su propio lóbulo (más estrecho y alto);
    // las clásicas comparten el de siempre.
    const lobe = zone.lobe || ZONE_LOBE;
    return roundedRectSDF(dx, dy, lobe.halfW, lobe.halfH, lobe.radius) +
      wobble(dx, dy, 15, 3, phase, 9, 6, phase * 1.7);
  }
  const insideZone = (zone, x, y) => zoneSDF(zone, x, y) <= 0;
  function zoneAt(x, y) {
    return DATA.ZONES.find((zone) => insideZone(zone, x, y)) || null;
  }

  // ---------- Terrazas elevadas (solo con salto) ----------
  // Mesetas circulares en los pasillos junto a tres zonas, fuera del
  // rectángulo de memes: ningún meme normal exige saltar. El borde
  // es un acantilado de ~2,35 m con transición de 20 px (1 m): a pie
  // la colisión de escalón lo bloquea; con el salto (ápice ~2,56 m)
  // se aterriza arriba. Arriba espera un cofre de risas por temporada.
  const TERRACES = [
    { id: 'foro', zoneId: 'foro', x: -960, y: -215, r: 128, height: 2.35 },
    { id: 'whatsapp', zoneId: 'whatsapp', x: 960, y: -215, r: 128, height: 2.35 },
    { id: 'directo', zoneId: 'directo', x: 960, y: 215, r: 128, height: 2.35 }
  ];
  function terraceAt(x, y) {
    return TERRACES.find((t) => Math.hypot(x - t.x, y - t.y) <= t.r) || null;
  }

  // ---------- Senderos curvos hub → zonas ----------
  const PATHS = [
    [{ x: 0, y: 90 }, { x: -270, y: -30 }, { x: -560, y: -120 },
     { x: -820, y: -340 }, { x: -960, y: -570 }],
    [{ x: 0, y: 90 }, { x: 270, y: -30 }, { x: 560, y: -120 },
     { x: 820, y: -340 }, { x: 960, y: -570 }],
    [{ x: 0, y: 90 }, { x: -300, y: 190 }, { x: -620, y: 310 },
     { x: -960, y: 570 }],
    [{ x: 0, y: 90 }, { x: 300, y: 190 }, { x: 620, y: 310 },
     { x: 960, y: 570 }],
    // Sendero este a la quinta zona, por el pasillo entre WhatsApp
    // y Directo (sin tocar sus lóbulos ni las terrazas de 960,±215).
    [{ x: 0, y: 90 }, { x: 420, y: 70 }, { x: 900, y: 55 },
     { x: 1400, y: 80 }, { x: 1780, y: 105 }, { x: 2150, y: 120 }]
  ];
  // Pistas ambientales hacia los rincones ocultos: hierba pisada que
  // se pierde antes de llegar. NO salen en el minimapa ni llevan
  // baldosas: solo tiñen el terreno muy ligeramente.
  const HINT_PATHS = [
    [{ x: -1300, y: -980 }, { x: -1520, y: -1080 }, { x: -1700, y: -1200 }],
    [{ x: -1300, y: 980 }, { x: -1500, y: 1100 }, { x: -1660, y: 1220 }],
    [{ x: 1280, y: -980 }, { x: 1480, y: -1120 }, { x: 1600, y: -1220 }]
  ];
  // Muestreo Catmull-Rom de un sendero (para render y minimapa).
  function pathSamples(points, perSegment) {
    const out = [];
    const n = perSegment || 14;
    const at = (i) => points[clamp(i, 0, points.length - 1)];
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = at(i - 1); const p1 = at(i); const p2 = at(i + 1); const p3 = at(i + 2);
      for (let j = 0; j < n; j += 1) {
        const t = j / n; const t2 = t * t; const t3 = t2 * t;
        out.push({
          x: 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t +
            (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 +
            (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
          y: 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t +
            (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 +
            (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3)
        });
      }
    }
    out.push(points[points.length - 1]);
    return out;
  }
  const ALL_PATH_SAMPLES = PATHS.flatMap((p) => pathSamples(p, 16));
  const ALL_HINT_SAMPLES = HINT_PATHS.flatMap((p) => pathSamples(p, 12));
  function samplesDistance(samples, x, y) {
    let best = Infinity;
    for (const p of samples) {
      const d = Math.hypot(x - p.x, y - p.y);
      if (d < best) best = d;
    }
    return best;
  }
  const pathDistance = (x, y) => samplesDistance(ALL_PATH_SAMPLES, x, y);
  const hintPathDistance = (x, y) => samplesDistance(ALL_HINT_SAMPLES, x, y);

  // ---------- Altura del terreno (metros) ----------
  // Colinas suaves de fondo + meseta del hub + cota propia de cada
  // zona (Foro en colina, WhatsApp en bancal, Para Ti en hondonada,
  // Directo en terraza alta) con transiciones anchas y transitables,
  // terrazas de salto con borde abrupto y acantilado perimetral.
  function baseHeightAt(x, y) {
    let h = 0.45 * Math.sin(x * 0.0016 + 1.7) * Math.cos(y * 0.0019 - 0.6) +
      0.3 * Math.sin((x + y) * 0.0011 + 0.8) +
      0.18 * Math.sin(x * 0.0042 - y * 0.0031);
    // Meseta circular del hub (plaza llana).
    const hubDist = Math.hypot(x - DATA.HUB.x, y - DATA.HUB.y);
    h = lerp(h, HUB_ELEVATION, smoothstep(580, 300, hubDist));
    // Cota de cada zona con ondulación interior suave.
    DATA.ZONES.forEach((zone) => {
      const f = smoothstep(190, -70, zoneSDF(zone, x, y));
      if (f <= 0) return;
      const undulation = 0.32 * Math.sin(x * 0.0034 + zone.seed) *
        Math.cos(y * 0.0029 - zone.seed * 0.7) +
        0.16 * Math.sin((x - y) * 0.005 + zone.seed * 2);
      h = lerp(h, ZONE_ELEVATION[zone.id] + undulation, f);
    });
    return h;
  }
  // Cota de la base de cada terraza (sin la propia terraza).
  TERRACES.forEach((t) => { t.baseH = baseHeightAt(t.x, t.y); });
  // Rincones ocultos: claro y cueva se aplanan (suelo amable para
  // el cofre y la poza); el mirador es una mesa de salto como las
  // terrazas (borde abrupto, solo se aterriza saltando).
  const SECRET_FEATURES = (DATA.SECRETS || []).map((secret) =>
    Object.assign({}, secret, { baseH: baseHeightAt(secret.x, secret.y) }));
  const secretFeature = (id) =>
    SECRET_FEATURES.find((f) => f.id === id) || null;

  function heightAt(x, y) {
    let h = baseHeightAt(x, y);
    // Delantal llano alrededor de cada terraza: el pie queda a la
    // misma cota por todos lados (la terraza está en la ladera entre
    // el pasillo y la zona) y el salto alcanza igual desde cualquier
    // dirección. La transición es ancha y transitable a pie.
    TERRACES.forEach((t) => {
      const d = Math.hypot(x - t.x, y - t.y);
      if (d >= t.r + 200) return;
      h = lerp(h, t.baseH, smoothstep(t.r + 200, t.r + 45, d));
    });
    TERRACES.forEach((t) => {
      const d = Math.hypot(x - t.x, y - t.y);
      if (d >= t.r + 30) return;
      const f = smoothstep(t.r, t.r - 20, d);
      const dome = 0.12 * Math.max(0, 1 - (d / t.r) * (d / t.r));
      h = lerp(h, t.baseH + t.height + dome, f);
    });
    SECRET_FEATURES.forEach((secret) => {
      const d = Math.hypot(x - secret.x, y - secret.y);
      if (secret.mesaHeight) {
        // Delantal + mesa abrupta, igual que una terraza de salto.
        if (d < secret.r + 200) {
          h = lerp(h, secret.baseH, smoothstep(secret.r + 200, secret.r + 45, d));
        }
        if (d < secret.r + 30) {
          const f = smoothstep(secret.r, secret.r - 20, d);
          const dome = 0.12 * Math.max(0, 1 - (d / secret.r) * (d / secret.r));
          h = lerp(h, secret.baseH + secret.mesaHeight + dome, f);
        }
      } else if (d < secret.r + 160) {
        // Claro/cueva: explanada suave alrededor del cofre.
        h = lerp(h, secret.baseH, smoothstep(secret.r + 160, secret.r * 0.55, d));
      }
    });
    // Acantilado perimetral: empieza fuera del borde jugable.
    const sdf = islandSDF(x, y);
    if (sdf > -40) h -= smoothstep(-40, 260, sdf) * 11;
    return h;
  }

  // ¿Se puede pisar (x,y) viniendo con los pies a `feetH` metros?
  // A pie o en el aire, un escalón mayor de 0,42 m bloquea: así las
  // terrazas no se suben caminando pero sí aterrizando del salto.
  const MAX_STEP = 0.42;
  const canStepTo = (x, y, feetH) => heightAt(x, y) - feetH <= MAX_STEP;

  // Contorno de una forma SDF alrededor de un centro (valla, barrera
  // de zona, minimapa): radio por ángulo con bisección.
  function contourPoints(sdfFn, cx, cy, count, maxRadius) {
    const points = [];
    const limit = maxRadius || 2600;
    for (let i = 0; i < count; i += 1) {
      const angle = i / count * Math.PI * 2;
      const dx = Math.cos(angle); const dy = Math.sin(angle);
      let lo = 0; let hi = limit;
      for (let j = 0; j < 26; j += 1) {
        const mid = (lo + hi) / 2;
        if (sdfFn(cx + dx * mid, cy + dy * mid) <= 0) lo = mid;
        else hi = mid;
      }
      points.push({ x: cx + dx * lo, y: cy + dy * lo, angle });
    }
    return points;
  }

  return {
    ISLAND, PENINSULAS, WATER_Y, ZONE_LOBE, ZONE_ELEVATION, HUB_ELEVATION,
    TERRACES, PATHS, HINT_PATHS, SECRET_FEATURES, secretFeature, MAX_STEP,
    clamp, lerp, smoothstep, roundedRectSDF,
    islandSDF, insideIsland, clampToIsland,
    zoneCenter, zoneSDF, insideZone, zoneAt,
    terraceAt, pathSamples, pathDistance, hintPathDistance,
    baseHeightAt, heightAt, canStepTo, contourPoints
  };
});
