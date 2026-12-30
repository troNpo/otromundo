// ============================================================================
// route-stats-manager.js  ·  OtroMundo · Estadísticas y Análisis de Ruta
// ----------------------------------------------------------------------------
// Modo pantalla dividida (mapa 50 % / panel 50 %) con la edición congelada.
// Funciona con rutas planificadas, circulares y tracks importados (GPX/KML).
//
// Pestañas del panel:
//   1. Perfil ...... gráfica de altitud coloreada por pendiente + reproducción, scrubber y modo Medir (rango A→B) sincronizados con el mapa.
//   2. Desglose .... tarjetas resumen, ritmo con desnivel (tracks importados), reparto por perfil y reparto de pendientes.
//   3. Subidas ..... subidas y bajadas destacadas (umbrales adaptados al desnivel de la ruta) y parciales por km;
//                    pulsa una fila para verla en el mapa.
// La barra de pestañas se desliza de lado a lado (con degradados en los bordes) y el botón PDF queda fijo.
//   Mapa ........... botón 'Pendiente': colorea la ruta por bandas de pendiente (solo mientras está abierto el análisis).
//   PDF ............ botón 'PDF' junto a las pestañas: 2 páginas A4 con mapa, perfil y estadísticas (jsPDF bajo demanda).
//   4. Tramos ...... comparativa de alternativas (si hay varias) o desglose por segmentos.
//
// Uso: window.RouteStatsManager (clase). app-planner.js hace:
//        this.statsManager = new RouteStatsManager(this);   // en init()
//        this.statsManager.open() / close() / isOpen
// Depende de: window.map, maplibregl y de estos miembros de RoutePlanner:
//   currentRouteData, routesList, currentRouteIndex, points, segments, markers,
//   isTouchAddEnabled, showToast(), activateRouteVariant(), updateMarkersDraggableState(), getProfileLabel().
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
            profileLbl: 'Perfil: ', pts: '{n} puntos', secSegments: 'Tramos',
            segCols: ['Tramo', 'Perfil', 'Distancia', 'Tiempo', 'Desnivel +', 'Desnivel -'],
            segWhole: 'Ruta completa', segRoute: 'Ruta', joined: ' (unido)', segNote: 'Los desniveles por tramo son aproximados.', secDescents: 'Bajadas destacadas', descGain: 'Desnivel -',
            locale: 'es-ES',
            headerSub: 'Análisis de Ruta',
            sketchNote: 'Croquis de la ruta (no se pudo capturar el mapa)',
            mapAttrFallback: 'Mapa: © colaboradores de los proveedores de mapas (ver Atribuciones en OtroMundo)',
            mapAttrPrefix: 'Mapa: ',
            cards: {
                'Distancia': 'Distancia',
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
            diff: {"title": "Dificultad estimada", "levels": ["Muy fácil", "Fácil", "Media", "Dura", "Muy dura"], "tabs": {"hike": "Senderismo", "trail": "Trail", "bike": "Bici"}, "index": "Índice", "steep": "subida > 10 %", "estReal": "Tiempo estimado {est} · tiempo real en movimiento {real} ({pct})", "noEle": "Sin datos de altitud: solo se valora la distancia.", "note": "Estimación provisional según distancia y desnivel, pensada para una preparación física media. No incluye técnica, exposición, altitud ni condiciones."},
            estTimeNote: 'Tiempo estimado a {kmh} km/h{climb}. Estimación orientativa.',
            estClimbPart: ', incluidos {time} por desnivel (+1 h cada {climb} m de subida)',
            secElevation: 'Perfil de elevación',
            secSlopes: 'Reparto de pendientes',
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
            profileLbl: 'Profile: ', pts: '{n} waypoints', secSegments: 'Segments',
            segCols: ['Segment', 'Profile', 'Distance', 'Time', 'Gain', 'Loss'],
            segWhole: 'Whole route', segRoute: 'Route', joined: ' (merged)', segNote: 'Elevation figures per segment are approximate.', secDescents: 'Main descents', descGain: 'Elevation loss',
            locale: 'en-GB',
            headerSub: 'Route Analysis',
            sketchNote: 'Route sketch (map image could not be captured)',
            mapAttrFallback: 'Map: © map data contributors (see Attributions in OtroMundo)',
            mapAttrPrefix: 'Map: ',
            cards: {
                'Distancia': 'Distance',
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
            diff: {"title": "Estimated difficulty", "levels": ["Very easy", "Easy", "Moderate", "Hard", "Very hard"], "tabs": {"hike": "Hiking", "trail": "Trail", "bike": "Bike"}, "index": "Index", "steep": "climbing > 10 %", "estReal": "Estimated time {est} · actual moving time {real} ({pct})", "noEle": "No elevation data: only distance is considered.", "note": "Provisional estimate based on distance and elevation, intended for average fitness. Does not include technique, exposure, altitude or conditions."},
            estTimeNote: 'Estimated time at {kmh} km/h{climb}. Approximate estimate.',
            estClimbPart: ', including {time} for climb (+1 h per {climb} m ascent)',
            secElevation: 'Elevation profile',
            secSlopes: 'Gradient breakdown',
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
            profileLbl: 'Profil : ', pts: '{n} points', secSegments: 'Tronçons',
            segCols: ['Tronçon', 'Profil', 'Distance', 'Temps', 'Dénivelé +', 'Dénivelé -'],
            segWhole: 'Itinéraire complet', segRoute: 'Itinéraire', joined: ' (fusionné)', segNote: 'Les dénivelés par tronçon sont approximatifs.', secDescents: 'Principales descentes', descGain: 'Dénivelé -',
            locale: 'fr-FR',
            headerSub: 'Analyse d’itinéraire',
            sketchNote: 'Croquis du parcours (capture de la carte impossible)',
            mapAttrFallback: 'Carte : © contributeurs des fournisseurs de cartes (voir Attributions dans OtroMundo)',
            mapAttrPrefix: 'Carte : ',
            cards: {
                'Distancia': 'Distance',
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
            diff: {"title": "Difficulté estimée", "levels": ["Très facile", "Facile", "Moyenne", "Difficile", "Très difficile"], "tabs": {"hike": "Randonnée", "trail": "Trail", "bike": "Vélo"}, "index": "Indice", "steep": "montée > 10 %", "estReal": "Temps estimé {est} · temps réel en mouvement {real} ({pct})", "noEle": "Pas de données d'altitude : seule la distance est prise en compte.", "note": "Estimation provisoire basée sur la distance et le dénivelé, prévue pour une condition physique moyenne. Ne tient pas compte de la technique, de l'exposition, de l'altitude ni des conditions."},
            estTimeNote: 'Temps estimé à {kmh} km/h{climb}. Estimation indicative.',
            estClimbPart: ', dont {time} pour le dénivelé (+1 h par {climb} m de montée)',
            secElevation: 'Profil altimétrique',
            secSlopes: 'Répartition des pentes',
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
            profileLbl: 'Profil: ', pts: '{n} Punkte', secSegments: 'Abschnitte',
            segCols: ['Abschnitt', 'Profil', 'Strecke', 'Zeit', 'Anstieg', 'Abstieg'],
            segWhole: 'Gesamte Route', segRoute: 'Route', joined: ' (verbunden)', segNote: 'Die Höhenmeter je Abschnitt sind Näherungswerte.', secDescents: 'Wichtigste Abfahrten', descGain: 'Abstieg',
            locale: 'de-DE',
            headerSub: 'Routenanalyse',
            sketchNote: 'Routenskizze (Kartenbild konnte nicht erfasst werden)',
            mapAttrFallback: 'Karte: © Mitwirkende der Kartenanbieter (siehe Nachweise in OtroMundo)',
            mapAttrPrefix: 'Karte: ',
            cards: {
                'Distancia': 'Distanz',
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
            diff: {"title": "Geschätzter Schwierigkeitsgrad", "levels": ["Sehr leicht", "Leicht", "Mittel", "Schwer", "Sehr schwer"], "tabs": {"hike": "Wandern", "trail": "Trail", "bike": "Rad"}, "index": "Index", "steep": "Anstieg > 10 %", "estReal": "Geschätzte Zeit {est} · tatsächliche Bewegungszeit {real} ({pct})", "noEle": "Keine Höhendaten: nur die Distanz wird bewertet.", "note": "Vorläufige Schätzung nach Distanz und Höhenmetern, für durchschnittliche Fitness ausgelegt. Ohne Technik, Ausgesetztheit, Höhenlage und Bedingungen."},
            estTimeNote: 'Geschätzte Zeit bei {kmh} km/h{climb}. Richtwert.',
            estClimbPart: ', inkl. {time} für Höhenmeter (+1 Std. pro {climb} m Anstieg)',
            secElevation: 'Höhenprofil',
            secSlopes: 'Steigungsverteilung',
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
            profileLbl: 'Perfil: ', pts: '{n} pontos', secSegments: 'Troços',
            segCols: ['Troço', 'Perfil', 'Distância', 'Tempo', 'Desnível +', 'Desnível -'],
            segWhole: 'Rota completa', segRoute: 'Rota', joined: ' (unido)', segNote: 'Os desníveis por troço são aproximados.', secDescents: 'Descidas principais', descGain: 'Desnível -',
            locale: 'pt-PT',
            headerSub: 'Análise de Rota',
            sketchNote: 'Esboço da rota (não foi possível capturar o mapa)',
            mapAttrFallback: 'Mapa: © colaboradores dos fornecedores de mapas (ver Atribuições no OtroMundo)',
            mapAttrPrefix: 'Mapa: ',
            cards: {
                'Distancia': 'Distância',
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
            diff: {"title": "Dificuldade estimada", "levels": ["Muito fácil", "Fácil", "Média", "Difícil", "Muito difícil"], "tabs": {"hike": "Caminhada", "trail": "Trail", "bike": "Bicicleta"}, "index": "Índice", "steep": "subida > 10 %", "estReal": "Tempo estimado {est} · tempo real em movimento {real} ({pct})", "noEle": "Sem dados de altitude: só se avalia a distância.", "note": "Estimativa provisória com base na distância e no desnível, pensada para condição física média. Não inclui técnica, exposição, altitude nem condições."},
            estTimeNote: 'Tempo estimado a {kmh} km/h{climb}. Estimativa orientativa.',
            estClimbPart: ', incluindo {time} pelo desnível (+1 h por cada {climb} m de subida)',
            secElevation: 'Perfil de elevação',
            secSlopes: 'Distribuição de inclinações',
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
            profileLbl: 'Profilo: ', pts: '{n} punti', secSegments: 'Tratti',
            segCols: ['Tratto', 'Profilo', 'Distanza', 'Tempo', 'Dislivello +', 'Dislivello -'],
            segWhole: 'Percorso completo', segRoute: 'Percorso', joined: ' (unito)', segNote: 'I dislivelli per tratto sono approssimativi.', secDescents: 'Discese principali', descGain: 'Dislivello -',
            locale: 'it-IT',
            headerSub: 'Analisi Percorso',
            sketchNote: 'Schizzo del percorso (impossibile catturare la mappa)',
            mapAttrFallback: 'Mappa: © collaboratori dei fornitori di mappe (vedi Attribuzioni in OtroMundo)',
            mapAttrPrefix: 'Mappa: ',
            cards: {
                'Distancia': 'Distanza',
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
            diff: {"title": "Difficoltà stimata", "levels": ["Molto facile", "Facile", "Media", "Impegnativa", "Molto impegnativa"], "tabs": {"hike": "Escursionismo", "trail": "Trail", "bike": "Bici"}, "index": "Indice", "steep": "salita > 10 %", "estReal": "Tempo stimato {est} · tempo reale in movimento {real} ({pct})", "noEle": "Nessun dato di quota: si valuta solo la distanza.", "note": "Stima provvisoria basata su distanza e dislivello, pensata per una preparazione media. Non include tecnica, esposizione, quota né condizioni."},
            estTimeNote: 'Tempo stimato a {kmh} km/h{climb}. Stima indicativa.',
            estClimbPart: ', inclusi {time} per il dislivello (+1 h ogni {climb} m di salita)',
            secElevation: 'Profilo altimetrico',
            secSlopes: 'Ripartizione pendenze',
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

    const PDF_LOGO_URL = './ui-icons/otromundoazul.png';   // logo de la cabecera del PDF
    const PDF_LANG_KEY = 'otromundo_stats_pdf_lang';

    // Tarjeta para compartir: etiquetas cortas en los mismos 6 idiomas del PDF (el idioma sale de _resolvePdfLang()).
    const CARD_I18N = {
        es: { route: 'Ruta', dist: 'Distancia', gain: 'Desnivel +', loss: 'Desnivel −', maxEle: 'Cota máx.', est: 'Tiempo estimado' },
        en: { route: 'Route', dist: 'Distance', gain: 'Elevation gain', loss: 'Elevation loss', maxEle: 'Max. elevation', est: 'Estimated time' },
        fr: { route: 'Itinéraire', dist: 'Distance', gain: 'Dénivelé +', loss: 'Dénivelé −', maxEle: 'Alt. max.', est: 'Temps estimé' },
        de: { route: 'Route', dist: 'Distanz', gain: 'Anstieg', loss: 'Abstieg', maxEle: 'Höchster Punkt', est: 'Geschätzte Zeit' },
        pt: { route: 'Rota', dist: 'Distância', gain: 'Desnível +', loss: 'Desnível −', maxEle: 'Cota máx.', est: 'Tempo estimado' },
        it: { route: 'Percorso', dist: 'Distanza', gain: 'Dislivello +', loss: 'Dislivello −', maxEle: 'Quota max.', est: 'Tempo stimato' }
    };
    // Formatos de la tarjeta (px). top/bottom: fracción de la altura que se deja libre para el título y los datos.
    const CARD_FORMATS = { '4:5': { w: 1080, h: 1350, top: 0.17, bottom: 0.40 }, '1:1': { w: 1080, h: 1080, top: 0.17, bottom: 0.37 } };
    const CARD_KEY = 'otromundo_stats_card';
    const CARD_FONT = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif';
    const CARD_PRIVACY_M = 200;   // metros que se ocultan al principio y al final de la ruta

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
    const FILL_PREF_KEY = 'otromundo_stats_fill';   // perfil: relleno coloreado por pendiente (activado por defecto)
    const SHARE_ICON_URL = './ui-icons/fi-rr-share.svg';
    const SLOPE_PREF_KEY = 'otromundo_stats_slope'; // recuerda si la ruta va coloreada por pendiente

    const ALT_COLORS = ['#ff9800', '#ab47bc', '#4caf50']; // mismos que las alternativas del mapa
    const CYAN = '#00e5ff';
    // Contenido del botón Play/Pausa (icono SVG + texto)
    const playLabel = (playing) => `<span class="rs-play-ico ${playing ? 'pause' : 'play'}" aria-hidden="true"></span>${playing ? 'Pausa' : 'Play'}`;
    const TRAIL_COLOR = '#ff2a85'; // estela recorrida: magenta, no usado por rutas, alternativas ni tramos
    const SLOPE_HALF_WINDOW_M = 20; // ventana móvil total ≈ 40 m (20 atrás + 20 adelante)
    const PLAY_SPEEDS = [1, 2, 4];
    const PLAY_BASE_DURATION_SEC = 18; // duración total a 1× en segundos

    // ---- Utilidades -------------------------------------------------------------
    const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
    // Las fuentes estándar de jsPDF (Helvetica) solo cubren Latin-1: se sustituyen los símbolos que no incluye.
    const pdfText = (s) => String(s == null ? '' : s)
        .replace(/[\u2212\u2013\u2014]/g, '-').replace(/\u2192/g, '>').replace(/[\u25b2\u25bc\u25cf]/g, '')
        .replace(/[\u00a0\u202f\u2009]/g, ' ');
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
        ? `<span class="rs-delta ${bad === 0 ? '' : bad > 0 ? 'rs-worse' : 'rs-better'}">${txt}</span>` : '';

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
    function niceStep(range) {
        if (!(range > 0)) return 1;
        const pow = Math.pow(10, Math.floor(Math.log10(range)));
        const f = range / pow;
        return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * pow;
    }

    // ==========================================================================
    class RouteStatsManager {
        constructor(planner) {
            this.planner = planner;
            this.isOpen = false;
            this._prev = null;
            this._tab = 'profile';
            this._paceKmh = PACES[0].kmh;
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
            this._runMode = 'climbs';   // pestaña Subidas: 'climbs' | 'descents' | 'km'
            this._kmStep = 0;
            this._slopeOn = false;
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
            this._onStyleSlope = () => { if (this.isOpen && this._slopeOn) { const m = window.map; try { if (m && !m.getLayer('rs-slope-line')) this.refreshSlopeLayer(); } catch (_) {} } };
            this._onMapDrag = () => {
                if (this._followCamera) {
                    this._followCamera = false;
                    const btn = document.getElementById('rs-btn-follow');
                    if (btn) btn.classList.remove('active');
                }
            };
        }

        // ---------------------------------------------------------------- abrir / cerrar
        open() {
            const p = this.planner, map = window.map;
            const cd = p.currentRouteData;
            if (!cd || !cd.coordinates || cd.coordinates.length < 2) {
                p.showToast('Calcula o importa una ruta primero');
                return;
            }
            if (this.isOpen || !map) return;

            this._prev = {
                center: map.getCenter(), zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(),
                isTouchAddEnabled: p.isTouchAddEnabled, isGraphOpen: p.isGraphOpen
            };
            // Cancela modos de edición activos antes de congelar la interfaz.
            if (p.isGraphOpen && typeof p.hideGraph === 'function') p.hideGraph();
            if (p.circularManager && p.circularManager.isSelectingStart) {
                if (typeof p.circularManager.cancelSelection === 'function') p.circularManager.cancelSelection();
                else p.circularManager.isSelectingStart = false;
            }
            if (window.PoiManager && window.PoiManager.isPlacingMode) window.PoiManager.togglePlacingMode(false);

            this.isOpen = true;
            this._injectStyles();
            document.body.classList.add('rs-analysis-mode');
            this._ensureDom();
            this._hideEditingUI();
            if (typeof p.updateMarkersDraggableState === 'function') p.updateMarkersDraggableState();

            this._tab = 'profile';
            this._selectedSeg = null;
            this._playDist = 0;
            this._followCamera = false;
            this._measure = false;
            this._range = null;
            this._selectedClimb = null;
            this._runMode = 'climbs';
            try { this._slopeOn = localStorage.getItem(SLOPE_PREF_KEY) === '1'; } catch (_) { this._slopeOn = false; }
            try { this._fillOn = localStorage.getItem(FILL_PREF_KEY) !== '0'; } catch (_) { this._fillOn = true; }
            this._refreshData();

            this._topbar.style.display = 'flex';
            this._panel.style.display = 'flex';
            this._render();
            // Espera al reflow para medir bien topbar/panel (iOS/PWA con dvh y safe-area).
            requestAnimationFrame(() => { if (this.isOpen) this.fitRoute(); });
            document.addEventListener('keydown', this._onKey);
            map.on('dragstart', this._onMapDrag);
            ['move', 'moveend', 'styledata'].forEach((ev) => map.on(ev, this._onMapMoveHide));
            map.on('styledata', this._onStyleSlope);
            this._mountSlopeBtn();
            this.refreshSlopeLayer();
        }

        close() {
            if (!this.isOpen) return;
            this.isOpen = false;
            document.body.classList.remove('rs-analysis-mode');
            const p = this.planner, map = window.map;

            this._stopPlay();
            this._closePdfBar();
            this._closeShareCard();
            this._playDist = 0;
            this._followCamera = false;
            this._measure = false;
            this._range = null;
            this._rangeDragging = false;
            this._clearScrubber();
            this._removeHighlight();
            this._removeSlopeUi();
            document.removeEventListener('keydown', this._onKey);
            if (map) {
                map.off('styledata', this._onStyleSlope);
                map.off('dragstart', this._onMapDrag);
                ['move', 'moveend', 'styledata'].forEach((ev) => map.off(ev, this._onMapMoveHide));
            }
            if (this._resizeObs) { this._resizeObs.disconnect(); this._resizeObs = null; }

            if (this._topbar) this._topbar.style.display = 'none';
            if (this._panel) { this._panel.style.display = 'none'; this._panel.querySelector('#rs-body').innerHTML = ''; }

            this._hidden.forEach(({ el, display }) => { el.style.display = display; delete el.dataset.rsHid; });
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
        }

        // Encuadra toda la ruta en la mitad superior (sin redimensionar el <div id="map">).
        fitRoute() {
            const map = window.map, coords = this.planner.currentRouteData?.coordinates;
            if (!map || !coords || coords.length < 2) return;
            this._fitCoords(coords);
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
                    padding: {
                        top: (this._topbar ? this._topbar.offsetHeight : 48) + 32,
                        bottom: (this._panel ? this._panel.offsetHeight : Math.round(window.innerHeight * 0.5)) + 32,
                        left: 32, right: 32
                    },
                    maxZoom: 17, duration: 500
                });
            } catch (e) { console.warn('RouteStats: fitBounds falló', e); }
        }

        // ---------------------------------------------------------------- congelar edición
        _hideEl(el) {
            if (!el || el.dataset.rsHid) return;
            el.dataset.rsHid = '1';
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
            if (this.isOpen) this.refreshSlopeLayer();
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
                    const dx = (coords[i][0] - lng) * k, dy = coords[i][1] - lat;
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
            if (document.getElementById('rs-styles')) return;
            const st = document.createElement('style');
            st.id = 'rs-styles';
            st.textContent = `
/* Modo análisis: aislamiento visual declarativo (clase en <body>), sin recorrer el DOM */
body.rs-analysis-mode #top-left-banner,
body.rs-analysis-mode #route-planner-bottom-panel,
body.rs-analysis-mode #planner-zoom-controls,
body.rs-analysis-mode #planner-btn-touch-lock,
body.rs-analysis-mode #planner-btn-add-poi,
body.rs-analysis-mode #otromundo-btn-2d3d,
body.rs-analysis-mode #btn-recenter,
body.rs-analysis-mode #map-center-cursor,
body.rs-analysis-mode .side-drawer,
body.rs-analysis-mode .maplibregl-ctrl {
  display: none !important;
  visibility: hidden !important;
  pointer-events: none !important;
}
#route-stats-topbar{position:fixed;top:0;left:0;right:0;z-index:9000;display:none;align-items:center;justify-content:space-between;gap:8px;
  padding:calc(env(safe-area-inset-top,0px) + 8px) 12px 8px;background:rgba(18,18,20,.94);border-bottom:1px solid rgba(0,229,255,.35);
  font-family:sans-serif;box-sizing:border-box}
#route-stats-topbar .rs-title{color:${CYAN};font-weight:bold;font-size:.95rem;white-space:nowrap}
#route-stats-topbar .rs-actions{display:flex;gap:6px}
#route-stats-topbar button{background:rgba(0,229,255,.12);color:${CYAN};border:1px solid rgba(0,229,255,.45);border-radius:8px;
  padding:6px 10px;font-size:.78rem;font-weight:bold;cursor:pointer;white-space:nowrap}
#route-stats-topbar button.rs-primary{background:${CYAN};color:#121212}
#route-stats-panel{position:fixed;left:0;right:0;bottom:0;height:50vh;height:50dvh;z-index:9000;display:none;flex-direction:column;
  background:#121214;border-top:1.5px solid rgba(0,229,255,.5);border-radius:16px 16px 0 0;box-shadow:0 -6px 20px rgba(0,0,0,.5);
  font-family:sans-serif;color:#eee;box-sizing:border-box;padding-bottom:env(safe-area-inset-bottom,0px)}
#route-stats-panel .rs-tabs{display:flex;gap:6px;padding:8px 10px 6px;flex-shrink:0;align-items:stretch}
#route-stats-panel .rs-tabs-wrap{position:relative;flex:1 1 auto;min-width:0;display:flex}
#route-stats-panel .rs-tabs-scroll{display:flex;gap:6px;flex:1;min-width:0;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;overscroll-behavior-x:contain}
#route-stats-panel .rs-tabs-scroll::-webkit-scrollbar{display:none}
#route-stats-panel .rs-tabs-wrap::before,#route-stats-panel .rs-tabs-wrap::after{content:'';position:absolute;top:0;bottom:0;width:26px;pointer-events:none;opacity:0;transition:opacity .15s;z-index:1}
#route-stats-panel .rs-tabs-wrap::before{left:0;background:linear-gradient(90deg,#121214 15%,rgba(18,18,20,0))}
#route-stats-panel .rs-tabs-wrap::after{right:0;background:linear-gradient(270deg,#121214 15%,rgba(18,18,20,0))}
#route-stats-panel .rs-tabs-wrap.fade-l::before,#route-stats-panel .rs-tabs-wrap.fade-r::after{opacity:1}
#route-stats-panel .rs-tab{flex:1 0 auto;white-space:nowrap;background:rgba(255,255,255,.05);color:#aaa;border:none;border-radius:8px;padding:8px 14px;
  font-size:.8rem;font-weight:bold;cursor:pointer}
#route-stats-panel .rs-tab.active{background:${CYAN};color:#121212}
#rs-body{flex:1;min-height:0;display:flex;flex-direction:column;padding:0 10px 10px;box-sizing:border-box}
#rs-body.rs-scroll{overflow-y:auto;display:block;-webkit-overflow-scrolling:touch}
.rs-legend{display:flex;flex-wrap:nowrap;justify-content:space-between;gap:4px;font-size:.62rem;white-space:nowrap;color:#aaa;padding:2px 2px 6px;flex-shrink:0}
.rs-legend i{display:inline-block;width:12px;height:4px;border-radius:2px;margin-right:4px;vertical-align:middle}
.rs-chart-wrap{position:relative;flex:1;min-height:110px;touch-action:none;user-select:none;-webkit-user-select:none}
.rs-chart-wrap svg{position:absolute;inset:0;width:100%;height:100%;display:block}
.rs-capsule{position:absolute;top:2px;left:50%;transform:translateX(-50%);z-index:2;background:rgba(18,18,20,.92);border:1px solid rgba(0,229,255,.6);
  border-radius:999px;padding:4px 10px;font-size:.72rem;white-space:nowrap;pointer-events:none;color:#ddd}
.rs-capsule b{color:#fff}.rs-capsule .rs-hint{color:#888}
.rs-player{display:flex;align-items:center;gap:6px;padding:4px 0 0;flex-shrink:0}
.rs-player button{background:rgba(255,255,255,.06);color:#ddd;border:1px solid rgba(255,255,255,.14);border-radius:8px;
  padding:5px 10px;font-size:.74rem;font-weight:bold;cursor:pointer;white-space:nowrap}
.rs-player button.rs-play-btn{background:rgba(0,229,255,.16);color:${CYAN};border-color:rgba(0,229,255,.5);min-width:86px}
.rs-play-ico{display:inline-block;width:1em;height:1em;margin-right:5px;vertical-align:-0.15em;background-color:currentColor;-webkit-mask:center/contain no-repeat;mask:center/contain no-repeat}
.rs-play-ico.play{-webkit-mask-image:url('ui-icons/fi-rr-play-alt.svg');mask-image:url('ui-icons/fi-rr-play-alt.svg')}
.rs-play-ico.pause{-webkit-mask-image:url('ui-icons/fi-rr-pause-square.svg');mask-image:url('ui-icons/fi-rr-pause-square.svg')}
.rs-player button.active{background:rgba(0,229,255,.22);color:${CYAN};border-color:${CYAN}}
.rs-player .rs-prog{flex:1;height:4px;background:rgba(255,255,255,.1);border-radius:2px;overflow:hidden}
.rs-player .rs-prog>div{height:100%;width:0%;background:${CYAN}}
.rs-range{font-size:.7rem;color:#ddd;padding:4px 2px 0;flex-shrink:0;line-height:1.4}.rs-range b{color:#fff}
.rs-band.rs-prof{grid-template-columns:96px 1fr 112px}
.rs-pdf{flex:0 0 auto;background:rgba(255,255,255,.05);color:${CYAN};border:1px solid rgba(0,229,255,.45);border-radius:8px;padding:8px 12px;font-size:.78rem;font-weight:bold;cursor:pointer}
.rs-pdf:disabled{opacity:.5}
.rs-pdf-bar{position:fixed;left:10px;right:10px;z-index:9100;display:flex;flex-wrap:wrap;align-items:center;gap:8px;background:rgba(18,18,20,.97);
  border:1px solid rgba(0,229,255,.6);border-radius:12px;padding:8px 10px;font:600 .78rem sans-serif;color:#fff;box-shadow:0 4px 14px rgba(0,0,0,.5)}
.rs-pdf-bar .msg{flex:1;min-width:0}
.rs-pdf-bar .nm{flex:1 1 100%;display:flex;align-items:center;gap:4px;order:2}
.rs-pdf-bar .nm input{flex:1;min-width:0;background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:6px 8px;font-size:16px}
.rs-pdf-bar .nm span{color:#aaa}
.rs-pdf-bar .ex{flex:1 1 100%;display:flex;align-items:center;gap:6px;order:2;color:#aaa;font-weight:500}
.rs-pdf-bar .ex select{flex:1;min-width:0;background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.25);border-radius:8px;padding:6px 8px;font-size:16px}
.rs-pdf-bar .ex select option{color:#000}
.rs-pdf-bar button{order:3}.rs-pdf-bar .msg{order:1}
.rs-pdf-bar button{background:rgba(0,229,255,.16);color:${CYAN};border:1px solid ${CYAN};border-radius:8px;padding:6px 10px;font-size:.76rem;font-weight:bold;cursor:pointer}
.rs-cards{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-bottom:10px}
.rs-card{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:8px 10px}
.rs-card .l{font-size:.68rem;color:#999}.rs-card .v{font-size:1.02rem;font-weight:bold;color:#fff;margin-top:2px}
.rs-h{font-size:.78rem;font-weight:bold;color:${CYAN};margin:10px 0 6px}
.rs-chips{display:flex;gap:6px;flex-wrap:wrap}
.rs-chip{background:rgba(255,255,255,.05);color:#ccc;border:1px solid rgba(255,255,255,.12);border-radius:999px;padding:6px 10px;font-size:.74rem;cursor:pointer}
.rs-chip.active{background:rgba(0,229,255,.18);border-color:${CYAN};color:${CYAN};font-weight:bold}
.rs-band{display:grid;grid-template-columns:104px 1fr 92px;align-items:center;gap:8px;margin-bottom:7px;font-size:.72rem;color:#ccc}
.rs-band .rs-bar{height:9px;background:rgba(255,255,255,.07);border-radius:5px;overflow:hidden}
.rs-band .rs-bar>div{height:100%;border-radius:5px}
.rs-band .r{text-align:right;color:#ddd}.rs-band small{display:block;color:#888;font-size:.62rem}
.rs-routecard{background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);border-radius:10px;padding:8px 10px;margin-bottom:8px}
.rs-routecard.active{border-color:${CYAN};background:rgba(0,229,255,.07)}
.rs-routecard .hd{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:.8rem;font-weight:bold;color:#fff;margin-bottom:6px}
.rs-routecard .hd i{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px}
.rs-routecard button{background:rgba(0,229,255,.14);color:${CYAN};border:1px solid ${CYAN};border-radius:8px;padding:4px 10px;font-size:.72rem;font-weight:bold;cursor:pointer}
.rs-routecard .tag{font-size:.68rem;color:${CYAN}}
.rs-grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;font-size:.78rem;color:#fff}
.rs-grid4 .l{font-size:.62rem;color:#999}.rs-delta{display:block;font-size:.66rem;color:#aaa}
.rs-worse{color:#ff8a65}.rs-better{color:#81c784}
.rs-seg{display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.08);
  border-radius:10px;padding:8px 10px;margin-bottom:6px;cursor:pointer;font-size:.78rem}
.rs-seg.active{border-color:#ffeb3b;background:rgba(255,235,59,.08)}
.rs-seg .badge{min-width:30px;text-align:center;border-radius:6px;padding:3px 6px;font-weight:bold;color:#121212;font-size:.74rem}
.rs-seg .m{flex:1;min-width:0}.rs-seg .m small{display:block;color:#999;font-size:.66rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rs-seg .n{text-align:right;white-space:nowrap}.rs-seg .n small{display:block;color:#aaa;font-size:.68rem}
.rs-note{font-size:.7rem;color:#888;margin:6px 0}
.rs-pdf.rs-card-btn{padding:8px 9px;display:flex;align-items:center;justify-content:center}
.rs-share-ic,.rs-has-ic::before{content:'';display:inline-block;background:currentColor;-webkit-mask:url(${SHARE_ICON_URL}) center/contain no-repeat;mask:url(${SHARE_ICON_URL}) center/contain no-repeat}
.rs-share-ic{width:18px;height:18px}
.rs-has-ic::before{width:15px;height:15px;margin-right:6px;vertical-align:-2px}
.rs-legend .rs-chip{flex-shrink:0;padding:1px 8px;font-size:.62rem;margin-left:2px}
.rs-card-modal{position:fixed;inset:0;z-index:9300;display:flex;align-items:stretch;justify-content:center;background:rgba(6,6,8,.95);font-family:sans-serif;color:#eee;
  padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)}
.rs-card-modal .rs-cm-box{display:flex;flex-direction:column;width:100%;max-width:980px;min-height:0}
.rs-card-modal .rs-cm-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid rgba(0,229,255,.45);font-size:.95rem;flex-shrink:0}
.rs-card-modal .rs-cm-head b{color:${CYAN}}
.rs-card-modal .rs-cm-head button{background:rgba(0,229,255,.14);color:${CYAN};border:1px solid rgba(0,229,255,.5);border-radius:8px;padding:5px 11px;font-size:.85rem;font-weight:bold;cursor:pointer}
.rs-card-modal .rs-cm-body{flex:1;min-height:0;overflow:auto;-webkit-overflow-scrolling:touch;display:flex;flex-direction:column;gap:12px;padding:12px 14px 16px}
.rs-card-modal .rs-cm-prev{position:relative;display:flex;justify-content:center;flex-shrink:0}
.rs-card-modal .rs-cm-prev canvas{display:block;max-width:100%;max-height:46dvh;width:auto;height:auto;border-radius:10px;box-shadow:0 4px 18px rgba(0,0,0,.6);background:#1d2126}
.rs-card-modal .rs-cm-busy{position:absolute;inset:0;display:none;align-items:center;justify-content:center;text-align:center;background:rgba(8,8,10,.72);border-radius:10px;font-size:.85rem;color:#fff}
.rs-card-modal .rs-cm-ctl{display:flex;flex-direction:column;gap:10px;min-width:0}
.rs-card-modal .rs-cm-row{display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:#999}
.rs-card-modal .rs-chip:disabled{opacity:.4}
.rs-card-modal .rs-cm-sw{display:flex;align-items:center;gap:8px;font-size:.8rem;color:#ddd}
.rs-card-modal .rs-cm-sw input{width:18px;height:18px;accent-color:${CYAN}}
.rs-vid-modal{position:fixed;inset:0;z-index:9400;display:flex;flex-direction:column;align-items:center;background:#060608;font-family:sans-serif;color:#eee;padding:12px 14px 16px;gap:10px;overflow:auto}
.rs-vid-modal .rs-vm-head{display:flex;align-items:center;justify-content:space-between;width:100%;max-width:520px;font-size:.95rem;border-bottom:1px solid rgba(0,229,255,.45);padding-bottom:8px}
.rs-vid-modal .rs-vm-head b{color:${CYAN}}
.rs-vid-modal button{background:rgba(0,229,255,.16);color:${CYAN};border:1px solid ${CYAN};border-radius:10px;padding:11px 14px;font-size:.9rem;font-weight:bold;cursor:pointer}
.rs-vid-modal button.rs-primary{background:${CYAN};color:#121212}
.rs-vid-modal button:disabled{opacity:.45}
.rs-vid-modal .rs-vm-stage{position:relative;display:flex;justify-content:center;width:100%;max-width:520px}
.rs-vid-modal canvas,.rs-vid-modal video{display:block;max-width:100%;max-height:62dvh;width:auto;height:auto;border-radius:10px;box-shadow:0 4px 18px rgba(0,0,0,.6);background:#1d2126}
.rs-vid-modal .rs-vm-mode{display:flex;gap:8px;width:100%;max-width:520px}
.rs-vid-modal .rs-vm-mode button{flex:1;padding:8px 10px;font-size:.82rem;background:transparent}
.rs-vid-modal .rs-vm-mode button.on{background:rgba(0,229,255,.22)}
.rs-vid-modal .rs-vm-msg{font-size:.85rem;color:#ddd;text-align:center;max-width:520px;min-height:2.4em}
.rs-vid-modal .rs-vm-act{display:flex;gap:8px;flex-wrap:wrap;width:100%;max-width:520px}
.rs-vid-modal .rs-vm-act button{flex:1 1 130px}
.rs-card-modal .rs-cm-act{display:flex;gap:8px;flex-wrap:wrap}
.rs-card-modal .rs-cm-act button{flex:1 1 140px;background:rgba(0,229,255,.16);color:${CYAN};border:1px solid ${CYAN};border-radius:10px;padding:11px 12px;font-size:.88rem;font-weight:bold;cursor:pointer}
.rs-card-modal .rs-cm-act button.rs-primary{background:${CYAN};color:#121212}
.rs-card-modal .rs-cm-act button:disabled{opacity:.45}
@media (orientation: landscape) and (max-height: 560px){
  .rs-card-modal .rs-cm-body{flex-direction:row;align-items:flex-start}
  .rs-card-modal .rs-cm-prev canvas{max-height:calc(100dvh - 76px)}
  .rs-card-modal .rs-cm-ctl{flex:1}
}
#rs-slope-btn{position:fixed;right:10px;z-index:9050;background:rgba(18,18,20,.9);color:#ccc;border:1px solid rgba(255,255,255,.25);border-radius:999px;
  padding:6px 12px;font:600 .74rem sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.5)}
#rs-slope-btn.active{color:${CYAN};border-color:${CYAN};background:rgba(0,40,46,.92)}
#rs-slope-legend{position:fixed;left:10px;z-index:9050;display:flex;gap:8px;flex-wrap:wrap;background:rgba(18,18,20,.88);color:#ddd;border-radius:8px;padding:5px 8px;font:11px/1 sans-serif}
#rs-slope-legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:4px;vertical-align:-1px}
.rs-pulse-marker{width:16px;height:16px;border-radius:50%;background:${CYAN};border:2.5px solid #fff;box-shadow:0 0 0 0 rgba(0,229,255,.7);
  animation:rs-pulse 1.4s infinite;pointer-events:none}
@keyframes rs-pulse{0%{box-shadow:0 0 0 0 rgba(0,229,255,.7)}70%{box-shadow:0 0 0 14px rgba(0,229,255,0)}100%{box-shadow:0 0 0 0 rgba(0,229,255,0)}}
`;
            document.head.appendChild(st);
        }

        _ensureDom() {
            const mk = (id) => {
                let el = document.getElementById(id);
                if (!el) { el = document.createElement('div'); el.id = id; el.style.display = 'none'; document.body.appendChild(el); }
                return el;
            };
            this._topbar = mk('route-stats-topbar');
            this._panel = mk('route-stats-panel');
            if (!this._topbar.dataset.ready) {
                this._topbar.innerHTML = `<div class="rs-title">Análisis de Ruta</div>
<div class="rs-actions"><button type="button" id="rs-btn-refit">Reencuadrar</button>
<button type="button" id="rs-btn-close" class="rs-primary">Volver a editar ✕</button></div>`;
                this._topbar.querySelector('#rs-btn-refit').addEventListener('click', () => {
                    this._stopPlay();
                    this._followCamera = false;
                    const followBtn = document.getElementById('rs-btn-follow');
                    if (followBtn) followBtn.classList.remove('active');

                    this._selectedSeg = null;
                    this._selectedClimb = null;
                    this._range = null;
                    this._removeHighlight();
                    document.querySelectorAll('[data-climb].active, .rs-seg.active').forEach((x) => x.classList.remove('active'));
                    this._drawRange(false);
                    this.fitRoute();
                    if (this._tab === 'compare') this._render();
                });
                this._topbar.querySelector('#rs-btn-close').addEventListener('click', () => this.close());
                this._topbar.dataset.ready = '1';
            }
            if (!this._panel.dataset.ready) {
                this._panel.innerHTML = `<div class="rs-tabs" id="rs-tabs"></div><div id="rs-body"></div>`;
                this._panel.querySelector('#rs-tabs').addEventListener('click', (e) => {
                    if (e.target.closest('#rs-btn-pdf')) { this.exportPdf(); return; }
                    if (e.target.closest('#rs-btn-card')) { this.openShareCard(); return; }
                    if (e.target.closest('#rs-btn-help')) { this._stopPlay(); window.HelpModal.open('stats-' + this._tab); return; }
                    const b = e.target.closest('.rs-tab');
                    if (!b || b.dataset.tab === this._tab) return;
                    this._tab = b.dataset.tab;
                    this._render();
                    this._centerActiveTab(false);
                });
                // El scroll no burbujea: se escucha en captura para actualizar los degradados de los bordes.
                this._panel.querySelector('#rs-tabs').addEventListener('scroll', () => this._updateTabFades(), true);
                this._panel.dataset.ready = '1';
            }
            this._body = this._panel.querySelector('#rs-body');
        }

        // ---------------------------------------------------------------- render general
        _render() {
            if (!this.isOpen) return;
            const multi = this.planner.routesList.length > 1;
            const tabs = [['profile', 'Perfil'], ['summary', 'Desglose'], ['climbs', 'Subidas'], ['compare', multi ? 'Comparativa' : 'Tramos']];
            const tabsEl = this._panel.querySelector('#rs-tabs');
            const prevScroll = tabsEl.querySelector('.rs-tabs-scroll');
            const prevLeft = prevScroll ? prevScroll.scrollLeft : 0;
            tabsEl.innerHTML = `<div class="rs-tabs-wrap"><div class="rs-tabs-scroll">${tabs.map(([k, l]) =>
                `<button type="button" class="rs-tab${k === this._tab ? ' active' : ''}" data-tab="${k}">${l}</button>`).join('')}</div></div>`
                + `<button type="button" class="rs-pdf" id="rs-btn-pdf"${this._pdfBusy ? ' disabled' : ''} title="Descargar PDF con gráficas y estadísticas">${this._pdfBusy ? '…' : 'PDF'}</button>`
                + `<button type="button" class="rs-pdf rs-card-btn" id="rs-btn-card" aria-label="Tarjeta para compartir" title="Tarjeta para compartir (imagen con el mapa y los datos)"><span class="rs-share-ic"></span></button>`
                + (window.HelpModal ? `<button type="button" class="rs-pdf rs-card-btn" id="rs-btn-help" aria-label="Ayuda del análisis" title="Ayuda del análisis"><img src="ui-icons/fi-rr-interrogation.svg" width="16" height="16" alt="" style="display:block;filter:brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg);pointer-events:none"></button>` : '');

            const scEl = tabsEl.querySelector('.rs-tabs-scroll');
            if (scEl) { scEl.scrollLeft = prevLeft; this._centerActiveTab(true); }

            this._hideAuxMarkers();
            this._hideCursorHelper();
            if (this._tab !== 'profile') { this._stopPlay(); this._clearScrubber(); }
            this._selectedSeg = null;
            this._selectedClimb = null;
            this._removeHighlight();

            const body = this._body;
            body.innerHTML = '';
            body.className = this._tab === 'profile' ? '' : 'rs-scroll';
            if (this._tab === 'profile') this._renderProfileTab(body);
            else if (this._tab === 'summary') this._renderSummaryTab(body);
            else if (this._tab === 'climbs') this._renderClimbsTab(body);
            else if (multi) this._renderCompareTab(body);
            else this._renderSegmentsTab(body);

            // Redibuja las gráficas si cambia el tamaño del panel (rotación del móvil, etc.).
            if (typeof ResizeObserver === 'function') {
                if (!this._resizeObs) {
                    this._resizeObs = new ResizeObserver(() => {
                        const sz = `${this._body.clientWidth}x${this._body.clientHeight}`;
                        if (sz === this._lastSize) return;
                        this._lastSize = sz;
                        if (this.isOpen && (this._tab === 'profile' || (this._tab === 'compare' && this.planner.routesList.length > 1))) {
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

        // ---------------------------------------------------------------- barra de pestañas deslizable
        _updateTabFades() {
            const wrap = this._panel && this._panel.querySelector('.rs-tabs-wrap'), sc = wrap && wrap.querySelector('.rs-tabs-scroll');
            if (!sc) return;
            wrap.classList.toggle('fade-l', sc.scrollLeft > 2);
            wrap.classList.toggle('fade-r', sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 2);
        }

        // Centra la pestaña activa en la barra (si hay desbordamiento) y actualiza los degradados.
        _centerActiveTab(instant) {
            const sc = this._panel && this._panel.querySelector('.rs-tabs-scroll');
            if (!sc) return;
            const act = sc.querySelector('.rs-tab.active');
            if (act && sc.scrollWidth > sc.clientWidth + 2) {
                const left = clamp(act.offsetLeft - (sc.clientWidth - act.offsetWidth) / 2, 0, sc.scrollWidth - sc.clientWidth);
                try { sc.scrollTo({ left, behavior: instant ? 'auto' : 'smooth' }); } catch (_) { sc.scrollLeft = left; }
            }
            this._updateTabFades();
        }

        _noEleMessage() {
            return `<div class="rs-note" style="margin:18px 4px;font-size:.82rem;color:#bbb">
Esta ruta no incluye datos de altitud, así que no se puede calcular el perfil ni las pendientes.</div>`;
        }

        // ---------------------------------------------------------------- pestaña 1: perfil + reproducción
        _renderProfileTab(body) {
            if (!this._prof.hasEle) { body.innerHTML = this._noEleMessage(); return; }
            body.innerHTML = `<div class="rs-legend">${BANDS.map((b) =>
                `<span><i style="background:${b.color}"></i>${b.short}</span>`).join('')}<button type="button" class="rs-chip${this._fillOn ? ' active' : ''}" id="rs-fill-btn" title="Colorear el cuerpo de la gráfica según la pendiente">Relleno</button></div>
<div class="rs-chart-wrap" id="rs-chart-wrap">
  <div class="rs-capsule" id="rs-capsule">${this._hintHtml()}</div>
  <svg id="rs-chart" xmlns="http://www.w3.org/2000/svg"></svg>
</div>
<div class="rs-range" id="rs-range-info" style="display:none"></div>
<div class="rs-player">
  <button type="button" class="rs-play-btn" id="rs-btn-play">${playLabel(this._playing)}</button>
  <button type="button" id="rs-btn-speed">${PLAY_SPEEDS[this._playSpeedIdx]}×</button>
  <button type="button" id="rs-btn-follow" class="${this._followCamera ? 'active' : ''}">Seguir</button>
  <button type="button" id="rs-btn-measure" class="${this._measure ? 'active' : ''}">Medir</button>
  <div class="rs-prog"><div id="rs-prog-fill"></div></div>
</div>`;
            this._drawProfileChart();
            this._drawRange(true, true);
            if (this._playDist > 0 && !this._measure) this._updateScrub(this._playDist);

            const fb = body.querySelector('#rs-fill-btn');
            if (fb) fb.addEventListener('click', () => {
                this._fillOn = !this._fillOn;
                try { localStorage.setItem(FILL_PREF_KEY, this._fillOn ? '1' : '0'); } catch (_) { /* sin almacenamiento */ }
                fb.classList.toggle('active', this._fillOn);
                this._drawProfileChart(); this._drawRange(true, true);
                if (this._playDist > 0 && !this._measure) this._updateScrub(this._playDist);
            });

            const wrap = body.querySelector('#rs-chart-wrap');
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

            body.querySelector('#rs-btn-measure').addEventListener('click', () => this._setMeasure(!this._measure));
            body.querySelector('#rs-btn-play').addEventListener('click', () => {
                if (this._measure) this._setMeasure(false);
                if (this._playing) this._stopPlay();
                else this._startPlay();
            });
            body.querySelector('#rs-btn-speed').addEventListener('click', (e) => {
                this._playSpeedIdx = (this._playSpeedIdx + 1) % PLAY_SPEEDS.length;
                e.currentTarget.textContent = `${PLAY_SPEEDS[this._playSpeedIdx]}×`;
            });
            body.querySelector('#rs-btn-follow').addEventListener('click', (e) => {
                this._followCamera = !this._followCamera;
                e.currentTarget.classList.toggle('active', this._followCamera);
                if (this._followCamera) this._updateScrub(this._playDist, true, true);
            });
        }

        _startPlay() {
            const prof = this._prof;
            if (!prof || !(prof.total > 0) || this._playing) return;
            if (this._playDist >= prof.total - 1) this._playDist = 0;
            this._playing = true;
            this._playLastTs = performance.now();
            const btn = document.getElementById('rs-btn-play');
            if (btn) btn.innerHTML = playLabel(true);

            const step = (now) => {
                if (!this._playing || !this.isOpen) return;
                const dt = Math.min(0.1, (now - this._playLastTs) / 1000);
                this._playLastTs = now;

                const mPerSec = (prof.total / PLAY_BASE_DURATION_SEC) * PLAY_SPEEDS[this._playSpeedIdx];
                this._playDist = Math.min(prof.total, this._playDist + mPerSec * dt);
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
            const btn = document.getElementById('rs-btn-play');
            if (btn) btn.innerHTML = playLabel(false);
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

        _makeGeo(W, H, yMin, yMax, totalM, pt) {
            const pl = 40, pr = 12, pb = 22;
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

        _drawProfileChart() {
            const wrap = document.getElementById('rs-chart-wrap');
            const svg = document.getElementById('rs-chart');
            if (!wrap || !svg) return;
            const prof = this._prof;
            const W = Math.max(200, wrap.clientWidth), H = Math.max(110, wrap.clientHeight);
            const g = this._geo = this._makeGeo(W, H, prof.min, prof.max, prof.total, 30);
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

            // Relleno del cuerpo: degradado horizontal con el color de la pendiente de cada punto y máscara vertical
            // que lo desvanece desde la curva hacia la base (igual que el analizador de Orux).
            let fillDefs = '', fillPath = `<path d="${area}" fill="url(#rs-grad)"/>`;
            if (fillOn) {
                const x0 = g.xOf(0), x1 = g.xOf(prof.total), span = Math.max(1, x1 - x0);
                const fs = this._fillSlopes(prof, s);
                const stops = s.map((i, k) =>
                    `<stop offset="${clamp((g.xOf(prof.dist[i]) - x0) / span, 0, 1).toFixed(4)}" stop-color="${BANDS[bandOf(fs[k])].color}"/>`).join('');
                fillDefs = `<linearGradient id="rs-fillh" gradientUnits="userSpaceOnUse" x1="${x0.toFixed(1)}" y1="0" x2="${x1.toFixed(1)}" y2="0">${stops}</linearGradient>`
                    + `<linearGradient id="rs-fillv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".8"/><stop offset="1" stop-color="#fff" stop-opacity=".12"/></linearGradient>`
                    + `<mask id="rs-fillm" maskUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><path d="${area}" fill="url(#rs-fillv)"/></mask>`;
                fillPath = `<rect x="0" y="0" width="${W}" height="${H}" fill="url(#rs-fillh)" mask="url(#rs-fillm)"/>`;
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
                marks += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#fff" stroke="${CYAN}" stroke-width="2"/>` + label(x, y - 8, name, '#fff');
            });

            svg.innerHTML = `<defs><linearGradient id="rs-grad" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="${CYAN}" stop-opacity=".22"/><stop offset="1" stop-color="${CYAN}" stop-opacity="0"/></linearGradient>${fillDefs}</defs>`
                + this._gridSvg(g, prof.total)
                + fillPath + curve + marks
                + `<rect id="rs-range-rect" y="${g.pt}" height="${g.ph}" fill="rgba(255,235,59,.14)" stroke="#ffeb3b" stroke-width="1" visibility="hidden"/>`
                + `<line id="rs-scrub-line" y1="${g.pt}" y2="${H - g.pb}" stroke="#fff" stroke-width="1.2" stroke-dasharray="3 2" visibility="hidden"/>`
                + `<circle id="rs-scrub-dot" r="4.5" fill="${CYAN}" stroke="#fff" stroke-width="2" visibility="hidden"/>`;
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
            const line = document.getElementById('rs-scrub-line'), dot = document.getElementById('rs-scrub-dot');
            if (line) { line.setAttribute('x1', x.toFixed(1)); line.setAttribute('x2', x.toFixed(1)); line.setAttribute('visibility', 'visible'); }
            if (dot) { dot.setAttribute('cx', x.toFixed(1)); dot.setAttribute('cy', y.toFixed(1)); dot.setAttribute('visibility', 'visible'); }

            const cap = document.getElementById('rs-capsule');
            if (cap) {
                cap.innerHTML = `<b>${fmtKm(d)}</b> · quedan ${fmtKm(prof.total - d)} | <b>${Math.round(ele)} m</b> | `
                    + `<b style="color:${BANDS[bandOf(slope)].color}">${fmtPct(slope, true)}</b>`;
                cap.style.transform = 'none';
                cap.style.left = clamp(x - cap.offsetWidth / 2, 4, Math.max(4, g.W - cap.offsetWidth - 4)) + 'px';
            }

            this._updateTrail(i, lng, lat, smooth);

            const fill = document.getElementById('rs-prog-fill');
            if (fill && prof.total > 0) fill.style.width = ((d / prof.total) * 100).toFixed(1) + '%';

            const map = window.map;
            if (map && typeof maplibregl !== 'undefined') {
                if (!this._scrubberMarker) {
                    const el = document.createElement('div');
                    el.className = 'rs-pulse-marker';
                    this._scrubberMarker = new maplibregl.Marker({ element: el });
                }
                this._scrubberMarker.setLngLat([lng, lat]);
                if (!this._markerOnMap) { this._scrubberMarker.addTo(map); this._markerOnMap = true; }

                if (this._followCamera) {
                    // OJO: no usar 'padding' aquí. En MapLibre el padding de easeTo/jumpTo queda guardado en el mapa y
                    // luego fitBounds (Reencuadrar) lo suma al suyo y encuadra mal. 'offset' solo afecta a esta llamada:
                    // coloca el punto en el centro de la mitad visible (entre la barra superior y el panel).
                    const topPad = this._topbar ? this._topbar.offsetHeight : 48;
                    const botPad = this._panel ? this._panel.offsetHeight : Math.round(window.innerHeight * 0.5);
                    const camOpts = { center: [lng, lat], offset: [0, (topPad - botPad) / 2], duration: this._playing && !smooth ? 0 : 250 };
                    if (zoomIn && map.getZoom() < 14.5) camOpts.zoom = 14.5; // al activar "Seguir" acerca para que se note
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
            const src = map.getSource('rs-trail-src');
            if (src) src.setData(data); else map.addSource('rs-trail-src', { type: 'geojson', data });
            if (!map.getLayer('rs-trail-casing')) map.addLayer({ id: 'rs-trail-casing', type: 'line', source: 'rs-trail-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#121212', 'line-width': 9, 'line-opacity': 0.8 } });
            if (!map.getLayer('rs-trail-line')) map.addLayer({ id: 'rs-trail-line', type: 'line', source: 'rs-trail-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': TRAIL_COLOR, 'line-width': 5 } });
        }

        _removeTrail() {
            const map = window.map; if (!map) return;
            try {
                if (map.getLayer('rs-trail-line')) map.removeLayer('rs-trail-line');
                if (map.getLayer('rs-trail-casing')) map.removeLayer('rs-trail-casing');
                if (map.getSource('rs-trail-src')) map.removeSource('rs-trail-src');
            } catch (e) { /* el estilo puede haberse recargado */ }
            this._trailTs = 0;
        }

        // ---------------------------------------------------------------- medir un rango en la gráfica
        _hintHtml() {
            return `<span class="rs-hint">${this._measure ? 'Arrastra sobre la gráfica para medir un tramo' : 'Desliza sobre la gráfica o pulsa Play'}</span>`;
        }

        _setMeasure(on) {
            this._measure = !!on;
            this._rangeDragging = false;
            const btn = document.getElementById('rs-btn-measure');
            if (btn) btn.classList.toggle('active', this._measure);
            const cap = document.getElementById('rs-capsule');
            if (this._measure) {
                this._stopPlay();
                this._clearScrubber();
                ['rs-scrub-line', 'rs-scrub-dot'].forEach((id) => { const el = document.getElementById(id); if (el) el.setAttribute('visibility', 'hidden'); });
            } else {
                this._range = null;
            }
            if (cap) { cap.style.transform = 'translateX(-50%)'; cap.style.left = '50%'; cap.innerHTML = this._hintHtml(); }
            this._drawRange(true, true);
        }

        // Dibuja el rango seleccionado (rectángulo + estadísticas parciales) y lo resalta en el mapa.
        _drawRange(withMap, force) {
            const rect = document.getElementById('rs-range-rect'), info = document.getElementById('rs-range-info');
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
            info.innerHTML = `<b>km ${km(lo)} → ${km(hi)}</b> · ${fmtKm(hi - lo)} | `
                + `<span style="color:#81c784">+${Math.round(gl.up)} m</span> <span style="color:#ff8a65">−${Math.round(gl.down)} m</span><br>`
                + `pend. media <b style="color:${BANDS[bandOf(avg)].color}">${fmtPct(avg, true)}</b> · máx ${fmtPct(mx, true)} · mín ${fmtPct(mn, false)}`;
            info.style.display = 'block';

            if (withMap) {
                const now = performance.now();
                if (force || now - this._rangeHlTs > 100) {
                    this._rangeHlTs = now;
                    this._setHighlight(prof.coords.slice(ia, ib + 1));
                }
            }
        }

        // ---------------------------------------------------------------- subidas destacadas
        _getClimbs(prof) {
            if (!prof._climbs) prof._climbs = this._findClimbs(prof, 1);
            return prof._climbs;
        }

        // Subidas destacadas como waypoints para exportar (GPX/KML/KMZ), sin abrir el análisis: las mismas que el analizador de
        // Orux (nombre corto y datos en la descripción). Lo llama exporter.js (RouteExporter.getClimbWaypoints).
        getClimbWaypoints() {
            try {
                const rd = this.planner && this.planner.currentRouteData;
                const coords = rd && rd.coordinates;
                if (!Array.isArray(coords) || coords.length < 2) return [];
                const prof = this._getProfile(coords);
                if (!prof || !prof.hasEle) return [];
                const climbs = this._getClimbs(prof);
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
                    return { name: `Subida ${i + 1} · +${Math.round(c.gain)} m · ${Math.round(c.avg)} %`, description: lines.join('\n'),
                        lat: pt[1], lon: pt[0], ele: c.z0, type: 'Subida', group: 'climbs' };
                }).filter(Boolean);
            } catch (e) { return []; }
        }

        _getDescents(prof) {
            if (!prof._descents) prof._descents = this._findClimbs(prof, -1);
            return prof._descents;
        }

        // Umbrales adaptados a la propia ruta: con 200 m de desnivel total una subida "destacada" es de ~16 m, no de 40 m.
        // Mínimo 10 m (por debajo es ruido del MDT) y máximo 40 m (rutas de montaña).
        _runParams(total) {
            const minGain = Math.max(10, Math.min(CLIMB_MIN_GAIN, total * 0.08));
            const t = (minGain - 10) / (CLIMB_MIN_GAIN - 10);       // 0 (ruta llana) … 1 (ruta de montaña)
            return { minGain, minAvg: 1.5 + t * (CLIMB_MIN_AVG - 1.5), drop: Math.max(4, Math.min(CLIMB_DROP, minGain * 0.375)),
                     trim: Math.max(1, Math.min(3, minGain * 0.075)) };
        }

        // Recorre la altitud con una máquina de estados: una subida se cierra cuando se baja `drop` m desde la cima
        // (así las pequeñas bajadas dentro de una subida no la parten). dir = -1 hace lo mismo con las bajadas
        // (altitud y pendiente invertidas; gain/avg/max salen en positivo).
        _findClimbs(prof, dir) {
            dir = dir === -1 ? -1 : 1;
            const { dist, n } = prof;
            const ele = dir === 1 ? prof.ele : Array.from(prof.ele, (v) => -v);
            const slope = dir === 1 ? prof.slope : Array.from(prof.slope, (v) => -v);
            const P = this._runParams(dir === 1 ? prof.gain : prof.loss);
            const out = [];
            let start = 0, peak = 0;
            const finish = (a, b) => {
                // Recorta el llano previo: si no, un falso llano largo diluye la media.
                let a2 = a;
                for (let k = a; k < b; k++) { if (ele[k] <= ele[a] + P.trim) a2 = k; else break; }
                a = a2;
                const len = dist[b] - dist[a], gain = ele[b] - ele[a];
                if (b <= a || len <= 0) return;
                const avg = (gain / len) * 100;
                if (gain < P.minGain || avg < P.minAvg) return;
                let mx = -Infinity;
                for (let k = a; k <= b; k++) if (slope[k] > mx) mx = slope[k];
                // El filtro y la pendiente media usan el desnivel neto; el que se muestra es el acumulado
                // (mismo criterio y umbral que el modo Medir, para que las cifras coincidan).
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
                const o = byProfile.get(key) || { key, len: 0, time: 0, color: (s && s.color) || CYAN };
                o.len += len;
                o.time += (s && s.travelTime) || 0;
                byProfile.set(key, o);
            });
            if (byProfile.size < 2) return null;
            return [...byProfile.values()].sort((x, y) => y.len - x.len);
        }

        // ---------------------------------------------------------------- pestaña 2: desglose
        // Datos del Desglose (los usan la pestaña y el PDF).
        _summaryData() {
            const p = this.planner, prof = this._prof, r = this._activeRoute();
            const segs = p.segments || [];
            const isOriginal = segs.length > 0 && segs.some((s) => s && s.profile === 'original-track');

            const gain = r && Number.isFinite(r.ascent) ? r.ascent : prof.gain;
            const loss = r && Number.isFinite(r.descent) ? r.descent : prof.loss;
            const e = prof.hasEle;

            // Tracks importados: tiempo = distancia / ritmo + penalización por desnivel positivo (Naismith).
            const pace = PACES.find((x) => x.kmh === this._paceKmh) || PACES[0];
            const climbSec = e ? (gain / pace.climb) * 3600 : 0;
            let time;
            if (isOriginal) time = fmtTime(prof.total / (pace.kmh * 1000 / 3600) + climbSec);
            else time = (r && r.timeStr) || '—';
            const cards = [
                ['Distancia', fmtKm(prof.total)],
                ['Tiempo estimado', time],
                ['Desnivel +', e ? '+' + fmtM(gain) : '—'],
                ['Desnivel −', e ? '−' + fmtM(loss) : '—'],
                ['Cota máxima', e ? fmtM(prof.max) : '—'],
                ['Cota mínima', e ? fmtM(prof.min) : '—'],
                ['Pendiente media subida', e ? fmtPct(prof.avgUp, true) : '—'],
                ['Pendiente máx. subida', e ? fmtPct(prof.maxUp, true) : '—'],
                ['Pendiente media bajada', e ? fmtPct(prof.avgDown, false) : '—'],
                ['Pendiente máx. bajada', e ? fmtPct(prof.maxDown, false) : '—']
            ];
            return { p, prof, r, isOriginal, gain, loss, e, pace, climbSec, time, cards };
        }

        // Tarjeta "Dificultad estimada" con pestañas (Senderismo | Trail | Bici). En tracks importados la pestaña elige el ritmo del tiempo estimado
        // (en Bici, MTB o Carretera); en rutas planificadas arranca en la actividad del perfil de ruta y es solo de consulta.
        _diffState(prof, gain, loss, isOriginal) {
            const segs = this.planner.segments || [];
            let active = null, bikeKey = 'mtb';
            if (!isOriginal) {
                if (segs.some((s) => s && diffIsMotor(s.profile))) return null;
                const cnt = {};
                segs.forEach((s) => { const k = s && diffKeyFrom(s.profile); if (k) cnt[k] = (cnt[k] || 0) + 1; });
                const top = Object.keys(cnt).sort((a, b) => cnt[b] - cnt[a])[0] || null;
                active = diffTab(top);
                if (top === 'road') bikeKey = 'road';
            } else if (this._paceKmh === 22) bikeKey = 'road';
            const pick = this._diffPick;
            const sel = isOriginal ? (diffTabFromKmh(this._paceKmh) || 'hike') : ((pick && pick.active === active && pick.key) || active || 'hike');
            this._diffEstimating = isOriginal; this._diffActive = active;
            return { res: diffAssess(prof, gain, loss, bikeKey), sel, bikeKey, estimating: isOriginal, real: null };
        }

        _difficultyHtml(prof, gain, loss, isOriginal, pace, climbSec) {
            const st = this._diffState(prof, gain, loss, isOriginal);
            if (!st) return '';
            let h = diffCardHtml('rs', st.res, st.sel, { fmt: fmtTime, esc, real: null, bikeKey: st.bikeKey, estimating: st.estimating });
            if (isOriginal) h += `<div class="rs-note">El tiempo estimado de arriba usa el ritmo de ${esc(pace.label)} · ${pace.kmh} km/h${climbSec > 0 ? `; incluye ${fmtTime(climbSec)} por el desnivel (+1 h cada ${pace.climb} m de subida${pace.climb === 600 ? ', regla de Naismith' : ''})` : ''}. Estimación orientativa.</div>`;
            return h;
        }

        // Datos para la insignia del PDF: pestaña seleccionada en pantalla.
        _diffForPdf(sd) {
            if (!sd.prof.hasEle && !sd.prof.total) return null;
            const st = this._diffState(sd.prof, sd.gain, sd.loss, sd.isOriginal);
            if (!st) return null;
            return { a: st.res.find((r) => r.key === st.sel) || st.res[0], realSec: 0 };
        }

        _diffSelect(key) {
            if (this._diffEstimating) {
                const map = { hike: 4, trail: 8, mtb: 14, road: 22 };
                if (key === 'bike') this._paceKmh = this._paceKmh === 22 ? 22 : 14; else if (map[key]) this._paceKmh = map[key];
            } else if (DIFF_TABS.some((t) => t.key === key)) this._diffPick = { active: this._diffActive, key };
        }

        _renderSummaryTab(body) {
            const { p, prof, isOriginal, e, pace, climbSec, cards, gain, loss } = this._summaryData();

            let html = `<div class="rs-cards">${cards.map(([l, v]) =>
                `<div class="rs-card"><div class="l">${l}</div><div class="v">${v}</div></div>`).join('')}</div>`;

            html += this._difficultyHtml(prof, gain, loss, isOriginal, pace, climbSec);

            const mixed = this._profileBreakdown();
            if (mixed) {
                const tot = mixed.reduce((a, x) => a + x.len, 0) || 1;
                html += `<div class="rs-h">Reparto por perfil</div>` + mixed.map((x) =>
                    `<div class="rs-band rs-prof"><div><span style="color:${esc(x.color)};font-weight:bold">${esc(p.getProfileLabel(x.key))}</span></div>
<div class="rs-bar"><div style="width:${((x.len / tot) * 100).toFixed(1)}%;background:${esc(x.color)}"></div></div>
<div class="r">${fmtKm(x.len)}${x.time > 0 ? ' · ' + fmtTime(x.time) : ''}</div></div>`).join('');
            }

            if (e) {
                html += `<div class="rs-h">Reparto de pendientes</div>` + BANDS.map((b, i) => {
                    const pct = prof.total > 0 ? (prof.bandM[i] / prof.total) * 100 : 0;
                    return `<div class="rs-band"><div><span style="color:${b.color};font-weight:bold">${b.name}</span><small>${b.range}</small></div>
<div class="rs-bar"><div style="width:${pct.toFixed(1)}%;background:${b.color}"></div></div>
<div class="r">${fmtKm(prof.bandM[i])} · ${Math.round(pct)} %</div></div>`;
                }).join('');
            } else {
                html += this._noEleMessage();
            }

            body.innerHTML = html;

            body.querySelectorAll('.rs-chip[data-dk]').forEach((c) => c.addEventListener('click', () => {
                this._diffSelect(c.dataset.dk);
                const st = body.scrollTop;
                this._render();
                this._body.scrollTop = st;
            }));
        }

        // ---------------------------------------------------------------- pestaña Subidas: subidas, bajadas y parciales por km
        _kmStepAuto(total) { return total < 3000 ? 500 : total <= 40000 ? 1000 : total <= 100000 ? 5000 : 10000; }

        _kmSplits(prof, step) {
            const { dist, ele, n } = prof, out = [];
            const idxAt = (d) => { let lo = 0, hi = n - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (dist[m] < d) lo = m + 1; else hi = m; } return lo; };
            for (let d0 = 0; d0 < prof.total - 1; d0 += step) {
                const d1 = Math.min(d0 + step, prof.total);
                const a = idxAt(d0), b = idxAt(d1);
                if (b <= a) continue;
                const len = dist[b] - dist[a];
                const gl = prof.hasEle ? this._gainLoss(ele, a, b, 2) : { up: 0, down: 0 };
                out.push({ a, b, d0: dist[a], d1: dist[b], len, up: gl.up, down: gl.down, avg: prof.hasEle && len > 0 ? ((ele[b] - ele[a]) / len) * 100 : 0,
                    partial: d1 - d0 < step * 0.98 });
            }
            return out;
        }

        _renderClimbsTab(body) {
            const prof = this._prof;
            const mode = (this._runMode === 'km' || prof.hasEle) ? this._runMode : 'km';
            const tabs = [['climbs', 'Subidas'], ['descents', 'Bajadas'], ['km', 'Parciales km']];
            let html = `<div class="rs-chips">${tabs.map(([k, l]) => `<button type="button" class="rs-chip${mode === k ? ' active' : ''}" data-run="${k}">${l}</button>`).join('')}</div>`;
            let items = [];
            if (mode === 'km') {
                const auto = this._kmStepAuto(prof.total);
                const step = this._kmStep || auto;
                const steps = [500, 1000, 5000, 10000].filter((x) => x < prof.total * 1.001 || x === auto);
                html += `<div class="rs-chips" style="margin-top:6px">${steps.map((x) => `<button type="button" class="rs-chip${x === step ? ' active' : ''}" data-step="${x}">${x < 1000 ? x + ' m' : (x / 1000) + ' km'}</button>`).join('')}</div>`;
                items = this._kmSplits(prof, step);
                html += '<div style="margin-top:8px"></div>' + items.map((c, i) => {
                    const colr = prof.hasEle ? BANDS[bandOf(c.avg)].color : '#555';
                    return `<div class="rs-seg" data-item="${i}"><span class="badge" style="background:${colr}">${i + 1}</span>
<div class="m"><b>km ${comma((c.d0 / 1000).toFixed(1))} → ${comma((c.d1 / 1000).toFixed(1))}</b><small>${fmtKm(c.len)}${prof.hasEle ? ' · media ' + fmtPct(c.avg, true) : ''}${c.partial ? ' (último tramo)' : ''}</small></div>
<div class="n">${prof.hasEle ? `<span style="color:#81c784">+${Math.round(c.up)} m</span><small style="color:#ff8a65">−${Math.round(c.down)} m</small>` : ''}</div></div>`;
                }).join('') + `<div class="rs-note">Parciales cada ${step < 1000 ? step + ' m' : (step / 1000) + ' km'}. Pulsa uno para verlo en el mapa.</div>`;
            } else {
                if (!prof.hasEle) { body.innerHTML = this._noEleMessage(); return; }
                const down = mode === 'descents';
                items = down ? this._getDescents(prof) : this._getClimbs(prof);
                const P = this._runParams(down ? prof.loss : prof.gain);
                if (!items.length) {
                    html += `<div class="rs-note" style="margin:18px 4px;font-size:.82rem;color:#bbb">Esta ruta no tiene ${down ? 'bajadas' : 'subidas'} destacadas `
                        + `(se buscan de al menos ${Math.round(P.minGain)} m de desnivel y ${comma(P.minAvg.toFixed(1))} % de pendiente media, ajustado al desnivel de la ruta).</div>`;
                } else {
                    const sum = items.reduce((t, c) => t + c.gain, 0), tot = down ? prof.loss : prof.gain;
                    const share = tot > 0 ? Math.min(100, Math.round((sum / tot) * 100)) : 0;
                    const sgn = down ? '−' : '+';
                    html += `<div class="rs-legend" style="padding-top:8px">${BANDS.map((bd) => `<span><i style="background:${bd.color}"></i>${bd.short}</span>`).join('')}</div>`
                        + `<div class="rs-note" style="margin:0 0 8px">${items.length} ${down ? (items.length === 1 ? 'bajada destacada' : 'bajadas destacadas') : (items.length === 1 ? 'subida destacada' : 'subidas destacadas')}: `
                        + `<b style="color:#fff">${sgn}${fmtM(sum)}</b>${share ? ` (${share} % del desnivel ${down ? 'negativo' : 'positivo'})` : ''}.</div>`
                        + items.map((c, i) => `<div class="rs-seg" data-item="${i}">
<span class="badge" style="background:${BANDS[bandOf(down ? -c.avg : c.avg)].color}">${i + 1}</span>
<div class="m"><b>km ${comma((c.d0 / 1000).toFixed(1))} → ${comma((c.d1 / 1000).toFixed(1))}</b><small>${fmtKm(c.len)} · media ${down ? '−' : ''}${fmtPct(c.avg, true).replace(/^\+/, '')} · máx ${down ? '−' : ''}${fmtPct(c.max, true).replace(/^\+/, '')}</small></div>
<div class="n"><span style="color:${down ? '#ff8a65' : '#81c784'}">${sgn}${Math.round(c.gain)} m</span><small>${Math.round(c.z0)} → ${Math.round(c.z1)} m</small></div></div>`).join('')
                        + `<div class="rs-note">Pulsa una fila para verla en el mapa; púlsala de nuevo para quitar el resalte. El color indica la pendiente media.</div>`;
                }
            }
            body.innerHTML = html;

            const reset = () => { this._selectedClimb = null; this._removeHighlight(); this.fitRoute(); };
            body.querySelectorAll('[data-run]').forEach((el) => el.addEventListener('click', () => {
                this._runMode = el.dataset.run; reset(); this._renderClimbsTab(body);
            }));
            body.querySelectorAll('[data-step]').forEach((el) => el.addEventListener('click', () => {
                this._kmStep = parseInt(el.dataset.step, 10); reset(); this._renderClimbsTab(body);
            }));
            body.querySelectorAll('[data-item]').forEach((el) => el.addEventListener('click', () => {
                const i = parseInt(el.dataset.item, 10), c = items[i];
                if (this._selectedClimb === i) {
                    reset();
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

        // ---------------------------------------------------------------- pestaña 3a: comparativa de alternativas
        _renderCompareTab(body) {
            const p = this.planner, routes = p.routesList, act = p.currentRouteIndex;
            const profs = routes.map((r) => this._getProfile(r.coordinates));
            const hasEle = profs.every((x) => x.hasEle);
            const altColor = (i) => (i === act ? CYAN : ALT_COLORS[(i - 1) % ALT_COLORS.length] || '#ff9800');

            let html = '';
            if (hasEle) html += `<div id="rs-cmp-host" style="height:150px;position:relative;margin-bottom:8px"><svg id="rs-cmp" xmlns="http://www.w3.org/2000/svg" style="position:absolute;inset:0;width:100%;height:100%"></svg></div>`;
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
                return `<div class="rs-routecard${isAct ? ' active' : ''}">
<div class="hd"><span><i style="background:${altColor(i)}"></i>Ruta ${i + 1}${i === 0 ? ' (principal)' : ''}</span>
${isAct ? '<span class="tag">● Activa</span>' : `<button type="button" data-activate="${i}">Activar</button>`}</div>
<div class="rs-grid4">
<div><div class="l">Distancia</div>${fmtKm(pr.total)}${d(dKm, (dKm > 0 ? '+' : dKm < 0 ? '−' : '±') + comma(Math.abs(dKm).toFixed(2)) + ' km')}</div>
<div><div class="l">Desnivel +</div>${asc} m${d(dAsc, (dAsc > 0 ? '+' : dAsc < 0 ? '−' : '±') + Math.abs(dAsc) + ' m')}</div>
<div><div class="l">Desnivel −</div>${dsc} m${d(dDsc, (dDsc > 0 ? '+' : dDsc < 0 ? '−' : '±') + Math.abs(dDsc) + ' m')}</div>
<div><div class="l">Tiempo</div>${esc(r.timeStr || '—')}${d(dT, fmtMinDelta(dT))}</div>
</div></div>`;
            }).join('');
            html += `<div class="rs-note">Las diferencias se calculan respecto a la ruta activa. Al activar otra variante se actualiza el mapa.</div>`;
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
            const host = document.getElementById('rs-cmp-host'), svg = document.getElementById('rs-cmp');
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
                    ? `<path d="${d}" fill="none" stroke="${CYAN}" stroke-width="2.8" stroke-linejoin="round"/>`
                    : `<path d="${d}" fill="none" stroke="${altColor(i)}" stroke-width="2" stroke-dasharray="5 3" stroke-linejoin="round" opacity=".9"/>`;
            };
            svg.innerHTML = this._gridSvg(g, total)
                + profs.map((pr, i) => (i === act ? '' : path(pr, i))).join('') + path(profs[act], act);
        }

        // ---------------------------------------------------------------- pestaña 3b: desglose por tramos
        // Filas de la pestaña Tramos (las usan la pestaña y el PDF).
        _segmentRows() {
            const p = this.planner, prof = this._prof;
            const segs = p.segments || [], idx = this._ptIdx;
            const rows = [];
            if (segs.length && p.points.length === segs.length + 1 && idx.length === p.points.length) {
                segs.forEach((s, i) => {
                    const a = idx[i], b = Math.max(idx[i + 1], a);
                    const gl = this._gainLoss(prof.ele, a, b, 2);
                    rows.push({
                        label: 'S' + (i + 1), color: (s && s.color) || CYAN,
                        profile: s && s.profile ? p.getProfileLabel(s.profile) : '—',
                        dist: prof.dist[b] - prof.dist[a], up: gl.up, down: gl.down, a, b, time: (s && s.travelTime > 0) ? s.travelTime : 0, locked: !!(s && (s.locked || s.merged))
                    });
                });
            } else {
                const gl = this._gainLoss(prof.ele, 0, prof.n - 1, 3);
                rows.push({ label: 'Ruta', color: CYAN, profile: 'Ruta completa', whole: true, dist: prof.total, up: gl.up, down: gl.down, a: 0, b: prof.n - 1 });
            }
            return rows;
        }

        _renderSegmentsTab(body) {
            const p = this.planner, prof = this._prof;
            const rows = this._segmentRows();

            body.innerHTML = rows.map((r, i) => `<div class="rs-seg${this._selectedSeg === i ? ' active' : ''}" data-seg="${i}">
<span class="badge" style="background:${esc(r.color)}">${r.label}</span>
<div class="m"><b>${esc(r.profile)}</b>${r.locked ? ' <span style="color:#888;font-size:.66rem">· unido</span>' : ''}<small>${fmtKm(r.dist)}${r.time > 0 ? ' · ' + fmtTime(r.time) : ''}</small></div>
<div class="n">${prof.hasEle ? `<span style="color:#81c784">+${Math.round(r.up)} m</span> <span style="color:#ff8a65">−${Math.round(r.down)} m</span>` : '—'}
<small>${prof.total > 0 ? Math.round((r.dist / prof.total) * 100) : 0} % de la ruta</small></div></div>`).join('')
                + `<div class="rs-note">Pulsa un tramo para resaltarlo en el mapa. Pulsa de nuevo para quitar el resalte.${prof.hasEle ? ' Los desniveles por tramo son aproximados.' : ''}</div>`;

            body.querySelectorAll('.rs-seg').forEach((el) => el.addEventListener('click', () => {
                const i = parseInt(el.dataset.seg, 10), r = rows[i];
                if (this._selectedSeg === i) {
                    this._selectedSeg = null; this._removeHighlight(); this.fitRoute();
                } else {
                    const slice = prof.coords.slice(r.a, r.b + 1);
                    if (slice.length < 2) { p.showToast('Tramo demasiado corto para resaltar'); return; }
                    this._selectedSeg = i;
                    this._setHighlight(slice);
                    this._fitCoords(slice);
                }
                body.querySelectorAll('.rs-seg').forEach((x) => x.classList.toggle('active', parseInt(x.dataset.seg, 10) === this._selectedSeg));
            }));
        }

        // ================================================================ PDF
        // Genera un PDF A4 (normalmente 2 páginas) con mapa, perfil y estadísticas. jsPDF se carga bajo demanda.
        // El resultado no se descarga solo: aparece una barra con "Compartir" / "Descargar" para que la acción
        // ocurra en un toque nuevo del usuario (iOS exige un gesto reciente para abrir la hoja de compartir).
        async exportPdf() {
            if (!this.isOpen || this._pdfBusy) return;
            this._pdfBusy = true;
            this._closePdfBar();
            this._setPdfBtn();
            try {
                const jsPDF = await this._loadJsPdf();
                await this._loadPdfLogo();
                const mapImg = await this._captureMapImage();
                const lang = this._resolvePdfLang();
                const L = PDF_I18N[lang] || PDF_I18N.es;
                const doc = this._buildPdf(jsPDF, mapImg, lang);
                const d = new Date(), z = (n) => String(n).padStart(2, '0');
                const name = `${this._fileBase(L.pdfPrefix)}-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}.pdf`;
                this._showPdfBar('PDF listo' + (mapImg ? '' : ' (sin foto del mapa: croquis de la ruta)'), doc.output('blob'), name, jsPDF, mapImg);
            } catch (e) {
                console.error('RouteStats PDF:', e);
                this._showPdfBar('No se pudo crear el PDF: ' + ((e && e.message) || e));
            } finally {
                this._pdfBusy = false;
                this._setPdfBtn();
            }
        }

        // API para exporter.js ("Informe PDF" del modal de descarga): devuelve { blob, hasMapImage }.
        // Si el análisis no está abierto lo abre unos segundos (para encuadrar y fotografiar el mapa) y lo cierra al terminar.
        async buildPdfBlob(langOverride) {
            if (this._pdfBusy) throw new Error('ya se está generando un PDF');
            const map = window.map;
            const wasOpen = this.isOpen;
            this._pdfBusy = true;
            try {
                if (!wasOpen) {
                    this.open();
                    if (!this.isOpen) throw new Error('calcula la ruta primero');
                    // Deja que termine el encuadre y que carguen las teselas antes de fotografiar.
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
                const mapImg = await this._captureMapImage();
                const lang = langOverride ? detectPdfLang(langOverride) : this._resolvePdfLang();
                const doc = this._buildPdf(jsPDF, mapImg, lang);
                return { blob: doc.output('blob'), hasMapImage: !!mapImg };
            } finally {
                this._pdfBusy = false;
                if (!wasOpen && this.isOpen) this.close();
                this._setPdfBtn();
            }
        }

        _resolvePdfLang() {
            let saved = 'auto';
            try { const v = localStorage.getItem(PDF_LANG_KEY); if (v && (v === 'auto' || PDF_I18N[v])) saved = v; } catch (_) { /* sin almacenamiento */ }
            return detectPdfLang(saved);
        }

        // Logo de la cabecera del PDF (ui-icons/otromundoazul.png). Si no carga, la cabecera usa el título de texto.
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

        _setPdfBtn() {
            const b = document.getElementById('rs-btn-pdf');
            if (!b) return;
            b.disabled = !!this._pdfBusy;
            b.textContent = this._pdfBusy ? '…' : 'PDF';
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
            bar.id = 'rs-pdf-bar';
            bar.className = 'rs-pdf-bar';
            bar.style.bottom = ((this._panel ? this._panel.offsetHeight : 0) + 10) + 'px';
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
                // Nombre editable: se lee en el momento de pulsar Compartir / Descargar.
                let base = String(name || 'OtroMundo-analisis.pdf').replace(/\.pdf$/i, '');
                let touched = false;   // si el usuario cambia el nombre, un cambio de idioma ya no lo pisa
                const nm = document.createElement('label');
                nm.className = 'nm';
                nm.innerHTML = '<input type="text" id="rs-pdf-name" maxlength="80" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Nombre del archivo"><span>.pdf</span>';
                nm.firstChild.value = base;
                nm.firstChild.addEventListener('input', () => { touched = true; });
                bar.appendChild(nm);
                const getName = () => {
                    let n = String(nm.firstChild.value || '').replace(/\.pdf$/i, '')
                        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/\s+/g, ' ').replace(/^[\s.\-]+|[\s.\-]+$/g, '');
                    if (!n) n = base;
                    nm.firstChild.value = n;
                    return n + '.pdf';
                };
                const mkFile = (n) => { try { return new File([curBlob], n, { type: 'application/pdf' }); } catch (_) { return null; } };

                // Idioma del PDF (Auto: traducción del navegador o idioma del sistema). Al cambiarlo se vuelve a maquetar.
                if (jsPDF) {
                    const langSel = document.createElement('select');
                    langSel.id = 'rs-pdf-lang';
                    langSel.setAttribute('aria-label', 'Idioma del PDF');
                    Object.keys(PDF_LANG_NAMES).forEach((code) => {
                        const o = document.createElement('option');
                        o.value = code;
                        o.textContent = code === 'auto' ? `Auto (${detectPdfLang('auto').toUpperCase()})` : PDF_LANG_NAMES[code];
                        langSel.appendChild(o);
                    });
                    try { const sv = localStorage.getItem(PDF_LANG_KEY); if (sv && PDF_LANG_NAMES[sv]) langSel.value = sv; } catch (_) { /* sin almacenamiento */ }
                    const langRow = document.createElement('label');
                    langRow.className = 'ex';
                    langRow.append('Idioma PDF', langSel);
                    bar.appendChild(langRow);
                    langSel.addEventListener('change', () => {
                        try { localStorage.setItem(PDF_LANG_KEY, langSel.value); } catch (_) { /* sin almacenamiento */ }
                        try {
                            const chosen = detectPdfLang(langSel.value);
                            const doc = this._buildPdf(jsPDF, mapImg, chosen);
                            curBlob = doc.output('blob');
                            if (this._pdfUrl) URL.revokeObjectURL(this._pdfUrl);
                            url = URL.createObjectURL(curBlob);
                            this._pdfUrl = url;
                            if (!touched) {
                                const d = new Date(), z = (n) => String(n).padStart(2, '0');
                                base = `${this._fileBase((PDF_I18N[chosen] || PDF_I18N.es).pdfPrefix)}-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}`;
                                nm.firstChild.value = base;
                            }
                        } catch (e) { console.error('RouteStats PDF idioma:', e); bar.querySelector('.msg').textContent = 'No se pudo cambiar el idioma: ' + ((e && e.message) || e); }
                    });
                }

                // iOS exige un gesto reciente: el archivo se crea antes del toque y navigator.share se llama de forma síncrona.
                const probe = mkFile(base + '.pdf');
                if (probe && navigator.canShare && navigator.canShare({ files: [probe] })) {
                    addBtn('Compartir', () => {
                        const n = getName(), f = mkFile(n);
                        if (!f) return;
                        navigator.share({ files: [f], title: n }).catch(() => {});
                    });
                }
                addBtn('Descargar', () => {
                    const n = getName();
                    const a = document.createElement('a');
                    a.href = url; a.download = n;
                    document.body.appendChild(a); a.click(); a.remove();
                });
            }
            addBtn('✕', () => this._closePdfBar());
            document.body.appendChild(bar);
        }

        _closePdfBar() {
            const bar = document.getElementById('rs-pdf-bar');
            if (bar) bar.remove();
            if (this._pdfUrl) { URL.revokeObjectURL(this._pdfUrl); this._pdfUrl = null; }
        }

        // Texto de atribución de los mapas base cargados (campo 'attribution' de las fuentes del estilo).
        _mapAttribution(L) {
            const t = L || PDF_I18N.es;
            try {
                const srcs = window.map.getStyle().sources || {};
                const list = [];
                Object.keys(srcs).forEach((k) => {
                    const a = srcs[k] && srcs[k].attribution;
                    if (a) { const t = String(a).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim(); if (t && !list.includes(t)) list.push(t); }
                });
                if (list.length) return t.mapAttrPrefix + list.join(' · ');
            } catch (_) { /* sin estilo */ }
            return t.mapAttrFallback;
        }

        // Foto de la parte visible del mapa (entre la barra superior y el panel) con los puntos numerados encima.
        // Se lee dentro del evento 'render' porque el lienzo de MapLibre no conserva el búfer entre fotogramas.
        // Devuelve null si el lienzo no se puede leer (CORS) o sale en blanco: entonces se usa el croquis.
        async _captureMapImage() {
            const map = window.map;
            if (!map || typeof map.getCanvas !== 'function') return null;
            const temp = ['rs-hl-line', 'rs-hl-casing', 'rs-trail-line', 'rs-trail-casing', 'rs-slope-line'].filter((id) => map.getLayer(id));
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

        _cropMapCanvas(map) {
            const canvas = map.getCanvas();
            const rx = canvas.width / canvas.clientWidth, ry = canvas.height / canvas.clientHeight;
            const topH = this._topbar ? this._topbar.offsetHeight : 0;
            const bottomY = window.innerHeight - (this._panel ? this._panel.offsetHeight : 0);
            const sy = Math.round(topH * ry), sw = canvas.width, sh = Math.round((bottomY - topH) * ry);
            if (sh < 80) return null;
            const scale = Math.min(1, 1400 / sw);
            const w = Math.round(sw * scale), h = Math.round(sh * scale);
            const off = document.createElement('canvas');
            off.width = w; off.height = h;
            const ctx = off.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(canvas, 0, sy, sw, sh, 0, 0, w, h);

            // ¿Lienzo en blanco? Se comparan 64 píxeles repartidos por la imagen.
            let first = null, varied = false;
            for (let i = 0; i < 8 && !varied; i++) for (let j = 0; j < 8; j++) {
                const d = ctx.getImageData(Math.floor((i + 0.5) * w / 8), Math.floor((j + 0.5) * h / 8), 1, 1).data;
                const key = d[0] + ',' + d[1] + ',' + d[2];
                if (first === null) first = key; else if (key !== first) { varied = true; break; }
            }
            if (!varied) return null;

            // Puntos numerados (los marcadores del mapa son HTML y no salen en el lienzo).
            const R = 9 * rx * scale;
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.font = `bold ${R * 1.15}px sans-serif`;
            (this.planner.points || []).forEach((pt, k) => {
                const q = map.project([pt.coords[0], pt.coords[1]]);
                const cx = q.x * rx * scale, cy = (q.y - topH) * ry * scale;
                if (cx < -R || cy < -R || cx > w + R || cy > h + R) return;
                ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
                ctx.fillStyle = '#121212'; ctx.fill();
                ctx.lineWidth = R * 0.2; ctx.strokeStyle = CYAN; ctx.stroke();
                ctx.fillStyle = '#ffffff'; ctx.fillText(String(k + 1), cx, cy + R * 0.05);
            });
            return { url: off.toDataURL('image/jpeg', 0.85), w, h };
        }

        // ================================================================ TARJETA PARA COMPARTIR
        // Imagen (JPG/PNG) con el mapa a pantalla completa, la ruta dibujada encima y los datos clave. Todo en un <canvas> propio.
        // El mapa se captura reencuadrando la ruta con margen arriba/abajo para los textos; la ruta se dibuja desde cero (así se
        // pueden recortar el inicio y el final) y la atribución del mapa va siempre en el pie.
        _loadCardPrefs() {
            const def = { tpl: 'basic-profile', fmt: '4:5', type: 'jpg', priv: true };
            try {
                const s = JSON.parse(localStorage.getItem(CARD_KEY) || '{}');
                if (s && typeof s === 'object') {
                    if (['basic-profile', 'basic'].includes(s.tpl)) def.tpl = s.tpl;
                    if (CARD_FORMATS[s.fmt]) def.fmt = s.fmt;
                    if (s.type === 'png') def.type = 'png';
                    if (s.priv === false) def.priv = false;
                }
            } catch (_) { /* sin almacenamiento */ }
            return def;
        }

        _saveCardPrefs() { try { localStorage.setItem(CARD_KEY, JSON.stringify(this._cardSt)); } catch (_) { /* sin almacenamiento */ } }

        async openShareCard() {
            if (!this.isOpen || this._cardOpen || !this._prof) return;
            this._stopPlay();
            this._cardOpen = true;
            this._cardTok = (this._cardTok || 0) + 1;
            this._cardMaps = {};
            this._cardFile = null;
            this._cardSt = this._loadCardPrefs();
            this._buildCardModal();
            try { await this._loadPdfLogo(); this._wmImg = await this._logoImage(); } catch (_) { this._wmImg = null; }
            this._syncCardControls();
            await this._cardRefresh();
        }

        _closeShareCard() {
            try { this._closeShareVideo(); } catch (_) { /* sin vídeo */ }
            this._cardTok = (this._cardTok || 0) + 1;
            this._cardOpen = false;
            this._cardFile = null;
            this._cardMaps = null;
            const m = document.getElementById('rs-card-modal');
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
            const old = document.getElementById('rs-card-modal');
            if (old) old.remove();
            const m = document.createElement('div');
            m.id = 'rs-card-modal';
            m.className = 'rs-card-modal';
            const chips = (g, arr) => `<div class="rs-chips" data-g="${g}">${arr.map(([k, l]) => `<button type="button" class="rs-chip" data-k="${k}">${l}</button>`).join('')}</div>`;
            m.innerHTML = `<div class="rs-cm-box">
<div class="rs-cm-head"><b>Tarjeta para compartir</b><button type="button" id="rs-cm-x" aria-label="Cerrar">✕</button></div>
<div class="rs-cm-body">
  <div class="rs-cm-prev"><canvas id="rs-cm-cv" width="1080" height="1350"></canvas><div class="rs-cm-busy" id="rs-cm-busy">Preparando el mapa…</div></div>
  <div class="rs-cm-ctl">
    <div class="rs-cm-row"><span>Plantilla</span>${chips('tpl', [['basic-profile', 'Básica + perfil'], ['basic', 'Básica']])}</div>
    <div class="rs-cm-row"><span>Formato</span>${chips('fmt', [['4:5', '4:5 (1080×1350)'], ['1:1', '1:1 (1080×1080)']])}</div>
    <div class="rs-cm-row"><span>Imagen</span>${chips('type', [['jpg', 'JPG'], ['png', 'PNG']])}</div>
    <label class="rs-cm-sw"><input type="checkbox" id="rs-cm-priv"> Ocultar el inicio y el final de la ruta (${CARD_PRIVACY_M} m)</label>
    <div class="rs-note" id="rs-cm-note"></div>
    <div class="rs-cm-act"><button type="button" class="rs-primary rs-has-ic" id="rs-cm-share" disabled>Compartir</button><button type="button" id="rs-cm-dl" disabled>Descargar</button><button type="button" id="rs-cm-vid">Vídeo (15 s)</button></div>
  </div>
</div></div>`;
            document.body.appendChild(m);
            m.querySelector('#rs-cm-x').addEventListener('click', () => this._closeShareCard());
            m.addEventListener('click', (e) => { if (e.target === m) this._closeShareCard(); });
            m.querySelectorAll('.rs-chips').forEach((box) => box.addEventListener('click', (e) => {
                const b = e.target.closest('.rs-chip');
                if (!b || b.disabled) return;
                const g = box.dataset.g;
                if (this._cardSt[g] === b.dataset.k) return;
                this._cardSt[g] = b.dataset.k;
                this._saveCardPrefs();
                this._syncCardControls();
                this._cardRefresh();
            }));
            m.querySelector('#rs-cm-priv').addEventListener('change', (e) => { this._cardSt.priv = e.target.checked; this._saveCardPrefs(); this._cardRefresh(); });
            // Compartir: se llama a navigator.share de forma síncrona dentro del toque (iOS exige que no haya esperas antes);
            // por eso el archivo ya está preparado de antemano en this._cardFile.
            m.querySelector('#rs-cm-share').addEventListener('click', () => {
                const f = this._cardFile;
                if (!f) return;
                let p;
                try { p = navigator.share({ files: [f], title: f.name.replace(/\.[a-z]+$/i, '') }); } catch (err) { p = Promise.reject(err); }
                p.catch((err) => { if (!(err && err.name === 'AbortError')) this._cardDownload(); });
            });
            m.querySelector('#rs-cm-dl').addEventListener('click', () => this._cardDownload());
            m.querySelector('#rs-cm-vid').addEventListener('click', () => this._openShareVideo());
        }

        _syncCardControls() {
            const m = document.getElementById('rs-card-modal');
            if (!m) return;
            const st = this._cardSt;
            m.querySelectorAll('.rs-chips').forEach((box) => box.querySelectorAll('.rs-chip').forEach((b) => {
                b.classList.toggle('active', st[box.dataset.g] === b.dataset.k);
            }));
            m.querySelector('#rs-cm-priv').checked = !!st.priv;
        }

        _cardBusy(msg) {
            const b = document.getElementById('rs-cm-busy');
            if (!b) return;
            b.textContent = msg || '';
            b.style.display = msg ? 'flex' : 'none';
        }

        _cardNote(msg) {
            const n = document.getElementById('rs-cm-note');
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
            const hide = this._cardHideIds(map);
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
                        } catch (e) { console.warn('RouteStats: captura del mapa para la tarjeta', e); resolve(null); }
                    });
                    map.triggerRepaint();
                });
            } catch (e) {
                console.warn('RouteStats: tarjeta, reencuadre', e);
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

        // Pendiente suavizada para el relleno de color del mini perfil: ventana ≈ 1 % de la ruta (mín. 80 m).
        _fillSlopes(prof, s) {
            const w = Math.max(80, prof.total / 100) / 2;
            return s.map((i) => {
                const d = prof.dist[i];
                const a = floorIdx(prof.dist, Math.max(0, d - w)), b = floorIdx(prof.dist, Math.min(prof.total, d + w));
                const len = prof.dist[b] - prof.dist[a];
                return len > 10 ? ((prof.ele[b] - prof.ele[a]) / len) * 100 : 0;
            });
        }

        // Capas de nuestra ruta y de la ruta del planificador (GeoJSON de línea): se ocultan al fotografiar el mapa porque la ruta se
        // vuelve a dibujar en la tarjeta (con la privacidad activada, el inicio y el final recortados no deben verse).
        _cardHideIds(map) {
            try {
                const st = map.getStyle(), srcs = (st && st.sources) || {};
                return ((st && st.layers) || []).filter((l) => {
                    let vis = true;
                    try { vis = map.getLayoutProperty(l.id, 'visibility') !== 'none'; } catch (_) { /* sin dato */ }
                    if (!vis) return false;
                    if (String(l.id).indexOf('rs-') === 0) return true;
                    const src = srcs[l.source];
                    if (!src || src.type !== 'geojson') return false;
                    return l.type === 'line' || (l.type === 'symbol' && l.layout && l.layout['symbol-placement'] === 'line');
                }).map((l) => l.id);
            } catch (_) { return []; }
        }

        // Nombre de la ruta para tarjeta, vídeo y PDF: el que se escribe en Acciones (planner.routeName), o el del track / ruta activa.
        _routeTitle() {
            const p = this.planner || {}, r = this._activeRoute && this._activeRoute();
            return String(p.routeName || p.trackName || (r && r.name) || '').replace(/[\u0000-\u001f\u007f-\u009f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
        }

        // Nombre de archivo (sin extensión) a partir del nombre de la ruta: sin caracteres ilegales.
        _fileBase(fallback) {
            const n = this._routeTitle().replace(/[\\/:*?"<>|]/g, '-').replace(/^[\s.\-]+|[\s.\-]+$/g, '').slice(0, 60);
            return n || fallback;
        }

        _cardData(L, T) {
            const p = this.planner, prof = this._prof, sd = this._summaryData(), r = this._activeRoute();
            const name = this._routeTitle();
            const labels = [];
            (p.segments || []).forEach((sg) => { if (sg && sg.profile && typeof p.getProfileLabel === 'function') { const l = p.getProfileLabel(sg.profile); if (l && !labels.includes(l)) labels.push(l); } });
            const num = (v) => (Math.round(v) || 0).toLocaleString(L.locale);
            const base = [{ l: T.dist, v: fmtKm(prof.total) }];
            if (prof.hasEle) base.push({ l: T.gain, v: '+' + num(sd.gain) + ' m' }, { l: T.loss, v: '−' + num(sd.loss) + ' m' });
            if (sd.time && sd.time !== '—') base.push({ l: T.est, v: sd.time });
            return { title: name || T.route, sub: labels.join('  ·  '), base, all: base };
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
            const hasProf = prof.hasEle && st.tpl === 'basic-profile';
            const items = data.base;
            let cols, rowH, valSz, labSz;
            if (st.tpl === 'basic-profile') { cols = Math.max(1, Math.min(4, items.length)); rowH = 120; valSz = 58; labSz = 25; }
            else { cols = items.length <= 1 ? 1 : 2; rowH = 138; valSz = 78; labSz = 28; }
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
            path(); g.lineWidth = 10; g.strokeStyle = CYAN; g.stroke();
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
            g.fillStyle = CYAN; g.beginPath(); g.roundRect ? g.roundRect(60, 52, 9, data.sub ? 108 : 62, 4) : g.rect(60, 52, 9, data.sub ? 108 : 62); g.fill();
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
            const cv = document.getElementById('rs-cm-cv');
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
                const base = this._fileBase('OtroMundo-ruta');
                try { this._cardFile = new File([blob], `${base}.${st.type === 'png' ? 'png' : 'jpg'}`, { type: mime }); } catch (_) { this._cardFile = null; }
                this._cardEnable();
            };
            try { cv.toBlob(done, mime, 0.9); } catch (e) { console.warn('RouteStats: toBlob de la tarjeta', e); done(null); }
        }

        _cardEnable() {
            const f = this._cardFile, sh = document.getElementById('rs-cm-share'), dl = document.getElementById('rs-cm-dl');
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
            const m = document.getElementById('rs-vid-modal'); if (m) m.remove();
        }

        async _openShareVideo() {
            const mime = this._videoSupport();
            const old = document.getElementById('rs-vid-modal'); if (old) old.remove();
            this._vidOpen = true; const tok = this._vidTok = (this._vidTok || 0) + 1;
            this._vidFile = null; this._vidUrl = null;
            const m = document.createElement('div');
            m.id = 'rs-vid-modal'; m.className = 'rs-vid-modal';
            m.innerHTML = `<div class="rs-vm-head"><b>Vídeo de la ruta</b><button type="button" id="rs-vm-x" aria-label="Cerrar">✕</button></div>
<div class="rs-vm-stage" id="rs-vm-stage"><canvas id="rs-vm-cv" width="720" height="900"></canvas></div>
<div class="rs-vm-mode" id="rs-vm-mode"><button type="button" data-m="fit" class="on">Ruta completa</button><button type="button" data-m="follow" disabled>Seguir (experimental)</button></div>
<div class="rs-vm-msg" id="rs-vm-msg">Preparando el mapa…</div>
<div class="rs-vm-act"><button type="button" class="rs-primary" id="rs-vm-rec" disabled>Grabar vídeo</button><button type="button" class="rs-has-ic" id="rs-vm-share" style="display:none">Compartir</button><button type="button" id="rs-vm-dl" style="display:none">Descargar</button></div>`;
            document.body.appendChild(m);
            const $ = (id) => m.querySelector(id), msg = (t) => { $('#rs-vm-msg').textContent = t; };
            $('#rs-vm-x').addEventListener('click', () => this._closeShareVideo());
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
            const routeName = this._routeTitle();
            const cv = $('#rs-vm-cv'), g = cv.getContext('2d');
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
                if (k > 0 || u > 0) { line(k, 11, '#fff'); line(k, 7, CYAN); }
                // cabecera
                const gt = g.createLinearGradient(0, 0, 0, 130); gt.addColorStop(0, 'rgba(10,12,15,.88)'); gt.addColorStop(1, 'rgba(10,12,15,0)');
                g.fillStyle = gt; g.fillRect(0, 0, W, 130);
                g.textBaseline = 'alphabetic'; g.textAlign = 'left'; g.fillStyle = CYAN; g.fillRect(36, 30, 6, 44);
                g.fillStyle = '#fff'; let fs = 34; g.font = `bold ${fs}px ${CARD_FONT}`;
                while (fs > 20 && g.measureText(routeName || 'Ruta').width > W - 90) { fs -= 2; g.font = `bold ${fs}px ${CARD_FONT}`; }
                g.fillText(routeName || 'Ruta', 54, 64);
                // cabeza (punto)
                g.beginPath(); g.arc(hx, hy, 15, 0, 6.2832); g.fillStyle = '#fff'; g.fill(); g.beginPath(); g.arc(hx, hy, 9.5, 0, 6.2832); g.fillStyle = CYAN; g.fill();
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
            const rec = $('#rs-vm-rec'); rec.disabled = false;
            const modeBox = $('#rs-vm-mode'), fbtn = modeBox.querySelector('[data-m="follow"]');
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
                    const hide = this._cardHideIds(map);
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
                            $('#rs-vm-msg').textContent = `Grabando… ${Math.max(0, Math.ceil(T_ALL - t))} s`;
                            if (t >= T_ALL) break;
                            await new Promise((r) => requestAnimationFrame(r));
                        }
                    } finally { followCap = null; follow.restore(); }
                } else await new Promise((res) => {
                    const tick = () => {
                        if (!this._vidOpen || tok !== this._vidTok) return res();
                        const t = (performance.now() - t0) / 1000;
                        draw(Math.min(t, T_ALL));
                        $('#rs-vm-msg').textContent = `Grabando… ${Math.max(0, Math.ceil(T_ALL - t))} s`;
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
                const stage = $('#rs-vm-stage');
                stage.innerHTML = `<video id="rs-vm-v" src="${this._vidUrl}" controls playsinline muted loop></video>`;
                const v = stage.firstChild; try { v.play(); } catch (_) {}
                msg(ext === 'webm' ? 'Vídeo en formato WebM: algunas apps de mensajería no lo aceptan. En iPhone sale en MP4.' : `Vídeo listo (${(blob.size / 1048576).toFixed(1)} MB).`);
                rec.style.display = 'none';
                const dl = $('#rs-vm-dl'), sh = $('#rs-vm-share'); dl.style.display = '';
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
                $('.rs-vm-act').appendChild(again);
            });
        }

        // ---------------------------------------------------------------- maquetación del PDF
        _buildPdf(jsPDF, mapImg, lang) {
            const L = PDF_I18N[lang] || PDF_I18N.es;
            const p = this.planner, prof = this._prof;
            const sd = this._summaryData();
            const doc = new jsPDF({ unit: 'mm', format: 'a4' });
            const PW = 210, M = 14, CW = PW - 2 * M, BOT = 282;
            const DARK = [30, 34, 38], GRAY = [120, 128, 134], ACC = [0, 140, 160], LINE = [220, 226, 229];
            let y = 0;

            const bandRangeOf = (i) => (i === 0 ? '< -3 %' : i === 4 ? '> +12 %' : L.bandRange[i - 1]);
            const col = (hex, fb) => (/^#[0-9a-f]{6}$/i.test(hex || '') ? rgb(hex) : (fb || [90, 100, 110]));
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

            // Ejes y rejilla; devuelve las funciones de escala del gráfico.
            const frame = (x, yy, w, h, totalM, yMin, yMax) => {
                if (yMax - yMin < 20) { const m = (yMax + yMin) / 2; yMin = m - 10; yMax = m + 10; }
                else { const pad = Math.max(5, (yMax - yMin) * 0.08); yMin -= pad; yMax += pad; }
                const xOf = (d) => x + (totalM > 0 ? d / totalM : 0) * w;
                const yOf = (e) => yy + ((yMax - e) / (yMax - yMin)) * h;
                doc.setLineWidth(0.15); font(6.5, false); ink(GRAY);
                const yStep = niceStep((yMax - yMin) / 4);
                for (let v = Math.ceil(yMin / yStep) * yStep; v <= yMax; v += yStep) {
                    stroke(LINE); doc.line(x, yOf(v), x + w, yOf(v));
                    text(String(Math.round(v)), x - 1.5, yOf(v) + 0.8, { align: 'right' });
                }
                const xStep = niceStep(totalM / 1000 / 6);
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
                        if (v && v.swatch) { fill(col(v.swatch, [0, 160, 180])); doc.rect(x + 1.5, y + 1.6, 2.6, 2.6, 'F'); text(fit(v.t, c.w - 7), x + 5.2, y + 4.3); }
                        else text(c.a === 'right' ? String(v) : fit(String(v), c.w - 3), c.a === 'right' ? x + c.w - 1.5 : x + 1.5, y + 4.3, c.a === 'right' ? { align: 'right' } : undefined);
                        x += c.w;
                    });
                    stroke(LINE); doc.setLineWidth(0.15); doc.line(M, y + rh, M + CW, y + rh);
                    y += rh;
                });
                y += 2;
            };

            const bars = (items) => {   // items: { name, sub, color, pct, right }
                items.forEach((it) => {
                    ensure(8);
                    font(8.5, true); ink(DARK); text(it.name, M, y + 3.4);
                    if (it.sub) { font(6.5, false); ink(GRAY); text(it.sub, M, y + 6.2); }
                    const bx = M + 40, bw = CW - 40 - 40;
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
                catch (_) { font(16, true); ink([255, 255, 255]); text('OtroMundo', M, 11); }
            } else { font(16, true); ink([255, 255, 255]); text('OtroMundo', M, 11); }
            font(9, false); ink([0, 229, 255]); text(L.headerSub, M, 17);
            font(8.5, false); ink([200, 205, 208]);
            text(new Date().toLocaleDateString(L.locale, { day: 'numeric', month: 'long', year: 'numeric' }), M + CW, 11, { align: 'right' });
            y = 29;
            const routeTitle = this._routeTitle();
            if (routeTitle) { font(13, true); ink(DARK); text(fit(routeTitle, CW), M, y); y += 6; }
            const labels = [];
            (p.segments || []).forEach((s) => { if (s && s.profile) { const l = p.getProfileLabel(s.profile); if (!labels.includes(l)) labels.push(l); } });
            font(8.5, false); ink(GRAY);
            text(`${labels.length ? L.profileLbl + labels.join(', ') + '  ·  ' : ''}${fmtTpl(L.pts, { n: (p.points || []).length })}  ·  ${fmtKm(prof.total)}`, M, y);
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
            } else {
                this._pdfSketch(doc, M, y, CW, 62, prof, { fill, stroke, ink, font, text, col, ACC, GRAY }, L);
                y += 64;
            }

            // ---------- tarjetas resumen ----------
            const cw5 = (CW - 4 * 2) / 5, ch = 15;
            sd.cards.forEach(([label, value], i) => {
                const cx = M + (i % 5) * (cw5 + 2), cy = y + Math.floor(i / 5) * (ch + 2);
                fill([244, 247, 248]); stroke(LINE); doc.setLineWidth(0.2); doc.roundedRect(cx, cy, cw5, ch, 1.5, 1.5, 'FD');
                font(6.3, false); ink(GRAY); text(fit(L.cards[label] || label, cw5 - 4), cx + 2, cy + 4.6);
                font(10, true); ink(DARK); text(fit(value, cw5 - 4), cx + 2, cy + 11);
            });
            y += 2 * ch + 4;
            if (sd.isOriginal) {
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
                const H = 52;
                ensure(H + 22);
                section(L.secElevation);
                const cx = M + 9, cw = CW - 11;
                const f = frame(cx, y, cw, H, prof.total, prof.min, prof.max);
                const s = this._samples(prof);
                // área bajo la curva (polígono relleno en tono claro)
                const rel = [[0, f.yOf(prof.ele[s[0]]) - f.bottom]];
                let px = cx, py = f.yOf(prof.ele[s[0]]);
                s.forEach((i) => { const nx = f.xOf(prof.dist[i]), ny = f.yOf(prof.ele[i]); rel.push([nx - px, ny - py]); px = nx; py = ny; });
                rel.push([0, f.bottom - py]);
                fill([226, 246, 249]); doc.lines(rel, cx, f.bottom, [1, 1], 'F', true);
                // curva coloreada por pendiente
                doc.setLineWidth(0.6);
                try { doc.setLineCap('round'); } catch (_) { /* opcional */ }
                for (let k = 0; k < s.length - 1; k++) {
                    const a = s[k], b = s[k + 1];
                    stroke(rgb(BANDS[bandOf((prof.slope[a] + prof.slope[b]) / 2)].color));
                    doc.line(f.xOf(prof.dist[a]), f.yOf(prof.ele[a]), f.xOf(prof.dist[b]), f.yOf(prof.ele[b]));
                }
                // hitos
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
                // leyenda
                let lx = M + 9;
                font(6.5, false);
                BANDS.forEach((b, i) => {
                    fill(rgb(b.color)); doc.rect(lx, y - 1.8, 4, 1.6, 'F');
                    ink(GRAY); text(bandRangeOf(i), lx + 5, y - 0.4);
                    lx += 5 + doc.getTextWidth(pdfText(bandRangeOf(i))) + 4;
                });
                y += 3;

                ensure(52);   // el reparto de pendientes no se parte entre páginas
                section(L.secSlopes);
                bars(BANDS.map((b, i) => {
                    const pct = prof.total > 0 ? (prof.bandM[i] / prof.total) * 100 : 0;
                    return { name: L.bands[i], sub: bandRangeOf(i), color: rgb(b.color), pct, right: `${fmtKm(prof.bandM[i])}  ·  ${Math.round(pct)} %` };
                }));
            } else {
                font(8.5, false); ink(GRAY);
                text(L.noEleNote, M, y + 4);
                y += 8;
            }

            // ---------- reparto por perfil ----------
            const mixed = this._profileBreakdown();
            if (mixed) {
                section(L.secProfile);
                const tot = mixed.reduce((a, x) => a + x.len, 0) || 1;
                bars(mixed.map((x) => ({
                    name: fit(p.getProfileLabel(x.key), 38), color: col(x.color, [0, 160, 180]), pct: (x.len / tot) * 100,
                    right: fmtKm(x.len) + (x.time > 0 ? '  ·  ' + fmtTime(x.time) : '')
                })));
            }

            // ---------- subidas y bajadas destacadas ----------
            const runTable = (items, title, down) => {
                if (!items.length) return;
                section(title);
                const cc = L.climbCols.slice();
                if (down) cc[3] = L.descGain;
                const sg = down ? '-' : '+';
                const pc = (v) => (down ? '-' : '') + fmtPct(v, true).replace(/^\+/, '');
                table(
                    [{ h: cc[0], w: 9 }, { h: cc[1], w: 36 }, { h: cc[2], w: 24, a: 'right' }, { h: cc[3], w: 26, a: 'right' },
                     { h: cc[4], w: 28, a: 'right' }, { h: cc[5], w: 28, a: 'right' }, { h: cc[6], w: CW - 151, a: 'right' }],
                    items.map((c, i) => [String(i + 1), fmtTpl(L.rangeTo, { a: comma((c.d0 / 1000).toFixed(1)), b: comma((c.d1 / 1000).toFixed(1)) }), fmtKm(c.len),
                        sg + Math.round(c.gain) + ' m', pc(c.avg), pc(c.max), fmtTpl(L.rangeTo, { a: Math.round(c.z0), b: Math.round(c.z1) })])
                );
            };
            if (prof.hasEle) {
                runTable(this._getClimbs(prof), L.secClimbs, false);
                runTable(this._getDescents(prof), L.secDescents, true);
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
                        const c = i === act ? [0, 150, 170] : col(ALT_COLORS[(i - 1) % ALT_COLORS.length], [255, 152, 0]);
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
                        return [{ t: fmtTpl(L.routeLabel, { n: i + 1 }) + (isAct ? L.routeActive : ''), swatch: isAct ? '#00a0b4' : ALT_COLORS[(i - 1) % ALT_COLORS.length] },
                            fmtKm(pr.total), asc(rt, pr) + ' m', dsc(rt, pr) + ' m', rt.timeStr || '-',
                            isAct ? '-' : sg(dKm, (v) => comma(v.toFixed(2)) + ' km'), isAct || !isFinite(dT) ? '-' : pdfText(fmtMinDelta(dT))];
                    })
                );
            } else {
                const rows = this._segmentRows();
                section(L.secSegments);
                table(
                    [{ h: L.segCols[0], w: 30 }, { h: L.segCols[1], w: 46 }, { h: L.segCols[2], w: 28, a: 'right' }, { h: L.segCols[3], w: 26, a: 'right' },
                     { h: L.segCols[4], w: 26, a: 'right' }, { h: L.segCols[5], w: CW - 156, a: 'right' }],
                    rows.map((r) => [{ t: (r.whole ? L.segRoute : r.label) + (r.locked ? L.joined : ''), swatch: r.color }, r.whole ? L.segWhole : r.profile, fmtKm(r.dist), r.time > 0 ? fmtTime(r.time) : '-',
                        prof.hasEle ? '+' + Math.round(r.up) + ' m' : '-', prof.hasEle ? '-' + Math.round(r.down) + ' m' : '-'])
                );
                font(6.5, false); ink(GRAY);
                if (prof.hasEle) text(L.segNote, M, y + 1);
                y += 3;
            }

            // ---------- pie de página ----------
            const n = doc.getNumberOfPages();
            for (let i = 1; i <= n; i++) {
                doc.setPage(i);
                font(7, false); ink(GRAY);
                text(fmtTpl(L.footer, { i, n }), PW / 2, 291, { align: 'center' });
            }
            return doc;
        }

        // Croquis vectorial de la ruta cuando no hay foto del mapa.
        _pdfSketch(doc, x, y, w, h, prof, u, L) {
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
            u.font(6.5, false); u.ink(u.GRAY);
            u.text(L.sketchNote, x + 3, y + h - 2.5);
        }

        // ---------------------------------------------------------------- ruta coloreada por pendiente (solo dentro del análisis)
        // Tramos de la ruta por banda de pendiente (los de < 50 m se funden con el anterior para que no parpadee).
        _slopeData() {
            const prof = this._prof;
            if (!prof || !prof.hasEle) return null;
            if (prof._slopeFC) return prof._slopeFC;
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
            prof._slopeFC = { type: 'FeatureCollection', features: merged.map((r) => ({
                type: 'Feature', properties: { color: BANDS[r.band].color },
                geometry: { type: 'LineString', coordinates: r.idx.map((i) => [prof.coords[i][0], prof.coords[i][1]]) } })) };
            return prof._slopeFC;
        }

               _mountSlopeBtn() {
            let b = document.getElementById('rs-slope-btn');
            if (!b) {
                b = document.createElement('button');
                b.id = 'rs-slope-btn'; b.type = 'button';
                b.addEventListener('click', () => this.setSlopeColor(!this._slopeOn));
                document.body.appendChild(b);
            }
            b.style.top = ((this._topbar ? this._topbar.offsetHeight : 48) + 31) + 'px';
            b.className = this._slopeOn ? 'active' : '';
            b.textContent = this._slopeOn ? '● Pendiente' : '○ Pendiente';
            b.style.display = this._prof && this._prof.hasEle ? '' : 'none';

            // Misma altura que el botón (i) de atribuciones (attributions-manager.js): se centra la pastilla sobre él.
            const at = document.getElementById('otromundo-map-attribution-pill');
            if (at && b.style.display !== 'none') {
                const r = at.getBoundingClientRect();
                if (r.height > 0) b.style.top = Math.round(r.top + r.height / 2 - b.offsetHeight / 2) + 'px';
            }
        }
        setSlopeColor(on) {
            this._slopeOn = !!on && !!(this._prof && this._prof.hasEle);
            try { localStorage.setItem(SLOPE_PREF_KEY, on ? '1' : '0'); } catch (_) { /* sin almacenamiento */ }
            this.refreshSlopeLayer();
        }

        refreshSlopeLayer() {
            const map = window.map;
            this._mountSlopeBtn();
            const data = this.isOpen && this._slopeOn ? this._slopeData() : null;
            try {
                if (map && data) {
                    const src = map.getSource('rs-slope-src');
                    if (src) src.setData(data); else map.addSource('rs-slope-src', { type: 'geojson', data });
                    if (!map.getLayer('rs-slope-line')) {
                        // Debajo del resalte y de la estela, para que sigan viéndose encima.
                        const before = ['rs-hl-casing', 'rs-trail-casing'].find((id) => map.getLayer(id));
                        map.addLayer({ id: 'rs-slope-line', type: 'line', source: 'rs-slope-src',
                            layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 5 } }, before);
                    }
                } else if (map) {
                    if (map.getLayer('rs-slope-line')) map.removeLayer('rs-slope-line');
                    if (map.getSource('rs-slope-src')) map.removeSource('rs-slope-src');
                }
            } catch (e) { /* el estilo puede estar recargándose: se reintenta en el siguiente styledata */ }
            let lg = document.getElementById('rs-slope-legend');
            if (data && this._panel) {
                if (!lg) { lg = document.createElement('div'); lg.id = 'rs-slope-legend'; document.body.appendChild(lg); }
                lg.innerHTML = BANDS.map((b) => `<span><i style="background:${b.color}"></i>${b.short}</span>`).join('');
                lg.style.bottom = (this._panel.offsetHeight + 10) + 'px';
            } else if (lg) lg.remove();
        }

        _removeSlopeUi() {
            const map = window.map;
            try {
                if (map) {
                    if (map.getLayer('rs-slope-line')) map.removeLayer('rs-slope-line');
                    if (map.getSource('rs-slope-src')) map.removeSource('rs-slope-src');
                }
            } catch (_) { /* estilo recargándose */ }
            ['rs-slope-btn', 'rs-slope-legend'].forEach((id) => { const el = document.getElementById(id); if (el) el.remove(); });
        }

        // ---------------------------------------------------------------- resalte de tramo en el mapa
        _setHighlight(coords) {
            const map = window.map; if (!map) return;
            const data = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords.map((c) => [c[0], c[1]]) } };
            const src = map.getSource('rs-hl-src');
            if (src) src.setData(data); else map.addSource('rs-hl-src', { type: 'geojson', data });
            if (!map.getLayer('rs-hl-casing')) map.addLayer({ id: 'rs-hl-casing', type: 'line', source: 'rs-hl-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#121212', 'line-width': 10, 'line-opacity': 0.85 } });
            if (!map.getLayer('rs-hl-line')) map.addLayer({ id: 'rs-hl-line', type: 'line', source: 'rs-hl-src',
                layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#ffeb3b', 'line-width': 6 } });
        }

        _removeHighlight() {
            const map = window.map; if (!map) return;
            try {
                if (map.getLayer('rs-hl-line')) map.removeLayer('rs-hl-line');
                if (map.getLayer('rs-hl-casing')) map.removeLayer('rs-hl-casing');
                if (map.getSource('rs-hl-src')) map.removeSource('rs-hl-src');
            } catch (e) { /* el estilo puede haberse recargado */ }
        }
    }

    window.RouteStatsManager = RouteStatsManager;
})();