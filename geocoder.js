// ==========================================
// MÓDULO DE ORIENTACIÓN Y GEOCODIFICACIÓN NOMINATIM (OSM)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este archivo gestiona tres funciones del banner superior (top-left-banner) y expone
// una interfaz compartida de geocodificación para el módulo de POIs:
//   1. API compartida window.OtroMundoGeocoder.search(query, limit) para consultas a Nominatim.
//      Cada resultado conserva 'osmUid' ("node/123", "way/456"...) y al guardarlo como POI se almacena en poi.osmId.
//   2. Buscador de lugares mediante la API pública de Nominatim (OpenStreetMap).
//   3. Marcador rojo de destino y popup con botones para guardar como POI o eliminarlo
//      (ocultación automática al alejarse).
//   4. Brújula interactiva (rotación en tiempo real + restauración al Norte) y barra de escala numérica.
//
// Flujo de uso:
//   - Al pulsar la lupa ('btn-banner-search') se despliega el campo de texto ('input-banner-search').
//   - Al escribir >= 4 caracteres, espera 1000 ms (debounce) para cumplir la política de uso de Nominatim
//     y lanza executeNominatimSearch(query). Con 'Enter' permite lanzar búsqueda desde 3 caracteres.
//   - Cada resultado en 'visor-search-dropdown' permite volar al punto al pulsarlo o guardarlo
//     directamente como POI mediante su botón rápido (marcándose con ✓).
//   - Al elegir un resultado en 'visor-search-dropdown', vuela al punto (map.flyTo), coloca un marcador
//     con popup (con acciones de guardar como POI y borrar marcador) y cierra el desplegable.
//   - Al mover o hacer zoom en el mapa se actualizan la brújula, la escala y la visibilidad del popup.
//
// Dependencias externas:
//   - map / maplibregl: instancia global del mapa (creada en app-planner.js) y librería MapLibre GL.
//     NOTA: en index.html, geocoder.js se carga antes que app-planner.js; funciona porque todo el código
//     está envuelto en 'DOMContentLoaded' y comprobado con 'typeof map !== "undefined"'.
//   - window.PoiManager (opcional, poi-manager.js): si está disponible, permite crear POIs directos
//     desde los resultados de búsqueda y comprobar duplicados cercanos.
//   - window.RoutePlanner (opcional, app-planner.js): usa showToast() para avisos visuales y, al elegir un lugar con la
//     ruta vacía, setAutoRouteName() (suggestRouteName) para proponer el nombre de la ruta.
//   - HTML (index.html):
//       * btn-banner-search ...... botón de la lupa.
//       * input-banner-search .... campo de texto de búsqueda.
//       * visor-search-dropdown .. lista desplegable de resultados.
//       * banner-search-container  contenedor del buscador (para detectar clics fuera).
//       * scale-text ............. texto de la escala en metros/kilómetros.
//       * compass-icon ........... imagen de la brújula (su contenedor padre recibe el clic para resetNorth).
//   - Iconos UI: ui-icons/fi-rr-trash.svg, ui-icons/fi-rr-map-marker-plus.svg, ui-icons/fi-rr-check.svg.
//
// Puntos críticos / parámetros ajustables:
//   - Búsqueda restringida a España ('countrycodes=es') y máximo 8 resultados ('limit=8') por defecto.
//   - Retardo de escritura (1000 ms) y mínimo de caracteres (4 en escritura, 3 con Enter) en el listener:
//     respetar los límites de peticiones de Nominatim (máx. 1 req/s).
//   - Umbral de duplicados al guardar como POI: 25 metros con mismo nombre (o < 10 m en el mismo punto).
//   - Escala aproximada para una barra visual de 60 px ('resolution * 60') en updateMapMetrics().
// ------------------------------------------------------------------

