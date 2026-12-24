// ==========================================
// DRAG-GUIDE.JS - Guías discontinuas con distancias en vivo mientras se arrastra un punto
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Patrón validado en el Editor de track: al arrastrar un punto se dibujan líneas guía negras discontinuas (con halo blanco)
// desde cada punto de referencia hasta la posición actual, y en el centro de cada una la distancia en línea recta
// («420 m» / «1,25 km»), sin cápsula. Todo se actualiza en vivo; el cálculo pesado lo hace quien llama al SOLTAR.
//
// API (window.DragGuide):
//   start(refs)            refs = [[lon,lat], ...] (1 o más). Devuelve { update(lngLat), end() } o null si no hay mapa.
//                          update acepta {lng,lat} o [lon,lat]. end() borra guías y etiquetas (se puede llamar varias veces).
//   attach(marker, getRefs) Engancha un maplibregl.Marker ya existente: dragstart -> start(getRefs()), drag -> update, dragend -> end.
//   fmtDist(metros), haversine([lon,lat],[lon,lat]), midpoint(a,b)   Utilidades puras.
//
// Detalles:
//   - Una única fuente GeoJSON ('otromundo-dragguide-src') con dos capas (halo + línea), creadas al empezar cada arrastre
//     (así sobreviven a los cambios de mapa base). Las etiquetas son maplibregl.Marker de DOM con pointer-events:none.
//   - Sin dependencias: solo window.map (o 'map' global) y maplibregl.
// ------------------------------------------------------------------
(function () {
    'use strict';
    if (window.DragGuide) return;

    const SRC = 'otromundo-dragguide-src', HALO = SRC + '-halo', LINE = SRC + '-line';
    const getMap = () => (typeof map !== 'undefined' && map) || window.map || null;

    function haversine(a, b) {
        const R = 6371000, k = Math.PI / 180;
        const dLat = (b[1] - a[1]) * k, dLon = (b[0] - a[0]) * k;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * k) * Math.cos(b[1] * k) * Math.sin(dLon / 2) ** 2;
        return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }
    const midpoint = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const fmtDist = (m) => (m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(2).replace('.', ',') + ' km');
    const toLL = (p) => (Array.isArray(p) ? [p[0], p[1]] : [p.lng, p.lat]);

    function ensure(m) {
        try {
            if (!m.getSource(SRC)) m.addSource(SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
            if (!m.getLayer(HALO)) m.addLayer({ id: HALO, type: 'line', source: SRC, paint: { 'line-color': '#fff', 'line-width': 5.5, 'line-opacity': 0.55 } });
            if (!m.getLayer(LINE)) m.addLayer({ id: LINE, type: 'line', source: SRC, layout: { 'line-cap': 'butt' }, paint: { 'line-color': '#000', 'line-width': 3, 'line-dasharray': [3, 2] } });
            return true;
        } catch (_) { return false; }
    }
    function setData(m, features) {
        try { const s = m.getSource(SRC); if (s && s.setData) s.setData({ type: 'FeatureCollection', features }); } catch (_) { /* estilo en recarga */ }
    }

    function start(refs) {
        const m = getMap();
        if (!m || !Array.isArray(refs) || !refs.length) return null;
        const pts = refs.map(toLL), labels = [];
        let ended = false, raf = 0, latest = null;
        ensure(m);

        function draw(ll) {
            const p = toLL(ll), feats = [];
            pts.forEach((r, i) => {
                feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [r, p] } });
                if (typeof maplibregl === 'undefined') return;
                let mk = labels[i];
                if (!mk) {
                    const el = document.createElement('div');
                    el.style.cssText = 'color:#000;font:700 13px system-ui,sans-serif;white-space:nowrap;pointer-events:none;text-shadow:-1px -1px 0 #fff,1px -1px 0 #fff,-1px 1px 0 #fff,1px 1px 0 #fff,0 0 4px #fff';
                    mk = labels[i] = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(midpoint(r, p)).addTo(m);
                }
                mk.setLngLat(midpoint(r, p));
                mk.getElement().textContent = fmtDist(haversine(r, p));
            });
            if (!m.getSource(SRC)) ensure(m);
            setData(m, feats);
        }

        return {
            // Varios eventos 'drag' seguidos se agrupan en un solo repintado por fotograma
            update(ll) {
                if (ended) return;
                latest = ll;
                if (raf) return;
                raf = requestAnimationFrame(() => { raf = 0; if (!ended && latest) draw(latest); });
            },
            end() {
                if (ended) return;
                ended = true;
                if (raf) { cancelAnimationFrame(raf); raf = 0; }
                labels.forEach(mk => { try { mk.remove(); } catch (_) { /* ignorar */ } });
                setData(m, []);
            }
        };
    }

    function attach(marker, getRefs) {
        let session = null;
        marker.on('dragstart', () => { if (session) session.end(); session = start(getRefs()); });
        marker.on('drag', () => { if (session) session.update(marker.getLngLat()); });
        marker.on('dragend', () => { if (session) { session.end(); session = null; } });
    }

    window.DragGuide = { start, attach, fmtDist, haversine, midpoint };
})();
