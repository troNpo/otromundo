// ------------------------------------------------------------------
// DEM-ELEVATION.JS - Altitudes desde el modelo de terreno abierto de Mapterhorn (teselas Terrarium de 512 px).
//
// API: window.DemElevation.sample(coords, { timeoutMs }) -> Promise<number[]> con la altitud en metros de cada [lng, lat, ...].
//      window.DemElevation.correct(lines, { timeoutMs }) -> Promise<coords[][]>: las mismas líneas con la altitud sustituida por la del DEM
//      (con presupuesto de ~800 consultas y el resto interpolado). Ambas rechazan si no hay conexión o el servicio falla.
//
// Mismo método que el analizador de OruxMaps y que wmt-client.js: se elige el zoom más alto (máx. 12) con que el conjunto cabe
// en DEM_MAXTILES teselas, y cada punto se interpola bilinealmente dentro de su tesela. Las teselas se guardan en memoria
// (las últimas DEM_CACHE), así que recalcular una ruta ya consultada no vuelve a descargar nada.
//
// Lo usa app-planner.js (calcularRutaBRouter) para dar altitud a los tramos «Punto a punto», que no la traen de ningún motor.
// ------------------------------------------------------------------
(function () {
    'use strict';
    const DEM_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
    const DEM_MAXTILES = 36, DEM_CACHE = 48;
    const cache = new Map();   // "z/x/y" -> Promise<ImageData>

    function tileXY(lon, lat, z) {   // coordenadas de teselas fraccionarias (Web Mercator)
        const n = Math.pow(2, z), s = Math.sin(lat * Math.PI / 180);
        return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
    }
    function loadTile(z, x, y) {
        const key = z + '/' + x + '/' + y;
        if (cache.has(key)) return cache.get(key);
        const p = fetch(DEM_URL.replace('{z}', z).replace('{x}', x).replace('{y}', y))
            .then((r) => { if (!r.ok) throw new Error('DEM HTTP ' + r.status); return r.blob(); })
            .then((blob) => createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }))
            .then((bmp) => {
                const cv = document.createElement('canvas');
                cv.width = bmp.width; cv.height = bmp.height;
                const cx = cv.getContext('2d', { willReadFrequently: true });
                cx.drawImage(bmp, 0, 0);
                return cx.getImageData(0, 0, bmp.width, bmp.height);
            });
        p.catch(() => cache.delete(key));
        cache.set(key, p);
        if (cache.size > DEM_CACHE) cache.delete(cache.keys().next().value);
        return p;
    }
    function px(img, x, y) {   // metros en el píxel (x, y) de la tesela
        x = Math.min(img.width - 1, Math.max(0, x)); y = Math.min(img.height - 1, Math.max(0, y));
        const o = (y * img.width + x) * 4, d = img.data;
        return d[o] * 256 + d[o + 1] + d[o + 2] / 256 - 32768;
    }
    function bilinear(img, fx, fy) {
        const X = fx * img.width - 0.5, Y = fy * img.height - 0.5;
        const x0 = Math.floor(X), y0 = Math.floor(Y), tx = X - x0, ty = Y - y0;
        return (px(img, x0, y0) * (1 - tx) + px(img, x0 + 1, y0) * tx) * (1 - ty) + (px(img, x0, y0 + 1) * (1 - tx) + px(img, x0 + 1, y0 + 1) * tx) * ty;
    }

    async function run(coords) {
        if (!Array.isArray(coords) || !coords.length) return [];
        let z = 12;
        const count = (zz) => { const s = new Set(); coords.forEach((c) => { const t = tileXY(c[0], c[1], zz); s.add(Math.floor(t[0]) + '/' + Math.floor(t[1])); }); return s.size; };
        while (z > 6 && count(z) > DEM_MAXTILES) z--;   // rutas muy largas: menos detalle y menos teselas
        const need = new Map();
        coords.forEach((c) => { const t = tileXY(c[0], c[1], z), x = Math.floor(t[0]), y = Math.floor(t[1]); need.set(x + '/' + y, [x, y]); });
        const list = Array.from(need.values()), imgs = new Map();
        let next = 0;
        const worker = async () => { while (next < list.length) { const t = list[next++]; imgs.set(t[0] + '/' + t[1], await loadTile(z, t[0], t[1])); } };
        await Promise.all([worker(), worker(), worker(), worker()]);
        return coords.map((c) => {
            const t = tileXY(c[0], c[1], z), x = Math.floor(t[0]), y = Math.floor(t[1]);
            return bilinear(imgs.get(x + '/' + y), t[0] - x, t[1] - y);
        });
    }

    // Corrección de varias líneas a la vez: sustituye la altitud (3.er valor) de cada punto por la del DEM.
    // Se consultan como mucho ELEV_BUDGET puntos repartidos entre las líneas (siempre los extremos de cada una) y el resto se
    // interpola a lo largo de la distancia, como en wmt-client.js: una ruta de 100 km no dispara cientos de peticiones.
    const ELEV_BUDGET = 800;
    function hav(a, b) {
        const R = 6371000, r = Math.PI / 180, dLat = (b[1] - a[1]) * r, dLon = (b[0] - a[0]) * r;
        const x = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(x));
    }
    async function correct(lines, opts) {
        const plans = []; let total = 0;
        lines.forEach((line) => {
            const cum = [0];
            for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + hav(line[i - 1], line[i]));
            plans.push({ line, cum, len: cum[cum.length - 1] });
            total += cum[cum.length - 1];
        });
        const samples = [];
        plans.forEach((pl) => {
            const n = Math.max(2, Math.round(ELEV_BUDGET * (total ? pl.len / total : 1)));
            const step = pl.len / (n - 1) || 1, idxs = [0];
            let last = 0;
            for (let i = 1; i < pl.line.length - 1; i++) if (pl.cum[i] >= last + step) { idxs.push(i); last = pl.cum[i]; }
            if (pl.line.length > 1) idxs.push(pl.line.length - 1);
            pl.idxs = idxs;
            idxs.forEach((ix) => samples.push(pl.line[ix]));
        });
        const ele = await window.DemElevation.sample(samples, opts);
        let k = 0;
        return plans.map((pl) => {
            const vals = pl.idxs.map(() => ele[k++]);
            if (vals.some((v) => !Number.isFinite(v))) throw new Error('DEM: altitud no válida');
            const out = new Array(pl.line.length);
            let seg = 0;
            for (let i = 0; i < pl.line.length; i++) {
                while (seg < pl.idxs.length - 2 && pl.cum[i] > pl.cum[pl.idxs[seg + 1]]) seg++;
                const i0 = pl.idxs[seg], i1 = pl.idxs[Math.min(seg + 1, pl.idxs.length - 1)];
                const span = pl.cum[i1] - pl.cum[i0];
                const t = span > 0 ? Math.min(1, Math.max(0, (pl.cum[i] - pl.cum[i0]) / span)) : 0;
                const v = vals[seg] + (vals[Math.min(seg + 1, vals.length - 1)] - vals[seg]) * t;
                out[i] = [pl.line[i][0], pl.line[i][1], Math.round(v * 10) / 10];
            }
            return out;
        });
    }

    window.DemElevation = {
        correct,
        sample(coords, opts) {
            const ms = (opts && opts.timeoutMs) || 8000;
            return Promise.race([run(coords), new Promise((_, rej) => setTimeout(() => rej(new Error('DEM: tiempo agotado')), ms))]);
        }
    };
})();
