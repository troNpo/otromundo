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
//   3. Ocultar puntos intermedios (toggleIntermediatePoints): oculta visualmente en el mapa los
//      marcadores intermedios (índices 1 .. N-2) dejando visibles solo inicio y final.
//   4. Eliminar puntos intermedios (removeIntermediateKeepGeometry): reduce 'planner.points' a
//      [inicio, fin] conservando intactas la geometría ya calculada, estadísticas e indicaciones
//      de voz/giro sin volver a consultar BRouter.
//
// Flujo de funcionamiento:
//   1. Instanciado desde 'app-planner.js' pasando la referencia al planificador ('new RouteActionsManager(this)')
//      y arrancado con 'init()'.
//   2. injectTabButton() añade '#tab-btn-actions' junto a '#tab-btn-points' y '#tab-btn-segments'.
//   3. patchPlannerMethods() envuelve 'planner.renderMarkers' (para reaplicar la ocultación de
//      marcadores intermedios tras cada redibujado) y 'planner.renderActiveDrawerTab' (para
//      delegar el renderizado cuando 'planner.activeTab === "actions"').
//
// Dependencias externas:
//   - planner (instancia de RoutePlanner en app-planner.js):
//       * Propiedades: points, segments, markers, routesList, currentRouteIndex, currentRouteData,
//         profile, isGraphOpen, activeTab.
//       * Métodos: syncSegmentsArray, refreshAutoPointNames, renderMarkers, renderActiveDrawerTab,
//         showToast, calcularRutaBRouter, haversine, formatBRouterTime, updateStats,
//         paintAllRoutes, updateSegmentLabels, renderMinMaxMarkers, renderElevationGraph,
//         updateDynamicCursorLine.
//   - HTML (index.html): '#tab-btn-points', '#tab-btn-segments', '#planner-points-items-container',
//     '#planner-points-count'.
//
// Puntos críticos / detalles técnicos:
//   - Interacción con 'poi-manager.js': tanto este módulo como 'PoiManager' inyectan botones
//     en la barra de pestañas de '#side-panel-points-list' y envuelven 'renderActiveDrawerTab';
//     al hacer clic en Puntos o Segmentos se resetean los estilos de los botones propios.
//   - Preservación de indicaciones (removeIntermediateKeepGeometry): copia arrays de pistas
//     ('voiceHints', 'voice_hints', 'turnHints', 'instructions') antes de colapsar los tramos
//     a un único 'Tramo 1' para no perder la guía giro a giro ni el perfil altimétrico.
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
    }

    // init(): punto de entrada llamado desde RoutePlanner. Inyecta la pestaña y enlaza métodos.
    init() {
        if (!this.planner) return;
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

        const resetTabStyles = () => {
            [pointsTab, segmentsTab, actionsTab].forEach(btn => {
                btn.style.background = "transparent";
                btn.style.color = "#aaa";
            });
        };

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

    // Envuelve renderMarkers() y renderActiveDrawerTab() de RoutePlanner para:
    //   1. Mantener ocultos los marcadores intermedios cada vez que el mapa redibuja pines.
    //   2. Dibujar el contenido de "Acciones" cuando la pestaña activa sea "actions".
    patchPlannerMethods() {
        const p = this.planner;

        const originalRenderMarkers = p.renderMarkers.bind(p);
        p.renderMarkers = () => {
            originalRenderMarkers();
            this.applyIntermediateVisibility();
        };

        const originalRenderTab = p.renderActiveDrawerTab.bind(p);
        p.renderActiveDrawerTab = () => {
            if (p.activeTab === "actions") {
                this.renderActionsDrawer();
            } else {
                originalRenderTab();
            }
        };
    }

    // ------------------------------------------------------------------
    // SECCIÓN B: Operaciones de transformación y visibilidad de ruta
    // ------------------------------------------------------------------
    // Recorre planner.markers y oculta (display: none) los marcadores con índice > 0 y < length - 1
    // cuando 'hideIntermediatePoints' está activado. No altera el array planner.points.
    applyIntermediateVisibility() {
        const markers = this.planner.markers || [];
        markers.forEach((marker, idx) => {
            const el = marker.getElement && marker.getElement();
            if (!el) return;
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
        if (typeof p.refreshAutoPointNames === "function") {
            p.refreshAutoPointNames();
        }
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
            p.segments = [...p.segments].reverse().map((seg, i) => ({
                ...seg,
                name: `Tramo ${i + 1}`,
                coordinates: Array.isArray(seg.coordinates) ? [...seg.coordinates].reverse() : seg.coordinates
            }));
        }

        if (typeof p.refreshAutoPointNames === "function") {
            p.refreshAutoPointNames();
        }
        p.renderMarkers();
        p.renderActiveDrawerTab();
        p.showToast("Sentido de la ruta invertido");
        p.calcularRutaBRouter();
    }

    // Elimina todos los puntos de paso dejando únicamente [origen, destino], pero conserva:
    //   - La polilínea completa ya calculada ('existingCoords') en un único tramo ('Tramo 1').
    //   - Las indicaciones de voz/giro ('voiceHints', 'voice_hints', 'turnHints', 'instructions').
    //   - Distancia, tiempo estimado, desnivel acumulado, etiquetas y perfil altimétrico sin llamar a BRouter.
    removeIntermediateKeepGeometry() {
        const p = this.planner;
        if (!p.points || p.points.length <= 2) {
            p.showToast("No hay puntos intermedios que eliminar");
            return;
        }

        const activeRoute = Array.isArray(p.routesList)
            ? p.routesList[p.currentRouteIndex || 0]
            : null;

        // Rescata cualquier array de indicaciones de giro/voz presente en la ruta o sus tramos
        const hintKeys = ["voiceHints", "voice_hints", "turnHints", "instructions"];
        const preservedHints = {};

        for (const key of hintKeys) {
            const val =
                p.currentRouteData?.[key] ||
                activeRoute?.[key] ||
                p.segments?.find(seg => Array.isArray(seg?.[key]) && seg[key].length > 0)?.[key];

            if (Array.isArray(val) && val.length > 0) {
                preservedHints[key] = val.map(h => (Array.isArray(h) ? [...h] : h));
            }
        }

        const firstPoint = p.points[0];
        const lastPoint = p.points[p.points.length - 1];
        p.points = [firstPoint, lastPoint];

        const existingCoords =
            p.currentRouteData?.coordinates ||
            activeRoute?.coordinates ||
            [];

        const baseColor = p.segments?.[0]?.color || "#00e5ff";
        const baseProfile = p.segments?.[0]?.profile || p.profile;

        p.segments = [{
            name: "Tramo 1",
            color: baseColor,
            profile: baseProfile,
            coordinates: existingCoords,
            ...preservedHints
        }];

        // Recalcula métricas locales (Haversine y desniveles de cota Z) y repinta la ruta consolidada
        if (existingCoords.length >= 2) {
            let totalDistM = 0;
            let totalAscent = 0;
            let totalDescent = 0;

            for (let i = 0; i < existingCoords.length - 1; i++) {
                const c1 = existingCoords[i];
                const c2 = existingCoords[i + 1];
                totalDistM += p.haversine(c1[1], c1[0], c2[1], c2[0]);
                const diff = (c2[2] || 0) - (c1[2] || 0);
                if (diff > 0) totalAscent += diff;
                else totalDescent += Math.abs(diff);
            }

            const distKm = (totalDistM / 1000).toFixed(2);
            const timeStr = p.formatBRouterTime(0, totalDistM, baseProfile);
            const asc = Math.round(totalAscent);
            const desc = Math.round(totalDescent);

            p.routesList = [{
                index: 0,
                coordinates: existingCoords,
                distKm,
                timeStr,
                ascent: asc,
                descent: desc,
                ...preservedHints
            }];
            p.currentRouteIndex = 0;
            p.currentRouteData = {
                coordinates: existingCoords,
                ...preservedHints
            };
            p.updateStats(distKm, timeStr, asc, desc);
            p.paintAllRoutes();
            p.updateSegmentLabels();
            p.renderMinMaxMarkers();
            if (p.isGraphOpen) {
                p.renderElevationGraph(existingCoords);
            }
        }

        if (typeof p.refreshAutoPointNames === "function") {
            p.refreshAutoPointNames();
        }
        p.renderMarkers();
        p.renderActiveDrawerTab();
        p.updateDynamicCursorLine();
        p.showToast("Puntos intermedios eliminados sin alterar el trazado");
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

        if (countLabel) countLabel.innerText = "(4)";
        container.innerHTML = "";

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

        container.appendChild(createActionButton({
            title: "Ocultar puntos intermedios",
            subtitle: "Muestra solo los marcadores de inicio y final",
            active: this.hideIntermediatePoints,
            onClick: () => this.toggleIntermediatePoints()
        }));

        container.appendChild(createActionButton({
            title: "Eliminar puntos intermedios",
            subtitle: "Mantiene inicio y final sin modificar el trazado actual",
            danger: true,
            onClick: () => this.removeIntermediateKeepGeometry()
        }));
    }
}

// Se expone globalmente para que app-planner.js lo instancie e inicialice.
window.RouteActionsManager = RouteActionsManager;
