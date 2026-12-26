// ============================================================
// Fusión de estado entre dispositivos.
//
// El problema que resuelve: hasta ahora cada dispositivo subía su estado
// COMPLETO cada minuto, así que el último en sincronizar pisaba al otro. Con
// un solo equipo daba igual; con Frame Móvil en paralelo es pérdida de datos.
//
// La solución NO es tocar el modelo de datos (ninguna pantalla escribe fechas
// de modificación) sino llevar una contabilidad aparte:
//
//   · `lastSyncedSnapshot_<uid>` guarda cómo estaban los datos la última vez
//     que se sincronizó.
//   · Al sincronizar se compara el estado actual contra esa foto: lo que
//     cambió recibe marca de modificación; lo que desapareció recibe una
//     LÁPIDA. Sin lápidas, borrar una tarea en el móvil la resucitaría desde
//     el escritorio en la siguiente vuelta.
//   · La fusión decide registro a registro por marca más reciente.
//   · En lo que la persona escribe (2.0.5) decide algo más fiel que la hora: de
//     qué versión salió cada una (sync-versions.ts). Si una salió de la otra,
//     vale la nueva. Si cambió en los dos sitios sin haberse visto, se juntan los
//     dos cambios campo por campo (record-merge.ts), partiendo de la última
//     versión que las dos llevan dentro: de cada cambio se anota cómo estaba.
//   · Una tarea es la misma esté pendiente, culminada o sin completar: se decide
//     una vez, con el sitio en el que queda, y no lista por lista.
//
// Resultado: dos dispositivos pueden trabajar a la vez y ninguno pisa al otro.
//
// 1.6.8: claves retiradas que ya no viajan (las clases y su horario, la
// bitácora de reproducciones y la frase de la barra: la mitad del respaldo de
// una cuenta con uso), vídeos de estudio e imágenes por referencia como
// colecciones, y una huella CANÓNICA del estado (sin depender del orden de
// claves ni de filas) para no escribir en la nube lo que ya está allí.
// ============================================================

import { joinHabit } from '@/lib/habit-days';
import { join } from '@/lib/record-merge';
import { KNOWN_KEYS, type LocalSnapshot } from '@/lib/storage-snapshot';
import { hasOthers } from '@/lib/sync-peers';
import { carries, descends, encodeVersion, shortId, together, versionOf, type Version } from '@/lib/sync-versions';
import type { Habit } from '@/types';

/** Se aplicó algo llegado de la nube (lo emite el layout; ver supabase/sync.ts). Aquí, para no cargar el cliente. */
export const CLOUD_APPLIED_EVENT = 'frame:cloud-applied';

/** Colecciones: arrays de registros identificados por `id`. Se fusionan uno a uno. */
const COLLECTION_KEYS = [
  'courses',
  'tasks',
  'notes',
  'archivedTasks',
  'incompleteTasks',
  'archivedNotes',
  'localEvents',
  // Un registro por casilla pintada (id = el día "YYYY-MM-DD").
  'dayColors',
  'habits',
  'studySessions',
  'dailyPerformances',
  'playlists',
  'spaces',
  // Índice de imágenes sincronizadas (id = clave de la imagen): cada imagen
  // se fusiona por separado, así cambiar dos en dos equipos no choca.
  'syncedImages',
  // Anotaciones sin asignatura (id propio, como las notas).
  'looseNotes',
  // Vídeos de estudio (id = el de YouTube). Viajan desde la 1.6.8: desde que
  // Frame no descarga (1.6.1) ya no llevan rutas de este equipo.
  'studyVideos',
  // Imágenes de asignaturas, colecciones y playlists POR REFERENCIA (1.6.8):
  // la de la galería viaja como su código y su encuadre; la propia, no.
  'imageRefs',
  // Canciones con corazón (1.6.9, id = la clave de la canción): quitar el
  // corazón deja una lápida, así que también viaja.
  'songFavorites',
  // Horarios de Inicio (1.9.0, id propio): uno por foto subida.
  'timetables',
  // Favoritos de la Biblioteca (1.9.2, id = el del archivo): como el corazón
  // de las canciones, quitar uno deja su lápida.
  'loreFavorites',
  // Repaso de la Biblioteca (1.9.7, id = la clave del juego de tarjetas, o
  // `perfil` para la convocatoria): empezar de nuevo deja su lápida.
  'loreStudy',
  // Qué asignatura es cada nombre del horario (1.9.3, id = el nombre
  // normalizado): vale para todos los horarios de la cuenta.
  'subjectLinks',
  // Fichas de las grabaciones de voz (2.0.0, id propio); borrar una deja su lápida.
  'recordings',
] as const;

/** Los que se juntan si cambiaron en los dos sitios. En los demás (una foto, un color, un corazón), el más reciente entero. */
const JOINED = new Set([
  'courses', 'tasks', 'notes', 'archivedTasks', 'incompleteTasks', 'archivedNotes', 'localEvents', 'habits', 'studySessions',
  'playlists', 'spaces', 'looseNotes', 'recordings', 'loreStudy',
]);
/** Una ficha pasa de una lista a otra al culminarla o archivarla: sigue siendo la misma, y no puede quedar en dos. La primera es la de lo abierto. */
const FAMILIES: readonly (readonly string[])[] = [['tasks', 'archivedTasks', 'incompleteTasks'], ['notes', 'archivedNotes']];
/** Lo que solo lleva una ficha cerrada. */
const CLOSING = ['archivedAt', 'outcome'];
/** Las listas en las que puede estar lo que está en `key`. */
export const listsOf = (key: string): readonly string[] => FAMILIES.find((family) => family.includes(key)) ?? [key];
/** De qué se habla: una ficha, esté en la lista que esté, o un valor suelto. */
const pathOf = (key: string, id?: string): string => (id === undefined ? key : `${listsOf(key)[0]}/${id}`);

/**
 * Dónde viaja de qué versión salió cada ficha (sync-versions.ts): con las marcas, bajo una lista vacía. Las versiones anteriores la
 * guardan sin entenderla. Con un solo equipo no hace falta: nadie más cambia nada.
 */
const VERSIONS = 'versions';
/** Cuánto se recuerda. Con algo más viejo decide la hora. */
const VERSIONS_MS = 14 * 24 * 60 * 60 * 1000;
const codeOf = (path: string): string => fingerprint(path).slice(-8);
/** Sin las que ya no hace falta recordar. */
const fresh = (codes: Record<string, Mark>, now: Iso): Record<string, Mark> =>
  Object.fromEntries(Object.entries(codes).filter(([, { u }]) => parseInt(u ?? '', 36) > Date.parse(now) - VERSIONS_MS));
const versionIn = (meta: SyncMeta, path: string, stamp: Iso | undefined): Version => versionOf(stamp, meta.collections[VERSIONS]?.[codeOf(path)]?.u);

/**
 * Claves retiradas (1.6.8). Un dispositivo con una versión anterior aún las
 * envía; la fusión las descarta y nunca vuelven a la nube desde aquí. La copia
 * de cada equipo se queda donde está (nada se borra del dispositivo):
 *   · classSessions y schedules: las clases y el horario, invisibles desde la 1.6.6;
 *   · playHistory: la bitácora de reproducciones, sin escribirse desde la 1.5.4;
 *   · headerQuote: la frase propia de la barra, retirada en la 1.6.2;
 *   · school: el colegio del perfil de Aether OS;
 *   · competencyCourseIds: las asignaturas de la matriz de competencias, retirada en la 1.9.0.
 */
