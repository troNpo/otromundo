/* ============================================================================================================
 * planner-history.js  ·  Conecta el planificador con el historial compartido (history-db.js)
 * ------------------------------------------------------------------------------------------------------------
 *  - Autoguarda en el historial 'planner' las rutas creadas o EDITADAS (espera 6 s tras el último cálculo, no bloquea).
 *  - Una ruta recién importada (archivo, historial del analizador, handoff de OruxMaps, Waymarked…) NO se guarda hasta
 *    que el usuario la modifica; entonces se guarda con id propio y el track original del analizador queda intacto.
 *  - Modal «Importar y rutas guardadas» (tarjeta del panel de opciones): pestaña Importar (vista previa del archivo y
 *    elección «track original» / «BRouter») y pestaña Historial (rutas del planificador y, solo en el teléfono, las del
 *    analizador). Una ruta del historial se carga como track original editable (sin recalcular con BRouter).
 * Cargar DESPUÉS de app-planner.js y track-importer.js. No toca ningún otro archivo: usa el bus del planificador
 * (route:calculated, route:cleared) y envuelve TrackImporter.processFile.
 * ============================================================================================================ */
(function () {
    'use strict';
    const SAVE_DELAY_MS = 6000, IMPORT_QUIET_MS = 4500;
    const H = () => window.OtroMundoHistory;
    let sessionId = null;        // id de la ruta del planificador que se está editando (null = aún no guardada)
    let baseFp = null;           // huella de la ruta recién importada: no se guarda mientras siga igual
    let lastSavedFp = null;
    let quietUntil = 0;          // tras importar, los 'route:calculated' propios de la importación solo fijan la base
    let timer = null;
    let importing = false, clearedInImport = false;   // ¿la importación en curso vació el planificador? (un archivo solo con waypoints no lo hace)

    const planner = () => window.RoutePlanner;
    const coords = () => { const p = planner(); return (p && p.currentRouteData && p.currentRouteData.coordinates) || []; };

    function fp(c) {
        if (!c || c.length < 2) return '';
        const step = Math.max(1, Math.floor(c.length / 200)); let s = String(c.length);
        for (let i = 0; i < c.length; i += step) s += '|' + c[i][0].toFixed(5) + ',' + c[i][1].toFixed(5);
        const l = c[c.length - 1]; s += '|' + l[0].toFixed(5) + ',' + l[1].toFixed(5);
        const vs = window.RouteVariants && window.RouteVariants.signature ? window.RouteVariants.signature() : '';   // rutas alternativas manuales
        return H().fingerprint(s + vs + (window.AvoidZones ? window.AvoidZones.signature() + window.AvoidZones.getZones().map(z => z.name || '').join('\u0001') : ''));   // las zonas a evitar también cuentan como cambio
    }
    function canSave() {
        const p = planner(); if (!p || !H() || !H().available) return false;
        return Array.isArray(p.points) && p.points.length >= 2 && coords().length >= 2 && !p.routeStale && !((p._pendingCalcs || 0) > 0);
    }
    const routeName = () => { const p = planner(); return (p && p.routeName) || 'Ruta planificada'; };

    // GPX con las mismas opciones que la exportación (RouteExporter); si falla, uno mínimo con la geometría.
    function buildGpx(name) {
        try {
            const ex = window.RouteExporter;
            if (ex && typeof ex.buildGpx === 'function') {
                const g = ex.buildGpx(name + '.gpx', planner());
                if (typeof g === 'string' && g.indexOf('<trkpt') > -1) return g;
            }
        } catch (e) { console.warn('planner-history: RouteExporter.buildGpx falló, se usa GPX mínimo', e); }
        const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
        let g = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Otromundo - PWA" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>' + esc(name) + '</name><trkseg>\n';
        coords().forEach((c) => { g += '<trkpt lat="' + c[1] + '" lon="' + c[0] + '">' + (Number.isFinite(c[2]) ? '<ele>' + c[2] + '</ele>' : '') + '</trkpt>\n'; });
        return g + '</trkseg></trk>\n</gpx>';
    }
    // Zonas a evitar: viajan con la ruta del historial como comentario XML al final del GPX (en base64: sin '--' ni '>').
    // Los lectores de GPX lo ignoran; loadFromHistory lo lee y las restaura.
    const ZONES_TAG = /<!--OTROMUNDO_ZONES:([A-Za-z0-9+/=]+)-->/;
    function withZones(gpx) {
        if (typeof gpx !== 'string') return gpx;
        const AZ = window.AvoidZones, RV = window.RouteVariants;
        let extra = '';
        try {
            if (AZ && AZ.getZones().length) extra += '<!--OTROMUNDO_ZONES:' + btoa(unescape(encodeURIComponent(JSON.stringify({ active: AZ.isActive(), zones: AZ.getZones() })))) + '-->\n';
        } catch (_) { /* sin zonas */ }
        // Rutas alternativas manuales (route-variants.js): todas, con sus puntos, tramos y ruta calculada
        try {
            const vd = RV && RV.serialize ? RV.serialize() : null;
            if (vd) extra += '<!--OTROMUNDO_VARIANTS:' + btoa(unescape(encodeURIComponent(JSON.stringify(vd)))) + '-->\n';
        } catch (_) { /* sin variantes */ }
        if (!extra) return gpx;
        const i = gpx.lastIndexOf('</gpx>');
        return i < 0 ? gpx : gpx.slice(0, i) + extra + gpx.slice(i);
    }
    const VARIANTS_TAG = /<!--OTROMUNDO_VARIANTS:([A-Za-z0-9+/=]+)-->/;
    function variantsFromGpx(gpx) {
        const m = typeof gpx === 'string' ? gpx.match(VARIANTS_TAG) : null;
        if (!m) return null;
        try { return JSON.parse(decodeURIComponent(escape(atob(m[1])))); } catch (_) { return null; }
    }
    function zonesFromGpx(gpx) {
        const m = typeof gpx === 'string' ? gpx.match(ZONES_TAG) : null;
        if (!m) return null;
        try { return JSON.parse(decodeURIComponent(escape(atob(m[1])))); } catch (_) { return null; }
    }

    async function saveNow() {
        timer = null;
        if (!canSave()) return null;
        const c = coords(), f = fp(c);
        if (!f || f === lastSavedFp || (!sessionId && f === baseFp)) return null;   // sin cambios reales o ruta solo importada
        const name = routeName(), gpx = withZones(buildGpx(name)), st = H().statsFromCoords(c);
        if (!sessionId) sessionId = 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        try {
            await H().save({ id: sessionId, source: 'planner', name, gpx, distanceKm: st.distanceKm, elevationGain: st.elevationGain, hasSensors: false });
            lastSavedFp = f;
            return sessionId;
        } catch (e) {
            console.warn('planner-history: no se pudo guardar en el historial', e && e.message);
            return null;
        }
    }
    // Se agenda en reposo: la generación del GPX y la escritura no compiten con el pintado del mapa.
    function schedule() {
        clearTimeout(timer);
        timer = setTimeout(() => {
            const run = () => { saveNow(); };
            if (window.requestIdleCallback) window.requestIdleCallback(run, { timeout: 3000 }); else run();
        }, SAVE_DELAY_MS);
    }

    function hook() {
        const p = planner();
        if (!p || typeof p.on !== 'function') return false;
        p.on('route:calculated', () => {
            if (Date.now() < quietUntil) { baseFp = fp(coords()); return; }   // cálculo propio de una importación: fija la base
            schedule();
        });
        if (window.AvoidZones) window.AvoidZones.onChange(() => schedule());
        p.on('variant:changed', () => { if (Date.now() >= quietUntil) schedule(); });   // crear, cambiar o quitar rutas alternativas   // cambiar zonas es editar la ruta: se autoguarda
        p.on('route:cleared', (e) => {
            if (e && e.reason === 'clearAll') {
                clearTimeout(timer); timer = null; sessionId = null; baseFp = null; lastSavedFp = null;
                if (importing) { clearedInImport = true; quietUntil = Date.now() + IMPORT_QUIET_MS; }   // lo pinta la propia importación
            }
        });
        return true;
    }

    // Toda importación (archivo, historial, handoff de Orux, Waymarked) pasa por TrackImporter.processFile.
    function wrapImporter() {
        const TI = window.TrackImporter;
        if (!TI || TI.__historyWrapped || typeof TI.processFile !== 'function') return false;
        const orig = TI.processFile;
        // El importador llama a planner.clearAllPoints() (→ 'route:cleared' clearAll) solo cuando carga un track: ahí empieza
        // una ruta nueva. Un archivo con solo waypoints no toca la ruta y no debe cortar la sesión de autoguardado.
        TI.processFile = async function (file, opts) {
            importing = true; clearedInImport = false;
            try { return await orig.call(this, file, opts); }
            finally {
                importing = false;
                if (clearedInImport) { baseFp = fp(coords()); quietUntil = Date.now() + IMPORT_QUIET_MS; }
            }
        };
        TI.__historyWrapped = true;
        return true;
    }

    async function loadFromHistory(meta) {
        let gpx = null;
        try { gpx = await H().getGpx(meta.id); } catch (_) { /* se avisa abajo */ }
        if (!gpx) { alert('Esa ruta ya no está en el historial.'); return; }
        const safe = String(meta.name || 'Ruta').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60) || 'Ruta';
        const file = new File([gpx], safe + '.gpx', { type: 'application/gpx+xml' });
        // Zonas a evitar guardadas con la ruta (sin recalcular: el track se carga tal cual). Sin zonas guardadas, se limpian las actuales.
        if (window.AvoidZones) {
            const z = zonesFromGpx(gpx);
            window.AvoidZones.setZones(z && z.zones, { silent: true, active: !(z && z.active === false) });
        }
        // Abrir otra ruta sale del modo de rutas alternativas manuales; si la guardada las tenía, se reconstruyen al terminar.
        const RV = window.RouteVariants;
        const vd = variantsFromGpx(gpx);
        if (RV && RV.reset) RV.reset();
        window.__WMT_RAW_TRACE__ = true;     // como wmt-client: track original editable, sin recalcular con BRouter
        try { await window.TrackImporter.processFile(file); }
        finally { setTimeout(() => { window.__WMT_RAW_TRACE__ = false; }, 1500); }
        // El importador saca el nombre del título que lleva el GPX, y ese título puede venir de los nombres personalizados del modal
        // de descarga (se recuerdan entre sesiones) en vez del nombre de la ruta. El del historial manda: es el que se guardó.
        // «Ruta planificada» es el nombre por defecto (campo vacío).
        try {
            const pl = planner(), nm = String(meta.name || '').trim();
            if (pl) {
                const custom = !!nm && nm !== 'Ruta planificada';
                pl.routeName = custom ? nm : '';
                pl.isCustomRouteName = custom;
                if (pl.activeTab === 'actions' && pl.actionsManager && typeof pl.actionsManager.renderActionsDrawer === 'function') pl.actionsManager.renderActionsDrawer();
            }
        } catch (_) { /* el nombre es secundario */ }
        if (vd && RV && RV.restore) {
            const p = planner();
            for (let i = 0; i < 60; i++) {   // espera (máx. ~9 s) a que la ruta activa esté lista
                if (p.routesList && p.routesList[p.currentRouteIndex] && !p.routeStale && !((p._pendingCalcs || 0) > 0)) break;
                await new Promise((r) => setTimeout(r, 150));
            }
            quietUntil = Date.now() + IMPORT_QUIET_MS;
            try { RV.restore(vd); } catch (e) { console.warn('planner-history: no se pudieron restaurar las rutas alternativas', e && e.message); }
            baseFp = fp(coords());
        }
    }

    // ============================================================================================================
    //  Modal «Importar y rutas guardadas»: pestaña Importar (vista previa + modo) y pestaña Historial (incrustada).
    //  Lo abren los dos botones de la tarjeta del panel de opciones (#import-hub-open-file / #import-hub-open-history).
    // ============================================================================================================
    const HUB_CSS = `
#ih-ov{position:fixed;inset:0;background:rgba(0,0,0,.75);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);z-index:10050;display:flex;align-items:center;justify-content:center;padding:20px;font-family:sans-serif}
#ih-ov .ih-box{background:#18181b;border:1px solid rgba(0,229,255,.4);border-radius:16px;width:100%;max-width:420px;max-height:85vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,.5);color:#ddd}
#ih-ov .ih-head{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid rgba(255,255,255,.1)}
#ih-ov .ih-head h3{margin:0;color:#00e5ff;font-size:1.05rem}
#ih-ov .ih-x{background:transparent;border:none;color:#fff;font-size:1.2rem;cursor:pointer;padding:4px}
#ih-ov .ih-tabs{display:flex;gap:6px;background:rgba(0,0,0,.25);padding:4px;border-radius:8px;margin:12px 16px 0}
#ih-ov .ih-tabs button{flex:1;background:transparent;color:#aaa;border:none;border-radius:6px;padding:7px;font-size:.82rem;font-weight:bold;cursor:pointer}
#ih-ov .ih-tabs button.on{background:#00e5ff;color:#121212}
#ih-ov .ih-body{padding:14px 16px 18px;overflow-y:auto;-webkit-overflow-scrolling:touch;display:flex;flex-direction:column;gap:12px;font-size:.85rem;line-height:1.4}
#ih-ov .ih-pick{display:flex;flex-direction:column;align-items:center;gap:6px;padding:26px 14px;border:1.5px dashed rgba(0,229,255,.5);border-radius:12px;background:rgba(0,229,255,.06);color:#fff;cursor:pointer;text-align:center;font-weight:bold;font-size:.92rem;width:100%;box-sizing:border-box}
#ih-ov .ih-pick.drag{background:rgba(0,229,255,.16)}
#ih-ov .ih-pick small{color:#aaa;font-weight:normal;font-size:.76rem}
#ih-ov .ih-card{border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);border-radius:12px;padding:12px}
#ih-ov .ih-title{font-weight:bold;color:#fff;font-size:.95rem;word-break:break-word}
#ih-ov .ih-file{color:#8a9;font-size:.74rem;margin-top:2px;word-break:break-all}
#ih-ov .ih-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:9px}
#ih-ov .ih-chips span{background:rgba(0,229,255,.12);border:1px solid rgba(0,229,255,.3);color:#cfefff;border-radius:999px;padding:3px 9px;font-size:.76rem}
#ih-ov .ih-chips span.mute{background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.18);color:#aaa}
#ih-ov .ih-note{margin-top:9px;font-size:.78rem;color:#ffcc80;background:rgba(255,183,77,.08);border:1px solid rgba(255,183,77,.3);border-radius:8px;padding:7px 9px}
#ih-ov .ih-note.info{color:#cfefff;background:rgba(0,229,255,.07);border-color:rgba(0,229,255,.25)}
#ih-ov .ih-opt{display:flex;gap:10px;align-items:flex-start;border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:10px 12px;cursor:pointer}
#ih-ov .ih-opt.on{border-color:rgba(0,229,255,.7);background:rgba(0,229,255,.07)}
#ih-ov .ih-opt input{margin-top:3px;accent-color:#00e5ff}
#ih-ov .ih-opt b{color:#fff;font-size:.88rem}
#ih-ov .ih-opt em{font-style:normal;color:#121212;background:#00e5ff;border-radius:999px;font-size:.66rem;font-weight:bold;padding:1px 7px;margin-left:6px}
#ih-ov .ih-opt small{display:block;color:#aaa;font-size:.76rem;margin-top:2px}
#ih-ov .ih-opt select{margin-top:8px;width:100%;background:rgba(0,0,0,.4);color:#fff;border:1px solid rgba(0,229,255,.3);padding:7px;border-radius:6px;font-size:.8rem}
#ih-ov .ih-go{background:#00e5ff;color:#121212;border:none;border-radius:10px;padding:12px;font-weight:bold;font-size:.92rem;cursor:pointer}
#ih-ov .ih-go[disabled]{opacity:.55;cursor:default}
#ih-ov .ih-link{background:none;border:none;color:#00e5ff;text-decoration:underline;cursor:pointer;font-size:.8rem;padding:2px;align-self:center}
#ih-ov .ih-err{color:#ff8a80;background:rgba(255,82,82,.08);border:1px solid rgba(255,82,82,.35);border-radius:10px;padding:10px 12px;font-size:.82rem}
#ih-ov .omh-host{min-height:60px}`;
    const FALLBACK_PROFILES = [['hiking-mountain', 'Senderismo'], ['trekking', 'Trekking'], ['mtb', 'MTB'], ['gravel', 'Gravel'], ['fastbike', 'Carretera']];
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const ERR_TXT = { format: 'Formato no válido: elige un archivo .gpx o .kml.', read: 'No se pudo leer el archivo.', parse: 'El archivo está dañado o no se puede interpretar.', empty: 'No se han encontrado coordenadas en el archivo.' };
    const isPhone = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '') || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
    const fmtKm = (k) => (k >= 100 ? Math.round(k) : k.toFixed(1)).toString().replace('.', ',') + ' km';

    let hub = null;   // { el, tab, destroyHist, close }

    function profileOptions() {
        const sel = document.getElementById('import-profile-select');
        let list = sel ? Array.from(sel.options).filter((o) => o.value !== 'original-track' && o.value !== 'manual-straight').map((o) => [o.value, o.textContent.trim()]) : [];
        if (!list.length) list = FALLBACK_PROFILES;
        let saved = null; try { saved = localStorage.getItem('otromundo_import_profile'); } catch (_) { /* ignorar */ }
        return { list, saved: list.some((p) => p[0] === saved) ? saved : list[0][0] };
    }

    function openHub(tab) {
        if (hub) { switchTab(tab || hub.tab); return; }
        if (!document.getElementById('ih-css')) { const st = document.createElement('style'); st.id = 'ih-css'; st.textContent = HUB_CSS; document.head.appendChild(st); }
        const ov = document.createElement('div');
        ov.id = 'ih-ov';
        ov.innerHTML = '<div class="ih-box" role="dialog" aria-modal="true" aria-label="Importar y rutas guardadas"><div class="ih-head"><h3>Importar y rutas guardadas</h3><button class="ih-x" type="button" aria-label="Cerrar">✕</button></div>' +
            '<div class="ih-tabs"><button type="button" data-t="import">Importar</button><button type="button" data-t="history">Historial</button></div><div class="ih-body"></div></div>';
        document.body.appendChild(ov);
        const st = { el: ov, tab: null, destroyHist: null, busy: false, file: null, info: null, mode: 'original', profile: profileOptions().saved, err: null, loading: false, token: 0 };
        hub = st;
        const onKey = (e) => { if (e.key === 'Escape') close(); };
        function close() {
            if (st.busy) return;
            if (st.destroyHist) st.destroyHist();
            document.removeEventListener('keydown', onKey); ov.remove(); if (hub === st) hub = null;
        }
        st.close = close;
        document.addEventListener('keydown', onKey);
        ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
        ov.querySelector('.ih-x').addEventListener('click', close);
        ov.querySelectorAll('.ih-tabs button').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.t)));
        // Arrastrar y soltar (PC)
        ov.addEventListener('dragover', (e) => { if (st.tab === 'import' && !st.busy) { e.preventDefault(); } });
        ov.addEventListener('drop', (e) => { if (st.tab !== 'import' || st.busy) return; e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) chooseFile(f); });
        switchTab(tab || 'import');
    }

    function switchTab(tab) {
        if (!hub || hub.busy) return;
        hub.tab = tab === 'history' ? 'history' : 'import';
        hub.el.querySelectorAll('.ih-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === hub.tab));
        if (hub.destroyHist) { hub.destroyHist(); hub.destroyHist = null; }
        if (hub.tab === 'history') renderHistory(); else renderImport();
    }

    // ---------------------------------------------------------------------------------------------- pestaña Historial
    async function renderHistory() {
        const st = hub, body = st.el.querySelector('.ih-body'), my = ++st.token;
        body.innerHTML = '<div style="color:#9aa;text-align:center;padding:18px">Cargando…</div>';
        let c = { analyzer: 0, planner: 0 };
        try { c = await H().counts(); } catch (_) { /* el selector mostrará el aviso de no disponible */ }
        if (hub !== st || st.tab !== 'history' || my !== st.token) return;
        // El historial del analizador solo tiene sentido en el teléfono (OruxMaps); en PC solo si ya hay rutas guardadas.
        const sources = (isPhone() || c.analyzer > 0) ? ['analyzer', 'planner'] : ['planner'];
        let tab = 'planner'; try { const t = sessionStorage.getItem('omh_tab'); if (sources.includes(t)) tab = t; } catch (_) { /* ignorar */ }
        const host = document.createElement('div');
        body.innerHTML = ''; body.appendChild(host);
        const mp = H().mountPicker(host, { sources, tab, embed: true, accent: { color: '#00e5ff', bg: 'rgba(0,229,255,.16)' },
            actions: [{ id: 'open', label: 'Abrir' }], beforePick: () => { if (hub === st) st.close(); }, onPick: (meta) => loadFromHistory(meta) });
        st.destroyHist = () => mp.destroy();
    }

    // ---------------------------------------------------------------------------------------------- pestaña Importar
    async function chooseFile(file) {
        const st = hub; if (!st || st.busy) return;
        st.file = file; st.info = null; st.err = null; st.loading = true; st.mode = 'original';
        renderImport();
        let info;
        try { info = await window.TrackImporter.inspectFile(file); } catch (_) { info = { ok: false, error: 'parse' }; }
        if (hub !== st) return;
        st.loading = false;
        if (!info.ok) { st.err = ERR_TXT[info.error] || ERR_TXT.parse; st.file = null; } else st.info = info;
        renderImport();
    }

    function renderImport() {
        const st = hub; if (!st || st.tab !== 'import') return;
        const body = st.el.querySelector('.ih-body');
        const input = document.createElement('input'); input.type = 'file'; input.style.display = 'none';   // sin 'accept': en iOS filtra mal .gpx/.kml
        input.addEventListener('change', () => { const f = input.files && input.files[0]; if (f) chooseFile(f); });
        const pickBtn = (label, sub) => `<button type="button" class="ih-pick"><span>${label}</span><small>${sub}</small></button>`;
        let html = '';
        if (st.loading) html = '<div style="color:#9aa;text-align:center;padding:22px">Leyendo archivo…</div>';
        else if (!st.info) {
            html = (st.err ? `<div class="ih-err">${esc(st.err)}</div>` : '') + pickBtn('Elegir archivo GPX / KML', isPhone() ? 'Verás un resumen antes de importar' : 'o arrástralo aquí · verás un resumen antes de importar');
        } else {
            const f = st.info, chips = [];
            if (!f.onlyWaypoints) { chips.push(`<span>${fmtKm(f.km)}</span>`); chips.push(f.hasEle ? `<span>+${Math.round(f.gain)} m</span>` : '<span class="mute">sin altitudes</span>'); }
            if (f.waypoints) chips.push(`<span class="mute">${f.waypoints} waypoint${f.waypoints === 1 ? '' : 's'}</span>`);
            let notes = '';
            if (f.onlyWaypoints) notes += '<div class="ih-note info">Este archivo solo trae waypoints: se cargarán como pines y tu ruta actual no se toca.</div>';
            if (f.tracks > 1) notes += `<div class="ih-note">El archivo trae ${f.tracks} tracks: se importará solo el primero.</div>`;
            html = `<div class="ih-card"><div class="ih-title">${esc(f.title || f.fileName)}</div><div class="ih-file">${esc(f.fileName)}</div><div class="ih-chips">${chips.join('')}</div>${notes}</div>`;
            if (!f.onlyWaypoints) {
                const po = profileOptions();
                html += `<label class="ih-opt${st.mode === 'original' ? ' on' : ''}"><input type="radio" name="ih-mode" value="original"${st.mode === 'original' ? ' checked' : ''}><div><b>Track original editable</b><em>Recomendada</em><small>Conserva la geometría exacta del archivo. Podrás moverla y editarla después.</small></div></label>` +
                    `<label class="ih-opt${st.mode === 'brouter' ? ' on' : ''}"><input type="radio" name="ih-mode" value="brouter"${st.mode === 'brouter' ? ' checked' : ''}><div><b>Adaptar con BRouter</b><small>Recalcula la ruta sobre caminos a partir de ~10 puntos clave con el perfil elegido. Cambia la geometría y necesita conexión.</small>` +
                    (st.mode === 'brouter' ? `<select class="ih-prof">${po.list.map((p) => `<option value="${esc(p[0])}"${p[0] === st.profile ? ' selected' : ''}>${esc(p[1])}</option>`).join('')}</select>` : '') + '</div></label>';
            }
            html += `<button type="button" class="ih-go">${f.onlyWaypoints ? 'Cargar waypoints' : 'Importar ruta'}</button><button type="button" class="ih-link">Elegir otro archivo</button>`;
        }
        body.innerHTML = html; body.appendChild(input);
        const pk = body.querySelector('.ih-pick'); if (pk) pk.addEventListener('click', () => input.click());
        const other = body.querySelector('.ih-link'); if (other) other.addEventListener('click', () => { st.info = null; st.file = null; st.err = null; renderImport(); });
        body.querySelectorAll('input[name="ih-mode"]').forEach((r) => r.addEventListener('change', () => { st.mode = r.value; renderImport(); }));
        const sel = body.querySelector('.ih-prof');
        if (sel) { sel.addEventListener('change', () => { st.profile = sel.value; try { localStorage.setItem('otromundo_import_profile', sel.value); } catch (_) { /* ignorar */ } }); st.profile = sel.value; }
        const go = body.querySelector('.ih-go'); if (go) go.addEventListener('click', () => doImport(go));
    }

    async function doImport(btn) {
        const st = hub; if (!st || !st.file || st.busy) return;
        st.busy = true; btn.disabled = true; btn.textContent = st.mode === 'brouter' && !st.info.onlyWaypoints ? 'Adaptando con BRouter…' : 'Importando…';
        const opts = { mode: st.mode, profile: st.profile };
        try { await window.TrackImporter.processFile(st.file, opts); }
        catch (e) { console.warn('import-hub: importación fallida', e); }
        st.busy = false; if (hub === st) st.close();
    }

    function openPicker() { openHub('history'); }

    // Los botones de la tarjeta «Importar y rutas guardadas» (delegado: sobrevive a re-render del panel).
    document.addEventListener('click', (e) => {
        const b = e.target.closest && e.target.closest('#import-hub-open-file, #import-hub-open-history');
        if (!b) return;
        e.preventDefault();
        if (!window.TrackImporter || typeof window.TrackImporter.inspectFile !== 'function') { alert('Falta actualizar track-importer.js'); return; }
        openHub(b.id === 'import-hub-open-history' ? 'history' : 'import');
    });

    function init() {
        if (!H()) { console.warn('planner-history: falta history-db.js'); return; }
        wrapImporter();
        let tries = 0;
        const t = setInterval(() => { if (hook() || ++tries > 40) clearInterval(t); }, 250);   // espera a que exista window.RoutePlanner
    }
    window.PlannerHistory = { saveNow, openPicker, openHub, loadFromHistory };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
