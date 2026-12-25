import type { FileKind } from '@/data/files';
import { dataUrlToBlob, blobToDataUrl } from '@/lib/data-url';
import type { Song } from '@/types';

// ============================================================
// Donde Frame guardaba lo que pesa hasta la 2.0.3: las bases del motor web.
//
// El sistema las puede vaciar cuando falta sitio, enteras y sin avisar, y lo de
// todas las personas del equipo iba junto. Ahora cada cosa es un archivo en la
// carpeta de su dueño (files.ts) y esto solo sirve para mudar lo que quede. Y
// para seguir funcionando si el almacén del programa no se pudo abrir.
// ============================================================

const MUSIC_DB = 'AetherMusicDB';
const SONGS = 'song_metadata';
const HANDLES_DB = 'FrameFileHandles';
const HANDLES = 'handles';

/** Dónde estaba cada clase, y con qué clave. Las fotos y los textos sueltos compartían sitio. Lo que no está aquí no tiene pasado. */
const PLACE: Partial<Record<FileKind, { db: string; store: string; prefix: string }>> = {
  cancion: { db: MUSIC_DB, store: 'song_files', prefix: '' },
  portada: { db: MUSIC_DB, store: 'app_images', prefix: 'songCover_' },
  letra: { db: MUSIC_DB, store: 'app_images', prefix: 'lyrics_' },
  grabacion: { db: MUSIC_DB, store: 'recording_files', prefix: '' },
  imagen: { db: MUSIC_DB, store: 'app_images', prefix: '' },
  documento: { db: MUSIC_DB, store: 'app_images', prefix: 'noteFile_' },
  adjunto: { db: HANDLES_DB, store: HANDLES, prefix: 'taskFile_' },
};

const SCHEMA: Record<string, { version: number; stores: [name: string, key: string][] }> = {
  [MUSIC_DB]: { version: 4, stores: [[SONGS, 'id'], ['song_files', 'id'], ['app_images', 'key'], ['recording_files', 'id']] },
  [HANDLES_DB]: { version: 1, stores: [[HANDLES, 'key']] },
};

/** ¿Existe todavía? Preguntar por una base que no está la crearía. */
const existing = new Map<string, Promise<boolean>>();
const exists = (name: string): Promise<boolean> => {
  const known = existing.get(name);
  if (known) return known;
  const asking = indexedDB.databases().then((all) => all.some((db) => db.name === name), () => true);
  existing.set(name, asking);
  return asking;
};
export const oldStoresExist = async (): Promise<boolean> => (await exists(MUSIC_DB)) || (await exists(HANDLES_DB));

const open = new Map<string, Promise<IDBDatabase>>();
function database(name: string): Promise<IDBDatabase> {
  const ready = open.get(name);
  if (ready) return ready;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name, SCHEMA[name].version);
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const [store, keyPath] of SCHEMA[name].stores) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath });
    };
    request.onsuccess = () => {
      const forget = () => open.delete(name);
      request.result.onclose = forget;
      // Alguien quiere borrarla: se suelta.
      request.result.onversionchange = () => {
        request.result.close();
        forget();
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  open.set(name, opening);
  opening.catch(() => open.delete(name));
  return opening;
}

/**
 * Una operación; nada, si la base ya no existe (solo guardar la crea). Escribir termina cuando el motor lo dio por
 * COMPROMETIDO: con el disco lleno, el éxito llega antes y luego lo anula.
 */
async function run<T>(name: string, store: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>, creating = false): Promise<T | undefined> {
  if (creating) existing.set(name, Promise.resolve(true));
  else if (!(await exists(name))) return undefined;
  const db = await database(name);
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = work(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new DOMException('IndexedDB', 'AbortError'));
  });
}

export interface OldFile {
  blob: Blob;
  /** Cuándo cambió (ms); 0 si no se sabe. */
  at: number;
  /** De qué receta de la galería salió. */
  recipe?: string;
  name?: string;
}

/** Un archivo enlazado al de la persona, que solo el motor web sabía dónde está. */
export interface OldLink {
  handle: FileSystemFileHandle;
}

interface OldRow {
  file?: Blob;
  blob?: Blob;
  dataUrl?: string;
  at?: number;
  recipe?: string;
  handle?: FileSystemFileHandle;
  fileName?: string;
  lastModified?: number;
  title?: string;
}

