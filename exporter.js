// ==========================================
// EXPORTER.JS - Gestor Avanzado de Exportación (KMZ/KML jerárquico, GPX mixto y Web Share)
// ==========================================
// La tarjeta "Descargar Ruta" del panel de opciones (acordeón) tiene dos botones, Descargar y Compartir, que abren un
// MODAL (#export-config-modal) donde se elige formato, nombre del archivo, título, nombres de carpetas (KML/KMZ) y de
// rutas, y si se incluyen las indicaciones de giro y los POIs. El botón final del modal depende de cuál se pulsó.
// Todo se recuerda en localStorage; "Restablecer" vuelve a los valores por defecto.
// Si el planificador tiene una ruta calculada, el modal ofrece además el interruptor "Informe PDF": junto al archivo se
// genera el PDF de análisis de route-stats-manager.js (mapa, perfil y estadísticas). Para fotografiar el mapa se abre la
// vista de análisis unos segundos y se vuelve a cerrar; después un cuadro "Archivos listos" permite Descargar ambos o
// Compartir (el toque nuevo es necesario: iOS no deja compartir tras una espera larga).
// Nombre de ruta: si el usuario escribió uno en la pestaña Acciones (planner.routeName), es el nombre de archivo por
// defecto del modal (y, al estar "Título del documento"/"Ruta principal" en automático, también el <name> de GPX/KML/KMZ).
// Subidas destacadas: con el interruptor "Subidas destacadas" se añaden como waypoints (tipo "Subida", carpeta propia en
// KML/KMZ) los de planner.statsManager.getClimbWaypoints() (route-stats-manager.js), igual que el analizador de Orux.
// Colores, grosores y borrado de puntos NO se tocan aquí (se gestionan en otros paneles de la app).
// Los POIs (y cualquier otro módulo con waypoints) se registran con RouteExporter.registerWaypointProvider(fn, opts):
// fn() devuelve [{ name, description, lat, lon, type, icon }] y el exportador los escribe en GPX/KML/KMZ (carpeta
// RouteExporter.name("folderPois")). La descripción se guarda como texto plano y aquí se convierte a HTML para OruxMaps.
// ==========================================

