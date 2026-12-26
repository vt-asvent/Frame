import { idle } from '@/lib/cover-shrink';
import { adoptFile, allMoved, fileOf, markMoved, passFiles, roomFor, saveFile, stillLate, type FileKind } from '@/data/files';
import { dropOldStores, oldDrop, oldDropRows, oldDropSong, oldIds, oldRead, oldRows, oldSongs, oldStoresExist } from '@/data/old-files';
import { edit, keyOf, stored } from '@/data/stored';
import { freeName, sameSong, songOrder } from '@/lib/library-rules';
import { adoptOldListening, type DayRecord } from '@/lib/listening';
import { platformSongs, wipePlatformMusic } from '@/lib/old-music';
import { attachmentsOf, guestsOf, imageOwnership, ownerForUnownedSongs, profilesOnDevice } from '@/lib/profile-scope';
import { adoptOldDrafts, wipeOldDrafts } from '@/lib/recording-draft';
import { nativeStore, safeRead, safeRemove, safeWrite, together } from '@/lib/safe-storage';
import type { Song, StoredSong } from '@/types';

// ============================================================
// Mudar lo que pesa: de las bases del motor web a la carpeta de cada persona.
//
// Cada perfil muda lo suyo la primera vez que entra, a ratos y de uno en uno. Un
// archivo no se da por mudado hasta leerlo del sitio nuevo; si algo se corta o no
// cabe, se sigue la próxima vez por donde iba. Mientras, lo que se pide y aún no
// pasó, pasa en ese momento o se enseña desde donde está (files.ts): nadie nota nada.
//
// Los audios de la música se sueltan de la base al pasar (son gigas). De lo demás,
// que no se puede volver a conseguir, la base conserva su copia un mes, si hay sitio.
// ============================================================

const KEEP_OLD_MS = 30 * 86_400_000;
/** Con menos sitio libre que esto, no se guarda nada dos veces. */
const ROOMY = 2 * 1024 * 1024 * 1024;
const LISTENING_DB = 'frame-escucha';

/** Los perfiles cuyas cosas son de esta persona: el suyo y los de invitado que absorbió. */
const mineOf = (uid: string): Set<string> => new Set([uid, ...guestsOf(uid)]);

/** No cabe más: se sigue otro día. */
class NoRoom extends Error {}

/** Pasa uno. `keep`: la base conserva el suyo un mes. */
async function move(kind: FileKind, id: string, who: string, name?: string, keep = true): Promise<void> {
  const old = await oldRead(kind, id);
  if (!old) return;
  if ('handle' in old) return; // un enlace a un archivo de la persona: se queda donde está, para siempre
  if (!fileOf(kind, id, who) && !roomFor(old.blob.size)) throw new NoRoom(`no cabe ${kind} ${id}`);
  await adoptFile(kind, id, who, old, name);
  if (!keep || nativeStore()!.libre() < ROOMY) await oldDrop(kind, id);
}

/** Lo que había en las bases de esta persona, sin su música. */
async function oldThings(uid: string): Promise<[FileKind, string, string?][]> {
  const files = [...stored(uid, 'notes'), ...stored(uid, 'archivedNotes')].filter((note) => note.kind === 'file');
  const images = (await oldIds('imagen')).filter((key) => key === `scheduleImage_${uid}` || imageOwnership(uid, key) === 'mine');
  return [
    ...stored(uid, 'recordings').map((card): [FileKind, string] => ['grabacion', card.id]),
    ...files.map((note): [FileKind, string, string?] => ['documento', note.id, note.fileName]),
    ...[...attachmentsOf(uid)].map((id): [FileKind, string] => ['adjunto', id]),
    ...images.map((key): [FileKind, string] => ['imagen', key]),
  ];
}

// ------------------------------------------------------------
// La música
// ------------------------------------------------------------

/** ¿Está ya su biblioteca con lo demás suyo? */
export const libraryMoved = (uid: string): boolean => localStorage.getItem(keyOf(uid, 'songs')) !== null;

