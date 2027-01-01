importScripts('./orux-sw.js');

const CACHE_NAME = 'otromundo-v2.5.25';

// Archivos estáticos clave a precachar para uso offline
const ASSETS_TO_CACHE = [
        './',
        './index.html',
        './style.css',
        './manifest.json',
        // Módulos principales y UI
        './app-planner.js',
        './geocoder.js',
        './poi-manager.js',
        './exporter.js',
        './route-actions.js',
        './track-importer.js',
        './circular_route_modal.js',
        './route-stats-manager.js',
        './ui-enhancements.js',
        './cursor-fix.js',
        './nominatim-poi-search.js',
        './wmt-client.js',
        './history-db.js',
        './planner-history.js',
        './route-variants.js',
        './track-editor.js',
        './drag-guide.js', 
        './segment-handles.js', 
        './planner-undo.js', 
        './routing-engine.js',
        './avoid-zones.js',
        './dem-elevation.js',
    // Capas DEM y leyenda
    './layer-order.js',
    './relief-layer.js',
    './slope-layer.js',
    './aspect-layer.js',
    './contour-layer.js',
    './map-overlays.js',
    './map-legend.js',
    './sicami-layer.js',
    // Datos, ayuda y atribuciones
    './changelog-data.js',
    './help-data.js',
    './help-modal.js',
    './attributions-manager.js',
    './planner-attributions-data.js',
    // Integración OruxMaps
    './orux_intent_handler.js',
    './orux-integration.js',
    './orux-sw.js',
    './orux-analyzer.js',
    // Estilos de mapa base
    './styles/osm.json',
    './styles/ignraster.json',
    './styles/opentopomaps.json',
    './styles/esri.json',
    // Iconos de interfaz
    './ui-icons/brujula.PNG',
    './ui-icons/cen-map.svg',
    './ui-icons/fi-rr-search.svg',
    './ui-icons/fi-rr-measuring-tape.svg',
    './ui-icons/fi-rr-map.svg',
    './ui-icons/fi-rr-map-marker-plus.svg',
    './ui-icons/fi-rr-route.svg',
    './ui-icons/fi-rr-pencil.svg',
    './ui-icons/fi-rr-location-crosshairs.svg',
    './ui-icons/fi-rr-square-plus.svg',
    './ui-icons/fi-rr-square-minus.svg',
    './ui-icons/fi-rr-user-roadmap.svg',
    './ui-icons/fi-rr-menu-burger.svg',
    './ui-icons/fi-rr-trash.svg',
    './ui-icons/fi-rr-grow-graphs-box.svg',
    './ui-icons/fi-rr-list-check.svg',
    './ui-icons/fi-rr-zoom-in.svg',
    './ui-icons/fi-rr-zoom-out.svg',
    './ui-icons/fi-rr-land-layer-location.svg',
    './ui-icons/fi-rr-hand-paper.svg',
    './ui-icons/fi-rr-left.svg',
    './ui-icons/fi-rr-right.svg',
    './ui-icons/fi-rr-bolt.svg',
    // Iconos de la ayuda contextual («?»)
    './ui-icons/fi-rr-expand.svg',
    './ui-icons/fi-rr-list.svg',
    './ui-icons/fi-rr-location-arrow.svg',
    './ui-icons/fi-rr-star.svg',
    './ui-icons/fi-rr-check.svg',
    './ui-icons/fi-rr-eye-crossed.svg',
    './ui-icons/fi-rr-eye.svg',
    './ui-icons/fi-rr-file-download.svg',
    './ui-icons/fi-rr-file-upload.svg',
    './ui-icons/fi-rr-global-research.svg',
    './ui-icons/fi-rr-interrogation.svg',
    './ui-icons/fi-rr-bug.svg',
    './ui-icons/fi-rr-computer.svg',
    './ui-icons/fi-rr-lock-open-alt.svg',
    './ui-icons/fi-rr-share.svg',
    './ui-icons/fi-rr-sort-amount-down.svg',
    './ui-icons/fi-rr-sort-amount-up.svg',
    './ui-icons/fi-rr-street-view.svg',
    './ui-icons/fi-rr-user-interface-ui.svg',
    './ui-icons/otromundo-legend.png',
    './ui-icons/otromundoazul.png',
    './ui-icons/otromundorojo.png',
    './ui-icons/fi-rr-scissors.svg',
    './ui-icons/fi-rr-arrows-to-dotted-line.svg',
    './ui-icons/fi-rr-info.svg',
    './ui-icons/fi-rr-map-location-track.svg',
    './ui-icons/fi-rr-lasso.svg',
    './ui-icons/fi-rr-list-timeline.svg',
    './ui-icons/fi-rr-lock.svg',
    './ui-icons/fi-rr-marker.svg',
    './ui-icons/fi-rr-mountains.svg',
    './ui-icons/fi-rr-rotate-reverse.svg',
    './ui-icons/fi-rr-rotate-right.svg',
    './ui-icons/fi-rr-settings-sliders.svg',
    './ui-icons/fi-rr-settings.svg',
    './ui-icons/fi-rr-square-dashed-circle-plus.svg',
    './ui-icons/fi-rr-stopwatch.svg',
    './ui-icons/fi-rr-tools.svg',
    './ui-icons/fi-rr-danger-sign.svg',
    './ui-icons/fi-rr-heart.svg',
    './ui-icons/fi-rr-play-alt.svg',
    './ui-icons/fi-rr-pause-square.svg',
    './ui-icons/logo_rojo.png',
    './ui-icons/sicami.png',
    './ui-icons/icon-192.png',
    './ui-icons/icon-512.png',
    './ui-icons/fi-rr-square-exclamation.svg',
    // Iconos POI genéricos y nuevos (pois_otromundo/)
    './pois_otromundo/generic.svg',
    './pois_otromundo/amenity/amenity.svg',
    './pois_otromundo/barrier/barrier.svg',
    './pois_otromundo/highway/highway.svg',
    './pois_otromundo/historic/historic.svg',
    './pois_otromundo/man_made/man_made.svg',
    './pois_otromundo/natural/natural.svg',
    './pois_otromundo/natural/agua.svg',
    './pois_otromundo/natural/arbol.svg',
    './pois_otromundo/natural/ave.svg',
    './pois_otromundo/natural/fauna.svg',
    './pois_otromundo/natural/flora.svg',
    './pois_otromundo/shop/shop.svg',
    './pois_otromundo/tourism/tourism.svg',
    './pois_otromundo/tourism/cam.svg',
    // Librería PDF para exportación sin conexión
    'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js'
];

