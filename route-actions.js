// ==========================================
// MÓDULO DEDICADO: ACCIONES RÁPIDAS DE RUTA
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este módulo añade la pestaña "Acciones" dentro del panel lateral de gestión de
// ruta ('#side-panel-points-list') y proporciona 4 operaciones rápidas sobre la ruta:
//   1. Viaje de ida y vuelta (makeRoundTrip):
//        - Modo "same-path": duplica los puntos anteriores en orden inverso para volver por el mismo camino.
//        - Modo "end-to-start": añade el punto inicial al final para cerrar el bucle directamente.
//   2. Invertir sentido de la ruta (reverseRoute): invierte puntos, tramos y coordenadas y recalcula.
//   5. Zonas a evitar (renderAvoidCard): tarjeta que usa window.AvoidZones (avoid-zones.js): dibujar círculo o lazo, lista,
//        interruptor y «Borrar todas»; cada zona se puede renombrar y editar (mover / cambiar radio o vértices). Las zonas se envían a BRouter y a ORS; GraphHopper (plan gratuito) no puede esquivarlas
//        (se avisa) y, con cualquier motor, se avisa si la ruta calculada cruza una zona.
//   0. Nombre de la ruta (planner.routeName / isCustomRouteName): lo escribe el usuario en la tarjeta superior;
//        los nombres automáticos entran por planner.setAutoRouteName(nombre) y nunca pisan uno manual.
//   3. Ocultar puntos intermedios (toggleIntermediatePoints): oculta visualmente en el mapa los
//      marcadores intermedios (índices 1 .. N-2) dejando visibles solo inicio y final.
//   4. Eliminar puntos intermedios (removeIntermediateKeepGeometry): reduce 'planner.points' a
//      [inicio, fin] conservando intactas la geometría ya calculada, estadísticas e indicaciones
//      de voz/giro sin volver a consultar BRouter. Es "Unir todos" (planner.mergeSegments): deja un único
//      tramo fijado (locked); con perfiles distintos pide cuál asignar; se puede deshacer 8 s.
//      Los tramos fijados (ver app-planner.js, 'Tramos unidos y fijados') se respetan en Invertir sentido
//      (se intercambian lockedFrom/lockedTo) y en Ida y vuelta "Mismo camino" (la vuelta hereda la traza invertida).
//
// Flujo de funcionamiento:
//   1. Instanciado desde 'app-planner.js' pasando la referencia al planificador ('new RouteActionsManager(this)')
//      y arrancado con 'init()'.
//   2. injectTabButton() añade '#tab-btn-actions' junto a '#tab-btn-points' y '#tab-btn-segments'.
//   3. patchPlannerMethods() se suscribe a los eventos 'points:changed' (reaplica la ocultación de marcadores
//      intermedios y cancela una unión pendiente que ya no es válida) y 'route:cleared' (restablece el filtro y la unión pendiente), y envuelve
//      'planner.renderActiveDrawerTab' (para delegar el renderizado cuando 'planner.activeTab === "actions"').
//
// Dependencias externas:
//   - window.AvoidZones (avoid-zones.js, opcional: sin él la tarjeta de zonas no se pinta).
//   - planner (instancia de RoutePlanner en app-planner.js):
//       * Propiedades: points, segments, markers, activeTab.
//       * Métodos: on (bus de eventos), syncSegmentsArray, refreshAutoPointNames, refreshPointsOutOfRangeState
//         (opcional), renderMarkers, renderActiveDrawerTab, showToast, calcularRutaBRouter, isSegmentLocked,
//         getRangeProfiles, getDominantProfile, getProfileLabel, mergeSegments, buildMergeUndoBar (opcional).
//   - HTML (index.html): '#tab-btn-points', '#tab-btn-segments', '#planner-points-items-container',
//     '#planner-points-count'. Las pestañas de otros módulos deben llamarse '#tab-btn-*' para que se
//     desmarquen al activar Acciones.
//
// Puntos críticos / detalles técnicos:
//   - Interacción con 'poi-manager.js': tanto este módulo como 'PoiManager' inyectan botones
//     en la barra de pestañas de '#side-panel-points-list' y envuelven 'renderActiveDrawerTab';
//     al hacer clic en Puntos o Segmentos se resetean los estilos de los botones propios.
//   - Zonas a evitar: el dibujo vive en avoid-zones.js; esta tarjeta solo lo dispara y lista (se repinta con AvoidZones.onChange).
//   - Preservación de indicaciones (removeIntermediateKeepGeometry): las indicaciones de giro se desplazan
//     al unir tramos (planner.getMergeBlock) para no perder la guía giro a giro ni el perfil altimétrico.
// ------------------------------------------------------------------

class RouteActionsManager {
    // ------------------------------------------------------------------
    // SECCIÓN A: Constructor, inicialización y parches sobre RoutePlanner
    //   planner ................ referencia a la instancia principal de RoutePlanner.
    //   hideIntermediatePoints . estado del filtro visual de marcadores intermedios (true/false).
    //   roundTripMode .......... modo activo para ida y vuelta: "same-path" | "end-to-start".
    // ------------------------------------------------------------------
    constructor(planner) {
        this.planner = planner;
        this.hideIntermediatePoints = false;
        this.roundTripMode = "same-path"; // "same-path" | "end-to-start"
        this.pendingMergeAll = false;      // true = "Eliminar puntos intermedios" espera que se elija el perfil del tramo unido
    }

