// Cuentacuentos · PDF a audio, 100% en el navegador.
// pdf.js extrae el texto; Piper (VITS en ONNX + fonemizador espeak en WASM) narra; lamejs codifica MP3.

import * as pdfjs from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
import { createPiperPhonemize } from "https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/dist/piper-DeOu3H9E.js";

pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

const HF = "https://huggingface.co/diffusionstudio/piper-voices/resolve/main";
const PHONEMIZE = "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize";
const VOCES = {
  "es_ES-davefx-medium": "es/es_ES/davefx/medium/es_ES-davefx-medium.onnx",
  "es_MX-claude-high": "es/es_MX/claude/high/es_MX-claude-high.onnx",
  "es_MX-ald-medium": "es/es_MX/ald/medium/es_MX-ald-medium.onnx",
  "es_ES-sharvard-medium": "es/es_ES/sharvard/medium/es_ES-sharvard-medium.onnx",
  "en_US-ryan-high": "en/en_US/ryan/high/en_US-ryan-high.onnx",
  "en_GB-alba-medium": "en/en_GB/alba/medium/en_GB-alba-medium.onnx",
};

// Estilos de narración: ritmo (length), expresividad (noise) y pausas en ms.
const ESTILOS = {
  cuento: { length: 1.15, noise: 1.2, noiseW: 1.15, pausa: { ".": 450, "?": 550, "!": 550, "…": 750, ",": 0, parrafo: 1100 } },
  normal: { length: 1.0, noise: 1.0, noiseW: 1.0, pausa: { ".": 220, "?": 250, "!": 250, "…": 350, ",": 0, parrafo: 550 } },
};

const $ = (id) => document.getElementById(id);
let nombrePdf = "audio";
let cancelado = false;

ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/";
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;

// ---------- 1. PDF → texto ----------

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
  nombrePdf = archivo.name.replace(/\.pdf$/i, "") || "audio";
  try {
    const doc = await pdfjs.getDocument({ data: await archivo.arrayBuffer() }).promise;
    const paginas = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const contenido = await (await doc.getPage(i)).getTextContent();
      paginas.push(lineasAParrafos(contenido.items));
      info.textContent = `Leyendo página ${i} de ${doc.numPages}…`;
    }
    const texto = paginas.filter(Boolean).join("\n\n").trim();
    if (!texto) {
      info.className = "nota error";
      info.textContent = "Este PDF no tiene texto seleccionable (probablemente es escaneado). Prueba con otro.";
      return;
    }
    info.textContent = `“${archivo.name}” · ${doc.numPages} página${doc.numPages > 1 ? "s" : ""}`;
    $("texto").value = texto;
    actualizarConteo();
    $("paso2").hidden = $("paso3").hidden = false;
    $("paso4").hidden = true;
  } catch (err) {
    console.error(err);
    info.className = "nota error";
    info.textContent = err?.name === "PasswordException"
      ? "El PDF está protegido con contraseña."
      : "No se pudo leer el archivo. ¿Seguro que es un PDF?";
  }
}

