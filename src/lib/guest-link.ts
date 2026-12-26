import { useSyncExternalStore } from 'react';
import { filesHere, hasFile } from '@/data/files';
import { imageData, saveImage } from '@/data/images';
import { addLibrary, gatherGuestFiles, haltMoving, moveLibrary } from '@/data/move-files';
import { oldIds } from '@/data/old-files';
import { leaveRecording } from '@/data/recorder';
import { handWireOver } from '@/lib/extensions/wire/removed';
import { adoptGooglePicture } from '@/lib/google/picture';
import { reopenGuest, rememberAdoptionAnswer, rememberGuest } from '@/lib/guest-migration';
import { tr } from '@/lib/i18n';
import { moveListening } from '@/lib/listening';
import { dropSongFiles } from '@/lib/music-store';
import { runPurge } from '@/lib/pending-purge';
import { IS_ANDROID } from '@/lib/platform';
import { safeRead, safeRemove, safeWrite, together } from '@/lib/safe-storage';
import type { UserProfile } from '@/types';

// ============================================================
// Invitado → cuenta de Google, sin perder nada.
//
// Un invitado es un perfil local (id de 12 cifras): todo lo suyo cuelga de
// `*_<idInvitado>`. Al vincular Google, la cuenta estrena un UUID de Supabase
// y, sin este módulo, abriría vacía: por eso se quitó el invitado en la 1.4.9.
//
// Cómo se hace a prueba de fallos:
//   1. Justo antes de abrir la sesión en la nube se deja una MARCA en el disco
//      («este invitado se está vinculando»). Si Frame se cierra a mitad, la
//      marca sigue ahí y el siguiente arranque termina el trabajo.
//   2. Al entrar la cuenta, primero se trae su nube y DESPUÉS se suman los
//      datos del invitado: añade lo que falta por id y nunca pisa lo que la
//      cuenta ya tenía. Repetirla no duplica nada, así que reintentar siempre
//      es seguro.
//   3. Las listas del invitado NO se borran: quedan en el equipo como copia.
//      Lo que pesa (música, grabaciones, documentos) cambia de carpeta.
//   4. La marca solo se quita cuando la fusión terminó bien. Es de la cuenta con
//      la que se estaba entrando (su correo, y en cuanto se abre, su id) y de
//      ninguna otra: quien entre después en este equipo no se queda con los datos
//      sin que se le pregunte. Y el invitado sigue en la pantalla de acceso, como
//      cualquiera que se cerró aquí, hasta que esté en su cuenta.
// ============================================================

const PENDING_KEY = 'frameGuestLinkPending';
const linkedKey = (guestId: string) => `guestLinkedTo_${guestId}`;

export interface PendingGuestLink {
  v: 1;
  guestId: string;
  username: string;
  createdAt: string;
  /** Foto de la cuenta de Google, por si el invitado no tenía avatar propio. */
  picture?: string;
  /** Nombres que dio Google: completan el perfil de una cuenta nueva sin preguntar. */
  firstNames?: string;
  lastNames?: string;
  startedAt: string;
  /** El correo de la cuenta con la que se estaba entrando. */
  email?: string;
  /** La cuenta que lo está sumando, en cuanto se sabe. */
  account?: string;
}

// --- Progreso (lo pinta GuestLinkOverlay) ---

/** Lo que se sumó a la cuenta. */
interface ImportResult {
  records: number;
  images: number;
  recordings: number;
}

type GuestLinkPhase = 'idle' | 'ask' | 'merging' | 'uploading' | 'done' | 'error';

interface GuestLinkState {
  /** Con todo ya en la cuenta: si también llegó a la nube. */
  backedUp?: boolean;
  phase: GuestLinkPhase;
  message?: string;
  result?: ImportResult;
  /** Solo en «ask»: la respuesta del usuario. */
  answer?: (bring: boolean) => void;
}

let state: GuestLinkState = { phase: 'idle' };
const listeners = new Set<() => void>();

export function setGuestLinkState(next: GuestLinkState): void {
  state = next;
  listeners.forEach((listener) => listener());
}

/**
 * ¿Se suman a la cuenta los datos de invitado de este equipo? Lo pregunta el
 * propio Frame (GuestLinkOverlay), no el `confirm` del navegador: ese habla
 * en el idioma de Windows, no en el de la app (1.6.7).
 */