    // init(): punto de entrada llamado desde RoutePlanner. Inyecta la pestaña y enlaza métodos.
    init() {
        if (!this.planner) return;
        const p = this.planner;
        // Nombre de la ruta (lo lee exporter.js al descargar): routeName vacío = nombre por defecto de siempre.
        if (typeof p.routeName !== "string") p.routeName = "";
        if (typeof p.isCustomRouteName !== "boolean") p.isCustomRouteName = false;
        // Para nombres automáticos (ruta importada, Waymarked Trails, resultado de Nominatim):
        // no pisa nunca un nombre escrito a mano. Si app-planner.js ya define uno propio, se respeta.
        if (typeof p.setAutoRouteName !== "function") {
            p.setAutoRouteName = (name) => {
                if (p.isCustomRouteName) return false;
                p.routeName = String(name || "").trim();
                if (p.activeTab === "actions") this.renderActionsDrawer();
                return true;
            };
        }
        this.injectTabButton();
        this.patchPlannerMethods();
    }

    // Añade el botón '#tab-btn-actions' en la barra superior del cajón de Puntos/Segmentos
    // y sincroniza el resaltado activo (fondo cian #00e5ff) entre las pestañas.
    injectTabButton() {
        const pointsTab = document.getElementById("tab-btn-points");
        const segmentsTab = document.getElementById("tab-btn-segments");
        if (!pointsTab || !segmentsTab || !pointsTab.parentElement) return;

        if (document.getElementById("tab-btn-actions")) return;

        const actionsTab = document.createElement("button");
        actionsTab.id = "tab-btn-actions";
        actionsTab.type = "button";
        actionsTab.innerText = "Acciones";
        actionsTab.style.cssText = segmentsTab.style.cssText;
        actionsTab.style.background = "transparent";
        actionsTab.style.color = "#aaa";

        segmentsTab.parentElement.appendChild(actionsTab);

        // Resetea TODAS las pestañas hermanas (#tab-btn-*), también las de otros módulos como PoiManager.
        const resetTabStyles = () => {
            const bar = actionsTab.parentElement || segmentsTab.parentElement;
            const tabs = bar ? Array.from(bar.querySelectorAll('[id^="tab-btn-"]')) : [];
            [pointsTab, segmentsTab, actionsTab, ...tabs].forEach(btn => {
                btn.style.background = "transparent";
                btn.style.color = "#aaa";
            });
        };

        // Si se pulsa cualquier otra pestaña (la de POIs, por ejemplo), Acciones deja de verse activa.
        actionsTab.parentElement.addEventListener("click", (e) => {
            const btn = e.target && e.target.closest ? e.target.closest("button") : null;
            if (btn && btn !== actionsTab && /^tab-btn-/.test(btn.id || "")) {
                actionsTab.style.background = "transparent";
                actionsTab.style.color = "#aaa";
            }
        });

        pointsTab.addEventListener("click", () => {
            resetTabStyles();
            pointsTab.style.background = "#00e5ff";
            pointsTab.style.color = "#121212";
        });

        segmentsTab.addEventListener("click", () => {
            resetTabStyles();
            segmentsTab.style.background = "#00e5ff";
            segmentsTab.style.color = "#121212";
        });

        actionsTab.addEventListener("click", () => {
            this.planner.activeTab = "actions";
            resetTabStyles();
            actionsTab.style.background = "#00e5ff";
            actionsTab.style.color = "#121212";
            this.renderActionsDrawer();
        });
    }

    // Se engancha a RoutePlanner para:
    //   1. Mantener ocultos los marcadores intermedios cada vez que el mapa redibuja pines (evento 'points:changed').
    //   2. Dibujar el contenido de "Acciones" cuando la pestaña activa sea "actions" (envuelve renderActiveDrawerTab).
    patchPlannerMethods() {
        const p = this.planner;

        // Marcadores repintados: se reaplica la ocultación de los intermedios (evento del bus de RoutePlanner).
        p.on("points:changed", () => {
            this.applyIntermediateVisibility();
            this._syncPendingMerge();
        });

        // Al borrar toda la planificación se restablece el filtro: si no, los puntos de la ruta nueva nacían ocultos
        // sin que el usuario lo supiera (el interruptor solo se ve dentro de la pestaña Acciones).
        p.on("route:cleared", (info) => {
            const wasPending = this.pendingMergeAll;
            this.pendingMergeAll = false; // sin ruta no hay perfiles que elegir
            const isClearAll = !!info && info.reason === "clearAll";
            if (isClearAll) {
                this.hideIntermediatePoints = false;
                p.routeName = "";
                p.isCustomRouteName = false;
            }
            if ((isClearAll || wasPending) && p.activeTab === "actions") this.renderActionsDrawer();
        });

        // Las zonas a evitar cambian (dibujar, borrar, cruce detectado): se repinta la pestaña si está abierta.
        if (window.AvoidZones && typeof window.AvoidZones.onChange === "function") {
            window.AvoidZones.onChange((kind) => { if (kind !== "rename" && p.activeTab === "actions") this.renderActionsDrawer(); });
        }

        const originalRenderTab = p.renderActiveDrawerTab.bind(p);
        p.renderActiveDrawerTab = (...args) => {
            if (p.activeTab === "actions") {
                this.renderActionsDrawer();
                return;
            }
            return originalRenderTab(...args);
        };
    }

