import { fileOf } from '@/data/files';
import { stored } from '@/data/stored';
import { probeAudio } from '@/lib/audio-probe';
import { readAudioTags, type AudioTags } from '@/lib/audio-tags';
import { shrinkCover } from '@/lib/cover-shrink';
import { blobToDataUrl } from '@/lib/data-url';
import { UNKNOWN_ARTIST } from '@/lib/enum-labels';
import { decimalText, tr } from '@/lib/i18n';
import { sameSong } from '@/lib/library-rules';
import {
  betterLyrics,
  decodeTextFile,
  importLyrics,
  lyricsFromLines,
  lyricsFromText,
  storedLyrics,
  type SongLyrics,
} from '@/lib/lyrics';
import { AUDIO_EXTENSIONS, baseName, companionFinder, dirName } from '@/lib/music-match';
import { bringAudio, pickMusic, readPicked, releasePickedMusic, type PickedFile, type PickedSource } from '@/lib/music-source';
import { dropSongFiles, hasSongAudio, saveSongAudio, songAudio } from '@/lib/music-store';
import { IS_ANDROID } from '@/lib/platform';
import { foldName, resolveSongName, withoutTrack } from '@/lib/song-names';
import type { Song } from '@/types';

export { keepScreenOn, type PickedSource } from '@/lib/music-source';

// ============================================================
// «Importar» (Música): canciones o carpetas que el usuario ya tiene.
//
// 1.6.7 (Diego): Frame no descarga nada —ni canciones, ni portadas, ni
// letras—; reproduce, y muy bien, los archivos del usuario. Por eso aquí se
// pone todo el cuidado:
//   · Formatos: MP3, M4A, AAC, OGG, Opus, FLAC, WAV y WebM, reconocidos por
//     su contenido (audio-tags.ts). Lo que no puede sonar en Frame (WMA,
//     AIFF, ALAC…, o un archivo dañado) no entra y se dice por qué.
//   · Nombres: etiquetas limpias o, si faltan o son basura, el nombre del
//     archivo leído con cabeza (song-names.ts), ayudado por los artistas que
//     ya hay en la biblioteca.
//   · Portada: la incrustada; si no, una imagen con el nombre de la canción
//     (en su carpeta o en una «Portadas», «Covers»… cercana); si no, la de su
//     carpeta («cover», «folder», «front»…) o la de una carpeta superior.
//   · Letra: un .lrc con su nombre (en su carpeta o en una «Letras»,
//     «Lyrics»… cercana; ver music-match.ts), la sincronizada de las
//     etiquetas, la de texto de las etiquetas o un .txt con su nombre; con
//     tiempos gana a sin tiempos. Los textos se leen en UTF-8, UTF-16 o
//     Windows-1252.
//   · Duración real de cada canción (para los totales de las playlists).
//   · Sin duplicados: la misma canción es la que tiene el mismo título, el
//     mismo artista y dura lo mismo, se llame como se llame su archivo. Dos
//     distintas con el mismo nombre («01 - Intro.mp3» de dos discos) entran las
//     dos, aunque lleguen en días distintos: la segunda cambia de nombre.
//
// Una carpeta creada por «Exportar música» de versiones anteriores de Frame
// trae su índice (frame-musica.json): de él salen el orden, los nombres, las
// favoritas, las letras y las playlists.
//
// Cada audio se COPIA dentro de Frame, de archivo a archivo: la biblioteca
// sigue funcionando aunque después se borre o se mueva la carpeta original. Las
// etiquetas y la prueba de sonido se hacen sobre la copia; si la canción no
// entra, la copia se borra.
// ============================================================

/** Índice de una carpeta exportada por Frame (versiones hasta la 1.6.0). */
const EXPORT_MANIFEST = 'frame-musica.json';

interface ManifestSong {
  id: string;
  title: string;
  artist: string;
  album: string;
  isFavorite: boolean;
  order: number;
  file: string;
  originalFileName: string;
  cover: string | null;
  lyrics: SongLyrics | null;
  picture?: string;
}

interface Manifest {
  app: 'Frame';
  kind: 'music';
  songs: ManifestSong[];
  playlists?: { name: string; songIds: string[] }[];
}

