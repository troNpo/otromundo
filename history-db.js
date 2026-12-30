/* ============================================================================================================
 * history-db.js  ·  Historial compartido de rutas de OtroMundo (analizador de OruxMaps + planificador)
 * ------------------------------------------------------------------------------------------------------------
 * Una sola base IndexedDB 'otromundo_history' (v1) con dos stores para no penalizar el arranque:
 *   - meta     (ligero, índice 'source'): { id, source, name, distanceKm, elevationGain, hasSensors, updatedAt }
 *   - payloads (pesado, solo se lee al abrir una ruta): { id, gpx }
 * Dos listas independientes de HASTA 10 rutas: source 'analyzer' (recibidas desde OruxMaps) y 'planner' (creadas o
 * editadas en el planificador). Al guardar se aplica una cola FIFO por 'source' en la MISMA transacción, borrando
 * las más antiguas de 'meta' y de 'payloads'.
 *
 * API pública (window.OtroMundoHistory), todo devuelve promesas que NUNCA se quedan colgadas (timeout de apertura):
 *   save({ id?, source, name, gpx, distanceKm?, elevationGain?, hasSensors?, updatedAt? }) → { id, evicted: [ids] }
 *   list(source) → [meta]  (más reciente primero)        counts() → { analyzer: n, planner: n }
 *   getMeta(id) → meta|null                               getGpx(id) → string|null
 *   remove(id)                                            clear(source)
 *   onChange(fn) → unsubscribe     (avisa también entre pestañas/módulos vía BroadcastChannel)
 *   openPicker({ title, tab, excludeId, actions, onPick }) → abre el selector con las dos pestañas
 *   mountPicker(host, { sources, tab, excludeId, actions, onPick, beforePick, accent, embed }) → lo mismo incrustado en un contenedor
 *   fingerprint(texto) → hash corto (ids deterministas: recargar la página no duplica entradas)
 *   statsFromCoords(coords) / statsFromGpx(gpx) / gpxHasSensors(gpx) → ayudas para rellenar los metadatos
 *   available → false si IndexedDB no existe o falló al abrir (modo privado antiguo de Safari, etc.)
 * Vanilla JS, sin dependencias ni build. Compatible con el Service Worker: solo hay que precachear este archivo.
 * ============================================================================================================ */
