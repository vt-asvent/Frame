import { IS_ANDROID } from '@/lib/platform';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listSongFileIds } from '@/lib/music-db';
import { getSongAudio, hasNativeAudio, loadNativeMusic, NATIVE_MUSIC, nativeMusicRead, storeSongAudio } from '@/lib/music-store';
import type { Song } from '@/types';

// ============================================================
// Wire: lo que el relevo pide a ESTE equipo (1.9.6).
//
// `relay.ts`, `drive.ts` y `plan.ts` son los mismos en Windows y en Android.
// Lo único que cambia de una plataforma a otra vive aquí: dónde está el audio
// de una canción, cómo se llama el equipo y dónde se guarda cifrada la llave
// de Drive. En Windows: IndexedDB, el nombre del equipo y DPAPI.
// ============================================================

/** El audio de una canción de la biblioteca (undefined: sus bytes no están aquí). */
export const readSongFile = (song: Song): Promise<Blob | undefined> => getSongAudio(song.id);

/** De estas canciones, las que tienen su audio en este equipo (la ficha sola no cuenta). */
export async function audioPresent(songs: Song[]): Promise<Set<string>> {
  await loadNativeMusic();
  // No se pudo leer la carpeta propia: no se sabe qué hay (el relevo lo toma por «todo está»).
  if (NATIVE_MUSIC && !nativeMusicRead()) throw new Error('carpeta de música sin leer');
  // Lo anterior a la 1.0.10 puede seguir en el motor web hasta que pase a la carpeta propia.
  const legacy = await listSongFileIds().catch(() => new Set<string>());
  return new Set(songs.filter((song) => hasNativeAudio(song.id) || legacy.has(song.id)).map((song) => song.id));
}

/** Guarda el audio de una canción que llegó de otro equipo. Lanza si no cabe. */
export const storeSongFile = (song: Song, file: File): Promise<void> => storeSongAudio(song, file);

/** Cómo se presenta este equipo a los demás la primera vez (el usuario puede cambiarlo). */
export const thisDeviceName = (): Promise<string> =>
  isTauri() ? invoke<string>('ext_device_name').catch(() => (IS_ANDROID ? 'Android' : 'Windows')) : Promise.resolve('Navegador');

export const setSecret = (ext: string, name: string, value: string): Promise<void> => invoke('ext_secret_set', { ext, name, value });

export const getSecret = (ext: string, name: string): Promise<string | null> =>
  isTauri() ? invoke<string | null>('ext_secret_get', { ext, name }).catch(() => null) : Promise.resolve(null);

export const deleteSecret = (ext: string, name: string): Promise<void> =>
  isTauri() ? invoke<void>('ext_secret_delete', { ext, name }).catch(() => undefined) : Promise.resolve();
