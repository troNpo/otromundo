// ==========================================
// ORUX_INTENT_HANDLER.JS - Integración con OruxMaps e Intents Externos (Soporte Terreno 3D)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este archivo recibe coordenadas enviadas desde aplicaciones externas (como OruxMaps
// mediante Intent o enlace web con parámetros '?lat=...&lon=...') y ofrece al usuario
// qué hacer con esa ubicación.
//
// Flujo de funcionamiento:
//   1. Al cargar el DOM (init), lee 'lat' y 'lon' de la URL actual (URLSearchParams).
//   2. Limpia la barra de direcciones con history.replaceState() para que recargar
//      la página no vuelva a disparar el modal ni a duplicar puntos.
//   3. Espera a que 'window.map' esté disponible (polling cada 150 ms), salta a las
//      coordenadas con zoom 15 (mapObj.jumpTo) y reproyecta marcadores cuando termina
//      de cargar el relieve 3D ('idle').
//   4. Muestra un modal flotante ('orux-action-modal') con tres opciones:
//        - Iniciar Ruta Aquí: añade el punto inicial en RoutePlanner.
//        - Generar Ruta Circular: abre el radar circular centrado en esas coordenadas.
//        - Solo ver en el mapa: cierra el modal dejando la vista centrada en el punto.
//
// Dependencias externas:
//   - window.map: instancia global de MapLibre GL (creada en app-planner.js).
//   - window.RoutePlanner: planificador principal (usa addPoint, showToast, renderMarkers
//     y circularManager: activePoint, syncModalSelectWithApp, modalElement).
//   - Iconos: ./ui-icons/fi-rr-location-arrow.svg, fi-rr-square-plus.svg, fi-rr-rotate-right.svg.
//
// Puntos críticos / detalles técnicos:
//   - Formato de URL esperado: ?lat=<decimal>&lon=<decimal> (en ese orden de nombres de parámetro).
//   - Reproyección 3D (sync3DMarkersAfterAction): fuerza un jumpTo + renderMarkers tras 250 ms
//     y en el siguiente 'idle' para evitar que los marcadores queden flotando o hundidos
//     mientras MapLibre descarga las teselas DEM del relieve.
// ------------------------------------------------------------------