/** Audio que el motor de Frame no reproduce, por su extensión. */
const UNSUPPORTED_FORMATS: Record<string, string> = {
  wma: 'WMA',
  aif: 'AIFF',
  aiff: 'AIFF',
  aifc: 'AIFF',
  ape: 'APE',
  wv: 'WavPack',
  tta: 'TTA',
  dsf: 'DSD',
  dff: 'DSD',
  amr: 'AMR',
  ac3: 'AC-3',
  dts: 'DTS',
  mka: 'MKA',
  mid: 'MIDI',
  midi: 'MIDI',
};
/** Por encima, la canción no se importa. */
const MAX_AUDIO_BYTES = 1024 * 1024 * 1024;

const extensionOf = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
const joinPath = (dir: string, path: string) => (dir ? `${dir}/${path}` : path);
/** Sin el «001 - » con que numeraba sus archivos «Exportar música». */
/** Frame exportaba con su número delante («0012 - Canción.mp3»). El que es parte del título se queda («505 - Arctic Monkeys»). */
const withoutExportNumber = (name: string) => {
  const base = baseName(name);
  return withoutTrack(base.replace(/^\s*0\d{3}\s+-\s+/, '')) + name.slice(base.length);
};

const isAudio = (file: PickedFile) =>
  AUDIO_EXTENSIONS.test(file.name) || (!!file.mime?.startsWith('audio/') && !UNSUPPORTED_FORMATS[extensionOf(file.name)]);
/** Cómo se guarda: los audiolibros (.m4b) son AAC en MP4 y los .oga, Ogg. Sin extensión en el nombre, la de su tipo. */
function audioEnd(file: PickedFile): string {
  const end = AUDIO_EXTENSIONS.test(file.name) ? extensionOf(file.name) : (/(mp4|m4a|aac|ogg|flac|wav|webm)/.exec(file.mime ?? '')?.[1] ?? 'mp3');
  return { oga: 'ogg', m4b: 'm4a', mp4: 'm4a', aac: 'aac' }[end] ?? end;
}

// ------------------------------------------------------------
// Elegir
// ------------------------------------------------------------

let chosen: PickedSource | null = null;

/** Lo elegido deja de poder leerse. */
export async function dropChosen(): Promise<void> {
  const last = chosen;
  chosen = null;
  if (last) await releasePickedMusic(last);
}

/**
 * Abre el selector. null si se canceló. Lo de la vez anterior se suelta ANTES: Windows guarda un solo permiso, y soltarlo después
 * quitaba el de ahora (de la 2.0.4 a la 2.0.8 no entraba ninguna canción del disco).
 */
export async function chooseMusic(folder: boolean): Promise<PickedSource | null> {
  await dropChosen();
  return (chosen = await pickMusic(folder));
}

// ------------------------------------------------------------
// Lectura
// ------------------------------------------------------------

// Archivos que no están en una carpeta elegida sino que llegan ya leídos: lo
// que entrega un programa de descargas al terminar (1.8.1). Se importan como
// cualquier otro, con las mismas reglas, sin abrir el explorador.
const MEMORY_PREFIX = 'memoria:';
const memoryFiles = new Map<string, Blob>();

export function memorySource(name: string, files: { name: string; bytes: ArrayBuffer }[]): PickedSource {
  return {
    kind: 'files',
    name,
    files: files.map((file) => {
      const at = MEMORY_PREFIX + crypto.randomUUID();
      memoryFiles.set(at, new Blob([file.bytes], { type: 'audio/mpeg' }));
      return { at, rel: file.name, name: file.name, size: file.bytes.byteLength };
    }),
  };
}

/** Al terminar, sus bytes se sueltan. */
export function releaseMemorySource(source: PickedSource): void {
  for (const file of source.files) memoryFiles.delete(file.at);
}

const readBytes = (file: PickedFile, max?: number): Promise<ArrayBuffer> => memoryFiles.get(file.at)?.slice(0, max).arrayBuffer() ?? readPicked(file, max);

const readText = async (file: PickedFile): Promise<string> =>
  decodeTextFile(new Uint8Array(await readBytes(file, 8 * 1024 * 1024)));

