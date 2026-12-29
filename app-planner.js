// ==========================================
// APLICACIÓN UNIFICADA: PLANIFICADOR + GRÁFICA + LISTA LATERAL + MAPAS + PERFILES + ZURDOS + REORDENAMIENTO + DESTINOS Y PUNTOS DE PASO + GUÍA RÁPIDA + ATRIBUCIONES
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este archivo contiene toda la lógica del planificador de rutas:
//   1. Creación del mapa (MapLibre) y del control de geolocalización.
//   2. El objeto RoutePlanner: guarda el estado (puntos, tramos, rutas) y
//      todas las funciones que lo manipulan.
//
// Dependencias externas (otros archivos):
//   - maplibregl ............ librería del mapa (se carga antes en el HTML).
//   - CircularRouteManager .. gestor de rutas circulares (otro archivo).
//   - RouteActionsManager ... acciones sobre la ruta (otro archivo); se crea en init().
//   - window.PLANNER_CHANGELOG_DATA / PLANNER_GUIDE_DATA / PLANNER_ATTRIBUTIONS_DATA:
//     textos de los modales (novedades, guía rápida, atribuciones).
//   - exporter.js lee RoutePlanner.points, .segments, .currentRouteData y
//     .routesList para generar el KML/GPX (incluidas las indicaciones de giro).
//
// Almacenamiento local (localStorage):
//   - otromundo_style ............. estilo de mapa base elegido.
//   - otromundo_last_center / _zoom  última posición del mapa.
//   - otromundo_last_seen_version ... última versión de 'novedades' mostrada.
//
// Secciones dentro de RoutePlanner (en orden):
//   A. Inicio y estado ................. init()
//   B. Perfiles y ajuste a carretera ... isManualStraightProfile ... refreshPointsOutOfRangeState
//   C. Eventos de la interfaz .......... setupEvents y los modales (guía, atribuciones, novedades)
//   D. Interacción con el mapa ......... activateMapInteractions (clic, teclado, pulsación larga)
//   E. Gestión de puntos y tramos ...... insertIntermediatePoint, addPoint, removePoint, movePoint...
//   F. Cálculo de la ruta (BRouter) .... formatBRouterTime, calcularRutaBRouter, alternativas
//   G. Utilidades y estadísticas ....... haversine, updateStats
//   H. Elementos visuales del mapa ..... línea de cursor, etiquetas, máx/mín, pintado de rutas
//   I. Limpieza, gráfica y avisos ...... clearRoute, clearAllPoints, toggleGraph, showToast
//   J. Marcadores y listas laterales ... renderMarkers, listas de puntos y de tramos
//   K. Gráfica de elevación ............ renderElevationGraph
//
// Si cambia la URL o los parámetros de BRouter hay que tocarlo en 3 sitios:
//   queryBRouterShortProbe, la rama de alternativas y la rama 'por tramos'
//   de calcularRutaBRouter.
//
// Los perfiles de enrutamiento viven en UN solo sitio: window.OTROMUNDO_PROFILES (justo antes de RoutePlanner).
// formatBRouterTime, updateDefaultProfileStatus, getProfileGroups y la ruta circular leen de ahí. Al añadir un perfil
// nuevo basta una línea en el registro y su radio en el HTML de la ventana de perfiles.
//
// Motor de rutas: BRouter por defecto; el usuario puede elegir OpenRouteService en el panel de perfiles (routing-engine.js).
// TODAS las peticiones pasan por fetchBRouterJson(): ahí se aplican el tiempo máximo, el aviso de servidor lento
// (eventos router:slow / router:ok / router:timeout) y la traducción a ORS. Los puntos nuevos se pintan al instante;
// tras calcular, snapPointsToTrace() pega los marcadores a la vía con la traza ya calculada (evento 'points:snapped').
// Bus de eventos: RoutePlanner.on(evento, fn) / off / emit. Eventos: 'points:changed' (se repintaron los marcadores),
// 'route:calculated' (ruta activa lista o cambiada de alternativa), 'route:cleared' (sin ruta: 'Limpiar todo' o menos
// de 2 puntos), 'map:style-loaded' (cambio de estilo base ya repintado). Sustituye a los parches de métodos.
//
// Cliente BRouter: brouterUrl() construye siempre la URL (con turnInstructionMode=6) y fetchBRouterJson() la pide con
// cola de concurrencia y reintento ante 403/429/5xx.
// ------------------------------------------------------------------

// BLOQUE 1: Creación del mapa
// Lee del localStorage el estilo, el centro y el zoom de la última sesión.
const savedStyle = localStorage.getItem('otromundo_style') || 'styles/otromundo.json';
const savedCenter = JSON.parse(localStorage.getItem('otromundo_last_center') || '[-5.9304, 37.3414]');
const savedZoom = parseFloat(localStorage.getItem('otromundo_last_zoom') || '12');
const map = new maplibregl.Map({
    container: 'map',
    style: savedStyle,
    center: savedCenter,
    zoom: savedZoom,
    maxPitch: 85,
    attributionControl: false
});
window.map = map;

// Control de geolocalización (botón GPS). Se activa desde el botón 'planner-btn-gps'
// (ver setupEvents) llamando a geolocateControl.trigger().
const geolocateControl = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true },
    trackUserLocation: true,
    showUserLocation: true
});
map.addControl(geolocateControl);

// ==== OBJETO PRINCIPAL DEL PLANIFICADOR ====
// ------------------------------------------------------------------
// REGISTRO ÚNICO DE PERFILES (fuente de verdad): window.OTROMUNDO_PROFILES
// Cada perfil define: value (id de BRouter), label (selector), status (franja superior), speedKmh (estimación
// de tiempo cuando BRouter no lo da) y, opcionalmente, tortuosity (cuánto más largo que la línea recta es un camino
// real; lo usa la ruta circular, que aplica 1,40 si falta). Lo consumen RoutePlanner, CircularRouteManager y los
// demás módulos. Para añadir un perfil: una línea aquí + el radio en el HTML de la ventana de perfiles.
// ------------------------------------------------------------------
window.OTROMUNDO_PROFILES = (function () {
    const groups = [
        { label: "Senderismo", options: [
            { value: "hiking-mountain", label: "Montaña estándar", status: "Senderismo", speedKmh: 4.0, tortuosity: 1.50 },
            { value: "hiking-beta", label: "Senderos técnicos (Beta)", status: "Senderismo (Beta)", speedKmh: 3.8 }
        ] },
        { label: "Trekking", options: [
            { value: "trekking", label: "Estándar", status: "Trekking", speedKmh: 4.5, tortuosity: 1.42 },
            { value: "safety", label: "Seguro / Carril bici", status: "Trekking (Seguro)", speedKmh: 14.0 },
            { value: "trekking-nosteps", label: "Sin escaleras", status: "Trekking (Sin escaleras)", speedKmh: 14.0 },
            { value: "trekking-steep", label: "Pendientes fuertes", status: "Trekking (Pendientes)", speedKmh: 13.0 },
            { value: "trekking-ignore-cr", label: "Ignorar rutas ciclistas", status: "Trekking (Sin rutas CR)", speedKmh: 14.5 }
        ] },
        { label: "Bici de montaña y gravel", options: [
            { value: "mtb", label: "MTB", status: "MTB", speedKmh: 12.0, tortuosity: 1.40 },
            { value: "gravel", label: "Gravel", status: "Gravel", speedKmh: 15.0, tortuosity: 1.32 }
        ] },
        { label: "Ciclismo de carretera", options: [
            { value: "fastbike", label: "Carretera rápida estándar", status: "Carretera", speedKmh: 22.0, tortuosity: 1.25 },
            { value: "fastbike-lowtraffic", label: "Carretera poco tráfico", status: "Carretera (Poco tráfico)", speedKmh: 22.0 },
            { value: "fastbike-verylowtraffic", label: "Carretera tráfico muy bajo", status: "Carretera (Muy bajo tráfico)", speedKmh: 21.0 },
            { value: "shortest", label: "Carretera más corta", status: "Carretera (Más corta)", speedKmh: 16.0 },
            { value: "vm-forum-velomobile-schnell", label: "Velomóvil rápido", status: "Velomóvil rápido", speedKmh: 32.0 },
            { value: "vm-forum-liegerad-schnell", label: "Bicicleta reclinada rápida", status: "Reclinada rápida", speedKmh: 26.0 }
        ] },
        { label: "Coche y ciclomotor", options: [
            { value: "car-fast", label: "Coche rápido", status: "Coche (Rápido)", speedKmh: 70.0 },
            { value: "car-eco", label: "Coche económico", status: "Coche (Económico)", speedKmh: 55.0 },
            { value: "car-vario", label: "Coche equilibrado", status: "Coche (Equilibrado)", speedKmh: 60.0 },
            { value: "moped", label: "Ciclomotor", status: "Ciclomotor", speedKmh: 40.0 }
        ] },
        { label: "Manual", options: [
            { value: "manual-straight", label: "Punto a punto (Recto)", status: "Punto a punto (Recto)", speedKmh: 5.0, tortuosity: 1.00 }
        ] }
    ];
    // Perfiles PROPIOS de OpenRouteService (motor alternativo, routing-engine.js). Ids con prefijo 'ors-'; 'note' es la
    // equivalencia aproximada con BRouter que se muestra en el panel. El perfil Manual es local y se comparte.
    // No necesitan HTML: routing-engine.js los pinta en el panel de perfiles.
    const orsGroups = [
        { label: "A pie", options: [
            { value: "ors-foot-hiking", label: "Senderismo", note: "Perfil de senderismo y montaña: evita las carreteras principales y prefiere senderos, caminos y pistas. Velocidad base 5 km/h, y 2 km/h en senderos difíciles. Equivale a Senderismo (Montaña estándar)", status: "Senderismo", speedKmh: 4.0, tortuosity: 1.50 },
            { value: "ors-foot-walking", label: "Caminar", note: "Perfil peatonal de uso general (por ejemplo, ciudad y pueblos). Comparte las reglas básicas del de senderismo: evita carreteras principales y escalones, 5 km/h. Equivale a Senderismo", status: "Caminar", speedKmh: 4.5, tortuosity: 1.30 },
            { value: "ors-wheelchair", label: "Silla de ruedas", note: "Evita escalones y exige vías con firme liso, bien conservado y de pendiente y anchura aptas. Velocidad base 4 km/h. Sin equivalente en BRouter: al volver a BRouter pasa a Senderismo, que no garantiza accesibilidad", status: "Silla de ruedas", speedKmh: 3.5, tortuosity: 1.30 }
        ] },
        { label: "Bicicleta", options: [
            { value: "ors-cycling-regular", label: "Bici normal", note: "Bici estándar tipo trekking, sin preferencia especial de terreno; evita escalones. Equivale a Trekking", status: "Bici normal", speedKmh: 14.0, tortuosity: 1.40 },
            { value: "ors-cycling-mountain", label: "Bici de montaña", note: "Bici de montaña: admite caminos y senderos de tierra que otros perfiles de bici evitan. Equivale a MTB y Gravel", status: "Bici de montaña", speedKmh: 12.0, tortuosity: 1.40 },
            { value: "ors-cycling-road", label: "Bici de carretera", note: "Bici de carretera, pensada para vías asfaltadas. Equivale a Carretera", status: "Bici de carretera", speedKmh: 22.0, tortuosity: 1.25 },
            { value: "ors-cycling-electric", label: "Bici eléctrica", note: "Bici eléctrica: mismas reglas que la bici normal, con velocidades propias. Sin equivalente en BRouter: al volver pasa a Trekking", status: "Bici eléctrica", speedKmh: 18.0, tortuosity: 1.40 }
        ] },
        { label: "Vehículo", options: [
            { value: "ors-driving-car", label: "Coche", note: "Coche estándar por vías con acceso a vehículos. Equivale a Coche rápido", status: "Coche", speedKmh: 70.0, tortuosity: 1.30 },
            { value: "ors-driving-hgv", label: "Camión", note: "Camión: solo vías permitidas a vehículos pesados. La app no envía peso ni dimensiones, así que no valida pasos con límites concretos. Sin equivalente en BRouter: al volver pasa a Coche", status: "Camión", speedKmh: 55.0, tortuosity: 1.30 }
        ] },
        groups[groups.length - 1] // Manual
    ];
    // Perfiles PROPIOS de GraphHopper (ids 'gh-...'). El plan gratuito solo incluye foot, bike y car.
    const ghGroups = [
        { label: "A pie", options: [
            { value: "gh-foot", label: "Andando", note: "Rutas peatonales por vías con acceso a pie. Equivale a Senderismo, pero más prudente: no incluye los senderos difíciles (escala SAC) que sí admite el perfil de senderismo de pago", status: "Andando", speedKmh: 4.5, tortuosity: 1.40 }
        ] },
        { label: "Bicicleta", options: [
            { value: "gh-bike", label: "Bici normal", note: "Bici de trekking que evita las pendientes pronunciadas y exige vías con acceso en bici. Equivale a Trekking; no hay variantes de montaña ni de carretera en el plan gratuito", status: "Bici normal", speedKmh: 14.0, tortuosity: 1.40 }
        ] },
        { label: "Vehículo", options: [
            { value: "gh-car", label: "Coche", note: "Coche estándar por vías con acceso a vehículos (hasta 2500 kg, 2 m de ancho y 2 m de alto). Equivale a Coche rápido", status: "Coche", speedKmh: 70.0, tortuosity: 1.30 }
        ] },
        groups[groups.length - 1] // Manual
    ];
    const engineGroups = { ors: orsGroups, graphhopper: ghGroups };
    const byValue = {};
    groups.forEach(g => g.options.forEach(o => { byValue[o.value] = o; }));
    orsGroups.forEach(g => g.options.forEach(o => { byValue[o.value] = o; }));
    ghGroups.forEach(g => g.options.forEach(o => { byValue[o.value] = o; }));
    return {
        groups,
        orsGroups,
        ghGroups,
        engineGroups,
        groupsFor: (e) => engineGroups[e] || groups,
        byValue,
        get: (v) => byValue[v] || null,
        speedKmh: (v, fallback = 4.5) => (byValue[v] && byValue[v].speedKmh) || fallback,
        statusName: (v) => (byValue[v] && byValue[v].status) || null,
        tortuosity: (v, fallback = 1.40) => (byValue[v] && byValue[v].tortuosity) || fallback
    };
})();

