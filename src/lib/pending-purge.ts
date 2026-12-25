import { dropFile } from '@/data/files';
import { deleteImage } from '@/data/images';
import { dropSongFiles } from '@/lib/music-store';
import { attachmentsOf } from '@/lib/profile-scope';
import { safeRemove, safeWrite } from '@/lib/safe-storage';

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
  if (Object.keys(next).length > 0) safeWrite(keyOf(uid), next);
  else safeRemove(keyOf(uid));
}

export const notePurge = (uid: string, more: Leftovers): void =>
  edit(uid, (now, kind) => [...new Set([...now, ...(more[kind] ?? [])])]);
export const cancelPurge = (uid: string, back: Leftovers): void =>
  edit(uid, (now, kind) => now.filter((id) => !back[kind]?.includes(id)));

/** Borra de verdad. Sin `what`, todo lo anotado: así se llama al abrir el perfil. */
export async function runPurge(uid: string, what: Leftovers = read(uid)): Promise<void> {
  const done: Required<Leftovers> = { files: [], images: [], songs: [] };
  const remove: Record<Kind, (id: string) => Promise<unknown>> = {
    files: async (id) => (attachmentsOf(uid).has(id) ? undefined : dropFile('adjunto', id, uid)), // otro lo sigue nombrando
    // El archivo de un recurso iba con las imágenes, y así se anota.
    images: (key) => (key.startsWith('noteFile_') ? dropFile('documento', key.slice(9), uid) : deleteImage(key, { who: uid })),
    songs: (id) => dropSongFiles(id, uid),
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