export const RETIRED_KEYS: ReadonlySet<string> = new Set(['classSessions', 'schedules', 'playHistory', 'headerQuote', 'school', 'competencyCourseIds']);

/**
 * Colecciones que una versión anterior no conoce como tales (`studyVideos` e
 * `imageRefs`: la 1.6.7 / móvil 1.1.3; `songFavorites`: también la 1.6.8 /
 * 1.1.4): al escribir, conserva sus registros pero pierde sus marcas (y les
 * pone una suelta). La huella del estado no cuenta esas marcas; sus
 * registros, sí. Si las contara, la versión nueva las restituiría tras cada
 * escritura de la anterior y la anterior las volvería a quitar: un reenvío
 * sin fin entre las dos (lo encontró la prueba de dos dispositivos,
 * scripts/probar-sincronizacion.mjs). Desde la 1.6.9 una versión conserva
 * intacto lo que no conoce (ver `isForeign`): esta lista ya no crece.
 */
const MARKS_LOST_BY_OLD = new Set(['studyVideos', 'imageRefs', 'songFavorites']);

/**
 * Clave de la nube que esta versión no conoce: la añadió una versión más
 * nueva. Desde la 1.6.9 viaja intacta (datos y marcas) aunque aquí no se use.
 * Hasta la 1.6.8 el camino «solo subir» la borraba de la nube y la fusión le
 * quitaba las marcas.
 */
const isForeign = (key: string): boolean => !KNOWN_KEYS.has(key) && !RETIRED_KEYS.has(key) && key !== VERSIONS;
const foreignKey = (uid: string) => `syncForeign_${uid}`;

/**
 * El estado con lo que este dispositivo guarda de la nube sin conocerlo. Sus
 * marcas ya están en la contabilidad (la guarda `commitState`); aquí se
 * añaden los datos.
 */
export function withForeign<T extends SyncState>(uid: string, state: T): T {
  const stored = readJson<LocalSnapshot | null>(foreignKey(uid), null);
  if (!stored || typeof stored !== 'object') return state;
  const data: LocalSnapshot = { ...state.data };
  for (const [key, value] of Object.entries(stored)) if (isForeign(key) && !(key in data)) data[key] = value;
  return { ...state, data };
}

/** Las lápidas se conservan dos meses: tiempo de sobra para que un
 *  dispositivo apagado se entere del borrado sin engordar el respaldo. */
const TOMBSTONE_TTL_MS = 60 * 24 * 60 * 60 * 1000;
/** Con un solo equipo no hay fusión que las retire: medio año, por si vuelve uno con una versión anterior, que las necesita. */
const ALONE_TTL_MS = 3 * TOMBSTONE_TTL_MS;

type Iso = string;

export interface SyncMeta {
  /** clave de colección → id de registro → marca */
  collections: Record<string, Record<string, { u?: Iso; d?: Iso }>>;
  /** clave suelta → marca de última modificación */
  scalars: Record<string, Iso>;
}

/** Lo cambiado aquí, en una lista o en un valor suelto: la huella de cómo quedó (null: ya no está) y su marca. */
interface Changed {
  key: string;
  id?: string;
  print: string | null;
  at: Iso;
}

export interface SyncState {
  data: LocalSnapshot;
  meta: SyncMeta;
  /** versión del formato; 2 = con fusión por registro */
  v: 2;
}

/** Lo de este equipo (`buildLocalState`). */
export interface LocalState extends SyncState {
  changed: Changed[];
  /** De cada cosa cambiada (`pathOf`): la versión de ahora y la de la última sincronización. */
  mine: Map<string, { now: Version; synced: Version }>;
  /** Nunca se había sincronizado: no hay con qué comparar. */
  first: boolean;
}

const isCollection = (key: string): boolean =>
  (COLLECTION_KEYS as readonly string[]).includes(key);

const emptyMeta = (): SyncMeta => ({ collections: {}, scalars: {} });
type Mark = { u?: Iso; d?: Iso };
const stampOf = (mark: Mark | undefined): Iso | undefined => mark?.d ?? mark?.u;

const asArray = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? (value as Record<string, unknown>[]) : [];

const recordId = (record: Record<string, unknown>): string | null => {
  // Un horario mensual no tiene `id`: lo identifica su mes ("yyyy-MM").
  const id = record?.id ?? record?.month;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : null;
};

const stable = (value: unknown): string => JSON.stringify(value ?? null);

/** JSON con las claves de cada objeto en orden: dos estados iguales dan el mismo texto. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** ¿Dicen lo mismo? Sin mirar el orden de los campos: la nube los devuelve en el suyo. */
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return (a ?? null) === (b ?? null);
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => equal(item, b[i]));
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  for (const key in x) if (!equal(x[key], y[key])) return false;
  for (const key in y) if (y[key] !== undefined && x[key] === undefined) return false;
  return true;
}

const { imul } = Math; // aparte: en las pruebas (node:vm), buscar un global a cada letra tarda cien veces más
/**
 * Huella de 53 bits (cyrb53) de un texto. Se usa para saber si un registro
 * cambió desde la última sincronización SIN guardar una copia entera de él:
 * la foto de referencia pesaba lo mismo que todos los datos del usuario y
 * duplicaba el espacio ocupado en localStorage.
 */
export function fingerprint(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = imul(h1 ^ ch, 2654435761);
    h2 = imul(h2 ^ ch, 1597334677);
  }
  h1 = imul(h1 ^ (h1 >>> 16), 2246822507) ^ imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = imul(h2 ^ (h2 >>> 16), 2246822507) ^ imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const printOf = (value: unknown): string => fingerprint(stable(value));

const newer = (a: Iso | undefined, b: Iso | undefined): boolean => {
  if (!a) return false;
  if (!b) return true;
  return a > b; // ISO 8601 en UTC: el orden lexicográfico ES el cronológico
};

/** La más reciente de las dos; `now`, si no hay ninguna. */
const latest = (a: Iso | undefined, b: Iso | undefined, now: Iso): Iso => (newer(a, b) ? a! : b ?? now);
const isKnown = <T,>(base: T): base is NonNullable<T> => base !== undefined && base !== null;

/** Un milisegundo después de `iso`. */
const justAfter = (iso: Iso): Iso => new Date(Date.parse(iso) + 1).toISOString();

/**
 * La marca de un cambio de este dispositivo: el instante de la edición, pero
 * nunca anterior a la marca que el registro ya tenía. Quien edita algo que
 * llegó de otro dispositivo lo editó DESPUÉS de verlo, aunque el reloj de este
 * equipo vaya atrasado: sin esto, una tablet con el reloj dos minutos atrás
 * perdía cada edición hecha sobre lo último de la laptop.
 */
const causalStamp = (at: Iso, previous: Iso | undefined): Iso => (previous && previous >= at ? justAfter(previous) : at);

// ---------------------------------------------------------------------------
// Contabilidad local
// ---------------------------------------------------------------------------

const metaKey = (uid: string) => `syncMeta_${uid}`;
const baseKey = (uid: string) => `lastSyncedSnapshot_${uid}`;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** La contabilidad de este equipo. */
function readMeta(uid: string): SyncMeta {
  const meta = readJson<Partial<SyncMeta> | null>(metaKey(uid), null);
  return { collections: meta?.collections ?? {}, scalars: meta?.scalars ?? {} };
}

