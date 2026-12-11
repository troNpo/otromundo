// ==========================================
// LAYER-ORDER.JS - Orden Z unificado y aplicación segura de capas complementarias
// ==========================================
// Debe cargarse ANTES de contour-layer.js, aspect-layer.js, relief-layer.js, slope-layer.js,
// sicami-layer.js y map-overlays.js (todos lo usan al añadir sus capas).
//
// Jerarquía cartográfica (de abajo a arriba):
//   0  relieve ........ otromundo-relief-hillshade-layer
//   1  análisis DEM ... otromundo-slope-layer, otromundo-aspect-layer
//   2  trazas externas  overlay-*-layer (Waymarked Trails), otromundo-sicami-layer
//   3  curvas y cotas . otromundo-contour-minor / -major / -labels
//   4  track importado  otromundo-imported-track-ref-layer
//   5  ruta planificada inactive-alt-*, active-segment-*, planned-route-arrows, cursor-helper-layer
//
// Para añadir una capa nueva basta con darle un rango en getRank().
const OtromundoLayers = {
    getRank(id) {
        if (!id) return -1;
        if (id === "otromundo-relief-hillshade-layer") return 0;
        if (id === "otromundo-slope-layer" || id === "otromundo-aspect-layer") return 1;
        if (/^overlay-.+-layer$/.test(id) || id === "otromundo-sicami-layer") return 2;
        if (id.startsWith("otromundo-contour-")) return 3;
        if (id === "otromundo-imported-track-ref-layer") return 4;
        if (
            id.startsWith("inactive-alt-") ||
            id.startsWith("active-segment-") ||
            id === "planned-route-arrows" ||
            id === "cursor-helper-layer"
        ) return 5;
        return -1;
    },

    // Devuelve el id de la primera capa del estilo con rango SUPERIOR a 'rank' (la capa nueva se
    // inserta justo debajo de ella), o undefined si no hay ninguna (se añade arriba del todo).
    getBeforeLayerId(mapObj, rank) {
        const layers = mapObj?.getStyle?.()?.layers || [];
        for (const layer of layers) {
            if (this.getRank(layer.id) > rank) return layer.id;
        }
        return undefined;
    },

    // Reintentos pendientes por capa (label -> handler de 'idle'). Una ejecución nueva de la misma capa
    // cancela el reintento anterior, para no acumular closures al cambiar rápido de mapa base.
    _pending: new Map(),

    cancelRetry(label) {
        const h = this._pending.get(label);
        if (h && window.map) window.map.off("idle", h);
        this._pending.delete(label);
    },

    // Programa fn() UNA vez cuando el mapa quede en reposo (sustituye a un reintento previo de 'label').
    retryOnIdle(label, isActive, fn) {
        const map = window.map;
        if (!map) return;
        this.cancelRetry(label);
        const handler = () => {
            this._pending.delete(label);
            if (isActive()) fn();
        };
        this._pending.set(label, handler);
        map.once("idle", handler);
    },

    // Ejecuta fn() de forma segura: si el estilo no está disponible no hace nada; si falla (p. ej. el
    // usuario cambió de mapa base mientras cargaba), reintenta UNA vez cuando el mapa quede en reposo.
    // isActive() evita reintentar si la capa se desactivó entretanto.
    run(label, isActive, fn, retried) {
        const map = window.map;
        if (!map) return;
        if (!retried) this.cancelRetry(label);
        try {
            if (!map.getStyle()) return;
            fn();
        } catch (e) {
            console.warn(`[${label}] no se pudo aplicar la capa:`, e && e.message ? e.message : e);
            if (retried) return;
            this.retryOnIdle(label, isActive, () => this.run(label, isActive, fn, true));
        }
    },

    // Número finito o, si no lo es (valor corrupto en localStorage), el valor por defecto.
    num(value, fallback) {
        const n = Number(value);
        return Number.isFinite(n) ? n : fallback;
    }
};
window.OtromundoLayers = OtromundoLayers;