export function askToBringGuest(guestName?: string): Promise<boolean> {
  return new Promise((resolve) =>
    setGuestLinkState({
      phase: 'ask',
      message: guestName,
      answer: (bring) => {
        setGuestLinkState({ phase: 'idle' });
        resolve(bring);
      },
    })
  );
}

export const useGuestLinkState = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state
  );

// --- Marca de vinculación pendiente ---

export function readPendingGuestLink(): PendingGuestLink | null {
  try {
    const raw = localStorage.getItem(PENDING_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PendingGuestLink>;
    if (value?.v !== 1 || typeof value.guestId !== 'string' || !/^\d{12}$/.test(value.guestId)) return null;
    return value as PendingGuestLink;
  } catch {
    return null;
  }
}

export function markGuestLinkPending(
  guest: UserProfile,
  google: { picture?: string; firstNames?: string; lastNames?: string } = {},
  owner: { email?: string; account?: string } = {}
): void {
  const pending: PendingGuestLink = {
    v: 1,
    guestId: guest.id,
    username: guest.username ?? '',
    createdAt: guest.createdAt ?? '',
    ...(google.picture ? { picture: google.picture } : {}),
    ...(google.firstNames ? { firstNames: google.firstNames } : {}),
    ...(google.lastNames ? { lastNames: google.lastNames } : {}),
    startedAt: new Date().toISOString(),
    ...(owner.email ? { email: owner.email.trim().toLowerCase() } : {}),
    ...(owner.account ? { account: owner.account } : {}),
  };
  rememberGuest(guest);
  localStorage.setItem(PENDING_KEY, JSON.stringify(pending));
}

/** La marca, si es de la cuenta que se acaba de abrir. Desde aquí es suya. */
export function guestLinkFor(user: { id: string; email?: string | null }): PendingGuestLink | null {
  const pending = readPendingGuestLink();
  if (!pending) return null;
  if (pending.account) return pending.account === user.id ? pending : null;
  if (pending.email && pending.email === user.email?.trim().toLowerCase()) {
    const mine = { ...pending, account: user.id };
    localStorage.setItem(PENDING_KEY, JSON.stringify(mine));
    return mine;
  }
  // Es de otra persona, o (las de antes de la 2.0.4) no dice de quién. A nadie se le suma nada sin preguntar: el invitado
  // queda en la lista de los que se cerraron aquí, y de ahí se ofrece.
  if (!pending.email) {
    rememberGuest({ id: pending.guestId, username: pending.username, isGuest: true, createdAt: pending.createdAt });
    clearGuestLinkPending();
  }
  return null;
}

/** De estas personas no queda ni el nombre: ni su vinculación a medias, ni su sitio en la pantalla de acceso. */
export function forgetGuestLinks(ids: ReadonlySet<string>): void {
  const pending = readPendingGuestLink();
  if (pending && (ids.has(pending.guestId) || ids.has(pending.account ?? ''))) clearGuestLinkPending();
  for (const id of ids) reopenGuest(id);
}

export function clearGuestLinkPending(): void {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* sin almacenamiento: la marca caducará con el perfil */
  }
}

/** ¿Este invitado ya se vinculó a una cuenta? */
export function guestLinkedTo(guestId: string): string | null {
  try {
    return localStorage.getItem(linkedKey(guestId));
  } catch {
    return null;
  }
}

// --- La fusión ---

const isRecordList = (value: unknown): value is { id: string }[] =>
  Array.isArray(value) && value.every((row) => typeof (row as { id?: unknown } | null)?.id === 'string');

/** De este equipo y no de la persona, o que se pasa aparte. */
const NOT_LISTS = /^(telemetry|sync|guestAdoption|filesMoved|listeningMoved|songsAgain|listening|pendingPurge|looseFiles|loreUsed|songs)$|^(telemetry|sync)/i;

/** Lo que tiene guardado un perfil: nombre → su clave. */
function keysOf(uid: string): Map<string, string> {
  const suffix = `_${uid}`;
  const out = new Map<string, string>();
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i) ?? '';
    if (key.endsWith(suffix)) out.set(key.slice(0, -suffix.length), key);
  }
  return out;
}

/**
 * Las listas del invitado, sumadas a las de la cuenta: lo que le falte, por id. Lo que la cuenta ya tenía no se pisa (sus
 * metas, sus ajustes). O entra todo o no cambia nada. Repetirlo no duplica.
 */
