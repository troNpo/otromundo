// ==========================================
// MÓDULO DE RUTA CIRCULAR Y RADAR INTERACTIVO
// (Con calibración automática de distancia real por sinuosidad)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Genera una RUTA CIRCULAR (bucle) a partir de un punto de inicio, una dirección y una distancia.
//
// Flujo de uso:
//   1. El usuario elige 'Ruta circular' en el panel de perfiles (no está con GraphHopper) -> startSelection().
//   2. Toca el mapa (o pulsa '+', o la barra espaciadora) -> app-planner.js llama a handleMapClick(),
//      que abre el modal con el radar (rumbo), el deslizador de distancia y el selector de perfil.
//   3. 'Generar Bucle Circular' -> generateCircularRoute() calcula 4 puntos de paso alrededor de un
//      círculo, mide con BRouter la distancia real y ajusta el radio; después añade los puntos al
//      planificador (inicio, 4 vías y fin = inicio).
//
// Dependencias:
//   - app-planner.js crea el gestor en RoutePlanner.init(): new CircularRouteManager(this).
//   - Usa del planificador: profile, showToast, updateDefaultProfileStatus, clearAllPoints,
//     addPoint y haversine.
//   - HTML: radios 'input[name="brouter-profile"]' (ventana de perfiles) y el panel
//     'side-panel-planner-options'. El modal se crea por código (initUI) y se añade al <body>.
//   - Icono: ./ui-icons/fi-rr-rotate-right.svg.
//
// Puntos de referencia: el modal permite 3, 4 (por defecto) o 5 puntos de paso. Menos puntos = bucle más natural y
// más fiel a los caminos; más puntos = forma más circular pero con más desvíos forzados.
// Ajuste a vía: sin sondeos aparte. La calibración
// de distancia se mide con la ruta real del motor y los puntos finales se pegan a la traza medida (refineWaypointsWithTrace),
// SIN peticiones extra: BRouter ya ajusta cada punto a su vía más cercana.
//
// Perfiles: el selector del modal se genera desde RoutePlanner.getProfileGroups() y la sinuosidad se lee de
// window.OTROMUNDO_PROFILES (app-planner.js); si un perfil no define 'tortuosity' se usa 1,40. Si el planificador
// tiene activo un perfil que no está en el selector (p. ej. 'manual-straight'), el modal lo añade como opción temporal.
// ------------------------------------------------------------------

// Gestor de rutas circulares. Se expone como window.CircularRouteManager (final del archivo).
class CircularRouteManager {
    // constructor(planner): guarda el planificador y los valores iniciales del modal:
    //   currentAngle ..... rumbo elegido en el radar, en grados (0 = Norte, sentido horario).
    //   currentDist ...... distancia objetivo del bucle, en km.
    //   currentProfile ... perfil BRouter (empieza con el del planificador).
    //   activePoint ...... punto de inicio elegido en el mapa.
    //   isSelectingStart . true mientras se espera que el usuario toque el mapa (lo consulta app-planner.js).
    // NOTA: RoutePlanner no define 'map' (el mapa es window.map), por eso se usa window.map como respaldo.
    // Este archivo no utiliza this.map actualmente.
    constructor(planner) {
        this.planner = planner;
        this.map = planner.map || window.map;
        this.activePoint = null;
        this.modalElement = null;
        this.currentAngle = 0;
        this.currentDist = 15;
        this.currentProfile = planner.profile || 'hiking-mountain';
        this.isSelectingStart = false;
        this.numWaypoints = 4; // puntos de paso (3, 4 o 5), sin contar inicio y fin

        this.initUI();
    }