async function imageFileDataUrl(file: PickedFile): Promise<string> {
  if (file.size > 12 * 1024 * 1024) return '';
  const ext = extensionOf(file.name);
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'bmp' ? 'image/bmp' : ext === 'gif' ? 'image/gif' : 'image/jpeg';
  return shrinkCover(await blobToDataUrl(new Blob([await readBytes(file)], { type: mime })));
}

// ------------------------------------------------------------
// Plan: qué entra, sin tocar todavía la biblioteca
// ------------------------------------------------------------

interface ImportEntry {
  song: Song;
  /** En una carpeta exportada, el id que tenía: solo para sus playlists. Aquí lleva uno nuevo, porque con aquel otro dispositivo puede
   *  tener la misma canción, o haberla borrado. */
  origin?: string;
  audio: PickedFile;
  /** Cómo termina su archivo. */
  end: string;
  /** Letra del índice de una exportación. */
  lyrics: SongLyrics | null;
  lrc?: PickedFile;
  txt?: PickedFile;
  /** Imagen con el mismo nombre que la canción. */
  cover?: PickedFile;
  /** Portada de su carpeta. */
  folderCover?: PickedFile;
  /** Sin índice: título, artista, portada y letra salen de las etiquetas. */
  readTags: boolean;
}

export interface MusicImportPlan {
  source: PickedSource;
  fromManifest: boolean;
  entries: ImportEntry[];
  /** Canciones que ya estaban (id de origen → id en Frame). */
  existing: Map<string, string>;
  /** Letras del índice para canciones que ya estaban. */
  existingLyrics: { id: string; lyrics: SongLyrics }[];
  /** Canciones del índice cuyo audio no está en la carpeta. */
  missing: string[];
  /** Con los ids de origen: al acabar se sabe cuál es cada una aquí. */
  playlists: { name: string; songIds: string[] }[];
  /** Bytes de audio que se van a copiar. */
  bytes: number;
  /** Audios en formatos que Frame no reproduce: se quedan fuera. */
  unsupported: { name: string; format: string }[];
  /** Canciones que traen su letra en un archivo aparte (.lrc o .txt). */
  lyricFiles: number;
}

