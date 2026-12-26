/**
 * wmt-client.js — Buscador e importador de rutas de Waymarked Trails para OtroMundo.
 *
 * Script clásico (sin módulos): se carga con <script src="wmt-client.js"></script> y se inicia solo
 * (busca #wmt-mount-point y usa window.map). Expone window.WmtClient = { open, close, clear, configure }.
 *
 * - Tarjeta de entrada en "Opciones de Ruta" + hoja inferior arrastrable sobre el mapa.
 * - Búsqueda por nombre y por zona visible, con filtros por tipo de red.
 * - Un toque en la ruta la previsualiza; la barra inferior fija permite cargarla (o elegir etapa).
 * - Caché de rutas, cancelación de peticiones y encadenado de tramos en una sola línea continua.
 * - Rutas con huecos en OSM: los tramos se unen con tolerancia (25 m) y se ordenan por cercanía; los huecos que quedan se
 *   dibujan en rojo discontinuo y al cargar se elige: cubrirlos con BRouter, cargar solo el tramo más largo o unir con rectas.
 * - La carga al planificador (importador de GPX) también vive aquí: sobrescribe con
 *   WmtClient.configure({ onLoadGpx(gpxString, meta) { … } }) si hay una función directa.
 */
(function () {
  'use strict';

  if (window.WmtClient) return;

  // ===================================================================
  // 0. Constantes
  // ===================================================================
  var WMT_MAX_RESULTS = 99;
  var PAGE_SIZE = 30;                       // filas que se pintan de cada vez
  var PREVIEW_SOURCE_ID = 'wmt-preview-source';
  var PREVIEW_LAYER_ID = 'wmt-preview-layer';
  var PREVIEW_CASING_ID = 'wmt-preview-casing';
  var GAPS_SOURCE_ID = 'wmt-gaps-source';
  var GAPS_LAYER_ID = 'wmt-gaps-layer';
  var LS_KEY = 'wmt-last';
  var MERC = 20037508.34;

  var WMT_TYPES = [
    { id: 'hiking', label: 'Senderismo' },
    { id: 'cycling', label: 'Ciclismo' },
    { id: 'mtb', label: 'MTB' }
  ];
  var NETS = { L: 'Local', R: 'Regional', N: 'Nacional', I: 'Internacional' };

  // ===================================================================
  // 1. Utilidades
  // ===================================================================
  function esc(str) {
    return String(str == null ? '' : str).replace(/[<>&'"]/g, function (c) {
      return { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&#39;', '"': '&quot;' }[c];
    });
  }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function km(m) { return (m / 1000).toFixed(1).replace('.', ',') + ' km'; }
  function netOf(group) {
    if (!group) return null;
    var c = String(group).trim().charAt(0).toUpperCase();
    return NETS[c] ? c : null;
  }
  function lsGet() { try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (_) { return {}; } }
  function lsSet(o) { try { localStorage.setItem(LS_KEY, JSON.stringify(o)); } catch (_) { /* sin almacenamiento */ } }

  // ===================================================================
  // 2. Coordenadas (WGS84 <-> Web Mercator EPSG:3857)
  // ===================================================================
  function lonLatToMercator(lon, lat) {
    var x = (lon * MERC) / 180;
    var y = Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / (Math.PI / 180);
    return [x, (y * MERC) / 180];
  }
  function mercatorToLonLat(x, y) {
    var lon = (x / MERC) * 180;
    var lat = (y / MERC) * 180;
    lat = (180 / Math.PI) * (2 * Math.atan(Math.exp((lat * Math.PI) / 180)) - Math.PI / 2);
    return [Number(lon.toFixed(6)), Number(lat.toFixed(6))];
  }

  // ===================================================================
  // 3. Geometría: extraer tramos, encadenarlos y construir el GPX
  // ===================================================================
  function extractWays(node, out) {
    out = out || [];
    if (!node) return out;
    if (Array.isArray(node)) { node.forEach(function (n) { extractWays(n, out); }); return out; }
    if (node.geometry && node.geometry.type === 'LineString' && Array.isArray(node.geometry.coordinates)) {
      out.push(node.geometry.coordinates.map(function (p) { return mercatorToLonLat(p[0], p[1]); }));
    }
    if (node.ways) extractWays(node.ways, out);
    if (node.main) extractWays(node.main, out);
    return out;
  }

  // Une los tramos por sus extremos, en cualquier orden y orientación. Los tramos de OSM comparten
  // exactamente el mismo nodo en las uniones, así que basta comparar las coordenadas.
  function chainSegments(ways) {
    ways = ways.filter(function (w) { return w && w.length > 1; });
    if (!ways.length) return [];
    var key = function (p) { return p[0] + ',' + p[1]; };
    var ends = new Map();                           // clave de extremo -> índices de tramos
    var add = function (k, i) { var a = ends.get(k); if (a) a.push(i); else ends.set(k, [i]); };
    ways.forEach(function (w, i) { add(key(w[0]), i); add(key(w[w.length - 1]), i); });
    var used = new Array(ways.length).fill(false);
    var findNext = function (k) {
      var a = ends.get(k);
      if (!a) return -1;
      for (var j = 0; j < a.length; j++) if (!used[a[j]]) return a[j];
      return -1;
    };
    var lines = [];
    for (var s = 0; s < ways.length; s++) {
      if (used[s]) continue;
      used[s] = true;
      var line = ways[s].slice();
      var guard = 0;
      for (;;) {                                    // alargar por el final
        var i = findNext(key(line[line.length - 1]));
        if (i < 0 || guard++ > ways.length) break;
        used[i] = true;
        var w = ways[i];
        if (key(w[0]) === key(line[line.length - 1])) line.push.apply(line, w.slice(1));
        else line.push.apply(line, w.slice(0, -1).reverse());
      }
      guard = 0;
      for (;;) {                                    // alargar por el principio
        var i2 = findNext(key(line[0]));
        if (i2 < 0 || guard++ > ways.length) break;
        used[i2] = true;
        var w2 = ways[i2];
        var head = key(w2[w2.length - 1]) === key(line[0]) ? w2.slice(0, -1) : w2.slice(1).reverse();
        line = head.concat(line);
      }
      lines.push(line);
    }
    lines.sort(function (a, b) { return b.length - a.length; });
    return lines;
  }

  // Une las cadenas que quedan con tolerancia y las ordena geográficamente. En OSM hay relaciones con huecos (un tramo que no
  // llega a tocar al siguiente), tramos sin ordenar o variantes: encadenar solo por nodos idénticos las deja en varias líneas
  // y al cargarlas el importador las unía con rectas. Aquí:
  //   - extremos a <= JOIN_TOL_M se funden en una sola línea (sin salto);
  //   - el resto se ordena con «el extremo más cercano», orientando cada cadena para que el salto sea el menor posible;
  //   - cada salto que queda se devuelve en 'gaps' ({ from, to, m }) para avisar, dibujarlo y decidir cómo cubrirlo.
  var JOIN_TOL_M = 25;
  function orderChains(chains) {
    var lines = chains.filter(function (l) { return l && l.length > 1; }).map(function (l) { return l.slice(); });
    var end = function (l) { return l[l.length - 1]; };
    for (var guard = 0; guard < 5000 && lines.length > 1; guard++) {       // 1) fundir extremos a <= JOIN_TOL_M
      var best = null;
      for (var i = 0; i < lines.length; i++) for (var j = 0; j < lines.length; j++) {
        if (i === j) continue;
        // "i" se queda como está y "j" se le añade por el final (invertida o no)
        var d1 = hav(end(lines[i]), lines[j][0]), d2 = hav(end(lines[i]), end(lines[j]));
        if (d1 <= JOIN_TOL_M && (!best || d1 < best.d)) best = { i: i, j: j, rev: false, d: d1 };
        if (d2 <= JOIN_TOL_M && (!best || d2 < best.d)) best = { i: i, j: j, rev: true, d: d2 };
      }
      if (!best) break;
      var a2 = lines[best.i], b2 = best.rev ? lines[best.j].slice().reverse() : lines[best.j];
      var merged = a2.concat(best.d < 1 ? b2.slice(1) : b2);
      lines = lines.filter(function (_, k) { return k !== best.i && k !== best.j; });
      lines.push(merged);
    }
    return finalizeOrder(lines);                                         // 2) ordenar y listar los saltos que quedan
  }
  // Ordena las líneas ya unidas siguiendo el extremo más cercano a partir de la primera y recalcula los saltos.
  function finalizeOrder(lines) {
    if (lines.length <= 1) return { lines: lines, gaps: [] };
    var rest = lines.slice(), start = 0;
    rest.forEach(function (l, i) { if (l.length > rest[start].length) start = i; });
    var chain = [rest.splice(start, 1)[0]], gaps = [];
    var end = function (l) { return l[l.length - 1]; };
    while (rest.length) {
      var b = null, a = chain[chain.length - 1], h = chain[0];
      rest.forEach(function (c, i) {
        [[true, false, hav(end(a), c[0])], [true, true, hav(end(a), end(c))], [false, false, hav(h[0], end(c))], [false, true, hav(h[0], c[0])]].forEach(function (o) {
          if (!b || o[2] < b.d) b = { i: i, tail: o[0], rev: o[1], d: o[2] };
        });
      });
      var c2 = rest.splice(b.i, 1)[0];
      var sg = b.rev ? c2.slice().reverse() : c2;
      if (b.tail) chain.push(sg); else chain.unshift(sg);
    }
    for (var k = 0; k < chain.length - 1; k++) gaps.push({ from: end(chain[k]), to: chain[k + 1][0], m: hav(end(chain[k]), chain[k + 1][0]) });
    return { lines: chain, gaps: gaps };
  }

  function buildGpx(name, type, lines) {
    var segs = lines.map(function (line) {
      return '<trkseg>\n' + line.map(function (p) { return '  <trkpt lat="' + p[1] + '" lon="' + p[0] + '">' + (p.length > 2 && isFinite(p[2]) ? '<ele>' + (Math.round(p[2] * 10) / 10) + '</ele>' : '') + '</trkpt>'; }).join('\n') + '\n</trkseg>';
    }).join('\n');
    return '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<gpx version="1.1" creator="OtroMundo (Waymarked Trails)" xmlns="http://www.topografix.com/GPX/1/1">\n' +
      '  <trk>\n    <name>' + esc(name) + '</name>\n    <type>' + esc(type) + '</type>\n    ' + segs + '\n  </trk>\n</gpx>';
  }

  // ===================================================================
  // 4. API de Waymarked Trails (con caché y cancelación)
  // ===================================================================
  var inflight = {};                                // canal -> AbortController
  var routeCache = new Map();                       // "tipo:id" -> datos de la ruta
  var listCache = new Map();                        // URL -> { t, routes }
  var LIST_TTL = 10 * 60 * 1000;

  function getJson(url, channel) {
    if (channel && inflight[channel]) { try { inflight[channel].abort(); } catch (_) { /* ya terminada */ } }
    var ctrl = new AbortController();
    if (channel) inflight[channel] = ctrl;
    return fetch(url, { signal: ctrl.signal }).then(function (res) {
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  function parseList(data, type) {
    var seen = new Set(), routes = [];
    var base = 'https://' + type + '.waymarkedtrails.org/api/v1/';
    (data.results || []).forEach(function (r) {
      if (seen.has(r.id)) return;
      seen.add(r.id);
      routes.push({
        id: r.id, type: type,
        ref: r.ref || null,
        name: r.name || r.ref || ('Ruta ' + r.id),
        group: r.group || null,
        net: netOf(r.group),
        from: r.itinerary && r.itinerary[0] || null,
        to: r.itinerary && r.itinerary[1] || null,
        symbolUrl: r.symbol_id ? base + 'symbols/id/' + r.symbol_id : null
      });
    });
    routes.sort(function (a, b) { return a.name.localeCompare(b.name, 'es'); });
    return routes;
  }

  function cachedList(url, type, channel) {
    var hit = listCache.get(url);
    if (hit && Date.now() - hit.t < LIST_TTL) return Promise.resolve(hit.routes);
    return getJson(url, channel).then(function (data) {
      var routes = parseList(data, type);
      listCache.set(url, { t: Date.now(), routes: routes });
      return routes;
    });
  }

  function searchByText(query, type, limit) {
    var n = clamp(limit || 50, 1, WMT_MAX_RESULTS);
    return cachedList('https://' + type + '.waymarkedtrails.org/api/v1/list/search?query=' + encodeURIComponent(query) + '&limit=' + n, type, 'list');
  }

  function searchByBounds(b, type, limit) {          // b = [oeste, sur, este, norte]
    var min = lonLatToMercator(b[0], b[1]), max = lonLatToMercator(b[2], b[3]);
    var n = clamp(limit || WMT_MAX_RESULTS, 1, WMT_MAX_RESULTS);
    var bbox = [min[0], min[1], max[0], max[1]].map(function (v) { return Math.round(v); }).join(',');
    return cachedList('https://' + type + '.waymarkedtrails.org/api/v1/list/by_area?bbox=' + bbox + '&limit=' + n, type, 'list');
  }

  function fetchRoute(id, type) {
    var ck = type + ':' + id;
    if (routeCache.has(ck)) return Promise.resolve(routeCache.get(ck));
    var url = 'https://' + type + '.waymarkedtrails.org/api/v1/details/relation/' + id;
    return getJson(url, 'detail').then(function (d) {
      var route = d.route || {};
      var ordered = orderChains(chainSegments(extractWays(route.main || [])));
      var lines = ordered.lines, gaps = ordered.gaps;
      var name = [d.ref, d.name].filter(Boolean).join(' · ') || ('Ruta ' + id);
      var geojson = {
        type: 'Feature',
        properties: { id: d.id, name: name, ref: d.ref || '', length: route.length || 0 },
        geometry: lines.length === 1
          ? { type: 'LineString', coordinates: lines[0] }
          : { type: 'MultiLineString', coordinates: lines }
      };
      var bbox = null;
      if (Array.isArray(d.bbox) && d.bbox.length === 4) {
        var sw = mercatorToLonLat(d.bbox[0], d.bbox[1]), ne = mercatorToLonLat(d.bbox[2], d.bbox[3]);
        bbox = [sw[0], sw[1], ne[0], ne[1]];
      }
      var data = {
        id: d.id, name: name, ref: d.ref || '', type: type,
        lengthM: route.length || 0,
        group: d.group || '',
        operator: d.operator || (d.tags && d.tags.operator) || '',
        linear: d.linear || route.linear || '',
        symbolDescription: d.symbol_description || '',
        itinerary: Array.isArray(d.itinerary) ? d.itinerary : [],
        url: d.url || (d.tags && d.tags.website) || '',
        tags: d.tags || {},
        subroutes: d.subroutes || {},
        lines: lines, gaps: gaps, bbox: bbox, geojson: geojson,
        gpx: buildGpx(name, type, lines)
      };
      routeCache.set(ck, data);
      if (routeCache.size > 40) routeCache.delete(routeCache.keys().next().value);   // máximo 40 rutas en memoria
      return data;
    });
  }

  // ===================================================================
  // 5. Capa de previsualización en MapLibre
  // ===================================================================
  var previewData = null;                           // para volver a pintarla si cambia el estilo del mapa
  var ignoreMoveUntil = 0;                          // los movimientos del propio fitBounds no cuentan

  function drawPreview(map) {
    if (!map || !previewData || !previewData.geojson) return;
    try {
      if (map.getSource(PREVIEW_SOURCE_ID)) {
        map.getSource(PREVIEW_SOURCE_ID).setData(previewData.geojson);
      } else {
        map.addSource(PREVIEW_SOURCE_ID, { type: 'geojson', data: previewData.geojson });
        map.addLayer({ id: PREVIEW_CASING_ID, type: 'line', source: PREVIEW_SOURCE_ID,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#000000', 'line-width': 7, 'line-opacity': 0.5 } });
        map.addLayer({ id: PREVIEW_LAYER_ID, type: 'line', source: PREVIEW_SOURCE_ID,
          layout: { 'line-join': 'round', 'line-cap': 'round' },
          paint: { 'line-color': '#ffab00', 'line-width': 4, 'line-opacity': 0.95 } });
      }
      // Saltos sin trazado (huecos de la relación en OSM): línea roja discontinua
      var gj = { type: 'FeatureCollection', features: (previewData.gaps || []).map(function (g) {
        return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [g.from, g.to] } };
      }) };
      if (map.getSource(GAPS_SOURCE_ID)) map.getSource(GAPS_SOURCE_ID).setData(gj);
      else {
        map.addSource(GAPS_SOURCE_ID, { type: 'geojson', data: gj });
        map.addLayer({ id: GAPS_LAYER_ID, type: 'line', source: GAPS_SOURCE_ID,
          layout: { 'line-cap': 'butt' },
          paint: { 'line-color': '#ff3b30', 'line-width': 3, 'line-dasharray': [1.5, 1.5], 'line-opacity': 0.95 } });
      }
    } catch (e) { console.warn('WMT: no se pudo dibujar la vista previa', e); }
  }

  function showPreview(map, data, bottomPx) {
    if (!map || !data || !data.geojson) return;
    previewData = data;
    drawPreview(map);
    if (data.bbox) {
      ignoreMoveUntil = Date.now() + 1500;
      map.fitBounds([[data.bbox[0], data.bbox[1]], [data.bbox[2], data.bbox[3]]],
        { padding: { top: 70, right: 36, left: 36, bottom: Math.max(48, bottomPx + 24) }, maxZoom: 15 });
    }
  }

  function clearPreview(map) {
    previewData = null;
    if (!map) return;
    try {
      if (map.getLayer(GAPS_LAYER_ID)) map.removeLayer(GAPS_LAYER_ID);
      if (map.getSource(GAPS_SOURCE_ID)) map.removeSource(GAPS_SOURCE_ID);
      if (map.getLayer(PREVIEW_LAYER_ID)) map.removeLayer(PREVIEW_LAYER_ID);
      if (map.getLayer(PREVIEW_CASING_ID)) map.removeLayer(PREVIEW_CASING_ID);
      if (map.getSource(PREVIEW_SOURCE_ID)) map.removeSource(PREVIEW_SOURCE_ID);
    } catch (_) { /* el estilo aún no está cargado */ }
  }

  // ===================================================================
  // 6. Carga al planificador
  // ===================================================================
  // Por defecto se simula la subida de un archivo en #import-gpx-input forzando "Track Original".
  // Si track-importer.js tiene una función directa, se sustituye con WmtClient.configure({ onLoadGpx }).
  function defaultLoadGpx(gpxString, meta) {
    // track-importer.js reconoce window.__WMT_RAW_TRACE__ y entonces carga siempre el track original editable
    window.__WMT_RAW_TRACE__ = true;
    var file = new File([gpxString], meta.name.replace(/[\\/:*?"<>|]+/g, ' ') + '.gpx', { type: 'application/gpx+xml' });
    var input = document.getElementById('import-gpx-input');
    if (input) {
      var dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    setTimeout(function () { window.__WMT_RAW_TRACE__ = false; }, 1500);
  }

  var cfg = { onLoadGpx: defaultLoadGpx, elevations: true, elevationFn: null };

  // ===================================================================
  // 6b. Altitudes: las rutas de Waymarked Trails no traen elevación y el importador pone 0.
  // Se leen del mismo DEM que usan tus capas de relieve y curvas (Mapterhorn, Terrarium, teselas de 512 px):
  // se muestrean ~800 puntos repartidos por la ruta, se interpolan bilinealmente dentro de la tesela y el resto
  // se interpola a lo largo de la ruta. Si falla, la ruta se carga igualmente sin altitudes.
  // Se puede sustituir con WmtClient.configure({ elevationFn: function (coords) { return Promise.resolve([metros…]); } }).
  // ===================================================================
  var ELEV_BUDGET = 800;
  var DEM_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
  var DEM_TILE = 512, DEM_MAXTILES = 36;
  var demCache = new Map();                          // "z/x/y" -> Promise<ImageData>

  function hav(a, b) {
    var R = 6371000, r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  function tileXY(lon, lat, z) {                     // coordenadas de tesela fraccionarias
    var n = Math.pow(2, z), sin = Math.sin(lat * Math.PI / 180);
    return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n];
  }
  function loadDemTile(z, x, y) {
    var key = z + '/' + x + '/' + y;
    if (demCache.has(key)) return demCache.get(key);
    var p = fetch(DEM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y)).then(function (r) {
      if (!r.ok) throw new Error('DEM HTTP ' + r.status);
      return r.blob();
    }).then(function (blob) {
      return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    }).then(function (bmp) {
      var cv = document.createElement('canvas');
      cv.width = bmp.width; cv.height = bmp.height;
      var cx = cv.getContext('2d', { willReadFrequently: true });
      cx.drawImage(bmp, 0, 0);
      return cx.getImageData(0, 0, bmp.width, bmp.height);
    });
    p.catch(function () { demCache.delete(key); });
    demCache.set(key, p);
    if (demCache.size > 48) demCache.delete(demCache.keys().next().value);
    return p;
  }
  function terrarium(img, px, py) {                  // altitud en metros en el píxel (px, py) de la tesela
    var w = img.width, h = img.height;
    px = Math.min(w - 1, Math.max(0, px)); py = Math.min(h - 1, Math.max(0, py));
    var o = (py * w + px) * 4, d = img.data;
    return d[o] * 256 + d[o + 1] + d[o + 2] / 256 - 32768;
  }
  function sampleDem(img, fx, fy) {                  // fx, fy: fracción dentro de la tesela (0..1), bilineal
    var px = fx * img.width - 0.5, py = fy * img.height - 0.5;
    var x0 = Math.floor(px), y0 = Math.floor(py), tx = px - x0, ty = py - y0;
    var a = terrarium(img, x0, y0), b = terrarium(img, x0 + 1, y0), c = terrarium(img, x0, y0 + 1), d = terrarium(img, x0 + 1, y0 + 1);
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  }
  function demElevations(coords) {
    var z = 12;
    var count = function (zz) {
      var set = {};
      coords.forEach(function (c) { var t = tileXY(c[0], c[1], zz); set[Math.floor(t[0]) + '/' + Math.floor(t[1])] = 1; });
      return Object.keys(set).length;
    };
    while (z > 8 && count(z) > DEM_MAXTILES) z--;    // rutas muy largas: menos detalle, menos teselas
    var tiles = {};
    coords.forEach(function (c) {
      var t = tileXY(c[0], c[1], z), tx = Math.floor(t[0]), ty = Math.floor(t[1]);
      tiles[tx + '/' + ty] = [tx, ty];
    });
    var list = Object.keys(tiles).map(function (k) { return tiles[k]; }), imgs = {}, next = 0;
    function worker() {
      if (next >= list.length) return Promise.resolve();
      var t = list[next++];
      return loadDemTile(z, t[0], t[1]).then(function (img) { imgs[t[0] + '/' + t[1]] = img; return worker(); });
    }
    return Promise.all([worker(), worker(), worker(), worker()]).then(function () {
      return coords.map(function (c) {
        var t = tileXY(c[0], c[1], z), tx = Math.floor(t[0]), ty = Math.floor(t[1]);
        return sampleDem(imgs[tx + '/' + ty], t[0] - tx, t[1] - ty);
      });
    });
  }

  function elevateLines(lines) {
    var plans = [], totalLen = 0;
    lines.forEach(function (line) {
      var cum = [0];
      for (var i = 1; i < line.length; i++) cum.push(cum[i - 1] + hav(line[i - 1], line[i]));
      plans.push({ line: line, cum: cum, len: cum[cum.length - 1] });
      totalLen += cum[cum.length - 1];
    });
    var samples = [];                                // { plan, idx } puntos que se consultan
    plans.forEach(function (pl) {
      var n = Math.max(2, Math.round(ELEV_BUDGET * (totalLen ? pl.len / totalLen : 1)));
      var idxs = [0], target = 0, step = pl.len / (n - 1) || 1;
      for (var i = 1; i < pl.line.length - 1; i++) if (pl.cum[i] >= target + step) { idxs.push(i); target = pl.cum[i]; }
      if (pl.line.length > 1) idxs.push(pl.line.length - 1);
      pl.idxs = idxs;
      idxs.forEach(function (ix) { samples.push(pl.line[ix]); });
    });
    var fn = typeof cfg.elevationFn === 'function' ? cfg.elevationFn : demElevations;
    return fn(samples).then(function (elev) {
      if (!Array.isArray(elev) || elev.length !== samples.length) throw new Error('altitudes incompletas');
      var p = 0;
      return plans.map(function (pl) {
        var known = pl.idxs.map(function (ix) { return { d: pl.cum[ix], e: Number(elev[p++]) }; });
        var k = 0;
        return pl.line.map(function (pt, i) {
          while (k < known.length - 2 && known[k + 1].d < pl.cum[i]) k++;
          var a = known[k], b = known[Math.min(k + 1, known.length - 1)];
          var t = b.d > a.d ? Math.min(1, Math.max(0, (pl.cum[i] - a.d) / (b.d - a.d))) : 0;
          var e = a.e + (b.e - a.e) * t;
          return [pt[0], pt[1], isFinite(e) ? e : 0];
        });
      });
    });
  }

  // Devuelve (promesa) el GPX a cargar: con altitudes si se pudieron calcular, y si no el GPX plano.
  // 'variant' distingue las formas de cargar una ruta con huecos ('', 'fill', 'longest'); 'lines' son las líneas a cargar.
  function ensureElevations(data, lines, variant) {
    lines = lines || data.lines;
    var ck = 'gpxEle' + (variant || ''), plain = buildGpx(data.name, data.type, lines);
    if (data[ck]) return Promise.resolve(data[ck]);
    if (!cfg.elevations || !lines || !lines.length) return Promise.resolve(plain);
    return elevateLines(lines).then(function (el) {
      data[ck] = buildGpx(data.name, data.type, el);
      return data[ck];
    }).catch(function (err) {
      console.warn('WMT: no se pudieron calcular las altitudes', err);
      return plain;
    });
  }

  // Perfil de BRouter para cubrir huecos: por defecto el que corresponde al tipo de ruta de Waymarked Trails
  // (senderismo → montaña estándar, ciclismo → trekking, MTB → mtb); se puede cambiar y se recuerda por tipo.
  var GAP_DEFAULTS = { hiking: 'hiking-mountain', cycling: 'trekking', mtb: 'mtb' };
  var GAP_LS = 'wmt-gap-profile';
  function gapProfiles() {
    var P = window.OTROMUNDO_PROFILES, g = [];
    if (P && typeof P.groupsFor === 'function') {
      P.groupsFor('brouter').forEach(function (grp) {
        if (/coche|manual/i.test(grp.label)) return;                // a pie y en bici: nada de coche ni punto a punto
        g.push({ label: grp.label, options: grp.options.map(function (o) { return { value: o.value, label: o.label }; }) });
      });
    }
    if (!g.length) g = [{ label: 'Perfiles', options: [{ value: 'hiking-mountain', label: 'Senderismo' }, { value: 'trekking', label: 'Trekking' }, { value: 'mtb', label: 'MTB' }, { value: 'fastbike', label: 'Carretera' }] }];
    return g;
  }
  function savedGapProfile(type) { try { return (JSON.parse(localStorage.getItem(GAP_LS) || '{}') || {})[type] || null; } catch (_) { return null; } }
  function saveGapProfile(type, v) { try { var o = JSON.parse(localStorage.getItem(GAP_LS) || '{}') || {}; o[type] = v; localStorage.setItem(GAP_LS, JSON.stringify(o)); } catch (_) { /* sin almacenamiento */ } }
  function defaultGapProfile(type) {
    var all = []; gapProfiles().forEach(function (g) { g.options.forEach(function (o) { all.push(o.value); }); });
    var sv = savedGapProfile(type);
    if (sv && all.indexOf(sv) > -1) return sv;
    var d = GAP_DEFAULTS[type] || 'trekking';
    return all.indexOf(d) > -1 ? d : all[0];
  }

  // Une todas las líneas en una sola. Cada hueco se cubre con una ruta de BRouter (perfil actual del planificador) y, si falla,
  // con una recta. Devuelve { line, filled, straight }.
  function fillGaps(data, onProgress, profile) {
    var planner = window.RoutePlanner, lines = data.lines, gaps = data.gaps || [];
    var out = lines[0].slice(), filled = 0, straight = 0, chain = Promise.resolve();
    lines.slice(1).forEach(function (next, i) {
      chain = chain.then(function () {
        var g = gaps[i];
        if (onProgress) onProgress(i + 1, gaps.length);
        var canRoute = planner && typeof planner.brouterUrl === 'function' && typeof planner.fetchBRouterJson === 'function' && g;
        if (!canRoute) { straight++; out = out.concat(next); return; }
        var url = planner.brouterUrl(g.from[0] + ',' + g.from[1] + '|' + g.to[0] + ',' + g.to[1], profile || defaultGapProfile(data.type), 0, { turns: false });
        return planner.fetchBRouterJson(url).then(function (json) {
          var f = json && json.features && json.features[0];
          var cs = f && f.geometry && f.geometry.coordinates;
          if (!Array.isArray(cs) || cs.length < 2) throw new Error('sin geometría');
          out = out.concat(cs.map(function (c) { return [c[0], c[1]]; }), next);
          filled++;
        }).catch(function () { straight++; out = out.concat(next); });
      });
    });
    return chain.then(function () { return { line: out, filled: filled, straight: straight }; });
  }

  // ===================================================================
  // 7. Estilos
  // ===================================================================
  function injectStyles() {
    if (document.getElementById('wmt-panel-styles')) return;
    var st = document.createElement('style');
    st.id = 'wmt-panel-styles';
    st.textContent = [
      ':root{--wmt-sh:46vh}',
      '.wmt-entry-card{width:100%;display:flex;align-items:center;gap:12px;padding:12px 14px;background:rgba(0,229,255,.08);border:1px solid rgba(0,229,255,.35);border-radius:12px;color:#e8f7fa;text-align:left;cursor:pointer;font-family:sans-serif;box-sizing:border-box}',
      '.wmt-entry-card:active{background:rgba(0,229,255,.16)}',
      '.wmt-card-icon{width:20px;height:20px;flex-shrink:0;color:#00e5ff}',
      '.wmt-card-titles{flex:1;min-width:0}',
      '.wmt-card-title{font-size:.9rem;font-weight:700;color:#00e5ff;line-height:1.25}',
      '.wmt-card-subtitle{font-size:.75rem;color:#aaa;margin-top:2px}',
      '.wmt-entry-arrow{color:#00e5ff;font-size:1.1rem;font-weight:700}',

      '.wmt-sheet{position:fixed;left:0;right:0;bottom:0;height:var(--wmt-sh);z-index:9500;background:rgba(18,18,20,.97);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);border-top:1px solid rgba(0,229,255,.45);border-radius:18px 18px 0 0;box-shadow:0 -8px 28px rgba(0,0,0,.55);display:flex;flex-direction:column;font-family:sans-serif;color:#e8f7fa;transform:translateY(105%);transition:transform .25s ease,height .2s ease;box-sizing:border-box;padding-bottom:env(safe-area-inset-bottom)}',
      '.wmt-sheet.open{transform:translateY(0)}',
      '.wmt-sheet.dragging{transition:none}',
      '.wmt-sheet.collapsed{height:calc(62px + env(safe-area-inset-bottom))}',
      '.wmt-grab{display:flex;flex-direction:column;align-items:stretch;flex-shrink:0;touch-action:none;cursor:grab}',
      '.wmt-grab-pill{width:38px;height:4px;border-radius:2px;background:rgba(255,255,255,.28);margin:7px auto 0}',
      '.wmt-sheet-head{display:flex;align-items:center;justify-content:space-between;padding:6px 14px 8px;gap:8px;border-bottom:1px solid rgba(0,229,255,.16)}',
      '.wmt-sheet-title-wrap{display:flex;align-items:center;gap:8px;flex:1;min-width:0}',
      '.wmt-sheet-title{font-size:15px;font-weight:700;color:#00e5ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.wmt-sheet-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}',
      '.wmt-icon-btn{width:32px;height:32px;border-radius:8px;border:1px solid rgba(0,229,255,.3);background:rgba(0,229,255,.1);color:#cfe;font-size:14px;cursor:pointer;display:flex;align-items:center;justify-content:center}',
      '.wmt-clear-btn{padding:5px 9px;border-radius:8px;border:1px solid rgba(248,113,113,.45);background:rgba(239,68,68,.15);color:#fca5a5;font-size:11.5px;font-weight:600;cursor:pointer;white-space:nowrap;display:none}',
      '.wmt-clear-btn.visible{display:inline-flex}',
      '.wmt-body{padding:10px 14px 8px;display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden}',
      '.wmt-sheet.collapsed .wmt-body{display:none}',
      '.wmt-chips{display:flex;gap:8px;margin-bottom:8px;flex-shrink:0}',
      '.wmt-chip{flex:1;padding:6px 8px;font-size:12.5px;font-weight:500;border-radius:999px;border:1px solid rgba(0,229,255,.3);background:rgba(255,255,255,.04);color:#cbd5e1;cursor:pointer;white-space:nowrap}',
      '.wmt-chip.active{background:#00e5ff;border-color:#00e5ff;color:#06222a;font-weight:700}',
      '.wmt-filters{display:flex;gap:6px;margin:0 0 6px;overflow-x:auto;flex-shrink:0;-webkit-overflow-scrolling:touch;scrollbar-width:none}',
      '.wmt-filters::-webkit-scrollbar{display:none}',
      '.wmt-filters:empty{display:none}',
      '.wmt-filters .wmt-chip{flex:0 0 auto;font-size:11.5px;padding:4px 10px}',
      '.wmt-search-row{display:flex;gap:6px;margin-bottom:6px;flex-shrink:0}',
      '.wmt-input-wrap{position:relative;flex:1;min-width:0}',
      '.wmt-input{width:100%;box-sizing:border-box;padding:8px 30px 8px 10px;border-radius:10px;border:1px solid rgba(0,229,255,.3);background:rgba(0,0,0,.45);color:#f1f5f9;font-size:16px}',
      '.wmt-input-x{position:absolute;right:4px;top:50%;transform:translateY(-50%);width:26px;height:26px;border:none;background:transparent;color:#9aa;font-size:15px;cursor:pointer;display:none}',
      '.wmt-input-wrap.has-text .wmt-input-x{display:block}',
      '.wmt-btn{padding:7px 12px;border-radius:10px;border:1px solid rgba(0,229,255,.45);background:rgba(0,229,255,.14);color:#00e5ff;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap}',
      '.wmt-btn-primary{background:#00e5ff;border-color:#00e5ff;color:#06222a;font-weight:700}',
      '.wmt-btn:disabled{opacity:.45}',
      '.wmt-status{font-size:11.5px;color:#9aa;margin:2px 0 6px;flex-shrink:0;min-height:1.2em}',
      '.wmt-results{display:flex;flex-direction:column;gap:6px;overflow-y:auto;-webkit-overflow-scrolling:touch;flex:1;min-height:0;padding-right:2px}',
      '.wmt-item{background:rgba(255,255,255,.04);border:1px solid rgba(0,229,255,.18);border-radius:10px;padding:9px 10px;cursor:pointer}',
      '.wmt-item.selected{border-color:#ffab00;background:rgba(255,171,0,.08)}',
      '.wmt-item-top{display:flex;align-items:center;gap:9px}',
      '.wmt-symbol{width:28px;height:20px;object-fit:contain;flex-shrink:0;background:rgba(255,255,255,.08);border-radius:4px}',
      '.wmt-symbol-ph{width:28px;height:20px;flex-shrink:0}',
      '.wmt-item-info{flex:1;min-width:0}',
      '.wmt-item-name{font-size:13.5px;font-weight:600;color:#f1f5f9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.wmt-item-meta{font-size:11.5px;color:#9aa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.wmt-net{font-size:10px;font-weight:700;color:#00e5ff;border:1px solid rgba(0,229,255,.4);border-radius:6px;padding:1px 5px;flex-shrink:0}',
      '.wmt-details-box{margin-top:8px;padding:8px 10px;border-radius:8px;background:rgba(0,0,0,.3);border:1px solid rgba(0,229,255,.2);font-size:11.5px;color:#cbd5e1;display:flex;flex-direction:column;gap:4px;cursor:default}',
      '.wmt-detail-row{display:flex;gap:6px;line-height:1.35}',
      '.wmt-detail-key{color:#00e5ff;font-weight:600;flex-shrink:0}',
      '.wmt-detail-link{color:#38bdf8;text-decoration:underline;word-break:break-all}',
      '.wmt-more{margin:2px 0 4px;align-self:stretch}',
      '.wmt-skel{height:46px;border-radius:10px;background:linear-gradient(90deg,rgba(255,255,255,.04),rgba(255,255,255,.1),rgba(255,255,255,.04));background-size:200% 100%;animation:wmt-sk 1.1s linear infinite}',
      '@keyframes wmt-sk{0%{background-position:200% 0}100%{background-position:-200% 0}}',
      '.wmt-empty{padding:18px 8px;text-align:center;color:#9aa;font-size:.85rem;line-height:1.5}',
      '.wmt-action{flex-shrink:0;margin-top:6px;padding:8px 10px;border-radius:12px;background:rgba(255,171,0,.1);border:1px solid rgba(255,171,0,.45);display:none;flex-direction:column;gap:6px}',
      '.wmt-action.visible{display:flex}',
      '.wmt-action-row{display:flex;align-items:center;gap:8px}',
      '.wmt-action-info{flex:1;min-width:0}',
      '.wmt-action-name{font-size:13px;font-weight:700;color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.wmt-action-sub{font-size:11px;color:#c9b27a}',
      '.wmt-stages{display:none;flex-direction:column;gap:5px;max-height:22vh;overflow-y:auto;border-top:1px dashed rgba(255,171,0,.35);padding-top:6px}',
      '.wmt-stages.visible{display:flex}',
      '.wmt-stage-row{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:#ddd}',
      '.wmt-stage-row span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.wmt-gapbox{display:none;flex-direction:column;gap:6px;border-top:1px dashed rgba(255,59,48,.45);padding-top:6px;font-size:11.5px;color:#ffb4ac;line-height:1.35}',
      '.wmt-gapbox.visible{display:flex}',
      '.wmt-gapbox .wmt-btn{width:100%;text-align:left;white-space:normal}',
      '.wmt-attrib{font-size:10.5px;color:#667;text-align:center;flex-shrink:0;margin-top:4px}',
      '.wmt-tools-row{display:flex;gap:8px;flex-shrink:0}',
      '.wmt-tools-row .wmt-btn{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:9px 10px;font-size:13px}',
      '.wmt-btn-clearsearch{color:#fca5a5!important;border-color:rgba(248,113,113,.4)!important;background:rgba(239,68,68,.12)!important}',
      'body.wmt-open #route-planner-bottom-panel,body.wmt-open #planner-zoom-controls,body.wmt-open #planner-btn-touch-lock{display:none!important}',

    ].join('\n');
    document.head.appendChild(st);
  }

  // ===================================================================
  // 8. Ficha de datos de una ruta
  // ===================================================================
  function detailsHtml(d) {
    var rows = [], t = d.tags || {};
    if (d.lengthM) rows.push(['Distancia', km(d.lengthM)]);
    if (d.itinerary && d.itinerary.length >= 2) rows.push(['Itinerario', d.itinerary[0] + ' – ' + d.itinerary[1]]);
    if (d.linear) rows.push(['Trazado', d.linear === 'yes' ? 'Lineal' : 'Circular / con variantes']);
    if (d.group) rows.push(['Red', d.group]);
    if (d.operator) rows.push(['Operador', d.operator]);
    if (d.symbolDescription) rows.push(['Marca', d.symbolDescription]);
    if (t.surface) rows.push(['Superficie', t.surface]);
    if (t.sac_scale) rows.push(['Dificultad SAC', t.sac_scale]);
    if (t.trail_visibility) rows.push(['Visibilidad', t.trail_visibility]);
    if (t.ascent) rows.push(['Desnivel +', t.ascent + ' m']);
    if (t.descent) rows.push(['Desnivel −', t.descent + ' m']);
    if (t.description) rows.push(['Descripción', t.description]);
    if (t.note) rows.push(['Nota', t.note]);
    var html = rows.map(function (r) {
      return '<div class="wmt-detail-row"><span class="wmt-detail-key">' + esc(r[0]) + ':</span><span>' + esc(r[1]) + '</span></div>';
    });
    if (d.url && /^https?:\/\//i.test(d.url)) {
      html.push('<div class="wmt-detail-row"><span class="wmt-detail-key">Web:</span><a class="wmt-detail-link" href="' + esc(d.url) + '" target="_blank" rel="noopener noreferrer">' + esc(d.url) + '</a></div>');
    }
    if (d.gaps && d.gaps.length) {
      var tot = d.gaps.reduce(function (a, g) { return a + g.m; }, 0);
      html.push('<div class="wmt-detail-row"><span class="wmt-detail-key" style="color:#ff6b60">Saltos:</span><span>' + d.gaps.length + (d.gaps.length === 1 ? ' hueco' : ' huecos') + ' sin trazado en OSM (' + km(tot) + ' en total, en rojo discontinuo en el mapa). Al cargar podrás elegir cómo cubrirlos.</span></div>');
    }
    return html.length ? html.join('') : '<div class="wmt-detail-row">Sin etiquetas adicionales disponibles.</div>';
  }

  // ===================================================================
  // 9. Interfaz
  // ===================================================================
  function initPanel() {
    var mount = document.querySelector('#wmt-mount-point');
    if (!mount || mount.dataset.wmtReady) return null;
    mount.dataset.wmtReady = '1';
    injectStyles();

    var saved = lsGet();
    var S = {
      type: WMT_TYPES.some(function (t) { return t.id === saved.type; }) ? saved.type : 'hiking',
      routes: [], filter: 'all', shown: PAGE_SIZE,
      selId: null, selData: null, tok: 0,
      lastMode: null, moved: false, height: 0
    };

    // --- 1) Tarjeta de entrada
    var entry = document.createElement('button');
    entry.type = 'button';
    entry.className = 'wmt-entry-card';
    entry.innerHTML =
      '<svg class="wmt-card-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19l6-6 4 4 8-10"></path><path d="M14 7h7v7"></path></svg>' +
      '<div class="wmt-card-titles"><div class="wmt-card-title">Buscar en Waymarked Trails</div>' +
      '<div class="wmt-card-subtitle">Rutas señalizadas de OpenStreetMap sobre el mapa</div></div><span class="wmt-entry-arrow">›</span>';
    mount.appendChild(entry);
    var entrySub = entry.querySelector('.wmt-card-subtitle');

    // --- 2) Hoja inferior
    var sheet = document.createElement('div');
    sheet.className = 'wmt-sheet';
    sheet.innerHTML =
      '<div class="wmt-grab"><div class="wmt-grab-pill"></div>' +
      '<div class="wmt-sheet-head"><div class="wmt-sheet-title-wrap">' +
      '<svg class="wmt-card-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19l6-6 4 4 8-10"></path><path d="M14 7h7v7"></path></svg>' +
      '<div class="wmt-sheet-title">Waymarked Trails</div></div>' +
      '<div class="wmt-sheet-actions"><button type="button" class="wmt-clear-btn">Limpiar capa</button>' +
      '<button type="button" class="wmt-icon-btn wmt-btn-collapse" title="Plegar / desplegar">▾</button>' +
      '<button type="button" class="wmt-icon-btn wmt-btn-close" title="Cerrar">✕</button></div></div></div>' +
      '<div class="wmt-body">' +
      '<div class="wmt-chips wmt-types">' + WMT_TYPES.map(function (t) {
        return '<button type="button" class="wmt-chip' + (t.id === S.type ? ' active' : '') + '" data-type="' + t.id + '">' + t.label + '</button>';
      }).join('') + '</div>' +
      '<div class="wmt-search-row"><div class="wmt-input-wrap"><input type="search" class="wmt-input" placeholder="Ej: GR 109, Sierra Norte…" enterkeyhint="search" autocomplete="off" />' +
      '<button type="button" class="wmt-input-x" aria-label="Borrar">✕</button></div>' +
      '<button type="button" class="wmt-btn wmt-btn-search">Buscar</button></div>' +
      '<div class="wmt-tools-row"><button type="button" class="wmt-btn wmt-btn-zone">\u25CE Buscar en esta zona</button>' +
      '<button type="button" class="wmt-btn wmt-btn-clearsearch">\u2715 Limpiar búsqueda</button></div>' +
      '<div class="wmt-filters"></div>' +
      '<div class="wmt-status">Escribe un nombre o pulsa «Buscar en esta zona».</div>' +
      '<div class="wmt-results"></div>' +
      '<div class="wmt-action"><div class="wmt-action-row"><div class="wmt-action-info"><div class="wmt-action-name"></div><div class="wmt-action-sub"></div></div>' +
      '<button type="button" class="wmt-btn wmt-btn-stages" style="display:none">Etapas</button>' +
      '<button type="button" class="wmt-btn wmt-btn-primary wmt-btn-load">Cargar</button></div>' +
      '<div class="wmt-stages"></div><div class="wmt-gapbox"></div></div>' +
      '<div class="wmt-attrib">Datos: © OpenStreetMap contributors · waymarkedtrails.org</div></div>';
    document.body.appendChild(sheet);


    var $ = function (sel) { return sheet.querySelector(sel); };
    var grab = $('.wmt-grab'), titleEl = $('.wmt-sheet-title'), clearBtn = $('.wmt-clear-btn');
    var collapseBtn = $('.wmt-btn-collapse'), closeBtn = $('.wmt-btn-close');
    var input = $('.wmt-input'), inputWrap = $('.wmt-input-wrap'), inputX = $('.wmt-input-x');
    var searchBtn = $('.wmt-btn-search'), zoneBtn = $('.wmt-btn-zone'), clearSearchBtn = $('.wmt-btn-clearsearch'), filtersEl = $('.wmt-filters'), statusEl = $('.wmt-status');
    var resultsEl = $('.wmt-results'), actionEl = $('.wmt-action'), actionName = $('.wmt-action-name');
    var gapBox = $('.wmt-gapbox');
    var actionSub = $('.wmt-action-sub'), stagesBtn = $('.wmt-btn-stages'), loadBtn = $('.wmt-btn-load'), stagesEl = $('.wmt-stages');

    input.value = saved.q || '';
    inputWrap.classList.toggle('has-text', !!input.value);

    var getMap = function () { return window.map; };
    var setStatus = function (t) { statusEl.textContent = t || ''; };

    // --- Alto de la hoja (arrastrable)
    function sheetHeight() {
      return sheet.classList.contains('open') && !sheet.classList.contains('collapsed') ? sheet.getBoundingClientRect().height : 0;
    }
    function setHeight(px) {
      S.height = px;
      sheet.style.height = px + 'px';
      document.documentElement.style.setProperty('--wmt-sh', px + 'px');
    }
    function syncPill() { /* la búsqueda por zona está ahora en el propio panel */ }
    function openSheet() {
      var d = document.getElementById('btn-close-planner-options-drawer');
      if (d) d.click();
      sheet.classList.remove('collapsed');
      collapseBtn.textContent = '▾';
      var h = S.height || Math.min(460, Math.round(window.innerHeight * 0.5));
      sheet.style.height = '';
      document.documentElement.style.setProperty('--wmt-sh', h + 'px');
      setHeight(h);
      sheet.classList.add('open');
      document.body.classList.add('wmt-open');
      S.moved = false; syncPill();
    }
    function closeSheet() { sheet.classList.remove('open'); document.body.classList.remove('wmt-open'); syncPill(); }
    function setCollapsed(c) {
      sheet.classList.toggle('collapsed', c);
      collapseBtn.textContent = c ? '▴' : '▾';
      if (c) { sheet.style.height = ''; document.documentElement.style.setProperty('--wmt-sh', '62px'); }
      else setHeight(S.height || Math.min(460, Math.round(window.innerHeight * 0.5)));
      syncPill();
    }

    var drag = null;
    grab.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      drag = { y: e.clientY, h: sheet.getBoundingClientRect().height, moved: false };
      sheet.classList.add('dragging');
      try { grab.setPointerCapture(e.pointerId); } catch (_) { /* sin captura */ }
    });
    grab.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var dy = drag.y - e.clientY;
      if (Math.abs(dy) > 4) drag.moved = true;
      if (!drag.moved) return;
      var h = clamp(drag.h + dy, 62, Math.round(window.innerHeight * 0.85));
      sheet.classList.remove('collapsed'); collapseBtn.textContent = '▾';
      sheet.style.height = h + 'px';
    });
    grab.addEventListener('pointerup', function () {
      if (!drag) return;
      sheet.classList.remove('dragging');
      if (!drag.moved) { setCollapsed(!sheet.classList.contains('collapsed')); }
      else {
        var h = sheet.getBoundingClientRect().height;
        if (h < 130) setCollapsed(true); else setHeight(Math.round(h));
      }
      drag = null; syncPill();
    });
    grab.addEventListener('pointercancel', function () { sheet.classList.remove('dragging'); drag = null; });

    entry.addEventListener('click', openSheet);
    closeBtn.addEventListener('click', closeSheet);
    collapseBtn.addEventListener('click', function () { setCollapsed(!sheet.classList.contains('collapsed')); });

    // --- Vista previa y selección
    function clearAll() {
      clearPreview(getMap());
      clearBtn.classList.remove('visible');
      S.selId = null; S.selData = null;
      actionEl.classList.remove('visible'); stagesEl.classList.remove('visible'); gapBox.classList.remove('visible');
      resultsEl.querySelectorAll('.wmt-item.selected').forEach(function (el) { el.classList.remove('selected'); });
      resultsEl.querySelectorAll('.wmt-details-box').forEach(function (el) { el.remove(); });
      setStatus('Capa de vista previa limpiada.');
    }
    clearBtn.addEventListener('click', clearAll);

    // Al cambiar el estilo del mapa, MapLibre borra las capas propias: se vuelve a dibujar la vista previa.
    var mapHooked = false;
    function hookMap() {
      var map = getMap();
      if (mapHooked || !map || typeof map.on !== 'function') return;
      mapHooked = true;
      map.on('style.load', function () { if (previewData) drawPreview(map); });
      map.on('moveend', function () {
        if (Date.now() < ignoreMoveUntil) return;
        if (sheet.classList.contains('open')) { S.moved = true; syncPill(); }
      });
    }

    // --- Lista
    function filtered() {
      if (S.filter === 'all') return S.routes;
      if (S.filter === 'other') return S.routes.filter(function (r) { return !r.net; });
      return S.routes.filter(function (r) { return r.net === S.filter; });
    }

    function renderFilters() {
      var nets = {}, hasOther = false;
      S.routes.forEach(function (r) { if (r.net) nets[r.net] = (nets[r.net] || 0) + 1; else hasOther = true; });
      var keys = Object.keys(NETS).filter(function (k) { return nets[k]; });
      if (keys.length + (hasOther ? 1 : 0) < 2) { filtersEl.innerHTML = ''; S.filter = 'all'; return; }
      var chips = [['all', 'Todas (' + S.routes.length + ')']];
      keys.forEach(function (k) { chips.push([k, NETS[k] + ' (' + nets[k] + ')']); });
      if (hasOther) chips.push(['other', 'Otras']);
      filtersEl.innerHTML = chips.map(function (c) {
        return '<button type="button" class="wmt-chip' + (S.filter === c[0] ? ' active' : '') + '" data-f="' + c[0] + '">' + esc(c[1]) + '</button>';
      }).join('');
    }

    function skeleton() {
      resultsEl.innerHTML = '<div class="wmt-skel"></div><div class="wmt-skel"></div><div class="wmt-skel"></div>';
    }

    function showMessage(html) { resultsEl.innerHTML = '<div class="wmt-empty">' + html + '</div>'; }

    function rowHtml(r) {
      var meta = [];
      if (r.ref && r.ref !== r.name) meta.push(r.ref);
      if (r.from && r.to) meta.push(r.from + ' – ' + r.to);
      return '<div class="wmt-item-top">' +
        (r.symbolUrl ? '<img class="wmt-symbol" src="' + esc(r.symbolUrl) + '" alt="" loading="lazy" decoding="async" />' : '<span class="wmt-symbol-ph"></span>') +
        '<div class="wmt-item-info"><div class="wmt-item-name" title="' + esc(r.name) + '">' + esc(r.name) + '</div>' +
        '<div class="wmt-item-meta">' + esc(meta.join(' · ') || r.group || S.type) + '</div></div>' +
        (r.net ? '<span class="wmt-net">' + r.net + '</span>' : '') + '</div>';
    }

    function renderList() {
      var list = filtered();
      renderFilters();
      if (!list.length) { showMessage(S.routes.length ? 'No hay rutas de ese tipo de red.' : 'No se han encontrado rutas.<br>Prueba otro nombre, otro tipo de ruta o mueve el mapa.'); return; }
      var frag = document.createDocumentFragment();
      list.slice(0, S.shown).forEach(function (r) {
        var item = document.createElement('div');
        item.className = 'wmt-item' + (r.id === S.selId ? ' selected' : '');
        item.dataset.id = r.id;
        item.innerHTML = rowHtml(r);
        frag.appendChild(item);
      });
      if (list.length > S.shown) {
        var more = document.createElement('button');
        more.type = 'button'; more.className = 'wmt-btn wmt-more'; more.dataset.more = '1';
        more.textContent = 'Mostrar más (' + (list.length - S.shown) + ')';
        frag.appendChild(more);
      }
      resultsEl.innerHTML = '';
      resultsEl.appendChild(frag);
      setStatus(list.length + (list.length === 1 ? ' ruta' : ' rutas') + (S.filter === 'all' ? '' : ' (filtradas)') + '. Toca una para verla en el mapa.');
    }

    function runList(promise, mode) {
      var tok = ++S.tok;
      S.lastMode = mode; S.moved = false; syncPill();
      lsSet({ type: S.type, q: input.value.trim() });
      skeleton(); setStatus(mode === 'area' ? 'Buscando rutas en la zona visible…' : 'Buscando…');
      actionEl.classList.remove('visible'); S.selId = null; S.selData = null;
      promise.then(function (routes) {
        if (tok !== S.tok) return;
        S.routes = routes; S.filter = 'all'; S.shown = PAGE_SIZE;
        renderList();
        if (!routes.length) setStatus('Sin resultados.');
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        if (tok !== S.tok) return;
        showMessage((navigator.onLine === false ? 'Sin conexión.' : 'No se pudo buscar (' + esc(err.message) + ').') + '<br><button type="button" class="wmt-btn" data-retry="' + mode + '" style="margin-top:8px">Reintentar</button>');
        setStatus('');
      });
    }

    function doText() {
      var q = input.value.trim();
      if (!q) { input.focus(); return; }
      runList(searchByText(q, S.type, 50), 'text');
    }
    function doArea() {
      var map = getMap();
      if (!map) { setStatus('El mapa no está disponible.'); return; }
      var b = map.getBounds();
      runList(searchByBounds([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], S.type, WMT_MAX_RESULTS), 'area');
    }

    function clearSearch() {
      S.tok++;                                       // descarta respuestas pendientes
      try { if (inflight.list) inflight.list.abort(); } catch (_) { /* nada que cancelar */ }
      input.value = ''; inputWrap.classList.remove('has-text');
      S.routes = []; S.filter = 'all'; S.shown = PAGE_SIZE; S.lastMode = null;
      filtersEl.innerHTML = ''; resultsEl.innerHTML = '';
      clearAll();
      lsSet({ type: S.type, q: '' });
      setStatus('Escribe un nombre o pulsa «Buscar en esta zona».');
    }
    zoneBtn.addEventListener('click', doArea);
    clearSearchBtn.addEventListener('click', clearSearch);
    searchBtn.addEventListener('click', doText);
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { input.blur(); doText(); } });
    input.addEventListener('input', function () { inputWrap.classList.toggle('has-text', !!input.value); });
    inputX.addEventListener('click', function () { input.value = ''; inputWrap.classList.remove('has-text'); input.focus(); });

    sheet.querySelector('.wmt-types').addEventListener('click', function (e) {
      var b = e.target.closest('.wmt-chip');
      if (!b || b.dataset.type === S.type) return;
      sheet.querySelectorAll('.wmt-types .wmt-chip').forEach(function (c) { c.classList.toggle('active', c === b); });
      S.type = b.dataset.type;
      lsSet({ type: S.type, q: input.value.trim() });
      if (S.lastMode === 'area') doArea(); else if (input.value.trim()) doText();   // repite la última búsqueda con el nuevo tipo
    });

    filtersEl.addEventListener('click', function (e) {
      var b = e.target.closest('.wmt-chip');
      if (!b) return;
      S.filter = b.dataset.f; S.shown = PAGE_SIZE; renderList();
    });

    // subroutes puede ser un array de objetos {id, name, ref} o un objeto indexado por id
    function stageList(d) {
      var sr = d && d.subroutes;
      if (!sr) return [];
      var out = [];
      (Array.isArray(sr) ? sr.map(function (v, i) { return [i, v]; }) : Object.keys(sr).map(function (k) { return [k, sr[k]]; })).forEach(function (kv) {
        var v = kv[1], id = (v && typeof v === 'object' && v.id != null) ? v.id : kv[0];
        var nm = (v && typeof v === 'object') ? [v.ref, v.name].filter(Boolean).join(' · ') : '';
        out.push({ id: id, name: nm || ('Etapa ' + (out.length + 1)) });
      });
      return out;
    }

    // --- Selección de una ruta
    function updateAction(data, route) {
      actionName.textContent = data.name;
      var sub = [];
      if (data.lengthM) sub.push(km(data.lengthM));
      var nStages = stageList(data).length;
      if (nStages > 1) sub.push(nStages + ' etapas');
      if (data.lines && data.lines.length > 1) sub.push(data.lines.length + ' tramos');
      actionSub.textContent = sub.join(' · ');
      stagesBtn.style.display = nStages > 1 ? '' : 'none';
      stagesEl.classList.remove('visible');
      gapBox.classList.remove('visible');
      stagesEl.innerHTML = '';
      loadBtn.textContent = nStages > 1 ? 'Cargar todo' : 'Cargar';
      loadBtn.disabled = !data.lines || !data.lines.length;
      actionEl.classList.add('visible');
    }

    function selectRoute(r, itemEl) {
      var tok = ++S.tok;
      S.selId = r.id; S.selData = null;
      resultsEl.querySelectorAll('.wmt-item.selected').forEach(function (el) { el.classList.remove('selected'); });
      resultsEl.querySelectorAll('.wmt-details-box').forEach(function (el) { el.remove(); });
      if (itemEl) itemEl.classList.add('selected');
      setStatus('Cargando ' + r.name + '…');
      return fetchRoute(r.id, S.type).then(function (data) {
        if (tok !== S.tok || S.selId !== r.id) return;
        S.selData = data;
        showPreview(getMap(), data, sheetHeight());
        clearBtn.classList.add('visible');
        if (itemEl && itemEl.isConnected) {
          var box = document.createElement('div');
          box.className = 'wmt-details-box';
          box.innerHTML = detailsHtml(data);
          itemEl.appendChild(box);
        }
        updateAction(data, r);
        setStatus(data.lines.length ? 'Vista previa: ' + data.name : 'Esta ruta no tiene geometría utilizable.');
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        setStatus('Error al cargar la ruta: ' + err.message);
      });
    }

    resultsEl.addEventListener('click', function (e) {
      var retry = e.target.closest('[data-retry]');
      if (retry) { if (retry.dataset.retry === 'area') doArea(); else doText(); return; }
      if (e.target.closest('[data-more]')) { S.shown += PAGE_SIZE; renderList(); return; }
      if (e.target.closest('.wmt-details-box')) return;
      var item = e.target.closest('.wmt-item');
      if (!item) return;
      var route = S.routes.find(function (r) { return String(r.id) === item.dataset.id; });
      if (route) selectRoute(route, item);
    });

    // --- Cargar en el planificador
    function finishLoad(gpx, data, extra) {
      clearPreview(getMap());
      try { cfg.onLoadGpx(gpx, data); } catch (err) { setStatus('Error al importar: ' + err.message); loadBtn.disabled = false; return; }
      loadBtn.disabled = false;
      gapBox.classList.remove('visible');
      setStatus('Cargada: ' + data.name + (data.lengthM ? ' (' + km(data.lengthM) + ')' : '') + (extra ? ' · ' + extra : ''));
      entrySub.textContent = 'Cargada: ' + data.name;
      closeSheet();
    }
    // mode: 'plain' (sin huecos), 'fill' (cubrir con BRouter), 'longest' (solo el tramo más largo)
    function loadData(data, mode) {
      clearBtn.classList.remove('visible');
      setStatus('Calculando altitudes…');
      loadBtn.disabled = true;
      if (mode === 'fill') {
        var gsel = gapBox.querySelector('.wmt-gap-profile');
        var gprof = gsel ? gsel.value : defaultGapProfile(data.type);
        saveGapProfile(data.type, gprof);
        setStatus('Cubriendo huecos con BRouter…');
        fillGaps(data, function (i, n) { setStatus('Cubriendo hueco ' + i + ' de ' + n + ' con BRouter…'); }, gprof).then(function (r) {
          setStatus('Calculando altitudes…');
          return ensureElevations(data, [r.line], 'fill').then(function (gpx) {
            finishLoad(gpx, data, r.filled + (r.filled === 1 ? ' hueco cubierto' : ' huecos cubiertos') + ' con ' + gprof + (r.straight ? ', ' + r.straight + ' en recta' : ''));
          });
        });
        return;
      }
      var lines = data.lines;
      if (mode === 'longest') lines = [data.lines.slice().sort(function (a, b) { return b.length - a.length; })[0]];
      else if (data.lines.length > 1) lines = [data.lines.reduce(function (acc, l) { return acc.concat(l); }, [])];   // 'straight': como antes
      ensureElevations(data, lines, mode || '').then(function (gpx) {
        finishLoad(gpx, data, mode === 'longest' ? 'solo el tramo más largo' : '');
      });
    }
    // Con huecos se pregunta antes de cargar
    function askGaps(data) {
      var sel = defaultGapProfile(data.type);
      var tot = data.gaps.reduce(function (a, g) { return a + g.m; }, 0);
      gapBox.innerHTML = '<div><b>Esta ruta tiene ' + data.gaps.length + (data.gaps.length === 1 ? ' hueco' : ' huecos') + ' sin trazado en OSM (' + km(tot) + ').</b> ¿Cómo los cubro?</div>' +
        '<label style="display:flex;flex-direction:column;gap:3px;color:#cbd5e1">Perfil de BRouter para los huecos' +
        '<select class="wmt-gap-profile" style="width:100%;box-sizing:border-box;padding:7px 8px;border-radius:9px;border:1px solid rgba(0,229,255,.35);background:rgba(0,0,0,.5);color:#f1f5f9;font-size:16px">' +
        gapProfiles().map(function (g) { return '<optgroup label="' + esc(g.label) + '">' + g.options.map(function (o) { return '<option value="' + esc(o.value) + '"' + (o.value === sel ? ' selected' : '') + '>' + esc(o.label) + '</option>'; }).join('') + '</optgroup>'; }).join('') +
        '</select></label>' +
        '<button type="button" class="wmt-btn wmt-btn-primary" data-gap="fill">Cubrir con BRouter (camino real)</button>' +
        '<button type="button" class="wmt-btn" data-gap="longest">Cargar solo el tramo más largo</button>' +
        '<button type="button" class="wmt-btn" data-gap="straight">Unir con líneas rectas</button>';
      gapBox.classList.add('visible');
    }
    gapBox.addEventListener('change', function (e) {
      if (e.target.classList.contains('wmt-gap-profile') && S.selData) saveGapProfile(S.selData.type, e.target.value);
    });
    gapBox.addEventListener('click', function (e) {
      var b = e.target.closest('[data-gap]');
      if (b && S.selData) loadData(S.selData, b.dataset.gap);
    });
    function requestLoad(data) {
      if (data.gaps && data.gaps.length) { if (gapBox.classList.contains('visible')) gapBox.classList.remove('visible'); else askGaps(data); }
      else loadData(data, 'plain');
    }

    loadBtn.addEventListener('click', function () { if (S.selData) requestLoad(S.selData); });

    stagesBtn.addEventListener('click', function () {
      var d = S.selData;
      if (!d) return;
      if (stagesEl.classList.toggle('visible') && !stagesEl.childElementCount) {
        stageList(d).forEach(function (st) {
          var sid = st.id, nm = st.name;
          var row = document.createElement('div');
          row.className = 'wmt-stage-row';
          row.innerHTML = '<span title="' + esc(nm) + '">' + esc(nm) + '</span><button type="button" class="wmt-btn" data-sid="' + esc(sid) + '" data-act="view">Ver</button><button type="button" class="wmt-btn wmt-btn-primary" data-sid="' + esc(sid) + '" data-act="load">Cargar</button>';
          stagesEl.appendChild(row);
        });
      }
    });

    stagesEl.addEventListener('click', function (e) {
      var b = e.target.closest('[data-sid]');
      if (!b) return;
      var sid = b.dataset.sid, act = b.dataset.act;
      setStatus('Descargando etapa…');
      fetchRoute(sid, S.type).then(function (data) {
        if (act === 'view') { showPreview(getMap(), data, sheetHeight()); clearBtn.classList.add('visible'); setStatus('Vista previa: ' + data.name); }
        else requestLoad(data);
      }).catch(function (err) { if (!err || err.name !== 'AbortError') setStatus('Error: ' + err.message); });
    });

    hookMap();
    if (!mapHooked) {                               // el mapa puede crearse después del DOMContentLoaded
      var tries = 0, iv = setInterval(function () { hookMap(); if (mapHooked || ++tries > 60) clearInterval(iv); }, 500);
    }

    return { open: openSheet, close: closeSheet, clear: clearAll };
  }

  // ===================================================================
  // 10. Arranque y API pública
  // ===================================================================
  var panel = null;
  function start() { if (!panel) panel = initPanel(); }

  window.WmtClient = {
    open: function () { start(); if (panel) panel.open(); },
    close: function () { if (panel) panel.close(); },
    clear: function () { if (panel) panel.clear(); },
    configure: function (o) {
      if (!o) return;
      if (typeof o.onLoadGpx === 'function') cfg.onLoadGpx = o.onLoadGpx;
      if (typeof o.elevations === 'boolean') cfg.elevations = o.elevations;
      if (typeof o.elevationFn === 'function') cfg.elevationFn = o.elevationFn;
    },
    // utilidades expuestas por si otros módulos las necesitan
    api: { searchByText: searchByText, searchByBounds: searchByBounds, fetchRoute: fetchRoute, _orderChains: orderChains, _chainSegments: chainSegments, _fillGaps: fillGaps }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