    // initUI(): crea el modal (HTML en una plantilla), lo añade al <body> y registra sus eventos.
    initUI() {
        // HTML del modal, de arriba abajo: título con botón de cerrar, radar con aguja y puntos cardinales,
        // etiqueta de rumbo y distancia, deslizador de distancia (5-200 km), selector de perfil y botón 'Generar'.
        // Si se cambia un id aquí hay que cambiarlo también en setupEvents().
        const modalHTML = `
        <div id="circular-route-modal" style="position: fixed; inset: 0; background: rgba(0, 0, 0, 0.25); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); z-index: 30000; display: none; align-items: center; justify-content: center; padding: 16px; pointer-events: auto;">
            <div style="background: rgba(18, 18, 20, 0.72); backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px); border: 1.5px solid rgba(0, 229, 255, 0.5); border-radius: 20px; padding: 18px 20px; width: 100%; max-width: 330px; box-shadow: 0 12px 32px rgba(0,0,0,0.6); display: flex; flex-direction: column; align-items: center; gap: 14px; color: #fff; font-family: sans-serif;">
                
                <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
                    <div style="font-size: 0.95rem; font-weight: bold; color: #00e5ff; display: flex; align-items: center; gap: 8px;">
                        <img src="./ui-icons/fi-rr-rotate-right.svg" width="18" height="18" style="filter: brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg);" alt="Circular">
                        Configurar Ruta Circular
                    </div>
                    <button id="btn-close-circular-modal" style="background: rgba(255,255,255,0.1); border: none; color: #fff; width: 26px; height: 26px; border-radius: 50%; font-size: 1rem; cursor: pointer; display: flex; align-items: center; justify-content: center;">✕</button>
                </div>

                <!-- Radar Sonar Interactivo con Puntos Cardinales (N, S, E, O) -->
                <div id="radar-wheel" style="position: relative; width: 160px; height: 160px; background: radial-gradient(circle, rgba(0, 229, 255, 0.15) 0%, rgba(10, 30, 35, 0.75) 100%); border: 2px solid #00e5ff; border-radius: 50%; box-shadow: inset 0 0 15px rgba(0, 229, 255, 0.35), 0 0 12px rgba(0, 229, 255, 0.25); cursor: pointer; overflow: hidden; touch-action: none; user-select: none;">
                    <div style="position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 100px; height: 100px; border: 1px dashed rgba(0, 229, 255, 0.35); border-radius: 50%; pointer-events: none;"></div>
                    <div style="position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 50px; height: 50px; border: 1px dashed rgba(0, 229, 255, 0.35); border-radius: 50%; pointer-events: none;"></div>
                    <div style="position: absolute; top: 50%; left: 0; width: 100%; height: 1px; background: rgba(0, 229, 255, 0.25); pointer-events: none;"></div>
                    <div style="position: absolute; top: 0; left: 50%; width: 1px; height: 100%; background: rgba(0, 229, 255, 0.25); pointer-events: none;"></div>
                    
                    <!-- Puntos Cardinales -->
                    <span style="position: absolute; top: 4px; left: 50%; transform: translateX(-50%); font-size: 0.65rem; font-weight: bold; color: #00e5ff; text-shadow: 0 0 4px #121212; pointer-events: none;">N</span>
                    <span style="position: absolute; bottom: 4px; left: 50%; transform: translateX(-50%); font-size: 0.65rem; font-weight: bold; color: rgba(255,255,255,0.7); pointer-events: none;">S</span>
                    <span style="position: absolute; top: 50%; right: 6px; transform: translateY(-50%); font-size: 0.65rem; font-weight: bold; color: rgba(255,255,255,0.7); pointer-events: none;">E</span>
                    <span style="position: absolute; top: 50%; left: 6px; transform: translateY(-50%); font-size: 0.65rem; font-weight: bold; color: rgba(255,255,255,0.7); pointer-events: none;">O</span>

                    <!-- Aguja Directriz -->
                    <div id="radar-needle" style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; transform-origin: center; pointer-events: none; transition: transform 0.05s linear;">
                        <div style="position: absolute; top: 6px; left: 50%; width: 2px; height: 74px; background: #ffffff; transform: translateX(-50%); box-shadow: 0 0 8px #ffffff;"></div>
                    </div>

                    <!-- Centro (Origen) -->
                    <div style="position: absolute; top: 50%; left: 50%; width: 8px; height: 8px; background: #00e5ff; border-radius: 50%; transform: translate(-50%, -50%); box-shadow: 0 0 8px #00e5ff; pointer-events: none;"></div>
                </div>

                <!-- Badge de Rumbo -->
                <div id="radar-info" style="background: rgba(18, 18, 20, 0.85); border: 1px solid #00e5ff; color: #00e5ff; font-size: 0.72rem; font-weight: bold; padding: 4px 10px; border-radius: 6px; text-align: center; width: 100%;">
                    Rumbo: 0° (Norte) | 15 km
                </div>

                <!-- Deslizador de Distancia Ampliado a 200 km -->
                <div style="width: 100%; display: flex; flex-direction: column; gap: 4px;">
                    <div style="display: flex; justify-content: space-between; font-size: 0.78rem; color: #ddd; font-weight: 500;">
                        <span>Distancia objetivo:</span>
                        <strong id="dist-value" style="color: #00e5ff;">15 km</strong>
                    </div>
                    <input type="range" id="loop-distance-slider" min="5" max="200" value="15" step="1" style="width: 100%; accent-color: #00e5ff; cursor: pointer;">
                </div>

                <!-- Puntos de referencia -->
                <div style="width: 100%; display: flex; flex-direction: column; gap: 4px;">
                    <label style="font-size: 0.78rem; color: #ddd; font-weight: 500;">Puntos de referencia:</label>
                    <select id="loop-points-select" style="width: 100%; background: rgba(18, 18, 20, 0.85); color: #fff; border: 1px solid rgba(0,229,255,0.4); padding: 7px; border-radius: 8px; font-size: 0.8rem; outline: none;">
                        <option value="3">3 puntos · más libre y natural</option>
                        <option value="4" selected>4 puntos · equilibrado</option>
                        <option value="5">5 puntos · más circular</option>
                    </select>
                </div>

                <!-- Selector de Perfil Sincronizado -->
                <div style="width: 100%; display: flex; flex-direction: column; gap: 4px;">
                    <label style="font-size: 0.78rem; color: #ddd; font-weight: 500;">Perfil de enrutamiento:</label>
                    <select id="loop-profile-select" style="width: 100%; background: rgba(18, 18, 20, 0.85); color: #fff; border: 1px solid rgba(0,229,255,0.4); padding: 7px; border-radius: 8px; font-size: 0.8rem; outline: none;"></select>
                </div>

                <!-- Botón Generar -->
                <button id="btn-execute-loop" style="width: 100%; background: #00e5ff; color: #121212; border: none; padding: 10px; border-radius: 10px; font-weight: bold; font-size: 0.85rem; cursor: pointer; margin-top: 4px; box-shadow: 0 4px 12px rgba(0, 229, 255, 0.3);">
                    Generar Bucle Circular
                </button>

            </div>
        </div>`;

        // Se inserta el modal al final del <body> (oculto hasta que se necesite).
        document.body.insertAdjacentHTML('beforeend', modalHTML);
        this.modalElement = document.getElementById('circular-route-modal');
        this.setupEvents();
    }

