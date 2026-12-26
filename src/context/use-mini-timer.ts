import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { study, studied, useStudy } from '@/data/study-clock';
import type { Planner } from '@/data/planner';
import { IS_ANDROID } from '@/lib/platform';
import { timerClock } from '@/lib/timer-clock';

// ============================================================
// La vista flotante de Estudio (Windows): una ventana pequeña, siempre encima,
// que sigue a la vista con Frame minimizada. El reloj vive en la ventana
// principal; la flotante pinta lo que recibe y devuelve órdenes.
//
// En Android no existe: la app ocupa la pantalla entera.
// ============================================================

type View = 'hidden' | 'full' | 'compact';

export function useMiniTimer(addSessionNote: Planner['addSessionNote']) {
  const { mode, open, goal, running } = useStudy();
  const [miniTimerView, setView] = useState<View>('hidden');
  /** El tamaño elegido se recuerda; si estaba a la vista, no. */
  const setMiniTimerView = useCallback((view: View) => {
    if (view !== 'hidden') localStorage.setItem('miniTimerSize', view);
    setView(view);
  }, []);

  useEffect(() => {
    if (!isTauri() || IS_ANDROID) return;
    void (miniTimerView === 'hidden' ? invoke('close_mini_timer') : invoke('open_mini_timer', { compact: miniTimerView === 'compact' })).catch(() => undefined);
  }, [miniTimerView]);

  // Al salir de la cuenta, la ventana también: sin nadie que la atienda, sus botones no hacen nada.
  useEffect(() => () => {
    if (isTauri() && !IS_ANDROID) void invoke('close_mini_timer').catch(() => undefined);
  }, []);

  // El estado, a la flotante, cada segundo. `anchorAt` dice CUÁNDO era exacto ese tiempo: desde ahí lleva su propio segundero.
  const send = useCallback(() => {
    if (!isTauri() || IS_ANDROID || miniTimerView === 'hidden') return;
    void emit('mini-timer-state', {
      time: timerClock.get(), mode, active: running, sessionStartTime: open ? (mode === 'focus' ? goal : 1) : 0, view: miniTimerView, anchorAt: Date.now(),
    }).catch(() => undefined);
  }, [mode, open, goal, running, miniTimerView]);
  useEffect(() => {
    send();
    return timerClock.subscribe(send);
  }, [send]);

  // Lo último de cada cosa, para el oyente de abajo, que se apunta una sola vez.
  const live = useRef({ send, setMiniTimerView, addSessionNote });
  live.current = { send, setMiniTimerView, addSessionNote };
  useEffect(() => {
    if (!isTauri() || IS_ANDROID) return;
    const off = listen<{ action: string; size?: View; text?: string }>('mini-timer-cmd', ({ payload }) => {
      const state = study.get();
      switch (payload.action) {
        case 'note': {
          // La flotante solo manda el texto: el minuto de sesión lo sabe el reloj.
          const text = payload.text?.trim();
          if (text && state.open) live.current.addSessionNote({ text, elapsedSec: studied() });
          break;
        }
        case 'toggle':
          study.toggle();
          break;
        case 'finish':
          if (!state.open) return;
          study.askFinish();
          window.location.hash = '#/temporizador';
          void invoke('focus_main_window').catch(() => undefined);
          break;
        case 'close':
          study.pause();
          live.current.setMiniTimerView('hidden');
          break;
        case 'size':
          if (payload.size === 'full' || payload.size === 'compact') live.current.setMiniTimerView(payload.size);
          break;
        case 'mode':
          study.choose(state.mode === 'focus' ? 'stopwatch' : 'focus');
          break;
        case 'sync':
          // Acaba de montarse y pide el estado, o su segundero llegó a cero antes: se pone el reloj en hora.
          window.dispatchEvent(new Event('frame:clock-sync'));
          live.current.send();
      }
    });
    return () => void off.then((f) => f());
  }, []);

  // Al terminar el tiempo con la flotante a la vista, Frame suele estar detrás de otras apps: se pone delante para registrar.
  const { finish } = useStudy();
  useEffect(() => {
    if (finish === 'auto' && isTauri() && !IS_ANDROID && miniTimerView !== 'hidden') void invoke('focus_main_window').catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finish]);

  return { miniTimerView, setMiniTimerView };
}
