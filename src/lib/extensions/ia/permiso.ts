import { extRead, extWrite, listInstalled } from '@/lib/extensions/store';
import { IA } from '@/lib/extensions/ia/tools';
import { profilesOnDevice } from '@/lib/profile-scope';

// ============================================================
// Quién deja que las IA de este equipo vean y cambien sus datos (2.0.3).
//
// La extensión se instala en el equipo, pero el Claude de una persona no
// puede leer los datos de otra porque compartan laptop: el puente local solo
// se abre con el perfil de quien lo permitió.
// ============================================================

export const IA_PEOPLE_CHANGED = 'frame-ia-people';

export function iaAllowed(uid: string | undefined): boolean {
  if (!uid) return false;
  const people = extRead<string[] | null>(IA, 'people', null);
  if (Array.isArray(people)) return people.includes(uid);
  // Hasta la 2.0.2 no se preguntaba. Instalada y con un solo perfil no hay duda de quién la puso; con varios, que lo diga cada uno.
  const alone = listInstalled().some((entry) => entry.id === IA) && [...profilesOnDevice()].every((other) => other === uid);
  if (alone) extWrite(IA, 'people', [uid]);
  return alone;
}

export function allowIa(uid: string, allowed: boolean): void {
  const people = new Set(extRead<string[] | null>(IA, 'people', null) ?? []);
  if (allowed) people.add(uid);
  else people.delete(uid);
  extWrite(IA, 'people', [...people]);
  window.dispatchEvent(new Event(IA_PEOPLE_CHANGED));
}
