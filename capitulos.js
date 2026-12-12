// Detección y división en capítulos. En el texto, cada capítulo empieza con una línea "## Título".

const TITULO = /^(cap[ií]tulo|chapter|pr[oó]logo|prologue|ep[ií]logo|epilogue|introducci[oó]n|introduction|prefacio|parte|part)(\s+([0-9]+|[ivxlc]+|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|one|two|three))?(\s*[.:—–-]\s*.{0,60})?$/i;

const MAX_PALABRAS = 2000;   // un capítulo más largo se parte (~15 min de audio)
const PARTE_PALABRAS = 1400; // sin capítulos: partes de ~10 min
const MIN_PALABRAS = 25;     // trozos diminutos (portadas, índices) se unen al siguiente

// Subtítulos que dividen un relato: estaciones y números romanos.
const SUBTITULO = /^(primavera|verano|oto[ñn]o|invierno|spring|summer|autumn|winter|(?=[IVXL])X{0,3}(IX|IV|V?I{0,3}))\.?$/i;
export const esSubtitulo = (linea) => SUBTITULO.test(linea) && (linea.length > 4 || linea === linea.toUpperCase());

// Línea corta toda en mayúsculas, sin puntuación final.
const enMayusculas = (l) => l.length <= 60 && /\p{Lu}{3}/u.test(l) && !/\p{Ll}/u.test(l) && !/[.,;:!?…"»”]$/.test(l);

export const esTitulo = (linea) =>
  linea.length <= 80 && !/\.{3,}/.test(linea) && (TITULO.test(linea) || esSubtitulo(linea) || enMayusculas(linea));

// Marca de página que se ve en el texto: no se narra, sirve para saber de qué página a qué página va cada parte.
const MARCA = /^\[pág\. (\d+)\]$/;
export const sinMarcas = (t) => t.replace(/^\[pág\. \d+\]$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
export const paginasDe = (c) => (!c.desde ? "" : c.desde === c.hasta ? `pág. ${c.desde}` : `págs. ${c.desde}–${c.hasta}`);

const contar = (t) => (sinMarcas(t).match(/\S+/g) || []).length;

// Recorre las partes en orden, anota su rango de páginas y quita las marcas.
function conPaginas(partes) {
  let pagina = null;
  return partes.map(({ titulo, texto }) => {
    let desde = null, hasta = null;
    for (const linea of texto.split("\n")) {
      const m = linea.match(MARCA);
      if (m) pagina = Number(m[1]);
      else if (linea.trim()) { desde ??= pagina; hasta = pagina; }
    }
    return { titulo, texto: sinMarcas(texto), desde, hasta };
  });
}

// Usa el índice (marcadores) del PDF: devuelve [{ titulo, pagina }] o [] si no sirve.
export async function indiceDelPdf(doc) {
  try {
    const indice = await doc.getOutline();
    if (!indice || indice.length < 2) return [];
    const salida = [];
    for (const item of indice) {
      const destino = typeof item.dest === "string" ? await doc.getDestination(item.dest) : item.dest;
      if (!destino) continue;
      const pagina = typeof destino[0] === "number" ? destino[0] : await doc.getPageIndex(destino[0]);
      salida.push({ titulo: item.title.replace(/\s+/g, " ").trim(), pagina });
    }
    salida.sort((a, b) => a.pagina - b.pagina);
    return salida.length >= 2 ? salida : [];
  } catch {
    return [];
  }
}

// Une las páginas insertando las marcas "## " según el índice del PDF (precisión de página).
export function marcarConIndice(paginas, indice) {
  const titulos = new Map();
  for (const { titulo, pagina } of indice) titulos.set(pagina, titulos.has(pagina) ? `${titulos.get(pagina)} · ${titulo}` : titulo);
  return paginas
    .map((texto, i) => {
      // el índice manda sobre la heurística, pero se conservan los subtítulos (Primavera, II…)
      const limpio = texto.replace(/^## (.*)$/gm, (_, t) => {
        const ultimo = t.split(" · ").pop();
        return esSubtitulo(ultimo) ? `## ${ultimo}` : t;
      });
      return titulos.has(i) ? `## ${titulos.get(i)}\n\n${limpio}` : limpio;
    })
    .filter(Boolean)
    .join("\n\n");
}

// Parte un texto largo en trozos de como mucho `max` palabras, respetando párrafos.
function partir(texto, max) {
  const partes = [];
  let actual = [], n = 0;
  for (const p of texto.split(/\n\s*\n/)) {
    const w = contar(p);
    if (n && n + w > max) { partes.push(actual.join("\n\n")); actual = []; n = 0; }
    actual.push(p);
    n += w;
  }
  if (actual.length) partes.push(actual.join("\n\n"));
  return partes;
}

// Texto marcado -> [{ titulo, texto }] listos para narrar.
export const dividir = (marcado) => conPaginas(separar(marcado));

function separar(marcado) {
  const bloques = [];
  let actual = { titulo: null, lineas: [] };
  for (const linea of marcado.split("\n")) {
    const m = linea.match(/^##\s+(.+)$/);
    if (m) { bloques.push(actual); actual = { titulo: m[1].trim(), lineas: [] }; }
    else actual.lineas.push(linea);
  }
  bloques.push(actual);

  // cada subtítulo conserva el nombre del relato al que pertenece
  let padre = null;
  for (const b of bloques) {
    if (!b.titulo) continue;
    const trozos = b.titulo.split(" · ");
    const esSub = esSubtitulo(trozos[trozos.length - 1]);
    b.hablado = b.titulo;
    if (esSub && trozos.length === 1) { if (padre) b.titulo = `${padre} · ${b.titulo}`; }
    else padre = esSub ? trozos.slice(0, -1).join(" · ") : b.titulo;
  }

  const caps = [];
  let pendiente = "";
  for (const b of bloques) {
    const cuerpo = b.lineas.join("\n").trim();
    const texto = [pendiente, b.hablado ? `${b.hablado.replace(/ · /g, ". ")}.` : "", cuerpo].filter(Boolean).join("\n\n");
    if (contar(cuerpo) === 0 || contar(texto) < MIN_PALABRAS) { pendiente = texto; continue; }
    pendiente = "";
    caps.push({ titulo: b.titulo, texto });
  }
  if (pendiente) {
    if (caps.length) caps[caps.length - 1].texto += `\n\n${pendiente}`;
    else caps.push({ titulo: null, texto: pendiente });
  }

  const hayTitulos = caps.some((c) => c.titulo);
  if (!hayTitulos) {
    const partes = partir(caps.map((c) => c.texto).join("\n\n"), PARTE_PALABRAS);
    // sin títulos en el libro: cada parte se reconoce por sus primeras palabras
    return partes.map((texto, i) => ({
      titulo: partes.length > 1 ? `Parte ${i + 1} · «${sinMarcas(texto).split(/\s+/).slice(0, 6).join(" ")}…»` : "Audio completo",
      texto,
    }));
  }
  return caps.flatMap((c) => {
    const titulo = c.titulo || "Inicio";
    const partes = partir(c.texto, MAX_PALABRAS);
    return partes.map((texto, i) => ({ titulo: partes.length > 1 ? `${titulo} (${i + 1}/${partes.length})` : titulo, texto }));
  });
}
