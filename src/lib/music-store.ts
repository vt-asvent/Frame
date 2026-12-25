import { dropFile, fileOf, fileUrl, readFile, saveFile } from '@/data/files';
import { stored } from '@/data/stored';
import { dataUrlToBlob } from '@/lib/data-url';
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

export const songsOf = (uid: string): Song[] => stored(uid, 'songs').map(songOf);
