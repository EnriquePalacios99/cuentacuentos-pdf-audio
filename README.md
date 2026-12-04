# 📖 Cuentacuentos · PDF a audio

Sube un PDF y descárgalo como audio (MP3 o WAV), narrado con voz de cuentacuentos.

Todo ocurre en el navegador; el PDF nunca se sube a ningún servidor.

## Cómo funciona

1. **[pdf.js](https://mozilla.github.io/pdf.js/)** extrae el texto del PDF y une las líneas en párrafos.
2. **[Piper](https://github.com/rhasspy/piper)** narra el texto con voces neuronales. Corre en WebAssembly con onnxruntime-web, y el fonemizador espeak-ng también va en WASM.
   - El estilo *Cuentacuentos* hace la lectura más lenta y la entonación más variada.
   - También añade pausas tras cada frase y cada párrafo.
3. **[lamejs](https://github.com/zhuker/lamejs)** codifica el audio a MP3.

La primera vez se descarga la voz elegida (unos 60 MB desde Hugging Face), y queda guardada en la caché del navegador.

## Limitaciones

- Los PDF escaneados (imágenes) no tienen texto; necesitarían OCR.
- Un libro largo puede tardar varios minutos en generarse, según el equipo.

## Desarrollo

Es un sitio estático, sin compilación:

```
py -m http.server 8000
```
