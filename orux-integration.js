// ==========================================
// ORUX-INTEGRATION.JS - Sincronización Avanzada con OruxMaps (Intents + Mapas Estilizados)
// ==========================================
// ------------------------------------------------------------------
// GUÍA DE MANTENIMIENTO (resumen del archivo)
//
// Este archivo conecta OtroMundo con OruxMaps desde el panel lateral de opciones
// ('#side-panel-planner-options'), ofreciendo dos herramientas dentro de un modal:
//   1. Copia rápida de la URL de GeoIntent ('https://tronpo.github.io/otromundo/?lat=[lat]&lon=[lon]')
//      para abrir posiciones compartidas desde OruxMaps directamente en el planificador.
//   2. Descarga del estilo vectorial 'OtroMundo.map.json' (basado en 'styles/otromundo.json'),
//      inyectando la MapTiler API Key introducida por el usuario o dejando '{{API_KEY}}' como plantilla.
//
// Flujo de funcionamiento:
//   1. Al cargar el DOM (init), inyecta la tarjeta roja 'planner-orux-integration-card' como
//      primer elemento dentro de '#side-panel-planner-options .side-drawer-body'.
//   2. Al pulsar la tarjeta, cierra el panel lateral y abre el modal 'orux-integration-modal'.
//   3. En la sección 1, copia la URL de GeoIntent al portapapeles y muestra un aviso temporal (2,5 s).
//   4. En la sección 2, descarga vía fetch('styles/otromundo.json'), sustituye o limpia la clave
//      de MapTiler y dispara la descarga del Blob como 'OtroMundo.map.json'.
//
// Dependencias externas:
//   - HTML (index.html): contenedor '#side-panel-planner-options .side-drawer-body'.
//   - Archivo de estilo: 'styles/otromundo.json' (ruta relativa en el repositorio).
//   - window.RoutePlanner.showToast (opcional): notificaciones en el banner superior.
//   - Iconos: 'ui-icons/logo_rojo.png' y 'ui-icons/fi-rr-file-download.svg'.
//
// Puntos críticos / detalles técnicos:
//   - La URL de GeoIntent en '#orux-intent-url-input' apunta a 'https://tronpo.github.io/otromundo/'.
//     Si cambia el dominio de despliegue, actualizar ese atributo 'value'.
//   - La sustitución de API Key en openModal() contempla dos casos:
//       * Si hay clave escrita: reemplaza '{{API_KEY}}'.
//       * Si se deja vacío: reemplaza cualquier '?key=...' o '&key=...' existente por '{{API_KEY}}'
//         para no exponer claves de producción en la plantilla descargada.
//   - Relación con 'orux_intent_handler.js': este archivo entrega la URL de configuración al usuario,
//     mientras que 'orux_intent_handler.js' procesa los parámetros '?lat=...&lon=...' al abrir la web.
// ------------------------------------------------------------------

