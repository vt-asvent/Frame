import { useEffect, useState, useSyncExternalStore } from 'react';
import { readExtFile, writeExtFile } from '@/lib/extensions/files';
import { BACKGROUND, extKey, extRead, extWrite, onExtensionTeardown, useExtensionOn } from '@/lib/extensions/store';
import { tr } from '@/lib/i18n';

// ============================================================
// Extensión «Fondo de la app»: una imagen de la persona detrás del contenido,
// velada con el color del tema para que todo se siga leyendo. Ella elige qué
// parte se ve. Solo en este equipo.
//
// Hasta la 2.0.8 era parte de Animaciones, y guarda en el mismo sitio: quien ya
// tenía puesta su imagen la conserva.
// ============================================================

/** Qué parte de la imagen queda a la vista (0–1) y cuánto se acerca. */
export interface Focus {
  x: number;
  y: number;
  zoom: number;
}
export const CENTERED: Focus = { x: 0.5, y: 0.5, zoom: 1 };

export interface Background {
  /** Cuánto la vela el color del tema (0–1). */
  dim: number;
  blur: boolean;
  focus?: Focus;
}

/** El velo mínimo: por debajo, el texto pierde. */
export const MIN_DIM = 0.55;
export const MAX_DIM = 0.92;
const DEFAULT: Background = { dim: 0.72, blur: false };

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

// ------------------------------------------------------------
// Cómo está puesta
// ------------------------------------------------------------

interface Saved {
  background: (Background & { /** Hasta la 2.0.8 podía ser la de un mod: esa ya no está. */ source?: string }) | null;
}
/** `undefined`: aún sin leer. */
let shown: Background | null | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

function read(): Background | null {
  if (shown === undefined) {
    const saved = extRead<Partial<Saved>>(BACKGROUND, 'settings', {}).background ?? null;
    shown = saved && (saved.source ?? 'own') === 'own' ? { dim: saved.dim, blur: saved.blur, focus: saved.focus } : null;
  }
  return shown;
}

/** Cambia cómo se ve, o la quita (`null`). */
export function setBackground(change: Partial<Background> | null): void {
  const next = change && { ...(read() ?? DEFAULT), ...change };
  shown = next && {
    dim: clamp(next.dim, MIN_DIM, MAX_DIM),
    blur: next.blur,
    ...(next.focus ? { focus: { x: clamp(next.focus.x, 0, 1), y: clamp(next.focus.y, 0, 1), zoom: clamp(next.focus.zoom, 1, 4) } } : {}),
  };
  extWrite(BACKGROUND, 'settings', { background: shown } satisfies Saved);
  notify();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  // La cambió otra ventana de Frame.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== extKey(BACKGROUND, 'settings')) return;
    shown = undefined;
    fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
};
export const useBackground = (): Background | null => useSyncExternalStore(subscribe, read);

/**
 * Dónde va una imagen que cubre una caja con su encuadre: la cubre siempre entera (como `object-fit: cover`), acercada `zoom`
 * veces, y `x`/`y` dicen qué parte queda a la vista (0 = el borde izquierdo o el de arriba; 1 = el derecho o el de abajo). El
 * mismo cálculo sirve para el fondo de verdad y para el encuadre del panel: lo que se elige es lo que se ve.
 */
export function placeCover(natW: number, natH: number, boxW: number, boxH: number, focus: Focus = CENTERED) {
  const scale = Math.max(boxW / natW, boxH / natH) * clamp(focus.zoom, 1, 4);
  const [width, height] = [natW * scale, natH * scale];
  return { left: (boxW - width) * clamp(focus.x, 0, 1), top: (boxH - height) * clamp(focus.y, 0, 1), width, height };
}

// ------------------------------------------------------------
// La imagen (IndexedDB de la extensión)
// ------------------------------------------------------------

const FILE = 'background';
/** Sube cada vez que cambia, para volver a leerla. */
let version = 0;
const changed = () => {
  version++;
  notify();
};

/** La dirección de la imagen guardada, esté puesta o no; null si no hay ninguna, o si la extensión está apagada. */
export function useBackgroundImage(): string | null {
  const on = useExtensionOn(BACKGROUND);
  const now = useSyncExternalStore(subscribe, () => version);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!on) return setUrl(null);
    let made: string | null = null;
    let live = true;
    void readExtFile<Blob>(BACKGROUND, FILE).then((blob) => {
      if (live) setUrl((made = blob && URL.createObjectURL(blob)));
    });
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [on, now]);
  return url;
}

const MAX_INPUT = 30 * 1024 * 1024;
const MAX_SIDE = 2560;

/** Guarda una imagen como fondo: a lo sumo 2560 px de lado y en WebP, para que no pese ni frene el arranque. */
export async function saveBackgroundImage(file: File): Promise<void> {
  if (!file.type.startsWith('image/')) throw new Error(tr('Elige una imagen (JPG, PNG o WebP).'));
  if (file.size > MAX_INPUT) throw new Error(tr('La imagen pesa demasiado (máximo 30 MB).'));
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error(tr('No se pudo leer esa imagen.'));
  });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
  if (!blob) throw new Error(tr('No se pudo preparar la imagen.'));
  await writeExtFile(BACKGROUND, FILE, blob);
  changed();
}

export async function deleteBackgroundImage(): Promise<void> {
  await writeExtFile(BACKGROUND, FILE, null).catch(() => undefined);
  setBackground(null);
  changed();
}

// Al quitar la extensión se borra lo que guardó: lo que se ve, también.
onExtensionTeardown(BACKGROUND, () => {
  shown = null;
  changed();
});
