import { useEffect, useState } from 'react';
import { placeCover, useBackground, useBackgroundImage, type Background } from '@/lib/extensions/background';
import { cn } from '@/lib/utils';

/** Lo que mide una imagen, en cuanto se sabe. */
export function useNaturalSize(src: string): { width: number; height: number } | null {
  const [size, setSize] = useState<{ src: string; width: number; height: number } | null>(null);
  useEffect(() => {
    let live = true;
    const image = new Image();
    image.onload = () => live && setSize({ src, width: image.naturalWidth, height: image.naturalHeight });
    image.src = src;
    return () => {
      live = false;
    };
  }, [src]);
  return size?.src === src && size.width > 0 && size.height > 0 ? size : null;
}

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Dónde está el área de contenido de la app (lo que queda a la derecha de la barra lateral, bajo la cabecera y sobre el
 * reproductor): la marca `data-frame-content` del diseño principal. Se sigue al cambiar de tamaño.
 */
export function useContentRect(enabled: boolean): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null);
  useEffect(() => {
    if (!enabled) return setRect(null);
    let watched: Element | null = null;
    const measure = () => {
      const element = document.querySelector('[data-frame-content]');
      if (!element) return;
      if (element !== watched) {
        if (watched) observer.unobserve(watched);
        observer.observe(element);
        watched = element;
      }
      const box = element.getBoundingClientRect();
      const next = { left: Math.round(box.left), top: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) };
      setRect((prev) => (prev && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.height === next.height ? prev : next));
    };
    const observer = new ResizeObserver(measure);
    measure();
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [enabled]);
  return rect;
}

/** La imagen en una caja, con su encuadre y su velo. */
export function FramedImage({ src, width, height, look, blur }: { src: string; width: number; height: number; look: Background; blur: string }) {
  const size = useNaturalSize(src);
  return (
    <>
      <div className={cn('absolute inset-0', look.blur && blur)}>
        <img
          src={src}
          alt=""
          draggable={false}
          className={cn('pointer-events-none absolute max-w-none select-none', !size && 'inset-0 h-full w-full object-cover')}
          style={size && width > 0 && height > 0 ? placeCover(size.width, size.height, width, height, look.focus) : undefined}
        />
      </div>
      <div className="pointer-events-none absolute inset-0 bg-background" style={{ opacity: look.dim }} />
    </>
  );
}

/** Montado en el diseño principal: no pinta nada si la extensión no está activa o no hay imagen puesta. */
export default function AppBackground() {
  const look = useBackground();
  const image = useBackgroundImage();
  const rect = useContentRect(!!look && !!image);
  if (!look || !image || !rect) return null;
  return (
    <div className="pointer-events-none fixed -z-20 overflow-hidden" style={rect} aria-hidden>
      <FramedImage src={image} width={rect.width} height={rect.height} look={look} blur="scale-110 blur-lg" />
    </div>
  );
}
