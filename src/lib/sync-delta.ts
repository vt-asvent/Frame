import { cloudNow } from '@/lib/cloud-clock';
import { joinHabit } from '@/lib/habit-days';
import { SCOPED_KEYS, applyLocalData, readCloudForm, toCloudForm } from '@/lib/storage-snapshot';
import { byThing, isCollection, listsOf, noteRemoteChanges, recordId, recordPrint, syncedPrints, versionHere } from '@/lib/sync-merge';
import { descends, deviceId, versionOf } from '@/lib/sync-versions';
import type { Habit } from '@/types';

// ============================================================
// Cambios que viajan al instante por el canal en vivo (1.6.8).
//
// Hasta la 1.6.7 el canal de la cuenta (Supabase Realtime) solo llevaba un
// «hay cambios»: cada dispositivo bajaba entonces el respaldo entero. Ahora,
// además, cada cambio viaja tal cual (las tareas, sesiones o eventos que se
// tocaron) y el otro dispositivo lo aplica en menos de un segundo. La
// sincronización completa sigue detrás, como siempre: es la que confirma y
// la que resuelve los choques.
//
// SEGURIDAD. El canal no es privado (cualquiera que conozca el id de la
// cuenta podría escucharlo), así que el contenido va CIFRADO (AES-GCM, 256
// bits) con una clave de la cuenta que solo conocen sus dispositivos: viaja
// dentro del respaldo, que solo puede leer la propia cuenta (RLS). El id de la
// cuenta va como dato asociado: un mensaje de otra cuenta no se descifra. Lo
// que no se descifra se ignora (y se hace una sincronización completa).
//
// PRUDENCIA. Un cambio que llega solo se aplica si salió de lo que hay aquí
// (sync-versions.ts): si quien lo hizo no había visto lo de este dispositivo,
// ponerlo encima lo borraría. Ese cruce lo resuelve la fusión completa.
// ============================================================

export interface DeltaChange {
  key: string;
  /** Registro de una colección (ausente en los valores sueltos). */
  id?: string;
  record?: unknown;
  /** Valor suelto (metas, ajustes…). */
  value?: unknown;
  deleted?: boolean;
  /** Marca del cambio (ISO). */
  at: string;
  /** De qué versión sale (desde la 2.0.5). */
  v?: string;
  /** Cómo estaba; `null`, que no estaba. Se queda aquí (noteLocalEdits). */
  was?: unknown;
}

/** Lo que este dispositivo ya anunció: huella de cada registro y valor suelto, y el texto de cada clave en ese momento (sin ella, no se sabe). */
export interface Announced {
  collections: Map<string, Map<string, string>>;
  scalars: Map<string, string>;
  texts: Map<string, string | null | undefined>;
}

export interface SealedDelta {
  v: 1;
  /** Dispositivo que lo manda (no se aplica el propio). */
  from: string;
  iv: string;
  c: string;
}

/** Por encima de esto no se manda por el canal (límite del plan: 256 KB). */
const MAX_PAYLOAD_CHARS = 180_000;
/** Un mensaje más viejo que esto se ignora (repetición de uno capturado). */
const MAX_AGE_MS = 5 * 60_000;

/** Vectores ya recibidos (los legítimos nunca se repiten): fuera las repeticiones. */
const seenIvs = new Map<string, number>();

const scoped = new Set<string>(SCOPED_KEYS);

// ------------------------------------------------------------
// Clave de la cuenta
// ------------------------------------------------------------

const keyStorage = (uid: string) => `syncKey_${uid}`;

function readKeyText(uid: string): string | null {
  try {
    const raw = localStorage.getItem(keyStorage(uid));
    const text = raw ? (JSON.parse(raw) as unknown) : null;
    return typeof text === 'string' && text.length >= 40 ? text : null;
  } catch {
    return null;
  }
}

const toBase64 = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const fromBase64 = (text: string) => Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0));

/**
 * La primera sincronización de la cuenta crea la clave; viaja con el respaldo
 * y los demás dispositivos la reciben en su siguiente sincronización.
 */
export function ensureSyncKey(uid: string): void {
  if (readKeyText(uid)) return;
  try {
    localStorage.setItem(keyStorage(uid), JSON.stringify(toBase64(crypto.getRandomValues(new Uint8Array(32)))));
  } catch {
    /* sin espacio: sin cambios al instante; la sincronización completa sigue */
  }
}

let keyCache: { text: string; key: CryptoKey } | null = null;

