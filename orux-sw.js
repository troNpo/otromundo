/* orux-sw.js - Intercepta POST /analyze de OruxMaps en el Service Worker
 *
 * Se carga desde sw.js con importScripts('./orux-sw.js') (primera línea).
 * Recibe POST <scope>analyze con el campo 'gpx' (texto o archivo) en multipart/form-data o
 * application/x-www-form-urlencoded, lo guarda en IndexedDB ('otromundo-orux' / 'inbox' / 'last') como
 * { gpxText, fileName, receivedAt } y redirige (303) a <scope>?orux=1, donde orux-analyzer.js lo recoge.
 *
 * El cuerpo se lee SIEMPRE con arrayBuffer() y se interpreta a mano (multipart / urlencoded). No se usa
 * request.formData() como vía principal porque en WebKit (iOS) falla con "Type error" dentro de un service worker.
 */

const ORUX_DB_NAME = 'otromundo-orux';
const ORUX_STORE_NAME = 'inbox';
const ORUX_RECORD_KEY = 'last';

function openOruxDb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(ORUX_DB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(ORUX_STORE_NAME)) {
                db.createObjectStore(ORUX_STORE_NAME);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function saveOruxPayload(payload) {
    const db = await openOruxDb();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(ORUX_STORE_NAME, 'readwrite');
        tx.objectStore(ORUX_STORE_NAME).put(payload, ORUX_RECORD_KEY);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => { db.close(); reject(tx.error); };
    });
}

// multipart/form-data -> [{ name, filename, value }] (el contenido se trata como texto UTF-8: un GPX es texto)
function parseOruxMultipart(text, contentType) {
    const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || '');
    if (!m) return [];
    const boundary = '--' + (m[1] || m[2]);
    const fields = [];
    text.split(boundary).forEach((part) => {
        let sep = part.indexOf('\r\n\r\n'), sepLen = 4;
        if (sep < 0) { sep = part.indexOf('\n\n'); sepLen = 2; }
        if (sep < 0) return;
        const head = part.slice(0, sep);
        const value = part.slice(sep + sepLen).replace(/\r?\n$/, '');
        const name = /\bname="([^"]*)"/i.exec(head);
        if (!name) return;
        const file = /\bfilename="([^"]*)"/i.exec(head);
        fields.push({ name: name[1], filename: file ? file[1] : '', value });
    });
    return fields;
}

// Devuelve { gpxText, fileName } a partir de la petición, sin depender de request.formData().
async function extractOruxGpx(request) {
    const contentType = request.headers.get('content-type') || '';
    const buf = await request.arrayBuffer();
    const text = new TextDecoder('utf-8').decode(buf);
    let gpxText = '';
    let fileName = 'track_orux.gpx';

    if (/multipart\/form-data/i.test(contentType)) {
        const fields = parseOruxMultipart(text, contentType);
        const f = fields.find((x) => x.name === 'gpx') || fields.find((x) => x.filename);
        if (f) {
            gpxText = f.value;
            if (f.filename) fileName = f.filename;
        }
        const nm = fields.find((x) => x.name === 'name' && !x.filename);
        if (nm && nm.value.trim() && !(f && f.filename)) fileName = nm.value.trim();
    } else if (/x-www-form-urlencoded/i.test(contentType)) {
        const params = new URLSearchParams(text);
        gpxText = params.get('gpx') || '';
        if ((params.get('name') || '').trim()) fileName = params.get('name').trim();
    }

    // Último recurso 1: formData() nativo (por si el cuerpo trae algo que el intérprete manual no entiende)
    if (!gpxText && /form/i.test(contentType)) {
        try {
            const fd = await new Response(buf, { headers: { 'Content-Type': contentType } }).formData();
            const entry = fd.get('gpx');
            if (typeof entry === 'string') gpxText = entry;
            else if (entry && typeof entry.text === 'function') { gpxText = await entry.text(); fileName = entry.name || fileName; }
        } catch (e) { /* se sigue con el último recurso */ }
    }
    // Último recurso 2: el cuerpo entero es el XML (POST con el GPX directo) o lo contiene
    if (!gpxText || !gpxText.includes('<gpx')) {
        const mm = text.match(/(<\?xml[\s\S]*?<\/gpx>|<gpx[\s\S]*?<\/gpx>)/i);
        if (mm) gpxText = mm[1].trim();
    }
    return { gpxText, fileName };
}

function oruxErrorPage(status, message) {
    const safe = String(message).replace(/[<>&]/g, '');
    return new Response(
        '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OtroMundo</title></head>' +
        '<body style="font-family:system-ui;padding:24px;background:#111;color:#fff">' +
        '<h2>OtroMundo</h2><p>' + safe + '</p>' +
        '<p><a href="./" style="color:#38bdf8">Abrir OtroMundo</a></p></body></html>',
        { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
}

async function handleOruxAnalyzePost(request) {
    let extracted;
    try {
        extracted = await extractOruxGpx(request);
    } catch (err) {
        return oruxErrorPage(500, 'No se pudo leer el envío (' + (err && err.name ? err.name : 'Error') + ': ' + (err && err.message ? err.message : err) + ').');
    }
    const { gpxText, fileName } = extracted;
    if (!gpxText || !gpxText.includes('<gpx')) {
        return oruxErrorPage(400, 'No se recibió ningún archivo GPX válido en el campo «gpx».');
    }
    try {
        await saveOruxPayload({ gpxText, fileName, receivedAt: Date.now() });
    } catch (err) {
        return oruxErrorPage(500, 'No se pudo guardar el track (' + (err && err.name ? err.name : 'Error') + ': ' + (err && err.message ? err.message : err) + ').');
    }
    return Response.redirect(new URL('./?orux=1', self.registration.scope).href, 303);
}

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'POST') return;

    const url = new URL(req.url);
    const scopePath = new URL(self.registration.scope).pathname.replace(/\/+$/, '');
    const targetPath = `${scopePath}/analyze`;

    if (url.pathname === targetPath || url.pathname === `${targetPath}/`) {
        event.respondWith(
            handleOruxAnalyzePost(req).catch((err) =>
                oruxErrorPage(500, 'No se pudo recibir el track: ' + (err && err.name ? err.name + ': ' : '') + (err && err.message ? err.message : err))
            )
        );
    }
});