/** Lee lo elegido y decide qué entra, sin tocar todavía la biblioteca. */
export async function planMusicImport(source: PickedSource, library: Song[]): Promise<MusicImportPlan> {
  const byRel = new Map(source.files.map((file) => [file.rel, file]));
  const byName = new Map<string, PickedFile>();
  for (const file of source.files) if (!byName.has(file.name)) byName.set(file.name, file);
  const byId = new Map(library.map((song) => [song.id, song]));
  const byFileName = new Map<string, Song>();
  for (const song of library) byFileName.set(song.fileName.toLowerCase(), song);
  /** El mismo archivo que ya entró: se llama igual y mide lo mismo. Con el mismo nombre y otra medida puede ser otra canción: se mira al importarla. */
  const alreadyIn = (names: string[], audio: PickedFile): Song | undefined =>
    names.map((name) => byFileName.get(name.toLowerCase())).find((song) => song && fileOf('cancion', song.id, song.owner)?.size === audio.size);

  const plan: MusicImportPlan = {
    source,
    fromManifest: false,
    entries: [],
    existing: new Map(),
    existingLyrics: [],
    missing: [],
    playlists: [],
    bytes: 0,
    unsupported: [],
    lyricFiles: 0,
  };

  for (const file of source.files) {
    const format = UNSUPPORTED_FORMATS[extensionOf(file.name)];
    if (format) plan.unsupported.push({ name: file.name, format });
  }

  // El índice más cercano a la raíz de lo elegido.
  const manifestFile = source.files
    .filter((file) => file.name === EXPORT_MANIFEST)
    .sort((a, b) => a.rel.split('/').length - b.rel.split('/').length)[0];
  let manifest: Manifest | null = null;
  if (manifestFile) {
    try {
      const parsed = JSON.parse(await readText(manifestFile)) as Manifest;
      if (parsed?.app === 'Frame' && parsed.kind === 'music' && Array.isArray(parsed.songs)) manifest = parsed;
    } catch {
      manifest = null;
    }
  }

  // Compañeros de cada audio: su .lrc, su .txt, su portada y la de su carpeta,
  // estén en su carpeta o en subcarpetas de letras y portadas (music-match.ts).
  const companions = companionFinder(source.files);

  /** Audios ya cubiertos por el índice: el resto entra por sus etiquetas. */
  const covered = new Set<string>();
  const taken = new Set<string>();
  if (manifest && manifestFile) {
    plan.fromManifest = true;
    const base = dirName(manifestFile.rel);
    for (const entry of [...manifest.songs].sort((a, b) => a.order - b.order)) {
      const lyrics = entry.lyrics && !entry.lyrics.missing ? entry.lyrics : null;
      const cleanName = withoutExportNumber(entry.originalFileName || entry.file.split('/').pop() || entry.title);
      const audio = byRel.get(joinPath(base, entry.file)) ?? byName.get(entry.file.split('/').pop() ?? entry.file);
      const already = byId.get(entry.id) ?? (audio && alreadyIn([entry.originalFileName || cleanName, cleanName], audio));
      if (already) {
        plan.existing.set(entry.id, already.id);
        if (lyrics) plan.existingLyrics.push({ id: already.id, lyrics });
        if (audio) covered.add(audio.rel);
        continue;
      }
      if (!audio) {
        plan.missing.push(entry.title);
        continue;
      }
      covered.add(audio.rel);
      if (taken.has(cleanName.toLowerCase())) continue;
      taken.add(cleanName.toLowerCase());
      const near = companions(audio);
      plan.entries.push({
        origin: entry.id,
        song: {
          id: crypto.randomUUID(),
          title: entry.title,
          artist: entry.artist,
          album: entry.album,
          picture: entry.picture ?? '',
          fileName: cleanName,
          isFavorite: entry.isFavorite || undefined,
        },
        audio,
        end: audioEnd(audio),
        lyrics,
        lrc: near.lrc,
        cover: entry.cover ? byRel.get(joinPath(base, entry.cover)) : near.cover,
        folderCover: near.folderCover,
        readTags: false,
      });
      plan.bytes += Math.max(0, audio.size);
    }
    const known = new Set([...plan.entries.map((e) => e.origin), ...plan.existing.keys()]);
    plan.playlists = (manifest.playlists ?? [])
      .map((playlist) => ({ name: playlist.name, songIds: playlist.songIds.filter((id) => known.has(id)) }))
      .filter((playlist) => playlist.name.trim() && playlist.songIds.length > 0);
  }

  // Lo que no está en un índice (o todo, si no lo hay): cada audio con sus
  // etiquetas, su letra y su portada.
  const audioFiles = source.files
    .filter((file) => isAudio(file) && !covered.has(file.rel))
    .sort((a, b) => a.rel.localeCompare(b.rel, 'es', { numeric: true, sensitivity: 'base' }));
  for (const audio of audioFiles) {
    const plain = withoutExportNumber(audio.name);
    let cleanName = plain;
    // Otro audio de lo elegido ya se llama así (otro disco u otro álbum): este
    // lleva su carpeta en el nombre. La biblioteca no admite dos con el mismo
    // nombre de archivo, y al volver a importar la misma carpeta se reconoce igual.
    const repeated = taken.has(plain.toLowerCase());
    if (repeated) {
      const folder = dirName(audio.rel).split('/').pop();
      if (folder) cleanName = `${baseName(plain)} (${folder})${plain.slice(baseName(plain).length)}`;
    }
    const known = alreadyIn(repeated ? [cleanName] : [audio.name, cleanName], audio);
    const fresh = !taken.has(cleanName.toLowerCase());
    taken.add(plain.toLowerCase());
    taken.add(cleanName.toLowerCase());
    if (known) {
      plan.existing.set(audio.rel, known.id);
      continue;
    }
    if (!fresh) continue;

    const near = companions(audio);
    plan.entries.push({
      song: {
        id: crypto.randomUUID(),
        title: baseName(cleanName),
        artist: UNKNOWN_ARTIST,
        album: '',
        picture: '',
        fileName: cleanName,
      },
      audio,
      end: audioEnd(audio),
      lyrics: null,
      ...near,
      readTags: true,
    });
    plan.bytes += Math.max(0, audio.size);
  }
  plan.lyricFiles = plan.entries.filter((entry) => entry.lrc || entry.txt).length;
  return plan;
}

