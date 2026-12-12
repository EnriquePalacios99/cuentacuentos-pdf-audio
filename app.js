// Morado Sounds · PDF a audio, 100% en el navegador.
// pdf.js extrae el texto · se divide en capítulos · Piper (VITS + espeak-ng en WASM) narra en varios workers ·
// lamejs codifica MP3 mientras llegan las frases · cada capítulo se guarda en IndexedDB apenas termina.

import * as pdfjs from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
import * as biblioteca from "./biblioteca.js";
import * as player from "./player.js";
import { esTitulo, esSubtitulo, indiceDelPdf, marcarConIndice, dividir, sinMarcas, paginasDe } from "./capitulos.js";

pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

const HF = "https://huggingface.co/diffusionstudio/piper-voices/resolve/main";
const VOCES = {
  "es_MX-claude-high": { ruta: "es/es_MX/claude/high/es_MX-claude-high.onnx", nombre: "Narradora · México" },
  "es_ES-sharvard-mujer": { ruta: "es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx", nombre: "Narradora · España", hablante: 1 },
  "es_ES-davefx-medium": { ruta: "es/es_ES/davefx/medium/es_ES-davefx-medium.onnx", nombre: "Narrador · España" },
  "es_MX-ald-medium": { ruta: "es/es_MX/ald/medium/es_MX-ald-medium.onnx", nombre: "Narrador · México" },
  "en_US-hfc_female-medium": { ruta: "en/en_US/hfc_female/medium/en_US-hfc_female-medium.onnx", nombre: "English · Narrator" },
  "en_GB-alba-medium": { ruta: "en/en_GB/alba/medium/en_GB-alba-medium.onnx", nombre: "English · Narrator UK" },
};

// Estilos: ritmo (length), expresividad (noise, noiseW) y pausas en ms tras cada frase/párrafo.
const ESTILOS = {
  cuento: { length: 1.12, noise: 1.15, noiseW: 1.1, pausa: { ".": 420, "?": 520, "!": 520, "…": 700, parrafo: 1000 } },
  normal: { length: 1.0, noise: 1.0, noiseW: 1.0, pausa: { ".": 220, "?": 250, "!": 250, "…": 350, parrafo: 550 } },
};

const TAM_TAREA = 12; // frases por lote que se reparten entre workers

const $ = (id) => document.getElementById(id);
const esMovil = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
let cancelado = false;
let trabajadores = [];
let abortar = null; // rechaza la narración en curso al cancelar

// ---------- Pestañas ----------

function mostrar(vista) {
  const esBib = vista === "biblioteca";
  $("vistaConvertir").hidden = esBib;
  $("vistaBiblioteca").hidden = !esBib;
  $("tabConvertir").setAttribute("aria-selected", String(!esBib));
  $("tabBiblioteca").setAttribute("aria-selected", String(esBib));
  if (esBib) pintarBiblioteca();
  window.scrollTo({ top: 0 });
}
$("tabConvertir").addEventListener("click", () => mostrar("convertir"));
$("tabBiblioteca").addEventListener("click", () => mostrar("biblioteca"));

// ---------- Voces: tarjetas con muestra grabada ----------

const audioDeVoz = new Audio();
let botonSonando = null;
const pararMuestraDeVoz = () => {
  audioDeVoz.pause();
  if (botonSonando) botonSonando.textContent = "▶";
  botonSonando = null;
};
audioDeVoz.addEventListener("ended", pararMuestraDeVoz);