async function cryptoKey(uid: string): Promise<CryptoKey | null> {
  const text = readKeyText(uid);
  if (!text || typeof crypto === 'undefined' || !crypto.subtle) return null;
  if (keyCache?.text === text) return keyCache.key;
  try {
    const key = await crypto.subtle.importKey('raw', fromBase64(text), 'AES-GCM', false, ['encrypt', 'decrypt']);
    keyCache = { text, key };
    return key;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------
// Qué cambió desde lo último anunciado
// ------------------------------------------------------------

/** Lo anunciado parte de la última sincronización (lo que la nube ya tiene). */
export function announcedFromSync(uid: string): Announced | null {
  const base = syncedPrints(uid);
  if (!base) return null;
  return {
    collections: new Map(Object.entries(base.collections).map(([key, prints]) => [key, new Map(Object.entries(prints))])),
    scalars: new Map(Object.entries(base.scalars)),
    texts: new Map(SCOPED_KEYS.map((key) => [key, localStorage.getItem(`${key}_${uid}`)])),
  };
}

/** Cómo estaba algo antes de cambiar, en forma de nube (null: no estaba; undefined: no se sabe). Solo se interpreta si hace falta. */
function before(uid: string, key: string, text: string | null | undefined): (id?: string) => unknown {
  let read: unknown;
  let ready = false;
  return (id) => {
    if (typeof text !== 'string') return text;
    if (!ready) {
      ready = true;
      try {
        read = toCloudForm(uid, key, JSON.parse(text));
      } catch {
        read = undefined;
      }
      if (Array.isArray(read) && isCollection(key)) read = new Map((read as Record<string, unknown>[]).map((record) => [recordId(record), record]));
    }
    return id === undefined ? read : read instanceof Map ? read.get(id) ?? null : undefined;
  };
}

/** Los cambios de `keys` respecto a lo anunciado; lo anunciado se pone al día. */
export function computeDelta(uid: string, keys: Iterable<string>, announced: Announced, at: string): DeltaChange[] {
  const changes: DeltaChange[] = [];
  for (const key of keys) {
    if (!scoped.has(key)) continue;
    const value = readCloudForm(uid, key);
    const was = before(uid, key, announced.texts.get(key));
    announced.texts.set(key, localStorage.getItem(`${key}_${uid}`));
    if (isCollection(key)) {
      if (!Array.isArray(value)) continue; // ausente o ilegible: lo resuelve la sincronización completa
      const known = announced.collections.get(key) ?? new Map<string, string>();
      announced.collections.set(key, known);
      const seen = new Set<string>();
      for (const record of value as Record<string, unknown>[]) {
        const id = recordId(record);
        if (!id) continue;
        seen.add(id);
        const print = recordPrint(record);
        if (known.get(id) === print) continue;
        known.set(id, print);
        changes.push({ key, id, record, at, was: was(id) });
      }
      for (const id of [...known.keys()]) {
        if (seen.has(id)) continue;
        known.delete(id);
        changes.push({ key, id, deleted: true, at, was: was(id) });
      }
    } else if (value !== undefined) {
      const print = recordPrint(value);
      if (announced.scalars.get(key) === print) continue;
      announced.scalars.set(key, print);
      changes.push({ key, value, at, was: was() });
    }
  }
  return changes;
}

/** Lo que llega aplicado también cuenta como anunciado: no se reenvía de vuelta. */
export function rememberAnnounced(uid: string, announced: Announced, changes: DeltaChange[]): void {
  for (const change of changes) {
    announced.texts.set(change.key, localStorage.getItem(`${change.key}_${uid}`));
    if (change.id === undefined) {
      announced.scalars.set(change.key, recordPrint(change.value));
      continue;
    }
    const known = announced.collections.get(change.key) ?? new Map<string, string>();
    announced.collections.set(change.key, known);
    if (change.deleted) known.delete(change.id);
    else known.set(change.id, recordPrint(change.record));
  }
}

// ------------------------------------------------------------
// Cifrado
// ------------------------------------------------------------

const encoder = new TextEncoder();

export async function sealDelta(uid: string, changes: DeltaChange[]): Promise<SealedDelta | null> {
  if (changes.length === 0) return null;
  const key = await cryptoKey(uid);
  if (!key) return null;
  const plain = JSON.stringify({ u: uid, sent: cloudNow(), changes });
  if (plain.length > MAX_PAYLOAD_CHARS) return null; // muy grande: va por la sincronización completa
  try {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(uid) }, key, encoder.encode(plain));
    return { v: 1, from: deviceId(), iv: toBase64(iv), c: toBase64(new Uint8Array(cipher)) };
  } catch {
    return null;
  }
}

const isChange = (value: unknown): value is DeltaChange => {
  const change = value as DeltaChange;
  return (
    !!change &&
    typeof change.key === 'string' &&
    typeof change.at === 'string' &&
    (change.id === undefined || typeof change.id === 'string') &&
    (change.v === undefined || typeof change.v === 'string')
  );
};

