import { useSyncExternalStore } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { tr } from '@/lib/i18n';
import { chimeIfSeen, notify } from '@/lib/notify';
import { IS_ANDROID } from '@/lib/platform';
import { sessionEndsIn, systemSaysSessionEnd } from '@/lib/reminder-voice';
import { nativeStore } from '@/lib/safe-storage';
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
//   el tiempo que llevaba;
// - en Android puede haberla cerrado el sistema, a mitad de una sesión con el
//   teléfono bloqueado. Si fue hace un momento, sigue como si nada; si no, se
//   ofrece contando también ese rato, y la persona dice si siguió estudiando.
// Si la computadora se duerme (tapa cerrada), se queda en pausa con lo que llevaba.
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

/** En la computadora, con más de esto entre dos segundos, el equipo durmió (minimizada, Frame cuenta cada minuto). */
const NAP_MS = 5 * 60_000;
/** Android cerró Frame hace menos de esto: la sesión sigue sin preguntar. */
const JUST_NOW_MS = 3 * 60_000;
/** Un cronómetro que Android cerró hace más de esto ya no se da por bueno. */
const TOO_LONG_MS = 6 * 3_600_000;

let uid = '';
let selection: 'rendimiento' | 'tiempo' = 'tiempo';
/** Con lo que espera el temporizador: en cero, «Iniciar» salía apagado y nada decía por qué. */
const READY_S = 25 * 60;
let state: StudyState = { mode: 'focus', goal: READY_S, open: false, running: false, finish: null };
/** Lo estudiado en los tramos ya cerrados y, si corre, cuándo empezó este (reloj que solo avanza), en ms. */
let done = 0;
let since: number | null = null;
/** Cuándo se paró por última vez (hora): es el final de lo estudiado. */
let stoppedAt: number | null = null;
let ticker: ReturnType<typeof setInterval> | null = null;
/** El último segundo que se vio: cuándo (en los dos relojes) y cuánto llevaba. */
let seen: { at: number; wall: number; ms: number } | null = null;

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

/** Lo que lleva, al disco: cada segundo, y sin avisar si no cabe. `true` solo si quedó escrito. */
function keep(session: InterruptedSession): boolean {
  const key = activeSessionKey(uid);
  try {
    localStorage.setItem(key, JSON.stringify(session));
    return nativeStore()?.confirmar([key]) ?? true;
  } catch {
    return false;
  }
}

function beat(): void {
  if (!uid || !state.open) return;
  seen = { at: steady(), wall: Date.now(), ms: studiedMs() };
  if (studied() > 0) keep(record());
}

/** Se para con lo que llevaba en un instante. */
function stopAt(ms: number, wall: number): void {
  halt();
  done = ms;
  stoppedAt = wall;
  sessionEndsIn(null);
  set({ running: false });
  show();
  beat();
}

/**
 * ¿Durmió el equipo con la sesión en marcha? Se queda en pausa con lo que llevaba, y se dice. Se mira antes que nada, también
 * antes de «Pausar» o «Finalizar»: al despertar, la orden puede llegar antes que el siguiente segundo.
 */
function slept(): boolean {
  if (IS_ANDROID || !state.running || !seen || steady() - seen.at <= NAP_MS) return false;
  stopAt(seen.ms, seen.wall);
  void notify({ text: () => ({ title: tr('Sesión en pausa'), body: tr('El equipo se durmió: tu sesión se quedó en pausa con lo que llevabas.') }), kind: 'sesion', route: '/temporizador' });
  return true;
}

/** Cada segundo (o cuando el sistema deje): lo que marca el reloj sale de cuándo se empezó. */
async function tick(): Promise<void> {
  if (steadyDrifted()) await syncSteady();
  if (!state.running || slept()) return;
  show();
  beat();
  if (state.mode === 'focus' && studiedMs() >= state.goal * 1000) finished();
}

/** El temporizador llegó a cero, quizá hace rato. */
function finished(): void {
  const endedAt = Date.now() - Math.max(0, done + (steady() - since!) - state.goal * 1000);
  halt();
  done = state.goal * 1000;
  stoppedAt = endedAt;
  set({ running: false, finish: 'auto' });
  show();
  beat();
  // En Android lo dice él, a su hora y aunque Frame no esté delante (lib/reminder-voice.ts). Al volver, ya está dicho.
  if (IS_ANDROID && Date.now() - endedAt > 5000) return;
  if (systemSaysSessionEnd()) chimeIfSeen();
  else void notify({ text: () => ({ title: tr('Sesión terminada'), body: tr('Tu sesión de estudio ha terminado.') }), kind: 'sesion', route: '/temporizador' });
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
  ticker ??= setInterval(() => void tick(), 1000);
  set({ open: true, running: true, finish: null });
  show();
  beat();
  if (state.mode !== 'focus') return;
  // Con la ventana oculta el motor web estrangula los temporizadores: el final lo despierta el sistema. Y por si Frame
  // no está delante cuando toque, el aviso queda encargado a Android.
  const left = Math.max(0, Math.round(state.goal * 1000 - studiedMs()));
  if (isTauri()) void invoke('schedule_wake', { ms: left + 250 }).catch(() => undefined);
  if (left > 0) sessionEndsIn(left); // si ya terminó, Android ya lo dijo
}