for (const opcion of $("voz").options) {
  const fila = document.createElement("div");
  fila.className = "voz";
  const elegir = document.createElement("button");
  elegir.type = "button";
  elegir.className = "elegir";
  elegir.setAttribute("role", "radio");
  elegir.dataset.voz = opcion.value;
  elegir.textContent = opcion.textContent;
  const oir = document.createElement("button");
  oir.type = "button";
  oir.className = "oir";
  oir.textContent = "▶";
  oir.setAttribute("aria-label", `Escuchar a ${opcion.textContent}`);
  elegir.addEventListener("click", () => { $("voz").value = opcion.value; marcarVoz(); });
  oir.addEventListener("click", () => {
    const eraEsta = botonSonando === oir;
    pararMuestraDeVoz();
    if (eraEsta) return;
    botonSonando = oir;
    oir.textContent = "⏸";
    audioDeVoz.src = `muestras/${opcion.value}.mp3`;
    audioDeVoz.play().catch(pararMuestraDeVoz);
  });
  fila.append(elegir, oir);
  $("voces").append(fila);
}
function marcarVoz() {
  for (const b of $("voces").querySelectorAll(".elegir")) {
    const si = b.dataset.voz === $("voz").value;
    b.setAttribute("aria-checked", String(si));
    b.parentElement.classList.toggle("elegida", si);
  }
}
marcarVoz();

// ---------- 1. PDF → texto con capítulos ----------

const zona = $("zona");
$("archivo").addEventListener("change", (e) => e.target.files[0] && cargarPdf(e.target.files[0]));
zona.addEventListener("keydown", (e) => (e.key === "Enter" || e.key === " ") && $("archivo").click());
["dragenter", "dragover"].forEach((t) => zona.addEventListener(t, (e) => { e.preventDefault(); zona.classList.add("encima"); }));
["dragleave", "drop"].forEach((t) => zona.addEventListener(t, (e) => { e.preventDefault(); zona.classList.remove("encima"); }));
zona.addEventListener("drop", (e) => { const f = e.dataTransfer.files[0]; if (f) cargarPdf(f); });

async function cargarPdf(archivo) {
  const info = $("infoPdf");
  info.className = "nota";
  info.textContent = "Leyendo el PDF…";
  try {
    const doc = await pdfjs.getDocument({ data: await archivo.arrayBuffer() }).promise;
    const contenidos = [];
    for (let i = 1; i <= doc.numPages; i++) {
      contenidos.push(await (await doc.getPage(i)).getTextContent());
      info.textContent = `Leyendo página ${i} de ${doc.numPages}…`;
    }
    const cuerpo = letraDelCuerpo(contenidos);
    const repetidas = lineasRepetidas(contenidos);
    const paginas = contenidos.map((c) => lineasAParrafos(c.items, cuerpo, repetidas));
    const indice = await indiceDelPdf(doc);
    const marcadas = paginas.map((t, i) => (t ? `[pág. ${i + 1}]\n\n${t}` : ""));
    const texto = (indice.length ? marcarConIndice(marcadas, indice) : marcadas.filter(Boolean).join("\n\n")).trim();
    if (!paginas.some(Boolean)) {
      info.className = "nota error";
      info.textContent = "Este PDF no tiene texto seleccionable (probablemente es escaneado). Prueba con otro.";
      return;
    }
    info.textContent = `“${archivo.name}” · ${doc.numPages} página${doc.numPages > 1 ? "s" : ""}`;
    $("texto").value = texto;
    $("libro").value = await tituloDelLibro(doc, archivo);
    actualizarConteo();
    $("paso2").hidden = $("paso3").hidden = false;
    $("paso4").hidden = true;
    $("paso2").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    console.error(err);
    info.className = "nota error";
    info.textContent = err?.name === "PasswordException"
      ? "El PDF está protegido con contraseña."
      : "No se pudo leer el archivo. ¿Seguro que es un PDF?";
  }
}

// Tamaño de letra del cuerpo del libro: el que más caracteres ocupa.
function letraDelCuerpo(contenidos) {
  const peso = new Map();
  for (const c of contenidos) for (const it of c.items) {
    const h = Math.round(it.height * 2) / 2;
    if (h) peso.set(h, (peso.get(h) || 0) + it.str.length);
  }
  return [...peso].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
}

