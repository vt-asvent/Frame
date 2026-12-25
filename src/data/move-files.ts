import { idle } from '@/lib/cover-shrink';
import { allMoved, bringOld, fileOf, markMoved, readFile, saveFile, type FileKind } from '@/data/files';
import { oldDrop, oldDropSong, oldIds, oldRead, oldSongs, oldStoresExist } from '@/data/old-files';
import { edit, stored } from '@/data/stored';
import { freeName, sameSong, songOrder } from '@/lib/library-rules';
import { adoptOldListening, type DayRecord } from '@/lib/listening';
import { attachmentsOf, guestsOf, imageOwnership, ownerForUnownedSongs } from '@/lib/profile-scope';
import { nativeStore, safeRead, safeWrite, together } from '@/lib/safe-storage';
import type { Song, StoredSong } from '@/types';

// ============================================================
// Mudar lo que pesa: de las bases del motor web a la carpeta de cada persona.
//
// Cada perfil muda lo suyo la primera vez que entra, a ratos y de uno en uno. Un
// archivo no se da por mudado hasta leerlo del sitio nuevo; si algo se corta, se
// sigue la próxima vez por donde iba. Mientras, lo que se pide y aún no pasó, pasa
// en ese momento (files.ts), así que nadie nota nada.
//
// Los audios de la música se sueltan de la base al pasar (son gigas). De lo demás,
// que no se puede volver a conseguir, la base conserva su copia un mes.
// ============================================================

const KEEP_OLD_MS = 30 * 86_400_000;

/** Los perfiles cuyas cosas son de esta persona: el suyo y los de invitado que absorbió. */
const mineOf = (uid: string): Set<string> => new Set([uid, ...guestsOf(uid)]);

const digest = async (blob: Blob): Promise<string> => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].join();

/** Pasa uno y comprueba que lo nuevo es lo mismo, byte a byte. */
async function move(kind: FileKind, id: string, who: string, name?: string): Promise<void> {
  if (!fileOf(kind, id, who)) await bringOld(kind, id, who, name);
  if (!fileOf(kind, id, who)) return; // no estaba en este equipo, o es un archivo enlazado
  const [old, now] = [await oldRead(kind, id), await readFile(kind, id, who, name)];
  if (old && 'blob' in old && (!now || (await digest(old.blob)) !== (await digest(now)))) {
    // Pudo cambiar en el sitio nuevo mientras tanto (otra foto): entonces manda lo nuevo, que es más reciente.
    if (now && (fileOf(kind, id, who)?.at ?? 0) > old.at) return;
    throw new Error(`${kind} ${id}: la copia no es igual`);
  }
}

/** Lo que había en las bases de esta persona, sin su música. */
async function oldThings(uid: string): Promise<[FileKind, string, string?][]> {
  const files = [...stored(uid, 'notes'), ...stored(uid, 'archivedNotes')].filter((note) => note.kind === 'file');
  const images = (await oldIds('imagen')).filter((key) => key === `scheduleImage_${uid}` || imageOwnership(uid, key) === 'mine');
  return [
    ...images.map((key): [FileKind, string] => ['imagen', key]),
    ...files.map((note): [FileKind, string, string?] => ['documento', note.id, note.fileName]),
    ...stored(uid, 'recordings').map((card): [FileKind, string] => ['grabacion', card.id]),
    ...[...attachmentsOf(uid)].map((id): [FileKind, string] => ['adjunto', id]),
  ];
}

// ------------------------------------------------------------
// La música
// ------------------------------------------------------------

/** ¿Está ya su biblioteca con lo demás suyo? */
export const libraryMoved = (uid: string): boolean => localStorage.getItem(`songs_${uid}`) !== null;

/**
 * Las fichas, de golpe: es lo que hace falta para enseñar la biblioteca. Falla si
 * la base no se pudo leer (una lista vacía parecería la verdad).
 */
export async function moveLibrary(uid: string, platformSongs: () => Promise<Song[]> = async () => []): Promise<void> {
  if (libraryMoved(uid)) return;
  const all = (await oldStoresExist()) ? await oldSongs() : [];
  const known = new Set(all.map((song) => song.id));
  all.push(...(await platformSongs()).filter((song) => !known.has(song.id)));
  // De quién es cada canción (1.6.7): las que no tienen dueño, del perfil con más datos o del que las tiene en sus playlists.
  const ownerOf = ownerForUnownedSongs(uid);
  const mine = mineOf(uid);
  const songs = all.filter((song) => mine.has(song.owner ?? ownerOf(song))).sort(songOrder);

  // Un nombre, una canción. Dos copias de la misma (un viejo fallo al borrar): queda una, y las playlists pasan a ella.
  // Dos distintas con el mismo nombre: las dos, y la segunda cambia de nombre.
  const kept: StoredSong[] = [];
  const twins = new Map<string, string>();
  const names = new Map<string, StoredSong>();
  for (const { picture: _picture, ...card } of songs) {
    const plain = card.fileName.replace(/^\s*\d{2,4}\s+-\s+/, '').trim(); // el «001 - » de las exportaciones de Android
    const song: StoredSong = { ...card, owner: uid, seq: kept.length, fileName: plain && !songs.some((s) => s.id !== card.id && s.fileName === plain) ? plain : card.fileName };
    const twin = names.get(song.fileName);
    if (twin && sameSong(twin, song)) {
      twins.set(song.id, twin.id);
      continue;
    }
    if (twin) song.fileName = freeName(song.fileName, new Set(names.keys()));
    names.set(song.fileName, song);
    kept.push(song);
  }
  const done = together(() => {
    edit(uid, 'songs', () => kept);
    if (twins.size > 0)
      edit(uid, 'playlists', (list) => list.map((p) => (p.songIds.some((id) => twins.has(id)) ? { ...p, songIds: [...new Set(p.songIds.map((id) => twins.get(id) ?? id))] } : p)));
  });
  if (!done) throw new Error('la biblioteca no cabe');
}