/** Descifra un mensaje del canal. null: no es de esta cuenta, está alterado o es viejo. */
export async function openDelta(uid: string, sealed: unknown): Promise<DeltaChange[] | null> {
  const message = sealed as Partial<SealedDelta> | null;
  if (!message || message.v !== 1 || typeof message.iv !== 'string' || typeof message.c !== 'string') return null;
  if (message.from === deviceId()) return null;
  const key = await cryptoKey(uid);
  if (!key) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(message.iv), additionalData: encoder.encode(uid) },
      key,
      fromBase64(message.c)
    );
    const parsed = JSON.parse(new TextDecoder().decode(plain)) as { u?: unknown; sent?: unknown; changes?: unknown };
    if (parsed.u !== uid || typeof parsed.sent !== 'number' || cloudNow() - parsed.sent > MAX_AGE_MS) return null;
    const now = Date.now();
    for (const [iv, at] of seenIvs) if (now - at > MAX_AGE_MS) seenIvs.delete(iv);
    if (seenIvs.has(message.iv)) return [];
    seenIvs.set(message.iv, now);
    return Array.isArray(parsed.changes) ? parsed.changes.filter(isChange) : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------
// Aplicar lo que llega
// ------------------------------------------------------------

/** Lo que quedó de un mensaje: lo aplicado; si fue todo; y si lo de aquí quedó justo como lo mandaron. */
export interface Arrived {
  applied: DeltaChange[];
  whole: boolean;
  exact: boolean;
}

/** Aplica los cambios que salieron de lo que hay aquí; los que no, o los que llegaron tarde, se quedan para la fusión completa. */
export function applyDelta(uid: string, changes: DeltaChange[]): Arrived {
  const out: Arrived = { applied: [], whole: true, exact: true };
  // Sin una primera sincronización no hay con qué comparar: que llegue por ella.
  if (!syncedPrints(uid)) return { ...out, whole: false };
  const here = versionHere(uid);
  const read = new Map<string, unknown>();
  /** Lo que hay aquí en una clave; de una lista, una copia para cambiarla. undefined: no se puede leer. */
  const valueOf = (key: string): unknown => {
    if (!read.has(key)) {
      const value = readCloudForm(uid, key);
      read.set(key, !isCollection(key) ? value : value === undefined ? [] : Array.isArray(value) ? [...value] : undefined);
    }
    return read.get(key);
  };
  const touched = new Set<string>();

  for (const group of byThing(changes.filter(({ key }) => scoped.has(key))).values()) {
    const { key, id, v } = group[0];
    if ((id === undefined) === isCollection(key)) continue;
    const at = group.reduce((a, b) => (b.at > a ? b.at : a), '');
    const lists = listsOf(key);
    /** Dónde queda, y cómo. Sin él: se eliminó. */
    const kept = group.find((change) => !change.deleted);
    const mine = here(key, id);
    const has = (list: string): unknown => (id === undefined ? valueOf(list) : (valueOf(list) as Record<string, unknown>[] | undefined)?.find((row) => recordId(row) === id));
    const [theirs, holds] = [versionOf(at, v), lists.filter((list) => has(list) !== undefined)];
    const isNext = theirs.sure
      ? descends(theirs, mine.version) && !descends(mine.version, theirs)
      : // De una versión anterior, o sin seguimiento: la hora, y nunca sobre un cambio de aquí.
        !mine.pending && at > (mine.at ?? '') && (kept || holds.every((list) => group.some((change) => change.key === list)));
    // Con un cambio de aquí sin anotar, o una lista ilegible, tampoco.
    const isClean = lists.every((list) => (!isCollection(list) || valueOf(list)) && mine.print(list) === (holds.includes(list) ? recordPrint(has(list)) : null));
    const isSound = !kept || (id === undefined ? kept.value !== undefined : !!kept.record && typeof kept.record === 'object');
    if (!isNext || !isClean || !isSound) {
      out.whole = false;
      continue;
    }
    if (id === undefined) {
      read.set(key, kept!.value);
      touched.add(key);
      out.applied.push(kept!);
      continue;
    }
    for (const list of lists) {
      const rows = valueOf(list) as Record<string, unknown>[];
      const index = rows.findIndex((row) => recordId(row) === id);
      if (list !== kept?.key) {
        if (index < 0 && !group.some((change) => change.key === list)) continue;
        // También si aún no estaba: el borrado llegó antes que su alta, y se recuerda para no resucitarlo.
        if (index >= 0) rows.splice(index, 1);
        out.applied.push({ key: list, id, deleted: true, at, v });
      } else {
        let record = kept.record as Record<string, unknown>;
        if (index >= 0 && key === 'habits') record = joinHabit(record as unknown as Habit, rows[index] as unknown as Habit, at, mine.at) as unknown as Record<string, unknown>;
        if (record !== kept.record && recordPrint(record) !== recordPrint(kept.record)) out.exact = false;
        if (index >= 0) rows[index] = record;
        else rows.push(record);
        out.applied.push({ key: list, id, record: kept.record, at, v });
      }
      touched.add(list);
    }
  }

  if (out.applied.length === 0) return out;
  if (!applyLocalData(uid, Object.fromEntries([...touched].map((key) => [key, read.get(key)]))).ok) return { ...out, applied: [], whole: false };
  noteRemoteChanges(uid, out.applied);
  return out;
}