/** ¿Este registro tiene lápida (se borró en algún dispositivo)? Para no resucitar lo que se creó con id fijo. */
export function hasTombstone(uid: string, key: string, id: string): boolean {
  const mark = readMeta(uid).collections[key]?.[id];
  return !!mark?.d && (!mark.u || mark.d >= mark.u);
}

/** Hay cambios de otro equipo que llegaron por el canal y que la nube puede no tener aún. */
export const aheadKey = (uid: string) => `syncAhead_${uid}`;

/** Los registros de una colección con lápida vigente: se borraron aquí o en otro dispositivo. */
export function deletedIds(uid: string, key: string): string[] {
  const marks = readMeta(uid).collections[key] ?? {};
  return Object.entries(marks)
    .filter(([, mark]) => !!mark?.d && (!mark.u || mark.d >= mark.u))
    .map(([id]) => id);
}

/**
 * Foto de referencia de la última sincronización, en formato compacto: por
 * cada registro solo su huella. Basta para las dos preguntas que se le hacen
 * (¿existía este id?, ¿cambió?) y ocupa una fracción de la copia completa que
 * se guardaba antes.
 */
export interface SyncBase {
  v: 3;
  collections: Record<string, Record<string, string>>;
  scalars: Record<string, string>;
}

export function compactBase(data: LocalSnapshot): SyncBase {
  const base: SyncBase = { v: 3, collections: {}, scalars: {} };
  for (const key of Object.keys(data)) {
    if (RETIRED_KEYS.has(key)) continue;
    if (isCollection(key)) {
      if (!Array.isArray(data[key])) continue;
      const prints: Record<string, string> = {};
      for (const record of asArray(data[key])) {
        const id = recordId(record);
        if (id) prints[id] = printOf(record);
      }
      base.collections[key] = prints;
    } else {
      base.scalars[key] = printOf(data[key]);
    }
  }
  return base;
}

/** Lee la foto de referencia; convierte al vuelo la del formato antiguo. */
const readBase = (uid: string): SyncBase | null => asBase(readJson<unknown>(baseKey(uid), null));

function asBase(raw: unknown): SyncBase | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<SyncBase>;
  if (candidate.v === 3 && candidate.collections && candidate.scalars) return candidate as SyncBase;
  // Formato anterior: la copia completa de los datos.
  return compactBase(raw as LocalSnapshot);
}

// ---------------------------------------------------------------------------
// Cuándo se hizo cada cambio (1.6.8)
//
// Hasta la 1.6.7 un cambio recibía como marca el instante de la sincronización
// que lo subía, no el de la edición: ganaba quien sincronizaba último aunque
// hubiera editado antes. Ahora la sincronización en vivo anota cuándo vio cada
// cambio (con la huella del registro en ese momento) y esa es su marca si,
// al sincronizar, el registro sigue igual. Es la misma marca que viaja con el
// cambio por el canal, así que los dos dispositivos quedan con la misma.
// ---------------------------------------------------------------------------

/** [instante, huella; null si se borró]. */
type Edit = [at: Iso, print: string | null];
/** Una ficha entera en un momento: en qué lista está (null: en ninguna), qué dice y su marca. */
type Seen = [list: string | null, record: unknown, at?: Iso];
/** De dónde sale lo de ahora: con ello, dos cambios a la vez se juntan (record-merge.ts) en vez de elegir uno. */
interface Trail {
  /** Cómo estaba en la última sincronización. Solo si se sabe con certeza. */
  synced?: Seen;
  /** Las de después que otro equipo pudo ver, de la más vieja a la más nueva. */
  shown?: Seen[];
  /** La de ahora también. */
  out?: 1;
}
interface LocalEdits {
  /** clave de colección → id → qué se le hizo */
  c: Record<string, Record<string, Edit>>;
  /** clave suelta → qué se le hizo */
  s: Record<string, Edit>;
  /** `pathOf` → de dónde sale */
  o: Record<string, Trail>;
}
/** Con esto sobra: entre dos sincronizaciones se anuncian unas pocas. */
const MOST_SHOWN = 12;

const editsKey = (uid: string) => `syncEdits_${uid}`;

function readEdits(uid: string): LocalEdits {
  const edits = readJson<Partial<LocalEdits> | null>(editsKey(uid), null);
  return { c: edits?.c ?? {}, s: edits?.s ?? {}, o: edits?.o ?? {} };
}

function saveEdits(uid: string, edits: LocalEdits): void {
  try {
    const any = [...Object.values(edits.c), edits.s].some((list) => Object.keys(list).length > 0);
    if (any) localStorage.setItem(editsKey(uid), JSON.stringify(edits));
    else localStorage.removeItem(editsKey(uid));
  } catch {
    /* sin espacio: la marca será la de la sincronización, y no se sabrá de dónde salió */
  }
}

/** Lo mínimo de un cambio para anotarlo (sync-delta.ts lo cumple). */
interface EditedChange {
  key: string;
  id?: string;
  record?: unknown;
  value?: unknown;
  deleted?: boolean;
  /** Cómo estaba antes de este cambio; `null`, que no estaba; sin él, no se sabe. No viaja. */
  was?: unknown;
  at: Iso;
  /** De qué versión sale (sync-versions.ts). */
  v?: string;
}

/** Los cambios, juntos los que son de lo mismo: culminar una tarea toca dos listas, y es un solo cambio de una sola ficha. */
export function byThing<T extends { key: string; id?: string }>(changes: T[]): Map<string, T[]> {
  const things = new Map<string, T[]>();
  for (const change of changes) {
    const path = pathOf(change.key, change.id);
    const group = things.get(path);
    if (group) group.push(change);
    else things.set(path, [change]);
  }
  return things;
}

const newestOf = (stamps: (Iso | undefined)[]): Iso | undefined => stamps.reduce((a, b) => (newer(b, a) ? b : a), undefined);
/** La marca de una ficha, en la lista que esté, según una contabilidad. */
const markedAt = (meta: SyncMeta, key: string, id?: string): Iso | undefined =>
  id === undefined ? meta.scalars[key] : newestOf(listsOf(key).map((list) => stampOf(meta.collections[list]?.[id])));
const ms = (iso: Iso | undefined): number => Date.parse(iso ?? '') || 0;
/** Lo que este equipo le hizo a algo, sobre lo que había. */
const changedHere = (synced: Version, at: Iso): Version => ({ at: ms(at), by: { ...synced.by, [shortId()]: ms(at) }, sure: true });
/** Lo que se sigue con todo detalle; en lo demás (una foto, un color) basta la hora. */
const isTraced = (key: string, id?: string): boolean => id === undefined || JOINED.has(key);

/**
 * Anota los cambios de este dispositivo y les pone su marca definitiva
 * (`at`, nunca anterior a la que el registro ya tenía). Devuelve los mismos
 * cambios, listos para viajar. `out`: otro equipo puede verlos desde ya.
 */