/**
 * Suma fichas a la biblioteca de una persona. Un nombre, una canción: dos copias de la misma (un viejo fallo al borrar, o el
 * invitado y su cuenta con las mismas) quedan en una, y las playlists pasan a ella; dos distintas con el mismo nombre se
 * quedan las dos, y la que llega cambia de nombre. Devuelve las que sobraron.
 */
function addCards(uid: string, arrived: StoredSong[], hasAudio: (id: string) => boolean): string[] {
  const kept = [...stored(uid, 'songs')];
  const byName = new Map(kept.map((song, i) => [song.fileName, i]));
  const twins = new Map<string, string>();
  const names = new Set([...kept, ...arrived].map((song) => song.fileName));
  for (const card of arrived) {
    if (kept.some((song) => song.id === card.id)) continue;
    const plain = card.fileName.replace(/^\s*\d{2,4}\s+-\s+/, '').trim(); // el «001 - » de las exportaciones de Android
    const song: StoredSong = { ...card, owner: uid, seq: kept.length, fileName: plain && !names.has(plain) ? plain : card.fileName };
    const at = byName.get(song.fileName);
    const twin = at === undefined ? undefined : kept[at];
    if (twin && sameSong(twin, song)) {
      // La que se queda es la que suena.
      if (hasAudio(twin.id) || !hasAudio(song.id)) twins.set(song.id, twin.id);
      else {
        twins.set(twin.id, song.id);
        kept[at!] = { ...song, seq: twin.seq };
      }
      continue;
    }
    if (twin) song.fileName = freeName(song.fileName, new Set(kept.map((s) => s.fileName)));
    byName.set(song.fileName, kept.length);
    kept.push(song);
  }
  const done = together(() => {
    edit(uid, 'songs', () => kept);
    if (twins.size > 0)
      edit(uid, 'playlists', (list) => list.map((p) => (p.songIds.some((id) => twins.has(id)) ? { ...p, songIds: [...new Set(p.songIds.map((id) => twins.get(id) ?? id))] } : p)));
  });
  if (!done) throw new Error('la biblioteca no cabe');
  return [...twins.keys()];
}

const cardOf = ({ picture: _picture, ...card }: Song): StoredSong => card;

/**
 * Las fichas, de golpe: es lo que hace falta para enseñar la biblioteca. Falla si la base no se pudo leer (una lista vacía
 * parecería la verdad). `again`: aunque ya se hiciera, por si una versión anterior de Frame añadió algo después.
 */
export async function moveLibrary(uid: string, again = false): Promise<void> {
  if (libraryMoved(uid) && !again) return;
  const [all, elsewhere, audios] = [await oldSongs(), await platformSongs(), new Set(await oldIds('cancion'))];
  const known = new Set(all.map((song) => song.id));
  for (const song of elsewhere) audios.add(song.id);
  all.push(...elsewhere.filter((song) => !known.has(song.id)));
  // De quién es cada canción (1.6.7): las que no tienen dueño, del perfil con más datos o del que las tiene en sus playlists.
  const ownerOf = ownerForUnownedSongs(uid);
  const mine = mineOf(uid);
  const songs = all.filter((song) => mine.has(song.owner ?? ownerOf(song))).sort(songOrder);
  const spare = addCards(uid, songs.map(cardOf), (id) => audios.has(id) || fileOf('cancion', id, uid) !== null);
  for (const id of spare) await dropOldSong(id);
}

/** La biblioteca de un invitado, con la de su cuenta. `inOld`: los audios que aún no se mudaron. Devuelve las canciones que tenían las dos. */
export const addLibrary = (uid: string, guest: string, inOld: ReadonlySet<string>): string[] =>
  addCards(uid, stored(guest, 'songs'), (id) => inOld.has(id) || [uid, guest].some((who) => fileOf('cancion', id, who) !== null));

