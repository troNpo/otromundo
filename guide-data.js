window.PLANNER_GUIDE_DATA = {
  "title": "Guía Rápida del Planificador",
  "sections": [
    {
      "isHeader": true,
      "icon": "ui-icons/fi-rr-map.svg",
      "title": "Pantalla Principal y Visor"
    },
    {
      "icon": "ui-icons/fi-rr-lock.svg",
      "title": "Bloqueo Táctil (Móvil) y Uso en PC",
      "desc": "En dispositivos táctiles, alterna entre navegación libre (candado cerrado, evita puntos accidentales al arrastrar) y toque directo en pantalla (candado abierto). En PC con ratón no necesitas desbloquear el candado: el clic izquierdo añade puntos directamente al final."
    },
    {
      "icon": "ui-icons/fi-rr-square-plus.svg",
      "title": "Añadir Punto y Atajos de Teclado",
      "desc": "Toca la pantalla (con el candado abierto en móvil), haz clic izquierdo en PC o pulsa la barra espaciadora para añadir un punto bajo el cursor. También puedes usar el botón inferior (+) para fijarlo en la retícula central."
    },
    {
      "icon": "ui-icons/fi-rr-square-plus.svg",
      "title": "Punto de Paso Intermedio",
      "desc": "Mantén pulsado 0,6s sobre el mapa en móvil o haz clic derecho en PC para insertar un punto intermedio en el tramo más cercano."
    },
    {
      "icon": "ui-icons/fi-rr-check.svg",
      "title": "Finalizar / Reanudar Edición",
      "desc": "Cuando tengas tu ruta lista, usa el botón flotante de Finalizar para congelar la edición, bloquear nuevos puntos y mover los marcadores y explorar el mapa sin alterarlo; púlsalo de nuevo (icono de lápiz) para reanudar."
    },
    {
      "icon": "ui-icons/fi-rr-mountains.svg",
      "title": "Control 2D / 3D y Brújula Norte",
      "desc": "Usa el botón flotante 2D / 3D para alternar entre vista cenital e inclinada, y pulsa la brújula para orientar el mapa al Norte manteniendo la inclinación actual."
    },
    {
      "icon": "ui-icons/fi-rr-map-marker-plus.svg",
      "title": "Puntos de Interés (POIs) e Integración en Ruta",
      "desc": "Activa el botón flotante de POI para situar puntos personalizados (lugares, fuentes, cimas, giros o salidas de glorieta). Desde su ficha o desde la pestaña POIs puedes elegir icono, moverlos en el mapa o integrarlos como puntos de paso activos dentro del trazado calculado."
    },
    {
      "icon": "ui-icons/fi-rr-square-minus.svg",
      "title": "Deshacer Último Punto",
      "desc": "Elimina el último marcador añadido usando el botón deshacer o el atajo Ctrl + Z en PC."
    },
    {
      "icon": "ui-icons/fi-rr-trash.svg",
      "title": "Limpiar Trazado",
      "desc": "Borra instantáneamente todos los puntos y restablece la planificación."
    },
    {
      "icon": "ui-icons/fi-rr-map.svg",
      "title": "Seleccionar Mapa Base, Capas DEM y Leyenda",
      "desc": "Elige entre OtroMundo, OtroMundo Topo, OpenStreetMap, IGN Raster, OpenTopoMap o Esri Satélite (con acceso a su Leyenda detallada y capas complementarias), y activa capas en tiempo real de relieve (Hillshade), pendientes (°), orientación de laderas (8 rumbos o solana/umbría) y curvas de nivel."
    },
    {
      "icon": "ui-icons/fi-rr-location-crosshairs.svg",
      "title": "Centrar Ubicación GPS",
      "desc": "Mueve y enfoca la vista del mapa directamente en tu posición actual."
    },
    {
      "icon": "ui-icons/fi-rr-user-roadmap.svg",
      "title": "Perfiles de Enrutamiento",
      "desc": "Selecciona el perfil adaptado a tu actividad (Senderismo, Trekking, MTB, Gravel, Carretera, modalidades ampliadas o Punto a Punto manual) y confirma con ✓. Activa 'Aplicar solo a nuevos puntos' para combinar distintos perfiles en una misma ruta."
    },
    {
      "icon": "ui-icons/fi-rr-grow-graphs-box.svg",
      "title": "Perfil de Altitud",
      "desc": "Abre o cierra la gráfica inferior de perfil de elevación para consultar desniveles acumulados y cotas máxima/mínima en tiempo real."
    },
    {
      "icon": "ui-icons/fi-rr-list-timeline.svg",
      "title": "Gestión de Puntos, Tramos, Acciones y POIs",
      "desc": "Accede al panel lateral para gestionar Puntos, Tramos, Acciones y POIs: renombrar marcadores, reordenar su secuencia, cambiar el perfil o color de cada tramo, usar Acciones rápidas (ida y vuelta, invertir sentido, ocultar/eliminar puntos intermedios) y crear POIs al instante desde el centro del mapa, pegando coordenadas/enlaces geo: o buscando lugares en Nominatim."
    },
    {
      "isHeader": true,
      "icon": "ui-icons/fi-rr-menu-burger.svg",
      "title": "Panel Lateral de Opciones"
    },
    {
      "icon": "ui-icons/logo_rojo.png",
      "title": "Integración con OruxMaps",
      "desc": "Configura GeoIntents para compartir posiciones desde OruxMaps directamente al planificador y descarga el mapa vectorial OtroMundo.map.json (con tu API Key o como plantilla limpia)."
    },
    {
      "icon": "ui-icons/fi-rr-rotate-right.svg",
      "title": "Rutas Circulares",
      "desc": "Marca un punto de inicio y elige rumbo y distancia objetivo en el radar interactivo para generar automáticamente un bucle calibrado."
    },
    {
      "icon": "ui-icons/fi-rr-route.svg",
      "title": "Importar y Convertir Ruta Externa",
      "desc": "Carga un archivo GPX o KML externo con capa de referencia violeta para conservar el track original editable o adaptarlo automáticamente al perfil de enrutamiento que elijas."
    },
    {
      "icon": "ui-icons/fi-rr-file-download.svg",
      "title": "Descargar o Compartir Ruta",
      "desc": "Exporta tu trazado, tus POIs y, si lo activas, los indicadores de giro con iconos SVG en formatos GPX o KML mediante descarga directa o compartiendo el archivo desde el menú del dispositivo."
    },
    {
      "icon": "ui-icons/fi-rr-user-roadmap.svg",
      "title": "Variantes de Ruta",
      "desc": "Calcula alternativas secundarias de BRouter para comparar distintas opciones de trayecto entre tus puntos."
    },
    {
      "icon": "ui-icons/fi-rr-hand-paper.svg",
      "title": "Modo Zurdos",
      "desc": "Adapta la interfaz invirtiendo la disposición lateral de los controles y situando el botón de bloqueo táctil en el lado opuesto."
    }
  ]
};
