// ============================================================
// Guardar de verdad, y decirlo cuando no se pudo.
//
// En el programa, `localStorage` es el almacén de Frame (src-tauri/comun, almacen):
// cada persona en su carpeta, sin tope, con diario, fotos comprobadas y copias
// de siete días. Lo que se guarda junto (`together`) entra entero o no entra:
// culminar una tarea son cuatro cosas, y nunca se queda en dos.
//
// En un navegador suelto (las pruebas) no hay más que el localStorage del motor,
// con la misma forma.
// ============================================================

interface NativeStore {
  /** Guarda ya. `true` solo si estas claves (o todas) están en el disco. */
  confirmar(claves?: string[]): boolean;
  /** '' o por qué lo último no se guardó: 'espacio' o 'disco'. */
  fallo(): string;
  /** Lo que estaba roto al abrir y de dónde se rehízo. */
  avisos: { caja: string; de: string }[];
  /** La carpeta de una persona, entera, con sus copias. '' si no queda nada, o por qué ('en-uso': algo sigue abierto en otro
   *  programa; ya no se ve en Frame, que termina de borrarlo sola). */
  olvidar(uid: string): string;
  /** Todo, de todos. Contesta igual. */
  vaciar(): string;
  /** De quién no se dejaron leer los datos al abrir: otro programa los tenía. Sin ellos no se empieza (main.tsx). */
  sinLeer: string[];
  /** ¿Se dejan leer ya? */
  releer(): boolean;
  /** Cuándo se estrenó este almacén (ms), si se sabe. */
  desde?: number | null;
  /** Lo que guardaba el motor web, el mes que se conserva. */
  viejo: Storage | null;
  /** Lo mismo, si después de mudarse se trabajó con una versión anterior (old-version.ts). */
  deAntes: Storage | null;
  yaEsta(): void;
  /** Lo que pesa (data/files.ts): de cada persona, por clase y nombre, cuántos bytes mide y cuándo cambió. */
  archivos: Record<string, Record<string, Record<string, [size: number, at: number]>>>;
  /** Su carpeta en el disco. Solo en Android: su motor de música lee los archivos él mismo. */
  raiz: string;
  /** Lo largo que puede ser el nombre de un documento. */
  nombre: number;
  /** Los bytes libres en el disco; `Infinity`, si no se sabe. */
  libre(): number;
  /** La dirección de un archivo, para la página. */
  ver(camino: string): string;
  /** Un cambio en los archivos: '' si quedó hecho, o por qué no. */
  archivo(orden: string, cabeza: string, base64: string): string;
  /** Un trozo de un archivo grande, sin parar la página mientras se escribe. En Android no está. */
  trozo?(cabeza: string, bytes: ArrayBuffer): Promise<string>;
  /** Algo que hizo otra ventana, o el programa por su cuenta. */
  oye(orden: string, cabeza: string): void;
}
export const nativeStore = (): NativeStore | undefined =>
  typeof window === 'undefined' ? undefined : (window as { __almacen?: NativeStore }).__almacen;

/** Lo que no se pudo guardar, para decirlo: sin sitio en el almacén del navegador, en el disco, o un disco que no deja escribir. */
type SaveFailure = 'storage' | 'disk' | 'blocked';
/** `undone`: el cambio que lo pidió volvió atrás. Si no, Frame lo tiene en memoria y sigue intentando guardarlo. */
type FailureListener = (why: SaveFailure, undone: boolean) => void;
let failureListener: FailureListener | null = null;
/** Se dice una vez y no más hasta pasados diez minutos: Wire y el almacén reintentan sin parar. */
let saidAt = -Infinity;
const announce = (why: SaveFailure, undone: boolean): void => {
  if (performance.now() - saidAt < 600_000) return;
  saidAt = performance.now();
  failureListener?.(why, undone);
};
const nativeFailure = (): SaveFailure => (nativeStore()?.fallo() === 'espacio' ? 'disk' : 'blocked');
const announceNative = () => announce(nativeFailure(), false);
export const onSaveFailure = (listener: FailureListener | null): void => {
  failureListener = listener;
  window.removeEventListener('frame:sin-guardar', announceNative);
  if (listener) window.addEventListener('frame:sin-guardar', announceNative);
};
/** Un archivo que no cupo (una canción, una foto, una grabación). */
export const announceNoSpace = (): void => announce('disk', true);

