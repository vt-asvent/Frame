import type { Song } from '@/types';

// La carpeta de música que Android tenía aparte de la base del motor web, hasta la 2.0.3. En Windows no había ninguna.

/** Las fichas que solo están allí. */
export const platformSongs = async (): Promise<Song[]> => [];
/** Pasa sus audios y sus letras a la carpeta de su dueño. */
export const adoptPlatformMusic = async (_uid: string): Promise<void> => undefined;
/** Al eliminar una cuenta: lo que quede allí suyo; `null`, todo. */
export const wipePlatformMusic = async (_uids: Set<string> | null): Promise<void> => undefined;
