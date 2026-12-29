// ==========================================
// ROUTE-VARIANTS.JS - Rutas alternativas manuales (varias rutas planificadas a mano en la misma sesión)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Módulo independiente (window.RouteVariants) que se engancha al planificador (window.RoutePlanner) sin modificar
// app-planner.js, route-actions.js ni exporter.js. Permite planificar una ruta, "validarla" y planificar otra (hasta MAX_VARIANTS
// en total) que se ve punteada junto a las demás. Las variantes se exportan exactamente igual que las alternativas de BRouter,
// porque se publican en planner.routesList (la ruta activa es la principal y el resto, alternativas; ver exporter.getAltRoutes).
//
// Modelo:
//   V.list   = null mientras no hay variantes (el planificador funciona como siempre) o un array
//              [{ name, points, segments, route }]. 'points' y 'segments' son la copia de trabajo de cada variante y 'route' el
//              objeto de planner.routesList (coordinates, voiceHints, distKm, timeStr, ascent, descent, name) o null si aún no
//              tiene ruta calculada.
//   V.active = índice de la variante que se está editando. Sus puntos y tramos viven en planner.points / planner.segments;
//              al cambiar de variante se guardan en V.list y se cargan los de la otra.
//
// Flujo:
//   - «Nueva en blanco» / «Duplicar y modificar» (pestaña Acciones, tarjeta «Rutas alternativas»): validan la ruta actual (debe
//     estar calculada y al día) y crean una variante nueva que pasa a ser la activa.
//   - Botón de alternar del planificador (#planner-alt-switcher): pasa a la siguiente variante (cíclico), mostrando n/N.
//   - Una variante en blanco que se abandona sin ruta calculada se descarta. Si solo queda una variante se sale del modo.
//
// Integración con app-planner.js (solo mediante su API pública):
//   - 'route:calculated': tras cada cálculo (modo B o undo de unir tramos) la ruta nueva se guarda en la variante activa y
//     routesList se reconstruye con todas las variantes (planner.calcularRutaBRouter reemplaza routesList por una sola ruta).
//   - 'route:cleared': con reason 'clearAll' («Borrar todo», importar otra ruta) se sale del modo variantes y se descartan todas; si no
//     (p. ej. menos de 2 puntos) la variante activa se queda sin ruta y las demás se conservan.
//   - Envuelve calcularRutaBRouter (pone maxAlternatives = 0 durante el cálculo: las alternativas automáticas de BRouter y las
//     manuales no se mezclan), cycleAlternativeRoute, updateAltButtonVisibility, activateRouteVariant (solo el contador n/N)
//     y renderActiveDrawerTab (añade la tarjeta en la pestaña Acciones).
//   - Con la variante activa sin ruta, routesList = [] y las demás se dibujan con la capa propia 'otromundo-variants-ref'.
//   - Emite 'variant:changed' { index, count } al cambiar de variante (por si otro módulo debe reiniciar su estado interno).
//
// Deshacer (planner-undo.js): al crear, cambiar o quitar una variante se llama a PlannerUndo.clear() (sus pasos guardan los puntos
// y la lista de rutas de una sola variante). Dentro de una variante el deshacer funciona como siempre: al restaurar activa una ruta
// y el evento 'route:calculated' reconstruye la lista; si deja menos de 2 puntos, updateAltButtonVisibility deja la variante sin ruta.
// La tarjeta también se reinserta tras cada renderActionsDrawer() de route-actions.js (se envuelve en el prototipo de
// RouteActionsManager), porque ese archivo repinta la pestaña Acciones directamente en varios sitios.
// Límite: el historial de rutas (planner-history.js) guarda solo la variante que esté activa.
// ------------------------------------------------------------------
(function () {
    'use strict';

    const MAX_VARIANTS = 4;
    const ALT_COLORS = ['#ff9800', '#ab47bc', '#4caf50'];   // los mismos que usa paintAllRoutes para las rutas inactivas
    const REF_ID = 'otromundo-variants-ref';
    const V = { list: null, active: 0, busy: false };
    let P = null;

    const getMap = () => (typeof map !== 'undefined' && map) || window.map || null;
    const toast = (m) => { try { P.showToast(m); } catch (_) { /* sin toast */ } };
    const clonePts = (a) => (a || []).map((p) => ({ ...p, coords: [...p.coords] }));
    const cloneSegs = (a) => (a || []).map((s) => ({ ...s }));
    const routesOf = () => V.list.map((v) => v.route).filter(Boolean);
    const colorAt = (pos) => ALT_COLORS[(pos - 1) % ALT_COLORS.length] || '#ff9800';
    // Cada cambio de variante reinicia el deshacer de puntos (planner-undo.js): sus pasos guardan puntos y rutas de UNA variante.
    const resetUndo = () => { try { if (window.PlannerUndo) window.PlannerUndo.clear(); } catch (_) { /* opcional */ } };
    const ICO = {
        trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v5M14 11v5"></path></svg>',
        plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>',
        copy: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V6a2 2 0 0 1 2-2h9"></path></svg>',
        warn: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 21h20L12 3Z"></path><line x1="12" y1="10" x2="12" y2="14"></line><circle cx="12" cy="17.5" r=".6"></circle></svg>'
    };
    const fmtStats = (r) => (r ? `${r.distKm} km · +${r.ascent} m` : 'sin ruta');

    // ------------------------------------------------------------------
    // Capa de referencia (solo cuando la variante activa aún no tiene ruta)
    // ------------------------------------------------------------------
    function removeRefs() {
        const m = getMap(); if (!m) return;
        try { if (m.getLayer(REF_ID + '-l')) m.removeLayer(REF_ID + '-l'); if (m.getSource(REF_ID)) m.removeSource(REF_ID); } catch (_) { /* ignorar */ }
    }
    function drawRefs() {
        const m = getMap(); if (!m || !V.list) return;
        removeRefs();
        const feats = routesOf().map((r, i) => ({ type: 'Feature', properties: { c: colorAt(i + 1) }, geometry: { type: 'LineString', coordinates: r.coordinates.map((c) => [c[0], c[1]]) } }));
        if (!feats.length) return;
        try {
            m.addSource(REF_ID, { type: 'geojson', data: { type: 'FeatureCollection', features: feats } });
            m.addLayer({ id: REF_ID + '-l', type: 'line', source: REF_ID, layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'c'], 'line-width': 3.5, 'line-opacity': 0.7, 'line-dasharray': [3, 2] } });
        } catch (_) { /* estilo en recarga */ }
    }

    // ------------------------------------------------------------------
    // Sincronización con el planificador
    // ------------------------------------------------------------------
    function refreshCounter() {
        const counter = document.getElementById('alt-counter');
        if (counter && V.list) counter.innerText = `${V.active + 1}/${V.list.length}`;
        const btn = document.getElementById('planner-alt-switcher');
        if (btn && V.list) btn.style.display = V.list.length > 1 ? 'flex' : 'none';
    }

    function clearWorkArea() {   // equivale a lo que hace clearAllPoints con el mapa, sin tocar el estado de las demás variantes
        P.clearRoute();
        (P.markers || []).forEach((mk) => { try { mk.remove(); } catch (_) { /* ignorar */ } });
        P.markers = [];
        ['_segmentMarkers', '_minMaxMarkers'].forEach((k) => { if (P[k]) { P[k].forEach((mk) => { try { mk.remove(); } catch (_) { /* ignorar */ } }); P[k] = []; } });
        P.currentRouteData = null;
        P.updateStats('--', '--', '--', '--');
        P.hideGraph();
    }

    // Reconstruye planner.routesList con las rutas de todas las variantes y repinta.
    function sync() {
        if (!V.list) return;
        const cur = V.list[V.active];
        const routes = routesOf();
        routes.forEach((r, i) => { r.index = i; });
        if (cur.route) {
            removeRefs();
            P.routesList = routes;
            P.currentRouteIndex = routes.indexOf(cur.route);
            V.busy = true;
            try { P.activateRouteVariant(P.currentRouteIndex); } finally { V.busy = false; }
        } else {
            P.routesList = [];
            P.currentRouteIndex = 0;
            drawRefs();
        }
        P.updateAltButtonVisibility();
        refreshCounter();
    }

    function saveActive() {
        const v = V.list[V.active];
        v.points = clonePts(P.points);
        v.segments = cloneSegs(P.segments);
    }

    // Carga en el planificador los puntos y tramos de la variante activa.
    function load() {
        const v = V.list[V.active];
        P._calcToken = (P._calcToken || 0) + 1;   // descarta cálculos pendientes de la variante anterior
        P.points = clonePts(v.points);
        P.segments = cloneSegs(v.segments);
        P._mergeUndo = null; clearTimeout(P._mergeUndoTimer);
        P.segSelectMode = false; P.selectedSegs = new Set(); P.mergeChoice = null;
        P.routeStale = false;
        if (!v.route) clearWorkArea();
        sync();
        if (v.route) { try { P.refreshPointsOutOfRangeState(); } catch (_) { /* opcional */ } } else P.renderMarkers();
        P.renderActiveDrawerTab();
        resetUndo();
        P.emit('variant:changed', { index: V.active, count: V.list.length });
    }

    // ------------------------------------------------------------------
    // Operaciones
    // ------------------------------------------------------------------
    function ready() {
        if ((P._pendingCalcs || 0) > 0) { toast('Espera a que termine el cálculo de la ruta'); return false; }
        return true;
    }

    function create(mode) {   // 'blank' | 'dup'
        if (!ready()) return;
        if (!V.list) {
            const r = P.routesList && P.routesList[P.currentRouteIndex];
            if (!r || P.routeStale || P.points.length < 2) { toast('Calcula primero la ruta principal'); return; }
            if (P.routesList.length > 1) toast('Se conserva solo la ruta activa como principal');
            V.list = [{ name: 'Principal', points: clonePts(P.points), segments: cloneSegs(P.segments), route: r }];
            V.active = 0;
            r.name = 'Principal';
        } else {
            if (V.list.length >= MAX_VARIANTS) { toast(`Máximo ${MAX_VARIANTS} rutas`); return; }
            const cur = V.list[V.active];
            if (!cur.route) { toast('Termina de planificar esta ruta antes de crear otra'); return; }
            if (P.routeStale) { toast('La ruta tiene cambios sin calcular'); return; }
            saveActive();
        }
        const src = V.list[V.active];
        const name = `Alternativa ${V.list.length}`;
        const v = mode === 'dup'
            ? { name, points: clonePts(src.points), segments: cloneSegs(src.segments), route: { ...src.route, name } }
            : { name, points: [], segments: [], route: null };
        V.list.push(v);
        V.active = V.list.length - 1;
        load();
        toast(mode === 'dup' ? 'Copia creada: modifica lo que quieras' : 'Planifica la nueva ruta: las anteriores se ven punteadas');
    }

    function switchTo(i) {
        if (!V.list || i === V.active || i < 0 || i >= V.list.length) return;
        if (!ready()) return;
        const cur = V.list[V.active];
        if (cur.route && P.routeStale) { toast('La ruta tiene cambios sin calcular'); return; }
        if (!cur.route) {   // variante abandonada sin ruta: se descarta
            V.list.splice(V.active, 1);
            if (i > V.active) i--;
        } else saveActive();
        V.active = i;
        if (!exitIfSingle()) load();
    }

    function removeAt(i) {
        if (!V.list || V.list.length < 2 || !ready()) return;
        const wasActive = i === V.active;
        V.list.splice(i, 1);
        if (wasActive) V.active = Math.min(i, V.list.length - 1); else if (i < V.active) V.active--;
        if (exitIfSingle()) return;
        if (wasActive) load(); else { sync(); P.renderActiveDrawerTab(); resetUndo(); }
    }

    // Con una sola variante se sale del modo y el planificador vuelve a funcionar como siempre.
    function exitIfSingle() {
        if (!V.list || V.list.length > 1) return false;
        const v = V.list[0];
        V.list = null; V.active = 0;
        removeRefs();
        P._calcToken = (P._calcToken || 0) + 1;
        P.points = clonePts(v.points); P.segments = cloneSegs(v.segments);
        if (v.route) {
            P.routesList = [v.route]; P.currentRouteIndex = 0; P.routeStale = false;
            V.busy = true; try { P.activateRouteVariant(0); } finally { V.busy = false; }
        } else { clearWorkArea(); P.routesList = []; P.renderMarkers(); }
        P.updateAltButtonVisibility();
        P.renderActiveDrawerTab();
        resetUndo();
        P.emit('variant:changed', { index: 0, count: 1 });
        return true;
    }

    // ------------------------------------------------------------------
    // Tarjeta «Rutas alternativas» (pestaña Acciones)
    // ------------------------------------------------------------------
    const CARD_ID = 'route-variants-card';
    let moreOpen = false;   // el «Saber más» sigue abierto aunque la tarjeta se repinte
    const stop = (el) => ['click', 'focus', 'touchstart', 'pointerdown', 'keydown'].forEach((e) => el.addEventListener(e, (ev) => ev.stopPropagation()));

    function buildCard() {
        const card = document.createElement('div');
        card.id = CARD_ID;
        card.style.cssText = 'display:flex;flex-direction:column;gap:8px;background:rgba(0,229,255,0.07);border:1px solid rgba(0,229,255,0.3);border-radius:10px;padding:10px 12px;width:100%;box-sizing:border-box;';
        const title = document.createElement('div');
        title.style.cssText = 'font-size:.86rem;font-weight:bold;color:#00e5ff;';
        title.innerText = 'Rutas alternativas manuales';
        const hint = document.createElement('div');
        hint.style.cssText = 'font-size:.72rem;color:#aaa;line-height:1.35;';
        hint.innerText = V.list
            ? 'Toca una ruta para editarla. Las demás se ven punteadas y se exportan como alternativas.'
            : 'Valida esta ruta y planifica otra distinta a mano. Todas se exportan juntas.';
        card.appendChild(title);
        card.appendChild(hint);
        const more = document.createElement('details');
        more.style.cssText = 'font-size:.72rem;';
        more.open = moreOpen; more.addEventListener('toggle', () => { moreOpen = more.open; });
        const sum = document.createElement('summary');
        sum.style.cssText = 'color:#00e5ff;font-weight:bold;cursor:pointer;user-select:none;padding:2px 0;';
        sum.innerText = 'Saber más';
        const body = document.createElement('div');
        body.style.cssText = 'color:#bbb;line-height:1.4;margin-top:5px;display:flex;flex-direction:column;gap:5px;';
        ['Construyes tú rutas distintas (hasta 4), con otros puntos, perfil o incluso otro motor. Sirven para planes B, variantes de dificultad o para comparar motores.',
         '«Nueva en blanco» empieza una ruta desde cero; «Duplicar y modificar» parte de la actual. Las demás se ven punteadas y se exportan como alternativas.',
         'No son las «Alternativas automáticas» del panel de perfiles, que BRouter calcula solo entre los mismos puntos. Al crear una ruta manual, esas se desactivan.']
            .forEach((t) => { const d = document.createElement('div'); d.innerText = t; body.appendChild(d); });
        more.appendChild(sum); more.appendChild(body);
        stop(more);
        card.appendChild(more);

        const rows = V.list || [{ name: 'Principal', route: P.routesList && P.routesList[P.currentRouteIndex] }];
        const routes = V.list ? routesOf() : [];
        rows.forEach((v, i) => {
            const isActive = V.list ? i === V.active : true;
            const row = document.createElement('div');
            row.style.cssText = `display:flex;align-items:center;gap:8px;background:${isActive ? 'rgba(0,229,255,0.12)' : 'rgba(255,255,255,0.04)'};border:1px solid ${isActive ? 'rgba(0,229,255,0.5)' : 'rgba(255,255,255,0.08)'};border-radius:8px;padding:6px 8px;`;
            const pos = v.route ? routes.indexOf(v.route) : -1;
            const dot = document.createElement('span');
            dot.style.cssText = `width:12px;height:12px;border-radius:50%;flex-shrink:0;background:${isActive ? '#00e5ff' : colorAt(Math.max(pos, 1))};`;
            const inp = document.createElement('input');
            inp.type = 'text'; inp.maxLength = 40; inp.value = v.name; stop(inp);
            inp.style.cssText = 'flex:1;min-width:0;background:transparent;border:none;border-bottom:1px dashed rgba(255,255,255,0.25);color:#fff;font-size:.82rem;padding:2px 3px;outline:none;';
            inp.addEventListener('input', () => { if (!V.list) return; v.name = inp.value.trim() || `Alternativa ${i + 1}`; if (v.route) v.route.name = v.name; });
            const info = document.createElement('span');
            info.style.cssText = 'font-size:.7rem;color:#bbb;white-space:nowrap;';
            info.innerText = fmtStats(v.route);
            row.appendChild(dot); row.appendChild(inp); row.appendChild(info);
            if (V.list && !isActive) {
                const go = document.createElement('button');
                go.type = 'button'; go.innerText = 'Editar';
                go.style.cssText = 'flex-shrink:0;border:none;border-radius:6px;padding:5px 9px;font-size:.72rem;font-weight:bold;cursor:pointer;background:#00e5ff;color:#121212;';
                go.addEventListener('click', (e) => { e.stopPropagation(); switchTo(i); });
                row.appendChild(go);
            }
            if (V.list && V.list.length > 1) {
                const del = document.createElement('button');
                del.type = 'button'; del.innerHTML = ICO.trash; del.title = 'Quitar esta ruta'; del.setAttribute('aria-label', 'Quitar ' + v.name);
                del.style.cssText = 'flex-shrink:0;border:none;border-radius:6px;padding:6px 8px;cursor:pointer;display:flex;background:rgba(255,82,82,0.15);color:#ff8a80;';
                del.addEventListener('click', (e) => { e.stopPropagation(); if (window.confirm(`¿Quitar «${v.name}»?`)) removeAt(i); });
                row.appendChild(del);
            }
            card.appendChild(row);
            // Las zonas a evitar son globales: solo se recalcula la ruta que editas. Las demás pueden haberse calculado antes
            // de cambiar las zonas, así que se avisa si su trazado las cruza (con las zonas activas actuales).
            const AZ = window.AvoidZones;
            const hits = (AZ && typeof AZ.crossingLabels === 'function' && v.route) ? AZ.crossingLabels(v.route.coordinates) : [];
            if (hits.length) {
                const w = document.createElement('div');
                w.style.cssText = 'display:flex;align-items:flex-start;gap:5px;font-size:.7rem;color:#ff8a80;line-height:1.3;margin:-3px 0 0 6px;';
                w.innerHTML = ICO.warn + '<span></span>';
                w.lastChild.textContent = `Cruza ${hits.length === 1 ? 'la zona' : 'las zonas'} a evitar: ${hits.join(', ')}.` + (isActive ? ' Recalcula la ruta.' : ' Ábrela con «Editar» y recalcula para esquivarla.');
                card.appendChild(w);
            }
        });

        if (V.list && !V.list[V.active].route) {
            const w = document.createElement('div');
            w.style.cssText = 'font-size:.72rem;color:#ffcc80;';
            w.innerText = 'Esta ruta aún está vacía: marca puntos en el mapa. Si cambias de ruta sin calcularla, se descarta.';
            card.appendChild(w);
        }

        const btns = document.createElement('div');
        btns.style.cssText = 'display:flex;gap:6px;';
        const mk = (label, fn, primary, icon) => {
            const b = document.createElement('button');
            b.type = 'button'; b.innerHTML = (icon || '') + `<span>${label}</span>`;
            b.style.cssText = `display:flex;align-items:center;justify-content:center;gap:5px;flex:1;border:1px solid rgba(0,229,255,0.5);border-radius:8px;padding:8px 6px;font-size:.76rem;font-weight:bold;cursor:pointer;background:${primary ? '#00e5ff' : 'rgba(0,229,255,0.1)'};color:${primary ? '#121212' : '#00e5ff'};`;
            b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
            return b;
        };
        const full = V.list && V.list.length >= MAX_VARIANTS;
        const bBlank = mk('Nueva en blanco', () => create('blank'), true, ICO.plus);
        const bDup = mk('Duplicar y modificar', () => create('dup'), false, ICO.copy);
        if (full) { bBlank.disabled = bDup.disabled = true; bBlank.style.opacity = bDup.style.opacity = '0.4'; }
        btns.appendChild(bBlank); btns.appendChild(bDup);
        card.appendChild(btns);
        return card;
    }

    function injectCard() {
        if (!P || P.activeTab !== 'actions') return;
        const container = document.getElementById('planner-points-items-container');
        if (!container) return;
        document.getElementById(CARD_ID)?.remove();
        // Debajo de la tarjeta «Nombre de la ruta» (sección «Ruta» de Acciones); sin ella, arriba del todo
        const nameCard = document.getElementById('route-actions-name-card');
        container.insertBefore(buildCard(), nameCard ? nameCard.nextSibling : container.firstChild);
    }

    // ------------------------------------------------------------------
    // Enganche al planificador
    // ------------------------------------------------------------------
    function patch() {
        const origCalc = P.calcularRutaBRouter.bind(P);
        P.calcularRutaBRouter = async function (...a) {
            if (!V.list) return origCalc(...a);
            const m = P.maxAlternatives; P.maxAlternatives = 0;   // con variantes manuales no se piden alternativas automáticas
            try { return await origCalc(...a); } finally { P.maxAlternatives = m; }
        };

        const origCycle = P.cycleAlternativeRoute.bind(P);
        P.cycleAlternativeRoute = function () {
            if (!V.list) return origCycle();
            switchTo((V.active + 1) % V.list.length);
        };

        const origVis = P.updateAltButtonVisibility.bind(P);
        let reconciling = false;
        P.updateAltButtonVisibility = function () {
            origVis();
            // Un 'deshacer' hasta menos de 2 puntos vacía routesList sin avisar con eventos: la variante activa se queda sin ruta.
            if (V.list && !V.busy && !reconciling && !P.routesList.length && V.list[V.active].route) {
                reconciling = true;
                try { V.list[V.active].route = null; saveActive(); sync(); } finally { reconciling = false; }
            }
            refreshCounter();
        };

        const origActivate = P.activateRouteVariant.bind(P);
        P.activateRouteVariant = function (i) { const r = origActivate(i); refreshCounter(); return r; };

        const origRender = P.renderActiveDrawerTab.bind(P);
        P.renderActiveDrawerTab = function (...a) { const r = origRender(...a); injectCard(); return r; };

        // route-actions.js repinta la pestaña Acciones llamando DIRECTAMENTE a renderActionsDrawer() (al cambiar zonas, «Borrar todo»,
        // terminar un cálculo...), sin pasar por renderActiveDrawerTab: esa función vacía el contenedor y la tarjeta se perdería.
        // Se envuelve en el prototipo (vale para cualquier instancia) y se vuelve a insertar la tarjeta al terminar.
        (function hookActionsRender() {
            const C = window.RouteActionsManager;
            if (!C || !C.prototype || typeof C.prototype.renderActionsDrawer !== 'function') { setTimeout(hookActionsRender, 300); return; }
            if (C.prototype.renderActionsDrawer.__variantsWrapped) return;
            const origActions = C.prototype.renderActionsDrawer;
            C.prototype.renderActionsDrawer = function (...a) { const r = origActions.apply(this, a); injectCard(); return r; };
            C.prototype.renderActionsDrawer.__variantsWrapped = true;
        })();

        P.on('route:calculated', ({ route }) => {
            if (!V.list || V.busy || !route) return;
            const cur = V.list[V.active];
            const known = V.list.findIndex((v) => v.route === route);
            if (known >= 0 && known !== V.active) return;
            if (known < 0) cur.route = route;
            route.name = cur.name;
            saveActive();
            sync();
            if (P.activeTab === 'actions') injectCard();
        });
        P.on('route:cleared', (e) => {
            if (!V.list) return;
            // «Borrar todo» (o cargar una ruta nueva) empieza de cero: se sale del modo de rutas alternativas y se quitan las capas
            // de referencia. Las demás rutas NO se conservan (antes quedaban en la tarjeta y como capa imposible de borrar).
            if (e && e.reason === 'clearAll') { reset(); if (P.activeTab === 'actions') injectCard(); resetUndo(); return; }
            V.list[V.active].route = null;
            saveActive();
            sync();
            if (P.activeTab === 'actions') injectCard();
        });
        P.on('map:style-loaded', () => { if (V.list && !V.list[V.active].route) drawRefs(); });
    }

    function boot() {
        const p = window.RoutePlanner;
        if (!p || typeof p.on !== 'function' || typeof p.calcularRutaBRouter !== 'function' || typeof p.cycleAlternativeRoute !== 'function' || !document.getElementById('planner-points-items-container')) {
            setTimeout(boot, 300); return;
        }
        if (P) return;
        P = p;
        patch();
    }
    boot();

    // ------------------------------------------------------------------
    // Historial (planner-history.js): serializar y restaurar todas las variantes
    // ------------------------------------------------------------------
    const r6 = (c) => [Math.round(c[0] * 1e6) / 1e6, Math.round(c[1] * 1e6) / 1e6].concat(Number.isFinite(c[2]) ? [Math.round(c[2] * 10) / 10] : []);
    // Estado a guardar o null si no hay variantes. Incluye TODAS (la activa con su estado actual).
    function serialize() {
        if (!V.list || V.list.length < 2) return null;
        try { saveActive(); } catch (_) { /* opcional */ }
        return {
            active: V.active,
            variants: V.list.map((v) => ({
                name: v.name,
                points: clonePts(v.points),
                segments: cloneSegs(v.segments),
                route: v.route ? { ...v.route, coordinates: v.route.coordinates.map(r6) } : null
            }))
        };
    }
    // Firma para saber si cambió algo relevante (nº de rutas, nombres, longitud de cada una)
    function signature() {
        if (!V.list) return '';
        return V.list.length + ':' + V.list.map((v) => `${v.name}/${v.route ? v.route.distKm : 'x'}`).join(',');
    }
    // Sale del modo variantes sin tocar el mapa (antes de cargar otra ruta desde el historial)
    function reset() {
        if (!V.list) return;
        V.list = null; V.active = 0; removeRefs();
        try { P.updateAltButtonVisibility(); } catch (_) { /* opcional */ }
        try { const b = document.getElementById('planner-alt-switcher'); if (b && !(P.routesList && P.routesList.length > 1)) b.style.display = 'none'; } catch (_) { /* opcional */ }
        P.emit('variant:changed', { index: 0, count: 1 });
    }
    // Tras cargar la ruta ACTIVA con el importador: se reconstruyen las demás con lo guardado. La activa conserva lo que haya
    // dejado el importador (puntos y ruta actuales); el resto vuelve con sus puntos, tramos y ruta guardados.
    function restore(data) {
        if (!data || !Array.isArray(data.variants) || data.variants.length < 2) return false;
        const cur = P.routesList && P.routesList[P.currentRouteIndex];
        if (!cur || !P.points || P.points.length < 2) return false;
        const act = Math.min(Math.max(0, data.active | 0), data.variants.length - 1);
        V.list = data.variants.map((sv, i) => {
            if (i === act) return { name: sv.name || 'Principal', points: clonePts(P.points), segments: cloneSegs(P.segments), route: cur };
            const r = sv.route && Array.isArray(sv.route.coordinates) ? { ...sv.route } : null;
            return { name: sv.name || `Alternativa ${i}`, points: clonePts(sv.points), segments: cloneSegs(sv.segments), route: r };
        });
        V.active = act;
        cur.name = V.list[act].name;
        sync();
        P.renderActiveDrawerTab();
        resetUndo();
        P.emit('variant:changed', { index: V.active, count: V.list.length });
        return true;
    }

    window.RouteVariants = {
        serialize, restore, reset, signature,
        create, switchTo, remove: removeAt,
        count: () => (V.list ? V.list.length : 1),
        isActive: () => !!V.list,
        _state: V
    };
})();