export function noteLocalEdits<T extends EditedChange>(uid: string, changes: T[], out = false): T[] {
  if (changes.length === 0) return changes;
  const meta = readMeta(uid);
  const edits = readEdits(uid);
  const base = readBase(uid);
  for (const [path, group] of byThing(changes)) {
    const { key, id } = group[0];
    const lists = listsOf(key);
    const own = (list: string) => id ?? list;
    const listed = (list: string): Record<string, Edit> => (id === undefined ? edits.s : (edits.c[list] ??= {}));
    const syncedPrint = (list: string) => (id === undefined ? base?.scalars[list] : base?.collections[list]?.[id]) ?? null;
    /** La huella de lo último anotado en esa lista o, si ahí no se tocó, la de la última sincronización. */
    const lastPrint = (list: string) => (listed(list)[own(list)] ?? [, syncedPrint(list)])[1];
    const printed = (change: T) => (change.deleted ? null : printOf(id === undefined ? change.value : change.record));

    const known = markedAt(meta, key, id);
    const last = newestOf(lists.map((list) => listed(list)[own(list)]?.[0]));
    // Ya anotado y sin volver a cambiar (Frame se reabrió sin red): conserva su hora.
    const again = group.every((change) => listed(change.key)[own(change.key)]?.[1] === printed(change));
    const at = again ? last! : causalStamp(group[0].at, newestOf([known, last]));

    if (isTraced(key, id)) {
      const synced = versionIn(meta, path, known);
      const had = group.find((change) => isKnown(change.was));
      const before: [list: string | null, record: unknown] | undefined = had ? [had.key, had.was] : group.every((change) => change.was === null) ? [null, null] : undefined;
      // Lo que dicen que había, ¿es de verdad lo último que se anotó?
      const sure = before && lists.every((list) => lastPrint(list) === (before[0] === list ? printOf(before[1]) : null));
      const trail: Trail = (edits.o[path] ??= !last && sure ? { synced: [...before, known] } : {});
      if (!again && last && trail.out && sure) {
        trail.shown = [...(trail.shown ?? []), [...before, last] satisfies Seen].slice(-MOST_SHOWN);
      }
      if (out) trail.out = 1;
      else if (!again) delete trail.out;
      for (const change of group) change.v = encodeVersion(changedHere(synced, at));
    }
    for (const change of group) {
      change.at = at;
      listed(change.key)[own(change.key)] = [at, printed(change)];
      delete change.was;
    }
    // Quedó como en la última sincronización, y nadie vio lo de en medio: no hay cambio.
    const trail = edits.o[path];
    if (!trail?.out && !trail?.shown && lists.every((list) => lastPrint(list) === syncedPrint(list))) {
      for (const list of lists) delete listed(list)[own(list)];
      delete edits.o[path];
    }
  }
  saveEdits(uid, edits);
  return changes;
}

/** Esto va a salir hacia la nube. Aunque no conteste, pudo llegar: queda anotado con la marca con la que se manda. */
export function noteSent(uid: string, local: LocalState): void {
  if (local.first) return;
  const edits = readEdits(uid);
  for (const { key, id, print, at } of local.changed) {
    (id === undefined ? edits.s : (edits.c[key] ??= {}))[id ?? key] = [at, print];
    if (isTraced(key, id)) (edits.o[pathOf(key, id)] ??= {}).out = 1;
  }
  saveEdits(uid, edits);
}

/**
 * Compara el estado actual con la foto de la última sincronización y actualiza
 * las marcas. Devuelve el estado listo para fusionar.
 *
 * `now` se pasa como parámetro para que las pruebas y las llamadas encadenadas
 * usen exactamente el mismo instante.
 */
export function buildLocalState(uid: string, data: LocalSnapshot, now: Iso): LocalState {
  const stored = readMeta(uid);
  const meta: SyncMeta = { collections: Object.fromEntries(Object.entries(stored.collections).map(([key, marks]) => [key, { ...marks }])), scalars: { ...stored.scalars } };

  const base = readBase(uid);
  // Primera vez: no hay con qué comparar, así que todo lo presente se marca
  // como recién modificado. Es deliberado — ver la nota de migración del README.
  const first = base === null;
  const edits = first ? null : readEdits(uid);
  const changed: Changed[] = [];
  /** Marca de un cambio: cuándo se editó (si sigue como se editó) o ahora. */
  const stamp = (key: string, id: string | undefined, edit: Edit | undefined, print: string | null, previous: Iso | undefined): Iso => {
    const at = causalStamp(edit && edit[1] === print && edit[0] <= now ? edit[0] : now, previous);
    changed.push({ key, id, print, at });
    return at;
  };

  for (const key of Object.keys(data)) {
    if (RETIRED_KEYS.has(key)) continue;
    if (isCollection(key)) {
      // Una colección que no es una lista está CORRUPTA (escritura truncada,
      // JSON ilegible leído como texto). Tratarla como "lista vacía" lapidaría
      // todos sus registros en la nube y en los demás dispositivos: se la
      // considera ausente, y la fusión traerá la copia buena de la nube.
      if (!Array.isArray(data[key])) {
        delete data[key];
        continue;
      }

      const marks = (meta.collections[key] = meta.collections[key] ?? {});
      const current = asArray(data[key]);
      const previous = base?.collections[key] ?? {};
      const edited = edits?.c[key] ?? {};

      const seen = new Set<string>();
      for (const record of current) {
        const id = recordId(record);
        if (!id) continue;
        seen.add(id);
        const print = printOf(record);
        // También si volvió a quedar como estaba: lo de en medio pudo llegar a la nube.
        if (first || previous[id] !== print || edited[id]) {
          marks[id] = { u: stamp(key, id, edited[id], print, stampOf(marks[id])) };
        } else if (!marks[id]) {
          marks[id] = { u: now };
        }
      }

      // Lo que estaba y ya no está: lápida. También lo creado y borrado entre dos sincronizaciones: pudo viajar entre medias.
      for (const ids of [previous, edited]) for (const id in ids) {
        if (!seen.has(id) && (ids === previous || previous[id] === undefined)) marks[id] = { d: stamp(key, id, edited[id], null, stampOf(marks[id])) };
      }
      const spent = new Date(Date.parse(now) - ALONE_TTL_MS).toISOString();
      for (const id in marks) if (marks[id].d && marks[id].d! < spent) delete marks[id];
    } else {
      const [print, edit] = [printOf(data[key]), edits?.s[key]];
      if (first || base?.scalars[key] !== print || !meta.scalars[key] || edit) meta.scalars[key] = stamp(key, undefined, edit, print, meta.scalars[key]);
    }
  }

  const mine: LocalState['mine'] = new Map();
  const codes = { ...meta.collections[VERSIONS] };
  for (const [path, group] of byThing(changed)) {
    const { key, id } = group[0];
    if (!isTraced(key, id)) continue;
    const synced = versionIn(stored, path, markedAt(stored, key, id));
    const version = changedHere(synced, newestOf(group.map(({ at }) => at))!);
    mine.set(path, { now: version, synced });
    if (!first) codes[codeOf(path)] = { u: encodeVersion(version) }; // la primera vez es todo a la vez: con la hora basta
  }
  if (hasOthers(uid)) {
    data = { ...data, [VERSIONS]: [] };
    meta.collections[VERSIONS] = fresh(codes, now);
  }
  return { data, meta, v: 2, changed, mine, first };
}

/**
 * ¿Está aquí todo lo que la foto de referencia dice que había? Si falta una clave
 * conocida (lista ilegible, o colección que estrena esta versión), ni la sonda ni el
 * atajo valen: subir sin ella la borraría de la nube.
 */
export function nothingMissing(uid: string, data: LocalSnapshot): boolean {
  const base = readBase(uid);
  if (!base) return true;
  for (const key of Object.keys(base.collections)) if (KNOWN_KEYS.has(key) && !Array.isArray(data[key])) return false;
  for (const key of Object.keys(base.scalars)) if (KNOWN_KEYS.has(key) && !(key in data)) return false;
  return true;
}

