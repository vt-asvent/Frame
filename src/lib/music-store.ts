import { dropFile, fileOf, fileUrl, readFile, saveFile } from '@/data/files';
import { edit, stored } from '@/data/stored';
import { dataUrlToBlob } from '@/lib/data-url';
import { freeName, sameSong, songOrder } from '@/lib/library-rules';
import { together } from '@/lib/safe-storage';
import { setSongFavorite } from '@/lib/song-favorites';
import type { Song, StoredSong } from '@/types';

// ============================================================
// Una canción guardada: su ficha (en la lista `songs` de su dueño, stored.ts), su
// audio, su portada y su letra (cada uno, un archivo suyo: data/files.ts).
// ============================================================

/** Los formatos que Frame reproduce, por cómo termina su nombre. */
const AUDIO_ENDS = /\.(mp3|m4a|aac|ogg|opus|flac|wav|webm|weba)$/i;

/** El audio, entero; null si no está en este equipo. */
export const songAudio = (song: Pick<Song, 'id' | 'owner'>): Promise<Blob | null> => readFile('cancion', song.id, song.owner);
export const hasSongAudio = (song: Pick<Song, 'id' | 'owner'>): boolean => fileOf('cancion', song.id, song.owner) !== null;

/** Guarda su audio. Falla si no quedó en el disco. */
export const saveSongAudio = (song: Pick<Song, 'id' | 'owner' | 'fileName'>, audio: Blob): Promise<void> =>
  audio.size === 0
    ? Promise.reject(new Error('audio vacío'))
    : saveFile('cancion', song.id, audio, { who: song.owner, end: AUDIO_ENDS.exec(song.fileName)?.[1].toLowerCase() });

export async function saveCover(song: Pick<Song, 'id' | 'owner'>, picture: string): Promise<void> {
  const image = dataUrlToBlob(picture);
  if (image) await saveFile('portada', song.id, image, { who: song.owner });
}

/** Su audio, su portada y su letra. La ficha, antes: si se corta en medio sobra un archivo, no queda una canción muda. */
export async function dropSongFiles(id: string, who?: string | null): Promise<void> {
  await dropFile('cancion', id, who);
  await dropFile('portada', id, who);
  await dropFile('letra', id, who);
}

/** Lo que se guarda de una canción: todo menos su portada, que es un archivo. */
export const cardOf = ({ picture: _picture, ...card }: Song): StoredSong => card;

const drawn = new WeakMap<StoredSong, Song>();
/** La canción como la enseña la pantalla. Mientras no cambien su ficha ni su portada, es el mismo objeto. */
export function songOf(card: StoredSong): Song {
  const picture = (fileOf('portada', card.id, card.owner) && fileUrl('portada', card.id, card.owner)) || '';
  const last = drawn.get(card);
  if (last?.picture === picture) return last;
  const song = { ...card, picture };
  drawn.set(card, song);
  return song;
}

/**
 * Suma canciones a la biblioteca de su dueño (`uid`, si no lo dicen), con su audio ya guardado: si entretanto entró otra
 * persona, siguen siendo de quien las trajo. Devuelve cuántas ya estaban. Falla si no caben.
 */
export async function addToLibrary(uid: string, arrived: Song[]): Promise<number> {
  let known = 0;
  for (const owner of new Set(arrived.map((song) => song.owner ?? uid))) {
    const now = stored(owner, 'songs');
    const have = new Set(now.map((s) => s.id));
    const fresh: Song[] = [];
    let next = now.reduce((max, s) => Math.max(max, s.seq ?? -1), -1) + 1;
    for (const song of arrived.filter((s) => (s.owner ?? uid) === owner)) {
      const all = [...now, ...fresh];
      if (have.has(song.id) || all.some((s) => s.fileName === song.fileName && sameSong(s, song))) {
        known++;
        continue;
      }
      // El mismo nombre en otra canción: entra, con el suyo.
      fresh.push({ ...song, fileName: freeName(song.fileName, new Set(all.map((s) => s.fileName))), seq: song.seq ?? next++, owner });
    }
    // La portada antes que la ficha; sin sitio para ella, la canción entra igual (el aviso ya salió).
    for (const song of fresh) if (song.picture) await saveCover(song, song.picture).catch(() => undefined);
    const saved = together(() => {
      edit(owner, 'songs', (list) => [...list, ...fresh.filter((s) => !list.some((o) => o.id === s.id)).map(cardOf)].sort(songOrder));
      // El corazón lo dice la lista que viaja: sin apuntarlo ahí, al momento lo perdería.
      for (const song of fresh) if (song.isFavorite) setSongFavorite(owner, song, true);
    });
    if (!saved) throw new Error('sin espacio');
  }
  return known;
}

export const songsOf = (uid: string): Song[] => stored(uid, 'songs').map(songOf);
