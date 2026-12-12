// Biblioteca de audios convertidos, guardada en el dispositivo (IndexedDB). Nada se sube a ningún servidor.

const BD = "cuentacuentos";
const ALMACEN = "audios";

function abrir() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(BD, 1);
    r.onupgradeneeded = () => {
      const s = r.result.createObjectStore(ALMACEN, { keyPath: "clave" });
      s.createIndex("fecha", "fecha");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function tx(modo, fn) {
  const db = await abrir();
  return new Promise((resolve, reject) => {
    const t = db.transaction(ALMACEN, modo);
    const res = fn(t.objectStore(ALMACEN));
    t.oncomplete = () => resolve(res?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

// Algunos Safari no dejan guardar un Blob en IndexedDB: en ese caso se guardan sus bytes.
export async function guardar(audio) {
  try {
    await tx("readwrite", (s) => s.put(audio));
  } catch {
    const { blob, ...resto } = audio;
    const datos = await blob.arrayBuffer();
    await tx("readwrite", (s) => s.put({ ...resto, datos }));
  }
}
const revivir = (a) => {
  if (!a || a.blob) return a;
  const { datos, ...resto } = a;
  return { ...resto, blob: new Blob([datos], { type: "audio/mpeg" }) };
};
export const obtener = async (clave) => revivir(await tx("readonly", (s) => s.get(clave)));
export const borrar = (clave) => tx("readwrite", (s) => s.delete(clave));
export const listar = async () =>
  ((await tx("readonly", (s) => s.getAll())) || []).map(revivir).sort((a, b) => b.fecha - a.fecha);

// Huella del trabajo: mismo texto + misma voz/estilo/velocidad/formato = mismo audio.
export async function huella(partes) {
  const datos = new TextEncoder().encode(partes.join("\u0001"));
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", datos));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function pedirPersistencia() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}

export async function uso() {
  try { const e = await navigator.storage.estimate(); return { usado: e.usage || 0, cuota: e.quota || 0 }; }
  catch { return null; }
}
