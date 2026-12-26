// ============================================================
// De invitado a cuenta sin empezar de cero.
//
// Un estudiante prueba Frame como invitado (id local de 12 dígitos), acumula
// asignaturas y sesiones, y luego entra con su cuenta: el perfil pasa a usar
// el UUID de Supabase y todas sus claves `*_<idInvitado>` quedaban
// inalcanzables. Veía la app vacía y creía haberlo perdido todo.
//
// Lo normal es vincular desde dentro («Vincular con Google», guest-link.ts),
// que traslada solo. Esto cubre el otro camino: cerrar la sesión de invitado y
// entrar con Google desde la pantalla de acceso. Entonces se OFRECE sumar ese
// perfil (puede ser de otra persona que usó el mismo equipo) y, si se acepta,
// se fusiona con la misma lógica, que nunca borra ni duplica. El perfil de
// invitado sigue intacto en el equipo.
// ============================================================

import { guestLinkedTo } from '@/lib/guest-link';
import type { UserProfile } from '@/types';

// Basta con una para ofrecer la fusión. Incluye lo que no exige asignatura
// (anotaciones sueltas, grabaciones, el calendario y sus colores): un invitado
// puede tener solo eso, y el traslado ya lo lleva.
const DATA_KEYS = [
  'courses',
  'tasks',
  'studySessions',
  'habits',
  'notes',
  'archivedTasks',
  'looseNotes',
  'recordings',
  'localEvents',
  'dayColors',
];

const hasData = (uid: string): boolean =>
  DATA_KEYS.some((name) => {
    try {
      const raw = localStorage.getItem(`${name}_${uid}`);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) && parsed.length > 0;
    } catch {
      return false;
    }
  });

const parse = <T,>(key: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
  } catch {
    return null;
  }
};

// Los perfiles de invitado que se cerraron en este equipo. `lastLocalProfile` guarda el último (el único que recordaban
// las versiones anteriores); los demás van en la lista: empezar uno nuevo no puede dejar al anterior sin puerta.
const LAST_KEY = 'lastLocalProfile';
const LIST_KEY = 'closedGuests';

/** Del último al primero, sin los que ya pasaron a una cuenta. */
export function closedGuests(): UserProfile[] {
  const all = [parse<UserProfile>(LAST_KEY), ...(parse<UserProfile[]>(LIST_KEY) ?? [])];
  const seen = new Set<string>();
  return all.filter((guest): guest is UserProfile => {
    if (!guest?.id || !/^\d{12}$/.test(guest.id) || seen.has(guest.id) || guestLinkedTo(guest.id)) return false;
    return !!seen.add(guest.id);
  });
}

/** Cierra su sesión: se podrá volver a él. */
export function rememberGuest(guest: UserProfile): void {
  const others = closedGuests().filter((g) => g.id !== guest.id);
  localStorage.setItem(LIST_KEY, JSON.stringify(others));
  localStorage.setItem(LAST_KEY, JSON.stringify(guest));
}

/** Se ha vuelto a él. */
export function reopenGuest(id: string): void {
  const [last, ...others] = closedGuests().filter((g) => g.id !== id);
  if (last) localStorage.setItem(LAST_KEY, JSON.stringify(last));
  else localStorage.removeItem(LAST_KEY);
  localStorage.setItem(LIST_KEY, JSON.stringify(others));
}

const answeredKey = (accountUid: string) => `guestAdoptionAnswered_${accountUid}`;
/** Por cuáles se le preguntó ya. Hasta la 2.0.4 solo se apuntaba que se había preguntado: por el que hubiera entonces. */
const answered = (accountUid: string): string[] => {
  const said = parse<string[] | number>(answeredKey(accountUid));
  return Array.isArray(said) ? said : said ? closedGuests().slice(0, 1).map((g) => g.id) : [];
};

/** El perfil de invitado de este equipo que merece ofrecerse, o null. */
export function findGuestToAdopt(accountUid: string): UserProfile | null {
  const asked = answered(accountUid);
  return closedGuests().find((guest) => !asked.includes(guest.id) && hasData(guest.id)) ?? null;
}

export function rememberAdoptionAnswer(accountUid: string, guestId: string): void {
  try {
    localStorage.setItem(answeredKey(accountUid), JSON.stringify([...answered(accountUid), guestId]));
  } catch {
    /* se volverá a preguntar */
  }
}
