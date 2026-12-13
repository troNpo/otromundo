// ==========================================
// UI-ENHANCEMENTS.JS - Diana inteligente en PC (visible en móvil) y Control 2D/3D
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este módulo añade dos mejoras transversales de ergonomía e interfaz sobre el mapa:
//   1. Diana central adaptativa (setupCrosshairMouseDetection):
//        - En escritorio con ratón ('pointer: fine' + 'mousemove'), oculta la retícula/diana
//          central para despejar el mapa; en móvil/táctil la mantiene siempre visible.
//   2. Brújula y botón rápido 2D/3D ('#otromundo-btn-2d3d'):
//        - Intercepta la brújula nativa de MapLibre ('.maplibregl-ctrl-compass') para orientar
//          al Norte ('bearing: 0') respetando la inclinación actual ('pitch').
//        - Añade el botón circular '2D' / '3D' en la esquina superior izquierda (top: 120px, left: 19px)
//          para alternar suavemente entre vista cenital (pitch 0°) y perspectiva 3D (pitch 60°).
//
// Dependencias externas:
//   - window.map: instancia global de MapLibre GL (creada en app-planner.js).
//   - window.RoutePlanner: planificador principal (usa points, markers, _cursorMarker,
//     updateDynamicCursorLine).
//   - HTML / MapLibre DOM: '.maplibregl-ctrl-compass',
//     capa 'cursor-helper-layer' y elementos de retícula/diana central.
//
// Nota: el antiguo botón flotante 'Finalizar / Reanudar edición' se eliminó; su función la cubre
// el candado de edición (#planner-btn-touch-lock), gestionado por app-planner.js.
// ------------------------------------------------------------------