(function () {
    'use strict';
    if (window.OtroMundoHistory) return;

    const DB_NAME = 'otromundo_history', DB_VERSION = 1, MAX_PER_SOURCE = 10, OPEN_TIMEOUT_MS = 6000;
    const SOURCES = ['analyzer', 'planner'];
    const LEGACY_DB = 'otromundo-orux-history', LEGACY_FLAG = 'otromundo_history_legacy_done';
    const CHANNEL = 'otromundo_history';
    const SOURCE_LABEL = { analyzer: 'Analizador', planner: 'Planificador' };

    const api = { available: typeof indexedDB !== 'undefined' && !!indexedDB, lastError: null, MAX: MAX_PER_SOURCE, SOURCES };
    const listeners = new Set();
    let dbPromise = null, bc = null;

    // ------------------------------------------------------------------------------------------------ utilidades
    const fail = (code, cause) => { const e = new Error(code); e.cause = cause; api.lastError = e; return e; };
    const notify = (detail) => {
        listeners.forEach((fn) => { try { fn(detail); } catch (_) { /* un oyente roto no afecta a los demás */ } });
    };
    function postChange(detail) {
        try { if (bc) bc.postMessage(detail); } catch (_) { /* canal cerrado */ }
    }
    try {
        if (typeof BroadcastChannel !== 'undefined') {
            bc = new BroadcastChannel(CHANNEL);
            bc.onmessage = (ev) => notify(Object.assign({ remote: true }, ev.data || {}));
        }
    } catch (_) { bc = null; }

    // FNV-1a de 32 bits sobre el texto + longitud: barato y suficiente para identificar un GPX (no es criptográfico).
    function fingerprint(text) {
        const s = String(text || '');
        let h = 0x811c9dc5;
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
        return h.toString(36) + '-' + s.length.toString(36);
    }
    api.fingerprint = fingerprint;

    // Distancia y desnivel positivo con histéresis de 3 m (como el analizador, para que las cifras coincidan).
    function statsFromCoords(coords) {
        const out = { distanceKm: 0, elevationGain: null };
        if (!Array.isArray(coords) || coords.length < 2) return out;
        const k = Math.PI / 180;
        let dist = 0, gain = 0, hasEle = false, ref = null;
        for (let i = 0; i < coords.length; i++) {
            const c = coords[i];
            if (i > 0) {
                const p = coords[i - 1];
                dist += 6371000 * Math.hypot((c[1] - p[1]) * k, (c[0] - p[0]) * k * Math.cos(p[1] * k));
            }
            const z = c[2];
            if (Number.isFinite(z)) {
                hasEle = true;
                if (ref === null) ref = z;
                else if (z - ref >= 3) { gain += z - ref; ref = z; }
                else if (ref - z >= 3) ref = z;
            }
        }
        out.distanceKm = dist / 1000;
        out.elevationGain = hasEle ? gain : null;
        return out;
    }
    api.statsFromCoords = statsFromCoords;

    function statsFromGpx(gpx) {
        try {
            const doc = new DOMParser().parseFromString(String(gpx), 'application/xml');
            let nodes = Array.from(doc.getElementsByTagName('trkpt'));
            if (nodes.length < 2) nodes = Array.from(doc.getElementsByTagName('rtept'));
            const coords = nodes.map((n) => {
                const e = n.getElementsByTagName('ele')[0], z = e ? parseFloat(e.textContent) : NaN;
                return [parseFloat(n.getAttribute('lon')), parseFloat(n.getAttribute('lat')), z];
            }).filter((c) => Number.isFinite(c[0]) && Number.isFinite(c[1]));
            return statsFromCoords(coords);
        } catch (_) { return { distanceKm: 0, elevationGain: null }; }
    }
    api.statsFromGpx = statsFromGpx;

    api.gpxHasSensors = (gpx) => /<(?:\w+:)?(?:hr|cad|power|atemp)>\s*\d/i.test(String(gpx || ''));

    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    // ------------------------------------------------------------------------------------------------ apertura
    function openDb() {
        if (!api.available) return Promise.reject(fail('HISTORY_UNAVAILABLE'));
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            let settled = false, rq;
            const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
            // Safari/iOS puede dejar la apertura colgada (modo privado antiguo, almacenamiento bloqueado): se corta a los 6 s.
            const timer = setTimeout(() => done(reject, fail('HISTORY_TIMEOUT')), OPEN_TIMEOUT_MS);
            try { rq = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { done(reject, fail('HISTORY_UNAVAILABLE', e)); return; }
            rq.onupgradeneeded = () => {
                const db = rq.result;
                if (!db.objectStoreNames.contains('meta')) {
                    const meta = db.createObjectStore('meta', { keyPath: 'id' });
                    meta.createIndex('source', 'source', { unique: false });
                }
                if (!db.objectStoreNames.contains('payloads')) db.createObjectStore('payloads', { keyPath: 'id' });
            };
            rq.onsuccess = () => {
                const db = rq.result;
                // Si otra pestaña pide una versión nueva, se suelta la conexión (si no, esa pestaña quedaría bloqueada).
                db.onversionchange = () => { try { db.close(); } catch (_) { /* ya cerrada */ } dbPromise = null; };
                db.onclose = () => { dbPromise = null; };
                done(resolve, db);
            };
            rq.onerror = () => done(reject, fail('HISTORY_UNAVAILABLE', rq.error));
            rq.onblocked = () => { /* esperar: el timeout se encarga si no se libera */ };
        }).catch((e) => { dbPromise = null; throw e; });
        return dbPromise;
    }

    // Ejecuta fn(stores) dentro de una transacción y resuelve al COMPLETARSE (oncomplete), con reintento si la conexión
    // estaba cerrándose (InvalidStateError, frecuente en Safari tras segundo plano).
    async function run(storeNames, mode, fn, attempt) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            let tx, result;
            try { tx = db.transaction(storeNames, mode); } catch (e) {
                dbPromise = null;
                if (!attempt && e && (e.name === 'InvalidStateError' || e.name === 'TransactionInactiveError')) { run(storeNames, mode, fn, 1).then(resolve, reject); return; }
                reject(fail('HISTORY_UNAVAILABLE', e)); return;
            }
            try { result = fn(storeNames.length === 1 ? tx.objectStore(storeNames[0]) : { meta: tx.objectStore('meta'), payloads: tx.objectStore('payloads') }, tx); }
            catch (e) { try { tx.abort(); } catch (_) { /* ya abortada */ } reject(fail('HISTORY_ERROR', e)); return; }
            tx.oncomplete = () => resolve(result && Object.prototype.hasOwnProperty.call(result, '_v') ? result._v : result);
            tx.onabort = () => reject(fail(tx.error && tx.error.name === 'QuotaExceededError' ? 'HISTORY_QUOTA' : 'HISTORY_ABORTED', tx.error));
            tx.onerror = () => { /* el detalle llega por onabort */ };
        });
    }
    const reqValue = (rq, holder) => { rq.onsuccess = () => { holder._v = rq.result; }; return holder; };

    // ------------------------------------------------------------------------------------------------ operaciones
    api.save = async function (rec) {
        if (!rec || !SOURCES.includes(rec.source)) throw fail('HISTORY_BAD_SOURCE');
        const gpx = String(rec.gpx || '');
        if (gpx.length < 50) throw fail('HISTORY_EMPTY');
        const id = rec.id || ((rec.source === 'analyzer' ? 'a_' : 'p_') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
        const meta = {
            id, source: rec.source, name: String(rec.name || 'Ruta').slice(0, 120),
            distanceKm: Number.isFinite(rec.distanceKm) ? rec.distanceKm : 0,
            elevationGain: Number.isFinite(rec.elevationGain) ? rec.elevationGain : null,
            hasSensors: !!rec.hasSensors, updatedAt: Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now()
        };
        const holder = { _v: { id, evicted: [] } };
        await run(['meta', 'payloads'], 'readwrite', (st) => {
            st.payloads.put({ id, gpx });
            st.meta.put(meta);
            // Cola FIFO por source dentro de la misma transacción: lee solo 'meta' (ligero) y borra de ambos stores.
            const rq = st.meta.index('source').getAll(IDBKeyRange.only(meta.source));
            rq.onsuccess = () => {
                const all = (rq.result || []).sort((a, b) => b.updatedAt - a.updatedAt);
                all.slice(MAX_PER_SOURCE).forEach((old) => { st.meta.delete(old.id); st.payloads.delete(old.id); holder._v.evicted.push(old.id); });
            };
            return holder;
        });
        // Mejor esfuerzo: pedir almacenamiento persistente para que el navegador no purgue el historial.
        try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) { /* opcional */ }
        const detail = { type: 'save', source: meta.source, id };
        notify(detail); postChange(detail);
        return holder._v;
    };

    api.list = async function (source) {
        if (!SOURCES.includes(source)) return [];
        const holder = {};
        await run(['meta'], 'readonly', (st) => reqValue(st.index('source').getAll(IDBKeyRange.only(source)), holder));
        return (holder._v || []).sort((a, b) => b.updatedAt - a.updatedAt);
    };
    api.counts = async function () {
        const out = { analyzer: 0, planner: 0 };
        const holder = {};
        await run(['meta'], 'readonly', (st) => reqValue(st.getAll(), holder));
        (holder._v || []).forEach((m) => { if (out[m.source] != null) out[m.source]++; });
        return out;
    };
    api.getMeta = async function (id) { const h = {}; await run(['meta'], 'readonly', (st) => reqValue(st.get(id), h)); return h._v || null; };
    api.getGpx = async function (id) { const h = {}; await run(['payloads'], 'readonly', (st) => reqValue(st.get(id), h)); return h._v ? h._v.gpx : null; };
    api.remove = async function (id) {
        let source = null;
        await run(['meta', 'payloads'], 'readwrite', (st) => {
            const g = st.meta.get(id); g.onsuccess = () => { if (g.result) source = g.result.source; };
            st.meta.delete(id); st.payloads.delete(id);
        });
        const detail = { type: 'remove', source, id }; notify(detail); postChange(detail);
    };
    api.clear = async function (source) {
        if (!SOURCES.includes(source)) return;
        await run(['meta', 'payloads'], 'readwrite', (st) => {
            const rq = st.meta.index('source').getAllKeys(IDBKeyRange.only(source));
            rq.onsuccess = () => (rq.result || []).forEach((k) => { st.meta.delete(k); st.payloads.delete(k); });
        });
        const detail = { type: 'clear', source }; notify(detail); postChange(detail);
    };
    api.onChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

    // ------------------------------------------------------------------------------------------------ migración
    // Una sola vez: pasa al nuevo formato los tracks que guardaba la versión anterior del analizador ('otromundo-orux-history').
    async function migrateLegacy() {
        try { if (localStorage.getItem(LEGACY_FLAG) === '1') return; } catch (_) { /* sin localStorage: se intenta igualmente */ }
        if (!api.available) return;
        try {
            if (typeof indexedDB.databases === 'function') {
                const dbs = await indexedDB.databases();
                if (!dbs.some((d) => d.name === LEGACY_DB)) { try { localStorage.setItem(LEGACY_FLAG, '1'); } catch (_) { /* ok */ } return; }
            }
            const old = await new Promise((resolve) => {
                let rq; try { rq = indexedDB.open(LEGACY_DB); } catch (_) { resolve(null); return; }
                rq.onupgradeneeded = () => { try { rq.transaction.abort(); } catch (_) { /* no existía: se descarta */ } };
                rq.onsuccess = () => {
                    const db = rq.result;
                    if (!db.objectStoreNames.contains('tracks')) { db.close(); resolve([]); return; }
                    const g = db.transaction('tracks', 'readonly').objectStore('tracks').getAll();
                    g.onsuccess = () => { db.close(); resolve(g.result || []); };
                    g.onerror = () => { db.close(); resolve(null); };
                };
                rq.onerror = () => resolve(null);
            });
            if (old === null) return;
            for (const t of old.sort((a, b) => (a.ts || 0) - (b.ts || 0))) {
                if (!t || !t.gpx) continue;
                const st = statsFromGpx(t.gpx);
                await api.save({ id: 'a_' + fingerprint(t.gpx), source: 'analyzer', name: t.name || 'Track', gpx: t.gpx,
                    distanceKm: Number.isFinite(t.km) ? t.km : st.distanceKm, elevationGain: st.elevationGain,
                    hasSensors: api.gpxHasSensors(t.gpx), updatedAt: t.ts || Date.now() });
            }
            try { indexedDB.deleteDatabase(LEGACY_DB); } catch (_) { /* ignorar */ }
            try { localStorage.setItem(LEGACY_FLAG, '1'); } catch (_) { /* ok */ }
        } catch (e) { /* la migración nunca debe romper el arranque */ }
    }
    // Se lanza en reposo, sin bloquear el arranque.
    (window.requestIdleCallback ? window.requestIdleCallback.bind(window) : (fn) => setTimeout(fn, 1500))(() => { migrateLegacy(); }, { timeout: 4000 });

    // ------------------------------------------------------------------------------------------------ selector (UI)
    // Colores de acento configurables (--omh-acc / --omh-acc-bg): rojo en el analizador, cian cuando se incrusta en el planificador.
    const CSS = `
#omh-ov{position:fixed;inset:0;z-index:2147482000;background:rgba(0,0,0,.55);display:flex;align-items:flex-end;justify-content:center;font-family:system-ui,-apple-system,sans-serif}
#omh-sheet{width:100%;max-width:560px;max-height:82vh;background:#17171a;color:#eee;border-radius:16px 16px 0 0;display:flex;flex-direction:column;padding-bottom:env(safe-area-inset-bottom,0px);box-shadow:0 -8px 30px rgba(0,0,0,.5)}
#omh-sheet header{display:flex;align-items:center;justify-content:space-between;padding:14px 16px 6px}
#omh-sheet header b{font-size:1rem}#omh-x{background:none;border:none;color:#aaa;font-size:22px;padding:4px 8px;cursor:pointer}
#omh-sheet .omh-list{overflow-y:auto;-webkit-overflow-scrolling:touch}
.omh-host{--omh-acc:#ff3b30;--omh-acc-bg:rgba(255,59,48,.18)}
.omh-tabs{display:flex;gap:8px;padding:6px 16px 10px}
.omh-embed .omh-tabs{padding:0 0 10px}
.omh-tabs button{flex:1;background:rgba(255,255,255,.06);color:#ccc;border:1px solid rgba(255,255,255,.15);border-radius:10px;padding:9px 6px;font-size:.82rem;font-weight:600;cursor:pointer}
.omh-tabs button.on{background:var(--omh-acc-bg);border-color:var(--omh-acc);color:#fff}
.omh-tabs .omh-cap{flex:1;color:#9aa;font-size:.78rem;padding:2px 2px 0}
.omh-list{padding:0 12px 14px}
.omh-embed .omh-list{padding:0}
.omh-it{display:flex;align-items:center;gap:8px;padding:10px 8px;border-bottom:1px solid rgba(255,255,255,.07);cursor:pointer}
.omh-it.dis{opacity:.45;cursor:default}
.omh-m{flex:1;min-width:0}.omh-m b{display:block;font-size:.9rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.omh-m small{color:#9aa;font-size:.74rem}.omh-m small i{font-style:normal;color:#ff6b6b;margin-left:4px}
.omh-m small i::before{content:'';display:inline-block;width:1em;height:1em;vertical-align:-0.15em;background-color:currentColor;-webkit-mask:url('ui-icons/fi-rr-heart.svg') center/contain no-repeat;mask:url('ui-icons/fi-rr-heart.svg') center/contain no-repeat}
.omh-a button{background:rgba(255,255,255,.08);color:#fff;border:1px solid rgba(255,255,255,.22);border-radius:8px;padding:6px 9px;font-size:.74rem;margin-left:4px;cursor:pointer}
.omh-a button.pri{border-color:var(--omh-acc);background:var(--omh-acc-bg)}
.omh-a button.del{border:none;background:none;color:#999;font-size:16px;padding:6px 8px}
.omh-empty{color:#9aa;font-size:.82rem;padding:18px 8px;text-align:center;line-height:1.4}`;
    function ensureCss() {
        if (document.getElementById('omh-css')) return;
        const st = document.createElement('style'); st.id = 'omh-css'; st.textContent = CSS; document.head.appendChild(st);
    }

    function fmtDate(ts) {
        try { return new Date(ts).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; }
    }

    /* Monta pestañas + lista dentro de `host` (así se reutiliza en el selector del analizador y en el modal del planificador).
     * opts: { sources:['analyzer','planner'] (por defecto las dos; con una sola no hay pestañas), tab, excludeId,
     *         actions:[{id,label,primary?}], onPick(meta, actionId), beforePick() , accent:{color,bg}, embed:true }
     * Con una sola acción, tocar la fila entera la ejecuta; con varias, cada fila muestra un botón por acción.
     * Devuelve { destroy, refresh }. Se refresca sola si el historial cambia (otra pestaña o autoguardado). */
    api.mountPicker = function (host, opts) {
        opts = opts || {};
        ensureCss();
        const sources = (opts.sources || SOURCES).filter((s) => SOURCES.includes(s));
        if (!sources.length) sources.push('planner');
        const actions = opts.actions && opts.actions.length ? opts.actions : [{ id: 'open', label: 'Abrir' }];
        let tab = opts.tab || null;
        try { if (!tab) tab = sessionStorage.getItem('omh_tab'); } catch (_) { /* ignorar */ }
        if (!sources.includes(tab)) tab = sources.includes('analyzer') ? 'analyzer' : sources[0];
        host.classList.add('omh-host'); if (opts.embed) host.classList.add('omh-embed');
        if (opts.accent) { host.style.setProperty('--omh-acc', opts.accent.color); host.style.setProperty('--omh-acc-bg', opts.accent.bg); }
        host.innerHTML = '<div class="omh-tabs"></div><div class="omh-list"></div>';
        const tabsEl = host.querySelector('.omh-tabs'), listEl = host.querySelector('.omh-list');
        let counts = { analyzer: 0, planner: 0 }, alive = true, seq = 0;

        const drawTabs = () => {
            if (sources.length === 1) { const s = sources[0]; tabsEl.innerHTML = `<div class="omh-cap">${SOURCE_LABEL[s]} · ${counts[s]}/${MAX_PER_SOURCE} rutas</div>`; return; }
            tabsEl.innerHTML = sources.map((s) => `<button data-s="${s}" class="${s === tab ? 'on' : ''}">${SOURCE_LABEL[s]} (${counts[s]}/${MAX_PER_SOURCE})</button>`).join('');
            tabsEl.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
                tab = b.dataset.s; try { sessionStorage.setItem('omh_tab', tab); } catch (_) { /* ignorar */ }
                refresh();
            }));
        };
        async function refresh() {
            if (!alive) return;
            const my = ++seq;
            tab = sources.length === 1 ? sources[0] : tab;
            drawTabs();
            listEl.innerHTML = '<div class="omh-empty">Cargando…</div>';
            let items, c;
            try { [items, c] = await Promise.all([api.list(tab), api.counts()]); }
            catch (e) { if (alive && my === seq) listEl.innerHTML = '<div class="omh-empty">El historial no está disponible en este navegador (¿modo privado o almacenamiento bloqueado?).</div>'; return; }
            if (!alive || my !== seq) return;
            counts = c; drawTabs();
            if (!items.length) { listEl.innerHTML = `<div class="omh-empty">${tab === 'analyzer' ? 'Aún no hay rutas recibidas desde OruxMaps.' : 'Aún no hay rutas del planificador. Se guardan solas al crear o editar una ruta.'}</div>`; return; }
            listEl.innerHTML = items.map((m) => {
                const dis = opts.excludeId && m.id === opts.excludeId;
                const sub = [fmtDate(m.updatedAt), m.distanceKm ? m.distanceKm.toFixed(1).replace('.', ',') + ' km' : '', m.elevationGain != null ? '+' + Math.round(m.elevationGain) + ' m' : ''].filter(Boolean).join(' · ');
                const btns = actions.length > 1 && !dis ? actions.map((a) => `<button data-act="${esc(a.id)}" class="${a.primary ? 'pri' : ''}">${esc(a.label)}</button>`).join('') : '';
                return `<div class="omh-it${dis ? ' dis' : ''}" data-id="${esc(m.id)}"><div class="omh-m"><b>${esc(m.name)}</b><small>${esc(sub)}${m.hasSensors ? '<i title="Con sensores" role="img" aria-label="Con sensores"></i>' : ''}${dis ? ' · abierta ahora' : ''}</small></div><div class="omh-a">${btns}<button class="del" data-del="1" aria-label="Eliminar" title="Eliminar">✕</button></div></div>`;
            }).join('');
            const byId = new Map(items.map((m) => [m.id, m]));
            listEl.querySelectorAll('.omh-it').forEach((row) => {
                const meta = byId.get(row.dataset.id);
                row.addEventListener('click', async (ev) => {
                    const del = ev.target.closest('[data-del]');
                    if (del) {
                        ev.stopPropagation();
                        if (!window.confirm('¿Eliminar «' + meta.name + '» del historial?')) return;
                        try { await api.remove(meta.id); } catch (_) { /* la lista se refresca igualmente */ }
                        return;
                    }
                    if (row.classList.contains('dis')) return;
                    const btn = ev.target.closest('[data-act]');
                    const act = btn ? btn.dataset.act : (actions.length === 1 ? actions[0].id : null);
                    if (!act) return;
                    try { if (opts.beforePick) opts.beforePick(); } catch (_) { /* ignorar */ }
                    try { if (opts.onPick) await opts.onPick(meta, act); } catch (e) { console.warn('OtroMundoHistory.onPick', e); }
                });
            });
        }
        const off = api.onChange(() => { if (alive) refresh(); });
        refresh();
        return { destroy() { alive = false; off(); }, refresh };
    };

    /* Selector a pantalla completa (hoja inferior). opts: { title, tab, excludeId, actions, onPick, sources } */
    api.openPicker = function (opts) {
        opts = opts || {};
        if (document.getElementById('omh-ov')) return;
        ensureCss();
        const ov = document.createElement('div');
        ov.id = 'omh-ov';
        ov.innerHTML = `<div id="omh-sheet" role="dialog" aria-modal="true"><header><b>${esc(opts.title || 'Historial de rutas')}</b><button id="omh-x" aria-label="Cerrar">✕</button></header><div id="omh-body" style="display:flex;flex-direction:column;min-height:0"></div></div>`;
        document.body.appendChild(ov);
        let mp = null;
        const close = () => { if (mp) mp.destroy(); document.removeEventListener('keydown', onKey); ov.remove(); };
        const onKey = (e) => { if (e.key === 'Escape') close(); };
        document.addEventListener('keydown', onKey);
        ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
        ov.querySelector('#omh-x').addEventListener('click', close);
        mp = api.mountPicker(ov.querySelector('#omh-body'), Object.assign({}, opts, { beforePick: close }));
        return { close };
    };

    window.OtroMundoHistory = api;
})();
