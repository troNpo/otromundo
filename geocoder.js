// ==========================================
// MÓDULO DE ORIENTACIÓN Y GEOCODIFICACIÓN NOMINATIM (OSM)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este archivo gestiona tres funciones del banner superior (top-left-banner) y expone
// una interfaz compartida de geocodificación para el módulo de POIs:
//   1. API compartida window.OtroMundoGeocoder.search(query, limit) para consultas a Nominatim.
//   2. Buscador de lugares mediante la API pública de Nominatim (OpenStreetMap).
//   3. Marcador rojo de destino y popup con botón para eliminarlo (ocultación automática al alejarse).
//   4. Brújula interactiva (rotación en tiempo real + restauración al Norte) y barra de escala numérica.
//
// Flujo de uso:
//   - Al pulsar la lupa ('btn-banner-search') se despliega el campo de texto ('input-banner-search').
//   - Al escribir >= 4 caracteres, espera 1000 ms (debounce) para cumplir la política de uso de Nominatim
//     y lanza executeNominatimSearch(query). También se puede lanzar inmediatamente con 'Enter'.
//   - Al elegir un resultado en 'visor-search-dropdown', vuela al punto (map.flyTo), coloca un marcador
//     con popup y cierra el desplegable.
//   - Al mover o hacer zoom en el mapa se actualizan la brújula, la escala y la visibilidad del popup.
//
// Dependencias externas:
//   - map / maplibregl: instancia global del mapa (creada en app-planner.js) y librería MapLibre GL.
//     NOTA: en index.html, geocoder.js se carga antes que app-planner.js; funciona porque todo el código
//     está envuelto en 'DOMContentLoaded' y comprobado con 'typeof map !== "undefined"'.
//   - HTML (index.html):
//       * btn-banner-search ...... botón de la lupa.
//       * input-banner-search .... campo de texto de búsqueda.
//       * visor-search-dropdown .. lista desplegable de resultados.
//       * banner-search-container  contenedor del buscador (para detectar clics fuera).
//       * scale-text ............. texto de la escala en metros/kilómetros.
//       * compass-icon ........... imagen de la brújula (su contenedor padre recibe el clic para resetNorth).
//   - Icono: ui-icons/fi-rr-trash.svg (botón de borrar marcador dentro del popup).
//
// Puntos críticos / parámetros ajustables:
//   - Búsqueda restringida a España ('countrycodes=es') y máximo 8 resultados ('limit=8') por defecto.
//   - Retardo de escritura (1000 ms) y mínimo de caracteres (4) en el listener 'input': respetar los
//     límites de peticiones de Nominatim (máx. 1 req/s).
//   - Escala aproximada para una barra visual de 60 px ('resolution * 60') en updateMapMetrics().
// ------------------------------------------------------------------

