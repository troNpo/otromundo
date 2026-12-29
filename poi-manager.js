// ==========================================
// POI-MANAGER.JS - Módulo independiente de Puntos de Interés (POIs) con iconos pois_otromundo y turn-icons
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este módulo permite crear, editar, mover, persistir y exportar Puntos de Interés (POIs)
// personalizados sobre el mapa, con soporte opcional para integrarlos como puntos de paso
// activos dentro del trazado calculado por RoutePlanner / BRouter.
//
// Flujo de funcionamiento:
//   1. Al arrancar (init), recupera los POIs guardados y la preferencia de etiquetas desde
//      localStorage.
//   2. Inyecta el botón flotante '#planner-btn-add-poi' en la barra vertical de controles
//      ('#planner-zoom-controls') y una tercera pestaña 'POIs' ('#tab-btn-pois') en el panel
//      lateral de gestión de ruta ('#side-panel-points-list').
//   3. Intercepta ('hookPlannerInputMethods') RoutePlanner.addPoint y el clic del mapa:
//      cuando 'isPlacingMode' está activo, tocar el mapa o pulsar "Añadir POI" crea un POI
//      sin alterar la ruta calculada y abre su modal de edición.
//   4. En la pestaña 'POIs' ofrece una tarjeta unificada de creación rápida mediante:
//      - Botón en el centro del mapa (diana).
//      - Entrada directa de coordenadas decimales o URIs 'geo:' / enlaces de mapas.
//      - Buscador Nominatim reutilizando 'window.OtroMundoGeocoder.search'.
//   5. Renderiza cada POI como un maplibregl.Marker con su SVG original ('pois_otromundo/' o
//      'turn-icons/') y etiqueta tipográfica cuya visibilidad depende de 'alwaysShowLabels' o
//      de la proximidad al puntero/diana. Si está integrado en la ruta ('asRoutePoint'), muestra
//      una insignia numérica de paso y oculta el círculo genérico de RoutePlanner.
//   6. Se registra en el exportador ('registerExportProvider' -> RouteExporter.registerWaypointProvider) con
//      getExportablePois(): el exportador escribe los POIs como <wpt> en GPX y como carpeta <Folder> con estilos de
//      icono en KML/KMZ, convirtiendo la descripción de texto plano a HTML para OruxMaps.
//   7. Se suscribe a los eventos de RoutePlanner 'route:cleared' y 'points:changed' (sin parchear sus métodos).
//
// Dependencias externas:
//   - window.map / maplibregl: instancia global de MapLibre GL y librería MapLibre.
//   - window.RoutePlanner: planificador principal (usa points, segments, markers, addPoint,
//     syncSegmentsArray, refreshAutoPointNames, renderMarkers, renderActiveDrawerTab,
//     calcularRutaBRouter, activeTab, showToast).
//   - window.OtroMundoGeocoder: API compartida definida en geocoder.js para consultas Nominatim.
//   - window.RouteExporter (o RouteExporter global): exportador de archivos GPX y KML.
//   - HTML (index.html): '#planner-zoom-controls', '#planner-btn-add', '#side-panel-points-list',
//     '#tab-btn-points', '#tab-btn-segments', '#planner-points-items-container'.
//   - Iconos UI: 'ui-icons/fi-rr-map-marker-plus.svg', 'fi-rr-square-plus.svg',
//     'fi-rr-route.svg', 'fi-rr-location-crosshairs.svg', 'fi-rr-pencil.svg', 'fi-rr-trash.svg'.
//   - Carpetas de iconos: 'pois_otromundo/<categoria>/<archivo>.svg' (69 iconos) y
//     'turn-icons/<archivo>.svg'.
//
// Favoritos y papelera (localStorage, independientes de la lista de POIs del mapa):
//   - otromundo_poi_favorites ...... copias de los POIs marcados con la estrella (poi.fav = true). Se mantienen al día solas
//                                    (saveToStorage -> syncFavorites) y SOBREVIVEN a borrar el POI o vaciar la lista.
//   - otromundo_poi_trash .......... POIs borrados que no eran favoritos { poi, deletedAt } (máx. 100 y 30 días).
//   La subpestaña «Mis POIs | Favoritos | Papelera» de la pestaña POIs (listView) permite añadir de nuevo al mapa o restaurar.
//
// Almacenamiento local (localStorage):
//   - otromundo_custom_pois ........ array JSON de objetos POI { id, name, category, customIcon,
//                                    customColor, customLabel, description, asRoutePoint, osmId (opcional),
//                                    coords: [lng, lat], createdAt }.
//   - otromundo_pois_always_labels . 'true' / 'false' (mostrar siempre los nombres sobre los pines).
// ------------------------------------------------------------------