// Instalación tolerante a fallos: un archivo 404 nunca bloquea el Service Worker
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then(async (cache) => {
            await Promise.allSettled(
                ASSETS_TO_CACHE.map(async (url) => {
                    try {
                        const res = await fetch(url, { cache: 'reload' }); // salta la caché HTTP (max-age de GitHub Pages)
                        if (res.ok) await cache.put(url, res);
                        else console.warn('[SW] No encontrado (404):', url);
                    } catch (e) {
                        console.warn('[SW] Error precachando:', url);
                    }
                })
            );
        })
    );
    self.skipWaiting();
});

// Activación y limpieza de cachés antiguas
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) =>
            Promise.all(
                cacheNames.map((cache) => (cache !== CACHE_NAME ? caches.delete(cache) : null))
            )
        ).then(() => self.clients.claim())
    );
});

// Estrategia de respuesta:
//  - Navegaciones y código propio (.js/.css/.html): RED PRIMERO (con revalidación, saltando el max-age de GitHub Pages),
//    con tiempo máximo: si la red tarda más de NETWORK_TIMEOUT_MS o falla, se sirve la copia en caché (uso sin cobertura).
//  - Todo lo demás (iconos, estilos de mapa, librerías externas): CACHÉ PRIMERO.
const NETWORK_TIMEOUT_MS = 4000;

function isFreshFirst(req, url) {
    if (url.origin !== self.location.origin) return false;
    return req.mode === 'navigate' || /\.(?:js|css|html)$/i.test(url.pathname) || url.pathname.endsWith('/');
}

function networkFirst(event, req, url) {
    return (async () => {
        const cache = await caches.open(CACHE_NAME);
        // En navegaciones se guarda sin ?query (p. ej. ?orux_return=...) para no llenar la caché de variantes.
        const key = req.mode === 'navigate' ? url.origin + url.pathname : req.url;
        const netP = fetch(req, { cache: 'no-cache' }).then(async (res) => {
            if (res && res.status === 200 && res.type === 'basic') {
                try { await cache.put(key, res.clone()); } catch (e) { /* ignorar */ }
            }
            return res;
        });
        const timeout = new Promise((resolve) => setTimeout(() => resolve(null), NETWORK_TIMEOUT_MS));
        let res = null;
        try { res = await Promise.race([netP, timeout]); } catch (e) { res = null; }
        if (res) return res;
        const cached = (await cache.match(key)) || (await cache.match(req, { ignoreSearch: true }));
        if (cached) {
            event.waitUntil(netP.catch(() => {})); // la red sigue en segundo plano y deja la caché al día
            return cached;
        }
        return netP; // sin copia en caché: esperar a la red
    })();
}

// Arranque del analizador de Orux (?orux=1 tras el POST /analyze, o ?orux_return= en el primer uso):
// se sirve el index.html de la caché al instante (sin esperar hasta NETWORK_TIMEOUT_MS a la red) y se refresca en segundo plano.
// Si aún no hay copia en caché, se usa la estrategia normal (red primero).
function isOruxBoot(req, url) {
    return req.mode === 'navigate' && url.origin === self.location.origin &&
        (url.searchParams.get('orux') === '1' || url.searchParams.has('orux_return'));
}

function oruxBootFast(event, req, url) {
    return (async () => {
        const cache = await caches.open(CACHE_NAME);
        const key = url.origin + url.pathname;
        const cached = await cache.match(key);
        if (!cached) return networkFirst(event, req, url);
        event.waitUntil(
            fetch(req, { cache: 'no-cache' }).then(async (res) => {
                if (res && res.status === 200 && res.type === 'basic') await cache.put(key, res.clone());
            }).catch(() => {})
        );
        return cached;
    })();
}

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'GET') return;
    const url = new URL(req.url);

    if (isOruxBoot(req, url)) {
        event.respondWith(oruxBootFast(event, req, url));
        return;
    }

    if (isFreshFirst(req, url)) {
        event.respondWith(networkFirst(event, req, url));
        return;
    }

    event.respondWith(
        caches.match(req).then((cachedResponse) => {
            if (cachedResponse) return cachedResponse;
            return fetch(req).then((networkResponse) => {
                if (
                    networkResponse &&
                    networkResponse.status === 200 &&
                    req.url.startsWith(self.location.origin)
                ) {
                    const responseToCache = networkResponse.clone();
                    caches.open(CACHE_NAME).then((cache) => {
                        cache.put(req, responseToCache);
                    });
                }
                return networkResponse;
            });
        })
    );
});
