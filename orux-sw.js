// ============================================================================
// orux-sw.js  ·  OtroMundo · Recepción de tracks de OruxMaps (POST) en el service worker
// ----------------------------------------------------------------------------
// Se carga desde sw.js con UNA línea, lo más arriba posible (antes de cualquier otro 'fetch'):
//        importScripts('./orux-sw.js');
// Qué hace: intercepta  POST <scope>analyze  (multipart/form-data o x-www-form-urlencoded) con el campo 'gpx'
// (texto del GPX o archivo), lo guarda en IndexedDB ('otromundo-orux' / 'inbox' / 'last') y responde con una
// redirección 303 a  <scope>?orux=1, donde orux-analyzer.js lo recoge y abre el análisis.
// No toca ninguna otra petición (los GET y el resto de POST pasan de largo) ni la caché de la app.
// ============================================================================
(function () {
    'use strict';
    const ENTRY = 'analyze';
    const DB_NAME = 'otromundo-orux', STORE = 'inbox', KEY = 'last';

    function putInbox(record) {
        return new Promise((resolve, reject) => {
            const rq = indexedDB.open(DB_NAME, 1);
            rq.onupgradeneeded = () => { if (!rq.result.objectStoreNames.contains(STORE)) rq.result.createObjectStore(STORE); };
            rq.onerror = () => reject(rq.error);
            rq.onsuccess = () => {
                const db = rq.result;
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).put(record, KEY);
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); };
            };
        });
    }

    function errorPage(status, msg) {
        const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            + '<body style="background:#121214;color:#fff;font:16px sans-serif;padding:24px"><h3>OtroMundo</h3><p>' + msg + '</p>'
            + '<p><a style="color:#00e5ff" href="./">Abrir OtroMundo</a></p>';
        return new Response(html, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }

    async function handle(request, scope) {
        try {
            const fd = await request.formData();
            let gpx = null, filename = '';
            const direct = fd.get('gpx');
            if (direct != null) {
                if (typeof direct === 'string') gpx = direct;
                else { gpx = await direct.text(); filename = direct.name || ''; }
            } else {
                // Si el archivo llega con otro nombre de campo, se acepta el primero que sea un archivo.
                for (const v of fd.values()) { if (typeof v !== 'string') { gpx = await v.text(); filename = v.name || ''; break; } }
            }
            if (!gpx || !gpx.trim()) return errorPage(400, 'No se recibió ningún GPX (campo «gpx» vacío).');
            await putInbox({ gpx, filename, ts: Date.now() });
            return Response.redirect(new URL('./?orux=1', scope).href, 303);
        } catch (e) {
            return errorPage(500, 'No se pudo recibir el track: ' + String(e && e.message ? e.message : e).replace(/[<>&]/g, ''));
        }
    }

    self.addEventListener('fetch', (event) => {
        const req = event.request;
        if (req.method !== 'POST') return;
        const scope = self.registration && self.registration.scope;
        if (!scope) return;
        const target = new URL(ENTRY, scope);
        const url = new URL(req.url);
        if (url.origin !== target.origin || url.pathname !== target.pathname) return;
        event.respondWith(handle(req, scope));
    });
})();
