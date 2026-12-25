// ============================================================
// Guardar de verdad, y decirlo cuando no se pudo.
//
// En el programa, `localStorage` es el almacén de Frame (src-tauri/almacen):
// cada persona en su carpeta, sin tope, con diario, fotos comprobadas y copias
// de siete días. Lo que se guarda junto (`together`) entra entero o no entra:
// culminar una tarea son cuatro cosas, y nunca se queda en dos.
//
// En un navegador suelto (las pruebas) no hay más que el localStorage del motor,
// con la misma forma.
// ============================================================

interface NativeStore {
  /** Guarda ya. `true` solo si todo está en el disco. */
  confirmar(): boolean;
  /** '' o por qué lo último no se guardó: 'espacio' o 'disco'. */
  fallo(): string;
  /** Lo que estaba roto al abrir y de dónde se rehízo. */
  avisos: { caja: string; de: string }[];
  /** La carpeta de una persona, entera, con sus copias. */
  olvidar(uid: string): boolean;
  /** Se llama con cada clave que cambia, la escriba quien la escriba. */
  alCambiar: ((key: string) => void) | null;
  /** Lo que pesa (data/files.ts): de cada persona, por clase y nombre, cuántos bytes mide y cuándo cambió. */
  archivos: Record<string, Record<string, Record<string, [size: number, at: number]>>>;
  /** Su carpeta en el disco. Solo en Android: su motor de música lee los archivos él mismo. */
  raiz: string;
  /** La dirección de un archivo, para la página. */
  ver(camino: string): string;
  /** Un cambio en los archivos: '' si quedó hecho, o por qué no. */
  archivo(orden: string, cabeza: string, base64: string): string;
  /** Algo que hizo otra ventana, o el programa por su cuenta. */
  oye(orden: string, cabeza: string): void;
}
export const nativeStore = (): NativeStore | undefined =>
  typeof window === 'undefined' ? undefined : (window as { __almacen?: NativeStore }).__almacen;

/** Lo que no se pudo guardar, para decirlo: sin sitio en el almacén del navegador, en el disco, o un disco que no deja escribir. */
export type SaveFailure = 'storage' | 'disk' | 'blocked';
type FailureListener = (why: SaveFailure) => void;
let failureListener: FailureListener | null = null;
/** Se dice una vez y no más hasta pasados diez minutos: Wire y el almacén reintentan sin parar. */
let saidAt = -Infinity;
const announce = (why: SaveFailure): void => {
  if (performance.now() - saidAt < 600_000) return;
  saidAt = performance.now();
  failureListener?.(why);
};
const nativeFailure = (): SaveFailure => (nativeStore()?.fallo() === 'espacio' ? 'disk' : 'blocked');
const announceNative = () => announce(nativeFailure());
export const onSaveFailure = (listener: FailureListener | null): void => {
  failureListener = listener;
  window.removeEventListener('frame:sin-guardar', announceNative);
  if (listener) window.addEventListener('frame:sin-guardar', announceNative);
};
/** Un archivo que no cupo (una canción, una foto, una grabación). */
export const announceNoSpace = (): void => announce('disk');

export const isQuotaError = (error: unknown): boolean =>
  error instanceof DOMException &&
  (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED');

/** Quien quiere saber que algo se guardó (o volvió atrás): lib/stored.ts. */
const watchers = new Set<(keys: string[]) => void>();
export const onStored = (watcher: (keys: string[]) => void): void => void watchers.add(watcher);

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
  if (!why && !broken && native && !native.confirmar()) why = nativeFailure();
  if (why || broken) {
    for (const [key, raw] of before) put(key, raw);
    native?.confirmar();
  }
  if (before.size > 0) for (const watcher of watchers) watcher([...before.keys()]);
  if (broken) throw broken;
  if (why) (asked ? failureListener : announce)?.(why);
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