    // Si hay una unión pendiente de elegir perfil y la ruta cambió (menos tramos, un solo perfil...),
    // la cancela para que la tarjeta de confirmación no reaparezca sola más tarde.
    _syncPendingMerge() {
        if (!this.pendingMergeAll) return;
        const p = this.planner;
        const last = (p.segments || []).length - 1;
        const valid = last >= 1 && typeof p.getRangeProfiles === "function" && p.getRangeProfiles(0, last).length > 1;
        if (!valid) this.pendingMergeAll = false;
        if (p.activeTab === "actions") this.renderActionsDrawer();
    }

    // ------------------------------------------------------------------
    // SECCIÓN B: Operaciones de transformación y visibilidad de ruta
    // ------------------------------------------------------------------
    // Recorre planner.markers y oculta (display: none) los marcadores con índice > 0 y < length - 1
    // cuando 'hideIntermediatePoints' está activado. No altera el array planner.points.
    applyIntermediateVisibility() {
        const markers = this.planner.markers || [];
        const points = this.planner.points || [];
        markers.forEach((marker, idx) => {
            const el = marker.getElement && marker.getElement();
            if (!el) return;
            // Un punto vinculado a un POI se dibuja con el icono del POI: su círculo numérico genérico debe seguir oculto
            // (poi-manager lo oculta al repintar; aquí no se le puede devolver 'flex').
            if (points[idx] && points[idx].linkedPoiId) { el.style.display = "none"; return; }
            const isIntermediate = idx > 0 && idx < markers.length - 1;
            el.style.display = (this.hideIntermediatePoints && isIntermediate) ? "none" : "flex";
        });
    }

    // Alterna entre mostrar todos los marcadores o solo inicio y final, refrescando mapa y tarjeta.
    toggleIntermediatePoints() {
        this.hideIntermediatePoints = !this.hideIntermediatePoints;
        this.applyIntermediateVisibility();
        this.planner.showToast(
            this.hideIntermediatePoints
                ? "Mostrando solo inicio y final"
                : "Mostrando todos los puntos"
        );
        if (this.planner.activeTab === "actions") {
            this.renderActionsDrawer();
        }
    }

    // Convierte la ruta actual en ida y vuelta según 'this.roundTripMode':
    //   - "end-to-start": añade al final una copia del primer punto (cierre directo).
    //   - "same-path": añade en orden inverso todos los puntos previos al destino (0 .. N-2).
    // Después sincroniza tramos, nombres automáticos, marcadores y lanza el cálculo en BRouter.
    makeRoundTrip() {
        const p = this.planner;
        if (!p.points || p.points.length < 2) {
            p.showToast("Añade al menos 2 puntos para ida y vuelta");
            return;
        }

        // Tramos unidos (fijados) antes de ampliar la ruta: la vuelta "mismo camino" los reutiliza invertidos
        // Solo se copian los fijados con datos completos; si alguno está incompleto, su vuelta se calcula normal
        // (la misma y única llamada a BRouter) en lugar de romper el proceso con la ruta ya modificada.
        const isUsableLocked = (sg) => !!sg && Array.isArray(sg.coordinates) && sg.coordinates.length > 1
            && Array.isArray(sg.lockedFrom) && sg.lockedFrom.length >= 2
            && Array.isArray(sg.lockedTo) && sg.lockedTo.length >= 2;
        const originalSegs = (p.segments || []).map((sg, i) =>
            (typeof p.isSegmentLocked === "function" && p.isSegmentLocked(i) && isUsableLocked(sg)) ? { ...sg } : null);
        const originalSegCount = Math.max(0, p.points.length - 1);

        if (this.roundTripMode === "end-to-start") {
            const firstPt = p.points[0];
            p.points = [
                ...p.points,
                {
                    coords: [...firstPt.coords],
                    name: "",
                    isCustomName: false
                }
            ];
        } else {
            const returnPoints = p.points.slice(0, -1).reverse().map((pt) => ({
                coords: [...pt.coords],
                name: "",
                isCustomName: false
            }));
            p.points = [...p.points, ...returnPoints];
        }

        p.syncSegmentsArray();

        // Vuelta por el mismo camino: el tramo de vuelta k es el espejo del tramo (N-1-k). Si el de ida estaba fijado,
        // el de vuelta hereda su traza invertida (si no, BRouter podría elegir otro sendero al regresar).
        if (this.roundTripMode !== "end-to-start") {
            for (let i = 0; i < originalSegCount; i++) {
                const src = originalSegs[i];
                if (!src) continue;
                const mirrorIdx = 2 * originalSegCount - 1 - i;
                if (!Array.isArray(p.segments) || mirrorIdx >= p.segments.length) continue;
                p.segments[mirrorIdx] = {
                    name: `Tramo ${mirrorIdx + 1}`,
                    color: src.color,
                    profile: src.profile,
                    coordinates: [...src.coordinates].reverse(),
                    voiceHints: [], // los índices de las indicaciones no valen al invertir la traza
                    travelTime: src.travelTime || 0,
                    merged: true,
                    locked: true,
                    lockedFrom: [src.lockedTo[0], src.lockedTo[1]],
                    lockedTo: [src.lockedFrom[0], src.lockedFrom[1]],
                    lockedProfile: src.profile
                };
            }
        }

        if (typeof p.refreshAutoPointNames === "function") {
            p.refreshAutoPointNames();
        }
        if (typeof p.refreshPointsOutOfRangeState === "function") p.refreshPointsOutOfRangeState();
        p.renderMarkers();
        p.renderActiveDrawerTab();
        p.showToast("Ruta de ida y vuelta generada");
        p.calcularRutaBRouter();
    }

