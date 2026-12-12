# 🎧 Morado Sounds · PDF a audio

Sube un PDF y descárgalo como audio MP3, narrado con voz de narradora o narrador.

- **Privado:** todo ocurre en tu dispositivo. El PDF y el audio no se suben a ningún servidor.
- **Gratis y sin backend:** es un sitio estático que se publica en GitHub Pages.
- **Rápido:** la voz se genera en paralelo con varios Web Workers.
- **Con biblioteca:** los audios quedan guardados en el dispositivo y no se vuelven a procesar.
- **Pensado para el celular:** funciona en iPhone y Android, con la navegación abajo, al alcance del pulgar.

## Cómo funciona el proceso

```
PDF ──► 1. Extraer texto ──► 2. Dividir en frases ──► 3. Narrar en paralelo ──► 4. Codificar ──► 5. Guardar
        (pdf.js)             (Intl.Segmenter)          (Piper, N workers)        (lamejs)        (IndexedDB)
```

### 1. Extraer el texto (`app.js`)
[pdf.js](https://mozilla.github.io/pdf.js/) lee cada página del PDF. Después, `lineasAParrafos` une las líneas en párrafos:
- Une las palabras partidas por un guion al final de línea.
- Descarta los números de página sueltos.
- Detecta los saltos de párrafo.

El texto se muestra en un cuadro editable, para que la persona corrija o recorte antes de narrar.

Los PDF escaneados (imágenes) no tienen texto y se avisa al usuario. Para esos haría falta OCR.

### 2. Dividir en frases
`trocear` separa el texto en párrafos y frases con `Intl.Segmenter`. Las frases de más de 320 caracteres se parten por comas, porque las muy largas empeoran la voz. Cada frase recuerda si cierra un párrafo, para dar una pausa mayor.

### Capítulos (`capitulos.js`)
El libro se divide para poder **escuchar los primeros capítulos mientras se generan los demás**:

1. Si el PDF trae índice (marcadores), se usa ese. La precisión es por página.
2. Si no, se buscan líneas como "Capítulo 1", "Prólogo" o "Parte II".
3. Si tampoco hay, se divide en partes de unos 10 minutos.

También se detectan como títulos las líneas cortas en MAYÚSCULAS, las estaciones (Primavera, Verano…) y los números romanos. Un subtítulo conserva el nombre de su relato ("UNA ESTACIÓN DE AMOR · VERANO"). Los encabezados repetidos en muchas páginas se descartan.

Cada parte muestra **de qué página a qué página va** (páginas del PDF, no los números impresos). Para eso el texto lleva marcas `[pág. N]`, que no se narran.

Además de esas palabras, se toma como título el texto con letra claramente más grande que la del cuerpo. Dos líneas de título seguidas se unen ("Capítulo 1 · El bosque"). El nombre del libro sale de los metadatos del PDF o del nombre del archivo, y se puede corregir. El reproductor y la pantalla de bloqueo muestran el libro y el capítulo que suena.

Cada capítulo aparece en el texto como una línea `## Título`, que se puede editar, añadir o borrar. Los capítulos de más de 2000 palabras se parten en tramos.

Cada capítulo se guarda **apenas termina**. Si se cancela o se cierra la página, al subir de nuevo el mismo PDF con los mismos ajustes solo se procesan los que faltan.

### 3. Narrar en paralelo (`worker.js`)
Esta es la parte pesada: la síntesis de voz es más del 90 % del tiempo total.

- La voz es un modelo [Piper](https://github.com/rhasspy/piper) (VITS en formato ONNX). Se descarga de Hugging Face la primera vez, unos 60 MB, y queda en la caché del navegador.
- Se crean **varios Web Workers**: la mitad de los núcleos de la CPU, con un máximo de 6 en escritorio y de 2 en celulares o equipos con poca memoria.
- Cada worker carga su propia copia del modelo con [onnxruntime-web](https://onnxruntime.ai/) (WebAssembly).
- Las frases se reparten en lotes de 12. Cada worker pide el siguiente cuando termina el suyo, así ninguno queda esperando.
- Dentro de cada worker, [espeak-ng](https://github.com/espeak-ng/espeak-ng) (WASM) convierte el texto en fonemas y el modelo genera el audio.
- El hilo principal recibe los lotes y los pone **en orden**, aunque terminen desordenados.

**Estilo de narrador.** Piper permite ajustar tres parámetros por frase:
- `length_scale`: la velocidad de lectura.
- `noise_scale`: la variación de la entonación.
- `noise_w`: la variación del ritmo.

El estilo *Cuentacuentos* lee más lento (×1.12) y más expresivo, y añade pausas largas tras cada frase (420 ms), cada pregunta o exclamación (520 ms) y cada párrafo (1 s). El estilo *Lectura normal* usa los valores por defecto del modelo.

**Comprobación de voz.** Antes de convertir, un worker narra una frase de prueba y mide su volumen. Si sale muda (se detectó en iPhone), se prueba sin SIMD y luego sin optimizaciones; son modos más lentos pero más compatibles. Además, un capítulo cuyo audio salga sin voz no se guarda.

### 4. Codificar el audio
Cada frase que llega se codifica enseguida a MP3 con [lamejs](https://github.com/zhuker/lamejs). No se espera al final para codificar todo de una vez. Además, el volumen se ajusta según la primera frase con voz.

La persona elige la calidad, que decide cuánto pesa el archivo:

| Calidad | Bitrate | Peso aproximado por hora |
|---|---|---|
| Ligero (por defecto) | 32 kbps | 14 MB |
| Estándar | 64 kbps | 29 MB |
| Muy ligero | 24 kbps | 11 MB |

### 5. Guardar en la biblioteca (`biblioteca.js`)
El audio terminado se guarda en **IndexedDB**, dentro del navegador, junto con su título, duración, voz y fecha.

Cada audio se identifica con una huella SHA-256 de este conjunto: texto + voz + estilo + velocidad + formato + calidad. Si la persona vuelve a pedir lo mismo, se entrega el audio guardado al instante, **sin volver a procesar nada**.

En la pestaña **Biblioteca** los audios se agrupan por libro. Cada libro muestra sus capítulos, con un reproductor que pasa al siguiente, la descarga por capítulo y el texto para leerlo mientras suena. Se pide al navegador que no borre estos datos por falta de espacio (`navigator.storage.persist()`).

> Los audios están en el dispositivo y el navegador donde se crearon. No se sincronizan entre el celular y la computadora, y se pierden si se borran los datos del sitio.

## Uso en celular (iPhone y Android)
- Menú inferior con pestañas "Convertir" y "Biblioteca", botones grandes y campos a 16 px, para que iOS no haga zoom.
- Respeta el área segura del iPhone (muesca y barra inferior).
- Mantiene la pantalla encendida mientras convierte (Wake Lock), cuando el navegador lo permite.
- Usa solo 2 workers, para no agotar la memoria del teléfono.
- En iOS, el botón de reproducir de la muestra puede tener que pulsarse a mano, por la política de autoplay de Safari.

## Estructura del proyecto

| Archivo | Qué hace |
|---|---|
| `index.html` | Estructura de la página: pestañas, pasos y biblioteca |
| `style.css` | Diseño, con enfoque móvil primero |
| `app.js` | Extracción del PDF, reparto del trabajo, codificación e interfaz |
| `worker.js` | Motor de voz (Piper) que corre en cada Web Worker |
| `capitulos.js` | Detección y división en capítulos |
| `player.js` | Reproductor: mini barra, pantalla "Sonando ahora", listas y memoria de posición |
| `muestras/` | Audio corto de cada voz, para elegir |
| `biblioteca.js` | Biblioteca de audios en IndexedDB |

## Voces
Antes de elegir, cada voz tiene un botón ▶ que reproduce una muestra ya grabada (carpeta `muestras/`), sin descargar el modelo.

Narradora (México, alta calidad) por defecto. También hay una narradora de España, un narrador de España, uno de México y dos narradoras en inglés. Las voces provienen de [piper-voices](https://huggingface.co/diffusionstudio/piper-voices) y se agregan en `VOCES`, dentro de `app.js`.

## Ejecutarlo en local
Es un sitio estático, sin compilación. Los workers y la biblioteca necesitan `http://` (no sirve abrir el archivo con `file://`):

```
py -m http.server 8000
```

Luego abre http://localhost:8000.

## Despliegue
Se publica con GitHub Pages desde la rama `main`. Todas las librerías se cargan desde CDN, así que no hay nada que instalar.

## Limitaciones
- Un libro largo puede tardar varios minutos. El tiempo depende de la cantidad de núcleos del dispositivo.
- Es una voz sintética de buena calidad, pero no actúa ni cambia de voz según el personaje.
- Necesita un navegador moderno: Safari 16.4 o superior en iPhone, y Chrome, Edge o Firefox recientes.

## La interfaz
- **Tu biblioteca:** cada libro tiene su portada de color. Dentro están sus partes, con el botón Reproducir o Continuar.
- **Mini reproductor:** siempre visible mientras suena. Al tocarlo se abre la pantalla completa, con barra de avance, saltos de 15 segundos, velocidad de 0.75× a 2× (también en la mini barra, y se recuerda), descarga y el texto para leer.
- **Retoma donde quedaste:** la posición de cada parte se guarda en el dispositivo.