export const isQuotaError = (error: unknown): boolean =>
  error instanceof DOMException &&
  (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED');

/** Quien quiere saber que algo se guardó (o volvió atrás): data/stored.ts. */
const watchers = new Set<(keys: string[]) => void>();
export const onStored = (watcher: (keys: string[]) => void): void => void watchers.add(watcher);

const KEY_CHANGED = 'frame:cambio';
let engineWatched = false;
/** El almacén del motor web solo avisa a las demás ventanas: aquí se le pone quien avise también a esta. */
function watchEngineStorage(): void {
  if (engineWatched) return;
  engineWatched = true;
  const proto = Storage.prototype;
  const { setItem, removeItem } = proto;
  const tell = (store: Storage, key: string) => {
    if (store === window.localStorage) window.dispatchEvent(new CustomEvent(KEY_CHANGED, { detail: key }));
  };
  proto.setItem = function (key, value) {
    setItem.call(this, key, value);
    tell(this, key);
  };
  proto.removeItem = function (key) {
    removeItem.call(this, key);
    tell(this, key);
  };
}

/** Cada clave que cambia en esta ventana, la escriba quien la escriba y en el mismo instante. Devuelve cómo dejar de oírlo. */
export function onKeyChanged(listener: (key: string) => void): () => void {
  if (!nativeStore()) watchEngineStorage();
  const hear = (event: Event) => listener((event as CustomEvent<string>).detail);
  window.addEventListener(KEY_CHANGED, hear);
  return () => window.removeEventListener(KEY_CHANGED, hear);
}

/** Que cada uno guarde lo que tenga a medias. `true`: está todo en el disco, y Frame se puede cerrar. */
export function settle(): boolean {
  window.dispatchEvent(new Event('pagehide'));
  return nativeStore()?.confirmar() ?? true;
}

/** Vuelve a cargar Frame. Mientras la página se va, en Windows ya no se puede escribir: por eso, antes. */
export function reloadFrame(): void {
  settle();
  window.location.reload();
}

/** Cuántas veces no se pudo guardar algo desde que se abrió Frame. Quien pide varios cambios seguidos (la IA) lo compara al acabar. */
let failures = 0;
export const saveFailures = (): number => failures;

/** Lo que decía cada clave antes de la tanda en curso: si no cabe, vuelve todo. */
let batch: Map<string, string | null> | null = null;

const put = (key: string, raw: string | null): void =>
  raw === null ? window.localStorage.removeItem(key) : window.localStorage.setItem(key, raw);

/**
 * Hace varios cambios como uno solo. `true`: está todo en el disco. `false`: no
 * se guardó nada, todo sigue como estaba y ya se avisó a la persona. Dentro de
 * otra tanda, el resultado es el de la de fuera. `asked: false`: no lo pidió
 * nadie ahora mismo (la sincronización): si no cabe, se dice de vez en cuando.
 */
export function together(change: () => void, asked = true): boolean {
  if (batch) {
    change();
    return true;
  }
  const before = (batch = new Map<string, string | null>());
  let why: SaveFailure | null = null;
  let broken: unknown = null;
  try {
    change();
  } catch (error) {
    if (isQuotaError(error)) why = 'storage';
    else broken = error;
  } finally {
    batch = null;
  }
  const native = nativeStore();
  if (!why && !broken && native && !native.confirmar([...before.keys()])) why = nativeFailure();
  if (why || broken) {
    failures++;
    for (const [key, raw] of before) put(key, raw);
    native?.confirmar();
  }
  if (before.size > 0) for (const watcher of watchers) watcher([...before.keys()]);
  if (broken) throw broken;
  if (why) (asked ? failureListener : announce)?.(why, true);
  return !why;
}

/** Guarda `value` en `key`. `true` solo si quedó escrito; si no, ya se avisó a la persona. */
export function safeWrite<T>(key: string, value: T): boolean {
  if (typeof window === 'undefined') return false;
  const payload = JSON.stringify(value);
  return together(() => {
    const now = window.localStorage.getItem(key);
    if (now === payload) return;
    if (!batch!.has(key)) batch!.set(key, now);
    put(key, payload);
  });
}

/** Quita `key`, con las mismas garantías. */
export const safeRemove = (key: string): boolean =>
  together(() => {
    const now = window.localStorage.getItem(key);
    if (now === null) return;
    if (!batch!.has(key)) batch!.set(key, now);
    put(key, null);
  });

const parseOrNull = <T,>(raw: string | null): T | null => {
  if (raw === null || raw === '') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

/** Lee `key`; si falta o no se entiende, `defaultValue`. */
export function safeRead<T>(key: string, defaultValue: T): T {
  if (typeof window === 'undefined') return defaultValue;
  const raw = window.localStorage.getItem(key);
  const parsed = parseOrNull<T>(raw);
  if (parsed !== null) return parsed;
  // Cadena suelta no-JSON (formatos antiguos): se respeta tal cual.
  return raw !== null && raw !== '' && typeof defaultValue === 'string' ? (raw as unknown as T) : defaultValue;
}

/** Lee una COLECCIÓN: siempre una lista de objetos. */
export function safeReadArray<T>(key: string): T[] {
  const value = safeRead<unknown>(key, []);
  return Array.isArray(value) ? value.filter((item): item is T => item !== null && typeof item === 'object') : [];
}