// Une las líneas de una página en párrafos legibles.
function lineasAParrafos(items) {
  let bruto = "";
  for (const it of items) bruto += it.str + (it.hasEOL ? "\n" : "");
  const lineas = bruto.split("\n").map((l) => l.replace(/\s+/g, " ").trim());
  const util = lineas.filter((l) => l && !/^\d{1,4}$/.test(l)); // quita números de página sueltos
  const largoMax = Math.max(1, ...util.map((l) => l.length));
  let salida = "";
  for (let i = 0; i < lineas.length; i++) {
    const l = lineas[i];
    if (!l) { salida = salida.trimEnd() + "\n\n"; continue; }
    if (/^\d{1,4}$/.test(l)) continue;
    if (/[A-Za-zÁÉÍÓÚáéíóúñÑ]-$/.test(l)) { salida += l.slice(0, -1); continue; } // pala-\nbra
    const finFrase = /[.!?…:»"”)]$/.test(l);
    const corta = l.length < largoMax * 0.8;
    salida += l + (finFrase && corta ? "\n\n" : " ");
  }
  return salida.replace(/\n{3,}/g, "\n\n").trim();
}

const textarea = $("texto");
textarea.addEventListener("input", actualizarConteo);
function actualizarConteo() {
  const palabras = (textarea.value.match(/\S+/g) || []).length;
  const minutos = Math.max(1, Math.round(palabras / 140));
  $("conteo").textContent = `${palabras.toLocaleString("es")} palabras · unos ${minutos} min de audio`;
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

// Frases muy largas hacen que la voz se degrade: se parten por comas o espacios.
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

// ---------- 3. Voz (Piper) ----------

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

const sesiones = {};
async function cargarVoz(id, onProgreso) {
  if (sesiones[id]) return sesiones[id];
  const ruta = `${HF}/${VOCES[id]}`;
  const config = JSON.parse(new TextDecoder().decode(await descargar(ruta + ".json")));
  const modelo = await descargar(ruta, onProgreso);
  const sesion = await ort.InferenceSession.create(modelo, { executionProviders: ["wasm"] });
  return (sesiones[id] = { sesion, config });
}

// Convierte frases en IDs de fonemas con espeak-ng (WASM). Un módulo por lote.
async function fonemizar(textos, vozEspeak) {
  const resultados = [];
  await new Promise((resolve, reject) => {
    createPiperPhonemize({
      print: (linea) => {
        try { resultados.push(JSON.parse(linea).phoneme_ids); } catch { /* no es JSON */ }
        if (resultados.length === textos.length) resolve();
      },
      printErr: (m) => console.warn("[espeak]", m),
      locateFile: (f) => (f.endsWith(".wasm") ? `${PHONEMIZE}.wasm` : f.endsWith(".data") ? `${PHONEMIZE}.data` : f),
    })
      .then((mod) => {
        const entrada = JSON.stringify(textos.map((t) => ({ text: t })));
        mod.callMain(["-l", vozEspeak, "--input", entrada, "--espeak_data", "/espeak-ng-data"]);
        if (resultados.length !== textos.length) {
          setTimeout(() => resultados.length === textos.length ? resolve()
            : reject(new Error(`Fonemizador devolvió ${resultados.length}/${textos.length}`)), 0);
        }
      })
      .catch(reject);
  });
  return resultados;
}

async function sintetizar(voz, ids, estilo, velocidad) {
  const inf = voz.config.inference;
  const feeds = {
    input: new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor("int64", BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor("float32", Float32Array.from([
      inf.noise_scale * estilo.noise,
      (inf.length_scale * estilo.length) / velocidad,
      inf.noise_w * estilo.noiseW,
    ]), [3]),
  };
  if (voz.config.num_speakers > 1) feeds.sid = new ort.Tensor("int64", BigInt64Array.from([0n]), [1]);
  const { output } = await voz.sesion.run(feeds);
  return output.data;
}

function pausaTras(pieza, estilo) {
  if (pieza.fin === "parrafo") return estilo.pausa.parrafo;
  const ultimo = pieza.texto.replace(/["»”')\]\s]+$/, "").slice(-1);
  return estilo.pausa[ultimo] ?? estilo.pausa["."];
}

async function narrar(texto, { onEstado, onAvance }) {
  const idVoz = $("voz").value;
  const estilo = ESTILOS[$("estilo").value];
  const velocidad = Number($("vel").value);

  onEstado("Preparando la voz…");
  const voz = await cargarVoz(idVoz, (r, t) =>
    onEstado(`Descargando la voz… ${(r / 1e6).toFixed(0)}${t ? ` de ${(t / 1e6).toFixed(0)}` : ""} MB`));
  const sr = voz.config.audio.sample_rate;

  const piezas = trocear(texto);
  if (!piezas.length) throw new Error("No hay texto para narrar.");
  const audio = [];
  let muestras = 0;
  const inicio = performance.now();
  const LOTE = 40;

  for (let i = 0; i < piezas.length; i += LOTE) {
    const lote = piezas.slice(i, i + LOTE);
    const ids = await fonemizar(lote.map((p) => p.texto), voz.config.espeak.voice);
    for (let j = 0; j < lote.length; j++) {
      if (cancelado) throw new Error("cancelado");
      if (ids[j]?.length > 2) {
        const pcm = await sintetizar(voz, ids[j], estilo, velocidad);
        audio.push(pcm);
        muestras += pcm.length;
      }
      const silencio = new Float32Array(Math.round((pausaTras(lote[j], estilo) / 1000) * sr));
      audio.push(silencio);
      muestras += silencio.length;

      const hechas = i + j + 1;
      const seg = (performance.now() - inicio) / 1000;
      const restante = (seg / hechas) * (piezas.length - hechas);
      onAvance(hechas / piezas.length);
      onEstado(`Narrando… frase ${hechas} de ${piezas.length}` +
        (hechas > 3 ? ` · faltan ~${formatoTiempo(restante)}` : ""));
      await new Promise((r) => setTimeout(r)); // deja respirar a la interfaz
    }
  }

  const pcm = new Float32Array(muestras);
  let off = 0;
  for (const a of audio) { pcm.set(a, off); off += a.length; }
  return { pcm, sr };
}

function formatoTiempo(s) {
  s = Math.round(s);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

// ---------- 4. Audio → archivo ----------

function aInt16(pcm) {
  let pico = 0;
  for (let i = 0; i < pcm.length; i++) pico = Math.max(pico, Math.abs(pcm[i]));
  const k = pico > 0 ? Math.min(1 / pico, 4) * 0.95 : 1; // normaliza volumen
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = Math.max(-32768, Math.min(32767, pcm[i] * k * 32767));
  return out;
}

function aWav(int16, sr) {
  const buf = new ArrayBuffer(44 + int16.length * 2);
  const v = new DataView(buf);
  const txt = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  txt(0, "RIFF"); v.setUint32(4, 36 + int16.length * 2, true); txt(8, "WAVE");
  txt(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  txt(36, "data"); v.setUint32(40, int16.length * 2, true);
  new Int16Array(buf, 44).set(int16);
  return new Blob([buf], { type: "audio/wav" });
}

async function aMp3(int16, sr, onAvance) {
  const enc = new lamejs.Mp3Encoder(1, sr, 64);
  const partes = [];
  const BLOQUE = 1152 * 200;
  for (let i = 0; i < int16.length; i += BLOQUE) {
    const sub = int16.subarray(i, i + BLOQUE);
    for (let j = 0; j < sub.length; j += 1152) {
      const r = enc.encodeBuffer(sub.subarray(j, j + 1152));
      if (r.length) partes.push(new Uint8Array(r));
    }
    onAvance(Math.min(1, (i + BLOQUE) / int16.length));
    await new Promise((r) => setTimeout(r));
  }
  const fin = enc.flush();
  if (fin.length) partes.push(new Uint8Array(fin));
  return new Blob(partes, { type: "audio/mpeg" });
}

// ---------- Interfaz ----------

const botones = [$("generar"), $("muestra")];
function ocupado(si) {
  botones.forEach((b) => (b.disabled = si));
  $("cancelar").hidden = !si;
  $("progreso").hidden = false;
}
const estado = (t, error = false) => { $("estado").textContent = t; $("estado").className = "nota" + (error ? " error" : ""); };
const avance = (f) => ($("relleno").style.width = `${Math.round(f * 100)}%`);

$("cancelar").addEventListener("click", () => (cancelado = true));

$("muestra").addEventListener("click", async () => {
  const piezas = trocear(textarea.value).slice(0, 2);
  if (!piezas.length) return;
  cancelado = false;
  ocupado(true);
  try {
    const { pcm, sr } = await narrar(piezas.map((p) => p.texto).join(" "), { onEstado: estado, onAvance: () => {} });
    const a = $("audioMuestra");
    a.src = URL.createObjectURL(aWav(aInt16(pcm), sr));
    await a.play();
    estado("Reproduciendo muestra…");
  } catch (e) {
    manejarError(e);
  } finally {
    ocupado(false);
  }
});

$("generar").addEventListener("click", async () => {
  cancelado = false;
  ocupado(true);
  avance(0);
  $("paso4").hidden = true;
  try {
    const { pcm, sr } = await narrar(textarea.value, { onEstado: estado, onAvance: avance });
    const int16 = aInt16(pcm);
    let blob;
    if ($("formato").value === "mp3") {
      estado("Convirtiendo a MP3…");
      blob = await aMp3(int16, sr, avance);
    } else {
      blob = aWav(int16, sr);
    }
    const url = URL.createObjectURL(blob);
    const ext = $("formato").value;
    $("reproductor").src = url;
    $("descargar").href = url;
    $("descargar").download = `${nombrePdf}.${ext}`;
    $("descargar").textContent = `⬇ Descargar ${nombrePdf}.${ext} (${(blob.size / 1e6).toFixed(1)} MB · ${formatoTiempo(pcm.length / sr)})`;
    $("paso4").hidden = false;
    estado("¡Audio listo!");
    avance(1);
    $("paso4").scrollIntoView({ behavior: "smooth" });
  } catch (e) {
    manejarError(e);
  } finally {
    ocupado(false);
  }
});

function manejarError(e) {
  if (e?.message === "cancelado") { estado("Cancelado."); return; }
  console.error(e);
  estado("Algo salió mal: " + (e?.message || e), true);
}

// Gancho para pruebas automatizadas.
window.__cuentacuentos = { trocear, lineasAParrafos };
