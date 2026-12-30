// ==========================================
// HELP-DATA.JS - Textos de la ayuda contextual («?») de cada panel
// ==========================================
// Cada clave es un panel: 'general' (Opciones de ruta: pantalla principal y gestos), 'profiles' (perfil de enrutamiento),
// 'points', 'segments', 'actions' y 'pois' (pestañas de Gestión de Ruta). help-modal.js decide qué clave abre cada «?».
// Formato (el mismo de guide-data.js): { title, sections: [ { isHeader, icon, title } | { icon, title, desc } ] }.
// Para añadir un panel: crear aquí su clave y registrarla en TARGETS de help-modal.js. Solo texto plano en 'desc'.
window.PLANNER_HELP_DATA = {
  "general": {
    "title": "Pantalla principal y gestos",
    "sections": [
      { "isHeader": true, "icon": "ui-icons/fi-rr-map.svg", "title": "Mapa y gestos" },
      { "icon": "ui-icons/fi-rr-lock.svg", "title": "Candado de edición",
        "desc": "La app arranca con el candado cerrado: puedes mover el mapa sin añadir ni mover puntos. Ábrelo para editar. Ciérralo cuando termines y la ruta queda a salvo de toques accidentales. También funciona así en PC." },
      { "icon": "ui-icons/fi-rr-square-plus.svg", "title": "Añadir un punto",
        "desc": "Con el candado abierto, toca el mapa (o haz clic en PC) o usa el botón (+), que lo coloca en la retícula central. En PC, la barra espaciadora añade un punto bajo el cursor." },
      { "icon": "ui-icons/fi-rr-square-dashed-circle-plus.svg", "title": "Punto de paso intermedio",
        "desc": "Arrastra el tirador redondo del centro de un tramo hasta donde quieras que pase la ruta. También puedes mantener pulsado el mapa 0,6 s (clic derecho en PC): se inserta en el tramo más cercano." },
      { "icon": "ui-icons/fi-rr-marker.svg", "title": "Mover puntos",
        "desc": "Con el candado abierto, arrastra cualquier punto de la ruta y se recalcula." },
      { "icon": "ui-icons/fi-rr-left.svg", "title": "Deshacer y rehacer",
        "desc": "Los dos botones junto al candado deshacen o rehacen los cambios del trazado (añadir, mover, borrar...). En PC: Ctrl + Z y Ctrl + Mayús + Z." },
      { "icon": "ui-icons/fi-rr-search.svg", "title": "Buscar lugar",
        "desc": "La lupa de la barra superior busca un lugar y centra el mapa en él." },
      { "icon": "ui-icons/fi-rr-mountains.svg", "title": "Vista 2D / 3D y brújula",
        "desc": "El botón 2D / 3D alterna entre vista cenital e inclinada. Al pulsar la brújula el mapa se orienta al Norte manteniendo la inclinación." },

      { "isHeader": true, "icon": "ui-icons/fi-rr-menu-burger.svg", "title": "Barra inferior" },
      { "icon": "ui-icons/fi-rr-stopwatch.svg", "title": "Datos de la ruta",
        "desc": "Distancia, tiempo estimado, subida y bajada acumuladas." },
      { "icon": "ui-icons/fi-rr-trash.svg", "title": "Borrar todo",
        "desc": "Borra todos los puntos y restablece la planificación (también las rutas alternativas manuales)." },
      { "icon": "ui-icons/fi-rr-map.svg", "title": "Mapa base y capas",
        "desc": "Elige el mapa base y activa capas complementarias: relieve, pendientes, orientación de laderas, curvas de nivel y rutas señalizadas, con su leyenda." },
      { "icon": "ui-icons/fi-rr-location-crosshairs.svg", "title": "Centrar en mi posición",
        "desc": "Lleva la vista del mapa a tu ubicación GPS actual." },
      { "icon": "ui-icons/fi-rr-square-minus.svg", "title": "Quitar último punto",
        "desc": "Quita el último punto de la ruta. Necesita el candado abierto." },
      { "icon": "ui-icons/fi-rr-user-roadmap.svg", "title": "Perfil de enrutamiento",
        "desc": "Abre el panel donde eliges motor y perfil (senderismo, bici, coche, punto a punto...), alternativas automáticas y ruta circular. Tiene su propio «?»." },
      { "icon": "ui-icons/fi-rr-menu-burger.svg", "title": "Opciones de ruta",
        "desc": "Abre este panel." },

      { "isHeader": true, "icon": "ui-icons/fi-rr-list-timeline.svg", "title": "Botones flotantes" },
      { "icon": "ui-icons/fi-rr-grow-graphs-box.svg", "title": "Perfil de altitud",
        "desc": "Abre o cierra la gráfica inferior con el perfil de elevación y las cotas máxima y mínima." },
      { "icon": "ui-icons/fi-rr-list-timeline.svg", "title": "Gestión de ruta",
        "desc": "Panel con las pestañas Puntos, Segmentos, Acciones y POIs: renombrar y reordenar puntos, cambiar el perfil de cada tramo, acciones rápidas y puntos de interés." },
      { "icon": "ui-icons/fi-rr-map-marker-plus.svg", "title": "Añadir POI",
        "desc": "Coloca un punto de interés (fuente, cima, mirador...) sin modificar la ruta." },
      { "icon": "ui-icons/fi-rr-route.svg", "title": "Alternar ruta activa",
        "desc": "Aparece cuando hay rutas alternativas (automáticas o manuales). Cada pulsación cambia a la siguiente." },

      { "isHeader": true, "icon": "ui-icons/fi-rr-tools.svg", "title": "Panel de opciones de ruta" },
      { "icon": "ui-icons/logo_rojo.png", "title": "Integración con OruxMaps",
        "desc": "Copia la URL para crear un GeoIntent en OruxMaps (compartir una posición y abrirla en OtroMundo) y descarga el mapa vectorial OtroMundo.map.json, con tu clave de MapTiler o como plantilla sin clave." },
      { "icon": "ui-icons/fi-rr-file-download.svg", "title": "Descargar y compartir",
        "desc": "Exporta la ruta en GPX, KML o KMZ, con sus POIs e indicaciones de giro si las incluyes. «Compartir» envía el archivo desde el menú del dispositivo, por ejemplo a OruxMaps." },
      { "icon": "ui-icons/fi-rr-file-upload.svg", "title": "Importar y rutas guardadas",
        "desc": "«Importar archivo» carga un GPX o KML externo. «Historial» recupera rutas guardadas, con sus zonas a evitar y alternativas manuales." },
      { "icon": "ui-icons/fi-rr-global-research.svg", "title": "Waymarked Trails",
        "desc": "Busca rutas señalizadas de OpenStreetMap por nombre o en la zona visible, previsualízalas y cárgalas en el planificador." },
      { "icon": "ui-icons/fi-rr-grow-graphs-box.svg", "title": "Estadísticas y análisis",
        "desc": "Pantalla dividida con perfil coloreado por pendiente, desglose, subidas y bajadas destacadas e informe en PDF. La edición queda congelada mientras está abierto." },
      { "icon": "ui-icons/fi-rr-pencil.svg", "title": "Editor de track",
        "desc": "Recorta, corta un tramo de A a B, selecciona con lazo libre o parte la ruta en segmentos." },
      { "icon": "ui-icons/fi-rr-hand-paper.svg", "title": "Modo zurdos",
        "desc": "Pasa los botones flotantes al lado izquierdo de la pantalla, y el candado con deshacer y rehacer al derecho." }
    ]
  },

  "profiles": {
    "title": "Perfil de enrutamiento",
    "sections": [
      { "isHeader": true, "icon": "ui-icons/fi-rr-route.svg", "title": "Motor de rutas" },
      { "icon": "ui-icons/fi-rr-route.svg", "title": "BRouter, ORS y GraphHopper",
        "desc": "Las pestañas de arriba eligen quién calcula la ruta. La elección es tuya y no cambia sola. Se aplica al validar y la ruta se recalcula con el nuevo motor; cada motor tiene sus propios perfiles." },
      { "icon": "ui-icons/fi-rr-settings.svg", "title": "Clave de API (ORS y GraphHopper)",
        "desc": "OtroMundo ofrece una clave compartida con cuota diaria limitada para todos. Si se agota, pega la tuya (se pide gratis en la web del motor): se guarda solo en este dispositivo. Si dejas el campo vacío se usa la de OtroMundo." },

      { "isHeader": true, "icon": "ui-icons/fi-rr-user-roadmap.svg", "title": "Perfil" },
      { "icon": "ui-icons/fi-rr-check.svg", "title": "Elegir y confirmar",
        "desc": "Toca un perfil y confirma con el botón de validar, arriba a la derecha. La ✕ cancela y cierra sin cambiar nada." },
      { "icon": "ui-icons/fi-rr-settings.svg", "title": "Variantes",
        "desc": "El engranaje de un perfil despliega sus variantes (por ejemplo, Senderismo: montaña estándar o senderos técnicos)." },
      { "icon": "ui-icons/fi-rr-route.svg", "title": "Punto a punto (manual / recto)",
        "desc": "Une los puntos con líneas rectas, sin usar ningún motor. Las altitudes de estos tramos se toman del modelo de terreno de Mapterhorn, así que necesitan conexión." },
      { "icon": "ui-icons/fi-rr-list-check.svg", "title": "Aplicar solo a nuevos puntos",
        "desc": "Si lo activas, el perfil elegido solo se usa en los próximos tramos y los anteriores conservan el suyo. Así se combinan perfiles en una misma ruta. Desactivado, al validar se recalcula toda la ruta." },

      { "isHeader": true, "icon": "ui-icons/fi-rr-tools.svg", "title": "Herramientas del motor" },
      { "icon": "ui-icons/fi-rr-user-roadmap.svg", "title": "Alternativas automáticas",
        "desc": "Solo con BRouter. Pide hasta 3 trazados distintos entre tus mismos puntos y perfil; los cambias con el botón de alternar ruta. Se desactivan mientras haya rutas alternativas manuales (pestaña Acciones)." },
      { "icon": "ui-icons/fi-rr-rotate-right.svg", "title": "Ruta circular",
        "desc": "Abre un asistente: marcas el punto de inicio y eliges rumbo, distancia, puntos de referencia y perfil. Genera un bucle que vuelve al inicio. Mide el bucle varias veces con el motor activo, por eso no está con GraphHopper. Si cambias de motor, valida antes de usarla." }
    ]
  },

  "actions": {
    "title": "Acciones de ruta",
    "sections": [
      { "isHeader": true, "icon": "ui-icons/fi-rr-route.svg", "title": "Ruta" },
      { "icon": "ui-icons/fi-rr-pencil.svg", "title": "Nombre de la ruta",
        "desc": "Se usa al exportar (GPX, KML, KMZ) y en el nombre del archivo. La ✕ lo borra. Si lo dejas vacío se usa un nombre automático." },
      { "icon": "ui-icons/fi-rr-route.svg", "title": "Rutas alternativas manuales",
        "desc": "Valida la ruta actual y planifica otra distinta a mano, con otros puntos, perfil o motor (hasta 4). «Nueva en blanco» empieza desde cero; «Duplicar y modificar» parte de la actual. Cada una se puede nombrar, y todas se exportan juntas." },

      { "isHeader": true, "icon": "ui-icons/fi-rr-rotate-reverse.svg", "title": "Modificar el recorrido" },
      { "icon": "ui-icons/fi-rr-rotate-right.svg", "title": "Viaje de ida y vuelta",
        "desc": "«Mismo camino» vuelve pasando por los puntos anteriores en orden inverso. «Final → Principio» conecta directamente el último punto con el primero. Elige el modo y pulsa «Aplicar ida y vuelta»." },
      { "icon": "ui-icons/fi-rr-rotate-reverse.svg", "title": "Invertir sentido",
        "desc": "Invierte el orden de puntos y tramos y recalcula la ruta." },

      { "isHeader": true, "icon": "ui-icons/fi-rr-settings-sliders.svg", "title": "Cálculo" },
      { "icon": "ui-icons/fi-rr-lasso.svg", "title": "Zonas a evitar",
        "desc": "Dibuja un círculo (toca el centro y arrastra hasta el radio) o un lazo a mano alzada. BRouter y OpenRouteService las esquivan. GraphHopper (plan gratuito) no puede, pero avisa si la ruta las cruza. Con el lápiz mueves la zona o cambias su forma; también puedes nombrarlas. El interruptor «Aplicar las zonas al calcular» las activa o desactiva. Se guardan con la ruta en el historial." },
      { "icon": "ui-icons/fi-rr-mountains.svg", "title": "Altitudes del DEM (Mapterhorn)",
        "desc": "Los tramos «Punto a punto» ya usan siempre el DEM. Con el interruptor en ON, toda la ruta toma la altitud de esa misma fuente: útil en rutas mixtas, donde cada fuente puede dar unos metros de diferencia y crear escalones en el perfil y el desnivel. Necesita conexión; sin ella se mantienen las altitudes del motor." },

      { "isHeader": true, "icon": "ui-icons/fi-rr-eye.svg", "title": "Vista y limpieza" },
      { "icon": "ui-icons/fi-rr-eye-crossed.svg", "title": "Ocultar puntos intermedios",
        "desc": "Solo cambia lo que ves: muestra únicamente los marcadores de inicio y final. No modifica la ruta." },
      { "icon": "ui-icons/fi-rr-trash.svg", "title": "Eliminar puntos intermedios",
        "desc": "Une todos los tramos en uno solo y deja inicio y final, sin cambiar el trazado actual. Si los tramos tienen perfiles distintos te pide cuál asignar. Puedes deshacerlo durante 8 segundos." }
    ]
  },

  "points": {
    "title": "Puntos de la ruta",
    "sections": [
      { "isHeader": true, "icon": "ui-icons/fi-rr-list-timeline.svg", "title": "Cada punto" },
      { "icon": "ui-icons/fi-rr-marker.svg", "title": "Número y nombre",
        "desc": "El número indica el orden de paso. Toca el nombre para cambiarlo. Los que no renombres se llaman solos: Inicio, Punto de paso y Final." },
      { "icon": "ui-icons/fi-rr-list.svg", "title": "Cambiar el orden",
        "desc": "Las flechas suben o bajan el punto en la lista y la ruta se recalcula con el nuevo orden." },
      { "icon": "ui-icons/fi-rr-location-crosshairs.svg", "title": "Centrar",
        "desc": "Lleva el mapa hasta ese punto." },
      { "icon": "ui-icons/fi-rr-trash.svg", "title": "Borrar",
        "desc": "Quita el punto y recalcula la ruta. Para recuperarlo, usa el botón de deshacer junto al candado (con el candado abierto)." }
    ]
  },

  "segments": {
    "title": "Segmentos de la ruta",
    "sections": [
      { "isHeader": true, "icon": "ui-icons/fi-rr-route.svg", "title": "Cada segmento" },
      { "icon": "ui-icons/fi-rr-pencil.svg", "title": "Nombre y editor",
        "desc": "Un segmento es el tramo entre dos puntos seguidos. Toca su nombre para cambiarlo. El botón del lápiz abre el editor de track con ese tramo ya marcado." },
      { "icon": "ui-icons/fi-rr-settings-sliders.svg", "title": "Color",
        "desc": "El selector de color cambia cómo se dibuja ese tramo en el mapa." },
      { "icon": "ui-icons/fi-rr-user-roadmap.svg", "title": "Perfil del tramo",
        "desc": "Cambia el perfil solo de ese tramo y recalcula la ruta. Así puedes, por ejemplo, ir en bici hasta un punto y seguir a pie." },
      { "isHeader": true, "icon": "ui-icons/fi-rr-list-check.svg", "title": "Unir tramos" },
      { "icon": "ui-icons/fi-rr-list-check.svg", "title": "Seleccionar",
        "desc": "Marca dos o más tramos seguidos y pulsa «Unir». «Unir todos» los une de una vez." },
      { "icon": "ui-icons/fi-rr-route.svg", "title": "Qué hace la unión",
        "desc": "El trazado no cambia ni se recalcula: se quitan los puntos intermedios (los POIs se conservan). Si los perfiles son distintos te pide cuál asignar." },
      { "icon": "ui-icons/fi-rr-lock.svg", "title": "Tramo unido: trazado fijado",
        "desc": "Conserva su trazado mientras no muevas sus extremos ni cambies su perfil." },
      { "icon": "ui-icons/fi-rr-rotate-reverse.svg", "title": "Deshacer la unión",
        "desc": "Durante 8 segundos aparece el botón «Deshacer»." }
    ]
  },

  "pois": {
    "title": "Puntos de interés (POIs)",
    "sections": [
      { "isHeader": true, "icon": "ui-icons/fi-rr-map-marker-plus.svg", "title": "Qué son" },
      { "icon": "ui-icons/fi-rr-map-marker-plus.svg", "title": "POI",
        "desc": "Un lugar que quieres señalar (fuente, cima, mirador, giro...). No cambia la ruta salvo que tú lo integres en ella. Arriba eliges entre Mis POIs, Favoritos y Papelera." },
      { "isHeader": true, "icon": "ui-icons/fi-rr-square-plus.svg", "title": "Crear" },
      { "icon": "ui-icons/fi-rr-square-plus.svg", "title": "En el centro del mapa",
        "desc": "Crea el POI en la retícula central y abre su ficha." },
      { "icon": "ui-icons/fi-rr-location-arrow.svg", "title": "Coordenadas o enlace geo:",
        "desc": "Pega «latitud, longitud», un enlace geo: o un enlace de mapa con coordenadas y pulsa «Ir»." },
      { "icon": "ui-icons/fi-rr-search.svg", "title": "Buscar un lugar",
        "desc": "Escribe al menos 4 letras (o 3 y pulsa Intro). Toca un resultado para verlo en el mapa o «+ POI» para guardarlo directamente." },
      { "icon": "ui-icons/fi-rr-global-research.svg", "title": "Explorar POIs de OpenStreetMap",
        "desc": "Busca por categorías (cimas, fuentes, refugios, patrimonio...) en la zona visible del mapa. Solo encuentra lugares que tienen nombre en OpenStreetMap. Acerca el mapa y ponlo sin inclinación; cada resultado se guarda con «+»." },
      { "icon": "ui-icons/fi-rr-file-upload.svg", "title": "Waypoints importados",
        "desc": "Si importas un GPX o KML con varios waypoints, aparece un aviso para pasarlos todos a POIs." },
      { "isHeader": true, "icon": "ui-icons/fi-rr-list-timeline.svg", "title": "Cada POI" },
      { "icon": "ui-icons/fi-rr-star.svg", "title": "Estrella",
        "desc": "Lo marca como favorito: se guarda en Favoritos aunque lo borres o vacíes la lista." },
      { "icon": "ui-icons/fi-rr-route.svg", "title": "Integrar en la ruta",
        "desc": "La ruta pasa a tener que pasar por ese punto. Púlsalo de nuevo para sacarlo del trazado. Con ruta calculada verás su kilómetro o a cuánto queda del trazado." },
      { "icon": "ui-icons/fi-rr-location-crosshairs.svg", "title": "Centrar",
        "desc": "Lleva el mapa hasta el POI." },
      { "icon": "ui-icons/fi-rr-pencil.svg", "title": "Editar",
        "desc": "Abre la ficha: nombre, icono, notas, incluirlo en la ruta, moverlo en el mapa (termina con «Listo») o eliminarlo. También se abre tocando el POI." },
      { "icon": "ui-icons/fi-rr-trash.svg", "title": "Eliminar",
        "desc": "Los que no son favoritos van a la Papelera, donde se guardan 30 días (máximo 100)." },
      { "isHeader": true, "icon": "ui-icons/fi-rr-tools.svg", "title": "Opciones de la lista" },
      { "icon": "ui-icons/fi-rr-eye.svg", "title": "Mostrar nombres siempre",
        "desc": "Si está desactivado, el nombre aparece al acercar la diana o el ratón al POI." },
      { "icon": "ui-icons/fi-rr-list-check.svg", "title": "Gestión en lote",
        "desc": "«Seleccionar» marca varios para añadirlos a favoritos o borrarlos. «Vaciar todos» borra la lista, pidiendo confirmación." },
      { "icon": "ui-icons/fi-rr-global-research.svg", "title": "Enriquecer con OSM",
        "desc": "En los POIs que vienen de OpenStreetMap, añade a las notas los datos disponibles del lugar." }
    ]
  },
  "maps": {
    "title": "Mapas y capas",
    "sections": [
      { "isHeader": true, "icon": "ui-icons/fi-rr-map.svg", "title": "Mapa base" },
      { "icon": "ui-icons/fi-rr-map.svg", "title": "Elegir mapa",
        "desc": "Toca uno para cambiar el fondo. La elección queda guardada, y tus puntos y la ruta se vuelven a dibujar encima. Solo puede haber un mapa base a la vez." },
      { "icon": "ui-icons/fi-rr-mountains.svg", "title": "Para montaña",
        "desc": "OtroMundo (el de inicio) combina satélite y datos topográficos. OtroMundoTopo, Outdoors, OpenTopoMap e IGN Raster son de estilo topográfico." },
      { "icon": "ui-icons/fi-rr-route.svg", "title": "Otros",
        "desc": "OpenCycleMap está pensado para bici, OpenStreetMap es el mapa general y Esri Satélite muestra solo la foto aérea." },
      { "icon": "ui-icons/fi-rr-info.svg", "title": "Leyenda",
        "desc": "El botón «Leyenda», en la tarjeta OtroMundo, explica los colores y símbolos de ese mapa. Con ‹ vuelves a este panel." },
      { "isHeader": true, "icon": "ui-icons/fi-rr-land-layer-location.svg", "title": "Capas complementarias" },
      { "icon": "ui-icons/fi-rr-check.svg", "title": "Activar y ajustar",
        "desc": "Cada tarjeta tiene un interruptor para mostrar la capa y un botón ▾ con sus ajustes. Puedes combinar varias; todo queda guardado." },
      { "icon": "ui-icons/fi-rr-map-location-track.svg", "title": "Mapa de Calor SICAMI",
        "desc": "Muestra por dónde pasan más las trazas y los senderos populares. Ajuste: opacidad." },
      { "icon": "ui-icons/fi-rr-route.svg", "title": "Senderos, Bici y MTB",
        "desc": "Dibujan las rutas balizadas de Waymarked Trails para senderismo, ciclismo y BTT. Ajuste: opacidad." },
      { "icon": "ui-icons/fi-rr-mountains.svg", "title": "Sombreado de Relieve",
        "desc": "Da volumen a montes y valles. Ajustes: desde dónde llega la luz del sol (Noroeste es lo habitual en cartografía) e intensidad." },
      { "icon": "ui-icons/fi-rr-mountains.svg", "title": "Curvas de Nivel",
        "desc": "Ajustes: equidistancia entre curvas, color, opacidad y etiquetas de altitud. En satélite se ven mejor en blanco." },
      { "icon": "ui-icons/fi-rr-grow-graphs-box.svg", "title": "Mapa de Pendientes",
        "desc": "Colorea las laderas según su inclinación en grados. Ajustes: desde qué pendiente mostrar (20°, 25°, 30° o 35°; a partir de 30° es la zona típica de aludes), esquema de color y opacidad. Incluye su leyenda de colores." },
      { "icon": "ui-icons/fi-rr-location-crosshairs.svg", "title": "Orientación (Aspecto)",
        "desc": "Colorea las laderas según hacia dónde miran: en 8 rumbos o en Solana / Umbría (rojo y azul). Ajustes: ocultar llanos y opacidad." },
      { "isHeader": true, "icon": "ui-icons/fi-rr-danger-sign.svg", "title": "A tener en cuenta" },
      { "icon": "ui-icons/fi-rr-info.svg", "title": "Necesitan conexión",
        "desc": "Las capas se descargan de internet: sin cobertura pueden no verse." },
      { "icon": "ui-icons/fi-rr-danger-sign.svg", "title": "Orientativas",
        "desc": "Pendientes, orientación y curvas se calculan a partir de un modelo del terreno. Sirven para planificar, pero no sustituyen lo que veas sobre el terreno ni el boletín de aludes." }
    ]
  },
  "explorer": {
    "title": "Explorador de POIs",
    "sections": [
      { "isHeader": true, "icon": "ui-icons/fi-rr-list-check.svg", "title": "Elegir qué buscar" },
      { "icon": "ui-icons/fi-rr-list.svg", "title": "Categorías",
        "desc": "Se agrupan en pestañas: Paisaje, Agua, Refugios, Patrimonio y Emergencias. Marca las que quieras, o «Todo» para el grupo entero. Se recuerda tu última elección." },
      { "icon": "ui-icons/fi-rr-danger-sign.svg", "title": "Aviso amarillo",
        "desc": "Esos lugares no suelen tener nombre en OpenStreetMap, así que saldrán pocos." },
      { "icon": "ui-icons/fi-rr-expand.svg", "title": "Vista del mapa",
        "desc": "Busca solo dentro de lo que se ve. El indicador muestra el área: hasta 250 km² es lo ideal y por encima de 800 km² no se busca. Con el mapa muy inclinado, pulsa «Enderezar mapa»." },
      { "icon": "ui-icons/fi-rr-global-research.svg", "title": "Buscar",
        "desc": "«Buscar en vista actual» lanza la búsqueda. Admite hasta 10 consultas a la vez y va una por una, así que los resultados aparecen poco a poco." },
      { "isHeader": true, "icon": "ui-icons/fi-rr-marker.svg", "title": "Resultados" },
      { "icon": "ui-icons/fi-rr-location-crosshairs.svg", "title": "Ver un lugar",
        "desc": "Toca un resultado, en la lista o en el mapa, para ver su ficha. Desde la lista, además, el mapa se centra en él." },
      { "icon": "ui-icons/fi-rr-square-plus.svg", "title": "Guardar",
        "desc": "Con «+» se guarda en tus POIs; con «✓» ya está guardado y al pulsarlo lo quitas. En la ficha puedes además «Guardar e incluir en ruta»." },
      { "icon": "ui-icons/fi-rr-rotate-right.svg", "title": "Actualizar vista",
        "desc": "Mueve el mapa y púlsalo: los nuevos resultados se suman a los anteriores, sin repetirse." },
      { "icon": "ui-icons/fi-rr-settings-sliders.svg", "title": "Filtrar",
        "desc": "Puedes ver una sola categoría. Con una ruta trazada, también limitar por distancia al trazado." },
      { "icon": "ui-icons/fi-rr-trash.svg", "title": "Limpiar",
        "desc": "Borra los resultados de la búsqueda. Los POIs que hayas guardado se conservan." },
      { "isHeader": true, "icon": "ui-icons/fi-rr-tools.svg", "title": "Manejo del panel" },
      { "icon": "ui-icons/fi-rr-hand-paper.svg", "title": "Subir, bajar y plegar",
        "desc": "Arrastra la barra superior para cambiar el alto. Tócala, o usa ▾, para plegarlo." },
      { "icon": "ui-icons/fi-rr-zoom-in.svg", "title": "Zoom",
        "desc": "Los botones de la cabecera acercan y alejan el mapa sin cerrar el panel." },
      { "icon": "ui-icons/fi-rr-info.svg", "title": "Cerrar",
        "desc": "Con ✕ se cierra el panel y los resultados siguen en el mapa. Necesita conexión: los datos vienen de OpenStreetMap." }
    ]
  }
};
