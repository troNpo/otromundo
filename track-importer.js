// ==========================================
// TRACK-IMPORTER.JS - Importador Dual: Adaptar con BRouter o Cargar Track Original Editable
// Incluye capa de referencia semitransparente violeta (#b55cff) bajo el track importado
// y marcadores nativos de MapLibre GL con popup al estilo geocoder.js para waypoints (<wpt> / KML <Point>)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este módulo gestiona la importación de archivos externos .gpx y .kml desde el panel
// lateral de opciones ('#import-gpx-input'), ofreciendo dos flujos de trabajo:
//   1. Track Original Editable ('original-track', opción por defecto):
//        - Conserva intacta la geometría original del track, dividiéndolo en hasta 8 nodos
//          de control editables en el mapa.
//        - Intercepta 'RoutePlanner.calcularRutaBRouter' (hookPlannerForOriginalSegments) para
//          que los tramos no modificados mantengan sus coordenadas exactas; si el usuario
//          mueve un nodo más de 25 metros, ese tramo pasa automáticamente a calcularse con BRouter.
//   2. Adaptación con BRouter (perfiles trekking, MTB, carretera, etc.):
//        - Simplifica la traza original a ~10 puntos clave mediante el algoritmo
//          Ramer-Douglas-Peucker (simplifyTrack / rdp) y delega el enrutado a BRouter.
//   2b. Tramos unidos con "Unir tramos" (app-planner.js, 'Tramos unidos y fijados'): este hook los respeta igual
//        que el cálculo normal (realignLockedSegments + isSegmentLocked), también al mezclarlos con tramos originales.
//   3. En ambos modos: el nombre de la ruta (<name> del archivo o, si falta, el nombre del archivo) se pasa a
//        planner.setAutoRouteName() para que la exportación lo use por defecto.
//   3b. Archivos con SOLO waypoints (sin track ni ruta): se pintan como pines ámbar sin tocar la ruta que hubiera en
//        pantalla ni la capa violeta (loadWaypointsOnly). Los waypoints temporales se pueden pasar a POIs de uno en uno
//        (botón '+ POI' de la píldora) o en bloque (banner de la pestaña POIs -> promoteAllWaypointsToPois).
//   4. En ambos modos (continuación):
//        - Dibuja una línea de referencia violeta semitransparente ('otromundo-imported-track-ref-layer')
//          debajo de la ruta para comparar cualquier modificación con el track original.
//        - Extrae los waypoints (<wpt> en GPX o <Point> en KML) y los pinta como pines ámbar (#ffab00)
//          con píldoras flotantes que se muestran/ocultan automáticamente según la distancia al
//          centro del mapa (checkPopupVisibilityByCenter).
//
// Dependencias externas:
//   - window.map / maplibregl: instancia global de MapLibre GL y librería MapLibre.
//   - window.RoutePlanner: planificador principal (usa clearAllPoints, calcularRutaBRouter,
//     syncSegmentsArray, renderMarkers, renderActiveDrawerTab, activateRouteVariant,
//     updateAltButtonVisibility, updateDefaultProfileStatus, formatBRouterTime, haversine, showToast).
//   - HTML (index.html): '#import-gpx-input', '#import-profile-select',
//     '#side-panel-planner-options', 'input[name="brouter-profile"]'.
//   - Iconos: 'ui-icons/fi-rr-trash.svg'.
//
// Puntos críticos / detalles técnicos:
//   - Tolerancia de anclaje en 'original-track': 25 metros entre los extremos del segmento y
//     los nodos de control ('startMoved' / 'endMoved'). Si se supera, el segmento deja de ser
//     'original-track' y se recalcula con el perfil activo.
//   - Filtrado de waypoints en KML (parseKML): ignora <Point> situados dentro de carpetas de
//     traza/ruta/segmento o cuyos nombres coincidan con los nodos generados al exportar desde
//     OtroMundo ("Inicio", "Fin", "Paso", "Punto N") para evitar duplicar vértices de ruta como POIs.
//   - Persistencia tras cambio de estilo y limpieza: hookPlannerClearAndStyleEvents() escucha los eventos
//     'map:style-loaded' y 'route:cleared' de RoutePlanner para redibujar la línea violeta y los waypoints al cambiar
//     el mapa base y borrarlos al limpiar la ruta (ya no envuelve clearAllPoints ni removePoint).
//   - Indicaciones de giro: los tramos recalculados con BRouter piden turnInstructionMode=6 (planner.brouterUrl) y sus
//     'voiceHints' se unen a la ruta (igual que calcularRutaBRouter) para no perder la guía giro a giro al editar un track.
// ------------------------------------------------------------------

