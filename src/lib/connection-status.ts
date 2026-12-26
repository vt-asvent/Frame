import { useSyncExternalStore } from 'react';

// ============================================================
// «Sin conexión»: un solo estado para la falta de internet y para la sesión
// en la nube que se cerró por su cuenta.
//
// Antes cada caso tenía su franja bajo la cabecera («Tu sesión en la nube se
// cerró…»). Ahora, menos es más: aparece un mensaje breve «Sin conexión» en la
// esquina inferior izquierda, que sube hasta la campana (ConnectionNotice), y
// queda como notificación mientras dure (NotificationCenter). Desde ella, si
// lo que se perdió fue la sesión, se vuelve a conectar la cuenta sin salir de
// donde se está (ReconnectDialog, 1.9.5): antes había que cerrar sesión y
// volver a entrar desde la pantalla de acceso.
// ============================================================

const LOST_KEY = 'frameSessionLost';
/** Cuándo se perdió: cada vez es una notificación nueva. */
const LOST_AT_KEY = 'frameSessionLostAt';
export const CONNECTION_FLASH_EVENT = 'frame:connection-flash';
/** Un corte más corto que esto no se anuncia (el wifi del colegio parpadea). */
const OFFLINE_GRACE_MS = 3000;

interface ConnectionState {
  /** Sin internet desde (ms), o null con conexión. */
  offlineSince: number | null;
  /** Cuenta cuya sesión en la nube se cerró sola (persiste entre arranques), y desde cuándo. */
  sessionLostFor: string | null;
  sessionLostAt: number;
}

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

let state: ConnectionState = {
  offlineSince: typeof navigator !== 'undefined' && navigator.onLine === false ? Date.now() : null,
  sessionLostFor: typeof window !== 'undefined' ? read(LOST_KEY) : null,
  sessionLostAt: typeof window !== 'undefined' ? Number(read(LOST_AT_KEY)) || 0 : 0,
};
const listeners = new Set<() => void>();

function setState(next: Partial<ConnectionState>): void {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export function getConnectionState(): ConnectionState {
  return state;
}

export const useConnectionState = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state
  );

/** Pide el aviso animado («Sin conexión» que sube a la campana). */
function flash(): void {
  window.dispatchEvent(new Event(CONNECTION_FLASH_EVENT));
}

export function markSessionLost(uid: string): void {
  // Ya está dicho: sin repetir el aviso animado cada vez que algo lo confirma.
  if (state.sessionLostFor === uid) return;
  const at = Date.now();
  try {
    localStorage.setItem(LOST_KEY, uid);
    localStorage.setItem(LOST_AT_KEY, String(at));
  } catch {
    /* solo es el aviso */
  }
  setState({ sessionLostFor: uid, sessionLostAt: at });
  flash();
}

export function clearSessionLost(): void {
  if (state.sessionLostFor === null) return;
  try {
    localStorage.removeItem(LOST_KEY);
    localStorage.removeItem(LOST_AT_KEY);
  } catch {
    /* nada */
  }
  setState({ sessionLostFor: null, sessionLostAt: 0 });
}

/** Pide el recuadro «Vuelve a conectar tu cuenta» (ReconnectDialog). */
export const RECONNECT_EVENT = 'frame:reconnect';
export function askToReconnect(): void {
  window.dispatchEvent(new Event(RECONNECT_EVENT));
}

/** La cuenta volvió a conectarse sin salir de Frame: que todo se ponga al día (Dispositivos, sincronización). */
export const SESSION_RESTORED_EVENT = 'frame:session-restored';

// --- Internet: se vigila desde que se carga el módulo ---
if (typeof window !== 'undefined') {
  let pending: number | null = null;
  window.addEventListener('offline', () => {
    if (pending !== null) window.clearTimeout(pending);
    pending = window.setTimeout(() => {
      pending = null;
      if (navigator.onLine) return;
      setState({ offlineSince: Date.now() });
      flash();
    }, OFFLINE_GRACE_MS);
  });
  window.addEventListener('online', () => {
    if (pending !== null) window.clearTimeout(pending);
    pending = null;
    if (state.offlineSince !== null) setState({ offlineSince: null });
  });
}