async function dropOldSong(id: string): Promise<void> {
  await oldDrop('cancion', id);
  await oldDropSong(id);
  await oldDrop('letra', id);
}

/** El audio, la portada y la letra de cada canción. Al terminar una, su sitio en la base queda libre. */
async function moveSongs(uid: string, step: (what: string, work: () => Promise<void>) => Promise<boolean>): Promise<void> {
  const left = new Set(await oldIds('cancion'));
  const cards = new Set((await oldSongs()).map((song) => song.id));
  for (const { id } of stored(uid, 'songs')) {
    if (!cards.has(id) && !left.has(id)) continue;
    const goOn = await step(`canción ${id}`, async () => {
      await move('portada', id, uid);
      await move('letra', id, uid);
      await move('cancion', id, uid);
      if (left.has(id) && !fileOf('cancion', id, uid)) throw new Error('el audio no pasó');
      await dropOldSong(id);
    });
    if (!goOn) return;
  }
}

/** Cuánto sonó cada cosa: iba en su propia base. De cada perfil, una sola vez: se suma a lo que haya. */
async function moveListeningDays(uid: string): Promise<void> {
  const waiting = [...mineOf(uid)].filter((owner) => !localStorage.getItem(`listeningMoved_${owner}`));
  if (waiting.length === 0) return;
  const days = await oldRows<DayRecord & { owner: string }>(LISTENING_DB, 'dias');
  for (const owner of waiting) await adoptOldListening(uid, owner, days.filter((day) => day.owner === owner), () => safeWrite(`listeningMoved_${owner}`, 1));
}

/** El índice de las canciones ya descargadas. Quien lo va a leer lo pide antes: si no, empezaría de cero y pisaría el que llega. */
export async function moveIndex(uid: string): Promise<void> {
  const old = await oldRead('imagen', `musicDownloaded_${uid}`);
  if (old && 'blob' in old && !fileOf('indice', 'musicDownloaded', uid)) await saveFile('indice', 'musicDownloaded', old.blob, { who: uid });
}

// ------------------------------------------------------------
// Todo
// ------------------------------------------------------------

let turn = 0;
let moving: Promise<void> = Promise.resolve();
/** Para la mudanza en curso y espera a que suelte lo que tenga en la mano: quien va a juntar dos perfiles no puede cruzarse con ella. */
export async function haltMoving(): Promise<void> {
  turn++;
  await moving;
}

/** Muda lo que quede de esta persona. Se puede repetir y cortar en cualquier momento. */
export function moveOldFiles(uid: string, alive: () => boolean): Promise<void> {
  const mine = ++turn;
  const before = moving;
  moving = (async () => {
    await before;
    await moveAll(uid, () => alive() && mine === turn);
  })().catch((error) => console.error('La mudanza se quedó a medias', error));
  return moving;
}

async function moveAll(uid: string, alive: () => boolean): Promise<void> {
  if (!nativeStore()) return; // sin el almacén del programa, todo sigue donde estaba
  gatherGuestFiles(uid);
  if (allMoved(uid)) return clearOld(uid);
  let whole = true;
  let room = true;
  /** Un paso: si falla, se anota y se sigue con el siguiente. `false`: no hay que seguir. */
  const step = async (what: string, work: () => Promise<void>): Promise<boolean> => {
    if (!room || !alive()) return (whole = false);
    await work().catch((error) => {
      whole = false;
      room = !(error instanceof NoRoom);
      console.error('Sigue en la base anterior:', what, error);
    });
    await idle();
    return room;
  };
  if (localStorage.getItem(`songsAgain_${uid}`)) await step('biblioteca', () => moveLibrary(uid, true).then(() => void safeRemove(`songsAgain_${uid}`)));
  await step('borradores', () => adoptOldDrafts(uid));
  for (const [kind, id, name] of await oldThings(uid)) await step(`${kind} ${id}`, () => move(kind, id, uid, name));
  await step('escucha', () => moveListeningDays(uid));
  await step('descargas', () => moveIndex(uid));
  await moveSongs(uid, step);
  // Con algo sin pasar no se cierra: se vuelve a intentar al abrir, y hasta entonces se sigue buscando en la base.
  // Tampoco recién vuelto de una versión anterior: la ficha de algo que se hizo allí puede llegar más tarde de la nube.
  if (whole && !stillLate(uid)) markMoved(uid);
}

