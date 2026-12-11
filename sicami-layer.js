// ==========================================
// SICAMI-LAYER.JS - Mapa de Calor de Rutas SICAMI (Teselas XYZ)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este módulo añade la capa ráster superpuesta del Mapa de Calor de Rutas de SICAMI
// mediante teselas XYZ estándar ('https://sicami.com/capas/rutas/{z}/{x}/{y}.png'),
// con persistencia en localStorage y control de opacidad en tiempo real.
//
// Flujo de funcionamiento:
//   1. Al arrancar (init), recupera el estado activo y la opacidad desde localStorage.
//   2. Inyecta la tarjeta desplegable ('otromundo-sicami-card') en el panel lateral de mapas base
//      ('#side-panel-maps .side-drawer-body'), justo debajo de las tarjetas temáticas DEM.
//   3. Espera a que 'window.map' esté listo (setupMapListeners) y reaplica la capa
//      cada vez que el usuario cambia de mapa base ('style.load').
//
// Dependencias externas:
//   - window.map: instancia global de MapLibre GL (creada en app-planner.js).
//   - window.RoutePlanner.showToast (opcional): notificaciones breves en el banner superior.
//   - HTML (index.html): '#side-panel-maps .side-drawer-body' y clases CSS '.switch', '.slider-round'.
//   - Icono: 'ui-icons/fi-rr-map-location-track.svg'.
//
// Almacenamiento local (localStorage):
//   - otromundo_sicami_enabled ... 'true' / 'false' (si la capa estaba activada).
//   - otromundo_sicami_settings .. JSON con { opacity }.
// ------------------------------------------------------------------

