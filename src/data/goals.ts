import { subDays } from 'date-fns';
import { localDayKey } from '@/lib/dates';
import type { DailyPerformance, StudyGoals, StudySession, WeekGoals } from '@/types';

// ============================================================
// Las metas de estudio y los días que cuentan para ellas. Una sola regla para
// Inicio, Estudio, la racha, «Progreso académico» y los informes.
//
// Cambiar una meta vale desde hoy: cada día de antes conserva la suya, o un mes
// cumplido dejaría de estarlo por un ajuste de hoy. Y no cuentan los días de
// antes de la primera sesión: nadie incumple una meta en una app que aún no
// usaba.
// ============================================================

/** getDay() (0 = domingo) → su meta. */
const DAYS: (keyof WeekGoals)[] = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** La meta que valía ese día, en minutos. */
export function goalOf(goals: StudyGoals | null | undefined, day: Date): number {
  const key = localDayKey(day);
  const then = goals?.before?.find((b) => key <= b.until)?.goals ?? goals;
  return then?.[DAYS[day.getDay()]] || 0;
}

/** Cada día con la suya: la que se guardó con su nota o, si no la tiene, la de entonces. */
export function goalsByDay(goals: StudyGoals | null | undefined, performances: DailyPerformance[]): (day: Date) => number {
  const saved = new Map(performances.map((p) => [p.id, p.goal]));
  return (day) => saved.get(localDayKey(day)) ?? goalOf(goals, day);
}

/** Cambia las metas desde hoy. */
export function changeGoals(old: StudyGoals, next: WeekGoals, now = new Date()): StudyGoals {
  const { before = [], ...was } = old;
  if (DAYS.every((day) => (was[day] || 0) === (next[day] || 0))) return old;
  const goals = Object.fromEntries(DAYS.map((day) => [day, next[day] || 0])) as unknown as WeekGoals;
  const until = localDayKey(subDays(now, 1));
  // Dos cambios el mismo día son uno: lo que valía ayer ya está apuntado.
  return { ...goals, before: (before.at(-1)?.until ?? '') >= until ? before : [...before, { until, goals: was }] };
}

/** El primer día con una sesión de estudio. Sin ninguna, el del alta. */
export function studySince(sessions: Pick<StudySession, 'startTime'>[], createdAt?: string | null): string {
  let first = '';
  for (const { startTime } of sessions) {
    const key = localDayKey(startTime);
    if (key && (!first || key < first)) first = key;
  }
  return first || (createdAt ? localDayKey(createdAt) : '');
}