export const study = {
  get: (): StudyState => state,

  /** La sesión es de quien tiene Frame abierta. Al irse, lo que llevaba queda en el disco. */
  bind(person: string): () => void {
    uid = person;
    void syncSteady();
    const sync = () => {
      if (state.running) void tick();
      else if (steadyDrifted()) void syncSteady();
    };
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
      if (state.running) sessionEndsIn(null);
      halt();
      clean();
      uid = '';
    };
  },

  /** En qué modo se estudia: se guarda con la sesión, por si hay que retomarla. */
  setSelection: (mode: 'rendimiento' | 'tiempo'): void => { selection = mode; },

  /** Temporizador o cronómetro, y cuánto. Solo entre sesiones. */
  choose(mode: TimerMode, seconds = READY_S): void {
    if (state.open) return;
    set({ mode, goal: mode === 'focus' ? Math.max(0, Math.round(seconds)) : 0 });
    show();
  },

  start(): void {
    if (state.running || (state.mode === 'focus' && state.goal - studied() <= 0)) return;
    // Si el teléfono durmió desde la última vez, este reloj va atrasado: primero en hora, o esas horas contarían como estudio.
    if (!steadyDrifted()) return run();
    void syncSteady().then(() => { if (!state.running) run(); });
  },
  pause(): void {
    if (state.running && !slept()) stopAt(studiedMs(), Date.now());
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
    sessionEndsIn(null);
    clean();
    set({ goal: state.mode === 'focus' ? READY_S : 0 });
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
    stoppedAt = Date.parse(session.updatedAt ?? session.suspendedAt ?? '') || Date.now(); // cuándo se paró, no cuándo se cerró Frame
    set({ mode: session.timerMode, goal: session.timerMode === 'focus' ? (session.sessionStartTime ?? session.duration) : 0, open: true, running: false, finish: null });
    show();
    if (uid) clearRecoverableSession(uid);
    beat();
  },

  /**
   * Lo que quedó de una sesión, al abrir. Devuelve lo que hay que ofrecer, o `null` si ya sigue en marcha.
   *
   * Si corría y Android cerró Frame, siguió corriendo: lo dice el reloj que solo avanza, siempre que el teléfono no se
   * reiniciara (él y la hora cuentan lo mismo) y no haya pasado una eternidad. De hace un momento, se sigue sin más. De
   * hace más, solo la persona sabe si siguió estudiando: se ofrece con las dos cuentas.
   */
  async takeUp(session: InterruptedSession): Promise<InterruptedSession | null> {
    /** Se ofrece: su final ya no lo tiene que decir Android. Si se retoma, se encarga otra vez. */
    const offer = (it: InterruptedSession): InterruptedSession => {
      sessionEndsIn(null);
      return it;
    };
    if (!IS_ANDROID || !session.wasRunning || !session.since) return offer(session);
    await syncSteady();
    const now = sinceBoot(steady());
    if (now === null) return offer(session);
    const passed = now - session.since.boot;
    const away = passed - session.duration * 1000;
    if (away < -NAP_MS || Math.abs(Date.now() - session.since.wall - passed) > NAP_MS) return offer(session);
    if (session.timerMode === 'stopwatch' && away > TOO_LONG_MS) return offer(session);
    const goal = session.timerMode === 'focus' ? (session.sessionStartTime ?? 0) * 1000 : Infinity;
    if (away <= JUST_NOW_MS) {
      set({ mode: session.timerMode, goal: session.timerMode === 'focus' ? goal / 1000 : 0 });
      done = 0;
      run(steady() - passed);
      void tick();
      return null;
    }
    const whole = Math.min(passed, goal);
    return offer({
      ...session,
      duration: Math.floor(whole / 1000),
      updatedAt: new Date(Date.now() - (passed - whole)).toISOString(),
      origin: 'away',
      closed: { duration: session.duration, at: session.updatedAt },
    });
  },
};

/** La sesión en curso, para pintarla. El segundero va aparte (timer-clock.ts). */
export const useStudy = (): StudyState =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, study.get);
