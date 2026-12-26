import { IS_ANDROID } from '@/lib/platform';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { fileIds } from '@/data/files';
import { dropSongFiles, saveSongAudio, songAudio } from '@/lib/music-store';
import type { Song } from '@/types';

// ============================================================
// Wire: lo que el relevo pide a ESTE equipo (1.9.6).
//
// `relay.ts`, `drive.ts` y `plan.ts` son los mismos en Windows y en Android.
// Lo único que cambia de una plataforma a otra vive aquí: cómo se llama el
// equipo y dónde se guarda cifrada la llave de Drive (en Windows, DPAPI).
// ============================================================

/** El audio de una canción de la biblioteca (undefined: sus bytes no están aquí). */
export const readSongFile = (song: Song): Promise<Blob | null> => songAudio(song);

/** De estas canciones, las que tienen su audio en este equipo (la ficha sola no cuenta). */
export async function audioPresent(uid: string, songs: Song[]): Promise<Set<string>> {
  const here = await fileIds('cancion', uid);
  return new Set(songs.filter((song) => here.has(song.id)).map((song) => song.id));
}

/** Guarda el audio de una canción que llegó de otro equipo. Lanza si no cabe. */
export const storeSongFile = (song: Song, file: Blob): Promise<void> => saveSongAudio(song, file);

/** Su audio, su portada y su letra, si al final no entró. */
export const dropSongFile = (id: string, uid: string): Promise<void> => dropSongFiles(id, uid);

/** ¿La red de ahora se paga por lo que se gasta (los datos del celular)? */
export const onMeteredNetwork = (): Promise<boolean> => (IS_ANDROID ? invoke<boolean>('network_metered').catch(() => false) : Promise.resolve(false));

/** Cómo se presenta este equipo a los demás la primera vez (el usuario puede cambiarlo). */
export const thisDeviceName = (): Promise<string> =>
  isTauri() ? invoke<string>('ext_device_name').catch(() => (IS_ANDROID ? 'Android' : 'Windows')) : Promise.resolve('Navegador');

export const setSecret = (ext: string, name: string, value: string): Promise<void> => invoke('ext_secret_set', { ext, name, value });

export const getSecret = (ext: string, name: string): Promise<string | null> =>
  isTauri() ? invoke<string | null>('ext_secret_get', { ext, name }).catch(() => null) : Promise.resolve(null);

export const deleteSecret = (ext: string, name: string): Promise<void> =>
  isTauri() ? invoke<void>('ext_secret_delete', { ext, name }).catch(() => undefined) : Promise.resolve();