export async function oldRead(kind: FileKind, id: string): Promise<OldFile | OldLink | null> {
  const place = PLACE[kind];
  if (!place) return null;
  let row = (await run(place.db, place.store, 'readonly', (s) => s.get(place.prefix + id))) as OldRow | undefined;
  // La portada iba dentro de la ficha de la canción.
  if (!row && kind === 'portada') row = { dataUrl: ((await run(MUSIC_DB, SONGS, 'readonly', (s) => s.get(id))) as Song | undefined)?.picture };
  if (row?.handle) return { handle: row.handle };
  // Las letras y los índices iban como texto suelto en el sitio de las fotos.
  const blob = row?.file ?? row?.blob ?? (row?.dataUrl ? (dataUrlToBlob(row.dataUrl) ?? new Blob([row.dataUrl], { type: 'application/json' })) : null);
  if (!row || !blob) return null;
  return { blob, at: row.at ?? row.lastModified ?? 0, recipe: row.recipe, name: row.fileName };
}

export async function oldWrite(kind: FileKind, id: string, file: OldFile): Promise<void> {
  const { db, store, prefix } = PLACE[kind] ?? { db: MUSIC_DB, store: 'app_images', prefix: `${kind}_` };
  const key = prefix + id;
  const row =
    store === 'song_files' ? { id: key, file: file.blob }
    : store === 'recording_files' ? { id: key, blob: file.blob }
    : store === HANDLES ? { key, kind: 'copy', blob: file.blob, fileName: file.name ?? '', lastModified: file.at }
    : { key, dataUrl: file.blob.type === 'application/json' ? await file.blob.text() : await blobToDataUrl(file.blob), at: file.at, ...(file.recipe ? { recipe: file.recipe } : {}) };
  await run(db, store, 'readwrite', (s) => s.put(row), true);
}

export async function oldDrop(kind: FileKind, id: string): Promise<void> {
  const place = PLACE[kind];
  if (place) await run(place.db, place.store, 'readwrite', (s) => s.delete(place.prefix + id));
}

/** Los que hay, sin leerlos. Las fotos son lo que queda de su sitio al quitar letras, documentos y portadas. */
export async function oldIds(kind: FileKind): Promise<string[]> {
  if (!PLACE[kind]) return [];
  const { db, store, prefix } = PLACE[kind];
  const keys = ((await run(db, store, 'readonly', (s) => s.getAllKeys())) ?? []).map(String);
  if (prefix) return keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
  return kind === 'imagen' ? keys.filter((key) => !/^(songCover|lyrics|noteFile)_/.test(key)) : keys;
}

// --- Las fichas de las canciones, que iban con su audio ---

export const oldSongs = async (): Promise<Song[]> => (await run(MUSIC_DB, SONGS, 'readonly', (s) => s.getAll() as IDBRequest<Song[]>)) ?? [];
export const oldSaveSong = (song: Song): Promise<unknown> => run(MUSIC_DB, SONGS, 'readwrite', (s) => s.put(song), true);
export const oldDropSong = (id: string): Promise<unknown> => run(MUSIC_DB, SONGS, 'readwrite', (s) => s.delete(id));

/** Una operación en una base que tenía lo suyo aparte. Nada, si no existe. */
async function runLoose<T>(name: string, store: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  if (!(await exists(name))) return undefined;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(name);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const request = work(tx.objectStore(store));
      tx.oncomplete = () => resolve(request?.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
export const oldRows = async <T,>(name: string, store: string): Promise<T[]> => (await runLoose(name, store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>)) ?? [];
export const oldDropRows = (name: string, store: string, keys: IDBValidKey[]): Promise<unknown> => runLoose(name, store, 'readwrite', (s) => keys.forEach((key) => s.delete(key)));

/** Nadie de este equipo las necesita ya. Los enlaces a archivos de la persona no caducan: su base se queda con ellos. */
export async function dropOldStores(): Promise<void> {
  const rows = await oldRows<OldRow & { key: string }>(HANDLES_DB, HANDLES);
  const copies = rows.filter((row) => !row.handle);
  const linked = copies.length < rows.length;
  if (linked && copies.length > 0) await oldDropRows(HANDLES_DB, HANDLES, copies.map((row) => row.key));
  for (const name of [MUSIC_DB, ...(linked ? [] : [HANDLES_DB]), 'frame-escucha', 'FrameRecordingDraft']) {
    (await open.get(name)?.catch(() => null))?.close();
    open.delete(name);
    await new Promise<void>((resolve) => {
      const request = indexedDB.deleteDatabase(name);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    });
    existing.set(name, Promise.resolve(false));
  }
}