const SicamiLayerManager = {
  isEnabled: false,
  sourceId: "otromundo-sicami-source",
  layerId: "otromundo-sicami-layer",
  tileUrlTemplate: "https://sicami.com/capas/rutas/{z}/{x}/{y}.png",
  settings: {
    opacity: 0.75
  },
  
  // ------------------------------------------------------------------
  // SECCIÓN A: Arranque y persistencia en localStorage
  // ------------------------------------------------------------------
  init() {
    this.loadSavedSettings();
    this.injectUIControls();
    this.setupMapListeners();
  },
  
  loadSavedSettings() {
    try {
      const savedEnabled = localStorage.getItem("otromundo_sicami_enabled");
      if (savedEnabled !== null) {
        this.isEnabled = savedEnabled === "true";
      }
      const savedSettings = localStorage.getItem("otromundo_sicami_settings");
      if (savedSettings) {
        const parsed = JSON.parse(savedSettings);
        this.settings = { ...this.settings, ...parsed };
        const N = window.OtromundoLayers.num;
        this.settings.opacity = N(this.settings.opacity, 0.75);
      }
    } catch (e) {
      console.warn("No se pudieron cargar las preferencias de SICAMI:", e);
    }
  },
  
  saveSettings() {
    try {
      localStorage.setItem("otromundo_sicami_settings", JSON.stringify(this.settings));
      localStorage.setItem("otromundo_sicami_enabled", String(this.isEnabled));
    } catch (e) {}
  },
  
  // ------------------------------------------------------------------
  // SECCIÓN B: Interfaz de usuario (tarjeta en panel lateral de mapas)
  // ------------------------------------------------------------------
  injectUIControls() {
    const mapsDrawerBody = document.querySelector("#side-panel-maps .side-drawer-body");
    if (!mapsDrawerBody || document.getElementById("otromundo-sicami-card")) return;
    
    const card = document.createElement("div");
    card.id = "otromundo-sicami-card";
    card.style.cssText = `
            margin-top: 12px;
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
                <div id="sicami-toggle-row" style="display: flex; align-items: center; gap: 10px; flex: 1; cursor: pointer;">
                   
<div style="background: rgba(0, 229, 255, 0.12); border-radius: 8px; padding: 5px; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
    <img src="ui-icons/sicami.png" width="22" height="22" style="object-fit: contain; border-radius: 4px;" alt="SICAMI">
</div>
                    <div style="display: flex; flex-direction: column; gap: 2px;">
                        <span style="font-size: 0.88rem; font-weight: bold; color: #fff;">Mapa de Calor SICAMI</span>
                        <span style="font-size: 0.72rem; color: #aaa;">Trazas y senderos populares</span>
                    </div>
                </div>

                <div style="display: flex; align-items: center; gap: 10px;">
                    <button id="btn-toggle-sicami-settings" type="button" title="Configurar capa SICAMI" style="background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.15); color: #00e5ff; border-radius: 8px; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; cursor: pointer; font-size: 0.8rem; transition: transform 0.2s ease;">
                        ▾
                    </button>
                    <label class="switch" id="sicami-switch-label" style="cursor: pointer;">
                        <input type="checkbox" id="toggle-sicami-layer" ${this.isEnabled ? "checked" : ""}>
                        <span class="slider-round"></span>
                    </label>
                </div>
            </div>

            <!-- Desplegable de Configuración y Enlace -->
            <div id="sicami-settings-drawer" style="display: ${this.isEnabled ? "flex" : "none"}; flex-direction: column; gap: 11px; border-top: 1px solid rgba(255,255,255,0.1); padding-top: 11px; margin-top: 2px;">
                
                <!-- Opacidad -->
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <span style="font-size: 0.78rem; color: #ccc;">Opacidad:</span>
                    <input type="range" id="sicami-opacity-slider" min="0.2" max="1" step="0.05" value="${this.settings.opacity}" style="flex: 1; accent-color: #00e5ff; cursor: pointer;">
                    <span id="sicami-opacity-val" style="font-size: 0.76rem; color: #00e5ff; font-weight: bold; min-width: 34px; text-align: right;">${Math.round(this.settings.opacity * 100)}%</span>
                </div>

                <!-- Enlace externo a SICAMI -->
                <div style="display: flex; align-items: center; justify-content: space-between; background: rgba(0, 0, 0, 0.25); border: 1px solid rgba(255, 255, 255, 0.08); border-radius: 8px; padding: 7px 10px; font-size: 0.74rem; color: #bbb;">
                    <span>Datos cartográficos de rutas:</span>
                    <a id="sicami-external-link" href="https://sicami.com" target="_blank" rel="noopener noreferrer" style="color: #00e5ff; font-weight: bold; text-decoration: none;">sicami.com ↗</a>
                </div>

            </div>
        `;
    
    // Insertar debajo de las tarjetas temáticas existentes (relieve, orientación, pendientes o curvas)
    const reliefCard = document.getElementById("otromundo-relief-card");
    const aspectCard = document.getElementById("otromundo-aspect-card");
    const slopeCard = document.getElementById("otromundo-slope-card");
    const contourCard = document.getElementById("otromundo-contour-card");
    const anchorCard = reliefCard || aspectCard || slopeCard || contourCard;
    
    if (anchorCard && anchorCard.parentElement === mapsDrawerBody) {
      anchorCard.insertAdjacentElement("afterend", card);
    } else {
      mapsDrawerBody.appendChild(card);
    }
    
    // Referencias DOM y listeners
    const checkbox = document.getElementById("toggle-sicami-layer");
    const toggleRow = document.getElementById("sicami-toggle-row");
    const settingsBtn = document.getElementById("btn-toggle-sicami-settings");
    const settingsDrawer = document.getElementById("sicami-settings-drawer");
    const opacitySlider = document.getElementById("sicami-opacity-slider");
    const opacityVal = document.getElementById("sicami-opacity-val");
    const extLink = document.getElementById("sicami-external-link");
    
    let isDrawerExpanded = this.isEnabled;
    if (settingsBtn) settingsBtn.style.transform = isDrawerExpanded ? "rotate(180deg)" : "rotate(0deg)";
    
    const toggleSettingsDrawer = (forceState) => {
      isDrawerExpanded = typeof forceState === "boolean" ? forceState : !isDrawerExpanded;
      if (settingsDrawer) settingsDrawer.style.display = isDrawerExpanded ? "flex" : "none";
      if (settingsBtn) settingsBtn.style.transform = isDrawerExpanded ? "rotate(180deg)" : "rotate(0deg)";
    };
    
    settingsBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleSettingsDrawer();
    });
    
    extLink?.addEventListener("click", (e) => {
      e.stopPropagation();
    });
    
    const handleActivationChange = (newState) => {
      this.isEnabled = newState;
      if (checkbox) checkbox.checked = this.isEnabled;
      this.saveSettings();
      
      if (this.isEnabled) {
        toggleSettingsDrawer(true);
        this.applySicamiLayer();
        window.RoutePlanner?.showToast?.("Mapa de calor SICAMI activado");
      } else {
        this.removeSicamiLayer();
        window.RoutePlanner?.showToast?.("Mapa de calor SICAMI desactivado");
      }
    };
    
    toggleRow?.addEventListener("click", () => handleActivationChange(!this.isEnabled));
    checkbox?.addEventListener("change", (e) => {
      e.stopPropagation();
      handleActivationChange(e.target.checked);
    });
    
    opacitySlider?.addEventListener("input", (e) => {
      this.settings.opacity = parseFloat(e.target.value);
      if (opacityVal) opacityVal.innerText = `${Math.round(this.settings.opacity * 100)}%`;
      this.saveSettings();
      if (this.isEnabled) this.updateLayerOpacity();
    });
  },
  
  // ------------------------------------------------------------------
  // SECCIÓN C: Gestión de la capa ráster en MapLibre GL JS
  // ------------------------------------------------------------------
  setupMapListeners() {
    const waitForMap = setInterval(() => {
      const mapObj = window.map;
      if (mapObj && typeof mapObj.on === "function") {
        clearInterval(waitForMap);
        
        if (mapObj.isStyleLoaded() && this.isEnabled) {
          this.applySicamiLayer();
        }
        
        mapObj.on("style.load", () => {
          if (this.isEnabled) {
            setTimeout(() => this.applySicamiLayer(), 200);
          }
        });
      }
    }, 150);
  },
  
  getBeforeLayerId(mapObj) {
    
    return window.OtromundoLayers.getBeforeLayerId(mapObj, 2);
    
  },
  
  applySicamiLayer() {
    window.OtromundoLayers.run("sicami", () => this.isEnabled, () => this._applySicamiLayerNow());
  },
  
  _applySicamiLayerNow() {
    const mapObj = window.map;
    if (!mapObj) return;
    
    this.removeSicamiLayer();
    
    mapObj.addSource(this.sourceId, {
      type: "raster",
      tiles: [this.tileUrlTemplate],
      tileSize: 256,
      maxzoom: 17,
      attribution: '&copy; <a href="https://sicami.com" target="_blank" rel="noopener">SICAMI</a>'
    });
    
    const beforeId = this.getBeforeLayerId(mapObj);
    
    mapObj.addLayer(
      {
        id: this.layerId,
        type: "raster",
        source: this.sourceId,
        paint: {
          "raster-opacity": this.settings.opacity,
          "raster-fade-duration": 150
        }
      },
      beforeId
    );
  },
  
  updateLayerOpacity() {
    const mapObj = window.map;
    if (!mapObj || !mapObj.getLayer(this.layerId)) return;
    mapObj.setPaintProperty(this.layerId, "raster-opacity", this.settings.opacity);
  },
  
  removeSicamiLayer() {
    const mapObj = window.map;
    if (!mapObj) return;
    try {
      if (mapObj.getLayer(this.layerId)) mapObj.removeLayer(this.layerId);
      if (mapObj.getSource(this.sourceId)) mapObj.removeSource(this.sourceId);
    } catch (e) {}
  }
};

window.SicamiLayerManager = SicamiLayerManager;
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => SicamiLayerManager.init());
} else {
  SicamiLayerManager.init();
}