/** Las marcas de este dispositivo (la nube las tenía así la última vez). */
export const readMarks = readMeta;
/** Lo cambiado aquí que la nube aún no tiene. */
export const pendingEdits = readEdits;

/**
 * Lo que se sabe aquí de algo que llega por el canal (sync-delta.ts): su versión, su marca, si está cambiado sin subir y la huella
 * que debe tener en cada lista (con otra, hay un cambio de aquí sin anotar).
 */
export function versionHere(uid: string) {
  const [meta, edits, base] = [readMeta(uid), readEdits(uid), readBase(uid)];
  return (key: string, id?: string) => {
    const known = markedAt(meta, key, id);
    const synced = versionIn(meta, pathOf(key, id), known);
    const edit = (list: string) => (id === undefined ? edits.s[list] : edits.c[list]?.[id]);
    const edited = newestOf(listsOf(key).map((list) => edit(list)?.[0]));
    return {
      version: edited ? changedHere(synced, edited) : synced,
      at: edited ?? known,
      pending: !!edited,
      print: (list: string): string | null => (edit(list) ?? [, (id === undefined ? base?.scalars[list] : base?.collections[list]?.[id]) ?? null])[1],
    };
  };
}

/**
 * Este equipo lleva fuera más que la vida de una lápida: lo que la nube no tiene, no
 * tiene marca y aquí no cambió desde entonces se borró mientras tanto. Lo quita de
 * `local` para que la fusión no lo resucite. Una colección que falta entera no cuenta.
 */
export function dropSilentlyDeleted(uid: string, local: SyncState, remote: SyncState, seenAt: Iso | null, now: Iso): void {
  if (!seenAt || Date.parse(now) - Date.parse(seenAt) <= TOMBSTONE_TTL_MS) return;
  const base = readBase(uid);
  if (!base) return;
  for (const [key, prints] of Object.entries(base.collections)) {
    if (!isCollection(key) || !Array.isArray(remote.data[key]) || !Array.isArray(local.data[key])) continue;
    const there = new Set(asArray(remote.data[key]).map(recordId));
    const marks = remote.meta.collections[key] ?? {};
    local.data[key] = asArray(local.data[key]).filter((record) => {
      const id = recordId(record);
      if (!id || there.has(id) || marks[id] || prints[id] !== printOf(record)) return true;
      delete local.meta.collections[key]?.[id];
      return false;
    });
  }
}

// ---------------------------------------------------------------------------
// Fusión
// ---------------------------------------------------------------------------

/** Normaliza un estado remoto: acepta el formato antiguo (snapshot pelado). */
export function normalizeRemote(raw: unknown, rowUpdatedAt: Iso | null): SyncState | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<SyncState> & LocalSnapshot;

  if (candidate.v === 2 && candidate.data && candidate.meta) {
    return {
      data: candidate.data,
      meta: {
        collections: candidate.meta.collections ?? {},
        scalars: candidate.meta.scalars ?? {},
      },
      v: 2,
    };
  }

  // Formato 1: el respaldo era el snapshot tal cual, sin marcas. Se le asigna
  // como marca la fecha de la fila, que es lo más cercano a la verdad.
  const stamp = rowUpdatedAt ?? new Date(0).toISOString();
  const meta = emptyMeta();
  const data = raw as LocalSnapshot;
  for (const key of Object.keys(data)) {
    if (isCollection(key)) {
      const marks: Record<string, { u?: Iso; d?: Iso }> = {};
      for (const record of asArray(data[key])) {
        const id = recordId(record);
        if (id) marks[id] = { u: stamp };
      }
      meta.collections[key] = marks;
    } else {
      meta.scalars[key] = stamp;
    }
  }
  return { data, meta, v: 2 };
}

/** Todo menos lo que cambia solo, o en bloque. */
const ownOf = ({ order: _place, courseName: _name, ...own }: Record<string, unknown>): string => stable(own);
/** Lo escrito y lo adjuntado: lo que no se vuelve a hacer de memoria. */
const writingOf = (r: Record<string, unknown>): string => stable([r.content, r.description, r.notes, r.text, r.attachments, r.progressNotes]);

/** Una ficha (o un valor suelto) según uno de los dos: en qué lista está, qué dice, sus marcas en cada lista y en cuáles aparece. */
interface Thing {
  list: string | null;
  record: unknown;
  at: Iso | undefined;
  marks: Record<string, Mark>;
  shown?: readonly string[];
}
/** Lo que se decide de ella. */
interface Decided extends Thing {
  version: Version;
}

/** De dónde salieron las dos: la última versión que llevan dentro lo de aquí y lo de la nube. undefined: no se sabe. */
function commonOf(theirs: Version, synced: Version, trail: Trail | undefined): Seen | undefined {
  // La cambió después quien no lo apunta (una versión anterior de Frame), y pudo no haber visto lo último de aquí.
  if (!theirs.sure) return theirs.at >= synced.at ? trail?.synced : undefined;
  const seen = trail?.shown?.filter(([, , at]) => carries(theirs, ms(at))).pop();
  return seen ?? (descends(theirs, synced) ? trail?.synced : undefined);
}

/** Cambió en los dos sitios sin haberse visto. `mine`, lo de aquí; `was`, de lo que salieron. */
function cross(key: string, lists: readonly string[], mine: Decided, theirs: Decided, was: Seen | undefined, now: Iso): Decided {
  const [win, lose] = newer(theirs.at, mine.at) ? [theirs, mine] : [mine, theirs];
  const after = justAfter(latest(mine.at, theirs.at, now));
  /** Queda en `list` (null: en ninguna), y donde estuviera, ya no. */
  const left = (list: string | null, record: unknown, at: Iso): Decided => {
    const marks: Record<string, Mark> = {};
    for (const other of lists) {
      const d = mine.list === other || theirs.list === other ? at : newestOf([mine.marks[other]?.d, theirs.marks[other]?.d]);
      if (other === list) marks[other] = { u: at };
      else if (d) marks[other] = { d };
    }
    return { list, record, at, marks, version: together(mine.version, theirs.version, ms(at)) };
  };
  if (win.list === null && lose.list === null) return left(null, undefined, win.at ?? now);

  if (win.list === null || lose.list === null) {
    // Eliminada en un sitio mientras en el otro se escribía, sin saberlo: se queda lo escrito. Si allí solo se movió, o se
    // cambió algo antes de que aquí se eliminara, manda lo eliminado.
    const alive = win.list === null ? lose : win;
    const [is, had] = [alive.record as Record<string, unknown>, was?.[1] as Record<string, unknown> | null | undefined];
    const wrote = isKnown(had) ? writingOf(is) !== writingOf(had) : alive === mine;
    const stays = wrote || (alive === win && (!isKnown(had) || ownOf(is) !== ownOf(had)));
    return stays ? left(alive.list, alive.record, after) : left(null, undefined, alive === win ? after : win.at!);
  }

  // Movida en un solo sitio, donde la puso; en los dos, donde la puso el último. Cerrarla y volver a abrirla también es moverla.
  // Si no se sabe de dónde salió, cerrada antes que abierta.
  const from = was?.[0];
  const moved = (side: Thing) => side.list !== from || Object.values(side.marks).some(({ d }) => newer(d, was?.[2]));
  const last = isKnown(from) ? moved(win) || !moved(lose) : win.list !== lists[0];
  const { list } = last ? win : lose;
  let record = join(was?.[1], win.record, lose.record, key);
  if (lists.length > 1) {
    const placed = (win.list === list ? win : lose).record as Record<string, unknown>;
    record = { ...(record as object) };
    for (const field of CLOSING) {
      if (field in placed) (record as Record<string, unknown>)[field] = placed[field];
      else delete (record as Record<string, unknown>)[field];
    }
  }
  if (key === 'habits') record = joinDays(record, win, lose);
  // Si sale algo que ninguno tenía, su marca es posterior a las dos. Si es lo de la nube tal cual, no hay nada que decirle.
  if (list === win.list && canonical(record) === canonical(win.record)) return win === theirs ? theirs : left(list, win.record, win.at ?? now);
  return left(list, record, after);
}

