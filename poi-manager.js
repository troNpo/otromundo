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
//   6. Intercepta ('hookExporter') RouteExporter.buildGpx y buildKmlHierarchical para inyectar
//      los POIs como <wpt> en GPX y como carpeta <Folder> con estilos de icono en KML.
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
// Almacenamiento local (localStorage):
//   - otromundo_custom_pois ........ array JSON de objetos POI { id, name, category, customIcon,
//                                    customColor, customLabel, description, asRoutePoint,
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
    alwaysShowLabels: false,
    storageKey: "otromundo_custom_pois",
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
        this.hookExporter();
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

    // Activa el arrastre únicamente para el POI indicado (cerrando el modal para ver bien el mapa)
    startMovingPoi(poiId) {
        const poi = this.pois.find(p => p.id === poiId);
        if (!poi) return;

        this.movingPoiId = poiId;
        this.syncMarkersDraggableState();
        window.RoutePlanner?.showToast?.(`Moviendo "${poi.name}": arrastra el pin y suelta`);
    },

    // Desactiva el modo de reposicionamiento y devuelve todos los pines a estado fijo
    stopMovingPoi() {
        if (!this.movingPoiId) return;
        this.movingPoiId = null;
        this.syncMarkersDraggableState();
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
            if (window.localStorage) {
                localStorage.setItem(this.storageKey, JSON.stringify(this.pois));
                localStorage.setItem(this.labelsPrefKey, String(this.alwaysShowLabels));
            }
        } catch (e) {}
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
        const waitForPlanner = setInterval(() => {
            const planner = window.RoutePlanner;
            if (!planner || typeof planner.renderMarkers !== "function" || planner._poiRouteSyncHooked) return;
            planner._poiRouteSyncHooked = true;
            clearInterval(waitForPlanner);

            // clearAllPoints() vacía los puntos pero no repinta los marcadores, y la limpieza de 'asRoutePoint' solo ocurre
            // al repintar: los POIs seguían marcados como punto de ruta (insignia RUTA y marcador). Se reconcilia al terminar.
            if (typeof planner.clearAllPoints === "function" && !planner._poiClearHooked) {
                planner._poiClearHooked = true;
                const origClearAll = planner.clearAllPoints.bind(planner);
                planner.clearAllPoints = (...args) => {
                    const res = origClearAll(...args);
                    let changed = false;
                    this.pois.forEach(poi => {
                        if (poi.asRoutePoint) { poi.asRoutePoint = false; changed = true; }
                    });
                    this.renderAllMarkers();
                    if (changed) this.saveToStorage();
                    this.refreshDrawerListIfActive();
                    return res;
                };
            }

            const origRenderMarkers = planner.renderMarkers.bind(planner);
            planner.renderMarkers = (...args) => {
                const res = origRenderMarkers(...args);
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
                return res;
            };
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
                    this.stopMovingPoi();
                    window.RoutePlanner?.showToast?.(`Posición de "${poi.name}" fijada`);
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
                this.saveToStorage();
                this.stopMovingPoi();
                if (poi.asRoutePoint) {
                    this.syncPoiWithRoute(poi, true);
                }
                this.refreshDrawerListIfActive();
                this.scheduleLabelVisibilityUpdate();
                window.RoutePlanner?.showToast?.(`"${poi.name}" movido`);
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

        this.pois.push(poi);
        this.saveToStorage();
        this.renderAllMarkers();
        this.refreshDrawerListIfActive();
        if (poi.asRoutePoint) {
            this.syncPoiWithRoute(poi, true);
        }
        return poi;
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
        this.pois = this.pois.filter(p => p.id !== id);
        if (this.hoveredPoiId === id) this.hoveredPoiId = null;
        if (this.movingPoiId === id) this.movingPoiId = null;
        this.saveToStorage();
        this.renderAllMarkers();
        this.refreshDrawerListIfActive();
        window.RoutePlanner?.showToast?.("Punto de interés eliminado");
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
        this.pois = this.pois.filter(p => !idSet.has(p.id));

        if (this.hoveredPoiId && idSet.has(this.hoveredPoiId)) this.hoveredPoiId = null;
        if (this.movingPoiId && idSet.has(this.movingPoiId)) this.movingPoiId = null;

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
                            <span>📁 ${folder.label}</span>
                            <span style="font-size: 0.68rem; color: #888;">${filteredIcons.length}</span>
                        </div>
                        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px;">
                            ${gridItems}
                        </div>
                    </div>
                `;
            }).join("") || `<div style="text-align: center; color: #888; font-size: 0.78rem; padding: 16px;">No se encontraron iconos con ese nombre</div>`;
        };

        const modalHTML = `
        <div id="otromundo-poi-edit-modal" style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.75); backdrop-filter: blur(4px); z-index: 35000; display: flex; align-items: center; justify-content: center; padding: 14px; pointer-events: auto;">
            <div style="background: #121214; border: 1.5px solid #00e5ff; border-radius: 18px; width: 100%; max-width: 410px; max-height: 90vh; overflow: hidden; box-shadow: 0 12px 36px rgba(0,0,0,0.85); color: #fff; font-family: sans-serif; display: flex; flex-direction: column;">
                
                <div style="padding: 12px 16px; border-bottom: 1px solid rgba(255,255,255,0.1); display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;">
                    <div style="display: flex; align-items: center; gap: 10px; font-weight: bold; color: #00e5ff; font-size: 0.95rem;">
                        <div id="poi-modal-preview-wrap">${this.renderIconPreviewHTML(selectedIcon, 24)}</div>
                        <div>
                            <div>Editar Punto de Interés</div>
                            <div id="poi-modal-preview-sub" style="font-size: 0.7rem; color: #aaa; font-weight: normal;">${selectedLabel}</div>
                        </div>
                    </div>
                    <button id="btn-close-poi-modal" style="background: transparent; border: none; color: #aaa; font-size: 1.15rem; cursor: pointer;">✕</button>
                </div>

                <div style="padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; overflow-y: auto;">
                    
                    <div style="display: flex; flex-direction: column; gap: 4px;">
                        <label style="font-size: 0.75rem; color: #aaa;">Nombre del punto:</label>
                        <input type="text" id="poi-edit-name" value="${poi.name.replace(/"/g, '&quot;')}" style="background: #09090b; border: 1px solid rgba(255,255,255,0.18); border-radius: 9px; color: #fff; padding: 8px 10px; font-size: 0.86rem; outline: none;">
                    </div>

                    <!-- Pestañas Lugares (pois_otromundo) / Dirección y Giros (turn-icons) -->
                    <div style="display: flex; flex-direction: column; gap: 8px;">
                        <div style="display: flex; gap: 6px; background: rgba(255,255,255,0.04); padding: 4px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.08);">
                            <button type="button" id="poi-cat-tab-pois" style="flex: 1; padding: 6px 8px; border-radius: 6px; border: none; font-size: 0.76rem; font-weight: bold; cursor: pointer; background: ${activeCatalogTab === 'pois' ? '#00e5ff' : 'transparent'}; color: ${activeCatalogTab === 'pois' ? '#121212' : '#aaa'};">
                                Lugares (${totalPlaceIcons})
                            </button>
                            <button type="button" id="poi-cat-tab-turn" style="flex: 1; padding: 6px 8px; border-radius: 6px; border: none; font-size: 0.76rem; font-weight: bold; cursor: pointer; background: ${activeCatalogTab === 'turn' ? '#00e5ff' : 'transparent'}; color: ${activeCatalogTab === 'turn' ? '#121212' : '#aaa'};">
                                Dirección / Giros (${totalTurnIcons})
                            </button>
                        </div>

                        <input type="text" id="poi-catalog-search" placeholder="🔍 Buscar icono (ej. fuente, glorieta, girar izquierda...)" style="background: #09090b; border: 1px solid rgba(0,229,255,0.35); border-radius: 8px; color: #fff; padding: 7px 10px; font-size: 0.78rem; outline: none;">
                        <div id="poi-catalog-scroll-area" style="max-height: 210px; overflow-y: auto; padding-right: 4px; border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 8px; background: rgba(0,0,0,0.25);">
                            ${buildCatalogHTML()}
                        </div>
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
                        <label style="font-size: 0.75rem; color: #aaa;">Notas o descripción (opcional):</label>
                        <textarea id="poi-edit-desc" rows="2" placeholder="Ej. Fuente con agua todo el año, desvío a la izquierda..." style="background: #09090b; border: 1px solid rgba(255,255,255,0.18); border-radius: 9px; color: #fff; padding: 7px 10px; font-size: 0.8rem; outline: none; resize: none; font-family: sans-serif;">${poi.description || ""}</textarea>
                    </div>

                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 0.7rem; color: #999; background: rgba(255,255,255,0.03); padding: 7px 9px; border-radius: 8px;">
                        <span>📍 ${poi.coords[1].toFixed(5)}, ${poi.coords[0].toFixed(5)}</span>
                        <button id="btn-move-poi-on-map" type="button" style="background: rgba(0, 229, 255, 0.14); border: 1px solid rgba(0, 229, 255, 0.5); color: #00e5ff; border-radius: 7px; padding: 5px 10px; font-size: 0.74rem; font-weight: bold; cursor: pointer; white-space: nowrap;">
                            ✥ Mover en el mapa
                        </button>
                    </div>

                </div>

                <div style="padding: 12px 16px; border-top: 1px solid rgba(255,255,255,0.1); display: flex; gap: 8px; flex-shrink: 0; background: #121214;">
                    <button id="btn-delete-poi" type="button" style="background: rgba(255, 59, 48, 0.14); border: 1px solid #ff3b30; color: #ff3b30; border-radius: 10px; padding: 9px 12px; font-weight: bold; font-size: 0.82rem; cursor: pointer;">
                        Eliminar
                    </button>
                    <button id="btn-save-poi" type="button" style="flex: 1; background: #00e5ff; border: none; color: #121212; border-radius: 10px; padding: 9px 14px; font-weight: bold; font-size: 0.85rem; cursor: pointer;">
                        Guardar Cambios
                    </button>
                </div>

            </div>
        </div>`;

        document.body.insertAdjacentHTML("beforeend", modalHTML);

        const modal = document.getElementById("otromundo-poi-edit-modal");
        const closeModal = () => modal?.remove();
        const previewWrap = document.getElementById("poi-modal-preview-wrap");
        const previewSub = document.getElementById("poi-modal-preview-sub");
        const searchInput = document.getElementById("poi-catalog-search");
        const scrollArea = document.getElementById("poi-catalog-scroll-area");
        const tabPoisBtn = document.getElementById("poi-cat-tab-pois");
        const tabTurnBtn = document.getElementById("poi-cat-tab-turn");
        const routePointRow = document.getElementById("poi-route-point-row");
        const routePointCheckbox = document.getElementById("poi-edit-as-route");

        routePointRow?.addEventListener("click", () => {
            asRoutePoint = !asRoutePoint;
            if (routePointCheckbox) routePointCheckbox.checked = asRoutePoint;
        });

        const updateSelectionUI = () => {
            if (previewWrap) previewWrap.innerHTML = this.renderIconPreviewHTML(selectedIcon, 24);
            if (previewSub) previewSub.innerText = selectedLabel;

            modal.querySelectorAll(".poi-catalog-icon-btn").forEach(b => {
                const active = selectedIcon === b.dataset.icon;
                b.style.background = active ? "rgba(0, 229, 255, 0.18)" : "rgba(255, 255, 255, 0.03)";
                b.style.borderColor = active ? "#00e5ff" : "rgba(255, 255, 255, 0.08)";
            });
        };

        const bindCatalogEvents = () => {
            modal.querySelectorAll(".poi-catalog-icon-btn").forEach(btn => {
                btn.addEventListener("click", () => {
                    selectedCategory = "custom";
                    selectedIcon = btn.dataset.icon;
                    selectedColor = btn.dataset.color;
                    selectedLabel = btn.dataset.label;
                    updateSelectionUI();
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

        document.getElementById("btn-close-poi-modal")?.addEventListener("click", closeModal);
        modal.addEventListener("click", (e) => {
            if (e.target === modal) closeModal();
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

        document.getElementById("btn-delete-poi")?.addEventListener("click", () => {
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

    renderPoisListDrawer() {
        const container = document.getElementById("planner-points-items-container");
        const countEl = document.getElementById("planner-pois-count");
        if (!container) return;

        this.optimizePointsDrawerLayout();
        if (countEl) countEl.innerText = `(${this.pois.length})`;
        const prevScroll = container.scrollTop; // se conserva al repintar (marcar casillas, guardar POIs...)
        container.innerHTML = "";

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
                <input type="text" id="poi-quick-nominatim-input" placeholder="🔍 Buscar lugar en Nominatim para crear POI..." style="
                    width: 100%; box-sizing: border-box; background: #09090b; border: 1px solid rgba(255,255,255,0.16);
                    border-radius: 7px; color: #fff; padding: 6px 8px; font-size: 0.75rem; outline: none;
                ">
                <div id="poi-quick-nominatim-results" style="
                    display: none; flex-direction: column; max-height: 150px; overflow-y: auto;
                    background: #0d0d10; border: 1px solid rgba(0,229,255,0.35); border-radius: 8px;
                "></div>
            </div>
        `;
        container.appendChild(quickCreateCard);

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
            border-radius: 9px; padding: 6px 9px; flex-shrink: 0;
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

            bulkBar.innerHTML = `
                <div style="display: flex; align-items: center; gap: 6px;">
                    <button type="button" id="poi-bulk-select-all" style="background: rgba(0, 229, 255, 0.14); border: 1px solid rgba(0, 229, 255, 0.45); color: #00e5ff; border-radius: 6px; padding: 4px 7px; font-size: 0.71rem; font-weight: bold; cursor: pointer;">
                        ${allSelected ? "Ninguno" : "Todos"}
                    </button>
                    <span style="font-size: 0.72rem; color: #aaa;">${selCount} sel.</span>
                </div>
                <div style="display: flex; align-items: center; gap: 5px;">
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
            bulkBar.innerHTML = `
                <span style="font-size: 0.72rem; color: #999;">Gestión en lote</span>
                <div style="display: flex; align-items: center; gap: 5px;">
                    <button type="button" id="poi-bulk-enter-select" style="background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.16); color: #ddd; border-radius: 6px; padding: 4px 8px; font-size: 0.71rem; font-weight: bold; cursor: pointer;">
                        Seleccionar
                    </button>
                    <button type="button" id="poi-bulk-clear-all" style="background: rgba(255, 59, 48, 0.14); border: 1px solid rgba(255, 59, 48, 0.45); color: #ff3b30; border-radius: 6px; padding: 4px 8px; font-size: 0.71rem; font-weight: bold; cursor: pointer;">
                        Vaciar todos
                    </button>
                </div>
            `;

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
                    </div>
                    <div style="font-size: 0.72rem; color: #aaa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${visual.label}${poi.description ? " · " + poi.description : ""}</div>
                </div>
                <div class="poi-row-actions" style="display: flex; align-items: center; gap: 3px; flex-shrink: 0;">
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
    hookExporter() {
        let attempts = 0;
        const waitForExporter = setInterval(() => {
            attempts++;
            const exp = window.RouteExporter || (typeof RouteExporter !== "undefined" ? RouteExporter : null);

            if (!exp || typeof exp.buildGpx !== "function" || typeof exp.buildKmlHierarchical !== "function") {
                if (attempts > 40) clearInterval(waitForExporter);
                return;
            }

            if (exp._poisHooked) {
                clearInterval(waitForExporter);
                return;
            }

            exp._poisHooked = true;
            clearInterval(waitForExporter);

            // CDATA seguro (escapa ']]>'): usa el del exportador si existe
            const cd = (v) => typeof exp.cdata === "function"
                ? exp.cdata(v)
                : `<![CDATA[${String(v ?? "").replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;

            const origBuildGpx = exp.buildGpx.bind(exp);
            exp.buildGpx = (filename, planner) => {
                let gpx = origBuildGpx(filename, planner);
                // Si en el modal de exportación se desactivaron los POIs, no se añaden
                if (this.pois.length === 0 || (typeof exp.includePois === "function" && !exp.includePois())) return gpx;

                const poiWaypoints = this.pois.map(poi => {
                    const visual = this.getPoiVisualMeta(poi);
                    const descTag = poi.description ? `\n    <desc>${cd(poi.description)}</desc>` : "";
                    return `  <wpt lat="${poi.coords[1]}" lon="${poi.coords[0]}">\n    <name>${cd(poi.name)}</name>${descTag}\n    <type>${cd(visual.label)}</type>\n  </wpt>`;
                }).join("\n");

                // GPX 1.1 exige el orden metadata > wpt* > rte* > trk*: los POIs se insertan ANTES de la primera <rte> o <trk>
                // (si no hay ninguna, justo antes de </gpx>)
                const rteIdx = gpx.indexOf("  <rte>");
                const trkIdx = gpx.indexOf("  <trk>");
                const firstBodyTag = [rteIdx, trkIdx].filter(i => i !== -1).sort((a, b) => a - b)[0];
                const insertAt = firstBodyTag !== undefined ? firstBodyTag : gpx.lastIndexOf("</gpx>");
                return gpx.slice(0, insertAt) + poiWaypoints + "\n" + gpx.slice(insertAt);
            };

                       const origBuildKml = exp.buildKmlHierarchical.bind(exp);
            exp.buildKmlHierarchical = (filename, planner, isKmz = false) => {
                let kml = origBuildKml(filename, planner, isKmz);
                if (this.pois.length === 0 || (typeof exp.includePois === "function" && !exp.includePois())) return kml;

                const uniqueIcons = [...new Set(this.pois.map(p => this.getPoiVisualMeta(p).icon))];
                const styleIdMap = {};

                const poiStyles = uniqueIcons.map((iconPath, idx) => {
                    const styleId = `poi_icon_style_${idx}`;
                    styleIdMap[iconPath] = styleId;
                    const iconUrl = isKmz
                        ? `files/${iconPath}`
                        : this.resolvePublicIconUrl(iconPath);
                    return [
                        `  <Style id="${styleId}">`,
                        `    <IconStyle>`,
                        `      <scale>1.1</scale>`,
                        `      <Icon>`,
                        `        <href>${iconUrl}</href>`,
                        `      </Icon>`,
                        `      <hotSpot x="0.5" y="0" xunits="fraction" yunits="fraction"/>`,
                        `    </IconStyle>`,
                        `  </Style>`
                    ].join("\n");
                }).join("\n");

                // Nombre de carpeta elegido en el modal de exportación (si el exportador lo ofrece)
                const folderName = typeof exp.name === "function" ? exp.name("folderPois") : "Puntos de Interés (POIs)";
                let poiFolder = `  <Folder>\n    <name>${cd(folderName)}</name>\n`;
                this.pois.forEach(poi => {
                    const visual = this.getPoiVisualMeta(poi);
                    const styleId = styleIdMap[visual.icon];
                    poiFolder += `    <Placemark>\n`;
                    poiFolder += `      <name>${cd(poi.name)}</name>\n`;
                    poiFolder += `      <styleUrl>#${styleId}</styleUrl>\n`;
                    if (poi.description) {
                        poiFolder += `      <description>${cd(poi.description)}</description>\n`;
                    }
                    poiFolder += `      <Point>\n        <coordinates>${poi.coords[0]},${poi.coords[1]},0</coordinates>\n      </Point>\n`;
                    poiFolder += `    </Placemark>\n`;
                });
                poiFolder += `  </Folder>\n`;

                // Función de reemplazo: un nombre con '$&' o "$'" no debe interpretarse como patrón de replace()
                return kml.replace("</Document>", () => `${poiStyles}\n${poiFolder}</Document>`);
            };
        }, 200);
    }
};


window.PoiManager = PoiManager;
if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => PoiManager.init());
} else {
    PoiManager.init();
}