const TrackImporter = {
    // ESTADO E IDENTIFICADORES DE CAPA:
    //   referenceSourceId . ID de la fuente GeoJSON para la traza de referencia violeta.
    //   referenceLayerId .. ID de la capa lineal violeta en MapLibre GL.
    //   referenceCoords ... array de pares [lon, lat] del track importado completo.
    //   importedWaypoints . lista de waypoints extraídos ({ lat, lon, ele, name, desc }).
    //   waypointItems ..... registros activos { coords, marker, popup } para gestionar ciclo de vida.
    referenceSourceId: "otromundo-imported-track-ref-source",
    referenceLayerId: "otromundo-imported-track-ref-layer",
    referenceCoords: null,
    importedWaypoints: [],
    waypointItems: [],

    // ------------------------------------------------------------------
    // SECCIÓN A: Inicialización y acceso al mapa
    // ------------------------------------------------------------------
    // init(): punto de entrada. Configura el selector de modo, el input de archivo y los hooks.
    init() {
        this.setupImportModeOptions();
        this.setupFileInputListener();
        this.hookPlannerForOriginalSegments();
        this.hookPlannerClearAndStyleEvents();
        this.setupImportHubDrawerClose();
    },

    // Tarjeta «Importar y rutas guardadas»: al pulsar «Importar archivo» o «Historial» se cierra el panel de opciones de ruta
    // para que el modal (que abre planner-history.js) no quede oculto detrás. Listener delegado en fase de captura: se ejecuta
    // antes que el del modal y no depende de cuándo se enlacen esos botones.
    setupImportHubDrawerClose() {
        document.addEventListener('click', (e) => {
            const btn = e.target && e.target.closest ? e.target.closest('#import-hub-open-file, #import-hub-open-history') : null;
            if (btn) document.getElementById('side-panel-planner-options')?.classList.remove('active');
        }, true);
    },

    // Devuelve la instancia activa de MapLibre GL comprobando tanto 'map' global como 'window.map'.
    getMap() {
        if (typeof map !== "undefined" && map) return map;
        if (window.map) return window.map;
        return null;
    },

    // ------------------------------------------------------------------
    // SECCIÓN B: Gestión de Waypoints importados (marcadores y popups)
    // ------------------------------------------------------------------
    // Elimina del mapa todos los marcadores nativos y popups de waypoints importados.
    clearWaypointMarkers() {
        if (Array.isArray(this.waypointItems)) {
            this.waypointItems.forEach(item => {
                try {
                    if (item.popup) item.popup.remove();
                    if (item.marker) item.marker.remove();
                } catch (err) {}
            });
        }
        this.waypointItems = [];
    },

    // Vacía tanto la lista de datos de waypoints como sus marcadores en el mapa.
    clearImportedWaypoints() {
        this.importedWaypoints = [];
        this.clearWaypointMarkers();
        window.PoiManager?.refreshDrawerListIfActive?.();   // el banner de la pestaña POIs depende de este contador
    },

    // Waypoints temporales (pines ámbar) pendientes de incorporar a POIs.
    getImportedWaypoints() {
        return Array.isArray(this.importedWaypoints) ? this.importedWaypoints : [];
    },

    // Convierte un waypoint importado al formato de PoiManager.createPoisBatch (null si no tiene coordenadas válidas).
    _waypointToPoiItem(wp) {
        if (!wp || typeof wp.lon !== "number" || typeof wp.lat !== "number" || isNaN(wp.lon) || isNaN(wp.lat)) return null;
        const hasEle = wp.ele !== null && wp.ele !== undefined && Number.isFinite(Number(wp.ele));
        const customData = { name: wp.name || "Waypoint", description: wp.desc || "" };
        if (hasEle) { customData.ele = Number(wp.ele); customData.eleSource = "manual"; }
        return { coords: [wp.lon, wp.lat], customData };
    },

    // Pasa UN waypoint temporal a POI: quita su pin y su píldora ámbar y avisa de si se añadió o ya existía.
    promoteWaypointToPoi(wp, record) {
        const pm = window.PoiManager;
        const toast = (m) => window.RoutePlanner?.showToast?.(m);
        const item = this._waypointToPoiItem(wp);
        if (!pm || typeof pm.createPoisBatch !== "function" || !item) {
            toast("No se pudo crear el POI");
            return { added: 0, skipped: 1 };
        }
        const res = pm.createPoisBatch([item]);
        try {
            if (record) {
                if (record.popup) record.popup.remove();
                if (record.marker) record.marker.remove();
            }
        } catch (err) {}
        this.importedWaypoints = this.getImportedWaypoints().filter(w => w !== wp);
        this.waypointItems = (this.waypointItems || []).filter(it => it !== record);
        pm.refreshDrawerListIfActive?.();
        toast(res.added > 0 ? `POI "${item.customData.name}" añadido` : `"${item.customData.name}" ya existía como POI`);
        return res;
    },

    // Pasa TODOS los waypoints temporales a POIs (un solo guardado y repintado) y limpia los pines ámbar.
    promoteAllWaypointsToPois() {
        const pm = window.PoiManager;
        if (!pm || typeof pm.createPoisBatch !== "function") return { added: 0, skipped: 0 };
        const items = this.getImportedWaypoints().map(wp => this._waypointToPoiItem(wp)).filter(Boolean);
        const res = pm.createPoisBatch(items);
        this.clearImportedWaypoints();
        pm.refreshDrawerListIfActive?.();
        return res;
    },

    // Crea el elemento DOM circular ámbar (#ffab00) para un marcador de waypoint.
    createNativeWaypointElement(wp) {
        const el = document.createElement("div");
        el.className = "waypoint-marker-pin";
        el.title = wp.name || "Waypoint";
        el.style.width = "20px";
        el.style.height = "20px";
        el.style.backgroundColor = "#ffab00";
        el.style.border = "2px solid #ffffff";
        el.style.borderRadius = "50%";
        el.style.boxShadow = "0 0 10px rgba(0,0,0,0.5)";
        el.style.cursor = "pointer";
        return el;
    },

    // Construye el contenido DOM del popup con la misma estructura de píldora que geocoder.js
    // (nombre + altitud/descripción opcionales + botón de papelera para eliminar el waypoint).
    buildWaypointPopupContent(wp, idx, onDelete, onAddPoi) {
        const title = wp.name || `Waypoint ${idx + 1}`;
        const metaParts = [];
        if (wp.ele !== null && wp.ele !== undefined && !isNaN(wp.ele)) {
            metaParts.push(`${Math.round(wp.ele)} m`);
        }
        if (wp.desc) {
            metaParts.push(wp.desc);
        }
        const fullLabel = metaParts.length ? `${title} (${metaParts.join(" · ")})` : title;

        const popupContent = document.createElement("div");
        popupContent.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 12px; background: rgba(18, 18, 18, 0.95); backdrop-filter: blur(8px); color: #ffffff; padding: 6px 12px 6px 14px; border-radius: 9999px; font-family: sans-serif; font-size: 13px; max-width: 280px; border: 1px solid rgba(255, 255, 255, 0.15); box-shadow: 0 4px 12px rgba(0,0,0,0.4);";

        const textSpan = document.createElement("span");
        textSpan.style.cssText = "overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; color: #ffab00;";
        textSpan.textContent = fullLabel;
        textSpan.title = fullLabel;

        const addPoiBtn = document.createElement("button");
        addPoiBtn.type = "button";
        addPoiBtn.textContent = "+ POI";
        addPoiBtn.title = "Añadir como punto de interés";
        addPoiBtn.style.cssText = "flex-shrink: 0; background: rgba(0, 229, 255, 0.14); border: 1px solid rgba(0, 229, 255, 0.45); color: #00e5ff; border-radius: 7px; padding: 3px 7px; font-size: 11px; font-weight: 700; cursor: pointer; line-height: 1.2;";
        addPoiBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (typeof onAddPoi === "function") onAddPoi();
        });

        const trashBtn = document.createElement("button");
        trashBtn.style.cssText = "background: transparent; border: none; cursor: pointer; padding: 4px; display: flex; align-items: center; justify-content: center; border-radius: 50%;";
        trashBtn.innerHTML = `<img src="ui-icons/fi-rr-trash.svg" style="width: 16px; height: 16px; display: block;" alt="Borrar">`;
        trashBtn.title = "Borrar marcador";

        trashBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (typeof onDelete === "function") onDelete();
        });

        popupContent.appendChild(textSpan);
        popupContent.appendChild(addPoiBtn);
        popupContent.appendChild(trashBtn);
        return popupContent;
    },

    // Igual que checkPopupVisibilityByCenter() de geocoder.js para cada waypoint importado:
    // abre automáticamente los popups cercanos al centro de pantalla según el nivel de zoom y cierra los lejanos.
    checkPopupVisibilityByCenter() {
        const mapObj = this.getMap();
        if (!mapObj || !Array.isArray(this.waypointItems) || this.waypointItems.length === 0) return;

        const mapCenter = mapObj.getCenter();
        const threshold = 0.015 / Math.pow(2, mapObj.getZoom() - 10);

        this.waypointItems.forEach(item => {
            if (!item.marker || !item.popup || !item.coords) return;

            const distance = Math.hypot(mapCenter.lng - item.coords[0], mapCenter.lat - item.coords[1]);
            const isVisible = item.popup.isOpen();

            if (distance > threshold && isVisible) {
                item.marker.togglePopup();
            } else if (distance <= threshold && !isVisible) {
                item.marker.togglePopup();
            }
        });
    },

    // Renderiza los waypoints importados usando marcadores nativos de MapLibre GL y sus popups asociados.
    renderWaypointMarkers(waypoints = null) {
        if (Array.isArray(waypoints)) {
            this.importedWaypoints = waypoints;
        }

        this.clearWaypointMarkers();

        const mapObj = this.getMap();
        if (!mapObj || typeof maplibregl === "undefined" || typeof maplibregl.Marker !== "function") {
            return;
        }

        if (!Array.isArray(this.importedWaypoints) || this.importedWaypoints.length === 0) {
            return;
        }

        this.importedWaypoints.forEach((wp, idx) => {
            if (typeof wp.lon !== "number" || typeof wp.lat !== "number" || isNaN(wp.lon) || isNaN(wp.lat)) {
                return;
            }

            try {
                const coords = [wp.lon, wp.lat];
                const el = this.createNativeWaypointElement(wp);

                const record = {
                    coords,
                    marker: null,
                    popup: null
                };

                const deleteThisWaypoint = () => {
                    if (record.popup) record.popup.remove();
                    if (record.marker) record.marker.remove();
                    this.importedWaypoints = this.importedWaypoints.filter(w => w !== wp);
                    this.waypointItems = this.waypointItems.filter(it => it !== record);
                    window.PoiManager?.refreshDrawerListIfActive?.();   // actualiza el contador del banner de la pestaña POIs
                };
                const addThisWaypointAsPoi = () => this.promoteWaypointToPoi(wp, record);

                const popupContent = this.buildWaypointPopupContent(wp, idx, deleteThisWaypoint, addThisWaypointAsPoi);

                record.popup = new maplibregl.Popup({
                    closeButton: false,
                    closeOnClick: false,
                    offset: 25
                }).setDOMContent(popupContent);

                record.marker = new maplibregl.Marker(el)
                    .setLngLat(coords)
                    .setPopup(record.popup)
                    .addTo(mapObj);

                record.marker.togglePopup();

                el.addEventListener("click", (ev) => {
                    ev.stopPropagation();
                    record.marker.togglePopup();
                });

                this.waypointItems.push(record);
            } catch (err) {
                console.warn("No se pudo crear el marcador nativo de waypoint:", err);
            }
        });

        this.checkPopupVisibilityByCenter();
        window.PoiManager?.refreshDrawerListIfActive?.();   // el banner de la pestaña POIs cuenta estos waypoints
    },

    // ------------------------------------------------------------------
    // SECCIÓN C: Capa de referencia violeta (#b55cff) y eventos del mapa
    // ------------------------------------------------------------------
    // Dibuja o actualiza la capa semitransparente violeta de referencia bajo la ruta
    // para conservar una guía visual de la traza original importada.
    renderReferenceLayer(coords) {
        if (Array.isArray(coords) && coords.length >= 2) {
            this.referenceCoords = coords.map(c => [Number(c[0]), Number(c[1])]);
        }

        const mapObj = this.getMap();
        if (!mapObj || typeof mapObj.getSource !== "function" || !Array.isArray(this.referenceCoords) || this.referenceCoords.length < 2) {
            return;
        }

        const geojsonData = {
            type: "Feature",
            properties: {
                role: "imported-track-reference"
            },
            geometry: {
                type: "LineString",
                coordinates: this.referenceCoords
            }
        };

        try {
            const existingSource = mapObj.getSource(this.referenceSourceId);
            if (existingSource && typeof existingSource.setData === "function") {
                existingSource.setData(geojsonData);
            } else {
                mapObj.addSource(this.referenceSourceId, {
                    type: "geojson",
                    data: geojsonData
                });
            }

            if (!mapObj.getLayer(this.referenceLayerId)) {
                const layers = mapObj.getStyle?.()?.layers || [];
                const routeLayer = layers.find(l =>
                    typeof l.id === "string" &&
                    (l.id.includes("route") || l.id.includes("track") || l.id.includes("planner")) &&
                    l.id !== this.referenceLayerId
                );
                const beforeId = routeLayer ? routeLayer.id : undefined;

                mapObj.addLayer({
                    id: this.referenceLayerId,
                    type: "line",
                    source: this.referenceSourceId,
                    layout: {
                        "line-join": "round",
                        "line-cap": "round"
                    },
                    paint: {
                        "line-color": "#b55cff",
                        "line-width": 5.5,
                        "line-opacity": 0.42
                    }
                }, beforeId);
            }
        } catch (err) {
            console.warn("No se pudo dibujar la capa de referencia violeta:", err);
        }
    },

    // Elimina la capa y fuente GeoJSON violeta de referencia del mapa.
    clearReferenceLayer() {
        this.referenceCoords = null;
        const mapObj = this.getMap();
        if (!mapObj) return;

        try {
            if (mapObj.getLayer?.(this.referenceLayerId)) {
                mapObj.removeLayer(this.referenceLayerId);
            }
            if (mapObj.getSource?.(this.referenceSourceId)) {
                mapObj.removeSource(this.referenceSourceId);
            }
        } catch (err) {}
    },

    // Mantiene la capa violeta y los waypoints al cambiar de estilo ('style.load'),
    // actualiza visibilidad de popups en 'move' y limpia todo al pulsar borrar en RoutePlanner.
    hookPlannerClearAndStyleEvents() {
        // Movimiento del mapa (evento propio de MapLibre): actualiza la visibilidad de los popups de waypoints.
        const waitForMap = setInterval(() => {
            const mapObj = this.getMap();
            if (!mapObj || typeof mapObj.on !== "function" || mapObj._refLayerStyleHooked) return;
            mapObj._refLayerStyleHooked = true;
            clearInterval(waitForMap);

            mapObj.on("move", () => {
                this.checkPopupVisibilityByCenter();
            });
        }, 150);

        // Eventos de RoutePlanner (bus ligero de app-planner.js), sin envolver sus métodos:
        //   'route:cleared'    -> 'Limpiar todo' o ruta sin puntos: se retiran la capa violeta y los waypoints importados.
        //                         (Con 1 punto restante tras quitar otro, la ruta se vacía pero el track de referencia se conserva.)
        //   'map:style-loaded' -> tras cambiar el mapa base se redibujan la capa violeta y los waypoints.
        const attach = (planner) => {
            if (planner._importerBusHooked) return;
            planner._importerBusHooked = true;

            planner.on("route:cleared", (info) => {
                const noPoints = !Array.isArray(planner.points) || planner.points.length === 0;
                if ((info && info.reason === "clearAll") || noPoints) {
                    this.clearReferenceLayer();
                    this.clearImportedWaypoints();
                }
            });

            planner.on("map:style-loaded", () => {
                if (Array.isArray(this.referenceCoords) && this.referenceCoords.length >= 2) this.renderReferenceLayer();
                if (Array.isArray(this.importedWaypoints) && this.importedWaypoints.length > 0) this.renderWaypointMarkers();
            });
        };
        const waitForPlanner = setInterval(() => {
            const planner = window.RoutePlanner;
            if (!planner || typeof planner.on !== "function") return;
            clearInterval(waitForPlanner);
            attach(planner);
        }, 150);
    },

    // ------------------------------------------------------------------
    // SECCIÓN D: Selector de modo e interceptación híbrida de BRouter
    // ------------------------------------------------------------------
    // Configura las opciones del desplegable '#import-profile-select' eliminando 'manual-straight'
    // e insertando 'Track Original (Sin recalcular)' como primera opción activa.
    setupImportModeOptions() {
        const profileSelect = document.getElementById('import-profile-select');
        if (!profileSelect) return;

        const manualOption = profileSelect.querySelector('option[value="manual-straight"]');
        if (manualOption) {
            manualOption.remove();
        }

        if (!profileSelect.querySelector('option[value="original-track"]')) {
            const originalOption = document.createElement('option');
            originalOption.value = 'original-track';
            originalOption.textContent = 'Track Original (Sin recalcular)';
            profileSelect.insertBefore(originalOption, profileSelect.firstChild);
            profileSelect.value = 'original-track';
        }
    },

    // Intercepta el cálculo de BRouter para preservar intactos los segmentos marcados como 'original-track'.
    // Si algún segmento tiene profile === 'original-track', resuelve tramo por tramo:
    //   - Si sus nodos extremos no se han desplazado más de 25 m, reutiliza sus coordenadas originales.
    //   - Si el usuario movió un extremo o cambió el perfil del tramo, consulta BRouter o traza recta.
    hookPlannerForOriginalSegments() {
        const waitForPlanner = setInterval(() => {
            const planner = window.RoutePlanner;
            if (!planner || typeof planner.calcularRutaBRouter !== 'function' || planner._originalTrackHooked) return;
            planner._originalTrackHooked = true;
            clearInterval(waitForPlanner);

            const originalCalc = planner.calcularRutaBRouter.bind(planner);

            planner.calcularRutaBRouter = async function(...args) {
                const hasOriginalSegments = Array.isArray(this.segments) && this.segments.some(s => s.profile === 'original-track');
                if (!hasOriginalSegments) {
                    return originalCalc(...args);
                }

                if (this.points.length < 2) return;
                this.syncSegmentsArray();
                // Tramos unidos (fijados): se recolocan si se añadió/borró un punto antes de ellos
                if (typeof this.realignLockedSegments === 'function') this.realignLockedSegments();

                // Igual que calcularRutaBRouter: cada cálculo lleva un número y el obsoleto se descarta
                const token = this._calcToken = (this._calcToken || 0) + 1;
                const isStale = () => token !== this._calcToken;
                const hadGoodRoute = Array.isArray(this.routesList) && this.routesList.length > 0;
                this.routeStale = true;
                this._pendingCalcs = (this._pendingCalcs || 0) + 1;

                try {
                    const segmentPromises = [];

                    for (let i = 0; i < this.points.length - 1; i++) {
                        const p1 = this.points[i].coords;
                        const p2 = this.points[i + 1].coords;
                        const seg = this.segments[i];
                        const segProfile = seg?.profile || this.profile;

                        // Tramo unido y fijado ("Unir tramos"): se reutiliza su traza tal cual, sin consultar BRouter
                        if (typeof this.isSegmentLocked === 'function' && this.isSegmentLocked(i)) {
                            segmentPromises.push(Promise.resolve({
                                coordinates: seg.coordinates,
                                travelTime: seg.travelTime || 0,
                                profile: segProfile,
                                voiceHints: Array.isArray(seg.voiceHints) ? seg.voiceHints : []
                            }));
                            continue;
                        }

                        // Comprueba si el tramo original conserva sus extremos dentro de un margen de 25 m
                        if (segProfile === 'original-track' && Array.isArray(seg.coordinates) && seg.coordinates.length >= 2) {
                            const firstC = seg.coordinates[0];
                            const lastC = seg.coordinates[seg.coordinates.length - 1];
                            const startMoved = this.haversine(p1[1], p1[0], firstC[1], firstC[0]) > 25;
                            const endMoved = this.haversine(p2[1], p2[0], lastC[1], lastC[0]) > 25;

                            if (!startMoved && !endMoved) {
                                segmentPromises.push(Promise.resolve({
                                    coordinates: seg.coordinates,
                                    travelTime: 0,
                                    profile: 'original-track',
                                    voiceHints: [] // el track original no trae indicaciones de giro
                                }));
                                continue;
                            } else {
                                seg.profile = this.profile;
                            }
                        }

                        const effectiveProfile = (seg.profile && seg.profile !== 'original-track') ? seg.profile : this.profile;

                        if (effectiveProfile === 'manual-straight') {
                            const straightCoords = [];
                            const distanceMeters = this.haversine(p1[1], p1[0], p2[1], p2[0]);
                            const steps = Math.max(2, Math.floor(distanceMeters / 100));
                            for (let s = 0; s <= steps; s++) {
                                const t = s / steps;
                                const lng = p1[0] + (p2[0] - p1[0]) * t;
                                const lat = p1[1] + (p2[1] - p1[1]) * t;
                                const ele1 = p1[2] !== undefined ? p1[2] : 0;
                                const ele2 = p2[2] !== undefined ? p2[2] : 0;
                                straightCoords.push([lng, lat, ele1 + (ele2 - ele1) * t]);
                            }
                            segmentPromises.push(Promise.resolve({
                                coordinates: straightCoords,
                                travelTime: distanceMeters / (5.0 * 1000 / 3600),
                                profile: effectiveProfile,
                                voiceHints: []
                            }));
                        } else {
                            // URL única de BRouter (siempre con turnInstructionMode=6: así el tramo recalculado conserva sus giros)
                            const lonlats = `${p1[0]},${p1[1]}|${p2[0]},${p2[1]}`;
                            const url = typeof this.brouterUrl === 'function'
                                ? this.brouterUrl(lonlats, effectiveProfile)
                                : `https://brouter.de/brouter?lonlats=${lonlats}&profile=${effectiveProfile}&alternativeidx=0&turnInstructionMode=6&format=geojson`;
                            segmentPromises.push(
                                (typeof this.fetchBRouterJson === 'function' ? this.fetchBRouterJson(url) : fetch(url).then(res => res.json()))
                                    .then(data => {
                                        const feature = data?.features?.[0];
                                        const coords = feature?.geometry?.coordinates || [p1, p2];
                                        const props = feature?.properties || {};
                                        const travelTime = parseFloat(props['total-time'] || props.time || props.traveltime || 0);
                                        const voiceHints = Array.isArray(props.voicehints) ? props.voicehints : [];
                                        return { coordinates: coords, travelTime, profile: effectiveProfile, voiceHints };
                                    })
                                    .catch((err) => ({ coordinates: [p1, p2], travelTime: 0, profile: effectiveProfile, voiceHints: [], failed: true, throttled: !!(err && err.throttled) }))
                            );
                        }
                    }

                    const segmentResults = await Promise.all(segmentPromises);
                    if (isStale()) return;

                    // BRouter no responde (403/red): no se sustituye una ruta buena por líneas rectas
                    if (hadGoodRoute && segmentResults.some(r => r.failed && r.throttled)) {
                        this.showToast("BRouter no responde. Se conserva la ruta anterior");
                        return;
                    }
                    const failedSegs = segmentResults.filter(r => r.failed).length;

                    // Ensambla las coordenadas de todos los tramos y calcula distancia, desnivel y tiempo
                    let combinedCoordinates = [];
                    let totalDistM = 0;
                    let totalAscent = 0;
                    let totalDescent = 0;
                    let totalSeconds = 0;
                    const combinedVoiceHints = [];
                    let coordOffset = 0;

                    segmentResults.forEach((segRes, idx) => {
                        const coords = segRes.coordinates;
                        totalSeconds += (segRes.travelTime || 0);

                        if (this.segments[idx]) {
                            this.segments[idx].coordinates = coords;
                            this.segments[idx].voiceHints = Array.isArray(segRes.voiceHints) ? segRes.voiceHints : [];
                            this.segments[idx].travelTime = segRes.travelTime || 0;
                        }

                        const startOffsetForHints = coordOffset;
                        if (idx > 0 && combinedCoordinates.length > 0) {
                            combinedCoordinates.push(...coords.slice(1));
                            coordOffset += coords.length - 1;
                        } else {
                            combinedCoordinates.push(...coords);
                            coordOffset += coords.length;
                        }

                        // Indicaciones de giro: los índices locales se desplazan a la traza combinada (como en calcularRutaBRouter)
                        if (Array.isArray(segRes.voiceHints)) {
                            segRes.voiceHints.forEach(hint => {
                                if (!Array.isArray(hint) || hint.length < 2) return;
                                const localIdx = parseInt(hint[0], 10);
                                const adjustedIdx = idx === 0 ? localIdx : startOffsetForHints + Math.max(0, localIdx - 1);
                                combinedVoiceHints.push([adjustedIdx, hint[1], ...hint.slice(2)]);
                            });
                        }

                        for (let j = 0; j < coords.length - 1; j++) {
                            const c1 = coords[j], c2 = coords[j + 1];
                            const dSeg = this.haversine(c1[1], c1[0], c2[1], c2[0]);
                            totalDistM += dSeg;
                            const diff = (c2[2] || 0) - (c1[2] || 0);
                            if (diff > 0) totalAscent += diff; else totalDescent += Math.abs(diff);
                        }
                    });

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
                    this.routeStale = failedSegs > 0;
                    this.activateRouteVariant(0);
                    this.updateAltButtonVisibility();
                    if (failedSegs > 0) this.showToast(`${failedSegs} tramo(s) sin calcular: se muestran en línea recta`);
                } catch (e) {
                    console.error("Error al actualizar ruta con tramos originales:", e);
                } finally {
                    this._pendingCalcs = Math.max(0, (this._pendingCalcs || 1) - 1);
                }
            };
        }, 150);
    },

    // ------------------------------------------------------------------
    // SECCIÓN E: Lectura de archivos (GPX / KML), simplificación RDP e inyección
    // ------------------------------------------------------------------
    // Escucha el cambio en '#import-gpx-input' y resetea su valor tras leer para permitir reimportar.
    setupFileInputListener() {
        const fileInput = document.getElementById('import-gpx-input');
        fileInput?.addEventListener('change', (e) => {
            const file = e.target.files[0];
            if (file) {
                this.processFile(file);
                e.target.value = '';
            }
        });
    },

    // Lee el archivo seleccionado (.gpx o .kml), extrae traza y waypoints y ejecuta el modo elegido.
   // opts (opcional): { mode:'original'|'brouter', profile } — lo usa el modal «Importar y rutas guardadas». Sin opts, se
   // mantiene el comportamiento de siempre (selector oculto '#import-profile-select' o handoff de Orux/WMT).
   async processFile(file, opts) {
    try {
        const text = await file.text();
        const extension = file.name.split('.').pop().toLowerCase();
        
        let parsed = { coordinates: [], waypoints: [] };
        
        if (extension === 'gpx') {
            parsed = this.parseGPX(text);
        } else if (extension === 'kml') {
            parsed = this.parseKML(text);
        } else {
            alert("Por favor, selecciona un archivo formato .gpx o .kml válido.");
            return;
        }
        
        const rawCoordinates = parsed.coordinates || [];
        const waypoints = parsed.waypoints || [];
        
        if (rawCoordinates.length < 2 && waypoints.length === 0) {
            alert("No se han encontrado suficientes coordenadas en el archivo seleccionado.");
            return;
        }

        // Archivo solo con waypoints: no se toca la ruta que hubiera en pantalla
        if (rawCoordinates.length < 2) {
            this.loadWaypointsOnly(waypoints);
            return;
        }
        
        const refCoords = rawCoordinates.map(pt => [pt.lon, pt.lat]);

        // Nombre de la ruta: el del propio archivo (<name>) o, si no lo trae, el nombre del archivo sin extensión
        const routeTitle = (this.isGenericTitle(parsed.name) ? "" : this.cleanRouteTitle(parsed.name)) || this.cleanRouteTitle(file.name.replace(/\.(gpx|kml)$/i, ''));
        
        const profileSelect = document.getElementById('import-profile-select');
        const isWmtRaw = window.__WMT_RAW_TRACE__ === true;
        let selectedMode;
        if (isWmtRaw) selectedMode = 'original-track';
        else if (opts && opts.mode) selectedMode = opts.mode === 'brouter' ? (opts.profile && opts.profile !== 'original-track' ? opts.profile : 'hiking-mountain') : 'original-track';
        else selectedMode = profileSelect ? profileSelect.value : 'original-track';
        
        if (selectedMode === 'original-track') {
            await this.injectOriginalTrackEditable(rawCoordinates, refCoords, waypoints, routeTitle);
        } else {
            const targetPoints = 10;
            const simplifiedPoints = this.simplifyTrack(rawCoordinates, targetPoints);
            await this.injectIntoPlanner(simplifiedPoints, selectedMode, refCoords, waypoints, routeTitle);
        }
        
    } catch (err) {
        console.error("Error al procesar el archivo de ruta:", err);
        alert("Hubo un error al leer el archivo.");
    }
},
    // Lee el archivo SIN importarlo y devuelve un resumen para la vista previa del modal de importación.
    // → { ok:true, fileName, title, ext, km, gain, hasEle, points, waypoints, tracks, onlyWaypoints }  |  { ok:false, error }
    async inspectFile(file) {
        const fileName = (file && file.name) || '';
        const ext = fileName.split('.').pop().toLowerCase();
        if (ext !== 'gpx' && ext !== 'kml') return { ok: false, error: 'format' };
        let text;
        try { text = await file.text(); } catch (_) { return { ok: false, error: 'read' }; }
        let parsed;
        try { parsed = ext === 'gpx' ? this.parseGPX(text, { silent: true }) : this.parseKML(text); } catch (_) { return { ok: false, error: 'parse' }; }
        const pts = (parsed && parsed.coordinates) || [], wps = (parsed && parsed.waypoints) || [];
        if (pts.length < 2 && wps.length === 0) return { ok: false, error: 'empty' };
        const rad = Math.PI / 180;
        let km = 0, gain = 0, ref = null, withEle = 0;
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            if (i > 0) {
                const q = pts[i - 1], dLat = (p.lat - q.lat) * rad, dLon = (p.lon - q.lon) * rad;
                const a = Math.sin(dLat / 2) ** 2 + Math.cos(q.lat * rad) * Math.cos(p.lat * rad) * Math.sin(dLon / 2) ** 2;
                km += 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
            }
            if (Number.isFinite(p.ele)) {
                withEle++;
                if (ref === null) ref = p.ele;
                else if (p.ele - ref >= 3) { gain += p.ele - ref; ref = p.ele; }
                else if (ref - p.ele >= 3) ref = p.ele;
            }
        }
        const tracks = ext === 'gpx' ? (text.match(/<trk[\s>]/g) || []).length : 0;
        const title = (this.isGenericTitle(parsed.name) ? "" : this.cleanRouteTitle(parsed.name)) || this.cleanRouteTitle(fileName.replace(/\.(gpx|kml)$/i, ''));
        return { ok: true, fileName, title, ext, km, gain, hasEle: pts.length > 1 && withEle / pts.length > 0.5, points: pts.length, waypoints: wps.length, tracks, onlyWaypoints: pts.length < 2 };
    },

    // Carga un archivo que solo trae waypoints: pines ámbar con su píldora (+ POI y papelera), sin borrar la ruta actual
    // ni dibujar capa de referencia. Sustituye los waypoints temporales de una importación anterior.
    loadWaypointsOnly(waypoints) {
        this.renderWaypointMarkers(waypoints);
        const valid = this.getImportedWaypoints().filter(w => typeof w.lon === "number" && typeof w.lat === "number" && !isNaN(w.lon) && !isNaN(w.lat));

        const mapObj = this.getMap();
        if (mapObj && valid.length > 0 && typeof maplibregl !== "undefined") {
            if (valid.length === 1) {
                if (typeof mapObj.flyTo === "function") mapObj.flyTo({ center: [valid[0].lon, valid[0].lat], zoom: 15 });
            } else if (typeof mapObj.fitBounds === "function") {
                const b = valid.reduce((bb, w) => bb.extend([w.lon, w.lat]), new maplibregl.LngLatBounds([valid[0].lon, valid[0].lat], [valid[0].lon, valid[0].lat]));
                mapObj.fitBounds(b, { padding: 60, maxZoom: 15 });
            }
        }

        document.getElementById("side-panel-planner-options")?.classList.remove("active");
        window.PoiManager?.refreshDrawerListIfActive?.();
        const n = valid.length;
        window.RoutePlanner?.showToast?.(`${n} waypoint${n === 1 ? "" : "s"} cargado${n === 1 ? "" : "s"} sin track`);
    },

    // Carga el track original exacto (sin modificar su geometría) y crea hasta 8 nodos editables sobre él,
    // repartiendo los puntos intermedios en segmentos de tipo 'original-track'.
    async injectOriginalTrackEditable(rawCoordinates, refCoords = null, waypoints = [], routeTitle = "") {
        if (typeof window.RoutePlanner === 'undefined') return;
        const planner = window.RoutePlanner;

        planner.clearAllPoints();
        // Nombre de la ruta (pestaña Acciones / exportación). Va después de clearAllPoints, que reinicia el nombre anterior.
        if (routeTitle && typeof planner.setAutoRouteName === 'function') planner.setAutoRouteName(routeTitle);
        if (Array.isArray(refCoords) && refCoords.length >= 2) {
            this.renderReferenceLayer(refCoords);
        }
        if (Array.isArray(waypoints) && waypoints.length > 0) {
            this.renderWaypointMarkers(waypoints);
        }

        const fullCoords = rawCoordinates.map(pt =>
            pt.ele !== null && !isNaN(pt.ele) ? [pt.lon, pt.lat, pt.ele] : [pt.lon, pt.lat, 0]
        );

        const maxControlNodes = Math.min(8, fullCoords.length);
        const controlIndices = [0];

        if (maxControlNodes > 2) {
            const step = (fullCoords.length - 1) / (maxControlNodes - 1);
            for (let k = 1; k < maxControlNodes - 1; k++) {
                controlIndices.push(Math.round(k * step));
            }
        }
        controlIndices.push(fullCoords.length - 1);

        planner.points = [];
        planner.segments = [];

        for (let i = 0; i < controlIndices.length; i++) {
            const ptIdx = controlIndices[i];
            let name = "Paso";
            if (i === 0) name = "Inicio";
            else if (i === controlIndices.length - 1) name = "Fin";

            planner.points.push({
                coords: fullCoords[ptIdx],
                name
            });

            if (i < controlIndices.length - 1) {
                const nextPtIdx = controlIndices[i + 1];
                const sliceCoords = fullCoords.slice(ptIdx, nextPtIdx + 1);
                planner.segments.push({
                    name: `Tramo Original ${i + 1}`,
                    color: '#00e5ff',
                    profile: 'original-track',
                    coordinates: sliceCoords
                });
            }
        }

        planner.renderMarkers();
        planner.renderActiveDrawerTab();
        await planner.calcularRutaBRouter();
        if (Array.isArray(refCoords) && refCoords.length >= 2) {
            this.renderReferenceLayer(refCoords);
        }
        if (Array.isArray(waypoints) && waypoints.length > 0) {
            this.renderWaypointMarkers(waypoints);
        }

        document.getElementById("side-panel-planner-options")?.classList.remove("active");
        const wpSuffix = waypoints.length > 0 ? ` (${waypoints.length} waypoint${waypoints.length > 1 ? 's' : ''})` : "";
        planner.showToast(`Track original cargado${wpSuffix}`);

        const mapObj = this.getMap();
        if (mapObj && typeof mapObj.fitBounds === "function" && fullCoords.length > 0) {
            const bounds = fullCoords.reduce((b, c) => b.extend([c[0], c[1]]), new maplibregl.LngLatBounds([fullCoords[0][0], fullCoords[0][1]], [fullCoords[0][0], fullCoords[0][1]]));
            mapObj.fitBounds(bounds, { padding: 60, maxZoom: 15 });
        }
    },

    // Analiza XML GPX extrayendo puntos de traza/ruta ('trkpt, rtept') y waypoints ('wpt').
    parseGPX(gpxText, opts) {
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(gpxText, "text/xml");
        const coordinates = [];
        const waypoints = [];

        // Un GPX exportado por OtroMundo con alternativas trae varios <trk> (principal + alternativas): concatenarlos
        // dibujaba saltos en línea recta. Se importa solo el primero; si no hay <trk>, la primera <rte>.
        const trkList = xmlDoc.querySelectorAll('trk');
        let trkpts;
        if (trkList.length > 0) {
            trkpts = trkList[0].querySelectorAll('trkpt');
            if (trkList.length > 1 && !(opts && opts.silent)) {
                setTimeout(() => window.RoutePlanner?.showToast?.(`El archivo tiene ${trkList.length} tracks: se importó el primero`), 400);
            }
        } else {
            const rte = xmlDoc.querySelector('rte');
            trkpts = rte ? rte.querySelectorAll('rtept') : xmlDoc.querySelectorAll('rtept');
        }
        trkpts.forEach(pt => {
            const lat = parseFloat(pt.getAttribute('lat'));
            const lon = parseFloat(pt.getAttribute('lon'));
            const ele = pt.querySelector('ele')?.textContent;
            if (!isNaN(lat) && !isNaN(lon)) {
                coordinates.push({ lat, lon, ele: ele ? parseFloat(ele) : null });
            }
        });

        const wptElements = xmlDoc.querySelectorAll('wpt');
        wptElements.forEach((wpt, index) => {
            const lat = parseFloat(wpt.getAttribute('lat'));
            const lon = parseFloat(wpt.getAttribute('lon'));
            if (isNaN(lat) || isNaN(lon)) return;

            const eleText = wpt.querySelector('ele')?.textContent;
            const ele = eleText !== undefined && eleText !== null && eleText.trim() !== "" ? parseFloat(eleText) : null;
            const name = wpt.querySelector('name')?.textContent?.trim() || `Waypoint ${index + 1}`;
            const desc = wpt.querySelector('desc')?.textContent?.trim() || "";

            waypoints.push({
                lat,
                lon,
                ele: ele !== null && !isNaN(ele) ? ele : null,
                name,
                desc
            });
        });

        // Nombre de la ruta: <trk><name> (o <rte><name>); si no hay, <metadata><name>.
        const gpxName = (trkList.length > 0
            ? trkList[0].querySelector(':scope > name')?.textContent
            : xmlDoc.querySelector('rte > name')?.textContent)
            || xmlDoc.querySelector('metadata > name')?.textContent;
        return { coordinates, waypoints, name: this.cleanRouteTitle(gpxName) };
    },

    // Nombre de ruta seguro para el planificador: sin caracteres de control ni < >, espacios normalizados, máx. 80.
    cleanRouteTitle(value) {
        return String(value ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
    },

    // Nombres genéricos de tramo/track ("Tramo 1", "Track 2") no sirven de título: se usa el nombre del archivo.
    isGenericTitle(t) {
        return /^(tramo( original)?|segment|segmento|track|traza|trkseg)\s*\d*$/i.test(String(t || "").trim());
    },

    // Analiza XML KML extrayendo líneas ('LineString coordinates') y puntos de interés ('Placemark > Point'),
    // descartando puntos que pertenezcan a carpetas de traza o nodos genéricos ("Inicio", "Fin", "Paso", "Punto N").
    parseKML(kmlText) {
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(kmlText, "text/xml");
        const coordinates = [];
        const waypoints = [];

        // Las alternativas que exporta OtroMundo llevan el estilo '#alt_route_style' (aunque se renombre su carpeta):
        // no forman parte de la traza principal y, concatenadas, dibujaban saltos en línea recta.
        const styleOf = (node) => node.closest('Placemark')?.querySelector(':scope > styleUrl')?.textContent?.trim() || "";
        const lineCoordsElements = Array.from(xmlDoc.querySelectorAll('LineString coordinates'))
            .filter(el => styleOf(el) !== '#alt_route_style');
        lineCoordsElements.forEach(el => {
            const text = el.textContent.trim();
            const tuples = text.split(/\s+/);
            tuples.forEach(tuple => {
                const parts = tuple.split(',');
                if (parts.length >= 2) {
                    const lon = parseFloat(parts[0]);
                    const lat = parseFloat(parts[1]);
                    const ele = parts[2] ? parseFloat(parts[2]) : null;
                    if (!isNaN(lat) && !isNaN(lon)) {
                        coordinates.push({ lat, lon, ele });
                    }
                }
            });
        });

        // Respaldo: si no había <LineString>, lee <coordinates> que no pertenezcan a un <Point>
        if (coordinates.length === 0) {
            const allCoordsElements = xmlDoc.querySelectorAll('coordinates');
            allCoordsElements.forEach(el => {
                if (el.closest('Point')) return;
                if (styleOf(el) === '#alt_route_style') return;
                const text = el.textContent.trim();
                const tuples = text.split(/\s+/);
                tuples.forEach(tuple => {
                    const parts = tuple.split(',');
                    if (parts.length >= 2) {
                        const lon = parseFloat(parts[0]);
                        const lat = parseFloat(parts[1]);
                        const ele = parts[2] ? parseFloat(parts[2]) : null;
                        if (!isNaN(lat) && !isNaN(lon)) {
                            coordinates.push({ lat, lon, ele });
                        }
                    }
                });
            });
        }

        // Sin línea (archivo solo con waypoints) no se aplican los filtros de carpeta ni de nombres genéricos de OtroMundo:
        // ahí no hay vértices de ruta que confundir con POIs y una carpeta llamada "Ruta…" no debe vaciar el archivo.
        const hasLine = coordinates.length >= 2;
        const pointPlacemarks = xmlDoc.querySelectorAll('Placemark');
        pointPlacemarks.forEach((pm, index) => {
            if (pm.querySelector('LineString') || pm.querySelector('Polygon')) return;

            const pointEl = pm.querySelector('Point coordinates');
            if (!pointEl) return;

            // Indicaciones de giro exportadas por OtroMundo ('#turn_...'): no son waypoints de interés
            if ((pm.querySelector(':scope > styleUrl')?.textContent?.trim() || "").startsWith('#turn_')) return;

            const parentFolderName = pm.closest('Folder')?.querySelector(':scope > name')?.textContent?.trim().toLowerCase() || "";
            if (hasLine && (
                parentFolderName.includes('traza') ||
                parentFolderName.includes('track') ||
                parentFolderName.includes('ruta') ||
                parentFolderName.includes('route') ||
                parentFolderName.includes('segment')
            )) {
                return;
            }

            const parts = pointEl.textContent.trim().split(',');
            if (parts.length < 2) return;

            const lon = parseFloat(parts[0]);
            const lat = parseFloat(parts[1]);
            if (isNaN(lat) || isNaN(lon)) return;

            const rawName = pm.querySelector('name')?.textContent?.trim() || "";
            const normalizedName = rawName.toLowerCase();
            if (hasLine && (normalizedName === "inicio" || normalizedName === "fin" || normalizedName === "paso" || /^punto\s*\d*$/i.test(rawName))) {
                return;
            }

            const ele = parts[2] && !isNaN(parseFloat(parts[2])) ? parseFloat(parts[2]) : null;
            const name = rawName || `Waypoint ${index + 1}`;
            const desc = pm.querySelector('description')?.textContent?.trim() || "";

            waypoints.push({ lat, lon, ele, name, desc });
        });

        // Nombre de la ruta: <Document><name> (en un KML de OtroMundo es el título; el <Placemark> de la línea es "Tramo N");
        // si el documento no lo trae, el <name> del Placemark de la línea principal.
        const linePlacemark = Array.from(xmlDoc.querySelectorAll('Placemark'))
            .find(pm => pm.querySelector('LineString') && (pm.querySelector(':scope > styleUrl')?.textContent?.trim() || "") !== '#alt_route_style');
        const kmlName = xmlDoc.querySelector('Document > name')?.textContent
            || linePlacemark?.querySelector(':scope > name')?.textContent;
        return { coordinates, waypoints, name: this.cleanRouteTitle(kmlName) };
    },

    // Calcula la distancia perpendicular (en grados) de un punto 'p' al segmento 'p1-p2' para RDP.
    getPerpendicularDistance(p, p1, p2) {
        let x = p.lon, y = p.lat;
        let x1 = p1.lon, y1 = p1.lat;
        let x2 = p2.lon, y2 = p2.lat;

        let dx = x2 - x1;
        let dy = y2 - y1;

        if (dx !== 0 || dy !== 0) {
            let t = ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy);
            if (t > 1) {
                x1 = x2;
                y1 = y2;
            } else if (t > 0) {
                x1 += t * dx;
                y1 += t * dy;
            }
        }

        dx = x - x1;
        dy = y - y1;
        return Math.sqrt(dx * dx + dy * dy);
    },

    // Algoritmo recursivo Ramer-Douglas-Peucker para reducir vértices manteniendo la forma del track.
    rdp(points, epsilon) {
        if (points.length <= 2) return points;

        let dMax = 0;
        let index = 0;
        let end = points.length - 1;

        for (let i = 1; i < end; i++) {
            let d = this.getPerpendicularDistance(points[i], points[0], points[end]);
            if (d > dMax) {
                index = i;
                dMax = d;
            }
        }

        if (dMax > epsilon) {
            let recResults1 = this.rdp(points.slice(0, index + 1), epsilon);
            let recResults2 = this.rdp(points.slice(index), epsilon);
            return recResults1.slice(0, recResults1.length - 1).concat(recResults2);
        } else {
            return [points[0], points[end]];
        }
    },

    // Ajusta iterativamente la tolerancia 'epsilon' de RDP para aproximar la traza a 'targetPoints' (10 por defecto).
    simplifyTrack(points, targetPoints = 10) {
        if (points.length <= targetPoints) return points;

        let epsilon = 0.00005;
        let simplified = this.rdp(points, epsilon);
        let step = 0.0001;

        for (let i = 0; i < 8; i++) {
            if (simplified.length > targetPoints) {
                epsilon += step;
                step *= 1.5;
            } else if (simplified.length < targetPoints && epsilon > 0.00001) {
                epsilon = Math.max(0.00001, epsilon - step / 2);
                step /= 2;
            } else {
                break;
            }
            simplified = this.rdp(points, epsilon);
        }

        if (simplified.length > targetPoints) {
            const stride = Math.floor(simplified.length / targetPoints);
            const finalPoints = [];
            for (let i = 0; i < simplified.length; i += stride) {
                finalPoints.push(simplified[i]);
            }
            const last = simplified[simplified.length - 1];
            if (finalPoints[finalPoints.length - 1] !== last) {
                finalPoints.push(last);
            }
            return finalPoints;
        }

        return simplified;
    },

    // Carga los puntos simplificados en RoutePlanner bajo el perfil BRouter seleccionado
    // y lanza el recálculo manteniendo visible la capa de referencia violeta y los waypoints.
    async injectIntoPlanner(waypoints, profile, refCoords = null, importedWaypoints = [], routeTitle = "") {
        if (typeof window.RoutePlanner === 'undefined') return;

        const planner = window.RoutePlanner;
        planner.clearAllPoints();
        // Nombre de la ruta (pestaña Acciones / exportación). Va después de clearAllPoints, que reinicia el nombre anterior.
        if (routeTitle && typeof planner.setAutoRouteName === 'function') planner.setAutoRouteName(routeTitle);
        if (Array.isArray(refCoords) && refCoords.length >= 2) {
            this.renderReferenceLayer(refCoords);
        }
        if (Array.isArray(importedWaypoints) && importedWaypoints.length > 0) {
            this.renderWaypointMarkers(importedWaypoints);
        }

        planner.profile = profile;
        planner.updateDefaultProfileStatus();

        const radioToSelect = document.querySelector(`input[name="brouter-profile"][value="${profile}"]`);
        if (radioToSelect) {
            radioToSelect.checked = true;
        }

        planner.points = waypoints.map((pt, index) => {
            let name = "Paso";
            if (index === 0) name = "Inicio";
            else if (index === waypoints.length - 1) name = "Fin";

            const coords = pt.ele !== null ? [pt.lon, pt.lat, pt.ele] : [pt.lon, pt.lat];
            return { coords, name };
        });

        planner.syncSegmentsArray();
        planner.segments.forEach(seg => {
            seg.profile = profile;
        });

        planner.renderMarkers();
        planner.renderActiveDrawerTab();

        if (planner.points.length >= 2) {
            planner.showToast("Adaptando ruta externa...");
            await planner.calcularRutaBRouter();
            if (Array.isArray(refCoords) && refCoords.length >= 2) {
                this.renderReferenceLayer(refCoords);
            }
            if (Array.isArray(importedWaypoints) && importedWaypoints.length > 0) {
                this.renderWaypointMarkers(importedWaypoints);
            }
        }

        document.getElementById("side-panel-planner-options")?.classList.remove("active");

        const mapObj = this.getMap();
        if (mapObj && typeof mapObj.fitBounds === "function" && waypoints.length > 0) {
            const bounds = waypoints.reduce((b, pt) => {
                return b.extend([pt.lon, pt.lat]);
            }, new maplibregl.LngLatBounds([waypoints[0].lon, waypoints[0].lat], [waypoints[0].lon, waypoints[0].lat]));

            mapObj.fitBounds(bounds, { padding: 60, maxZoom: 15 });
        }
    }
};

// Se expone globalmente y se inicializa cuando el DOM esté listo.
window.TrackImporter = TrackImporter;
document.addEventListener('DOMContentLoaded', () => {
    TrackImporter.init();
});