    // setupEvents(): conecta el radar, el deslizador, el selector de perfil y los botones del modal.
    setupEvents() {
        const radarWheel = document.getElementById('radar-wheel');
        const radarNeedle = document.getElementById('radar-needle');
        const radarInfo = document.getElementById('radar-info');
        const distSlider = document.getElementById('loop-distance-slider');
        const distValueLabel = document.getElementById('dist-value');
        const profileSelect = document.getElementById('loop-profile-select');
        this.fillProfileOptions(profileSelect);

        // Radar: al pulsar o arrastrar sobre la rueda se calcula el ángulo respecto al centro y se gira la aguja.
        // setPointerCapture envía todos los eventos del puntero a la propia rueda mientras dura el arrastre, aunque el
        // dedo salga de ella (sin listeners globales en window).
        let isDragging = false;
        const updateRadar = (clientX, clientY) => {
            const rect = radarWheel.getBoundingClientRect();
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            const dx = clientX - centerX;
            const dy = clientY - centerY;

            // atan2(dx, -dy) da el ángulo con 0° = arriba (Norte), creciente en sentido horario.
            let rad = Math.atan2(dx, -dy);
            let deg = rad * (180 / Math.PI);
            if (deg < 0) deg += 360;

            this.currentAngle = Math.round(deg);
            radarNeedle.style.transform = `rotate(${this.currentAngle}deg)`;
            this.updateInfoText(radarInfo);
        };

        const endDrag = (e) => {
            isDragging = false;
            try { if (radarWheel.hasPointerCapture && radarWheel.hasPointerCapture(e.pointerId)) radarWheel.releasePointerCapture(e.pointerId); } catch (_) { /* ya liberado */ }
        };
        radarWheel.addEventListener('pointerdown', (e) => {
            isDragging = true;
            try { radarWheel.setPointerCapture(e.pointerId); } catch (_) { /* sin captura: el arrastre sigue dentro de la rueda */ }
            updateRadar(e.clientX, e.clientY);
        });
        radarWheel.addEventListener('pointermove', (e) => { if (!isDragging) return; updateRadar(e.clientX, e.clientY); });
        radarWheel.addEventListener('pointerup', endDrag);
        radarWheel.addEventListener('pointercancel', endDrag);
        radarWheel.addEventListener('lostpointercapture', () => { isDragging = false; });

        // Deslizador de distancia: actualiza la distancia objetivo y los textos.
        distSlider.addEventListener('input', (e) => {
            this.currentDist = parseFloat(e.target.value);
            distValueLabel.innerText = `${this.currentDist} km`;
            this.updateInfoText(radarInfo);
        });

        document.getElementById('loop-points-select').addEventListener('change', (e) => {
            this.numWaypoints = parseInt(e.target.value, 10) || 4;
        });

        // Cambiar el perfil en el modal lo cambia también en toda la aplicación (syncProfileWithApp).
        profileSelect.addEventListener('change', (e) => {
            this.syncProfileWithApp(e.target.value);
        });

        // Cerrar el modal con la ✕ (no genera nada).
        document.getElementById('btn-close-circular-modal').addEventListener('click', () => {
            this.modalElement.style.display = 'none';
        });

        // 'Generar Bucle Circular': cierra el modal y lanza el cálculo.
        document.getElementById('btn-execute-loop').addEventListener('click', () => {
            this.modalElement.style.display = 'none';
            this.generateCircularRoute();
        });
    }