const UIEnhancementsManager = {
  // ESTADO GLOBAL DEL MÓDULO:
  //   isMouseDetected  . true cuando se detecta puntero fino / movimiento de ratón real.
  isMouseDetected: false,
  
  // ------------------------------------------------------------------
  // SECCIÓN A: Punto de entrada y diana central adaptativa (PC vs Móvil)
  // ------------------------------------------------------------------
  // init(): arranca los dos bloques de mejora de interfaz al cargar el DOM.
  init() {
    this.setupCrosshairMouseDetection();
    this.setupCompassAnd2D3DControls();
  },
  
  // ==========================================
  // 1. OCULTAR DIANA CENTRAL SOLO EN PC (VISIBLE EN MÓVIL)
  // ==========================================
  // Detecta el tipo de dispositivo mediante media query '(pointer: fine)', eventos de ratón/táctil
  // y un MutationObserver para ocultar la diana central en PC aunque se reinyecte dinámicamente.
  setupCrosshairMouseDetection() {
    const isFinePointer = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
    if (isFinePointer) {
      this.isMouseDetected = true;
      this.applyCrosshairVisibility();
    }
    
    window.addEventListener("mousemove", (e) => {
      if (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) return;
      if (!this.isMouseDetected) {
        this.isMouseDetected = true;
      }
      this.applyCrosshairVisibility();
    }, { passive: true });
    
    window.addEventListener("touchstart", () => {
      if (this.isMouseDetected && !isFinePointer) {
        this.isMouseDetected = false;
        this.applyCrosshairVisibility();
      }
    }, { passive: true });

    const observer = new MutationObserver(() => {
      if (this.isMouseDetected && isFinePointer) {
        this.applyCrosshairVisibility();
      }
    });
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
  },
  
  // Localiza el elemento de la diana/retícula (por selectores conocidos o por geometría centrada
  // en pantalla con pointer-events: none) y aplica 'display: none !important' solo en PC con ratón.
  applyCrosshairVisibility() {
    const isFinePointer = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
    // Si estamos en móvil/táctil, nos aseguramos de que la diana NUNCA se oculte
    const shouldHide = this.isMouseDetected && isFinePointer;

    const selectors = [
      "#center-crosshair",
      ".center-crosshair",
      "#planner-crosshair",
      ".map-crosshair",
      "#crosshair",
      "#map-center-target",
      ".map-center-target",
      "[id*='crosshair']",
      "[class*='crosshair']",
      "[id*='reticle']",
      "[class*='reticle']",
      "[id*='diana']",
      "[class*='diana']"
    ];
    
    const foundElements = new Set();
    selectors.forEach(sel => {
      try {
        document.querySelectorAll(sel).forEach(el => foundElements.add(el));
      } catch (e) {}
    });

    // Búsqueda geométrica de respaldo si ningún selector coincidió en el DOM
    if (foundElements.size === 0) {
      const centerX = window.innerWidth / 2;
      const centerY = window.innerHeight / 2;
      document.querySelectorAll("div, svg, img").forEach(el => {
        if (el.id === "map" || el.closest("#map")) return;
        const style = window.getComputedStyle(el);
        if ((style.position === "fixed" || style.position === "absolute") && style.pointerEvents === "none") {
          const rect = el.getBoundingClientRect();
          if (rect.width > 10 && rect.width < 90 && rect.height > 10 && rect.height < 90) {
            const elCenterX = rect.left + rect.width / 2;
            const elCenterY = rect.top + rect.height / 2;
            if (Math.abs(elCenterX - centerX) < 12 && Math.abs(elCenterY - centerY) < 12) {
              foundElements.add(el);
            }
          }
        }
      });
    }

    foundElements.forEach(el => {
      if (shouldHide) {
        el.style.setProperty("display", "none", "important");
        el.style.setProperty("opacity", "0", "important");
      } else {
        el.style.removeProperty("display");
        el.style.removeProperty("opacity");
      }
    });
  },
  
  // ------------------------------------------------------------------
  // SECCIÓN B: Brújula (solo Norte) y botón flotante 2D / 3D
  // ------------------------------------------------------------------
  // ==========================================
  // 3. BRÚJULA (SOLO NORTE) + BOTÓN FLOTANTE 2D / 3D
  // ==========================================
  // Espera a 'window.map' (polling cada 150 ms):
  //   - Intercepta en fase de captura el clic sobre '.maplibregl-ctrl-compass' para resetear
  //     únicamente el rumbo ('bearing: 0') sin aplanar la inclinación 3D ('pitch').
  //   - Inyecta '#otromundo-btn-2d3d' para alternar entre pitch 0° (2D) y pitch 60° (3D).
  setupCompassAnd2D3DControls() {
    const waitForMap = setInterval(() => {
      const mapObj = window.map;
      if (!mapObj || typeof mapObj.on !== "function") return;
      clearInterval(waitForMap);
      
      document.addEventListener("click", (e) => {
        const compassBtn = e.target.closest(".maplibregl-ctrl-compass");
        if (compassBtn) {
          e.preventDefault();
          e.stopImmediatePropagation();
          mapObj.easeTo({
            bearing: 0,
            pitch: mapObj.getPitch(),
            duration: 350
          });
        }
      }, true);
      
      if (document.getElementById("otromundo-btn-2d3d")) return;
      
      const btn2D3D = document.createElement("button");
      btn2D3D.id = "otromundo-btn-2d3d";
      btn2D3D.type = "button";
      btn2D3D.title = "Alternar vista 2D / 3D";
      btn2D3D.style.cssText = `
                position: absolute;
                top: 120px;
                left: 19px;
                width: 34px;
                height: 34px;
                border-radius: 50%;
                background: rgba(18, 18, 20, 0.9);
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                border: 1.5px solid #00e5ff;
                color: #00e5ff;
                font-family: sans-serif;
                font-size: 0.72rem;
                font-weight: bold;
                display: flex;
                align-items: center;
                justify-content: center;
                z-index: 9;
                cursor: pointer;
                box-shadow: 0 4px 10px rgba(0, 0, 0, 0.4);
                user-select: none;
                padding: 0;
            `;
      
      // Muestra "2D" cuando el mapa está inclinado (> 15°) y "3D" cuando está plano
      const updateButtonLabel = () => {
        const currentPitch = mapObj.getPitch();
        btn2D3D.innerText = currentPitch > 15 ? "2D" : "3D";
      };
      
      updateButtonLabel();
      mapObj.on("pitch", updateButtonLabel);
      mapObj.on("pitchend", updateButtonLabel);
      
      btn2D3D.addEventListener("click", (e) => {
        e.stopPropagation();
        const isCurrently3D = mapObj.getPitch() > 15;
        mapObj.easeTo({
          pitch: isCurrently3D ? 0 : 60,
          duration: 450
        });
      });
      
      document.body.appendChild(btn2D3D);
    }, 150);
  }
};

// Se expone globalmente y se inicializa cuando el DOM esté listo.
window.UIEnhancementsManager = UIEnhancementsManager;
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => UIEnhancementsManager.init());
} else {
  UIEnhancementsManager.init();
}
