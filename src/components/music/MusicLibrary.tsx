import { useEffect, useMemo, useRef, useState } from 'react';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight, Music, Heart, Trash2, Shuffle, LoaderCircle, Search } from 'lucide-react';
import SongCard from '@/components/music/SongCard';
import AddToPlaylistMenu from '@/components/music/AddToPlaylistMenu';
import SelectionBar from '@/components/shared/SelectionBar';
import { useMultiSelect } from '@/hooks/use-multi-select';
import { useCourse } from '@/context/CourseContext';
import MusicImportButton from '@/components/music/MusicImportButton';
import ListeningStatsButton from '@/components/music/ListeningStats';
import DownloadIndicator from '@/components/music/DownloadIndicator';
import { cn } from '@/lib/utils';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import type { Song } from '@/types';

import { songMatches, songTitle } from '@/lib/music-search';
import { songCardId, useSongHighlight } from '@/hooks/use-song-highlight';
import { tr } from '@/lib/i18n';
import { IS_ANDROID } from '@/lib/platform';

/**
 * Dónde se quedó el usuario: carpeta y desplazamiento (solo sin filtros).
 * Vive en MEMORIA a propósito: al volver a Música durante la misma sesión se
 * retoma ahí, pero cada vez que Frame se abre de nuevo la biblioteca empieza
 * arriba de la primera carpeta de 100.
 */
let lastPlace: { page: number; scroll: number } | null = null;

// Biblioteca central de música: única vista del módulo. Las canciones entran
// con «Importar» (archivos o carpetas del propio equipo, ver music-import.ts),
// con sus etiquetas, portada y letra.
/**
 * Canciones por carpeta. Una biblioteca de 900 canciones en una sola lista es
 * una pared: nadie llega a la 700 haciendo scroll. Cada 100 se abre una
 * carpeta nueva, y se pasa de una a otra con las flechas junto al contador.
 * Además, pintar 100 tarjetas en vez de 900 es lo que mantiene fluido el
 * scroll y la búsqueda con bibliotecas grandes.
 */
const PAGE_SIZE = 100;