// API compartida de geocodificación Nominatim (reutilizada por el banner superior y PoiManager)
window.OtroMundoGeocoder = {
    async search(query, limit = 8) {
        const clean = String(query || '').trim();
        if (clean.length < 3) return [];

        const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(clean)}&format=jsonv2&limit=${limit}&countrycodes=es`;
        // Nota: los navegadores no permiten fijar 'User-Agent' en fetch; Nominatim identifica la app por el Referer.
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();

        // Asigna un zoom adecuado a la escala del elemento encontrado (limitado a máx. 14 para puntos locales)
        return data.map(item => {
            let targetZoom = 14; // máx. 14 para puntos locales
            const classType = item.class;
            const type = item.type;

            if (classType === 'boundary' || type === 'administrative' || type === 'city' || type === 'town') {
                targetZoom = 13;
            } else if (type === 'peak' || classType === 'natural' || type === 'volcano') {
                targetZoom = 12.5;
            }

            const shortName = (item.display_name || '').split(',')[0].trim() || item.display_name;
            // Identificador OSM (node/way/relation + id): permite enriquecer el POI más tarde desde la API de OSM
            const osmUid = /^(node|way|relation)$/.test(String(item.osm_type)) && /^\d+$/.test(String(item.osm_id))
                ? `${item.osm_type}/${item.osm_id}` : '';
            return {
                name: item.display_name,
                shortName,
                lon: parseFloat(item.lon),
                lat: parseFloat(item.lat),
                zoom: targetZoom,
                osmClass: classType || '',
                osmType: type || '',
                osmUid
            };
        }).filter(r => !isNaN(r.lon) && !isNaN(r.lat));
    }
};

document.addEventListener('DOMContentLoaded', () => {
    // ------------------------------------------------------------------
    // SECCIÓN A: Referencias DOM y estado interno del buscador
    //   searchTimeout ..... temporizador de debounce (1 s) para evitar peticiones por cada tecla.
    //   searchMarker ...... instancia de maplibregl.Marker del lugar buscado activo.
    //   searchPopup ....... instancia de maplibregl.Popup asociada al marcador.
    //   activePlaceCoords . coordenadas [lon, lat] del lugar seleccionado (para calcular proximidad).
    // ------------------------------------------------------------------
    const btnBannerSearch = document.getElementById('btn-banner-search');
    const inputBannerSearch = document.getElementById('input-banner-search');
    const searchResultsDropdown = document.getElementById('visor-search-dropdown');
    const scaleText = document.getElementById('scale-text');
    const compassIcon = document.getElementById('compass-icon');
    
    let searchTimeout = null;
    let searchMarker = null; 
    let searchPopup = null;  
    let activePlaceCoords = null; 

    // ------------------------------------------------------------------
    // SECCIÓN A2: Equivalencia OSM -> icono POI y guardado rápido sin duplicados
    // ------------------------------------------------------------------
    // POI "comodín" global: se usa cuando ni el tag 'type' ni la clase 'class' tienen icono propio.
    const DEFAULT_POI_META = {
        category: 'general',
        customIcon: 'pois_otromundo/generic.svg',
        customColor: '#00e5ff',
        customLabel: 'Punto de Interés'
    };
    
    // Respaldo por carpeta/clase OSM cuando el tag concreto (osmType) no tiene icono específico.
    const CLASS_GENERIC_ICONS = {
        amenity: { icon: 'pois_otromundo/amenity/amenity.svg', color: '#ffab40', label: 'Servicio / Equipamiento' },
        barrier: { icon: 'pois_otromundo/barrier/barrier.svg', color: '#ff3b30', label: 'Barrera / Paso' },
        highway: { icon: 'pois_otromundo/highway/highway.svg', color: '#ffea00', label: 'Vía / Camino' },
        historic: { icon: 'pois_otromundo/historic/historic.svg', color: '#d500f9', label: 'Lugar Histórico' },
        man_made: { icon: 'pois_otromundo/man_made/man_made.svg', color: '#b0bec5', label: 'Infraestructura' },
        natural: { icon: 'pois_otromundo/natural/natural.svg', color: '#00e676', label: 'Elemento Natural' },
        shop: { icon: 'pois_otromundo/shop/shop.svg', color: '#ff4081', label: 'Comercio / Tienda' },
        tourism: { icon: 'pois_otromundo/tourism/tourism.svg', color: '#00e5ff', label: 'Punto Turístico' }
    };
    
    // Equivalencia tipo OSM -> icono del catálogo de PoiManager (específico -> clase -> generic.svg).
    function resolveOsmPoiMeta(osmClass, osmType) {
        const cls = String(osmClass || '').toLowerCase();
        const type = String(osmType || '').toLowerCase();
        
        const rules = [
            // Natural
            { match: () => type === 'peak', category: 'peak', icon: 'pois_otromundo/natural/peak.svg', color: '#00e676', label: 'Cima / Pico' },
            { match: () => type === 'volcano', category: 'peak', icon: 'pois_otromundo/natural/volcano.svg', color: '#00e676', label: 'Volcán' },
            { match: () => type === 'saddle' || type === 'mountain_pass', category: 'peak', icon: 'pois_otromundo/natural/saddle.svg', color: '#00e676', label: 'Collado / Portillo' },
            { match: () => type === 'spring', category: 'water', icon: 'pois_otromundo/natural/spring.svg', color: '#00b0ff', label: 'Manantial / Naciente' },
            { match: () => type === 'waterfall', category: 'general', icon: 'pois_otromundo/natural/waterfall.svg', color: '#00e676', label: 'Cascada / Salto' },
            { match: () => type === 'cave_entrance' || type === 'cave', category: 'general', icon: 'pois_otromundo/natural/cave.svg', color: '#00e676', label: 'Cueva / Sima' },
            { match: () => type === 'water' || type === 'lake' || type === 'pond' || type === 'reservoir' || type === 'lagoon' || type === 'wetland', category: 'water', icon: 'pois_otromundo/natural/agua.svg', color: '#00b0ff', label: 'Agua / Lámina de Agua' },
            { match: () => type === 'tree' || type === 'wood' || type === 'forest', category: 'general', icon: 'pois_otromundo/natural/arbol.svg', color: '#00e676', label: 'Árbol Singular / Arboleda' },
            { match: () => type === 'bird_hide' || type === 'birdwatching', category: 'general', icon: 'pois_otromundo/natural/ave.svg', color: '#00e676', label: 'Observación de Aves' },
            { match: () => type === 'wildlife_hide' || type === 'animal_shelter', category: 'general', icon: 'pois_otromundo/natural/fauna.svg', color: '#00e676', label: 'Fauna / Avistamiento' },
            { match: () => type === 'scrub' || type === 'heath' || type === 'grassland' || type === 'garden' || type === 'botanical_garden', category: 'general', icon: 'pois_otromundo/natural/flora.svg', color: '#00e676', label: 'Flora / Botánica' },
            
            // Tourism
            { match: () => type === 'alpine_hut', category: 'shelter', icon: 'pois_otromundo/tourism/alpinehut.svg', color: '#00e5ff', label: 'Refugio Guardado' },
            { match: () => type === 'wilderness_hut' || type === 'shelter', category: 'shelter', icon: 'pois_otromundo/tourism/wilderness_hut.svg', color: '#00e5ff', label: 'Refugio Libre / Vivac' },
            { match: () => type === 'camp_site' || type === 'camping', category: 'general', icon: 'pois_otromundo/tourism/camping.svg', color: '#00e5ff', label: 'Camping / Acampada' },
            { match: () => type === 'picnic_site' || type === 'picnic_table', category: 'general', icon: 'pois_otromundo/tourism/picnic.svg', color: '#00e5ff', label: 'Área de Picnic' },
            { match: () => type === 'viewpoint', category: 'viewpoint', icon: 'pois_otromundo/tourism/viewpoint.svg', color: '#00e5ff', label: 'Mirador' },
            { match: () => type === 'guidepost' || type === 'information', category: 'general', icon: 'pois_otromundo/tourism/guidepost.svg', color: '#00e5ff', label: 'Poste Indicador' },
            { match: () => type === 'camera' || type === 'photo_spot' || type === 'webcam', category: 'general', icon: 'pois_otromundo/tourism/cam.svg', color: '#00e5ff', label: 'Cámara / Punto Fotográfico' },
            { match: () => type === 'hotel' || type === 'hostel' || type === 'guest_house', category: 'general', icon: 'pois_otromundo/tourism/hotel.svg', color: '#00e5ff', label: 'Hotel / Alojamiento' },
            { match: () => type === 'caravan_site', category: 'general', icon: 'pois_otromundo/tourism/caravan_park.svg', color: '#00e5ff', label: 'Área Autocaravanas' },
            { match: () => type === 'museum', category: 'general', icon: 'pois_otromundo/tourism/museum.svg', color: '#00e5ff', label: 'Museo' },
            
            // Amenity
            { match: () => type === 'drinking_water' || type === 'fountain', category: 'water', icon: 'pois_otromundo/amenity/drinking_water.svg', color: '#00b0ff', label: 'Agua Potable' },
            { match: () => type === 'restaurant' || type === 'cafe' || type === 'bar' || type === 'pub', category: 'general', icon: 'pois_otromundo/amenity/restaurant.svg', color: '#ffab40', label: 'Restaurante / Comida' },
            { match: () => type === 'bench', category: 'general', icon: 'pois_otromundo/amenity/bench.svg', color: '#ffab40', label: 'Banco / Descanso' },
            { match: () => type === 'bicycle_repair_station', category: 'general', icon: 'pois_otromundo/amenity/bicycle_repair_station.svg', color: '#ffab40', label: 'Taller Bici' },
            { match: () => type === 'charging_station', category: 'general', icon: 'pois_otromundo/amenity/charging_station.svg', color: '#ffab40', label: 'Punto de Carga' },
            { match: () => type === 'fuel', category: 'general', icon: 'pois_otromundo/amenity/fuel.svg', color: '#ffab40', label: 'Gasolinera' },
            { match: () => type === 'hospital' || type === 'clinic', category: 'general', icon: 'pois_otromundo/amenity/hospital.svg', color: '#ffab40', label: 'Hospital / Urgencias' },
            { match: () => type === 'pharmacy', category: 'general', icon: 'pois_otromundo/amenity/pharmacy.svg', color: '#ffab40', label: 'Farmacia' },
            { match: () => type === 'police', category: 'general', icon: 'pois_otromundo/amenity/police.svg', color: '#ffab40', label: 'Policía / Guardia' },
            { match: () => type === 'fire_station', category: 'general', icon: 'pois_otromundo/amenity/firestation.svg', color: '#ffab40', label: 'Bomberos' },
            { match: () => type === 'toilets', category: 'general', icon: 'pois_otromundo/amenity/toilets.svg', color: '#ffab40', label: 'Aseos / WC' },
            
            // Historic
            { match: () => type === 'castle' || type === 'fort' || type === 'fortress' || type === 'ruins', category: 'general', icon: 'pois_otromundo/historic/castle.svg', color: '#d500f9', label: 'Castillo / Fortaleza' },
            { match: () => type === 'archaeological_site', category: 'general', icon: 'pois_otromundo/historic/archaeological_site.svg', color: '#d500f9', label: 'Yacimiento Arqueológico' },
            { match: () => type === 'monument' || type === 'memorial', category: 'general', icon: 'pois_otromundo/historic/monument.svg', color: '#d500f9', label: 'Monumento' },
            { match: () => type === 'shrine' || type === 'wayside_shrine', category: 'general', icon: 'pois_otromundo/historic/shrine.svg', color: '#d500f9', label: 'Ermita / Santuario' },
            
            // Barrier / Highway / Man_made / Shop
            { match: () => type === 'gate' || type === 'kissing_gate' || type === 'lift_gate', category: 'danger', icon: 'pois_otromundo/barrier/gate.svg', color: '#ff3b30', label: 'Cancilla / Puerta' },
            { match: () => type === 'ford', category: 'general', icon: 'pois_otromundo/highway/ford.svg', color: '#ffea00', label: 'Vado de Río' },
            { match: () => type === 'bus_stop', category: 'general', icon: 'pois_otromundo/highway/bus_stop.svg', color: '#ffea00', label: 'Parada de Bus' },
            { match: () => type === 'wayside_cross' || type === 'cross', category: 'general', icon: 'pois_otromundo/man_made/cross.svg', color: '#b0bec5', label: 'Cruz / Cima' },
            { match: () => type === 'tower' || type === 'watchtower', category: 'general', icon: 'pois_otromundo/man_made/tower_defensive.svg', color: '#b0bec5', label: 'Torre / Atalaya' },
            { match: () => type === 'lighthouse', category: 'general', icon: 'pois_otromundo/man_made/lighthouse.svg', color: '#b0bec5', label: 'Faro' },
            { match: () => type === 'windmill', category: 'general', icon: 'pois_otromundo/man_made/windmill.svg', color: '#b0bec5', label: 'Molino de Viento' },
            { match: () => type === 'watermill', category: 'general', icon: 'pois_otromundo/man_made/watermill.svg', color: '#b0bec5', label: 'Molino de Agua' },
            { match: () => type === 'supermarket' || type === 'convenience', category: 'general', icon: 'pois_otromundo/shop/supermarket.svg', color: '#ff4081', label: 'Supermercado / Víveres' },
            { match: () => type === 'bicycle', category: 'general', icon: 'pois_otromundo/shop/bicycle.svg', color: '#ff4081', label: 'Tienda de Bicis' },
            { match: () => type === 'outdoor', category: 'general', icon: 'pois_otromundo/shop/outdoor.svg', color: '#ff4081', label: 'Tienda de Montaña' }
        ];
        
        const matched = rules.find(r => r.match());
        if (matched) {
            return {
                category: matched.category,
                customIcon: matched.icon,
                customColor: matched.color,
                customLabel: matched.label
            };
        }
        
        const classFallback = CLASS_GENERIC_ICONS[cls];
        if (classFallback) {
            return {
                category: 'general',
                customIcon: classFallback.icon,
                customColor: classFallback.color,
                customLabel: classFallback.label
            };
        }
        
        return { ...DEFAULT_POI_META };
    }

    function distanceMetersApprox(lon1, lat1, lon2, lat2) {
        const dLat = (lat2 - lat1) * 111320;
        const dLon = (lon2 - lon1) * 111320 * Math.cos(((lat1 + lat2) * 0.5) * Math.PI / 180);
        return Math.hypot(dLat, dLon);
    }

    function findNearbyDuplicatePoi(place) {
        const manager = window.PoiManager;
        if (!manager || !Array.isArray(manager.pois)) return null;

        const targetName = String(place.shortName || place.name || '').trim().toLowerCase();
        return manager.pois.find(p => {
            if (!Array.isArray(p.coords) || p.coords.length < 2) return false;
            const dist = distanceMetersApprox(p.coords[0], p.coords[1], place.lon, place.lat);
            const existingName = String(p.name || '').trim().toLowerCase();
            return (dist <= 25 && existingName === targetName) || dist <= 10;
        }) || null;
    }

    // El estado "guardado" se calcula SIEMPRE contra los POIs reales (sin marca persistente en el resultado),
    // para que el ✓ desaparezca si el POI se borra después en el gestor.
    function isPlaceSavedAsPoi(place) {
        return Boolean(findNearbyDuplicatePoi(place));
    }

    function savePlaceAsPoi(place) {
        const manager = window.PoiManager;
        if (!manager || typeof manager.createPoi !== 'function') {
            window.RoutePlanner?.showToast?.('Gestor de POIs no disponible');
            return { ok: false, reason: 'unavailable' };
        }

        const existing = findNearbyDuplicatePoi(place);
        if (existing) {
            window.RoutePlanner?.showToast?.(`"${existing.name}" ya está guardado en POIs`);
            return { ok: false, reason: 'duplicate', poi: existing };
        }

        const title = String(place.shortName || place.name || 'POI').trim();
        const meta = resolveOsmPoiMeta(place.osmClass, place.osmType);
        const created = manager.createPoi([place.lon, place.lat], {
            name: title,
            description: place.name && place.name !== title ? place.name : '',
            ...meta
        });

        if (place.osmUid) {
            created.osmId = place.osmUid; // habilita "Enriquecer con OSM" y la insignia OSM en la lista de POIs
            if (typeof manager.saveToStorage === 'function') manager.saveToStorage();
            if (typeof manager.refreshDrawerListIfActive === 'function') manager.refreshDrawerListIfActive();
        }

        window.RoutePlanner?.showToast?.(`POI "${created.name}" guardado`);
        return { ok: true, poi: created };
    }

    function applySaveBtnSavedStyle(btn) {
        if (!btn) return;
        btn.dataset.saved = 'true';
        btn.title = 'Guardado en POIs';
        btn.style.background = 'rgba(0, 230, 118, 0.16)';
        btn.style.borderColor = '#00e676';
        btn.style.color = '#00e676';
        btn.innerHTML = '✓';
    }

    // Nombre de ruta sugerido: al elegir un lugar en el buscador del banner, si se está empezando una ruta nueva
    // (sin puntos), el nombre del lugar pasa a planner.routeName (por defecto del archivo exportado).
    // Nunca pisa un nombre escrito a mano, ni el de una ruta importada, ni se aplica con una ruta ya empezada.
    // Si el nombre actual es el que puso este mismo buscador, una búsqueda nueva lo actualiza.
    let lastSuggestedRouteName = '';
    function suggestRouteName(place) {
        const pl = window.RoutePlanner;
        if (!pl || typeof pl.setAutoRouteName !== 'function') return;
        if (pl.isCustomRouteName) return;
        if (Array.isArray(pl.points) && pl.points.length > 0) return;
        const current = String(pl.routeName || '');
        if (current && current !== lastSuggestedRouteName) return;
        const name = String(place.shortName || place.name || '').trim();
        if (!name) return;
        if (pl.setAutoRouteName(name) !== false) lastSuggestedRouteName = String(pl.routeName || '');
    }

    // ------------------------------------------------------------------
    // SECCIÓN B: Eventos de la barra de búsqueda
    // ------------------------------------------------------------------
    // Si los elementos de búsqueda están listos, inicializamos
    if (btnBannerSearch && inputBannerSearch && searchResultsDropdown) {
        // 1. Alternar expansión del input de búsqueda al pulsar la lupa.
        //    Al cerrar se oculta el desplegable y se limpia el texto introducido.
        btnBannerSearch.addEventListener('click', (e) => {
            e.stopPropagation();
            inputBannerSearch.classList.toggle('hidden');
            if (!inputBannerSearch.classList.contains('hidden')) {
                inputBannerSearch.focus();
            } else {
                searchResultsDropdown.classList.add('hidden');
                inputBannerSearch.value = '';
            }
        });

        // 2. Escuchar la entrada de texto adaptada a las políticas de Nominatim (Mín. 4 caracteres y 1s de retardo)
        inputBannerSearch.addEventListener('input', (e) => {
            const query = e.target.value.trim();
            clearTimeout(searchTimeout);

            if (query.length < 4) {
                searchResultsDropdown.classList.add('hidden');
                searchResultsDropdown.innerHTML = '';
                return;
            }

            searchTimeout = setTimeout(() => {
                executeNominatimSearch(query);
            }, 1000);
        });

        // 3. Capturar Enter en el teclado táctil móvil o físico (cancela la espera y busca al instante)
        inputBannerSearch.addEventListener('keyup', (e) => {
            if (e.key === 'Enter') {
                const query = inputBannerSearch.value.trim();
                // Con Enter se permiten 3 caracteres (p. ej. "Oña", "Ibi"); la búsqueda automática sigue pidiendo 4.
                if (query.length >= 3) {
                    clearTimeout(searchTimeout);
                    executeNominatimSearch(query);
                    inputBannerSearch.blur(); 
                }
            }
        });
    }

    // ------------------------------------------------------------------
    // SECCIÓN C: Consulta a Nominatim y renderizado de resultados
    // ------------------------------------------------------------------
    // searchSeq: número de la última búsqueda lanzada; si una respuesta lenta llega después de otra más
    // reciente, se descarta para que no pise los resultados actuales.
    let searchSeq = 0;
    async function executeNominatimSearch(query) {
        if (!searchResultsDropdown) return;
        const reqId = ++searchSeq;
        searchResultsDropdown.innerHTML = `<div class="search-result-item" style="color: #eab308; padding: 12px; background: #121212;">Buscando en Nominatim...</div>`;
        searchResultsDropdown.classList.remove('hidden');

        try {
            const results = await window.OtroMundoGeocoder.search(query, 8);
            if (reqId !== searchSeq) return;
            renderSearchResults(results);
        } catch (error) {
            if (reqId !== searchSeq) return;
            console.error("Error en Nominatim:", error);
            if (searchResultsDropdown) {
                searchResultsDropdown.innerHTML = `<div class="search-result-item" style="color: #dc2626; padding: 12px; background: #121212;">Error de conexión con Nominatim</div>`;
                searchResultsDropdown.classList.remove('hidden');
            }
        }
    }

    // Vuela al lugar y coloca el marcador rojo temporal con su popup (guardar como POI / borrar).
    // Reutilizable desde otros módulos (window.OtroMundoGeocoder.focusPlace). opts.onSaved(res) se llama
    // cuando el lugar se guarda como POI desde el popup (para que quien llama actualice su botón).
    function focusPlace(place, opts = {}) {
        if (typeof map === 'undefined' || !map.flyTo) return;
        activePlaceCoords = [place.lon, place.lat];

        map.flyTo({
            center: activePlaceCoords,
            zoom: place.zoom,
            duration: 2000
        });

        // Limpia marcador y popup de búsquedas previas antes de crear los nuevos
        if (searchMarker) searchMarker.remove();
        if (searchPopup) searchPopup.remove();

        // Pin circular rojo con borde blanco
        const el = document.createElement('div');
        el.className = 'search-marker-pin';
        el.style.width = '20px';
        el.style.height = '20px';
        el.style.backgroundColor = '#dc2626';
        el.style.border = '2px solid #ffffff';
        el.style.borderRadius = '50%';
        el.style.boxShadow = '0 0 10px rgba(0,0,0,0.5)';
        el.style.cursor = 'pointer';

        // Píldora oscura flotante con el nombre del lugar, botón guardar como POI y botón borrar marcador
        const popupContent = document.createElement('div');
        popupContent.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 8px; background: rgba(18, 18, 18, 0.95); backdrop-filter: blur(8px); color: #ffffff; padding: 6px 10px 6px 14px; border-radius: 9999px; font-family: sans-serif; font-size: 13px; max-width: 300px; border: 1px solid rgba(255, 255, 255, 0.15); box-shadow: 0 4px 12px rgba(0,0,0,0.4);";
        
        const textSpan = document.createElement('span');
        textSpan.style.cssText = "overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; flex: 1; min-width: 0;";
        textSpan.textContent = place.shortName || place.name;
        textSpan.title = place.name;

        const savePopupBtn = document.createElement('button');
        savePopupBtn.type = 'button';
        savePopupBtn.style.cssText = "background: rgba(0, 229, 255, 0.14); border: 1px solid rgba(0, 229, 255, 0.45); color: #00e5ff; cursor: pointer; width: 26px; height: 26px; display: flex; align-items: center; justify-content: center; border-radius: 50%; flex-shrink: 0; font-size: 13px; font-weight: bold; padding: 0;";
        savePopupBtn.title = "Guardar como POI";
        savePopupBtn.innerHTML = `<img src="ui-icons/fi-rr-map-marker-plus.svg" style="width: 14px; height: 14px; display: block; filter: brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg);" alt="Guardar POI">`;

        if (isPlaceSavedAsPoi(place)) {
            applySaveBtnSavedStyle(savePopupBtn);
        }

        savePopupBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const res = savePlaceAsPoi(place);
            if (res.ok || res.reason === 'duplicate') {
                applySaveBtnSavedStyle(savePopupBtn);
                if (typeof opts.onSaved === 'function') opts.onSaved(res);
                // Al convertir el pin temporal en POI, se retira el marcador rojo para no solapar iconos
                if (res.ok) {
                    if (searchMarker) { searchMarker.remove(); searchMarker = null; }
                    if (searchPopup) { searchPopup.remove(); searchPopup = null; }
                    activePlaceCoords = null;
                }
            }
        });

        const trashBtn = document.createElement('button');
        trashBtn.type = 'button';
        trashBtn.style.cssText = "background: transparent; border: none; cursor: pointer; padding: 4px; display: flex; align-items: center; justify-content: center; border-radius: 50%; flex-shrink: 0;";
        trashBtn.innerHTML = `<img src="ui-icons/fi-rr-trash.svg" style="width: 16px; height: 16px; display: block; filter: brightness(0) saturate(100%) invert(43%) sepia(93%) saturate(1352%) hue-rotate(334deg);" alt="Borrar">`;
        trashBtn.title = "Borrar marcador";

        trashBtn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            if (searchMarker) { searchMarker.remove(); searchMarker = null; }
            if (searchPopup) { searchPopup.remove(); searchPopup = null; }
            activePlaceCoords = null;
        });

        popupContent.appendChild(textSpan);
        popupContent.appendChild(savePopupBtn);
        popupContent.appendChild(trashBtn);

        searchPopup = new maplibregl.Popup({
            closeButton: false,
            closeOnClick: false,
            offset: 25
        }).setDOMContent(popupContent);

        searchMarker = new maplibregl.Marker(el)
            .setLngLat(activePlaceCoords)
            .setPopup(searchPopup)
            .addTo(map);

        searchMarker.togglePopup();

        // Permite abrir/cerrar manualmente el popup tocando el marcador rojo
        el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            searchMarker.togglePopup();
        });
    }

    // Dibuja la lista de resultados en el desplegable. Cada fila permite:
    //   - Pulsar el texto para volar al lugar y abrir el marcador temporal con su popup.
    //   - Pulsar el botón "+ POI" para guardarlo directamente como POI sin salir de la lista.
    function renderSearchResults(results) {
        if (!searchResultsDropdown) return;
        searchResultsDropdown.innerHTML = '';
        searchResultsDropdown.classList.remove('hidden');

        if (!results || results.length === 0) {
            searchResultsDropdown.innerHTML = '<div class="search-result-item" style="color: #9ca3af; padding: 12px; background: #121212;">No se encontraron resultados</div>';
            return;
        }

        results.forEach(place => {
            const row = document.createElement('div');
            row.className = 'search-result-item';
            row.style.cssText = 'display: flex; align-items: center; justify-content: space-between; gap: 8px;';

            const labelSpan = document.createElement('span');
            labelSpan.textContent = place.name;
            labelSpan.style.cssText = 'flex: 1; min-width: 0;';

            const saveRowBtn = document.createElement('button');
            saveRowBtn.type = 'button';
            saveRowBtn.title = 'Guardar como POI';
            saveRowBtn.style.cssText = 'flex-shrink: 0; background: rgba(0, 229, 255, 0.14); border: 1px solid rgba(0, 229, 255, 0.45); color: #00e5ff; border-radius: 7px; padding: 3px 7px; font-size: 11px; font-weight: 700; cursor: pointer; line-height: 1.2;';
            saveRowBtn.textContent = '+ POI';

            if (isPlaceSavedAsPoi(place)) {
                applySaveBtnSavedStyle(saveRowBtn);
            }

            saveRowBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const res = savePlaceAsPoi(place);
                if (res.ok || res.reason === 'duplicate') {
                    applySaveBtnSavedStyle(saveRowBtn);
                }
            });

            row.appendChild(labelSpan);
            row.appendChild(saveRowBtn);

            row.addEventListener('click', () => {
                suggestRouteName(place);
                focusPlace(place, { onSaved: () => applySaveBtnSavedStyle(saveRowBtn) });

                searchResultsDropdown.classList.add('hidden');
                if (inputBannerSearch) {
                    inputBannerSearch.classList.add('hidden');
                    inputBannerSearch.value = place.name;
                }
            });
            
            searchResultsDropdown.appendChild(row);
        });
    }

    // API pública para reutilizar el mismo comportamiento desde otros módulos (p. ej. el buscador del gestor de POIs).
    Object.assign(window.OtroMundoGeocoder, {
        savePlaceAsPoi,
        isPlaceSavedAsPoi,
        applySaveBtnSavedStyle,
        focusPlace
    });

    // Cerrar el desplegable al hacer clic fuera del contenedor del buscador
    document.addEventListener('click', (e) => {
        const searchContainer = document.getElementById('banner-search-container') || (btnBannerSearch ? btnBannerSearch.parentElement : null);
        if (searchContainer && !searchContainer.contains(e.target) && searchResultsDropdown && !searchResultsDropdown.contains(e.target)) {
            searchResultsDropdown.classList.add('hidden');
            // Si el campo está vacío, se recoge también para no ocupar espacio en el banner.
            if (inputBannerSearch && !inputBannerSearch.value.trim()) inputBannerSearch.classList.add('hidden');
        }
    });

    // ==========================================
    // INTEGRACIÓN BRÚJULA, ESCALA Y CONTROL DE POPUP
    // ==========================================
    // ------------------------------------------------------------------
    // SECCIÓN D: Brújula, cálculo de escala y visibilidad automática del popup
    // ------------------------------------------------------------------
    if (typeof map !== 'undefined') {
        map.on('load', updateMapMetrics);
        map.on('move', () => {
            updateMapMetrics();
            checkPopupVisibilityByCenter();
        });
        map.on('zoom', updateMapMetrics);

        // Al pulsar la brújula del banner superior se orienta el mapa al Norte (bearing = 0)
        if (compassIcon && compassIcon.parentElement) {
            compassIcon.parentElement.addEventListener('click', () => {
                map.resetNorth({ duration: 1000 });
            });
        }
    }

    // Oculta el popup del marcador de búsqueda cuando el centro del mapa se aleja más allá de un umbral
    // proporcional al nivel de zoom actual, y lo vuelve a mostrar al acercar el centro al marcador.
    function checkPopupVisibilityByCenter() {
        if (!searchMarker || !searchPopup || !activePlaceCoords) return;

        const mapCenter = map.getCenter();
        const distance = Math.hypot(mapCenter.lng - activePlaceCoords[0], mapCenter.lat - activePlaceCoords[1]);
        const threshold = 0.015 / Math.pow(2, map.getZoom() - 10); 

        const isVisible = searchPopup.isOpen();
        if (distance > threshold && isVisible) {
            searchPopup.remove(); 
        } else if (distance <= threshold && !isVisible && searchMarker) {
            searchPopup.addTo(map); 
        }
    }

    // Actualiza la rotación del icono de la brújula (-bearing) y recalcula la escala en metros/km
    // usando la resolución Web Mercator en la latitud del centro del mapa para una referencia de 60 px.
    function updateMapMetrics() {
        if (!map) return;

        const bearing = map.getBearing();
        if (compassIcon) {
            compassIcon.style.transform = `rotate(${-bearing}deg)`;
        }

        if (scaleText) {
            const center = map.getCenter();
            const zoom = map.getZoom();
            const resolution = (156543.03392 * Math.cos(center.lat * Math.PI / 180)) / Math.pow(2, zoom);
            const scaleMeters = resolution * 60; 

            if (scaleMeters >= 1000) {
                scaleText.textContent = (scaleMeters / 1000).toFixed(1) + ' km';
            } else {
                scaleText.textContent = Math.round(scaleMeters) + ' m';
            }
        }
    }
});