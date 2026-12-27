import { invoke, isTauri } from '@tauri-apps/api/core';
import { IS_ANDROID } from '@/lib/platform';

// ============================================================
// ¿Está alguien con Frame? Lo que solo adorna (olas, auroras, nombres que
// derivan), late o desfila se mueve mientras se usa. Sin foco, tapada,
// minimizada o a los treinta segundos de no tocar nada, queda quieto: una sola
// cosa en marcha, por pequeña que sea, le cuesta al motor web un cuarto de
// núcleo. Lo que mueve el CSS mira `data-away` en la página (globals.css);
// los lienzos y los títulos largos, `onWatched`.
// ============================================================

const REST_MS = 30_000;
/** Y a este rato de quedarse quieta, el motor web de Windows suelta la memoria que no le hace falta para seguir (main_window.rs). */
const LET_GO_MS = 30_000;
/** Cuándo se tocó por última vez. Abrir Frame cuenta. */
let touched = 0;
const watchedNow = () => !document.hidden && (IS_ANDROID || document.hasFocus()) && performance.now() - touched < REST_MS;
let watched = true;
const listeners = new Set<(watched: boolean) => void>();

export const isWatched = () => watched;

export function onWatched(fn: (watched: boolean) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function initAttention(): void {
  let timer = 0;
  let resting = false;
  const rest = (on: boolean) => {
    if (IS_ANDROID || !isTauri() || resting === on) return;
    resting = on;
    void invoke('rest', { resting }).catch(() => undefined);
  };
  const check = () => {
    const now = watchedNow();
    clearTimeout(timer);
    timer = now ? window.setTimeout(check, touched + REST_MS - performance.now() + 20) : window.setTimeout(rest, LET_GO_MS, true);
    if (now) rest(false);
    if (now === watched) return;
    watched = now;
    document.documentElement.toggleAttribute('data-away', !watched);
    listeners.forEach((fn) => fn(watched));
  };
  /** Tocarla mientras se mira solo apunta la hora: el reloj ya corre, y al sonar vuelve a contar. */
  const touch = () => {
    touched = performance.now();
    if (!watched) check();
  };
  const back = () => {
    touched = performance.now();
    check();
  };
  for (const event of ['pointermove', 'pointerdown', 'touchmove', 'wheel', 'keydown']) window.addEventListener(event, touch, { passive: true, capture: true });
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  window.addEventListener('blur', check); // al pasar el foco a un marco de dentro, la página lo conserva
  check();
}
