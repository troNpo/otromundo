 window.PLANNER_CHANGELOG_DATA = {
        "version": "V2.5.1",
        "title": "Novedades en OtroMundo",
        "sections": [
                {
                    "isHeader": true,
                    "title": "V2.5.1 (29/12/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Altitud automática en rutas «Punto a punto» y modo «Altitudes del DEM»",
                    "desc": "Los tramos en línea recta ya no salen planos: su altitud se toma del modelo de terreno abierto de Mapterhorn, así que el perfil, el desnivel y los tiempos de una ruta punto a punto (o con tramos rectos mezclados con un motor) son reales. Además, la pestaña Acciones incorpora la tarjeta «Altitudes del DEM (Mapterhorn)»: con el interruptor activado, toda la ruta usa esa misma fuente de altitud, lo que evita los pequeños escalones que pueden aparecer al unir tramos de BRouter, ORS, GraphHopper y tramos rectos. Se consulta una muestra de la ruta (el resto se interpola) y las teselas se guardan en memoria para no repetir descargas. Necesita conexión; sin ella se conservan las altitudes del motor. Tu elección se recuerda entre sesiones.",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.5 (28/12/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Rutas alternativas manuales",
                    "desc": "Nueva tarjeta «Rutas alternativas manuales» en la pestaña Acciones para planificar hasta 4 rutas distintas en la misma sesión, con otros puntos, otro perfil o incluso otro motor. Créalas con «Nueva en blanco» o «Duplicar y modificar», ponles nombre, cambia de una a otra con «Editar» (o con el botón de alternar ruta del mapa) y quita las que no quieras. Las que no estás editando se ven punteadas, se exportan juntas como alternativas, se guardan con la ruta en el Historial y avisan si cruzan alguna zona a evitar. Funcionan con BRouter, ORS y GraphHopper; mientras haya rutas manuales, las alternativas automáticas se desactivan.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.5 - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Alternativas automáticas y Ruta circular, en el panel de perfiles",
                    "desc": "Las dos tarjetas salen de Opciones de Ruta y pasan al panel de Perfil de Enrutamiento, junto al motor del que dependen, para que cada ajuste esté donde tiene sentido. «Alternativas automáticas» (antes «Variantes de Ruta») solo aparece con BRouter, que es el único que las calcula, e incluye un «Saber más» que explica la diferencia con las manuales. «Ruta circular» aparece con BRouter y ORS, pero no con GraphHopper, cuyo plan gratuito (5 puntos por petición y cuota diaria limitada) no soporta la calibración del bucle; si la pestaña que ves no es el motor aplicado, se atenúa hasta que lo valides con ✓.",
                    "icon": "ui-icons/fi-rr-user-roadmap.svg"
                },
                {
                    "title": "Historial más fiel y «Borrar todo» más limpio",
                    "desc": "Al abrir una ruta del Historial se recupera su nombre tal como se guardó y todas sus rutas alternativas manuales. «Borrar todo» ahora también descarta las rutas manuales y sus capas del mapa, en lugar de dejarlas como referencias imposibles de quitar.",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.4.1 (26/12/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Zonas a evitar en la ruta",
                    "desc": "Nueva tarjeta «Zonas a evitar» en la pestaña Acciones para dibujar sobre el mapa áreas que la ruta debe esquivar, con forma de círculo (arrastrando el radio) o a mano alzada con el lazo. Funciona con BRouter y con OpenRouteService; con GraphHopper (plan gratuito) no es posible esquivarlas, así que la aplicación te avisa y te indica si la ruta cruza alguna zona. Cada zona se puede renombrar y editar después (mover el círculo, cambiar su radio o ajustar los vértices del lazo). Un interruptor permite activarlas o desactivarlas sin borrarlas, la ruta se recalcula sola al cambiarlas, se guardan con la ruta en el Historial y, al exportar en KML o KMZ, se incluyen como polígonos de referencia en la carpeta «Zonas a evitar».",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Favoritos y papelera de POIs",
                    "desc": "La pestaña POIs incorpora las subpestañas «Mis POIs», «Favoritos» y «Papelera». Marca un POI con la estrella (uno a uno o varios con «Seleccionar») y se guarda en tu biblioteca de favoritos, que se mantiene al día con tus ediciones y sobrevive aunque borres el POI o vacíes la lista; desde Favoritos lo devuelves al mapa cuando quieras. Los POIs no favoritos que borres van a la Papelera durante 30 días (hasta 100) para poder restaurarlos.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.4.1 - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Acceso directo al Editor de track desde cada segmento",
                    "desc": "Cada tarjeta de la pestaña Segmentos incorpora un botón de lápiz (entre el nombre y el color) que abre el Editor de track con ese tramo ya marcado como A→B en la herramienta Cortar y encuadrado en el mapa. La localización compara también la longitud del tramo para acertar en rutas de ida y vuelta por el mismo camino; si el segmento aún no tiene trazado calculado, avisa mediante un toast.",
                    "icon": "ui-icons/fi-rr-pencil.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.4 (25/12/26) - Motores de rutas",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Elige tu motor de rutas: BRouter, ORS o GraphHopper",
                    "desc": "El panel de perfiles incorpora pestañas para elegir con qué motor se calculan las rutas: BRouter (el de siempre), OpenRouteService (ORS) o GraphHopper. La elección es tuya y explícita, nunca cambia sola: se aplica con el botón de confirmar, recalcula la ruta y se recuerda entre sesiones. Las alternativas automáticas solo están disponibles con BRouter.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Perfiles propios de cada motor con sus equivalencias",
                    "desc": "ORS y GraphHopper muestran sus propios perfiles (a pie, bicicleta y vehículo), no los de BRouter. Un acordeón «Saber más» despliega la explicación del motor y, bajo cada perfil, su equivalente aproximado en BRouter. Al cambiar de motor, el perfil por defecto y el de cada tramo se traducen automáticamente al más parecido. En el plan gratuito de GraphHopper se ofrecen Andando, Bici normal y Coche.",
                    "icon": "ui-icons/fi-rr-user-roadmap.svg"
                },
                {
                    "title": "Clave de OtroMundo o tu propia clave",
                    "desc": "OtroMundo te ofrece su clave de ORS y GraphHopper con una cuota diaria compartida por todos los usuarios. Si se agota, un aviso te permite seguir con tu propia clave gratuita (pegándola en el momento) o cambiar a BRouter. Tu clave se guarda solo en tu dispositivo y tiene prioridad sobre la de OtroMundo. Con GraphHopper, las rutas largas se piden por trozos para respetar su límite de 5 puntos por petición.",
                    "icon": "ui-icons/fi-rr-lock.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.4 - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Aviso de servidor lento o sin respuesta",
                    "desc": "Si el servidor de rutas tarda más de lo normal o no responde, la aplicación te lo indica para que sepas que no es un fallo propio y te ofrece cambiar de motor con un toque. Se conserva la ruta anterior mientras tanto.",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                            {
                    "isHeader": true,
                    "title": "V2.3 (23/12/26) - Editor de Track",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Nuevo Editor de track integrado en el visor",
                    "desc": "Nueva tarjeta «Editor de track» en Opciones de Ruta para editar cualquier ruta planificada, circular o track importado GPX/KML sin salir del mapa. Congela el planificador durante la edición, muestra la geometría original en violeta por debajo como referencia y ofrece métricas en vivo (puntos, distancia y segmentos) junto con historial de Deshacer y Rehacer de hasta 25 pasos.",
                    "icon": "ui-icons/fi-rr-pencil.svg"
                },
                {
                    "title": "Cortar y recortar tramos A→B",
                    "desc": "Marca dos puntos sobre el track (con ajuste automático al vértice más cercano) para eliminar el tramo intermedio uniéndolos en línea recta, o bien quedarte únicamente con el segmento A→B eliminando el inicio y el final.",
                    "icon": "ui-icons/fi-rr-scissors.svg"
                },
                {
                    "title": "Recálculo interactivo A→B con BRouter y punto arrastrable",
                    "desc": "Dentro de la herramienta Cortar, la opción «Recalcular con BRouter» permite elegir el perfil de enrutamiento y muestra una vista previa en amarillo con un punto arrastrable en su centro (junto con líneas guía discontinuas y la distancia en línea recta a A y B) para desviar el tramo antes de aplicarlo.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Selección por lazo libre con el dedo",
                    "desc": "Nueva herramienta «Lazo» para dibujar una zona cerrada directamente sobre el mapa con el dedo o ratón y eliminar de golpe los puntos capturados. Las selecciones se acumulan si dibujas varios lazos seguidos.",
                    "icon": "ui-icons/fi-rr-lasso.svg"
                },
                {
                    "title": "Partir track en segmentos independientes",
                    "desc": "Nueva herramienta «Partir» para dividir el track en cualquier vértice intermedio, diferenciando cada segmento por colores sobre el mapa antes de volcarlos al planificador.",
                    "icon": "ui-icons/fi-rr-arrows-to-dotted-line.svg"
                },
                {
    "isHeader": true,
    "title": "V2.3 - Mejoras y Correcciones",
    "icon": "ui-icons/fi-rr-tools.svg"
},
                                {
                    "title": "Nueva hoja inferior unificada para la búsqueda de POIs (OSM)",
                    "desc": "El explorador de POIs de OpenStreetMap (Nominatim) estrena una hoja inferior arrastrable con barra de agarre que agrupa en un mismo panel tanto la vista de resultados como el selector de categorías organizado en pestañas por grupo (Paisaje, Agua, Refugios, Patrimonio y Emergencias). En escritorio se adapta como tarjeta flotante a la izquierda y oculta los controles flotantes laterales mientras está abierta.",
                    "icon": "ui-icons/fi-rr-search.svg"
                },
                {
                    "title": "Guardas visuales de área e inclinación del mapa",
                    "desc": "Los indicadores de vista en tiempo real muestran si el encuadre es óptimo (verde ≤ 250 km²), grande (ámbar ≤ 800 km²) o excesivo (rojo) para evitar resultados incompletos. Si el mapa está inclinado, aparece el botón directo «Enderezar mapa» para ponerlo a 0° antes de buscar.",
                    "icon": "ui-icons/fi-rr-map.svg"
                },
                {
                    "title": "Resultados progresivos, cola respetuosa y enfriamiento automático",
                    "desc": "Las búsquedas se lanzan en cola secuencial respetando el límite de Nominatim y pintan los hallazgos sobre el mapa y la lista conforme llegan. Incluye caché temporal, contador estimado de tiempo y cuenta atrás automática en los botones si el servidor limita las peticiones.",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Sin selección por defecto y filtros más cómodos",
                    "desc": "La primera vez no hay categorías marcadas por defecto (se recuerda tu última elección), con un resumen claro de cuántas consultas se lanzarán y botones de zoom integrados en la cabecera del panel para encuadrar la zona sin cerrar la búsqueda.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                                {
                    "title": "Editor de POIs renovado: icono en dos pasos y protección de cambios",
                    "desc": "El modal de edición de Puntos de Interés se adapta al área visible del navegador para que el teclado virtual no tape el botón Guardar y pasa los campos de texto a 16 px para evitar el zoom automático en iOS. El catálogo de iconos (Lugares y Dirección / Giros) se abre ahora en una segunda pantalla a altura completa centrada en el icono actual, el botón Eliminar pide confirmación durante 3 segundos y se bloquea el cierre accidental si hay cambios sin guardar.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "title": "Reposicionamiento de POIs con banner fijo sobre el mapa",
                    "desc": "Al pulsar «Mover en el mapa» se cierra el modal y aparece un banner superior fijo con los botones Cancelar y Listo (también compatible con la tecla Escape). El modo de arrastre sigue activo tras cada ajuste mostrando las nuevas coordenadas para retocar la posición las veces que necesites; Listo o tocar el pin fijan el cambio y reabren la ficha, y Cancelar restaura la ubicación y altitud originales.",
                    "icon": "ui-icons/fi-rr-location-crosshairs.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.2 (22/12/26) - Importación y Rutas Guardadas",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Nueva tarjeta «Importar y rutas guardadas»",
                    "desc": "El panel de Opciones de Ruta incorpora un acceso unificado con dos botones directos: «Importar archivo» (para cargar tracks GPX y KML) e «Historial» (para consultar tus rutas guardadas).",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Vista previa antes de importar",
                    "desc": "Al elegir un archivo GPX o KML puedes ver un resumen previo (título, formato, distancia, desnivel positivo, puntos y waypoints) y decidir si quieres cargarlo como track original o adaptado con BRouter.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "Importación de archivos solo con waypoints",
                    "desc": "Si cargas un archivo GPX o KML que únicamente contiene waypoints (sin trazado), se muestran como pines ámbar sobre el mapa sin borrar la ruta que tengas en pantalla.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "title": "Convertir waypoints importados en POIs",
                    "desc": "Los waypoints cargados desde un archivo ahora se pueden guardar como Puntos de Interés permanentes: de uno en uno pulsando «+ POI» en su etiqueta del mapa, o todos a la vez desde la pestaña POIs.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "title": "Nombre de ruta e importación más limpia",
                    "desc": "El nombre del archivo se asigna automáticamente a la ruta al importar. Además, al reimportar rutas exportadas con alternativas o indicaciones de giro, se carga únicamente el trazado principal sin saltos ni duplicados.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.0 (20/12/26) - Especial Navidad 🎄 · Planificación y Rutas",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Búsqueda y carga de rutas desde Waymarked Trails",
                    "desc": "Nueva integración para buscar, explorar y cargar trazados oficiales y señalizados de senderismo y ciclismo directamente desde Waymarked Trails sobre el mapa, asignando automáticamente su nombre a la ruta planificada.",
                    "icon": "ui-icons/fi-rr-search.svg"
                },
                {
                    "title": "Nombre de ruta unificado en toda la aplicación",
                    "desc": "Ahora puedes definir y editar el nombre de la ruta desde la pestaña Acciones. Si no escribes uno manual, OtroMundo lo asigna automáticamente al importar un GPX/KML, al cargar un trazado desde Waymarked Trails o al buscar un punto de salida en Nominatim con la ruta vacía, sin pisar nunca un título escrito a mano. Este nombre se reutiliza por defecto en exportación GPX, KML, KMZ e informes PDF.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Importación inteligente de títulos en GPX y KML",
                    "desc": "Al importar archivos KML se prioriza el título del documento (<Document><name>) frente al de los segmentos individuales para evitar nombres genéricos como «Tramo 1». En GPX se añade soporte de respaldo para <metadata><name>, y en ambos formatos se sanean caracteres especiales y se descartan etiquetas genéricas en favor del nombre del archivo.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "Sugerencia de nombre no intrusiva desde el buscador",
                    "desc": "Al seleccionar un lugar en el buscador superior (Nominatim), solo se sugiere como nombre de ruta si el mapa no tiene puntos ni un título previo importado o manual. Si realizas una nueva búsqueda en vacío, el nombre sugerido se actualiza automáticamente.",
                    "icon": "ui-icons/fi-rr-search.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.0 · Análisis de Ruta y Estadísticas",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "title": "Pestaña Subidas, bajadas destacadas y parciales por km",
                    "desc": "El modo Análisis de Ruta incorpora una pestaña dedicada que agrupa subidas destacadas, bajadas destacadas y parciales por km (500 m, 1 km, 5 km o 10 km) pulsables sobre el mapa, con umbrales adaptados al desnivel de cada ruta.",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "title": "Botón flotante «Pendiente» sobre el mapa",
                    "desc": "Mientras estás en el modo Análisis de Ruta, el botón flotante «Pendiente» colorea el trazado en tiempo real según las 5 bandas de inclinación, con leyenda y memoria de preferencia entre sesiones.",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "title": "Barra de pestañas deslizable",
                    "desc": "La barra de navegación del panel de análisis ahora se desliza horizontalmente con degradados en los bordes, manteniendo siempre fijos y accesibles los botones de PDF y Compartir.",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "isHeader": true,
                    "title": "V2.0 · Exportación y Compartir",
                    "icon": "ui-icons/fi-rr-share.svg"
                },
                {
                    "title": "Tarjetas visuales de estadísticas listas para compartir",
                    "desc": "Nuevo botón junto a PDF en Análisis de Ruta para generar una imagen JPG o PNG en formato 4:5 (1080×1350) o 1:1 (1080×1080) con el mapa, el trazado, el perfil de elevación y los datos clave. Incluye plantillas «Básica» y «Básica + perfil», opción de privacidad para ocultar los primeros y últimos 200 m, logo y atribución del mapa, y botón directo para compartir o descargar.",
                    "icon": "ui-icons/fi-rr-share.svg"
                },
                {
                    "title": "Vídeo animado del recorrido de la ruta (15 s)",
                    "desc": "Desde la ventana de la tarjeta puedes grabar en tiempo real un vídeo (MP4 en iPhone / WebM en otros navegadores) con la línea avanzando sobre el mapa y el perfil de elevación sincronizado abajo. Incluye modo «Ruta completa» y modo «Seguir» (experimental), con precarga de teselas y descarga o envío directo.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Informes PDF multiidioma",
                    "desc": "El informe PDF A4 incorpora selector de idioma (Español, Inglés, Francés, Alemán, Portugués e Italiano, o detección automática), nombre de archivo editable y nuevas tablas de bajadas destacadas y segmentos.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "Exportación de subidas destacadas como waypoints",
                    "desc": "Las subidas detectadas automáticamente se exportan ahora como waypoints en GPX (filtrables por tipo) y en KML/KMZ (agrupadas en su propia carpeta «Subidas destacadas»), incluyendo en la primera línea de su descripción el resumen de kilómetro, longitud y pendiente media para una lectura rápida en OruxMaps.",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "title": "Sincronización de metadatos y títulos en exportación",
                    "desc": "Revisión integral de la conexión entre exporter.js, route-stats-manager.js y route-actions.js para garantizar consistencia al exportar rutas planificadas, desfasadas o sin datos de altitud, manteniendo compatibilidad total con visores GPX/KML y OruxMaps.",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.7.1 (14/12/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Enriquecimiento de POIs bajo demanda con OpenStreetMap",
                    "desc": "Los Puntos de Interés procedentes de Nominatim (nodos, vías o relaciones) incluyen ahora el botón «Enriquecer con OSM» en su ficha y opciones de enriquecimiento individual o en lote desde la pestaña POIs (con indicador visual OSM / OSM ✓). Extrae todas las etiquetas del elemento ordenadas alfabéticamente sin alterar tus notas manuales, convierte en enlaces directos las referencias web, Wikipedia, Wikidata y Wikimedia Commons, y añade el Plus Code local junto con acceso directo a panorámicas en PeakFinder o Google Street View.",
                    "icon": "ui-icons/fi-rr-search.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.7.1 - Mejoras y Correcciones",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Descripciones HTML pulsables y categorías para OruxMaps",
                    "desc": "Al exportar en GPX, KML o KMZ, las descripciones de los POIs se formatean automáticamente en HTML limpio dentro de CDATA con saltos de línea reales y enlaces web, Wikipedia, Wikidata y Street View pulsables desde OruxMaps, manteniendo texto plano en el editor. Además, se sanean los caracteres adyacentes a las URLs y se incluye la categoría del POI en KML/KMZ mediante ExtendedData como complemento al campo type de GPX.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "Sincronización limpia al desvincular o vaciar POIs de ruta",
                    "desc": "Al quitar o borrar en bloque POIs integrados en la ruta dejando menos de dos puntos activos, se limpia por completo el trazado dibujado y las estadísticas del planificador. También se reconcilian automáticamente las insignias y el estado de ruta al vaciar todos los puntos de paso.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "title": "Proyección en ruta y cota DEM automática en POIs",
                    "desc": "Cada Punto de Interés cercano al trazado calcula y muestra en su tarjeta el kilómetro exacto de ruta y su desvío lateral (Km X · en ruta o a Y m del trazado). Además, al crear o mover un POI sin altitud procedente de OpenStreetMap, se consulta automáticamente el relieve del terreno (DEM) para asignar su cota y exportarla en GPX, KML y KMZ.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "title": "Aislamiento y bloqueo de edición en el modo Análisis de Ruta",
                    "desc": "Optimización interna del modo pantalla dividida mediante aislamiento visual por CSS y cancelación automática de herramientas activas (gráfica clásica, selección circular y colocación de POIs) al abrir el análisis, garantizando el bloqueo total de adición o arrastre de puntos hasta volver al modo edición.",
                    "icon": "ui-icons/fi-rr-lock.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.7 (13/12/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Nuevo modo Análisis de Ruta en pantalla dividida",
                    "desc": "Nueva vista dedicada en pantalla dividida (mapa y panel de análisis sincronizados con la edición congelada) compatible con rutas planificadas, circulares y tracks importados GPX/KML. Incluye tres pestañas: Perfil (gráfica de elevación coloreada por 5 bandas de pendiente, recorrido interactivo al deslizar, reproductor animado a 1×/2×/4× con seguimiento de cámara, estela recorrida y modo Medir para calcular distancias, desniveles y pendientes de cualquier tramo A→B), Desglose (tarjetas resumen, estimación de tiempo con penalización por desnivel según Naismith para tracks importados, reparto por perfil, distribución de pendientes y detección automática de subidas destacadas pulsables sobre el mapa) y Comparativa / Tramos (cotejo gráfico y numérico entre rutas alternativas o desglose detallado por segmentos).",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "title": "Exportación de informe de análisis en PDF (A4)",
                    "desc": "Nueva opción para generar y descargar o compartir un informe PDF maquetado en A4 con la captura del mapa encuadrado al Norte (o croquis vectorial de respaldo), tarjetas resumen, perfil de elevación por pendientes, reparto por perfiles, tabla de subidas destacadas y comparativa de alternativas o tramos. Disponible directamente desde el panel de Análisis de Ruta (con nombre editable y opción de adjuntar la ruta en GPX, KML o KMZ) y también desde el modal general de Descargar y Compartir.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.7 - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Candado de edición unificado y retirada del botón Finalizar",
                    "desc": "El candado de edición funciona ahora de forma idéntica en móvil y en PC y arranca bloqueado por defecto al abrir la aplicación para navegar sin añadir puntos por accidente. Con el candado cerrado se bloquean los clics, el clic derecho, la pulsación larga, el arrastre de marcadores, los atajos de teclado (Espacio y Ctrl+Z), los botones + y − y la línea guía hacia el centro del mapa (manteniendo activa la selección de inicio para rutas circulares). Se retira el botón flotante «Finalizar / Reanudar edición» (✓), quedando el candado siempre visible como control único de edición.",
                    "icon": "ui-icons/fi-rr-lock.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.6.2 (11/12/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Unión de tramos contiguos sin recalcular",
                    "desc": "Nueva herramienta en la pestaña Tramos para unir varios segmentos contiguos (o toda la ruta) en un único tramo con trazado fijado, conservando exactamente la geometría e indicaciones de giro sin volver a consultar BRouter. Incluye selector de perfil cuando se combinan tramos mixtos, desvinculación segura de POIs intermedios y barra de Deshacer.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Nueva capa de calor de rutas SICAMI",
                    "desc": "Se añade la capa de trazas y senderos populares de SICAMI en el panel de selección de mapas, con control de opacidad en tiempo real y selector por tipo de actividad (general, senderismo, ciclismo y MTB).",
                    "icon": "ui-icons/fi-rr-map-location-track.svg"
                },
                {
                    "title": "Selección múltiple y vaciado rápido de POIs",
                    "desc": "Nueva barra de gestión en lote en la pestaña POIs para vaciar todos los puntos de interés de una vez o entrar en modo selección, marcar varios elementos y eliminarlos en bloque con confirmación integrada y recálculo único de la ruta.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.6.2 - Mejoras y Correcciones",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Compatibilidad de selección GPX y KML en iOS",
                    "desc": "Eliminado el filtro restrictivo del selector de archivos al importar tracks para que los archivos .gpx y .kml aparezcan siempre habilitados y seleccionables desde Archivos y OruxMaps en iPhone e iPad.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "Iconografía y Puntos de Interés (POIs)",
                    "desc": "Ampliado el catálogo de iconos de lugares de 69 a 84 símbolos SVG organizados en 9 secciones (incluyendo una nueva sección 'General' en la raíz). Se añaden 15 nuevos iconos: un marcador genérico global (generic.svg), 8 iconos genéricos de respaldo por categoría OSM (amenity, barrier, highway, historic, man_made, natural, shop y tourism) y 6 iconos específicos (agua, árbol, ave, fauna, flora y cámara/punto fotográfico), junto con asignación automática jerárquica en 3 niveles en Nominatim y precaché offline/KMZ.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "title": "Guardado directo de resultados Nominatim como POI",
                    "desc": "Los buscadores Nominatim (barra superior y pestaña POIs) permiten guardar lugares directamente como Punto de Interés con asignación automática de icono según su categoría OpenStreetMap, aviso de duplicados cercanos y conservación de los resultados para añadir varios sitios seguidos.",
                    "icon": "ui-icons/fi-rr-search.svg"
                },
                {
                    "title": "Sincronización limpia de POIs y limpieza de referencias",
                    "desc": "Al abrir o recargar la aplicación, los POIs guardados ya no aparecen marcados por error como parte de una ruta inexistente. Al borrar la ruta completa o quitar el último punto desde la pestaña POIs, se limpian correctamente la marca de ruta, el trazado, la capa de referencia violeta, los waypoints importados, las estadísticas y la gráfica.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "title": "Mejoras en Acciones rápidas de ruta",
                    "desc": "La opción «Ocultar puntos intermedios» respeta los iconos personalizados de los POIs sin taparlos con el círculo numerado y se restablece al borrar la ruta. Al eliminar puntos intermedios se descartan cálculos pendientes en curso y se oculta el selector de alternativas obsoleto, y al generar ida y vuelta se actualiza el estado de los nuevos puntos.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Catálogo de iconos y compatibilidad GPX 1.1",
                    "desc": "Contadores automáticos de iconos de lugares y dirección en el editor de POIs, eliminación de entradas duplicadas en el buscador y ordenación estricta de waypoints antes de rutas y tracks para máxima compatibilidad con visores GPX 1.1.",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Importación más fiable de archivos GPX y KML",
                    "desc": "Al reimportar rutas exportadas con alternativas o indicaciones de giro, ya no se dibujan saltos en línea recta ni se duplican los giros como puntos de interés. También se mejora la estabilidad al editar tramos en modo Track Original y se limpia la referencia violeta junto con los waypoints al vaciar la ruta punto a punto.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "Recálculo instantáneo de tramos sin cambios",
                    "desc": "El planificador memoriza los tramos ya calculados con BRouter: al eliminar, mover o reordenar puntos, solo consulta los tramos afectados y reutiliza al instante el resto del trazado.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Orden cartográfico unificado y uso sin conexión",
                    "desc": "Jerarquía visual unificada para todas las capas superpuestas (relieve, pendientes, orientación, trazas SICAMI y Waymarked Trails, curvas de nivel, track importado y ruta), controles mejor adaptados en móvil y caché offline actualizada.",
                    "icon": "ui-icons/fi-rr-map.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.6.1 (05/12/26) - Mejoras y Correcciones",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Generación y dibujado fiable de rutas circulares",
                    "desc": "Corregido el fallo por el que las rutas circulares llegaban a dibujarse en línea recta entre los vértices cuando había alternativas activas o se disparaban varias peticiones simultáneas a BRouter. Ahora se cola el tráfico de consultas con reintento automático, se descartan respuestas obsoletas y se valida la correspondencia de tramos antes de pintar el trazado.",
                    "icon": "ui-icons/fi-rr-rotate-right.svg"
                },
                {
                    "title": "Gestión inteligente de indicaciones de giro en GPX y KML/KMZ",
                    "desc": "Al exportar en formato GPX con rutas alternativas, los giros de las variantes secundarias se desactivan por defecto (dejando activos los de la ruta principal) y se muestra un aviso contextual sobre las limitaciones de agrupación de GPX, recomendando KMZ o KML para mantenerlos separados por carpetas.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.6 (04/12/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Nuevo modal de configuración para Descargar y Compartir",
                    "desc": "Al descargar o compartir una ruta se abre una ventana unificada donde elegir formato (KMZ, KML o GPX), personalizar el nombre del archivo, título y carpetas jerárquicas, activar o desactivar indicaciones de giro y POIs guardados mediante interruptores deslizantes con contador en tiempo real y conservar tus preferencias entre sesiones.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "Explorador de POIs de OpenStreetMap (Nominatim)",
                    "desc": "Nueva herramienta en la pestaña POIs para descubrir cimas, collados, miradores, fuentes, refugios, patrimonio y servicios dentro del área visible del mapa. Combina búsqueda por etiquetas OSM y topónimos clave, acumula hallazgos sin duplicados, filtra por distancia a la ruta activa y permite guardarlos en un toque o integrarlos directamente en el trazado.",
                    "icon": "ui-icons/fi-rr-search.svg"
                },
                {
                    "title": "Mini guía desplegable en el explorador de POIs",
                    "desc": "Nueva guía interactiva («Saber más») en el selector de categorías con recomendaciones de encuadre, uso de filtros sobre ruta y funcionamiento de la cobertura de nombres en OpenStreetMap.",
                    "icon": "ui-icons/fi-rr-map.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.6 - Mejoras y Correcciones",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Exportación limpia sin POIs duplicados en KML, KMZ y GPX",
                    "desc": "Optimización del motor de exportación para evitar que los POIs incluidos como puntos de paso en la ruta se dupliquen en la carpeta de waypoints genéricos, conservándolos una única vez en la sección de Puntos de Interés con su icono SVG y descripción.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.5 (01/12/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Exportación en formato KMZ con iconos offline integrados",
                    "desc": "Nueva opción de exportación en archivo comprimido .kmz que empaqueta el trazado junto con los iconos SVG locales de indicaciones de giro, glorietas y POIs personalizados para su visualización completa sin conexión en OruxMaps y visores compatibles.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "POIs integrables en el trazado de la ruta",
                    "desc": "Posibilidad de incluir cualquier Punto de Interés como punto de paso activo en la ruta (desde su ficha o con acceso rápido en la lista), conservando su icono personalizado en el mapa con indicador numérico de orden.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Creación rápida de POIs por coordenadas, enlace geo: y Nominatim",
                    "desc": "Nueva tarjeta unificada en la pestaña POIs para añadir puntos desde la diana central, pegando coordenadas decimales o URIs geo:, o buscando lugares directamente mediante el buscador Nominatim.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "title": "Catálogo de iconos de dirección, giros y glorietas",
                    "desc": "Nueva pestaña Dirección / Giros con 26 iconos de señalización (giros, desvíos, bifurcaciones y las 7 salidas de glorieta) para señalizar maniobras clave sobre el mapa y en exportación.",
                    "icon": "ui-icons/fi-rr-map.svg"
                },
                {
                    "title": "Ampliación de perfiles de planificación",
                    "desc": "Incorporación de nuevos perfiles de enrutamiento para adaptar con mayor precisión el cálculo de trazados según la actividad y el terreno.",
                    "icon": "ui-icons/fi-rr-user-roadmap.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.4.1 (29/11/26) - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Ajuste automático al camino y aviso visual de puntos",
                    "desc": "Ajuste automático de puntos al camino más cercano en un radio de 25 metros (excepto en tramos Punto a punto), con aviso en el banner y borde naranja en marcadores que queden fuera de rango.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.4 (27/11/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Pestaña Acciones en Gestión de Ruta",
                    "desc": "Nueva pestaña Acciones con Viaje de ida y vuelta (mismo camino o final a principio), invertir sentido de la ruta, ocultar puntos intermedios y eliminar puntos intermedios conservando el trazado.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Indicadores de giro en exportación",
                    "desc": "Opción para incluir indicadores de dirección de BRouter en GPX y KML",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.4 - Corrección de Errores",
                    "icon": "ui-icons/fi-rr-bug.svg"
                },
                {
                    "title": "Conmutación de rutas alternativas",
                    "desc": "Corregido el fallo al alternar entre rutas alternativas que provocaba inconsistencias al cambiar de ruta activa.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.3.3 (25/11/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Nuevos estilos OtroMundoTopo y Thunderforest",
                    "desc": "Se incorporan el estilo vectorial OtroMundoTopo y los estilos de Thunderforest (Outdoors y OpenCycleMap)",
                    "icon": "ui-icons/fi-rr-map.svg"
                },
                {
                    "title": "Nuevas capas de relieve, pendientes y orientación",
                    "desc": "Se añaden en el panel de mapas capas en tiempo real basadas en DEM para sombreado de relieve (hillshade con dirección e intensidad ajustables), mapa de pendientes en grados (con umbral mínimo, paletas y leyenda) y orientación de laderas (8 rumbos o solana/umbría).",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.3.3 - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "OtroMundo, Etiquetas de rutas",
                    "desc": "Se añaden las etiquetas de rutas de senderismo a los senderos registrados para estilo OtroMundo.",
                    "icon": "ui-icons/fi-rr-map.svg"
                },
                {
                    "title": "Opción Compartir en exportación de rutas para PC",
                    "desc": "Se incorpora el botón Compartir junto a la descarga del archivo para enviar directamente el track generado (KML o GPX) a aplicaciones de mensajería o gestor de archivos mediante el menú nativo del dispositivo.",
                    "icon": "ui-icons/fi-rr-share.svg"
                },
                {
                    "title": "Waypoint al importar ruta",
                    "desc": "Al importar un track GPX o KML, los waypoint ya no se interpretan como puntos de ruta ahora se dibujan como marcadores junto con el trazado original como referencia visual mientras adaptas o editas la ruta.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.3.2 (23/11/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Capa de referencia violeta al importar tracks",
                    "desc": "Al importar un track GPX o KML, se dibuja por debajo una capa semitransparente violeta con el trazado original como referencia visual mientras adaptas o editas la ruta.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Gestor de POIs mejorado y más ágil",
                    "desc": "Modo de colocación continuo para crear puntos sin salir de la herramienta, catálogo completo de iconos topográficos con buscador en español, etiquetas tipográficas sin cápsula visibles al pasar la diana o el ratón (o siempre activas) y movimiento controlado únicamente desde la ficha del POI.",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.3.2 - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Opción Compartir en exportación de rutas",
                    "desc": "Se incorpora el botón Compartir junto a la descarga del archivo para enviar directamente el track generado (KML o GPX) a OruxMaps, aplicaciones de mensajería o gestor de archivos mediante el menú nativo del dispositivo.",
                    "icon": "ui-icons/fi-rr-share.svg"
                },
                {
                    "title": "Modo de edición más limpio y preciso",
                    "desc": "Ajustes en el bloqueo de puntos y marcadores al finalizar una ruta, mejor distribución de altura en el panel de Puntos, Segmentos y POIs, y visibilidad inmediata de los marcadores al cargar el mapa.",
                    "icon": "ui-icons/fi-rr-pencil.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.3.1 (20/11/26) - Versión Demo / Test",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Puntos de Interés (POIs) Personalizados (Demo / Test)",
                    "desc": "Nueva herramienta en fase de pruebas para añadir, editar, mover y categorizar POIs (Agua, Cimas, Refugios, Miradores, Precauciones) sin alterar el trazado de la ruta. Incluye pestaña dedicada en la lista lateral y exportación integrada en GPX y KML (con iconos personalizados).",
                    "icon": "ui-icons/fi-rr-map-marker-plus.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.3 (18/11/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Botón Finalizar / Reanudar Edición (Dual)",
                    "desc": "Nuevo botón flotante inteligente que congela la edición de la ruta, bloquea nuevos puntos y cambia de color corporativo para permitir explorar el mapa cómodamente.",
                    "icon": "ui-icons/fi-rr-check.svg"
                },
                {
                    "title": "Control 2D / 3D independiente y Brújula Norte",
                    "desc": "Añadido un botón flotante dedicado para alternar suavemente entre vista cenital (2D) e inclinada (3D), y la brújula ahora resetea exclusivamente el rumbo hacia el Norte sin alterar la inclinación.",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "title": "Optimización de cursor en PC",
                    "desc": "Ocultación automática de la retícula central cuando se utiliza ratón, dejando el cursor de precisión como único indicador visual.",
                    "icon": "ui-icons/fi-rr-computer.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.2.1 (16/11/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Integración con OruxMaps",
                    "desc": "Nuevo asistente en ajustes para configurar GeoIntents de envío rápido desde OruxMaps y descargar el mapa vectorial OtroMundo.map.json (con tu API Key o como plantilla limpia).",
                    "icon": "ui-icons/logo_rojo.png"
                },
                {
                    "isHeader": true,
                    "title": "V1.2.1 - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Calibración precisa de Rutas Circulares",
                    "desc": "Nuevo algoritmo iterativo que ajusta el radio según la sinuosidad real del terreno y el perfil elegido para evitar que la ruta sobrepase la distancia objetivo.",
                    "icon": "ui-icons/fi-rr-rotate-right.svg"
                },
                {
                    "title": "Importador de tracks optimizado",
                    "desc": "Eliminada la opción de trazado recto manual al convertir archivos GPX o KML externos para garantizar una adaptación fiel sobre senderos y caminos.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Control total de inclinación 3D",
                    "desc": "Eliminado el tope de inclinación del mapa para disfrutar de vistas panorámicas a ras de suelo sin restricciones.",
                    "icon": "ui-icons/fi-rr-mountains.svg"
                },
                {
                    "title": "Validación de Perfiles de Enrutamiento",
                    "desc": "Nuevo panel de perfiles optimizado con validación explícita mediante botón de confirmación y aviso contextual para recálculo global o futuro.",
                    "icon": "ui-icons/fi-rr-user-roadmap.svg"
                },
                {
                    "title": "Mejoras de uso en PC",
                    "desc": "El clic izquierdo añade puntos directamente al final en orden secuencial sin depender del candado táctil, y se añade soporte para la barra espaciadora.",
                    "icon": "ui-icons/fi-rr-computer.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.0 (13/11/26) - Novedades",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Estilo propio OtroMundo",
                    "desc": "Nuevo mapa vectorial personalizado basado en MapTiler & Esri, diseñado para ofrecer máxima claridad para planificar.",
                    "icon": "ui-icons/fi-rr-map.svg"
                },
                {
                    "title": "Rutas Circulares",
                    "desc": "Nueva herramienta para generar rutas circulares automáticas eligiendo rumbo y distancia total aproximada.",
                    "icon": "ui-icons/fi-rr-rotate-right.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.0 - Mejoras",
                    "icon": "ui-icons/fi-rr-tools.svg"
                },
                {
                    "title": "Memoria de última ubicación",
                    "desc": "La aplicación recuerda automáticamente tu última posición y nivel de zoom al volver a abrirla.",
                    "icon": "ui-icons/fi-rr-location-crosshairs.svg"
                },
                {
                    "title": "Perfil Punto a Punto",
                    "desc": "Redefinición del perfil recto manual para mayor precisión en trazados libres fuera de senderos.",
                    "icon": "ui-icons/fi-rr-user-roadmap.svg"
                },
                {
                    "title": "Exportación de rutas rectas y mixtas",
                    "desc": "Compatibilidad completa para exportar tramos manuales punto a punto en formatos KML y GPX.",
                    "icon": "ui-icons/fi-rr-file-download.svg"
                },
                {
                    "title": "Buscador Nominatim mejorado",
                    "desc": "Nuevo campo de entrada (input) optimizado en el banner superior para buscar ubicaciones sin pérdida de texto.",
                    "icon": "ui-icons/fi-rr-search.svg"
                },
                {
                    "isHeader": true,
                    "title": "V1.0 - Corrección de Errores",
                    "icon": "ui-icons/fi-rr-bug.svg"
                },
                {
                    "title": "Persistencia de trazas",
                    "desc": "Solucionado el fallo que borraba la ruta dibujada al cambiar entre diferentes mapas base.",
                    "icon": "ui-icons/fi-rr-route.svg"
                },
                {
                    "title": "Protección contra salidas accidentales",
                    "desc": "Añadida confirmación de doble toque en el botón o gesto atrás de Android para evitar cerrar la aplicación por error.",
                    "icon": "ui-icons/fi-rr-lock.svg"
                },
                {
                    "isHeader": true,
                    "title": "V0.0 (7/11/26) - Lanzamiento",
                    "icon": "ui-icons/fi-rr-star.svg"
                },
                {
                    "title": "Versión inicial",
                    "desc": "Publicación base de OtroMundo Planificador de Rutas con cálculo BRouter, gráficas de elevación y gestión de tramos.",
                    "icon": "ui-icons/fi-rr-route.svg"
                }
        ]
};