// API compartida de geocodificación Nominatim (reutilizada por el banner superior y PoiManager)
window.OtroMundoGeocoder = {
    async search(query, limit = 8) {
        const clean = String(query || '').trim();
        if (clean.length < 3) return [];

        const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(clean)}&format=jsonv2&limit=${limit}&countrycodes=es`;
        const response = await fetch(url, {
            headers: { 'User-Agent': 'Xpain-Maps-App' }
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();

        // Asigna un zoom adecuado a la escala del elemento encontrado (limitado a máx. 14 para puntos locales)
        return data.map(item => {
            let targetZoom = 15;
            const classType = item.class;
            const type = item.type;

            if (classType === 'boundary' || type === 'administrative' || type === 'city' || type === 'town') {
                targetZoom = 13;
            } else if (type === 'peak' || classType === 'natural' || type === 'volcano') {
                targetZoom = 12.5;
            } else if (targetZoom > 14) {
                targetZoom = 14;
            }

            const shortName = (item.display_name || '').split(',')[0].trim() || item.display_name;
            return {
                name: item.display_name,
                shortName,
                lon: parseFloat(item.lon),
                lat: parseFloat(item.lat),
                zoom: targetZoom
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
                if (query.length >= 4) {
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
    async function executeNominatimSearch(query) {
        if (!searchResultsDropdown) return;
        searchResultsDropdown.innerHTML = `<div class="search-result-item" style="color: #eab308; padding: 12px; background: #121212;">Buscando en Nominatim...</div>`;
        searchResultsDropdown.classList.remove('hidden');

        try {
            const results = await window.OtroMundoGeocoder.search(query, 8);
            renderSearchResults(results);
        } catch (error) {
            console.error("Error en Nominatim:", error);
            if (searchResultsDropdown) {
                searchResultsDropdown.innerHTML = `<div class="search-result-item" style="color: #dc2626; padding: 12px; background: #121212;">Error de conexión con Nominatim</div>`;
                searchResultsDropdown.classList.remove('hidden');
            }
        }
    }

    // Dibuja la lista de resultados en el desplegable. Al hacer clic en un resultado:
    //   1. Centra el mapa con animación (map.flyTo).
    //   2. Reemplaza el marcador y popup anteriores por uno nuevo con botón de borrado (papelera).
    //   3. Oculta el desplegable y el input, dejando el nombre seleccionado como valor del campo.
    function renderSearchResults(results) {
        if (!searchResultsDropdown) return;
        searchResultsDropdown.innerHTML = '';
        searchResultsDropdown.classList.remove('hidden');

        if (!results || results.length === 0) {
            searchResultsDropdown.innerHTML = '<div class="search-result-item" style="color: #9ca3af; padding: 12px; background: #121212;">No se encontraron resultados</div>';
            return;
        }

        results.forEach(place => {
            const div = document.createElement('div');
            div.className = 'search-result-item';
            div.textContent = place.name;
            
            div.addEventListener('click', () => {
                if (typeof map !== 'undefined' && map.flyTo) {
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

                    // Píldora oscura flotante con el nombre del lugar y botón para eliminar el marcador
                    const popupContent = document.createElement('div');
                    popupContent.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 12px; background: rgba(18, 18, 18, 0.95); backdrop-filter: blur(8px); color: #ffffff; padding: 6px 12px 6px 14px; border-radius: 9999px; font-family: sans-serif; font-size: 13px; max-width: 280px; border: 1px solid rgba(255, 255, 255, 0.15); box-shadow: 0 4px 12px rgba(0,0,0,0.4);";
                    
                    const textSpan = document.createElement('span');
                    textSpan.style.cssText = "overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500;";
                    textSpan.textContent = place.name;
                    textSpan.title = place.name;

                    const trashBtn = document.createElement('button');
                    trashBtn.style.cssText = "background: transparent; border: none; cursor: pointer; padding: 4px; display: flex; align-items: center; justify-content: center; border-radius: 50%;";
                    trashBtn.innerHTML = `<img src="ui-icons/fi-rr-trash.svg" style="width: 16px; height: 16px; display: block;" alt="Borrar">`;
                    trashBtn.title = "Borrar marcador";

                    trashBtn.addEventListener('click', (ev) => {
                        ev.stopPropagation();
                        if (searchMarker) { searchMarker.remove(); searchMarker = null; }
                        if (searchPopup) { searchPopup.remove(); searchPopup = null; }
                        activePlaceCoords = null;
                    });

                    popupContent.appendChild(textSpan);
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

                searchResultsDropdown.classList.add('hidden');
                if (inputBannerSearch) {
                    inputBannerSearch.classList.add('hidden');
                    inputBannerSearch.value = place.name;
                }
            });
            
            searchResultsDropdown.appendChild(div);
        });
    }

    // Cerrar el desplegable al hacer clic fuera del contenedor del buscador
    document.addEventListener('click', (e) => {
        const searchContainer = document.getElementById('banner-search-container') || (btnBannerSearch ? btnBannerSearch.parentElement : null);
        if (searchContainer && !searchContainer.contains(e.target) && searchResultsDropdown && !searchResultsDropdown.contains(e.target)) {
            searchResultsDropdown.classList.add('hidden');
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
