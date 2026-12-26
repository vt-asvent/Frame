// ============================================================
// Analítica académica: índice diario del historial completo + agregados
// por periodo (semana ISO o mes natural). Capa pura (sin React) para que
// cualquier interfaz pueda reutilizar la misma matemática.
//
// El tiempo de estudio SIEMPRE se deriva de `sessionSeconds` (segundos
// exactos); los minutos que se exponen aquí llevan decimales.
// ============================================================

import {
  addMonths,
  addWeeks,
  eachDayOfInterval,
  endOfISOWeek,
  endOfMonth,
  format,
  startOfISOWeek,
  startOfMonth,
  startOfToday,
} from 'date-fns';
import type {
  ArchivedTask,
  DailyPerformance,
  Habit,
  StudySession,
  Task,
  TaskPriority,
} from '@/types';
import { hasFocus } from '@/data/grades';
import { sessionSeconds } from '@/lib/duration';
import { tr } from '@/lib/i18n';
import { isScheduled } from '@/lib/habit-schedule';
import { localDayKey } from '@/lib/dates';

export const PRIORITIES: TaskPriority[] = ['Alta', 'Media', 'Baja'];

/** Asignatura imputada a las sesiones que no declararon ninguna. */
/** Grupo de las sesiones sin asignatura: se traduce al agrupar, y quien
 *  compara usa esta misma función, así que siempre coinciden. */
export const unassignedSubject = (): string => tr('Sin asignatura');

export type PeriodScope = 'week' | 'month';

export const dayKey = (d: Date): string => format(d, 'yyyy-MM-dd');

/** Una entrega con fecha límite: el día en que vence y el día en que se hizo ('' si sigue por hacer). */
interface Deadline {
  due: string;
  done: string;
}

export const deadlinesOf = (archived: ArchivedTask[], open: Task[]): Deadline[] =>
  [
    ...archived.map((t) => ({ due: localDayKey(t.dueDate ?? ''), done: localDayKey(t.archivedAt) })).filter((d) => d.done),
    ...open.filter((t) => (t.progress || 0) < 100).map((t) => ({ due: localDayKey(t.dueDate ?? ''), done: '' })),
  ].filter((d) => d.due);

/**
 * Las entregas de un periodo: las hechas en él (a tiempo o tarde) y las que vencieron en él y al cerrarse seguían sin hacer.
 * Sin las últimas, dos entregas hechas y veinte vencidas daban un 100 % de puntualidad. La misma cuenta para la pantalla y
 * los informes, y da lo mismo cuándo se pida la de un periodo ya cerrado.
 */
export function deliveries(list: Deadline[], start: Date, end: Date): { onTime: number; late: number; missed: number } {
  const [from, to, today] = [dayKey(start), dayKey(end), dayKey(new Date())];
  const count = { onTime: 0, late: 0, missed: 0 };
  for (const { due, done } of list) {
    if (done >= from && done <= to) count[done <= due ? 'onTime' : 'late'] += 1;
    else if (due >= from && due <= to && (done ? done > to : due < today)) count.missed += 1;
  }
  return count;
}

export interface DayBucket {
  minutes: number;
  sessions: number;
  /** Suma de los enfoques, y de cuántas sesiones: las del modo Tiempo no llevan. */
  perceptionSum: number;
  perceived: number;
  tasksDone: number;
  habitChecks: number;
  minutesBySubject: Record<string, number>;
  tasksByPriority: Record<TaskPriority, number>;
}

/** Todo el historial por día ('yyyy-MM-dd'), en una sola pasada. */
export interface DayIndex {
  days: Map<string, DayBucket>;
  deadlines: Deadline[];
}

const emptyBucket = (): DayBucket => ({
  minutes: 0,
  sessions: 0,
  perceptionSum: 0,
  perceived: 0,
  tasksDone: 0,
  habitChecks: 0,
  minutesBySubject: {},
  tasksByPriority: { Alta: 0, Media: 0, Baja: 0 },
});