/**
 * Las versiones anteriores miran cada lista por su cuenta, y pueden tener la ficha en dos: en la que no se queda, su lápida tiene
 * que ser posterior a cualquier marca; en la que se queda, al revés. Si no, la volverían a poner, y se escribiría sin fin.
 */
function clear(out: Decided, lists: readonly string[], here: Thing, there: Thing, now: Iso): Decided {
  const marks: Record<string, Mark> = {};
  let moved = false;
  const after = (stamp: Iso | undefined, other: Iso | undefined): Iso | undefined => {
    if (!other || newer(stamp, other)) return stamp;
    moved = true;
    return justAfter(other);
  };
  for (const list of lists) {
    const sides = [here, there].map((side) => ({ mark: side.marks[list], has: side.shown?.includes(list) }));
    if (list === out.list) marks[list] = { u: after(out.marks[list]?.u ?? out.at ?? now, newestOf(sides.map(({ mark }) => mark?.d))) };
    else {
      const d = after(out.marks[list]?.d, newestOf(sides.map(({ mark, has }) => (has ? mark?.u ?? now : undefined))));
      if (d) marks[list] = { d };
    }
  }
  if (!moved) return { ...out, marks };
  const at = newestOf(Object.values(marks).map(stampOf))!;
  return { ...out, marks, at, version: together(out.version, out.version, ms(at)) };
}

/** Los días de un hábito, uno a uno (habit-days.ts); lo demás, como quede en `record`. */
function joinDays(record: unknown, win: Thing, lose: Thing): unknown {
  const { completedOn, dayAt } = win.record as Habit;
  const { dayAt: _joined, ...rest } = record as Habit;
  return joinHabit({ ...rest, completedOn, ...(dayAt ? { dayAt } : {}) }, lose.record as Habit, win.at, lose.at);
}

const indexOf = (records: unknown): Map<string, Record<string, unknown>> => {
  const out = new Map<string, Record<string, unknown>>();
  for (const record of asArray(records)) {
    const id = recordId(record);
    if (id) out.set(id, record);
  }
  return out;
};

/**
 * Fusiona dos estados registro a registro. Gana siempre la marca más reciente,
 * y una lápida gana a una modificación anterior (borrar es una decisión tan
 * válida como editar, y si no, lo borrado reaparecería para siempre). En lo que
 * se junta (`isTraced`) decide de qué versión salió cada una; `edits`: lo de
 * aquí, con sus versiones de partida.
 */
