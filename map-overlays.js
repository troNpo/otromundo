// ==========================================
// MAP-OVERLAYS.JS - Gestor Resiliente de Capas Complementarias (Waymarked Trails)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este archivo gestiona las capas raster superpuestas de rutas balizadas de
// Waymarked Trails (Senderismo, Ciclismo y MTB) dentro del panel lateral de mapas base.
//
// Flujo de funcionamiento:
//   1. Al cargar el DOM (init), conecta los checkboxes y deslizadores de opacidad de las 3 capas.
//   2. Guarda en 'activeLayers' (un Set en memoria) qué capas tiene activadas el usuario.
//   3. Cuando cambia el mapa base (radio 'basemap' o evento 'style.load' de MapLibre),
//      MapLibre elimina las fuentes y capas anteriores; este módulo espera un margen
//      de seguridad (400-500 ms) y vuelve a inyectar las capas activas (restoreActiveLayers).
//
// Dependencias externas:
//   - map: instancia global de MapLibre GL (creada en app-planner.js).
//     NOTA: en index.html, map-overlays.js se carga antes que app-planner.js; funciona porque
//     init() se ejecuta en 'DOMContentLoaded' y cada método comprueba 'typeof map !== "undefined"'.
//   - HTML (index.html, dentro de '#side-panel-maps'):
//       * toggle-layer-hiking / cycling / mtb .. checkboxes de activación.
//       * range-opacity-hiking / cycling / mtb . deslizadores de opacidad (0 a 1).
//       * input[name="basemap"] ................ radios de cambio de mapa base.
//
// Cómo añadir una capa complementaria nueva:
//   1. Añadir su entrada en 'layersConfig' (id, sourceId, url, defaultOpacity).
//   2. Añadir su clave en el array ['hiking', 'cycling', 'mtb'] dentro de setupEvents().
//   3. Crear en index.html el checkbox 'toggle-layer-<clave>' y el deslizador 'range-opacity-<clave>'.
// ------------------------------------------------------------------