/** Lo que pesa de los invitados que esta cuenta absorbió. Lo que no se deje (un documento abierto en Word), la próxima vez. */
export function gatherGuestFiles(uid: string): void {
  for (const guest of guestsOf(uid)) {
    if (!nativeStore()?.archivos[guest]) continue;
    try {
      passFiles(guest, uid);
    } catch (error) {
      console.error('Queda algo del invitado por pasar', guest, error);
    }
  }
}

/** Lo que aún está solo en las bases de antes y es de alguien que no lo ha mudado. Dos perfiles pueden compartir un id: los de
 *  quien pasó sus datos de una cuenta a otra. */
async function neededByOthers(mine: Set<string>): Promise<Set<string>> {
  const needed = new Set<string>();
  for (const other of profilesOnDevice()) {
    if (mine.has(other) || allMoved(other)) continue;
    for (const [kind, id] of await oldThings(other)) needed.add(`${kind}/${id}`);
    for (const { id } of stored(other, 'songs')) needed.add(`cancion/${id}`);
  }
  return needed;
}

/** Lo que no se puede volver a conseguir y nadie sabe de quién es: está en la base y no en la carpeta de nadie. (Al borrar
 *  algo, se borra también de la base.) Se queda ahí, por si su ficha aparece. */
async function unclaimed(): Promise<boolean> {
  const people = [...profilesOnDevice()];
  for (const kind of ['grabacion', 'documento'] as const)
    for (const id of await oldIds(kind)) if (!people.some((who) => fileOf(kind, id, who))) return true;
  return false;
}

/** Pasado un mes, la copia que la base conservaba. Si ya nadie del equipo la necesita, la base entera. */
async function clearOld(uid: string): Promise<void> {
  const old = (who: string) => {
    const since = Number(safeRead<number | string>(`filesMoved_${who}`, 0));
    return since > 0 && Date.now() - since >= KEEP_OLD_MS;
  };
  if (!old(uid) || !(await oldStoresExist())) return;
  if ([...profilesOnDevice()].every(old) && !(await unclaimed())) {
    // En Android, también lo que quedara en su carpeta de antes: los audios de las repetidas, y los que no tenían ficha.
    await wipePlatformMusic(null).catch((error) => console.error('Queda música en la carpeta de antes', error));
    return dropOldStores();
  }
  const needed = await neededByOthers(mineOf(uid));
  for (const [kind, id] of await oldThings(uid)) if (fileOf(kind, id, uid) && !needed.has(`${kind}/${id}`)) await oldDrop(kind, id);
}

/** Al eliminar una cuenta: lo que quede suyo en las bases, y nada de los demás. `uids`: ella y sus invitados. */
export async function wipeOldFiles(uids: Set<string>): Promise<void> {
  await haltMoving();
  const needed = await neededByOthers(uids);
  for (const uid of uids) for (const [kind, id] of await oldThings(uid)) if (!needed.has(`${kind}/${id}`)) await oldDrop(kind, id);
  const ownerOf = ownerForUnownedSongs('');
  for (const song of await oldSongs()) if (uids.has(song.owner ?? ownerOf(song)) && !needed.has(`cancion/${song.id}`)) await dropOldSong(song.id);
  const days = await oldRows<{ id: string; owner: string }>(LISTENING_DB, 'dias');
  await oldDropRows(LISTENING_DB, 'dias', days.filter((day) => uids.has(day.owner)).map((day) => day.id));
  await wipeOldDrafts(uids);
}
