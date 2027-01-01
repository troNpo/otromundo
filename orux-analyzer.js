// ============================================================================
// orux-analyzer.js  ·  OtroMundo · Análisis de tracks recibidos desde OruxMaps
// ----------------------------------------------------------------------------
// MÓDULO INDEPENDIENTE. Nace como copia congelada del analizador de rutas de OtroMundo
// (route-stats-manager.js, diciembre 2026) y NO depende de él ni del planificador: lo que se cambie
// en otras partes de OtroMundo no puede romper este proceso. A cambio, las mejoras futuras del
// analizador normal NO llegan aquí solas: si se quieren, hay que copiarlas a mano.
//
// CÓMO LLEGA EL TRACK (sin servidor):
//   1. Orux hace un POST multipart/form-data con el campo 'gpx' (texto del GPX, o archivo .gpx) a
//        https://tronpo.github.io/otromundo/analyze
//   2. orux-sw.js (importado desde sw.js) intercepta ese POST, guarda el GPX en IndexedDB
//      (base 'otromundo-orux') y redirige (303) a  ./?orux=1
//   3. Este archivo, al ver '?orux=1', lee el GPX, lo interpreta y abre el análisis a pantalla dividida.
//   Requisito: el service worker debe estar instalado (haber abierto OtroMundo una vez en ese navegador).
//   Sin service worker un POST a GitHub Pages no se puede atender.
//
// CONTENIDO DEL ARCHIVO:
//   PARTE 1 · Motor de análisis (copia congelada, clase OruxAnalyzerEngine; ids y clases con prefijo 'ox-').
//   PARTE 2 · Entrada: lectura del GPX, "planificador virtual" que alimenta al motor, capa del track en el
//             mapa, arranque, botón atrás y cierre.
//
// ÚNICAS DEPENDENCIAS EXTERNAS: window.map (MapLibre ya creado por la app) y maplibregl. Se toca de
// OtroMundo, solo si existe: RoutePlanner.setEditUnlocked(false, true) para bloquear la edición mientras
// se analiza, y los ids de la interfaz que se ocultan (lista en el CSS 'body.ox-analysis-mode').
// ============================================================================
(function () {
    'use strict';

    // ---- Bandas de pendiente (%) ------------------------------------------------
    const BANDS = [
        { name: 'Bajada',            range: '< -3 %', short: '<-3%',        color: '#42a5f5' },
        { name: 'Llano',             range: '-3 % a +3 %', short: '-3..3%',   color: '#66bb6a' },
        { name: 'Subida suave',      range: '+3 % a +7 %', short: '3..7%',   color: '#fdd835' },
        { name: 'Subida exigente',   range: '+7 % a +12 %', short: '7..12%',  color: '#fb8c00' },
        { name: 'Rampa dura',        range: '> +12 %', short: '>12%',       color: '#e53935' }
    ];
    const bandOf = (s) => (s < -3 ? 0 : s < 3 ? 1 : s < 7 ? 2 : s < 12 ? 3 : 4);

    // ==== DIFICULTAD ESTIMADA (bloque idéntico en route-stats-manager.js y orux-analyzer.js) ====
    // Índice de esfuerzo calculado solo con geometría: distancia, desnivel y pendientes. Sin sensores.
    // Se calcula para tres actividades (Senderismo, Trail, Bici) con la traza remuestreada a ≥ 30 m entre puntos.
    // Fórmulas ajustadas por mínimos cuadrados con 8 rutas reales de referencia (preparación media). Son PROVISIONALES:
    // cuantas más rutas se comparen, mejor se pueden afinar los coeficientes (solo hay que tocar DIFF_MODELS).
    // Niveles (preparación media): ≤25 Muy fácil · ≤50 Fácil · ≤75 Media · ≤100 Dura · >100 Muy dura.
    const DIFF_LEVELS = [
        { name: 'Muy fácil', color: '#66bb6a', max: 25 },
        { name: 'Fácil',     color: '#42a5f5', max: 50 },
        { name: 'Media',     color: '#ffb300', max: 75 },
        { name: 'Dura',      color: '#e53935', max: 100 },
        { name: 'Muy dura',  color: '#9575cd', max: Infinity }
    ];
    const DIFF_TABS = [
        { key: 'hike',  label: 'Senderismo' },
        { key: 'trail', label: 'Trail' },
        { key: 'bike',  label: 'Bici' }
    ];
    // Ritmos del tiempo estimado (mismos que PACES): km/h en llano y metros de subida que suman 1 h.
    const DIFF_PACE = { hike: { kmh: 4, climb: 600 }, trail: { kmh: 8, climb: 900 }, mtb: { kmh: 14, climb: 1200 }, road: { kmh: 22, climb: 1500 } };
    // f: km = distancia (km), dp / dm = desnivel + / − (m), u2 = km de subida con pendiente 10–15 %, u3 = km de subida > 15 %.
    const DIFF_MODELS = {
        hike:  (f) => 2.116 * f.km + 0.0347 * f.dp + 0.0419 * f.dm,
        trail: (f) => 2.573 * f.km + 0.0761 * f.dp + 0.1207 * f.dm,
        bike:  (f) => 0.401 * f.km + 0.0255 * f.dp + 8.57 * f.u2 + 34.14 * f.u3
    };
    const DIFF_MIN_SEP_M = 30;
    const diffFeatCache = new WeakMap();

    // Variables de la traza remuestreada (≥ 30 m entre puntos).
    function diffFeatures(prof) {
        let c = diffFeatCache.get(prof.dist);
        if (c) return c;
        const { dist, ele, n } = prof;
        c = { len: 0, dp: 0, dm: 0, u2: 0, u3: 0 };
        let last = 0;
        for (let i = 1; i < n; i++) {
            const d = dist[i] - dist[last];
            if (d < DIFF_MIN_SEP_M && i < n - 1) continue;
            if (d > 0) {
                const dz = ele[i] - ele[last];
                c.len += d;
                if (dz > 0) c.dp += dz; else c.dm -= dz;
                if (d >= 15 && dz > 0) { const s = (dz / d) * 100; if (s >= 15) c.u3 += d; else if (s >= 10) c.u2 += d; }
            }
            last = i;
        }
        diffFeatCache.set(dist, c);
        return c;
    }

    const diffLevelOf = (idx) => { const v = Math.round(idx); return DIFF_LEVELS.findIndex((l) => v <= l.max); };

    // prof: perfil ({dist, ele, n, total, hasEle}); gain / loss: desniveles de la ruta (m); bikeKey: 'mtb' | 'road' (solo para el tiempo estimado).
    function diffAssess(prof, gain, loss, bikeKey) {
        const ft = prof.total > 0 ? diffFeatures(prof) : { len: 0, dp: 0, dm: 0, u2: 0, u3: 0 };
        const noEle = !prof.hasEle;
        // el menor entre el desnivel de la traza remuestreada y el de la ruta: evita contar el ruido de altitud de un GPS
        const dp = noEle ? 0 : Math.min(ft.dp, Number.isFinite(gain) ? gain : Infinity);
        const dm = noEle ? 0 : Math.min(ft.dm, Number.isFinite(loss) ? loss : Infinity);
        const f = { km: (ft.len || prof.total) / 1000, dp, dm, u2: noEle ? 0 : ft.u2 / 1000, u3: noEle ? 0 : ft.u3 / 1000 };
        return DIFF_TABS.map((t) => {
            const index = Math.round(DIFF_MODELS[t.key](f));
            const level = diffLevelOf(index);
            const pk = t.key === 'bike' ? (bikeKey === 'road' ? 'road' : 'mtb') : t.key;
            const pace = DIFF_PACE[pk];
            const hours = f.km / pace.kmh + (noEle ? 0 : dp / pace.climb);
            return Object.assign({ key: t.key, label: t.label, index, level, hours, paceKey: pk, noEle, km: f.km, dp, dm, steepKm: f.u2 + f.u3 }, DIFF_LEVELS[level]);
        });
    }

    // Disciplina a partir de un perfil de BRouter o de un texto de actividad: 'hike' | 'trail' | 'mtb' | 'road' (o null).
    function diffKeyFrom(src) {
        const s = String(src || '').toLowerCase();
        if (!s) return null;
        if (/mtb|btt|gravel|mountain.?bike|bici\w*\s+de\s+monta[ñn]a/.test(s)) return 'mtb';
        if (/fastbike|road|carretera|bici|cicl|bike|cycl/.test(s)) return 'road';
        if (/trail|corr[ei]|running|\brun\b/.test(s)) return 'trail';
        if (/hiking|trekking|safety|walk|senderis|pie\b|camin|trek|hik|excursi|monta[ñn]ismo|alpinis|paseo/.test(s)) return 'hike';
        return null;
    }
    const diffTab = (k) => (k === 'mtb' || k === 'road' ? 'bike' : k || null);
    const diffTabFromKmh = (kmh) => (kmh === 4 ? 'hike' : kmh === 8 ? 'trail' : kmh === 14 || kmh === 22 ? 'bike' : null);

    // Tarjeta con pestañas (px = 'rs' | 'ox'). o = { fmt, esc, real, bikeKey, estimating }:
    // real = { sec, hours } con el tiempo real en movimiento (solo si la pestaña activa es la actividad real del track);
    // estimating = el track no trae horas y el ritmo del "Tiempo estimado" se elige aquí (en Bici: MTB o Carretera).
    function diffCardHtml(px, res, selKey, o) {
        const a = res.find((r) => r.key === selKey) || res[0];
        const tabs = res.map((r) => `<button type="button" class="${px}-chip${r.key === a.key ? ' active' : ''}" data-dk="${r.key}" style="padding:6px 9px;white-space:nowrap"><span style="color:${r.color}">●</span> ${o.esc(r.label)}</button>`).join('');
        let h = `<div class="${px}-h">Dificultad estimada</div><div class="${px}-chips" style="flex-wrap:nowrap;overflow-x:auto">${tabs}</div>`;
        h += `<div style="display:flex;align-items:center;gap:10px;margin:10px 0 8px"><span style="background:${a.color};color:#111;font-weight:bold;font-size:.85rem;border-radius:14px;padding:3px 14px">${a.name}</span><span style="color:#aaa;font-size:.72rem">Índice ${a.index} · ${o.esc(a.label)}</span></div>`;
        const seg = DIFF_LEVELS.map((l) => `<div style="flex:1;background:${l.color}"></div>`).join('');
        const pos = Math.min(a.index, 125) / 125 * 100;
        h += `<div style="position:relative;margin:4px 0 12px"><div style="display:flex;height:8px;border-radius:4px;overflow:hidden;opacity:.85">${seg}</div><div style="position:absolute;top:-3px;left:calc(${pos.toFixed(1)}% - 1.5px);width:3px;height:14px;background:#fff;border-radius:2px;box-shadow:0 0 2px #000"></div></div>`;
        const km = a.km.toFixed(1).replace('.', ',');
        h += `<div class="${px}-note" style="margin-top:0;color:#ccc">${km} km${a.noEle ? '' : ` · +${Math.round(a.dp)} m · −${Math.round(a.dm)} m`}${!a.noEle && a.steepKm >= 0.05 ? ` · ${a.steepKm.toFixed(1).replace('.', ',')} km de subida con pendiente > 10 %` : ''}</div>`;
        if (o.estimating && a.key === 'bike') {
            const chip = (k, l) => `<button type="button" class="${px}-chip${o.bikeKey === k ? ' active' : ''}" data-dk="${k}" style="padding:5px 9px">${l}</button>`;
            h += `<div class="${px}-note" style="margin-bottom:2px">Ritmo del tiempo estimado:</div><div class="${px}-chips">${chip('mtb', 'MTB · 14 km/h')}${chip('road', 'Carretera · 22 km/h')}</div>`;
        }
        if (o.real && o.real.sec > 0) {
            const est = o.real.hours * 3600, pct = Math.round((o.real.sec / est - 1) * 100);
            h += `<div class="${px}-note" style="color:#ddd">Tiempo estimado <b>${o.fmt(est)}</b> · tu tiempo en movimiento <b>${o.fmt(o.real.sec)}</b> (${pct > 0 ? '+' : ''}${pct} %).</div>`;
        }
        h += a.noEle
            ? `<div class="${px}-note">Sin datos de altitud: solo se valora la distancia.</div>`
            : `<div class="${px}-note">Estimación provisional según distancia y desnivel, pensada para una preparación física media. No incluye técnica, exposición, altitud ni condiciones.</div>`;
        return h;
    }
    const diffIsMotor = (src) => /car|moped|rail|coche|moto\b|kayak|canoa|vela|barco|esqu|ski|patin|skate|drive/i.test(String(src || ''));
    // ==== fin DIFICULTAD ====


    // ---- Diccionario multiidioma para el PDF (ES, EN, FR, DE, PT, IT) -----------
    // Todos los textos usan caracteres Latin-1 compatibles con la fuente estándar Helvetica de jsPDF.
    const PDF_LANG_NAMES = {
        auto: 'Auto',
        es: 'Español',
        en: 'English',
        fr: 'Français',
        de: 'Deutsch',
        pt: 'Português',
        it: 'Italiano'
    };

    // Sección "Segmentos" del PDF (solo con 2 o más <trkseg>).
    const PDF_SEG_I18N = {
        es: { sec: 'Segmentos del track', cols: ['#', 'Segmento', 'Distancia', 'Desnivel +/-', 'T. movimiento', 'Pausa posterior'], total: 'Total' },
        en: { sec: 'Track segments', cols: ['#', 'Segment', 'Distance', 'Ascent/Descent', 'Moving time', 'Pause after'], total: 'Total' },
        fr: { sec: 'Segments du tracé', cols: ['#', 'Segment', 'Distance', 'Dénivelé +/-', 'Temps en mouv.', 'Pause après'], total: 'Total' },
        de: { sec: 'Track-Segmente', cols: ['#', 'Segment', 'Strecke', 'Hm +/-', 'Bewegungszeit', 'Pause danach'], total: 'Gesamt' },
        pt: { sec: 'Segmentos do track', cols: ['#', 'Segmento', 'Distância', 'Desnível +/-', 'T. em movimento', 'Pausa depois'], total: 'Total' },
        it: { sec: 'Segmenti della traccia', cols: ['#', 'Segmento', 'Distanza', 'Dislivello +/-', 'T. in movimento', 'Pausa dopo'], total: 'Totale' }
    };

    // Secciones de potencia y cadencia del PDF.
    const PDF_SENS_I18N = {
        es: { temp: 'Temperatura', min: 'Mín.', legTemp: 'Línea roja: temperatura (media de varios segundos). Línea gris: altitud.', pow: 'Potencia', cad: 'Cadencia', avg: 'Media', avgNz: 'Pedaleando', max: 'Máx.', np: 'Normalizada', work: 'Trabajo', zero: 'A 0 W', noPedal: 'Sin pedalear', time: 'Distribución del tiempo', legPow: 'Línea naranja: potencia (media de ≈15 s). Línea gris: altitud (sin escala).', legCad: 'Línea azul: cadencia (media de ≈15 s). Línea gris: altitud (sin escala).', npNote: 'Potencia normalizada: media móvil de 30 s elevada a la cuarta.' },
        en: { temp: 'Temperature', min: 'Min', legTemp: 'Red line: temperature (short average). Grey line: elevation.', pow: 'Power', cad: 'Cadence', avg: 'Average', avgNz: 'Pedalling', max: 'Max', np: 'Normalized', work: 'Work', zero: 'At 0 W', noPedal: 'Not pedalling', time: 'Time distribution', legPow: 'Orange line: power (≈15 s average). Grey line: elevation (no scale).', legCad: 'Blue line: cadence (≈15 s average). Grey line: elevation (no scale).', npNote: 'Normalized power: 30 s rolling average raised to the fourth power.' },
        fr: { temp: 'Température', min: 'Min', legTemp: 'Ligne rouge : température (moyenne courte). Ligne grise : altitude.', pow: 'Puissance', cad: 'Cadence', avg: 'Moyenne', avgNz: 'En pédalant', max: 'Max', np: 'Normalisée', work: 'Travail', zero: 'À 0 W', noPedal: 'Sans pédaler', time: 'Répartition du temps', legPow: 'Ligne orange : puissance (moyenne ≈15 s). Ligne grise : altitude (sans échelle).', legCad: 'Ligne bleue : cadence (moyenne ≈15 s). Ligne grise : altitude (sans échelle).', npNote: 'Puissance normalisée : moyenne glissante de 30 s élevée à la puissance 4.' },
        de: { temp: 'Temperatur', min: 'Min', legTemp: 'Rote Linie: Temperatur (Kurzzeitmittel). Graue Linie: Höhe.', pow: 'Leistung', cad: 'Trittfrequenz', avg: 'Mittel', avgNz: 'Beim Treten', max: 'Max', np: 'Normalisiert', work: 'Arbeit', zero: 'Bei 0 W', noPedal: 'Ohne Treten', time: 'Zeitverteilung', legPow: 'Orange Linie: Leistung (Mittel ≈15 s). Graue Linie: Höhe (ohne Skala).', legCad: 'Blaue Linie: Trittfrequenz (Mittel ≈15 s). Graue Linie: Höhe (ohne Skala).', npNote: 'Normalisierte Leistung: gleitender 30-s-Mittelwert hoch vier.' },
        pt: { temp: 'Temperatura', min: 'Mín.', legTemp: 'Linha vermelha: temperatura (média curta). Linha cinzenta: altitude.', pow: 'Potência', cad: 'Cadência', avg: 'Média', avgNz: 'A pedalar', max: 'Máx.', np: 'Normalizada', work: 'Trabalho', zero: 'A 0 W', noPedal: 'Sem pedalar', time: 'Distribuição do tempo', legPow: 'Linha laranja: potência (média de ≈15 s). Linha cinzenta: altitude (sem escala).', legCad: 'Linha azul: cadência (média de ≈15 s). Linha cinzenta: altitude (sem escala).', npNote: 'Potência normalizada: média móvel de 30 s elevada à quarta.' },
        it: { temp: 'Temperatura', min: 'Min', legTemp: 'Linea rossa: temperatura (media breve). Linea grigia: altitudine.', pow: 'Potenza', cad: 'Cadenza', avg: 'Media', avgNz: 'Pedalando', max: 'Max', np: 'Normalizzata', work: 'Lavoro', zero: 'A 0 W', noPedal: 'Senza pedalare', time: 'Distribuzione del tempo', legPow: 'Linea arancione: potenza (media ≈15 s). Linea grigia: altitudine (senza scala).', legCad: 'Linea blu: cadenza (media ≈15 s). Linea grigia: altitudine (senza scala).', npNote: 'Potenza normalizzata: media mobile di 30 s elevata alla quarta.' }
    };

    const PDF_I18N = {
        es: {
            locale: 'es-ES',
            headerSub: 'Análisis de Ruta',
            ptsTrack: '{n} puntos del track  ·  {dist}',
            sketchNote: 'Croquis de la ruta (no se pudo capturar el mapa)',
            mapAttrFallback: 'Mapa: © colaboradores de los proveedores de mapas (ver Atribuciones en OtroMundo)',
            mapAttrPrefix: 'Mapa: ',
            cards: {
                'Distancia': 'Distancia',
                'Tiempo total': 'Tiempo total',
                'Tiempo en movimiento': 'Tiempo en movimiento',
                'Velocidad media': 'Velocidad media',
                'Velocidad en movimiento': 'Velocidad en movimiento',
                'Velocidad máxima': 'Velocidad máxima',
                'FC media': 'FC media',
                'FC máxima': 'FC máxima',
                'FC mínima': 'FC mínima',
                'Tiempo estimado': 'Tiempo estimado',
                'Desnivel +': 'Desnivel +',
                'Desnivel −': 'Desnivel -',
                'Desnivel + por km': 'Desnivel + por km',
                'Desnivel − por km': 'Desnivel - por km',
                'Cota máxima': 'Cota máxima',
                'Cota mínima': 'Cota mínima',
                'Pendiente media subida': 'Pendiente media subida',
                'Pendiente máx. subida': 'Pendiente máx. subida',
                'Pendiente media bajada': 'Pendiente media bajada',
                'Pendiente máx. bajada': 'Pendiente máx. bajada'
            },
            bands: ['Bajada', 'Llano', 'Subida suave', 'Subida exigente', 'Rampa dura'],
            bandRange: ['-3 % a +3 %', '+3 % a +7 %', '+7 % a +12 %'],
            gpxTimeNote: 'Tiempos y velocidades medidos con las horas del GPX. En movimiento: se descartan las paradas (< 1 km/h aprox.).',
            secHr: 'Frecuencia cardiaca',
            hrZones: ['Z1 Recuperación', 'Z2 Resistencia', 'Z3 Tempo', 'Z4 Umbral', 'Z5 Máximo'],
            hrUnit: 'ppm',
            hrLegend: 'Línea roja: pulso. Línea gris: altitud (sin escala).',
            hrNote: 'Zonas calculadas con una FC máxima de {max} ppm.',
            climbHrHead: 'FC med./máx.',
            diff: {"title": "Dificultad estimada", "levels": ["Muy fácil", "Fácil", "Media", "Dura", "Muy dura"], "tabs": {"hike": "Senderismo", "trail": "Trail", "bike": "Bici"}, "index": "Índice", "steep": "subida > 10 %", "estReal": "Tiempo estimado {est} · tiempo real en movimiento {real} ({pct})", "noEle": "Sin datos de altitud: solo se valora la distancia.", "note": "Estimación provisional según distancia y desnivel, pensada para una preparación física media. No incluye técnica, exposición, altitud ni condiciones."},
            estTimeNote: 'Tiempo estimado a {kmh} km/h{climb}. Estimación orientativa.',
            estClimbPart: ', incluidos {time} por desnivel (+1 h cada {climb} m de subida)',
            secElevation: 'Perfil de elevación',
            secSlopes: 'Reparto de pendientes',
            secStops: 'Paradas ({n} · {sum})',
            stopCols: ['#', 'Km', 'Duración', 'Cota', 'Desde la salida', 'Desde la anterior'],
            stopFoot: 'Paradas de 3 min o más. * Más de 10 min.',
            stopShort: ' Además, {n} {word} ({dur} en total).',
            stopShort1: 'parada corta',
            stopShortN: 'paradas cortas',
            noEleNote: 'Esta ruta no incluye datos de altitud: no hay perfil ni pendientes.',
            secProfile: 'Reparto por perfil',
            secClimbs: 'Subidas destacadas',
            climbCols: ['#', 'Tramo (km)', 'Longitud', 'Desnivel +', 'Pend. media', 'Pend. máx.', 'Cotas (m)'],
            rangeTo: '{a} a {b}',
            secCompareChart: 'Comparativa de rutas',
            secCompareTable: 'Rutas comparadas (diferencias respecto a la activa)',
            cmpCols: ['Ruta', 'Distancia', 'Desn. +', 'Desn. -', 'Tiempo', 'Dif. dist.', 'Dif. tiempo'],
            routeLabel: 'Ruta {n}',
            routeActive: ' (activa)',
            footer: 'Generado con OtroMundo  ·  Página {i} de {n}',
            pdfPrefix: 'OtroMundo-analisis'
        },
        en: {
            locale: 'en-GB',
            headerSub: 'Route Analysis',
            ptsTrack: '{n} track points  ·  {dist}',
            sketchNote: 'Route sketch (map image could not be captured)',
            mapAttrFallback: 'Map: © map data contributors (see Attributions in OtroMundo)',
            mapAttrPrefix: 'Map: ',
            cards: {
                'Distancia': 'Distance',
                'Tiempo total': 'Total time',
                'Tiempo en movimiento': 'Moving time',
                'Velocidad media': 'Average speed',
                'Velocidad en movimiento': 'Moving speed',
                'Velocidad máxima': 'Max speed',
                'FC media': 'Avg. heart rate',
                'FC máxima': 'Max. heart rate',
                'FC mínima': 'Min. heart rate',
                'Tiempo estimado': 'Estimated time',
                'Desnivel +': 'Elevation gain',
                'Desnivel −': 'Elevation loss',
                'Desnivel + por km': 'Gain per km',
                'Desnivel − por km': 'Loss per km',
                'Cota máxima': 'Max elevation',
                'Cota mínima': 'Min elevation',
                'Pendiente media subida': 'Avg. uphill grade',
                'Pendiente máx. subida': 'Max uphill grade',
                'Pendiente media bajada': 'Avg. downhill grade',
                'Pendiente máx. bajada': 'Max downhill grade'
            },
            bands: ['Downhill', 'Flat', 'Gentle climb', 'Steep climb', 'Hard ramp'],
            bandRange: ['-3 % to +3 %', '+3 % to +7 %', '+7 % to +12 %'],
            gpxTimeNote: 'Times and speeds measured from GPX timestamps. Moving: stops (< ~1 km/h) excluded.',
            secHr: 'Heart rate',
            hrZones: ['Z1 Recovery', 'Z2 Endurance', 'Z3 Tempo', 'Z4 Threshold', 'Z5 Maximum'],
            hrUnit: 'bpm',
            hrLegend: 'Red line: heart rate. Grey line: elevation (unscaled).',
            hrNote: 'Zones based on a max. heart rate of {max} bpm.',
            climbHrHead: 'HR avg/max',
            diff: {"title": "Estimated difficulty", "levels": ["Very easy", "Easy", "Moderate", "Hard", "Very hard"], "tabs": {"hike": "Hiking", "trail": "Trail", "bike": "Bike"}, "index": "Index", "steep": "climbing > 10 %", "estReal": "Estimated time {est} · actual moving time {real} ({pct})", "noEle": "No elevation data: only distance is considered.", "note": "Provisional estimate based on distance and elevation, intended for average fitness. Does not include technique, exposure, altitude or conditions."},
            estTimeNote: 'Estimated time at {kmh} km/h{climb}. Approximate estimate.',
            estClimbPart: ', including {time} for climb (+1 h per {climb} m ascent)',
            secElevation: 'Elevation profile',
            secSlopes: 'Gradient breakdown',
            secStops: 'Stops ({n} · {sum})',
            stopCols: ['#', 'Km', 'Duration', 'Elevation', 'From start', 'Since previous'],
            stopFoot: 'Stops of 3 min or more. * Over 10 min.',
            stopShort: ' Plus {n} {word} ({dur} total).',
            stopShort1: 'short stop',
            stopShortN: 'short stops',
            noEleNote: 'This route has no elevation data: no profile or gradient breakdown.',
            secProfile: 'Routing profile breakdown',
            secClimbs: 'Notable climbs',
            climbCols: ['#', 'Segment (km)', 'Length', 'Ascent', 'Avg. grade', 'Max grade', 'Elevation (m)'],
            rangeTo: '{a} to {b}',
            secCompareChart: 'Route comparison',
            secCompareTable: 'Compared routes (differences vs. active)',
            cmpCols: ['Route', 'Distance', 'Ascent', 'Descent', 'Time', 'Dist. diff.', 'Time diff.'],
            routeLabel: 'Route {n}',
            routeActive: ' (active)',
            footer: 'Generated with OtroMundo  ·  Page {i} of {n}',
            pdfPrefix: 'OtroMundo-analysis'
        },
        fr: {
            locale: 'fr-FR',
            headerSub: 'Analyse d’itinéraire',
            ptsTrack: '{n} points de trace  ·  {dist}',
            sketchNote: 'Croquis du parcours (capture de la carte impossible)',
            mapAttrFallback: 'Carte : © contributeurs des fournisseurs de cartes (voir Attributions dans OtroMundo)',
            mapAttrPrefix: 'Carte : ',
            cards: {
                'Distancia': 'Distance',
                'Tiempo total': 'Temps total',
                'Tiempo en movimiento': 'Temps en mouvement',
                'Velocidad media': 'Vitesse moyenne',
                'Velocidad en movimiento': 'Vitesse en mouvement',
                'Velocidad máxima': 'Vitesse maximale',
                'FC media': 'FC moyenne',
                'FC máxima': 'FC maximale',
                'FC mínima': 'FC minimale',
                'Tiempo estimado': 'Temps estimé',
                'Desnivel +': 'Dénivelé +',
                'Desnivel −': 'Dénivelé -',
                'Desnivel + por km': 'Dénivelé + par km',
                'Desnivel − por km': 'Dénivelé - par km',
                'Cota máxima': 'Altitude max.',
                'Cota mínima': 'Altitude min.',
                'Pendiente media subida': 'Pente moy. montée',
                'Pendiente máx. subida': 'Pente max. montée',
                'Pendiente media bajada': 'Pente moy. descente',
                'Pendiente máx. bajada': 'Pente max. descente'
            },
            bands: ['Descente', 'Plat', 'Montée douce', 'Montée exigeante', 'Rampe raide'],
            bandRange: ['-3 % à +3 %', '+3 % à +7 %', '+7 % à +12 %'],
            gpxTimeNote: 'Temps et vitesses mesurés via les horodatages GPX. En mouvement : arrêts (< ~1 km/h) exclus.',
            secHr: 'Fréquence cardiaque',
            hrZones: ['Z1 Récupération', 'Z2 Endurance', 'Z3 Tempo', 'Z4 Seuil', 'Z5 Maximum'],
            hrUnit: 'bpm',
            hrLegend: 'Ligne rouge : pouls. Ligne grise : altitude (sans échelle).',
            hrNote: 'Zones calculées avec une FC maximale de {max} bpm.',
            climbHrHead: 'FC moy./max',
            diff: {"title": "Difficulté estimée", "levels": ["Très facile", "Facile", "Moyenne", "Difficile", "Très difficile"], "tabs": {"hike": "Randonnée", "trail": "Trail", "bike": "Vélo"}, "index": "Indice", "steep": "montée > 10 %", "estReal": "Temps estimé {est} · temps réel en mouvement {real} ({pct})", "noEle": "Pas de données d'altitude : seule la distance est prise en compte.", "note": "Estimation provisoire basée sur la distance et le dénivelé, prévue pour une condition physique moyenne. Ne tient pas compte de la technique, de l'exposition, de l'altitude ni des conditions."},
            estTimeNote: 'Temps estimé à {kmh} km/h{climb}. Estimation indicative.',
            estClimbPart: ', dont {time} pour le dénivelé (+1 h par {climb} m de montée)',
            secElevation: 'Profil altimétrique',
            secSlopes: 'Répartition des pentes',
            secStops: 'Arrêts ({n} · {sum})',
            stopCols: ['#', 'Km', 'Durée', 'Altitude', 'Depuis le départ', 'Depuis le préc.'],
            stopFoot: 'Arrêts de 3 min ou plus. * Plus de 10 min.',
            stopShort: ' De plus, {n} {word} ({dur} au total).',
            stopShort1: 'arrêt court',
            stopShortN: 'arrêts courts',
            noEleNote: 'Cet itinéraire ne contient pas de données d’altitude : aucun profil disponible.',
            secProfile: 'Répartition par profil',
            secClimbs: 'Montées remarquables',
            climbCols: ['#', 'Tronçon (km)', 'Longueur', 'Dénivelé +', 'Pente moy.', 'Pente max.', 'Altitudes (m)'],
            rangeTo: '{a} à {b}',
            secCompareChart: 'Comparaison des itinéraires',
            secCompareTable: 'Itinéraires comparés (écarts par rapport à l’actif)',
            cmpCols: ['Itinéraire', 'Distance', 'Déniv. +', 'Déniv. -', 'Temps', 'Écart dist.', 'Écart temps'],
            routeLabel: 'Itinéraire {n}',
            routeActive: ' (actif)',
            footer: 'Généré avec OtroMundo  ·  Page {i} sur {n}',
            pdfPrefix: 'OtroMundo-analyse'
        },
        de: {
            locale: 'de-DE',
            headerSub: 'Routenanalyse',
            ptsTrack: '{n} Trackpunkte  ·  {dist}',
            sketchNote: 'Routenskizze (Kartenbild konnte nicht erfasst werden)',
            mapAttrFallback: 'Karte: © Mitwirkende der Kartenanbieter (siehe Nachweise in OtroMundo)',
            mapAttrPrefix: 'Karte: ',
            cards: {
                'Distancia': 'Distanz',
                'Tiempo total': 'Gesamtzeit',
                'Tiempo en movimiento': 'Bewegungszeit',
                'Velocidad media': 'Durchschnittsgeschw.',
                'Velocidad en movimiento': 'Geschw. in Bewegung',
                'Velocidad máxima': 'Höchstgeschw.',
                'FC media': 'Mittl. Herzfrequenz',
                'FC máxima': 'Max. Herzfrequenz',
                'FC mínima': 'Min. Herzfrequenz',
                'Tiempo estimado': 'Geschätzte Zeit',
                'Desnivel +': 'Anstieg',
                'Desnivel −': 'Abstieg',
                'Desnivel + por km': 'Anstieg pro km',
                'Desnivel − por km': 'Abstieg pro km',
                'Cota máxima': 'Max. Höhe',
                'Cota mínima': 'Min. Höhe',
                'Pendiente media subida': 'Mittl. Steigung',
                'Pendiente máx. subida': 'Max. Steigung',
                'Pendiente media bajada': 'Mittl. Gefälle',
                'Pendiente máx. bajada': 'Max. Gefälle'
            },
            bands: ['Gefälle', 'Flach', 'Leichter Anstieg', 'Steiler Anstieg', 'Harte Rampe'],
            bandRange: ['-3 % bis +3 %', '+3 % bis +7 %', '+7 % bis +12 %'],
            gpxTimeNote: 'Zeiten und Geschwindigkeiten aus GPX-Zeitstempeln. In Bewegung: Pausen (< ~1 km/h) ausgeschlossen.',
            secHr: 'Herzfrequenz',
            hrZones: ['Z1 Erholung', 'Z2 Grundlage', 'Z3 Tempo', 'Z4 Schwelle', 'Z5 Maximal'],
            hrUnit: 'bpm',
            hrLegend: 'Rote Linie: Puls. Graue Linie: Höhe (ohne Skala).',
            hrNote: 'Zonen berechnet mit einer max. Herzfrequenz von {max} bpm.',
            climbHrHead: 'HF mittl./max',
            diff: {"title": "Geschätzter Schwierigkeitsgrad", "levels": ["Sehr leicht", "Leicht", "Mittel", "Schwer", "Sehr schwer"], "tabs": {"hike": "Wandern", "trail": "Trail", "bike": "Rad"}, "index": "Index", "steep": "Anstieg > 10 %", "estReal": "Geschätzte Zeit {est} · tatsächliche Bewegungszeit {real} ({pct})", "noEle": "Keine Höhendaten: nur die Distanz wird bewertet.", "note": "Vorläufige Schätzung nach Distanz und Höhenmetern, für durchschnittliche Fitness ausgelegt. Ohne Technik, Ausgesetztheit, Höhenlage und Bedingungen."},
            estTimeNote: 'Geschätzte Zeit bei {kmh} km/h{climb}. Richtwert.',
            estClimbPart: ', inkl. {time} für Höhenmeter (+1 Std. pro {climb} m Anstieg)',
            secElevation: 'Höhenprofil',
            secSlopes: 'Steigungsverteilung',
            secStops: 'Pausen ({n} · {sum})',
            stopCols: ['#', 'Km', 'Dauer', 'Höhe', 'Ab Start', 'Seit vorheriger'],
            stopFoot: 'Pausen ab 3 Min. * Über 10 Min.',
            stopShort: ' Zusätzlich {n} {word} ({dur} gesamt).',
            stopShort1: 'kurzer Halt',
            stopShortN: 'kurze Halte',
            noEleNote: 'Diese Route enthält keine Höhendaten: kein Profil verfügbar.',
            secProfile: 'Aufteilung nach Profil',
            secClimbs: 'Markante Anstiege',
            climbCols: ['#', 'Abschnitt (km)', 'Länge', 'Anstieg', 'Mittl. Steig.', 'Max. Steig.', 'Höhen (m)'],
            rangeTo: '{a} bis {b}',
            secCompareChart: 'Routenvergleich',
            secCompareTable: 'Verglichene Routen (Differenz zur aktiven Route)',
            cmpCols: ['Route', 'Distanz', 'Anstieg', 'Abstieg', 'Zeit', 'Dist.-Diff.', 'Zeit-Diff.'],
            routeLabel: 'Route {n}',
            routeActive: ' (aktiv)',
            footer: 'Erstellt mit OtroMundo  ·  Seite {i} von {n}',
            pdfPrefix: 'OtroMundo-analyse'
        },
        pt: {
            locale: 'pt-PT',
            headerSub: 'Análise de Rota',
            ptsTrack: '{n} pontos do trilho  ·  {dist}',
            sketchNote: 'Esboço da rota (não foi possível capturar o mapa)',
            mapAttrFallback: 'Mapa: © colaboradores dos fornecedores de mapas (ver Atribuições no OtroMundo)',
            mapAttrPrefix: 'Mapa: ',
            cards: {
                'Distancia': 'Distância',
                'Tiempo total': 'Tempo total',
                'Tiempo en movimiento': 'Tempo em movimento',
                'Velocidad media': 'Velocidade média',
                'Velocidad en movimiento': 'Velocidade em movimento',
                'Velocidad máxima': 'Velocidade máxima',
                'FC media': 'FC média',
                'FC máxima': 'FC máxima',
                'FC mínima': 'FC mínima',
                'Tiempo estimado': 'Tempo estimado',
                'Desnivel +': 'Desnível +',
                'Desnivel −': 'Desnível -',
                'Desnivel + por km': 'Desnível + por km',
                'Desnivel − por km': 'Desnível - por km',
                'Cota máxima': 'Cota máxima',
                'Cota mínima': 'Cota mínima',
                'Pendiente media subida': 'Inclinação méd. subida',
                'Pendiente máx. subida': 'Inclinação máx. subida',
                'Pendiente media bajada': 'Inclinação méd. descida',
                'Pendiente máx. bajada': 'Inclinação máx. descida'
            },
            bands: ['Descida', 'Plano', 'Subida suave', 'Subida exigente', 'Rampa dura'],
            bandRange: ['-3 % a +3 %', '+3 % a +7 %', '+7 % a +12 %'],
            gpxTimeNote: 'Tempos e velocidades medidos com as horas do GPX. Em movimento: paragens (< ~1 km/h) excluídas.',
            secHr: 'Frequência cardíaca',
            hrZones: ['Z1 Recuperação', 'Z2 Resistência', 'Z3 Tempo', 'Z4 Limiar', 'Z5 Máximo'],
            hrUnit: 'bpm',
            hrLegend: 'Linha vermelha: pulsação. Linha cinzenta: altitude (sem escala).',
            hrNote: 'Zonas calculadas com uma FC máxima de {max} bpm.',
            climbHrHead: 'FC méd./máx.',
            diff: {"title": "Dificuldade estimada", "levels": ["Muito fácil", "Fácil", "Média", "Difícil", "Muito difícil"], "tabs": {"hike": "Caminhada", "trail": "Trail", "bike": "Bicicleta"}, "index": "Índice", "steep": "subida > 10 %", "estReal": "Tempo estimado {est} · tempo real em movimento {real} ({pct})", "noEle": "Sem dados de altitude: só se avalia a distância.", "note": "Estimativa provisória com base na distância e no desnível, pensada para condição física média. Não inclui técnica, exposição, altitude nem condições."},
            estTimeNote: 'Tempo estimado a {kmh} km/h{climb}. Estimativa orientativa.',
            estClimbPart: ', incluindo {time} pelo desnível (+1 h por cada {climb} m de subida)',
            secElevation: 'Perfil de elevação',
            secSlopes: 'Distribuição de inclinações',
            secStops: 'Paragens ({n} · {sum})',
            stopCols: ['#', 'Km', 'Duração', 'Cota', 'Desde a partida', 'Desde a anterior'],
            stopFoot: 'Paragens de 3 min ou mais. * Mais de 10 min.',
            stopShort: ' Além disso, {n} {word} ({dur} no total).',
            stopShort1: 'paragem curta',
            stopShortN: 'paragens curtas',
            noEleNote: 'Esta rota não inclui dados de altitude: sem perfil nem inclinações.',
            secProfile: 'Distribuição por perfil',
            secClimbs: 'Subidas destacadas',
            climbCols: ['#', 'Troço (km)', 'Comprimento', 'Desnível +', 'Incl. média', 'Incl. máx.', 'Cotas (m)'],
            rangeTo: '{a} a {b}',
            secCompareChart: 'Comparação de rotas',
            secCompareTable: 'Rotas comparadas (diferenças face à ativa)',
            cmpCols: ['Rota', 'Distância', 'Desn. +', 'Desn. -', 'Tempo', 'Dif. dist.', 'Dif. tempo'],
            routeLabel: 'Rota {n}',
            routeActive: ' (ativa)',
            footer: 'Gerado com OtroMundo  ·  Página {i} de {n}',
            pdfPrefix: 'OtroMundo-analise'
        },
        it: {
            locale: 'it-IT',
            headerSub: 'Analisi Percorso',
            ptsTrack: '{n} punti traccia  ·  {dist}',
            sketchNote: 'Schizzo del percorso (impossibile catturare la mappa)',
            mapAttrFallback: 'Mappa: © collaboratori dei fornitori di mappe (vedi Attribuzioni in OtroMundo)',
            mapAttrPrefix: 'Mappa: ',
            cards: {
                'Distancia': 'Distanza',
                'Tiempo total': 'Tempo totale',
                'Tiempo en movimiento': 'Tempo in movimento',
                'Velocidad media': 'Velocità media',
                'Velocidad en movimiento': 'Velocità in movimento',
                'Velocidad máxima': 'Velocità massima',
                'FC media': 'FC media',
                'FC máxima': 'FC massima',
                'FC mínima': 'FC minima',
                'Tiempo estimado': 'Tempo stimato',
                'Desnivel +': 'Dislivello +',
                'Desnivel −': 'Dislivello -',
                'Desnivel + por km': 'Dislivello + per km',
                'Desnivel − por km': 'Dislivello - per km',
                'Cota máxima': 'Quota massima',
                'Cota mínima': 'Quota minima',
                'Pendiente media subida': 'Pendenza media salita',
                'Pendiente máx. subida': 'Pendenza max. salita',
                'Pendiente media bajada': 'Pendenza media discesa',
                'Pendiente máx. bajada': 'Pendenza max. discesa'
            },
            bands: ['Discesa', 'Pianura', 'Salita dolce', 'Salita impegnativa', 'Rampa dura'],
            bandRange: ['-3 % a +3 %', '+3 % a +7 %', '+7 % a +12 %'],
            gpxTimeNote: 'Tempi e velocità misurati dagli orari GPX. In movimento: soste (< ~1 km/h) escluse.',
            secHr: 'Frequenza cardiaca',
            hrZones: ['Z1 Recupero', 'Z2 Resistenza', 'Z3 Tempo', 'Z4 Soglia', 'Z5 Massimo'],
            hrUnit: 'bpm',
            hrLegend: 'Linea rossa: battito. Linea grigia: quota (senza scala).',
            hrNote: 'Zone calcolate con una FC massima di {max} bpm.',
            climbHrHead: 'FC med./max',
            diff: {"title": "Difficoltà stimata", "levels": ["Molto facile", "Facile", "Media", "Impegnativa", "Molto impegnativa"], "tabs": {"hike": "Escursionismo", "trail": "Trail", "bike": "Bici"}, "index": "Indice", "steep": "salita > 10 %", "estReal": "Tempo stimato {est} · tempo reale in movimento {real} ({pct})", "noEle": "Nessun dato di quota: si valuta solo la distanza.", "note": "Stima provvisoria basata su distanza e dislivello, pensata per una preparazione media. Non include tecnica, esposizione, quota né condizioni."},
            estTimeNote: 'Tempo stimato a {kmh} km/h{climb}. Stima indicativa.',
            estClimbPart: ', inclusi {time} per il dislivello (+1 h ogni {climb} m di salita)',
            secElevation: 'Profilo altimetrico',
            secSlopes: 'Ripartizione pendenze',
            secStops: 'Soste ({n} · {sum})',
            stopCols: ['#', 'Km', 'Durata', 'Quota', 'Dalla partenza', 'Dalla precedente'],
            stopFoot: 'Soste di 3 min o più. * Oltre 10 min.',
            stopShort: ' Inoltre, {n} {word} ({dur} in totale).',
            stopShort1: 'sosta breve',
            stopShortN: 'soste brevi',
            noEleNote: 'Questo percorso non contiene dati di altitudine: nessun profilo disponibile.',
            secProfile: 'Ripartizione per profilo',
            secClimbs: 'Salite principali',
            climbCols: ['#', 'Tratto (km)', 'Lunghezza', 'Dislivello +', 'Pend. media', 'Pend. max.', 'Quote (m)'],
            rangeTo: '{a} a {b}',
            secCompareChart: 'Confronto percorsi',
            secCompareTable: 'Percorsi confrontati (differenze rispetto all’attivo)',
            cmpCols: ['Percorso', 'Distanza', 'Disl. +', 'Disl. -', 'Tempo', 'Diff. dist.', 'Diff. tempo'],
            routeLabel: 'Percorso {n}',
            routeActive: ' (attivo)',
            footer: 'Generato con OtroMundo  ·  Pagina {i} di {n}',
            pdfPrefix: 'OtroMundo-analisi'
        }
    };

    function detectPdfLang(override) {
        if (override && override !== 'auto' && PDF_I18N[override]) return override;
        const candidates = [];
        try {
            const urlLang = new URLSearchParams(location.search).get('lang');
            if (urlLang) candidates.push(urlLang);
        } catch (_) {}
        const htmlLang = document.documentElement && document.documentElement.lang;
        // Si el navegador tradujo la página, <html lang="..."> cambia de "es" al idioma destino (p. ej. "en", "fr", "de").
        if (htmlLang && !/^es\b/i.test(htmlLang)) candidates.push(htmlLang);
        if (Array.isArray(navigator.languages)) candidates.push(...navigator.languages);
        if (navigator.language) candidates.push(navigator.language);
        if (htmlLang) candidates.push(htmlLang);
        for (const raw of candidates) {
            const code = String(raw || '').trim().toLowerCase().slice(0, 2);
            if (PDF_I18N[code]) return code;
        }
        return 'es';
    }

    function fmtTpl(tpl, vars) {
        return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => (vars && vars[k] != null ? vars[k] : ''));
    }

    // Tarjeta para compartir: etiquetas cortas en los mismos 6 idiomas del PDF (el idioma sale de _resolvePdfLang()).
    const CARD_I18N = {
        es: { route: 'Ruta', dist: 'Distancia', gain: 'Desnivel +', loss: 'Desnivel −', maxEle: 'Cota máx.', time: 'En movimiento', speed: 'Vel. media', pace: 'Ritmo medio', hr: 'FC media', pow: 'Potencia media' },
        en: { route: 'Route', dist: 'Distance', gain: 'Elevation gain', loss: 'Elevation loss', maxEle: 'Max. elevation', time: 'Moving time', speed: 'Avg. speed', pace: 'Avg. pace', hr: 'Avg. HR', pow: 'Avg. power' },
        fr: { route: 'Itinéraire', dist: 'Distance', gain: 'Dénivelé +', loss: 'Dénivelé −', maxEle: 'Alt. max.', time: 'En mouvement', speed: 'Vit. moy.', pace: 'Allure moy.', hr: 'FC moy.', pow: 'Puissance moy.' },
        de: { route: 'Route', dist: 'Distanz', gain: 'Anstieg', loss: 'Abstieg', maxEle: 'Höchster Punkt', time: 'Bewegungszeit', speed: 'Mittl. Tempo', pace: 'Mittl. Pace', hr: 'Mittl. HF', pow: 'Mittl. Leistung' },
        pt: { route: 'Rota', dist: 'Distância', gain: 'Desnível +', loss: 'Desnível −', maxEle: 'Cota máx.', time: 'Em movimento', speed: 'Vel. média', pace: 'Ritmo médio', hr: 'FC média', pow: 'Potência média' },
        it: { route: 'Percorso', dist: 'Distanza', gain: 'Dislivello +', loss: 'Dislivello −', maxEle: 'Quota max.', time: 'In movimento', speed: 'Vel. media', pace: 'Ritmo medio', hr: 'FC media', pow: 'Potenza media' }
    };
    // Formatos de la tarjeta (px). top/bottom: fracción de la altura que se deja libre arriba (título) y abajo (datos) al reencuadrar el mapa.
    const CARD_FORMATS = { '4:5': { w: 1080, h: 1350, top: 0.17, bottom: 0.40 }, '1:1': { w: 1080, h: 1080, top: 0.17, bottom: 0.37 } };
    const CARD_KEY = 'otromundo_orux_card';
    const CARD_FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
    const CARD_PRIVACY_M = 200;   // metros que se ocultan al principio y al final del track

    // Ritmos rápidos para tracks importados (km/h).
    // 'climb' = metros de subida que cuestan 1 hora extra. A pie es la regla de Naismith (600 m/h);
    // para los demás ritmos son valores orientativos.
    const PACES = [
        { label: 'Senderismo', kmh: 4,  climb: 600 },
        { label: 'Trail',      kmh: 8,  climb: 900 },
        { label: 'MTB',        kmh: 14, climb: 1200 },
        { label: 'Carretera',  kmh: 22, climb: 1500 }
    ];

    // jsPDF se carga bajo demanda la primera vez que se pulsa "PDF". Para uso sin conexión, descárgalo,
    // súbelo junto a la app (p. ej. './jspdf.umd.min.js') y cambia esta ruta; o añade la URL a la caché de sw.js.
    const JSPDF_URL = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';

    // Detección de subidas destacadas.
    const CLIMB_MIN_GAIN = 40;  // m de desnivel mínimo
    const CLIMB_MIN_AVG = 2.5;  // % de pendiente media mínima (los puertos con descansillos bajan la media)
    const CLIMB_DROP = 15;      // una bajada de este tamaño desde la cima cierra la subida
    const CLIMB_MAX_LIST = 8;
    const MOVING_MIN_MS = 0.25;  // m/s (~0,9 km/h): por debajo se considera parado (calibrado con un track real de Orux: 1h35 / 15,97 km/h)
    const STOP_MIN_S = 180;     // una parada se lista a partir de 3 min (las de >10 min se resaltan)
    // Frecuencia cardiaca (ppm). Valores fuera de 30–250 se descartan; zonas por % de la FC máxima.
    const HR_MIN_VALID = 30, HR_MAX_VALID = 250, HR_DEFAULT_MAX = 190;
    // Sensores que se escriben en el KMZ (nombres acordados con José): [nombre, clave del planner, tipo]
    const SENSOR_KMZ = [['heartrate', 'hr', 'int'], ['cadence', 'cad', 'int'], ['power', 'pow', 'int'], ['temperature', 'temp', 'float']];
    const HR_ZONE_COLORS = ['#64b5f6', '#66bb6a', '#ffee58', '#ffa726', '#ef5350'];
    const HR_COLOR = '#ff4081';                 // curva de pulso sobre el perfil
    // Icono SVG de ui-icons/ (máscara: toma el color del texto). Las clases .oxi se definen en _injectStyles.
    const ico = (n) => `<i class="oxi oxi-${n}" aria-hidden="true"></i>`;
    // Dentro de una gráfica SVG no vale la máscara: trazado de ui-icons/fi-rr-heart.svg
    const HEART_PATH = 'M17.5,1.917a6.4,6.4,0,0,0-5.5,3.3,6.4,6.4,0,0,0-5.5-3.3A6.8,6.8,0,0,0,0,8.967c0,4.547,4.786,9.513,8.8,12.88a4.974,4.974,0,0,0,6.4,0C19.214,18.48,24,13.514,24,8.967A6.8,6.8,0,0,0,17.5,1.917Zm-3.585,18.4a2.973,2.973,0,0,1-3.83,0C4.947,16.006,2,11.87,2,8.967a4.8,4.8,0,0,1,4.5-5.05A4.8,4.8,0,0,1,11,8.967a1,1,0,0,0,2,0,4.8,4.8,0,0,1,4.5-5.05A4.8,4.8,0,0,1,22,8.967C22,11.87,19.053,16.006,13.915,20.313Z';
    const WEIGHT_KEY = 'otromundo_orux_weight';   // peso (kg) para la estimación de calorías
    const SPEED_COLORS = ['#757575', '#3b82f6', '#22d3ee', '#4ade80', '#facc15', '#ef4444'];   // parado, lento … rápido
    const HR_KEY = 'otromundo_orux_hrmax';      // FC máxima elegida por el usuario
    const hrZoneOf = (v, M) => { const f = v / M; return f < 0.6 ? 0 : f < 0.7 ? 1 : f < 0.8 ? 2 : f < 0.9 ? 3 : 4; };
    const VMAX_WINDOW_S = 20;   // la velocidad máxima se mide en ventanas de ≥20 s para no contar saltos del GPS (con 20 s coincide con la de Orux: 35,54 vs 35,51 km/h)

    const ALT_COLORS = ['#ff9800', '#ab47bc', '#4caf50']; // mismos que las alternativas del mapa
    const ACCENT = '#ff3b30';      // rojo OruxMaps
    const ACCENT_RGB = '255,59,48';
    const TRAIL_COLOR = '#00e5ff'; // estela recorrida: cian para destacar sobre el track rojo
    const LOGO_URL = './ui-icons/logo_rojo.png';
    const PDF_LOGO_URL = './ui-icons/otromundorojo.png';   // logo de la cabecera del PDF
    const SLOPE_HALF_WINDOW_M = 20; // ventana móvil total ≈ 40 m (20 atrás + 20 adelante)
    const PLAY_SPEEDS = [1, 2, 4, 8];
    const SIDE_MQ = '(orientation: landscape) and (max-height: 560px)'; // móvil apaisado: el panel pasa a un lateral
    const PANEL_HEIGHTS = ['calc(62px + env(safe-area-inset-bottom,0px))', '50dvh', '86dvh'];
    // Velocidad de la reproducción a 1×: proporcional a la longitud del track (así una ruta de 60 km no va a un ritmo
    // desproporcionado respecto a una de 8 km), con un mínimo y un máximo de duración.
    const PLAY_M_PER_SEC = 80;     // metros de track recorridos por segundo a 1×
    const PLAY_MIN_SEC = 45;       // duración mínima a 1× (tracks cortos)
    const PLAY_MAX_SEC = 240;      // duración máxima a 1× (tracks muy largos)
    const PLAY_REAL_X = 60;        // modo tiempo real: 1× = 60 veces el tiempo real (con los mismos mínimos/máximos de duración)
    const PLAY_STOP_KEEP_MS = 5 * 60 * 1000; // en modo tiempo real, las paradas largas se comprimen a como mucho 5 min de pista

    // ---- Utilidades -------------------------------------------------------------
    const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
    // Las fuentes estándar de jsPDF (Helvetica) solo cubren Latin-1: se sustituyen los símbolos que no incluye.
    const pdfText = (s) => String(s == null ? '' : s)
        .replace(/[\u2212\u2013\u2014]/g, '-').replace(/\u2248/g, '~').replace(/\u2192/g, '>').replace(/[\u25b2\u25bc\u25cf]/g, '')
        .replace(/[\u00a0\u202f\u2009]/g, ' ')
        .replace(/\u0153/g, 'oe').replace(/\u0152/g, 'OE').replace(/\u0142/g, 'l').replace(/\u0141/g, 'L').replace(/\u0111/g, 'd').replace(/\u0110/g, 'D')
        .replace(/[\u0100-\u024f\u1e00-\u1eff]/g, (c) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))   // ą → a, č → c…
        .replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff\u2018\u2019\u201c\u201d\u2026\u20ac\u2022]+ ?/g, '');
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
    const comma = (str) => String(str).replace('.', ',');
    const fmtKm = (m) => comma((m / 1000 < 10 ? m / 1000 : Math.round(m / 100) / 10).toFixed(m / 1000 < 10 ? 2 : 1)) + ' km';
    const fmtM = (v) => Math.round(v).toLocaleString('es-ES') + ' m';
    const fmtPct = (v, sign) => (sign && v > 0.05 ? '+' : '') + comma(v.toFixed(1)) + ' %';
    const fmtTime = (sec) => {
        const mins = Math.round(sec / 60);
        return mins >= 60 ? `${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m` : `${Math.max(1, mins)}m`;
    };
    // Duración con segundos para las tablas del PDF: "45s", "4m 05s", "1h 02m".
    const fmtDur = (sec) => {
        const s = Math.round(sec);
        if (s < 60) return `${Math.max(1, s)}s`;
        return s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : fmtTime(s);
    };
    const timeToMin = (str) => {
        if (typeof str !== 'string') return NaN;
        const h = /(\d+)\s*h/.exec(str), m = /(\d+)\s*m/.exec(str);
        if (!h && !m) return NaN;
        return (h ? parseInt(h[1], 10) * 60 : 0) + (m ? parseInt(m[1], 10) : 0);
    };
    const fmtMinDelta = (d) => {
        if (!isFinite(d)) return '';
        if (d === 0) return '±0m';
        const a = Math.abs(d);
        const t = a >= 60 ? `${Math.floor(a / 60)}h ${String(a % 60).padStart(2, '0')}m` : `${a}m`;
        return (d > 0 ? '+' : '−') + t;
    };
    const deltaSpan = (txt, bad) => txt
        ? `<span class="ox-delta ${bad === 0 ? '' : bad > 0 ? 'ox-worse' : 'ox-better'}">${txt}</span>` : '';

    function haversine(lng1, lat1, lng2, lat2) {
        const R = 6371000, r = Math.PI / 180;
        const dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
    }
    // Último índice con arr[i] <= x (0 si x es menor que todos).
    function floorIdx(arr, x) {
        let lo = 0, hi = arr.length - 1;
        if (x < arr[0]) return 0;
        while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (arr[mid] <= x) lo = mid; else hi = mid - 1; }
        return lo;
    }
    // Primer índice con arr[i] >= x (último si ninguno).
    function ceilIdx(arr, x) {
        let lo = 0, hi = arr.length - 1;
        if (x > arr[hi]) return hi;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid] >= x) hi = mid; else lo = mid + 1; }
        return lo;
    }
    function fmtPace(v) { // v en m/s -> "5:12 min/km"
        let sec = Math.round(1000 / v);
        if (!isFinite(sec) || sec > 5999) return '—';
        return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ' min/km';
    }

    function niceStep(range) {
        if (!(range > 0)) return 1;
        const pow = Math.pow(10, Math.floor(Math.log10(range)));
        const f = range / pow;
        return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * pow;
    }

    // ==========================================================================
    // ---- Altitud desde un modelo digital del terreno (DEM): teselas Terrarium de Mapterhorn ----------------
    const DEM_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
    const DEM_MAXTILES = 64;
    async function sampleDem(coords, onProgress) {
        const n = coords.length, TS = 512;
        const tileOf = (z, lng, lat) => {
            const k = Math.pow(2, z), r = lat * Math.PI / 180;
            return [(lng + 180) / 360 * k, (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * k];
        };
        let z = 12, tiles;
        for (; z >= 6; z--) {
            tiles = new Map();
            for (let i = 0; i < n; i++) {
                const [fx, fy] = tileOf(z, coords[i][0], coords[i][1]);
                const key = Math.floor(fx) + '/' + Math.floor(fy);
                if (!tiles.has(key)) tiles.set(key, null);
            }
            if (tiles.size <= DEM_MAXTILES) break;
        }
        const keys = Array.from(tiles.keys());
        let done = 0, next = 0;
        const worker = async () => {
            while (next < keys.length) {
                const key = keys[next++], [x, y] = key.split('/');
                const res = await fetch(DEM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y));
                if (!res.ok) throw new Error('El servicio de altitudes no responde (' + res.status + ')');
                const bmp = await createImageBitmap(await res.blob());
                const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
                const cx = cv.getContext('2d', { willReadFrequently: true });
                cx.drawImage(bmp, 0, 0);
                tiles.set(key, { d: cx.getImageData(0, 0, bmp.width, bmp.height).data, w: bmp.width, h: bmp.height });
                done++; if (onProgress) onProgress(done, keys.length);
            }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
        const out = new Array(n);
        for (let i = 0; i < n; i++) {
            const [fx, fy] = tileOf(z, coords[i][0], coords[i][1]);
            const t = tiles.get(Math.floor(fx) + '/' + Math.floor(fy));
            const px = (fx - Math.floor(fx)) * t.w - 0.5, py = (fy - Math.floor(fy)) * t.h - 0.5;
            const x0 = Math.max(0, Math.min(t.w - 1, Math.floor(px))), y0 = Math.max(0, Math.min(t.h - 1, Math.floor(py)));
            const x1 = Math.min(t.w - 1, x0 + 1), y1 = Math.min(t.h - 1, y0 + 1);
            const ax = Math.max(0, Math.min(1, px - x0)), ay = Math.max(0, Math.min(1, py - y0));
            const h = (xx, yy) => { const o = (yy * t.w + xx) * 4; return t.d[o] * 256 + t.d[o + 1] + t.d[o + 2] / 256 - 32768; };
            out[i] = (h(x0, y0) * (1 - ax) + h(x1, y0) * ax) * (1 - ay) + (h(x0, y1) * (1 - ax) + h(x1, y1) * ax) * ay;
        }
        return out;
    }

    class OruxAnalyzerEngine {
        constructor(planner) {
            this.planner = planner;
            this.isOpen = false;
            this._prev = null;
            this._tab = 'profile';
            this._paceKmh = PACES[0].kmh;
            try { this._fillOn = localStorage.getItem('ox-fill') !== '0'; } catch (_) { this._fillOn = true; }
            this._colorMode = '';      // color del track en el mapa: '' | 'slope' | 'hr' | 'speed'
            this._kmMarks = false;
            try { this._hrChart = localStorage.getItem('otromundo_orux_hrchart') !== '0'; } catch (_) { this._hrChart = true; }
            this._unitPref = 'auto';   // 'auto' | 'pace' (min/km) | 'speed' (km/h)
            this._segMode = 'climbs';  // pestaña Subidas: 'climbs' | 'descents' | 'km'
            this._kmStep = null;       // null = automático
            this._selectedSeg = null;
            this._scrubberMarker = null;
            this._markerOnMap = false;
            this._playing = false;
            this._playRaf = null;
            this._playLastTs = 0;
            this._playDist = 0;
            this._playSpeedIdx = 0;
            this._followCamera = false;
            this._measure = false;
            this._range = null;
            this._rangeDragging = false;
            this._rangeHlTs = 0;
            this._selectedClimb = null;
            this._hidden = [];
            this._cursorLayerPrev = null;
            this._profileCache = new WeakMap();
            this._prof = null;
            this._ptIdx = [];
            this._geo = null;
            this._resizeObs = null;
            this._lastSize = '';
            this._onKey = (e) => { if (e.key === 'Escape' && this.isOpen) this.close(); };
            this._onMapMoveHide = () => { if (this.isOpen) this._hideCursorStuff(); };
            this._onMapDrag = () => {
                if (this._followCamera) {
                    this._followCamera = false;
                    const btn = document.getElementById('ox-btn-follow');
                    if (btn) btn.classList.remove('active');
                }
            };
        }

        // ---------------------------------------------------------------- abrir / cerrar
        open() {
            const p = this.planner, map = window.map;
            const cd = p.currentRouteData;
            if (!cd || !cd.coordinates || cd.coordinates.length < 2) {
                p.showToast('No hay ningún track que analizar');
                return;
            }
            if (this.isOpen || !map) return;

            this._prev = {
                center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(),
                isTouchAddEnabled: p.isTouchAddEnabled, isGraphOpen: p.isGraphOpen
            };
            this.isOpen = true;
            this._injectStyles();
            document.body.classList.add('ox-analysis-mode');
            this._ensureDom();
            this._updateHeaderBrand();
            this._hideEditingUI();

            // El DEM calculado solo vale para el mismo track.
            if (this._dem && cd.coordinates !== this._dem.src && cd.coordinates !== this._dem.nc) { this._dem = null; this._elevBase = null; }
            this._demWarnOff = false;
            this._tab = 'profile';
            this._selectedSeg = null;
            this._playDist = 0;
            this._followCamera = false;
            this._measure = false;
            this._range = null;
            this._selectedClimb = null;
            this._refreshData();

            this._topbar.style.display = 'flex';
            this._panel.style.display = 'flex';
            try { const v = parseInt(localStorage.getItem('otromundo_orux_panel'), 10); this._panelState = (v === 0 || v === 1 || v === 2) ? v : 1; } catch (_) { this._panelState = 1; }
            try { this._pace = localStorage.getItem('otromundo_orux_pace') === 'time' ? 'time' : 'dist'; } catch (_) { this._pace = 'dist'; }
            this._setTop();
            this._applyPanelState(false);
            this._mq = window.matchMedia ? window.matchMedia(SIDE_MQ) : null;
            this._mqFn = () => this._onPanelResize();
            if (this._mq && this._mq.addEventListener) this._mq.addEventListener('change', this._mqFn);
            this._render();
            // Espera al reflow para medir bien topbar/panel (iOS/PWA con dvh y safe-area).
            requestAnimationFrame(() => { if (this.isOpen) this.fitRoute(); });
            document.addEventListener('keydown', this._onKey);
            map.on('dragstart', this._onMapDrag);
            ['move', 'moveend', 'styledata'].forEach((ev) => map.on(ev, this._onMapMoveHide));
            try { this._extrasOpen(map); } catch (e) { console.warn('OruxAnalyzer: extras del mapa', e); }
        }

        close() {
            if (!this.isOpen) return;
            this.isOpen = false;
            document.body.classList.remove('ox-analysis-mode');
            const p = this.planner, map = window.map;

            this._stopPlay();
            this._wakeOff();
            if (this._mq && this._mq.removeEventListener) this._mq.removeEventListener('change', this._mqFn);
            this._mq = null;
            this._closePdfBar();
            this._closeShareCard();
            this._closeZoom(false);
            this._playDist = 0;
            this._followCamera = false;
            this._measure = false;
            this._range = null;
            this._rangeDragging = false;
            try { this._extrasClose(map); } catch (e) { /* ignorar */ }
            this._clearScrubber();
            this._removeHighlight();
            this._clearCmp(); this._cmp = null;
            document.removeEventListener('keydown', this._onKey);
            if (map) {
                map.off('dragstart', this._onMapDrag);
                ['move', 'moveend', 'styledata'].forEach((ev) => map.off(ev, this._onMapMoveHide));
            }
            if (this._resizeObs) { this._resizeObs.disconnect(); this._resizeObs = null; }

            if (this._topbar) this._topbar.style.display = 'none';
            if (this._panel) { this._panel.style.display = 'none'; this._panel.querySelector('#ox-body').innerHTML = ''; }

            this._hidden.forEach(({ el, display }) => { el.style.display = display; delete el.dataset.oxHid; });
            this._hidden = [];
            this._restoreCursorHelper();

            if (this._prev) {
                p.isTouchAddEnabled = this._prev.isTouchAddEnabled;
                if (typeof p.updateMarkersDraggableState === 'function') p.updateMarkersDraggableState();
                if (map) {
                    map.stop();
                    map.easeTo({
                        center: this._prev.center, zoom: this._prev.zoom,
                        pitch: this._prev.pitch, bearing: this._prev.bearing,
                        padding: { top: 0, bottom: 0, left: 0, right: 0 },
                        duration: 400
                    });
                }
            }
            this._prev = null;
            if (typeof this.onClose === 'function') { try { this.onClose(); } catch (e) { console.warn('OruxAnalyzer: onClose falló', e); } }
        }

        // Encuadra toda la ruta en la mitad superior (sin redimensionar el <div id="map">).
        fitRoute() {
            const map = window.map, coords = this.planner.currentRouteData?.coordinates;
            if (!map || !coords || coords.length < 2) return;
            this._fitCoords(coords);
        }

        _side() { return !!(window.matchMedia && window.matchMedia(SIDE_MQ).matches); }

        // Márgenes del mapa según dónde esté el panel (abajo, o a la derecha en apaisado).
        _pad(extra) {
            const top = (this._topbar ? this._topbar.offsetHeight : 48) + extra;
            if (this._side()) return { top, bottom: extra, left: extra, right: (this._panel ? this._panel.offsetWidth : Math.round(window.innerWidth * 0.46)) + extra };
            return { top, bottom: (this._panel ? this._panel.offsetHeight : Math.round(window.innerHeight * 0.5)) + extra, left: extra, right: extra };
        }

        _setTop() {
            const h = this._topbar ? this._topbar.offsetHeight : 56;
            document.documentElement.style.setProperty('--ox-top', h + 'px');
        }

        // ---- Persiana: 0 = cerrada (solo cápsula), 1 = media, 2 = alta ----
        _applyPanelState(animate) {
            const p = this._panel; if (!p) return;
            p.classList.toggle('ox-drag', false);
            p.classList.toggle('ox-collapsed', this._panelState === 0);
            p.style.setProperty('--ox-ph', PANEL_HEIGHTS[this._panelState]);
            const prof = this._prof, txt = document.getElementById('ox-mini-txt');
            if (txt && prof && !txt.dataset.live) txt.textContent = `${fmtKm(prof.total)}` + (prof.hasEle ? ` · +${Math.round(prof.gain)} m / -${Math.round(prof.loss)} m` : '');
            clearTimeout(this._panelTimer);
            this._panelTimer = setTimeout(() => this._onPanelResize(), animate ? 260 : 0);
        }

        _setPanelState(n, persist = true) {
            this._panelState = n;
            if (persist) { try { localStorage.setItem('otromundo_orux_panel', String(n)); } catch (_) { /* sin almacenamiento */ } }
            this._applyPanelState(true);
        }

        _onPanelResize() {
            if (!this.isOpen) return;
            this._setTop();
            try { this.refreshSlopeLayer(); } catch (_) { /* ignorar */ }
            const bar = document.getElementById('ox-pdf-bar');
            if (bar && !this._side()) bar.style.bottom = ((this._panel ? this._panel.offsetHeight : 0) + 10) + 'px';
            if (this._card) this._card.style.top = ((this._topbar ? this._topbar.offsetHeight : 52) + 10) + 'px';
            if (!this._followCamera) this.fitRoute();
        }

        _initPanelDrag() {
            const grip = this._panel.querySelector('#ox-grip');
            const mini = this._panel.querySelector('#ox-mini-play');
            let drag = null;
            const bounds = () => [62 + 10, Math.round(window.innerHeight * 0.5), Math.round(window.innerHeight * 0.86)];
            grip.addEventListener('pointerdown', (e) => {
                if (this._side()) return;
                drag = { y: e.clientY, h: this._panel.offsetHeight, moved: false };
                try { grip.setPointerCapture(e.pointerId); } catch (_) { /* ignorar */ }
                this._panel.classList.add('ox-drag');
            });
            grip.addEventListener('pointermove', (e) => {
                if (!drag) return;
                const dy = drag.y - e.clientY;
                if (Math.abs(dy) > 6) drag.moved = true;
                const h = Math.max(56, Math.min(Math.round(window.innerHeight * 0.9), drag.h + dy));
                this._panel.style.setProperty('--ox-ph', h + 'px');
            });
            const end = (e) => {
                if (!drag) return;
                const d = drag; drag = null;
                this._panel.classList.remove('ox-drag');
                if (!d.moved) { this._setPanelState(this._panelState === 0 ? 1 : 0); return; }
                const h = this._panel.offsetHeight, b = bounds();
                let n = 0, best = Infinity;
                b.forEach((v, i) => { const dd = Math.abs(v - h); if (dd < best) { best = dd; n = i; } });
                const dy = d.y - (e && e.clientY != null ? e.clientY : d.y);
                if (Math.abs(dy) >= 40 && n === this._panelState) n = Math.max(0, Math.min(2, this._panelState + (dy > 0 ? 1 : -1))); // gesto rápido: al menos un escalón
                this._setPanelState(n);
            };
            grip.addEventListener('pointerup', end);
            grip.addEventListener('pointercancel', end);
            mini.addEventListener('click', () => { if (this._playing) this._stopPlay(); else this._startPlay(); });
        }

        // ---- Pantalla encendida durante Play / Seguir ----
        async _wakeOn() {
            try {
                if (!('wakeLock' in navigator) || this._wake) return;
                this._wake = await navigator.wakeLock.request('screen');
                this._wake.addEventListener('release', () => { this._wake = null; });
                if (!this._wakeVis) {
                    this._wakeVis = () => { if (document.visibilityState === 'visible' && this.isOpen && (this._playing || this._followCamera)) this._wakeOn(); };
                    document.addEventListener('visibilitychange', this._wakeVis);
                }
            } catch (e) { /* no disponible o denegado */ }
        }

        _wakeOff() {
            try { if (this._wake) this._wake.release(); } catch (_) { /* ignorar */ }
            this._wake = null;
            if (this._wakeVis) { document.removeEventListener('visibilitychange', this._wakeVis); this._wakeVis = null; }
        }

        _fitCoords(coords) {
            const map = window.map;
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const c of coords) {
                if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0];
                if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1];
            }
            try {
                map.stop();
                map.fitBounds([[minX, minY], [maxX, maxY]], {
                    padding: this._pad(32),
                    maxZoom: 17, duration: 500
                });
            } catch (e) { console.warn('RouteStats: fitBounds falló', e); }
        }

        // ---------------------------------------------------------------- congelar edición
        _hideEl(el) {
            if (!el || el.dataset.oxHid) return;
            el.dataset.oxHid = '1';
            this._hidden.push({ el, display: el.style.display });
            el.style.display = 'none';
        }

        _hideEditingUI() {
            ['route-planner-bottom-panel', 'planner-zoom-controls', 'planner-btn-touch-lock',
             'map-center-cursor', 'top-left-banner'].forEach((id) => this._hideEl(document.getElementById(id)));
            this._hideAuxMarkers();
            this._hideCursorHelper();
        }

        // Línea discontinua negra del último punto al centro del mapa (cursor-helper-layer).
        _hideCursorHelper() {
            const map = window.map;
            if (!map || !map.getLayer || !map.getLayer('cursor-helper-layer')) return;
            if (this._cursorLayerPrev == null) this._cursorLayerPrev = map.getLayoutProperty('cursor-helper-layer', 'visibility') || 'visible';
            map.setLayoutProperty('cursor-helper-layer', 'visibility', 'none');
        }

        // El planificador repinta la goma en cada 'move' y la CREA de nuevo (visible) si la capa aún no existía al abrir
        // el análisis o si el estilo se recargó. Este manejador, registrado después del suyo, la vuelve a ocultar.
        _hideCursorStuff() {
            this._hideCursorHelper();
            const m = this.planner._cursorMarker;
            const el = m && typeof m.getElement === 'function' ? m.getElement() : null;
            if (el) { this._hideEl(el); el.style.display = 'none'; }
        }

        _restoreCursorHelper() {
            const map = window.map;
            if (map && map.getLayer && map.getLayer('cursor-helper-layer') && this._cursorLayerPrev != null) {
                map.setLayoutProperty('cursor-helper-layer', 'visibility', this._cursorLayerPrev);
            }
            this._cursorLayerPrev = null;
        }

        // Oculta botones flotantes sueltos (✓ de acciones, info, 3D, GPS...).
        _hideAuxMarkers() {
            const p = this.planner;
            [].concat(p._minMaxMarkers || [], p._segmentMarkers || [], p._cursorMarker || []).forEach((m) => {
                const el = m && typeof m.getElement === 'function' ? m.getElement() : m;
                if (el && el.style) this._hideEl(el);
            });
        }

        // ---------------------------------------------------------------- datos
        _refreshData() {
            const coords = this.planner.currentRouteData.coordinates;
            this._prof = this._getProfile(coords);
            this._ptIdx = this._pointIndexes(coords, this._prof);
        }

        _activeRoute() {
            return this.planner.routesList[this.planner.currentRouteIndex] || null;
        }

        _getProfile(coords) {
            let prof = this._profileCache.get(coords);
            if (!prof) { prof = this._buildProfile(coords); this._profileCache.set(coords, prof); }
            return prof;
        }

        // Distancias acumuladas, altitud (rellenando huecos), pendiente suavizada (ventana ~40 m) y estadísticas.
        _buildProfile(coords) {
            const n = coords.length;
            const dist = new Float64Array(n);
            const ele = new Array(n);
            let hasEle = false;
            for (let i = 0; i < n; i++) {
                const z = coords[i][2];
                ele[i] = Number.isFinite(z) ? z : null;
                if (ele[i] !== null) hasEle = true;
                if (i > 0) dist[i] = dist[i - 1] + haversine(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
            }
            if (hasEle) {
                let last = -1;
                for (let i = 0; i < n; i++) {
                    if (ele[i] === null) continue;
                    if (last === -1) { for (let k = 0; k < i; k++) ele[k] = ele[i]; }
                    else if (i - last > 1) {
                        const span = dist[i] - dist[last] || 1;
                        for (let k = last + 1; k < i; k++) ele[k] = ele[last] + (ele[i] - ele[last]) * ((dist[k] - dist[last]) / span);
                    }
                    last = i;
                }
                for (let k = last + 1; k < n; k++) ele[k] = ele[last];
            } else {
                ele.fill(0);
            }

            const slope = new Float64Array(n);
            for (let i = 0; i < n; i++) {
                const a = floorIdx(dist, dist[i] - SLOPE_HALF_WINDOW_M);
                const b = ceilIdx(dist, dist[i] + SLOPE_HALF_WINDOW_M);
                const span = dist[b] - dist[a];
                slope[i] = span >= 10 ? ((ele[b] - ele[a]) / span) * 100 : 0;
            }

            let min = Infinity, max = -Infinity, minI = 0, maxI = 0;
            for (let i = 0; i < n; i++) {
                if (ele[i] < min) { min = ele[i]; minI = i; }
                if (ele[i] > max) { max = ele[i]; maxI = i; }
            }

            const bandM = [0, 0, 0, 0, 0];
            let upDz = 0, upLen = 0, downDz = 0, downLen = 0, maxUp = 0, maxDown = 0;
            for (let i = 0; i < n - 1; i++) {
                const len = dist[i + 1] - dist[i];
                const s = (slope[i] + slope[i + 1]) / 2;
                bandM[bandOf(s)] += len;
                if (s >= 1) { upDz += ele[i + 1] - ele[i]; upLen += len; }
                else if (s <= -1) { downDz += ele[i + 1] - ele[i]; downLen += len; }
                if (slope[i] > maxUp) maxUp = slope[i];
                if (slope[i] < maxDown) maxDown = slope[i];
            }
            const gl = this._gainLoss(ele, 0, n - 1, 3);

            return {
                coords, n, dist, ele, slope, hasEle, total: dist[n - 1], min, max, minI, maxI,
                gain: gl.up, loss: gl.down, bandM,
                avgUp: upLen ? (upDz / upLen) * 100 : 0, avgDown: downLen ? (downDz / downLen) * 100 : 0,
                maxUp, maxDown
            };
        }

        // ---------------------------------------------------------------- calidad de los datos
        _quality() {
            const prof = this._prof; if (!prof) return null;
            if (prof._q) return prof._q;
            const pl = this.planner, c = prof.coords, n = prof.n, t = pl.times, hr = pl.hr;
            const q = { jumps: 0, back: 0, gaps: 0, spikes: 0, noEle: 0, hrBad: 0, flat: false, noisy: false };
            const hasT = Array.isArray(t) && t.length === n;
            for (let i = 1; i < n; i++) {
                const d = prof.dist[i] - prof.dist[i - 1];
                if (hasT && Number.isFinite(t[i]) && Number.isFinite(t[i - 1])) {
                    const dt = (t[i] - t[i - 1]) / 1000;
                    if (dt < 0) q.back++;
                    else if (dt > 0 && d > 150 && d / dt > 40) q.jumps++;
                    else if (dt >= 60 && d >= 300) q.gaps++;
                } else if (d > 500) q.jumps++;
            }
            for (let i = 0; i < n; i++) if (!Number.isFinite(c[i][2])) q.noEle++;
            if (prof.hasEle) {
                const e = prof.ele;
                for (let i = 1; i < n - 1; i++) {
                    const a = e[i] - e[i - 1], b = e[i] - e[i + 1];
                    if ((a >= 20 && b >= 20) || (a <= -20 && b <= -20)) q.spikes++;
                }
                if (prof.max - prof.min < 0.5) q.flat = true;
                const fine = this._gainLoss(e, 0, n - 1, 0.5).up;
                if (fine > 20 && fine / Math.max(prof.gain, 1) > 1.5) q.noisy = true;
            }
            if (Array.isArray(hr) && hr.length === n) {
                for (let i = 0; i < n; i++) {
                    const v = hr[i]; if (!Number.isFinite(v) || v <= 0) continue;
                    if (v < 30 || v > 230) q.hrBad++;
                    else if (i > 0 && i < n - 1 && Number.isFinite(hr[i - 1]) && Number.isFinite(hr[i + 1])
                        && Math.abs(v - hr[i - 1]) >= 40 && Math.abs(v - hr[i + 1]) >= 40) q.hrBad++;
                }
            }
            return (prof._q = q);
        }

        _qualityHtml() {
            const prof = this._prof, q = this._quality(); if (!q) return '';
            const items = [];
            if (q.jumps) items.push(`${q.jumps} ${q.jumps === 1 ? 'salto' : 'saltos'} de posición GPS (distancia imposible entre dos puntos)`);
            if (q.back) items.push(`${q.back} ${q.back === 1 ? 'punto con hora anterior' : 'puntos con hora anterior'} al previo`);
            if (q.gaps) items.push(`${q.gaps} ${q.gaps === 1 ? 'corte' : 'cortes'} de señal (≥ 1 min sin puntos)`);
            if (q.spikes) items.push(`${q.spikes} ${q.spikes === 1 ? 'pico aislado' : 'picos aislados'} de altitud (≥ 20 m)`);
            if (q.noEle && prof.hasEle) items.push(`${q.noEle} puntos sin altitud (se interpolan)`);
            if (q.flat) items.push('la altitud es constante: no hay datos útiles de desnivel');
            else if (q.noisy) items.push('la altitud parece ruidosa (el desnivel puede estar inflado)');
            if (q.hrBad) items.push(`${q.hrBad} ${q.hrBad === 1 ? 'valor de pulso sospechoso' : 'valores de pulso sospechosos'}`);
            const ok = !items.length;
            let h = `<div class="ox-q ${ok ? 'ok' : 'warn'}"><div class="qh">Calidad de los datos${ok ? ': sin incidencias' : ''}</div>`;
            if (!ok) h += `<ul>${items.map((x) => `<li>${x}</li>`).join('')}</ul><div class="ox-note" style="margin:2px 0">Solo es un aviso: no se descarta ningún punto.</div>`;
            h += `<div class="ox-note" style="margin:6px 0 2px">OruxMaps puede haber corregido o suavizado ya la altitud (incluido con modelo de terreno, DEM). Si es tu caso, el track ya viene corregido y no necesitas hacerlo aquí.</div>`;
            if (prof.hasEle || q.flat) {
                const dem = this._dem;   // { gain, loss, ele, applied }
                const ref = this._elevBase ? this._getProfile(this._elevBase) : prof;
                h += `<div class="ox-note" style="margin:6px 0 2px">Desnivel del track: <b style="color:#fff">+${Math.round(ref.gain)} m / −${Math.round(ref.loss)} m</b>`
                    + (dem ? ` · con DEM: <b style="color:#fff">+${Math.round(dem.gain)} m / −${Math.round(dem.loss)} m</b>` : '') + '</div>';
                h += '<div class="qd">';
                if (!dem) h += `<button type="button" id="ox-dem-calc"${this._demBusy ? ' disabled' : ''}>${this._demBusy ? esc(this._demBusy) : 'Calcular con altitud DEM (opcional)'}</button>`;
                else if (!dem.applied) h += '<button type="button" class="pri" id="ox-dem-use">Usar altitud DEM</button>';
                else h += '<button type="button" id="ox-dem-back">Volver a la altitud del track</button>';
                h += '</div>';
                if (dem && dem.applied) h += '<div class="ox-note" style="margin:6px 0 0">Usando altitud DEM de Mapterhorn (mapterhorn.com). Perfil, pendientes, subidas, PDF y KMZ la reflejan.</div>';
                else if (!dem) h += '<div class="ox-note" style="margin:6px 0 0">Fuente: modelo de terreno abierto de <a href="https://mapterhorn.com" target="_blank" rel="noopener" style="color:#ff8a80">Mapterhorn</a> (tiles.mapterhorn.com). Necesita conexión: descarga teselas de terreno de la zona y no cambia nada hasta que elijas usarla. La precisión depende del modelo (decenas de metros en horizontal y algunos metros en vertical).</div>';
            }
            return h + '</div>';
        }

        _bindQuality(body) {
            const calc = body.querySelector('#ox-dem-calc'), use = body.querySelector('#ox-dem-use'), back = body.querySelector('#ox-dem-back');
            const keep = () => { const st = body.scrollTop; this._render(); this._body.scrollTop = st; };
            if (calc) calc.addEventListener('click', async () => {
                calc.disabled = true; calc.textContent = 'Descargando terreno…';
                await this._demCompute((d, t) => { calc.textContent = `Descargando terreno… ${d}/${t}`; });
                if (this.isOpen) keep();
            });
            if (use) use.addEventListener('click', () => { this._applyElev(true); keep(); });
            if (back) back.addEventListener('click', () => { this._applyElev(false); keep(); });
        }

        // Descarga el terreno y deja el resultado en this._dem (sin aplicarlo). Devuelve false si falla o cambia el track.
        async _demCompute(onProgress) {
            if (this._demBusy) return false;
            const base = this._elevBase || this.planner.currentRouteData.coordinates;
            this._demBusy = 'Descargando terreno…';
            let done = false;
            try {
                const ele = await sampleDem(base, (d, t) => { this._demBusy = `Descargando terreno… ${d}/${t}`; if (onProgress) onProgress(d, t); });
                if ((this._elevBase || this.planner.currentRouteData.coordinates) === base) {
                    const g = this._gainLoss(ele, 0, ele.length - 1, 3);
                    this._dem = { ele, gain: g.up, loss: g.down, applied: false, src: base, nc: null };
                    done = true;
                }
            } catch (err) {
                this.planner.showToast('No se pudo obtener la altitud DEM: ' + (err && err.message ? err.message : 'sin conexión'));
            }
            this._demBusy = '';
            return done;
        }

        // Aviso breve en Perfil cuando la altitud del track da saltos.
        _demWarnHtml() {
            const prof = this._prof, q = this._quality();
            if (this._demWarnOff || !q) return '';
            const x = '<button type="button" class="x" id="ox-demw-x" aria-label="Cerrar aviso">✕</button>';
            if (this._dem && this._dem.applied) return `<div class="ox-demw ok"><span>Altitud corregida con DEM</span><button type="button" id="ox-demw-back">Volver</button>${x}</div>`;
            const steep = prof.maxUp > 35 || prof.maxDown < -35;
            if (!steep && !q.spikes && !q.noisy) return '';
            const msg = steep ? `${ico('warn')} Saltos de altitud (+${Math.round(prof.maxUp)} / −${Math.round(-prof.maxDown)} %)` : q.spikes ? `${ico('warn')} Picos de altitud` : `${ico('warn')} Altitud ruidosa`;
            return `<div class="ox-demw"><span>${msg}</span><button type="button" id="ox-demw-fix"${this._demBusy ? ' disabled' : ''}>${this._demBusy ? esc(this._demBusy) : 'Corregir con DEM'}</button>${x}</div>`;
        }

        _bindDemWarn(body) {
            const fix = body.querySelector('#ox-demw-fix'), back = body.querySelector('#ox-demw-back'), x = body.querySelector('#ox-demw-x');
            if (x) x.addEventListener('click', () => { this._demWarnOff = true; this._render(); });
            if (back) back.addEventListener('click', () => { this._applyElev(false); this._render(); });
            if (fix) fix.addEventListener('click', async () => {
                fix.disabled = true; fix.textContent = 'Descargando terreno…';
                const before = this._prof.gain;
                // El botón puede haberse vuelto a pintar (cambio de pestaña) mientras descarga.
                const ok = (this._dem && this._dem.src === (this._elevBase || this.planner.currentRouteData.coordinates)) || await this._demCompute((d, t) => {
                    const el = document.getElementById('ox-demw-fix'); if (el) el.textContent = `Terreno… ${d}/${t}`;
                });
                if (!this.isOpen) return;
                if (ok) {
                    this._closeZoom(false);
                    this._applyElev(true);
                    this.planner.showToast(`Altitud DEM aplicada: desnivel +${Math.round(before)} m → +${Math.round(this._prof.gain)} m`);
                }
                this._render();
            });
        }

        // Cambia entre la altitud del track y la del DEM (mismos puntos: sensores y segmentos no se alteran).
        _applyElev(useDem) {
            const pl = this.planner;
            if (useDem) {
                if (!this._dem) return;
                const base = this._elevBase || pl.currentRouteData.coordinates;
                this._elevBase = base;
                const nc = base.map((c, i) => [c[0], c[1], this._dem.ele[i]].concat(c.slice(3)));
                this._setCoords(nc); this._dem.applied = true; this._dem.nc = nc;
            } else if (this._elevBase) {
                this._setCoords(this._elevBase); this._elevBase = null;
                if (this._dem) this._dem.applied = false;
            }
            this._geo = null; this._hrFC = null; this._slopeFC = null; this._selectedClimb = null;
            this._refreshData();
            this._kmMarksRefresh();
            try { this.refreshSlopeLayer(); } catch (_) { /* sin mapa */ }
            const txt = document.getElementById('ox-mini-txt'), prof = this._prof;
            if (txt && !txt.dataset.live && prof) txt.textContent = `${fmtKm(prof.total)}` + (prof.hasEle ? ` · +${Math.round(prof.gain)} m / -${Math.round(prof.loss)} m` : '');
        }

        _setCoords(nc) {
            const pl = this.planner;
            pl.currentRouteData.coordinates = nc;
            if (pl.routesList && pl.routesList[0]) pl.routesList[0].coordinates = nc;
            if (pl.segments && pl.segments[0]) pl.segments[0].coordinates = nc;
        }

        // ---------------------------------------------------------------- comparar con otro track recibido de OruxMaps
        _cmpXY(coords, lat0, lng0) {
            const kx = 111320 * Math.cos(lat0 * Math.PI / 180), ky = 110540, n = coords.length, xy = new Float64Array(n * 2);
            for (let i = 0; i < n; i++) { xy[2 * i] = (coords[i][0] - lng0) * kx; xy[2 * i + 1] = (coords[i][1] - lat0) * ky; }
            return xy;
        }

        // Índice espacial por celdas de 60 m sobre los segmentos de un track.
        _cmpIndex(xy, dist) {
            const n = dist.length, CELL = 60, cells = new Map(), key = (cx, cy) => (cx + 100000) * 200003 + (cy + 100000);
            for (let j = 0; j < n - 1; j++) {
                const x0 = xy[2 * j], y0 = xy[2 * j + 1], x1 = xy[2 * j + 2], y1 = xy[2 * j + 3];
                const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 30));
                let last = null;
                for (let k = 0; k <= steps; k++) {
                    const x = x0 + (x1 - x0) * k / steps, y = y0 + (y1 - y0) * k / steps;
                    const kk = key(Math.floor(x / CELL), Math.floor(y / CELL));
                    if (kk === last) continue; last = kk;
                    let a = cells.get(kk); if (!a) cells.set(kk, (a = []));
                    if (a[a.length - 1] !== j) a.push(j);
                }
            }
            const stamp = new Int32Array(n); let st = 0;
            const segDist = (px, py, j) => {
                const x0 = xy[2 * j], y0 = xy[2 * j + 1], dx = xy[2 * j + 2] - x0, dy = xy[2 * j + 3] - y0, L2 = dx * dx + dy * dy;
                let t = L2 > 0 ? ((px - x0) * dx + (py - y0) * dy) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
                return { d: Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t)), j, t };
            };
            const gather = (px, py, ring, maxD) => {
                st++; const out = [], cx = Math.floor(px / CELL), cy = Math.floor(py / CELL);
                for (let a = -ring; a <= ring; a++) for (let b = -ring; b <= ring; b++) {
                    const arr = cells.get(key(cx + a, cy + b)); if (!arr) continue;
                    for (const j of arr) { if (stamp[j] === st) continue; stamp[j] = st; const r = segDist(px, py, j); if (r.d <= maxD) out.push(r); }
                }
                return out;
            };
            return { gather };
        }

        // Empareja cada punto de 'A' con su posición en 'B' (avance monótono) y mide la separación.
        _cmpMatch(A, B, OFF) {
            const idx = this._cmpIndex(B.xy, B.dist), n = A.dist.length;
            const dev = new Float64Array(n), mdb = new Float64Array(n).fill(NaN);
            let lastDB = null, lastI = -1;
            for (let i = 0; i < n; i++) {
                const px = A.xy[2 * i], py = A.xy[2 * i + 1];
                const c = idx.gather(px, py, 1, OFF);
                if (c.length) {
                    let best = c[0], dmin = c[0].d;
                    for (const r of c) if (r.d < dmin) dmin = r.d;
                    const dbOf = (r) => B.dist[r.j] + r.t * (B.dist[r.j + 1] - B.dist[r.j]);
                    if (lastDB !== null) {
                        const exp = lastDB + (A.dist[i] - A.dist[lastI]);
                        let bd = Infinity; for (const r of c) { const e = Math.abs(dbOf(r) - exp); if (e < bd) { bd = e; best = r; } }
                    } else best = c.reduce((m, r) => (r.d < m.d ? r : m), c[0]);
                    dev[i] = dmin; mdb[i] = dbOf(best); lastDB = mdb[i]; lastI = i;
                } else {
                    let d = Infinity;
                    for (const ring of [2, 4, 8]) { const f = idx.gather(px, py, ring, 600); if (f.length) { d = Math.min(...f.map((r) => r.d)); break; } }
                    dev[i] = d;
                }
            }
            return { dev, mdb };
        }

        _cmpRuns(dist, dev, OFF) {
            const runs = []; let cur = null;
            for (let i = 0; i < dev.length; i++) {
                if (dev[i] > OFF) {
                    if (cur && dist[i] - dist[cur.b] < 50) { cur.b = i; cur.max = Math.max(cur.max, dev[i]); }
                    else { cur = { a: i, b: i, max: dev[i] }; runs.push(cur); }
                }
            }
            return runs.map((r) => ({ a: Math.max(0, r.a - 1), b: Math.min(dev.length - 1, r.b + 1), max: r.max, len: dist[Math.min(dev.length - 1, r.b + 1)] - dist[Math.max(0, r.a - 1)] }))
                .filter((r) => r.len >= 100);
        }

        _cmpStats(prof, tr) {
            const n = prof.n, out = { dist: prof.total, gain: prof.hasEle ? prof.gain : null, loss: prof.hasEle ? prof.loss : null, max: prof.hasEle ? prof.max : null };
            const t = tr.times;
            if (t && t.length === n) {
                let f = -1, l = -1, cnt = 0;
                for (let i = 0; i < n; i++) if (Number.isFinite(t[i])) { cnt++; if (f < 0) f = i; l = i; }
                if (cnt >= n * 0.9 && l > f && t[l] > t[f]) {
                    const el = (t[l] - t[f]) / 1000, d = prof.dist[l] - prof.dist[f];
                    if (d / el <= 60) {
                        let mv = 0;
                        for (let i = f; i < l; i++) { const dt = (t[i + 1] - t[i]) / 1000; if (dt > 0 && (prof.dist[i + 1] - prof.dist[i]) / dt >= MOVING_MIN_MS) mv += dt; }
                        out.elapsed = el; out.moving = mv; out.avgMoving = mv > 0 ? d / mv : null; out.t0 = f;
                    }
                }
            }
            const mean = (a, ok) => { if (!a || a.length !== n) return null; let s = 0, c = 0; for (let i = 0; i < n; i++) if (Number.isFinite(a[i]) && ok(a[i])) { s += a[i]; c++; } return c >= n * 0.5 ? s / c : null; };
            out.hr = mean(tr.hr, (v) => v >= 30 && v <= 230); out.pow = mean(tr.pow, (v) => v >= 0); out.cad = mean(tr.cad, (v) => v >= 0);
            return out;
        }

        _cmpCompute(tb) {
            const OFF = 30, pa = this._prof, pl = this.planner;
            const pbf = this._getProfile(tb.coords);
            const lat0 = pa.coords[0][1], lng0 = pa.coords[0][0];
            const A = { dist: pa.dist, xy: this._cmpXY(pa.coords, lat0, lng0) };
            const B = { dist: pbf.dist, xy: this._cmpXY(tb.coords, lat0, lng0) };
            const ma = this._cmpMatch(A, B, OFF), mb = this._cmpMatch(B, A, OFF);
            const covered = (dist, dev) => { let c = 0; for (let i = 0; i < dev.length - 1; i++) if (dev[i] <= OFF) c += dist[i + 1] - dist[i]; return dist[dist.length - 1] > 0 ? c / dist[dist.length - 1] : 0; };
            const res = {
                tb, pb: pbf, sa: this._cmpStats(pa, { times: pl.times, hr: pl.hr, pow: pl.pow, cad: pl.cad }), sb: this._cmpStats(pbf, tb),
                covA: covered(pa.dist, ma.dev), covB: covered(pbf.dist, mb.dev),
                runsA: this._cmpRuns(pa.dist, ma.dev, OFF), runsB: this._cmpRuns(pbf.dist, mb.dev, OFF), series: null
            };
            // diferencia de tiempo a lo largo del tramo común (referida al primer punto emparejado)
            const ta = pl.times, tbT = tb.times;
            if (res.sa.elapsed && res.sb.elapsed) {
                const tBat = (d) => {
                    const j = Math.min(floorIdx(pbf.dist, d), pbf.n - 2), a = tbT[j], b = tbT[j + 1];
                    if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
                    const span = pbf.dist[j + 1] - pbf.dist[j];
                    return a + (b - a) * (span > 0 ? (d - pbf.dist[j]) / span : 0);
                };
                let a0 = null, b0 = null; const ser = [];
                for (let i = 0; i < pa.n; i++) {
                    if (!Number.isFinite(ma.mdb[i]) || !Number.isFinite(ta[i])) continue;
                    const tbv = tBat(ma.mdb[i]); if (!Number.isFinite(tbv)) continue;
                    if (a0 === null) { a0 = ta[i]; b0 = tbv; }
                    ser.push([pa.dist[i], ((ta[i] - a0) - (tbv - b0)) / 1000]);
                }
                if (ser.length >= 10) {
                    const stp = Math.max(1, Math.floor(ser.length / 400));
                    res.series = ser.filter((_, k) => k % stp === 0 || k === ser.length - 1);
                    res.dtEnd = ser[ser.length - 1][1];
                    res.dtMax = Math.max(...ser.map((q) => q[1])); res.dtMin = Math.min(...ser.map((q) => q[1]));
                }
            }
            return res;
        }

        _drawCmp() {
            const map = window.map, c = this._cmp; if (!map) return;
            if (!c || !c.tb) { this._clearCmp(); return; }
            const data = { type: 'Feature', geometry: { type: 'LineString', coordinates: c.tb.coords.map((p) => [p[0], p[1]]) } };
            const src = map.getSource('ox-cmp-src');
            if (src) src.setData(data); else map.addSource('ox-cmp-src', { type: 'geojson', data });
            if (!map.getLayer('ox-cmp-line')) map.addLayer({ id: 'ox-cmp-line', type: 'line', source: 'ox-cmp-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#b388ff', 'line-width': 3.5, 'line-opacity': 0.95 } });
        }
        _clearCmp() {
            const map = window.map; if (!map) return;
            try {
                if (map.getLayer('ox-cmp-line')) map.removeLayer('ox-cmp-line');
                if (map.getSource('ox-cmp-src')) map.removeSource('ox-cmp-src');
            } catch (_) { /* estilo en recarga */ }
        }

        _cmpRows(c) {
            const sa = c.sa, sb = c.sb;
            const sg = (v, f) => (v >= 0 ? '+' : '−') + f(Math.abs(v));
            const rows = [];
            const row = (l, va, vb, d) => { if (va == null || vb == null) return; rows.push([l, va.t, vb.t, d]); };
            const km = (m) => ({ t: fmtKm(m), v: m }), mm = (m) => ({ t: Math.round(m) + ' m', v: m }), tm = (x) => ({ t: fmtTime(x), v: x });
            row('Distancia', km(sa.dist), km(sb.dist), sg(sa.dist - sb.dist, (v) => fmtKm(v)));
            row('Desnivel +', sa.gain == null ? null : mm(sa.gain), sb.gain == null ? null : mm(sb.gain), sa.gain == null || sb.gain == null ? '' : sg(sa.gain - sb.gain, (v) => Math.round(v) + ' m'));
            row('Desnivel −', sa.loss == null ? null : mm(sa.loss), sb.loss == null ? null : mm(sb.loss), sa.loss == null || sb.loss == null ? '' : sg(sa.loss - sb.loss, (v) => Math.round(v) + ' m'));
            row('Altitud máx.', sa.max == null ? null : mm(sa.max), sb.max == null ? null : mm(sb.max), sa.max == null || sb.max == null ? '' : sg(sa.max - sb.max, (v) => Math.round(v) + ' m'));
            row('Tiempo', sa.elapsed ? tm(sa.elapsed) : null, sb.elapsed ? tm(sb.elapsed) : null, sa.elapsed && sb.elapsed ? sg(sa.elapsed - sb.elapsed, fmtTime) : '');
            row('En movimiento', sa.moving ? tm(sa.moving) : null, sb.moving ? tm(sb.moving) : null, sa.moving && sb.moving ? sg(sa.moving - sb.moving, fmtTime) : '');
            const sp = (v) => ({ t: comma((v * 3.6).toFixed(1)) + ' km/h' });
            row('Vel. media mov.', sa.avgMoving ? sp(sa.avgMoving) : null, sb.avgMoving ? sp(sb.avgMoving) : null, sa.avgMoving && sb.avgMoving ? sg((sa.avgMoving - sb.avgMoving) * 3.6, (v) => comma(v.toFixed(1)) + ' km/h') : '');
            const un = (v, u) => ({ t: Math.round(v) + ' ' + u });
            row('Pulso medio', sa.hr == null ? null : un(sa.hr, 'ppm'), sb.hr == null ? null : un(sb.hr, 'ppm'), sa.hr == null || sb.hr == null ? '' : sg(sa.hr - sb.hr, (v) => Math.round(v) + ' ppm'));
            row('Potencia media', sa.pow == null ? null : un(sa.pow, 'W'), sb.pow == null ? null : un(sb.pow, 'W'), sa.pow == null || sb.pow == null ? '' : sg(sa.pow - sb.pow, (v) => Math.round(v) + ' W'));
            row('Cadencia media', sa.cad == null ? null : un(sa.cad, 'rpm'), sb.cad == null ? null : un(sb.cad, 'rpm'), sa.cad == null || sb.cad == null ? '' : sg(sa.cad - sb.cad, (v) => Math.round(v) + ' rpm'));
            return rows;
        }

        _renderRealTab(body) {
            const pl = this.planner, c = this._cmp;
            body.innerHTML = '<div class="ox-note">Compara este track con otro del historial: los recibidos desde OruxMaps o las rutas del planificador. Se guardan solo en este dispositivo (10 de cada tipo).</div>'
                + `<div class="ox-q" style="padding:8px 10px"><div class="qd" style="margin:0"><button type="button" class="pri" id="ox-hist-pick">${c ? 'Cambiar el track comparado' : 'Elegir del historial…'}</button>${c ? '<button type="button" id="ox-hist-off">Quitar comparación</button>' : ''}</div></div>`
                + '<div id="ox-cmp-res"></div>';
            const resEl = body.querySelector('#ox-cmp-res');
            const compare = async (meta) => {
                try {
                    const tb = await pl.loadHistory(meta.id);
                    await new Promise((r) => setTimeout(r, 20));
                    const res = this._cmpCompute(tb); res.id = meta.id; this._cmp = res; this._cmpSlide = 0; this._cmpCursor = null;
                } catch (err) { pl.showToast('No se pudo comparar: ' + (err && err.message ? err.message : err)); this._cmp = null; }
                if (this.isOpen && this._tab === 'real') this._render();
            };
            body.querySelector('#ox-hist-pick').addEventListener('click', () => pl.pickHistory({
                title: 'Comparar con…', excludeId: pl.histId,
                actions: [{ id: 'compare', label: 'Comparar', primary: true }, { id: 'open', label: 'Abrir' }],
                onPick: (meta, act) => (act === 'open' ? pl.openFromHistory(meta) : compare(meta))
            }));
            const off = body.querySelector('#ox-hist-off');
            if (off) off.addEventListener('click', () => { this._cmp = null; this._clearCmp(); this._render(); });
            if (!c) { this._clearCmp(); return; }
            this._drawCmp();
            const sa = c.sa, sb = c.sb, pa = this._prof, pb = c.pb;
            const rows = this._cmpRows(c).map(([l, a, b, d]) => `<div class="ox-cmp-row"><span class="l">${l}</span><span class="v">${a}</span><span class="v">${b}</span><span class="d">${d}</span></div>`);
            const nm = (x) => esc(String(x || 'Track').slice(0, 14));
            let html = `<div class="ox-h">Comparación</div><div class="ox-cmp-row hd"><span></span><span><i style="background:${ACCENT}"></i>${nm(pl.trackName)}</span><span><i style="background:#b388ff"></i>${nm(c.tb.name)}</span><span style="text-align:right">Dif.</span></div>${rows.join('')}`;
            html += '<div class="ox-note">La diferencia es «este track − el comparado».</div>';
            const low = Math.min(c.covA, c.covB) < 0.5;
            html += `<div class="ox-h">Cobertura</div>${low ? '<div class="ox-q warn"><div class="qh">Parecen rutas distintas</div><div class="ox-note" style="margin:2px 0;color:#ddd">Menos de la mitad de un track coincide con el otro (a menos de 30 m). La diferencia de tiempo y las comparaciones punto a punto no son fiables; los totales (distancia, desnivel, ritmo medio) siguen siendo válidos.</div></div>' : ''}<div class="ox-note" style="color:#ddd">Con el comparado recorres el <b>${Math.round(c.covA * 100)} %</b> de este track, y este cubre el <b>${Math.round(c.covB * 100)} %</b> del comparado (a menos de 30 m de distancia).</div>`;
            html += `<div class="ox-h">Gráficas comparadas</div><div id="ox-cmp-car"></div>`;
            const runList = (runs, who, color) => runs.length ? runs.map((r, k) => `<div class="ox-seg" data-run="${who}:${k}"><span class="badge" style="background:${color}">${k + 1}</span><div class="m"><b>km ${comma(((who === 'a' ? pa : pb).dist[r.a] / 1000).toFixed(1))} · ${fmtKm(r.len)}</b><small>${Number.isFinite(r.max) && r.max < 600 ? 'hasta ' + Math.round(r.max) + ' m de separación' : 'más de 600 m de separación'}</small></div></div>`).join('') : '<div class="ox-note">Ningún tramo de 100 m o más fuera de la otra ruta.</div>';
            html += `<div class="ox-h">Tramos de este track fuera del comparado</div>${runList(c.runsA, 'a', ACCENT)}<div class="ox-h">Tramos del comparado que no recorres aquí</div>${runList(c.runsB, 'b', '#b388ff')}`;
            resEl.innerHTML = html;
            this._cmpCarousel(resEl.querySelector('#ox-cmp-car'), body);
            resEl.querySelectorAll('[data-run]').forEach((el) => el.addEventListener('click', () => {
                const [who, k] = el.dataset.run.split(':'), r = (who === 'a' ? c.runsA : c.runsB)[+k], co = who === 'a' ? pa.coords : pb.coords;
                const slice = co.slice(r.a, r.b + 1); this._setHighlight(slice); this._fitCoords(slice);
            }));
        }

        // Gráficas comparadas en un carrusel horizontal (mismo alto), con cursor común al tocar.
        _cmpSlides(c, maxPts = 500) {
            const pl = this.planner, pa = this._prof, pb = c.pb, tb = c.tb;
            const nm = (x) => String(x || 'Track').slice(0, 14);
            const A = { name: nm(pl.trackName), col: ACCENT, p: pa, tr: { times: pl.times, hr: pl.hr, pow: pl.pow, cad: pl.cad } };
            const B = { name: nm(tb.name), col: '#b388ff', p: pb, tr: tb };
            const sample = (o, f) => {
                if (!f) return null; const p = o.p, st = Math.max(1, Math.floor(p.n / maxPts)), pts = [];
                for (let i = 0; i < p.n; i += st) { const v = f(i); if (Number.isFinite(v)) pts.push([p.dist[i], v]); }
                return pts.length >= 2 ? { name: o.name, col: o.col, pts } : null;
            };
            const spd = (o) => { const p = o.p, t = o.tr.times; if (!t || t.length !== p.n || !o.tr.times || !this._cmpHasTime(c, o === A)) return null; return (i) => {
                let a = i, b = i; while (a > 0 && !(t[i] - t[a] >= 15000)) a--; while (b < p.n - 1 && !(t[b] - t[i] >= 15000)) b++;
                const dt = (t[b] - t[a]) / 1000; return dt > 0 ? (p.dist[b] - p.dist[a]) / dt * 3.6 : NaN; }; };
            const sens = (o, key, ok) => { const arr = o.tr[key], n = o.p.n; if (!arr || arr.length !== n) return null; const k = Math.max(2, Math.round(n / 300));
                return (i) => { let s = 0, q = 0; for (let j = Math.max(0, i - k); j <= Math.min(n - 1, i + k); j++) { const v = arr[j]; if (Number.isFinite(v) && ok(v)) { s += v; q++; } } return q >= k ? s / q : NaN; }; };
            const out = [];
            const add = (k, title, unit, fmt, f, extra) => { const ss = [sample(A, f(A)), sample(B, f(B))].filter(Boolean); if (ss.length) out.push(Object.assign({ k, title, unit, fmt, series: ss }, extra || {})); };
            if (pa.hasEle && pb.hasEle) add('ele', 'Altitud', 'm', (v) => Math.round(v) + ' m', (o) => (i) => o.p.ele[i]);
            if (c.series) out.push({ k: 'dt', title: 'Tiempo', unit: '', zero: true, fmt: (v) => (v >= 0 ? '+' : '−') + fmtTime(Math.abs(v)),
                series: [{ name: 'Diferencia (' + A.name + ' − ' + B.name + ')', col: '#ffb74d', pts: c.series }],
                note: `Sube = vas más lento que el comparado. Final del tramo común: ${c.dtEnd >= 0 ? '+' : '−'}${fmtTime(Math.abs(c.dtEnd))}.${Math.min(c.covA, c.covB) < 0.5 ? ' Poco fiable: las rutas coinciden poco.' : ''}` });
            add('spd', 'Velocidad', 'km/h', (v) => comma(v.toFixed(1)) + ' km/h', spd);
            const paceF = (o) => { const f = spd(o); return f ? (i) => { const k = f(i); return k >= 2 ? 60 / k : NaN; } : null; };
            const mmss = (m) => { const t = Math.round(m * 60); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
            add('pace', 'Ritmo', 'min/km', (v) => mmss(v) + ' min/km', paceF, { axis: mmss });
            add('slope', 'Pendiente', '%', (v) => (v > 0 ? '+' : '') + comma(v.toFixed(1)) + ' %', (o) => (i) => o.p.slope[i], { zero: false });
            add('hr', 'Pulso', 'ppm', (v) => Math.round(v) + ' ppm', (o) => sens(o, 'hr', (v) => v >= 30 && v <= 230));
            add('pow', 'Potencia', 'W', (v) => Math.round(v) + ' W', (o) => sens(o, 'pow', (v) => v >= 0));
            add('cad', 'Cadencia', 'rpm', (v) => Math.round(v) + ' rpm', (o) => sens(o, 'cad', (v) => v >= 0));
            return out;
        }
        _cmpHasTime(c, isA) { return isA ? !!c.sa.elapsed : !!c.sb.elapsed; }

        _cmpDraw(sl, ctx, cursorD, D) {
            const { g, W, h } = ctx, mL = 46, mR = 8, mT = 8, mB = 22, pw = W - mL - mR, ph = h - mT - mB;
            g.clearRect(0, 0, W, h);
            let lo = Infinity, hi = -Infinity;
            sl.series.forEach((s) => s.pts.forEach((q) => { if (q[1] < lo) lo = q[1]; if (q[1] > hi) hi = q[1]; }));
            if (sl.zero) { const m = Math.max(Math.abs(lo), Math.abs(hi), 30); lo = -m; hi = m; }
            else { const pad = Math.max((hi - lo) * 0.08, sl.k === 'ele' ? 5 : 1); lo -= pad; hi += pad; }
            const X = (d) => mL + d / D * pw, Y = (v) => mT + ph - (v - lo) / (hi - lo) * ph;
            g.font = '10px sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'right';
            for (let k = 0; k <= 4; k++) {
                let v = lo + (hi - lo) * k / 4; if (Math.abs(v) < 1e-6) v = 0; const y = Y(v);
                g.strokeStyle = 'rgba(255,255,255,.08)'; g.lineWidth = 1; g.beginPath(); g.moveTo(mL, y); g.lineTo(W - mR, y); g.stroke();
                g.fillStyle = '#8a9399'; g.fillText(sl.axis ? sl.axis(v) : sl.zero ? (v === 0 ? '0' : (v > 0 ? '+' : '−') + fmtTime(Math.abs(v))) : (Math.abs(hi - lo) < 8 ? v.toFixed(1) : Math.round(v)), mL - 4, y);
            }
            if (sl.zero) { g.strokeStyle = 'rgba(255,255,255,.4)'; g.beginPath(); g.moveTo(mL, Y(0)); g.lineTo(W - mR, Y(0)); g.stroke(); }
            const stepKm = [0.5, 1, 2, 5, 10, 20, 25, 50, 100].find((s) => D / 1000 / s <= 6) || 100;
            g.textAlign = 'center'; g.textBaseline = 'alphabetic';
            for (let km = 0; km * 1000 <= D; km += stepKm) {
                const x = X(km * 1000); g.strokeStyle = 'rgba(255,255,255,.06)'; g.beginPath(); g.moveTo(x, mT); g.lineTo(x, mT + ph); g.stroke();
                g.fillStyle = '#8a9399'; g.fillText(comma(String(km)) + (km === 0 ? ' km' : ''), Math.min(Math.max(x, mL + 8), W - 12), h - 6);
            }
            sl.series.forEach((s) => {
                if (sl.zero) { g.beginPath(); g.moveTo(X(s.pts[0][0]), Y(0)); s.pts.forEach((q) => g.lineTo(X(q[0]), Y(q[1]))); g.lineTo(X(s.pts[s.pts.length - 1][0]), Y(0)); g.closePath(); g.globalAlpha = .22; g.fillStyle = s.col; g.fill(); g.globalAlpha = 1; }
                g.beginPath(); s.pts.forEach((q, k) => (k ? g.lineTo(X(q[0]), Y(q[1])) : g.moveTo(X(q[0]), Y(q[1]))));
                g.lineWidth = 2; g.strokeStyle = s.col; g.lineJoin = 'round'; g.stroke();
            });
            const V = this._view && this._view.prof === this._prof ? this._view : null;
            if (V) { g.fillStyle = `rgba(${ACCENT_RGB},.13)`; g.fillRect(X(V.z0), mT, X(Math.min(V.z1, D)) - X(V.z0), ph); }
            if (cursorD != null && cursorD >= 0 && cursorD <= D) {
                const x = X(cursorD); g.strokeStyle = 'rgba(255,255,255,.7)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, mT); g.lineTo(x, mT + ph); g.stroke();
                const txt = [];
                sl.series.forEach((s) => {
                    const pts = s.pts; let a = 0, b = pts.length - 1;
                    if (cursorD < pts[0][0] || cursorD > pts[b][0]) return;
                    while (b - a > 1) { const m = (a + b) >> 1; if (pts[m][0] <= cursorD) a = m; else b = m; }
                    const q = Math.abs(pts[a][0] - cursorD) <= Math.abs(pts[b][0] - cursorD) ? pts[a] : pts[b];
                    g.fillStyle = s.col; g.beginPath(); g.arc(X(q[0]), Y(q[1]), 3.5, 0, 6.3); g.fill();
                    txt.push([s.col, sl.fmt(q[1])]);
                });
                g.font = 'bold 11px sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
                const head = 'km ' + comma((cursorD / 1000).toFixed(2)), wTot = g.measureText(head).width + txt.reduce((a, t) => a + g.measureText(t[1]).width + 16, 0) + 12;
                const bx = x + 8 + wTot > W - 4 ? x - 8 - wTot : x + 8;
                g.fillStyle = 'rgba(18,18,20,.92)'; g.fillRect(bx, mT + 2, wTot, 18);
                let tx = bx + 6; g.fillStyle = '#fff'; g.fillText(head, tx, mT + 6); tx += g.measureText(head).width + 10;
                txt.forEach((t) => { g.fillStyle = t[0]; g.fillText('●', tx, mT + 6); tx += 11; g.fillStyle = '#fff'; g.fillText(t[1], tx, mT + 6); tx += g.measureText(t[1]).width + 5; });
            }
        }

        _cmpCarousel(host, body) {
            const c = this._cmp, slides = this._cmpSlides(c);
            if (!slides.length) { host.innerHTML = '<div class="ox-note">No hay datos comunes para dibujar gráficas.</div>'; return; }
            const D = Math.max(this._prof.total, c.pb.total), H = 220;
            host.innerHTML = `<div class="ox-car-chips">${slides.map((s, i) => `<button type="button" data-i="${i}">${s.title}</button>`).join('')}</div><div class="ox-car-track">${slides.map((s) =>
                `<section class="ox-car-s"><div class="ox-car-lg">${s.series.map((x) => `<span><i style="background:${x.col}"></i>${esc(x.name)}</span>`).join('')}</div><div class="ox-car-c"></div>${s.note ? `<div class="ox-note">${esc(s.note)}</div>` : ''}</section>`).join('')}</div>`
                + '<div class="ox-note">Desliza para cambiar de gráfica y toca para ver los valores en un punto.</div>';
            host.insertAdjacentHTML('afterbegin', `<button type="button" class="ox-chip ox-big">${ico('expand')} Ampliar la gráfica</button>`);
            host.querySelector('.ox-big').addEventListener('click', () => this._openZoom({ cmp: true }));
            if (!this._measure && this._playDist > 0) this._cmpCursor = this._playDist;
            const track = host.querySelector('.ox-car-track'), chips = Array.from(host.querySelectorAll('.ox-car-chips button'));
            const ctxs = slides.map((sl, i) => {
                const el = host.querySelectorAll('.ox-car-c')[i], cv = document.createElement('canvas'), W = Math.max(220, (track.clientWidth || body.clientWidth - 24)), dpr = window.devicePixelRatio || 1;
                cv.className = 'ox-cmp-cv'; cv.style.height = H + 'px'; cv.width = W * dpr; cv.height = H * dpr; el.appendChild(cv);
                const g = cv.getContext('2d'); g.scale(dpr, dpr); return { g, W, h: H, cv };
            });
            const redraw = () => slides.forEach((sl, i) => this._cmpDraw(sl, ctxs[i], this._cmpCursor, D));
            redraw();
            ctxs.forEach((cx) => cx.cv.addEventListener('click', (e) => {
                const r = cx.cv.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * cx.W, d = (x - 46) / (cx.W - 54) * D;
                this._cmpCursor = d < 0 || d > D ? null : d; redraw();
                if (!this._measure) this._playDist = this._cmpCursor != null && this._cmpCursor <= this._prof.total ? this._cmpCursor : 0;
            }));
            const setActive = (i) => { this._cmpSlide = i; chips.forEach((b, k) => b.classList.toggle('active', k === i)); const b = chips[i]; if (b && b.scrollIntoView) { try { b.scrollIntoView({ inline: 'center', block: 'nearest' }); } catch (_) { /* sin scroll */ } } };
            chips.forEach((b, i) => b.addEventListener('click', () => { track.scrollTo({ left: i * track.clientWidth, behavior: 'smooth' }); }));
            let tmr; track.addEventListener('scroll', () => { clearTimeout(tmr); tmr = setTimeout(() => setActive(Math.round(track.scrollLeft / Math.max(1, track.clientWidth))), 60); });
            const i0 = Math.min(this._cmpSlide || 0, slides.length - 1);
            setActive(i0); track.scrollLeft = i0 * (track.clientWidth || 0);
            this._cmpRedraw = (i) => { redraw(); setActive(i); track.scrollLeft = i * track.clientWidth; };
        }

        // ---------------------------------------------------------------- esfuerzo y rendimiento
        _effort() {
            const prof = this._prof, t = this.planner.times, ts = this._timeStats();
            if (!prof || !ts || prof.n < 20) return null;
            if (prof._ef !== undefined) return prof._ef;
            const n = prof.n, d = prof.dist, cm = new Float64Array(n), mv = new Uint8Array(n - 1), dts = new Float64Array(n - 1);
            for (let i = 0; i < n - 1; i++) {
                const dt = (t[i + 1] - t[i]) / 1000;
                dts[i] = Number.isFinite(dt) && dt > 0 ? dt : 0;
                mv[i] = dts[i] > 0 && (d[i + 1] - d[i]) / dts[i] >= MOVING_MIN_MS ? 1 : 0;
                cm[i + 1] = cm[i] + (mv[i] ? dts[i] : 0);
            }
            const out = { cm, mv, dts, moving: cm[n - 1], vam: null, vam5: null, gap: null, best: [], split: null, drift: null };
            const kind = this._activityKind();
            out.foot = kind === 'pace' || (kind === null && ts.avgMoving < 2.2);
            // VAM media en subidas (pendiente suavizada ≥ 5 %)
            if (prof.hasEle) {
                let dz = 0, dt = 0;
                for (let i = 0; i < n - 1; i++) {
                    const sl = (prof.slope[i] + prof.slope[i + 1]) / 2;
                    if (mv[i] && sl >= 5) { dz += sl / 100 * (d[i + 1] - d[i]); dt += dts[i]; }
                }
                if (dt >= 120 && dz >= 30) out.vam = { v: dz / dt * 3600, dz, dt };
                // mejor VAM en 5 min
                let j = 0, bv = 0, ba = 0, bb = 0;
                for (let i = 0; i < n - 1; i++) {
                    if (j < i) j = i;
                    while (j < n - 1 && !(t[j] - t[i] >= 300000)) j++;
                    if (!(t[j] - t[i] >= 300000)) break;
                    const dzw = prof.ele[j] - prof.ele[i], len = d[j] - d[i];
                    if (dzw > 20 && len > 0 && dzw / len >= 0.04) { const v = dzw / ((t[j] - t[i]) / 1000) * 3600; if (v > bv) { bv = v; ba = i; bb = j; } }
                }
                if (bv > 0) out.vam5 = { v: bv, a: ba, b: bb };
            }
            // ritmo ajustado a la pendiente (Minetti), solo a pie
            if (out.foot && prof.hasEle && out.moving > 60) {
                let eq = 0;
                for (let i = 0; i < n - 1; i++) {
                    if (!mv[i]) continue;
                    const g = clamp((prof.slope[i] + prof.slope[i + 1]) / 200, -0.45, 0.45);
                    const C = 155.4 * g ** 5 - 30.4 * g ** 4 - 43.3 * g ** 3 + 46.3 * g ** 2 + 19.5 * g + 3.6;
                    eq += (d[i + 1] - d[i]) * clamp(C / 3.6, 0.6, 3.5);
                }
                out.gap = { speed: eq / out.moving, real: ts.avgMoving };
            }
            // mejores tramos de 1, 5 y 10 km
            [1000, 5000, 10000].forEach((D) => {
                if (prof.total < D * 1.02) return;
                let j = 0, best = null;
                for (let i = 0; i < n - 1; i++) {
                    if (j < i + 1) j = i + 1;
                    while (j < n - 1 && d[j] - d[i] < D) j++;
                    if (d[j] - d[i] < D) break;
                    if (!Number.isFinite(t[i]) || !Number.isFinite(t[j]) || !Number.isFinite(t[j - 1])) continue;
                    const span = d[j] - d[j - 1], te = t[j - 1] + (t[j] - t[j - 1]) * (span > 0 ? (d[i] + D - d[j - 1]) / span : 1);
                    const sec = (te - t[i]) / 1000;
                    if (sec > 0 && (!best || sec < best.sec)) best = { D, sec, a: i, b: j };
                }
                if (best) out.best.push(best);
            });
            // parciales por mitades (tiempo en movimiento)
            {
                const Dh = prof.total / 2; let k = floorIdx(d, Dh); k = Math.min(k, n - 2);
                const span = d[k + 1] - d[k], first = cm[k] + (cm[k + 1] - cm[k]) * (span > 0 ? (Dh - d[k]) / span : 0), second = out.moving - first;
                if (first > 60 && second > 60) out.split = { first, second, v1: Dh / first, v2: Dh / second, pct: (second - first) / first * 100 };
            }
            // deriva de pulso (eficiencia velocidad/pulso, 1ª frente a 2ª mitad del tiempo en movimiento)
            const hs = this._hrStats();
            if (hs && out.moving >= 1200) {
                const half = out.moving / 2, acc = [{ L: 0, T: 0, H: 0 }, { L: 0, T: 0, H: 0 }];
                for (let i = 0; i < n - 1; i++) {
                    if (!mv[i]) continue;
                    const q = acc[cm[i] < half ? 0 : 1];
                    q.L += d[i + 1] - d[i]; q.T += dts[i]; q.H += dts[i] * (hs.sm[i] + hs.sm[i + 1]) / 2;
                }
                if (acc[0].T > 300 && acc[1].T > 300) {
                    const ef = acc.map((q) => (q.L / q.T) / (q.H / q.T));
                    out.drift = { pct: (ef[0] - ef[1]) / ef[0] * 100, hr1: acc[0].H / acc[0].T, hr2: acc[1].H / acc[1].T };
                }
            }
            return (prof._ef = out);
        }

        _weightSetting() {
            try { const v = parseFloat(localStorage.getItem(WEIGHT_KEY)); if (v >= 30 && v <= 250) return v; } catch (_) { /* sin almacenamiento */ }
            return 0;
        }

        // Calorías: con potencia (kJ ≈ kcal, rendimiento ~24 %) o, a pie y con el peso indicado, ecuaciones ACSM de caminar/correr.
        _kcal(ef) {
            const prof = this._prof, pw = this.planner.pow, n = prof.n;
            if (pw && pw.length === n) {
                let kj = 0, cnt = 0;
                for (let i = 0; i < n - 1; i++) { const p = pw[i]; if (Number.isFinite(p) && p >= 0 && ef.dts[i] > 0) { kj += p * Math.min(ef.dts[i], 30) / 1000; cnt++; } }
                if (cnt > n * 0.5) return { kcal: kj, how: 'potencia' };
            }
            const W = this._weightSetting();
            if (!W || !ef.foot) return null;
            let kcal = 0;
            for (let i = 0; i < n - 1; i++) {
                if (!ef.mv[i]) continue;
                const len = prof.dist[i + 1] - prof.dist[i], dt = ef.dts[i], v = len / dt * 60, g = Math.max(0, (prof.slope[i] + prof.slope[i + 1]) / 200);
                const vo2 = v * 0.06 > 8 ? 3.5 + 0.2 * v + 0.9 * v * g : 3.5 + 0.1 * v + 1.8 * v * g;   // ml/kg/min (v en m/min; >8 km/h = carrera)
                kcal += vo2 * W / 1000 * 5 * (Math.min(dt, 60) / 60);
            }
            return { kcal, how: 'peso' };
        }

        _renderEffortTab(body) {
            const ef = this._effort(), prof = this._prof, ts = this._timeStats();
            if (!ef) { body.innerHTML = '<div class="ox-note">Este track no trae horas fiables: no se puede calcular el esfuerzo.</div>'; return; }
            const spd = (v) => comma((v * 3.6).toFixed(1)) + ' km/h', pc = (v) => { const sec = Math.round(1000 / v); return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0') + ' /km'; };
            const sp = ef.foot ? pc : spd;
            const cards = [];
            if (ef.vam) cards.push(['VAM en subidas', `${Math.round(ef.vam.v)} m/h`]);
            if (ef.vam5) cards.push(['Mejor VAM 5 min', `${Math.round(ef.vam5.v)} m/h`]);
            if (ef.gap) cards.push(['Ritmo ajustado (GAP)', pc(ef.gap.speed)]);
            if (ef.split) cards.push(['1ª mitad', sp(ef.split.v1)], ['2ª mitad', sp(ef.split.v2)]);
            if (ef.drift) cards.push(['Deriva de pulso', `${ef.drift.pct >= 0 ? '+' : '−'}${comma(Math.abs(ef.drift.pct).toFixed(1))} %`]);
            const kc = this._kcal(ef);
            if (kc) cards.push(['Calorías (estimación)', `≈ ${Math.round(kc.kcal)} kcal`]);
            let html = cards.length ? `<div class="ox-cards">${cards.map(([l, v]) => `<div class="ox-card"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>` : '';
            const notes = [];
            if (ef.vam) notes.push('VAM: metros de ascenso por hora en tramos con pendiente de al menos 5 %.');
            if (ef.gap) notes.push(`GAP: ritmo equivalente en llano (modelo de Minetti): ${pc(ef.gap.real)} reales frente a ${pc(ef.gap.speed)} ajustado.`);
            if (ef.split) notes.push(ef.split.pct > 1 ? `Segunda mitad ${comma(ef.split.pct.toFixed(1))} % más lenta (parcial positivo).` : ef.split.pct < -1 ? `Segunda mitad ${comma(Math.abs(ef.split.pct).toFixed(1))} % más rápida (parcial negativo).` : 'Mitades prácticamente iguales.');
            if (ef.drift) notes.push(`Deriva de pulso: pérdida de eficiencia (velocidad por pulso) entre la 1ª y la 2ª mitad (${Math.round(ef.drift.hr1)} → ${Math.round(ef.drift.hr2)} ppm). Orientativa: la pendiente, el calor o el cansancio también la afectan.`);
            if (kc) notes.push(kc.how === 'potencia' ? 'Calorías a partir de la potencia medida (1 kJ ≈ 1 kcal). Estimación orientativa.' : 'Calorías estimadas con las ecuaciones ACSM de caminar/correr (gasto bruto). Orientativas (±20–30 %).');
            notes.forEach((x) => { html += `<div class="ox-note">${x}</div>`; });
            if (ef.foot && !(kc && kc.how === 'potencia')) html += `<div class="ox-hrmax"><label>Peso <input type="number" id="ox-weight" inputmode="decimal" min="30" max="250" step="0.5" value="${this._weightSetting() || ''}" placeholder="kg"> kg</label><small>Para estimar las calorías (se guarda solo en este dispositivo)</small></div>`;
            else if (!ef.foot && !kc) html += '<div class="ox-note">Calorías: en bici solo se estiman si el track trae potencia.</div>';
            if (ef.best.length) {
                html += '<div class="ox-h">Mejores tramos</div>' + ef.best.map((b, k) => {
                    const v = b.D / b.sec;
                    return `<div class="ox-seg" data-hl="${b.a}:${b.b}"><span class="badge" style="background:${ACCENT}">${b.D / 1000} km</span><div class="m"><b>${fmtTime(b.sec)} · ${sp(v)}</b><small>desde el km ${comma((prof.dist[b.a] / 1000).toFixed(1))}</small></div></div>`;
                }).join('') + '<div class="ox-note">Toca un tramo para verlo en el mapa. Se miden con el tiempo transcurrido, paradas incluidas.</div>';
            }
            if (ef.vam5) html += `<div class="ox-h">Mejor subida de 5 min</div><div class="ox-seg" data-hl="${ef.vam5.a}:${ef.vam5.b}"><span class="badge" style="background:${ACCENT}">VAM</span><div class="m"><b>${Math.round(ef.vam5.v)} m/h</b><small>desde el km ${comma((prof.dist[ef.vam5.a] / 1000).toFixed(1))} · +${Math.round(prof.ele[ef.vam5.b] - prof.ele[ef.vam5.a])} m</small></div></div>`;
            if (!html) html = '<div class="ox-note">No hay datos suficientes para calcular el esfuerzo de este track.</div>';
            body.innerHTML = html;
            body.querySelectorAll('[data-hl]').forEach((el) => el.addEventListener('click', () => {
                const [a, b] = el.dataset.hl.split(':').map(Number), sl = prof.coords.slice(a, b + 1);
                this._setHighlight(sl); this._fitCoords(sl);
            }));
            const wi = body.querySelector('#ox-weight');
            if (wi) wi.addEventListener('change', () => {
                const v = parseFloat(String(wi.value).replace(',', '.'));
                try { if (v >= 30 && v <= 250) localStorage.setItem(WEIGHT_KEY, String(v)); else localStorage.removeItem(WEIGHT_KEY); } catch (_) { /* sin almacenamiento */ }
                const st = body.scrollTop; this._render(); this._body.scrollTop = st;
            });
        }

        // Desnivel acumulado con histéresis (ignora oscilaciones menores que 'thr' metros).
        _gainLoss(ele, i0, i1, thr) {
            let up = 0, down = 0, ref = ele[i0];
            for (let i = i0 + 1; i <= i1; i++) {
                const d = ele[i] - ref;
                if (d >= thr) { up += d; ref = ele[i]; }
                else if (d <= -thr) { down -= d; ref = ele[i]; }
            }
            return { up, down };
        }

        // Índice de la traza más cercano a cada punto del planificador.
        _pointIndexes(coords, prof) {
            const pl = this.planner, pts = pl.points || [];
            if (typeof pl.segmentsMatchRoute === 'function' && pl.currentRouteData && pl.segmentsMatchRoute(pl.currentRouteData)
                && (pl.segments || []).length >= pts.length - 1
                && pl.segments.slice(0, Math.max(0, pts.length - 1)).every((sg) => sg && Array.isArray(sg.coordinates))) {
                const exact = [0];
                let off = 0;
                for (let i = 0; i < pts.length - 1; i++) {
                    off += pl.segments[i].coordinates.length - 1;
                    exact.push(Math.min(prof.n - 1, off));
                }
                return exact;
            }
            const out = [];
            let prev = 0;
            for (const pt of pts) {
                const [lng, lat] = pt.coords;
                const k = Math.cos(lat * Math.PI / 180);
                let best = prev, bd = Infinity;
                for (let i = prev; i < prof.n; i++) {
                    const dx = (coords[i][0] - lng) * k, dy = (coords[i][1] - lat);
                    const d = dx * dx + dy * dy;
                    if (d < bd) { bd = d; best = i; }
                }
                out.push(best);
                prev = best;
            }
            return out;
        }

        // ---------------------------------------------------------------- estilos y DOM base
        _injectStyles() {
            if (document.getElementById('ox-styles')) return;
            const st = document.createElement('style');
            st.id = 'ox-styles';
            st.textContent = `
.oxi.oxi{display:inline-block;width:1em;height:1em;margin:0;border-radius:0;vertical-align:-0.15em;background-color:currentColor;-webkit-mask:center/contain no-repeat;mask:center/contain no-repeat}
.oxi.oxi-warn{-webkit-mask-image:url('ui-icons/fi-rr-square-exclamation.svg');mask-image:url('ui-icons/fi-rr-square-exclamation.svg')}
.oxi.oxi-play{-webkit-mask-image:url('ui-icons/fi-rr-play-alt.svg');mask-image:url('ui-icons/fi-rr-play-alt.svg')}
.oxi.oxi-pause{-webkit-mask-image:url('ui-icons/fi-rr-pause-square.svg');mask-image:url('ui-icons/fi-rr-pause-square.svg')}
.oxi.oxi-time{-webkit-mask-image:url('ui-icons/fi-rr-stopwatch.svg');mask-image:url('ui-icons/fi-rr-stopwatch.svg')}
.oxi.oxi-expand{-webkit-mask-image:url('ui-icons/fi-rr-expand.svg');mask-image:url('ui-icons/fi-rr-expand.svg')}
.oxi.oxi-heart{-webkit-mask-image:url('ui-icons/fi-rr-heart.svg');mask-image:url('ui-icons/fi-rr-heart.svg')}
.oxi.oxi-bolt{-webkit-mask-image:url('ui-icons/fi-rr-bolt.svg');mask-image:url('ui-icons/fi-rr-bolt.svg')}
.oxi.oxi-help{-webkit-mask-image:url('ui-icons/fi-rr-interrogation.svg');mask-image:url('ui-icons/fi-rr-interrogation.svg')}
.ox-pdf.ox-card-btn .oxi{width:18px;height:18px}
/* Modo análisis: aislamiento visual declarativo (clase en <body>), sin recorrer el DOM */
body.ox-analysis-mode #top-left-banner,
body.ox-analysis-mode #route-planner-bottom-panel,
body.ox-analysis-mode #planner-zoom-controls,
body.ox-analysis-mode #planner-btn-touch-lock,
body.ox-analysis-mode #planner-btn-add-poi,
body.ox-analysis-mode #otromundo-btn-2d3d,
body.ox-analysis-mode #btn-recenter,
body.ox-analysis-mode #map-center-cursor,
body.ox-analysis-mode .side-drawer,
body.ox-analysis-mode .maplibregl-ctrl {
  display: none !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
#ox-stats-topbar{position:fixed;top:0;left:0;right:0;z-index:9000;display:none;align-items:center;justify-content:space-between;gap:8px;
  padding:calc(env(safe-area-inset-top,0px) + 8px) 12px 8px;background:rgba(18,18,20,.95);border-bottom:1px solid rgba(${ACCENT_RGB},.45);
  font-family:sans-serif;box-sizing:border-box}
#ox-stats-topbar .ox-brand{display:flex;align-items:center;gap:8px;min-width:0;flex:1}
#ox-stats-topbar .ox-logo{width:28px;height:28px;object-fit:contain;flex-shrink:0;border-radius:6px}
#ox-stats-topbar .ox-title-wrap{min-width:0;display:flex;flex-direction:column}
#ox-stats-topbar .ox-title{color:${ACCENT};font-weight:bold;font-size:.95rem;white-space:nowrap;line-height:1.15}
#ox-stats-topbar .ox-subtitle{color:#bbb;font-size:.7rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.2}
#ox-stats-topbar .ox-actions{display:flex;gap:6px;flex-shrink:0}
#ox-stats-topbar button{background:rgba(${ACCENT_RGB},.14);color:${ACCENT};border:1px solid rgba(${ACCENT_RGB},.5);border-radius:8px;
  padding:6px 10px;font-size:.78rem;font-weight:bold;cursor:pointer;white-space:nowrap}
#ox-stats-topbar button.ox-primary{background:${ACCENT};color:#fff;border-color:${ACCENT}}
#ox-stats-panel{position:fixed;left:0;right:0;bottom:0;height:50vh;height:var(--ox-ph,50dvh);transition:height .22s ease;z-index:9000;display:none;flex-direction:column;
  background:#121214;border-top:1.5px solid rgba(${ACCENT_RGB},.55);border-radius:16px 16px 0 0;box-shadow:0 -6px 20px rgba(0,0,0,.5);
  font-family:sans-serif;color:#eee;box-sizing:border-box;padding-bottom:env(safe-area-inset-bottom,0px)}
#ox-stats-panel.ox-drag{transition:none}
#ox-stats-panel .ox-grip{flex-shrink:0;height:24px;display:flex;align-items:center;justify-content:center;touch-action:none;cursor:grab;-webkit-user-select:none;user-select:none}
#ox-stats-panel .ox-grip i{width:46px;height:5px;border-radius:3px;background:rgba(255,255,255,.38)}
#ox-stats-panel .ox-mini{display:none;flex-shrink:0;align-items:center;gap:10px;padding:0 12px 6px;font-size:.82rem;color:#ddd;min-height:32px}
#ox-stats-panel .ox-mini button{flex-shrink:0;width:36px;height:30px;border-radius:8px;border:1px solid rgba(${ACCENT_RGB},.6);background:rgba(${ACCENT_RGB},.16);color:${ACCENT};font-size:.9rem;cursor:pointer;padding:0}
#ox-stats-panel .ox-mini span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center}
#ox-stats-panel.ox-collapsed .ox-mini{display:flex}
#ox-stats-panel.ox-collapsed .ox-tabs,#ox-stats-panel.ox-collapsed #ox-body{display:none}
@media (orientation: landscape) and (max-height: 560px){
  #ox-stats-panel{left:auto;top:var(--ox-top,56px);width:46vw;height:auto !important;border-radius:16px 0 0 0;border-left:1.5px solid rgba(${ACCENT_RGB},.55);padding-bottom:0;padding-right:env(safe-area-inset-right,0px);box-shadow:-6px 0 20px rgba(0,0,0,.5)}
  #ox-stats-panel .ox-grip,#ox-stats-panel .ox-mini{display:none !important}
  #ox-stats-panel.ox-collapsed .ox-tabs{display:flex}
  #ox-stats-panel.ox-collapsed #ox-body{display:flex}
  .ox-pdf-bar{right:calc(46vw + 10px) !important;bottom:10px !important}
}
#ox-stats-panel .ox-tabs{display:flex;gap:6px;padding:8px 10px 6px;flex-shrink:0;align-items:stretch}
#ox-stats-panel .ox-tabs-wrap{position:relative;flex:1 1 auto;min-width:0;display:flex}
#ox-stats-panel .ox-tabs-scroll{display:flex;gap:6px;flex:1;min-width:0;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain}
#ox-stats-panel .ox-tabs-scroll::-webkit-scrollbar{display:none}
#ox-stats-panel .ox-tabs-wrap::before,#ox-stats-panel .ox-tabs-wrap::after{content:'';position:absolute;top:0;bottom:0;width:26px;pointer-events:none;opacity:0;transition:opacity .15s;z-index:1}
#ox-stats-panel .ox-tabs-wrap::before{left:0;background:linear-gradient(90deg,#121214 15%,rgba(18,18,20,0))}
#ox-stats-panel .ox-tabs-wrap::after{right:0;background:linear-gradient(270deg,#121214 15%,rgba(18,18,20,0))}
#ox-stats-panel .ox-tabs-wrap.fade-l::before,#ox-stats-panel .ox-tabs-wrap.fade-r::after{opacity:1}
#ox-stats-panel .ox-tab{flex:1 0 auto;background:rgba(255,255,255,.05);color:#aaa;border:none;border-radius:8px;padding:8px 14px;white-space:nowrap;
  font-size:.8rem;font-weight:bold;cursor:pointer}
#ox-stats-panel .ox-tab.active{background:${ACCENT};color:#fff}
#ox-body{flex:1;min-height:0;display:flex;flex-direction:column;padding:0 10px 10px;box-sizing:border-box}
#ox-body.ox-scroll{overflow-y:auto;display:block;-webkit-overflow-scrolling:touch}
.ox-legend{display:flex;flex-wrap:nowrap;justify-content:space-between;gap:4px;font-size:.62rem;white-space:nowrap;color:#aaa;padding:2px 2px 6px;flex-shrink:0}
.ox-legend i{display:inline-block;width:12px;height:4px;border-radius:2px;margin-right:4px;vertical-align:middle}
#ox-zoom-btn{position:absolute;top:0;left:0;z-index:3;width:36px;height:28px;padding:0;display:flex;align-items:center;justify-content:center;background:rgba(18,18,20,.92);color:#fff;border:1px solid rgba(${ACCENT_RGB},.7);border-radius:8px;cursor:pointer}
#ox-zoom-btn svg{position:static;width:16px;height:16px;display:block}
.ox-demw{display:flex;align-items:center;gap:8px;margin:0 0 6px;padding:3px 4px 3px 10px;border-radius:8px;background:rgba(255,179,0,.14);color:#ffcc66;font-size:.72rem;flex:0 0 auto}
.ox-demw.ok{background:rgba(76,175,80,.16);color:#9fd8a2}
.ox-demw span{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ox-demw button{flex:0 0 auto;border:0;border-radius:6px;background:rgba(255,255,255,.14);color:#fff;font:600 .72rem system-ui,sans-serif;padding:6px 9px}
.ox-demw button.x{background:none;padding:6px 8px;color:inherit}
.ox-chart-wrap{position:relative;flex:1;min-height:142px;touch-action:none;user-select:none;-webkit-user-select:none}
.ox-chart-wrap svg{position:absolute;inset:0;width:100%;height:100%;display:block}
.ox-capsule{position:absolute;top:2px;left:50%;transform:translateX(-50%);z-index:2;background:rgba(18,18,20,.92);border:1px solid rgba(${ACCENT_RGB},.65);
  border-radius:999px;padding:4px 10px;font-size:.72rem;white-space:nowrap;pointer-events:none;color:#ddd}
.ox-chart-wrap #ox-chart{top:32px;height:calc(100% - 32px)}
.ox-capsule b{color:#fff}.ox-capsule .ox-hint{color:#888}
.ox-player{display:flex;align-items:center;gap:6px;padding:4px 0 0;flex-shrink:0}
.ox-player button{background:rgba(255,255,255,.06);color:#ddd;border:1px solid rgba(255,255,255,.14);border-radius:8px;
  padding:5px 10px;font-size:.74rem;font-weight:bold;cursor:pointer;white-space:nowrap}
.ox-player button.ox-play-btn{background:rgba(${ACCENT_RGB},.18);color:${ACCENT};border-color:rgba(${ACCENT_RGB},.55);min-width:86px}
.ox-player button.active{background:rgba(${ACCENT_RGB},.24);color:${ACCENT};border-color:${ACCENT}}
.ox-player .ox-prog{flex:1;height:4px;background:rgba(255,255,255,.1);border-radius:2px;overflow:hidden}
.ox-player .ox-prog>div{height:100%;width:0%;background:${ACCENT}}
.ox-range{font-size:.7rem;color:#ddd;padding:4px 2px 0;flex-shrink:0;line-height:1.4}.ox-range b{color:#fff}
.ox-band.ox-prof{grid-template-columns:96px 1fr 112px}
.ox-pdf{flex:0 0 auto;background:rgba(255,255,255,.05);color:${ACCENT};border:1px solid rgba(${ACCENT_RGB},.5);border-radius:8px;padding:8px 12px;font-size:.78rem;font-weight:bold;cursor:pointer}
.ox-pdf:disabled{opacity:.5}
.ox-pdf-bar{position:fixed;left:10px;right:10px;z-index:9100;max-height:calc(100vh - 20px);max-height:calc(100dvh - 20px);overflow-y:auto;box-sizing:border-box;display:flex;flex-wrap:wrap;align-items:center;gap:8px;background:rgba(18,18,20,.97);
  border:1px solid rgba(${ACCENT_RGB},.65);border-radius:12px;padding:8px 10px;font:600 .78rem sans-serif;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.5)}
.ox-pdf-bar .msg{flex:1;min-width:0}
.ox-pdf-bar .nm{flex:1 1 100%;display:flex;align-items:center;gap:4px;order:2}
.ox-pdf-bar .nm input{flex:1;min-width:0;background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:6px 8px;font-size:16px}
.ox-pdf-bar .nm span{color:#aaa}
.ox-pdf-bar .ex{flex:1 1 100%;display:flex;align-items:center;gap:6px;order:2;color:#aaa;font-weight:500}
.ox-pdf-bar .ex select{flex:1;min-width:0;background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:6px 8px;font-size:16px}
.ox-pdf-bar .ex select option{color:#000}
.ox-pdf-bar button{order:3}.ox-pdf-bar .msg{order:1}
.ox-pdf-bar button{background:rgba(${ACCENT_RGB},.18);color:${ACCENT};border:1px solid ${ACCENT};border-radius:8px;padding:6px 10px;font-size:.76rem;font-weight:bold;cursor:pointer}
.ox-cards{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:10px}
.ox-card{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:8px 10px}
.ox-card .l{font-size:.68rem;color:#999}.ox-card .v{font-size:1.02rem;font-weight:bold;color:#fff;margin-top:2px}
.ox-h{font-size:.78rem;font-weight:bold;color:${ACCENT};margin:10px 0 6px}
.ox-chips{display:flex;gap:6px;flex-wrap:wrap}
.ox-chip{background:rgba(255,255,255,.05);color:#ccc;border:1px solid rgba(255,255,255,.12);border-radius:999px;padding:6px 10px;font-size:.74rem;cursor:pointer}
.ox-chip.active{background:rgba(${ACCENT_RGB},.2);border-color:${ACCENT};color:${ACCENT};font-weight:bold}
.ox-band{display:grid;grid-template-columns:104px 1fr 92px;align-items:center;gap:8px;margin-bottom:7px;font-size:.72rem;color:#ccc}
.ox-band .ox-bar{height:9px;background:rgba(255,255,255,.07);border-radius:5px;overflow:hidden}
.ox-band .ox-bar>div{height:100%;border-radius:5px}
.ox-band .r{text-align:right;color:#ddd}.ox-band small{display:block;color:#888;font-size:.62rem}
.ox-routecard{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:8px 10px;margin-bottom:8px}
.ox-routecard.active{border-color:${ACCENT};background:rgba(${ACCENT_RGB},.09)}
.ox-routecard .hd{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:.8rem;font-weight:bold;color:#fff;margin-bottom:6px}
.ox-routecard .hd i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}
.ox-routecard button{background:rgba(${ACCENT_RGB},.16);color:${ACCENT};border:1px solid ${ACCENT};border-radius:8px;padding:4px 10px;font-size:.72rem;font-weight:bold;cursor:pointer}
.ox-routecard .tag{font-size:.68rem;color:${ACCENT}}
.ox-grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;font-size:.78rem;color:#fff}
.ox-grid4 .l{font-size:.62rem;color:#999}.ox-delta{display:block;font-size:.66rem;color:#aaa}
.ox-worse{color:#ff8a65}.ox-better{color:#81c784}
.ox-seg{display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);
  border-radius:10px;padding:8px 10px;margin-bottom:6px;cursor:pointer;font-size:.78rem}
.ox-seg.active{border-color:#ffeb3b;background:rgba(255,235,59,.08)}
.ox-seg .badge{min-width:30px;text-align:center;border-radius:6px;padding:3px 6px;font-weight:bold;color:#fff;font-size:.74rem}
.ox-seg .m{flex:1;min-width:0}.ox-seg .m small{display:block;color:#999;font-size:.66rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ox-seg .n{text-align:right;white-space:nowrap}.ox-seg .n small{display:block;color:#aaa;font-size:.68rem}
.ox-note{font-size:.7rem;color:#888;margin:6px 0}
.ox-cmp-row{display:grid;grid-template-columns:1.25fr 1fr 1fr .9fr;gap:4px;font-size:.74rem;padding:5px 0;border-bottom:1px solid rgba(255,255,255,.07);align-items:baseline}
.ox-cmp-row.hd{font-weight:700;border-bottom:1px solid rgba(255,255,255,.25)}.ox-cmp-row .l{color:#9aa}.ox-cmp-row .d{color:#ffb74d;text-align:right}
.ox-cmp-row .v{color:#fff}.ox-cmp-row.hd i{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:4px}
.ox-hist-del{background:none;border:none;color:#aaa;font-size:16px;padding:6px 8px;cursor:pointer;margin-left:4px}
.ox-cmp-cv{width:100%;display:block;border-radius:8px;background:rgba(255,255,255,.04)}
.ox-car-chips{display:flex;gap:6px;overflow-x:auto;margin:0 0 6px;scrollbar-width:none}.ox-car-chips::-webkit-scrollbar{display:none}
.ox-car-chips button{flex:0 0 auto;background:rgba(255,255,255,.06);color:#ccc;border:1px solid rgba(255,255,255,.18);border-radius:14px;padding:4px 11px;font-size:.74rem;cursor:pointer}
.ox-car-chips button.active{background:rgba(255,59,48,.2);border-color:#ff3b30;color:#fff}
.ox-car-track{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none;-webkit-overflow-scrolling:touch}.ox-car-track::-webkit-scrollbar{display:none}
.ox-car-s{flex:0 0 100%;scroll-snap-align:center;scroll-snap-stop:always;min-width:0}
.ox-car-lg{display:flex;gap:12px;font-size:.72rem;color:#ccc;margin:0 0 4px;flex-wrap:wrap}.ox-car-lg i{display:inline-block;width:14px;height:3px;border-radius:2px;margin-right:4px;vertical-align:middle}
.ox-q{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1);border-radius:10px;padding:8px 10px;margin:8px 0;font-size:.76rem;color:#ddd}
.ox-q ul{margin:4px 0 4px 16px;padding:0}.ox-q li{margin:2px 0}
.ox-q.ok{border-color:rgba(129,199,132,.45)}.ox-q.warn{border-color:rgba(255,183,77,.5)}
.ox-q .qh{font-weight:700;margin-bottom:2px}.ox-q.ok .qh{color:#81c784}.ox-q.warn .qh{color:#ffb74d}
.ox-q .qd{display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center}
.ox-q button{background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:6px 10px;font-size:.74rem;cursor:pointer}
.ox-q button.pri{border-color:#ff3b30;background:rgba(255,59,48,.18)}
.ox-q button:disabled{opacity:.5}
.ox-hrmax{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:.74rem;color:#ccc;margin:0 0 8px}
.ox-hrmax input{width:64px;background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:5px 7px;font-size:16px;text-align:center}
.ox-hrmax small{color:#999;font-size:.66rem}
.ox-chip:disabled{opacity:.35;cursor:default}
.ox-pdf.ox-card-btn{padding:8px 9px;display:flex;align-items:center;justify-content:center}
.ox-pdf.ox-card-btn svg{width:18px;height:18px;display:block}
.ox-card-modal{position:fixed;inset:0;z-index:9300;display:flex;align-items:stretch;justify-content:center;background:rgba(6,6,8,.95);font-family:sans-serif;color:#eee;
  padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)}
.ox-card-modal .ox-cm-box{display:flex;flex-direction:column;width:100%;max-width:980px;min-height:0}
.ox-card-modal .ox-cm-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid rgba(${ACCENT_RGB},.45);font-size:.95rem;flex-shrink:0}
.ox-card-modal .ox-cm-head b{color:${ACCENT}}
.ox-card-modal .ox-cm-head button{background:rgba(${ACCENT_RGB},.14);color:${ACCENT};border:1px solid rgba(${ACCENT_RGB},.5);border-radius:8px;padding:5px 11px;font-size:.85rem;font-weight:bold;cursor:pointer}
.ox-card-modal .ox-cm-body{flex:1;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch;display:flex;flex-direction:column;gap:12px;padding:12px 14px 16px}
.ox-card-modal .ox-cm-prev{position:relative;display:flex;justify-content:center;flex-shrink:0}
.ox-card-modal .ox-cm-prev canvas{display:block;max-width:100%;max-height:46dvh;width:auto;height:auto;border-radius:10px;box-shadow:0 4px 18px rgba(0,0,0,.6);background:#1d2126}
.ox-card-modal .ox-cm-busy{position:absolute;inset:0;display:none;align-items:center;justify-content:center;text-align:center;background:rgba(8,8,10,.72);border-radius:10px;font-size:.85rem;color:#fff}
.ox-card-modal .ox-cm-ctl{display:flex;flex-direction:column;gap:10px;min-width:0}
.ox-card-modal .ox-cm-row{display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:#999}
.ox-card-modal .ox-cm-sw{display:flex;align-items:center;gap:8px;font-size:.8rem;color:#ddd}
.ox-card-modal .ox-cm-sw input{width:18px;height:18px;accent-color:${ACCENT}}
.ox-vid-modal{position:fixed;inset:0;z-index:9400;display:flex;flex-direction:column;align-items:center;background:#060608;font-family:sans-serif;color:#eee;padding:12px 14px 16px;gap:10px;overflow:auto}
.ox-vid-modal .ox-vm-head{display:flex;align-items:center;justify-content:space-between;width:100%;max-width:520px;font-size:.95rem;border-bottom:1px solid rgba(${ACCENT_RGB},.45);padding-bottom:8px}
.ox-vid-modal .ox-vm-head b{color:${ACCENT}}
.ox-vid-modal button{background:rgba(${ACCENT_RGB},.16);color:${ACCENT};border:1px solid ${ACCENT};border-radius:10px;padding:11px 14px;font-size:.9rem;font-weight:bold;cursor:pointer}
.ox-vid-modal button.ox-primary{background:${ACCENT};color:#fff}
.ox-vid-modal button:disabled{opacity:.45}
.ox-vid-modal .ox-vm-stage{position:relative;display:flex;justify-content:center;width:100%;max-width:520px}
.ox-vid-modal canvas,.ox-vid-modal video{display:block;max-width:100%;max-height:62dvh;width:auto;height:auto;border-radius:10px;box-shadow:0 4px 18px rgba(0,0,0,.6);background:#1d2126}
.ox-vid-modal .ox-vm-mode{display:flex;gap:8px;width:100%;max-width:520px}
.ox-vid-modal .ox-vm-mode button{flex:1;padding:8px 10px;font-size:.82rem;background:transparent}
.ox-vid-modal .ox-vm-mode button.on{background:rgba(${ACCENT_RGB},.22)}
.ox-vid-modal .ox-vm-msg{font-size:.85rem;color:#ddd;text-align:center;max-width:520px;min-height:2.4em}
.ox-vid-modal .ox-vm-act{display:flex;gap:8px;flex-wrap:wrap;width:100%;max-width:520px}
.ox-vid-modal .ox-vm-act button{flex:1 1 130px}
.ox-card-modal .ox-cm-act{display:flex;gap:8px;flex-wrap:wrap}
.ox-card-modal .ox-cm-act button{flex:1 1 140px;background:rgba(${ACCENT_RGB},.16);color:${ACCENT};border:1px solid ${ACCENT};border-radius:10px;padding:11px 12px;font-size:.88rem;font-weight:bold;cursor:pointer}
.ox-card-modal .ox-cm-act button.ox-primary{background:${ACCENT};color:#fff}
.ox-card-modal .ox-cm-act button:disabled{opacity:.45}
@media (orientation: landscape) and (max-height: 560px){
  .ox-card-modal .ox-cm-body{flex-direction:row;align-items:flex-start}
  .ox-card-modal .ox-cm-prev canvas{max-height:calc(100dvh - 76px)}
  .ox-card-modal .ox-cm-ctl{flex:1}
}
.ox-zoom{position:fixed;inset:0;z-index:9350;display:flex;flex-direction:column;gap:8px;box-sizing:border-box;background:#121214;color:#eee;font-family:system-ui,sans-serif;
  padding:calc(env(safe-area-inset-top,0px) + 8px) calc(env(safe-area-inset-right,0px) + 8px) calc(env(safe-area-inset-bottom,0px) + 8px) calc(env(safe-area-inset-left,0px) + 8px);
  touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none}
.ox-chip.ox-big{display:block;width:100%;height:36px;margin:6px 0}
.ox-z-head{display:flex;align-items:center;gap:10px;flex-shrink:0}
.ox-z-range{flex:1;min-width:0;font-size:.92rem;line-height:1.3}.ox-z-range small{display:block;color:#bbb;font-size:.76rem}
.ox-zoom button{background:rgba(${ACCENT_RGB},.16);color:${ACCENT};border:1px solid rgba(${ACCENT_RGB},.6);border-radius:10px;font-weight:bold;cursor:pointer;min-width:48px;height:44px;font-size:1.15rem;padding:0 12px}
.ox-zoom button[data-z="all"]{font-size:.85rem}
.ox-z-info{flex-shrink:0;display:grid;grid-template-columns:repeat(4,1fr);grid-auto-rows:32px;gap:3px 6px;background:rgba(255,255,255,.05);border-radius:10px;padding:5px 10px;box-sizing:border-box}
.ox-z-info small{display:block;color:#999;font-size:.64rem;line-height:1.2}.ox-z-info b{font-size:.9rem;white-space:nowrap}
.ox-z-info.ox-z-min{display:flex;align-items:center;justify-content:space-around;gap:6px;height:30px;padding:0 8px;overflow:hidden}
.ox-z-info.ox-z-min b{font-size:.82rem}
.ox-z-info.ox-z-min small{display:none}
.ox-z-info>div{min-width:0}.ox-z-info small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ox-zoom .ox-z-layers.ox-z-wrap{flex-wrap:wrap}.ox-zoom .ox-z-layers.ox-z-wrap button{flex:1 0 22%}
.ox-zoom .ox-z-head .ox-z-data{font-size:.8rem;flex-shrink:0}
.ox-z-layers{flex-shrink:0;display:flex;gap:6px}
.ox-zoom .ox-z-layers button{flex:1 1 0;min-width:0;height:32px;padding:0 2px;font-size:.74rem;white-space:nowrap;background:rgba(255,255,255,.05);color:#bbb;border:1px solid rgba(255,255,255,.14);border-radius:999px}
.ox-zoom .ox-z-layers button.active{color:var(--c);border-color:var(--c);background:rgba(255,255,255,.1)}
.ox-zoom .ox-z-layers button[data-m]{font-weight:bold;border-color:rgba(255,255,255,.4)}
.ox-z-main{position:relative;flex:1;min-height:0}
.ox-z-main svg,.ox-z-mini svg{position:absolute;inset:0;width:100%;height:100%;display:block}
.ox-z-foot{flex-shrink:0;display:flex;flex-direction:column;gap:8px}
.ox-z-mini{position:relative;height:44px;background:rgba(255,255,255,.04);border-radius:8px}
.ox-z-btns{display:flex;gap:8px}.ox-z-btns button{flex:1}
.ox-zoom .ox-z-btns button[data-z="prev"],.ox-zoom .ox-z-btns button[data-z="next"]{font-size:1.6rem;line-height:1}
.ox-zoom .ox-z-btns button:disabled{opacity:.3}
@media (orientation: landscape) and (max-height: 560px){
  .ox-zoom{gap:4px}
  .ox-z-head{pointer-events:none;position:absolute;top:calc(env(safe-area-inset-top,0px) + 6px);left:calc(env(safe-area-inset-left,0px) + 8px);right:calc(env(safe-area-inset-right,0px) + 8px)}
  .ox-z-range{max-width:24%;flex:0 0 24%}.ox-z-head button{pointer-events:auto}
  .ox-z-head .ox-z-data{margin-left:auto;height:38px}.ox-z-head .ox-z-x{height:38px}
  .ox-z-info{margin:0 132px 0 25%;min-height:44px;grid-template-columns:repeat(6,1fr);grid-auto-rows:28px;gap:1px 6px;padding:3px 8px}
  .ox-z-info small{font-size:.58rem;line-height:1.1}.ox-z-info b{font-size:.8rem;line-height:1.1}
  .ox-zoom .ox-z-layers button{height:26px}.ox-zoom .ox-z-layers.ox-z-wrap button{flex:1 1 0}
  .ox-z-info.ox-z-min{min-height:38px;height:38px}
}
@media (orientation: landscape) and (max-height: 560px) and (max-width: 740px){
  .ox-z-info{grid-template-columns:repeat(4,1fr)}
  .ox-z-foot{flex-direction:row;align-items:center}
  .ox-z-mini{flex:1;height:36px}.ox-z-btns button{flex:0 0 56px;height:36px}
}
.ox-pulse-marker{width:16px;height:16px;border-radius:50%;background:${ACCENT};border:2.5px solid #fff;box-shadow:0 0 0 0 rgba(${ACCENT_RGB},.7);
  animation:ox-pulse 1.4s infinite;pointer-events:none}
@keyframes ox-pulse{0%{box-shadow:0 0 0 0 rgba(${ACCENT_RGB},.7)}70%{box-shadow:0 0 0 14px rgba(${ACCENT_RGB},0)}100%{box-shadow:0 0 0 0 rgba(${ACCENT_RGB},0)}}
`;
            document.head.appendChild(st);
        }

        _ensureDom() {
            const mk = (id) => {
                let el = document.getElementById(id);
                if (!el) { el = document.createElement('div'); el.id = id; el.style.display = 'none'; document.body.appendChild(el); }
                return el;
            };
            this._topbar = mk('ox-stats-topbar');
            this._panel = mk('ox-stats-panel');
            if (!this._topbar.dataset.ready) {
                this._topbar.innerHTML = `<div class="ox-brand">
  <img src="${LOGO_URL}" alt="OruxMaps" class="ox-logo" onerror="this.style.display='none'">
  <div class="ox-title-wrap">
    <div class="ox-title">Análisis de Ruta</div>
    <div class="ox-subtitle" id="ox-track-subtitle" style="display:none"></div>
  </div>
</div>
<div class="ox-actions"><button type="button" id="ox-btn-refit">Reencuadrar</button>
<button type="button" id="ox-btn-close" class="ox-primary">Cerrar ✕</button></div>`;
                this._topbar.querySelector('#ox-btn-refit').addEventListener('click', () => {
                    this._stopPlay();
                    this._followCamera = false;
                    const followBtn = document.getElementById('ox-btn-follow');
                    if (followBtn) followBtn.classList.remove('active');

                    this._selectedSeg = null;
                    this._selectedClimb = null;
                    this._range = null;
                    this._removeHighlight();
                    document.querySelectorAll('[data-climb].active, .ox-seg.active').forEach((x) => x.classList.remove('active'));
                    this._drawRange(false);
                    this.fitRoute();
                    if (this._tab === 'compare') this._render();
                });
                this._topbar.querySelector('#ox-btn-close').addEventListener('click', () => this.close());
                this._topbar.dataset.ready = '1';
            }
            if (!this._panel.dataset.ready) {
                this._panel.innerHTML = `<div class="ox-grip" id="ox-grip" title="Arrastra para subir o bajar el panel"><i></i></div>
<div class="ox-mini" id="ox-mini"><button type="button" id="ox-mini-play" aria-label="Reproducir">${ico('play')}</button><span id="ox-mini-txt"></span></div>
<div class="ox-tabs" id="ox-tabs"></div><div id="ox-body"></div>`;
                this._initPanelDrag();
                this._panel.querySelector('#ox-tabs').addEventListener('click', (e) => {
                    if (e.target.closest('#ox-btn-help')) { this._openHelp(); return; }
                    if (e.target.closest('#ox-btn-pdf')) { this.exportPdf(); return; }
                    if (e.target.closest('#ox-btn-card')) { this.openShareCard(); return; }
                    const b = e.target.closest('.ox-tab');
                    if (!b || b.dataset.tab === this._tab) return;
                    this._tab = b.dataset.tab;
                    this._render();
                    this._centerActiveTab(false);
                });
                // El scroll no burbujea: se escucha en captura para actualizar los degradados de los bordes.
                this._panel.querySelector('#ox-tabs').addEventListener('scroll', () => this._updateTabFades(), true);
                this._panel.dataset.ready = '1';
            }
            this._body = this._panel.querySelector('#ox-body');
        }

        _updateHeaderBrand() {
            const sub = document.getElementById('ox-track-subtitle');
            if (!sub) return;
            const name = (this.planner && this.planner.trackName) ? String(this.planner.trackName).trim() : '';
            const act = (this.planner && this.planner.activity) ? String(this.planner.activity).trim() : '';
            if (name) {
                sub.textContent = name;
                if (act) { const sp = document.createElement('span'); sp.style.cssText = 'color:#9a9a9a'; sp.textContent = ' · ' + act; sub.appendChild(sp); }
                sub.style.display = 'block';
            } else {
                sub.textContent = '';
                sub.style.display = 'none';
            }
        }

        // ---------------------------------------------------------------- barra de pestañas deslizable
        _updateTabFades() {
            const wrap = this._panel && this._panel.querySelector('.ox-tabs-wrap'), sc = wrap && wrap.querySelector('.ox-tabs-scroll');
            if (!sc) return;
            wrap.classList.toggle('fade-l', sc.scrollLeft > 2);
            wrap.classList.toggle('fade-r', sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 2);
        }

        // Centra la pestaña activa en la barra (si hay desbordamiento) y actualiza los degradados.
        _centerActiveTab(instant) {
            const sc = this._panel && this._panel.querySelector('.ox-tabs-scroll');
            if (!sc) return;
            const act = sc.querySelector('.ox-tab.active');
            if (act && sc.scrollWidth > sc.clientWidth + 2) {
                const left = clamp(act.offsetLeft - (sc.clientWidth - act.offsetWidth) / 2, 0, sc.scrollWidth - sc.clientWidth);
                try { sc.scrollTo({ left, behavior: instant ? 'auto' : 'smooth' }); } catch (_) { sc.scrollLeft = left; }
            }
            this._updateTabFades();
        }

        // ---------------------------------------------------------------- sensores: cadencia (rpm) y potencia (W)
        // Devuelve null si el GPX no trae el dato en al menos la mitad de los puntos. Los huecos (sin etiqueta) no cuentan;
        // los ceros sí (sin pedalear). Las medias se ponderan por tiempo (pausas largas limitadas a 10 s).
        _sensorStats(key) {
            const prof = this._prof, arr = this.planner && this.planner[key];
            if (!prof || !arr || arr.length !== prof.n) return null;
            const ck = '_sens_' + key;
            if (prof[ck] !== undefined) return prof[ck];
            const n = prof.n, times = this.planner.times, ts = this._timeStats();
            let cnt = 0, mx = 0;
            for (let i = 0; i < n; i++) if (Number.isFinite(arr[i])) { cnt++; if (arr[i] > mx) mx = arr[i]; }
            if (cnt < 10 || cnt < n * 0.5 || !(mx > 0)) return (prof[ck] = null);
            const wOf = (i) => {
                if (i >= n - 1) return 0;
                if (ts) { const dt = (times[i + 1] - times[i]) / 1000; return Number.isFinite(dt) && dt > 0 ? Math.min(dt, 10) : 0; }
                return prof.dist[i + 1] - prof.dist[i];
            };
            const bins = key === 'cad'
                ? [{ n: 'Sin pedalear', lo: 0, hi: 0 }, { n: '1–59', lo: 1, hi: 59 }, { n: '60–79', lo: 60, hi: 79 }, { n: '80–99', lo: 80, hi: 99 }, { n: '100+', lo: 100, hi: 1e9 }]
                : [{ n: '0 W', lo: 0, hi: 0 }, { n: '1–99', lo: 1, hi: 99 }, { n: '100–149', lo: 100, hi: 149 }, { n: '150–199', lo: 150, hi: 199 }, { n: '200–249', lo: 200, hi: 249 }, { n: '250–299', lo: 250, hi: 299 }, { n: '300+', lo: 300, hi: 1e9 }];
            const bt = new Float64Array(bins.length);
            let wSum = 0, acc = 0, wNz = 0, accNz = 0, work = 0;
            for (let i = 0; i < n - 1; i++) {
                const v = arr[i], w = wOf(i);
                if (!Number.isFinite(v) || !(w > 0)) continue;
                wSum += w; acc += v * w; work += v * w;
                if (v > 0) { wNz += w; accNz += v * w; }
                for (let k = 0; k < bins.length; k++) if (v >= bins[k].lo && v <= bins[k].hi) { bt[k] += w; break; }
            }
            if (!(wSum > 0)) return (prof[ck] = null);
            // Potencia normalizada (NP): media móvil de 30 s sobre una malla de 1 s, media de la 4ª potencia y raíz cuarta.
            let np = null;
            if (key === 'pow' && ts) {
                const t0 = times[0], total = Math.floor((times[n - 1] - t0) / 1000);
                if (total >= 60 && total < 86400) {
                    const g = new Float64Array(total + 1).fill(NaN);
                    for (let i = 0; i < n - 1; i++) {
                        const v = arr[i]; if (!Number.isFinite(v) || !Number.isFinite(times[i]) || !Number.isFinite(times[i + 1])) continue;
                        const s0 = Math.round((times[i] - t0) / 1000), s1 = Math.min(Math.round((times[i + 1] - t0) / 1000), s0 + 10);
                        for (let t = s0; t < s1 && t <= total; t++) g[t] = v;
                    }
                    let run = 0, rc = 0, sum4 = 0, c4 = 0;
                    const win = [];
                    for (let t = 0; t <= total; t++) {
                        if (Number.isNaN(g[t])) continue;
                        win.push(g[t]); run += g[t];
                        if (win.length > 30) run -= win.shift();
                        if (win.length === 30) { const m = run / 30; sum4 += m * m * m * m; c4++; }
                    }
                    if (c4 > 0) np = Math.pow(sum4 / c4, 0.25);
                }
            }
            // Serie suavizada (≈ ±7 s) para la gráfica, rellenando huecos con el valor anterior.
            const dtAvg = ts && n > 1 ? ts.elapsed / (n - 1) : 0;
            const half = dtAvg > 0 ? Math.max(1, Math.min(15, Math.round(7.5 / dtAvg))) : 2;
            const fill = new Float64Array(n); let last = 0;
            for (let i = 0; i < n; i++) { if (Number.isFinite(arr[i])) last = arr[i]; fill[i] = last; }
            const pre = new Float64Array(n + 1);
            for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + fill[i];
            const sm = new Float64Array(n); let smMax = 0;
            for (let i = 0; i < n; i++) { const a = Math.max(0, i - half), b = Math.min(n - 1, i + half); sm[i] = (pre[b + 1] - pre[a]) / (b - a + 1); if (sm[i] > smMax) smMax = sm[i]; }
            return (prof[ck] = { avg: acc / wSum, avgNz: wNz > 0 ? accNz / wNz : 0, max: mx, pctZero: ((wSum - wNz) / wSum) * 100,
                np, kj: ts ? work / 1000 : null, bins, bt, wSum, sm, smMax, byTime: !!ts });
        }

        // Temperatura (°C): media ponderada, mínima, máxima y serie suavizada. Puede ser negativa, por eso no usa _sensorStats.
        _tempStats() {
            const prof = this._prof, arr = this.planner && this.planner.temp;
            if (!prof || !arr || arr.length !== prof.n) return null;
            if (prof._tempSt !== undefined) return prof._tempSt;
            const n = prof.n, times = this.planner.times, ts = this._timeStats();
            let cnt = 0, mn = Infinity, mx = -Infinity, first = null, last = null;
            for (let i = 0; i < n; i++) if (Number.isFinite(arr[i])) { cnt++; if (arr[i] < mn) mn = arr[i]; if (arr[i] > mx) mx = arr[i]; if (first === null) first = arr[i]; last = arr[i]; }
            if (cnt < 10 || cnt < n * 0.5) return (prof._tempSt = null);
            let wSum = 0, acc = 0;
            for (let i = 0; i < n - 1; i++) {
                const v = arr[i]; if (!Number.isFinite(v)) continue;
                let w = prof.dist[i + 1] - prof.dist[i];
                if (ts) { const dt = (times[i + 1] - times[i]) / 1000; w = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 10) : 0; }
                if (w > 0) { wSum += w; acc += v * w; }
            }
            const avg = wSum > 0 ? acc / wSum : (mn + mx) / 2;
            const half = Math.max(2, Math.round(n / 120));
            const fill = new Float64Array(n); let prev = first;
            for (let i = 0; i < n; i++) { if (Number.isFinite(arr[i])) prev = arr[i]; fill[i] = prev; }
            const pre = new Float64Array(n + 1);
            for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + fill[i];
            const sm = new Float64Array(n); let smMin = Infinity, smMax = -Infinity;
            for (let i = 0; i < n; i++) { const a = Math.max(0, i - half), b = Math.min(n - 1, i + half); sm[i] = (pre[b + 1] - pre[a]) / (b - a + 1); if (sm[i] < smMin) smMin = sm[i]; if (sm[i] > smMax) smMax = sm[i]; }
            return (prof._tempSt = { avg, min: mn, max: mx, first, last, sm, smMin, smMax });
        }

        // Media y máximo de un sensor entre los puntos a..b (solo valores medidos); null si no hay datos.
        _sensRange(key, a, b) {
            const arr = this.planner && this.planner[key];
            if (!arr || !(key === 'temp' ? this._tempStats() : this._sensorStats(key))) return null;
            let s = 0, c = 0, mx = -Infinity, mn = Infinity;
            for (let i = Math.max(0, a); i <= Math.min(this._prof.n - 1, b); i++) { const v = arr[i]; if (!Number.isFinite(v)) continue; s += v; c++; if (v > mx) mx = v; if (v < mn) mn = v; }
            return c ? { avg: s / c, max: mx, min: mn } : null;
        }

        // Tramo ampliado y cursor compartidos, sobre las gráficas pequeñas de sensores.
        _sensMarks(xOf, pt, ph) {
            const prof = this._prof, V = this._view && this._view.prof === prof ? this._view : null;
            let out = '';
            if (V) { const x = xOf(Math.min(V.z0, prof.total)); out += `<rect x="${x.toFixed(1)}" y="${pt}" width="${Math.max(1, xOf(Math.min(V.z1, prof.total)) - x).toFixed(1)}" height="${ph}" fill="rgba(${ACCENT_RGB},.13)"/>`; }
            if (!this._measure && this._playDist > 0) { const x = xOf(Math.min(this._playDist, prof.total)).toFixed(1); out += `<line x1="${x}" x2="${x}" y1="${pt}" y2="${pt + ph}" stroke="#fff" stroke-dasharray="3 2"/>`; }
            return out;
        }

        _bindSensor(body, key, sm, unit, g, again) {
            const prof = this._prof, svg = body.querySelector('svg.ox-sens');
            body.querySelector('.ox-big').addEventListener('click', () => this._openZoom({ focus: key }));
            if (!this._measure && this._playDist > 0) {
                const i = floorIdx(prof.dist, Math.min(this._playDist, prof.total));
                svg.insertAdjacentHTML('afterend', `<div class="ox-note">km ${comma((this._playDist / 1000).toFixed(2))}: <b>${comma(sm[i].toFixed(key === 'temp' ? 1 : 0))} ${unit}</b></div>`);
            }
            svg.addEventListener('click', (e) => {
                if (this._measure) return;
                const r = svg.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * g.W;
                this._playDist = clamp((x - g.pl) / g.pw, 0, 1) * prof.total;
                const st = body.scrollTop; again(); body.scrollTop = st;
            });
        }

        _renderTempTab(body) {
            const st = this._tempStats(), prof = this._prof;
            if (!st) { body.innerHTML = `<div class="ox-note" style="margin:18px 4px">Este track no trae temperatura.</div>`; return; }
            const color = '#ff5252', t1 = (v) => comma(v.toFixed(1)) + ' °C';
            const cards = [['Temperatura media', t1(st.avg)], ['Mínima', t1(st.min)], ['Máxima', t1(st.max)], ['Al empezar', t1(st.first)], ['Al terminar', t1(st.last)], ['Variación', (st.last - st.first >= 0 ? '+' : '−') + comma(Math.abs(st.last - st.first).toFixed(1)) + ' °C']];
            let html = `<div class="ox-cards">${cards.map(([l, v]) => `<div class="ox-card"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>`;
            const W = Math.max(240, body.clientWidth - 20 || 320), H = 130, pl = 34, pr = 6, pt = 8, pb = 16;
            const pw = W - pl - pr, ph = H - pt - pb;
            let lo = Math.floor(st.smMin - 1), hi = Math.ceil(st.smMax + 1);
            if (hi - lo < 4) { const m = (hi + lo) / 2; lo = Math.floor(m - 2); hi = Math.ceil(m + 2); }
            const xOf = (d) => pl + (d / prof.total) * pw, yOf = (v) => pt + ph - ((v - lo) / (hi - lo)) * ph;
            const step = Math.max(1, Math.floor(prof.n / 400));
            let line = '', ele = '';
            for (let i = 0; i < prof.n; i += step) line += (line ? ' L' : 'M') + xOf(prof.dist[i]).toFixed(1) + ',' + yOf(st.sm[i]).toFixed(1);
            if (prof.hasEle && prof.max > prof.min) {
                for (let i = 0; i < prof.n; i += step) ele += (ele ? ' L' : 'M') + xOf(prof.dist[i]).toFixed(1) + ',' + (pt + ph - ((prof.ele[i] - prof.min) / (prof.max - prof.min)) * ph * 0.6).toFixed(1);
                ele += ` L${xOf(prof.total).toFixed(1)},${pt + ph} L${pl},${pt + ph} Z`;
            }
            const yt = [0, 0.5, 1].map((f) => { const v = lo + (hi - lo) * f; return `<text x="${pl - 4}" y="${(yOf(v) + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#888">${comma(v.toFixed(1).replace(/\.0$/, ''))}</text><line x1="${pl}" x2="${W - pr}" y1="${yOf(v).toFixed(1)}" y2="${yOf(v).toFixed(1)}" stroke="rgba(255,255,255,.08)"/>`; }).join('');
            const kmStep = niceStep(prof.total / 1000 / 5);
            let xt = '';
            for (let k = 0; k * kmStep * 1000 <= prof.total; k++) xt += `<text x="${xOf(k * kmStep * 1000).toFixed(1)}" y="${H - 3}" text-anchor="middle" font-size="9" fill="#888">${comma(String(k * kmStep))}</text>`;
            html += `<div class="ox-h">Temperatura a lo largo del recorrido <small style="color:#888">(°C; km en el eje)</small></div>`
                + `<button type="button" class="ox-chip ox-big">${ico('expand')} Ampliar la gráfica</button><svg class="ox-sens" viewBox="0 0 ${W} ${H}" width="100%" style="display:block">${this._sensMarks(xOf, pt, ph)}${yt}${xt}${ele ? `<path d="${ele}" fill="rgba(255,255,255,.07)"/>` : ''}<path d="${line}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
            html += `<div class="ox-note">La temperatura es la que registra el sensor de tu móvil o de la baliza conectada; con el móvil en el bolsillo o al sol puede marcar más que el aire.</div>`;
            body.innerHTML = html;
            this._bindSensor(body, 'temp', st.sm, '°C', { W, pl, pw }, () => this._renderTempTab(body));
        }

        _renderSensorTab(body, tab) {
            const key = tab, st = this._sensorStats(key), prof = this._prof;
            if (!st) { body.innerHTML = `<div class="ox-note" style="margin:18px 4px">Este track no trae ese dato.</div>`; return; }
            const isPow = key === 'pow', unit = isPow ? 'W' : 'rpm', color = isPow ? '#ffb300' : '#4dd0e1';
            const r0 = (v) => Math.round(v) + ' ' + unit;
            const cards = isPow
                ? [['Potencia media', r0(st.avg)], ['Media pedaleando', r0(st.avgNz)], ['Potencia máxima', r0(st.max)],
                   ...(st.np ? [['Potencia normalizada', r0(st.np)]] : []), ...(st.kj != null ? [['Trabajo', Math.round(st.kj) + ' kJ']] : []), ['Tiempo a 0 W', comma(st.pctZero.toFixed(0)) + ' %']]
                : [['Cadencia media', r0(st.avg)], ['Media pedaleando', r0(st.avgNz)], ['Cadencia máxima', r0(st.max)], ['Sin pedalear', comma(st.pctZero.toFixed(0)) + ' %']];
            let html = `<div class="ox-cards">${cards.map(([l, v]) => `<div class="ox-card"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>`;
            // Gráfica sobre la distancia (altitud de fondo, sin escala).
            const W = Math.max(240, body.clientWidth - 20 || 320), H = 120, pl = 30, pr = 6, pt = 8, pb = 16;
            const pw = W - pl - pr, ph = H - pt - pb, yMax = Math.max(10, Math.ceil(st.smMax / 10) * 10);
            const xOf = (d) => pl + (d / prof.total) * pw, yOf = (v) => pt + ph - (v / yMax) * ph;
            const step = Math.max(1, Math.floor(prof.n / 400));
            let line = '', ele = '';
            for (let i = 0; i < prof.n; i += step) line += (line ? ' L' : 'M') + xOf(prof.dist[i]).toFixed(1) + ',' + yOf(st.sm[i]).toFixed(1);
            if (prof.hasEle && prof.max > prof.min) {
                for (let i = 0; i < prof.n; i += step) ele += (ele ? ' L' : 'M') + xOf(prof.dist[i]).toFixed(1) + ',' + (pt + ph - ((prof.ele[i] - prof.min) / (prof.max - prof.min)) * ph * 0.6).toFixed(1);
                ele += ` L${xOf(prof.total).toFixed(1)},${pt + ph} L${pl},${pt + ph} Z`;
            }
            const yt = [0, 0.5, 1].map((f) => `<text x="${pl - 4}" y="${(yOf(yMax * f) + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#888">${Math.round(yMax * f)}</text><line x1="${pl}" x2="${W - pr}" y1="${yOf(yMax * f).toFixed(1)}" y2="${yOf(yMax * f).toFixed(1)}" stroke="rgba(255,255,255,.08)"/>`).join('');
            const kmStep = niceStep(prof.total / 1000 / 5);
            let xt = '';
            for (let k = 0; k * kmStep * 1000 <= prof.total; k++) xt += `<text x="${xOf(k * kmStep * 1000).toFixed(1)}" y="${H - 3}" text-anchor="middle" font-size="9" fill="#888">${comma(String(k * kmStep))}</text>`;
            html += `<div class="ox-h">${isPow ? 'Potencia' : 'Cadencia'} a lo largo del recorrido <small style="color:#888">(${unit}, media de ≈15 s; km en el eje)</small></div>`
                + `<button type="button" class="ox-chip ox-big">${ico('expand')} Ampliar la gráfica</button><svg class="ox-sens" viewBox="0 0 ${W} ${H}" width="100%" style="display:block">${this._sensMarks(xOf, pt, ph)}${yt}${xt}${ele ? `<path d="${ele}" fill="rgba(255,255,255,.07)"/>` : ''}<path d="${line}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
            // Distribución del tiempo por rangos.
            const mxT = Math.max(...st.bt) || 1;
            html += `<div class="ox-h">Distribución del ${st.byTime ? 'tiempo' : 'recorrido'}</div>` + st.bins.map((b, i) => {
                const pct = (st.bt[i] / st.wSum) * 100;
                return `<div class="ox-band"><div><span style="color:${color};font-weight:bold">${b.n}</span></div><div class="ox-bar"><div style="width:${(st.bt[i] / mxT * 100).toFixed(1)}%;background:${color}"></div></div><div class="r">${Math.round(pct)} %${st.byTime ? `<small>${fmtTime(st.bt[i])}</small>` : ''}</div></div>`;
            }).join('');
            if (isPow) html += `<div class="ox-note">Potencia normalizada: media móvil de 30 s elevada a la cuarta. Las zonas por FTP y la relación W/kg necesitan tu FTP y tu peso (aún no se piden).</div>`;
            body.innerHTML = html;
            this._bindSensor(body, key, st.sm, unit, { W, pl, pw }, () => this._renderSensorTab(body, tab));
        }

        // ---------------------------------------------------------------- pestaña: segmentos del GPX (<trkseg>)
        _trkSegs() {
            const sg = (this.planner && this.planner.trackSegs) || [], n = this._prof ? this._prof.n : 0;
            return n ? sg.filter((x) => x.a >= 0 && x.b < n && x.b > x.a) : [];
        }

        // Tiempo en movimiento entre los puntos a..b (mismo criterio que _timeStats).
        _movingBetween(a, b) {
            const prof = this._prof, times = this.planner.times;
            if (!times) return 0;
            let mv = 0;
            for (let i = a; i < b; i++) {
                if (!Number.isFinite(times[i]) || !Number.isFinite(times[i + 1])) continue;
                const dt = (times[i + 1] - times[i]) / 1000;
                if (dt > 0 && (prof.dist[i + 1] - prof.dist[i]) / dt >= MOVING_MIN_MS) mv += dt;
            }
            return mv;
        }

        // Datos de cada segmento del GPX (compartido por la pestaña y el PDF). gapBefore = pausa (s) respecto al anterior.
        _segItems() {
            const prof = this._prof, segs = this._trkSegs(), times = this.planner.times || [];
            const ts = this._timeStats(), hs = this._hrStats();
            const items = segs.map((sg) => {
                const len = prof.dist[sg.b] - prof.dist[sg.a];
                const sec = ts && Number.isFinite(times[sg.a]) && Number.isFinite(times[sg.b]) && times[sg.b] > times[sg.a] ? (times[sg.b] - times[sg.a]) / 1000 : 0;
                const gl = prof.hasEle ? this._gainLoss(prof.ele, sg.a, sg.b, 2) : null;
                return { ...sg, len, sec, mv: sec ? this._movingBetween(sg.a, sg.b) : 0, gl, hr: hs ? this._hrRange(sg.a, sg.b) : null,
                    cad: this._sensRange('cad', sg.a, sg.b), pow: this._sensRange('pow', sg.a, sg.b), d0: prof.dist[sg.a], d1: prof.dist[sg.b], gapBefore: 0 };
            });
            if (ts) items.forEach((c, i) => {
                if (!i) return;
                const g = (times[c.a] - times[items[i - 1].b]) / 1000;
                c.gapBefore = Number.isFinite(g) && g >= 60 ? g : 0;
            });
            return items;
        }

        _renderTrackSegsTab(body) {
            const prof = this._prof, times = this.planner.times || [];
            const ts = this._timeStats(), fmtSp = this._speedFmt(ts);
            const items = this._segItems();
            if (items.length < 2) { body.innerHTML = `<div class="ox-note" style="margin:18px 4px">Este track no está dividido en segmentos.</div>`; return; }
            const gapOf = (i) => items[i].gapBefore;
            const inSeg = items.reduce((t, x) => t + x.sec, 0), pauses = items.reduce((t, x, i) => t + gapOf(i), 0);
            let html = `<div class="ox-note" style="margin:0 0 8px"><b style="color:#fff">${items.length} segmentos</b> · ${fmtKm(items.reduce((t, x) => t + x.len, 0))}`
                + (inSeg ? ` · ${ico('time')} ${fmtTime(inSeg)}` : '') + (pauses ? ` · pausas entre segmentos ${fmtTime(pauses)}` : '') + `.</div>`;
            items.forEach((c, i) => {
                const g = gapOf(i);
                if (g) html += `<div class="ox-note" style="margin:2px 4px;text-align:center;font-size:.7rem">${ico('pause')} Pausa de ${fmtTime(g)} antes del segmento ${i + 1}</div>`;
                const col = prof.hasEle ? BANDS[bandOf(c.len > 0 ? ((prof.ele[c.b] - prof.ele[c.a]) / c.len) * 100 : 0)].color : '#555';
                html += `<div class="ox-seg" data-item="${i}"><span class="badge" style="background:${col}">${i + 1}</span>
<div class="m"><b>${esc(c.name)}</b><small>km ${comma((c.d0 / 1000).toFixed(1))} → ${comma((c.d1 / 1000).toFixed(1))} · ${fmtKm(c.len)}</small>`
                    + (c.sec ? `<small>${ico('time')} ${fmtTime(c.sec)}${c.mv ? ' (mov. ' + fmtTime(c.mv) + ')' : ''} · ${fmtSp(c.len / (c.mv || c.sec))}</small>` : '')
                    + (c.hr ? `<small>${ico('heart')} ${Math.round(c.hr.avg)} ppm · máx ${Math.round(c.hr.max)}</small>` : '')
                    + (c.pow || c.cad ? `<small>${c.pow ? ico('bolt') + ' ' + Math.round(c.pow.avg) + ' W' : ''}${c.pow && c.cad ? ' · ' : ''}${c.cad ? '⟳ ' + Math.round(c.cad.avg) + ' rpm' : ''}</small>` : '') + `</div>`
                    + `<div class="n">${c.gl ? `<span style="color:#81c784">+${Math.round(c.gl.up)} m</span><small style="color:#e57373">−${Math.round(c.gl.down)} m</small>` : ''}</div></div>`;
            });
            html += `<div class="ox-note">Segmentos tal como vienen en el GPX. Pulsa uno para verlo en el mapa; púlsalo de nuevo para quitar el resalte.</div>`;
            body.innerHTML = html;
            body.querySelectorAll('[data-item]').forEach((el) => el.addEventListener('click', () => {
                const i = parseInt(el.dataset.item, 10), c = items[i];
                if (this._selectedClimb === i) {
                    this._selectedClimb = null; this._removeHighlight(); this.fitRoute();
                } else {
                    const slice = prof.coords.slice(c.a, c.b + 1);
                    if (slice.length < 2) return;
                    this._selectedClimb = i; this._setHighlight(slice); this._fitCoords(slice);
                }
                body.querySelectorAll('[data-item]').forEach((x) => x.classList.toggle('active', parseInt(x.dataset.item, 10) === this._selectedClimb));
            }));
        }

        // ---------------------------------------------------------------- exportación: waypoints, GPX clonado y KMZ
        // Waypoints propios del análisis: Inicio (con el informe PDF en el KMZ), Final y las subidas destacadas.
        _exportWaypoints() {
            const prof = this._prof, ts = this._timeStats();
            if (!prof || !prof.coords || prof.n < 2) return [];
            const p0 = prof.coords[0], p1 = prof.coords[prof.n - 1];
            const lines = [`Distancia ${fmtKm(prof.total)}`];
            if (prof.hasEle) lines.push(`Desnivel +${Math.round(prof.gain)} m / -${Math.round(prof.loss)} m`);
            if (ts) lines.push(`Tiempo ${fmtTime(ts.elapsed)} (en movimiento ${fmtTime(ts.moving)})`);
            const out = [
                { name: 'Inicio', description: lines.join('\n'), lat: p0[1], lon: p0[0], ele: prof.hasEle ? prof.ele[0] : undefined, type: 'Inicio', start: true },
                { name: 'Final', description: lines.join('\n'), lat: p1[1], lon: p1[0], ele: prof.hasEle ? prof.ele[prof.n - 1] : undefined, type: 'Final', end: true }
            ];
            return out.concat(this._climbWaypoints());
        }

        // Plan de segmentos "por subidas": el track entero cortado en Subida 1, Tramo 1, Subida 2… (cada corte comparte el punto de unión
        // para que la línea no se rompa). Las subidas llevan el color de su pendiente media; los tramos, un gris neutro. color = AABBGGRR (KML).
        _climbSegPlan() {
            const prof = this._prof;
            if (!prof || !prof.hasEle || prof.n < 3) return null;
            const climbs = this._getClimbs(prof).filter((c) => c.b > c.a);
            if (!climbs.length) return null;
            const kml = (hex) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex); return m ? ('ff' + m[3] + m[2] + m[1]).toLowerCase() : 'ffff0000'; };
            const out = []; let cur = 0, nT = 0, nC = 0;
            climbs.forEach((c) => {
                if (c.a < cur) return;
                if (c.a > cur) out.push({ name: 'Tramo ' + (++nT), a: cur, b: c.a, color: 'ffa6a09a', kind: 'tramo' });
                out.push({ name: 'Subida ' + (++nC), a: c.a, b: c.b, color: kml(BANDS[bandOf(c.avg)].color), kind: 'subida' });
                cur = c.b;
            });
            if (cur < prof.n - 1) out.push({ name: 'Tramo ' + (++nT), a: cur, b: prof.n - 1, color: 'ffa6a09a', kind: 'tramo' });
            return out;
        }

        // Clona el GPX original (sensores, segmentos, extensiones, waypoints de Orux…) y solo le añade nuestros waypoints.
        _buildGpxClone(segMode) {
            const src = this.planner && this.planner.sourceGpx;
            if (!src) return null;
            const doc = new DOMParser().parseFromString(src, 'application/xml');
            const root = doc.documentElement;
            if (!root || doc.querySelector('parsererror') || root.localName !== 'gpx') return null;
            const ns = root.namespaceURI;
            const mk = (tag, txt) => { const e = doc.createElementNS(ns, tag); if (txt != null) e.textContent = txt; return e; };
            const kids = Array.from(root.children);
            const existing = kids.filter((e) => e.localName === 'wpt').map((e) => {
                const nm = Array.from(e.children).find((c) => c.localName === 'name');
                return { lat: parseFloat(e.getAttribute('lat')), lon: parseFloat(e.getAttribute('lon')), name: nm ? nm.textContent : '' };
            });
            const near = (w, e) => Math.hypot((w.lat - e.lat) * 111320, (w.lon - e.lon) * 111320 * Math.cos(w.lat * Math.PI / 180)) < 30;
            const anchor = kids.find((e) => e.localName === 'rte' || e.localName === 'trk') || null;
            const hasClimbWps = existing.some((e) => /^Subida \d+/i.test(e.name));   // GPX ya exportado antes por OtroMundo
            this._exportWaypoints().forEach((w) => {
                if (w.type === 'Subida' && hasClimbWps) return;
                // Si el GPX ya trae un waypoint de inicio/final en el mismo sitio, no se duplica.
                if (w.start && existing.some((e) => /inicio|start|salida/i.test(e.name) && near(w, e))) return;
                if (w.end && existing.some((e) => /final|fin\b|end|meta/i.test(e.name) && near(w, e))) return;
                const el = doc.createElementNS(ns, 'wpt');
                el.setAttribute('lat', w.lat.toFixed(7)); el.setAttribute('lon', w.lon.toFixed(7));
                if (Number.isFinite(w.ele)) el.appendChild(mk('ele', Math.round(w.ele * 10) / 10));
                el.appendChild(mk('name', w.name));
                el.appendChild(mk('desc', w.description));
                if (w.type) el.appendChild(mk('type', w.type));
                root.insertBefore(el, anchor);
            });
            // Segmentos por subidas: se rehace el <trk> con un <trkseg> por Subida/Tramo (nombre en la extensión de Orux).
            const plan = (segMode === 'climbs' || segMode === 'climbsc') ? this._climbSegPlan() : null;
            const trks = Array.from(root.children).filter((e) => e.localName === 'trk');
            if (plan && trks.length === 1) {
                const trk = trks[0], all = [];
                Array.from(trk.children).filter((e) => e.localName === 'trkseg').forEach((sg) => Array.from(sg.children).filter((e) => e.localName === 'trkpt').forEach((pt) => all.push(pt)));
                const kept = all.filter((pt) => { const la = parseFloat(pt.getAttribute('lat')), lo = parseFloat(pt.getAttribute('lon')); return Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180; });
                if (kept.length === this._prof.n) {
                    Array.from(trk.children).filter((e) => e.localName === 'trkseg').forEach((sg) => trk.removeChild(sg));
                    const OM = 'http://www.oruxmaps.com/oruxmapsextensions/1/0';
                    plan.forEach((sg) => {
                        const seg = doc.createElementNS(ns, 'trkseg');
                        for (let i = sg.a; i <= sg.b; i++) seg.appendChild(kept[i].cloneNode(true));
                        const ex = doc.createElementNS(ns, 'extensions'), ox = doc.createElementNS(OM, 'om:oruxmapsextensions'), nm = doc.createElementNS(OM, 'om:ext');
                        nm.setAttribute('type', 'NAME'); nm.setAttribute('subtype', '0'); nm.textContent = sg.name;
                        ox.appendChild(nm); ex.appendChild(ox); seg.appendChild(ex);
                        trk.appendChild(seg);
                    });
                }
            }
            let xml = new XMLSerializer().serializeToString(doc);
            if (!/^\s*<\?xml/.test(xml)) xml = '<?xml version="1.0" encoding="UTF-8" standalone="no" ?>\n' + xml;
            return new Blob([xml], { type: 'application/gpx+xml' });
        }

        // ---- Láminas por subida (carrusel de fotos del waypoint en OruxMaps) ----
        // Lámina 1: mapa con la subida resaltada y el resto de la ruta atenuado.
        async _climbMapJpg(c, idx, total) {
            const F = { w: 1080, h: 1350, top: 0.16, bottom: 0.20 }, prof = this._prof;
            try { await this._logoImage(); } catch (_) { /* sin logo */ }
            let mapRes = null;
            try { mapRes = await this._captureCardMap('4:5', false, { F, range: { i0: c.a, i1: c.b }, all: true, maxZoom: 16 }); } catch (_) { mapRes = null; }
            const W = F.w, H = F.h, L = PDF_I18N.es;
            const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
            const g = cv.getContext('2d');
            let pts, all = null, A, B;
            if (mapRes && mapRes.cv) { g.drawImage(mapRes.cv, 0, 0); pts = mapRes.pts; all = mapRes.all; A = mapRes.a; B = mapRes.b; }
            else {
                g.fillStyle = '#1d2126'; g.fillRect(0, 0, W, H);
                g.strokeStyle = 'rgba(255,255,255,.05)'; g.lineWidth = 2;
                for (let x = 0; x <= W; x += 90) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
                for (let y = 0; y <= H; y += 90) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
                const ii = this._cardSampleIdx(c.a, c.b);
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                ii.forEach((i) => { const q = prof.coords[i]; minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); });
                const kx = Math.cos(((minY + maxY) / 2) * Math.PI / 180), sx = Math.max(1e-9, (maxX - minX) * kx), sy = Math.max(1e-9, maxY - minY);
                const by0 = H * F.top, by1 = H * (1 - F.bottom), bx = W * 0.1, sc = Math.min((W - 2 * bx) / sx, (by1 - by0) / sy);
                const ox = (W - sx * sc) / 2, oy = by0 + ((by1 - by0) - sy * sc) / 2;
                const pj = (i) => [ox + (prof.coords[i][0] - minX) * kx * sc, oy + (maxY - prof.coords[i][1]) * sc];
                pts = ii.map(pj); A = pj(c.a); B = pj(c.b);
            }
            const line = (arr, w, col) => { g.beginPath(); arr.forEach((q, k) => (k ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); g.lineWidth = w; g.strokeStyle = col; g.lineJoin = 'round'; g.lineCap = 'round'; g.stroke(); };
            if (all) line(all, 7, 'rgba(255,255,255,.55)');
            line(pts, 17, '#fff'); line(pts, 10, ACCENT);
            const dot = (q, col) => { g.beginPath(); g.arc(q[0], q[1], 17, 0, 6.2832); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(q[0], q[1], 11, 0, 6.2832); g.fillStyle = col; g.fill(); };
            dot(A, '#2e9b4e'); dot(B, '#111');
            // cabecera y pie sobre degradados oscuros para que se lea sobre cualquier mapa
            const gt = g.createLinearGradient(0, 0, 0, 250); gt.addColorStop(0, 'rgba(10,12,15,.9)'); gt.addColorStop(1, 'rgba(10,12,15,0)');
            g.fillStyle = gt; g.fillRect(0, 0, W, 250);
            const gb = g.createLinearGradient(0, H - 330, 0, H); gb.addColorStop(0, 'rgba(10,12,15,0)'); gb.addColorStop(0.45, 'rgba(10,12,15,.88)'); gb.addColorStop(1, 'rgba(10,12,15,.95)');
            g.fillStyle = gb; g.fillRect(0, H - 330, W, 330);
            g.fillStyle = ACCENT; g.fillRect(60, 52, 9, 108);
            g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.fillStyle = '#fff'; g.font = `bold 70px ${CARD_FONT}`;
            g.fillText(`Subida ${idx + 1}${total > 1 ? ' de ' + total : ''}`, 88, 108);
            g.font = `500 34px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.85)';
            g.fillText(`Km ${comma((c.d0 / 1000).toFixed(1))} – ${comma((c.d1 / 1000).toFixed(1))}`, 88, 154);
            const fig = [[`+${Math.round(c.gain)} m`, 'Desnivel'], [fmtKm(c.len), 'Distancia'], [fmtPct(c.avg, true), 'Pend. media']];
            fig.forEach(([v, l], k) => {
                const x = 60 + k * 330;
                g.fillStyle = '#fff'; g.font = `bold 64px ${CARD_FONT}`; g.fillText(v, x, H - 124);
                g.fillStyle = 'rgba(255,255,255,.65)'; g.font = `500 26px ${CARD_FONT}`; g.fillText(l, x, H - 86);
            });
            const wm = this._wmImg || null;
            let wmW = 0;
            if (wm) { wmW = Math.min(340, 64 * wm.naturalWidth / wm.naturalHeight); const wH = wmW * wm.naturalHeight / wm.naturalWidth; g.drawImage(wm, W - 60 - wmW, H - 28 - wH, wmW, wH); }
            if (mapRes && mapRes.cv) {
                g.font = `400 17px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.72)';
                const t = this._mapAttribution(L), maxW = W - 120 - (wmW ? wmW + 24 : 0);
                let ln = t; while (ln.length > 4 && g.measureText(ln).width > maxW) ln = ln.slice(0, -2);
                g.fillText(ln === t ? t : ln.trimEnd() + '…', 60, H - 34);
            }
            return new Promise((res) => cv.toBlob((b) => res(b), 'image/jpeg', 0.88));
        }

        // Lámina 3: pulso, potencia y cadencia a lo largo de la subida (solo los que traen datos).
        async _climbSensorsPng(c, idx, total) {
            const prof = this._prof, W = 1080, H = 1350, hs = this._hrStats();
            const defs = [];
            const hr = this._hrRange(c.a, c.b);
            if (hr && hs) defs.push({ t: 'Pulso', u: 'ppm', col: '#ff5252', r: hr, v: (i) => hs.raw[i] });
            const pw = this._sensRange('pow', c.a, c.b);
            if (pw) defs.push({ t: 'Potencia', u: 'W', col: '#ffb300', r: pw, v: (i) => this.planner.pow[i] });
            const cd = this._sensRange('cad', c.a, c.b);
            if (cd) defs.push({ t: 'Cadencia', u: 'rpm', col: '#4dd0e1', r: cd, v: (i) => this.planner.cad[i] });
            const tp = this._sensRange('temp', c.a, c.b);
            if (tp) defs.push({ t: 'Temperatura', u: '°C', col: '#ff8a65', r: tp, v: (i) => this.planner.temp[i], dec: 1, rng: true });
            if (!defs.length) return null;
            try { await this._logoImage(); } catch (_) { /* sin logo */ }
            const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
            const g = cv.getContext('2d');
            g.fillStyle = '#15181c'; g.fillRect(0, 0, W, H);
            g.fillStyle = ACCENT; g.fillRect(60, 56, 9, 108);
            g.fillStyle = '#fff'; g.font = `bold 70px ${CARD_FONT}`; g.textBaseline = 'alphabetic'; g.textAlign = 'left';
            g.fillText(`Subida ${idx + 1}${total > 1 ? ' de ' + total : ''}`, 88, 112);
            g.font = `500 34px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.82)';
            g.fillText('Sensores durante la subida', 88, 158);
            const top = 220, bottom = H - 150, gap = 36, ph = (bottom - top - gap * (defs.length - 1)) / defs.length;
            const px = 60, pwid = W - 120, span = Math.max(1, prof.dist[c.b] - prof.dist[c.a]);
            const step = Math.max(1, Math.floor((c.b - c.a) / 300));
            defs.forEach((d, k) => {
                const y0 = top + k * (ph + gap);
                g.fillStyle = 'rgba(255,255,255,.05)'; g.fillRect(px, y0, pwid, ph);
                g.fillStyle = d.col; g.font = `bold 34px ${CARD_FONT}`; g.textAlign = 'left'; g.fillText(d.t, px + 24, y0 + 50);
                g.fillStyle = '#fff'; g.font = `bold 44px ${CARD_FONT}`; g.textAlign = 'right';
                g.fillText(d.dec ? `${comma(d.r.avg.toFixed(d.dec))} ${d.u}` : `${Math.round(d.r.avg)} ${d.u}`, px + pwid - 24, y0 + 52);
                g.fillStyle = 'rgba(255,255,255,.62)'; g.font = `500 24px ${CARD_FONT}`;
                g.fillText(d.rng ? `media · mín ${comma(d.r.min.toFixed(1))} · máx ${comma(d.r.max.toFixed(1))}` : `media · máx ${Math.round(d.r.max)}`, px + pwid - 24, y0 + 86);
                const cx0 = px + 24, cw = pwid - 48, cy0 = y0 + 110, ch = ph - 110 - 24;
                const pts = [];
                for (let i = c.a; i <= c.b; i += step) { const v = d.v(i); if (Number.isFinite(v)) pts.push([i, v]); }
                if (pts.length < 2) return;
                let lo = Math.min(...pts.map((q) => q[1])), hi = Math.max(...pts.map((q) => q[1]));
                if (hi - lo < 1) { lo -= 1; hi += 1; }
                const X = (i) => cx0 + ((prof.dist[i] - prof.dist[c.a]) / span) * cw, Y = (v) => cy0 + ch - ((v - lo) / (hi - lo)) * ch;
                g.beginPath(); pts.forEach((q, j) => (j ? g.lineTo(X(q[0]), Y(q[1])) : g.moveTo(X(q[0]), Y(q[1]))));
                g.lineTo(X(pts[pts.length - 1][0]), cy0 + ch); g.lineTo(X(pts[0][0]), cy0 + ch); g.closePath();
                g.globalAlpha = 0.22; g.fillStyle = d.col; g.fill(); g.globalAlpha = 1;
                g.beginPath(); pts.forEach((q, j) => (j ? g.lineTo(X(q[0]), Y(q[1])) : g.moveTo(X(q[0]), Y(q[1]))));
                g.lineWidth = 4; g.strokeStyle = d.col; g.lineJoin = 'round'; g.stroke();
                const ya = Y(d.r.avg); g.setLineDash([10, 8]); g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,.55)';
                g.beginPath(); g.moveTo(cx0, ya); g.lineTo(cx0 + cw, ya); g.stroke(); g.setLineDash([]);
            });
            g.fillStyle = 'rgba(255,255,255,.62)'; g.font = `500 24px ${CARD_FONT}`; g.textAlign = 'left';
            g.fillText(`${comma((c.d0 / 1000).toFixed(1))} km`, px, H - 100); g.textAlign = 'right'; g.fillText(`${comma((c.d1 / 1000).toFixed(1))} km`, px + pwid, H - 100);
            const wm = this._wmImg || null;
            if (wm) { const wmW = Math.min(340, 64 * wm.naturalWidth / wm.naturalHeight), wH = wmW * wm.naturalHeight / wm.naturalWidth; g.drawImage(wm, W - 60 - wmW, H - 28 - wH, wmW, wH); }
            return new Promise((res) => cv.toBlob((b) => res(b), 'image/png'));
        }

        // PNG 4:5 de una subida (perfil con el relleno de pendientes + datos) para adjuntarlo a su waypoint en el KMZ.
        async _climbPng(c, idx, total) {
            const prof = this._prof, W = 1080, H = 1350;
            try { await this._logoImage(); } catch (_) { /* sin logo */ }
            const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
            const g = cv.getContext('2d');
            g.fillStyle = '#15181c'; g.fillRect(0, 0, W, H);
            const font = (w, sz) => `${w} ${sz}px ${CARD_FONT}`;
            // título
            g.fillStyle = ACCENT; g.fillRect(60, 56, 9, 108);
            g.fillStyle = '#fff'; g.font = font('bold', 70); g.textBaseline = 'alphabetic'; g.textAlign = 'left';
            g.fillText(`Subida ${idx + 1}${total > 1 ? ' de ' + total : ''}`, 88, 112);
            g.font = font('500', 34); g.fillStyle = 'rgba(255,255,255,.82)';
            g.fillText(`Km ${comma((c.d0 / 1000).toFixed(1))} – ${comma((c.d1 / 1000).toFixed(1))}`, 88, 158);
            // perfil de la subida
            const px = 60, pw = W - 120, pt = 230, ph = 480;
            const step = Math.max(1, Math.floor((c.b - c.a) / 400)), s = [];
            for (let i = c.a; i < c.b; i += step) s.push(i);
            s.push(c.b);
            let lo = Math.min(...s.map((i) => prof.ele[i])), hi = Math.max(...s.map((i) => prof.ele[i]));
            if (hi - lo < 10) { const m = (hi + lo) / 2; lo = m - 5; hi = m + 5; }
            const span = Math.max(1, prof.dist[c.b] - prof.dist[c.a]);
            const xOf = (i) => ((prof.dist[i] - prof.dist[c.a]) / span) * pw;
            const yOf = (e) => ph - 8 - ((e - lo) / (hi - lo)) * (ph - 40);
            const w = Math.max(30, span / 40) / 2;
            const sl = s.map((i) => {
                const d = prof.dist[i], aa = floorIdx(prof.dist, Math.max(prof.dist[c.a], d - w)), bb = floorIdx(prof.dist, Math.min(prof.dist[c.b], d + w));
                const len = prof.dist[bb] - prof.dist[aa];
                return len > 5 ? ((prof.ele[bb] - prof.ele[aa]) / len) * 100 : 0;
            });
            const tc = document.createElement('canvas'); tc.width = pw; tc.height = ph;
            const tg = tc.getContext('2d');
            const hg = tg.createLinearGradient(0, 0, pw, 0);
            s.forEach((i, k) => hg.addColorStop(clamp(xOf(i) / pw, 0, 1), BANDS[bandOf(sl[k])].color));
            tg.fillStyle = hg; tg.beginPath(); tg.moveTo(0, ph);
            s.forEach((i) => tg.lineTo(xOf(i), yOf(prof.ele[i])));
            tg.lineTo(pw, ph); tg.closePath(); tg.fill();
            tg.globalCompositeOperation = 'destination-in';
            const vg = tg.createLinearGradient(0, 0, 0, ph);
            vg.addColorStop(0, 'rgba(0,0,0,.95)'); vg.addColorStop(1, 'rgba(0,0,0,.30)');
            tg.fillStyle = vg; tg.fillRect(0, 0, pw, ph);
            g.drawImage(tc, px, pt);
            g.beginPath();
            s.forEach((i, k) => (k ? g.lineTo(px + xOf(i), pt + yOf(prof.ele[i])) : g.moveTo(px + xOf(i), pt + yOf(prof.ele[i]))));
            g.lineWidth = 5; g.strokeStyle = '#fff'; g.lineJoin = 'round'; g.stroke();
            g.font = font('500', 26); g.fillStyle = 'rgba(255,255,255,.68)';
            g.textAlign = 'left'; g.fillText(`${Math.round(c.z0)} m`, px, pt + ph + 36);
            g.textAlign = 'right'; g.fillText(`${Math.round(c.z1)} m`, px + pw, pt + ph + 36);
            g.textAlign = 'center'; g.fillText(fmtKm(c.len), px + pw / 2, pt + ph + 36);
            // datos
            const items = [[`+${Math.round(c.gain)} m`, 'Desnivel'], [fmtPct(c.avg, true), 'Pendiente media'], [fmtPct(c.max, true), 'Pendiente máxima']];
            const times = this.planner.times;
            if (this._timeStats() && Number.isFinite(times[c.a]) && Number.isFinite(times[c.b]) && times[c.b] > times[c.a]) {
                const sec = (times[c.b] - times[c.a]) / 1000;
                items.push([fmtTime(sec), 'Tiempo'], [comma((c.len / sec * 3.6).toFixed(1)) + ' km/h', 'Velocidad media']);
            }
            const hr = this._hrRange(c.a, c.b), pw2 = this._sensRange('pow', c.a, c.b), cd = this._sensRange('cad', c.a, c.b);
            if (hr) items.push([`${Math.round(hr.avg)} ppm`, 'Pulso medio']);
            if (pw2) items.push([`${Math.round(pw2.avg)} W`, 'Potencia media']);
            else if (cd) items.push([`${Math.round(cd.avg)} rpm`, 'Cadencia media']);
            const tpr = this._sensRange('temp', c.a, c.b);
            if (tpr) items.push([`${comma(tpr.avg.toFixed(1))} °C`, 'Temperatura media']);
            const cols = 2, colW = (W - 120) / cols, y0 = pt + ph + 120, rowH = 122;
            items.slice(0, 8).forEach(([v, l], k) => {
                const x = 60 + (k % cols) * colW, y = y0 + Math.floor(k / cols) * rowH;
                g.textAlign = 'left'; g.fillStyle = '#fff'; g.font = font('bold', 60); g.fillText(v, x, y);
                g.font = font('500', 26); g.fillStyle = 'rgba(255,255,255,.62)'; g.fillText(l, x, y + 34);
            });
            // logo (siempre, opaco)
            const wm = this._wmImg || null;
            if (wm) {
                const wmW = Math.min(340, 64 * wm.naturalWidth / wm.naturalHeight), wH = wmW * wm.naturalHeight / wm.naturalWidth;
                g.drawImage(wm, W - 60 - wmW, H - 40 - wH, wmW, wH);
            }
            return new Promise((res) => cv.toBlob((b) => res(b), 'image/png'));
        }

        // KMZ propio con el formato que guarda OruxMaps: waypoints (Inicio con el PDF como @DOCUMENT), subidas y track por segmentos.
        async _buildKmz(pdfName, pdfBlob, segMode) {
            const EX = window.RouteExporter;
            if (!EX || typeof EX.ensureJSZip !== 'function') throw new Error('JSZip no disponible');
            const JSZipLib = await EX.ensureJSZip();
            const prof = this._prof, ts = this._timeStats();
            const cd = (x) => '<![CDATA[' + String(x == null ? '' : x).replace(/\]\]>/g, ']]]]><![CDATA[>') + ']]>';
            const name = this.planner.trackName || 'Track de OruxMaps';
            const sum = [`Distancia: ${fmtKm(prof.total)}`];
            if (ts) sum.push(`Tiempo: ${fmtTime(ts.elapsed)} (en movimiento ${fmtTime(ts.moving)})`);
            if (prof.hasEle) sum.push(`Ganancia elevación: ${Math.round(prof.gain)} m`, `Pérdida elevación: ${Math.round(prof.loss)} m`);
            const wpList = this._exportWaypoints(), imgFiles = [];
            for (const w of wpList) {
                if (w.type !== 'Subida' || !w.climb) continue;
                // Carrusel por subida: mapa, perfil y datos, sensores (si hay).
                const base = `subida-${w.idx + 1}`, jobs = [
                    ['mapa', 'jpg', 'mapa', () => this._climbMapJpg(w.climb, w.idx, w.total)],
                    ['perfil', 'png', 'perfil y datos', () => this._climbPng(w.climb, w.idx, w.total)],
                    ['sensores', 'png', 'sensores', () => this._climbSensorsPng(w.climb, w.idx, w.total)]];
                w.imgs = [];
                for (const [k, ext, label, fn] of jobs) {
                    try { const blob = await fn(); if (blob) { const nm = `${base}-${k}.${ext}`; w.imgs.push({ name: nm, label: `${w.name.split(' · ')[0]} ${label}` }); imgFiles.push([nm, blob]); } } catch (_) { /* sin esa lámina */ }
                }
            }
            const wps = wpList.map((w) => {
                const body = esc(w.description).replace(/\n/g, '<br/>');
                let desc = `<table border="1"><tr><td>${body}</td></tr></table>`, ext = '', style = '';
                if (w.start && pdfName) {
                    desc += `\n\n<table border="1"><tr><td><a href="files/${encodeURIComponent(pdfName)}">${esc(pdfName)}</a></td></tr></table>`;
                    ext = `<SimpleData name="@DOCUMENT">files/${esc(pdfName)}</SimpleData>`;
                }
                if (w.imgs && w.imgs.length) {
                    // Igual que guarda OruxMaps varias fotos en un waypoint: un <li> por imagen (galería integrada).
                    desc += `\n\n<ul>\n${w.imgs.map((im) => `<li><strong>${esc(im.label)}:</strong> <a href="files/${im.name}"><img src="files/${im.name}" width="200" alt="${esc(im.label)}"/></a></li>`).join('\n')}\n</ul>`;
                }
                if (w.start) style = '<styleUrl>#ox-ini</styleUrl>';
                const alt = Number.isFinite(w.ele) ? w.ele.toFixed(2) : '0';
                return `<Placemark>\n<name>${cd(w.name)}</name>\n<description>${cd(desc)}</description>\n${style}\n<ExtendedData>\n${ext}\n<om:minZoomLevel>0</om:minZoomLevel>\n<om:maxZoomLevel>25</om:maxZoomLevel>\n</ExtendedData>\n<Point>\n<altitudeMode>absolute</altitudeMode>\n<coordinates>${w.lon.toFixed(7)},${w.lat.toFixed(7)},${alt}</coordinates>\n</Point>\n</Placemark>`;
            }).join('\n');
            const plan = (segMode === 'climbs' || segMode === 'climbsc') ? this._climbSegPlan() : null;
            const forceLines = segMode === 'climbsc';   // OruxMaps solo pinta el color por segmento en líneas simples (LineString), no en gx:Track
            const segs = plan || (this._trkSegs().length > 1 ? this._trkSegs() : [{ name, a: 0, b: prof.n - 1 }]);
            const tms = this.planner.times;
            const usedSensors = new Set();
            const lines = segs.map((sg) => {
                // Con horas válidas en todo el segmento, el track va como gx:Track (Orux lee las horas y calcula tiempos y velocidades)
                // y, desde la beta de OruxMaps, también los sensores (gx:SimpleArrayData: heartrate, cadence, power, temperature,
                // un <gx:value> por punto en el mismo orden, vacío donde no hay dato). Sin horas: línea simple (los sensores van en el GPX).
                let okT = !forceLines && !!(ts && tms && sg.b > sg.a);
                for (let i = sg.a; okT && i <= sg.b; i++) if (!Number.isFinite(tms[i]) || (i > sg.a && tms[i] < tms[i - 1])) okT = false;
                if (okT) {
                    let wh = '', gc = '';
                    for (let i = sg.a; i <= sg.b; i++) {
                        wh += `<when>${new Date(tms[i]).toISOString().replace(/\.\d{3}Z$/, 'Z')}</when>\n`;
                        gc += `<gx:coord>${prof.coords[i][0].toFixed(7)} ${prof.coords[i][1].toFixed(7)} ${prof.hasEle ? prof.ele[i].toFixed(2) : '0'}</gx:coord>\n`;
                    }
                    let sx = '';
                    const arr = SENSOR_KMZ.map(([nm, k]) => {
                        const src = this.planner[k];
                        if (!src) return '';
                        let any = false, vs = '';
                        for (let i = sg.a; i <= sg.b; i++) { const v = src[i]; if (Number.isFinite(v)) { any = true; vs += `<gx:value>${v}</gx:value>\n`; } else vs += '<gx:value></gx:value>\n'; }
                        if (any) usedSensors.add(nm);
                        return any ? `<gx:SimpleArrayData name="${nm}">\n${vs}</gx:SimpleArrayData>\n` : '';
                    }).join('');
                    if (arr) sx = `<ExtendedData>\n<SchemaData schemaUrl="#ox-sensors">\n${arr}</SchemaData>\n</ExtendedData>\n`;
                    return `<Placemark>\n<name>${cd(sg.name)}</name>\n<description>${cd('')}</description>\n<Style><LineStyle><color>${sg.color || 'ffff0000'}</color><width>4.00</width></LineStyle></Style>\n<gx:Track>\n<altitudeMode>absolute</altitudeMode>\n${wh}${gc}${sx}</gx:Track>\n</Placemark>`;
                }
                let co = '';
                for (let i = sg.a; i <= sg.b; i++) co += `${prof.coords[i][0].toFixed(7)},${prof.coords[i][1].toFixed(7)},${prof.hasEle ? prof.ele[i].toFixed(2) : '0'}\n`;
                return `<Placemark>\n<name>${cd(sg.name)}</name>\n<description>${cd('')}</description>\n<Style><LineStyle><color>${sg.color || 'ffff0000'}</color><width>4.00</width></LineStyle><PolyStyle><color>0</color><fill>0</fill><outline>1</outline></PolyStyle></Style>\n<LineString>\n<altitudeMode>absolute</altitudeMode>\n<coordinates>\n${co}</coordinates>\n<tessellate>1</tessellate>\n</LineString>\n</Placemark>`;
            }).join('\n');
            const schemaXml = usedSensors.size ? `<Schema name="ox-sensors" id="ox-sensors">\n${SENSOR_KMZ.filter(([nm]) => usedSensors.has(nm)).map(([nm, , ty]) => `<gx:SimpleArrayField name="${nm}" type="${ty}"><displayName>${nm}</displayName></gx:SimpleArrayField>\n`).join('')}</Schema>\n` : '';
            const kml = `<?xml version="1.0" encoding="UTF-8" ?>
<kml xmlns="http://earth.google.com/kml/2.2" xmlns:om="http://www.oruxmaps.com/oruxmapsextensions/1/0" xmlns:gx="http://www.google.com/kml/ext/2.2">
<Document>
<name>${cd(name)}</name>
<description>${cd('<p>' + esc(sum.join('\n')).replace(/\n/g, '<br/>') + '</p>')}</description>
${schemaXml}<Style id="ox-ini"><BalloonStyle><text><![CDATA[<p align="left"><font size="+1"><b>$[name]</b></font></p> <p align="left">$[description]</p>]]></text></BalloonStyle><IconStyle><Icon><href>https://www.oruxmaps.com/iconos/wpts_flag_ini.png</href></Icon><color>FFFFFFFF</color><colorMode>normal</colorMode><hotSpot x="0.5" xunits="fraction" y="0.0" yunits="fraction" /></IconStyle><LabelStyle><color>FFFFFFFF</color></LabelStyle></Style>
<Folder>
<name>Waypoints</name>
${wps}
<open>0</open>
<visibility>1</visibility>
</Folder>
<Folder>
<name>Tracks</name>
${lines}
<open>0</open>
<visibility>1</visibility>
</Folder>
<open>1</open>
<visibility>1</visibility>
<ExtendedData>
<om:TrackType type="0" subtype="0" />
</ExtendedData>
</Document>
</kml>
`;
            const zip = new JSZipLib();
            zip.file('doc.kml', kml);
            if (pdfName && pdfBlob) zip.file('files/' + pdfName, pdfBlob);
            imgFiles.forEach(([n, b]) => zip.file('files/' + n, b));
            return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.google-earth.kmz', compression: 'DEFLATE' });
        }

        // Ayuda «?» de la pestaña activa: el modal es help-modal.js y los textos, las claves 'orux-*' de help-data.js.
        _openHelp() {
            if (!window.HelpModal) return;
            this._stopPlay();
            const keys = { profile: 'profile', summary: 'summary', effort: 'effort', real: 'real', trksegs: 'trksegs', cad: 'sensors', pow: 'sensors', temp: 'sensors' };
            const key = this._tab === 'segments' ? (this.planner.routesList.length > 1 ? 'compare' : 'climbs') : keys[this._tab];
            window.HelpModal.open('orux-' + key);
        }

        // ---------------------------------------------------------------- render general
        _render() {
            if (!this.isOpen) return;
            const multi = this.planner.routesList.length > 1;
            // Pestañas deslizables: Perfil, Desglose y Subidas siempre; las demás solo si el GPX trae esos datos.
            const tabs = [['profile', 'Perfil'], ['summary', 'Desglose'], ['segments', multi ? 'Comparar' : 'Subidas']];
            if (this._effort()) tabs.push(['effort', 'Esfuerzo']);
            if (this.planner.hasHistory) tabs.push(['real', 'Comparar']);
            if (this._trkSegs().length > 1) tabs.push(['trksegs', 'Segmentos']);
            if (this._sensorStats('cad')) tabs.push(['cad', 'Cadencia']);
            if (this._sensorStats('pow')) tabs.push(['pow', 'Potencia']);
            if (this._tempStats()) tabs.push(['temp', 'Temperatura']);
            if (!tabs.some(([k]) => k === this._tab)) this._tab = 'profile';
            const tabsEl = this._panel.querySelector('#ox-tabs');
            const prevScroll = tabsEl.querySelector('.ox-tabs-scroll');
            const prevLeft = prevScroll ? prevScroll.scrollLeft : 0;
            tabsEl.innerHTML = `<div class="ox-tabs-wrap"><div class="ox-tabs-scroll">${tabs.map(([k, l]) =>
                `<button type="button" class="ox-tab${k === this._tab ? ' active' : ''}" data-tab="${k}">${l}</button>`).join('')}</div></div>`
                + (window.HelpModal ? `<button type="button" class="ox-pdf ox-card-btn" id="ox-btn-help" aria-label="Ayuda del análisis" title="Ayuda del análisis">${ico('help')}</button>` : '')
                + `<button type="button" class="ox-pdf" id="ox-btn-pdf"${this._pdfBusy ? ' disabled' : ''} title="Descargar PDF con gráficas y estadísticas">${this._pdfBusy ? '…' : 'PDF'}</button>`
                + `<button type="button" class="ox-pdf ox-card-btn" id="ox-btn-card" aria-label="Tarjeta para compartir" title="Tarjeta para compartir (imagen con el mapa y los datos)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="9" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg></button>`;
            const sc = tabsEl.querySelector('.ox-tabs-scroll');
            if (sc) { sc.scrollLeft = prevLeft; this._centerActiveTab(true); }

            this._hideAuxMarkers();
            this._hideCursorHelper();
            if (this._tab !== 'profile') { this._stopPlay(); this._clearScrubber(); }
            this._selectedSeg = null;
            this._selectedClimb = null;
            this._removeHighlight();
            if (this._tab !== 'real') this._clearCmp();

            const body = this._body;
            body.innerHTML = '';
            body.className = this._tab === 'profile' ? '' : 'ox-scroll';
            if (this._tab === 'profile') this._renderProfileTab(body);
            else if (this._tab === 'summary') this._renderSummaryTab(body);
            else if (this._tab === 'effort') this._renderEffortTab(body);
            else if (this._tab === 'real') this._renderRealTab(body);
            else if (this._tab === 'trksegs') this._renderTrackSegsTab(body);
            else if (this._tab === 'cad' || this._tab === 'pow') this._renderSensorTab(body, this._tab);
            else if (this._tab === 'temp') this._renderTempTab(body);
            else if (multi) this._renderCompareTab(body);
            else this._renderSegmentsTab(body);

            this._placeLegend();

            // Redibuja las gráficas si cambia el tamaño del panel (rotación del móvil, etc.).
            if (typeof ResizeObserver === 'function') {
                if (!this._resizeObs) {
                    this._resizeObs = new ResizeObserver(() => {
                        const sz = `${this._body.clientWidth}x${this._body.clientHeight}`;
                        if (sz === this._lastSize) return;
                        this._lastSize = sz;
                        if (this.isOpen && (this._tab === 'profile' || this._tab === 'cad' || this._tab === 'pow' || this._tab === 'temp' || (this._tab === 'real' && this._cmp) || (this._tab === 'segments' && this.planner.routesList.length > 1))) {
                            const st = this._body.scrollTop;
                            this._render();
                            this._body.scrollTop = st;
                        }
                    });
                    this._resizeObs.observe(this._body);
                }
                this._lastSize = `${this._body.clientWidth}x${this._body.clientHeight}`;
            }
        }

        _noEleMessage() {
            return `<div class="ox-note" style="margin:18px 4px;font-size:.82rem;color:#bbb">
Esta ruta no incluye datos de altitud, así que no se puede calcular el perfil ni las pendientes.</div>`;
        }

        // ---------------------------------------------------------------- pestaña 1: perfil + reproducción
        _renderProfileTab(body) {
            if (!this._prof.hasEle) { body.innerHTML = this._noEleMessage(); return; }
            const hsP = this._hrStats();
            const chipSt = hsP ? 'padding:2px 7px;font-size:.66rem' : 'padding:2px 9px';
            body.innerHTML = this._demWarnHtml() + `<div class="ox-legend">${BANDS.map((b) =>
                `<span><i style="background:${b.color}"></i>${b.short}</span>`).join('')}${hsP ? `<button type="button" class="ox-chip${this._hrChart ? ' active' : ''}" id="ox-hr-btn" style="margin-left:auto;${chipSt}" title="Mostrar la curva de pulso sobre el perfil">${ico('heart')} Pulso</button>` : ''}<button type="button" class="ox-chip${this._fillOn ? ' active' : ''}" id="ox-fill-btn" style="margin-left:${hsP ? '4px' : 'auto'};${chipSt}" title="Colorear el cuerpo de la gráfica según la pendiente">Relleno</button></div>
<div class="ox-chart-wrap" id="ox-chart-wrap">
  <div class="ox-capsule" id="ox-capsule">${this._hintHtml()}</div>
  <button type="button" id="ox-zoom-btn" aria-label="Ampliar la gráfica" title="Ver la gráfica a pantalla completa"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg></button>
  <svg id="ox-chart" xmlns="http://www.w3.org/2000/svg"></svg>
</div>
<div class="ox-range" id="ox-range-info" style="display:none"></div>
<div class="ox-player">
  <button type="button" class="ox-play-btn" id="ox-btn-play">${this._playing ? `${ico('pause')} Pausa` : `${ico('play')} Play`}</button>
  <button type="button" id="ox-btn-speed">${PLAY_SPEEDS[this._playSpeedIdx]}×</button>
${this._timeline() ? `  <button type="button" id="ox-btn-pace" class="${this._pace === 'time' ? 'active' : ''}" title="Ritmo de la reproducción: por distancia o a tiempo real acelerado">${this._pace === 'time' ? 'Real' : 'Dist.'}</button>\n` : ''}  <button type="button" id="ox-btn-follow" class="${this._followCamera ? 'active' : ''}">Seguir</button>
  <button type="button" id="ox-btn-measure" class="${this._measure ? 'active' : ''}">Medir</button>
  <div class="ox-prog"><div id="ox-prog-fill"></div></div>
</div>`;
            this._drawProfileChart();
            this._bindDemWarn(body);
            const zb = body.querySelector('#ox-zoom-btn');
            zb.addEventListener('pointerdown', (e) => e.stopPropagation());   // que la gráfica no capture el dedo
            zb.addEventListener('click', () => this._openZoom());
            const hb = body.querySelector('#ox-hr-btn');
            if (hb) hb.addEventListener('click', () => {
                this._hrChart = !this._hrChart;
                try { localStorage.setItem('otromundo_orux_hrchart', this._hrChart ? '1' : '0'); } catch (_) { /* sin almacenamiento */ }
                hb.classList.toggle('active', this._hrChart);
                this._drawProfileChart(); this._drawRange(true, true);
                if (this._playDist > 0 && !this._measure) this._updateScrub(this._playDist);
            });
            const fb = body.querySelector('#ox-fill-btn');
            if (fb) fb.addEventListener('click', () => {
                this._fillOn = !this._fillOn;
                try { localStorage.setItem('ox-fill', this._fillOn ? '1' : '0'); } catch (_) {}
                fb.classList.toggle('active', this._fillOn);
                this._drawProfileChart(); this._drawRange(true, true);
                if (this._playDist > 0 && !this._measure) this._updateScrub(this._playDist);
            });
            this._drawRange(true, true);
            if (this._playDist > 0 && !this._measure) this._updateScrub(this._playDist);

            const wrap = body.querySelector('#ox-chart-wrap');
            const distAt = (e) => {
                const g = this._geo, rect = wrap.getBoundingClientRect();
                return clamp((e.clientX - rect.left - g.pl) / g.pw, 0, 1) * this._prof.total;
            };
            const handler = (e) => {
                if (!this._geo) return;
                if (e.type === 'pointerdown') {
                    this._stopPlay();
                    if (wrap.setPointerCapture) { try { wrap.setPointerCapture(e.pointerId); } catch (_) {} }
                }
                // Modo Medir: arrastrar de A a B para ver las estadísticas solo de ese tramo.
                if (this._measure) {
                    if (e.type === 'pointerdown') { this._rangeDragging = true; const d = distAt(e); this._range = { a: d, b: d }; }
                    else if (this._rangeDragging) this._range.b = distAt(e);
                    else return;
                    this._drawRange(true);
                    return;
                }
                if (e.type === 'pointermove' && e.pointerType !== 'mouse' && e.buttons === 0) return;
                this._playDist = distAt(e);
                this._updateScrub(this._playDist, e.type === 'pointerdown');
            };
            const endDrag = () => {
                if (!this._rangeDragging) return;
                this._rangeDragging = false;
                this._drawRange(true, true);
            };
            wrap.addEventListener('pointerdown', handler);
            wrap.addEventListener('pointermove', handler);
            wrap.addEventListener('pointerup', endDrag);
            wrap.addEventListener('pointercancel', endDrag);
            wrap.addEventListener('click', (e) => {
                const t = e.target && e.target.closest ? e.target.closest('[data-wpt]') : null;
                if (t && this._wptList && this._wptList[+t.dataset.wpt]) this._showCard(this._wptList[+t.dataset.wpt]);
            });

            body.querySelector('#ox-btn-measure').addEventListener('click', () => this._setMeasure(!this._measure));
            body.querySelector('#ox-btn-play').addEventListener('click', () => {
                if (this._measure) this._setMeasure(false);
                if (this._playing) this._stopPlay();
                else this._startPlay();
            });
            body.querySelector('#ox-btn-speed').addEventListener('click', (e) => {
                this._playSpeedIdx = (this._playSpeedIdx + 1) % PLAY_SPEEDS.length;
                e.currentTarget.textContent = `${PLAY_SPEEDS[this._playSpeedIdx]}×`;
            });
            const paceBtn = body.querySelector('#ox-btn-pace');
            if (paceBtn) paceBtn.addEventListener('click', (e) => {
                this._pace = this._pace === 'time' ? 'dist' : 'time';
                try { localStorage.setItem('otromundo_orux_pace', this._pace); } catch (_) { /* sin almacenamiento */ }
                e.currentTarget.textContent = this._pace === 'time' ? 'Real' : 'Dist.';
                e.currentTarget.classList.toggle('active', this._pace === 'time');
                this._updateScrub(this._playDist, true);
            });
            body.querySelector('#ox-btn-follow').addEventListener('click', (e) => {
                this._followCamera = !this._followCamera;
                e.currentTarget.classList.toggle('active', this._followCamera);
                if (this._followCamera) { this._wakeOn(); this._updateScrub(this._playDist, true, true); }
                else if (!this._playing) this._wakeOff();
            });
        }

        _startPlay() {
            const prof = this._prof;
            if (!prof || !(prof.total > 0) || this._playing) return;
            if (this._playDist >= prof.total - 1) this._playDist = 0;
            this._playing = true;
            this._playLastTs = performance.now();
            this._wakeOn();
            const btn = document.getElementById('ox-btn-play');
            if (btn) btn.innerHTML = `${ico('pause')} Pausa`;
            const mp = document.getElementById('ox-mini-play'); if (mp) mp.innerHTML = ico('pause');

            const step = (now) => {
                if (!this._playing || !this.isOpen) return;
                const dt = Math.min(0.1, (now - this._playLastTs) / 1000);
                this._playLastTs = now;

                const baseSec = Math.max(PLAY_MIN_SEC, Math.min(PLAY_MAX_SEC, prof.total / PLAY_M_PER_SEC));
                const tl = this._pace === 'time' ? this._timeline() : null;
                if (tl) {
                    // El estado es el tiempo virtual: en una parada la distancia no cambia, así que no se puede deducir de ella.
                    if (this._playV == null || Math.abs(this._playDist - (this._playVDist || 0)) > 0.5) this._playV = this._vtOfDist(tl, this._playDist);
                    this._playV += dt * tl.F * PLAY_SPEEDS[this._playSpeedIdx];
                    this._playDist = this._playV >= tl.total ? prof.total : this._distOfVt(tl, this._playV);
                    this._playVDist = this._playDist;
                } else {
                    const mPerSec = (prof.total / baseSec) * PLAY_SPEEDS[this._playSpeedIdx];
                    this._playDist = Math.min(prof.total, this._playDist + mPerSec * dt);
                }
                this._updateScrub(this._playDist);

                if (this._playDist >= prof.total) {
                    this._stopPlay();
                    return;
                }
                this._playRaf = requestAnimationFrame(step);
            };
            this._playRaf = requestAnimationFrame(step);
        }

        _stopPlay() {
            this._playing = false;
            if (this._playRaf) { cancelAnimationFrame(this._playRaf); this._playRaf = null; }
            const btn = document.getElementById('ox-btn-play');
            if (btn) btn.innerHTML = `${ico('play')} Play`;
            const mp = document.getElementById('ox-mini-play'); if (mp) mp.innerHTML = ico('play');
            if (!this._followCamera) this._wakeOff();
        }

        // Rejilla + ejes (compartida por la gráfica de perfil y la comparativa).
        _gridSvg(g, totalM) {
            let s = '';
            const yStep = niceStep((g.yMax - g.yMin) / 4);
            for (let v = Math.ceil(g.yMin / yStep) * yStep; v <= g.yMax; v += yStep) {
                const y = g.yOf(v);
                s += `<line x1="${g.pl}" x2="${g.W - g.pr}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(255,255,255,.08)"/>`
                   + `<text x="${g.pl - 5}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#888">${Math.round(v)}</text>`;
            }
            const xStep = niceStep(totalM / 1000 / 5);
            for (let k = 0; k * xStep * 1000 <= totalM; k++) {
                const x = g.xOf(k * xStep * 1000);
                s += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${g.pt}" y2="${g.H - g.pb}" stroke="rgba(255,255,255,.05)"/>`
                   + `<text x="${x.toFixed(1)}" y="${g.H - 6}" text-anchor="middle" font-size="9" fill="#888">${comma(+(k * xStep).toFixed(2))}${k === 0 ? ' km' : ''}</text>`;
            }
            return s;
        }

        _makeGeo(W, H, yMin, yMax, totalM, pt, prRight) {
            const pl = 40, pr = prRight || 12, pb = 22;
            const pw = W - pl - pr, ph = H - pt - pb;
            if (yMax - yMin < 20) { const m = (yMax + yMin) / 2; yMin = m - 10; yMax = m + 10; }
            else { const pad = Math.max(5, (yMax - yMin) * 0.08); yMin -= pad; yMax += pad; }
            return {
                W, H, pl, pr, pt, pb, pw, ph, yMin, yMax,
                xOf: (d) => pl + (totalM > 0 ? d / totalM : 0) * pw,
                yOf: (e) => pt + ((yMax - e) / (yMax - yMin)) * ph
            };
        }

        _samples(prof) {
            const step = Math.max(1, Math.floor(prof.n / 600));
            const idx = [];
            for (let i = 0; i < prof.n; i += step) idx.push(i);
            if (idx[idx.length - 1] !== prof.n - 1) idx.push(prof.n - 1);
            return idx;
        }

        // Pendiente suavizada para el relleno de color: ventana ≈ 1 % del track (mín. 80 m), así el barómetro no
        // convierte el relleno en un código de barras. Devuelve la pendiente (%) de cada muestra de `s`.
        _fillSlopes(prof, s) {
            const w = Math.max(80, prof.total / 100) / 2;
            return s.map((i) => {
                const d = prof.dist[i];
                const a = floorIdx(prof.dist, Math.max(0, d - w)), b = floorIdx(prof.dist, Math.min(prof.total, d + w));
                const len = prof.dist[b] - prof.dist[a];
                return len > 10 ? ((prof.ele[b] - prof.ele[a]) / len) * 100 : 0;
            });
        }

        _drawProfileChart() {
            const wrap = document.getElementById('ox-chart-wrap');
            const svg = document.getElementById('ox-chart');
            if (!wrap || !svg) return;
            const prof = this._prof;
            const W = Math.max(200, wrap.clientWidth), H = Math.max(110, wrap.clientHeight - 32);
            const hsC = this._hrChart ? this._hrStats() : null;
            const g = this._geo = this._makeGeo(W, H, prof.min, prof.max, prof.total, 30, hsC ? 32 : 12);
            this._hrGeo = null;
            svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

            const s = this._samples(prof);
            const pt = (i) => `${g.xOf(prof.dist[i]).toFixed(1)},${g.yOf(prof.ele[i]).toFixed(1)}`;

            // Área suave bajo la curva.
            let area = `M${g.xOf(0).toFixed(1)},${(H - g.pb)} ` + s.map((i) => 'L' + pt(i)).join(' ')
                     + ` L${g.xOf(prof.total).toFixed(1)},${(H - g.pb)} Z`;

            // Curva en tramos coloreados por banda de pendiente.
            const runs = [];
            let cur = null;
            for (let k = 0; k < s.length - 1; k++) {
                const a = s[k], b = s[k + 1];
                const band = bandOf((prof.slope[a] + prof.slope[b]) / 2);
                if (!cur || cur.band !== band) { cur = { band, idx: [a, b] }; runs.push(cur); }
                else cur.idx.push(b);
            }
            const fillOn = this._fillOn;
            const curve = fillOn
                ? `<path d="M${s.map(pt).join(' L')}" fill="none" stroke="rgba(255,255,255,.92)" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>`
                : runs.map((r) =>
                `<path d="M${r.idx.map(pt).join(' L')}" fill="none" stroke="${BANDS[r.band].color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round"/>`).join('');

            // Relleno del cuerpo: degradado horizontal con el color de la pendiente de cada punto, y máscara vertical
            // que lo desvanece desde la curva hacia la base.
            let fillDefs = '', fillPath = `<path d="${area}" fill="url(#ox-grad)"/>`;
            if (fillOn) {
                const x0 = g.xOf(0), x1 = g.xOf(prof.total), span = Math.max(1, x1 - x0);
                const fs = this._fillSlopes(prof, s);
                const stops = s.map((i, k) => {
                    const sl = fs[k];
                    return `<stop offset="${clamp((g.xOf(prof.dist[i]) - x0) / span, 0, 1).toFixed(4)}" stop-color="${BANDS[bandOf(sl)].color}"/>`;
                }).join('');
                fillDefs = `<linearGradient id="ox-fillh" gradientUnits="userSpaceOnUse" x1="${x0.toFixed(1)}" y1="0" x2="${x1.toFixed(1)}" y2="0">${stops}</linearGradient>`
                    + `<linearGradient id="ox-fillv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".8"/><stop offset="1" stop-color="#fff" stop-opacity=".12"/></linearGradient>`
                    + `<mask id="ox-fillm" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><path d="${area}" fill="url(#ox-fillv)"/></mask>`;
                fillPath = `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#ox-fillh)" mask="url(#ox-fillm)"/>`;
            }

            // Hitos: puntos con nombre propio o POI vinculado.
            let marks = '';
            const label = (x, y, txt, color) => {
                const anchor = x > W - 70 ? 'end' : x < g.pl + 40 ? 'start' : 'middle';
                return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}" font-size="9.5" font-weight="bold" fill="${color}" stroke="#121214" stroke-width="2.5" paint-order="stroke">${esc(txt)}</text>`;
            };
            const pts = this.planner.points || [];
            pts.forEach((p, k) => {
                if (!(p && (p.isCustomName || p.linkedPoiId))) return;
                const i = this._ptIdx[k]; if (i == null) return;
                const x = g.xOf(prof.dist[i]), y = g.yOf(prof.ele[i]);
                const name = String(p.name || '').slice(0, 12);
                marks += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#fff" stroke="${ACCENT}" stroke-width="2"/>` + label(x, y - 8, name, '#fff');
            });

            // Waypoints del GPX: marca fina en la base (solo si son pocos); el nombre sale al tocarla.
            const wl = this._wptList || [];
            if (wl.length && wl.length <= 15) {
                wl.forEach((w, k) => {
                    const x = g.xOf(w.d), yb = H - g.pb;
                    marks += `<path d="M${(x - 4).toFixed(1)},${yb} L${(x + 4).toFixed(1)},${yb} L${x.toFixed(1)},${yb - 8} Z" fill="#ffb300" stroke="#121214" stroke-width="1"/>`
                        + `<circle data-wpt="${k}" cx="${x.toFixed(1)}" cy="${yb - 4}" r="11" fill="transparent"/>`;
                });
            }

            // Curva de pulso (eje propio a la derecha).
            let hrSvg = '';
            if (hsC) {
                let loY = hsC.lo - 4, hiY = hsC.hi + 4;
                if (hiY - loY < 20) { const m = (hiY + loY) / 2; loY = m - 10; hiY = m + 10; }
                const yH = (v) => g.pt + ((hiY - v) / (hiY - loY)) * g.ph;
                this._hrGeo = { yH };
                hrSvg = `<path d="M${s.map((i) => `${g.xOf(prof.dist[i]).toFixed(1)},${yH(hsC.sm[i]).toFixed(1)}`).join(' L')}" fill="none" stroke="${HR_COLOR}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" opacity=".95"/>`;
                const hs2 = niceStep((hiY - loY) / 3);
                for (let v = Math.ceil(loY / hs2) * hs2; v <= hiY; v += hs2) {
                    hrSvg += `<text x="${(g.W - g.pr + 4).toFixed(1)}" y="${(yH(v) + 3).toFixed(1)}" text-anchor="start" font-size="9" fill="${HR_COLOR}">${Math.round(v)}</text>`;
                }
                hrSvg += `<svg x="${(g.W - 30).toFixed(1)}" y="${(g.pt - 11.5).toFixed(1)}" width="8" height="8" viewBox="0 0 24 24" fill="${HR_COLOR}"><path d="${HEART_PATH}"/></svg>`;
                hrSvg += `<text x="${(g.W - 2).toFixed(1)}" y="${(g.pt - 4).toFixed(1)}" text-anchor="end" font-size="8.5" font-weight="bold" fill="${HR_COLOR}">ppm</text>`;
            }

            svg.innerHTML = `<defs><linearGradient id="ox-grad" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="${ACCENT}" stop-opacity=".22"/><stop offset="1" stop-color="${ACCENT}" stop-opacity="0"/></linearGradient>${fillDefs}</defs>`
                + this._gridSvg(g, prof.total)
                + fillPath + curve + hrSvg + marks
                + `<rect id="ox-range-rect" y="${g.pt}" height="${g.ph}" fill="rgba(255,235,59,.14)" stroke="#ffeb3b" stroke-width="1" visibility="hidden"/>`
                + `<line id="ox-scrub-line" y1="${g.pt}" y2="${H - g.pb}" stroke="#fff" stroke-width="1.2" stroke-dasharray="3 2" visibility="hidden"/>`
                + `<circle id="ox-scrub-hr" r="3.6" fill="${HR_COLOR}" stroke="#fff" stroke-width="1.5" visibility="hidden"/>`
                + `<circle id="ox-scrub-dot" r="4.5" fill="${ACCENT}" stroke="#fff" stroke-width="2" visibility="hidden"/>`;
        }

        // Scrubber: línea + cápsula en la gráfica, barra de progreso y marcador pulsante en el mapa.
        _updateScrub(d, smooth = false, zoomIn = false) {
            const prof = this._prof, g = this._geo;
            if (!prof || !g) return;
            d = clamp(d, 0, prof.total);
            const i = Math.min(prof.n - 2, floorIdx(prof.dist, d));
            const seg = prof.dist[i + 1] - prof.dist[i];
            const t = seg > 0 ? clamp((d - prof.dist[i]) / seg, 0, 1) : 0;
            const ele = prof.ele[i] + (prof.ele[i + 1] - prof.ele[i]) * t;
            const lng = prof.coords[i][0] + (prof.coords[i + 1][0] - prof.coords[i][0]) * t;
            const lat = prof.coords[i][1] + (prof.coords[i + 1][1] - prof.coords[i][1]) * t;
            const slope = prof.slope[i] + (prof.slope[i + 1] - prof.slope[i]) * t;

            const x = g.xOf(d), y = g.yOf(ele);
            const line = document.getElementById('ox-scrub-line'), dot = document.getElementById('ox-scrub-dot');
            if (line) { line.setAttribute('x1', x.toFixed(1)); line.setAttribute('x2', x.toFixed(1)); line.setAttribute('visibility', 'visible'); }
            if (dot) { dot.setAttribute('cx', x.toFixed(1)); dot.setAttribute('cy', y.toFixed(1)); dot.setAttribute('visibility', 'visible'); }

            const hrV = this._hrAt(d);
            const hrDot = document.getElementById('ox-scrub-hr');
            if (hrDot) {
                if (hrV != null && this._hrGeo) { hrDot.setAttribute('cx', x.toFixed(1)); hrDot.setAttribute('cy', this._hrGeo.yH(hrV).toFixed(1)); hrDot.setAttribute('visibility', 'visible'); }
                else hrDot.setAttribute('visibility', 'hidden');
            }

            const cap = document.getElementById('ox-capsule');
            if (cap) {
                const clock = this._clockAt(d), stp = this._stopAt(d);
                const showLeft = !(hrV != null && g.W < 460);   // en pantallas estrechas, con pulso se omite "quedan"
                cap.innerHTML = `<b>${fmtKm(d)}</b>${clock ? ' <span style="color:#9aa">' + clock + '</span>' : ''}${showLeft ? ' · quedan ' + fmtKm(prof.total - d) : ''} | <b>${Math.round(ele)} m</b> | `
                    + (stp ? `<b style="color:#ffb300">Parada ${fmtTime(stp.dur)}</b>` : `<b style="color:${BANDS[bandOf(slope)].color}">${fmtPct(slope, true)}</b>`)
                    + (hrV != null ? ` | <b style="color:${HR_COLOR}">${ico('heart')} ${Math.round(hrV)}</b>` : '');
                cap.style.transform = 'none';
                cap.style.left = Math.max(4, Math.min(Math.max(42, x - cap.offsetWidth / 2), g.W - cap.offsetWidth - 4)) + 'px';   // 42: hueco del botón Ampliar
                const mt = document.getElementById('ox-mini-txt');
                if (mt) { mt.innerHTML = cap.innerHTML; mt.dataset.live = '1'; }
            }

            this._updateTrail(i, lng, lat, smooth);

            const fill = document.getElementById('ox-prog-fill');
            if (fill && prof.total > 0) fill.style.width = ((d / prof.total) * 100).toFixed(1) + '%';

            const map = window.map;
            if (map && typeof maplibregl !== 'undefined') {
                if (!this._scrubberMarker) {
                    const el = document.createElement('div');
                    el.className = 'ox-pulse-marker';
                    this._scrubberMarker = new maplibregl.Marker({ element: el });
                }
                this._scrubberMarker.setLngLat([lng, lat]);
                if (!this._markerOnMap) { this._scrubberMarker.addTo(map); this._markerOnMap = true; }

                if (this._followCamera) {
                    const pd = this._pad(0);
                    const camOpts = { center: [lng, lat], offset: [(pd.left - pd.right) / 2, (pd.top - pd.bottom) / 2], duration: this._playing && !smooth ? 0 : 250 };
                    if (zoomIn && map.getZoom() < 14.5) camOpts.zoom = 14.5;
                    map.easeTo(camOpts);
                }
            }
        }

        _clearScrubber() {
            if (this._scrubberMarker && this._markerOnMap) { this._scrubberMarker.remove(); }
            this._markerOnMap = false;
            this._removeTrail();
        }

        // Estela de la parte ya recorrida (del inicio a la posición actual) sobre el mapa.
        _updateTrail(i, lng, lat, force) {
            const map = window.map; if (!map || !this._prof) return;
            const now = performance.now();
            if (!force && now - (this._trailTs || 0) < 80) return;
            this._trailTs = now;
            const c = this._prof.coords.slice(0, i + 1);
            c.push([lng, lat]);
            const data = { type: 'Feature', geometry: { type: 'LineString', coordinates: c } };
            const src = map.getSource('ox-trail-src');
            if (src) src.setData(data); else map.addSource('ox-trail-src', { type: 'geojson', data });
            if (!map.getLayer('ox-trail-casing')) map.addLayer({ id: 'ox-trail-casing', type: 'line', source: 'ox-trail-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#121212', 'line-width': 9, 'line-opacity': 0.8 } });
            if (!map.getLayer('ox-trail-line')) map.addLayer({ id: 'ox-trail-line', type: 'line', source: 'ox-trail-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': TRAIL_COLOR, 'line-width': 5 } });
        }

        _removeTrail() {
            const map = window.map; if (!map) return;
            try {
                if (map.getLayer('ox-trail-line')) map.removeLayer('ox-trail-line');
                if (map.getLayer('ox-trail-casing')) map.removeLayer('ox-trail-casing');
                if (map.getSource('ox-trail-src')) map.removeSource('ox-trail-src');
            } catch (e) { /* el estilo puede haberse recargado */ }
            this._trailTs = 0;
        }

        // ---------------------------------------------------------------- medir un rango en la gráfica
        _hintHtml() {
            return `<span class="ox-hint">${this._measure ? 'Arrastra sobre la gráfica para medir un tramo' : 'Desliza sobre la gráfica o pulsa Play'}</span>`;
        }

        _setMeasure(on) {
            this._measure = !!on;
            this._rangeDragging = false;
            const btn = document.getElementById('ox-btn-measure');
            if (btn) btn.classList.toggle('active', this._measure);
            const cap = document.getElementById('ox-capsule');
            if (this._measure) {
                this._stopPlay();
                this._clearScrubber();
                ['ox-scrub-line', 'ox-scrub-dot'].forEach((id) => { const el = document.getElementById(id); if (el) el.setAttribute('visibility', 'hidden'); });
            } else {
                this._range = null;
            }
            if (cap) { cap.style.transform = 'translateX(-50%)'; cap.style.left = '50%'; cap.innerHTML = this._hintHtml(); }
            this._drawRange(true, true);
        }

        // Dibuja el rango seleccionado (rectángulo + estadísticas parciales) y lo resalta en el mapa.
        _drawRange(withMap, force) {
            const rect = document.getElementById('ox-range-rect'), info = document.getElementById('ox-range-info');
            const g = this._geo, prof = this._prof, r = this._range;
            if (!rect || !info || !g || !prof) return;
            if (!r || Math.abs(r.b - r.a) < 1) {
                rect.setAttribute('visibility', 'hidden');
                info.style.display = 'none';
                if (withMap) this._removeHighlight();
                return;
            }
            const lo = Math.min(r.a, r.b), hi = Math.max(r.a, r.b);
            const x0 = g.xOf(lo), x1 = g.xOf(hi);
            rect.setAttribute('x', x0.toFixed(1));
            rect.setAttribute('width', Math.max(1, x1 - x0).toFixed(1));
            rect.setAttribute('visibility', 'visible');

            const ia = floorIdx(prof.dist, lo);
            const ib = Math.min(prof.n - 1, Math.max(ia + 1, ceilIdx(prof.dist, hi)));
            const gl = this._gainLoss(prof.ele, ia, ib, 2);
            const span = prof.dist[ib] - prof.dist[ia];
            const avg = span > 0 ? ((prof.ele[ib] - prof.ele[ia]) / span) * 100 : 0;
            let mx = -Infinity, mn = Infinity;
            for (let k = ia; k <= ib; k++) { if (prof.slope[k] > mx) mx = prof.slope[k]; if (prof.slope[k] < mn) mn = prof.slope[k]; }
            const km = (m) => comma((m / 1000).toFixed(1));
            const hrR = this._hrRange(ia, ib);
            info.innerHTML = `<b>km ${km(lo)} → ${km(hi)}</b> · ${fmtKm(hi - lo)} | `
                + `<span style="color:#81c784">+${Math.round(gl.up)} m</span> <span style="color:#ff8a65">−${Math.round(gl.down)} m</span><br>`
                + `pend. media <b style="color:${BANDS[bandOf(avg)].color}">${fmtPct(avg, true)}</b> · máx ${fmtPct(mx, true)} · mín ${fmtPct(mn, false)}`
                + (hrR ? `<br><span style="color:${HR_COLOR}">${ico('heart')}</span> pulso medio <b>${Math.round(hrR.avg)}</b> · máx ${Math.round(hrR.max)} ppm` : '');
            info.style.display = 'block';

            if (withMap) {
                const now = performance.now();
                if (force || now - this._rangeHlTs > 100) {
                    this._rangeHlTs = now;
                    this._setHighlight(prof.coords.slice(ia, ib + 1));
                }
            }
        }

        // ---------------------------------------------------------------- gráfica ampliada (pantalla completa, solo táctil)
        // Un dedo recorre el perfil; dos dedos hacen zoom y desplazan. Solo se dibuja el tramo visible, con sus propios
        // puntos (no se estira la imagen), así que al acercar aparece el detalle real del track.
        _openZoom(opts = {}) {
            const prof = this._prof;
            if (!prof || !prof.hasEle || !(prof.total > 0)) return;
            this._closeZoom(false);
            this._stopPlay();
            const cmp = opts.cmp ? this._cmp : null;
            const slides = cmp ? this._cmpSlides(cmp, Infinity) : null;   // comparativa: todos los puntos, para el detalle al acercar
            if (cmp && !slides.length) return;
            const total = cmp ? Math.max(prof.total, cmp.pb.total) : prof.total;

            const el = document.createElement('div');
            el.className = 'ox-zoom';
            el.innerHTML = `<div class="ox-z-head"><div class="ox-z-range"></div><button type="button" class="ox-z-data">Datos</button><button type="button" class="ox-z-x" aria-label="Cerrar la vista ampliada">✕</button></div>
<div class="ox-z-info"></div>
<div class="ox-z-layers"></div>
<div class="ox-z-main"><svg xmlns="http://www.w3.org/2000/svg"></svg></div>
<div class="ox-z-foot"><div class="ox-z-mini"><svg xmlns="http://www.w3.org/2000/svg"></svg></div>
<div class="ox-z-btns"><button type="button" data-z="prev" aria-label="Subida anterior">‹</button><button type="button" data-z="out" aria-label="Alejar">−</button><button type="button" data-z="all">Todo</button><button type="button" data-z="in" aria-label="Acercar">＋</button><button type="button" data-z="next" aria-label="Subida siguiente">›</button></div></div>`;
            document.body.appendChild(el);

            const layers = cmp ? slides.map((x) => ({ k: x.k, short: x.title, color: x.k === 'dt' ? '#ffb74d' : ACCENT, slide: x })) : this._zoomLayerDefs();
            let on = null;
            try { const v = localStorage.getItem('otromundo_orux_zoomlayers'); if (v != null) on = v.split(','); } catch (_) { /* sin almacenamiento */ }
            if (!on) on = this._hrChart ? ['hr'] : [];
            on = on.filter((k) => layers.some((l) => l.k === k)).slice(-2);
            const focus = !cmp && layers.some((l) => l.k === opts.focus) ? opts.focus : null;
            if (focus) on = [focus];
            if (cmp) on = [(slides[this._cmpSlide || 0] || slides[0]).k];
            // Mismo tramo y cursor en todas las vistas ampliadas de este track.
            const V = this._view && this._view.prof === prof ? this._view : null;
            const min = Math.min(total, 200), span0 = V ? clamp(V.z1 - V.z0, min, total) : total, z00 = V ? clamp(V.z0, 0, total - span0) : 0;
            let cur = (!this._measure && this._playDist > 0) ? this._playDist : null;
            if (cmp && this._cmpCursor != null) cur = this._cmpCursor;

            const Z = this._zm = {
                layers, on, cmp, focus, total, climbs: cmp ? [] : this._getClimbs(prof), climb: null, tap: null, cum: this._zoomCumGain(),
                el, z0: z00, z1: z00 + span0,
                min,   // zoom máximo: 200 m a lo ancho
                cur,
                pts: new Map(), pinch: null, multi: false, curBefore: null, geo: null, raf: 0,
                main: el.querySelector('.ox-z-main'), mini: el.querySelector('.ox-z-mini')
            };

            const bar = el.querySelector('.ox-z-layers');
            if (cmp) bar.classList.add('ox-z-wrap');   // hasta ocho gráficas: en varias filas
            if (!layers.length && cmp) bar.style.display = 'none';
            bar.innerHTML = (cmp ? '' : '<button type="button" data-m="1" style="--c:#fff" aria-pressed="false">⟷ Medir</button>')
                + layers.map((l) => `<button type="button" data-l="${l.k}" style="--c:${l.color}">${l.short}</button>`).join('');
            const syncBar = () => bar.querySelectorAll('[data-l]').forEach((b) => b.classList.toggle('active', Z.on.includes(b.dataset.l)));
            syncBar();
            bar.addEventListener('click', (e) => {
                const m = e.target.closest('[data-m]');
                if (m) {
                    Z.measuring = !Z.measuring; Z.meas = null; Z.drag = null;
                    m.classList.toggle('active', Z.measuring);
                    m.setAttribute('aria-pressed', String(Z.measuring));
                    this._zoomDraw();
                    return;
                }
                const b = e.target.closest('[data-l]');
                if (!b) return;
                const k = b.dataset.l;
                // Como mucho dos capas a la vez: al activar una tercera se quita la más antigua.
                if (Z.cmp) Z.on = [k];   // en la comparativa, una gráfica cada vez
                else {
                    Z.on = Z.on.includes(k) ? Z.on.filter((x) => x !== k) : Z.on.concat(k).slice(-2);
                    try { localStorage.setItem('otromundo_orux_zoomlayers', Z.on.join(',')); } catch (_) { /* sin almacenamiento */ }
                }
                syncBar();
                this._zoomDraw();
            });

            // Cuadro de datos plegable (con el botón o tocándolo); se recuerda la elección.
            const dataBtn = el.querySelector('.ox-z-data'), infoBox = el.querySelector('.ox-z-info');
            try { Z.compact = localStorage.getItem('otromundo_orux_zoomdata') === '0'; } catch (_) { Z.compact = false; }
            const syncData = () => {
                infoBox.classList.toggle('ox-z-min', Z.compact);
                dataBtn.textContent = Z.compact ? 'Datos ▾' : 'Datos ▴';
                dataBtn.setAttribute('aria-expanded', String(!Z.compact));
            };
            syncData();
            const toggleData = () => {
                Z.compact = !Z.compact;
                try { localStorage.setItem('otromundo_orux_zoomdata', Z.compact ? '0' : '1'); } catch (_) { /* sin almacenamiento */ }
                syncData();
                this._zoomDraw();
            };
            dataBtn.addEventListener('click', toggleData);
            infoBox.addEventListener('click', toggleData);

            el.querySelector('.ox-z-x').addEventListener('click', () => this._closeZoom(true));
            el.querySelector('.ox-z-btns').addEventListener('click', (e) => {
                const b = e.target.closest('[data-z]');
                if (!b) return;
                if (b.dataset.z === 'prev' || b.dataset.z === 'next') this._zoomToClimb(this._zoomNextClimb(b.dataset.z === 'next' ? 1 : -1));
                else if (b.dataset.z === 'all') this._zoomSet(0, Z.total);
                else {
                    const span = (Z.z1 - Z.z0) * (b.dataset.z === 'in' ? 0.5 : 2);
                    // Se centra en el punto marcado si está a la vista; si no, en el centro del tramo.
                    const c = (Z.cur != null && Z.cur >= Z.z0 && Z.cur <= Z.z1) ? Z.cur : (Z.z0 + Z.z1) / 2;
                    this._zoomSet(c - span / 2, span);
                }
            });
            // Safari en iOS intenta hacer zoom a la página entera con dos dedos.
            ['gesturestart', 'gesturechange'].forEach((ev) => el.addEventListener(ev, (e) => e.preventDefault()));
            el.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });

            if (!Z.climbs.length) el.querySelectorAll('[data-z="prev"],[data-z="next"]').forEach((b) => { b.style.display = 'none'; });
            this._zoomGestures(Z);
            if (typeof ResizeObserver === 'function') {
                Z.ro = new ResizeObserver(() => this._zoomDraw());
                Z.ro.observe(Z.main);
            }
            this._zoomDraw();
        }

        _zoomGestures(Z) {
            const prof = this._prof;
            const local = (e) => { const r = Z.main.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
            const dAt = (x) => Z.z0 + clamp((x - Z.geo.pl) / Z.geo.pw, 0, 1) * (Z.z1 - Z.z0);
            const startPinch = () => {
                const [a, b] = Array.from(Z.pts.values());
                const mx = (a.x + b.x) / 2;
                Z.pinch = { gap: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), span: Z.z1 - Z.z0, anchor: dAt(mx) };
            };
            const down = (e) => {
                if (!Z.geo || Z.pts.size >= 2) return;
                e.preventDefault();
                try { Z.main.setPointerCapture(e.pointerId); } catch (_) { /* sin captura */ }
                const p = local(e);
                Z.pts.set(e.pointerId, p);
                if (Z.pts.size === 1) {
                    Z.curBefore = Z.cur;
                    const k = e.target && e.target.getAttribute ? e.target.getAttribute('data-climb') : null;
                    Z.tap = k != null ? { k: +k, x: p.x, y: p.y } : null;   // sobre un número de subida: se decide al levantar
                    Z.measBefore = Z.meas ? { a: Z.meas.a, b: Z.meas.b } : null;
                    if (!Z.tap && Z.measuring) {
                        const d = dAt(p.x);
                        // Cerca de A o B (24 px) se ajusta ese punto; en otro sitio empieza una medida nueva.
                        const near = (k) => Z.meas ? Math.abs(Z.geo.pl + ((Z.meas[k] - Z.z0) / (Z.z1 - Z.z0)) * Z.geo.pw - p.x) : Infinity;
                        const na = near('a'), nb = near('b');
                        if (Math.min(na, nb) <= 24) Z.drag = na < nb ? 'a' : 'b';
                        else { Z.meas = { a: d, b: d }; Z.drag = 'b'; }
                        this._zoomSchedule();
                    } else if (!Z.tap) { Z.cur = dAt(p.x); this._zoomSchedule(); }
                } else { Z.tap = null; Z.multi = true; Z.cur = Z.curBefore; Z.meas = Z.measBefore; Z.drag = null; startPinch(); this._zoomSchedule(); }  // el primer dedo no mueve el cursor al hacer zoom
            };
            const move = (e) => {
                if (!Z.pts.has(e.pointerId)) return;
                const p = local(e);
                Z.pts.set(e.pointerId, p);
                if (Z.pts.size === 2 && Z.pinch) {
                    const [a, b] = Array.from(Z.pts.values());
                    const gap = Math.max(20, Math.hypot(a.x - b.x, a.y - b.y));
                    const span = clamp(Z.pinch.span * Z.pinch.gap / gap, Z.min, Z.total);
                    const f = ((a.x + b.x) / 2 - Z.geo.pl) / Z.geo.pw;
                    this._zoomSet(Z.pinch.anchor - f * span, span);
                } else if (!Z.multi) {
                    if (Z.tap && Math.hypot(p.x - Z.tap.x, p.y - Z.tap.y) < 12) return;
                    Z.tap = null;
                    if (Z.measuring) { if (Z.meas && Z.drag) Z.meas[Z.drag] = dAt(p.x); }
                    else Z.cur = dAt(p.x);
                    this._zoomSchedule();
                }
            };
            const up = (e) => {
                if (!Z.pts.delete(e.pointerId)) return;
                Z.pinch = null;
                if (Z.tap && !Z.pts.size && e.type === 'pointerup') this._zoomToClimb(Z.tap.k);
                Z.tap = null;
                if (!Z.pts.size) Z.multi = false;   // hasta levantar todos los dedos no se vuelve a mover el cursor
            };
            Z.main.addEventListener('pointerdown', down);
            Z.main.addEventListener('pointermove', move);
            Z.main.addEventListener('pointerup', up);
            Z.main.addEventListener('pointercancel', up);

            // Mini gráfica: arrastrar mueve el tramo visible.
            let drag = false;
            const jump = (e) => {
                const r = Z.mini.getBoundingClientRect(), span = Z.z1 - Z.z0;
                this._zoomSet(clamp((e.clientX - r.left) / Math.max(1, r.width), 0, 1) * Z.total - span / 2, span);
            };
            Z.mini.addEventListener('pointerdown', (e) => { e.preventDefault(); drag = true; try { Z.mini.setPointerCapture(e.pointerId); } catch (_) { /* sin captura */ } jump(e); });
            Z.mini.addEventListener('pointermove', (e) => { if (drag) jump(e); });
            ['pointerup', 'pointercancel'].forEach((ev) => Z.mini.addEventListener(ev, () => { drag = false; }));
        }

        _zoomSet(z0, span) {
            const Z = this._zm; if (!Z) return;
            const total = Z.total;
            span = clamp(span, Z.min, total);
            Z.z0 = clamp(z0, 0, total - span);
            Z.z1 = Z.z0 + span;
            this._zoomSchedule();
        }

        _zoomSchedule() {
            const Z = this._zm;
            if (!Z || Z.raf) return;
            Z.raf = requestAnimationFrame(() => { Z.raf = 0; if (this._zm === Z) this._zoomDraw(); });
        }

        // Capas disponibles según los datos del track. Cada una mantiene su escala fija al hacer zoom.
        _zoomLayerDefs() {
            const out = [];
            const add = (k, label, short, color, arr, lo, hi, dec) => {
                if (hi - lo < 4) { const m = (hi + lo) / 2; lo = m - 2; hi = m + 2; }
                out.push({ k, label, short, color, arr, lo, hi, dec: dec || 0 });
            };
            const hs = this._hrStats();
            if (hs) add('hr', 'Pulso', `${ico('heart')} Pulso`, HR_COLOR, hs.sm, hs.lo - 4, hs.hi + 4);
            const si = this._speedInfo();
            if (si) {
                const v = Array.from(si.v).filter(Number.isFinite).sort((a, b) => a - b);
                add('spd', 'Velocidad', 'Veloc.', '#00e5ff', si.v, 0, Math.ceil((v[Math.floor((v.length - 1) * 0.995)] || 10) * 1.05), 1);
            }
            const pw = this._sensorStats('pow');
            if (pw) add('pow', 'Potencia', 'Potencia', '#ffd180', pw.sm, 0, pw.smMax * 1.05);
            const cd = this._sensorStats('cad');
            if (cd) add('cad', 'Cadencia', 'Cadencia', '#b388ff', cd.sm, 0, cd.smMax * 1.05);
            const tp = this._tempStats();
            if (tp) add('temp', 'Temp.', 'Temp.', '#c6ff00', tp.sm, tp.smMin - 1, tp.smMax + 1, 1);
            return out;
        }

        // Desnivel subido hasta cada punto, con el mismo umbral que el total de la ruta (así "subido + por subir" cuadra).
        _zoomCumGain() {
            const { ele, n } = this._prof, cum = new Float64Array(n);
            let up = 0, ref = ele[0];
            for (let i = 1; i < n; i++) {
                const d = ele[i] - ref;
                if (d >= 3) { up += d; ref = ele[i]; } else if (d <= -3) ref = ele[i];
                cum[i] = up;
            }
            return cum;
        }

        // Subida que se está viendo (la elegida, si el tramo no se ha movido), o -1.
        _zoomCurClimb() {
            const Z = this._zm, c = Z.climb;
            return c && Math.abs(c.z0 - Z.z0) < 1 && Math.abs(c.z1 - Z.z1) < 1 ? c.k : -1;
        }

        // Índice de la subida anterior (-1) o siguiente (+1); -1 si no hay.
        _zoomNextClimb(dir) {
            const Z = this._zm, list = Z.climbs, k = this._zoomCurClimb();
            if (k >= 0) return k + dir >= 0 && k + dir < list.length ? k + dir : -1;
            const full = Z.z1 - Z.z0 >= Z.total - 0.5, mid = (Z.z0 + Z.z1) / 2;
            if (full) return dir > 0 ? (list.length ? 0 : -1) : list.length - 1;
            if (dir > 0) return list.findIndex((c) => (c.d0 + c.d1) / 2 > mid + 1);
            for (let i = list.length - 1; i >= 0; i--) if ((list[i].d0 + list[i].d1) / 2 < mid - 1) return i;
            return -1;
        }

        _zoomToClimb(k) {
            const Z = this._zm, c = Z && Z.climbs[k];
            if (!c) return;
            const m = c.len * 0.08;
            this._zoomSet(c.d0 - m, c.len + 2 * m);
            Z.climb = { k, z0: Z.z0, z1: Z.z1 };
            if (Z.cur != null && (Z.cur < Z.z0 || Z.cur > Z.z1)) Z.cur = null;
            this._zoomDraw();
        }

        // Valores interpolados en la distancia d.
        _zoomAt(d) {
            const prof = this._prof;
            const i = Math.max(0, Math.min(prof.n - 2, floorIdx(prof.dist, d)));
            const seg = prof.dist[i + 1] - prof.dist[i];
            const t = seg > 0 ? clamp((d - prof.dist[i]) / seg, 0, 1) : 0;
            return { i, t, d, ele: prof.ele[i] + (prof.ele[i + 1] - prof.ele[i]) * t, slope: prof.slope[i] + (prof.slope[i + 1] - prof.slope[i]) * t };
        }

        _zoomDraw() {
            const Z = this._zm, prof = this._prof;
            if (!Z || !prof) return;
            if (Z.cmp) { this._zoomDrawCmp(); return; }
            const svg = Z.main.firstElementChild;
            const W = Z.main.clientWidth, H = Z.main.clientHeight;
            if (W < 50 || H < 50) return;
            const { z0, z1 } = Z, span = z1 - z0;
            const act = Z.on.map((k) => Z.layers.find((l) => l.k === k)).filter(Boolean);

            // Puntos del tramo visible (máx. ~700). El paso se alinea a múltiplos para que la curva no "baile" al desplazar.
            const a = floorIdx(prof.dist, z0), b = ceilIdx(prof.dist, z1);
            const step = Math.max(1, Math.ceil((b - a) / 700));
            const s = [this._zoomAt(z0)];
            for (let i = Math.ceil(a / step) * step; i <= b; i += step) {
                if (prof.dist[i] > z0 && prof.dist[i] < z1) s.push({ i, t: 0, d: prof.dist[i], ele: prof.ele[i], slope: prof.slope[i] });
            }
            s.push(this._zoomAt(z1));

            let lo = Infinity, hi = -Infinity;
            for (let k = a; k <= b; k++) {
                if (prof.dist[k] < z0 || prof.dist[k] > z1) continue;
                if (prof.ele[k] < lo) lo = prof.ele[k];
                if (prof.ele[k] > hi) hi = prof.ele[k];
            }
            lo = Math.min(lo, s[0].ele, s[s.length - 1].ele);
            hi = Math.max(hi, s[0].ele, s[s.length - 1].ele);

            const g = Z.geo = this._makeGeo(W, H, lo, hi, span, 30, act.length ? act.length * 28 + 4 : 10);
            g.xOf = (d) => g.pl + ((d - z0) / span) * g.pw;
            const X = (d) => g.xOf(d).toFixed(1), Y = (v) => g.yOf(v).toFixed(1);
            const base = H - g.pb;

            // Rejilla y ejes.
            let grid = '';
            const yStep = niceStep((g.yMax - g.yMin) / 6);
            for (let v = Math.ceil(g.yMin / yStep) * yStep; v <= g.yMax; v += yStep) {
                grid += `<line x1="${g.pl}" x2="${W - g.pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(255,255,255,.09)"/>`
                    + `<text x="${g.pl - 5}" y="${(g.yOf(v) + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#999">${Math.round(v)}</text>`;
            }
            const xStep = niceStep(span / 5);
            const dec = xStep >= 1000 ? 0 : xStep >= 100 ? 1 : 2;
            for (let k = Math.ceil(z0 / xStep - 1e-6); k * xStep <= z1 + 0.5; k++) {
                const x = g.xOf(k * xStep);
                grid += `<line x1="${x.toFixed(1)}" x2="${x.toFixed(1)}" y1="${g.pt}" y2="${base}" stroke="rgba(255,255,255,.07)"/>`
                    + `<text x="${clamp(x, g.pl + 8, W - 14).toFixed(1)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#999">${k === 0 ? '0 km' : comma((k * xStep / 1000).toFixed(dec))}</text>`;
            }

            const pt = (p) => `${X(p.d)},${Y(p.ele)}`;
            const area = `M${X(z0)},${base} ` + s.map((p) => 'L' + pt(p)).join(' ') + ` L${X(z1)},${base} Z`;

            let defs = `<linearGradient id="oz-grad" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${ACCENT}" stop-opacity=".22"/><stop offset="1" stop-color="${ACCENT}" stop-opacity="0"/></linearGradient>`;
            let body = '';
            if (this._fillOn) {
                const half = Math.max(40, span / 200);
                const stops = s.map((p) => {
                    const i0 = floorIdx(prof.dist, Math.max(0, p.d - half)), i1 = floorIdx(prof.dist, Math.min(prof.total, p.d + half));
                    const len = prof.dist[i1] - prof.dist[i0];
                    const sl = len > 10 ? ((prof.ele[i1] - prof.ele[i0]) / len) * 100 : p.slope;
                    return `<stop offset="${clamp((p.d - z0) / span, 0, 1).toFixed(4)}" stop-color="${BANDS[bandOf(sl)].color}"/>`;
                }).join('');
                defs += `<linearGradient id="oz-fillh" gradientUnits="userSpaceOnUse" x1="${g.pl}" y1="0" x2="${W - g.pr}" y2="0">${stops}</linearGradient>`
                    + `<linearGradient id="oz-fillv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".8"/><stop offset="1" stop-color="#fff" stop-opacity=".12"/></linearGradient>`
                    + `<mask id="oz-fillm" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><path d="${area}" fill="url(#oz-fillv)"/></mask>`;
                body = `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#oz-fillh)" mask="url(#oz-fillm)"/>`
                    + `<path d="M${s.map(pt).join(' L')}" fill="none" stroke="rgba(255,255,255,.92)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
            } else {
                body = `<path d="${area}" fill="url(#oz-grad)"/>`;
                let run = null;
                const flush = () => { if (run) body += `<path d="M${run.p.join(' L')}" fill="none" stroke="${BANDS[run.band].color}" stroke-width="2.8" stroke-linejoin="round" stroke-linecap="round"/>`; };
                for (let k = 0; k < s.length - 1; k++) {
                    const band = bandOf((s[k].slope + s[k + 1].slope) / 2);
                    if (!run || run.band !== band) { flush(); run = { band, p: [pt(s[k])] }; }
                    run.p.push(pt(s[k + 1]));
                }
                flush();
            }

            // Subidas destacadas: franja sobre el tramo y número que se puede tocar (mismo orden que la pestaña Subidas).
            let bands = '', badges = '';
            const used = [];
            Z.climbs.forEach((cl, k) => {
                if (cl.d1 <= z0 || cl.d0 >= z1) return;
                const x0 = g.xOf(Math.max(z0, cl.d0)), x1 = g.xOf(Math.min(z1, cl.d1));
                bands += `<rect x="${x0.toFixed(1)}" y="${g.pt}" width="${Math.max(1, x1 - x0).toFixed(1)}" height="${g.ph}" fill="rgba(255,255,255,.06)"/>`
                    + `<line x1="${x0.toFixed(1)}" x2="${x1.toFixed(1)}" y1="${g.pt}" y2="${g.pt}" stroke="${BANDS[bandOf(cl.avg)].color}" stroke-width="3"/>`;
                const x = clamp((x0 + x1) / 2, g.pl + 10, W - g.pr - 10);
                let y = g.pt - 13;
                while (used.some((u) => Math.abs(u.x - x) < 21 && Math.abs(u.y - y) < 21)) y += 22;
                used.push({ x, y });
                badges += `<circle cx="${x.toFixed(1)}" cy="${y}" r="10" fill="${BANDS[bandOf(cl.avg)].color}" stroke="#121214" stroke-width="1.5"/>`
                    + `<text x="${x.toFixed(1)}" y="${y + 3.8}" text-anchor="middle" font-size="11" font-weight="bold" fill="#111">${k + 1}</text>`
                    + `<circle data-climb="${k}" cx="${x.toFixed(1)}" cy="${y}" r="16" fill="transparent"/>`;
            });

            // Capas: cada una con su columna de eje a la derecha.
            const valAt = (arr, p) => {
                if (p.t > 0 || step === 1) return arr[p.i] + (arr[Math.min(prof.n - 1, p.i + 1)] - arr[p.i]) * p.t;
                let sum = 0, q = 0;   // al alejar, media de los puntos que representa cada muestra
                for (let j = Math.max(0, p.i - (step >> 1)); j <= Math.min(prof.n - 1, p.i + (step >> 1)); j++) if (Number.isFinite(arr[j])) { sum += arr[j]; q++; }
                return q ? sum / q : NaN;
            };
            let lines = '', dots = '';
            const c = (Z.cur != null && Z.cur >= z0 && Z.cur <= z1) ? this._zoomAt(Z.cur) : null;
            act.forEach((l, col) => {
                const yL = (v) => g.pt + ((l.hi - clamp(v, l.lo, l.hi)) / (l.hi - l.lo)) * g.ph;
                let d = '', pen = false;
                s.forEach((p) => {
                    const v = valAt(l.arr, p);
                    if (!Number.isFinite(v)) { pen = false; return; }
                    d += `${pen ? 'L' : 'M'}${X(p.d)},${yL(v).toFixed(1)}`;
                    pen = true;
                });
                if (d) lines += `<path d="${d}" fill="none" stroke="rgba(18,18,20,.7)" stroke-width="3.6" stroke-linejoin="round"/>`
                    + `<path d="${d}" fill="none" stroke="${l.color}" stroke-width="1.8" stroke-linejoin="round"/>`;
                const ax = W - g.pr + 4 + col * 28;
                const tStep = niceStep((l.hi - l.lo) / 4);
                for (let v = Math.ceil(l.lo / tStep) * tStep; v <= l.hi; v += tStep) lines += `<text x="${ax}" y="${(yL(v) + 3.5).toFixed(1)}" font-size="10" fill="${l.color}">${Math.round(v)}</text>`;
                const unit = { hr: 'ppm', spd: 'km/h', pow: 'W', cad: 'rpm', temp: '°C' }[l.k];
                lines += `<text x="${ax}" y="${g.pt - 8}" font-size="9" font-weight="bold" fill="${l.color}">${unit}</text>`;
                if (c) { const v = valAt(l.arr, c); if (Number.isFinite(v)) dots += `<circle cx="${X(c.d)}" cy="${yL(v).toFixed(1)}" r="4" fill="${l.color}" stroke="#fff" stroke-width="1.5"/>`; }
            });

            // Waypoints: marca en la base; el nombre aparece cuando hay pocos a la vista (al acercar).
            let marks = '';
            const vis = (this._wptList || []).filter((w) => w.d >= z0 && w.d <= z1).sort((p, q) => p.d - q.d);
            const rows = [-Infinity, -Infinity, -Infinity];
            vis.forEach((w) => {
                const x = g.xOf(w.d);
                marks += `<path d="M${(x - 5).toFixed(1)},${base} L${(x + 5).toFixed(1)},${base} L${x.toFixed(1)},${base - 10} Z" fill="#ffb300" stroke="#121214"/>`;
                if (vis.length > 6) return;
                const full = String(w.name || ''), name = full.length > 28 ? full.slice(0, 27) + '…' : full;
                const wd = name.length * 6.2, x0 = clamp(x - wd / 2, g.pl, Math.max(g.pl, W - g.pr - wd));
                const r = rows.findIndex((end) => x0 > end + 4);
                if (r < 0) return;
                rows[r] = x0 + wd;
                marks += `<text x="${(x0 + wd / 2).toFixed(1)}" y="${base - 16 - r * 14}" text-anchor="middle" font-size="10.5" font-weight="bold" fill="#ffd54f" stroke="#121214" stroke-width="3" paint-order="stroke">${esc(name)}</text>`;
            });

            let cursor = '';
            if (Z.measuring) {
                if (Z.meas) {
                    const lo = Math.min(Z.meas.a, Z.meas.b), hi = Math.max(Z.meas.a, Z.meas.b);
                    if (hi > z0 && lo < z1) {
                        const xa = g.xOf(Math.max(lo, z0)), xb = g.xOf(Math.min(hi, z1));
                        cursor += `<rect x="${xa.toFixed(1)}" y="${g.pt}" width="${Math.max(1, xb - xa).toFixed(1)}" height="${g.ph}" fill="rgba(255,255,255,.14)"/>`;
                    }
                    [['A', lo], ['B', hi]].forEach(([name, d], q) => {
                        if (d < z0 || d > z1) return;
                        const x = X(d), y = base - 12 - q * 20;
                        cursor += `<line x1="${x}" x2="${x}" y1="${g.pt}" y2="${base}" stroke="#fff" stroke-width="1.4"/>`
                            + `<circle cx="${x}" cy="${Y(this._zoomAt(d).ele)}" r="5" fill="#fff" stroke="#121214" stroke-width="2"/>`
                            + `<circle cx="${x}" cy="${y}" r="9" fill="#fff"/><text x="${x}" y="${y + 3.8}" text-anchor="middle" font-size="11" font-weight="bold" fill="#111">${name}</text>`;
                    });
                } else cursor = `<text x="${((g.pl + W - g.pr) / 2).toFixed(1)}" y="${g.pt + 34}" text-anchor="middle" font-size="11" fill="#fff" stroke="#121214" stroke-width="3" paint-order="stroke">Arrastra de A a B para medir</text>`;
            } else if (c) {
                cursor = `<line x1="${X(c.d)}" x2="${X(c.d)}" y1="${g.pt}" y2="${base}" stroke="#fff" stroke-width="1.2" stroke-dasharray="3 2"/>`
                    + dots + `<circle cx="${X(c.d)}" cy="${Y(c.ele)}" r="5.5" fill="${ACCENT}" stroke="#fff" stroke-width="2"/>`;
            } else {
                cursor = `<text x="${((g.pl + W - g.pr) / 2).toFixed(1)}" y="${g.pt + 34}" text-anchor="middle" font-size="11" fill="#bbb" stroke="#121214" stroke-width="3" paint-order="stroke">Un dedo: recorrer · Dos: zoom</text>`;
            }

            svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
            svg.innerHTML = `<defs>${defs}</defs>${grid}${bands}${body}${lines}${marks}${cursor}${badges}`;

            this._zoomTexts(Z.measuring ? null : c);
            this._zoomMini();
        }

        _zoomDrawCmp() {
            const Z = this._zm, svg = Z.main.firstElementChild;
            const W = Z.main.clientWidth, H = Z.main.clientHeight;
            if (W < 50 || H < 50) return;
            const { z0, z1 } = Z, span = z1 - z0;
            const l = Z.layers.find((x) => x.k === Z.on[0]) || Z.layers[0], sl = l.slide;
            const pl = 48, pr = 10, pt = 12, pb = 22, pw = W - pl - pr, ph = H - pt - pb, base = pt + ph;
            Z.geo = { pl, pr, pw };
            // Valor interpolado de una serie en d (null fuera de su recorrido).
            const at = (pts, d) => {
                let a = 0, b = pts.length - 1;
                if (d < pts[0][0] || d > pts[b][0]) return null;
                while (b - a > 1) { const m = (a + b) >> 1; if (pts[m][0] <= d) a = m; else b = m; }
                const len = pts[b][0] - pts[a][0];
                return pts[a][1] + (pts[b][1] - pts[a][1]) * (len > 0 ? (d - pts[a][0]) / len : 0);
            };
            const vis = sl.series.map((s) => {
                const inside = s.pts.filter((q) => q[0] > z0 && q[0] < z1);
                const step = Math.max(1, Math.ceil(inside.length / 700));
                const pts = inside.filter((_, i) => i % step === 0);
                const v0 = at(s.pts, z0), v1 = at(s.pts, z1);
                if (v0 != null) pts.unshift([z0, v0]);
                if (v1 != null) pts.push([z1, v1]);
                let max = -Infinity; inside.forEach((q) => { if (q[1] > max) max = q[1]; });
                return { s, pts, max };
            });
            let lo = Infinity, hi = -Infinity;
            vis.forEach((v) => v.pts.forEach((q) => { if (q[1] < lo) lo = q[1]; if (q[1] > hi) hi = q[1]; }));
            if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
            if (sl.zero) { const m = Math.max(Math.abs(lo), Math.abs(hi), 30); lo = -m; hi = m; }
            else { const pad = Math.max((hi - lo) * 0.08, sl.k === 'ele' ? 5 : 1); lo -= pad; hi += pad; }
            const X = (d) => (pl + ((d - z0) / span) * pw).toFixed(1), Y = (v) => (pt + ph - ((v - lo) / (hi - lo)) * ph).toFixed(1);
            const lab = (v) => sl.axis ? sl.axis(v) : sl.zero ? (Math.abs(v) < 0.5 ? '0' : sl.fmt(v)) : (hi - lo < 8 ? comma(v.toFixed(1)) : Math.round(v));
            let out = '';
            for (let k = 0; k <= 5; k++) {
                const v = lo + ((hi - lo) * k) / 5;
                out += `<line x1="${pl}" x2="${W - pr}" y1="${Y(v)}" y2="${Y(v)}" stroke="rgba(255,255,255,.09)"/><text x="${pl - 5}" y="${+Y(v) + 3.5}" text-anchor="end" font-size="10" fill="#999">${lab(v)}</text>`;
            }
            const xStep = niceStep(span / 5), dec = xStep >= 1000 ? 0 : xStep >= 100 ? 1 : 2;
            for (let k = Math.ceil(z0 / xStep - 1e-6); k * xStep <= z1 + 0.5; k++) {
                const x = X(k * xStep);
                out += `<line x1="${x}" x2="${x}" y1="${pt}" y2="${base}" stroke="rgba(255,255,255,.07)"/><text x="${clamp(+x, pl + 8, W - 14)}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#999">${k === 0 ? '0 km' : comma((k * xStep / 1000).toFixed(dec))}</text>`;
            }
            if (sl.zero) out += `<line x1="${pl}" x2="${W - pr}" y1="${Y(0)}" y2="${Y(0)}" stroke="rgba(255,255,255,.4)"/>`;
            vis.forEach(({ s, pts }) => {
                if (pts.length < 2) return;
                const d = pts.map((q) => `${X(q[0])},${Y(q[1])}`).join(' L');
                if (sl.zero) out += `<path d="M${X(pts[0][0])},${Y(0)} L${d} L${X(pts[pts.length - 1][0])},${Y(0)} Z" fill="${s.col}" fill-opacity=".22"/>`;
                out += `<path d="M${d}" fill="none" stroke="${s.col}" stroke-width="2" stroke-linejoin="round"/>`;
            });
            const c = Z.cur != null && Z.cur >= z0 && Z.cur <= z1 ? Z.cur : null;
            if (c != null) {
                out += `<line x1="${X(c)}" x2="${X(c)}" y1="${pt}" y2="${base}" stroke="#fff" stroke-width="1.2" stroke-dasharray="3 2"/>`;
                sl.series.forEach((s) => { const v = at(s.pts, c); if (v != null) out += `<circle cx="${X(c)}" cy="${Y(v)}" r="4.5" fill="${s.col}" stroke="#fff" stroke-width="1.5"/>`; });
            }
            svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
            svg.innerHTML = out;

            const km = (m) => comma((m / 1000).toFixed(2));
            let sub = fmtKm(span);
            if (sl.zero) {
                const a = at(sl.series[0].pts, z0), b = at(sl.series[0].pts, Math.min(z1, sl.series[0].pts[sl.series[0].pts.length - 1][0]));
                if (a != null && b != null) sub += ` · en este tramo ${sl.fmt(b - a)} (${b > a ? 'más lento' : 'más rápido'})`;
            }
            Z.el.querySelector('.ox-z-range').innerHTML = `<b>${span >= Z.total - 0.5 ? 'Ruta completa' : 'km ' + km(z0) + ' → ' + km(z1)}</b><small>${sub}</small>`;

            // Sin cursor se muestra el máximo de cada track en el tramo visible.
            const cell = (label, v, col) => `<div><small>${label}</small><b style="color:${col || '#eee'}">${v}</b></div>`;
            let html = cell('Km', c != null ? km(c) : '—');
            const vals = vis.map((v) => {
                const x = c != null ? at(v.s.pts, c) : (sl.zero || !Number.isFinite(v.max) ? null : v.max);
                html += cell((c != null || sl.zero ? '' : 'Máx. ') + esc(sl.zero ? 'Diferencia' : v.s.name), x != null ? sl.fmt(x) : '—', v.s.col);
                return x;
            });
            if (c != null && !sl.zero && sl.k !== 'pace' && vals.length === 2 && vals[0] != null && vals[1] != null) html += cell('Dif.', (vals[0] >= vals[1] ? '+' : '−') + sl.fmt(Math.abs(vals[0] - vals[1])).replace(/^\+/, ''));
            const info = Z.el.querySelector('.ox-z-info');
            info.innerHTML = html;
            this._zoomMini();
        }

        _zoomTexts(c) {
            const Z = this._zm, prof = this._prof;
            const km = (m) => comma((m / 1000).toFixed(2));
            const full = Z.z1 - Z.z0 >= prof.total - 0.5;
            const range = Z.el.querySelector('.ox-z-range');
            const cl = this._zoomCurClimb() >= 0 ? Z.climbs[Z.climb.k] : null;
            [['prev', -1], ['next', 1]].forEach(([id, dir]) => {
                const b = Z.el.querySelector(`[data-z="${id}"]`); if (b) b.disabled = this._zoomNextClimb(dir) < 0;
            });
            if (cl) {
                range.innerHTML = `<b>Subida ${Z.climb.k + 1} de ${Z.climbs.length} · <span style="color:#81c784">+${Math.round(cl.gain)} m</span></b>`
                    + `<small>${fmtKm(cl.len)} · media ${fmtPct(cl.avg, true)} · máx ${fmtPct(cl.max, true)}</small>`;
            } else {
                const gl = full ? { up: prof.gain, down: prof.loss }
                    : this._gainLoss(prof.ele, floorIdx(prof.dist, Z.z0), ceilIdx(prof.dist, Z.z1), 2);
                range.innerHTML = `<b>${full ? 'Ruta completa' : 'km ' + km(Z.z0) + ' → ' + km(Z.z1)}</b>`
                    + `<small>${fmtKm(Z.z1 - Z.z0)} · <span style="color:#81c784">+${Math.round(gl.up)} m</span> <span style="color:#ff8a65">−${Math.round(gl.down)} m</span></small>`;
            }
            if (Z.focus && Z.on.includes(Z.focus)) {
                const r = this._sensRange(Z.focus, floorIdx(prof.dist, Z.z0), ceilIdx(prof.dist, Z.z1));
                const l = Z.layers.find((x) => x.k === Z.focus), f = (v) => comma(v.toFixed(l.dec));
                const u = { hr: 'ppm', pow: 'W', cad: 'rpm', temp: '°C' }[Z.focus];
                if (r) range.innerHTML += `<small style="color:${l.color}">media ${f(r.avg)} · ${Z.focus === 'temp' ? `mín ${f(r.min)} · ` : ''}máx ${f(r.max)} ${u}</small>`;
            }

            const info = Z.el.querySelector('.ox-z-info');
            if (Z.measuring) { this._zoomMeasInfo(info); return; }
            if (Z.compact) {
                // Una sola línea: lo básico y las capas activas.
                if (!c) { info.innerHTML = '<span class="ox-z-hint">Toca la gráfica para ver los datos</span>'; return; }
                const item = (v, color) => `<b${color ? ` style="color:${color}"` : ''}>${v}</b>`;
                const line = [item(km(c.d) + ' km'), item(Math.round(c.ele) + ' m'), item(fmtPct(c.slope, true), BANDS[bandOf(c.slope)].color)];
                Z.on.forEach((k) => {
                    const l = Z.layers.find((x) => x.k === k);
                    if (!l) return;
                    const v = l.arr[c.i] + (l.arr[Math.min(prof.n - 1, c.i + 1)] - l.arr[c.i]) * c.t;
                    if (!Number.isFinite(v)) return;
                    const pace = k === 'spd' && this._unitMode(this._timeStats()) === 'pace';
                    const txt = pace ? (v >= 1 ? fmtPace(v / 3.6).replace(' min/km', ' /km') : '—')
                        : (k === 'hr' ? ico('heart') + ' ' : '') + comma(v.toFixed(l.dec)) + ({ spd: ' km/h', pow: ' W', cad: ' rpm', temp: ' °C' }[k] || '');
                    line.push(item(txt, l.color));
                });
                info.innerHTML = line.join('');
                return;
            }

            // Las casillas son siempre las mismas para cada track (con "—" si no hay punto): la gráfica no salta.
            const cell = (l, v, color) => `<div><small>${l}</small><b${color && c ? ` style="color:${color}"` : ''}>${c ? v : '—'}</b></div>`;
            const up = c ? Z.cum[c.i] : 0;
            let html = cell('Km', c && km(c.d)) + cell('Altitud', c && Math.round(c.ele) + ' m')
                + cell('Pendiente', c && fmtPct(c.slope, true), c && BANDS[bandOf(c.slope)].color)
                + cell('Quedan', c && fmtKm(prof.total - c.d))
                + cell('Subido', c && '+' + Math.round(up) + ' m', '#81c784')
                + cell('Por subir', c && '+' + Math.max(0, Math.round(prof.gain) - Math.round(up)) + ' m');
            if (this._timeline()) html += cell('Hora', c && this._clockAt(c.d));
            const stp = c ? this._stopAt(c.d) : null;
            Z.layers.forEach((l) => {
                let v = NaN;
                if (c) v = l.arr[c.i] + (l.arr[Math.min(prof.n - 1, c.i + 1)] - l.arr[c.i]) * c.t;
                if (l.k === 'spd') {
                    if (stp) { html += cell('Parada', fmtTime(stp.dur), '#ffb300'); return; }
                    if (this._unitMode(this._timeStats()) === 'pace') {
                        html += cell('Ritmo', v >= 1 ? fmtPace(v / 3.6).replace(' min/km', ' /km') : '—', l.color);
                        return;
                    }
                    html += cell('km/h', Number.isFinite(v) ? comma(v.toFixed(1)) : '—', l.color);
                    return;
                }
                const unit = { hr: '', pow: ' W', cad: '', temp: ' °C' }[l.k];
                html += cell(l.label, Number.isFinite(v) ? comma(v.toFixed(l.dec)) + unit : '—', l.color);
            });
            info.innerHTML = html;
        }

        _zoomMini() {
            const Z = this._zm, prof = this._prof;
            const svg = Z.mini.firstElementChild;
            const W = Z.mini.clientWidth, H = Z.mini.clientHeight;
            if (W < 20 || H < 10) return;
            const X = (d) => (d / Z.total) * W;
            if (Z.miniW !== W || Z.miniH !== H) {   // el perfil de fondo solo se recalcula si cambia el tamaño
                Z.miniW = W; Z.miniH = H;
                const rng = Math.max(20, prof.max - prof.min);
                Z.miniPath = `M0,${H} ` + this._samples(prof).map((i) => `L${X(prof.dist[i]).toFixed(1)},${(H - 2 - ((prof.ele[i] - prof.min) / rng) * (H - 6)).toFixed(1)}`).join(' ') + ` L${X(prof.total).toFixed(1)},${H} Z`;
            }
            const x0 = X(Z.z0), wWin = Math.max(6, X(Z.z1) - x0), x = clamp(x0, 0, W - wWin);
            svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
            svg.innerHTML = `<path d="${Z.miniPath}" fill="rgba(255,255,255,.22)"/>`
                + `<rect x="${x.toFixed(1)}" y="1" width="${wWin.toFixed(1)}" height="${H - 2}" rx="4" fill="rgba(${ACCENT_RGB},.2)" stroke="${ACCENT}" stroke-width="1.5"/>`
                + (Z.cur != null ? `<line x1="${X(Z.cur).toFixed(1)}" x2="${X(Z.cur).toFixed(1)}" y1="0" y2="${H}" stroke="#fff"/>` : '');
        }

        // Datos del tramo A-B (mismos cálculos que "Medir" en la gráfica normal). Las casillas son fijas para que
        // la gráfica no cambie de altura mientras se arrastra.
        _zoomMeasInfo(info) {
            const Z = this._zm, prof = this._prof, m = Z.meas;
            const times = this._timeStats() ? this.planner.times : null;
            let v = null;
            if (m && Math.abs(m.b - m.a) >= 1) {
                const lo = Math.min(m.a, m.b), hi = Math.max(m.a, m.b);
                const ia = floorIdx(prof.dist, lo), ib = Math.min(prof.n - 1, Math.max(ia + 1, ceilIdx(prof.dist, hi)));
                const gl = this._gainLoss(prof.ele, ia, ib, 2), span = prof.dist[ib] - prof.dist[ia];
                const avg = span > 0 ? ((prof.ele[ib] - prof.ele[ia]) / span) * 100 : 0;
                let mx = -Infinity;
                for (let k = ia; k <= ib; k++) if (prof.slope[k] > mx) mx = prof.slope[k];
                const elapsed = times && Number.isFinite(times[ia]) && Number.isFinite(times[ib]) ? (times[ib] - times[ia]) / 1000 : 0;
                const moving = elapsed > 0 ? this._movingBetween(ia, ib) : 0;
                const hr = this._hrRange(ia, ib);
                v = { dist: fmtKm(hi - lo), up: '+' + Math.round(gl.up) + ' m', down: '−' + Math.round(gl.down) + ' m', avg, mx,
                    time: elapsed > 0 ? fmtDur(elapsed) : '—', speed: moving > 0 ? comma((span / moving * 3.6).toFixed(1)) : '—', hr: hr ? Math.round(hr.avg) + ' ppm' : null };
            }
            const cell = (label, val, col) => `<div><small>${label}</small><b style="color:${col || '#eee'}">${val}</b></div>`;
            let h = cell('Distancia', v ? v.dist : '—') + cell('Sube', v ? v.up : '—', '#81c784') + cell('Baja', v ? v.down : '—', '#ff8a65')
                + cell('Pend. media', v ? fmtPct(v.avg, true) : '—', v ? BANDS[bandOf(v.avg)].color : '');
            if (Z.compact) { info.innerHTML = v ? `<b>${v.dist}</b><b style="color:#81c784">${v.up}</b><b style="color:#ff8a65">${v.down}</b><b>${fmtPct(v.avg, true)}</b>${times ? `<b>${v.time}</b>` : ''}` : '<span class="ox-z-hint">Arrastra de A a B para medir</span>'; return; }
            h += cell('Pend. máx.', v ? fmtPct(v.mx, true) : '—');
            if (times) h += cell('Tiempo', v ? v.time : '—') + cell('km/h', v ? v.speed : '—');
            if (this._hrStats()) h += cell('Pulso medio', v && v.hr ? v.hr : '—', HR_COLOR);
            info.innerHTML = h;
        }

        // Al cerrar (apply): el cursor pasa a la gráfica normal y, si había zoom, el tramo visible se resalta en el mapa.
        _closeZoom(apply) {
            const Z = this._zm; if (!Z) return;
            this._zm = null;
            if (Z.raf) cancelAnimationFrame(Z.raf);
            if (Z.ro) Z.ro.disconnect();
            Z.el.remove();
            const prof = this._prof;
            if (!apply || !prof || !this.isOpen) return;
            const zoomed = Z.z1 - Z.z0 < Z.total - 0.5;
            this._view = zoomed ? { prof, z0: Z.z0, z1: Z.z1 } : null;
            this._cmpCursor = Z.cur;
            if (Z.cur != null && Z.cur <= prof.total && !this._measure) {
                this._playDist = Z.cur;
                if (this._tab === 'profile') this._updateScrub(Z.cur, true);
            } else if (Z.cur == null) this._playDist = 0;
            // Las gráficas pequeñas de la pestaña se repintan con el mismo tramo y cursor.
            if (Z.cmp) { this._cmpSlide = Math.max(0, Z.layers.findIndex((l) => l.k === Z.on[0])); if (this._cmpRedraw) this._cmpRedraw(this._cmpSlide); }
            else if (['cad', 'pow', 'temp'].includes(this._tab)) { const st = this._body.scrollTop; this._render(); this._body.scrollTop = st; }
            const meas = Z.meas && Math.abs(Z.meas.b - Z.meas.a) >= 1 ? [Math.min(Z.meas.a, Z.meas.b), Math.max(Z.meas.a, Z.meas.b)] : null;
            if (meas || (zoomed && Z.z0 < prof.total)) {   // lo medido manda sobre el tramo visible
                const [h0, h1] = meas || [Z.z0, Z.z1];
                const slice = prof.coords.slice(floorIdx(prof.dist, h0), ceilIdx(prof.dist, h1) + 1);
                if (slice.length >= 2) {
                    this._setHighlight(slice);
                    this._zoomHl = true;
                    if (!this._followCamera) this._fitCoords(slice);
                }
            } else if (this._zoomHl) {
                this._zoomHl = false;
                if (!this._range) { this._removeHighlight(); if (!this._followCamera) this.fitRoute(); }
                else this._drawRange(true, true);
            }
        }

        // ---------------------------------------------------------------- subidas destacadas
        _getClimbs(prof) {
            if (!prof._climbs) prof._climbs = this._findClimbs(prof);
            return prof._climbs;
        }

        // Umbrales adaptados al propio track: con 200 m de desnivel total una subida "destacada" es de ~16 m, no de 40 m.
        // Mínimo 10 m (por debajo es ruido del barómetro) y máximo 40 m (rutas de montaña).
        _runParams(total) {
            const minGain = Math.max(10, Math.min(CLIMB_MIN_GAIN, total * 0.08));
            const t = (minGain - 10) / (CLIMB_MIN_GAIN - 10);       // 0 (track llano) … 1 (track de montaña)
            return { minGain, minAvg: 1.5 + t * (CLIMB_MIN_AVG - 1.5), drop: Math.max(4, Math.min(CLIMB_DROP, minGain * 0.375)),
                     trim: Math.max(1, Math.min(3, minGain * 0.075)) };
        }

        _getDescents(prof) {
            if (!prof._descents) prof._descents = this._findClimbs(prof, -1);
            return prof._descents;
        }

        // Recorre la altitud con una máquina de estados: una subida se cierra cuando se baja `drop` m desde la cima.
        // dir = -1 aplica lo mismo a las bajadas (altitud y pendiente invertidas; gain/avg/max salen en positivo).
        _findClimbs(prof, dir) {
            dir = dir === -1 ? -1 : 1;
            const { dist, n } = prof;
            const ele = dir === 1 ? prof.ele : prof.ele.map((v) => -v);
            const slope = dir === 1 ? prof.slope : prof.slope.map((v) => -v);
            const P = this._runParams(dir === 1 ? prof.gain : prof.loss);
            const out = [];
            let start = 0, peak = 0;
            // Quita de los extremos los llanos largos (≥ 500 m al 1 % o menos) cuando lo que queda por fuera
            // sube menos que una subida destacada: así un valle o un falso llano no diluye la media.
            const FLAT_M = 500, FLAT_G = 0.01, EDGE_G = 0.02;   // lo recortado debe promediar ≤ 2 %
            const trimFlats = (a, b) => {
                let na = a, j = a;
                for (let c = a + 1; c < b && ele[c] - ele[a] < P.minGain; c++) {
                    while (j + 1 < c && dist[c] - dist[j + 1] >= FLAT_M) j++;
                    const l = dist[c] - dist[j];
                    if (l >= FLAT_M && ele[c] - ele[j] <= FLAT_G * l && ele[c] - ele[a] <= EDGE_G * (dist[c] - dist[a])) na = c;
                }
                let nb = b; j = b;
                for (let c = b - 1; c > na && ele[b] - ele[c] < P.minGain; c--) {
                    while (j - 1 > c && dist[j - 1] - dist[c] >= FLAT_M) j--;
                    const l = dist[j] - dist[c];
                    if (l >= FLAT_M && ele[j] - ele[c] <= FLAT_G * l && ele[b] - ele[c] <= EDGE_G * (dist[b] - dist[c])) nb = c;
                }
                return [na, nb];
            };
            const finish = (a, b) => {
                [a, b] = trimFlats(a, b);
                let a2 = a;
                for (let k = a; k < b; k++) { if (ele[k] <= ele[a] + P.trim) a2 = k; else break; }
                a = a2;
                const len = dist[b] - dist[a], gain = ele[b] - ele[a];
                if (b <= a || len <= 0) return;
                const avg = (gain / len) * 100;
                if (gain < P.minGain || avg < P.minAvg) return;
                let mx = -Infinity;
                for (let k = a; k <= b; k++) if (slope[k] > mx) mx = slope[k];
                const acc = this._gainLoss(ele, a, b, 2).up;
                out.push({ a, b, d0: dist[a], d1: dist[b], len, gain: Math.max(acc, gain), avg, max: mx, z0: prof.ele[a], z1: prof.ele[b] });
            };
            for (let k = 1; k < n; k++) {
                if (ele[k] > ele[peak]) peak = k;
                else if (ele[peak] - ele[k] >= P.drop) { finish(start, peak); start = peak = k; }
                else if (ele[k] < ele[start]) { start = peak = k; }
            }
            finish(start, peak);
            if (out.length <= CLIMB_MAX_LIST) return out;
            return out.sort((x, y) => y.gain - x.gain).slice(0, CLIMB_MAX_LIST).sort((x, y) => x.a - y.a);
        }

        // ---------------------------------------------------------------- reparto por perfil (rutas con perfiles mezclados)
        _profileBreakdown() {
            const p = this.planner, segs = p.segments || [], idx = this._ptIdx, prof = this._prof;
            if (!(segs.length > 1 && (p.points || []).length === segs.length + 1 && idx.length === p.points.length)) return null;
            const byProfile = new Map();
            segs.forEach((s, i) => {
                const key = (s && s.profile) || '—';
                const len = prof.dist[Math.max(idx[i + 1], idx[i])] - prof.dist[idx[i]];
                const o = byProfile.get(key) || { key, len: 0, time: 0, color: (s && s.color) || ACCENT };
                o.len += len;
                o.time += (s && s.travelTime) || 0;
                byProfile.set(key, o);
            });
            if (byProfile.size < 2) return null;
            return [...byProfile.values()].sort((x, y) => y.len - x.len);
        }

        // Tiempos y velocidades REALES a partir de las horas del GPX (null si el track no las trae).
        _timeStats() {
            const prof = this._prof, times = this.planner.times;
            if (!prof || !times || times.length !== prof.n) return null;
            if (prof._ts !== undefined) return prof._ts;
            let first = -1, last = -1, cnt = 0;
            for (let i = 0; i < prof.n; i++) if (Number.isFinite(times[i])) { cnt++; if (first < 0) first = i; last = i; }
            if (cnt < prof.n * 0.9 || last <= first || !(times[last] > times[first])) return (prof._ts = null);
            const dist = prof.dist[last] - prof.dist[first];
            const elapsed = (times[last] - times[first]) / 1000;
            let moving = 0;
            for (let i = first; i < last; i++) {
                if (!Number.isFinite(times[i]) || !Number.isFinite(times[i + 1])) continue;
                const dt = (times[i + 1] - times[i]) / 1000;
                if (dt > 0 && (prof.dist[i + 1] - prof.dist[i]) / dt >= MOVING_MIN_MS) moving += dt;
            }
            let vmax = 0, j = first;
            for (let i = first; i < last; i++) {
                if (!Number.isFinite(times[i])) continue;
                if (j < i) j = i;
                while (j < last && !(Number.isFinite(times[j]) && times[j] - times[i] >= VMAX_WINDOW_S * 1000)) j++;
                if (!Number.isFinite(times[j]) || times[j] - times[i] < VMAX_WINDOW_S * 1000) break;
                const v = (prof.dist[j] - prof.dist[i]) / ((times[j] - times[i]) / 1000);
                if (v > vmax) vmax = v;
            }
            // horas imposibles (velocidad media > 216 km/h, típico de horas inventadas): no se usan
            if (elapsed <= 0 || dist / elapsed > 60) return (prof._ts = null);
            return (prof._ts = { start: times[first], end: times[last], elapsed, moving, dist,
                avg: dist / elapsed, avgMoving: moving > 0 ? dist / moving : 0, max: vmax });
        }

        // ---------------------------------------------------------------- frecuencia cardiaca
        // Null si el track no trae pulso en al menos la mitad de los puntos. Rellena huecos, suaviza (≈15 s) y pondera por
        // tiempo (o por distancia si no hay horas) para medias y zonas.
        _hrStats() {
            const prof = this._prof, hr = this.planner.hr;
            if (!prof || !hr || hr.length !== prof.n) return null;
            if (prof._hr !== undefined) return prof._hr;
            const n = prof.n, raw = new Float64Array(n);
            let cnt = 0, mx = -Infinity, mn = Infinity;
            for (let i = 0; i < n; i++) {
                const v = hr[i];
                if (Number.isFinite(v)) { raw[i] = v; cnt++; if (v > mx) mx = v; if (v < mn) mn = v; } else raw[i] = NaN;
            }
            if (cnt < 10 || cnt < n * 0.5) return (prof._hr = null);
            const fill = new Float64Array(n);
            let last = -1;
            for (let i = 0; i < n; i++) {
                if (Number.isNaN(raw[i])) continue;
                if (last === -1) { for (let k = 0; k < i; k++) fill[k] = raw[i]; }
                else if (i - last > 1) { for (let k = last + 1; k < i; k++) fill[k] = raw[last] + (raw[i] - raw[last]) * ((k - last) / (i - last)); }
                fill[i] = raw[i]; last = i;
            }
            for (let k = last + 1; k < n; k++) fill[k] = raw[last];
            const times = this.planner.times, ts = this._timeStats();
            const dtAvg = ts && n > 1 ? ts.elapsed / (n - 1) : 0;
            const half = dtAvg > 0 ? Math.max(1, Math.min(15, Math.round(7.5 / dtAvg))) : 2;
            const pre = new Float64Array(n + 1);
            for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + fill[i];
            const sm = new Float64Array(n);
            let lo = Infinity, hi = -Infinity;
            for (let i = 0; i < n; i++) {
                const a = Math.max(0, i - half), b = Math.min(n - 1, i + half);
                sm[i] = (pre[b + 1] - pre[a]) / (b - a + 1);
                if (sm[i] < lo) lo = sm[i]; if (sm[i] > hi) hi = sm[i];
            }
            const w = new Float64Array(n - 1);
            let wSum = 0;
            const byTime = !!ts;
            for (let i = 0; i < n - 1; i++) {
                if (byTime) {
                    const dt = (times[i + 1] - times[i]) / 1000;
                    w[i] = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 30) : 0;   // las pausas largas no pesan más de 30 s
                } else w[i] = prof.dist[i + 1] - prof.dist[i];
                wSum += w[i];
            }
            if (!(wSum > 0)) return (prof._hr = null);
            let acc = 0;
            for (let i = 0; i < n - 1; i++) acc += w[i] * (sm[i] + sm[i + 1]) / 2;
            return (prof._hr = { raw, fill, sm, w, wSum, byTime, avg: acc / wSum, max: mx, min: mn, lo, hi });
        }

        _hrMaxSetting() {
            let v = HR_DEFAULT_MAX;
            try { const s = parseInt(localStorage.getItem(HR_KEY), 10); if (s >= 100 && s <= 230) v = s; } catch (_) { /* sin almacenamiento */ }
            return v;
        }
        // La FC máxima efectiva nunca es menor que la máxima registrada en el track (no puede haber un 105 % de la máxima).
        _hrMaxEff(hs) { return Math.max(this._hrMaxSetting(), Math.round(hs.max)); }

        _hrZones(hs) {
            const prof = this._prof, M = this._hrMaxEff(hs), z = [0, 0, 0, 0, 0];
            for (let i = 0; i < prof.n - 1; i++) z[hrZoneOf((hs.sm[i] + hs.sm[i + 1]) / 2, M)] += hs.w[i];
            return { max: M, w: z, total: hs.wSum, byTime: hs.byTime, bounds: [0.6, 0.7, 0.8, 0.9].map((f) => Math.round(f * M)) };
        }

        // Pulso medio en cada banda de pendiente (0 si apenas hay datos).
        _hrBands(hs) {
            const prof = this._prof, sw = [0, 0, 0, 0, 0], sv = [0, 0, 0, 0, 0];
            for (let i = 0; i < prof.n - 1; i++) {
                const b = bandOf((prof.slope[i] + prof.slope[i + 1]) / 2);
                sw[b] += hs.w[i]; sv[b] += hs.w[i] * (hs.sm[i] + hs.sm[i + 1]) / 2;
            }
            return sw.map((x, b) => (x > 0 && prof.bandM[b] >= 50 ? sv[b] / x : 0));
        }

        // Media y máximo del pulso medido (sin suavizar) entre los puntos a..b; null si no hay datos.
        _hrRange(a, b) {
            const hs = this._hrStats();
            if (!hs) return null;
            let s = 0, c = 0, mx = -Infinity;
            for (let i = Math.max(0, a); i <= Math.min(this._prof.n - 1, b); i++) {
                const v = hs.raw[i];
                if (Number.isNaN(v)) continue;
                s += v; c++; if (v > mx) mx = v;
            }
            return c ? { avg: s / c, max: mx } : null;
        }

        _hrAt(d) {
            const hs = this._hrStats(), prof = this._prof;
            if (!hs) return null;
            const i = Math.min(prof.n - 2, floorIdx(prof.dist, d));
            const seg = prof.dist[i + 1] - prof.dist[i];
            const t = seg > 0 ? clamp((d - prof.dist[i]) / seg, 0, 1) : 0;
            return hs.sm[i] + (hs.sm[i + 1] - hs.sm[i]) * t;
        }

        // Subidas destacadas como waypoints para exportar (GPX/KML/KMZ): nombre corto y datos en la descripción.
        _climbWaypoints() {
            const prof = this._prof;
            if (!prof || !prof.hasEle) return [];
            const climbs = this._getClimbs(prof), times = this.planner.times, ts = this._timeStats();
            return climbs.map((c, i) => {
                const pt = prof.coords[c.a];
                if (!pt) return null;
                // La primera línea resume todo: OruxMaps solo enseña el principio de la descripción en la lista.
                const lines = [
                    `Km ${comma((c.d0 / 1000).toFixed(1))}-${comma((c.d1 / 1000).toFixed(1))} · ${fmtKm(c.len)} · ${fmtPct(c.avg, true)}`,
                    `Subida ${i + 1} de ${climbs.length}`,
                    `Desnivel +${Math.round(c.gain)} m (de ${Math.round(c.z0)} a ${Math.round(c.z1)} m)`,
                    `Pendiente media ${fmtPct(c.avg, true)} · máxima ${fmtPct(c.max, true)}`
                ];
                if (ts && Number.isFinite(times[c.a]) && Number.isFinite(times[c.b]) && times[c.b] > times[c.a]) {
                    const sec = (times[c.b] - times[c.a]) / 1000;
                    lines.push(`Tiempo ${fmtTime(sec)} · ${comma((c.len / sec * 3.6).toFixed(1))} km/h`);
                }
                const hrr = this._hrRange(c.a, c.b);
                if (hrr) lines.push(`Pulso medio ${Math.round(hrr.avg)} · máximo ${Math.round(hrr.max)} ppm`);
                return { name: `Subida ${i + 1} · +${Math.round(c.gain)} m · ${Math.round(c.avg)} %`, description: lines.join('\n'),
                    lat: pt[1], lon: pt[0], ele: c.z0, type: 'Subida', climb: c, idx: i, total: climbs.length };
            }).filter(Boolean);
        }

        // ---- Reproducción a ritmo real (solo con horas válidas) ----
        // Línea de tiempo "virtual": las horas del track con las paradas largas comprimidas (pausa simbólica).
        _timeline() {
            const prof = this._prof, times = this.planner.times;
            if (!prof || !this._timeStats()) return null;
            if (prof._tl !== undefined) return prof._tl;
            const n = prof.n, T = new Float64Array(n);
            const known = [];
            for (let i = 0; i < n; i++) if (Number.isFinite(times[i])) known.push(i);
            if (known.length < 2) return (prof._tl = null);
            for (let i = 0; i < n; i++) {
                if (Number.isFinite(times[i])) { T[i] = times[i]; continue; }
                let a = -1, b = -1;
                for (let k = 0; k < known.length; k++) { if (known[k] < i) a = known[k]; else { b = known[k]; break; } }
                if (a < 0) T[i] = times[known[0]];
                else if (b < 0) T[i] = times[known[known.length - 1]];
                else T[i] = times[a] + (times[b] - times[a]) * ((i - a) / (b - a));
            }
            for (let i = 1; i < n; i++) if (T[i] < T[i - 1]) T[i] = T[i - 1];
            const tx = this._timeExtras();
            const scale = new Float64Array(n); scale.fill(1);
            if (tx) tx.stops.forEach((st) => {
                const raw = T[st.i1] - T[st.i0];
                if (raw > PLAY_STOP_KEEP_MS) { const k = PLAY_STOP_KEEP_MS / raw; for (let i = st.i0; i < st.i1; i++) scale[i] = k; }
            });
            const vt = new Float64Array(n);
            for (let i = 1; i < n; i++) vt[i] = vt[i - 1] + (T[i] - T[i - 1]) * scale[i - 1];
            const total = vt[n - 1];
            if (!(total > 0)) return (prof._tl = null);
            const baseSec = Math.max(PLAY_MIN_SEC, Math.min(PLAY_MAX_SEC, total / 1000 / PLAY_REAL_X));
            return (prof._tl = { T, vt, total, F: total / baseSec }); // F: ms de pista por segundo de reproducción a 1×
        }

        _vtOfDist(tl, d) {
            const prof = this._prof;
            const i = Math.min(prof.n - 2, floorIdx(prof.dist, d));
            const seg = prof.dist[i + 1] - prof.dist[i];
            const t = seg > 0 ? clamp((d - prof.dist[i]) / seg, 0, 1) : 0;
            return tl.vt[i] + (tl.vt[i + 1] - tl.vt[i]) * t;
        }

        _distOfVt(tl, v) {
            const prof = this._prof, vt = tl.vt;
            let lo = 0, hi = prof.n - 1;
            while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (vt[mid] <= v) lo = mid; else hi = mid; }
            const span = vt[hi] - vt[lo];
            const t = span > 0 ? clamp((v - vt[lo]) / span, 0, 1) : 0;
            return prof.dist[lo] + (prof.dist[hi] - prof.dist[lo]) * t;
        }

        // Hora local del track (HH:MM) en la distancia d, o '' si no hay horas válidas.
        _clockAt(d) {
            const tl = this._timeline();
            if (!tl) return '';
            const prof = this._prof;
            const i = Math.min(prof.n - 2, floorIdx(prof.dist, d));
            const seg = prof.dist[i + 1] - prof.dist[i];
            const t = seg > 0 ? clamp((d - prof.dist[i]) / seg, 0, 1) : 0;
            const dt = new Date(tl.T[i] + (tl.T[i + 1] - tl.T[i]) * t);
            return String(dt.getHours()).padStart(2, '0') + ':' + String(dt.getMinutes()).padStart(2, '0');
        }

        // Parada (de las listadas, ≥ 3 min) que contiene la distancia d.
        _stopAt(d) {
            const tx = this._timeExtras(), prof = this._prof;
            if (!tx) return null;
            const i = Math.min(prof.n - 2, floorIdx(prof.dist, d));
            return tx.stops.find((st) => i >= st.i0 && i <= st.i1) || null;
        }

        // Con horas reales en el GPX: velocidad/tiempo en movimiento por banda de pendiente y lista de paradas.
        _timeExtras() {
            const prof = this._prof, times = this.planner.times;
            if (!prof || !prof.hasEle || !this._timeStats()) return null;
            if (prof._tx !== undefined) return prof._tx;
            const n = prof.n;
            const bandT = [0, 0, 0, 0, 0], bandD = [0, 0, 0, 0, 0];
            const stops = [];
            let t0 = NaN;
            for (let i = 0; i < n; i++) if (Number.isFinite(times[i])) { t0 = times[i]; break; }
            let cur = null, prevEnd = t0;
            const short = { n: 0, dur: 0 };
            const close = (iEnd) => {
                if (cur && cur.dur < STOP_MIN_S) { short.n++; short.dur += cur.dur; }
                if (cur && cur.dur >= STOP_MIN_S) {
                    stops.push({ dist: prof.dist[cur.i], ele: prof.ele[cur.i], dur: cur.dur, lng: prof.coords[cur.i][0], lat: prof.coords[cur.i][1], i0: cur.i, i1: iEnd,
                        sinceStart: (cur.t - t0) / 1000, sinceLast: (cur.t - prevEnd) / 1000 });
                    prevEnd = cur.t + cur.dur * 1000;
                }
                cur = null;
            };
            for (let i = 0; i < n - 1; i++) {
                if (!Number.isFinite(times[i]) || !Number.isFinite(times[i + 1])) continue;
                const dt = (times[i + 1] - times[i]) / 1000, len = prof.dist[i + 1] - prof.dist[i];
                if (!(dt > 0)) continue;
                if (len / dt >= MOVING_MIN_MS) {
                    close(i);
                    const b = bandOf((prof.slope[i] + prof.slope[i + 1]) / 2);
                    bandT[b] += dt; bandD[b] += len;
                } else if (cur) cur.dur += dt;
                else cur = { i, t: times[i], dur: dt };
            }
            close(n - 1);
            return (prof._tx = { bandT, bandD, stops, short, stopSum: stops.reduce((a, x) => a + x.dur, 0) });
        }

        // ---------------------------------------------------------------- ritmo (min/km) o velocidad (km/h)
        // Automático según la velocidad media en movimiento: a pie (<8 km/h) ritmo; en bici (≥12 km/h) velocidad;
        // entre medias (correr, bici lenta) se muestran ambos. El usuario puede forzar uno con los botones.
        _activityKind() {
            const a = String((this.planner && this.planner.activity) || '').toLowerCase();
            if (!a) return null;
            if (/bici|cicl|bike|cycl|mtb|btt|coche|moto|car\b|drive|kayak|canoa|vela|barco|esqu[ií]|ski|patin|skate/.test(a)) return 'speed';
            if (/senderis|pie|camin|corr|run|trail|trek|hik|walk|excursi|monta[ñn]ismo|alpinis|paseo/.test(a)) return 'pace';
            return null;
        }

        _unitMode(ts) {
            if (this._unitPref === 'pace' || this._unitPref === 'speed') return this._unitPref;
            const kind = this._activityKind();
            if (kind) return kind;
            const v = ts ? ts.avgMoving * 3.6 : 0;
            return v < 8 ? 'pace' : v >= 12 ? 'speed' : 'both';
        }

        _speedFmt(ts) {
            const mode = this._unitMode(ts);
            return (v) => {
                const sp = comma((v * 3.6).toFixed(1)) + ' km/h';
                if (!(v > 0)) return mode === 'pace' ? '—' : sp;
                const pc = fmtPace(v);
                return mode === 'pace' ? pc : mode === 'both' ? pc + ' · ' + sp : sp;
            };
        }

        // ---------------------------------------------------------------- pestaña 2: desglose
        _summaryData() {
            if (!this._paceInit) { // ritmo inicial del tiempo estimado = el de la actividad del GPX, si se reconoce
                this._paceInit = true;
                const dd = DIFF_PACE[diffKeyFrom(this.planner && this.planner.activity)];
                if (dd) this._paceKmh = dd.kmh;
            }
            const p = this.planner, prof = this._prof, r = this._activeRoute();
            const segs = p.segments || [];
            const isOriginal = segs.length > 0 && segs.some((s) => s && s.profile === 'original-track');

            const gain = r && Number.isFinite(r.ascent) ? r.ascent : prof.gain;
            const loss = r && Number.isFinite(r.descent) ? r.descent : prof.loss;
            const e = prof.hasEle;

            const pace = PACES.find((x) => x.kmh === this._paceKmh) || PACES[0];
            const climbSec = e ? (gain / pace.climb) * 3600 : 0;
            const ts = isOriginal ? this._timeStats() : null; // con horas en el GPX: tiempos reales, sin estimar
            const kmh = this._speedFmt(ts);
            const hs = this._hrStats();
            let time;
            if (ts) time = fmtTime(ts.elapsed);
            else if (isOriginal) time = fmtTime(prof.total / (pace.kmh * 1000 / 3600) + climbSec);
            else time = (r && r.timeStr) || '—';
            const cards = [
                ['Distancia', fmtKm(prof.total)],
                ...(ts ? [
                    ['Tiempo total', time],
                    ['Tiempo en movimiento', fmtTime(ts.moving)],
                    ['Velocidad media', kmh(ts.avg)],
                    ['Velocidad en movimiento', kmh(ts.avgMoving)],
                    ['Velocidad máxima', kmh(ts.max)]
                ] : [['Tiempo estimado', time]]),
                ...(hs ? [['FC media', Math.round(hs.avg) + ' ppm'], ['FC máxima', Math.round(hs.max) + ' ppm'], ['FC mínima', Math.round(hs.min) + ' ppm']] : []),
                ['Desnivel +', e ? '+' + fmtM(gain) : '—'],
                ['Desnivel −', e ? '−' + fmtM(loss) : '—'],
                ['Desnivel + por km', e && prof.total > 0 ? Math.round(gain / (prof.total / 1000)) + ' m/km' : '—'],
                ['Desnivel − por km', e && prof.total > 0 ? Math.round(loss / (prof.total / 1000)) + ' m/km' : '—'],
                ['Cota máxima', e ? fmtM(prof.max) : '—'],
                ['Cota mínima', e ? fmtM(prof.min) : '—'],
                ['Pendiente media subida', e ? fmtPct(prof.avgUp, true) : '—'],
                ['Pendiente máx. subida', e ? fmtPct(prof.maxUp, true) : '—'],
                ['Pendiente media bajada', e ? fmtPct(prof.avgDown, false) : '—'],
                ['Pendiente máx. bajada', e ? fmtPct(prof.maxDown, false) : '—']
            ];
            return { p, prof, r, isOriginal, gain, loss, e, pace, climbSec, time, cards, ts };
        }

        // Tarjeta "Dificultad estimada" con pestañas (Senderismo | Trail | Bici). Con actividad reconocida arranca en ella y compara el tiempo estimado
        // con el real en movimiento; sin horas en el GPX, la pestaña elige el ritmo del tiempo estimado (en Bici, MTB o Carretera); con otra actividad (coche, kayak…) no se muestra.
        _diffState(prof, gain, loss, isOriginal, ts) {
            const act = String((this.planner && this.planner.activity) || '').trim();
            const actKey = diffKeyFrom(act);
            if (act && !actKey) return null;
            const estimating = !!isOriginal && !ts;
            let active = diffTab(actKey), bikeKey = actKey === 'road' || actKey === 'mtb' ? actKey : null;
            if (!active && ts) { const v = ts.avgMoving * 3.6; active = v < 6 ? 'hike' : v < 11 ? 'trail' : 'bike'; bikeKey = v < 18 ? 'mtb' : 'road'; }
            if (estimating) bikeKey = this._paceKmh === 22 ? 'road' : 'mtb';
            this._diffEstimating = estimating; this._diffActive = active;
            const pick = this._diffPick;
            const sel = estimating ? (diffTabFromKmh(this._paceKmh) || 'hike') : ((pick && pick.active === active && pick.key) || active || 'hike');
            const res = diffAssess(prof, gain, loss, bikeKey || 'mtb');
            const a = res.find((r) => r.key === sel) || res[0];
            const real = ts && actKey && sel === diffTab(actKey) ? { sec: ts.moving, hours: a.hours } : null;
            return { res, sel, bikeKey: bikeKey || 'mtb', estimating, real };
        }

        _difficultyHtml(prof, gain, loss, isOriginal, ts, pace, climbSec) {
            const st = this._diffState(prof, gain, loss, isOriginal, ts);
            if (!st) return '';
            let h = diffCardHtml('ox', st.res, st.sel, { fmt: fmtTime, esc, real: st.real, bikeKey: st.bikeKey, estimating: st.estimating });
            if (st.estimating) h += `<div class="ox-note">El tiempo estimado de arriba usa el ritmo de ${esc(pace.label)} · ${pace.kmh} km/h${climbSec > 0 ? `; incluye ${fmtTime(climbSec)} por el desnivel (+1 h cada ${pace.climb} m de subida${pace.climb === 600 ? ', regla de Naismith' : ''})` : ''}. Estimación orientativa.</div>`;
            return h;
        }

        // Datos para la insignia del PDF: pestaña seleccionada en pantalla (y comparación con el tiempo real, si la hay).
        _diffForPdf(sd) {
            if (!sd.prof.total) return null;
            const st = this._diffState(sd.prof, sd.gain, sd.loss, sd.isOriginal, sd.ts);
            if (!st) return null;
            const a = st.res.find((r) => r.key === st.sel) || st.res[0];
            return { a, realSec: st.real ? st.real.sec : 0 };
        }

        _diffSelect(key) {
            if (this._diffEstimating) {
                const map = { hike: 4, trail: 8, mtb: 14, road: 22 };
                if (key === 'bike') this._paceKmh = this._paceKmh === 22 ? 22 : 14; else if (map[key]) this._paceKmh = map[key];
            } else if (DIFF_TABS.some((t) => t.key === key)) this._diffPick = { active: this._diffActive, key };
        }

        _renderSummaryTab(body) {
            const { p, prof, isOriginal, e, pace, climbSec, cards, ts, gain, loss } = this._summaryData();

            let html = `<div class="ox-cards">${cards.map(([l, v]) =>
                `<div class="ox-card"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>`;
            html += this._qualityHtml();

            if (ts) {
                const validDate = new Date(ts.start).getFullYear() >= 2005 && ts.start <= Date.now() + 864e5; // fechas absurdas (reloj sin ajustar: 2000…) no se muestran
                const when = validDate ? new Date(ts.start).toLocaleString('es-ES', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
                const um = this._unitPref;
                html += `<div class="ox-chips">${[['auto', 'Auto'], ['pace', 'min/km'], ['speed', 'km/h']].map(([k, l]) =>
                    `<button type="button" class="ox-chip${um === k ? ' active' : ''}" data-unit="${k}">${l}</button>`).join('')}</div>`;
                html += `<div class="ox-note">Tiempos y velocidades medidos con las horas del GPX${when ? ` (inicio: ${when})` : ''}. En movimiento se descartan las paradas (por debajo de 1 km/h aprox.).</div>`;
            }

            html += this._difficultyHtml(prof, gain, loss, isOriginal, ts, pace, climbSec);

            const hsum = this._hrStats();
            if (hsum) {
                const z = this._hrZones(hsum), names = PDF_I18N.es.hrZones, setMax = this._hrMaxSetting();
                html += `<div class="ox-h">Frecuencia cardiaca por zonas</div>
<div class="ox-hrmax"><label>FC máxima <input type="number" id="ox-hrmax" inputmode="numeric" min="100" max="230" step="1" value="${setMax}"> ppm</label>${z.max > setMax ? `<small>Se usan ${z.max} ppm (la máxima registrada)</small>` : ''}</div>`
                    + names.map((nm, i) => {
                        const pct = z.total > 0 ? (z.w[i] / z.total) * 100 : 0;
                        const lo = i === 0 ? 0 : z.bounds[i - 1], hi = i === 4 ? 0 : z.bounds[i];
                        const rng = i === 0 ? `< ${hi} ppm` : i === 4 ? `> ${lo} ppm` : `${lo}–${hi} ppm`;
                        const amount = z.w[i] < (z.byTime ? 30 : 50) ? '—' : (z.byTime ? fmtTime(z.w[i]) : fmtKm(z.w[i]));
                        return `<div class="ox-band"><div><span style="color:${HR_ZONE_COLORS[i]};font-weight:bold">${nm}</span><small>${rng}</small></div>
<div class="ox-bar"><div style="width:${pct.toFixed(1)}%;background:${HR_ZONE_COLORS[i]}"></div></div>
<div class="r">${amount} · ${Math.round(pct)} %</div></div>`;
                    }).join('')
                    + `<div class="ox-note">Zonas según el % de la FC máxima: Z1 por debajo del 60 %, Z2 60–70 %, Z3 70–80 %, Z4 80–90 %, Z5 más del 90 %.</div>`;
            }

            const mixed = this._profileBreakdown();
            if (mixed) {
                const tot = mixed.reduce((a, x) => a + x.len, 0) || 1;
                html += `<div class="ox-h">Reparto por perfil</div>` + mixed.map((x) =>
                    `<div class="ox-band ox-prof"><div><span style="color:${esc(x.color)};font-weight:bold">${esc(p.getProfileLabel(x.key))}</span></div>
<div class="ox-bar"><div style="width:${((x.len / tot) * 100).toFixed(1)}%;background:${esc(x.color)}"></div></div>
<div class="r">${fmtKm(x.len)}${x.time > 0 ? ' · ' + fmtTime(x.time) : ''}</div></div>`).join('');
            }

            if (e) {
                const tx = this._timeExtras();
                const hb = hsum ? this._hrBands(hsum) : null;
                html += `<div class="ox-h">Reparto de pendientes</div>` + BANDS.map((b, i) => {
                    const pct = prof.total > 0 ? (prof.bandM[i] / prof.total) * 100 : 0;
                    const parts = [];
                    if (tx && tx.bandT[i] > 0) parts.push(`${comma((tx.bandD[i] / tx.bandT[i] * 3.6).toFixed(1))} km/h · ${fmtTime(tx.bandT[i])}`);
                    if (hb && hb[i] > 0) parts.push(`${ico('heart')} ${Math.round(hb[i])} ppm`);
                    const sp = parts.map((x) => `<small>${x}</small>`).join('');
                    return `<div class="ox-band"><div><span style="color:${b.color};font-weight:bold">${b.name}</span><small>${b.range}</small></div>
<div class="ox-bar"><div style="width:${pct.toFixed(1)}%;background:${b.color}"></div></div>
<div class="r">${fmtKm(prof.bandM[i])} · ${Math.round(pct)} %${sp}</div></div>`;
                }).join('');
                if (tx) {
                    html += `<div class="ox-h">Paradas${tx.stops.length ? ` (${tx.stops.length} · ${fmtTime(tx.stopSum)})` : ''}</div>`;
                    if (!tx.stops.length) html += `<div class="ox-note">No se detectan paradas de 3 min o más.</div>`;
                    else html += tx.stops.map((x, k) => `<div class="ox-seg" style="cursor:default"><span class="badge" style="background:${x.dur >= 600 ? ACCENT : '#555'}">${k + 1}</span>
<div class="m"><b>km ${comma((x.dist / 1000).toFixed(1))} · ${fmtTime(x.dur)}</b><small>a ${fmtTime(x.sinceStart)} de la salida · ${fmtTime(x.sinceLast)} desde la anterior</small></div>
<div class="n"><span>${Math.round(x.ele)} m</span></div></div>`).join('')
                        + `<div class="ox-note">Paradas de 3 min o más; en rojo, las de más de 10 min.${tx.short.n ? ` Además, ${tx.short.n} ${tx.short.n === 1 ? 'parada corta' : 'paradas cortas'} (${fmtTime(tx.short.dur)} en total).` : ''}</div>`;
                }
            } else {
                html += this._noEleMessage();
            }

            body.innerHTML = html;
            this._bindQuality(body);

            const hrIn = body.querySelector('#ox-hrmax');
            if (hrIn) hrIn.addEventListener('change', () => {
                const v = parseInt(hrIn.value, 10);
                if (!(v >= 100 && v <= 230)) { hrIn.value = this._hrMaxSetting(); return; }
                try { localStorage.setItem(HR_KEY, String(v)); } catch (_) { /* sin almacenamiento */ }
                this._hrFC = null;
                if (this._colorMode === 'hr') this.refreshSlopeLayer();
                const st = body.scrollTop;
                this._render();
                this._body.scrollTop = st;
            });
            body.querySelectorAll('.ox-chip').forEach((c) => c.addEventListener('click', () => {
                if (c.dataset.unit) this._unitPref = c.dataset.unit; else if (c.dataset.dk) this._diffSelect(c.dataset.dk);
                const st = body.scrollTop;
                this._render();
                this._body.scrollTop = st;
            }));
        }

        // ---------------------------------------------------------------- pestaña 3a: comparativa de alternativas
        _renderCompareTab(body) {
            const p = this.planner, routes = p.routesList, act = p.currentRouteIndex;
            const profs = routes.map((r) => this._getProfile(r.coordinates));
            const hasEle = profs.every((x) => x.hasEle);
            const altColor = (i) => (i === act ? ACCENT : ALT_COLORS[(i - 1) % ALT_COLORS.length] || '#ff9800');

            let html = '';
            if (hasEle) html += `<div id="ox-cmp-host" style="height:150px;position:relative;margin-bottom:8px"><svg id="ox-cmp" xmlns="http://www.w3.org/2000/svg" style="position:absolute;inset:0;width:100%;height:100%"></svg></div>`;
            else html += this._noEleMessage();

            const A = routes[act], Ap = profs[act];
            const num = (r, k, pr) => (Number.isFinite(r[k]) ? r[k] : Math.round(k === 'ascent' ? pr.gain : pr.loss));
            html += routes.map((r, i) => {
                const pr = profs[i], isAct = i === act;
                const asc = num(r, 'ascent', pr), dsc = num(r, 'descent', pr);
                const dKm = Math.round((pr.total - Ap.total) / 10) / 100;
                const dAsc = asc - num(A, 'ascent', Ap), dDsc = dsc - num(A, 'descent', Ap);
                const dT = timeToMin(r.timeStr) - timeToMin(A.timeStr);
                const d = (v, txt) => (isAct ? '' : deltaSpan(txt, v === 0 ? 0 : v > 0 ? 1 : -1));
                return `<div class="ox-routecard${isAct ? ' active' : ''}">
<div class="hd"><span><i style="background:${altColor(i)}"></i>Ruta ${i + 1}${i === 0 ? ' (principal)' : ''}</span>
${isAct ? '<span class="tag">● Activa</span>' : `<button type="button" data-activate="${i}">Activar</button>`}</div>
<div class="ox-grid4">
<div><div class="l">Distancia</div>${fmtKm(pr.total)}${d(dKm, (dKm > 0 ? '+' : dKm < 0 ? '−' : '±') + comma(Math.abs(dKm).toFixed(2)) + ' km')}</div>
<div><div class="l">Desnivel +</div>${asc} m${d(dAsc, (dAsc > 0 ? '+' : dAsc < 0 ? '−' : '±') + Math.abs(dAsc) + ' m')}</div>
<div><div class="l">Desnivel −</div>${dsc} m${d(dDsc, (dDsc > 0 ? '+' : dDsc < 0 ? '−' : '±') + Math.abs(dDsc) + ' m')}</div>
<div><div class="l">Tiempo</div>${esc(r.timeStr || '—')}${d(dT, fmtMinDelta(dT))}</div>
</div></div>`;
            }).join('');
            html += `<div class="ox-note">Las diferencias se calculan respecto a la ruta activa. Al activar otra variante se actualiza el mapa.</div>`;
            body.innerHTML = html;

            if (hasEle) this._drawCompareChart(profs, act, altColor);
            body.querySelectorAll('[data-activate]').forEach((b) => b.addEventListener('click', () => {
                p.activateRouteVariant(parseInt(b.dataset.activate, 10));
                this._playDist = 0;
                this._refreshData();
                this._removeHighlight();
                this._render();
            }));
        }

        _drawCompareChart(profs, act, altColor) {
            const host = document.getElementById('ox-cmp-host'), svg = document.getElementById('ox-cmp');
            if (!host || !svg) return;
            const W = Math.max(200, host.clientWidth), H = 150;
            let yMin = Infinity, yMax = -Infinity, total = 0;
            profs.forEach((pr) => { yMin = Math.min(yMin, pr.min); yMax = Math.max(yMax, pr.max); total = Math.max(total, pr.total); });
            const g = this._makeGeo(W, H, yMin, yMax, total, 8);
            svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
            const path = (pr, i) => {
                const s = this._samples(pr);
                const d = 'M' + s.map((k) => `${g.xOf(pr.dist[k]).toFixed(1)},${g.yOf(pr.ele[k]).toFixed(1)}`).join(' L');
                return i === act
                    ? `<path d="${d}" fill="none" stroke="${ACCENT}" stroke-width="2.8" stroke-linejoin="round"/>`
                    : `<path d="${d}" fill="none" stroke="${altColor(i)}" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="round" opacity=".9"/>`;
            };
            svg.innerHTML = this._gridSvg(g, total)
                + profs.map((pr, i) => (i === act ? '' : path(pr, i))).join('') + path(profs[act], act);
        }

        // ---------------------------------------------------------------- pestaña 3: subidas / bajadas / parciales por km
        // Un track de Orux no trae segmentos: se usan las subidas y bajadas destacadas del propio perfil (umbral adaptado
        // al desnivel del track) y los parciales por distancia. Al pulsar una fila se resalta en el mapa y se encuadra.
        _kmStepAuto(total) { return total < 3000 ? 500 : total <= 40000 ? 1000 : total <= 100000 ? 5000 : 10000; }

        _kmSplits(prof, step) {
            const { dist, ele, n } = prof, times = this.planner.times, out = [];
            const idxAt = (d) => { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (dist[m] < d) lo = m + 1; else hi = m; } return lo; };
            for (let d0 = 0; d0 < prof.total - 1; d0 += step) {
                const d1 = Math.min(d0 + step, prof.total);
                const a = idxAt(d0), b = idxAt(d1);
                if (b <= a) continue;
                const len = dist[b] - dist[a];
                const gl = prof.hasEle ? this._gainLoss(ele, a, b, 2) : { up: 0, down: 0 };
                const sec = Number.isFinite(times[a]) && Number.isFinite(times[b]) && times[b] > times[a] ? (times[b] - times[a]) / 1000 : 0;
                out.push({ a, b, d0: dist[a], d1: dist[b], len, up: gl.up, down: gl.down, avg: prof.hasEle && len > 0 ? ((ele[b] - ele[a]) / len) * 100 : 0, sec,
                    partial: d1 - d0 < step * 0.98 });
            }
            return out;
        }

        _renderSegmentsTab(body) {
            const prof = this._prof;
            const ts = this._timeStats();
            const mode = (this._segMode === 'km' || prof.hasEle) ? this._segMode : 'km';
            const times = this.planner.times;
            const fmtSp = this._speedFmt(ts);
            const tabs = [['climbs', 'Subidas'], ['descents', 'Bajadas'], ['km', 'Parciales km']];
            let html = `<div class="ox-chips">${tabs.map(([k, l]) => `<button type="button" class="ox-chip${mode === k ? ' active' : ''}" data-seg="${k}">${l}</button>`).join('')}</div>`;
            let items = [];
            const hs = this._hrStats();
            const hrOf = (c) => { const r = hs ? this._hrRange(c.a, c.b) : null; return r ? `<small>${ico('heart')} ${Math.round(r.avg)} ppm · máx ${Math.round(r.max)}</small>` : ''; };
            const durOf = (c) => (ts && Number.isFinite(times[c.a]) && Number.isFinite(times[c.b]) && times[c.b] > times[c.a]
                ? ico('time') + ' ' + fmtTime((times[c.b] - times[c.a]) / 1000) : '');

            if (mode === 'km') {
                const auto = this._kmStepAuto(prof.total);
                const step = this._kmStep || auto;
                const steps = [500, 1000, 5000, 10000].filter((x) => x < prof.total * 1.001 || x === auto);
                html += `<div class="ox-chips">${steps.map((x) => `<button type="button" class="ox-chip${x === step ? ' active' : ''}" data-step="${x}">${x < 1000 ? x + ' m' : (x / 1000) + ' km'}</button>`).join('')}</div>`;
                items = this._kmSplits(prof, step);
                const rows = items.map((c, i) => {
                    const sp = c.sec ? `<small>${ico('time')} ${fmtTime(c.sec)} · ${fmtSp(c.len / c.sec)}</small>` : '';
                    const col = prof.hasEle ? BANDS[bandOf(c.avg)].color : '#555';
                    return `<div class="ox-seg" data-item="${i}"><span class="badge" style="background:${col}">${i + 1}</span>
<div class="m"><b>km ${comma((c.d0 / 1000).toFixed(1))} → ${comma((c.d1 / 1000).toFixed(1))}</b><small>${fmtKm(c.len)}${prof.hasEle ? ' · media ' + fmtPct(c.avg, true) : ''}${c.partial ? ' (último tramo)' : ''}</small>${sp}${hrOf(c)}</div>
<div class="n">${prof.hasEle ? `<span style="color:#81c784">+${Math.round(c.up)} m</span><small style="color:#e57373">−${Math.round(c.down)} m</small>` : ''}</div></div>`;
                }).join('');
                html += rows + `<div class="ox-note">Parciales cada ${step < 1000 ? step + ' m' : (step / 1000) + ' km'}${ts ? ' con las horas del GPX' : ''}. Pulsa uno para verlo en el mapa.</div>`;
            } else {
                if (!prof.hasEle) { body.innerHTML = this._noEleMessage(); return; }
                const down = mode === 'descents';
                items = down ? this._getDescents(prof) : this._getClimbs(prof);
                const P = this._runParams(down ? prof.loss : prof.gain);
                if (!items.length) {
                    html += `<div class="ox-note" style="margin:18px 4px;font-size:.82rem;color:#bbb">Este track no tiene ${down ? 'bajadas' : 'subidas'} destacadas `
                        + `(se buscan de al menos ${Math.round(P.minGain)} m de desnivel y ${comma(P.minAvg.toFixed(1))} % de pendiente media, ajustado al desnivel del track).</div>`;
                } else {
                    const sum = items.reduce((t, c) => t + c.gain, 0), tot = down ? prof.loss : prof.gain;
                    const share = tot > 0 ? Math.min(100, Math.round((sum / tot) * 100)) : 0;
                    const sgn = down ? '−' : '+';
                    html += `<div class="ox-legend" style="padding-top:0">${BANDS.map((b) => `<span><i style="background:${b.color}"></i>${b.short}</span>`).join('')}</div>`
                        + `<div class="ox-note" style="margin:0 0 8px">${items.length} ${down ? (items.length === 1 ? 'bajada destacada' : 'bajadas destacadas') : (items.length === 1 ? 'subida destacada' : 'subidas destacadas')}: `
                        + `<b style="color:#fff">${sgn}${fmtM(sum)}</b>${share ? ` (${share} % del desnivel ${down ? 'negativo' : 'positivo'})` : ''}.</div>`
                        + items.map((c, i) => `<div class="ox-seg" data-item="${i}">
<span class="badge" style="background:${BANDS[bandOf(down ? -c.avg : c.avg)].color}">${i + 1}</span>
<div class="m"><b>km ${comma((c.d0 / 1000).toFixed(1))} → ${comma((c.d1 / 1000).toFixed(1))}</b><small>${fmtKm(c.len)} · media ${down ? '−' : ''}${fmtPct(c.avg, true).replace(/^\+/, '')} · máx ${down ? '−' : ''}${fmtPct(c.max, true).replace(/^\+/, '')}</small>${durOf(c) ? `<small>${durOf(c)}${ts && durOf(c) ? ' · ' + fmtSp(c.len / ((times[c.b] - times[c.a]) / 1000)) : ''}</small>` : ''}${hrOf(c)}</div>
<div class="n"><span style="color:${down ? '#e57373' : '#81c784'}">${sgn}${Math.round(c.gain)} m</span><small>${Math.round(c.z0)} → ${Math.round(c.z1)} m</small></div></div>`).join('')
                        + `<div class="ox-note">Pulsa una fila para verla en el mapa; púlsala de nuevo para quitar el resalte. El color indica la pendiente media.</div>`;
                }
            }
            body.innerHTML = html;

            body.querySelectorAll('[data-seg]').forEach((el) => el.addEventListener('click', () => {
                this._segMode = el.dataset.seg; this._selectedClimb = null; this._removeHighlight(); this.fitRoute();
                this._renderSegmentsTab(body);
            }));
            body.querySelectorAll('[data-step]').forEach((el) => el.addEventListener('click', () => {
                this._kmStep = parseInt(el.dataset.step, 10); this._selectedClimb = null; this._removeHighlight(); this.fitRoute();
                this._renderSegmentsTab(body);
            }));
            body.querySelectorAll('[data-item]').forEach((el) => el.addEventListener('click', () => {
                const i = parseInt(el.dataset.item, 10), c = items[i];
                if (this._selectedClimb === i) {
                    this._selectedClimb = null; this._removeHighlight(); this.fitRoute();
                } else {
                    const slice = prof.coords.slice(c.a, c.b + 1);
                    if (slice.length < 2) return;
                    this._selectedClimb = i;
                    this._setHighlight(slice);
                    this._fitCoords(slice);
                }
                body.querySelectorAll('[data-item]').forEach((x) => x.classList.toggle('active', parseInt(x.dataset.item, 10) === this._selectedClimb));
            }));
        }

        // ================================================================ PDF
        _resolvePdfLang() {
            let saved = 'auto';
            try {
                const v = localStorage.getItem('otromundo_orux_pdf_lang');
                if (v && (v === 'auto' || PDF_I18N[v])) saved = v;
            } catch (_) {}
            return detectPdfLang(saved);
        }

        async exportPdf() {
            if (!this.isOpen || this._pdfBusy) return;
            this._pdfBusy = true;
            this._closePdfBar();
            this._setPdfBtn();
            try {
                const jsPDF = await this._loadJsPdf();
                await this._loadPdfLogo();
                const mapImg = await this._captureFramed();
                const lang = this._resolvePdfLang();
                const L = PDF_I18N[lang] || PDF_I18N.es;
                const doc = this._buildPdf(jsPDF, mapImg, lang, this._pdfShortPref());
                const d = new Date(), z = (n) => String(n).padStart(2, '0');
                const name = `${L.pdfPrefix}-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}.pdf`;
                this._showPdfBar('PDF listo' + (mapImg ? '' : ' (sin foto del mapa: croquis de la ruta)'), doc.output('blob'), name, jsPDF, mapImg);
            } catch (e) {
                console.error('RouteStats PDF:', e);
                this._showPdfBar('No se pudo crear el PDF: ' + ((e && e.message) || e));
            } finally {
                this._pdfBusy = false;
                this._setPdfBtn();
            }
        }

        async buildPdfBlob(langOverride) {
            if (this._pdfBusy) throw new Error('ya se está generando un PDF');
            const map = window.map;
            const wasOpen = this.isOpen;
            this._pdfBusy = true;
            try {
                if (!wasOpen) {
                    this.open();
                    if (!this.isOpen) throw new Error('calcula la ruta primero');
                    const once = (ev, ms) => new Promise((res) => {
                        if (!map || typeof map.once !== 'function') return res();
                        const to = setTimeout(res, ms);
                        map.once(ev, () => { clearTimeout(to); res(); });
                    });
                    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 60)));
                    await once('moveend', 2500);
                    await once('idle', 5000);
                }
                const jsPDF = await this._loadJsPdf();
                await this._loadPdfLogo();
                const mapImg = await this._captureFramed();
                const lang = langOverride ? detectPdfLang(langOverride) : this._resolvePdfLang();
                const doc = this._buildPdf(jsPDF, mapImg, lang);
                return { blob: doc.output('blob'), hasMapImage: !!mapImg };
            } finally {
                this._pdfBusy = false;
                if (!wasOpen && this.isOpen) this.close();
                this._setPdfBtn();
            }
        }

        _setPdfBtn() {
            const b = document.getElementById('ox-btn-pdf');
            if (!b) return;
            b.disabled = !!this._pdfBusy;
            b.textContent = this._pdfBusy ? '…' : 'PDF';
        }

        // Logo de la cabecera del PDF (ui-icons/otromundorojo.png). Si no carga, la cabecera usa el título de texto.
        _loadPdfLogo() {
            if (this._pdfLogo !== undefined) return Promise.resolve(this._pdfLogo);
            return new Promise((resolve) => {
                const done = (v) => { this._pdfLogo = v; resolve(v); };
                try {
                    const img = new Image();
                    const to = setTimeout(() => done(null), 4000);
                    img.onload = () => {
                        clearTimeout(to);
                        try {
                            const c = document.createElement('canvas');
                            c.width = img.naturalWidth; c.height = img.naturalHeight;
                            c.getContext('2d').drawImage(img, 0, 0);
                            done(c.width && c.height ? { data: c.toDataURL('image/png'), w: c.width, h: c.height } : null);
                        } catch (_) { done(null); }
                    };
                    img.onerror = () => { clearTimeout(to); done(null); };
                    img.src = PDF_LOGO_URL;
                } catch (_) { done(null); }
            });
        }

        _loadJsPdf() {
            if (window.jspdf && window.jspdf.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
            return new Promise((resolve, reject) => {
                const sc = document.createElement('script');
                sc.src = JSPDF_URL;
                sc.onload = () => (window.jspdf && window.jspdf.jsPDF ? resolve(window.jspdf.jsPDF) : reject(new Error('jsPDF no se inicializó')));
                sc.onerror = () => reject(new Error('no se pudo cargar jsPDF (¿sin conexión?)'));
                document.head.appendChild(sc);
            });
        }

        _showPdfBar(msg, blob, name, jsPDF, mapImg) {
            this._closePdfBar();
            const bar = document.createElement('div');
            bar.id = 'ox-pdf-bar';
            bar.className = 'ox-pdf-bar';
            bar.style.bottom = ((this._panel && !this._side() ? this._panel.offsetHeight : 0) + 10) + 'px';
            bar.innerHTML = `<span class="msg">${esc(msg)}</span>`;
            const addBtn = (label, fn) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.textContent = label;
                b.addEventListener('click', fn);
                bar.appendChild(b);
            };
            if (blob) {
                let curBlob = blob;
                let url = URL.createObjectURL(curBlob);
                this._pdfUrl = url;
                let base = String(name || 'OtroMundo-analisis.pdf').replace(/\.pdf$/i, '');
                const tn = this.planner && this.planner.trackName ? String(this.planner.trackName).trim() : '';
                if (tn) {
                    const slug = tn.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/^[\s.\-]+|[\s.\-]+$/g, '').slice(0, 80);
                    if (slug) base = slug;
                }
                const nm = document.createElement('label');
                nm.className = 'nm';
                nm.innerHTML = '<input type="text" id="ox-pdf-name" maxlength="80" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Nombre del archivo"><span>.pdf</span>';
                nm.firstChild.value = base;
                bar.appendChild(nm);
                const getName = () => {
                    let n = String(nm.firstChild.value || '').replace(/\.pdf$/i, '')
                        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/^[\s.\-]+|[\s.\-]+$/g, '');
                    if (!n) n = base;
                    nm.firstChild.value = n;
                    return n + '.pdf';
                };
                const mkFile = (n, type = 'application/pdf', data = curBlob) => { try { return new File([data], n, { type }); } catch (_) { return null; } };
                const msgEl = bar.querySelector('.msg');
                const baseMsg = msgEl.textContent;

                // Selector opcional de idioma del PDF (Auto detecta traducción del navegador / idioma del sistema)
                const langSel = document.createElement('select');
                langSel.id = 'ox-pdf-lang';
                langSel.setAttribute('aria-label', 'Idioma del PDF');
                Object.keys(PDF_LANG_NAMES).forEach((code) => {
                    const o = document.createElement('option');
                    o.value = code;
                    o.textContent = code === 'auto' ? `Auto (${detectPdfLang('auto').toUpperCase()})` : PDF_LANG_NAMES[code];
                    langSel.appendChild(o);
                });
                try {
                    const savedLang = localStorage.getItem('otromundo_orux_pdf_lang');
                    if (savedLang && PDF_LANG_NAMES[savedLang]) langSel.value = savedLang;
                } catch (_) {}
                const langRow = document.createElement('label');
                langRow.className = 'ex';
                langRow.append('Idioma PDF', langSel);
                bar.appendChild(langRow);

                const verSel = document.createElement('select');
                verSel.id = 'ox-pdf-ver';
                verSel.setAttribute('aria-label', 'Contenido del PDF');
                [['full', 'Completo'], ['short', 'Corto (perfil y subidas)']].forEach(([v, l]) => {
                    const o = document.createElement('option'); o.value = v; o.textContent = l; verSel.appendChild(o);
                });
                verSel.value = this._pdfShortPref() ? 'short' : 'full';
                const verRow = document.createElement('label');
                verRow.className = 'ex';
                verRow.append('Contenido', verSel);
                bar.appendChild(verRow);

                const EX = window.RouteExporter;
                const TRACK_MIME = { gpx: 'application/gpx+xml', kml: 'application/vnd.google-earth.kml+xml', kmz: 'application/vnd.google-earth.kmz' };
                let extra = null;
                const canTrack = !!(this.planner && (this.planner.sourceGpx || (EX && typeof EX.buildGpx === 'function')));
                const canKmz = !!(EX && typeof EX.ensureJSZip === 'function');
                const sel = document.createElement('select');
                sel.id = 'ox-pdf-extra';
                sel.setAttribute('aria-label', 'Adjuntar la ruta');
                [['', 'Solo el PDF'], ['gpx', 'PDF + GPX (con subidas)'], ['kmz', (this.planner.hr || this.planner.cad || this.planner.pow) ? 'PDF + KMZ (con sensores)' : 'PDF + KMZ (subidas y PDF dentro)']].filter(([v]) => v !== 'kmz' || canKmz).forEach(([v, l]) => {
                    const o = document.createElement('option'); o.value = v; o.textContent = l; sel.appendChild(o);
                });
                try { const sv = localStorage.getItem('otromundo_stats_pdf_track'); if (sv === 'gpx' || (sv === 'kmz' && canKmz)) sel.value = sv; } catch (_) {}
                if (canTrack) {
                    const ex = document.createElement('label');
                    ex.className = 'ex';
                    ex.append('Adjuntar', sel);
                    bar.appendChild(ex);
                }
                // Segmentos del GPX/KMZ: los del track (o ninguno) o dividir el track en Subida N / Tramo N con el color de la pendiente.
                const segSel = document.createElement('select');
                segSel.id = 'ox-pdf-segs';
                segSel.setAttribute('aria-label', 'Segmentos del track');
                const hasOwnSegs = this._trkSegs().length > 1;
                [['orig', hasOwnSegs ? 'Respetar los del track' : 'Sin dividir'], ['climbs', hasOwnSegs ? 'Reemplazar por subidas' : 'Dividir por subidas']].forEach(([v, l]) => {
                    const o = document.createElement('option'); o.value = v; o.textContent = l; segSel.appendChild(o);
                });
                const segRow = document.createElement('label');
                segRow.className = 'ex';
                segRow.append('Segmentos', segSel);
                bar.appendChild(segRow);
                const canSegs = !!this._climbSegPlan();
                const syncSegRow = () => { segRow.style.display = canTrack && canSegs && (sel.value === 'gpx' || sel.value === 'kmz') ? '' : 'none'; };
                syncSegRow();
                // Waypoints con las subidas destacadas (inicio de cada subida, con sus datos en la descripción).
                const wpChk = document.createElement('input');
                wpChk.type = 'checkbox';
                wpChk.checked = true;   // el GPX siempre lleva las subidas destacadas como waypoints
                const wpLbl = document.createElement('label');
                wpLbl.className = 'ex';
                wpLbl.append(wpChk, ' Subidas como waypoints');
                // KMZ con el informe PDF dentro (files/<nombre>.pdf) y enlace pulsable en el waypoint de inicio.
                const pdfChk = document.createElement('input');
                pdfChk.type = 'checkbox';
                try { pdfChk.checked = localStorage.getItem('otromundo_orux_pdf_in_kmz') === '1'; } catch (_) { pdfChk.checked = false; }
                const pdfLbl = document.createElement('label');
                pdfLbl.className = 'ex';
                pdfLbl.append(pdfChk, ' PDF dentro del KMZ');
                const syncPdfLbl = () => { pdfLbl.style.display = sel.value === 'kmz' ? '' : 'none'; };
                syncPdfLbl();
                const OX_TOKEN = '@@OXPDFLINK@@';
                const startWp = (pdfName) => {
                    const pt = this._prof && this._prof.coords && this._prof.coords[0];
                    if (!pt) return [];
                    const prof = this._prof, ts = this._timeStats();
                    const l = [OX_TOKEN, `Distancia ${fmtKm(prof.total)}`];
                    if (prof.hasEle) l.push(`Desnivel +${Math.round(prof.gain)} m / -${Math.round(prof.loss)} m`);
                    if (ts) l.push(`Tiempo ${fmtTime(ts.elapsed)} (en movimiento ${fmtTime(ts.moving)})`);
                    return [{ name: 'Inicio · Informe de análisis', description: l.join('\n'), lat: pt[1], lon: pt[0], ele: prof.hasEle ? prof.ele[0] : undefined, type: 'Informe' }];
                };
                const climbWps = () => this._climbWaypoints();
                const hasClimbs = canTrack && !!climbWps().length;
                const buildTrack = async (fmt, fname) => {
                    // GPX: clon del original (con sensores) + nuestros waypoints. KMZ: formato de OruxMaps con el PDF dentro.
                    if (fmt === 'gpx') { const clone = this._buildGpxClone(segSel.value); if (clone) return mkFile(fname, TRACK_MIME.gpx, clone); }
                    if (fmt === 'kmz') {
                        const pdfSafe = (getName().replace(/\.pdf$/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                            .replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'informe') + '.pdf';
                        return mkFile(fname, TRACK_MIME.kmz, await this._buildKmz(pdfSafe, curBlob, segSel.value));
                    }
                    EX._turnSel = null;
                    // El módulo Orux es independiente: solo exporta sus propios waypoints (no los POIs guardados del planificador).
                    const saved = { prov: EX._wpProviders, inc: EX.includePois };
                    EX._wpProviders = [];
                    EX.includePois = () => true;
                    const withPdf = fmt === 'kmz' && pdfChk.checked && !!curBlob;
                    const pdfSafe = withPdf ? (getName().replace(/\.pdf$/i, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                        .replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'informe') + '.pdf' : '';
                    if (typeof EX.registerWaypointProvider === 'function') {
                        if (withPdf) EX.registerWaypointProvider(() => startWp(pdfSafe), { id: 'ox-start' });
                        if (hasClimbs && wpChk.checked) EX.registerWaypointProvider(climbWps, { id: 'ox-climbs' });
                    }
                    try {
                        let payload;
                        if (fmt === 'kmz') {
                            payload = await EX.buildKmzBlob(fname, this.planner);
                            if (withPdf) {
                                const JSZipLib = await EX.ensureJSZip();
                                const zip = await JSZipLib.loadAsync(payload);
                                let kml = await zip.file('doc.kml').async('string');
                                const link = `<a href="files/${pdfSafe}">&#128196; Abrir informe de an&#225;lisis (PDF)</a>`;
                                if (kml.indexOf(OX_TOKEN) < 0) throw new Error('no se pudo enlazar el PDF en el KMZ');
                                kml = kml.replace(OX_TOKEN, link);
                                zip.file('doc.kml', kml);
                                zip.file('files/' + pdfSafe, curBlob);
                                payload = await zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.google-earth.kmz', compression: 'DEFLATE' });
                            }
                        }
                        else if (fmt === 'kml') payload = EX.buildKmlHierarchical(fname, this.planner, false);
                        else payload = EX.buildGpx(fname, this.planner);
                        return mkFile(fname, TRACK_MIME[fmt], payload);
                    } finally { EX._turnSel = null; EX._wpProviders = saved.prov; EX.includePois = saved.inc; }
                };
                const prepare = () => {
                    const fmt = canTrack ? sel.value : '';
                    if (!fmt) { extra = null; msgEl.textContent = baseMsg; return null; }
                    const base0 = getName().replace(/\.pdf$/i, '');
                    const fname = EX && typeof EX.sanitizeFilename === 'function' ? EX.sanitizeFilename(base0, fmt) : base0.replace(/[\\/:*?"<>|]+/g, '-') + '.' + fmt;
                    const segKey = segSel.value;
                    if (extra && extra.fmt === fmt && extra.name === fname && extra.seg === segKey) return extra.promise;
                    const cur = extra = { fmt, name: fname, seg: segKey, file: null, err: null };
                    cur.promise = buildTrack(fmt, fname).then((f) => { cur.file = f; return f; })
                        .catch((e) => { console.error('RouteStats track:', e); cur.err = e; return null; })
                        .then((f) => { if (extra === cur) msgEl.textContent = f ? baseMsg : baseMsg + ' · no se pudo preparar la ruta ' + fmt.toUpperCase(); return f; });
                    return cur.promise;
                };
                langSel.addEventListener('change', () => {
                    try { localStorage.setItem('otromundo_orux_pdf_lang', langSel.value); } catch (_) {}
                    if (jsPDF) {
                        const chosen = detectPdfLang(langSel.value);
                        const doc = this._buildPdf(jsPDF, mapImg, chosen, verSel.value === 'short');
                        curBlob = doc.output('blob');
                        if (this._pdfUrl) URL.revokeObjectURL(this._pdfUrl);
                        url = URL.createObjectURL(curBlob);
                        this._pdfUrl = url;
                        if (!tn) {
                            const d = new Date(), z = (n) => String(n).padStart(2, '0');
                            const L = PDF_I18N[chosen] || PDF_I18N.es;
                            base = `${L.pdfPrefix}-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}`;
                            nm.firstChild.value = base;
                        }
                        extra = null;
                        prepare();
                    }
                });
                verSel.addEventListener('change', () => {
                    try { localStorage.setItem('otromundo_orux_pdf_ver', verSel.value); } catch (_) {}
                    curBlob = this._buildPdf(jsPDF, mapImg, detectPdfLang(langSel.value), verSel.value === 'short').output('blob');
                    if (this._pdfUrl) URL.revokeObjectURL(this._pdfUrl);
                    url = URL.createObjectURL(curBlob);
                    this._pdfUrl = url;
                    extra = null;
                    prepare();
                });
                pdfChk.addEventListener('change', () => {
                    try { localStorage.setItem('otromundo_orux_pdf_in_kmz', pdfChk.checked ? '1' : '0'); } catch (_) {}
                    extra = null; prepare();
                });
                wpChk.addEventListener('change', () => {
                    try { localStorage.setItem('otromundo_orux_climb_wps', wpChk.checked ? '1' : '0'); } catch (_) {}
                    extra = null; prepare();
                });
                sel.addEventListener('change', () => {
                    try { localStorage.setItem('otromundo_stats_pdf_track', sel.value); } catch (_) {}
                    syncPdfLbl(); syncSegRow();
                    prepare();
                });
                segSel.addEventListener('change', () => prepare());
                nm.firstChild.addEventListener('change', () => prepare());
                prepare();

                const save = (href, name) => {
                    const a = document.createElement('a');
                    a.href = href; a.download = name;
                    document.body.appendChild(a); a.click(); a.remove();
                };
                const probe = mkFile(base + '.pdf');
                if (probe && navigator.canShare && navigator.canShare({ files: [probe] })) {
                    addBtn('Compartir', async () => {
                        const n = getName(), f = mkFile(n);
                        if (!f) return;
                        const tf = await prepare();
                        let files = [f];
                        // Chrome en Android no deja compartir GPX/KMZ: la ruta se descarga y se comparte solo el PDF.
                        const android = /android/i.test(navigator.userAgent) || (/linux/i.test(navigator.platform || '') && navigator.maxTouchPoints > 0);
                        if (tf && android) {
                            const u = URL.createObjectURL(tf);
                            save(u, tf.name);
                            setTimeout(() => URL.revokeObjectURL(u), 10000);
                            msgEl.textContent = 'Android no permite compartir GPX/KMZ desde el navegador. Se ha guardado en Descargas: adjúntalo desde allí.';
                        } else if (tf) {
                            if (navigator.canShare({ files: [f, tf] })) files = [f, tf];
                            else msgEl.textContent = 'Este dispositivo no permite compartir ese tipo de archivo junto al PDF: se comparte solo el PDF (usa Descargar para ambos).';
                        }
                        navigator.share({ files, title: n }).catch(() => {});
                    });
                }
                addBtn('Descargar', async () => {
                    const n = getName();
                    save(url, n);
                    const tf = await prepare();
                    if (tf) {
                        setTimeout(() => {
                            const u = URL.createObjectURL(tf);
                            save(u, tf.name);
                            setTimeout(() => URL.revokeObjectURL(u), 10000);
                        }, 400);
                    }
                });
            }
            addBtn('✕', () => this._closePdfBar());
            document.body.appendChild(bar);
            // Si con el panel abierto no cabe en pantalla, baja la barra (y si aun así no cabe, se desplaza por dentro).
            if (bar.getBoundingClientRect().top < 8) bar.style.bottom = '10px';
        }

        _closePdfBar() {
            const bar = document.getElementById('ox-pdf-bar');
            if (bar) bar.remove();
            if (this._pdfUrl) { URL.revokeObjectURL(this._pdfUrl); this._pdfUrl = null; }
        }

        _mapAttribution(L) {
            const t = L || PDF_I18N.es;
            try {
                const srcs = window.map.getStyle().sources || {};
                const list = [];
                Object.keys(srcs).forEach((k) => {
                    const a = srcs[k] && srcs[k].attribution;
                    if (a) { const txt = String(a).replace(/<[^>]*>/g, '').replace(/&copy;/g, '©').replace(/&[mn]dash;/g, '-').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(); if (txt && !list.includes(txt)) list.push(txt); }
                });
                if (list.length) return t.mapAttrPrefix + list.join(' · ');
            } catch (_) {}
            return t.mapAttrFallback;
        }

        // Reencuadra la ruta entera sin animación, espera a que carguen los tiles, captura y restaura la cámara.
        async _captureFramed() {
            const map = window.map;
            const coords = this.planner && this.planner.currentRouteData && this.planner.currentRouteData.coordinates;
            if (!map || !coords || coords.length < 2 || typeof map.getCenter !== 'function') return this._captureMapImage();
            const cam = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
            const hadHl = this._selectedClimb;
            try {
                this._removeHighlight && this._removeHighlight();
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                for (const c of coords) { if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0]; if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1]; }
                map.stop();
                map.fitBounds([[minX, minY], [maxX, maxY]], {
                    padding: this._pad(32),
                    maxZoom: 17, duration: 0, bearing: 0, pitch: 0 });
                await new Promise((res) => {
                    const to = setTimeout(res, 4000);
                    const done = () => { clearTimeout(to); res(); };
                    if (typeof map.loaded === 'function' && map.loaded() && !(map.isMoving && map.isMoving())) requestAnimationFrame(() => setTimeout(done, 150));
                    else map.once('idle', done);
                });
                return await this._captureMapImage();
            } catch (e) {
                console.warn('OruxAnalyzer: reencuadre para PDF', e);
                return this._captureMapImage();
            } finally {
                try { map.easeTo({ ...cam, duration: 300 }); } catch (_) {}
                this._selectedClimb = null;
                document.querySelectorAll('[data-climb].active').forEach((x) => x.classList.remove('active'));
            }
        }

        async _captureMapImage() {
            const map = window.map;
            if (!map || typeof map.getCanvas !== 'function') return null;
            const temp = ['ox-hl-line', 'ox-hl-casing', 'ox-trail-line', 'ox-trail-casing'].filter((id) => map.getLayer(id));
            try {
                temp.forEach((id) => map.setLayoutProperty(id, 'visibility', 'none'));
                const grab = new Promise((resolve) => {
                    const to = setTimeout(() => resolve(null), 3000);
                    map.once('render', () => {
                        clearTimeout(to);
                        try { resolve(this._cropMapCanvas(map)); } catch (e) { console.warn('RouteStats: captura del mapa', e); resolve(null); }
                    });
                });
                map.triggerRepaint();
                return await grab;
            } catch (e) {
                console.warn('RouteStats: captura del mapa', e);
                return null;
            } finally {
                temp.forEach((id) => { try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); } catch (_) {} });
            }
        }

        // Dónde poner el número de cada subida en el mapa o croquis: hacia la mitad y, si taparía otra marca, algo antes o después.
        _climbBadges(prof, project, gap, taken = []) {
            if (!prof || !prof.hasEle) return [];
            const placed = taken.slice();
            return this._getClimbs(prof).map((c, k) => {
                const at = (f) => { const p = prof.coords[Math.min(prof.n - 1, ceilIdx(prof.dist, c.d0 + f * c.len))]; return project(p); };
                const free = (q) => placed.every((u) => Math.hypot(u[0] - q[0], u[1] - q[1]) >= gap);
                let q = at(0.5);
                for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) { const t = at(f); if (free(t)) { q = t; break; } }
                placed.push(q);
                return { n: k + 1, x: q[0], y: q[1] };
            });
        }

        _cropMapCanvas(map) {
            const canvas = map.getCanvas();
            const rx = canvas.width / canvas.clientWidth, ry = canvas.height / canvas.clientHeight;
            const topH = this._topbar ? this._topbar.offsetHeight : 0;
            const bottomY = window.innerHeight - (this._panel ? this._panel.offsetHeight : 0);
            const sideW = this._side() && this._panel ? this._panel.offsetWidth : 0;
            const sy = Math.round(topH * ry), sw = canvas.width - Math.round(sideW * rx), sh = Math.round(((this._side() ? window.innerHeight : bottomY) - topH) * ry);
            if (sh < 80) return null;
            const scale = Math.min(1, 1400 / sw);
            const w = Math.round(sw * scale), h = Math.round(sh * scale);
            const off = document.createElement('canvas');
            off.width = w; off.height = h;
            const ctx = off.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(canvas, 0, sy, sw, sh, 0, 0, w, h);

            let first = null, varied = false;
            for (let i = 0; i < 8 && !varied; i++) for (let j = 0; j < 8; j++) {
                const d = ctx.getImageData(Math.floor((i + 0.5) * w / 8), Math.floor((j + 0.5) * h / 8), 1, 1).data;
                const key = d[0] + ',' + d[1] + ',' + d[2];
                if (first === null) first = key; else if (key !== first) { varied = true; break; }
            }
            if (!varied) return null;

            const R = 9 * rx * scale;
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.font = `bold ${R * 1.15}px sans-serif`;
            const toCanvas = (c) => { const q = map.project([c[0], c[1]]); return [q.x * rx * scale, (q.y - topH) * ry * scale]; };
            const taken = [];
            (this.planner.points || []).forEach((pt, k) => {
                const [cx, cy] = toCanvas(pt.coords);
                taken.push([cx, cy]);
                if (cx < -R || cy < -R || cx > w + R || cy > h + R) return;
                ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
                ctx.fillStyle = '#121212'; ctx.fill();
                ctx.lineWidth = R * 0.2; ctx.strokeStyle = ACCENT; ctx.stroke();
                ctx.fillStyle = '#ffffff'; ctx.fillText(String(k + 1), cx, cy + R * 0.05);
            });
            // Números de las subidas destacadas (los mismos de la tabla y de las fichas).
            const Rc = 11 * rx * scale;
            ctx.font = `bold ${Rc * 1.25}px sans-serif`;
            this._climbBadges(this._prof, toCanvas, Rc * 2.1, taken).forEach((b) => {
                if (b.x < -Rc || b.y < -Rc || b.x > w + Rc || b.y > h + Rc) return;
                ctx.beginPath(); ctx.arc(b.x, b.y, Rc, 0, Math.PI * 2);
                ctx.fillStyle = '#e67800'; ctx.fill();
                ctx.lineWidth = Rc * 0.22; ctx.strokeStyle = '#ffffff'; ctx.stroke();
                ctx.fillStyle = '#ffffff'; ctx.fillText(String(b.n), b.x, b.y + Rc * 0.07);
            });
            return { url: off.toDataURL('image/jpeg', 0.85), w, h };
        }

        // ================================================================ TARJETA PARA COMPARTIR
        // Imagen (JPG/PNG) con el mapa a pantalla completa, la ruta dibujada encima y los datos clave. Todo en un <canvas> propio.
        // El mapa se captura reencuadrando la ruta con margen arriba/abajo para los textos; la ruta se dibuja desde cero (así se
        // pueden recortar el inicio y el final) y la atribución del mapa va siempre en el pie.
        _loadCardPrefs() {
            const def = { tpl: 'basic-profile', fmt: '4:5', type: 'jpg', wm: true, priv: true };
            try {
                const s = JSON.parse(localStorage.getItem(CARD_KEY) || '{}');
                if (s && typeof s === 'object') {
                    if (['basic-profile', 'basic', 'sensors'].includes(s.tpl)) def.tpl = s.tpl;
                    if (CARD_FORMATS[s.fmt]) def.fmt = s.fmt;
                    if (s.type === 'png') def.type = 'png';
                    if (s.wm === false) def.wm = false;
                    if (s.priv === false) def.priv = false;
                }
            } catch (_) { /* sin almacenamiento */ }
            return def;
        }

        _saveCardPrefs() { try { localStorage.setItem(CARD_KEY, JSON.stringify(this._cardSt)); } catch (_) { /* sin almacenamiento */ } }

        _hasCardSensors() { return !!(this._hrStats() || this._sensorStats('pow')); }

        async openShareCard() {
            if (!this.isOpen || this._cardOpen || !this._prof) return;
            this._stopPlay();
            this._cardOpen = true;
            this._cardTok = (this._cardTok || 0) + 1;
            this._cardMaps = {};
            this._cardFile = null;
            this._cardSt = this._loadCardPrefs();
            if (this._cardSt.tpl === 'sensors' && !this._hasCardSensors()) this._cardSt.tpl = 'basic-profile';
            this._buildCardModal();
            try { await this._loadPdfLogo(); this._wmImg = await this._logoImage(); } catch (_) { this._wmImg = null; }
            this._syncCardControls();
            await this._cardRefresh();
        }

        _closeShareCard() {
            try { this._closeShareVideo(); } catch (_) {}
            this._cardTok = (this._cardTok || 0) + 1;
            this._cardOpen = false;
            this._cardFile = null;
            this._cardMaps = null;
            const m = document.getElementById('ox-card-modal');
            if (m) m.remove();
        }

        _logoImage() {
            if (this._wmImg !== undefined) return Promise.resolve(this._wmImg);
            const lg = this._pdfLogo;
            if (!lg || !lg.data) return Promise.resolve((this._wmImg = null));
            return new Promise((resolve) => {
                const im = new Image();
                im.onload = () => { this._wmImg = im; resolve(im); };
                im.onerror = () => { this._wmImg = null; resolve(null); };
                im.src = lg.data;
            });
        }

        _buildCardModal() {
            const old = document.getElementById('ox-card-modal');
            if (old) old.remove();
            const m = document.createElement('div');
            m.id = 'ox-card-modal';
            m.className = 'ox-card-modal';
            const chips = (g, arr) => `<div class="ox-chips" data-g="${g}">${arr.map(([k, l]) => `<button type="button" class="ox-chip" data-k="${k}">${l}</button>`).join('')}</div>`;
            m.innerHTML = `<div class="ox-cm-box">
<div class="ox-cm-head"><b>Tarjeta para compartir</b><button type="button" id="ox-cm-x" aria-label="Cerrar">✕</button></div>
<div class="ox-cm-body">
  <div class="ox-cm-prev"><canvas id="ox-cm-cv" width="1080" height="1350"></canvas><div class="ox-cm-busy" id="ox-cm-busy">Preparando el mapa…</div></div>
  <div class="ox-cm-ctl">
    <div class="ox-cm-row"><span>Plantilla</span>${chips('tpl', [['basic-profile', 'Básica + perfil'], ['basic', 'Básica'], ['sensors', 'Con sensores']])}</div>
    <div class="ox-cm-row"><span>Formato</span>${chips('fmt', [['4:5', '4:5 (1080×1350)'], ['1:1', '1:1 (1080×1080)']])}</div>
    <div class="ox-cm-row"><span>Imagen</span>${chips('type', [['jpg', 'JPG'], ['png', 'PNG']])}</div>
    <label class="ox-cm-sw"><input type="checkbox" id="ox-cm-priv"> Ocultar el inicio y el final del track (${CARD_PRIVACY_M} m)</label>
    <div class="ox-note" id="ox-cm-note"></div>
    <div class="ox-cm-act"><button type="button" class="ox-primary" id="ox-cm-share" disabled>Compartir</button><button type="button" id="ox-cm-dl" disabled>Descargar</button><button type="button" id="ox-cm-vid">Vídeo (15 s)</button></div>
  </div>
</div></div>`;
            document.body.appendChild(m);
            m.querySelector('#ox-cm-x').addEventListener('click', () => this._closeShareCard());
            m.addEventListener('click', (e) => { if (e.target === m) this._closeShareCard(); });
            m.querySelectorAll('.ox-chips').forEach((box) => box.addEventListener('click', (e) => {
                const b = e.target.closest('.ox-chip');
                if (!b || b.disabled) return;
                const g = box.dataset.g;
                if (this._cardSt[g] === b.dataset.k) return;
                this._cardSt[g] = b.dataset.k;
                this._saveCardPrefs();
                this._syncCardControls();
                this._cardRefresh();
            }));
            m.querySelector('#ox-cm-priv').addEventListener('change', (e) => { this._cardSt.priv = e.target.checked; this._saveCardPrefs(); this._cardRefresh(); });
            // Compartir: se llama a navigator.share de forma síncrona dentro del toque (iOS exige que no haya esperas antes);
            // por eso el archivo ya está preparado de antemano en this._cardFile.
            m.querySelector('#ox-cm-share').addEventListener('click', () => {
                const f = this._cardFile;
                if (!f) return;
                let p;
                try { p = navigator.share({ files: [f], title: f.name.replace(/\.[a-z]+$/i, '') }); } catch (err) { p = Promise.reject(err); }
                p.catch((err) => { if (!(err && err.name === 'AbortError')) this._cardDownload(); });
            });
            m.querySelector('#ox-cm-dl').addEventListener('click', () => this._cardDownload());
            m.querySelector('#ox-cm-vid').addEventListener('click', () => this._openShareVideo());
        }

        _syncCardControls() {
            const m = document.getElementById('ox-card-modal');
            if (!m) return;
            const st = this._cardSt;
            m.querySelectorAll('.ox-chips').forEach((box) => box.querySelectorAll('.ox-chip').forEach((b) => {
                b.classList.toggle('active', st[box.dataset.g] === b.dataset.k);
                if (box.dataset.g === 'tpl' && b.dataset.k === 'sensors') b.disabled = !this._hasCardSensors();
            }));
            m.querySelector('#ox-cm-priv').checked = !!st.priv;
        }

        _cardBusy(msg) {
            const b = document.getElementById('ox-cm-busy');
            if (!b) return;
            b.textContent = msg || '';
            b.style.display = msg ? 'flex' : 'none';
        }

        _cardNote(msg) {
            const n = document.getElementById('ox-cm-note');
            if (n) n.textContent = msg || '';
        }

        // Tramo del track que se dibuja: con privacidad se quitan los primeros y últimos 200 m (o el 20 % en rutas cortas).
        _cardRange(priv) {
            const prof = this._prof;
            let i0 = 0, i1 = prof.n - 1;
            if (priv && prof.total >= 100) {
                const t = Math.min(CARD_PRIVACY_M, prof.total * 0.2);
                while (i0 < prof.n - 1 && prof.dist[i0] < t) i0++;
                while (i1 > i0 && prof.dist[i1] > prof.total - t) i1--;
                if (i1 - i0 < 2) { i0 = 0; i1 = prof.n - 1; }
            }
            return { i0, i1 };
        }

        _cardSampleIdx(i0, i1) {
            const step = Math.max(1, Math.floor((i1 - i0) / 800));
            const idx = [];
            for (let i = i0; i < i1; i += step) idx.push(i);
            idx.push(i1);
            return idx;
        }

        // Captura el mapa (reencuadrado, sin nuestras capas de ruta) ya recortado y escalado al tamaño de la tarjeta, y proyecta la ruta
        // a coordenadas de la tarjeta. Devuelve null si no se puede (mapa base que bloquea la captura, captura en blanco, etc.).
        async _captureCardMap(fmtKey, priv, opt) {
            const map = window.map, F = (opt && opt.F) || CARD_FORMATS[fmtKey], prof = this._prof;
            if (!map || !F || typeof map.getCanvas !== 'function' || typeof map.fitBounds !== 'function') return null;
            const canvas = map.getCanvas();
            const cwCss = canvas.clientWidth, chCss = canvas.clientHeight;
            if (!cwCss || !chCss) return null;
            const A = F.w / F.h;
            const cw = Math.min(cwCss, chCss * A), ch = cw / A;
            const cx0 = (cwCss - cw) / 2, cy0 = (chCss - ch) / 2;
            const k = F.w / cw;
            const { i0, i1 } = (opt && opt.range) || this._cardRange(priv);
            const idx = this._cardSampleIdx(i0, i1);
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const i of idx) { const c = prof.coords[i]; if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0]; if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1]; }
            const cam = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
            let pad0 = null;
            try { if (typeof map.getPadding === 'function') pad0 = map.getPadding(); } catch (_) {}
            const hide = ['ox-track-line', 'ox-track-casing', 'ox-slope-line', 'ox-hl-line', 'ox-hl-casing', 'ox-trail-line', 'ox-trail-casing'].filter((id) => { try { return map.getLayer(id); } catch (_) { return false; } });
            try {
                hide.forEach((id) => map.setLayoutProperty(id, 'visibility', 'none'));
                map.stop();
                const sideM = cw * 0.07;
                map.fitBounds([[minX, minY], [maxX, maxY]], {
                    padding: { top: cy0 + ch * F.top, bottom: (chCss - cy0 - ch) + ch * F.bottom, left: cx0 + sideM, right: (cwCss - cx0 - cw) + sideM },
                    maxZoom: (opt && opt.maxZoom) || 16.5, duration: 0, bearing: 0, pitch: 0 });
                await new Promise((res) => {
                    const to = setTimeout(res, 5000);
                    const done = () => { clearTimeout(to); res(); };
                    if (typeof map.loaded === 'function' && map.loaded() && !(map.isMoving && map.isMoving())) requestAnimationFrame(() => setTimeout(done, 150));
                    else map.once('idle', done);
                });
                return await new Promise((resolve) => {
                    const to = setTimeout(() => resolve(null), 4000);
                    map.once('render', () => {
                        clearTimeout(to);
                        try {
                            const rx = canvas.width / canvas.clientWidth, ry = canvas.height / canvas.clientHeight;
                            const cv = document.createElement('canvas');
                            cv.width = F.w; cv.height = F.h;
                            const g = cv.getContext('2d');
                            g.fillStyle = '#e9ecef'; g.fillRect(0, 0, F.w, F.h);
                            g.drawImage(canvas, cx0 * rx, cy0 * ry, cw * rx, ch * ry, 0, 0, F.w, F.h);
                            // getImageData falla con SecurityError si el mapa base ha "contaminado" el canvas (teselas sin CORS): entonces no hay mapa.
                            let first = null, varied = false;
                            for (let a = 0; a < 8 && !varied; a++) for (let b = 0; b < 8; b++) {
                                const d = g.getImageData(Math.floor((a + 0.5) * F.w / 8), Math.floor((b + 0.5) * F.h / 8), 1, 1).data;
                                const key = d[0] + ',' + d[1] + ',' + d[2];
                                if (first === null) first = key; else if (key !== first) { varied = true; break; }
                            }
                            if (!varied) return resolve(null);
                            const proj = (i) => { const q = map.project([prof.coords[i][0], prof.coords[i][1]]); return [(q.x - cx0) * k, (q.y - cy0) * k]; };
                            resolve({ cv, pts: idx.map(proj), a: proj(i0), b: proj(i1), all: opt && opt.all ? this._cardSampleIdx(0, prof.n - 1).map(proj) : null });
                        } catch (e) { console.warn('OruxAnalyzer: captura del mapa para la tarjeta', e); resolve(null); }
                    });
                    map.triggerRepaint();
                });
            } catch (e) {
                console.warn('OruxAnalyzer: tarjeta, reencuadre', e);
                return null;
            } finally {
                hide.forEach((id) => { try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); } catch (_) {} });
                try { map.easeTo({ ...cam, ...(pad0 ? { padding: pad0 } : {}), duration: 300 }); } catch (_) {}
            }
        }

        // Sin mapa: la ruta se dibuja sola, ajustada a la zona libre de la tarjeta.
        _cardSketch(fmtKey, priv) {
            const F = CARD_FORMATS[fmtKey], prof = this._prof;
            const { i0, i1 } = this._cardRange(priv), idx = this._cardSampleIdx(i0, i1);
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const i of idx) { const c = prof.coords[i]; if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0]; if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1]; }
            const kx = Math.cos(((minY + maxY) / 2) * Math.PI / 180);
            const spanX = Math.max(1e-9, (maxX - minX) * kx), spanY = Math.max(1e-9, maxY - minY);
            const bx = F.w * 0.07, by0 = F.h * F.top, by1 = F.h * (1 - F.bottom);
            const sc = Math.min((F.w - 2 * bx) / spanX, (by1 - by0) / spanY);
            const ox = (F.w - spanX * sc) / 2, oy = by0 + ((by1 - by0) - spanY * sc) / 2;
            const proj = (i) => [ox + (prof.coords[i][0] - minX) * kx * sc, oy + (maxY - prof.coords[i][1]) * sc];
            return { cv: null, pts: idx.map(proj), a: proj(i0), b: proj(i1) };
        }

        _cardData(L, T) {
            const p = this.planner, prof = this._prof, ts = this._timeStats(), hs = this._hrStats(), pw = this._sensorStats('pow');
            const name = String(p.trackName || '').trim();
            const act = String(p.activity || '').trim();
            const actC = act ? act.charAt(0).toUpperCase() + act.slice(1) : '';
            let date = '';
            if (ts && new Date(ts.start).getFullYear() >= 2005 && ts.start <= Date.now() + 864e5) {
                try { date = new Date(ts.start).toLocaleDateString(L.locale, { day: 'numeric', month: 'long', year: 'numeric' }); } catch (_) { date = ''; }
            }
            const num = (v) => (Math.round(v) || 0).toLocaleString(L.locale);
            const dist = { l: T.dist, v: fmtKm(prof.total) };
            const gain = prof.hasEle ? { l: T.gain, v: '+' + num(prof.gain) + ' m' } : null;
            let time = null, speed = null;
            if (ts) {
                const sec = ts.moving > 0 ? ts.moving : ts.elapsed, v = ts.moving > 0 ? ts.avgMoving : ts.avg;
                time = { l: T.time, v: fmtTime(sec) };
                if (v > 0) speed = this._unitMode(ts) === 'pace' ? { l: T.pace, v: fmtPace(v) } : { l: T.speed, v: comma((v * 3.6).toFixed(1)) + ' km/h' };
            }
            const base = [dist, gain, time, speed].filter(Boolean);
            if (!ts && prof.hasEle) { base.push({ l: T.loss, v: '−' + num(prof.loss) + ' m' }, { l: T.maxEle, v: num(prof.max) + ' m' }); }
            const sens = [];
            if (hs) sens.push({ l: T.hr, v: Math.round(hs.avg) + ' ' + L.hrUnit });
            if (pw) sens.push({ l: T.pow, v: Math.round(pw.avg) + ' W' });
            return { title: name || actC || T.route, sub: [name ? actC : '', date].filter(Boolean).join('  ·  '), base, all: base.concat(sens) };
        }

        _cardCompose(cv, st, mapRes, lang) {
            const F = CARD_FORMATS[st.fmt], W = F.w, H = F.h;
            cv.width = W; cv.height = H;
            const g = cv.getContext('2d');
            const L = PDF_I18N[lang] || PDF_I18N.es, T = CARD_I18N[lang] || CARD_I18N.es;
            const prof = this._prof, data = this._cardData(L, T);
            const route = mapRes || this._cardSketch(st.fmt, st.priv);

            // fondo
            if (mapRes && mapRes.cv) g.drawImage(mapRes.cv, 0, 0);
            else {
                g.fillStyle = '#1d2126'; g.fillRect(0, 0, W, H);
                g.strokeStyle = 'rgba(255,255,255,.05)'; g.lineWidth = 2;
                for (let x = 0; x <= W; x += 90) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
                for (let y = 0; y <= H; y += 90) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
            }

            // disposición de datos según plantilla
            const hasProf = prof.hasEle && (st.tpl === 'basic-profile' || (st.tpl === 'sensors' && st.fmt === '4:5'));
            const items = st.tpl === 'sensors' ? data.all : data.base;
            let cols, rowH, valSz, labSz;
            if (st.tpl === 'basic-profile') { cols = Math.max(1, Math.min(4, items.length)); rowH = 120; valSz = 58; labSz = 25; }
            else if (st.tpl === 'basic') { cols = items.length <= 1 ? 1 : 2; rowH = 138; valSz = 78; labSz = 28; }
            else { cols = items.length <= 4 ? 2 : 3; rowH = 122; valSz = items.length <= 4 ? 70 : 56; labSz = 25; }
            const rows = Math.max(1, Math.ceil(items.length / cols));
            const footBase = H - 28;                      // base del pie (atribución + marca de agua)
            const statsBottom = H - 104;                  // línea base de la etiqueta de la última fila
            const statsTop = statsBottom - (rows - 1) * rowH - labSz - 10 - valSz * 0.75;
            const profH = st.fmt === '4:5' ? 140 : 112;
            const profBottom = statsTop - 52, profTop = profBottom - profH;
            const panelTop = (hasProf ? profTop - 26 : statsTop - 30);

            // degradados superior e inferior para que el texto se lea sobre cualquier mapa
            const gt = g.createLinearGradient(0, 0, 0, H * 0.26);
            gt.addColorStop(0, 'rgba(12,13,15,.88)'); gt.addColorStop(1, 'rgba(12,13,15,0)');
            g.fillStyle = gt; g.fillRect(0, 0, W, H * 0.26);
            const gb = g.createLinearGradient(0, panelTop - 150, 0, panelTop + 20);
            gb.addColorStop(0, 'rgba(12,13,15,0)'); gb.addColorStop(1, 'rgba(12,13,15,.9)');
            g.fillStyle = gb; g.fillRect(0, panelTop - 150, W, 170);

            // ruta
            const path = () => { g.beginPath(); route.pts.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); };
            g.lineJoin = 'round'; g.lineCap = 'round';
            g.save(); g.shadowColor = 'rgba(0,0,0,.4)'; g.shadowBlur = 14; path(); g.lineWidth = 19; g.strokeStyle = 'rgba(255,255,255,.96)'; g.stroke(); g.restore();
            path(); g.lineWidth = 10; g.strokeStyle = ACCENT; g.stroke();
            if (!st.priv) {   // con la privacidad activada no se marcan el inicio ni el final
                const dot = (q, c) => { g.beginPath(); g.arc(q[0], q[1], 15, 0, Math.PI * 2); g.fillStyle = c; g.fill(); g.lineWidth = 5; g.strokeStyle = '#fff'; g.stroke(); };
                dot(route.a, '#2e9e4f'); dot(route.b, '#121212');
            }

            g.fillStyle = 'rgba(12,13,15,.9)'; g.fillRect(0, panelTop + 20, W, H - panelTop);

            // utilidades de texto
            const fitText = (txt, maxW, size, min, weight) => {
                let s = size;
                g.font = `${weight} ${s}px ${CARD_FONT}`;
                while (g.measureText(txt).width > maxW && s > min) { s -= 2; g.font = `${weight} ${s}px ${CARD_FONT}`; }
                if (g.measureText(txt).width <= maxW) return txt;
                let t = txt;
                while (t.length > 1 && g.measureText(t + '…').width > maxW) t = t.slice(0, -1);
                return t + '…';
            };
            const wrap = (txt, maxW, maxLines) => {
                const words = String(txt).split(/\s+/), lines = [];
                let cur = '';
                words.forEach((w) => {
                    const t = cur ? cur + ' ' + w : w;
                    if (g.measureText(t).width <= maxW || !cur) cur = t; else { lines.push(cur); cur = w; }
                });
                if (cur) lines.push(cur);
                if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…'; }
                return lines;
            };

            // título
            g.textBaseline = 'alphabetic'; g.textAlign = 'left';
            g.fillStyle = ACCENT; g.beginPath(); g.roundRect ? g.roundRect(60, 52, 9, data.sub ? 108 : 62, 4) : g.rect(60, 52, 9, data.sub ? 108 : 62); g.fill();
            g.fillStyle = '#fff';
            const title = fitText(data.title, W - 150, 68, 38, 'bold');
            g.fillText(title, 88, 104);
            if (data.sub) {
                g.font = `500 33px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.82)';
                g.fillText(fitText(data.sub, W - 150, 33, 24, '500'), 88, 152);
            }

            // mini perfil con el relleno de pendientes
            if (hasProf) {
                const px = 60, pw = W - 120;
                const s = this._samples(prof);
                let lo = prof.min, hi = prof.max;
                if (hi - lo < 20) { const m = (hi + lo) / 2; lo = m - 10; hi = m + 10; }
                const xOf = (d) => (prof.total > 0 ? d / prof.total : 0) * pw;
                const yOf = (e) => profH - 6 - ((e - lo) / (hi - lo)) * (profH - 18);
                const tc = document.createElement('canvas');
                tc.width = Math.round(pw); tc.height = Math.round(profH);
                const tg = tc.getContext('2d');
                const hg = tg.createLinearGradient(0, 0, pw, 0), fs = this._fillSlopes(prof, s);
                s.forEach((i, kx) => hg.addColorStop(clamp(prof.dist[i] / prof.total, 0, 1), BANDS[bandOf(fs[kx])].color));
                tg.fillStyle = hg;
                tg.beginPath(); tg.moveTo(0, profH);
                s.forEach((i) => tg.lineTo(xOf(prof.dist[i]), yOf(prof.ele[i])));
                tg.lineTo(pw, profH); tg.closePath(); tg.fill();
                tg.globalCompositeOperation = 'destination-in';
                const vg = tg.createLinearGradient(0, 0, 0, profH);
                vg.addColorStop(0, 'rgba(0,0,0,.95)'); vg.addColorStop(1, 'rgba(0,0,0,.28)');
                tg.fillStyle = vg; tg.fillRect(0, 0, pw, profH);
                g.drawImage(tc, px, profTop);
                g.beginPath();
                s.forEach((i, kx) => (kx ? g.lineTo(px + xOf(prof.dist[i]), profTop + yOf(prof.ele[i])) : g.moveTo(px + xOf(prof.dist[i]), profTop + yOf(prof.ele[i]))));
                g.lineWidth = 4; g.strokeStyle = '#fff'; g.stroke();
                g.font = `500 22px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.62)';
                g.textAlign = 'left'; g.fillText('0 km', px, profBottom + 28);
                g.textAlign = 'right'; g.fillText(fmtKm(prof.total), px + pw, profBottom + 28);
                g.textAlign = 'left'; g.fillText(`${(Math.round(prof.max) || 0).toLocaleString(L.locale)} m`, px, profTop + 20);
            }

            // datos
            const x0 = 60, colW = (W - 120) / cols;
            items.forEach((it, i) => {
                const r = Math.floor(i / cols), c = i % cols;
                const x = x0 + c * colW, yl = statsBottom - (rows - 1 - r) * rowH;
                g.textAlign = 'left';
                g.fillStyle = '#fff';
                const v = fitText(it.v, colW - 18, valSz, 30, 'bold');
                g.fillText(v, x, yl - labSz - 10);
                g.font = `500 ${labSz}px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.62)';
                g.fillText(fitText(it.l, colW - 18, labSz, 18, '500'), x, yl);
            });

            // pie: atribución del mapa (obligatoria) + marca de agua semitransparente
            const wm = this._wmImg || null;   // el logo va siempre, opaco
            let wmW = 0;
            if (wm) {
                const wh = 64; wmW = Math.min(340, wh * wm.naturalWidth / wm.naturalHeight);
                const wH = wmW * wm.naturalHeight / wm.naturalWidth;
                g.drawImage(wm, W - 60 - wmW, footBase - wH, wmW, wH);
            }
            g.font = `400 17px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.72)'; g.textAlign = 'left';
            const attr = mapRes && mapRes.cv ? this._mapAttribution(L) : '';
            wrap(attr, W - 120 - (wmW ? wmW + 24 : 0), 2).forEach((ln, i, arr) => g.fillText(ln, 60, footBase - (arr.length - 1 - i) * 22));
        }

        // Compone la tarjeta (capturando antes el mapa si hace falta) y prepara el archivo para compartir/descargar.
        async _cardRefresh() {
            if (!this._cardOpen) return;
            const tok = this._cardTok, my = this._cardJob = (this._cardJob || 0) + 1;
            const st = this._cardSt, key = st.fmt + '|' + (st.priv ? 1 : 0);
            const stale = () => !this._cardOpen || tok !== this._cardTok || my !== this._cardJob;
            this._cardFile = null;
            this._cardEnable();
            if (!(key in this._cardMaps)) {
                this._cardBusy('Preparando el mapa…');
                const maps = this._cardMaps;
                const run = (this._cardQ || Promise.resolve()).then(() => (!this._cardOpen || tok !== this._cardTok || (key in maps) ? undefined : this._captureCardMap(st.fmt, st.priv)));
                this._cardQ = run.catch(() => {});
                const res = await run;
                if (res !== undefined) maps[key] = res;
                if (stale()) return;
                if (!(key in maps)) maps[key] = null;
                this._cardBusy('');
            }
            const lang = this._resolvePdfLang();
            const cv = document.getElementById('ox-cm-cv');
            if (!cv) return;
            this._cardCompose(cv, st, this._cardMaps[key], lang);
            this._cardNote(this._cardMaps[key] ? `Idioma de la tarjeta: ${lang.toUpperCase()} (el mismo que el PDF).` : 'No se ha podido usar el mapa (el mapa base no permite capturarlo): la tarjeta lleva solo la ruta sobre fondo liso.');
            const mime = st.type === 'png' ? 'image/png' : 'image/jpeg';
            const done = (blob) => {
                if (stale()) return;
                if (!blob) {
                    if (this._cardMaps[key]) { this._cardMaps[key] = null; this._cardRefresh(); }   // canvas contaminado: reintento sin mapa
                    return;
                }
                const base = (String((this.planner && this.planner.trackName) || '').trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/^[\s.\-]+|[\s.\-]+$/g, '').slice(0, 60)) || 'OtroMundo-ruta';
                try { this._cardFile = new File([blob], `${base}.${st.type === 'png' ? 'png' : 'jpg'}`, { type: mime }); } catch (_) { this._cardFile = null; }
                this._cardEnable();
            };
            try { cv.toBlob(done, mime, 0.9); } catch (e) { console.warn('OruxAnalyzer: toBlob de la tarjeta', e); done(null); }
        }

        // ---- Vídeo de la ruta (15 s): línea que avanza sobre el mapa + perfil de altitud abajo. Se graba en tiempo real con MediaRecorder. ----
        _videoSupport() {
            if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return null;
            const list = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
            for (const m of list) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (_) { /* siguiente */ } }
            return '';
        }

        _closeShareVideo() {
            this._vidOpen = false; this._vidTok = (this._vidTok || 0) + 1;
            try { if (this._vidRec && this._vidRec.state !== 'inactive') this._vidRec.stop(); } catch (_) {}
            this._vidRec = null;
            if (this._vidUrl) { try { URL.revokeObjectURL(this._vidUrl); } catch (_) {} this._vidUrl = null; }
            const m = document.getElementById('ox-vid-modal'); if (m) m.remove();
        }

        async _openShareVideo() {
            const mime = this._videoSupport();
            const old = document.getElementById('ox-vid-modal'); if (old) old.remove();
            this._vidOpen = true; const tok = this._vidTok = (this._vidTok || 0) + 1;
            this._vidFile = null; this._vidUrl = null;
            const m = document.createElement('div');
            m.id = 'ox-vid-modal'; m.className = 'ox-vid-modal';
            m.innerHTML = `<div class="ox-vm-head"><b>Vídeo de la ruta</b><button type="button" id="ox-vm-x" aria-label="Cerrar">✕</button></div>
<div class="ox-vm-stage" id="ox-vm-stage"><canvas id="ox-vm-cv" width="720" height="900"></canvas></div>
<div class="ox-vm-mode" id="ox-vm-mode"><button type="button" data-m="fit" class="on">Ruta completa</button><button type="button" data-m="follow" disabled>Seguir (experimental)</button></div>
<div class="ox-vm-msg" id="ox-vm-msg">Preparando el mapa…</div>
<div class="ox-vm-act"><button type="button" class="ox-primary" id="ox-vm-rec" disabled>Grabar vídeo</button><button type="button" id="ox-vm-share" style="display:none">Compartir</button><button type="button" id="ox-vm-dl" style="display:none">Descargar</button></div>`;
            document.body.appendChild(m);
            const $ = (id) => m.querySelector(id), msg = (t) => { $('#ox-vm-msg').textContent = t; };
            $('#ox-vm-x').addEventListener('click', () => this._closeShareVideo());
            if (mime === null) { msg('Este navegador no permite grabar vídeo desde la página.'); return; }
            const priv = !!(this._cardSt && this._cardSt.priv), prof = this._prof;
            const F = { w: 720, h: 900, top: 0.09, bottom: 0.36 };
            try { await this._logoImage(); } catch (_) { /* sin logo */ }
            let mapRes = null;
            try { mapRes = await this._captureCardMap('4:5', priv, { F }); } catch (_) { mapRes = null; }
            if (!this._vidOpen || tok !== this._vidTok) return;
            const { i0, i1 } = this._cardRange(priv), s = this._cardSampleIdx(i0, i1), W = F.w, H = F.h;
            let pts, bg = null;
            if (mapRes && mapRes.cv) { pts = mapRes.pts; bg = mapRes.cv; }
            else {
                let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                s.forEach((i) => { const q = prof.coords[i]; minX = Math.min(minX, q[0]); maxX = Math.max(maxX, q[0]); minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); });
                const kx = Math.cos(((minY + maxY) / 2) * Math.PI / 180), sx = Math.max(1e-9, (maxX - minX) * kx), sy = Math.max(1e-9, maxY - minY);
                const by0 = H * F.top, by1 = H * (1 - F.bottom), bx = W * 0.07, sc = Math.min((W - 2 * bx) / sx, (by1 - by0) / sy);
                const ox = (W - sx * sc) / 2, oy = by0 + ((by1 - by0) - sy * sc) / 2;
                pts = s.map((i) => [ox + (prof.coords[i][0] - minX) * kx * sc, oy + (maxY - prof.coords[i][1]) * sc]);
            }
            // geometría del perfil (panel inferior)
            const px = 40, pw = W - 80, pTop = 648, ph = 150, d0 = prof.dist[i0], span = Math.max(1, prof.dist[i1] - d0);
            let lo = Infinity, hi = -Infinity;
            if (prof.hasEle) s.forEach((i) => { lo = Math.min(lo, prof.ele[i]); hi = Math.max(hi, prof.ele[i]); });
            if (!(hi - lo >= 10)) { const mid = Number.isFinite(lo) ? (lo + hi) / 2 : 0; lo = mid - 5; hi = mid + 5; }
            const sd = s.map((i) => prof.dist[i] - d0);
            const X = (d) => px + (d / span) * pw, Y = (e) => pTop + ph - 6 - ((e - lo) / (hi - lo)) * (ph - 24);
            // perfil con el relleno de pendientes, dibujado una sola vez
            const pc = document.createElement('canvas'); pc.width = W; pc.height = H;
            if (prof.hasEle) {
                const tg = pc.getContext('2d'), sl = this._fillSlopes(prof, s);
                const hg = tg.createLinearGradient(px, 0, px + pw, 0);
                s.forEach((i, k) => hg.addColorStop(clamp(sd[k] / span, 0, 1), BANDS[bandOf(sl[k])].color));
                tg.fillStyle = hg; tg.beginPath(); tg.moveTo(px, pTop + ph);
                s.forEach((i, k) => tg.lineTo(X(sd[k]), Y(prof.ele[i])));
                tg.lineTo(px + pw, pTop + ph); tg.closePath(); tg.fill();
                tg.globalCompositeOperation = 'destination-in';
                const vg = tg.createLinearGradient(0, pTop, 0, pTop + ph);
                vg.addColorStop(0, 'rgba(0,0,0,.95)'); vg.addColorStop(1, 'rgba(0,0,0,.30)');
                tg.fillStyle = vg; tg.fillRect(0, pTop, W, ph);
            }
            const wm = this._wmImg || null;
            const L = PDF_I18N[this._resolvePdfLang ? this._resolvePdfLang() : 'es'] || PDF_I18N.es;
            const attr = bg ? this._mapAttribution(L) : '';
            const routeName = String((this.planner.routesList && this.planner.routesList[0] && this.planner.routesList[0].name) || '').trim();
            const cv = $('#ox-vm-cv'), g = cv.getContext('2d');
            const T_INTRO = 0.4, T_END = 2.0, kmTot = prof.total / 1000;
            let mode = 'fit', T_MOVE = 12.6, T_ALL = T_INTRO + T_MOVE + T_END;
            let P = pts, followCap = null;   // P: puntos proyectados del fotograma actual; followCap: dibuja el mapa en vivo (modo seguir)
            const ease = (t) => { const u = clamp((t - T_INTRO) / T_MOVE, 0, 1); return t <= T_INTRO ? 0 : u; };   // velocidad constante sobre la ruta
            const fmtD = (m) => comma((m / 1000).toFixed(1)) + ' km';
            const draw = (t) => {
                const f = ease(t), target = f * span;
                let k = 0; while (k < sd.length - 2 && sd[k + 1] < target) k++;
                const seg = Math.max(1e-9, sd[k + 1] - sd[k]), u = clamp((target - sd[k]) / seg, 0, 1);
                if (followCap) P = followCap();
                const hx = P[k][0] + (P[k + 1][0] - P[k][0]) * u, hy = P[k][1] + (P[k + 1][1] - P[k][1]) * u;
                const hd = target, he = prof.hasEle ? prof.ele[s[k]] + (prof.ele[s[k + 1]] - prof.ele[s[k]]) * u : 0;
                if (followCap) { /* el mapa en vivo ya se ha dibujado en followCap */ }
                else if (bg) g.drawImage(bg, 0, 0);
                else {
                    g.fillStyle = '#1d2126'; g.fillRect(0, 0, W, H);
                    g.strokeStyle = 'rgba(255,255,255,.05)'; g.lineWidth = 2;
                    for (let x = 0; x <= W; x += 60) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
                    for (let y = 0; y <= H; y += 60) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
                }
                const line = (n, w, col) => { g.beginPath(); for (let q = 0; q <= n; q++) { const pp = q === n ? [hx, hy] : P[q]; if (q) g.lineTo(pp[0], pp[1]); else g.moveTo(pp[0], pp[1]); } g.lineWidth = w; g.strokeStyle = col; g.lineJoin = 'round'; g.lineCap = 'round'; g.stroke(); };
                g.beginPath(); P.forEach((q, i) => (i ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1]))); g.lineWidth = 6; g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineJoin = 'round'; g.lineCap = 'round'; g.stroke();
                if (k > 0 || u > 0) { line(k, 11, '#fff'); line(k, 7, ACCENT); }
                // cabecera
                const gt = g.createLinearGradient(0, 0, 0, 130); gt.addColorStop(0, 'rgba(10,12,15,.88)'); gt.addColorStop(1, 'rgba(10,12,15,0)');
                g.fillStyle = gt; g.fillRect(0, 0, W, 130);
                g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.fillStyle = ACCENT; g.fillRect(36, 30, 6, 44);
                g.fillStyle = '#fff'; let fs = 34; g.font = `bold ${fs}px ${CARD_FONT}`;
                while (fs > 20 && g.measureText(routeName || 'Ruta').width > W - 90) { fs -= 2; g.font = `bold ${fs}px ${CARD_FONT}`; }
                g.fillText(routeName || 'Ruta', 54, 64);
                // cabeza (punto)
                g.beginPath(); g.arc(hx, hy, 15, 0, 6.2832); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(hx, hy, 9.5, 0, 6.2832); g.fillStyle = ACCENT; g.fill();
                // panel inferior
                const gp = g.createLinearGradient(0, pTop - 70, 0, pTop - 10); gp.addColorStop(0, 'rgba(21,24,28,0)'); gp.addColorStop(1, 'rgba(21,24,28,1)');
                g.fillStyle = gp; g.fillRect(0, pTop - 70, W, 60); g.fillStyle = '#15181c'; g.fillRect(0, pTop - 10, W, H - pTop + 10);
                g.fillStyle = '#fff'; g.font = `bold 34px ${CARD_FONT}`; g.textAlign = 'left'; g.fillText(fmtD(hd), px, pTop + 2);
                g.textAlign = 'right'; g.font = `500 28px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.85)';
                if (prof.hasEle) g.fillText(`${Math.round(he)} m`, px + pw, pTop + 2);
                if (prof.hasEle) {
                    g.globalAlpha = 0.30; g.drawImage(pc, 0, 0); g.globalAlpha = 1;
                    g.save(); g.beginPath(); g.rect(0, 0, X(hd) , H); g.clip(); g.drawImage(pc, 0, 0); g.restore();
                    g.beginPath(); s.forEach((i, q) => (q ? g.lineTo(X(sd[q]), Y(prof.ele[i])) : g.moveTo(X(sd[q]), Y(prof.ele[i])))); g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,.35)'; g.stroke();
                    g.beginPath(); for (let q = 0; q <= k; q++) { const xx = X(sd[q]), yy = Y(prof.ele[s[q]]); if (q) g.lineTo(xx, yy); else g.moveTo(xx, yy); } g.lineTo(X(hd), Y(he)); g.lineWidth = 4; g.strokeStyle = '#fff'; g.stroke();
                    g.beginPath(); g.moveTo(X(hd), pTop + 14); g.lineTo(X(hd), pTop + ph); g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,.7)'; g.stroke();
                    g.beginPath(); g.arc(X(hd), Y(he), 8, 0, 6.2832); g.fillStyle = '#fff'; g.fill();
                }
                // pie: logo (siempre, opaco) y atribución
                let wmW = 0;
                if (wm) { wmW = Math.min(250, 52 * wm.naturalWidth / wm.naturalHeight); const wH = wmW * wm.naturalHeight / wm.naturalWidth; g.drawImage(wm, W - 36 - wmW, H - 24 - wH, wmW, wH); }
                if (attr) {
                    g.font = `400 14px ${CARD_FONT}`; g.fillStyle = 'rgba(255,255,255,.72)'; g.textAlign = 'left';
                    const maxW = W - 72 - (wmW ? wmW + 20 : 0); let ln = attr; while (ln.length > 4 && g.measureText(ln).width > maxW) ln = ln.slice(0, -2);
                    g.fillText(ln === attr ? attr : ln.trimEnd() + '…', 36, H - 28);
                }
            };
            draw(0);
            msg(`Se grabará en tiempo real (${T_ALL.toFixed(0)} s). Deja la pantalla encendida y esta ventana visible hasta que termine.`);
            const rec = $('#ox-vm-rec'); rec.disabled = false;
            const modeBox = $('#ox-vm-mode'), fbtn = modeBox.querySelector('[data-m="follow"]');
            fbtn.disabled = !bg;   // sin mapa base capturable no hay cámara que seguir
            const setMode = (mm) => {
                mode = mm; T_MOVE = mm === 'follow' ? clamp(10 + kmTot * 0.5, 12, 24) : 12.6; T_ALL = T_INTRO + T_MOVE + T_END;
                modeBox.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m === mm));
                msg(`Se grabará en tiempo real (${T_ALL.toFixed(0)} s). Deja la pantalla encendida y esta ventana visible hasta que termine.${mm === 'follow' ? ' Antes se recorre la ruta para cargar el mapa.' : ''}`);
            };
            modeBox.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && !b.disabled && !rec.disabled) setMode(b.dataset.m); });
            rec.addEventListener('click', async () => {
                rec.disabled = true; modeBox.querySelectorAll('button').forEach((b) => { b.disabled = true; });
                // Modo "seguir": la cámara real del mapa va tras el punto; antes se recorre la ruta para que carguen las teselas.
                let follow = null;
                if (mode === 'follow') {
                    const map = window.map, canvas = map.getCanvas(), cwCss = canvas.clientWidth, chCss = canvas.clientHeight, A = W / H;
                    const cw = Math.min(cwCss, chCss * A), ch = cw / A, cx0 = (cwCss - cw) / 2, cy0 = (chCss - ch) / 2, kk = W / cw;
                    const rx = canvas.width / canvas.clientWidth, ry = canvas.height / canvas.clientHeight;
                    const widthM = clamp(prof.total * 0.12, 600, 6000);
                    const latM = prof.coords[s[Math.floor(s.length / 2)]][1];
                    const zoom = clamp(Math.log2(78271.517 * Math.cos(latM * Math.PI / 180) * cw / widthM), 11, 17);
                    const sideM = cw * 0.07;
                    const pad = { top: cy0 + ch * F.top, bottom: (chCss - cy0 - ch) + ch * F.bottom, left: cx0 + sideM, right: (cwCss - cx0 - cw) + sideM };
                    const cam = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: map.getPitch() };
                    let pad0 = null; try { if (typeof map.getPadding === 'function') pad0 = map.getPadding(); } catch (_) {}
                    const hide = ['ox-track-line', 'ox-track-casing', 'ox-slope-line', 'ox-hl-line', 'ox-hl-casing', 'ox-trail-line', 'ox-trail-casing'].filter((id) => { try { return map.getLayer(id); } catch (_) { return false; } });
                    hide.forEach((id) => map.setLayoutProperty(id, 'visibility', 'none'));
                    const headLL = (f) => {
                        const target = f * span; let k = 0; while (k < sd.length - 2 && sd[k + 1] < target) k++;
                        const u = clamp((target - sd[k]) / Math.max(1e-9, sd[k + 1] - sd[k]), 0, 1), a = prof.coords[s[k]], b2 = prof.coords[s[k + 1]];
                        return [a[0] + (b2[0] - a[0]) * u, a[1] + (b2[1] - a[1]) * u];
                    };
                    const idle = () => new Promise((res) => { const to = setTimeout(res, 2200); map.once('idle', () => { clearTimeout(to); res(); }); map.triggerRepaint(); });
                    // pase previo: una parada cada ~medio ancho de pantalla
                    const nStops = clamp(Math.round(prof.total / (widthM * 0.5)), 2, 60);
                    for (let q = 0; q <= nStops && this._vidOpen && tok === this._vidTok; q++) {
                        msg(`Preparando el mapa… ${Math.round((q / nStops) * 100)} %`);
                        map.jumpTo({ center: headLL(q / nStops), zoom, padding: pad, bearing: 0, pitch: 0 });
                        await idle();
                    }
                    if (!this._vidOpen || tok !== this._vidTok) { hide.forEach((id) => { try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); } catch (_) {} }); try { map.easeTo({ ...cam, ...(pad0 ? { padding: pad0 } : {}), duration: 0 }); } catch (_) {} return; }
                    follow = {
                        restore: () => { hide.forEach((id) => { try { if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'visible'); } catch (_) {} }); try { map.easeTo({ ...cam, ...(pad0 ? { padding: pad0 } : {}), duration: 300 }); } catch (_) {} },
                        frame: (tt) => new Promise((res) => {
                            let fin = false;
                            const go = () => {
                                if (fin) return; fin = true; clearTimeout(to);
                                followCap = () => {
                                    g.fillStyle = '#e9ecef'; g.fillRect(0, 0, W, H);
                                    try { g.drawImage(canvas, cx0 * rx, cy0 * ry, cw * rx, ch * ry, 0, 0, W, H); } catch (_) { /* mapa no copiable */ }
                                    return s.map((i) => { const q = map.project([prof.coords[i][0], prof.coords[i][1]]); return [(q.x - cx0) * kk, (q.y - cy0) * kk]; });
                                };
                                draw(tt); res();
                            };
                            const to = setTimeout(go, 600);
                            map.once('render', go);
                            map.jumpTo({ center: headLL(ease(tt)), zoom, padding: pad, bearing: 0, pitch: 0 });
                            map.triggerRepaint();
                        })
                    };
                }
                msg('Grabando…');
                const stream = cv.captureStream(30);
                let mr;
                try { mr = mime ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2500000 }) : new MediaRecorder(stream, { videoBitsPerSecond: 2500000 }); }
                catch (e) { msg('No se ha podido iniciar la grabación en este navegador.'); rec.disabled = false; return; }
                this._vidRec = mr;
                const chunks = [];
                mr.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
                const done = new Promise((res) => { mr.onstop = res; });
                mr.start();
                const t0 = performance.now();
                if (follow) {
                    try {
                        for (;;) {
                            if (!this._vidOpen || tok !== this._vidTok) break;
                            const t = (performance.now() - t0) / 1000;
                            await follow.frame(Math.min(t, T_ALL));
                            $('#ox-vm-msg').textContent = `Grabando… ${Math.max(0, Math.ceil(T_ALL - t))} s`;
                            if (t >= T_ALL) break;
                            await new Promise((r) => requestAnimationFrame(r));
                        }
                    } finally { followCap = null; follow.restore(); }
                } else await new Promise((res) => {
                    const tick = () => {
                        if (!this._vidOpen || tok !== this._vidTok) return res();
                        const t = (performance.now() - t0) / 1000;
                        draw(Math.min(t, T_ALL));
                        $('#ox-vm-msg').textContent = `Grabando… ${Math.max(0, Math.ceil(T_ALL - t))} s`;
                        if (t >= T_ALL) return res();
                        requestAnimationFrame(tick);
                    };
                    tick();
                });
                try { if (mr.state !== 'inactive') mr.stop(); } catch (_) {}
                await done;
                if (!this._vidOpen || tok !== this._vidTok) return;
                const type = (mr.mimeType || mime || 'video/webm').split(';')[0];
                const ext = /mp4/.test(type) ? 'mp4' : 'webm';
                const blob = new Blob(chunks, { type });
                const base = (routeName || 'ruta').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim().slice(0, 60) || 'ruta';
                const file = new File([blob], `${base} video.${ext}`, { type });
                this._vidFile = file; this._vidUrl = URL.createObjectURL(blob);
                const stage = $('#ox-vm-stage');
                stage.innerHTML = `<video id="ox-vm-v" src="${this._vidUrl}" controls playsinline muted loop></video>`;
                const v = stage.firstChild; try { v.play(); } catch (_) {}
                msg(ext === 'webm' ? 'Vídeo en formato WebM: algunas apps de mensajería no lo aceptan. En iPhone sale en MP4.' : `Vídeo listo (${(blob.size / 1048576).toFixed(1)} MB).`);
                rec.style.display = 'none';
                const dl = $('#ox-vm-dl'), sh = $('#ox-vm-share'); dl.style.display = '';
                dl.addEventListener('click', () => { const a = document.createElement('a'); a.href = this._vidUrl; a.download = file.name; document.body.appendChild(a); a.click(); a.remove(); });
                let can = false; try { can = !!(navigator.share && navigator.canShare && navigator.canShare({ files: [file] })); } catch (_) { can = false; }
                if (can) {
                    sh.style.display = '';
                    sh.addEventListener('click', () => {
                        let pr; try { pr = navigator.share({ files: [file], title: base }); } catch (err) { pr = Promise.reject(err); }
                        pr.catch((err) => { if (!(err && err.name === 'AbortError')) dl.click(); });
                    });
                }
                const again = document.createElement('button'); again.type = 'button'; again.textContent = 'Grabar de nuevo';
                again.addEventListener('click', () => this._openShareVideo());
                modeBox.style.display = 'none';
                $('.ox-vm-act').appendChild(again);
            });
        }

        _cardEnable() {
            const f = this._cardFile, sh = document.getElementById('ox-cm-share'), dl = document.getElementById('ox-cm-dl');
            if (dl) dl.disabled = !f;
            if (sh) {
                let can = false;
                try { can = !!(f && navigator.share && navigator.canShare && navigator.canShare({ files: [f] })); } catch (_) { can = false; }
                sh.disabled = !can;
                sh.style.display = (navigator.share && navigator.canShare) ? '' : 'none';
            }
        }

        _cardDownload() {
            const f = this._cardFile;
            if (!f) return;
            const url = URL.createObjectURL(f);
            const a = document.createElement('a');
            a.href = url; a.download = f.name;
            document.body.appendChild(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        }

        // ---------------------------------------------------------------- maquetación del PDF
        _pdfShortPref() {
            try { return localStorage.getItem('otromundo_orux_pdf_ver') === 'short'; } catch (_) { return false; }
        }

        // short: versión para compartir (portada, perfil y tabla de subidas).
        _buildPdf(jsPDF, mapImg, lang, short) {
            const L = PDF_I18N[lang] || PDF_I18N.es;
            const p = this.planner, prof = this._prof;
            const sd = this._summaryData();
            const doc = new jsPDF({ unit: 'mm', format: 'a4' });
            const PW = 210, M = 14, CW = PW - 2 * M, BOT = 282;
            const DARK = [30, 34, 38], GRAY = [120, 128, 134], ACC = rgb(ACCENT), LINE = [220, 226, 229];
            let y = 0;

            const bandRangeOf = (i) => (i === 0 ? '< -3 %' : i === 4 ? '> +12 %' : L.bandRange[i - 1]);
            const col = (hex, fb) => (/^#[0-9a-f]{6}$/i.test(hex || '') ? rgb(hex) : (fb || ACC));
            const fill = (c) => doc.setFillColor(c[0], c[1], c[2]);
            const stroke = (c) => doc.setDrawColor(c[0], c[1], c[2]);
            const ink = (c) => doc.setTextColor(c[0], c[1], c[2]);
            const font = (size, bold) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); };
            const text = (s, x, yy, o) => doc.text(pdfText(s), x, yy, o);
            const ensure = (h) => { if (y + h > BOT) { doc.addPage(); y = M; } };
            const fit = (s, maxW) => {
                s = pdfText(s);
                if (doc.getTextWidth(s) <= maxW) return s;
                while (s.length > 1 && doc.getTextWidth(s + '...') > maxW) s = s.slice(0, -1);
                return s + '...';
            };
            const section = (title) => {
                ensure(16); y += 3;
                font(10.5, true); ink(ACC); text(title, M, y + 4);
                stroke(LINE); doc.setLineWidth(0.25); doc.line(M, y + 6, M + CW, y + 6);
                y += 9;
            };

            const frame = (x, yy, w, h, totalM, yMin, yMax, pre, nx = 6) => {
                if (yMax - yMin < 20) { const m = (yMax + yMin) / 2; yMin = m - 10; yMax = m + 10; }
                else { const pad = Math.max(5, (yMax - yMin) * 0.08); yMin -= pad; yMax += pad; }
                const xOf = (d) => x + (totalM > 0 ? d / totalM : 0) * w;
                const yOf = (e) => yy + ((yMax - e) / (yMax - yMin)) * h;
                if (pre) pre(xOf, yOf);
                doc.setLineWidth(0.15); font(6.5, false); ink(GRAY);
                const yStep = niceStep((yMax - yMin) / 4);
                for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax; v += yStep) {
                    stroke(LINE); doc.line(x, yOf(v), x + w, yOf(v));
                    text(String(Math.round(v)), x - 1.5, yOf(v) + 0.8, { align: 'right' });
                }
                const xStep = niceStep(totalM / 1000 / nx);
                for (let k = 0; k * xStep * 1000 <= totalM; k++) {
                    const xx = xOf(k * xStep * 1000);
                    stroke([238, 241, 243]); doc.line(xx, yy, xx, yy + h);
                    text(comma(+(k * xStep).toFixed(2)) + (k === 0 ? ' km' : ''), xx, yy + h + 3.5, { align: 'center' });
                }
                stroke([170, 178, 183]); doc.setLineWidth(0.25); doc.rect(x, yy, w, h, 'S');
                return { xOf, yOf, bottom: yy + h };
            };

            const table = (cols, rows) => {
                const rh = 6.2;
                const head = () => {
                    ensure(rh * 2);
                    fill([235, 240, 242]); doc.rect(M, y, CW, rh, 'F');
                    font(7.5, true); ink(DARK);
                    let x = M;
                    cols.forEach((c) => { text(c.h, c.a === 'right' ? x + c.w - 1.5 : x + 1.5, y + 4.2, c.a === 'right' ? { align: 'right' } : undefined); x += c.w; });
                    y += rh;
                };
                head();
                rows.forEach((row) => {
                    if (y + rh > BOT) { doc.addPage(); y = M; head(); }
                    font(8, false); ink(DARK);
                    let x = M;
                    cols.forEach((c, i) => {
                        const v = row[i];
                        if (v && v.swatch) { fill(col(v.swatch, ACC)); doc.rect(x + 1.5, y + 1.6, 2.6, 2.6, 'F'); text(fit(v.t, c.w - 7), x + 5.2, y + 4.3); }
                        else text(c.a === 'right' ? String(v) : fit(String(v), c.w - 3), c.a === 'right' ? x + c.w - 1.5 : x + 1.5, y + 4.3, c.a === 'right' ? { align: 'right' } : undefined);
                        x += c.w;
                    });
                    stroke(LINE); doc.setLineWidth(0.15); doc.line(M, y + rh, M + CW, y + rh);
                    y += rh;
                });
                y += 2;
            };

            const bars = (items) => {
                font(8, false);   // la barra termina antes del texto de la derecha más largo
                const rw = Math.max(40, ...items.map((it) => doc.getTextWidth(pdfText(it.right)) + 3));
                items.forEach((it) => {
                    ensure(8);
                    font(8.5, true); ink(DARK); text(it.name, M, y + 3.4);
                    if (it.sub) { font(6.5, false); ink(GRAY); text(it.sub, M, y + 6.2); }
                    const bx = M + 40, bw = CW - 40 - rw;
                    fill([238, 241, 243]); doc.rect(bx, y + 1.2, bw, 3.2, 'F');
                    fill(it.color); doc.rect(bx, y + 1.2, Math.max(0.01, bw * it.pct / 100), 3.2, 'F');
                    font(8, false); ink(DARK); text(it.right, M + CW, y + 3.8, { align: 'right' });
                    y += 7.5;
                });
            };

            // ---------- cabecera ----------
            fill([18, 18, 20]); doc.rect(0, 0, PW, 22, 'F');
            const lg = this._pdfLogo;
            if (lg && lg.w && lg.h) {   // logo en lugar del título de texto (alto 11 mm, ancho máx. 80 mm)
                let lh = 11, lw = lh * lg.w / lg.h;
                if (lw > 80) { lw = 80; lh = lw * lg.h / lg.w; }
                try { doc.addImage(lg.data, 'PNG', M, 4 + (11 - lh) / 2, lw, lh); }
                catch (_) { font(16, true); ink([255, 255, 255]); text('OtroMundo · OruxMaps', M, 11); }
            } else { font(16, true); ink([255, 255, 255]); text('OtroMundo · OruxMaps', M, 11); }
            font(9, false); ink(ACC); text(p.trackName ? fit(L.headerSub + ' · ' + pdfText(p.trackName), CW) : L.headerSub, M, 17);
            font(8.5, false); ink([200, 205, 208]);
            text(new Date().toLocaleDateString(L.locale, { day: 'numeric', month: 'long', year: 'numeric' }), M + CW, 11, { align: 'right' });
            y = 29;
            font(8.5, false); ink(GRAY);
            text(fmtTpl(L.ptsTrack, { n: prof.n, dist: fmtKm(prof.total) }) + (p.activity ? '  ·  ' + String(p.activity).slice(0, 40) : '') + (this._elevBase ? '  ·  ' + ({ es: 'Altitud: DEM (Mapterhorn)', en: 'Elevation: DEM (Mapterhorn)' }[lang] || 'Elevation: DEM (Mapterhorn)') : ''), M, y);
            y += 4;

            // ---------- mapa o croquis ----------
            if (mapImg) {
                const ratio = mapImg.h / mapImg.w;
                let w = CW, h = w * ratio;
                if (h > 80) { h = 80; w = h / ratio; }
                const x = M + (CW - w) / 2;
                doc.addImage(mapImg.url, 'JPEG', x, y, w, h);
                stroke([190, 196, 200]); doc.setLineWidth(0.2); doc.rect(x, y, w, h, 'S');
                y += h + 2.5;
                font(6, false); ink(GRAY);
                doc.splitTextToSize(pdfText(this._mapAttribution(L)), CW).forEach((ln) => { doc.text(ln, M, y); y += 2.7; });
                y += 1;
                if (prof.hasEle && this._getClimbs(prof).length) {
                    const note = { es: 'Números naranjas: subidas destacadas.', en: 'Orange numbers: main climbs.', fr: 'Numéros orange : montées principales.',
                        de: 'Orange Zahlen: wichtigste Anstiege.', pt: 'Números laranja: principais subidas.', it: 'Numeri arancioni: salite principali.' };
                    text(note[lang] || note.es, M, y); y += 2.7;
                }
            } else {
                this._pdfSketch(doc, M, y, CW, 62, prof, { fill, stroke, ink, font, text, col, ACC, GRAY }, L);
                y += 64;
            }

            // ---------- tarjetas resumen ----------
            const cw5 = (CW - 4 * 2) / 5, ch = 15, cardRows = Math.ceil(sd.cards.length / 5);
            sd.cards.forEach(([label, value], i) => {
                const cx = M + (i % 5) * (cw5 + 2), cy = y + Math.floor(i / 5) * (ch + 2);
                fill([244, 247, 248]); stroke(LINE); doc.setLineWidth(0.2); doc.roundedRect(cx, cy, cw5, ch, 1.5, 1.5, 'FD');
                font(6.3, false); ink(GRAY); text(fit(L.cards[label] || label, cw5 - 4), cx + 2, cy + 4.6);
                font(10, true); ink(DARK); text(fit(String(value).replace(/ ppm$/, ' ' + L.hrUnit), cw5 - 4), cx + 2, cy + 11);
            });
            y += cardRows * (ch + 2) + 2;
            if (sd.ts) {
                font(7, false); ink(GRAY);
                text(L.gpxTimeNote, M, y);
                y += 4;
            } else if (sd.isOriginal) {
                font(7, false); ink(GRAY);
                const climbPart = sd.climbSec > 0 ? fmtTpl(L.estClimbPart, { time: fmtTime(sd.climbSec), climb: sd.pace.climb }) : '';
                text(fmtTpl(L.estTimeNote, { kmh: sd.pace.kmh, climb: climbPart }), M, y);
                y += 4;
            }

            // ---------- dificultad estimada (insignia) ----------
            const dg = this._diffForPdf(sd);
            if (dg) {
                const a = dg.a, LD = L.diff, dec = (v) => (lang === 'en' ? v : v.replace('.', ','));
                const bh = 18;
                ensure(bh + 10);
                fill([244, 247, 248]); stroke(LINE); doc.setLineWidth(0.2); doc.roundedRect(M, y, CW, bh, 1.5, 1.5, 'FD');
                const pc = rgb(a.color);
                fill(pc); doc.roundedRect(M + 3, y + 3, 46, 8.5, 4.2, 4.2, 'F');
                ink((0.299 * pc[0] + 0.587 * pc[1] + 0.114 * pc[2]) > 150 ? [20, 20, 20] : [255, 255, 255]);
                font(9, true); text(fit(LD.levels[a.level], 42), M + 26, y + 8.9, { align: 'center' });
                font(6.3, false); ink(GRAY); text(fit(LD.title + ' · ' + LD.tabs[a.key], 74), M + 54, y + 5.4);
                font(10, true); ink(DARK); text(LD.index + ' ' + a.index, M + 54, y + 11);
                // escala de 5 niveles con marcador
                const sx = M + CW - 66, sw = 62;
                DIFF_LEVELS.forEach((lv, k) => { fill(rgb(lv.color)); doc.rect(sx + k * (sw / 5), y + 4.5, sw / 5, 3, 'F'); });
                const mx = sx + (Math.min(a.index, 125) / 125) * sw;
                fill([30, 34, 38]); doc.rect(mx - 0.4, y + 3.2, 0.8, 5.6, 'F');
                font(7, false); ink(GRAY);
                const comp = dec(a.km.toFixed(1)) + ' km' + (a.noEle ? '' : ' · +' + Math.round(a.dp) + ' m · -' + Math.round(a.dm) + ' m' + (a.steepKm >= 0.05 ? ' · ' + dec(a.steepKm.toFixed(1)) + ' km ' + LD.steep : ''));
                text(fit(comp, CW - 8), M + 3, y + 15);
                y += bh + 2.5;
                if (dg.realSec > 0) {
                    const est = a.hours * 3600, pct = Math.round((dg.realSec / est - 1) * 100);
                    font(7, false); ink(GRAY);
                    text(fit(fmtTpl(LD.estReal, { est: fmtTime(est), real: fmtTime(dg.realSec), pct: (pct > 0 ? '+' : '') + pct + ' %' }), CW), M, y + 1);
                    y += 4.5;
                }
                font(6.5, false); ink(GRAY);
                doc.splitTextToSize(pdfText(a.noEle ? LD.noEle : LD.note), CW).forEach((ln) => { doc.text(ln, M, y + 1); y += 3.2; });
                y += 3;
            }

            // ---------- perfil de elevación ----------
            if (prof.hasEle) {
                const room = BOT - y - 23;   // si cabe algo más bajo en la página actual (la portada), se ajusta
                const H = room >= 30 && room < 52 ? room : 52;
                ensure(H + 22);
                section(L.secElevation);
                const cx = M + 9, cw = CW - 11;
                const f = frame(cx, y, cw, H, prof.total, prof.min, prof.max);
                const s = this._samples(prof);
                this._pdfArea(doc, f, prof, 0, prof.total, cw);
                doc.setLineWidth(0.55);
                try { doc.setLineCap('round'); } catch (_) {}
                stroke([40, 40, 44]);
                for (let k = 0; k < s.length - 1; k++) {
                    doc.line(f.xOf(prof.dist[s[k]]), f.yOf(prof.ele[s[k]]), f.xOf(prof.dist[s[k + 1]]), f.yOf(prof.ele[s[k + 1]]));
                }
                const dot = (i, c, label, dy) => {
                    const x = f.xOf(prof.dist[i]), yy = f.yOf(prof.ele[i]);
                    fill(c); doc.circle(x, yy, 0.9, 'F');
                    font(6.5, true); ink(DARK);
                    text(label, Math.min(Math.max(x, cx + 8), cx + cw - 8), yy + dy, { align: 'center' });
                };
                (p.points || []).forEach((pt, k) => {
                    if (!(pt && (pt.isCustomName || pt.linkedPoiId))) return;
                    const i = this._ptIdx[k]; if (i == null) return;
                    dot(i, [255, 255, 255], String(pt.name || '').slice(0, 14), -2);
                    stroke(ACC); doc.setLineWidth(0.3); doc.circle(f.xOf(prof.dist[i]), f.yOf(prof.ele[i]), 1.1, 'S');
                });
                y = f.bottom + 8;
                let lx = M + 9;
                font(6.5, false);
                BANDS.forEach((b, idx) => {
                    const rng = bandRangeOf(idx);
                    fill(rgb(b.color)); doc.rect(lx, y - 1.8, 4, 1.6, 'F');
                    ink(GRAY); text(rng, lx + 5, y - 0.4);
                    lx += 5 + doc.getTextWidth(pdfText(rng)) + 4;
                });
                y += 3;

                if (!short) {
                const tx = this._timeExtras();
                const hsPdf = this._hrStats(), hbPdf = hsPdf ? this._hrBands(hsPdf) : null;
                ensure(52);
                section(L.secSlopes);
                bars(BANDS.map((b, i) => {
                    const pct = prof.total > 0 ? (prof.bandM[i] / prof.total) * 100 : 0;
                    const sp = (tx && tx.bandT[i] > 0 ? `  ·  ${comma((tx.bandD[i] / tx.bandT[i] * 3.6).toFixed(1))} km/h  ·  ${fmtTime(tx.bandT[i])}` : '')
                        + (hbPdf && hbPdf[i] > 0 ? `  ·  ${Math.round(hbPdf[i])} ${L.hrUnit}` : '');
                    return { name: L.bands[i], sub: bandRangeOf(i), color: rgb(b.color), pct, right: `${fmtKm(prof.bandM[i])}  ·  ${Math.round(pct)} %${sp}` };
                }));
                if (tx && tx.stops.length) {
                    section(fmtTpl(L.secStops, { n: tx.stops.length, sum: fmtTime(tx.stopSum) }));
                    table(
                        [{ h: L.stopCols[0], w: 9 }, { h: L.stopCols[1], w: 22, a: 'right' }, { h: L.stopCols[2], w: 28, a: 'right' }, { h: L.stopCols[3], w: 24, a: 'right' },
                         { h: L.stopCols[4], w: 40, a: 'right' }, { h: L.stopCols[5], w: CW - 123, a: 'right' }],
                        tx.stops.map((x, k) => [String(k + 1), comma((x.dist / 1000).toFixed(1)), fmtDur(x.dur) + (x.dur >= 600 ? ' *' : ''),
                            Math.round(x.ele) + ' m', fmtDur(x.sinceStart), fmtDur(x.sinceLast)])
                    );
                    font(6.5, false); ink(GRAY);
                    const shortPart = tx.short.n
                        ? fmtTpl(L.stopShort, { n: tx.short.n, word: tx.short.n === 1 ? L.stopShort1 : L.stopShortN, dur: fmtTime(tx.short.dur) })
                        : '';
                    text(L.stopFoot + shortPart, M, y); y += 4;
                }
                }
            } else {
                font(8.5, false); ink(GRAY);
                text(L.noEleNote, M, y + 4);
                y += 8;
            }

            // ---------- frecuencia cardiaca ----------
            const hs = this._hrStats();
            if (hs && !short) {
                const zn = this._hrZones(hs), H = 46;
                ensure(H + 34);
                section(L.secHr);
                const cx = M + 9, cw = CW - 11, top = y;
                const tint = (hex, t) => rgb(hex).map((v) => Math.round(255 - (255 - v) * t));
                const f = frame(cx, y, cw, H, prof.total, hs.lo, hs.hi, (xOf, yOf) => {
                    const edges = [-1e6].concat(zn.bounds, [1e6]);
                    for (let z = 0; z < 5; z++) {
                        const yA = Math.max(top, Math.min(top + H, yOf(edges[z + 1]))), yB = Math.max(top, Math.min(top + H, yOf(edges[z])));
                        if (yB - yA > 0.1) { fill(tint(HR_ZONE_COLORS[z], 0.28)); doc.rect(cx, yA, cw, yB - yA, 'F'); }
                    }
                });
                const s = this._samples(prof);
                if (prof.hasEle) {   // altitud como referencia (sin escala), en gris claro
                    const span = Math.max(1, prof.max - prof.min);
                    stroke([160, 166, 170]); doc.setLineWidth(0.3);
                    for (let k = 0; k < s.length - 1; k++) {
                        const ya = f.bottom - ((prof.ele[s[k]] - prof.min) / span) * H * 0.5, yb = f.bottom - ((prof.ele[s[k + 1]] - prof.min) / span) * H * 0.5;
                        doc.line(f.xOf(prof.dist[s[k]]), ya, f.xOf(prof.dist[s[k + 1]]), yb);
                    }
                }
                stroke([214, 40, 90]); doc.setLineWidth(0.5);
                try { doc.setLineCap('round'); } catch (_) {}
                for (let k = 0; k < s.length - 1; k++) {
                    doc.line(f.xOf(prof.dist[s[k]]), f.yOf(hs.sm[s[k]]), f.xOf(prof.dist[s[k + 1]]), f.yOf(hs.sm[s[k + 1]]));
                }
                y = f.bottom + 7;
                font(6.5, false); ink(GRAY); text(L.hrLegend, cx, y); y += 3;
                bars(L.hrZones.map((nm, i) => {
                    const pct = zn.total > 0 ? (zn.w[i] / zn.total) * 100 : 0;
                    const lo = i === 0 ? 0 : zn.bounds[i - 1], hi = i === 4 ? 0 : zn.bounds[i];
                    const rng = i === 0 ? `< ${hi} ${L.hrUnit}` : i === 4 ? `> ${lo} ${L.hrUnit}` : `${lo}-${hi} ${L.hrUnit}`;
                    const amount = zn.w[i] < (zn.byTime ? 30 : 50) ? '-' : (zn.byTime ? fmtTime(zn.w[i]) : fmtKm(zn.w[i]));
                    return { name: nm, sub: rng, color: rgb(HR_ZONE_COLORS[i]), pct, right: `${amount}  ·  ${Math.round(pct)} %` };
                }));
                font(6.5, false); ink(GRAY); text(fmtTpl(L.hrNote, { max: zn.max }), M, y + 2.5); y += 6.5;
            }

            if (!short) {
            // ---------- potencia y cadencia ----------
            [['pow', [230, 140, 0], 'W'], ['cad', [0, 150, 170], 'rpm']].forEach(([key, lineCol, unit]) => {
                const st = this._sensorStats(key);
                if (!st) return;
                const SS = PDF_SENS_I18N[lang] || PDF_SENS_I18N.es, H = 40;
                ensure(H + 40);
                section(SS[key]);
                const stats = [`${SS.avg} ${Math.round(st.avg)} ${unit}`, `${SS.avgNz} ${Math.round(st.avgNz)} ${unit}`, `${SS.max} ${Math.round(st.max)} ${unit}`];
                if (key === 'pow' && st.np) stats.push(`${SS.np} ${Math.round(st.np)} ${unit}`);
                if (key === 'pow' && st.kj != null) stats.push(`${SS.work} ${Math.round(st.kj)} kJ`);
                stats.push(`${key === 'pow' ? SS.zero : SS.noPedal}: ${Math.round(st.pctZero)} %`);
                font(8.5, false); ink(GRAY); text(stats.join('  ·  '), M, y); y += 3.5;
                const yMax = Math.max(10, Math.ceil(st.smMax / 10) * 10);
                const cx = M + 9, cw = CW - 11;
                const f = frame(cx, y, cw, H, prof.total, 0, yMax);
                const s = this._samples(prof);
                if (prof.hasEle && prof.max > prof.min) {
                    stroke([170, 176, 180]); doc.setLineWidth(0.3);
                    for (let k = 0; k < s.length - 1; k++) {
                        const ya = f.bottom - ((prof.ele[s[k]] - prof.min) / (prof.max - prof.min)) * H * 0.5, yb = f.bottom - ((prof.ele[s[k + 1]] - prof.min) / (prof.max - prof.min)) * H * 0.5;
                        doc.line(f.xOf(prof.dist[s[k]]), ya, f.xOf(prof.dist[s[k + 1]]), yb);
                    }
                }
                stroke(lineCol); doc.setLineWidth(0.4);
                try { doc.setLineCap('round'); } catch (_) {}
                for (let k = 0; k < s.length - 1; k++) {
                    doc.line(f.xOf(prof.dist[s[k]]), f.yOf(st.sm[s[k]]), f.xOf(prof.dist[s[k + 1]]), f.yOf(st.sm[s[k + 1]]));
                }
                y = f.bottom + 7;
                font(6.5, false); ink(GRAY); text(key === 'pow' ? SS.legPow : SS.legCad, cx, y); y += 3;
                bars(st.bins.map((b, i) => {
                    const pct = (st.bt[i] / st.wSum) * 100;
                    const nm = i === 0 ? (key === 'pow' ? '0 W' : SS.noPedal) : b.n.replace(/\u2013/g, '-');
                    const amount = st.byTime ? fmtTime(st.bt[i]) : fmtKm(st.bt[i]);
                    return { name: nm, color: lineCol, pct, right: `${amount}  ·  ${Math.round(pct)} %` };
                }));
                if (key === 'pow') { font(6.5, false); ink(GRAY); text(SS.npNote, M, y); y += 4; }
            });

            // ---------- temperatura ----------
            {
                const st = this._tempStats();
                if (st) {
                    const SS = PDF_SENS_I18N[lang] || PDF_SENS_I18N.es, H = 40, t1 = (v) => comma(v.toFixed(1)) + ' °C';
                    ensure(H + 30);
                    section(SS.temp);
                    font(8.5, false); ink(GRAY);
                    text([`${SS.avg} ${t1(st.avg)}`, `${SS.min} ${t1(st.min)}`, `${SS.max} ${t1(st.max)}`].join('  ·  '), M, y); y += 3.5;
                    const cx = M + 9, cw = CW - 11;
                    const f = frame(cx, y, cw, H, prof.total, st.smMin, st.smMax);
                    const s = this._samples(prof);
                    stroke([210, 60, 60]); doc.setLineWidth(0.4);
                    try { doc.setLineCap('round'); } catch (_) {}
                    for (let k = 0; k < s.length - 1; k++) doc.line(f.xOf(prof.dist[s[k]]), f.yOf(st.sm[s[k]]), f.xOf(prof.dist[s[k + 1]]), f.yOf(st.sm[s[k + 1]]));
                    y = f.bottom + 7;
                    font(6.5, false); ink(GRAY); text(SS.legTemp.replace(/\s*Línea gris.*$|\s*Grey line.*$|\s*Ligne grise.*$|\s*Graue Linie.*$|\s*Linha cinzenta.*$|\s*Linea grigia.*$/, ''), cx, y); y += 5;
                }
            }

            // ---------- reparto por perfil ----------
            const mixed = this._profileBreakdown();
            if (mixed) {
                section(L.secProfile);
                const tot = mixed.reduce((a, x) => a + x.len, 0) || 1;
                bars(mixed.map((x) => ({
                    name: fit(p.getProfileLabel(x.key), 38), color: col(x.color, ACC), pct: (x.len / tot) * 100,
                    right: fmtKm(x.len) + (x.time > 0 ? '  ·  ' + fmtTime(x.time) : '')
                })));
            }
            }

            // ---------- subidas destacadas ----------
            const climbs = prof.hasEle ? this._getClimbs(prof) : [];
            if (climbs.length) {
                section(L.secClimbs);
                const wd = hs ? [9, 30, 22, 24, 24, 24, 27] : [9, 36, 24, 26, 28, 28, CW - 151];
                const ccols = L.climbCols.map((h, i) => ({ h, w: wd[i], a: i > 1 ? 'right' : undefined }));
                if (hs) ccols.push({ h: L.climbHrHead, w: CW - 160, a: 'right' });
                table(
                    ccols,
                    climbs.map((c, i) => [
                        String(i + 1),
                        fmtTpl(L.rangeTo, { a: comma((c.d0 / 1000).toFixed(1)), b: comma((c.d1 / 1000).toFixed(1)) }),
                        fmtKm(c.len),
                        '+' + Math.round(c.gain) + ' m',
                        fmtPct(c.avg, true),
                        fmtPct(c.max, true),
                        fmtTpl(L.rangeTo, { a: Math.round(c.z0), b: Math.round(c.z1) })
                    ].concat(hs ? [(() => { const r = this._hrRange(c.a, c.b); return r ? Math.round(r.avg) + ' / ' + Math.round(r.max) : '-'; })()] : []))
                );
            }

            if (!short) {
            // ---------- segmentos del GPX (solo con 2 o más <trkseg>) ----------
            if (this._trkSegs().length > 1) {
                const SL = PDF_SEG_I18N[lang] || PDF_SEG_I18N.es;
                const sit = this._segItems(), hasT = sit.some((x) => x.sec > 0);
                section(SL.sec);
                const cols = hasT
                    ? [{ h: SL.cols[0], w: 9 }, { h: SL.cols[1], w: CW - 9 - 22 - 36 - 28 - 28 }, { h: SL.cols[2], w: 22, a: 'right' }, { h: SL.cols[3], w: 36, a: 'right' }, { h: SL.cols[4], w: 28, a: 'right' }, { h: SL.cols[5], w: 28, a: 'right' }]
                    : [{ h: SL.cols[0], w: 9 }, { h: SL.cols[1], w: CW - 9 - 26 - 40 }, { h: SL.cols[2], w: 26, a: 'right' }, { h: SL.cols[3], w: 40, a: 'right' }];
                table(cols, sit.map((c, i) => {
                    const next = sit[i + 1];
                    const row = [String(i + 1), String(c.name), fmtKm(c.len), c.gl ? '+' + Math.round(c.gl.up) + ' / -' + Math.round(c.gl.down) + ' m' : '-'];
                    if (hasT) row.push(c.sec ? fmtDur(c.mv || c.sec) : '-', next && next.gapBefore ? fmtDur(next.gapBefore) : '-');
                    return row;
                }));
            }

            // ---------- comparativa de rutas o tramos ----------
            const routes = p.routesList || [];
            if (routes.length > 1) {
                const act = p.currentRouteIndex;
                const profs = routes.map((rt) => this._getProfile(rt.coordinates));
                const A = routes[act], Ap = profs[act];
                const asc = (rt, pr) => (Number.isFinite(rt.ascent) ? rt.ascent : Math.round(pr.gain));
                const dsc = (rt, pr) => (Number.isFinite(rt.descent) ? rt.descent : Math.round(pr.loss));
                if (profs.every((x) => x.hasEle)) {
                    section(L.secCompareChart);
                    ensure(52);
                    let yMin = Infinity, yMax = -Infinity, tot = 0;
                    profs.forEach((pr) => { yMin = Math.min(yMin, pr.min); yMax = Math.max(yMax, pr.max); tot = Math.max(tot, pr.total); });
                    const f = frame(M + 9, y, CW - 11, 42, tot, yMin, yMax);
                    const draw = (pr, i) => {
                        const s = this._samples(pr);
                        const c = i === act ? ACC : col(ALT_COLORS[(i - 1) % ALT_COLORS.length], [255, 152, 0]);
                        stroke(c); doc.setLineWidth(i === act ? 0.7 : 0.45);
                        if (i !== act) doc.setLineDashPattern([2, 1.4], 0);
                        for (let k = 0; k < s.length - 1; k++) doc.line(f.xOf(pr.dist[s[k]]), f.yOf(pr.ele[s[k]]), f.xOf(pr.dist[s[k + 1]]), f.yOf(pr.ele[s[k + 1]]));
                        doc.setLineDashPattern([], 0);
                    };
                    profs.forEach((pr, i) => { if (i !== act) draw(pr, i); });
                    draw(Ap, act);
                    y = f.bottom + 8;
                }
                section(L.secCompareTable);
                const sg = (v, fmt) => (v === 0 ? '0' : (v > 0 ? '+' : '-') + fmt(Math.abs(v)));
                table(
                    [{ h: L.cmpCols[0], w: 34 }, { h: L.cmpCols[1], w: 26, a: 'right' }, { h: L.cmpCols[2], w: 22, a: 'right' }, { h: L.cmpCols[3], w: 22, a: 'right' },
                     { h: L.cmpCols[4], w: 24, a: 'right' }, { h: L.cmpCols[5], w: 26, a: 'right' }, { h: L.cmpCols[6], w: CW - 154, a: 'right' }],
                    routes.map((rt, i) => {
                        const pr = profs[i], isAct = i === act;
                        const dKm = Math.round((pr.total - Ap.total) / 10) / 100, dT = timeToMin(rt.timeStr) - timeToMin(A.timeStr);
                        return [{ t: fmtTpl(L.routeLabel, { n: i + 1 }) + (isAct ? L.routeActive : ''), swatch: isAct ? ACCENT : ALT_COLORS[(i - 1) % ALT_COLORS.length] },
                            fmtKm(pr.total), asc(rt, pr) + ' m', dsc(rt, pr) + ' m', rt.timeStr || '-',
                            isAct ? '-' : sg(dKm, (v) => comma(v.toFixed(2)) + ' km'), isAct || !isFinite(dT) ? '-' : pdfText(fmtMinDelta(dT))];
                    })
                );
            }

            const tools = { doc, fill, stroke, ink, font, text, frame, section, table, ensure, M, CW, DARK, GRAY, LINE, lang, L,
                getY: () => y, setY: (v) => { y = v; }, newPage: () => { doc.addPage(); y = M; } };
            if (prof.hasEle) this._pdfRunSheets(tools);

            // ---------- comparativa con otro track ----------
            if (this._cmp && this._cmp.tb) {
                const c = this._cmp, es = lang === 'es';
                const T = es ? { sec: 'Comparativa con otro track', cov: 'Con el comparado se recorre el {a} % de este track, y este cubre el {b} % del comparado (a menos de 30 m).',
                    low: 'Parecen rutas distintas: la diferencia de tiempo y las comparaciones punto a punto no son fiables.', charts: 'Gráficas comparadas', cols: ['', 'Este track', 'Comparado', 'Dif.'],
                    note: 'Dif. = este track menos el comparado.', dt: 'Diferencia de tiempo (min; sube = más lento)', runs: 'Tramos de este track fuera del comparado' }
                    : { sec: 'Comparison with another track', cov: 'The compared track covers {a} % of this one, and this one covers {b} % of it (within 30 m).',
                    low: 'These look like different routes: the time difference and point-by-point comparisons are not reliable.', charts: 'Compared charts', cols: ['', 'This track', 'Compared', 'Diff.'],
                    note: 'Diff. = this track minus the compared one.', dt: 'Time difference (min; up = slower)', runs: 'Sections of this track off the compared one' };
                const lab = es ? {} : { 'Distancia': 'Distance', 'Desnivel +': 'Ascent', 'Desnivel −': 'Descent', 'Altitud máx.': 'Max elevation', 'Tiempo': 'Time', 'En movimiento': 'Moving time', 'Vel. media mov.': 'Avg moving speed', 'Pulso medio': 'Avg heart rate', 'Potencia media': 'Avg power', 'Cadencia media': 'Avg cadence' };
                section(T.sec);
                font(8, false); ink(GRAY);
                text(fit(String(p.trackName || 'Track'), CW / 2 - 2) + '  vs  ' + fit(String(c.tb.name || 'Track'), CW / 2 - 2), M, y + 3); y += 6;
                const apart = Math.min(c.covA, c.covB) < 0.5;
                if (apart) { font(8, true); ink([200, 90, 20]); text(T.low, M, y + 3); y += 6; }
                table([{ h: T.cols[0], w: 40 }, { h: T.cols[1], w: 42, a: 'right' }, { h: T.cols[2], w: 42, a: 'right' }, { h: T.cols[3], w: CW - 124, a: 'right' }],
                    this._cmpRows(c).map(([l, a, b, d]) => [lab[l] || l, a, b, d]).concat(apart ? this._cmpHardRows(c, es, dg ? dg.a.key : 'hike') : []));
                font(7, false); ink(GRAY); text(T.note, M, y + 2); y += 5;
                font(8, false); ink(DARK); text(fmtTpl(T.cov, { a: Math.round(c.covA * 100), b: Math.round(c.covB * 100) }), M, y + 3); y += 7;
                const sls = this._cmpSlides(c).filter((sl) => sl.k !== 'pace' && !(apart && (sl.k === 'slope' || sl.k === 'dt')));
                if (sls.length) {
                    section(T.charts);
                    const gw = (CW - 12) / 2, gh = 38, D = Math.max(prof.total, c.pb.total), names = ['k'];
                    for (let k = 0; k < sls.length; k += 2) {
                        ensure(gh + 16);
                        const rowTop = y;
                        [sls[k], sls[k + 1]].forEach((sl, q) => {
                            if (!sl) return;
                            const x0 = M + 8 + q * (gw + 8) - (q ? 0 : 0), dtm = sl.k === 'dt', conv = (v) => (dtm ? v / 60 : v);
                            font(7.5, true); ink(DARK); text(dtm ? T.dt : sl.title + (sl.unit ? ' (' + sl.unit + ')' : ''), x0, rowTop + 2.5);
                            let lo = Infinity, hi = -Infinity;
                            sl.series.forEach((s2) => s2.pts.forEach((pt) => { const v = conv(pt[1]); if (v < lo) lo = v; if (v > hi) hi = v; }));
                            if (dtm) { const m = Math.max(Math.abs(lo), Math.abs(hi), 0.5); lo = -m; hi = m; }
                            const f = frame(x0, rowTop + 5, gw - 8, gh - 10, D, lo, hi);
                            sl.series.forEach((s2) => {
                                stroke(col(s2.col, ACC)); doc.setLineWidth(0.4);
                                for (let i = 0; i < s2.pts.length - 1; i++) doc.line(f.xOf(s2.pts[i][0]), f.yOf(conv(s2.pts[i][1])), f.xOf(s2.pts[i + 1][0]), f.yOf(conv(s2.pts[i + 1][1])));
                            });
                        });
                        y = rowTop + gh + 4;
                    }
                    ensure(8);
                    [[ACCENT, String(p.trackName || 'Track')], ['#b388ff', String(c.tb.name || 'Track')]].forEach(([cc, nmv], i) => {
                        fill(col(cc, ACC)); doc.rect(M + i * (CW / 2), y + 0.6, 6, 1.4, 'F'); font(7.5, false); ink(DARK); text(fit(nmv, CW / 2 - 10), M + i * (CW / 2) + 8, y + 2.4);
                    });
                    y += 6;
                }
                if (apart && prof.hasEle && c.pb.hasEle) {
                    ensure(16 + 5 * 9);
                    section(es ? 'Reparto de pendientes de cada ruta' : 'Slope breakdown of each route');
                    BANDS.forEach((bd, k) => {
                        ensure(9);
                        font(7.5, false); ink(DARK); text(bandRangeOf(k), M, y + 4.5);
                        [prof, c.pb].forEach((pr, q) => {
                            const m = pr.bandM[k], pct = pr.total > 0 ? (m / pr.total) * 100 : 0, yy = y + q * 4;
                            fill([238, 241, 243]); doc.rect(M + 30, yy + 0.8, CW - 70, 2.8, 'F');
                            fill(col(q ? '#b388ff' : ACCENT, ACC)); doc.rect(M + 30, yy + 0.8, ((CW - 70) * pct) / 100, 2.8, 'F');
                            font(6.5, false); ink(GRAY); text(`${fmtKm(m)} · ${Math.round(pct)} %`, M + CW, yy + 3.2, { align: 'right' });
                        });
                        y += 9.5;
                    });
                }
                if (!apart && c.runsA.length) {
                    section(T.runs);
                    table([{ h: 'km', w: 30 }, { h: es ? 'Longitud' : 'Length', w: 40, a: 'right' }, { h: es ? 'Separación máx.' : 'Max separation', w: CW - 70, a: 'right' }],
                        c.runsA.slice(0, 15).map((r) => [comma((prof.dist[r.a] / 1000).toFixed(1)), fmtKm(r.len), Number.isFinite(r.max) && r.max < 600 ? Math.round(r.max) + ' m' : '> 600 m']));
                }
            }

            if (prof.hasEle) this._pdfOverview(tools);
            }

            // ---------- pie de página ----------
            const n = doc.getNumberOfPages();
            for (let i = 1; i <= n; i++) {
                doc.setPage(i);
                font(7, false); ink(GRAY);
                const ps = doc.internal.pageSize;
                text(fmtTpl(L.footer, { i, n }), ps.getWidth() / 2, ps.getHeight() - 6, { align: 'center' });
            }
            return doc;
        }

        // Relleno por pendiente en columnas de igual anchura e interpoladas (un hueco largo sin puntos no deja bloques), y línea del perfil.
        _pdfArea(doc, f, prof, d0, d1, w) {
            const at = (d) => {
                const i = Math.max(0, Math.min(prof.n - 2, floorIdx(prof.dist, d))), len = prof.dist[i + 1] - prof.dist[i];
                const t = len > 0 ? clamp((d - prof.dist[i]) / len, 0, 1) : 0;
                return { i, ele: prof.ele[i] + (prof.ele[i + 1] - prof.ele[i]) * t };
            };
            const N = Math.max(60, Math.round(w * 2.2)), step = (d1 - d0) / N, half = Math.max(40, step);
            let prev = at(d0);
            for (let k = 0; k < N; k++) {
                const da = d0 + k * step, next = at(da + step), mid = at(da + step / 2);
                const sl = (at(Math.min(prof.total, da + half)).ele - at(Math.max(0, da - half)).ele) / (Math.min(prof.total, da + half) - Math.max(0, da - half) || 1) * 100;
                const base = rgb(BANDS[bandOf(sl)].color), yTop = f.yOf(mid.ele), h = f.bottom - yTop;
                for (let j = 0; j < 5 && h > 0.05; j++) {
                    const c = base.map((v) => Math.round(255 - (255 - v) * (0.62 - 0.12 * j)));
                    doc.setFillColor(c[0], c[1], c[2]);
                    doc.rect(f.xOf(da), yTop + (h * j) / 5, f.xOf(da + step) - f.xOf(da) + 0.12, h / 5 + 0.12, 'F');
                }
                doc.setDrawColor(40, 40, 44); doc.setLineWidth(0.45);
                doc.line(f.xOf(da), f.yOf(prev.ele), f.xOf(da + step), f.yOf(next.ele));
                prev = next;
            }
        }

        // Textos de las páginas nuevas: es, en, fr, de, pt, it.
        _pdfWords(lang) {
            const k = ['up', 'down', 'km', 'diff', 'grade', 'ele', 'time', 'speed', 'hr', 'pow', 'cad', 'temp', 'overview', 'stops', 'acc', 'net'];
            const t = {
                es: 'Subida|Bajada|Tramo (km)|Desnivel|Pendiente|Cota final|Tiempo|Velocidad|Pulso|Potencia|Cadencia|Temperatura|Vista global de la actividad|Paradas|acumulado|neto',
                en: 'Climb|Descent|Section (km)|Elevation change|Grade|End elevation|Time|Speed|Heart rate|Power|Cadence|Temperature|Activity overview|Stops|total|net',
                fr: 'Montée|Descente|Tronçon (km)|Dénivelé|Pente|Altitude finale|Temps|Vitesse|Pouls|Puissance|Cadence|Température|Vue d’ensemble de l’activité|Arrêts|cumulé|net',
                de: 'Anstieg|Abfahrt|Abschnitt (km)|Höhendifferenz|Steigung|Endhöhe|Zeit|Tempo|Puls|Leistung|Kadenz|Temperatur|Gesamtübersicht|Pausen|kumuliert|netto',
                pt: 'Subida|Descida|Troço (km)|Desnível|Inclinação|Cota final|Tempo|Velocidade|Pulsação|Potência|Cadência|Temperatura|Vista geral da atividade|Paragens|acumulado|líquido',
                it: 'Salita|Discesa|Tratto (km)|Dislivello|Pendenza|Quota finale|Tempo|Velocità|Battito|Potenza|Cadenza|Temperatura|Panoramica dell’attività|Soste|accumulato|netto'
            };
            const v = (t[lang] || t.es).split('|');
            return k.reduce((o, key, i) => { o[key] = v[i]; return o; }, {});
        }

        // Una ficha por cada subida y bajada destacada: perfil ampliado y tabla por intervalos. Cada ficha empieza donde cabe entera.
        _pdfRunSheets(u) {
            const prof = this._prof, W = this._pdfWords(u.lang), { doc, M, CW } = u;
            const runs = this._getClimbs(prof).map((r) => [1, r]).concat(this._findClimbs(prof, -1).map((r) => [-1, r])).sort((a, b) => a[1].a - b[1].a);
            const num = { 1: 0, '-1': 0 }, timed = !!this._timeline();
            const eleAt = (d) => { const i = Math.max(0, Math.min(prof.n - 2, floorIdx(prof.dist, d))), l = prof.dist[i + 1] - prof.dist[i]; return prof.ele[i] + (prof.ele[i + 1] - prof.ele[i]) * (l > 0 ? clamp((d - prof.dist[i]) / l, 0, 1) : 0); };
            runs.forEach(([dir, r]) => {
                const step = r.len <= 2000 ? 200 : r.len <= 5000 ? 500 : r.len <= 20000 ? 1000 : 2000;
                const parts = [];
                for (let d = r.d0; d < r.d1 - 1; d += step) {
                    let e = Math.min(r.d1, d + step);
                    if (r.d1 - e < step * 0.25) e = r.d1;   // un resto corto se une al último intervalo
                    parts.push([d, e]);
                    if (e === r.d1) break;
                }
                const cols = [[W.km, (a, b) => `${comma((a / 1000).toFixed(1))} - ${comma((b / 1000).toFixed(1))}`],
                    [W.diff, (a, b) => { const z = Math.round(eleAt(b) - eleAt(a)); return (z > 0 ? '+' : '') + z + ' m'; }],
                    [W.grade, (a, b) => fmtPct(((eleAt(b) - eleAt(a)) / (b - a)) * 100, true)],
                    [W.ele, (a, b) => Math.round(eleAt(b)) + ' m']];
                const idx = (d) => ceilIdx(prof.dist, d);
                if (timed) cols.push([W.time, (a, b) => { const t = this._movingBetween(idx(a), idx(b)); return t > 0 ? fmtDur(t) : '-'; }],
                    [W.speed, (a, b) => { const i = idx(a), j = idx(b), t = this._movingBetween(i, j); return t > 0 ? comma(((prof.dist[j] - prof.dist[i]) / t * 3.6).toFixed(1)) + ' km/h' : '-'; }]);
                [['hr', W.hr, ''], ['pow', W.pow, ' W'], ['cad', W.cad, ' rpm']].forEach(([key, name, unit]) => {
                    if (this._sensRange(key, 0, prof.n - 1)) cols.push([name, (a, b) => { const q = this._sensRange(key, idx(a), idx(b)); return q ? Math.round(q.avg) + unit : '-'; }]);
                });
                const need = 12 + 6 + 40 + 6.2 * (parts.length + 1);
                if (u.getY() + Math.min(need, 120) > 282) u.newPage();
                num[dir]++;
                u.section(`${dir === 1 ? W.up : W.down} ${num[dir]} · km ${comma((r.d0 / 1000).toFixed(1))} - ${comma((r.d1 / 1000).toFixed(1))}`);
                let y = u.getY();
                u.font(8, false); u.ink(u.DARK);
                u.text(`${fmtKm(r.len)} · ${dir === 1 ? '+' : '-'}${Math.round(r.gain)} m ${W.acc} (${W.net} ${dir === 1 ? '+' : '-'}${Math.round(Math.abs(r.z1 - r.z0))} m) · ${fmtPct(dir * r.avg, true)} (${/^(es|pt)$/.test(u.lang) ? 'máx.' : 'max'} ${fmtPct(dir * r.max, true)}) · ${Math.round(r.z0)} - ${Math.round(r.z1)} m`, M, y + 2);
                y += 5;
                let lo = Infinity, hi = -Infinity;
                for (let i = r.a; i <= r.b; i++) { if (prof.ele[i] < lo) lo = prof.ele[i]; if (prof.ele[i] > hi) hi = prof.ele[i]; }
                // Eje de km relativo al inicio de la ficha; la tabla da los km de la ruta.
                const f = u.frame(M + 9, y, CW - 11, 30, r.d1 - r.d0, lo, hi);
                this._pdfArea(doc, { xOf: (d) => f.xOf(d - r.d0), yOf: f.yOf, bottom: f.bottom }, prof, r.d0, r.d1, CW - 11);
                u.setY(f.bottom + 7);
                const first = 30, rest = (CW - first) / (cols.length - 1);
                u.table(cols.map(([h], k) => ({ h, w: k ? rest : first, a: k ? 'right' : undefined })), parts.map(([a, b]) => cols.map((c) => c[1](a, b))));
                u.setY(u.getY() + 3);
            });
        }

        // Página apaisada: toda la actividad sobre un mismo eje de km (perfil con subidas, cima y paradas, y debajo cada dato que traiga el track).
        _pdfOverview(u) {
            const prof = this._prof, W = this._pdfWords(u.lang), { doc, font, ink, text } = u;
            doc.addPage('a4', 'landscape');
            const x = 24, w = 259;
            font(12, true); ink(rgb(ACCENT)); text(W.overview, 14, 14);
            font(8, false); ink(u.GRAY); const stops = (this._timeExtras() || {}).stops || [];
            text(`${String(this.planner.trackName || 'Track')} · ${fmtKm(prof.total)} · +${Math.round(prof.gain)} m · -${Math.round(prof.loss)} m${stops.length ? ` · ${W.stops}: ${stops.length}` : ''}`, 283, 14, { align: 'right' });
            const rows = [];
            const si = this._speedInfo(), hs = this._hrStats(), pw = this._sensorStats('pow'), cd = this._sensorStats('cad'), tp = this._tempStats(), ts = this._timeStats();
            // Media y máximo: los mismos cálculos que en la portada y en cada sección (no los de los puntos dibujados).
            if (si && ts) rows.push([W.speed + ' (km/h)', si.v, [0, 130, 170], ts.avgMoving * 3.6, ts.max * 3.6, 1]);
            if (hs) rows.push([W.hr, hs.sm, [214, 40, 90], hs.avg, hs.max, 0]);
            if (pw) rows.push([W.pow + ' (W)', pw.sm, [230, 140, 0], pw.avg, pw.max, 0]);
            if (cd) rows.push([W.cad + ' (rpm)', cd.sm, [130, 90, 200], cd.avg, cd.max, 0]);
            if (tp) rows.push([W.temp + ' (°C)', tp.sm, [200, 60, 50], tp.avg, tp.max, 1]);
            const area = 168, rowH = rows.length ? Math.min(30, (area * 0.55) / rows.length) : 0;
            const H = area - rows.length * (rowH + 7);
            const f = u.frame(x, 27, w, H, prof.total, prof.min, prof.max, null, 20);   // los números de subida van encima del marco
            this._pdfArea(doc, f, prof, 0, prof.total, w);
            const tag = (d, label, color, yy) => {
                doc.setFillColor(color[0], color[1], color[2]); doc.circle(f.xOf(d), yy, 2.1, 'F');
                font(6, true); ink([255, 255, 255]); text(label, f.xOf(d), yy + 0.8, { align: 'center' });
            };
            this._getClimbs(prof).forEach((c, k) => {
                doc.setDrawColor(230, 120, 0); doc.setLineWidth(1); doc.line(f.xOf(c.d0), 19.8, f.xOf(c.d1), 19.8);
                tag((c.d0 + c.d1) / 2, String(k + 1), [230, 120, 0], 22.8);
            });
            const tx = this._timeExtras();
            ((tx && tx.stops) || []).forEach((st, k) => tag(st.dist, String(k + 1), [90, 100, 110], f.bottom - 2.8));
            let top = 0, low = 0;
            for (let i = 1; i < prof.n; i++) { if (prof.ele[i] > prof.ele[top]) top = i; if (prof.ele[i] < prof.ele[low]) low = i; }
            [top, low].forEach((i) => {
                const px = f.xOf(prof.dist[i]), py = f.yOf(prof.ele[i]);
                doc.setFillColor(30, 34, 38); doc.circle(px, py, 0.9, 'F');
                font(7, true); ink(u.DARK); text(Math.round(prof.ele[i]) + ' m', clamp(px, x + 8, x + w - 8), i === top ? py - 1.8 : py - 2.5, { align: 'center' });
            });
            let y = f.bottom + 10;   // deja sitio al eje de km
            rows.forEach(([name, arr, color, avg, max, dec]) => {
                let lo = Infinity, hi = -Infinity, q = 0;
                const step = Math.max(1, Math.floor(prof.n / 700)), pts = [];
                for (let i = 0; i < prof.n; i += step) {
                    const v = arr[i]; if (!Number.isFinite(v)) continue;
                    pts.push([prof.dist[i], v]); q++;
                    if (v < lo) lo = v; if (v > hi) hi = v;
                }
                if (q < 2) return;
                if (hi - lo < 1) { hi += 1; lo -= 1; }
                const yOf = (v) => y + rowH - ((v - lo) / (hi - lo)) * rowH;
                doc.setDrawColor(220, 226, 229); doc.setLineWidth(0.2); doc.rect(x, y, w, rowH, 'S');
                font(7, true); ink(color); text(`${name} · ${comma(avg.toFixed(dec))} / ${/^(es|pt)$/.test(u.lang) ? 'máx.' : 'max'} ${comma(max.toFixed(dec))}`, x, y - 1.2);
                font(6, false); ink(u.GRAY); text(String(Math.round(hi)), x - 1.5, y + 2, { align: 'right' }); text(String(Math.round(lo)), x - 1.5, y + rowH, { align: 'right' });
                doc.setDrawColor(color[0], color[1], color[2]); doc.setLineWidth(0.35);
                for (let i = 0; i < pts.length - 1; i++) doc.line(f.xOf(pts[i][0]), yOf(pts[i][1]), f.xOf(pts[i + 1][0]), yOf(pts[i + 1][1]));
                y += rowH + 7;
            });
        }

        // Filas de dureza para comparar rutas que no coinciden.
        _cmpHardRows(c, es, key) {
            const a = this._prof, b = c.pb;
            if (!a.hasEle || !b.hasEle) return [];
            const of = (p) => {
                const d = diffAssess(p, p.gain, p.loss).find((r) => r.key === key) || diffAssess(p, p.gain, p.loss)[0];
                let mx = 0; for (let i = 0; i < p.n; i++) if (p.slope[i] > mx) mx = p.slope[i];
                return { up: p.total > 0 ? p.gain / (p.total / 1000) : 0, mx, steep: d.steepKm, sec: d.hours * 3600, idx: d.index };
            };
            const A = of(a), B = of(b), sg = (v, f) => (v >= 0 ? '+' : '-') + f(Math.abs(v)), dec = (v) => (es ? comma(v.toFixed(1)) : v.toFixed(1));
            const row = (l, k, f) => [l, f(A[k]), f(B[k]), sg(A[k] - B[k], f)];
            return [row(es ? 'Desnivel + por km' : 'Ascent per km', 'up', (v) => Math.round(v) + ' m'),
                row(es ? 'Pendiente máx.' : 'Max grade', 'mx', (v) => dec(v) + ' %'),
                row(es ? 'Km de subida > 10 %' : 'Uphill km > 10 %', 'steep', (v) => dec(v) + ' km'),
                row(es ? 'Tiempo estimado' : 'Estimated time', 'sec', fmtTime),
                row(es ? 'Índice de dificultad' : 'Difficulty index', 'idx', (v) => String(Math.round(v)))];
        }

        _pdfSketch(doc, x, y, w, h, prof, u, L) {
            const t = L || PDF_I18N.es;
            u.fill([244, 246, 247]); u.stroke([190, 196, 200]); doc.setLineWidth(0.2); doc.rect(x, y, w, h, 'FD');
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (const c of prof.coords) { if (c[0] < minX) minX = c[0]; if (c[0] > maxX) maxX = c[0]; if (c[1] < minY) minY = c[1]; if (c[1] > maxY) maxY = c[1]; }
            const k = Math.cos(((minY + maxY) / 2) * Math.PI / 180);
            const spanX = Math.max(1e-9, (maxX - minX) * k), spanY = Math.max(1e-9, maxY - minY);
            const sc = Math.min((w - 12) / spanX, (h - 14) / spanY);
            const ox = x + (w - spanX * sc) / 2, oy = y + (h - spanY * sc) / 2;
            const px = (c) => ox + (c[0] - minX) * k * sc, py = (c) => oy + (maxY - c[1]) * sc;
            u.stroke(u.ACC); doc.setLineWidth(0.7);
            const s = this._samples(prof);
            for (let i = 0; i < s.length - 1; i++) doc.line(px(prof.coords[s[i]]), py(prof.coords[s[i]]), px(prof.coords[s[i + 1]]), py(prof.coords[s[i + 1]]));
            const a = prof.coords[0], b = prof.coords[prof.n - 1];
            u.fill([60, 170, 90]); doc.circle(px(a), py(a), 1.5, 'F');
            u.fill([220, 70, 60]); doc.circle(px(b), py(b), 1.5, 'F');
            this._climbBadges(prof, (c) => [px(c), py(c)], 4.6).forEach((m) => {
                u.fill([230, 120, 0]); doc.circle(m.x, m.y, 2.1, 'F');
                u.font(6, true); u.ink([255, 255, 255]); u.text(String(m.n), m.x, m.y + 0.8, { align: 'center' });
            });
            u.font(6.5, false); u.ink(u.GRAY);
            u.text(t.sketchNote, x + 3, y + h - 2.5);
        }

        // ---------------------------------------------------------------- resalte de tramo en el mapa
        // ---------------------------------------------------------------- extras sobre el mapa
        // Waypoints del GPX y paradas como marcadores con tarjeta; clic en el mapa -> posición en el perfil;
        // track coloreado por pendiente (opcional).
        _projectOnTrack(lng, lat) {
            const prof = this._prof, k = Math.cos(lat * Math.PI / 180), R = 111320;
            let best = { off: Infinity, d: 0 };
            for (let i = 0; i < prof.n - 1; i++) {
                const ax = prof.coords[i][0] * k * R, ay = prof.coords[i][1] * R;
                const bx = prof.coords[i + 1][0] * k * R, by = prof.coords[i + 1][1] * R;
                const px = lng * k * R, py = lat * R;
                const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
                const t = l2 > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
                const off = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
                if (off < best.off) best = { off, d: prof.dist[i] + t * (prof.dist[i + 1] - prof.dist[i]) };
            }
            return best;
        }

        _extrasOpen(map) {
            this._extrasClose(map);
            const prof = this._prof;
            this._mapMarkers = [];
            this._wptList = [];
            if (typeof maplibregl === 'undefined' || !prof) return;
            const add = (el, lng, lat, onClick) => {
                el.classList.add('ox-keep-marker');
                el.addEventListener('click', (ev) => { ev.stopPropagation(); onClick(); });
                const m = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(map);
                this._mapMarkers.push(m);
            };
            (this.planner.waypoints || []).forEach((w) => {
                const pr = this._projectOnTrack(w.lng, w.lat);
                const item = { kind: 'wpt', name: w.name || 'Punto', desc: w.desc || '', ele: w.ele, lng: w.lng, lat: w.lat, d: pr.d, off: pr.off };
                this._wptList.push(item);
                const el = document.createElement('div');
                el.className = 'ox-wpt-pin'; el.title = item.name;
                add(el, w.lng, w.lat, () => this._showCard(item));
            });
            const tx = this._timeExtras();
            if (tx) tx.stops.forEach((x, k) => {
                const item = { kind: 'stop', name: `Parada ${k + 1} · ${fmtTime(x.dur)}`, ele: x.ele, lng: x.lng, lat: x.lat, d: x.dist, off: 0,
                    desc: `A ${fmtTime(x.sinceStart)} de la salida\n${fmtTime(x.sinceLast)} desde la anterior` };
                const el = document.createElement('div');
                el.className = 'ox-stop-pin' + (x.dur >= 600 ? ' long' : ''); el.textContent = String(k + 1); el.title = item.name;
                add(el, x.lng, x.lat, () => this._showCard(item));
            });
            this._onMapClickX = (e) => this._mapClick(e);
            map.on('click', this._onMapClickX);
            let mode = '';
            try {
                if (localStorage.getItem('otromundo_orux_slope') === '1') mode = 'slope';
                else if (localStorage.getItem('otromundo_orux_hrcolor') === '1') mode = 'hr';
                else if (localStorage.getItem('otromundo_orux_spdcolor') === '1') mode = 'speed';
                this._kmMarks = localStorage.getItem('otromundo_orux_kmmarks') === '1';
            } catch (_) { /* sin almacenamiento */ }
            if (mode === 'slope' && !prof.hasEle) mode = '';
            if (mode === 'hr' && !this._hrStats()) mode = '';
            if (mode === 'speed' && !this._speedInfo()) mode = '';
            this._colorMode = mode;
            this._slopeOn = mode === 'slope';
            this.refreshSlopeLayer();
            this._kmMarksRefresh(map);
            if (this._tab === 'profile') this._drawProfileChart();
        }

        _extrasClose(map) {
            (this._mapMarkers || []).forEach((m) => { try { m.remove(); } catch (_) { /* ignorar */ } });
            this._mapMarkers = [];
            this._hideCard();
            if (map && this._onMapClickX) { map.off('click', this._onMapClickX); this._onMapClickX = null; }
            this._kmClear();
            this._slopeOn = false;
            this._colorMode = '';
            this.refreshSlopeLayer();
        }

        _mapClick(e) {
            this._hideCard();
            const prof = this._prof, map = window.map;
            if (!this.isOpen || this._measure || !prof || !prof.hasEle || !map || !e || !e.point) return;
            const step = Math.max(1, Math.floor(prof.n / 2000));
            let best = -1, bd = Infinity;
            for (let i = 0; i < prof.n; i += step) {
                const p = map.project(prof.coords[i]);
                const d2 = (p.x - e.point.x) ** 2 + (p.y - e.point.y) ** 2;
                if (d2 < bd) { bd = d2; best = i; }
            }
            if (best < 0 || bd > 30 * 30) return;
            this._stopPlay();
            this._playDist = prof.dist[best];
            if (this._tab !== 'profile') { this._tab = 'profile'; this._render(); }
            this._updateScrub(this._playDist, true);
        }

        _showCard(item) {
            this._hideCard();
            const clean = String(item.desc || '')
                .replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi, '$2 $1')
                .replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '')
                .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
            const body = esc(clean).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>').replace(/\n/g, '<br>');
            const meta = [`Km ${comma((item.d / 1000).toFixed(1))}`];
            if (item.kind === 'wpt') meta.push(item.off < 15 ? 'en el track' : `a ${item.off >= 1000 ? comma((item.off / 1000).toFixed(1)) + ' km' : Math.round(item.off) + ' m'} del track`);
            if (Number.isFinite(item.ele)) meta.push(`${Math.round(item.ele)} m`);
            const card = document.createElement('div');
            card.id = 'ox-wpt-card';
            card.style.top = ((this._topbar ? this._topbar.offsetHeight : 52) + 10) + 'px';
            card.innerHTML = `<button type="button" class="x" aria-label="Cerrar">✕</button><h4>${esc(item.name)}</h4><div class="m">${meta.join(' · ')}</div>`
                + (body ? `<div>${body}</div>` : '') + (this._prof.hasEle ? `<button type="button" class="go">Ver en el perfil</button>` : '');
            card.querySelector('.x').addEventListener('click', () => this._hideCard());
            const go = card.querySelector('.go');
            if (go) go.addEventListener('click', () => {
                this._stopPlay();
                this._playDist = item.d;
                if (this._tab !== 'profile') { this._tab = 'profile'; this._render(); }
                this._updateScrub(item.d, true);
            });
            document.body.appendChild(card);
            this._card = card;
        }

        _hideCard() { if (this._card) { this._card.remove(); this._card = null; } }

        // Tramos del track coloreados por banda de pendiente (los de < 50 m se funden con el anterior para que no parpadee).
        _slopeData() {
            const prof = this._prof;
            if (!prof || !prof.hasEle) return null;
            if (this._slopeFC) return this._slopeFC;
            const runs = [];
            let cur = null;
            for (let i = 0; i < prof.n - 1; i++) {
                const b = bandOf((prof.slope[i] + prof.slope[i + 1]) / 2), len = prof.dist[i + 1] - prof.dist[i];
                if (!cur || cur.band !== b) { cur = { band: b, idx: [i, i + 1], len }; runs.push(cur); }
                else { cur.idx.push(i + 1); cur.len += len; }
            }
            const merged = [];
            runs.forEach((r) => {
                const last = merged[merged.length - 1];
                if (last && r.len < 50) { last.idx.push(...r.idx.slice(1)); last.len += r.len; }
                else merged.push(r);
            });
            this._slopeFC = { type: 'FeatureCollection', features: merged.map((r) => ({
                type: 'Feature', properties: { color: BANDS[r.band].color },
                geometry: { type: 'LineString', coordinates: r.idx.map((i) => [prof.coords[i][0], prof.coords[i][1]]) } })) };
            return this._slopeFC;
        }

        _hrData() {
            const prof = this._prof, hs = this._hrStats();
            if (!prof || !hs) return null;
            const M = this._hrMaxEff(hs);
            if (this._hrFC && this._hrFCmax === M) return this._hrFC;
            const runs = [];
            let cur = null;
            for (let i = 0; i < prof.n - 1; i++) {
                const z = hrZoneOf((hs.sm[i] + hs.sm[i + 1]) / 2, M), len = prof.dist[i + 1] - prof.dist[i];
                if (!cur || cur.z !== z) { cur = { z, idx: [i, i + 1], len }; runs.push(cur); }
                else { cur.idx.push(i + 1); cur.len += len; }
            }
            const merged = [];
            runs.forEach((r) => {
                const last = merged[merged.length - 1];
                if (last && r.len < 50) { last.idx.push(...r.idx.slice(1)); last.len += r.len; }
                else merged.push(r);
            });
            this._hrFCmax = M;
            return (this._hrFC = { type: 'FeatureCollection', features: merged.map((r) => ({
                type: 'Feature', properties: { color: HR_ZONE_COLORS[r.z] },
                geometry: { type: 'LineString', coordinates: r.idx.map((i) => [prof.coords[i][0], prof.coords[i][1]]) } })) });
        }

        // Velocidad suavizada (km/h, ventana ±15 s) por punto, y 5 clases por cuartiles de la velocidad en movimiento.
        _speedInfo() {
            const prof = this._prof, t = this.planner.times, ts = this._timeStats();
            if (!prof || !ts) return null;
            if (prof._spd !== undefined) return prof._spd;
            const n = prof.n, d = prof.dist, v = new Float64Array(n);
            for (let i = 0; i < n; i++) {
                let a = i, b = i;
                while (a > 0 && !(t[i] - t[a] >= 15000)) a--;
                while (b < n - 1 && !(t[b] - t[i] >= 15000)) b++;
                const dt = (t[b] - t[a]) / 1000;
                v[i] = dt > 0 && Number.isFinite(dt) ? (d[b] - d[a]) / dt * 3.6 : NaN;
            }
            const mv = Array.from(v).filter((x) => Number.isFinite(x) && x >= 1).sort((p, q) => p - q);
            if (mv.length < 20) return (prof._spd = null);
            const q = (f) => mv[Math.min(mv.length - 1, Math.floor(mv.length * f))];
            return (prof._spd = { v, bounds: [q(0.2), q(0.4), q(0.6), q(0.8)] });
        }
        _speedClass(x, bounds) { if (!(x >= 1)) return 0; let k = 1; for (const b of bounds) if (x >= b) k++; return Math.min(5, k); }
        _speedData() {
            const prof = this._prof, si = this._speedInfo();
            if (!prof || !si) return null;
            if (prof._spdFC) return prof._spdFC;
            const runs = []; let cur = null;
            for (let i = 0; i < prof.n - 1; i++) {
                const c = this._speedClass((si.v[i] + si.v[i + 1]) / 2, si.bounds), len = prof.dist[i + 1] - prof.dist[i];
                if (!cur || cur.c !== c) { cur = { c, idx: [i, i + 1], len }; runs.push(cur); } else { cur.idx.push(i + 1); cur.len += len; }
            }
            const merged = [];
            runs.forEach((r) => { const last = merged[merged.length - 1]; if (last && r.len < 50) { last.idx.push(...r.idx.slice(1)); last.len += r.len; } else merged.push(r); });
            return (prof._spdFC = { type: 'FeatureCollection', features: merged.map((r) => ({ type: 'Feature', properties: { color: SPEED_COLORS[r.c] },
                geometry: { type: 'LineString', coordinates: r.idx.map((i) => [prof.coords[i][0], prof.coords[i][1]]) } })) });
        }
        _speedLegend() {
            const si = this._speedInfo(); if (!si) return '';
            const foot = this._activityKind() === 'pace', b = si.bounds;
            const f = (x) => { if (!foot) return comma(x.toFixed(1)); const s = Math.round(3600 / x); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
            const lab = foot ? [`> ${f(b[0])}`, `${f(b[0])}–${f(b[1])}`, `${f(b[1])}–${f(b[2])}`, `${f(b[2])}–${f(b[3])}`, `< ${f(b[3])}`] : [`< ${f(b[0])}`, `${f(b[0])}–${f(b[1])}`, `${f(b[1])}–${f(b[2])}`, `${f(b[2])}–${f(b[3])}`, `> ${f(b[3])}`];
            return `<span><i style="background:${SPEED_COLORS[0]}"></i>parado</span>` + lab.map((x, k) => `<span><i style="background:${SPEED_COLORS[k + 1]}"></i>${x}</span>`).join('') + `<span style="color:#9aa">${foot ? 'min/km' : 'km/h'}</span>`;
        }

        // Marcas de kilómetro sobre el track (opcionales).
        _kmClear() { (this._kmMk || []).forEach((m) => { try { m.remove(); } catch (_) { /* ignorar */ } }); this._kmMk = []; }
        _kmMarksRefresh(map) {
            this._kmClear();
            const prof = this._prof; map = map || window.map;
            if (!this._kmMarks || !prof || !map || typeof maplibregl === 'undefined') return;
            const step = prof.total < 25000 ? 1000 : prof.total < 80000 ? 5000 : 10000;
            for (let m = step, i = 0; m < prof.total; m += step) {
                while (i < prof.n - 2 && prof.dist[i + 1] < m) i++;
                const span = prof.dist[i + 1] - prof.dist[i], f = span > 0 ? (m - prof.dist[i]) / span : 0;
                const lng = prof.coords[i][0] + (prof.coords[i + 1][0] - prof.coords[i][0]) * f, lat = prof.coords[i][1] + (prof.coords[i + 1][1] - prof.coords[i][1]) * f;
                const el = document.createElement('div'); el.className = 'ox-km-pin ox-keep-marker'; el.textContent = String(m / 1000);
                this._kmMk.push(new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(map));
            }
        }
        setKmMarks(on) {
            this._kmMarks = !!on;
            try { localStorage.setItem('otromundo_orux_kmmarks', on ? '1' : '0'); } catch (_) { /* sin almacenamiento */ }
            this._kmMarksRefresh();
        }

        // mode: '' (color normal) | 'slope' | 'hr' | 'speed'. Son excluyentes; se recuerda la última elección.
        setTrackColor(mode) {
            if (mode === 'slope' && !(this._prof && this._prof.hasEle)) mode = '';
            if (mode === 'hr' && !this._hrStats()) mode = '';
            if (mode === 'speed' && !this._speedInfo()) mode = '';
            this._colorMode = mode;
            this._slopeOn = mode === 'slope';
            try {
                localStorage.setItem('otromundo_orux_slope', mode === 'slope' ? '1' : '0');
                localStorage.setItem('otromundo_orux_hrcolor', mode === 'hr' ? '1' : '0');
                localStorage.setItem('otromundo_orux_spdcolor', mode === 'speed' ? '1' : '0');
            } catch (_) { /* sin almacenamiento */ }
            this.refreshSlopeLayer();
        }

        setSlopeColor(on) { this.setTrackColor(on ? 'slope' : ''); }

        refreshSlopeLayer() {
            const map = window.map;
            try { if (this._tab === 'real') this._drawCmp(); } catch (_) { /* estilo en recarga */ }
            try {
                if (map && this._colorMode && this.isOpen !== false) {
                    const data = this._colorMode === 'hr' ? this._hrData() : this._colorMode === 'speed' ? this._speedData() : this._slopeData();
                    if (data) {
                        const src = map.getSource('ox-slope-src');
                        if (src) src.setData(data); else map.addSource('ox-slope-src', { type: 'geojson', data });
                        if (!map.getLayer('ox-slope-line')) map.addLayer({ id: 'ox-slope-line', type: 'line', source: 'ox-slope-src',
                            layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 4 } });
                    }
                } else if (map) {
                    if (map.getLayer('ox-slope-line')) map.removeLayer('ox-slope-line');
                    if (map.getSource('ox-slope-src')) map.removeSource('ox-slope-src');
                }
            } catch (e) { /* el estilo puede estar recargándose: se reintenta en el siguiente styledata */ }
            // Leyenda
            let lg = document.getElementById('ox-slope-legend');
            if (this._colorMode && this.isOpen !== false && this._panel) {
                if (!lg) { lg = document.createElement('div'); lg.id = 'ox-slope-legend'; document.body.appendChild(lg); }
                lg.innerHTML = this._colorMode === 'hr'
                    ? HR_ZONE_COLORS.map((c, i) => `<span><i style="background:${c}"></i>Z${i + 1}</span>`).join('')
                    : this._colorMode === 'speed' ? this._speedLegend()
                    : BANDS.map((b) => `<span><i style="background:${b.color}"></i>${b.short}</span>`).join('');
                lg.style.bottom = ((this._side() ? 0 : this._panel.offsetHeight) + 10) + 'px';
                this._placeLegend();
            } else if (lg) lg.remove();
        }

        // La leyenda del mapa sobra si la gráfica ya la muestra, y se oculta si no cabe bajo los botones superiores.
        _placeLegend() {
            const lg = document.getElementById('ox-slope-legend');
            if (!lg || !this._panel) return;
            lg.style.display = '';
            lg.style.bottom = ((this._side() ? 0 : this._panel.offsetHeight) + 10) + 'px';
            const twice = this._colorMode === 'slope' && this._tab === 'profile' && this._prof && this._prof.hasEle;
            if (twice || lg.getBoundingClientRect().top < 110) lg.style.display = 'none';
        }

        _setHighlight(coords) {
            const map = window.map; if (!map) return;
            const data = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords.map((c) => [c[0], c[1]]) } };
            const src = map.getSource('ox-hl-src');
            if (src) src.setData(data); else map.addSource('ox-hl-src', { type: 'geojson', data });
            if (!map.getLayer('ox-hl-casing')) map.addLayer({ id: 'ox-hl-casing', type: 'line', source: 'ox-hl-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#121212', 'line-width': 10, 'line-opacity': 0.85 } });
            if (!map.getLayer('ox-hl-line')) map.addLayer({ id: 'ox-hl-line', type: 'line', source: 'ox-hl-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffeb3b', 'line-width': 6 } });
        }

        _removeHighlight() {
            const map = window.map; if (!map) return;
            try {
                if (map.getLayer('ox-hl-line')) map.removeLayer('ox-hl-line');
                if (map.getLayer('ox-hl-casing')) map.removeLayer('ox-hl-casing');
                if (map.getSource('ox-hl-src')) map.removeSource('ox-hl-src');
            } catch (e) { /* el estilo puede haberse recargado */ }
        }
    }

    window.OruxAnalyzerEngine = OruxAnalyzerEngine;
})();
// ============================================================================
// PARTE 2 · ENTRADA DE TRACKS DE ORUXMAPS
// ============================================================================
(function () {
    'use strict';

    const DB_NAME = 'otromundo-orux', STORE = 'inbox', KEY = 'last';
    const ACCENT = '#ff3b30'; // mismo rojo OruxMaps que la PARTE 1 (cada parte es un bloque aparte)
    const ACCENT_RGB = '255,59,48';
    const HR_MIN_VALID = 30, HR_MAX_VALID = 250; // pulso plausible (ppm); igual que en la PARTE 1
    const LOGO_URL = './ui-icons/logo_rojo.png';
    const PDF_LOGO_URL = './ui-icons/otromundorojo.png';   // logo de la cabecera del PDF
    const TRACK_SRC = 'ox-track-src', TRACK_CASING = 'ox-track-casing', TRACK_LINE = 'ox-track-line';
    const TRACK_COLOR = '#ff3b30'; // rojo OruxMaps
    const MAX_WAIT_MAP_MS = 30000;

    // ---- Aviso propio (no usa el del planificador) -------------------------------------------
    function toast(msg, ms) {
        let el = document.getElementById('ox-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'ox-toast';
            el.style.cssText = 'position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 12px);transform:translateX(-50%);z-index:20000;'
                + 'max-width:90vw;background:rgba(18,18,20,.96);color:#fff;border:1px solid rgba(255,59,48,.55);border-radius:10px;'
                + 'padding:9px 14px;font:600 .82rem sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.5);text-align:center';
            document.body.appendChild(el);
        }
        el.textContent = msg;
        el.style.display = 'block';
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { el.style.display = 'none'; }, ms || 4500);
    }

    // ---- IndexedDB: bandeja de entrada (la escribe orux-sw.js) --------------------------------
    function openDb() {
        return new Promise((resolve, reject) => {
            const rq = indexedDB.open(DB_NAME, 1);
            rq.onupgradeneeded = () => { if (!rq.result.objectStoreNames.contains(STORE)) rq.result.createObjectStore(STORE); };
            rq.onsuccess = () => resolve(rq.result);
            rq.onerror = () => reject(rq.error);
        });
    }
    async function readInbox() {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const rq = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
            rq.onsuccess = () => { db.close(); resolve(rq.result || null); };
            rq.onerror = () => { db.close(); reject(rq.error); };
        });
    }
    async function clearInbox() {
        try {
            const db = await openDb();
            await new Promise((resolve) => {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).delete(KEY);
                tx.oncomplete = tx.onerror = tx.onabort = () => { db.close(); resolve(); };
            });
        } catch (e) { /* sin bandeja no pasa nada */ }
    }

    // Abre en el analizador una ruta del historial (analizador o planificador): se deja en la bandeja y se recarga el análisis.
    async function openFromHistory(meta) {
        const H = window.OtroMundoHistory, gpx = await H.getGpx(meta.id);
        if (!gpx) { toast('Esa ruta ya no está en el historial'); return; }
        const db = await openDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put({ gpx, filename: (meta.name || 'Ruta') + '.gpx', hist: { id: meta.id, source: meta.source } }, KEY);
            tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
        });
        location.reload();
    }

    // ---- Lectura del GPX ----------------------------------------------------------------------
    function parseGpx(text) {
        const doc = new DOMParser().parseFromString(String(text || ''), 'application/xml');
        if (doc.getElementsByTagName('parsererror').length) throw new Error('El archivo no es un GPX válido');
        const tagged = (root, tag) => Array.from(root.getElementsByTagNameNS('*', tag));
        let nodes = [];
        const segOf = [];   // por trkseg: { node, count } para reconstruir los segmentos del GPX
        // Un GPX exportado por OtroMundo con alternativas trae varios <trk>: se analiza solo el principal (como el importador).
        let trkList = tagged(doc, 'trk');
        if (trkList.length > 1 && /otromundo/i.test(doc.documentElement.getAttribute('creator') || '')) trkList = trkList.slice(0, 1);
        trkList.forEach((trk) => {
            const ss = tagged(trk, 'trkseg');
            if (!ss.length) { const pts = tagged(trk, 'trkpt'); pts.forEach((n) => nodes.push(n)); segOf.push({ node: trk, from: nodes.length - pts.length, to: nodes.length }); return; }
            ss.forEach((sg) => { const pts = tagged(sg, 'trkpt'); const from = nodes.length; pts.forEach((n) => nodes.push(n)); segOf.push({ node: sg, from, to: nodes.length }); });
        });
        if (nodes.length < 2) { nodes = tagged(doc, 'rtept'); segOf.length = 0; }
        const coords = [], times = [], hr = [], cad = [], pow = [], temp = [];
        const keptBefore = new Array(nodes.length + 1).fill(0);   // nº de puntos válidos antes de cada nodo
        nodes.forEach((n, ni) => {
            keptBefore[ni] = coords.length;
            const lat = parseFloat(n.getAttribute('lat')), lng = parseFloat(n.getAttribute('lon'));
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
            const eleNode = tagged(n, 'ele')[0];
            const ele = eleNode ? parseFloat(eleNode.textContent) : NaN;
            coords.push(Number.isFinite(ele) ? [lng, lat, ele] : [lng, lat]);
            const tNode = tagged(n, 'time')[0];   // hora (UTC) de cada punto, alineada con coords; null si falta
            const t = tNode ? Date.parse(tNode.textContent.trim()) : NaN;
            times.push(Number.isFinite(t) ? t : null);
            // Pulso: <gpxtpx:hr> (Garmin/Orux), también <hr> o <heartrate> de otras apps.
            const hNode = tagged(n, 'hr')[0] || tagged(n, 'heartrate')[0];
            const h = hNode ? parseFloat(hNode.textContent) : NaN;
            hr.push(Number.isFinite(h) && h >= HR_MIN_VALID && h <= HR_MAX_VALID ? Math.round(h) : null);
            // Cadencia (<gpxtpx:cad>) y potencia (<power>, fuera del TrackPointExtension en Orux/Strava). El 0 es un valor real
            // (sin pedalear); la ausencia de la etiqueta (null) es "sin dato" (sensor desconectado), y no se mezclan.
            const cNode = tagged(n, 'cad')[0], pNode = tagged(n, 'power')[0] || tagged(n, 'watts')[0];
            const cv = cNode ? parseFloat(cNode.textContent) : NaN, pv = pNode ? parseFloat(pNode.textContent) : NaN;
            cad.push(Number.isFinite(cv) && cv >= 0 && cv <= 250 ? Math.round(cv) : null);
            pow.push(Number.isFinite(pv) && pv >= 0 && pv <= 3000 ? Math.round(pv) : null);
            // Temperatura (<gpxtpx:atemp>, °C): solo se guarda para llevarla al KMZ.
            const tpNode = tagged(n, 'atemp')[0], tpv = tpNode ? parseFloat(tpNode.textContent) : NaN;
            temp.push(Number.isFinite(tpv) && tpv > -60 && tpv < 80 ? Math.round(tpv * 10) / 10 : null);
        });
        keptBefore[nodes.length] = coords.length;
        // Segmentos: nombre de Orux (<om:ext type="NAME">) o "Segmento N"; índices sobre `coords`.
        const trackSegs = [];
        segOf.forEach((sg) => {
            const a = keptBefore[sg.from], b = keptBefore[sg.to] - 1;
            if (b <= a) return;
            let nm = '';
            tagged(sg.node, 'ext').forEach((e) => { if (!nm && e.getAttribute('type') === 'NAME') nm = e.textContent.trim(); });
            trackSegs.push({ name: nm || ('Segmento ' + (trackSegs.length + 1)), a, b });
        });
        if (coords.length < 2) throw new Error('El GPX no contiene un track con al menos 2 puntos');
        const nameNode = tagged(doc, 'trk').map((t) => tagged(t, 'name')[0]).find(Boolean)
            || tagged(doc, 'metadata').map((m) => tagged(m, 'name')[0]).find(Boolean)
            || tagged(doc, 'rte').map((r) => tagged(r, 'name')[0]).find(Boolean);
        // Waypoints del GPX (sin los que genera OtroMundo al exportar: Subida N / Inicio · Informe).
        const wpts = [];
        tagged(doc, 'wpt').forEach((n) => {
            const lat = parseFloat(n.getAttribute('lat')), lng = parseFloat(n.getAttribute('lon'));
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return;
            const txt = (tag) => { const e = tagged(n, tag)[0]; return e ? e.textContent.trim() : ''; };
            const w = { name: txt('name'), desc: txt('desc') || txt('cmt'), ele: parseFloat(txt('ele')), type: txt('type'), lat, lng };
            if (w.type === 'Subida' || w.type === 'Informe' || /^(Subida \d+ ·|Inicio · Informe)/.test(w.name)) return;
            wpts.push(w);
        });
        // Tipo de actividad: <type> del trk, o "Tipo: ..." en la descripción (Orux lo escribe ahí).
        let activity = '';
        const typeNode = tagged(doc, 'trk').map((t) => tagged(t, 'type')[0]).find(Boolean);
        const junk = /^(indefinido|undefined|unknown|desconocido|oruxmaps track|track|other|otro|waypoint)$/i;   // valores que no dicen nada
        if (typeNode) activity = typeNode.textContent.trim();
        if (junk.test(activity)) activity = '';
        if (!activity) {
            const descs = tagged(doc, 'trk').concat(tagged(doc, 'metadata')).map((t) => tagged(t, 'desc')[0]).filter(Boolean);
            for (const d of descs) { const m = /Tipo:\s*([^<\n\r]+)/i.exec(d.textContent); if (m && !junk.test(m[1].trim())) { activity = m[1].trim(); break; } }
        }
        return { name: nameNode ? nameNode.textContent.trim() : '', coords, times, hr: hr.some((v) => v !== null) ? hr : null, wpts, activity: activity.slice(0, 60), trackSegs,
            cad: cad.some((v) => v !== null) ? cad : null, pow: pow.some((v) => v !== null) ? pow : null,
            temp: temp.some((v) => v !== null) ? temp : null };
    }

    // ---- "Planificador virtual": la única interfaz que el motor necesita ------------------------
    function makeVirtualPlanner(track) {
        const coords = track.coords;
        return {
            trackName: track.name,
            histId: track.histId || null,
            hasHistory: !!window.OtroMundoHistory,
            // Selector compartido (dos pestañas). Acciones: comparar con este track o abrirlo como el track analizado.
            pickHistory: (opts) => window.OtroMundoHistory.openPicker(opts),
            loadHistory: async (id) => {
                const H = window.OtroMundoHistory, gpx = await H.getGpx(id);
                if (!gpx) throw new Error('Ya no está en el historial');
                const meta = await H.getMeta(id), t = parseGpx(gpx); if (!t.name && meta) t.name = meta.name;
                return t;
            },
            openFromHistory: (meta) => openFromHistory(meta),
            sourceGpx: track.source || '',
            activity: track.activity || '',
            trackSegs: track.trackSegs || [],   // segmentos (<trkseg>) del GPX: [{name, a, b}] sobre los puntos
            waypoints: track.wpts || [],
            cad: track.cad || null,     // cadencia (rpm) de cada punto, o null
            pow: track.pow || null,     // potencia (W) de cada punto, o null
            hr: track.hr || null,       // pulso (ppm) de cada punto, o null si el GPX no lo trae
            temp: track.temp || null,   // temperatura (°C) de cada punto, o null (solo para el KMZ)
            times: track.times || null, // horas de los puntos (ms) para tiempos y velocidades reales
            currentRouteData: { coordinates: coords, voiceHints: [] },
            routesList: [{ coordinates: coords, name: track.name || 'Track de OruxMaps' }],
            currentRouteIndex: 0,
            points: [],
            segments: [{ profile: 'original-track', coordinates: coords }],
            markers: [],
            isTouchAddEnabled: false,
            isGraphOpen: false,
            showToast: (m) => toast(m),
            getProfileLabel: () => 'Track original',
            activateRouteVariant() {},
            updateMarkersDraggableState() {}
        };
    }

    // ---- Capa del track sobre el mapa ---------------------------------------------------------------
    function drawTrack(map, coords) {
        const data = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords.map((c) => [c[0], c[1]]) } };
        const src = map.getSource(TRACK_SRC);
        if (src) src.setData(data); else map.addSource(TRACK_SRC, { type: 'geojson', data });
        if (!map.getLayer(TRACK_CASING)) map.addLayer({ id: TRACK_CASING, type: 'line', source: TRACK_SRC,
            layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#121212', 'line-width': 8, 'line-opacity': 0.85 } });
        if (!map.getLayer(TRACK_LINE)) map.addLayer({ id: TRACK_LINE, type: 'line', source: TRACK_SRC,
            layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': TRACK_COLOR, 'line-width': 4 } });
    }
    function removeTrack(map) {
        try {
            [TRACK_LINE, TRACK_CASING].forEach((id) => { if (map.getLayer(id)) map.removeLayer(id); });
            if (map.getSource(TRACK_SRC)) map.removeSource(TRACK_SRC);
        } catch (e) { /* el estilo puede haberse recargado */ }
    }

    // ---- CSS propio: oculta lo demás de OtroMundo mientras se analiza ------------------------------
    function injectBootStyles() {
        if (document.getElementById('ox-boot-styles')) return;
        const st = document.createElement('style');
        st.id = 'ox-boot-styles';
        st.textContent = 'body.ox-analysis-mode .maplibregl-marker:not(.ox-pulse-marker):not(.ox-keep-marker){display:none !important}'
            + '@media (orientation: landscape) and (max-height: 560px){body.ox-analysis-mode #ox-map-btn,body.ox-analysis-mode #ox-map-sheet{right:calc(46vw + 12px)}body.ox-analysis-mode #ox-wpt-card{right:calc(46vw + 64px)}}'
            // Píldora de atribuciones de OtroMundo: se mantiene (la atribución del mapa es obligatoria), pero con el estilo del análisis
            // y colocada justo debajo de la cabecera.
            + 'body.ox-analysis-mode #otromundo-map-attribution-pill{top:calc(var(--ox-top,56px) + 10px) !important;left:12px !important;z-index:9050 !important;border-color:' + ACCENT + ' !important}'
            + 'body.ox-analysis-mode #otromundo-map-attribution-pill img{filter:brightness(0) invert(1) !important}'
            + 'body.ox-analysis-mode #otromundo-attribution-more{color:' + ACCENT + ' !important}'
            + '.ox-wpt-pin{width:16px;height:16px;border-radius:50%;background:#ffb300;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.6);cursor:pointer}'
            + '.ox-stop-pin{min-width:20px;height:20px;padding:0 4px;box-sizing:border-box;border-radius:10px;background:#546e7a;color:#fff;border:2px solid #fff;font:700 11px/16px system-ui,sans-serif;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.6);cursor:pointer}'
            + '.ox-stop-pin.long{background:' + ACCENT + '}'
            + '.ox-km-pin{min-width:18px;height:18px;padding:0 3px;box-sizing:border-box;border-radius:9px;background:rgba(18,18,20,.88);color:#fff;border:1.5px solid #fff;font:700 10px/15px system-ui,sans-serif;text-align:center;pointer-events:none}'
            + '#ox-wpt-card{position:fixed;left:10px;right:64px;z-index:9150;max-height:32vh;overflow:auto;background:rgba(18,18,20,.98);color:#eee;border:1px solid rgba(255,179,0,.7);border-radius:12px;padding:10px 34px 10px 12px;font:13px/1.4 system-ui,sans-serif;box-shadow:0 6px 22px rgba(0,0,0,.55)}'
            + '#ox-wpt-card h4{margin:0 0 3px;font-size:.95rem;color:#ffb300}'
            + '#ox-wpt-card .m{color:#9aa;font-size:.78rem;margin-bottom:6px}'
            + '#ox-wpt-card .x{position:absolute;top:4px;right:6px;background:none;border:none;color:#aaa;font-size:18px;padding:4px 8px;cursor:pointer}'
            + '#ox-wpt-card a{color:#6cf;word-break:break-all}'
            + '#ox-wpt-card .go{margin-top:8px;background:rgba(255,179,0,.15);color:#ffb300;border:1px solid rgba(255,179,0,.6);border-radius:8px;padding:6px 10px;font-size:.8rem;cursor:pointer}'
            + '#ox-slope-legend{position:fixed;left:10px;z-index:9050;display:flex;gap:8px;flex-wrap:wrap;background:rgba(18,18,20,.88);color:#ddd;border-radius:8px;padding:5px 8px;font:11px/1 system-ui,sans-serif}'
            + '#ox-slope-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}'
            // El modal de novedades de OtroMundo (se abre solo tras una actualización) no debe tapar el análisis.
            // Solo se oculta: al cerrar el análisis vuelve a mostrarse si seguía abierto.
            + 'body.ox-analysis-mode #planner-changelog-modal{display:none !important}';
        document.head.appendChild(st);
    }

    function waitForMap() {
        return new Promise((resolve, reject) => {
            const t0 = Date.now();
            const tick = () => {
                const m = window.map;
                if (m && typeof m.on === 'function' && typeof m.getContainer === 'function'
                    && (typeof m.isStyleLoaded !== 'function' || m.isStyleLoaded() || (typeof m.loaded === 'function' && m.loaded()))) return resolve(m);
                if (Date.now() - t0 > MAX_WAIT_MAP_MS) return reject(new Error('El mapa tardó demasiado en cargar'));
                setTimeout(tick, 150);
            };
            tick();
        });
    }

    // Retira la pantalla de arranque que index.html pinta con ?orux=1 / ?orux_return (ver el <script> inline de <head>).
    // Se espera a dos fotogramas para que la pantalla propia (análisis, 'Preparando' o 'Análisis cerrado') ya esté pintada debajo.
    function dropEarly() {
        const drop = () => { try { if (typeof window.oxDropEarly === 'function') window.oxDropEarly(); } catch (e) { /* ignorar */ } };
        if (window.requestAnimationFrame) requestAnimationFrame(() => requestAnimationFrame(drop)); else drop();
    }

    function cleanUrl() {
        try {
            const u = new URL(location.href);
            u.searchParams.delete('orux');
            history.replaceState(history.state, '', u.pathname + (u.search || '') + u.hash);
        } catch (e) { /* sin historial no pasa nada */ }
    }

    // ---- Fin del análisis: pantalla "Análisis cerrado" --------------------------------------------------
    // Una web no puede cerrar su propia pestaña si no la abrió ella (la abre OruxMaps desde fuera), así que
    // se intenta window.close() y, como casi siempre se ignora, se tapa el planificador con una pantalla final
    // para que el usuario no acabe en el mapa de OtroMundo sin querer. No se toca el historial: así el botón
    // atrás del sistema (Android) devuelve a OruxMaps, y en iOS queda el enlace "◀ Orux" de la barra de estado.
    const escHtml = (t) => String(t == null ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isAndroid = () => /Android/i.test(navigator.userAgent);

    // ---- Llevar el track analizado al planificador (misma app, recarga limpia) ------------------------------
    // El GPX original se deja en una BD aparte; al cargar la app normal se lee, se borra y se pasa a TrackImporter.
    let handoffSrc = null;            // { gpx, name } del track analizado con éxito
    const HO_DB = 'otromundo-handoff', HO_STORE = 'slot', HO_MAX_AGE = 10 * 60 * 1000;
    const hoOpen = () => new Promise((resolve, reject) => {
        const rq = indexedDB.open(HO_DB, 1);
        rq.onupgradeneeded = () => { if (!rq.result.objectStoreNames.contains(HO_STORE)) rq.result.createObjectStore(HO_STORE); };
        rq.onsuccess = () => resolve(rq.result); rq.onerror = () => reject(rq.error);
    });
    async function handoffPut(rec) {
        const db = await hoOpen();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(HO_STORE, 'readwrite'); tx.objectStore(HO_STORE).put(rec, 'last');
            tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
        });
    }
    async function handoffTake() {
        const db = await hoOpen();
        return new Promise((resolve) => {
            const tx = db.transaction(HO_STORE, 'readwrite'), st = tx.objectStore(HO_STORE), g = st.get('last');
            g.onsuccess = () => { st.delete('last'); };
            tx.oncomplete = () => { db.close(); resolve(g.result || null); };
            tx.onerror = tx.onabort = () => { db.close(); resolve(null); };
        });
    }
    async function consumeHandoff() {
        let rec = null;
        try { rec = await handoffTake(); } catch (_) { return; }
        if (!rec || !rec.gpx || Date.now() - (rec.ts || 0) > HO_MAX_AGE) return;
        const t0 = Date.now();
        const ready = () => window.RoutePlanner && window.TrackImporter && typeof window.TrackImporter.processFile === 'function'
            && window.map && (typeof window.map.loaded !== 'function' || window.map.loaded());
        while (!ready() && Date.now() - t0 < 25000) await new Promise((r) => setTimeout(r, 250));
        if (!ready()) { console.warn('OruxAnalyzer: el planificador no estuvo listo para recibir el track'); return; }
        const safe = String(rec.name || 'Track').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'Track';
        const file = new File([rec.gpx], safe + '.gpx', { type: 'application/gpx+xml' });
        window.__WMT_RAW_TRACE__ = true;    // igual que wmt-client: carga el track original editable, sin recalcular con BRouter
        try { await window.TrackImporter.processFile(file); }
        catch (e) { console.warn('OruxAnalyzer: no se pudo cargar el track en el planificador', e); }
        setTimeout(() => { window.__WMT_RAW_TRACE__ = false; }, 1500);
    }

    function showClosedScreen(title, message) {
        if (document.getElementById('ox-closed')) return;
        const st = document.createElement('style');
        st.textContent = '#ox-closed{position:fixed;inset:0;z-index:15000;background:#121214;color:#eee;font-family:system-ui,-apple-system,sans-serif;'
            + 'display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:14px;'
            + 'padding:calc(env(safe-area-inset-top,0px) + 24px) 28px calc(env(safe-area-inset-bottom,0px) + 24px)}'
            + '#ox-closed img{height:56px;width:auto;max-width:160px;object-fit:contain}'
            + '#ox-closed h2{margin:0;font-size:1.35rem;color:#fff}'
            + '#ox-closed p{margin:0;max-width:320px;font-size:.92rem;line-height:1.45;color:#a1a1aa}'
            + '#ox-closed button.sec{background:transparent;border:1.5px solid #555;color:#ddd;margin-top:0}'
            + '#ox-closed button{margin-top:10px;padding:13px 22px;border:none;border-radius:10px;background:' + ACCENT + ';color:#fff;font-weight:700;font-size:1rem;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:10px}'
            + '#ox-closed button .ox-bl{flex:none;height:30px;width:auto;max-width:72px;object-fit:contain;background:none;padding:0;filter:drop-shadow(0 0 2px rgba(0,0,0,.45))}';
        const hint = isIOS()
            ? 'Para volver a OruxMaps, pulsa «◀ Orux» en la esquina superior izquierda de la pantalla o cambia de aplicación.'
            : isAndroid()
                ? 'Para volver a OruxMaps, pulsa el botón atrás de tu móvil o cambia de aplicación.'
                : 'Ya puedes volver a OruxMaps y cerrar esta pestaña.';
        const box = document.createElement('div');
        box.id = 'ox-closed';
        box.innerHTML = '<img src="' + LOGO_URL + '" alt="OruxMaps" onerror="this.style.display=\'none\'">'
            + '<h2>' + escHtml(title || 'Análisis cerrado') + '</h2>'
            + (message ? '<p style="color:#ddd">' + escHtml(message) + '</p>' : '') + '<p>' + hint + '</p>'
            + (handoffSrc ? '<button type="button" id="ox-closed-planner"><img class="ox-bl" src="' + PDF_LOGO_URL + '" alt="" onerror="this.style.display=\'none\'"><span>Abrir este track en el planificador</span></button>' : '')
            + '<button type="button" id="ox-closed-open"' + (handoffSrc ? ' class="sec"' : '') + '><img class="ox-bl" src="./ui-icons/otromundoazul.png" alt="" onerror="this.style.display=\'none\'"><span>Abrir OtroMundo</span></button>';
        box.appendChild(st);
        document.body.appendChild(box);
        dropEarly();
        // Recarga la app limpia (sin ?orux, con la edición desbloqueada como en una visita normal).
        const pl = box.querySelector('#ox-closed-planner');
        if (pl) pl.addEventListener('click', async () => {
            pl.disabled = true; const sp = pl.querySelector('span'); if (sp) sp.textContent = 'Preparando…'; else pl.textContent = 'Preparando…';
            try { await handoffPut({ gpx: handoffSrc.gpx, name: handoffSrc.name, ts: Date.now() }); } catch (e) { console.warn('OruxAnalyzer: handoff', e); }
            try { location.replace(location.pathname + location.search.replace(/([?&])orux=[^&]*&?/, '$1').replace(/[?&]$/, '') + location.hash); }
            catch (e) { location.reload(); }
        });
        box.querySelector('#ox-closed-open').addEventListener('click', () => {
            try { location.replace(location.pathname + location.search.replace(/([?&])orux=[^&]*&?/, '$1').replace(/[?&]$/, '') + location.hash); }
            catch (e) { location.reload(); }
        });
    }

    // ---- Selector de mapa base (reducido: sin los estilos que consumen más teselas de la API key) ----------
    const BASEMAPS = [
        ['styles/otromundo.json', 'OtroMundo (MapTiler y Esri)'],
        ['styles/osm.json', 'OpenStreetMap'],
        ['styles/opentopomaps.json', 'OpenTopoMap'],
        ['styles/esri.json', 'Esri Satélite']
    ];
    function mountMapButton(map) {
        unmountMapButton();
        const getStyle = () => { try { return localStorage.getItem('otromundo_style') || 'styles/otromundo.json'; } catch (e) { return 'styles/otromundo.json'; } };
        if (!document.getElementById('ox-map-btn-styles')) {
            const st = document.createElement('style');
            st.id = 'ox-map-btn-styles';
            st.textContent = `#ox-map-btn{position:fixed;right:12px;z-index:9050;width:42px;height:42px;border-radius:50%;border:1px solid rgba(${ACCENT_RGB},.7);`
                + `background:rgba(18,18,20,.92);display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.4)}`
                + `#ox-map-btn img{width:22px;height:22px}`
                + `#ox-map-sheet{position:fixed;right:12px;z-index:9200;min-width:230px;max-width:calc(100vw - 24px);background:rgba(18,18,20,.98);color:#eee;`
                + `border:1px solid rgba(${ACCENT_RGB},.6);border-radius:12px;padding:10px 12px;box-shadow:0 6px 22px rgba(0,0,0,.55);font:14px/1.3 system-ui,sans-serif}`
                + `#ox-map-sheet h4{margin:0 0 8px;font-size:.8rem;color:${ACCENT};text-transform:uppercase;letter-spacing:.04em}`
                + `#ox-map-sheet label{display:flex;align-items:center;gap:10px;padding:9px 2px;cursor:pointer}`
                + `#ox-map-sheet input{accent-color:${ACCENT};width:18px;height:18px}`;
            document.head.appendChild(st);
        }
        const top = () => {
            const tb = document.getElementById('ox-stats-topbar');
            return ((tb && tb.offsetHeight) || 52) + 10;
        };
        const btn = document.createElement('button');
        btn.id = 'ox-map-btn';
        btn.type = 'button';
        btn.title = 'Mapa base';
        btn.setAttribute('aria-label', 'Cambiar mapa base');
        btn.innerHTML = '<img src="ui-icons/fi-rr-map.svg" alt="">';
        btn.style.top = top() + 'px';
        let sheet = null;
        const closeSheet = () => { if (sheet) { sheet.remove(); sheet = null; document.removeEventListener('pointerdown', outside, true); } };
        const outside = (e) => { if (sheet && !sheet.contains(e.target) && !btn.contains(e.target)) closeSheet(); };
        const apply = (value) => {
            try { localStorage.setItem('otromundo_style', value); } catch (e) { /* sin almacenamiento */ }
            fetch(value).then((r) => r.json())
                .then((json) => map.setStyle(json, { diff: false }))
                .catch((err) => { console.warn('OruxAnalyzer: estilo', err); try { map.setStyle(value, { diff: false }); } catch (e2) { /* ignorar */ } });
        };
        btn.addEventListener('click', () => {
            if (sheet) { closeSheet(); return; }
            sheet = document.createElement('div');
            sheet.id = 'ox-map-sheet';
            sheet.style.top = (btn.offsetTop + btn.offsetHeight + 8) + 'px';
            const cur = getStyle();
            const cm = engine ? engine._colorMode : '';
            const canSlope = !!(engine && engine._prof && engine._prof.hasEle);
            const canHr = !!(engine && engine._hrStats && engine._hrStats());
            const canSpd = !!(engine && engine._speedInfo && engine._speedInfo());
            const km = !!(engine && engine._kmMarks);
            sheet.innerHTML = '<h4>Mapa base</h4>' + BASEMAPS.map(([v, n]) =>
                `<label><input type="radio" name="ox-basemap" value="${v}"${v === cur ? ' checked' : ''}> ${n}</label>`).join('')
                + '<h4 style="margin-top:10px">Track</h4>'
                + (canSlope ? `<label><input type="checkbox" id="ox-slope-chk"${cm === 'slope' ? ' checked' : ''}> Colorear por pendiente</label>` : '')
                + (canHr ? `<label><input type="checkbox" id="ox-hr-chk"${cm === 'hr' ? ' checked' : ''}> Colorear por pulso</label>` : '')
                + (canSpd ? `<label><input type="checkbox" id="ox-spd-chk"${cm === 'speed' ? ' checked' : ''}> Colorear por ${engine._activityKind() === 'pace' ? 'ritmo' : 'velocidad'}</label>` : '')
                + `<label><input type="checkbox" id="ox-km-chk"${km ? ' checked' : ''}> Marcas de km</label>`;
            sheet.addEventListener('change', (e) => {
                if (!e.target) return;
                if (e.target.name === 'ox-basemap') { apply(e.target.value); closeSheet(); }
                else if (e.target.id === 'ox-km-chk' && engine) engine.setKmMarks(e.target.checked);
                else if (['ox-slope-chk', 'ox-hr-chk', 'ox-spd-chk'].includes(e.target.id) && engine) {
                    const mode = { 'ox-slope-chk': 'slope', 'ox-hr-chk': 'hr', 'ox-spd-chk': 'speed' }[e.target.id];
                    engine.setTrackColor(e.target.checked ? mode : '');
                    if (e.target.checked) ['#ox-slope-chk', '#ox-hr-chk', '#ox-spd-chk'].forEach((q) => { const o = sheet.querySelector(q); if (o && o !== e.target) o.checked = false; });   // son excluyentes
                }
            });
            document.body.appendChild(sheet);
            document.addEventListener('pointerdown', outside, true);
        });
        document.body.appendChild(btn);
        mountMapButton._cleanup = () => { closeSheet(); btn.remove(); };
    }
    function unmountMapButton() {
        if (mountMapButton._cleanup) { mountMapButton._cleanup(); mountMapButton._cleanup = null; }
        const st = document.getElementById('ox-map-btn-styles');
        if (st) st.remove();
    }

    function leaveAnalysis() {
        showClosedScreen();
        try { window.close(); } catch (e) { /* normalmente ignorado: la pestaña no la abrió esta web */ }
    }

    // ---- Arranque ------------------------------------------------------------------------------------
    let engine = null;

    async function start() {
        let map;
        try {
            const rec = await readInbox();
            if (rec) {
                if (rec.gpx == null && rec.gpxText != null) rec.gpx = rec.gpxText;
                if (!rec.filename && rec.fileName) rec.filename = rec.fileName;
            }
            if (!rec || !rec.gpx) {
                cleanUrl();
                showClosedScreen('No se recibió ningún track', 'Envíalo de nuevo desde OruxMaps.');
                return;
            }
            const track = parseGpx(rec.gpx);
            track.source = rec.gpx;   // GPX original: se clona al exportar para no perder sensores ni extensiones
            if (!track.name && rec.filename) track.name = String(rec.filename).replace(/\.gpx$/i, '');
            // Historial compartido: id determinista (recargar no duplica). Una ruta abierta desde el historial NO se vuelve a guardar.
            const H = window.OtroMundoHistory, fromHist = rec.hist && rec.hist.id ? rec.hist : null;
            try { track.histId = fromHist ? fromHist.id : (H ? 'a_' + H.fingerprint(rec.gpx) : null); } catch (e) { track.histId = null; }
            map = await waitForMap();

            injectBootStyles();
            try { window.RoutePlanner && typeof window.RoutePlanner.setEditUnlocked === 'function' && window.RoutePlanner.setEditUnlocked(false, true); } catch (e) { /* opcional */ }

            drawTrack(map, track.coords);
            const redraw = () => {
                try { drawTrack(map, track.coords); } catch (e) { /* estilo en recarga */ }
                try { if (engine && engine.isOpen) engine.refreshSlopeLayer(); } catch (e) { /* estilo en recarga */ }
            };
            map.on('styledata', redraw);

            engine = new window.OruxAnalyzerEngine(makeVirtualPlanner(track));
            engine.onClose = async () => {
                map.off('styledata', redraw);
                removeTrack(map);
                await clearInbox();
                unmountMapButton();
                cleanUrl();
                leaveAnalysis();
            };
            // Sin pushState ni manejador de popstate: el botón atrás del sistema sale hacia OruxMaps.

            engine.open();
            if (!engine.isOpen) throw new Error('No se pudo abrir el análisis');
            dropEarly();
            handoffSrc = { gpx: String(rec.gpx), name: track.name || '' };
            if (H && !fromHist && track.histId) {   // guardado en reposo: no compite con el pintado del análisis
                const pf = engine._prof, sensors = !!(track.hr || track.cad || track.pow || track.temp);
                const save = () => H.save({ id: track.histId, source: 'analyzer', name: track.name || 'Track', gpx: String(rec.gpx),
                    distanceKm: pf ? pf.total / 1000 : 0, elevationGain: pf && pf.hasEle ? pf.gain : null, hasSensors: sensors })
                    .catch((e) => console.warn('OruxAnalyzer: no se pudo guardar en el historial', e && e.message));
                (window.requestIdleCallback ? window.requestIdleCallback.bind(window) : (f) => setTimeout(f, 300))(save, { timeout: 3000 });
            }
            mountMapButton(map);
        } catch (err) {
            console.warn('OruxAnalyzer:', err);
            try { if (map) removeTrack(map); } catch (e2) { /* ignorar */ }
            cleanUrl();
            showClosedScreen('No se pudo analizar el track', err && err.message ? err.message : String(err));
        }
    }

    window.OruxAnalyzer = { parseGpx, start };

    // ---- Primer uso: preparar el Service Worker y devolver al usuario a la página local de OruxMaps ------
    // OruxMaps abre  <esta app>/?orux_return=http://127.0.0.1:PUERTO/RUTA . Aquí se registra el SW, se espera a que
    // esté activo y se vuelve a esa URL añadiendo  orux_sw=ready  (o  orux_sw=fail ). OruxMaps solo debe enviar el
    // POST del GPX si recibe 'ready': sin SW activo, el POST llegaría a GitHub Pages en lugar de quedarse en el dispositivo.
    const SW_WAIT_MS = 20000;
    function parseReturnUrl(raw) {
        try {
            const u = new URL(raw);
            // Solo bucle local con puerto numérico y sin credenciales (evita 'http://127.0.0.1:80@sitio.com').
            if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || !/^\d{2,5}$/.test(u.port) || u.username || u.password) return null;
            return u;
        } catch (e) { return null; }
    }
    async function swReady(ms) {
        if (!('serviceWorker' in navigator)) return false;
        try {
            try { await navigator.serviceWorker.register('./sw.js'); } catch (e) { /* lo registrará la app al cargar */ }
            return await Promise.race([
                navigator.serviceWorker.ready.then((reg) => !!(reg && reg.active)),
                new Promise((res) => setTimeout(() => res(false), ms))
            ]);
        } catch (e) { return false; }
    }
    async function handleReturn(target) {
        const ov = document.createElement('div');
        ov.id = 'ox-prep';
        ov.style.cssText = 'position:fixed;inset:0;z-index:2147483000;background:#121214;color:#eee;display:flex;flex-direction:column;'
            + 'align-items:center;justify-content:center;gap:14px;font:15px/1.4 system-ui,sans-serif;text-align:center;padding:24px';
        ov.innerHTML = '<img src="ui-icons/logo_rojo.png" alt="" style="width:64px;height:64px;object-fit:contain">'
            + '<div style="font-weight:700;font-size:1.1rem">Preparando el análisis…</div>';
        document.body.appendChild(ov);
        dropEarly();
        const ok = await swReady(SW_WAIT_MS);
        target.searchParams.set('orux_sw', ok ? 'ready' : 'fail');
        location.replace(target.toString());
    }

    const params = () => new URLSearchParams(location.search);
    const wanted = () => params().get('orux') === '1';
    const go = () => {
        const ret = params().get('orux_return');
        if (ret) {
            const target = parseReturnUrl(ret);
            if (target) { handleReturn(target); return; }
            console.warn('OruxAnalyzer: orux_return ignorado (solo http://127.0.0.1:PUERTO/...)');
            dropEarly();
            return;
        }
        if (wanted()) start();
        else consumeHandoff();
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
})();