// Agrupa el estado y todas las funciones. Se expone como window.RoutePlanner (final del archivo).
const RoutePlanner = {
    // ESTADO (qué guarda cada campo):
    //   profile ............ perfil BRouter por defecto para los tramos nuevos.
    //   maxAlternatives .... 0 = una sola ruta; 1..n = pide además n rutas alternativas.
    //   applyOnlyToFuture .. true: cambiar de perfil solo afecta a tramos futuros.
    //   snapMaxMeters ...... distancia máxima (m) para 'pegar' un punto a la carretera.
    //   points ............. puntos de la ruta: { coords:[lng,lat,(ele)], name, isCustomName, outOfRange }.
    //   segments ........... un tramo entre cada par de puntos: { name, color, profile, coordinates, voiceHints }.
    //   markers ............ marcadores numerados de MapLibre (uno por punto).
    //   routesList ......... rutas calculadas (principal + alternativas).
    //   currentRouteIndex .. ruta activa dentro de routesList.
    //   currentRouteData ... { coordinates, voiceHints } de la ruta activa (lo usa exporter.js).
    //   isGraphOpen ........ si el panel de la gráfica de elevación está abierto.
    //   isLeftHanded ....... modo zurdos (cambia la clase del <body>).
    //   isTouchAddEnabled .. en móvil, si la pantalla está 'desbloqueada' para añadir/mover puntos.
    //   activeTab .......... pestaña activa del panel lateral: 'points' o 'segments'.
    //   isDraggingMarker ... evita que el clic del final de un arrastre añada un punto.
    //   _cursorMarker, _segmentMarkers, _minMaxMarkers .. marcadores auxiliares (distancia al cursor,
    //                       distancia por tramo, altitud máxima/mínima).
    //   circularManager, actionsManager .. gestores externos (se crean en init()).
    profile: "hiking-mountain",
    maxAlternatives: 0,
    applyOnlyToFuture: false,
    snapMaxMeters: 25,
    points: [],
    markers: [],
    routesList: [],
    currentRouteIndex: 0,
    currentRouteData: null,
    isGraphOpen: false,
    isLeftHanded: false,
    isTouchAddEnabled: false,
    activeTab: 'points',
    segments: [],
    //   Unión de tramos (ver 'Tramos unidos y fijados'): estado de la barra del panel Segmentos.
    segSelectMode: false,      // true = se pueden marcar tramos con casillas
    selectedSegs: new Set(),   // índices de tramos marcados
    mergeChoice: null,         // { from, to } cuando hay perfiles distintos y se espera elegir uno
    _mergeUndo: null,          // copia previa a la última unión (para 'Deshacer')
    isDraggingMarker: false,
    _cursorMarker: null,
    _segmentMarkers: [],
    _minMaxMarkers: [],
    circularManager: null,
    actionsManager: null,
    statsManager: null,   // modo Estadísticas y Análisis (route-stats-manager.js)

    // ------------------------------------------------------------------
    // SECCIÓN A: Inicio
    // ------------------------------------------------------------------
    // init(): punto de entrada. Se llama al cargar el DOM (última línea del archivo).
    // Prepara la interfaz, registra eventos y crea los gestores externos.
    init() {
        this.syncSavedMapUI();
        this.setupEvents();
        this.activateMapInteractions();
        this.setupGuideModalEvents();
        this.setupAttributionsModalEvents();
        this.setupChangelogModalEvents();
        this.checkAndShowChangelog();
        this.updateDefaultProfileStatus();
        this.setupAndroidBackButton();

        this.circularManager = new CircularRouteManager(this);
        this.actionsManager = new RouteActionsManager(this);
        this.actionsManager.init();

        // Estadísticas y Análisis de Ruta (pantalla dividida con edición congelada).
        if (typeof RouteStatsManager === 'function') {
            this.statsManager = new RouteStatsManager(this);
            document.getElementById('planner-stats-analysis-card')?.addEventListener('click', () => {
                document.getElementById('side-panel-planner-options')?.classList.remove('active');
                this.statsManager.open();
            });
        }

        // Fuerza un redimensionado del mapa tras el primer pintado (evita huecos si el contenedor cambió de tamaño).
        setTimeout(() => {
            if (map && typeof map.resize === 'function') map.resize();
        }, 150);

        // Eventos del propio mapa.
        if (map && typeof map.on === 'function') {
            // Los fallos de teselas externas se toleran: solo se avisa por consola.
            map.on('tileerror', (e) => {
                console.warn("Advertencia de tesela externa (tolerada):", e.url || "red");
            });

            map.on('error', (e) => {
                if (e && e.error && e.error.message && e.error.message.includes('tile')) {
                    console.warn("Advertencia: Fallo al cargar tesela externa en el mapa base:", e.error.message);
                }
            });

            // Al cambiar el estilo del mapa base MapLibre borra las capas: se repinta la ruta y los marcadores
            // (y se elimina la imagen de la flecha para que se vuelva a registrar).
            map.on('style.load', () => {
                setTimeout(() => {
                    if (map.hasImage && map.hasImage('route-svg-arrow')) {
                        map.removeImage('route-svg-arrow');
                    }
                    if (this.routesList.length > 0) {
                        this.paintAllRoutes();
                    }
                    if (this.points && this.points.length > 0) {
                        this.renderMarkers();
                    }
                    this.emit('map:style-loaded');
                }, 200);
            });

            // Reproyectar marcadores sobre la superficie cuando termine de cargar el relieve DEM 3D
            map.on('terrain', () => {
                if (this.markers && this.markers.length > 0) {
                    this.markers.forEach((m, i) => {
                        if (this.points[i]) m.setLngLat(this.points[i].coords);
                    });
                }
            });

            // Mientras se mueve el mapa se actualiza la línea de distancia desde el último punto hasta el centro.
            // Al terminar el movimiento se guarda centro y zoom para la próxima sesión.
            map.on('move', () => {
                this.updateDynamicCursorLine();
            });
            map.on('moveend', () => {
                this.updateDynamicCursorLine();
                const center = map.getCenter();
                localStorage.setItem('otromundo_last_center', JSON.stringify([center.lng, center.lat]));
                localStorage.setItem('otromundo_last_zoom', map.getZoom());
            });
        }
    },

    // ------------------------------------------------------------------
    // SECCIÓN B: Perfiles y ajuste a carretera (snap)
    // Un punto se 'pega' al camino más cercano consultando a BRouter, salvo en tramos
    // con perfil manual (línea recta), donde no se ajusta.
    // ------------------------------------------------------------------
    // Devuelve true si el perfil es 'manual-straight' (línea recta punto a punto, sin BRouter).
    isManualStraightProfile(profile) {
        return profile === "manual-straight";
    },

    // Decide si el punto número 'index' debe ajustarse a la carretera.
    // No se ajusta si el perfil es manual o si el tramo anterior o siguiente es manual.
    shouldSnapForPointIndex(index, fallbackProfile = this.profile) {
        if (this.isManualStraightProfile(fallbackProfile)) return false;

        if (Array.isArray(this.segments) && this.segments.length > 0 && typeof index === "number") {
            const prevSeg = this.segments[index - 1];
            const nextSeg = this.segments[index];
            if (
                (prevSeg && this.isManualStraightProfile(prevSeg.profile)) ||
                (nextSeg && this.isManualStraightProfile(nextSeg.profile))
            ) {
                return false;
            }
        }
        return true;
    },

    // Busca, entre las coordenadas de una traza, la más cercana a (lng, lat).
    // Devuelve { coords, distanceMeters } o null si no hay traza.
    findClosestCoordOnTrack(lng, lat, coordinates) {
        if (!Array.isArray(coordinates) || coordinates.length === 0) return null;

        let bestCoord = null;
        let bestDist = Infinity;

        for (let i = 0; i < coordinates.length; i++) {
            const pt = coordinates[i];
            if (!Array.isArray(pt) || pt.length < 2) continue;

            const d = this.haversine(lat, lng, pt[1], pt[0]);
            if (d < bestDist) {
                bestDist = d;
                bestCoord = pt;
            }
        }

        if (!bestCoord) return null;

        return {
            coords: bestCoord.length >= 3 ? [bestCoord[0], bestCoord[1], bestCoord[2]] : [bestCoord[0], bestCoord[1]],
            distanceMeters: Math.round(bestDist)
        };
    },

    // Pide a BRouter una ruta cortísima (unos 15-20 m) desde el punto para obtener un trozo de camino real cercano.
    // Sirve de referencia para el ajuste. Devuelve la lista de coordenadas o null.
    // (URL de BRouter: ver brouterUrl()).
    async queryBRouterShortProbe(lng, lat, profile) {
        const offsetLng = lng + 0.00015;
        const offsetLat = lat + 0.0001;
        const url = this.brouterUrl(`${lng},${lat}|${offsetLng},${offsetLat}`, profile);
        const res = await fetch(url);
        if (!res.ok) return null;
        const data = await res.json();
        const feature = data?.features?.[0];
        const coords = feature?.geometry?.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) return null;
        return coords;
    },

    // Intenta ajustar un punto a la carretera. Devuelve un objeto con:
    //   coords ......... coordenadas finales (ajustadas o las originales).
    //   snapped ........ true si se ajustó.
    //   skippedManual .. true si el perfil es manual y no se intentó.
    //   outOfRange ..... true si el camino más cercano está a más de maxMeters (punto 'fuera del camino').
    //   distanceMeters . distancia al camino más cercano (o null si no se pudo calcular).
    // Si referenceCoords existe, se usa como traza en vez de consultar a BRouter.
    // Ante cualquier error devuelve las coordenadas originales sin ajustar.
    async snapToRoadResult(lngLat, profile = this.profile, maxMeters = this.snapMaxMeters, referenceCoords = null) {
        const lng = Array.isArray(lngLat) ? lngLat[0] : lngLat.lng;
        const lat = Array.isArray(lngLat) ? lngLat[1] : lngLat.lat;
        const fallback = [lng, lat];

        if (this.isManualStraightProfile(profile)) {
            return {
                coords: fallback,
                snapped: false,
                skippedManual: true,
                outOfRange: false,
                distanceMeters: null
            };
        }

        try {
            let trackCoords = Array.isArray(referenceCoords) && referenceCoords.length >= 2
                ? referenceCoords
                : null;

            if (!trackCoords) {
                trackCoords = await this.queryBRouterShortProbe(lng, lat, profile);
            }

            if (!trackCoords || trackCoords.length < 2) {
                return {
                    coords: fallback,
                    snapped: false,
                    skippedManual: false,
                    outOfRange: false,
                    distanceMeters: null
                };
            }

            const closest = this.findClosestCoordOnTrack(lng, lat, trackCoords);
            if (!closest) {
                return {
                    coords: fallback,
                    snapped: false,
                    skippedManual: false,
                    outOfRange: false,
                    distanceMeters: null
                };
            }

            if (closest.distanceMeters <= maxMeters) {
                return {
                    coords: closest.coords,
                    snapped: true,
                    skippedManual: false,
                    outOfRange: false,
                    distanceMeters: closest.distanceMeters
                };
            }

            return {
                coords: fallback,
                snapped: false,
                skippedManual: false,
                outOfRange: true,
                distanceMeters: closest.distanceMeters
            };
        } catch (e) {
            return {
                coords: fallback,
                snapped: false,
                skippedManual: false,
                outOfRange: false,
                distanceMeters: null
            };
        }
    },

    // Versión simplificada de snapToRoadResult: devuelve solo las coordenadas.
    async snapToRoad(lngLat, profile = this.profile, maxMeters = this.snapMaxMeters, referenceCoords = null) {
        const result = await this.snapToRoadResult(lngLat, profile, maxMeters, referenceCoords);
        return result.coords;
    },

    // Recalcula el aviso 'fuera de rango' de cada punto: lo limpia en los puntos que ya no se ajustan (tramos manuales).
    refreshPointsOutOfRangeState() {
        if (!Array.isArray(this.points)) return;

        this.points.forEach((pt, idx) => {
            const segProfile = this.segments[idx]?.profile || this.segments[idx - 1]?.profile || this.profile;
            if (!this.shouldSnapForPointIndex(idx, segProfile)) {
                pt.outOfRange = false;
            }
        });
    },

    // Marca en el panel de mapas el radio del estilo guardado en localStorage.
    syncSavedMapUI() {
        const currentSavedStyle = localStorage.getItem('otromundo_style') || 'styles/otromundo.json';
        const radioToSelect = document.querySelector(`input[name="basemap"][value="${currentSavedStyle}"]`);
        if (radioToSelect) {
            radioToSelect.checked = true;
        }
    },

    // ------------------------------------------------------------------
    // SECCIÓN C: Eventos de la interfaz
    // setupEvents() conecta todos los botones y paneles del HTML. Cada bloque va
    // separado por un comentario; si cambia un id en el HTML hay que cambiarlo aquí.
    // ------------------------------------------------------------------
    // setupEvents(): registra los eventos de los paneles laterales, botones y controles.
    setupEvents() {
        // --- Panel de mapas base: abrir/cerrar y cambiar de estilo ---
        const btnMap = document.getElementById("planner-btn-map");
        const mapsDrawer = document.getElementById("side-panel-maps");
        const closeMaps = document.getElementById("btn-close-maps-drawer");

        btnMap?.addEventListener("click", () => mapsDrawer?.classList.add("active"));
        closeMaps?.addEventListener("click", () => mapsDrawer?.classList.remove("active"));

        // Al elegir un mapa base: se borra la ruta pintada, se guarda la elección y se carga el estilo JSON.
        // Si falla la descarga del JSON se intenta pasar la URL directamente a MapLibre.
        document.querySelectorAll('input[name="basemap"]').forEach(radio => {
            radio.addEventListener("change", (e) => {
                const targetStyle = e.target.value;
                this.clearRoute();
                localStorage.setItem('otromundo_style', targetStyle);

                fetch(targetStyle)
                    .then(res => res.json())
                    .then(styleJSON => {
                        if (map) {
                            map.setStyle(styleJSON, { diff: false });
                        }
                    })
                    .catch(err => {
                        console.error("Error al cargar el estilo JSON:", err);
                        if (map) map.setStyle(targetStyle, { diff: false });
                    });

                mapsDrawer?.classList.remove("active");
            });
        });

        // ==========================================
        // PANEL DE PERFILES DE ENRUTAMIENTO (CON VALIDACIÓN ✓ Y ACORDEONES)
        // ==========================================
        const btnProfiles = document.getElementById("planner-btn-profiles");
        const profilesDrawer = document.getElementById("side-panel-profiles");
        const closeProfiles = document.getElementById("btn-close-profiles-drawer");
        const validateProfiles = document.getElementById("btn-validate-profiles-drawer");
        const warningBox = document.getElementById("profile-overwrite-warning");

        // syncProfileRadiosAndAccordions(valor): marca como activo el radio del perfil indicado y resalta
        // su grupo; si el perfil está dentro de un acordeón de variantes, lo deja abierto.
    const syncProfileRadiosAndAccordions = (activeValue) => {
    document.querySelectorAll('input[name="brouter-profile"]').forEach(r => {
        r.checked = (r.value === activeValue);
    });

    document.querySelectorAll('.profile-group').forEach(group => {
        const headerRadio = group.querySelector('.profile-main-label input[name="brouter-profile"]');
        const variantLabels = Array.from(group.querySelectorAll('.profile-variant-label'));
        const acc = group.querySelector('.profile-accordion-content');

        const matchesHeader = Boolean(headerRadio && headerRadio.value === activeValue);
        let matchedVariantLabel = null;

        variantLabels.forEach(lbl => {
            const vRadio = lbl.querySelector('input[name="brouter-profile"]');
            const isMatch = Boolean(vRadio && vRadio.value === activeValue);
            lbl.classList.toggle('is-active', isMatch);
            if (isMatch) matchedVariantLabel = lbl;
        });

        const isGroupActive = matchesHeader || Boolean(matchedVariantLabel);
        group.classList.toggle('is-active', isGroupActive);

        if (acc && matchedVariantLabel) {
            acc.style.display = 'flex';
        }
    });

    document.querySelectorAll('.profile-manual-row').forEach(manualRow => {
        const mRadio = manualRow.querySelector('input[name="brouter-profile"]');
        manualRow.classList.toggle('is-active', Boolean(mRadio && mRadio.value === activeValue));
    });
};


        // Muestra u oculta el aviso de 'se sobrescribirán los perfiles de los tramos' según applyOnlyToFuture.
        const updateProfileWarningVisibility = () => {
            if (!warningBox) return;
            warningBox.style.display = this.applyOnlyToFuture ? "none" : "block";
        };

        // Delegación de eventos (se registra una sola vez): despliega/pliega los acordeones de perfiles
        // y sincroniza los radios cuando el usuario cambia de perfil.
        if (!this._accordionDelegationBound) {
            this._accordionDelegationBound = true;
            document.addEventListener('click', (e) => {
                const btn = e.target.closest('.profile-accordion-toggle');
                if (!btn) return;
                e.preventDefault();
                e.stopPropagation();

                const targetId = btn.dataset.target;
                const acc = targetId ? document.getElementById(targetId) : null;
                if (!acc) return;

                const isOpen = acc.style.display === 'flex';
                acc.style.display = isOpen ? 'none' : 'flex';
            });

            document.addEventListener('change', (e) => {
                const target = e.target;
                if (!target || target.name !== 'brouter-profile') return;
                syncProfileRadiosAndAccordions(target.value);
            });
        }

        // Abrir el panel de perfiles (muestra el perfil activo).
        btnProfiles?.addEventListener("click", () => {
            syncProfileRadiosAndAccordions(this.profile);
            updateProfileWarningVisibility();
            profilesDrawer?.classList.add("active");
        });

        // Cerrar el panel de perfiles sin guardar (restaura la selección al perfil activo).
        closeProfiles?.addEventListener("click", () => {
            syncProfileRadiosAndAccordions(this.profile);
            profilesDrawer?.classList.remove("active");
        });

        // Botón ✓ de validar: aplica el perfil elegido.
        //   - 'Solo tramos futuros': únicamente cambia el perfil por defecto.
        //   - Si no: cambia el perfil de todos los tramos y recalcula la ruta.
        validateProfiles?.addEventListener("click", () => {
            const selectedRadio = document.querySelector('input[name="brouter-profile"]:checked');
            const newProfile = selectedRadio ? selectedRadio.value : this.profile;
            // routing-engine.js aplica la pestaña elegida (motor) en fase de captura, antes de este manejador
            const engineChanged = Boolean(window.RoutingEngine && window.RoutingEngine.consumeEngineChanged());

            this.profile = newProfile;
            this.updateDefaultProfileStatus();

            if (this.applyOnlyToFuture) {
                this.refreshPointsOutOfRangeState();
                this.renderMarkers();
                if (engineChanged && this.points.length >= 2) {
                    this.showToast("Motor de rutas cambiado: recalculando...");
                    this.calcularRutaBRouter();
                } else {
                    this.showToast(`Próximo tramo: ${newProfile}`);
                }
            } else {
                this.segments.forEach(seg => {
                    seg.profile = this.profile;
                });
                this.refreshPointsOutOfRangeState();
                this.renderMarkers();
                if (this.points.length >= 2) {
                    this.showToast("Recalculando ruta con nuevo perfil...");
                    this.calcularRutaBRouter();
                } else {
                    this.showToast(`Perfil activo: ${newProfile}`);
                }
            }

            profilesDrawer?.classList.remove("active");
        });

        // Interruptor 'aplicar solo a tramos futuros' (opción del panel de opciones).
        const optFuture = document.getElementById("opt-btn-apply-future");
        const toggleFuture = document.getElementById("toggle-apply-future-mode");
        optFuture?.addEventListener("click", () => {
            this.applyOnlyToFuture = !this.applyOnlyToFuture;
            if (toggleFuture) toggleFuture.checked = this.applyOnlyToFuture;
            updateProfileWarningVisibility();
            this.showToast(this.applyOnlyToFuture ? "Perfil futuro activado" : "Perfil global activado");
        });

        // Tarjeta de 'Ruta circular': delega en CircularRouteManager (otro archivo).
        const circularCard = document.getElementById('planner-circular-route-card');
        circularCard?.addEventListener('click', () => {
            if (this.circularManager) {
                this.circularManager.startSelection();
            }
        });

        // Selector de nº de rutas alternativas: guarda el valor y recalcula si ya hay ruta.
        document.querySelectorAll('input[name="brouter-alternatives"]').forEach(radio => {
            radio.addEventListener("change", (e) => {
                this.maxAlternatives = parseInt(e.target.value, 10);
                if (this.points.length >= 2) this.calcularRutaBRouter();
            });
        });

        // --- Panel de opciones: abrir/cerrar ---
        const btnOptions = document.getElementById("planner-btn-options");
        const optionsDrawer = document.getElementById("side-panel-planner-options");
        const closeOptions = document.getElementById("btn-close-planner-options-drawer");

        btnOptions?.addEventListener("click", () => optionsDrawer?.classList.add("active"));
        closeOptions?.addEventListener("click", () => optionsDrawer?.classList.remove("active"));

        // --- Panel de lista de puntos/tramos: abrir/cerrar ---
        const btnList = document.getElementById("btn-planner-list");
        const pointsDrawer = document.getElementById("side-panel-points-list");
        const closePoints = document.getElementById("btn-close-points-drawer");

        btnList?.addEventListener("click", () => {
            pointsDrawer?.classList.add("active");
            this.renderActiveDrawerTab();
        });
        closePoints?.addEventListener("click", () => pointsDrawer?.classList.remove("active"));

        // Pestañas del panel: 'Puntos' y 'Tramos' (cambian activeTab y repintan la lista).
        const tabPointsBtn = document.getElementById("tab-btn-points");
        const tabSegmentsBtn = document.getElementById("tab-btn-segments");

        tabPointsBtn?.addEventListener("click", () => {
            this.activeTab = 'points';
            tabPointsBtn.style.background = "#00e5ff";
            tabPointsBtn.style.color = "#121212";
            tabSegmentsBtn.style.background = "transparent";
            tabSegmentsBtn.style.color = "#aaa";
            this.renderPointsListDrawer();
        });

        tabSegmentsBtn?.addEventListener("click", () => {
            this.activeTab = 'segments';
            tabSegmentsBtn.style.background = "#00e5ff";
            tabSegmentsBtn.style.color = "#121212";
            tabPointsBtn.style.background = "transparent";
            tabPointsBtn.style.color = "#aaa";
            this.renderSegmentsListDrawer();
        });

        // Modo zurdos: alterna la clase del <body> ('left-handed' / 'right-handed'); el CSS recoloca los botones.
        const optLefty = document.getElementById("opt-btn-lefty");
        const toggleLefty = document.getElementById("toggle-lefty-mode");
        optLefty?.addEventListener("click", () => {
            this.isLeftHanded = !this.isLeftHanded;
            if (toggleLefty) toggleLefty.checked = this.isLeftHanded;
            document.body.className = this.isLeftHanded ? "left-handed" : "right-handed";
        });

        // Botón de alternar entre rutas alternativas.
        const btnAltSwitcher = document.getElementById("planner-alt-switcher");
        btnAltSwitcher?.addEventListener("click", () => this.cycleAlternativeRoute());

        // Botón '+' (añadir punto en el centro del mapa). Si se está eligiendo el inicio de una ruta circular,
        // el clic va al gestor circular en lugar de añadir un punto.
        const btnAdd = document.getElementById("planner-btn-add");
        btnAdd?.addEventListener("click", (e) => {
            e.stopPropagation();
            e.preventDefault();

            if (map) {
                const center = map.getCenter();
                if (this.circularManager && this.circularManager.isSelectingStart) {
                    this.circularManager.handleMapClick(center);
                } else if (!this.isTouchAddEnabled) {
                    this.showToast("Edición bloqueada: pulsa el candado para editar");
                } else {
                    this.addPoint([center.lng, center.lat], "Punto Central");
                }
            }
        });

        // Botón 'quitar último punto'.
        document.getElementById("planner-btn-remove")?.addEventListener("click", () => {
            if (!this.isTouchAddEnabled) {
                this.showToast("Edición bloqueada: pulsa el candado para editar");
                return;
            }
            if (this.points.length > 0) this.removePoint(this.points.length - 1);
        });

        // Botones de limpiar/cancelar (borran toda la planificación) y de GPS.
        document.getElementById("planner-btn-clear")?.addEventListener("click", () => this.clearAllPoints());
        document.getElementById("planner-btn-cancel")?.addEventListener("click", () => this.clearAllPoints());
        document.getElementById("planner-btn-gps")?.addEventListener("click", () => geolocateControl?.trigger());

        // Botón para mostrar/ocultar la gráfica de elevación.
        document.getElementById("btn-planner-graph")?.addEventListener("click", () => this.toggleGraph());

        // Botones de zoom + y -.
        document.getElementById("btn-planner-zoomin")?.addEventListener("click", () => map?.zoomIn());
        document.getElementById("btn-planner-zoomout")?.addEventListener("click", () => map?.zoomOut());

        // Candado de edición (móvil y escritorio): desbloqueado = clics/toques añaden y mueven puntos; bloqueado = solo navegar.
        // Al cambiar se actualiza si los marcadores se pueden arrastrar.
        const btnTouchLock = document.getElementById("planner-btn-touch-lock");
        const lockIcon = document.getElementById("planner-lock-icon");

        btnTouchLock?.addEventListener("click", () => {
            this.setEditUnlocked(!this.isTouchAddEnabled);
        });

        // Estado inicial: la edición arranca BLOQUEADA (icono, cursor y marcadores).
        this.setEditUnlocked(false, true);
    },

    // ------------------------------------------------------------------
    // Modales: guía rápida, atribuciones y novedades
    // Los tres funcionan igual: abrir (carga contenido + cierra el panel de opciones),
    // cerrar con el botón o pulsando fuera del cuadro.
    // ------------------------------------------------------------------
    // Eventos del modal de GUÍA RÁPIDA (contenido en window.PLANNER_GUIDE_DATA).
    setupGuideModalEvents() {
        const card = document.getElementById("planner-quick-guide-card");
        const modal = document.getElementById("planner-guide-modal");
        const closeBtn = document.getElementById("btn-close-guide-modal");
        const optionsDrawer = document.getElementById("side-panel-planner-options");

        card?.addEventListener("click", () => {
            this.loadGuideContent();
            if (modal) modal.style.display = "flex";
            if (optionsDrawer) optionsDrawer.classList.remove("active");
        });

        closeBtn?.addEventListener("click", () => {
            if (modal) modal.style.display = "none";
        });

        modal?.addEventListener("click", (e) => {
            if (e.target === modal) modal.style.display = "none";
        });
    },

    // Eventos del modal de ATRIBUCIONES (contenido en window.PLANNER_ATTRIBUTIONS_DATA).
    setupAttributionsModalEvents() {
        const modal = document.getElementById("planner-attributions-modal");
        const openBtn = document.getElementById("btn-open-attributions");
        const closeBtn = document.getElementById("btn-close-attributions-modal");
        const optionsDrawer = document.getElementById("side-panel-planner-options");

        openBtn?.addEventListener("click", () => {
            this.loadAttributionsContent();
            if (modal) modal.style.display = "flex";
            if (optionsDrawer) optionsDrawer.classList.remove("active");
        });

        closeBtn?.addEventListener("click", () => {
            if (modal) modal.style.display = "none";
        });

        modal?.addEventListener("click", (e) => {
            if (e.target === modal) modal.style.display = "none";
        });
    },

    // Eventos del modal de NOVEDADES / changelog (contenido en window.PLANNER_CHANGELOG_DATA).
    setupChangelogModalEvents() {
        const modal = document.getElementById("planner-changelog-modal");
        const openBtn = document.getElementById("btn-open-changelog");
        const closeBtn = document.getElementById("btn-close-changelog-modal");
        const optionsDrawer = document.getElementById("side-panel-planner-options");

        openBtn?.addEventListener("click", () => {
            this.loadChangelogContent();
            if (modal) modal.style.display = "flex";
            if (optionsDrawer) optionsDrawer.classList.remove("active");
        });

        closeBtn?.addEventListener("click", () => {
            if (modal) modal.style.display = "none";
        });

        modal?.addEventListener("click", (e) => {
            if (e.target === modal) modal.style.display = "none";
        });
    },

    // Rellena el modal de novedades desde window.PLANNER_CHANGELOG_DATA (título, versión y secciones).
    // Cada sección puede ser un encabezado (isHeader) o una tarjeta con icono, título y descripción.
    loadChangelogContent() {
        const contentContainer = document.getElementById("changelog-modal-content");
        const titleEl = document.getElementById("changelog-modal-title");
        if (!contentContainer) return;

        const data = window.PLANNER_CHANGELOG_DATA;
        if (!data) return;

        if (titleEl && data.title) titleEl.innerText = `${data.title} (${data.version})`;

        contentContainer.innerHTML = "";
        data.sections.forEach(sec => {
            const item = document.createElement("div");

            if (sec.isHeader) {
                item.style.cssText = `
                    font-weight: bold; color: #00e5ff; font-size: 0.95rem; 
                    margin-top: 14px; margin-bottom: -2px; padding-bottom: 6px;
                    border-bottom: 1px solid rgba(0,229,255,0.3); font-family: sans-serif;
                    display: flex; align-items: center; gap: 8px;
                `;
                item.innerHTML = `
                    <img src="${sec.icon}" width="16" height="16" style="filter: brightness(0) saturate(100%) invert(77%);" alt="${sec.title}">
                    <span>${sec.title}</span>
                `;
            } else {
                item.style.cssText = `
                    display: flex; gap: 14px; align-items: flex-start;
                    background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06);
                    border-radius: 10px; padding: 12px;
                `;
                item.innerHTML = `
                    <div style="background: rgba(0,229,255,0.1); border-radius: 8px; padding: 8px; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <img src="${sec.icon}" width="20" height="20" style="filter: brightness(0) saturate(100%) invert(77%);" alt="${sec.title}">
                    </div>
                    <div>
                        <div style="font-weight: bold; color: #00e5ff; margin-bottom: 4px; font-size: 0.9rem;">${sec.title}</div>
                        <div style="color: #ccc; font-size: 0.82rem; line-height: 1.4;">${sec.desc}</div>
                    </div>
                `;
            }
            contentContainer.appendChild(item);
        });
    },

    // Al arrancar: si la versión de novedades es distinta de la última vista, abre el modal y guarda la versión.
    checkAndShowChangelog() {
        const data = window.PLANNER_CHANGELOG_DATA;
        if (!data) return;

        const lastSeenVersion = localStorage.getItem('otromundo_last_seen_version');
        if (lastSeenVersion !== data.version) {
            this.loadChangelogContent();
            const modal = document.getElementById("planner-changelog-modal");
            if (modal) {
                modal.style.display = "flex";
                localStorage.setItem('otromundo_last_seen_version', data.version);
            }
        }
    },

    // Botón 'atrás' de Android: al pulsarlo una vez avisa; si se pulsa de nuevo en menos de 2 s, sale de la página.
    setupAndroidBackButton() {
        let lastBackPressTime = 0;
        const BACK_PRESS_INTERVAL = 2000;

        window.history.pushState({ page: 'planner' }, '', window.location.href);

        window.addEventListener('popstate', () => {
            // En modo análisis, 'atrás' vuelve a la edición en lugar de salir de la app.
            if (this.statsManager && this.statsManager.isOpen) {
                this.statsManager.close();
                window.history.pushState({ page: 'planner' }, '', window.location.href);
                return;
            }
            const now = Date.now();

            if (now - lastBackPressTime < BACK_PRESS_INTERVAL) {
                window.history.back();
            } else {
                lastBackPressTime = now;
                this.showToast("Pulsa otra vez para salir de la aplicación");
                window.history.pushState({ page: 'planner' }, '', window.location.href);
            }
        });
    },

    // Rellena el modal de la guía rápida desde window.PLANNER_GUIDE_DATA (solo la primera vez: usa dataset.loaded).
    loadGuideContent() {
        const contentContainer = document.getElementById("guide-modal-content");
        const titleEl = document.getElementById("guide-modal-title");
        if (!contentContainer) return;

        if (contentContainer.dataset.loaded === "true") return;

        const data = window.PLANNER_GUIDE_DATA;
        if (!data) return;

        if (titleEl && data.title) titleEl.innerText = data.title;

        contentContainer.innerHTML = "";
        data.sections.forEach(sec => {
            const item = document.createElement("div");

            if (sec.isHeader) {
                item.style.cssText = `
                    font-weight: bold; color: #00e5ff; font-size: 0.95rem; 
                    margin-top: 14px; margin-bottom: -2px; padding-bottom: 6px;
                    border-bottom: 1px solid rgba(0,229,255,0.3); font-family: sans-serif;
                    display: flex; align-items: center; gap: 8px;
                `;
                item.innerHTML = `
                    <img src="${sec.icon}" width="16" height="16" style="filter: brightness(0) saturate(100%) invert(77%);" alt="${sec.title}">
                    <span>${sec.title}</span>
                `;
            } else {
                item.style.cssText = `
                    display: flex; gap: 14px; align-items: flex-start;
                    background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06);
                    border-radius: 10px; padding: 12px;
                `;
                item.innerHTML = `
                    <div style="background: rgba(0,229,255,0.1); border-radius: 8px; padding: 8px; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                        <img src="${sec.icon}" width="20" height="20" style="filter: brightness(0) saturate(100%) invert(77%);" alt="${sec.title}">
                    </div>
                    <div>
                        <div style="font-weight: bold; color: #00e5ff; margin-bottom: 4px; font-size: 0.9rem;">${sec.title}</div>
                        <div style="color: #ccc; font-size: 0.82rem; line-height: 1.4;">${sec.desc}</div>
                    </div>
                `;
            }
            contentContainer.appendChild(item);
        });

        contentContainer.dataset.loaded = "true";
    },

    // Rellena el modal de atribuciones desde window.PLANNER_ATTRIBUTIONS_DATA (solo la primera vez).
    // Cada entrada puede llevar un enlace (link + linkText).
    loadAttributionsContent() {
        const contentContainer = document.getElementById("attributions-modal-content");
        const titleEl = document.getElementById("attributions-modal-title");
        if (!contentContainer) return;

        if (contentContainer.dataset.loaded === "true") return;

        const data = window.PLANNER_ATTRIBUTIONS_DATA;
        if (!data) return;

        if (titleEl && data.title) titleEl.innerText = data.title;

        contentContainer.innerHTML = "";
        data.sections.forEach(sec => {
            const item = document.createElement("div");
            item.style.cssText = `
                display: flex; gap: 14px; align-items: flex-start;
                background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06);
                border-radius: 10px; padding: 12px;
            `;

            let linkHtml = "";
            if (sec.link && sec.linkText) {
                linkHtml = `<div style="margin-top: 6px;"><a href="${sec.link}" target="_blank" rel="noopener noreferrer" style="color: #00e5ff; font-size: 0.78rem; text-decoration: underline;">${sec.linkText}</a></div>`;
            }

            item.innerHTML = `
                <div style="background: rgba(0,229,255,0.1); border-radius: 8px; padding: 8px; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                    <img src="${sec.icon}" width="20" height="20" style="filter: brightness(0) saturate(100%) invert(77%);" alt="${sec.title}">
                </div>
                <div style="flex: 1; min-width: 0;">
                    <div style="font-weight: bold; color: #00e5ff; margin-bottom: 4px; font-size: 0.9rem;">${sec.title}</div>
                    <div style="color: #ccc; font-size: 0.82rem; line-height: 1.4;">${sec.desc}</div>
                    ${linkHtml}
                </div>
            `;
            contentContainer.appendChild(item);
        });

        contentContainer.dataset.loaded = "true";
    },

    // ------------------------------------------------------------------
    // SECCIÓN D: Interacción con el mapa
    // Clic, clic derecho, teclado y pulsación larga. Todo requiere que el panel del
    // planificador (route-planner-bottom-panel) esté visible.
    // ------------------------------------------------------------------
    // activateMapInteractions(): registra los gestos del usuario sobre el mapa.
    activateMapInteractions() {
        if (!map || typeof map.on !== 'function') return;

        // En escritorio (puntero preciso) el cursor es una cruz y se puede añadir con un clic. En móvil hace falta
        // desbloquear la pantalla con el candado (isTouchAddEnabled).
        const mapContainer = map.getContainer();
        this.updateMapCursor();

        // Guarda la última posición del ratón para añadir puntos con la barra espaciadora.
        let lastMouseLngLat = null;
        map.on('mousemove', (e) => {
            lastMouseLngLat = e.lngLat;
        });
        mapContainer.addEventListener('mouseleave', () => {
            lastMouseLngLat = null;
        });

        // Clic izquierdo: añade un punto (o elige el inicio de una ruta circular). Se ignora justo tras arrastrar un marcador.
        map.on('click', (e) => {
            if (this.statsManager && this.statsManager.isOpen) return; // edición congelada en modo análisis
            if (this.circularManager && this.circularManager.isSelectingStart) {
                this.circularManager.handleMapClick(e.lngLat);
                return;
            }

            if (this.isDraggingMarker) return;

            if (!this.isTouchAddEnabled) return; // edición bloqueada: el clic solo navega

            const panel = document.getElementById("route-planner-bottom-panel");
            if (!panel || panel.style.display === "none") return;

            this.addPoint([e.lngLat.lng, e.lngLat.lat], "Punto");
        });

        // Clic derecho: inserta un punto intermedio en el tramo más cercano.
        map.on('contextmenu', (e) => {
            if (this.statsManager && this.statsManager.isOpen) return; // edición congelada en modo análisis
            if (!this.isTouchAddEnabled) return; // edición bloqueada
            const panel = document.getElementById("route-planner-bottom-panel");
            if (!panel || panel.style.display === "none") return;
            this.insertIntermediatePoint(e.lngLat);
        });

        // Atajos de teclado (se ignoran si se escribe en un campo de texto):
        //   Espacio ...... añade un punto en la posición del ratón (o en el centro del mapa).
        //   Ctrl/Cmd + Z . elimina el último punto.
        document.addEventListener('keydown', (e) => {
            if (this.statsManager && this.statsManager.isOpen) return; // edición congelada en modo análisis
            const activeTag = document.activeElement?.tagName;
            if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;

            const panel = document.getElementById("route-planner-bottom-panel");
            if (!panel || panel.style.display === "none") return;

            // Con la edición bloqueada se respetan los atajos, salvo elegir el inicio de una ruta circular.
            const selectingStart = this.circularManager && this.circularManager.isSelectingStart;
            if (!this.isTouchAddEnabled && !(e.code === 'Space' && selectingStart)) return;

            if (e.code === 'Space') {
                e.preventDefault();
                const targetCoords = lastMouseLngLat ?
                    [lastMouseLngLat.lng, lastMouseLngLat.lat] :
                    [map.getCenter().lng, map.getCenter().lat];

                if (this.circularManager && this.circularManager.isSelectingStart) {
                    this.circularManager.handleMapClick({ lng: targetCoords[0], lat: targetCoords[1] });
                } else {
                    this.addPoint(targetCoords, "Punto");
                }
            } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !window.PlannerUndo) {
                // Con planner-undo.js cargado, Ctrl+Z lo gestiona ese módulo (deshacer completo)
                e.preventDefault();
                if (this.points.length > 0) this.removePoint(this.points.length - 1);
            }
        });

        // Pulsación larga en móvil (600 ms, solo con la pantalla desbloqueada): inserta un punto intermedio.
        // Se cancela si el dedo se mueve más de 12 px o se levanta antes.
        let touchTimer = null;
        let startTouchCoord = null;

        mapContainer.addEventListener('touchstart', (e) => {
            if (this.statsManager && this.statsManager.isOpen) return; // edición congelada en modo análisis
            if (!this.isTouchAddEnabled) return;
            if (e.target && e.target.closest && e.target.closest('.om-seg-handle')) return; // el tirador de inserción tiene su propio arrastre
            const panel = document.getElementById("route-planner-bottom-panel");
            if (!panel || panel.style.display === "none" || e.touches.length !== 1) return;

            const touch = e.touches[0];
            startTouchCoord = { x: touch.clientX, y: touch.clientY };

            clearTimeout(touchTimer);
            touchTimer = setTimeout(() => {
                const rect = mapContainer.getBoundingClientRect();
                const point = [startTouchCoord.x - rect.left, startTouchCoord.y - rect.top];
                const lngLat = map.unproject(point);

                if (navigator.vibrate) navigator.vibrate(50);
                this.insertIntermediatePoint(lngLat);
                startTouchCoord = null;
            }, 600);
        }, { passive: true });

        mapContainer.addEventListener('touchmove', (e) => {
            if (!startTouchCoord || e.touches.length !== 1) return;
            const touch = e.touches[0];
            const dx = touch.clientX - startTouchCoord.x;
            const dy = touch.clientY - startTouchCoord.y;
            if (Math.abs(dx) > 12 || Math.abs(dy) > 12) {
                clearTimeout(touchTimer);
                startTouchCoord = null;
            }
        }, { passive: true });

        mapContainer.addEventListener('touchend', () => {
            clearTimeout(touchTimer);
            startTouchCoord = null;
        }, { passive: true });
    },

    // ------------------------------------------------------------------
    // SECCIÓN E: Gestión de puntos y tramos
    // points y segments deben mantenerse sincronizados: siempre hay (puntos - 1) tramos.
    // syncSegmentsArray() se encarga de ello tras cualquier cambio.
    // ------------------------------------------------------------------
    // Inserta un punto en medio de la ruta: busca el tramo cuyo punto medio esté más cerca del clic (o usa 'segIndex' si se
    // indica, como hace el tirador de inserción), hereda el perfil de ese tramo y recalcula. El punto aparece al instante en
    // las coordenadas indicadas; el motor de rutas lo ajusta a la vía al calcular y después snapPointsToTrace() pega el
    // marcador a la traza (sin peticiones extra). Con menos de 2 puntos solo añade un punto.
    insertIntermediatePoint(lngLat, segIndex) {
        if (this.statsManager && this.statsManager.isOpen) return; // edición congelada en modo análisis
        if (this.points.length < 2) {
            this.addPoint([lngLat.lng, lngLat.lat], "Punto");
            return;
        }
        
        let insertIndex = 1;
        let minDst = Infinity;
        
        if (Number.isInteger(segIndex) && segIndex >= 0 && segIndex < this.points.length - 1) {
            insertIndex = segIndex + 1; // tramo indicado (tirador de inserción)
            minDst = 0;
        }
        for (let i = 0; i < this.points.length - 1 && minDst !== 0; i++) {
            const pA = this.points[i].coords;
            const pB = this.points[i + 1].coords;
            const midLat = (pA[1] + pB[1]) / 2;
            const midLng = (pA[0] + pB[0]) / 2;
            const d = this.haversine(lngLat.lat, lngLat.lng, midLat, midLng);
            
            if (d < minDst) {
                minDst = d;
                insertIndex = i + 1;
            }
        }
        
        const inheritedProfile = (this.segments[insertIndex - 1] && this.segments[insertIndex - 1].profile) ?
            this.segments[insertIndex - 1].profile :
            this.profile;
        
        const rawCoords = [lngLat.lng, lngLat.lat];
        
        this.points.splice(insertIndex, 0, {
            coords: rawCoords,
            name: "",
            isCustomName: false,
            outOfRange: false
        });
        
        this.segments.splice(insertIndex - 1, 0, {
            name: `Tramo ${insertIndex}`,
            color: '#00e5ff',
            profile: inheritedProfile
        });
        
        this.syncSegmentsArray();
        this.refreshAutoPointNames();
        this.refreshPointsOutOfRangeState();
        this.renderMarkers();
        this.renderActiveDrawerTab();
        
        this.showToast("Punto intermedio insertado");
        this.calcularRutaBRouter();
    },

    // ¿Los tramos (segments[i].coordinates) describen exactamente la ruta 'route'? Solo es así cuando se calculó por
    // tramos (modo B): cada tramo trae su traza y, unidas (sin repetir el punto de enlace), igualan la ruta.
    // Con alternativas (modo A) los tramos no tienen traza, y entonces la ruta se dibuja entera.
    segmentsMatchRoute(route) {
        const coords = route && route.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) return false;
        const n = this.points.length - 1;
        if (n < 1 || this.segments.length < n) return false;

        let total = 0;
        for (let i = 0; i < n; i++) {
            const c = this.segments[i] && this.segments[i].coordinates;
            if (!Array.isArray(c) || c.length < 2) return false;
            total += c.length - (i > 0 ? 1 : 0);
        }
        if (total !== coords.length) return false;

        const same = (a, b) => Array.isArray(a) && Array.isArray(b) && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
        const first = this.segments[0].coordinates;
        const last = this.segments[n - 1].coordinates;
        return same(first[0], coords[0]) && same(last[last.length - 1], coords[coords.length - 1]);
    },

    // Mantiene segments sincronizado con points: crea tramos que falten (heredando color y perfil actual)
    // o recorta los que sobren.
    syncSegmentsArray() {
        const expectedCount = Math.max(0, this.points.length - 1);

        while (this.segments.length < expectedCount) {
            const idx = this.segments.length + 1;
            const lastColor = this.segments.length > 0 ? this.segments[this.segments.length - 1].color : '#00e5ff';
            this.segments.push({
                name: `Tramo ${idx}`,
                color: lastColor,
                profile: this.profile
            });
        }

        if (this.segments.length > expectedCount) {
            this.segments = this.segments.slice(0, expectedCount);
        }
    },

    // Lista de perfiles agrupados (selector de cada tramo y de la barra de unión), derivada de OTROMUNDO_PROFILES.
    // Con el motor alternativo activo devuelve los perfiles propios de OpenRouteService.
    getProfileGroups() {
        const P = window.OTROMUNDO_PROFILES;
        return P.groupsFor(this.currentEngine()).map(g => ({
            label: g.label,
            options: g.options.map(o => ({ value: o.value, label: o.label }))
        }));
    },

    // ------------------------------------------------------------------
    // Bus de eventos ligero (ver cabecera del archivo)
    // ------------------------------------------------------------------
    _listeners: {},
    on(event, fn) {
        if (typeof fn !== "function") return () => {};
        (this._listeners[event] = this._listeners[event] || []).push(fn);
        return () => this.off(event, fn);
    },
    off(event, fn) {
        const list = this._listeners[event];
        if (list) this._listeners[event] = list.filter(f => f !== fn);
    },
    emit(event, payload) {
        (this._listeners[event] || []).slice().forEach(fn => {
            try { fn(payload); } catch (err) { console.error(`RoutePlanner: error en un oyente de '${event}':`, err); }
        });
    },

    // URL única de BRouter. 'lonlats' = "lng,lat|lng,lat|..." . Siempre pide indicaciones de giro (modo 6) salvo { turns:false }.
    brouterUrl(lonlats, profile, altIdx = 0, { turns = true } = {}) {
        return `https://brouter.de/brouter?lonlats=${lonlats}&profile=${profile}&alternativeidx=${altIdx}` +
            (turns ? "&turnInstructionMode=6" : "") + "&format=geojson" +
            (window.AvoidZones ? window.AvoidZones.brouterParams() : "");
    },
    // Firma de las zonas a evitar activas ('' si no hay): se añade a la clave de la caché de tramos
    zoneSig() {
        return window.AvoidZones ? window.AvoidZones.signature() : "";
    },

    // Nombre legible de un perfil (para el selector de la unión). Si no está en la lista se devuelve tal cual.
    getProfileLabel(value) {
        if (value === 'original-track') return 'Track original';
        const reg = window.OTROMUNDO_PROFILES.get(value);
        if (reg && reg.label) return reg.label; // vale para perfiles de cualquiera de los dos motores
        for (const g of this.getProfileGroups()) {
            const o = g.options.find(x => x.value === value);
            if (o) return o.label;
        }
        return value;
    },

    // ------------------------------------------------------------------
    // Tramos unidos y fijados
    // ------------------------------------------------------------------
    // Al unir tramos contiguos el resultado es UN tramo 'fijado' (locked) que conserva la geometría que ya tenían:
    //   coordinates ..... traza concatenada (sin repetir el vértice de empalme)
    //   voiceHints ...... indicaciones con los índices ya desplazados a la traza unida
    //   travelTime ...... suma de tiempos de BRouter de los tramos unidos (0 = se estima por distancia)
    //   merged / locked . true
    //   lockedFrom/To ... extremos [lng, lat] en el momento de unir
    //   lockedProfile ... perfil en el momento de unir
    // Un tramo está fijado SOLO mientras sus extremos y su perfil sigan siendo los de la unión (isSegmentLocked):
    // si se mueve un extremo o se cambia el perfil deja de estarlo y se recalcula con BRouter con normalidad.
    // No hay que "limpiar" nada al arrastrar puntos: la comprobación se hace en cada cálculo.
    _sameXY(a, b) {
        return Array.isArray(a) && Array.isArray(b) && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
    },

    _segmentLockShape(seg) {
        return !!(seg && seg.locked && Array.isArray(seg.coordinates) && seg.coordinates.length >= 2
            && Array.isArray(seg.lockedFrom) && Array.isArray(seg.lockedTo) && seg.lockedProfile === seg.profile);
    },

    // ¿El tramo i sigue fijado (mismos extremos y mismo perfil que al unirlo)?
    isSegmentLocked(i) {
        const seg = this.segments[i];
        const a = this.points[i], b = this.points[i + 1];
        if (!a || !b || !this._segmentLockShape(seg)) return false;
        return this._sameXY(seg.lockedFrom, a.coords) && this._sameXY(seg.lockedTo, b.coords);
    },

    hasLockedSegments() {
        return this.segments.some((_, i) => this.isSegmentLocked(i));
    },

    // Si se añadió/borró un punto ANTES de un tramo fijado, los tramos se desalinean respecto a los puntos
    // (syncSegmentsArray recorta por el final). Se recoloca cada tramo fijado en el hueco cuyos extremos coinciden.
    realignLockedSegments() {
        const used = new Set();
        for (let i = 0; i < this.points.length - 1; i++) {
            if (this.isSegmentLocked(i)) { used.add(this.segments[i]); continue; }
            const j = this.segments.findIndex((sg, k) => k !== i && !used.has(sg) && this._segmentLockShape(sg)
                && this._sameXY(sg.lockedFrom, this.points[i].coords) && this._sameXY(sg.lockedTo, this.points[i + 1].coords));
            if (j >= 0) {
                const L = this.segments[j];
                this.segments[j] = this.segments[i];
                this.segments[i] = L;
                used.add(L);
            }
        }
        // Un tramo que ya no encaja en ningún hueco (se movió un extremo o cambió su perfil) pierde el bloqueo para siempre:
        // su traza se va a recalcular, y si luego se deshiciera el cambio no debe reactivarse con la traza nueva.
        this.segments.forEach((sg, i) => {
            if (sg && sg.locked && !this.isSegmentLocked(i)) {
                delete sg.locked; delete sg.merged;
                delete sg.lockedFrom; delete sg.lockedTo; delete sg.lockedProfile;
            }
        });
        this.renumberDefaultSegmentNames();
    },

    // Los tramos con nombre automático ("Tramo N") se renumeran según su posición; los renombrados no se tocan.
    renumberDefaultSegmentNames() {
        this.segments.forEach((sg, i) => {
            if (sg && typeof sg.name === 'string' && /^Tramo \d+$/.test(sg.name)) sg.name = `Tramo ${i + 1}`;
        });
    },

    // Perfiles distintos presentes en los tramos from..to (en orden de aparición).
    getRangeProfiles(from, to) {
        const out = [];
        for (let i = from; i <= to; i++) {
            const pr = this.segments[i]?.profile || this.profile;
            if (!out.includes(pr)) out.push(pr);
        }
        return out;
    },

    // Longitud (m) de la traza de un tramo; sirve para proponer como perfil por defecto el del tramo más largo.
    _segmentLengthM(seg) {
        const c = seg && seg.coordinates;
        if (!Array.isArray(c)) return 0;
        let d = 0;
        for (let j = 0; j < c.length - 1; j++) d += this.haversine(c[j][1], c[j][0], c[j + 1][1], c[j + 1][0]);
        return d;
    },

    // Perfil con más metros acumulados dentro de from..to.
    getDominantProfile(from, to) {
        const acc = new Map();
        for (let i = from; i <= to; i++) {
            const pr = this.segments[i]?.profile || this.profile;
            acc.set(pr, (acc.get(pr) || 0) + this._segmentLengthM(this.segments[i]));
        }
        let best = null, bestLen = -1;
        acc.forEach((len, pr) => { if (len > bestLen) { best = pr; bestLen = len; } });
        return best || this.profile;
    },

    // Construye la geometría unida de los tramos from..to sin llamar a BRouter. Devuelve
    // { coordinates, voiceHints, travelTime } o { error } con el motivo por el que no se puede.
    getMergeBlock(from, to) {
        const n = this.points.length - 1;
        if (!(from >= 0 && to < n && to > from)) return { error: "Marca al menos dos tramos contiguos" };
        if (this.routeStale || (this._pendingCalcs || 0) > 0) return { error: "Espera a que termine el cálculo de la ruta" };

        const whole = from === 0 && to === n - 1;
        let time = 0;
        for (let i = from; i <= to; i++) time += this.segments[i]?.travelTime || 0;

        if (this.segmentsMatchRoute(this.currentRouteData)) {
            const coords = [];
            const hints = [];
            for (let i = from; i <= to; i++) {
                const c = this.segments[i].coordinates;
                const startOffset = coords.length;
                if (i > from) coords.push(...c.slice(1)); else coords.push(...c);
                const hs = this.segments[i].voiceHints;
                if (Array.isArray(hs)) {
                    hs.forEach(h => {
                        if (!Array.isArray(h) || h.length < 2) return;
                        const local = parseInt(h[0], 10);
                        const idx = i === from ? local : startOffset + Math.max(0, local - 1);
                        hints.push([idx, h[1], ...h.slice(2)]);
                    });
                }
            }
            return { coordinates: coords, voiceHints: hints, travelTime: time };
        }

        // Ruta calculada con alternativas (los tramos no tienen traza propia): solo se puede unir TODA la ruta.
        const rd = this.currentRouteData;
        if (whole && rd && Array.isArray(rd.coordinates) && rd.coordinates.length >= 2) {
            return {
                coordinates: rd.coordinates,
                voiceHints: Array.isArray(rd.voiceHints) ? rd.voiceHints.map(h => (Array.isArray(h) ? [...h] : h)) : [],
                travelTime: time
            };
        }
        return { error: "Con alternativas activas solo se puede unir toda la ruta" };
    },

    // ¿Los índices (Set o array) son tramos contiguos (2 o más)?
    areSegmentsContiguous(indices) {
        const a = [...indices].sort((x, y) => x - y);
        return a.length >= 2 && a[a.length - 1] - a[0] + 1 === a.length;
    },

    // Une los tramos from..to en uno solo SIN recalcular. opts.profile = perfil del tramo unido (por defecto el del primero).
    // Elimina los puntos intermedios (los POIs vinculados siguen en el mapa: PoiManager los desvincula al repintar).
    // Guarda una copia para 'Deshacer'. Devuelve true si se unió.
    mergeSegments(from, to, opts = {}) {
        const block = this.getMergeBlock(from, to);
        if (block.error) { this.showToast(block.error); return false; }

        const profile = opts.profile || this.segments[from]?.profile || this.profile;
        const removed = this.points.slice(from + 1, to + 1);
        const linkedCount = removed.filter(p => p && p.linkedPoiId).length;

        // Copia previa (los arrays de coordenadas se sustituyen, no se modifican, así que basta copia superficial)
        const pm = window.PoiManager;
        const linkedIds = this.points.map(p => p.linkedPoiId).filter(Boolean);
        this._mergeUndo = {
            points: this.points.map(p => ({ ...p, coords: [...p.coords] })),
            segments: this.segments.map(sg => ({ ...sg })),
            routesList: this.routesList,
            currentRouteIndex: this.currentRouteIndex,
            currentRouteData: this.currentRouteData,
            routeStale: this.routeStale,
            poiFlags: (pm && Array.isArray(pm.pois))
                ? linkedIds.map(id => ({ id, asRoutePoint: !!(pm.pois.find(x => x.id === id)?.asRoutePoint) }))
                : [],
            removedCount: removed.length,
            linkedCount,
            sig: null,
            expires: Date.now() + 8000
        };

        // Un cálculo de BRouter en vuelo pisaría el resultado: se invalida
        this._calcToken = (this._calcToken || 0) + 1;

        const first = this.segments[from];
        const a = this.points[from].coords;
        const b = this.points[to + 1].coords;
        const merged = {
            name: first.name,
            color: first.color,
            profile,
            coordinates: block.coordinates,
            voiceHints: block.voiceHints,
            travelTime: block.travelTime,
            merged: true,
            locked: true,
            lockedFrom: [a[0], a[1]],
            lockedTo: [b[0], b[1]],
            lockedProfile: profile
        };

        this.points.splice(from + 1, to - from);
        this.segments.splice(from, to - from + 1, merged);
        this.renumberDefaultSegmentNames();

        // Alternativas (solo con 'toda la ruta' calculada en modo A): se conserva únicamente la activa
        if (Array.isArray(this.routesList) && this.routesList.length > 1) {
            this.routesList = [this.routesList[this.currentRouteIndex] || this.routesList[0]];
            this.currentRouteIndex = 0;
        }

        this.segSelectMode = false;
        this.selectedSegs = new Set();
        this.mergeChoice = null;

        this.refreshAutoPointNames();
        this.refreshPointsOutOfRangeState();
        // Repinta ruta, marcadores (PoiManager desvincula aquí los POIs quitados), etiquetas, máx/mín y gráfica
        this.activateRouteVariant(this.currentRouteIndex);
        this.updateAltButtonVisibility();
        this.updateDynamicCursorLine();

        this._mergeUndo.sig = this._stateSignature();
        clearTimeout(this._mergeUndoTimer);
        this._mergeUndoTimer = setTimeout(() => {
            this._mergeUndo = null;
            document.querySelectorAll('.merge-undo-bar').forEach(el => el.remove());
        }, 8000);

        this.renderActiveDrawerTab();
        this.showToast(`Tramos unidos · ${removed.length} punto(s) intermedio(s) eliminados`
            + (linkedCount > 0 ? " (los POIs se conservan)" : ""));
        return true;
    },

    // Firma del estado actual de puntos y tramos: 'Deshacer' solo se permite si no ha cambiado desde la unión.
    _stateSignature() {
        return this.points.map(p => `${p.coords[0]},${p.coords[1]}`).join(';') + '|'
            + this.segments.map(sg => `${sg.profile}${sg.locked ? 'L' : ''}`).join(',');
    },

    // Barra "Tramos unidos · Deshacer" (8 s). Devuelve null si ya no procede.
    buildMergeUndoBar() {
        const u = this._mergeUndo;
        if (!u || Date.now() > u.expires || u.sig !== this._stateSignature()) return null;
        const bar = document.createElement('div');
        bar.className = 'merge-undo-bar';
        bar.style.cssText = `
            display: flex; align-items: center; justify-content: space-between; gap: 8px;
            background: rgba(0,229,255,0.10); border: 1px solid rgba(0,229,255,0.35);
            border-radius: 9px; padding: 7px 10px; flex-shrink: 0;
        `;
        bar.innerHTML = `
            <span style="font-size: 0.76rem; color: #fff;">Tramos unidos · ${u.removedCount} punto(s) quitados${u.linkedCount > 0 ? ' (POIs conservados)' : ''}</span>
            <button type="button" class="merge-undo-btn" style="background: #00e5ff; color: #121212; border: none; border-radius: 6px; padding: 5px 10px; font-size: 0.74rem; font-weight: bold; cursor: pointer; flex-shrink: 0;">Deshacer</button>
        `;
        bar.querySelector('.merge-undo-btn').addEventListener('click', (e) => { e.stopPropagation(); this.undoMerge(); });
        return bar;
    },

    // Restaura puntos, tramos y ruta anteriores a la última unión, sin ninguna llamada de red.
    undoMerge() {
        const u = this._mergeUndo;
        if (!u) return;
        if (Date.now() > u.expires || u.sig !== this._stateSignature()) {
            this._mergeUndo = null;
            this.showToast("No se puede deshacer: la ruta ha cambiado");
            this.renderActiveDrawerTab();
            return;
        }
        clearTimeout(this._mergeUndoTimer);
        this._calcToken = (this._calcToken || 0) + 1;
        this.points = u.points.map(p => ({ ...p, coords: [...p.coords] }));
        this.segments = u.segments.map(sg => ({ ...sg }));
        this.routesList = u.routesList;
        this.currentRouteIndex = u.currentRouteIndex;
        this.currentRouteData = u.currentRouteData;
        this.routeStale = u.routeStale;

        // Los POIs vinculados que la unión había desvinculado vuelven a ser punto de ruta (antes de repintar)
        const pm = window.PoiManager;
        if (pm && Array.isArray(pm.pois)) {
            u.poiFlags.forEach(f => { const poi = pm.pois.find(x => x.id === f.id); if (poi) poi.asRoutePoint = f.asRoutePoint; });
        }
        this._mergeUndo = null;
        this.segSelectMode = false;
        this.selectedSegs = new Set();
        this.mergeChoice = null;

        this.refreshPointsOutOfRangeState();
        if (this.routesList[this.currentRouteIndex]) this.activateRouteVariant(this.currentRouteIndex);
        else this.renderMarkers();
        this.updateAltButtonVisibility();
        this.updateDynamicCursorLine();
        if (pm && typeof pm.saveToStorage === 'function') pm.saveToStorage();
        this.renderActiveDrawerTab();
        this.showToast("Unión deshecha");
    },

    // Barra superior del panel Segmentos: Seleccionar / Unir todos, o modo selección con 'Unir (N)',
    // o el selector de perfil cuando los tramos a unir tienen perfiles distintos.
    renderSegmentsToolbar(container) {
        const undoBar = this.buildMergeUndoBar();
        if (undoBar) container.appendChild(undoBar);

        if (this.segments.length < 2) {
            this.segSelectMode = false;
            this.selectedSegs = new Set();
            this.mergeChoice = null;
            return;
        }
        this.selectedSegs = new Set([...this.selectedSegs].filter(i => i < this.segments.length));
        if (this.mergeChoice && this.mergeChoice.to >= this.segments.length) this.mergeChoice = null;

        const bar = document.createElement('div');
        bar.style.cssText = `
            display: flex; flex-direction: column; gap: 6px;
            background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08);
            border-radius: 9px; padding: 6px 9px; flex-shrink: 0;
        `;
        const row = () => {
            const r = document.createElement('div');
            r.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 6px;';
            return r;
        };
        const btn = (label, kind, onClick, disabled = false) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.innerText = label;
            const bg = kind === 'primary' ? '#00e5ff' : 'rgba(255,255,255,0.1)';
            const fg = kind === 'primary' ? '#121212' : '#ddd';
            b.style.cssText = `background: ${bg}; color: ${fg}; border: none; border-radius: 6px; padding: 5px 10px; font-size: 0.74rem; font-weight: bold; cursor: ${disabled ? 'default' : 'pointer'}; opacity: ${disabled ? '0.4' : '1'}; flex-shrink: 0;`;
            b.disabled = disabled;
            b.addEventListener('click', (e) => { e.stopPropagation(); if (!disabled) onClick(); });
            return b;
        };
        const note = (text, color = '#aaa') => {
            const d = document.createElement('div');
            d.style.cssText = `font-size: 0.7rem; color: ${color};`;
            d.innerText = text;
            return d;
        };
        const redraw = () => this.renderSegmentsListDrawer();

        // Pide perfil si hay más de uno; si no, une al instante
        const requestMerge = (from, to) => {
            if (this.getRangeProfiles(from, to).length > 1) { this.mergeChoice = { from, to }; redraw(); }
            else this.mergeSegments(from, to);
        };

        if (this.mergeChoice) {
            const { from, to } = this.mergeChoice;
            const profiles = this.getRangeProfiles(from, to);
            const r1 = row();
            const t = document.createElement('span');
            t.style.cssText = 'font-size: 0.74rem; font-weight: bold; color: #ffb300;';
            t.innerText = 'Perfiles distintos → asignar al tramo unido:';
            r1.appendChild(t);
            const r2 = row();
            const sel = document.createElement('select');
            sel.style.cssText = `
                background: rgba(18,18,20,0.9); color: #00e5ff; border: 1px solid rgba(0,229,255,0.3);
                border-radius: 6px; padding: 3px 6px; font-size: 0.75rem; outline: none; flex: 1 1 0; min-width: 0;
            `;
            const dominant = this.getDominantProfile(from, to);
            profiles.forEach(pr => {
                const o = document.createElement('option');
                o.value = pr;
                o.innerText = this.getProfileLabel(pr);
                if (pr === dominant) o.selected = true;
                sel.appendChild(o);
            });
            ['click', 'focus', 'touchstart', 'pointerdown'].forEach(evt => sel.addEventListener(evt, (e) => e.stopPropagation()));
            const actions = document.createElement('div');
            actions.style.cssText = 'display: flex; gap: 5px; flex-shrink: 0;';
            actions.appendChild(btn('Confirmar unión', 'primary', () => this.mergeSegments(from, to, { profile: sel.value })));
            actions.appendChild(btn('Cancelar', 'ghost', () => { this.mergeChoice = null; redraw(); }));
            r2.appendChild(sel);
            r2.appendChild(actions);
            bar.appendChild(r1);
            bar.appendChild(r2);
            bar.appendChild(note('El trazado no cambia; el perfil solo se guarda por si luego se recalcula.'));
        } else if (this.segSelectMode) {
            const sel = [...this.selectedSegs].sort((x, y) => x - y);
            const ok = this.areSegmentsContiguous(sel);
            const r1 = row();
            r1.appendChild(btn('Cancelar', 'ghost', () => { this.segSelectMode = false; this.selectedSegs = new Set(); redraw(); }));
            const cnt = document.createElement('span');
            cnt.style.cssText = 'font-size: 0.74rem; color: #ccc; flex: 1; text-align: center;';
            cnt.innerText = `${sel.length} marcado(s)`;
            r1.appendChild(cnt);
            r1.appendChild(btn(`Unir (${sel.length})`, 'primary', () => requestMerge(sel[0], sel[sel.length - 1]), !ok));
            bar.appendChild(r1);
            if (sel.length >= 2 && !ok) bar.appendChild(note('Marca tramos contiguos', '#ffb300'));
            else if (sel.length < 2) bar.appendChild(note('Marca 2 o más tramos seguidos'));
        } else {
            const r1 = row();
            r1.appendChild(btn('Seleccionar', 'ghost', () => { this.segSelectMode = true; this.selectedSegs = new Set(); redraw(); }));
            r1.appendChild(btn('Unir todos', 'primary', () => requestMerge(0, this.segments.length - 1)));
            bar.appendChild(r1);
        }
        container.appendChild(bar);
    },

    // Pone nombres automáticos a los puntos sin nombre personalizado: Inicio, Punto de paso N y Final.
    refreshAutoPointNames() {
        if (!Array.isArray(this.points) || this.points.length === 0) return;

        let stepCounter = 1;
        this.points.forEach((pt, idx) => {
            if (pt.isCustomName) return;

            if (this.points.length === 1) {
                pt.name = "Inicio";
            } else if (idx === 0) {
                pt.name = "Inicio";
            } else if (idx === this.points.length - 1) {
                pt.name = "Final";
            } else {
                pt.name = `Punto de paso ${stepCounter++}`;
            }
        });
    },

    // Añade un punto al final, que aparece al instante en las coordenadas indicadas (sin consultar al servidor).
    // Con 2 o más puntos lanza el cálculo de la ruta; el motor lo ajusta a la vía y el marcador se pega a la traza al terminar.
    // Tercer parámetro opcional: { skipRouteCalc: true } añade el punto SIN calcular la ruta. Sirve para
    // añadir varios puntos seguidos (p. ej. la ruta circular) y llamar a calcularRutaBRouter() una sola vez
    // al final. Si se omite, el comportamiento es el de siempre.
    addPoint(lngLat, defaultName = "Punto", options = {}) {
        if (this.statsManager && this.statsManager.isOpen) return; // edición congelada en modo análisis
        const rawCoords = Array.isArray(lngLat) ? [lngLat[0], lngLat[1]] : [lngLat.lng, lngLat.lat];
        
        this.points.push({
            coords: rawCoords,
            name: "",
            isCustomName: false,
            outOfRange: false
        });
        this.syncSegmentsArray();
        this.refreshAutoPointNames();
        
        this.renderMarkers();
        this.renderActiveDrawerTab();
        
        if (options && options.skipRouteCalc) {
            // El llamante calculará la ruta al final
        } else if (this.points.length >= 2) {
            this.showToast("Calculando...");
            this.calcularRutaBRouter();
        } else {
            this.showToast("Punto inicial fijado.");
        }
        this.updateDynamicCursorLine();
    },

    // Elimina el punto 'index'. Si quedan 2 o más recalcula la ruta; si no, limpia todo lo dibujado.
    removePoint(index) {
        if (this.points.length > 0 && index >= 0) {
            this.points.splice(index, 1);
            this.syncSegmentsArray();
            this.refreshAutoPointNames();
            this.refreshPointsOutOfRangeState();
            this.renderActiveDrawerTab();

            if (this.points.length >= 2) {
                this.showToast("Actualizando ruta...");
                this.calcularRutaBRouter();
                this.renderMarkers();
            } else {
                this.routeStale = false;
                this.clearRoute();
                this.routesList = [];
                this.currentRouteIndex = 0;
                this.currentRouteData = null;
                this.renderMarkers();
                this.updateStats("--", "--", "--", "--");
                this.hideGraph();
                this.updateAltButtonVisibility();

                if (this._minMaxMarkers) {
                    this._minMaxMarkers.forEach(m => m.remove());
                    this._minMaxMarkers = [];
                }
                if (this._segmentMarkers) {
                    this._segmentMarkers.forEach(m => m.remove());
                    this._segmentMarkers = [];
                }

                this.showToast("Punto eliminado.");
                this.emit('route:cleared', { reason: 'removePoint', points: this.points.length });
            }
            this.updateDynamicCursorLine();
        }
    },

    // Intercambia el punto 'index' con el anterior (direction = -1) o el siguiente (+1) y recalcula.
    movePoint(index, direction) {
        const newIndex = index + direction;
        if (newIndex < 0 || newIndex >= this.points.length) return;

        const temp = this.points[index];
        this.points[index] = this.points[newIndex];
        this.points[newIndex] = temp;

        this.refreshAutoPointNames();
        this.refreshPointsOutOfRangeState();
        this.renderMarkers();
        this.renderActiveDrawerTab();
        if (this.points.length >= 2) {
            this.showToast("Reordenando tramos...");
            this.calcularRutaBRouter();
        }
    },

    // Repinta la pestaña activa del panel lateral (puntos o tramos).
    renderActiveDrawerTab() {
        if (this.activeTab === 'points') {
            this.renderPointsListDrawer();
        } else {
            this.renderSegmentsListDrawer();
        }
    },

    // ------------------------------------------------------------------
    // SECCIÓN F: Cálculo de la ruta con BRouter
    // ------------------------------------------------------------------
    // Devuelve el tiempo como texto ('1h 20m'). Usa el tiempo que da BRouter; si no lo hay, lo estima
    // dividiendo la distancia por la velocidad media del perfil (OTROMUNDO_PROFILES, en km/h).
    formatBRouterTime(totalSeconds, totalDistMeters, profile) {
        let seconds = totalSeconds;
        if (!seconds || isNaN(seconds) || seconds <= 0) {
            const speedKmH = window.OTROMUNDO_PROFILES.speedKmh(profile, 4.5);
            const speedMps = (speedKmH * 1000) / 3600;
            seconds = totalDistMeters / speedMps;
        }

        const mins = Math.round(seconds / 60);
        if (mins >= 60) {
            const hours = Math.floor(mins / 60);
            const remainingMins = mins % 60;
            return `${hours}h ${remainingMins}m`;
        } else {
            return `${Math.max(1, mins)}m`;
        }
    },

    // Modo «Altitudes del DEM»: lo guarda localStorage ('otromundo_dem_mode'). Al cambiarlo se recalcula la ruta (los tramos de
    // BRouter/ORS/GH salen de la caché de tramos, así que apenas hay peticiones nuevas).
    demMode: (() => { try { return localStorage.getItem('otromundo_dem_mode') === '1'; } catch (_) { return false; } })(),
    setDemMode(on) {
        if (on && !window.DemElevation) { this.showToast('El módulo de altitudes DEM no está cargado'); return; }
        this.demMode = !!on;
        try { localStorage.setItem('otromundo_dem_mode', this.demMode ? '1' : '0'); } catch (_) { /* sin almacenamiento */ }
        if (this.points && this.points.length >= 2) this.calcularRutaBRouter();
        this.showToast(this.demMode ? 'Altitudes del DEM activadas' : 'Altitudes del motor de rutas');
    },
    // Sustituye la altitud de los tramos calculados (no los 'original-track' ni los fallidos) por la del DEM. Si falla, se avisa y
    // se conservan las del motor.
    async demCorrectResults(segmentResults) {
        const D = window.DemElevation;
        if (!D || typeof D.correct !== 'function') return;
        const idx = [];
        segmentResults.forEach((r, i) => {
            const prof = (this.segments[i] && this.segments[i].profile) || r.profile;
            if (r && !r.failed && prof !== 'original-track' && Array.isArray(r.coordinates) && r.coordinates.length >= 2) idx.push(i);
        });
        if (!idx.length) return;
        try {
            const fixed = await D.correct(idx.map(i => segmentResults[i].coordinates));
            idx.forEach((i, k) => { segmentResults[i] = { ...segmentResults[i], coordinates: fixed[k] }; });
        } catch (e) {
            console.warn('DEM: no se pudo corregir la altitud', e && e.message);
            this.showToast('Sin conexión al DEM: se mantienen las altitudes del motor');
        }
    },

    // Altitud de un tramo en línea recta ('manual-straight') desde el DEM de Mapterhorn. Devuelve las mismas coordenadas con
    // la altitud (3.er valor) sustituida; ante cualquier fallo devuelve las originales. Se recuerda por pareja de extremos para no
    // volver a consultar al recalcular otros tramos (las teselas además quedan en memoria en dem-elevation.js).
    async demFillStraight(coords) {
        const D = window.DemElevation;
        if (!D || !Array.isArray(coords) || coords.length < 2) return coords;
        const a = coords[0], b = coords[coords.length - 1];
        const key = `${a[0]},${a[1]}|${b[0]},${b[1]}|${coords.length}`;
        this._demStraight = this._demStraight || new Map();
        const hit = this._demStraight.get(key);
        if (hit) return hit.map(c => [...c]);
        try {
            const ele = await D.sample(coords);
            if (!Array.isArray(ele) || ele.length !== coords.length || ele.some(v => !Number.isFinite(v))) return coords;
            const out = coords.map((c, i) => [c[0], c[1], Math.round(ele[i] * 10) / 10]);
            if (this._demStraight.size >= 200) this._demStraight.delete(this._demStraight.keys().next().value);
            this._demStraight.set(key, out);
            return out.map(c => [...c]);
        } catch (e) {
            console.warn('DEM: sin altitud para el tramo recto, se usa la interpolada', e && e.message);
            return coords;
        }
    },

    // ¿Está activo el motor alternativo (OpenRouteService)? Lo elige el usuario en el panel de perfiles (routing-engine.js).
    isAlternativeEngine() {
        return Boolean(window.RoutingEngine && window.RoutingEngine.isAlternative());
    },
    // Id del motor activo: 'brouter' | 'ors' | 'graphhopper'
    currentEngine() {
        return (window.RoutingEngine && window.RoutingEngine.getEngine()) || 'brouter';
    },

    // Vigilancia de la velocidad del servidor de rutas. Cada petición llama a _routerWatchStart() y al terminar a done().
    // Si una petición tarda más de ROUTER_SLOW_MS se emite 'router:slow' (routing-engine.js muestra el aviso "servidor lento");
    // cuando ya no queda ninguna lenta pendiente se emite 'router:ok'. Con un tiempo agotado se emite 'router:timeout'.
    ROUTER_SLOW_MS: 6000,
    ROUTER_TIMEOUT_MS: 45000,
    _routerWatchStart() {
        const w = this._routerWatch = this._routerWatch || { pending: 0, slow: 0, announced: false };
        w.pending++;
        let isSlow = false, finished = false;
        const engine = this.currentEngine();
        const t = setTimeout(() => {
            if (finished) return;
            isSlow = true; w.slow++;
            if (!w.announced) { w.announced = true; this.emit('router:slow', { engine }); }
        }, this.ROUTER_SLOW_MS);
        return (outcome) => {
            if (finished) return;
            finished = true; clearTimeout(t);
            w.pending--;
            if (isSlow) w.slow--;
            if (outcome === 'timeout') {
                // El aviso de 'no respondió a tiempo' se queda visible (no se emite router:ok)
                w.announced = false; w.timedOut = true; if (w.slow < 0) w.slow = 0;
                this.emit('router:timeout', { engine });
                return;
            }
            if ((w.slow <= 0 && w.announced) || (w.timedOut && outcome === 'ok')) {
                w.announced = false; w.timedOut = false; w.slow = 0;
                this.emit('router:ok', { engine });
            }
        };
    },

    // Petición de ruta con control de ráfagas: máximo 4 a la vez (cola) y UN reintento tras 1,2 s si el servidor
    // limita (403/429/5xx) o la red falla. Devuelve el JSON o lanza un error con e.throttled = true cuando el fallo
    // es de servidor/red (no de contenido), para distinguirlo de un 'no hay ruta'.
    // Con el motor alternativo activo, la petición (que sigue llegando con formato de URL de BRouter) se traduce a
    // OpenRouteService y la respuesta se devuelve con formato BRouter, así el resto del planificador no cambia.
    // Cada petición tiene un tiempo máximo (ROUTER_TIMEOUT_MS): al agotarse se corta y NO se reintenta.
    async fetchBRouterJson(url) {
        this._brQueue = this._brQueue || { active: 0, waiting: [] };
        const q = this._brQueue;
        if (q.active >= 4) await new Promise(r => q.waiting.push(r));
        q.active++;
        const done = this._routerWatchStart();
        let outcome = 'ok';
        try {
            for (let attempt = 0; attempt < 2; attempt++) {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), this.ROUTER_TIMEOUT_MS);
                try {
                    if (this.isAlternativeEngine()) {
                        return await window.RoutingEngine.fetchAsBRouterJson(url, controller.signal);
                    }
                    const res = await fetch(url, { signal: controller.signal });
                    if (res.status === 403 || res.status === 429 || res.status >= 500) {
                        const err = new Error(`HTTP ${res.status}`);
                        err.throttled = true;
                        throw err;
                    }
                    return await res.json();
                } catch (e) {
                    if (e && e.name === "AbortError") {
                        outcome = 'timeout';
                        const te = new Error('Tiempo de espera agotado');
                        te.throttled = true; te.timeout = true;
                        throw te; // sin reintento: otro intento esperaría otros 45 s
                    }
                    if (e && e.name === "SyntaxError") throw e; // respuesta no JSON con HTTP 200: no se reintenta
                    if (e && e.throttled === undefined) e.throttled = true; // fallo de red
                    if (e && e.noRetry) throw e;
                    if (attempt === 1) throw e;
                    await new Promise(r => setTimeout(r, 1200));
                } finally {
                    clearTimeout(timer);
                }
            }
        } finally {
            done(outcome);
            q.active--;
            const next = q.waiting.shift();
            if (next) next();
        }
    },

    // Tras calcular por tramos, el primer punto de cada traza ya viene ajustado a la vía por el motor de rutas. Si el
    // marcador está a menos de SNAP_TO_TRACE_M de ese punto, se mueve allí (el marcador queda sobre la ruta sin pedir nada
    // más). No se toca: tramos 'Track original', manuales, fijados/unidos, con error, ni puntos vinculados a un POI.
    // Las claves de la caché de tramos se recolocan para que el siguiente cálculo siga reutilizándolos.
    // Emite 'points:snapped' ANTES de repintar para que planner-undo.js no lo cuente como un cambio del usuario.
    SNAP_TO_TRACE_M: 40,
    snapPointsToTrace(segmentResults, segKeys) {
        const n = this.points.length;
        if (!Array.isArray(segmentResults) || segmentResults.length !== n - 1) return;
        const usable = (i) => {
            const r = segmentResults[i], sg = this.segments[i];
            if (!r || r.failed || !Array.isArray(r.coordinates) || r.coordinates.length < 2) return false;
            const prof = (sg && sg.profile) || this.profile;
            if (prof === 'original-track' || prof === 'manual-straight' || r.profile === 'original-track') return false;
            return !this.isSegmentLocked(i);
        };
        let moved = 0;
        this.points.forEach((pt, i) => {
            if (pt.linkedPoiId) return;
            let c = null;
            if (i < n - 1) { if (usable(i)) c = segmentResults[i].coordinates[0]; }
            else if (usable(i - 1)) { const cs = segmentResults[i - 1].coordinates; c = cs[cs.length - 1]; }
            if (!c) return;
            if (i > 0 && i < n - 1 && !usable(i - 1)) return; // punto entre un tramo ajustable y otro que no: se deja
            const d = this.haversine(pt.coords[1], pt.coords[0], c[1], c[0]);
            if (d < 0.5 || d > this.SNAP_TO_TRACE_M) return;
            pt.coords = pt.coords.length > 2 ? [c[0], c[1], pt.coords[2]] : [c[0], c[1]];
            moved++;
        });
        if (!moved) return;
        // Recoloca la caché de tramos con los extremos ya ajustados
        if (this._segCache) {
            segmentResults.forEach((r, i) => {
                const oldKey = segKeys && segKeys[i];
                if (!oldKey) return;
                const entry = this._segCache.get(oldKey);
                if (!entry) return;
                const p1 = this.points[i].coords, p2 = this.points[i + 1].coords;
                const prof = (this.segments[i] && this.segments[i].profile) || this.profile;
                const newKey = `${this.isAlternativeEngine() ? this.currentEngine() + ':' : ''}${p1[0]},${p1[1]}|${p2[0]},${p2[1]}|${prof}${this.zoneSig()}`;
                if (newKey !== oldKey) this._segCache.set(newKey, entry);
            });
        }
        this.emit('points:snapped', { count: moved });
    },

    // calcularRutaBRouter(): calcula la ruta completa y actualiza la interfaz.
    // Cada llamada lleva un número (this._calcToken): si mientras esperaba a BRouter se lanza otro cálculo,
    // el resultado antiguo se descarta. Si BRouter falla (403/red) NO se sustituye una ruta buena por líneas
    // rectas: se conserva la anterior y se avisa.
    // Tiene DOS modos:
    //   A) Alternativas (maxAlternatives > 0, todos los tramos con el mismo perfil y no manual):
    //      una única petición con todos los puntos, repetida para cada alternativa.
    //   B) Por tramos (el resto de casos): una petición por cada par de puntos y luego se unen.
    //      Los tramos 'manual-straight' no consultan a BRouter: se generan en línea recta.
    // Las indicaciones de giro (voicehints) vienen en cada respuesta de BRouter con el formato
    //   [índiceEnLaTraza, comando, nºSalidaRotonda, distanciaAlSiguiente, ángulo]
    // y se guardan en routesList[].voiceHints para que exporter.js las pueda exportar.
    async calcularRutaBRouter() {
        if (this.points.length < 2) return;
        this.syncSegmentsArray();
        this.realignLockedSegments();
        const token = this._calcToken = (this._calcToken || 0) + 1;
        const isStale = () => token !== this._calcToken;
        const hadGoodRoute = Array.isArray(this.routesList) && this.routesList.length > 0;

        // 'routeStale' = la ruta mostrada/exportable no corresponde aún a los puntos actuales (cálculo en curso o fallido).
        // Solo se desactiva cuando un cálculo se aplica con éxito. '_pendingCalcs' permite esperar al cálculo (waitForCalc).
        this.routeStale = true;
        this._pendingCalcs = (this._pendingCalcs || 0) + 1;

        try {
            const firstProfile = this.segments[0]?.profile || this.profile;
            const allSameProfile = this.segments.every(s => s.profile === firstProfile);
            const isManual = firstProfile === "manual-straight";

            // --- MODO A: ruta única con alternativas ---
            // Con tramos unidos/fijados NO se usa el modo A: pediría la ruta entera y cambiaría su trazado.
            if (this.maxAlternatives > 0 && allSameProfile && !isManual && !this.hasLockedSegments() && !this.isAlternativeEngine()) {
                const lonlatsStr = this.points.map(p => `${p.coords[0]},${p.coords[1]}`).join('|');
                const altPromises = [];

                for (let altIdx = 0; altIdx <= this.maxAlternatives; altIdx++) {
                    const url = this.brouterUrl(lonlatsStr, firstProfile, altIdx);
                    altPromises.push(
                        this.fetchBRouterJson(url)
                            .then(data => ({ altIdx, data }))
                            .catch(err => {
                                console.warn(`No se pudo obtener la alternativa ${altIdx}:`, err);
                                return { altIdx, failed: true, throttled: !!(err && err.throttled) };
                            })
                    );
                }

                const results = await Promise.all(altPromises);
                if (isStale()) return;
                const validRoutes = [];

                results.forEach((item) => {
                    if (!item || !item.data || !item.data.features || item.data.features.length === 0) return;

                    const feature = item.data.features[0];
                    const coords = feature.geometry?.coordinates || [];
                    if (coords.length < 2) return;

                    const props = feature.properties || {};
                    let totalDistM = parseFloat(props['track-length'] || props.distance || 0);
                    let totalSeconds = parseFloat(props['total-time'] || props.time || props.traveltime || 0);

                    let totalAscent = 0;
                    let totalDescent = 0;

                    for (let j = 0; j < coords.length - 1; j++) {
                        const c1 = coords[j], c2 = coords[j + 1];
                        if (totalDistM === 0) {
                            totalDistM += this.haversine(c1[1], c1[0], c2[1], c2[0]);
                        }
                        const diff = (c2[2] || 0) - (c1[2] || 0);
                        if (diff > 0) totalAscent += diff; else totalDescent += Math.abs(diff);
                    }

                    const distKm = (totalDistM / 1000).toFixed(2);
                    const timeStr = this.formatBRouterTime(totalSeconds, totalDistM, firstProfile);

                    // Guarda las indicaciones de giro tal como las devuelve BRouter (índices relativos a esta ruta).
                    const voiceHints = Array.isArray(props.voicehints) ? props.voicehints : [];

                    validRoutes.push({
                        index: validRoutes.length,
                        coordinates: coords,
                        voiceHints,
                        distKm,
                        timeStr,
                        ascent: Math.round(totalAscent),
                        descent: Math.round(totalDescent)
                    });
                });

                if (validRoutes.length > 0) {
                    // En este modo los tramos no tienen traza propia: se borran las de un cálculo anterior (modo B)
                    // para que nada las dibuje ni las exporte por error.
                    this.segments.forEach(seg => { delete seg.coordinates; seg.voiceHints = []; });
                    this.routesList = validRoutes;
                    this.currentRouteIndex = 0;
                    this.routeStale = false;
                    this.activateRouteVariant(0);
                    this.updateAltButtonVisibility();
                    if (results.some(r => r && r.failed)) this.showToast("Alguna alternativa no se pudo calcular");
                    return;
                }

                // Sin ninguna ruta por fallo del servidor: el modo por tramos fallaría igual. Se conserva lo que había.
                if (results.some(r => r && r.throttled)) {
                    this.showToast("BRouter no responde. Inténtalo de nuevo en unos segundos");
                    if (!hadGoodRoute) console.warn("calcularRutaBRouter: sin ruta previa que conservar");
                    return;
                }
            }

            // --- MODO B: una petición por tramo (o línea recta si el tramo es manual) ---
            const segmentFetchPromises = [];
            const segKeys = []; // clave de caché de cada tramo (para recolocarla si luego se ajustan los marcadores)

            for (let i = 0; i < this.points.length - 1; i++) {
                const p1 = this.points[i].coords;
                const p2 = this.points[i + 1].coords;
                const segProfile = this.segments[i]?.profile || this.profile;

                // Tramo unido y fijado (mismos extremos y perfil que al unirlo): se reutiliza su traza tal cual.
                if (this.isSegmentLocked(i)) {
                    const ls = this.segments[i];
                    segmentFetchPromises.push(Promise.resolve({
                        coordinates: ls.coordinates,
                        travelTime: ls.travelTime || 0,
                        profile: segProfile,
                        voiceHints: Array.isArray(ls.voiceHints) ? ls.voiceHints.slice() : []
                    }));
                    continue;
                }

                // Tramo manual: se interpola una línea recta con un punto cada ~100 m (mínimo 2 pasos) y
                // se estima el tiempo a 5 km/h. No lleva indicaciones de giro.
                if (segProfile === "manual-straight") {
                    const straightCoords = [];
                    const distanceMeters = this.haversine(p1[1], p1[0], p2[1], p2[0]);
                    const steps = Math.max(2, Math.floor(distanceMeters / 100));

                    for (let s = 0; s <= steps; s++) {
                        const t = s / steps;
                        const lng = p1[0] + (p2[0] - p1[0]) * t;
                        const lat = p1[1] + (p2[1] - p1[1]) * t;
                        const ele1 = p1[2] !== undefined ? p1[2] : 0;
                        const ele2 = p2[2] !== undefined ? p2[2] : 0;
                        const ele = ele1 + (ele2 - ele1) * t;

                        straightCoords.push([lng, lat, ele]);
                    }

                    const manualSeconds = distanceMeters / (5.0 * 1000 / 3600);

                    // Ningún motor da altitud en línea recta: se toma del DEM de Mapterhorn (dem-elevation.js). Si no hay conexión o
                    // el servicio falla, se queda la altitud interpolada entre los extremos de siempre.
                    segmentFetchPromises.push(
                        this.demFillStraight(straightCoords).then(coordinates => ({
                            coordinates,
                            travelTime: manualSeconds,
                            profile: segProfile
                        }))
                    );
                } else {
                    // Tramo con BRouter: si la petición falla se usa una línea recta [p1, p2] como respaldo.
                    // (URL de BRouter: ver brouterUrl()).
                    const url = this.brouterUrl(`${p1[0]},${p1[1]}|${p2[0]},${p2[1]}`, segProfile);

                    // Caché de tramos ya calculados (mismos dos puntos y mismo perfil => mismo resultado).
                    // Al borrar/mover un punto solo hay que pedir los tramos nuevos; el resto sale de aquí al instante.
                    const segKey = `${this.isAlternativeEngine() ? this.currentEngine() + ':' : ''}${p1[0]},${p1[1]}|${p2[0]},${p2[1]}|${segProfile}${this.zoneSig()}`;
                    segKeys[i] = segKey;
                    this._segCache = this._segCache || new Map();
                    const cachedSeg = this._segCache.get(segKey);
                    if (cachedSeg) {
                        segmentFetchPromises.push(Promise.resolve({
                            coordinates: cachedSeg.coordinates,
                            travelTime: cachedSeg.travelTime,
                            profile: segProfile,
                            voiceHints: cachedSeg.voiceHints.slice()
                        }));
                        continue;
                    }

                    segmentFetchPromises.push(
                        this.fetchBRouterJson(url)
                            .then(data => {
                                const feature = data?.features?.[0];
                                const coords = feature?.geometry?.coordinates || [p1, p2];
                                const props = feature?.properties || {};
                                const travelTime = parseFloat(props['total-time'] || props.time || props.traveltime || 0);

                                const voiceHints = Array.isArray(props.voicehints) ? props.voicehints : [];

                                // Solo se guardan respuestas reales de BRouter (nunca el respaldo en línea recta).
                                if (feature && coords.length >= 2) {
                                    if (this._segCache.size >= 400) this._segCache.delete(this._segCache.keys().next().value);
                                    this._segCache.set(segKey, { coordinates: coords, travelTime, voiceHints: voiceHints.slice() });
                                }

                                return {
                                    coordinates: coords,
                                    travelTime: travelTime,
                                    profile: segProfile,
                                    voiceHints
                                };
                            })
                            .catch((err) => ({
                                coordinates: [p1, p2],
                                travelTime: 0,
                                profile: segProfile,
                                voiceHints: [],
                                failed: true,
                                throttled: !!(err && err.throttled)
                            }))
                    );
                }
            }

            // Espera a todos los tramos y los une en una sola traza. En cada tramo siguiente al primero se omite
            // el primer punto (coincide con el último del tramo anterior).
            const segmentResults = await Promise.all(segmentFetchPromises);
            if (isStale()) return;

            // Si algún tramo falló por servidor/red y ya había una ruta buena, no se pisa con líneas rectas.
            if (hadGoodRoute && segmentResults.some(r => r.failed && r.throttled)) {
                this.showToast("BRouter no responde. Se conserva la ruta anterior");
                return;
            }
            const failedSegs = segmentResults.filter(r => r.failed).length;

            // Modo «Altitudes del DEM» (pestaña Acciones): una sola fuente de altitud en toda la ruta. Las copias corregidas van
            // a los resultados; la caché de tramos conserva las altitudes originales del motor (al desactivarlo se recuperan).
            if (this.demMode) {
                await this.demCorrectResults(segmentResults);
                if (isStale()) return;
            }

            // Pega los marcadores a la vía usando la traza recién calculada (cero peticiones extra).
            this.snapPointsToTrace(segmentResults, segKeys);

            let combinedCoordinates = [];
            let totalDistM = 0;
            let totalAscent = 0;
            let totalDescent = 0;
            let totalSeconds = 0;

            let combinedVoiceHints = [];
            let coordOffset = 0;

            segmentResults.forEach((segRes, idx) => {
                const coords = segRes.coordinates;
                totalSeconds += (segRes.travelTime || 0);

                if (this.segments[idx]) {
                    this.segments[idx].coordinates = coords;
                    this.segments[idx].voiceHints = Array.isArray(segRes.voiceHints) ? segRes.voiceHints : [];
                    this.segments[idx].travelTime = segRes.travelTime || 0; // se suma al unir tramos
                }

                const startOffsetForHints = coordOffset;
                if (idx > 0 && combinedCoordinates.length > 0) {
                    const sliced = coords.slice(1);
                    combinedCoordinates.push(...sliced);
                    coordOffset += sliced.length;
                } else {
                    combinedCoordinates.push(...coords);
                    coordOffset += coords.length;
                }

                // Une las indicaciones de giro de los tramos: los índices locales de cada tramo se desplazan para que
                // apunten a la traza combinada (startOffsetForHints + índice - 1 a partir del segundo tramo).
                // NOTA: al pedir tramo a tramo, un giro justo en un punto intermedio puede no aparecer.
                // exporter.js repite este mismo cálculo como respaldo (mapSegmentHintIndex).
                if (Array.isArray(segRes.voiceHints) && segRes.voiceHints.length > 0) {
                    segRes.voiceHints.forEach(hint => {
                        if (!Array.isArray(hint) || hint.length < 2) return;
                        const localIdx = parseInt(hint[0], 10);
                        const adjustedIdx = idx === 0
                            ? localIdx
                            : startOffsetForHints + Math.max(0, localIdx - 1);
                        combinedVoiceHints.push([
                            adjustedIdx,
                            hint[1],
                            ...(hint.slice(2))
                        ]);
                    });
                }

                // Suma distancia, desnivel positivo y negativo recorriendo la traza del tramo.
                for (let j = 0; j < coords.length - 1; j++) {
                    const c1 = coords[j], c2 = coords[j + 1];
                    const dSeg = this.haversine(c1[1], c1[0], c2[1], c2[0]);
                    totalDistM += dSeg;
                    const diff = (c2[2] || 0) - (c1[2] || 0);
                    if (diff > 0) totalAscent += diff; else totalDescent += Math.abs(diff);
                }
            });

            // Marca como 'fuera del camino' los puntos que quedan a más de snapMaxMeters de la traza calculada.
            let anyOutOfRange = false;
            this.points.forEach((pt, pIdx) => {
                const segProfile = this.segments[pIdx]?.profile || this.segments[pIdx - 1]?.profile || this.profile;
                if (!this.shouldSnapForPointIndex(pIdx, segProfile)) {
                    pt.outOfRange = false;
                    return;
                }
                const closest = this.findClosestCoordOnTrack(pt.coords[0], pt.coords[1], combinedCoordinates);
                if (closest) {
                    pt.outOfRange = closest.distanceMeters > this.snapMaxMeters;
                    if (pt.outOfRange) anyOutOfRange = true;
                }
            });

            // Guarda la ruta resultante y la activa. El perfil por defecto (this.profile) solo se usa para estimar el tiempo
            // cuando BRouter no lo devuelve (ver formatBRouterTime).
            const distKm = (totalDistM / 1000).toFixed(2);
            const timeStr = this.formatBRouterTime(totalSeconds, totalDistM, this.profile);

            this.routesList = [{
                index: 0,
                coordinates: combinedCoordinates,
                voiceHints: combinedVoiceHints,
                distKm,
                timeStr,
                ascent: Math.round(totalAscent),
                descent: Math.round(totalDescent)
            }];

            this.currentRouteIndex = 0;
            this.routeStale = failedSegs > 0; // con tramos en línea recta por fallo, la ruta sigue sin estar al día
            this.activateRouteVariant(0);
            this.updateAltButtonVisibility();

            if (failedSegs > 0) {
                this.showToast(`${failedSegs} tramo(s) sin calcular: se muestran en línea recta`);
            } else if (anyOutOfRange) {
                this.showToast("Punto fuera del camino");
            }

        } catch (e) {
            console.error("Error al calcular la ruta:", e);
        } finally {
            this._pendingCalcs = Math.max(0, (this._pendingCalcs || 1) - 1);
        }
    },

    // Espera a que no quede ningún cálculo de ruta en curso (máx. 'timeoutMs'). Lo usa el exportador.
    async waitForCalc(timeoutMs = 20000) {
        const t0 = Date.now();
        while ((this._pendingCalcs || 0) > 0 && Date.now() - t0 < timeoutMs) {
            await new Promise(r => setTimeout(r, 100));
        }
    },

    // ------------------------------------------------------------------
    // Rutas alternativas
    // ------------------------------------------------------------------
    // Pasa a la siguiente ruta alternativa (cíclico).
    cycleAlternativeRoute() {
        if (this.routesList.length <= 1) return;
        this.currentRouteIndex = (this.currentRouteIndex + 1) % this.routesList.length;
        this.activateRouteVariant(this.currentRouteIndex);
    },

    // Activa la ruta 'index': guarda currentRouteData (lo que usa exporter.js), actualiza estadísticas,
    // repinta la ruta, marcadores, etiquetas, máx/mín y la gráfica si está abierta, y el contador 'n/total'.
    activateRouteVariant(index) {
        this.currentRouteIndex = index;
        const activeRoute = this.routesList[index];
        if (!activeRoute) return;

        this.currentRouteData = {
            coordinates: activeRoute.coordinates,
            voiceHints: Array.isArray(activeRoute.voiceHints) ? activeRoute.voiceHints : []
        };

        this.updateStats(activeRoute.distKm, activeRoute.timeStr, activeRoute.ascent, activeRoute.descent);
        this.paintAllRoutes();
        this.renderMarkers();
        this.updateSegmentLabels();
        this.renderMinMaxMarkers();

        if (this.isGraphOpen) {
            this.renderElevationGraph(activeRoute.coordinates);
        }

        const counter = document.getElementById("alt-counter");
        if (counter) {
            counter.innerText = `${index + 1}/${this.routesList.length}`;
        }
        this.emit('route:calculated', { index, route: activeRoute });
    },

    // Muestra el botón de alternar rutas solo si hay más de una.
    updateAltButtonVisibility() {
        const btn = document.getElementById("planner-alt-switcher");
        if (btn) {
            btn.style.display = this.routesList.length > 1 ? "flex" : "none";
        }
    },

    // ------------------------------------------------------------------
    // SECCIÓN G: Utilidades y estadísticas
    // ------------------------------------------------------------------
    // Distancia en metros entre dos coordenadas (fórmula de Haversine). Ojo al orden: (lat1, lon1, lat2, lon2).
    haversine(lat1, lon1, lat2, lon2) {
        const R = 6371e3;
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    },

    // Escribe distancia, tiempo y desniveles en la barra de estadísticas.
    // Para vaciarla se llama con '--' en los cuatro valores.
    updateStats(dist, time, asc, desc) {
        document.getElementById("planner-stat-dist").innerText = `${dist} km`;
        document.getElementById("planner-stat-time").innerText = time;
        document.getElementById("planner-stat-ascent").innerText = `+${asc} m`;
        document.getElementById("planner-stat-descent").innerText = `-${desc} m`;
    },

    // ------------------------------------------------------------------
    // SECCIÓN H: Elementos visuales del mapa
    // ------------------------------------------------------------------
    // Línea discontinua negra desde el último punto hasta el centro del mapa, con la distancia como texto.
    // Se actualiza en cada movimiento del mapa. Si no hay puntos, se elimina.
    updateDynamicCursorLine() {
        const sourceId = 'cursor-helper-source';
        const lineLayerId = 'cursor-helper-layer';

        if (!map) return;

        // Sin puntos, o con la edición bloqueada, no se muestra la línea guía hacia el centro.
        if (!this.points || this.points.length === 0 || !this.isTouchAddEnabled) {
            if (map.getSource(sourceId)) {
                if (map.getLayer(lineLayerId)) map.removeLayer(lineLayerId);
                map.removeSource(sourceId);
            }
            if (this._cursorMarker) {
                this._cursorMarker.remove();
                this._cursorMarker = null;
            }
            return;
        }

        const lastPoint = this.points[this.points.length - 1].coords;
        const center = map.getCenter();
        const centerCoord = [center.lng, center.lat];

        const distM = this.haversine(lastPoint[1], lastPoint[0], center.lat, center.lng);
        const distStr = distM < 1000 ? `${Math.round(distM)} m` : `${(distM / 1000).toFixed(2).replace('.', ',')} km`;

        const geojson = {
            type: 'Feature',
            geometry: {
                type: 'LineString',
                coordinates: [lastPoint, centerCoord]
            }
        };

        if (!map.getSource(sourceId)) {
            map.addSource(sourceId, { type: 'geojson', data: geojson });
            map.addLayer({
                id: lineLayerId,
                type: 'line',
                source: sourceId,
                paint: {
                    'line-color': '#000000',
                    'line-width': 2.5,
                    'line-dasharray': [3, 3],
                    'line-opacity': 0.85
                }
            });
        } else {
            map.getSource(sourceId).setData(geojson);
        }

        if (!this._cursorMarker) {
            const el = document.createElement('div');
            el.style.cssText = `
                background: transparent; color: #ffffff; font-size: 11px; font-family: sans-serif;
                font-weight: bold; text-shadow: -1px -1px 0 #121212, 1px -1px 0 #121212, -1px 1px 0 #121212, 1px 1px 0 #121212, 0 0 3px #121212;
                white-space: nowrap; pointer-events: none;
            `;
            el.innerText = distStr;

            this._cursorMarker = new maplibregl.Marker({ element: el, anchor: 'top', offset: [0, 20] })
                .setLngLat(centerCoord)
                .addTo(map);
        } else {
            this._cursorMarker.setLngLat(centerCoord);
            const el = this._cursorMarker.getElement();
            if (el) el.innerText = distStr;
        }
    },

    // Pone una etiqueta con la distancia de cada tramo sobre la traza, cerca del punto medio del tramo.
    // Los límites de cada tramo se buscan como el primer punto de la traza a menos de 50 m del inicio y del final.
    updateSegmentLabels() {
        if (this._segmentMarkers && Array.isArray(this._segmentMarkers)) {
            this._segmentMarkers.forEach(m => m.remove());
        }
        this._segmentMarkers = [];

        if (!this.points || this.points.length < 2 || !this.currentRouteData || !this.currentRouteData.coordinates) {
            return;
        }

        const coords = this.currentRouteData.coordinates;

        for (let i = 0; i < this.points.length - 1; i++) {
            const pStart = this.points[i].coords;
            const pEnd = this.points[i + 1].coords;

            const midTargetLng = (pStart[0] + pEnd[0]) / 2;
            const midTargetLat = (pStart[1] + pEnd[1]) / 2;

            let closestCoord = coords[0];
            let minDist = Infinity;
            let segmentDistM = 0;
            let subCoords = [];
            let isCollecting = false;

            for (let j = 0; j < coords.length; j++) {
                const c = coords[j];

                if (!isCollecting && this.haversine(c[1], c[0], pStart[1], pStart[0]) < 50) {
                    isCollecting = true;
                }

                if (isCollecting) {
                    subCoords.push(c);
                    if (subCoords.length > 1) {
                        const prev = subCoords[subCoords.length - 2];
                        segmentDistM += this.haversine(prev[1], prev[0], c[1], c[0]);
                    }
                }

                if (isCollecting && this.haversine(c[1], c[0], pEnd[1], pEnd[0]) < 50) {
                    break;
                }

                const dToMidTarget = this.haversine(c[1], c[0], midTargetLat, midTargetLng);
                if (dToMidTarget < minDist) {
                    minDist = dToMidTarget;
                    closestCoord = c;
                }
            }

            if (segmentDistM === 0) {
                segmentDistM = this.haversine(pStart[1], pStart[0], pEnd[1], pEnd[0]);
            }

            const distStr = segmentDistM < 1000 ? `${Math.round(segmentDistM)} m` : `${(segmentDistM / 1000).toFixed(2).replace('.', ',')} km`;

            const el = document.createElement('div');
            el.style.cssText = `
                background: transparent; color: #ffffff; font-size: 10px; font-family: sans-serif;
                font-weight: bold; text-shadow: -1px -1px 0 #121212, 1px -1px 0 #121212, -1px 1px 0 #121212, 1px 1px 0 #121212, 0 0 3px #121212;
                white-space: nowrap; pointer-events: none; transform: translate(-50%, -50%);
            `;
            el.innerText = distStr;

            const marker = new maplibregl.Marker({ element: el, anchor: 'center', offset: [0, -15] })
                .setLngLat(closestCoord)
                .addTo(map);

            this._segmentMarkers.push(marker);
        }
    },

    // Dibuja dos marcadores en la traza: el punto más alto (▲ cian) y el más bajo (▼ naranja) con su altitud.
    renderMinMaxMarkers() {
        if (this._minMaxMarkers) {
            this._minMaxMarkers.forEach(m => m.remove());
        }
        this._minMaxMarkers = [];

        if (!this.currentRouteData || !this.currentRouteData.coordinates || this.currentRouteData.coordinates.length === 0) {
            return;
        }

        const coords = this.currentRouteData.coordinates;
        let maxPt = coords[0];
        let minPt = coords[0];

        coords.forEach(pt => {
            const ele = pt[2] !== undefined ? pt[2] : 0;
            if (ele > (maxPt[2] !== undefined ? maxPt[2] : -Infinity)) maxPt = pt;
            if (ele < (minPt[2] !== undefined ? minPt[2] : Infinity)) minPt = pt;
        });

        const targets = [
            { pt: maxPt, type: 'max', color: '#00e5ff', prefix: '▲ ' },
            { pt: minPt, type: 'min', color: '#ff7043', prefix: '▼ ' }
        ];

        targets.forEach(item => {
            if (item.pt[2] === undefined) return;

            const eleStr = `${item.prefix}${Math.round(item.pt[2])} m`;

            const container = document.createElement('div');
            container.style.cssText = `
                display: flex; flex-direction: column; align-items: center; pointer-events: none; transform: translate(-50%, -50%);
            `;

            const badge = document.createElement('div');
            badge.style.cssText = `
                background-color: #121212; color: ${item.color}; border: 2px solid ${item.color};
                border-radius: 8px; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center;
                box-shadow: 0 2px 6px rgba(0,0,0,0.6);
            `;

            const iconImg = document.createElement('img');
            iconImg.src = 'ui-icons/fi-rr-mountains.svg';
            iconImg.width = 16;
            iconImg.height = 16;
            iconImg.style.filter = item.type === 'max'
                ? 'brightness(0) saturate(100%) invert(77%)'
                : 'brightness(0) saturate(100%) invert(56%)';

            badge.appendChild(iconImg);

            const label = document.createElement('div');
            label.style.cssText = `
                background: transparent; color: ${item.color}; font-size: 10px; font-family: sans-serif;
                font-weight: bold; text-shadow: -1px -1px 0 #121212, 1px -1px 0 #121212, -1px 1px 0 #121212, 1px 1px 0 #121212, 0 0 3px #121212;
                white-space: nowrap; margin-top: 3px;
            `;
            label.innerText = eleStr;

            container.appendChild(badge);
            container.appendChild(label);

            const marker = new maplibregl.Marker({ element: container, anchor: 'center' })
                .setLngLat([item.pt[0], item.pt[1]])
                .addTo(map);

            this._minMaxMarkers.push(marker);
        });
    },

    // Pinta la ruta en el mapa. Primero registra (una vez) la imagen SVG de la flecha de dirección y
    // después llama a _executeLayerPainting(). Es asíncrono por la carga de la imagen.
    paintAllRoutes() {
        if (!map) return;
        this.clearRoute();

        if (!map.hasImage('route-svg-arrow')) {
            const svgString = `
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 580 580" width="580" height="580">
                    <path d="m 30,261 286,0 0,-72.5 234,101.85 -234,101.15 0,-72.5 -286,0 z" fill="#ffffff" stroke="#121212" stroke-width="28" stroke-linejoin="round"/>
                </svg>`;

            const blob = new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' });
            const URL = window.URL || window.webkitURL || window;
            const blobURL = URL.createObjectURL(blob);

            const img = new Image();
            img.onload = () => {
                if (map && !map.hasImage('route-svg-arrow')) {
                    try { map.addImage('route-svg-arrow', img); } catch (e) {}
                }
                this._executeLayerPainting();
            };
            img.src = blobURL;
        } else {
            this._executeLayerPainting();
        }
    },

    // Crea las capas de la ruta (borrando antes las anteriores):
    //   1. Alternativas inactivas: líneas discontinuas de colores con borde.
    //   2. Ruta activa: si hay alternativas, una sola línea cian; si no, una línea por tramo con el color
    //      de cada tramo (discontinua si el tramo es manual).
    //   3. Flechas de dirección sobre la ruta activa.
    _executeLayerPainting() {
        if (!map || this.routesList.length === 0) return;

        this.clearRoute();

        const altColors = ['#ff9800', '#ab47bc', '#4caf50'];

        this.routesList.forEach((route, idx) => {
            if (idx === this.currentRouteIndex) return;

            const altSourceId = `inactive-alt-source-${idx}`;
            const geojson = { type: 'Feature', geometry: { type: 'LineString', coordinates: route.coordinates } };

            if (!map.getSource(altSourceId)) {
                map.addSource(altSourceId, { type: 'geojson', data: geojson });
            }

            const altColor = altColors[(idx - 1) % altColors.length] || '#ff9800';

            if (!map.getLayer(`inactive-alt-casing-${idx}`)) {
                map.addLayer({
                    id: `inactive-alt-casing-${idx}`,
                    type: 'line',
                    source: altSourceId,
                    paint: { 'line-color': '#121212', 'line-width': 5, 'line-opacity': 0.4 }
                });
            }

            if (!map.getLayer(`inactive-alt-line-${idx}`)) {
                map.addLayer({
                    id: `inactive-alt-line-${idx}`,
                    type: 'line',
                    source: altSourceId,
                    paint: { 'line-color': altColor, 'line-width': 3.5, 'line-opacity': 0.6, 'line-dasharray': [3, 2] }
                });
            }
        });

        const activeRoute = this.routesList[this.currentRouteIndex];
        if (!activeRoute || !activeRoute.coordinates || activeRoute.coordinates.length < 2) return;

        const activeGeojson = {
            type: 'Feature',
            geometry: { type: 'LineString', coordinates: activeRoute.coordinates }
        };

        // Una sola línea cian para la ruta activa si hay alternativas o si los tramos no describen la ruta
        // (con alternativas BRouter calcula la ruta completa y los tramos no traen traza: dibujarlos daba líneas
        // rectas entre puntos, p. ej. un pentágono en la ruta circular).
        if (this.routesList.length > 1 || !this.segmentsMatchRoute(activeRoute)) {
            const activeSourceId = 'active-alt-route-source';
            if (!map.getSource(activeSourceId)) {
                map.addSource(activeSourceId, { type: 'geojson', data: activeGeojson });
            } else {
                map.getSource(activeSourceId).setData(activeGeojson);
            }

            if (!map.getLayer('active-alt-route-casing')) {
                map.addLayer({
                    id: 'active-alt-route-casing',
                    type: 'line',
                    source: activeSourceId,
                    paint: { 'line-color': '#121212', 'line-width': 7.5, 'line-opacity': 0.9 }
                });
            }

            if (!map.getLayer('active-alt-route-solid')) {
                map.addLayer({
                    id: 'active-alt-route-solid',
                    type: 'line',
                    source: activeSourceId,
                    paint: { 'line-color': '#00e5ff', 'line-width': 5 }
                });
            }
        } else {
            this.syncSegmentsArray();

            if (this.segments.length > 0 && this.points.length >= 2) {
                // clearRoute() borra hasta el mayor número de capas por tramo pintadas (no solo 20)
                this._paintedSegCount = Math.max(this._paintedSegCount || 0, this.segments.length);
                this.segments.forEach((seg, sIdx) => {
                    const pStart = this.points[sIdx]?.coords;
                    const pEnd = this.points[sIdx + 1]?.coords;
                    if (!pStart || !pEnd) return;

                    const isManual = seg.profile === "manual-straight";
                    const subCoords = isManual
                        ? [pStart, pEnd]
                        : (seg.coordinates && seg.coordinates.length >= 2 ? seg.coordinates : [pStart, pEnd]);

                    const segSourceId = `active-segment-source-${sIdx}`;
                    if (!map.getSource(segSourceId)) {
                        map.addSource(segSourceId, {
                            type: 'geojson',
                            data: { type: 'Feature', geometry: { type: 'LineString', coordinates: subCoords } }
                        });
                    }

                    if (!isManual && !map.getLayer(`active-segment-casing-${sIdx}`)) {
                        map.addLayer({
                            id: `active-segment-casing-${sIdx}`,
                            type: 'line',
                            source: segSourceId,
                            paint: { 'line-color': '#121212', 'line-width': 7.5, 'line-opacity': 0.85 }
                        });
                    }

                    if (!map.getLayer(`active-segment-solid-${sIdx}`)) {
                        map.addLayer({
                            id: `active-segment-solid-${sIdx}`,
                            type: 'line',
                            source: segSourceId,
                            paint: {
                                'line-color': seg.color || '#00e5ff',
                                'line-width': isManual ? 4 : 4.5,
                                ...(isManual ? { 'line-dasharray': [3, 3] } : {})
                            }
                        });
                    }
                });
            }
        }

        if (!map.getSource('planned-route-arrows-source')) {
            map.addSource('planned-route-arrows-source', { type: 'geojson', data: activeGeojson });
        } else {
            map.getSource('planned-route-arrows-source').setData(activeGeojson);
        }

        if (!map.getLayer('planned-route-arrows')) {
            map.addLayer({
                id: 'planned-route-arrows',
                type: 'symbol',
                source: 'planned-route-arrows-source',
                layout: {
                    'symbol-placement': 'line',
                    'symbol-spacing': 70,
                    'icon-image': 'route-svg-arrow',
                    'icon-size': 0.05,
                    'icon-allow-overlap': true,
                    'icon-rotation-alignment': 'map'
                }
            });
        }
    },

    // Elimina del mapa todas las capas y fuentes de la ruta.
    // LÍMITES: borra hasta 10 alternativas y hasta 20 tramos. Con más de 20 tramos quedarían capas sin borrar:
    // si se necesitan más, hay que ampliar los bucles de abajo.
    clearRoute() {
        if (!map) return;
        try {
            if (map.getLayer('planned-route-arrows')) map.removeLayer('planned-route-arrows');
            if (map.getSource('planned-route-arrows-source')) map.removeSource('planned-route-arrows-source');

            if (map.getLayer('active-alt-route-solid')) map.removeLayer('active-alt-route-solid');
            if (map.getLayer('active-alt-route-casing')) map.removeLayer('active-alt-route-casing');
            if (map.getSource('active-alt-route-source')) map.removeSource('active-alt-route-source');

            for (let i = 0; i < 10; i++) {
                if (map.getLayer(`inactive-alt-line-${i}`)) map.removeLayer(`inactive-alt-line-${i}`);
                if (map.getLayer(`inactive-alt-casing-${i}`)) map.removeLayer(`inactive-alt-casing-${i}`);
                if (map.getSource(`inactive-alt-source-${i}`)) map.removeSource(`inactive-alt-source-${i}`);
            }

            const segLayerCount = Math.max(20, this._paintedSegCount || 0);
            for (let i = 0; i < segLayerCount; i++) {
                if (map.getLayer(`active-segment-solid-${i}`)) map.removeLayer(`active-segment-solid-${i}`);
                if (map.getLayer(`active-segment-casing-${i}`)) map.removeLayer(`active-segment-casing-${i}`);
                if (map.getSource(`active-segment-source-${i}`)) map.removeSource(`active-segment-source-${i}`);
            }
        } catch (e) {}
    },

    // ------------------------------------------------------------------
    // SECCIÓN I: Limpieza, gráfica y avisos
    // ------------------------------------------------------------------
    // Borra TODA la planificación: puntos, tramos, rutas, marcadores, línea de cursor, etiquetas y gráfica.
    clearAllPoints() {
        this.routeStale = false;
        this.points = [];
        this.segments = [];
        // Estado de la unión de tramos: una ruta nueva (importada, circular...) no hereda selección, elección ni 'Deshacer'
        this.segSelectMode = false;
        this.selectedSegs = new Set();
        this.mergeChoice = null;
        this._mergeUndo = null;
        clearTimeout(this._mergeUndoTimer);
        this.markers.forEach(m => m.remove());
        this.markers = [];
        this.routesList = [];
        this.currentRouteIndex = 0;
        this.currentRouteData = null;
        this.clearRoute();
        this.updateStats("--", "--", "--", "--");
        this.renderActiveDrawerTab();
        this.hideGraph();
        this.updateAltButtonVisibility();

        const sourceId = 'cursor-helper-source';
        const layerId = 'cursor-helper-layer';
        if (map && map.getSource(sourceId)) {
            if (map.getLayer(layerId)) map.removeLayer(layerId);
            map.removeSource(sourceId);
        }
        if (this._cursorMarker) {
            this._cursorMarker.remove();
            this._cursorMarker = null;
        }
        if (this._segmentMarkers) {
            this._segmentMarkers.forEach(m => m.remove());
            this._segmentMarkers = [];
        }
        if (this._minMaxMarkers) {
            this._minMaxMarkers.forEach(m => m.remove());
            this._minMaxMarkers = [];
        }

        this.showToast("Planificación limpia.");
        this.emit('route:cleared', { reason: 'clearAll', points: 0 });
    },

    // Abre o cierra el panel de la gráfica de elevación y recoloca los botones de zoom y candado para que no la tapen.
    toggleGraph() {
        this.isGraphOpen = !this.isGraphOpen;
        const graphContainer = document.getElementById("planner-graph-container");
        const zoomControls = document.getElementById("planner-zoom-controls");
        const touchLockBtn = document.getElementById("planner-btn-touch-lock");
        const btnGraph = document.getElementById("btn-planner-graph");

        if (graphContainer) graphContainer.style.display = this.isGraphOpen ? "flex" : "none";

        const targetBottom = this.isGraphOpen ? "320px" : "140px";
        if (zoomControls) zoomControls.style.bottom = targetBottom;
        if (touchLockBtn) touchLockBtn.style.bottom = targetBottom;

        if (btnGraph) {
            btnGraph.style.background = this.isGraphOpen ? "var(--primary-cyan)" : "rgba(18, 18, 20, 0.9)";
            const img = btnGraph.querySelector("img");
            if (img) img.style.filter = this.isGraphOpen ? "brightness(0)" : "brightness(0) saturate(100%) invert(77%)";
        }

        if (this.isGraphOpen && this.currentRouteData) {
            this.renderElevationGraph(this.currentRouteData.coordinates);
        }
    },

    // Cierra la gráfica de elevación y restablece la posición de los botones.
    hideGraph() {
        this.isGraphOpen = false;
        const graphContainer = document.getElementById("planner-graph-container");
        if (graphContainer) graphContainer.style.display = "none";

        const zoomControls = document.getElementById("planner-zoom-controls");
        const touchLockBtn = document.getElementById("planner-btn-touch-lock");

        if (zoomControls) zoomControls.style.bottom = "140px";
        if (touchLockBtn) touchLockBtn.style.bottom = "140px";
    },

    // Muestra un mensaje breve en la franja de estado superior (banner-status-text). A los 2,8 s vuelve
    // a mostrar el perfil activo. Se eliminan los emojis del texto.
    showToast(message) {
        const statusTextEl = document.getElementById("banner-status-text");
        if (!statusTextEl) return;

        const cleanMessage = message.replace(/[\u{1F300}-\u{1F9FF}]|[\u{2600}-\u{26FF}]/gu, '').trim();

        statusTextEl.innerText = cleanMessage;
        statusTextEl.style.color = "#ffffff";

        clearTimeout(this.toastTimer);
        this.toastTimer = setTimeout(() => {
            this.updateDefaultProfileStatus();
        }, 2800);
    },

    // Muestra en la franja de estado el nombre legible del perfil activo.
    updateDefaultProfileStatus() {
        const statusTextEl = document.getElementById("banner-status-text");
        if (!statusTextEl) return;

        statusTextEl.innerText = (window.OTROMUNDO_PROFILES.statusName(this.profile) || "Planificador")
            + (this.isAlternativeEngine() ? " · " + window.RoutingEngine.engineTag() : "");
        statusTextEl.style.color = "var(--primary-cyan)";
    },

    // ------------------------------------------------------------------
    // SECCIÓN J: Marcadores y listas laterales
    // ------------------------------------------------------------------
    // Bloquea/desbloquea la edición del mapa (añadir, insertar, arrastrar puntos y atajos de teclado).
    // Vale para ratón y para táctil. 'silent' evita el aviso (estado inicial).
    setEditUnlocked(unlocked, silent) {
        this.isTouchAddEnabled = Boolean(unlocked);
        const btn = document.getElementById("planner-btn-touch-lock");
        const icon = document.getElementById("planner-lock-icon");
        if (icon) icon.src = this.isTouchAddEnabled ? "ui-icons/fi-rr-lock-open-alt.svg" : "ui-icons/fi-rr-lock.svg";
        if (btn) {
            btn.style.background = "rgba(18, 18, 20, 0.9)";
            btn.style.borderColor = "#00e5ff";
            btn.title = this.isTouchAddEnabled ? "Edición activada (pulsa para bloquear)" : "Edición bloqueada (pulsa para editar)";
        }
        this.updateMapCursor();
        this.updateMarkersDraggableState();
        this.updateDynamicCursorLine();
        if (!silent) {
            this.showToast(this.isTouchAddEnabled
                ? "Edición activada: puedes añadir y mover puntos"
                : "Edición bloqueada: solo navegación");
        }
    },

    // Cruz solo con la edición activada en escritorio; con el candado cerrado, cursor normal del mapa.
    updateMapCursor() {
        const isDesktopPointer = window.matchMedia && window.matchMedia('(pointer: fine)').matches;
        const c = (typeof map !== 'undefined' && map && typeof map.getContainer === 'function') ? map.getContainer() : null;
        if (!c) return;
        c.style.cursor = (isDesktopPointer && this.isTouchAddEnabled) ? 'crosshair' : '';
    },

    // Un marcador se puede arrastrar solo con la edición desbloqueada (ratón o táctil).
    isPointDraggingAllowed() {
        if (this.statsManager && this.statsManager.isOpen) return false; // edición congelada en modo análisis
        return Boolean(this.isTouchAddEnabled);
    },

    // Activa o desactiva el arrastre de todos los marcadores y cambia el cursor (mano / puntero).
    updateMarkersDraggableState() {
        const canDrag = this.isPointDraggingAllowed();
        this.emit('edit:lock-changed', { canEdit: canDrag });
        (this.markers || []).forEach((marker) => {
            if (marker && typeof marker.setDraggable === 'function') {
                marker.setDraggable(canDrag);
            }
            const el = marker && typeof marker.getElement === 'function' ? marker.getElement() : null;
            if (el) {
                el.style.cursor = canDrag ? 'grab' : 'pointer';
            }
        });
    },

    // Redibuja los marcadores numerados de todos los puntos (naranja si el punto está fuera del camino).
    // Al arrastrar un marcador: durante el arrastre actualiza las coordenadas; al soltar lo ajusta a
    // carretera (si procede) y recalcula la ruta.
    renderMarkers() {
        if (!map) return;
        this.markers.forEach(m => m.remove());
        this.markers = [];

        const canDrag = this.isPointDraggingAllowed();

        this.points.forEach((point, index) => {
            const isOut = Boolean(point.outOfRange);
            const accentColor = isOut ? '#ff9800' : '#00e5ff';

            const el = document.createElement('div');
            el.className = 'planner-numbered-marker';
            el.style.cssText = `
                background-color: #121212; color: ${accentColor}; border: 2px solid ${accentColor};
                border-radius: 50%; width: 30px; height: 30px; display: flex;
                align-items: center; justify-content: center; font-weight: bold;
                font-size: 13px; font-family: sans-serif; cursor: ${canDrag ? 'grab' : 'pointer'};
                will-change: transform; pointer-events: auto;
                box-shadow: 0 3px 8px rgba(0,0,0,0.65);
            `;
            el.innerText = index + 1;

            const marker = new maplibregl.Marker({
                element: el,
                draggable: canDrag,
                anchor: 'center',
                pitchAlignment: 'viewport',
                rotationAlignment: 'viewport'
            })
                .setLngLat(point.coords)
                .addTo(map);

            marker.on('dragstart', () => {
                if (!this.isPointDraggingAllowed()) return;
                this.isDraggingMarker = true;
                document.body.classList.add('om-dragging-point'); // oculta los tiradores de inserción mientras se arrastra
                el.style.borderWidth = "3px";
                // Guías discontinuas con distancia hacia los dos vecinos (uno solo en los extremos)
                if (this._dragGuide) { this._dragGuide.end(); this._dragGuide = null; }
                if (window.DragGuide) {
                    const refs = [this.points[index - 1], this.points[index + 1]].filter(Boolean).map(p => p.coords);
                    this._dragGuide = window.DragGuide.start(refs);
                }
                this.showToast(`Moviendo punto ${index + 1}...`);
            });

            marker.on('drag', () => {
                if (!this.isPointDraggingAllowed()) return;
                const lngLat = marker.getLngLat();
                this.points[index].coords = [lngLat.lng, lngLat.lat];
                if (this._dragGuide) this._dragGuide.update(lngLat);
                this.updateDynamicCursorLine();
            });

            // Al soltar el marcador: ajuste a carretera, actualización del punto y recálculo de la ruta.
            // isDraggingMarker se mantiene 300 ms para que el clic de soltar no añada un punto nuevo.
            marker.on('dragend', () => {
                if (this._dragGuide) { this._dragGuide.end(); this._dragGuide = null; }
                document.body.classList.remove('om-dragging-point');
                // En modo análisis la edición está congelada: el marcador vuelve a su sitio sin tocar la ruta
                if (this.statsManager && this.statsManager.isOpen) {
                    if (this.points[index]) marker.setLngLat(this.points[index].coords);
                    return;
                }
                el.style.borderWidth = "2px";
                const lngLat = marker.getLngLat();
                const finalCoords = [lngLat.lng, lngLat.lat];

                this.points[index].coords = finalCoords;
                this.points[index].outOfRange = false;
                this.renderMarkers();

                if (this.points.length >= 2) {
                    this.showToast("Recalculando...");
                    this.calcularRutaBRouter();
                } else {
                    this.clearRoute();
                    this.routesList = [];
                    this.currentRouteIndex = 0;
                    this.currentRouteData = null;
                    this.renderMarkers();
                    this.updateStats("--", "--", "--", "--");
                    this.hideGraph();
                    this.updateAltButtonVisibility();
                }

                this.updateDynamicCursorLine();
                setTimeout(() => {
                    this.isDraggingMarker = false;
                }, 300);
            });

            this.markers.push(marker);
        });
        this.emit('points:changed', { count: this.points.length });
    },

    // Pestaña 'Puntos' del panel lateral: lista editable. Cada fila tiene número, nombre (editable),
    // subir, bajar, centrar el mapa en el punto y borrar.
    renderPointsListDrawer() {
        const container = document.getElementById("planner-points-items-container");
        const countLabel = document.getElementById("planner-points-count");
        if (!container) return;

        if (countLabel) countLabel.innerText = `(${this.points.length})`;
        container.innerHTML = "";

        if (this.points.length === 0) {
            container.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted); text-align: center; padding: 20px;">No hay puntos añadidos</div>`;
            return;
        }

        this.points.forEach((point, index) => {
            const itemRow = document.createElement("div");
            itemRow.style.cssText = `
                display: flex; align-items: center; justify-content: space-between;
                background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
                border-radius: 10px; padding: 8px 10px; gap: 8px; width: 100%; box-sizing: border-box;
            `;

            const badge = document.createElement("div");
            badge.style.cssText = `
                background: #121212; color: #00e5ff; border: 1.5px solid #00e5ff;
                border-radius: 50%; width: 24px; height: 24px; display: flex;
                align-items: center; justify-content: center; font-weight: bold; font-size: 0.75rem; flex-shrink: 0;
            `;
            badge.innerText = index + 1;

            const nameInput = document.createElement("input");
            nameInput.type = "text";
            nameInput.value = point.name;
            nameInput.style.cssText = `
                background: transparent; border: none; border-bottom: 1px dashed rgba(255,255,255,0.2);
                color: #fff; font-size: 0.85rem; flex: 1; min-width: 0; padding: 2px 4px; outline: none;
            `;
            ['click', 'focus', 'touchstart', 'pointerdown', 'keydown'].forEach(evt => {
                nameInput.addEventListener(evt, (e) => e.stopPropagation());
            });
            nameInput.addEventListener("input", (e) => {
                this.points[index].name = e.target.value;
                this.points[index].isCustomName = e.target.value.trim().length > 0;
            });

            const actionsDiv = document.createElement("div");
            actionsDiv.style.cssText = `display: flex; align-items: center; gap: 4px; flex-shrink: 0;`;

            const btnUp = document.createElement("button");
            btnUp.style.cssText = "background: transparent; border: none; cursor: pointer; padding: 2px; display: flex; align-items: center;";
            btnUp.innerHTML = `<span style="font-size: 14px; color: ${index === 0 ? '#444' : '#00e5ff'};">▲</span>`;
            btnUp.disabled = index === 0;
            btnUp.addEventListener("click", (e) => {
                e.stopPropagation();
                this.movePoint(index, -1);
            });

            const btnDown = document.createElement("button");
            btnDown.style.cssText = "background: transparent; border: none; cursor: pointer; padding: 2px; display: flex; align-items: center;";
            btnDown.innerHTML = `<span style="font-size: 14px; color: ${index === this.points.length - 1 ? '#444' : '#00e5ff'};">▼</span>`;
            btnDown.disabled = index === this.points.length - 1;
            btnDown.addEventListener("click", (e) => {
                e.stopPropagation();
                this.movePoint(index, 1);
            });

            const btnFocus = document.createElement("button");
            btnFocus.style.cssText = "background: transparent; border: none; cursor: pointer; padding: 4px; display: flex; align-items: center;";
            btnFocus.innerHTML = `<img src="ui-icons/fi-rr-location-crosshairs.svg" width="16" height="16" style="filter: brightness(0) saturate(100%) invert(77%); pointer-events: none;" alt="Ir">`;
            btnFocus.addEventListener("click", (e) => {
                e.stopPropagation();
                if (map) map.flyTo({ center: point.coords, zoom: 15 });
            });

            const btnDelete = document.createElement("button");
            btnDelete.style.cssText = "background: transparent; border: none; cursor: pointer; padding: 4px; display: flex; align-items: center; z-index: 5;";
            btnDelete.innerHTML = `<img src="ui-icons/fi-rr-trash.svg" width="16" height="16" style="filter: brightness(0) saturate(100%) invert(43%) sepia(93%) saturate(1352%) hue-rotate(334deg); pointer-events: none;" alt="Borrar">`;
            btnDelete.addEventListener("click", (e) => {
                e.stopPropagation();
                this.removePoint(index);
            });

            actionsDiv.appendChild(btnUp);
            actionsDiv.appendChild(btnDown);
            actionsDiv.appendChild(btnFocus);
            actionsDiv.appendChild(btnDelete);

            itemRow.appendChild(badge);
            itemRow.appendChild(nameInput);
            itemRow.appendChild(actionsDiv);
            container.appendChild(itemRow);
        });
    },

    // Pestaña 'Tramos' del panel lateral: para cada tramo permite cambiar el nombre, el color y el perfil.
    // Cambiar el perfil recalcula la ruta.
    renderSegmentsListDrawer() {
        const container = document.getElementById("planner-points-items-container");
        const countLabel = document.getElementById("planner-points-count");
        if (!container) return;

        this.syncSegmentsArray();
        if (countLabel) countLabel.innerText = `(${this.segments.length})`;
        container.innerHTML = "";

        if (this.segments.length === 0) {
            container.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted); text-align: center; padding: 20px;">Se necesitan al menos 2 puntos para generar segmentos</div>`;
            return;
        }

        const prevScroll = container.scrollTop; // se conserva al repintar (marcar casillas, unir...)
        this.renderSegmentsToolbar(container);

        // Lista de perfiles del selector de cada tramo, agrupados. Al añadir un perfil nuevo hay que
        // añadirlo aquí (y en formatBRouterTime, updateDefaultProfileStatus y el HTML).
        const profileGroups = this.getProfileGroups();

        this.segments.forEach((seg, index) => {
            const itemRow = document.createElement("div");
            itemRow.style.cssText = `
                display: flex; flex-direction: column; gap: 8px;
                background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
                border-radius: 10px; padding: 10px; width: 100%; box-sizing: border-box;
            `;

            const topRow = document.createElement("div");
            topRow.style.cssText = `display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%;`;

            const badge = document.createElement("div");
            badge.style.cssText = `
                background: #121212; color: #00e5ff; border: 1.5px solid #00e5ff;
                border-radius: 6px; width: 26px; height: 26px; display: flex;
                align-items: center; justify-content: center; font-weight: bold; font-size: 0.7rem; flex-shrink: 0;
            `;
            badge.innerText = `S${index + 1}`;

            const nameInput = document.createElement("input");
            nameInput.type = "text";
            nameInput.value = seg.name;
            nameInput.style.cssText = `
                background: transparent; border: none; border-bottom: 1px dashed rgba(255,255,255,0.2);
                color: #fff; font-size: 0.85rem; flex: 1; min-width: 0; padding: 2px 4px; outline: none;
            `;
            ['click', 'focus', 'touchstart', 'pointerdown', 'keydown'].forEach(evt => {
                nameInput.addEventListener(evt, (e) => e.stopPropagation());
            });
            nameInput.addEventListener("input", (e) => {
                this.segments[index].name = e.target.value;
            });

            const colorInput = document.createElement("input");
            colorInput.type = "color";
            colorInput.value = seg.color || "#00e5ff";
            colorInput.style.cssText = `
                width: 26px; height: 26px; border: none; border-radius: 50%;
                background: transparent; cursor: pointer; padding: 0; flex-shrink: 0;
            `;
            colorInput.addEventListener("click", (e) => e.stopPropagation());
            colorInput.addEventListener("input", (e) => {
                this.segments[index].color = e.target.value;
                if (this.currentRouteData) {
                    this.paintAllRoutes();
                }
            });

            if (this.segSelectMode) {
                const cb = document.createElement("input");
                cb.type = "checkbox";
                cb.checked = this.selectedSegs.has(index);
                cb.style.cssText = "width: 18px; height: 18px; accent-color: #00e5ff; flex-shrink: 0; cursor: pointer;";
                ['click', 'touchstart', 'pointerdown'].forEach(evt => cb.addEventListener(evt, (e) => e.stopPropagation()));
                cb.addEventListener("change", () => {
                    if (cb.checked) this.selectedSegs.add(index); else this.selectedSegs.delete(index);
                    this.renderSegmentsListDrawer();
                });
                topRow.appendChild(cb);
            }
            topRow.appendChild(badge);
            topRow.appendChild(nameInput);
            // Acceso directo al editor de track: abre el editor con este tramo ya marcado como A→B
            if (window.TrackEditor && typeof window.TrackEditor.open === 'function') {
                const editBtn = document.createElement("button");
                editBtn.type = "button";
                editBtn.title = "Editar este tramo en el editor de track";
                editBtn.setAttribute("aria-label", `Editar tramo ${index + 1}`);
                editBtn.style.cssText = `
                    width: 28px; height: 28px; border-radius: 50%; flex-shrink: 0; cursor: pointer; padding: 0;
                    background: rgba(0,229,255,0.1); border: 1px solid rgba(0,229,255,0.35);
                    display: flex; align-items: center; justify-content: center;
                `;
                editBtn.innerHTML = '<img src="./ui-icons/fi-rr-pencil.svg" width="14" height="14" alt="" style="filter: brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg); pointer-events: none;">';
                ['click', 'touchstart', 'pointerdown'].forEach(evt => editBtn.addEventListener(evt, (e) => e.stopPropagation()));
                editBtn.addEventListener("click", () => {
                    const c = this.segments[index] && this.segments[index].coordinates;
                    if (!Array.isArray(c) || c.length < 2) { this.showToast("Este tramo aún no tiene trazado calculado"); return; }
                    window.TrackEditor.open({ coords: c });
                });
                topRow.appendChild(editBtn);
            }
            topRow.appendChild(colorInput);

            const bottomRow = document.createElement("div");
            bottomRow.style.cssText = `display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; border-top: 1px solid rgba(255,255,255,0.05); padding-top: 6px;`;

            const profileLabel = document.createElement("span");
            profileLabel.style.cssText = "font-size: 0.75rem; color: #aaa;";
            profileLabel.innerText = "Perfil del tramo:";

            const profileSelect = document.createElement("select");
            profileSelect.style.cssText = `
                background: rgba(18,18,20,0.9); color: #00e5ff; border: 1px solid rgba(0,229,255,0.3);
                border-radius: 6px; padding: 2px 6px; font-size: 0.75rem; outline: none; cursor: pointer;
            `;

            if (seg.profile && !profileGroups.some(g => g.options.some(o => o.value === seg.profile))) {
                const extra = document.createElement("option");
                extra.value = seg.profile;
                extra.innerText = this.getProfileLabel(seg.profile);
                extra.selected = true;
                profileSelect.appendChild(extra);
            }

            profileGroups.forEach(group => {
                const optGroup = document.createElement("optgroup");
                optGroup.label = group.label;
                group.options.forEach(opt => {
                    const optEl = document.createElement("option");
                    optEl.value = opt.value;
                    optEl.innerText = opt.label;
                    if (seg.profile === opt.value) {
                        optEl.selected = true;
                    }
                    optGroup.appendChild(optEl);
                });
                profileSelect.appendChild(optGroup);
            });

            ['click', 'focus', 'touchstart', 'pointerdown'].forEach(evt => {
                profileSelect.addEventListener(evt, (e) => e.stopPropagation());
            });

            profileSelect.addEventListener("change", (e) => {
                this.segments[index].profile = e.target.value;
                this.refreshPointsOutOfRangeState();
                this.renderMarkers();
                this.showToast(`Tramo ${index + 1} actualizado`);
                if (this.points.length >= 2) {
                    this.calcularRutaBRouter();
                }
            });

            bottomRow.appendChild(profileLabel);
            bottomRow.appendChild(profileSelect);

            itemRow.appendChild(topRow);
            itemRow.appendChild(bottomRow);
            if (this.isSegmentLocked(index)) {
                const lockNote = document.createElement("div");
                lockNote.style.cssText = "font-size: 0.68rem; color: #8aa; padding-left: 2px;";
                lockNote.innerText = "Tramo unido: trazado fijado";
                itemRow.appendChild(lockNote);
            }
            container.appendChild(itemRow);
        });
        container.scrollTop = prevScroll;
    },

    // ------------------------------------------------------------------
    // SECCIÓN K: Gráfica de elevación
    // ------------------------------------------------------------------
    // Dibuja el perfil de elevación como un SVG dentro de 'elevation-svg-wrapper':
    // eje X = distancia acumulada, eje Y = altitud (con margen del 10 %), rejilla y etiquetas.
    // Muestra el rango mínimo/máximo en 'graph-elevation-range'.
    renderElevationGraph(coordinates) {
        const wrapper = document.getElementById("elevation-svg-wrapper");
        const rangeLabel = document.getElementById("graph-elevation-range");
        if (!wrapper || !coordinates || coordinates.length === 0) return;

        const elevations = coordinates.map(c => c[2] !== undefined ? c[2] : 0);
        const minEleRaw = Math.min(...elevations);
        const maxEleRaw = Math.max(...elevations);

        const paddingEle = Math.max(5, (maxEleRaw - minEleRaw) * 0.1);
        const minEle = Math.floor(minEleRaw - paddingEle);
        const maxEle = Math.ceil(maxEleRaw + paddingEle);
        const rangeEle = maxEle - minEle || 1;

        if (rangeLabel) rangeLabel.innerText = `${Math.round(minEleRaw)} m / ${Math.round(maxEleRaw)} m`;

        let totalDistM = 0;
        const distances = [0];
        for (let i = 0; i < coordinates.length - 1; i++) {
            const p1 = coordinates[i],
                p2 = coordinates[i + 1];
            const d = this.haversine(p1[1], p1[0], p2[1], p2[0]);
            totalDistM += d;
            distances.push(totalDistM);
        }

        const width = wrapper.clientWidth || 350;
        const height = 110;
        const marginLeft = 40;
        const marginBottom = 20;
        const effectiveWidth = width - marginLeft - 10;
        const effectiveHeight = height - marginBottom - 10;

        let polylinePoints = "";
        let polygonPoints = `${marginLeft},${height - marginBottom} `;

        coordinates.forEach((c, i) => {
            const distRatio = totalDistM > 0 ? distances[i] / totalDistM : 0;
            const x = marginLeft + distRatio * effectiveWidth;
            const ele = elevations[i];
            const y = (height - marginBottom) - ((ele - minEle) / rangeEle) * effectiveHeight;

            polylinePoints += `${x.toFixed(1)},${y.toFixed(1)} `;
            polygonPoints += `${x.toFixed(1)},${y.toFixed(1)} `;
        });
        polygonPoints += `${marginLeft + effectiveWidth},${height - marginBottom}`;

        let gridLinesY = "";
        let labelsY = "";
        const stepsY = 4;
        for (let i = 0; i <= stepsY; i++) {
            const val = minEle + (rangeEle / stepsY) * i;
            const y = (height - marginBottom) - (i / stepsY) * effectiveHeight;

            gridLinesY += `<line x1="${marginLeft}" y1="${y}" x2="${width - 10}" y2="${y}" stroke="rgba(255,255,255,0.1)" stroke-dasharray="3,3" />`;
            labelsY += `<text x="${marginLeft - 6}" y="${y + 3}" fill="#888" font-size="9" text-anchor="end" font-family="sans-serif">${Math.round(val)}</text>`;
        }

        let gridLinesX = "";
        let labelsX = "";
        const stepsX = 3;
        for (let i = 0; i <= stepsX; i++) {
            const distVal = (totalDistM / stepsX) * i;
            const x = marginLeft + (i / stepsX) * effectiveWidth;

            if (i > 0 && i < stepsX) {
                gridLinesX += `<line x1="${x}" y1="10" x2="${x}" y2="${height - marginBottom}" stroke="rgba(255,255,255,0.1)" stroke-dasharray="3,3" />`;
            }

            let distStr = "";
            if (totalDistM < 1000) {
                distStr = `${Math.round(distVal)} m`;
            } else {
                distStr = `${(distVal / 1000).toFixed(1).replace('.', ',')} km`;
            }

            if (i > 0) {
                labelsX += `<text x="${x}" y="${height - 4}" fill="#888" font-size="9" text-anchor="middle" font-family="sans-serif">${distStr}</text>`;
            }
        }

        wrapper.innerHTML = `
            <svg width="100%" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" style="overflow: visible;">
                <defs>
                    <linearGradient id="elevation-gradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stop-color="#00e5ff" stop-opacity="0.35"/>
                        <stop offset="100%" stop-color="#00e5ff" stop-opacity="0.0"/>
                    </linearGradient>
                </defs>

                ${gridLinesY}
                ${gridLinesX}
                <line x1="${marginLeft}" y1="${height - marginBottom}" x2="${width - 10}" y2="${height - marginBottom}" stroke="rgba(255,255,255,0.2)" />
                <line x1="${marginLeft}" y1="10" x2="${marginLeft}" y2="${height - marginBottom}" stroke="rgba(255,255,255,0.2)" />

                ${labelsY}
                ${labelsX}

                <polygon points="${polygonPoints}" fill="url(#elevation-gradient)" />
                <polyline points="${polylinePoints}" fill="none" stroke="#00e5ff" stroke-width="2" stroke-linejoin="round" />
            </svg>
        `;
    }
};

// Se expone el planificador globalmente (lo usan otros archivos, p. ej. exporter.js).
window.RoutePlanner = RoutePlanner;
// Arranque: inicializa el planificador cuando el DOM está listo.
document.addEventListener("DOMContentLoaded", () => RoutePlanner.init());
