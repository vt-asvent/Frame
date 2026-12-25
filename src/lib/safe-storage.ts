import { tr } from '@/lib/i18n';

// ============================================================
// Guardar de verdad, y decirlo cuando no se pudo.
//
// En el programa, `localStorage` es el almacén de Frame (src-tauri/almacen):
// cada persona en su carpeta, sin tope, con diario, fotos comprobadas y copias
// de siete días. `safeWrite` contesta `true` cuando está en el disco; si no se
// pudo, lo escrito sigue en pantalla, se avisa y se reintenta solo.
//
// En un navegador suelto (las pruebas) no hay más que el localStorage del
// motor, que puede llenarse o quedarse a medias: ahí la última versión buena de
// cada clave se conserva al lado, en `<clave>__bak`. Las que ya existían de
// antes se siguen leyendo.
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
}
export const nativeStore = (): NativeStore | undefined =>
  typeof window === 'undefined' ? undefined : (window as { __almacen?: NativeStore }).__almacen;

const BACKUP_SUFFIX = '__bak';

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
const announceNative = () => announce(nativeStore()?.fallo() === 'espacio' ? 'disk' : 'blocked');
export const onSaveFailure = (listener: FailureListener | null): void => {
  failureListener = listener;
  window.removeEventListener('frame:sin-guardar', announceNative);
  if (listener) window.addEventListener('frame:sin-guardar', announceNative);
};
/** IndexedDB sin espacio (audios, imágenes, adjuntos). */
export const announceNoSpace = (): void => announce('disk');

export const isQuotaError = (error: unknown): boolean =>
  error instanceof DOMException &&
  (error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED');

const parseOrNull = <T,>(raw: string | null): T | null => {
  if (raw === null || raw === '') return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

/** Guarda `value` en `key`. `true` solo si quedó escrito; si no, ya se avisó a la persona. */
export function safeWrite<T>(key: string, value: T): boolean {
  if (typeof window === 'undefined') return false;

  let payload: string;
  try {
    payload = JSON.stringify(value);
  } catch (error) {
    console.warn(`No se pudo serializar “${key}”:`, error);
    return false;
  }

  const native = nativeStore();
  if (native) {
    window.localStorage.setItem(key, payload);
    if (native.confirmar()) return true;
    saidAt = -Infinity; // esto lo pidió la persona ahora mismo: se le dice siempre
    announceNative();
    return false;
  }

  try {
    // La versión anterior, si era legible, pasa a ser la red de seguridad.
    const previous = window.localStorage.getItem(key);
    if (previous !== null && previous !== payload && parseOrNull(previous) !== null) {
      try {
        window.localStorage.setItem(`${key}${BACKUP_SUFFIX}`, previous);
      } catch {
        // Sin sitio para el respaldo: se sigue igualmente con la escritura
        // principal, que es la que de verdad no puede fallar.
      }
    }

    try {
      window.localStorage.setItem(key, payload);
    } catch (error) {
      if (!isQuotaError(error)) throw error;
      // No cabe con su copia al lado: se suelta la copia y se prueba otra vez.
      // Si ni así, la copia vuelve a su sitio (la versión anterior sigue en `key`).
      const backupKey = `${key}${BACKUP_SUFFIX}`;
      const backup = window.localStorage.getItem(backupKey);
      window.localStorage.removeItem(backupKey);
      try {
        window.localStorage.setItem(key, payload);
      } catch (stillFull) {
        if (backup !== null) window.localStorage.setItem(backupKey, backup);
        throw stillFull;
      }
    }

    // Releer y comparar: una escritura truncada se detecta AQUÍ y no meses
    // después, cuando ya no hay nada que recuperar.
    if (window.localStorage.getItem(key) !== payload) {
      throw new Error(tr('la relectura no coincide con lo escrito'));
    }
    return true;
  } catch (error) {
    console.warn(`Error al guardar “${key}”:`, error);
    if (isQuotaError(error)) failureListener?.('storage');
    return false;
  }
}

/**
 * Lee `key`. Si su contenido está corrupto pero hay respaldo válido, lo
 * restaura y lo devuelve. `defaultValue` es el último recurso.
 */
export function safeRead<T>(key: string, defaultValue: T): T {
  if (typeof window === 'undefined') return defaultValue;

  const raw = window.localStorage.getItem(key);
  const parsed = parseOrNull<T>(raw);
  if (parsed !== null) return parsed;

  // Cadena suelta no-JSON (formatos antiguos): se respeta tal cual.
  if (raw !== null && raw !== '' && typeof defaultValue === 'string') return raw as unknown as T;

  const backup = parseOrNull<T>(window.localStorage.getItem(`${key}${BACKUP_SUFFIX}`));
  if (backup !== null) {
    console.warn(`“${key}” estaba ilegible; restaurado desde el respaldo local.`);
    try {
      window.localStorage.setItem(key, JSON.stringify(backup));
    } catch {
      /* la restauración en disco es un extra; el valor ya se devuelve */
    }
    return backup;
  }

  return defaultValue;
}

/**
 * Lectura de una COLECCIÓN: devuelve siempre un array de objetos.
 * Si la clave principal trae basura pero el respaldo tiene una lista buena,
 * gana el respaldo — perder el orden de ayer es mejor que perderlo todo.
 */
export function safeReadArray<T>(key: string): T[] {
  const clean = (value: unknown): T[] | null => {
    if (!Array.isArray(value)) return null;
    return value.filter((item): item is T => item !== null && typeof item === 'object');
  };

  const direct = clean(safeRead<unknown>(key, []));
  if (direct !== null && direct.length > 0) return direct;

  const backup = clean(parseOrNull(localStorage.getItem(`${key}${BACKUP_SUFFIX}`)));
  // Solo se prefiere el respaldo si la clave principal quedó vacía Y el
  // respaldo tiene contenido: así una lista vaciada a propósito se respeta.
  if (direct !== null && direct.length === 0 && backup && backup.length > 0) {
    const raw = localStorage.getItem(key);
    if (raw === null || parseOrNull(raw) === null) return backup;
  }

  return direct ?? backup ?? [];
}
