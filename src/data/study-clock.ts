import { useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { tr } from '@/lib/i18n';
import { notify } from '@/lib/notify';
import { IS_ANDROID } from '@/lib/platform';
import { armSessionAlarm, disarmSessionAlarm, sessionAlarmIsArmedFor } from '@/lib/session-alarm';
import { activeSessionKey, clearRecoverableSession } from '@/lib/session-recovery';
import { sinceBoot, steady, steadyDrifted, syncSteady } from '@/lib/steady-clock';
import { timerClock } from '@/lib/timer-clock';
import type { InterruptedSession } from '@/types';

// ============================================================
// La sesión de estudio en curso.
//
// Se guarda CUÁNDO pasó cada cosa (cuándo se inició, cuándo se pausó) y de ahí
// sale el tiempo. Nada cuenta segundos: si el sistema congela Frame, la minimiza
// o la cierra, al volver las cuentas salen igual. Los instantes son de un reloj
// que solo avanza (steady-clock.ts): cambiar la hora del equipo no regala ni
// quita tiempo.
//
// Cada segundo queda en el disco. Si Frame se cierra:
// - en la computadora, al abrir se ofrece retomarla, registrarla o tirarla con
//   el tiempo que llevaba: nadie sabe si se siguió estudiando;
// - en Android quien cierra es el sistema, a mitad de una sesión con el teléfono
//   bloqueado: la sesión sigue donde iría, igual que si no la hubiera cerrado.
// Si el equipo se duerme (tapa cerrada), es como cerrarse: se ofrece lo mismo.
// ============================================================

export type TimerMode = 'focus' | 'stopwatch';
export interface StudyState {
  mode: TimerMode;
  /** Segundos elegidos en el temporizador. */
  goal: number;
  /** Ya se pulsó «Iniciar» y aún no se registró ni se tiró. */
  open: boolean;
  running: boolean;
  /** Hay que cerrarla: llegó a cero (`auto`) o lo pidió la persona desde otra pantalla (`asked`). */
  finish: 'auto' | 'asked' | null;
}

/** En la computadora, con más de esto entre dos segundos, el equipo durmió (minimizada, Frame cuenta cada minuto): corta la sesión. */
const NAP_MS = 5 * 60_000;
/** Un cronómetro que Android cerró hace más de esto ya no se da por bueno. */
const TOO_LONG_MS = 6 * 3_600_000;
/** Aviso para MainApp: la sesión se cortó con Frame abierta y hay que ofrecer qué hacer con ella. */
export const SESSION_CUT_EVENT = 'frame:session-cut';

let uid = '';
let selection: 'rendimiento' | 'tiempo' = 'tiempo';
let state: StudyState = { mode: 'focus', goal: 0, open: false, running: false, finish: null };
/** Lo estudiado en los tramos ya cerrados y, si corre, cuándo empezó este (reloj que solo avanza), en ms. */
let done = 0;
let since: number | null = null;
/** Cuándo se paró por última vez (hora): es el final de lo estudiado. */
let stoppedAt: number | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
/** El último segundo que se vio, y cuándo. */
let seen: { at: number; session: InterruptedSession } | null = null;

const listeners = new Set<() => void>();
const set = (next: Partial<StudyState>): void => {
  state = { ...state, ...next };
  for (const listener of [...listeners]) listener();
};

const studiedMs = (): number => {
  const all = done + (since === null ? 0 : Math.max(0, steady() - since));
  return state.mode === 'focus' ? Math.min(all, state.goal * 1000) : all;
};
/** Segundos estudiados en esta sesión. */
export const studied = (): number => (state.open ? Math.floor(studiedMs() / 1000) : 0);
/** Cuándo terminó de estudiarse lo que lleva (ISO): ahora si corre, cuando se paró si no. */
export const studiedUntil = (): string => new Date(since === null && stoppedAt !== null ? stoppedAt : Date.now()).toISOString();

const show = (): void => timerClock.set(state.mode === 'stopwatch' ? studied() : state.goal - studied());

/** Lo que hace falta para seguirla después de cerrarse. */
function record(): InterruptedSession {
  const start = since === null ? null : since - done;
  const boot = start === null ? null : sinceBoot(start);
  return {
    duration: studied(),
    selectionMode: selection,
    timerMode: state.mode,
    timerTime: timerClock.get(),
    sessionStartTime: state.mode === 'focus' ? state.goal : 1,
    origin: 'live',
    updatedAt: studiedUntil(),
    wasRunning: state.running,
    ...(boot !== null && { since: { boot, wall: Date.now() - (steady() - start!) } }),
  };
}

function keep(session: InterruptedSession): boolean {
  try {
    localStorage.setItem(activeSessionKey(uid), JSON.stringify(session));
    return true;
  } catch {
    return false; // sin almacenamiento: se intenta al segundo siguiente
  }
}

function beat(): void {
  if (!uid || !state.open || studied() <= 0) return;
  seen = { at: steady(), session: record() };
  keep(seen.session);
}

/** Cada segundo (o cuando el sistema deje): lo que marca el reloj sale de cuándo se empezó. */
async function tick(): Promise<void> {
  if (steadyDrifted()) await syncSteady();
  if (!state.running) return;
  if (!IS_ANDROID && seen && steady() - seen.at > NAP_MS) return cut(seen.session);
  show();
  beat();
  if (state.mode === 'focus' && studiedMs() >= state.goal * 1000) finished();
}

/** El equipo durmió: lo estudiado es lo que llevaba, y qué hacer con ello lo decide la persona. */
function cut(session: InterruptedSession): void {
  halt();
  disarmSessionAlarm();
  keep({ ...session, since: undefined, origin: 'asleep' });
  clean();
  window.dispatchEvent(new Event(SESSION_CUT_EVENT));
}

/** El temporizador llegó a cero, quizá hace rato. */
function finished(): void {
  const endedAt = Date.now() - Math.max(0, done + (steady() - since!) - state.goal * 1000);
  halt();
  done = state.goal * 1000;
  stoppedAt = endedAt;
  // Si terminó con Frame en segundo plano, quien avisó a su hora fue Android (session-alarm.ts): repetirlo sobraría.
  const announced = sessionAlarmIsArmedFor(endedAt) && Date.now() - endedAt > 2500;
  disarmSessionAlarm();
  set({ running: false, finish: 'auto' });
  show();
  beat();
  if (!announced) void notify({ text: () => ({ title: tr('Sesión terminada'), body: tr('Tu sesión de estudio ha terminado.') }), kind: 'sesion', route: '/temporizador' });
}

function halt(): void {
  if (ticker) clearInterval(ticker);
  ticker = null;
  since = null;
}

function clean(): void {
  done = 0;
  stoppedAt = null;
  seen = null;
  set({ open: false, running: false, finish: null });
}

function run(from = steady()): void {
  since = from;
  stoppedAt = null;
  seen = null;
  ticker ??= setInterval(() => void tick(), 1000);
  set({ open: true, running: true, finish: null });
  show();
  beat();
  if (state.mode !== 'focus') return;
  // Con la ventana oculta el motor web estrangula los temporizadores: el final lo despierta el sistema. Y por si Frame
  // no está delante cuando toque, el aviso queda encargado a Android.
  const left = Math.max(0, Math.round(state.goal * 1000 - studiedMs()));
  if (isTauri()) void invoke('schedule_wake', { ms: left + 250 }).catch(() => undefined);
  armSessionAlarm(Date.now() + left);
}

export const study = {
  get: (): StudyState => state,

  /** La sesión es de quien tiene Frame abierta. Al irse, lo que llevaba queda en el disco. */
  bind(person: string): () => void {
    uid = person;
    void syncSteady();
    const sync = () => { if (state.running) void tick(); };
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', sync);
    window.addEventListener('frame:clock-sync', sync); // el despertador del sistema, y la ventana flotante
    window.addEventListener('pagehide', beat);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', sync);
      window.removeEventListener('frame:clock-sync', sync);
      window.removeEventListener('pagehide', beat);
      beat();
      if (state.running) disarmSessionAlarm();
      halt();
      clean();
      uid = '';
    };
  },

  /** En qué modo se estudia: se guarda con la sesión, por si hay que retomarla. */
  setSelection: (mode: 'rendimiento' | 'tiempo'): void => { selection = mode; },

  /** Temporizador o cronómetro, y cuánto. Solo entre sesiones. */
  choose(mode: TimerMode, seconds = 0): void {
    if (state.open) return;
    set({ mode, goal: mode === 'focus' ? Math.max(0, Math.round(seconds)) : 0 });
    show();
  },

  start(): void {
    if (state.running || (state.mode === 'focus' && state.goal - studied() <= 0)) return;
    run();
  },
  pause(): void {
    if (!state.running) return;
    done = studiedMs();
    halt();
    stoppedAt = Date.now();
    disarmSessionAlarm();
    set({ running: false });
    show();
    beat();
  },
  toggle: (): void => (state.running ? study.pause() : study.start()),

  /** Pide cerrarla desde otra pantalla: la de Estudio abre el formulario. */
  askFinish(): void {
    if (!state.open) return;
    study.pause();
    set({ finish: 'asked' });
  },
  finishSeen: (): void => { if (state.finish) set({ finish: null }); },

  /** Se registró o se tiró: ni rastro. */
  reset(): void {
    halt();
    disarmSessionAlarm();
    clean();
    set({ goal: 0 });
    show();
    if (uid) clearRecoverableSession(uid);
  },

  /** La deja para otro momento, tal cual. `false`: no hay nada que dejar o no se pudo guardar. */
  suspend(): boolean {
    if (!state.open || studied() <= 0) return false;
    study.pause();
    return keep({ ...record(), origin: 'suspend', suspendedAt: new Date().toISOString() });
  },

  /** Vuelve al punto exacto en que se dejó, en pausa. */
  resume(session: InterruptedSession): void {
    halt();
    done = Math.max(0, session.duration * 1000);
    stoppedAt = Date.parse(session.suspendedAt ?? session.updatedAt ?? '') || Date.now();
    set({ mode: session.timerMode, goal: session.timerMode === 'focus' ? (session.sessionStartTime ?? session.duration) : 0, open: true, running: false, finish: null });
    show();
    if (uid) clearRecoverableSession(uid);
    beat();
  },

  /**
   * Android cerró Frame a mitad de una sesión que corría: sigue donde iría. Hace falta que el equipo no se haya
   * reiniciado (el reloj que solo avanza y la hora cuentan lo mismo) y que no haya pasado una eternidad.
   */
  async carryOn(session: InterruptedSession): Promise<boolean> {
    if (!IS_ANDROID || !session.wasRunning || !session.since) return false;
    await syncSteady();
    const now = sinceBoot(steady());
    if (now === null) return false;
    const passed = now - session.since.boot;
    const extra = passed - session.duration * 1000;
    if (extra < -NAP_MS || Math.abs(Date.now() - session.since.wall - passed) > NAP_MS) return false;
    if (session.timerMode === 'stopwatch' && extra > TOO_LONG_MS) return false;
    set({ mode: session.timerMode, goal: session.timerMode === 'focus' ? (session.sessionStartTime ?? 0) : 0 });
    done = 0;
    run(steady() - passed);
    void tick();
    return true;
  },
};

/** La sesión en curso, para pintarla. El segundero va aparte (timer-clock.ts). */
export const useStudy = (): StudyState =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, study.get);
