// ==========================================
// TRACK-EDITOR.JS - Editor de track: recortar, cortar A→B, lazo libre, partir en segmentos, deshacer/rehacer
// Capa de referencia violeta (#b55cff) con la geometría original bajo el track en edición
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Módulo independiente (window.TrackEditor) que edita la ruta activa del planificador (planificada, circular o track
// importado) sin tocar app-planner.js ni track-importer.js. Se abre desde la tarjeta '#planner-track-editor-card' del
// panel de opciones. Mientras está abierto, la edición del planificador queda congelada y se muestra
// '#track-editor-bottom-panel'.
//
// Modelo de datos (lógica pura, sin MapLibre; se puede probar en Node con TrackEditor._geo):
//   state = { pts: [[lon,lat,ele]...], breaks: [índices de vértice donde el track está partido] }
//   - Los vértices NUNCA se modifican (se conserva [lon, lat, ele]); cada operación devuelve un estado nuevo.
//   - 'breaks' son vértices compartidos entre dos segmentos (0 < k < n-1). Segmentos = tramos entre breaks consecutivos.
//   Operaciones: opBridge (borrar A→B con puente recto), opTrim (quedarse con A→B), opDeleteSet (lazo), opSplit (partir),
//   opReplace (sustituir A→B por un tramo calculado con BRouter o dibujado a mano).
//   Pila de deshacer/rehacer: estados ligeros (se comparten los arrays de coordenadas), máx. 25 pasos.
//
// Herramientas (modos excluyentes):
//   cut   Cortar A→B: snap al vértice más cercano (28 px); 1.er toque = A, 2.º = B. Acciones: borrar A→B, quedarse con
//         A→B, recalcular con BRouter, limpiar. «Recalcular con BRouter»: 1) selector de perfil (planner.getProfileGroups),
//         2) ruta de vista previa amarilla con un punto arrastrable en su centro; al soltarlo se recalcula A→punto→B.
//         «Usar este tramo» sustituye A→B (opReplace); «Cancelar» lo descarta. Estado en E.bp.
//         Perfil «Punto a punto (a mano)» (MANUAL): sin planificador ni conexión; cada toque en el mapa añade un punto entre A y B
//         (líneas rectas, altitud interpolada entre A y B). Etapa E.bp.stage = 'manual', puntos en E.bp.manual.
//   lasso Lazo libre: <canvas> encima del mapa (dragPan desactivado); al soltar se detectan los vértices dentro del polígono
//         (ray-casting sobre map.project). Las selecciones se acumulan. Nunca deja menos de 2 puntos.
//   split Partir: un toque en un vértice parte el track en ese punto; cada segmento tiene su color.
//
// Aplicar: reconstruye planner.points y planner.segments con profile 'original-track' (coordenadas exactas, igual que
//   TrackImporter.injectOriginalTrackEditable) y llama a planner.calcularRutaBRouter(), que el importador intercepta para
//   respetar esas coordenadas y recalcular distancia, desnivel y tiempo. Después activa la variante 0 y repinta.
//   Cancelar: descarta todo y restaura la interfaz.
//
// Dependencias: window.map / maplibregl, window.RoutePlanner (routesList, currentRouteIndex, points, segments, profile,
//   setEditUnlocked, renderMarkers, renderActiveDrawerTab, calcularRutaBRouter, brouterUrl, fetchBRouterJson, showToast,
//   paintAllRoutes, on/off), window.TrackImporter (hook 'original-track' de calcularRutaBRouter: debe estar cargado antes).
//   HTML: '#planner-track-editor-card' (tarjeta), '#side-panel-planner-options', '#route-planner-bottom-panel',
//   '#planner-zoom-controls', '#planner-btn-touch-lock'.
//
// Iconos: máscaras CSS de ui-icons/fi-rr-{scissors,lasso,arrows-to-dotted-line,route,left,right,trash}.svg (heredan el color del botón).
// Capas temporales de MapLibre (todas 'otromundo-editor-*'): ref, line, hl, prev, pts. Se recrean en 'map:style-loaded' y se
// eliminan al cerrar. Las capas de la ruta del planificador se ocultan mientras dura la edición y se restauran al salir.
// ------------------------------------------------------------------
(function () {
    'use strict';

    // ==================================================================
    // SECCIÓN A: Geometría y operaciones puras (sin DOM ni MapLibre)
    // ==================================================================
    const SEG_COLORS = ['#00e5ff', '#ffab00', '#7c4dff', '#69f0ae'];
    const MAX_UNDO = 25, SNAP_PX = 28, MAX_NODES = 8;

    function haversine(a, b) {
        const R = 6371000, k = Math.PI / 180;
        const dLat = (b[1] - a[1]) * k, dLon = (b[0] - a[0]) * k;
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * k) * Math.cos(b[1] * k) * Math.sin(dLon / 2) ** 2;
        return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    }
    function pathLength(pts) { let d = 0; for (let i = 1; i < pts.length; i++) d += haversine(pts[i - 1], pts[i]); return d; }

    // Ray-casting: ¿el punto [x,y] está dentro del polígono [[x,y],...]?
    function pointInPolygon(pt, poly) {
        let inside = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
            if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) inside = !inside;
        }
        return inside;
    }
    // Índice del punto de 'screenPts' más cercano a 'xy' dentro de 'radius' px (o -1).
    function nearestIndex(screenPts, xy, radius) {
        let best = -1, bd = radius * radius;
        for (let i = 0; i < screenPts.length; i++) {
            const dx = screenPts[i][0] - xy[0], dy = screenPts[i][1] - xy[1], d = dx * dx + dy * dy;
            if (d <= bd) { bd = d; best = i; }
        }
        return best;
    }
    const normBreaks = (breaks, n) => Array.from(new Set(breaks)).filter(k => k > 0 && k < n - 1).sort((a, b) => a - b);

    function opBridge(st, a, b) {   // quita los vértices entre a y b (exclusivos); a < b
        const removed = b - a - 1;
        const pts = st.pts.slice(0, a + 1).concat(st.pts.slice(b));
        const br = [];
        st.breaks.forEach(k => { if (k <= a) br.push(k); else if (k >= b) br.push(k - removed); });
        return { pts, breaks: normBreaks(br, pts.length) };
    }
    function opTrim(st, a, b) {     // se queda solo con a..b
        const pts = st.pts.slice(a, b + 1);
        return { pts, breaks: normBreaks(st.breaks.filter(k => k > a && k < b).map(k => k - a), pts.length) };
    }
    function opDeleteSet(st, set) { // set: Set de índices a borrar
        const map = new Int32Array(st.pts.length).fill(-1), pts = [];
        st.pts.forEach((p, i) => { if (!set.has(i)) { map[i] = pts.length; pts.push(p); } });
        return { pts, breaks: normBreaks(st.breaks.filter(k => map[k] >= 0).map(k => map[k]), pts.length) };
    }
    function opSplit(st, k) {
        if (k <= 0 || k >= st.pts.length - 1 || st.breaks.includes(k)) return st;
        return { pts: st.pts, breaks: normBreaks(st.breaks.concat(k), st.pts.length) };
    }
    function opReplace(st, a, b, mid) {   // sustituye lo que hay entre a y b (exclusivos) por 'mid'
        const delta = mid.length - (b - a - 1);
        const pts = st.pts.slice(0, a + 1).concat(mid, st.pts.slice(b));
        const br = [];
        st.breaks.forEach(k => { if (k <= a) br.push(k); else if (k >= b) br.push(k + delta); });
        return { pts, breaks: normBreaks(br, pts.length) };
    }
    // Segmentos [{from,to}] (índices de vértice, ambos incluidos) a partir de los breaks.
    function segmentRanges(st) {
        const cuts = [0].concat(st.breaks, [st.pts.length - 1]), out = [];
        for (let i = 0; i < cuts.length - 1; i++) out.push({ from: cuts[i], to: cuts[i + 1] });
        return out;
    }
    // Nodos de control para el planificador: cada segmento editado conserva sus extremos y recibe nodos intermedios
    // repartidos en proporción a su longitud hasta MAX_NODES en total. Devuelve { nodes:[idx...], pieces:[{from,to,seg}] }.
    function buildControl(st, maxNodes) {
        const ranges = segmentRanges(st), total = Math.max(1, st.pts.length - 1);
        const extra = Math.max(0, (maxNodes || MAX_NODES) - (ranges.length + 1));
        const nodes = [0], pieces = [];
        ranges.forEach((r, si) => {
            const span = r.to - r.from;
            let inner = Math.min(Math.floor(extra * span / total), span - 1);
            if (inner < 0) inner = 0;
            let prev = r.from;
            for (let k = 1; k <= inner; k++) {
                const idx = r.from + Math.round(k * span / (inner + 1));
                if (idx > prev && idx < r.to) { pieces.push({ from: prev, to: idx, seg: si }); nodes.push(idx); prev = idx; }
            }
            pieces.push({ from: prev, to: r.to, seg: si });
            nodes.push(r.to);
        });
        return { nodes, pieces };
    }

    const _geo = { haversine, pathLength, pointInPolygon, nearestIndex, opBridge, opTrim, opDeleteSet, opSplit, opReplace, segmentRanges, buildControl, normBreaks };

    // ==================================================================
    // SECCIÓN B: Estado del editor y utilidades de interfaz
    // ==================================================================
    const IDS = { ref: 'otromundo-editor-ref', line: 'otromundo-editor-line', hl: 'otromundo-editor-hl', guide: 'otromundo-editor-guide', prev: 'otromundo-editor-prev', pts: 'otromundo-editor-pts' };
    const PLANNER_LAYER_RE = /^(planned-route-|active-alt-route-|inactive-alt-|active-segment-)/;
    const E = {
        open: false, tool: 'cut', st: null, orig: null, hist: [], redo: [],
        A: null, B: null, sel: new Set(), markers: {}, panel: null, canvas: null, lasso: null, busy: false,
        saved: null, hiddenLayers: [], onStyle: null, onClick: null, onKey: null,
        bp: null, profile: null   // bp: recálculo con BRouter en curso { a, b, stage:'profile'|'preview', profile, via, coords, handle, token }
    };

    const planner = () => window.RoutePlanner;
    const getMap = () => (typeof map !== 'undefined' && map) || window.map || null;
    const toast = (m) => { try { planner().showToast(m); } catch (_) { /* sin toast */ } };
    const fmtKm = (m) => (m / 1000).toFixed(2).replace('.', ',');
    const fmtDelta = (v, f) => (v === 0 ? '' : ' (' + (v > 0 ? '+' : '−') + f(Math.abs(v)) + ')');

    function activeCoords() {
        const p = planner();
        const r = p && Array.isArray(p.routesList) ? p.routesList[p.currentRouteIndex || 0] : null;
        return r && Array.isArray(r.coordinates) ? r.coordinates : null;
    }

    // ==================================================================
    // SECCIÓN C: Capas de MapLibre
    // ==================================================================
    const fc = (features) => ({ type: 'FeatureCollection', features });
    const lineFeature = (coords, props) => ({ type: 'Feature', properties: props || {}, geometry: { type: 'LineString', coordinates: coords.map(c => [c[0], c[1]]) } });

    function ensureLayers() {
        const m = getMap(); if (!m || !E.open) return;
        const addSrc = (id) => { if (!m.getSource(id)) m.addSource(id, { type: 'geojson', data: fc([]) }); };
        try {
            Object.values(IDS).forEach(addSrc);
            if (!m.getLayer(IDS.ref + '-l')) m.addLayer({ id: IDS.ref + '-l', type: 'line', source: IDS.ref, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#b55cff', 'line-width': 6, 'line-opacity': 0.55 } });
            if (!m.getLayer(IDS.line + '-casing')) m.addLayer({ id: IDS.line + '-casing', type: 'line', source: IDS.line, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#000', 'line-width': 8, 'line-opacity': 0.45 } });
            if (!m.getLayer(IDS.line + '-l')) m.addLayer({ id: IDS.line + '-l', type: 'line', source: IDS.line, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 4.5 } });
            if (!m.getLayer(IDS.hl + '-l')) m.addLayer({ id: IDS.hl + '-l', type: 'line', source: IDS.hl, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ff5252', 'line-width': 7, 'line-opacity': 0.92 } });
            if (!m.getLayer(IDS.prev + '-casing')) m.addLayer({ id: IDS.prev + '-casing', type: 'line', source: IDS.prev, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#000', 'line-width': 9, 'line-opacity': 0.5 } });
            if (!m.getLayer(IDS.prev + '-l')) m.addLayer({ id: IDS.prev + '-l', type: 'line', source: IDS.prev, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffeb3b', 'line-width': 5.5 } });
            if (!m.getLayer(IDS.guide + '-halo')) m.addLayer({ id: IDS.guide + '-halo', type: 'line', source: IDS.guide, paint: { 'line-color': '#fff', 'line-width': 5.5, 'line-opacity': 0.55 } });
            if (!m.getLayer(IDS.guide + '-l')) m.addLayer({ id: IDS.guide + '-l', type: 'line', source: IDS.guide, layout: { 'line-cap': 'butt' }, paint: { 'line-color': '#000', 'line-width': 3, 'line-dasharray': [3, 2] } });
            if (!m.getLayer(IDS.pts + '-brk')) m.addLayer({ id: IDS.pts + '-brk', type: 'circle', source: IDS.pts, filter: ['==', ['get', 'kind'], 'brk'], paint: { 'circle-radius': 7, 'circle-color': '#fff', 'circle-stroke-color': '#121214', 'circle-stroke-width': 2.5 } });
            if (!m.getLayer(IDS.pts + '-man')) m.addLayer({ id: IDS.pts + '-man', type: 'circle', source: IDS.pts, filter: ['==', ['get', 'kind'], 'man'], paint: { 'circle-radius': ['case', ['==', ['get', 'last'], 1], 10, 8], 'circle-color': '#ffeb3b', 'circle-stroke-color': '#121214', 'circle-stroke-width': 2.5, 'circle-opacity': 0.95 } });
            if (!m.getLayer(IDS.pts + '-sel')) m.addLayer({ id: IDS.pts + '-sel', type: 'circle', source: IDS.pts, filter: ['==', ['get', 'kind'], 'sel'], paint: { 'circle-radius': 5.5, 'circle-color': '#ff5252', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.5 } });
        } catch (err) { console.warn('TrackEditor: no se pudieron crear las capas', err); return; }
        hidePlannerLayers();
        refreshMap();
    }
    function hidePlannerLayers() {
        const m = getMap(); if (!m) return;
        try {
            (m.getStyle().layers || []).forEach(l => {
                if (PLANNER_LAYER_RE.test(l.id) && m.getLayoutProperty(l.id, 'visibility') !== 'none') {
                    m.setLayoutProperty(l.id, 'visibility', 'none'); E.hiddenLayers.push(l.id);
                }
            });
        } catch (_) { /* estilo en recarga */ }
    }
    function restorePlannerLayers() {
        const m = getMap();
        if (m) E.hiddenLayers.forEach(id => { try { if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', 'visible'); } catch (_) { /* ignorar */ } });
        E.hiddenLayers = [];
    }
    function removeLayers() {
        const m = getMap(); if (!m) return;
        try {
            [IDS.pts + '-man', IDS.pts + '-sel', IDS.pts + '-brk', IDS.guide + '-l', IDS.guide + '-halo', IDS.prev + '-l', IDS.prev + '-casing', IDS.hl + '-l', IDS.line + '-l', IDS.line + '-casing', IDS.ref + '-l'].forEach(id => { if (m.getLayer(id)) m.removeLayer(id); });
            Object.values(IDS).forEach(id => { if (m.getSource(id)) m.removeSource(id); });
        } catch (_) { /* ignorar */ }
    }
    function setSrc(id, data) { const m = getMap(), s = m && m.getSource(id); if (s && s.setData) s.setData(data); }

    function refreshMap() {
        const m = getMap(); if (!m || !E.open) return;
        const st = E.st;
        setSrc(IDS.ref, fc([lineFeature(E.orig.pts, {})]));
        setSrc(IDS.line, fc(segmentRanges(st).map((r, i) => lineFeature(st.pts.slice(r.from, r.to + 1), { color: SEG_COLORS[i % SEG_COLORS.length] }))));
        const hl = [];
        if (E.A != null && E.B != null) { const a = Math.min(E.A, E.B), b = Math.max(E.A, E.B); hl.push(lineFeature(st.pts.slice(a, b + 1), {})); }
        setSrc(IDS.hl, fc(hl));
        setSrc(IDS.prev, fc(E.bp && E.bp.coords ? [lineFeature(E.bp.coords, {})] : []));
        const pf = [];
        st.breaks.forEach(k => pf.push({ type: 'Feature', properties: { kind: 'brk' }, geometry: { type: 'Point', coordinates: [st.pts[k][0], st.pts[k][1]] } }));
        E.sel.forEach(i => { const p = st.pts[i]; if (p) pf.push({ type: 'Feature', properties: { kind: 'sel' }, geometry: { type: 'Point', coordinates: [p[0], p[1]] } }); });
        if (E.bp && E.bp.stage === 'manual') (E.bp.manual || []).forEach((q, i, arr) => pf.push({ type: 'Feature', properties: { kind: 'man', last: i === arr.length - 1 ? 1 : 0 }, geometry: { type: 'Point', coordinates: [q[0], q[1]] } }));
        setSrc(IDS.pts, fc(pf));
        updateMarkers();
    }
    function updateMarkers() {
        const m = getMap();
        const put = (key, idx, label, color) => {
            if (E.markers[key]) { E.markers[key].remove(); E.markers[key] = null; }
            if (idx == null || !E.st.pts[idx] || typeof maplibregl === 'undefined') return;
            const el = document.createElement('div');
            el.textContent = label;
            el.style.cssText = `width:26px;height:26px;border-radius:50%;background:${color};color:#121214;font:700 13px/26px system-ui,sans-serif;text-align:center;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.5);pointer-events:none`;
            E.markers[key] = new maplibregl.Marker({ element: el }).setLngLat([E.st.pts[idx][0], E.st.pts[idx][1]]).addTo(m);
        };
        put('A', E.A, 'A', '#69f0ae'); put('B', E.B, 'B', '#ffab00');
    }

    // ==================================================================
    // SECCIÓN D: Historial (deshacer / rehacer) y confirmación de cambios
    // ==================================================================
    function commit(next) {
        E.hist.push(E.st); if (E.hist.length > MAX_UNDO) E.hist.shift();
        E.redo = []; E.st = next; clearSelection(true); refresh();
    }
    function undo() { if (!E.hist.length || E.busy || E.bp) return; E.redo.push(E.st); E.st = E.hist.pop(); clearSelection(true); refresh(); }
    function redo() { if (!E.redo.length || E.busy || E.bp) return; E.hist.push(E.st); E.st = E.redo.pop(); clearSelection(true); refresh(); }
    function clearSelection(all) { E.A = E.B = null; E.sel = new Set(); if (all) clearLassoCanvas(); }

    // ==================================================================
    // SECCIÓN E: Panel inferior
    // ==================================================================
    const PANEL_CSS = `
#track-editor-bottom-panel{position:fixed;left:0;right:0;bottom:0;z-index:9100;background:rgba(18,18,20,.96);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);color:#eee;border-top:1px solid rgba(0,229,255,.35);border-radius:16px 16px 0 0;padding:10px 12px calc(10px + env(safe-area-inset-bottom,0px));font-family:system-ui,-apple-system,sans-serif;display:flex;flex-direction:column;gap:8px;box-shadow:0 -6px 22px rgba(0,0,0,.5)}
#track-editor-bottom-panel *{box-sizing:border-box}
#track-editor-bottom-panel .te-metrics{display:flex;justify-content:space-between;gap:6px;font-size:.78rem;color:#cfefff;font-weight:600}
#track-editor-bottom-panel .te-metrics span{white-space:nowrap}
#track-editor-bottom-panel .te-row{display:flex;gap:6px}
#track-editor-bottom-panel button{flex:1;min-height:42px;border-radius:10px;border:1.5px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#eee;font:600 .8rem system-ui,sans-serif;cursor:pointer;padding:0 6px;touch-action:manipulation}
#track-editor-bottom-panel button.te-tool{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:.72rem}
#track-editor-bottom-panel .te-i{display:inline-block;flex:none;width:18px;height:18px;background:currentColor;-webkit-mask-repeat:no-repeat;mask-repeat:no-repeat;-webkit-mask-position:center;mask-position:center;-webkit-mask-size:contain;mask-size:contain}
#track-editor-bottom-panel button.te-ico .te-i{width:22px;height:22px}
#track-editor-bottom-panel .te-ctx button{display:flex;align-items:center;justify-content:center;gap:6px}
#track-editor-bottom-panel select.te-sel{flex:1 1 100%;min-height:42px;border-radius:10px;border:1.5px solid rgba(0,229,255,.45);background:rgba(0,0,0,.4);color:#fff;font-size:.85rem;padding:0 8px}
#track-editor-bottom-panel button.te-tool.on{border-color:#00e5ff;background:rgba(0,229,255,.16);color:#00e5ff}
#track-editor-bottom-panel button.te-ico{flex:0 0 46px;font-size:1.1rem}
#track-editor-bottom-panel button[disabled]{opacity:.35;cursor:default}
#track-editor-bottom-panel button.te-danger{border-color:#ff5252;color:#ff8a80;background:rgba(255,82,82,.12)}
#track-editor-bottom-panel button.te-apply{background:#00e5ff;border-color:#00e5ff;color:#121214}
#track-editor-bottom-panel .te-hint{font-size:.76rem;color:#aab;text-align:center;line-height:1.3;min-height:16px}
#track-editor-bottom-panel .te-ctx{flex-wrap:wrap}
#track-editor-bottom-panel .te-ctx button{flex:1 1 45%;min-height:38px;font-size:.76rem}`;

    // Iconos: máscara CSS de los SVG de ui-icons (toman el color del texto del botón).
    const ic = (name) => { const u = name.indexOf('data:') === 0 ? name : './ui-icons/' + name + '.svg'; return '<i class="te-i" style="-webkit-mask-image:url(&quot;' + u + '&quot;);mask-image:url(&quot;' + u + '&quot;)"></i>'; };

    function buildPanel() {
        if (!document.getElementById('track-editor-css')) { const s = document.createElement('style'); s.id = 'track-editor-css'; s.textContent = PANEL_CSS; document.head.appendChild(s); }
        const p = document.createElement('div');
        p.id = 'track-editor-bottom-panel';
        p.innerHTML = '<div class="te-metrics"><span id="te-m-pts"></span><span id="te-m-dist"></span><span id="te-m-seg"></span></div>' +
            '<div class="te-row"><button type="button" class="te-tool" data-tool="cut">' + ic('fi-rr-scissors') + '<span>Cortar</span></button><button type="button" class="te-tool" data-tool="lasso">' + ic('fi-rr-lasso') + '<span>Lazo</span></button><button type="button" class="te-tool" data-tool="split">' + ic('fi-rr-arrows-to-dotted-line') + '<span>Partir</span></button>' +
            '<button type="button" class="te-ico" id="te-undo" title="Deshacer" aria-label="Deshacer">' + ic('fi-rr-left') + '</button><button type="button" class="te-ico" id="te-redo" title="Rehacer" aria-label="Rehacer">' + ic('fi-rr-right') + '</button></div>' +
            '<div class="te-hint" id="te-hint"></div><div class="te-row te-ctx" id="te-ctx"></div>' +
            '<div class="te-row">' + (window.HelpModal ? '<button type="button" class="te-ico" id="te-help" title="Ayuda del editor" aria-label="Ayuda del editor" style="color:#00e5ff">' + ic('fi-rr-interrogation') + '</button>' : '') + '<button type="button" id="te-cancel">✕ Cancelar</button><button type="button" class="te-apply" id="te-apply">✓ Aplicar</button></div>';
        document.body.appendChild(p);
        p.querySelectorAll('.te-tool').forEach(b => b.addEventListener('click', () => setTool(b.dataset.tool)));
        p.querySelector('#te-help')?.addEventListener('click', () => window.HelpModal.open('editor'));
        p.querySelector('#te-undo').addEventListener('click', undo);
        p.querySelector('#te-redo').addEventListener('click', redo);
        p.querySelector('#te-cancel').addEventListener('click', () => close(false));
        p.querySelector('#te-apply').addEventListener('click', () => close(true));
        E.panel = p;
    }

    function refresh() { refreshMap(); refreshPanel(); }
    function refreshPanel() {
        const p = E.panel; if (!p) return;
        const st = E.st, d = pathLength(st.pts), d0 = pathLength(E.orig.pts);
        p.querySelector('#te-m-pts').textContent = 'Puntos: ' + st.pts.length + fmtDelta(st.pts.length - E.orig.pts.length, String);
        p.querySelector('#te-m-dist').textContent = 'Dist: ' + fmtKm(d) + ' km' + fmtDelta(Math.round((d - d0) / 10) * 10, (v) => fmtKm(v) + ' km');
        p.querySelector('#te-m-seg').textContent = 'Seg: ' + (st.breaks.length + 1);
        p.querySelectorAll('.te-tool').forEach(b => b.classList.toggle('on', b.dataset.tool === E.tool));
        p.querySelector('#te-undo').disabled = !E.hist.length || E.busy || !!E.bp;
        p.querySelector('#te-redo').disabled = !E.redo.length || E.busy || !!E.bp;
        p.querySelector('#te-apply').disabled = E.busy || !!E.bp;
        p.querySelectorAll('.te-tool').forEach(b => { b.disabled = !!E.bp || E.busy; });
        const hint = p.querySelector('#te-hint'), ctx = p.querySelector('#te-ctx');
        ctx.innerHTML = '';
        const add = (label, fn, cls, icon) => { const b = document.createElement('button'); b.type = 'button'; b.innerHTML = (icon ? ic(icon) : '') + '<span></span>'; b.lastChild.textContent = label; if (cls) b.className = cls; b.disabled = E.busy; b.addEventListener('click', fn); ctx.appendChild(b); };
        if (E.bp) renderBrouterPanel(hint, ctx, add);
        else if (E.tool === 'cut') {
            if (E.A == null) hint.textContent = 'Toca el track para marcar el punto A';
            else if (E.B == null) hint.textContent = 'Toca el punto B';
            else {
                const a = Math.min(E.A, E.B), b = Math.max(E.A, E.B);
                hint.textContent = 'Tramo A→B: ' + (b - a + 1) + ' puntos · ' + fmtKm(pathLength(st.pts.slice(a, b + 1))) + ' km';
                add('Borrar A→B (recto)', doBridge, 'te-danger', 'fi-rr-trash'); add('Quedarse con A→B', doTrim);
                add('Recalcular tramo', doBrouter, '', 'fi-rr-route'); add('Limpiar A/B', () => { clearSelection(); refresh(); });
            }
        } else if (E.tool === 'lasso') {
            if (!E.sel.size) hint.textContent = 'Dibuja con el dedo alrededor de los puntos a borrar';
            else {
                hint.textContent = E.sel.size + ' puntos seleccionados · puedes dibujar otro lazo para añadir más';
                add('Borrar ' + E.sel.size + ' puntos', doDeleteSel, 'te-danger', 'fi-rr-trash'); add('Cancelar selección', () => { clearSelection(true); refresh(); });
            }
        } else hint.textContent = 'Toca un punto del track para partirlo en dos segmentos';
    }

    // ==================================================================
    // SECCIÓN F: Herramientas
    // ==================================================================
    function setTool(tool) {
        if (E.busy || E.bp) return;
        E.tool = tool; clearSelection(true);
        const m = getMap();
        if (tool === 'lasso') enableLasso(); else disableLasso();
        if (m) m.getCanvas().style.cursor = tool === 'lasso' ? 'crosshair' : 'pointer';
        refresh();
    }
    function screenPts() { const m = getMap(); return E.st.pts.map(p => { const q = m.project([p[0], p[1]]); return [q.x, q.y]; }); }

    function onMapClick(e) {
        if (E.open && !E.busy && E.bp && E.bp.stage === 'manual') { manualAdd([e.lngLat.lng, e.lngLat.lat]); return; }
        if (!E.open || E.busy || E.bp || E.tool === 'lasso') return;
        const idx = nearestIndex(screenPts(), [e.point.x, e.point.y], SNAP_PX);
        if (idx < 0) { toast('Toca más cerca del track'); return; }
        if (E.tool === 'split') {
            if (idx === 0 || idx === E.st.pts.length - 1) { toast('No se puede partir en un extremo'); return; }
            if (E.st.breaks.includes(idx)) { toast('Ya está partido en ese punto'); return; }
            commit(opSplit(E.st, idx)); return;
        }
        if (E.A == null || (E.A != null && E.B != null)) { E.A = idx; E.B = null; }
        else if (idx === E.A) { toast('Elige un punto B distinto'); return; }
        else E.B = idx;
        refresh();
    }
    function range() { return [Math.min(E.A, E.B), Math.max(E.A, E.B)]; }
    function doBridge() {
        const [a, b] = range();
        if (b - a < 2) { toast('Entre A y B no hay puntos que borrar'); return; }
        commit(opBridge(E.st, a, b));
    }
    function doTrim() {
        const [a, b] = range();
        if (a === 0 && b === E.st.pts.length - 1) { toast('A→B ya es todo el track'); return; }
        commit(opTrim(E.st, a, b));
    }
    // ---- Recalcular A→B con BRouter: 1) elegir perfil, 2) ruta de vista previa con un punto arrastrable en el centro ------------------------
    function profileGroups() {
        let g = null;
        try { g = planner().getProfileGroups(); } catch (_) { /* usa la lista de respaldo */ }
        if (!Array.isArray(g) || !g.length) g = [{ label: 'Perfiles', options: [['hiking-mountain', 'Senderismo'], ['trekking', 'Trekking'], ['mtb', 'MTB'], ['gravel', 'Gravel'], ['fastbike', 'Carretera']].map(o => ({ value: o[0], label: o[1] })) }];
        return g.map(x => ({ label: x.label, options: x.options.filter(o => o.value !== 'manual-straight' && o.value !== 'original-track') })).filter(x => x.options.length);
    }
    const MANUAL = 'manual-straight';   // perfil «Punto a punto»: sin planificador, los puntos se marcan a mano
    function profileLabel(v) { if (v === MANUAL) return 'Punto a punto (a mano)'; let l = v; profileGroups().forEach(g => g.options.forEach(o => { if (o.value === v) l = o.label; })); return l; }
    function defaultProfile() {
        if (E.profile === MANUAL) return MANUAL;
        const all = []; profileGroups().forEach(g => g.options.forEach(o => all.push(o.value)));
        const pr = planner().profile;
        return all.includes(E.profile) ? E.profile : (all.includes(pr) ? pr : (all[0] || 'hiking-mountain'));
    }
    function doBrouter() {
        const [a, b] = range();
        E.bp = { a, b, stage: 'profile', profile: defaultProfile(), via: null, coords: null, handle: null, token: 0 };
        refresh();
    }
    function renderBrouterPanel(hint, ctx, add) {
        const bp = E.bp;
        if (bp.stage === 'profile') {
            hint.textContent = 'Elige el perfil para el tramo A→B';
            const sel = document.createElement('select'); sel.className = 'te-sel'; sel.id = 'te-profile';
            profileGroups().forEach(g => {
                const og = document.createElement('optgroup'); og.label = g.label;
                g.options.forEach(o => { const op = document.createElement('option'); op.value = o.value; op.textContent = o.label; if (o.value === bp.profile) op.selected = true; og.appendChild(op); });
                sel.appendChild(og);
            });
            const mg = document.createElement('optgroup'); mg.label = 'Manual';
            const mo = document.createElement('option'); mo.value = MANUAL; mo.textContent = profileLabel(MANUAL); if (bp.profile === MANUAL) mo.selected = true;
            mg.appendChild(mo); sel.insertBefore(mg, sel.firstChild);
            sel.addEventListener('change', () => { bp.profile = sel.value; refreshPanel(); });
            ctx.appendChild(sel);
            if (bp.profile === MANUAL) add('Dibujar a mano', () => { E.profile = MANUAL; if (bp.handle) { try { bp.handle.remove(); } catch (_) { /* ignorar */ } bp.handle = null; } clearGuides(); bp.via = null; bp.stage = 'manual'; bp.manual = bp.manual || []; manualUpdate(); refresh(); }, 'te-apply', 'fi-rr-pencil');
            else add(bp.coords ? 'Recalcular' : 'Calcular', () => {
                const p = planner();
                if (!navigator.onLine) { toast('Sin conexión: el cálculo de ruta no está disponible'); return; }
                if (!p || typeof p.brouterUrl !== 'function' || typeof p.fetchBRouterJson !== 'function') { toast('Cálculo de ruta no disponible'); return; }
                E.profile = bp.profile = sel.value; bp.stage = 'preview'; bpRoute();
            }, 'te-apply', 'fi-rr-route');
            add('Volver', bpCancel);
        } else if (bp.stage === 'manual') {
            const n = (bp.manual || []).length;
            hint.textContent = n ? 'Toca el mapa para seguir añadiendo puntos · ' + n + (n === 1 ? ' punto · ' : ' puntos · ') + fmtKm(pathLength(bp.coords)) + ' km' : 'Toca el mapa para añadir puntos entre A y B (líneas rectas, sin planificador)';
            add('Usar este tramo', bpAccept, 'te-apply');
            add('Quitar último punto', () => { if (bp.manual.length) { bp.manual.pop(); manualUpdate(); refresh(); } });
            add('Perfil: ' + profileLabel(MANUAL), () => { bp.stage = 'profile'; refreshPanel(); });
            add('Descartar tramo', bpCancel);
            ctx.querySelectorAll('button')[1].disabled = !n;
        } else {
            hint.textContent = E.busy ? 'Calculando ruta…' : (bp.coords ? 'Arrastra el punto amarillo (verás la distancia a A y a B) y suéltalo donde quieras que pase la ruta · ' + fmtKm(pathLength(bp.coords)) + ' km' : '');
            add('Usar este tramo', bpAccept, 'te-apply');
            add('Perfil: ' + profileLabel(bp.profile), () => { bp.stage = 'profile'; refreshPanel(); });
            add('Descartar tramo', bpCancel);
            ctx.querySelectorAll('button').forEach(b => { b.disabled = E.busy; });
        }
    }
    const normCoord = (c, ref) => (c.length > 2 ? [c[0], c[1], c[2]] : [c[0], c[1], ref && ref[2] !== undefined ? ref[2] : 0]);
    // Punto del centro del recorrido (por distancia) y vértice más cercano a un punto dado
    function midOf(coords) {
        const half = pathLength(coords) / 2; let acc = 0;
        for (let i = 1; i < coords.length; i++) { const d = haversine(coords[i - 1], coords[i]); if (acc + d >= half) { const t = d ? (half - acc) / d : 0; return [coords[i - 1][0] + (coords[i][0] - coords[i - 1][0]) * t, coords[i - 1][1] + (coords[i][1] - coords[i - 1][1]) * t]; } acc += d; }
        return [coords[0][0], coords[0][1]];
    }
    function closestOf(coords, ll) { let best = coords[0], bd = Infinity; coords.forEach(c => { const d = haversine(c, ll); if (d < bd) { bd = d; best = c; } }); return [best[0], best[1]]; }

    async function bpRoute() {
        const bp = E.bp, p = planner(); if (!bp) return;
        const pa = E.st.pts[bp.a], pb = E.st.pts[bp.b];
        const ll = [pa].concat(bp.via ? [bp.via] : [], [pb]).map(q => q[0] + ',' + q[1]).join('|');
        const tok = ++bp.token; E.busy = true; refreshPanel();
        let ok = false;
        try {
            const data = await p.fetchBRouterJson(p.brouterUrl(ll, bp.profile));
            if (!E.open || E.bp !== bp || tok !== bp.token) return;
            const c = data && data.features && data.features[0] && data.features[0].geometry && data.features[0].geometry.coordinates;
            if (!Array.isArray(c) || c.length < 2) throw new Error('sin ruta');
            bp.coords = [pa].concat(c.slice(1, -1).map(x => normCoord(x, pa)), [pb]);
            ok = true;
        } catch (err) {
            if (!E.open || E.bp !== bp || tok !== bp.token) return;
            toast('No se pudo calcular ese tramo');
        }
        E.busy = false;
        if (ok) placeHandle(bp.via ? closestOf(bp.coords, bp.via) : midOf(bp.coords));
        else if (bp.handle && bp.handlePos) bp.handle.setLngLat(bp.handlePos);   // vuelve a donde estaba
        refresh();
    }
    // Líneas guía discontinuas A→punto y punto→B con la distancia en línea recta, que se actualizan mientras se arrastra.
    const fmtDist = (m) => (m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(2).replace('.', ',') + ' km');
    function guideLabel(bp, key, ll, text) {
        if (typeof maplibregl === 'undefined') return;
        let mk = bp.guides[key];
        if (!mk) {
            const el = document.createElement('div');
            el.style.cssText = 'color:#000;font:700 13px system-ui,sans-serif;white-space:nowrap;pointer-events:none;text-shadow:-1px -1px 0 #fff,1px -1px 0 #fff,-1px 1px 0 #fff,1px 1px 0 #fff,0 0 4px #fff';
            mk = bp.guides[key] = new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(getMap());
        }
        mk.setLngLat(ll); mk.getElement().textContent = text;
    }
    function updateGuides(v) {
        const bp = E.bp; if (!bp) return;
        const pa = E.st.pts[bp.a], pb = E.st.pts[bp.b], pv = [v.lng, v.lat];
        bp.guides = bp.guides || {};
        setSrc(IDS.guide, fc([lineFeature([pa, pv], {}), lineFeature([pv, pb], {})]));
        guideLabel(bp, 'a', [(pa[0] + pv[0]) / 2, (pa[1] + pv[1]) / 2], fmtDist(haversine(pa, pv)));
        guideLabel(bp, 'b', [(pb[0] + pv[0]) / 2, (pb[1] + pv[1]) / 2], fmtDist(haversine(pv, pb)));
    }
    function clearGuides() {
        const bp = E.bp;
        if (bp && bp.guides) { Object.keys(bp.guides).forEach(k => { try { bp.guides[k].remove(); } catch (_) { /* ignorar */ } }); bp.guides = {}; }
        setSrc(IDS.guide, fc([]));
    }

    function placeHandle(ll) {
        const bp = E.bp, m = getMap(); if (!bp || typeof maplibregl === 'undefined') return;
        bp.handlePos = ll;
        if (bp.handle) { bp.handle.setLngLat(ll); return; }
        const el = document.createElement('div');
        el.style.cssText = 'width:20px;height:20px;border-radius:50%;background:#ffeb3b;border:2px solid #121214;box-shadow:0 1px 4px rgba(0,0,0,.5);cursor:grab;touch-action:none';
        bp.handle = new maplibregl.Marker({ element: el, draggable: true }).setLngLat(ll).addTo(m);
        bp.handle.on('drag', () => { if (E.bp === bp) updateGuides(bp.handle.getLngLat()); });
        bp.handle.on('dragend', () => {
            clearGuides();
            if (!E.bp || E.bp !== bp || E.busy) return;
            const v = bp.handle.getLngLat(); bp.via = [v.lng, v.lat]; bpRoute();
        });
    }
    // ---- Punto a punto: los puntos se marcan a mano sobre el mapa; la altitud se interpola entre A y B según la distancia ----
    function manualUpdate() {
        const bp = E.bp; if (!bp) return;
        const pa = E.st.pts[bp.a], pb = E.st.pts[bp.b], ll = [pa].concat(bp.manual, [pb]);
        const ea = pa[2] !== undefined ? pa[2] : 0, eb = pb[2] !== undefined ? pb[2] : ea, total = pathLength(ll) || 1;
        let acc = 0;
        bp.coords = ll.map((q, i) => {
            if (i > 0) acc += haversine(ll[i - 1], q);
            if (i === 0) return pa; if (i === ll.length - 1) return pb;
            return [q[0], q[1], Math.round((ea + (eb - ea) * (acc / total)) * 10) / 10];
        });
    }
    function manualAdd(lngLat) {
        const bp = E.bp; if (!bp || bp.stage !== 'manual') return;
        bp.manual.push(lngLat); manualUpdate(); refresh();
    }
    function bpClear() {
        const bp = E.bp; if (!bp) return;
        clearGuides();
        if (bp.handle) { try { bp.handle.remove(); } catch (_) { /* ignorar */ } }
        E.bp = null; E.busy = false;
    }
    function bpCancel() { bpClear(); refresh(); }
    function bpAccept() {
        const bp = E.bp; if (!bp || !bp.coords || E.busy) return;
        if (bp.stage === 'manual' && !bp.manual.length) { toast('Añade al menos un punto'); return; }
        const a = bp.a, b = bp.b, mid = bp.coords.slice(1, -1);
        bpClear();
        commit(opReplace(E.st, a, b, mid));
    }
    function doDeleteSel() {
        if (E.st.pts.length - E.sel.size < 2) { toast('El track no puede quedar con menos de 2 puntos'); return; }
        commit(opDeleteSet(E.st, E.sel));
    }

    // ---- Lazo libre -----------------------------------------------------------------------------------------
    function enableLasso() {
        const m = getMap(); if (!m || E.canvas) return;
        const c = document.createElement('canvas'), box = m.getContainer();
        c.id = 'track-editor-lasso';
        c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:5;touch-action:none;cursor:crosshair';
        box.appendChild(c);
        E.canvas = c; sizeCanvas();
        try { m.dragPan.disable(); } catch (_) { /* ignorar */ }
        c.addEventListener('pointerdown', onLassoDown); c.addEventListener('pointermove', onLassoMove);
        c.addEventListener('pointerup', onLassoUp); c.addEventListener('pointercancel', onLassoCancel);
        window.addEventListener('resize', sizeCanvas);
    }
    function disableLasso() {
        const m = getMap();
        if (E.canvas) {
            window.removeEventListener('resize', sizeCanvas);
            E.canvas.remove(); E.canvas = null;
        }
        E.lasso = null;
        try { if (m) m.dragPan.enable(); } catch (_) { /* ignorar */ }
    }
    function sizeCanvas() {
        const c = E.canvas; if (!c) return;
        const r = c.getBoundingClientRect(), k = window.devicePixelRatio || 1;
        c.width = Math.round(r.width * k); c.height = Math.round(r.height * k);
        c.getContext('2d').setTransform(k, 0, 0, k, 0, 0);
    }
    function clearLassoCanvas() { const c = E.canvas; if (c) c.getContext('2d').clearRect(0, 0, c.width, c.height); }
    function lassoXY(e) { const r = E.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
    function drawLasso() {
        const c = E.canvas, pts = E.lasso; if (!c || !pts) return;
        const ctx = c.getContext('2d'); ctx.clearRect(0, 0, c.width, c.height);
        if (pts.length < 2) return;
        ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath(); ctx.fillStyle = 'rgba(0,229,255,.18)'; ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = '#00e5ff'; ctx.lineJoin = 'round'; ctx.stroke();
    }
    function onLassoDown(e) {
        if (E.busy || (E.lasso && e.isPrimary === false)) return;
        e.preventDefault();
        try { E.canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignorar */ }
        E.lasso = [lassoXY(e)]; drawLasso();
    }
    function onLassoMove(e) {
        if (!E.lasso) return;
        e.preventDefault();
        const xy = lassoXY(e), last = E.lasso[E.lasso.length - 1];
        if (Math.hypot(xy[0] - last[0], xy[1] - last[1]) >= 3) { E.lasso.push(xy); drawLasso(); }
    }
    function onLassoUp(e) {
        if (!E.lasso) return;
        e.preventDefault();
        const poly = E.lasso; E.lasso = null; clearLassoCanvas();
        if (poly.length < 3) return;
        const sp = screenPts(), before = E.sel.size;
        sp.forEach((q, i) => { if (pointInPolygon(q, poly)) E.sel.add(i); });
        if (E.sel.size === before) toast('El lazo no ha capturado puntos nuevos');
        refresh();
    }
    function onLassoCancel() { E.lasso = null; clearLassoCanvas(); }

    // ==================================================================
    // SECCIÓN G: Ciclo de vida (abrir / aplicar / cancelar)
    // ==================================================================
    function onKeyDown(e) {
        if (!E.open) return;
        const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
        if (mod && k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
        else if (mod && (k === 'y' || (k === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
        else if (k === 'escape') { e.preventDefault(); if (E.bp) bpCancel(); else if (E.A != null || E.sel.size) { clearSelection(true); refresh(); } else close(false); }
    }

    // Rango de vértices [a, b] del track que corresponde a un tramo del planificador (sc = sus coordenadas).
    // Candidatos a 'a' = vértices cercanos al primer punto del tramo; 'b' = el más cercano al último punto, después de 'a'.
    // Gana el par cuya longitud se parece más a la del tramo (resuelve rutas que pasan dos veces por el mismo sitio).
    function rangeOfSegment(pts, sc) {
        if (!Array.isArray(sc) || sc.length < 2 || pts.length < 2) return null;
        const cum = new Float64Array(pts.length);
        for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + haversine(pts[i - 1], pts[i]);
        const first = sc[0], last = sc[sc.length - 1], segLen = pathLength(sc);
        const dF = pts.map(q => haversine(q, first));
        const minF = Math.min.apply(null, dF), limF = Math.max(minF + 5, 15);
        let best = null;
        for (let a = 0; a < pts.length - 1; a++) {
            if (dF[a] > limF) continue;
            let b = -1, bd = Infinity;
            for (let i = a + 1; i < pts.length; i++) { const d = haversine(pts[i], last); if (d < bd) { bd = d; b = i; } }
            if (b < 0) continue;
            const score = dF[a] + bd + Math.abs((cum[b] - cum[a]) - segLen) * 0.5;
            if (!best || score < best.score) best = { a, b, score };
        }
        return best && best.b > best.a ? [best.a, best.b] : null;
    }

    // opts (opcional): { coords } = geometría de un tramo del planificador; el editor se abre con ese tramo ya marcado como A→B.
    function open(opts) {
        const p = planner(), m = getMap();
        if (E.open) return;
        if (!p || !m) return;
        const coords = activeCoords();
        if (!coords || coords.length < 2) { toast('No hay ninguna ruta que editar'); return; }
        if ((p._pendingCalcs || 0) > 0) { toast('Espera a que termine el cálculo de la ruta'); return; }
        if (!window.TrackImporter || !p._originalTrackHooked) { toast('El editor necesita track-importer.js cargado'); return; }

        document.getElementById('side-panel-planner-options')?.classList.remove('active');
        ['side-panel-points-list', 'side-panel-profiles', 'side-panel-maps'].forEach(id => document.getElementById(id)?.classList.remove('active'));

        const pts = coords.map(c => (c.length > 2 ? [c[0], c[1], c[2]] : [c[0], c[1]]));
        E.orig = { pts }; E.st = E.init = { pts, breaks: [] }; E.hist = []; E.redo = []; E.A = E.B = null; E.sel = new Set(); E.tool = 'cut'; E.busy = false;
        E.saved = { unlocked: p.isTouchAddEnabled, panels: {} };
        p.setEditUnlocked(false, true);
        ['route-planner-bottom-panel', 'planner-zoom-controls', 'planner-btn-touch-lock'].forEach(id => {
            const el = document.getElementById(id); if (el) { E.saved.panels[id] = el.style.display; el.style.display = 'none'; }
        });
        (p.markers || []).forEach(mk => { try { mk.getElement().style.visibility = 'hidden'; } catch (_) { /* ignorar */ } });

        E.open = true;
        buildPanel();
        ensureLayers();
        E.onStyle = () => { ensureLayers(); };
        if (typeof p.on === 'function') p.on('map:style-loaded', E.onStyle);
        E.onClick = onMapClick; m.on('click', E.onClick);
        E.onKey = onKeyDown; document.addEventListener('keydown', E.onKey);
        try { m.getCanvas().style.cursor = 'pointer'; } catch (_) { /* ignorar */ }
        if (opts && opts.coords) {
            const r = rangeOfSegment(E.st.pts, opts.coords);
            if (r) {
                E.A = r[0]; E.B = r[1];
                try {
                    const b = new maplibregl.LngLatBounds();
                    E.st.pts.slice(r[0], r[1] + 1).forEach(q => b.extend([q[0], q[1]]));
                    m.fitBounds(b, { padding: { top: 90, left: 40, right: 40, bottom: 330 }, duration: 400, maxZoom: 17 });
                } catch (_) { /* sin encuadre */ }
            } else toast('No se pudo localizar el tramo en el track');
        }
        refresh();
    }

    function teardown() {
        const m = getMap(), p = planner();
        E.open = false;
        bpClear();
        disableLasso();
        if (m) {
            try { m.off('click', E.onClick); m.getCanvas().style.cursor = ''; } catch (_) { /* ignorar */ }
        }
        if (p && typeof p.off === 'function' && E.onStyle) p.off('map:style-loaded', E.onStyle);
        document.removeEventListener('keydown', E.onKey);
        Object.keys(E.markers).forEach(k => { if (E.markers[k]) E.markers[k].remove(); E.markers[k] = null; });
        removeLayers();
        restorePlannerLayers();
        if (E.panel) { E.panel.remove(); E.panel = null; }
        if (E.saved) {
            Object.keys(E.saved.panels).forEach(id => { const el = document.getElementById(id); if (el) el.style.display = E.saved.panels[id]; });
            if (p) {
                (p.markers || []).forEach(mk => { try { mk.getElement().style.visibility = ''; } catch (_) { /* ignorar */ } });
                p.setEditUnlocked(!!E.saved.unlocked, true);
            }
        }
        E.onStyle = E.onClick = E.onKey = null;
    }

    // Reconstruye puntos y tramos 'original-track' (mismo patrón que TrackImporter.injectOriginalTrackEditable).
    async function applyToPlanner() {
        const p = planner(), st = E.st;
        const ctl = buildControl(st, MAX_NODES);
        p.points = ctl.nodes.map((idx, i) => ({ coords: st.pts[idx].length > 2 ? st.pts[idx] : [st.pts[idx][0], st.pts[idx][1], 0], name: i === 0 ? 'Inicio' : (i === ctl.nodes.length - 1 ? 'Fin' : 'Paso') }));
        p.segments = ctl.pieces.map((pc, i) => ({
            name: 'Tramo Editado ' + (i + 1), color: SEG_COLORS[pc.seg % SEG_COLORS.length], profile: 'original-track',
            coordinates: st.pts.slice(pc.from, pc.to + 1).map(c => (c.length > 2 ? c : [c[0], c[1], 0]))
        }));
        p.renderMarkers();
        p.renderActiveDrawerTab();
        await p.calcularRutaBRouter();
        if (typeof p.activateRouteVariant === 'function') p.activateRouteVariant(0);
        if (typeof p.updateAltButtonVisibility === 'function') p.updateAltButtonVisibility();
    }

    async function close(apply) {
        if (!E.open || E.busy) return;
        if (!apply) { teardown(); return; }
        if (E.st === E.init) { toast('No hay cambios que aplicar'); teardown(); return; }
        E.busy = true;
        teardown();   // restaura la interfaz y el planificador; E.st se conserva para volcarlo
        try {
            await applyToPlanner();
            toast('Cambios aplicados al track');
        } catch (err) {
            console.error('TrackEditor: no se pudieron aplicar los cambios', err);
            toast('No se pudieron aplicar los cambios');
        }
        E.busy = false;
    }

    // Tarjeta del panel de opciones (delegado: sobrevive a re-render del panel).
    document.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('#planner-track-editor-card')) { e.preventDefault(); open(); }
    });

    window.TrackEditor = { open, close, undo, redo, setTool, isOpen: () => E.open, _geo, _state: E };
})();