// Encabezados y pies que se repiten en muchas páginas (nombre del libro, autor): no son capítulos.
function lineasRepetidas(contenidos) {
  const veces = new Map();
  for (const c of contenidos) {
    const lineas = c.items.map((it) => it.str + (it.hasEOL ? "\n" : "")).join("")
      .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
    for (const l of new Set([...lineas.slice(0, 2), ...lineas.slice(-2)])) veces.set(l, (veces.get(l) || 0) + 1);
  }
  const minimo = Math.max(3, Math.ceil(contenidos.length * 0.25));
  return new Set([...veces].filter(([l, n]) => n >= minimo && l.length <= 60 && !/[.,;:!?…"»”]$/.test(l) && !esSubtitulo(l)).map(([l]) => l));
}

// Une las líneas de una página en párrafos y marca los títulos (por su texto o por su letra grande).
function lineasAParrafos(items, cuerpo, repetidas) {
  const lineas = [];
  let t = "", h = 0;
  const cerrar = () => { lineas.push({ t: t.replace(/\s+/g, " ").trim(), h }); t = ""; h = 0; };
  for (const it of items) {
    t += it.str;
    if (it.str.trim()) h = Math.max(h, it.height);
    if (it.hasEOL) cerrar();
  }
  cerrar();

  const util = lineas.filter((l) => l.t && !/^\d{1,4}$/.test(l.t));
  const largoMax = Math.max(1, ...util.map((l) => l.t.length));
  let salida = "";
  let trasTitulo = false; // "Capítulo 1" + "El bosque" en líneas seguidas = un solo título
  for (const { t: l, h: alto } of lineas) {
    if (!l) { if (!trasTitulo) salida = salida.trimEnd() + "\n\n"; continue; }
    if (/^\d{1,4}$/.test(l) || repetidas.has(l)) continue; // número de página o encabezado repetido
    const grande = cuerpo && alto >= cuerpo * 1.2 && l.length <= 80 && /\p{L}{2}/u.test(l) && !/[.,;]$/.test(l);
    if (grande || esTitulo(l)) {
      salida = trasTitulo ? `${salida.trimEnd()} · ${l}\n\n` : `${salida.trimEnd()}\n\n## ${l}\n\n`;
      trasTitulo = true;
      continue;
    }
    trasTitulo = false;
    if (/[A-Za-zÁÉÍÓÚáéíóúñÑ]-$/.test(l)) { salida += l.slice(0, -1); continue; } // pala-\nbra
    const finFrase = /[.!?…:»"”)]$/.test(l);
    const corta = l.length < largoMax * 0.8;
    salida += l + (finFrase && corta ? "\n\n" : " ");
  }
  return salida.replace(/\n{3,}/g, "\n\n").trim();
}

// Título del libro: el de los metadatos del PDF si es razonable; si no, el nombre del archivo.
async function tituloDelLibro(doc, archivo) {
  const meta = await doc.getMetadata().catch(() => null);
  const t = meta?.info?.Title?.trim();
  if (t && t.length > 3 && !/^(untitled|sin t[ií]tulo|microsoft word|documento?\d*)|\.(docx?|pdf|indd)$/i.test(t)) return t;
  return archivo.name.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim() || "audio";
}

const textarea = $("texto");
textarea.addEventListener("input", actualizarConteo);
function actualizarConteo() {
  const palabras = (sinMarcas(textarea.value).match(/\S+/g) || []).length;
  const minutos = Math.max(1, Math.round(palabras / 140));
  const caps = dividir(textarea.value);
  const n = caps.length;
  $("indice").replaceChildren(...caps.map((c) => {
    const li = document.createElement("li");
    const t = document.createElement("span");
    t.textContent = c.titulo;
    const p = document.createElement("small");
    p.textContent = paginasDe(c);
    li.append(t, p);
    return li;
  }));
  $("conteo").textContent = `${palabras.toLocaleString("es")} palabras · unos ${minutos} min de audio · ${n} ${n === 1 ? "capítulo" : "capítulos"}`;
}
$("vel").addEventListener("input", (e) => ($("velOut").textContent = Number(e.target.value).toFixed(2) + "×"));

// ---------- 2. Texto → frases ----------

function trocear(texto) {
  const seg = new Intl.Segmenter("es", { granularity: "sentence" });
  const piezas = [];
  for (const parrafo of texto.split(/\n\s*\n/)) {
    const p = parrafo.replace(/\s+/g, " ").trim();
    if (!p) continue;
    const frases = [...seg.segment(p)].map((s) => s.segment.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
    frases.forEach((f, i) => {
      for (const sub of partirLargas(f)) piezas.push({ texto: sub, fin: "frase" });
      if (i === frases.length - 1) piezas[piezas.length - 1].fin = "parrafo";
    });
  }
  return piezas;
}

// Frases muy largas degradan la voz: se parten por comas o espacios.
function partirLargas(f, max = 320) {
  if (f.length <= max) return [f];
  const partes = [];
  let resto = f;
  while (resto.length > max) {
    let corte = Math.max(resto.lastIndexOf(", ", max), resto.lastIndexOf("; ", max));
    if (corte < max * 0.4) corte = resto.lastIndexOf(" ", max);
    if (corte <= 0) corte = max;
    partes.push(resto.slice(0, corte + 1).trim());
    resto = resto.slice(corte + 1).trim();
  }
  if (resto) partes.push(resto);
  return partes;
}

function pausaTras(pieza, estilo) {
  if (pieza.fin === "parrafo") return estilo.pausa.parrafo;
  const ultimo = pieza.texto.replace(/["»”')\]\s]+$/, "").slice(-1);
  return estilo.pausa[ultimo] ?? estilo.pausa["."];
}

// ---------- 3. Voz: descarga y caché ----------

async function descargar(url, onProgreso) {
  const cache = await caches.open("cuentacuentos-voces-v1").catch(() => null);
  const guardado = cache && (await cache.match(url));
  if (guardado) return guardado.arrayBuffer();
  const resp = await fetch(url);
  if (!resp.ok) throw new Error(`No se pudo descargar la voz (${resp.status})`);
  const total = Number(resp.headers.get("content-length")) || 0;
  const lector = resp.body.getReader();
  const trozos = [];
  let recibido = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    trozos.push(value);
    recibido += value.length;
    onProgreso?.(recibido, total);
  }
  const blob = new Blob(trozos);
  cache?.put(url, new Response(blob)).catch(() => {});
  return blob.arrayBuffer();
}

const datosVoz = {};
async function cargarDatosVoz(id) {
  if (datosVoz[id]) return datosVoz[id];
  const ruta = `${HF}/${VOCES[id].ruta}`;
  const config = JSON.parse(new TextDecoder().decode(await descargar(ruta + ".json")));
  const modelo = await descargar(ruta, (r, t) =>
    estado(`Descargando la voz… ${(r / 1e6).toFixed(0)}${t ? ` de ${(t / 1e6).toFixed(0)}` : ""} MB`));
  return (datosVoz[id] = { config, modelo, hablante: VOCES[id].hablante || 0 });
}

// ---------- 4. Narración en paralelo ----------

// Cuántos workers usar: la mitad de los núcleos, con tope según dispositivo y memoria.
function tamPool() {
  const nucleos = navigator.hardwareConcurrency || 4;
  let n = Math.min(Math.floor(nucleos / 2), esMovil ? 2 : 6);
  if (navigator.deviceMemory && navigator.deviceMemory <= 4) n = Math.min(n, 2);
  return Math.max(1, n);
}

function cerrarTrabajadores() {
  trabajadores.forEach((w) => w.terminate());
  trabajadores = [];
}

// Devuelve el worker listo, o null si en ese modo la voz sale muda.
function iniciarTrabajador(datos, modo, probar) {
  return new Promise((resolve, reject) => {
    const w = new Worker("worker.js");
    trabajadores.push(w);
    w.onerror = (e) => reject(new Error(e.message || "Error al iniciar el motor de voz"));
    w.onmessage = ({ data }) => {
      if (data.tipo === "listo") resolve(w);
      else if (data.tipo === "mudo") { w.terminate(); resolve(null); }
      else if (data.tipo === "error") reject(new Error(data.mensaje));
    };
    w.postMessage({ tipo: "init", modelo: datos.modelo.slice(0), config: datos.config, hablante: datos.hablante, modo, probar });
  });
}

const MODOS = [0, 1, 2]; // ver worker.js

// El conjunto de motores se crea una vez y se reutiliza para todos los capítulos.
async function crearPool(idVoz) {
  estado("Preparando la voz…");
  const datos = await cargarDatosVoz(idVoz);
  const n = tamPool();
  cerrarTrabajadores();
  const hecho = new Promise((_, reject) => (abortar = () => reject(new Error("cancelado"))));
  hecho.catch(() => {});

  // El primer motor se prueba: si la voz sale muda, se pasa a un modo más compatible.
  let preferido = 0;
  try { preferido = Number(localStorage.getItem("modoMotor")) || 0; } catch { /* modo privado */ }
  let primero = null, modo, fallo = null;
  for (const m of [preferido, ...MODOS.filter((x) => x !== preferido)]) {
    estado("Comprobando que la voz suene…");
    try { primero = await Promise.race([iniciarTrabajador(datos, m, true), hecho]); }
    catch (e) { if (e.message === "cancelado") throw e; fallo = e; cerrarTrabajadores(); continue; }
    if (primero) { modo = m; break; }
  }
  if (!primero) throw fallo || new Error("silencio");
  try { localStorage.setItem("modoMotor", modo); } catch { /* modo privado */ }

  if (n > 1) estado(`Iniciando ${n} motores de voz en paralelo…`);
  const resto = await Promise.race([Promise.all(Array.from({ length: n - 1 }, () => iniciarTrabajador(datos, modo, false))), hecho]);
  return { pool: [primero, ...resto], sr: datos.config.audio.sample_rate };
}

// Narra un texto y entrega el audio en orden a `onPcm` según va llegando.
async function narrar({ pool, sr }, texto, { estilo: nombreEstilo, velocidad }, onPcm, onFrases) {
  const estilo = ESTILOS[nombreEstilo];
  const piezas = trocear(texto);
  const tareas = [];
  for (let i = 0; i < piezas.length; i += TAM_TAREA) tareas.push(piezas.slice(i, i + TAM_TAREA));
  const resultados = new Array(tareas.length);
  let siguiente = 0, aEntregar = 0, muestras = 0, pico = 0;

  const entregar = () => {
    while (resultados[aEntregar]) {
      const pcms = resultados[aEntregar];
      resultados[aEntregar] = null;
      tareas[aEntregar].forEach((pieza, j) => {
        if (pcms[j].length) {
          for (const x of pcms[j]) if (Math.abs(x) > pico) pico = Math.abs(x);
          onPcm(pcms[j]); muestras += pcms[j].length;
        }
        const sil = new Float32Array(Math.round((pausaTras(pieza, estilo) / 1000) * sr));
        onPcm(sil); muestras += sil.length;
      });
      aEntregar++;
    }
  };

  await new Promise((resolve, reject) => {
    abortar = () => reject(new Error("cancelado"));
    if (cancelado) return abortar();
    if (!tareas.length) return resolve();
    let pendientes = tareas.length;
    const darTarea = (w) => {
      if (siguiente >= tareas.length) return;
      const id = siguiente++;
      w.postMessage({ tipo: "tarea", id, textos: tareas[id].map((p) => p.texto), estilo, velocidad });
    };
    for (const w of pool) {
      w.onerror = (e) => reject(new Error(e.message || "Error en el motor de voz"));
      w.onmessage = ({ data }) => {
        if (data.tipo === "error") return reject(new Error(data.mensaje));
        if (data.tipo !== "hecha") return;
        resultados[data.id] = data.pcms;
        entregar();
        onFrases?.(tareas[data.id].reduce((a, p) => a + p.texto.length, 0));
        if (--pendientes === 0) resolve();
        else darTarea(w);
      };
      darTarea(w);
    }
  });
  if (tareas.length && pico < 0.03) {
    try { localStorage.removeItem("modoMotor"); } catch { /* modo privado */ }
    throw new Error("silencio");
  }
  return muestras / sr;
}

function formatoTiempo(s) {
  s = Math.round(s);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

// ---------- 5. Audio → MP3 (se codifica mientras llegan las frases) ----------

function crearSalida(kbps, sr) {
  const partes = [];
  const enc = new lamejs.Mp3Encoder(1, sr, kbps);
  let ganancia = null;
  return {
    add(f32) {
      if (ganancia === null) { // sube el volumen según la primera frase con voz
        let pico = 0;
        for (let i = 0; i < f32.length; i++) pico = Math.max(pico, Math.abs(f32[i]));
        if (pico > 0.05) ganancia = Math.min(1.8, Math.max(1, 0.7 / pico));
      }
      const k = (ganancia ?? 1) * 32767;
      const i16 = new Int16Array(f32.length);
      for (let i = 0; i < f32.length; i++) i16[i] = Math.max(-32768, Math.min(32767, f32[i] * k));
      const r = enc.encodeBuffer(i16);
      if (r.length) partes.push(new Uint8Array(r));
    },
    finish() {
      const fin = enc.flush();
      if (fin.length) partes.push(new Uint8Array(fin));
      return new Blob(partes, { type: "audio/mpeg" });
    },
  };
}

// ---------- Interfaz de conversión ----------

let wakeLock = null;

async function mantenerPantalla(si) {
  try {
    if (si) wakeLock = await navigator.wakeLock?.request("screen");
    else { await wakeLock?.release(); wakeLock = null; }
  } catch { /* no disponible */ }
}
// iOS suelta el bloqueo al cambiar de app: se vuelve a pedir al regresar.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && !$("cancelar").hidden) mantenerPantalla(true);
});

function ocupado(si) {
  $("generar").disabled = $("muestra").disabled = si;
  $("cancelar").hidden = !si;
  $("progreso").hidden = false;
  mantenerPantalla(si);
}
function estado(t, error = false) { $("estado").textContent = t; $("estado").className = "nota" + (error ? " error" : ""); }
const avance = (f) => ($("relleno").style.width = `${Math.round(f * 100)}%`);
const ajustes = () => ({ voz: $("voz").value, estilo: $("estilo").value, velocidad: Number($("vel").value), kbps: Number($("calidad").value) });

$("cancelar").addEventListener("click", () => { cancelado = true; abortar?.(); cerrarTrabajadores(); });

$("muestra").addEventListener("click", async () => {
  const primero = dividir(textarea.value)[0];
  if (!primero) return;
  const frases = trocear(primero.texto).slice(0, 3).map((p) => p.texto).join(" ");
  const cfg = ajustes();
  cancelado = false;
  ocupado(true);
  avance(0);
  try {
    const motor = await crearPool(cfg.voz);
    const salida = crearSalida(cfg.kbps, motor.sr);
    estado("Creando la muestra…");
    await narrar(motor, frases, cfg, (p) => salida.add(p));
    const a = $("audioMuestra");
    a.src = URL.createObjectURL(salida.finish());
    a.hidden = false;
    avance(1);
    estado("Muestra lista: pulsa ▶ para escucharla.");
    a.play().catch(() => {}); // iOS puede exigir pulsar ▶
  } catch (e) {
    manejarError(e);
  } finally {
    cerrarTrabajadores();
    ocupado(false);
  }
});

$("generar").addEventListener("click", async () => {
  cancelado = false;
  const caps = dividir(textarea.value);
  if (!caps.length) return;
  const cfg = ajustes();
  const libro = $("libro").value.trim() || "Mi libro";
  const firma = [cfg.voz, cfg.estilo, cfg.velocidad, "mp3", cfg.kbps];
  ocupado(true);
  avance(0);
  try {
    const libroId = await biblioteca.huella([libro, ...firma]);
    const modelo = { id: libroId, titulo: libro, pistas: caps.map((c) => ({ titulo: c.titulo, desde: c.desde, hasta: c.hasta })) };
    const actualizar = player.listaDePistas($("salidaCapitulos"), modelo);
    const listo = (i, a) => { Object.assign(modelo.pistas[i], a); actualizar(i); player.pistaLista(modelo, i); };
    $("tituloListo").textContent = caps.length > 1 ? "Tus capítulos" : "Tu audio";
    $("paso4").hidden = false;

    // Lo que ya está en la biblioteca no se vuelve a procesar (también sirve para continuar un libro a medias).
    const guardados = await biblioteca.listar().catch(() => []);
    const porClave = new Map(guardados.map((a) => [a.clave, a]));
    const claves = await Promise.all(caps.map((c) => biblioteca.huella([c.texto.trim(), ...firma, "voz-verificada"])));
    const meta = (i) => ({ clave: claves[i], libroId, libro, orden: i, titulo: caps[i].titulo, desde: caps[i].desde, hasta: caps[i].hasta });
    const pendientes = [];
    for (let i = 0; i < caps.length; i++) {
      const previo = porClave.get(claves[i]);
      if (!previo) { pendientes.push(i); continue; }
      const actualizado = { ...previo, ...meta(i) };
      await biblioteca.guardar(actualizado).catch(() => {});
      listo(i, actualizado);
    }

    const total = caps.reduce((a, c) => a + c.texto.length, 0);
    let hechos = total - pendientes.reduce((a, i) => a + caps[i].texto.length, 0);
    let procesados = 0, sinGuardar = 0;

    if (pendientes.length) {
      const motor = await crearPool(cfg.voz);
      $("paso4").scrollIntoView({ behavior: "smooth", block: "start" });
      const inicio = performance.now();
      let n = 0;
      for (const i of pendientes) {
        actualizar(i, "Narrando…");
        const rotulo = `Narrando ${caps.length > 1 ? `capítulo ${i + 1} de ${caps.length}` : "tu audio"}`;
        estado(n ? `${rotulo}…` : `${rotulo}… puedes escuchar apenas termine el primero.`);
        const salida = crearSalida(cfg.kbps, motor.sr);
        let delCapitulo = 0;
        const duracion = await narrar(motor, caps[i].texto, cfg, (p) => salida.add(p), (letras) => {
          delCapitulo += letras;
          procesados += letras;
          const resta = ((performance.now() - inicio) / 1000 / procesados) * (total - hechos - procesados);
          avance(Math.min(1, (hechos + procesados) / total));
          actualizar(i, `Narrando… ${Math.min(99, Math.round((delCapitulo / caps[i].texto.length) * 100))}%`);
          estado(`${rotulo}…` + (resta > 1 ? ` · todo el libro en ~${formatoTiempo(resta)}` : ""));
        });
        const blob = salida.finish();
        const audio = { ...meta(i), fecha: Date.now(), voz: cfg.voz, estilo: cfg.estilo, kbps: cfg.kbps,
          formato: "mp3", duracion, tamano: blob.size, texto: caps[i].texto, blob };
        try {
          await biblioteca.guardar(audio);
          // si se editó este capítulo, se elimina la versión anterior
          for (const v of guardados) if (v.libroId === libroId && v.orden === i && !claves.includes(v.clave)) await biblioteca.borrar(v.clave);
        } catch { sinGuardar++; }
        listo(i, audio);
        actualizarCuenta();
        n++;
      }
      biblioteca.pedirPersistencia();
    }

    avance(1);
    estado(pendientes.length ? "¡Libro completo!" : "¡Ya lo tenías convertido!");
    $("notaGuardado").textContent = sinGuardar
      ? "No se pudo guardar en la biblioteca (¿navegación privada o sin espacio?). Descarga los audios ahora."
      : "Guardado en tu biblioteca: no tendrás que procesarlo otra vez.";
    actualizarCuenta();
  } catch (e) {
    manejarError(e);
  } finally {
    cerrarTrabajadores();
    ocupado(false);
  }
});

function manejarError(e) {
  if (e?.message === "cancelado") {
    estado("Cancelado. Los capítulos terminados quedan en tu biblioteca; vuelve a pulsar “Crear audio” para continuar.");
    return;
  }
  console.error(e);
  if (e?.message === "silencio") {
    estado("La voz salió en silencio en este dispositivo, así que no se guardó ese audio. " +
      "Actualiza el sistema y reintenta, o conviértelo en una computadora y pasa el MP3 a tu celular.", true);
    return;
  }
  estado("Algo salió mal: " + (e?.message || e), true);
}

// ---------- Biblioteca ----------

let libroAbierto = null; // id del libro que se está viendo

function porLibro(audios) {
  const libros = new Map();
  for (const a of audios) {
    const id = a.libroId ?? a.clave;
    if (!libros.has(id)) libros.set(id, []);
    libros.get(id).push(a);
  }
  return [...libros].map(([id, l]) => {
    const pistas = l.sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0));
    return { id, titulo: pistas[0].libro ?? pistas[0].titulo, voz: pistas[0].voz, pistas, fecha: Math.max(...pistas.map((p) => p.fecha)) };
  }).sort((a, b) => b.fecha - a.fecha);
}

const partes = (n) => `${n} ${n === 1 ? "parte" : "partes"}`;

async function actualizarCuenta() {
  const n = porLibro(await biblioteca.listar().catch(() => [])).length;
  $("cuenta").textContent = n;
  $("cuenta").hidden = n === 0;
}

async function pintarBiblioteca() {
  const libros = porLibro(await biblioteca.listar().catch(() => []));
  const elegido = libros.find((l) => l.id === libroAbierto);
  $("estante").hidden = !!elegido;
  $("detalleLibro").hidden = !elegido;
  if (elegido) pintarLibro(elegido);

  $("vacia").hidden = libros.length > 0;
  $("lista").replaceChildren(...libros.map((l) => {
    const b = document.createElement("button");
    b.className = "libro";
    const p = document.createElement("span");
    p.className = "portada";
    player.portada(p, l.titulo);
    const t = document.createElement("strong");
    t.textContent = l.titulo;
    const m = document.createElement("small");
    m.textContent = `${partes(l.pistas.length)} · ${formatoTiempo(l.pistas.reduce((a, c) => a + c.duracion, 0))}`;
    b.append(p, t, m);
    b.addEventListener("click", () => { libroAbierto = l.id; pintarBiblioteca(); window.scrollTo({ top: 0 }); });
    return b;
  }));
  actualizarCuenta();
  const u = await biblioteca.uso();
  if (u) $("usoBiblioteca").textContent = `Guardados en este dispositivo · ${(u.usado / 1e6).toFixed(0)} MB`;
}

function pintarLibro(l) {
  player.portada($("libroPortada"), l.titulo);
  $("libroNombre").textContent = l.titulo;
  const dur = l.pistas.reduce((a, c) => a + c.duracion, 0);
  const tam = l.pistas.reduce((a, c) => a + c.tamano, 0);
  $("libroMeta").textContent = `${VOCES[l.voz]?.nombre ?? l.voz} · ${partes(l.pistas.length)} · ${formatoTiempo(dur)} · ${(tam / 1e6).toFixed(1)} MB`;
  const i = player.ultimoDe(l);
  $("libroPlay").textContent = i > 0 ? "▶ Continuar" : "▶ Reproducir";
  $("libroPlay").onclick = () => player.tocar(l, i);
  $("libroBorrar").onclick = async () => {
    if (!confirm(`¿Eliminar “${l.titulo}” de tu biblioteca?`)) return;
    player.detener(l.id);
    for (const c of l.pistas) await biblioteca.borrar(c.clave);
    libroAbierto = null;
    pintarBiblioteca();
  };
  player.listaDePistas($("libroPistas"), l);
}

$("volver").addEventListener("click", () => { libroAbierto = null; pintarBiblioteca(); });
$("irCrear").addEventListener("click", () => mostrar("convertir"));

// Si ya hay libros, la app abre en la biblioteca.
biblioteca.listar().then((a) => { actualizarCuenta(); if (a.length) mostrar("biblioteca"); }).catch(() => {});
