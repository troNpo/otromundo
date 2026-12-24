// ==========================================
// SEGMENT-HANDLES.JS - Tiradores amarillos en el centro de cada tramo para insertar puntos arrastrando
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Muestra SIEMPRE (mientras la edición esté permitida) un tirador amarillo en el centro de cada tramo de la ruta.
// Al arrastrarlo se dibujan guías discontinuas con distancia hacia los dos extremos del tramo (vía window.DragGuide);
// al soltar se llama a RoutePlanner.insertIntermediatePoint(lngLat, indiceTramo), que inserta el punto, hereda el perfil
// del tramo, ajusta a carretera y recalcula.
//
// Depende de: window.RoutePlanner (bus on/emit, points, segments, currentRouteData, isPointDraggingAllowed),
//             window.map, maplibregl y window.DragGuide (opcional: sin él no hay guías, pero funciona).
// Eventos que escucha: route:calculated, route:cleared, points:changed, edit:lock-changed.
// Se oculta: edición bloqueada, modo análisis (planner.statsManager.isOpen), body.rs-analysis-mode, body.wmt-open
//            y mientras se arrastra un punto numerado (body.om-dragging-point).
// Tramos con perfil 'original-track' no llevan tirador (constante ALLOW_ON_ORIGINAL_TRACK).
// Con ruta circular en selección de origen, los toques sobre un tirador pasan al mapa.
// Posición del tirador: punto de la traza situado a mitad de la distancia del tramo; si aún no hay traza, el centro recto.
// Ajustes visuales: constantes SIZE / COLOR y el bloque CSS de inject().
// ------------------------------------------------------------------
(function () {
    'use strict';
    const P = window.RoutePlanner;
    if (!P || window.SegmentHandles) return;
    const SIZE = 16, COLOR = '#00e5ff';
    const ALLOW_ON_ORIGINAL_TRACK = false; // true = también en tramos 'Track original'
    let handles = [], timer = null, dragging = false, dragSince = 0;

    // OJO: NO poner 'position' en .om-seg-handle. MapLibre ya lo coloca con position:absolute (.maplibregl-marker); si se
    // sobrescribe con 'relative' el marcador sale del mapa y se ve desplazado respecto a la vía.
    function inject() {
        if (document.getElementById('om-seg-handle-css')) return;
        const st = document.createElement('style');
        st.id = 'om-seg-handle-css';
        st.textContent = `.om-seg-handle::before{content:'';position:absolute;inset:-12px}
.om-seg-handle{width:${SIZE}px;height:${SIZE}px;border-radius:50%;background:${COLOR};border:2px solid #121214;box-sizing:border-box;cursor:grab;touch-action:none;box-shadow:0 1px 4px rgba(0,0,0,.5)}
body.rs-analysis-mode .om-seg-handle,body.wmt-open .om-seg-handle,body.om-dragging-point .om-seg-handle{display:none!important}`;
        document.head.appendChild(st);
    }

    const hav = (a, b) => (window.DragGuide ? window.DragGuide.haversine(a, b) : P.haversine(a[1], a[0], b[1], b[0]));

    // Punto de la polilínea a la mitad de su longitud
    function midOfPath(path) {
        let total = 0;
        for (let i = 1; i < path.length; i++) total += hav(path[i - 1], path[i]);
        let acc = 0, half = total / 2;
        for (let i = 1; i < path.length; i++) {
            const d = hav(path[i - 1], path[i]);
            if (acc + d >= half && d > 0) {
                const t = (half - acc) / d;
                return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t];
            }
            acc += d;
        }
        return null;
    }

    // Traza del tramo i, validada contra los puntos ACTUALES (los marcadores ya no se pegan a la vía al colocarlos y la
    // ruta puede estar a medio recalcular, así que la traza guardada puede no corresponder aún a este tramo).
    //   1) La traza propia del tramo, si empieza y acaba a menos de TOL_M de sus dos puntos.
    //   2) Si no, el trozo de la ruta activa entre el vértice más cercano al punto A y el más cercano al punto B
    //      (B se busca después de A, para que un bucle cerrado no confunda el inicio con el final).
    //   3) Si tampoco cuadra, null: el tirador va al centro en línea recta entre los dos puntos.
    const TOL_M = 150, FAR_M = 1500;
    function nearestIdx(path, pt, from) {
        let bi = -1, bd = Infinity;
        for (let k = from; k < path.length; k++) {
            const d = hav(path[k], pt);
            if (d < bd) { bd = d; bi = k; }
        }
        return { i: bi, d: bd };
    }
    function segmentPath(i) {
        const a = P.points[i].coords, b = P.points[i + 1].coords;
        const seg = P.segments && P.segments[i];
        const own = seg && Array.isArray(seg.coordinates) && seg.coordinates.length > 1 ? seg.coordinates : null;
        // Un punto marcado 'fuera de ruta' (outOfRange) queda lejos de su traza por definición: ahí se admite más distancia
        const tolA = P.points[i].outOfRange ? FAR_M : TOL_M, tolB = P.points[i + 1].outOfRange ? FAR_M : TOL_M;
        if (own && hav(own[0], a) <= tolA && hav(own[own.length - 1], b) <= tolB) return own;
        const route = P.currentRouteData && P.currentRouteData.coordinates;
        if (!route || route.length < 2) return null;
        const na = nearestIdx(route, a, 0);
        if (na.d > tolA) return null;
        const nb = nearestIdx(route, b, na.i + 1);
        if (nb.i < 0 || nb.d > tolB) return null;
        const sub = route.slice(na.i, nb.i + 1);
        return sub.length > 1 ? sub : null;
    }

    function clear() { handles.forEach(h => { try { h.remove(); } catch (_) { /* ignorar */ } }); handles = []; }

    function canShow() {
        return !!(window.map && typeof maplibregl !== 'undefined' && P.isPointDraggingAllowed() && P.points && P.points.length >= 2);
    }

    // Crea un tirador (arrastrable) para el tramo 'idx'. Lee los extremos en el momento de arrastrar (P.points[idx]),
    // así el mismo marcador sirve aunque se reutilice tras recalcular la ruta.
    function createHandle(idx, pos) {
        const el = document.createElement('div');
        el.className = 'om-seg-handle';
        el.title = 'Arrastra para insertar un punto en este tramo';
        // OJO: no parar 'touchstart'/'mousedown': MapLibre inicia el arrastre del marcador desde los eventos del mapa.
        // Que el clic suelto sobre el tirador no añada un punto (el long-press del planificador ya ignora '.om-seg-handle')
        // Excepción: eligiendo el origen de una ruta circular el toque debe llegar al mapa
        ['click', 'dblclick'].forEach(ev => el.addEventListener(ev, e => {
            if (P.circularManager && P.circularManager.isSelectingStart) return;
            e.stopPropagation();
        }));
        const mk = new maplibregl.Marker({ element: el, draggable: true, anchor: 'center' }).setLngLat(pos).addTo(window.map);
        mk._segIdx = idx;
        let guide = null;
        mk.on('dragstart', () => {
            dragging = true; dragSince = Date.now();
            P.isDraggingMarker = true;
            const pa = P.points[mk._segIdx], pb = P.points[mk._segIdx + 1];
            if (window.DragGuide && pa && pb) guide = window.DragGuide.start([pa.coords, pb.coords]);
        });
        mk.on('drag', () => { if (guide) guide.update(mk.getLngLat()); });
        mk.on('dragend', () => {
            if (guide) { guide.end(); guide = null; }
            const ll = mk.getLngLat();
            dragging = false;
            setTimeout(() => { P.isDraggingMarker = false; }, 300);
            if (!P.isPointDraggingAllowed()) { rebuild(); return; }
            P.insertIntermediatePoint(ll, mk._segIdx); // dispara points:changed y route:calculated -> se actualizan
        });
        return mk;
    }

    // Recoloca los tiradores. Si el número de tramos no cambia se REUTILIZAN los marcadores (solo se mueven);
    // se crean o borran únicamente los que sobran o faltan. Así recalcular la ruta no destruye el DOM cada vez.
    function rebuild() {
        if (dragging && Date.now() - dragSince < 15000) return; // 15 s: red de seguridad por si 'dragend' no llegara
        dragging = false;
        if (!canShow()) { clear(); return; }
        inject();
        const want = [];
        for (let i = 0; i < P.points.length - 1; i++) {
            // Tramos 'Track original': no se insertan puntos con tirador (pondría el perfil por defecto en los dos trozos)
            if (!ALLOW_ON_ORIGINAL_TRACK && P.segments && P.segments[i] && P.segments[i].profile === 'original-track') continue;
            const a = P.points[i].coords, b = P.points[i + 1].coords;
            const path = segmentPath(i);
            want.push({ i, pos: (path && midOfPath(path)) || [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] });
        }
        while (handles.length > want.length) handles.pop().remove();
        want.forEach((w, k) => {
            if (handles[k]) { handles[k]._segIdx = w.i; handles[k].setLngLat(w.pos); }
            else handles.push(createHandle(w.i, w.pos));
        });
    }

    function schedule() { clearTimeout(timer); timer = setTimeout(rebuild, 30); }

    ['route:calculated', 'route:cleared', 'points:changed', 'edit:lock-changed'].forEach(ev => P.on(ev, schedule));
    window.SegmentHandles = { refresh: rebuild, clear };
    schedule();
})();
