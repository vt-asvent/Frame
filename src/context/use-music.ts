import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { stored, useStored, edit } from '@/data/stored';
import { offerUndo } from '@/data/undo';
import { restoreIds } from '@/data/order';
import { toast } from '@/hooks/use-toast';
import { COVER_HEAVY_CHARS, idle, shrinkCover } from '@/lib/cover-shrink';
import { UNKNOWN_ARTIST } from '@/lib/enum-labels';
import { forgetRemovedSongs, noteSongRemoved } from '@/lib/extensions/wire/removed';
import { tr } from '@/lib/i18n';
import { getAllSongMetadata } from '@/lib/music-db';
import { reviewStoredSong } from '@/lib/music-review';
import { songTitle } from '@/lib/music-search';
import {
  EXPORT_NUMBER_PREFIX, hasNativeAudio, listSongAudioIds, migrateBlobsToNative, NATIVE_MUSIC, persistSong, removeSongEverywhere, restoreNativeSongs,
  withoutExportNumber,
} from '@/lib/music-store';
import { cancelPurge, notePurge, runPurge, type Leftovers } from '@/lib/pending-purge';
import { IS_ANDROID } from '@/lib/platform';
import { ownerForUnownedSongs } from '@/lib/profile-scope';
import { safeRead, safeRemove, safeWrite, together } from '@/lib/safe-storage';
import { favoritesToApply, setSongFavorite } from '@/lib/song-favorites';
import { localizePlaylists, rememberSongKeys, setLibraryIds, songKey, songKeyIn } from '@/lib/song-keys';
import { foldName, isJunkTag } from '@/lib/song-names';
import { CLOUD_APPLIED_EVENT } from '@/lib/sync-merge';
import type { RepeatMode, Song } from '@/types';

// ============================================================
// La música de una persona en este equipo: su biblioteca y lo que suena.
//
// Las canciones viven en su base (music-store.ts). Lo que suena se guarda por
// id: la canción que suena, la cola y el historial son siempre los de la
// biblioteca, con el corazón y la portada de ahora.
// ============================================================

/** Orden de la biblioteca: por llegada y, a igualdad, por nombre de archivo. */
const compareSongs = (a: Song, b: Song): number =>
  (a.seq ?? Number.MAX_SAFE_INTEGER) - (b.seq ?? Number.MAX_SAFE_INTEGER) || a.fileName.localeCompare(b.fileName, 'es');
const lastSeq = (songs: Song[]): number => songs.reduce((max, s) => Math.max(max, s.seq ?? -1), -1);

/** La MISMA canción: mismo título y artista, y dura lo mismo. Compartir el nombre del archivo no basta («Track 01.mp3»). */
const sameSong = (a: Song, b: Song): boolean =>
  songKey(a) === songKey(b) && !!a.duration && !!b.duration && Math.abs(a.duration - b.duration) < 2;

/** Un nombre de archivo que no esté cogido: «Intro (2).mp3». */
function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const [, base, ext] = /^(.*?)(\.[^.]*)?$/.exec(name)!;
  for (let n = 2; ; n++) if (!taken.has(`${base} (${n})${ext ?? ''}`)) return `${base} (${n})${ext ?? ''}`;
}

