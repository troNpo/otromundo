// ==========================================
// NOMINATIM-POI-SEARCH.JS - Búsqueda de POIs de OpenStreetMap mediante Nominatim
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Busca POIs en la vista actual del mapa consultando Nominatim (API pública de OSM)
// por valor de etiqueta OSM ("peak", "spring", "drinking_water", "alpine_hut", "viewpoint",
// "castle", "ruins", "monument", "wayside_cross"...) o por genérico toponímico filtrado
// ("Cerro|Alto|Loma|Cabezo", "Collado|Collada|Puerto|Coll"), acotado al rectángulo visible
// mediante viewbox=...&bounded=1.
//   - Funciona sobre cualquier mapa base (vectorial o ráster: IGN, Esri, OpenTopoMap, OtroMundo).
//   - Conserva y acumula resultados sin duplicados al mover el mapa y pulsar "Actualizar vista".
//   - Ordena por distancia al centro del mapa (o por km de ruta si se filtra por cercanía a la ruta).
//   - Permite guardar y deshacer el guardado ("+" / "✓") desde la lista o el popup.
//
// CÓMO CONSULTA (robustez y uso respetuoso de la API pública, política de Nominatim: máx. 1 petición/s):
//   - Cola SECUENCIAL: una petición por término separadas ≥ GAP_MS. Los resultados se muestran a medida
//     que llegan (el primero en < 1 s). Un error en un término NO pierde los demás.
//   - Timeout por petición (REQUEST_TIMEOUT_MS). Un 429/403 activa un ENFRIAMIENTO (RATE_COOLDOWN_MS) con
//     cuenta atrás en los botones; entre dos búsquedas hay al menos MIN_INTERVAL_MS.
//   - Caché en memoria con caducidad (CACHE_TTL_MS) y clave con el viewbox redondeado.
//   - La petición envía siempre el origen como Referer (referrerPolicy:'origin'): Nominatim identifica la
//     aplicación por ahí (los navegadores no permiten poner User-Agent).
//
// LÍMITES DE LA VISTA (guardas antes de buscar, ver viewInfo()):
//   - Con el mapa INCLINADO (pitch > MAX_PITCH_DEG) NO se busca: el rectángulo visible llegaría hasta el
//     horizonte. El botón "Enderezar mapa" lo pone a 0°.
//   - Área de la vista: verde ≤ AREA_GREEN_KM2 (óptima), ámbar ≤ AREA_AMBER_KM2 (puede faltar algo),
//     rojo > AREA_AMBER_KM2 (no se busca: acerca el mapa). Nominatim devuelve como máximo LIMIT (40)
//     resultados por término y, si se alcanza, se avisa.
//
// Cómo se integra (sin editar poi-manager.js):
//   - Envuelve PoiManager.renderPoisListDrawer para insertar su tarjeta bajo la de creación rápida.
//   - Envuelve RoutePlanner.addPoint para que pulsar un resultado NO añada un punto de ruta.
//   - Alias de compatibilidad: window.OverpassPoiSearch (el módulo Overpass ya no existe).
//
// Dónde tocar cosas:
//   - Categorías: constante NOMINATIM_CATALOG (sección A). Campos por categoría:
//       short = nombre corto del grupo (pestaña, a nivel de grupo), v = término(s) separados por '|' (valor del tag o nombre genérico), l = nombre, i = icono,
//       filter = filtro posterior del cliente ("saddle" | "hill_name"),
//       layer = parámetro 'layer' de Nominatim para búsquedas por NOMBRE (reduce ruido de calles/bares),
//       w = true si ese tipo de objeto suele NO tener nombre en OSM (Nominatim solo indexa lo que lo tiene).
//   - Límites y tiempos: constantes de la sección B.
//   - Preferencias: localStorage 'otromundo_nominatim_poi_prefs' (categorías y distancia a la ruta).
//     Sin selección por defecto: la primera vez no hay nada marcado y se recuerda la última elección.
//   - Interfaz: una sola hoja inferior (#nominatim-sheet) con barra de agarre arrastrable (sección J.2): vista «results»
//     (lista) y vista «cats» (categorías en pestañas por grupo). Estilos en sheetCss().
//
// Seguridad: ningún texto externo se inserta con innerHTML (siempre textContent). Los textos que vienen de
// OSM pasan por cleanText(): sin < > ni caracteres de control (válidos solo en XML 1.0 los tabuladores y saltos),
// con longitud máxima; así tampoco rompen PoiManager (que usa innerHTML) ni el GPX/KML (CDATA).
// De extratags solo se conservan claves de una lista blanca. Los identificadores y coordenadas se validan.
// ------------------------------------------------------------------

// ------------------------------------------------------------------
// SECCIÓN A: Catálogo de categorías (auditado en regiones de España)
// ------------------------------------------------------------------
const NOMINATIM_CATALOG = [
    {
        id: "relieve", short: "Paisaje", label: "Relieve y paisaje", color: "#00e676", items: [
            { id: "peak", v: "peak", l: "Cima / Pico", i: "natural/peak.svg" },
            { id: "hill_ridge", v: "Cerro|Alto|Loma|Cabezo", filter: "hill_name", l: "Cerros / Lomas / Altos (por nombre)", i: "natural/peak.svg" },
            { id: "saddle", v: "Collado|Collada|Puerto|Coll", filter: "saddle", l: "Collado / Puerto (por nombre)", i: "natural/saddle.svg" },
            { id: "viewpoint", v: "viewpoint|Mirador", filter: "viewpoint_name", l: "Mirador", i: "tourism/viewpoint.svg" },
            { id: "cave", v: "cave_entrance", l: "Cueva / Sima / Eremitorio", i: "natural/cave.svg" },
            { id: "rock", v: "rock", l: "Risco / Peña con nombre", i: "historic/stone.svg" },
            { id: "cliff", v: "cliff", l: "Escarpe / Cornisa con nombre", i: "natural/natural.svg" },
            { id: "volcano", v: "volcano", l: "Volcán", i: "natural/volcano.svg" },
            { id: "lighthouse", v: "lighthouse", l: "Faro", i: "man_made/lighthouse.svg" }
        ]
    },
    {
        id: "agua", short: "Agua", label: "Agua", color: "#00b0ff", items: [
            { id: "drinking_water", v: "drinking_water", w: true, l: "Agua potable", i: "amenity/drinking_water.svg" },
            { id: "spring", v: "spring|Fuente", filter: "spring_name", w: true, l: "Manantial / Fuente natural", i: "natural/spring.svg" },
            { id: "waterfall", v: "waterfall", l: "Cascada", i: "natural/waterfall.svg" },
            { id: "fountain", v: "fountain", l: "Fuente (ornamental)", i: "amenity/fountain.svg" }
        ]
    },
    {
        id: "refugio", short: "Refugios", label: "Refugios, acampada y descanso", color: "#00e5ff", items: [
            { id: "alpine_hut", v: "alpine_hut", l: "Refugio de montaña", i: "tourism/alpinehut.svg" },
            { id: "wilderness_hut", v: "wilderness_hut|Refugio|Chozo", filter: "hut_name", l: "Refugio libre / Vivac / Chozo", i: "tourism/wilderness_hut.svg" },
            { id: "shelter", v: "shelter", w: true, l: "Refugio para mal tiempo", i: "amenity/shelter.svg" },
            { id: "camp_caravan", v: "camp_site|caravan_site", l: "Camping / Caravanas", i: "tourism/camping.svg" },
            { id: "picnic_site", v: "picnic_site", w: true, l: "Merendero", i: "tourism/picnic.svg" },
            { id: "rest_area", v: "rest_area", w: true, l: "Área de descanso", i: "amenity/bench.svg" }
        ]
    },
    {
        id: "patrimonio", short: "Patrimonio", label: "Patrimonio e historia", color: "#d4a373", items: [
            { id: "castle", v: "castle|Castillo|Alcázar", filter: "castle_name", l: "Castillo / Alcázar / Palacio", i: "historic/castle.svg" },
            { id: "hermitage", v: "Ermita|Santuario|Monasterio", filter: "hermitage_name", l: "Ermita / Santuario / Monasterio", i: "historic/shrine.svg" },
            { id: "watchtower", v: "Atalaya|Torre", filter: "tower_name", l: "Torre vigía / Atalaya", i: "man_made/tower_defensive.svg" },
            { id: "archaeological_site", v: "archaeological_site", l: "Yacimiento arqueológico", i: "historic/archaeological_site.svg" },
            { id: "ruins", v: "ruins", l: "Ruinas", i: "historic/archaeological_site.svg" },
            { id: "monument_memorial", v: "monument|memorial", l: "Monumento / Memorial / Estatua", i: "historic/monument.svg" },
            { id: "wayside_cross", v: "wayside_cross", l: "Crucero / Hornacina de camino", i: "man_made/cross.svg" },
            { id: "aqueduct", v: "aqueduct", l: "Acueducto", i: "historic/stone.svg" }
        ]
    },
    {
        id: "emergencias", short: "Emergencias", label: "Emergencias y salud", color: "#ff5252", items: [
            { id: "hospital", v: "hospital", l: "Hospital", i: "amenity/hospital.svg" },
            { id: "clinic_doctors", v: "clinic|doctors", l: "Centro de salud / Médico", i: "amenity/hospital.svg" },
            { id: "pharmacy", v: "pharmacy", l: "Farmacia", i: "amenity/pharmacy.svg" },
            { id: "police", v: "police", l: "Policía / Guardia Civil", i: "amenity/police.svg" },
            { id: "fire_station", v: "fire_station", l: "Bomberos", i: "amenity/firestation.svg" },
            { id: "defibrillator", v: "defibrillator", w: true, l: "Desfibrilador (DEA)", i: "amenity/hospital.svg" }
        ]
    }
];


// Claves de extratags que se conservan (lista blanca: el resto de datos de OSM se descarta)
const NOMINATIM_TAG_WHITELIST = ["ele", "drinking_water", "capacity", "opening_hours", "operator", "description", "access", "seasonal", "fee"];

