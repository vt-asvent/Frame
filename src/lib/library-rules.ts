import { songKey } from '@/lib/song-keys';
import type { StoredSong } from '@/types';

// Lo que hace que dos canciones de la biblioteca sean la misma, y cómo se ordenan.

/** Por llegada y, a igualdad, por nombre de archivo. */
export const songOrder = (a: StoredSong, b: StoredSong): number =>
  (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER) || a.fileName.localeCompare(b.fileName, 'es');

/** La MISMA canción: mismo título y artista, y dura lo mismo. Compartir el nombre del archivo no basta («Track 01.mp3»). */
export const sameSong = (a: StoredSong, b: StoredSong): boolean =>
  songKey(a) === songKey(b) && !!a.duration && !!b.duration && Math.abs(a.duration - b.duration) < 2;

/** Un nombre de archivo que no esté cogido: «Intro (2).mp3». */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const [, base, ext] = /^(.*?)(\.[^.]*)?$/.exec(name)!;
  for (let n = 2; ; n++) if (!taken.has(`${base} (${n})${ext ?? ''}`)) return `${base} (${n})${ext ?? ''}`;
}