    // Invierte el orden de 'planner.points' y de 'planner.segments' (renombrando como Tramo 1..N
    // e invirtiendo sus coordenadas), actualiza nombres/marcadores y recalcula en BRouter.
    reverseRoute() {
        const p = this.planner;
        if (!p.points || p.points.length < 2) {
            p.showToast("Se necesitan al menos 2 puntos para invertir");
            return;
        }

        p.points = [...p.points].reverse();
        if (Array.isArray(p.segments) && p.segments.length > 0) {
            p.segments = [...p.segments].reverse().map((seg, i) => {
                const out = {
                    ...seg,
                    name: `Tramo ${i + 1}`,
                    coordinates: Array.isArray(seg.coordinates) ? [...seg.coordinates].reverse() : seg.coordinates
                };
                // Un tramo unido sigue fijado en sentido contrario: se intercambian sus extremos.
                // Sus indicaciones de giro dejan de valer (los índices apuntan a la traza original).
                if (seg.locked && Array.isArray(seg.lockedFrom) && Array.isArray(seg.lockedTo)) {
                    out.lockedFrom = [...seg.lockedTo];
                    out.lockedTo = [...seg.lockedFrom];
                    out.voiceHints = [];
                }
                return out;
            });
        }

        if (typeof p.refreshAutoPointNames === "function") {
            p.refreshAutoPointNames();
        }
        if (typeof p.refreshPointsOutOfRangeState === "function") p.refreshPointsOutOfRangeState();
        p.renderMarkers();
        p.renderActiveDrawerTab();
        p.showToast("Sentido de la ruta invertido");
        p.calcularRutaBRouter();
    }

    // Elimina todos los puntos de paso dejando únicamente [origen, destino] y conserva la geometría ya calculada
    // (es "Unir todos" de la pestaña Segmentos): un único tramo fijado con la traza, estadísticas e indicaciones
    // actuales, sin consultar BRouter. Si los tramos tienen perfiles distintos se pide cuál asignar al tramo unido.
    // Se puede deshacer durante 8 s.
    removeIntermediateKeepGeometry(chosenProfile) {
        const p = this.planner;
        if (!p.points || p.points.length <= 2) {
            p.showToast("No hay puntos intermedios que eliminar");
            return;
        }
        const last = (p.segments || []).length - 1;
        if (last < 1) {
            p.showToast("No hay tramos que unir");
            return;
        }
        if (chosenProfile === undefined && p.getRangeProfiles(0, last).length > 1) {
            this.pendingMergeAll = true;
            this.renderActionsDrawer();
            return;
        }
        this.pendingMergeAll = false;
        p.mergeSegments(0, last, chosenProfile ? { profile: chosenProfile } : {});
        // Con éxito o sin él, la pestaña se repinta para reflejar el estado real (y la barra "Deshacer" si procede).
        if (p.activeTab === "actions") this.renderActionsDrawer();
    }

    // Tarjeta «Zonas a evitar» (usa window.AvoidZones). Dibujar cierra el cajón; al terminar se reabre en esta pestaña.
    // Tarjeta «Altitudes del DEM (Mapterhorn)»: interruptor del modo que unifica la fuente de altitud de toda la ruta
    // (planner.demMode / setDemMode, dem-elevation.js). Los tramos «Punto a punto» ya usan el DEM siempre.
    renderDemCard(container) {
        const pl = this.planner;
        if (!pl || typeof pl.setDemMode !== "function") return;
        const on = !!pl.demMode;
        const wrap = document.createElement("div");
        wrap.style.cssText = `
            display: flex; flex-direction: column; gap: 6px; box-sizing: border-box; width: 100%;
            background: ${on ? "rgba(0, 229, 255, 0.12)" : "rgba(255,255,255,0.04)"};
            border: 1px solid ${on ? "#00e5ff" : "rgba(255,255,255,0.1)"}; border-radius: 10px; padding: 10px 12px;
        `;
        const head = document.createElement("button");
        head.type = "button";
        head.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; text-align: left; cursor: pointer; background: none; border: none; padding: 0; color: #fff;";
        head.innerHTML = `
            <div>
                <div style="font-size: 0.86rem; font-weight: bold; color: #fff;">Altitudes del DEM (Mapterhorn)</div>
                <div style="font-size: 0.74rem; color: #aaa; margin-top: 2px;">Misma fuente de altitud en toda la ruta</div>
            </div>`;
        const badge = document.createElement("span");
        badge.innerText = on ? "ON" : "OFF";
        badge.style.cssText = `font-size: 0.72rem; font-weight: bold; padding: 3px 8px; border-radius: 999px; flex-shrink: 0;
            background: ${on ? "#00e5ff" : "rgba(255,255,255,0.08)"}; color: ${on ? "#121212" : "#00e5ff"};`;
        head.appendChild(badge);
        head.addEventListener("click", (e) => {
            e.stopPropagation();
            pl.setDemMode(!pl.demMode);
            this.renderActionsDrawer();
        });
        const more = document.createElement("details");
        more.style.cssText = "font-size: 0.74rem;";
        more.innerHTML = `
            <summary style="color: #00e5ff; font-weight: bold; cursor: pointer; user-select: none; padding: 2px 0;">Saber más</summary>
            <div style="color: #bbb; line-height: 1.4; margin-top: 5px; display: flex; flex-direction: column; gap: 5px;">
                <span>Los tramos «Punto a punto» no traen altitud de ningún motor: siempre la toman del modelo de terreno abierto de Mapterhorn.</span>
                <span>Con este interruptor activado, <strong style="color: #ddd;">toda</strong> la ruta usa esa misma fuente. Es útil en rutas mixtas (varios motores o tramos rectos), donde cada fuente puede tener unos metros de diferencia y crear pequeños escalones en el perfil y en el desnivel.</span>
                <span>Necesita conexión (descarga teselas de terreno de la zona). Sin ella se mantienen las altitudes del motor. Perfil, desnivel, estadísticas y exportación usan la altitud corregida.</span>
            </div>`;
        ["click", "touchstart", "pointerdown"].forEach(evt => more.addEventListener(evt, (e) => e.stopPropagation()));
        wrap.appendChild(head);
        wrap.appendChild(more);
        container.appendChild(wrap);
    }

