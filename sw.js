importScripts('./orux-sw.js');

const CACHE_NAME = 'otromundo-v1.7.8';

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
    './overpass-here.js',
    // Capas DEM y leyenda
    './layer-order.js',
    './relief-layer.js',
    './slope-layer.js',
    './aspect-layer.js',
    './contour-layer.js',
    './map-overlays.js',
    './map-legend.js',
    './sicami-layer.js',
    // Datos, guía y atribuciones
    './changelog-data.js',
    './guide-data.js',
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
    './ui-icons/sicami.png',
    './ui-icons/icon-192.png',
    './ui-icons/icon-512.png',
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
                        const res = await fetch(url);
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

// Estrategia de respuesta: Cache First con fallback a Red (Network)
self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return;
    
    event.respondWith(
        caches.match(event.request).then((cachedResponse) => {
            if (cachedResponse) return cachedResponse;
            return fetch(event.request).then((networkResponse) => {
                if (
                    networkResponse &&
                    networkResponse.status === 200 &&
                    event.request.url.startsWith(self.location.origin)
                ) {
                    const responseToCache = networkResponse.clone();
                    caches.open(CACHE_NAME).then((cache) => {
                        cache.put(event.request, responseToCache);
                    });
                }
                return networkResponse;
            });
        })
    );
});