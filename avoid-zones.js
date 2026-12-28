// ==========================================
// AVOID-ZONES.JS - Zonas a evitar en la planificación de rutas (círculos y lazo a mano alzada)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Qué hace:
//   Guarda una lista de zonas que la ruta debe esquivar, las pinta en el mapa (rojo translúcido) y las envía al motor:
//     - BRouter ......... en la propia URL: &nogos=lon,lat,radio|...  (círculos)  y  &polygons=lon,lat,lon,lat,...|...  (polígonos).
//                         Lo añade RoutePlanner.brouterUrl() llamando a AvoidZones.brouterParams().
//     - OpenRouteService  en el cuerpo de la petición: options.avoid_polygons (routing-engine.js llama a AvoidZones.orsGeoJSON();
//                         los círculos se envían como polígonos de 24 lados).
//     - GraphHopper ..... NO puede: su plan gratuito no incluye el modo flexible (bloqueo de áreas). Se avisa al usuario.
//   Con cualquier motor, tras calcular la ruta se COMPRUEBA si cruza alguna zona (círculo: distancia al tramo; polígono:
//   vértice dentro o cruce de aristas) y se avisa. Es la red de seguridad del motor sin soporte y del punto inicial/final
//   que cae dentro de una zona.
//
// Dibujo (se activa desde la pestaña Acciones, tarjeta «Zonas a evitar»; route-actions.js llama a startCircle()/startLasso()):
//   - Círculo: tocar el centro y arrastrar hasta el radio deseado (mín. 30 m, máx. 10 km).
//   - Lazo: dibujar con el dedo una línea cerrada (se simplifica a ≤ 24 vértices).
//   Mientras se dibuja se interceptan (en fase de captura, sobre el contenedor del mapa) touchstart/mousedown de un dedo, así
//   MapLibre no arrastra el mapa ni el planificador añade puntos. Con dos dedos se deja pasar (zoom).
//
// Estado y persistencia:
//   - Las zonas son de la SESIÓN y viajan con la ruta del historial (planner-history.js las guarda como comentario en el GPX
//     del historial y las restaura al cargarla). No se borran al vaciar la ruta (la ruta circular y el importador vacían el
//     planificador por dentro); se borran con «Borrar todas» o al cargar una ruta del historial.
//   - La clave de la caché de tramos del planificador incluye signature(): al cambiar las zonas se recalcula lo necesario.
//
// Edición: cada zona de la lista tiene un lápiz (startEdit(id)): aparecen tiradores sobre el mapa (círculo: centro y radio; lazo:
//   centro y vértices) y un banner con «Listo». Cada zona puede llevar un nombre (rename(id, texto), máx. 40 caracteres) que se
//   guarda con la ruta en el historial; los oyentes de onChange reciben 'rename' cuando solo cambia el nombre.
//
// API: window.AvoidZones = { getRings, rename, label, startEdit, stopEdit, isEditing, getZones, setZones(zs,{silent,active}), clear({silent}), remove(id), isActive, setActive(b),
//      startCircle, startLasso, cancel, isDrawing, signature, brouterParams, orsGeoJSON, getCrossing, onChange(fn),
//      describe(zone), _crosses }
// ------------------------------------------------------------------
(function () {
    'use strict';

    const SRC = 'om-avoid-src', DRAFT_SRC = 'om-avoid-draft-src';
    const L_FILL = 'om-avoid-fill', L_LINE = 'om-avoid-line', L_DFILL = 'om-avoid-draft-fill', L_DLINE = 'om-avoid-draft-line';
    const MIN_R = 30, MAX_R = 10000, MAX_VERTICES = 24, ORS_CIRCLE_SIDES = 24, DRAW_CIRCLE_SIDES = 64;

    let zones = [];
    let active = true;
    let mode = null;                 // null | 'circle' | 'lasso'
    let drag = null;                 // gesto en curso
    let crossing = [];               // ids de las zonas cruzadas por la ruta actual
    let nextId = 1;
    let warnedGH = false;
    let recalcTimer = null;
    const listeners = [];
    let banner = null;
    let handlers = null;
    let clickGuard = null, clickGuardTimer = null;
    let editing = null;              // { id, markers:[{m, kind, i}] } mientras se edita una zona

    const P = () => window.RoutePlanner;
    const M = () => window.map;
    const toast = (m) => { try { P().showToast(m); } catch (_) { /* sin planificador */ } };
    const engineId = () => (window.RoutingEngine && window.RoutingEngine.getEngine && window.RoutingEngine.getEngine()) || 'brouter';

    // ---------------- Geometría ----------------
    const R_EARTH = 6371008.8;
    const rad = (d) => d * Math.PI / 180;
    function hav(a, b) {
        const dLat = rad(b[1] - a[1]), dLng = rad(b[0] - a[0]);
        const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
        return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
    }
    // Plano local (metros) alrededor de un origen: suficiente para zonas de pocos km
    function proj(o) { const k = Math.cos(rad(o[1])); return (p) => [(p[0] - o[0]) * k * 111320, (p[1] - o[1]) * 110540]; }
    function circleRing(c, r, sides) {
        const out = [], dLat = r / 110540, dLng = r / (111320 * Math.cos(rad(c[1])));
        for (let i = 0; i < sides; i++) {
            const a = (i / sides) * 2 * Math.PI;
            out.push([+(c[0] + Math.cos(a) * dLng).toFixed(6), +(c[1] + Math.sin(a) * dLat).toFixed(6)]);
        }
        out.push(out[0]);
        return out;
    }
    const closeRing = (ring) => {
        const r = ring.map(p => [+(+p[0]).toFixed(6), +(+p[1]).toFixed(6)]);
        const a = r[0], b = r[r.length - 1];
        if (a[0] !== b[0] || a[1] !== b[1]) r.push([a[0], a[1]]);
        return r;
    };
    function ringArea(ring) {   // m²
        const f = proj(ring[0]); let s = 0;
        for (let i = 0; i < ring.length - 1; i++) { const a = f(ring[i]), b = f(ring[i + 1]); s += a[0] * b[1] - b[0] * a[1]; }
        return Math.abs(s) / 2;
    }
    function dpSimplify(pts, tol) {   // Douglas-Peucker sobre puntos en metros
        if (pts.length < 3) return pts;
        const keep = new Array(pts.length).fill(false); keep[0] = keep[pts.length - 1] = true;
        const stack = [[0, pts.length - 1]];
        while (stack.length) {
            const [s, e] = stack.pop(); let md = 0, mi = -1;
            const a = pts[s], b = pts[e], dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
            for (let i = s + 1; i < e; i++) {
                const t = L ? Math.max(0, Math.min(1, ((pts[i][0] - a[0]) * dx + (pts[i][1] - a[1]) * dy) / L)) : 0;
                const d = Math.hypot(pts[i][0] - (a[0] + t * dx), pts[i][1] - (a[1] + t * dy));
                if (d > md) { md = d; mi = i; }
            }
            if (md > tol && mi > -1) { keep[mi] = true; stack.push([s, mi], [mi, e]); }
        }
        return pts.filter((_, i) => keep[i]);
    }
    function simplifyLasso(lnglats) {
        const f = proj(lnglats[0]);
        const idx = lnglats.map((p, i) => ({ m: f(p), p, i }));
        let tol = 8, res = idx;
        for (let k = 0; k < 12; k++) {
            const keepM = dpSimplify(idx.map(o => o.m), tol);
            res = keepM.map(m => idx.find(o => o.m === m));
            if (res.length <= MAX_VERTICES) break;
            tol *= 1.6;
        }
        return res.map(o => o.p);
    }

    // Distancia de un punto a un segmento y cruce de segmentos (plano local)
    function distPtSeg(p, a, b) {
        const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
        const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
        return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
    }
    function segInter(a, b, c, d) {
        const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
        return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
    }
    function inPoly(p, poly) {
        let inside = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
            if (((yi > p[1]) !== (yj > p[1])) && (p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi)) inside = !inside;
        }
        return inside;
    }
    // ¿La traza (lista de [lng,lat]) toca la zona?
    function crosses(z, coords) {
        if (!coords || coords.length < 1) return false;
        if (z.type === 'circle') {
            const f = proj(z.c), o = [0, 0];
            let prev = f(coords[0]);
            if (Math.hypot(prev[0], prev[1]) <= z.r) return true;
            for (let i = 1; i < coords.length; i++) {
                const cur = f(coords[i]);
                if (distPtSeg(o, prev, cur) <= z.r) return true;
                prev = cur;
            }
            return false;
        }
        const f = proj(z.ring[0]), poly = z.ring.map(f);
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        poly.forEach(p => { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });
        let prev = f(coords[0]);
        if (inPoly(prev, poly)) return true;
        for (let i = 1; i < coords.length; i++) {
            const cur = f(coords[i]);
            if (!((prev[0] < minX && cur[0] < minX) || (prev[0] > maxX && cur[0] > maxX) || (prev[1] < minY && cur[1] < minY) || (prev[1] > maxY && cur[1] > maxY))) {
                if (inPoly(cur, poly)) return true;
                for (let k = 0; k < poly.length; k++) if (segInter(prev, cur, poly[k], poly[(k + 1) % poly.length])) return true;
            }
            prev = cur;
        }
        return false;
    }

    // ---------------- Estado ----------------
    const live = () => (active ? zones : []);
    function hash(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
    // Firma de las zonas activas ('' si no hay): forma parte de la clave de la caché de tramos
    function signature() {
        const z = live();
        if (!z.length) return '';
        return '|z' + hash(z.map(q => q.type === 'circle'
            ? `c${q.c[0].toFixed(5)},${q.c[1].toFixed(5)},${Math.round(q.r)}`
            : 'p' + q.ring.map(p => p[0].toFixed(5) + ',' + p[1].toFixed(5)).join(';')).join('~'));
    }
    // Parámetros extra de la URL de BRouter ('' si no hay zonas)
    function brouterParams() {
        const z = live(); if (!z.length) return '';
        const n = (v) => (+v).toFixed(5);
        const circles = z.filter(q => q.type === 'circle').map(q => `${n(q.c[0])},${n(q.c[1])},${Math.round(q.r)}`);
        const polys = z.filter(q => q.type === 'polygon').map(q => {
            const r = q.ring.slice(0, -1); // BRouter cierra solo el polígono
            return r.map(p => `${n(p[0])},${n(p[1])}`).join(',');
        });
        return (circles.length ? '&nogos=' + circles.join('|') : '') + (polys.length ? '&polygons=' + polys.join('|') : '');
    }
    // GeoJSON (Polygon / MultiPolygon) para options.avoid_polygons de ORS; null si no hay zonas
    function orsGeoJSON() {
        const z = live(); if (!z.length) return null;
        const rings = z.map(q => q.type === 'circle' ? circleRing(q.c, q.r, ORS_CIRCLE_SIDES) : closeRing(q.ring));
        return rings.length === 1 ? { type: 'Polygon', coordinates: [rings[0]] } : { type: 'MultiPolygon', coordinates: rings.map(r => [r]) };
    }
    const cleanName = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>&]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    function label(z) { const i = zones.findIndex(q => q.id === z.id); return z.name || ('Zona ' + (i + 1)); }
    function rename(id, name) {
        const z = zones.find(q => q.id === id); if (!z) return;
        const nm = cleanName(name);
        if ((z.name || '') === nm) return;
        if (nm) z.name = nm; else delete z.name;
        notify('rename');   // se guarda en el historial; la tarjeta no se repinta (no pierde el foco)
    }
    function describe(z) {
        const km2 = (m2) => (m2 / 1e6 < 0.1 ? (m2 / 1e6).toFixed(2) : (m2 / 1e6).toFixed(1)).replace('.', ',') + ' km²';
        if (z.type === 'circle') return `Círculo · radio ${z.r >= 1000 ? (z.r / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(z.r) + ' m'}`;
        return `Lazo · ${z.ring.length - 1} vértices · ${km2(ringArea(z.ring))}`;
    }

    function notify(kind) { listeners.slice().forEach(fn => { try { fn(kind); } catch (e) { console.error('AvoidZones: oyente', e); } }); }
    function scheduleRecalc() {
        clearTimeout(recalcTimer);
        recalcTimer = setTimeout(() => {
            const p = P();
            if (p && Array.isArray(p.points) && p.points.length >= 2 && typeof p.calcularRutaBRouter === 'function') p.calcularRutaBRouter();
        }, 350);
    }
    function changed({ silent = false } = {}) {
        warnedGH = false;
        crossing = [];
        paint();
        if (silent) return;
        notify();
        scheduleRecalc();
    }

    function addZone(z) {
        z.id = 'z' + (nextId++);
        zones.push(z);
        if (!active) active = true; // dibujar una zona la activa
        changed();
        return z;
    }
    function remove(id) { if (editing && editing.id === id) stopEdit(); const n = zones.length; zones = zones.filter(z => z.id !== id); if (zones.length !== n) changed(); }
    function clear(opts) { if (!zones.length) return; stopEdit(); zones = []; changed(opts); }
    function setActive(b) { b = !!b; if (b === active) return; active = b; changed(); }
    function setZones(list, opts) {
        stopEdit();
        zones = (Array.isArray(list) ? list : []).filter(z => z && ((z.type === 'circle' && Array.isArray(z.c) && z.r > 0) || (z.type === 'polygon' && Array.isArray(z.ring) && z.ring.length >= 4)))
            .map(z => {
                const o = z.type === 'circle' ? { type: 'circle', c: [+z.c[0], +z.c[1]], r: +z.r } : { type: 'polygon', ring: closeRing(z.ring) };
                const nm = cleanName(z.name); if (nm) o.name = nm;
                return o;
            });
        zones.forEach(z => { z.id = 'z' + (nextId++); });
        active = !(opts && opts.active === false);
        changed(opts);
    }

    // ---------------- Capas del mapa ----------------
    function features(list, on) {
        return list.map(z => ({
            type: 'Feature', properties: { id: z.id, on: on ? 1 : 0, hit: crossing.indexOf(z.id) > -1 ? 1 : 0 },
            geometry: { type: 'Polygon', coordinates: [z.type === 'circle' ? circleRing(z.c, z.r, DRAW_CIRCLE_SIDES) : closeRing(z.ring)] }
        }));
    }
    function ensureLayers() {
        const map = M();
        if (!map || !map.getStyle || !map.getStyle()) return false;
        try {
            if (!map.getSource(SRC)) map.addSource(SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
            if (!map.getSource(DRAFT_SRC)) map.addSource(DRAFT_SRC, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
            const color = ['case', ['==', ['get', 'on'], 1], '#ff5252', '#9e9e9e'];
            if (!map.getLayer(L_FILL)) map.addLayer({ id: L_FILL, type: 'fill', source: SRC, paint: { 'fill-color': color, 'fill-opacity': ['case', ['==', ['get', 'hit'], 1], 0.38, 0.22] } });
            if (!map.getLayer(L_LINE)) map.addLayer({ id: L_LINE, type: 'line', source: SRC, paint: { 'line-color': color, 'line-width': 2, 'line-dasharray': [2, 1.5] } });
            if (!map.getLayer(L_DFILL)) map.addLayer({ id: L_DFILL, type: 'fill', source: DRAFT_SRC, paint: { 'fill-color': '#ff5252', 'fill-opacity': 0.18 } });
            if (!map.getLayer(L_DLINE)) map.addLayer({ id: L_DLINE, type: 'line', source: DRAFT_SRC, paint: { 'line-color': '#ffffff', 'line-width': 2.5, 'line-dasharray': [2, 1.5] } });
            return true;
        } catch (e) { return false; }
    }
    function paint() {
        const map = M();
        if (!map || !ensureLayers()) return;
        const s = map.getSource(SRC);
        if (s) s.setData({ type: 'FeatureCollection', features: features(zones, active) });
    }
    function paintDraft(feat) {
        const map = M();
        if (!map || !ensureLayers()) return;
        const s = map.getSource(DRAFT_SRC);
        if (s) s.setData({ type: 'FeatureCollection', features: feat ? [feat] : [] });
    }

    // ---------------- Dibujo ----------------
    function closeDrawer() { const d = document.getElementById('side-panel-points-list'); if (d) d.classList.remove('active'); }
    function reopenDrawer() {
        const p = P(), d = document.getElementById('side-panel-points-list');
        if (!d) return;
        d.classList.add('active');
        if (p) { p.activeTab = 'actions'; try { p.renderActiveDrawerTab(); } catch (_) { /* sin pestaña */ } }
    }
    function showBanner(text, btnLabel) {
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'om-avoid-banner';
            banner.style.cssText = 'position:fixed;left:12px;right:12px;top:calc(env(safe-area-inset-top,0px) + 70px);z-index:9002;display:flex;align-items:center;gap:10px;'
                + 'background:rgba(18,18,20,.95);border:1.5px solid #ff5252;border-radius:12px;padding:9px 12px;color:#fff;font:12px/1.4 sans-serif;'
                + 'box-shadow:0 6px 18px rgba(0,0,0,.5);max-width:520px;margin:0 auto';
            banner.innerHTML = '<span id="om-avoid-banner-text" style="flex:1"></span>'
                + '<button id="om-avoid-banner-cancel" type="button" style="background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.25);color:#ddd;border-radius:8px;padding:6px 10px;font-size:12px;cursor:pointer">Cancelar</button>';
            document.body.appendChild(banner);
            banner.querySelector('#om-avoid-banner-cancel').addEventListener('click', () => { if (editing) doneEdit(); else cancel(); });
        }
        banner.querySelector('#om-avoid-banner-text').textContent = text;
        banner.querySelector('#om-avoid-banner-cancel').textContent = btnLabel || 'Cancelar';
        banner.style.display = 'flex';
    }
    const fmtR = (r) => (r >= 1000 ? (r / 1000).toFixed(1).replace('.', ',') + ' km' : Math.round(r) + ' m');

    function lngLatOf(ev) {
        const t = (ev.touches && ev.touches[0]) || (ev.changedTouches && ev.changedTouches[0]) || ev;
        const rect = M().getContainer().getBoundingClientRect();
        const ll = M().unproject([t.clientX - rect.left, t.clientY - rect.top]);
        return [ll.lng, ll.lat];
    }
    function onDown(ev) {
        if (!mode) return;
        if (ev.touches && ev.touches.length > 1) return;          // dos dedos: zoom normal del mapa
        if (ev.type === 'mousedown' && ev.button !== 0) return;
        const target = ev.target;
        if (target && target.closest && target.closest('.maplibregl-ctrl, button, #om-avoid-banner')) return; // controles flotantes
        ev.preventDefault(); ev.stopPropagation();
        const p0 = lngLatOf(ev);
        drag = { pts: [p0], start: p0 };
        if (mode === 'circle') showBanner('Arrastra hasta el radio deseado y suelta');
    }
    function onMove(ev) {
        if (!mode || !drag) return;
        if (ev.touches && ev.touches.length > 1) { drag = null; paintDraft(null); return; }
        ev.preventDefault(); ev.stopPropagation();
        const p = lngLatOf(ev);
        if (mode === 'circle') {
            const r = Math.min(MAX_R, hav(drag.start, p));
            drag.r = r;
            if (r > 3) paintDraft({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [circleRing(drag.start, r, DRAW_CIRCLE_SIDES)] } });
            showBanner('Radio: ' + fmtR(r) + (r >= MAX_R ? ' (máximo)' : '') + ' · suelta para fijar la zona');
        } else {
            const last = drag.pts[drag.pts.length - 1];
            if (hav(last, p) < 4) return;
            drag.pts.push(p);
            const ring = drag.pts.concat([drag.pts[0]]);
            paintDraft({ type: 'Feature', properties: {}, geometry: ring.length > 3 ? { type: 'Polygon', coordinates: [ring] } : { type: 'LineString', coordinates: drag.pts } });
        }
    }
    function onUp(ev) {
        if (!mode || !drag) return;
        ev.stopPropagation();
        if (ev.cancelable) ev.preventDefault();
        const d = drag; drag = null;
        if (mode === 'circle') {
            if (!d.r || d.r < MIN_R) { toast('Arrastra un poco más para definir el radio (mínimo 30 m)'); paintDraft(null); showBanner('Toca el centro y arrastra hasta el radio deseado'); return; }
            finish(() => addZone({ type: 'circle', c: d.start, r: Math.round(d.r) }));
        } else {
            if (d.pts.length < 8) { toast('Dibuja una línea más larga que rodee la zona'); paintDraft(null); return; }
            const ring = simplifyLasso(d.pts);
            if (ring.length < 3 || ringArea(closeRing(ring)) < 900) { toast('La zona es demasiado pequeña'); paintDraft(null); return; }
            finish(() => addZone({ type: 'polygon', ring: closeRing(ring) }));
        }
    }
    function finish(add) { exitMode(); add(); reopenDrawer(); }

    // MapLibre también escucha el 'click' del DOM y lo da por válido aunque no haya visto el mousedown: sin esta guarda, soltar
    // el dedo/ratón tras dibujar añadiría un punto al planificador. Se mantiene unos ms después de terminar el gesto.
    function guardClicks(ms) {
        const cont = M() && M().getContainer();
        if (!cont) return;
        if (!clickGuard) {
            clickGuard = (e) => { e.stopPropagation(); if (e.cancelable) e.preventDefault(); };
            ['click', 'dblclick', 'contextmenu'].forEach(t => cont.addEventListener(t, clickGuard, true));
        }
        clearTimeout(clickGuardTimer);
        if (ms) clickGuardTimer = setTimeout(releaseClickGuard, ms);
    }
    function releaseClickGuard() {
        const cont = M() && M().getContainer();
        if (cont && clickGuard) ['click', 'dblclick', 'contextmenu'].forEach(t => cont.removeEventListener(t, clickGuard, true));
        clickGuard = null;
    }

    function enter(m) {
        const map = M();
        if (!map) { toast('El mapa aún no está listo'); return; }
        exitMode(); stopEdit();
        mode = m; drag = null;
        guardClicks(0);
        document.body.classList.add('om-avoid-drawing');
        closeDrawer();
        showBanner(m === 'circle' ? 'Toca el centro de la zona y arrastra hasta el radio deseado' : 'Dibuja con el dedo una línea que rodee la zona a evitar');
        const cont = map.getContainer();
        handlers = {
            down: (e) => onDown(e), move: (e) => onMove(e), up: (e) => onUp(e)
        };
        cont.addEventListener('touchstart', handlers.down, { capture: true, passive: false });
        cont.addEventListener('mousedown', handlers.down, { capture: true });
        window.addEventListener('touchmove', handlers.move, { capture: true, passive: false });
        window.addEventListener('mousemove', handlers.move, { capture: true });
        window.addEventListener('touchend', handlers.up, { capture: true });
        window.addEventListener('touchcancel', handlers.up, { capture: true });
        window.addEventListener('mouseup', handlers.up, { capture: true });
        ensureLayers();
    }
    function exitMode() {
        if (handlers) {
            const cont = M() && M().getContainer();
            if (cont) { cont.removeEventListener('touchstart', handlers.down, { capture: true }); cont.removeEventListener('mousedown', handlers.down, { capture: true }); }
            window.removeEventListener('touchmove', handlers.move, { capture: true });
            window.removeEventListener('mousemove', handlers.move, { capture: true });
            window.removeEventListener('touchend', handlers.up, { capture: true });
            window.removeEventListener('touchcancel', handlers.up, { capture: true });
            window.removeEventListener('mouseup', handlers.up, { capture: true });
            handlers = null;
        }
        const wasDrawing = !!mode;
        mode = null; drag = null;
        if (wasDrawing) guardClicks(500);   // el 'click' llega justo después de soltar
        document.body.classList.remove('om-avoid-drawing');
        if (banner) banner.style.display = 'none';
        paintDraft(null);
    }
    function cancel() { const was = !!mode; exitMode(); if (was) reopenDrawer(); }


    // ---------------- Edición de una zona ya dibujada ----------------
    // Círculo: tirador central (mover) y tirador del borde (radio). Lazo: tirador central (mover toda la zona) y un tirador por vértice.
    // Mientras se arrastra solo se repinta; al soltar se aplica el cambio (recalcula la ruta una vez).
    function handleEl(kind) {
        const el = document.createElement('div');
        el.style.cssText = 'width:34px;height:34px;display:flex;align-items:center;justify-content:center;cursor:grab;touch-action:none';
        const dot = document.createElement('div');
        const base = 'border-radius:50%;box-sizing:border-box;box-shadow:0 1px 4px rgba(0,0,0,.6);';
        dot.style.cssText = base + (kind === 'center' ? 'width:20px;height:20px;background:#00e5ff;border:2px solid #fff'
            : kind === 'edge' ? 'width:18px;height:18px;background:#fff;border:3px solid #ff5252'
            : 'width:13px;height:13px;background:#fff;border:2.5px solid #ff5252');
        el.appendChild(dot);
        return el;
    }
    const centroid = (ring) => { const v = ring.slice(0, -1); return [v.reduce((a, p) => a + p[0], 0) / v.length, v.reduce((a, p) => a + p[1], 0) / v.length]; };
    const eastOf = (c, r) => [c[0] + r / (111320 * Math.cos(rad(c[1]))), c[1]];
    function clearMarkers() { if (editing) { editing.markers.forEach(h => h.m.remove()); editing.markers = []; } }
    function buildMarkers() {
        const z = zones.find(q => q.id === editing.id);
        if (!z) { stopEdit(); return; }
        clearMarkers();
        const add = (kind, i, lnglat, onDrag, onEnd) => {
            const m = new maplibregl.Marker({ element: handleEl(kind), draggable: true }).setLngLat(lnglat).addTo(M());
            m.on('dragstart', () => { editing && (editing.dragging = true); });
            m.on('drag', () => { const ll = m.getLngLat(); onDrag([ll.lng, ll.lat]); });
            m.on('dragend', () => { const ll = m.getLngLat(); onDrag([ll.lng, ll.lat]); if (editing) editing.dragging = false; onEnd(); });
            editing.markers.push({ m, kind, i });
            return m;
        };
        const commit = () => { changed(); if (editing) buildMarkers(); };
        if (z.type === 'circle') {
            let edge;
            add('center', 0, z.c, (ll) => { z.c = ll; edge.setLngLat(eastOf(z.c, z.r)); paint(); }, commit);
            edge = add('edge', 1, eastOf(z.c, z.r), (ll) => {
                z.r = Math.round(Math.max(MIN_R, Math.min(MAX_R, hav(z.c, ll))));
                showBanner(`${z.name || 'Zona'} · radio ${fmtR(z.r)} · arrastra los tiradores y pulsa Listo`);
                paint();
            }, commit);
        } else {
            let start = null;
            const verts = [];
            const center = add('center', -1, centroid(z.ring), (ll) => {
                if (!start) start = { c: centroid(z.ring), ring: z.ring.map(p => p.slice()) };
                const dx = ll[0] - start.c[0], dy = ll[1] - start.c[1];
                z.ring = start.ring.map(p => [p[0] + dx, p[1] + dy]);
                verts.forEach((vm, i) => vm.setLngLat(z.ring[i]));
                paint();
            }, () => { start = null; commit(); });
            z.ring.slice(0, -1).forEach((pt, i) => {
                verts.push(add('vertex', i, pt, (ll) => {
                    z.ring[i] = ll;
                    if (i === 0) z.ring[z.ring.length - 1] = ll.slice();
                    center.setLngLat(centroid(z.ring));
                    paint();
                }, commit));
            });
        }
    }
    function startEdit(id) {
        const map = M(), z = zones.find(q => q.id === id);
        if (!map || !z) return;
        exitMode(); stopEdit();
        editing = { id, markers: [], dragging: false };
        guardClicks(0);                       // tocar un tirador no debe añadir puntos al planificador
        closeDrawer();
        showBanner(`${label(z)} · arrastra los tiradores (centro: mover; borde/vértices: forma) y pulsa Listo`, 'Listo');
        buildMarkers();
    }
    function stopEdit() {
        if (!editing) return;
        clearMarkers();
        editing = null;
        guardClicks(500);
        if (banner) banner.style.display = 'none';
    }
    function doneEdit() { const was = !!editing; stopEdit(); if (was) reopenDrawer(); }

    // ---------------- Comprobación de cruce y avisos ----------------
    function checkRoute(quiet) {
        const p = P();
        const coords = (p && p.currentRouteData && p.currentRouteData.coordinates) || [];
        const z = live();
        const prev = crossing.join(',');
        crossing = z.length && coords.length > 1 ? z.filter(q => crosses(q, coords)).map(q => q.id) : [];
        paint();
        if (crossing.join(',') !== prev) notify();
        if (crossing.length && quiet !== true) {
            const names = zones.filter(q => crossing.indexOf(q.id) > -1).map(label);
            toast(crossing.length === 1 ? `La ruta cruza «${names[0]}»` : `La ruta cruza ${crossing.length} zonas a evitar: ${names.join(', ')}`);
        }
        // GraphHopper (plan gratuito) no puede esquivar zonas: aviso una vez por cambio de zonas o de motor
        if (quiet === true) { /* al cambiar de variante solo se actualiza el estado, sin avisos */ }
        else if (engineId() === 'graphhopper' && z.length) {
            if (!warnedGH) { warnedGH = true; if (!crossing.length) toast('GraphHopper (plan gratuito) no puede esquivar zonas: te avisaré si la ruta las cruza'); }
        } else warnedGH = false;
    }

    function init() {
        const p = P();
        if (!p || typeof p.on !== 'function') return;
        p.on('route:calculated', () => checkRoute());
        p.on('variant:changed', () => checkRoute(true));   // rutas alternativas manuales (route-variants.js): se reevalúa la ruta activa
        p.on('route:cleared', () => { if (crossing.length) { crossing = []; paint(); notify(); } });
        p.on('map:style-loaded', paint);
        const map = M();
        if (map) { if (map.loaded && map.loaded()) paint(); else map.once('load', paint); }
    }

    window.AvoidZones = {
        getZones: () => zones.map(z => {
            const o = z.type === 'circle' ? { id: z.id, type: 'circle', c: z.c.slice(), r: z.r } : { id: z.id, type: 'polygon', ring: z.ring.map(q => q.slice()) };
            if (z.name) o.name = z.name;
            return o;
        }),
        // Zonas como anillos cerrados [lng,lat] (los círculos con 64 lados) para exportarlas: [{ name, on, type, ring }]
        getRings: () => zones.map(z => ({ name: label(z), on: active, type: z.type, ring: z.type === 'circle' ? circleRing(z.c, z.r, DRAW_CIRCLE_SIDES) : closeRing(z.ring), desc: describe(z) })),
        rename, label, startEdit, stopEdit, isEditing: () => (editing ? editing.id : null),
        setZones, clear, remove,
        isActive: () => active, setActive,
        startCircle: () => enter('circle'), startLasso: () => enter('lasso'), cancel,
        isDrawing: () => !!mode,
        signature, brouterParams, orsGeoJSON,
        getCrossing: () => crossing.slice(),
        // Nombres de las zonas ACTIVAS que cruza un trazado cualquiera (p. ej. una variante que no es la activa)
        crossingLabels: (coords) => (coords && coords.length > 1 ? live().filter(q => crosses(q, coords)).map(label) : []),
        isUnsupportedEngine: () => engineId() === 'graphhopper',
        onChange: (fn) => { if (typeof fn === 'function') listeners.push(fn); },
        describe,
        _crosses: crosses
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
