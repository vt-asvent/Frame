import { BACKGROUND, extRead } from '@/lib/extensions/ext-data';

// Las extensiones de Frame que ya no existen, y lo que dejaron en este equipo: sus ajustes (`frameExt:<id>:…`), su base y, si
// tenía una, su conexión con el Google Drive de la persona.

const ALIVE = new Set([BACKGROUND, 'frame.aklore', 'frame.ia']);

/** Cuáles dejaron algo, y de quién era su conexión con Google Drive. */
export function extensionsLeftBehind(): { id: string; connection: { owner?: string; email?: string } | null }[] {
  const ids = new Set<string>();
  for (let i = 0; i < localStorage.length; i++) {
    const id = /^frameExt:(frame\.[a-z0-9.-]+):/.exec(localStorage.key(i) ?? '')?.[1];
    if (id && !ALIVE.has(id)) ids.add(id);
  }
  return [...ids].map((id) => ({ id, connection: extRead(id, 'connection', null) }));
}