const OruxIntegrationManager = {
    // ------------------------------------------------------------------
    // SECCIÓN A: Inicialización e inyección de tarjeta en el panel lateral
    // ------------------------------------------------------------------
    // init(): punto de entrada. Se ejecuta al cargarse el DOM e inserta la tarjeta de acceso.
    init() {
        this.injectIntegrationCard();
    },
    
    // Inyecta la tarjeta de integración arriba del todo en el panel lateral de opciones.
    // Evita duplicados comprobando si ya existe '#planner-orux-integration-card'.
    injectIntegrationCard() {
        const optionsDrawerBody = document.querySelector("#side-panel-planner-options .side-drawer-body");
        if (!optionsDrawerBody || document.getElementById("planner-orux-integration-card")) return;
        
        const card = document.createElement("div");
        card.id = "planner-orux-integration-card";
        card.style.cssText = `
            background: #000000; 
            border: 1.5px solid #ff3b30; 
            border-radius: 14px; 
            padding: 14px; 
            display: flex; 
            align-items: center; 
            gap: 12px; 
            cursor: pointer; 
            box-shadow: 0 4px 16px rgba(255, 59, 48, 0.2);
            transition: all 0.2s ease;
            margin-bottom: 4px;
        `;
        
        card.innerHTML = `
            <div style="display: flex; align-items: center; justify-content: center; flex-shrink: 0;">
                <img src="ui-icons/logo_rojo.png" width="28" height="28" style="object-fit: contain; display: block;" alt="OruxMaps">
            </div>
            <div style="flex: 1; min-width: 0;">
                <div style="font-weight: bold; color: #ff3b30; font-size: 0.9rem; margin-bottom: 2px;">Integración con OruxMaps</div>
                <div style="color: #aaa; font-size: 0.78rem; line-height: 1.3;">GeoIntents y descarga de mapa vectorial OtroMundo.map.json</div>
            </div>
            <div style="color: #ff3b30; font-size: 1rem; font-weight: bold;">›</div>
        `;
        
        // Abre el modal de integración y cierra el panel lateral de opciones
        card.addEventListener("click", () => {
            this.openModal();
            document.getElementById("side-panel-planner-options")?.classList.remove("active");
        });
        
        optionsDrawerBody.insertBefore(card, optionsDrawerBody.firstChild);
    },
    
    // ------------------------------------------------------------------
    // SECCIÓN B: Modal de GeoIntents y exportación de OtroMundo.map.json
    // ------------------------------------------------------------------
    // Construye y abre el modal desplegable con las dos herramientas:
    //   1. Botón de copiado al portapapeles de la URL de GeoIntent para OruxMaps.
    //   2. Generador y descarga de 'OtroMundo.map.json' a partir de 'styles/otromundo.json'.
    openModal() {
        document.getElementById("orux-integration-modal")?.remove();
        
        const modalHTML = `
        <div id="orux-integration-modal" style="position: fixed; inset: 0; background: rgba(0,0,0,0.8); backdrop-filter: blur(5px); z-index: 20000; display: flex; align-items: center; justify-content: center; padding: 16px; pointer-events: auto;">
            <div style="background: #121214; border: 1.5px solid #ff3b30; border-radius: 18px; width: 100%; max-width: 440px; max-height: 90vh; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 12px 40px rgba(0,0,0,0.8); color: #fff; font-family: sans-serif;">
                
                <!-- Cabecera -->
                <div style="padding: 16px 20px; border-bottom: 1px solid rgba(255,255,255,0.1); display: flex; align-items: center; justify-content: space-between; background: rgba(255, 59, 48, 0.08);">
                    <div style="display: flex; align-items: center; gap: 10px;">
                        <img src="ui-icons/logo_rojo.png" width="24" height="24" style="object-fit: contain; display: block;">
                        <h3 style="margin: 0; color: #ff3b30; font-size: 1.05rem;">Integración OruxMaps</h3>
                    </div>
                    <button id="btn-close-orux-integration-modal" style="background: transparent; border: none; color: #aaa; font-size: 1.2rem; cursor: pointer; padding: 4px;">✕</button>
                </div>

                <!-- Contenido con scroll -->
                <div style="padding: 20px; overflow-y: auto; display: flex; flex-direction: column; gap: 20px; font-size: 0.85rem;">
                    
                    <!-- SECCIÓN 1: INTENTS OruxMaps -->
                    <div style="background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px;">
                        <div style="font-weight: bold; color: #ff3b30; display: flex; align-items: center; gap: 6px;">
                            <span>1. Configurar GeoIntents de Acceso desde OruxMaps</span>
                        </div>
                        <div style="color: #ccc; font-size: 0.80rem; line-height: 1.4;">
                            Copia esta URL para crear GeoIntents en OruxMaps. Podrás usar "compartir posición" para abrir cualquier punto directamente en el planificador OtroMundo:
                        </div>
                        
                        <div style="display: flex; gap: 6px;">
                            <input type="text" id="orux-intent-url-input" readonly value="https://tronpo.github.io/otromundo/?lat=[lat]&lon=[lon]" style="background: #09090b; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; color: #00e5ff; font-family: monospace; font-size: 0.78rem; padding: 8px 10px; flex: 1; outline: none;">
                            <button id="btn-copy-orux-intent" style="background: #ff3b30; color: #fff; border: none; border-radius: 8px; padding: 0 12px; font-weight: bold; font-size: 0.8rem; cursor: pointer; white-space: nowrap;">Copiar</button>
                        </div>
                        <div id="orux-intent-copied-msg" style="color: #4caf50; font-size: 0.75rem; display: none;">¡URL copiada al portapapeles!</div>
                    </div>

                    <!-- SECCIÓN 2: MAPA OtroMundo.map.json -->
                    <div style="background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 12px; padding: 14px; display: flex; flex-direction: column; gap: 10px;">
                        <div style="font-weight: bold; color: #ff3b30; display: flex; align-items: center; gap: 6px;">
                            <span>2. Exportar Estilo para OruxMaps</span>
                        </div>
                        <div style="color: #ccc; font-size: 0.80rem; line-height: 1.4;">
                            Introduce tu clave de MapTiler para generar y descargar el archivo <code style="color: #00e5ff;">OtroMundo.map.json</code> listo para colocar en la carpeta de mapas de OruxMaps.
                        </div>

                        <!-- Nota de compatibilidad -->
                        <div style="background: rgba(0, 229, 255, 0.08); border: 1px solid rgba(0, 229, 255, 0.3); border-radius: 8px; padding: 8px 10px; font-size: 0.75rem; color: #00e5ff; line-height: 1.35;">
                            Compatible con la suscripción a Mapbox. OruxMaps NG / OruxMaps GP / OruxMaps iOS.
                        </div>

                        <div style="display: flex; flex-direction: column; gap: 4px; margin-top: 4px;">
                            <label style="color: #aaa; font-size: 0.75rem;">Tu MapTiler API Key (Opcional):</label>
                            <input type="text" id="orux-maptiler-key-input" placeholder="Pega tu clave o déjalo vacío para editarlo tú..." style="background: #09090b; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; color: #fff; font-size: 0.82rem; padding: 8px 10px; outline: none;">
                        </div>

                        <button id="btn-download-orux-json" style="background: #00e5ff; color: #121212; border: none; border-radius: 10px; padding: 10px; font-weight: bold; font-size: 0.85rem; cursor: pointer; display: flex; align-items: center; justify-content: center; gap: 8px; margin-top: 4px; box-shadow: 0 4px 12px rgba(0,229,255,0.3);">
                            <img src="ui-icons/fi-rr-file-download.svg" width="18" height="18" style="filter: brightness(0);" alt="Descargar">
                            <span>Descargar OtroMundo.map.json</span>
                        </button>
                        <div style="color: #888; font-size: 0.72rem; text-align: center; line-height: 1.3;">
                            Si lo dejas en blanco, se descargará con el marcador <code style="color: #aaa;">{{API_KEY}}</code> para que lo edites manualmente.
                        </div>
                    </div>

                </div>

            </div>
        </div>`;
        
        document.body.insertAdjacentHTML('beforeend', modalHTML);
        
        const closeModal = () => document.getElementById('orux-integration-modal')?.remove();
        
        // Cierre mediante botón ✕ o haciendo clic en el fondo oscuro exterior
        document.getElementById('btn-close-orux-integration-modal').addEventListener('click', closeModal);
        document.getElementById('orux-integration-modal').addEventListener('click', (e) => {
            if (e.target.id === 'orux-integration-modal') closeModal();
        });
        
        // Copiar Intent al portapapeles y mostrar confirmación visual durante 2,5 segundos
        document.getElementById('btn-copy-orux-intent').addEventListener('click', () => {
            const input = document.getElementById('orux-intent-url-input');
            input.select();
            input.setSelectionRange(0, 99999);
            document.execCommand('copy');
            
            const msg = document.getElementById('orux-intent-copied-msg');
            msg.style.display = 'block';
            setTimeout(() => { msg.style.display = 'none'; }, 2500);
        });
        
        // Descargar JSON con o sin API Key inyectada a partir de 'styles/otromundo.json'
        document.getElementById('btn-download-orux-json').addEventListener('click', async () => {
            const apiKeyInput = document.getElementById('orux-maptiler-key-input').value.trim();
            
            try {
                const response = await fetch('styles/otromundo.json');
                if (!response.ok) throw new Error("No se pudo cargar el archivo base");
                
                let styleText = await response.text();
                
                if (apiKeyInput) {
                    styleText = styleText.replace(/\{\{API_KEY\}\}/g, apiKeyInput);
                } else {
                    styleText = styleText.replace(/(\?key=|&key=)[^"&'\s}]+/g, '$1{{API_KEY}}');
                }
                
                const blob = new Blob([styleText], { type: 'application/json;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'OtroMundo.map.json';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
                
                if (window.RoutePlanner && typeof window.RoutePlanner.showToast === 'function') {
                    const msg = apiKeyInput ?
                        "OtroMundo.map.json descargado con tu API Key" :
                        "Plantilla OtroMundo.map.json descargada (sin API Key)";
                    window.RoutePlanner.showToast(msg);
                }
                closeModal();
            } catch (err) {
                console.error("Error al empaquetar el mapa para OruxMaps:", err);
                if (window.RoutePlanner && typeof window.RoutePlanner.showToast === 'function') {
                    window.RoutePlanner.showToast("Error al generar el archivo. Comprueba tu conexión.");
                }
            }
        });
    }
};

// Se expone globalmente y se inicializa cuando el DOM esté listo.
window.OruxIntegrationManager = OruxIntegrationManager;
document.addEventListener("DOMContentLoaded", () => {
    OruxIntegrationManager.init();
});