const NominatimPoiSearch = {
    // ------------------------------------------------------------------
    // SECCIÓN B: Estado y constantes
    // ------------------------------------------------------------------
    endpoint: "https://nominatim.openstreetmap.org/search",
    prefsKey: "otromundo_nominatim_poi_prefs",
    sourceId: "nominatim-preview-src",
    layerHalo: "nominatim-preview-halo",
    layerDot: "nominatim-preview-dot",
    layerSel: "nominatim-preview-sel",

    // -- Uso respetuoso de la API --
    GAP_MS: 1100,               // separación mínima entre peticiones (política: ≤ 1/s)
    REQUEST_TIMEOUT_MS: 15000,  // corte por petición (incluye leer la respuesta)
    LIMIT: 40,                  // máximo que admite Nominatim por petición
    MAX_TERMS: 10,              // términos por búsqueda (≈ 11-13 s en cola)
    MIN_INTERVAL_MS: 3000,      // mínimo entre dos búsquedas
    RATE_COOLDOWN_MS: 60000,    // enfriamiento tras un 429/403 (si el servidor da Retry-After se respeta, 30-300 s)
    CACHE_TTL_MS: 10 * 60 * 1000,
    CACHE_MAX: 150,

    // -- Guardas de la vista --
    MAX_PITCH_DEG: 10,          // por encima no se busca (inclinación)
    AREA_GREEN_KM2: 250,        // óptima
    AREA_AMBER_KM2: 800,        // límite: por encima no se busca

    MAX_RESULTS_SHOWN: 500,

    prefs: { selected: null, routeMaxKm: 0, v: 2 },     // routeMaxKm: 0 = todos; si no, solo a ≤ X km del trazado
    results: [],
    filterItemId: null,         // filtro de categoría de la lista de resultados (null = todas)
    selectedUid: null,
    isSearching: false,
    status: { text: "", kind: "" },
    howToOpen: false,           // mini guía desplegable (vista de categorías)
    view: "results",            // vista de la hoja inferior: "results" | "cats"
    catTab: null,               // pestaña de grupo activa en la vista de categorías
    sheetH: 0,                  // alto de la hoja (px), arrastrable; se recuerda en la sesión
    collapsed: false,

    cardEl: null,
    sheetEl: null,
    _statusEl: null,
    _abort: null,
    _cache: new Map(),
    _popup: null,
    _lastPointerUp: 0,
    _itemsFlat: null,
    _lastRequestAt: 0,          // última petición real a Nominatim (para espaciarlas)
    _lastSearchAt: 0,           // última búsqueda lanzada (para MIN_INTERVAL_MS)
    _cooldownUntil: 0,          // fin del enfriamiento tras un 429/403
    _cooldownTimer: null,

    // ------------------------------------------------------------------
    // SECCIÓN C: Inicialización e integración con PoiManager / RoutePlanner / mapa
    // ------------------------------------------------------------------
    init() {
        this.injectSheetStyles();
        this.loadPrefs();
        this.checkEnvironment();
        this.hookPoiManager();
        this.hookPlannerAddPoint();
        this.setupMap();
    },

    // Avisos de configuración que afectan a la identificación ante Nominatim
    checkEnvironment() {
        if (location.protocol === "file:") {
            console.warn("[NominatimPOI] Abierto desde file://: sin origen web Nominatim no puede identificar la app y puede bloquearla.");
        }
    },

    injectSheetStyles() {
        if (document.getElementById("nominatim-mobile-ui-style")) return;
        const st = document.createElement("style");
        st.id = "nominatim-mobile-ui-style";
        st.textContent = `
            /* Oculta los botones flotantes laterales mientras el panel inferior de resultados está abierto */
            body.nominatim-sheet-open #planner-zoom-controls,
            body.nominatim-sheet-open .planner-vertical-controls,
            body.nominatim-sheet-open #planner-btn-touch-lock,
            body.nominatim-sheet-open #btn-recenter,
            body.nominatim-sheet-open .recenter-float-btn,
            body.nominatim-sheet-open #map-overlays-container,
            body.nominatim-sheet-open .map-overlays-controls,
            body.nominatim-sheet-open #map-legend-btn,
            body.nominatim-sheet-open #btn-map-legend,
            body.nominatim-sheet-open .maplibregl-ctrl-top-left,
            body.nominatim-sheet-open .maplibregl-ctrl-bottom-left {
                opacity: 0 !important;
                pointer-events: none !important;
                transition: opacity 0.15s ease;
            }
        ` + this.sheetCss();
        document.head.appendChild(st);
    },

    hookPoiManager() {
        const timer = setInterval(() => {
            const PM = window.PoiManager;
            if (!PM || typeof PM.renderPoisListDrawer !== "function") return;
            clearInterval(timer);
            if (PM._nominatimHooked) return;
            PM._nominatimHooked = true;

            const orig = PM.renderPoisListDrawer.bind(PM);
            PM.renderPoisListDrawer = (...args) => {
                const r = orig(...args);
                try { this.mountCard(); } catch (e) { console.error("[NominatimPOI] mountCard", e); }
                return r;
            };
            if (typeof PM.refreshDrawerListIfActive === "function") PM.refreshDrawerListIfActive();
        }, 150);
    },

    hookPlannerAddPoint() {
        const timer = setInterval(() => {
            const planner = window.RoutePlanner;
            if (!planner || typeof planner.addPoint !== "function") return;
            clearInterval(timer);
            if (planner._nominatimAddPointHooked) return;
            planner._nominatimAddPointHooked = true;

            const prev = planner.addPoint.bind(planner);
            planner.addPoint = (lngLat, ...rest) => {
                if (this.isClickOnPreview(lngLat)) return;
                return prev(lngLat, ...rest);
            };
        }, 150);
    },

    setupMap() {
        const timer = setInterval(() => {
            const map = window.map;
            if (!map || typeof map.on !== "function" || typeof maplibregl === "undefined") return;
            clearInterval(timer);

            map.getContainer?.().addEventListener("pointerup", () => { this._lastPointerUp = performance.now(); }, true);

            const ensure = () => {
                try { this.ensureLayers(); this.updateLayer(); } catch (e) { console.error("[NominatimPOI] layers", e); }
            };
            map.on("style.load", ensure);
            if (map.isStyleLoaded?.()) ensure();

            // Los indicadores de área / inclinación se mantienen al día mientras se mueve el mapa
            map.on("moveend", () => this.updateViewBadges());

            map.on("click", this.layerDot, (e) => {
                const f = e.features && e.features[0];
                if (f) this.selectResult(f.properties.uid, { fly: false });
            });
            map.on("mouseenter", this.layerDot, () => { map.getCanvas().style.cursor = "pointer"; });
            map.on("mouseleave", this.layerDot, () => { map.getCanvas().style.cursor = ""; });
        }, 150);
    },

    isClickOnPreview(lngLat) {
        const map = window.map;
        if (!map || !map.getLayer?.(this.layerDot) || !this.results.length) return false;
        if (performance.now() - this._lastPointerUp > 500) return false;
        const ll = Array.isArray(lngLat) ? lngLat : [lngLat.lng, lngLat.lat];
        const p = map.project(ll);
        const hits = map.queryRenderedFeatures([[p.x - 9, p.y - 9], [p.x + 9, p.y + 9]], { layers: [this.layerDot] });
        return hits.length > 0;
    },

    // ------------------------------------------------------------------
    // SECCIÓN D: Preferencias y catálogo
    // ------------------------------------------------------------------
    allItems() {
        if (!this._itemsFlat) {
            this._itemsFlat = [];
            NOMINATIM_CATALOG.forEach(g => g.items.forEach(it => {
                this._itemsFlat.push({ ...it, group: g.id, color: g.color, icon: "pois_otromundo/" + it.i });
            }));
        }
        return this._itemsFlat;
    },

    // Sin selección por defecto: la elige el usuario y se recuerda (localStorage) hasta que la cambie.
    defaultSelection() {
        return [];
    },

    loadPrefs() {
        try {
            const raw = window.localStorage && localStorage.getItem(this.prefsKey);
            if (raw) {
                const p = JSON.parse(raw);
                // Solo se aceptan ids que existan en el catálogo (el almacenamiento local no es de fiar)
                const known = new Set(this.allItems().map(it => it.id));
                if (Array.isArray(p.selected)) {
                    let sel = p.selected.filter(id => known.has(id));
                    // Migración única: la antigua selección por defecto ("esenciales") sin tocar se considera vacía
                    const OLD = ["peak", "viewpoint", "drinking_water", "spring", "alpine_hut", "shelter"];
                    if (p.v !== 2 && sel.length === OLD.length && OLD.every(id => sel.includes(id))) sel = [];
                    this.prefs.selected = sel;
                }
                if ([0, 0.5, 1, 2, 5].includes(p.routeMaxKm)) this.prefs.routeMaxKm = p.routeMaxKm;
            }
        } catch (e) {}
        if (!this.prefs.selected) this.prefs.selected = this.defaultSelection();
    },

    savePrefs() {
        try { window.localStorage && localStorage.setItem(this.prefsKey, JSON.stringify(this.prefs)); } catch (e) {}
    },

    selectedItems() {
        const set = new Set(this.prefs.selected);
        return this.allItems().filter(it => set.has(it.id));
    },

    // Una consulta por término: "camp_site|caravan_site" son 2 consultas
    expandSearchTerms(items = this.selectedItems()) {
        const out = [];
        const seen = new Set();
        items.forEach(it => {
            it.v.split("|").forEach(raw => {
                const term = raw.trim();
                if (term && !seen.has(term)) {
                    seen.add(term);
                    out.push({ term, item: it });
                }
            });
        });
        return out;
    },

    // Estimación del tiempo de una búsqueda en cola (para mostrarlo en el botón)
    estimateSeconds(nTerms) {
        return Math.max(1, Math.ceil(nTerms * (this.GAP_MS / 1000 + 0.4)));
    },

    // ------------------------------------------------------------------
    // SECCIÓN E: Geometría (distancias y proyección sobre ruta)
    // ------------------------------------------------------------------
    haversine(a, b) {
        const R = 6371008.8, rad = Math.PI / 180;
        const dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad;
        const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
    },

    cumulative(coords) {
        const cum = [0];
        for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + this.haversine(coords[i - 1], coords[i]));
        return cum;
    },

    projectOnRoute(pt, coords, cum) {
        const kx = Math.cos(pt[1] * Math.PI / 180) * 111320, ky = 110574;
        let best = Infinity, bestAlong = 0;
        for (let i = 0; i < coords.length - 1; i++) {
            const ax = (coords[i][0] - pt[0]) * kx, ay = (coords[i][1] - pt[1]) * ky;
            const bx = (coords[i + 1][0] - pt[0]) * kx, by = (coords[i + 1][1] - pt[1]) * ky;
            const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
            let t = len2 === 0 ? 0 : -(ax * dx + ay * dy) / len2;
            t = Math.max(0, Math.min(1, t));
            const d = Math.hypot(ax + t * dx, ay + t * dy);
            if (d < best) {
                best = d;
                bestAlong = cum[i] + t * (cum[i + 1] - cum[i]);
            }
        }
        return { along: bestAlong, offset: best };
    },

    getRouteCoords() {
        const c = window.RoutePlanner?.currentRouteData?.coordinates;
        return Array.isArray(c) && c.length >= 2 ? c : null;
    },

    // ------------------------------------------------------------------
    // SECCIÓN F: Guardas de la vista (inclinación y área) y enfriamiento
    // ------------------------------------------------------------------
    // Estado de la vista actual: bounds, área, inclinación y si se puede buscar.
    // level: "ok" (verde) | "warn" (ámbar) | "bad" (rojo, no se busca)
    viewInfo() {
        const map = window.map;
        if (!map) return { ok: false, level: "bad", msg: "Mapa no disponible", text: "Mapa no disponible" };
        const pitch = typeof map.getPitch === "function" ? map.getPitch() : 0;
        if (pitch > this.MAX_PITCH_DEG) {
            return { ok: false, level: "bad", pitched: true, pitch, text: `Mapa inclinado (${Math.round(pitch)}°)`, msg: "Con el mapa inclinado no se puede buscar: endereza la vista (0°)." };
        }
        const b = map.getBounds();
        const bounds = { w: b.getWest(), s: b.getSouth(), e: b.getEast(), n: b.getNorth() };
        const kx = Math.cos(((bounds.n + bounds.s) / 2) * Math.PI / 180) * 111.32, ky = 110.57;
        const km2 = Math.abs(bounds.e - bounds.w) * kx * Math.abs(bounds.n - bounds.s) * ky;
        const area = km2 >= 10 ? Math.round(km2) : km2.toFixed(1).replace(".", ",");
        if (km2 > this.AREA_AMBER_KM2) {
            return { ok: false, level: "bad", bounds, km2, text: `Vista ${area} km² · demasiado grande`, msg: `La vista abarca ${area} km² (máx. ${this.AREA_AMBER_KM2}). Acerca el mapa para buscar.` };
        }
        if (km2 > this.AREA_GREEN_KM2) {
            return { ok: true, level: "warn", bounds, km2, text: `Vista ${area} km² · grande, pueden faltar resultados` };
        }
        return { ok: true, level: "ok", bounds, km2, text: `Vista ${area} km² · óptima` };
    },

    levelColor(level) {
        return level === "bad" ? "#ff6b5e" : level === "warn" ? "#eab308" : "#00e676";
    },

    // Chip de estado del área (rectángulo de color + texto). Se actualiza solo al mover el mapa.
    buildViewBadge() {
        const info = this.viewInfo();
        const c = this.levelColor(info.level);
        return this.h("span", {
            class: "nominatim-view-badge",
            title: `Óptima ≤ ${this.AREA_GREEN_KM2} km² · máximo ${this.AREA_AMBER_KM2} km² · sin inclinación`,
            style: `display:inline-flex; align-items:center; gap:5px; font-size:0.7rem; color:${c}; border:1px dashed ${c}; border-radius:7px; padding:2px 7px; white-space:nowrap;`,
            text: info.text
        });
    },

    updateViewBadges() {
        const info = this.viewInfo();
        const c = this.levelColor(info.level);
        document.querySelectorAll(".nominatim-view-badge").forEach(el => {
            el.textContent = info.text;
            el.style.color = c;
            el.style.borderColor = c;
        });
        document.querySelectorAll(".nominatim-straighten-btn").forEach(el => { el.style.display = info.pitched ? "" : "none"; });
    },

    straightenMap() {
        const map = window.map;
        if (map) map.easeTo({ pitch: 0, duration: 400 });
    },

    // Enfriamiento tras un 429/403: bloquea nuevas búsquedas y muestra la cuenta atrás en los botones
    cooldownLeftMs() {
        return Math.max(0, this._cooldownUntil - Date.now());
    },

    startCooldown(ms) {
        this._cooldownUntil = Date.now() + ms;
        clearInterval(this._cooldownTimer);
        const tick = () => {
            if (this.cooldownLeftMs() <= 0) {
                clearInterval(this._cooldownTimer);
                this._cooldownTimer = null;
                this.setStatus("Ya puedes volver a buscar.", "ok");
            }
            this.updateSearchButtons();
        };
        this._cooldownTimer = setInterval(tick, 1000);
        this.updateSearchButtons();
    },

    // Aplica texto/estado a todos los botones de búsqueda visibles (modal y panel inferior)
    updateSearchButtons() {
        document.querySelectorAll(".nominatim-search-btn").forEach(btn => {
            const cool = this.cooldownLeftMs();
            const mode = btn.getAttribute("data-mode"); // "modal" | "sheet"
            if (this.isSearching) {
                btn.textContent = "Cancelar";
                btn.disabled = false;
                btn.style.background = "#ff3b30"; btn.style.color = "#121214"; btn.style.cursor = "pointer";
            } else if (cool > 0) {
                btn.textContent = `Espera ${Math.ceil(cool / 1000)} s`;
                btn.disabled = true;
                btn.style.background = "#3a3a42"; btn.style.color = "#888"; btn.style.cursor = "not-allowed";
            } else {
                const label = mode === "modal" ? this.modalSearchLabel() : { text: "Actualizar vista", disabled: false };
                btn.textContent = label.text;
                const off = label.disabled;
                btn.disabled = off;
                btn.style.background = off ? "#3a3a42" : "#ffab40"; btn.style.color = off ? "#888" : "#121214"; btn.style.cursor = off ? "not-allowed" : "pointer";
            }
        });
    },

    // Texto y estado del botón principal del modal
    modalSearchLabel() {
        const n = this.expandSearchTerms().length;
        if (!n) return { text: "Elige qué buscar", disabled: true };
        if (n > this.MAX_TERMS) return { text: `Demasiadas (${n}/${this.MAX_TERMS})`, disabled: true };
        return { text: "Buscar en vista actual", disabled: false };
    },

    // ------------------------------------------------------------------
    // SECCIÓN G: Consulta a Nominatim (cola secuencial, timeout, caché, enfriamiento)
    // ------------------------------------------------------------------
    setStatus(text, kind = "") {
        this.status = { text, kind };
        [this._statusEl].forEach(el => {
            if (el && el.isConnected) {
                el.textContent = text;
                el.style.color = this.statusColor(kind);
            }
        });
    },

    statusColor(kind) {
        return kind === "error" ? "#ff6b5e" : kind === "warn" ? "#eab308" : kind === "ok" ? "#00e676" : "#9aa";
    },

    sleep(ms, signal) {
        return new Promise((resolve, reject) => {
            const t = setTimeout(resolve, ms);
            signal?.addEventListener("abort", () => { clearTimeout(t); reject(new DOMException("Cancelado", "AbortError")); }, { once: true });
        });
    },

    // Espera lo necesario para no superar 1 petición por GAP_MS
    async throttle(signal) {
        const wait = this._lastRequestAt + this.GAP_MS - Date.now();
        if (wait > 0) await this.sleep(wait, signal);
        this._lastRequestAt = Date.now();
    },

    cacheGet(key) {
        const e = this._cache.get(key);
        if (!e) return null;
        if (Date.now() - e.t > this.CACHE_TTL_MS) { this._cache.delete(key); return null; }
        return e.data;
    },

    cacheSet(key, data) {
        this._cache.set(key, { t: Date.now(), data });
        while (this._cache.size > this.CACHE_MAX) this._cache.delete(this._cache.keys().next().value);
    },

    // Error con código propio: RATE (429/403), TIMEOUT, HTTP, BAD_DATA
    makeError(code, extra = {}) {
        // 'nominatim: true' distingue nuestros errores de los DOMException (que también tienen una propiedad 'code' numérica)
        return Object.assign(new Error(code), { code, nominatim: true }, extra);
    },

    // Una petición (con caché). Devuelve { data, cached }.
    async fetchTerm(term, item, bounds, signal) {
        // Clave con el viewbox redondeado (~100 m): un pequeño desplazamiento reutiliza la caché
        const vb = `${bounds.w.toFixed(3)},${bounds.n.toFixed(3)},${bounds.e.toFixed(3)},${bounds.s.toFixed(3)}`;
        const cacheKey = `${term}|${item.layer || ""}|${vb}`;
        const hit = this.cacheGet(cacheKey);
        if (hit) return { data: hit, cached: true };

        const build = (useLayer) => {
            const p = new URLSearchParams({
                format: "jsonv2", extratags: "1", q: term, bounded: "1", limit: String(this.LIMIT),
                viewbox: `${bounds.w.toFixed(5)},${bounds.n.toFixed(5)},${bounds.e.toFixed(5)},${bounds.s.toFixed(5)}`
            });
            if (useLayer && item.layer) p.set("layer", item.layer);
            return `${this.endpoint}?${p}`;
        };

        const once = async (url) => {
            await this.throttle(signal);
            const ctrl = new AbortController();
            let timedOut = false;
            const onAbort = () => ctrl.abort();
            signal.addEventListener("abort", onAbort);
            const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, this.REQUEST_TIMEOUT_MS);
            try {
                // referrerPolicy:'origin' garantiza que Nominatim reciba el origen de la app aunque la página tenga otra política
                const resp = await fetch(url, { signal: ctrl.signal, referrerPolicy: "origin" });
                if (resp.status === 429 || resp.status === 403) {
                    const ra = parseInt(resp.headers.get("Retry-After") || "", 10);
                    throw this.makeError("RATE", { retryMs: Number.isFinite(ra) ? Math.min(300000, Math.max(30000, ra * 1000)) : this.RATE_COOLDOWN_MS });
                }
                if (!resp.ok) throw this.makeError("HTTP", { status: resp.status });
                const data = await resp.json();
                if (!Array.isArray(data)) throw this.makeError("BAD_DATA");
                return data;
            } catch (e) {
                if (e && e.nominatim) throw e;                                            // error ya clasificado (RATE, HTTP...)
                if (signal.aborted) throw new DOMException("Cancelado", "AbortError"); // cancelación del usuario
                if (timedOut) throw this.makeError("TIMEOUT");                          // corte por tiempo (no es una cancelación)
                throw this.makeError("NETWORK");
            } finally {
                clearTimeout(timer);
                signal.removeEventListener("abort", onAbort);
            }
        };

        let data;
        try {
            data = await once(build(true));
        } catch (e) {
            // Si el servidor no entiende 'layer' (versión antigua) se reintenta sin él
            if (e.code === "HTTP" && e.status === 400 && item.layer) data = await once(build(false));
            else throw e;
        }
        this.cacheSet(cacheKey, data);
        return { data, cached: false };
    },

    // Botón Buscar / Cancelar / Actualizar vista
    async search() {
        const tClick = performance.now();
        if (this.isSearching) { this._abort?.abort(); return; }

        const map = window.map;
        if (!map) return;

        // Enfriamiento y separación entre búsquedas
        if (this.cooldownLeftMs() > 0) {
            this.setStatus(`Nominatim está limitando las peticiones: espera ${Math.ceil(this.cooldownLeftMs() / 1000)} s.`, "warn");
            return;
        }
        if (Date.now() - this._lastSearchAt < this.MIN_INTERVAL_MS) {
            this.setStatus("Espera unos segundos entre búsquedas.", "warn");
            return;
        }

        // Guardas de la vista: inclinación y área
        const view = this.viewInfo();
        if (!view.ok) { this.setStatus(view.msg, "warn"); this.updateViewBadges(); return; }

        const items = this.selectedItems();
        if (!items.length) { this.openSheet("cats"); this.setStatus("Elige qué buscar.", "warn"); return; }
        const terms = this.expandSearchTerms(items);
        if (terms.length > this.MAX_TERMS) {
            this.setStatus(`Has seleccionado ${terms.length} consultas (máximo ${this.MAX_TERMS} por búsqueda).`, "warn");
            return;
        }

        this._lastSearchAt = Date.now();
        const bounds = view.bounds;
        const prevCount = this.results.length;
        const route = this.getRouteCoords();

        this._abort = new AbortController();
        const signal = this._abort.signal;
        this.isSearching = true;
        this._popup?.remove();
        this.openSheet("results");
        this.setStatus(`Buscando ${terms.length} consulta${terms.length === 1 ? "" : "s"} en Nominatim...`);
        this.refreshUI();

        const failed = [];          // términos que fallaron (se pueden reintentar)
        const saturated = new Set(); // categorías que alcanzaron el máximo de resultados
        let rateLimited = false, truncated = false, newTotal = 0, cancelled = false;
        const timings = [];

        try {
            for (let i = 0; i < terms.length; i++) {
                const { term, item } = terms[i];
                this.setStatus(`Nominatim ${i + 1}/${terms.length}: ${term}...${this.results.length ? ` · ${this.results.length} resultados` : ""}`);
                const t0 = performance.now();
                try {
                    const { data, cached } = await this.fetchTerm(term, item, bounds, signal);
                    if (data.length >= this.LIMIT) saturated.add(item.l);
                    const built = this.buildResults(data.map(place => ({ ...place, item, searchTerm: term })), route, this.results);
                    this.results = built.list;
                    truncated = truncated || built.truncated;
                    newTotal += built.added;
                    timings.push({ término: term, "red (s)": +((performance.now() - t0) / 1000).toFixed(2), devueltos: data.length, caché: cached });
                    // Resultados progresivos: lista y mapa se actualizan en cuanto llega cada término
                    this.updateLayer();
                    this.refreshUI();
                } catch (e) {
                    if (e.name === "AbortError") throw e;
                    timings.push({ término: term, "red (s)": +((performance.now() - t0) / 1000).toFixed(2), error: e.code || e.message });
                    if (e.code === "RATE") {
                        // Nominatim nos frena: se paran las peticiones y se activa el enfriamiento
                        rateLimited = true;
                        failed.push(...terms.slice(i).map(x => x.term));
                        this.startCooldown(e.retryMs || this.RATE_COOLDOWN_MS);
                        break;
                    }
                    failed.push(term); // un fallo puntual no pierde el resto
                }
            }
        } catch (e) {
            if (e.name === "AbortError") cancelled = true;
            else console.error("[NominatimPOI] búsqueda", e);
        } finally {
            this.isSearching = false;
            this._abort = null;
        }

        const totalS = ((performance.now() - tClick) / 1000).toFixed(1).replace(".", ",");
        const total = this.results.length;
        console.log(`[NominatimPOI] +${newTotal} nuevos (${total} totales) en ${totalS} s · ${Math.round(view.km2)} km²`);
        console.table(timings);

        const notes = [];
        if (rateLimited) notes.push(`Nominatim limitó las peticiones: espera ${Math.ceil(this.cooldownLeftMs() / 1000)} s`);
        else if (failed.length) notes.push(`fallaron ${failed.length} consulta${failed.length === 1 ? "" : "s"} (${failed.slice(0, 3).join(", ")}${failed.length > 3 ? "..." : ""}): reintenta`);
        if (saturated.size) notes.push(`máximo de ${this.LIMIT} alcanzado en ${[...saturated].slice(0, 3).join(", ")}${saturated.size > 3 ? "..." : ""}: acerca el mapa`);
        if (truncated) notes.push(`mostrando los ${this.MAX_RESULTS_SHOWN} más cercanos`);

        let head, kind;
        if (cancelled) { head = total ? `Búsqueda cancelada · ${total} resultados` : "Búsqueda cancelada."; kind = "warn"; }
        else if (total && prevCount > 0) { head = `+${newTotal} nuevo${newTotal === 1 ? "" : "s"} · ${total} en total · ${totalS} s`; kind = "ok"; }
        else if (total) { head = `${total} resultado${total === 1 ? "" : "s"} · ${totalS} s`; kind = "ok"; }
        else if (failed.length) { head = "No se pudo consultar Nominatim."; kind = "error"; }
        else { head = "Sin resultados en la vista actual del mapa."; kind = "warn"; }
        this.setStatus(head + (notes.length ? " · " + notes.join(" · ") : ""), notes.length && kind === "ok" ? "warn" : kind);

        this.updateLayer();
        this.refreshUI();
    },

    // Convierte lugares de Nominatim en resultados validados. Conserva los anteriores (acumula) sin duplicados.
    // Devuelve { list, added, truncated }
    buildResults(flatResults, route, existingResults = []) {
        const cum = route ? this.cumulative(route) : null;
        const center = window.map?.getCenter();
        const byUid = new Map();

        for (const prev of existingResults) byUid.set(prev.uid, { ...prev });
        const before = byUid.size;

        for (const place of flatResults) {
            // Identificador: solo valores con el formato esperado (se usa en enlaces y como clave)
            const type = String(place.osm_type || "");
            const uid = /^(node|way|relation)$/.test(type) && /^\d+$/.test(String(place.osm_id))
                ? `${type}/${place.osm_id}`
                : (/^\d+$/.test(String(place.place_id)) ? `nom:${place.place_id}` : null);
            if (!uid || byUid.has(uid)) continue;

            const lat = parseFloat(place.lat);
            const lon = parseFloat(place.lon);
            if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;

            // Filtros posteriores de las búsquedas por nombre
            if (place.item.filter === "saddle") {
                const isSaddle = place.type === "saddle"
                    || place.type === "mountain_pass"
                    || place.category === "mountain_pass"
                    || place.extratags?.mountain_pass === "yes";
                if (!isSaddle) continue;
            }
            if (place.item.filter === "hill_name") {
                const excludedNatural = new Set(["water", "wetland", "wood", "forest", "grassland", "scrub", "bay", "beach", "coastline", "sea"]);
                const ok = (place.category === "natural" && !excludedNatural.has(place.type))
                    || (place.category === "place" && place.type === "locality");
                if (!ok) continue;
            }
            if (place.item.filter === "viewpoint_name") {
                const ok = (place.category === "tourism" && ["viewpoint", "attraction"].includes(place.type))
                    || (place.category === "natural" && ["peak", "cliff", "rock"].includes(place.type))
                    || place.category === "historic";
                if (!ok) continue;
            }
            if (place.item.filter === "spring_name") {
                const ok = (place.category === "natural" && place.type === "spring")
                    || (place.category === "amenity" && ["drinking_water", "fountain"].includes(place.type))
                    || (place.category === "man_made" && ["water_well", "water_tap"].includes(place.type))
                    || (place.category === "tourism" && place.type === "attraction");
                if (!ok) continue;
            }
            if (place.item.filter === "hut_name") {
                const ok = (place.category === "tourism" && ["wilderness_hut", "alpine_hut"].includes(place.type))
                    || (place.category === "amenity" && place.type === "shelter")
                    || (place.category === "building" && ["hut", "cabin", "yes", "ruins"].includes(place.type))
                    || (place.category === "place" && place.type === "locality");
                if (!ok) continue;
            }
            if (place.item.filter === "castle_name") {
                const ok = place.category === "historic"
                    || (place.category === "tourism" && ["attraction", "museum", "viewpoint"].includes(place.type))
                    || (place.category === "building" && ["castle", "fortress"].includes(place.type));
                if (!ok) continue;
            }
            if (place.item.filter === "hermitage_name") {
                const ok = (place.category === "amenity" && place.type === "place_of_worship")
                    || place.category === "historic"
                    || (place.category === "tourism" && ["attraction", "museum", "viewpoint"].includes(place.type))
                    || (place.category === "building" && ["chapel", "church", "monastery"].includes(place.type));
                if (!ok) continue;
            }
            if (place.item.filter === "tower_name") {
                const ok = place.category === "historic"
                    || (place.category === "man_made" && place.type === "tower")
                    || (place.category === "tourism" && ["attraction", "viewpoint", "museum"].includes(place.type));
                if (!ok) continue;
            }

            // Solo claves de la lista blanca, y solo valores de texto (tope de longitud)
            const tags = {};
            const ex = place.extratags && typeof place.extratags === "object" ? place.extratags : {};
            NOMINATIM_TAG_WHITELIST.forEach(k => { if (typeof ex[k] === "string") tags[k] = this.cleanText(ex[k], 240); });
            if (tags.access === "private" || tags.access === "no") continue;

            const parts = String(place.display_name || "").split(",");
            const name = this.cleanText(place.name || parts[0] || "", 120);
            const subtitle = this.cleanText(parts.slice(1, 3).join(", "), 120);

            byUid.set(uid, {
                uid,
                coords: [lon, lat],
                item: place.item,
                searchTerm: place.searchTerm,
                tags,
                name,
                subtitle
            });
        }
        const added = byUid.size - before;

        // Recalcular distancias sobre la ruta activa y respecto al centro de la vista actual
        const out = [];
        for (const r of byUid.values()) {
            delete r.along; delete r.offset; delete r.dist;
            if (cum) {
                const pr = this.projectOnRoute(r.coords, route, cum);
                r.along = pr.along;
                r.offset = pr.offset;
            }
            if (center) r.dist = this.haversine([center.lng, center.lat], r.coords);
            out.push(r);
        }

        // Con filtro de cercanía a la ruta se ordena por km de ruta; si no, por distancia al centro
        const byRoute = Boolean(cum) && this.prefs.routeMaxKm > 0;
        out.sort((a, b) => byRoute ? a.along - b.along : (a.dist || 0) - (b.dist || 0));
        return { list: out.slice(0, this.MAX_RESULTS_SHOWN), added, truncated: out.length > this.MAX_RESULTS_SHOWN };
    },

    // Quita < y >, caracteres de control y espacios sobrantes, y recorta (evita HTML inyectado y XML inválido)
    cleanText(s, max = 200) {
        return String(s || "")
            .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
            .replace(/[<>]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, max);
    },

    clearResults() {
        this._abort?.abort();
        this.results = [];
        this.filterItemId = null;
        this.selectedUid = null;
        this._popup?.remove();
        this.setStatus("");
        this.updateLayer();
        this.closeSheet();
        this.refreshUI();
    },

    // Resultados visibles: aplica el filtro de categoría y el de distancia a la ruta (los resultados siguen acumulados)
    visibleResults() {
        const maxOffset = this.getRouteCoords() && this.prefs.routeMaxKm > 0 ? this.prefs.routeMaxKm * 1000 : 0;
        return this.results.filter(r =>
            (!this.filterItemId || r.item.id === this.filterItemId) &&
            (!maxOffset || (r.offset !== undefined && r.offset <= maxOffset))
        );
    },

    // ------------------------------------------------------------------
    // SECCIÓN H: Capa temporal del mapa ('nominatim-preview')
    // ------------------------------------------------------------------
    ensureLayers() {
        const map = window.map;
        if (!map || !map.getStyle?.()) return;
        if (!map.getSource(this.sourceId)) {
            map.addSource(this.sourceId, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        }
        if (!map.getLayer(this.layerHalo)) {
            map.addLayer({
                id: this.layerHalo, type: "circle", source: this.sourceId,
                paint: { "circle-radius": 13, "circle-color": ["get", "color"], "circle-opacity": 0.25 }
            });
        }
        if (!map.getLayer(this.layerDot)) {
            map.addLayer({
                id: this.layerDot, type: "circle", source: this.sourceId,
                paint: {
                    "circle-radius": 6.5, "circle-color": ["get", "color"], "circle-opacity": 0.85,
                    "circle-stroke-width": 2, "circle-stroke-color": "#ffffff", "circle-stroke-opacity": 0.9
                }
            });
        }
        if (!map.getLayer(this.layerSel)) {
            map.addLayer({
                id: this.layerSel, type: "circle", source: this.sourceId,
                filter: ["==", ["get", "uid"], ""],
                paint: { "circle-radius": 12, "circle-color": "rgba(0,0,0,0)", "circle-stroke-width": 3, "circle-stroke-color": "#ffea00" }
            });
        }
    },

    updateLayer() {
        const map = window.map;
        if (!map) return;
        this.ensureLayers();
        const src = map.getSource(this.sourceId);
        if (!src) return;
        // Solo lo visible (según filtros) y no guardado: el POI guardado ya tiene su marcador oficial
        const pending = this.visibleResults().filter(r => !this.findSavedPoi(r.uid));
        src.setData({
            type: "FeatureCollection",
            features: pending.map(r => ({
                type: "Feature",
                geometry: { type: "Point", coordinates: r.coords },
                properties: { uid: r.uid, color: r.item.color }
            }))
        });
        if (map.getLayer(this.layerSel)) {
            const selVisible = pending.some(r => r.uid === this.selectedUid);
            map.setFilter(this.layerSel, ["==", ["get", "uid"], selVisible ? (this.selectedUid || "") : ""]);
        }
    },

    // ------------------------------------------------------------------
    // SECCIÓN I: Selección de un resultado, popup y guardado reversible como POI propio
    // ------------------------------------------------------------------
    findSavedPoi(uid) {
        return (window.PoiManager?.pois || []).find(p => p.osmId === uid) || null;
    },

    toggleSavePoi(uid, includeInRoute = false) {
        if (this.findSavedPoi(uid)) this.unsavePoi(uid);
        else this.savePoi(uid, includeInRoute);
    },

    unsavePoi(uid) {
        const PM = window.PoiManager;
        const r = this.results.find(x => x.uid === uid);
        const existing = this.findSavedPoi(uid);
        if (!PM || !existing) return;
        if (typeof PM.deletePoi !== "function") { console.warn("[NominatimPOI] PoiManager.deletePoi no existe"); return; }
        PM.deletePoi(existing.id);

        this.updateLayer();
        if (this._popup && this.selectedUid === uid && r) this.openPopup(r);
        window.RoutePlanner?.showToast?.(`"${r?.name || existing.name}" quitado de tus POIs`);
        this.refreshUI();
    },

    selectResult(uid, { fly = true } = {}) {
        const r = this.results.find(x => x.uid === uid);
        const map = window.map;
        if (!r || !map) return;
        this.selectedUid = uid;
        this.updateLayer();
        if (fly) {
            // Con el panel inferior abierto, el POI se centra en la parte visible del mapa (si la hoja es muy alta se baja un poco)
            let off = [0, 0];
            if (this.sheetEl && this.sheetEl.isConnected) {
                if (this.isDesktop()) off = [228, 0];   // tarjeta de 440 px a la izquierda: el punto se centra en el resto del mapa
                else {
                    if (!this.collapsed && this.view === "results" && this.sheetH > window.innerHeight * 0.55) this.setSheetHeight(window.innerHeight * 0.45);
                    off = [0, -(this.collapsed ? 90 : this.sheetH) / 2];
                }
            }
            map.flyTo({ center: r.coords, zoom: Math.max(map.getZoom(), 15), offset: off });
        }
        this.openPopup(r);
        this.highlightRow(uid);
    },

    // Texto "a X del centro · a Y del trazado" (el trazado solo si está razonablemente cerca)
    whereText(r) {
        const bits = [];
        if (r.dist !== undefined) bits.push(`a ${this.fmtDist(r.dist)} del centro`);
        if (r.along !== undefined && r.offset <= 5000) bits.push(`km ${this.fmtKm(r.along)} · a ${this.fmtDist(r.offset)} del trazado`);
        return bits.join(" · ");
    },

    popupFacts(r) {
        const t = r.tags, rows = [];
        if (t.ele) rows.push(["Altitud", `${String(t.ele).replace(/[^\d.,-]/g, "")} m`]);
        if (r.subtitle) rows.push(["Zona", r.subtitle]);
        if (t.drinking_water) rows.push(["Agua potable", t.drinking_water === "yes" ? "Sí" : t.drinking_water === "no" ? "No" : t.drinking_water]);
        if (t.capacity) rows.push(["Capacidad", t.capacity]);
        if (t.opening_hours) rows.push(["Horario", t.opening_hours.slice(0, 80)]);
        if (t.operator) rows.push(["Gestiona", t.operator.slice(0, 60)]);
        return rows;
    },

    poiTexts(r) {
        const name = r.name || r.item.l;
        const bits = [r.item.l];
        if (r.tags.ele) bits.push(`${String(r.tags.ele).replace(/[^\d.,-]/g, "")} m`);
        if (r.subtitle) bits.push(r.subtitle);
        let desc = bits.join(" · ");
        if (r.tags.description) desc += " — " + r.tags.description.slice(0, 160);
        return { name, desc };
    },

    openPopup(r) {
        const map = window.map;
        this._popup?.remove();
        const wrap = document.createElement("div");
        wrap.style.cssText = "font-family: inherit; color: #eee; min-width: 200px; max-width: 250px;";

        const head = document.createElement("div");
        head.style.cssText = "display:flex; gap:7px; align-items:center; margin-bottom:5px;";
        const img = document.createElement("img");
        img.src = r.item.icon; img.width = 22; img.height = 26; img.alt = "";
        img.style.cssText = "object-fit:contain; flex-shrink:0;";
        const titles = document.createElement("div");
        const nm = document.createElement("div");
        nm.textContent = r.name || r.item.l;
        nm.style.cssText = "font-weight:bold; font-size:0.86rem; color:#fff;";
        const cat = document.createElement("div");
        cat.textContent = r.item.l;
        cat.style.cssText = `font-size:0.72rem; color:${r.item.color};`;
        titles.append(nm, cat);
        head.append(img, titles);
        wrap.appendChild(head);

        this.popupFacts(r).forEach(([k, v]) => {
            const row = document.createElement("div");
            row.style.cssText = "font-size:0.74rem; color:#bbb; line-height:1.35;";
            const b = document.createElement("span");
            b.textContent = k + ": ";
            b.style.color = "#888";
            row.append(b, document.createTextNode(v));
            wrap.appendChild(row);
        });

        if (r.along !== undefined && r.offset <= 5000) {
            const d = document.createElement("div");
            d.textContent = `Km ${this.fmtKm(r.along)} de la ruta · a ${this.fmtDist(r.offset)} del trazado`;
            d.style.cssText = "font-size:0.72rem; color:#00e5ff; margin-top:4px;";
            wrap.appendChild(d);
        }

        const btns = document.createElement("div");
        btns.style.cssText = "display:flex; flex-direction:column; gap:5px; margin-top:8px;";
        const mk = (label, styleCss, fn) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = label;
            b.style.cssText = styleCss;
            b.addEventListener("click", fn);
            return b;
        };

        if (this.findSavedPoi(r.uid)) {
            btns.append(mk(
                "✓ Guardado (pulsa para quitar)",
                "background:rgba(0,230,118,0.16); color:#00e676; border:1px solid rgba(0,230,118,0.55); border-radius:7px; padding:6px 8px; font-size:0.76rem; font-weight:bold; cursor:pointer;",
                () => this.unsavePoi(r.uid)
            ));
        } else {
            btns.append(
                mk("+ Guardar en mis POIs",
                    "background:#00e5ff; color:#121214; border:none; border-radius:7px; padding:6px 8px; font-size:0.76rem; font-weight:bold; cursor:pointer;",
                    () => this.savePoi(r.uid, false)),
                mk("Guardar e incluir en ruta",
                    "background:rgba(0,229,255,0.12); color:#00e5ff; border:1px solid rgba(0,229,255,0.5); border-radius:7px; padding:6px 8px; font-size:0.76rem; font-weight:bold; cursor:pointer;",
                    () => this.savePoi(r.uid, true))
            );
        }
        wrap.appendChild(btns);

        // uid ya validado en buildResults; se comprueba de nuevo porque se usa en un enlace
        if (/^(node|way|relation)\/\d+$/.test(r.uid)) {
            const a = document.createElement("a");
            a.href = `https://www.openstreetmap.org/${r.uid}`;
            a.target = "_blank"; a.rel = "noopener noreferrer";
            a.textContent = "Ver en OpenStreetMap";
            a.style.cssText = "display:block; margin-top:6px; font-size:0.68rem; color:#888;";
            wrap.appendChild(a);
        }

        this._popup = new maplibregl.Popup({ closeButton: true, maxWidth: "270px", offset: 12, className: "nominatim-popup" })
            .setLngLat(r.coords)
            .setDOMContent(wrap)
            .addTo(map);
        const el = this._popup.getElement?.();
        const content = el?.querySelector(".maplibregl-popup-content");
        if (content) { content.style.background = "#14141a"; content.style.borderRadius = "10px"; content.style.padding = "10px 12px"; }
        const tip = el?.querySelector(".maplibregl-popup-tip");
        if (tip) { tip.style.borderTopColor = "#14141a"; tip.style.borderBottomColor = "#14141a"; }
        this._popup.on("close", () => {
            if (this.selectedUid === r.uid) {
                this.selectedUid = null;
                this.updateLayer();
                this.highlightRow(null);
            }
        });
    },

    savePoi(uid, includeInRoute) {
        const PM = window.PoiManager;
        const r = this.results.find(x => x.uid === uid);
        if (!PM || !r) return;
        const { name, desc } = this.poiTexts(r);
        const poi = PM.createPoi(r.coords, {
            name,
            category: "osm",
            customIcon: r.item.icon,
            customColor: r.item.color,
            customLabel: r.item.l,
            description: desc,
            asRoutePoint: false
        });
        poi.osmId = uid; // permite marcarlo como guardado (✓) y quitarlo después
        PM.saveToStorage();

        this.updateLayer();
        if (includeInRoute) PM.updatePoi(poi.id, { asRoutePoint: true });
        if (this._popup && this.selectedUid === uid) this.openPopup(r);
        window.RoutePlanner?.showToast?.(includeInRoute ? `"${name}" guardado e incluido en la ruta` : `"${name}" guardado en tus POIs`);
        this.refreshUI();
    },

    // ------------------------------------------------------------------
    // SECCIÓN J: Interfaz (botón lateral, modal de categorías y panel inferior de resultados)
    // ------------------------------------------------------------------
    fmtDist(m) {
        return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1).replace(".", ",")} km`;
    },

    fmtKm(m) {
        return (m / 1000).toFixed(1).replace(".", ",");
    },

    // Ayudante para crear elementos DOM: h("div", { style, onclick }, hijos...). Nunca usa innerHTML.
    h(tag, props = {}, ...children) {
        const el = document.createElement(tag);
        Object.keys(props).forEach(k => {
            if (k === "style") el.style.cssText = props[k];
            else if (k === "text") el.textContent = props[k];
            else if (k.startsWith("on")) el.addEventListener(k.slice(2), props[k]);
            else el.setAttribute(k, props[k]);
        });
        children.flat().forEach(c => { if (c) el.append(c.nodeType ? c : document.createTextNode(c)); });
        return el;
    },

    refreshUI() {
        this.renderCard();
        if (this.sheetEl && this.sheetEl.isConnected) this.renderSheet();
        this.updateSearchButtons();
    },

    // ---- J.1 Tarjeta en la pestaña POIs del panel lateral ------------------------------------
    mountCard() {
        const anchor = document.getElementById("poi-quick-center-btn")?.parentElement;
        if (!anchor) return;
        this.renderCard(anchor);
    },

    renderCard(anchorOverride) {
        const old = this.cardEl && this.cardEl.isConnected ? this.cardEl : null;
        const anchor = anchorOverride || document.getElementById("poi-quick-center-btn")?.parentElement;
        if (!old && !anchor) return;

        const h = this.h.bind(this);
        const card = h("div", {
            id: "nominatim-poi-card",
            style: "display:flex; flex-direction:column; gap:6px; flex-shrink:0; background:rgba(255,171,64,0.05); border:1px solid rgba(255,171,64,0.3); border-radius:11px; padding:9px;"
        });
        card.appendChild(h("button", {
            type: "button", onclick: () => this.openSheet("cats"),
            style: "width:100%; background:rgba(255,171,64,0.14); border:1px dashed #ffab40; color:#ffab40; border-radius:8px; padding:7px 10px; font-size:0.79rem; font-weight:bold; cursor:pointer; display:flex; align-items:center; justify-content:center; gap:7px;"
        },
            h("span", { "aria-hidden": "true", style: "display:inline-block; width:14px; height:14px; flex-shrink:0; background-color:currentColor; -webkit-mask:url(ui-icons/fi-rr-global-research.svg) center/contain no-repeat; mask:url(ui-icons/fi-rr-global-research.svg) center/contain no-repeat;" }),
            h("span", { text: "Explorar POIs de OpenStreetMap" })
        ));
        if (this.results.length) {
            card.appendChild(h("div", { style: "display:flex; gap:6px;" },
                h("button", {
                    type: "button", text: `Ver ${this.results.length} resultados`, onclick: () => this.openSheet("results"),
                    style: "flex:1; background:transparent; border:1px solid rgba(255,171,64,0.5); color:#ffab40; border-radius:7px; padding:5px 8px; font-size:0.74rem; cursor:pointer;"
                }),
                h("button", {
                    type: "button", text: "Limpiar", onclick: () => this.clearResults(),
                    style: "background:transparent; border:1px solid rgba(255,255,255,0.2); color:#ddd; border-radius:7px; padding:5px 8px; font-size:0.74rem; cursor:pointer;"
                })
            ));
        }

        if (old) old.replaceWith(card);
        else anchor.insertAdjacentElement("afterend", card);
        this.cardEl = card;
    },

    // ---- J.2 Hoja inferior única (resultados + categorías) -------------------------------------
    // Una sola hoja anclada abajo con barra de agarre (como la de Waymarked Trails): se arrastra para subir/bajar, se pliega
    // tocando la barra y tiene dos vistas: «results» (lista) y «cats» (categorías en pestañas, una por grupo).
    sheetCss() {
        return `
            #nominatim-sheet{position:fixed;left:0;right:0;bottom:0;height:var(--nps-h,50vh);z-index:20000;box-sizing:border-box;display:flex;flex-direction:column;background:rgba(16,16,20,.98);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);border-top:2px solid #ffab40;border-radius:16px 16px 0 0;box-shadow:0 -8px 30px rgba(0,0,0,.55);color:#eee;padding-bottom:env(safe-area-inset-bottom);transition:height .2s ease;font-family:sans-serif}
            #nominatim-sheet.dragging{transition:none}
            #nominatim-sheet.collapsed{height:auto;transition:none}
            #nominatim-sheet.collapsed .nps-body{display:none}
            .nps-top{flex-shrink:0;touch-action:none;cursor:grab;padding:0 12px 8px;border-bottom:1px solid rgba(255,255,255,.08)}
            .nps-pill{width:38px;height:4px;border-radius:2px;background:rgba(255,255,255,.3);margin:7px auto 6px}
            .nps-head{display:flex;align-items:center;gap:6px}
            .nps-title{font-size:.88rem;font-weight:bold;color:#ffab40;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
            .nps-acts{display:flex;align-items:center;gap:6px;flex-shrink:0}
            .nps-ib{width:32px;height:32px;border-radius:8px;border:1px solid rgba(255,255,255,.2);background:rgba(255,255,255,.06);color:#ddd;font-size:14px;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
            .nps-cbtn{background:rgba(255,171,64,.12);color:#ffab40;border:1px solid rgba(255,171,64,.45);border-radius:8px;padding:6px 11px;font-size:.76rem;font-weight:bold;cursor:pointer;white-space:nowrap}
            .nps-back{background:transparent;border:none;color:#ffab40;font-size:.86rem;font-weight:bold;cursor:pointer;padding:4px 6px 4px 0;white-space:nowrap}
            .nps-statusrow{display:flex;align-items:center;gap:8px;margin-top:6px}
            .nps-status{flex:1;min-width:0;font-size:.74rem;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
            .nps-primary{border:none;border-radius:10px;padding:9px 13px;font-size:.8rem;font-weight:bold;white-space:nowrap;flex-shrink:0}
            .nps-body{flex:1;min-height:0;display:flex;flex-direction:column}
            .nps-chips{display:flex;align-items:center;gap:6px;overflow-x:auto;flex-shrink:0;padding:8px 12px 6px;-webkit-overflow-scrolling:touch;scrollbar-width:none}
            .nps-chips::-webkit-scrollbar{display:none}
            .nps-chips>*{flex:0 0 auto}
            .nps-chips .nps-ib{width:30px;height:28px}
            .nps-danger{background:transparent;color:#ff8a80;border:1px solid rgba(255,82,82,.5);border-radius:8px;padding:5px 10px;font-size:.72rem;cursor:pointer}
            .nps-count{font-size:.7rem;color:#888;white-space:nowrap}
            .nps-list{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:4px 10px 10px;display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:6px;align-content:start}
            .nps-attrib{grid-column:1/-1;text-align:center;font-size:.64rem;color:#666;padding:6px 0 2px}
            .nps-tabs{display:flex;gap:6px;overflow-x:auto;flex-shrink:0;padding:10px 12px 8px;-webkit-overflow-scrolling:touch;scrollbar-width:none}
            .nps-tabs::-webkit-scrollbar{display:none}
            .nps-tab{flex:0 0 auto;border-radius:999px;border:1px solid var(--c);background:transparent;color:var(--c);padding:6px 12px;font-size:.78rem;font-weight:bold;cursor:pointer;white-space:nowrap}
            .nps-tab small{font-weight:normal;opacity:.85;margin-left:4px}
            .nps-tab.on{background:var(--c);color:#101014}
            .nps-cats{flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:0 12px 10px;width:100%;max-width:680px;margin:0 auto;box-sizing:border-box}
            .nps-viewrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:2px 0 8px}
            .nps-row{position:relative;display:flex;align-items:center;gap:11px;padding:11px 6px;border-top:1px solid rgba(255,255,255,.06);cursor:pointer;font-size:.86rem;color:#ddd}
            .nps-row.all{font-weight:bold;color:var(--c);border-top:none;border-bottom:1px solid rgba(255,255,255,.1)}
            .nps-in{position:absolute;opacity:0;pointer-events:none;width:0;height:0}
            .nps-box{width:20px;height:20px;border:2px solid var(--c);border-radius:6px;flex-shrink:0;position:relative;box-sizing:border-box;opacity:.9}
            .nps-in:checked+.nps-box,.nps-box.part{background:var(--c);opacity:1}
            .nps-in:checked+.nps-box::after{content:"";position:absolute;left:5px;top:1px;width:5px;height:10px;border:solid #101014;border-width:0 2.5px 2.5px 0;transform:rotate(45deg)}
            .nps-box.part::after{content:"";position:absolute;left:3px;top:6px;width:10px;height:2.5px;background:#101014}
            .nps-foot{flex-shrink:0;display:flex;align-items:center;gap:10px;padding:9px 12px;border-top:1px solid rgba(255,255,255,.08)}
            .nps-foot .nps-col{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
            .nps-info{font-size:.76rem;color:#ddd}
            .nps-foot .nps-primary{padding:11px 16px;font-size:.86rem}
            .nps-zb{width:30px}
            .nps-title .f{display:none}
            /* Pantallas estrechas: menos separación en la cabecera para que quepa el título junto al «?» */
            @media (max-width:380px){.nps-acts{gap:4px}.nps-cbtn{padding:6px 8px}}
            @media (min-width:520px){.nps-title .s{display:none}.nps-title .f{display:inline}}
            /* Con la búsqueda de POIs activa se oculta el panel de herramientas del planificador (stats + botones) */
            body.nominatim-sheet-open #route-planner-bottom-panel{visibility:hidden !important;pointer-events:none !important}
            /* Escritorio (pantalla ancha con ratón): tarjeta flotante abajo a la izquierda en lugar de hoja a todo el ancho */
            @media (min-width:900px) and (hover:hover) and (pointer:fine){
                .nps-title .s{display:inline}.nps-title .f{display:none}
                #nominatim-sheet{left:16px;right:auto;bottom:16px;width:440px;border:1px solid rgba(255,171,64,.55);border-radius:16px;padding-bottom:0;overflow:hidden}
                .nps-top{cursor:grab}
                .nps-list{grid-template-columns:1fr}
                .nps-cats{max-width:none}
                .nps-row:hover{background:rgba(255,255,255,.05)}
                .nps-list [data-uid]:hover{filter:brightness(1.25)}
                .nps-tab:hover:not(.on){background:rgba(255,255,255,.06)}
                .nps-ib:hover,.nps-cbtn:hover,.nps-danger:hover{filter:brightness(1.25)}
                .nps-primary:not([disabled]):hover{filter:brightness(1.1)}
            }
        `;
    },

    // Alto de la hoja (px); se recuerda mientras dura la sesión
    // Escritorio = pantalla ancha con puntero fino y hover (se detecta con media queries, no con el user agent)
    isDesktop() { return Boolean(window.matchMedia && window.matchMedia("(min-width: 900px) and (hover: hover) and (pointer: fine)").matches); },

    maxSheetHeight() { return Math.round(this.isDesktop() ? window.innerHeight - 110 : window.innerHeight * 0.88); },

    defaultSheetHeight() { return Math.round(this.isDesktop() ? Math.min(600, window.innerHeight * 0.62) : Math.min(480, window.innerHeight * 0.5)); },

    setSheetHeight(px) {
        const max = this.maxSheetHeight();
        this.sheetH = Math.max(160, Math.min(max, Math.round(px)));
        this.sheetEl?.style.setProperty("--nps-h", this.sheetH + "px");
    },

    setCollapsed(c) {
        this.collapsed = Boolean(c);
        this.renderSheet();
    },

    // Cambia de vista. En categorías la hoja sube (para ver varias filas) y al volver recupera su altura anterior.
    setView(view) {
        if (view === this.view) return;
        if (view === "cats") {
            this._resH = this.sheetH;
            if (this.sheetH < window.innerHeight * 0.6) this.setSheetHeight(this.isDesktop() ? Math.min(640, window.innerHeight * 0.7) : window.innerHeight * 0.62);
        } else if (this._resH) {
            this.setSheetHeight(this._resH);
            this._resH = null;
        }
        this.view = view;
        this.collapsed = false;
        this.renderSheet();
    },

    closeSidePanels() {
        document.querySelectorAll(".side-drawer.active").forEach(el => el.classList.remove("active"));
    },

    // view: "results" | "cats" (si se omite se conserva la actual)
    openSheet(view) {
        this.closeSidePanels();
        document.body.classList.add("nominatim-sheet-open");
        if (!this.sheetEl || !this.sheetEl.isConnected) {
            this.sheetEl = this.h("div", { id: "nominatim-sheet" });
            document.body.appendChild(this.sheetEl);
            this.collapsed = false;
            this._resH = null;
            if (!this.sheetH) this.sheetH = this.defaultSheetHeight();
            this.setSheetHeight(this.sheetH);
            const target = view || this.view || "results";
            this.view = "results";                       // base: setView aplica la altura propia de categorías
            if (target === "cats") { this.setView("cats"); return; }
        } else if (view && view !== this.view) {
            this.setView(view);
            return;
        } else if (this.collapsed) {
            this.collapsed = false;
        }
        this.renderSheet();
    },

    closeSheet() {
        document.body.classList.remove("nominatim-sheet-open");
        this.sheetEl?.remove();
        this.sheetEl = null;
        this._statusEl = null;
        this._resH = null;
    },

    zoomMap(delta) {
        const btnId = delta > 0 ? "btn-planner-zoomin" : "btn-planner-zoomout";
        const nativeBtn = document.getElementById(btnId);
        if (nativeBtn) {
            nativeBtn.click();
            return;
        }
        const map = window.map;
        if (map) map.easeTo({ zoom: map.getZoom() + delta, duration: 220 });
    },

    // Botones de zoom del mapa (cabecera de las dos vistas de la hoja)
    buildZoomButtons() {
        const h = this.h.bind(this);
        const mk = (iconSrc, title, delta) => h("button", { type: "button", class: "nps-ib nps-zb", title, onclick: () => this.zoomMap(delta), style: "background:rgba(0,229,255,0.1); border-color:rgba(0,229,255,0.4);" },
            h("img", { src: iconSrc, width: "15", height: "15", alt: title, style: "filter:brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg); pointer-events:none;" })
        );
        return [mk("ui-icons/fi-rr-zoom-in.svg", "Acercar mapa", 1), mk("ui-icons/fi-rr-zoom-out.svg", "Alejar mapa", -1)];
    },

    // Desplegable pequeño reutilizable en la barra de filtros del panel
    buildSelect(value, options, onchange) {
        const s = this.h("select", {
            style: "background:#09090b; color:#fff; border:1px solid rgba(255,255,255,0.18); border-radius:8px; padding:5px 6px; font-size:0.74rem; max-width:200px;",
            onchange: (e) => onchange(e.target.value)
        });
        options.forEach(([v, l]) => {
            const o = this.h("option", { value: String(v), text: l });
            if (String(v) === String(value)) o.selected = true;
            s.appendChild(o);
        });
        return s;
    },

    // Arrastre de la barra de agarre (pointer events con captura, igual que la hoja de Waymarked Trails).
    // Mientras se arrastra no se repinta la hoja (llegan resultados cada ~1 s y se perdería el gesto).
    bindDrag(grab) {
        const sheet = this.sheetEl;
        let drag = null;
        grab.addEventListener("pointerdown", (e) => {
            if (e.target.closest("button, select, input, a, label")) return;
            drag = { y: e.clientY, h: sheet.getBoundingClientRect().height, moved: false };
            this._dragging = true;
            sheet.classList.add("dragging");
            try { grab.setPointerCapture(e.pointerId); } catch (_) { /* sin captura */ }
        });
        grab.addEventListener("pointermove", (e) => {
            if (!drag) return;
            const dy = drag.y - e.clientY;
            if (Math.abs(dy) > 4) drag.moved = true;
            if (!drag.moved) return;
            if (this.collapsed) { this.collapsed = false; sheet.classList.remove("collapsed"); }
            sheet.style.setProperty("--nps-h", Math.max(100, Math.min(this.maxSheetHeight(), drag.h + dy)) + "px");
        });
        const end = (cancel) => {
            if (!drag) return;
            const d = drag; drag = null;
            this._dragging = false;
            sheet.classList.remove("dragging");
            if (!cancel) {
                if (!d.moved) this.collapsed = !this.collapsed;
                else {
                    const hgt = sheet.getBoundingClientRect().height;
                    if (hgt < 150) { this.collapsed = true; this.setSheetHeight(this.sheetH || this.defaultSheetHeight()); }
                    else this.setSheetHeight(hgt);
                }
            } else sheet.style.setProperty("--nps-h", (this.sheetH || this.defaultSheetHeight()) + "px");
            this.renderSheet();
        };
        grab.addEventListener("pointerup", () => end(false));
        grab.addEventListener("pointercancel", () => end(true));
    },

    // Zona superior (agarre + cabecera + fila de estado opcional)
    buildTop(left, extras, statusRow) {
        const h = this.h.bind(this);
        const top = h("div", { class: "nps-top" },
            h("div", { class: "nps-pill" }),
            h("div", { class: "nps-head" },
                left,
                h("div", { class: "nps-acts" },
                    ...extras,
                    window.HelpModal ? h("button", { type: "button", class: "nps-ib nps-zb om-help-btn", title: "Ayuda del explorador", onclick: () => window.HelpModal.open("explorer") },
                        h("img", { src: "ui-icons/fi-rr-interrogation.svg", width: "16", height: "16", alt: "Ayuda", style: "filter:brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg); pointer-events:none;" })
                    ) : null,
                    h("button", { type: "button", class: "nps-ib", title: "Plegar / desplegar", text: this.collapsed ? "▴" : "▾", onclick: () => this.setCollapsed(!this.collapsed) }),
                    h("button", { type: "button", class: "nps-ib", title: "Cerrar panel (los resultados siguen en el mapa)", text: "✕", onclick: () => this.closeSheet() })
                )
            ),
            statusRow
        );
        this.bindDrag(top);
        return top;
    },

    renderSheet() {
        const sheet = this.sheetEl;
        if (!sheet) return;
        if (this._dragging) { this._pendingRender = true; return; }
        this._pendingRender = false;
        sheet.classList.toggle("collapsed", this.collapsed);
        if (this.view === "cats") this.renderCatsView(sheet); else this.renderResultsView(sheet);
        this.updateSearchButtons();
    },

    // ---- Vista de resultados
    renderResultsView(sheet) {
        const h = this.h.bind(this);
        const prevScroll = sheet.querySelector("#nominatim-results-list")?.scrollTop || 0;
        const prevChips = sheet.querySelector(".nps-chips")?.scrollLeft || 0;

        const nSel = this.prefs.selected.length;
        this._statusEl = h("div", { class: "nps-status", style: `color:${this.statusColor(this.status.kind)};`, text: this.status.text || "Pulsa «Actualizar vista» para buscar en esta zona." });
        const statusRow = h("div", { class: "nps-statusrow" },
            this._statusEl,
            h("button", { type: "button", class: "nominatim-search-btn nps-primary", "data-mode": "sheet", onclick: () => this.search() })
        );
        const top = this.buildTop(
            h("span", { class: "nps-title", title: "POIs de OpenStreetMap" }, h("span", { class: "s", text: "POIs OSM" }), h("span", { class: "f", text: "POIs de OpenStreetMap" })),
            [
                ...this.buildZoomButtons(),
                h("button", { type: "button", class: "nps-cbtn", text: nSel ? `Categorías · ${nSel}` : "Categorías", onclick: () => this.setView("cats") })
            ],
            statusRow
        );

        const visible = this.visibleResults();
        const counts = new Map();
        this.results.forEach(r => counts.set(r.item.id, (counts.get(r.item.id) || 0) + 1));
        const catOptions = [["", `Todas las categorías (${this.results.length})`]];
        this.allItems().forEach(it => { if (counts.has(it.id)) catOptions.push([it.id, `${it.l} (${counts.get(it.id)})`]); });
        if (this.filterItemId && !counts.has(this.filterItemId)) this.filterItemId = null;

        const chips = h("div", { class: "nps-chips" },
            this.buildViewBadge(),
            this.results.length ? h("button", { type: "button", class: "nps-danger", text: "Limpiar", title: "Borrar los resultados", onclick: () => this.clearResults() }) : null,
            h("button", {
                type: "button", class: "nominatim-straighten-btn", text: "Enderezar mapa", onclick: () => this.straightenMap(),
                style: `${this.viewInfo().pitched ? "" : "display:none; "}background:rgba(0,229,255,0.12); color:#00e5ff; border:1px solid rgba(0,229,255,0.5); border-radius:7px; padding:3px 9px; font-size:0.72rem; font-weight:bold; cursor:pointer;`
            }),
            this.results.length ? this.buildSelect(this.filterItemId || "", catOptions, v => { this.filterItemId = v || null; this.updateLayer(); this.renderSheet(); }) : null,
            this.getRouteCoords() && this.results.length
                ? this.buildSelect(this.prefs.routeMaxKm, [[0, "Distancia al trazado: todas"], [0.5, "≤ 0,5 km del trazado"], [1, "≤ 1 km del trazado"], [2, "≤ 2 km del trazado"], [5, "≤ 5 km del trazado"]],
                    v => { this.prefs.routeMaxKm = Number(v); this.savePrefs(); this.results = this.buildResults([], this.getRouteCoords(), this.results).list; this.updateLayer(); this.renderSheet(); })
                : null,
            this.results.length ? h("span", { class: "nps-count", text: visible.length === this.results.length ? `${visible.length} en lista` : `${visible.length} de ${this.results.length}` }) : null
        );

        const list = h("div", { id: "nominatim-results-list", class: "nps-list" });
        if (!visible.length) {
            list.style.display = "block";
            const msg = this.isSearching ? "Buscando en Nominatim..."
                : this.results.length ? "Ningún resultado con los filtros actuales"
                : nSel ? "Sin resultados en la vista actual" : "Elige qué buscar en «Categorías»";
            list.appendChild(h("div", { style: "text-align:center; color:#777; font-size:0.8rem; padding:24px;", text: msg }));
        }
        visible.forEach(r => list.appendChild(this.buildResultRow(r)));
        list.appendChild(h("div", { class: "nps-attrib", text: "© OpenStreetMap contributors · Nominatim" }));

        sheet.replaceChildren(top, h("div", { class: "nps-body" }, chips, list));
        list.scrollTop = prevScroll;
        chips.scrollLeft = prevChips;
    },

    // ---- Vista de categorías (pestañas por grupo)
    renderCatsView(sheet) {
        const h = this.h.bind(this);
        const prevScroll = sheet.querySelector(".nps-cats")?.scrollTop || 0;
        const prevTabs = sheet.querySelector(".nps-tabs")?.scrollLeft || 0;
        const selected = new Set(this.prefs.selected);
        const setSel = (list) => { this.prefs.selected = list; this.savePrefs(); this.renderSheet(); };

        if (!NOMINATIM_CATALOG.some(g => g.id === this.catTab)) {
            const first = NOMINATIM_CATALOG.find(g => g.items.some(it => selected.has(it.id)));
            this.catTab = (first || NOMINATIM_CATALOG[0]).id;
        }
        const group = NOMINATIM_CATALOG.find(g => g.id === this.catTab);

        const left = h("div", { style: "display:flex; align-items:center; gap:4px; flex:1; min-width:0;" },
            this.results.length ? h("button", { type: "button", class: "nps-back", text: `‹ Resultados (${this.results.length})`, onclick: () => this.setView("results") }) : null,
            h("span", { class: "nps-title", text: "Qué buscar" })
        );
        const top = this.buildTop(left, this.buildZoomButtons(), null);

        const tabs = h("div", { class: "nps-tabs" });
        NOMINATIM_CATALOG.forEach(g => {
            const c = g.items.filter(it => selected.has(it.id)).length;
            tabs.appendChild(h("button", {
                type: "button", class: "nps-tab" + (g.id === this.catTab ? " on" : ""), style: `--c:${g.color};`,
                onclick: () => { this.catTab = g.id; this.renderSheet(); }
            }, g.short || g.label, c ? h("small", { text: `${c}/${g.items.length}` }) : null));
        });

        const cbRow = ({ checked, partial, color, onChange, title, extra }, ...kids) => {
            const input = h("input", { type: "checkbox", class: "nps-in" });
            input.checked = checked;
            input.addEventListener("change", () => onChange(input.checked));
            return h("label", { class: "nps-row" + (extra ? " " + extra : ""), style: `--c:${color};`, title: title || "" },
                input, h("span", { class: "nps-box" + (partial ? " part" : "") }), ...kids);
        };

        const ids = group.items.map(it => it.id);
        const gCount = ids.filter(id => selected.has(id)).length;
        const content = h("div", { class: "nps-cats" });
        content.appendChild(this.buildViewSection());
        content.appendChild(cbRow({
            checked: gCount === ids.length, partial: gCount > 0 && gCount < ids.length, color: group.color, extra: "all", title: "Marcar / desmarcar todo el grupo",
            onChange: (on) => { const cur = new Set(this.prefs.selected); ids.forEach(id => on ? cur.add(id) : cur.delete(id)); setSel([...cur]); }
        }, h("span", { style: "flex:1;", text: `Todo «${group.short || group.label}»` }), h("span", { style: "font-size:0.74rem; font-weight:normal; color:#888;", text: `${gCount}/${ids.length}` })));
        group.items.forEach(it => {
            const nQ = it.v.split("|").length;
            content.appendChild(cbRow({
                checked: selected.has(it.id), color: group.color, title: `Criterio Nominatim: ${it.v}${it.w ? " · suele no tener nombre en OSM" : ""}`,
                onChange: (on) => { const cur = new Set(this.prefs.selected); on ? cur.add(it.id) : cur.delete(it.id); setSel([...cur]); }
            },
                h("img", { src: "pois_otromundo/" + it.i, width: "18", height: "21", alt: "", style: "object-fit:contain; flex-shrink:0;" }),
                h("span", { style: "flex:1;", text: it.l }),
                it.w ? h("span", { title: "Suele no tener nombre en OSM: pocos resultados", style: "display:flex; color:#eab308; flex-shrink:0;" }, h("span", { "aria-hidden": "true", style: "display:inline-block; width:12px; height:12px; flex-shrink:0; background-color:currentColor; -webkit-mask:url(ui-icons/fi-rr-danger-sign.svg) center/contain no-repeat; mask:url(ui-icons/fi-rr-danger-sign.svg) center/contain no-repeat;" })) : null,
                nQ > 1 ? h("span", { style: "font-size:0.66rem; color:#777; flex-shrink:0;", text: `${nQ} consultas` }) : null
            ));
        });

        // Pie fijo: resumen de la selección y botón principal
        const nSel = selected.size, nQ = this.expandSearchTerms().length;
        const tooMany = nQ > this.MAX_TERMS;
        const infoText = tooMany ? `Máximo ${this.MAX_TERMS} consultas por búsqueda: desmarca alguna (los pares como camping/caravanas cuentan doble).`
            : !nSel ? "Nada seleccionado: elige qué buscar"
            : `${nSel} seleccionada${nSel === 1 ? "" : "s"} · ${nQ} consulta${nQ === 1 ? "" : "s"} ≈ ${this.estimateSeconds(nQ)} s`;
        this._statusEl = h("div", { class: "nps-status", style: `color:${this.statusColor(this.status.kind)};`, text: this.status.text });
        const foot = h("div", { class: "nps-foot" },
            h("div", { class: "nps-col" },
                h("div", { class: "nps-info", style: tooMany ? "color:#eab308;" : "", text: infoText }),
                this.status.text ? this._statusEl : null
            ),
            h("button", { type: "button", class: "nominatim-search-btn nps-primary", "data-mode": "modal", onclick: () => this.search() })
        );

        sheet.replaceChildren(top, h("div", { class: "nps-body" }, tabs, content, foot));
        content.scrollTop = prevScroll;
        tabs.scrollLeft = prevTabs;
    },

    // Fila «Vista»: indicador de área (verde/ámbar/rojo), botón para enderezar el mapa y mini guía desplegable
    buildViewSection() {
        const h = this.h.bind(this);
        const info = this.viewInfo();
        const wrap = h("div", { style: "display:flex; flex-direction:column; gap:7px; padding-bottom:6px;" });

        wrap.appendChild(h("div", { class: "nps-viewrow" },
            this.buildViewBadge(),
            h("button", {
                type: "button", class: "nominatim-straighten-btn", text: "Enderezar mapa", onclick: () => this.straightenMap(),
                style: `${info.pitched ? "" : "display:none; "}background:rgba(0,229,255,0.12); color:#00e5ff; border:1px solid rgba(0,229,255,0.5); border-radius:7px; padding:3px 9px; font-size:0.72rem; font-weight:bold; cursor:pointer;`
            }),
            h("button", {
                type: "button", text: this.howToOpen ? "Ocultar ▲" : "Saber más ▼",
                onclick: () => { this.howToOpen = !this.howToOpen; this.renderSheet(); },
                style: "margin-left:auto; background:rgba(255,171,64,0.12); color:#ffab40; border:1px solid rgba(255,171,64,0.35); border-radius:6px; padding:4px 9px; font-size:0.72rem; font-weight:bold; cursor:pointer; white-space:nowrap;"
            })
        ));

        if (this.howToOpen) {
            const bullet = (title, desc) => h("div", { style: "font-size:0.72rem; color:#bbb; line-height:1.4;" },
                h("strong", { style: "color:#eee;", text: `• ${title}: ` }),
                document.createTextNode(desc)
            );
            const subhead = (txt) => h("div", { style: "font-size:0.7rem; font-weight:bold; color:#ffab40; text-transform:uppercase; letter-spacing:0.03em; margin-top:2px;", text: txt });
            wrap.appendChild(h("div", { style: "background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.1); border-radius:9px; padding:9px 10px; display:flex; flex-direction:column; gap:5px;" },
                h("div", { style: "font-size:0.74rem; color:#aaa;", text: "Busca puntos con nombre dentro del rectángulo visible del mapa." }),
                subhead("Cómo maneja los datos"),
                bullet("Solo elementos con nombre", "Nominatim únicamente devuelve objetos etiquetados con nombre en OpenStreetMap. En categorías marcadas con el aviso amarillo (fuentes, merenderos, refugios sin nombre) es normal que salgan pocos."),
                bullet("Etiqueta + topónimo", "En relieve, miradores, fuentes, refugios y patrimonio combina etiquetas OSM con palabras clave (Cerro, Collado, Mirador, Fuente, Refugio, Castillo, Ermita...) filtradas para evitar calles o negocios."),
                bullet("Resultados acumulativos", "Al desplazar el mapa y pulsar «Actualizar vista», los nuevos hallazgos se suman a la lista sin duplicados hasta que pulses «Limpiar»."),
                subhead("Consejos de uso"),
                bullet("Encuadra en verde (≤ 250 km²)", "Si una categoría llega al límite de 40 resultados, acerca el mapa y actualiza la vista."),
                bullet("Filtra por tu ruta", "Con un trazado activo, usa «Distancia al trazado» en el panel de resultados para ver solo los POIs cercanos y ordenados por km de ruta."),
                bullet("Selecciona lo justo", "Cada término separado por «|» lanza una petición (máx. 10 por búsqueda, ~1,1 s cada una).")
            ));
        }
        return wrap;
    },

    buildResultRow(r) {
        const h = this.h.bind(this);
        const isSaved = Boolean(this.findSavedPoi(r.uid));
        const ele = r.tags.ele ? ` · ${String(r.tags.ele).replace(/[^\d.,-]/g, "")} m` : "";
        return h("div", {
            "data-uid": r.uid,
            style: `display:flex; align-items:center; gap:8px; padding:8px 10px; border:1px solid ${isSaved ? "rgba(0,230,118,0.35)" : "rgba(255,255,255,0.08)"}; border-left:3px solid ${isSaved ? "#00e676" : r.item.color}; border-radius:9px; cursor:pointer; background:${r.uid === this.selectedUid ? "rgba(255,234,0,0.12)" : isSaved ? "rgba(0,230,118,0.06)" : "rgba(255,255,255,0.03)"};`,
            onclick: () => this.selectResult(r.uid)
        },
            h("img", { src: r.item.icon, width: "20", height: "24", alt: "", style: "object-fit:contain; flex-shrink:0;" }),
            h("div", { style: "flex:1; min-width:0;" },
                h("div", { style: "font-size:0.82rem; color:#fff; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;", text: r.name || r.item.l }),
                h("div", { style: "font-size:0.7rem; color:#999; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;", text: `${r.item.l}${ele} · ${this.whereText(r)}${isSaved ? " · Guardado" : ""}` })
            ),
            h("button", {
                type: "button",
                title: isSaved ? "Guardado en mis POIs (pulsa para quitar)" : "Guardar en mis POIs",
                text: isSaved ? "✓" : "+",
                onclick: (e) => { e.stopPropagation(); this.toggleSavePoi(r.uid, false); },
                style: isSaved
                    ? "background:#00e676; color:#121214; border:none; border-radius:7px; width:28px; height:28px; font-weight:bold; font-size:0.95rem; cursor:pointer; flex-shrink:0;"
                    : "background:#00e5ff; color:#121214; border:none; border-radius:7px; width:28px; height:28px; font-weight:bold; font-size:1rem; cursor:pointer; flex-shrink:0;"
            })
        );
    },

    highlightRow(uid) {
        const list = document.getElementById("nominatim-results-list");
        if (!list) return;
        list.querySelectorAll("[data-uid]").forEach(row => {
            const rowUid = row.getAttribute("data-uid");
            const on = rowUid === uid;
            const isSaved = Boolean(this.findSavedPoi(rowUid));
            row.style.background = on ? "rgba(255,234,0,0.12)" : isSaved ? "rgba(0,230,118,0.06)" : "rgba(255,255,255,0.03)";
            if (on) row.scrollIntoView({ block: "nearest" });
        });
    }
};

window.NominatimPoiSearch = NominatimPoiSearch;
window.OverpassPoiSearch = NominatimPoiSearch; // alias de compatibilidad (el módulo Overpass ya no existe)
if (typeof module !== "undefined" && module.exports) module.exports = NominatimPoiSearch;
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => NominatimPoiSearch.init());
} else {
    NominatimPoiSearch.init();
}