    renderAvoidCard(container) {
        const AZ = window.AvoidZones;
        if (!AZ) return;
        const zones = AZ.getZones();
        const crossing = AZ.getCrossing();
        const card = document.createElement("div");
        card.style.cssText = `
            display: flex; flex-direction: column; gap: 9px;
            background: rgba(255,255,255,0.04); border: 1px solid ${crossing.length ? "rgba(255,82,82,0.55)" : "rgba(255,255,255,0.08)"};
            border-radius: 10px; padding: 12px; width: 100%; box-sizing: border-box;
        `;
        const head = document.createElement("div");
        head.innerHTML = `
            <div style="font-size: 0.86rem; font-weight: bold; color: #fff;">Zonas a evitar</div>
            <div style="font-size: 0.74rem; color: #aaa; margin-top: 2px;">Dibuja zonas que la ruta debe esquivar (BRouter y OpenRouteService)</div>
        `;
        card.appendChild(head);

        const mkBtn = (label, onClick, primary) => {
            const b = document.createElement("button");
            b.type = "button";
            b.innerText = label;
            b.style.cssText = `flex: 1; padding: 8px; border-radius: 7px; font-size: 0.78rem; font-weight: bold; cursor: pointer;
                border: 1px solid ${primary ? "rgba(255,82,82,0.6)" : "rgba(255,255,255,0.15)"};
                background: ${primary ? "rgba(255,82,82,0.14)" : "rgba(255,255,255,0.06)"}; color: ${primary ? "#ff8a80" : "#ddd"};`;
            b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
            return b;
        };
        const drawRow = document.createElement("div");
        drawRow.style.cssText = "display: flex; gap: 6px;";
        drawRow.appendChild(mkBtn("Círculo", () => AZ.startCircle(), true));
        drawRow.appendChild(mkBtn("Lazo", () => AZ.startLasso(), true));
        card.appendChild(drawRow);

        if (AZ.isUnsupportedEngine && AZ.isUnsupportedEngine() && zones.length) {
            const w = document.createElement("div");
            w.style.cssText = "font-size: 0.74rem; color: #ffb300; background: rgba(255,179,0,0.08); border: 1px solid rgba(255,179,0,0.3); border-radius: 7px; padding: 6px 8px;";
            w.innerText = "GraphHopper (plan gratuito) no puede esquivar zonas. Se avisa si la ruta las cruza; para esquivarlas usa BRouter u OpenRouteService.";
            card.appendChild(w);
        }
        if (crossing.length) {
            const w = document.createElement("div");
            w.style.cssText = "font-size: 0.76rem; font-weight: bold; color: #ff8a80; background: rgba(255,82,82,0.1); border: 1px solid rgba(255,82,82,0.4); border-radius: 7px; padding: 6px 8px;";
            w.innerText = crossing.length === 1 ? "La ruta cruza una zona a evitar (resaltada en el mapa)." : `La ruta cruza ${crossing.length} zonas a evitar (resaltadas en el mapa).`;
            card.appendChild(w);
        }

        if (zones.length) {
            const sw = document.createElement("button");
            sw.type = "button";
            const on = AZ.isActive();
            sw.style.cssText = `display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; box-sizing: border-box; cursor: pointer;
                background: ${on ? "rgba(0,229,255,0.1)" : "rgba(255,255,255,0.04)"}; border: 1px solid ${on ? "#00e5ff" : "rgba(255,255,255,0.1)"};
                border-radius: 8px; padding: 8px 10px; color: #fff; text-align: left;`;
            sw.innerHTML = `<span style="font-size: 0.8rem; font-weight: bold;">Aplicar las zonas al calcular</span>
                <span style="font-size: 0.72rem; font-weight: bold; padding: 2px 8px; border-radius: 999px; background: ${on ? "#00e5ff" : "rgba(255,255,255,0.08)"}; color: ${on ? "#121212" : "#aaa"};">${on ? "ON" : "OFF"}</span>`;
            sw.addEventListener("click", (e) => { e.stopPropagation(); AZ.setActive(!on); });
            card.appendChild(sw);

            zones.forEach((z, i) => {
                const row = document.createElement("div");
                const hit = crossing.indexOf(z.id) > -1;
                row.style.cssText = `display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 7px;
                    background: rgba(255,255,255,0.03); border: 1px solid ${hit ? "rgba(255,82,82,0.5)" : "rgba(255,255,255,0.06)"};`;
                const dot = document.createElement("span");
                dot.style.cssText = `width: 10px; height: 10px; border-radius: 50%; flex-shrink: 0; background: ${AZ.isActive() ? "#ff5252" : "#9e9e9e"};`;
                const txt = document.createElement("div");
                txt.style.cssText = "flex: 1; min-width: 0; font-size: 0.74rem; color: #aaa; display: flex; flex-direction: column; gap: 2px;";
                const nameIn = document.createElement("input");
                nameIn.type = "text";
                nameIn.maxLength = 40;
                nameIn.value = z.name || "";
                nameIn.placeholder = `Zona ${i + 1}`;
                nameIn.setAttribute("aria-label", `Nombre de la zona ${i + 1}`);
                nameIn.style.cssText = "width: 100%; box-sizing: border-box; background: transparent; border: none; border-bottom: 1px dashed rgba(255,255,255,0.2); color: #fff; font-weight: bold; font-size: 16px; padding: 1px 0; outline: none;";
                ["click", "touchstart", "pointerdown", "keydown"].forEach(evt => nameIn.addEventListener(evt, (e) => e.stopPropagation()));
                nameIn.addEventListener("change", () => { AZ.rename(z.id, nameIn.value); const q = AZ.getZones().find(x => x.id === z.id); nameIn.value = (q && q.name) || ""; });
                nameIn.addEventListener("keydown", (e) => { if (e.key === "Enter") nameIn.blur(); });
                const info = document.createElement("div");
                info.innerHTML = `${AZ.describe(z)}${hit ? ' <span style="color:#ff8a80">· cruzada</span>' : ""}`;
                txt.appendChild(nameIn); txt.appendChild(info);
                const iconBtn = (title, svg) => {
                    const b = document.createElement("button");
                    b.type = "button"; b.title = title; b.setAttribute("aria-label", title + " " + (i + 1));
                    b.innerHTML = svg;
                    b.style.cssText = "flex-shrink: 0; border: none; border-radius: 7px; padding: 6px 8px; cursor: pointer; background: rgba(255,255,255,0.1); color: #ddd; display: flex;";
                    return b;
                };
                const edit = iconBtn("Editar zona", '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>');
                edit.style.color = "#00e5ff";
                edit.addEventListener("click", (e) => { e.stopPropagation(); AZ.startEdit(z.id); });
                const del = iconBtn("Borrar zona", '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="18" y2="18"></line><line x1="18" y1="6" x2="6" y2="18"></line></svg>');
                del.addEventListener("click", (e) => { e.stopPropagation(); AZ.remove(z.id); });
                row.appendChild(dot); row.appendChild(txt); row.appendChild(edit); row.appendChild(del);
                card.appendChild(row);
            });
            const clearBtn = mkBtn("Borrar todas las zonas", () => AZ.clear(), false);
            clearBtn.style.flex = "none";
            card.appendChild(clearBtn);
        }
        container.appendChild(card);
    }

