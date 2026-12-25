import { invoke, isTauri } from '@tauri-apps/api/core';
import { givenReminders, noteGiven, remindersOf, wasGiven } from '@/data/reminders';
import { notify } from '@/lib/notify';

// ============================================================
// Quién da los avisos que tienen hora. En Windows, Frame mientras está abierta
// (también oculta en la bandeja): «cerrar es cerrar». En Android, el sistema: su
// versión de este archivo le entrega la lista.
//
// No hay nada mirando la hora cada poco: se espera justo hasta el siguiente.
// ============================================================

export interface ReminderVoice {
  /** Cambió algo: una tarea, un evento, el idioma, las preferencias. */
  refresh: () => void;
  stop: () => void;
}

/** Aunque no haya ninguno cerca, se vuelve a mirar: el reloj del equipo pudo moverse. */
const LONGEST_MS = 3_600_000;
/** Al abrir, primero la pantalla. */
const FIRST_MS = 8_000;

export function startReminderVoice(uid: string): ReminderVoice {
  let timer = window.setTimeout(check, FIRST_MS);
  let wakeAt = 0;

  function check(): void {
    window.clearTimeout(timer);
    const now = Date.now();
    const given = givenReminders(uid);
    const plan = remindersOf(uid, now, 2, 2).filter((r) => !wasGiven(given, r));
    const due = plan.filter((r) => r.at <= now);
    if (due.length > 0) {
      // Primero se anota: si Frame muere aquí, mejor uno de menos que el mismo cada vez que se abra.
      noteGiven(uid, Object.fromEntries(due.map((r) => [r.mark, now])));
      for (const r of due) void notify({ text: () => r.text(now), kind: 'recordatorio', route: r.route });
    }
    const next = plan.find((r) => r.at > now)?.at ?? Infinity;
    const wait = Math.min(next - now, LONGEST_MS);
    timer = window.setTimeout(check, wait + 50);
    // Con la ventana oculta, el motor web retrasa los temporizadores: el del sistema llega a su hora.
    if (isTauri() && next - now <= LONGEST_MS && next !== wakeAt) {
      wakeAt = next;
      void invoke('schedule_wake', { ms: wait + 100 }).catch(() => undefined);
    }
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') check();
  };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('frame:clock-sync', check);
  return {
    refresh: check,
    stop() {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('frame:clock-sync', check);
    },
  };
}

/** El final de la sesión de estudio, dentro de `ms` (null: ya no hay). En Windows lo dice la propia Frame. */
export const sessionEndsIn = (_ms: number | null): void => undefined;
/** ¿Lo dice el sistema? Entonces Frame no lo repite. */
export const systemSaysSessionEnd = (): boolean => false;
/** Nadie tiene la sesión abierta: ni un aviso más. */
export const silenceReminders = async (): Promise<void> => undefined;