function mergeLists(guestId: string, uid: string, oldAudios: ReadonlySet<string>): Pick<ImportResult, 'records' | 'recordings'> & { twins: string[] } {
  let records = 0;
  let recordings = 0;
  let twins: string[] = [];
  const saved = together(() => {
    for (const [name, key] of keysOf(guestId)) {
      if (NOT_LISTS.test(name)) continue;
      const theirs = safeRead<unknown>(key, null);
      if (theirs === null) continue;
      const mine = safeRead<unknown>(`${name}_${uid}`, null);
      // Los registros llevan el id del perfil que los creó.
      const signed = isRecordList(theirs) ? theirs.map((row) => ('uid' in row ? { ...row, uid } : row)) : theirs;
      if (!isRecordList(signed)) {
        if (mine === null) safeWrite(`${name}_${uid}`, signed);
        continue;
      }
      if (mine !== null && !isRecordList(mine)) continue;
      const known = new Set((mine ?? []).map((row) => row.id));
      const fresh = signed.filter((row) => !known.has(row.id));
      if (fresh.length === 0) continue;
      safeWrite(`${name}_${uid}`, [...(mine ?? []), ...fresh]);
      if (name === 'recordings') recordings = fresh.length;
      else records += fresh.length;
    }
    // Su música: las dos bibliotecas ya están con sus dueños (moveLibrary).
    twins = addLibrary(uid, guestId, oldAudios);
    // Lo suyo que siga en las bases de antes lo muda ahora la cuenta: que lo vuelva a mirar.
    safeRemove(`filesMoved_${uid}`);
  });
  if (!saved) throw new Error(tr(IS_ANDROID ? 'No hay espacio suficiente en el almacenamiento del dispositivo para traer todos los datos.' : 'No hay espacio suficiente en el almacenamiento del equipo para traer todos los datos.'));
  return { records, recordings, twins };
}

/** Su foto y la de su horario llevan su id en el nombre: con el de la cuenta, si ella no tiene. */
async function passOwnImages(guestId: string, uid: string): Promise<number> {
  let passed = 0;
  for (const name of ['profileAvatar', 'scheduleImage']) {
    const theirs = await imageData(`${name}_${guestId}`, guestId).catch(() => null);
    if (!theirs || (await hasFile('imagen', `${name}_${uid}`, uid).catch(() => true))) continue;
    await saveImage(`${name}_${uid}`, theirs, { who: uid }).then(() => passed++, (error) => console.error('Una imagen del invitado no pasó', name, error));
  }
  return passed;
}

/**
 * Suma los datos del invitado a la cuenta. Primero sus listas, de una vez; después lo que pesa, que se puede quedar a medias
 * (un documento abierto en Word) y se sigue pasando al abrir (move-files.ts). Se puede repetir. Lanza si las listas no
 * entraron: entonces no cambió nada, y quien llama conserva la marca para volver a intentarlo.
 */
export async function mergeGuestIntoAccount(guest: { id: string }, accountUid: string, picture?: string): Promise<ImportResult> {
  if (guest.id === accountUid) return { records: 0, images: 0, recordings: 0 };
  await leaveRecording(); // lo que estuviera grabando pasa con lo demás
  await haltMoving();
  await runPurge(guest.id);
  await moveLibrary(guest.id);
  await moveLibrary(accountUid);
  const { twins, ...merged } = mergeLists(guest.id, accountUid, new Set(await oldIds('cancion')));
  try {
    localStorage.setItem(linkedKey(guest.id), accountUid);
    rememberAdoptionAnswer(accountUid, guest.id);
    reopenGuest(guest.id); // «Entrar como invitado» ya no debe ofrecerlo: ahora es la cuenta
    handWireOver(guest.id, accountUid);
  } catch {
    /* marcas de cortesía */
  }
  await moveListening(guest.id, accountUid).catch((error) => console.error('Lo que escuchó el invitado no pasó', error));
  const images = filesHere('imagen', guest.id).length + (await passOwnImages(guest.id, accountUid));
  // La canción que tenían los dos se queda una vez; de la otra no hace falta su audio.
  for (const id of twins) for (const who of [guest.id, accountUid]) await dropSongFiles(id, who).catch(() => undefined);
  gatherGuestFiles(accountUid);
  await adoptGooglePicture(accountUid, picture);
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  return { ...merged, images };
}

/** Nombre de usuario (máx. 12) a partir del nombre de pila de Google. */
export function usernameFromGoogle(givenName?: string, fallback?: string): string {
  const first = (givenName ?? '').trim().split(/\s+/)[0] ?? '';
  const candidate = first || (fallback ?? '').trim();
  return candidate.slice(0, 12);
}
