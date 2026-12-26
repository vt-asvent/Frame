import { useCallback, useRef, useState } from 'react';

/**
 * Una lista larga se pinta por tramos: el siguiente, un poco antes de llegar al final del que hay. Se ve igual que entera, sin
 * el tirón de pintar miles de tarjetas a la vez. `upTo`: hasta dónde tiene que estar pintada ya (para ir a una canción).
 */
export function useGrowing<T>(list: readonly T[], upTo = -1, step = 60): [shown: readonly T[], end: (node: HTMLElement | null) => void] {
  const [count, setCount] = useState(step);
  const watch = useRef<IntersectionObserver | null>(null);
  const reach = Math.max(count, upTo + 1);
  const end = useCallback((node: HTMLElement | null) => {
    watch.current?.disconnect();
    if (!node) return;
    const near: IntersectionObserverInit & { scrollMargin?: string } = { rootMargin: '1200px', scrollMargin: '1200px' };
    watch.current = new IntersectionObserver(([entry]) => entry.isIntersecting && setCount(reach + step), near);
    watch.current.observe(node);
  }, [reach, step]);
  return [reach < list.length ? list.slice(0, reach) : list, end];
}
