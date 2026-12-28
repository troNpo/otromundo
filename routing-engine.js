// ==========================================
// ROUTING-ENGINE.JS - Motor de rutas elegible (BRouter / OpenRouteService / GraphHopper) y avisos de servidor
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Qué hace:
//   1. PESTAÑAS DE MOTOR en el panel de perfiles ('#side-panel-profiles'): "BRouter" | "ORS" | "GraphHopper". La elección es
//      del usuario y es explícita: no hay cambio automático ni silencioso. Se aplica con el botón ✓ del panel
//      (el planificador recalcula la ruta) y se guarda en localStorage ('otromundo_engine').
//   2. ADAPTADORES: con un motor alternativo activo, RoutePlanner.fetchBRouterJson(url) llama a fetchAsBRouterJson(url, signal),
//      que traduce la URL de BRouter (puntos y perfil) a una petición a ORS (POST) o a GraphHopper (POST) y devuelve la
//      respuesta con el MISMO formato GeoJSON que BRouter (properties 'track-length', 'total-time', 'voicehints'). Por eso el
//      planificador, la ruta circular y el editor de tracks funcionan igual con cualquiera de los tres motores.
//   3. AVISOS: servidor lento / sin respuesta (router:slow, router:timeout, router:ok) y cuota agotada (router:quota).
//
// Motores (tabla ENGINES): cada uno tiene su prefijo de perfiles ('ors-', 'gh-'), su clave y sus textos.
// Claves (por motor, en este orden):
//   a) localStorage: la clave PROPIA del usuario (se escribe en la pestaña; se queda solo en su dispositivo),
//      'otromundo_ors_key' / 'otromundo_gh_key',
//   b) window.OTROMUNDO_ORS_KEY / window.OTROMUNDO_GH_KEY: claves COMPARTIDAS de la app (archivo opcional 'ors-config.js'
//      generado al desplegar con secretos de GitHub).
// Cuota: si el motor responde 429 por cuota agotada, se emite 'router:quota', se muestra un aviso para pegar la clave propia
// y, mientras no cambie la clave, no se hacen más peticiones a ese motor (10 min).
//
// Direcciones:
//   ORS:         https://api.heigit.org/openrouteservice/v2/directions/{perfil}/geojson   (la antigua api.openrouteservice.org cerró)
//   GraphHopper: https://graphhopper.com/api/1/route?key=...   (plan gratuito: 500 créditos/día, solo uso no comercial,
//                máx. 5 puntos por petición: si hay más, el adaptador parte la ruta en trozos de 5 y los une)
//
// Perfiles: cada motor alternativo muestra sus perfiles PROPIOS (OTROMUNDO_PROFILES.engineGroups[motor], ids con prefijo), con su
// equivalencia aproximada con BRouter. Al cambiar de motor, convertProfile() traduce el perfil por defecto y los de todos
// los tramos pasando siempre por BRouter como "idioma común" (REVERSE_* hacia BRouter, PROFILE_MAP / GH_MAP desde BRouter).
// Rutas alternativas: solo con BRouter.
// Códigos de giro: se convierten a los voicehints de BRouter (C=1, TL=2, TSLL=3, TSHL=4, TR=5, TSLR=6, TSHR=7, KL=8, KR=9,
// TLU=10, TU=11, TRU=12, OFFR=13, RNDB=14, RNLB=15; orden de la documentación de BRouter). Si exporter.js usa otra
// numeración hay que ajustar VOICE_MAP (ORS) y GH_SIGN_MAP (GraphHopper).
//
// API: window.RoutingEngine = { isORS, isAlternative, getEngine, engineLabel, setEngine, hasKey, setOwnKey, fetchAsBRouterJson,
//      mapProfile, convertProfile, consumeEngineChanged }
// ------------------------------------------------------------------
(function () {
    'use strict';
    if (window.RoutingEngine) return;

    const ORS_BASE = 'https://api.heigit.org/openrouteservice/v2/directions';
    const GH_BASE = 'https://graphhopper.com/api/1/route';
    const LS_ENGINE = 'otromundo_engine';
    const LS_MORE = 'otromundo_engine_more'; // acordeón 'Saber más' abierto ('1') o cerrado ('0')
    const ORS_MAX_WAYPOINTS = 50;
    const GH_MAX_POINTS = 5; // plan gratuito de GraphHopper

    // Tabla de motores. 'brouter' es el de base; los demás son alternativos y necesitan clave.
    const ENGINES = {
        brouter: { id: 'brouter', label: 'BRouter', long: 'BRouter (brouter.de)', prefix: '' },
        ors: {
            id: 'ors', label: 'ORS', long: 'OpenRouteService', prefix: 'ors-', lsKey: 'otromundo_ors_key', sharedVar: 'OTROMUNDO_ORS_KEY',
            signup: 'https://account.heigit.org', signupText: 'account.heigit.org', tag: 'ORS',
            credit: 'Rutas © openrouteservice.org by HeiGIT · Datos © OpenStreetMap contributors',
            info: 'Perfiles propios de OpenRouteService. Bajo cada uno se indica su equivalente aproximado en BRouter. Las variantes de BRouter '
                + '(Beta, Seguro, Sin escaleras, Velomóvil...) no existen aquí. Al cambiar de motor, tus tramos se traducen al perfil equivalente. '
                + 'El trazado y el desnivel pueden diferir de BRouter y no hay rutas alternativas.'
        },
        graphhopper: {
            id: 'graphhopper', label: 'GraphHopper', long: 'GraphHopper', prefix: 'gh-', lsKey: 'otromundo_gh_key', sharedVar: 'OTROMUNDO_GH_KEY',
            signup: 'https://www.graphhopper.com/dashboard/', signupText: 'graphhopper.com/dashboard', tag: 'GH',
            credit: 'Rutas © GraphHopper · Datos © OpenStreetMap contributors',
            info: 'Perfiles propios de GraphHopper. El plan gratuito incluye solo tres: Andando (rutas peatonales, sin los senderos difíciles que admite su perfil de senderismo de pago), '
                + 'Bici normal (trekking, evita pendientes pronunciadas) y Coche. Por eso las bicis de montaña y de carretera pasan a Bici normal. '
                + 'Bajo cada perfil se indica su equivalente aproximado en BRouter. Hay 500 créditos al día y es solo para uso no comercial. '
                + 'Las rutas largas se piden por trozos. No hay rutas alternativas.'
        }
    };
    const ALT_IDS = ['ors', 'graphhopper'];
    const normEngine = (e) => (e === 'ors' || e === 'graphhopper') ? e : 'brouter';

    const lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
    const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* sin almacenamiento */ } };

    let engine = normEngine(lsGet(LS_ENGINE));
    let engineChanged = false;

    // BRouter -> ORS
    const PROFILE_MAP = {
        'hiking-mountain': 'foot-hiking', 'hiking-beta': 'foot-hiking',
        'trekking': 'cycling-regular', 'safety': 'cycling-regular', 'trekking-nosteps': 'cycling-regular',
        'trekking-steep': 'cycling-regular', 'trekking-ignore-cr': 'cycling-regular',
        'mtb': 'cycling-mountain', 'gravel': 'cycling-mountain',
        'fastbike': 'cycling-road', 'fastbike-lowtraffic': 'cycling-road', 'fastbike-verylowtraffic': 'cycling-road',
        'shortest': 'cycling-road', 'vm-forum-velomobile-schnell': 'cycling-road', 'vm-forum-liegerad-schnell': 'cycling-road',
        'car-fast': 'driving-car', 'car-eco': 'driving-car', 'car-vario': 'driving-car', 'moped': 'driving-car'
    };
    // ORS -> BRouter (al volver de motor). Los que no existen en BRouter van al más parecido.
    const REVERSE_MAP = {
        'foot-hiking': 'hiking-mountain', 'foot-walking': 'hiking-mountain', 'wheelchair': 'hiking-mountain',
        'cycling-regular': 'trekking', 'cycling-electric': 'trekking', 'cycling-mountain': 'mtb', 'cycling-road': 'fastbike',
        'driving-car': 'car-fast', 'driving-hgv': 'car-fast'
    };
    // BRouter -> GraphHopper (plan gratuito: solo foot, bike y car; las bicis de montaña y carretera van a 'bike')
    const GH_MAP = {
        'hiking-mountain': 'foot', 'hiking-beta': 'foot',
        'trekking': 'bike', 'safety': 'bike', 'trekking-nosteps': 'bike', 'trekking-steep': 'bike', 'trekking-ignore-cr': 'bike',
        'mtb': 'bike', 'gravel': 'bike',
        'fastbike': 'bike', 'fastbike-lowtraffic': 'bike', 'fastbike-verylowtraffic': 'bike', 'shortest': 'bike',
        'vm-forum-velomobile-schnell': 'bike', 'vm-forum-liegerad-schnell': 'bike',
        'car-fast': 'car', 'car-eco': 'car', 'car-vario': 'car', 'moped': 'car'
    };
    // GraphHopper -> BRouter
    const GH_REVERSE = { 'foot': 'hiking-mountain', 'bike': 'trekking', 'car': 'car-fast' };
    const NEUTRAL = { 'manual-straight': 1, 'original-track': 1 };

    // A qué motor pertenece un perfil (por su prefijo)
    const engineOfProfile = (p) => typeof p !== 'string' ? 'brouter' : p.indexOf('ors-') === 0 ? 'ors' : p.indexOf('gh-') === 0 ? 'graphhopper' : 'brouter';
    // Traduce un perfil al motor indicado ('brouter' | 'ors' | 'graphhopper'); los neutros (manual, track original) no cambian.
    // Siempre pasa por BRouter como idioma común.
    const convertProfile = (p, toEngine) => {
        if (!p || NEUTRAL[p]) return p;
        toEngine = normEngine(toEngine);
        const from = engineOfProfile(p);
        if (from === toEngine) return p;
        let b = p;
        if (from === 'ors') b = REVERSE_MAP[p.slice(4)] || 'hiking-mountain';
        else if (from === 'graphhopper') b = GH_REVERSE[p.slice(3)] || 'hiking-mountain';
        if (toEngine === 'ors') return 'ors-' + (PROFILE_MAP[b] || 'foot-hiking');
        if (toEngine === 'graphhopper') return 'gh-' + (GH_MAP[b] || 'foot');
        return b;
    };
    // Perfil que se envía a la API de cada motor (acepta ids propios, de otro motor o de BRouter)
    const apiProfile = (p, eng) => {
        const c = (!p || NEUTRAL[p]) ? (eng === 'ors' ? 'ors-foot-hiking' : 'gh-foot') : convertProfile(p, eng);
        return c.slice(ENGINES[eng].prefix.length);
    };
    const mapProfile = (p) => apiProfile(p, 'ors');

    // Tipos de maniobra de ORS (steps[].type) -> código de BRouter. null = no se genera indicación.
    const VOICE_MAP = { 0: 2, 1: 5, 2: 4, 3: 7, 4: 3, 5: 6, 6: null, 7: 14, 8: null, 9: 11, 10: null, 11: null, 12: 8, 13: 9 };

    // Maniobras de GraphHopper (instructions[].sign) -> código de BRouter. null = no se genera indicación.
    const GH_SIGN_MAP = { '-98': 11, '-8': 10, '-7': 8, '-3': 4, '-2': 2, '-1': 3, '0': null, '1': 6, '2': 5, '3': 7, '4': null, '5': null, '6': 14, '7': 9, '8': 12 };

    // ---------------- Claves y cuota (por motor) ----------------
    const ownKey = (e = engine) => ENGINES[e] && ENGINES[e].lsKey ? (lsGet(ENGINES[e].lsKey) || '').trim() : '';
    const sharedKey = (e = engine) => ENGINES[e] && ENGINES[e].sharedVar ? String(window[ENGINES[e].sharedVar] || '').trim() : '';
    const getKey = (e = engine) => ownKey(e) || sharedKey(e);
    const lsDel = (k) => { try { localStorage.removeItem(k); } catch (_) { /* sin almacenamiento */ } };
    // Cuota agotada: con la misma clave no se vuelve a llamar al motor durante QUOTA_BLOCK_MS
    const QUOTA_BLOCK_MS = 10 * 60 * 1000;
    const quotaBlock = {}; // { [motor]: { key, until } }
    const isBlocked = (e, key) => { const b = quotaBlock[e]; return !!(b && b.key === key && Date.now() < b.until); };
    // Guarda (o borra, si va vacía) la clave propia de un motor. Devuelve true si la clave activa cambió.
    function setOwnKey(v, e = (engine === 'brouter' ? 'ors' : engine)) {
        if (!ENGINES[e] || !ENGINES[e].lsKey) return false;
        const before = getKey(e);
        v = (v || '').trim();
        if (v) lsSet(ENGINES[e].lsKey, v); else lsDel(ENGINES[e].lsKey);
        const changed = getKey(e) !== before;
        if (changed) delete quotaBlock[e];
        return changed;
    }
    const planner = () => window.RoutePlanner;
    const toast = (m) => { try { planner().showToast(m); } catch (_) { /* sin planificador */ } };

    // ---------------- Adaptadores ----------------
    // Cola sencilla: como mucho 2 peticiones a la vez (los planes gratuitos limitan peticiones por minuto).
    const q = { active: 0, waiting: [] };
    async function acquire() { if (q.active >= 2) await new Promise(r => q.waiting.push(r)); q.active++; }
    function release() { q.active--; const n = q.waiting.shift(); if (n) n(); }

    function failure(msg, { throttled = false, noRetry = true } = {}) {
        const e = new Error(msg); e.throttled = throttled; e.noRetry = noRetry; return e;
    }

    const toBRouterFeature = (coords, dist, secs, hints, eng) => ({
        type: 'FeatureCollection',
        features: [{
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: coords },
            properties: { 'track-length': String(dist || 0), 'total-time': String(secs || 0), voicehints: hints, engine: eng }
        }]
    });

    // ORS (GeoJSON) -> formato BRouter
    function convert(data) {
        const f = data && data.features && data.features[0];
        const coords = f && f.geometry && f.geometry.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) throw failure('ORS no devolvió una ruta');
        const props = f.properties || {};
        const sum = props.summary || {};
        const hints = [];
        (props.segments || []).forEach(sg => (sg.steps || []).forEach(st => {
            const cmd = VOICE_MAP[st.type];
            if (!cmd || !st.way_points || !st.way_points.length) return;
            hints.push([st.way_points[0], cmd, st.exit_number || 0, Math.round(st.distance || 0), 0]);
        }));
        return toBRouterFeature(coords, sum.distance, sum.duration, hints, 'ors');
    }

    // GraphHopper (respuesta de /route con points_encoded=false) -> formato BRouter. Une varios trozos (rutas de más de 5 puntos).
    function convertGH(parts) {
        let coords = [], dist = 0, ms = 0;
        const hints = [];
        parts.forEach((data, k) => {
            const path = data && data.paths && data.paths[0];
            const c = path && path.points && path.points.coordinates;
            if (!Array.isArray(c) || c.length < 2) throw failure('GraphHopper no devolvió una ruta');
            const offset = k === 0 ? 0 : coords.length - 1; // el primer punto de cada trozo repite el último del anterior
            (path.instructions || []).forEach(st => {
                const cmd = GH_SIGN_MAP[String(st.sign)];
                if (!cmd || !Array.isArray(st.interval)) return;
                hints.push([offset + st.interval[0], cmd, st.exit_number || 0, Math.round(st.distance || 0), 0]);
            });
            coords = k === 0 ? c.slice() : coords.concat(c.slice(1));
            dist += path.distance || 0; ms += path.time || 0;
        });
        return toBRouterFeature(coords, dist, Math.round(ms / 1000), hints, 'graphhopper');
    }

    // Respuestas de error comunes. Lanza siempre.
    async function handleErrorResponse(res, eng, key, profileApi) {
        const E = ENGINES[eng];
        let txt = '';
        try { txt = await res.text(); } catch (_) { /* sin cuerpo */ }
        if (res.status === 401 || res.status === 403) {
            toast(`Clave de ${E.long} no válida o sin permiso`);
            throw failure(`${E.long}: clave no válida (HTTP ${res.status})`);
        }
        if (res.status === 429) {
            const h = (n) => (res.headers && res.headers.get) ? res.headers.get(n) : null;
            const remaining = h('X-RateLimit-Remaining'), reset = parseInt(h('X-RateLimit-Reset') || '0', 10);
            // Cuota (diaria) agotada. ORS la nombra 'quota'; GraphHopper habla de créditos / límite diario. El límite por MINUTO sí se reintenta.
            const quota = eng === 'ors'
                ? (/quota/i.test(txt) || remaining === '0' && /quota|day/i.test(txt))
                : ((/daily|per day|quota|credit/i.test(txt) && !/minute/i.test(txt)) || (remaining === '0' && reset >= 300));
            if (quota) {
                const first = !isBlocked(eng, key);
                quotaBlock[eng] = { key, until: Date.now() + QUOTA_BLOCK_MS };
                if (first) { try { planner().emit('router:quota', { engine: eng, own: key === ownKey(eng) }); } catch (_) { /* sin planificador */ } }
                throw failure(`${E.long}: cuota agotada`, { noRetry: true });
            }
            throw failure(`${E.long}: límite de peticiones`, { throttled: true, noRetry: false });
        }
        if (res.status >= 500) throw failure(`${E.long} HTTP ${res.status}`, { throttled: true, noRetry: false });
        if (eng === 'ors' && res.status === 400 && /avoid|polygon|exceed|limit/i.test(txt) && window.AvoidZones && window.AvoidZones.orsGeoJSON()) {
            toast('OpenRouteService no ha aceptado las zonas a evitar (zona demasiado grande o ruta muy larga). Reduce las zonas o cambia de motor.');
            throw failure('ORS: zonas a evitar no admitidas');
        }
        if (eng === 'graphhopper' && res.status === 400 && /profile/i.test(txt)) {
            toast(`El perfil '${profileApi}' no está disponible en tu plan de GraphHopper. Elige otro perfil.`);
            throw failure(`GraphHopper: perfil no disponible (${profileApi})`);
        }
        throw failure(`${E.long}: sin ruta (HTTP ${res.status})`);
    }

    // Zonas a evitar (avoid-zones.js) -> options.avoid_polygons de ORS. Vacío si no hay zonas.
    function avoidOptions() {
        const g = window.AvoidZones && window.AvoidZones.orsGeoJSON ? window.AvoidZones.orsGeoJSON() : null;
        return g ? { options: { avoid_polygons: g } } : {};
    }
    async function requestORS(coordinates, profile, wantTurns, signal, key) {
        return fetch(`${ORS_BASE}/${profile}/geojson`, {
            method: 'POST', signal,
            headers: { 'Authorization': key, 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign({
                coordinates, elevation: true, instructions: wantTurns, language: 'es',
                radiuses: coordinates.map(() => 1000) // metros máximos para encontrar vía cerca de cada punto
            }, avoidOptions()))
        });
    }
    async function requestGH(points, profile, wantTurns, signal, key) {
        return fetch(`${GH_BASE}?key=${encodeURIComponent(key)}`, {
            method: 'POST', signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ points, profile, points_encoded: false, elevation: true, instructions: wantTurns, locale: 'es', calc_points: true })
        });
    }

    async function fetchAsBRouterJson(url, signal) {
        const eng = engine;
        if (eng === 'brouter') throw failure('Motor BRouter: el adaptador no se usa');
        const E = ENGINES[eng];
        const key = getKey(eng);
        if (!key) { toast(`Falta la clave de ${E.long} (panel de perfiles)`); throw failure(`Sin clave de ${E.long}`); }
        const u = new URL(url, location.href);
        const lonlats = (u.searchParams.get('lonlats') || '').split('|').filter(Boolean);
        const alt = parseInt(u.searchParams.get('alternativeidx') || '0', 10);
        if (alt > 0) return { type: 'FeatureCollection', features: [] }; // sin alternativas con motores alternativos
        const coordinates = lonlats.map(s => s.split(',').slice(0, 2).map(Number));
        if (coordinates.length < 2 || coordinates.some(c => c.some(isNaN))) throw failure('Puntos no válidos');
        if (eng === 'ors' && coordinates.length > ORS_MAX_WAYPOINTS) throw failure('Demasiados puntos para OpenRouteService');
        const wantTurns = u.searchParams.has('turnInstructionMode');
        const profile = apiProfile(u.searchParams.get('profile'), eng);

        if (isBlocked(eng, key)) throw failure(`${E.long}: cuota agotada`, { noRetry: true });

        // GraphHopper (plan gratuito): como mucho 5 puntos por petición; si hay más se piden trozos que comparten el punto de unión
        const chunks = [];
        if (eng === 'graphhopper' && coordinates.length > GH_MAX_POINTS) {
            for (let a = 0; a < coordinates.length - 1; a += GH_MAX_POINTS - 1) chunks.push(coordinates.slice(a, a + GH_MAX_POINTS));
        } else chunks.push(coordinates);

        await acquire();
        try {
            const parts = [];
            for (const pts of chunks) {
                const res = eng === 'ors'
                    ? await requestORS(pts, profile, wantTurns, signal, key)
                    : await requestGH(pts, profile, wantTurns, signal, key);
                if (!res.ok) await handleErrorResponse(res, eng, key, profile);
                parts.push(await res.json());
            }
            return eng === 'ors' ? convert(parts[0]) : convertGH(parts);
        } finally { release(); }
    }

    // ---------------- Estado del motor ----------------
    function setEngine(e) {
        const next = normEngine(e);
        if (next === engine) return false;
        engine = next;
        lsSet(LS_ENGINE, engine);
        engineChanged = true;
        convertAllProfiles();
        document.body.dataset.routingEngine = engine;
        return true;
    }

    // Al cambiar de motor: perfil por defecto y de cada tramo se traducen al nuevo motor, la caché de tramos se vacía
    // (no mezcla motores) y se refrescan el banner y el selector del modal de ruta circular.
    function convertAllProfiles() {
        const P = planner();
        if (!P) return;
        P.profile = convertProfile(P.profile, engine);
        (P.segments || []).forEach(sg => {
            if (sg && sg.profile) sg.profile = convertProfile(sg.profile, engine);
            if (sg && sg.lockedProfile) sg.lockedProfile = convertProfile(sg.lockedProfile, engine);
        });
        P._segCache = new Map();
        P.updateDefaultProfileStatus();
        const cm = P.circularManager, sel = document.getElementById('loop-profile-select');
        if (cm && sel && typeof cm.fillProfileOptions === 'function') { cm.fillProfileOptions(sel); sel.value = P.profile; cm.currentProfile = P.profile; }
    }

    // ---------------- UI: pestañas en el panel de perfiles ----------------
    let pending = engine, tabs = null;
    const drafts = {}; // texto escrito en la caja de clave de cada motor mientras se cambia de pestaña

    function styleTab(btn, on) {
        btn.style.cssText = 'flex:1;min-width:0;padding:9px 4px;border-radius:9px;font-size:.76rem;font-weight:bold;cursor:pointer;font-family:inherit;white-space:nowrap;'
            + (on ? 'background:rgba(0,229,255,.18);border:1.5px solid #00e5ff;color:#00e5ff;'
                  : 'background:rgba(255,255,255,.05);border:1.5px solid rgba(255,255,255,.15);color:#bbb;');
    }

    // Tarjeta «Ruta circular» (panel de perfiles): no está con GraphHopper (la calibración mide el bucle varias veces y su plan gratuito
    // parte cada medición en varias peticiones). El modal usa el motor YA aplicado, así que si la pestaña que se ve es otra se atenúa.
    function refreshCircCard() {
        const wrap = document.getElementById('circ-card-wrap');
        if (!wrap) return;
        wrap.style.display = pending === 'graphhopper' ? 'none' : 'flex';
        const other = pending !== engine;
        const btn = wrap.querySelector('#planner-circular-route-card');
        if (btn) { btn.style.pointerEvents = other ? 'none' : ''; btn.style.opacity = other ? '.5' : '1'; }
        const note = wrap.querySelector('#circ-card-note');
        if (note) note.style.display = other ? 'block' : 'none';
    }

    // Tarjeta «Alternativas automáticas» (en index.html, panel de perfiles): solo BRouter las calcula, así que solo se muestra en su
    // pestaña, y se desactivan mientras haya rutas alternativas manuales (route-variants.js). Sigue la pestaña que se está viendo.
    function refreshAltCard() {
        refreshCircCard();
        const card = document.getElementById('auto-alt-card');
        if (!card) return;
        const RV = window.RouteVariants;
        const manual = !!(RV && typeof RV.isActive === 'function' && RV.isActive());
        const noEngine = pending !== 'brouter';
        // Con ORS o GraphHopper la tarjeta ni aparece (no las calculan); con BRouter solo se atenúa mientras haya rutas manuales.
        card.style.display = noEngine ? 'none' : 'flex';
        card.querySelectorAll('input[name="brouter-alternatives"]').forEach(i => { i.disabled = manual; });
        card.style.opacity = manual ? '.55' : '1';
        const note = card.querySelector('#auto-alt-note');
        if (note) {
            note.style.display = manual ? 'block' : 'none';
            note.textContent = manual
                ? 'Desactivadas mientras haya rutas alternativas manuales (pestaña Acciones de Gestión de ruta). Quítalas para volver a usarlas.'
                : '';
        }
    }

    function refreshTabs() {
        if (!tabs) return;
        refreshAltCard();
        tabs.querySelectorAll('[data-eng]').forEach(b => styleTab(b, b.dataset.eng === pending));
        const more = tabs.querySelector('#om-more');
        if (more) more.style.display = pending === 'brouter' ? 'none' : 'block';
        Object.keys(ENGINES).forEach(id => {
            const info = tabs.querySelector('#om-engine-info-' + id);
            if (info) info.style.display = pending === id ? 'block' : 'none';
            const cr = tabs.querySelector('#om-engine-credit-' + id);
            if (cr) cr.style.display = pending === id ? 'block' : 'none';
            const list = document.getElementById('om-profiles-' + id);
            if (list) list.style.display = pending === id ? 'flex' : 'none';
        });
        const brList = document.querySelector('#side-panel-profiles .map-options-list');
        if (brList) brList.style.display = pending === 'brouter' ? 'flex' : 'none';
        const box = tabs.querySelector('#om-engine-key-box');
        box.style.display = pending === 'brouter' ? 'none' : 'block';
        if (pending === 'brouter') return;
        const E = ENGINES[pending];
        const inp = tabs.querySelector('#om-engine-key');
        if (inp && inp.dataset.eng !== pending) { inp.dataset.eng = pending; inp.value = drafts[pending] != null ? drafts[pending] : ownKey(pending); }
        const shared = !!sharedKey(pending);
        tabs.querySelector('#om-engine-key-label').textContent = shared ? `Tu propia clave de ${E.long} (opcional)` : `Clave de API de ${E.long}`;
        tabs.querySelector('#om-engine-key-hint').textContent = shared
            ? `OtroMundo te ofrece su clave de ${E.long}, con una cuota diaria limitada compartida por todos. Si se agota, puedes seguir con la tuya: pídela gratis en ${E.signupText} y pégala aquí. Se guarda solo en este dispositivo. Si dejas el campo vacío se usa la de OtroMundo.`
            : `Este motor necesita tu propia clave de ${E.long}: pídela gratis en ${E.signupText} y pégala aquí. Se guarda solo en este dispositivo.`;
    }

    function buildTabs() {
        const body = document.querySelector('#side-panel-profiles .side-drawer-body');
        if (!body || document.getElementById('om-engine-tabs')) return;
        tabs = document.createElement('div');
        tabs.id = 'om-engine-tabs';
        tabs.style.cssText = 'display:flex;flex-direction:column;gap:8px;flex-shrink:0';
        // La explicación de cada motor va en el acordeón 'Saber más'; la atribución (créditos) se ve siempre
        const alts = ALT_IDS.map(id => id);
        const infos = alts.map(id => `<div id="om-engine-info-${id}" style="display:${id === pending ? 'block' : 'none'}">${ENGINES[id].info}</div>`).join('');
        const credits = alts.map(id => `<div id="om-engine-credit-${id}" style="font-size:.7rem;color:#8aa;line-height:1.35;display:none">${ENGINES[id].credit}</div>`).join('');
        if (!document.getElementById('om-more-style')) {
            const st = document.createElement('style');
            st.id = 'om-more-style';
            st.textContent = '.om-prof-note{display:none!important}.om-more-open .om-prof-note{display:block!important}'
                + '#om-more-btn svg{transition:transform .2s}.om-more-open #om-more-btn svg{transform:rotate(180deg)}';
            document.head.appendChild(st);
        }
        tabs.innerHTML = `
            <div style="font-size:.74rem;color:#9aa;font-weight:bold;letter-spacing:.04em">MOTOR DE RUTAS</div>
            <div style="display:flex;gap:6px">${Object.keys(ENGINES).map(id => `<button type="button" data-eng="${id}">${ENGINES[id].label}</button>`).join('')}</div>
            ${credits}
            <div id="om-more" style="display:none">
                <button id="om-more-btn" type="button" aria-expanded="false" style="display:flex;align-items:center;gap:6px;background:none;border:none;color:#00e5ff;font:inherit;font-size:.76rem;font-weight:bold;padding:2px 0;cursor:pointer">
                    <span>Saber más</span>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </button>
                <div id="om-more-body" style="display:none;font-size:.74rem;color:#bbb;line-height:1.4;margin-top:4px">${infos}</div>
            </div>
            <div id="om-engine-key-box" style="display:none">
                <label id="om-engine-key-label" style="font-size:.74rem;color:#ddd;display:block;margin-bottom:4px">Clave de API</label>
                <input id="om-engine-key" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Pega aquí tu clave"
                    style="width:100%;box-sizing:border-box;background:rgba(18,18,20,.85);color:#fff;border:1px solid rgba(0,229,255,.4);padding:8px;border-radius:8px;font-size:.8rem;outline:none">
                <div id="om-engine-key-hint" style="font-size:.7rem;color:#8aa;margin-top:4px"></div>
            </div>
            <div style="height:1px;background:rgba(255,255,255,.1);margin:2px 0"></div>`;
        body.insertBefore(tabs, body.firstChild);
        // Una lista de perfiles por motor alternativo, justo después de las pestañas (la de BRouter es el '.map-options-list' original)
        ALT_IDS.slice().reverse().forEach(id => buildProfileList(id));
        tabs.querySelectorAll('[data-eng]').forEach(b => b.addEventListener('click', () => choose(b.dataset.eng)));
        // Acordeón 'Saber más': abre/cierra la explicación del motor y las notas de equivalencia bajo cada perfil
        const setMore = (open) => {
            body.classList.toggle('om-more-open', open);
            tabs.querySelector('#om-more-body').style.display = open ? 'block' : 'none';
            tabs.querySelector('#om-more-btn').setAttribute('aria-expanded', String(open));
            lsSet(LS_MORE, open ? '1' : '0');
        };
        tabs.querySelector('#om-more-btn').addEventListener('click', () => setMore(!body.classList.contains('om-more-open')));
        setMore(lsGet(LS_MORE) === '1');
        const inp = tabs.querySelector('#om-engine-key');
        inp.addEventListener('input', () => { if (inp.dataset.eng) drafts[inp.dataset.eng] = inp.value; });
        refreshTabs();
    }

    // Lista de perfiles propios de un motor, con el mismo aspecto (clases) que la de BRouter. Los radios usan el mismo 'name'
    // ('brouter-profile') para que el botón ✓ y la sincronización del planificador funcionen sin cambios.
    function buildProfileList(id) {
        const P = window.OTROMUNDO_PROFILES;
        const groups = P && P.engineGroups && P.engineGroups[id];
        if (!groups || document.getElementById('om-profiles-' + id)) return;
        const box = document.createElement('div');
        box.id = 'om-profiles-' + id;
        box.style.cssText = 'display:none;flex-direction:column;gap:8px';
        groups.forEach(g => {
            const title = document.createElement('div');
            title.style.cssText = 'font-size:.72rem;color:#9aa;font-weight:bold;letter-spacing:.04em;margin-top:4px';
            title.textContent = g.label.toUpperCase();
            box.appendChild(title);
            g.options.forEach(o => {
                const row = document.createElement('div');
                row.className = 'profile-group profile-card-row';
                row.innerHTML = `<div class="profile-row-header"><label class="profile-main-label">
                    <input type="radio" name="brouter-profile" value="${o.value}" class="profile-radio-hidden">
                    <span style="display:flex;flex-direction:column;gap:2px;flex:1"><span>${o.label}</span>${o.note ? `<small class="om-prof-note" style="font-weight:normal;color:#8aa;font-size:.7rem">${o.note}</small>` : ''}</span>
                    <span class="profile-check-icon">✓</span></label></div>`;
                box.appendChild(row);
            });
        });
        tabs.insertAdjacentElement('afterend', box);
    }

    // Elige la pestaña 'e' y deja marcado el perfil equivalente al actual (así el ✓ nunca aplica un perfil de otro motor)
    function choose(e) {
        pending = normEngine(e);
        refreshTabs();
        const P = planner();
        if (!P) return;
        const v = pending === engine ? P.profile : convertProfile(P.profile, pending);
        const radio = document.querySelector(`input[name="brouter-profile"][value="${v}"]`);
        if (radio) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
    }

    // Se aplica con el botón ✓ (fase de captura: antes que el manejador del planificador, que recalcula)
    document.addEventListener('click', (e) => {
        const t = e.target;
        if (!t || !t.closest) return;
        if (t.closest('#btn-validate-profiles-drawer')) {
            if (pending !== 'brouter') {
                const inp = document.getElementById('om-engine-key');
                if (inp && inp.dataset.eng === pending) setOwnKey(inp.value, pending);
                if (!getKey(pending)) {
                    e.stopImmediatePropagation(); e.preventDefault();
                    toast(`Introduce tu clave de ${ENGINES[pending].long} para usar este motor`);
                    return;
                }
            }
            setEngine(pending);
        } else if (t.closest('#btn-close-profiles-drawer') || t.closest('#planner-btn-profiles')) {
            pending = engine; refreshTabs(); // cancelar o reabrir: la pestaña vuelve al motor activo
        }
    }, true);

    // Otro motor que ofrecer en los avisos: desde BRouter, el alternativo que ya tenga clave (ORS por defecto); desde uno alternativo, BRouter
    const otherEngine = (cur) => cur !== 'brouter' ? 'brouter' : (ALT_IDS.find(id => !!getKey(id)) || 'ors');

    // ---------------- Aviso de servidor lento ----------------
    let notice = null;
    function ensureNotice() {
        if (notice) return notice;
        notice = document.createElement('div');
        notice.id = 'router-slow-notice';
        notice.style.cssText = 'position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 70px);z-index:9000;display:none;'
            + 'background:rgba(18,18,20,.94);border:1.5px solid #ffb74d;border-radius:12px;padding:10px 12px;color:#fff;font:12px/1.4 sans-serif;'
            + 'box-shadow:0 6px 18px rgba(0,0,0,.5);max-width:520px;margin:0 auto';
        notice.innerHTML = '<div id="router-slow-text"></div><div style="display:flex;gap:8px;margin-top:8px;justify-content:flex-end">'
            + '<button id="router-slow-switch" type="button" style="background:rgba(0,229,255,.15);border:1px solid #00e5ff;color:#00e5ff;border-radius:8px;padding:6px 10px;font-weight:bold;font-size:12px;cursor:pointer"></button>'
            + '<button id="router-slow-close" type="button" style="background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.25);color:#ddd;border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer">Cerrar</button></div>';
        document.body.appendChild(notice);
        notice.querySelector('#router-slow-close').addEventListener('click', hideNotice);
        notice.querySelector('#router-slow-switch').addEventListener('click', () => {
            hideNotice();
            const other = otherEngine(engine);
            document.getElementById('planner-btn-profiles')?.click(); // abre el panel (el planificador marca su perfil actual)
            setTimeout(() => choose(other), 0); // y se preselecciona la pestaña del otro motor
        });
        return notice;
    }
    function showNotice(kind, eng) {
        const n = ensureNotice();
        const name = (ENGINES[eng] || ENGINES.brouter).long;
        n.querySelector('#router-slow-text').textContent = kind === 'timeout'
            ? `El servidor de rutas (${name}) no respondió a tiempo. No es un fallo de la app. Se conserva la ruta anterior; puedes reintentarlo o cambiar de motor.`
            : `El servidor de rutas (${name}) está respondiendo despacio. No es un fallo de la app: la ruta aparecerá en cuanto conteste.`;
        const oid = otherEngine(eng || engine);
        n.querySelector('#router-slow-switch').textContent = 'Probar con ' + (oid === 'brouter' ? 'BRouter' : ENGINES[oid].long);
        n.style.display = 'block';
    }
    function hideNotice() { if (notice) notice.style.display = 'none'; }

    // Aviso de cuota agotada: permite pegar la clave propia al momento (se usa antes que la compartida)
    let qNotice = null, qEngine = 'ors';
    function showQuota(d) {
        qEngine = (d && ENGINES[d.engine] && d.engine !== 'brouter') ? d.engine : 'ors';
        const E = ENGINES[qEngine];
        if (!qNotice) {
            qNotice = document.createElement('div');
            qNotice.id = 'router-quota-notice';
            qNotice.style.cssText = 'position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 70px);z-index:9001;display:none;'
                + 'background:rgba(18,18,20,.95);border:1.5px solid #ff7043;border-radius:12px;padding:10px 12px;color:#fff;font:12px/1.4 sans-serif;'
                + 'box-shadow:0 6px 18px rgba(0,0,0,.5);max-width:520px;margin:0 auto';
            qNotice.innerHTML = '<div id="router-quota-text"></div>'
                + '<input id="router-quota-key" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" '
                + 'style="width:100%;box-sizing:border-box;margin-top:8px;background:rgba(0,0,0,.4);color:#fff;border:1px solid rgba(0,229,255,.4);padding:8px;border-radius:8px;font-size:12px;outline:none">'
                + '<div style="display:flex;gap:8px;margin-top:8px;justify-content:flex-end;flex-wrap:wrap">'
                + '<a id="router-quota-link" href="#" target="_blank" rel="noopener" style="color:#8aa;font-size:12px;align-self:center;margin-right:auto">Pedir clave gratis</a>'
                + '<button id="router-quota-brouter" type="button" style="background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.25);color:#ddd;border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer">Usar BRouter</button>'
                + '<button id="router-quota-save" type="button" style="background:rgba(0,229,255,.15);border:1px solid #00e5ff;color:#00e5ff;border-radius:8px;padding:6px 10px;font-weight:bold;font-size:12px;cursor:pointer">Usar mi clave</button>'
                + '<button id="router-quota-close" type="button" style="background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.25);color:#ddd;border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer">Cerrar</button></div>';
            document.body.appendChild(qNotice);
            const hideQ = () => { qNotice.style.display = 'none'; };
            qNotice.querySelector('#router-quota-close').addEventListener('click', hideQ);
            qNotice.querySelector('#router-quota-save').addEventListener('click', () => {
                const v = qNotice.querySelector('#router-quota-key').value.trim();
                if (!v) { toast(`Pega primero tu clave de ${ENGINES[qEngine].long}`); return; }
                setOwnKey(v, qEngine);
                drafts[qEngine] = v;
                const inp = document.getElementById('om-engine-key'); if (inp && inp.dataset.eng === qEngine) inp.value = v;
                hideQ();
                toast('Clave guardada. Vuelve a calcular la ruta (por ejemplo, mueve un punto).');
            });
            qNotice.querySelector('#router-quota-brouter').addEventListener('click', () => {
                hideQ();
                document.getElementById('planner-btn-profiles')?.click();
                setTimeout(() => choose('brouter'), 0);
            });
        }
        qNotice.querySelector('#router-quota-key').placeholder = `Pega aquí tu clave de ${E.long}`;
        qNotice.querySelector('#router-quota-key').value = '';
        qNotice.querySelector('#router-quota-link').href = E.signup;
        qNotice.querySelector('#router-quota-text').textContent = d && d.own
            ? `Se agotó la cuota de tu clave de ${E.long}. Puedes esperar a que se renueve, usar otra clave o cambiar a BRouter.`
            : `Se agotó la cuota diaria de ${E.long} que ofrece OtroMundo. Puedes seguir con tu propia clave gratuita (te cuesta un minuto) o cambiar a BRouter.`;
        hideNotice();
        qNotice.style.display = 'block';
    }

    function init() {
        const P = planner();
        document.body.dataset.routingEngine = engine;
        if (engine !== 'brouter') convertAllProfiles(); // arranque con un motor alternativo guardado: el perfil por defecto pasa a ser suyo
        buildTabs();
        if (P && typeof P.on === 'function') {
            P.on('router:slow', (d) => showNotice('slow', d && d.engine));
            P.on('router:timeout', (d) => showNotice('timeout', d && d.engine));
            P.on('router:ok', hideNotice);
            P.on('router:quota', showQuota);
            P.on('variant:changed', refreshAltCard);
            P.updateDefaultProfileStatus();
        }
    }

    window.RoutingEngine = {
        isORS: () => engine === 'ors',
        isAlternative: () => engine !== 'brouter',
        getEngine: () => engine,
        engineLabel: (e = engine) => (ENGINES[e] || ENGINES.brouter).label,
        engineTag: (e = engine) => (ENGINES[e] || {}).tag || '',
        setEngine,
        hasKey: (e = engine) => !!getKey(e),
        setOwnKey,
        fetchAsBRouterJson,
        mapProfile,
        convertProfile,
        consumeEngineChanged() { const c = engineChanged; engineChanged = false; return c; },
        _convert: convert,
        _convertGH: convertGH
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