function shuffled(ids: string[]): string[] {
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const LOOSE_KEY = 'songOrphans';
const LOOSE_MS = 7 * 86_400_000;
/**
 * Audios sin ficha de nadie (`known`: las de todos los perfiles): restos de una importación cortada, que ocuparían para
 * siempre sin verse. Solo se van los que llevan una semana así.
 */
async function sweepLooseAudio(known: ReadonlySet<string>): Promise<void> {
  const seen = safeRead<Record<string, number>>(LOOSE_KEY, {});
  const now = Date.now();
  const left: Record<string, number> = {};
  for (const id of await listSongAudioIds()) {
    if (known.has(id)) continue;
    const since = Math.min(Number(seen[id]) || now, now); // un reloj que retrocede vuelve a empezar la cuenta
    if (now - since < LOOSE_MS) left[id] = since;
    else await removeSongEverywhere(id);
  }
  if (Object.keys(left).length > 0) safeWrite(LOOSE_KEY, left);
  else safeRemove(LOOSE_KEY);
}

/** Lo que hay que hacer una vez con lo guardado antes de enseñarlo. */
async function readLibrary(uid: string): Promise<Song[]> {
  await runPurge(uid); // borrados que quedaron a medias al cerrar
  /** ¿Se leyeron todas las fichas que hay? Si no, un audio sin ficha puede tenerla en lo que no se leyó. */
  let whole = true;
  const failed = (what: string) => (e: unknown): Song[] => {
    // Con carpeta propia, de ahí vuelven. Sin ella no hay de dónde sacarlas, y una lista vacía parecería la verdad.
    if (!NATIVE_MUSIC) throw e;
    console.error(what, e);
    whole = false;
    return [];
  };
  const all = await getAllSongMetadata().catch(failed('No se pudo leer la biblioteca'));
  if (NATIVE_MUSIC) all.push(...(await restoreNativeSongs(all).catch(failed('No se pudo leer la biblioteca propia'))));
  if (whole) await sweepLooseAudio(new Set(all.map((s) => s.id))).catch((e) => console.error('No se pudieron buscar audios sueltos', e));

  const changed = new Set<Song>();
  // De quién es cada canción (1.6.7): las que no tienen dueño se asignan una sola vez, y cada perfil ve solo la suya.
  const unowned = all.filter((s) => !s.owner);
  if (unowned.length > 0) {
    const ownerOf = ownerForUnownedSongs(uid);
    for (const song of unowned) {
      song.owner = ownerOf(song);
      changed.add(song);
    }
  }
  const mine = all.filter((s) => s.owner === uid);

  // Un nombre, una canción. Dos copias de la misma (un viejo fallo al borrar): queda una, y las playlists pasan a ella.
  // Dos distintas con el mismo nombre: las dos, y la segunda cambia de nombre.
  const byName = new Map<string, Song>();
  const twins = new Map<string, string>();
  for (const song of mine) {
    const plain = withoutExportNumber(song.fileName);
    if (plain !== song.fileName && EXPORT_NUMBER_PREFIX.test(song.fileName) && !byName.has(plain) && !mine.some((s) => s !== song && s.fileName === plain)) {
      song.fileName = plain;
      changed.add(song);
    }
    const kept = byName.get(song.fileName);
    if (!kept) {
      byName.set(song.fileName, song);
    } else if (sameSong(kept, song)) {
      const [stay, go] = NATIVE_MUSIC && !hasNativeAudio(kept.id) && hasNativeAudio(song.id) ? [song, kept] : [kept, song];
      byName.set(song.fileName, stay);
      twins.set(go.id, stay.id);
    } else {
      song.fileName = freeName(song.fileName, new Set(mine.map((s) => s.fileName)));
      byName.set(song.fileName, song);
      changed.add(song);
    }
  }
  if (twins.size > 0) {
    edit(uid, 'playlists', (list) => list.map((p) => (p.songIds.some((id) => twins.has(id)) ? { ...p, songIds: [...new Set(p.songIds.map((id) => twins.get(id) ?? id))] } : p)));
    for (const id of twins.keys()) await removeSongEverywhere(id).catch((e) => console.error('No se pudo quitar la copia', id, e));
  }
  const songs = [...byName.values()];

  // La base devuelve por id, que es al azar: sin `seq` la biblioteca saldría recolocada en cada arranque.
  let next = lastSeq(songs) + 1;
  for (const song of songs) {
    if (typeof song.seq === 'number') continue;
    song.seq = next++;
    changed.add(song);
  }
  for (const song of changed) if (!twins.has(song.id)) await persistSong(song).catch((e) => console.error('No se pudo guardar', song.fileName, e));
  return songs.sort(compareSongs);
}

export function useMusic(uid: string) {
  const [songs, setSongs] = useState<Song[]>([]);
  const [areSongsLoading, setAreSongsLoading] = useState(true);
  /**
   * La biblioteca de AHORA. Una importación larga captura las funciones una vez y las usa hasta terminar; React repinta
   * cuando puede. Quien añade o cambia una canción parte de aquí.
   */
  const library = useRef<Song[]>([]);
  const change = useCallback((next: (now: Song[]) => Song[]) => {
    library.current = next(library.current);
    setSongs(library.current);
  }, []);
  const patch = useCallback((id: string, updates: Partial<Song>) => change((now) => now.map((s) => (s.id === id ? { ...s, ...updates } : s))), [change]);

  // --- Cargar, y poner al día a ratos lo que dejaron versiones viejas ---

  useEffect(() => {
    let alive = true;
    /** Cada canción se lee en su versión MÁS RECIENTE justo antes de guardarla: no pisa un corazón puesto entretanto. */
    const improve = async (pick: (s: Song) => boolean, better: (s: Song) => Promise<Partial<Song> | null>) => {
      for (const { id } of library.current.filter(pick)) {
        await idle();
        const before = alive && library.current.find((s) => s.id === id);
        if (!before) continue;
        try {
          const updates = await better(before);
          const now = library.current.find((s) => s.id === id);
          if (!alive || !now || !updates) continue;
          for (const key of Object.keys(updates) as (keyof Song)[]) if (now[key] !== before[key]) delete updates[key];
          const song = { ...now, ...updates };
          await persistSong(song);
          // Con otro título u otro artista, su clave es otra: el corazón va con ella.
          if (now.isFavorite && songKey(song) !== songKey(now)) setSongFavorite(uid, song, true);
          patch(id, updates);
        } catch (e) {
          console.error('No se pudo poner al día', before.fileName, e);
        }
      }
    };
    const load = async () => {
      for (const wait of [0, 500, 2500]) {
        if (wait) await new Promise((r) => setTimeout(r, wait));
        try {
          const read = await readLibrary(uid);
          if (!alive) return;
          change(() => read);
          setAreSongsLoading(false);
          // Portadas guardadas a tamaño completo (cover-shrink.ts) y canciones de antes de la 1.6.7, sin duración ni letra
          // (music-review.ts). En serie: así nunca guardan los dos la misma canción a la vez.
          await improve((s) => (s.picture?.length ?? 0) >= COVER_HEAVY_CHARS, async (s) => {
            const picture = await shrinkCover(s.picture);
            return picture === s.picture ? null : { picture };
          });
          const artists = new Set(library.current.map((s) => s.artist).filter((a) => a && a !== UNKNOWN_ARTIST).map(foldName));
          await improve((s) => typeof s.duration !== 'number', async (s) => {
            const updates = await reviewStoredSong(s, artists);
            if (s.picture) delete updates.picture;
            if (s.artist && s.artist !== UNKNOWN_ARTIST) delete updates.artist;
            if (!isJunkTag(s.title)) delete updates.title;
            if (updates.artist) artists.add(foldName(updates.artist));
            return updates;
          });
          // Las que aún viven solo en el motor web pasan a la carpeta propia, de una en una y con la app tranquila.
          if (NATIVE_MUSIC) {
            await new Promise((r) => setTimeout(r, 15_000));
            if (alive) await migrateBlobsToNative(library.current, () => !alive);
          }
          return;
        } catch (e) {
          console.error('No se pudo abrir la biblioteca de música', e);
        }
        if (!alive) return;
      }
      // Sigue cargando: decir que está vacía sería mentir, e invitaría a importar lo que ya está.
      toast({
        variant: 'destructive',
        title: tr('No se pudo abrir tu música'),
        description: tr('Tus canciones siguen en el equipo. Cierra Frame y vuelve a abrirla.'),
        duration: 12_000,
      });
    };
    void load();
    return () => {
      alive = false;
    };
  }, [uid, change, patch]);

  // --- Lo que comparten la música y las playlists ---

  /** Pone el corazón de cada canción como dice la lista que viaja (song-favorites.ts), y lo guarda. */
  const applyFavorites = useCallback(() => {
    const changed = new Map(favoritesToApply(uid, library.current).map((song) => [song.id, song]));
    if (changed.size === 0) return;
    change((now) => now.map((s) => changed.get(s.id) ?? s));
    for (const song of changed.values()) void persistSong(song).catch(() => undefined);
  }, [uid, change]);
  useEffect(() => {
    if (areSongsLoading) return;
    // Las playlists viajan por la clave de cada canción (song-keys.ts), igual en todos los equipos; cada uno la traduce a su id.
    rememberSongKeys(uid, songs);
    setLibraryIds(songs.map((song) => song.id));
    localizePlaylists(uid);
    applyFavorites();
  }, [uid, songs, areSongsLoading, applyFavorites]);
  useEffect(() => {
    if (areSongsLoading) return;
    window.addEventListener(CLOUD_APPLIED_EVENT, applyFavorites);
    return () => window.removeEventListener(CLOUD_APPLIED_EVENT, applyFavorites);
  }, [areSongsLoading, applyFavorites]);

  /**
   * Suma canciones, con su audio ya guardado. Son de quien las trae: si entretanto entró otra persona, se quedan con su
   * dueño y aquí no se ven.
   */
  const addSongs = useCallback(async (arrived: Song[]): Promise<void> => {
    const now = library.current;
    const have = new Set(now.map((s) => s.id));
    const fresh: Song[] = [];
    let known = 0;
    let next = lastSeq(now) + 1;
    for (const song of arrived) {
      const all = [...now, ...fresh];
      if (have.has(song.id) || all.some((s) => s.fileName === song.fileName && sameSong(s, song))) {
        known++;
        continue;
      }
      // El mismo nombre en otra canción: entra, con el suyo.
      fresh.push({ ...song, fileName: freeName(song.fileName, new Set(all.map((s) => s.fileName))), seq: song.seq ?? next++, owner: song.owner ?? uid });
    }
    if (known > 0) toast({ title: tr('Canciones omitidas'), description: tr('{skipped} ya estaban en tu biblioteca.', { skipped: known }) });
    // Reservadas ya (la siguiente tanda no las repite), pero no se ven hasta estar guardadas.
    library.current = [...now, ...fresh.filter((s) => s.owner === uid)].sort(compareSongs);
    let failure: unknown = null;
    for (const song of fresh) {
      await persistSong(song).catch((e) => {
        failure ??= e;
        library.current = library.current.filter((s) => s.id !== song.id);
      });
    }
    setSongs(library.current);
    if (failure) throw failure;
  }, [uid]);

  const deleteSongs = useCallback(async (ids: string[]): Promise<void> => {
    const doomed = library.current.filter((s) => ids.includes(s.id));
    if (doomed.length === 0) return;
    const gone = new Set(doomed.map((s) => s.id));
    // En las playlists la canción deja su CLAVE (la de ESTA copia, si hay dos): aquí ya no se ve, pero los demás equipos la
    // conservan en su sitio. La música no viaja: borrarla aquí no la borra allí.
    const keyOf = new Map(doomed.map((s) => [s.id, songKeyIn(uid, s)]));
    const before = stored(uid, 'playlists');
    // Ficha, audio y letra se van a los 7 s, o al abrir si Frame se cierra antes.
    const left: Leftovers = { songs: [...gone] };
    const done = together(() => {
      notePurge(uid, left);
      edit(uid, 'playlists', (list) => list.map((p) => (p.songIds.some((id) => gone.has(id)) ? { ...p, songIds: [...new Set(p.songIds.map((id) => keyOf.get(id) ?? id))] } : p)));
    });
    if (!done) return;
    // Wire: es un borrado de la persona, no una pérdida; no se vuelve a traer a este equipo.
    for (const song of doomed) noteSongRemoved(uid, song.id, keyOf.get(song.id)!);
    change((now) => now.filter((s) => !gone.has(s.id)));

    const one = doomed.length === 1 ? { songTitle: songTitle(doomed[0]) } : null;
    offerUndo(
      one ? tr('Canción "{songTitle}" eliminada', one) : tr('{n} canciones eliminadas', { n: doomed.length }),
      IS_ANDROID ? undefined : tr('Presiona Ctrl+Z para deshacer.'),
      {
        undo: () => {
          together(() => {
            cancelPurge(uid, left);
            edit(uid, 'playlists', (list) => list.map((p) => {
              const was = before.find((o) => o.id === p.id)?.songIds ?? [];
              const back = was.filter((id) => gone.has(id));
              if (back.length === 0) return p;
              const keys = new Set(back.map((id) => keyOf.get(id)));
              return { ...p, songIds: restoreIds(p.songIds.filter((id) => !keys.has(id)), was, back) };
            }));
          });
          forgetRemovedSongs(uid, gone);
          change((now) => [...now, ...doomed.filter((s) => !now.some((o) => o.id === s.id))].sort(compareSongs));
          toast({ title: tr('Acción deshecha'), description: one ? tr('Canción "{songTitle}" restaurada.', one) : tr('{n} canciones restauradas.', { n: doomed.length }) });
        },
        commit: () => void runPurge(uid, left),
      }
    );
  }, [uid, change]);
  const deleteSong = useCallback((id: string) => deleteSongs([id]), [deleteSongs]);

  const toggleSongFavorite = useCallback(async (id: string): Promise<void> => {
    const song = library.current.find((s) => s.id === id);
    if (!song) return;
    const isFavorite = !song.isFavorite;
    // Primero la lista que viaja: es la que manda. Sin sitio para ella, no hay corazón (el aviso ya salió).
    if (!setSongFavorite(uid, song, isFavorite)) return;
    patch(id, { isFavorite });
    await persistSong({ ...song, isFavorite }).catch((e) => console.error('No se pudo guardar el corazón en la ficha', id, e)); // la lista lo repone al abrir
  }, [uid, patch]);

  // --- Lo que suena ---

  const [currentId, setCurrentId] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>({ mode: 'off' });
  const [isShuffle, setIsShuffle] = useState(false);
  /** De dónde sale la cola: su nombre y la pantalla a la que volver. */
  const [source, setSource] = useState({ name: 'Música', href: '/music' });
  /** `null`: la biblioteca entera, tal como esté. */
  const [queueIds, setQueueIds] = useState<string[] | null>(null);
  const [historyIds, setHistoryIds] = useState<string[]>([]);
  /** Aleatorio: lo que queda por sonar, ya barajado. No se repite ninguna hasta que suenan todas. */
  const bag = useRef<string[]>([]);

  const byId = useMemo(() => new Map(songs.map((s) => [s.id, s])), [songs]);
  const pick = useCallback((ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []), [byId]);
  const currentSong = (currentId && byId.get(currentId)) || null;
  const playbackQueue = useMemo(() => (queueIds ? pick(queueIds) : songs), [queueIds, pick, songs]);
  const playbackHistory = useMemo(() => pick(historyIds), [historyIds, pick]);
  // La que sonaba se eliminó: no suena nada.
  useEffect(() => {
    if (currentId && !currentSong) setIsPlaying(false);
  }, [currentId, currentSong]);

  /**
   * Las que siguen, en orden. Agotada la cola, la biblioteca barajada (`whole`). Lo usan «siguiente» y, en Android, el
   * motor que sigue solo con Frame cerrada: suena lo mismo se mire o no.
   */
  const upNext = useCallback((): { songs: Song[]; whole: boolean } => {
    const at = playbackQueue.findIndex((s) => s.id === currentId);
    let rest = [...playbackQueue.slice(at + 1), ...playbackQueue.slice(0, Math.max(at, 0))].filter((s) => s.id !== currentId);
    const whole = rest.length === 0;
    if (whole) rest = songs.filter((s) => s.id !== currentId);
    if (!isShuffle && !whole) return { songs: rest, whole };
    const can = new Set(rest.map((s) => s.id));
    bag.current = bag.current.filter((id) => can.has(id));
    // Al gastarse la baraja se hace otra, con las que hayan llegado entretanto.
    if (bag.current.length === 0) bag.current = shuffled([...can]);
    return { songs: pick(bag.current), whole };
  }, [playbackQueue, currentId, isShuffle, songs, pick]);

  const playSong = useCallback((song: Song, options?: { context?: string; queue?: Song[]; href?: string }) => {
    bag.current = [];
    setQueueIds(options?.queue && options.queue !== library.current ? options.queue.map((s) => s.id) : null);
    // Sin origen explícito la cola sale de la biblioteca: solo las playlists tienen una pantalla propia a la que volver.
    setSource({ name: options?.context || 'Música', href: options?.href || '/music' });
    setRepeatMode((mode) => (mode.mode === 'finite' ? { mode: 'off' } : mode));
    setHistoryIds([]);
    setCurrentId(song.id);
    setIsPlaying(true);
  }, []);

  const goTo = useCallback((id: string) => {
    bag.current = bag.current.filter((other) => other !== id);
    // «Repetir 3 veces» era de la que sonaba.
    setRepeatMode((mode) => (mode.mode === 'finite' ? { mode: 'off' } : mode));
    setCurrentId(id);
    setIsPlaying(true);
  }, []);
  const playNext = useCallback(() => {
    if (!currentId) return;
    const { songs: [next], whole } = upNext();
    if (!next) return setIsPlaying(false); // biblioteca de una canción
    if (whole) {
      setQueueIds(null);
      setSource({ name: 'Música', href: '/music' });
    }
    setHistoryIds((now) => [...now, currentId]);
    goTo(next.id);
  }, [currentId, upNext, goTo]);
  const playPrevious = useCallback(() => {
    if (!currentId || playbackQueue.length === 0) return;
    if (isShuffle) {
      const last = playbackHistory.at(-1);
      if (!last) return;
      setHistoryIds((now) => now.slice(0, now.lastIndexOf(last.id)));
      return goTo(last.id);
    }
    const at = playbackQueue.findIndex((s) => s.id === currentId);
    goTo(playbackQueue[at < 0 ? 0 : (at - 1 + playbackQueue.length) % playbackQueue.length].id);
  }, [currentId, playbackQueue, isShuffle, playbackHistory, goTo]);

  /**
   * Android: el motor de música siguió sin la página (Frame cerrada u oculta) y ella se pone al día con lo que suena, sin
   * mandarle nada. Con `from`, además recupera de dónde salía la cola. `false`: esa canción ya no está en la biblioteca.
   */
  const adoptPlayback = useCallback(
    (songId: string, playing: boolean, from?: { context: string; href: string; shuffle: boolean; repeat: RepeatMode; queue: string[] | null }): boolean => {
      if (!library.current.some((s) => s.id === songId)) return false;
      if (from) {
        // La cola del motor empieza en la canción que suena y da la vuelta. Sin lista (`null`), era la biblioteca entera.
        setQueueIds(from.queue && from.queue.length > 1 ? from.queue : null);
        setSource({ name: from.context, href: from.href });
        setIsShuffle(from.shuffle);
        setRepeatMode(from.repeat);
        setHistoryIds([]);
        bag.current = from.shuffle ? (from.queue ?? []).filter((id) => id !== songId) : [];
      } else if (currentId && currentId !== songId) {
        setHistoryIds((now) => [...now, currentId]);
        const at = bag.current.indexOf(songId);
        if (at >= 0) bag.current = bag.current.slice(at + 1);
      }
      setCurrentId(songId);
      setIsPlaying(playing);
      return true;
    },
    [currentId]
  );

  const togglePlay = useCallback(() => {
    if (currentId) setIsPlaying((now) => !now);
  }, [currentId]);
  const toggleShuffle = useCallback(() => {
    bag.current = [];
    setIsShuffle((now) => !now);
  }, []);

  return {
    songs, areSongsLoading, addSongs, deleteSong, deleteSongs, toggleSongFavorite,
    currentSong, playSong, togglePlay, isPlaying, playNext, playPrevious, upNext, repeatMode, setRepeatMode, isShuffle, toggleShuffle,
    playingContext: source.name, playingContextHref: source.href, playbackHistory, playbackQueue, adoptPlayback,
    playlists: useStored(uid, 'playlists'),
  };
}
