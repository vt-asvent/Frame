// ============================================================
// Vídeos de estudio de la interfaz Enfoque.
//
// Guarda la FICHA del vídeo (título, canal, duración), no el vídeo: se ve
// siempre con el reproductor de YouTube.
//
// Vive en localStorage y no en el contexto general porque es una lista corta,
// propia de una sola pantalla, y nada más de la app la consulta.
// ============================================================

import { imageUrl, saveImage } from '@/data/images';
import { publicFetch } from '@/lib/capped-fetch';
import { blobToDataUrl } from '@/lib/data-url';
import { webPage } from '@/lib/web-page';
import { activeProfileId } from '@/lib/active-profile';
import { safeWrite } from '@/lib/safe-storage';
import type { StudyVideo } from '@/types';
import { tr } from '@/lib/i18n';

/**
 * Tope de vídeos guardados.
 *
 * Es un estante de repaso, no una videoteca: pasados unos treinta la lista
 * deja de ser útil para encontrar nada. El tope avisa en vez de romperse.
 */
export const MAX_STUDY_VIDEOS = 30;

const storageKey = (uid: string) => `studyVideos_${uid}`;

export function readStudyVideos(uid: string | null | undefined): StudyVideo[] {
  if (!uid) return [];
  try {
    const raw = localStorage.getItem(storageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StudyVideo[]).filter((v) => v && v.id) : [];
  } catch {
    return [];
  }
}

export function writeStudyVideos(uid: string | null | undefined, videos: StudyVideo[]): void {
  if (uid) safeWrite(storageKey(uid), videos); // el tope se mira al añadir: los de dos equipos juntos pueden pasarlo
}

/** Miniatura oficial de YouTube. Requiere internet; si falla se pinta un icono. */
export const videoThumbnail = (id: string): string => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

const thumbKey = (id: string) => `videoThumb_${id}`;
const inFlight = new Map<string, Promise<string | null>>();

/**
 * Miniatura del vídeo, guardada en el equipo.
 *
 * Se baja una vez y se guarda: después aparece al instante y también sin conexión.
 */
export function cachedVideoThumbnail(id: string): Promise<string | null> {
  const running = inFlight.get(id);
  if (running) return running;
  const task = (async () => {
    const who = activeProfileId();
    const stored = imageUrl(thumbKey(id), who);
    if (stored) return stored;
    for (const size of ['mqdefault', 'hqdefault', 'default']) {
      try {
        const resp = await publicFetch(`https://i.ytimg.com/vi/${id}/${size}.jpg`);
        const picture = await resp.blob();
        if (resp.ok && picture.type.startsWith('image/')) {
          const dataUrl = await blobToDataUrl(picture);
          await saveImage(thumbKey(id), dataUrl, { who }).catch(() => undefined);
          return dataUrl;
        }
      } catch {
        /* se prueba el siguiente tamaño */
      }
    }
    return null;
  })().finally(() => inFlight.delete(id));
  inFlight.set(id, task);
  return task;
}

const videoWatchUrl = (id: string): string => `https://www.youtube.com/watch?v=${id}`;

/** "7:05" a partir de segundos. Cadena vacía si no se conoce la duración. */
export function formatVideoDuration(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds)) return '';
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${minutes}:${String(rest).padStart(2, '0')}`;
}

/** Aviso a cualquier pantalla que muestre la lista (el panel de Enfoque). */
export const STUDY_VIDEOS_EVENT = 'frame-study-videos-changed';

function notifyStudyVideosChanged(): void {
  window.dispatchEvent(new Event(STUDY_VIDEOS_EVENT));
}

type AddVideoResult = 'added' | 'duplicate' | 'full';

/**
 * Alta de un vídeo desde cualquier sitio (el panel de Enfoque o la interfaz
 * YouTube). Devuelve por qué NO se añadió, para que quien llame lo explique.
 */
export function addStudyVideo(uid: string | null | undefined, video: StudyVideo): AddVideoResult {
  const current = readStudyVideos(uid);
  if (current.some((v) => v.id === video.id)) return 'duplicate';
  if (current.length >= MAX_STUDY_VIDEOS) return 'full';
  writeStudyVideos(uid, [video, ...current]);
  notifyStudyVideosChanged();
  return 'added';
}

export interface YoutubeVideoInfo {
  id: string;
  title: string;
  uploader: string;
  /** Segundos; 0 si no se pudo saber. */
  duration: number;
}

/** Título y canal de un vídeo, de su ficha pública (oEmbed). */
export async function youtubeCard(id: string): Promise<{ title: string; uploader: string }> {
  const resp = await publicFetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(videoWatchUrl(id))}`);
  const { title, author_name } = (await resp.json()) as { title?: string; author_name?: string };
  return { title: title?.trim() || tr('Vídeo de YouTube'), uploader: author_name?.trim() || '' };
}

/** Lo mismo y su duración, que solo dice la propia página del vídeo (si no aparece, queda en 0). */
export async function readYoutubeVideo(id: string): Promise<YoutubeVideoInfo> {
  const card = await youtubeCard(id);
  const page = await webPage(videoWatchUrl(id)).catch(() => null); // la duración es un extra
  return { id, ...card, duration: Number(page?.body.match(/"lengthSeconds":"(\d+)"/)?.[1] ?? 0) || 0 };
}

/** Identificador de YouTube dentro de una URL de vídeo. */
export function youtubeIdFromUrl(url: string): string | null {
  const watch = url.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
  if (watch) return watch[1];
  const short = url.match(/youtu\.be\/([A-Za-z0-9_-]{6,})/);
  if (short) return short[1];
  const shorts = url.match(/\/shorts\/([A-Za-z0-9_-]{6,})/);
  if (shorts) return shorts[1];
  return null;
}