    // Rellena el selector con los perfiles del registro central (RoutePlanner.getProfileGroups). Se omite 'Manual'
    // (punto a punto): una ruta circular necesita enrutado real para calibrar la distancia.
    fillProfileOptions(select) {
        if (!select) return;
        const groups = (this.planner && typeof this.planner.getProfileGroups === 'function') ? this.planner.getProfileGroups() : [];
        select.innerHTML = '';
        groups.forEach(g => {
            const og = document.createElement('optgroup');
            og.label = g.label;
            g.options.filter(o => o.value !== 'manual-straight').forEach(o => {
                const opt = document.createElement('option');
                opt.value = o.value;
                opt.textContent = o.label;
                og.appendChild(opt);
            });
            if (og.children.length) select.appendChild(og);
        });
        if (!select.options.length) {
            [['hiking-mountain', 'Senderismo'], ['trekking', 'Trekking'], ['mtb', 'MTB'], ['gravel', 'Gravel'], ['fastbike', 'Carretera']]
                .forEach(([v, l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; select.appendChild(o); });
        }
    }

    // Aplica el perfil elegido al planificador (perfil por defecto + franja de estado) y marca el radio
    // correspondiente en la ventana de perfiles. No cambia el perfil de los tramos ya existentes.
    syncProfileWithApp(newProfile) {
        this.currentProfile = newProfile;
        if (this.planner) {
            this.planner.profile = newProfile;
            this.planner.updateDefaultProfileStatus();

            const mainRadio = document.querySelector(`input[name="brouter-profile"][value="${newProfile}"]`);
            if (mainRadio) {
                mainRadio.checked = true;
            }
        }
    }

    // Al abrir el modal, pone en el selector el perfil que tenga ahora el planificador.
    // Si ese perfil no está en la lista del modal, se añade como opción temporal.
    syncModalSelectWithApp() {
        const profileSelect = document.getElementById('loop-profile-select');
        if (this.planner && profileSelect) {
            this.currentProfile = this.planner.profile || 'hiking-mountain';

            // Si el perfil del planificador no está en la lista del modal (p. ej. 'trekking-steep'),
            // se añade una opción temporal para que el selector no quede en blanco. Se retira
            // la de una apertura anterior para no acumular opciones.
            profileSelect.querySelectorAll('option[data-extra="true"]').forEach(o => o.remove());
            const existsInList = Array.from(profileSelect.options).some(o => o.value === this.currentProfile);
            if (!existsInList) {
                const extra = document.createElement('option');
                extra.value = this.currentProfile;
                extra.textContent = this.currentProfile;
                extra.dataset.extra = "true";
                profileSelect.appendChild(extra);
            }

            profileSelect.value = this.currentProfile;
        }
    }

    // Actualiza el texto 'Rumbo: N° (punto cardinal) | X km' con 8 sectores de 45°.
    updateInfoText(badgeElement) {
        let cardinal = "Norte";
        const a = this.currentAngle;
        if (a > 22.5 && a <= 67.5) cardinal = "NE";
        else if (a > 67.5 && a <= 112.5) cardinal = "Este";
        else if (a > 112.5 && a <= 157.5) cardinal = "SE";
        else if (a > 157.5 && a <= 202.5) cardinal = "Sur";
        else if (a > 202.5 && a <= 247.5) cardinal = "SO";
        else if (a > 247.5 && a <= 292.5) cardinal = "Oeste";
        else if (a > 292.5 && a <= 337.5) cardinal = "NO";

        badgeElement.innerText = `Rumbo: ${a}° (${cardinal}) | ${this.currentDist} km`;
    }

    // Inicia la selección del origen: cierra el panel de opciones y activa isSelectingStart.
    // El siguiente toque en el mapa (o '+', o Espacio) llega a handleMapClick().
    startSelection() {
        document.getElementById('side-panel-planner-options')?.classList.remove('active');
        // La tarjeta vive ahora en el panel de perfiles: se cierra con su propio botón ✕ para que se cancele igual que siempre
        // (la pestaña y el perfil sin validar vuelven a lo aplicado).
        const prof = document.getElementById('side-panel-profiles');
        if (prof && prof.classList.contains('active')) document.getElementById('btn-close-profiles-drawer')?.click();
        this.planner.showToast("Pulsa + o toca en el mapa para el origen del bucle");
        this.isSelectingStart = true;
    }

    // Recibe el punto elegido (objeto {lng, lat} de MapLibre). Si no se estaba seleccionando,
    // devuelve false para que el planificador trate el clic con normalidad; si sí, abre el modal.
    handleMapClick(lngLat) {
        if (!this.isSelectingStart) return false;
        this.isSelectingStart = false;
        this.activePoint = lngLat;
        
        this.syncModalSelectWithApp();
        
        this.modalElement.style.display = 'flex';
        return true;
    }

    // Calcula el punto de destino partiendo de unas coordenadas, una distancia (km) y un rumbo (°),
    // sobre una esfera de radio 6371 km (fórmula del destino ortodrómico). Devuelve [lng, lat].
    computeDestinationPoint(startLng, startLat, distanceKm, bearingDeg) {
        const R = 6371;
        const radLat = (startLat * Math.PI) / 180;
        const radLng = (startLng * Math.PI) / 180;
        const radBearing = (bearingDeg * Math.PI) / 180;
        const dDivR = distanceKm / R;

        const destLat = Math.asin(
            Math.sin(radLat) * Math.cos(dDivR) +
            Math.cos(radLat) * Math.sin(dDivR) * Math.cos(radBearing)
        );

        const destLng = radLng + Math.atan2(
            Math.sin(radBearing) * Math.sin(dDivR) * Math.cos(radLat),
            Math.cos(dDivR) - Math.sin(radLat) * Math.sin(destLat)
        );

        return [ (destLng * 180) / Math.PI, (destLat * 180) / Math.PI ];
    }

    // Genera los puntos de paso perimetrales para un radio dado en km.
    // Método: se coloca el centro de un círculo a 'radiusKm' del inicio en la dirección elegida, de modo que el
    // inicio quede sobre el círculo; luego se reparten 'numWaypoints' puntos más en el resto del perímetro
    // (numWaypoints + 1 puntos en total, equiespaciados). Devuelve { center, angles }, donde 'angles' son los
    // rumbos (desde el centro) de cada punto de paso.
    buildLoopGeometry(startLng, startLat, radiusKm) {
        const center = this.computeDestinationPoint(startLng, startLat, radiusKm, this.currentAngle);
        const initialAngleFromCenter = (this.currentAngle + 180) % 360;
        const n = this.numWaypoints;
        const stepAngle = 360 / (n + 1);
        const angles = [];
        for (let i = 1; i <= n; i++) angles.push((initialAngleFromCenter + i * stepAngle) % 360);
        return { center, angles };
    }

    // Punto de paso 'i' con variación opcional: rScale (multiplica el radio) y dAng (grados de giro).
    loopPoint(geo, radiusKm, i, rScale = 1, dAng = 0) {
        return this.computeDestinationPoint(geo.center[0], geo.center[1], radiusKm * rScale, (geo.angles[i] + dAng + 360) % 360);
    }

    // Puntos de paso sin ajustar (círculo teórico).
    buildLoopWaypoints(startLng, startLat, radiusKm) {
        const geo = this.buildLoopGeometry(startLng, startLat, radiusKm);
        return geo.angles.map((_, i) => this.loopPoint(geo, radiusKm, i));
    }

    // Ajusta los puntos de paso a la vía SIN peticiones extra: BRouter ya ajusta cada punto a su vía más cercana al
    // medir, así que la propia traza medida dice dónde cae cada uno. Cada punto se sustituye por el punto de la traza más
    // cercano si está a menos de SNAP_ACCEPT_M; si queda más lejos se deja tal cual. Se descartan los puntos que
    // acaban a menos de MIN_SEP_M del anterior (o del inicio). Devuelve { waypoints, dropped }.
    refineWaypointsWithTrace(startPt, waypoints, trace) {
        // La traza medida prueba que el punto es enrutable: se acepta el vértice más cercano hasta SNAP_ACCEPT_M (si no, un
        // punto lejos de toda vía acababa fuera de ruta y su tramo salía como un 'pico' o sin calcular). Los vértices se buscan
        // EN ORDEN (cada punto después del anterior), para que un bucle que vuelve al inicio no confunda el principio con el final.
        const SNAP_ACCEPT_M = 1000, MIN_SEP_M = 250;
        let from = 0;
        const near = (wp) => {
            let best = null, bi = from;
            for (let k = from; k < trace.length; k++) {
                const c = trace[k];
                const d = this.planner.haversine(wp[1], wp[0], c[1], c[0]);
                if (!best || d < best.d) { best = { c, d }; bi = k; }
            }
            if (best && best.d <= SNAP_ACCEPT_M) { from = bi; return [best.c[0], best.c[1]]; }
            return wp;
        };
        const refined = Array.isArray(trace) && trace.length > 1 ? waypoints.map(near) : waypoints.slice();
        const kept = [];
        let dropped = 0, prev = startPt;
        for (const c of refined) {
            if (this.planner.haversine(prev[1], prev[0], c[1], c[0]) < MIN_SEP_M) { dropped++; continue; }
            kept.push(c);
            prev = c;
        }
        return { waypoints: kept, dropped };
    }

    // Consulta rápida al motor de rutas para medir la distancia real del bucle propuesto
    // Pide la ruta inicio -> puntos -> inicio y devuelve { km, trace } (longitud en km y traza calculada), o null si falla.
    // Usa planner.brouterUrl() y planner.fetchBRouterJson() (cliente único de BRouter).
    async measureLoopDistanceKm(startPt, waypoints, profile) {
        const allPts = [startPt, ...waypoints, startPt];
        const lonlatsStr = allPts.map(p => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join('|');
        try {
            // Mismo cliente que el planificador: cola de concurrencia y reintento ante 403/429. Sin giros: solo se mide la longitud.
            const data = await this.planner.fetchBRouterJson(this.planner.brouterUrl(lonlatsStr, profile, 0, { turns: false }));
            const feature = data?.features?.[0];
            if (!feature) return null;

            const props = feature.properties || {};
            let totalDistM = parseFloat(props['track-length'] || props.distance || 0);

            if (totalDistM === 0 && feature.geometry?.coordinates) {
                const coords = feature.geometry.coordinates;
                for (let i = 0; i < coords.length - 1; i++) {
                    totalDistM += this.planner.haversine(coords[i][1], coords[i][0], coords[i + 1][1], coords[i + 1][0]);
                }
            }
            return { km: totalDistM / 1000, trace: feature.geometry?.coordinates || [] };
        } catch (e) {
            return null;
        }
    }

    // generateCircularRoute(): calcula el bucle y lo carga en el planificador.
    // Calibración en 3 pasos: (1) radio inicial a partir de la distancia objetivo y un factor de sinuosidad
    // según el perfil, (2) hasta 2 ajustes midiendo la distancia real con BRouter (con una medición final de
    // comprobación), (3) añadir los puntos.
    // Envoltorio con protección: si ya hay un bucle generándose, ignora una segunda petición.
    async generateCircularRoute() {
        if (this.isGenerating) return;
        this.isGenerating = true;
        try {
            await this._buildAndLoadLoop();
        } finally {
            this.isGenerating = false;
        }
    }

    // Lógica real del cálculo (descrita arriba): calibra el radio y carga los puntos en el planificador.
    async _buildAndLoadLoop() {
        if (!this.activePoint) return;
        
        this.syncProfileWithApp(this.currentProfile);
        this.planner.showToast("Calibrando ruta circular...");

        // El punto puede llegar como {lng, lat} (clic en el mapa) o como [lng, lat] (botón '+' / teclado).
        const startLng = this.activePoint.lng !== undefined ? this.activePoint.lng : this.activePoint[0];
        const startLat = this.activePoint.lat !== undefined ? this.activePoint.lat : this.activePoint[1];
        const startPt = [startLng, startLat];

        // 1. Factor de sinuosidad inicial según el perfil (caminos reales vs línea recta).
        // La sinuosidad sale del registro central (OTROMUNDO_PROFILES.tortuosity); si el perfil no la define se usa 1,40.
        const initialFactor = window.OTROMUNDO_PROFILES ? window.OTROMUNDO_PROFILES.tortuosity(this.currentProfile, 1.40) : 1.40;

        // Radio inicial: perímetro del polígono de (n+1) lados inscrito en el círculo = (n+1)*2*r*sin(pi/(n+1)),
        // dividido por la sinuosidad. Con pocos puntos el perímetro es menor que el del círculo, por eso se corrige.
        const sides = this.numWaypoints + 1;
        const perimPerRadius = sides * 2 * Math.sin(Math.PI / sides);
        let radiusKm = (this.currentDist / perimPerRadius) / initialFactor;

        // 2. Calibración iterativa con los puntos YA AJUSTADOS a vía: hasta 3 mediciones y 2 ajustes de radio.
        // Se guarda la mejor opción medida (la más cercana a la distancia pedida) y es la que se carga.
        let best = null;
        for (let attempt = 0; attempt < 3; attempt++) {
            const geo = this.buildLoopGeometry(startLng, startLat, radiusKm);
            const rawWaypoints = geo.angles.map((_, i) => this.loopPoint(geo, radiusKm, i));
            const measured = await this.measureLoopDistanceKm(startPt, rawWaypoints, this.currentProfile);
            // Si el servidor no responde o no da distancia, se deja de calibrar y se usa la mejor opción medida
            // (o los puntos de esta vuelta si ninguna medición funcionó).
            if (!measured || !(measured.km > 0)) {
                if (!best) best = { radiusKm, waypoints: rawWaypoints, trace: null, err: Infinity };
                break;
            }

            const actualDistKm = measured.km;
            const ratio = actualDistKm / this.currentDist;
            const err = Math.abs(ratio - 1);
            if (!best || err < best.err) best = { radiusKm, waypoints: rawWaypoints, trace: measured.trace, err };

            // Dentro del margen aceptable (-10% a +8%) se da por bueno
            if (ratio >= 0.90 && ratio <= 1.08) break;
            if (attempt === 2) break;

            // Se corrige el radio proporcionalmente a lo que se desvió; el 0,96 lo deja algo por debajo del límite.
            radiusKm = radiusKm * (this.currentDist / actualDistKm) * 0.96;
        }
        // Puntos finales: los de la mejor medición, pegados a la traza que se midió (sin peticiones extra)
        const refined = this.refineWaypointsWithTrace(startPt, best.waypoints, best.trace);
        best.waypoints = refined.waypoints;
        best.dropped = refined.dropped;
        const waypoints = best.waypoints;
        if (best.dropped) this.planner.showToast(`${best.dropped} punto(s) de paso descartado(s) por quedar muy cerca de otro`);

        // 3. Aplicar los puntos calibrados al planificador
        // Se vacía el planificador y se añaden los puntos: Inicio, Vía 1-4 y Fin (igual que el inicio).
        // planner.addPoint pinta el punto al instante (no consulta al servidor); se espera con 'await' por si en el futuro
        // fuera asíncrona, y así los puntos se añaden siempre en orden. Se pasa { skipRouteCalc: true } para que
        // el planificador NO calcule la ruta tras cada punto; al terminar se calcula una sola vez con todos.
        this.planner.clearAllPoints();
        this.planner.profile = this.currentProfile;
        this.planner.updateDefaultProfileStatus();

        await this.planner.addPoint(startPt, "Inicio", { skipRouteCalc: true });

        for (let idx = 0; idx < waypoints.length; idx++) {
            await this.planner.addPoint(waypoints[idx], `Vía ${idx + 1}`, { skipRouteCalc: true });
        }

        await this.planner.addPoint(startPt, "Fin", { skipRouteCalc: true });

        // Único cálculo de la ruta, con todos los puntos ya colocados.
        if (typeof this.planner.calcularRutaBRouter === 'function') {
            await this.planner.calcularRutaBRouter();
        }
    }
}

// Se expone globalmente para que app-planner.js pueda crearlo.
window.CircularRouteManager = CircularRouteManager;