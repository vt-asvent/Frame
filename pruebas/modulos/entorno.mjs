// Los módulos DE VERDAD de la app (src), sin pantalla: con el puente real sobre un disco en memoria (../disco.mjs) y las
// bases del motor web de mentira. Para lo que en una pantalla costaría minutos o no se puede provocar: que no quepa un
// archivo, que un guardado falle una sola vez, que dos personas compartan equipo.
//
//   node pruebas/modulos/<prueba>.mjs          CAPA=<carpeta de Frame Movil>, para probar los de Android
import { transformSync } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { crearDisco, puente } from '../disco.mjs';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));
const CAPA = process.env.CAPA && path.join(process.env.CAPA, 'src');
/** Lo que no hace falta para esto, o es de fuera. */
const FALSOS = {
  react: `export const useMemo = (f) => f(); export const useSyncExternalStore = (_, g) => g(); export const useEffect = () => {}; export const useState = (v) => [typeof v === 'function' ? v() : v, () => {}]; export const useRef = (v) => ({ current: v }); export const useCallback = (f) => f; export default {};`,
  '@tauri-apps/api/core': `export const isTauri = () => !!globalThis.__ordenes; export const invoke = async (orden, datos) => { const f = globalThis.__ordenes?.[orden]; if (!f) throw new Error('sin programa: ' + orden); return f(datos); };`,
  '@/lib/platform': `export const IS_ANDROID = ${!!CAPA};`,
  '@/lib/cover-shrink': `export const idle = () => new Promise((r) => setTimeout(r, 0)); export const shrinkCover = async (x) => x;`,
  '@/lib/google/picture': `export const adoptGooglePicture = async () => {};`,
  '@/lib/google/auth': `export const disconnectGoogle = () => {};`,
  '@/lib/sync-files': `export const syncFiles = () => null; export const onSyncFiles = () => () => {}; export const setPlaying = () => {}; export const turnOffSyncFiles = async () => {};`,
  '@/lib/native-pictures': `export const nativePictureToDataUrl = async () => null;`,
  '@/lib/notification-log': `export const logNotification = () => {};`,
  '@/lib/audio-probe': `export const probeAudio = async (file) => ({ playable: true, duration: file.size });`,
  '@/lib/reminder-voice': `export const silenceReminders = async () => {}; export const sessionEndsIn = (ms) => { globalThis.__finDeSesion?.push(ms); }; export const systemSaysSessionEnd = () => ${!!CAPA};`,
  '@/lib/notify': `export const chimeIfSeen = () => {}; export const notify = async ({ text }) => { globalThis.__avisos?.push(text().title); }; export const ensureNotificationPermission = async () => true;`,
  '@/hooks/use-toast': `export const toast = (t) => { globalThis.__avisos?.push(t.title); }; export const useToast = () => ({ toast }); export const noteSaveFailure = () => {};`,
  '@/components/ui/toast': `export const ToastAction = () => null;`,
  '@/lib/telemetry': `export const trackEvent = () => {};`,
  'react/jsx-runtime': `export const jsx = () => null; export const jsxs = jsx; export const Fragment = null;`,
  '@/lib/supabase/sync': `export const CLOUD_APPLIED_EVENT = 'frame:cloud-applied'; export const readCursor = () => null;`,
  '@/lib/supabase/client': `export const isSupabaseConfigured = false; export const getSupabase = () => globalThis.__nube ?? null;`,
};
const enCarpeta = (raiz, nombre) => ['.ts', '.tsx', '/index.ts'].map((fin) => path.join(raiz, nombre + fin)).find(existsSync);
registerHooks({
  resolve(pedido, contexto, sigue) {
    const vuelta = contexto.parentURL?.startsWith('file:') ? new URL(contexto.parentURL).search : '';
    if (pedido in FALSOS) return { url: `data:text/javascript,${encodeURIComponent(FALSOS[pedido])}`, shortCircuit: true };
    if (pedido.startsWith('.') && vuelta) return { url: new URL(pedido + (/\.\w+$/.test(pedido) ? '' : '.ts'), contexto.parentURL).href + vuelta, shortCircuit: true };
    if (!pedido.startsWith('@/')) return sigue(pedido, contexto);
    const archivo = (CAPA && enCarpeta(CAPA, pedido.slice(2))) || enCarpeta(SRC, pedido.slice(2));
    if (!archivo) throw new Error(`no existe ${pedido}`);
    return { url: pathToFileURL(archivo).href + vuelta, shortCircuit: true };
  },
  // Con el mismo compilador que usa Vite.
  load(direccion, contexto, sigue) {
    const fin = /^file:.*\.(tsx?)(\?|$)/.exec(direccion)?.[1];
    if (!fin) return sigue(direccion, contexto);
    const { code } = transformSync(readFileSync(fileURLToPath(direccion.split('?')[0]), 'utf8'), { loader: fin, jsx: 'automatic', format: 'esm', target: 'es2022', define: { __ANDROID__: String(!!CAPA), 'import.meta.env': '{}' } });
    return { format: 'module', source: code, shortCircuit: true };
  },
});

