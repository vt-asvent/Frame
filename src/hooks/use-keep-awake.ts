import { useEffect } from 'react';

/**
 * La pantalla no se apaga mientras `active` y Frame esté a la vista. El sistema suelta el
 * bloqueo al ocultar la ventana: se vuelve a pedir al volver.
 *
 * Hasta la 2.0.2 lo acompañaba un audio «silencioso» en bucle de cero muestras: terminaba y
 * empezaba miles de veces por segundo y gastaba casi tres núcleos en cada sesión de estudio.
 */
export function useKeepAwake(active: boolean): void {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let alive = true;
    let lock: WakeLockSentinel | null = null;
    const hold = async () => {
      if (document.hidden || (lock && !lock.released)) return;
      try {
        const granted = await navigator.wakeLock.request('screen');
        if (alive) lock = granted;
        else void granted.release();
      } catch {
        // Batería muy baja, o se ocultó justo ahora: se reintenta al volver.
      }
    };
    void hold();
    document.addEventListener('visibilitychange', hold);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', hold);
      void lock?.release();
    };
  }, [active]);
}
