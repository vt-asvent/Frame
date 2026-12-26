import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Image from '@/lib/image';
import { useCourse } from '@/context/CourseContext';
import { useRouter } from '@/lib/navigation';
import { coverPath, playable, songPath } from '@/data/files';
import { Slider } from '@/components/ui/slider';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Music,
  Shuffle,
  Repeat,
  Heart,
  ChevronDown,
  Maximize2,
  EllipsisVertical,
  ListMusic,
} from 'lucide-react';
import NowPlayingView from '@/components/music/NowPlayingView';
import { formatClock, playbackClock } from '@/lib/playback-clock';
import { installListeningGuards, listening, playlistIdFromHref } from '@/lib/listening';
import { nativeAudio, onNativePlayback } from '@/lib/native-player';
import type { Engine, NativeEvent, NativeTrack } from '@/lib/sound-engine';
import { songTitle } from '@/lib/music-search';
import { isJunkTag } from '@/lib/song-names';
import { nowPlaying } from '@/lib/now-playing';
import type { NowPlayingActions } from '@/lib/now-playing/core';
import { cn } from '@/lib/utils';
import { IS_ANDROID, IS_PHONE } from '@/lib/platform';
import { withSong } from '@/hooks/use-song-highlight';
import { tr } from '@/lib/i18n';
import { artistLabel, playbackContextLabel, UNKNOWN_ARTIST } from '@/lib/enum-labels';
import type { Song } from '@/types';

// La barra de la música: el sonido, su avance y sus botones. En Windows suena el <audio> de aquí; en Android, el motor del
// sistema (lib/native-player.ts), y el <audio> queda para lo que él no sepa abrir.

// Tope de canciones ilegibles encadenadas que el reproductor salta solo antes
// de detenerse: evita recorrer en bucle una biblioteca entera sin audio.
const MAX_CONSECUTIVE_SKIPS = 5;
/** Con qué nombre se apunta la música entre todo lo que puede sonar en Frame. */
const MUSIC = 'music';
const VOLUME_KEY = 'frameVolume';
/** Mantener pulsado «Repetir»: siempre. */
const LONG_PRESS_MS = 750;
/** Lo que se espera a otro toque: cada uno es una repetición más. */
const MORE_TAPS_MS = 400;

const savedVolume = (): number => {
  const saved = parseFloat(localStorage.getItem(VOLUME_KEY) ?? '');
  return saved >= 0 && saved <= 1 ? saved : 1;
};

// ---- Android ----

/** Canciones que el motor guarda de reserva para seguir solo cuando Frame no está a la vista. */
const NATIVE_UPCOMING = 300;
/** La canción que el motor no pudo abrir: suena con el <audio> de la página. Otra vez que se ponga, se le vuelve a dar a él. */
let webOnly: string | null = null;

const trackOf = (song: Song): NativeTrack | null => {
  const path = webOnly === song.id ? null : songPath(song.id, song.owner);
  return path ? { id: song.id, path, title: songTitle(song), artist: artistLabel(song.artist) } : null;
};

/** Lo que la página le deja dicho al motor para recuperarlo al volver: de dónde sale la cola y si va en aleatorio. */
const readUi = (text: string | undefined): { context: string; href: string; shuffle: boolean; all: boolean } | null => {
  try {
    const ui = JSON.parse(text || 'null') as { c?: unknown; h?: unknown; s?: unknown; a?: unknown } | null;
    if (!ui || typeof ui.c !== 'string' || typeof ui.h !== 'string') return null;
    return { context: ui.c, href: ui.h, shuffle: ui.s === true, all: ui.a === true };
  } catch {
    return null;
  }
};

const playFailed = (error: unknown) => {
  if ((error as Error)?.name !== 'AbortError') console.error('No se pudo reproducir:', error);
};

