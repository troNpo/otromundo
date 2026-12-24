// ==========================================
// PLANNER-UNDO.JS - Deshacer / Rehacer de cambios de geometría en el planificador general
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Qué cubre: cambios en la GEOMETRÍA de la ruta, es decir, añadir, quitar, insertar, mover (arrastre y tirador),
// reordenar y unir puntos, vaciar la ruta, ruta circular, importaciones y 'Aplicar' del Track Editor.
// NO crea pasos propios para cambios de nombre ni de perfil (se anotan en la instantánea vigente, pero no son un paso).
//
// Cómo funciona (sin tocar los métodos del planificador):
//   - Escucha el bus de RoutePlanner (points:changed, route:cleared, route:calculated, edit:lock-changed, points:snapped).
//   - Firma de geometría = coordenadas de los puntos en orden. Si cambia, se guarda la instantánea anterior en la pila.
//   - Los cambios seguidos se agrupan en UN paso (COMMIT_MS de calma; mientras se genera una ruta circular se espera).
//   - Cada instantánea guarda puntos, tramos, rutas calculadas, variante activa y marcas de POIs. Si la ruta de la
//     instantánea estaba al día se restaura sin red; si no, se recalcula con calcularRutaBRouter().
//   - Pila máxima: MAX_STEPS pasos. Al hacer un cambio nuevo se borra la pila de 'rehacer'.
//
// UI: dos botones junto al candado (se crean aquí, no hay que tocar index.html). Siguen la posición y la visibilidad del
// candado (MutationObserver), así que se ocultan solos en modo análisis y en el Track Editor. Atajos: Ctrl/Cmd+Z
// y Ctrl/Cmd+Shift+Z / Ctrl+Y. Solo funcionan con la edición desbloqueada.
// Iconos: ./ui-icons/fi-rr-left.svg y ./ui-icons/fi-rr-right.svg.
// API: window.PlannerUndo = { undo, redo, canUndo, canRedo, clear }
// ------------------------------------------------------------------
(function () {
    'use strict';
    const P = window.RoutePlanner;
    if (!P || window.PlannerUndo) return;
    const MAX_STEPS = 40, COMMIT_MS = 400;

    let undoStack = [], redoStack = [], cur = null, pendingBase = null, timer = null, restoring = false, routeSig = null;

    const sig = () => P.points.map(p => p.coords[0].toFixed(6) + ',' + p.coords[1].toFixed(6)).join(';');

    function take() {
        const s = sig();
        const pm = window.PoiManager;
        const linked = P.points.map(p => p.linkedPoiId).filter(Boolean);
        return {
            sig: s,
            points: P.points.map(p => ({ ...p, coords: [...p.coords] })),
            segments: P.segments.map(sg => ({ ...sg })),
            hasRoute: routeSig === s && !!P.currentRouteData,
            routesList: P.routesList,
            currentRouteIndex: P.currentRouteIndex,
            currentRouteData: P.currentRouteData,
            routeStale: P.routeStale,
            poiFlags: (pm && Array.isArray(pm.pois)) ? linked.map(id => ({ id, asRoutePoint: !!(pm.pois.find(x => x.id === id) || {}).asRoutePoint })) : []
        };
    }

    function commit() {
        clearTimeout(timer);
        if (!pendingBase) return;
        if (P.circularManager && P.circularManager.isGenerating) { timer = setTimeout(commit, 300); return; }
        if (pendingBase.sig !== sig()) {
            undoStack.push(pendingBase);
            if (undoStack.length > MAX_STEPS) undoStack.shift();
            redoStack = [];
        }
        pendingBase = null;
        cur = take();
        updateButtons();
    }

    function onChange() {
        if (restoring) return;
        if (!pendingBase && cur && cur.sig === sig()) { cur = take(); return; } // solo nombres, perfil o ruta recalculada
        if (!pendingBase) pendingBase = cur;
        clearTimeout(timer);
        timer = setTimeout(commit, COMMIT_MS);
        updateButtons();
    }

    function restore(snap) {
        restoring = true;
        try {
            P._calcToken = (P._calcToken || 0) + 1; // invalida cálculos de BRouter en vuelo
            const pm = window.PoiManager;
            if (pm && Array.isArray(pm.pois)) snap.poiFlags.forEach(f => { const poi = pm.pois.find(x => x.id === f.id); if (poi) poi.asRoutePoint = f.asRoutePoint; });
            P.points = snap.points.map(p => ({ ...p, coords: [...p.coords] }));
            P.segments = snap.segments.map(sg => ({ ...sg }));
            P._mergeUndo = null;
            P.segSelectMode = false; P.selectedSegs = new Set(); P.mergeChoice = null;
            P.refreshPointsOutOfRangeState();
            if (snap.hasRoute && snap.routesList && snap.routesList[snap.currentRouteIndex]) {
                P.routesList = snap.routesList;
                P.currentRouteIndex = snap.currentRouteIndex;
                P.currentRouteData = snap.currentRouteData;
                P.routeStale = snap.routeStale;
                routeSig = snap.sig;
                P.activateRouteVariant(P.currentRouteIndex);
            } else if (P.points.length >= 2) {
                routeSig = null;
                P.renderMarkers();
                P.calcularRutaBRouter();
            } else {
                routeSig = null;
                P.routeStale = false;
                P.clearRoute();
                P.routesList = []; P.currentRouteIndex = 0; P.currentRouteData = null;
                P.updateStats('--', '--', '--', '--');
                P.hideGraph();
                (P._segmentMarkers || []).forEach(m => m.remove()); P._segmentMarkers = [];
                (P._minMaxMarkers || []).forEach(m => m.remove()); P._minMaxMarkers = [];
                P.renderMarkers();
            }
            P.updateAltButtonVisibility();
            P.updateDynamicCursorLine();
            if (pm && typeof pm.saveToStorage === 'function') pm.saveToStorage();
            P.renderActiveDrawerTab();
        } finally { restoring = false; }
    }

    function allowed() {
        if (P.isPointDraggingAllowed()) return true;
        P.showToast('Edición bloqueada: pulsa el candado para editar');
        return false;
    }

    function undo() {
        if (!allowed()) return;
        commit();
        if (!undoStack.length) { P.showToast('Nada que deshacer'); return; }
        cur = take();
        redoStack.push(cur);
        const snap = undoStack.pop();
        restore(snap);
        cur = snap;
        updateButtons();
        P.showToast('Cambio deshecho');
    }

    function redo() {
        if (!allowed()) return;
        commit();
        if (!redoStack.length) { P.showToast('Nada que rehacer'); return; }
        cur = take();
        undoStack.push(cur);
        const snap = redoStack.pop();
        restore(snap);
        cur = snap;
        updateButtons();
        P.showToast('Cambio rehecho');
    }

    // ---------------- UI ----------------
    let box = null, bUndo = null, bRedo = null;
    const canUndo = () => undoStack.length > 0 || (!!pendingBase && pendingBase.sig !== sig());
    const canRedo = () => redoStack.length > 0;

    function updateButtons() {
        if (!bUndo) return;
        const unlocked = P.isPointDraggingAllowed();
        bUndo.style.opacity = (unlocked && canUndo()) ? '1' : '0.35';
        bRedo.style.opacity = (unlocked && canRedo()) ? '1' : '0.35';
    }

    function makeBtn(icon, title, fn) {
        const b = document.createElement('button');
        b.type = 'button';
        b.title = title;
        b.setAttribute('aria-label', title);
        b.style.cssText = 'width:44px;height:44px;background:rgba(18,18,20,.9);border:1.5px solid #00e5ff;border-radius:50%;display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:0 4px 10px rgba(0,0,0,.4);padding:0;transition:opacity .15s';
        b.innerHTML = `<img src="./ui-icons/${icon}.svg" width="20" height="20" style="filter:brightness(0) saturate(100%) invert(77%) sepia(93%) saturate(1352%) hue-rotate(130deg);pointer-events:none" alt="">`;
        b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
        return b;
    }

    function buildUI() {
        const lock = document.getElementById('planner-btn-touch-lock');
        if (!lock || !lock.parentElement || document.getElementById('planner-undo-redo')) return;
        box = document.createElement('div');
        box.id = 'planner-undo-redo';
        box.style.cssText = 'position:absolute;left:68px;display:flex;gap:8px;z-index:10';
        bUndo = makeBtn('fi-rr-left', 'Deshacer (Ctrl+Z)', undo);
        bRedo = makeBtn('fi-rr-right', 'Rehacer (Ctrl+Shift+Z)', redo);
        box.append(bUndo, bRedo);
        lock.parentElement.appendChild(box);
        const sync = () => {
            box.style.bottom = lock.style.bottom || '140px';
            box.style.display = lock.style.display === 'none' ? 'none' : 'flex';
        };
        sync();
        new MutationObserver(sync).observe(lock, { attributes: true, attributeFilter: ['style'] });
        updateButtons();
    }

    document.addEventListener('keydown', (e) => {
        const t = e.target;
        if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
        if (!(e.ctrlKey || e.metaKey)) return;
        const k = (e.key || '').toLowerCase();
        if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
        else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
    });

    P.on('points:changed', onChange);
    P.on('route:cleared', onChange);
    P.on('route:calculated', () => { if (!restoring) routeSig = sig(); onChange(); });
    P.on('edit:lock-changed', updateButtons);
    // Ajuste automático de marcadores a la vía tras calcular: no es un cambio del usuario. Se anota en la instantánea
    // vigente (si no hay un cambio pendiente) para que no cree un paso de 'deshacer' ni descuadre la firma.
    P.on('points:snapped', () => { if (!restoring && !pendingBase) cur = take(); });

    cur = take();
    buildUI();
    window.PlannerUndo = { undo, redo, canUndo, canRedo, clear() { undoStack = []; redoStack = []; pendingBase = null; cur = take(); updateButtons(); } };
})();