/** El audio, la portada y la letra de cada canción. Al terminar una, su sitio en la base queda libre. */
async function moveSongs(uid: string, alive: () => boolean): Promise<boolean> {
  let whole = true;
  const left = new Set(await oldIds('cancion'));
  const cards = new Map((await oldSongs()).map((song) => [song.id, song]));
  for (const { id } of stored(uid, 'songs')) {
    if (!cards.has(id) && !left.has(id)) continue;
    if (!alive()) return false;
    try {
      await move('portada', id, uid);
      await move('letra', id, uid);
      await move('cancion', id, uid);
      if (left.has(id) && !fileOf('cancion', id, uid)) throw new Error('el audio no pasó');
      await oldDrop('cancion', id);
      await oldDropSong(id);
      await oldDrop('letra', id);
    } catch (error) {
      whole = false;
      console.error('Una canción sigue en la base anterior', id, error);
      if (/espacio/.test(String(error))) return false; // sin sitio no tiene sentido seguir
    }
    await idle();
  }
  return whole;
}

/** Cuánto sonó cada cosa: iba en su propia base. */
async function moveListeningDays(uid: string): Promise<void> {
  const DONE = `listeningMoved_${uid}`;
  if (localStorage.getItem(DONE)) return;
  const names = await indexedDB.databases().then((all) => all.map((db) => db.name));
  if (!names.includes('frame-escucha')) return void safeWrite(DONE, 1);
  {
    const days = await new Promise<(DayRecord & { owner: string })[]>((resolve, reject) => {
      const request = indexedDB.open('frame-escucha', 1);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const all = request.result.transaction('dias', 'readonly').objectStore('dias').getAll();
        all.onsuccess = () => resolve(all.result);
        all.onerror = () => reject(all.error);
        all.transaction!.oncomplete = () => request.result.close();
      };
    });
    const mine = mineOf(uid);
    await adoptOldListening(uid, days.filter((day) => mine.has(day.owner)), () => safeWrite(DONE, 1));
  }
}

/** El índice de las canciones ya descargadas. */
async function moveIndex(uid: string): Promise<void> {
  const old = await oldRead('imagen', `musicDownloaded_${uid}`);
  if (old && 'blob' in old && !fileOf('indice', 'musicDownloaded', uid)) await saveFile('indice', 'musicDownloaded', old.blob, { who: uid });
}

// ------------------------------------------------------------
// Todo
// ------------------------------------------------------------

/** Muda lo que quede de esta persona. Se puede repetir y cortar en cualquier momento. */
export async function moveOldFiles(uid: string, alive: () => boolean): Promise<void> {
  if (!nativeStore()?.ver) return; // sin el almacén del programa, todo sigue donde estaba
  if (allMoved(uid)) return clearOld(uid);
  if (!(await oldStoresExist())) return markMoved(uid);
  let whole = true;
  const step = async (what: string, work: () => Promise<void>) => {
    if (!alive()) return void (whole = false);
    await work().catch((error) => {
      whole = false;
      console.error('Sigue en la base anterior:', what, error);
    });
    await idle();
  };
  for (const [kind, id, name] of await oldThings(uid)) await step(`${kind} ${id}`, () => move(kind, id, uid, name));
  await step('escucha', () => moveListeningDays(uid));
  await step('descargas', () => moveIndex(uid));
  if (!(await moveSongs(uid, alive))) whole = false;
  // Con algo sin pasar no se cierra: se vuelve a intentar al abrir, y hasta entonces se sigue buscando en la base.
  if (whole) markMoved(uid);
}

/** Pasado un mes, la copia que la base conservaba de lo de esta persona. */
async function clearOld(uid: string): Promise<void> {
  const since = Number(safeRead<number | string>(`filesMoved_${uid}`, 0));
  if (!since || Date.now() - since < KEEP_OLD_MS || !(await oldStoresExist())) return;
  for (const [kind, id] of await oldThings(uid)) if (fileOf(kind, id, uid)) await oldDrop(kind, id);
}

/** Al eliminar una cuenta: lo que quede suyo en las bases, y nada de los demás. `uids`: ella y sus invitados. */
export async function wipeOldFiles(uids: Set<string>): Promise<void> {
  if (!(await oldStoresExist())) return;
  for (const uid of uids) for (const [kind, id] of await oldThings(uid)) await oldDrop(kind, id);
  const ownerOf = ownerForUnownedSongs('');
  for (const song of await oldSongs()) {
    if (!uids.has(song.owner ?? ownerOf(song))) continue;
    await oldDrop('cancion', song.id);
    await oldDrop('letra', song.id);
    await oldDropSong(song.id);
  }
}