const PoiManager = {
    // ESTADO INTERNO Y CLAVES DE PERSISTENCIA:
    pois: [],
    markers: [],
    markerEntries: [],
    isPlacingMode: false,
    movingPoiId: null,
    movingOrigin: null,         // posición, cota y opciones al empezar a mover (para «Cancelar»)
    alwaysShowLabels: false,
    storageKey: "otromundo_custom_pois",
    favKey: "otromundo_poi_favorites",
    trashKey: "otromundo_poi_trash",
    TRASH_MAX: 100,
    TRASH_DAYS: 30,
    favorites: [],              // copias de los POIs favoritos (ver cabecera)
    trash: [],                  // [{ poi, deletedAt }]
    listView: "mine",           // subpestaña de la pestaña POIs: "mine" | "favs" | "trash"
    labelsPrefKey: "otromundo_pois_always_labels",
    publicBaseUrl: "https://tronpo.github.io/otromundo/",
    hoveredPoiId: null,
    // Gestión en lote del panel de POIs: modo selección, ids marcados y confirmación inline de borrado.
    isSelectMode: false,
    selectedPoiIds: new Set(),
    confirmBulkDelete: false,
    lastMouseLngLat: null,
    _proximityRafId: null,

       // Presets principales usando rutas exactas verificadas en pois_otromundo/
    categories: [
        { id: "general", label: "Punto de Interés", icon: "pois_otromundo/generic.svg", color: "#00e5ff" },
        { id: "water", label: "Agua / Fuente", icon: "pois_otromundo/amenity/drinking_water.svg", color: "#00b0ff" },
        { id: "peak", label: "Cima / Collado", icon: "pois_otromundo/natural/peak.svg", color: "#00e676" },
        { id: "shelter", label: "Refugio / Vivac", icon: "pois_otromundo/tourism/alpinehut.svg", color: "#00e5ff" },
        { id: "viewpoint", label: "Mirador / Vista", icon: "pois_otromundo/tourism/viewpoint.svg", color: "#00e5ff" },
        { id: "danger", label: "Precaución / Paso", icon: "pois_otromundo/barrier/gate.svg", color: "#ff3b30" }
    ],
    // Traducciones al español para pois_otromundo/ y turn-icons/
    iconSpanishNames: {
        // tourism
        "alpinehut.svg": "Refugio Guardado",
        "camping.svg": "Camping / Acampada",
        "caravan_park.svg": "Área Autocaravanas",
        "guidepost.svg": "Poste Indicador",
        "hotel.svg": "Hotel / Alojamiento",
        "museum.svg": "Museo",
        "office.svg": "Oficina Turismo",
        "picnic.svg": "Área de Picnic",
        "terminal.svg": "Terminal / Estación",
        "viewpoint.svg": "Mirador",
        "wilderness_hut.svg": "Refugio Libre / Vivac",
        // natural
        "cave.svg": "Cueva / Sima",
        "peak.svg": "Cima / Pico",
        "saddle.svg": "Collado / Portillo",
        "spring.svg": "Manantial / Naciente",
        "waterfall.svg": "Cascada / Salto",
        // amenity
        "bench.svg": "Banco / Descanso",
        "bicycle_repair_station.svg": "Taller Bici",
        "charging_station.svg": "Punto de Carga",
        "drinking_water.svg": "Agua Potable",
        "emergency_phone.svg": "Teléfono SOS",
        "firestation.svg": "Bomberos",
        "fountain.svg": "Fuente",
        "fuel.svg": "Gasolinera",
        "hospital.svg": "Hospital / Urgencias",
        "hunting_stand.svg": "Puesto de Caza / Observación",
        "pharmacy.svg": "Farmacia",
        "police.svg": "Policía / Guardia",
        "restaurant.svg": "Restaurante / Comida",
        "shelter.svg": "Refugio / Cubierto",
        "toilets.svg": "Aseos / WC",
        // historic
        "archaeological_site.svg": "Yacimiento Arqueológico",
        "bust.svg": "Busto / Escultura",
        "castle.svg": "Castillo",
        "city_gate.svg": "Puerta Histórica",
        "fort.svg": "Fuerte",
        "fortress.svg": "Fortaleza",
        "manor.svg": "Casona / Palacio Rural",
        "memorial.svg": "Memorial",
        "monument.svg": "Monumento",
        "obelisk.svg": "Obelisco / Hito",
        "palace.svg": "Palacio",
        "plaque.svg": "Placa Conmemorativa",
        "shrine.svg": "Ermita / Santuario",
        "statue.svg": "Estatua",
        "stone.svg": "Monolito / Piedra",
        // highway
        "bus_stop.svg": "Parada de Bus",
        "ford.svg": "Vado de Río",
        "mountain_pass.svg": "Puerto de Montaña",
        // barrier
        "cattle_grid.svg": "Paso Canadiense",
        "cycle_barrier.svg": "Barrera Ciclista",
        "full-height_turnstile.svg": "Torno Alto",
        "gate.svg": "Cancilla / Puerta",
        "kissing_gate.svg": "Portillo Peatonal",
        "level_crossing.svg": "Paso a Nivel",
        "level_crossing2.svg": "Paso a Nivel (2)",
        "level_crossing_incomplete.svg": "Paso sin Barrera",
        "lift_gate.svg": "Barrera Levadiza",
        "motorcycle_barrier.svg": "Barrera Moto",
        "stile.svg": "Escalera de Cercado",
        "toll_booth.svg": "Peaje / Control",
        // man_made
        "cross.svg": "Cruz / Cima",
        "lighthouse.svg": "Faro",
        "tower_defensive.svg": "Torre / Atalaya",
        "watermill.svg": "Molino de Agua",
        "windmill.svg": "Molino de Viento",
        // shop
        "bicycle.svg": "Tienda de Bicis",
        "outdoor.svg": "Tienda de Montaña",
        "pet.svg": "Animales / Veterinaria",
        "supermarket.svg": "Supermercado / Víveres",
                // generic / folder fallbacks / nuevos
        "generic.svg": "Punto Genérico",
        "amenity.svg": "Servicio / Equipamiento",
        "barrier.svg": "Barrera / Paso",
        "highway.svg": "Vía / Camino",
        "historic.svg": "Lugar Histórico",
        "man_made.svg": "Infraestructura",
        "natural.svg": "Elemento Natural",
        "shop.svg": "Comercio / Tienda",
        "tourism.svg": "Punto Turístico",
        "cam.svg": "Cámara / Punto Fotográfico",
        "volcano.svg": "Volcán",
        "agua.svg": "Agua / Lámina de Agua",
        "arbol.svg": "Árbol Singular / Arboleda",
        "ave.svg": "Observación de Aves",
        "fauna.svg": "Fauna / Avistamiento",
        "flora.svg": "Flora / Botánica",
        // turn-icons (iconos de dirección y giros; el total se calcula a partir de turnIconsCatalog)
        "start.svg": "Inicio / Salida",
        "arrive.svg": "Llegada / Destino",
        "continue.svg": "Continuar Recto",
        "turn_left.svg": "Girar a la Izquierda",
        "turn_right.svg": "Girar a la Derecha",
        "turn_slight_left.svg": "Giro Suave Izquierda",
        "turn_slight_right.svg": "Giro Suave Derecha",
        "turn_sharp_left.svg": "Giro Cerrado Izquierda",
        "turn_sharp_right.svg": "Giro Cerrado Derecha",
        "uturn.svg": "Cambio de Sentido (U)",
        "fork.svg": "Bifurcación",
        "fork_slight_left.svg": "Bifurcación Izquierda",
        "fork_slight_right.svg": "Bifurcación Derecha",
        "fork_straight.svg": "Bifurcación Recto",
        "straight_left.svg": "Recto / Izquierda",
        "straight_right.svg": "Recto / Derecha",
        "off_ramp_left.svg": "Desvío / Salida Izquierda",
        "off_ramp_right.svg": "Desvío / Salida Derecha",
        "roundabout_sharp_right.svg": "Glorieta: Derecha Cerrada",
        "roundabout_right.svg": "Glorieta: Salida Derecha",
        "roundabout_slight_right.svg": "Glorieta: Salida Suave Der.",
        "roundabout_straight.svg": "Glorieta: Seguir Recto",
        "roundabout_slight_left.svg": "Glorieta: Salida Suave Izq.",
        "roundabout_left.svg": "Glorieta: Salida Izquierda",
        "roundabout_sharp_left.svg": "Glorieta: Cambio de Sentido",
        "close.svg": "Paso Cerrado / Fin"
    },

       // Catálogo de carpetas de pois_otromundo/ (84 iconos)
    folderCatalog: [
        {
            id: "",
            label: "General",
            color: "#00e5ff",
            icons: ["generic.svg"]
        },
        {
            id: "natural",
            label: "Naturaleza y Relieve",
            color: "#00e676",
            icons: ["natural.svg", "peak.svg", "saddle.svg", "spring.svg", "waterfall.svg", "cave.svg", "volcano.svg", "agua.svg", "arbol.svg", "ave.svg", "fauna.svg", "flora.svg"]
        },
        {
            id: "tourism",
            label: "Turismo, Refugios y Miradores",
            color: "#00e5ff",
            icons: ["tourism.svg", "alpinehut.svg", "wilderness_hut.svg", "viewpoint.svg", "guidepost.svg", "cam.svg", "camping.svg", "picnic.svg", "hotel.svg", "caravan_park.svg", "office.svg", "museum.svg", "terminal.svg"]
        },
        {
            id: "amenity",
            label: "Agua y Servicios",
            color: "#ffab40",
            icons: ["amenity.svg", "drinking_water.svg", "fountain.svg", "shelter.svg", "restaurant.svg", "bench.svg", "toilets.svg", "bicycle_repair_station.svg", "hospital.svg", "pharmacy.svg", "emergency_phone.svg", "police.svg", "firestation.svg", "hunting_stand.svg", "fuel.svg", "charging_station.svg"]
        },
        {
            id: "barrier",
            label: "Barreras y Pasos",
            color: "#ff3b30",
            icons: ["barrier.svg", "gate.svg", "kissing_gate.svg", "stile.svg", "cattle_grid.svg", "lift_gate.svg", "cycle_barrier.svg", "motorcycle_barrier.svg", "full-height_turnstile.svg", "level_crossing.svg", "level_crossing2.svg", "level_crossing_incomplete.svg", "toll_booth.svg"]
        },
        {
            id: "highway",
            label: "Vías y Puertos",
            color: "#ffea00",
            icons: ["highway.svg", "mountain_pass.svg", "ford.svg", "bus_stop.svg"]
        },
        {
            id: "historic",
            label: "Patrimonio e Historia",
            color: "#d500f9",
            icons: ["historic.svg", "castle.svg", "fortress.svg", "fort.svg", "archaeological_site.svg", "shrine.svg", "monument.svg", "memorial.svg", "statue.svg", "bust.svg", "obelisk.svg", "stone.svg", "plaque.svg", "city_gate.svg", "palace.svg", "manor.svg"]
        },
        {
            id: "man_made",
            label: "Infraestructuras y Construcciones",
            color: "#b0bec5",
            icons: ["man_made.svg", "cross.svg", "tower_defensive.svg", "watermill.svg", "windmill.svg", "lighthouse.svg"]
        },
        {
            id: "shop",
            label: "Comercios y Tiendas",
            color: "#ff4081",
            icons: ["shop.svg", "outdoor.svg", "bicycle.svg", "supermarket.svg", "pet.svg"]
        }
    ],
    // Catálogo de iconos direccionales en turn-icons/ (el contador del modal se calcula a partir de él)
    turnIconsCatalog: [
        {
            id: "turn-basic",
            label: "Giros y Sentido",
            color: "#00e5ff",
            icons: [
                "continue.svg",
                "turn_left.svg",
                "turn_right.svg",
                "turn_slight_left.svg",
                "turn_slight_right.svg",
                "turn_sharp_left.svg",
                "turn_sharp_right.svg",
                "uturn.svg"
            ]
        },
        {
            id: "turn-forks",
            label: "Bifurcaciones y Desvíos",
            color: "#ffab40",
            icons: [
                "fork.svg",
                "fork_slight_left.svg",
                "fork_slight_right.svg",
                "fork_straight.svg",
                "straight_left.svg",
                "straight_right.svg",
                "off_ramp_left.svg",
                "off_ramp_right.svg"
            ]
        },
               {
            id: "turn-roundabouts",
            label: "Glorietas / Rotondas",
            color: "#ffea00",
            icons: [
                "roundabout_sharp_right.svg",
                "roundabout_right.svg",
                "roundabout_slight_right.svg",
                "roundabout_straight.svg",
                "roundabout_slight_left.svg",
                "roundabout_left.svg",
                "roundabout_sharp_left.svg"
            ]
        },

        {
            id: "turn-endpoints",
            label: "Inicio, Meta y Cierres",
            color: "#00e676",
            icons: [
                "start.svg",
                "arrive.svg",
                "close.svg"
            ]
        }
    ],

    // ------------------------------------------------------------------
    // SECCIÓN A: Inicialización, almacenamiento y utilidades de iconos
    // ------------------------------------------------------------------
    init() {
        this.loadFromStorage();
        this.injectFloatingButton();
        this.injectPoisTabInDrawer();
        this.optimizePointsDrawerLayout();
        this.hookPlannerInputMethods();
        this.setupMapListeners();
        this.hookRoutePointCreationBlock();
        this.hookRouteSyncListeners();
        this.registerExportProvider();
    },

    // Optimiza la altura flexible del contenedor de Puntos, Segmentos y POIs para PC y móvil
    optimizePointsDrawerLayout() {
        const applyLayoutFix = () => {
            const panel = document.getElementById("side-panel-points-list");
            const body = panel?.querySelector(".side-drawer-body");
            const listContainer = document.getElementById("planner-points-items-container");

            if (body) {
                body.style.display = "flex";
                body.style.flexDirection = "column";
                body.style.height = "calc(100% - 56px)";
                body.style.maxHeight = "none";
                body.style.overflow = "hidden";
                body.style.boxSizing = "border-box";
            }

            if (listContainer) {
                listContainer.style.flex = "1 1 auto";
                listContainer.style.minHeight = "0";
                listContainer.style.maxHeight = "none";
                listContainer.style.overflowY = "auto";
                listContainer.style.paddingBottom = "24px";
            }
        };

        applyLayoutFix();
        const waitDrawer = setInterval(() => {
            if (document.getElementById("planner-points-items-container")) {
                applyLayoutFix();
                clearInterval(waitDrawer);
            }
        }, 150);
    },

    // Evita que al arrastrar un POI en modo mover se añadan puntos de ruta en el mapa
    hookRoutePointCreationBlock() {
        const waitForPlanner = setInterval(() => {
            const planner = window.RoutePlanner;
            if (!planner || typeof planner.addPoint !== "function" || planner._poiMoveBlockHooked) return;
            planner._poiMoveBlockHooked = true;
            clearInterval(waitForPlanner);

            const origAddPoint = planner.addPoint.bind(planner);
            planner.addPoint = (...args) => {
                if (this.movingPoiId) {
                    return;
                }
                return origAddPoint(...args);
            };
        }, 150);
    },

    // Activa el arrastre únicamente para el POI indicado. Muestra un banner fijo con «Cancelar» (devuelve el pin a su sitio)
    // y «Listo». Al terminar, el modal de edición se vuelve a abrir (opts.reopen = false lo evita).
    startMovingPoi(poiId, opts = {}) {
        const poi = this.pois.find(p => p.id === poiId);
        if (!poi) return;

        this.movingPoiId = poiId;
        this.movingOrigin = {
            coords: [poi.coords[0], poi.coords[1]],
            hasEle: Object.prototype.hasOwnProperty.call(poi, "ele"), ele: poi.ele, eleSource: poi.eleSource,
            reopen: opts.reopen !== false
        };
        this.syncMarkersDraggableState();
        this.showMoveBanner(poi);
    },

    // Desactiva el modo de reposicionamiento y devuelve todos los pines a estado fijo
    stopMovingPoi() {
        if (!this.movingPoiId) { this.hideMoveBanner(); return; }
        this.movingPoiId = null;
        this.movingOrigin = null;
        this.syncMarkersDraggableState();
        this.hideMoveBanner();
    },

    // Termina el modo mover. commit=false devuelve el POI a la posición (y cota) con la que empezó.
    finishMovingPoi(commit) {
        const id = this.movingPoiId;
        if (!id) { this.hideMoveBanner(); return; }
        const origin = this.movingOrigin;
        const entry = this.markerEntries.find(e => e.poi && e.poi.id === id);
        const poi = (entry && entry.poi) || this.pois.find(p => p.id === id);
        if (!commit && poi && origin) {
            poi.coords = [origin.coords[0], origin.coords[1]];
            if (origin.hasEle) { poi.ele = origin.ele; if (origin.eleSource !== undefined) poi.eleSource = origin.eleSource; }
            else { delete poi.ele; delete poi.eleSource; }
            try { entry?.marker?.setLngLat(poi.coords); } catch (_) { /* el marcador se repinta al siguiente render */ }
            this.saveToStorage();
            if (poi.asRoutePoint) this.syncPoiWithRoute(poi, true);
            this.refreshDrawerListIfActive();
            this.scheduleLabelVisibilityUpdate();
        }
        const reopen = Boolean(origin && origin.reopen);
        this.stopMovingPoi();
        if (poi) window.RoutePlanner?.showToast?.(commit ? `Posición de "${poi.name}" fijada` : `Movimiento cancelado: "${poi.name}" vuelve a su sitio`);
        if (reopen && poi) this.openEditModal(id);
    },

    // Banner superior fijo mientras se mueve un POI
    showMoveBanner(poi) {
        this.hideMoveBanner();
        const el = document.createElement("div");
        el.id = "poi-move-banner";
        el.style.cssText = "position: fixed; top: calc(env(safe-area-inset-top, 0px) + 66px); left: 50%; transform: translateX(-50%); width: min(92vw, 420px); box-sizing: border-box; z-index: 21000; background: rgba(18,18,20,0.96); border: 1.5px solid #00e5ff; border-radius: 14px; padding: 9px 10px 9px 13px; display: flex; align-items: center; gap: 8px; color: #fff; font-family: sans-serif; box-shadow: 0 6px 20px rgba(0,0,0,0.55);";
        el.innerHTML = `
            <div style="flex: 1; min-width: 0;">
                <div style="font-size: 0.8rem; font-weight: bold; color: #00e5ff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${this.ICO("expand", 13)} Moviendo «${this.escapeHtml(poi.name)}»</div>
                <div id="poi-move-banner-sub" style="font-size: 0.72rem; color: #aaa; margin-top: 1px;">Arrastra el pin a su nueva posición</div>
            </div>
            <button id="poi-move-cancel" type="button" style="background: transparent; border: 1px solid rgba(255,255,255,0.3); color: #ddd; border-radius: 9px; padding: 8px 11px; font-size: 0.78rem; font-weight: bold; cursor: pointer; white-space: nowrap;">Cancelar</button>
            <button id="poi-move-done" type="button" style="background: #00e5ff; border: none; color: #121212; border-radius: 9px; padding: 8px 14px; font-size: 0.8rem; font-weight: bold; cursor: pointer; white-space: nowrap;">Listo</button>`;
        document.body.appendChild(el);
        el.querySelector("#poi-move-cancel").addEventListener("click", () => this.finishMovingPoi(false));
        el.querySelector("#poi-move-done").addEventListener("click", () => this.finishMovingPoi(true));
        this._moveEscHandler = (e) => { if (e.key === "Escape") this.finishMovingPoi(false); };
        document.addEventListener("keydown", this._moveEscHandler);
    },

    updateMoveBanner(text) {
        const sub = document.getElementById("poi-move-banner-sub");
        if (sub) sub.textContent = text;
    },

    hideMoveBanner() {
        document.getElementById("poi-move-banner")?.remove();
        if (this._moveEscHandler) { document.removeEventListener("keydown", this._moveEscHandler); this._moveEscHandler = null; }
    },

    // Solo es arrastrable el POI que esté explícitamente en modo mover desde su modal
    isPoiDraggable(poiId) {
        return Boolean(this.movingPoiId && this.movingPoiId === poiId);
    },

    // Sincroniza la propiedad draggable y el cursor CSS de todos los marcadores activos
    syncMarkersDraggableState() {
        this.markerEntries.forEach(entry => {
            const { poi, marker, wrapper } = entry;
            const canDrag = this.isPoiDraggable(poi.id);
            if (marker && typeof marker.setDraggable === "function") {
                marker.setDraggable(canDrag);
            }
            if (wrapper) {
                wrapper.style.cursor = canDrag ? "grab" : "pointer";
                wrapper.style.zIndex = canDrag ? "25" : "";
            }
        });
    },

    getFolderCatalog() {
        return this.folderCatalog;
    },

    isTurnIconPath(iconPath) {
        return typeof iconPath === "string" && iconPath.startsWith("turn-icons/");
    },

    // Genera el HTML visual de un icono respetando su estética original
    renderIconPreviewHTML(iconPath, sizePx = 26) {
        const isTurnIcon = this.isTurnIconPath(iconPath);
        const h = isTurnIcon ? sizePx : Math.round(sizePx * 1.19);
        return `<img src="${iconPath}" width="${sizePx}" height="${h}" style="object-fit: contain; flex-shrink: 0; pointer-events: none;" loading="lazy" alt="">`;
    },

    // Recupera el listado de POIs y la preferencia de etiquetas visibles desde localStorage
    loadFromStorage() {
        try {
            if (window.localStorage) {
                const raw = localStorage.getItem(this.storageKey);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) this.pois = parsed;
                    // La ruta del planificador NO se guarda entre sesiones: un POI guardado como 'asRoutePoint' arrancaba
                    // marcado como punto de ruta sin existir ese punto. Se parte siempre de 'fuera de la ruta'.
                    this.pois.forEach(poi => { if (poi && poi.asRoutePoint) poi.asRoutePoint = false; });
                }
                try {
                    const f = JSON.parse(localStorage.getItem(this.favKey) || "[]");
                    if (Array.isArray(f)) this.favorites = f.filter(x => x && x.id && Array.isArray(x.coords));
                    const t = JSON.parse(localStorage.getItem(this.trashKey) || "[]");
                    if (Array.isArray(t)) this.trash = t.filter(x => x && x.poi && x.poi.id && Array.isArray(x.poi.coords));
                } catch (_) { this.favorites = []; this.trash = []; }
                this.purgeTrash();
                const savedLabelPref = localStorage.getItem(this.labelsPrefKey);
                if (savedLabelPref !== null) {
                    this.alwaysShowLabels = savedLabelPref === "true";
                }
            }
        } catch (e) {
            this.pois = [];
        }
    },

    // Persiste los POIs actuales y la preferencia de etiquetas en localStorage
    saveToStorage() {
        try {
            this.syncFavorites();
            if (window.localStorage) {
                localStorage.setItem(this.storageKey, JSON.stringify(this.pois));
                localStorage.setItem(this.favKey, JSON.stringify(this.favorites));
                localStorage.setItem(this.trashKey, JSON.stringify(this.trash));
                localStorage.setItem(this.labelsPrefKey, String(this.alwaysShowLabels));
            }
        } catch (e) {}
    },

    // ==========================================
    // FAVORITOS Y PAPELERA
    // ==========================================
    // Copia limpia de un POI para guardarla aparte (sin estado de ruta ni marca de favorito).
    _snap(poi) {
        const o = JSON.parse(JSON.stringify(poi));
        delete o.asRoutePoint; delete o.fav;
        return o;
    },
    isFavorite(poiId) { return this.favorites.some(f => f.id === poiId); },
    // Mantiene las copias de los favoritos al día con los POIs vivos (se llama desde saveToStorage, así cubre cualquier edición).
    syncFavorites() {
        this.pois.forEach(poi => {
            if (!poi.fav) return;
            const snap = this._snap(poi);
            const i = this.favorites.findIndex(f => f.id === poi.id);
            if (i < 0) this.favorites.push({ ...snap, favAt: Date.now() });
            else if (JSON.stringify({ ...this.favorites[i], favAt: 0 }) !== JSON.stringify({ ...snap, favAt: 0 })) this.favorites[i] = { ...snap, favAt: this.favorites[i].favAt || Date.now() };
        });
    },
    setFavorite(ids, on) {
        const set = new Set(Array.isArray(ids) ? ids : [ids]);
        let n = 0;
        this.pois.forEach(p => { if (set.has(p.id) && Boolean(p.fav) !== on) { p.fav = on; n++; } });
        if (!on) this.favorites = this.favorites.filter(f => !(set.has(f.id) && !this.pois.some(p => p.id === f.id && p.fav)));
        this.saveToStorage();
        this.refreshDrawerListIfActive();
        return n;
    },
    // Quita un favorito de la biblioteca aunque su POI ya no esté en el mapa
    removeFavoriteById(id) {
        const live = this.pois.find(p => p.id === id);
        if (live) live.fav = false;
        this.favorites = this.favorites.filter(f => f.id !== id);
        this.saveToStorage();
        this.refreshDrawerListIfActive();
    },
    purgeTrash() {
        const limit = Date.now() - this.TRASH_DAYS * 86400000;
        this.trash = this.trash.filter(t => (t.deletedAt || 0) >= limit).slice(-this.TRASH_MAX);
    },
    // Guarda en la papelera los POIs que se van a borrar (los favoritos ya están a salvo en la biblioteca)
    _toTrash(list) {
        list.forEach(p => {
            if (!p || p.fav || this.isFavorite(p.id)) return;
            this.trash = this.trash.filter(t => t.poi.id !== p.id);
            this.trash.push({ poi: this._snap(p), deletedAt: Date.now() });
        });
        this.purgeTrash();
    },
    // Devuelve un POI guardado (favorito o de la papelera) al mapa con su mismo id
    restorePoi(snap, { fromTrash = false } = {}) {
        if (!snap || !snap.id) return null;
        const exists = this.pois.find(p => p.id === snap.id);
        if (exists) { window.map?.flyTo({ center: exists.coords, zoom: 16 }); return exists; }
        const poi = { ...this._snap(snap), asRoutePoint: false };
        delete poi.favAt;
        if (this.isFavorite(poi.id)) poi.fav = true;
        this.pois.push(poi);
        if (fromTrash) this.trash = this.trash.filter(t => t.poi.id !== poi.id);
        this.saveToStorage();
        this.renderAllMarkers();
        this.refreshDrawerListIfActive();
        return poi;
    },

    getCategoryMeta(catId) {
        return this.categories.find(c => c.id === catId) || this.categories[0];
    },

    // Devuelve icono, color y etiqueta efectivos del POI (priorizando los personalizados frente al preset)
    getPoiVisualMeta(poi) {
        const cat = this.getCategoryMeta(poi.category);
        return {
            icon: poi.customIcon || cat.icon,
            color: poi.customColor || cat.color,
            label: poi.customLabel || cat.label
        };
    },

    // Traduce el nombre del archivo SVG al español (o formatea el slug si no está en el diccionario)
    formatIconName(filename) {
        if (this.iconSpanishNames[filename]) {
            return this.iconSpanishNames[filename];
        }
        return filename
            .replace(/\.svg$/i, "")
            .replace(/[_-]+/g, " ")
            .replace(/\b\w/g, l => l.toUpperCase());
    },

    // Convierte la ruta relativa del icono SVG en una URL pública absoluta para incrustar en KML
    resolvePublicIconUrl(iconRelPath) {
        const base = (window.location.hostname && window.location.hostname.includes("github.io"))
            ? `${window.location.origin}${window.location.pathname.replace(/\/[^/]*$/, "/")}`
            : this.publicBaseUrl;
        return new URL(iconRelPath, base).href;
    },

    // ------------------------------------------------------------------
    // SECCIÓN B: Sincronización entre POIs y puntos de paso de RoutePlanner
    // ------------------------------------------------------------------
    // Calcula la distancia al cuadrado de un punto P al segmento AB para encontrar
    // en qué tramo de la ruta encaja mejor un POI.
    pointToSegmentDistSq(p, a, b) {
        let x = a[0], y = a[1];
        let dx = b[0] - x, dy = b[1] - y;
        if (dx !== 0 || dy !== 0) {
            const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
            if (t > 1) {
                x = b[0];
                y = b[1];
            } else if (t > 0) {
                x += t * dx;
                y += t * dy;
            }
        }
        dx = p[0] - x;
        dy = p[1] - y;
        return dx * dx + dy * dy;
    },

    // Inserta, actualiza o elimina el punto vinculado a 'poi' dentro de RoutePlanner.points
    // y dispara el recálculo de BRouter si la ruta tiene 2 o más puntos.
    syncPoiWithRoute(poi, shouldInclude) {
        const planner = window.RoutePlanner;
        if (!planner || !Array.isArray(planner.points)) return;

        poi.asRoutePoint = Boolean(shouldInclude);
        const existingIdx = planner.points.findIndex(pt => pt.linkedPoiId === poi.id);

        if (poi.asRoutePoint) {
            const pointObj = {
                coords: [Number(poi.coords[0]), Number(poi.coords[1])],
                name: poi.name,
                isCustomName: true,
                linkedPoiId: poi.id
            };

            if (existingIdx >= 0) {
                const prevEle = planner.points[existingIdx].coords?.[2];
                if (prevEle !== undefined) pointObj.coords[2] = prevEle;
                planner.points[existingIdx] = pointObj;
            } else if (planner.points.length < 2) {
                planner.points.push(pointObj);
            } else {
                let bestSegIdx = planner.points.length - 2;
                let minDistSq = Infinity;
                for (let i = 0; i < planner.points.length - 1; i++) {
                    const dSq = this.pointToSegmentDistSq(
                        poi.coords,
                        planner.points[i].coords,
                        planner.points[i + 1].coords
                    );
                    if (dSq < minDistSq) {
                        minDistSq = dSq;
                        bestSegIdx = i;
                    }
                }
                planner.points.splice(bestSegIdx + 1, 0, pointObj);
            }
        } else if (existingIdx >= 0) {
            planner.points.splice(existingIdx, 1);
        } else {
            return;
        }

        if (typeof planner.syncSegmentsArray === "function") planner.syncSegmentsArray();
        if (typeof planner.refreshAutoPointNames === "function") planner.refreshAutoPointNames();
        if (typeof planner.renderMarkers === "function") planner.renderMarkers();
        if (typeof planner.renderActiveDrawerTab === "function") planner.renderActiveDrawerTab();
        if (typeof planner.updateDynamicCursorLine === "function") planner.updateDynamicCursorLine();

        if (planner.points.length >= 2 && typeof planner.calcularRutaBRouter === "function") {
            planner.calcularRutaBRouter();
        } else if (planner.points.length < 2) {
            this.resetPlannerRoute(planner);
        }
    },

    // Deja el planificador sin ruta calculada (igual que removePoint cuando quedan menos de 2 puntos).
    // 'clearRouteLayers' no existe en el planificador: antes la ruta vieja seguía dibujada, en estadísticas y exportable.
    resetPlannerRoute(planner) {
        if (typeof planner.clearRoute === "function") planner.clearRoute();
        planner.routesList = [];
        planner.currentRouteIndex = 0;
        planner.currentRouteData = null;
        planner.routeStale = false;
        planner._calcToken = (planner._calcToken || 0) + 1; // descarta un cálculo en curso
        // Si la ruta se queda sin puntos por esta vía (no pasa por removePoint), TrackImporter no se entera: se limpia aquí
        if (!Array.isArray(planner.points) || planner.points.length === 0) {
            window.TrackImporter?.clearReferenceLayer?.();
            window.TrackImporter?.clearImportedWaypoints?.();
        }
        if (typeof planner.updateStats === "function") planner.updateStats("--", "--", "--", "--");
        if (typeof planner.hideGraph === "function") planner.hideGraph();
        if (typeof planner.updateAltButtonVisibility === "function") planner.updateAltButtonVisibility();
        ["_minMaxMarkers", "_segmentMarkers"].forEach(k => {
            if (Array.isArray(planner[k])) { planner[k].forEach(m => m.remove()); planner[k] = []; }
        });
    },

    // Mantiene coherente el flag 'asRoutePoint' si el usuario borra la ruta completa,
    // elimina puntos intermedios desde Acciones o arrastra un punto vinculado en el mapa,
    // ocultando el marcador genérico de RoutePlanner para dejar visible el icono del POI.
    hookRouteSyncListeners() {
        const attach = (planner) => {
            if (planner._poiRouteSyncHooked) return;
            planner._poiRouteSyncHooked = true;

            // clearAllPoints() vacía los puntos pero no repinta los marcadores, y la limpieza de 'asRoutePoint' solo ocurre
            // al repintar: los POIs seguían marcados como punto de ruta (insignia RUTA y marcador). Se reconcilia al terminar.
            planner.on("route:cleared", (info) => {
                if (!info || info.reason !== "clearAll") return;
                let changed = false;
                this.pois.forEach(poi => {
                    if (poi.asRoutePoint) { poi.asRoutePoint = false; changed = true; }
                });
                this.renderAllMarkers();
                if (changed) this.saveToStorage();
                this.refreshDrawerListIfActive();
            });

            // El km / desvío de cada POI depende de la ruta: se refresca la pestaña POIs (si está abierta) al cambiarla.
            const refreshOnRoute = () => {
                clearTimeout(this._routeRefreshTimer);
                this._routeRefreshTimer = setTimeout(() => this.refreshDrawerListIfActive(), 150);
            };
            planner.on("route:calculated", refreshOnRoute);
            planner.on("route:cleared", refreshOnRoute);

            // Cada vez que RoutePlanner repinta sus marcadores se reconcilia la vinculación con los POIs
            planner.on("points:changed", () => {
                const points = planner.points || [];
                const linkedIds = new Set(
                    points.map(pt => pt.linkedPoiId).filter(Boolean)
                );

                // Ocultar el círculo numerado genérico de RoutePlanner en los puntos vinculados a un POI
                if (Array.isArray(planner.markers)) {
                    points.forEach((pt, idx) => {
                        if (pt.linkedPoiId && planner.markers[idx]) {
                            const el = planner.markers[idx].getElement?.();
                            if (el) el.style.display = "none";
                        }
                    });
                }

                let changed = false;
                this.pois.forEach(poi => {
                    if (poi.asRoutePoint && !linkedIds.has(poi.id)) {
                        poi.asRoutePoint = false;
                        changed = true;
                    }
                    if (poi.asRoutePoint && linkedIds.has(poi.id)) {
                        const pt = points.find(p => p.linkedPoiId === poi.id);
                        if (pt && Array.isArray(pt.coords)) {
                            const moved = Math.hypot(pt.coords[0] - poi.coords[0], pt.coords[1] - poi.coords[1]) > 1e-6;
                            if (moved) {
                                poi.coords = [pt.coords[0], pt.coords[1]];
                                this.refreshPoiEleFromDem(poi);
                                changed = true;
                            }
                        }
                    }
                });

                this.renderAllMarkers();
                if (changed) {
                    this.saveToStorage();
                    this.refreshDrawerListIfActive();
                }
            });
        };

        const ready = () => window.RoutePlanner && typeof window.RoutePlanner.on === "function";
        if (ready()) { attach(window.RoutePlanner); return; }
        let tries = 0;
        const wait = setInterval(() => {
            if (ready()) { clearInterval(wait); attach(window.RoutePlanner); }
            else if (++tries > 100) clearInterval(wait);
        }, 150);
    },

    // ==========================================
    // 1. BOTÓN FLOTANTE EN EL PANEL LATERAL DE CONTROLES
    // ==========================================
    injectFloatingButton() {
        const tryInject = () => {
            if (document.getElementById("planner-btn-add-poi")) return true;

            const btnPoi = document.createElement("button");
            btnPoi.id = "planner-btn-add-poi";
            btnPoi.type = "button";
            btnPoi.className = "planner-float-btn";
            btnPoi.title = "Añadir Punto de Interés (POI) sin modificar la ruta";
            btnPoi.style.cssText = `
                width: 44px;
                height: 44px;
                border-radius: 50%;
                background: rgba(18, 18, 20, 0.92);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                border: 1.5px solid #00e5ff;
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.55);
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                padding: 0;
                flex-shrink: 0;
                z-index: 1005;
            `;
            btnPoi.innerHTML = `<img id="planner-poi-btn-icon" src="ui-icons/fi-rr-map-marker-plus.svg" width="20" height="20" style="filter: brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg); pointer-events: none; display: block;" alt="POI">`;

            btnPoi.addEventListener("click", (e) => {
                e.stopPropagation();
                this.togglePlacingMode();
            });

            const controlsGroup = document.getElementById("planner-zoom-controls");
            if (controlsGroup) {
                const optionsBtn = document.getElementById("planner-btn-options");
                if (optionsBtn && optionsBtn.parentElement === controlsGroup) {
                    controlsGroup.insertBefore(btnPoi, optionsBtn);
                } else {
                    controlsGroup.appendChild(btnPoi);
                }
                return true;
            }

            btnPoi.style.position = "fixed";
            btnPoi.style.right = "16px";
            btnPoi.style.bottom = "250px";
            document.body.appendChild(btnPoi);
            return false;
        };

        tryInject();
        const waitForControls = setInterval(() => {
            const btnPoi = document.getElementById("planner-btn-add-poi");
            const controlsGroup = document.getElementById("planner-zoom-controls");
            if (btnPoi && controlsGroup && btnPoi.parentElement !== controlsGroup) {
                const optionsBtn = document.getElementById("planner-btn-options");
                btnPoi.style.position = "";
                btnPoi.style.right = "";
                btnPoi.style.bottom = "";
                if (optionsBtn && optionsBtn.parentElement === controlsGroup) {
                    controlsGroup.insertBefore(btnPoi, optionsBtn);
                } else {
                    controlsGroup.appendChild(btnPoi);
                }
                clearInterval(waitForControls);
            } else if (btnPoi && controlsGroup && btnPoi.parentElement === controlsGroup) {
                clearInterval(waitForControls);
            }
        }, 200);
    },

    togglePlacingMode(forceState) {
        this.isPlacingMode = typeof forceState === "boolean" ? forceState : !this.isPlacingMode;
        const btnPoi = document.getElementById("planner-btn-add-poi");
        const icon = document.getElementById("planner-poi-btn-icon");

        if (btnPoi) {
            btnPoi.style.background = this.isPlacingMode ? "#00e5ff" : "rgba(18, 18, 20, 0.92)";
            btnPoi.style.borderColor = this.isPlacingMode ? "#121214" : "#00e5ff";
        }
        if (icon) {
            icon.style.filter = this.isPlacingMode
                ? "brightness(0)"
                : "brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg)";
        }

        const mainAddBtn = document.getElementById("planner-btn-add");
        if (mainAddBtn) {
            const addImg = mainAddBtn.querySelector("img");
            const addSpan = mainAddBtn.querySelector("span");
            if (this.isPlacingMode) {
                if (addImg) addImg.src = "ui-icons/fi-rr-map-marker-plus.svg";
                if (addSpan) addSpan.innerText = "Añadir POI";
            } else {
                if (addImg) addImg.src = "ui-icons/fi-rr-square-plus.svg";
                if (addSpan) addSpan.innerText = "Añadir";
            }
        }

        if (this.isPlacingMode) {
            window.RoutePlanner?.showToast?.("Modo POI activo: sitúa puntos y pulsa el botón POI de nuevo para salir");
        } else {
            window.RoutePlanner?.showToast?.("Modo POI desactivado");
        }
    },

    // ==========================================
    // 2. INTERACCIÓN UNIFICADA Y REFRESCO DEL PANEL LATERAL
    // ==========================================
    hookPlannerInputMethods() {
        const waitForPlanner = setInterval(() => {
            const planner = window.RoutePlanner;
            if (!planner || typeof planner.addPoint !== "function") return;
            clearInterval(waitForPlanner);

            if (!planner._poiAddPointHooked) {
                planner._poiAddPointHooked = true;

                const originalAddPoint = planner.addPoint.bind(planner);
                planner.addPoint = (lngLat, defaultName, ...rest) => {
                    if (this.isPlacingMode) {
                        const coords = Array.isArray(lngLat)
                            ? [lngLat[0], lngLat[1]]
                            : [lngLat.lng, lngLat.lat];
                        const newPoi = this.createPoi(coords);
                        this.openEditModal(newPoi.id);
                        return;
                    }
                    return originalAddPoint(lngLat, defaultName, ...rest);
                };
            }

            if (typeof planner.renderActiveDrawerTab === "function" && !planner._poiTabHooked) {
                planner._poiTabHooked = true;
                const origRenderTab = planner.renderActiveDrawerTab.bind(planner);
                planner.renderActiveDrawerTab = (...args) => {
                    this.optimizePointsDrawerLayout();
                    if (planner.activeTab === "pois") {
                        this.renderPoisListDrawer();
                        return;
                    }
                    return origRenderTab(...args);
                };
            }
        }, 150);
    },

    setupMapListeners() {
        const waitForMap = setInterval(() => {
            const mapObj = window.map;
            if (!mapObj || typeof mapObj.on !== "function" || typeof maplibregl === "undefined") return;
            clearInterval(waitForMap);

            mapObj.on("click", (e) => {
                if (!this.isPlacingMode) return;

                e.preventDefault?.();
                const lngLat = [e.lngLat.lng, e.lngLat.lat];
                const newPoi = this.createPoi(lngLat);
                this.openEditModal(newPoi.id);
            });

            mapObj.on("mousemove", (e) => {
                this.lastMouseLngLat = e.lngLat;
                this.scheduleLabelVisibilityUpdate();
            });

            mapObj.on("move", () => {
                this.scheduleLabelVisibilityUpdate();
            });

            const container = mapObj.getContainer?.();
            container?.addEventListener("mouseleave", () => {
                this.lastMouseLngLat = null;
                this.hoveredPoiId = null;
                this.scheduleLabelVisibilityUpdate();
            });

            this.renderAllMarkers();

            mapObj.once("load", () => this.renderAllMarkers());
            mapObj.on("style.load", () => {
                setTimeout(() => this.renderAllMarkers(), 200);
            });
        }, 150);
    },

    // ==========================================
    // 3. RENDERIZADO DE MARCADORES DE POIS EN EL MAPA
    // ==========================================
    renderAllMarkers() {
        const mapObj = window.map;
        if (!mapObj || typeof maplibregl === "undefined") return;

        this.markers.forEach(m => {
            try { m.remove(); } catch (e) {}
        });
        this.markers = [];
        this.markerEntries = [];

        const plannerPoints = window.RoutePlanner?.points || [];

        this.pois.forEach(poi => {
            if (!Array.isArray(poi.coords) || poi.coords.length < 2) return;
            const visual = this.getPoiVisualMeta(poi);
            const isTurnIcon = this.isTurnIconPath(visual.icon);
            const routeIdx = poi.asRoutePoint
                ? plannerPoints.findIndex(pt => pt.linkedPoiId === poi.id)
                : -1;

            const wrapper = document.createElement("div");
            wrapper.className = "otromundo-poi-marker";
            wrapper.style.cssText = `
                width: 32px;
                height: ${isTurnIcon ? "32px" : "39px"};
                cursor: grab;
                user-select: none;
            `;

            const innerBox = document.createElement("div");
            innerBox.style.cssText = `
                position: relative;
                width: 32px;
                height: ${isTurnIcon ? "32px" : "39px"};
                display: flex;
                align-items: center;
                justify-content: center;
            `;

            const labelEl = document.createElement("div");
            labelEl.innerText = poi.name;
            labelEl.style.cssText = `
                position: absolute;
                bottom: ${isTurnIcon ? "35px" : "41px"};
                left: 50%;
                transform: translateX(-50%);
                background: transparent;
                color: #ffffff;
                font-family: sans-serif;
                font-size: 11.5px;
                font-weight: bold;
                letter-spacing: 0.2px;
                text-shadow: -1.5px -1.5px 0 #121212, 1.5px -1.5px 0 #121212, -1.5px 1.5px 0 #121212, 1.5px 1.5px 0 #121212, 0 0 4px #121212;
                white-space: nowrap;
                pointer-events: none;
                opacity: 0;
                transition: opacity 0.16s ease;
            `;

            const pinImg = document.createElement("img");
            pinImg.src = visual.icon;
            pinImg.width = 32;
            pinImg.height = isTurnIcon ? 32 : 39;
            pinImg.alt = poi.name;
            pinImg.draggable = false;
            pinImg.style.cssText = `
                display: block;
                width: 32px;
                height: ${isTurnIcon ? "32px" : "39px"};
                object-fit: contain;
                filter: drop-shadow(0 3px 6px rgba(0, 0, 0, 0.65));
                pointer-events: auto;
            `;

            innerBox.appendChild(labelEl);
            innerBox.appendChild(pinImg);

            // Si está integrado en la ruta, muestra una pequeña insignia con el número de paso
            if (routeIdx >= 0) {
                const stepBadge = document.createElement("div");
                stepBadge.innerText = String(routeIdx + 1);
                stepBadge.style.cssText = `
                    position: absolute;
                    top: -5px;
                    right: -6px;
                    min-width: 16px;
                    height: 16px;
                    padding: 0 3px;
                    border-radius: 999px;
                    background: #121214;
                    border: 1.5px solid #00e5ff;
                    color: #00e5ff;
                    font-size: 9.5px;
                    font-weight: bold;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    box-shadow: 0 2px 4px rgba(0,0,0,0.75);
                    pointer-events: none;
                `;
                innerBox.appendChild(stepBadge);
            }

            wrapper.appendChild(innerBox);

            wrapper.addEventListener("mouseenter", () => {
                this.hoveredPoiId = poi.id;
                this.scheduleLabelVisibilityUpdate();
            });

            wrapper.addEventListener("mouseleave", () => {
                if (this.hoveredPoiId === poi.id) {
                    this.hoveredPoiId = null;
                    this.scheduleLabelVisibilityUpdate();
                }
            });

            let isDragging = false;

            wrapper.addEventListener("click", (e) => {
                e.stopPropagation();
                if (isDragging) return;
                if (this.movingPoiId === poi.id) {
                    this.finishMovingPoi(true);
                    return;
                }
                this.openEditModal(poi.id);
            });

            const marker = new maplibregl.Marker({
                element: wrapper,
                anchor: isTurnIcon ? "center" : "bottom",
                draggable: this.isPoiDraggable(poi.id)
            })
                .setLngLat([Number(poi.coords[0]), Number(poi.coords[1])])
                .addTo(mapObj);

            marker.on("dragstart", () => {
                if (!this.isPoiDraggable(poi.id)) {
                    marker.setDraggable(false);
                    return;
                }
                isDragging = true;
                wrapper.style.cursor = "grabbing";
            });

            marker.on("dragend", () => {
                const lngLat = marker.getLngLat();
                poi.coords = [lngLat.lng, lngLat.lat];
                this.refreshPoiEleFromDem(poi);
                this.saveToStorage();
                if (poi.asRoutePoint) {
                    this.syncPoiWithRoute(poi, true);
                }
                this.refreshDrawerListIfActive();
                this.scheduleLabelVisibilityUpdate();
                // El modo mover sigue activo: se puede ajustar de nuevo y se termina con «Listo» (o «Cancelar»)
                this.updateMoveBanner(`Nueva posición ${poi.coords[1].toFixed(5)}, ${poi.coords[0].toFixed(5)} · ajusta o pulsa Listo`);
                wrapper.style.cursor = "grab";
                setTimeout(() => { isDragging = false; }, 120);
            });

            this.markers.push(marker);
            this.markerEntries.push({ poi, marker, labelEl, wrapper });
        });

        this.syncMarkersDraggableState();
        this.scheduleLabelVisibilityUpdate();
    },

    scheduleLabelVisibilityUpdate() {
        if (this._proximityRafId) return;
        this._proximityRafId = requestAnimationFrame(() => {
            this._proximityRafId = null;
            this.updateLabelVisibility();
        });
    },

    updateLabelVisibility() {
        const mapObj = window.map;
        if (!mapObj || this.markerEntries.length === 0) return;

        if (this.alwaysShowLabels) {
            this.markerEntries.forEach(entry => {
                if (!entry.labelEl) return;
                entry.labelEl.style.opacity = "1";
            });
            return;
        }

        const refLngLat = this.lastMouseLngLat || (typeof mapObj.getCenter === "function" ? mapObj.getCenter() : null);
        const isMouseActive = Boolean(this.lastMouseLngLat);
        const proximityThresholdPx = isMouseActive ? 28 : 36;

        let closestPoiId = null;
        let closestDistPx = Infinity;

        if (refLngLat && typeof mapObj.project === "function") {
            const refPoint = mapObj.project([refLngLat.lng, refLngLat.lat]);

            this.markerEntries.forEach(entry => {
                const { poi } = entry;
                if (!Array.isArray(poi.coords) || poi.coords.length < 2) return;

                const tipScreen = mapObj.project([Number(poi.coords[0]), Number(poi.coords[1])]);
                const dx = tipScreen.x - refPoint.x;
                const dy = tipScreen.y - refPoint.y;
                const distPx = Math.hypot(dx, dy);

                if (distPx <= proximityThresholdPx && distPx < closestDistPx) {
                    closestDistPx = distPx;
                    closestPoiId = poi.id;
                }
            });
        }

        this.markerEntries.forEach(entry => {
            const { poi, labelEl } = entry;
            if (!labelEl) return;

            const isHovered = this.hoveredPoiId === poi.id;
            const isNearFocus = closestPoiId === poi.id;
            const shouldShow = isHovered || isNearFocus;

            labelEl.style.opacity = shouldShow ? "1" : "0";
        });
    },

    // ------------------------------------------------------------------
    // Proyección sobre la ruta y cota DEM
    // ------------------------------------------------------------------
    // Los POIs a más de esta distancia del trazado se consideran lejanos: sin km ni marca en el perfil.
    MAX_ROUTE_PROJECTION_M: 500,

    // Proyecta un POI ([lng, lat] o { coords }) sobre la polilínea 'coords' ([lng, lat, ele?]...).
    // Proyección equirectangular local (cos lat) en metros. Devuelve { distAlongM, lateralDistM, eleAtRoute }
    // o null si no hay ruta (menos de 2 puntos) o el POI no tiene coordenadas válidas.
    // distAlongM usa el mismo haversine acumulado que el perfil de elevación, para que ambos coincidan.
    projectPoiOntoRoute(poi, coords) {
        const pc = Array.isArray(poi) ? poi : (poi && poi.coords);
        if (!Array.isArray(coords) || coords.length < 2 || !Array.isArray(pc)) return null;
        const pLng = Number(pc[0]), pLat = Number(pc[1]);
        if (!Number.isFinite(pLng) || !Number.isFinite(pLat)) return null;

        const R = 6371008.8, RAD = Math.PI / 180;
        const kx = Math.cos(pLat * RAD) * R * RAD, ky = R * RAD;
        const hav = (lng1, lat1, lng2, lat2) => {
            const dLat = (lat2 - lat1) * RAD, dLng = (lng2 - lng1) * RAD;
            const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLng / 2) ** 2;
            return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
        };

        let cum = 0, best = null;
        for (let i = 0; i < coords.length - 1; i++) {
            const A = coords[i], B = coords[i + 1];
            const segLen = hav(A[0], A[1], B[0], B[1]);
            const ax = (A[0] - pLng) * kx, ay = (A[1] - pLat) * ky;
            const bx = (B[0] - pLng) * kx, by = (B[1] - pLat) * ky;
            const dx = bx - ax, dy = by - ay;
            const len2 = dx * dx + dy * dy;
            let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
            t = Math.max(0, Math.min(1, t));
            const lat = Math.hypot(ax + t * dx, ay + t * dy);
            if (!best || lat < best.lateralDistM) {
                let ele = null;
                if (Number.isFinite(A[2]) && Number.isFinite(B[2])) ele = A[2] + (B[2] - A[2]) * t;
                else if (Number.isFinite(A[2])) ele = A[2];
                else if (Number.isFinite(B[2])) ele = B[2];
                best = { distAlongM: cum + segLen * t, lateralDistM: lat, eleAtRoute: ele };
            }
            cum += segLen;
        }
        return best;
    },

    // Proyección del POI sobre la ruta activa, solo si está dentro del umbral. null si no hay ruta o está lejos.
    getPoiRouteInfo(poi) {
        const coords = window.RoutePlanner?.currentRouteData?.coordinates;
        const proj = this.projectPoiOntoRoute(poi, coords);
        return proj && proj.lateralDistM <= this.MAX_ROUTE_PROJECTION_M ? proj : null;
    },

    // Cota del terreno (m) en [lng, lat] según el DEM de MapLibre, o null si no hay terreno activo / dato.
    queryDemElevation(coords) {
        try {
            const m = window.map;
            if (!m || typeof m.queryTerrainElevation !== "function" || !Array.isArray(coords)) return null;
            const ele = m.queryTerrainElevation([Number(coords[0]), Number(coords[1])]);
            return Number.isFinite(ele) ? Math.round(ele * 10) / 10 : null;
        } catch (e) {
            return null;
        }
    },

    // ¿La cota viene fijada (OSM o manual)? Entonces no se recalcula con el DEM al mover el POI.
    hasOsmEle(poi) {
        return Boolean(poi && Number.isFinite(poi.ele) && (poi.eleSource === "osm" || poi.eleSource === "manual"));
    },

    // Recalcula poi.ele con el DEM salvo que la cota esté fijada. Sin dato DEM se elimina la cota anterior (ya no vale).
    refreshPoiEleFromDem(poi) {
        if (!poi || this.hasOsmEle(poi)) return false;
        const ele = this.queryDemElevation(poi.coords);
        if (ele === null) {
            if (poi.ele === undefined) return false;
            delete poi.ele; delete poi.eleSource;
            return true;
        }
        const changed = poi.ele !== ele;
        poi.ele = ele; poi.eleSource = "dem";
        return changed;
    },

    createPoi(coords, customData = {}) {
        const idx = this.pois.length + 1;
        const defaultCat = this.categories[0];
        const poi = {
            id: `poi_${Date.now()}_${Math.floor(Math.random() * 1000)}`,
            name: customData.name || `POI ${idx}`,
            category: customData.category || "general",
            customIcon: customData.customIcon || defaultCat.icon,
            customColor: customData.customColor || defaultCat.color,
            customLabel: customData.customLabel || defaultCat.label,
            description: customData.description || "",
            asRoutePoint: Boolean(customData.asRoutePoint),
            coords: [coords[0], coords[1]],
            createdAt: Date.now()
        };
        if (Number.isFinite(customData.ele)) {
            poi.ele = customData.ele;
            poi.eleSource = customData.eleSource || "manual";
        } else {
            this.refreshPoiEleFromDem(poi);
        }

        this.pois.push(poi);
        this.saveToStorage();
        this.renderAllMarkers();
        this.refreshDrawerListIfActive();
        if (poi.asRoutePoint) {
            this.syncPoiWithRoute(poi, true);
        }
        return poi;
    },

    // ==========================================
    // ALTA EN LOTE (waypoints importados de GPX / KML)
    // ==========================================
    // Distancia en metros entre dos [lng, lat]: usa el haversine del planificador y, si aún no está, uno propio.
    _distM(a, b) {
        const hv = window.RoutePlanner?.haversine;
        if (typeof hv === "function") return hv.call(window.RoutePlanner, a[1], a[0], b[1], b[0]);
        const R = 6371000, r = Math.PI / 180;
        const dLat = (b[1] - a[1]) * r, dLng = (b[0] - a[0]) * r;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLng / 2) ** 2;
        return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
    },

    // Duplicado si hay un POI a < 5 m (cualquier nombre) o a < 15 m con el mismo nombre (sin mayúsculas ni espacios sobrantes).
    _isDuplicateWaypoint(coords, name) {
        const norm = (v) => String(v || "").trim().toLowerCase();
        const n = norm(name);
        return this.pois.some((p) => {
            if (!p || !Array.isArray(p.coords)) return false;
            const d = this._distM(coords, p.coords);
            return d < 5 || (d < 15 && norm(p.name) === n);
        });
    },

    // Crea varios POIs de una vez: items = [{ coords: [lng, lat], customData }]. Guarda y repinta UNA sola vez.
    // Devuelve { added, skipped } (skipped = duplicados o con coordenadas no válidas).
    createPoisBatch(items) {
        let added = 0, skipped = 0;
        const defaultCat = this.categories[0];
        (Array.isArray(items) ? items : []).forEach((it) => {
            const c = it && it.coords;
            const cd = (it && it.customData) || {};
            if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) { skipped++; return; }
            if (this._isDuplicateWaypoint(c, cd.name)) { skipped++; return; }
            const poi = {
                id: `poi_${Date.now()}_${Math.floor(Math.random() * 1000)}_${added}`,
                name: cd.name || `POI ${this.pois.length + 1}`,
                category: cd.category || "general",
                customIcon: cd.customIcon || defaultCat.icon,
                customColor: cd.customColor || defaultCat.color,
                customLabel: cd.customLabel || defaultCat.label,
                description: cd.description || "",
                asRoutePoint: Boolean(cd.asRoutePoint),
                coords: [c[0], c[1]],
                createdAt: Date.now()
            };
            if (Number.isFinite(cd.ele)) {
                poi.ele = cd.ele;
                poi.eleSource = cd.eleSource || "manual";
            } else {
                this.refreshPoiEleFromDem(poi);
            }
            this.pois.push(poi);
            added++;
        });
        if (added > 0) {
            this.saveToStorage();
            this.renderAllMarkers();
            this.refreshDrawerListIfActive();
        }
        return { added, skipped };
    },

    // ==========================================
    // ENRIQUECIMIENTO BAJO DEMANDA CON OPENSTREETMAP (API v0.6)
    // Solo para POIs con poi.osmId = "node/<id>" | "way/<id>" | "relation/<id>". Añade a poi.description un bloque
    // "--- Datos OpenStreetMap ---" (conservando la nota manual) que viaja en GPX / KML / KMZ y al compartir.
    // ==========================================
    OSM_HEADER: "--- Datos OpenStreetMap ---",
    _osmBusy: false,

    parseOsmUid(osmId) {
        const m = /^(node|way|relation)\/(\d+)$/.exec(String(osmId || "").trim());
        return m ? { type: m[1], id: m[2], uid: `${m[1]}/${m[2]}` } : null;
    },

    hasOsmData(poi) {
        return Boolean(poi && typeof poi.description === "string" && poi.description.includes(this.OSM_HEADER));
    },

    // Parte de la descripción escrita por el usuario (sin el bloque OSM), en una sola línea para listados
    getUserNote(poi) {
        const d = String((poi && poi.description) || "");
        const i = d.indexOf(this.OSM_HEADER);
        return (i >= 0 ? d.slice(0, i) : d).replace(/\s+/g, " ").trim();
    },

    escapeHtml(v) {
        return String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    },

    // Open Location Code (Plus Code) de 10 dígitos, calculado en local (sin API externa).
    generatePlusCode(lat, lon) {
        const ALPHABET = "23456789CFGHJMPQRVWX";
        let la = Math.min(90, Math.max(-90, Number(lat)));
        let lo = Number(lon);
        if (!isFinite(la) || !isFinite(lo)) return "";
        lo = ((lo + 180) % 360 + 360) % 360 - 180;
        // Unidad de 1/8000 de grado con enteros para evitar errores de coma flotante
        let latVal = Math.floor(Math.round((la + 90) * 1e7) / 1250);
        let lonVal = Math.floor(Math.round((lo + 180) * 1e7) / 1250);
        latVal = Math.min(latVal, 180 * 8000 - 1);
        lonVal = Math.min(lonVal, 360 * 8000 - 1);
        let code = "";
        for (let i = 0; i < 5; i++) {
            const div = Math.pow(20, 4 - i);
            code += ALPHABET[Math.floor(latVal / div) % 20] + ALPHABET[Math.floor(lonVal / div) % 20];
            if (i === 3) code += "+";
        }
        return code;
    },

    isMountainOrPanoramicPoi(tags) {
        const t = tags || {};
        return ["peak", "volcano", "saddle", "cave_entrance"].includes(t.natural) ||
            t.mountain_pass === "yes" ||
            ["viewpoint", "alpine_hut", "wilderness_hut"].includes(t.tourism) ||
            t.man_made === "survey_point" ||
            ["alpine_hut", "wilderness_hut"].includes(t.building);
    },

    // Texto seguro para XML/GPX/KML: sin < ni >, sin caracteres de control y en una sola línea
    _osmClean(v, max = 300) {
        return String(v ?? "").replace(/[<>]/g, "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
    },

    // Etiquetas que se convierten en enlace pulsable
    _osmUrlFromTag(key, value) {
        const raw = String(value ?? "").split(";")[0].trim();
        if (!raw) return "";
        if (key === "website" || key === "contact:website" || key === "url") {
            const u = raw.replace(/[<>\s]/g, "");
            return /^https?:\/\//i.test(u) ? u : `https://${u}`;
        }
        if (key === "wikipedia") {
            const m = /^([a-z\-]{2,12}):(.+)$/i.exec(raw);
            const lang = m ? m[1].toLowerCase() : "es";
            const title = (m ? m[2] : raw).trim().replace(/ /g, "_");
            return `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`;
        }
        if (key === "wikidata") {
            return /^Q\d+$/i.test(raw) ? `https://www.wikidata.org/wiki/${raw.toUpperCase()}` : "";
        }
        if (key === "wikimedia_commons") {
            const path = raw.replace(/ /g, "_").split("/").map(encodeURIComponent).join("/").replace(/%3A/gi, ":");
            return `https://commons.wikimedia.org/wiki/${path}`;
        }
        return "";
    },

    // Bloque de texto plano con TODAS las etiquetas OSM (claves ordenadas), enlaces completos, Plus Code y panorámica.
    formatOsmEnrichedBlock(poi, tags) {
        const t = tags || {};
        const c = (v, max = 500) => this._osmClean(v, max);
        const LINK_KEYS = ["website", "contact:website", "url", "wikipedia", "wikidata", "wikimedia_commons"];
        const lines = [this.OSM_HEADER];

        Object.keys(t).filter(k => !LINK_KEYS.includes(k) && c(t[k]) !== "").sort((x, y) => x.localeCompare(y))
            .forEach(k => lines.push(`${c(k, 60)}: ${c(t[k])}`));
        LINK_KEYS.forEach(k => {
            if (t[k] == null) return;
            const url = this._osmUrlFromTag(k, t[k]);
            if (url) lines.push(`${k}: ${this._osmClean(url, 600).replace(/\s/g, "")}`);
        });

        const eleNum = t.ele != null ? parseFloat(String(t.ele).replace(",", ".")) : NaN;
        const lat = poi && poi.coords ? Number(poi.coords[1]) : NaN;
        const lon = poi && poi.coords ? Number(poi.coords[0]) : NaN;
        if (isFinite(lat) && isFinite(lon)) {
            const plus = this.generatePlusCode(lat, lon);
            if (plus) lines.push(`Plus Code: ${plus}`);
            const la = lat.toFixed(6), lo = lon.toFixed(6);
            if (this.isMountainOrPanoramicPoi(t)) {
                lines.push(`Panorámica PeakFinder: https://www.peakfinder.org/es?lat=${la}&lng=${lo}` + (isFinite(eleNum) ? `&ele=${Math.round(eleNum)}` : ""));
            } else {
                lines.push(`Street View: https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${la},${lo}`);
            }
        }
        return lines.join("\n");
    },

    // Descripción en texto plano -> HTML para OruxMaps: la conversión vive en RouteExporter.descriptionToHtml (exporter.js)
    formatDescriptionAsHtmlForOrux(rawText) {
        const exp = window.RouteExporter;
        if (exp && typeof exp.descriptionToHtml === "function") return exp.descriptionToHtml(rawText);
        return String(rawText ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br/>");
    },

    // Sustituye (o añade) el bloque OSM conservando la nota manual anterior y cualquier texto escrito después del bloque.
    // El bloque no contiene líneas en blanco: termina en la primera línea vacía.
    mergeDescriptionWithOsm(existing, block) {
        const text = String(existing || "");
        const i = text.indexOf(this.OSM_HEADER);
        if (i < 0) return [text.trim(), block].filter(Boolean).join("\n\n");
        const rest = text.slice(i);
        const j = rest.search(/\n\s*\n/);
        const before = text.slice(0, i).trim();
        const after = j >= 0 ? rest.slice(j).trim() : "";
        return [before, block, after].filter(Boolean).join("\n\n");
    },

    // Consulta la API de OSM y devuelve { description, tags }. Con apply:true guarda además la descripción en el POI.
    // baseDescription permite partir del texto que el usuario tiene a medias en el modal de edición.
    async enrichPoiFromOsm(poi, { apply = false, baseDescription = null } = {}) {
        const ref = this.parseOsmUid(poi && poi.osmId);
        if (!ref) throw new Error("este POI no tiene identificador de OpenStreetMap");
        const ctrl = typeof AbortController === "function" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), 12000) : null;
        let data;
        try {
            const res = await fetch(`https://api.openstreetmap.org/api/0.6/${ref.type}/${ref.id}.json`, ctrl ? { signal: ctrl.signal } : undefined);
            if (res.status === 404 || res.status === 410) throw new Error("el elemento ya no existe en OpenStreetMap");
            if (res.status === 429) { const e = new Error("OpenStreetMap pide esperar un poco (demasiadas peticiones)"); e.rateLimited = true; throw e; }
            if (!res.ok) throw new Error(`OpenStreetMap respondió ${res.status}`);
            data = await res.json();
        } catch (err) {
            if (err && err.name === "AbortError") throw new Error("OpenStreetMap tardó demasiado en responder");
            throw err;
        } finally {
            if (timer) clearTimeout(timer);
        }
        const el = data && Array.isArray(data.elements) ? data.elements[0] : null;
        const tags = (el && el.tags) || {};
        const block = this.formatOsmEnrichedBlock(poi, tags);
        const description = this.mergeDescriptionWithOsm(baseDescription != null ? baseDescription : poi.description, block);
        // La cota de OSM (tag ele) tiene prioridad sobre la del DEM y deja de recalcularse al mover el POI.
        const osmEle = tags.ele != null ? parseFloat(String(tags.ele).replace(",", ".")) : NaN;
        if (Number.isFinite(osmEle)) {
            poi.ele = Math.round(osmEle * 10) / 10;
            poi.eleSource = "osm";
            this.saveToStorage();
        }
        if (apply) this.updatePoi(poi.id, { description });
        return { description, tags };
    },

    // Cola secuencial respetuosa con la API: ~1,05 s entre peticiones y progreso en pantalla.
    async enrichMultiplePoisFromOsm(ids) {
        if (this._osmBusy) { window.RoutePlanner?.showToast?.("Ya hay un enriquecimiento OSM en curso"); return; }
        const list = (ids || []).map(id => this.pois.find(p => p.id === id)).filter(p => p && this.parseOsmUid(p.osmId));
        if (list.length === 0) { window.RoutePlanner?.showToast?.("No hay POIs de OpenStreetMap que enriquecer"); return; }
        this._osmBusy = true;
        this.renderPoisListDrawer();
        let ok = 0, fail = 0, stopped = false;
        try {
            for (let i = 0; i < list.length; i++) {
                window.RoutePlanner?.showToast?.(`Enriqueciendo desde OSM (${i + 1}/${list.length})...`);
                try {
                    await this.enrichPoiFromOsm(list[i], { apply: true });
                    ok++;
                } catch (err) {
                    console.warn("Enriquecimiento OSM:", list[i].name, err);
                    fail++;
                    if (err && err.rateLimited) { stopped = true; break; }
                }
                if (i < list.length - 1) await new Promise(r => setTimeout(r, 1050));
            }
        } finally {
            this._osmBusy = false;
            this.renderPoisListDrawer();
        }
        window.RoutePlanner?.showToast?.(
            stopped ? `OSM: pausado por límite de peticiones (${ok} enriquecidos). Reintenta en un minuto`
                : `OSM: ${ok} enriquecido${ok === 1 ? "" : "s"}` + (fail ? ` · ${fail} con error` : ""));
    },

    updatePoi(id, updates) {
        const poi = this.pois.find(p => p.id === id);
        if (!poi) return;

        const prevAsRoutePoint = Boolean(poi.asRoutePoint);
        Object.assign(poi, updates);
        const nextAsRoutePoint = Boolean(poi.asRoutePoint);

        this.saveToStorage();
        this.renderAllMarkers();
        this.refreshDrawerListIfActive();

        if (nextAsRoutePoint || prevAsRoutePoint !== nextAsRoutePoint) {
            this.syncPoiWithRoute(poi, nextAsRoutePoint);
        }
    },

    deletePoi(id) {
        const target = this.pois.find(p => p.id === id);
        if (target?.asRoutePoint) {
            this.syncPoiWithRoute(target, false);
        }
        if (target) this._toTrash([target]);
        this.pois = this.pois.filter(p => p.id !== id);
        if (this.hoveredPoiId === id) this.hoveredPoiId = null;
        if (this.movingPoiId === id) this.stopMovingPoi();
        this.saveToStorage();
        this.renderAllMarkers();
        this.refreshDrawerListIfActive();
        window.RoutePlanner?.showToast?.(target && !target.fav ? "Punto de interés eliminado (recuperable en Papelera)" : "Punto de interés eliminado");
    },

    // Borra varios POIs de una vez. Si alguno estaba integrado en la ruta, se quitan TODOS sus puntos de
    // RoutePlanner.points en una sola pasada y la ruta se recalcula una única vez al final (en vez de una
    // petición a BRouter por cada POI). Con menos de 2 puntos restantes se limpia la ruta dibujada.
    deleteMultiplePois(ids) {
        const idSet = new Set(ids);
        if (idSet.size === 0) return;

        const planner = window.RoutePlanner;
        let routeChanged = false;
        if (planner && Array.isArray(planner.points)) {
            for (let i = planner.points.length - 1; i >= 0; i--) {
                const linked = planner.points[i].linkedPoiId;
                if (linked && idSet.has(linked)) {
                    planner.points.splice(i, 1);
                    routeChanged = true;
                }
            }
        }

        const removedCount = this.pois.filter(p => idSet.has(p.id)).length;
        this._toTrash(this.pois.filter(p => idSet.has(p.id)));
        this.pois = this.pois.filter(p => !idSet.has(p.id));

        if (this.hoveredPoiId && idSet.has(this.hoveredPoiId)) this.hoveredPoiId = null;
        if (this.movingPoiId && idSet.has(this.movingPoiId)) this.stopMovingPoi();

        this.selectedPoiIds.clear();
        this.isSelectMode = false;
        this.confirmBulkDelete = false;

        this.saveToStorage();
        this.renderAllMarkers();

        if (routeChanged && planner) {
            if (typeof planner.syncSegmentsArray === "function") planner.syncSegmentsArray();
            if (typeof planner.refreshAutoPointNames === "function") planner.refreshAutoPointNames();
            if (typeof planner.renderMarkers === "function") planner.renderMarkers();
            if (typeof planner.renderActiveDrawerTab === "function") planner.renderActiveDrawerTab();
            if (typeof planner.updateDynamicCursorLine === "function") planner.updateDynamicCursorLine();

            if (planner.points.length >= 2 && typeof planner.calcularRutaBRouter === "function") {
                planner.calcularRutaBRouter();
            } else if (planner.points.length < 2) {
                this.resetPlannerRoute(planner);
            }
        }

        this.refreshDrawerListIfActive();
        window.RoutePlanner?.showToast?.(
            removedCount === 1 ? "1 punto de interés eliminado" : `${removedCount} puntos de interés eliminados`
        );
    },

    // ==========================================
    // 4. MODAL DE EDICIÓN DE POI (CON PESTAÑAS LUGARES / GIROS E INTEGRACIÓN EN RUTA)
    // ==========================================
    openEditModal(poiId) {
        const poi = this.pois.find(p => p.id === poiId);
        if (!poi) return;

        this.stopMovingPoi();
        document.getElementById("otromundo-poi-edit-modal")?.remove();

        const currentVisual = this.getPoiVisualMeta(poi);
        let selectedCategory = poi.category || "custom";
        let selectedIcon = currentVisual.icon;
        let selectedColor = currentVisual.color;
        let selectedLabel = currentVisual.label;
        let asRoutePoint = Boolean(poi.asRoutePoint);
        // Contadores de las pestañas del catálogo: se calculan para que no se desfasen al añadir o quitar SVG
        const totalTurnIcons = this.turnIconsCatalog.reduce((sum, f) => sum + f.icons.length, 0);
        const totalPlaceIcons = this.getFolderCatalog().reduce((sum, f) => sum + f.icons.length, 0);
        let activeCatalogTab = this.isTurnIconPath(selectedIcon) ? "turn" : "pois";

        const buildCatalogHTML = (filterQuery = "") => {
            const query = filterQuery.trim().toLowerCase();
            const isTurnTab = activeCatalogTab === "turn";
            const folders = isTurnTab ? this.turnIconsCatalog : this.getFolderCatalog();
            const baseFolderPrefix = isTurnTab ? "turn-icons/" : "pois_otromundo/";

            return folders.map(folder => {
                const filteredIcons = folder.icons.filter(file => {
                    if (!query) return true;
                    const esName = (this.iconSpanishNames[file] || "").toLowerCase();
                    return file.toLowerCase().includes(query) ||
                           esName.includes(query) ||
                           folder.label.toLowerCase().includes(query) ||
                           folder.id.toLowerCase().includes(query);
                });

                if (filteredIcons.length === 0) return "";

               const gridItems = filteredIcons.map(file => {
            const iconPath = isTurnTab ?
                `${baseFolderPrefix}${file}` :
                `${baseFolderPrefix}${folder.id ? `${folder.id}/` : ""}${file}`;
            const prettyName = this.formatIconName(file);
            const active = selectedIcon === iconPath;
                    return `
                        <button type="button" class="poi-catalog-icon-btn" data-icon="${iconPath}" data-color="${folder.color}" data-label="${prettyName}" title="${prettyName}" style="
                            display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
                            background: ${active ? 'rgba(0, 229, 255, 0.18)' : 'rgba(255, 255, 255, 0.03)'};
                            border: 1.5px solid ${active ? '#00e5ff' : 'rgba(255, 255, 255, 0.08)'};
                            border-radius: 9px; padding: 6px 4px; cursor: pointer; min-width: 0;
                        ">
                            ${this.renderIconPreviewHTML(iconPath, 26)}
                            <span style="font-size: 0.64rem; color: #ddd; width: 100%; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; pointer-events: none;">${prettyName}</span>
                        </button>
                    `;
                }).join("");

                return `
                    <div style="display: flex; flex-direction: column; gap: 6px; margin-bottom: 10px;">
                        <div style="display: flex; align-items: center; justify-content: space-between; font-size: 0.74rem; font-weight: bold; color: ${folder.color}; border-bottom: 1px solid rgba(255,255,255,0.08); padding-bottom: 3px;">
                            <span>${this.ICO("list", 12)} ${folder.label}</span>
                            <span style="font-size: 0.68rem; color: #888;">${filteredIcons.length}</span>
                        </div>
                        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px;">
                            ${gridItems}
                        </div>
                    </div>
                `;
            }).join("") || `<div style="text-align: center; color: #888; font-size: 0.78rem; padding: 16px;">No se encontraron iconos con ese nombre</div>`;
        };

        const initialName = poi.name;
        const initialDesc = poi.description || "";
        const initialIcon = selectedIcon;
        const initialRoute = asRoutePoint;

        const modalHTML = `
        <div id="otromundo-poi-edit-modal" style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.75); backdrop-filter: blur(4px); z-index: 35000; display: flex; align-items: center; justify-content: center; padding: 14px; box-sizing: border-box; pointer-events: auto;">
            <div id="poi-edit-dialog" style="background: #121214; border: 1.5px solid #00e5ff; border-radius: 18px; width: 100%; max-width: 410px; max-height: 100%; overflow: hidden; box-shadow: 0 12px 36px rgba(0,0,0,0.85); color: #fff; font-family: sans-serif; display: flex; flex-direction: column;">

                <div style="padding: 12px 16px; border-bottom: 1px solid rgba(255,255,255,0.1); display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;">
                    <div style="display: flex; align-items: center; gap: 10px; font-weight: bold; color: #00e5ff; font-size: 0.95rem;">
                        <div id="poi-modal-preview-wrap">${this.renderIconPreviewHTML(selectedIcon, 24)}</div>
                        <div>
                            <div>Editar Punto de Interés</div>
                            <div id="poi-modal-preview-sub" style="font-size: 0.7rem; color: #aaa; font-weight: normal;">${selectedLabel}</div>
                        </div>
                    </div>
                    <button id="btn-close-poi-modal" style="background: transparent; border: none; color: #aaa; font-size: 1.15rem; cursor: pointer; padding: 4px 6px;">✕</button>
                </div>

                <!-- Pantalla 1: formulario -->
                <div id="poi-pane-form" style="display: flex; flex-direction: column; flex: 1; min-height: 0;">
                    <div style="padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; -webkit-overflow-scrolling: touch; flex: 1; min-height: 0;">

                        <div style="display: flex; flex-direction: column; gap: 4px;">
                            <label style="font-size: 0.75rem; color: #aaa;">Nombre del punto:</label>
                            <input type="text" id="poi-edit-name" value="${poi.name.replace(/"/g, '&quot;')}" style="background: #09090b; border: 1px solid rgba(255,255,255,0.18); border-radius: 9px; color: #fff; padding: 8px 10px; font-size: 16px; outline: none;">
                        </div>

                        <!-- Icono elegido: al pulsar se abre el catálogo en una segunda pantalla -->
                        <div id="poi-icon-row" role="button" tabindex="0" style="display: flex; align-items: center; gap: 12px; background: rgba(255,255,255,0.04); border: 1px solid rgba(0,229,255,0.35); border-radius: 10px; padding: 9px 11px; cursor: pointer;">
                            <div id="poi-icon-row-preview" style="width: 34px; display: flex; justify-content: center; flex-shrink: 0;">${this.renderIconPreviewHTML(selectedIcon, 30)}</div>
                            <div style="flex: 1; min-width: 0;">
                                <div style="font-size: 0.72rem; color: #aaa;">Icono</div>
                                <div id="poi-icon-row-label" style="font-size: 0.9rem; font-weight: bold; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${selectedLabel}</div>
                            </div>
                            <span style="color: #00e5ff; font-weight: bold; font-size: 0.8rem; white-space: nowrap;">Cambiar ›</span>
                        </div>

                        <!-- Interruptor para integrar este POI como punto de paso en la ruta -->
                        <div id="poi-route-point-row" style="display: flex; align-items: center; justify-content: space-between; gap: 10px; background: rgba(0, 229, 255, 0.06); border: 1px solid rgba(0, 229, 255, 0.25); border-radius: 10px; padding: 9px 11px; cursor: pointer;">
                            <div style="display: flex; flex-direction: column; gap: 2px;">
                                <span style="font-size: 0.8rem; font-weight: bold; color: #fff;">Incluir en el trazado de la ruta</span>
                                <span style="font-size: 0.69rem; color: #aaa;">Fuerza a que la ruta pase por este punto</span>
                            </div>
                            <label class="switch" style="pointer-events: none; flex-shrink: 0;">
                                <input type="checkbox" id="poi-edit-as-route" ${asRoutePoint ? "checked" : ""}>
                                <span class="slider-round"></span>
                            </label>
                        </div>

                        <div style="display: flex; flex-direction: column; gap: 4px;">
                            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                                <label style="font-size: 0.75rem; color: #aaa;">Notas o descripción (opcional):</label>
                                ${this.parseOsmUid(poi.osmId) ? `<button id="btn-poi-enrich-osm" type="button" style="background: rgba(255, 171, 64, 0.14); border: 1px solid rgba(255, 171, 64, 0.5); color: #ffab40; border-radius: 7px; padding: 4px 9px; font-size: 0.72rem; font-weight: bold; cursor: pointer; white-space: nowrap;">${this.hasOsmData(poi) ? "✓ Datos OSM · Actualizar" : this.ICO("global-research", 12) + " Enriquecer con OSM"}</button>` : ""}
                            </div>
                            <textarea id="poi-edit-desc" rows="${this.hasOsmData(poi) ? 7 : 2}" placeholder="Ej. Fuente con agua todo el año, desvío a la izquierda..." style="background: #09090b; border: 1px solid rgba(255,255,255,0.18); border-radius: 9px; color: #fff; padding: 7px 10px; font-size: 16px; outline: none; resize: vertical; font-family: sans-serif;">${this.escapeHtml(poi.description || "")}</textarea>
                        </div>

                        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.7rem; color: #999; background: rgba(255,255,255,0.03); padding: 7px 9px; border-radius: 8px;">
                            <span>${this.ICO("marker", 12)} ${poi.coords[1].toFixed(5)}, ${poi.coords[0].toFixed(5)}${Number.isFinite(poi.ele) ? ` · ${Math.round(poi.ele)} m` : ""}</span>
                            <button id="btn-move-poi-on-map" type="button" style="background: rgba(0, 229, 255, 0.14); border: 1px solid rgba(0, 229, 255, 0.5); color: #00e5ff; border-radius: 7px; padding: 5px 10px; font-size: 0.74rem; font-weight: bold; cursor: pointer; white-space: nowrap;">
                                ${this.ICO("expand", 12)} Mover en el mapa
                            </button>
                        </div>

                    </div>

                    <div style="padding: 12px 16px; border-top: 1px solid rgba(255,255,255,0.1); display: flex; gap: 8px; flex-shrink: 0; background: #121214;">
                        <button id="btn-delete-poi" type="button" style="background: rgba(255, 59, 48, 0.14); border: 1px solid #ff3b30; color: #ff3b30; border-radius: 10px; padding: 9px 12px; font-weight: bold; font-size: 0.82rem; cursor: pointer; white-space: nowrap;">
                            Eliminar
                        </button>
                        <button id="btn-save-poi" type="button" style="flex: 1; background: #00e5ff; border: none; color: #121212; border-radius: 10px; padding: 9px 14px; font-weight: bold; font-size: 0.85rem; cursor: pointer;">
                            Guardar Cambios
                        </button>
                    </div>
                </div>

                <!-- Pantalla 2: catálogo de iconos (Lugares / Dirección y giros) -->
                <div id="poi-pane-catalog" style="display: none; flex-direction: column; flex: 1; min-height: 0;">
                    <div style="padding: 8px 16px; border-bottom: 1px solid rgba(255,255,255,0.08); display: flex; align-items: center; gap: 8px; flex-shrink: 0;">
                        <button id="poi-cat-back" type="button" style="background: transparent; border: none; color: #00e5ff; font-weight: bold; font-size: 0.86rem; cursor: pointer; padding: 6px 6px 6px 0;">‹ Volver</button>
                        <span style="font-size: 0.86rem; font-weight: bold; color: #fff;">Elegir icono</span>
                    </div>
                    <div style="padding: 10px 16px 0; display: flex; flex-direction: column; gap: 8px; flex-shrink: 0;">
                        <div style="display: flex; gap: 6px; background: rgba(255,255,255,0.04); padding: 4px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.08);">
                            <button type="button" id="poi-cat-tab-pois" style="flex: 1; padding: 6px 8px; border-radius: 6px; border: none; font-size: 0.76rem; font-weight: bold; cursor: pointer; background: ${activeCatalogTab === 'pois' ? '#00e5ff' : 'transparent'}; color: ${activeCatalogTab === 'pois' ? '#121212' : '#aaa'};">
                                Lugares (${totalPlaceIcons})
                            </button>
                            <button type="button" id="poi-cat-tab-turn" style="flex: 1; padding: 6px 8px; border-radius: 6px; border: none; font-size: 0.76rem; font-weight: bold; cursor: pointer; background: ${activeCatalogTab === 'turn' ? '#00e5ff' : 'transparent'}; color: ${activeCatalogTab === 'turn' ? '#121212' : '#aaa'};">
                                Dirección / Giros (${totalTurnIcons})
                            </button>
                        </div>
                        <div style="position: relative; display: flex; color: #00e5ff;"><span style="position: absolute; left: 9px; top: 50%; transform: translateY(-50%); display: flex; pointer-events: none;">${this.ICO("search", 13)}</span><input type="text" id="poi-catalog-search" placeholder="Buscar icono (ej. fuente, glorieta, girar izquierda...)" style="width: 100%; box-sizing: border-box; background: #09090b; border: 1px solid rgba(0,229,255,0.35); border-radius: 8px; color: #fff; padding: 7px 10px 7px 30px; font-size: 16px; outline: none;"></div>
                    </div>
                    <div id="poi-catalog-scroll-area" style="flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch; margin: 10px 16px 14px; border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 8px; background: rgba(0,0,0,0.25);">
                        ${buildCatalogHTML()}
                    </div>
                </div>

            </div>
        </div>`;

        document.body.insertAdjacentHTML("beforeend", modalHTML);

        const modal = document.getElementById("otromundo-poi-edit-modal");
        const dialog = document.getElementById("poi-edit-dialog");
        const previewWrap = document.getElementById("poi-modal-preview-wrap");
        const previewSub = document.getElementById("poi-modal-preview-sub");
        const searchInput = document.getElementById("poi-catalog-search");
        const scrollArea = document.getElementById("poi-catalog-scroll-area");
        const tabPoisBtn = document.getElementById("poi-cat-tab-pois");
        const tabTurnBtn = document.getElementById("poi-cat-tab-turn");
        const routePointRow = document.getElementById("poi-route-point-row");
        const routePointCheckbox = document.getElementById("poi-edit-as-route");
        const paneForm = document.getElementById("poi-pane-form");
        const paneCatalog = document.getElementById("poi-pane-catalog");
        const iconRow = document.getElementById("poi-icon-row");

        // El modal sigue al área VISIBLE del navegador: con el teclado abierto (iOS) el botón Guardar no queda tapado.
        const vv = window.visualViewport;
        const fitToViewport = () => {
            if (!vv || !modal.isConnected) return;
            modal.style.inset = "auto";
            modal.style.top = vv.offsetTop + "px";
            modal.style.left = vv.offsetLeft + "px";
            modal.style.width = vv.width + "px";
            modal.style.height = vv.height + "px";
        };
        if (vv) { vv.addEventListener("resize", fitToViewport); vv.addEventListener("scroll", fitToViewport); fitToViewport(); }
        const closeModal = () => {
            if (vv) { vv.removeEventListener("resize", fitToViewport); vv.removeEventListener("scroll", fitToViewport); }
            modal?.remove();
        };

        // Cambios sin guardar (nombre, notas, icono, punto de ruta)
        const isDirty = () =>
            (document.getElementById("poi-edit-name")?.value.trim() || "") !== initialName.trim() ||
            (document.getElementById("poi-edit-desc")?.value.trim() || "") !== initialDesc.trim() ||
            selectedIcon !== initialIcon || asRoutePoint !== initialRoute;

        // Alterna entre el formulario y el catálogo de iconos (misma ventana)
        const showPane = (name) => {
            const cat = name === "catalog";
            paneForm.style.display = cat ? "none" : "flex";
            paneCatalog.style.display = cat ? "flex" : "none";
            dialog.style.height = cat ? "100%" : "";
            if (cat) {
                const active = [...modal.querySelectorAll(".poi-catalog-icon-btn")].find(b => b.dataset.icon === selectedIcon);
                if (active) active.scrollIntoView({ block: "center" });
            }
        };
        iconRow?.addEventListener("click", () => showPane("catalog"));
        iconRow?.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showPane("catalog"); } });
        document.getElementById("poi-cat-back")?.addEventListener("click", () => showPane("form"));

        routePointRow?.addEventListener("click", () => {
            asRoutePoint = !asRoutePoint;
            if (routePointCheckbox) routePointCheckbox.checked = asRoutePoint;
        });

        const updateSelectionUI = () => {
            if (previewWrap) previewWrap.innerHTML = this.renderIconPreviewHTML(selectedIcon, 24);
            if (previewSub) previewSub.innerText = selectedLabel;
            const rowPrev = document.getElementById("poi-icon-row-preview");
            const rowLabel = document.getElementById("poi-icon-row-label");
            if (rowPrev) rowPrev.innerHTML = this.renderIconPreviewHTML(selectedIcon, 30);
            if (rowLabel) rowLabel.innerText = selectedLabel;

            modal.querySelectorAll(".poi-catalog-icon-btn").forEach(b => {
                const active = selectedIcon === b.dataset.icon;
                b.style.background = active ? "rgba(0, 229, 255, 0.18)" : "rgba(255, 255, 255, 0.03)";
                b.style.borderColor = active ? "#00e5ff" : "rgba(255, 255, 255, 0.08)";
            });
        };

        // Al elegir un icono se vuelve al formulario
        const bindCatalogEvents = () => {
            modal.querySelectorAll(".poi-catalog-icon-btn").forEach(btn => {
                btn.addEventListener("click", () => {
                    selectedCategory = "custom";
                    selectedIcon = btn.dataset.icon;
                    selectedColor = btn.dataset.color;
                    selectedLabel = btn.dataset.label;
                    updateSelectionUI();
                    showPane("form");
                });
            });
        };
        bindCatalogEvents();

        const switchCatalogTab = (targetTab) => {
            activeCatalogTab = targetTab;
            if (tabPoisBtn) {
                tabPoisBtn.style.background = targetTab === "pois" ? "#00e5ff" : "transparent";
                tabPoisBtn.style.color = targetTab === "pois" ? "#121212" : "#aaa";
            }
            if (tabTurnBtn) {
                tabTurnBtn.style.background = targetTab === "turn" ? "#00e5ff" : "transparent";
                tabTurnBtn.style.color = targetTab === "turn" ? "#121212" : "#aaa";
            }
            if (scrollArea) {
                scrollArea.innerHTML = buildCatalogHTML(searchInput?.value || "");
                bindCatalogEvents();
            }
        };

        tabPoisBtn?.addEventListener("click", () => switchCatalogTab("pois"));
        tabTurnBtn?.addEventListener("click", () => switchCatalogTab("turn"));

        searchInput?.addEventListener("input", (e) => {
            if (scrollArea) {
                scrollArea.innerHTML = buildCatalogHTML(e.target.value);
                bindCatalogEvents();
            }
        });

        const enrichBtn = document.getElementById("btn-poi-enrich-osm");
        if (enrichBtn) {
            enrichBtn.addEventListener("click", async () => {
                const ta = document.getElementById("poi-edit-desc");
                if (!ta || enrichBtn.disabled) return;
                enrichBtn.disabled = true;
                enrichBtn.textContent = "Consultando OSM…";
                try {
                    const res = await this.enrichPoiFromOsm(poi, { baseDescription: ta.value });
                    ta.value = res.description;
                    ta.rows = 7;
                    enrichBtn.textContent = "✓ Datos OSM · Actualizar";
                    window.RoutePlanner?.showToast?.("Datos de OSM añadidos: revísalos y pulsa Guardar");
                } catch (err) {
                    console.warn("Enriquecimiento OSM:", err);
                    enrichBtn.innerHTML = this.hasOsmData(poi) ? "✓ Datos OSM · Actualizar" : this.ICO("global-research", 12) + " Enriquecer con OSM";
                    window.RoutePlanner?.showToast?.(`No se pudo consultar OSM: ${(err && err.message) || err}`);
                } finally {
                    enrichBtn.disabled = false;
                }
            });
        }

        // Cerrar con ✕: si hay cambios sin guardar se pregunta. Tocar fuera del modal NO cierra si hay cambios.
        document.getElementById("btn-close-poi-modal")?.addEventListener("click", () => {
            if (isDirty() && !window.confirm("Hay cambios sin guardar. ¿Descartarlos?")) return;
            closeModal();
        });
        modal.addEventListener("click", (e) => {
            if (e.target !== modal) return;
            if (isDirty()) { window.RoutePlanner?.showToast?.("Hay cambios sin guardar: pulsa Guardar o ✕ para descartar"); return; }
            closeModal();
        });

        document.getElementById("btn-move-poi-on-map")?.addEventListener("click", () => {
            const newName = document.getElementById("poi-edit-name")?.value.trim() || poi.name;
            const newDesc = document.getElementById("poi-edit-desc")?.value.trim() || "";
            this.updatePoi(poi.id, {
                name: newName,
                category: selectedCategory,
                customIcon: selectedIcon,
                customColor: selectedColor,
                customLabel: selectedLabel,
                description: newDesc,
                asRoutePoint
            });
            closeModal();
            this.startMovingPoi(poi.id);
        });

        // Eliminar en dos pasos: el primer toque pide confirmación durante 3 s
        const deleteBtn = document.getElementById("btn-delete-poi");
        let deleteArmed = false, deleteTimer = null;
        deleteBtn?.addEventListener("click", () => {
            if (!deleteArmed) {
                deleteArmed = true;
                deleteBtn.textContent = "¿Seguro? Eliminar";
                deleteBtn.style.background = "#ff3b30";
                deleteBtn.style.color = "#fff";
                deleteTimer = setTimeout(() => {
                    deleteArmed = false;
                    deleteBtn.textContent = "Eliminar";
                    deleteBtn.style.background = "rgba(255, 59, 48, 0.14)";
                    deleteBtn.style.color = "#ff3b30";
                }, 3000);
                return;
            }
            clearTimeout(deleteTimer);
            this.deletePoi(poi.id);
            closeModal();
        });

        document.getElementById("btn-save-poi")?.addEventListener("click", () => {
            const newName = document.getElementById("poi-edit-name")?.value.trim() || poi.name;
            const newDesc = document.getElementById("poi-edit-desc")?.value.trim() || "";
            this.updatePoi(poi.id, {
                name: newName,
                category: selectedCategory,
                customIcon: selectedIcon,
                customColor: selectedColor,
                customLabel: selectedLabel,
                description: newDesc,
                asRoutePoint
            });
            window.RoutePlanner?.showToast?.(
                asRoutePoint
                    ? `POI "${newName}" guardado e integrado en ruta`
                    : `POI "${newName}" guardado`
            );
            closeModal();
        });
    },

    // ==========================================
    // 5. PESTAÑA "POIs" EN EL PANEL LATERAL DE GESTIÓN DE RUTA
    // ==========================================
    injectPoisTabInDrawer() {
        const waitForTabs = setInterval(() => {
            const tabSegmentsBtn = document.getElementById("tab-btn-segments");
            const tabPointsBtn = document.getElementById("tab-btn-points");
            if (!tabSegmentsBtn || !tabPointsBtn || document.getElementById("tab-btn-pois")) {
                if (document.getElementById("tab-btn-pois")) clearInterval(waitForTabs);
                return;
            }

            const tabBar = tabSegmentsBtn.parentElement;
            const tabPoisBtn = document.createElement("button");
            tabPoisBtn.id = "tab-btn-pois";
            tabPoisBtn.style.cssText = "flex: 1; background: transparent; color: #aaa; border: none; padding: 6px; border-radius: 6px; font-weight: bold; font-size: 0.8rem; cursor: pointer;";
            tabPoisBtn.innerHTML = `POIs <span id="planner-pois-count">(${this.pois.length})</span>`;

            tabBar.appendChild(tabPoisBtn);

            const resetOtherTabs = () => {
                tabPoisBtn.style.background = "transparent";
                tabPoisBtn.style.color = "#aaa";
                this.optimizePointsDrawerLayout();
            };

            tabPointsBtn.addEventListener("click", resetOtherTabs);
            tabSegmentsBtn.addEventListener("click", resetOtherTabs);

            tabPoisBtn.addEventListener("click", () => {
                if (window.RoutePlanner) window.RoutePlanner.activeTab = "pois";
                tabPointsBtn.style.background = "transparent";
                tabPointsBtn.style.color = "#aaa";
                tabSegmentsBtn.style.background = "transparent";
                tabSegmentsBtn.style.color = "#aaa";
                tabPoisBtn.style.background = "#00e5ff";
                tabPoisBtn.style.color = "#121212";
                this.isSelectMode = false;
                this.confirmBulkDelete = false;
                this.selectedPoiIds.clear();
                this.optimizePointsDrawerLayout();
                this.renderPoisListDrawer();
            });

            clearInterval(waitForTabs);
        }, 150);
    },

    isPoisTabActive() {
        const tabPoisBtn = document.getElementById("tab-btn-pois");
        const isVisuallyActive = tabPoisBtn && (
            tabPoisBtn.style.background.includes("0, 229, 255") ||
            tabPoisBtn.style.background.includes("#00e5ff")
        );
        return window.RoutePlanner?.activeTab === "pois" || Boolean(isVisuallyActive);
    },

    refreshDrawerListIfActive() {
        const countEl = document.getElementById("planner-pois-count");
        if (countEl) countEl.innerText = `(${this.pois.length})`;
        if (this.isPoisTabActive()) {
            this.renderPoisListDrawer();
        }
    },

    // Interpreta coordenadas decimales o URIs geo: / enlaces de mapas
    // Soporta:
    //   - "37.18245, -5.78120" o "37.18245 -5.78120"
    //   - "geo:37.18245,-5.78120"
    //   - "geo:37.18245,-5.78120?q=37.18245,-5.78120(Fuente del Valle)"
    //   - Enlaces con "?q=37.18245,-5.78120" o "@37.18245,-5.78120"
    parseCoordsOrGeoInput(rawInput) {
        const text = String(rawInput || "").trim();
        if (!text) return null;

        let extractedName = "";
        const labelMatch = text.match(/\(([^)]+)\)/);
        if (labelMatch && labelMatch[1]) {
            try {
                extractedName = decodeURIComponent(labelMatch[1]).trim();
            } catch (e) {
                extractedName = labelMatch[1].trim();
            }
        }

        const coordMatch = text.match(/(-?\d{1,2}\.\d+)\s*[,;\s]\s*(-?\d{1,3}\.\d+)/);
        if (!coordMatch) return null;

        const lat = parseFloat(coordMatch[1]);
        const lng = parseFloat(coordMatch[2]);

        if (isNaN(lat) || isNaN(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
            return null;
        }

        return {
            coords: [lng, lat],
            name: extractedName
        };
    },

    // ==========================================
    // SUBPESTAÑAS FAVORITOS / PAPELERA
    // ==========================================
    // Icono de ui-icons/ pintado con el color del texto que lo rodea (sustituye a los emojis)
    ICO(name, size = 13) {
        const u = `url(ui-icons/fi-rr-${name}.svg) center / contain no-repeat`;
        return `<span aria-hidden="true" style="display: inline-block; width: ${size}px; height: ${size}px; vertical-align: -2px; flex-shrink: 0; background-color: currentColor; -webkit-mask: ${u}; mask: ${u};"></span>`;
    },

    STAR_SVG(filled, size = 16) {
        return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${filled ? "#ffc107" : "none"}" stroke="${filled ? "#ffc107" : "#aaa"}" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2.5 14.9 8.7 21.5 9.5 16.6 14.1 17.9 20.8 12 17.5 6.1 20.8 7.4 14.1 2.5 9.5 9.1 8.7"></polygon></svg>`;
    },
    buildListTabs() {
        const wrap = document.createElement("div");
        wrap.style.cssText = "display: flex; gap: 4px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 3px; flex-shrink: 0;";
        [["mine", `Mis POIs (${this.pois.length})`], ["favs", `Favoritos (${this.favorites.length})`], ["trash", `Papelera (${this.trash.length})`]].forEach(([id, label]) => {
            const b = document.createElement("button");
            b.type = "button";
            b.textContent = label;
            const on = this.listView === id;
            b.style.cssText = `flex: 1; border: none; border-radius: 8px; padding: 6px 4px; font-size: 0.72rem; font-weight: bold; cursor: pointer; white-space: nowrap;
                background: ${on ? "#00e5ff" : "transparent"}; color: ${on ? "#121214" : "#bbb"};`;
            b.addEventListener("click", () => {
                if (this.listView === id) return;
                this.listView = id;
                this.isSelectMode = false; this.selectedPoiIds.clear(); this.confirmBulkDelete = false;
                this.renderPoisListDrawer();
            });
            wrap.appendChild(b);
        });
        return wrap;
    },
    // Vista de Favoritos o Papelera dentro de la pestaña POIs
    renderLibraryView(container) {
        const isTrash = this.listView === "trash";
        const items = isTrash ? this.trash.slice().reverse().map(t => ({ snap: t.poi, when: t.deletedAt })) : this.favorites.slice().sort((a, b) => (b.favAt || 0) - (a.favAt || 0)).map(f => ({ snap: f, when: f.favAt }));
        const mkBtn = (label, css, fn) => { const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.style.cssText = `border-radius: 7px; padding: 5px 9px; font-size: 0.72rem; font-weight: bold; cursor: pointer; ${css}`; b.addEventListener("click", (e) => { e.stopPropagation(); fn(); }); return b; };
        const info = document.createElement("div");
        info.style.cssText = "font-size: 0.72rem; color: #999; line-height: 1.4; flex-shrink: 0;";
        info.textContent = isTrash
            ? `Aquí quedan los POIs que borras (no favoritos) durante ${this.TRASH_DAYS} días, hasta un máximo de ${this.TRASH_MAX}.`
            : "Marca un POI con la estrella en «Mis POIs»: se guarda aquí aunque lo borres o vacíes la lista y puedes volver a ponerlo en el mapa cuando quieras.";
        container.appendChild(info);

        const missing = items.filter(it => !this.pois.some(p => p.id === it.snap.id));
        if (items.length) {
            const bar = document.createElement("div");
            bar.style.cssText = "display: flex; gap: 6px; flex-wrap: wrap; flex-shrink: 0;";
            if (missing.length) bar.appendChild(mkBtn(`${isTrash ? "Restaurar" : "Añadir al mapa"} todos (${missing.length})`, "background: rgba(0,229,255,0.14); border: 1px solid #00e5ff; color: #00e5ff;",
                () => { missing.forEach(it => this.restorePoi(it.snap, { fromTrash: isTrash })); window.RoutePlanner?.showToast?.(`${missing.length} POI${missing.length === 1 ? "" : "s"} en el mapa`); }));
            if (isTrash) bar.appendChild(mkBtn("Vaciar papelera", "background: rgba(255,59,48,0.14); border: 1px solid rgba(255,59,48,0.45); color: #ff3b30;",
                () => { this.trash = []; this.saveToStorage(); this.renderPoisListDrawer(); }));
            if (bar.childNodes.length) container.appendChild(bar);
        } else {
            const empty = document.createElement("div");
            empty.style.cssText = "text-align: center; color: #777; font-size: 0.8rem; padding: 18px 8px;";
            empty.textContent = isTrash ? "La papelera está vacía." : "Aún no tienes favoritos.";
            container.appendChild(empty);
        }

        items.forEach(({ snap, when }) => {
            const visual = this.getPoiVisualMeta(snap);
            const live = this.pois.some(p => p.id === snap.id);
            const row = document.createElement("div");
            row.style.cssText = `display: flex; align-items: center; gap: 8px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-left: 3px solid ${visual.color}; border-radius: 10px; padding: 8px 10px; flex-shrink: 0;`;
            const date = when ? new Date(when).toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit" }) : "";
            row.innerHTML = `${this.renderIconPreviewHTML(visual.icon, 22)}
                <div style="flex: 1; min-width: 0;">
                    <div class="lib-name" style="font-size: 0.84rem; font-weight: bold; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"></div>
                    <div class="lib-sub" style="font-size: 0.7rem; color: #aaa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"></div>
                </div>`;
            row.querySelector(".lib-name").textContent = snap.name || "POI";
            row.querySelector(".lib-sub").textContent = `${visual.label}${live ? " · en el mapa" : ""}${date ? (isTrash ? " · borrado " : " · ") + date : ""}`;
            const acts = document.createElement("div");
            acts.style.cssText = "display: flex; align-items: center; gap: 5px; flex-shrink: 0;";
            acts.appendChild(live
                ? mkBtn("Centrar", "background: transparent; border: 1px solid rgba(255,255,255,0.2); color: #ddd;", () => window.map?.flyTo({ center: snap.coords, zoom: 16 }))
                : mkBtn(isTrash ? "Restaurar" : "Al mapa", "background: rgba(0,229,255,0.14); border: 1px solid #00e5ff; color: #00e5ff;", () => {
                    this.restorePoi(snap, { fromTrash: isTrash });
                    window.map?.flyTo({ center: snap.coords, zoom: 16 });
                    window.RoutePlanner?.showToast?.(`"${snap.name}" de nuevo en el mapa`);
                }));
            if (isTrash) {
                acts.appendChild(mkBtn("✕", "background: transparent; border: 1px solid rgba(255,59,48,0.45); color: #ff3b30; padding: 5px 8px;", () => { this.trash = this.trash.filter(t => t.poi.id !== snap.id); this.saveToStorage(); this.renderPoisListDrawer(); }));
                acts.lastChild.title = "Eliminar definitivamente";
            } else {
                const star = mkBtn("", "background: transparent; border: none; padding: 4px; display: flex;", () => this.removeFavoriteById(snap.id));
                star.innerHTML = this.STAR_SVG(true, 18); star.title = "Quitar de favoritos";
                acts.appendChild(star);
            }
            row.appendChild(acts);
            container.appendChild(row);
        });
    },

    renderPoisListDrawer() {
        const container = document.getElementById("planner-points-items-container");
        const countEl = document.getElementById("planner-pois-count");
        if (!container) return;

        this.optimizePointsDrawerLayout();
        if (countEl) countEl.innerText = `(${this.pois.length})`;
        const prevScroll = container.scrollTop; // se conserva al repintar (marcar casillas, guardar POIs...)
        container.innerHTML = "";

        // Subpestañas: Mis POIs | Favoritos | Papelera
        container.appendChild(this.buildListTabs());
        if (this.listView !== "mine") {
            this.renderLibraryView(container);
            container.scrollTop = prevScroll;
            return;
        }

        // Interruptor para mostrar / ocultar siempre los nombres de POIs
        const toggleLabelsCard = document.createElement("div");
        toggleLabelsCard.style.cssText = `
            display: flex; align-items: center; justify-content: space-between;
            background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.09);
            border-radius: 10px; padding: 8px 12px; cursor: pointer; gap: 8px; flex-shrink: 0;
        `;
        toggleLabelsCard.innerHTML = `
            <div style="display: flex; flex-direction: column; gap: 1px;">
                <span style="font-size: 0.8rem; font-weight: bold; color: #fff;">Mostrar nombres siempre</span>
                <span style="font-size: 0.69rem; color: #999;">Si está desactivado, se ven al pasar la diana o el ratón</span>
            </div>
            <label class="switch" style="pointer-events: none; flex-shrink: 0;">
                <input type="checkbox" id="toggle-pois-always-labels" ${this.alwaysShowLabels ? "checked" : ""}>
                <span class="slider-round"></span>
            </label>
        `;
        toggleLabelsCard.addEventListener("click", () => {
            this.alwaysShowLabels = !this.alwaysShowLabels;
            const cb = document.getElementById("toggle-pois-always-labels");
            if (cb) cb.checked = this.alwaysShowLabels;
            this.saveToStorage();
            this.scheduleLabelVisibilityUpdate();
        });
        container.appendChild(toggleLabelsCard);

        // Tarjeta unificada de creación rápida de POI:
        // 1) Centro del mapa (diana), 2) Coordenadas o URI geo:, 3) Buscador Nominatim
        const quickCreateCard = document.createElement("div");
        quickCreateCard.style.cssText = `
            display: flex; flex-direction: column; gap: 8px;
            background: rgba(0, 229, 255, 0.05); border: 1px solid rgba(0, 229, 255, 0.28);
            border-radius: 11px; padding: 9px; flex-shrink: 0;
        `;

        quickCreateCard.innerHTML = `
            <button type="button" id="poi-quick-center-btn" style="
                width: 100%; background: rgba(0, 229, 255, 0.14); border: 1px dashed #00e5ff;
                color: #00e5ff; border-radius: 8px; padding: 7px 10px; font-size: 0.79rem;
                font-weight: bold; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 6px;
            ">
                <span>+ Añadir POI en el centro del mapa</span>
            </button>

            <div style="display: flex; gap: 5px; align-items: center;">
                <input type="text" id="poi-quick-geo-input" placeholder="Coordenadas o geo:37.18,-5.78..." style="
                    flex: 1; min-width: 0; background: #09090b; border: 1px solid rgba(255,255,255,0.16);
                    border-radius: 7px; color: #fff; padding: 6px 8px; font-size: 0.75rem; outline: none;
                ">
                <button type="button" id="poi-quick-geo-btn" title="Crear POI en estas coordenadas" style="
                    background: #00e5ff; color: #121214; border: none; border-radius: 7px;
                    padding: 6px 10px; font-size: 0.75rem; font-weight: bold; cursor: pointer; flex-shrink: 0;
                ">Ir</button>
            </div>

            <div style="position: relative; display: flex; flex-direction: column; gap: 4px;">
                <div style="position: relative; display: flex; color: #00e5ff;"><span style="position: absolute; left: 9px; top: 50%; transform: translateY(-50%); display: flex; pointer-events: none;">${this.ICO("search", 13)}</span><input type="text" id="poi-quick-nominatim-input" placeholder="Buscar lugar en Nominatim para crear POI..." style="
                    width: 100%; box-sizing: border-box; background: #09090b; border: 1px solid rgba(255,255,255,0.16);
                    border-radius: 7px; color: #fff; padding: 6px 8px 6px 28px; font-size: 0.75rem; outline: none;
                "></div>
                <div id="poi-quick-nominatim-results" style="
                    display: none; flex-direction: column; max-height: 150px; overflow-y: auto;
                    background: #0d0d10; border: 1px solid rgba(0,229,255,0.35); border-radius: 8px;
                "></div>
            </div>
        `;
        container.appendChild(quickCreateCard);

        // Banner: waypoints temporales de un GPX / KML importado (pines ámbar) que se pueden incorporar a POIs en bloque
        const pendingWps = window.TrackImporter?.getImportedWaypoints?.() || [];
        if (pendingWps.length >= 2) {
            const wpBanner = document.createElement("div");
            wpBanner.style.cssText = `
                display: flex; align-items: center; justify-content: space-between; gap: 10px;
                background: rgba(255, 171, 0, 0.08); border: 1px solid #ffab00;
                border-radius: 11px; padding: 9px 11px; flex-shrink: 0;
            `;
            wpBanner.innerHTML = `
                <span style="font-size: 0.78rem; font-weight: bold; color: #ffab00; line-height: 1.25;">Ruta importada con ${pendingWps.length} waypoints temporales</span>
                <button type="button" id="poi-import-all-wps-btn" style="
                    background: #00e5ff; color: #121214; border: none; border-radius: 8px;
                    padding: 7px 10px; font-size: 0.75rem; font-weight: bold; cursor: pointer; flex-shrink: 0;
                ">Incorporar todos a POIs</button>
            `;
            container.appendChild(wpBanner);
            wpBanner.querySelector("#poi-import-all-wps-btn")?.addEventListener("click", () => {
                const res = window.TrackImporter?.promoteAllWaypointsToPois?.() || { added: 0, skipped: 0 };
                const msg = res.added > 0
                    ? `${res.added} POI${res.added > 1 ? "s" : ""} añadido${res.added > 1 ? "s" : ""}` + (res.skipped ? ` (${res.skipped} ya existían)` : "")
                    : "Todos los waypoints ya existían como POIs";
                window.RoutePlanner?.showToast?.(msg);
                this.renderPoisListDrawer();
            });
        }

        // 1. Añadir en centro del mapa
        quickCreateCard.querySelector("#poi-quick-center-btn")?.addEventListener("click", () => {
            if (!window.map) return;
            const center = window.map.getCenter();
            const newPoi = this.createPoi([center.lng, center.lat]);
            this.openEditModal(newPoi.id);
        });

        // 2. Añadir por coordenadas o URI geo:
        const geoInput = quickCreateCard.querySelector("#poi-quick-geo-input");
        const submitGeoInput = () => {
            const parsed = this.parseCoordsOrGeoInput(geoInput?.value);
            if (!parsed) {
                window.RoutePlanner?.showToast?.("Formato no válido. Usa lat, lon o enlace geo:");
                return;
            }
            window.map?.flyTo({ center: parsed.coords, zoom: 16 });
            const newPoi = this.createPoi(parsed.coords, parsed.name ? { name: parsed.name } : {});
            if (geoInput) geoInput.value = "";
            this.openEditModal(newPoi.id);
        };
        quickCreateCard.querySelector("#poi-quick-geo-btn")?.addEventListener("click", submitGeoInput);
        geoInput?.addEventListener("keyup", (e) => {
            if (e.key === "Enter") submitGeoInput();
        });

        // 3. Buscar en Nominatim (reutilizando window.OtroMundoGeocoder) y crear POI al seleccionar resultado
        const nomInput = quickCreateCard.querySelector("#poi-quick-nominatim-input");
        const nomResults = quickCreateCard.querySelector("#poi-quick-nominatim-results");
        let nomDebounce = null;

        // Pinta la lista de resultados. Cada fila: texto (pulsar = volar al lugar y mostrar el pin temporal con su
        // popup) y botón "+ POI" (guarda directo con icono según el tipo OSM, sin abrir el editor ni duplicar).
        // Usa la API compartida de geocoder.js (OtroMundoGeocoder.savePlaceAsPoi / focusPlace / isPlaceSavedAsPoi).
        const paintNomResults = (results) => {
            if (!nomResults) return;
            const G = window.OtroMundoGeocoder || {};
            nomResults.style.display = "flex";
            nomResults.innerHTML = "";
            if (!results.length) {
                nomResults.innerHTML = `<div style="padding: 7px 9px; font-size: 0.73rem; color: #888;">Sin resultados</div>`;
                return;
            }
            results.forEach(place => {
                const row = document.createElement("div");
                row.style.cssText = "display: flex; align-items: center; gap: 6px; border-bottom: 1px solid rgba(255,255,255,0.06); padding: 4px 6px 4px 9px;";

                const labelBtn = document.createElement("button");
                labelBtn.type = "button";
                labelBtn.style.cssText = "flex: 1; min-width: 0; text-align: left; background: transparent; border: none; color: #eee; padding: 3px 0; font-size: 0.73rem; cursor: pointer;";
                labelBtn.innerText = place.name;

                const saveBtn = document.createElement("button");
                saveBtn.type = "button";
                saveBtn.title = "Guardar como POI";
                saveBtn.style.cssText = "flex-shrink: 0; background: rgba(0, 229, 255, 0.14); border: 1px solid rgba(0, 229, 255, 0.45); color: #00e5ff; border-radius: 7px; padding: 3px 7px; font-size: 11px; font-weight: 700; cursor: pointer; line-height: 1.2;";
                saveBtn.textContent = "+ POI";
                if (typeof G.isPlaceSavedAsPoi === "function" && G.isPlaceSavedAsPoi(place)) {
                    G.applySaveBtnSavedStyle?.(saveBtn);
                }

                saveBtn.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    if (typeof G.savePlaceAsPoi !== "function") {
                        window.RoutePlanner?.showToast?.("Guardado de POIs no disponible");
                        return;
                    }
                    const res = G.savePlaceAsPoi(place);
                    // Al crear el POI el panel se repinta (se restaura la búsqueda); aquí solo se marca el botón actual.
                    if (res.ok || res.reason === "duplicate") G.applySaveBtnSavedStyle?.(saveBtn);
                });

                labelBtn.addEventListener("click", () => {
                    if (typeof G.focusPlace === "function") {
                        G.focusPlace(place, { onSaved: () => G.applySaveBtnSavedStyle?.(saveBtn) });
                    } else {
                        window.map?.flyTo({ center: [place.lon, place.lat], zoom: Math.max(place.zoom || 15, 15) });
                    }
                });

                row.appendChild(labelBtn);
                row.appendChild(saveBtn);
                nomResults.appendChild(row);
            });
        };

        const runPoiNominatimSearch = async (q) => {
            if (!nomResults) return;
            nomResults.style.display = "flex";
            nomResults.innerHTML = `<div style="padding: 7px 9px; font-size: 0.73rem; color: #eab308;">Buscando en Nominatim...</div>`;
            const reqId = this._poiNomSeq = (this._poiNomSeq || 0) + 1;
            try {
                let results = [];
                if (window.OtroMundoGeocoder && typeof window.OtroMundoGeocoder.search === "function") {
                    results = await window.OtroMundoGeocoder.search(q, 6);
                } else {
                    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&limit=6&countrycodes=es`;
                    const resp = await fetch(url);
                    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                    const raw = await resp.json();
                    results = raw.map(item => ({
                        name: item.display_name,
                        shortName: (item.display_name || "").split(",")[0].trim() || item.display_name,
                        lon: parseFloat(item.lon),
                        lat: parseFloat(item.lat),
                        zoom: 15,
                        osmClass: item.class || "",
                        osmType: item.type || ""
                    })).filter(r => !isNaN(r.lon) && !isNaN(r.lat));
                }

                if (reqId !== this._poiNomSeq) return; // llegó una respuesta más antigua que otra búsqueda posterior
                this._poiNomState = { q, results };
                paintNomResults(results);
            } catch (err) {
                if (reqId !== this._poiNomSeq) return;
                nomResults.innerHTML = `<div style="padding: 7px 9px; font-size: 0.73rem; color: #ff3b30;">Error al consultar Nominatim</div>`;
            }
        };

        nomInput?.addEventListener("input", (e) => {
            const q = e.target.value.trim();
            clearTimeout(nomDebounce);
            if (q.length < 4) {
                this._poiNomState = null;
                if (nomResults) {
                    nomResults.style.display = "none";
                    nomResults.innerHTML = "";
                }
                return;
            }
            nomDebounce = setTimeout(() => runPoiNominatimSearch(q), 1000);
        });

        nomInput?.addEventListener("keyup", (e) => {
            if (e.key === "Enter") {
                const q = nomInput.value.trim();
                // Con Enter se permiten 3 caracteres; la búsqueda automática al escribir sigue pidiendo 4.
                if (q.length >= 3) {
                    clearTimeout(nomDebounce);
                    runPoiNominatimSearch(q);
                    nomInput.blur();
                }
            }
        });

        // Si el panel se repinta (p. ej. al guardar un POI), se restaura la última búsqueda para poder
        // guardar varios resultados seguidos sin repetirla.
        if (this._poiNomState && this._poiNomState.results) {
            if (nomInput) nomInput.value = this._poiNomState.q;
            paintNomResults(this._poiNomState.results);
        }

        if (this.pois.length === 0) {
            this.isSelectMode = false;
            this.confirmBulkDelete = false;
            this.selectedPoiIds.clear();
            const emptyMsg = document.createElement("div");
            emptyMsg.style.cssText = "font-size: 0.82rem; color: #888; text-align: center; padding: 20px;";
            emptyMsg.innerText = "No hay puntos de interés personalizados";
            container.appendChild(emptyMsg);
            return;
        }

        // Limpiar IDs seleccionados que ya no existan
        for (const id of this.selectedPoiIds) {
            if (!this.pois.some(p => p.id === id)) this.selectedPoiIds.delete(id);
        }

        // Barra de acciones de limpieza / selección múltiple
        const bulkBar = document.createElement("div");
        bulkBar.style.cssText = `
            display: flex; align-items: center; justify-content: space-between; gap: 6px;
            background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.08);
            border-radius: 9px; padding: 6px 9px; flex-shrink: 0; flex-wrap: wrap;
        `;

        if (this.confirmBulkDelete) {
            const targetIds = this.isSelectMode && this.selectedPoiIds.size > 0
                ? [...this.selectedPoiIds]
                : this.pois.map(p => p.id);
            const label = targetIds.length === this.pois.length
                ? `¿Borrar todos (${targetIds.length})?`
                : `¿Borrar ${targetIds.length} seleccionados?`;

            bulkBar.innerHTML = `
                <span style="font-size: 0.74rem; font-weight: bold; color: #ff3b30;">${label}</span>
                <div style="display: flex; gap: 5px;">
                    <button type="button" id="poi-bulk-confirm-yes" style="background: #ff3b30; color: #fff; border: none; border-radius: 6px; padding: 4px 8px; font-size: 0.72rem; font-weight: bold; cursor: pointer;">Sí, borrar</button>
                    <button type="button" id="poi-bulk-confirm-no" style="background: rgba(255,255,255,0.1); color: #ddd; border: none; border-radius: 6px; padding: 4px 8px; font-size: 0.72rem; cursor: pointer;">Cancelar</button>
                </div>
            `;
            bulkBar.querySelector("#poi-bulk-confirm-yes")?.addEventListener("click", () => {
                this.deleteMultiplePois(targetIds);
            });
            bulkBar.querySelector("#poi-bulk-confirm-no")?.addEventListener("click", () => {
                this.confirmBulkDelete = false;
                this.renderPoisListDrawer();
            });
        } else if (this.isSelectMode) {
            const allSelected = this.selectedPoiIds.size === this.pois.length;
            const selCount = this.selectedPoiIds.size;
            const selPois = this.pois.filter(p => this.selectedPoiIds.has(p.id));
            const favAllSel = selPois.length > 0 && selPois.every(p => p.fav);
            const osmSelCount = this.pois.filter(p => this.selectedPoiIds.has(p.id) && this.parseOsmUid(p.osmId)).length;

            bulkBar.innerHTML = `
                <div style="display: flex; align-items: center; gap: 6px;">
                    <button type="button" id="poi-bulk-select-all" style="background: rgba(0, 229, 255, 0.14); border: 1px solid rgba(0, 229, 255, 0.45); color: #00e5ff; border-radius: 6px; padding: 4px 7px; font-size: 0.71rem; font-weight: bold; cursor: pointer;">
                        ${allSelected ? "Ninguno" : "Todos"}
                    </button>
                    <span style="font-size: 0.72rem; color: #aaa;">${selCount} sel.</span>
                </div>
                <div style="display: flex; align-items: center; gap: 5px;">
                    ${osmSelCount > 0 ? `<button type="button" id="poi-bulk-osm-selected" ${this._osmBusy ? "disabled" : ""} style="background: rgba(255, 171, 64, 0.14); border: 1px solid rgba(255, 171, 64, 0.5); color: #ffab40; border-radius: 6px; padding: 4px 8px; font-size: 0.71rem; font-weight: bold; cursor: pointer;">${this.ICO("global-research", 11)} OSM (${osmSelCount})</button>` : ""}
                    <button type="button" id="poi-bulk-fav-selected" ${selCount === 0 ? "disabled" : ""} style="background: rgba(255, 193, 7, ${selCount > 0 ? "0.16" : "0.04"}); border: 1px solid ${selCount > 0 ? "#ffc107" : "rgba(255,255,255,0.1)"}; color: ${selCount > 0 ? "#ffc107" : "#666"}; border-radius: 6px; padding: 4px 8px; font-size: 0.71rem; font-weight: bold; cursor: ${selCount > 0 ? "pointer" : "default"};">${favAllSel ? "Quitar " : ""}${this.STAR_SVG(selCount > 0, 11)}${favAllSel ? "" : " Favoritos"} (${selCount})</button>
                    <button type="button" id="poi-bulk-delete-selected" ${selCount === 0 ? "disabled" : ""} style="background: ${selCount > 0 ? "rgba(255, 59, 48, 0.18)" : "rgba(255,255,255,0.04)"}; border: 1px solid ${selCount > 0 ? "#ff3b30" : "rgba(255,255,255,0.1)"}; color: ${selCount > 0 ? "#ff3b30" : "#666"}; border-radius: 6px; padding: 4px 8px; font-size: 0.71rem; font-weight: bold; cursor: ${selCount > 0 ? "pointer" : "default"};">
                        Borrar (${selCount})
                    </button>
                    <button type="button" id="poi-bulk-cancel-select" style="background: transparent; border: 1px solid rgba(255,255,255,0.18); color: #ccc; border-radius: 6px; padding: 4px 7px; font-size: 0.71rem; cursor: pointer;">
                        Salir
                    </button>
                </div>
            `;

            bulkBar.querySelector("#poi-bulk-select-all")?.addEventListener("click", () => {
                if (allSelected) {
                    this.selectedPoiIds.clear();
                } else {
                    this.pois.forEach(p => this.selectedPoiIds.add(p.id));
                }
                this.renderPoisListDrawer();
            });
            bulkBar.querySelector("#poi-bulk-osm-selected")?.addEventListener("click", () => {
                const ids = this.pois.filter(p => this.selectedPoiIds.has(p.id) && this.parseOsmUid(p.osmId)).map(p => p.id);
                this.enrichMultiplePoisFromOsm(ids);
            });
            bulkBar.querySelector("#poi-bulk-fav-selected")?.addEventListener("click", () => {
                if (this.selectedPoiIds.size === 0) return;
                const on = !favAllSel;
                this.setFavorite([...this.selectedPoiIds], on);
                window.RoutePlanner?.showToast?.(on ? `${this.selectedPoiIds.size} POI${this.selectedPoiIds.size === 1 ? "" : "s"} añadidos a favoritos` : "Quitados de favoritos");
            });
            bulkBar.querySelector("#poi-bulk-delete-selected")?.addEventListener("click", () => {
                if (this.selectedPoiIds.size === 0) return;
                this.confirmBulkDelete = true;
                this.renderPoisListDrawer();
            });
            bulkBar.querySelector("#poi-bulk-cancel-select")?.addEventListener("click", () => {
                this.isSelectMode = false;
                this.selectedPoiIds.clear();
                this.confirmBulkDelete = false;
                this.renderPoisListDrawer();
            });
        } else {
            const osmPending = this.pois.filter(p => this.parseOsmUid(p.osmId) && !this.hasOsmData(p)).length;
            bulkBar.innerHTML = `
                <span style="font-size: 0.72rem; color: #999;">Gestión en lote</span>
                <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
                    ${osmPending > 0 ? `<button type="button" id="poi-bulk-osm-all" ${this._osmBusy ? "disabled" : ""} style="background: rgba(255, 171, 64, 0.14); border: 1px solid rgba(255, 171, 64, 0.5); color: #ffab40; border-radius: 6px; padding: 4px 8px; font-size: 0.71rem; font-weight: bold; cursor: pointer;">${this.ICO("global-research", 11)} Enriquecer OSM (${osmPending})</button>` : ""}
                    <button type="button" id="poi-bulk-enter-select" style="background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.16); color: #ddd; border-radius: 6px; padding: 4px 8px; font-size: 0.71rem; font-weight: bold; cursor: pointer;">
                        Seleccionar
                    </button>
                    <button type="button" id="poi-bulk-clear-all" style="background: rgba(255, 59, 48, 0.14); border: 1px solid rgba(255, 59, 48, 0.45); color: #ff3b30; border-radius: 6px; padding: 4px 8px; font-size: 0.71rem; font-weight: bold; cursor: pointer;">
                        Vaciar todos
                    </button>
                </div>
            `;

            bulkBar.querySelector("#poi-bulk-osm-all")?.addEventListener("click", () => {
                this.enrichMultiplePoisFromOsm(this.pois.filter(p => this.parseOsmUid(p.osmId) && !this.hasOsmData(p)).map(p => p.id));
            });
            bulkBar.querySelector("#poi-bulk-enter-select")?.addEventListener("click", () => {
                this.isSelectMode = true;
                this.selectedPoiIds.clear();
                this.confirmBulkDelete = false;
                this.renderPoisListDrawer();
            });
            bulkBar.querySelector("#poi-bulk-clear-all")?.addEventListener("click", () => {
                this.confirmBulkDelete = true;
                this.renderPoisListDrawer();
            });
        }

        container.appendChild(bulkBar);

        this.pois.forEach(poi => {
            const visual = this.getPoiVisualMeta(poi);
            const inRoute = Boolean(poi.asRoutePoint);
            // Km sobre el trazado y desvío lateral (solo con ruta calculada y POI a <= 500 m)
            const proj = this.getPoiRouteInfo(poi);
            let routeInfoHtml = "";
            if (proj) {
                const km = (proj.distAlongM / 1000).toFixed(1).replace(".", ",");
                const onRoute = inRoute || proj.lateralDistM <= 15;
                const txt = onRoute ? `Km ${km} · en ruta` : `Km ${km} · a ${Math.round(proj.lateralDistM)} m del trazado`;
                routeInfoHtml = `<div style="font-size: 0.7rem; font-weight: bold; color: ${onRoute ? "#00e5ff" : "#ffab40"}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${txt}</div>`;
            }
            const row = document.createElement("div");
            row.style.cssText = `
                display: flex; align-items: center; justify-content: space-between;
                background: ${inRoute ? "rgba(0, 229, 255, 0.06)" : "rgba(255,255,255,0.04)"};
                border: 1px solid ${inRoute ? "rgba(0, 229, 255, 0.35)" : "rgba(255,255,255,0.08)"};
                border-left: 3px solid ${visual.color};
                border-radius: 10px; padding: 8px 10px; gap: 8px; flex-shrink: 0;
            `;

            row.innerHTML = `
                ${this.renderIconPreviewHTML(visual.icon, 22)}
                <div style="flex: 1; min-width: 0; cursor: pointer;" class="poi-row-info">
                    <div style="display: flex; align-items: center; gap: 5px;">
                        <span style="font-size: 0.84rem; font-weight: bold; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${poi.name}</span>
                        ${inRoute ? `<span style="font-size: 0.62rem; font-weight: bold; background: #00e5ff; color: #121214; padding: 1px 5px; border-radius: 999px; flex-shrink: 0;">RUTA</span>` : ""}
                        ${this.parseOsmUid(poi.osmId) ? (this.hasOsmData(poi)
                            ? `<span title="Datos de OpenStreetMap añadidos" style="font-size: 0.62rem; font-weight: bold; background: rgba(0, 230, 118, 0.16); color: #00e676; border: 1px solid #00e676; padding: 0 5px; border-radius: 999px; flex-shrink: 0;">OSM ✓</span>`
                            : `<span title="Pendiente de enriquecer con OpenStreetMap" style="font-size: 0.62rem; font-weight: bold; background: rgba(255, 171, 64, 0.16); color: #ffab40; border: 1px solid #ffab40; padding: 0 5px; border-radius: 999px; flex-shrink: 0;">OSM</span>`) : ""}
                    </div>
                    <div style="font-size: 0.72rem; color: #aaa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${visual.label}${this.getUserNote(poi) ? " · " + this.getUserNote(poi) : ""}</div>
                    ${routeInfoHtml}
                </div>
                <div class="poi-row-actions" style="display: flex; align-items: center; gap: 3px; flex-shrink: 0;">
                    <button type="button" class="poi-btn-fav" title="${poi.fav ? "Quitar de favoritos" : "Marcar como favorito (se guarda aunque lo borres)"}" style="background: transparent; border: none; cursor: pointer; padding: 4px; display: flex;">${this.STAR_SVG(Boolean(poi.fav), 16)}</button>
                    <button type="button" class="poi-btn-route" title="${inRoute ? "Quitar punto del trazado" : "Integrar como punto de paso en la ruta"}" style="background: ${inRoute ? "rgba(0, 229, 255, 0.18)" : "transparent"}; border: 1px solid ${inRoute ? "rgba(0, 229, 255, 0.5)" : "transparent"}; border-radius: 6px; cursor: pointer; padding: 4px; display: flex; align-items: center; justify-content: center;">
                        <img src="ui-icons/fi-rr-route.svg" width="14" height="14" style="filter: ${inRoute ? "brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg)" : "brightness(0) saturate(100%) invert(65%)"};">
                    </button>
                    <button type="button" class="poi-btn-goto" title="Centrar en mapa" style="background: transparent; border: none; cursor: pointer; padding: 4px;">
                        <img src="ui-icons/fi-rr-location-crosshairs.svg" width="15" height="15" style="filter: brightness(0) saturate(100%) invert(77%);">
                    </button>
                    <button type="button" class="poi-btn-edit" title="Editar POI" style="background: transparent; border: none; cursor: pointer; padding: 4px;">
                        <img src="ui-icons/fi-rr-pencil.svg" width="15" height="15" style="filter: brightness(0) saturate(100%) invert(77%);">
                    </button>
                    <button type="button" class="poi-btn-del" title="Eliminar POI" style="background: transparent; border: none; cursor: pointer; padding: 4px;">
                        <img src="ui-icons/fi-rr-trash.svg" width="15" height="15" style="filter: brightness(0) saturate(100%) invert(43%) sepia(93%) saturate(1352%) hue-rotate(334deg);">
                    </button>
                </div>
            `;

            const toggleSelected = () => {
                if (this.selectedPoiIds.has(poi.id)) this.selectedPoiIds.delete(poi.id);
                else this.selectedPoiIds.add(poi.id);
                this.renderPoisListDrawer();
            };
            if (this.isSelectMode) {
                // Modo selección: casilla a la izquierda, sin botones de acción; pulsar la fila marca/desmarca.
                const cb = document.createElement("input");
                cb.type = "checkbox";
                cb.checked = this.selectedPoiIds.has(poi.id);
                cb.style.cssText = "width: 18px; height: 18px; accent-color: #00e5ff; flex-shrink: 0; cursor: pointer;";
                cb.addEventListener("click", (e) => { e.stopPropagation(); toggleSelected(); });
                row.insertBefore(cb, row.firstChild);
                const actions = row.querySelector(".poi-row-actions");
                if (actions) actions.style.display = "none";
                if (this.selectedPoiIds.has(poi.id)) row.style.borderColor = "rgba(0, 229, 255, 0.7)";
                row.style.cursor = "pointer";
                row.addEventListener("click", toggleSelected);
            }
            row.querySelector(".poi-row-info")?.addEventListener("click", (e) => {
                if (this.isSelectMode) return; // lo gestiona el click de la fila
                this.openEditModal(poi.id);
            });
            row.querySelector(".poi-btn-edit")?.addEventListener("click", () => this.openEditModal(poi.id));
            row.querySelector(".poi-btn-fav")?.addEventListener("click", (e) => {
                e.stopPropagation();
                this.setFavorite(poi.id, !poi.fav);
                window.RoutePlanner?.showToast?.(poi.fav ? `"${poi.name}" añadido a favoritos` : `"${poi.name}" quitado de favoritos`);
            });
            row.querySelector(".poi-btn-route")?.addEventListener("click", (e) => {
                e.stopPropagation();
                const nextState = !poi.asRoutePoint;
                this.updatePoi(poi.id, { asRoutePoint: nextState });
                window.RoutePlanner?.showToast?.(
                    nextState
                        ? `"${poi.name}" integrado en el trazado`
                        : `"${poi.name}" retirado del trazado`
                );
            });
            row.querySelector(".poi-btn-goto")?.addEventListener("click", () => {
                window.map?.flyTo({ center: poi.coords, zoom: 16 });
            });
            row.querySelector(".poi-btn-del")?.addEventListener("click", () => this.deletePoi(poi.id));

            container.appendChild(row);
        });
        container.scrollTop = prevScroll;
    },

    // ==========================================
    // 6. INTEGRACIÓN CON EXPORTADOR GPX / KML
    // ==========================================
    // POIs en el formato neutro que consume RouteExporter: { name, description, lat, lon, type, icon, ele? }.
    // El exportador decide si se incluyen (interruptor "POIs" del modal) y cómo se escriben en GPX / KML / KMZ.
    getExportablePois() {
        return this.pois
            .filter(poi => Array.isArray(poi.coords) && poi.coords.length >= 2)
            .map(poi => {
                const visual = this.getPoiVisualMeta(poi);
                return {
                    name: poi.name,
                    description: poi.description || "",
                    lat: poi.coords[1],
                    lon: poi.coords[0],
                    type: visual.label,
                    icon: visual.icon,
                    ele: Number.isFinite(poi.ele) ? poi.ele : undefined
                };
            });
    },

    // Registra los POIs como proveedor de waypoints del exportador (sin sobrescribir sus métodos).
    registerExportProvider() {
        const register = () => {
            const exp = window.RouteExporter;
            if (!exp || typeof exp.registerWaypointProvider !== "function") return false;
            exp.registerWaypointProvider(() => this.getExportablePois(), {
                id: "poi-manager",
                iconUrl: (path) => this.resolvePublicIconUrl(path)
            });
            return true;
        };
        if (register()) return;
        // exporter.js puede cargarse después: se reintenta al terminar de cargar la página
        window.addEventListener("load", () => { if (!register()) setTimeout(register, 500); }, { once: true });
    }
};


window.PoiManager = PoiManager;
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => PoiManager.init());
} else {
    PoiManager.init();
}
