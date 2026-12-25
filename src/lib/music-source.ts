import { invoke } from '@tauri-apps/api/core';
import { markFileSaved, storedName } from '@/data/files';
import type { Song } from '@/types';

// De dónde salen los archivos al importar música. En Windows, del explorador; en Android, de su selector (su capa).

export interface PickedFile {
  /** Dónde está: una ruta de Windows o una dirección de Android. */
  at: string;
  /** Ruta relativa dentro de lo elegido («Portadas/x.jpg»). */
  rel: string;
  name: string;
  size: number;
  /** Android lo sabe aunque el nombre no lo diga. */
  mime?: string;
}

export interface PickedSource {
  kind: 'folder' | 'files';
  name: string;
  files: PickedFile[];
  /** Android: el permiso de la carpeta, para soltarlo al terminar. */
  tree?: string;
}

/** Abre el explorador. null si se canceló. */
export async function pickMusic(folder: boolean): Promise<PickedSource | null> {
  const picked = await invoke<{ kind: 'folder' | 'files'; name: string; files: (Omit<PickedFile, 'at'> & { path: string })[] } | null>('music_pick', { folder });
  return picked && { ...picked, files: picked.files.map(({ path, ...file }) => ({ ...file, at: path })) };
}

/** Al terminar, lo elegido deja de poder leerse. */
export const releasePickedMusic = (_source?: PickedSource | null): Promise<void> => invoke<void>('music_pick_release').catch(() => undefined);

export const readPicked = (file: PickedFile, max?: number): Promise<ArrayBuffer> => invoke<ArrayBuffer>('music_read', { path: file.at, max: max ?? null });

/** Copia un audio elegido a la carpeta de su dueño. Lo hace el programa: sus bytes no pasan por la página. */
export async function bringAudio(file: PickedFile, song: Song, end: string): Promise<void> {
  const to = storedName('cancion', song.id, end, song.owner!);
  const size = await invoke<number>('music_import', { path: file.at, to });
  markFileSaved(to, size);
}

/** Android congela la app con la pantalla apagada; Windows, no. */
export const keepScreenOn = (_on: boolean): void => undefined;
