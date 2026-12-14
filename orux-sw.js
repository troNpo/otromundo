/* orux-sw.js - Intercepta POST /analyze de OruxMaps en el Service Worker */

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
        tx.oncomplete = () => {
            db.close();
            resolve();
        };
        tx.onerror = () => {
            db.close();
            reject(tx.error);
        };
    });
}

// Fallback para Safari/WebKit cuando request.formData() lanza TypeError en Service Workers
async function extractGpxFallback(request) {
    const contentType = (request.headers.get('content-type') || '').toLowerCase();
    const raw = await request.text();

    // 1) Caso application/x-www-form-urlencoded (ej. textarea)
    if (contentType.includes('application/x-www-form-urlencoded')) {
        const params = new URLSearchParams(raw);
        return {
            gpxText: params.get('gpx') || '',
            fileName: params.get('name') || 'track_orux.gpx'
        };
    }

    // 2) Caso multipart/form-data (archivo o campo gpx en WebKit/OruxMaps)
    let fileName = 'track_orux.gpx';
    const fnMatch = raw.match(/name="gpx"[^]*?filename="([^"]+)"/i);
    if (fnMatch && fnMatch[1]) {
        fileName = fnMatch[1];
    }

    // Extraer el bloque XML/GPX completo directamente del cuerpo multipart
    const gpxMatch = raw.match(/(<\?xml[\s\S]*?<\/gpx>|<gpx[\s\S]*?<\/gpx>)/i);
    if (gpxMatch && gpxMatch[1]) {
        return {
            gpxText: gpxMatch[1].trim(),
            fileName
        };
    }

    // 3) Si el cuerpo entero ya es XML GPX directo
    if (raw.includes('<gpx')) {
        return { gpxText: raw.trim(), fileName };
    }

    return { gpxText: '', fileName };
}

async function handleOruxAnalyzePost(request) {
    let gpxText = '';
    let fileName = 'track_orux.gpx';

    try {
        // Intento estándar (Chrome / Android / Firefox)
        const cloned = request.clone();
        const formData = await cloned.formData();
        const entry = formData.get('gpx');

        if (entry && typeof entry === 'object' && typeof entry.text === 'function') {
            fileName = entry.name || fileName;
            gpxText = await entry.text();
        } else if (typeof entry === 'string') {
            gpxText = entry;
            const customName = formData.get('name');
            if (typeof customName === 'string' && customName.trim()) {
                fileName = customName.trim();
            }
        }
    } catch (_safariTypeError) {
        // Fallback para Safari iOS donde formData() lanza TypeError
        const extracted = await extractGpxFallback(request);
        gpxText = extracted.gpxText;
        fileName = extracted.fileName;
    }

    if (!gpxText || !gpxText.includes('<gpx')) {
        return new Response(
            '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OtroMundo</title></head>' +
            '<body style="font-family:system-ui;padding:24px;background:#111;color:#fff">' +
            '<h2>OtroMundo</h2><p>No se recibió ningún archivo GPX válido en el campo <code>gpx</code>.</p>' +
            '<p><a href="./" style="color:#38bdf8">Abrir OtroMundo</a></p></body></html>',
            { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
    }

    await saveOruxPayload({
        gpxText,
        fileName,
        receivedAt: Date.now()
    });

    const redirectUrl = new URL('./?orux=1', self.registration.scope).href;
    return Response.redirect(redirectUrl, 303);
}

self.addEventListener('fetch', (event) => {
    const req = event.request;
    if (req.method !== 'POST') return;

    const url = new URL(req.url);
    const scopePath = new URL(self.registration.scope).pathname.replace(/\/+$/, '');
    const targetPath = `${scopePath}/analyze`;

    if (url.pathname === targetPath || url.pathname === `${targetPath}/`) {
        event.respondWith(
            handleOruxAnalyzePost(req).catch((err) => {
                return new Response(
                    '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OtroMundo</title></head>' +
                    '<body style="font-family:system-ui;padding:24px;background:#111;color:#fff">' +
                    '<h2>OtroMundo</h2><p>No se pudo recibir el track: ' + String(err && err.message ? err.message : err) + '</p>' +
                    '<p><a href="./" style="color:#38bdf8">Abrir OtroMundo</a></p></body></html>',
                    { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
                );
            })
        );
    }
});