import { startOfDay } from 'date-fns';
import { GOAL_DAY_KEYS, gradeForScore } from '@/lib/academic-metrics';
import { localDayKey } from '@/lib/dates';
import { sessionSeconds } from '@/lib/duration';
import type { DailyPerformance, StudyGoals, StudySession } from '@/types';

// ============================================================
// La nota de un día: el enfoque medio por la parte de la meta que se cumplió,
// hasta 20. Una sola regla para Estudio, la racha, Inicio y los informes.
//
// La de hoy sale en vivo. La de un día cerrado se guarda con la meta que había
// (cambiarla después no reescribe el pasado) y con la huella de sus sesiones: si
// llegan más del otro equipo, o se corrige una que cruzó la medianoche, se vuelve
// a calcular. Se hace al abrir Frame, no al entrar en Estudio: la racha y los
// informes dependen de ella.
// ============================================================

/** Solo puntúan las sesiones con enfoque: las del modo Tiempo guardan 0 y hundirían la nota. */
export const hasFocus = (s: Pick<StudySession, 'mode' | 'perception'>): boolean => s.mode !== 'tiempo' && s.perception > 0;

export const goalOf = (goals: StudyGoals | null | undefined, day: Date): number => goals?.[GOAL_DAY_KEYS[day.getDay()]] || 0;

export interface DayStudy {
  sessions: StudySession[];
  minutes: number;
  /** Suma de los enfoques. */
  focus: number;
}

/** Las sesiones con enfoque, por día (en la hora de este equipo). Una pasada, por muchos años que haya. */
export function focusByDay(sessions: StudySession[]): Map<string, DayStudy> {
  const days = new Map<string, DayStudy>();
  for (const session of sessions) {
    const key = hasFocus(session) ? localDayKey(session.startTime) : '';
    if (!key) continue;
    const day = days.get(key) ?? { sessions: [], minutes: 0, focus: 0 };
    day.sessions.push(session);
    day.minutes += sessionSeconds(session) / 60;
    day.focus += session.perception;
    days.set(key, day);
  }
  return days;
}

export const scoreOf = (day: DayStudy, goal: number): number => Math.min(20, (day.focus / day.sessions.length) * (day.minutes / goal));

export function gradeDay(key: string, day: DayStudy | undefined, goal: number): DailyPerformance | null {
  if (!day || goal <= 0) return null;
  const score = scoreOf(day, goal);
  return { id: key, date: key, score, grade: gradeForScore(score), subjects: [...new Set(day.sessions.flatMap((s) => s.subjects ?? []))], goal, of: printOf(day) };
}

/** Huella de lo que cuenta de un día: si no cambia, su nota tampoco. */
const printOf = (day: DayStudy): string => `${day.sessions.length}·${Math.round(day.minutes * 60)}·${day.focus}`;

/**
 * Las notas de los días cerrados, al día. Devuelve `saved` tal cual si no hay nada que cambiar. `skipped`: los días que se
 * cerraron sin meta (fecha → huella); ponerla después no les pone nota.
 */
export function settleGrades(
  saved: DailyPerformance[], sessions: StudySession[], goals: StudyGoals, skipped: Record<string, string>, now = new Date()
): { grades: DailyPerformance[]; skipped: Record<string, string> } {
  const today = localDayKey(now);
  const days = focusByDay(sessions);
  const next = new Map(saved.map((p) => [p.id, p]));
  const without = { ...skipped };
  let changed = false;
  let skips = false;

  for (const [key, day] of days) {
    if (key >= today) continue;
    const last = next.get(key);
    const print = printOf(day);
    const goal = goalOf(goals, startOfDay(new Date(`${key}T12:00:00`)));
    if (last?.of === print) continue;
    if (!last) {
      if (without[key] === print) continue;
      const grade = gradeDay(key, day, goal);
      if (grade) next.set(key, grade);
      else without[key] = print;
      if (grade) changed = true;
      else skips = true;
      continue;
    }
    next.set(key, last.of ? { ...gradeDay(key, day, last.goal ?? goal)! } : adopt(last, day, goal));
    changed = true;
  }
  // Un día que se quedó sin ninguna sesión con enfoque ya no tiene nota.
  for (const p of saved) if (p.of && p.id < today && !days.has(p.id)) changed = next.delete(p.id) || changed;

  return { grades: changed ? [...next.values()] : saved, skipped: skips ? without : skipped };
}

/**
 * Una nota de la 2.0.3 o anterior, sin meta ni huella. Si con la meta de ahora sale la misma, era esa. Si no, o la meta ha
 * cambiado desde entonces (y sale una razonable) y la nota es buena, o llegaron sesiones después y se calcula otra vez.
 */
function adopt(old: DailyPerformance, day: DayStudy, goal: number): DailyPerformance {
  const of = printOf(day);
  if (goal > 0 && Math.abs(scoreOf(day, goal) - old.score) < 0.05) return { ...old, goal, of };
  const implied = old.score > 0 && old.score < 20 ? ((day.focus / day.sessions.length) * day.minutes) / old.score : 0;
  const round = Math.round(implied / 5) * 5;
  if (round >= 5 && round <= 720 && Math.abs(implied - round) < 0.5) return { ...old, goal: round, of };
  return gradeDay(old.id, day, goal) ?? { ...old, of };
}