export function mergeStates(local: LocalState, remote: SyncState, now: Iso, edits: LocalEdits | null = null): SyncState {
  const merged: LocalSnapshot = {};
  const meta = emptyMeta();
  /** Las de la nube valen para lo que nadie tocó; de lo demás, la que salga. */
  const codes: Record<string, Mark> = { ...remote.meta.collections[VERSIONS] };
  const cutoff = new Date(Date.parse(now) - TOMBSTONE_TTL_MS).toISOString();
  const keep = (path: string, version: Version) => {
    if (version.sure) codes[codeOf(path)] = { u: encodeVersion(version) };
    else delete codes[codeOf(path)];
  };

  /** Lo de aquí contra lo de la nube. */
  const decide = (key: string, path: string, lists: readonly string[], here: Thing, there: Thing): Decided => {
    const mine = local.first ? undefined : local.mine.get(path);
    const [vo, vt] = [mine?.now ?? versionIn(local.meta, path, here.at), versionIn(remote.meta, path, there.at)];
    const theirs: Decided = { ...there, version: vt };
    /** Vale lo de aquí: donde la nube la tenga y aquí no, ya no está. */
    const keepOurs = (): Decided => {
      const marks: Record<string, Mark> = {};
      for (const list of lists) {
        const [a, b] = [here.marks[list], there.marks[list]];
        if (list === here.list) marks[list] = { u: a?.u ?? now };
        else if (there.list === list && !newer(a?.d, stampOf(b))) marks[list] = { d: here.at ?? now };
        else if (a?.d || b?.d) marks[list] = { d: newestOf([a?.d, b?.d])! };
      }
      return { ...here, marks, version: vo };
    };
    const known = ({ list, marks }: Thing) => list !== null || Object.values(marks).some((mark) => mark.d);
    if (!known(there)) return keepOurs();
    if (!known(here)) return theirs;

    /** ¿Lleva lo de aquí todo lo de la nube? ¿Y al revés? Si no se sabe de dónde salió alguna, decide la hora. */
    let ahead: boolean, behind: boolean;
    const trail = edits?.o[path];
    if (mine) {
      ahead = vt.sure ? descends(vo, vt) : vt.at <= mine.synced.at || !!trail?.shown?.some(([, , at]) => ms(at) === vt.at);
      behind = vt.sure ? carries(vt, vo.at) : vt.at === vo.at;
    } else if (local.first || !vo.sure || !vt.sure) [ahead, behind] = [vo.at >= vt.at, vt.at >= vo.at];
    else [ahead, behind] = [descends(vo, vt), descends(vt, vo)];

    // Si dicen lo mismo, el texto de aquí: no hay nada que cambiar en el disco.
    const twins = here.list === there.list && equal(here.record, there.record);
    let out = twins ? { ...theirs, record: here.record } : theirs;
    if (twins && (local.first || (ahead === behind && (ahead || !mine)))) return out;
    if (ahead && behind) {
      // La misma, y no dicen lo mismo (a una le falta la mitad de un cambio): en todos los equipos la misma de las dos.
      const text = ({ list, record }: Thing) => canonical([list, record]);
      if (newer(here.at, there.at) || (here.at === there.at && text(here) > text(there))) out = keepOurs();
    } else if (ahead) out = keepOurs();
    // Dos cambios de otros que no se vieron los junta quien hizo el suyo, que sabe de dónde salió: aquí, lo de la nube.
    else if (!behind && mine) out = cross(key, lists, { ...here, version: vo }, theirs, commonOf(vt, mine.synced, trail), now);

    if (key === 'habits' && out.list !== null && here.list !== null && there.list !== null) {
      const [win, lose] = out === theirs ? [there, here] : [here, there];
      const record = ahead || behind || !mine ? joinDays(out.record, win, lose) : out.record;
      if (canonical(record) !== canonical(out.record)) {
        const at = justAfter(latest(here.at, there.at, now));
        return { list: out.list, record, at, marks: { [out.list]: { u: at } }, version: together(vo, vt, ms(at)) };
      }
    }
    return out;
  };

  const keys = new Set([...Object.keys(local.data), ...Object.keys(remote.data)]);

  for (const key of keys) {
    if (RETIRED_KEYS.has(key) || key === VERSIONS) continue;

    // De una versión más nueva: tal cual la tiene la nube (datos y marcas). Lo
    // de aquí es la copia de la última vez; solo cuenta si la nube la perdió
    // (la borró al subir un dispositivo con la 1.6.8 o anterior).
    if (isForeign(key)) {
      const source = key in remote.data ? remote : local;
      merged[key] = source.data[key];
      if (source.meta.collections[key]) meta.collections[key] = source.meta.collections[key];
      if (source.meta.scalars[key]) meta.scalars[key] = source.meta.scalars[key];
      continue;
    }

    if (!isCollection(key)) {
      const side = ({ data, meta }: SyncState): Thing => ({ list: key in data ? key : null, record: data[key], at: meta.scalars[key], marks: {} });
      const out = decide(key, key, [key], side(local), side(remote));
      merged[key] = out.record;
      meta.scalars[key] = out.at ?? now;
      keep(key, out.version);
      continue;
    }

    if (JOINED.has(key)) {
      const lists = listsOf(key);
      if (key !== lists.find((list) => keys.has(list))) continue; // con la primera de su familia van todas
      const [here, there] = [local, remote].map(({ data, meta }) => {
        const records = new Map(lists.map((list) => [list, indexOf(data[list])]));
        const thing = (id: string): Thing => {
          const marks: Record<string, Mark> = {};
          const shown: string[] = [];
          let at: Iso | undefined;
          // En dos a la vez (a medio pasar): donde se puso lo último; a la vez, cerrada.
          let list: string | null = null;
          for (const one of lists) {
            const mark = meta.collections[one]?.[id];
            if (mark) {
              marks[one] = mark;
              if (newer(stampOf(mark), at)) at = stampOf(mark);
            }
            if (!records.get(one)!.has(id)) continue;
            shown.push(one);
            if (list === null || !newer(marks[list]?.u, mark?.u)) list = one;
          }
          return { list, record: list === null ? undefined : records.get(list)!.get(id), at, marks, shown };
        };
        return { records, thing, ids: lists.flatMap((list) => [...records.get(list)!.keys(), ...Object.keys(meta.collections[list] ?? {})]) };
      });
      const done = new Map<string, Pick<Decided, 'list' | 'record' | 'marks'>>();
      for (const id of new Set([...here.ids, ...there.ids])) {
        const path = pathOf(key, id);
        const [ours, theirs] = [here.thing(id), there.thing(id)];
        // Lo de casi todas: nadie la tocó.
        const still = !local.mine.has(path) && ours.shown!.length === 1 && theirs.shown!.length === 1 && ours.list === theirs.list
          && lists.every((list) => ours.marks[list]?.u === theirs.marks[list]?.u && ours.marks[list]?.d === theirs.marks[list]?.d) && equal(ours.record, theirs.record);
        if (still) {
          done.set(id, ours);
          continue;
        }
        const out = clear(decide(key, path, lists, ours, theirs), lists, ours, theirs, now);
        done.set(id, out);
        keep(path, out.version);
      }
      for (const list of lists) {
        // El orden lo marca el local (es el que el usuario está viendo); lo que
        // solo existe en remoto se añade al final.
        const order = new Set([...here.records.get(list)!.keys(), ...there.records.get(list)!.keys(), ...done.keys()]);
        const records = [...order].filter((id) => done.get(id)!.list === list).map((id) => done.get(id)!.record);
        if (records.length === 0 && !keys.has(list)) continue;
        merged[list] = records;
        const marks: Record<string, Mark> = {};
        // Las lápidas viven sus dos meses completos, exista o no el registro: un dispositivo
        // apagado unos días no puede resucitar lo que se borró mientras tanto.
        for (const [id, out] of done) {
          const mark = out.marks[list];
          if (mark?.u || (mark?.d && mark.d > cutoff)) marks[id] = mark;
        }
        meta.collections[list] = marks;
      }
      continue;
    }

    const localMarks = local.meta.collections[key] ?? {};
    const remoteMarks = remote.meta.collections[key] ?? {};
    const [localById, remoteById] = [indexOf(local.data[key]), indexOf(remote.data[key])];
    const records: Record<string, unknown>[] = [];
    const marks: Record<string, Mark> = {};
    const order = new Set([...localById.keys(), ...remoteById.keys()]);
    for (const id of order) {
      const [lm, rm] = [localMarks[id], remoteMarks[id]];
      const winner = newer(stampOf(rm), stampOf(lm)) ? 'remote' : 'local';
      const mark = winner === 'remote' ? rm : lm;
      if (mark?.d) {
        // Lápida vigente: el registro no viaja, pero la marca sí (para que el
        // otro dispositivo también lo borre). Las viejas se descartan.
        if (mark.d > cutoff) marks[id] = { d: mark.d };
        continue;
      }
      // Si el lado que gana no tiene el registro (y no hay lápida que lo
      // explique), se toma el del otro: sin una lápida explícita NUNCA se
      // pierde un dato. Pasa, por ejemplo, cuando la colección local estaba
      // corrupta y se descartó: quedan sus marcas pero no sus registros.
      const [mine, theirs] = [localById.get(id), remoteById.get(id)];
      records.push(((winner === 'remote' ? theirs : mine) ?? theirs ?? mine)!);
      marks[id] = { u: mark?.u ?? now };
    }
    // Lápidas sin registro: como arriba.
    for (const id of new Set([...Object.keys(localMarks), ...Object.keys(remoteMarks)])) {
      const d = order.has(id) ? undefined : newestOf([localMarks[id]?.d, remoteMarks[id]?.d]);
      if (d && d > cutoff) marks[id] = { d };
    }
    merged[key] = records;
    meta.collections[key] = marks;
  }

  if (keys.has(VERSIONS)) {
    merged[VERSIONS] = [];
    meta.collections[VERSIONS] = fresh(codes, now);
  }
  return { data: merged, meta, v: 2 };
}

/**
 * Huella de un estado que no depende del orden de las claves ni del de las
 * filas de cada colección (se ordenan por id). Sirve para saber si lo
 * fusionado ya es lo que hay en la nube: si lo es, no se escribe. Sin esto, dos
 * dispositivos se reenviaban sin fin el mismo estado (cada escritura avisaba
 * al otro, que volvía a escribir).
 */
export function statePrint(state: SyncState): string {
  const data: LocalSnapshot = {};
  const skips = (key: string) => RETIRED_KEYS.has(key) || key === VERSIONS;
  for (const [key, value] of Object.entries(state.data)) {
    if (skips(key)) continue;
    data[key] =
      isCollection(key) && Array.isArray(value)
        ? [...asArray(value)].sort((a, b) => String(recordId(a)).localeCompare(String(recordId(b))))
        : value;
  }
  const collections: SyncMeta['collections'] = {};
  for (const [key, marks] of Object.entries(state.meta.collections ?? {})) {
    if (!skips(key) && !MARKS_LOST_BY_OLD.has(key)) collections[key] = marks;
  }
  // Una marca suelta de una colección solo la pone la 1.6.7 (ver MARKS_LOST_BY_OLD).
  const scalars: SyncMeta['scalars'] = {};
  for (const [key, at] of Object.entries(state.meta.scalars ?? {})) {
    if (!skips(key) && !isCollection(key)) scalars[key] = at;
  }
  return fingerprint(canonical({ data, meta: { collections, scalars } }));
}

