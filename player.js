// Reproductor único de la app: mini barra, pantalla "Sonando ahora", listas de capítulos y memoria de posición.
import { paginasDe } from "./capitulos.js";

const $ = (id) => document.getElementById(id);
const audio = new Audio();
audio.preload = "auto";
let libro = null;      // { id, titulo, pistas: [{ clave, titulo, desde, hasta, blob?, duracion, tamano, texto }] }
let actual = -1;
let esperando = false; // terminó un capítulo y el siguiente aún se está generando
let ritmo = 1;
let guardadoEn = 0;

const urls = new WeakMap();
export const urlDe = (blob) => urls.get(blob) || urls.set(blob, URL.createObjectURL(blob)).get(blob);

export function reloj(s) {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), seg = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${seg}` : `${m}:${seg}`;
}

// Portada generada a partir del título: cada libro tiene su propio color.
export function portada(el, titulo) {
  let h = 0;
  for (const c of titulo) h = (h * 31 + c.charCodeAt(0)) % 360;
  const tono = 245 + (h % 85); // de índigo a magenta: cada libro distinto, todos en la gama morada
  el.style.background = `linear-gradient(145deg, hsl(${tono} 72% 58%), hsl(${tono + 25} 65% 18%))`;
  el.textContent = titulo.split(/\s+/).filter((p) => p.length > 2).slice(0, 2).map((p) => p[0].toUpperCase()).join("") || "📖";
}

const leer = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const escribir = (k, v) => { try { localStorage.setItem(k, v); } catch { /* modo privado */ } };
export const ultimoDe = (l) => Math.max(0, l.pistas.findIndex((p) => p.clave === leer(`ultimo:${l.id}`)));

export function tocar(nuevo, i) {
  const p = nuevo.pistas[i];
  if (!p?.blob) return;
  if (libro === nuevo && actual === i && audio.src) { alternar(); return; }
  libro = nuevo;
  actual = i;
  esperando = false;
  audio.src = urlDe(p.blob);
  audio.playbackRate = ritmo;
  const pos = Number(leer(`pos:${p.clave}`)) || 0;
  guardadoEn = pos;
  if (pos > 2 && pos < p.duracion - 3) audio.addEventListener("loadedmetadata", () => (audio.currentTime = pos), { once: true });
  audio.play().catch(() => {});
  escribir(`ultimo:${libro.id}`, p.clave);
  pintar();
}

export const alternar = () => (audio.paused ? audio.play().catch(() => {}) : audio.pause());

function saltar(delta) {
  const sig = actual + delta;
  if (!libro || sig < 0 || sig >= libro.pistas.length) return;
  if (libro.pistas[sig].blob) { tocar(libro, sig); return; }
  if (delta > 0) {
    esperando = true;
    audio.pause();
    $("ahoraTitulo").textContent = $("miniTitulo").textContent = `Preparando: ${libro.pistas[sig].titulo}…`;
  }
}
const mover = (seg) => (audio.currentTime = Math.min(Math.max(0, audio.currentTime + seg), audio.duration || 0));

// Se llama cuando un capítulo termina de generarse.
export function pistaLista(l, i) {
  if (l === libro && esperando && i === actual + 1) tocar(libro, i);
}

export function detener(id) {
  if (!libro || libro.id !== id) return;
  audio.pause();
  audio.removeAttribute("src");
  libro = null;
  actual = -1;
  $("mini").hidden = $("ahora").hidden = true;
  document.body.classList.remove("con-mini", "abierto");
  marcar();
}

function pintar() {
  const p = libro.pistas[actual];
  $("mini").hidden = false;
  document.body.classList.add("con-mini");
  portada($("miniPortada"), libro.titulo);
  portada($("ahoraPortada"), libro.titulo);
  $("miniTitulo").textContent = $("ahoraTitulo").textContent = p.titulo;
  $("miniLibro").textContent = $("ahoraLibro").textContent = libro.titulo;
  $("ahoraCual").textContent = [`${actual + 1} de ${libro.pistas.length}`, paginasDe(p)].filter(Boolean).join(" · ");
  $("ahoraTexto").textContent = p.texto || "";
  $("ahoraLeer").hidden = !p.texto;
  const d = $("ahoraBajar");
  d.href = urlDe(p.blob);
  d.download = nombreDeArchivo(libro, actual);
  if ("mediaSession" in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({ title: p.titulo, artist: libro.titulo, album: "Morado Sounds" });
  }
  marcar();
}

export const nombreDeArchivo = (l, i) =>
  `${l.titulo} - ${String(i + 1).padStart(2, "0")} ${l.pistas[i].titulo}.mp3`.replace(/[\\/:*?"<>|]/g, "-");

// Resalta en las listas el capítulo que suena.
function marcar() {
  for (const li of document.querySelectorAll("li[data-libro]")) {
    const es = !!libro && li.dataset.libro === libro.id && Number(li.dataset.i) === actual;
    li.classList.toggle("activo", es);
    li.classList.toggle("sonando", es && !audio.paused);
  }
}

// Lista de capítulos de un libro. Devuelve una función para actualizar una fila.
export function listaDePistas(contenedor, l) {
  const ol = document.createElement("ol");
  ol.className = "pistas";
  const filas = l.pistas.map((p, i) => {
    const li = document.createElement("li");
    li.dataset.libro = l.id;
    li.dataset.i = i;
    const boton = document.createElement("button");
    boton.className = "pista";
    boton.innerHTML = '<span class="n"></span><span class="t"><strong></strong><small></small></span>';
    boton.querySelector(".n").textContent = i + 1;
    boton.querySelector("strong").textContent = p.titulo;
    boton.addEventListener("click", () => tocar(l, i));
    const bajar = document.createElement("a");
    bajar.className = "bajar";
    bajar.textContent = "⬇";
    bajar.setAttribute("aria-label", `Descargar ${p.titulo}`);
    li.append(boton, bajar);
    ol.append(li);
    return { boton, bajar, detalle: boton.querySelector("small") };
  });
  contenedor.replaceChildren(ol);
  const actualizar = (i, aviso) => {
    const p = l.pistas[i], f = filas[i];
    f.boton.disabled = !p.blob;
    f.bajar.hidden = !p.blob;
    f.detalle.textContent = [p.blob ? reloj(p.duracion) : aviso || "En espera", paginasDe(p)].filter(Boolean).join(" · ");
    if (p.blob) { f.bajar.href = urlDe(p.blob); f.bajar.download = nombreDeArchivo(l, i); }
    marcar();
  };
  l.pistas.forEach((_, i) => actualizar(i));
  return actualizar;
}

// ---------- Controles ----------

const iconos = () => {
  $("miniPlay").textContent = $("ahoraPlay").textContent = audio.paused ? "▶" : "❚❚";
  $("miniPlay").setAttribute("aria-label", audio.paused ? "Reproducir" : "Pausar");
  marcar();
};
audio.addEventListener("play", iconos);
audio.addEventListener("pause", iconos);
audio.addEventListener("ended", () => { if (libro) { escribir(`pos:${libro.pistas[actual].clave}`, 0); saltar(1); } });
audio.addEventListener("timeupdate", () => {
  const d = audio.duration || libro?.pistas[actual]?.duracion || 0;
  const f = d ? audio.currentTime / d : 0;
  $("miniAvance").style.width = `${f * 100}%`;
  $("barraTiempo").value = Math.round(f * 1000);
  $("barraTiempo").style.setProperty("--p", `${f * 100}%`);
  $("tActual").textContent = reloj(audio.currentTime);
  $("tTotal").textContent = reloj(d);
  if (libro && Math.abs(audio.currentTime - guardadoEn) > 4) {
    guardadoEn = audio.currentTime;
    escribir(`pos:${libro.pistas[actual].clave}`, Math.floor(audio.currentTime));
  }
});

const abrir = (si) => { $("ahora").hidden = !si; document.body.classList.toggle("abierto", si); };
$("miniAbrir").addEventListener("click", () => abrir(true));
$("cerrarAhora").addEventListener("click", () => abrir(false));
$("miniPlay").addEventListener("click", alternar);
$("ahoraPlay").addEventListener("click", alternar);
$("miniSig").addEventListener("click", () => saltar(1));
$("sig").addEventListener("click", () => saltar(1));
$("ant").addEventListener("click", () => (audio.currentTime > 4 || actual === 0 ? (audio.currentTime = 0) : saltar(-1)));
$("atras").addEventListener("click", () => mover(-15));
$("adelante").addEventListener("click", () => mover(15));
$("barraTiempo").addEventListener("input", (e) => audio.duration && (audio.currentTime = (e.target.value / 1000) * audio.duration));
// Velocidad: se elige en "Sonando ahora" o rotando desde la mini barra, y se recuerda.
const VELOCIDADES = [0.75, 1, 1.25, 1.5, 2];
function ponerRitmo(v) {
  ritmo = VELOCIDADES.includes(v) ? v : 1;
  audio.defaultPlaybackRate = audio.playbackRate = ritmo; // defaultPlaybackRate sobrevive al cambio de capítulo
  $("miniRitmo").textContent = `${ritmo}×`;
  for (const b of $("velocidades").children) b.setAttribute("aria-checked", String(Number(b.dataset.v) === ritmo));
  escribir("velocidad", ritmo);
}
$("velocidades").addEventListener("click", (e) => e.target.dataset.v && ponerRitmo(Number(e.target.dataset.v)));
$("miniRitmo").addEventListener("click", () => ponerRitmo(VELOCIDADES[(VELOCIDADES.indexOf(ritmo) + 1) % VELOCIDADES.length]));
ponerRitmo(Number(leer("velocidad")) || 1);
if ("mediaSession" in navigator) {
  const acciones = { play: alternar, pause: alternar, previoustrack: () => saltar(-1), nexttrack: () => saltar(1),
    seekbackward: () => mover(-15), seekforward: () => mover(15) };
  for (const [k, f] of Object.entries(acciones)) { try { navigator.mediaSession.setActionHandler(k, f); } catch { /* no soportado */ } }
}