export default function MusicPlayer() {
  const {
    currentSong,
    isPlaying,
    togglePlay,
    playNext,
    playPrevious,
    repeatMode,
    setRepeatMode,
    isShuffle,
    toggleShuffle,
    playingContext,
    playingContextHref,
    toggleSongFavorite,
    isPlayerVisible,
    setPlayerVisible,
    playbackHistory,
    playbackQueue,
    upNext,
    songs,
    areSongsLoading,
    adoptPlayback,
    userProfile,
  } = useCourse();
  const router = useRouter();
  const audioRef = useRef<HTMLAudioElement>(null);
  /** Quién pone el sonido de la canción en curso. */
  const native = useRef(false);
  const active = (): Engine | null => (native.current ? nativeAudio : audioRef.current);
  const [audioSrc, setAudioSrc] = useState<string | undefined>(undefined);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(savedVolume);
  const [isMuted, setIsMuted] = useState(false);
  const [isNowPlayingOpen, setNowPlayingOpen] = useState(false);

  const songName = currentSong ? songTitle(currentSong) : '';
  const artistName = artistLabel(currentSong?.artist);

  // Espejos del estado/acciones del contexto para poder usarlos dentro de
  // callbacks asíncronos sin recrearlos ni arrastrar cierres obsoletos.
  const playNextRef = useRef(playNext);
  const togglePlayRef = useRef(togglePlay);
  const isPlayingRef = useRef(isPlaying);
  const skipAttemptsRef = useRef(0);
  /** De qué canción es el audio: al cambiar, el <audio> sigue un instante con la anterior. */
  const sourceRef = useRef<{ src: string; songId: string } | null>(null);
  /** Sube cuando el motor de Android no pudo con la canción en curso: se vuelve a cargar, ya con el <audio>. */
  const [fallbackTick, setFallbackTick] = useState(0);

  useEffect(() => {
    playNextRef.current = playNext;
    togglePlayRef.current = togglePlay;
    isPlayingRef.current = isPlaying;
  });

  // Una canción sin audio utilizable (un archivo que ya no está o una descarga
  // corrupta) dejaba el reproductor congelado al final de la pista anterior:
  // aquí se salta sola en lugar de quedarse parada.
  const skipUnplayableSong = useCallback(() => {
    if (!isPlayingRef.current) return;
    if (skipAttemptsRef.current >= MAX_CONSECUTIVE_SKIPS) {
      skipAttemptsRef.current = 0;
      togglePlayRef.current();
      return;
    }
    skipAttemptsRef.current += 1;
    playNextRef.current();
  }, []);

  useEffect(() => {
    let release = () => undefined as void;
    let cancelled = false;
    const song = currentSong;

    if (!song) {
      setAudioSrc(undefined);
      nativeAudio?.stop();
      native.current = false;
      return;
    }

    if (webOnly !== song.id) webOnly = null;
    const track = nativeAudio && trackOf(song);
    if (nativeAudio && track) {
      native.current = true;
      audioRef.current?.pause();
      setAudioSrc(undefined);
      // Si ya la tiene (siguió sin la página y esta la adoptó), no se le manda nada.
      if (nativeAudio.track?.id !== song.id) {
        setProgress(0);
        setDuration(0);
        nativeAudio.load(track, { play: isPlayingRef.current, cover: coverPath(song.id, song.owner) ?? '' }).catch(() => {
          webOnly = song.id;
          if (!cancelled) setFallbackTick((n) => n + 1);
        });
      }
      return () => {
        cancelled = true;
      };
    }

    native.current = false;
    nativeAudio?.stop();
    playable('cancion', song.id, song.owner)
      .then((audio) => {
        if (cancelled) return audio?.release();
        if (!audio) {
          setAudioSrc(undefined);
          skipUnplayableSong();
          return;
        }
        release = audio.release;
        sourceRef.current = { src: audio.url, songId: song.id };
        setAudioSrc(audio.url);
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('No se pudo leer el audio de la canción:', error);
        setAudioSrc(undefined);
        skipUnplayableSong();
      });

    return () => {
      cancelled = true;
      release();
    };
  }, [currentSong?.id, skipUnplayableSong, fallbackTick]);

  useEffect(() => {
    if (native.current && nativeAudio) {
      if (!isPlaying) listening.pause();
      // Al cargar o adoptar una canción el motor ya queda como toca; aquí solo llegan los cambios.
      if (nativeAudio.track?.id !== currentSong?.id || nativeAudio.paused === !isPlaying) return;
      if (isPlaying) nativeAudio.play().catch(playFailed);
      else nativeAudio.pause();
      return;
    }
    const audio = audioRef.current;
    if (!audio || !audioSrc) return;
    if (isPlaying) audio.play().catch(playFailed);
    else audio.pause();
  }, [isPlaying, audioSrc, currentSong?.id]);

  useEffect(() => {
    const level = isMuted ? 0 : volume;
    if (audioRef.current) audioRef.current.volume = level;
    if (nativeAudio) nativeAudio.volume = level;
  }, [volume, isMuted, audioSrc]);
  useEffect(() => {
    try {
      localStorage.setItem(VOLUME_KEY, String(volume));
    } catch {
      /* se oye igual */
    }
  }, [volume]);

  const handleTimeUpdate = () => {
    const audio = active();
    if (!audio) return;
    setProgress(audio.currentTime);
    setDuration(audio.duration);
    // Otras vistas (letras, escucha previa) siguen el avance desde aquí.
    playbackClock.publish(audio.currentTime, audio.duration);
    if (!IS_ANDROID) nowPlaying.tick(MUSIC);
    if (audio.paused || !currentSong) return;
    // Suena de verdad: la cuenta de las que no se dejaron empieza de nuevo.
    if (audio.currentTime > 0) skipAttemptsRef.current = 0;
    // Estadísticas de escucha (1.8.0): solo lo que suena de verdad.
    const listId = playlistIdFromHref(playingContextHref);
    listening.tick({
      owner: userProfile?.id,
      song: currentSong,
      list: listId ? { id: listId, name: playingContext } : null,
      time: audio.currentTime,
      duration: audio.duration,
      rate: audio.playbackRate,
    });
  };

  // Lo escuchado se guarda también al ocultar o cerrar la ventana.
  useEffect(() => {
    installListeningGuards();
    return () => listening.pause();
  }, []);

  // …y pueden pedir un salto sin tener acceso al <audio>.
  useEffect(
    () =>
      playbackClock.registerSeek((seconds) => {
        const audio = active();
        if (!audio) return;
        audio.currentTime = seconds;
        setProgress(seconds);
        playbackClock.publish(seconds, audio.duration);
      }),
    []
  );

  const handleProgressChange = (value: number[]) => playbackClock.seek(value[0]);

  const handleEnded = () => {
    // Terminó: si vuelve a sonar (repetir), es otra reproducción.
    listening.ended();
    const audio = active();
    if (!audio || repeatMode.mode === 'off' || (repeatMode.mode === 'finite' && repeatMode.count <= 0)) {
      // Sin repetición: siguiente de la cola; si la cola se agotó, playNext elige una de la biblioteca.
      playNext();
      return;
    }
    // Al agotarse el contador el modo pasa a 'off': el siguiente final ya cae en playNext.
    if (repeatMode.mode === 'finite') setRepeatMode(repeatMode.count > 1 ? { mode: 'finite', count: repeatMode.count - 1 } : { mode: 'off' });
    audio.currentTime = 0;
    audio.play().catch(playFailed);
  };

  // El archivo existe pero el navegador no puede decodificarlo (descarga
  // truncada, contenedor roto): se salta igual que si faltara.
  const handleAudioError = () => {
    const audio = audioRef.current;
    if (!audio || !audioSrc || audio.src !== audioSrc) return;
    console.warn('Audio ilegible, se salta a la siguiente canción:', currentSong?.fileName);
    skipUnplayableSong();
  };

  const isBackButtonDisabled = isShuffle && playbackHistory.length === 0;
  const handlePreviousClick = () => {
    const audio = active();
    if (audio && audio.currentTime >= 5) audio.currentTime = 0;
    else playPrevious();
  };

  // ---- Repetir: cada toque, una vez más; mantener pulsado (o el teclado), siempre; encendido, un toque lo apaga ----
  const pressedAt = useRef(0);
  const taps = useRef(0);
  const tapsTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(tapsTimer.current), []);
  const pressRepeat = (long: boolean) => {
    window.clearTimeout(tapsTimer.current);
    if (long || repeatMode.mode !== 'off') {
      taps.current = 0;
      setRepeatMode({ mode: long && repeatMode.mode !== 'infinite' ? 'infinite' : 'off' });
      return;
    }
    taps.current += 1;
    tapsTimer.current = window.setTimeout(() => {
      setRepeatMode({ mode: 'finite', count: taps.current });
      taps.current = 0;
    }, MORE_TAPS_MS);
  };

  // ---- Android: lo que cuenta el motor de música ----

  /** El motor siguió sin la página (Frame cerrada u oculta): la página se pone al día con lo que suena. */
  const adoptFromEngine = (event: NativeEvent) => {
    const song = songs.find((s) => s.id === event.id);
    const track = song && trackOf(song);
    if (!track || !nativeAudio) return;
    let from: Parameters<typeof adoptPlayback>[2];
    if (!currentSong) {
      // Frame se abrió de nuevo: hace falta la respuesta completa, con de dónde salía la cola.
      const ui = readUi(event.ui);
      if (!ui) return;
      const rep = event.rep ?? 0;
      from = {
        context: ui.context,
        href: ui.href,
        shuffle: ui.shuffle,
        repeat: rep < 0 ? { mode: 'infinite' } : rep > 0 ? { mode: 'finite', count: rep } : { mode: 'off' },
        queue: ui.all ? null : event.queue ?? null,
      };
    }
    nativeAudio.adopt(track, event);
    native.current = true;
    audioRef.current?.pause();
    setAudioSrc(undefined);
    // En pausa el motor no cuenta el avance: la barra se pone ya donde va.
    setProgress(nativeAudio.currentTime);
    setDuration(nativeAudio.duration);
    playbackClock.publish(nativeAudio.currentTime, nativeAudio.duration);
    adoptPlayback(track.id, event.playing === true, from);
  };

  const onEngine = (event: NativeEvent) => {
    if (!nativeAudio) return;
    if (event.t === 'heard') {
      // Lo que sonó con Frame cerrada u oculta, a las estadísticas de escucha. Por tandas: la que ya se apuntó, solo se contesta.
      const batch = event.batch ?? '';
      if (listening.taking(batch))
        for (const [id, seconds, length, said, done] of event.list ?? []) {
          const song = songs.find((s) => s.id === id);
          const ui = readUi(said);
          const listId = playlistIdFromHref(ui?.href);
          if (song) listening.heard({ owner: userProfile?.id, song, list: listId && ui ? { id: listId, name: ui.context } : null, duration: length }, seconds, done === true);
        }
      nativeAudio.took(batch);
      return;
    }
    if (event.t === 'idle') {
      // El motor se apagó (media hora en pausa, el aviso descartado): aquí queda en pausa, donde iba.
      if (native.current && nativeAudio.track && !nativeAudio.paused) {
        nativeAudio.paused = true;
        if (isPlaying) togglePlay();
      }
      return;
    }
    // Lo que el motor ya resolvió solo no se resuelve otra vez: la página lo adopta cuando él cuente qué suena.
    if (!event.id || event.alone) return;
    const mine = native.current && event.id === currentSong?.id && event.id === nativeAudio.track?.id;
    if (event.t === 'state') {
      if (!mine) {
        if (event.id !== currentSong?.id) adoptFromEngine(event);
        return;
      }
      nativeAudio.apply(event);
      // Pausado o reanudado desde el aviso, la pantalla de bloqueo, los auriculares o por una llamada.
      if (typeof event.playing === 'boolean' && event.playing !== isPlaying) {
        nativeAudio.paused = !event.playing;
        togglePlay();
      }
      // Una repetición que el motor ya gastó sin la página.
      if (repeatMode.mode === 'finite' && typeof event.rep === 'number' && event.rep >= 0 && event.rep !== repeatMode.count) {
        setRepeatMode(event.rep > 0 ? { mode: 'finite', count: event.rep } : { mode: 'off' });
      }
      handleTimeUpdate();
      return;
    }
    if (!mine) return;
    if (event.t === 'error') {
      // No pudo con el archivo: que lo intente el <audio> de la página.
      webOnly = event.id;
      setFallbackTick((n) => n + 1);
    } else if (event.t === 'ended') handleEnded();
    else if (event.t === 'next') playNext();
    else handlePreviousClick();
  };
  const onEngineRef = useRef(onEngine);
  useEffect(() => {
    onEngineRef.current = onEngine;
  });
  useEffect(() => {
    const off = onNativePlayback((event) => onEngineRef.current(event));
    return () => {
      off();
      nativeAudio?.stop();
    };
  }, []);

  // Al abrir Frame, y cada vez que vuelve a la vista, se le pregunta al motor qué suena, por si siguió sin la página.
  useEffect(() => {
    if (areSongsLoading || !nativeAudio) return;
    const ask = () => {
      if (document.visibilityState === 'visible') nativeAudio?.query();
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => document.removeEventListener('visibilitychange', ask);
  }, [areSongsLoading]);

  // El motor guarda de reserva las que seguirían, en el orden en que las pondría la página, para seguir solo sin ella.
  useEffect(() => {
    if (!currentSong || !nativeAudio) return;
    const list: NativeTrack[] = [];
    for (const song of upNext().songs) {
      const track = trackOf(song);
      if (track) list.push(track);
      if (list.length >= NATIVE_UPCOMING) break;
    }
    const repeat = repeatMode.mode === 'infinite' ? -1 : repeatMode.mode === 'finite' ? repeatMode.count : 0;
    const ui = JSON.stringify({ c: playingContext, h: playingContextHref, s: isShuffle, a: playbackQueue.length >= songs.length });
    nativeAudio.setUpcoming(list, repeat, ui);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSong?.id, upNext, playbackQueue, songs, isShuffle, repeatMode, playingContext, playingContextHref]);

  // ---- Windows: lo que suena, en los controles del sistema (2.0.3): su panel, teclas multimedia, auriculares ----

  // Los mandos, siempre los del último render. `isPlayingRef` se adelanta: dos
  // pulsaciones seguidas antes de repintar no pueden anularse entre sí.
  const controlsRef = useRef<NowPlayingActions | null>(null);
  useEffect(() => {
    const turn = (on: boolean) => () => {
      if (isPlayingRef.current === on) return;
      isPlayingRef.current = on;
      togglePlay();
    };
    controlsRef.current = {
      play: turn(true),
      pause: turn(false),
      next: playNext,
      previous: () => {
        // Sin anterior a la que volver, la canción empieza de nuevo.
        if (isBackButtonDisabled) playbackClock.seek(0);
        else handlePreviousClick();
      },
      seek: (seconds) => playbackClock.seek(seconds),
      shuffle: (on) => {
        if (on !== isShuffle) toggleShuffle();
      },
      repeat: (on) => {
        if (on !== (repeatMode.mode !== 'off')) setRepeatMode({ mode: on ? 'infinite' : 'off' });
      },
    };
  });

  const hasMoreSongs = songs.length > 1;
  const isRepeating = repeatMode.mode !== 'off';
  useEffect(() => {
    if (IS_ANDROID) return; // allí los pone el motor
    if (!currentSong) {
      nowPlaying.release(MUSIC);
      return;
    }
    const song = currentSong;
    // El <audio>, solo si ya es el de esta canción (ver `sourceRef`).
    const own = () => {
      const audio = audioRef.current;
      const source = sourceRef.current;
      return audio && source?.songId === song.id && audio.currentSrc === source.src ? audio : null;
    };
    nowPlaying.publish(
      MUSIC,
      {
        id: song.id,
        title: songTitle(song),
        // Sin relleno: con el artista y el álbum de verdad, las apps que
        // buscan la letra por su cuenta la encuentran.
        artist: isJunkTag(song.artist) || song.artist === UNKNOWN_ARTIST ? '' : song.artist.trim(),
        album: isJunkTag(song.album) ? '' : song.album.trim(),
        cover: song.picture,
        playing: isPlaying,
        position: () => own()?.currentTime ?? 0,
        duration: () => own()?.duration || song.duration || 0,
        shuffle: isShuffle,
        repeat: isRepeating,
      },
      {
        play: () => controlsRef.current?.play(),
        pause: () => controlsRef.current?.pause(),
        next: hasMoreSongs ? () => controlsRef.current?.next?.() : undefined,
        previous: () => controlsRef.current?.previous?.(),
        seek: (seconds) => controlsRef.current?.seek?.(seconds),
        shuffle: (on) => controlsRef.current?.shuffle?.(on),
        repeat: (on) => controlsRef.current?.repeat?.(on),
      }
    );
  }, [currentSong, isPlaying, isShuffle, isRepeating, hasMoreSongs]);
  useEffect(() => () => void (IS_ANDROID || nowPlaying.release(MUSIC)), []);
  const refreshControls = () => {
    if (!IS_ANDROID) nowPlaying.refresh(MUSIC);
  };

  // ---- El título que no cabe se desliza ----
  const titleContainerRef = useRef<HTMLDivElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);
  useLayoutEffect(() => {
    const container = titleContainerRef.current;
    if (!container || !isPlayerVisible) {
      setIsOverflowing(false);
      return;
    }
    // El ancho del texto suelto, sin que cuente cómo esté ahora el de la barra.
    const measure = document.createElement('span');
    measure.className = 'invisible absolute whitespace-nowrap text-lg font-semibold';
    measure.textContent = songName;
    document.body.appendChild(measure);
    setIsOverflowing(measure.offsetWidth > container.clientWidth);
    measure.remove();
  }, [songName, isPlayerVisible]);

  if (!currentSong) return null;

  // ---- Piezas comunes a la barra de la computadora y la tablet, y a la del celular ----
  const parts = (
    <>
      <NowPlayingView open={isNowPlayingOpen} onClose={() => setNowPlayingOpen(false)} />
      <audio
        ref={audioRef}
        src={audioSrc}
        onTimeUpdate={handleTimeUpdate}
        onLoadedMetadata={() => {
          handleTimeUpdate();
          refreshControls();
        }}
        onPlaying={refreshControls}
        onSeeked={refreshControls}
        onEnded={handleEnded}
        onPause={() => listening.pause()}
        onError={handleAudioError}
      />
    </>
  );
  const cover = (size: string) => (
    <div className={cn('relative flex shrink-0 items-center justify-center rounded-md bg-accent', size)}>
      {currentSong.picture ? (
        <Image src={currentSong.picture} alt={songName} layout="fill" objectFit="cover" className="rounded-md" />
      ) : (
        <Music className="h-8 w-8 text-primary" />
      )}
    </div>
  );
  const titles = (spacing: string) => (
    <div className={cn('min-w-0 flex-1 overflow-hidden', spacing)}>
      <div ref={titleContainerRef} className="relative h-7 w-full overflow-hidden">
        <p className={cn('absolute left-0 top-0 whitespace-nowrap text-lg font-semibold text-foreground', isOverflowing && 'animate-marquee')}>
          {songName}
          {isOverflowing && <span className="inline-block w-8" />}
          {isOverflowing && <span aria-hidden>{songName}</span>}
        </p>
      </div>
      {/* El artista, no el formato: "LOCAL - MP3" era el mismo texto en las mil canciones.
          `truncate` lo corta con puntos suspensivos antes de invadir los controles. */}
      <p className="truncate text-xs font-semibold text-primary" title={artistName}>
        {artistName}
      </p>
    </div>
  );
  /** Aleatorio, anterior, reproducir, siguiente y repetir. `button`: el tamaño de los cuatro pequeños. */
  const controls = (className: string, button: string, play: string) => (
    <div className={cn('flex shrink-0 items-center', className)}>
      <Button
        variant="ghost"
        size="icon"
        className={cn(button, isShuffle && 'border border-primary bg-primary/20 text-primary')}
        onClick={toggleShuffle}
        title={tr('Aleatorio')}
        aria-pressed={isShuffle}
      >
        <Shuffle className="h-5 w-5" />
      </Button>
      <Button variant="ghost" size="icon" className={button} onClick={handlePreviousClick} disabled={isBackButtonDisabled} aria-label={tr('Anterior')}>
        <SkipBack className="h-5 w-5" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        className={cn('rounded-full bg-primary text-primary-foreground hover:bg-primary/90', play)}
        onClick={togglePlay}
        aria-label={isPlaying ? tr('Pausar') : tr('Reproducir')}
      >
        {isPlaying ? <Pause className="h-6 w-6 fill-primary-foreground" /> : <Play className="h-6 w-6 fill-primary-foreground" />}
      </Button>
      <Button variant="ghost" size="icon" className={button} onClick={playNext} aria-label={tr('Siguiente')}>
        <SkipForward className="h-5 w-5" />
      </Button>
      {/* Con eventos de puntero (2.0.1): con el dedo, los de ratón llegan juntos al soltar y la pulsación larga no existía. */}
      <Button
        variant="ghost"
        size="icon"
        className={cn(button, 'relative touch-none select-none', isRepeating && 'border border-primary bg-primary/20 text-primary')}
        onPointerDown={() => (pressedAt.current = performance.now())}
        onPointerUp={() => {
          if (pressedAt.current) pressRepeat(performance.now() - pressedAt.current >= LONG_PRESS_MS);
          pressedAt.current = 0;
        }}
        onClick={(event) => event.detail === 0 && pressRepeat(true)} // con el teclado no hay toques que contar
        onContextMenu={(event) => event.preventDefault()}
        aria-label={tr('Repetir')}
        aria-pressed={isRepeating}
      >
        <Repeat className="h-5 w-5" />
        {repeatMode.mode === 'finite' && repeatMode.count > 0 && (
          <span className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 select-none rounded-full bg-primary px-1 text-[10px] font-bold leading-4 text-primary-foreground">
            {repeatMode.count}
          </span>
        )}
      </Button>
    </div>
  );
  const progressBar = (className: string) => (
    <div className={cn('flex min-w-0 items-center gap-2 text-xs text-muted-foreground', className)}>
      <span className="android:tabular-nums">{formatClock(progress)}</span>
      <Slider value={[progress]} max={duration || 0} step={1} onValueChange={handleProgressChange} aria-label={tr('Avance de la canción')} />
      <span className="android:tabular-nums">{formatClock(duration)}</span>
    </div>
  );
  const toggleFavorite = () => toggleSongFavorite(currentSong.id);
  // Lleva a la playlist (o a Música) y ubica la canción que suena, con el mismo parpadeo azul de «Próxima tarea».
  const goToContext = () => router.push(withSong(playingContextHref, currentSong.id));

  // ---- Celular (2.0.1, Diego: «se ve muy saturada, hay partes que se superponen») ----
  // A la vista solo la canción (portada, título y artista), el avance y los cinco controles. Favorita,
  // la vista a pantalla completa, de dónde sale lo que suena y ocultar la barra van en el menú de la
  // esquina. En vertical, tres filas; en horizontal, una (la del medio lleva controles y avance).
  if (IS_PHONE) {
    return (
      <div
        className={cn(
          'flex-shrink-0 overflow-hidden border-t border-border bg-card transition-all duration-500 ease-in-out',
          isPlayerVisible ? 'max-h-[148px] sm:max-h-[88px]' : 'max-h-0 !border-t-0'
        )}
      >
        <div className="relative flex h-[148px] flex-col justify-center gap-2 px-3 sm:h-[88px] sm:flex-row sm:items-center sm:gap-4 sm:pl-4 sm:pr-14">
          {parts}
          <div className="flex min-w-0 items-center gap-3 pr-11 sm:w-1/4 sm:shrink-0 sm:pr-0">
            {cover('h-12 w-12')}
            {titles('space-y-0.5')}
          </div>
          {/* En vertical, el avance y debajo los controles; en horizontal, al revés. */}
          <div className="flex min-w-0 flex-col gap-1.5 sm:flex-1 sm:flex-col-reverse sm:gap-0.5">
            {progressBar('px-1 sm:px-0')}
            {controls('justify-between px-4 sm:justify-center sm:gap-5 sm:px-0', 'h-10 w-10', 'h-12 w-12 sm:h-10 sm:w-10')}
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="absolute right-1.5 top-3 h-10 w-10 text-muted-foreground sm:right-2 sm:top-1/2 sm:-translate-y-1/2"
                title={tr('Más opciones')}
                aria-label={tr('Más opciones')}
              >
                <EllipsisVertical className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top" className="w-60">
              <DropdownMenuItem className="py-2.5" onSelect={toggleFavorite}>
                <Heart className={cn('mr-2 h-4 w-4 text-primary', currentSong.isFavorite && 'fill-primary')} />
                {currentSong.isFavorite ? tr('Quitar de favoritas') : tr('Marcar como favorita')}
              </DropdownMenuItem>
              <DropdownMenuItem className="py-2.5" onSelect={() => setNowPlayingOpen(true)}>
                <Maximize2 className="mr-2 h-4 w-4 text-primary" />
                {tr('Letra y portada')}
              </DropdownMenuItem>
              {playingContext && (
                <DropdownMenuItem className="py-2.5" onSelect={goToContext}>
                  <ListMusic className="mr-2 h-4 w-4 text-primary" />
                  <span className="truncate">{tr('Ir a {place}', { place: playbackContextLabel(playingContext) })}</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="py-2.5" onSelect={() => setPlayerVisible(false)}>
                <ChevronDown className="mr-2 h-4 w-4 text-primary" />
                {tr('Ocultar el reproductor')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex-shrink-0 transition-all duration-500 ease-in-out overflow-hidden bg-card border-t border-border',
        isPlayerVisible ? 'max-h-[120px]' : 'max-h-0 !border-t-0'
      )}
    >
      {/* Estrecha (menos de 640 px), la barra va en dos filas (1.1.8): portada, título y corazón arriba; controles y
          avance abajo, sin volumen. */}
      <div className="group relative flex h-[120px] flex-wrap content-center items-center gap-x-3 gap-y-1 px-3 sm:flex-nowrap sm:gap-4 sm:px-4">
        {parts}

        <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-300">
          <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => setPlayerVisible(false)} aria-label={tr('Ocultar el reproductor')}>
            <ChevronDown className="h-5 w-5 text-muted-foreground" />
          </Button>
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-3 pr-8 sm:w-1/4 sm:flex-none sm:gap-4 sm:pr-0">
          {cover('h-12 w-12 sm:h-20 sm:w-20')}
          {titles('space-y-2')}
        </div>

        <div className="order-3 flex w-full items-center gap-2 sm:order-none sm:w-1/2 sm:flex-col sm:gap-4">
          {controls('gap-1 sm:gap-4', 'h-8 w-8', 'h-12 w-12')}
          {progressBar('flex-1 sm:w-full')}
        </div>

        <div className="order-2 flex items-center justify-end gap-1 sm:order-none sm:w-1/4 sm:flex-col sm:justify-center">
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="icon" className="hidden sm:inline-flex" onClick={() => setIsMuted((was) => !was)} aria-label={tr('Silenciar')} aria-pressed={isMuted}>
              {isMuted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
            </Button>
            <Slider
              value={[isMuted ? 0 : volume]}
              max={1}
              step={0.05}
              onValueChange={(value) => {
                setVolume(value[0]);
                if (isMuted && value[0] > 0) setIsMuted(false);
              }}
              className="hidden w-24 sm:flex"
              aria-label={tr('Volumen')}
            />
            <Button variant="ghost" size="icon" onClick={toggleFavorite} title={tr('Favorita')} aria-pressed={currentSong.isFavorite === true}>
              <Heart className={cn('h-5 w-5', currentSong.isFavorite && 'fill-primary text-primary')} />
            </Button>
          </div>
          {/* Vista «Reproduciendo»: portada grande y letra sincronizada. */}
          <Button
            variant="ghost"
            size="icon"
            className="absolute bottom-2 right-2 h-7 w-7 text-muted-foreground hover:text-primary"
            onClick={() => setNowPlayingOpen(true)}
            title={tr('Ver la canción a pantalla completa, con su letra')}
            aria-label={tr('Abrir la vista Reproduciendo')}
          >
            <Maximize2 className="h-4 w-4" />
          </Button>
          {playingContext && (
            // De dónde sale lo que suena. Al pulsarlo se vuelve ahí: la playlist en curso o la biblioteca central.
            <button
              type="button"
              onClick={goToContext}
              title={tr('Ir a {place}', { place: playbackContextLabel(playingContext) })}
              className="w-full truncate rounded px-2 text-center text-xs font-semibold text-muted-foreground transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {playbackContextLabel(playingContext)}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