const OruxIntentHandler = {
  // ------------------------------------------------------------------
  // SECCIÓN A: Inicialización y lectura de parámetros URL
  // ------------------------------------------------------------------
  // init(): punto de entrada. Se ejecuta al cargarse el DOM y comprueba si hay coordenadas en la URL.
  init() {
    this.checkIncomingCoordinates();
  },
  
  // Lee 'lat' y 'lon' de window.location.search. Si son números válidos:
  //   1. Limpia los parámetros de la URL sin recargar la página.
  //   2. Espera a que el mapa exista, centra la cámara (zoom 15, sin inclinación) y abre el modal.
  checkIncomingCoordinates() {
    const urlParams = new URLSearchParams(window.location.search);
    const latParam = urlParams.get('lat');
    const lonParam = urlParams.get('lon');
    
    if (!latParam || !lonParam) return;
    
    const lat = parseFloat(latParam);
    const lon = parseFloat(lonParam);
    
    if (isNaN(lat) || isNaN(lon)) return;
    
    // Limpiar parámetros de la URL para evitar recargas duplicadas en el futuro
    if (window.history && window.history.replaceState) {
      const cleanURL = window.location.protocol + "//" + window.location.host + window.location.pathname;
      window.history.replaceState({ path: cleanURL }, '', cleanURL);
    }
    
    // Esperar a que el mapa esté completamente listo (polling cada 150 ms)
    const waitForMap = setInterval(() => {
      const mapObj = window.map || (window.RoutePlanner && window.RoutePlanner.map);
      if (mapObj && typeof mapObj.jumpTo === 'function') {
        clearInterval(waitForMap);
        
        // Saltar directamente a la zona para que MapLibre descargue inmediatamente las teselas DEM de esa montaña
        mapObj.jumpTo({
          center: [lon, lat],
          zoom: 15,
          pitch: 0,
          bearing: 0
        });

        // Cuando el terreno 3D termine de cargar en esa zona, forzar actualización de proyección
        const snapToTerrain = () => {
          if (typeof mapObj.triggerRepaint === 'function') mapObj.triggerRepaint();
          if (window.RoutePlanner && typeof window.RoutePlanner.renderMarkers === 'function') {
            window.RoutePlanner.renderMarkers();
          }
        };

        mapObj.once('idle', snapToTerrain);
        
        // Mostrar modal de elección para OruxMaps
        this.showOruxActionModal([lon, lat]);
      }
    }, 150);
  },

  // ------------------------------------------------------------------
  // SECCIÓN B: Sincronización de relieve 3D y modal de acciones
  // ------------------------------------------------------------------
  // Reproyecta los marcadores del planificador sobre la superficie 3D tras ejecutar una acción
  // (doble pasada: temporizador a 250 ms y evento 'idle' de MapLibre).
  sync3DMarkersAfterAction(mapObj, coords) {
    if (!mapObj) return;
    const reproject = () => {
      mapObj.jumpTo({
        center: coords,
        zoom: mapObj.getZoom(),
        pitch: mapObj.getPitch(),
        bearing: mapObj.getBearing()
      });
      if (window.RoutePlanner && typeof window.RoutePlanner.renderMarkers === 'function') {
        window.RoutePlanner.renderMarkers();
      }
    };
    setTimeout(reproject, 250);
    mapObj.once('idle', reproject);
  },
  
  // Construye e inserta en el <body> el modal con las coordenadas recibidas ([lon, lat])
  // y conecta los botones de acción: iniciar ruta, generar bucle circular o cerrar.
  showOruxActionModal(coords) {
    // Eliminar modal previo si existiera
    document.getElementById('orux-action-modal')?.remove();
    
    const modalHTML = `
        <div id="orux-action-modal" style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.4); backdrop-filter: blur(3px); -webkit-backdrop-filter: blur(3px); z-index: 40000; display: flex; align-items: center; justify-content: center; padding: 20px; pointer-events: auto;">
            <div style="background: rgba(18, 18, 20, 0.85); backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); border: 1.5px solid rgba(0, 229, 255, 0.5); border-radius: 20px; padding: 20px; width: 100%; max-width: 320px; box-shadow: 0 12px 36px rgba(0,0,0,0.7); display: flex; flex-direction: column; align-items: center; gap: 14px; color: #fff; font-family: sans-serif;">
                
                <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
                    <div style="font-size: 0.95rem; font-weight: bold; color: #00e5ff; display: flex; align-items: center; gap: 8px;">
                        <img src="./ui-icons/fi-rr-location-arrow.svg" width="18" height="18" style="filter: brightness(0) saturate(100%) invert(77%);" alt="Orux">
                        Posición desde OruxMaps
                    </div>
                    <button id="btn-close-orux-modal" style="background: rgba(255,255,255,0.1); border: none; color: #fff; width: 26px; height: 26px; border-radius: 50%; font-size: 1rem; cursor: pointer; display: flex; align-items: center; justify-content: center;">✕</button>
                </div>

                <div style="font-size: 0.82rem; color: #ccc; text-align: center; line-height: 1.4;">
                    Lat: ${coords[1].toFixed(5)}, Lon: ${coords[0].toFixed(5)}<br>¿Qué deseas hacer con este punto?
                </div>

                <div style="display: flex; flex-direction: column; gap: 8px; width: 100%; margin-top: 4px;">
                    <button id="orux-btn-start-route" style="background: #00e5ff; color: #121212; border: none; padding: 11px; border-radius: 10px; font-weight: bold; font-size: 0.85rem; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px; box-shadow: 0 4px 12px rgba(0, 229, 255, 0.3);">
                        <img src="./ui-icons/fi-rr-square-plus.svg" width="16" height="16" style="filter: brightness(0);">
                        <span> Iniciar Ruta Aquí</span>
                    </button>

                    <button id="orux-btn-circular-route" style="background: rgba(0, 229, 255, 0.15); border: 1px solid #00e5ff; color: #00e5ff; padding: 11px; border-radius: 10px; font-weight: bold; font-size: 0.85rem; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px;">
                        <img src="./ui-icons/fi-rr-rotate-right.svg" width="16" height="16" style="filter: brightness(0) saturate(100%) invert(77%);">
                        <span> Generar Ruta Circular</span>
                    </button>

                    <button id="orux-btn-view-only" style="background: transparent; border: none; color: #aaa; padding: 8px; font-size: 0.78rem; cursor: pointer; text-decoration: underline;">
                        Solo ver en el mapa
                    </button>
                </div>

            </div>
        </div>`;
    
    document.body.insertAdjacentHTML('beforeend', modalHTML);
    
    const closeModal = () => document.getElementById('orux-action-modal')?.remove();
    const mapObj = window.map || (window.RoutePlanner && window.RoutePlanner.map);
    
    document.getElementById('btn-close-orux-modal').addEventListener('click', closeModal);
    document.getElementById('orux-btn-view-only').addEventListener('click', closeModal);
    
    // Acción 1: Iniciar Ruta (añade el punto inicial en RoutePlanner y reproyecta en 3D)
    document.getElementById('orux-btn-start-route').addEventListener('click', () => {
      closeModal();
      const planner = window.RoutePlanner;
      if (planner) {
        planner.addPoint(coords, "OruxMaps Inicio");
        planner.showToast("Punto inicial fijado desde OruxMaps");
        this.sync3DMarkersAfterAction(mapObj, coords);
      }
    });
    
    // Acción 2: Generar Ruta Circular (abre el radar circular preconfigurado con esta ubicación)
    document.getElementById('orux-btn-circular-route').addEventListener('click', () => {
      closeModal();
      const planner = window.RoutePlanner;
      if (planner && planner.circularManager) {
        planner.circularManager.activePoint = { lng: coords[0], lat: coords[1] };
        planner.circularManager.syncModalSelectWithApp();
        planner.circularManager.modalElement.style.display = 'flex';
        planner.showToast("Radar circular abierto en ubicación OruxMaps");
        this.sync3DMarkersAfterAction(mapObj, coords);
      }
    });
  }
};

// Se expone globalmente y se inicializa cuando el DOM esté listo.
window.OruxIntentHandler = OruxIntentHandler;
document.addEventListener('DOMContentLoaded', () => {
  OruxIntentHandler.init();
});