// ------------------------------------------------------------
// Importación
// ------------------------------------------------------------

export interface ImportOutcome {
  imported: number;
  lyrics: number;
  covers: number;
  cancelled: boolean;
  /** Lo que no entró y por qué. */
  skipped: { name: string; reason: string }[];
  /** Cuál es aquí cada canción de origen: las que entraron y las que ya estaban. */
  ids: Map<string, string>;
  /** Se paró antes de tiempo por algo del equipo (p. ej., sin espacio). */
  stoppedFor?: string;
}

const isNoSpace = (error: unknown) => /espacio|ENOSPC|No space|QuotaExceeded|StorageFull/i.test(String((error as { why?: string })?.why ?? error));

/**
 * Copia cada canción nueva dentro de Frame. Entran por tandas (`onBatch`)
 * para que aparezcan en la biblioteca sobre la marcha: si la app se cierra a
 * mitad, lo importado hasta ahí se queda y al repetir solo entra lo que falta.
 * Son de `owner`, quien empezó: si entretanto entra otra persona, siguen siendo suyas.
 */
export async function storeImportedSongs(
  plan: MusicImportPlan,
  library: Song[],
  owner: string,
  onProgress: (done: number, total: number, title: string) => void,
  onBatch: (songs: Song[]) => Promise<unknown>,
  shouldStop: () => boolean
): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { imported: 0, lyrics: 0, covers: 0, cancelled: false, skipped: [], ids: new Map(plan.existing) };
  /** Lo de la biblioteca y lo que va entrando: con esto se sabe si una canción ya estaba. */
  const all = [...library];
  let batch: Song[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const ready: Song[] = [];
    const library = stored(owner, 'songs');
    for (const song of batch) {
      const twin = library.find((other) => sameSong(other, song));
      if (!twin) ready.push(song);
      else {
        // Mientras se copiaba llegó de otro dispositivo.
        for (const [from, to] of outcome.ids) if (to === song.id) outcome.ids.set(from, twin.id);
        await dropSongFiles(song.id, owner).catch(() => undefined);
      }
    }
    batch = [];
    if (ready.length === 0) return;
    try {
      await onBatch(ready);
    } catch (error) {
      // Sin su ficha, sus archivos no los vería nadie.
      for (const { id } of ready) await dropSongFiles(id, owner).catch(() => undefined);
      throw error;
    }
  };

  // Los artistas que ya se conocen, para leer nombres de archivo.
  const knownArtists = new Set(library.map((song) => song.artist).filter((artist) => artist && artist !== UNKNOWN_ARTIST).map(foldName));
  // Varias canciones comparten la portada de su carpeta: se lee una vez.
  const folderCovers = new Map<string, Promise<string>>();
  const folderCover = (file: PickedFile) => {
    let pending = folderCovers.get(file.at);
    if (!pending) folderCovers.set(file.at, (pending = imageFileDataUrl(file).catch(() => '')));
    return pending;
  };

  for (let i = 0; i < plan.entries.length; i++) {
    if (shouldStop()) {
      outcome.cancelled = true;
      break;
    }
    const entry = plan.entries[i];
    const song: Song = { ...entry.song, owner };
    const origin = entry.origin ?? song.id;
    const label = baseName(song.fileName);
    const skip = (reason: string) => void outcome.skipped.push({ name: label, reason });
    onProgress(i, plan.entries.length, song.title || label);

    // Entró en un intento anterior de esta misma importación.
    if (all.some((other) => other.id === song.id)) {
      outcome.ids.set(origin, song.id);
      outcome.imported++;
      continue;
    }
    if (entry.audio.size === 0) {
      skip(tr('el archivo está vacío'));
      continue;
    }
    if (entry.audio.size > MAX_AUDIO_BYTES) {
      skip(tr('pesa más de 1 GB'));
      continue;
    }

    // Primero la copia; las comprobaciones se hacen sobre ella y, si la canción no entra, se borra.
    try {
      const held = memoryFiles.get(entry.audio.at);
      if (held) await saveSongAudio(song, held);
      else await bringAudio(entry.audio, song, entry.end);
    } catch (error) {
      if (isNoSpace(error)) {
        outcome.stoppedFor = tr(IS_ANDROID ? 'el dispositivo se quedó sin espacio' : 'el disco del equipo se quedó sin espacio');
        break;
      }
      skip(tr('ya no está donde estaba o no se pudo abrir'));
      continue;
    }
    const discard = async (reason: string) => {
      await dropSongFiles(song.id, owner).catch(() => undefined);
      skip(reason);
    };
    const file = await songAudio(song).catch(() => null);
    if (!file) {
      await discard(tr('no se pudo guardar dentro de Frame'));
      continue;
    }

    const tags: AudioTags = await readAudioTags(file).catch(() => ({}));
    if (tags.unsupported) {
      await discard(tr('formato {unsupported}, que Frame no reproduce', { unsupported: tags.unsupported }));
      continue;
    }
    const probe = await probeAudio(file);
    if (!probe.playable) {
      await discard(tr('no suena: archivo dañado o formato no compatible'));
      continue;
    }
    const duration = probe.duration ?? tags.duration;
    if (duration) song.duration = Math.round(duration * 100) / 100;

    if (entry.readTags) {
      const name = resolveSongName({ fileName: song.fileName, tagTitle: tags.title, tagArtist: tags.artist, tagAlbumArtist: tags.albumArtist, knownArtists });
      song.title = name.title;
      song.artist = name.artist ?? UNKNOWN_ARTIST;
      song.album = tags.album ?? song.album;
      if (name.artist) knownArtists.add(foldName(name.artist));
    }

    const twin = all.find((other) => sameSong(other, song));
    if (twin) {
      outcome.ids.set(origin, twin.id);
      // La que estaba perdió su audio en este equipo: se queda con este.
      if (!hasSongAudio(twin)) await saveSongAudio(twin, file).catch(() => undefined);
      await discard(tr(twin.fileName.toLowerCase() === song.fileName.toLowerCase() ? 'ya está en tu biblioteca' : 'ya está en tu biblioteca con otro nombre de archivo'));
      continue;
    }

    // Portada: la incrustada, la de su mismo nombre o la de su carpeta.
    if (!song.picture && tags.picture) song.picture = await shrinkCover(tags.picture);
    if (!song.picture && entry.cover) song.picture = await imageFileDataUrl(entry.cover).catch(() => '');
    if (!song.picture && entry.folderCover) song.picture = await folderCover(entry.folderCover);

    // Letra: con tiempos gana a sin tiempos; a igualdad, la primera de la lista.
    const fromLrc = entry.lrc ? lyricsFromText(await readText(entry.lrc).catch(() => '')) : null;
    const fromTxt = entry.txt ? lyricsFromText(await readText(entry.txt).catch(() => '')) : null;
    const lyrics = [fromLrc, lyricsFromLines(tags.syncedLyrics), lyricsFromText(tags.lyrics), entry.lyrics, fromTxt].reduce<SongLyrics | null>(
      (best, next) => betterLyrics(best, next),
      null
    );
    if (lyrics && (await importLyrics(song.id, lyrics, owner).then(() => true, () => false))) outcome.lyrics++;

    batch.push(song);
    all.push(song);
    outcome.ids.set(origin, song.id);
    outcome.imported++;
    if (song.picture) outcome.covers++;
    if (batch.length >= 15) await flush();
  }
  await flush();
  // La letra del índice es de cuando se exportó: solo a quien no tiene ninguna.
  for (const { id, lyrics } of plan.existingLyrics) if (!(await storedLyrics(id, owner).catch(() => null))) await importLyrics(id, lyrics, owner).catch(() => undefined);
  onProgress(plan.entries.length, plan.entries.length, '');
  return outcome;
}

export function formatBytes(value: number): string {
  if (value >= 1024 ** 3) return `${decimalText(value / 1024 ** 3)} GB`;
  if (value >= 1024 ** 2) return `${Math.round(value / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(value / 1024))} KB`;
}
