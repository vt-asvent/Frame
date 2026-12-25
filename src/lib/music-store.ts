import type { Song } from '@/types';
import { addSongFileToDB, deleteSongFileFromDB, deleteSongMetadata, getSongFileFromDB, listSongFileIds, saveSongMetadata } from '@/lib/music-db';
import { safeRead, safeRemove, safeWrite } from '@/lib/safe-storage';

// Dónde vive el audio de las canciones. En Windows, en la base de Frame
// (music-db.ts). En Android, en su carpeta propia: el sistema puede vaciar el
// almacén del motor web, y allí este archivo es otro.

export const getSongAudio = (id: string): Promise<File | undefined> => getSongFileFromDB(id);
export const storeSongAudio = (song: Song, file: File): Promise<void> => addSongFileToDB(song.id, file);
export const persistSong = (song: Song): Promise<void> => saveSongMetadata(song);

/** Fuera su ficha y su audio. La ficha antes: si se corta en medio sobra un audio, no queda una canción muda. */
export async function removeSongEverywhere(id: string): Promise<void> {
  await deleteSongMetadata(id);
  await deleteSongFileFromDB(id);
}

const LOOSE_KEY = 'songOrphans';
/**
 * Audios sin ficha de nadie (`known`: las fichas de todos los perfiles): restos de una importación cortada, que ocuparían
 * para siempre sin verse. Se borran la SEGUNDA vez que se encuentran al abrir: la primera, alguien podría estar guardándolos.
 */
export async function sweepOrphanAudio(known: ReadonlySet<string>): Promise<void> {
  const loose = [...(await listSongFileIds())].filter((id) => !known.has(id));
  const seen = new Set(safeRead<string[]>(LOOSE_KEY, []));
  for (const id of loose) if (seen.has(id)) await deleteSongFileFromDB(id);
  const fresh = loose.filter((id) => !seen.has(id));
  if (fresh.length > 0) safeWrite(LOOSE_KEY, fresh);
  else safeRemove(LOOSE_KEY);
}

/** Lo que Android guarda aparte de esta base; aquí no hay nada más. */
export const NATIVE_MUSIC: boolean = false;
export const loadNativeMusic = async (): Promise<void> => undefined;
export const nativeMusicRead = (): boolean => true;
export const hasNativeAudio = (_id: string): boolean => false;
export const restoreNativeSongs = async (_known: Song[]): Promise<Song[]> => [];
export const migrateBlobsToNative = async (_songs: Song[], _shouldStop: () => boolean): Promise<number> => 0;
/** El «001 - » de los nombres solo lo dejaron las exportaciones antiguas de Android. */
export const EXPORT_NUMBER_PREFIX = /(?!)/;
export const withoutExportNumber = (name: string): string => name;
export const wipeNativeMusic = async (): Promise<void> => undefined;
export const mirrorLyrics = (_songId: string, _json: string): void => undefined;
export const readMirroredLyrics = async (_songId: string): Promise<string> => '';
export const forgetMirroredLyrics = (_songId: string): void => undefined;