// --- El motor web ---
const g = globalThis;
const avisos = new EventTarget();
g.window = g;
for (const que of ['removeEventListener', 'dispatchEvent']) g[que] = avisos[que].bind(avisos);
/** Lo que la página de ahora tiene en marcha: al cerrarla se va con ella. */
let suyo = [];
g.addEventListener = (tipo, f, como) => { suyo.push(() => avisos.removeEventListener(tipo, f, como)); avisos.addEventListener(tipo, f, como); };
const cada = g.setInterval;
g.setInterval = (...x) => { const id = cada(...x); suyo.push(() => clearInterval(id)); return id; };
g.location = { href: 'http://frame/', reload() {} };
g.StorageEvent = class extends Event { constructor(tipo, { key = null, newValue = null } = {}) { super(tipo); Object.assign(this, { key, newValue }); } };
g.document = { hidden: false, visibilityState: 'visible', documentElement: { dataset: {}, classList: { contains: () => false } }, addEventListener() {}, removeEventListener() {} };
g.__ANDROID__ = !!CAPA;
g.FileReader = class {
  readAsDataURL(blob) {
    blob.arrayBuffer().then((bytes) => { this.result = `data:${blob.type || 'application/octet-stream'};base64,${Buffer.from(bytes).toString('base64')}`; this.onload?.(); }, (error) => { this.error = error; this.onerror?.(); });
  }
};
class Guardado {
  #m = new Map();
  get length() { return this.#m.size; }
  key(i) { return [...this.#m.keys()][i] ?? null; }
  getItem(k) { return this.#m.get(k) ?? null; }
  setItem(k, v) { this.#m.set(k, String(v)); Object.defineProperty(this, k, { configurable: true, enumerable: true, value: String(v) }); }
  removeItem(k) { this.#m.delete(k); delete this[k]; }
  clear() { for (const k of [...this.#m.keys()]) this.removeItem(k); }
}
g.sessionStorage = new Guardado();
/** El `localStorage` del motor web: lo que usaba la 2.0.3. */
export const motor = new Guardado();

const bases = new Map();
const luego = (f) => setImmediate(f);
const abierta = (base) => ({
  objectStoreNames: { contains: (n) => base.has(n) },
  close() {},
  createObjectStore: (n, { keyPath }) => void base.set(n, { keyPath, filas: new Map() }),
  transaction: () => {
    const tx = {};
    let vivas = 0;
    const pedir = (hacer) => {
      const q = {};
      vivas++;
      luego(() => { q.result = hacer(); q.onsuccess?.({ target: q }); if (--vivas === 0) luego(() => vivas === 0 && tx.oncomplete?.()); });
      return q;
    };
    tx.objectStore = (n) => {
      const { keyPath, filas } = base.get(n);
      return { get: (k) => pedir(() => filas.get(k)), getAll: () => pedir(() => [...filas.values()]), getAllKeys: () => pedir(() => [...filas.keys()]), put: (v) => pedir(() => void filas.set(v[keyPath], v)), delete: (k) => pedir(() => void filas.delete(k)) };
    };
    luego(() => vivas === 0 && tx.oncomplete?.()); // la que no pide nada también acaba
    return tx;
  },
});
g.indexedDB = {
  databases: async () => [...bases.keys()].map((name) => ({ name })),
  open(nombre) {
    const q = {};
    luego(() => {
      const nueva = !bases.has(nombre);
      if (nueva) bases.set(nombre, new Map());
      q.result = abierta(bases.get(nombre));
      if (nueva) q.onupgradeneeded?.({ target: q });
      q.onsuccess?.({ target: q });
    });
    return q;
  },
  deleteDatabase(nombre) { const q = {}; luego(() => { bases.delete(nombre); q.onsuccess?.(); }); return q; },
};
const LLAVE = { song_metadata: 'id', song_files: 'id', recording_files: 'id', app_images: 'key', handles: 'key', dias: 'id', drafts: 'id', pieces: 'key' };
/** Deja filas en una base de las de antes: `sembrar('AetherMusicDB', { song_files: [...] })`. */
export function sembrar(base, almacenes) {
  if (!bases.has(base)) bases.set(base, new Map());
  const todos = base === 'AetherMusicDB' ? { song_metadata: [], song_files: [], recording_files: [], app_images: [], ...almacenes } : almacenes;
  for (const [almacen, filas] of Object.entries(todos)) {
    if (!bases.get(base).has(almacen)) bases.get(base).set(almacen, { keyPath: LLAVE[almacen], filas: new Map() });
    for (const fila of filas) bases.get(base).get(almacen).filas.set(fila[LLAVE[almacen]], fila);
  }
}
export const enBase = (base, almacen) => [...(bases.get(base)?.get(almacen)?.filas.keys() ?? [])];
export const hayBases = () => [...bases.keys()];

// --- Frame ---
export let disco = crearDisco();
let vuelta = 0;
/** Un equipo nuevo, sin nada. */
export function equipoNuevo() {
  vuelta++; // lo que quede en marcha de la anterior ya no escribe en ninguna parte
  disco = crearDisco();
  bases.clear();
  motor.clear();
  g.__ordenes = null;
}
/** Abre Frame (o la cierra y la vuelve a abrir): la página con sus datos, y los módulos como recién cargados. */
export async function abrir() {
  for (const quitar of suyo.splice(0)) quitar();
  window.__almacen?.confirmar();
  await espera(20); // lo que la de antes estuviera terminando
  const esta = String(++vuelta);
  g.fetch = (direccion) => disco.fetch(direccion);
  g.FrameAlmacen = { pedir: (llave, ...x) => (llave === String(vuelta) ? disco.pedir(llave, ...x) : '') };
  Object.defineProperty(g, 'localStorage', { configurable: true, writable: true, value: motor });
  const nodo = { textContent: disco.datos(esta), getAttribute: () => 'ñ', remove() {} };
  g.document.getElementById = () => nodo;
  puente.runInThisContext();
  const de = (nombre) => import(pathToFileURL((CAPA && enCarpeta(CAPA, nombre)) || enCarpeta(SRC, nombre)).href + `?v=${vuelta}`);
  const nombres = { archivos: 'data/files', mudanza: 'data/move-files', guardado: 'data/stored', adjuntos: 'data/attachments', imagenes: 'data/images', cuenta: 'lib/account', invitado: 'lib/guest-link', ofrecer: 'lib/guest-migration', borradores: 'lib/recording-draft', antes: 'lib/old-version', musica: 'lib/old-music', escucha: 'lib/listening', grabadora: 'data/recorder', importar: 'lib/music-import', canciones: 'lib/music-store', letras: 'lib/lyrics', corazones: 'lib/song-favorites', nativo: 'lib/extensions/native', reloj: 'data/study-clock', seguro: 'lib/safe-storage', rescate: 'lib/session-recovery', notas: 'data/grades' };
  const app = { de };
  for (const [corto, nombre] of Object.entries(nombres)) app[corto] = await de(nombre);
  /** Lo que hace use-music.ts al entrar una persona. */
  app.entrar = async (uid) => {
    localStorage.setItem('userProfile', JSON.stringify({ ...JSON.parse(localStorage.getItem('userProfile') ?? '{}'), id: uid }));
    await app.mudanza.moveLibrary(uid);
    await app.musica.adoptPlatformMusic(uid);
    await app.mudanza.moveOldFiles(uid, () => true);
  };
  return app;
}

export const espera = (ms = 0) => new Promise((r) => setTimeout(r, ms));
export const ANA = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
export const BETO = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
export const INVITADO = '222222222222';
export const audio = (texto, tipo = 'audio/mpeg') => new Blob([texto], { type: tipo });
export const cancion = (id, owner, mas = {}) => ({ id, title: id, artist: 'x', album: '', picture: '', fileName: `${id}.mp3`, seq: 0, duration: 100, owner, ...mas });
export const dataUrl = (tipo, texto) => `data:${tipo};base64,${Buffer.from(texto).toString('base64')}`;
/** `{ tareas de quien }` → como se guarda. */
export const listas = (uid, datos) => Object.fromEntries(Object.entries(datos).map(([nombre, valor]) => [`${nombre}_${uid}`, JSON.stringify(valor)]));

let mal = 0;
export const zona = (nombre) => console.log(`\n${nombre}`);
export function mirar(que, bien, detalle = '') {
  if (!bien) mal++;
  console.log(`  ${bien ? 'bien ' : '✗ MAL'} ${que}${bien || detalle === '' ? '' : ` — ${typeof detalle === 'string' ? detalle : JSON.stringify(detalle)}`}`);
}
/** Los errores que la app va diciendo por la consola, sin ensuciar la salida. */
export const quejas = [];
console.error = (...x) => quejas.push(x.map(String).join(' '));
export function terminar() {
  console.log(mal ? `\n${mal} cosa(s) mal` : '\nTodo en su sitio');
  process.exit(mal ? 1 : 0);
}
