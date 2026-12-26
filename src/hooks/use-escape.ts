import { useEffect, useRef } from 'react';

// Escape (y, en Android, Atrás) cierra lo último que se abrió, y solo eso. Los recuadros y los menús ya lo hacen por su
// cuenta y lo anotan (`defaultPrevented`); esto es para lo demás: la canción a pantalla completa, una selección, el menú.
const open: { current: () => void }[] = [];

function onKey(event: KeyboardEvent): void {
  const last = open[open.length - 1];
  if (event.key !== 'Escape' || event.defaultPrevented || !last) return;
  event.preventDefault();
  last.current();
}

export function useEscape(active: boolean, close: () => void): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!active) return;
    open.push(latest);
    window.addEventListener('keydown', onKey); // la misma función: por muchas que haya, se oye una vez
    return () => {
      open.splice(open.indexOf(latest), 1);
      if (open.length === 0) window.removeEventListener('keydown', onKey);
    };
  }, [active]);
}
