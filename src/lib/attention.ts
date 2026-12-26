import { IS_ANDROID } from '@/lib/platform';

// ============================================================
// ¿Se está mirando Frame? Lo que solo adorna (olas, auroras, nombres que
// derivan) se mueve mientras se mira; sin foco, tapada o minimizada queda
// quieto y no gasta. Lo que mueve el CSS mira `data-away` en la página
// (clase `frame-decor`); los lienzos, `onWatched`.
// ============================================================

const watchedNow = () => !document.hidden && (IS_ANDROID || document.hasFocus());
let watched = true;
const listeners = new Set<(watched: boolean) => void>();

export const isWatched = () => watched;

export function onWatched(fn: (watched: boolean) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function initAttention(): void {
  const check = () => {
    if (watchedNow() === watched) return;
    watched = !watched;
    document.documentElement.toggleAttribute('data-away', !watched);
    listeners.forEach((fn) => fn(watched));
  };
  document.addEventListener('visibilitychange', check);
  window.addEventListener('focus', check);
  window.addEventListener('blur', check); // al pasar el foco a un marco de dentro, la página lo conserva
  check();
}
