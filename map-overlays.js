// ==========================================
// MAP-OVERLAYS.JS - Gestor Resiliente de Capas Complementarias (Waymarked Trails)
// ==========================================

const MapOverlays = {
    layersConfig: {
        hiking: {
            id: 'overlay-hiking-layer',
            sourceId: 'overlay-hiking-source',
            url: 'https://tile.waymarkedtrails.org/hiking/{z}/{x}/{y}.png',
            title: 'Senderos (Hiking)',
            subtitle: 'Rutas balizadas Waymarked Trails',
            icon: 'ui-icons/fi-rr-map-location-track.svg',
            defaultOpacity: 0.8
        },
        cycling: {
            id: 'overlay-cycling-layer',
            sourceId: 'overlay-cycling-source',
            url: 'https://tile.waymarkedtrails.org/cycling/{z}/{x}/{y}.png',
            title: 'Rutas Bici (Cycling)',
            subtitle: 'Vías ciclistas Waymarked Trails',
            icon: 'ui-icons/fi-rr-route.svg',
            defaultOpacity: 0.8
        },
        mtb: {
            id: 'overlay-mtb-layer',
            sourceId: 'overlay-mtb-source',
            url: 'https://tile.waymarkedtrails.org/mtb/{z}/{x}/{y}.png',
            title: 'MTB (Bicicleta Montaña)',
            subtitle: 'Rutas BTT Waymarked Trails',
            icon: 'ui-icons/fi-rr-mountains.svg',
            defaultOpacity: 0.8
        }
    },

    // Orden oficial de todas las tarjetas en el panel de mapas
    orderedCardIds: [
        'otromundo-sicami-card',
        'otromundo-wmt-card-hiking',
        'otromundo-wmt-card-cycling',
        'otromundo-wmt-card-mtb',
        'otromundo-relief-card',
        'otromundo-contour-card',
        'otromundo-slope-card',
        'otromundo-aspect-card'
    ],

    activeLayers: new Set(),
    opacities: {
        hiking: 0.8,
        cycling: 0.8,
        mtb: 0.8
    },

    // ------------------------------------------------------------------
    // SECCIÓN A: Arranque y persistencia en localStorage
    // ------------------------------------------------------------------
    init() {
        this.loadSavedSettings();
        this.injectUIControls();
        this.setupCardOrderObserver();
        this.setupStyleReloadListener();
        this.bindBasemapChangeEvents();
    },

    loadSavedSettings() {
        try {
            const savedActive = localStorage.getItem('otromundo_wmt_active');
            if (savedActive) {
                const parsed = JSON.parse(savedActive);
                if (Array.isArray(parsed)) {
                    this.activeLayers = new Set(parsed.filter((k) => this.layersConfig[k]));
                }
            }
            const savedOpacities = localStorage.getItem('otromundo_wmt_opacities');
            if (savedOpacities) {
                this.opacities = { ...this.opacities, ...JSON.parse(savedOpacities) };
                Object.keys(this.layersConfig).forEach((k) => {
                    this.opacities[k] = window.OtromundoLayers.num(this.opacities[k], this.layersConfig[k].defaultOpacity);
                });
            }
        } catch (e) {
            console.warn('No se pudieron cargar las preferencias de Waymarked Trails:', e);
        }
    },

    saveSettings() {
        try {
            localStorage.setItem('otromundo_wmt_active', JSON.stringify([...this.activeLayers]));
            localStorage.setItem('otromundo_wmt_opacities', JSON.stringify(this.opacities));
        } catch (e) {}
    },

    // ------------------------------------------------------------------
    // SECCIÓN B: Inyección y ordenación unificada de tarjetas
    // ------------------------------------------------------------------
    injectUIControls() {
        const container = document.querySelector('#side-panel-maps .side-drawer-body');
        if (!container) return;

        Object.entries(this.layersConfig).forEach(([key, cfg]) => {
            if (document.getElementById(`otromundo-wmt-card-${key}`)) return;

            const isEnabled = this.activeLayers.has(key);
            const currentOpacity = this.opacities[key] ?? cfg.defaultOpacity;

            const card = document.createElement('div');
            card.id = `otromundo-wmt-card-${key}`;
            card.style.cssText = `
                margin: 0;
                padding: 12px 14px;
                background: rgba(255, 255, 255, 0.04);
                border: 1.5px solid rgba(0, 229, 255, 0.4);
                border-radius: 12px;
                display: flex;
                flex-direction: column;
                gap: 10px;
                box-sizing: border-box;
                max-width: 100%;
                flex-shrink: 0;
                font-family: sans-serif;
                transition: all 0.2s ease;
            `;

            card.innerHTML = `
                <!-- Cabecera con interruptor principal -->
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <div id="wmt-toggle-row-${key}" style="display: flex; align-items: center; gap: 10px; flex: 1; cursor: pointer;">
                        <div style="background: rgba(0, 229, 255, 0.12); border-radius: 8px; padding: 7px; display: flex; align-items: center; justify-content: center;">
                            <img src="${cfg.icon}" width="18" height="18" style="filter: brightness(0) saturate(100%) invert(77%) sepia(87%) saturate(1637%) hue-rotate(155deg);" alt="${cfg.title}">
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 2px;">
                            <span style="font-size: 0.88rem; font-weight: bold; color: #fff;">${cfg.title}</span>
                            <span style="font-size: 0.72rem; color: #aaa;">${cfg.subtitle}</span>
                        </div>
                    </div>

                    <div style="display: flex; align-items: center; gap: 10px;">
                        <button id="btn-toggle-wmt-settings-${key}" type="button" title="Configurar opacidad" style="background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.15); color: #00e5ff; border-radius: 8px; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; cursor: pointer; font-size: 0.8rem; transition: transform 0.2s ease;">
                            ▾
                        </button>
                        <label class="switch" style="cursor: pointer;">
                            <input type="checkbox" id="toggle-layer-${key}" ${isEnabled ? 'checked' : ''}>
                            <span class="slider-round"></span>
                        </label>
                    </div>
                </div>

                <!-- Desplegable de Opacidad -->
                <div id="wmt-settings-drawer-${key}" style="display: ${isEnabled ? 'flex' : 'none'}; flex-direction: column; gap: 11px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 11px; margin-top: 2px;">
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                        <span style="font-size: 0.78rem; color: #ccc;">Opacidad:</span>
                        <input type="range" id="range-opacity-${key}" min="0.1" max="1" step="0.05" value="${currentOpacity}" style="flex: 1; accent-color: #00e5ff; cursor: pointer;">
                        <span id="wmt-opacity-val-${key}" style="font-size: 0.76rem; color: #00e5ff; font-weight: bold; min-width: 34px; text-align: right;">${Math.round(currentOpacity * 100)}%</span>
                    </div>
                </div>
            `;

            container.appendChild(card);

            // Referencias y eventos
            const chk = document.getElementById(`toggle-layer-${key}`);
            const toggleRow = document.getElementById(`wmt-toggle-row-${key}`);
            const settingsBtn = document.getElementById(`btn-toggle-wmt-settings-${key}`);
            const settingsDrawer = document.getElementById(`wmt-settings-drawer-${key}`);
            const range = document.getElementById(`range-opacity-${key}`);
            const opacityVal = document.getElementById(`wmt-opacity-val-${key}`);

            let isDrawerExpanded = isEnabled;
            if (settingsBtn) settingsBtn.style.transform = isDrawerExpanded ? 'rotate(180deg)' : 'rotate(0deg)';

            const toggleSettingsDrawer = (forceState) => {
                isDrawerExpanded = typeof forceState === 'boolean' ? forceState : !isDrawerExpanded;
                if (settingsDrawer) settingsDrawer.style.display = isDrawerExpanded ? 'flex' : 'none';
                if (settingsBtn) settingsBtn.style.transform = isDrawerExpanded ? 'rotate(180deg)' : 'rotate(0deg)';
            };

            settingsBtn?.addEventListener('click', (e) => {
                e.stopPropagation();
                toggleSettingsDrawer();
            });

            const handleActivationChange = (newState) => {
                if (chk) chk.checked = newState;

                if (newState) {
                    this.activeLayers.add(key);
                    toggleSettingsDrawer(true);
                    this.addLayer(key);
                    window.RoutePlanner?.showToast?.(`${cfg.title} activado`);
                } else {
                    this.activeLayers.delete(key);
                    this.removeLayer(key);
                    window.RoutePlanner?.showToast?.(`${cfg.title} desactivado`);
                }
                this.saveSettings();
            };

            toggleRow?.addEventListener('click', () => handleActivationChange(!this.activeLayers.has(key)));
            chk?.addEventListener('change', (e) => {
                e.stopPropagation();
                handleActivationChange(e.target.checked);
            });

            range?.addEventListener('input', (e) => {
                const val = parseFloat(e.target.value);
                this.opacities[key] = val;
                if (opacityVal) opacityVal.innerText = `${Math.round(val * 100)}%`;
                this.saveSettings();
                this.setOpacity(key, val);
            });
        });

        this.sortOverlayCards();
    },

    // Reordena las tarjetas en el orden exacto y unifica sus márgenes
    sortOverlayCards() {
        const drawerBody = document.querySelector('#side-panel-maps .side-drawer-body');
        if (!drawerBody || this._isSorting) return;

        this._isSorting = true;
        try {
            const sectionHeader = drawerBody.querySelector('.map-layers-section');
            let anchor = sectionHeader || drawerBody.querySelector('.map-options-list');

            this.orderedCardIds.forEach((id) => {
                const card = document.getElementById(id);
                if (!card) return;

                // Normaliza márgenes superiores/inferiores que traen otros módulos (12px/14px)
                card.style.marginTop = '0px';
                card.style.marginBottom = '0px';

                if (anchor && anchor.parentElement === drawerBody) {
                    if (anchor.nextElementSibling !== card) {
                        anchor.insertAdjacentElement('afterend', card);
                    }
                } else if (card.parentElement !== drawerBody) {
                    drawerBody.appendChild(card);
                }
                anchor = card;
            });
        } finally {
            this._isSorting = false;
        }
    },

    // Vigila la llegada tardía de tarjetas asíncronas (como contour-layer.js tras cargar CDN)
    setupCardOrderObserver() {
        const drawerBody = document.querySelector('#side-panel-maps .side-drawer-body');
        if (!drawerBody || typeof MutationObserver === 'undefined') return;

        const observer = new MutationObserver(() => {
            this.sortOverlayCards();
        });
        observer.observe(drawerBody, { childList: true });
    },

    // ------------------------------------------------------------------
    // SECCIÓN C: Persistencia tras cambio de mapa base (style.load)
    // ------------------------------------------------------------------
    bindBasemapChangeEvents() {
        const basemapInputs = document.querySelectorAll('input[name="basemap"]');
        basemapInputs.forEach((input) => {
            input.addEventListener('change', () => {
                setTimeout(() => this.restoreActiveLayers(), 400);
            });
        });
    },

    setupStyleReloadListener() {
        const waitForMap = setInterval(() => {
            const mapObj = window.map;
            if (mapObj && typeof mapObj.on === 'function') {
                clearInterval(waitForMap);

                if (mapObj.isStyleLoaded() && this.activeLayers.size > 0) {
                    this.restoreActiveLayers();
                }

                mapObj.on('idle', () => {
                    this._isMapIdle = true;
                });

                mapObj.on('style.load', () => {
                    this._isMapIdle = false;
                    setTimeout(() => {
                        this.restoreActiveLayers();
                    }, 500);
                });
            }
        }, 150);
    },

    restoreActiveLayers() {
        if (typeof window.map === 'undefined') return;

        this.activeLayers.forEach((key) => {
            const config = this.layersConfig[key];
            if (config && !window.map.getSource(config.sourceId)) {
                this.addLayer(key);
            }
        });
    },

    // ------------------------------------------------------------------
    // SECCIÓN D: Operaciones sobre fuentes y capas raster en MapLibre
    // ------------------------------------------------------------------
    addLayer(key, retried) {
        if (!retried) window.OtromundoLayers.cancelRetry(`overlay-${key}`);
        const config = this.layersConfig[key];
        const mapObj = window.map;
        if (!config || !mapObj || !mapObj.getStyle()) return;

        try {
            if (mapObj.getLayer(config.id)) mapObj.removeLayer(config.id);
            if (mapObj.getSource(config.sourceId)) mapObj.removeSource(config.sourceId);

            mapObj.addSource(config.sourceId, {
                type: 'raster',
                tiles: [config.url],
                tileSize: 256,
                attribution: '&copy; <a href="https://waymarkedtrails.org">Waymarked Trails</a>'
            });

            const rangeInput = document.getElementById(`range-opacity-${key}`);
            const currentOpacity = rangeInput
                ? parseFloat(rangeInput.value)
                : (this.opacities[key] ?? config.defaultOpacity);

            // Inserta debajo de curvas de nivel, tracks importados y rutas planificadas
            const beforeId = this.getBeforeLayerId(mapObj);

            mapObj.addLayer(
                {
                    id: config.id,
                    type: 'raster',
                    source: config.sourceId,
                    paint: {
                        'raster-opacity': currentOpacity
                    }
                },
                beforeId
            );
        } catch (err) {
            console.warn(`[overlay ${key}] no se pudo añadir la capa:`, err && err.message ? err.message : err);
            if (!retried) {
                window.OtromundoLayers.retryOnIdle(
                    `overlay-${key}`,
                    () => this.activeLayers.has(key),
                    () => this.addLayer(key, true)
                );
            }
        }
    },

    getBeforeLayerId(mapObj) {

        return window.OtromundoLayers.getBeforeLayerId(mapObj, 2);

    },

    removeLayer(key) {
        const config = this.layersConfig[key];
        const mapObj = window.map;
        if (!config || !mapObj) return;

        try {
            if (mapObj.getLayer(config.id)) mapObj.removeLayer(config.id);
            if (mapObj.getSource(config.sourceId)) mapObj.removeSource(config.sourceId);
        } catch (err) {}
    },

    setOpacity(key, opacity) {
        const config = this.layersConfig[key];
        const mapObj = window.map;
        if (!config || !mapObj) return;

        try {
            if (mapObj.getLayer(config.id)) {
                mapObj.setPaintProperty(config.id, 'raster-opacity', opacity);
            }
        } catch (err) {}
    }
};

window.MapOverlays = MapOverlays;
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => MapOverlays.init());
} else {
    MapOverlays.init();
}