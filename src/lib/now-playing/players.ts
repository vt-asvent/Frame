import { nowPlaying } from './index';
import type { NowPlayingInfo } from './core';

// ============================================================
// Los demás reproductores de Frame, en los controles del sistema: grabaciones,
// audio y vídeo adjunto o de la Biblioteca, y los vídeos de estudio.
// Cada función devuelve cómo dejar de publicarlo (al cerrar o desmontar).
// ============================================================

type Label = Pick<NowPlayingInfo, 'title' | 'artist' | 'cover' | 'video'> & {
  /** Duración conocida por fuera: los webm grabados en Frame no traen la suya. */
  duration?: number;
};

/** Un aviso o un efecto no es algo que «esté sonando» (el mismo umbral que usa el motor web). */
const MIN_SECONDS = 5;
const ELEMENT_EVENTS = ['play', 'pause', 'seeked', 'ratechange', 'durationchange', 'volumechange'] as const;
let players = 0;

/** Publica un `<audio>` o `<video>` desde que suena hasta que se suelta. */
export function publishMedia(el: HTMLMediaElement, label: () => Label): () => void {
  const id = `player-${++players}`;
  let heard = false;
  const duration = () => (Number.isFinite(el.duration) ? el.duration : (label().duration ?? 0));
  const update = () => {
    heard ||= !el.paused;
    if (!heard) return;
    if (el.muted || (duration() > 0 && duration() < MIN_SECONDS)) {
      nowPlaying.release(id);
      return;
    }
    const { title, artist, cover, video } = label();
    nowPlaying.publish(
      id,
      { id, title, artist, cover, video, playing: !el.paused, position: () => el.currentTime, duration, rate: el.playbackRate },
      {
        play: () => void el.play().catch(() => undefined),
        pause: () => el.pause(),
        seek: (seconds) => {
          el.currentTime = seconds;
        },
      }
    );
  };
  const tick = () => nowPlaying.tick(id);
  for (const event of ELEMENT_EVENTS) el.addEventListener(event, update);
  el.addEventListener('timeupdate', tick);
  update();
  return () => {
    for (const event of ELEMENT_EVENTS) el.removeEventListener(event, update);
    el.removeEventListener('timeupdate', tick);
    nowPlaying.release(id);
  };
}

const YOUTUBE = 'https://www.youtube.com';
/** El reproductor tarda en escuchar: se le llama hasta que conteste. */
const HELLO_EVERY = 500;
const HELLO_TRIES = 60;

interface YouTubeInfo {
  playerState?: number;
  currentTime?: number;
  duration?: number;
  playbackRate?: number;
  muted?: boolean;
}

/**
 * Publica un vídeo de YouTube incrustado (`enablejsapi=1`). Se habla con él por
 * mensajes, sin cargar ningún código suyo en Frame. Si dejara de contestar, el
 * vídeo se ve igual; solo no aparece en los controles.
 */
export function publishYouTube(frame: HTMLIFrameElement, label: () => Label): () => void {
  const id = `player-${++players}`;
  const now: Required<YouTubeInfo> = { playerState: -1, currentTime: 0, duration: 0, playbackRate: 1, muted: false };
  let at = 0;
  let tries = 0;

  const post = (message: object) => frame.contentWindow?.postMessage(JSON.stringify({ id, channel: 'widget', ...message }), YOUTUBE);
  const order = (func: string, ...args: unknown[]) => post({ event: 'command', func, args });
  const playing = () => now.playerState === 1 || now.playerState === 3;
  const position = () => now.currentTime + (now.playerState === 1 ? ((performance.now() - at) / 1000) * now.playbackRate : 0);

  const update = () => {
    if (now.muted) {
      nowPlaying.release(id);
      return;
    }
    const { title, artist, cover } = label();
    nowPlaying.publish(
      id,
      {
        id,
        title,
        artist,
        cover,
        video: true,
        foreign: true,
        playing: playing(),
        position,
        duration: () => now.duration,
        rate: now.playbackRate,
      },
      {
        play: () => order('playVideo'),
        pause: () => order('pauseVideo'),
        seek: (seconds) => {
          order('seekTo', seconds, true);
          // Tarda en confirmarlo, y en pausa ni avisa: vale lo pedido.
          now.currentTime = seconds;
          at = performance.now();
          update();
        },
      }
    );
  };

  const hello = setInterval(() => {
    if (++tries > HELLO_TRIES) clearInterval(hello);
    else post({ event: 'listening' });
  }, HELLO_EVERY);

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== YOUTUBE || event.source !== frame.contentWindow || typeof event.data !== 'string') return;
    let info: YouTubeInfo | null = null;
    try {
      info = JSON.parse(event.data)?.info ?? null;
    } catch {
      return;
    }
    clearInterval(hello);
    if (!info || typeof info !== 'object') return;

    const before = { ...now, position: position() };
    for (const key of ['playerState', 'currentTime', 'duration', 'playbackRate'] as const) {
      const value = info[key];
      if (typeof value === 'number' && Number.isFinite(value)) now[key] = value;
    }
    if (typeof info.muted === 'boolean') now.muted = info.muted;
    if (typeof info.currentTime === 'number' || now.playerState !== before.playerState) at = performance.now();

    const jumped = Math.abs(position() - before.position) > 1.5;
    const same = (['playerState', 'duration', 'playbackRate', 'muted'] as const).every((key) => now[key] === before[key]);
    if (!same || jumped) update();
    else nowPlaying.tick(id);
  };
  window.addEventListener('message', onMessage);
  return () => {
    clearInterval(hello);
    window.removeEventListener('message', onMessage);
    nowPlaying.release(id);
  };
}