export default function MusicLibrary() {
  const { songs, areSongsLoading, playSong, deleteSong, deleteSongs } = useCourse();

  const rootRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [songToDelete, setSongToDelete] = useState<Song | null>(null);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [showOnlyFavorites, setShowOnlyFavorites] = useState(false);
  /** Carpeta visible (0 = la primera). En la misma sesión, donde se dejó. */
  const [page, setPage] = useState(() => lastPlace?.page ?? 0);

  /** La COLA de reproducción: la biblioteca (o las favoritas), SIN filtrar por
   *  la búsqueda. El buscador sirve para encontrar una canción, no para
   *  redefinir qué suena después: antes, al acabar una coincidencia, seguía
   *  otra coincidencia y la reproducción se quedaba encerrada en la búsqueda. */
  const queueSongs = useMemo(
    () => (showOnlyFavorites ? songs.filter(song => song.isFavorite) : songs),
    [songs, showOnlyFavorites]
  );

  /** Lo que se MUESTRA: la cola, acotada por el término de búsqueda.
   *  Busca por nombre Y por artista (ver src/lib/music-search.ts). */
  const filteredSongs = useMemo(
    () => queueSongs.filter(song => songMatches(song, searchQuery)),
    [queueSongs, searchQuery]
  );

  // Varias a la vez (2.0.2): Ctrl+clic o mantener presionada. Vale entre carpetas.
  const filteredIds = useMemo(() => filteredSongs.map(song => song.id), [filteredSongs]);
  const select = useMultiSelect(filteredIds);
  const chosen = useMemo(() => filteredIds.filter(id => select.selected.has(id)), [filteredIds, select.selected]);

  const pageCount = Math.max(1, Math.ceil(filteredSongs.length / PAGE_SIZE));
  // Si la lista se acorta (búsqueda, borrado) la carpeta actual puede dejar
  // de existir: se recorta en vez de mostrar una carpeta vacía.
  const safePage = Math.min(page, pageCount - 1);
  const pageSongs = useMemo(
    () => filteredSongs.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE),
    [filteredSongs, safePage]
  );
  const pageFirst = filteredSongs.length === 0 ? 0 : safePage * PAGE_SIZE + 1;
  const pageLast = Math.min(filteredSongs.length, (safePage + 1) * PAGE_SIZE);

  // Buscar o filtrar reinicia a la primera carpeta: lo encontrado va al
  // principio, no en la carpeta donde uno estaba. (No al montar: entonces
  // manda la carpeta recordada.)
  const firstFilterRun = useRef(true);
  useEffect(() => {
    if (firstFilterRun.current) {
      firstFilterRun.current = false;
      return;
    }
    setPage(0);
  }, [searchQuery, showOnlyFavorites]);

  // «Ir a lo que suena» desde el reproductor: a la carpeta de esa canción.
  const highlightId = useSongHighlight(!areSongsLoading && songs.length > 0);
  useEffect(() => {
    if (!highlightId) return;
    let index = filteredSongs.findIndex((s) => s.id === highlightId);
    if (index < 0 && (searchQuery || showOnlyFavorites)) {
      // Estaba oculta por un filtro: se quita para poder mostrarla.
      setSearchQuery('');
      if (!songs.find((s) => s.id === highlightId)?.isFavorite) setShowOnlyFavorites(false);
      index = songs.findIndex((s) => s.id === highlightId);
    }
    if (index >= 0) setPage(Math.floor(index / PAGE_SIZE));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightId]);

  // Se recuerda la carpeta y la posición exacta (p. ej. «carpeta 4 de 5, al
  // final») para volver ahí si se vuelve a Música en esta misma sesión.
  const placeRestored = useRef(false);
  useEffect(() => {
    if (areSongsLoading || songs.length === 0) return;
    const scroller = rootRef.current?.closest('.overflow-y-auto') as HTMLElement | null;
    if (!scroller) return;
    if (!placeRestored.current) {
      placeRestored.current = true;
      const place = lastPlace;
      if (place && !highlightId) requestAnimationFrame(() => (scroller.scrollTop = place.scroll));
    }
    let frame = 0;
    const save = () => {
      if (searchQuery || showOnlyFavorites) return;
      lastPlace = { page: safePage, scroll: Math.round(scroller.scrollTop) };
    };
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(save);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [areSongsLoading, songs.length > 0, safePage, searchQuery, showOnlyFavorites]);

  const goToPage = (next: number) => {
    const clamped = Math.max(0, Math.min(pageCount - 1, next));
    if (clamped === safePage) return;
    setPage(clamped);
    // La carpeta nueva empieza arriba: seguir a media altura de la anterior
    // desorienta.
    rootRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };

  const playbackContext = showOnlyFavorites ? 'Favoritos' : 'Música';

  const handleRandomPlay = () => {
    if (queueSongs.length === 0) return;
    const randomSong = queueSongs[Math.floor(Math.random() * queueSongs.length)];
    playSong(randomSong, { context: playbackContext, queue: queueSongs });
  };

  const hasSongs = songs.length > 0;
  const showInitialEmptyState = !areSongsLoading && !hasSongs;
  const showNoResultsState =
    !areSongsLoading && hasSongs && filteredSongs.length === 0 && (!!searchQuery || showOnlyFavorites);

  if (areSongsLoading) {
    return (
      <div className="flex h-64 w-full items-center justify-center p-8">
        <LoaderCircle className="h-10 w-10 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div ref={rootRef} className="p-6 pt-4 md:p-8 md:pt-4 phone:px-4">
      <SelectionBar
        count={chosen.length}
        total={filteredIds.length}
        label={chosen.length === 1 ? tr('1 canción') : tr('{n} canciones', { n: chosen.length })}
        onSelectAll={select.selectAll}
        onClear={select.clear}
      >
        <AddToPlaylistMenu songIds={chosen} onDone={select.clear} />
        <Button size="sm" variant="ghost" className="h-8 px-2 text-xs text-red-600 hover:text-red-600 dark:text-red-400 dark:hover:text-red-300" onClick={() => setConfirmBulkDelete(true)}>
          <Trash2 className="mr-1 h-4 w-4" />
          {tr('Eliminar')}
        </Button>
      </SelectionBar>
      {/* Una sola fila flexible: buscador · flechas de carpeta · botones.
          El buscador no pasa de la mitad del ancho y lleva DENTRO, a la
          derecha, cuántas canciones hay: el número es parte de la búsqueda
          (baja al filtrar), no un dato suelto entre la barra y los botones.
          En un celular en vertical el buscador va solo arriba y todo lo demás,
          en una fila, debajo (2.0.1): de ahí la caja que en Windows no pinta. */}
      <div className="mt-2 mb-8 flex flex-wrap items-center gap-x-4 gap-y-3 android:gap-3 android:md:flex-nowrap">
        <label
          htmlFor="music-search"
          className="flex h-10 w-full min-w-0 cursor-text items-center gap-2 rounded-md border border-primary bg-card px-3 ring-offset-background focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 md:w-1/2 android:h-11 android:md:w-auto android:md:flex-1"
        >
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            id="music-search"
            type="text"
            placeholder={tr('Buscar canciones o artistas…')}
            aria-label={tr('Buscar canciones o artistas')}
            autoComplete="off"
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground" aria-live="polite">
            <span className="font-semibold text-foreground/70">{filteredSongs.length}</span>{' '}
            {filteredSongs.length === 1 ? tr('canción') : tr('canciones', { n: filteredSongs.length })}
          </span>
        </label>

        <div className="contents android:flex android:w-full android:items-center android:gap-2 android:md:w-auto android:md:shrink-0">
        {/* Las flechas cambian de carpeta (100 canciones cada una). Con una
            sola carpeta no hay nada que cambiar y no se dibujan. */}
        {pageCount > 1 && (
          <span
            className="flex shrink-0 items-center gap-0.5 text-sm text-muted-foreground android:gap-0"
            title={tr('Carpeta {p} de {pageCount} · canciones {pageFirst}–{pageLast}', { p: safePage + 1, pageCount, pageFirst, pageLast })}
          >
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-muted-foreground hover:text-primary disabled:opacity-30 android:h-10 android:w-7"
              onClick={() => goToPage(safePage - 1)}
              disabled={safePage === 0}
              aria-label={tr('Página anterior')}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="min-w-[3.25rem] text-center text-xs tabular-nums text-foreground/80 android:min-w-[2.25rem]">
              {safePage + 1}<span className="text-muted-foreground">{IS_ANDROID ? '/' : ' / '}{pageCount}</span>
            </span>
            <Button
              variant="ghost"
              size="icon"
              className="h-6 w-6 text-muted-foreground hover:text-primary disabled:opacity-30 android:h-10 android:w-7"
              onClick={() => goToPage(safePage + 1)}
              disabled={safePage >= pageCount - 1}
              aria-label={tr('Página siguiente')}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </span>
        )}

        <div className="ml-auto flex shrink-0 items-center gap-3 android:gap-2 android:sm:gap-3">
          {/* Descarga en curso (1.8.1): su resumen, a la izquierda de «Aleatorio» (en Android, junto a «Añadir»). */}
          {!IS_ANDROID && <DownloadIndicator />}

          <Button
            variant="fantasma"
            size="icon"
            className="android:h-11 android:w-11"
            onClick={handleRandomPlay}
            disabled={filteredSongs.length === 0}
            title={tr('Reproducir una canción al azar')}
          >
            <Shuffle className="h-5 w-5" />
          </Button>

          {/* Fantasma; con el filtro puesto, sólido (como el botón activo de
              la barra superior). */}
          <Button
            variant={showOnlyFavorites ? 'default' : 'fantasma'}
            size="icon"
            className="android:h-11 android:w-11"
            onClick={() => setShowOnlyFavorites(prev => !prev)}
            aria-pressed={showOnlyFavorites}
            title={showOnlyFavorites ? tr('Ver toda la biblioteca') : tr('Ver sólo favoritas')}
          >
            <Heart className={cn('h-5 w-5', showOnlyFavorites && 'fill-current')} />
          </Button>

          <ListeningStatsButton />
          {IS_ANDROID && <DownloadIndicator />}

          <MusicImportButton />
        </div>
        </div>
      </div>

      {showInitialEmptyState ? (
        <Card className="border-dashed mt-8 flex flex-col items-center justify-center text-center p-12 gap-4">
          <div className="p-4 rounded-full bg-primary/20">
            <Music className="h-10 w-10 text-primary" />
          </div>
          <div className="space-y-1">
            <h3 className="font-semibold text-lg">{tr('Tu biblioteca de música está vacía')}</h3>
            <p className="text-sm text-muted-foreground">
              {tr(IS_ANDROID ? 'Trae tus canciones desde el dispositivo: sueltas o una carpeta entera, con sus portadas y letras.' : 'Trae tus canciones desde tu equipo: sueltas o una carpeta entera, con sus portadas y letras.')}
            </p>
          </div>
          <MusicImportButton variant="empty" />
        </Card>
      ) : showNoResultsState ? (
        <Card className="border-dashed mt-8 flex flex-col items-center justify-center text-center p-12 gap-4">
          <div className="space-y-1">
            <h3 className="font-semibold text-lg">{tr('No se encontraron resultados')}</h3>
            <p className="text-sm text-muted-foreground">
              {tr('Prueba con otro término de búsqueda o revisa tus favoritas.')}
            </p>
          </div>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {pageSongs.map(song => (
            <SongCard
              key={song.id}
              cardId={songCardId(song.id)}
              song={song}
              highlighted={song.id === highlightId}
              select={select}
              onPlay={() => playSong(song, { context: playbackContext, queue: queueSongs })}
              onRemove={() => setSongToDelete(song)}
              removeTitle={tr('Eliminar de la biblioteca')}
            />
          ))}
        </div>
      )}

      {/* 1.6.7 (Diego): sin flechas al pie de la lista; se cambia de carpeta
          con las de arriba, junto al buscador. */}

      <AlertDialog open={confirmBulkDelete} onOpenChange={setConfirmBulkDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{chosen.length === 1 ? tr('¿Eliminar 1 canción?') : tr('¿Eliminar {n} canciones?', { n: chosen.length })}</AlertDialogTitle>
            <AlertDialogDescription>
              {tr(IS_ANDROID ? 'Se borran de tu biblioteca en este dispositivo y salen de tus playlists. Puedes deshacerlo durante unos segundos.' : 'Se borran de tu biblioteca en este equipo y salen de tus playlists. Puedes deshacerlo con Ctrl+Z durante unos segundos.')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr('Cancelar')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                void deleteSongs(chosen);
                select.clear();
              }}
            >
              {tr('Eliminar')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!songToDelete} onOpenChange={(isOpen) => !isOpen && setSongToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tr('¿Estás absolutamente seguro?')}</AlertDialogTitle>
            <AlertDialogDescription>
              {tr(IS_ANDROID ? '«{song}» se borra de tu biblioteca en este dispositivo y sale de tus playlists. Puedes deshacerlo durante unos segundos.' : '«{song}» se borra de tu biblioteca en este equipo y sale de tus playlists. Puedes deshacerlo con Ctrl+Z durante unos segundos.', { song: songToDelete ? songTitle(songToDelete) : '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{tr('Cancelar')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => {
                if (songToDelete) {
                  deleteSong(songToDelete.id);
                  setSongToDelete(null);
                }
              }}
            >
              {tr('Eliminar')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