    // ------------------------------------------------------------------
    // SECCIÓN C: Renderizado de la pestaña "Acciones" en el panel lateral
    // ------------------------------------------------------------------
    // Dibuja en '#planner-points-items-container' las 4 tarjetas interactivas:
    //   1. Selector de modo + ejecución de "Viaje de ida y vuelta".
    //   2. Botón "Invertir sentido de la ruta".
    //   3. Interruptor "Ocultar puntos intermedios" (con insignia ON/→).
    //   4. Botón destructivo "Eliminar puntos intermedios" (con estilo de alerta roja).
    renderActionsDrawer() {
        const container = document.getElementById("planner-points-items-container");
        const countLabel = document.getElementById("planner-points-count");
        if (!container) return;

        if (countLabel) countLabel.innerText = "(6)";
        container.innerHTML = "";

        // Orden de la pestaña (por lo que hace cada tarjeta): barra Deshacer · RUTA (nombre + alternativas manuales, que inyecta
        // route-variants.js justo detrás de #route-actions-name-card) · MODIFICAR EL RECORRIDO · CÁLCULO · VISTA Y LIMPIEZA.
        const sec = (text) => {
            const h = document.createElement("div");
            h.textContent = text;
            h.style.cssText = "font-size: 0.68rem; font-weight: bold; letter-spacing: 0.08em; text-transform: uppercase; color: #7f8f94; margin: 8px 2px -2px;";
            container.appendChild(h);
        };

        // Tras unir tramos: barra "Deshacer" (8 s), arriba del todo para que se vea aunque la acción esté al final
        const undoBar = typeof this.planner.buildMergeUndoBar === "function" ? this.planner.buildMergeUndoBar() : null;
        if (undoBar) container.appendChild(undoBar);

        sec("Ruta");

        // Tarjeta 0: nombre de la ruta (se usa en GPX/KML/KMZ y en el nombre del archivo al descargar)
        {
            const pn = this.planner;
            const nameCard = document.createElement("div");
            nameCard.id = "route-actions-name-card";
            nameCard.style.cssText = `
                display: flex; flex-direction: column; gap: 6px;
                background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
                border-radius: 10px; padding: 10px 12px; width: 100%; box-sizing: border-box;
            `;
            const lbl = document.createElement("div");
            lbl.style.cssText = "font-size: 0.86rem; font-weight: bold; color: #fff;";
            lbl.innerText = "Nombre de la ruta";
            const row = document.createElement("div");
            row.style.cssText = "display: flex; gap: 6px; align-items: center;";
            const inp = document.createElement("input");
            inp.type = "text";
            inp.id = "route-actions-name";
            inp.maxLength = 80;
            inp.placeholder = "Nombre de la ruta (opcional)";
            inp.value = pn.routeName || "";
            inp.style.cssText = `
                flex: 1; min-width: 0; box-sizing: border-box; background: rgba(18,18,20,0.9); color: #fff;
                border: 1px solid ${pn.isCustomRouteName ? "#00e5ff" : "rgba(255,255,255,0.15)"};
                border-radius: 7px; padding: 7px 9px; font-size: 0.82rem; outline: none;
            `;
            ["click", "focus", "touchstart", "pointerdown", "keydown"].forEach(evt => inp.addEventListener(evt, (e) => e.stopPropagation()));
            inp.addEventListener("input", () => {
                const v = inp.value.trim();
                pn.routeName = v;
                pn.isCustomRouteName = v.length > 0;
                inp.style.borderColor = v ? "#00e5ff" : "rgba(255,255,255,0.15)";
            });
            const clr = document.createElement("button");
            clr.type = "button";
            clr.innerText = "✕";
            clr.title = "Borrar nombre";
            clr.style.cssText = "flex-shrink: 0; border: none; border-radius: 7px; padding: 7px 10px; font-size: 0.8rem; font-weight: bold; cursor: pointer; background: rgba(255,255,255,0.1); color: #ddd;";
            clr.addEventListener("click", (e) => {
                e.stopPropagation();
                pn.routeName = "";
                pn.isCustomRouteName = false;
                inp.value = "";
                inp.style.borderColor = "rgba(255,255,255,0.15)";
            });
            row.appendChild(inp);
            row.appendChild(clr);
            const hint = document.createElement("div");
            hint.style.cssText = "font-size: 0.72rem; color: #aaa;";
            hint.innerText = "Se usa al exportar (GPX, KML, KMZ) y en el nombre del archivo.";
            nameCard.appendChild(lbl);
            nameCard.appendChild(row);
            nameCard.appendChild(hint);
            container.appendChild(nameCard);
        }

        sec("Modificar el recorrido");

        // Tarjeta unificada: Ida y vuelta (Mismo camino / Final → Principio)
        const rtCard = document.createElement("div");
        rtCard.style.cssText = `
            display: flex; flex-direction: column; gap: 10px;
            background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08);
            border-radius: 10px; padding: 12px; width: 100%; box-sizing: border-box;
        `;

        const rtHeader = document.createElement("div");
        rtHeader.style.cssText = "display: flex; align-items: center; justify-content: space-between; gap: 8px;";
        rtHeader.innerHTML = `
            <div>
                <div style="font-size: 0.86rem; font-weight: bold; color: #fff;">Viaje de ida y vuelta</div>
                <div style="font-size: 0.74rem; color: #aaa; margin-top: 2px;">
                    ${this.roundTripMode === "end-to-start"
                        ? "Conecta directamente el último punto con el primero"
                        : "Regresa pasando por los puntos anteriores en orden inverso"}
                </div>
            </div>
        `;
        rtCard.appendChild(rtHeader);

        const modeRow = document.createElement("div");
        modeRow.style.cssText = "display: flex; gap: 6px;";

        [
            { id: "same-path", label: "Mismo camino" },
            { id: "end-to-start", label: "Final → Principio" }
        ].forEach(m => {
            const btn = document.createElement("button");
            btn.type = "button";
            const selected = this.roundTripMode === m.id;
            btn.innerText = m.label;
            btn.style.cssText = `
                flex: 1; padding: 7px 8px; border-radius: 7px; font-size: 0.75rem; font-weight: bold; cursor: pointer;
                border: 1px solid ${selected ? "#00e5ff" : "rgba(255,255,255,0.12)"};
                background: ${selected ? "rgba(0,229,255,0.16)" : "transparent"};
                color: ${selected ? "#00e5ff" : "#ccc"};
            `;
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                this.roundTripMode = m.id;
                this.renderActionsDrawer();
            });
            modeRow.appendChild(btn);
        });
        rtCard.appendChild(modeRow);

        const runRtBtn = document.createElement("button");
        runRtBtn.type = "button";
        runRtBtn.style.cssText = `
            display: flex; align-items: center; justify-content: space-between; gap: 10px;
            width: 100%; text-align: left; cursor: pointer; box-sizing: border-box;
            background: rgba(0, 229, 255, 0.1); border: 1px solid rgba(0, 229, 255, 0.35);
            border-radius: 8px; padding: 9px 11px; color: #fff;
        `;
        runRtBtn.innerHTML = `
            <span style="font-size: 0.82rem; font-weight: bold; color: #00e5ff;">Aplicar ida y vuelta</span>
            <span style="font-size: 0.72rem; font-weight: bold; padding: 2px 8px; border-radius: 999px; background: rgba(0,229,255,0.18); color: #00e5ff;">→</span>
        `;
        runRtBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.makeRoundTrip();
        });
        rtCard.appendChild(runRtBtn);

        container.appendChild(rtCard);

        // Factoría auxiliar para las 3 tarjetas de acción simples (título, subtítulo e insignia lateral)
        const createActionButton = ({ title, subtitle, active = false, danger = false, onClick }) => {
            const btn = document.createElement("button");
            btn.type = "button";
            const borderColor = danger
                ? "rgba(255, 82, 82, 0.35)"
                : active
                    ? "#00e5ff"
                    : "rgba(255,255,255,0.1)";
            const bgColor = active
                ? "rgba(0, 229, 255, 0.12)"
                : "rgba(255,255,255,0.04)";

            btn.style.cssText = `
                display: flex; align-items: center; justify-content: space-between; gap: 10px;
                width: 100%; text-align: left; cursor: pointer; box-sizing: border-box;
                background: ${bgColor}; border: 1px solid ${borderColor};
                border-radius: 10px; padding: 10px 12px; color: #fff;
            `;

            const textWrap = document.createElement("div");
            textWrap.innerHTML = `
                <div style="font-size: 0.86rem; font-weight: bold; color: ${danger ? "#ff6b6b" : "#fff"};">${title}</div>
                <div style="font-size: 0.74rem; color: #aaa; margin-top: 2px;">${subtitle}</div>
            `;

            const badge = document.createElement("span");
            badge.innerText = active ? "ON" : "→";
            badge.style.cssText = `
                font-size: 0.72rem; font-weight: bold; padding: 3px 8px; border-radius: 999px;
                background: ${active ? "#00e5ff" : "rgba(255,255,255,0.08)"};
                color: ${active ? "#121212" : "#00e5ff"}; flex-shrink: 0;
            `;

            btn.appendChild(textWrap);
            btn.appendChild(badge);
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                onClick();
            });
            return btn;
        };

        container.appendChild(createActionButton({
            title: "Invertir sentido de la ruta",
            subtitle: "Invierte el orden de puntos y tramos del recorrido",
            onClick: () => this.reverseRoute()
        }));

        sec("Cálculo");
        this.renderAvoidCard(container);
        this.renderDemCard(container);

        sec("Vista y limpieza");
        container.appendChild(createActionButton({
            title: "Ocultar puntos intermedios",
            subtitle: "Muestra solo los marcadores de inicio y final",
            active: this.hideIntermediatePoints,
            onClick: () => this.toggleIntermediatePoints()
        }));

        // Perfiles distintos: se elige aquí mismo el del tramo unido antes de confirmar
        const pl = this.planner;
        const lastSeg = (pl.segments || []).length - 1;
        const profiles = (lastSeg >= 1 && typeof pl.getRangeProfiles === "function") ? pl.getRangeProfiles(0, lastSeg) : [];
        if (this.pendingMergeAll && profiles.length <= 1) this.pendingMergeAll = false;
        if (this.pendingMergeAll) {
            const dominant = pl.getDominantProfile(0, lastSeg);
            const card = document.createElement("div");
            card.style.cssText = `
                display: flex; flex-direction: column; gap: 8px; box-sizing: border-box; width: 100%;
                background: rgba(255, 82, 82, 0.06); border: 1px solid rgba(255, 82, 82, 0.35);
                border-radius: 10px; padding: 10px 12px;
            `;
            card.innerHTML = `
                <div style="font-size: 0.86rem; font-weight: bold; color: #ff6b6b;">Eliminar puntos intermedios</div>
                <div style="font-size: 0.74rem; color: #ffb300;">Perfiles distintos → asignar al tramo unido:</div>
            `;
            const sel = document.createElement("select");
            sel.style.cssText = `
                background: rgba(18,18,20,0.9); color: #00e5ff; border: 1px solid rgba(0,229,255,0.3);
                border-radius: 6px; padding: 5px 6px; font-size: 0.8rem; outline: none; width: 100%; box-sizing: border-box;
            `;
            profiles.forEach(pr => {
                const o = document.createElement("option");
                o.value = pr;
                o.innerText = pl.getProfileLabel(pr);
                if (pr === dominant) o.selected = true;
                sel.appendChild(o);
            });
            ["click", "focus", "touchstart", "pointerdown"].forEach(evt => sel.addEventListener(evt, (e) => e.stopPropagation()));
            const row = document.createElement("div");
            row.style.cssText = "display: flex; gap: 6px;";
            const mk = (label, primary, fn) => {
                const b = document.createElement("button");
                b.type = "button";
                b.innerText = label;
                b.style.cssText = `flex: 1; border: none; border-radius: 7px; padding: 8px; font-size: 0.78rem; font-weight: bold; cursor: pointer; background: ${primary ? "#ff5252" : "rgba(255,255,255,0.1)"}; color: ${primary ? "#fff" : "#ddd"};`;
                b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
                return b;
            };
            row.appendChild(mk("Confirmar unión", true, () => this.removeIntermediateKeepGeometry(sel.value)));
            row.appendChild(mk("Cancelar", false, () => { this.pendingMergeAll = false; this.renderActionsDrawer(); }));
            card.appendChild(sel);
            card.appendChild(row);
            const hint = document.createElement("div");
            hint.style.cssText = "font-size: 0.7rem; color: #aaa;";
            hint.innerText = "Se unifican todos los tramos en uno. El trazado no cambia; el perfil solo se guarda por si luego se recalcula.";
            card.appendChild(hint);
            container.appendChild(card);
        } else {
            container.appendChild(createActionButton({
                title: "Eliminar puntos intermedios",
                subtitle: "Une todos los tramos en uno solo y mantiene inicio y final sin modificar el trazado actual",
                danger: true,
                onClick: () => this.removeIntermediateKeepGeometry()
            }));
        }
    }
}

// Se expone globalmente para que app-planner.js lo instancie e inicialice.
window.RouteActionsManager = RouteActionsManager;