export function buildDayIndex(
  studySessions: StudySession[],
  archivedTasks: ArchivedTask[],
  tasks: Task[],
  activeHabits: Habit[]
): DayIndex {
  const idx = new Map<string, DayBucket>();
  const at = (k: string): DayBucket => {
    let b = idx.get(k);
    if (!b) {
      b = emptyBucket();
      idx.set(k, b);
    }
    return b;
  };

  for (const s of studySessions) {
    const k = localDayKey(s.startTime);
    if (!k) continue;
    const b = at(k);
    const minutes = sessionSeconds(s) / 60;
    b.minutes += minutes;
    b.sessions += 1;
    if (hasFocus(s)) {
      b.perceptionSum += s.perception;
      b.perceived += 1;
    }
    const subjects = s.subjects?.length ? s.subjects : [unassignedSubject()];
    // El tiempo se reparte a partes iguales entre las asignaturas de la sesión.
    const share = minutes / subjects.length;
    for (const subject of subjects) {
      b.minutesBySubject[subject] = (b.minutesBySubject[subject] || 0) + share;
    }
  }

  for (const t of archivedTasks) {
    const k = localDayKey(t.archivedAt);
    if (!k) continue;
    const b = at(k);
    b.tasksDone += 1;
    b.tasksByPriority[PRIORITIES.includes(t.priority) ? t.priority : 'Media'] += 1;
  }

  for (const h of activeHabits) {
    for (const d of h.completedOn) at(d).habitChecks += 1;
  }

  return { days: idx, deadlines: deadlinesOf(archivedTasks, tasks) };
}

interface PeriodMetrics {
  start: Date;
  end: Date;
  /** Días del periodo que cuentan: desde la primera sesión hasta hoy (mínimo 1, para no dividir por cero). */
  elapsedDays: number;
  minutes: number;
  sessions: number;
  avgSessionMinutes: number;
  tasksDone: number;
  /** Las que tocaba entregar, hechas o no. */
  tasksWithDue: number;
  tasksOnTime: number;
  /** % de entregas hechas dentro de su plazo; null si no tocaba ninguna. */
  punctuality: number | null;
  /** % de casillas de hábito marcadas; null si no hay hábitos activos. */
  habitConsistency: number | null;
  goalMinutes: number;
  /** % de la meta que se estudió: puede pasar de 100. */
  goalCompliance: number;
  /** Indicador compuesto 0-100 (meta + puntualidad + constancia). */
  effectiveness: number;
  avgPerception: number | null;
  avgScore: number | null;
  activeDays: number;
  daysMeetingGoal: number;
  longestStreak: number;
  bestDay: { key: string; minutes: number } | null;
  minutesBySubject: Record<string, number>;
  tasksByPriority: Record<TaskPriority, number>;
}

export interface MetricsOptions {
  /** La meta que tuvo cada día, y el primero que cuenta (data/goals.ts). */
  goalOf: (day: Date) => number;
  since: string;
  /** Los hábitos activos: sus días y su alta deciden qué marcas eran posibles. */
  activeHabits: Pick<Habit, 'days' | 'createdAt'>[];
  performances: DailyPerformance[];
}