const RouteExporter = {
    // ==== 1. INTERFAZ Y COMPARTIR ====
    init() {
        this.setupEvents();
    },

    isMobileOrTablet() {
        const ua = (navigator.userAgent || navigator.vendor || window.opera || "").toLowerCase();
        const platform = (navigator.userAgentData?.platform || navigator.platform || "").toLowerCase();

        const isAndroid = /android/.test(ua) || /android/.test(platform) || (/linux/.test(platform) && navigator.maxTouchPoints > 0);
        const isIOS = /iphone|ipad|ipod/.test(ua) || /iphone|ipad|ipod/.test(platform) || (platform === 'macintel' && navigator.maxTouchPoints > 1);
        const isCoarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

        return isAndroid || isIOS || isCoarsePointer;
    },

    canShareFiles(fileObj) {
        return typeof navigator.share === "function" &&
            typeof navigator.canShare === "function" &&
            navigator.canShare({ files: [fileObj] });
    },

    cdata(value) {
        return `<![CDATA[${String(value ?? "").replace(/]]>/g, "]]]]><![CDATA[>")}]]>`;
    },

    // ------------------------------------------------------------------
    // Proveedores de waypoints (POIs). Sustituyen a la edición del GPX/KML por cadenas desde otros módulos.
    //   registerWaypointProvider(fn, { id, iconUrl(path, isKmz) })  -> devuelve una función para darse de baja.
    //   fn() => [{ name, description, lat, lon, type, icon, ele? }]  (description en texto plano; icon = ruta del SVG; ele = cota en m, opcional: va en <ele> del GPX y en la 3ª coordenada del KML)
    // Solo se exportan si el interruptor "POIs" del modal está activo (includePois()).
    // ------------------------------------------------------------------
    _wpProviders: [],
    registerWaypointProvider(fn, opts = {}) {
        if (typeof fn !== "function") return () => {};
        const entry = { fn, id: opts.id || "", iconUrl: typeof opts.iconUrl === "function" ? opts.iconUrl : null };
        this._wpProviders = this._wpProviders.filter(e => !(entry.id && e.id === entry.id)).concat(entry);
        return () => { this._wpProviders = this._wpProviders.filter(e => e !== entry); };
    },

    // Subidas destacadas (las mismas que el analizador de Orux) como waypoints: las calcula route-stats-manager.js
    // sobre la ruta activa, sin abrir el análisis. Se exportan si el interruptor "Subidas destacadas" está activo.
    getClimbWaypoints(planner) {
        const pl = planner || window.RoutePlanner || (typeof RoutePlanner !== "undefined" ? RoutePlanner : null);
        const sm = pl && pl.statsManager;
        if (!sm || typeof sm.getClimbWaypoints !== "function") return [];
        if (pl.routeStale) return [];   // ruta desfasada: las subidas no corresponden a los puntos actuales
        try { return sm.getClimbWaypoints() || []; } catch (e) { return []; }
    },

    collectWaypoints() {
        const out = [];
        if (this.includeClimbs()) out.push(...this.getClimbWaypoints());
        if (!this.includePois()) return out;
        this._wpProviders.forEach(entry => {
            try {
                (entry.fn() || []).forEach(w => {
                    if (w && isFinite(Number(w.lat)) && isFinite(Number(w.lon))) out.push({ ...w, _iconUrl: entry.iconUrl });
                });
            } catch (e) {
                console.warn("RouteExporter: un proveedor de waypoints falló:", e);
            }
        });
        return out;
    },

    // Texto plano -> HTML mínimo para OruxMaps (dentro de CDATA): escapa & < >, enlaza http(s) y convierte saltos en <br/>.
    // La URL termina antes de un &lt; / &gt; escapado (p. ej. <https://x.es>) y se excluye la puntuación final.
    descriptionToHtml(rawText) {
        const esc = String(rawText ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        return esc
            .replace(/https?:\/\/(?:(?!&lt;|&gt;)[^\s<"])+/g, (m) => {
                const trail = (/[.,;:!?)\]]+$/.exec(m) || [""])[0];
                const url = trail ? m.slice(0, m.length - trail.length) : m;
                return `<a href="${url}">${url}</a>${trail}`;
            })
            .replace(/\r?\n/g, "<br/>");
    },

    // GPX 1.1 exige el orden metadata > wpt* > rte* > trk*: los waypoints van ANTES de la primera <rte> o <trk>.
    appendWaypointsToGpx(gpx, wps) {
        if (!wps.length) return gpx;
        const xml = wps.map(w => {
            const desc = w.description ? `\n    <desc>${this.cdata(this.descriptionToHtml(w.description))}</desc>` : "";
            const type = w.type ? `\n    <type>${this.cdata(w.type)}</type>` : "";
            const ele = Number.isFinite(w.ele) ? `\n    <ele>${w.ele}</ele>` : "";
            return `  <wpt lat="${w.lat}" lon="${w.lon}">${ele}\n    <name>${this.cdata(w.name)}</name>${desc}${type}\n  </wpt>`;
        }).join("\n");
        const idx = [gpx.indexOf("  <rte>"), gpx.indexOf("  <trk>")].filter(i => i !== -1).sort((a, b) => a - b)[0];
        const at = idx !== undefined ? idx : gpx.lastIndexOf("</gpx>");
        return gpx.slice(0, at) + xml + "\n" + gpx.slice(at);
    },

    // Estilos de icono + carpeta de POIs para KML/KMZ (en KMZ los iconos van en files/<ruta>).
    kmlWaypointsBlock(wps, isKmz) {
        if (!wps.length) return "";
        const iconOf = (w) => w.icon || "";
        const styleIds = {};
        let styles = "";
        [...new Set(wps.map(iconOf).filter(Boolean))].forEach((path, idx) => {
            const id = `poi_icon_style_${idx}`;
            styleIds[path] = id;
            const w = wps.find(x => iconOf(x) === path);
            const href = isKmz ? `files/${path}` : (w._iconUrl ? w._iconUrl(path, false) : path);
            styles += `  <Style id="${id}">\n    <IconStyle>\n      <scale>1.1</scale>\n      <Icon>\n        <href>${href}</href>\n      </Icon>\n      <hotSpot x="0.5" y="0" xunits="fraction" yunits="fraction"/>\n    </IconStyle>\n  </Style>\n`;
        });
        const folderOf = (list, key) => {
        if (!list.length) return "";
        let folder = `  <Folder>\n    <name>${this.cdata(this.name(key))}</name>\n`;
        list.forEach(w => {
            folder += `    <Placemark>\n      <name>${this.cdata(w.name)}</name>\n`;
            if (styleIds[iconOf(w)]) folder += `      <styleUrl>#${styleIds[iconOf(w)]}</styleUrl>\n`;
            if (w.description) folder += `      <description>${this.cdata(this.descriptionToHtml(w.description))}</description>\n`;
            if (w.type) folder += `      <ExtendedData><Data name="type"><value>${this.cdata(w.type)}</value></Data></ExtendedData>\n`;
            folder += `      <Point>\n        <coordinates>${w.lon},${w.lat},${Number.isFinite(w.ele) ? w.ele : 0}</coordinates>\n      </Point>\n    </Placemark>\n`;
        });
        folder += `  </Folder>\n`;
        return folder;
        };
        const climbs = wps.filter(w => w.group === "climbs");
        const others = wps.filter(w => w.group !== "climbs");
        return styles + folderOf(climbs, "folderClimbs") + folderOf(others, "folderPois");
    },

    sanitizeFilename(rawName, format) {
        const ext = `.${format.toLowerCase()}`;
        let base = String(rawName ?? "").trim().replace(/[\/\\:*?"<>|]/g, "_");
        base = base.replace(/\.(kml|kmz|gpx)$/i, "").trim();
        return `${base || "otromundo_ruta"}${ext}`;
    },

    // ==== 1b. NOMBRES PERSONALIZADOS (se recuerdan entre sesiones) ====
    CONFIG_KEY: "otromundo_export_config_v1",
    // Valores por defecto. Vacío en docTitle/trackName = automático (nombre del archivo / nombre del tramo).
    DEFAULT_NAMES: {
        docTitle: "",
        trackName: "",
        altName: "Alternativa",
        folderTrack: "Traza de Ruta (Mixta)",
        folderWaypoints: "Waypoints de Ruta",
        folderAvoid: "Zonas a evitar",
        folderTurns: "Indicadores de Dirección",
        folderAlts: "Rutas Alternativas",
        folderPois: "Puntos de Interés (POIs)",
        folderClimbs: "Subidas destacadas"
    },
    _names: null,
    _override: null,   // { format, filename, turnSel, pdf } elegidos en el modal; getExportParams los consume una vez
    _turnSel: null,    // { main: bool, alts: Set<índice> } rutas que llevan giros en esta exportación (null = todas)

    // Opciones (formato y qué contenido se incluye): también se recuerdan
    OPTS_KEY: "otromundo_export_opts_v1",
    DEFAULT_OPTS: { format: "kml", includeTurns: true, includePois: true, includeClimbs: true, includeAvoid: true, includePdf: false },
    _opts: null,

    getOpts() {
        if (this._opts) return this._opts;
        const o = { ...this.DEFAULT_OPTS };
        try {
            const raw = window.localStorage && localStorage.getItem(this.OPTS_KEY);
            const saved = raw ? JSON.parse(raw) : null;
            if (saved && typeof saved === "object") {
                if (["kml", "kmz", "gpx"].includes(saved.format)) o.format = saved.format;
                if (typeof saved.includeTurns === "boolean") o.includeTurns = saved.includeTurns;
                if (typeof saved.includePois === "boolean") o.includePois = saved.includePois;
                if (typeof saved.includeClimbs === "boolean") o.includeClimbs = saved.includeClimbs;
                if (typeof saved.includeAvoid === "boolean") o.includeAvoid = saved.includeAvoid;
                if (typeof saved.includePdf === "boolean") o.includePdf = saved.includePdf;
            }
        } catch (e) {}
        this._opts = o;
        return o;
    },

    setOpts(partial) {
        const o = { ...this.getOpts() };
        if (["kml", "kmz", "gpx"].includes(partial.format)) o.format = partial.format;
        if (typeof partial.includeTurns === "boolean") o.includeTurns = partial.includeTurns;
        if (typeof partial.includePois === "boolean") o.includePois = partial.includePois;
        if (typeof partial.includeClimbs === "boolean") o.includeClimbs = partial.includeClimbs;
        if (typeof partial.includeAvoid === "boolean") o.includeAvoid = partial.includeAvoid;
        if (typeof partial.includePdf === "boolean") o.includePdf = partial.includePdf;
        this._opts = o;
        try { window.localStorage && localStorage.setItem(this.OPTS_KEY, JSON.stringify(o)); } catch (e) {}
    },

    // ¿Se exportan los POIs guardados? (lo consulta también poi-manager.js en su hook)
    includePois() {
        return this.getOpts().includePois;
    },

    // ¿Se exportan las zonas a evitar (avoid-zones.js) como polígonos de referencia? Solo KML/KMZ.
    includeAvoid() {
        return this.getOpts().includeAvoid !== false;
    },
    countAvoidZones() {
        const AZ = window.AvoidZones;
        try { return AZ && typeof AZ.getRings === "function" ? AZ.getRings().length : 0; } catch (e) { return 0; }
    },

    // ¿Se exportan las subidas destacadas como waypoints?
    includeClimbs() {
        return this.getOpts().includeClimbs;
    },

    // Nombre base del archivo por defecto: el nombre de la ruta (pestaña Acciones) si lo hay; si no, el de siempre.
    defaultFileBase(planner) {
        const n = this.cleanName(planner && planner.routeName);
        return n || "otromundo_ruta";
    },

    // Texto seguro para nombres: sin < >, sin caracteres de control, espacios normalizados y longitud limitada
    cleanName(value, max = 80) {
        return String(value ?? "")
            .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
            .replace(/[<>]/g, "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, max);
    },

    loadNames() {
        const names = { ...this.DEFAULT_NAMES };
        try {
            const raw = window.localStorage && localStorage.getItem(this.CONFIG_KEY);
            const saved = raw ? JSON.parse(raw) : null;
            if (saved && typeof saved === "object") {
                Object.keys(names).forEach((k) => {
                    if (typeof saved[k] === "string") names[k] = this.cleanName(saved[k]);
                });
            }
        } catch (e) { /* sin almacenamiento: se usan los valores por defecto */ }
        this._names = names;
        return names;
    },

    getNames() {
        return this._names || this.loadNames();
    },

    setNames(partial) {
        const names = { ...this.getNames() };
        Object.keys(this.DEFAULT_NAMES).forEach((k) => {
            if (typeof partial[k] === "string") names[k] = this.cleanName(partial[k]);
        });
        this._names = names;
        try { window.localStorage && localStorage.setItem(this.CONFIG_KEY, JSON.stringify(names)); } catch (e) {}
    },

    resetNames() {
        this._names = { ...this.DEFAULT_NAMES };
        try { window.localStorage && localStorage.removeItem(this.CONFIG_KEY); } catch (e) {}
    },

    // Nombre configurado o, si está vacío, el de por defecto
    name(key) {
        return this.getNames()[key] || this.DEFAULT_NAMES[key] || "";
    },

    // Nombre de una ruta alternativa: si el usuario cambió el prefijo se usa siempre; si no, el nombre propio de la ruta
    altRouteName(route, idx) {
        const custom = this.name("altName");
        const distKm = route.distance ? ` (${(route.distance / 1000).toFixed(1).replace('.', ',')} km)` : '';
        const isCustom = custom !== this.DEFAULT_NAMES.altName;
        if (!isCustom && route.name) return route.name;
        return `${custom} ${idx + 1}${distKm}`;
    },

    showExportNotice(message, isError = false, warn = false) {
        document.getElementById("exporter-floating-toast")?.remove();

        const toast = document.createElement("div");
        toast.id = "exporter-floating-toast";
        toast.style.cssText = `
            position: fixed;
            top: 24px;
            left: 50%;
            transform: translateX(-50%);
            background: rgba(18, 18, 20, 0.96);
            color: ${isError ? '#ff5252' : '#00e5ff'};
            border: 1.5px solid ${isError ? '#ff5252' : '#00e5ff'};
            border-radius: 12px;
            padding: 10px 18px;
            font-family: sans-serif;
            font-size: 0.85rem;
            font-weight: bold;
            z-index: 60000;
            box-shadow: 0 8px 24px rgba(0,0,0,0.75);
            text-align: center;
            max-width: 88vw;
            pointer-events: none;
        `;
        toast.innerText = message;
        if (warn) {
            const icon = document.createElement("span");
            const mask = "url('ui-icons/fi-rr-danger-sign.svg') center / contain no-repeat";
            icon.style.cssText = `display:inline-block;width:1.1em;height:1.1em;margin-right:6px;vertical-align:-0.2em;background-color:currentColor;-webkit-mask:${mask};mask:${mask};`;
            toast.prepend(icon);
        }
        document.body.appendChild(toast);

        setTimeout(() => {
            toast.remove();
        }, 3200);
    },

    // La tarjeta "Descargar Ruta" (acordeón) tiene dos botones que abren el mismo modal:
    //   #opt-btn-download-file -> el modal termina en "Descargar"
    //   #opt-btn-open-orux     -> el modal termina en "Compartir" (hoja nativa; si no existe, descarga)
    setupEvents() {
        [["opt-btn-download-file", false], ["opt-btn-open-orux", true]].forEach(([id, share]) => {
            const btn = document.getElementById(id);
            if (!btn) return;
            btn.addEventListener("click", (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.openExportModal(share);
            });
        });
    },

    getExportParams() {
        const planner = window.RoutePlanner || (typeof RoutePlanner !== 'undefined' ? RoutePlanner : null);
        const poiMgr = window.PoiManager || (typeof PoiManager !== 'undefined' ? PoiManager : null);

        const hasRouteOrPoints = planner && ((planner.points && planner.points.length > 0) || planner.currentRouteData);
        const hasPois = poiMgr && Array.isArray(poiMgr.pois) && poiMgr.pois.length > 0;

        if (!hasRouteOrPoints && !hasPois) {
            this.showExportNotice("No hay ruta, puntos ni POIs para exportar", true, true);
            return null;
        }

        // Formato y nombre: los elegidos en el modal (se usan una sola vez); si se llama sin modal, los últimos usados
        const chosen = this._override || { format: this.getOpts().format, filename: this.defaultFileBase(planner) };
        this._override = null;
        const turnSel = chosen.turnSel || null;
        const format = chosen.format;
        const filename = this.sanitizeFilename(chosen.filename, format);
        const pdf = Boolean(chosen.pdf);

        return { planner: planner || {}, format, filename, turnSel, pdf };
    },

    // Carga JSZip priorizando copia local (para offline) con respaldo CDN
    async ensureJSZip() {
        if (window.JSZip) return window.JSZip;
        const loadScript = (src) => new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = src;
            script.onload = () => resolve(window.JSZip);
            script.onerror = () => reject(new Error(`No se pudo cargar ${src}`));
            document.head.appendChild(script);
        });

        try {
            return await loadScript("lib/jszip.min.js");
        } catch {
            return await loadScript("https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js");
        }
    },

    async executeExport(openInOrux = false) {
        const params = this.getExportParams();
        if (!params) return;

        const { planner, format, filename, turnSel, pdf } = params;
        this._turnSel = turnSel;
        let payload;
        let mimeType;

        try {
            if (format === 'kmz') {
                this.showExportNotice("Preparando archivo...");
                payload = await this.buildKmzBlob(filename, planner);
                mimeType = 'application/vnd.google-earth.kmz';
            } else if (format === 'kml') {
                payload = this.buildKmlHierarchical(filename, planner, false);
                mimeType = 'application/vnd.google-earth.kml+xml';
            } else {
                payload = this.buildGpx(filename, planner);
                mimeType = 'application/gpx+xml';
            }
        } catch (err) {
            console.error("Error generando archivo:", err);
            this._turnSel = null;
            this.showExportNotice("Error al generar el archivo", true, true);
            return;
        }
        this._turnSel = null;

        // Con informe PDF: se genera y se ofrecen los dos archivos juntos (si el PDF falla, sigue el flujo normal)
        if (pdf) {
            const done = await this.exportWithPdf({ planner, payload, mimeType, filename, share: openInOrux });
            if (done) return;
        }

        if (!openInOrux) {
            this.triggerBlobDownload(payload, filename, mimeType);
            document.getElementById("side-panel-planner-options")?.classList.remove("active");
            // Si se pidió el PDF y falló, el aviso lo dice (si no, este mensaje taparía el error)
            const failNote = pdf ? this._pdfFailNote : "";
            this.showExportNotice(`Archivo ${filename} descargado` + (failNote ? ` · ${failNote}` : ""), Boolean(failNote));
            return;
        }

        await this.shareTrackFile(payload, filename, mimeType);
    },

    // ==== 1d. INFORME PDF JUNTO AL ARCHIVO ====
    // ¿Se puede generar el informe? Hace falta una ruta calculada y el gestor de análisis (route-stats-manager.js).
    canExportPdf(planner) {
        const rs = planner && planner.statsManager;
        const cd = planner && planner.currentRouteData;
        return Boolean(rs && typeof rs.buildPdfBlob === "function" && cd && Array.isArray(cd.coordinates) && cd.coordinates.length >= 2);
    },

    // Aviso que no desaparece solo (la generación del PDF tarda unos segundos). Devuelve una función que lo quita.
    showExportBusy(message) {
        document.getElementById("exporter-busy-toast")?.remove();
        const toast = document.createElement("div");
        toast.id = "exporter-busy-toast";
        toast.style.cssText = "position:fixed; top:24px; left:50%; transform:translateX(-50%); background:rgba(18,18,20,0.96); color:#00e5ff; border:1.5px solid #00e5ff; border-radius:12px; padding:10px 18px; font-family:sans-serif; font-size:0.85rem; font-weight:bold; z-index:60000; box-shadow:0 8px 24px rgba(0,0,0,0.75); text-align:center; max-width:88vw; pointer-events:none;";
        toast.innerText = message;
        document.body.appendChild(toast);
        return () => toast.remove();
    },

    // Genera el PDF y abre el cuadro "Archivos listos". Devuelve true si se encargó de la entrega y false si el PDF no
    // se pudo crear (entonces executeExport entrega solo el archivo de ruta, como siempre).
    async exportWithPdf({ planner, payload, mimeType, filename, share }) {
        this._pdfFailNote = "";
        if (!this.canExportPdf(planner)) {
            this._pdfFailNote = "sin PDF: calcula la ruta primero";
            if (share) this.showExportNotice("No se pudo crear el PDF: calcula la ruta primero. Se entrega solo el archivo", true, true);
            return false;
        }
        document.getElementById("side-panel-planner-options")?.classList.remove("active");
        const stopBusy = this.showExportBusy("Generando informe PDF...");
        let pdf;
        try {
            pdf = await planner.statsManager.buildPdfBlob();
        } catch (err) {
            console.error("Error generando el PDF:", err);
            stopBusy();
            this._pdfFailNote = `sin PDF: ${(err && err.message) || err}`;
            if (share) this.showExportNotice(`No se pudo crear el PDF (${(err && err.message) || err}). Se entrega solo el archivo`, true, true);
            return false;
        }
        stopBusy();
        const pdfName = filename.replace(/\.[^.]+$/, "") + ".pdf";
        this.showFilesReadyModal({
            share,
            files: [
                { blob: payload instanceof Blob ? payload : new Blob([payload], { type: mimeType }), name: filename, type: mimeType },
                { blob: pdf.blob, name: pdfName, type: "application/pdf" }
            ],
            note: pdf.hasMapImage === false ? "El PDF lleva un croquis de la ruta porque no se pudo fotografiar el mapa." : ""
        });
        return true;
    },

    // Cuadro con los archivos ya preparados. La entrega ocurre en un toque nuevo del usuario (iOS lo exige para
    // abrir la hoja de compartir). Si el dispositivo no puede compartir los dos a la vez, solo queda Descargar ambos.
    showFilesReadyModal({ files, share = false, note = "" }) {
        document.getElementById("export-ready-modal")?.remove();
        const fileObjs = files.map(f => { try { return new File([f.blob], f.name, { type: f.type }); } catch (e) { return null; } });
        const canShare = share && fileObjs.every(Boolean) && typeof navigator.share === "function" &&
            typeof navigator.canShare === "function" && navigator.canShare({ files: fileObjs });
        const kb = (b) => b.size >= 1048576 ? (b.size / 1048576).toFixed(1).replace(".", ",") + " MB" : Math.max(1, Math.round(b.size / 1024)) + " KB";

        const h = (tag, css, text) => { const el = document.createElement(tag); if (css) el.style.cssText = css; if (text != null) el.textContent = text; return el; };
        const overlay = h("div", "position:fixed; inset:0; z-index:59000; background:rgba(0,0,0,0.65); display:flex; align-items:center; justify-content:center; padding:10px; box-sizing:border-box;");
        overlay.id = "export-ready-modal";
        const box = h("div", "background:#121214; color:#eee; border:1.5px solid rgba(0,229,255,0.5); border-radius:16px; width:min(420px, 94vw); display:flex; flex-direction:column; gap:10px; padding:16px; box-sizing:border-box; box-shadow:0 18px 50px rgba(0,0,0,0.8); font-family:sans-serif;");
        box.appendChild(h("div", "font-weight:bold; font-size:1rem; color:#fff;", "Archivos listos"));
        files.forEach(f => box.appendChild(h("div", "font-size:0.82rem; color:#8fe; background:rgba(0,229,255,0.07); border:1px solid rgba(0,229,255,0.25); border-radius:8px; padding:7px 10px; word-break:break-all;", `${f.name}  ·  ${kb(f.blob)}`)));
        const msg = h("div", "font-size:0.74rem; color:#9aa; min-height:1em;", note);
        box.appendChild(msg);

        const btnCss = (primary) => primary
            ? "flex:1; background:#00e5ff; color:#121214; border:none; border-radius:10px; padding:11px; font-weight:bold; font-size:0.88rem; cursor:pointer;"
            : "flex:1; background:transparent; color:#ddd; border:1px solid rgba(255,255,255,0.22); border-radius:10px; padding:10px; font-size:0.82rem; cursor:pointer;";
        const row = h("div", "display:flex; gap:8px;");
        const close = () => overlay.remove();
        const downloadAll = () => {
            files.forEach((f, i) => setTimeout(() => this.triggerBlobDownload(f.blob, f.name, f.type), i * 450));
            this.showExportNotice(`Descargando ${files.map(f => f.name).join(" y ")}`);
            document.getElementById("side-panel-planner-options")?.classList.remove("active");
            setTimeout(close, 300);
        };
        if (canShare) {
            const shareBtn = h("button", btnCss(true), "Compartir");
            shareBtn.type = "button";
            shareBtn.addEventListener("click", async () => {
                try {
                    await navigator.share({ files: fileObjs, title: files[0].name });
                    close();
                } catch (err) {
                    if (err && err.name === "AbortError") return;
                    console.warn("No se pudo compartir los archivos:", err);
                    msg.textContent = "No se pudo abrir la hoja de compartir: usa Descargar ambos.";
                }
            });
            row.appendChild(shareBtn);
        } else if (share) {
            msg.textContent = (note ? note + " " : "") + "Este dispositivo no puede compartir los dos archivos a la vez: se descargan.";
        }
        const dlBtn = h("button", btnCss(!canShare), "Descargar ambos");
        dlBtn.type = "button";
        dlBtn.addEventListener("click", downloadAll);
        row.appendChild(dlBtn);
        const closeBtn = h("button", btnCss(false), "Cerrar");
        closeBtn.type = "button";
        closeBtn.addEventListener("click", close);
        row.appendChild(closeBtn);
        box.appendChild(row);
        overlay.appendChild(box);
        overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
        document.body.appendChild(overlay);
    },

    async shareTrackFile(contentOrBlob, filename, mimeType) {
        try {
            const fileObj = new File([contentOrBlob], filename, { type: mimeType });
            if (this.canShareFiles(fileObj)) {
                document.getElementById("side-panel-planner-options")?.classList.remove("active");
                await navigator.share({
                    files: [fileObj],
                    title: filename
                });
                return;
            }
        } catch (err) {
            if (err && err.name === "AbortError") {
                return;
            }
            console.warn("No se pudo abrir la hoja de compartir nativa:", err);
        }

        this.showExportNotice(`Descargando ${filename}...`);
        document.getElementById("side-panel-planner-options")?.classList.remove("active");
        this.triggerBlobDownload(contentOrBlob, filename, mimeType);
    },

    // ==== 1c. MODAL DE EXPORTACIÓN (único punto de entrada: la tarjeta "Descargar Ruta" lo abre directamente) ====
    // Recuento de lo que contendrá el archivo (para el resumen del modal)
    summarizeExport(planner) {
        const poiMgr = window.PoiManager || (typeof PoiManager !== "undefined" ? PoiManager : null);
        const hasSegments = this.usableSegments(planner);
        let turns = 0;
        const routes = []; // rutas que tienen giros: { key, label, count }
        const originalTrack = this.isOriginalTrack(planner);
        try {
            if (originalTrack) throw new Error("track original: sin giros");
            const mainCount = this.extractRouteTurnHints(planner).length;
            if (mainCount > 0) routes.push({ key: "main", label: this.name("trackName") || "Ruta principal", count: mainCount });
            this.getAltRoutes(planner).forEach(({ route, idx }) => {
                const count = this.extractAltTurnHints(route).length;
                if (count > 0) routes.push({ key: idx, label: this.altRouteName(route, idx), count });
            });
            turns = routes.reduce((a, r) => a + r.count, 0);
        } catch (e) {}
        const wpAll = Array.isArray(planner.points) ? planner.points.length : 0;
        return {
            track: hasSegments || this.getFallbackTrackCoords(planner).length >= 2,
            pointsAll: wpAll,
            turns,
            routes,
            originalTrack,
            alts: this.getAltRoutes(planner).length,
            pois: poiMgr && Array.isArray(poiMgr.pois) ? poiMgr.pois.length : 0,
            avoid: this.countAvoidZones(),
            climbs: this.getClimbWaypoints(planner).length
        };
    },

    // Punto de entrada de los botones Descargar / Compartir. Si hay un cálculo en curso o la ruta está desfasada
    // (los últimos cambios no se calcularon: BRouter no respondió) pasa antes por un aviso; si no, abre el modal directo.
    openExportModal(share = false) {
        const planner = window.RoutePlanner || (typeof RoutePlanner !== "undefined" ? RoutePlanner : null);
        if (planner && ((planner._pendingCalcs || 0) > 0 || planner.routeStale)) {
            this.gateStaleRoute(planner, share);
            return;
        }
        this.buildExportModal(share);
    },

    async gateStaleRoute(planner, share) {
        if ((planner._pendingCalcs || 0) > 0 && typeof planner.waitForCalc === "function") {
            this.showExportNotice("Esperando a que termine el cálculo de la ruta...");
            await planner.waitForCalc();
        }
        let retried = false;
        while (planner.routeStale) {
            const choice = await this.showStaleRouteModal(retried);
            if (choice === "cancel") return;
            if (choice === "anyway") break;
            // 'refresh': recalcula con los puntos actuales y vuelve a comprobar
            this.showExportNotice("Actualizando ruta...");
            retried = true;
            try { await planner.calcularRutaBRouter(); } catch (e) { console.warn("Recalcular desde exportar:", e); }
            if (typeof planner.waitForCalc === "function") await planner.waitForCalc();
        }
        this.buildExportModal(share);
    },

    // Modal de aviso. Devuelve una promesa con 'refresh' | 'anyway' | 'cancel'.
    showStaleRouteModal(retried = false) {
        return new Promise((resolve) => {
            document.getElementById("export-stale-modal")?.remove();
            const done = (v) => { overlay.remove(); document.removeEventListener("keydown", onKey, true); resolve(v); };
            const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); done("cancel"); } };
            const mk = (label, v, css) => { const b = document.createElement("button"); b.type = "button"; b.textContent = label; b.style.cssText = css; b.addEventListener("click", () => done(v)); return b; };
            const box = document.createElement("div");
            box.style.cssText = "background:#121214; color:#eee; border:1.5px solid rgba(255,193,7,0.55); border-radius:16px; width:min(420px, 94vw); box-shadow:0 18px 50px rgba(0,0,0,0.8); font-family:sans-serif; padding:16px;";
            const title = document.createElement("div");
            title.style.cssText = "font-weight:bold; font-size:1rem; color:#ffd479; margin-bottom:8px;";
            title.textContent = "La ruta no está actualizada";
            const msg = document.createElement("div");
            msg.style.cssText = "font-size:0.84rem; line-height:1.5; color:#ddd;";
            msg.textContent = (retried ? "BRouter sigue sin responder. " : "Tus últimos cambios no se han podido calcular (BRouter no respondió). ")
                + "Si exportas ahora, el archivo llevará la última ruta calculada, que puede no coincidir con tus puntos, y sin rutas alternativas.";
            const row1 = document.createElement("div");
            row1.style.cssText = "display:flex; flex-direction:column; gap:8px; margin-top:14px;";
            row1.append(
                mk("Actualizar ahora", "refresh", "background:#00e5ff; color:#121214; border:none; border-radius:10px; padding:11px; font-weight:bold; font-size:0.88rem; cursor:pointer;"),
                mk("Exportar de todos modos", "anyway", "background:transparent; color:#ffd479; border:1px solid rgba(255,193,7,0.5); border-radius:10px; padding:10px; font-size:0.82rem; cursor:pointer;"),
                mk("Cancelar", "cancel", "background:transparent; color:#ddd; border:1px solid rgba(255,255,255,0.22); border-radius:10px; padding:10px; font-size:0.82rem; cursor:pointer;"));
            box.append(title, msg, row1);
            const overlay = document.createElement("div");
            overlay.id = "export-stale-modal";
            overlay.style.cssText = "position:fixed; inset:0; z-index:59500; background:rgba(0,0,0,0.65); display:flex; align-items:center; justify-content:center; padding:10px; box-sizing:border-box;";
            overlay.addEventListener("click", (e) => { if (e.target === overlay) done("cancel"); });
            overlay.appendChild(box);
            document.body.appendChild(overlay);
            document.addEventListener("keydown", onKey, true);
        });
    },

    // Construye y abre el modal de exportación. share=false -> botón final "Descargar"; share=true -> "Compartir".
    buildExportModal(share = false) {
        document.getElementById("export-config-modal")?.remove();
        const planner = window.RoutePlanner || (typeof RoutePlanner !== "undefined" ? RoutePlanner : null) || {};
        const sum = this.summarizeExport(planner);
        const names = { ...this.getNames() };
        const opts = { ...this.getOpts() };

        const h = (tag, props = {}, ...children) => {
            const el = document.createElement(tag);
            Object.keys(props).forEach(k => {
                if (k === "style") el.style.cssText = props[k];
                else if (k === "text") el.textContent = props[k];
                else if (k.startsWith("on")) el.addEventListener(k.slice(2), props[k]);
                else el.setAttribute(k, props[k]);
            });
            children.flat().forEach(c => { if (c) el.append(c.nodeType ? c : document.createTextNode(c)); });
            return el;
        };
        const inputCss = "width:100%; box-sizing:border-box; background:#09090b; color:#fff; border:1px solid rgba(255,255,255,0.18); border-radius:8px; padding:8px 10px; font-size:0.85rem;";
        const labelCss = "display:block; font-size:0.72rem; color:#9aa; margin:10px 0 4px;";

        // Campos de texto: key -> { input, row }
        const fields = {};
        const addField = (key, label, placeholder, maxlength = 80) => {
            const input = h("input", { type: "text", maxlength: String(maxlength), placeholder, value: names[key] || "", style: inputCss, autocomplete: "off", autocapitalize: "sentences", spellcheck: "false" });
            const row = h("div", {}, h("label", { style: labelCss, text: label }), input);
            fields[key] = { input, row };
            return row;
        };

        // Formato y nombre de archivo
        const formatSel = h("select", { style: inputCss, onchange: () => refresh() },
            ...[["kmz", "KMZ · OruxMaps y Google Earth (con iconos)"], ["kml", "KML · carpetas, sin iconos empaquetados"], ["gpx", "GPX · máxima compatibilidad"]]
                .map(([v, l]) => { const o = h("option", { value: v, text: l }); if (v === opts.format) o.selected = true; return o; }));
        const fileInput = h("input", { type: "text", maxlength: "80", value: this.defaultFileBase(planner), style: inputCss + " flex:1; min-width:0;", autocomplete: "off", spellcheck: "false" });
        const extLabel = h("span", { style: "color:#00e5ff; font-weight:bold; font-size:0.85rem;" });

        // Interruptores deslizantes de contenido. El <input type=checkbox> real cubre todo el interruptor (invisible),
        // así sigue siendo accesible y 'checked' se lee igual; 'sync' repinta el deslizador.
        const mkSwitch = (checked) => {
            const input = h("input", { type: "checkbox", style: "position:absolute; inset:0; width:100%; height:100%; margin:0; opacity:0; cursor:pointer; z-index:1;", onchange: () => refresh() });
            input.checked = checked;
            const knob = h("span", { style: "position:absolute; top:3px; left:3px; width:20px; height:20px; border-radius:50%; background:#fff; transition:transform 0.18s ease; box-shadow:0 1px 3px rgba(0,0,0,0.5);" });
            const track = h("span", { style: "position:relative; display:inline-block; width:46px; height:26px; border-radius:13px; flex-shrink:0; transition:background 0.18s ease;" }, input, knob);
            const sync = () => {
                track.style.background = input.checked ? "#00e5ff" : "rgba(255,255,255,0.18)";
                knob.style.transform = input.checked ? "translateX(20px)" : "translateX(0)";
                knob.style.background = input.checked ? "#121214" : "#fff";
            };
            sync();
            return { input, track, sync };
        };
        const turnsSw = mkSwitch(opts.includeTurns);
        const poisSw = mkSwitch(opts.includePois);
        const climbsSw = mkSwitch(opts.includeClimbs);
        const avoidSw = mkSwitch(opts.includeAvoid !== false);
        const pdfOk = this.canExportPdf(planner);
        const pdfSw = mkSwitch(pdfOk && opts.includePdf);
        const turnsCheck = turnsSw.input;
        const poisCheck = poisSw.input;
        const climbsCheck = climbsSw.input;
        const avoidCheck = avoidSw.input;
        const pdfCheck = pdfSw.input;
        const rowCss = "display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:10px; padding:9px 11px; background:rgba(255,255,255,0.04); border:1px solid rgba(255,255,255,0.1); border-radius:10px; cursor:pointer;";
        const mkRow = (sw, titleEl, hint) => h("label", { style: rowCss },
            h("span", { style: "display:flex; flex-direction:column; gap:2px; min-width:0;" }, titleEl, h("span", { style: "font-size:0.7rem; color:#999;", text: hint })),
            sw.track);
        const turnsTitle = h("span", { style: "font-size:0.85rem; color:#eee; font-weight:bold;" });
        const poisTitle = h("span", { style: "font-size:0.85rem; color:#eee; font-weight:bold;" });
        const climbsTitle = h("span", { style: "font-size:0.85rem; color:#eee; font-weight:bold;" });
        const turnsRow = mkRow(turnsSw, turnsTitle, "Giros de BRouter con su icono");
        const poisRow = mkRow(poisSw, poisTitle, "Tus POIs como marcas con icono");
        const climbsRow = mkRow(climbsSw, climbsTitle, "Inicio de cada subida con sus datos (como en OruxMaps)");
        const avoidTitle = h("span", { style: "font-size:0.85rem; color:#eee; font-weight:bold;" });
        const avoidRow = mkRow(avoidSw, avoidTitle, "Polígonos de referencia en rojo (solo KML y KMZ; no cambian la traza)");
        const pdfTitle = h("span", { style: "font-size:0.85rem; color:#eee; font-weight:bold;", text: "Informe PDF" });
        const pdfRow = mkRow(pdfSw, pdfTitle, "Mapa, perfil de altitud y estadísticas (2 páginas A4)");
        const pdfNote = h("div", { style: "margin:8px 0 0; padding:8px 10px; font-size:0.72rem; line-height:1.4; color:#cfd8dc; background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.12); border-radius:8px;",
            text: "Para fotografiar el mapa se abrirá unos segundos la vista de análisis. Después podrás descargar o compartir el archivo y el PDF juntos." });

        const summaryEl = h("div", { style: "font-size:0.76rem; color:#8fe; background:rgba(0,229,255,0.07); border:1px solid rgba(0,229,255,0.25); border-radius:8px; padding:8px 10px; margin-top:14px; line-height:1.45;" });
        const sectionTitle = (t) => h("div", { style: "font-size:0.78rem; font-weight:bold; color:#00e5ff; margin-top:16px; padding-top:12px; border-top:1px solid rgba(255,255,255,0.08);", text: t });

        const docRow = addField("docTitle", "Título del documento", "Igual que el nombre del archivo");
        const rutasSec = h("div", {}, sectionTitle("Nombres de rutas"),
            addField("trackName", "Ruta principal", "Automático (Tramo 1, Tramo 2…)"),
            addField("altName", "Prefijo de rutas alternativas", this.DEFAULT_NAMES.altName));
        const carpetasSec = h("div", {}, sectionTitle("Nombres de carpetas (KML / KMZ)"),
            addField("folderTrack", "Ruta principal", this.DEFAULT_NAMES.folderTrack),
            addField("folderWaypoints", "Puntos de ruta", this.DEFAULT_NAMES.folderWaypoints),
            addField("folderTurns", "Indicaciones de giro", this.DEFAULT_NAMES.folderTurns),
            addField("folderAlts", "Rutas alternativas", this.DEFAULT_NAMES.folderAlts),
            addField("folderPois", "POIs guardados", this.DEFAULT_NAMES.folderPois),
            addField("folderClimbs", "Subidas destacadas", this.DEFAULT_NAMES.folderClimbs),
            addField("folderAvoid", "Zonas a evitar", this.DEFAULT_NAMES.folderAvoid));
        // Giros por ruta (solo si hay 2 o más rutas con giros): un interruptor por ruta
        const routeSwitches = sum.routes.length >= 2 ? sum.routes.map(r => ({ ...r, sw: mkSwitch(true) })) : [];
        const routeTitles = routeSwitches.map(r => h("span", { style: "font-size:0.8rem; color:#ddd; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;", text: `${r.label} (${r.count})` }));
        const turnRoutesBox = h("div", { style: "margin:6px 0 0 12px; padding-left:10px; border-left:2px solid rgba(0,229,255,0.35);" },
            h("div", { style: "font-size:0.7rem; color:#999; margin:6px 0 2px;", text: "Rutas con indicaciones de giro" }),
            ...routeSwitches.map((r, i) => h("label", { style: "display:flex; align-items:center; justify-content:space-between; gap:10px; padding:7px 0; cursor:pointer;" }, routeTitles[i], r.sw.track)));
        // Aviso solo en GPX con giros de alternativas: GPX no tiene carpetas ni enlaza un giro con su traza
        const gpxNote = h("div", { style: "margin:8px 0 0; padding:8px 10px; font-size:0.72rem; line-height:1.4; color:#ffd479; background:rgba(255,193,7,0.08); border:1px solid rgba(255,193,7,0.3); border-radius:8px;",
            text: "GPX no permite agrupar los giros por ruta: se ven todos juntos en el mapa (los de cada alternativa llevan su nombre delante). Para tenerlos separados por ruta, usa KMZ o KML." });
        const originalNote = h("div", { style: "margin:10px 0 0; padding:8px 10px; font-size:0.72rem; line-height:1.4; color:#cfd8dc; background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.12); border-radius:8px;",
            text: "Track original: no incluye indicaciones de giro, porque el trazado sigue la geometría de tu archivo y no la de BRouter." });
        const contenidoSec = h("div", {}, sectionTitle("Contenido"), turnsRow, turnRoutesBox, gpxNote, originalNote, poisRow, climbsRow, avoidRow, pdfRow, pdfNote);
        let lastFormat = null; // para fijar el valor por defecto de los interruptores solo al cambiar de formato
        const applyRouteDefaults = (f) => routeSwitches.forEach(r => { r.sw.input.checked = r.key === "main" || f !== "gpx"; });

        const show = (el, on, display = "") => { el.style.display = on ? display : "none"; };
        const refresh = () => {
            const f = formatSel.value;
            const isGpx = f === "gpx";
            // Al elegir (o abrir con) GPX los giros de las alternativas empiezan desactivados; en KML/KMZ, activados
            if (f !== lastFormat) { lastFormat = f; applyRouteDefaults(f); }
            // Giros que irán en el archivo: solo los de las rutas marcadas
            const turnsOn = turnsCheck.checked && sum.turns > 0;
            const turnsSelCount = !turnsOn ? 0 : (routeSwitches.length ? routeSwitches.reduce((a, r) => a + (r.sw.input.checked ? r.count : 0), 0) : sum.turns);
            routeSwitches.forEach(r => r.sw.sync());
            show(turnRoutesBox, turnsOn && routeSwitches.length >= 2);
            show(gpxNote, isGpx && turnsOn && sum.routes.some(r => r.key !== "main"));
            const poisOn = poisCheck.checked && sum.pois > 0;
            const climbsOn = climbsCheck.checked && sum.climbs > 0;
            const avoidOn = !isGpx && avoidCheck.checked && sum.avoid > 0;
            // Puntos de ruta que irán como waypoint: los que no son POI (si los POIs se exportan)
            const wp = poisOn ? this.countPureWaypoints(planner) : sum.pointsAll;
            extLabel.textContent = "." + f;
            // Solo se muestran los campos de lo que realmente irá en el archivo
            show(fields.altName.row, sum.alts > 0);
            show(fields.trackName.row, sum.track);
            show(rutasSec, sum.track || sum.alts > 0);
            show(fields.folderTrack.row, sum.track);
            show(fields.folderWaypoints.row, wp > 0);
            show(fields.folderTurns.row, turnsSelCount > 0);
            show(fields.folderAlts.row, sum.alts > 0);
            show(fields.folderPois.row, poisOn);
            show(fields.folderClimbs.row, climbsOn);
            show(fields.folderAvoid.row, avoidOn);
            show(carpetasSec, !isGpx && (sum.track || wp > 0 || turnsSelCount > 0 || sum.alts > 0 || poisOn || climbsOn || avoidOn));
            show(turnsRow, sum.turns > 0, "flex");
            show(poisRow, sum.pois > 0, "flex");
            turnsSw.sync(); poisSw.sync(); climbsSw.sync(); avoidSw.sync(); pdfSw.sync();
            show(avoidRow, sum.avoid > 0 && !isGpx, "flex");
            show(climbsRow, sum.climbs > 0, "flex");
            show(pdfRow, pdfOk, "flex");
            show(pdfNote, pdfOk && pdfCheck.checked);
            show(originalNote, sum.originalTrack);
            show(contenidoSec, sum.turns > 0 || sum.pois > 0 || sum.climbs > 0 || (sum.avoid > 0 && !isGpx) || sum.originalTrack || pdfOk);
            turnsTitle.textContent = `Indicaciones de giro (${sum.turns})`;
            poisTitle.textContent = `POIs guardados (${sum.pois})`;
            climbsTitle.textContent = `Subidas destacadas (${sum.climbs})`;
            avoidTitle.textContent = `Zonas a evitar (${sum.avoid})`;
            const parts = [];
            if (sum.track) parts.push("1 ruta");
            if (wp) parts.push(`${wp} punto${wp === 1 ? "" : "s"} de ruta`);
            if (turnsSelCount) parts.push(`${turnsSelCount} giros`);
            if (sum.alts) parts.push(`${sum.alts} alternativa${sum.alts === 1 ? "" : "s"}`);
            if (poisOn) parts.push(`${sum.pois} POI${sum.pois === 1 ? "" : "s"}`);
            if (climbsOn) parts.push(`${sum.climbs} subida${sum.climbs === 1 ? "" : "s"}`);
            if (avoidOn) parts.push(`${sum.avoid} zona${sum.avoid === 1 ? "" : "s"} a evitar`);
            if (pdfOk && pdfCheck.checked) parts.push("informe PDF");
            summaryEl.textContent = `Se generará ${this.sanitizeFilename(fileInput.value, f)}: ` + (parts.length ? parts.join(" · ") : "sin contenido");
        };

        const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
        const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey, true); };

        const confirm = async (share) => {
            const partial = {};
            Object.keys(fields).forEach(k => { partial[k] = fields[k].input.value; });
            this.setNames(partial);
            const f = formatSel.value;
            this.setOpts({ format: f, includeTurns: turnsCheck.checked, includePois: poisCheck.checked, includeClimbs: climbsCheck.checked, includeAvoid: avoidCheck.checked, includePdf: pdfCheck.checked });
            // Selección de rutas con giros (null = todas); no se recuerda entre sesiones, siempre empieza con todas marcadas
            let turnSel = null;
            if (routeSwitches.length >= 2) {
                turnSel = { main: true, alts: new Set() };
                routeSwitches.forEach(r => {
                    if (r.key === "main") turnSel.main = r.sw.input.checked;
                    else if (r.sw.input.checked) turnSel.alts.add(r.key);
                });
            }
            this._override = { format: f, filename: this.sanitizeFilename(fileInput.value, f), turnSel, pdf: pdfOk && pdfCheck.checked };
            close();
            await this.executeExport(share);
        };

        const btn = (label, fn, css) => h("button", { type: "button", text: label, onclick: fn, style: css });
        const secCss = "flex:1; background:transparent; color:#ddd; border:1px solid rgba(255,255,255,0.22); border-radius:10px; padding:10px; font-size:0.82rem; cursor:pointer;";
        const priCss = "flex:1; background:#00e5ff; color:#121214; border:none; border-radius:10px; padding:11px; font-weight:bold; font-size:0.88rem; cursor:pointer;";
        const shareCss = "flex:1; background:rgba(0,229,255,0.12); color:#00e5ff; border:1.5px solid #00e5ff; border-radius:10px; padding:11px; font-weight:bold; font-size:0.88rem; cursor:pointer;";

        const footer = h("div", { style: "display:flex; flex-direction:column; gap:8px; padding:12px 16px 14px; border-top:1px solid rgba(255,255,255,0.08);" },
            h("div", { style: "display:flex; gap:8px;" },
                share ? btn("Compartir", () => confirm(true), shareCss) : btn("Descargar", () => confirm(false), priCss)),
            h("div", { style: "display:flex; gap:8px;" },
                btn("Restablecer", () => {
                    Object.keys(fields).forEach(k => { fields[k].input.value = ""; });
                    fileInput.value = this.defaultFileBase(planner);
                    turnsCheck.checked = true; poisCheck.checked = true; climbsCheck.checked = true; avoidCheck.checked = true; pdfCheck.checked = false;
                    applyRouteDefaults(formatSel.value);
                    refresh();
                }, secCss),
                btn("Cancelar", close, secCss)));

        const box = h("div", {
            style: "background:#121214; color:#eee; border:1.5px solid rgba(0,229,255,0.5); border-radius:16px; width:min(460px, 94vw); max-height:90vh; display:flex; flex-direction:column; box-shadow:0 18px 50px rgba(0,0,0,0.8); font-family:sans-serif;"
        },
            h("div", { style: "padding:14px 16px 8px; font-weight:bold; font-size:1rem; color:#fff;", text: share ? "Compartir ruta" : "Descargar ruta" }),
            h("div", { style: "padding:0 16px 8px; overflow-y:auto; flex:1;" },
                h("label", { style: labelCss, text: "Formato" }), formatSel,
                h("label", { style: labelCss, text: "Nombre del archivo" }),
                h("div", { style: "display:flex; align-items:center; gap:6px;" }, fileInput, extLabel),
                docRow, rutasSec, carpetasSec, contenidoSec, summaryEl),
            footer);
        const overlay = h("div", {
            id: "export-config-modal",
            style: "position:fixed; inset:0; z-index:59000; background:rgba(0,0,0,0.65); display:flex; align-items:center; justify-content:center; padding:10px; box-sizing:border-box;",
            onclick: (e) => { if (e.target === overlay) close(); }
        }, box);
        document.body.appendChild(overlay);
        document.addEventListener("keydown", onKey, true);
        fileInput.addEventListener("input", refresh);
        refresh();
    },

    // ==== 2. INDICACIONES DE GIRO ====
    includeTurnIndicators() {
        return this.getOpts().includeTurns;
    },

    getTurnCommandInfo(cmdCode, exitNumber, turnAngle) {
        const code = parseInt(cmdCode, 10);
        const exit = Math.abs(parseInt(exitNumber, 10)) || 0;

        const map = {
            1:  { text: "Continuar recto",              sym: "Straight",     iconId: 1002, iconKey: "continue" },
            2:  { text: "Giro a la izquierda",          sym: "Left",         iconId: 1000, iconKey: "turn_left" },
            3:  { text: "Giro suave a la izquierda",    sym: "Slight Left",  iconId: 1017, iconKey: "turn_slight_left" },
            4:  { text: "Giro cerrado a la izquierda",  sym: "Sharp Left",   iconId: 1019, iconKey: "turn_sharp_left" },
            5:  { text: "Giro a la derecha",            sym: "Right",        iconId: 1001, iconKey: "turn_right" },
            6:  { text: "Giro suave a la derecha",      sym: "Slight Right", iconId: 1016, iconKey: "turn_slight_right" },
            7:  { text: "Giro cerrado a la derecha",    sym: "Sharp Right",  iconId: 1018, iconKey: "turn_sharp_right" },
            8:  { text: "Mantenerse a la izquierda",    sym: "Slight Left",  iconId: 1015, iconKey: "fork_slight_left" },
            9:  { text: "Mantenerse a la derecha",      sym: "Slight Right", iconId: 1014, iconKey: "fork_slight_right" },
            10: { text: "Media vuelta a la izquierda",  sym: "U-turn",       iconId: 1003, iconKey: "uturn" },
            11: { text: "Media vuelta a la derecha",    sym: "U-turn",       iconId: 1003, iconKey: "uturn" },
            15: { text: "Media vuelta",                 sym: "U-turn",       iconId: 1003, iconKey: "uturn" }
        };

        if (code === 13 || code === 14) {
            const n = exit > 0 ? exit : 1;
            const iconId = n <= 5 ? 1008 + n : 1020;

            let iconKey = "roundabout_straight";
            if (n === 1) iconKey = "roundabout_right";
            else if (n === 2) iconKey = "roundabout_straight";
            else if (n === 3) iconKey = "roundabout_left";
            else iconKey = "roundabout_sharp_left";

            return {
                text: exit > 0 ? `Rotonda: ${n}.ª salida` : "Rotonda",
                sym: "Roundabout",
                iconId,
                iconKey
            };
        }

        return map[code] || { text: "Indicacion de giro", sym: "Waypoint", iconId: 1002, iconKey: "continue" };
    },

    getTurnIconFilename(cmdOrKey) {
        const key = String(cmdOrKey ?? "").trim().toLowerCase();
        const map = {
            "arrive": "arrive.svg",
            "close": "close.svg",
            "continue": "continue.svg",
            "fork": "fork.svg",
            "fork_slight_left": "fork_slight_left.svg",
            "fork_slight_right": "fork_slight_right.svg",
            "fork_straight": "fork_straight.svg",
            "off_ramp_left": "off_ramp_left.svg",
            "off_ramp_right": "off_ramp_right.svg",
            "roundabout_left": "roundabout_left.svg",
            "roundabout_right": "roundabout_right.svg",
            "roundabout_sharp_left": "roundabout_sharp_left.svg",
            "roundabout_sharp_right": "roundabout_sharp_right.svg",
            "roundabout_slight_left": "roundabout_slight_left.svg",
            "roundabout_slight_right": "roundabout_slight_right.svg",
            "roundabout_straight": "roundabout_straight.svg",
            "start": "start.svg",
            "straight_left": "straight_left.svg",
            "straight_right": "straight_right.svg",
            "turn_left": "turn_left.svg",
            "turn_right": "turn_right.svg",
            "turn_sharp_left": "turn_sharp_left.svg",
            "turn_sharp_right": "turn_sharp_right.svg",
            "turn_slight_left": "turn_slight_left.svg",
            "turn_slight_right": "turn_slight_right.svg",
            "uturn": "uturn.svg"
        };
        return map[key] || "continue.svg";
    },

    getTurnIconUrl(cmdOrKey, isKmz = false) {
        const file = this.getTurnIconFilename(cmdOrKey);
        if (isKmz) return `files/${file}`;
        return `https://tronpo.github.io/otromundo/turn-icons/${file}`;
    },

    getHintsFromSource(src) {
        if (!src || typeof src !== "object") return [];
        const raw = src.voiceHints || src.voice_hints || src.turnHints || src.instructions;
        return Array.isArray(raw) ? raw : [];
    },

    mapSegmentHintIndex(localIdx, segIdx, segCoordsLength, combinedLengthSoFar) {
        const parsedLocal = parseInt(localIdx, 10);
        if (Number.isNaN(parsedLocal) || parsedLocal < 0) return 0;

        if (segIdx === 0) return parsedLocal;

        const junctionIdx = Math.max(0, combinedLengthSoFar - 1);
        if (parsedLocal === 0) return junctionIdx;

        const clampedLocal = Math.min(parsedLocal, Math.max(0, segCoordsLength - 1));
        return junctionIdx + clampedLocal;
    },

    extractRouteTurnHints(planner) {
        const activeRoute = Array.isArray(planner.routesList)
            ? planner.routesList[planner.currentRouteIndex || 0]
            : null;
        const coords = planner.currentRouteData?.coordinates || activeRoute?.coordinates || [];
        let hints = this.getHintsFromSource(planner.currentRouteData);
        if (hints.length === 0) hints = this.getHintsFromSource(activeRoute);

        if ((!Array.isArray(hints) || hints.length === 0) && Array.isArray(planner.segments)) {
            const combined = [];
            let combinedLengthSoFar = 0;

            planner.segments.forEach((seg, idx) => {
                const segCoords = Array.isArray(seg.coordinates) ? seg.coordinates : [];
                const segHints = this.getHintsFromSource(seg);

                if (segHints.length > 0) {
                    segHints.forEach(h => {
                        if (!Array.isArray(h) || h.length < 2) return;
                        const adjIdx = this.mapSegmentHintIndex(h[0], idx, segCoords.length, combinedLengthSoFar);
                        combined.push([adjIdx, h[1], ...(h.slice(2))]);
                    });
                }

                if (segCoords.length > 0) {
                    combinedLengthSoFar = idx === 0
                        ? segCoords.length
                        : combinedLengthSoFar + Math.max(0, segCoords.length - 1);
                }
            });
            hints = combined;
        }

        return this.buildTurnList(coords, hints);
    },

    // Convierte las pistas de BRouter ([índice, comando, salida...]) de UNA ruta en indicaciones con coordenadas y distancia
    buildTurnList(coords, hints) {
        if (!Array.isArray(hints) || hints.length === 0 || !Array.isArray(coords) || coords.length === 0) {
            return [];
        }

        return hints
            .map((h) => {
                if (!Array.isArray(h) || h.length < 2) return null;
                const rawIdx = parseInt(h[0], 10);
                if (Number.isNaN(rawIdx)) return null;

                const coordIdx = Math.max(0, Math.min(coords.length - 1, rawIdx));
                const pt = coords[coordIdx];
                if (!pt || pt[0] === undefined || pt[1] === undefined) return null;

                const cmd = parseInt(h[1], 10);
                if (Number.isNaN(cmd)) return null;
                if (cmd === 12 || cmd === 16) return null;

                const exitNumber = parseInt(h[2], 10);
                const turnAngle = h[4] !== undefined ? parseFloat(h[4]) : NaN;
                const info = this.getTurnCommandInfo(cmd, exitNumber, turnAngle);

                return {
                    coordIdx,
                    lon: pt[0],
                    lat: pt[1],
                    ele: pt[2],
                    cmd,
                    name: info.text,
                    desc: info.text,
                    sym: info.sym,
                    iconId: info.iconId,
                    iconKey: info.iconKey
                };
            })
            .filter(Boolean)
            .sort((a, b) => a.coordIdx - b.coordIdx)
            .map((turn, i, arr) => {
                const next = arr[i + 1];
                const endIdx = next ? next.coordIdx : coords.length - 1;
                let d = 0;
                for (let k = turn.coordIdx; k < endIdx; k++) {
                    d += this.haversineMeters(coords[k][1], coords[k][0], coords[k + 1][1], coords[k + 1][0]);
                }
                d = Math.round(d);
                if (d > 0) turn.desc = `${turn.name} · ${d} m`;
                return turn;
            });
    },

    // ¿La ruta procede de un track importado en modo 'Track Original'? Su geometría es la del archivo, no la de BRouter,
    // así que no hay indicaciones de giro fiables que exportar.
    isOriginalTrack(planner) {
        return Array.isArray(planner?.segments) && planner.segments.some(s => s && s.profile === "original-track");
    },

    // Giros de la ruta principal en esta exportación (respeta el interruptor global y la selección por ruta)
    getMainTurns(planner) {
        if (this.isOriginalTrack(planner)) return [];
        if (!this.includeTurnIndicators()) return [];
        if (this._turnSel && !this._turnSel.main) return [];
        return this.extractRouteTurnHints(planner);
    },

    // Indicaciones de giro de una ruta alternativa (cada alternativa trae sus propias voiceHints)
    extractAltTurnHints(route) {
        if (!route || !Array.isArray(route.coordinates)) return [];
        return this.buildTurnList(route.coordinates, this.getHintsFromSource(route));
    },

    // Mapa índice de alternativa -> sus giros (vacío si los giros están desactivados)
    getAltTurnsMap(altRoutes) {
        const map = new Map();
        if (!this.includeTurnIndicators()) return map;
        altRoutes.forEach(({ route, idx }) => {
            if (this._turnSel && !this._turnSel.alts.has(idx)) return;
            const turns = this.extractAltTurnHints(route);
            if (turns.length > 0) map.set(idx, turns);
        });
        return map;
    },

    haversineMeters(lat1, lon1, lat2, lon2) {
        const R = 6371000;
        const toRad = (x) => x * Math.PI / 180;
        const dLat = toRad(lat2 - lat1);
        const dLon = toRad(lon2 - lon1);
        const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
        return 2 * R * Math.asin(Math.sqrt(a));
    },

    hexToKmlColor(hex) {
        if (!hex || !hex.startsWith('#') || hex.length < 7) return 'ff00e5ff';
        const r = hex.substring(1, 3);
        const g = hex.substring(3, 5);
        const b = hex.substring(5, 7);
        return `ff${b}${g}${r}`;
    },

    // ==== 3. GENERADORES DE ARCHIVO ====
    getPureRouteWaypoints(planner) {
        if (!Array.isArray(planner.points) || planner.points.length === 0) return [];
        const poiMgr = window.PoiManager || (typeof PoiManager !== "undefined" ? PoiManager : null);
        const pois = (poiMgr && Array.isArray(poiMgr.pois)) ? poiMgr.pois : [];
        // Si los POIs no se exportan, todos los puntos de ruta se conservan como waypoint
        if (pois.length === 0 || !this.includePois()) return planner.points;

        const poiIds = new Set(pois.map(poi => String(poi.id)));

        return planner.points.filter((pt) => {
            const linkedId = pt.linkedPoiId ?? pt.poiId;
            if (linkedId !== undefined && linkedId !== null && poiIds.has(String(linkedId))) {
                return false;
            }
            const isSameAsPoi = pois.some((poi) =>
                Array.isArray(poi.coords) &&
                Array.isArray(pt.coords) &&
                Math.abs(poi.coords[0] - pt.coords[0]) < 1e-6 &&
                Math.abs(poi.coords[1] - pt.coords[1]) < 1e-6 &&
                (poi.name || "").trim() === (pt.name || "").trim()
            );
            return !isSameAsPoi;
        });
    },

    countPureWaypoints(planner) {
        return this.getPureRouteWaypoints(planner).length;
    },

    getAltRoutes(planner) {
        // Con la ruta desfasada (cálculo fallido o en curso) las alternativas no corresponden a los puntos actuales
        if (planner.altRoutesStale || planner.routeStale) return [];
        const activeRouteIdx = planner.currentRouteIndex || 0;
        if (!Array.isArray(planner.routesList)) return [];

        return planner.routesList
            .map((r, idx) => ({ route: r, idx }))
            .filter(item =>
                item.idx !== activeRouteIdx &&
                Array.isArray(item.route?.coordinates) &&
                item.route.coordinates.length >= 2
            );
    },

    // ¿Se puede construir la traza principal a partir de planner.segments?
    // Solo si cada tramo trae su propia traza y, unidas, coinciden con la ruta que el planificador dibuja
    // (currentRouteData). Con rutas alternativas (BRouter pide la ruta completa) los tramos no se rellenan o quedan
    // obsoletos: usarlos dibujaba líneas rectas entre puntos. En ese caso se exporta currentRouteData tal cual.
    usableSegments(planner) {
        if (!Array.isArray(planner.segments) || planner.segments.length === 0) return false;
        if (!Array.isArray(planner.points) || planner.points.length < 2) return false;
        const route = this.getFallbackTrackCoords(planner);
        if (route.length < 2) return true; // aún sin ruta calculada: solo puntos (líneas rectas entre ellos)

        const n = planner.points.length - 1;
        if (planner.segments.length < n) return false;
        let total = 0;
        for (let i = 0; i < n; i++) {
            const c = planner.segments[i]?.coordinates;
            if (!Array.isArray(c) || c.length < 2) return false;
            total += c.length - (i > 0 ? 1 : 0);
        }
        if (total !== route.length) return false;

        const same = (a, b) => Array.isArray(a) && Array.isArray(b) && Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
        const firstSeg = planner.segments[0].coordinates;
        const lastSeg = planner.segments[n - 1].coordinates;
        return same(firstSeg[0], route[0]) && same(lastSeg[lastSeg.length - 1], route[route.length - 1]);
    },

    getFallbackTrackCoords(planner) {
        const activeRoute = Array.isArray(planner.routesList)
            ? planner.routesList[planner.currentRouteIndex || 0]
            : null;
        const coords = planner.currentRouteData?.coordinates || activeRoute?.coordinates || [];
        return Array.isArray(coords) && coords.length >= 2 ? coords : [];
    },

    // Estilos (icono) de los giros usados
    kmlTurnStyles(keys, isKmz) {
        let out = "";
        keys.forEach((key) => {
            out += `  <Style id="turn_${key}">\n`;
            out += `    <IconStyle>\n`;
            out += `      <scale>0.9</scale>\n`;
            out += `      <Icon>\n`;
            out += `        <href>${this.getTurnIconUrl(key, isKmz)}</href>\n`;
            out += `      </Icon>\n`;
            out += `    </IconStyle>\n`;
            out += `  </Style>\n`;
        });
        return out;
    },

    // Carpeta de indicaciones de giro (pad = sangría de la carpeta)
    kmlTurnFolder(turns, folderName, pad = "  ") {
        const p1 = pad + "  ", p2 = p1 + "  ";
        let out = `${pad}<Folder>\n${p1}<name>${this.cdata(folderName)}</name>\n`;
        turns.forEach((turn) => {
            const ele = Number.isFinite(turn.ele) ? turn.ele : 0;
            out += `${p1}<Placemark>\n`;
            out += `${p2}<name>${this.cdata(turn.name)}</name>\n`;
            out += `${p2}<description>${this.cdata(turn.desc)}</description>\n`;
            out += `${p2}<styleUrl>#turn_${turn.iconKey}</styleUrl>\n`;
            out += `${p2}<ExtendedData>\n`;
            out += `${p2}  <Data name="ICON"><value>${turn.iconId}</value></Data>\n`;
            out += `${p2}  <Data name="ICON_SUBTYPE"><value>0</value></Data>\n`;
            out += `${p2}</ExtendedData>\n`;
            out += `${p2}<Point>\n${p2}  <coordinates>${turn.lon},${turn.lat},${ele}</coordinates>\n${p2}</Point>\n`;
            out += `${p1}</Placemark>\n`;
        });
        out += `${pad}</Folder>\n`;
        return out;
    },

    buildKmlHierarchical(filename, planner, isKmz = false) {
        const docTitle = filename.replace(/\.(kml|kmz)$/i, '');
        const hasSegments = this.usableSegments(planner);
        const fallbackCoords = !hasSegments ? this.getFallbackTrackCoords(planner) : [];
        const altRoutes = this.getAltRoutes(planner);

        let kml = `<?xml version="1.0" encoding="UTF-8"?>\n`;
        kml += `<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:om="http://www.oruxmaps.com/oruxmapsextensions/1/0" xmlns:gx="http://www.google.com/kml/ext/2.2">\n`;
        kml += `<Document>\n`;
        const documentTitle = this.name("docTitle") || docTitle;
        const trackLabel = this.name("trackName");
        kml += `  <name>${this.cdata(documentTitle)}</name>\n`;

        if (hasSegments) {
            planner.segments.forEach((seg, sIdx) => {
                const isManual = seg.profile === "manual-straight";
                const styleId = `seg_style_${sIdx}`;
                const kmlColor = this.hexToKmlColor(seg.color || '#00e5ff');

                kml += `  <Style id="${styleId}">\n`;
                kml += `    <LineStyle>\n`;
                kml += `      <color>${kmlColor}</color>\n`;
                kml += `      <width>${isManual ? 3.5 : 4}</width>\n`;
                kml += `    </LineStyle>\n`;
                kml += `  </Style>\n`;
            });
        } else if (fallbackCoords.length >= 2) {
            kml += `  <Style id="seg_style_0">\n`;
            kml += `    <LineStyle>\n`;
            kml += `      <color>ff00e5ff</color>\n`;
            kml += `      <width>4</width>\n`;
            kml += `    </LineStyle>\n`;
            kml += `  </Style>\n`;
        }

        if (altRoutes.length > 0) {
            kml += `  <Style id="alt_route_style">\n`;
            kml += `    <LineStyle>\n`;
            kml += `      <color>aa999999</color>\n`;
            kml += `      <width>3</width>\n`;
            kml += `    </LineStyle>\n`;
            kml += `  </Style>\n`;
        }

        const turnHints = this.getMainTurns(planner);
        const altTurns = this.getAltTurnsMap(altRoutes);
        const allTurnKeys = new Set(turnHints.map(t => t.iconKey));
        altTurns.forEach((turns) => turns.forEach(t => allTurnKeys.add(t.iconKey)));
        kml += this.kmlTurnStyles([...allTurnKeys], isKmz);

        // Zonas a evitar (avoid-zones.js): polígonos de referencia en su propia carpeta. Solo informativas: no afectan a la traza.
        const avoidRings = (this.includeAvoid() && window.AvoidZones && typeof window.AvoidZones.getRings === "function") ? window.AvoidZones.getRings() : [];
        if (avoidRings.length > 0) {
            kml += `  <Style id="avoid_zone_style">\n`;
            kml += `    <LineStyle><color>ff5252ff</color><width>2.5</width></LineStyle>\n`;
            kml += `    <PolyStyle><color>55524cff</color><fill>1</fill><outline>1</outline></PolyStyle>\n`;
            kml += `  </Style>\n`;
            kml += `  <Style id="avoid_zone_off_style">\n`;
            kml += `    <LineStyle><color>ff9e9e9e</color><width>2</width></LineStyle>\n`;
            kml += `    <PolyStyle><color>449e9e9e</color><fill>1</fill><outline>1</outline></PolyStyle>\n`;
            kml += `  </Style>\n`;
        }

        const routeWaypoints = this.getPureRouteWaypoints(planner);
        if (routeWaypoints.length > 0) {
            kml += `  <Folder>\n`;
            kml += `    <name>${this.cdata(this.name("folderWaypoints"))}</name>\n`;
            routeWaypoints.forEach((p, idx) => {
                const puntoName = p.name || (`Punto ${idx + 1}`);
                const ele = Number.isFinite(p.coords[2]) ? p.coords[2] : 0;
                kml += `    <Placemark>\n`;
                kml += `      <name>${this.cdata(puntoName)}</name>\n`;
                kml += `      <Point>\n`;
                kml += `        <coordinates>${p.coords[0]},${p.coords[1]},${ele}</coordinates>\n`;
                kml += `      </Point>\n`;
                kml += `    </Placemark>\n`;
            });
            kml += `  </Folder>\n`;
        }

        if (turnHints.length > 0) {
            kml += this.kmlTurnFolder(turnHints, this.name("folderTurns"), "  ");
        }

        if (hasSegments) {
            kml += `  <Folder>\n`;
            kml += `    <name>${this.cdata(this.name("folderTrack"))}</name>\n`;

            planner.segments.forEach((seg, sIdx) => {
                const pStart = planner.points[sIdx]?.coords;
                const pEnd = planner.points[sIdx + 1]?.coords;
                if (!pStart || !pEnd) return;

                const isManual = seg.profile === "manual-straight";
                const subCoords = isManual
                    ? [pStart, pEnd]
                    : (seg.coordinates && seg.coordinates.length >= 2 ? seg.coordinates : [pStart, pEnd]);

                const segName = seg.name || `${trackLabel ? trackLabel + ' · ' : ''}Tramo ${sIdx + 1} (${isManual ? 'Punto a punto' : 'BRouter'})`;
                const styleId = `seg_style_${sIdx}`;

                kml += `    <Placemark>\n`;
                kml += `      <name>${this.cdata(segName)}</name>\n`;
                kml += `      <styleUrl>#${styleId}</styleUrl>\n`;
                if (isManual) {
                    kml += `      <ExtendedData>\n`;
                    kml += `        <Data name="dasharray"><value>3,3</value></Data>\n`;
                    kml += `      </ExtendedData>\n`;
                }
                kml += `      <LineString>\n`;
                kml += `        <tessellate>1</tessellate>\n`;
                kml += `        <coordinates>\n`;
                kml += `          `;
                kml += subCoords.map(c => `${c[0]},${c[1]},${Number.isFinite(c[2]) ? c[2] : 0}`).join(" ");
                kml += `\n        </coordinates>\n`;
                kml += `      </LineString>\n`;
                kml += `    </Placemark>\n`;
            });

            kml += `  </Folder>\n`;
        } else if (fallbackCoords.length >= 2) {
            kml += `  <Folder>\n`;
            kml += `    <name>${this.cdata(this.name("folderTrack"))}</name>\n`;
            kml += `    <Placemark>\n`;
            kml += `      <name>${this.cdata(trackLabel || docTitle)}</name>\n`;
            kml += `      <styleUrl>#seg_style_0</styleUrl>\n`;
            kml += `      <LineString>\n`;
            kml += `        <tessellate>1</tessellate>\n`;
            kml += `        <coordinates>\n`;
            kml += `          `;
            kml += fallbackCoords.map(c => `${c[0]},${c[1]},${Number.isFinite(c[2]) ? c[2] : 0}`).join(" ");
            kml += `\n        </coordinates>\n`;
            kml += `      </LineString>\n`;
            kml += `    </Placemark>\n`;
            kml += `  </Folder>\n`;
        }

        if (altRoutes.length > 0) {
            kml += `  <Folder>\n`;
            kml += `    <name>${this.cdata(this.name("folderAlts"))}</name>\n`;
            altRoutes.forEach(({ route, idx }) => {
                const altName = this.altRouteName(route, idx);
                const turns = altTurns.get(idx) || [];
                // Con giros, cada alternativa es una subcarpeta: su traza + sus propias indicaciones
                const pad = turns.length > 0 ? "      " : "    ";
                if (turns.length > 0) {
                    kml += `    <Folder>\n`;
                    kml += `      <name>${this.cdata(altName)}</name>\n`;
                }
                kml += `${pad}<Placemark>\n`;
                kml += `${pad}  <name>${this.cdata(altName)}</name>\n`;
                kml += `${pad}  <styleUrl>#alt_route_style</styleUrl>\n`;
                kml += `${pad}  <ExtendedData>\n`;
                kml += `${pad}    <Data name="dasharray"><value>4,4</value></Data>\n`;
                kml += `${pad}  </ExtendedData>\n`;
                kml += `${pad}  <LineString>\n`;
                kml += `${pad}    <tessellate>1</tessellate>\n`;
                kml += `${pad}    <coordinates>\n`;
                kml += `${pad}      `;
                kml += route.coordinates.map(c => `${c[0]},${c[1]},${Number.isFinite(c[2]) ? c[2] : 0}`).join(" ");
                kml += `\n${pad}    </coordinates>\n`;
                kml += `${pad}  </LineString>\n`;
                kml += `${pad}</Placemark>\n`;
                if (turns.length > 0) {
                    kml += this.kmlTurnFolder(turns, this.name("folderTurns"), "      ");
                    kml += `    </Folder>\n`;
                }
            });
            kml += `  </Folder>\n`;
        }

        if (avoidRings.length > 0) {
            kml += `  <Folder>\n`;
            kml += `    <name>${this.cdata(this.name("folderAvoid"))}</name>\n`;
            avoidRings.forEach(z => {
                kml += `    <Placemark>\n`;
                kml += `      <name>${this.cdata(z.name)}</name>\n`;
                kml += `      <description>${this.cdata(z.desc + (z.on ? "" : " · desactivada (no se aplicó al calcular)"))}</description>\n`;
                kml += `      <styleUrl>#${z.on ? "avoid_zone_style" : "avoid_zone_off_style"}</styleUrl>\n`;
                kml += `      <Polygon>\n        <tessellate>1</tessellate>\n        <outerBoundaryIs><LinearRing><coordinates>\n          `;
                kml += z.ring.map(c => `${(+c[0]).toFixed(6)},${(+c[1]).toFixed(6)},0`).join(" ");
                kml += `\n        </coordinates></LinearRing></outerBoundaryIs>\n      </Polygon>\n`;
                kml += `    </Placemark>\n`;
            });
            kml += `  </Folder>\n`;
        }

        kml += this.kmlWaypointsBlock(this.collectWaypoints(), isKmz);
        kml += `</Document>\n`;
        kml += `</kml>`;
        return kml;
    },

    // Construye el archivo KMZ (ZIP con doc.kml y los iconos SVG usados de giros y POIs en files/)
    async buildKmzBlob(filename, planner) {
        const JSZipLib = await this.ensureJSZip();
        const zip = new JSZipLib();

        const kmlContent = this.buildKmlHierarchical(filename, planner, true);
        zip.file("doc.kml", kmlContent);

        const filesFolder = zip.folder("files");

        // 1. Iconos SVG de indicaciones de giro
        const turnHints = this.getMainTurns(planner);
        const allTurnList = [...turnHints];
        this.getAltTurnsMap(this.getAltRoutes(planner)).forEach((turns) => allTurnList.push(...turns));
        const uniqueTurnFiles = [...new Set(allTurnList.map(t => this.getTurnIconFilename(t.iconKey)))];

        await Promise.all(uniqueTurnFiles.map(async (iconFile) => {
            try {
                const resp = await fetch(`turn-icons/${iconFile}`);
                if (resp.ok) {
                    filesFolder.file(iconFile, await resp.text());
                }
            } catch (e) {
                console.warn(`No se pudo empaquetar el icono de giro ${iconFile}:`, e);
            }
        }));

        // 2. Iconos SVG de los waypoints (POIs) que aportan los proveedores registrados
        const uniquePoiPaths = new Set(this.collectWaypoints().map(w => w.icon).filter(Boolean));
        await Promise.all([...uniquePoiPaths].map(async (relPath) => {
            try {
                const resp = await fetch(relPath);
                if (resp.ok) {
                    filesFolder.file(relPath, await resp.text());
                }
            } catch (e) {
                console.warn(`No se pudo empaquetar el icono POI ${relPath}:`, e);
            }
        }));

        return await zip.generateAsync({
            type: "blob",
            mimeType: "application/vnd.google-earth.kmz",
            compression: "DEFLATE"
        });
    },

    buildGpx(filename, planner) {
        return this.appendWaypointsToGpx(this.buildGpxBase(filename, planner), this.collectWaypoints());
    },

    buildGpxBase(filename, planner) {
        const fileTitle = filename.replace(/\.gpx$/i, '');
        const trackTitle = this.name("trackName") || fileTitle;
        const documentTitle = this.name("docTitle") || fileTitle;
        const hasSegments = this.usableSegments(planner);
        const fallbackCoords = !hasSegments ? this.getFallbackTrackCoords(planner) : [];

        let gpx = `<?xml version="1.0" encoding="UTF-8"?>\n`;
        gpx += `<gpx version="1.1" creator="Otromundo - PWA" xmlns="http://www.topografix.com/GPX/1/1" xmlns:om="http://www.oruxmaps.com/oruxmapsextensions/1/0">\n`;
        gpx += `  <metadata>\n`;
        gpx += `    <name>${this.cdata(documentTitle)}</name>\n`;
        gpx += `    <time>${new Date().toISOString()}</time>\n`;
        gpx += `  </metadata>\n`;

        const routeWaypoints = this.getPureRouteWaypoints(planner);
        if (routeWaypoints.length > 0) {
            routeWaypoints.forEach((p, idx) => {
                gpx += `  <wpt lat="${p.coords[1]}" lon="${p.coords[0]}">\n`;
                if (Number.isFinite(p.coords[2])) gpx += `    <ele>${p.coords[2]}</ele>\n`;
                gpx += `    <name>${this.cdata(p.name || ('Punto ' + (idx + 1)))}</name>\n`;
                gpx += `  </wpt>\n`;
            });
        }

        // GPX no tiene carpetas: los giros se agrupan por ruta con <type> y, en las alternativas, el nombre de la ruta como prefijo
        const altRoutes = this.getAltRoutes(planner);
        if (this.includeTurnIndicators()) {
            const writeTurns = (turns, group, prefix) => {
                turns.forEach((turn) => {
                    gpx += `  <wpt lat="${turn.lat}" lon="${turn.lon}">\n`;
                    if (Number.isFinite(turn.ele)) gpx += `    <ele>${turn.ele}</ele>\n`;
                    gpx += `    <name>${this.cdata(prefix + turn.name)}</name>\n`;
                    gpx += `    <desc>${this.cdata(turn.desc)}</desc>\n`;
                    gpx += `    <type>${this.cdata(group)}</type>\n`;
                    gpx += `    <extensions>\n`;
                    gpx += `      <om:oruxmapsextensions xmlns:om="http://www.oruxmaps.com/oruxmapsextensions/1/0">\n`;
                    gpx += `        <om:ext type="ICON" subtype="0">${turn.iconId}</om:ext>\n`;
                    gpx += `      </om:oruxmapsextensions>\n`;
                    gpx += `    </extensions>\n`;
                    gpx += `  </wpt>\n`;
                });
            };
            writeTurns(this.getMainTurns(planner), this.name("folderTurns"), "");
            this.getAltTurnsMap(altRoutes).forEach((turns, idx) => {
                const found = altRoutes.find(a => a.idx === idx);
                const altName = this.altRouteName(found.route, idx);
                writeTurns(turns, `${this.name("folderTurns")} · ${altName}`, `${altName} · `);
            });
        }

        if (hasSegments) {
            gpx += `  <trk>\n`;
            gpx += `    <name>${this.cdata(trackTitle)}</name>\n`;
            gpx += `    <trkseg>\n`;

            planner.segments.forEach((seg, sIdx) => {
                const pStart = planner.points[sIdx]?.coords;
                const pEnd = planner.points[sIdx + 1]?.coords;
                if (!pStart || !pEnd) return;

                const isManual = seg.profile === "manual-straight";
                const subCoords = isManual
                    ? [pStart, pEnd]
                    : (seg.coordinates && seg.coordinates.length >= 2 ? seg.coordinates : [pStart, pEnd]);

                subCoords.forEach((c, cIdx) => {
                    if (sIdx > 0 && cIdx === 0) return;

                    gpx += `      <trkpt lat="${c[1]}" lon="${c[0]}">\n`;
                    if (Number.isFinite(c[2])) gpx += `        <ele>${c[2]}</ele>\n`;
                    gpx += `      </trkpt>\n`;
                });
            });

            gpx += `    </trkseg>\n`;
            gpx += `  </trk>\n`;
        } else if (fallbackCoords.length >= 2) {
            gpx += `  <trk>\n`;
            gpx += `    <name>${this.cdata(trackTitle)}</name>\n`;
            gpx += `    <trkseg>\n`;
            fallbackCoords.forEach((c) => {
                gpx += `      <trkpt lat="${c[1]}" lon="${c[0]}">\n`;
                if (Number.isFinite(c[2])) gpx += `        <ele>${c[2]}</ele>\n`;
                gpx += `      </trkpt>\n`;
            });
            gpx += `    </trkseg>\n`;
            gpx += `  </trk>\n`;
        }

        altRoutes.forEach(({ route, idx }) => {
            const altName = this.altRouteName(route, idx);
            gpx += `  <trk>\n`;
            gpx += `    <name>${this.cdata(altName)}</name>\n`;
            gpx += `    <trkseg>\n`;
            route.coordinates.forEach((c) => {
                gpx += `      <trkpt lat="${c[1]}" lon="${c[0]}">\n`;
                if (Number.isFinite(c[2])) gpx += `        <ele>${c[2]}</ele>\n`;
                gpx += `      </trkpt>\n`;
            });
            gpx += `    </trkseg>\n`;
            gpx += `  </trk>\n`;
        });

        gpx += `</gpx>`;
        return gpx;
    },

    // ==== 4. DESCARGA ====
    triggerBlobDownload(contentOrBlob, filename, contentType) {
        const blob = contentOrBlob instanceof Blob
            ? contentOrBlob
            : new Blob([contentOrBlob], { type: contentType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 100);
    }
};

window.RouteExporter = RouteExporter;
document.addEventListener("DOMContentLoaded", () => {
    RouteExporter.init();
});
