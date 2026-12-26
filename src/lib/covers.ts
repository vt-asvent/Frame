import { useEffect } from 'react';

// Las páginas de Google son ventanas del sistema: Windows las pinta siempre encima de la interfaz. Lo que se abre sobre
// ellas (la campana, la canción a pantalla completa, el menú) lo dice aquí, y GoogleEmbed las aparta mientras tanto.
let covers = 0;
const listeners = new Set<() => void>();

export const isCovered = (): boolean => covers > 0;

export function onCovered(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function useCovers(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    const add = (n: number) => {
      covers += n;
      listeners.forEach((fn) => fn());
    };
    add(1);
    return () => add(-1);
  }, [open]);
}