export function computeMetrics(
  index: DayIndex,
  start: Date,
  end: Date,
  { goalOf, since, activeHabits, performances }: MetricsOptions
): PeriodMetrics {
  const days = eachDayOfInterval({ start, end });
  const today = dayKey(new Date());
  const { onTime, late, missed } = deliveries(index.deadlines, start, end);
  const tasksWithDue = onTime + late + missed;
  const habitSince = activeHabits.map((habit) => (habit.createdAt ? localDayKey(habit.createdAt) : ''));

  let minutes = 0;
  let sessions = 0;
  let perceptionSum = 0;
  let perceived = 0;
  let tasksDone = 0;
  let habitChecks = 0;
  let habitPossible = 0;
  let goalMinutes = 0;
  let activeDays = 0;
  let daysMeetingGoal = 0;
  let elapsedDays = 0;
  let streak = 0;
  let longestStreak = 0;
  const minutesBySubject: Record<string, number> = {};
  const tasksByPriority: Record<TaskPriority, number> = { Alta: 0, Media: 0, Baja: 0 };
  let bestDay: { key: string; minutes: number } | null = null;

  for (const d of days) {
    const k = dayKey(d);
    const goal = goalOf(d);
    if (k <= today) {
      if (k >= since) {
        elapsedDays += 1;
        goalMinutes += goal;
      }
      // Solo lo que tocaba ese día y desde el alta de cada hábito: un hábito de
      // lunes, miércoles y viernes cumplido entero daba un 43 % (13-oct-2026).
      activeHabits.forEach((habit, i) => {
        if (isScheduled(habit, d) && !(habitSince[i] && k < habitSince[i])) habitPossible += 1;
      });
    }

    const b = index.days.get(k);
    if (!b) {
      longestStreak = Math.max(longestStreak, streak);
      streak = 0;
      continue;
    }

    minutes += b.minutes;
    sessions += b.sessions;
    perceptionSum += b.perceptionSum;
    perceived += b.perceived;
    tasksDone += b.tasksDone;
    habitChecks += b.habitChecks;
    for (const [subject, m] of Object.entries(b.minutesBySubject)) {
      minutesBySubject[subject] = (minutesBySubject[subject] || 0) + m;
    }
    for (const p of PRIORITIES) tasksByPriority[p] += b.tasksByPriority[p];

    if (b.minutes > 0) {
      activeDays += 1;
      streak += 1;
      if (!bestDay || b.minutes > bestDay.minutes) bestDay = { key: k, minutes: b.minutes };
    } else {
      longestStreak = Math.max(longestStreak, streak);
      streak = 0;
    }
    if (goal > 0 && b.minutes >= goal) daysMeetingGoal += 1;
  }
  longestStreak = Math.max(longestStreak, streak);
  elapsedDays = Math.max(1, elapsedDays);

  const goalCompliance = goalMinutes > 0 ? (minutes / goalMinutes) * 100 : minutes > 0 ? 100 : 0;
  const punctuality = tasksWithDue > 0 ? (onTime / tasksWithDue) * 100 : null;
  const habitConsistency =
    activeHabits.length > 0 && habitPossible > 0 ? Math.min(100, (habitChecks / habitPossible) * 100) : null;

  // Media ponderada renormalizada sobre los sub-indicadores disponibles:
  // así la efectividad sigue siendo comparable aunque falten datos.
  const parts: { w: number; v: number }[] = [{ w: 0.45, v: Math.min(100, goalCompliance) }];
  if (punctuality !== null) parts.push({ w: 0.35, v: punctuality });
  if (habitConsistency !== null) parts.push({ w: 0.2, v: habitConsistency });
  const weightSum = parts.reduce((acc, p) => acc + p.w, 0);
  const effectiveness = Math.round(parts.reduce((acc, p) => acc + p.w * p.v, 0) / weightSum);

  const startKey = dayKey(start);
  const endKey = dayKey(end);
  const scores = performances
    .filter((p) => p.date >= startKey && p.date <= endKey)
    .map((p) => p.score);

  return {
    start,
    end,
    elapsedDays,
    minutes,
    sessions,
    avgSessionMinutes: sessions > 0 ? minutes / sessions : 0,
    tasksDone,
    tasksWithDue,
    tasksOnTime: onTime,
    punctuality,
    habitConsistency,
    goalMinutes,
    goalCompliance: Math.round(goalCompliance),
    effectiveness,
    avgPerception: perceived > 0 ? perceptionSum / perceived : null,
    avgScore: scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
    activeDays,
    daysMeetingGoal,
    longestStreak,
    bestDay,
    minutesBySubject,
    tasksByPriority,
  };
}

/** Rango del periodo desplazado `delta` unidades respecto de `reference`. */
export function shiftRange(
  scope: PeriodScope,
  reference: Date,
  delta: number
): { start: Date; end: Date } {
  if (scope === 'week') {
    const anchor = addWeeks(reference, delta);
    return { start: startOfISOWeek(anchor), end: endOfISOWeek(anchor) };
  }
  const anchor = addMonths(reference, delta);
  return { start: startOfMonth(anchor), end: endOfMonth(anchor) };
}

/** Periodo actual desplazado `offset` (0 = el de hoy, negativo = hacia atrás). */
export const periodRange = (scope: PeriodScope, offset: number) =>
  shiftRange(scope, startOfToday(), offset);
