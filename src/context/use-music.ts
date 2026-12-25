import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFilesVersion } from '@/data/files';
import { libraryMoved, moveLibrary, moveOldFiles } from '@/data/move-files';
import { restoreIds } from '@/data/order';
import { edit, stored, useStored } from '@/data/stored';
import { offerUndo } from '@/data/undo';
import { toast } from '@/hooks/use-toast';
import { idle } from '@/lib/cover-shrink';
import { UNKNOWN_ARTIST } from '@/lib/enum-labels';
import { forgetRemovedSongs, noteSongRemoved } from '@/lib/extensions/wire/removed';
import { tr } from '@/lib/i18n';
import { freeName, sameSong, songOrder } from '@/lib/library-rules';
import { reviewStoredSong } from '@/lib/music-review';
import { songTitle } from '@/lib/music-search';
import { cardOf, saveCover, songOf } from '@/lib/music-store';
import { adoptPlatformMusic, platformSongs } from '@/lib/old-music';
import { cancelPurge, notePurge, runPurge, type Leftovers } from '@/lib/pending-purge';
import { IS_ANDROID } from '@/lib/platform';
import { together } from '@/lib/safe-storage';
import { favoritesToApply, setSongFavorite } from '@/lib/song-favorites';
import { localizePlaylists, rememberSongKeys, setLibraryIds, songKey, songKeyIn } from '@/lib/song-keys';
import { foldName, isJunkTag } from '@/lib/song-names';
import { CLOUD_APPLIED_EVENT } from '@/lib/sync-merge';
import type { RepeatMode, Song, StoredSong } from '@/types';

// ============================================================
// La música de una persona en este equipo: su biblioteca y lo que suena.
//
// La biblioteca es la lista `songs` de su almacén; los audios y las portadas, sus
// archivos (lib/music-store.ts). Lo que suena se guarda por id: la canción que
// suena, la cola y el historial son siempre los de la biblioteca, con el corazón
// y la portada de ahora.
// ============================================================

const lastSeq = (songs: StoredSong[]): number => songs.reduce((max, s) => Math.max(max, s.seq ?? -1), -1);

