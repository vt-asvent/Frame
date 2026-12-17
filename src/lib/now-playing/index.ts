import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { loadImage } from '@/lib/cover-shrink';
import { createNowPlaying, type MediaControl, type NowPlayingOutput } from './core';

// ============================================================
// Lo que suena en Frame, en los controles multimedia del sistema (2.0.3).
//
// Dos salidas, la misma información:
//   · Windows directo (media_controls.rs): la normal. Sale como «Frame», con
//     su icono, la portada entera y el álbum.
//   · El motor web (`navigator.mediaSession`): el respaldo, si la ventana
//     arrancó con los ajustes de siempre o Windows no abre la primera.
// ============================================================

/** Lado de la portada que se entrega: nítida en cualquier panel, ligera de enviar. */
const COVER_SIDE = 600;
/** Una imagen incrustada por debajo de esto va tal cual, sin recomprimir. */
const COVER_AS_IS = 700_000;

/**
 * La portada como la quiere Windows: JPEG o PNG y, la de una canción, cuadrada
 * y centrada, igual que se ve en Frame. Null si no se puede leer.
 */
async function systemCover(src: string, video: boolean): Promise<string | null> {
  const img = await loadImage(src);
  const { naturalWidth: width, naturalHeight: height } = img;
  if (!width || !height) return null;
  const embedded = /^data:image\/(?:jpe?g|png);base64,/i.exec(src);
  const square = Math.abs(width - height) <= Math.max(width, height) * 0.02;
  if (embedded && (video || square) && src.length < COVER_AS_IS) return src.slice(embedded[0].length);

  const side = Math.min(width, height);
  const [cropW, cropH] = video ? [width, height] : [side, side];
  const scale = Math.min(1, COVER_SIDE / Math.max(cropW, cropH));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(cropW * scale));
  canvas.height = Math.max(1, Math.round(cropH * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // Fondo oscuro por si la imagen trae transparencia (JPEG no la admite).
  ctx.fillStyle = '#111114';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, (width - cropW) / 2, (height - cropH) / 2, cropW, cropH, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.9).split(',')[1] || null;
}

const windowsOutput: NowPlayingOutput = {
  show: (now, cover) => invoke('media_controls_set', { now, cover }),
  clear: () => invoke('media_controls_clear'),
};

/**
 * El motor web ya sabe pausar, seguir y por dónde va; aquí solo se le da lo que
 * no sabe: los datos y los botones de siguiente, anterior y saltar. La pausa se
 * le deja a él a propósito: si la hace la página, retira la sesión de Windows y
 * la tecla de reproducir deja de funcionar.
 */
const WEB_ACTIONS: [MediaSessionAction, (details: MediaSessionActionDetails) => MediaControl, 'canNext' | 'canPrevious' | 'canSeek'][] = [
  ['nexttrack', () => ({ action: 'next' }), 'canNext'],
  ['previoustrack', () => ({ action: 'previous' }), 'canPrevious'],
  ['seekto', (details) => ({ action: 'seek', position: details.seekTime }), 'canSeek'],
];

const webOutput: NowPlayingOutput = {
  async show(now, _cover, info) {
    const session = navigator.mediaSession;
    if (!session) return;
    // Lo que el motor ya publica entero (YouTube incrustado) se deja como está.
    if (info.foreign) return webOutput.clear();
    session.metadata = new MediaMetadata({
      title: now.title,
      artist: now.artist,
      album: now.album,
      artwork: info.cover ? [{ src: info.cover }] : [],
    });
    for (const [action, control, needs] of WEB_ACTIONS) {
      session.setActionHandler(action, now[needs] ? (details) => nowPlaying.control(control(details)) : null);
    }
  },
  async clear() {
    const session = navigator.mediaSession;
    if (!session) return;
    session.metadata = null;
    for (const [action] of WEB_ACTIONS) session.setActionHandler(action, null);
  },
};

let listening = false;
/** Fallos seguidos de Windows al abrir: puede estar arrancando; si insiste, al respaldo. */
let refused = 0;
const MAX_REFUSED = 3;

async function open(): Promise<NowPlayingOutput> {
  if (!isTauri()) return webOutput;
  if (!listening) {
    await listen<MediaControl>('media-control', ({ payload }) => nowPlaying.control(payload));
    listening = true;
    // Al recargar la página (cambiar de cuenta) la música calla: que Windows
    // no se quede enseñando la canción de antes.
    window.addEventListener('pagehide', () => void windowsOutput.clear().catch(() => undefined));
  }
  try {
    const direct = await invoke<boolean>('media_controls_open');
    refused = 0;
    return direct ? windowsOutput : webOutput;
  } catch (error) {
    if (++refused < MAX_REFUSED) throw error;
    return webOutput;
  }
}

export const nowPlaying = createNowPlaying({ open, cover: systemCover });
