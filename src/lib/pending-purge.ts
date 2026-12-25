import { deleteAttachment } from '@/lib/file-handles';
import { forgetLyrics } from '@/lib/lyrics';
import { deleteImage, deleteSongFileFromDB, deleteSongMetadata } from '@/lib/music-db';

// ============================================================
// Lo que un borrado no puede devolver: archivos, imágenes y audios.
//
// El borrado se guarda en el acto; esto espera a que ya no quepa «Deshacer» y
// queda anotado en el disco: si Frame se cierra antes, se termina al abrir. Sin
// la nota, el archivo se quedaría en el equipo para siempre. No viaja.
// ============================================================

export interface Leftovers {
  files?: string[];
  images?: string[];
  songs?: string[];
}
type Kind = keyof Leftovers;
const KINDS: Kind[] = ['files', 'images', 'songs'];
const keyOf = (uid: string) => `pendingPurge_${uid}`;

function read(uid: string): Leftovers {
  try {
    return (JSON.parse(localStorage.getItem(keyOf(uid)) ?? '{}') as Leftovers | null) ?? {};
  } catch {
    return {};
  }
}

function edit(uid: string, change: (now: string[], kind: Kind) => string[]): void {
  const now = read(uid);
  const next: Leftovers = {};
  for (const kind of KINDS) {
    const list = change(now[kind] ?? [], kind);
    if (list.length > 0) next[kind] = list;
  }
  try {
    if (Object.keys(next).length > 0) localStorage.setItem(keyOf(uid), JSON.stringify(next));
    else localStorage.removeItem(keyOf(uid));
  } catch {
    /* sin espacio: si Frame se cerrara justo ahora, sobraría un archivo */
  }
}

export const notePurge = (uid: string, more: Leftovers): void =>
  edit(uid, (now, kind) => [...new Set([...now, ...(more[kind] ?? [])])]);
export const cancelPurge = (uid: string, back: Leftovers): void =>
  edit(uid, (now, kind) => now.filter((id) => !back[kind]?.includes(id)));

/** Borra de verdad. Sin `what`, todo lo anotado: así se llama al abrir el perfil. */
export async function runPurge(uid: string, what: Leftovers = read(uid)): Promise<void> {
  const done: Required<Leftovers> = { files: [], images: [], songs: [] };
  const remove: Record<Kind, (id: string) => Promise<unknown>> = {
    files: deleteAttachment,
    images: (key) => deleteImage(key),
    // La ficha antes que el audio: si se corta en medio sobra un audio, no una canción muda.
    songs: async (id) => {
      await deleteSongMetadata(id); // Android: `await removeSongEverywhere(id)` en lugar de estas dos
      await deleteSongFileFromDB(id);
      await forgetLyrics(id);
    },
  };
  for (const kind of KINDS) {
    for (const id of what[kind] ?? []) {
      try {
        await remove[kind](id);
        done[kind].push(id);
      } catch (error) {
        console.error('No se pudo borrar del todo; se reintenta al abrir', id, error);
      }
    }
  }
  cancelPurge(uid, done);
}
