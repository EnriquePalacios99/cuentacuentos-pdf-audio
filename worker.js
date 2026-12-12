// Worker de síntesis: cada worker tiene su propia copia de la voz y procesa lotes de frases en paralelo.
/* global ort */
importScripts("https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/ort.min.js");

const PHONEMIZE_JS = "https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/dist/piper-DeOu3H9E.js";
const PHONEMIZE = "https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize";

ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/";
ort.env.wasm.numThreads = 1; // el paralelismo lo da el conjunto de workers

// Modos del motor, del más rápido al más compatible. En algunos equipos (se vio en iPhone) la voz puede salir muda.
const MODOS = [
  { simd: true, optimizar: "all" },
  { simd: false, optimizar: "all" },
  { simd: false, optimizar: "disabled" },
];

let voz = null;
let createPiperPhonemize = null;

// Convierte frases en IDs de fonemas con espeak-ng (WASM).
async function fonemizar(textos, vozEspeak) {
  const resultados = [];
  await new Promise((resolve, reject) => {
    createPiperPhonemize({
      print: (linea) => {
        try { resultados.push(JSON.parse(linea).phoneme_ids); } catch { /* no es JSON */ }
        if (resultados.length === textos.length) resolve();
      },
      printErr: () => {},
      locateFile: (f) => (f.endsWith(".wasm") ? `${PHONEMIZE}.wasm` : f.endsWith(".data") ? `${PHONEMIZE}.data` : f),
    })
      .then((mod) => {
        mod.callMain(["-l", vozEspeak, "--input", JSON.stringify(textos.map((t) => ({ text: t }))),
          "--espeak_data", "/espeak-ng-data"]);
        setTimeout(() => (resultados.length === textos.length ? resolve()
          : reject(new Error(`Fonemizador devolvió ${resultados.length}/${textos.length}`))), 0);
      })
      .catch(reject);
  });
  return resultados;
}

async function sintetizar(ids, estilo, velocidad) {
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
  if (voz.config.num_speakers > 1) feeds.sid = new ort.Tensor("int64", BigInt64Array.from([BigInt(voz.hablante)]), [1]);
  const { output } = await voz.sesion.run(feeds);
  return Float32Array.from(output.data);
}

// Autoprueba: narra una frase corta y comprueba que el audio tiene volumen de voz.
async function suena() {
  const frase = voz.config.espeak.voice.startsWith("en") ? "Hello, this is a test." : "Hola, esto es una prueba.";
  const [ids] = await fonemizar([frase], voz.config.espeak.voice);
  const pcm = await sintetizar(ids, { length: 1, noise: 1, noiseW: 1 }, 1);
  let pico = 0;
  for (const x of pcm) pico = Math.max(pico, Math.abs(x));
  return pico >= 0.05; // una voz normal ronda 0.3–0.9; el fallo da ~0.0005. NaN también falla.
}

self.onmessage = async ({ data }) => {
  try {
    if (data.tipo === "init") {
      createPiperPhonemize = (await import(PHONEMIZE_JS)).createPiperPhonemize;
      const modo = MODOS[data.modo] || MODOS[0];
      ort.env.wasm.simd = modo.simd;
      const sesion = await ort.InferenceSession.create(new Uint8Array(data.modelo),
        { executionProviders: ["wasm"], graphOptimizationLevel: modo.optimizar });
      voz = { sesion, config: data.config, hablante: data.hablante || 0 };
      if (data.probar && !(await suena())) self.postMessage({ tipo: "mudo" });
      else self.postMessage({ tipo: "listo" });
    } else if (data.tipo === "tarea") {
      const ids = await fonemizar(data.textos, voz.config.espeak.voice);
      const pcms = [];
      for (const id of ids) {
        pcms.push(id && id.length > 2 ? await sintetizar(id, data.estilo, data.velocidad) : new Float32Array(0));
      }
      self.postMessage({ tipo: "hecha", id: data.id, pcms }, pcms.map((p) => p.buffer));
    }
  } catch (e) {
    self.postMessage({ tipo: "error", id: data.id, mensaje: String(e?.message || e) });
  }
};