const MapOverlays = {
    // CONFIGURACIÓN DE CAPAS DISPONIBLES:
    //   id ............. identificador de la capa raster en MapLibre.
    //   sourceId ....... identificador de la fuente raster en MapLibre.
    //   url ............ plantilla de teselas XYZ (256x256 px) de Waymarked Trails.
    //   defaultOpacity . opacidad inicial (0.0 a 1.0) si no se encuentra el deslizador en el DOM.
    layersConfig: {
        hiking: {
            id: 'overlay-hiking-layer',
            sourceId: 'overlay-hiking-source',
            url: 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png',
            defaultOpacity: 0.8
        },
        cycling: {
            id: 'overlay-cycling-layer',
            sourceId: 'overlay-cycling-source',
            url: 'https://tile.waymarkedtrails.org/cycling/{z}/{x}/{y}.png',
            defaultOpacity: 0.8
        },
        mtb: {
            id: 'overlay-mtb-layer',
            sourceId: 'overlay-mtb-source',
            url: 'https://tile.waymarkedtrails.org/mtb/{z}/{x}/{y}.png',
            defaultOpacity: 0.8
        }
    },

    // Conjunto de claves ('hiking', 'cycling', 'mtb') actualmente activas durante la sesión.
    // Se usa para restaurarlas automáticamente cuando cambia el estilo del mapa base.
    activeLayers: new Set(),

    // ------------------------------------------------------------------
    // SECCIÓN A: Inicialización y vinculación de eventos
    // ------------------------------------------------------------------
    // init(): punto de entrada. Conecta controles del panel lateral y listeners de recarga de estilo.
    init() {
        this.setupEvents();
        this.setupStyleReloadListener();
        this.bindBasemapChangeEvents();
    },

    // Conecta el checkbox de activación y el deslizador de opacidad de cada capa en '#side-panel-maps'.
    setupEvents() {
        const bindLayerEvents = (key) => {
            const chk = document.getElementById(`toggle-layer-${key}`);
            const range = document.getElementById(`range-opacity-${key}`);

            chk?.addEventListener('change', (e) => {
                if (e.target.checked) {
                    this.activeLayers.add(key);
                    this.addLayer(key);
                } else {
                    this.activeLayers.delete(key);
                    this.removeLayer(key);
                }
            });

            range?.addEventListener('input', (e) => {
                this.setOpacity(key, parseFloat(e.target.value));
            });
        };

        ['hiking', 'cycling', 'mtb'].forEach(bindLayerEvents);
    },

    // ------------------------------------------------------------------
    // SECCIÓN B: Persistencia tras cambio de mapa base (style.load)
    // MapLibre borra todas las capas personalizadas al ejecutar map.setStyle().
    // Se usan dos disparadores (el radio button y el evento 'style.load') con retardos
    // escalonados para cubrir estilos tanto rápidos como pesados (p. ej. OpenTopoMap).
    // ------------------------------------------------------------------
    // Programa la restauración de capas activas 400 ms después de pulsar un radio de mapa base.
    bindBasemapChangeEvents() {
        const basemapInputs = document.querySelectorAll('input[name="basemap"]');
        basemapInputs.forEach(input => {
            input.addEventListener('change', () => {
                // Al cambiar de mapa base mediante radio buttons, agendamos la restauración
                setTimeout(() => this.restoreActiveLayers(), 400);
            });
        });
    },

    // Escucha los eventos 'idle' y 'style.load' del mapa para reinyectar las capas activas 500 ms
    // después de que se cargue un nuevo estilo.
    setupStyleReloadListener() {
        if (typeof map === 'undefined') return;

        // Escuchamos cuando MapLibre termina de renderizar el nuevo estilo por completo
        map.on('idle', () => {
            this._isMapIdle = true;
        });

        map.on('style.load', () => {
            this._isMapIdle = false;
            // Esperamos un margen generoso para que OpenTopoMap u otros mapas complejos terminen de reconstruirse
            setTimeout(() => {
                this.restoreActiveLayers();
            }, 500);
        });
    },

    // Recorre 'activeLayers' y vuelve a añadir únicamente las capas cuya fuente aún no exista
    // en el estilo actual (evita duplicados si ambos temporizadores de 400 ms y 500 ms coinciden).
    restoreActiveLayers() {
        if (typeof map === 'undefined') return;

        this.activeLayers.forEach(key => {
            // Verificamos si la fuente ya existe en el nuevo estilo; si no, la recreamos con seguridad
            const config = this.layersConfig[key];
            if (config && !map.getSource(config.sourceId)) {
                this.addLayer(key);
            }
        });
    },

    // ------------------------------------------------------------------
    // SECCIÓN C: Operaciones sobre fuentes y capas raster en MapLibre
    // ------------------------------------------------------------------
    // Añade al mapa la fuente raster (256 px) y la capa correspondiente a 'key', leyendo la opacidad
    // actual del deslizador del DOM. Incluye bloques try/catch para tolerar estados intermedios de carga.
    addLayer(key) {
        const config = this.layersConfig[key];
        if (!config || typeof map === 'undefined') return;

        try {
            // Limpieza preventiva por si queda rastro previo
            if (map.getLayer(config.id)) map.removeLayer(config.id);
            if (map.getSource(config.sourceId)) map.removeSource(config.sourceId);

            map.addSource(config.sourceId, {
                type: 'raster',
                tiles: [config.url],
                tileSize: 256,
                attribution: '&copy; <a href="https://waymarkedtrails.org">Waymarked Trails</a>'
            });

            const rangeInput = document.getElementById(`range-opacity-${key}`);
            const currentOpacity = rangeInput ? parseFloat(rangeInput.value) : config.defaultOpacity;

            map.addLayer({
                id: config.id,
                type: 'raster',
                source: config.sourceId,
                paint: {
                    'raster-opacity': currentOpacity
                }
            });
        } catch (err) {
            // Evita que un error de sincronización de estilo detenga la app
        }
    },

    // Elimina la capa y la fuente raster de 'key' del mapa.
    removeLayer(key) {
        const config = this.layersConfig[key];
        if (!config || typeof map === 'undefined') return;

        try {
            if (map.getLayer(config.id)) map.removeLayer(config.id);
            if (map.getSource(config.sourceId)) map.removeSource(config.sourceId);
        } catch (err) {
            // Silencioso
        }
    },

    // Modifica en tiempo real la opacidad ('raster-opacity') de una capa ya añadida al mapa.
    setOpacity(key, opacity) {
        const config = this.layersConfig[key];
        if (!config || typeof map === 'undefined') return;

        try {
            if (map.getLayer(config.id)) {
                map.setPaintProperty(config.id, 'raster-opacity', opacity);
            }
        } catch (err) {
            // Silencioso
        }
    }
};

// Se expone globalmente y se inicializa cuando el DOM está listo.
window.MapOverlays = MapOverlays;
document.addEventListener('DOMContentLoaded', () => {
    MapOverlays.init();
});