/** Huella del estado de ESTE dispositivo (sus datos en forma de nube y su contabilidad). */
export function localStatePrint(uid: string, data: LocalSnapshot): string {
  return statePrint(withForeign(uid, { data, meta: readMeta(uid), v: 2 }));
}

/** Un cambio de este dispositivo que aún no está en la nube (para el verificador). */
export interface PendingChange {
  key: string;
  /** Registro cambiado o nuevo; ausente si se borró o si es un valor suelto. */
  record?: Record<string, unknown>;
  id?: string;
  deleted?: boolean;
}

/**
 * Lo que cambió aquí desde la última sincronización, sin tocar la contabilidad
 * (mismo criterio que buildLocalState). Sin foto de referencia no se sabe
 * nada: devuelve una lista vacía.
 */
export function pendingChanges(uid: string, data: LocalSnapshot): PendingChange[] {
  const base = readBase(uid);
  if (!base) return [];
  const out: PendingChange[] = [];
  for (const key of Object.keys(data)) {
    if (RETIRED_KEYS.has(key)) continue;
    if (isCollection(key)) {
      if (!Array.isArray(data[key])) continue;
      const previous = base.collections[key] ?? {};
      const seen = new Set<string>();
      for (const record of asArray(data[key])) {
        const id = recordId(record);
        if (!id) continue;
        seen.add(id);
        if (previous[id] !== printOf(record)) out.push({ key, id, record });
      }
      for (const id of Object.keys(previous)) if (!seen.has(id)) out.push({ key, id, deleted: true });
    } else if (base.scalars[key] !== printOf(data[key])) {
      out.push({ key });
    }
  }
  return out;
}

/** Huellas de la última sincronización (para calcular qué cambió desde entonces). */
export function syncedPrints(uid: string): SyncBase | null {
  return readBase(uid);
}

/** Las mismas, de una foto de referencia que se guardó en otro sitio (old-version.ts). */
export function syncedPrintsIn(text: string | null): SyncBase | null {
  try {
    return asBase(JSON.parse(text ?? 'null'));
  } catch {
    return null;
  }
}

/** Huella de un registro o valor, la misma que usa la foto de referencia. */
export const recordPrint = printOf;
export { recordId, isCollection };

/**
 * Anota en la contabilidad lo que llegó por el canal en vivo (sync-delta.ts):
 * su marca y su huella, como si hubiera llegado en una sincronización. Así el
 * ciclo siguiente no lo toma por un cambio de este dispositivo.
 */
export function noteRemoteChanges(
  uid: string,
  changes: EditedChange[]
): void {
  if (changes.length === 0) return;
  const meta = readMeta(uid);
  const base = readBase(uid) ?? { v: 3 as const, collections: {}, scalars: {} };
  const edits = readEdits(uid);
  let settled = false;
  for (const change of changes) {
    // Lo que se le había hecho aquí ya está dentro de lo que llega.
    const path = pathOf(change.key, change.id);
    const lists = change.id !== undefined ? listsOf(change.key).map((list) => edits.c[list]) : [edits.s];
    for (const list of lists) if (list?.[change.id ?? change.key]) settled = delete list[change.id ?? change.key];
    delete edits.o[path];
    if (change.v) (meta.collections[VERSIONS] ??= {})[codeOf(path)] = { u: change.v };
    if (change.id !== undefined) {
      const marks = (meta.collections[change.key] = meta.collections[change.key] ?? {});
      const prints = (base.collections[change.key] = base.collections[change.key] ?? {});
      if (change.deleted) {
        marks[change.id] = { d: change.at };
        delete prints[change.id];
      } else {
        marks[change.id] = { u: change.at };
        prints[change.id] = printOf(change.record);
      }
    } else {
      meta.scalars[change.key] = change.at;
      base.scalars[change.key] = printOf(change.value);
    }
  }
  try {
    localStorage.setItem(metaKey(uid), JSON.stringify(meta));
    localStorage.setItem(baseKey(uid), JSON.stringify(base));
    localStorage.setItem(aheadKey(uid), '1');
    if (settled) saveEdits(uid, edits);
  } catch {
    /* sin espacio: el ciclo completo siguiente lo reconcilia igual */
  }
}

/** Lo anotado que `state` no lleva (se cambió mientras hablábamos con la nube), partiendo ya de lo que `state` dice. */
function editsAfter(uid: string, state: SyncState): LocalEdits {
  const edits = readEdits(uid);
  const left: LocalEdits = { c: {}, s: {}, o: {} };
  const records = new Map<string, Map<string, Record<string, unknown>>>();
  const inState = (list: string, id?: string): unknown => {
    if (id === undefined) return state.data[list];
    if (!records.has(list)) records.set(list, indexOf(state.data[list]));
    return records.get(list)!.get(id);
  };
  const keep = (key: string, id: string | undefined, edit: Edit) => {
    const there = inState(key, id);
    if (edit[1] === (there === undefined ? null : printOf(there))) return;
    if (id === undefined) left.s[key] = edit;
    else (left.c[key] ??= {})[id] = edit;
    const path = pathOf(key, id);
    if (left.o[path] || !isTraced(key, id)) return;
    const list = listsOf(key).find((one) => inState(one, id) !== undefined) ?? null;
    const at = markedAt(state.meta, key, id);
    const { shown, out } = edits.o[path] ?? {};
    const since = shown?.filter(([, , when]) => newer(when, at));
    left.o[path] = { synced: [list, list === null ? null : inState(list, id), at], ...(since?.length ? { shown: since } : {}), ...(out ? { out } : {}) };
  };
  for (const [key, list] of Object.entries(edits.c)) for (const [id, edit] of Object.entries(list)) keep(key, id, edit);
  for (const [key, edit] of Object.entries(edits.s)) keep(key, undefined, edit);
  return left;
}

/** Guarda el resultado como nueva foto de referencia y contabilidad. `whole`: es también lo que hay aquí ahora mismo. */
export function commitState(uid: string, state: SyncState, whole = false): void {
  // La contabilidad primero: es lo pequeño y lo que guarda las lápidas.
  try {
    localStorage.setItem(metaKey(uid), JSON.stringify(state.meta));
    // Lo anotado ya tiene su marca en la contabilidad.
    saveEdits(uid, whole ? { c: {}, s: {}, o: {} } : editsAfter(uid, state));
  } catch {
    /* sin espacio: se reintentará en el próximo ciclo */
  }
  // Lo que esta versión no conoce se guarda aparte para no quitárselo a la
  // nube al subir sin bajar (withForeign).
  try {
    const foreign = Object.fromEntries(Object.entries(state.data).filter(([key]) => isForeign(key)));
    if (Object.keys(foreign).length > 0) localStorage.setItem(foreignKey(uid), JSON.stringify(foreign));
    else localStorage.removeItem(foreignKey(uid));
  } catch {
    /* sin espacio: la nube lo conserva igual; solo se perdería al subir sin bajar */
  }
  try {
    localStorage.setItem(baseKey(uid), JSON.stringify(compactBase(state.data)));
  } catch {
    // Si ni la foto compacta cabe se conserva la anterior: comparar contra una
    // foto vieja solo re-marca cambios; quedarse SIN foto haría que cada ciclo
    // fuese "la primera vez" y que nada de lo borrado llegara a lapidarse.
  }
}