function shuffled(ids: string[]): string[] {
  const out = [...ids];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const change = (uid: string, id: string, updates: Partial<StoredSong>): boolean =>
  edit(uid, 'songs', (list) => list.map((s) => (s.id === id ? { ...s, ...updates } : s)));

/** Canciones de antes de la 1.6.7, sin duración ni letra (music-review.ts). De una en una, y sin pisar lo que se cambie entretanto. */
async function reviewLibrary(uid: string, alive: () => boolean): Promise<void> {
  const artists = new Set(stored(uid, 'songs').map((s) => s.artist).filter((a) => a && a !== UNKNOWN_ARTIST).map(foldName));
  for (const { id } of stored(uid, 'songs').filter((s) => typeof s.duration !== 'number')) {
    await idle();
    const card = alive() && stored(uid, 'songs').find((s) => s.id === id);
    if (!card) continue;
    try {
      const before = songOf(card);
      const { picture, ...found } = await reviewStoredSong(before, artists);
      if (before.artist && before.artist !== UNKNOWN_ARTIST) delete found.artist;
      if (!isJunkTag(before.title)) delete found.title;
      if (picture && !before.picture) await saveCover(before, picture);
      const now = stored(uid, 'songs').find((s) => s.id === id);
      if (!now) continue;
      for (const key of Object.keys(found) as (keyof typeof found)[]) if (now[key] !== before[key]) delete found[key];
      if (found.artist) artists.add(foldName(found.artist));
      const song = { ...now, ...found };
      together(() => {
        change(uid, id, found);
        // Con otro título u otro artista, su clave es otra: el corazón va con ella.
        if (now.isFavorite && songKey(song) !== songKey(now)) setSongFavorite(uid, song, true);
      });
    } catch (e) {
      console.error('No se pudo poner al día', card.fileName, e);
    }
  }
}

export function useMusic(uid: string) {
  const cards = useStored(uid, 'songs');
  const covers = useFilesVersion('portada');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `covers` cambia cuando llega una portada
  const songs = useMemo(() => cards.map(songOf), [cards, covers]);
  const [areSongsLoading, setAreSongsLoading] = useState(() => !libraryMoved(uid));

  useEffect(() => {
    let on = true;
    const alive = () => on;
    const load = async () => {
      for (const wait of [0, 500, 2500]) {
        if (wait) await new Promise((r) => setTimeout(r, wait));
        if (!on) return;
        try {
          await moveLibrary(uid, platformSongs);
          break;
        } catch (e) {
          console.error('No se pudo abrir la biblioteca de música', e);
        }
      }
      if (!on) return;
      // Sigue cargando: decir que está vacía sería mentir, e invitaría a importar lo que ya está.
      if (!libraryMoved(uid))
        return void toast({
          variant: 'destructive',
          title: tr('No se pudo abrir tu música'),
          description: tr('Tus canciones siguen en el equipo. Cierra Frame y vuelve a abrirla.'),
          duration: 12_000,
        });
      await adoptPlatformMusic(uid).catch((e) => console.error('Quedó música en la carpeta de antes', e));
      if (!on) return;
      setAreSongsLoading(false);
      await runPurge(uid); // borrados que quedaron a medias al cerrar
      await moveOldFiles(uid, alive);
      await reviewLibrary(uid, alive);
    };
    void load().catch((e) => console.error('Quedó algo por poner al día', e));
    return () => {
      on = false;
    };
  }, [uid]);

  // --- Lo que comparten la música y las playlists ---

  /** Pone el corazón de cada canción como dice la lista que viaja (song-favorites.ts), y lo guarda. */
  const applyFavorites = useCallback(() => {
    const now = favoritesToApply(uid, stored(uid, 'songs'));
    const changed = new Map(now.map((song) => [song.id, song]));
    if (changed.size > 0) edit(uid, 'songs', (list) => list.map((s) => changed.get(s.id) ?? s));
  }, [uid]);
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
    let known = 0;
    for (const owner of new Set(arrived.map((song) => song.owner ?? uid))) {
      const now = stored(owner, 'songs');
      const have = new Set(now.map((s) => s.id));
      const fresh: Song[] = [];
      let next = lastSeq(now) + 1;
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
      const saved = edit(owner, 'songs', (list) => [...list, ...fresh.filter((s) => !list.some((o) => o.id === s.id)).map(cardOf)].sort(songOrder));
      if (!saved) throw new Error('sin espacio');
    }
    if (known > 0) toast({ title: tr('Canciones omitidas'), description: tr('{skipped} ya estaban en tu biblioteca.', { skipped: known }) });
  }, [uid]);

  const deleteSongs = useCallback(async (ids: string[]): Promise<void> => {
    const doomed = stored(uid, 'songs').filter((s) => ids.includes(s.id));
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
      edit(uid, 'songs', (list) => list.filter((s) => !gone.has(s.id)));
      edit(uid, 'playlists', (list) => list.map((p) => (p.songIds.some((id) => gone.has(id)) ? { ...p, songIds: [...new Set(p.songIds.map((id) => keyOf.get(id) ?? id))] } : p)));
    });
    if (!done) return;
    // Wire: es un borrado de la persona, no una pérdida; no se vuelve a traer a este equipo.
    for (const song of doomed) noteSongRemoved(uid, song.id, keyOf.get(song.id)!);

    const one = doomed.length === 1 ? { songTitle: songTitle(songOf(doomed[0])) } : null;
    offerUndo(
      one ? tr('Canción "{songTitle}" eliminada', one) : tr('{n} canciones eliminadas', { n: doomed.length }),
      IS_ANDROID ? undefined : tr('Presiona Ctrl+Z para deshacer.'),
      {
        undo: () => {
          together(() => {
            cancelPurge(uid, left);
            edit(uid, 'songs', (list) => [...list, ...doomed.filter((s) => !list.some((o) => o.id === s.id))].sort(songOrder));
            edit(uid, 'playlists', (list) => list.map((p) => {
              const was = before.find((o) => o.id === p.id)?.songIds ?? [];
              const back = was.filter((id) => gone.has(id));
              if (back.length === 0) return p;
              const keys = new Set(back.map((id) => keyOf.get(id)));
              return { ...p, songIds: restoreIds(p.songIds.filter((id) => !keys.has(id)), was, back) };
            }));
          });
          forgetRemovedSongs(uid, gone);
          toast({ title: tr('Acción deshecha'), description: one ? tr('Canción "{songTitle}" restaurada.', one) : tr('{n} canciones restauradas.', { n: doomed.length }) });
        },
        commit: () => void runPurge(uid, left),
      }
    );
  }, [uid]);
  const deleteSong = useCallback((id: string) => deleteSongs([id]), [deleteSongs]);

  const toggleSongFavorite = useCallback(async (id: string): Promise<void> => {
    const song = stored(uid, 'songs').find((s) => s.id === id);
    if (!song) return;
    const isFavorite = !song.isFavorite;
    // La lista que viaja y la ficha, juntas. Sin sitio, no hay corazón (el aviso ya salió).
    together(() => {
      setSongFavorite(uid, song, isFavorite);
      change(uid, id, { isFavorite });
    });
  }, [uid]);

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

  const shown = useRef(songs);
  shown.current = songs;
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
    // La biblioteca entera no se apunta canción a canción: lo que llegue después también suena.
    setQueueIds(options?.queue && options.queue !== shown.current ? options.queue.map((s) => s.id) : null);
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
      if (!stored(uid, 'songs').some((s) => s.id === songId)) return false;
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
    [uid, currentId]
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
