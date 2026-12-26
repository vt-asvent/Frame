// Lo que cada extensión guarda en este equipo, con su prefijo.

export const extKey = (id: string, name: string) => `frameExt:${id}:${name}`;

export function extRead<T>(id: string, name: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(extKey(id, name));
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function extWrite(id: string, name: string, value: unknown): void {
  try {
    if (value === undefined || value === null) localStorage.removeItem(extKey(id, name));
    else localStorage.setItem(extKey(id, name), JSON.stringify(value));
  } catch {
    /* lleno o bloqueado: la extensión sigue sin recordar */
  }
}

/** Nombre de la base IndexedDB propia de una extensión (si la necesita). */
export const extDatabase = (id: string) => `frameExt:${id}`;
